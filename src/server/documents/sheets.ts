import { parse } from "csv-parse/sync";
import { readSheet } from "read-excel-file/node";
import writeXlsxFile, { type Row } from "write-excel-file/node";
import { text, type RawCell } from "@/domain/import/cells";
import { AppError } from "../errors";

export const MAX_SHEET_BYTES = 5 * 1024 * 1024;
export const MAX_SHEET_ROWS = 5_000;
const MAX_COLUMNS = 60;
const MAX_CELL = 5_000;
const MAX_UNZIPPED = 60 * 1024 * 1024;

const unreadable = () => new AppError(415, "sheet_unreadable", "This file could not be read. Save it as XLSX or CSV and try again.");

/** Adds up the unpacked sizes from the zip directory, so a zip bomb is refused before it is unpacked. */
export function unzippedSize(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const stop = Math.max(0, end - 65_535);
  while (end >= stop && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < stop || end < 0) throw unreadable();
  const entries = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw unreadable();
    total += view.getUint32(at + 24, true);
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return total;
}

function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function readCsv(bytes: Uint8Array): RawCell[][] {
  const content = decode(bytes);
  if (content.includes("\u0000")) throw unreadable();
  const head = content.split(/\r?\n/, 10).join("\n");
  const delimiter = [";", "\t", ","].map((d) => ({ d, n: head.split(d).length })).sort((a, b) => b.n - a.n)[0]!.d;
  return parse(content, {
    bom: true, delimiter, relax_column_count: true, relax_quotes: true, skip_empty_lines: false, to: MAX_SHEET_ROWS + 20,
  }) as string[][];
}

export async function readSpreadsheet(bytes: Uint8Array): Promise<RawCell[][]> {
  if (bytes.length > MAX_SHEET_BYTES) throw new AppError(413, "file_too_large", "A spreadsheet can be up to 5 MB.");
  let rows: RawCell[][];
  try {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      if (unzippedSize(bytes) > MAX_UNZIPPED) throw new AppError(413, "file_too_large", "This spreadsheet is too large when unpacked.");
      const sheet = await readSheet(Buffer.from(bytes));
      rows = sheet.map((row) => row.map((c): RawCell =>
        c === null || c === undefined ? null
          : c instanceof Date ? c.toISOString().slice(0, 10)
          : typeof c === "boolean" ? (c ? "yes" : "no")
          : c));
    } else rows = readCsv(bytes);
  } catch (error) {
    throw error instanceof AppError ? error : unreadable();
  }
  while (rows.length && rows.at(-1)!.every((c) => text(c) === "")) rows.pop();
  if (rows.length < 2) throw new AppError(422, "sheet_empty", "This file has no rows under the header.");
  // The header and up to 10 lines above it do not count as job rows.
  if (rows.length > MAX_SHEET_ROWS + 10) throw new AppError(413, "too_many_rows", `A file can have up to ${MAX_SHEET_ROWS} rows. Split it in two.`);
  if (rows.some((r) => r.length > MAX_COLUMNS && r.slice(MAX_COLUMNS).some((c) => text(c) !== ""))) {
    throw new AppError(413, "too_many_columns", `A file can have up to ${MAX_COLUMNS} columns.`);
  }
  return rows.map((r) => r.slice(0, MAX_COLUMNS).map((c) => (typeof c === "string" ? c.slice(0, MAX_CELL + 1) : c)));
}

/** A cell starting with one of these can run as a formula in a spreadsheet program. */
export function safeText(value: string): string {
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").slice(0, 32_000);
  return /^[=+\-@\t\r\n]/.test(clean) ? `'${clean}` : clean;
}

export interface Column<T> {
  header: string;
  kind: "text" | "number" | "money" | "date";
  value(row: T): string | number | null;
  width?: number;
}

export async function writeSpreadsheet<T>(name: string, columns: readonly Column<T>[], rows: readonly T[]): Promise<Buffer> {
  const head: Row = columns.map((c) => ({ value: c.header, type: String, fontWeight: "bold" as const }));
  const body = rows.map((row): Row => columns.map((c) => {
    const value = c.value(row);
    if (value === null || value === "") return null;
    if (c.kind === "money") return { value: Number(value) / 100, type: Number, format: "#,##0.00" };
    if (c.kind === "number") return { value: Number(value), type: Number };
    if (c.kind === "date") return { value: new Date(`${value}T00:00:00Z`), type: Date, format: "yyyy-mm-dd" };
    return { value: safeText(String(value)), type: String };
  }));
  return writeXlsxFile([head, ...body], {
    sheet: name, stickyRowsCount: 1, columns: columns.map((c) => ({ width: c.width ?? (c.kind === "text" ? 28 : 14) })),
  }).toBuffer();
}
