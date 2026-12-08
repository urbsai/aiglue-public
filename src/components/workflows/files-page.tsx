"use client";
import { useRef, useState } from "react";
import { AlertTriangle, Database, FileText, Sheet, Trash2, Upload } from "lucide-react";
import type { Table } from "@/aiglue/csv";
import { localBackend } from "@/aiglue/backend";
import { Modal } from "../shell/dialogs";
import { Button, Empty, Field, PageBody, PageHeader, Panel, api, errorMessage, useApiData, when } from "./parts";

/**
 * Files in storage (inputs, outputs, reference documents) and the simulated Google Sheets. On the
 * internal backend the sheets are real; here they let workflows read and write without Google.
 */
export function FilesPage({ notify }: { notify: (message: string) => void }) {
  const files = useApiData(() => api().listFiles(), []).data ?? [];
  const local = localBackend();
  const sheets = useApiData(async () => local?.listSheets() ?? [], []).data ?? [];
  const tables = local?.listTables() ?? [];
  const showTable = (title: string, table: Table, first: number) => setViewing({ title, body: <div className="ag-table-scroll"><table className="ag-mini-table"><thead><tr><th>#</th>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody>{table.rows.map((r, i) => <tr key={i}><td>{i + first}</td>{table.columns.map((c) => <td key={c}>{r[c]}</td>)}</tr>)}</tbody></table></div> });
  const [viewing, setViewing] = useState<{ title: string; body: React.ReactNode } | null>(null);
  const [upload, setUpload] = useState<File | null>(null);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function view(p: string) {
    try { const text = await api().readFile(p); setViewing({ title: p, body: <pre className="ag-pre ag-file-view">{text}</pre> }); } catch (e) { setError(errorMessage(e)); }
  }
  async function send(overwrite: boolean) {
    if (!upload) return;
    try { await api().uploadFile(path, upload, { overwrite }); setUpload(null); notify(`Uploaded ${path}.`); } catch (e) { setError(errorMessage(e)); }
  }
  return <>
    <PageHeader title="Files" actions={<Button onClick={() => input.current?.click()}><Upload size={14} />Upload</Button>} />
    <input ref={input} type="file" hidden accept=".csv,.json,.jsonl,.txt,.md" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { setUpload(f); setPath(`inputs/${f.name}`); setError(""); } }} />
    <PageBody>
      {error ? <div className="hub-alert is-danger" role="alert"><AlertTriangle size={15} /><div><strong>That did not work</strong><p>{error}</p></div><Button ghost onClick={() => setError("")}>Dismiss</Button></div> : null}
      <Panel title="Storage" count={files.length}>{files.length ? <div className="hub-table-wrap"><table className="hub-table"><thead><tr><th>Path</th><th className="is-num">Size</th><th className="is-num">Updated</th><th aria-label="Actions" /></tr></thead><tbody>
        {files.map((f) => <tr key={f.path} className="is-clickable" onClick={(e) => { if (!(e.target as HTMLElement).closest("button")) void view(f.path); }}><td><button className="hub-record-title ag-file-link" onClick={() => view(f.path)}><FileText size={14} /><span>{f.path}</span></button></td><td className="is-num is-muted">{f.size < 1024 ? `${f.size} B` : `${(f.size / 1024).toFixed(1)} KB`}</td><td className="is-num is-muted">{when(f.updatedAt)}</td>
          <td className="is-num">{local ? <button type="button" className="hub-icon-button is-small" aria-label={`Delete ${f.path}`} onClick={async () => { if (window.confirm(`Delete ${f.path}? This cannot be undone.`)) { try { await local.deleteFile(f.path); notify(`Deleted ${f.path}.`); } catch (e) { setError(errorMessage(e)); } } }}><Trash2 size={14} /></button> : null}</td></tr>)}
      </tbody></table></div> : <Empty icon={<FileText size={18} />} title="No files yet">Upload a CSV or JSON file to use as a source, or a text file as reference material.</Empty>}</Panel>
      {local ? <Panel title="Google Sheets" count={sheets.length} actions={<span className="hub-help">Simulated here; real sheets on the internal server</span>}>
        {sheets.length ? <div className="hub-table-wrap"><table className="hub-table"><thead><tr><th>Sheet</th><th>Connection</th><th className="is-num">Rows</th><th className="is-num">Columns</th></tr></thead><tbody>{sheets.map(({ key, table }) => { const [connection, spreadsheet, tab] = key.split("/"); const open = () => showTable(`${spreadsheet} › ${tab}`, table, 2);
          return <tr key={key} className="is-clickable" onClick={open}><td><button className="hub-record-title ag-file-link" onClick={(e) => { e.stopPropagation(); open(); }}><Sheet size={14} /><span>{spreadsheet} › {tab}</span></button></td><td className="is-muted">{connection}</td><td className="is-num">{table.rows.length}</td><td className="is-num">{table.columns.length}</td></tr>; })}</tbody></table></div>
          : <p className="hub-help">No simulated sheets. Add the examples back from Settings.</p>}
      </Panel> : null}
      {local ? <Panel title="Database" count={tables.length} actions={<span className="hub-help">Simulated here, read-only; real databases on the internal server</span>}>
        <div className="hub-table-wrap"><table className="hub-table"><thead><tr><th>Table</th><th>Connection</th><th className="is-num">Rows</th><th className="is-num">Columns</th></tr></thead><tbody>{tables.map(({ connection, name, table }) => {
          const open = () => showTable(`${connection} › ${name}`, table, 1);
          return <tr key={connection + name} className="is-clickable" onClick={open}><td><button className="hub-record-title ag-file-link" onClick={(e) => { e.stopPropagation(); open(); }}><Database size={14} /><span>{name}</span></button></td><td className="is-muted">{connection}</td><td className="is-num">{table.rows.length}</td><td className="is-num">{table.columns.length}</td></tr>; })}</tbody></table></div>
      </Panel> : null}
    </PageBody>
    {viewing ? <Modal title={viewing.title} className="ag-wide-dialog" close={() => setViewing(null)}>{viewing.body}</Modal> : null}
    {upload ? <Modal title="Upload a file" close={() => setUpload(null)}><form onSubmit={(e) => { e.preventDefault(); void send(false); }}>
      <Field label="Save as" hint="A path inside file storage, such as inputs/questions.csv."><input data-autofocus value={path} onChange={(e) => setPath(e.target.value)} /></Field>
      {files.some((f) => f.path === path.trim()) ? <p className="hub-help">A file already exists at this path.</p> : null}
      <div className="hub-actions"><Button secondary onClick={() => setUpload(null)}>Cancel</Button>{files.some((f) => f.path === path.trim()) ? <Button onClick={() => void send(true)}>Replace the file</Button> : <Button type="submit">Upload</Button>}</div>
    </form></Modal> : null}
  </>;
}
