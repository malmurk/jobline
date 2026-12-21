import Link from "next/link";
import { STAGE_LABELS, STAGES } from "@/domain/stages";
import { formatMoney } from "@/domain/money";
import { FilterBar } from "@/views/board";
import { address, Pager } from "@/views/parts";
import { jobFiltersFrom, load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../load";

export const metadata = { title: "Jobs" };

export default async function JobsPage({ searchParams }: { searchParams: Search }) {
  const search = await readSearch(searchParams);
  const page = pageOf(search.page);
  const stage = STAGES.find((s) => s === search.stage);
  const me = await load("me", {});
  const crew = me.role === "crew";
  const [list, staff] = await Promise.all([
    load("jobs.list", { ...jobFiltersFrom(search), stage: stage ?? null, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }), crew ? [] : load("staff.list", {}),
  ]);
  const { page: _, ...filters } = search;
  return (
    <>
      <h1>Jobs</h1>
      <FilterBar key={stage ?? "all"} filters={search} staff={staff} stage={stage ?? ""}><a href={address("/api/export", { ...filters, list: "jobs" })} download>Export to XLSX</a></FilterBar>
      <p role="status">{list.total} {list.total === 1 ? "job" : "jobs"}</p>
      <table>
        <thead><tr><th scope="col">Job</th><th scope="col">Customer</th><th scope="col">Stage</th><th scope="col">Due</th>{!crew && <><th scope="col">Agreed</th><th scope="col">Owed</th></>}</tr></thead>
        <tbody>
          {list.jobs.map((j) => (
            <tr key={j.id}>
              <th scope="row"><Link href={`/jobs/${j.id}`}>{j.number} {j.title}</Link></th><td>{j.customerName}</td>
              <td>{STAGE_LABELS[j.stage]}{j.outcome === "lost" && ", lost"}</td><td>{j.dueOn}{j.late && <strong> Late</strong>}</td>
              {j.money && <><td>{formatMoney(j.money.agreedCents, me.currency)}</td><td>{formatMoney(j.money.owedCents, me.currency)}</td></>}
            </tr>
          ))}
        </tbody>
      </table>
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/jobs", { ...filters, page: n })} />
    </>
  );
}
