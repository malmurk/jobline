"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, run, upload, useTask, type Json } from "@/client/api";
import { formText, rateToText, textToRate } from "@/client/format";
import { formatMoney } from "@/domain/money";
import type { ImportField, Mapping } from "@/domain/import/preview";
import { STAGE_LABELS } from "@/domain/stages";
import type { ActionInput, ActionResult } from "@/server/actions";
import type { startImport } from "@/server/actions/imports";
import { Field, Problem } from "./parts";

type Upload = Awaited<ReturnType<typeof startImport>>;
type Preview = Json<ActionResult<"imports.preview">>;
type Options = Omit<ActionInput<"imports.commit">, "importId"> & { fixes: Record<string, Partial<Record<ImportField, string>>>; skip: number[]; customerChoices: Record<string, "merge" | "separate"> };

const FIELD_NAMES: Record<ImportField, string> = {
  ref: "Job number", customer: "Customer", contact: "Contact", email: "Email", phone: "Phone", address: "Address", title: "Job title",
  stage: "Status", ordered: "Order date", due: "Due date", price: "Price", paid: "Paid", notes: "Notes (office only)",
};
const PAGE = 50;

export function ImportWizard({ currency }: { currency: string }) {
  const [file, setFile] = useState<Upload | null>(null);
  const { busy, error, start } = useTask();
  if (file) return <Check key={file.importId} file={file} currency={currency} onAgain={() => setFile(null)} />;
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const chosen = new FormData(e.currentTarget).get("file");
      if (chosen instanceof File) void start(() => upload<Upload>("/api/imports", chosen), setFile);
    }}>
      <Field label="Spreadsheet, XLSX or CSV" hint="Up to 5 MB and 5,000 rows. Nothing is saved until you have checked it."><input name="file" type="file" accept=".xlsx,.csv" required /></Field>
      <button disabled={busy}>Upload and check</button>
      <Problem error={error} />
    </form>
  );
}

function Check({ file, currency, onAgain }: { file: Upload; currency: string; onAgain: () => void }) {
  const [options, setOptions] = useState<Options>({ mapping: file.mapping, fixes: {}, skip: [], customerChoices: {}, taxBp: file.defaultTaxBp, priceIncludesTax: false });
  const [view, setView] = useState({ onlyProblems: true, offset: 0 });
  const [checked, setChecked] = useState<{ preview: Preview; options: Options } | null>(null);
  const [previewError, setPreviewError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<ActionResult<"imports.commit"> | null>(null);
  const { busy, error, start } = useTask();
  const asked = useRef(0);

  // Every change is checked again on the server. Only the answer to the latest question counts.
  useEffect(() => {
    const mine = ++asked.current;
    run("imports.preview", { importId: file.importId, ...options, ...view, limit: PAGE }).then(
      (p) => { if (mine === asked.current) { setChecked({ preview: p, options }); setPreviewError(null); } },
      (e: unknown) => { if (mine === asked.current) setPreviewError(e as ApiError); },
    );
  }, [file.importId, options, view]);

  const change = (part: Partial<Options>) => setOptions((o) => ({ ...o, ...part }));
  const fix = (row: number, field: ImportField, value: string) => setOptions((o) => ({ ...o, fixes: { ...o.fixes, [row]: { ...o.fixes[row], [field]: value } } }));
  const skip = (row: number, on: boolean) => setOptions((o) => ({ ...o, skip: on ? [...o.skip, row] : o.skip.filter((r) => r !== row) }));

  if (result) {
    return (
      <section>
        <p role="status">Imported {result.jobs} jobs and {result.customers} new customers. {result.alreadyImported} were already here, {result.skipped} skipped.</p>
        <p><Link href="/board">Go to the board</Link> <button type="button" onClick={onAgain}>Import another file</button></p>
      </section>
    );
  }
  const mapped = (Object.keys(FIELD_NAMES) as ImportField[]).filter((f) => options.mapping[f] !== undefined);
  const preview = checked?.preview;
  const counts = preview?.counts;
  /** False while the server still looks at the last change, so nobody imports on old counts. */
  const upToDate = checked?.options === options;
  return (
    <>
      <section aria-labelledby="columns">
        <h2 id="columns">Columns</h2>
        <p>{file.rowCount} rows under the header in row {file.headerRow}. Check that each column is matched.</p>
        {(Object.keys(FIELD_NAMES) as ImportField[]).map((field) => (
          <Field key={field} label={FIELD_NAMES[field]}>
            <select value={options.mapping[field] ?? ""} onChange={(e) => {
              const mapping: Mapping = { ...options.mapping };
              if (e.target.value === "") delete mapping[field];
              else mapping[field] = Number(e.target.value);
              change({ mapping });
            }}>
              <option value="">Not in the file</option>
              {file.columns.map((name, i) => <option key={i} value={i}>{name || `Column ${i + 1}`}</option>)}
            </select>
          </Field>
        ))}
        <form onSubmit={(e) => { e.preventDefault(); void start(async () => change({ taxBp: textToRate(formText(new FormData(e.currentTarget), "tax")) })); }}>
          <Field label="Tax %"><input name="tax" inputMode="decimal" defaultValue={rateToText(options.taxBp)} onBlur={(e) => e.currentTarget.form!.requestSubmit()} /></Field>
        </form>
        <label><input type="checkbox" checked={options.priceIncludesTax} onChange={(e) => change({ priceIncludesTax: e.target.checked })} /> Prices in the file include tax</label>
      </section>

      <Problem error={previewError} />
      {preview && counts && (
        <>
          {preview.questions.length > 0 && (
            <section aria-labelledby="names">
              <h2 id="names">Names that look alike</h2>
              {preview.questions.map((q) => (
                <fieldset key={q.name}>
                  <legend>Is {q.name} the same customer as {q.similarTo}? (rows {q.rows.slice(0, 10).join(", ")})</legend>
                  {(["merge", "separate"] as const).map((choice) => (
                    <label key={choice}>
                      <input type="radio" name={`same-${q.name}`} checked={options.customerChoices[q.name] === choice} onChange={() => change({ customerChoices: { ...options.customerChoices, [q.name]: choice } })} />{" "}
                      {choice === "merge" ? `Yes, use ${q.similarTo}` : "No, a different customer"}{" "}
                    </label>
                  ))}
                </fieldset>
              ))}
            </section>
          )}

          <section aria-labelledby="rows">
            <h2 id="rows">Rows</h2>
            <p role="status">{counts.ready} ready, {counts.blocked} to fix, {counts.warnings} to look at, {counts.skipped} skipped, {counts.alreadyImported} already imported, {counts.blank} blank.</p>
            <label><input type="checkbox" checked={view.onlyProblems} onChange={(e) => setView({ onlyProblems: e.target.checked, offset: 0 })} /> Only rows with something to check</label>{" "}
            {preview.blockedRows.length > 0 && <button type="button" onClick={() => change({ skip: [...new Set([...options.skip, ...preview.blockedRows])] })}>Skip all rows that still need a fix</button>}
            <table>
              <thead><tr><th scope="col">Row</th><th scope="col">Skip</th>{mapped.map((f) => <th key={f} scope="col">{FIELD_NAMES[f]}</th>)}<th scope="col">Read as</th></tr></thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.row}>
                    <th scope="row">{r.row}</th>
                    <td><input type="checkbox" aria-label={`Skip row ${r.row}`} checked={options.skip.includes(r.row)} onChange={(e) => skip(r.row, e.target.checked)} /></td>
                    {mapped.map((f) => {
                      const typed = options.fixes[r.row]?.[f];
                      const issues = preview.issues.filter((i) => i.row === r.row && i.field === f);
                      const original = r.cells[options.mapping[f]!] ?? "";
                      if (issues.length === 0 && typed === undefined) return <td key={f}>{original}</td>;
                      return (
                        <td key={f} data-level={issues.some((i) => i.level === "error") ? "error" : issues.length ? "warning" : "fixed"}>
                          <input
                            aria-label={`Row ${r.row} ${FIELD_NAMES[f]}`} aria-invalid={issues.some((i) => i.level === "error")} defaultValue={typed ?? original}
                            onBlur={(e) => { if (e.target.value !== (typed ?? original)) fix(r.row, f, e.target.value); }}
                          />
                          {issues.map((i) => <small key={i.message}> {i.level === "error" ? "Fix: " : "Check: "}{i.message}</small>)}
                        </td>
                      );
                    })}
                    <td>{r.parsed && `${STAGE_LABELS[r.parsed.stage]}, ${r.parsed.netCents === null ? "no price" : formatMoney(r.parsed.totalCents, currency)} with tax, ${formatMoney(r.parsed.paidCents, currency)} paid, due ${r.parsed.due ?? "not set"}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.total > PAGE && (
              <p>
                Rows {view.offset + 1} to {Math.min(view.offset + PAGE, preview.total)} of {preview.total}.{" "}
                <button type="button" disabled={view.offset === 0} onClick={() => setView({ ...view, offset: Math.max(0, view.offset - PAGE) })}>Previous</button>{" "}
                <button type="button" disabled={view.offset + PAGE >= preview.total} onClick={() => setView({ ...view, offset: view.offset + PAGE })}>Next</button>
              </p>
            )}
            <button type="button" disabled={busy || !upToDate || counts.blocked > 0 || counts.unansweredCustomers > 0 || counts.ready === 0} onClick={() => void start(() => run("imports.commit", { importId: file.importId, ...options }), setResult)}>
              Import {counts.ready} jobs
            </button>{" "}
            <button type="button" onClick={onAgain}>Choose another file</button>
            <Problem error={error} />
          </section>
        </>
      )}
    </>
  );
}
