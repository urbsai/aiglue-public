import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ApiError } from "../src/aiglue/api";
import { LocalAiglueApi, type KeyValueStore } from "../src/aiglue/local-api";

/**
 * A stand-in for the Python API: the routes of `docs/api-contract.md` over real HTTP, served by the
 * local mock in memory. It logs every request so tests can check what the client sends.
 */

export type LoggedRequest = { method: string; path: string; query: Record<string, string>; body: unknown };

export type DummyServer = {
  /** Base URL up to and including `/api`, under a prefix as on Dash Enterprise. */
  baseUrl: string;
  backend: LocalAiglueApi;
  requests: LoggedRequest[];
  /** Answer the next request with this instead of routing it. */
  override: ((path: string) => { status: number; type: string; body: string } | null) | null;
  close(): Promise<void>;
};

export function memory(): KeyValueStore {
  const data = new Map<string, string>();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

const PREFIX = "/apps/aiglue/api";

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/** `port` 0 picks a free one. Answers cross-origin requests too, so a page served elsewhere can use it. */
export async function startDummyServer(backend = new LocalAiglueApi({ storage: memory(), mock: { passRate: 1 } }), port = 0): Promise<DummyServer> {
  const requests: LoggedRequest[] = [];
  const dummy: Partial<DummyServer> = { backend, requests, override: null };

  const route = async (method: string, parts: string[], query: URLSearchParams, raw: Buffer, type: string): Promise<{ status: number; json?: unknown; text?: string }> => {
    const body = type.includes("json") && raw.length ? JSON.parse(raw.toString("utf8")) : undefined;
    const [a, b, c] = parts;
    const at = (m: string, n: number) => method === m && parts.length === n;
    if (a === "workflows") {
      if (at("GET", 1)) return { status: 200, json: await backend.listWorkflows() };
      if (at("POST", 1)) return { status: 201, json: await backend.createWorkflow(body) };
      if (at("GET", 2)) return { status: 200, json: await backend.getWorkflow(b) };
      if (at("DELETE", 2)) { await backend.deleteWorkflow(b, Number(query.get("revision"))); return { status: 204 }; }
      if (at("PUT", 3) && c === "draft") return { status: 200, json: await backend.saveDraft(b, body) };
      if (at("POST", 3) && c === "versions") return { status: 200, json: await backend.saveVersion(b, body) };
      if (at("POST", 3) && c === "runs") return { status: 202, json: await backend.startRun(b, body) };
    }
    if (a === "runs") {
      if (at("GET", 1)) return { status: 200, json: await backend.listRuns({ workflowId: query.get("workflowId") ?? undefined, limit: query.has("limit") ? Number(query.get("limit")) : undefined }) };
      if (at("GET", 2)) return { status: 200, json: await backend.getRun(b) };
      if (at("POST", 3) && c === "cancel") return { status: 200, json: await backend.cancelRun(b) };
    }
    if (a === "sources" && b === "preview" && at("POST", 2)) return { status: 200, json: await backend.previewSource(body.source, { limit: body.limit, outputColumns: body.outputColumns }) };
    if (a === "connections" && at("GET", 1)) return { status: 200, json: await backend.listConnections() };
    if (a === "models" && at("GET", 1)) return { status: 200, json: await backend.listModels() };
    if (a === "tools" && at("GET", 1)) return { status: 200, json: await backend.listTools() };
    if (a === "files") {
      if (at("GET", 1)) return { status: 200, json: await backend.listFiles(query.get("prefix") ?? "") };
      const path = parts.slice(1).join("/");
      if (method === "GET" && parts.length > 1) return { status: 200, text: await backend.readFile(path) };
      if (method === "PUT" && parts.length > 1) return { status: 200, json: await backend.uploadFile(path, new Blob([new Uint8Array(raw)], { type }), { overwrite: query.get("overwrite") === "true" }) };
    }
    throw new ApiError(404, { code: "not_found", message: "No such route." });
  };

  const server: Server = createServer(async (req, res) => {
    if (req.headers.origin) res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
    if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE", "Access-Control-Allow-Headers": "Content-Type, Accept" }); res.end(); return; }
    const url = new URL(req.url ?? "/", "http://localhost");
    const raw = await readBody(req);
    const type = req.headers["content-type"] ?? "";
    const path = url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname;
    requests.push({ method: req.method ?? "GET", path, query: Object.fromEntries(url.searchParams), body: type.includes("json") && raw.length ? JSON.parse(raw.toString("utf8")) : raw.length ? raw.toString("utf8") : undefined });
    const forced = dummy.override?.(path);
    if (forced) { res.writeHead(forced.status, { "Content-Type": forced.type }); res.end(forced.body); return; }
    try {
      if (!url.pathname.startsWith(PREFIX + "/")) throw new ApiError(404, { code: "not_found", message: "No such route." });
      const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
      const out = await route(req.method ?? "GET", parts, url.searchParams, raw, type);
      if (out.text !== undefined) { res.writeHead(out.status, { "Content-Type": "text/plain; charset=utf-8" }); res.end(out.text); }
      else if (out.json !== undefined) { res.writeHead(out.status, { "Content-Type": "application/json" }); res.end(JSON.stringify(out.json)); }
      else { res.writeHead(out.status); res.end(); }
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(500, { code: "internal", message: "Something went wrong." });
      res.writeHead(err.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(err.body));
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  dummy.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}${PREFIX}`;
  dummy.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  return dummy as DummyServer;
}
