import { spawn } from "node:child_process";
import path from "node:path";
import writeXlsxFile, { type Row } from "write-excel-file/node";
import type { RawCell } from "@/domain/import/cells";
import { AppError } from "../errors";

export const MAX_SHEET_BYTES = 5 * 1024 * 1024;
export const MAX_SHEET_ROWS = 5_000;
const MAX_COLUMNS = 60;

/** Counted on what is really in the file while it is read, in workers/sheet.mjs. */
const LIMITS = {
  // The header and up to 10 lines above it do not count as job rows.
  rows: MAX_SHEET_ROWS + 10, columns: MAX_COLUMNS, cell: 5_000,
  /** All cells together, in characters. A text shared by many cells counts for each of them. */
  text: 10_000_000, unpacked: 40 * 1024 * 1024, cells: 1_000_000,
};
export const READER = { memoryMb: 256, ms: 6_000 };
const MAX_ANSWER = 64 * 1024 * 1024;

const refusals: Record<string, () => AppError> = {
  rows: () => new AppError(413, "too_many_rows", `A file can have up to ${MAX_SHEET_ROWS} rows. Split it in two.`),
  columns: () => new AppError(413, "too_many_columns", `A file can have up to ${MAX_COLUMNS} columns.`),
  text: () => new AppError(413, "too_much_text", "This spreadsheet holds too much text. Take out what is not needed, or split it in two."),
  unpacked: () => new AppError(413, "file_too_large", "This spreadsheet is too large when unpacked."),
  unreadable: () => new AppError(415, "sheet_unreadable", "This file could not be read. Save it as XLSX or CSV and try again."),
};

/** One file is read at a time: the worst one takes about 300 MB, and a crowd of them must not add up. A normal file takes a tenth of a second. */
let busy = false;
const waiting: (() => void)[] = [];
async function inTurn<T>(task: () => Promise<T>): Promise<T> {
  if (!busy) busy = true;
  else if (waiting.length >= 10) throw new AppError(429, "busy", "Many files are being read right now. Try again in a moment.");
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else busy = false;
  }
}

interface Answer {
  rows?: RawCell[][];
  refused?: string;
}

/** The file is read in a process of its own: running out of memory or time ends that process and not the server. */
function readApart(bytes: Uint8Array, { memoryMb, ms }: typeof READER): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${memoryMb}`, path.join(process.cwd(), "workers", "sheet.mjs"), JSON.stringify(LIMITS)], {
      stdio: ["pipe", "pipe", "ignore"], windowsHide: true,
      // It gets none of the settings, so no secret either. Windows needs this one name to start a program.
      env: { NODE_ENV: "production", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    });
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => child.kill("SIGKILL"), ms);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_ANSWER) child.kill("SIGKILL");
      else chunks.push(chunk);
    });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Answer : { refused: "unreadable" });
    });
    child.stdin.on("error", () => undefined); // it may be gone before it has read everything
    child.stdin.end(bytes);
  });
}

export async function readSpreadsheet(bytes: Uint8Array, limits = READER): Promise<RawCell[][]> {
  if (bytes.length > MAX_SHEET_BYTES) throw new AppError(413, "file_too_large", "A spreadsheet can be up to 5 MB.");
  const { rows, refused } = await inTurn(() => readApart(bytes, limits));
  if (!rows) throw (refusals[refused ?? ""] ?? refusals.unreadable!)();
  if (rows.length < 2) throw new AppError(422, "sheet_empty", "This file has no rows under the header.");
  return rows;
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
