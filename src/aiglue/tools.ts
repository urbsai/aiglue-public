import { z } from "zod";

/**
 * Tools a step's model can call while it works on a row: looking up a record, searching documents,
 * querying a table. They come from tool servers (MCP servers, or the backend's own) that the backend
 * configures and lists by name, the way it does connections; a workflow names the tools it uses as
 * `server/tool` and never holds credentials.
 *
 * Tools that only read run on every run. Tools that change something (`effect: "write"`) are not
 * run on try-outs: the call is recorded as skipped, as try-outs never write output either.
 */

const name = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/).max(64);

export const toolInputSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/).max(64),
  description: z.string().max(500).default(""),
  required: z.boolean().default(true),
});

export const toolInfoSchema = z.object({
  name,
  description: z.string().max(1_000),
  effect: z.enum(["read", "write"]),
  /** Inputs are text; the model fills them in. */
  inputs: z.array(toolInputSchema).max(20).default([]),
});

export const toolServerSchema = z.object({
  name,
  label: z.string().min(1).max(120),
  description: z.string().max(1_000).default(""),
  tools: z.array(toolInfoSchema).max(100),
});

export type ToolInput = z.infer<typeof toolInputSchema>;
export type ToolInfo = z.infer<typeof toolInfoSchema>;
export type ToolServer = z.infer<typeof toolServerSchema>;

/** How a step names a tool. */
export const toolRef = (server: string, tool: string) => `${server}/${tool}`;
/** A tool's name for people: `cases/customer_history` is "customer history". */
export const toolName = (ref: string) => (ref.split("/")[1] ?? ref).replace(/_/g, " ");
export const TOOL_REF = /^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*$/;

export function findTool(servers: ToolServer[], ref: string): { server: ToolServer; tool: ToolInfo } | null {
  const [s, t] = ref.split("/");
  const server = servers.find((x) => x.name === s);
  const tool = server?.tools.find((x) => x.name === t);
  return server && tool ? { server, tool } : null;
}

/** A tool that answered with a problem: recorded on the call and shown to the model, never a run error. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/** Runs tool calls for the engine: the mock tools here, the configured servers on the backend. */
export interface ToolRunner {
  readonly servers: ToolServer[];
  call(ref: string, input: Record<string, string>, signal?: AbortSignal): Promise<{ output: string; durationMs: number }>;
}
