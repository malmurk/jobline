import { sql } from "drizzle-orm";
import {
  bigint, bigserial, boolean, check, customType, date, index, integer, jsonb, pgTable, primaryKey,
  text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { RawCell } from "@/domain/import/cells";
import type { DiscountKind, RateAmount } from "@/domain/quote";
import type { Role } from "@/domain/roles";
import type { Outcome, Stage } from "@/domain/stages";

const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({ dataType: () => "bytea" });
const cents = (name: string) => bigint(name, { mode: "number" }).notNull().default(0);
const moment = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const id = () => uuid("id").primaryKey().defaultRandom();

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  companyName: text("company_name").notNull(),
  companyAddress: text("company_address").notNull(),
  taxNumber: text("tax_number").notNull().default(""),
  currency: text("currency").notNull().default("EUR"),
  timeZone: text("time_zone").notNull().default("Europe/Dublin"),
  defaultTaxBp: integer("default_tax_bp").notNull().default(2000),
  defaultDepositBp: integer("default_deposit_bp").notNull().default(5000),
  paymentDays: integer("payment_days").notNull().default(14),
  seededAt: moment("seeded_at"),
}, (t) => [check("settings_one_row", sql`${t.id} = 1`)]);

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  role: text("role").$type<Role>().notNull(),
  passwordHash: text("password_hash"),
  active: boolean("active").notNull().default(true),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("users_email").on(sql`lower(${t.email})`),
  check("users_role", sql`${t.role} in ('owner','office','crew')`),
]);

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  visitorId: text("visitor_id"),
  createdAt: moment("created_at").notNull().defaultNow(),
  expiresAt: moment("expires_at").notNull(),
}, (t) => [index("sessions_user").on(t.userId), index("sessions_expires").on(t.expiresAt)]);

export const loginAttempts = pgTable("login_attempts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  key: text("key").notNull(),
  at: moment("at").notNull().defaultNow(),
}, (t) => [index("login_attempts_key_at").on(t.key, t.at)]);

export const demoUsage = pgTable("demo_usage", {
  visitorId: text("visitor_id").primaryKey(),
  writes: integer("writes").notNull().default(0),
  uploadBytes: bigint("upload_bytes", { mode: "number" }).notNull().default(0),
});

export const customers = pgTable("customers", {
  id: id(),
  name: text("name").notNull(),
  key: text("key").notNull(),
  contact: text("contact").notNull().default(""),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  address: text("address").notNull().default(""),
  version: integer("version").notNull().default(1),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("customers_key").on(t.key), index("customers_name").on(t.name, t.id)]);

export const jobs = pgTable("jobs", {
  id: id(),
  number: integer("number").notNull(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  title: text("title").notNull(),
  details: text("details").notNull().default(""),
  address: text("address").notNull().default(""),
  stage: text("stage").$type<Stage>().notNull().default("enquiry"),
  outcome: text("outcome").$type<Outcome>(),
  orderedOn: date("ordered_on", { mode: "string" }).notNull(),
  dueOn: date("due_on", { mode: "string" }),
  /** Goes up on every edit or move a person makes. Used for optimistic locking. */
  version: integer("version").notNull().default(1),
  /** Totals below are recomputed from quotes, invoices and payments while the job row is locked. */
  agreedCents: cents("agreed_cents"),
  invoicedCents: cents("invoiced_cents"),
  paidCents: cents("paid_cents"),
  searchText: text("search_text").notNull(),
  importKey: text("import_key"),
  createdAt: moment("created_at").notNull().defaultNow(),
  updatedAt: moment("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("jobs_number").on(t.number),
  uniqueIndex("jobs_import_key").on(t.importKey),
  index("jobs_stage_due").on(t.stage, t.dueOn, t.id),
  index("jobs_due").on(t.dueOn, t.id),
  index("jobs_customer").on(t.customerId),
  index("jobs_owed").on(t.id).where(sql`${t.invoicedCents} > ${t.paidCents}`),
  index("jobs_search").using("gin", sql`${t.searchText} gin_trgm_ops`),
  check("jobs_stage", sql`${t.stage} in ('enquiry','quoted','approved','in_production','ready','installed','closed')`),
]);

export const jobAssignees = pgTable("job_assignees", {
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
}, (t) => [primaryKey({ columns: [t.jobId, t.userId] }), index("job_assignees_user").on(t.userId, t.jobId)]);

export const notes = pgTable("notes", {
  id: id(),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  authorId: uuid("author_id").references(() => users.id),
  authorName: text("author_name").notNull(),
  body: text("body").notNull(),
  officeOnly: boolean("office_only").notNull().default(false),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [index("notes_job").on(t.jobId, t.createdAt)]);

export const files = pgTable("files", {
  id: id(),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  officeOnly: boolean("office_only").notNull().default(false),
  data: bytea("data").notNull(),
  uploadedBy: uuid("uploaded_by").references(() => users.id),
  uploadedByName: text("uploaded_by_name").notNull(),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [index("files_job").on(t.jobId, t.createdAt)]);

export const QUOTE_STATUSES = ["draft", "sent", "approved", "declined", "superseded"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];

export const quotes = pgTable("quotes", {
  id: id(),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  status: text("status").$type<QuoteStatus>().notNull().default("draft"),
  discountKind: text("discount_kind").$type<DiscountKind>().notNull().default("none"),
  discountValue: bigint("discount_value", { mode: "number" }).notNull().default(0),
  depositBp: integer("deposit_bp").notNull(),
  validUntil: date("valid_until", { mode: "string" }).notNull(),
  message: text("message").notNull().default(""),
  totalCents: cents("total_cents"),
  lockVersion: integer("lock_version").notNull().default(1),
  sentAt: moment("sent_at"),
  decidedAt: moment("decided_at"),
  decidedBy: text("decided_by"),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("quotes_job_version").on(t.jobId, t.version),
  uniqueIndex("quotes_one_approved").on(t.jobId).where(sql`${t.status} = 'approved'`),
  uniqueIndex("quotes_one_sent").on(t.jobId).where(sql`${t.status} = 'sent'`),
  uniqueIndex("quotes_one_draft").on(t.jobId).where(sql`${t.status} = 'draft'`),
]);

export const quoteItems = pgTable("quote_items", {
  id: id(),
  quoteId: uuid("quote_id").notNull().references(() => quotes.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  description: text("description").notNull(),
  quantityMilli: bigint("quantity_milli", { mode: "number" }).notNull(),
  unit: text("unit").notNull(),
  unitPriceCents: bigint("unit_price_cents", { mode: "number" }).notNull(),
  taxBp: integer("tax_bp").notNull(),
}, (t) => [uniqueIndex("quote_items_position").on(t.quoteId, t.position)]);

/** One row per number series. The row lock is what keeps numbers without gaps or repeats. */
export const counters = pgTable("counters", {
  series: text("series").primaryKey(),
  last: integer("last").notNull().default(0),
});

export type InvoiceKind = "deposit" | "final" | "opening" | "credit_note";

export interface InvoiceLine {
  description: string;
  quantityMilli: number;
  unit: string;
  unitPriceCents: number;
  taxBp: number;
  netCents: number;
}

export interface Party {
  name: string;
  address: string;
  taxNumber?: string;
  contact?: string;
  email?: string;
}

export const invoices = pgTable("invoices", {
  id: id(),
  jobId: uuid("job_id").notNull().references(() => jobs.id),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  kind: text("kind").$type<InvoiceKind>().notNull(),
  number: text("number").notNull(),
  series: text("series").notNull(),
  sequence: integer("sequence").notNull(),
  quoteId: uuid("quote_id").references(() => quotes.id),
  creditsInvoiceId: uuid("credits_invoice_id"),
  issuedOn: date("issued_on", { mode: "string" }).notNull(),
  dueOn: date("due_on", { mode: "string" }).notNull(),
  netCents: bigint("net_cents", { mode: "number" }).notNull(),
  taxCents: bigint("tax_cents", { mode: "number" }).notNull(),
  totalCents: bigint("total_cents", { mode: "number" }).notNull(),
  rates: jsonb("rates").$type<RateAmount[]>().notNull(),
  lines: jsonb("lines").$type<InvoiceLine[]>().notNull(),
  seller: jsonb("seller").$type<Party>().notNull(),
  buyer: jsonb("buyer").$type<Party>().notNull(),
  jobTitle: text("job_title").notNull(),
  reason: text("reason").notNull().default(""),
  /** Credit notes only: true puts the amount back to be invoiced again, false lowers the agreed price. */
  rebill: boolean("rebill").notNull().default(false),
  issuedByName: text("issued_by_name").notNull(),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("invoices_number").on(t.number),
  uniqueIndex("invoices_sequence").on(t.series, t.sequence),
  index("invoices_job").on(t.jobId),
  index("invoices_issued").on(t.issuedOn, t.id),
  check("invoices_total", sql`${t.totalCents} = ${t.netCents} + ${t.taxCents} and ${t.totalCents} > 0`),
]);

export const payments = pgTable("payments", {
  id: id(),
  jobId: uuid("job_id").notNull().references(() => jobs.id),
  kind: text("kind").$type<"payment" | "refund">().notNull(),
  amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
  method: text("method").notNull(),
  paidOn: date("paid_on", { mode: "string" }).notNull(),
  reference: text("reference").notNull().default(""),
  /** Sent by the browser; a double click or a retry cannot record the same payment twice. */
  requestId: uuid("request_id").notNull(),
  recordedByName: text("recorded_by_name").notNull(),
  createdAt: moment("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("payments_request").on(t.requestId),
  index("payments_job").on(t.jobId),
  index("payments_paid_on").on(t.paidOn, t.id),
  check("payments_amount", sql`${t.amountCents} > 0`),
]);

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

export const events = pgTable("events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  jobId: uuid("job_id").notNull().references(() => jobs.id, { onDelete: "cascade" }),
  actorName: text("actor_name").notNull(),
  kind: text("kind").notNull(),
  /** Never shown to crew: money, quotes, invoices, office notes. */
  officeOnly: boolean("office_only").notNull(),
  summary: text("summary").notNull(),
  changes: jsonb("changes").$type<FieldChange[]>().notNull().default([]),
  /** Job version after this event, for events that changed the job itself. */
  jobVersion: integer("job_version"),
  at: moment("at").notNull().defaultNow(),
}, (t) => [index("events_job").on(t.jobId, t.id)]);

export const imports = pgTable("imports", {
  id: id(),
  fileName: text("file_name").notNull(),
  sheet: jsonb("sheet").$type<RawCell[][]>().notNull(),
  headerRow: integer("header_row").notNull(),
  uploadedBy: uuid("uploaded_by").notNull().references(() => users.id),
  createdAt: moment("created_at").notNull().defaultNow(),
  committedAt: moment("committed_at"),
});
