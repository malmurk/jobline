import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { AGE_BUCKETS, ageBucket, balance, emptyAges, openAmounts, overdue, type OpenInvoice } from "@/domain/ledger";
import { formatMoney, sum } from "@/domain/money";
import type { Db } from "../db/client";
import { customers, invoices, jobs, payments } from "../db/schema";
import { AppError } from "../errors";
import { addEvent, findJob, lockJob, refreshMoney } from "../jobs/store";
import { amount, isoDate, line, OFFICE, page, staff, uuid, type Context } from "./define";

const METHODS = ["bank", "card", "cash", "other"] as const;

const fields = z.object({
  jobId: uuid, amountCents: amount, method: z.enum(METHODS), paidOn: isoDate, reference: line(200).default(""),
  requestId: uuid,
});

async function write(context: Context, kind: "payment" | "refund", input: z.output<typeof fields>, acceptAhead: boolean) {
  const { db, actor, now, today, settings } = context;
  await findJob(db, actor, input.jobId);
  if (input.paidOn > today) throw new AppError(422, "date_in_future", "The date cannot be in the future.");
  return db.transaction(async (tx) => {
    const job = await lockJob(tx, input.jobId);
    const [same] = await tx.select().from(payments).where(eq(payments.requestId, input.requestId));
    if (same) {
      if (same.jobId !== input.jobId || same.kind !== kind || same.amountCents !== input.amountCents) {
        throw new AppError(409, "request_reused", "This request id belongs to another payment.");
      }
      return { paymentId: same.id, repeated: true, balance: balance(job) };
    }
    const { owedCents, aheadCents } = balance(job);
    if (kind === "payment" && input.amountCents > owedCents && !acceptAhead) {
      throw new AppError(409, "more_than_owed", `Only ${formatMoney(owedCents, settings.currency)} is owed. Confirm to keep the rest as credit.`, {
        owedCents, extraCents: input.amountCents - owedCents,
      });
    }
    if (kind === "refund" && input.amountCents > aheadCents) {
      throw new AppError(409, "more_than_ahead", "You can refund only what the customer paid too much. Issue a credit note first.", { aheadCents });
    }
    const { requestId, ...rest } = input;
    const [row] = await tx.insert(payments).values({ ...rest, requestId, kind, recordedByName: actor.name, createdAt: now }).returning({ id: payments.id });
    const money = await refreshMoney(tx, input.jobId);
    await addEvent(tx, {
      jobId: input.jobId, actorName: actor.name, kind: "payment", officeOnly: true, at: now,
      summary: `${kind === "payment" ? "Recorded a payment of" : "Refunded"} ${formatMoney(input.amountCents, settings.currency)}`,
    });
    return { paymentId: row!.id, repeated: false, balance: balance(money) };
  });
}

export const record = staff({
  summary: "Record money received. More than is owed needs acceptAhead, so an overpayment is a decision and not a typo",
  roles: OFFICE, writes: true, errors: ["not_found", "date_in_future", "more_than_owed", "request_reused"],
  input: fields.extend({ acceptAhead: z.boolean().default(false) }),
  run: (context, { acceptAhead, ...input }) => write(context, "payment", input, acceptAhead),
});

export const refund = staff({
  summary: "Record money given back, up to what the customer is ahead",
  roles: OFFICE, writes: true, errors: ["not_found", "date_in_future", "more_than_ahead", "request_reused"],
  input: fields,
  run: (context, input) => write(context, "refund", input, false),
});

export const list = staff({
  summary: "One page of payments and refunds, newest first",
  roles: OFFICE, writes: false, errors: [],
  input: page,
  async run({ db }, { limit, offset }) {
    const [total] = await db.select({ count: sql`count(*)`.mapWith(Number) }).from(payments);
    return { total: total!.count, payments: await paymentRows(db, limit, offset) };
  },
});

export const paymentRows = (db: Db, limit: number, offset: number) =>
  db.select({
    id: payments.id, kind: payments.kind, amountCents: payments.amountCents, method: payments.method, paidOn: payments.paidOn,
    reference: payments.reference, jobId: payments.jobId, jobNumber: jobs.number, jobTitle: jobs.title, customerName: customers.name,
  }).from(payments).innerJoin(jobs, eq(jobs.id, payments.jobId)).innerJoin(customers, eq(customers.id, jobs.customerId))
    .orderBy(desc(payments.paidOn), desc(payments.id)).limit(limit).offset(offset);

/** Who owes what and since when. Only jobs with money owed are read, through a partial index. */
export async function debtors(db: Db, today: string) {
  const owing = sql`${jobs.invoicedCents} > ${jobs.paidCents}`;
  const open = await db.select({
    id: jobs.id, customerId: jobs.customerId, customerName: customers.name,
    agreedCents: jobs.agreedCents, invoicedCents: jobs.invoicedCents, paidCents: jobs.paidCents,
  }).from(jobs).innerJoin(customers, eq(customers.id, jobs.customerId)).where(owing).orderBy(asc(customers.name));
  const documents = await db.select({
    id: invoices.id, jobId: invoices.jobId, kind: invoices.kind, dueDate: invoices.dueOn,
    credits: invoices.creditsInvoiceId, totalCents: invoices.totalCents,
  }).from(invoices).where(inArray(invoices.jobId, db.select({ id: jobs.id }).from(jobs).where(owing)));

  const byJob = new Map<string, Map<string, OpenInvoice>>();
  for (const d of documents) {
    if (d.kind === "credit_note") continue;
    const list = byJob.get(d.jobId) ?? new Map<string, OpenInvoice>();
    byJob.set(d.jobId, list.set(d.id, { id: d.id, dueDate: d.dueDate, amountCents: d.totalCents }));
  }
  for (const d of documents) {
    if (d.kind === "credit_note") byJob.get(d.jobId)!.get(d.credits!)!.amountCents -= d.totalCents;
  }

  const rows = new Map<string, { customerId: string; customerName: string; jobs: number; owedCents: number; ages: ReturnType<typeof emptyAges> }>();
  for (const job of open) {
    const row = rows.get(job.customerId) ?? { customerId: job.customerId, customerName: job.customerName, jobs: 0, owedCents: 0, ages: emptyAges() };
    rows.set(job.customerId, row);
    row.jobs += 1;
    row.owedCents += balance(job).owedCents;
    const list = [...byJob.get(job.id)!.values()];
    const amounts = openAmounts(list, job.paidCents);
    for (const invoice of list) row.ages[ageBucket(invoice.dueDate, today)] += amounts.get(invoice.id)!;
  }
  return [...rows.values()].map((r) => ({ ...r, overdueCents: overdue(r.ages) })).sort((a, b) => b.owedCents - a.owedCents);
}

export const overview = staff({
  summary: "The Money screen: invoiced, paid, owed and overdue, by age and by customer",
  roles: OFFICE, writes: false, errors: [],
  input: page,
  async run({ db, today }, { limit, offset }) {
    const total = (expression: ReturnType<typeof sql>) => sql`coalesce(sum(${expression}), 0)`.mapWith(Number);
    const [all] = await db.select({
      invoicedCents: total(sql`${jobs.invoicedCents}`),
      paidCents: total(sql`${jobs.paidCents}`),
      owedCents: total(sql`greatest(${jobs.invoicedCents} - ${jobs.paidCents}, 0)`),
      aheadCents: total(sql`greatest(${jobs.paidCents} - ${jobs.invoicedCents}, 0)`),
      toInvoiceCents: total(sql`case when ${jobs.stage} in ('approved','in_production','ready','installed') then greatest(${jobs.agreedCents} - ${jobs.invoicedCents}, 0) else 0 end`),
    }).from(jobs);
    const rows = await debtors(db, today);
    const ages = emptyAges();
    for (const row of rows) for (const b of AGE_BUCKETS) ages[b] += row.ages[b];
    return {
      today, totals: { ...all!, overdueCents: sum(rows.map((r) => r.overdueCents)) }, ages,
      customerCount: rows.length, customers: rows.slice(offset, offset + limit),
    };
  },
});
