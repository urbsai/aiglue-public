import { z } from "zod";
import { ApiError, summarizeRun, type AiglueApi, type Connection, type DefinitionInput, type ModelInfo, type RunSummary, type SourcePreview, type StorageFile, type WorkflowSummary } from "./api";
import { parseCsv, toCsv, type Table } from "./csv";
import { runWorkflow, type InputRow } from "./engine";
import { exampleHistoryDays, exampleIds, exampleRun, exampleWorkflows } from "./examples";
import { QueryError, runMockQuery } from "./mock-database";
import { createMockExecutor, type MockOptions } from "./mock-executor";
import { createMockTools, mockToolServers } from "./mock-tools";
import { runSchema, type Run } from "./run";
import { SAMPLE_CONNECTION, SAMPLE_DATABASE, sampleDatabases, sampleFiles, sampleSheets } from "./sample-data";
import { findTool, type ToolServer } from "./tools";
import { definitionSchema, isStoragePath, workflowSchema, type Definition, type Source, type Workflow } from "./workflow";

/**
 * The backend, played locally: workflows, runs, files and mock sheets in browser storage, runs
 * executed in the page with the mock model. It implements the same interface as the Python API, so
 * the screens built on it work unchanged against the real backend.
 *
 * Every call reads storage afresh, so a save based on an outdated revision is rejected even when
 * the newer save came from another tab.
 */

export type KeyValueStore = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

const KEYS = {
  workflows: "aiglue.workflows.v1",
  runIndex: "aiglue.runs.v1",
  files: "aiglue.files.v1",
  sheets: "aiglue.sheets.v1",
} as const;
const runKey = (id: string) => `aiglue.run.${id}`;
const MAX_RUNS = 200;
export const WORKSPACE_FORMAT = "aiglue-workspace";

type FileEntry = { content: string; updatedAt: string };

const tableSchema = z.object({ columns: z.array(z.string()), rows: z.array(z.record(z.string(), z.string())) });
const filesSchema = z.record(z.string(), z.object({ content: z.string(), updatedAt: z.string() }));
const sheetsSchema = z.record(z.string(), tableSchema);

export const workspaceFileSchema = z.object({
  format: z.literal(WORKSPACE_FORMAT),
  version: z.literal(1),
  exportedAt: z.iso.datetime(),
  workflows: z.array(workflowSchema),
  runs: z.array(runSchema),
  files: filesSchema,
  sheets: sheetsSchema,
});
export type WorkspaceFile = z.infer<typeof workspaceFileSchema>;

export const MODELS: ModelInfo[] = [
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", inputPrice: null, outputPrice: null },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", inputPrice: null, outputPrice: null },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", inputPrice: null, outputPrice: null },
];

export const sheetKey = (s: { connection: string; spreadsheet: string; tab: string }) => `${s.connection}/${s.spreadsheet}/${s.tab}`;

export type LocalApiOptions = {
  storage?: KeyValueStore;
  /** Share of the mock's simulated time to actually wait, so runs can be watched. */
  delayScale?: number;
  mock?: MockOptions;
  now?: () => string;
  /** Add the example workflows, sheets and files to empty storage. Default true. */
  seed?: boolean;
  /** With the examples, also run the feedback example a few times on past days, so its runs and performance have a history. Default false. */
  exampleHistory?: boolean;
};

const fail = (status: number, code: ApiError["body"]["code"], message: string, extra: Partial<ApiError["body"]> = {}): never => {
  throw new ApiError(status, { code, message, ...extra });
};


function parseDefinition(draft: DefinitionInput): Definition {
  const result = definitionSchema.safeParse(draft);
  if (!result.success) fail(422, "validation", "The workflow has problems to fix before it can be saved.", { issues: result.error.issues.map((i) => ({ path: i.path.map((p) => (typeof p === "symbol" ? String(p) : p)), message: i.message })) });
  return (result as { data: Definition }).data;
}

export class LocalAiglueApi implements AiglueApi {
  private readonly storage: KeyValueStore;
  private readonly delayScale: number;
  private readonly mock: MockOptions;
  private readonly now: () => string;
  private readonly listeners = new Set<() => void>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly exampleHistory: boolean;

  constructor(options: LocalApiOptions = {}) {
    this.storage = options.storage ?? globalThis.localStorage;
    this.delayScale = options.delayScale ?? 0;
    this.mock = options.mock ?? {};
    this.now = options.now ?? (() => new Date().toISOString());
    this.exampleHistory = options.exampleHistory ?? false;
    if ((options.seed ?? true) && this.storage.getItem(KEYS.workflows) === null) this.seedExamples();
    this.interruptStaleRuns();
  }

  // Storage ----------------------------------------------------------------------------------

  private read<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
    const raw = this.storage.getItem(key);
    if (raw === null) return fallback;
    try { return schema.parse(JSON.parse(raw)); } catch {
      return fail(500, "internal", "Saved data in this browser could not be read. Download a backup of the raw data from Settings before changing anything.");
    }
  }
  private write(key: string, value: unknown) {
    try { this.storage.setItem(key, JSON.stringify(value)); } catch {
      fail(500, "internal", "Browser storage is full or unavailable. Nothing was saved.");
    }
  }
  private workflows(): Workflow[] { return this.read(KEYS.workflows, z.array(workflowSchema), []); }
  private runIndex(): RunSummary[] { return this.read(KEYS.runIndex, z.array(z.custom<RunSummary>((v) => !!v && typeof v === "object")), []); }
  private files(): Record<string, FileEntry> { return this.read(KEYS.files, filesSchema, {}); }
  private sheets(): Record<string, Table> { return this.read(KEYS.sheets, sheetsSchema, {}); }
  private emit() { for (const l of this.listeners) l(); }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    const onStorage = (e: StorageEvent) => { if (!e.key || e.key.startsWith("aiglue.")) listener(); };
    if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
    return () => { this.listeners.delete(listener); if (typeof window !== "undefined") window.removeEventListener("storage", onStorage); };
  }

  // Workflows --------------------------------------------------------------------------------

  async listWorkflows(): Promise<WorkflowSummary[]> {
    const runs = this.runIndex();
    return this.workflows()
      .map((w) => ({
        id: w.id, name: w.name, description: w.description, updatedAt: w.updatedAt, revision: w.revision,
        latestVersion: w.versions.at(-1)?.number ?? null,
        lastRun: runs.filter((r) => r.workflowId === w.id && r.trigger !== "try").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getWorkflow(id: string): Promise<Workflow> {
    return this.workflows().find((w) => w.id === id) ?? fail(404, "not_found", "This workflow no longer exists.");
  }

  async createWorkflow(input: { name: string; description?: string; draft: DefinitionInput }): Promise<Workflow> {
    const name = input.name.trim();
    if (!name) fail(422, "validation", "Give the workflow a name.", { issues: [{ path: ["name"], message: "Give the workflow a name." }] });
    const now = this.now();
    const workflow = workflowSchema.parse({ id: crypto.randomUUID(), name, description: input.description?.trim() ?? "", createdAt: now, updatedAt: now, revision: 0, draft: parseDefinition(input.draft), versions: [] });
    this.write(KEYS.workflows, [workflow, ...this.workflows()]);
    this.emit();
    return workflow;
  }

  private change(id: string, revision: number, apply: (w: Workflow) => Workflow): Workflow {
    const all = this.workflows();
    const current = all.find((w) => w.id === id) ?? fail(404, "not_found", "This workflow no longer exists.");
    if (current.revision !== revision) fail(409, "conflict", "This workflow was changed somewhere else since you opened it.", { currentRevision: current.revision });
    const next = workflowSchema.parse({ ...apply(current), revision: current.revision + 1, updatedAt: this.now() });
    this.write(KEYS.workflows, all.map((w) => (w.id === id ? next : w)));
    this.emit();
    return next;
  }

  async saveDraft(id: string, input: { revision: number; name?: string; description?: string; draft: DefinitionInput }): Promise<Workflow> {
    const draft = parseDefinition(input.draft);
    if (input.name !== undefined && !input.name.trim()) fail(422, "validation", "Give the workflow a name.", { issues: [{ path: ["name"], message: "Give the workflow a name." }] });
    return this.change(id, input.revision, (w) => ({ ...w, name: input.name?.trim() ?? w.name, description: input.description?.trim() ?? w.description, draft }));
  }

  async saveVersion(id: string, input: { revision: number; note?: string }): Promise<Workflow> {
    return this.change(id, input.revision, (w) => ({ ...w, versions: [...w.versions, { number: w.versions.length + 1, savedAt: this.now(), note: input.note?.trim() ?? "", definition: structuredClone(w.draft) }] }));
  }

  async deleteWorkflow(id: string, revision: number): Promise<void> {
    const all = this.workflows();
    const current = all.find((w) => w.id === id) ?? fail(404, "not_found", "This workflow no longer exists.");
    if (current.revision !== revision) fail(409, "conflict", "This workflow was changed somewhere else since you opened it.", { currentRevision: current.revision });
    this.write(KEYS.workflows, all.filter((w) => w.id !== id));
    this.emit();
  }

  // Sources and output ------------------------------------------------------------------------

  private readTable(source: Source): { table: Table; firstRow: number } {
    if (source.kind === "sheet") {
      const table = this.sheets()[sheetKey(source)] ?? fail(502, "source_unavailable", `There is no tab "${source.tab}" in "${source.spreadsheet}" on the connection "${source.connection}".`);
      return { table, firstRow: 2 };
    }
    if (source.kind === "database") {
      const tables = sampleDatabases[source.connection] ?? fail(502, "source_unavailable", `There is no database connection called "${source.connection}".`);
      try { return { table: runMockQuery(source.query, tables), firstRow: 1 }; } catch (e) {
        return fail(502, "source_unavailable", e instanceof QueryError ? e.message : "The query could not be run.");
      }
    }
    const file = this.files()[source.path] ?? fail(502, "source_unavailable", `There is no file at ${source.path}.`);
    try {
      if (source.format === "csv") return { table: parseCsv(file.content), firstRow: 2 };
      const items: unknown[] = source.format === "json" ? JSON.parse(file.content) : file.content.split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
      if (!Array.isArray(items)) throw new Error();
      const rows = items.map((item) => Object.fromEntries(Object.entries(item && typeof item === "object" ? item : {}).map(([k, v]) => [k, v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v)])));
      return { table: { columns: [...new Set(rows.flatMap((r) => Object.keys(r)))], rows }, firstRow: 1 };
    } catch {
      return fail(502, "source_unavailable", `${source.path} is not valid ${source.format.toUpperCase()}.`);
    }
  }

  /** Rows as a run reads them: only the source's columns, missing cells empty, finished rows skipped when asked. */
  private sourceRows(source: Source, outputColumns: string[] = []): { rows: InputRow[]; columns: string[]; total: number; pending: number | null } {
    const { table, firstRow } = this.readTable(source);
    const all = table.rows.map((r, i) => ({ values: Object.fromEntries(source.columns.map((c) => [c, r[c] ?? ""])), sourceRow: i + firstRow, raw: r }));
    const skip = source.kind === "sheet" && source.skipDone && outputColumns.length > 0;
    const open = skip ? all.filter((r) => !outputColumns.every((c) => (r.raw[c] ?? "").trim() !== "")) : all;
    return { rows: open.map(({ values, sourceRow }) => ({ values, sourceRow })), columns: table.columns, total: table.rows.length, pending: skip ? open.length : null };
  }

  async previewSource(source: Source, options: { limit?: number; outputColumns?: string[] } = {}): Promise<SourcePreview> {
    const { rows, columns, total, pending } = this.sourceRows(source, options.outputColumns);
    return { columns, rows: rows.slice(0, options.limit ?? 5), totalRows: total, pendingRows: pending };
  }

  private writeOutput(run: Run, definition: Definition) {
    const done = run.rows.filter((r) => r.status === "succeeded");
    const outputColumns = definition.output.columns.map((c) => c.column);
    if (definition.output.kind === "sheet" && definition.source.kind === "sheet") {
      const sheets = this.sheets(), key = sheetKey(definition.source);
      const table = sheets[key] ?? fail(502, "source_unavailable", "The source sheet disappeared before the output could be written.");
      for (const c of outputColumns) if (!table.columns.includes(c)) table.columns.push(c);
      for (const row of done) {
        const target = row.sourceRow ? table.rows[row.sourceRow - 2] : undefined;
        if (target) Object.assign(target, row.output);
      }
      this.write(KEYS.sheets, sheets);
    } else if (definition.output.kind === "file") {
      const out = definition.output;
      const columns = [...(out.includeInput ? definition.source.columns : []), ...outputColumns.filter((c) => !(out.includeInput && definition.source.columns.includes(c)))];
      const rows = done.map((r) => ({ ...(out.includeInput ? r.input : {}), ...r.output }));
      const content = out.format === "csv" ? toCsv({ columns, rows })
        : out.format === "json" ? JSON.stringify(rows, null, 2) + "\n"
        : rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
      this.write(KEYS.files, { ...this.files(), [out.path]: { content, updatedAt: this.now() } });
    }
  }

  // Runs -------------------------------------------------------------------------------------

  private saveRun(run: Run) {
    this.write(runKey(run.id), run);
    const index = [summarizeRun(run), ...this.runIndex().filter((r) => r.id !== run.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    for (const old of index.slice(MAX_RUNS)) this.storage.removeItem(runKey(old.id));
    this.write(KEYS.runIndex, index.slice(0, MAX_RUNS));
    this.emit();
  }

  /** Runs left queued or running by a closed page can never finish; mark them cancelled. */
  private interruptStaleRuns() {
    for (const s of this.runIndex()) {
      if (s.status !== "queued" && s.status !== "running") continue;
      const raw = this.storage.getItem(runKey(s.id));
      if (!raw) continue;
      try {
        const run = runSchema.parse(JSON.parse(raw));
        this.saveRun({ ...run, status: "cancelled", startedAt: run.startedAt ?? this.now(), finishedAt: this.now(), error: null });
      } catch { /* leave unreadable runs alone */ }
    }
  }

  async startRun(workflowId: string, input: { version: number | "draft"; trigger: "manual" | "try"; rowLimit?: number }): Promise<Run> {
    const workflow = await this.getWorkflow(workflowId);
    if (input.version === "draft" && input.trigger !== "try") fail(422, "validation", "Save a version before running the workflow for real. Try runs can use the draft.");
    const definition = input.version === "draft" ? workflow.draft : workflow.versions[input.version - 1]?.definition ?? fail(404, "not_found", `Version ${input.version} does not exist.`);
    if (input.trigger !== "try" && this.runIndex().some((r) => r.workflowId === workflowId && r.trigger !== "try" && (r.status === "queued" || r.status === "running"))) {
      fail(409, "run_in_progress", "This workflow is already running. Wait for it to finish or cancel it.");
    }
    const unknown = definition.steps.flatMap((s) => s.tools).filter((t) => !findTool(mockToolServers, t));
    if (unknown.length) fail(422, "validation", `${[...new Set(unknown)].map((t) => `"${t}"`).join(", ")} ${unknown.length === 1 ? "is" : "are"} not available here.`);
    const { rows } = this.sourceRows(definition.source, definition.output.kind === "sheet" ? definition.output.columns.map((c) => c.column) : []);
    const limit = Math.min(definition.maxRows, input.trigger === "try" ? input.rowLimit ?? 3 : input.rowLimit ?? definition.maxRows);
    const picked = rows.slice(0, limit);
    const created = this.now();
    const queued: Run = runSchema.parse({
      format: "aiglue-run", version: 1, id: crypto.randomUUID(),
      workflowId, workflowVersion: input.version, definition, trigger: input.trigger, runner: "mock", status: "queued",
      createdAt: created, startedAt: null, finishedAt: null, plannedRows: picked.length, rows: [], error: null,
    });
    this.saveRun(queued);
    const controller = new AbortController();
    this.controllers.set(queued.id, controller);
    setTimeout(() => { void this.execute(queued, definition, picked, controller); }, 0);
    return queued;
  }

  private async execute(queued: Run, definition: Definition, rows: InputRow[], controller: AbortController) {
    const keep = (run: Run): Run => ({ ...run, createdAt: queued.createdAt });
    try {
      let run = await runWorkflow({
        id: queued.id, workflowId: queued.workflowId, workflowVersion: queued.workflowVersion, definition, trigger: queued.trigger, rows,
        executor: createMockExecutor({ seed: Date.now() % 100_000, ...this.mock, delayScale: this.delayScale }), tools: createMockTools({ delayScale: this.delayScale }), now: this.now,
        signal: controller.signal, onProgress: (r) => this.saveRun(keep(r)),
      });
      run = keep(run);
      if (run.trigger !== "try" && run.status !== "cancelled") {
        try { this.writeOutput(run, definition); } catch (e) {
          if (run.status === "succeeded") run = { ...run, status: "failed", error: { kind: "output", message: e instanceof Error ? e.message : "Could not write the output.", rowIndex: null, stepId: null } };
        }
      }
      this.saveRun(run);
    } catch (e) {
      // Only storage failures land here; record them if storage still works.
      try { this.saveRun({ ...queued, status: "failed", startedAt: queued.startedAt ?? this.now(), finishedAt: this.now(), error: { kind: "internal", message: e instanceof Error ? e.message : String(e), rowIndex: null, stepId: null } }); } catch { /* nothing more to do */ }
    } finally {
      this.controllers.delete(queued.id);
    }
  }

  async listRuns(filter: { workflowId?: string; limit?: number } = {}): Promise<RunSummary[]> {
    return this.runIndex().filter((r) => !filter.workflowId || r.workflowId === filter.workflowId).slice(0, filter.limit ?? MAX_RUNS);
  }

  async getRun(id: string): Promise<Run> {
    const raw = this.storage.getItem(runKey(id)) ?? fail(404, "not_found", "This run is no longer stored.");
    try { return runSchema.parse(JSON.parse(raw)); } catch { return fail(500, "internal", "This run's saved data could not be read."); }
  }

  async cancelRun(id: string): Promise<Run> {
    const controller = this.controllers.get(id);
    if (controller) { controller.abort(); return this.getRun(id); }
    const run = await this.getRun(id);
    if (run.status !== "queued" && run.status !== "running") return run;
    const cancelled: Run = { ...run, status: "cancelled", startedAt: run.startedAt ?? this.now(), finishedAt: this.now(), error: null };
    this.saveRun(cancelled);
    return cancelled;
  }

  // Files, connections, models ----------------------------------------------------------------

  async listConnections(): Promise<Connection[]> {
    return [
      { name: SAMPLE_CONNECTION, kind: "sheets", label: "Team Google Sheets (simulated)" },
      { name: SAMPLE_DATABASE, kind: "database", label: "Data warehouse (simulated)" },
    ];
  }

  async listTools(): Promise<ToolServer[]> {
    return mockToolServers;
  }

  async listFiles(prefix = ""): Promise<StorageFile[]> {
    return Object.entries(this.files()).filter(([p]) => p.startsWith(prefix)).map(([path, f]) => ({ path, size: new Blob([f.content]).size, updatedAt: f.updatedAt })).sort((a, b) => a.path.localeCompare(b.path));
  }

  async readFile(path: string): Promise<string> {
    return this.files()[path]?.content ?? fail(404, "not_found", `There is no file at ${path}.`);
  }

  async uploadFile(path: string, file: Blob, options: { overwrite?: boolean } = {}): Promise<StorageFile> {
    const clean = path.trim().replace(/\\/g, "/");
    if (!isStoragePath(clean)) fail(422, "validation", "Use a path inside file storage, such as inputs/questions.csv.");
    if (file.size > 1_000_000) fail(422, "validation", "Files are limited to 1 MB in the local version.");
    const files = this.files();
    if (files[clean] && !options.overwrite) fail(409, "conflict", `A file already exists at ${clean}.`);
    const entry = { content: await file.text(), updatedAt: this.now() };
    this.write(KEYS.files, { ...files, [clean]: entry });
    this.emit();
    return { path: clean, size: file.size, updatedAt: entry.updatedAt };
  }

  async deleteFile(path: string): Promise<void> {
    const files = this.files();
    if (!files[path]) fail(404, "not_found", `There is no file at ${path}.`);
    delete files[path];
    this.write(KEYS.files, files);
    this.emit();
  }

  async listModels(): Promise<ModelInfo[]> { return MODELS; }

  /** The simulated database tables, for the Files page. Read-only, and not part of the backend API. */
  listTables(): { connection: string; name: string; table: Table }[] {
    return Object.entries(sampleDatabases).flatMap(([connection, tables]) => Object.entries(tables).map(([name, table]) => ({ connection, name, table })));
  }

  /** The simulated sheets, for the Files page. Not part of the backend API: real sheets live in Google. */
  listSheets(): { key: string; table: Table }[] {
    return Object.entries(this.sheets()).map(([key, table]) => ({ key, table }));
  }

  // Backup, restore and examples (local only; the backend has its own backups) ----------------

  /** A short hash of everything stored, to detect changes between choosing a backup and replacing with it. */
  fingerprint(): string {
    const text = [KEYS.workflows, KEYS.runIndex, KEYS.files, KEYS.sheets].map((k) => this.storage.getItem(k) ?? "").join("\u0000");
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16);
  }

  exportWorkspace(): string {
    const runs = this.runIndex().flatMap((s) => { try { return [runSchema.parse(JSON.parse(this.storage.getItem(runKey(s.id)) ?? "null"))]; } catch { return []; } });
    const file: WorkspaceFile = { format: WORKSPACE_FORMAT, version: 1, exportedAt: this.now(), workflows: this.workflows(), runs, files: this.files(), sheets: this.sheets() };
    return JSON.stringify(file, null, 2);
  }

  /** The raw stored data, readable or not, for recovery when the app cannot parse it. */
  rawData(): string {
    return JSON.stringify(Object.fromEntries([KEYS.workflows, KEYS.runIndex, KEYS.files, KEYS.sheets].map((k) => [k, this.storage.getItem(k)])), null, 2);
  }

  /** Replaces everything with a validated backup, unless storage changed after `expected` was taken. */
  replaceWorkspace(file: WorkspaceFile, expected: string) {
    if (this.fingerprint() !== expected) fail(409, "conflict", "Data changed in this browser after you chose the backup. Choose the file again.");
    for (const s of this.runIndex()) this.storage.removeItem(runKey(s.id));
    this.write(KEYS.workflows, file.workflows);
    this.write(KEYS.files, file.files);
    this.write(KEYS.sheets, file.sheets);
    this.write(KEYS.runIndex, []);
    for (const run of [...file.runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-MAX_RUNS)) this.saveRun(run);
    this.emit();
  }

  /** Adds back any example workflow, sheet or file that is missing. Returns how many workflows were added. */
  seedExamples(): number {
    const existing = new Set((() => { try { return this.workflows(); } catch { return []; } })().map((w) => w.id));
    const added = exampleWorkflows.filter((w) => !existing.has(w.id));
    if (added.length || this.storage.getItem(KEYS.workflows) === null) this.write(KEYS.workflows, [...added, ...(existing.size ? this.workflows() : [])]);
    const files = (() => { try { return this.files(); } catch { return {}; } })();
    const stamp = this.now();
    for (const [path, content] of Object.entries(sampleFiles)) if (!files[path]) files[path] = { content, updatedAt: stamp };
    this.write(KEYS.files, files);
    const sheets = (() => { try { return this.sheets(); } catch { return {}; } })();
    for (const [key, table] of Object.entries(sampleSheets)) if (!sheets[key]) sheets[key] = structuredClone(table);
    this.write(KEYS.sheets, sheets);
    if (!this.storage.getItem(runKey(exampleRun.id)) && added.some((w) => w.id === exampleRun.workflowId)) {
      this.saveRun(exampleRun);
      if (this.exampleHistory) void this.seedHistory();
    }
    this.emit();
    return added.length;
  }

  /** Runs the feedback example's first version once on each history day, with the mock model and the clock set to that day. */
  private async seedHistory() {
    const workflow = exampleWorkflows.find((w) => w.id === exampleIds.feedbackTriage), definition = workflow?.versions[0]?.definition;
    if (!workflow || !definition) return;
    try {
      const { rows } = this.sourceRows(definition.source);
      for (const [i, day] of exampleHistoryDays.entries()) {
        let clock = Date.parse(`${day}T08:00:00.000Z`);
        const run = await runWorkflow({
          id: crypto.randomUUID(), workflowId: workflow.id, workflowVersion: 1, definition, trigger: "manual", rows: rows.slice(0, definition.maxRows),
          executor: createMockExecutor({ seed: 11 + i * 37 }), now: () => new Date(clock += 100).toISOString(),
        });
        // The mock does not wait, so finish the run after the model time it reports, as a real run would.
        const modelMs = run.rows.flatMap((r) => r.steps).reduce((a, s) => a + s.durationMs, 0);
        this.saveRun({ ...run, finishedAt: new Date(Date.parse(run.startedAt ?? run.createdAt) + Math.round(modelMs * 1.15) + 400).toISOString() });
      }
      this.emit();
    } catch { /* the history is only a nicety */ }
  }
}

let shared: LocalAiglueApi | null = null;
/** The one local API for the page. Call only in the browser. */
export function localApi(): LocalAiglueApi {
  shared ??= new LocalAiglueApi({ delayScale: 0.35, exampleHistory: true });
  return shared;
}
