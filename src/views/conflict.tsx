"use client";
import { useState } from "react";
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
export function ConflictTable({ conflict, show, fixed = [], busy, onSave, onDrop }: {
  conflict: Conflict;
  /** Turns a value into words. */
  show: (field: string, value: unknown) => string;
  /** Fields that are shown but cannot be chosen here. */
  fixed?: readonly string[];
  busy: boolean;
  onSave: (yours: string[]) => void;
  onDrop: () => void;
}) {
  const [picked, setPicked] = useState<Record<string, "theirs" | "yours">>({});
  const choiceOf = (f: FieldConflict) =>
    picked[f.field] ?? (f.mustChoose ? undefined : JSON.stringify(f.before) === JSON.stringify(f.yours) ? "theirs" : "yours");
  const open = conflict.fields.filter((f) => !fixed.includes(f.field) && !choiceOf(f)).length;
  const them = conflict.by ?? "Someone else";
  return (
    <form aria-label="Two versions" onSubmit={(e) => {
      e.preventDefault();
      onSave(conflict.fields.filter((f) => !fixed.includes(f.field) && choiceOf(f) === "yours").map((f) => f.field));
    }}>
      <p>{them} saved a change while you were editing. Nothing of yours is saved yet. Choose what to keep.</p>
      <table>
        <thead><tr><th scope="col">Field</th><th scope="col">When you opened it</th><th scope="col">{them} saved</th><th scope="col">You typed</th></tr></thead>
        <tbody>
          {conflict.fields.map((f) => (
            <tr key={f.field}>
              <th scope="row">{LABELS[f.field] ?? f.field}</th>
              <td>{show(f.field, f.before) || "empty"}</td>
              {(["theirs", "yours"] as const).map((side) => (
                <td key={side}>
                  {fixed.includes(f.field) ? (side === "theirs" ? show(f.field, f.theirs) : "") : (
                    <label>
                      <input type="radio" name={`keep-${f.field}`} checked={choiceOf(f) === side} onChange={() => setPicked({ ...picked, [f.field]: side })} />{" "}
                      {show(f.field, f[side]) || "empty"}
                    </label>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {open > 0 && <p>{open} {open === 1 ? "field needs" : "fields need"} a choice.</p>}
      <button disabled={busy || open > 0}>Save the chosen version</button> <button type="button" onClick={onDrop}>Drop my changes</button>
    </form>
  );
}
