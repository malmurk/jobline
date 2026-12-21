import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { compareVersions, same } from "@/domain/conflict";
import { customerKey } from "@/domain/import/customers";
import { seesMoney } from "@/domain/roles";
import { checkMove, isLate, STAGE_LABELS, STAGES, type Stage } from "@/domain/stages";
import type { Db } from "../db/client";
import {
  customers, events, files, invoices, jobAssignees, jobs, notes, payments, quotes, users, type FieldChange,
} from "../db/schema";
import { AppError, notFound } from "../errors";
import { quotesOf } from "../jobs/quote-data";
import { assigneesOf, byDue, jobCards, jobFilters, jobWhere, newestFirst } from "../jobs/queries";
import { addEvent, findJob, lockJob, moneyOf, searchTextFor, stale, takeNumbers, type Job } from "../jobs/store";
import { EVERYONE, isoDate, line, OFFICE, page, required, staff, uuid } from "./define";

const stage = z.enum(STAGES);

export const board = staff({
  summary: "Jobs grouped by stage: a count and the first cards of each column",
  roles: EVERYONE, writes: false, errors: [],
  input: jobFilters.extend({ perStage: z.int().min(1).max(50).default(30) }),
  async run(context, input) {
    const counts = await context.db.select({ stage: jobs.stage, count: sql`count(*)`.mapWith(Number) })
      .from(jobs).where(jobWhere(context, input)).groupBy(jobs.stage);
    const columns = await Promise.all(STAGES.map(async (s) => {
      const count = counts.find((c) => c.stage === s)?.count ?? 0;
      const order = s === "closed" ? newestFirst : byDue;
      const cards = count ? await jobCards(context, jobWhere(context, input, s), order, input.perStage, 0) : [];
      return { stage: s, label: STAGE_LABELS[s], count, jobs: cards };
    }));
    return { today: context.today, columns };
  },
});

export const list = staff({
  summary: "One page of jobs, also used to load more cards of one board column",
  roles: EVERYONE, writes: false, errors: [],
  input: jobFilters.extend({ stage: stage.nullish(), sort: z.enum(["due", "newest"]).default("due"), ...page.shape }),
  async run(context, input) {
    const where = jobWhere(context, input, input.stage);
    const [total] = await context.db.select({ count: sql`count(*)`.mapWith(Number) }).from(jobs).where(where);
    const order = input.sort === "newest" || input.stage === "closed" ? newestFirst : byDue;
    return { total: total!.count, jobs: await jobCards(context, where, order, input.limit, input.offset) };
  },
});

export const get = staff({
  summary: "Everything on the job page. Crew get the work without quotes, invoices, payments or office notes",
  roles: EVERYONE, writes: false, errors: ["not_found"],
  input: z.object({ jobId: uuid }),
  async run({ db, actor, today, settings }, { jobId }) {
    const job = await findJob(db, actor, jobId);
    const office = seesMoney(actor.role);
    const [customer] = await db.select().from(customers).where(eq(customers.id, job.customerId));
    const people = await assigneesOf(db, [jobId]);
    const jobNotes = await db.select({
      id: notes.id, authorName: notes.authorName, body: notes.body, officeOnly: notes.officeOnly, createdAt: notes.createdAt,
    }).from(notes).where(and(eq(notes.jobId, jobId), office ? undefined : eq(notes.officeOnly, false)))
      .orderBy(desc(notes.createdAt)).limit(200);
    const jobFiles = await db.select({
      id: files.id, name: files.name, mime: files.mime, size: files.size, officeOnly: files.officeOnly,
      uploadedByName: files.uploadedByName, createdAt: files.createdAt,
    }).from(files).where(and(eq(files.jobId, jobId), office ? undefined : eq(files.officeOnly, false)))
      .orderBy(desc(files.createdAt));
    const timeline = await db.select({
      id: events.id, at: events.at, actorName: events.actorName, kind: events.kind, summary: events.summary, changes: events.changes,
    }).from(events).where(and(eq(events.jobId, jobId), office ? undefined : eq(events.officeOnly, false)))
      .orderBy(desc(events.id)).limit(200);
    const versions = await quotesOf(db, jobId);
    const current = versions.find((q) => q.status === "approved") ?? versions[0];

    const work = {
      job: {
        id: job.id, number: job.number, title: job.title, details: job.details, address: job.address,
        stage: job.stage, outcome: job.outcome, orderedOn: job.orderedOn, dueOn: job.dueOn, version: job.version,
        late: isLate(job.stage, job.dueOn, today), assignees: people.get(jobId)!,
      },
      customer: {
        id: customer!.id, name: customer!.name, contact: customer!.contact, phone: customer!.phone, address: customer!.address,
      },
      items: (current?.items ?? []).map((i) => ({ description: i.description, quantityMilli: i.quantityMilli, unit: i.unit })),
      notes: jobNotes, files: jobFiles, timeline,
    };
    if (!office) return { ...work, office: null };
    return {
      ...work,
      office: {
        customerEmail: customer!.email,
        defaultTaxBp: settings.defaultTaxBp,
        money: moneyOf(job),
        quotes: versions,
        invoices: await db.select().from(invoices).where(eq(invoices.jobId, jobId)).orderBy(asc(invoices.createdAt), asc(invoices.number)),
        payments: await db.select().from(payments).where(eq(payments.jobId, jobId)).orderBy(asc(payments.paidOn), asc(payments.createdAt)),
      },
    };
  },
});

export const customerFields = z.object({
  name: required(200),
  contact: line(200).default(""),
  email: z.union([z.literal(""), z.email().max(200)]).default(""),
  phone: line(60).default(""),
  address: line(500).default(""),
});

/** Finds the customer by name first, so typing a known name again does not make a second one. */
async function customerFor(tx: Db, input: z.output<typeof customerFields>) {
  const key = customerKey(input.name);
  await tx.insert(customers).values({ ...input, key }).onConflictDoNothing({ target: customers.key });
  const [row] = await tx.select().from(customers).where(eq(customers.key, key));
  return row!;
}

async function checkAssignees(tx: Db, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)].sort();
  if (unique.length === 0) return unique;
  const found = await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, unique), eq(users.active, true)));
  if (found.length !== unique.length) throw notFound("Person");
  return unique;
}

export const create = staff({
  summary: "New enquiry, for a known customer (customerId) or a new one (customer)",
  roles: OFFICE, writes: true, errors: ["not_found"],
  input: z.object({
    customerId: uuid.nullish(), customer: customerFields.nullish(),
    title: required(200), details: line(5000).default(""), address: line(500).default(""),
    orderedOn: isoDate.nullish(), dueOn: isoDate.nullish(), assigneeIds: z.array(uuid).max(20).default([]),
  }).refine((v) => !!v.customerId !== !!v.customer, "Give either customerId or customer"),
  async run({ db, actor, now, today }, input) {
    return db.transaction(async (tx) => {
      const customer = input.customer
        ? await customerFor(tx, input.customer)
        : (await tx.select().from(customers).where(eq(customers.id, input.customerId!)))[0];
      if (!customer) throw notFound("Customer");
      const assignees = await checkAssignees(tx, input.assigneeIds);
      const number = await takeNumbers(tx, "JOB");
      const [job] = await tx.insert(jobs).values({
        number, customerId: customer.id, title: input.title, details: input.details,
        address: input.address || customer.address, orderedOn: input.orderedOn ?? today, dueOn: input.dueOn ?? null,
        searchText: searchTextFor(number, input.title, customer.name), createdAt: now, updatedAt: now,
      }).returning({ id: jobs.id });
      const jobId = job!.id;
      if (assignees.length) await tx.insert(jobAssignees).values(assignees.map((userId) => ({ jobId, userId })));
      await addEvent(tx, { jobId, actorName: actor.name, kind: "created", officeOnly: false, summary: "Created the job", jobVersion: 1, at: now });
      return { jobId, number };
    });
  },
});

const editable = z.object({
  title: required(200), details: line(5000), address: line(500), dueOn: isoDate.nullable(),
  customerId: uuid, assigneeIds: z.array(uuid).max(20),
}).partial();
type Editable = Required<z.output<typeof editable>>;

/** Walks the timeline back from now to see the job as it was at an earlier version. */
async function fieldsAt(tx: Db, jobId: string, current: Record<string, unknown>, version: number) {
  const before = { ...current };
  const later = await tx.select({ changes: events.changes }).from(events)
    .where(and(eq(events.jobId, jobId), gt(events.jobVersion, version))).orderBy(desc(events.jobVersion));
  for (const event of later) for (const change of event.changes) before[change.field] = change.from;
  return before;
}

/** Names for the customer and staff ids in a conflict, so the screen can show words. */
async function namesFor(tx: Db, values: unknown[]): Promise<Record<string, string>> {
  const ids = [...new Set(values.flat().filter((v): v is string => uuid.safeParse(v).success))];
  if (ids.length === 0) return {};
  const found = [
    ...(await tx.select({ id: customers.id, name: customers.name }).from(customers).where(inArray(customers.id, ids))),
    ...(await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))),
  ];
  return Object.fromEntries(found.map((f) => [f.id, f.name]));
}

async function refuseStaleEdit(tx: Db, job: Job, current: Record<string, unknown>, wanted: Record<string, unknown>, version: number) {
  const fields = compareVersions(await fieldsAt(tx, job.id, current, version), current, wanted);
  const [last] = await tx.select({ by: events.actorName, at: events.at }).from(events)
    .where(and(eq(events.jobId, job.id), eq(events.jobVersion, job.version)));
  return stale(`${last?.by ?? "Someone else"} changed this job while you had it open.`, {
    version: job.version, changedBy: last?.by ?? null, changedAt: last?.at ?? null, fields,
    labels: await namesFor(tx, fields.flatMap((f) => [f.before, f.theirs, f.yours])),
  });
}

export const update = staff({
  summary: "Edit a job. `version` is the one the person opened. If the job changed since, nothing is saved and both versions come back field by field",
  roles: OFFICE, writes: true, errors: ["not_found", "changed_by_someone_else", "already_invoiced"],
  input: z.object({ jobId: uuid, version: z.int().min(1), changes: editable }),
  async run({ db, actor, now }, { jobId, version, changes }) {
    return db.transaction(async (tx) => {
      const job = await lockJob(tx, jobId);
      const people = await tx.select({ id: jobAssignees.userId }).from(jobAssignees).where(eq(jobAssignees.jobId, jobId));
      const current: Editable & { stage: Stage } = {
        title: job.title, details: job.details, address: job.address, dueOn: job.dueOn,
        customerId: job.customerId, assigneeIds: people.map((p) => p.id).sort(), stage: job.stage,
      };
      const wanted: Partial<Editable> = { ...changes };
      if (changes.assigneeIds) wanted.assigneeIds = await checkAssignees(tx, changes.assigneeIds);
      if (job.version !== version) throw await refuseStaleEdit(tx, job, current, wanted, version);

      const diff: FieldChange[] = (Object.keys(wanted) as (keyof Editable)[])
        .filter((f) => !same(current[f], wanted[f])).map((f) => ({ field: f, from: current[f], to: wanted[f] }));
      if (diff.length === 0) return { version };
      const { assigneeIds, ...columns } = wanted;
      const customerId = columns.customerId ?? job.customerId;
      if (customerId !== job.customerId && (job.invoicedCents !== 0 || job.paidCents !== 0)) {
        throw new AppError(409, "already_invoiced", "This job has invoices or payments, so its customer cannot change.");
      }
      const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, customerId));
      if (!customer) throw notFound("Customer");
      await tx.update(jobs).set({
        ...columns, version: version + 1, updatedAt: now,
        searchText: searchTextFor(job.number, columns.title ?? job.title, customer.name),
      }).where(eq(jobs.id, jobId));
      if (assigneeIds) {
        await tx.delete(jobAssignees).where(eq(jobAssignees.jobId, jobId));
        if (assigneeIds.length) await tx.insert(jobAssignees).values(assigneeIds.map((userId) => ({ jobId, userId })));
      }
      await addEvent(tx, { jobId, actorName: actor.name, kind: "edited", officeOnly: false, summary: "Edited the job", changes: diff, jobVersion: version + 1, at: now });
      return { version: version + 1 };
    });
  },
});

/** Shared by the board and by quote approval. The job must be locked. */
export async function setStage(tx: Db, job: Job, to: Stage, outcome: "won" | "lost" | null, actorName: string, now: Date) {
  const version = job.version + 1;
  await tx.update(jobs).set({ stage: to, outcome, version, updatedAt: now }).where(eq(jobs.id, job.id));
  await addEvent(tx, {
    jobId: job.id, actorName, kind: "moved", officeOnly: false, jobVersion: version, at: now,
    summary: `Moved from ${STAGE_LABELS[job.stage]} to ${STAGE_LABELS[to]}${outcome === "lost" ? " as lost" : ""}`,
    changes: [{ field: "stage", from: job.stage, to }],
  });
  return version;
}

export const move = staff({
  summary: "Move a job to another stage. `from` is the stage the person saw. If the job is elsewhere by now, the move is refused",
  roles: EVERYONE, writes: true,
  errors: ["not_found", "changed_by_someone_else", "needs_sent_quote", "needs_approved_quote", "already_approved", "already_invoiced",
    "not_installed", "not_fully_invoiced", "not_settled", "lost_but_invoiced", "stage_not_for_crew"],
  input: z.object({ jobId: uuid, from: stage, to: stage, outcome: z.enum(["won", "lost"]).default("won") }),
  async run({ db, actor, now }, input) {
    await findJob(db, actor, input.jobId);
    return db.transaction(async (tx) => {
      const job = await lockJob(tx, input.jobId);
      if (job.stage === input.to) return { stage: job.stage, version: job.version };
      if (job.stage !== input.from) {
        const [last] = await tx.select({ by: events.actorName, at: events.at }).from(events)
          .where(and(eq(events.jobId, job.id), eq(events.kind, "moved"))).orderBy(desc(events.id)).limit(1);
        throw stale(`${last?.by ?? "Someone else"} already moved this job to ${STAGE_LABELS[job.stage]}.`, {
          stage: job.stage, version: job.version, changedBy: last?.by ?? null, changedAt: last?.at ?? null,
        });
      }
      const statuses = await tx.select({ status: quotes.status }).from(quotes).where(eq(quotes.jobId, job.id));
      const outcome = input.to === "closed" ? input.outcome : null;
      const refusal = checkMove({
        role: actor.role, from: job.stage, to: input.to, outcome,
        hasSentQuote: statuses.some((q) => q.status !== "draft"),
        hasApprovedQuote: statuses.some((q) => q.status === "approved"),
        invoicedCents: job.invoicedCents, agreedCents: job.agreedCents, paidCents: job.paidCents,
      });
      if (refusal) throw new AppError(409, refusal.code, refusal.message);
      return { stage: input.to, version: await setStage(tx, job, input.to, outcome, actor.name, now) };
    });
  },
});

export const addNote = staff({
  summary: "Add a note. Office can keep a note from the crew with officeOnly",
  roles: EVERYONE, writes: true, errors: ["not_found"],
  input: z.object({ jobId: uuid, body: required(5000), officeOnly: z.boolean().default(false) }),
  async run({ db, actor, now }, input) {
    await findJob(db, actor, input.jobId);
    const officeOnly = seesMoney(actor.role) && input.officeOnly;
    return db.transaction(async (tx) => {
      const [note] = await tx.insert(notes).values({
        jobId: input.jobId, body: input.body, officeOnly, authorId: actor.id, authorName: actor.name, createdAt: now,
      }).returning({ id: notes.id });
      await addEvent(tx, { jobId: input.jobId, actorName: actor.name, kind: "note", officeOnly, summary: "Added a note", at: now });
      return { noteId: note!.id };
    });
  },
});
