import type { IsoDate } from "../dates";
import { applyRate, taxInside, type Cents } from "../money";
import type { Stage } from "../stages";
import { guessDateOrder, parseDate, parseMoney, parseStage, short, text, type RawCell } from "./cells";
import { customerKey, NameIndex, type KnownName } from "./customers";

export const IMPORT_FIELDS = [
  "ref", "customer", "contact", "email", "phone", "address", "title", "stage",
  "ordered", "due", "price", "paid", "notes",
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export type Mapping = Partial<Record<ImportField, number>>;

const HEADER_WORDS: Record<ImportField, readonly string[]> = {
  ref: ["job no", "job number", "job", "ref", "reference", "no", "nr", "id"],
  customer: ["customer", "client", "customer name", "company", "name"],
  contact: ["contact", "contact person", "person"],
  email: ["email", "e mail", "mail"],
  phone: ["phone", "tel", "telephone", "mobile", "phone number"],
  address: ["address", "site", "location", "site address"],
  title: ["job title", "description", "work", "what", "job description", "title", "details", "item"],
  stage: ["status", "stage", "state", "progress"],
  ordered: ["order date", "ordered", "date", "date in", "created", "start"],
  due: ["due", "due date", "deadline", "needed by", "install date", "delivery"],
  price: ["price", "total", "amount", "value", "quote", "cost"],
  paid: ["paid", "payment", "received", "paid so far"],
  notes: ["notes", "comments", "remarks", "note"],
};

const headerKey = (cell: RawCell | undefined) =>
  text(cell).slice(0, 200).toLowerCase().replace(/\(.*?\)/g, " ").replace(/[^a-z]+/g, " ").trim();

export function guessMapping(header: readonly RawCell[]): Mapping {
  const keys = header.map(headerKey);
  const scored: { field: ImportField; column: number; score: number }[] = [];
  for (const field of IMPORT_FIELDS) {
    HEADER_WORDS[field].forEach((word, rank) => {
      keys.forEach((key, column) => {
        if (key === word) scored.push({ field, column, score: 100 - rank });
        else if (word.length > 3 && ` ${key} `.includes(` ${word} `)) scored.push({ field, column, score: 50 - rank });
      });
    });
  }
  scored.sort((a, b) => b.score - a.score || a.column - b.column);
  const mapping: Mapping = {};
  const used = new Set<number>();
  for (const s of scored) {
    if (mapping[s.field] !== undefined || used.has(s.column)) continue;
    mapping[s.field] = s.column;
    used.add(s.column);
  }
  return mapping;
}

/** Sheets often start with a title or an empty line: take the best looking header in the first 10 rows. */
export function findHeaderRow(rows: readonly (readonly RawCell[])[]): number {
  let best = 0;
  let bestCount = 0;
  rows.slice(0, 10).forEach((row, i) => {
    const count = Object.keys(guessMapping(row)).length;
    if (count > bestCount) {
      best = i;
      bestCount = count;
    }
  });
  return best;
}

export type Choice = "merge" | "separate";

export interface ImportOptions {
  mapping: Mapping;
  /** Corrected cells: row number -> field -> new text. */
  fixes: Record<string, Partial<Record<ImportField, string>>>;
  skip: readonly number[];
  /** Answer per similar customer name, by the spelling in the file. */
  customerChoices: Record<string, Choice>;
  taxBp: number;
  priceIncludesTax: boolean;
}

export interface CellIssue {
  row: number;
  field: ImportField;
  raw: string;
  level: "error" | "warning";
  message: string;
}

export interface ImportRow {
  /** Row number as shown in the spreadsheet program. */
  row: number;
  identity: string;
  occurrence: number;
  customer: string;
  customerKey: string;
  contact: string;
  email: string;
  phone: string;
  address: string;
  title: string;
  ref: string;
  stage: Stage;
  ordered: IsoDate | null;
  due: IsoDate | null;
  netCents: Cents | null;
  taxBp: number;
  /** 0 or 1 cent, without tax, when no net price gives the exact gross price. */
  roundingCents: Cents;
  totalCents: Cents;
  paidCents: Cents;
  notes: string;
}

export interface CustomerQuestion {
  name: string;
  similarTo: string;
  existing: boolean;
  rows: number[];
  choice: Choice | null;
}

export interface ImportPreview {
  rows: ImportRow[];
  issues: CellIssue[];
  questions: CustomerQuestion[];
  blank: number[];
  skipped: number[];
  /** Rows that cannot be imported until a cell is fixed or the row is skipped. */
  blocked: number[];
  /** Names that were not checked for typos, because the file holds too many that look alike. */
  namesNotCompared: number;
}

/** Largest net price whose gross is not above the target; the missing cent becomes a rounding line. */
export function netFromGross(grossCents: Cents, taxBp: number): { netCents: Cents; roundingCents: Cents } {
  let net = grossCents - taxInside(grossCents, taxBp) + 1;
  while (net > 0 && net + applyRate(net, taxBp) > grossCents) net -= 1;
  return { netCents: net, roundingCents: grossCents - net - applyRate(net, taxBp) };
}

export function previewImport(
  sheet: readonly (readonly RawCell[])[],
  headerRow: number,
  options: ImportOptions,
  existing: readonly KnownName[],
): ImportPreview {
  const { mapping, fixes } = options;
  const skip = new Set(options.skip);
  const out: ImportPreview = { rows: [], issues: [], questions: [], blank: [], skipped: [], blocked: [], namesNotCompared: 0 };
  const body = sheet.slice(headerRow + 1);
  const rawOf = (row: readonly RawCell[], field: ImportField): RawCell | undefined => {
    const column = mapping[field];
    return column === undefined ? undefined : row[column];
  };
  // One file is written one way, so both date columns count as evidence for the order.
  const dateOrder = guessDateOrder(body.flatMap((r) => [rawOf(r, "ordered"), rawOf(r, "due")]));
  const names = new NameIndex();
  existing.forEach((e) => names.add(e));
  const questions = new Map<string, CustomerQuestion>();
  const resolved = new Map<string, { key: string; name: string }>();
  const seen = new Map<string, number>();

  body.forEach((cells, index) => {
    const row = headerRow + index + 2;
    if (cells.every((c) => text(c) === "")) {
      out.blank.push(row);
      return;
    }
    // Identity comes from the file as written, so fixing a cell does not turn it into a new job next time.
    const identity = (["ref", "customer", "title", "ordered"] as const)
      .map((f) => text(rawOf(cells, f)).toLowerCase()).join("|");
    const occurrence = (seen.get(identity) ?? 0) + 1;
    seen.set(identity, occurrence);
    if (skip.has(row)) {
      out.skipped.push(row);
      return;
    }

    let blocked = false;
    const fix = fixes[String(row)] ?? {};
    const cell = (f: ImportField): RawCell | undefined => (fix[f] !== undefined ? fix[f] : rawOf(cells, f));
    const issue = (field: ImportField, level: "error" | "warning", message: string) => {
      out.issues.push({ row, field, raw: text(cell(field)), level, message });
      if (level === "error") blocked = true;
    };
    const read = <T>(field: ImportField, p: { value: T | null; error?: string; warning?: string }): T | null => {
      if (p.error) issue(field, "error", p.error);
      else if (p.warning && fix[field] === undefined) issue(field, "warning", p.warning);
      return p.value;
    };

    const customer = text(cell("customer"));
    const title = text(cell("title"));
    if (!customer) issue("customer", "error", "Customer is missing");
    if (!title) issue("title", "error", "Job title is missing");
    for (const [field, max] of [["customer", 200], ["title", 200], ["notes", 5000], ["address", 500], ["contact", 200], ["phone", 60], ["ref", 60]] as const) {
      if (text(cell(field)).length > max) issue(field, "error", `Longer than ${max} characters`);
    }
    const email = text(cell("email"));
    if (email && (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      issue("email", "error", `"${short(email)}" is not an email address`);
    }
    const stage = read("stage", parseStage(cell("stage")));
    if (!stage && !text(cell("stage"))) issue("stage", "warning", "No status, so it starts as Enquiry");
    const ordered = read("ordered", parseDate(cell("ordered"), dateOrder));
    const due = read("due", parseDate(cell("due"), dateOrder));
    if (!text(cell("ordered"))) issue("ordered", "warning", "No order date, so today is used");
    if (ordered && due && due < ordered) issue("due", "warning", "Due before it was ordered");

    const price = read("price", parseMoney(cell("price")));
    let netCents: Cents | null = price;
    let roundingCents = 0;
    let totalCents = 0;
    if (price !== null) {
      if (options.priceIncludesTax) {
        ({ netCents, roundingCents } = netFromGross(price, options.taxBp));
        totalCents = price;
      } else totalCents = price + applyRate(price, options.taxBp);
    }
    if (price === null && stage && stage !== "enquiry" && !text(cell("price"))) {
      issue("price", "warning", "No price, so this job has no quote yet");
    }
    const paidText = text(cell("paid")).toLowerCase();
    let paidCents = 0;
    if (/^(yes|y|paid|full|in full|paid in full|x)$/.test(paidText)) {
      paidCents = totalCents;
      if (price === null) issue("paid", "error", "Marked as paid but there is no price");
    } else if (!/^(no|n|none|unpaid)$/.test(paidText)) {
      paidCents = read("paid", parseMoney(cell("paid"))) ?? 0;
      if (paidCents > 0 && price === null) issue("paid", "error", "Has a payment but no price");
      else if (paidCents > totalCents) issue("paid", "warning", "Paid more than the price");
    }
    if (paidCents > 0 && (stage === null || stage === "enquiry" || stage === "quoted")) {
      issue("stage", "error", "Has a payment, so it must be at least Approved");
    }
    if (stage === "closed" && paidCents !== totalCents) {
      issue("stage", "warning", "Closed but not fully paid; it will be imported as Installed");
    }
    if (occurrence > 1) {
      issue("title", "warning", "Same job appears earlier in this file; skip it unless it is a second job");
    }

    const key = customer ? customerKey(customer) : "";
    if (customer && !resolved.has(key)) {
      const exact = names.get(key);
      const near = exact ? undefined : names.similar(key);
      const choice = near ? (options.customerChoices[customer] ?? null) : null;
      if (near) {
        questions.set(key, { name: customer, similarTo: near.name, existing: near.id !== null, rows: [], choice });
      }
      if (near && choice !== "separate") resolved.set(key, { key: near.key, name: near.name });
      else {
        names.add({ key, name: customer, id: null });
        resolved.set(key, { key, name: exact?.name ?? customer });
      }
    }
    questions.get(key)?.rows.push(row);

    if (blocked) {
      out.blocked.push(row);
      return;
    }
    const target = resolved.get(key)!;
    out.rows.push({
      row, identity, occurrence, title, email, ordered, due, netCents, taxBp: options.taxBp, roundingCents, totalCents, paidCents,
      customer: target.name, customerKey: target.key,
      contact: text(cell("contact")), phone: text(cell("phone")), address: text(cell("address")),
      ref: text(cell("ref")), notes: text(cell("notes")),
      stage: stage === "closed" && paidCents !== totalCents ? "installed" : (stage ?? "enquiry"),
    });
  });
  out.questions = [...questions.values()];
  out.namesNotCompared = names.notCompared;
  return out;
}
