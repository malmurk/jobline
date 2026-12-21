import Link from "next/link";
import { formatMoney } from "@/domain/money";
import { formatDay } from "@/client/format";
import { address, Empty, Pager } from "@/views/parts";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../../load";

export const metadata = { title: "Payments" };

export default async function PaymentsPage({ searchParams }: { searchParams: Search }) {
  const page = pageOf((await readSearch(searchParams)).page);
  const [me, list] = await Promise.all([load("me", {}), load("payments.list", { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  return (
    <>
      <div className="page-head"><h1>Payments</h1><nav aria-label="Money" className="sub-nav"><Link href="/money">Who owes</Link><Link href="/money/invoices">All invoices</Link><Link href="/money/payments" aria-current="page">All payments</Link></nav><a className="link" href="/api/export?list=payments" download>Export to XLSX</a></div>
      {list.total === 0 ? <Empty>No payments yet.</Empty> : <table className="stack sheet-table">
        <thead><tr><th scope="col">Date</th><th scope="col">Kind</th><th scope="col">Customer</th><th scope="col">Job</th><th scope="col">Method</th><th scope="col">Reference</th><th scope="col" className="n">Amount</th></tr></thead>
        <tbody>
          {list.payments.map((p) => (
            <tr key={p.id}>
              <td className="lead-cell">{formatDay(p.paidOn)}</td><td data-label="Kind">{p.kind === "refund" ? "Refund" : "Payment"}</td><td data-label="Customer">{p.customerName}</td><td data-label="Job"><Link prefetch={false} href={`/jobs/${p.jobId}`}>{p.jobNumber} {p.jobTitle}</Link></td>
              <td data-label="Method" className="cap">{p.method}</td><td data-label="Reference">{p.reference}</td><td className="n" data-label="Amount">{formatMoney(p.kind === "refund" ? -p.amountCents : p.amountCents, me.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>}
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/money/payments", { page: n })} />
    </>
  );
}
