import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "../src/aiglue/api";
import { parseCsv } from "../src/aiglue/csv";
import { exampleHistoryDays, exampleIds } from "../src/aiglue/examples";
import { LocalAiglueApi, sheetKey, workspaceFileSchema, type KeyValueStore } from "../src/aiglue/local-api";
import type { Run } from "../src/aiglue/run";

function memory(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}
const api = (storage = memory()) => new LocalAiglueApi({ storage, mock: { passRate: 1 } });

async function finished(a: LocalAiglueApi, id: string): Promise<Run> {
  for (let i = 0; i < 200; i++) {
    const run = await a.getRun(id);
    if (run.status !== "queued" && run.status !== "running") return run;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("run did not finish");
}
async function rejects(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (e) => e instanceof ApiError && e.body.code === code);
}

test("empty storage gets the examples, their sheets and files, and the example run", async () => {
  const a = api();
  const list = await a.listWorkflows();
  assert.equal(list.length, 4);
  assert.equal(list.find((w) => w.id === exampleIds.feedbackTriage)?.lastRun?.status, "failed");
  assert.ok((await a.listFiles()).some((f) => f.path === "inputs/feedback.csv"));
  assert.equal(a.listSheets().length, 2);
});

test("saves check the revision and the definition", async () => {
  const a = api();
  const w = await a.getWorkflow(exampleIds.partnerQuestions);
  const saved = await a.saveDraft(w.id, { revision: w.revision, name: "Renamed", draft: w.draft });
  assert.equal(saved.revision, w.revision + 1);
  await rejects(a.saveDraft(w.id, { revision: w.revision, draft: w.draft }), "conflict");
  const broken = structuredClone(w.draft);
  broken.steps[0].prompt = "{{nowhere}}";
  await assert.rejects(a.saveDraft(w.id, { revision: saved.revision, draft: broken }), (e) => e instanceof ApiError && e.status === 422 && !!e.body.issues?.some((i) => i.path.join(".") === "steps.0.prompt"));
});

test("try runs use the draft and never write; real runs need a saved version", async () => {
  const a = api();
  await rejects(a.startRun(exampleIds.partnerQuestions, { version: "draft", trigger: "manual" }), "validation");
  const run = await finished(a, (await a.startRun(exampleIds.partnerQuestions, { version: "draft", trigger: "try" })).id);
  assert.equal(run.status, "succeeded");
  assert.equal(run.rows.length, 3);
  const sheet = a.listSheets().find((s) => s.key.includes("Partner questions"))!;
  assert.ok(!sheet.table.columns.includes("Draft answer"));
});

test("a manual run writes answers next to the questions, and the next run skips them", async () => {
  const a = api();
  const w = await a.getWorkflow(exampleIds.partnerQuestions);
  await a.saveVersion(w.id, { revision: w.revision, note: "First" });
  const first = await finished(a, (await a.startRun(w.id, { version: 1, trigger: "manual" })).id);
  assert.equal(first.status, "succeeded");
  assert.equal(first.rows.length, 6);
  const table = a.listSheets().find((s) => s.key === sheetKey({ connection: "team-sheets", spreadsheet: "Partner questions (example)", tab: "Questions" }))!.table;
  assert.ok(table.columns.includes("Draft answer"));
  assert.ok(table.rows.every((r) => r["Draft answer"]?.length > 0));
  const second = await finished(a, (await a.startRun(w.id, { version: 1, trigger: "manual" })).id);
  assert.equal(second.plannedRows, 0);
  assert.equal(second.status, "succeeded");
});

test("only one real run at a time per workflow", async () => {
  const a = new LocalAiglueApi({ storage: memory(), delayScale: 0.01 });
  const w = await a.getWorkflow(exampleIds.ticketLabels);
  await a.saveVersion(w.id, { revision: w.revision });
  const run = await a.startRun(w.id, { version: 1, trigger: "manual" });
  await rejects(a.startRun(w.id, { version: 1, trigger: "manual" }), "run_in_progress");
  await a.startRun(w.id, { version: "draft", trigger: "try" });
  await a.cancelRun(run.id);
  assert.equal((await finished(a, run.id)).status, "cancelled");
});

test("file output is written as CSV with the input columns", async () => {
  const a = api();
  const run = await finished(a, (await a.startRun(exampleIds.feedbackTriage, { version: 1, trigger: "manual" })).id);
  assert.equal(run.status, "succeeded");
  const out = parseCsv(await a.readFile("outputs/feedback-triaged.csv"));
  assert.deepEqual(out.columns, ["id", "comment", "category", "sentiment", "urgent", "summary"]);
  assert.equal(out.rows.length, 8);
});

test("a missing source fails before any row runs", async () => {
  const a = api();
  const w = await a.getWorkflow(exampleIds.ticketLabels);
  const draft = structuredClone(w.draft);
  if (draft.source.kind === "sheet") draft.source.tab = "Nowhere";
  const saved = await a.saveDraft(w.id, { revision: w.revision, draft });
  await rejects(a.startRun(saved.id, { version: "draft", trigger: "try" }), "source_unavailable");
});

test("uploads stay inside storage and do not overwrite by accident", async () => {
  const a = api();
  await rejects(a.uploadFile("../outside.csv", new Blob(["a"])), "validation");
  await a.uploadFile("inputs/new.csv", new Blob(["id,comment\n1,hi\n"]));
  await rejects(a.uploadFile("inputs/new.csv", new Blob(["x"])), "conflict");
  await a.uploadFile("inputs/new.csv", new Blob(["id,comment\n2,yo\n"]), { overwrite: true });
  assert.match(await a.readFile("inputs/new.csv"), /2,yo/);
});

test("a backup restores everything, and is refused if data changed after choosing it", async () => {
  const a = api();
  const backup = workspaceFileSchema.parse(JSON.parse(a.exportWorkspace()));
  const w = await a.getWorkflow(exampleIds.ticketLabels);
  const expected = a.fingerprint();
  await a.deleteWorkflow(w.id, w.revision);
  assert.throws(() => a.replaceWorkspace(backup, expected), (e) => e instanceof ApiError && e.body.code === "conflict");
  a.replaceWorkspace(backup, a.fingerprint());
  assert.equal((await a.listWorkflows()).length, 4);
  assert.equal((await a.listRuns()).length, 1);
});

test("runs left running by a closed page are marked cancelled", async () => {
  const storage = memory();
  const a = new LocalAiglueApi({ storage, delayScale: 1 });
  const w = await a.getWorkflow(exampleIds.ticketLabels);
  const run = await a.startRun(w.id, { version: "draft", trigger: "try" });
  const reopened = new LocalAiglueApi({ storage });
  assert.equal((await reopened.getRun(run.id)).status, "cancelled");
  await a.cancelRun(run.id);
});

test("workflows and runs get UUIDs, so two workflows with the same name never share an address", async () => {
  const a = api();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const source = await a.getWorkflow(exampleIds.partnerQuestions);
  const first = await a.createWorkflow({ name: "Tag tickets", draft: source.draft });
  const second = await a.createWorkflow({ name: "Tag tickets", draft: source.draft });
  assert.match(first.id, uuid);
  assert.notEqual(first.id, second.id);
  const run = await finished(a, (await a.startRun(first.id, { version: "draft", trigger: "try" })).id);
  assert.match(run.id, uuid);
});

test("with example history, the feedback example starts with finished runs on past days", async () => {
  const a = new LocalAiglueApi({ storage: memory(), exampleHistory: true });
  let runs = await a.listRuns({ workflowId: exampleIds.feedbackTriage });
  for (let i = 0; i < 100 && runs.length < 1 + exampleHistoryDays.length; i++) { await new Promise((r) => setTimeout(r, 10)); runs = await a.listRuns({ workflowId: exampleIds.feedbackTriage }); }
  assert.equal(runs.length, 1 + exampleHistoryDays.length);
  for (const day of exampleHistoryDays) {
    const run = runs.find((r) => r.createdAt.startsWith(day));
    assert.ok(run, day);
    assert.equal(run.status, "succeeded");
    assert.ok(Date.parse(run.finishedAt!) - Date.parse(run.startedAt!) >= run.usage.durationMs, "a run takes at least its model time");
  }
  assert.equal((await new LocalAiglueApi({ storage: memory() }).listRuns()).length, 1, "off by default");
});
