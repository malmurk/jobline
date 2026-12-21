import Link from "next/link";
import { jobFiltersFrom, load, readSearch, type Search } from "../../load";
import { Board, FilterBar } from "@/views/board";
import { address } from "@/views/parts";

export const metadata = { title: "Board" };

export default async function BoardPage({ searchParams }: { searchParams: Search }) {
  const search = await readSearch(searchParams);
  const me = await load("me", {});
  const crew = me.role === "crew";
  const [board, staff] = await Promise.all([load("jobs.board", jobFiltersFrom(search)), crew ? [] : load("staff.list", {})]);
  return (
    <>
      <h1>Board</h1>
      {!crew && <p><Link href="/jobs/new">New job</Link></p>}
      <FilterBar filters={search} staff={staff}><a href={address("/api/export", { ...search, list: "jobs" })} download>Export to XLSX</a></FilterBar>
      <Board board={board} currency={me.currency} crew={crew} filters={search} />
    </>
  );
}
