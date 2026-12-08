"use client";
import { useState } from "react";
import { History, Plus, Search, Workflow as WorkflowIcon } from "lucide-react";
import type { RunSummary, WorkflowSummary } from "@/aiglue/api";
import { Button, Empty, HeaderTabs, PageBody, PageHeader, RunBadge, passRate, rateTone, when } from "./parts";
import { RunsTable } from "./runs";

type Filter = "all" | "never" | "failed" | "succeeded";
const filters: { value: Filter; label: string }[] = [{ value: "all", label: "All" }, { value: "never", label: "Not run" }, { value: "failed", label: "Failed" }, { value: "succeeded", label: "Succeeded" }];
const matches = (w: WorkflowSummary, f: Filter) => f === "all" || (f === "never" ? !w.lastRun : w.lastRun?.status === f);

/** Every workflow, one row each. */
export function WorkflowsHome({ workflows, open, create }: { workflows: WorkflowSummary[]; open: (id: string) => void; create: () => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const visible = workflows.filter((w) => matches(w, filter) && `${w.name} ${w.description}`.toLowerCase().includes(query.trim().toLowerCase()));
  const tabs = filters.map((f) => ({ ...f, count: workflows.filter((w) => matches(w, f.value)).length })).filter((f) => f.count || f.value === "all" || f.value === filter);
  return <>
    <PageHeader title="Workflows" tabs={<HeaderTabs label="Filter workflows" items={tabs} value={filter} change={setFilter} />}
      actions={<><label className="app-filter"><Search size={13} aria-hidden="true" /><input aria-label="Filter workflows by name" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter" /></label>
        <Button onClick={create}><Plus size={14} />New workflow</Button></>} />
    <PageBody flush>
      {!visible.length ? <Empty icon={query ? <Search size={18} /> : <WorkflowIcon size={18} />} title={query ? `Nothing matches “${query}”` : workflows.length ? "No workflows match this filter" : "No workflows yet"}
        actions={query || filter !== "all" ? <Button secondary onClick={() => { setQuery(""); setFilter("all"); }}>Show all</Button> : <Button onClick={create}><Plus size={14} />New workflow</Button>}>
        {workflows.length ? null : "Start from a template or an empty workflow. You can try it on a few rows before saving anything."}</Empty>
        : <div className="hub-table-wrap"><table className="hub-table"><thead><tr><th>Name</th><th>Last run</th><th className="is-num">Checks passed</th><th>Version</th><th className="is-num">Updated</th></tr></thead><tbody>
          {visible.map((w) => {
            const rate = w.lastRun ? passRate(w.lastRun.evals) : null;
            return <tr key={w.id} className="is-clickable" onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) open(w.id); }}>
              <td className="app-name-cell"><button className="hub-record-title" onClick={() => open(w.id)}>{w.name}</button>{w.description ? <span>{w.description}</span> : null}</td>
              <td>{w.lastRun ? <span className="app-inline"><RunBadge status={w.lastRun.status} /><small>{when(w.lastRun.createdAt)}</small></span> : <RunBadge status="never" />}</td>
              <td className={"is-num ag-rate" + rateTone(rate)}>{rate === null ? <span className="is-muted">—</span> : `${rate}%`}</td>
              <td>{w.latestVersion ? `v${w.latestVersion}` : <span className="is-muted">Draft</span>}</td>
              <td className="is-num is-muted">{when(w.updatedAt)}</td>
            </tr>;
          })}
        </tbody></table></div>}
    </PageBody>
  </>;
}

/** Every run of every workflow, newest first. */
export function RunsHome({ workflows, runs, openRun }: { workflows: WorkflowSummary[]; runs: RunSummary[]; openRun: (r: RunSummary) => void }) {
  const [scope, setScope] = useState<"runs" | "all">("runs");
  const visible = runs.filter((r) => scope === "all" || r.trigger !== "try");
  return <>
    <PageHeader title="Runs" tabs={<HeaderTabs label="Which runs" value={scope} change={setScope} items={[{ value: "runs", label: "Runs", count: runs.filter((r) => r.trigger !== "try").length }, { value: "all", label: "With try-outs", count: runs.length }]} />} />
    <PageBody flush>
      {visible.length ? <RunsTable runs={visible} open={openRun} workflows={workflows} /> : <Empty icon={<History size={18} />} title="No runs yet">Runs appear here once a workflow has run.</Empty>}
    </PageBody>
  </>;
}
