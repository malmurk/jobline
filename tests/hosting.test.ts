// What a public demo needs, from the second security review of 2026-12-22. Each finding has its number there.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq, isNull } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { actions, call, runAction, type ActionName, type Caller } from "@/server/actions";
import { readConfig } from "@/server/config";
import { schemaDb } from "@/server/db/client";
import { files, imports, invoices, jobs, users } from "@/server/db/schema";
import { DEMO, DemoCopies } from "@/server/demo";
import { readSpreadsheet } from "@/server/documents/sheets";
import { postgresCode } from "@/server/errors";
import { handleApi, routes, type Server } from "@/server/http";
import { answer, ORIGIN, TODAY } from "./helpers/app";
import { book, HEAD, rowAt } from "./helpers/xlsx";

const usual = structuredClone(DEMO);
let now = new Date(`${TODAY}T10:00:00Z`);
const pass = (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); };
const folders: string[] = [];
const newFolder = () => {
  mkdirSync(".cache", { recursive: true });
  folders.push(mkdtempSync(path.join(".cache", "hosting-")));
  return path.join(folders.at(-1)!, "db");
};
const config: Server["config"] = {
  databaseUrl: null, dataFolder: "", secret: "test-secret-test-secret-test-secret", demo: true, demoResetHours: 6, origin: ORIGIN, secureCookies: false, trustProxy: true,
};
const serverOn = (demo: DemoCopies): Server => ({ get db() { return demo.untouched; }, demo, config, clock: () => now });
const openDemo = (folder = newFolder()) => DemoCopies.open(folder, 6, () => now);
afterEach(() => { Object.assign(DEMO, structuredClone(usual)); });
afterAll(() => {
  for (const f of folders) try { rmSync(f, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Windows may still hold the files; .cache is ignored by git */ }
});

const size = (item: string, without = ""): number => {
  if (path.basename(item) === without) return 0;
  const info = statSync(item);
  return info.isDirectory() ? readdirSync(item).reduce((sum, name) => sum + size(path.join(item, name), without), 0) : info.size;
};
const MB = 2 ** 20;

const send = (server: Server, method: string, address: string, { cookie = "", from = "198.51.100.1", body }: { cookie?: string; from?: string; body?: unknown } = {}) => handleApi(server, new Request(`${ORIGIN}${address}`, {
  method, headers: { origin: ORIGIN, cookie, "x-forwarded-for": from, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}));
const form = (name: string, content: Uint8Array | string) => {
  const data = new FormData();
  data.set("file", new File([typeof content === "string" ? content : new Uint8Array(content)], name));
  return data;
};
const upload = (server: Server, address: string, data: FormData, cookie = "", from = "198.51.100.1") =>
  handleApi(server, new Request(`${ORIGIN}${address}`, { method: "POST", headers: { origin: ORIGIN, cookie, "x-forwarded-for": from }, body: data }));
const visit = (server: Server, from?: string, cookie?: string) => send(server, "POST", "/api/session/view-as", { body: { role: "owner" }, ...(from === undefined ? {} : { from }), ...(cookie ? { cookie } : {}) });
const cookiesOf = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const enter = async (server: Server, from?: string) => {
  const response = await visit(server, from);
  expect(response.status).toBe(200);
  return cookiesOf(response);
};

describe("the company every new visitor gets a copy of (N1)", () => {
  let demo: DemoCopies;
  let server: Server;
  let client: PGlite;
  let schema: string;
  beforeAll(async () => {
    demo = await openDemo();
    server = serverOn(demo);
    ({ client, template: { schema } } = demo as unknown as { client: PGlite; template: { schema: string } });
  });
  afterAll(() => demo.close());

  /** A checksum of every row of every table. */
  const everything = async () => {
    const { rows } = await client.query<{ name: string }>("select tablename as name from pg_tables where schemaname = $1 order by 1", [schema]);
    expect(rows.length).toBeGreaterThan(15);
    const sums: Record<string, string> = {};
    for (const { name } of rows) sums[name] = (await client.query<{ sum: string }>(`select count(*) || ' ' || md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as sum from "${schema}"."${name}" t`)).rows[0]!.sum;
    return sums;
  };

  it("cannot be changed by any action or route without a copy, even with the rights of its owner", async () => {
    // Everything a write needs is put there first, around the protection. Then each write is tried for real.
    const db = await schemaDb(client, schema);
    const [owner] = await db.select().from(users).where(eq(users.role, "owner"));
    const actor = { id: owner!.id, name: owner!.name, role: owner!.role, visitorId: null };
    const real: Caller = { db, config: { ...config, demo: false }, actor, now };
    const newJob = async () => (await call(real, "jobs.create", { customer: { name: `C ${randomUUID()}` }, title: "Sign" })).jobId;
    const draft = { items: [{ description: "Sign", quantityMilli: 1000, unitPriceCents: 100_00, taxBp: 2000 }], discountKind: "none" as const, discountValue: 0, depositBp: 5000, validUntil: "2026-07-01" };
    const drafted = async () => {
      const jobId = await newJob();
      const { quoteId } = await call(real, "quotes.create", { jobId });
      await call(real, "quotes.save", { quoteId, lockVersion: 1, draft });
      return { jobId, quoteId };
    };
    const sent = async () => {
      const made = await drafted();
      return { ...made, token: (await call(real, "quotes.send", { quoteId: made.quoteId })).path.slice(3) };
    };
    const approved = async () => {
      const made = await sent();
      await call(real, "quotes.recordDecision", { quoteId: made.quoteId, approve: true, by: "C" });
      return made;
    };
    const pay = (jobId: string, amountCents: number) => ({ jobId, amountCents, method: "bank" as const, paidOn: TODAY, requestId: randomUUID() });
    const paidAhead = await approved();
    await call(real, "payments.record", { ...pay(paidAhead.jobId, 50_00), acceptAhead: true });
    const [file] = await db.insert(files).values({ jobId: paidAhead.jobId, name: "a.pdf", mime: "application/pdf", size: 4, officeOnly: false, data: new Uint8Array(4), uploadedBy: actor.id, uploadedByName: "x", createdAt: now }).returning({ id: files.id });
    const [sheet] = await db.insert(imports).values({ fileName: "a.csv", sheet: [["Customer", "Title"], ["New one", "Sign"]], headerRow: 0, uploadedBy: actor.id, createdAt: now }).returning({ id: imports.id });
    const [invoice] = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.kind, "deposit")).limit(1);
    const [customer] = await db.select({ id: jobs.customerId }).from(jobs).limit(1);
    const link = await sent();
    const { body: names, ...who } = { body: "Rude words", email: "new@test.example", role: "owner" as const, password: "correct horse battery" };

    const writes: Partial<Record<ActionName, unknown>> = {
      "jobs.create": { customer: { name: "Rude words" }, title: "t" },
      "jobs.update": { jobId: await newJob(), version: 1, changes: { title: names } },
      "jobs.move": { jobId: (await approved()).jobId, from: "approved", to: "in_production" },
      "notes.add": { jobId: await newJob(), body: names },
      "files.remove": { fileId: file!.id },
      "quotes.create": { jobId: await newJob() },
      "quotes.save": { quoteId: (await drafted()).quoteId, lockVersion: 2, draft },
      "quotes.send": { quoteId: (await drafted()).quoteId },
      "quotes.recordDecision": { quoteId: (await sent()).quoteId, approve: true, by: names },
      "public.decide": { token: link.token, approve: true, name: names },
      "invoices.issueDeposit": { jobId: (await approved()).jobId },
      "invoices.issueFinal": { jobId: (await approved()).jobId },
      "invoices.credit": { invoiceId: invoice!.id, reason: names, rebill: true },
      "payments.record": { ...pay((await approved()).jobId, 1), acceptAhead: true },
      "payments.refund": pay(paidAhead.jobId, 1),
      "customers.update": { customerId: customer!.id, version: 1, customer: { name: "Rude customer" } },
      "imports.commit": { importId: sheet!.id, mapping: { customer: 0, title: 1 }, taxBp: 0 },
      "users.create": { ...who, name: names },
      "users.update": { userId: actor.id, name: names },
      "settings.update": { companyName: names, companyAddress: "x", defaultTaxBp: 0, defaultDepositBp: 0, paymentDays: 1 },
    };
    // A new action that writes has to be added here.
    expect(Object.keys(writes).sort()).toEqual(Object.entries(actions).filter(([, a]) => a.writes).map(([name]) => name).sort());

    const before = await everything();
    const refusals: Record<string, string> = {};
    const refused = (label: string, work: Promise<unknown>) => work.then(() => { refusals[label] = "worked"; }, (e: unknown) => { refusals[label] = postgresCode(e) ?? String(e); });
    for (const demoMode of [false, true]) {
      const forged: Caller = { ...real, db: server.db, config: { ...config, demo: demoMode } };
      for (const [name, input] of Object.entries(writes)) await refused(`${name} ${demoMode}`, runAction(name, input, forged));
    }
    // The routes that are no actions, called behind the check of the session as well.
    const forged: Caller = { ...real, db: server.db };
    const request = (address: string, body: string | FormData, cookie = "") => new Request(`${ORIGIN}${address}`, { method: "POST", headers: { origin: ORIGIN, cookie, ...(typeof body === "string" ? { "content-type": "application/json" } : {}) }, body });
    const withRoute = (label: string, method: string) => routes.find((r) => r.label === label && r.method === method)!;
    const tried: [string, string, Request, string?][] = [
      ["/api/session", "POST", request("/api/session", JSON.stringify({ email: "a@test.example", password: "x" }))],
      ["/api/session", "DELETE", request("/api/session", "", "jobline=x")],
      ["/api/jobs/{jobId}/files", "POST", request("/", form("a.pdf", "%PDF-1.4")), paidAhead.jobId],
      ["/api/imports", "POST", request("/", form("a.csv", "Customer;Title\nA;B"))],
    ];
    for (const [label, method, message, part] of tried) await refused(`${method} ${label}`, withRoute(label, method).run(server, message, forged, part));
    expect(routes.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.label}`).sort())
      .toEqual([...tried.map(([label, method]) => `${method} ${label}`), "POST /api/actions/{name}", "POST /api/session/view-as"].sort());
    expect(new Set(Object.values(refusals)), JSON.stringify(refusals)).toEqual(new Set(["25006"]));

    // The same as a stranger on the network does it: no cookie, an invented one, and somebody else's session without the place.
    const place = await enter(server);
    for (const cookie of ["", "jobline_visitor=invented", place.split("; ")[0]!]) {
      expect(await answer(send(server, "POST", "/api/actions/public.decide", { cookie, body: writes["public.decide"] }))).toBe("403 no_copy");
      for (const [name, input] of Object.entries(writes)) if (name !== "public.decide") expect(await answer(send(server, "POST", `/api/actions/${name}`, { cookie, body: input }))).toBe("401 sign_in");
      expect((await send(server, "DELETE", "/api/session", { cookie })).status).toBe(200);
      expect((await upload(server, "/api/imports", form("a.csv", "Customer;Title\nA;B"), cookie)).status).toBe(401);
      expect(await answer(send(server, "POST", "/api/session", { cookie, body: { email: "a@test.example", password: "x" } }))).toBe("403 no_copy");
    }
    expect(await everything()).toEqual(before);
    expect((await send(server, "GET", `/api/public/quote-pdf?token=${link.token}`)).status).toBe(200); // looking is fine

    // None of these was refused for another reason: with a database that can be written to, each one works.
    for (const [name, input] of Object.entries(writes)) await expect(runAction(name, input, real), name).resolves.toBeTruthy();
    expect(await everything()).not.toEqual(before);
  });

  it("stays read-only after it has been written again", async () => {
    pass(6 * 60 + 1);
    await enter(server);
    await expect(server.db.update(jobs).set({ title: "Rude" }).where(and(eq(jobs.stage, "quoted"), isNull(jobs.outcome)))).rejects.toThrow();
  });
});

describe("the disk (N2)", () => {
  it("holds a short log, and the log is not counted as data", async () => {
    Object.assign(DEMO, { copies: 25, makeRoomMs: 0, bytes: 180 * MB });
    const folder = newFolder();
    const demo = await openDemo(folder);
    let longest = 0;
    for (let i = 0; i < 40; i++) {
      await demo.make(`v${i}`, null);
      await demo.hasRoom();
      longest = Math.max(longest, size(path.join(folder, "pg_wal")));
      pass(1);
    }
    expect(longest / MB).toBeLessThan(72); // cleaning up after dropped copies included
    expect(await demo.hasRoom()).toBe(true);
    Object.assign(DEMO, { bytes: size(folder, "pg_wal") + 5 * MB });
    (demo as unknown as { size: { at: number } }).size.at = 0;
    expect(await demo.hasRoom()).toBe(true);
    await demo.close();
    // And a restart leaves nothing of the earlier visitors behind.
    const again = await openDemo(folder);
    expect(size(folder) / MB).toBeLessThan(90);
    expect(again.count).toBe(0);
    await again.close();
  });

  it("recovers by itself: a full demo says how long to wait, and has room again when copies are given up", async () => {
    const folder = newFolder();
    const demo = await openDemo(folder);
    const server = serverOn(demo);
    const a = await enter(server, "198.51.100.1");
    const b = await enter(server, "198.51.100.2");
    // Room for what is there now, and for nothing more.
    Object.assign(DEMO, { bytes: size(folder, "pg_wal") - MB });
    (demo as unknown as { size: { at: number } }).size.at = 0;
    const job = { customer: { name: "New" }, title: "t" };
    const refused = await send(server, "POST", "/api/actions/jobs.create", { cookie: b, body: job });
    expect(await answer(refused.clone())).toBe("503 demo_full");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(200);
    expect(await answer(visit(server, "198.51.100.3"))).toBe("503 demo_full");
    pass(4);
    expect((await send(server, "POST", "/api/actions/me", { cookie: b, body: {} })).status).toBe(200);
    pass(2); // a has been away for 6 minutes, b for 2
    const c = await enter(server, "198.51.100.3");
    for (const [cookie, status] of [[a, 401], [b, 200], [c, 200]] as const) expect((await send(server, "POST", "/api/actions/me", { cookie, body: {} })).status).toBe(status);
    pass(121); // everybody has left
    await (demo as unknown as { sweep(): Promise<void> }).sweep();
    expect(demo.count).toBe(0);
    await demo.checkRoom(null);
    await demo.close();
  });

  it("is limited for each copy, so one visitor cannot use it up for the others", async () => {
    const demo = await openDemo();
    const server = serverOn(demo);
    const greedy = await enter(server, "198.51.100.1");
    const other = await enter(server, "198.51.100.2");
    Object.assign(DEMO, { copyBytes: 5 * MB });
    const job = { customer: { name: "New" }, title: "t" };
    let last = "";
    for (let i = 0; i < 12 && last !== "429 demo_limit"; i++) {
      const up = (await (await upload(server, "/api/imports", form("a.csv", `Customer;Title\n${Array.from({ length: 1_000 }, (_, k) => `Acme;${i} ${k} ${"t".repeat(150)}`).join("\n")}`), greedy)).json()) as { importId: string; mapping: object };
      last = await answer(send(server, "POST", "/api/actions/imports.commit", { cookie: greedy, body: { importId: up.importId, mapping: up.mapping, taxBp: 0 } }));
    }
    expect(last).toBe("429 demo_limit");
    expect(await answer(send(server, "POST", "/api/actions/jobs.create", { cookie: other, body: job }))).toBe("200 ok");
    expect((await visit(server, "198.51.100.1", greedy)).status).toBe(200); // changing the role still works
    await demo.close();
  });
});

describe("new copies (N3, N4)", () => {
  let demo: DemoCopies;
  let server: Server;
  beforeAll(async () => { demo = await openDemo(); server = serverOn(demo); });
  afterAll(() => demo.close());

  it("are limited for one address by the hour, an IPv6 network counts as one, and others still get in", async () => {
    Object.assign(DEMO, { newPerAddress: { most: 3, ms: 3_600_000 } });
    for (let i = 1; i <= 3; i++) await enter(server, `2001:db8:1:1::${i}`);
    const refused = await visit(server, "2001:db8:1:1:ffff::9");
    expect(await answer(refused.clone())).toBe("429 demo_busy");
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(3_000);
    await enter(server, "2001:db8:1:2::1");
    // An invented address in front, a port behind, and an IPv4 address written as IPv6 are all the same visitor.
    for (const from of ["10.0.0.1, 192.0.2.7", "192.0.2.7:4711", "::ffff:192.0.2.7"]) await enter(server, from);
    expect(await answer(visit(server, "10.9.9.9, 192.0.2.7"))).toBe("429 demo_busy");
    pass(61);
    await enter(server, "2001:db8:1:1::1");
  });

  it("take at most 8 places for one IPv6 network", async () => {
    pass(300);
    for (let i = 1; i <= 10; i++) await enter(server, `2001:db8:5:5::${i.toString(16)}`);
    const { copies } = demo as unknown as { copies: Map<string, { address: string }> };
    expect([...copies.values()].filter((c) => c.address.startsWith("2001:db8:5:5")).length).toBe(8);
  });

  it("are limited for everybody together", async () => {
    pass(300);
    Object.assign(DEMO, { newInAll: { most: 4, ms: 180_000 } });
    for (let i = 1; i <= 4; i++) await enter(server, `198.51.100.${i}`);
    const refused = await visit(server, "198.51.100.5");
    expect(await answer(refused.clone())).toBe("503 demo_full");
    expect(Number(refused.headers.get("retry-after"))).toBeLessThanOrEqual(180);
    pass(4);
    await enter(server, "198.51.100.5");
  });

  it("asked for by one address in a pile leave a place in line for others", async () => {
    pass(300);
    const pile = Array.from({ length: 12 }, () => visit(server, "198.51.100.66"));
    await new Promise((r) => setTimeout(r, 100));
    expect((await visit(server, "203.0.113.8")).status).toBe(200);
    const answers = await Promise.all(pile.map(answer));
    expect([answers.filter((a) => a === "200 ok").length, answers.filter((a) => a === "429 demo_busy").length]).toEqual([6, 6]);
  });

  it("are not made for a visitor who reloads, opens tabs or changes the role, however often", async () => {
    pass(300);
    const mine = await enter(server, "203.0.113.5");
    const { count } = demo;
    Object.assign(DEMO, { newPerAddress: { most: 1, ms: 3_600_000 }, newInAll: { most: 1, ms: 180_000 } });
    const tabs = await Promise.all(Array.from({ length: 60 }, () => visit(server, "203.0.113.5", mine)));
    expect(new Set(tabs.map((t) => t.status))).toEqual(new Set([200]));
    expect(demo.count).toBe(count);
  });

  it("need a proxy that names the address, or the demo does not start in public", () => {
    const env = { NODE_ENV: "production", DATA_DIR: ".", DEMO_MODE: "1", APP_ORIGIN: "https://demo.example", APP_SECRET: "s".repeat(32) } as NodeJS.ProcessEnv;
    expect(() => readConfig(env)).toThrow("TRUST_PROXY=1");
    expect(readConfig({ ...env, TRUST_PROXY: "1" })).toMatchObject({ demo: true, trustProxy: true });
    expect(readConfig({ ...env, APP_ORIGIN: "http://localhost:4310" })).toMatchObject({ demo: true, trustProxy: false }); // on the own computer
  });

  it("without an address in the header share one limit instead of having none", async () => {
    pass(300);
    Object.assign(DEMO, { newPerAddress: { most: 2, ms: 3_600_000 } });
    for (const from of ["", "not an address"]) await enter(server, from);
    expect(await answer(visit(server, "something else"))).toBe("429 demo_busy");
  });
});

describe("heavy work (N5, N6)", () => {
  let demo: DemoCopies;
  let server: Server;
  let bad: string;
  let good: string;
  const [here, there] = ["198.51.100.66", "203.0.113.77"];
  beforeAll(async () => {
    demo = await openDemo();
    server = serverOn(demo);
    bad = await enter(server, here);
    good = await enter(server, there);
  });
  afterAll(() => demo.close());

  it("a number format without an end does not keep the reader busy", async () => {
    const file = book({
      rows: HEAD + rowAt(2), styles: `<numFmts><numFmt numFmtId="200" formatCode="${"[".repeat(2_000_000)}"/></numFmts><cellXfs><xf numFmtId="200"/></cellXfs>`,
    });
    expect(file.length).toBeLessThan(10_000);
    const start = performance.now();
    expect((await readSpreadsheet(file)).length).toBe(2);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("one visitor's pile of slow files does not keep another visitor waiting for more than one of them", async () => {
    const slow = book({ rows: HEAD + Array.from({ length: 4_000 }, (_, i) => rowAt(i + 2)).join(""), shared: "<si><t>word</t></si>".repeat(400_000) });
    const order: string[] = [];
    const pile = Array.from({ length: 12 }, () => upload(server, "/api/imports", form("slow.xlsx", slow), bad, here).then(async (r) => { const a = await answer(r); order.push(a); return a; }));
    await new Promise((r) => setTimeout(r, 150));
    const mine = upload(server, "/api/imports", form("s.csv", "Customer;Title\nA;B"), good, there).then(async (r) => { const a = await answer(r); order.push(`mine ${a}`); return a; });
    expect(await mine).toBe("200 ok");
    expect(order.filter((o) => o === "200 ok").length).toBeLessThanOrEqual(1);
    const answers = await Promise.all(pile);
    expect(answers.filter((a) => a === "200 ok").length).toBe(2);
    expect(answers.filter((a) => a === "429 busy").length).toBe(10);
  });

  it("previews, exports and PDFs run one at a time, with a limit for each visitor, and others get their turn", async () => {
    const up = (await (await upload(server, "/api/imports", form("s.csv", `Customer;Title\n${Array.from({ length: 3_000 }, (_, i) => `Customer ${i};t`).join("\n")}`), bad, here)).json()) as { importId: string };
    const preview = () => send(server, "POST", "/api/actions/imports.preview", { cookie: bad, from: here, body: { importId: up.importId, mapping: { customer: 0, title: 1 }, taxBp: 0 } });
    const [job] = await demo.untouched.select({ id: jobs.id }).from(jobs).limit(1);
    const get = (address: string) => () => send(server, "GET", address, { cookie: bad, from: here });
    for (const heavy of [preview, get("/api/export?list=jobs"), get(`/api/jobs/${job!.id}/pdf`)]) {
      let done = 0;
      const pile = Array.from({ length: 20 }, () => heavy().then(async (r) => { const a = await answer(r); if (a === "200 ok") done += 1; return a; }));
      await new Promise((r) => setTimeout(r, 0));
      expect((await send(server, "GET", `/api/jobs/${job!.id}/pdf`, { cookie: good, from: there })).status).toBe(200);
      expect(done).toBeLessThanOrEqual(3);
      const answers = await Promise.all(pile);
      expect([answers.filter((a) => a === "200 ok").length, answers.filter((a) => a === "429 busy").length]).toEqual([8, 12]);
      await new Promise((r) => setTimeout(r, 2_100)); // the last break, 2 seconds at most, still holds a place
    }
  });
});

describe("a full demo (N7)", () => {
  it("answers 503 with the time to wait, in the API and as a plain page, and lets its visitors go on", async () => {
    Object.assign(DEMO, { copies: 1 });
    const demo = await openDemo();
    const server = serverOn(demo);
    const mine = await enter(server);
    const full = await visit(server, "203.0.113.9");
    expect([full.status, Number(full.headers.get("retry-after"))]).toEqual([503, 300]);
    expect(await full.json()).toEqual({ error: { code: "demo_full", message: "All places in the demo are taken. Try again in 5 minutes." } });

    const shared = globalThis as { joblineServer?: unknown };
    shared.joblineServer = Promise.resolve(server);
    try {
      const { proxy } = await import("@/proxy");
      const open = (address: string, cookie = "") => proxy(new NextRequest(`${ORIGIN}${address}`, { headers: { cookie, "x-forwarded-for": "203.0.113.9" } }));
      for (const address of ["/", "/sign-in"]) {
        const page = await open(address);
        expect([page.status, page.headers.get("retry-after"), page.headers.get("content-type")]).toEqual([503, "300", "text/html; charset=utf-8"]);
        expect(await page.text()).toContain("All places in the demo are taken. Try again in 5 minutes.");
      }
      expect((await open("/sign-in", mine)).status).toBe(200);
      pass(6);
      expect((await open("/sign-in")).status).toBe(200);
    } finally {
      shared.joblineServer = undefined;
    }
    await demo.close();
  });

  it("is understood when the error comes from another bundle", async () => {
    vi.resetModules();
    const { AppError: Other } = await import("@/server/errors");
    const server = { config, clock: () => now, get db(): never { throw new Other(503, "demo_full", "Full.", undefined, 60); } } as unknown as Server;
    const response = await send(server, "GET", "/api/health");
    expect([response.status, response.headers.get("retry-after")]).toEqual([503, "60"]);
  });
});

describe("a first start that was cut off (N8)", () => {
  it("is repaired by the next one, because the mark is written before anything else", async () => {
    const folder = newFolder();
    const first = openDemo(folder); // everything up to the first wait has happened now
    expect(existsSync(folder) ? readdirSync(folder) : []).toEqual(["JOBLINE_DEMO"]);
    await (await first).close();
    // What a kill in the middle leaves behind.
    for (const name of readdirSync(folder)) if (!["JOBLINE_DEMO", "PG_VERSION", "base"].includes(name)) rmSync(path.join(folder, name), { recursive: true, force: true });
    const next = await openDemo(folder);
    await next.make("v", null);
    await next.close();
  });

  it("does not touch a folder without the mark", async () => {
    const folder = newFolder();
    mkdirSync(folder);
    writeFileSync(path.join(folder, "something.txt"), "mine");
    await expect(openDemo(folder)).rejects.toThrow("was not made by the demo");
    expect(readFileSync(path.join(folder, "something.txt"), "utf8")).toBe("mine");
  });
});

describe("the link of a lost job (13)", () => {
  it("cannot approve or decline", async () => {
    const demo = await openDemo();
    const server = serverOn(demo);
    const mine = await enter(server);
    const act = async <T>(name: string, body: unknown) => (await send(server, "POST", `/api/actions/${name}`, { cookie: mine, body })).json() as Promise<T>;
    const { jobId } = await act<{ jobId: string }>("jobs.create", { customer: { name: "C" }, title: "t" });
    const { quoteId } = await act<{ quoteId: string }>("quotes.create", { jobId });
    await act("quotes.save", { quoteId, lockVersion: 1, draft: { items: [{ description: "Sign", quantityMilli: 1000, unitPriceCents: 543_21, taxBp: 0 }], discountKind: "none", discountValue: 0, depositBp: 0, validUntil: "2026-12-30" } });
    const { path: link } = await act<{ path: string }>("quotes.send", { quoteId });
    await act("jobs.move", { jobId, from: "quoted", to: "closed", outcome: "lost" });
    for (const approve of [true, false]) expect(await answer(send(server, "POST", "/api/actions/public.decide", { cookie: mine, body: { token: link.slice(3), approve, name: "C" } }))).toBe("403 link_invalid");
    expect(await act("jobs.get", { jobId })).toMatchObject({ job: { stage: "closed", outcome: "lost" }, office: { quotes: [{ status: "sent" }] } });
    await demo.close();
  });
});
