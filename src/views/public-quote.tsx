"use client";
import { run, useTask } from "@/client/api";
import { formatDay, formText } from "@/client/format";
import { formatMoney } from "@/domain/money";
import type { ActionResult } from "@/server/actions";
import { Field, Problem } from "./parts";
import { LinesTable, TotalsTable } from "./quote";

/** What the customer sees behind the approval link. No sign in, nothing about other jobs. */
export function PublicQuote({ view, token, currency }: { view: ActionResult<"public.quote">; token: string; currency: string }) {
  const { busy, error, start } = useTask();
  const { quote, job, company } = view;
  const deposit = quote.totals.depositCents;
  return (
    <main className="public">
      <header>
        <p className="company"><b>{company.name}</b><span>{company.address}</span></p>
        <a className="btn" href={`/api/public/quote-pdf?token=${token}`} download>Download as PDF</a>
      </header>
      <div className="public-cols">
        <div className="sheet">
          <h1>Quote {job.number}, version {quote.version}</h1>
          <p className="for">For <b>{job.customerName}</b>: {job.title}</p>
          <LinesTable items={quote.items} totals={quote.totals} currency={currency} />
          <TotalsTable totals={quote.totals} depositBp={quote.depositBp} currency={currency} />
          {quote.message && <p className="message">{quote.message}</p>}
        </div>
        <aside>
          {quote.status === "approved" && (
            <section className="sign sign-green"><div>
              <h2>Approved</h2>
              <p role="status">Approved{quote.decidedBy && ` by ${quote.decidedBy}`}. Thank you.</p>
              <p>{company.name} can now start{deposit > 0 ? `, and will send an invoice for the deposit of ${formatMoney(deposit, currency)}` : ""}.</p>
            </div></section>
          )}
          {quote.status === "declined" && <section className="sign sign-white"><div><h2>Declined</h2><p role="status">Declined{quote.decidedBy && ` by ${quote.decidedBy}`}.</p></div></section>}
          {view.newerVersion && <section className="sign sign-white"><div><h2>There is a newer version</h2><p>There is a newer version of this quote. Ask for the new link.</p></div></section>}
          {quote.status === "sent" && !view.canDecide && !view.newerVersion && <section className="sign sign-white"><div><h2>No longer valid</h2><p>This quote was valid until {formatDay(quote.validUntil)}. Ask for a new one.</p></div></section>}
          {view.canDecide && (
            <form className="decide" onSubmit={(e) => {
              e.preventDefault();
              const approve = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value !== "no";
              const name = formText(new FormData(e.currentTarget), "name");
              void start(() => run("public.decide", { token, approve, name }));
            }}>
              <h2>Your answer</h2>
              <p>{deposit > 0 ? `Work starts after a deposit of ${formatMoney(deposit, currency)}. ` : ""}Valid until {formatDay(quote.validUntil)}.</p>
              <Field label="Your name"><input name="name" required maxLength={200} autoComplete="name" /></Field>
              <button className="btn main big" value="yes" disabled={busy}>Approve this quote</button>
              <button className="btn" value="no" disabled={busy}>Decline</button>
              <Problem error={error} />
            </form>
          )}
        </aside>
      </div>
    </main>
  );
}
