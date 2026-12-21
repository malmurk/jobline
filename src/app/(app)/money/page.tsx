import Link from "next/link";
import { AGE_BUCKETS, AGE_LABELS } from "@/domain/ledger";
import { formatMoney } from "@/domain/money";
import { address, Empty, Pager, Sign } from "@/views/parts";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../load";

export const metadata = { title: "Money" };

export default async function MoneyPage({ searchParams }: { searchParams: Search }) {
  const page = pageOf((await readSearch(searchParams)).page);
  const [me, view] = await Promise.all([load("me", {}), load("money.overview", { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  const money = (cents: number) => formatMoney(cents, me.currency);
  const { totals } = view;
  const oldest = Math.max(1, ...AGE_BUCKETS.map((b) => view.ages[b]));
  return (
    <>
      <div className="page-head"><h1>Money</h1><nav aria-label="Money" className="sub-nav"><Link href="/money" aria-current="page">Who owes</Link><Link href="/money/invoices">All invoices</Link><Link href="/money/payments">All payments</Link></nav><a className="link" href="/api/export?list=money" download>Export who owes to XLSX</a></div>
      <div className="signs money-signs">
        <Sign tone="green" className="money-sign" label="Money on all jobs">
          <dl className="miles">
            <div><dt>Invoiced</dt><dd data-money="Invoiced">{money(totals.invoicedCents)}</dd></div>
            <div><dt>Paid</dt><dd data-money="Paid">{money(totals.paidCents)}</dd></div>
            <div className="big"><dt>Still owed</dt><dd data-money="Owed">{money(totals.owedCents)}</dd></div>
            {totals.aheadCents > 0 && <div className="small"><dt>Paid ahead</dt><dd data-money="Paid ahead">{money(totals.aheadCents)}</dd></div>}
            <div className="small"><dt>Approved, still to invoice</dt><dd data-money="Approved, still to invoice">{money(totals.toInvoiceCents)}</dd></div>
          </dl>
        </Sign>
        <Sign tone={totals.overdueCents ? "yellow" : "white"} className="overdue-sign" label="Owed by age">
          <h2><b data-money="Overdue">{money(totals.overdueCents)}</b> {totals.overdueCents ? "is past its pay-by date" : "overdue. Everybody pays on time"}</h2>
          <dl className="ages">
            {AGE_BUCKETS.map((b) => (
              <div key={b} data-age={b}><dt>{AGE_LABELS[b]}</dt><dd><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect width={(100 * view.ages[b]) / oldest} height="10" /></svg><span>{money(view.ages[b])}</span></dd></div>
            ))}
          </dl>
        </Sign>
      </div>
      <h2 className="table-title">Owed by customer</h2>
      {view.customerCount === 0 ? <Empty>Nobody owes anything.</Empty> : (
        <table className="stack sheet-table ages-table">
          <thead><tr><th scope="col">Customer</th><th scope="col" className="n">Jobs</th><th scope="col" className="n">Owed</th><th scope="col" className="n">Overdue</th>{AGE_BUCKETS.map((b) => <th key={b} scope="col" className="n">{AGE_LABELS[b]}</th>)}</tr></thead>
          <tbody>
            {view.customers.map((c) => (
              <tr key={c.customerId}>
                <th scope="row" className="lead-cell"><Link prefetch={false} href={`/jobs?customerId=${c.customerId}`}>{c.customerName}</Link></th><td className="n" data-label="Jobs">{c.jobs}</td><td className="n" data-label="Owed"><b>{money(c.owedCents)}</b></td>
                <td className="n" data-label="Overdue">{c.overdueCents > 0 && <mark>{money(c.overdueCents)}</mark>}</td>
                {AGE_BUCKETS.map((b) => <td key={b} className="n" data-label={AGE_LABELS[b]}>{c.ages[b] ? money(c.ages[b]) : ""}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager page={page} size={PAGE_SIZE} total={view.customerCount} href={(n) => address("/money", { page: n })} />
    </>
  );
}
