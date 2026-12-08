"use client";
import { useRef, useState } from "react";
import { ArrowRight, Download, Plus, Upload } from "lucide-react";
import { exampleWorkflows } from "@/aiglue/examples";
import { localBackend } from "@/aiglue/backend";
import { workspaceFileSchema, type WorkspaceFile } from "@/aiglue/local-api";
import type { Definition } from "@/aiglue/workflow";
import { downloadFile } from "@/lib/download";
import { Modal } from "../shell/dialogs";
import { ThemeSwitcher } from "../shell/theme-switcher";
import { blankDefinition, newId } from "./editor-model";
import { Button, Field, api, errorMessage } from "./parts";

/** Starting points for a new workflow: an empty one, or a copy of an example's draft with fresh ids. */
const templates: { id: string; title: string; detail: string; draft: () => Definition }[] = [
  { id: "blank", title: "Start simple", detail: "Rows from a sheet, one step, one column back. Change everything from there.", draft: () => blankDefinition("claude-sonnet-5-5", "team-sheets") },
  ...exampleWorkflows.map((w) => ({ id: w.id, title: w.name, detail: w.description, draft: () => freshIds(w.draft) })),
];
function freshIds(d: Definition): Definition {
  const copy = structuredClone(d);
  const ids = new Map<string, string>();
  const swap = (id: string, prefix: string) => { if (!ids.has(id)) ids.set(id, newId(prefix)); return ids.get(id)!; };
  copy.steps = copy.steps.map((s) => ({ ...s, id: swap(s.id, "s"), examples: s.examples.map((x) => ({ ...x, id: swap(x.id, "ex") })), evals: s.evals.map((e) => ({ ...e, id: swap(e.id, "e") })) }));
  copy.evals = copy.evals.map((e) => ({ ...e, id: swap(e.id, "e") }));
  return copy;
}

export function NewWorkflowDialog({ close, created }: { close: () => void; created: (id: string) => void }) {
  const [name, setName] = useState(""), [template, setTemplate] = useState("blank"), [error, setError] = useState("");
  async function create() {
    const t = templates.find((x) => x.id === template)!;
    try { const w = await api().createWorkflow({ name, description: template === "blank" ? "" : t.detail, draft: t.draft() }); created(w.id); } catch (e) { setError(errorMessage(e)); }
  }
  return <Modal title="New workflow" className="ag-new-dialog" close={close}><form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void create(); }}>
    <Field label="Name"><input data-autofocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sort incoming requests" /></Field>
    <fieldset className="ag-templates"><legend>Start from</legend>{templates.map((t) => <label key={t.id} className={"ag-template" + (template === t.id ? " is-selected" : "")}><input type="radio" name="template" value={t.id} checked={template === t.id} onChange={() => setTemplate(t.id)} /><strong>{t.title}</strong><span>{t.detail}</span></label>)}</fieldset>
    {error ? <p className="ag-error" role="alert">{error}</p> : null}
    <div className="hub-actions"><Button secondary onClick={close}>Cancel</Button><Button type="submit" disabled={!name.trim()}>Create workflow<ArrowRight size={15} /></Button></div>
  </form></Modal>;
}

/** Appearance, and, on the local backend, backup and restore for the data kept in this browser. */
export function SettingsDialog({ close, notify, guard }: { close: () => void; notify: (m: string) => void; guard: (action: () => void) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ file: WorkspaceFile; expected: string } | null>(null);
  const [error, setError] = useState("");
  const local = localBackend();
  return <Modal title="Settings" className="ag-settings" close={close}>
    <h3>Appearance</h3>
    <div className="ag-setting"><div><strong>Theme</strong><p>Light, dark, or match your device.</p></div><ThemeSwitcher /></div>
    {local ? <>
    <h3>Data in this browser</h3>
    <p className="ag-settings-note">Everything lives in this browser until aiglue runs on the internal server.</p>
    <div className="ag-setting"><div><strong>Back up</strong><p>Download every workflow, run and file. Do this before clearing browser data or switching machines.</p></div>
      <Button secondary onClick={() => { const at = new Date().toISOString(); downloadFile(`aiglue-backup-${at.slice(0, 10)}.json`, local.exportWorkspace()); }}><Download size={14} />Download</Button></div>
    <div className="ag-setting"><div><strong>Restore</strong><p>Replace everything here with a backup file. You see what it holds before anything changes.</p></div>
      <Button secondary onClick={() => input.current?.click()}><Upload size={14} />Choose file</Button></div>
    <input ref={input} type="file" hidden accept=".json" onChange={async (e) => {
      const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
      // Taken before reading, so a save in another tab while the file loads is caught.
      const expected = local.fingerprint();
      try { if (f.size > 20_000_000) throw new Error(); setPending({ file: workspaceFileSchema.parse(JSON.parse(await f.text())), expected }); setError(""); }
      catch { setPending(null); setError("This file is not an aiglue backup, or it is damaged. Nothing was changed."); }
    }} />
    {pending ? <div className="hub-alert"><div><strong>Replace everything with the backup from {new Date(pending.file.exportedAt).toLocaleString("en-GB")}?</strong><p>{pending.file.workflows.length} workflows, {pending.file.runs.length} runs and {Object.keys(pending.file.files).length} files. Everything in this browser now is replaced; download a backup first if you need it.</p></div><div className="hub-actions">
      <Button secondary onClick={() => setPending(null)}>Cancel</Button>
      <Button onClick={() => guard(() => { try { local.replaceWorkspace(pending.file, pending.expected); setPending(null); close(); notify("Backup restored."); } catch (e) { setError(errorMessage(e)); setPending(null); } })}>Replace everything</Button>
    </div></div> : null}
    {error ? <p className="ag-error" role="alert">{error}</p> : null}
    <div className="ag-setting"><div><strong>Examples</strong><p>Add back any example workflow, sheet or file that was deleted.</p></div>
      <Button secondary onClick={() => { const n = local.seedExamples(); notify(n ? `Added ${n} example workflow${n === 1 ? "" : "s"} back.` : "The examples, their sheets and files are all there."); }}><Plus size={14} />Add back</Button></div>
    <div className="ag-setting"><div><strong>Raw data</strong><p>Everything stored, as is, even what aiglue cannot read. Use it if the app reports damaged data.</p></div>
      <Button secondary onClick={() => downloadFile("aiglue-raw-data.json", local.rawData())}><Download size={14} />Download</Button></div>
    </> : null}
  </Modal>;
}
