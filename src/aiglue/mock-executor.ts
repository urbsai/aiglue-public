import { ExecutorError, type Executor, type JudgeRequest, type JudgeResponse, type StepRequest, type StepResponse } from "./engine";
import type { Field } from "./workflow";

/**
 * A stand-in for the model, so every screen can be built and tested without spending tokens. Its
 * answers are made up but plausible and repeatable: the same seed and the same input give the same
 * output. Failures can be planned to show the error states.
 */

export type PlannedFailure = {
  rowIndex: number;
  /** Fail this step; leave out to fail the first step of the row. */
  stepId?: string;
  /** Make this LLM eval's judge unreachable instead of failing a step. */
  evalId?: string;
  /** `format` returns output that does not match the step's format. */
  kind: "model" | "connection" | "format";
};

export type MockOptions = {
  seed?: number;
  /** Share of LLM evals that pass, from 0 to 1. Default 0.8. */
  passRate?: number;
  failures?: PlannedFailure[];
  /** Wait for this share of the simulated duration, so progress can be watched. 0 (the default) does not wait. */
  delayScale?: number;
};

function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/** A small seeded random number generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STOP = new Set("a an and are as at be but by can could did do does for from had has have how i in is it its me my of on or our so that the their this to was we were what when where which who why will with you your about after again also because before into just more most only over some such than then them they these those there here very would should nobody".split(" "));

/**
 * Short phrases from the row's own text: runs of up to three uncommon words in a row, longest
 * first, so mock answers talk about "the pricing change" rather than about the prompt's wording.
 */
function phrases(texts: string[], count: number): string[] {
  const found: string[] = [];
  for (const text of texts.flatMap((t) => t.split(/[,.;:!?()\n]+/))) {
    let run: string[] = [];
    const flush = () => { if (run.length) found.push(run.slice(0, 3).join(" ")); run = []; };
    for (const raw of text.split(/[^\p{L}\p{N}'-]+/u)) {
      const w = raw.toLowerCase();
      if (w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)) run.push(w); else flush();
    }
    flush();
  }
  const unique = [...new Set(found)];
  return unique.sort((a, b) => b.split(" ").length - a.split(" ").length || unique.indexOf(a) - unique.indexOf(b)).slice(0, count);
}

const pick = <T>(rand: () => number, items: readonly T[]): T => items[Math.floor(rand() * items.length)];

const OPENINGS = [
  "Most of this comes down to the {a}.",
  "The main factor here is the {a}.",
  "Looking at the {a} and the {b}, the picture is fairly clear.",
  "The short answer is that the {a} explains most of it.",
];
const MIDDLES = [
  "The {b} plays a smaller part, but it is worth checking.",
  "This is consistent with what was reported about the {b}.",
  "A quick comparison with the {c} would confirm it.",
  "There is no sign that the {c} changed over the same period.",
];
const CLOSINGS = [
  "Treat this as a first reading rather than a final answer.",
  "No further action seems needed for now.",
  "A follow-up check next week would settle it.",
];

function mockText(rand: () => number, source: string[]): string {
  const [a = "request", b = "context", c = "earlier figures"] = phrases(source, 3);
  const fill = (s: string) => s.replace("{a}", a).replace("{b}", b).replace("{c}", c);
  const parts = [fill(pick(rand, OPENINGS))];
  if (rand() < 0.75) parts.push(fill(pick(rand, MIDDLES)));
  if (rand() < 0.5) parts.push(pick(rand, CLOSINGS));
  return parts.join(" ");
}

function mockField(rand: () => number, field: Field, source: string[]): unknown {
  if (!field.required && rand() < 0.15) return null;
  switch (field.type) {
    case "text": return mockText(rand, source).split(". ")[0].replace(/\.$/, "");
    case "number": return Math.round(rand() * 200);
    case "yes_no": return rand() < 0.4;
    case "choice": return pick(rand, field.options);
    case "list": return phrases(source, 1 + Math.floor(rand() * 3)).map((p) => p.charAt(0).toUpperCase() + p.slice(1));
  }
}

const normal = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
function columnFor(input: Record<string, string>, name: string): string | undefined {
  const column = Object.keys(input).find((c) => normal(c) === normal(name));
  return column && input[column].trim() ? input[column] : undefined;
}

/** A plausible value for a tool input: the row's column of that name, or something drawn from what is known so far. */
function toolInput(rand: () => number, name: string, input: Record<string, string>, context: string[]): string {
  const direct = columnFor(input, name);
  if (direct !== undefined) return direct;
  const first = Object.values(input).find((v) => v.trim()) ?? "";
  if (name === "sql") return `SELECT case_id, product_area, status FROM cases WHERE customer = '${(columnFor(input, "customer") ?? first).replace(/'/g, "''")}'`;
  if (name === "query") return phrases(context, 3).join(" ") || first;
  if (name === "note") return mockText(rand, context).split(". ")[0];
  return first;
}

/** Output that does not match the format, for a planned format failure. */
function badOutput(request: StepRequest): string {
  if (request.output.kind === "text") return "";
  const choice = request.output.fields.find((f) => f.type === "choice");
  if (choice) return JSON.stringify({ [choice.name]: "Unknown" });
  return "Sorry, I could not produce that.";
}

const tokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return signal?.aborted ? Promise.reject(new Error("Cancelled")) : Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Cancelled"));
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new Error("Cancelled")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createMockExecutor(options: MockOptions = {}): Executor {
  const seed = options.seed ?? 1;
  const passRate = options.passRate ?? 0.8;
  const failures = options.failures ?? [];
  const delayScale = options.delayScale ?? 0;
  const firstStep = new Map<number, string>();

  return {
    name: "mock",

    async runStep(request: StepRequest, signal?: AbortSignal): Promise<StepResponse> {
      if (!firstStep.has(request.rowIndex)) firstStep.set(request.rowIndex, request.stepId);
      const rand = random(hash(`${seed}|${request.stepId}|${request.prompt}`));
      const planned = failures.find((f) => f.rowIndex === request.rowIndex && !f.evalId && (f.stepId ?? firstStep.get(request.rowIndex)) === request.stepId);
      const sent = request.instructions + request.prompt + request.examples.map((e) => JSON.stringify(e)).join("");
      const inputTokens = tokens(sent) + 40 * request.references.length;

      if (planned?.kind === "connection" || planned?.kind === "model") {
        await wait(400 * delayScale, signal);
        throw planned.kind === "connection"
          ? new ExecutorError("connection", "Could not reach the model gateway (simulated).")
          : new ExecutorError("model", "The model returned an error (simulated).");
      }

      // With tools: first call the ones the row can fill in, then the rest, each once; then answer.
      if (request.tools.length && !planned) {
        const called = new Set(request.toolResults.map((r) => r.tool));
        const pending = request.tools.filter((t) => !called.has(t.ref));
        if (pending.length) {
          const fromRow = pending.filter((t) => t.inputs.every((i) => !i.required || columnFor(request.input, i.name) !== undefined));
          const batch = !request.toolResults.length && fromRow.length ? fromRow : pending;
          const context = [...request.toolResults.map((r) => r.result), ...Object.values(request.input)];
          const toolCalls = batch.map((t) => ({ tool: t.ref, input: Object.fromEntries(t.inputs.map((i) => [i.name, toolInput(rand, i.name, request.input, context)])) }));
          const durationMs = Math.round(250 + rand() * 200);
          await wait(durationMs * delayScale, signal);
          return { rawOutput: null, toolCalls, inputTokens, outputTokens: 25 * toolCalls.length, durationMs };
        }
      }

      // Talk about what the tools found and the row's own content; fall back to the prompt when both are empty.
      const found = [...request.toolResults.map((r) => r.result).filter((r) => !r.startsWith("Error:") && !r.startsWith("Not run:")), ...Object.values(request.input)];
      const source = found.some((v) => v.trim()) ? found : [request.prompt];
      let rawOutput: string;
      if (planned?.kind === "format") rawOutput = badOutput(request);
      else if (request.output.kind === "text") rawOutput = mockText(rand, source);
      else {
        const value: Record<string, unknown> = {};
        for (const field of request.output.fields) value[field.name] = mockField(rand, field, source);
        rawOutput = JSON.stringify(value);
      }
      const outputTokens = tokens(rawOutput);
      const durationMs = Math.round(300 + outputTokens * 15 + rand() * 250);
      await wait(durationMs * delayScale, signal);
      return { rawOutput, inputTokens, outputTokens, durationMs };
    },

    async judge(request: JudgeRequest, signal?: AbortSignal): Promise<JudgeResponse> {
      const rand = random(hash(`${seed}|${request.evalId}|${request.subject}`));
      const inputTokens = tokens(request.subject + request.guidance) + 60;
      await wait(Math.round(250 + rand() * 200) * delayScale, signal);
      if (failures.some((f) => f.rowIndex === request.rowIndex && f.evalId === request.evalId)) {
        throw new ExecutorError("connection", "Could not reach the judge model (simulated).");
      }
      const met = rand() < passRate;
      if (request.kind === "criterion") {
        const reason = met ? "The text meets the criterion." : "The text does not clearly meet the criterion.";
        return { met, reason, inputTokens, outputTokens: tokens(reason) };
      }
      const score = met ? pick(rand, [4, 5]) : pick(rand, [1, 2, 3]);
      const reason = met ? "Clear and consistent with the rubric." : "Only partly meets the rubric.";
      return { score, reason, inputTokens, outputTokens: tokens(reason) };
    },
  };
}
