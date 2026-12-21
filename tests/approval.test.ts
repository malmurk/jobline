// The customer's approval link: expired, tampered with, used again, or replaced by a newer version.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { events, quotes } from "@/server/db/schema";
import { makeApprovalToken } from "@/server/tokens";
import { answer, App, NOW, pgliteApp } from "./helpers/app";

let app: App;
beforeAll(async () => { app = await pgliteApp(); });
beforeEach(() => { app.now = NOW; });
afterAll(() => app.close());

/** A job with a quote that waits for the customer. */
async function sentQuote(validUntil = "2026-06-20") {
  const jobId = await app.job();
  const { quoteId } = await app.do("office", "quotes.create", { jobId });
  await app.do("office", "quotes.save", {
    quoteId, lockVersion: 1,
    draft: { items: [{ description: "Sign", quantityMilli: 1000, unitPriceCents: 100_00, taxBp: 2000 }], discountKind: "none", discountValue: 0, depositBp: 0, validUntil },
  });
  const { path, expiresAt } = await app.do("office", "quotes.send", { quoteId });
  return { jobId, quoteId, token: path.slice(3), expiresAt };
}
const decide = (token: string, approve = true) => answer(app.action("public.decide", { token, approve, name: "Ada" }));
const statusOf = async (quoteId: string) => (await app.db.select({ s: quotes.status }).from(quotes).where(eq(quotes.id, quoteId)))[0]!.s;

/** Every door the token opens must give the same refusal. */
async function refusedEverywhere(token: string, code: string) {
  expect(await answer(app.action("public.quote", { token }))).toBe(`403 ${code}`);
  expect(await decide(token)).toBe(`403 ${code}`);
  expect(await answer(app.fetch(`/api/public/quote-pdf?token=${encodeURIComponent(token)}`))).toBe(`403 ${code}`);
}

describe("an approval link", () => {
  it("opens the quote and its PDF without signing in", async () => {
    const { token } = await sentQuote();
    expect(await answer(app.action("public.quote", { token }))).toBe("200 ok");
    expect((await app.fetch(`/api/public/quote-pdf?token=${token}`)).headers.get("content-type")).toBe("application/pdf");
  });

  it("stops working after it expires", async () => {
    const { token, quoteId, expiresAt } = await sentQuote();
    app.now = new Date(expiresAt.getTime() + 1);
    await refusedEverywhere(token, "link_expired");
    expect(await statusOf(quoteId)).toBe("sent");
  });

  it("cannot approve once the last day has passed, although it still shows the quote", async () => {
    const { token, quoteId } = await sentQuote();
    app.now = new Date("2026-06-21T00:30:00Z"); // 01:30 on the 21st in Dublin
    expect(await decide(token)).toBe("409 quote_date_passed");
    expect(await statusOf(quoteId)).toBe("sent");
    app.now = new Date("2026-06-20T22:30:00Z"); // 23:30 on the last day
    expect(await decide(token)).toBe("200 ok");
  });

  it("is refused after any change to it", async () => {
    const victim = await sentQuote();
    const other = await sentQuote();
    const [body, signature] = victim.token.split(".") as [string, string];
    const [otherBody] = other.token.split(".") as [string];
    const later = Buffer.from(JSON.stringify({ q: victim.quoteId, e: Date.parse("2099-01-01") })).toString("base64url");
    const forged = [
      `${otherBody}.${signature}`, // another quote under this signature
      `${later}.${signature}`, // more time
      makeApprovalToken("another-secret-another-secret-another", victim.quoteId, victim.expiresAt),
      `${body}.`, body, `.${signature}`, `${victim.token}.x`, `${body}.${signature.slice(0, -4)}`, "nonsense", "..",
      ...[...body].map((c, i) => `${body.slice(0, i)}${c === "A" ? "B" : "A"}${body.slice(i + 1)}.${signature}`),
      ...[...signature.slice(0, -1)].map((c, i) => `${body}.${signature.slice(0, i)}${c === "A" ? "B" : "A"}${signature.slice(i + 1)}`),
    ];
    for (const token of forged) expect(`${token} ${await decide(token)}`).toBe(`${token} 403 link_invalid`);
    await refusedEverywhere(forged[0]!, "link_invalid");
    await refusedEverywhere(forged[1]!, "link_invalid");
    expect(await statusOf(victim.quoteId)).toBe("sent");
    expect(await statusOf(other.quoteId)).toBe("sent");
  });

  it("used again changes nothing, and cannot turn a yes into a no", async () => {
    const { token, quoteId, jobId } = await sentQuote();
    expect(await decide(token)).toBe("200 ok");
    const after = await app.db.select().from(events).where(eq(events.jobId, jobId));
    expect(await decide(token)).toBe("200 ok");
    expect(await decide(token, false)).toBe("409 quote_not_open");
    expect(await statusOf(quoteId)).toBe("approved");
    expect(await app.db.select().from(events).where(eq(events.jobId, jobId))).toEqual(after);
  });

  it("of an older version cannot approve once a newer one is sent", async () => {
    const old = await sentQuote();
    const next = await app.do("office", "quotes.create", { jobId: old.jobId });
    const { path } = await app.do("office", "quotes.send", { quoteId: next.quoteId });
    expect(await decide(old.token)).toBe("409 quote_not_open");
    const view = (await (await app.action("public.quote", { token: old.token })).json()) as { canDecide: boolean; newerVersion: boolean };
    expect(view).toMatchObject({ canDecide: false, newerVersion: true });
    expect(await decide(path.slice(3))).toBe("200 ok");
    expect(await statusOf(old.quoteId)).toBe("superseded");
  });

  it("gives the customer no way into the rest of the application", async () => {
    const { token, jobId } = await sentQuote();
    const text = await (await app.action("public.quote", { token })).text();
    expect(text).not.toContain(jobId);
    expect(await answer(app.action("jobs.get", { jobId, token }))).toBe("401 sign_in");
  });
});
