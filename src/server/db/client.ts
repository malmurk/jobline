import { mkdirSync } from "node:fs";
import path from "node:path";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

/** The same type covers PGlite, node-postgres and an open transaction. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface Connection {
  db: Db;
  close(): Promise<void>;
}

const migrationsFolder = path.join(process.cwd(), "drizzle");

/** In-process PostgreSQL. Pass no folder for a database that lives in memory. */
export async function openPglite(folder?: string): Promise<Connection> {
  const [{ PGlite }, { pg_trgm }, { drizzle }, { migrate }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite/contrib/pg_trgm"),
    import("drizzle-orm/pglite"),
    import("drizzle-orm/pglite/migrator"),
  ]);
  if (folder) mkdirSync(path.dirname(folder), { recursive: true });
  const client = await PGlite.create({ ...(folder ? { dataDir: folder } : {}), extensions: { pg_trgm } });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}

export async function openPostgres(url: string, max = 10): Promise<Connection> {
  const [{ default: pg }, { drizzle }, { migrate }] = await Promise.all([
    import("pg"),
    import("drizzle-orm/node-postgres"),
    import("drizzle-orm/node-postgres/migrator"),
  ]);
  const pool = new pg.Pool({ connectionString: url, max });
  // Two servers starting together must not migrate at the same time.
  const guard = await pool.connect();
  try {
    await guard.query("select pg_advisory_lock(741852)");
    await migrate(drizzle(pool, { schema }), { migrationsFolder });
  } finally {
    await guard.query("select pg_advisory_unlock(741852)");
    guard.release();
  }
  return { db: drizzle(pool, { schema }) as unknown as Db, close: () => pool.end() };
}
