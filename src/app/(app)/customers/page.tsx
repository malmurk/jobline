import { countOf } from "@/client/format";
import { address, Empty, Pager } from "@/views/parts";
import { CustomerRow } from "@/views/people";
import { load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../load";

export const metadata = { title: "Customers" };

export default async function CustomersPage({ searchParams }: { searchParams: Search }) {
  const { search = "", page: p } = await readSearch(searchParams);
  const page = pageOf(p);
  const [me, list] = await Promise.all([load("me", {}), load("customers.list", { search, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })]);
  return (
    <>
      <div className="page-head"><h1>Customers</h1><p role="status">{countOf(list.total, "customer")}</p></div>
      <form method="get" role="search" className="filters"><label className="grow"><span className="vh">Search</span><input type="search" name="search" defaultValue={search} maxLength={100} placeholder="Find a customer" /></label><button className="btn">Show</button>{search && <a className="link" href="/customers">Clear</a>}<span className="tools"><a className="link" href="/api/export?list=customers" download>Export to XLSX</a></span></form>
      {list.total === 0 ? <Empty>No customer has that in the name. Try fewer letters.</Empty> : <table className="stack sheet-table">
        <thead><tr><th scope="col">Name</th><th scope="col">Contact</th><th scope="col">Email</th><th scope="col">Phone</th><th scope="col" className="n">Jobs</th><th scope="col" className="n">Invoiced</th><th scope="col" className="n">Owed</th><th scope="col"><span className="vh">Actions</span></th></tr></thead>
        <tbody>{list.customers.map((c) => <CustomerRow key={c.id} customer={c} currency={me.currency} />)}</tbody>
      </table>}
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/customers", { search, page: n })} />
    </>
  );
}
