import Link from "next/link";
import type { ReactNode } from "react";
import type { ApiError } from "@/client/api";

export function Problem({ error }: { error: ApiError | null }) {
  return <div role="alert">{error && <p>{error.message}</p>}</div>;
}

/** Said next to every free text field that reaches the workshop. The server cannot see a price inside a sentence. */
export const CREW_READS = "Crew can read this. Do not put prices here.";

/** A label, its field and a hint that a screen reader reads out with the field. */
export function Field({ label, hint, id, children }: { label: string; hint?: string; id?: string; children: ReactNode }) {
  return (
    <p>
      <label>{label} {children}</label>
      {hint && <small id={id}> {hint}</small>}
    </p>
  );
}

export function Pager({ page, size, total, href }: { page: number; size: number; total: number; href: (page: number) => string }) {
  const last = Math.max(1, Math.ceil(total / size));
  if (last === 1) return null;
  return (
    <nav aria-label="Pages">
      {page > 1 && <Link href={href(page - 1)} rel="prev">Previous</Link>} Page {page} of {last} {page < last && <Link href={href(page + 1)} rel="next">Next</Link>}
    </nav>
  );
}

/** Keeps the parameters that are set. */
export const address = (path: string, values: Record<string, string | number | undefined>): string => {
  const query = new URLSearchParams(Object.entries(values).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]])));
  return query.size ? `${path}?${query}` : path;
};
