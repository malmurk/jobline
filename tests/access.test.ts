// Who may do what, asked over HTTP with real session cookies and ids a curious person could guess.
import { randomUUID } from "node:crypto";
import { readSheet } from "read-excel-file/node";
import PDFDocument from "pdfkit";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { actions } from "@/server/actions";
import { answer, App, pgliteApp, TODAY } from "./helpers/app";

/** Written by hand on purpose: a role added to an action by mistake makes this list disagree. */
const PUBLIC = ["public.quote", "public.decide"];
const CREW = ["me", "jobs.board", "jobs.list", "jobs.get", "jobs.move", "notes.add"];
const OWNER_ONLY = ["users.list", "users.create", "users.update", "settings.get", "settings.update"];
const names = Object.keys(actions).filter((n) => !PUBLIC.includes(n));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

let app: App;
let owner: string;
let office: string;
let crew: string;
/** Assigned to crew, with money on it. */
let mine: { jobId: string; quoteId: string; invoiceId: string; openFile: string; officeFile: string };
/** Assigned to somebody else. */
let theirs: { jobId: string; quoteId: string; invoiceId: string; fileId: string };

const fileIn = async (jobId: string, name: string, officeOnly = false) =>
  ((await (await app.upload(`/api/jobs/${jobId}/files`, office, name, PNG, { officeOnly: String(officeOnly) })).json()) as { fileId: string }).fileId;

beforeAll(async () => {
  app = await pgliteApp();
  [owner, office, crew] = await Promise.all([app.cookie("owner"), app.cookie("office"), app.cookie("crew")]);
  // 987.65 net, 1,185.18 with tax, 592.59 deposit: numbers that appear nowhere else.
  const a = await app.approvedJob({ assign: ["crew"], prices: [987_65], title: "Harbour sign" });
  const b = await app.approvedJob({ assign: ["crew2"], prices: [987_65], title: "Secret sign" });
  const first = await app.do("office", "invoices.issueDeposit", { jobId: a.jobId });
  const second = await app.do("office", "invoices.issueDeposit", { jobId: b.jobId });
  await app.pay(a.jobId, 592_59);
  await app.do("office", "notes.add", { jobId: a.jobId, body: "They still argue about 987.65", officeOnly: true });
  mine = { ...a, invoiceId: first.invoiceId, openFile: await fileIn(a.jobId, "drawing.png"), officeFile: await fileIn(a.jobId, "supplier-offer.png", true) };
  theirs = { ...b, invoiceId: second.invoiceId, fileId: await fileIn(b.jobId, "plan.png") };
});
afterAll(() => app.close());

describe("every action", () => {
  it.each(names)("%s is closed to people who are not signed in", async (name) => {
    expect(await answer(app.action(name, {}))).toBe("401 sign_in");
    expect(await answer(app.action(name, {}, "jobline=made-up-token"))).toBe("401 sign_in");
  });
  it.each(names.filter((n) => !CREW.includes(n)))("%s is closed to crew", async (name) => {
    expect(await answer(app.action(name, {}, crew))).toBe("403 not_allowed");
  });
  it.each(OWNER_ONLY)("%s is closed to office", async (name) => {
    expect(await answer(app.action(name, {}, office))).toBe("403 not_allowed");
  });
  it("has no other name to call", async () => {
    for (const name of ["constructor", "__proto__", "toString", "jobs.delete"]) {
      expect(await answer(app.action(name, {}, owner))).toBe("404 not_found");
    }
  });
});

describe("crew with valid input and real ids", () => {
  it("cannot change or read money, quotes, customers, imports or accounts, not even on their own job", async () => {
    const before = await app.do("office", "jobs.get", { jobId: mine.jobId });
    const money = { jobId: mine.jobId, amountCents: 1, method: "cash", paidOn: TODAY, requestId: randomUUID() };
    const tries: [string, unknown][] = [
      ["payments.record", money], ["payments.refund", money], ["payments.list", {}], ["money.overview", {}],
      ["invoices.list", {}], ["invoices.issueFinal", { jobId: mine.jobId }], ["invoices.credit", { invoiceId: mine.invoiceId, reason: "x", rebill: false }],
      ["quotes.create", { jobId: mine.jobId }], ["quotes.link", { quoteId: mine.quoteId }], ["quotes.recordDecision", { quoteId: mine.quoteId, approve: false, by: "me" }],
      ["jobs.create", { customer: { name: "Mine" }, title: "Mine" }], ["jobs.update", { jobId: mine.jobId, version: before.job.version, changes: { title: "Mine" } }],
      ["files.remove", { fileId: mine.openFile }], ["customers.list", {}], ["staff.list", {}],
      ["users.create", { email: "me@test.example", name: "Me", role: "owner", password: "long enough password" }],
      ["users.update", { userId: app.ids.crew, role: "owner" }], ["settings.get", {}],
    ];
    for (const [name, input] of tries) expect(`${name} ${await answer(app.action(name, input, crew))}`).toBe(`${name} 403 not_allowed`);
    expect(await app.do("office", "jobs.get", { jobId: mine.jobId })).toEqual(before);
    expect(await app.do("owner", "users.list", {})).toHaveLength(5);
  });

  it("gets the same 404 for a job of someone else as for one that does not exist", async () => {
    for (const jobId of [theirs.jobId, randomUUID()]) {
      expect(await answer(app.action("jobs.get", { jobId }, crew))).toBe("404 not_found");
      expect(await answer(app.action("jobs.move", { jobId, from: "approved", to: "in_production" }, crew))).toBe("404 not_found");
      expect(await answer(app.action("notes.add", { jobId, body: "hello" }, crew))).toBe("404 not_found");
      expect(await answer(app.fetch(`/api/jobs/${jobId}/pdf`, { cookie: crew }))).toBe("404 not_found");
      expect(await answer(app.upload(`/api/jobs/${jobId}/files`, crew, "a.png", PNG))).toBe("404 not_found");
    }
    expect((await app.do("office", "jobs.get", { jobId: theirs.jobId })).job.stage).toBe("approved");
  });

  it("does not find a job of someone else in the board, the list, the search or the export", async () => {
    for (const [name, input] of [["jobs.board", {}], ["jobs.list", {}], ["jobs.list", { search: "secret" }], ["jobs.list", { assigneeId: app.ids.crew2 }]] as const) {
      const text = await (await app.action(name, input, crew)).text();
      expect(text).not.toContain("Secret sign");
    }
    const sheet = await readSheet(Buffer.from(await (await app.fetch("/api/export?list=jobs", { cookie: crew })).arrayBuffer()));
    expect(sheet.flat()).toContain("Harbour sign");
    expect(sheet.flat()).not.toContain("Secret sign");
  });

  it("gets no quote or invoice PDF, own job or not", async () => {
    for (const path of [`/api/quotes/${mine.quoteId}/pdf`, `/api/invoices/${mine.invoiceId}/pdf`, `/api/quotes/${theirs.quoteId}/pdf`, `/api/invoices/${theirs.invoiceId}/pdf`]) {
      expect(await answer(app.fetch(path, { cookie: crew }))).toBe("403 not_allowed");
      expect(await answer(app.fetch(path))).toBe("401 sign_in");
      expect((await app.fetch(path, { cookie: office })).status).toBe(200);
    }
  });

  it("downloads files of the own job, but not office files or files of other jobs", async () => {
    expect((await app.fetch(`/api/files/${mine.openFile}`, { cookie: crew })).status).toBe(200);
    expect(await answer(app.fetch(`/api/files/${mine.officeFile}`, { cookie: crew }))).toBe("404 not_found");
    expect(await answer(app.fetch(`/api/files/${theirs.fileId}`, { cookie: crew }))).toBe("404 not_found");
    expect(await answer(app.fetch(`/api/files/${mine.openFile}`))).toBe("401 sign_in");
    expect((await app.fetch(`/api/files/${mine.officeFile}`, { cookie: office })).status).toBe(200);
  });

  it("cannot export any list but jobs, or upload a spreadsheet", async () => {
    for (const list of ["customers", "invoices", "payments", "money"]) {
      expect(await answer(app.fetch(`/api/export?list=${list}`, { cookie: crew }))).toBe("403 not_allowed");
    }
    expect(await answer(app.upload("/api/imports", crew, "jobs.csv", "Customer;Title\nA;B"))).toBe("403 not_allowed");
  });
});

describe("prices", () => {
  const AMOUNTS = /987[.,]?65|1[.,]?185[.,]?18|592[.,]?59|197[.,]?53/;
  const MONEY_KEY = /cents|price|money|paid|owed|invoic|quote|deposit|discount|tax|payment/i;
  const keysOf = (value: unknown): string[] =>
    value && typeof value === "object" ? Object.entries(value).flatMap(([k, v]) => [...(Array.isArray(value) ? [] : [k]), ...keysOf(v)]) : [];

  it("never reach crew in an answer, by value or by field name", async () => {
    const asks: [string, unknown][] = [["me", {}], ["jobs.board", {}], ["jobs.list", {}], ["jobs.get", { jobId: mine.jobId }]];
    let officeSaw = 0;
    for (const [name, input] of asks) {
      const text = await (await app.action(name, input, crew)).text();
      expect(text).not.toMatch(AMOUNTS);
      expect(keysOf(JSON.parse(text)).filter((k) => MONEY_KEY.test(k))).toEqual([]);
      if (AMOUNTS.test(await (await app.action(name, input, office)).text())) officeSaw += 1;
    }
    expect(officeSaw).toBe(3); // the same search does find the prices for the office
  });

  it("are not in the crew export", async () => {
    const read = async (cookie: string) => JSON.stringify(await readSheet(Buffer.from(await (await app.fetch("/api/export?list=jobs", { cookie })).arrayBuffer())));
    expect(await read(crew)).not.toMatch(AMOUNTS);
    expect(await read(crew)).not.toMatch(/agreed|invoiced|owed|paid/i);
    expect(await read(office)).toMatch(AMOUNTS);
  });

  it("are not on the job sheet, and neither are office notes, whoever prints it", async () => {
    const text = vi.spyOn(PDFDocument.prototype, "text");
    try {
      for (const cookie of [crew, office, owner]) {
        text.mockClear();
        expect((await app.fetch(`/api/jobs/${mine.jobId}/pdf`, { cookie })).status).toBe(200);
        const printed = text.mock.calls.map((c) => String(c[0])).join("\n");
        expect(printed).toContain("Harbour sign");
        expect(printed).not.toMatch(AMOUNTS);
      }
      text.mockClear();
      await app.fetch(`/api/invoices/${mine.invoiceId}/pdf`, { cookie: office });
      expect(text.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(AMOUNTS);
    } finally {
      text.mockRestore();
    }
  });
});
