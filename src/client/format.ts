// Between what a person types and the integers the server takes. No markup and no server code.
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
