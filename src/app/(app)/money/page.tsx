import Link from "next/link";
import { AGE_BUCKETS, AGE_LABELS } from "@/domain/ledger";
import { formatMoney } from "@/domain/money";
import { address, Pager } from "@/views/parts";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../load";

export const metadata = { title: "Money" };

export default async function MoneyPage({ searchParams }: { searchParams: Search }) {
  const page = pageOf((await readSearch(searchParams)).page);
  const [me, view] = await Promise.all([load("me", {}), load("money.overview", { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  const money = (cents: number) => formatMoney(cents, me.currency);
  const { totals } = view;
  const rows = [["Invoiced", totals.invoicedCents], ["Paid", totals.paidCents], ["Owed", totals.owedCents], ["Overdue", totals.overdueCents], ["Paid ahead", totals.aheadCents], ["Approved, still to invoice", totals.toInvoiceCents]] as const;
  return (
    <>
      <h1>Money</h1>
      <p><Link href="/money/invoices">All invoices</Link> <Link href="/money/payments">All payments</Link> <a href="/api/export?list=money" download>Export who owes to XLSX</a></p>
      <dl>{rows.map(([name, cents]) => <div key={name}><dt>{name}</dt><dd data-money={name}>{money(cents)}</dd></div>)}</dl>
      <h2>Owed by age</h2>
      <dl>{AGE_BUCKETS.map((b) => <div key={b}><dt>{AGE_LABELS[b]}</dt><dd>{money(view.ages[b])}</dd></div>)}</dl>
      <h2>Owed by customer</h2>
      {view.customerCount === 0 ? <p>Nobody owes anything.</p> : (
        <table>
          <thead><tr><th scope="col">Customer</th><th scope="col">Jobs</th><th scope="col">Owed</th><th scope="col">Overdue</th>{AGE_BUCKETS.map((b) => <th key={b} scope="col">{AGE_LABELS[b]}</th>)}</tr></thead>
          <tbody>
            {view.customers.map((c) => (
              <tr key={c.customerId}>
                <th scope="row"><Link href={`/jobs?customerId=${c.customerId}`}>{c.customerName}</Link></th><td>{c.jobs}</td><td>{money(c.owedCents)}</td><td>{money(c.overdueCents)}</td>
                {AGE_BUCKETS.map((b) => <td key={b}>{c.ages[b] ? money(c.ages[b]) : ""}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Pager page={page} size={PAGE_SIZE} total={view.customerCount} href={(n) => address("/money", { page: n })} />
    </>
  );
}
