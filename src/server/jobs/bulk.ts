import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "../db/client";
import { events, invoices, jobAssignees, jobs, notes, payments, quoteItems, quotes } from "../db/schema";

/** Whole jobs with their history, as the import and the seed create them. */
export interface JobBundle {
  job: typeof jobs.$inferInsert & { id: string };
  quotes: { row: typeof quotes.$inferInsert & { id: string }; items: Omit<typeof quoteItems.$inferInsert, "quoteId" | "position">[] }[];
  invoices: (typeof invoices.$inferInsert)[];
  payments: (typeof payments.$inferInsert)[];
  notes: (typeof notes.$inferInsert)[];
  events: (typeof events.$inferInsert)[];
  assigneeIds: string[];
}

/** PostgreSQL takes at most 65,535 parameters in one statement. */
export async function insertMany<T extends PgTable>(tx: Db, table: T, rows: T["$inferInsert"][], size = 1000): Promise<void> {
  for (let i = 0; i < rows.length; i += size) {
    await tx.insert(table).values(rows.slice(i, i + size) as never);
  }
}

export async function insertBundles(tx: Db, bundles: readonly JobBundle[]): Promise<void> {
  await insertMany(tx, jobs, bundles.map((b) => b.job));
  await insertMany(tx, jobAssignees, bundles.flatMap((b) => b.assigneeIds.map((userId) => ({ jobId: b.job.id, userId }))));
  await insertMany(tx, quotes, bundles.flatMap((b) => b.quotes.map((q) => q.row)));
  await insertMany(tx, quoteItems, bundles.flatMap((b) => b.quotes.flatMap((q) => q.items.map((item, position) => ({ ...item, quoteId: q.row.id, position })))));
  await insertMany(tx, invoices, bundles.flatMap((b) => b.invoices));
  await insertMany(tx, payments, bundles.flatMap((b) => b.payments));
  await insertMany(tx, notes, bundles.flatMap((b) => b.notes));
  await insertMany(tx, events, bundles.flatMap((b) => b.events));
}
