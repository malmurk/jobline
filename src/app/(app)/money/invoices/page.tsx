import Link from "next/link";
import { formatMoney } from "@/domain/money";
import { KIND_NAMES } from "@/domain/ledger";
import { formatDay } from "@/client/format";
import { address, Empty, Pager } from "@/views/parts";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../../load";

export const metadata = { title: "Invoices" };

export default async function InvoicesPage({ searchParams }: { searchParams: Search }) {
  const page = pageOf((await readSearch(searchParams)).page);
  const [me, list] = await Promise.all([load("me", {}), load("invoices.list", { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  return (
    <>
      <div className="page-head"><h1>Invoices</h1><nav aria-label="Money" className="sub-nav"><Link href="/money">Who owes</Link><Link href="/money/invoices" aria-current="page">All invoices</Link><Link href="/money/payments">All payments</Link></nav><a className="link" href="/api/export?list=invoices" download>Export to XLSX</a></div>
      {list.total === 0 ? <Empty>No invoices yet.</Empty> : <table className="stack sheet-table">
        <thead><tr><th scope="col">Number</th><th scope="col">Kind</th><th scope="col">Customer</th><th scope="col">Job</th><th scope="col">Issued</th><th scope="col">Pay by</th><th scope="col" className="n">Total</th></tr></thead>
        <tbody>
          {list.invoices.map((i) => (
            <tr key={i.id}>
              <th scope="row" className="lead-cell"><a href={`/api/invoices/${i.id}/pdf`} download>{i.number}</a></th><td data-label="Kind">{KIND_NAMES[i.kind]}</td><td data-label="Customer">{i.customerName}</td>
              <td data-label="Job"><Link prefetch={false} href={`/jobs/${i.jobId}`}>{i.jobTitle}</Link></td><td data-label="Issued">{formatDay(i.issuedOn)}</td><td data-label="Pay by">{i.kind === "credit_note" ? "" : formatDay(i.dueOn)}</td>
              <td className="n" data-label="Total">{formatMoney(i.kind === "credit_note" ? -i.totalCents : i.totalCents, me.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>}
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/money/invoices", { page: n })} />
    </>
  );
}
