"use client";
import type { ReactNode } from "react";
import { ArrowRight, Check, Database, FileText, FlaskConical, History, ListChecks, Pencil, Play, Sheet, TriangleAlert } from "lucide-react";
import type { RunSummary } from "@/aiglue/api";
import type { Definition, Workflow } from "@/aiglue/workflow";
import { draftChanges, sourceLabel } from "./editor-model";
import { Sparkline } from "./performance";
import { errorShort } from "./runs";
import { Button, Panel, RunBadge, isActive, passRate, rateTone, when } from "./parts";

/**
 * A workflow at a glance, for deciding what to do next: where it is on the way to its first run, how
 * its runs are going, what it does step by step, and what the draft changes since the last version.
 */

export type OverviewActions = {
  /** Opens Build, scrolled to a section ("build-source", "build-<step id>", "build-checks") or the first problem. */
  goBuild: (section?: string | "problems") => void;
  openRun: (runId: string, row?: number | null) => void;
  openPerformance: () => void;
  tryIt: () => void;
  runIt: () => void;
  saveVersion: () => void;
  editDetails: () => void;
};

type Props = OverviewActions & { workflow: Workflow; draft: Definition; runs: RunSummary[]; problems: number; draftAhead: boolean; dirty: boolean; busy: boolean; labels: Map<string, string> };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const finished = (r: RunSummary) => r.status === "succeeded" || r.status === "failed";

export function Overview(props: Props) {
  const { workflow, draft, runs, draftAhead, dirty, goBuild, editDetails } = props;
  const latest = workflow.versions.at(-1) ?? null;
  const real = runs.filter((r) => r.trigger !== "try");
  const last = real[0] ?? null;
  const rate = last ? passRate(last.evals) : null;
  const source = sourceLabel(draft.source);
  const output = draft.output.kind === "sheet" ? "Back into the sheet" : draft.output.path;
  const evalCount = draft.steps.reduce((n, s) => n + s.evals.length, draft.evals.length);
  const models = [...new Set(draft.steps.map((s) => s.model))];
  const changes = latest && draftAhead ? draftChanges(latest.definition, draft) : [];
  const started = real.some((r) => r.status === "succeeded");

  return <div className="ag-overview">
    <div className="ag-overview-main">
      <h2 className="ag-record-title">{workflow.name}</h2>
      {workflow.description ? <p className="ag-description">{workflow.description}</p> : <button type="button" className="ag-description is-empty" onClick={editDetails}>Add a description…</button>}

      {started ? <NextStep {...props} /> : <GettingStarted {...props} />}
      {real.length ? <Health {...props} /> : null}

      <Panel title="Steps" actions={<Button ghost onClick={() => goBuild()}><Pencil size={13} />Edit</Button>}>
        <ol className="ag-recipe">
          <RecipeItem icon={draft.source.kind === "database" ? <Database size={13} /> : <Sheet size={13} />} title={source || "No source yet"} detail={`Source · ${draft.source.columns.join(", ") || "no columns yet"}${draft.source.kind === "sheet" && draft.source.skipDone ? " · only new rows" : ""} · up to ${draft.maxRows} rows a run`} open={() => goBuild("build-source")} />
          {draft.steps.map((s, i) => <RecipeItem key={s.id} icon={i + 1} title={s.label} open={() => goBuild(`build-${s.id}`)}
            detail={`${s.model} · ${s.output.kind === "json" ? `returns ${s.output.fields.map((f) => f.name).join(", ")}` : "returns text"}${s.evals.length ? ` · ${plural(s.evals.length, "check")}` : ""}${s.examples.length ? ` · ${plural(s.examples.length, "example")}` : ""}${s.references.length ? ` · ${plural(s.references.length, "reference file")}` : ""}${s.tools.length ? ` · ${plural(s.tools.length, "tool")}` : ""}`} />)}
          <RecipeItem icon={<FileText size={13} />} title={output} open={() => goBuild("build-output")} detail={`Output · ${draft.output.columns.map((c) => c.column).join(", ")}`} />
          {draft.evals.length ? <RecipeItem icon={<ListChecks size={13} />} title="Final checks" open={() => goBuild("build-checks")} detail={draft.evals.map((e) => e.label).join(", ")} /> : null}
        </ol>
      </Panel>

      <Panel title="Versions" count={workflow.versions.length || undefined}>
        <ul className="ag-versions">
          {draftAhead && latest ? <li className="is-draft"><strong>Draft</strong><div>
            <span>{dirty ? "Unsaved changes. Save them to keep them." : changes.length ? `Changed since v${latest.number}:` : `Changed since v${latest.number}.`}</span>
            {changes.length ? <ul className="ag-changes">{changes.map((c) => <li key={c}>{c}</li>)}</ul> : null}
          </div>{dirty ? null : <Button secondary onClick={props.saveVersion} disabled={props.problems > 0}><History size={13} />Save version {workflow.versions.length + 1}</Button>}</li> : null}
          {[...workflow.versions].reverse().map((v) => <li key={v.number}><strong>v{v.number}</strong><span>{v.note || <em>No note</em>}{v.number === latest?.number ? <small className="ag-version-tag">Runs use this</small> : null}</span><small>{when(v.savedAt)}</small></li>)}
        </ul>
        {!workflow.versions.length ? <p className="hub-help">No versions yet. Runs use a saved version, so save one once a try-out looks right.</p> : null}
      </Panel>
    </div>

    <aside className="ag-props" aria-label="Properties">
      <dl>
        <div><dt>Last run</dt><dd>{last ? <button type="button" className="ag-prop-link" onClick={() => props.openRun(last.id)}><RunBadge status={last.status} /><small>{when(last.createdAt)}</small></button> : <span className="is-muted">Not run yet</span>}</dd></div>
        <div><dt>Checks passed</dt><dd className={"ag-rate" + rateTone(rate)}>{rate === null ? <span className="is-muted">—</span> : `${rate}%`}</dd></div>
        <div><dt>Version</dt><dd>{latest ? `v${latest.number}` : <span className="is-muted">None saved</span>}{latest && draftAhead ? <small> · draft ahead</small> : null}</dd></div>
        <div><dt>Source</dt><dd>{source || <span className="is-muted">Not set</span>}</dd></div>
        <div><dt>Output</dt><dd>{output}</dd></div>
        <div><dt>{models.length === 1 ? "Model" : "Models"}</dt><dd>{models.join(", ")}</dd></div>
        <div><dt>Checks</dt><dd>{evalCount || <span className="is-muted">None</span>}</dd></div>
        <div><dt>Created</dt><dd>{when(workflow.createdAt)}</dd></div>
        <div><dt>Updated</dt><dd>{when(workflow.updatedAt)}</dd></div>
      </dl>
    </aside>
  </div>;
}

function RecipeItem({ icon, title, detail, open }: { icon: ReactNode; title: string; detail: string; open: () => void }) {
  return <li><button type="button" className="ag-recipe-item" onClick={open} title="Open in Build"><span className="ag-recipe-icon">{icon}</span><div><strong>{title}</strong><small>{detail}</small></div><ArrowRight size={13} aria-hidden="true" /></button></li>;
}

type Stage = { key: string; label: string; done: boolean };

/** The way to a workflow's first good run: build, try, save a version, run. Shown until a run succeeds. */
function GettingStarted({ workflow, runs, problems, dirty, busy, goBuild, openRun, tryIt, runIt, saveVersion }: Props) {
  const tries = runs.filter((r) => r.trigger === "try"), real = runs.filter((r) => r.trigger !== "try");
  const latest = workflow.versions.at(-1) ?? null, lastTry = tries[0] ?? null, lastReal = real[0] ?? null;
  const stages: Stage[] = [
    { key: "build", label: "Build it", done: problems === 0 },
    { key: "try", label: "Try it on 3 rows", done: runs.length > 0 },
    { key: "save", label: "Save a version", done: !!latest },
    { key: "run", label: "Run it", done: real.some((r) => r.status === "succeeded") },
  ];
  const current = stages.find((s) => !s.done)?.key ?? "run";
  let title: string, text: ReactNode, action: ReactNode;
  if (current === "build") {
    title = problems === 1 ? "1 thing to fix in the draft" : `${problems} things to fix in the draft`;
    text = "The draft needs these before it can be tried or saved.";
    action = <Button onClick={() => goBuild("problems")}>Show me<ArrowRight size={14} /></Button>;
  } else if (current === "try") {
    title = "Try it on a few rows";
    text = "Runs the draft on the first 3 rows, so you can read each prompt, output and check. Nothing is written.";
    action = <Button onClick={tryIt} disabled={busy}><FlaskConical size={14} />Try on 3 rows</Button>;
  } else if (current === "save") {
    title = "Happy with the results? Save a version";
    text = <>Runs use a saved version, so every result traces back to exactly what ran.{lastTry ? <> <button type="button" className="ag-link" onClick={() => openRun(lastTry.id)}>See the last try-out</button></> : null}</>;
    action = dirty ? <span className="hub-help">Save your changes first.</span> : <Button onClick={saveVersion}><History size={14} />Save version 1</Button>;
  } else if (lastReal && isActive(lastReal)) {
    title = `v${lastReal.workflowVersion} is running`;
    text = lastReal.plannedRows ? `${lastReal.rowsDone} of ${lastReal.plannedRows} rows done.` : "Starting…";
    action = <Button secondary onClick={() => openRun(lastReal.id)}>Watch it<ArrowRight size={14} /></Button>;
  } else if (lastReal?.status === "failed" || lastReal?.status === "cancelled") {
    title = lastReal.status === "failed" ? `The last run stopped: ${errorShort[lastReal.error!.kind].toLowerCase()}` : "The last run was cancelled";
    text = lastReal.status === "failed" ? lastReal.error!.message : "Run it again when you are ready.";
    action = <>{lastReal.error?.rowIndex != null ? <Button secondary onClick={() => openRun(lastReal.id, lastReal.error!.rowIndex)}>Show the row</Button> : null}<Button onClick={runIt} disabled={busy}><Play size={14} />Run v{latest!.number}</Button></>;
  } else {
    title = `Run v${latest!.number} on every row`;
    text = "Processes up to the workflow's row limit and writes the output. You can watch each row as it finishes.";
    action = <Button onClick={runIt} disabled={busy}><Play size={14} />Run v{latest!.number}</Button>;
  }
  return <section className="ag-start" aria-label="Getting started">
    <ol className="ag-stages">{stages.map((s, i) => <li key={s.key} className={s.done ? "is-done" : s.key === current ? "is-current" : ""} aria-current={s.key === current ? "step" : undefined}>
      <span className="ag-stage-dot">{s.done ? <Check size={12} aria-hidden="true" /> : i + 1}</span><span>{s.label}</span>
    </li>)}</ol>
    <div className="ag-start-body"><div><strong>{title}</strong><p>{text}</p></div><div className="hub-actions">{action}</div></div>
  </section>;
}

/** Once the workflow has run, the one thing most worth doing next, if anything. */
function NextStep({ workflow, runs, problems, draftAhead, dirty, busy, labels, goBuild, openRun, openPerformance, tryIt, saveVersion, draft }: Props) {
  const latest = workflow.versions.at(-1)!, last = runs.find((r) => r.trigger !== "try")!;
  const evalCount = draft.steps.reduce((n, s) => n + s.evals.length, draft.evals.length);
  const weakest = Object.entries(last.evals).map(([id, t]) => ({ id, ...t, scored: t.passed + t.failed })).filter((t) => t.scored)
    .map((t) => ({ ...t, rate: Math.round(t.passed / t.scored * 100) })).sort((a, b) => a.rate - b.rate)[0];
  let tone = "", title: string, text: ReactNode, action: ReactNode = null;
  if (isActive(last)) {
    title = `v${last.workflowVersion} is running`; text = last.plannedRows ? `${last.rowsDone} of ${last.plannedRows} rows done.` : "Starting…";
    action = <Button ghost onClick={() => openRun(last.id)}>Watch it<ArrowRight size={14} /></Button>;
  } else if (problems) {
    tone = " is-warning"; title = problems === 1 ? "1 thing to fix in the draft" : `${problems} things to fix in the draft`; text = "Fix them before trying or saving.";
    action = <Button ghost onClick={() => goBuild("problems")}>Show me<ArrowRight size={14} /></Button>;
  } else if (last.status === "failed") {
    tone = " is-danger"; title = `The last run stopped: ${errorShort[last.error!.kind].toLowerCase()}`; text = last.error!.message;
    action = <Button ghost onClick={() => openRun(last.id, last.error!.rowIndex)}>{last.error!.rowIndex != null ? "Show the row" : "Open the run"}<ArrowRight size={14} /></Button>;
  } else if (draftAhead && !dirty) {
    title = `The draft has changes not in v${latest.number}`; text = "Try them, then save a version so runs use them.";
    action = <><Button ghost onClick={tryIt} disabled={busy}><FlaskConical size={14} />Try on 3 rows</Button><Button ghost onClick={saveVersion}><History size={14} />Save v{latest.number + 1}</Button></>;
  } else if (!evalCount) {
    title = "Add a check"; text = "Checks score every output, so you can see how good the results are.";
    action = <Button ghost onClick={() => goBuild("build-checks")}><ListChecks size={14} />Add a check</Button>;
  } else if (weakest && weakest.rate < 60) {
    tone = " is-warning"; title = `“${labels.get(weakest.id) ?? weakest.id}” passed ${weakest.passed} of ${weakest.scored} on the last run`;
    text = "See which outputs failed and why.";
    action = <Button ghost onClick={openPerformance}>See why<ArrowRight size={14} /></Button>;
  } else return null;
  // One quiet line under the description: colour only on the icon, so it guides without shouting.
  return <div className={"ag-next" + tone}>{tone ? <TriangleAlert size={14} aria-hidden="true" /> : <ArrowRight size={14} aria-hidden="true" />}<p><strong>{title}.</strong> {text}</p><div className="ag-next-actions">{action}</div></div>;
}

/** How the runs are going: the last run, its pass rate and change, a trend, and the latest runs. */
function Health({ runs, openRun, openPerformance }: Props) {
  const real = runs.filter((r) => r.trigger !== "try"), last = real[0];
  const scored = real.filter((r) => finished(r) && passRate(r.evals) !== null);
  const rate = scored[0] ? passRate(scored[0].evals)! : null, before = scored[1] ? passRate(scored[1].evals)! : null;
  const change = rate !== null && before !== null ? rate - before : null;
  const trend = scored.slice(0, 12).reverse().map((r) => passRate(r.evals));
  return <Panel title="How it is going" actions={<Button ghost onClick={openPerformance}>Performance<ArrowRight size={13} /></Button>}>
    <div className="ag-health">
      <div><span>Last run</span><button type="button" className="ag-prop-link" onClick={() => openRun(last.id)}><RunBadge status={last.status} /><small>{when(last.createdAt)}</small></button></div>
      <div><span>Checks passed</span><strong className={"ag-rate" + rateTone(rate)}>{rate === null ? "—" : `${rate}%`}</strong>{change !== null ? <small>{change === 0 ? "same as before" : `${change > 0 ? "+" : "−"}${Math.abs(change)} points`}</small> : null}</div>
      <div><span>Runs</span><strong>{real.length}</strong><small>{real.filter((r) => r.status === "failed").length ? `${real.filter((r) => r.status === "failed").length} stopped` : "none stopped"}</small></div>
      {trend.length > 1 ? <div className="ag-health-trend" title="Checks passed per run, oldest to newest"><Sparkline values={trend} /></div> : null}
    </div>
    <ul className="ag-recent">{runs.slice(0, 4).map((r) => {
      const p = passRate(r.evals);
      return <li key={r.id}><button type="button" onClick={() => openRun(r.id)}>
        <RunBadge status={r.status} /><span>{when(r.createdAt)}</span><span className="is-muted">{r.trigger === "try" ? "Try-out · draft" : `Run · v${r.workflowVersion}`}</span>
        <span className={"ag-rate" + rateTone(p)}>{p === null ? "" : `${p}% passed`}</span><ArrowRight size={13} aria-hidden="true" />
      </button></li>;
    })}</ul>
  </Panel>;
}
