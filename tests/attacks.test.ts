// The attacks from the security review of 2026-12-22 that worked. Each one must stay shut.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi, type Server } from "@/server/http";
import { answer, App, NOW, ORIGIN, pgliteApp } from "./helpers/app";
import { book, HEAD, lie, rowAt } from "./helpers/xlsx";

const PASSWORD = "correct horse battery";

describe("a hostile spreadsheet", () => {
  let app: App;
  let office: string;
  beforeAll(async () => { app = await pgliteApp(); office = await app.cookie("office"); });
  afterAll(() => app.close());
  const send = (name: string, bytes: Uint8Array | string) => answer(app.upload("/api/imports", office, name, bytes));

  it("with one row numbered two billion is refused", async () => {
    const file = book({ rows: HEAD + rowAt(2_000_000_000) });
    expect(file.length).toBeLessThan(3_000);
    expect(await send("rows.xlsx", file)).toBe("413 too_many_rows");
  });

  it("with one long text shown in 80,000 cells is refused", async () => {
    const cells = (r: number) => Array.from({ length: 20 }, (_, i) => `<c r="${String.fromCharCode(65 + i)}${r}" t="s"><v>0</v></c>`).join("");
    const rows = HEAD + Array.from({ length: 4_000 }, (_, i) => `<row r="${i + 2}">${cells(i + 2)}</row>`).join("");
    expect(await send("shared.xlsx", book({ rows, shared: `<si><t>${"y".repeat(5_000)}</t></si>` }))).toBe("413 too_much_text");
  });

  it("that lies about its unpacked size is stopped while unpacking", async () => {
    const file = lie(book({ rows: HEAD + rowAt(2), shared: `<si><t>${"a".repeat(80 * 2 ** 20)}</t></si>` }));
    expect(file.length).toBeLessThan(200_000);
    expect(await send("lie.xlsx", file)).toBe("413 file_too_large");
  });

  it("full of names that look alike is checked in a moment", async () => {
    let state = 7;
    const letters = () => Array.from({ length: 10 }, () => "bcdfghjklmnpqrstvwxz"[(state = (state * 48271) % 2147483647) % 20]).join("");
    const csv = `Customer;Title\n${Array.from({ length: 5_000 }, () => `aaa${"e".repeat(177)}${letters()};t`).join("\n")}`;
    const response = await app.upload("/api/imports", office, "names.csv", csv);
    const { importId } = (await response.json()) as { importId: string };
    const start = performance.now();
    expect(await answer(app.action("imports.preview", { importId, mapping: { customer: 0, title: 1 }, taxBp: 0 }, office))).toBe("200 ok");
    expect(performance.now() - start).toBeLessThan(2_500);
    const { counts } = await app.do("office", "imports.preview", { importId, mapping: { customer: 0, title: 1 }, taxBp: 0 });
    expect(counts.namesNotCompared).toBeGreaterThan(0); // and it says so
  });

  it("with thousands of characters in an email or a price is checked in a moment", async () => {
    const csv = `Customer;Title;Email;Price\n${Array.from({ length: 400 }, (_, i) => `C${i};t;a@${"b.".repeat(2_400)}@;1${" 1".repeat(2_400)}x`).join("\n")}`;
    const response = await app.upload("/api/imports", office, "long.csv", csv);
    const { importId } = (await response.json()) as { importId: string };
    const start = performance.now();
    expect(await answer(app.action("imports.preview", { importId, mapping: { customer: 0, title: 1, email: 2, price: 3 }, taxBp: 0 }, office))).toBe("200 ok");
    expect(performance.now() - start).toBeLessThan(1_500);
  });
});

/** The server as it starts in real life, on a folder of its own. */
const shared = globalThis as { joblineServer?: unknown };
const folders: string[] = [];
const newFolder = () => {
  mkdirSync(".cache", { recursive: true });
  folders.push(mkdtempSync(path.join(".cache", "attack-")));
  return folders.at(-1)!;
};
const start = async (folder: string, env: Record<string, string>): Promise<Server> => {
  shared.joblineServer = undefined;
  for (const [k, v] of Object.entries({ DATA_DIR: folder, APP_ORIGIN: ORIGIN, DEMO_MODE: "", DATABASE_URL: "", OWNER_EMAIL: "", OWNER_PASSWORD: "", ...env })) vi.stubEnv(k, v);
  return (await import("@/server/start")).getServer();
};
const stop = async (server: Server) => {
  await (server.db as unknown as { $client?: { close?(): Promise<void> } }).$client?.close?.();
  await (server as Server & { demo?: { close(): Promise<void> } }).demo?.close();
};
const ask = (server: Server, method: string, address: string, cookie = "", body?: unknown) => handleApi(server, new Request(`${ORIGIN}${address}`, {
  method, headers: { origin: ORIGIN, cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}));
const act = async <T = Record<string, never>>(server: Server, cookie: string, name: string, input: unknown = {}) => {
  const response = await ask(server, "POST", `/api/actions/${name}`, cookie, input);
  return { status: response.status, text: await response.clone().text(), body: (await response.json()) as T };
};
const upload = (server: Server, cookie: string, address: string, name: string, content: string) => {
  const form = new FormData();
  form.set("file", new File([content], name));
  return handleApi(server, new Request(`${ORIGIN}${address}`, { method: "POST", headers: { origin: ORIGIN, cookie }, body: form }));
};
const cookiesOf = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const visit = async (server: Server, role: string, cookie = "") => {
  const response = await ask(server, "POST", "/api/session/view-as", cookie, { role });
  expect(`${role} ${response.status}`).toBe(`${role} 200`);
  return cookiesOf(response);
};
afterAll(() => {
  vi.unstubAllEnvs();
  shared.joblineServer = undefined;
  for (const f of folders) try { rmSync(f, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Windows may still hold the files; .cache is ignored by git */ }
});

describe("demo mode on a real database", () => {
  it("refuses to start and deletes nothing", async () => {
    const folder = newFolder();
    const owner = { OWNER_EMAIL: "boss@test.example", OWNER_PASSWORD: PASSWORD, COMPANY_NAME: "Real Company" };
    const signIn = async (server: Server) => cookiesOf(await ask(server, "POST", "/api/session", "", { email: owner.OWNER_EMAIL, password: PASSWORD }));
    let server = await start(folder, owner);
    expect((await act(server, await signIn(server), "jobs.create", { customer: { name: "Real client" }, title: "Real work" })).status).toBe(200);
    await stop(server);
    await expect(start(folder, { DEMO_MODE: "1" }).then(() => "started")).rejects.toThrow("was not made by the demo");
    server = await start(folder, owner);
    expect((await act<{ total: number }>(server, await signIn(server), "customers.list", { search: "Real client" })).body.total).toBe(1);
    await stop(server);
  });
});

describe("visitors of the public demo", () => {
  let server: Server;
  beforeAll(async () => { server = await start(newFolder(), { DEMO_MODE: "1" }); });
  afterAll(() => stop(server));

  it("never see what another visitor typed, uploaded or changed", async () => {
    const a = await visit(server, "owner");
    const b = await visit(server, "owner");
    const sheet = (await (await upload(server, a, "/api/imports", "my-customers.csv", "Customer;Contact;Title\nReal Client Ltd;Jane Private;Shop sign")).json()) as { importId: string; mapping: object };
    expect((await act(server, a, "imports.commit", { importId: sheet.importId, mapping: sheet.mapping, taxBp: 2000 })).status).toBe(200);
    const { body: { jobs: [job] } } = await act<{ jobs: { id: string }[] }>(server, a, "jobs.list", { search: "Real Client" });
    const file = (await (await upload(server, a, `/api/jobs/${job!.id}/files`, "contract.pdf", "%PDF-1.4 private")).json()) as { fileId: string };
    await act(server, a, "notes.add", { jobId: job!.id, body: "Private note" });
    expect((await ask(server, "GET", `/api/files/${file.fileId}`, a)).status).toBe(200);

    expect((await act<{ total: number }>(server, b, "customers.list", { search: "Real Client" })).body.total).toBe(0);
    expect((await act<{ total: number }>(server, b, "jobs.list", { search: "Real Client" })).body.total).toBe(0);
    expect((await act(server, b, "jobs.get", { jobId: job!.id })).status).toBe(404);
    expect((await ask(server, "GET", `/api/files/${file.fileId}`, b)).status).toBe(404);
    expect((await act(server, b, "imports.preview", { importId: sheet.importId, mapping: sheet.mapping, taxBp: 2000 })).status).toBe(404);
  });

  it("cannot take the roles away from the others", async () => {
    const a = await visit(server, "owner");
    const b = await visit(server, "crew");
    const { body: users } = await act<{ id: string; role: string }[]>(server, a, "users.list");
    for (const u of users) await act(server, a, "users.update", u.role === "owner" ? { userId: u.id, name: "Rude Word" } : { userId: u.id, active: false });
    expect((await act(server, b, "me")).status).toBe(200);
    expect((await act(server, await visit(server, "office", b), "me")).status).toBe(200);
    expect((await act(server, await visit(server, "owner"), "me")).text).not.toContain("Rude Word");
  });

  it("cannot put their words on a page that others can open", async () => {
    const a = await visit(server, "owner");
    await act(server, a, "settings.update", { companyName: "Example Bank Security", companyAddress: "Call 0900 000 000", defaultTaxBp: 2000, defaultDepositBp: 0, paymentDays: 14 });
    const { body: { jobId } } = await act<{ jobId: string }>(server, a, "jobs.create", { customer: { name: "Dear customer" }, title: "verify your card" });
    const { body: { quoteId } } = await act<{ quoteId: string }>(server, a, "quotes.create", { jobId });
    const draft = { items: [{ description: "Enter your PIN", quantityMilli: 1000, unitPriceCents: 100, taxBp: 0 }], discountKind: "none", discountValue: 0, depositBp: 0, message: "" };
    const far = await act(server, a, "quotes.save", { quoteId, lockVersion: 1, draft: { ...draft, validUntil: "9999-12-31" } });
    const soon = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    if (far.status !== 200) await act(server, a, "quotes.save", { quoteId, lockVersion: 1, draft: { ...draft, validUntil: soon } });
    const { body: { path: link } } = await act<{ path: string }>(server, a, "quotes.send", { quoteId });
    expect((await act(server, a, "public.quote", { token: link.slice(3) })).text).toContain("Enter your PIN"); // the visitor's own browser
    for (const other of ["", await visit(server, "owner")]) {
      const seen = await act(server, other, "public.quote", { token: link.slice(3) });
      expect(seen.text).not.toMatch(/Bank|0900|PIN/);
      expect(seen.status).toBe(404);
      expect((await ask(server, "GET", `/api/public/quote-pdf?token=${link.slice(3)}`, other)).status).toBe(404);
    }
    expect(far.status).toBe(422);
  });

  it("run out of room long before the disk does, also by saving one large quote again and again", async () => {
    const a = await visit(server, "owner");
    const { body: { jobId } } = await act<{ jobId: string }>(server, a, "jobs.create", { customer: { name: "S" }, title: "t" });
    const { body: { quoteId } } = await act<{ quoteId: string }>(server, a, "quotes.create", { jobId });
    const items = Array.from({ length: 200 }, (_, i) => ({ description: `${i}`.padEnd(500, "x"), quantityMilli: 1000, unitPriceCents: 1, taxBp: 0 }));
    const soon = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    let saved = 0;
    for (let lockVersion = 1; lockVersion <= 298; lockVersion++) {
      const { status } = await act(server, a, "quotes.save", { quoteId, lockVersion, draft: { items, discountKind: "none", discountValue: 0, depositBp: 0, validUntil: soon, message: "" } });
      if (status !== 200) { expect(status).toBe(429); break; }
      saved += 1;
    }
    expect(saved).toBeGreaterThan(20);
    expect(saved * 100_000).toBeLessThan(16 * 2 ** 20);
  });
});

describe("limits that one person could use against another", () => {
  let app: App;
  beforeAll(async () => {
    app = await pgliteApp();
    await app.do("owner", "users.create", { email: "boss@test.example", name: "Boss", role: "owner", password: PASSWORD });
  });
  beforeEach(() => { app.now = NOW; });
  afterEach(() => { Object.assign(app.config, { demo: false, trustProxy: false }); });
  afterAll(() => app.close());

  it("made-up approval links do not use up the approvals of real customers", async () => {
    const jobId = await app.job();
    const { quoteId } = await app.do("office", "quotes.create", { jobId });
    await app.do("office", "quotes.save", { quoteId, lockVersion: 1, draft: { items: [{ description: "Sign", quantityMilli: 1000, unitPriceCents: 100, taxBp: 0 }], discountKind: "none", discountValue: 0, depositBp: 0, validUntil: "2026-06-20" } });
    const { path: link } = await app.do("office", "quotes.send", { quoteId });
    app.config.demo = true;
    const decide = (token: string) => answer(app.action("public.decide", { token, approve: true, name: "n" }));
    for (let i = 0; i < 301; i++) expect(await decide("x.y")).toBe("403 link_invalid");
    expect(await decide(link.slice(3))).toBe("200 ok");
  });

  const signIn = (password: string, from: string, cookie = "") => app.post("/api/session", { email: "boss@test.example", password }, cookie, { "x-forwarded-for": from });

  it("a stranger's wrong passwords do not lock the owner out behind a proxy", async () => {
    app.config.trustProxy = true;
    for (let i = 0; i < 10; i++) expect(await answer(signIn(`wrong ${i}`, "203.0.113.66"))).toBe("401 wrong_login");
    expect(await answer(signIn(PASSWORD, "203.0.113.66"))).toBe("429 too_many_attempts");
    expect(await answer(signIn(PASSWORD, "198.51.100.7"))).toBe("200 ok");
  });

  it("nor without one, in a browser the owner has used before", async () => {
    app.now = new Date(NOW.getTime() + 3_600_000);
    const known = cookiesOf(await signIn(PASSWORD, ""));
    await Promise.all(Array.from({ length: 100 }, (_, i) => signIn(`wrong ${i}`, "")));
    expect(await answer(signIn(PASSWORD, ""))).toBe("429 too_many_attempts"); // guessing is still limited
    expect(await answer(signIn(PASSWORD, "", known))).toBe("200 ok");
    const forged = known.replace(/(jobline_device=[^.]+\.)..../, "$1AAAA");
    expect(forged).not.toBe(known);
    expect(await answer(signIn(PASSWORD, "", forged))).toBe("429 too_many_attempts");
  });

  it("the known browser gets ten guesses as well, not more", async () => {
    app.now = new Date(NOW.getTime() + 2 * 3_600_000);
    const known = cookiesOf(await signIn(PASSWORD, ""));
    for (let i = 0; i < 10; i++) expect(await answer(signIn(`wrong ${i}`, "", known))).toBe("401 wrong_login");
    expect(await answer(signIn(PASSWORD, "", known))).toBe("429 too_many_attempts");
  });

  it("the link of a job closed as lost shows nothing any more", async () => {
    const { jobId, quoteId } = await app.approvedJob();
    const next = await app.do("office", "quotes.create", { jobId });
    const { path: link } = await app.do("office", "quotes.send", { quoteId: next.quoteId });
    expect(quoteId).not.toBe(next.quoteId);
    await app.do("office", "jobs.move", { jobId, from: "approved", to: "closed", outcome: "lost" });
    expect(await answer(app.action("public.quote", { token: link.slice(3) }))).toBe("403 link_invalid");
  });
});
