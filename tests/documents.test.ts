// PDFs, exports, accounts and customers.
import PDFDocument from "pdfkit";
import { readSheet } from "read-excel-file/node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EXPORTS } from "@/server/documents/exports";
import { safeText } from "@/server/documents/sheets";
import { DEMO_SIZE, seed } from "@/server/seed";
import { answer, App, codeOf, pgliteApp, TODAY } from "./helpers/app";

let app: App;
let owner: string;
beforeAll(async () => {
  app = await pgliteApp();
  owner = await app.cookie("owner");
});
afterAll(() => app.close());

/** Text is stored in a PDF as glyph numbers, so the words are taken on their way in. */
async function printed(path: string) {
  const text = vi.spyOn(PDFDocument.prototype, "text");
  try {
    const response = await app.fetch(path, { cookie: owner });
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    return { words: text.mock.calls.map((c) => String(c[0])), pages: bytes.toString("latin1").match(/\/Type \/Page\b/g)!.length, name: response.headers.get("content-disposition") };
  } finally {
    text.mockRestore();
  }
}
const sheetOf = async (list: string, cookie = owner) => {
  const response = await app.fetch(`/api/export?list=${list}`, { cookie });
  expect(response.status).toBe(200);
  return readSheet(Buffer.from(await response.arrayBuffer()));
};

describe("PDF", () => {
  it("prints the quote, both invoices and the credit note with the same amounts as the database", async () => {
    const { jobId, quoteId } = await app.approvedJob({ prices: [333_33, 48_01], depositBp: 3333 });
    const quote = await printed(`/api/quotes/${quoteId}/pdf`);
    expect(quote.words).toEqual(expect.arrayContaining(["Item 1", "€333.33", "Tax 20% on €381.34", "€76.27", "€457.61", "Deposit 33.33%", "€152.52"]));
    const deposit = await app.do("office", "invoices.issueDeposit", { jobId });
    const final = await app.do("office", "invoices.issueFinal", { jobId });
    const credit = await app.do("office", "invoices.credit", { invoiceId: final.invoiceId, amountCents: 10_00, reason: "Scratch", rebill: false });
    expect((await printed(`/api/invoices/${deposit.invoiceId}/pdf`)).words).toEqual(expect.arrayContaining([`Invoice ${deposit.number}`, "To pay", "€152.52"]));
    expect((await printed(`/api/invoices/${final.invoiceId}/pdf`)).words).toEqual(expect.arrayContaining([`Already invoiced on ${deposit.number}`, "€305.09"]));
    const note = await printed(`/api/invoices/${credit.invoiceId}/pdf`);
    expect(note.words).toEqual(expect.arrayContaining([`Credit note ${credit.number}`, "Scratch", "Credited", "€10.00"]));
    expect(note.name).toContain("CN-2026-");
  });

  it("goes on over several pages and numbers them", async () => {
    const { quoteId } = await app.approvedJob({ prices: Array.from({ length: 120 }, () => 10_00) });
    const { words, pages } = await printed(`/api/quotes/${quoteId}/pdf`);
    expect(pages).toBeGreaterThan(2);
    expect(words.some((w) => w.endsWith(`Page ${pages} of ${pages}`))).toBe(true);
  });

  it("says demo only in the demo", async () => {
    const jobId = await app.job();
    expect((await printed(`/api/jobs/${jobId}/pdf`)).words.join(" ")).not.toContain("made-up");
    app.config.demo = true;
    expect((await printed(`/api/jobs/${jobId}/pdf`)).words.join(" ")).toContain("made-up");
    app.config.demo = false;
  });
});

describe("exports", () => {
  it("cannot carry a formula into a spreadsheet program", async () => {
    const bad = ["=1+1", "+1+1", "-2+3", "@SUM(A1)", "\t=1+1", "\r=1+1"];
    for (const value of bad) expect(safeText(value)).toBe(`'${value}`);
    expect(safeText("Plain - text = fine")).toBe("Plain - text = fine");
    for (const value of ["=HYPERLINK(\"http://evil.example\")", "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)"]) {
      const { jobId } = await app.do("office", "jobs.create", { customer: { name: `${value} Ltd`, contact: value, address: value }, title: value });
      const { quoteId } = await app.do("office", "quotes.create", { jobId });
      await app.do("office", "quotes.save", { quoteId, lockVersion: 1, draft: { items: [{ description: value, quantityMilli: 1000, unitPriceCents: 100, taxBp: 0 }], discountKind: "none", discountValue: 0, depositBp: 0, validUntil: "2026-07-01" } });
      await app.do("office", "quotes.send", { quoteId });
      await app.do("office", "quotes.recordDecision", { quoteId, approve: true, by: "x" });
      await app.do("office", "invoices.issueFinal", { jobId });
      await app.do("office", "payments.record", { jobId, amountCents: 40, method: "cash", paidOn: TODAY, reference: value, requestId: jobId });
    }
    for (const list of EXPORTS) {
      const cells = (await sheetOf(list)).flat().filter((c): c is string => typeof c === "string");
      expect(cells.some((c) => c.includes("@SUM(A1)"))).toBe(true);
      expect(cells.filter((c) => /^[=+\-@\t\r]/.test(c))).toEqual([]);
    }
  });

  it("contain every row, with numbers and dates as real numbers and dates", async () => {
    await seed(app.db, DEMO_SIZE, app.now);
    owner = await app.cookie("owner");
    const [jobs, customers, invoices, payments, money] = await Promise.all(EXPORTS.map((list) => sheetOf(list)));
    const data = async <T>(value: Promise<T>) => value;
    expect(jobs).toHaveLength(401);
    expect(customers).toHaveLength(1 + (await data(app.do("owner", "customers.list", {}))).total);
    expect(invoices).toHaveLength(1 + (await data(app.do("owner", "invoices.list", {}))).total);
    expect(payments).toHaveLength(1 + (await data(app.do("owner", "payments.list", {}))).total);
    const overview = await app.do("owner", "money.overview", {});
    expect(money).toHaveLength(1 + overview.customerCount);
    const column = (sheet: unknown[][], name: string) => sheet.slice(1).map((r) => r[sheet[0]!.indexOf(name)]);
    const cents = (values: unknown[]) => values.reduce((a: number, v) => a + Math.round(Number(v) * 100), 0);
    expect(cents(column(money!, "Owed"))).toBe(overview.totals.owedCents);
    expect(cents(column(invoices!, "Total"))).toBe(overview.totals.invoicedCents);
    expect(cents(column(jobs!, "Paid"))).toBe(overview.totals.paidCents);
    expect(column(invoices!, "Issued").every((d) => d instanceof Date)).toBe(true);
    expect(await answer(app.fetch("/api/export?list=users", { cookie: owner }))).toBe("422 invalid_input");
    const late = await readSheet(Buffer.from(await (await app.fetch("/api/export?list=jobs&late=true", { cookie: owner })).arrayBuffer()));
    expect(late.length).toBe(1 + (await app.do("owner", "jobs.list", { late: true })).total);
  });
});

describe("people", () => {
  it("keeps one account per email and at least one owner", async () => {
    const account = { email: "new@fernhollow.example", name: "New", role: "crew" as const, password: "long enough password" };
    const { userId } = await app.do("owner", "users.create", account);
    expect(await codeOf(app.do("owner", "users.create", { ...account, email: "NEW@Fernhollow.example" }))).toBe("email_taken");
    const users = await app.do("owner", "users.list", {});
    expect(JSON.stringify(users)).not.toContain("scrypt");
    const boss = users.find((u) => u.role === "owner")!;
    expect(await codeOf(app.do("owner", "users.update", { userId: boss.id, role: "crew" }))).toBe("last_owner");
    expect(await codeOf(app.do("owner", "users.update", { userId: boss.id, active: false }))).toBe("last_owner");
    await app.do("owner", "users.update", { userId, role: "owner" });
    expect(await codeOf(app.do("owner", "users.update", { userId: boss.id, role: "crew" }))).toBe("ok");
    expect(await codeOf(app.do("owner", "users.create", { ...account, email: "short@fernhollow.example", password: "short" }))).toBe("invalid_input");
  });

  it("renames a customer without touching issued invoices, and refuses a stale edit", async () => {
    const { jobId } = await app.approvedJob();
    const { customer } = await app.do("office", "jobs.get", { jobId });
    const { invoiceId } = await app.do("office", "invoices.issueDeposit", { jobId });
    const edit = (version: number, name: string) => app.do("office", "customers.update", { customerId: customer.id, version, customer: { name } });
    expect(await edit(1, "Renamed & Sons")).toEqual({ version: 2 });
    expect(await codeOf(edit(1, "Other name"))).toBe("changed_by_someone_else");
    expect((await app.do("office", "jobs.list", { search: "renamed" })).total).toBe(1);
    expect((await app.do("office", "customers.list", { search: "renamed and" })).customers[0]).toMatchObject({ name: "Renamed & Sons", jobCount: 1, invoicedCents: 60_00 });
    expect((await app.invoicesOf(jobId)).find((i) => i.id === invoiceId)!.buyer.name).toBe(customer.name);
    const other = (await app.do("office", "customers.list", { limit: 1 })).customers[0]!;
    expect(await codeOf(app.do("office", "customers.update", { customerId: other.id, version: 1, customer: { name: "RENAMED and sons" } }))).toBe("customer_exists");
  });

  it("changes the company details for new documents", async () => {
    await app.do("owner", "settings.update", { companyName: "Other Name", companyAddress: "2 Street", defaultTaxBp: 1900, defaultDepositBp: 0, paymentDays: 30 });
    expect(await app.do("owner", "settings.get", {})).toMatchObject({ companyName: "Other Name", paymentDays: 30, taxNumber: "" });
  });
});
