import { describe, expect, it } from "vitest";
import { guessDateOrder, parseDate, parseMoney, parseStage } from "@/domain/import/cells";
import { customerKey, NameIndex } from "@/domain/import/customers";
import { findHeaderRow, guessMapping, netFromGross, previewImport, type ImportOptions } from "@/domain/import/preview";
import { applyRate } from "@/domain/money";

const dmy = { order: "dmy", certain: true } as const;

describe("reading cells", () => {
  it.each([
    ["1.200,50", 120050], ["1,200.50", 120050], ["€ 1 200,50", 120050], ["1200", 120000], [1200.5, 120050],
    ["12.345.678", 1234567800], ["1'200.50", 120050], ["0,5", 50], ["1.200", 120000], [1.005, 101],
  ])("reads %s as an amount", (cell, cents) => expect(parseMoney(cell).value).toBe(cents));

  it.each(["TBC", "1.20.50", "-50", "$ 100", "1,2,3", "12 34"])("refuses %s", (cell) => {
    expect(parseMoney(cell)).toMatchObject({ value: null, error: expect.any(String) });
  });

  it("warns when a separator is unclear", () => expect(parseMoney("1.200").warning).toBeTruthy());

  it.each([
    ["03/04/2026", "2026-04-03"], ["3.4.26", "2026-04-03"], ["2026-04-03", "2026-04-03"], ["3 Apr 2026", "2026-04-03"],
    ["April 3, 2026", "2026-04-03"], [46115, "2026-04-03"], ["04/23/2026", "2026-04-23"],
  ])("reads %s as a date", (cell, iso) => expect(parseDate(cell, dmy).value).toBe(iso));

  it("refuses dates that do not exist and learns the order from the column", () => {
    expect(parseDate("31/02/2026", dmy).error).toBeTruthy();
    expect(parseDate("next week", dmy).error).toBeTruthy();
    const order = guessDateOrder(["04/23/2026", "03/04/2026"]);
    expect(parseDate("03/04/2026", order)).toEqual({ value: "2026-03-04" });
    expect(parseDate("03/04/2026", guessDateOrder(["03/04/2026"])).warning).toBeTruthy();
  });

  it("reads merged status words and says so", () => {
    expect(parseStage("Ready")).toEqual({ value: "ready" });
    expect(parseStage("InProduction/deposit paid")).toMatchObject({ value: "in_production", warning: expect.any(String) });
    expect(parseStage("approvedpaid")).toMatchObject({ value: "approved", warning: expect.any(String) });
    expect(parseStage("not approved").error).toBeTruthy();
    expect(parseStage("incomplete").error).toBeTruthy();
    expect(parseStage("banana").error).toBeTruthy();
  });
});

describe("customers", () => {
  it("joins spellings and spots typos, but not numbered units", () => {
    expect(customerKey("Müller & Sons Ltd.")).toBe(customerKey("muller and sons"));
    const alike = (a: string, b: string) => {
      const names = new NameIndex();
      names.add({ key: a, name: a, id: null });
      return names.similar(b) !== undefined;
    };
    expect(alike("hollow bakery", "holow bakery")).toBe(true);
    expect(alike("hollow bakery", "hollow bkaery")).toBe(true);
    expect(alike("hollow bakery", "hollow brewery")).toBe(false);
    expect(alike("acme", "acne")).toBe(false); // too short to tell
    expect(alike("harbour unit 4", "harbour unit 5")).toBe(false);
  });
});

describe("preview", () => {
  const sheet = [
    ["Job list 2026"], [],
    ["Client", "Description", "Status", "Order date", "Due", "Price (net)", "Paid"],
    ["Hollow Bakery Ltd", "Shop front", "Approved", "03/02/2026", "20/03/2026", "1.200,50", "600"],
    [null, null, null],
    ["Holow Bakery", "Menu board", "Ready", "05/02/2026", "tbc", "300", ""],
    ["Hollow Bakery Ltd", "Shop front", "Approved", "03/02/2026", "20/03/2026", "1.200,50", "600"],
  ];
  const header = findHeaderRow(sheet);
  const options: ImportOptions = {
    mapping: guessMapping(sheet[header]!), fixes: {}, skip: [], customerChoices: {}, taxBp: 2000, priceIncludesTax: false,
  };

  it("finds the header, guesses columns and marks problem cells", () => {
    expect(header).toBe(2);
    expect(options.mapping).toEqual({ customer: 0, title: 1, stage: 2, ordered: 3, due: 4, price: 5, paid: 6 });
    const p = previewImport(sheet, header, options, []);
    expect(p.blank).toEqual([5]);
    expect(p.blocked).toEqual([6]);
    expect(p.issues.find((i) => i.row === 6)).toMatchObject({ field: "due", level: "error" });
    expect(p.questions).toMatchObject([{ name: "Holow Bakery", similarTo: "Hollow Bakery Ltd", rows: [6], choice: null }]);
    expect(p.rows.map((r) => [r.row, r.occurrence, r.totalCents, r.paidCents])).toEqual([[4, 1, 144060, 60000], [7, 2, 144060, 60000]]);
  });

  it("accepts a fix in place and keeps the row's identity", () => {
    const before = previewImport(sheet, header, { ...options, skip: [6] }, []);
    const p = previewImport(sheet, header, { ...options, fixes: { "6": { due: "2026-04-01" } }, customerChoices: { "Holow Bakery": "merge" } }, []);
    expect(before.skipped).toEqual([6]);
    expect(p.blocked).toEqual([]);
    expect(p.rows[1]).toMatchObject({ due: "2026-04-01", customer: "Hollow Bakery Ltd", identity: "|holow bakery|menu board|05/02/2026" });
  });

  it("reaches every gross price to the cent", () => {
    for (let gross = 1; gross < 5000; gross++) {
      const { netCents, roundingCents } = netFromGross(gross, 2000);
      expect(netCents + applyRate(netCents, 2000) + roundingCents).toBe(gross);
      expect(roundingCents === 0 || roundingCents === 1).toBe(true);
    }
  });
});
