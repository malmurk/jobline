import { sum, type Cents } from "./money";
import { daysBetween, type IsoDate } from "./dates";

export interface JobMoney {
  /** Approved quote minus price reductions. Before approval: the latest quote. */
  agreedCents: Cents;
  /** Invoices minus credit notes. */
  invoicedCents: Cents;
  /** Payments minus refunds. */
  paidCents: Cents;
}

export interface Balance {
  owedCents: Cents;
  /** Money the customer is ahead by: paid but not covered by an invoice. */
  aheadCents: Cents;
  toInvoiceCents: Cents;
}

/** Holds for every job: invoiced - paid = owed - ahead, and only one of the two is not zero. */
export function balance(m: JobMoney): Balance {
  const open = m.invoicedCents - m.paidCents;
  return {
    owedCents: Math.max(0, open),
    aheadCents: Math.max(0, -open),
    toInvoiceCents: Math.max(0, m.agreedCents - m.invoicedCents),
  };
}

export interface OpenInvoice {
  id: string;
  dueDate: IsoDate;
  /** Invoice total minus its credit notes. */
  amountCents: Cents;
}

/** Payments settle the oldest due invoice first. */
export function openAmounts(invoices: readonly OpenInvoice[], paidCents: Cents): Map<string, Cents> {
  let left = Math.max(0, paidCents);
  const open = new Map<string, Cents>();
  const ordered = [...invoices].sort((a, b) =>
    a.dueDate === b.dueDate ? (a.id < b.id ? -1 : 1) : a.dueDate < b.dueDate ? -1 : 1,
  );
  for (const invoice of ordered) {
    const used = Math.min(left, invoice.amountCents);
    left -= used;
    open.set(invoice.id, invoice.amountCents - used);
  }
  return open;
}

export const AGE_BUCKETS = ["not_due", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];

export function ageBucket(dueDate: IsoDate, today: IsoDate): AgeBucket {
  const late = daysBetween(dueDate, today);
  if (late <= 0) return "not_due";
  if (late <= 30) return "d1_30";
  if (late <= 60) return "d31_60";
  if (late <= 90) return "d61_90";
  return "d90_plus";
}

export const emptyAges = (): Record<AgeBucket, Cents> => ({
  not_due: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90_plus: 0,
});

export const overdue = (ages: Record<AgeBucket, Cents>): Cents =>
  sum(AGE_BUCKETS.filter((b) => b !== "not_due").map((b) => ages[b]));
