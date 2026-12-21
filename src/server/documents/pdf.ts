import path from "node:path";
import { eq } from "drizzle-orm";
import PDFDocument from "pdfkit";
import { formatMoney, formatQuantity, formatRate } from "@/domain/money";
import { seesMoney } from "@/domain/roles";
import { STAGE_LABELS } from "@/domain/stages";
import { get as getJob } from "../actions/jobs";
import { publicView } from "../actions/quotes";
import type { Context, PublicContext } from "../actions/define";
import { customers, invoices, jobs } from "../db/schema";
import { AppError, notFound } from "../errors";
import { getQuote } from "../jobs/quote-data";
import { findJob } from "../jobs/store";
import { readApprovalToken } from "../tokens";

const fonts = path.join(process.cwd(), "assets", "fonts");
const LEFT = 48;
const RIGHT = 547;
const BOTTOM = 770;

interface PdfColumn {
  label: string;
  x: number;
  width: number;
  right?: boolean;
}

/** A thin layer over pdfkit: headings, tables that continue on the next page, totals. */
class Sheet {
  readonly doc = new PDFDocument({ size: "A4", margin: LEFT, bufferPages: true });
  private readonly finished: Promise<Buffer>;

  constructor(title: string, private readonly footer: string) {
    const chunks: Buffer[] = [];
    this.finished = new Promise((resolve, reject) => {
      this.doc.on("data", (c: Buffer) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
    });
    this.doc.info.Title = title;
    this.doc.registerFont("regular", path.join(fonts, "Overpass-Regular.ttf"));
    this.doc.registerFont("bold", path.join(fonts, "Overpass-Bold.ttf"));
    this.doc.font("regular").fontSize(10);
  }
  room(height: number) {
    if (this.doc.y + height > BOTTOM) this.doc.addPage();
  }
  heading(company: { name: string; address: string }, title: string, facts: [string, string][]) {
    const { doc } = this;
    doc.font("bold").fontSize(20).text(title, LEFT, LEFT, { width: 290 });
    doc.fontSize(11).text(company.name, 340, LEFT, { width: RIGHT - 340, align: "right" });
    doc.font("regular").fontSize(9).text(company.address, { width: RIGHT - 340, align: "right" });
    doc.y = Math.max(doc.y, 100);
    for (const [name, value] of facts) {
      const y = doc.y;
      doc.font("bold").fontSize(9).text(name, LEFT, y, { width: 90 });
      doc.font("regular").text(value || "-", LEFT + 95, y, { width: 330 });
      doc.y = Math.max(doc.y, y + 14);
    }
    doc.moveDown(1);
  }
  table(columns: PdfColumn[], rows: string[][]) {
    const { doc } = this;
    const cells = (values: string[], font: string) => {
      doc.font(font).fontSize(9);
      const height = Math.max(...values.map((v, i) => doc.heightOfString(v, { width: columns[i]!.width })));
      this.room(height + 10);
      const y = doc.y;
      values.forEach((v, i) => doc.text(v, columns[i]!.x, y, { width: columns[i]!.width, align: columns[i]!.right ? "right" : "left" }));
      doc.y = y + height + 5;
      doc.moveTo(LEFT, doc.y).lineTo(RIGHT, doc.y).lineWidth(font === "bold" ? 1 : 0.4).stroke();
      doc.y += 5;
    };
    cells(columns.map((c) => c.label), "bold");
    rows.forEach((r) => cells(r, "regular"));
  }
  totals(rows: [string, string, boolean?][]) {
    this.room(rows.length * 16 + 10);
    for (const [name, value, strong] of rows) {
      const y = this.doc.y;
      this.doc.font(strong ? "bold" : "regular").fontSize(strong ? 11 : 9);
      this.doc.text(name, 300, y, { width: 140, align: "right" }).text(value, 445, y, { width: RIGHT - 445, align: "right" });
      this.doc.y = y + 16;
    }
  }
  paragraph(body: string) {
    if (!body) return;
    this.doc.moveDown(0.8);
    this.room(30);
    this.doc.font("regular").fontSize(9).text(body, LEFT, this.doc.y, { width: RIGHT - LEFT });
  }
  async finish(): Promise<Buffer> {
    const { doc } = this;
    const { start, count } = doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      doc.switchToPage(start + i);
      doc.page.margins.bottom = 0;
      doc.font("regular").fontSize(8).text(`${this.footer}Page ${i + 1} of ${count}`, LEFT, 805, { width: RIGHT - LEFT, align: "center", lineBreak: false });
    }
    doc.end();
    return this.finished;
  }
}

const footer = (context: PublicContext) => (context.config.demo ? "Demo with made-up data   " : "");
const priced: PdfColumn[] = [
  { label: "Description", x: LEFT, width: 215 }, { label: "Qty", x: 268, width: 50, right: true }, { label: "Unit", x: 324, width: 34 },
  { label: "Price", x: 360, width: 62, right: true }, { label: "Tax", x: 426, width: 38, right: true }, { label: "Net", x: 468, width: 79, right: true },
];

export interface PdfFile {
  name: string;
  bytes: Buffer;
}

async function quoteFile(context: PublicContext, quoteId: string): Promise<PdfFile> {
  const { db, settings } = context;
  const quote = await getQuote(db, quoteId);
  const [job] = await db.select({ number: jobs.number, title: jobs.title, customer: customers.name, address: customers.address })
    .from(jobs).innerJoin(customers, eq(customers.id, jobs.customerId)).where(eq(jobs.id, quote.jobId));
  const money = (cents: number) => formatMoney(cents, settings.currency);
  const label = `Quote ${job!.number}, version ${quote.version}`;
  const sheet = new Sheet(label, footer(context));
  sheet.heading({ name: settings.companyName, address: settings.companyAddress }, label, [
    ["For", job!.customer], ["Address", job!.address], ["Job", job!.title], ["Valid until", quote.validUntil],
  ]);
  sheet.table(priced, quote.items.map((l, i) => [
    l.description, formatQuantity(l.quantityMilli), l.unit, money(l.unitPriceCents), formatRate(l.taxBp), money(quote.totals.lines[i]!.netCents),
  ]));
  const { totals } = quote;
  sheet.totals([
    ["Subtotal", money(totals.subtotalCents)],
    ...(totals.discountCents ? [["Discount", money(-totals.discountCents)] as [string, string]] : []),
    ...totals.rates.map((r): [string, string] => [`Tax ${formatRate(r.taxBp)} on ${money(r.netCents)}`, money(r.taxCents)]),
    ["Total", money(totals.totalCents), true],
    ...(totals.depositCents ? [[`Deposit ${formatRate(quote.depositBp)}`, money(totals.depositCents)] as [string, string]] : []),
  ]);
  sheet.paragraph(quote.message);
  return { name: `quote-${job!.number}-v${quote.version}.pdf`, bytes: await sheet.finish() };
}

const officeOnly = (context: Context) => {
  if (!seesMoney(context.actor.role)) throw new AppError(403, "not_allowed", "You do not have access to this.");
};

export async function quotePdf(context: Context, quoteId: string): Promise<PdfFile> {
  officeOnly(context);
  await findJob(context.db, context.actor, (await getQuote(context.db, quoteId)).jobId);
  return quoteFile(context, quoteId);
}

export async function publicQuotePdf(context: PublicContext, token: string): Promise<PdfFile> {
  await publicView.run(context, { token }); // the same rules as the page
  return quoteFile(context, readApprovalToken(context.config.secret, token, context.now));
}

export async function invoicePdf(context: Context, invoiceId: string): Promise<PdfFile> {
  officeOnly(context);
  const [invoice] = await context.db.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (!invoice) throw notFound("Invoice");
  await findJob(context.db, context.actor, invoice.jobId);
  const money = (cents: number) => formatMoney(cents, context.settings.currency);
  const isCredit = invoice.kind === "credit_note";
  const label = `${isCredit ? "Credit note" : "Invoice"} ${invoice.number}`;
  const sheet = new Sheet(label, footer(context));
  sheet.heading(invoice.seller, label, [
    ["To", invoice.buyer.name], ["Address", invoice.buyer.address], ["Job", invoice.jobTitle], ["Issued", invoice.issuedOn],
    ...(isCredit ? [["Reason", invoice.reason] as [string, string]] : [["Pay by", invoice.dueOn] as [string, string]]),
    ...(invoice.seller.taxNumber ? [["Our tax number", invoice.seller.taxNumber] as [string, string]] : []),
  ]);
  sheet.table(priced, invoice.lines.map((l) => [
    l.description, l.unit ? formatQuantity(l.quantityMilli) : "", l.unit, l.unit ? money(l.unitPriceCents) : "", l.taxBp ? formatRate(l.taxBp) : "", money(l.netCents),
  ]));
  sheet.totals([
    ["Net", money(invoice.netCents)],
    ...invoice.rates.map((r): [string, string] => [`Tax ${formatRate(r.taxBp)} on ${money(r.netCents)}`, money(r.taxCents)]),
    [isCredit ? "Credited" : "To pay", money(invoice.totalCents), true],
  ]);
  return { name: `${invoice.number}.pdf`, bytes: await sheet.finish() };
}

/** The sheet for the workshop. No price and no office note, whoever prints it. */
export async function jobSheetPdf(context: Context, jobId: string): Promise<PdfFile> {
  const view = await getJob.run(context, { jobId });
  const { job, customer, items } = view;
  const sheet = new Sheet(`Job ${job.number}`, footer(context));
  sheet.heading({ name: context.settings.companyName, address: context.settings.companyAddress }, `Job ${job.number}`, [
    ["Customer", customer.name], ["Contact", [customer.contact, customer.phone].filter(Boolean).join(", ")], ["Site", job.address || customer.address],
    ["Work", job.title], ["Stage", STAGE_LABELS[job.stage]], ["Due", job.dueOn ?? ""], ["Assigned to", job.assignees.map((a) => a.name).join(", ")],
  ]);
  sheet.table(
    [{ label: "Item", x: LEFT, width: 360 }, { label: "Qty", x: 415, width: 60, right: true }, { label: "Unit", x: 485, width: 60 }],
    items.map((i) => [i.description, formatQuantity(i.quantityMilli), i.unit]),
  );
  sheet.paragraph(job.details);
  for (const note of view.notes.filter((n) => !n.officeOnly).slice(0, 20)) sheet.paragraph(`${note.authorName}: ${note.body}`);
  return { name: `job-${job.number}.pdf`, bytes: await sheet.finish() };
}
