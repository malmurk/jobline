import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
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
  const [client, { drizzle }, { migrate }] = await Promise.all([startPglite(folder), import("drizzle-orm/pglite"), import("drizzle-orm/pglite/migrator")]);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}

export async function startPglite(folder?: string): Promise<PGlite> {
  const [{ PGlite }, { pg_trgm }] = await Promise.all([import("@electric-sql/pglite"), import("@electric-sql/pglite/contrib/pg_trgm")]);
  if (folder) mkdirSync(path.dirname(folder), { recursive: true });
  return PGlite.create({ ...(folder ? { dataDir: folder } : {}), extensions: { pg_trgm } });
}

/** All tables as SQL for one schema of the demo database. The extension is there once, for the whole database. */
export function tablesFor(name: string): string {
  const { entries } = JSON.parse(readFileSync(path.join(migrationsFolder, "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
  return entries.map((e) => readFileSync(path.join(migrationsFolder, `${e.tag}.sql`), "utf8")).join("\n")
    .replace(/CREATE EXTENSION[^;]*;/gi, "").replaceAll('"public".', `"${name}".`);
}

/**
 * The application's tables in one schema. Every call says which schema it means, so two of these on one database never mix.
 * With "read only" PostgreSQL itself refuses every change, whatever the code above it does.
 */
export async function schemaDb(client: PGlite, name: string, access: "read write" | "read only" = "read write"): Promise<Db> {
  const { drizzle } = await import("drizzle-orm/pglite");
  const inside: PGlite["transaction"] = (run) => client.transaction(async (tx) => {
    await tx.query(`set local search_path to "${name}", public`);
    if (access === "read only") await tx.query("set transaction read only");
    return run(tx);
  });
  const view = { transaction: inside, query: (...call: Parameters<PGlite["query"]>) => inside((tx) => tx.query(...call)) };
  return drizzle({ client: view as unknown as PGlite, schema }) as unknown as Db;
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
