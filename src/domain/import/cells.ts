import { makeIsoDate, type IsoDate } from "../dates";
import { MAX_CENTS, type Cents } from "../money";
import { STAGES, STAGE_LABELS, type Stage } from "../stages";

export type RawCell = string | number | null;

export interface Parsed<T> {
  value: T | null;
  error?: string;
  warning?: string;
}

export const text = (cell: RawCell | undefined): string =>
  cell === null || cell === undefined ? "" : String(cell).replace(/[\s\u00a0\u202f]+/g, " ").trim();

/** A cell as it is quoted in a message. */
export const short = (raw: string): string => (raw.length > 60 ? `${raw.slice(0, 57)}...` : raw);

/** No date, amount or status is longer. The patterns below only ever see short text, so a cell cannot be made slow to read. */
const LONGEST = 100;

export type DateOrder = "dmy" | "mdy";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUMERIC_DATE = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/;

/** One unmistakable date in a column (a day above 12) tells how the whole column is written. */
export function guessDateOrder(cells: readonly (RawCell | undefined)[]): { order: DateOrder; certain: boolean } {
  let dmy = 0;
  let mdy = 0;
  for (const cell of cells) {
    const m = NUMERIC_DATE.exec(text(cell));
    if (!m) continue;
    if (Number(m[1]) > 12) dmy += 1;
    else if (Number(m[2]) > 12) mdy += 1;
  }
  return { order: mdy > dmy ? "mdy" : "dmy", certain: dmy > 0 !== mdy > 0 };
}

export function parseDate(cell: RawCell | undefined, column: { order: DateOrder; certain: boolean }): Parsed<IsoDate> {
  const raw = text(cell);
  if (raw === "" || raw === "-") return { value: null };
  if (raw.length > LONGEST) return { value: null, error: `"${short(raw)}" is not a date we can read` };
  const done = (value: IsoDate | null, warning?: string): Parsed<IsoDate> => {
    if (!value) return { value: null, error: `"${short(raw)}" is not a real date` };
    if (value < "2000-01-01" || value > "2099-12-31") return { value: null, error: `"${short(raw)}" is outside 2000 to 2099` };
    return warning ? { value, warning } : { value };
  };
  const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

  // A date cell that lost its format shows up as Excel's day number.
  if (/^\d{5}$/.test(raw)) {
    return done(new Date(Date.UTC(1899, 11, 30) + Number(raw) * 86_400_000).toISOString().slice(0, 10));
  }
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(raw);
  if (m) return done(makeIsoDate(Number(m[1]), Number(m[2]), Number(m[3])));

  m = NUMERIC_DATE.exec(raw);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const order: DateOrder = a > 12 ? "dmy" : b > 12 ? "mdy" : column.order;
    const value = order === "dmy" ? makeIsoDate(year(m[3]!), b, a) : makeIsoDate(year(m[3]!), a, b);
    const unclear = a <= 12 && b <= 12 && a !== b && !column.certain;
    return done(value, unclear ? `"${short(raw)}" can be read two ways; read as ${order === "dmy" ? "day first" : "month first"}` : undefined);
  }
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  m = /^(\d{1,2})(?:st|nd|rd|th)?[ .-]+([A-Za-z]{3,9})\.?[ ,.-]+(\d{4}|\d{2})$/.exec(raw);
  if (m) return done(makeIsoDate(year(m[3]!), month(m[2]!), Number(m[1])));
  m = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(raw);
  if (m) return done(makeIsoDate(Number(m[3]), month(m[1]!), Number(m[2])));
  return { value: null, error: `"${short(raw)}" is not a date we can read` };
}

/** Reads "1.200,50", "1,200.50", "€ 1 200" and plain numbers. */
export function parseMoney(cell: RawCell | undefined): Parsed<Cents> {
  const raw = text(cell);
  if (raw === "" || raw === "-") return { value: null };
  const bad = (why: string): Parsed<Cents> => ({ value: null, error: `"${short(raw)}" ${why}` });

  if (raw.length > LONGEST) return bad("is not an amount");
  if (typeof cell === "number") {
    const [whole = "0", fraction = ""] = cell.toFixed(4).split(".");
    if (cell < 0) return bad("is below zero");
    return finish(whole, fraction.replace(/0+$/, ""));
  }
  const body = raw.replace(/^(?:EUR|€)\s*|\s*(?:EUR|€)$/gi, "");
  if (/[$£¥]|USD|GBP/i.test(body)) return bad("is in another currency");
  if (/^-|^\(.*\)$/.test(body)) return bad("is below zero");
  if (!/^\d[\d.,' ]*$/.test(body)) return bad("is not an amount");

  const compact = body.replace(/[' ]/g, (c, i: number) => (/^\d{3}(?!\d)/.test(body.slice(i + 1)) ? "" : c));
  if (/[' ]/.test(compact)) return bad("is not an amount");
  const dots = compact.split(".").length - 1;
  const commas = compact.split(",").length - 1;
  const grouped = (s: string, sep: string) => new RegExp(`^\\d{1,3}(\\${sep}\\d{3})+$`).test(s);

  if (dots > 0 && commas > 0) {
    const decimal = compact.lastIndexOf(".") > compact.lastIndexOf(",") ? "." : ",";
    const group = decimal === "." ? "," : ".";
    const [whole, fraction, extra] = compact.split(decimal);
    if (extra !== undefined || !grouped(whole!, group)) return bad("has separators in odd places");
    return finish(whole!.replaceAll(group, ""), fraction!);
  }
  const sep = dots > 0 ? "." : commas > 0 ? "," : null;
  if (!sep) return finish(compact, "");
  if (dots + commas > 1) {
    return grouped(compact, sep) ? finish(compact.replaceAll(sep, ""), "") : bad("has separators in odd places");
  }
  const [whole, fraction] = compact.split(sep) as [string, string];
  if (fraction.length === 3 && whole.length <= 3 && whole !== "0") {
    return { ...finish(whole + fraction, ""), warning: `"${short(raw)}" read as ${whole}${fraction}, not ${whole} and a fraction` };
  }
  return finish(whole, fraction);

  function finish(whole: string, fraction: string): Parsed<Cents> {
    if (fraction.length > 2) {
      // A sheet formula can leave 4 decimals behind; round half up on digits, not on a float.
      const up = Number(fraction[2]) >= 5 ? 1 : 0;
      const value = Number(whole) * 100 + Number(fraction.slice(0, 2)) + up;
      return check(value, `"${short(raw)}" rounded to 2 decimals`);
    }
    return check(Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
  }
  function check(value: number, warning?: string): Parsed<Cents> {
    if (value > MAX_CENTS) return bad("is too large");
    return warning ? { value, warning } : { value };
  }
}

const STATUS_WORDS: Record<Stage, readonly string[]> = {
  enquiry: ["enquiry", "inquiry", "enq", "new", "lead"],
  quoted: ["quoted", "quote", "estimate", "sent"],
  approved: ["approved", "accepted", "confirmed", "go ahead"],
  in_production: ["in production", "production", "in progress", "wip", "printing", "making", "started"],
  ready: ["ready", "to collect", "for pickup"],
  installed: ["installed", "fitted", "delivered", "done", "completed", "complete", "finished"],
  closed: ["closed", "archived"],
};

/** Copes with "InProduction", "APPROVED - deposit paid" and "approvedpaid". */
export function parseStage(cell: RawCell | undefined): Parsed<Stage> {
  const raw = text(cell);
  if (raw === "") return { value: null };
  if (raw.length > LONGEST) return { value: null, error: `"${short(raw)}" is not a stage we know` };
  const words = ` ${raw.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z]+/g, " ").trim()} `;
  if (/ (not|no|never|cancelled|canceled|on hold) /.test(words)) {
    return { value: null, error: `"${short(raw)}" needs a person to pick the stage` };
  }
  const find = (haystack: string, wrap: (w: string) => string) =>
    STAGES.filter((s) => STATUS_WORDS[s].some((w) => haystack.includes(wrap(w))));
  let hits = find(words, (w) => ` ${w} `);
  let glued = false;
  if (hits.length === 0) {
    const joined = words.replaceAll(" ", "");
    hits = find(joined, (w) => w.replaceAll(" ", "")).filter(
      (s) => STATUS_WORDS[s].some((w) => w.length >= 5 && joined.includes(w.replaceAll(" ", ""))),
    );
    if (/incomplete|unapproved|unfinished/.test(joined)) hits = [];
    glued = true;
  }
  const value = hits.at(-1);
  if (!value) return { value: null, error: `"${short(raw)}" is not a stage we know` };
  const mentionsMoney = /paid|invoiced|deposit/.test(words);
  if (hits.length > 1 || glued || mentionsMoney) {
    return {
      value,
      warning: `"${short(raw)}" read as ${STAGE_LABELS[value]}${mentionsMoney ? "; check the paid column too" : ""}`,
    };
  }
  return { value };
}
