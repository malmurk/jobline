"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, run, upload, useTask, type Json } from "@/client/api";
import { countOf, formatDay, formText, rateToText, textToRate } from "@/client/format";
import { formatMoney } from "@/domain/money";
import type { ImportField, Mapping } from "@/domain/import/preview";
import { STAGE_LABELS } from "@/domain/stages";
import type { ActionInput, ActionResult } from "@/server/actions";
import type { startImport } from "@/server/actions/imports";
import { Empty, Field, Problem } from "./parts";

type Upload = Awaited<ReturnType<typeof startImport>>;
type Preview = Json<ActionResult<"imports.preview">>;
type Options = Omit<ActionInput<"imports.commit">, "importId"> & { fixes: Record<string, Partial<Record<ImportField, string>>>; skip: number[]; customerChoices: Record<string, "merge" | "separate"> };

const FIELD_NAMES: Record<ImportField, string> = {
  ref: "Job number", customer: "Customer", contact: "Contact", email: "Email", phone: "Phone", address: "Address", title: "Job title",
  stage: "Status", ordered: "Order date", due: "Due date", price: "Price", paid: "Paid", notes: "Notes (office only)",
};
const PAGE = 50;

export function ImportWizard({ currency, demo }: { currency: string; demo: boolean }) {
  const [file, setFile] = useState<Upload | null>(null);
  const { busy, error, start } = useTask();
  if (file) return <Check key={file.importId} file={file} currency={currency} onAgain={() => setFile(null)} />;
  return (
    <form className="upload" onSubmit={(e) => {
      e.preventDefault();
      const chosen = new FormData(e.currentTarget).get("file");
      if (chosen instanceof File) void start(() => upload<Upload>("/api/imports", chosen), setFile);
    }}>
      <Field label="Spreadsheet, XLSX or CSV" hint={`Up to 5 MB and 5,000 rows. No job is made until you have checked the file.${demo ? " Only you can see it, and it is deleted with your copy of the demo." : ""}`}><input name="file" type="file" accept=".xlsx,.csv" required /></Field>
      <button className="btn main big" disabled={busy}>{busy ? "Reading the file" : "Upload and check"}</button>
      <Problem error={error} />
    </form>
  );
}

/** What keeps the import button off, in words. Empty when nothing does. */
function stillToDo({ blocked, unansweredCustomers: names, ready }: Preview["counts"]): string {
  const todo = [
    ...(blocked ? [`fix or skip ${countOf(blocked, "row")}`] : []),
    ...(names ? [`answer ${countOf(names, "name question")}`] : []),
  ].join(" and ");
  if (todo) return `${todo[0]!.toUpperCase()}${todo.slice(1)}, then import.`;
  return ready === 0 ? "There is no new job in this file." : "";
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
      <section className="sign sign-green done-sign"><div>
        <h2>{result.jobs ? "Your jobs are in" : "Nothing new in this file"}</h2>
        <p role="status">Imported {result.jobs} jobs and {result.customers} new customers. {result.alreadyImported} were already here, {result.skipped} skipped.</p>
        <p className="actions"><Link className="btn" href="/board">Go to the board</Link> <button type="button" className="btn ghost" onClick={onAgain}>Import another file</button></p>
      </div></section>
    );
  }
  const fields = Object.keys(FIELD_NAMES) as ImportField[];
  const mapped = fields.filter((f) => options.mapping[f] !== undefined);
  const preview = checked?.preview;
  const counts = preview?.counts;
  /** False while the server still looks at the last change, so nobody imports on old counts. */
  const upToDate = checked?.options === options;
  const cell = (r: Preview["rows"][number], f: ImportField) => options.fixes[r.row]?.[f] ?? r.cells[options.mapping[f] ?? -1] ?? "";
  return (
    <>
      {!preview && !previewError && <div className="empty" role="status">Checking {file.rowCount} rows</div>}
      <Problem error={previewError} />
      {preview && counts && (
        <div className="import-bar" aria-busy={!upToDate}>
          <p role="status">
            {/* Every row of the file is in exactly one of these, so they add up. */}
            <span data-tone="ready"><b>{counts.ready}</b> ready{counts.worthALook > 0 && ` (${counts.worthALook} worth a look)`}</span>, <span data-tone={counts.blocked ? "error" : undefined}><b>{counts.blocked}</b> to fix</span>
            {counts.skipped > 0 && <>, <span><b>{counts.skipped}</b> skipped</span></>}
            {counts.alreadyImported > 0 && <>, <span><b>{counts.alreadyImported}</b> already imported</span></>}
            {counts.blank > 0 && <>, <span><b>{counts.blank}</b> blank</span></>}.
          </p>
          <div className="actions">
            <p id="import-why" className="why">{stillToDo(counts)}</p>
            <button type="button" className="btn" onClick={onAgain}>Choose another file</button>
            <button type="button" className="btn main" aria-describedby="import-why" disabled={busy || !upToDate || counts.blocked > 0 || counts.unansweredCustomers > 0 || counts.ready === 0} onClick={() => void start(() => run("imports.commit", { importId: file.importId, ...options }), setResult)}>
              Import {counts.ready} jobs
            </button>
          </div>
          <Problem error={error} />
        </div>
      )}

      <div className="import-cols">
        <div>
          {counts && counts.namesNotCompared > 0 && <p className="hint">This file has too many names that look alike to compare them all. {counts.namesNotCompared} were not checked for typing mistakes.</p>}
          {preview && preview.questions.length > 0 && (
            <section aria-labelledby="names" className="panel">
              <h2 id="names">Names that look alike</h2>
              <div className="alike">
                {preview.questions.map((q) => (
                  <fieldset key={q.name} data-open={options.customerChoices[q.name] === undefined || undefined}>
                    <legend>Is {q.name} the same customer as {q.similarTo}?</legend>
                    <small>{q.rows.length === 1 ? "Row" : "Rows"} {q.rows.slice(0, 10).join(", ")}</small>
                    {(["merge", "separate"] as const).map((choice) => (
                      <label key={choice} className="tick">
                        <input type="radio" name={`same-${q.name}`} checked={options.customerChoices[q.name] === choice} onChange={() => change({ customerChoices: { ...options.customerChoices, [q.name]: choice } })} />{" "}
                        {choice === "merge" ? `Yes, use ${q.similarTo}` : "No, a different customer"}
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>
            </section>
          )}

          {preview && (
            <section aria-labelledby="rows" className="panel">
              <div className="panel-head">
                <h2 id="rows">Rows</h2>
                <label className="tick"><input type="checkbox" checked={view.onlyProblems} onChange={(e) => setView({ onlyProblems: e.target.checked, offset: 0 })} /> Only rows with something to check</label>
                {preview.blockedRows.length > 0 && <button type="button" className="link" onClick={() => change({ skip: [...new Set([...options.skip, ...preview.blockedRows])] })}>Skip all rows that still need a fix</button>}
              </div>
              {preview.rows.length === 0 && <Empty>{view.onlyProblems ? "No row needs a look." : "This file has no rows under its header."}</Empty>}
              <ol className="rows">
                {preview.rows.map((r) => {
                  const skipped = options.skip.includes(r.row);
                  const issuesOf = (f: ImportField) => preview.issues.filter((i) => i.row === r.row && i.field === f);
                  const marked = mapped.filter((f) => issuesOf(f).length > 0 || options.fixes[r.row]?.[f] !== undefined);
                  return (
                    <li key={r.row} data-skipped={skipped || undefined}>
                      <div className="row-no"><b>{r.row}</b><label className="tick"><input type="checkbox" aria-label={`Skip row ${r.row}`} checked={skipped} onChange={(e) => skip(r.row, e.target.checked)} /> Skip</label></div>
                      <div className="row-what">
                        <p><b>{cell(r, "customer") || "No customer"}</b> {cell(r, "title")}</p>
                        <small>{skipped ? "Will not be imported." : r.parsed ? `${STAGE_LABELS[r.parsed.stage]}, ${r.parsed.netCents === null ? "no price" : `${formatMoney(r.parsed.totalCents, currency)} with tax`}, ${formatMoney(r.parsed.paidCents, currency)} paid, ${r.parsed.due ? `due ${formatDay(r.parsed.due)}` : "no due date"}` : "Cannot be read yet."}</small>
                      </div>
                      <div className="row-fixes">
                        {marked.map((f) => {
                          const issues = issuesOf(f);
                          const typed = options.fixes[r.row]?.[f];
                          const original = r.cells[options.mapping[f]!] ?? "";
                          const level = issues.some((i) => i.level === "error") ? "error" : issues.length ? "warning" : "fixed";
                          return (
                            <div key={f} className="fix" data-level={level}>
                              <span aria-hidden="true">{FIELD_NAMES[f]}</span>
                              <input
                                aria-label={`Row ${r.row} ${FIELD_NAMES[f]}`} aria-invalid={level === "error"} defaultValue={typed ?? original} placeholder="Empty" disabled={skipped}
                                onBlur={(e) => { if (e.target.value !== (typed ?? original)) fix(r.row, f, e.target.value); }}
                              />
                              {issues.map((i) => <small key={i.message}><b>{i.level === "error" ? "Fix:" : "Check:"}</b> {i.message}</small>)}
                              {level === "fixed" && <small>{original ? `Was: ${original}` : "Was empty"}</small>}
                            </div>
                          );
                        })}
                      </div>
                    </li>
                  );
                })}
              </ol>
              {preview.total > PAGE && (
                <p className="pager">
                  <button type="button" className="btn" disabled={view.offset === 0} onClick={() => setView({ ...view, offset: Math.max(0, view.offset - PAGE) })}>Previous</button>{" "}
                  <span>Rows {view.offset + 1} to {Math.min(view.offset + PAGE, preview.total)} of {preview.total}</span>{" "}
                  <button type="button" className="btn" disabled={view.offset + PAGE >= preview.total} onClick={() => setView({ ...view, offset: view.offset + PAGE })}>Next</button>
                </p>
              )}
            </section>
          )}
        </div>

        <section aria-labelledby="columns" className="panel columns">
          <h2 id="columns">Columns</h2>
          <p className="hint">{file.rowCount} rows under the header in row {file.headerRow}. Check that each column is matched.</p>
          {fields.map((field) => (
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
          <form onSubmit={(e) => { e.preventDefault(); const typed = formText(new FormData(e.currentTarget), "tax"); void start(async () => change({ taxBp: textToRate(typed) })); }}>
            <Field label="Tax %"><input name="tax" inputMode="decimal" defaultValue={rateToText(options.taxBp)} onBlur={(e) => e.currentTarget.form!.requestSubmit()} /></Field>
          </form>
          <label className="tick"><input type="checkbox" checked={options.priceIncludesTax} onChange={(e) => change({ priceIncludesTax: e.target.checked })} /> Prices in the file include tax</label>
        </section>
      </div>
    </>
  );
}
