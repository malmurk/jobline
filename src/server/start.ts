import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { readConfig, type Config } from "./config";
import { openPglite, openPostgres, type Db } from "./db/client";
import { settings, users } from "./db/schema";
import type { Server } from "./http";
import { DEMO_SIZE, seed } from "./seed";
import { hashPassword } from "./tokens";

/** Fills an empty database: the demo company in demo mode, otherwise one owner from the environment. */
async function firstRun(db: Db, config: Config, env: NodeJS.ProcessEnv) {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  if (row) return;
  if (config.demo) return seed(db, DEMO_SIZE, new Date());
  if (!env.OWNER_EMAIL || !env.OWNER_PASSWORD || env.OWNER_PASSWORD.length < 10) {
    throw new Error("The database is empty. Set DEMO_MODE=1, or OWNER_EMAIL and OWNER_PASSWORD (10 characters or more) for the first account.");
  }
  const passwordHash = await hashPassword(env.OWNER_PASSWORD);
  await db.transaction(async (tx) => {
    await tx.insert(settings).values({ companyName: env.COMPANY_NAME || "My company", companyAddress: "" }).onConflictDoNothing();
    await tx.insert(users).values({ email: env.OWNER_EMAIL!.trim().toLowerCase(), name: "Owner", role: "owner", passwordHash }).onConflictDoNothing();
  });
}

/** Puts the demo back to its first state. The lock stops two servers from doing it twice. */
export async function resetDemoIfDue(db: Db, hours: number, now: Date): Promise<Date> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(741854)`);
    const [row] = await tx.select({ at: settings.seededAt }).from(settings).where(eq(settings.id, 1));
    if (row?.at && now.getTime() - row.at.getTime() < hours * 3_600_000) return row.at;
    await seed(tx, DEMO_SIZE, now);
    return now;
  });
}

interface Running extends Server {
  seededAt: Date | null;
  resetting: Promise<Date> | null;
}

async function start(): Promise<Running> {
  const config = readConfig(process.env);
  const { db } = config.databaseUrl ? await openPostgres(config.databaseUrl) : await openPglite(path.join(config.dataFolder, "db"));
  await firstRun(db, config, process.env);
  return { db, config, clock: () => new Date(), seededAt: null, resetting: null };
}

// Pages and routes are separate bundles in one process; the database must be opened once for both.
const shared = globalThis as { joblineServer?: Promise<Running> };

export async function getServer(): Promise<Server> {
  const starting = (shared.joblineServer ??= start().catch((error: unknown) => {
    shared.joblineServer = undefined;
    throw error;
  }));
  const server = await starting;
  if (server.config.demo) {
    const now = server.clock();
    const due = !server.seededAt || now.getTime() - server.seededAt.getTime() >= server.config.demoResetHours * 3_600_000;
    if (due) {
      server.resetting ??= resetDemoIfDue(server.db, server.config.demoResetHours, now).finally(() => { server.resetting = null; });
      server.seededAt = await server.resetting;
    }
  }
  return server;
}
