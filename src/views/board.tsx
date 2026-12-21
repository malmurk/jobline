"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { run, useTask } from "@/client/api";
import { countOf, dueWords } from "@/client/format";
import { formatMoney } from "@/domain/money";
import { STAGE_LABELS, STAGES, type Stage } from "@/domain/stages";
import type { ActionResult } from "@/server/actions";
import type { JobCard } from "@/server/jobs/queries";
import { Pending } from "./frame";
import { address, Problem } from "./parts";

export interface Filters {
  search?: string;
  late?: string;
  assigneeId?: string;
  customerId?: string;
}
const CARD = "application/x-jobline-card";

/** Moves a job and says what happened. Used by the board and by the job page. */
export function useMove() {
  const { busy, error, start } = useTask();
  const [said, setSaid] = useState("");
  const move = (job: Pick<JobCard, "id" | "number" | "stage">, to: Stage | "lost") => {
    setSaid("");
    const stage = to === "lost" ? "closed" : to;
    return start(
      () => run("jobs.move", { jobId: job.id, from: job.stage, to: stage, outcome: to === "lost" ? "lost" : "won" }),
      () => setSaid(`Job ${job.number} is now in ${STAGE_LABELS[stage]}${to === "lost" ? ", as lost" : ""}.`),
    );
  };
  return { busy, error, said, move };
}

/** The way to move a job without a mouse. The button shows once a stage is chosen. */
export function MoveTo({ job, crew, busy, onMove }: { job: Pick<JobCard, "id" | "number" | "stage">; crew: boolean; busy: boolean; onMove: (to: Stage | "lost") => void }) {
  const stages: readonly Stage[] = crew ? ["in_production", "ready", "installed"] : STAGES;
  return (
    <form className="move" onSubmit={(e) => {
      e.preventDefault();
      const to = new FormData(e.currentTarget).get("to");
      if (to) onMove(to as Stage | "lost");
    }}>
      <label><span className="vh">Move job {job.number} to</span>{" "}
        <select name="to" key={job.stage} defaultValue="" required>
          <option value="" disabled>Move to</option>
          {stages.filter((s) => s !== job.stage).map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
          {!crew && job.stage !== "closed" && <option value="lost">Closed, lost</option>}
        </select>
      </label>{" "}
      <button className="go" disabled={busy}>Move</button>
    </form>
  );
}

export function Board({ board, currency, crew, filters, compact }: { board: ActionResult<"jobs.board">; currency: string; crew: boolean; filters: Filters; compact: boolean }) {
  const { busy, error, said, move } = useMove();
  const jobs = new Map(board.columns.flatMap((c) => c.jobs.map((j) => [j.id, j] as const)));
  /** On a narrow screen one stage is shown at a time. It starts at the workshop, or at the first stage that has a job. */
  const [open, setOpen] = useState<Stage>(() => (["in_production", ...STAGES] as Stage[]).find((s) => board.columns.find((c) => c.stage === s)!.count > 0) ?? "enquiry");
  const [over, setOver] = useState<Stage | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  // Seven stages are wider than a phone, so the row of tabs starts at the open one.
  useEffect(() => {
    const tab = tabs.current?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (tab) tabs.current!.scrollLeft = tab.offsetLeft - 16;
  }, []);
  /** The card moves to another column, so the keyboard would lose its place. It follows the card. */
  const moved = useRef<string | null>(null);
  useEffect(() => {
    const link = moved.current && document.querySelector<HTMLElement>(`[data-job="${moved.current}"] a`);
    moved.current = null;
    if (link) link.focus();
  }, [board]);
  const total = board.columns.reduce((n, c) => n + c.count, 0);
  return (
    <>
      <div className="toast"><Problem error={error} /><p role="status">{said}</p></div>
      {total === 0 && <div className="empty"><h2>No job matches</h2><p>Try fewer words, or <Link href="/board">show the whole board</Link>.</p></div>}
      <div ref={tabs} className="stage-tabs" hidden={total === 0} role="group" aria-label="Stage to show">
        {board.columns.map((c) => <button key={c.stage} type="button" className="post" aria-pressed={c.stage === open} onClick={() => setOpen(c.stage)}>{c.label} <span>{c.count}</span></button>)}
      </div>
      <div className="board" hidden={total === 0} data-compact={compact || undefined} aria-busy={busy}>
        {board.columns.map((column) => (
          <section
            key={column.stage} aria-labelledby={`stage-${column.stage}`} data-stage={column.stage} data-open={column.stage === open || undefined} data-over={column.stage === over || undefined}
            onDragOver={(e) => { if (e.dataTransfer.types.includes(CARD)) { e.preventDefault(); if (over !== column.stage) setOver(column.stage); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
            onDrop={(e) => {
              setOver(null);
              const job = jobs.get(e.dataTransfer.getData(CARD));
              if (!job) return;
              e.preventDefault();
              if (job.stage !== column.stage) void move(job, column.stage);
            }}
          >
            <h2 id={`stage-${column.stage}`} className="post">{column.label} <span>{column.count}</span></h2>
            {column.stage === "closed" ? (
              <p className="more">{column.count === 0 ? "No closed jobs." : <Link href={address("/jobs", { ...filters, stage: "closed" })} prefetch={false}>See {countOf(column.count, "closed job")}</Link>}</p>
            ) : (
              <>
                {column.count === 0 && <p className="none">No jobs here</p>}
                <ul className="cards">
                  {column.jobs.map((job) => (
                    <li key={job.id} className="job" data-job={job.id} data-late={job.late || undefined} data-owed={(job.stage === "installed" && !!job.money?.owedCents) || undefined} draggable
                      onDragStart={(e) => { e.dataTransfer.setData(CARD, job.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => setOver(null)}>
                      <Card job={job} currency={currency} today={board.today} compact={compact} />
                      <MoveTo job={job} crew={crew} busy={busy} onMove={(to) => { moved.current = job.id; void move(job, to).then((ok) => { if (!ok) moved.current = null; }); }} />
                    </li>
                  ))}
                </ul>
                {column.count > column.jobs.length && <p className="more"><Link href={address("/jobs", { ...filters, stage: column.stage })} prefetch={false}>All {column.count} in {column.label}</Link></p>}
              </>
            )}
          </section>
        ))}
      </div>
    </>
  );
}

/** What an installed job still needs from the office. The crew sees no money, so for them it is simply done. */
const afterInstall = (money: NonNullable<JobCard["money"]>) => (money.owedCents > 0 ? "Owed" : money.toInvoiceCents > 0 ? "To invoice" : "Paid");

/** Compact cards are yellow and say "5 days"; the word late is then left to screen readers. */
function When({ job, today }: { job: JobCard; today: string }) {
  const words = dueWords(job, today);
  return job.late ? <>{words.replace(/ late$/, "")}<span className="late-word"> late</span></> : words;
}

function Card({ job, currency, today, compact }: { job: JobCard; currency: string; today: string; compact: boolean }) {
  const installed = job.stage === "installed";
  const cents = job.money && (installed ? job.money.owedCents || job.money.toInvoiceCents : job.money.agreedCents);
  return (
    <>
      <h3>
        <Link href={`/jobs/${job.id}`} draggable={false} prefetch={false} title={compact ? undefined : `${job.customerName}, ${job.title}`}>
          <span className="no">{job.number}</span> <span className="name">{job.customerName}</span> <span className="what">{job.title}</span>
          <Pending />
        </Link>
      </h3>
      {/* A compact row is too short for all of it: the rest shows on hover and on keyboard focus. */}
      {compact && <p className="tip" aria-hidden="true"><b>{job.number} {job.customerName}</b> {job.title}</p>}
      <p className="foot">
        <span className="when">{installed ? (job.money ? afterInstall(job.money) : "Done") : <When job={job} today={today} />}</span>
        {!!cents && <span className="sum">{formatMoney(cents, currency)}</span>}
        {!job.money && job.assignees.length > 1 && <span className="sum">{countOf(job.assignees.length, "person", "people")}</span>}
      </p>
    </>
  );
}

/** A plain form that changes the address, so a filtered board can be bookmarked. */
export function FilterBar({ filters, staff, stage, children }: { filters: Filters; staff: { id: string; name: string }[]; stage?: boolean | string; children?: React.ReactNode }) {
  const filtered = Object.values({ ...filters, stage: stage || undefined }).some(Boolean);
  return (
    <form method="get" role="search" className="filters">
      <label className="grow"><span className="vh">Search</span><input type="search" name="search" defaultValue={filters.search} maxLength={100} placeholder="Find a customer or job" /></label>
      {staff.length > 0 && (
        <label><span className="vh">Person</span>
          <select name="assigneeId" defaultValue={filters.assigneeId ?? ""}>
            <option value="">Everyone</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      {stage !== undefined && (
        <label><span className="vh">Stage</span>
          <select name="stage" defaultValue={String(stage || "")}>
            <option value="">All stages</option>
            {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
          </select>
        </label>
      )}
      <label className="tick"><input type="checkbox" name="late" value="true" defaultChecked={filters.late === "true"} /> Late only</label>
      {filters.customerId && <input type="hidden" name="customerId" value={filters.customerId} />}
      <button className="btn">Show</button>
      {filtered && <a className="link" href={stage !== undefined ? "/jobs" : "/board"}>Clear</a>}
      <span className="tools">{children}</span>
    </form>
  );
}
