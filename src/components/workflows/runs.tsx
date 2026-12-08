"use client";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, ChevronDown, ChevronUp, CircleSlash, History, Minus, Wrench, X } from "lucide-react";
import type { RunSummary, WorkflowSummary } from "@/aiglue/api";
import type { EvalResult, Run, RowResult, RunError, ToolCall } from "@/aiglue/run";
import { toolName } from "@/aiglue/tools";
import type { Definition } from "@/aiglue/workflow";
import { Button, Empty, RunBadge, SidePanel, api, errorMessage, isActive, passRate, rateTone, seconds, tokens, useApiData, when } from "./parts";

const triggerLabel = { manual: "Run", schedule: "Scheduled", try: "Try-out" } as const;
const versionLabel = (v: number | "draft") => (v === "draft" ? "Draft" : `v${v}`);

/** What went wrong, in a few words for lists and in a sentence for the run itself. */
export const errorShort: Record<RunError["kind"], string> = { source: "Source could not be read", model: "Model error", connection: "Model unreachable", format: "Output did not match the format", output: "Output not written", internal: "Something went wrong" };
const errorWhat: Record<RunError["kind"], string> = { source: "The source could not be read", model: "The model returned an error", connection: "The model could not be reached", format: "The output did not match the step's format", output: "The output could not be written", internal: "Something went wrong" };

/** A row as people know it: its place in the source when known, else its place in the run. */
const rowNumber = (r: Pick<RowResult, "index" | "sourceRow">) => r.sourceRow ?? r.index + 1;

/** Wall-clock time from start to finish: "48 s", "2 min 5 s". */
export function duration(ms: number): string {
  if (ms < 60_000) return seconds(ms);
  const s = Math.round(ms / 1000), m = Math.floor(s / 60);
  return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ""}` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
const took = (r: { startedAt: string | null; finishedAt: string | null }) => r.startedAt && r.finishedAt ? duration(Date.parse(r.finishedAt) - Date.parse(r.startedAt)) : null;

/** Runs as a table, newest first. `workflows` adds a workflow column, for the all-runs page. */
export function RunsTable({ runs, open, workflows }: { runs: RunSummary[]; open: (r: RunSummary) => void; workflows?: WorkflowSummary[] }) {
  return <div className="hub-table-wrap"><table className="hub-table ag-runs-table"><thead><tr>
    {workflows ? <th>Workflow</th> : null}<th>Started</th><th>Status</th><th>Kind</th><th className="is-num">Rows</th><th className="is-num">Checks passed</th><th className="is-num">Took</th><th className="is-num">Tokens</th>
  </tr></thead><tbody>{runs.map((r) => {
    const rate = passRate(r.evals), active = isActive(r), progress = r.plannedRows ? Math.round(r.rowsDone / r.plannedRows * 100) : 0;
    const title = <button className="hub-record-title" onClick={(e) => { e.stopPropagation(); open(r); }}>{workflows ? workflows.find((w) => w.id === r.workflowId)?.name ?? "Deleted workflow" : when(r.createdAt)}</button>;
    return <tr key={r.id} className={"is-clickable" + (r.trigger === "try" ? " is-try" : "")} onClick={() => open(r)}>
      {workflows ? <td data-label="Workflow">{title}</td> : null}
      <td data-label="Started">{workflows ? when(r.createdAt) : title}</td>
      <td data-label="Status"><span className="app-inline"><RunBadge status={r.status} />{r.error ? <small className="ag-run-error">{errorShort[r.error.kind]}</small> : null}</span></td>
      <td data-label="Kind" className="is-muted">{triggerLabel[r.trigger]} · {versionLabel(r.workflowVersion)}</td>
      <td data-label="Rows" className="is-num">{active && r.plannedRows ? <span className="ag-mini-progress" title={`${progress}%`}><i><b style={{ width: `${progress}%` }} /></i>{r.rowsDone} / {r.plannedRows}</span>
        : <>{r.rowsDone}{r.plannedRows !== null && r.plannedRows !== r.rowsDone ? <span className="is-muted"> of {r.plannedRows}</span> : ""}</>}</td>
      <td data-label="Checks passed" className={"is-num ag-rate" + rateTone(rate)}>{rate === null ? <span className="is-muted">—</span> : `${rate}%`}</td>
      <td data-label="Took" className="is-num is-muted">{active ? "Running…" : took(r) ?? "—"}</td>
      <td data-label="Tokens" className="is-num is-muted">{tokens(r.usage.inputTokens + r.usage.outputTokens)}</td>
    </tr>;
  })}</tbody></table></div>;
}

type Scope = "all" | "runs" | "tries";

export function RunsPanel({ runs, open }: { runs: RunSummary[]; open: (r: RunSummary) => void }) {
  const [scope, setScope] = useState<Scope>("all");
  if (!runs.length) return <Empty icon={<History size={18} />} title="No runs yet">Try the workflow on a few rows to see each row&rsquo;s prompts, outputs and checks here. Save a version to run it on every row and write the output.</Empty>;
  const tries = runs.filter((r) => r.trigger === "try").length, real = runs.length - tries;
  const shown = runs.filter((r) => scope === "all" || (scope === "tries") === (r.trigger === "try"));
  return <div className="ag-runs">
    {tries && real ? <div className="ag-segmented is-small" role="group" aria-label="Which runs">
      {([["all", "All", runs.length], ["runs", "Runs", real], ["tries", "Try-outs", tries]] as const).map(([value, label, count]) =>
        <button key={value} type="button" className={scope === value ? "active" : ""} aria-pressed={scope === value} onClick={() => setScope(value)}>{label}<span className="app-count">{count}</span></button>)}
    </div> : null}
    <RunsTable runs={shown} open={open} />
  </div>;
}

/** One run: what happened, where it stopped, and every row's trace. `row` is the row whose trace is open. */
export function RunDetail({ runId, row, openRow, back, evalLabels }: { runId: string; row: number | null; openRow: (row: number | null) => void; back: () => void; evalLabels: Map<string, string> }) {
  const { data: run, error } = useApiData(() => api().getRun(runId), [runId]);
  const [cancelError, setCancelError] = useState("");
  const [only, setOnly] = useState<string | null>(null);
  // A failed run opens at the row that failed, once; after that the address decides.
  const opened = useRef(false);
  const failedRow = run?.rows.find((r) => r.status === "failed")?.index ?? null;
  useEffect(() => {
    if (!run || opened.current) return;
    opened.current = true;
    if (row === null && failedRow !== null) openRow(failedRow);
  }, [run, row, failedRow, openRow]);

  if (!run) return error ? <p className="ag-error">{error}</p> : <p className="hub-help">Loading the run…</p>;
  const usage = run.rows.flatMap((r) => r.steps).reduce((a, s) => ({ tokens: a.tokens + s.inputTokens + s.outputTokens, ms: a.ms + s.durationMs }), { tokens: 0, ms: 0 });
  const done = run.rows.filter((r) => r.status === "succeeded").length;
  const progress = run.plannedRows ? Math.round(run.rows.length / run.plannedRows * 100) : 0;
  const results = run.rows.flatMap(rowEvals);
  const scored = results.filter((e) => e.outcome !== "error").length;
  const rate = scored ? Math.round(results.filter((e) => e.outcome === "passed").length / scored * 100) : null;
  const rows = only ? run.rows.filter((r) => rowEvals(r).some((e) => e.evalId === only && e.outcome !== "passed")) : run.rows;
  const errorRow = run.error?.rowIndex != null ? run.rows.find((r) => r.index === run.error!.rowIndex) ?? null : null;

  return <div className="ag-run">
    <div className="ag-run-head">
      <Button ghost onClick={back}><ArrowLeft size={14} />Runs</Button>
      <span className="ag-run-sep" aria-hidden="true">/</span>
      <h2>{when(run.createdAt)}</h2>
      <RunBadge status={run.status} />
      <span className="ag-run-kind">{triggerLabel[run.trigger]} · {versionLabel(run.workflowVersion)}{run.runner === "mock" ? " · mock model" : ""}</span>
      {isActive(run) ? <span className="ag-run-cancel"><Button secondary onClick={() => api().cancelRun(run.id).catch((e) => setCancelError(errorMessage(e)))}><CircleSlash size={14} />Cancel run</Button></span> : null}
    </div>
    {cancelError ? <p className="ag-error">{cancelError}</p> : null}
    <dl className="ag-run-props">
      <div><dt>Rows done</dt><dd>{done}<small> of {run.plannedRows ?? "?"}</small></dd></div>
      <div><dt>Checks passed</dt><dd className={rateTone(rate)}>{rate === null ? "—" : `${rate}%`}</dd></div>
      <div><dt>Tokens</dt><dd>{tokens(usage.tokens)}</dd></div>
      <div><dt>Model time</dt><dd>{seconds(usage.ms)}</dd></div>
      <div><dt>Took</dt><dd>{isActive(run) ? "Running…" : took(run) ?? "—"}</dd></div>
    </dl>
    {isActive(run) ? <div className="ag-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} aria-label="Rows processed"><span>{run.status === "queued" ? "Waiting to start…" : `Row ${Math.min(run.rows.length + 1, run.plannedRows ?? 0)} of ${run.plannedRows}`}</span><i><b style={{ width: `${progress}%` }} /></i></div> : null}
    {run.error ? <div className="hub-alert is-danger" role="alert"><AlertTriangle size={15} /><div><strong>{errorTitle(run, errorRow)}</strong><p>{run.error.message}</p>{errorRow ? <p className="hub-help">Rows after this one were not run.{run.trigger !== "try" ? " Finished rows were written to the output." : ""}</p> : null}</div>
      {errorRow && row !== errorRow.index ? <div className="hub-actions"><Button secondary onClick={() => openRow(errorRow.index)}>Show row {rowNumber(errorRow)}</Button></div> : null}</div> : null}
    {run.status === "cancelled" ? <p className="hub-help">This run was cancelled. Only complete rows are kept.</p> : null}
    {run.trigger === "try" && !isActive(run) ? <p className="hub-help">A try-out runs the draft on a few rows and never writes output.</p> : null}
    <CheckFilter run={run} labels={evalLabels} only={only} setOnly={setOnly} />
    {only ? <p className="ag-filter-note">{rows.length ? `${rows.length} of ${run.rows.length} rows did not pass “${evalLabels.get(only) ?? only}”.` : `Every row passed “${evalLabels.get(only) ?? only}”.`} <button type="button" className="ag-link-button" onClick={() => setOnly(null)}>Show all rows</button></p> : null}
    {run.rows.length ? rows.length ? <RowsTable run={run} rows={rows} open={row} setOpen={openRow} labels={evalLabels} /> : null
      : !isActive(run) ? <Empty icon={<Minus size={18} />} title="No rows were processed">{run.plannedRows === 0 ? "There were no rows to do: every row already had output, or the source is empty." : "The run stopped before the first row finished."}</Empty> : null}
  </div>;
}

const rowEvals = (r: RowResult) => [...r.steps.flatMap((s) => s.evals), ...r.evals];

function errorTitle(run: Run, row: RowResult | null): string {
  const e = run.error!, step = run.definition.steps.find((s) => s.id === e.stepId);
  const where = row ? ` on row ${rowNumber(row)}${step ? `, step “${step.label}”` : ""}` : "";
  return errorWhat[e.kind] + where;
}

/** Each check's totals for the run; choosing one shows only the rows where it did not pass. */
function CheckFilter({ run, labels, only, setOnly }: { run: Run; labels: Map<string, string>; only: string | null; setOnly: (id: string | null) => void }) {
  const totals = new Map<string, { passed: number; failed: number; error: number }>();
  for (const row of run.rows) for (const r of rowEvals(row)) {
    const t = totals.get(r.evalId) ?? { passed: 0, failed: 0, error: 0 };
    t[r.outcome] += 1; totals.set(r.evalId, t);
  }
  if (!totals.size) return null;
  return <div className="ag-eval-totals" role="group" aria-label="Show the rows where a check did not pass">{[...totals].map(([id, t]) => {
    const scored = t.passed + t.failed, misses = t.failed + t.error, label = labels.get(id) ?? id;
    return <button key={id} type="button" className={"ag-eval-total" + (t.failed ? " has-failures" : "") + (only === id ? " active" : "")} aria-pressed={only === id} disabled={!misses && only !== id}
      title={misses ? `Show the ${misses === 1 ? "row" : `${misses} rows`} where “${label}” did not pass` : `Every row passed “${label}”`} onClick={() => setOnly(only === id ? null : id)}>
      <span>{label}</span><strong>{t.passed}/{scored}</strong>{t.error ? <small>{t.error} not scored</small> : null}{only === id ? <X size={12} aria-hidden="true" /> : null}
    </button>;
  })}</div>;
}

function Outcome({ r, label }: { r: EvalResult; label: string }) {
  const Icon = r.outcome === "passed" ? Check : r.outcome === "failed" ? X : Minus;
  return <span className={"ag-outcome is-" + r.outcome} title={`${label}: ${r.outcome === "error" ? "not scored" : r.outcome}${r.score !== null ? ` (${r.score}/5)` : ""}${r.reason ? `. ${r.reason}` : ""}`}><Icon size={12} aria-hidden="true" /><span className="hub-sr-only">{label} {r.outcome === "error" ? "not scored" : r.outcome}</span></span>;
}

/** The input column worth previewing: the one with the most text, so a comment wins over an id. */
function previewColumn(run: Run): string {
  const columns = run.definition.source.columns;
  const length = (c: string) => run.rows.reduce((a, r) => a + (r.input[c]?.length ?? 0), 0);
  return columns.reduce((best, c) => length(c) > length(best) ? c : best, columns[0]);
}

/** The rows of a run; the open row's trace shows in the right-hand panel. ↑ and ↓ step through the rows shown. */
function RowsTable({ run, rows, open, setOpen, labels }: { run: Run; rows: RowResult[]; open: number | null; setOpen: (row: number | null) => void; labels: Map<string, string> }) {
  const input = previewColumn(run), output = run.definition.output.columns[0]?.column;
  const row = run.rows.find((r) => r.index === open) ?? null, at = rows.findIndex((r) => r.index === open);
  const prev = at > 0 ? rows[at - 1] : null, next = at >= 0 && at < rows.length - 1 ? rows[at + 1] : null;
  useEffect(() => {
    if (!row) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || document.querySelector("dialog[open]")) return;
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]")) return;
      const to = e.key === "ArrowDown" ? next : e.key === "ArrowUp" ? prev : null;
      if (to) { e.preventDefault(); setOpen(to.index); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [row, prev, next, setOpen]);
  useEffect(() => { document.querySelector(".ag-rows-table tr.is-selected")?.scrollIntoView({ block: "nearest" }); }, [open]);

  return <>
    <div className="hub-table-wrap"><table className="hub-table ag-rows-table"><thead><tr><th>Row</th><th>{input}</th><th>{output ?? "Output"}</th><th>Checks</th></tr></thead>
      <tbody>{rows.map((r) => {
        const evals = rowEvals(r);
        return <tr key={r.index} className={"is-clickable" + (r.status === "failed" ? " is-failed" : "") + (open === r.index ? " is-selected" : "")} onClick={() => setOpen(open === r.index ? null : r.index)} aria-selected={open === r.index}>
          <td data-label="Row" className="ag-row-number">{rowNumber(r)}</td>
          <td data-label={input} className="ag-clip">{r.input[input] || <em className="is-muted">empty</em>}</td>
          <td data-label={output ?? "Output"} className="ag-clip">{r.status === "failed" ? <span className="ag-row-failed">Failed{r.steps.at(-1)?.error ? `: ${errorShort[r.steps.at(-1)!.error!.kind].toLowerCase()}` : ""}</span> : output ? r.output[output] : "—"}</td>
          <td data-label="Checks"><span className="ag-outcomes">{evals.map((e, i) => <Outcome key={i} r={e} label={labels.get(e.evalId) ?? e.evalId} />)}</span></td>
        </tr>;
      })}</tbody></table></div>
    {row ? <SidePanel title={<>Row {rowNumber(row)}{row.status === "failed" ? <span className="ag-side-failed">Failed</span> : null}</>} close={() => setOpen(null)}
      actions={<><button type="button" className="hub-icon-button is-small" aria-label="Previous row" title="Previous row (↑)" disabled={!prev} onClick={() => prev && setOpen(prev.index)}><ChevronUp size={15} /></button>
        <button type="button" className="hub-icon-button is-small" aria-label="Next row" title="Next row (↓)" disabled={!next} onClick={() => next && setOpen(next.index)}><ChevronDown size={15} /></button></>}>
      <RowTrace key={row.index} row={row} definition={run.definition} labels={labels} tryOut={run.trigger === "try"} />
    </SidePanel> : null}
  </>;
}

function RowTrace({ row, definition, labels, tryOut }: { row: RowResult; definition: Definition; labels: Map<string, string>; tryOut: boolean }) {
  return <div className="ag-trace">
    <section><h3>Input</h3><dl className="ag-kv">{Object.entries(row.input).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || <em>empty</em>}</dd></div>)}</dl></section>
    {row.steps.map((s) => {
      const step = definition.steps.find((x) => x.id === s.stepId);
      return <section key={s.stepId} className={s.error ? "has-error" : ""}>
        <h3>{step?.label ?? s.stepId}<small>{s.model} · {tokens(s.inputTokens)} in, {tokens(s.outputTokens)} out · {seconds(s.durationMs)}</small></h3>
        <details><summary>Prompt sent</summary>{s.instructions ? <pre className="ag-pre is-muted">{s.instructions}</pre> : null}<pre className="ag-pre">{s.prompt}</pre></details>
        {s.toolCalls.length ? <ToolCalls calls={s.toolCalls} /> : null}
        {s.error ? <>
          <div className="ag-trace-error" role="alert"><strong>{errorWhat[s.error.kind]}</strong><p>{s.error.message}</p></div>
          {s.rawOutput ? <><h4>What the model returned</h4><pre className="ag-pre is-code">{s.rawOutput}</pre></> : null}
        </> : <>
          <h4>Output</h4>
          {s.value !== null && typeof s.value === "object" ? <dl className="ag-kv">{Object.entries(s.value).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v === null ? <em>empty</em> : typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") || <em>none</em> : JSON.stringify(v)}</dd></div>)}</dl>
            : <div className="ag-output-text">{s.value ?? s.rawOutput ?? "—"}</div>}
        </>}
        <EvalResults results={s.evals} labels={labels} />
      </section>;
    })}
    {row.evals.length ? <section><h3>Checks on the finished row</h3><EvalResults results={row.evals} labels={labels} /></section> : null}
    {Object.keys(row.output).length ? <section><h3>{tryOut ? "Would be written" : "Written"}</h3><dl className="ag-kv">{Object.entries(row.output).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || <em>empty</em>}</dd></div>)}</dl></section> : null}
  </div>;
}

/** The tools the model called for this step, in order; each opens to its input and what came back. */
function ToolCalls({ calls }: { calls: ToolCall[] }) {
  return <><h4>Tool calls</h4><ol className="ag-tool-calls">{calls.map((c, i) => <li key={i} className={c.error ? "is-error" : c.skipped ? "is-skipped" : ""}>
    <details><summary><Wrench size={13} aria-hidden="true" /><strong>{toolName(c.tool)}</strong><span className="ag-tool-input">{Object.values(c.input).join(" · ")}</span>
      <span className="ag-tool-status">{c.skipped ? "Skipped in a try-out" : c.error ? "Failed" : seconds(c.durationMs)}</span></summary>
      <dl className="ag-kv">{Object.entries(c.input).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v || <em>empty</em>}</dd></div>)}</dl>
      {c.error ? <p className="ag-error">{c.error}</p> : c.skipped ? <p className="hub-help">This tool changes data, so a try-out does not run it. The model was told and carried on.</p> : <pre className="ag-pre">{c.output}</pre>}
    </details></li>)}</ol></>;
}

function EvalResults({ results, labels }: { results: EvalResult[]; labels: Map<string, string> }) {
  if (!results.length) return null;
  return <ul className="ag-eval-results">{results.map((r) => <li key={r.evalId} className={"is-" + r.outcome}><Outcome r={r} label={labels.get(r.evalId) ?? r.evalId} />
    <strong>{labels.get(r.evalId) ?? r.evalId}</strong>{r.score !== null ? <span className="ag-score">Scored {r.score} of 5</span> : r.outcome === "error" ? <span className="ag-score">Not scored</span> : null}
    {r.reason ? <span className="ag-eval-reason">{r.reason}</span> : null}</li>)}</ul>;
}

/** Eval ids to their labels, across every version a run may have used. */
export function evalLabelsFor(definitions: Definition[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const d of definitions) for (const e of [...d.steps.flatMap((s) => s.evals), ...d.evals]) map.set(e.id, e.label);
  return map;
}
