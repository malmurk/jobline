import Link from "next/link";
import { formatMoney } from "@/domain/money";
import { KIND_NAMES } from "@/domain/ledger";
import { address, Pager } from "@/views/parts";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../../load";

export const metadata = { title: "Invoices" };

export default async function InvoicesPage({ searchParams }: { searchParams: Search }) {
  const page = pageOf((await readSearch(searchParams)).page);
  const [me, list] = await Promise.all([load("me", {}), load("invoices.list", { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  return (
    <>
      <h1>Invoices</h1>
      <p><Link href="/money">Money</Link> <a href="/api/export?list=invoices" download>Export to XLSX</a></p>
      <table>
        <thead><tr><th scope="col">Number</th><th scope="col">Kind</th><th scope="col">Customer</th><th scope="col">Job</th><th scope="col">Issued</th><th scope="col">Pay by</th><th scope="col">Total</th></tr></thead>
        <tbody>
          {list.invoices.map((i) => (
            <tr key={i.id}>
              <th scope="row"><a href={`/api/invoices/${i.id}/pdf`} download>{i.number}</a></th><td>{KIND_NAMES[i.kind]}</td><td>{i.customerName}</td>
              <td><Link href={`/jobs/${i.jobId}`}>{i.jobTitle}</Link></td><td>{i.issuedOn}</td><td>{i.kind === "credit_note" ? "" : i.dueOn}</td>
              <td>{formatMoney(i.kind === "credit_note" ? -i.totalCents : i.totalCents, me.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/money/invoices", { page: n })} />
    </>
  );
}
