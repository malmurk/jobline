"use client";
import { run, useTask } from "@/client/api";
import { formText } from "@/client/format";
import type { ActionResult } from "@/server/actions";
import { Field, Problem } from "./parts";
import { LinesTable, TotalsTable } from "./quote";

/** What the customer sees behind the approval link. No sign in, nothing about other jobs. */
export function PublicQuote({ view, token, currency }: { view: ActionResult<"public.quote">; token: string; currency: string }) {
  const { busy, error, start } = useTask();
  const { quote, job, company } = view;
  return (
    <main>
      <h1>Quote {job.number}, version {quote.version}</h1>
      <p>From {company.name}, {company.address}</p>
      <p>For {job.customerName}: {job.title}</p>
      <LinesTable items={quote.items} totals={quote.totals} currency={currency} />
      <TotalsTable totals={quote.totals} depositBp={quote.depositBp} currency={currency} />
      {quote.message && <p>{quote.message}</p>}
      <p><a href={`/api/public/quote-pdf?token=${token}`} download>Download as PDF</a></p>
      {quote.status === "approved" && <p role="status">Approved{quote.decidedBy && ` by ${quote.decidedBy}`}. Thank you.</p>}
      {quote.status === "declined" && <p role="status">Declined{quote.decidedBy && ` by ${quote.decidedBy}`}.</p>}
      {view.newerVersion && <p>There is a newer version of this quote. Ask for the new link.</p>}
      {quote.status === "sent" && !view.canDecide && <p>This quote was valid until {quote.validUntil}. Ask for a new one.</p>}
      {view.canDecide && (
        <form onSubmit={(e) => {
          e.preventDefault();
          const approve = ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value !== "no";
          const name = formText(new FormData(e.currentTarget), "name");
          void start(() => run("public.decide", { token, approve, name }));
        }}>
          <p>Valid until {quote.validUntil}.</p>
          <Field label="Your name"><input name="name" required maxLength={200} autoComplete="name" /></Field>
          <button value="yes" disabled={busy}>Approve this quote</button> <button value="no" disabled={busy}>Decline</button>
          <Problem error={error} />
        </form>
      )}
    </main>
  );
}
