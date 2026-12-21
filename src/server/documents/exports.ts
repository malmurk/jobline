import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { AGE_BUCKETS, type AgeBucket } from "@/domain/ledger";
import { seesMoney } from "@/domain/roles";
import { STAGE_LABELS, STAGES } from "@/domain/stages";
import type { Context } from "../actions/define";
import { listFields } from "../actions/invoices";
import { debtors, paymentRows } from "../actions/payments";
import { customers, invoices, jobs } from "../db/schema";
import { AppError } from "../errors";
import { byDue, jobCards, jobFilters, jobWhere, type JobCard } from "../jobs/queries";
import { writeSpreadsheet, type Column } from "./sheets";

export const EXPORTS = ["jobs", "customers", "invoices", "payments", "money"] as const;
export const exportInput = jobFilters.extend({ list: z.enum(EXPORTS), stage: z.enum(STAGES).nullish() });

const MAX_ROWS = 50_000;
const column = <T>(header: string, kind: Column<T>["kind"], value: Column<T>["value"], width?: number): Column<T> => ({ header, kind, value, ...(width ? { width } : {}) });

const jobColumns: Column<JobCard>[] = [
  column("Job", "number", (j) => j.number),
  column("Customer", "text", (j) => j.customerName),
  column("Title", "text", (j) => j.title, 40),
  column("Stage", "text", (j) => (j.outcome === "lost" ? "Closed, lost" : STAGE_LABELS[j.stage]), 16),
  column("Ordered", "date", (j) => j.orderedOn),
  column("Due", "date", (j) => j.dueOn),
  column("Late", "text", (j) => (j.late ? "yes" : ""), 8),
  column("Assigned to", "text", (j) => j.assignees.map((a) => a.name).join(", ")),
];
const jobMoneyColumns: Column<JobCard>[] = [
  column("Agreed", "money", (j) => j.money!.agreedCents),
  column("Invoiced", "money", (j) => j.money!.invoicedCents),
  column("Paid", "money", (j) => j.money!.paidCents),
  column("Owed", "money", (j) => j.money!.owedCents),
  column("Paid ahead", "money", (j) => j.money!.aheadCents),
];
const AGE_HEADERS: Record<AgeBucket, string> = {
  not_due: "Not due", d1_30: "1 to 30 days", d31_60: "31 to 60 days", d61_90: "61 to 90 days", d90_plus: "Over 90 days",
};

/** Crew can export their own jobs without prices. Every other list is for the office. */
export async function exportList(context: Context, input: z.output<typeof exportInput>): Promise<{ name: string; bytes: Buffer }> {
  const { db, actor, today } = context;
  const office = seesMoney(actor.role);
  if (!office && input.list !== "jobs") throw new AppError(403, "not_allowed", "You do not have access to this.");
  const done = async <T>(title: string, rows: readonly T[], columns: (c: typeof column<T>) => Column<T>[]) => ({
    name: `${input.list}-${today}.xlsx`, bytes: await writeSpreadsheet(title, columns(column), rows),
  });

  switch (input.list) {
    case "jobs": {
      const rows = await jobCards(context, jobWhere(context, input, input.stage), byDue, MAX_ROWS, 0);
      return done("Jobs", rows, () => (office ? [...jobColumns, ...jobMoneyColumns] : jobColumns));
    }
    case "customers": {
      const rows = await db.select({
        name: customers.name, contact: customers.contact, email: customers.email, phone: customers.phone, address: customers.address,
        jobs: sql`count(${jobs.id})`.mapWith(Number),
        invoiced: sql`coalesce(sum(${jobs.invoicedCents}), 0)`.mapWith(Number), paid: sql`coalesce(sum(${jobs.paidCents}), 0)`.mapWith(Number),
      }).from(customers).leftJoin(jobs, eq(jobs.customerId, customers.id)).groupBy(customers.id).orderBy(asc(customers.name)).limit(MAX_ROWS);
      return done("Customers", rows, (c) => [
        c("Customer", "text", (r) => r.name), c("Contact", "text", (r) => r.contact), c("Email", "text", (r) => r.email),
        c("Phone", "text", (r) => r.phone), c("Address", "text", (r) => r.address, 40), c("Jobs", "number", (r) => r.jobs),
        c("Invoiced", "money", (r) => r.invoiced), c("Paid", "money", (r) => r.paid),
      ]);
    }
    case "invoices": {
      const rows = await db.select(listFields).from(invoices).orderBy(desc(invoices.issuedOn), desc(invoices.id)).limit(MAX_ROWS);
      const sign = (r: { kind: string }) => (r.kind === "credit_note" ? -1 : 1);
      return done("Invoices", rows, (c) => [
        c("Number", "text", (r) => r.number, 16),
        c("Kind", "text", (r) => ({ deposit: "Deposit", final: "Final", credit_note: "Credit note", opening: "Opening balance" })[r.kind], 16),
        c("Customer", "text", (r) => r.customerName), c("Job", "text", (r) => r.jobTitle, 40),
        c("Issued", "date", (r) => r.issuedOn), c("Due", "date", (r) => r.dueOn), c("Net", "money", (r) => sign(r) * r.netCents),
        c("Tax", "money", (r) => sign(r) * r.taxCents), c("Total", "money", (r) => sign(r) * r.totalCents),
      ]);
    }
    case "payments":
      return done("Payments", await paymentRows(db, MAX_ROWS, 0), (c) => [
        c("Date", "date", (r) => r.paidOn), c("Kind", "text", (r) => (r.kind === "refund" ? "Refund" : "Payment"), 12),
        c("Customer", "text", (r) => r.customerName), c("Job", "number", (r) => r.jobNumber), c("Title", "text", (r) => r.jobTitle, 40),
        c("Method", "text", (r) => r.method, 12), c("Reference", "text", (r) => r.reference),
        c("Amount", "money", (r) => (r.kind === "refund" ? -r.amountCents : r.amountCents)),
      ]);
    case "money":
      return done("Owed by customer", await debtors(db, today), (c) => [
        c("Customer", "text", (r) => r.customerName), c("Jobs", "number", (r) => r.jobs),
        c("Owed", "money", (r) => r.owedCents), c("Overdue", "money", (r) => r.overdueCents),
        ...AGE_BUCKETS.map((b) => c(AGE_HEADERS[b], "money", (r) => r.ages[b])),
      ]);
  }
}
