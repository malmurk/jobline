const LEGAL = /\b(ltd|limited|llc|inc|srl|gmbh|plc|co|company|bv|sa)\b/g;

/** Two spellings with the same key are the same customer without asking anyone. */
export function customerKey(name: string): string {
  const plain = name
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replaceAll("&", " and ")
    .replace(/[.'’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return plain.replace(LEGAL, "").replace(/ +/g, " ").trim() || plain;
}

/** Levenshtein distance, giving up once it is above the limit. */
export function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
      row.push(value);
      if (value < best) best = value;
    }
    if (best > limit) return limit + 1;
    previous = row;
  }
  return previous[b.length]!;
}

const digits = (s: string) => s.replace(/\D+/g, " ").trim();

export function looksLikeTypo(a: string, b: string): boolean {
  if (a === b) return false;
  // "Unit 4" and "Unit 5" differ by one character and are two customers.
  if (digits(a) !== digits(b)) return false;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 5) return false;
  const limit = shorter < 10 ? 1 : 2;
  return editDistance(a, b, limit) <= limit;
}

export interface KnownName {
  key: string;
  name: string;
  id: string | null;
}

/** Finds the closest earlier spelling. Only names sharing a start or an end are compared, to stay fast. */
export class NameIndex {
  private readonly buckets = new Map<string, KnownName[]>();
  private readonly exact = new Map<string, KnownName>();

  add(entry: KnownName): void {
    if (this.exact.has(entry.key)) return;
    this.exact.set(entry.key, entry);
    for (const b of this.bucketsOf(entry.key)) {
      const list = this.buckets.get(b);
      if (list) list.push(entry);
      else this.buckets.set(b, [entry]);
    }
  }
  get(key: string): KnownName | undefined {
    return this.exact.get(key);
  }
  similar(key: string): KnownName | undefined {
    for (const b of this.bucketsOf(key)) {
      const hit = this.buckets.get(b)?.find((e) => looksLikeTypo(e.key, key));
      if (hit) return hit;
    }
    return undefined;
  }
  private bucketsOf(key: string): string[] {
    return [`<${key.slice(0, 3)}`, `${key.slice(-3)}>`];
  }
}
