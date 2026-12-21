import { asc, desc, eq } from "drizzle-orm";
import { quoteTotals, type QuoteTotals } from "@/domain/quote";
import type { Db } from "../db/client";
import { quoteItems, quotes } from "../db/schema";
import { notFound } from "../errors";

export type QuoteRow = typeof quotes.$inferSelect;
export type QuoteItem = Pick<
  typeof quoteItems.$inferSelect,
  "description" | "quantityMilli" | "unit" | "unitPriceCents" | "taxBp"
>;
export interface FullQuote extends QuoteRow {
  items: QuoteItem[];
  totals: QuoteTotals;
}

const itemFields = {
  description: quoteItems.description,
  quantityMilli: quoteItems.quantityMilli,
  unit: quoteItems.unit,
  unitPriceCents: quoteItems.unitPriceCents,
  taxBp: quoteItems.taxBp,
};

async function withItems(db: Db, quote: QuoteRow): Promise<FullQuote> {
  const items = await db.select(itemFields).from(quoteItems)
    .where(eq(quoteItems.quoteId, quote.id)).orderBy(asc(quoteItems.position));
  return { ...quote, items, totals: quoteTotals({ ...quote, lines: items }) };
}

export async function getQuote(db: Db, quoteId: string): Promise<FullQuote> {
  const [quote] = await db.select().from(quotes).where(eq(quotes.id, quoteId));
  if (!quote) throw notFound("Quote");
  return withItems(db, quote);
}

/** Newest first. */
export async function quotesOf(db: Db, jobId: string): Promise<FullQuote[]> {
  const rows = await db.select().from(quotes).where(eq(quotes.jobId, jobId)).orderBy(desc(quotes.version));
  return Promise.all(rows.map((q) => withItems(db, q)));
}
