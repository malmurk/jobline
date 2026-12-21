const LEGAL = /\b(ltd|limited|llc|inc|srl|gmbh|plc|co|company|bv|sa)\b/g;

/** Two spellings with the same key are the same customer without asking anyone. */
export function customerKey(name: string): string {
  const plain = name
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replaceAll("&", " and ")
    .replace(/[.'’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain.replace(LEGAL, "").replace(/ +/g, " ").trim() || plain;
}

/** Whether one text becomes the other with at most `edits` letters added, left out or changed. Looks at each letter a few times at most. */
export function within(edits: number, a: string, b: string, i = 0, j = 0): boolean {
  while (i < a.length && j < b.length && a.charCodeAt(i) === b.charCodeAt(j)) {
    i += 1;
    j += 1;
  }
  if (i === a.length || j === b.length) return a.length - i + (b.length - j) <= edits;
  if (edits === 0 || Math.abs(a.length - i - (b.length - j)) > edits) return false;
  return within(edits - 1, a, b, i + 1, j + 1) || within(edits - 1, a, b, i + 1, j) || within(edits - 1, a, b, i, j + 1);
}

const digits = (s: string) => s.replace(/\D+/g, " ").trim();

export interface KnownName {
  key: string;
  name: string;
  id: string | null;
}

/** Longer names are an error in the import and are never compared. */
const LONGEST = 200;
/** Characters compared for one file. Far more than a real customer list needs, and a fraction of a second. */
const WORK = 20_000_000;

/** Finds the closest earlier spelling. Only names sharing a start or an end are compared, to stay fast. */
export class NameIndex {
  private readonly buckets = new Map<string, { entry: KnownName; digits: string }[]>();
  private readonly exact = new Map<string, KnownName>();
  /** Names left without an answer because the work for this file was used up. */
  notCompared = 0;
  constructor(private work = WORK) {}

  add(entry: KnownName): void {
    if (this.exact.has(entry.key)) return;
    this.exact.set(entry.key, entry);
    if (entry.key.length > LONGEST) return;
    const item = { entry, digits: digits(entry.key) };
    for (const b of this.bucketsOf(entry.key)) {
      const list = this.buckets.get(b);
      if (list) list.push(item);
      else this.buckets.set(b, [item]);
    }
  }
  get(key: string): KnownName | undefined {
    return this.exact.get(key);
  }
  similar(key: string): KnownName | undefined {
    if (key.length > LONGEST) return undefined;
    const own = digits(key);
    for (const b of this.bucketsOf(key)) {
      for (const { entry, digits: theirs } of this.buckets.get(b) ?? []) {
        if (this.work <= 0) {
          this.notCompared += 1;
          return undefined;
        }
        this.work -= 1;
        const shorter = Math.min(entry.key.length, key.length);
        const limit = shorter < 10 ? 1 : 2;
        // "Unit 4" and "Unit 5" differ by one character and are two customers.
        if (shorter < 5 || entry.key === key || theirs !== own || Math.abs(entry.key.length - key.length) > limit) continue;
        this.work -= shorter;
        if (within(limit, entry.key, key)) return entry;
      }
    }
    return undefined;
  }
  private bucketsOf(key: string): string[] {
    return [`<${key.slice(0, 3)}`, `${key.slice(-3)}>`];
  }
}
