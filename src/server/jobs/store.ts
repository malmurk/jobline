import { and, eq, exists, inArray, sql, type SQL } from "drizzle-orm";
import { balance } from "@/domain/ledger";
import { seesAllJobs } from "@/domain/roles";
import type { Actor } from "../actions/define";
import type { Db } from "../db/client";
import {
  counters, events, invoices, jobAssignees, jobs, payments, quotes, type FieldChange,
} from "../db/schema";
import { AppError, notFound } from "../errors";

export type Job = typeof jobs.$inferSelect;

/** Which jobs a person may know about. Every query on jobs goes through this. */
export function visibleJobs(db: Db, actor: Actor): SQL | undefined {
  if (seesAllJobs(actor.role)) return undefined;
  return exists(
    db.select({ one: sql`1` }).from(jobAssignees)
      .where(and(eq(jobAssignees.jobId, jobs.id), eq(jobAssignees.userId, actor.id))),
  );
}

/** A job someone may not see looks the same as one that does not exist. */
export async function findJob(db: Db, actor: Actor, jobId: string): Promise<Job> {
  const [job] = await db.select().from(jobs).where(and(eq(jobs.id, jobId), visibleJobs(db, actor)));
  if (!job) throw notFound("Job");
  return job;
}

/**
 * Takes the row lock that every change to a job, its quotes or its money starts with.
 * Reads made after it see everything the previous holder committed.
 */
export async function lockJob(tx: Db, jobId: string): Promise<Job> {
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for("update");
  if (!job) throw notFound("Job");
  return job;
}

export interface EventInput {
  jobId: string;
  actorName: string;
  kind: string;
  officeOnly: boolean;
  summary: string;
  changes?: FieldChange[];
  jobVersion?: number;
  at: Date;
}

export async function addEvent(tx: Db, event: EventInput): Promise<void> {
  await tx.insert(events).values(event);
}

/**
 * First of `count` new numbers in a series. The upsert holds the counter row until commit,
 * so a second caller waits, and a rollback gives the number back.
 */
export async function takeNumbers(tx: Db, series: string, count = 1): Promise<number> {
  const [row] = await tx.insert(counters).values({ series, last: count })
    .onConflictDoUpdate({ target: counters.series, set: { last: sql`${counters.last} + ${count}` } })
    .returning({ last: counters.last });
  return row!.last - count + 1;
}

/** Recomputes the money on a job from its documents. Call it with the job locked. */
export async function refreshMoney(tx: Db, jobId: string) {
  const versions = await tx.select({ status: quotes.status, total: quotes.totalCents }).from(quotes)
    .where(and(eq(quotes.jobId, jobId), inArray(quotes.status, ["approved", "sent", "draft"])));
  const total = (status: string) => versions.find((v) => v.status === status)?.total;
  const quoted = total("approved") ?? total("sent") ?? total("draft") ?? 0;
  const [billed] = await tx.select({
    net: sql`coalesce(sum(case when ${invoices.kind} = 'credit_note' then -${invoices.totalCents} else ${invoices.totalCents} end), 0)`.mapWith(Number),
    reduced: sql`coalesce(sum(${invoices.totalCents}) filter (where ${invoices.kind} = 'credit_note' and not ${invoices.rebill}), 0)`.mapWith(Number),
  }).from(invoices).where(eq(invoices.jobId, jobId));
  const [paid] = await tx.select({
    net: sql`coalesce(sum(case when ${payments.kind} = 'refund' then -${payments.amountCents} else ${payments.amountCents} end), 0)`.mapWith(Number),
  }).from(payments).where(eq(payments.jobId, jobId));
  const money = {
    agreedCents: quoted - billed!.reduced,
    invoicedCents: billed!.net,
    paidCents: paid!.net,
  };
  await tx.update(jobs).set(money).where(eq(jobs.id, jobId));
  return money;
}

export const moneyOf = (row: Pick<Job, "agreedCents" | "invoicedCents" | "paidCents">) => ({
  agreedCents: row.agreedCents,
  invoicedCents: row.invoicedCents,
  paidCents: row.paidCents,
  ...balance(row),
});

export const searchTextFor = (number: number, title: string, customerName: string): string =>
  `${number} ${title} ${customerName}`.toLowerCase();

export const stale = (message: string, details: unknown): AppError =>
  new AppError(409, "changed_by_someone_else", message, details);
