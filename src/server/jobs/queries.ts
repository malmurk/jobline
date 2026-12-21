import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { seesMoney } from "@/domain/roles";
import { isLate, type Stage } from "@/domain/stages";
import { line, uuid, type Actor, type Context } from "../actions/define";
import type { Db } from "../db/client";
import { customers, jobAssignees, jobs, users } from "../db/schema";
import { moneyOf, visibleJobs, type Job } from "./store";

export const jobFilters = z.object({
  search: line(100).default(""),
  assigneeId: uuid.nullish(),
  customerId: uuid.nullish(),
  late: z.boolean().default(false),
});

const UNFINISHED: Stage[] = ["enquiry", "quoted", "approved", "in_production", "ready"];

export function jobWhere(
  { db, actor, today }: Context,
  filters: z.output<typeof jobFilters>,
  stage?: Stage | null,
): SQL | undefined {
  const words = filters.search.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  return and(
    visibleJobs(db, actor),
    stage ? eq(jobs.stage, stage) : undefined,
    ...words.map((w) => sql`${jobs.searchText} like ${`%${w.replace(/[\\%_]/g, "\\$&")}%`}`),
    filters.customerId ? eq(jobs.customerId, filters.customerId) : undefined,
    filters.assigneeId
      ? sql`exists (select 1 from ${jobAssignees} where ${jobAssignees.jobId} = ${jobs.id} and ${jobAssignees.userId} = ${filters.assigneeId})`
      : undefined,
    filters.late ? and(lt(jobs.dueOn, today), inArray(jobs.stage, UNFINISHED)) : undefined,
  );
}

export const byDue = [sql`${jobs.dueOn} asc nulls last`, asc(jobs.id)];
export const newestFirst = [desc(jobs.number)];

const cardFields = {
  id: jobs.id, number: jobs.number, title: jobs.title, stage: jobs.stage, outcome: jobs.outcome,
  orderedOn: jobs.orderedOn, dueOn: jobs.dueOn, version: jobs.version, customerName: customers.name,
  agreedCents: jobs.agreedCents, invoicedCents: jobs.invoicedCents, paidCents: jobs.paidCents,
};
type CardRow = Pick<Job, Exclude<keyof typeof cardFields, "customerName">> & { customerName: string };

export interface Person {
  id: string;
  name: string;
}

/** The crew card is built field by field, so a column added later cannot leak a price. */
function toCard(row: CardRow, actor: Actor, today: string, assignees: Person[]) {
  const card = {
    id: row.id, number: row.number, title: row.title, stage: row.stage, outcome: row.outcome,
    orderedOn: row.orderedOn, dueOn: row.dueOn, version: row.version, customerName: row.customerName,
    late: isLate(row.stage, row.dueOn, today), assignees,
  };
  return seesMoney(actor.role) ? { ...card, money: moneyOf(row) } : card;
}

export type JobCard = Omit<ReturnType<typeof toCard>, "money"> & { money?: ReturnType<typeof moneyOf> };

export async function assigneesOf(db: Db, jobIds: string[]): Promise<Map<string, Person[]>> {
  const map = new Map<string, Person[]>(jobIds.map((id) => [id, []]));
  if (jobIds.length === 0) return map;
  const rows = await db.select({ jobId: jobAssignees.jobId, id: users.id, name: users.name })
    .from(jobAssignees).innerJoin(users, eq(users.id, jobAssignees.userId))
    .where(jobIds.length <= 100 ? inArray(jobAssignees.jobId, jobIds) : undefined).orderBy(asc(users.name));
  for (const { jobId, ...user } of rows) map.get(jobId)?.push(user);
  return map;
}

export async function jobCards(
  { db, actor, today }: Context, where: SQL | undefined, order: SQL[], limit: number, offset: number,
): Promise<JobCard[]> {
  const rows = await db.select(cardFields).from(jobs)
    .innerJoin(customers, eq(customers.id, jobs.customerId))
    .where(where).orderBy(...order).limit(limit).offset(offset);
  const people = await assigneesOf(db, rows.map((r) => r.id));
  return rows.map((r) => toCard(r, actor, today, people.get(r.id)!));
}
