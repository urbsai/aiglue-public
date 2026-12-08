"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowDownToLine, Copy, FlaskConical, History, MoreHorizontal, Pencil, Play, Trash2 } from "lucide-react";
import { ApiError } from "@/aiglue/api";
import { workflowJson, type Definition, type Workflow } from "@/aiglue/workflow";
import { WORKFLOW_TABS, type WorkflowTab } from "@/ui/route";
import { downloadFile } from "@/lib/download";
import { Modal } from "../shell/dialogs";
import { WorkflowEditor } from "./editor";
import { draftIssues } from "./editor-model";
import { PerformanceView } from "./performance";
import { Overview } from "./overview";
import { RunDetail, RunsPanel, evalLabelsFor } from "./runs";
import { Button, Field, HeaderTabs, PageBody, PageHeader, api, errorMessage, isActive, useApiData } from "./parts";


type Props = {
  id: string;
  tab: WorkflowTab;
  runId: string | null;
  /** The row of the open run whose trace is showing. */
  row: number | null;
  /** Opens a tab, and on Runs optionally one run at one row; `replace` keeps it out of the history. */
  show: (tab: WorkflowTab, runId?: string | null, row?: number | null, replace?: boolean) => void;
  /** Tells the app whether there are unsaved edits, so it can guard navigation. */
  onDirty: (dirty: boolean) => void;
  notify: (message: string) => void;
  toList: () => void;
  openWorkflow: (id: string) => void;
  onDeleted: () => void;
};

export function WorkflowPage({ id, tab, runId, row, show, onDirty, notify, toList, openWorkflow, onDeleted }: Props) {
  const { data: workflow, error: loadError } = useApiData(() => api().getWorkflow(id), [id]);
  const runs = useApiData(() => api().listRuns({ workflowId: id }), [id]).data ?? [];
  const [edit, setEdit] = useState<{ draft: Definition; base: number } | null>(null);
  const [problem, setProblem] = useState<{ message: string; conflict?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"details" | "delete" | "version" | null>(null);
  // Where Build should open, when the Overview sends the user to one part of it.
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== "Build" || !focus) return;
    const frame = requestAnimationFrame(() => {
      const target = focus === "problems" ? document.querySelector(".ag-section.has-problems") : document.getElementById(focus);
      target?.scrollIntoView({ block: "start" });
      setFocus(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, focus]);

  const draft = edit?.draft ?? workflow?.draft;
  const dirty = !!edit && !!workflow && JSON.stringify(edit.draft) !== JSON.stringify(workflow.draft);
  const issues = useMemo(() => (draft ? draftIssues(draft) : new Map()), [draft]);
  // Cleared when the page closes, so the app stops guarding once these edits are gone.
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const labels = useMemo(() => evalLabelsFor(workflow ? [workflow.draft, ...workflow.versions.map((v) => v.definition)] : []), [workflow]);
  const crumbs = [{ label: "Workflows", onClick: toList }];
  if (!workflow || !draft) return <><PageHeader crumbs={crumbs} title={loadError ? "Not found" : "…"} /><PageBody>
    {loadError ? <div className="hub-alert is-danger" role="alert"><AlertTriangle size={15} /><div><strong>This workflow could not be opened</strong><p>{loadError}</p></div><Button secondary onClick={onDeleted}>Back to workflows</Button></div> : <p className="hub-help">Opening the workflow…</p>}
  </PageBody></>;

  const latest = workflow.versions.at(-1) ?? null;
  const draftAhead = !latest || JSON.stringify(latest.definition) !== JSON.stringify(workflow.draft);
  const realRunActive = runs.some((r) => r.trigger !== "try" && isActive(r));

  function change(next: Definition) { setEdit((e) => ({ draft: next, base: e?.base ?? workflow!.revision })); }
  function fail(e: unknown) {
    if (e instanceof ApiError && e.body.code === "conflict") setProblem({ message: "Someone saved this workflow somewhere else (perhaps another tab) since you started editing. Your edits are kept here.", conflict: true });
    else setProblem({ message: errorMessage(e) });
  }
  /** Saves the draft; returns the saved workflow, or null if there was nothing to save or it failed. */
  async function save(): Promise<Workflow | null | undefined> {
    if (!edit || !dirty) return undefined;
    if (issues.size) { show("Build"); notify("Fix the highlighted problems before saving."); return null; }
    setBusy(true);
    try {
      const saved = await api().saveDraft(id, { revision: edit.base, draft: edit.draft });
      setEdit(null); setProblem(null); notify("Changes saved.");
      return saved;
    } catch (e) { fail(e); return null; } finally { setBusy(false); }
  }
  async function start(trigger: "manual" | "try") {
    setProblem(null);
    if (trigger === "try") { const saved = await save(); if (saved === null) return; }
    setBusy(true);
    try {
      const run = await api().startRun(id, trigger === "try" ? { version: "draft", trigger, rowLimit: 3 } : { version: latest!.number, trigger });
      show("Runs", run.id);
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  return <>
    <PageHeader crumbs={crumbs} title={workflow.name}
      tabs={<HeaderTabs label="Workflow sections" value={tab} change={(t) => show(t)} items={WORKFLOW_TABS.map((t) => ({ value: t, label: t, alert: t === "Build" ? issues.size : undefined, count: t === "Runs" ? runs.length : undefined }))} />}
      actions={<>
        <Button secondary disabled={busy} onClick={() => start("try")} title="Runs the draft on the first 3 rows. Nothing is written."><FlaskConical size={14} />Try on 3 rows</Button>
        <Button disabled={busy || !latest || realRunActive} onClick={() => start("manual")} title={!latest ? "Save a version first" : realRunActive ? "A run is in progress" : `Runs version ${latest.number} and writes the output`}><Play size={13} />{latest ? `Run v${latest.number}` : "Run"}</Button>
        <RecordMenu items={[
          { label: "Edit name and description", icon: Pencil, onSelect: () => setDialog("details") },
          { label: "Save the draft as a version", icon: History, onSelect: () => setDialog("version"), disabled: dirty || !draftAhead },
          { label: "Duplicate", icon: Copy, onSelect: async () => { try { const copy = await api().createWorkflow({ name: `${workflow.name} (copy)`, description: workflow.description, draft: workflow.draft }); openWorkflow(copy.id); notify("Duplicated. You are now editing the copy."); } catch (e) { fail(e); } } },
          { label: "Download as JSON", icon: ArrowDownToLine, onSelect: () => downloadFile(`${workflow.id}.json`, workflowJson(workflow)) },
          { label: "Delete workflow", icon: Trash2, onSelect: () => setDialog("delete"), danger: true },
        ]} />
      </>} />
    <PageBody key={tab} flush={tab === "Overview"}>
      {problem ? <div className="hub-alert is-danger" role="alert"><AlertTriangle size={15} /><div><strong>{problem.conflict ? "This workflow changed elsewhere" : "That did not work"}</strong><p>{problem.message}</p></div><div className="hub-actions">
        {problem.conflict && edit ? <><Button secondary onClick={() => downloadFile(`${workflow.id}-my-draft.json`, JSON.stringify(edit.draft, null, 2))}>Download my edits</Button><Button secondary onClick={() => { setEdit(null); setProblem(null); }}>Discard mine</Button></> : <Button ghost onClick={() => setProblem(null)}>Dismiss</Button>}
      </div></div> : null}
      {tab === "Overview" ? <Overview workflow={workflow} draft={draft} runs={runs} problems={issues.size} draftAhead={draftAhead} dirty={dirty} busy={busy} labels={labels}
        goBuild={(section) => { setFocus(section ?? null); show("Build"); }} openRun={(runId, row = null) => show("Runs", runId, row)} openPerformance={() => show("Performance")}
        tryIt={() => start("try")} runIt={() => start("manual")} saveVersion={() => setDialog("version")} editDetails={() => setDialog("details")} />
        : null}
      {tab === "Build" ? <WorkflowEditor draft={draft} change={change} issues={issues} disabled={busy} /> : null}
      {tab === "Runs" ? runId ? <RunDetail key={runId} runId={runId} row={row} openRow={(r) => show("Runs", runId, r, true)} back={() => show("Runs")} evalLabels={labels} /> : <RunsPanel runs={runs} open={(r) => show("Runs", r.id)} /> : null}
      {tab === "Performance" ? <PerformanceView runs={runs} definitions={[...workflow.versions.map((v) => v.definition).reverse(), workflow.draft]} goBuild={() => show("Build")} openRun={(runId, r) => show("Runs", runId, r)} /> : null}
      {dirty ? <footer className="hub-save-bar"><span role="status">{issues.size ? `Unsaved · ${issues.size === 1 ? "1 thing" : `${issues.size} things`} to fix` : "Unsaved changes"}</span><div className="hub-actions">
        {issues.size > 0 && tab === "Build" ? <Button ghost onClick={() => document.querySelector(".ag-section.has-problems")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Show</Button> : null}
        <Button ghost disabled={busy} onClick={() => { setEdit(null); setProblem(null); }}>Discard</Button>
        <Button disabled={busy || issues.size > 0} onClick={() => void save()}>Save</Button>
      </div></footer> : null}
    </PageBody>

    {dialog === "details" ? <DetailsDialog workflow={workflow} close={() => setDialog(null)} save={async (name, description) => {
      try { await api().saveDraft(id, { revision: workflow.revision, name, description, draft: workflow.draft }); setEdit((e) => (e ? { ...e, base: e.base + 1 } : e)); setDialog(null); notify("Details saved."); } catch (e) { setDialog(null); fail(e); }
    }} /> : null}
    {dialog === "version" ? <VersionDialog next={(latest?.number ?? 0) + 1} close={() => setDialog(null)} save={async (note) => {
      try { await api().saveVersion(id, { revision: workflow.revision, note }); setDialog(null); notify(`Version ${(latest?.number ?? 0) + 1} saved. Runs now use it.`); } catch (e) { setDialog(null); fail(e); }
    }} /> : null}
    {dialog === "delete" ? <Modal className="hub-confirm-dialog" title="Delete this workflow?" close={() => setDialog(null)}><p>“{workflow.name}” and its saved versions will be deleted. Its runs stay in the run history. Download it as JSON first if you may want it back.</p><div className="hub-actions">
      <Button secondary onClick={() => setDialog(null)}>Keep workflow</Button>
      <Button danger onClick={async () => { try { await api().deleteWorkflow(id, workflow.revision); setEdit(null); onDirty(false); onDeleted(); notify("Workflow deleted."); } catch (e) { setDialog(null); fail(e); } }}>Delete workflow</Button>
    </div></Modal> : null}
  </>;
}

type MenuEntry = { label: string; icon: typeof Pencil; onSelect: () => void; disabled?: boolean; danger?: boolean };
function RecordMenu({ items }: { items: MenuEntry[] }) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const outside = (e: Event) => { const m = menu.current; if (m?.open && e.target instanceof Node && !m.contains(e.target)) m.open = false; };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, []);
  return <details ref={menu} className="hub-overflow"><summary aria-label="More workflow actions"><MoreHorizontal size={16} /></summary><div className="hub-record-menu">
    {items.map(({ label, icon: Icon, onSelect, disabled, danger }) => <button key={label} type="button" disabled={disabled} className={danger ? "hub-delete-action" : undefined} onClick={() => { if (menu.current) menu.current.open = false; onSelect(); }}><Icon size={14} />{label}</button>)}
  </div></details>;
}

function DetailsDialog({ workflow, close, save }: { workflow: Workflow; close: () => void; save: (name: string, description: string) => void }) {
  const [name, setName] = useState(workflow.name), [description, setDescription] = useState(workflow.description);
  return <Modal title="Name and description" close={close}><form onSubmit={(e) => { e.preventDefault(); if (name.trim()) save(name, description); }}>
    <Field label="Name"><input data-autofocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Description" hint="What it does and who uses the output."><textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
    <div className="hub-actions"><Button secondary onClick={close}>Cancel</Button><Button type="submit" disabled={!name.trim()}>Save</Button></div>
  </form></Modal>;
}

function VersionDialog({ next, close, save }: { next: number; close: () => void; save: (note: string) => void }) {
  const [note, setNote] = useState("");
  return <Modal title={`Save version ${next}`} close={close}><form onSubmit={(e) => { e.preventDefault(); save(note); }}>
    <p className="hub-help">A version is a fixed copy of the draft. Runs use the latest version, so results can always be traced back to exactly what ran.</p>
    <Field label="What changed" hint="Optional, for the version history."><input data-autofocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Stricter summary length" /></Field>
    <div className="hub-actions"><Button secondary onClick={close}>Cancel</Button><Button type="submit">Save version {next}</Button></div>
  </form></Modal>;
}
