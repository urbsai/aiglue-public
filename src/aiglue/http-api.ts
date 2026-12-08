import { z } from "zod";
import { ApiError, type AiglueApi, type ApiErrorBody, type ApiErrorCode, type Connection, type DefinitionInput, type ModelInfo, type RunSummary, type SourcePreview, type StorageFile, type WorkflowSummary } from "./api";
import { runSchema, type Run } from "./run";
import { toolServerSchema, type ToolServer } from "./tools";
import { isStoragePath, workflowSchema, type Source, type Workflow } from "./workflow";

/**
 * The backend over HTTP, as `docs/api-contract.md` describes it: the Python API on Dash Enterprise,
 * or any server that keeps to the contract. Sign-in rides on the browser's own session cookie; this
 * client never sends a user name or a token.
 *
 * Workflows and runs coming back are checked against the formats, so a server that has drifted from
 * the contract shows a clear error instead of a broken screen.
 */

export type HttpApiOptions = {
  /** Where the routes live, up to and including `/api`: `/aiglue/api` or `https://host/aiglue/api`. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** How often to check runs that are queued or running, while something is listening. */
  pollMs?: number;
};

const CODES: ApiErrorCode[] = ["unauthenticated", "forbidden", "not_found", "validation", "conflict", "run_in_progress", "source_unavailable", "internal"];

const errorBodySchema = z.object({
  code: z.enum(CODES as [ApiErrorCode, ...ApiErrorCode[]]),
  message: z.string(),
  issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() })).optional(),
  currentRevision: z.number().optional(),
});

function codeForStatus(status: number): ApiErrorCode {
  switch (status) {
    case 401: return "unauthenticated";
    case 403: return "forbidden";
    case 404: return "not_found";
    case 409: return "conflict";
    case 422: return "validation";
    case 502: return "source_unavailable";
    default: return "internal";
  }
}

const fail = (status: number, code: ApiErrorCode, message: string): never => { throw new ApiError(status, { code, message }); };
const isActive = (status: Run["status"]) => status === "queued" || status === "running";
const filePath = (path: string) => {
  if (!isStoragePath(path)) fail(422, "validation", "Use a path inside file storage, such as inputs/questions.csv.");
  return "/files/" + path.trim().split(/[\\/]/).map(encodeURIComponent).join("/");
};

type Request = { method?: string; query?: Record<string, string | number | boolean | undefined>; json?: unknown; body?: Blob };

export class HttpAiglueApi implements AiglueApi {
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly pollMs: number;
  private readonly listeners = new Set<() => void>();
  /** Runs last seen queued or running; polled while anyone listens. */
  private readonly active = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: HttpApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetcher = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.pollMs = options.pollMs ?? 1500;
  }

  // Requests ---------------------------------------------------------------------------------

  private async request(path: string, req: Request = {}): Promise<Response> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined && v !== "") params.set(k, String(v));
    const url = this.baseUrl + path + (params.size ? `?${params}` : "");
    const headers: Record<string, string> = { Accept: "application/json" };
    let body: BodyInit | undefined;
    if (req.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(req.json); }
    else if (req.body) { headers["Content-Type"] = req.body.type || "application/octet-stream"; body = req.body; }
    let res: Response;
    try {
      res = await this.fetcher(url, { method: req.method ?? "GET", headers, body, credentials: "same-origin" });
    } catch {
      return fail(0, "internal", "Could not reach the aiglue server. Check your connection and try again.");
    }
    if (!res.ok) throw await this.errorFrom(res);
    return res;
  }

  private async errorFrom(res: Response): Promise<ApiError> {
    let body: ApiErrorBody | null = null;
    try { body = errorBodySchema.parse(await res.json()); } catch { /* not the contract's error shape */ }
    return new ApiError(res.status, body ?? { code: codeForStatus(res.status), message: res.status === 401 ? "Your session has ended. Reload the page to sign in again." : `The server could not do that (HTTP ${res.status}).` });
  }

  private async json(path: string, req?: Request): Promise<unknown> {
    const res = await this.request(path, req);
    if (!(res.headers.get("Content-Type") ?? "").includes("json")) {
      // A sign-in page served in place of data, usually after the session expired.
      return fail(401, "unauthenticated", "The server sent a page instead of data. Reload the page; you may need to sign in again.");
    }
    try { return await res.json(); } catch { return fail(502, "internal", "The server sent data that could not be read."); }
  }

  private async parsed<T>(schema: z.ZodType<T>, what: string, path: string, req?: Request): Promise<T> {
    const result = schema.safeParse(await this.json(path, req));
    return result.success ? result.data : fail(502, "internal", `The server sent ${what} this version of aiglue cannot read.`);
  }

  private workflow(path: string, req?: Request) { return this.parsed(workflowSchema, "a workflow", path, req); }
  private async run(path: string, req?: Request) { return this.track(await this.parsed(runSchema, "a run", path, req)); }
  private list<T>(what: string, path: string, req?: Request) { return this.parsed(z.array(z.custom<T>((v) => !!v && typeof v === "object")), what, path, req); }

  // Changes ----------------------------------------------------------------------------------

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    const onFocus = () => { if (document.visibilityState === "visible") listener(); };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onFocus);
    this.schedule();
    return () => {
      this.listeners.delete(listener);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onFocus);
      if (!this.listeners.size && this.timer) { clearTimeout(this.timer); this.timer = null; }
    };
  }

  private emit() { for (const l of [...this.listeners]) l(); }
  private changed<T>(value: T): T { this.emit(); return value; }

  private track<T extends { id: string; status: Run["status"] }>(run: T): T {
    if (isActive(run.status)) this.active.add(run.id); else this.active.delete(run.id);
    this.schedule();
    return run;
  }

  /** While a run is active and someone listens: check it every `pollMs`, then tell the listeners. */
  private schedule() {
    if (this.timer || !this.active.size || !this.listeners.size) return;
    this.timer = setTimeout(async () => {
      for (const id of [...this.active]) {
        try { await this.getRun(id); } catch (e) { if (e instanceof ApiError && e.body.code === "not_found") this.active.delete(id); }
      }
      this.timer = null;
      if (!this.listeners.size) return;
      this.emit();
      this.schedule();
    }, this.pollMs);
  }

  // Workflows --------------------------------------------------------------------------------

  listWorkflows(): Promise<WorkflowSummary[]> { return this.list("workflows", "/workflows"); }

  getWorkflow(id: string): Promise<Workflow> { return this.workflow(`/workflows/${encodeURIComponent(id)}`); }

  async createWorkflow(input: { name: string; description?: string; draft: DefinitionInput }): Promise<Workflow> {
    return this.changed(await this.workflow("/workflows", { method: "POST", json: input }));
  }

  async saveDraft(id: string, input: { revision: number; name?: string; description?: string; draft: DefinitionInput }): Promise<Workflow> {
    return this.changed(await this.workflow(`/workflows/${encodeURIComponent(id)}/draft`, { method: "PUT", json: input }));
  }

  async saveVersion(id: string, input: { revision: number; note?: string }): Promise<Workflow> {
    return this.changed(await this.workflow(`/workflows/${encodeURIComponent(id)}/versions`, { method: "POST", json: input }));
  }

  async deleteWorkflow(id: string, revision: number): Promise<void> {
    await this.request(`/workflows/${encodeURIComponent(id)}`, { method: "DELETE", query: { revision } });
    this.emit();
  }

  // Runs -------------------------------------------------------------------------------------

  async startRun(workflowId: string, input: { version: number | "draft"; trigger: "manual" | "try"; rowLimit?: number }): Promise<Run> {
    return this.changed(await this.run(`/workflows/${encodeURIComponent(workflowId)}/runs`, { method: "POST", json: input }));
  }

  async listRuns(filter: { workflowId?: string; limit?: number } = {}): Promise<RunSummary[]> {
    const runs = await this.list<RunSummary>("runs", "/runs", { query: { workflowId: filter.workflowId, limit: filter.limit } });
    for (const r of runs) if (typeof r.id === "string") this.track(r);
    return runs;
  }

  getRun(id: string): Promise<Run> { return this.run(`/runs/${encodeURIComponent(id)}`); }

  async cancelRun(id: string): Promise<Run> {
    return this.changed(await this.run(`/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" }));
  }

  // Sources, files, models -------------------------------------------------------------------

  previewSource(source: Source, options: { limit?: number; outputColumns?: string[] } = {}): Promise<SourcePreview> {
    return this.json("/sources/preview", { method: "POST", json: { source, ...options } }) as Promise<SourcePreview>;
  }

  listConnections(): Promise<Connection[]> { return this.list("connections", "/connections"); }

  listFiles(prefix = ""): Promise<StorageFile[]> { return this.list("files", "/files", { query: { prefix } }); }

  async readFile(path: string): Promise<string> { return (await this.request(filePath(path))).text(); }

  async uploadFile(path: string, file: Blob, options: { overwrite?: boolean } = {}): Promise<StorageFile> {
    const url = filePath(path);
    return this.changed(await this.json(url, { method: "PUT", body: file, query: { overwrite: options.overwrite ? true : undefined } }) as StorageFile);
  }

  listModels(): Promise<ModelInfo[]> { return this.list("models", "/models"); }

  listTools(): Promise<ToolServer[]> { return this.parsed(z.array(toolServerSchema), "a tool list", "/tools"); }
}
