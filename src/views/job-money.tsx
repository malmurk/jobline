"use client";
import { Fragment, useState } from "react";
import { run, useTask } from "@/client/api";
import { formatDay, formText, textToCents } from "@/client/format";
import { KIND_NAMES } from "@/domain/ledger";
import { formatMoney } from "@/domain/money";
import type { JobView } from "./job";
import { Empty, Field, Problem } from "./parts";

type Office = NonNullable<JobView["office"]>;
interface Props {
  jobId: string;
  office: Office;
  currency: string;
  today: string;
}

export function JobMoney({ office: { money }, currency }: Pick<Props, "office" | "currency">) {
  // The large line is the one to act on, and it is never a zero.
  const large = money.owedCents > 0 ? "Owed" : money.toInvoiceCents > 0 ? "Still to invoice" : money.paidCents > 0 ? "Paid" : null;
  const lines = {
    Agreed: money.agreedCents, Invoiced: money.invoicedCents, Paid: money.paidCents, Owed: money.owedCents,
    "Still to invoice": money.toInvoiceCents, ...(money.aheadCents ? { "Paid ahead": money.aheadCents } : {}),
  };
  const settled = large === "Paid";
  const names = (Object.keys(lines) as (keyof typeof lines)[]).filter((n) => n !== large);
  const small = (name: string) => name === "Owed" || name === "Still to invoice" || name === "Paid ahead";
  const order = [...names.filter((n) => !small(n)), ...(large ? [large] : []), ...names.filter(small)] as (keyof typeof lines)[];
  return (
    <section aria-labelledby="money" className="sign sign-green job-money"><div>
      <h2 id="money" className="vh">Money on this job</h2>
      <dl className="miles">{order.map((name) => <div key={name} className={name === large ? "big" : small(name) ? "small" : undefined}><dt>{name !== large ? name : settled ? "Paid in full" : name === "Still to invoice" ? "To invoice" : name}</dt><dd data-money={name}>{formatMoney(lines[name]!, currency)}</dd></div>)}</dl>
    </div></section>
  );
}

export function Invoices({ jobId, office, currency }: Props) {
  const { busy, error, start } = useTask();
  const [crediting, setCrediting] = useState<string | null>(null);
  const approved = office.quotes.find((q) => q.status === "approved");
  const hasInvoice = office.invoices.some((i) => i.kind !== "credit_note");
  return (
    <section aria-labelledby="invoices" className="panel">
      <h2 id="invoices">Invoices</h2>
      {!approved && <Empty>An invoice needs an approved quote.</Empty>}
      <div className="actions">
      {approved && approved.totals.depositCents > 0 && !hasInvoice && (
        <button type="button" className="btn main" disabled={busy} onClick={() => void start(() => run("invoices.issueDeposit", { jobId }))}>Issue deposit invoice for {formatMoney(approved.totals.depositCents, currency)}</button>
      )}{" "}
      {approved && office.money.toInvoiceCents > 0 && (
        <button type="button" className={approved.totals.depositCents > 0 && !hasInvoice ? "btn" : "btn main"} disabled={busy} onClick={() => void start(() => run("invoices.issueFinal", { jobId }))}>Issue final invoice for {formatMoney(office.money.toInvoiceCents, currency)}</button>
      )}
      </div>
      <Problem error={error} />
      {office.invoices.length > 0 && (
        <table className="stack">
          <thead><tr><th scope="col">Number</th><th scope="col">Kind</th><th scope="col">Issued</th><th scope="col">Pay by</th><th scope="col" className="n">Total</th><th scope="col"><span className="vh">Correct it</span></th></tr></thead>
          <tbody>
            {office.invoices.map((i) => (
              <Fragment key={i.id}>
                <tr>
                  <td className="lead-cell"><a href={`/api/invoices/${i.id}/pdf`} download>{i.number}</a></td><td data-label="Kind">{KIND_NAMES[i.kind]}{i.reason && `: ${i.reason}`}</td>
                  <td data-label="Issued">{formatDay(i.issuedOn)}</td><td data-label="Pay by">{i.kind === "credit_note" ? "" : formatDay(i.dueOn)}</td><td className="n" data-label="Total">{formatMoney(i.kind === "credit_note" ? -i.totalCents : i.totalCents, currency)}</td>
                  <td className="n">{i.kind !== "credit_note" && <button type="button" className="link" aria-expanded={crediting === i.id} onClick={() => setCrediting(crediting === i.id ? null : i.id)}>Credit note<span className="vh"> for {i.number}</span></button>}</td>
                </tr>
                {crediting === i.id && <tr className="open-row"><td colSpan={6}><Credit invoiceId={i.id} number={i.number} onDone={() => setCrediting(null)} /></td></tr>}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Credit({ invoiceId, number, onDone }: { invoiceId: string; number: string; onDone: () => void }) {
  const { busy, error, start } = useTask();
  return (
      <form aria-label={`Credit note for ${number}`} className="grid-form" onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const typed = formText(form, "amount");
        void start(async () => run("invoices.credit", {
          invoiceId, amountCents: typed ? textToCents(typed) : null, reason: formText(form, "reason"), rebill: form.get("rebill") === "yes",
        }), onDone);
      }}>
        <Field label="Amount with tax" hint="Empty means everything that is left."><input name="amount" inputMode="decimal" /></Field>
        <Field label="Reason, printed on the credit note"><input name="reason" required maxLength={500} /></Field>
        <div className="wide">
          <label className="tick"><input type="radio" name="rebill" value="yes" defaultChecked /> The invoice was wrong: invoice this amount again</label>
          <label className="tick"><input type="radio" name="rebill" value="no" /> The price goes down</label>
        </div>
        <div className="actions wide"><button className="btn main" disabled={busy}>Issue credit note</button></div>
        <Problem error={error} />
      </form>
  );
}

export function Payments({ jobId, office, currency, today }: Props) {
  const { busy, error, start } = useTask();
  // One id per payment the person means to record. A double click or a retry sends the same one.
  const [requestId, setRequestId] = useState<string | null>(null);
  const [extra, setExtra] = useState<FormData | null>(null);
  const { owedCents, aheadCents } = office.money;

  const record = (form: FormData, acceptAhead: boolean) => {
    const id = requestId ?? crypto.randomUUID();
    setRequestId(id);
    setExtra(form);
    void start(async () => {
      const refund = form.get("kind") === "refund";
      const input = {
        jobId, amountCents: textToCents(formText(form, "amount")), method: formText(form, "method") as "bank", paidOn: formText(form, "paidOn"),
        reference: formText(form, "reference"), requestId: id,
      };
      return refund ? run("payments.refund", input) : run("payments.record", { ...input, acceptAhead });
    }, () => { setRequestId(null); setExtra(null); });
  };
  return (
    <section aria-labelledby="payments" className="panel">
      <h2 id="payments">Payments</h2>
      {/* The key empties the form once a payment has been added. */}
      <form key={office.payments.length} className="grid-form pay" onChange={() => setRequestId(null)} onSubmit={(e) => { e.preventDefault(); record(new FormData(e.currentTarget), false); }}>
        <Field label="Amount"><input name="amount" inputMode="decimal" required defaultValue={owedCents ? (owedCents / 100).toFixed(2) : ""} /></Field>
        <Field label="Date"><input name="paidOn" type="date" max={today} defaultValue={today} required /></Field>
        <Field label="Method"><select name="method"><option value="bank">Bank</option><option value="card">Card</option><option value="cash">Cash</option><option value="other">Other</option></select></Field>
        <Field label="Reference"><input name="reference" maxLength={200} /></Field>
        {aheadCents > 0 && <Field label="Kind"><select name="kind"><option value="payment">Money received</option><option value="refund">Refund</option></select></Field>}
        <div className="actions"><button className="btn main" disabled={busy}>Record</button></div>
        <Problem error={error} />
        {error?.code === "more_than_owed" && extra && <button type="button" className="btn wide" disabled={busy} onClick={() => record(extra, true)}>Yes, record it and keep the rest as credit</button>}
      </form>
      {office.payments.length === 0 ? <Empty>No payments yet.</Empty> : (
        <table className="stack">
          <thead><tr><th scope="col">Date</th><th scope="col">Kind</th><th scope="col">Method</th><th scope="col">Reference</th><th scope="col" className="n">Amount</th></tr></thead>
          <tbody>{office.payments.map((p) => <tr key={p.id}><td className="lead-cell">{formatDay(p.paidOn)}</td><td data-label="Kind">{p.kind === "refund" ? "Refund" : "Payment"}</td><td data-label="Method" className="cap">{p.method}</td><td data-label="Reference">{p.reference}</td><td className="n" data-label="Amount">{formatMoney(p.kind === "refund" ? -p.amountCents : p.amountCents, currency)}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}
