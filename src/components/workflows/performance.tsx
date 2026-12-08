"use client";
import { useState } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, ChevronRight, Gauge, ListChecks } from "lucide-react";
import type { RunSummary } from "@/aiglue/api";
import type { EvalResult, Run } from "@/aiglue/run";
import type { Definition, Eval, RuleCheck } from "@/aiglue/workflow";
import { TrendChart, type Point } from "../charts/charts";
import { Button, Empty, Panel, SidePanel, api, passRate, rateTone, seconds, tokens, useApiData, when } from "./parts";

/**
 * How the workflow does over time, for someone deciding what to improve next: the share of checks
 * passing per run, each check from weakest to strongest with its own trend, and the failures behind a
 * check with the reasons given. Try-outs are left out; they run on the unsaved draft.
 */

type Range = 10 | 30 | "all";
const ranges: { value: Range; label: string }[] = [{ value: 10, label: "Last 10 runs" }, { value: 30, label: "Last 30" }, { value: "all", label: "All" }];

type CheckInfo = { id: string; label: string; kind: Eval["kind"]; where: string; detail: string; current: boolean };
type CheckStats = CheckInfo & { passed: number; scored: number; errors: number; rate: number | null; series: (number | null)[]; last: { passed: number; scored: number; errors: number } | null };

const kindLabel: Record<Eval["kind"], string> = { rule: "Rule", criterion: "Yes/no question", judge: "Score 1–5" };

function ruleText(c: RuleCheck): string {
  switch (c.type) {
    case "not_empty": return "Is not empty.";
    case "min_words": return `Has at least ${c.value} words.`;
    case "max_words": return `Has at most ${c.value} words.`;
    case "contains": return `Contains “${c.text}”.`;
    case "not_contains": return `Does not contain “${c.text}”.`;
    case "matches": return `Matches the pattern ${c.pattern}`;
    case "number_between": return c.min !== null && c.max !== null ? `Is a number from ${c.min} to ${c.max}.` : c.min !== null ? `Is a number of at least ${c.min}.` : c.max !== null ? `Is a number of at most ${c.max}.` : "Is a number.";
  }
}
const evalDetail = (e: Eval) => e.kind === "rule" ? ruleText(e.check) : e.kind === "judge" ? `Passes at a score of ${e.passScore} or more. ${e.rubric}` : e.criterion;

/** What each check is, from the newest definition that has it. `definitions` runs newest first. */
function checkInfo(definitions: Definition[]): Map<string, CheckInfo> {
  const map = new Map<string, CheckInfo>();
  const current = new Set(definitions[0] ? [...definitions[0].steps.flatMap((s) => s.evals), ...definitions[0].evals].map((e) => e.id) : []);
  for (const d of definitions) {
    const add = (e: Eval, where: string) => { if (!map.has(e.id)) map.set(e.id, { id: e.id, label: e.label, kind: e.kind, where, detail: evalDetail(e), current: current.has(e.id) }); };
    for (const s of d.steps) for (const e of s.evals) add(e, s.label);
    for (const e of d.evals) add(e, "Finished row");
  }
  return map;
}

const versionLabel = (r: RunSummary) => r.workflowVersion === "draft" ? "Draft" : `v${r.workflowVersion}`;

export function PerformanceView({ runs, definitions, goBuild, openRun }: {
  runs: RunSummary[];
  /** The saved versions newest first, then the draft: where check names and details come from. */
  definitions: Definition[];
  goBuild: () => void;
  openRun: (runId: string, row: number) => void;
}) {
  const [range, setRange] = useState<Range>(10);
  const [openCheck, setOpenCheck] = useState<string | null>(null);
  const finished = runs.filter((r) => r.trigger !== "try" && (r.status === "succeeded" || r.status === "failed")).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (!finished.length) return <Empty icon={<Gauge size={18} />} title="Nothing to measure yet">Run a saved version to see how often its outputs pass their checks, and what each run costs. Try-outs are not counted, because they use the unsaved draft.</Empty>;

  const shown = range === "all" ? finished : finished.slice(-range);
  const info = checkInfo(definitions);

  // Headline numbers
  const scoredRuns = shown.filter((r) => passRate(r.evals) !== null);
  const lastScored = scoredRuns.at(-1), beforeScored = scoredRuns.at(-2);
  const lastRate = lastScored ? passRate(lastScored.evals)! : null;
  const change = lastRate !== null && beforeScored ? lastRate - passRate(beforeScored.evals)! : null;
  const stopped = shown.filter((r) => r.status === "failed").length;
  const runTokens = shown.map((r) => r.usage.inputTokens + r.usage.outputTokens), rows = shown.reduce((a, r) => a + r.rowsDone, 0);
  const sumTokens = runTokens.reduce((a, b) => a + b, 0), sumMs = shown.reduce((a, r) => a + r.usage.durationMs, 0);

  // The trend, with a marker where each version starts once there is more than one
  const trend: Point[] = scoredRuns.map((r) => ({ label: when(r.createdAt), value: passRate(r.evals)! }));
  const versions = [...new Set(scoredRuns.map(versionLabel))];
  const markers = versions.length > 1 ? scoredRuns.flatMap((r, i) => i === 0 || versionLabel(r) !== versionLabel(scoredRuns[i - 1]) ? [{ at: i, label: versionLabel(r) }] : []) : [];

  // Each check across the runs shown
  const ids = [...new Set(shown.flatMap((r) => Object.keys(r.evals)))];
  const checks: CheckStats[] = ids.map((id) => {
    const base = info.get(id) ?? { id, label: id, kind: "rule" as const, where: "", detail: "", current: false };
    let passed = 0, scored = 0, errors = 0;
    const series = shown.map((r) => {
      const t = r.evals[id]; if (!t) return null;
      passed += t.passed; scored += t.passed + t.failed; errors += t.error;
      return t.passed + t.failed ? Math.round(t.passed / (t.passed + t.failed) * 100) : null;
    });
    const lastRun = [...shown].reverse().find((r) => r.evals[id]), t = lastRun?.evals[id];
    return { ...base, passed, scored, errors, series, rate: scored ? Math.round(passed / scored * 100) : null, last: t ? { passed: t.passed, scored: t.passed + t.failed, errors: t.error } : null };
  }).sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101) || a.label.localeCompare(b.label));
  const definedChecks = definitions[0] ? definitions[0].steps.reduce((n, s) => n + s.evals.length, definitions[0].evals.length) : 0;
  const selected = checks.find((c) => c.id === openCheck) ?? null;

  // Versions side by side, once there is more than one
  const byVersion = versions.length > 1 || new Set(shown.map(versionLabel)).size > 1 ? [...Map.groupBy(shown, versionLabel)].map(([label, list]) => {
    let passed = 0, scored = 0;
    for (const r of list) for (const t of Object.values(r.evals)) { passed += t.passed; scored += t.passed + t.failed; }
    return { label, runs: list.length, rate: scored ? Math.round(passed / scored * 100) : null, tokens: Math.round(list.reduce((a, r) => a + r.usage.inputTokens + r.usage.outputTokens, 0) / list.length), last: list.at(-1)!.createdAt };
  }).reverse() : [];

  const Arrow = change === null ? null : change > 0 ? ArrowUpRight : change < 0 ? ArrowDownRight : ArrowRight;
  return <div className="ag-performance">
    <div className="ag-perf-head">
      <p>{shown.length === finished.length ? `${finished.length} ${finished.length === 1 ? "run" : "runs"}` : `The last ${shown.length} of ${finished.length} runs`}. Try-outs are not counted.</p>
      {finished.length > 10 ? <div className="ag-segmented is-small" role="group" aria-label="Runs to include">{ranges.map((r) => <button key={r.value} type="button" className={range === r.value ? "active" : ""} aria-pressed={range === r.value} onClick={() => setRange(r.value)}>{r.label}</button>)}</div> : null}
    </div>

    <dl className="ag-stats">
      <div>
        <dt>Checks passed, last run</dt>
        <dd className={rateTone(lastRate)}>{lastRate === null ? "—" : `${lastRate}%`}</dd>
        <small>{change === null || !Arrow ? (lastRate === null ? "No checks were scored" : "The first run with checks") : <span className={"ag-change" + (change > 0 ? " is-up" : change < 0 ? " is-down" : "")}><Arrow size={13} aria-hidden="true" />{change === 0 ? "Same as the run before" : `${Math.abs(change)} ${Math.abs(change) === 1 ? "point" : "points"} ${change > 0 ? "up" : "down"} on the run before`}</span>}</small>
      </div>
      <div><dt>Runs</dt><dd>{shown.length}</dd><small>{stopped ? `${stopped} stopped on an error` : "None stopped on an error"}</small></div>
      <div><dt>Tokens per run</dt><dd>{tokens(Math.round(sumTokens / shown.length))}</dd><small>{rows ? `About ${tokens(Math.round(sumTokens / rows))} per row` : "No rows finished"}</small></div>
      <div><dt>Model time per run</dt><dd>{seconds(Math.round(sumMs / shown.length))}</dd><small>{rows ? `About ${seconds(Math.round(sumMs / rows))} per row` : "No rows finished"}</small></div>
    </dl>

    <Panel title="Checks passed per run">
      {trend.length >= 2 ? <div className="ag-perf-chart"><TrendChart title="Checks passed per run" unit="%" points={trend} fixedRange={[0, 100]} showHeadline={false} markers={markers}
        source={`Share of scored checks that passed in each run${markers.length ? "; lines mark where a new version starts" : ""}. Checks a judge could not score are left out.`} /></div>
        : <p className="ag-perf-note">The trend appears after a second run with checks.</p>}
    </Panel>

    <Panel title="Checks" count={checks.length || undefined} actions={checks.length ? <span className="ag-perf-note">Weakest first</span> : undefined}>
      {checks.length ? <ul className="ag-check-list">
        <li className="ag-check-head" aria-hidden="true"><span>Check</span><span>Passed</span><span>Trend</span><span>Last run</span><span /></li>
        {checks.map((c) => <li key={c.id}><button type="button" className={"ag-check-row" + (openCheck === c.id ? " is-open" : "")} aria-expanded={openCheck === c.id} onClick={() => setOpenCheck(openCheck === c.id ? null : c.id)}>
          <span className="ag-check-name"><strong>{c.label}</strong><small>{[c.where, kindLabel[c.kind]].filter(Boolean).join(" · ")}{c.current ? "" : " · not in the latest version"}</small></span>
          <span className={"ag-meter" + rateTone(c.rate)}><i><b style={{ width: `${c.rate ?? 0}%` }} /></i><span>{c.rate === null ? "—" : `${c.rate}%`}</span></span>
          <Sparkline values={c.series} />
          <span className="ag-check-last">{c.last ? c.last.scored ? `${c.last.passed} of ${c.last.scored}` : "Not scored" : "—"}{c.last?.errors ? <small>{c.last.errors} not scored</small> : null}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button></li>)}
      </ul> : <div className="ag-perf-empty"><ListChecks size={16} aria-hidden="true" /><p>{definedChecks ? "These runs did not score any checks." : "This workflow has no checks yet. Checks score every output, so this page can show how often the results are good enough and where they fall short."}</p>{definedChecks ? null : <Button secondary onClick={goBuild}>Add a check</Button>}</div>}
    </Panel>

    {byVersion.length ? <Panel title="By version">
      <div className="hub-table-wrap"><table className="hub-table ag-version-table"><thead><tr><th>Version</th><th>Runs</th><th>Checks passed</th><th>Tokens per run</th><th>Last run</th></tr></thead>
        <tbody>{byVersion.map((v) => <tr key={v.label}><th scope="row">{v.label}</th><td>{v.runs}</td><td className={"ag-rate" + rateTone(v.rate)}>{v.rate === null ? "—" : `${v.rate}%`}</td><td>{tokens(v.tokens)}</td><td>{when(v.last)}</td></tr>)}</tbody></table></div>
    </Panel> : null}

    {selected ? <SidePanel title={<><span className="app-side-context">Checks</span><ChevronRight size={13} aria-hidden="true" />{selected.label}</>} close={() => setOpenCheck(null)}>
      <CheckDetail check={selected} runs={shown} openRun={openRun} />
    </SidePanel> : null}
  </div>;
}

/** A small line of a check's pass rate per run, on a fixed 0–100 scale; gaps where a run did not score it. */
export function Sparkline({ values }: { values: (number | null)[] }) {
  const w = 88, h = 24, pad = 3, n = values.length;
  const x = (i: number) => n > 1 ? pad + i / (n - 1) * (w - pad * 2) : w / 2, y = (v: number) => pad + (100 - v) / 100 * (h - pad * 2);
  const points = values.map((v, i) => v === null ? null : [x(i), y(v)] as const);
  const path = points.reduce((d, p, i) => p ? d + `${d && points[i - 1] ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}` : d, "");
  const last = points.findLast((p) => p);
  return <svg className="ag-sparkline" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
    <line x1={pad} x2={w - pad} y1={h - pad} y2={h - pad} />
    {path ? <path d={path} /> : null}
    {last ? <circle cx={last[0]} cy={last[1]} r={2.5} /> : null}
  </svg>;
}

type Failure = { runId: string; index: number; at: string; row: string; input: string; output: string; result: EvalResult };
const MAX_FAILURES = 12;

/** Where a check falls short: what it tests, its numbers, and the latest failures with the reasons given. */
function CheckDetail({ check, runs, openRun }: { check: CheckStats; runs: RunSummary[]; openRun: (runId: string, row: number) => void }) {
  const withFailures = [...runs].reverse().filter((r) => { const t = r.evals[check.id]; return t && (t.failed || t.error); }).slice(0, 5);
  const key = withFailures.map((r) => r.id).join(",");
  const { data, error } = useApiData(() => Promise.all(withFailures.map((r) => api().getRun(r.id))), [check.id, key]);
  const failures = data ? data.flatMap((run) => failuresIn(run, check.id)).slice(0, MAX_FAILURES) : [];
  const ran = runs.filter((r) => r.evals[check.id]).length;

  return <div className="ag-check-detail">
    <p className="ag-check-kind">{[check.where, kindLabel[check.kind]].filter(Boolean).join(" · ")}</p>
    {check.detail ? <blockquote className="ag-check-rule">{check.detail}</blockquote> : null}
    <dl className="ag-check-numbers">
      <div><dt>Passed</dt><dd className={rateTone(check.rate)}>{check.rate === null ? "—" : `${check.rate}%`}</dd></div>
      <div><dt>Outputs scored</dt><dd>{check.scored}</dd></div>
      <div><dt>Not scored</dt><dd>{check.errors}</dd></div>
    </dl>
    <p className="ag-perf-note">Across {ran === 1 ? "1 run" : `${ran} runs`}{check.current ? "" : ". This check is not in the latest version"}.</p>

    <h3 className="ag-side-heading">Latest failures</h3>
    {!withFailures.length ? <p className="ag-perf-note">Nothing failed this check in these runs.</p>
      : error ? <p className="ag-error">{error}</p>
      : !data ? <p className="ag-perf-note">Loading…</p>
      : <ul className="ag-failures">{failures.map((f, i) => <li key={i} className="ag-failure">
        <div className="ag-failure-head"><strong>{f.row}</strong>{f.input ? <span title={f.input}>{f.input}</span> : null}<button type="button" className="ag-link-button" title="Open this row in its run" aria-label={`Open ${f.row} in the run from ${when(f.at)}`} onClick={() => openRun(f.runId, f.index)}>{when(f.at)}</button></div>
        {f.output ? <p className="ag-failure-output">{f.output}</p> : null}
        <p className={"ag-failure-reason" + (f.result.outcome === "error" ? " is-error" : "")}>
          {f.result.outcome === "error" ? "Not scored. " : f.result.score !== null ? `Scored ${f.result.score}. ` : ""}{f.result.reason || (f.result.outcome === "error" ? "The judge gave no answer." : "No reason given.")}
        </p>
      </li>)}</ul>}
    {data && failures.length === MAX_FAILURES ? <p className="ag-perf-note">Showing the latest {MAX_FAILURES}. Open a run to see every row.</p> : null}
  </div>;
}

const clip = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + "…" : s;
const asText = (v: unknown) => v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);

function failuresIn(run: Run, evalId: string): Failure[] {
  const out: Failure[] = [];
  const firstColumn = run.definition.source.columns[0];
  for (const row of run.rows) {
    const base = { runId: run.id, index: row.index, at: run.createdAt, row: `Row ${row.sourceRow ?? row.index + 1}`, input: clip(row.input[firstColumn] ?? Object.values(row.input)[0] ?? "", 120) };
    for (const step of row.steps) for (const result of step.evals) if (result.evalId === evalId && result.outcome !== "passed") out.push({ ...base, output: clip(asText(step.value ?? step.rawOutput), 400), result });
    for (const result of row.evals) if (result.evalId === evalId && result.outcome !== "passed") out.push({ ...base, output: clip(Object.entries(row.output).map(([k, v]) => `${k}: ${v}`).join("\n"), 400), result });
  }
  return out;
}
