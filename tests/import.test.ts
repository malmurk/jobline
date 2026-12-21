// The messy spreadsheet from upload to jobs, over HTTP and against a real database.
import { readFileSync } from "node:fs";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { ActionResult } from "@/server/actions";
import { DEMO_IMPORT_ROWS } from "@/server/actions/imports";
import { counters, customers, invoices, jobs, notes } from "@/server/db/schema";
import { readSpreadsheet } from "@/server/documents/sheets";
import { answer, App, codeOf, pgliteApp } from "./helpers/app";
import { book, HEAD, inline, rowAt } from "./helpers/xlsx";

let app: App;
let office: string;
const opened: App[] = [];
beforeEach(async () => {
  app = await pgliteApp();
  opened.push(app);
  office = await app.cookie("office");
});
afterAll(async () => { for (const a of opened) await a.close(); });

const sample = (type: "csv" | "xlsx") => new Uint8Array(readFileSync(`samples/workshop-jobs.${type}`));
const answers = JSON.parse(readFileSync("samples/workshop-jobs.answers.json", "utf8")) as object;

interface Upload { importId: string; mapping: Record<string, number>; rowCount: number; columns: string[]; headerRow: number }
async function upload(bytes: Uint8Array | string, name = "jobs.csv"): Promise<Upload> {
  const response = await app.upload("/api/imports", office, name, bytes);
  expect(response.status).toBe(200);
  return (await response.json()) as Upload;
}
const commit = async (up: Upload, extra: object = {}) => {
  const response = await app.action("imports.commit", { importId: up.importId, mapping: up.mapping, taxBp: 2000, ...extra }, office);
  const body = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(body));
  return body as ActionResult<"imports.commit">;
};
const rowsIn = async () => ({
  jobs: (await app.db.select({ n: count() }).from(jobs))[0]!.n, customers: (await app.db.select({ n: count() }).from(customers))[0]!.n,
  invoices: (await app.db.select({ n: count() }).from(invoices))[0]!.n, notes: (await app.db.select({ n: count() }).from(notes))[0]!.n,
});

/** Rows like an exported order book: 625 customers, every stage, half of them with money paid. */
function bigFile(rows: number): string {
  const stages = ["Enquiry", "Quoted", "Approved", "In production", "Ready", "Installed", "Closed"];
  const lines = ["Job no;Customer;Title;Status;Date in;Due;Price;Paid;Notes"];
  for (let i = 0; i < rows; i++) {
    const stage = i % stages.length;
    const day = String((i % 27) + 1).padStart(2, "0");
    lines.push(`J-${i};Client ${i % 625} Works;Sign ${i};${stages[stage]};${day}/02/2026;${day}/04/2026;${100 + (i % 900)},50;${stage === 6 ? "paid" : stage > 2 ? "50" : ""};Row ${i}`);
  }
  return lines.join("\r\n");
}

describe("the messy sample", () => {
  it.each(["csv", "xlsx"] as const)("is read from %s, marked cell by cell, fixed and imported", async (type) => {
    const up = await upload(sample(type), `workshop.${type}`);
    expect(up).toMatchObject({ headerRow: 2, rowCount: 17, mapping: { ref: 0, customer: 1, contact: 2, email: 3, phone: 4, title: 5, stage: 6, ordered: 7, due: 8, price: 9, paid: 10, notes: 11 } });
    const base = { importId: up.importId, mapping: up.mapping, taxBp: 2000 };
    const raw = await app.do("office", "imports.preview", { ...base, limit: 100 });
    const errors = raw.issues.filter((i) => i.level === "error").map((i) => `${i.row} ${i.field}`);
    expect(errors).toEqual(["9 due", "10 email", "11 price", "14 stage", "15 customer"]);
    expect(raw.counts).toMatchObject({ blocked: 5, blank: 2, skipped: 0, unansweredCustomers: 2 });
    expect(raw.questions.map((q) => [q.name, q.similarTo])).toEqual([["Tamsey Bakry", "Tamsey Bakery Ltd"], ["Orrinford Dentl", "Orrinford Dental"]]);
    expect(await answer(app.action("imports.commit", base, office))).toBe("409 rows_blocked");
    expect(await answer(app.action("imports.commit", { ...base, ...answers, customerChoices: {} }, office))).toBe("409 customers_unanswered");
    expect(await rowsIn()).toMatchObject({ jobs: 0, customers: 0 });

    const problems = await app.do("office", "imports.preview", { ...base, onlyProblems: true, limit: 100 });
    expect(problems.total).toBeLessThan(raw.total);

    const done = await commit(up, answers);
    expect(done).toEqual({ jobs: 13, customers: 9, alreadyImported: 0, skipped: 2 });
    const list = await app.do("office", "jobs.list", { search: "tamsey", limit: 100 });
    expect(list.jobs.map((j) => [j.title, j.customerName, j.dueOn, j.money!.agreedCents]).sort()).toEqual([
      ["Menu boards", "Tamsey Bakery Ltd", "2026-02-28", 288_00], ["Shop front fascia", "Tamsey Bakery Ltd", "2026-03-20", 1440_60],
      ["Window graphics", "Tamsey Bakery Ltd", "2026-03-13", 1380_00],
    ]);
    await app.checkBooks();
    expect(await answer(app.action("imports.commit", { ...base, ...answers }, office))).toBe("409 already_committed");
  });

  it("creates nothing the second time, also when cells were fixed the first time", async () => {
    await commit(await upload(sample("csv")), answers);
    const before = await rowsIn();
    // The same file again, once as it was and once saved as XLSX.
    expect(await commit(await upload(sample("csv")), answers)).toMatchObject({ jobs: 0, customers: 0, alreadyImported: 13 });
    expect(await commit(await upload(sample("xlsx"), "again.xlsx"), answers)).toMatchObject({ jobs: 0, customers: 0, alreadyImported: 13 });
    expect(await rowsIn()).toEqual(before);
  });
});

describe("5,000 rows", () => {
  it("are checked and imported in one go, and a second time create nothing", async () => {
    const file = bigFile(5_000);
    const start = performance.now();
    const up = await upload(file);
    const uploaded = performance.now();
    const preview = await app.do("office", "imports.preview", { importId: up.importId, mapping: up.mapping, taxBp: 2000 });
    const checked = performance.now();
    expect(preview.counts).toMatchObject({ ready: 5_000, blocked: 0, unansweredCustomers: 0 });
    expect(await commit(up)).toEqual({ jobs: 5_000, customers: 625, alreadyImported: 0, skipped: 0 });
    const done = performance.now();
    console.log(`5,000 rows: upload ${Math.round(uploaded - start)} ms, preview ${Math.round(checked - uploaded)} ms, import ${Math.round(done - checked)} ms`);
    expect(done - start).toBeLessThan(45_000);
    const before = await rowsIn();
    expect(before).toMatchObject({ jobs: 5_000, customers: 625, notes: 5_000 });
    await app.checkBooks();
    expect(await commit(await upload(file))).toMatchObject({ jobs: 0, customers: 0, alreadyImported: 5_000 });
    expect(await rowsIn()).toEqual(before);
  });

  it("leave nothing behind when the last row fails, and work on the next try", async () => {
    await app.db.execute(sql`create function fail_last() returns trigger language plpgsql as $$ begin if new.body = 'Row 4999' then raise exception 'disk full'; end if; return new; end $$`);
    await app.db.execute(sql`create trigger fail_last before insert on notes for each row execute function fail_last()`);
    const up = await upload(bigFile(5_000));
    expect(await answer(app.action("imports.commit", { importId: up.importId, mapping: up.mapping, taxBp: 2000 }, office))).toBe("500 server_error");
    expect(await rowsIn()).toEqual({ jobs: 0, customers: 0, invoices: 0, notes: 0 });
    expect(await app.db.select().from(counters).where(eq(counters.series, "JOB"))).toEqual([]);
    await app.db.execute(sql`drop trigger fail_last on notes`);
    expect(await commit(up)).toMatchObject({ jobs: 5_000 });
    expect((await app.do("office", "jobs.list", { sort: "newest", limit: 1 })).jobs[0]!.number).toBe(5_000);
  });
});

describe("files that are refused", () => {
  it("has limits on rows, columns, size and type", async () => {
    const refused = (bytes: Uint8Array | string, name = "x.csv") => answer(app.upload("/api/imports", office, name, bytes));
    expect(await refused(bigFile(5_011))).toBe("413 too_many_rows");
    expect(await refused(`${"a;".repeat(61)}b\n${"1;".repeat(61)}2`)).toBe("413 too_many_columns");
    expect(await refused("x".repeat(5 * 1024 * 1024 + 1))).toBe("413 file_too_large");
    expect(await refused("x".repeat(6 * 1024 * 1024))).toBe("413 too_large");
    expect(await refused("Customer;Title\n")).toBe("422 sheet_empty");
    expect(await refused(new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]), "broken.xlsx")).toBe("415 sheet_unreadable");
    expect(await refused(new Uint8Array([1, 0, 2, 0, 10, 65, 0]), "binary.csv")).toBe("415 sheet_unreadable");
  });

  it("ends the reader and not the server when a file needs too much memory or time", async () => {
    const heavy = book({ rows: HEAD + Array.from({ length: 4_000 }, (_, i) => rowAt(i + 2)).join(""), shared: "<si><t>word</t></si>".repeat(400_000) });
    expect(await codeOf(readSpreadsheet(heavy))).toBe("ok");
    expect(await codeOf(readSpreadsheet(heavy, { memoryMb: 12, ms: 10_000 }))).toBe("sheet_unreadable");
    expect(await codeOf(readSpreadsheet(heavy, { memoryMb: 256, ms: 30 }))).toBe("sheet_unreadable");
    expect((await upload(sample("xlsx"), "next.xlsx")).rowCount).toBe(17);
  });

  it("reads every kind of cell a spreadsheet program writes", async () => {
    const cell = (ref: string, rest: string) => `<c r="${ref}" ${rest}</c>`;
    const rows = HEAD
      + `<row r="3">${inline("A3", "R&amp;D &#x20AC;")}${cell("C3", 's="1"><v>46000.75</v>')}${cell("D3", 's="2"><v>46000</v>')}${cell("E3", 's="3"><v>46000</v>')}</row>`
      + `<row r="4">${cell("A4", 't="s"><v>1</v>')}${cell("B4", 't="b"><v>1</v>')}${cell("C4", 't="str"><f>A1</f><v>made</v>')}${cell("D4", 't="e"><v>#REF!</v>')}${cell("E4", "><v>1.5E3</v>")}</row><row r="900"><c r="ZZ900" s="1"/></row>`;
    const file = (workbook = "") => book({
      rows, workbook, shared: '<si><t>x</t></si><si><r><t>two </t></r><r><t xml:space="preserve">parts</t></r><rPh><t>no</t></rPh></si>',
      styles: '<numFmts><numFmt numFmtId="170" formatCode="dd&quot;.&quot;mm"/><numFmt numFmtId="171" formatCode="[&gt;100]#,##0&quot; days&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/><xf numFmtId="171"/></cellXfs>',
    });
    expect(await readSpreadsheet(file())).toEqual([
      ["Customer", "Title", null, null, null], [null, null, null, null, null],
      ["R&D \u20ac", null, "2025-12-09", "2025-12-09", 46000], ["two parts", "yes", "made", "#REF!", 1500],
    ]);
    expect((await readSpreadsheet(file('<workbookPr date1904="1"/>')))[2]![2]).toBe("2029-12-10");
  });

  it("needs the customer and title columns", async () => {
    const up = await upload("Customer;Title\nA;B");
    expect(await answer(app.action("imports.preview", { importId: up.importId, mapping: { customer: 0 }, taxBp: 0 }, office))).toBe("422 columns_missing");
  });

  it("imports up to 1,000 jobs at a time in the demo", async () => {
    app.config.demo = true;
    const up = await upload(bigFile(DEMO_IMPORT_ROWS + 1));
    expect(await answer(app.action("imports.commit", { importId: up.importId, mapping: up.mapping, taxBp: 2000 }, office))).toBe("429 demo_limit");
    expect(await rowsIn()).toMatchObject({ jobs: 0 });
  });

  it("counts what a file unpacks to in the demo, not its size", async () => {
    app.config.demo = true;
    const visitor = (await app.post("/api/session/view-as", { role: "office" })).headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const rows = HEAD + Array.from({ length: 1_800 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="s"><v>0</v></c></row>`).join("");
    const file = book({ rows, shared: `<si><t>${"y".repeat(5_000)}</t></si>` });
    expect(file.length).toBeLessThan(50_000);
    expect(await answer(app.upload("/api/imports", visitor, "a.xlsx", file))).toBe("200 ok");
    expect(await answer(app.upload("/api/imports", visitor, "b.xlsx", file))).toBe("429 demo_limit");
  });
});
