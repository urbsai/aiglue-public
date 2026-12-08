import { parseStepOutput, runRuleCheck } from "./output";
import { RUN_FORMAT, type EvalResult, type RowResult, type Run, type RunError, type StepTrace, type ToolCall } from "./run";
import { TemplateError, renderTemplate, type TemplateValues } from "./template";
import { ToolError, findTool, type ToolInfo, type ToolRunner } from "./tools";
import type { Definition, Eval, OutputFormat, Step } from "./workflow";

/**
 * Runs a workflow over rows that have already been read from its source, and produces a run in
 * the run format. The model calls go through an executor: the mock one here, a real one on the
 * internal backend. Everything else (filling in templates, the tool-call loop, checking output,
 * rule evals, stopping at the first real error) happens here, so it is the reference for the
 * backend's runner.
 *
 * Reading the source and writing the output are not part of this: each row's `output` is what
 * should be written.
 */

/** What a step asks the model to do. */
export type StepRequest = {
  rowIndex: number;
  stepId: string;
  /** The row's input columns, for logging and for the mock. The prompt already holds what the model needs. */
  input: Record<string, string>;
  model: string;
  instructions: string;
  prompt: string;
  output: OutputFormat;
  /** The step's good examples, to show the model. */
  examples: { input: Record<string, string>; output: string }[];
  /** Paths in file storage the model may use. */
  references: string[];
  /** The tools the model may call, described for it. Empty when the step uses none. */
  tools: (ToolInfo & { ref: string })[];
  /** The tool calls made so far for this step and row, with what each returned. */
  toolResults: { tool: string; input: Record<string, string>; result: string }[];
};
/**
 * Either the step's answer, or tool calls the model wants made first. After the calls, the engine
 * asks again with their results in `toolResults`, until the model answers.
 */
export type StepResponse = {
  rawOutput: string | null;
  toolCalls?: { tool: string; input: Record<string, string> }[];
  inputTokens: number; outputTokens: number; durationMs: number;
};

/** What an LLM eval asks its judge. `guidance` is the filled-in rubric or criterion. */
export type JudgeRequest = {
  rowIndex: number;
  stepId: string | null;
  evalId: string;
  kind: "judge" | "criterion";
  model: string;
  subject: string;
  guidance: string;
  /** Good and bad examples of the step being judged, if any. */
  examples: { kind: "good" | "bad"; output: string; note: string }[];
};
/** A judge returns a score from 1 to 5; a criterion check returns met or not. */
export type JudgeResponse = { score?: number; met?: boolean; reason: string; inputTokens: number; outputTokens: number };

/** A failed model call. `connection` means the model could not be reached; `model` means it refused or errored. */
export class ExecutorError extends Error {
  constructor(readonly kind: "model" | "connection", message: string) {
    super(message);
    this.name = "ExecutorError";
  }
}

export interface Executor {
  readonly name: "mock" | "live";
  runStep(request: StepRequest, signal?: AbortSignal): Promise<StepResponse>;
  judge(request: JudgeRequest, signal?: AbortSignal): Promise<JudgeResponse>;
}

export type InputRow = { values: Record<string, string>; sourceRow?: number | null };

export type RunOptions = {
  id: string;
  workflowId: string;
  workflowVersion: number | "draft";
  definition: Definition;
  trigger: Run["trigger"];
  rows: InputRow[];
  executor: Executor;
  /** Runs the tool calls steps make. A step that names tools needs one. */
  tools?: ToolRunner;
  now?: () => string;
  /**
   * Called with a copy of the run after it starts, after every step and when it ends. `current` is
   * the row in progress, which joins `run.rows` only once it is complete.
   */
  onProgress?: (run: Run, current: RowResult | null) => void;
  /** Aborting stops the run; a row cut short is dropped, so the run only holds complete rows. */
  signal?: AbortSignal;
};

class Cancelled extends Error {}

export async function runWorkflow(options: RunOptions): Promise<Run> {
  const { definition, executor, signal } = options;
  const now = options.now ?? (() => new Date().toISOString());
  let current: RowResult | null = null;
  const emit = () => options.onProgress?.(structuredClone(run), structuredClone(current));
  const started = now();
  const run: Run = {
    format: RUN_FORMAT, version: 1,
    id: options.id, workflowId: options.workflowId, workflowVersion: options.workflowVersion,
    definition: structuredClone(definition),
    trigger: options.trigger, runner: executor.name,
    status: "running", createdAt: started, startedAt: started, finishedAt: null,
    plannedRows: Math.min(options.rows.length, definition.maxRows),
    rows: [], error: null,
  };
  const finish = (status: "succeeded" | "failed" | "cancelled", error: RunError | null = null) => {
    current = null;
    run.status = status; run.error = error; run.finishedAt = now();
    emit();
    return run;
  };
  emit();

  for (let index = 0; index < (run.plannedRows ?? 0); index++) {
    if (signal?.aborted) return finish("cancelled");
    const source = options.rows[index];
    const row: RowResult = { index, sourceRow: source.sourceRow ?? null, input: {}, status: "succeeded", steps: [], evals: [], output: {} };
    current = row;
    const fail = (error: RunError) => { row.status = "failed"; run.rows.push(row); return finish("failed", error); };

    const absent = definition.source.columns.filter((c) => !Object.hasOwn(source.values, c));
    for (const c of definition.source.columns) row.input[c] = source.values[c] ?? "";
    if (absent.length) return fail({ kind: "source", message: `The row has no ${absent.map((c) => `"${c}"`).join(", ")} column.`, rowIndex: index, stepId: null });

    const values: TemplateValues = { ...row.input };
    try {
      for (const step of definition.steps) {
        const request: StepRequest = {
          rowIndex: index, stepId: step.id, input: row.input, model: step.model,
          instructions: renderTemplate(step.instructions, values),
          prompt: renderTemplate(step.prompt, values),
          output: step.output,
          examples: step.examples.filter((e) => e.kind === "good").map((e) => ({ input: e.input, output: e.output })),
          references: step.references,
          tools: step.tools.map((ref) => { const found = options.tools && findTool(options.tools.servers, ref); return found ? { ...found.tool, ref } : null; }).filter((t) => t !== null),
          toolResults: [],
        };
        const trace: StepTrace = {
          stepId: step.id, model: step.model, instructions: request.instructions, prompt: request.prompt,
          rawOutput: null, value: null, toolCalls: [], evals: [], inputTokens: 0, outputTokens: 0, durationMs: 0, error: null,
        };
        const stepError = (kind: RunError["kind"], message: string) => {
          trace.error = { kind, message, rowIndex: index, stepId: step.id };
          row.steps.push(trace);
          return fail(trace.error);
        };
        if (request.tools.length < step.tools.length) {
          const missing = step.tools.filter((ref) => !request.tools.some((t) => t.ref === ref));
          return stepError("connection", `${missing.map((m) => `"${m}"`).join(", ")} ${missing.length === 1 ? "is" : "are"} not available on this server.`);
        }
        // Ask the model; while it asks for tools, make the calls and ask again with the results.
        let rawOutput: string | null = null;
        for (;;) {
          let response: StepResponse;
          try {
            response = await executor.runStep({ ...request, toolResults: trace.toolCalls.map((c) => ({ tool: c.tool, input: c.input, result: toolResult(c) })) }, signal);
          } catch (e) {
            if (signal?.aborted) throw new Cancelled();
            if (!(e instanceof ExecutorError)) throw e;
            return stepError(e.kind, e.message);
          }
          trace.inputTokens += response.inputTokens; trace.outputTokens += response.outputTokens; trace.durationMs += response.durationMs;
          const wanted = response.toolCalls ?? [];
          if (!wanted.length) { rawOutput = response.rawOutput; break; }
          if (trace.toolCalls.length + wanted.length > step.maxToolCalls) return stepError("model", `The model asked for more than ${step.maxToolCalls} tool calls for this row.`);
          for (const call of wanted) trace.toolCalls.push(await callTool(step, call, options.tools, options.trigger, signal));
          emit();
        }
        trace.rawOutput = rawOutput;
        if (rawOutput === null) return stepError("format", "The model returned no answer.");
        const parsed = parseStepOutput(rawOutput, step.output);
        if (!parsed.ok) {
          trace.error = { kind: "format", message: parsed.message, rowIndex: index, stepId: step.id };
          row.steps.push(trace);
          return fail(trace.error);
        }
        trace.value = parsed.value;
        values[step.key] = parsed.value;
        const examples = step.examples.map((e) => ({ kind: e.kind, output: e.output, note: e.note }));
        for (const e of step.evals) trace.evals.push(await runEval(e, values, executor, { rowIndex: index, stepId: step.id, examples }, signal));
        row.steps.push(trace);
        emit();
      }
      for (const e of definition.evals) row.evals.push(await runEval(e, values, executor, { rowIndex: index, stepId: null, examples: [] }, signal));
      for (const c of definition.output.columns) row.output[c.column] = renderTemplate(c.value, values);
    } catch (e) {
      if (e instanceof Cancelled || signal?.aborted) return finish("cancelled");
      // A valid definition never refers to a missing value, so this is a bug, not a row problem.
      const message = e instanceof TemplateError ? e.message : e instanceof Error ? e.message : String(e);
      return fail({ kind: "internal", message, rowIndex: index, stepId: null });
    }
    current = null;
    run.rows.push(row);
    emit();
  }
  return finish("succeeded");
}

/** What the model is told a call returned. */
export function toolResult(c: ToolCall): string {
  if (c.skipped) return "Not run: this tool changes data, and a try-out changes nothing. Carry on as if it succeeded.";
  return c.output ?? `Error: ${c.error ?? "no result"}`;
}

/**
 * Makes one tool call. Whatever goes wrong is recorded on the call and told to the model, which can
 * carry on without it; only cancelling stops here.
 */
async function callTool(step: Step, call: { tool: string; input: Record<string, string> }, runner: ToolRunner | undefined, trigger: Run["trigger"], signal?: AbortSignal): Promise<ToolCall> {
  const record = (patch: Partial<ToolCall>): ToolCall => ({ tool: call.tool, input: call.input, output: null, error: null, skipped: false, durationMs: 0, ...patch });
  if (!step.tools.includes(call.tool)) return record({ error: `This step may not use "${call.tool}".` });
  const found = runner && findTool(runner.servers, call.tool);
  if (!runner || !found) return record({ error: `"${call.tool}" is not available.` });
  const missing = found.tool.inputs.filter((i) => i.required && !call.input[i.name]?.trim()).map((i) => i.name);
  if (missing.length) return record({ error: `Missing ${missing.join(", ")}.` });
  if (found.tool.effect === "write" && trigger === "try") return record({ skipped: true, output: null, error: null });
  try {
    const { output, durationMs } = await runner.call(call.tool, call.input, signal);
    return record({ output: output.slice(0, 50_000), durationMs });
  } catch (e) {
    if (signal?.aborted) throw new Cancelled();
    return record({ error: e instanceof ToolError ? e.message : "The tool failed." });
  }
}

async function runEval(
  e: Eval,
  values: TemplateValues,
  executor: Executor,
  at: { rowIndex: number; stepId: string | null; examples: JudgeRequest["examples"] },
  signal?: AbortSignal,
): Promise<EvalResult> {
  const subject = renderTemplate(e.subject, values);
  if (e.kind === "rule") return runRuleCheck(e.id, e.check, subject);
  const guidance = renderTemplate(e.kind === "judge" ? e.rubric : e.criterion, values);
  const error = (reason: string): EvalResult => ({ evalId: e.id, outcome: "error", score: null, reason, inputTokens: 0, outputTokens: 0 });
  let response: JudgeResponse;
  try {
    response = await executor.judge({ ...at, evalId: e.id, kind: e.kind, model: e.model, subject, guidance }, signal);
  } catch (err) {
    if (signal?.aborted) throw new Cancelled();
    // A judge that could not be reached is an eval problem, not a run error.
    if (err instanceof ExecutorError) return error(err.message);
    throw err;
  }
  const usage = { inputTokens: response.inputTokens, outputTokens: response.outputTokens };
  if (e.kind === "judge") {
    const score = response.score;
    if (typeof score !== "number" || !Number.isFinite(score) || score < 1 || score > 5) return { ...error("The judge did not return a score from 1 to 5."), ...usage };
    return { evalId: e.id, outcome: score >= e.passScore ? "passed" : "failed", score, reason: response.reason, ...usage };
  }
  if (typeof response.met !== "boolean") return { ...error("The judge did not say whether the criterion was met."), ...usage };
  return { evalId: e.id, outcome: response.met ? "passed" : "failed", score: null, reason: response.reason, ...usage };
}
