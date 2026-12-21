"use client";
import { useState } from "react";
import { run, useTask } from "@/client/api";
import { formText, textToCents } from "@/client/format";
import { KIND_NAMES } from "@/domain/ledger";
import { formatMoney } from "@/domain/money";
import type { JobView } from "./job";
import { Field, Problem } from "./parts";

type Office = NonNullable<JobView["office"]>;
interface Props {
  jobId: string;
  office: Office;
  currency: string;
  today: string;
}

export function JobMoney({ office: { money }, currency }: Pick<Props, "office" | "currency">) {
  const rows = [
    ["Agreed", money.agreedCents], ["Invoiced", money.invoicedCents], ["Paid", money.paidCents], ["Owed", money.owedCents],
    ["Still to invoice", money.toInvoiceCents], ...(money.aheadCents ? [["Paid ahead", money.aheadCents] as const] : []),
  ] as const;
  return (
    <section aria-labelledby="money">
      <h2 id="money">Money on this job</h2>
      <dl>{rows.map(([name, cents]) => <div key={name}><dt>{name}</dt><dd data-money={name}>{formatMoney(cents, currency)}</dd></div>)}</dl>
    </section>
  );
}

export function Invoices({ jobId, office, currency }: Props) {
  const { busy, error, start } = useTask();
  const approved = office.quotes.find((q) => q.status === "approved");
  const hasInvoice = office.invoices.some((i) => i.kind !== "credit_note");
  return (
    <section aria-labelledby="invoices">
      <h2 id="invoices">Invoices</h2>
      {!approved && <p>An invoice needs an approved quote.</p>}
      {approved && approved.totals.depositCents > 0 && !hasInvoice && (
        <button type="button" disabled={busy} onClick={() => void start(() => run("invoices.issueDeposit", { jobId }))}>Issue deposit invoice for {formatMoney(approved.totals.depositCents, currency)}</button>
      )}{" "}
      {approved && office.money.toInvoiceCents > 0 && (
        <button type="button" disabled={busy} onClick={() => void start(() => run("invoices.issueFinal", { jobId }))}>Issue final invoice for {formatMoney(office.money.toInvoiceCents, currency)}</button>
      )}
      <Problem error={error} />
      {office.invoices.length > 0 && (
        <table>
          <thead><tr><th scope="col">Number</th><th scope="col">Kind</th><th scope="col">Issued</th><th scope="col">Pay by</th><th scope="col">Total</th><th scope="col">Correct it</th></tr></thead>
          <tbody>
            {office.invoices.map((i) => (
              <tr key={i.id}>
                <td><a href={`/api/invoices/${i.id}/pdf`} download>{i.number}</a></td><td>{KIND_NAMES[i.kind]}{i.reason && `: ${i.reason}`}</td>
                <td>{i.issuedOn}</td><td>{i.kind === "credit_note" ? "" : i.dueOn}</td><td>{formatMoney(i.kind === "credit_note" ? -i.totalCents : i.totalCents, currency)}</td>
                <td>{i.kind !== "credit_note" && <Credit invoiceId={i.id} number={i.number} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Credit({ invoiceId, number }: { invoiceId: string; number: string }) {
  const { busy, error, start } = useTask();
  return (
    <details>
      <summary>Credit note for {number}</summary>
      <form onSubmit={(e) => {
        e.preventDefault();
        const element = e.currentTarget;
        const form = new FormData(element);
        const typed = formText(form, "amount");
        void start(async () => run("invoices.credit", {
          invoiceId, amountCents: typed ? textToCents(typed) : null, reason: formText(form, "reason"), rebill: form.get("rebill") === "yes",
        }), () => element.reset());
      }}>
        <Field label="Amount with tax" hint="Empty means everything that is left."><input name="amount" inputMode="decimal" /></Field>
        <Field label="Reason, printed on the credit note"><input name="reason" required maxLength={500} /></Field>
        <label><input type="radio" name="rebill" value="yes" defaultChecked /> The invoice was wrong: invoice this amount again </label>
        <label><input type="radio" name="rebill" value="no" /> The price goes down </label>
        <button disabled={busy}>Issue credit note</button>
        <Problem error={error} />
      </form>
    </details>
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
    <section aria-labelledby="payments">
      <h2 id="payments">Payments</h2>
      {/* The key empties the form once a payment has been added. */}
      <form key={office.payments.length} onChange={() => setRequestId(null)} onSubmit={(e) => { e.preventDefault(); record(new FormData(e.currentTarget), false); }}>
        <Field label="Amount"><input name="amount" inputMode="decimal" required defaultValue={owedCents ? (owedCents / 100).toFixed(2) : ""} /></Field>
        <Field label="Date"><input name="paidOn" type="date" max={today} defaultValue={today} required /></Field>
        <Field label="Method"><select name="method"><option value="bank">Bank</option><option value="card">Card</option><option value="cash">Cash</option><option value="other">Other</option></select></Field>
        <Field label="Reference"><input name="reference" maxLength={200} /></Field>
        {aheadCents > 0 && <Field label="Kind"><select name="kind"><option value="payment">Money received</option><option value="refund">Refund</option></select></Field>}
        <button disabled={busy}>Record</button>
        <Problem error={error} />
        {error?.code === "more_than_owed" && extra && <button type="button" disabled={busy} onClick={() => record(extra, true)}>Yes, record it and keep the rest as credit</button>}
      </form>
      {office.payments.length === 0 ? <p>No payments yet.</p> : (
        <table>
          <thead><tr><th scope="col">Date</th><th scope="col">Kind</th><th scope="col">Method</th><th scope="col">Reference</th><th scope="col">Amount</th></tr></thead>
          <tbody>{office.payments.map((p) => <tr key={p.id}><td>{p.paidOn}</td><td>{p.kind === "refund" ? "Refund" : "Payment"}</td><td>{p.method}</td><td>{p.reference}</td><td>{formatMoney(p.kind === "refund" ? -p.amountCents : p.amountCents, currency)}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}
