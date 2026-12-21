// Between what a person types and the integers the server takes. No markup and no server code.
import { daysBetween } from "@/domain/dates";
import { parseMoney } from "@/domain/import/cells";

export const centsToText = (cents: number): string => (cents / 100).toFixed(2);
export const rateToText = (basisPoints: number): string => String(basisPoints / 100);
export const quantityToText = (milli: number): string => String(milli / 1000);

export function textToCents(text: string): number {
  const { value, error } = parseMoney(text);
  if (value === null) throw new Error(error ?? "Enter an amount.");
  return value;
}

/** 12.5 or 12,5 as a whole number of the smaller unit. */
function scaled(text: string, factor: number, what: string): number {
  const clean = text.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`"${text}" is not ${what}.`);
  return Math.round(Number(clean) * factor);
}
export const textToRate = (text: string): number => scaled(text, 100, "a percentage");
export const textToQuantity = (text: string): number => scaled(text, 1000, "a quantity");

/** The same on the server and in the browser, whatever the time zone of either. */
export const formatMoment = (value: Date | string, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(value));

export const formText = (form: FormData, name: string): string => String(form.get(name) ?? "").trim();

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const DAY_AND_MONTH = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" });

/** 21 Dec 2026 */
export const formatDay = (date: string | null): string => (date ? DAY.format(new Date(date)) : "");

export const countOf = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** The due date the way people say it: 5 days late, Today, Tomorrow, Fri 16, 4 Jan. */
export function dueWords(job: { dueOn: string | null; late: boolean }, today: string): string {
  if (!job.dueOn) return "No date";
  const days = daysBetween(today, job.dueOn);
  if (job.late) return `${countOf(-days, "day")} late`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1 && days < 7) return `${WEEKDAY.format(new Date(job.dueOn))} ${Number(job.dueOn.slice(8))}`;
  return DAY_AND_MONTH.format(new Date(job.dueOn));
}
