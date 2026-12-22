import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface Config {
  databaseUrl: string | null;
  dataFolder: string;
  secret: string;
  demo: boolean;
  demoResetHours: number;
  origin: string | null;
  secureCookies: boolean;
  trustProxy: boolean;
}

/** On a local machine a secret is made once and kept next to the local database. */
function localSecret(folder: string): string {
  const file = path.join(folder, "secret");
  if (existsSync(file)) return readFileSync(file, "utf8");
  mkdirSync(folder, { recursive: true });
  const secret = randomBytes(32).toString("hex");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const production = env.NODE_ENV === "production";
  const origin = env.APP_ORIGIN?.replace(/\/$/, "") || null;
  // Without the comment the build takes the folder for a part of the program and packs it, databases and secret included.
  const dataFolder = env.DATA_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), ".data");
  const local = origin !== null && /^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin);
  if (env.APP_SECRET && env.APP_SECRET.length < 32) {
    throw new Error("APP_SECRET must be at least 32 characters");
  }
  if (production && !local) {
    if (!origin) throw new Error("APP_ORIGIN is required in production");
    if (!env.APP_SECRET) throw new Error("APP_SECRET is required in production");
    if (env.DEMO_MODE === "1" && env.TRUST_PROXY !== "1") {
      throw new Error("A public demo needs TRUST_PROXY=1 and a proxy in front that adds X-Forwarded-For. Without it all visitors look like one, and a single person could take every place.");
    }
  }
  return {
    databaseUrl: env.DATABASE_URL || null,
    dataFolder,
    secret: env.APP_SECRET || localSecret(dataFolder),
    demo: env.DEMO_MODE === "1",
    demoResetHours: Number(env.DEMO_RESET_HOURS || 6),
    origin,
    secureCookies: production && !local,
    trustProxy: env.TRUST_PROXY === "1",
  };
}
