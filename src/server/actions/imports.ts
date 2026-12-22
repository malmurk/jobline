import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { addDays } from "@/domain/dates";
import { text } from "@/domain/import/cells";
import { findHeaderRow, guessMapping, IMPORT_FIELDS, previewImport, type ImportOptions, type ImportRow } from "@/domain/import/preview";
import { quoteTotals, takeGross } from "@/domain/quote";
import { STAGES } from "@/domain/stages";
import type { Db } from "../db/client";
import { customers, imports, jobs } from "../db/schema";
import { readSpreadsheet } from "../documents/sheets";
import { cleanFileName } from "../documents/files";
import { AppError, notFound } from "../errors";
import type { Who } from "../limits";
import { insertBundles, insertMany, type JobBundle } from "../jobs/bulk";
import { searchTextFor, takeNumbers } from "../jobs/store";
import { sha256 } from "../tokens";
import { basisPoints, line, OFFICE, page, staff, uuid, type Context } from "./define";
import { documentNumber, seriesFor } from "./invoices";

export const DEMO_IMPORT_ROWS = 1_000;

/** Called by the upload route once the file has been received. `count` hears how much is stored: a small file can unpack to a lot. */
export async function startImport({ db, actor, now, settings }: Context, fileName: string, bytes: Uint8Array, count: (stored: number) => Promise<void>, who: Who = { person: actor.id, network: actor.id }) {
  const sheet = await readSpreadsheet(bytes, undefined, who);
  await count(sheet.reduce((all, row) => row.reduce<number>((n, c) => n + text(c).length, all), 0));
  const headerRow = findHeaderRow(sheet);
  const [row] = await db.insert(imports).values({ fileName: cleanFileName(fileName), sheet, headerRow, uploadedBy: actor.id, createdAt: now }).returning({ id: imports.id });
  return {
    importId: row!.id, headerRow: headerRow + 1, columns: sheet[headerRow]!.map(text),
    mapping: guessMapping(sheet[headerRow]!), rowCount: sheet.length - headerRow - 1, defaultTaxBp: settings.defaultTaxBp,
  };
}

const field = z.enum(IMPORT_FIELDS);
const options = z.object({
  mapping: z.partialRecord(field, z.int().min(0).max(59)),
  fixes: z.record(z.string().regex(/^\d{1,5}$/), z.partialRecord(field, line(5000))).default({}),
  skip: z.array(z.int().min(1).max(100_000)).max(6000).default([]),
  customerChoices: z.record(z.string().max(5001), z.enum(["merge", "separate"])).default({}),
  taxBp: basisPoints,
  priceIncludesTax: z.boolean().default(false),
});

const importKey = (row: Pick<ImportRow, "identity" | "occurrence">) => sha256(`${row.identity}#${row.occurrence}`);

async function build(db: Db, importId: string, chosen: ImportOptions) {
  const [file] = await db.select().from(imports).where(eq(imports.id, importId));
  if (!file) throw notFound("Import");
  if (chosen.mapping.customer === undefined || chosen.mapping.title === undefined) {
    throw new AppError(422, "columns_missing", "Choose the columns for the customer and the job title.");
  }
  const known = await db.select({ id: customers.id, key: customers.key, name: customers.name }).from(customers).orderBy(customers.name);
  const preview = previewImport(file.sheet, file.headerRow, chosen, known);
  const keys = preview.rows.map(importKey);
  const existing = keys.length
    ? new Set((await db.select({ key: jobs.importKey }).from(jobs).where(inArray(jobs.importKey, keys))).map((r) => r.key))
    : new Set<string | null>();
  return { file, known, preview, fresh: preview.rows.filter((_, i) => !existing.has(keys[i]!)) };
}

export const preview = staff({
  summary: "Check an uploaded spreadsheet with the chosen columns and fixes. Changes nothing. `issues` marks each problem cell",
  roles: OFFICE, writes: false, heavy: true, errors: ["not_found", "columns_missing", "busy"],
  input: options.extend({ importId: uuid, onlyProblems: z.boolean().default(false), ...page.shape }),
  async run({ db }, { importId, onlyProblems, limit, offset, ...chosen }) {
    const { file, preview: p, fresh } = await build(db, importId, chosen);
    const marked = new Set(p.issues.map((i) => i.row));
    const blank = new Set(p.blank);
    const freshRows = new Set(fresh.map((r) => r.row));
    const parsed = new Map(p.rows.map((r) => [r.row, r]));
    const shown: number[] = [];
    for (let i = file.headerRow + 1; i < file.sheet.length; i++) {
      if (!blank.has(i + 1) && (!onlyProblems || marked.has(i + 1))) shown.push(i + 1);
    }
    const onPage = shown.slice(offset, offset + limit);
    const visible = new Set(onPage);
    return {
      columns: file.sheet[file.headerRow]!.map(text), total: shown.length,
      rows: onPage.map((row) => ({ row, cells: file.sheet[row - 1]!.map(text), parsed: parsed.get(row) ?? null, skipped: p.skipped.includes(row) })),
      issues: p.issues.filter((i) => visible.has(i.row)),
      questions: p.questions,
      counts: {
        ready: fresh.length, alreadyImported: p.rows.length - fresh.length, blocked: p.blocked.length, skipped: p.skipped.length,
        blank: p.blank.length, errors: p.issues.filter((i) => i.level === "error").length,
        warnings: p.issues.filter((i) => i.level === "warning").length, unansweredCustomers: p.questions.filter((q) => !q.choice).length,
        worthALook: new Set(p.issues.filter((i) => i.level === "warning" && freshRows.has(i.row)).map((i) => i.row)).size,
        namesNotCompared: p.namesNotCompared,
      },
      blockedRows: p.blocked.slice(0, 200),
    };
  },
});

export const commit = staff({
  summary: "Import the checked spreadsheet in one transaction: all rows or none. Rows imported before are left alone",
  roles: OFFICE, writes: true, heavy: true,
  errors: ["not_found", "columns_missing", "already_committed", "rows_blocked", "customers_unanswered", "demo_limit", "busy"],
  input: options.extend({ importId: uuid }),
  async run(context, { importId, ...chosen }) {
    const { db, now, config } = context;
    return db.transaction(async (tx) => {
      // One import at a time: a second upload of the same file must see the rows of the first.
      await tx.execute(sql`select pg_advisory_xact_lock(741853)`);
      const { file, known, preview: p, fresh } = await build(tx, importId, chosen);
      if (file.committedAt) throw new AppError(409, "already_committed", "This file has already been imported.");
      if (p.blocked.length) {
        throw new AppError(409, "rows_blocked", `${p.blocked.length} rows still have a problem. Fix the marked cells or skip the rows.`, { rows: p.blocked.slice(0, 200) });
      }
      const open = p.questions.filter((q) => !q.choice);
      if (open.length) {
        throw new AppError(409, "customers_unanswered", `${open.length} customer names look like another name. Choose merge or separate for each.`, { names: open.slice(0, 200).map((q) => q.name) });
      }
      if (config.demo && fresh.length > DEMO_IMPORT_ROWS) {
        throw new AppError(429, "demo_limit", `The demo imports up to ${DEMO_IMPORT_ROWS} jobs at a time.`);
      }
      const ids = new Map(known.map((k) => [k.key, k.id]));
      const added = new Map<string, typeof customers.$inferInsert & { id: string }>();
      for (const row of fresh) {
        if (ids.has(row.customerKey)) continue;
        const { customer: name, customerKey: key, contact, email, phone, address } = row;
        const seen = added.get(key) ?? { id: randomUUID(), name, key, contact, email, phone, address, createdAt: now };
        // Later rows fill in what the first one left empty.
        for (const [k, v] of Object.entries({ contact, email, phone, address })) if (!seen[k as "contact"]) seen[k as "contact"] = v;
        added.set(key, seen);
      }
      await insertMany(tx, customers, [...added.values()]);
      for (const c of added.values()) ids.set(c.key, c.id);
      if (fresh.length) await insertBundles(tx, await bundlesFor(tx, context, fresh, ids));
      await tx.update(imports).set({ committedAt: now }).where(eq(imports.id, importId));
      return { jobs: fresh.length, customers: added.size, alreadyImported: p.rows.length - fresh.length, skipped: p.skipped.length };
    });
  },
});

/** What the row was billed for before it came here: everything once installed, otherwise what was paid. */
const openingAmount = (row: ImportRow) =>
  row.stage === "installed" || row.stage === "closed" ? row.totalCents : Math.min(row.paidCents, row.totalCents);

async function bundlesFor(tx: Db, context: Context, rows: ImportRow[], customerIds: Map<string, string>): Promise<JobBundle[]> {
  const { now, today, actor, settings } = context;
  const firstJob = await takeNumbers(tx, "JOB", rows.length);
  const series = seriesFor("opening", today);
  const billed = rows.filter((r) => openingAmount(r) > 0).length;
  let sequence = billed ? await takeNumbers(tx, series, billed) : 0;

  return rows.map((row, i) => {
    const id = randomUUID();
    const number = firstJob + i;
    const customerId = customerIds.get(row.customerKey)!;
    const order = STAGES.indexOf(row.stage);
    const base = { jobId: id, createdAt: now };
    const bundle: JobBundle = {
      job: {
        id, number, customerId, title: row.title, details: row.ref ? `Reference in the spreadsheet: ${row.ref}` : "", address: row.address,
        stage: row.stage, outcome: row.stage === "closed" ? "won" : null, orderedOn: row.ordered ?? today, dueOn: row.due,
        agreedCents: row.totalCents, invoicedCents: openingAmount(row), paidCents: row.paidCents,
        searchText: searchTextFor(number, row.title, row.customer), importKey: importKey(row), createdAt: now, updatedAt: now,
      },
      quotes: [], invoices: [], payments: [], assigneeIds: [],
      notes: row.notes ? [{ ...base, authorId: actor.id, authorName: actor.name, body: row.notes, officeOnly: true }] : [],
      events: [{ jobId: id, actorName: actor.name, kind: "created", officeOnly: false, summary: "Imported from a spreadsheet", jobVersion: 1, at: now }],
    };
    if (row.netCents === null) return bundle;

    const items = [{ description: row.title, quantityMilli: 1000, unit: "job", unitPriceCents: row.netCents, taxBp: row.taxBp }];
    if (row.roundingCents) items.push({ description: "Rounding", quantityMilli: 1000, unit: "job", unitPriceCents: row.roundingCents, taxBp: 0 });
    const quoteId = randomUUID();
    const status = order === 0 ? "draft" : order === 1 ? "sent" : "approved";
    bundle.quotes.push({
      row: {
        id: quoteId, jobId: id, version: 1, status, depositBp: 0, validUntil: addDays(today, 30), totalCents: row.totalCents, createdAt: now,
        ...(status !== "draft" ? { sentAt: now } : {}), ...(status === "approved" ? { decidedAt: now, decidedBy: "Approved before the import" } : {}),
      },
      items,
    });
    const amountCents = openingAmount(row);
    if (amountCents > 0) {
      const rates = takeGross(quoteTotals({ lines: items, discountKind: "none", discountValue: 0, depositBp: 0 }).rates, amountCents);
      const netCents = rates.reduce((a, r) => a + r.netCents, 0);
      const issuedOn = row.ordered && row.ordered < today ? row.ordered : today;
      bundle.invoices.push({
        ...base, customerId, kind: "opening", series, sequence, number: documentNumber(series, sequence), quoteId, issuedOn,
        dueOn: row.due ?? addDays(issuedOn, settings.paymentDays), netCents, taxCents: amountCents - netCents, totalCents: amountCents, rates,
        lines: rates.map((r) => ({ description: `${row.title}, invoiced before the import`, quantityMilli: 1000, unit: "", unitPriceCents: r.netCents, taxBp: r.taxBp, netCents: r.netCents })),
        seller: { name: settings.companyName, address: settings.companyAddress, taxNumber: settings.taxNumber },
        buyer: { name: row.customer, address: row.address, contact: row.contact, email: row.email },
        jobTitle: row.title, issuedByName: actor.name,
      });
      sequence += 1;
    }
    if (row.paidCents > 0) {
      bundle.payments.push({
        ...base, kind: "payment", amountCents: row.paidCents, method: "other", reference: "Paid before the import",
        paidOn: row.ordered && row.ordered < today ? row.ordered : today, requestId: randomUUID(), recordedByName: actor.name,
      });
    }
    return bundle;
  });
}
