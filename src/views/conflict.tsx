"use client";
import { useEffect, useRef, useState } from "react";
import type { FieldConflict } from "@/domain/conflict";

export interface Conflict {
  by: string | null;
  fields: FieldConflict[];
}

const LABELS: Record<string, string> = {
  title: "Title", details: "Details", address: "Address", dueOn: "Due date", customerId: "Customer", assigneeIds: "Assigned to", stage: "Stage",
  items: "Lines", discountKind: "Discount type", discountValue: "Discount", depositBp: "Deposit", validUntil: "Valid until", message: "Message",
  name: "Name", contact: "Contact", email: "Email", phone: "Phone",
};

/**
 * Two versions of the same thing, field by field. Fields only one person changed are already settled;
 * a field both changed must be chosen before saving.
 */
export function ConflictTable({ conflict, show, fixed = [], busy, onSave, onDrop, children }: {
  conflict: Conflict;
  /** Turns a value into words. */
  show: (field: string, value: unknown) => string;
  /** Fields that are shown but cannot be chosen here. */
  fixed?: readonly string[];
  busy: boolean;
  onSave: (yours: string[]) => void;
  onDrop: () => void;
  /** A problem with saving, shown inside because the page behind is covered. */
  children?: React.ReactNode;
}) {
  const [picked, setPicked] = useState<Record<string, "theirs" | "yours">>({});
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const choiceOf = (f: FieldConflict) =>
    picked[f.field] ?? (f.mustChoose ? undefined : JSON.stringify(f.before) === JSON.stringify(f.yours) ? "theirs" : "yours");
  const open = conflict.fields.filter((f) => !fixed.includes(f.field) && !choiceOf(f)).length;
  const them = conflict.by ?? "Someone else";
  return (
    // Escape must not throw away what was typed, so the only ways out are the two buttons.
    <dialog ref={dialog} className="conflict" aria-labelledby="conflict-title" onCancel={(e) => e.preventDefault()} onClose={() => dialog.current?.showModal()}>
      <form aria-label="Two versions" onSubmit={(e) => {
        e.preventDefault();
        onSave(conflict.fields.filter((f) => !fixed.includes(f.field) && choiceOf(f) === "yours").map((f) => f.field));
      }}>
        <header>
          <h2 id="conflict-title">Two people changed this</h2>
          <p>{them} saved a change while you were editing. Nothing of yours is saved yet. Choose what to keep.</p>
        </header>
        <div className="sides" aria-hidden="true"><span className="post left">{them}</span><span className="post">You</span></div>
        <div className="choices">
          {conflict.fields.map((f) => (
            <fieldset key={f.field} data-open={(!fixed.includes(f.field) && !choiceOf(f)) || undefined}>
              <legend>{LABELS[f.field] ?? f.field}</legend>
              <p className="was">{fixed.includes(f.field) ? "Moved on the board, not part of this form" : `When you opened it: ${show(f.field, f.before) || "empty"}`}</p>
              {(["theirs", "yours"] as const).map((side) => (
                fixed.includes(f.field) ? (side === "theirs" ? <p key={side} className="option settled">{show(f.field, f.theirs)}</p> : null) : (
                  <label key={side} className="option">
                    <input type="radio" name={`keep-${f.field}`} checked={choiceOf(f) === side} onChange={() => setPicked({ ...picked, [f.field]: side })} />
                    <span><small>{side === "theirs" ? `${them} saved` : "You typed"}</small> <span className="value">{show(f.field, f[side]) || "empty"}</span></span>
                  </label>
                )
              ))}
            </fieldset>
          ))}
        </div>
        <footer>
          <p role="status">{open > 0 ? `${open} ${open === 1 ? "field needs" : "fields need"} a choice.` : "Everything is settled."}</p>
          <button type="button" className="btn" onClick={onDrop}>Drop my changes</button>
          <button className="btn main" disabled={busy || open > 0}>Save the chosen version</button>
        </footer>
        {children}
      </form>
    </dialog>
  );
}
