"use client";
import { useState } from "react";
import { ApiError, run, upload, useTask } from "@/client/api";
import { formatMoment, formText } from "@/client/format";
import { formatQuantity } from "@/domain/money";
import { STAGE_LABELS, type Stage } from "@/domain/stages";
import type { ActionResult } from "@/server/actions";
import { MoveTo, useMove } from "./board";
import { ConflictTable, type Conflict } from "./conflict";
import { CREW_READS, Field, Problem } from "./parts";

export type JobView = ActionResult<"jobs.get">;
export type Me = ActionResult<"me">;
export type Staff = ActionResult<"staff.list">;

export function JobHeader({ view, me }: { view: JobView; me: Me }) {
  const { busy, error, said, move } = useMove();
  const { job, customer } = view;
  return (
    <header>
      <h1>{job.number} {job.title}</h1>
      <p>{customer.name}{customer.contact && `, ${customer.contact}`}{customer.phone && `, ${customer.phone}`}</p>
      <p>{STAGE_LABELS[job.stage]}{job.outcome === "lost" && ", lost"}. {job.late && <strong>Late. </strong>}{job.dueOn ? `Due ${job.dueOn}.` : "No due date."} Ordered {job.orderedOn}.</p>
      <p>Site: {job.address || customer.address || "not given"}</p>
      <p>Assigned to: {job.assignees.map((a) => a.name).join(", ") || "nobody yet"}</p>
      <MoveTo job={job} crew={me.role === "crew"} busy={busy} onMove={(to) => void move(job, to)} />
      <Problem error={error} />
      <p role="status">{said}</p>
      <p><a href={`/api/jobs/${job.id}/pdf`} download>Job sheet for the workshop (PDF, no prices)</a></p>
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
      Array.isArray(value) ? value.map((v) => conflict.labels[String(v)] ?? String(v)).join(", ")
        : field === "stage" ? STAGE_LABELS[value as Stage] : (conflict.labels[String(value)] ?? String(value ?? ""));
    return (
      <section aria-labelledby="edit">
        <h2 id="edit">Edit</h2>
        <ConflictTable
          key={conflict.version} conflict={conflict} show={show} fixed={["stage"]} busy={busy} onDrop={reopen}
          onSave={(yours) => {
            if (yours.length === 0) return reopen();
            void save(conflict.version, Object.fromEntries(conflict.fields.filter((f) => yours.includes(f.field)).map((f) => [f.field, f.yours])));
          }}
        />
        <Problem error={error?.code === "changed_by_someone_else" ? null : error} />
      </section>
    );
  }
  return (
    <section aria-labelledby="edit">
      <h2 id="edit">Edit</h2>
      <form key={base.version} onChange={() => { setSaved(false); if (!opened) setOpened(job); }} onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save(base.version, {
          title: formText(form, "title"), details: formText(form, "details"), address: formText(form, "address"),
          dueOn: formText(form, "dueOn") || null, assigneeIds: form.getAll("assigneeIds").map(String),
        });
      }}>
        <Field label="Title" hint={CREW_READS}><input name="title" defaultValue={base.title} required maxLength={200} /></Field>
        <Field label="Details" hint={CREW_READS}><textarea name="details" defaultValue={base.details} maxLength={5000} /></Field>
        <Field label="Site address"><input name="address" defaultValue={base.address} maxLength={500} /></Field>
        <Field label="Due"><input name="dueOn" type="date" defaultValue={base.dueOn ?? ""} /></Field>
        <fieldset>
          <legend>Assigned to</legend>
          {staff.map((s) => (
            <label key={s.id}><input type="checkbox" name="assigneeIds" value={s.id} defaultChecked={base.assignees.some((a) => a.id === s.id)} /> {s.name} </label>
          ))}
        </fieldset>
        <button disabled={busy}>Save</button>
        <p role="status">{saved ? "Saved." : ""}</p>
        <Problem error={error} />
      </form>
    </section>
  );
}

export function Items({ items }: { items: JobView["items"] }) {
  return (
    <section aria-labelledby="work">
      <h2 id="work">Work</h2>
      {items.length === 0 ? <p>No lines yet.</p> : (
        <table>
          <thead><tr><th scope="col">Item</th><th scope="col">Quantity</th><th scope="col">Unit</th></tr></thead>
          <tbody>{items.map((i, n) => <tr key={n}><td>{i.description}</td><td>{formatQuantity(i.quantityMilli)}</td><td>{i.unit}</td></tr>)}</tbody>
        </table>
      )}
    </section>
  );
}

export function Notes({ view, me }: { view: JobView; me: Me }) {
  const { busy, error, start } = useTask();
  const office = me.role !== "crew";
  return (
    <section aria-labelledby="notes">
      <h2 id="notes">Notes</h2>
      <form onSubmit={(e) => {
        e.preventDefault();
        const element = e.currentTarget;
        const form = new FormData(element);
        void start(() => run("notes.add", { jobId: view.job.id, body: formText(form, "body"), officeOnly: form.get("officeOnly") === "on" }), () => element.reset());
      }}>
        <Field label="New note" {...(office ? { hint: "Crew can read this unless you tick Office only. Do not put prices in a note for the crew." } : {})}><textarea name="body" required maxLength={5000} /></Field>
        {office && <label><input type="checkbox" name="officeOnly" /> Office only </label>}
        <button disabled={busy}>Add note</button>
        <Problem error={error} />
      </form>
      {view.notes.length === 0 ? <p>No notes yet.</p> : (
        <ul>{view.notes.map((n) => <li key={n.id}>{n.body} <small>{n.authorName}, {formatMoment(n.createdAt, me.timeZone)}{n.officeOnly && ", office only"}</small></li>)}</ul>
      )}
    </section>
  );
}

export function Files({ view, me }: { view: JobView; me: Me }) {
  const { busy, error, start } = useTask();
  const office = me.role !== "crew";
  return (
    <section aria-labelledby="files">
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
        {office && <label><input type="checkbox" name="officeOnly" /> Office only </label>}
        <button disabled={busy}>Add file</button>
        <Problem error={error} />
      </form>
      {view.files.length === 0 ? <p>No files yet.</p> : (
        <ul>
          {view.files.map((f) => (
            <li key={f.id}>
              <a href={`/api/files/${f.id}`} download>{f.name}</a> <small>{Math.ceil(f.size / 1024)} KB, {f.uploadedByName}{f.officeOnly && ", office only"}</small>{" "}
              {office && <button type="button" disabled={busy} onClick={() => void start(() => run("files.remove", { fileId: f.id }))}>Remove {f.name}</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const FIELD_NAMES: Record<string, string> = { title: "title", details: "details", address: "address", dueOn: "due date", customerId: "customer", assigneeIds: "people" };

export function Timeline({ view, me }: { view: JobView; me: Me }) {
  return (
    <section aria-labelledby="timeline">
      <h2 id="timeline">Timeline</h2>
      <ol>
        {view.timeline.map((e) => (
          <li key={e.id}>
            {formatMoment(e.at, me.timeZone)}: {e.actorName}. {e.summary}
            {e.kind === "edited" && <> ({e.changes.map((c) => FIELD_NAMES[c.field] ?? c.field).join(", ")}
              {e.changes.filter((c) => c.field === "title" || c.field === "dueOn").map((c) => `; ${FIELD_NAMES[c.field]}: ${String(c.from ?? "empty")} to ${String(c.to ?? "empty")}`)})</>}
          </li>
        ))}
      </ol>
    </section>
  );
}
