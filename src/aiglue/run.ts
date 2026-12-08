import { z } from "zod";
import { MAX_ROWS, definitionSchema } from "./workflow";

/**
 * The run format: what one execution of a workflow did, row by row and step by step. The mock
 * runner here and the real runner on the internal backend both produce it.
 *
 * Rows are processed in order, each through every step before the next row starts. A real error
 * (source, model, connection, output format, writing output) stops the run: the failing row is the
 * last one recorded and later rows never run. A failed eval does not stop anything; nor does an
 * eval that could not be scored, which is recorded with the outcome "error".
 */

export const RUN_FORMAT = "aiglue-run";

const id = z.string().min(1).max(64);
const timestamp = z.iso.datetime();
const count = z.int().min(0);

export const errorKinds = ["source", "model", "connection", "format", "output", "internal"] as const;

export const runErrorSchema = z.object({
  kind: z.enum(errorKinds),
  message: z.string().min(1).max(5_000),
  /** The row and step where it happened; null when it happened outside a row (reading the source, writing output). */
  rowIndex: z.int().min(0).nullable(),
  stepId: z.string().nullable(),
});

export const evalResultSchema = z.object({
  evalId: id,
  outcome: z.enum(["passed", "failed", "error"]),
  /** 1 to 5 for judges; null for other evals. */
  score: z.number().min(1).max(5).nullable().default(null),
  /** The judge's reasoning, the rule that failed, or why the eval could not be scored. */
  reason: z.string().max(5_000).default(""),
  /** Tokens the judge used; 0 for rule checks. */
  inputTokens: count.default(0),
  outputTokens: count.default(0),
});

const usage = { inputTokens: count, outputTokens: count, durationMs: count };

/** One call the model made to a tool while working on a row, in the order made. */
export const toolCallSchema = z.object({
  /** `server/tool`. */
  tool: z.string().min(1).max(200),
  input: z.record(z.string(), z.string()),
  /** What the tool returned, as given to the model; null when it failed or was skipped. */
  output: z.string().max(50_000).nullable(),
  /** Why the call failed; the model was told and carried on. */
  error: z.string().max(5_000).nullable().default(null),
  /** Not run because the tool changes data and this was a try-out. */
  skipped: z.boolean().default(false),
  durationMs: count.default(0),
});

export const stepTraceSchema = z.object({
  stepId: id,
  model: z.string().min(1),
  /** The filled-in instructions and prompt exactly as sent. */
  instructions: z.string().default(""),
  prompt: z.string(),
  rawOutput: z.string().nullable(),
  /** The parsed output: text, or an object for structured output. Null when the step failed. */
  value: z.union([z.string(), z.record(z.string(), z.unknown())]).nullable(),
  toolCalls: z.array(toolCallSchema).default([]),
  evals: z.array(evalResultSchema).default([]),
  ...usage,
  error: runErrorSchema.nullable().default(null),
});

export const rowResultSchema = z.object({
  /** Position among the rows this run read, starting at 0. */
  index: z.int().min(0),
  /** Where the row is in the source: the sheet row number or the line in the file, for writing back and for people. */
  sourceRow: z.int().min(1).nullable().default(null),
  input: z.record(z.string(), z.string()),
  status: z.enum(["succeeded", "failed"]),
  steps: z.array(stepTraceSchema),
  /** The workflow-level evals. */
  evals: z.array(evalResultSchema).default([]),
  /** The output columns for this row, as written. */
  output: z.record(z.string(), z.string()).default({}),
});

export const runSchema = z.object({
  format: z.literal(RUN_FORMAT),
  version: z.literal(1),
  id,
  workflowId: id,
  workflowVersion: z.union([z.int().min(1), z.literal("draft")]),
  /** A copy of what ran, so the run still reads correctly after the workflow changes. */
  definition: definitionSchema,
  trigger: z.enum(["manual", "schedule", "try"]),
  runner: z.enum(["mock", "live"]),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  createdAt: timestamp,
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  /** How many rows the run set out to process, once the source has been read. */
  plannedRows: z.int().min(0).max(MAX_ROWS).nullable(),
  rows: z.array(rowResultSchema).max(MAX_ROWS),
  error: runErrorSchema.nullable(),
}).superRefine((run, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const finished = run.status === "succeeded" || run.status === "failed" || run.status === "cancelled";

  if (run.status === "queued" && (run.startedAt || run.rows.length)) issue(["status"], "A queued run has not started and has no rows.");
  if (run.status !== "queued" && !run.startedAt) issue(["startedAt"], "A run that has started needs a start time.");
  if (finished !== Boolean(run.finishedAt)) issue(["finishedAt"], finished ? "A finished run needs a finish time." : "A run that has not finished cannot have a finish time.");
  if ((run.status === "failed") !== Boolean(run.error)) issue(["error"], run.status === "failed" ? "A failed run needs an error." : "Only a failed run has an error.");
  if (run.workflowVersion === "draft" && run.trigger !== "try") issue(["workflowVersion"], "Only a try run can use the unsaved draft; other runs use a saved version.");
  if (run.plannedRows !== null && run.rows.length > run.plannedRows) issue(["rows"], "The run has more rows than it planned.");
  if (run.status === "succeeded" && run.rows.length !== run.plannedRows) issue(["rows"], "A run that succeeded processed every planned row.");

  const definedSteps = run.definition.steps.map((s) => s.id);
  run.rows.forEach((row, i) => {
    if (i > 0 && row.index <= run.rows[i - 1].index) issue(["rows", i, "index"], "Rows are recorded in order.");
    const last = i === run.rows.length - 1;
    if (row.status === "failed" && !(last && run.status === "failed")) issue(["rows", i, "status"], "Only the last row of a failed run can fail; the run stops there.");
    const failedStep = row.steps.findIndex((s) => s.error);
    if (failedStep !== -1 && failedStep !== row.steps.length - 1) issue(["rows", i, "steps"], "Steps after a failed step do not run.");
    if (row.status === "succeeded" && (failedStep !== -1 || row.steps.length !== definedSteps.length)) issue(["rows", i, "status"], "A row that succeeded ran every step without an error.");
    row.steps.forEach((s, j) => {
      if (s.stepId !== definedSteps[j]) issue(["rows", i, "steps", j, "stepId"], `Steps run in the workflow's order; expected "${definedSteps[j]}".`);
    });
  });

  if (run.error?.rowIndex != null) {
    const last = run.rows.at(-1);
    if (!last || last.index !== run.error.rowIndex || last.status !== "failed") issue(["error", "rowIndex"], "The error's row is the last row recorded, and it failed.");
  }
});

export type RunError = z.infer<typeof runErrorSchema>;
export type EvalResult = z.infer<typeof evalResultSchema>;
export type StepTrace = z.infer<typeof stepTraceSchema>;
export type ToolCall = z.infer<typeof toolCallSchema>;
export type RowResult = z.infer<typeof rowResultSchema>;
export type Run = z.infer<typeof runSchema>;

export function parseRun(raw: string): Run {
  return runSchema.parse(JSON.parse(raw));
}

export type EvalTally = { passed: number; failed: number; error: number };

/** Counts each eval's outcomes across every row and step of a run, keyed by eval id. */
export function evalTallies(run: Run): Map<string, EvalTally> {
  const tallies = new Map<string, EvalTally>();
  const add = (r: EvalResult) => {
    const t = tallies.get(r.evalId) ?? { passed: 0, failed: 0, error: 0 };
    t[r.outcome] += 1;
    tallies.set(r.evalId, t);
  };
  for (const row of run.rows) {
    for (const step of row.steps) step.evals.forEach(add);
    row.evals.forEach(add);
  }
  return tallies;
}

/** Tokens and model time over the whole run, judges included. */
export function runUsage(run: Run): { inputTokens: number; outputTokens: number; durationMs: number } {
  const total = { inputTokens: 0, outputTokens: 0, durationMs: 0 };
  const addEval = (e: EvalResult) => { total.inputTokens += e.inputTokens; total.outputTokens += e.outputTokens; };
  for (const row of run.rows) {
    for (const s of row.steps) {
      total.inputTokens += s.inputTokens; total.outputTokens += s.outputTokens; total.durationMs += s.durationMs;
      s.evals.forEach(addEval);
    }
    row.evals.forEach(addEval);
  }
  return total;
}
