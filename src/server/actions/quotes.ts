import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { addDays } from "@/domain/dates";
import { quoteTotals } from "@/domain/quote";
import type { Db } from "../db/client";
import { customers, jobs, quoteItems, quotes } from "../db/schema";
import { AppError } from "../errors";
import { getQuote, type FullQuote, type QuoteItem } from "../jobs/quote-data";
import { addEvent, findJob, lockJob, refreshMoney, stale, type Job } from "../jobs/store";
import { makeApprovalToken, readApprovalToken } from "../tokens";
import {
  basisPoints, isoDate, line, OFFICE, open, required, staff, uuid, type Context, type PublicContext,
} from "./define";
import { setStage } from "./jobs";

const quoteId = z.object({ quoteId: uuid });

/** Locks the job first, then reads the quote again, so the status checked is the status that counts. */
async function lockQuote(tx: Db, id: string): Promise<{ job: Job; quote: FullQuote }> {
  const { jobId } = await getQuote(tx, id);
  const job = await lockJob(tx, jobId);
  return { job, quote: await getQuote(tx, id) };
}

const insertItems = async (tx: Db, id: string, items: readonly QuoteItem[]) => {
  if (items.length) await tx.insert(quoteItems).values(items.map((item, position) => ({ ...item, quoteId: id, position })));
};

export const create = staff({
  summary: "Start a new quote version: a copy of the latest one, or empty. Returns the open draft if there is one",
  roles: OFFICE, writes: true, errors: ["not_found"],
  input: z.object({ jobId: uuid }),
  async run({ db, actor, now, today, settings }, { jobId }) {
    await findJob(db, actor, jobId);
    return db.transaction(async (tx) => {
      await lockJob(tx, jobId);
      const [latest] = await tx.select({ id: quotes.id, status: quotes.status, version: quotes.version })
        .from(quotes).where(eq(quotes.jobId, jobId)).orderBy(desc(quotes.version)).limit(1);
      if (latest?.status === "draft") return { quoteId: latest.id, version: latest.version };
      const source = latest ? await getQuote(tx, latest.id) : null;
      const version = (latest?.version ?? 0) + 1;
      const [row] = await tx.insert(quotes).values({
        jobId, version, createdAt: now, validUntil: addDays(today, 30),
        discountKind: source?.discountKind ?? "none", discountValue: source?.discountValue ?? 0,
        depositBp: source?.depositBp ?? settings.defaultDepositBp, message: source?.message ?? "",
        totalCents: source?.totalCents ?? 0,
      }).returning({ id: quotes.id });
      await insertItems(tx, row!.id, source?.items ?? []);
      await addEvent(tx, { jobId, actorName: actor.name, kind: "quote", officeOnly: true, summary: `Started quote version ${version}`, at: now });
      await refreshMoney(tx, jobId);
      return { quoteId: row!.id, version };
    });
  },
});

const draftFields = z.object({
  items: z.array(z.object({
    description: required(500), quantityMilli: z.int().min(1).max(1_000_000_000), unit: line(20).default("pc"),
    unitPriceCents: z.int().min(0).max(1_000_000_00), taxBp: basisPoints,
  })).max(200),
  discountKind: z.enum(["none", "percent", "amount"]),
  discountValue: z.int().min(0).max(1_000_000_000),
  depositBp: basisPoints,
  validUntil: isoDate,
  message: line(2000).default(""),
}).refine((v) => v.discountKind !== "percent" || v.discountValue <= 10_000, "A discount cannot be more than 100%");

export const save = staff({
  summary: "Save a draft quote. `lockVersion` works like the job version: a second save on an old copy is refused with both versions",
  roles: OFFICE, writes: true, errors: ["not_found", "changed_by_someone_else", "quote_not_draft", "amount_too_large", "quote_date_too_far"],
  input: z.object({ quoteId: uuid, lockVersion: z.int().min(1), draft: draftFields }),
  async run({ db, actor, today }, { quoteId: id, lockVersion, draft }) {
    // The approval link works until this day, so it cannot be open for ever.
    if (draft.validUntil > addDays(today, 366)) throw new AppError(422, "quote_date_too_far", "A quote can be valid for up to a year.");
    await findJob(db, actor, (await getQuote(db, id)).jobId);
    return db.transaction(async (tx) => {
      const { quote } = await lockQuote(tx, id);
      if (quote.status !== "draft") {
        throw new AppError(409, "quote_not_draft", "This quote has been sent. Start a new version to change it.");
      }
      if (quote.lockVersion !== lockVersion) {
        const { items, discountKind, discountValue, depositBp, validUntil, message } = quote;
        throw stale("Someone else changed this quote while you had it open.", {
          lockVersion: quote.lockVersion, yours: draft,
          theirs: { items, discountKind, discountValue, depositBp, validUntil, message },
        });
      }
      const totals = quoteTotals({ ...draft, lines: draft.items });
      if (!Number.isSafeInteger(totals.totalCents) || totals.totalCents > 1_000_000_000_00) {
        throw new AppError(422, "amount_too_large", "This quote is too large.");
      }
      const { items, ...fields } = draft;
      await tx.update(quotes).set({ ...fields, totalCents: totals.totalCents, lockVersion: lockVersion + 1 }).where(eq(quotes.id, id));
      await tx.delete(quoteItems).where(eq(quoteItems.quoteId, id));
      await insertItems(tx, id, items);
      await refreshMoney(tx, quote.jobId);
      return { lockVersion: lockVersion + 1, totals };
    });
  },
});

/** Valid until the end of that day in any time zone; the exact day is checked against the quote as well. */
function linkFor(context: PublicContext, quote: { id: string; validUntil: string }) {
  const expiresAt = new Date(Date.parse(quote.validUntil) + 36 * 3_600_000);
  return { path: `/q/${makeApprovalToken(context.config.secret, quote.id, expiresAt)}`, expiresAt };
}

export const send = staff({
  summary: "Freeze the draft, retire an earlier sent version, and get the customer's approval link. No mail is sent",
  roles: OFFICE, writes: true, errors: ["not_found", "quote_not_draft", "quote_empty", "quote_date_passed"],
  input: quoteId,
  async run(context, { quoteId: id }) {
    const { db, actor, now, today } = context;
    await findJob(db, actor, (await getQuote(db, id)).jobId);
    return db.transaction(async (tx) => {
      const { job, quote } = await lockQuote(tx, id);
      if (quote.status !== "draft") throw new AppError(409, "quote_not_draft", "This quote has already been sent.");
      if (quote.totals.totalCents <= 0) throw new AppError(422, "quote_empty", "Add at least one line with a price first.");
      if (quote.validUntil < today) throw new AppError(422, "quote_date_passed", "The valid until date has passed.");
      await tx.update(quotes).set({ status: "superseded" }).where(and(eq(quotes.jobId, job.id), eq(quotes.status, "sent")));
      await tx.update(quotes).set({ status: "sent", sentAt: now, totalCents: quote.totals.totalCents }).where(eq(quotes.id, id));
      await addEvent(tx, { jobId: job.id, actorName: actor.name, kind: "quote", officeOnly: true, summary: `Sent quote version ${quote.version}`, at: now });
      await refreshMoney(tx, job.id);
      if (job.stage === "enquiry") await setStage(tx, job, "quoted", null, actor.name, now);
      return linkFor(context, quote);
    });
  },
});

export const link = staff({
  summary: "Get the approval link of a sent quote again",
  roles: OFFICE, writes: false, errors: ["not_found", "quote_not_open"],
  input: quoteId,
  async run(context, { quoteId: id }) {
    const quote = await getQuote(context.db, id);
    await findJob(context.db, context.actor, quote.jobId);
    if (quote.status !== "sent") throw new AppError(409, "quote_not_open", "Only a sent quote has an approval link.");
    return linkFor(context, quote);
  },
});

async function decide(context: PublicContext, id: string, approve: boolean, by: string, actorName: string, throughLink = false) {
  const { db, now, today } = context;
  return db.transaction(async (tx) => {
    const { job, quote } = await lockQuote(tx, id);
    if (throughLink && job.outcome === "lost") throw withdrawn();
    const wanted = approve ? "approved" : "declined";
    if (quote.status === wanted) return { status: quote.status };
    if (quote.status !== "sent") {
      throw new AppError(409, "quote_not_open", quote.status === "superseded" ? "There is a newer version of this quote." : "This quote is no longer open.");
    }
    if (quote.validUntil < today) throw new AppError(409, "quote_date_passed", "This quote is past its valid until date.");
    if (approve) await tx.update(quotes).set({ status: "superseded" }).where(and(eq(quotes.jobId, job.id), eq(quotes.status, "approved")));
    await tx.update(quotes).set({ status: wanted, decidedAt: now, decidedBy: by }).where(eq(quotes.id, id));
    await addEvent(tx, {
      jobId: job.id, actorName, kind: "quote", officeOnly: true, at: now,
      summary: `Quote version ${quote.version} ${wanted} by ${by}`,
    });
    await refreshMoney(tx, job.id);
    if (approve && (job.stage === "enquiry" || job.stage === "quoted")) await setStage(tx, job, "approved", null, actorName, now);
    return { status: wanted as "approved" | "declined" };
  });
}

export const recordDecision = staff({
  summary: "Record an answer the customer gave by phone or in person",
  roles: OFFICE, writes: true, errors: ["not_found", "quote_not_open", "quote_date_passed"],
  input: z.object({ quoteId: uuid, approve: z.boolean(), by: required(200) }),
  async run(context: Context, input) {
    await findJob(context.db, context.actor, (await getQuote(context.db, input.quoteId)).jobId);
    return decide(context, input.quoteId, input.approve, input.by, context.actor.name);
  },
});

const token = z.string().min(1).max(600);

/** Closing a job as lost takes its links back. */
export const withdrawn = () => new AppError(403, "link_invalid", "This quote has been withdrawn.");

export const publicView = open({
  summary: "The quote behind an approval link, for the customer",
  writes: false, errors: ["link_invalid", "link_expired", "not_found"],
  input: z.object({ token }),
  async run({ db, config, now, today, settings }, input) {
    const quote = await getQuote(db, readApprovalToken(config.secret, input.token, now));
    const [row] = await db.select({ number: jobs.number, title: jobs.title, customerName: customers.name, outcome: jobs.outcome })
      .from(jobs).innerJoin(customers, eq(customers.id, jobs.customerId)).where(eq(jobs.id, quote.jobId));
    if (row!.outcome === "lost") throw withdrawn();
    const { outcome: _, ...job } = row!;
    const [newer] = await db.select({ one: sql`1` }).from(quotes)
      .where(and(eq(quotes.jobId, quote.jobId), ne(quotes.id, quote.id), inArray(quotes.status, ["sent", "approved"]), sql`${quotes.version} > ${quote.version}`));
    return {
      company: { name: settings.companyName, address: settings.companyAddress, currency: settings.currency },
      job,
      quote: {
        version: quote.version, status: quote.status, validUntil: quote.validUntil, message: quote.message,
        items: quote.items, totals: quote.totals, depositBp: quote.depositBp, decidedAt: quote.decidedAt, decidedBy: quote.decidedBy,
      },
      canDecide: quote.status === "sent" && quote.validUntil >= today,
      newerVersion: newer !== undefined,
    };
  },
});

export const publicDecide = open({
  summary: "The customer approves or declines through the link",
  writes: true, errors: ["link_invalid", "link_expired", "not_found", "quote_not_open", "quote_date_passed"],
  input: z.object({ token, approve: z.boolean(), name: required(200) }),
  async run(context, input) {
    const id = readApprovalToken(context.config.secret, input.token, context.now);
    return decide(context, id, input.approve, input.name, `${input.name} (customer)`, true);
  },
});
