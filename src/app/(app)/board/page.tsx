import { cookies } from "next/headers";
import { jobFiltersFrom, load, readSearch, type Search } from "../../load";
import { Board, FilterBar } from "@/views/board";
import { DENSITY_COOKIE } from "@/views/density";
import { DensitySwitch } from "@/views/frame";
import { address } from "@/views/parts";
import { LateSign, MoneySign, TodaySign } from "@/views/signs";

export const metadata = { title: "Board" };

export default async function BoardPage({ searchParams }: { searchParams: Search }) {
  const search = await readSearch(searchParams);
  const me = await load("me", {});
  const crew = me.role === "crew";
  const [board, staff, late, money, jar] = await Promise.all([
    load("jobs.board", jobFiltersFrom(search)), crew ? [] : load("staff.list", {}),
    load("jobs.list", { late: true, limit: 8 }), crew ? null : load("money.overview", { limit: 1 }), cookies(),
  ]);
  const compact = jar.get(DENSITY_COOKIE)?.value === "compact";
  return (
    <>
      <h1 className="vh">Board</h1>
      <div className="signs">
        {money ? <MoneySign totals={money.totals} currency={me.currency} /> : <TodaySign jobs={board.columns.flatMap((c) => c.jobs)} today={board.today} />}
        <LateSign jobs={late.jobs} total={late.total} today={board.today} crew={crew} />
      </div>
      <FilterBar filters={search} staff={staff}>
        <DensitySwitch compact={compact} />
        <a className="link" href={address("/api/export", { ...search, list: "jobs" })} download>Export to XLSX</a>
      </FilterBar>
      <Board board={board} currency={me.currency} crew={crew} filters={search} compact={compact} />
    </>
  );
}
