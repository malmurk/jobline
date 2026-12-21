import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { addDays } from "@/domain/dates";
import { formatMoney, sum } from "@/domain/money";
import { ratesGross, subtractRates, takeGross, type RateAmount } from "@/domain/quote";
import type { Db } from "../db/client";
import { customers, invoices, quotes, type InvoiceKind, type InvoiceLine } from "../db/schema";
import { AppError, notFound } from "../errors";
import { getQuote, type FullQuote } from "../jobs/quote-data";
import { addEvent, findJob, lockJob, refreshMoney, takeNumbers, type Job } from "../jobs/store";
import { amount, OFFICE, page, required, staff, uuid, type Context } from "./define";

export type Invoice = typeof invoices.$inferSelect;

const PREFIX: Record<InvoiceKind, string> = { deposit: "INV", final: "INV", credit_note: "CN", opening: "OB" };

/** One series per kind of document and year. Opening balances from an import have their own. */
export const seriesFor = (kind: InvoiceKind, issuedOn: string): string => `${PREFIX[kind]}-${issuedOn.slice(0, 4)}`;
export const documentNumber = (series: string, sequence: number): string => `${series}-${String(sequence).padStart(4, "0")}`;

interface Draft {
  kind: InvoiceKind;
  quoteId: string | null;
  creditsInvoiceId?: string;
  rates: RateAmount[];
  lines: InvoiceLine[];
  reason?: string;
  rebill?: boolean;
}

export const flat = (description: string, netCents: number, taxBp: number): InvoiceLine => ({
  description, quantityMilli: 1000, unit: "", unitPriceCents: netCents, taxBp, netCents,
});

/** Writes an issued document. The job must be locked; the number is taken last to hold the counter briefly. */
async function issue(tx: Db, { settings, today, now, actor }: Context, job: Job, draft: Draft) {
  const [customer] = await tx.select().from(customers).where(eq(customers.id, job.customerId));
  const netCents = sum(draft.rates.map((r) => r.netCents));
  const taxCents = sum(draft.rates.map((r) => r.taxCents));
  const series = seriesFor(draft.kind, today);
  const sequence = await takeNumbers(tx, series);
  const number = documentNumber(series, sequence);
  const [row] = await tx.insert(invoices).values({
    ...draft, jobId: job.id, customerId: job.customerId, series, sequence, number,
    issuedOn: today, dueOn: draft.kind === "credit_note" ? today : addDays(today, settings.paymentDays),
    netCents, taxCents, totalCents: netCents + taxCents, jobTitle: job.title,
    seller: { name: settings.companyName, address: settings.companyAddress, taxNumber: settings.taxNumber },
    buyer: { name: customer!.name, address: customer!.address, contact: customer!.contact, email: customer!.email },
    issuedByName: actor.name, createdAt: now,
  }).returning({ id: invoices.id });
  const money = await refreshMoney(tx, job.id);
  await addEvent(tx, {
    jobId: job.id, actorName: actor.name, kind: "invoice", officeOnly: true, at: now,
    summary: `Issued ${number} for ${formatMoney(netCents + taxCents, settings.currency)}`,
  });
  return { invoiceId: row!.id, number, totalCents: netCents + taxCents, money };
}

interface Billing {
  quote: FullQuote;
  documents: Invoice[];
  /** What is still to be invoiced, per tax rate. */
  left: RateAmount[];
}

async function billing(tx: Db, job: Job): Promise<Billing> {
  const [approved] = await tx.select({ id: quotes.id }).from(quotes)
    .where(and(eq(quotes.jobId, job.id), eq(quotes.status, "approved")));
  if (!approved) throw new AppError(409, "needs_approved_quote", "An invoice needs an approved quote.");
  const quote = await getQuote(tx, approved.id);
  const documents = await tx.select().from(invoices).where(eq(invoices.jobId, job.id)).orderBy(invoices.createdAt, invoices.number);
  const billed = documents.filter((d) => d.kind !== "credit_note").flatMap((d) => d.rates);
  const putBack = documents.filter((d) => d.kind === "credit_note" && d.rebill).flatMap((d) => d.rates);
  return { quote, documents, left: subtractRates([...quote.totals.rates, ...putBack], billed) };
}

export function creditedOn(documents: readonly Invoice[], invoiceId: string): Invoice[] {
  return documents.filter((d) => d.creditsInvoiceId === invoiceId);
}

/** A document that has not been fully credited. */
const isLive = (documents: Invoice[], d: Invoice) =>
  sum(creditedOn(documents, d.id).map((c) => c.totalCents)) < d.totalCents;

export const issueDeposit = staff({
  summary: "Issue the deposit invoice from the approved quote",
  roles: OFFICE, writes: true,
  errors: ["not_found", "needs_approved_quote", "no_deposit", "deposit_already_issued", "nothing_to_invoice"],
  input: z.object({ jobId: uuid }),
  async run(context, { jobId }) {
    await findJob(context.db, context.actor, jobId);
    return context.db.transaction(async (tx) => {
      const job = await lockJob(tx, jobId);
      const { quote, documents, left } = await billing(tx, job);
      const { depositCents, rates: quoted } = quote.totals;
      if (depositCents <= 0) throw new AppError(409, "no_deposit", "This quote has no deposit.");
      if (documents.some((d) => (d.kind === "deposit" || d.kind === "final") && isLive(documents, d))) {
        throw new AppError(409, "deposit_already_issued", "This job already has an invoice.");
      }
      if (ratesGross(left) < depositCents) throw new AppError(409, "nothing_to_invoice", "Less than the deposit is left to invoice.");
      const rates = takeGross(quoted, depositCents);
      return issue(tx, context, job, {
        kind: "deposit", quoteId: quote.id, rates,
        lines: rates.map((r) => flat(`Deposit ${quote.depositBp / 100}% for ${job.title}`, r.netCents, r.taxBp)),
      });
    });
  },
});

/** The quote's own lines, then what was taken off, so the net column adds up to this invoice. */
export function finalLines(
  quote: Pick<FullQuote, "items" | "totals">,
  documents: readonly Pick<Invoice, "kind" | "rebill" | "number" | "netCents">[],
  rates: RateAmount[],
): InvoiceLine[] {
  const lines: InvoiceLine[] = quote.items.map((item, i) => ({ ...item, netCents: quote.totals.lines[i]!.netCents }));
  if (quote.totals.discountCents > 0) lines.push(flat("Discount", -quote.totals.discountCents, 0));
  for (const d of documents) {
    if (d.kind === "credit_note" && !d.rebill) continue;
    const net = d.kind === "credit_note" ? d.netCents : -d.netCents;
    lines.push(flat(d.kind === "credit_note" ? `Credited on ${d.number}` : `Already invoiced on ${d.number}`, net, 0));
  }
  const gap = sum(rates.map((r) => r.netCents)) - sum(lines.map((l) => l.netCents));
  if (gap !== 0) throw new Error(`final invoice lines are off by ${gap}`);
  return lines;
}

export const issueFinal = staff({
  summary: "Issue the final invoice: the approved quote minus everything already invoiced",
  roles: OFFICE, writes: true, errors: ["not_found", "needs_approved_quote", "nothing_to_invoice"],
  input: z.object({ jobId: uuid }),
  async run(context, { jobId }) {
    await findJob(context.db, context.actor, jobId);
    return context.db.transaction(async (tx) => {
      const job = await lockJob(tx, jobId);
      const { quote, documents, left } = await billing(tx, job);
      if (ratesGross(left) <= 0) throw new AppError(409, "nothing_to_invoice", "Everything on this quote is already invoiced.");
      return issue(tx, context, job, { kind: "final", quoteId: quote.id, rates: left, lines: finalLines(quote, documents, left) });
    });
  },
});

export const credit = staff({
  summary: "Correct an issued invoice with a credit note, in full or in part. rebill puts the amount back to be invoiced again; otherwise the agreed price goes down",
  roles: OFFICE, writes: true, errors: ["not_found", "not_an_invoice", "more_than_invoice"],
  input: z.object({ invoiceId: uuid, amountCents: amount.nullish(), reason: required(500), rebill: z.boolean() }),
  async run(context, input) {
    const [target] = await context.db.select().from(invoices).where(eq(invoices.id, input.invoiceId));
    if (!target) throw notFound("Invoice");
    await findJob(context.db, context.actor, target.jobId);
    if (target.kind === "credit_note") throw new AppError(422, "not_an_invoice", "A credit note cannot be credited.");
    return context.db.transaction(async (tx) => {
      const job = await lockJob(tx, target.jobId);
      const earlier = await tx.select().from(invoices).where(eq(invoices.creditsInvoiceId, target.id));
      const left = subtractRates(target.rates, earlier.flatMap((c) => c.rates));
      const leftCents = ratesGross(left);
      const wanted = input.amountCents ?? leftCents;
      if (wanted > leftCents || leftCents === 0) {
        throw new AppError(409, "more_than_invoice", "This is more than what is left on the invoice.", { leftCents });
      }
      const rates = takeGross(left, wanted);
      return issue(tx, context, job, {
        kind: "credit_note", quoteId: target.quoteId, creditsInvoiceId: target.id, rates, reason: input.reason, rebill: input.rebill,
        lines: rates.map((r) => flat(`Credit for ${target.number}: ${input.reason}`, r.netCents, r.taxBp)),
      });
    });
  },
});

export const listFields = {
  id: invoices.id, number: invoices.number, kind: invoices.kind, jobId: invoices.jobId, jobTitle: invoices.jobTitle,
  customerName: sql`${invoices.buyer} ->> 'name'`.mapWith(String), issuedOn: invoices.issuedOn, dueOn: invoices.dueOn,
  netCents: invoices.netCents, taxCents: invoices.taxCents, totalCents: invoices.totalCents,
};

export const list = staff({
  summary: "One page of invoices and credit notes, newest first",
  roles: OFFICE, writes: false, errors: [],
  input: page,
  async run({ db }, { limit, offset }) {
    const [total] = await db.select({ count: sql`count(*)`.mapWith(Number) }).from(invoices);
    const rows = await db.select(listFields).from(invoices)
      .orderBy(desc(invoices.issuedOn), desc(invoices.sequence), desc(invoices.id)).limit(limit).offset(offset);
    return { total: total!.count, invoices: rows };
  },
});
