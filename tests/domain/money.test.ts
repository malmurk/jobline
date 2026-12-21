import { describe, expect, it } from "vitest";
import { allocate, applyRate, divRound, lineNet, sum } from "@/domain/money";
import { quoteTotals, ratesGross, subtractRates, takeGross, type QuoteLine } from "@/domain/quote";

const line = (unitPriceCents: number, quantityMilli = 1000, taxBp = 2000): QuoteLine => ({
  description: "x", unit: "pc", quantityMilli, unitPriceCents, taxBp,
});

/** Small repeatable random generator, so a failing case can be rerun. */
function random(seed: number) {
  let s = seed;
  return (max: number) => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return (s >>> 8) % max;
  };
}

describe("money", () => {
  it("rounds half away from zero on integers", () => {
    expect(divRound(5n, 2n)).toBe(3);
    expect(divRound(-5n, 2n)).toBe(-3);
    expect(lineNet(333, 100)).toBe(33);
    expect(lineNet(1005, 100)).toBe(101);
    expect(applyRate(1, 5000)).toBe(1);
  });

  it("splits an amount without losing a cent", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(allocate(0, [0, 0])).toEqual([0, 0]);
    expect(() => allocate(1, [0])).toThrow();
  });
});

describe("quote totals", () => {
  it("rounds tax on the total, not line by line", () => {
    // Each line has 0.066 tax. Rounded per line: 3 x 0.07 = 0.21. On the total: 0.198 = 0.20.
    const t = quoteTotals({ lines: [line(33), line(33), line(33)], discountKind: "none", discountValue: 0, depositBp: 0 });
    expect(t.netCents).toBe(99);
    expect(t.taxCents).toBe(20);
    expect(sum(t.lines.map((l) => l.taxCents))).toBe(20);
  });

  it("keeps separate tax rates apart and shares the discount over them", () => {
    const t = quoteTotals({ lines: [line(10_00), line(10_00, 1000, 900)], discountKind: "amount", discountValue: 5_01, depositBp: 0 });
    expect(t.rates).toEqual([
      { taxBp: 2000, netCents: 749, taxCents: 150 },
      { taxBp: 900, netCents: 750, taxCents: 68 },
    ]);
    expect(t.totalCents).toBe(1999 - 500 + 218);
  });

  it("never discounts below zero", () => {
    const t = quoteTotals({ lines: [line(100)], discountKind: "amount", discountValue: 999, depositBp: 5000 });
    expect(t.totalCents).toBe(0);
  });

  it("adds up on 2,000 random quotes: lines, tax, deposit and final", () => {
    const rnd = random(7);
    for (let n = 0; n < 2000; n++) {
      const lines = Array.from({ length: 1 + rnd(12) }, () => line(rnd(500_00), 1 + rnd(9000), [0, 900, 1350, 2000][rnd(4)]!));
      const t = quoteTotals({
        lines, depositBp: rnd(10_001),
        discountKind: (["none", "percent", "amount"] as const)[rnd(3)]!, discountValue: rnd(3000),
      });
      expect(sum(t.lines.map((l) => l.taxableCents + l.taxCents))).toBe(t.totalCents);
      expect(ratesGross(t.rates)).toBe(t.totalCents);
      const deposit = takeGross(t.rates, t.depositCents);
      const final = subtractRates(t.rates, deposit);
      expect(ratesGross(deposit)).toBe(t.depositCents);
      expect(ratesGross(deposit) + ratesGross(final)).toBe(t.totalCents);
      expect(sum([...deposit, ...final].map((r) => r.taxCents))).toBe(t.taxCents);
    }
  });
});
