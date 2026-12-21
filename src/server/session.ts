import { and, asc, count, eq, gt, lt } from "drizzle-orm";
import type { Role } from "@/domain/roles";
import type { Actor } from "./actions/define";
import type { Config } from "./config";
import type { Db } from "./db/client";
import { loginAttempts, sessions, users } from "./db/schema";
import { AppError } from "./errors";
import { newToken, passwordMatches, sha256 } from "./tokens";

export const SESSION_DAYS = 14;
const WINDOW_MS = 15 * 60_000;
const LIMITS = { email: 10, ip: 50 } as const;

/** The attempt is written before it is counted, so parallel guesses cannot slip under the limit. */
async function countAttempt(db: Db, key: string, limit: number, now: Date) {
  await db.insert(loginAttempts).values({ key, at: now });
  const [row] = await db.select({ n: count() }).from(loginAttempts)
    .where(and(eq(loginAttempts.key, key), gt(loginAttempts.at, new Date(now.getTime() - WINDOW_MS))));
  if (row!.n > limit) {
    throw new AppError(429, "too_many_attempts", "Too many tries. Wait 15 minutes and try again.");
  }
}

async function startSession(db: Db, userId: string, visitorId: string | null, now: Date): Promise<string> {
  const token = newToken();
  await db.delete(sessions).where(lt(sessions.expiresAt, now));
  await db.insert(sessions).values({
    tokenHash: sha256(token), userId, visitorId, createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000),
  });
  return token;
}

export async function login(db: Db, input: { email: string; password: string; ip: string | null }, now: Date): Promise<string> {
  const email = input.email.trim().toLowerCase();
  await db.delete(loginAttempts).where(lt(loginAttempts.at, new Date(now.getTime() - WINDOW_MS)));
  await countAttempt(db, `email:${email}`, LIMITS.email, now);
  if (input.ip) await countAttempt(db, `ip:${input.ip}`, LIMITS.ip, now);
  const [user] = await db.select().from(users).where(and(eq(users.email, email), eq(users.active, true)));
  if (!(await passwordMatches(input.password, user?.passwordHash ?? null)) || !user) {
    throw new AppError(401, "wrong_login", "The email or password is wrong.");
  }
  await db.delete(loginAttempts).where(eq(loginAttempts.key, `email:${email}`));
  return startSession(db, user.id, null, now);
}

/** "View as" in the demo: a session for the first person with that role, no password. */
export async function viewAs(db: Db, config: Pick<Config, "demo">, role: Role, visitorId: string, now: Date): Promise<string> {
  if (!config.demo) throw new AppError(404, "not_found", "Not found.");
  const [user] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.role, role), eq(users.active, true))).orderBy(asc(users.createdAt), asc(users.email)).limit(1);
  if (!user) throw new AppError(404, "not_found", "Not found.");
  return startSession(db, user.id, visitorId, now);
}

export async function whoIs(db: Db, token: string | undefined, now: Date): Promise<Actor | null> {
  if (!token) return null;
  const [row] = await db.select({ id: users.id, name: users.name, role: users.role, visitorId: sessions.visitorId })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, now), eq(users.active, true)));
  return row ?? null;
}

export const logout = (db: Db, token: string) => db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
