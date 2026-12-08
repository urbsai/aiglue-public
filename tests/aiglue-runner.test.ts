import test from "node:test";
import assert from "node:assert/strict";
import { runWorkflow, type Executor, type InputRow, type RunOptions } from "../src/aiglue/engine";
import { exampleWorkflows } from "../src/aiglue/examples";
import { createMockExecutor, type MockOptions } from "../src/aiglue/mock-executor";
import { parseStepOutput, runRuleCheck } from "../src/aiglue/output";
import { summarizeRun } from "../src/aiglue/api";
import { runSchema, runUsage, type Run } from "../src/aiglue/run";
import type { OutputFormat } from "../src/aiglue/workflow";

const [questions, triage] = exampleWorkflows;
const comments: InputRow[] = [
  "I was charged twice this month.",
  "The new export button saves me ten minutes every morning.",
  "App crashes when I open settings.",
  "Could you add a dark theme to the reports page?",
  "Support replied within an hour, very helpful.",
].map((comment, i) => ({ values: { id: `c-${i + 1}`, comment }, sourceRow: i + 2 }));

let clock = 0;
const now = () => new Date(Date.UTC(2026, 11, 8, 9, 0, clock++)).toISOString();

function run(workflow = triage, rows = comments, mock: MockOptions = {}, extra: Partial<RunOptions> = {}): Promise<Run> {
  return runWorkflow({
    id: "run-test", workflowId: workflow.id, workflowVersion: "draft", definition: workflow.draft,
    trigger: "try", rows, executor: createMockExecutor(mock), now, ...extra,
  });
}

test("a mock run processes every row, fills the output and is a valid run", async () => {
  const result = await run();
  assert.equal(runSchema.parse(result).status, "succeeded");
  assert.equal(result.rows.length, 5);
  for (const row of result.rows) {
    assert.deepEqual(Object.keys(row.output), ["category", "sentiment", "urgent", "summary"]);
    assert.ok(["Billing", "Product", "Support", "Other"].includes(row.output.category));
    assert.equal(row.steps[1].evals[0].evalId, "e-summary-short");
  }
  assert.match(result.rows[0].steps[1].prompt, new RegExp(`Summarise this ${result.rows[0].output.category} comment`), "later steps see earlier output");
  assert.ok(runUsage(result).inputTokens > 0);
  const summary = summarizeRun(result);
  assert.equal(summary.rowsDone, 5);
  assert.equal(summary.evals["e-summary-short"].passed + summary.evals["e-summary-short"].failed, 5);
});

test("only a try run can use the unsaved draft", async () => {
  const manual = await run(triage, comments.slice(0, 1), {}, { trigger: "manual" });
  assert.match(runSchema.safeParse(manual).error?.message ?? "", /Only a try run can use the unsaved draft/);
  assert.equal(runSchema.safeParse({ ...manual, workflowVersion: 1 }).success, true);
});

test("the same seed gives the same run, another seed a different one", async () => {
  const strip = (r: Run) => r.rows.map((row) => row.output);
  assert.deepEqual(strip(await run(triage, comments, { seed: 7 })), strip(await run(triage, comments, { seed: 7 })));
  assert.notDeepEqual(strip(await run(triage, comments, { seed: 7 })), strip(await run(triage, comments, { seed: 8 })));
});

test("a format error stops the run on that row", async () => {
  const result = await run(triage, comments, { failures: [{ rowIndex: 2, stepId: "s-classify", kind: "format" }] });
  runSchema.parse(result);
  assert.equal(result.status, "failed");
  assert.equal(result.rows.length, 3, "rows after the failure never run");
  assert.equal(result.rows[2].status, "failed");
  assert.equal(result.rows[2].steps.length, 1, "steps after the failure never run");
  assert.deepEqual({ kind: result.error?.kind, row: result.error?.rowIndex, step: result.error?.stepId }, { kind: "format", row: 2, step: "s-classify" });
  assert.match(result.error!.message, /category must be one of Billing, Product, Support, Other; got "Unknown"/);
});

test("a connection error on a later step stops the run too", async () => {
  const result = await run(triage, comments, { failures: [{ rowIndex: 0, stepId: "s-summary", kind: "connection" }] });
  runSchema.parse(result);
  assert.equal(result.error?.kind, "connection");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].steps.length, 2);
  assert.equal(result.rows[0].steps[1].rawOutput, null);
});

test("an unreachable judge is recorded on the eval and the run carries on", async () => {
  const rows = [{ values: { "Question": "Why did sign-ups fall?", "What they've seen": "A dip on Monday.", "Raised by": "Sam" } }];
  const result = await run(questions, rows, { failures: [{ rowIndex: 0, evalId: "e-answers", kind: "connection" }] });
  runSchema.parse(result);
  assert.equal(result.status, "succeeded");
  const answers = result.rows[0].steps[0].evals.find((e) => e.evalId === "e-answers");
  assert.equal(answers?.outcome, "error");
  assert.equal(result.rows[0].evals[0].evalId, "e-grounded");
  assert.ok(result.rows[0].output["Draft answer"]);
});

test("judge scores decide pass or fail against the pass score", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ values: { "Question": `Question ${i} about revenue`, "What they've seen": "", "Raised by": "Ana" } }));
  const allFail = await run(questions, rows, { passRate: 0 });
  for (const row of allFail.rows) {
    assert.equal(row.evals[0].outcome, "failed");
    assert.ok(row.evals[0].score! < 4);
  }
  const allPass = await run(questions, rows, { passRate: 1 });
  assert.ok(allPass.rows.every((row) => row.evals[0].outcome === "passed"));
});

test("a run takes at most the workflow's row limit", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ values: { "Question": `Q${i}`, "What they've seen": "", "Raised by": "Ana" } }));
  const result = await run(questions, rows);
  assert.equal(questions.draft.maxRows, 25);
  assert.equal(result.plannedRows, 25);
  assert.equal(result.rows.length, 25);
});

test("a row without an input column is a source error", async () => {
  const result = await run(triage, [{ values: { id: "c-1" } }]);
  runSchema.parse(result);
  assert.equal(result.error?.kind, "source");
  assert.match(result.error!.message, /"comment"/);
  assert.equal(result.rows[0].steps.length, 0);
});

test("progress is reported per step, and cancelling keeps only complete rows", async () => {
  const controller = new AbortController();
  const seen: [number, number | null][] = [];
  const result = await run(triage, comments, {}, {
    signal: controller.signal,
    onProgress: (r, current) => {
      seen.push([r.rows.length, current ? current.steps.length : null]);
      if (r.rows.length === 1 && current?.steps.length === 1) controller.abort();
    },
  });
  runSchema.parse(result);
  assert.equal(result.status, "cancelled");
  assert.equal(result.rows.length, 1);
  assert.deepEqual(seen.slice(0, 4), [[0, null], [0, 1], [0, 2], [1, null]]);
});

test("executor bugs become internal errors, not crashes", async () => {
  const broken: Executor = { name: "mock", runStep: async () => { throw new TypeError("boom"); }, judge: async () => ({ reason: "", inputTokens: 0, outputTokens: 0 }) };
  const result = await runWorkflow({ id: "r", workflowId: "w", workflowVersion: "draft", definition: triage.draft, trigger: "try", rows: comments, executor: broken, now });
  runSchema.parse(result);
  assert.equal(result.error?.kind, "internal");
});

const fields: OutputFormat = {
  kind: "json",
  fields: [
    { name: "category", type: "choice", options: ["Billing", "Other"], description: "", required: true },
    { name: "count", type: "number", options: [], description: "", required: false },
    { name: "urgent", type: "yes_no", options: [], description: "", required: true },
    { name: "tags", type: "list", options: [], description: "", required: false },
  ],
};

test("structured output is checked and tidied", () => {
  assert.deepEqual(parseStepOutput('```json\n{"category":"billing","count":"3","urgent":"yes","tags":["a",2],"extra":1}\n```', fields), { ok: true, value: { category: "Billing", count: 3, urgent: true, tags: ["a", "2"] } });
  assert.deepEqual(parseStepOutput('{"category":"Other","urgent":false}', fields), { ok: true, value: { category: "Other", count: null, urgent: false, tags: null } });
  const errors = ['{"urgent":true}', '{"category":"Bug","urgent":true}', '{"category":"Other","urgent":"maybe"}', '{"category":"Other","urgent":true,"count":"many"}', "[1]", "not json"]
    .map((raw) => parseStepOutput(raw, fields))
    .map((r) => (r.ok ? "ok" : r.message));
  assert.deepEqual(errors, [
    "category is missing.",
    'category must be one of Billing, Other; got "Bug".',
    'urgent must be yes or no; got "maybe".',
    'count must be a number; got "many".',
    "The model did not return a JSON object.",
    "The model did not return valid JSON.",
  ]);
  assert.deepEqual(parseStepOutput("  \n", { kind: "text" }), { ok: false, message: "The model returned no text." });
});

test("rule checks", () => {
  const outcome = (check: Parameters<typeof runRuleCheck>[1], subject: string) => runRuleCheck("e", check, subject).outcome;
  assert.equal(outcome({ type: "max_words", value: 3 }, "one two  three"), "passed");
  assert.equal(runRuleCheck("e", { type: "max_words", value: 2 }, "one two three").reason, "3 words; the limit is 2.");
  assert.equal(outcome({ type: "min_words", value: 2 }, "one"), "failed");
  assert.equal(outcome({ type: "not_empty" }, " "), "failed");
  assert.equal(outcome({ type: "contains", text: "Revenue", caseSensitive: false }, "revenue grew"), "passed");
  assert.equal(outcome({ type: "contains", text: "Revenue", caseSensitive: true }, "revenue grew"), "failed");
  assert.equal(outcome({ type: "not_contains", text: "as an ai", caseSensitive: false }, "As an AI, I think"), "failed");
  assert.equal(outcome({ type: "matches", pattern: "^\\d{4}-\\d{2}$" }, "2026-12"), "passed");
  assert.equal(outcome({ type: "number_between", min: 0, max: 10 }, "11"), "failed");
  assert.equal(outcome({ type: "number_between", min: 0, max: null }, ""), "failed");
  assert.equal(outcome({ type: "number_between", min: null, max: null }, "42"), "passed");
});
