// The messy spreadsheet from upload to jobs, over HTTP and against a real database.
import { readFileSync } from "node:fs";
import { count, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { ActionResult } from "@/server/actions";
import { DEMO_IMPORT_ROWS, DEMO_SHEET_BYTES } from "@/server/actions/imports";
import { counters, customers, invoices, jobs, notes } from "@/server/db/schema";
import { unzippedSize } from "@/server/documents/sheets";
import { answer, App, pgliteApp } from "./helpers/app";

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

  it("refuses a zip bomb by its declared size, before unpacking it", async () => {
    const bomb = sample("xlsx");
    const view = new DataView(bomb.buffer);
    const normal = unzippedSize(bomb);
    let at = 0;
    while (view.getUint32(at, true) !== 0x02014b50) at += 1;
    view.setUint32(at + 24, 0xf0000000, true);
    expect(normal).toBeLessThan(1024 * 1024);
    expect(await answer(app.upload("/api/imports", office, "bomb.xlsx", bomb))).toBe("413 file_too_large");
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

  it("stops taking files once the sheets of all visitors fill the demo", async () => {
    app.config.demo = true;
    const small = "Customer;Title\nA;B";
    // Random text, because the database compresses what repeats.
    const fill = (bytes: number) => app.db.execute(sql`insert into imports (file_name, sheet, header_row, uploaded_by)
      select 'big.csv', jsonb_build_array(jsonb_build_array((select string_agg(md5(random()::text), '') from generate_series(1, ${Math.ceil(bytes / 32)}::int)))), 0, (select id from users limit 1)`);
    for (let i = 0; i < 4; i++) await fill(DEMO_SHEET_BYTES / 5);
    expect((await app.upload("/api/imports", office, "a.csv", small)).status).toBe(200);
    await fill(DEMO_SHEET_BYTES / 4);
    expect(await answer(app.upload("/api/imports", office, "b.csv", small))).toBe("429 demo_limit");
    app.config.demo = false;
    expect((await app.upload("/api/imports", office, "c.csv", small)).status).toBe(200);
  });
});
