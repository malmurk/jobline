import { allocate, applyRate, lineNet, sum, taxInside, type Cents } from "./money";

export interface QuoteLine {
  description: string;
  quantityMilli: number;
  unit: string;
  unitPriceCents: Cents;
  taxBp: number;
}

export type DiscountKind = "none" | "percent" | "amount";

export interface QuoteInput {
  lines: readonly QuoteLine[];
  discountKind: DiscountKind;
  /** Basis points for "percent", cents for "amount". */
  discountValue: number;
  depositBp: number;
}

export interface RateAmount {
  taxBp: number;
  netCents: Cents;
  taxCents: Cents;
}

export interface LineTotals {
  netCents: Cents;
  discountCents: Cents;
  taxableCents: Cents;
  taxCents: Cents;
}

export interface QuoteTotals {
  lines: LineTotals[];
  subtotalCents: Cents;
  discountCents: Cents;
  netCents: Cents;
  taxCents: Cents;
  totalCents: Cents;
  depositCents: Cents;
  rates: RateAmount[];
}

/**
 * Rounding rule: tax is worked out once per tax rate on the discounted total, then shared
 * back to the lines. Rounding each line on its own can be several cents off on a long quote.
 */
export function quoteTotals(input: QuoteInput): QuoteTotals {
  const nets = input.lines.map((l) => lineNet(l.quantityMilli, l.unitPriceCents));
  const subtotalCents = sum(nets);
  const wanted =
    input.discountKind === "percent"
      ? applyRate(subtotalCents, input.discountValue)
      : input.discountKind === "amount"
        ? input.discountValue
        : 0;
  const discountCents = Math.min(Math.max(wanted, 0), subtotalCents);
  const discounts = allocate(discountCents, nets);
  const taxable = nets.map((n, i) => n - discounts[i]!);

  const lineTax = new Array<Cents>(nets.length).fill(0);
  const rates: RateAmount[] = [];
  for (const taxBp of [...new Set(input.lines.map((l) => l.taxBp))].sort((a, b) => b - a)) {
    const members = input.lines.flatMap((l, i) => (l.taxBp === taxBp ? [i] : []));
    const netCents = sum(members.map((i) => taxable[i]!));
    const taxCents = applyRate(netCents, taxBp);
    allocate(taxCents, members.map((i) => taxable[i]!)).forEach((t, k) => {
      lineTax[members[k]!] = t;
    });
    rates.push({ taxBp, netCents, taxCents });
  }

  const netCents = subtotalCents - discountCents;
  const taxCents = sum(rates.map((r) => r.taxCents));
  const totalCents = netCents + taxCents;
  return {
    lines: nets.map((net, i) => ({
      netCents: net,
      discountCents: discounts[i]!,
      taxableCents: taxable[i]!,
      taxCents: lineTax[i]!,
    })),
    subtotalCents,
    discountCents,
    netCents,
    taxCents,
    totalCents,
    depositCents: applyRate(totalCents, input.depositBp),
    rates,
  };
}

export const ratesGross = (rates: readonly RateAmount[]): Cents =>
  sum(rates.map((r) => r.netCents + r.taxCents));

/** Cut a gross amount out of a set of rate amounts, keeping the tax split of the whole. */
export function takeGross(rates: readonly RateAmount[], grossCents: Cents): RateAmount[] {
  const whole = ratesGross(rates);
  if (grossCents === whole) return rates.map((r) => ({ ...r }));
  const parts = allocate(
    grossCents,
    rates.map((r) => Math.max(0, r.netCents + r.taxCents)),
  );
  return rates.map((r, i) => {
    const gross = parts[i]!;
    const taxCents = taxInside(gross, r.taxBp);
    return { taxBp: r.taxBp, netCents: gross - taxCents, taxCents };
  });
}

/** What is left of `whole` after everything in `taken`, rate by rate, to the cent. */
export function subtractRates(
  whole: readonly RateAmount[],
  taken: readonly RateAmount[],
): RateAmount[] {
  const left = new Map<number, RateAmount>();
  const add = (r: RateAmount, sign: 1 | -1) => {
    const row = left.get(r.taxBp) ?? { taxBp: r.taxBp, netCents: 0, taxCents: 0 };
    row.netCents += sign * r.netCents;
    row.taxCents += sign * r.taxCents;
    left.set(r.taxBp, row);
  };
  whole.forEach((r) => add(r, 1));
  taken.forEach((r) => add(r, -1));
  return [...left.values()]
    .filter((r) => r.netCents !== 0 || r.taxCents !== 0)
    .sort((a, b) => b.taxBp - a.taxBp);
}
