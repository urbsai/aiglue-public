"use client";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChevronRight, Database, FileText, ListChecks, Paperclip, Plus, ScrollText, Sheet, ThumbsUp, Trash2, Wrench, X } from "lucide-react";
import type { Connection } from "@/aiglue/api";
import { toolName, toolRef } from "@/aiglue/tools";
import type { Definition, Eval, Field as OutputField, Output, RuleCheck, Source, Step } from "@/aiglue/workflow";
import { MAX_ROWS, MAX_STEPS } from "@/aiglue/workflow";
import { Button, Field, SidePanel, api, errorMessage, useApiData } from "./parts";
import { defaultEvalLabel, issueAt, issuesUnder, keyFromLabel, namesBefore, newEval, newId, newStep, promptInputs, renameKey, stepOutputs, type Issues } from "./editor-model";

/**
 * The Build tab: a workflow read top to bottom, like a recipe. Source, then each step, then where
 * the output goes, then the checks on the finished row, joined by a line. An outline on the left
 * jumps between them; a step's optional parts open in the right-hand panel. Every change goes into
 * the draft; problems show next to the field they belong to.
 */

type Change = (next: Definition) => void;
const DEFAULT_MODEL = "claude-sonnet-5-5";
const sectionId = (part: string) => `build-${part}`;

export function WorkflowEditor({ draft, change, issues, disabled }: { draft: Definition; change: Change; issues: Issues; disabled: boolean }) {
  const models = useApiData(() => api().listModels(), []).data ?? [];
  const model = models[0]?.id ?? DEFAULT_MODEL;
  const modelIds = models.map((m) => m.id);
  const setStep = (i: number, step: Step) => change({ ...draft, steps: draft.steps.map((s, k) => (k === i ? step : s)) });
  const move = (i: number, by: number) => { const steps = [...draft.steps]; const [s] = steps.splice(i, 1); steps.splice(i + by, 0, s); change({ ...draft, steps }); };
  const [detail, setDetail] = useState<string | null>(null);
  const SourceIcon = draft.source.kind === "database" ? Database : draft.source.kind === "file" ? FileText : Sheet;
  const outline: OutlineItem[] = [
    { id: sectionId("source"), label: "Source", marker: <SourceIcon size={12} />, problems: issuesUnder(issues, "source").length + issuesUnder(issues, "maxRows").length },
    ...draft.steps.map((s, i) => ({ id: sectionId(s.id), label: s.label || `Step ${i + 1}`, marker: i + 1, problems: issuesUnder(issues, `steps.${i}`).length })),
    { id: sectionId("output"), label: "Output", marker: <FileText size={12} />, problems: issuesUnder(issues, "output").length },
    { id: sectionId("checks"), label: "Final checks", marker: <ListChecks size={12} />, problems: issuesUnder(issues, "evals").length },
  ];
  return <Details.Provider value={{ open: detail, set: setDetail, disabled }}><div className="ag-build">
    <Outline items={outline} />
    <fieldset className="ag-editor" disabled={disabled}>
      <Section id={sectionId("source")} marker={<SourceIcon size={13} />} title="Source" hint="The rows the workflow works through." problems={issuesUnder(issues, "source").length + issuesUnder(issues, "maxRows").length}>
        <SourceEditor source={draft.source} outputColumns={draft.output.columns.map((c) => c.column)} change={(source) => change({ ...draft, source: source as Source })} issues={issues} />
        <div className="ag-inline-field">
          <label htmlFor="ag-max-rows">Rows per run, at most</label>
          <input id="ag-max-rows" type="number" min={1} max={MAX_ROWS} value={draft.maxRows} onChange={(e) => change({ ...draft, maxRows: Math.round(Number(e.target.value) || 1) })} />
          <span className="hub-help">Up to {MAX_ROWS}. A try-out uses the first 3.</span>
          {issueAt(issues, "maxRows") ? <small className="ag-error">{issueAt(issues, "maxRows")}</small> : null}
        </div>
      </Section>
      {draft.steps.map((step, i) => <StepEditor key={step.id} step={step} index={i} draft={draft} models={modelIds} issues={issues}
        change={(s) => setStep(i, s)} rename={(to) => change(renameKey(draft, step.key, to))}
        actions={<>
          <button type="button" className="hub-icon-button is-small" aria-label="Move step up" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} /></button>
          <button type="button" className="hub-icon-button is-small" aria-label="Move step down" title="Move down" disabled={i === draft.steps.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></button>
          <button type="button" className="hub-icon-button is-small" aria-label="Delete step" title={draft.steps.length === 1 ? "A workflow needs at least one step" : "Delete step"} disabled={draft.steps.length === 1} onClick={() => change({ ...draft, steps: draft.steps.filter((_, k) => k !== i) })}><Trash2 size={14} /></button>
        </>} />)}
      <div className="ag-section is-add">
        <span className="ag-step-number is-add" aria-hidden="true"><Plus size={13} /></span>
        <div className="ag-section-main"><Button ghost disabled={draft.steps.length >= MAX_STEPS} onClick={() => change({ ...draft, steps: [...draft.steps, newStep(draft, model)] })}>Add a step</Button>
          {draft.steps.length >= MAX_STEPS ? <span className="hub-help">A workflow can have up to {MAX_STEPS} steps.</span> : null}</div>
      </div>
      <Section id={sectionId("output")} marker={<FileText size={13} />} title="Output" hint={draft.output.kind === "sheet" ? "Columns added next to the input rows in the source sheet." : "A file in storage with one row per input row."} problems={issuesUnder(issues, "output").length}>
        <OutputEditor draft={draft} change={(output) => change({ ...draft, output, source: output.kind === "file" && draft.source.kind === "sheet" ? { ...draft.source, skipDone: false } : draft.source })} issues={issues} />
      </Section>
      <Section id={sectionId("checks")} marker={<ListChecks size={13} />} title="Checks on the finished row" hint="Scored on every row. They never stop a run." problems={issuesUnder(issues, "evals").length}>
        {draft.evals.length ? null : <p className="ag-empty-note">No checks yet. Add one to score every finished row, with a simple rule or a question to a model.</p>}
        <EvalList evals={draft.evals} subjects={namesBefore(draft)} model={model} models={modelIds} change={(evals) => change({ ...draft, evals })} issues={issues} path="evals" />
      </Section>
    </fieldset>
  </div></Details.Provider>;
}

// Layout ---------------------------------------------------------------------------------------

type OutlineItem = { id: string; label: string; marker: ReactNode; problems: number };

/** The workflow's parts down the left; follows the scroll and jumps to a part on click. */
function Outline({ items }: { items: OutlineItem[] }) {
  const ref = useRef<HTMLElement>(null);
  const [active, setActive] = useState(items[0]?.id);
  const ids = items.map((i) => i.id).join(" ");
  useEffect(() => {
    const page = ref.current?.closest(".app-page");
    if (!page) return;
    const update = () => {
      const top = page.getBoundingClientRect().top + 96;
      let current = ids.split(" ")[0];
      for (const id of ids.split(" ")) { const el = document.getElementById(id); if (el && el.getBoundingClientRect().top <= top) current = id; }
      if (page.scrollTop > 0 && page.scrollTop + page.clientHeight >= page.scrollHeight - 4) current = ids.split(" ").at(-1)!;
      setActive(current);
    };
    update();
    page.addEventListener("scroll", update, { passive: true });
    return () => page.removeEventListener("scroll", update);
  }, [ids]);
  return <nav ref={ref} className="ag-outline" aria-label="Parts of this workflow">
    <ol>{items.map((item) => <li key={item.id}><button type="button" className={active === item.id ? "is-active" : ""} aria-current={active === item.id ? "location" : undefined}
      onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
      <span className="ag-outline-marker">{item.marker}</span><span className="ag-outline-label">{item.label}</span>{item.problems ? <span className="ag-outline-problems" title={`${item.problems} to fix`}>{item.problems}</span> : null}
    </button></li>)}</ol>
  </nav>;
}

function Section({ id, marker, title, hint, problems, actions, children, className = "" }: { id: string; marker: ReactNode; title: ReactNode; hint?: string; problems: number; actions?: ReactNode; children: ReactNode; className?: string }) {
  return <section id={id} className={"ag-section " + className + (problems ? " has-problems" : "")}>
    <span className="ag-step-number" aria-hidden="true">{marker}</span>
    <div className="ag-section-main">
      <header>{typeof title === "string" ? <h2>{title}</h2> : title}{hint ? <span className="ag-section-hint">{hint}</span> : null}
        {problems ? <span className="ag-problem-count" role="status">{problems === 1 ? "1 to fix" : `${problems} to fix`}</span> : null}
        {actions ? <div className="ag-section-actions">{actions}</div> : null}</header>
      <div className="ag-section-body">{children}</div>
    </div>
  </section>;
}

// Source ---------------------------------------------------------------------------------------

function SourceEditor({ source, outputColumns, change, issues }: { source: Source; outputColumns: string[]; change: (s: Source) => void; issues: Issues }) {
  const connections = useApiData(() => api().listConnections(), []).data ?? [];
  const files = useApiData(() => api().listFiles(), []).data ?? [];
  const [preview, setPreview] = useState<{ columns: string[]; rows: Record<string, string>[]; total: number; pending: number | null } | null>(null);
  const [error, setError] = useState("");
  async function load() {
    setError("");
    try {
      const p = await api().previewSource(source, { limit: 3, outputColumns });
      setPreview({ columns: p.columns, rows: p.rows.map((r) => r.values), total: p.totalRows, pending: p.pendingRows });
    } catch (e) { setPreview(null); setError(errorMessage(e)); }
  }
  return <>
    <div className="ag-segmented" role="radiogroup" aria-label="Source type">
      {(["sheet", "file", "database"] as const).map((kind) => <button key={kind} type="button" role="radio" aria-checked={source.kind === kind} className={source.kind === kind ? "active" : ""}
        onClick={() => source.kind !== kind && change(blankSource(kind, source.columns, connections))}>
        {kind === "sheet" ? <><Sheet size={13} />Google Sheet</> : kind === "file" ? <><FileText size={13} />File in storage</> : <><Database size={13} />Database</>}</button>)}
    </div>
    {source.kind === "database" ? <div className="ag-grid">
      <Field label="Connection" error={issueAt(issues, "source.connection")}><ConnectionSelect value={source.connection} kind="database" connections={connections} change={(connection) => change({ ...source, connection })} /></Field>
      <Field label="Query" hint="One query that only reads, such as SELECT account, region FROM accounts WHERE plan = 'Enterprise'. Each row of the result is one row for the workflow." error={issueAt(issues, "source.query")} wide>
        <textarea className="ag-code-input" rows={4} spellCheck={false} value={source.query} onChange={(e) => change({ ...source, query: e.target.value })} placeholder="SELECT … FROM …" /></Field>
    </div> : source.kind === "sheet" ? <div className="ag-grid is-3">
      <Field label="Connection" error={issueAt(issues, "source.connection")}><ConnectionSelect value={source.connection} kind="sheets" connections={connections} change={(connection) => change({ ...source, connection })} /></Field>
      <Field label="Spreadsheet" error={issueAt(issues, "source.spreadsheet")}><input value={source.spreadsheet} onChange={(e) => change({ ...source, spreadsheet: e.target.value })} placeholder="e.g. Partner questions" /></Field>
      <Field label="Tab" error={issueAt(issues, "source.tab")}><input value={source.tab} onChange={(e) => change({ ...source, tab: e.target.value })} placeholder="e.g. Sheet1" /></Field>
      <label className="ag-check ag-wide"><input type="checkbox" checked={source.skipDone} onChange={(e) => change({ ...source, skipDone: e.target.checked })} /><span>Only new rows: skip rows whose output columns are already filled in</span></label>
      {issueAt(issues, "source.skipDone") ? <small className="ag-error ag-wide">{issueAt(issues, "source.skipDone")}</small> : null}
    </div> : <div className="ag-grid is-file">
      <Field label="File" error={issueAt(issues, "source.path")}><input list="ag-files" value={source.path} onChange={(e) => change({ ...source, path: e.target.value })} placeholder="inputs/data.csv" /><datalist id="ag-files">{files.map((f) => <option key={f.path} value={f.path} />)}</datalist></Field>
      <Field label="Format"><select value={source.format} onChange={(e) => change({ ...source, format: e.target.value as "csv" })}><option value="csv">CSV</option><option value="json">JSON (a list of objects)</option><option value="jsonl">JSON lines</option></select></Field>
    </div>}
    <ColumnsField label="Columns the workflow uses" value={source.columns} available={preview?.columns ?? []} change={(columns) => change({ ...source, columns })} error={issueAt(issues, "source.columns") ?? issuesUnder(issues, "source.columns")[0]}
      action={<button type="button" className="ag-link-button" onClick={load}>{preview ? "Refresh preview" : "Preview the first rows"}</button>} />
    {error ? <p className="ag-error" role="alert">{error}</p> : null}
    {preview ? <div className="ag-preview">
      <p className="hub-help">{preview.total} row{preview.total === 1 ? "" : "s"} in the source{preview.pending !== null ? `, ${preview.pending} still to do` : ""}. The first {Math.min(3, preview.rows.length)}:</p>
      {preview.rows.length ? <div className="ag-table-scroll"><table className="ag-mini-table"><thead><tr>{source.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody>{preview.rows.map((r, i) => <tr key={i}>{source.columns.map((c) => <td key={c}>{r[c] || <em>empty</em>}</td>)}</tr>)}</tbody></table></div> : null}
    </div> : null}
  </>;
}

function blankSource(kind: Source["kind"], columns: string[], connections: Connection[]): Source {
  const first = (k: Connection["kind"], fallback: string) => connections.find((c) => c.kind === k)?.name ?? fallback;
  if (kind === "sheet") return { kind, connection: first("sheets", "team-sheets"), spreadsheet: "", tab: "", columns, skipDone: false };
  if (kind === "file") return { kind, path: "", format: "csv", columns };
  return { kind, connection: first("database", "warehouse"), query: "", columns };
}

function ConnectionSelect({ value, kind, connections, change }: { value: string; kind: Connection["kind"]; connections: Connection[]; change: (v: string) => void }) {
  const names = [...new Set([value, ...connections.filter((c) => c.kind === kind).map((c) => c.name)])];
  return <select value={value} onChange={(e) => change(e.target.value)}>{names.map((c) => <option key={c} value={c}>{connections.find((x) => x.name === c)?.label ?? c}</option>)}</select>;
}

function ColumnsField({ label, value, available, change, error, action }: { label: string; value: string[]; available: string[]; change: (v: string[]) => void; error?: string; action?: ReactNode }) {
  const [text, setText] = useState("");
  const add = (c: string) => { const name = c.trim(); if (name && !value.includes(name)) change([...value, name]); setText(""); };
  const unused = available.filter((c) => !value.includes(c));
  return <div className={"hub-field" + (error ? " ag-has-error" : "")}><div className="ag-field-label"><span>{label}</span>{action}</div>
    <div className="ag-chips ag-chip-box">{value.map((c) => <span key={c} className="ag-chip">{c}<button type="button" aria-label={`Remove ${c}`} onClick={() => change(value.filter((v) => v !== c))}><X size={12} /></button></span>)}
      <input className="ag-chip-input" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(text); } else if (e.key === "Backspace" && !text && value.length) change(value.slice(0, -1)); }} onBlur={() => add(text)} placeholder={value.length ? "Add another" : "Type a column name and press Enter"} aria-label="Add a column" /></div>
    {unused.length ? <div className="ag-chips ag-suggest"><span className="hub-help">Also in the source:</span>{unused.map((c) => <button key={c} type="button" className="ag-chip is-suggestion" onClick={() => add(c)}><Plus size={12} />{c}</button>)}</div> : null}
    {error ? <small className="ag-error" role="alert">{error}</small> : null}
  </div>;
}

// Steps ----------------------------------------------------------------------------------------

/** The values a step's prompt can bring in, grouped by where they come from. */
type NameGroup = { label: string; names: { name: string; short: string }[] };
function nameGroups(d: Definition, index: number): NameGroup[] {
  return [
    { label: "Row", names: d.source.columns.map((c) => ({ name: c, short: c })) },
    ...d.steps.slice(0, index).map((s, i) => ({ label: s.label || `Step ${i + 1}`, names: s.output.kind === "json" ? s.output.fields.map((f) => ({ name: `${s.key}.${f.name}`, short: f.name })) : [{ name: s.key, short: s.key }] })),
  ];
}

function StepEditor({ step, index, draft, models, change, rename, issues, actions }: { step: Step; index: number; draft: Definition; models: string[]; change: (s: Step) => void; rename: (key: string) => void; issues: Issues; actions: ReactNode }) {
  const at = `steps.${index}`;
  const groups = nameGroups(draft, index), known = namesBefore(draft, index);
  const files = useApiData(() => api().listFiles(), []).data ?? [];
  const label = step.label || `Step ${index + 1}`;
  const good = step.examples.filter((e) => e.kind === "good").length, bad = step.examples.length - good;
  const title = <div className="ag-step-title">
    <input className="ag-title-input" aria-label="Step name" value={step.label} onChange={(e) => change({ ...step, label: e.target.value })} placeholder={`Step ${index + 1}`} />
    <select className="ag-model-select" aria-label="Model" title="Model" value={step.model} onChange={(e) => change({ ...step, model: e.target.value })}>{[...new Set([step.model, ...models])].map((m) => <option key={m}>{m}</option>)}</select>
  </div>;
  return <Section id={sectionId(step.id)} marker={index + 1} title={title} problems={issuesUnder(issues, at).length} actions={actions} className="is-step">
    {issueAt(issues, `${at}.label`) ? <small className="ag-error">{issueAt(issues, `${at}.label`)}</small> : null}
    <PromptField label="Prompt" hint="Sent to the model for every row." value={step.prompt} groups={groups} known={known} change={(prompt) => change({ ...step, prompt })} error={issueAt(issues, `${at}.prompt`)} minRows={4} />
    <OutputFormatEditor step={step} change={change} issues={issues} at={at} rename={rename} />
    <div className="ag-details">
      <Detail id={`${step.id}:instructions`} icon={<ScrollText size={14} />} context={label} title="Standing instructions" summary={step.instructions ? oneLine(step.instructions) : "Optional: who the model is and rules for every row"} problems={issuesUnder(issues, `${at}.instructions`)}>
        <PromptField label="System prompt" hint="Who the model is and the rules it follows for every row." value={step.instructions} groups={groups} known={known} change={(instructions) => change({ ...step, instructions })} error={issueAt(issues, `${at}.instructions`)} minRows={10} autoFocus />
      </Detail>
      <Detail id={`${step.id}:examples`} icon={<ThumbsUp size={14} />} context={label} title="Examples" summary={step.examples.length ? [good ? `${good} good` : "", bad ? `${bad} bad` : ""].filter(Boolean).join(", ") : "None yet: show the model what good looks like"} problems={issuesUnder(issues, `${at}.examples`)}>
        <ExamplesEditor step={step} change={change} issues={issues} at={at} />
      </Detail>
      <Detail id={`${step.id}:references`} icon={<Paperclip size={14} />} context={label} title="Reference files" summary={step.references.length ? step.references.map((r) => r.split("/").at(-1)).join(", ") : "None"} problems={issuesUnder(issues, `${at}.references`)}>
        {files.length ? <><p className="hub-help">The model gets the full text of each file with every row, for example a glossary or a style guide.</p><div className="ag-check-list">{files.map((f) => <label key={f.path} className="ag-check"><input type="checkbox" checked={step.references.includes(f.path)} onChange={(e) => change({ ...step, references: e.target.checked ? [...step.references, f.path] : step.references.filter((p) => p !== f.path) })} /><span>{f.path}</span></label>)}</div></> : <p className="hub-help">Upload files on the Files page to give the model reference material, such as a glossary.</p>}
      </Detail>
      <Detail id={`${step.id}:tools`} icon={<Wrench size={14} />} context={label} title="Tools" summary={step.tools.length ? step.tools.map(toolName).join(", ") : "None: the model works from the prompt alone"} problems={issuesUnder(issues, `${at}.tools`).concat(issuesUnder(issues, `${at}.maxToolCalls`))}>
        <ToolsEditor step={step} change={change} />
      </Detail>
      <Detail id={`${step.id}:checks`} icon={<ListChecks size={14} />} context={label} title="Checks on this step" summary={step.evals.length ? step.evals.map((e) => e.label).join(", ") : "None"} problems={issuesUnder(issues, `${at}.evals`)}>
        <EvalList evals={step.evals} subjects={[...stepOutputs(step), ...known]} model={models[1] ?? models[0] ?? DEFAULT_MODEL} models={models} change={(evals) => change({ ...step, evals })} issues={issues} path={`${at}.evals`} defaultSubject={`{{${stepOutputs(step)[0]}}}`} />
      </Detail>
    </div>
  </Section>;
}

/** The tools the backend offers, grouped by server; ticking one lets the model call it for every row. */
function ToolsEditor({ step, change }: { step: Step; change: (s: Step) => void }) {
  const { data: servers, error } = useApiData(() => api().listTools(), []);
  const set = (ref: string, on: boolean) => change({ ...step, tools: on ? [...step.tools, ref] : step.tools.filter((t) => t !== ref) });
  const offered = new Set((servers ?? []).flatMap((s) => s.tools.map((t) => toolRef(s.name, t.name))));
  const missing = step.tools.filter((t) => servers && !offered.has(t));
  return <div className="ag-tools">
    <p className="hub-help">The model can call these while it works on each row, then answers with what they returned. Each call shows in the row&apos;s details on the Runs tab.</p>
    {error ? <p className="ag-error" role="alert">{error}</p> : null}
    {!servers && !error ? <p className="hub-help">Loading the tools…</p> : null}
    {servers?.length === 0 ? <p className="hub-help">No tools are set up on this server yet.</p> : null}
    {servers?.map((server) => <section key={server.name} className="ag-tool-server">
      <h3>{server.label}</h3>{server.description ? <p className="hub-help">{server.description}</p> : null}
      <div className="ag-tool-list">{server.tools.map((t) => { const ref = toolRef(server.name, t.name); return <label key={ref} className="ag-check ag-tool">
        <input type="checkbox" checked={step.tools.includes(ref)} onChange={(e) => set(ref, e.target.checked)} />
        <span><span className="ag-tool-name"><strong>{toolName(ref)}</strong>{t.effect === "write" ? <span className="ag-tool-effect" title="Not run on try-outs, which change nothing">Changes data</span> : null}</span><small>{t.description}</small></span>
      </label>; })}</div>
    </section>)}
    {missing.length ? <div className="hub-alert is-danger"><div><strong>Not available here</strong><p>{missing.join(", ")}. Runs will stop at this step until you remove {missing.length === 1 ? "it" : "them"}.</p></div><Button ghost onClick={() => change({ ...step, tools: step.tools.filter((t) => !missing.includes(t)) })}>Remove</Button></div> : null}
    {step.tools.length ? <div className="ag-inline-field">
      <label htmlFor={`${step.id}-max-calls`}>Tool calls per row, at most</label>
      <input id={`${step.id}-max-calls`} type="number" min={1} max={20} value={step.maxToolCalls} onChange={(e) => change({ ...step, maxToolCalls: Math.min(20, Math.max(1, Math.round(Number(e.target.value) || 1))) })} />
      <span className="hub-help">More than this stops the run, so a confused model cannot loop.</span>
    </div> : null}
  </div>;
}

const oneLine = (text: string) => { const t = text.replace(/\s+/g, " ").trim(); return t.length > 60 ? t.slice(0, 58) + "…" : t; };

/** Which detail of a step is open in the side panel; one at a time across the editor. */
const Details = createContext<{ open: string | null; set: (id: string | null) => void; disabled: boolean }>({ open: null, set: () => {}, disabled: false });

/** A row summarising one optional part of a step; it opens the part for editing in the right-hand panel. */
function Detail({ id, icon, context, title, summary, problems, children }: { id: string; icon: ReactNode; context: string; title: string; summary: string; problems: string[]; children: ReactNode }) {
  const { open, set, disabled } = useContext(Details);
  const isOpen = open === id;
  return <>
    <button type="button" className={"ag-detail" + (isOpen ? " is-open" : "")} aria-expanded={isOpen} onClick={() => set(isOpen ? null : id)}>
      <span className="ag-detail-icon">{icon}</span><strong>{title}</strong><span className="ag-detail-summary">{summary}</span>
      {problems.length ? <span className="ag-problem-count">{problems.length === 1 ? "1 to fix" : `${problems.length} to fix`}</span> : null}<ChevronRight size={14} aria-hidden="true" />
    </button>
    {isOpen ? <SidePanel title={<><span className="app-side-context">{context}</span><ChevronRight size={13} aria-hidden="true" />{title}</>} close={() => set(null)}>
      <fieldset className="ag-editor ag-side-editor" disabled={disabled}>{children}</fieldset>
    </SidePanel> : null}
  </>;
}

/**
 * A template box. Names in {{double braces}} are highlighted (in red when nothing by that name is available
 * here); the bar beneath inserts a name at the cursor. The box grows with its text.
 */
function PromptField({ label, hint, value, groups, known, change, error, minRows, autoFocus }: { label: string; hint?: string; value: string; groups: NameGroup[]; known: string[]; change: (v: string) => void; error?: string; minRows: number; autoFocus?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  function insert(name: string) {
    const el = ref.current, token = `{{${name}}}`;
    if (!el) { change(value + token); return; }
    const start = el.selectionStart ?? value.length, end = el.selectionEnd ?? value.length;
    change(value.slice(0, start) + token + value.slice(end));
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + token.length, start + token.length); });
  }
  const parts = value.split(/(\{\{[^{}]*\}\})/g);
  return <div className={"hub-field" + (error ? " ag-has-error" : "")}>
    <div className="ag-field-label"><label htmlFor={id}>{label}</label>{hint ? <span className="hub-help">{hint}</span> : null}</div>
    <div className="ag-prompt">
      <div className="ag-prompt-text">
        <div ref={mirror} className="ag-prompt-mirror" aria-hidden="true">{parts.map((p, i) => i % 2 ? <mark key={i} className={known.includes(p.slice(2, -2).trim()) ? "" : "is-unknown"}>{p}</mark> : p)}{"\n"}</div>
        <textarea id={id} ref={ref} value={value} onChange={(e) => change(e.target.value)} onScroll={(e) => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }} spellCheck style={{ minHeight: `calc(${minRows} * 1.5em + 18px)` }} />
      </div>
      {groups.some((g) => g.names.length) ? <div className="ag-prompt-insert" aria-label="Insert a value">
        <span className="ag-prompt-insert-label">Insert</span>
        {groups.filter((g) => g.names.length).map((g) => <span key={g.label} className="ag-insert-group"><em>{g.label}</em>
          {g.names.map((n) => <button key={n.name} type="button" title={`Insert {{${n.name}}}`} onMouseDown={(e) => e.preventDefault()} onClick={() => insert(n.name)}>{n.short}</button>)}</span>)}
      </div> : null}
    </div>
    {error ? <small className="ag-error" role="alert">{error}</small> : null}
  </div>;
}

function OutputFormatEditor({ step, change, issues, at, rename }: { step: Step; change: (s: Step) => void; issues: Issues; at: string; rename: (key: string) => void }) {
  const fields = step.output.kind === "json" ? step.output.fields : [];
  const setFields = (next: OutputField[]) => change({ ...step, output: { kind: "json", fields: next } });
  const setField = (i: number, f: OutputField) => setFields(fields.map((x, k) => (k === i ? f : x)));
  const [keyText, setKeyText] = useState(step.key);
  const [seenKey, setSeenKey] = useState(step.key);
  if (seenKey !== step.key) { setSeenKey(step.key); setKeyText(step.key); }
  const commitKey = () => { if (keyText !== step.key && /^[a-z][a-z0-9_]*$/.test(keyText)) rename(keyText); else setKeyText(step.key); };
  const keyError = issueAt(issues, `${at}.key`);
  return <div className="hub-field">
    <div className="ag-field-label">
      <span>Returns</span>
      <div className="ag-segmented is-small" role="radiogroup" aria-label="What the step returns">
        <button type="button" role="radio" aria-checked={step.output.kind === "text"} className={step.output.kind === "text" ? "active" : ""} onClick={() => change({ ...step, output: { kind: "text" } })}>Text</button>
        <button type="button" role="radio" aria-checked={step.output.kind === "json"} className={step.output.kind === "json" ? "active" : ""} onClick={() => step.output.kind !== "json" && setFields([{ name: "value", type: "text", description: "", options: [], required: true }])}>Named fields</button>
      </div>
      <label className="ag-key" title="Later steps, checks and the output use the result by this name. Renaming it updates them too.">
        <span>Used later as</span><code>{"{{"}</code><input aria-label="Name used in later steps" value={keyText} onChange={(e) => setKeyText(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))} onBlur={commitKey} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitKey(); } if (e.key === "Escape") setKeyText(step.key); }} /><code>{"}}"}</code>
      </label>
    </div>
    {keyError ? <small className="ag-error">{keyError}</small> : null}
    {step.output.kind === "json" ? <div className="ag-fields">
      <div className="ag-field-row is-head" aria-hidden="true"><span>Field</span><span>Type</span><span>Options or meaning</span><span>Required</span><span /></div>
      {fields.map((f, i) => <div key={i} className="ag-field-row">
        <input aria-label="Field name" value={f.name} onChange={(e) => setField(i, { ...f, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} placeholder="name" />
        <select aria-label="Field type" value={f.type} onChange={(e) => setField(i, { ...f, type: e.target.value as OutputField["type"], options: e.target.value === "choice" ? (f.options.length ? f.options : ["", ""]) : [] })}>
          <option value="text">Text</option><option value="number">Number</option><option value="yes_no">Yes or no</option><option value="choice">One of a list</option><option value="list">List of items</option>
        </select>
        {f.type === "choice" ? <input aria-label="Options, separated by commas" value={f.options.join(", ")} onChange={(e) => setField(i, { ...f, options: e.target.value.split(",").map((o) => o.trim()) })} placeholder="Option A, Option B" /> : <input aria-label="What it means" value={f.description} onChange={(e) => setField(i, { ...f, description: e.target.value })} placeholder="What it means (helps the model)" />}
        <span className="ag-field-required"><input type="checkbox" aria-label={`${f.name} is required`} checked={f.required} onChange={(e) => setField(i, { ...f, required: e.target.checked })} /></span>
        <button type="button" className="hub-icon-button is-small" aria-label={`Remove field ${f.name}`} title="Remove field" disabled={fields.length === 1} onClick={() => setFields(fields.filter((_, k) => k !== i))}><X size={14} /></button>
        {issuesUnder(issues, `${at}.output.fields.${i}`).map((m) => <small key={m} className="ag-error">{m}</small>)}
      </div>)}
      <Button ghost onClick={() => setFields([...fields, { name: `field_${fields.length + 1}`, type: "text", description: "", options: [], required: true }])}><Plus size={14} />Add a field</Button>
    </div> : <p className="hub-help">Plain text. Choose named fields to get separate values, such as a category and a score.</p>}
  </div>;
}

function ExamplesEditor({ step, change, issues, at }: { step: Step; change: (s: Step) => void; issues: Issues; at: string }) {
  const inputs = promptInputs(step);
  const set = (i: number, patch: Partial<Step["examples"][number]>) => change({ ...step, examples: step.examples.map((x, k) => (k === i ? { ...x, ...patch } : x)) });
  return <div className="ag-examples">
    <p className="hub-help">An example is a row and the answer you want for it. Good examples are shown to the model; good and bad ones both guide the checks that a model scores.</p>
    {step.examples.map((ex, i) => <div key={ex.id} className={"ag-example is-" + ex.kind}>
      <div className="ag-example-head">
        <strong>Example {i + 1}</strong>
        <div className="ag-segmented is-small" role="radiogroup" aria-label="Example kind">{(["good", "bad"] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={ex.kind === k} className={ex.kind === k ? "active" : ""} onClick={() => set(i, { kind: k })}>{k === "good" ? "Good" : "Bad"}</button>)}</div>
        <button type="button" className="hub-icon-button is-small" aria-label="Remove example" title="Remove example" onClick={() => change({ ...step, examples: step.examples.filter((_, k) => k !== i) })}><Trash2 size={14} /></button>
      </div>
      {inputs.map((name) => <Field key={name} label={name}><input value={ex.input[name] ?? ""} onChange={(e) => set(i, { input: { ...ex.input, [name]: e.target.value } })} placeholder={`The row's ${name}`} /></Field>)}
      <Field label={ex.kind === "good" ? "The answer you want" : "An answer you don't want"} error={issueAt(issues, `${at}.examples.${i}.output`)}><textarea rows={3} value={ex.output} onChange={(e) => set(i, { output: e.target.value })} /></Field>
      <Field label="Why"><input value={ex.note} onChange={(e) => set(i, { note: e.target.value })} placeholder="Optional: what makes it good or bad" /></Field>
      {issuesUnder(issues, `${at}.examples.${i}.input`).map((m) => <small key={m} className="ag-error">{m}</small>)}
    </div>)}
    <Button ghost onClick={() => change({ ...step, examples: [...step.examples, { id: newId("ex"), kind: "good", input: Object.fromEntries(inputs.map((n) => [n, ""])), output: "", note: "" }] })}><Plus size={14} />Add an example</Button>
  </div>;
}

// Evals ----------------------------------------------------------------------------------------

const ruleLabels: Record<RuleCheck["type"], string> = {
  not_empty: "Is not empty", min_words: "Has at least N words", max_words: "Has at most N words", contains: "Contains text", not_contains: "Does not contain text", matches: "Matches a pattern", number_between: "Is a number in a range",
};
function defaultCheck(type: RuleCheck["type"]): RuleCheck {
  switch (type) {
    case "min_words": return { type, value: 5 };
    case "max_words": return { type, value: 100 };
    case "contains": case "not_contains": return { type, text: "", caseSensitive: false };
    case "matches": return { type, pattern: "" };
    case "number_between": return { type, min: 0, max: null };
    default: return { type: "not_empty" };
  }
}

const evalKinds: { kind: Eval["kind"]; label: string; help: string }[] = [
  { kind: "rule", label: "Rule", help: "A fixed test, such as a word limit. Instant and free." },
  { kind: "criterion", label: "Yes/no question", help: "A model answers a yes/no question about the row." },
  { kind: "judge", label: "Score 1–5", help: "A model scores the row against a rubric; it passes at the score you choose." },
];

export function EvalList({ evals, subjects, model, models, change, issues, path, defaultSubject }: { evals: Eval[]; subjects: string[]; model: string; models: string[]; change: (e: Eval[]) => void; issues: Issues; path: string; defaultSubject?: string }) {
  const set = (i: number, e: Eval) => change(evals.map((x, k) => (k === i ? e : x)));
  const subject = defaultSubject ?? `{{${subjects.at(-1) ?? ""}}}`;
  const listId = `ag-subjects-${path.replace(/\./g, "-")}`;
  const setKind = (i: number, e: Eval, kind: Eval["kind"]) => { if (kind === e.kind) return; const next = newEval(kind, e.subject, model); set(i, { ...next, id: e.id, label: e.label === defaultEvalLabel[e.kind] ? next.label : e.label }); };
  return <div className="ag-evals">
    <datalist id={listId}>{subjects.map((s) => <option key={s} value={`{{${s}}}`} />)}</datalist>
    {evals.map((e, i) => <div key={e.id} className="ag-eval">
      <div className="ag-eval-head">
        <input aria-label="Check name" className="ag-eval-label" value={e.label} onChange={(v) => set(i, { ...e, label: v.target.value })} placeholder="Name this check" />
        <button type="button" className="hub-icon-button is-small" aria-label={`Remove check ${e.label}`} title="Remove check" onClick={() => change(evals.filter((_, k) => k !== i))}><Trash2 size={14} /></button>
      </div>
      {issueAt(issues, `${path}.${i}.label`) ? <small className="ag-error">{issueAt(issues, `${path}.${i}.label`)}</small> : null}
      <div className="ag-eval-kind">
        <div className="ag-segmented is-small" role="radiogroup" aria-label="Kind of check">{evalKinds.map((k) => <button key={k.kind} type="button" role="radio" aria-checked={e.kind === k.kind} className={e.kind === k.kind ? "active" : ""} onClick={() => setKind(i, e, k.kind)}>{k.label}</button>)}</div>
        <span className="hub-help">{evalKinds.find((k) => k.kind === e.kind)?.help}</span>
      </div>
      <div className="hub-form-grid">
        <Field label="Applies to" error={issueAt(issues, `${path}.${i}.subject`)}><input list={listId} value={e.subject} onChange={(v) => set(i, { ...e, subject: v.target.value })} /></Field>
        {e.kind === "rule" ? <Field label="Rule"><select value={e.check.type} onChange={(v) => set(i, { ...e, check: defaultCheck(v.target.value as RuleCheck["type"]) })}>{Object.entries(ruleLabels).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          : <Field label="Model"><select value={e.model} onChange={(v) => set(i, { ...e, model: v.target.value })}>{[...new Set([e.model, ...models])].map((m) => <option key={m}>{m}</option>)}</select></Field>}
        {e.kind === "rule" ? <RuleParams check={e.check} change={(check) => set(i, { ...e, check })} error={issuesUnder(issues, `${path}.${i}.check`)[0]} /> : null}
        {e.kind === "judge" ? <Field label="Passes at a score of"><select value={e.passScore} onChange={(v) => set(i, { ...e, passScore: Number(v.target.value) })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} or more</option>)}</select></Field> : null}
      </div>
      {e.kind === "judge" ? <Field label="Rubric" hint="How to score, in plain language." error={issueAt(issues, `${path}.${i}.rubric`)} wide><textarea rows={3} value={e.rubric} onChange={(v) => set(i, { ...e, rubric: v.target.value })} /></Field> : null}
      {e.kind === "criterion" ? <Field label="Question the model answers yes or no" hint="It can use values from the row, such as {{comment}}." error={issueAt(issues, `${path}.${i}.criterion`)} wide><textarea rows={3} value={e.criterion} onChange={(v) => set(i, { ...e, criterion: v.target.value })} /></Field> : null}
    </div>)}
    <Button ghost onClick={() => change([...evals, newEval("rule", subject, model)])}><Plus size={14} />Add a check</Button>
  </div>;
}

function RuleParams({ check, change, error }: { check: RuleCheck; change: (c: RuleCheck) => void; error?: string }) {
  switch (check.type) {
    case "min_words": case "max_words":
      return <Field label="Words" error={error}><input type="number" min={1} value={check.value} onChange={(e) => change({ ...check, value: Math.max(1, Math.round(Number(e.target.value) || 1)) })} /></Field>;
    case "contains": case "not_contains":
      return <Field label="Text" error={error}><input value={check.text} onChange={(e) => change({ ...check, text: e.target.value })} /></Field>;
    case "matches":
      return <Field label="Pattern (regular expression)" error={error}><input value={check.pattern} onChange={(e) => change({ ...check, pattern: e.target.value })} placeholder="^\d{4}-\d{2}$" /></Field>;
    case "number_between":
      return <Field label="From – to" error={error}><span className="ag-range"><input type="number" aria-label="Minimum" value={check.min ?? ""} onChange={(e) => change({ ...check, min: e.target.value === "" ? null : Number(e.target.value) })} /><span>–</span><input type="number" aria-label="Maximum" value={check.max ?? ""} onChange={(e) => change({ ...check, max: e.target.value === "" ? null : Number(e.target.value) })} /></span></Field>;
    default: return null;
  }
}

// Output ---------------------------------------------------------------------------------------

function OutputEditor({ draft, change, issues }: { draft: Definition; change: (o: Output) => void; issues: Issues }) {
  const out = draft.output, names = namesBefore(draft), lastOutputs = stepOutputs(draft.steps.at(-1)!);
  const setColumns = (columns: Output["columns"]) => change({ ...out, columns } as Output);
  return <>
    <div className="ag-segmented" role="radiogroup" aria-label="Output destination">
      <button type="button" role="radio" aria-checked={out.kind === "sheet"} disabled={draft.source.kind !== "sheet"} title={draft.source.kind !== "sheet" ? "Only when the source is a sheet" : undefined} className={out.kind === "sheet" ? "active" : ""} onClick={() => out.kind !== "sheet" && change({ kind: "sheet", columns: out.columns })}>Back into the sheet</button>
      <button type="button" role="radio" aria-checked={out.kind === "file"} className={out.kind === "file" ? "active" : ""} onClick={() => out.kind !== "file" && change({ kind: "file", path: "outputs/results.csv", format: "csv", columns: out.columns, includeInput: true })}>A file in storage</button>
    </div>
    {issueAt(issues, "output.kind") ? <p className="ag-error">{issueAt(issues, "output.kind")}</p> : null}
    {out.kind === "file" ? <div className="hub-form-grid">
      <Field label="File" error={issueAt(issues, "output.path")}><input value={out.path} onChange={(e) => change({ ...out, path: e.target.value })} /></Field>
      <Field label="Format"><select value={out.format} onChange={(e) => change({ ...out, format: e.target.value as "csv" })}><option value="csv">CSV</option><option value="json">JSON</option><option value="jsonl">JSON lines</option></select></Field>
      <label className="ag-check ag-wide"><input type="checkbox" checked={out.includeInput} onChange={(e) => change({ ...out, includeInput: e.target.checked })} /><span>Copy the input columns into each output row</span></label>
    </div> : null}
    <div className="ag-columns">
      <div className="ag-columns-head" aria-hidden="true"><span>Column</span><span>Value</span><span /></div>
      {out.columns.map((c, i) => <div key={i} className="ag-column-row">
        <input aria-label="Column name" value={c.column} onChange={(e) => setColumns(out.columns.map((x, k) => (k === i ? { ...x, column: e.target.value } : x)))} />
        <input aria-label={`Value for ${c.column}`} list="ag-output-values" value={c.value} onChange={(e) => setColumns(out.columns.map((x, k) => (k === i ? { ...x, value: e.target.value } : x)))} />
        <button type="button" className="hub-icon-button" aria-label={`Remove column ${c.column}`} disabled={out.columns.length === 1} onClick={() => setColumns(out.columns.filter((_, k) => k !== i))}><X size={14} /></button>
        {issuesUnder(issues, `output.columns.${i}`).map((m) => <small key={m} className="ag-error">{m}</small>)}
      </div>)}
      <datalist id="ag-output-values">{names.map((n) => <option key={n} value={`{{${n}}}`} />)}</datalist>
      <Button ghost onClick={() => { const name = lastOutputs.find((n) => !out.columns.some((c) => c.value === `{{${n}}}`)) ?? lastOutputs[0]; setColumns([...out.columns, { column: keyFromLabel(name.split(".").at(-1) ?? "value", out.columns.map((c) => c.column)), value: `{{${name}}}` }]); }}><Plus size={14} />Add a column</Button>
    </div>
  </>;
}
