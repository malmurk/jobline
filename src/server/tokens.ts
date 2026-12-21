import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { AppError } from "./errors";

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");
export const newToken = (): string => randomBytes(32).toString("base64url");

const sign = (secret: string, body: string): Buffer =>
  createHmac("sha256", secret).update(`quote-approval:${body}`).digest();

/** Marks a browser in which this person has signed in before. */
export const deviceSignature = (secret: string, email: string, name: string): Buffer =>
  createHmac("sha256", secret).update(`known-device:${name}:${email}`).digest();

/** The link a customer gets: quote id and expiry, signed. Nothing about it is stored. */
export function makeApprovalToken(secret: string, quoteId: string, expiresAt: Date): string {
  const body = Buffer.from(JSON.stringify({ q: quoteId, e: expiresAt.getTime() })).toString("base64url");
  return `${body}.${sign(secret, body).toString("base64url")}`;
}

export function readApprovalToken(secret: string, token: string, now: Date): string {
  const invalid = new AppError(403, "link_invalid", "This link is not valid. Ask for a new one.");
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) throw invalid;
  const given = Buffer.from(signature, "base64url");
  const expected = sign(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid;
  const { q, e } = JSON.parse(Buffer.from(body, "base64url").toString()) as { q: string; e: number };
  if (now.getTime() > e) {
    throw new AppError(403, "link_expired", "This link has expired. Ask for a new one.");
  }
  return q;
}

const COST = 2 ** 15;

const derive = (password: string, salt: Buffer, cost: number): Promise<Buffer> =>
  new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 32, { N: cost, r: 8, p: 1, maxmem: 256 * cost * 8 }, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST, salt.toString("base64url"), key.toString("base64url")].join("$");
}

const NOBODY = ["scrypt", COST, "A".repeat(22), "A".repeat(43)].join("$");

export async function passwordMatches(password: string, stored: string | null): Promise<boolean> {
  // Unknown users cost the same time as known ones, so the reply does not reveal who has an account.
  const [, cost, salt, key] = (stored ?? NOBODY).split("$");
  const expected = Buffer.from(key!, "base64url");
  const actual = await derive(password, Buffer.from(salt!, "base64url"), Number(cost));
  return timingSafeEqual(expected, actual) && stored !== null;
}
