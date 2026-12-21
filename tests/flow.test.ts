import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sum } from "@/domain/money";
import { invoices, payments, quoteItems } from "@/server/db/schema";
import { DEMO_SIZE, seed } from "@/server/seed";
import { App, codeOf, pgliteApp, TODAY } from "./helpers/app";

let app: App;
beforeAll(async () => { app = await pgliteApp(); });
afterAll(() => app.close());

const moneyOf = async (jobId: string) => (await app.do("office", "jobs.get", { jobId })).office!.money;

describe("from enquiry to paid", () => {
  it("runs the whole way and closes", async () => {
    const jobId = await app.job();
    expect(await codeOf(app.do("office", "jobs.move", { jobId, from: "enquiry", to: "in_production" }))).toBe("needs_approved_quote");
    const { quoteId } = await app.do("office", "quotes.create", { jobId });
    expect(await codeOf(app.do("office", "quotes.send", { quoteId }))).toBe("quote_empty");
    const { totals } = await app.do("office", "quotes.save", {
      quoteId, lockVersion: 1,
      draft: {
        items: [
          { description: "Panel", quantityMilli: 2500, unit: "m2", unitPriceCents: 33_33, taxBp: 2000 },
          { description: "Fitting", quantityMilli: 1500, unit: "h", unitPriceCents: 48_01, taxBp: 900 },
        ],
        discountKind: "percent", discountValue: 333, depositBp: 3333, validUntil: "2026-07-01",
      },
    });
    const { path } = await app.do("office", "quotes.send", { quoteId });
    const token = path.replace("/q/", "");
    expect((await app.do(null, "public.quote", { token })).quote.totals.totalCents).toBe(totals.totalCents);
    expect(await app.do(null, "public.decide", { token, approve: true, name: "Ada" })).toEqual({ status: "approved" });
    expect(await app.do(null, "public.decide", { token, approve: true, name: "Ada" })).toEqual({ status: "approved" });
    expect((await app.do("office", "jobs.get", { jobId })).job.stage).toBe("approved");

    const deposit = await app.do("office", "invoices.issueDeposit", { jobId });
    expect(deposit.number).toBe("INV-2026-0001");
    await app.pay(jobId, deposit.totalCents);
    for (const [from, to] of [["approved", "in_production"], ["in_production", "ready"], ["ready", "installed"]] as const) {
      await app.do("office", "jobs.move", { jobId, from, to });
    }
    expect(await codeOf(app.do("office", "jobs.move", { jobId, from: "installed", to: "closed" }))).toBe("not_fully_invoiced");
    const final = await app.do("office", "invoices.issueFinal", { jobId });
    expect(deposit.totalCents + final.totalCents).toBe(totals.totalCents);
    expect(await codeOf(app.do("office", "invoices.issueFinal", { jobId }))).toBe("nothing_to_invoice");
    expect(await codeOf(app.do("office", "jobs.move", { jobId, from: "installed", to: "closed" }))).toBe("not_settled");
    await app.pay(jobId, final.totalCents);
    await app.do("office", "jobs.move", { jobId, from: "installed", to: "closed" });
    expect(await moneyOf(jobId)).toEqual({
      agreedCents: totals.totalCents, invoicedCents: totals.totalCents, paidCents: totals.totalCents, owedCents: 0, aheadCents: 0, toInvoiceCents: 0,
    });
  });

  it("makes deposit plus final equal the quote to the cent, with lines that add up", async () => {
    const prices = [1, 3, 7, 33, 99, 101, 333, 999, 1234, 10_01];
    for (const [i, depositBp] of [1, 1111, 2500, 3333, 5000, 6667, 9999].entries()) {
      const { jobId } = await app.approvedJob({ prices: prices.slice(i % 4), depositBp, taxBp: [2000, 1350, 900][i % 3]!, quantityMilli: 1333 });
      const { office } = await app.do("office", "jobs.get", { jobId });
      await app.do("office", "invoices.issueDeposit", { jobId });
      await app.do("office", "invoices.issueFinal", { jobId });
      const documents = await app.invoicesOf(jobId);
      expect(sum(documents.map((d) => d.totalCents))).toBe(office!.quotes[0]!.totals.totalCents);
      expect(sum(documents.map((d) => d.taxCents))).toBe(office!.quotes[0]!.totals.taxCents);
      for (const d of documents) expect(sum(d.lines.map((l) => l.netCents))).toBe(d.netCents);
    }
    // Half of an odd cent, in the net amount and in the tax: rounding each half on its own bills a cent too much.
    for (const price of [1_05, 3_35, 10_15]) {
      const { jobId } = await app.approvedJob({ prices: [price], depositBp: 5000, taxBp: 2000 });
      const deposit = await app.do("office", "invoices.issueDeposit", { jobId });
      const final = await app.do("office", "invoices.issueFinal", { jobId });
      expect(deposit.totalCents + final.totalCents).toBe(price + price / 5);
    }
    await app.checkBooks();
  });
});

describe("quotes", () => {
  it("keeps sent versions, retires them, and refuses a stale draft", async () => {
    const { jobId, quoteId } = await app.approvedJob();
    const next = await app.do("office", "quotes.create", { jobId });
    expect(next.version).toBe(2);
    const [first] = (await app.do("office", "jobs.get", { jobId })).office!.quotes;
    const draft = { items: [{ ...first!.items[0]!, unitPriceCents: 150_00 }], discountKind: "none" as const, discountValue: 0, depositBp: 0, validUntil: "2026-07-01" };
    await app.do("office", "quotes.save", { quoteId: next.quoteId, lockVersion: 1, draft });
    expect(await codeOf(app.do("office2", "quotes.save", { quoteId: next.quoteId, lockVersion: 1, draft }))).toBe("changed_by_someone_else");
    expect(await codeOf(app.do("office", "quotes.save", { quoteId, lockVersion: 2, draft }))).toBe("quote_not_draft");
    await expect(app.db.update(quoteItems).set({ unitPriceCents: 1 }).where(eq(quoteItems.quoteId, quoteId))).rejects.toThrow();
    await app.do("office", "quotes.send", { quoteId: next.quoteId });
    await app.do("office", "quotes.recordDecision", { quoteId: next.quoteId, approve: true, by: "Ada" });
    const { office } = await app.do("office", "jobs.get", { jobId });
    expect(office!.quotes.map((q) => [q.version, q.status])).toEqual([[2, "approved"], [1, "superseded"]]);
    expect(office!.money.agreedCents).toBe(180_00);
  });
});

describe("invoices and payments", () => {
  it("never changes an issued invoice, a payment or the timeline", async () => {
    const { jobId } = await app.approvedJob();
    const { invoiceId } = await app.do("office", "invoices.issueDeposit", { jobId });
    await app.pay(jobId, 10_00);
    await expect(app.db.update(invoices).set({ totalCents: 1, netCents: 1, taxCents: 0 }).where(eq(invoices.id, invoiceId))).rejects.toThrow();
    await expect(app.db.delete(invoices).where(eq(invoices.id, invoiceId))).rejects.toThrow();
    await expect(app.db.update(payments).set({ amountCents: 1 }).where(eq(payments.jobId, jobId))).rejects.toThrow();
  });

  it("corrects through a credit note: bill again, or lower the price", async () => {
    const { jobId } = await app.approvedJob({ depositBp: 0 });
    const first = await app.do("office", "invoices.issueFinal", { jobId });
    const credit = await app.do("office", "invoices.credit", { invoiceId: first.invoiceId, reason: "Wrong address", rebill: true });
    expect(credit).toMatchObject({ number: "CN-2026-0001", totalCents: 120_00 });
    expect(await codeOf(app.do("office", "invoices.credit", { invoiceId: first.invoiceId, reason: "Again", rebill: true }))).toBe("more_than_invoice");
    const second = await app.do("office", "invoices.issueFinal", { jobId });
    expect(second.totalCents).toBe(120_00);
    await app.do("office", "invoices.credit", { invoiceId: second.invoiceId, amountCents: 20_01, reason: "Scratch on the panel", rebill: false });
    expect(await moneyOf(jobId)).toMatchObject({ agreedCents: 99_99, invoicedCents: 99_99, owedCents: 99_99, toInvoiceCents: 0 });
    expect(await codeOf(app.do("office", "invoices.issueFinal", { jobId }))).toBe("nothing_to_invoice");
    await app.checkBooks();
  });

  it("handles part payments, an overpayment and a refund", async () => {
    const { jobId } = await app.approvedJob({ depositBp: 0 });
    await app.do("office", "invoices.issueFinal", { jobId });
    expect((await app.pay(jobId, 50_00)).balance.owedCents).toBe(70_00);
    expect(await codeOf(app.pay(jobId, 80_00))).toBe("more_than_owed");
    expect((await app.pay(jobId, 80_00, true)).balance).toEqual({ owedCents: 0, aheadCents: 10_00, toInvoiceCents: 0 });
    expect(await codeOf(app.refund(jobId, 10_01))).toBe("more_than_ahead");
    expect((await app.refund(jobId, 10_00)).balance.aheadCents).toBe(0);
    await app.checkBooks();
  });

  it("records a repeated request once", async () => {
    const { jobId } = await app.approvedJob({ depositBp: 0 });
    await app.do("office", "invoices.issueFinal", { jobId });
    const input = { jobId, amountCents: 10_00, method: "bank" as const, paidOn: TODAY, requestId: randomUUID() };
    await app.do("office", "payments.record", input);
    expect((await app.do("office", "payments.record", input)).repeated).toBe(true);
    expect(await app.paymentsOf(jobId)).toHaveLength(1);
  });
});

describe("editing a job", () => {
  it("shows what changed since it was opened, across several edits", async () => {
    const jobId = await app.job();
    await app.do("office", "jobs.update", { jobId, version: 1, changes: { title: "Second", dueOn: "2026-07-01" } });
    await app.do("office", "jobs.update", { jobId, version: 2, changes: { title: "Third", assigneeIds: [app.ids.crew] } });
    const error = await app.do("office2", "jobs.update", { jobId, version: 1, changes: { title: "Mine", address: "Here" } }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "changed_by_someone_else", details: { version: 3, changedBy: "office", labels: { [app.ids.crew]: "crew" } } });
    const fields = (error as { details: { fields: { field: string }[] } }).details.fields;
    expect(Object.fromEntries(fields.map((f) => [f.field, f]))).toMatchObject({
      title: { before: "Shop sign", theirs: "Third", yours: "Mine", mustChoose: true },
      dueOn: { before: "2026-06-30", theirs: "2026-07-01", yours: "2026-06-30", mustChoose: false },
      address: { theirs: "", yours: "Here", mustChoose: false },
      assigneeIds: { before: [], theirs: [app.ids.crew], mustChoose: false },
    });
    expect((await app.do("office", "jobs.get", { jobId })).job.title).toBe("Third");
  });
});

describe("the demo company", () => {
  it("is consistent: books add up, numbers have no gaps, the Money screen agrees", async () => {
    await seed(app.db, DEMO_SIZE, app.now);
    await app.checkBooks();
    const board = await app.do("office", "jobs.board", {});
    expect(sum(board.columns.filter((c) => c.stage !== "closed").map((c) => c.count))).toBe(60);
    expect(board.columns.some((c) => c.jobs.some((j) => j.late))).toBe(true);
    const money = await app.do("office", "money.overview", { limit: 100 });
    expect(sum(Object.values(money.ages))).toBe(money.totals.owedCents);
    expect(sum(money.customers.map((c) => c.owedCents))).toBe(money.totals.owedCents);
    expect(money.totals.invoicedCents - money.totals.paidCents).toBe(money.totals.owedCents - money.totals.aheadCents);
    const { jobs } = await app.do("office", "jobs.list", { search: "van brind", limit: 100 });
    for (const j of jobs) expect(`${j.title} ${j.customerName}`).toMatch(/van.*brind/i);
    const created = await app.do("office", "jobs.create", { customer: { name: "New One" }, title: "After the seed" });
    expect(created.number).toBe(1401);
  });
});
