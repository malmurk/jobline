// All money is an integer number of cents. Quantities are thousandths, rates are basis points.
// BigInt is used for the intermediate products so nothing passes through a float.

export type Cents = number;

export const MAX_CENTS = 100_000_000_00;

export function divRound(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) throw new RangeError("denominator must be positive");
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  const rounded = (2n * n + denominator) / (2n * denominator);
  return Number(negative ? -rounded : rounded);
}

/** Half up, away from zero. */
export function lineNet(quantityMilli: number, unitPriceCents: Cents): Cents {
  return divRound(BigInt(quantityMilli) * BigInt(unitPriceCents), 1000n);
}

export function applyRate(cents: Cents, basisPoints: number): Cents {
  return divRound(BigInt(cents) * BigInt(basisPoints), 10_000n);
}

/** Tax contained in a gross amount. */
export function taxInside(grossCents: Cents, basisPoints: number): Cents {
  return divRound(BigInt(grossCents) * BigInt(basisPoints), BigInt(10_000 + basisPoints));
}

/**
 * Split a total over weights so the parts always add up to the total.
 * Largest remainder; ties go to the earlier part.
 */
export function allocate(total: Cents, weights: readonly number[]): Cents[] {
  if (weights.some((w) => w < 0)) throw new RangeError("weights must not be negative");
  const sum = weights.reduce((a, b) => a + BigInt(b), 0n);
  if (sum === 0n) {
    if (total !== 0) throw new RangeError("cannot split an amount over zero weights");
    return weights.map(() => 0);
  }
  const sign = total < 0 ? -1 : 1;
  const absolute = BigInt(Math.abs(total));
  const parts = weights.map((w) => (absolute * BigInt(w)) / sum);
  const remainders = weights.map((w, i) => ({ i, r: (absolute * BigInt(w)) % sum }));
  let left = Number(absolute - parts.reduce((a, b) => a + b, 0n));
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of remainders) {
    if (left === 0) break;
    parts[i]! += 1n;
    left -= 1;
  }
  return parts.map((p) => (p === 0n ? 0 : Number(p) * sign));
}

export const sum = (values: Iterable<number>): number => {
  let total = 0;
  for (const v of values) total += v;
  return total;
};

export function formatMoney(cents: Cents, currency = "EUR"): string {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(cents / 100);
}

export function formatQuantity(milli: number): string {
  const whole = Math.trunc(milli / 1000);
  const rest = String(Math.abs(milli % 1000)).padStart(3, "0").replace(/0+$/, "");
  return rest ? `${whole}.${rest}` : String(whole);
}

export const formatRate = (basisPoints: number): string => `${basisPoints / 100}%`;
