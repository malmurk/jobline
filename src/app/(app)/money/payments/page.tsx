import Link from "next/link";
import { formatMoney } from "@/domain/money";
import { address, Pager } from "@/views/parts";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../../load";

export const metadata = { title: "Payments" };

export default async function PaymentsPage({ searchParams }: { searchParams: Search }) {
  const page = pageOf((await readSearch(searchParams)).page);
  const [me, list] = await Promise.all([load("me", {}), load("payments.list", { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  return (
    <>
      <h1>Payments</h1>
      <p><Link href="/money">Money</Link> <a href="/api/export?list=payments" download>Export to XLSX</a></p>
      <table>
        <thead><tr><th scope="col">Date</th><th scope="col">Kind</th><th scope="col">Customer</th><th scope="col">Job</th><th scope="col">Method</th><th scope="col">Reference</th><th scope="col">Amount</th></tr></thead>
        <tbody>
          {list.payments.map((p) => (
            <tr key={p.id}>
              <td>{p.paidOn}</td><td>{p.kind === "refund" ? "Refund" : "Payment"}</td><td>{p.customerName}</td><td><Link href={`/jobs/${p.jobId}`}>{p.jobNumber} {p.jobTitle}</Link></td>
              <td>{p.method}</td><td>{p.reference}</td><td>{formatMoney(p.kind === "refund" ? -p.amountCents : p.amountCents, me.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/money/payments", { page: n })} />
    </>
  );
}
