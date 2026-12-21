// Sessions, cookies, request checks, uploads, downloads, demo limits and the first start.
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_UPLOAD_BYTES, DEMO_WRITES } from "@/server/actions";
import { readConfig } from "@/server/config";
import { demoUsage, sessions } from "@/server/db/schema";
import { resetDemoIfDue } from "@/server/start";
import { answer, App, NOW, ORIGIN, pgliteApp } from "./helpers/app";

const PASSWORD = "correct horse battery";
const PDF = "%PDF-1.7 tiny";
let app: App;
let ada: string;

beforeAll(async () => {
  app = await pgliteApp();
  ada = (await app.do("owner", "users.create", { email: "Ada@Test.example", name: "Ada", role: "office", password: PASSWORD })).userId;
});
beforeEach(() => {
  app.now = NOW;
  Object.assign(app.config, { demo: false, secureCookies: false, trustProxy: false });
});
afterAll(() => app.close());

const signIn = (email: string, password: string, headers: Record<string, string> = {}) => app.post("/api/session", { email, password }, undefined, headers);
const cookieOf = (response: Response) => response.headers.getSetCookie()[0]!.split(";")[0]!;
const later = (minutes: number) => { app.now = new Date(NOW.getTime() + minutes * 60_000); };

describe("sessions", () => {
  it("signs in with a password and sets a cookie scripts cannot read", async () => {
    const response = await signIn(" ada@test.EXAMPLE ", PASSWORD);
    const cookie = response.headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/^jobline=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600$/);
    expect(await (await app.action("me", {}, cookieOf(response))).json()).toMatchObject({ name: "Ada", role: "office" });
    const [row] = await app.db.select().from(sessions).where(eq(sessions.userId, ada));
    expect(cookie).not.toContain(row!.tokenHash); // only the hash is stored
  });

  it("uses a Secure __Host- cookie in production", async () => {
    app.config.secureCookies = true;
    expect((await signIn("ada@test.example", PASSWORD)).headers.getSetCookie()[0]).toMatch(/^__Host-jobline=.*; HttpOnly; SameSite=Lax; .*; Secure$/);
  });

  it("gives the same answer for a wrong password and an unknown person", async () => {
    const wrong = await signIn("ada@test.example", "wrong password");
    const unknown = await signIn("nobody@test.example", PASSWORD);
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(await answer(signIn("owner@test.example", ""))).toBe("401 wrong_login"); // an account without a password
  });

  it("stops guessing after 10 tries in 15 minutes, also with the right password", async () => {
    await app.do("owner", "users.create", { email: "guess@test.example", name: "G", role: "crew", password: PASSWORD });
    for (let i = 0; i < 10; i++) expect(await answer(signIn("guess@test.example", `guess ${i}`))).toBe("401 wrong_login");
    expect(await answer(signIn("GUESS@test.example", PASSWORD))).toBe("429 too_many_attempts");
    later(16);
    expect(await answer(signIn("guess@test.example", PASSWORD))).toBe("200 ok");
  });

  it("limits one address over many accounts behind a proxy, by the address the proxy added", async () => {
    app.config.trustProxy = true;
    const from = (i: number) => ({ "x-forwarded-for": `10.0.0.${i}, 203.0.113.9` }); // the first part is what a visitor can invent
    await Promise.all(Array.from({ length: 50 }, (_, i) => signIn(`p${i}@test.example`, "x", from(i))));
    expect(await answer(signIn("ada@test.example", PASSWORD, from(99)))).toBe("429 too_many_attempts");
    expect(await answer(signIn("ada@test.example", PASSWORD, { "x-forwarded-for": "203.0.113.10" }))).toBe("200 ok");
  });

  it("ends when the person signs out, after 14 days, and when the account changes", async () => {
    const open = async () => cookieOf(await signIn("ada@test.example", PASSWORD));
    const me = (cookie: string) => answer(app.action("me", {}, cookie));
    const first = await open();
    const second = await open();
    const out = await app.fetch("/api/session", { method: "DELETE", cookie: first });
    expect(out.headers.getSetCookie()[0]).toMatch(/^jobline=; .*Max-Age=0/);
    expect([await me(first), await me(second)]).toEqual(["401 sign_in", "200 ok"]);
    later(14 * 24 * 60 + 1);
    expect(await me(second)).toBe("401 sign_in");
    app.now = NOW;
    const third = await open();
    await app.do("owner", "users.update", { userId: ada, active: false });
    expect(await me(third)).toBe("401 sign_in");
    expect(await answer(signIn("ada@test.example", PASSWORD))).toBe("401 wrong_login");
    await app.do("owner", "users.update", { userId: ada, active: true });
    expect(await answer(signIn("ada@test.example", PASSWORD))).toBe("200 ok");
  });

  it("has a View as switcher in demo mode only", async () => {
    expect(await answer(app.post("/api/session/view-as", { role: "owner" }))).toBe("404 not_found");
    app.config.demo = true;
    const response = await app.post("/api/session/view-as", { role: "crew" });
    expect(await (await app.action("me", {}, cookieOf(response))).json()).toMatchObject({ role: "crew", demo: true });
    expect(await answer(app.post("/api/session/view-as", { role: "admin" }))).toBe("422 invalid_input");
  });
});

describe("requests", () => {
  it("that change something must come from our own page", async () => {
    const cookie = await app.cookie("owner");
    const body = JSON.stringify({ customer: { name: "Evil" }, title: "Evil" });
    const send = (headers: Record<string, string>) =>
      answer(app.fetch("/api/actions/jobs.create", { method: "POST", body, cookie, headers: { "content-type": "application/json", ...headers } }));
    expect(await send({ origin: "https://evil.example" })).toBe("403 other_site");
    expect(await send({ origin: "null" })).toBe("403 other_site");
    expect(await send({ origin: "" })).toBe("403 other_site");
    expect(await send({ origin: ORIGIN, "sec-fetch-site": "cross-site" })).toBe("403 other_site");
    expect(await answer(app.fetch("/api/session", { method: "DELETE", cookie, headers: { origin: "https://evil.example" } }))).toBe("403 other_site");
    expect(await send({ origin: ORIGIN, "content-type": "text/plain" })).toBe("415 not_json");
    expect((await app.do("owner", "jobs.list", { search: "evil" })).total).toBe(0);
    expect(await send({ origin: ORIGIN, "sec-fetch-site": "same-origin" })).toBe("200 ok");
  });

  it("with a bad body, a bad id or a wrong path get a clear refusal", async () => {
    const cookie = await app.cookie("owner");
    const send = (body: string) => answer(app.fetch("/api/actions/me", { method: "POST", body, cookie, headers: { "content-type": "application/json" } }));
    expect(await send("{")).toBe("400 not_json");
    expect(await send(JSON.stringify({ x: "y".repeat(2 * 1024 * 1024) }))).toBe("413 too_large");
    expect(await answer(app.action("jobs.get", { jobId: "1' or 1=1" }, cookie))).toBe("422 invalid_input");
    expect(await answer(app.fetch("/api/files/..%2f..%2fetc", { cookie }))).toBe("404 not_found");
    expect(await answer(app.fetch("/api/actions/me", { cookie }))).toBe("404 not_found"); // GET never runs an action
    expect(await answer(app.fetch("/api/nothing"))).toBe("404 not_found");
    expect(await (await app.fetch("/api/health")).json()).toEqual({ ok: true, today: "2026-06-15" });
  });

  it("that fail inside do not show the reason to the visitor", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await app.fetch("/api/actions/me", { method: "POST", body: "{}", headers: { "content-type": "application/json" }, cookie: "jobline=x" });
    expect(response.status).toBe(401);
    const broken = new App({ db: null as never, close: async () => undefined });
    const failed = await broken.fetch("/api/health");
    expect([failed.status, await failed.json()]).toEqual([500, { error: { code: "server_error", message: "Something went wrong. Nothing was saved." } }]);
    log.mockRestore();
  });
});

describe("files", () => {
  it("are taken by content, not by name, up to 5 MB", async () => {
    const cookie = await app.cookie("office");
    const where = `/api/jobs/${await app.job()}/files`;
    expect(await answer(app.upload(where, cookie, "photo.png", "<html><script>alert(1)</script>"))).toBe("415 file_type");
    expect(await answer(app.upload(where, cookie, "drawing.svg", "<svg onload=alert(1)>"))).toBe("415 file_type");
    expect(await answer(app.upload(where, cookie, "big.pdf", PDF.padEnd(5 * 1024 * 1024 + 1, "x")))).toBe("413 file_too_large");
    expect(await answer(app.upload(where, cookie, "huge.pdf", PDF.padEnd(6 * 1024 * 1024, "x")))).toBe("413 too_large");
    expect(await answer(app.post(where, { file: "x" }, cookie))).toBe("415 not_a_form");
    expect(await answer(app.upload(where, cookie, "ok.pdf", PDF))).toBe("200 ok");
  });

  it("come back as a download that cannot run as a page", async () => {
    const cookie = await app.cookie("office");
    const jobId = await app.job();
    const { fileId, name } = (await (await app.upload(`/api/jobs/${jobId}/files`, cookie, "..\\..\\ev\"il<é>.pdf", PDF)).json()) as { fileId: string; name: string };
    expect(name).not.toMatch(/["<>\\/]/);
    const response = await app.fetch(`/api/files/${fileId}`, { cookie });
    expect(await response.text()).toBe(PDF);
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "application/pdf", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "no-store",
    });
    await app.do("office", "files.remove", { fileId });
    expect(await answer(app.fetch(`/api/files/${fileId}`, { cookie }))).toBe("404 not_found");
  });
});

describe("the public demo", () => {
  const visit = async () => {
    app.config.demo = true;
    const response = await app.post("/api/session/view-as", { role: "office" });
    const cookies = response.headers.getSetCookie().map((c) => c.split(";")[0]!);
    return { cookie: cookies.join("; "), visitorId: cookies[1]!.split("=")[1]! };
  };

  it("caps the changes one visitor can make, also when the visitor changes role", async () => {
    const { cookie, visitorId } = await visit();
    const jobId = await app.job();
    await app.db.insert(demoUsage).values({ visitorId, writes: DEMO_WRITES - 1 });
    const note = (c: string) => answer(app.action("notes.add", { jobId, body: "hi" }, c));
    expect(await note(cookie)).toBe("200 ok");
    expect(await note(cookie)).toBe("429 demo_limit");
    const again = await app.post("/api/session/view-as", { role: "owner" }, cookie);
    expect(await note(again.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "))).toBe("429 demo_limit");
    expect(await answer(app.action("jobs.get", { jobId }, cookie))).toBe("200 ok"); // reading goes on
    expect(await note((await visit()).cookie)).toBe("200 ok");
  });

  it("caps the uploads of one visitor", async () => {
    const { cookie, visitorId } = await visit();
    const jobId = await app.job();
    await app.db.insert(demoUsage).values({ visitorId, uploadBytes: DEMO_UPLOAD_BYTES - PDF.length });
    expect(await answer(app.upload(`/api/jobs/${jobId}/files`, cookie, "a.pdf", PDF))).toBe("200 ok");
    expect(await answer(app.upload(`/api/jobs/${jobId}/files`, cookie, "b.pdf", PDF))).toBe("429 demo_limit");
  });

  it("goes back to its first state after some hours, and visitors stay signed in", async () => {
    const demo = await pgliteApp();
    demo.config.demo = true;
    await resetDemoIfDue(demo.db, 6, NOW);
    const cookie = await demo.cookie("owner");
    await demo.do("office", "jobs.create", { customer: { name: "Visitor" }, title: "Rude words" });
    const total = async () => (await demo.do("owner", "jobs.list", {})).total;
    expect(await total()).toBe(401);
    expect(await resetDemoIfDue(demo.db, 6, new Date(NOW.getTime() + 5 * 3_600_000))).toEqual(NOW);
    expect(await total()).toBe(401);
    const at = new Date(NOW.getTime() + 6 * 3_600_000);
    await Promise.all([resetDemoIfDue(demo.db, 6, at), resetDemoIfDue(demo.db, 6, at)]);
    expect(await total()).toBe(400);
    demo.now = at;
    expect(await answer(demo.action("me", {}, cookie))).toBe("200 ok");
    await demo.close();
  });
});

describe("the first start", () => {
  it("refuses to run in production without an origin and a secret", () => {
    const env = { NODE_ENV: "production", DATA_DIR: "." } as NodeJS.ProcessEnv;
    expect(() => readConfig(env)).toThrow("APP_ORIGIN");
    expect(() => readConfig({ ...env, APP_ORIGIN: "https://jobs.example" })).toThrow("APP_SECRET");
    expect(() => readConfig({ ...env, APP_ORIGIN: "https://jobs.example", APP_SECRET: "short" })).toThrow("32 characters");
    expect(readConfig({ ...env, APP_ORIGIN: "https://jobs.example/", APP_SECRET: "s".repeat(32) })).toMatchObject({ origin: "https://jobs.example", secureCookies: true, demo: false });
  });

  it("creates the first owner from the environment, on disk, and keeps the data", async () => {
    mkdirSync(".cache", { recursive: true });
    const folder = mkdtempSync(path.join(".cache", "start-"));
    const shared = globalThis as { joblineServer?: unknown };
    const start = async (extra: Record<string, string>) => {
      shared.joblineServer = undefined;
      for (const [k, v] of Object.entries({ DATA_DIR: folder, APP_ORIGIN: ORIGIN, DEMO_MODE: "", ...extra })) vi.stubEnv(k, v);
      return (await import("@/server/start")).getServer();
    };
    try {
      await expect(start({ OWNER_EMAIL: "", OWNER_PASSWORD: "" })).rejects.toThrow("The database is empty");
      const server = await start({ OWNER_EMAIL: "Boss@Test.example", OWNER_PASSWORD: PASSWORD, COMPANY_NAME: "Real Signs" });
      expect(server.config.secret).toMatch(/^[0-9a-f]{64}$/);
      const { handleApi } = await import("@/server/http");
      const response = await handleApi(server, new Request(`${ORIGIN}/api/session`, {
        method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email: "boss@test.example", password: PASSWORD }),
      }));
      expect(response.status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
      shared.joblineServer = undefined;
      try { rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* PGlite still holds the files on Windows; .cache is ignored by git */ }
    }
  });
});
