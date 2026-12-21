import path from "node:path";
import { eq } from "drizzle-orm";
import { readConfig } from "./config";
import { openPglite, openPostgres, type Db } from "./db/client";
import { settings, users } from "./db/schema";
import { DemoCopies, isDemoFolder } from "./demo";
import type { Server } from "./http";
import { hashPassword } from "./tokens";

/** Makes the first owner of an empty database from the environment. */
async function firstRun(db: Db, env: NodeJS.ProcessEnv) {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  if (row) return;
  if (!env.OWNER_EMAIL || !env.OWNER_PASSWORD || env.OWNER_PASSWORD.length < 10) {
    throw new Error("The database is empty. Set DEMO_MODE=1, or OWNER_EMAIL and OWNER_PASSWORD (10 characters or more) for the first account.");
  }
  const passwordHash = await hashPassword(env.OWNER_PASSWORD);
  await db.transaction(async (tx) => {
    await tx.insert(settings).values({ companyName: env.COMPANY_NAME || "My company", companyAddress: "" }).onConflictDoNothing();
    await tx.insert(users).values({ email: env.OWNER_EMAIL!.trim().toLowerCase(), name: "Owner", role: "owner", passwordHash }).onConflictDoNothing();
  });
}

async function start(): Promise<Server> {
  if (process.env.NEXT_PHASE === "phase-production-build") throw new Error("A build does not open the database.");
  const config = readConfig(process.env);
  const clock = () => new Date();
  const folder = path.join(config.dataFolder, "db");
  if (config.demo) {
    if (config.databaseUrl) throw new Error("DEMO_MODE=1 and DATABASE_URL are both set. The demo keeps a database of its own in DATA_DIR and never uses another one. Take one of the two out.");
    const demo = await DemoCopies.open(folder, config.demoResetHours, clock);
    return { get db() { return demo.untouched; }, demo, config, clock };
  }
  if (!config.databaseUrl && isDemoFolder(folder)) throw new Error(`The database in ${folder} belongs to the demo. Set DATA_DIR to another folder.`);
  if (config.secureCookies && !config.trustProxy) {
    console.warn("TRUST_PROXY is not 1, so guesses at passwords are limited per account and not per address. Set it when a proxy in front of the application adds X-Forwarded-For.");
  }
  const { db } = config.databaseUrl ? await openPostgres(config.databaseUrl) : await openPglite(folder);
  await firstRun(db, process.env);
  return { db, config, clock };
}

// Pages and routes are separate bundles in one process; the database must be opened once for both.
const shared = globalThis as { joblineServer?: Promise<Server> };

export const getServer = (): Promise<Server> =>
  (shared.joblineServer ??= start().catch((error: unknown) => {
    shared.joblineServer = undefined;
    throw error;
  }));
