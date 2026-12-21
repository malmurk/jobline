import { randomBytes } from "node:crypto";
import { and, asc, count, eq, gt, inArray, lt } from "drizzle-orm";
import type { Role } from "@/domain/roles";
import type { Actor } from "./actions/define";
import type { Config } from "./config";
import type { Db } from "./db/client";
import { loginAttempts, sessions, users } from "./db/schema";
import { AppError } from "./errors";
import { deviceSignature, newToken, passwordMatches, sha256 } from "./tokens";

export const SESSION_DAYS = 14;
const WINDOW_MS = 15 * 60_000;
/** Tries in 15 minutes. `email` counts all strangers together, so it is high: at 10, anyone could lock a person out. */
const LIMITS = { device: 10, emailFromAddress: 10, address: 50, email: 100 } as const;

/**
 * The attempts are written before they are counted, so parallel guesses cannot slip under a limit.
 * A refused try is taken out again: nobody can keep an account locked by going on.
 */
async function countAttempts(db: Db, limits: [key: string, limit: number][], now: Date): Promise<number[]> {
  const written = await db.insert(loginAttempts).values(limits.map(([key]) => ({ key, at: now }))).returning({ id: loginAttempts.id });
  const ids = written.map((w) => w.id);
  for (const [key, limit] of limits) {
    const [row] = await db.select({ n: count() }).from(loginAttempts)
      .where(and(eq(loginAttempts.key, key), gt(loginAttempts.at, new Date(now.getTime() - WINDOW_MS))));
    if (row!.n > limit) {
      await db.delete(loginAttempts).where(inArray(loginAttempts.id, ids));
      throw new AppError(429, "too_many_attempts", "Too many tries. Wait 15 minutes and try again.");
    }
  }
  return ids;
}

/** The part of the cookie that names the browser, when this person has signed in there before. */
function knownDevice(secret: string, email: string, cookie: string | undefined): string | null {
  const [name = "", signature = "", extra] = (cookie ?? "").split(".");
  return name && extra === undefined && deviceSignature(secret, email, name).equals(Buffer.from(signature, "base64url")) ? name : null;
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

interface Login {
  email: string;
  password: string;
  ip: string | null;
  device: string | undefined;
}

/**
 * A browser this person has used before has tries of its own, so a stranger who guesses at the account cannot
 * shut its owner out of it. The cookie proves only that: it gives 10 tries, never a session.
 */
export async function login(db: Db, secret: string, input: Login, now: Date): Promise<{ token: string; device: string }> {
  const email = input.email.trim().toLowerCase();
  await db.delete(loginAttempts).where(lt(loginAttempts.at, new Date(now.getTime() - WINDOW_MS)));
  const known = knownDevice(secret, email, input.device);
  const limits: [string, number][] = known ? [[`device:${known}`, LIMITS.device]] : [
    ...(input.ip ? [[`from:${input.ip} ${email}`, LIMITS.emailFromAddress], [`ip:${input.ip}`, LIMITS.address]] as [string, number][] : []),
    [`email:${email}`, LIMITS.email],
  ];
  const written = await countAttempts(db, limits, now);
  const [user] = await db.select().from(users).where(and(eq(users.email, email), eq(users.active, true)));
  if (!(await passwordMatches(input.password, user?.passwordHash ?? null)) || !user) {
    throw new AppError(401, "wrong_login", "The email or password is wrong.");
  }
  // A right password is not a guess. The count for all strangers stays, or an owner who signs in would reset it for them.
  await db.delete(loginAttempts).where(inArray(loginAttempts.id, written));
  if (known) await db.delete(loginAttempts).where(eq(loginAttempts.key, `device:${known}`));
  const name = known ?? randomBytes(16).toString("base64url");
  return { token: await startSession(db, user.id, null, now), device: `${name}.${deviceSignature(secret, email, name).toString("base64url")}` };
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
