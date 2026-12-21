"use client";
import Link from "next/link";
import { useState } from "react";
import { run, useTask } from "@/client/api";
import { formatMoney } from "@/domain/money";
import { STAGE_LABELS, STAGES, type Stage } from "@/domain/stages";
import type { ActionResult } from "@/server/actions";
import type { JobCard } from "@/server/jobs/queries";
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

/** The way to move a job without a mouse. */
export function MoveTo({ job, crew, busy, onMove }: { job: Pick<JobCard, "id" | "number" | "stage">; crew: boolean; busy: boolean; onMove: (to: Stage | "lost") => void }) {
  const stages: readonly Stage[] = crew ? ["in_production", "ready", "installed"] : STAGES;
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const to = new FormData(e.currentTarget).get("to");
      if (to) onMove(to as Stage | "lost");
    }}>
      <label>Move job {job.number} to{" "}
        <select name="to" key={job.stage} defaultValue="" required>
          <option value="" disabled>Choose a stage</option>
          {stages.filter((s) => s !== job.stage).map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
          {!crew && job.stage !== "closed" && <option value="lost">Closed, lost</option>}
        </select>
      </label>{" "}
      <button disabled={busy}>Move</button>
    </form>
  );
}

export function Board({ board, currency, crew, filters }: { board: ActionResult<"jobs.board">; currency: string; crew: boolean; filters: Filters }) {
  const { busy, error, said, move } = useMove();
  const jobs = new Map(board.columns.flatMap((c) => c.jobs.map((j) => [j.id, j] as const)));
  return (
    <>
      <Problem error={error} />
      <p role="status">{said}</p>
      {board.columns.map((column) => (
        <section
          key={column.stage} aria-labelledby={`stage-${column.stage}`} data-stage={column.stage}
          onDragOver={(e) => { if (e.dataTransfer.types.includes(CARD)) e.preventDefault(); }}
          onDrop={(e) => {
            const job = jobs.get(e.dataTransfer.getData(CARD));
            if (!job) return;
            e.preventDefault();
            if (job.stage !== column.stage) void move(job, column.stage);
          }}
        >
          <h2 id={`stage-${column.stage}`}>{column.label} ({column.count})</h2>
          {column.count === 0 && <p>No jobs here.</p>}
          <ul>
            {column.jobs.map((job) => (
              <li key={job.id} draggable onDragStart={(e) => { e.dataTransfer.setData(CARD, job.id); e.dataTransfer.effectAllowed = "move"; }}>
                <Card job={job} currency={currency} />
                <MoveTo job={job} crew={crew} busy={busy} onMove={(to) => void move(job, to)} />
              </li>
            ))}
          </ul>
          {column.count > column.jobs.length && <Link href={address("/jobs", { ...filters, stage: column.stage })}>All {column.count} in {column.label}</Link>}
        </section>
      ))}
    </>
  );
}

function Card({ job, currency }: { job: JobCard; currency: string }) {
  return (
    <article>
      <h3><Link href={`/jobs/${job.id}`} draggable={false}>{job.number} {job.title}</Link></h3>
      <p>{job.customerName}</p>
      <p>{job.late && <strong>Late. </strong>}{job.dueOn ? <>Due <time dateTime={job.dueOn}>{job.dueOn}</time></> : "No due date"}</p>
      {job.assignees.length > 0 && <p>{job.assignees.map((a) => a.name).join(", ")}</p>}
      {job.money && job.money.owedCents > 0 && <p>{formatMoney(job.money.owedCents, currency)} owed</p>}
    </article>
  );
}

/** A plain form that changes the address, so a filtered board can be bookmarked. */
export function FilterBar({ filters, staff, stage, children }: { filters: Filters; staff: { id: string; name: string }[]; stage?: boolean | string; children?: React.ReactNode }) {
  return (
    <form method="get" role="search">
      <label>Search <input type="search" name="search" defaultValue={filters.search} maxLength={100} /></label>{" "}
      <label><input type="checkbox" name="late" value="true" defaultChecked={filters.late === "true"} /> Late only</label>{" "}
      {staff.length > 0 && (
        <label>Person{" "}
          <select name="assigneeId" defaultValue={filters.assigneeId ?? ""}>
            <option value="">Everyone</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}{" "}
      {stage !== undefined && (
        <label>Stage{" "}
          <select name="stage" defaultValue={String(stage || "")}>
            <option value="">All stages</option>
            {STAGES.map((s) => <option key={s} value={s}>{STAGE_LABELS[s]}</option>)}
          </select>
        </label>
      )}{" "}
      {filters.customerId && <input type="hidden" name="customerId" value={filters.customerId} />}
      <button>Show</button> {children}
    </form>
  );
}
