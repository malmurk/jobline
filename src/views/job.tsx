"use client";
import { useState } from "react";
import { ApiError, run, upload, useTask } from "@/client/api";
import { dueWords, formatDay, formatMoment, formText } from "@/client/format";
import { formatQuantity } from "@/domain/money";
import { STAGE_LABELS, STAGES, type Stage } from "@/domain/stages";
import type { ActionResult } from "@/server/actions";
import { MoveTo, useMove } from "./board";
import { ConflictTable, type Conflict } from "./conflict";
import { CREW_READS, Empty, Field, Problem } from "./parts";

export type JobView = ActionResult<"jobs.get">;
export type Me = ActionResult<"me">;
export type Staff = ActionResult<"staff.list">;

/** The way from enquiry to closed, with the place where this job is now. */
export function Route({ stage, outcome }: { stage: Stage; outcome: string | null }) {
  const here = STAGES.indexOf(stage);
  return (
    <ol className="route" aria-label="Stages">
      {STAGES.map((s, i) => (
        <li key={s} className="post" data-state={i < here ? "done" : i === here ? "here" : "ahead"} aria-current={i === here ? "step" : undefined}>
          {STAGE_LABELS[s]}{s === "closed" && outcome === "lost" && ", lost"}
        </li>
      ))}
    </ol>
  );
}

export function JobHeader({ view, me }: { view: JobView; me: Me }) {
  const { busy, error, said, move } = useMove();
  const { job, customer } = view;
  const finished = job.stage === "installed" || job.stage === "closed";
  return (
    <header className="job-head">
      <p className="customer">{customer.name}</p>
      <h1><span className="no">{job.number}</span> {job.title}</h1>
      <div className="due" data-late={job.late || undefined}>
        <b>{job.late || !finished ? dueWords(job, me.today) : STAGE_LABELS[job.stage]}</b>
        <span>{job.dueOn ? `Due ${formatDay(job.dueOn)}` : "No due date set"}</span>
      </div>
      <div className="facts">
        {(customer.contact || customer.phone) && <p><b>Contact:</b> {[customer.contact, customer.phone].filter(Boolean).join(", ")}</p>}
        <p><b>Site:</b> {job.address || customer.address || "not given"}</p>
        <p><b>Assigned to:</b> {job.assignees.map((a) => a.name).join(", ") || "nobody yet"}</p>
        <p><b>Ordered:</b> {formatDay(job.orderedOn)}</p>
      </div>
      {job.details && <p className="details">{job.details}</p>}
      <div className="actions">
        <MoveTo job={job} crew={me.role === "crew"} busy={busy} onMove={(to) => void move(job, to)} />
        <a className="btn" href={`/api/jobs/${job.id}/pdf`} download>Job sheet PDF, no prices</a>
      </div>
      <Problem error={error} />
      <p role="status" className="said">{said}</p>
    </header>
  );
}

interface EditConflict extends Conflict {
  version: number;
  labels: Record<string, string>;
}

/** Office edits the job. A save on an old copy comes back with both versions. */
export function JobEditor({ view, staff }: { view: JobView; staff: Staff }) {
  const { job } = view;
  const { busy, error, start, clear } = useTask();
  // The copy the person started typing in. Until then the form follows the server.
  const [opened, setOpened] = useState<JobView["job"] | null>(null);
  const [conflict, setConflict] = useState<EditConflict | null>(null);
  const [saved, setSaved] = useState(false);
  const reopen = () => { setOpened(null); setConflict(null); clear(); };
  const base = opened ?? job;

  const save = (version: number, changes: object) => {
    setSaved(false);
    return start(() => run("jobs.update", { jobId: job.id, version, changes }).catch((e: unknown) => {
      if (e instanceof ApiError && e.code === "changed_by_someone_else") {
        const d = e.details as { version: number; changedBy: string | null; fields: Conflict["fields"]; labels: Record<string, string> };
        setConflict({ by: d.changedBy, fields: d.fields, version: d.version, labels: d.labels });
      }
      throw e;
    }), () => { setConflict(null); setOpened(null); setSaved(true); });
  };

  if (conflict) {
    const show = (field: string, value: unknown): string =>
      field === "dueOn" ? formatDay(value as string | null) : Array.isArray(value) ? value.map((v) => conflict.labels[String(v)] ?? String(v)).join(", ")
        : field === "stage" ? STAGE_LABELS[value as Stage] : (conflict.labels[String(value)] ?? String(value ?? ""));
    return (
      <section aria-labelledby="edit" className="panel">
        <h2 id="edit">Job details</h2>
        <ConflictTable
          key={conflict.version} conflict={conflict} show={show} fixed={["stage"]} busy={busy} onDrop={reopen}
          onSave={(yours) => {
            if (yours.length === 0) return reopen();
            void save(conflict.version, Object.fromEntries(conflict.fields.filter((f) => yours.includes(f.field)).map((f) => [f.field, f.yours])));
          }}
        >
          <Problem error={error?.code === "changed_by_someone_else" ? null : error} />
        </ConflictTable>
      </section>
    );
  }
  return (
    <section aria-labelledby="edit" className="panel">
      <h2 id="edit">Job details</h2>
      <form key={base.version} onChange={() => { setSaved(false); if (!opened) setOpened(job); }} onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save(base.version, {
          title: formText(form, "title"), details: formText(form, "details"), address: formText(form, "address"),
          dueOn: formText(form, "dueOn") || null, assigneeIds: form.getAll("assigneeIds").map(String),
        });
      }}>
        <Field label="Title" hint={CREW_READS}><input name="title" defaultValue={base.title} required maxLength={200} /></Field>
        <Field label="Details" hint={CREW_READS}><textarea name="details" rows={3} defaultValue={base.details} maxLength={5000} /></Field>
        <Field label="Site address"><input name="address" defaultValue={base.address} maxLength={500} /></Field>
        <Field label="Due"><input name="dueOn" type="date" defaultValue={base.dueOn ?? ""} /></Field>
        <fieldset className="ticks">
          <legend>Assigned to</legend>
          {staff.map((s) => (
            <label key={s.id} className="tick"><input type="checkbox" name="assigneeIds" value={s.id} defaultChecked={base.assignees.some((a) => a.id === s.id)} /> {s.name} </label>
          ))}
        </fieldset>
        <div className="actions"><button className="btn main" disabled={busy}>Save</button><p role="status" className="said">{saved ? "Saved." : ""}</p></div>
        <Problem error={error} />
      </form>
    </section>
  );
}

export function Items({ items }: { items: JobView["items"] }) {
  return (
    <section aria-labelledby="work" className="panel">
      <h2 id="work">Work</h2>
      {items.length === 0 ? <Empty>No lines yet. They come from the quote.</Empty> : (
        <table className="stack">
          <thead><tr><th scope="col">Item</th><th scope="col" className="n">Quantity</th><th scope="col">Unit</th></tr></thead>
          <tbody>{items.map((i, n) => <tr key={n}><td className="lead-cell">{i.description}</td><td className="n" data-label="Quantity">{formatQuantity(i.quantityMilli)}</td><td data-label="Unit">{i.unit}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}

export function Notes({ view, me }: { view: JobView; me: Me }) {
  const { busy, error, start } = useTask();
  const office = me.role !== "crew";
  return (
    <section aria-labelledby="notes" className="panel">
      <h2 id="notes">Notes</h2>
      <form onSubmit={(e) => {
        e.preventDefault();
        const element = e.currentTarget;
        const form = new FormData(element);
        void start(() => run("notes.add", { jobId: view.job.id, body: formText(form, "body"), officeOnly: form.get("officeOnly") === "on" }), () => element.reset());
      }}>
        <Field label="New note" {...(office ? { hint: "Crew can read this unless you tick Office only. Do not put prices in a note for the crew." } : {})}><textarea name="body" rows={2} required maxLength={5000} /></Field>
        <div className="actions">{office && <label className="tick"><input type="checkbox" name="officeOnly" /> Office only</label>}<button className="btn" disabled={busy}>Add note</button></div>
        <Problem error={error} />
      </form>
      {view.notes.length === 0 ? <Empty>No notes yet.</Empty> : (
        <ul className="notes">{view.notes.map((n) => <li key={n.id} data-office={n.officeOnly || undefined}><p>{n.body}</p><small>{n.authorName}, {formatMoment(n.createdAt, me.timeZone)}{n.officeOnly && ", office only"}</small></li>)}</ul>
      )}
    </section>
  );
}

export function Files({ view, me }: { view: JobView; me: Me }) {
  const { busy, error, start } = useTask();
  const office = me.role !== "crew";
  return (
    <section aria-labelledby="files" className="panel">
      <h2 id="files">Files</h2>
      <form onSubmit={(e) => {
        e.preventDefault();
        const element = e.currentTarget;
        const form = new FormData(element);
        const file = form.get("file");
        if (file instanceof File) {
          void start(() => upload(`/api/jobs/${view.job.id}/files`, file, { officeOnly: String(form.get("officeOnly") === "on") }), () => element.reset());
        }
      }}>
        <Field label="PDF, PNG, JPEG or WebP, up to 5 MB" {...(office ? { hint: "Crew can open this unless you tick Office only. Keep supplier offers and other prices office only." } : {})}>
          <input name="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" required />
        </Field>
        <div className="actions">{office && <label className="tick"><input type="checkbox" name="officeOnly" /> Office only</label>}<button className="btn" disabled={busy}>Add file</button></div>
        <Problem error={error} />
      </form>
      {view.files.length === 0 ? <Empty>No files yet.</Empty> : (
        <ul className="files">
          {view.files.map((f) => (
            <li key={f.id}>
              <a href={`/api/files/${f.id}`} download>{f.name}</a> <small>{Math.ceil(f.size / 1024)} KB, {f.uploadedByName}{f.officeOnly && ", office only"}</small>{" "}
              {office && <button type="button" className="link" disabled={busy} onClick={() => void start(() => run("files.remove", { fileId: f.id }))}>Remove<span className="vh"> {f.name}</span></button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const FIELD_NAMES: Record<string, string> = { title: "title", details: "details", address: "address", dueOn: "due date", customerId: "customer", assigneeIds: "people" };

const words = (field: string, value: unknown) => (field === "dueOn" ? formatDay(value as string | null) : String(value ?? "")) || "empty";

export function Timeline({ view, me }: { view: JobView; me: Me }) {
  return (
    <section aria-labelledby="timeline" className="panel">
      <h2 id="timeline">Timeline</h2>
      <ol className="timeline">
        {view.timeline.map((e) => (
          <li key={e.id}>
            <small>{formatMoment(e.at, me.timeZone)}, {e.actorName}</small> <span>{e.summary}
            {e.kind === "edited" && <> ({e.changes.map((c) => FIELD_NAMES[c.field] ?? c.field).join(", ")}
              {e.changes.filter((c) => c.field === "title" || c.field === "dueOn").map((c) => `; ${FIELD_NAMES[c.field]}: ${words(c.field, c.from)} to ${words(c.field, c.to)}`)})</>}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
