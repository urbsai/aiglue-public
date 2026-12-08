import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/aiglue/api";
import { runWorkflow, type Executor, type InputRow } from "../src/aiglue/engine";
import { exampleIds, exampleWorkflows } from "../src/aiglue/examples";
import { LocalAiglueApi } from "../src/aiglue/local-api";
import { QueryError, runMockQuery } from "../src/aiglue/mock-database";
import { createMockExecutor } from "../src/aiglue/mock-executor";
import { createMockTools } from "../src/aiglue/mock-tools";
import { runSchema, type Run } from "../src/aiglue/run";
import { sampleDatabases } from "../src/aiglue/sample-data";
import { ToolError, type ToolRunner } from "../src/aiglue/tools";
import { definitionSchema, isReadOnlyQuery, type Definition } from "../src/aiglue/workflow";
import { memory } from "./dummy-server";

const research = exampleWorkflows.find((w) => w.id === exampleIds.escalatedCases)!;
const tables = sampleDatabases.warehouse;
const rows: InputRow[] = runMockQuery(research.draft.source.kind === "database" ? research.draft.source.query : "", tables).rows.map((values, i) => ({ values, sourceRow: i + 1 }));

let clock = 0;
const now = () => new Date(Date.UTC(2026, 11, 8, 9, 0, clock++)).toISOString();
const go = (definition: Definition, options: { executor?: Executor; tools?: ToolRunner | null; trigger?: Run["trigger"] } = {}) => runWorkflow({
  id: "run-tools", workflowId: research.id, workflowVersion: options.trigger === "try" || !options.trigger ? "draft" : 1, definition,
  trigger: options.trigger ?? "try", rows: rows.slice(0, 2), executor: options.executor ?? createMockExecutor({ passRate: 1 }),
  tools: options.tools === null ? undefined : options.tools ?? createMockTools(), now,
});
const withTools = (tools: string[], maxToolCalls = 5): Definition => definitionSchema.parse({ ...research.draft, steps: [{ ...research.draft.steps[0], tools, maxToolCalls }] });

test("queries: the stand-in reads simple SELECTs and explains what it cannot", () => {
  const t = runMockQuery("SELECT case_id, customer FROM cases WHERE status = 'Escalated' AND opened >= '2026-12-03' ORDER BY case_id DESC LIMIT 2", tables);
  assert.deepEqual(t.columns, ["case_id", "customer"]);
  assert.deepEqual(t.rows.map((r) => r.case_id), ["CS-48260", "CS-48241"]);
  assert.equal(runMockQuery("select * from CASES -- all of them\n;", tables).rows.length, 8);
  assert.equal(runMockQuery("SELECT product_area FROM contacts_monthly WHERE escalated > 100", tables).rows.length, 2, "numbers compare as numbers");
  assert.throws(() => runMockQuery("SELECT * FROM tickets", tables), (e) => e instanceof QueryError && /no table "tickets"/.test(e.message));
  assert.throws(() => runMockQuery("SELECT nope FROM cases", tables), /no column "nope"/);
  assert.throws(() => runMockQuery("SELECT c.x FROM cases c JOIN contacts_monthly m", tables), QueryError);
});

test("formats: database sources only read, and tools are listed once", () => {
  assert.ok(isReadOnlyQuery("  -- comment\nWITH x AS (SELECT 1) SELECT * FROM x;"));
  for (const q of ["DELETE FROM cases", "SELECT 1; DROP TABLE cases", "selection", "UPDATE cases SET status = 'Resolved'"]) assert.equal(isReadOnlyQuery(q), false, q);
  const bad = definitionSchema.safeParse({ ...research.draft, source: { ...research.draft.source, query: "DELETE FROM cases" } });
  assert.ok(!bad.success && bad.error.issues.some((i) => i.path.join(".") === "source.query"));
  const twice = definitionSchema.safeParse({ ...research.draft, steps: [{ ...research.draft.steps[0], tools: ["help/search", "help/search"] }] });
  assert.ok(!twice.success && twice.error.issues.some((i) => i.path.join(".") === "steps.0.tools.1"));
  assert.ok(!definitionSchema.safeParse({ ...research.draft, steps: [{ ...research.draft.steps[0], tools: ["search"] }] }).success, "tools are named server/tool");
});

test("tools: the model calls them, sees the results and answers from them", async () => {
  const run = await go(research.draft);
  assert.equal(runSchema.parse(run).status, "succeeded");
  const trace = run.rows[0].steps[0];
  assert.deepEqual(trace.toolCalls.map((c) => c.tool), ["cases/customer_history", "help/search"], "the row fills in the history first, then the search");
  assert.equal(trace.toolCalls[0].input.customer, rows[0].values.customer);
  assert.match(trace.toolCalls[0].output ?? "", /Customer since/);
  assert.match(trace.toolCalls[1].output ?? "", /Bank feed/, "the search uses what the history said");
  assert.ok(trace.inputTokens > 0 && trace.durationMs > 0, "every model turn counts");
  assert.equal(typeof (trace.value as Record<string, unknown>).likely_cause, "string");
});

test("tools: write tools are skipped on try-outs and run on real runs", async () => {
  const d = withTools(["cases/customer_history", "cases/add_note"]);
  const tryRun = await go(d);
  const note = tryRun.rows[0].steps[0].toolCalls.find((c) => c.tool === "cases/add_note")!;
  assert.equal(note.skipped, true);
  assert.equal(note.output, null);
  const real = await go(d, { trigger: "manual" });
  assert.match(real.rows[0].steps[0].toolCalls.find((c) => c.tool === "cases/add_note")!.output ?? "", /Note added/);
});

test("tools: a failing tool is recorded and the run carries on", async () => {
  const failing: ToolRunner = { servers: createMockTools().servers, call: async () => { throw new ToolError("Service unavailable (simulated)."); } };
  const run = await go(research.draft, { tools: failing });
  assert.equal(run.status, "succeeded");
  assert.ok(run.rows[0].steps[0].toolCalls.every((c) => c.error === "Service unavailable (simulated)." && c.output === null));
});

test("tools: too many calls, or a tool the server lacks, stop the run", async () => {
  const greedy = await go(withTools(["cases/customer_history", "help/search"], 1));
  assert.equal(greedy.status, "failed");
  assert.equal(greedy.error?.kind, "model");
  assert.match(greedy.error?.message ?? "", /more than 1 tool call/);
  const none = await go(research.draft, { tools: null });
  assert.equal(none.error?.kind, "connection");
  assert.ok(none.error?.message.includes('"cases/customer_history", "help/search" are not available'));
  runSchema.parse(none);
});

test("tools: calls the step does not allow are refused and told to the model", async () => {
  const sneaky: Executor = {
    name: "mock",
    async runStep(request) {
      if (!request.toolResults.length) return { rawOutput: null, toolCalls: [{ tool: "cases/add_note", input: { case_id: "CS-48211", note: "y" } }], inputTokens: 1, outputTokens: 1, durationMs: 1 };
      return { rawOutput: JSON.stringify({ likely_cause: request.toolResults[0].result, next_step: "-", article: null }), inputTokens: 1, outputTokens: 1, durationMs: 1 };
    },
    judge: async () => ({ met: true, reason: "", inputTokens: 0, outputTokens: 0 }),
  };
  const run = await go(research.draft, { executor: sneaky });
  assert.equal(run.rows[0].steps[0].toolCalls[0].error, 'This step may not use "cases/add_note".');
  assert.match(String((run.rows[0].steps[0].value as Record<string, unknown>).likely_cause), /^Error: This step may not use/);
});

test("local backend: database sources preview and run, and unknown tools are refused", async () => {
  const api = new LocalAiglueApi({ storage: memory(), mock: { passRate: 1 } });
  assert.ok((await api.listConnections()).some((c) => c.kind === "database"));
  assert.deepEqual((await api.listTools()).map((s) => s.name), ["cases", "help", "warehouse"]);
  const w = await api.getWorkflow(exampleIds.escalatedCases);
  const preview = await api.previewSource(w.draft.source, { limit: 2 });
  assert.equal(preview.totalRows, 4);
  assert.equal(preview.rows[0].values.customer, "Maple Street Bakery", "ordered by when the case was opened");
  await assert.rejects(api.previewSource({ kind: "database", connection: "warehouse", query: "SELECT * FROM nowhere", columns: ["x"] }), (e) => e instanceof ApiError && e.body.code === "source_unavailable");

  const queued = await api.startRun(w.id, { version: "draft", trigger: "try", rowLimit: 2 });
  let run = queued;
  for (let i = 0; i < 400 && (run.status === "queued" || run.status === "running"); i++) { await new Promise((r) => setTimeout(r, 5)); run = await api.getRun(queued.id); }
  assert.equal(run.status, "succeeded");
  assert.equal(run.rows[0].steps[0].toolCalls.length, 2);

  const broken = { ...w.draft, steps: [{ ...w.draft.steps[0], tools: ["cases/customer_history", "billing/refund"] }] };
  const saved = await api.saveDraft(w.id, { revision: w.revision, draft: broken });
  await assert.rejects(api.startRun(w.id, { version: "draft", trigger: "try" }), (e) => e instanceof ApiError && e.body.code === "validation" && e.message.includes('"billing/refund" is not available'));
  assert.equal(saved.draft.steps[0].maxToolCalls, 5);
});
