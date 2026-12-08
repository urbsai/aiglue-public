import type { z } from "zod";
import type { InputRow } from "./engine";
import { evalTallies, runUsage, type EvalTally, type Run, type RunError } from "./run";
import type { ToolServer } from "./tools";
import type { Source, Workflow, definitionSchema } from "./workflow";

/**
 * The API the front end needs from the backend, as TypeScript. `docs/api-contract.md` describes
 * the HTTP routes behind each method. Here a local implementation backed by the mock runner will
 * stand in; internally the Python API implements the routes.
 */

export type DefinitionInput = z.input<typeof definitionSchema>;

export type WorkflowSummary = {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  revision: number;
  latestVersion: number | null;
  lastRun: RunSummary | null;
};

export type RunSummary = {
  id: string;
  workflowId: string;
  workflowVersion: number | "draft";
  trigger: Run["trigger"];
  runner: Run["runner"];
  status: Run["status"];
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  plannedRows: number | null;
  rowsDone: number;
  error: RunError | null;
  /** Outcomes per eval id. */
  evals: Record<string, EvalTally>;
  usage: { inputTokens: number; outputTokens: number; durationMs: number };
};

export function summarizeRun(run: Run): RunSummary {
  return {
    id: run.id, workflowId: run.workflowId, workflowVersion: run.workflowVersion,
    trigger: run.trigger, runner: run.runner, status: run.status,
    createdAt: run.createdAt, startedAt: run.startedAt, finishedAt: run.finishedAt,
    plannedRows: run.plannedRows,
    rowsDone: run.rows.filter((r) => r.status === "succeeded").length,
    error: run.error,
    evals: Object.fromEntries(evalTallies(run)),
    usage: runUsage(run),
  };
}

export type SourcePreview = {
  /** Every column the source has, so the editor can offer them. */
  columns: string[];
  /** The first rows, as a run would read them. */
  rows: InputRow[];
  totalRows: number;
  /** For a sheet with skipDone: rows whose output columns are still empty. */
  pendingRows: number | null;
};

export type Connection = { name: string; kind: "sheets" | "database"; label: string };
export type StorageFile = { path: string; size: number; updatedAt: string };
export type ModelInfo = {
  id: string;
  label: string;
  /** Prices per million tokens, for cost estimates; null when unknown. */
  inputPrice: number | null;
  outputPrice: number | null;
};

export type ApiErrorCode =
  | "unauthenticated" | "forbidden" | "not_found" | "validation" | "conflict"
  | "run_in_progress" | "source_unavailable" | "internal";

export type ApiErrorBody = {
  code: ApiErrorCode;
  message: string;
  /** For validation errors: where each problem is, as in zod issues. */
  issues?: { path: (string | number)[]; message: string }[];
  /** For conflicts: the revision the record has now. */
  currentRevision?: number;
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly body: ApiErrorBody) {
    super(body.message);
    this.name = "ApiError";
  }
}

export interface AiglueApi {
  listWorkflows(): Promise<WorkflowSummary[]>;
  getWorkflow(id: string): Promise<Workflow>;
  createWorkflow(input: { name: string; description?: string; draft: DefinitionInput }): Promise<Workflow>;
  /** Rejected with `conflict` when `revision` is not the current one. */
  saveDraft(id: string, input: { revision: number; name?: string; description?: string; draft: DefinitionInput }): Promise<Workflow>;
  /** Saves the current draft as the next numbered version. */
  saveVersion(id: string, input: { revision: number; note?: string }): Promise<Workflow>;
  deleteWorkflow(id: string, revision: number): Promise<void>;

  /** Queues a run. Try runs use the draft (or a saved version), read at most `rowLimit` rows and never write output. */
  startRun(workflowId: string, input: { version: number | "draft"; trigger: "manual" | "try"; rowLimit?: number }): Promise<Run>;
  listRuns(filter?: { workflowId?: string; limit?: number }): Promise<RunSummary[]>;
  getRun(id: string): Promise<Run>;
  cancelRun(id: string): Promise<Run>;

  /** `outputColumns` lets a sheet source with skipDone count the rows still to do. */
  previewSource(source: Source, options?: { limit?: number; outputColumns?: string[] }): Promise<SourcePreview>;
  listConnections(): Promise<Connection[]>;
  listFiles(prefix?: string): Promise<StorageFile[]>;
  readFile(path: string): Promise<string>;
  uploadFile(path: string, file: Blob, options?: { overwrite?: boolean }): Promise<StorageFile>;
  listModels(): Promise<ModelInfo[]>;
  /** The tool servers steps can use, and their tools. */
  listTools(): Promise<ToolServer[]>;

  /**
   * Calls `listener` whenever data may have changed: a save here or in another tab, or a run making
   * progress. An HTTP implementation does this by polling while a run is active.
   */
  subscribe(listener: () => void): () => void;
}
