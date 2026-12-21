import Link from "next/link";
import { STAGE_LABELS, STAGES } from "@/domain/stages";
import { formatMoney } from "@/domain/money";
import { FilterBar } from "@/views/board";
import { countOf, dueWords, formatDay } from "@/client/format";
import { address, Empty, Pager } from "@/views/parts";
import { jobFiltersFrom, load, PAGE_SIZE, pageOf, readSearch, type Search } from "../../load";

export const metadata = { title: "Jobs" };

export default async function JobsPage({ searchParams }: { searchParams: Search }) {
  const search = await readSearch(searchParams);
  const page = pageOf(search.page);
  const stage = STAGES.find((s) => s === search.stage);
  const me = await load("me", {});
  const crew = me.role === "crew";
  const [list, staff] = await Promise.all([
    load("jobs.list", { ...jobFiltersFrom(search), stage: stage ?? null, sort: stage || search.late === "true" ? "due" : "newest", limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }), crew ? [] : load("staff.list", {}),
  ]);
  const { page: _, ...filters } = search;
  return (
    <>
      <div className="page-head"><h1>Jobs</h1><p role="status">{countOf(list.total, "job")}</p></div>
      <FilterBar key={stage ?? "all"} filters={search} staff={staff} stage={stage ?? ""}><a className="link" href={address("/api/export", { ...filters, list: "jobs" })} download>Export to XLSX</a></FilterBar>
      {list.total === 0 ? <Empty>No job matches. Try fewer words or another stage.</Empty> : <table className="stack sheet-table">
        <thead><tr><th scope="col">Job</th><th scope="col">Customer</th><th scope="col">Stage</th><th scope="col">Due</th>{!crew && <><th scope="col" className="n">Agreed</th><th scope="col" className="n">Owed</th></>}</tr></thead>
        <tbody>
          {list.jobs.map((j) => (
            <tr key={j.id} data-late={j.late || undefined}>
              <th scope="row" className="lead-cell"><Link href={`/jobs/${j.id}`} prefetch={false}>{j.number} {j.title}</Link></th><td data-label="Customer">{j.customerName}</td>
              <td data-label="Stage">{STAGE_LABELS[j.stage]}{j.outcome === "lost" && ", lost"}</td><td data-label="Due"><span>{formatDay(j.dueOn)}{j.late && <strong>, {dueWords(j, me.today)}</strong>}</span></td>
              {j.money && <><td className="n" data-label="Agreed">{formatMoney(j.money.agreedCents, me.currency)}</td><td className="n" data-label="Owed">{j.money.owedCents ? <b>{formatMoney(j.money.owedCents, me.currency)}</b> : ""}</td></>}
            </tr>
          ))}
        </tbody>
      </table>}
      <Pager page={page} size={PAGE_SIZE} total={list.total} href={(n) => address("/jobs", { ...filters, page: n })} />
    </>
  );
}
