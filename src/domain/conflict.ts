export type Fields = Record<string, unknown>;

export interface FieldConflict {
  field: string;
  /** Value when the person opened the job. */
  before: unknown;
  /** Value saved by someone else since. */
  theirs: unknown;
  /** Value this person tried to save. */
  yours: unknown;
  /** Both changed it, to different values: a person has to choose. */
  mustChoose: boolean;
}

export const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Every field that differs between the two versions, including those only the other person changed. */
export function compareVersions(before: Fields, theirs: Fields, yours: Fields): FieldConflict[] {
  const out: FieldConflict[] = [];
  for (const field of Object.keys(theirs)) {
    const yourValue = field in yours ? yours[field] : before[field];
    if (same(theirs[field], yourValue)) continue;
    const theyChanged = !same(before[field], theirs[field]);
    const youChanged = !same(before[field], yourValue);
    out.push({
      field,
      before: before[field] ?? null,
      theirs: theirs[field] ?? null,
      yours: yourValue ?? null,
      mustChoose: theyChanged && youChanged,
    });
  }
  return out;
}
