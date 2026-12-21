import Link from "next/link";
import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from "react";
import type { ApiError } from "@/client/api";

export function Problem({ error }: { error: ApiError | null }) {
  return <div role="alert" className="problem">{error && <p>{error.message}</p>}</div>;
}

/** Said next to every free text field that reaches the workshop. The server cannot see a price inside a sentence. */
export const CREW_READS = "Crew can read this. Do not put prices here.";

/** A label, its field and a hint that a screen reader reads out with the field. */
export function Field({ label, hint, wide, children }: { label: string; hint?: string; wide?: boolean; children: ReactNode }) {
  const id = useId();
  const field = hint && isValidElement(children) ? cloneElement(children as ReactElement<{ "aria-describedby"?: string }>, { "aria-describedby": id }) : children;
  return (
    <div className={wide ? "field wide" : "field"}>
      <label><span>{label}</span> {field}</label>
      {hint && <small id={id}>{hint}</small>}
    </div>
  );
}

/** A road sign: a coloured board with its painted border. Green is money, yellow is late, white is everything else. */
export function Sign({ tone, className = "", label, children }: { tone: "green" | "yellow" | "white"; className?: string; label?: string; children: ReactNode }) {
  return <section className={`sign sign-${tone} ${className}`} aria-label={label}><div>{children}</div></section>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Pager({ page, size, total, href }: { page: number; size: number; total: number; href: (page: number) => string }) {
  const last = Math.max(1, Math.ceil(total / size));
  if (last === 1) return null;
  return (
    <nav aria-label="Pages" className="pager">
      {page > 1 && <Link className="btn" href={href(page - 1)} rel="prev">Previous</Link>}
      <span>Page {page} of {last}</span>
      {page < last && <Link className="btn" href={href(page + 1)} rel="next">Next</Link>}
    </nav>
  );
}

/** Keeps the parameters that are set. */
export const address = (path: string, values: Record<string, string | number | undefined>): string => {
  const query = new URLSearchParams(Object.entries(values).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]])));
  return query.size ? `${path}?${query}` : path;
};
