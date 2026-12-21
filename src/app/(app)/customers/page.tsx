import { address, Pager } from "@/views/parts";
import { CustomerRow } from "@/views/people";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../load";

export const metadata = { title: "Customers" };

export default async function CustomersPage({ searchParams }: { searchParams: Search }) {
  const { search = "", page: p } = await readSearch(searchParams);
  const page = pageOf(p);
  const [me, list] = await Promise.all([load("me", {}), load("customers.list", { search, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  return (
    <>
      <h1>Customers</h1>
      <form method="get" role="search"><label>Search <input type="search" name="search" defaultValue={search} maxLength={100} /></label> <button>Show</button> <a href="/api/export?list=customers" download>Export to XLSX</a></form>
      <p role="status">{list.total} customers</p>
      <table>
        <thead><tr><th scope="col">Name</th><th scope="col">Contact</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col">Jobs</th><th scope="col">Invoiced</th><th scope="col">Owed</th><th scope="col">Actions</th></tr></thead>
        <tbody>{list.customers.map((c) => <CustomerRow key={c.id} customer={c} currency={me.currency} />)}</tbody>
      </table>
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/customers", { search, page: n })} />
    </>
  );
}
