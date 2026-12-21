// The signs above the board. Green is money, yellow is late jobs and nothing else.
import Link from "next/link";
import { countOf, dueWords } from "@/client/format";
import { daysBetween } from "@/domain/dates";
import { formatMoney } from "@/domain/money";
import type { ActionResult } from "@/server/actions";
import type { JobCard } from "@/server/jobs/queries";
import { Sign } from "./parts";

export function MoneySign({ totals, currency }: { totals: ActionResult<"money.overview">["totals"]; currency: string }) {
  const money = (cents: number) => formatMoney(cents, currency);
  return (
    <Sign tone="green" className="money-sign" label="Money on all jobs">
      <dl className="miles">
        <div><dt>Invoiced</dt><dd>{money(totals.invoicedCents)}</dd></div>
        <div><dt>Paid</dt><dd>{money(totals.paidCents)}</dd></div>
        <div className="big"><dt>Still owed</dt><dd>{money(totals.owedCents)}</dd></div>
      </dl>
    </Sign>
  );
}

const SHOWN = 8;

export function LateSign({ jobs, total, today, crew }: { jobs: JobCard[]; total: number; today: string; crew: boolean }) {
  if (total === 0) {
    return <Sign tone="white" className="late-sign" label="Late jobs"><div className="lead"><h2><b>0</b>jobs late</h2><p>{crew ? "All your jobs are on time." : "Every job is on time."}</p></div></Sign>;
  }
  const shown = total > SHOWN ? jobs.slice(0, SHOWN - 1) : jobs.slice(0, SHOWN);
  return (
    <Sign tone="yellow" className="late-sign" label="Late jobs">
      <div className="lead">
        <h2><b>{total}</b>{total === 1 ? "job late" : "jobs late"}</h2>
        <ul>
          {shown.map((j) => <li key={j.id}><Link href={`/jobs/${j.id}`} prefetch={false}>{j.customerName}</Link><span>{countOf(daysBetween(j.dueOn!, today), "day")}</span></li>)}
          {/* A narrow sign has room for three names. */}
          {total > 3 && <li className={total > shown.length ? "all" : "all narrow"}><Link href="/jobs?late=true" prefetch={false}>See all {total}</Link></li>}
        </ul>
      </div>
    </Sign>
  );
}

/** For the crew, who see no money: what to work on now, in the place of the money sign. */
export function TodaySign({ jobs, today }: { jobs: JobCard[]; today: string }) {
  const open = jobs.filter((j) => j.stage !== "installed" && j.stage !== "closed" && !j.late && j.dueOn).sort((a, b) => (a.dueOn! < b.dueOn! ? -1 : 1));
  const now = open.filter((j) => j.dueOn === today);
  const shown = (now.length ? now : open).slice(0, 4);
  return (
    <Sign tone="green" className="today-sign" label="Your jobs today">
      <h2>{now.length ? "Your jobs today" : open.length ? "Nothing due today. Next up" : "Nothing else is waiting for you"}</h2>
      <ul>{shown.map((j) => <li key={j.id}><Link href={`/jobs/${j.id}`} prefetch={false}>{j.customerName}<small>{j.title}</small></Link><span>{dueWords(j, today)}</span></li>)}</ul>
    </Sign>
  );
}
