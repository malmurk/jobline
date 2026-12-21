"use client";
import { useState } from "react";
import { ApiError, run, useTask } from "@/client/api";
import { centsToText, formText, quantityToText, rateToText, textToCents, textToQuantity, textToRate } from "@/client/format";
import { compareVersions, type Fields } from "@/domain/conflict";
import { formatMoney, formatQuantity, formatRate } from "@/domain/money";
import { quoteTotals, type DiscountKind, type QuoteTotals } from "@/domain/quote";
import type { ActionInput } from "@/server/actions";
import type { QuoteItem } from "@/server/jobs/quote-data";
import { ConflictTable, type Conflict } from "./conflict";
import type { JobView } from "./job";
import { CREW_READS, Field, Problem } from "./parts";

type Office = NonNullable<JobView["office"]>;
type Quote = Office["quotes"][number];
type Draft = ActionInput<"quotes.save">["draft"];

const draftOf = (q: Quote): Draft => ({
  items: q.items, discountKind: q.discountKind, discountValue: q.discountValue, depositBp: q.depositBp, validUntil: q.validUntil, message: q.message,
});

export function TotalsTable({ totals, depositBp, currency }: { totals: QuoteTotals; depositBp: number; currency: string }) {
  const money = (cents: number) => formatMoney(cents, currency);
  return (
    <table>
      <tbody>
        <tr><th scope="row">Subtotal</th><td>{money(totals.subtotalCents)}</td></tr>
        {totals.discountCents > 0 && <tr><th scope="row">Discount</th><td>{money(-totals.discountCents)}</td></tr>}
        {totals.rates.map((r) => <tr key={r.taxBp}><th scope="row">Tax {formatRate(r.taxBp)} on {money(r.netCents)}</th><td>{money(r.taxCents)}</td></tr>)}
        <tr><th scope="row">Total</th><td><strong>{money(totals.totalCents)}</strong></td></tr>
        {totals.depositCents > 0 && <tr><th scope="row">Deposit {formatRate(depositBp)}</th><td>{money(totals.depositCents)}</td></tr>}
      </tbody>
    </table>
  );
}

export function LinesTable({ items, totals, currency }: { items: readonly QuoteItem[]; totals: QuoteTotals; currency: string }) {
  return (
    <table>
      <thead><tr><th scope="col">Description</th><th scope="col">Quantity</th><th scope="col">Unit</th><th scope="col">Price</th><th scope="col">Tax</th><th scope="col">Net</th></tr></thead>
      <tbody>
        {items.map((l, i) => (
          <tr key={i}>
            <td>{l.description}</td><td>{formatQuantity(l.quantityMilli)}</td><td>{l.unit}</td><td>{formatMoney(l.unitPriceCents, currency)}</td>
            <td>{formatRate(l.taxBp)}</td><td>{formatMoney(totals.lines[i]!.netCents, currency)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Quotes({ jobId, quotes, currency, defaultTaxBp }: { jobId: string; quotes: Quote[]; currency: string; defaultTaxBp: number }) {
  const { busy, error, start } = useTask();
  const hasDraft = quotes.some((q) => q.status === "draft");
  return (
    <section aria-labelledby="quotes">
      <h2 id="quotes">Quotes</h2>
      {!hasDraft && <button type="button" disabled={busy} onClick={() => void start(() => run("quotes.create", { jobId }))}>{quotes.length ? "New version" : "Write a quote"}</button>}
      <Problem error={error} />
      {quotes.map((q) => (
        <article key={q.id} aria-label={`Quote version ${q.version}`}>
          <h3>Version {q.version}, {q.status}{q.decidedBy && ` by ${q.decidedBy}`}</h3>
          {q.status === "draft" ? <DraftEditor quote={q} currency={currency} defaultTaxBp={defaultTaxBp} /> : (
            <>
              <LinesTable items={q.items} totals={q.totals} currency={currency} />
              <TotalsTable totals={q.totals} depositBp={q.depositBp} currency={currency} />
              {q.status === "sent" && <Sent quote={q} />}
            </>
          )}
          <p><a href={`/api/quotes/${q.id}/pdf`} download>PDF of version {q.version}</a></p>
        </article>
      ))}
    </section>
  );
}

function Sent({ quote }: { quote: Quote }) {
  const { busy, error, start } = useTask();
  const [link, setLink] = useState("");
  return (
    <>
      <p>Valid until {quote.validUntil}. <button type="button" disabled={busy} onClick={() => void start(() => run("quotes.link", { quoteId: quote.id }), (r) => setLink(window.location.origin + r.path))}>Show the link for the customer</button></p>
      {link && <p><label>Approval link <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></label> <a href={link}>Open it</a></p>}
      <form onSubmit={(e) => {
        e.preventDefault();
        const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const by = formText(new FormData(e.currentTarget), "by");
        void start(() => run("quotes.recordDecision", { quoteId: quote.id, approve: submitter?.value === "yes", by }));
      }}>
        <Field label="Answer given by phone or in person, by"><input name="by" required maxLength={200} /></Field>
        <button value="yes" disabled={busy}>Record approved</button> <button value="no" disabled={busy}>Record declined</button>
      </form>
      <Problem error={error} />
    </>
  );
}

interface TypedLine {
  key: number;
  description: string;
  quantity: string;
  unit: string;
  price: string;
  tax: string;
}
interface Typed {
  lines: TypedLine[];
  discountKind: DiscountKind;
  discount: string;
  deposit: string;
  validUntil: string;
  message: string;
}

const typedFrom = (d: Draft): Typed => ({
  lines: d.items.map((i, key) => ({ key, description: i.description, quantity: quantityToText(i.quantityMilli), unit: i.unit ?? "", price: centsToText(i.unitPriceCents), tax: rateToText(i.taxBp) })),
  discountKind: d.discountKind, discount: d.discountKind === "amount" ? centsToText(d.discountValue) : rateToText(d.discountValue),
  deposit: rateToText(d.depositBp), validUntil: d.validUntil, message: d.message ?? "",
});

/** Throws with a plain sentence when something typed is not a number. */
const draftFrom = (t: Typed): Draft => ({
  items: t.lines.map((l) => ({
    description: l.description, quantityMilli: textToQuantity(l.quantity), unit: l.unit, unitPriceCents: textToCents(l.price), taxBp: textToRate(l.tax),
  })),
  discountKind: t.discountKind, discountValue: t.discountKind === "none" ? 0 : t.discountKind === "amount" ? textToCents(t.discount) : textToRate(t.discount),
  depositBp: textToRate(t.deposit), validUntil: t.validUntil, message: t.message,
});

function totalsOf(t: Typed): QuoteTotals | null {
  try {
    const d = draftFrom(t);
    return quoteTotals({ lines: d.items.map((i) => ({ ...i, unit: i.unit ?? "" })), discountKind: d.discountKind, discountValue: d.discountValue, depositBp: d.depositBp });
  } catch {
    return null;
  }
}

function DraftEditor({ quote, currency, defaultTaxBp }: { quote: Quote; currency: string; defaultTaxBp: number }) {
  const { busy, error, start, clear } = useTask();
  const [opened, setOpened] = useState({ draft: draftOf(quote), lockVersion: quote.lockVersion });
  const [typed, setTyped] = useState(() => typedFrom(opened.draft));
  const [conflict, setConflict] = useState<{ conflict: Conflict; theirs: Draft; yours: Draft; lockVersion: number } | null>(null);
  const [said, setSaid] = useState("");
  const change = (part: Partial<Typed>) => { setSaid(""); setTyped({ ...typed, ...part }); };
  const line = (key: number, part: Partial<TypedLine>) => change({ lines: typed.lines.map((l) => (l.key === key ? { ...l, ...part } : l)) });
  const load = (draft: Draft, lockVersion: number) => { setOpened({ draft, lockVersion }); setTyped(typedFrom(draft)); setConflict(null); clear(); };

  const save = async (draft: Draft, lockVersion: number) => {
    const result = await run("quotes.save", { quoteId: quote.id, lockVersion, draft }).catch((e: unknown) => {
      if (e instanceof ApiError && e.code === "changed_by_someone_else") {
        const d = e.details as { lockVersion: number; theirs: Draft };
        const fields = compareVersions(opened.draft as unknown as Fields, d.theirs as unknown as Fields, draft as unknown as Fields);
        setConflict({ conflict: { by: null, fields }, theirs: d.theirs, yours: draft, lockVersion: d.lockVersion });
      }
      throw e;
    });
    load(draft, result.lockVersion);
    return result;
  };

  if (conflict) {
    const show = (field: string, value: unknown): string => {
      if (field === "items") return (value as QuoteItem[]).map((i) => `${i.description}, ${formatQuantity(i.quantityMilli)} ${i.unit} at ${formatMoney(i.unitPriceCents, currency)}, tax ${formatRate(i.taxBp)}`).join("; ");
      return field === "depositBp" ? formatRate(value as number) : String(value ?? "");
    };
    return (
      <>
        <ConflictTable key={conflict.lockVersion} conflict={conflict.conflict} show={show} busy={busy} onDrop={() => load(conflict.theirs, conflict.lockVersion)} onSave={(yours) => {
          const chosen = { ...conflict.theirs, ...Object.fromEntries(yours.map((f) => [f, conflict.yours[f as keyof Draft]])) } as Draft;
          void start(() => save(chosen, conflict.lockVersion), () => setSaid("Saved."));
        }} />
        <Problem error={error?.code === "changed_by_someone_else" ? null : error} />
      </>
    );
  }
  const totals = totalsOf(typed);
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const send = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "send";
      void start(async () => {
        await save(draftFrom(typed), opened.lockVersion);
        if (send) await run("quotes.send", { quoteId: quote.id });
      }, () => setSaid("Saved."));
    }}>
      <table>
        <caption>Lines. {CREW_READS.replace("this", "the descriptions").replace("here", "in them")}</caption>
        <thead><tr><th scope="col">Description</th><th scope="col">Quantity</th><th scope="col">Unit</th><th scope="col">Price without tax</th><th scope="col">Tax %</th><th scope="col">Net</th><th scope="col">Remove</th></tr></thead>
        <tbody>
          {typed.lines.map((l, i) => (
            <tr key={l.key}>
              <td><input aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => line(l.key, { description: e.target.value })} required maxLength={500} /></td>
              <td><input aria-label={`Line ${i + 1} quantity`} value={l.quantity} inputMode="decimal" onChange={(e) => line(l.key, { quantity: e.target.value })} required /></td>
              <td><input aria-label={`Line ${i + 1} unit`} value={l.unit} onChange={(e) => line(l.key, { unit: e.target.value })} maxLength={20} /></td>
              <td><input aria-label={`Line ${i + 1} price`} value={l.price} inputMode="decimal" onChange={(e) => line(l.key, { price: e.target.value })} required /></td>
              <td><input aria-label={`Line ${i + 1} tax`} value={l.tax} inputMode="decimal" onChange={(e) => line(l.key, { tax: e.target.value })} required /></td>
              <td>{totals ? formatMoney(totals.lines[i]!.netCents, currency) : ""}</td>
              <td><button type="button" onClick={() => change({ lines: typed.lines.filter((x) => x.key !== l.key) })}>Remove line {i + 1}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" onClick={() => change({ lines: [...typed.lines, { key: Math.max(-1, ...typed.lines.map((l) => l.key)) + 1, description: "", quantity: "1", unit: "pc", price: "", tax: rateToText(defaultTaxBp) }] })}>Add a line</button>
      <Field label="Discount">
        <select value={typed.discountKind} onChange={(e) => change({ discountKind: e.target.value as DiscountKind, discount: "0" })}>
          <option value="none">None</option><option value="percent">Percent</option><option value="amount">Amount</option>
        </select>
      </Field>
      {typed.discountKind !== "none" && <Field label={typed.discountKind === "percent" ? "Discount %" : "Discount amount without tax"}><input value={typed.discount} inputMode="decimal" onChange={(e) => change({ discount: e.target.value })} /></Field>}
      <Field label="Deposit %"><input value={typed.deposit} inputMode="decimal" onChange={(e) => change({ deposit: e.target.value })} required /></Field>
      <Field label="Valid until"><input type="date" value={typed.validUntil} onChange={(e) => change({ validUntil: e.target.value })} required /></Field>
      <Field label="Message to the customer"><textarea value={typed.message} onChange={(e) => change({ message: e.target.value })} maxLength={2000} /></Field>
      {totals ? <TotalsTable totals={totals} depositBp={textToRate(typed.deposit)} currency={currency} /> : <p>Fill in every number to see the total.</p>}
      <button value="save" disabled={busy}>Save draft</button> <button value="send" disabled={busy || typed.lines.length === 0}>Save and get the approval link</button>
      <p><small>Nothing is mailed. You get a link to give to the customer, and this version can no longer be edited.</small></p>
      <p role="status">{said}</p>
      <Problem error={error} />
    </form>
  );
}
