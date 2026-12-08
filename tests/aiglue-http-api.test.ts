import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, type AiglueApi } from "../src/aiglue/api";
import { backendSetting } from "../src/aiglue/backend";
import { exampleIds } from "../src/aiglue/examples";
import { HttpAiglueApi } from "../src/aiglue/http-api";
import { LocalAiglueApi } from "../src/aiglue/local-api";
import { runSchema, type Run } from "../src/aiglue/run";
import { workflowSchema } from "../src/aiglue/workflow";
import { memory, startDummyServer, type DummyServer } from "./dummy-server";

async function rejects(promise: Promise<unknown>, code: string, status?: number) {
  await assert.rejects(promise, (e) => e instanceof ApiError && e.body.code === code && (status === undefined || e.status === status));
}
async function finished(a: AiglueApi, id: string): Promise<Run> {
  for (let i = 0; i < 1000; i++) {
    const run = await a.getRun(id);
    if (run.status !== "queued" && run.status !== "running") return run;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("run did not finish");
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The contract, run against both implementations: the local mock directly, and the HTTP client
 * talking to a dummy server. Whatever the screens can rely on locally holds over HTTP too.
 */
const implementations: [string, () => Promise<{ api: AiglueApi; close(): Promise<void> }>][] = [
  ["local", async () => ({ api: new LocalAiglueApi({ storage: memory(), mock: { passRate: 1 }, delayScale: 0.02 }), close: async () => {} })],
  ["http", async () => { const s = await startDummyServer(new LocalAiglueApi({ storage: memory(), mock: { passRate: 1 }, delayScale: 0.02 })); return { api: new HttpAiglueApi({ baseUrl: s.baseUrl }), close: s.close }; }],
];

for (const [name, make] of implementations) {
  describe(`contract (${name})`, () => {
    let api: AiglueApi, close: () => Promise<void>;
    before(async () => ({ api, close } = await make()));
    after(() => close());

    test("workflows: create, read, list", async () => {
      const source = await api.getWorkflow(exampleIds.partnerQuestions);
      const created = await api.createWorkflow({ name: "Tag tickets", draft: source.draft });
      assert.match(created.id, /^[0-9a-f-]{36}$/);
      assert.equal(created.revision, 0);
      assert.deepEqual(await api.getWorkflow(created.id), created);
      const list = await api.listWorkflows();
      assert.equal(list[0].id, created.id, "most recently updated first");
      assert.equal(list[0].latestVersion, null);
    });

    test("writes check the revision and the definition", async () => {
      const w = await api.getWorkflow(exampleIds.partnerQuestions);
      const saved = await api.saveDraft(w.id, { revision: w.revision, name: "Renamed", draft: w.draft });
      assert.equal(saved.revision, w.revision + 1);
      await assert.rejects(api.saveDraft(w.id, { revision: w.revision, draft: w.draft }), (e) => e instanceof ApiError && e.status === 409 && e.body.code === "conflict" && e.body.currentRevision === saved.revision);
      const broken = { ...saved.draft, steps: [{ ...saved.draft.steps[0], prompt: "" }] };
      await assert.rejects(api.saveDraft(w.id, { revision: saved.revision, draft: broken }), (e) => e instanceof ApiError && e.status === 422 && !!e.body.issues?.some((i) => i.path.join(".") === "steps.0.prompt"));
      const versioned = await api.saveVersion(w.id, { revision: saved.revision, note: "First" });
      assert.equal(versioned.versions.at(-1)?.note, "First");
      await rejects(api.getWorkflow("00000000-0000-4000-8000-000000000000"), "not_found", 404);
    });

    test("runs: a try run finishes, is listed and passes the run format", async () => {
      const queued = await api.startRun(exampleIds.partnerQuestions, { version: "draft", trigger: "try", rowLimit: 2 });
      assert.equal(queued.status, "queued");
      const run = await finished(api, queued.id);
      assert.equal(run.status, "succeeded");
      assert.equal(run.rows.length, 2);
      runSchema.parse(run);
      const listed = await api.listRuns({ workflowId: exampleIds.partnerQuestions, limit: 5 });
      assert.equal(listed[0].id, run.id);
      assert.equal(listed[0].rowsDone, 2);
      assert.equal((await api.cancelRun(run.id)).status, "succeeded", "cancelling a finished run leaves it");
      await rejects(api.startRun(exampleIds.ticketLabels, { version: "draft", trigger: "manual" }), "validation", 422);
    });

    test("runs: one real run at a time per workflow", async () => {
      const w = await api.getWorkflow(exampleIds.ticketLabels);
      const version = w.versions.at(-1)?.number ?? (await api.saveVersion(w.id, { revision: w.revision })).versions.at(-1)!.number;
      const first = await api.startRun(w.id, { version, trigger: "manual" });
      await rejects(api.startRun(w.id, { version, trigger: "manual" }), "run_in_progress", 409);
      const cancelled = await api.cancelRun(first.id);
      assert.ok(["cancelled", "succeeded"].includes((await finished(api, cancelled.id)).status));
    });

    test("files, sources, connections and models", async () => {
      await api.uploadFile("inputs/new file.csv", new Blob(["id,comment\n1,hi\n"], { type: "text/csv" }));
      await rejects(api.uploadFile("inputs/new file.csv", new Blob(["x"])), "conflict", 409);
      const replaced = await api.uploadFile("inputs/new file.csv", new Blob(["id,comment\n2,yo\n"]), { overwrite: true });
      assert.equal(replaced.path, "inputs/new file.csv");
      assert.equal(await api.readFile("inputs/new file.csv"), "id,comment\n2,yo\n");
      assert.ok((await api.listFiles("inputs/")).some((f) => f.path === "inputs/new file.csv"));
      await rejects(api.uploadFile("../outside.csv", new Blob(["a"])), "validation", 422);
      await rejects(api.readFile("inputs/missing.csv"), "not_found", 404);
      const preview = await api.previewSource({ kind: "file", path: "inputs/new file.csv", format: "csv", columns: ["id", "comment"] }, { limit: 1 });
      assert.deepEqual(preview.columns, ["id", "comment"]);
      assert.equal(preview.totalRows, 1);
      assert.ok((await api.listConnections()).length > 0);
      assert.ok((await api.listModels()).every((m) => typeof m.id === "string"));
      const tools = await api.listTools();
      assert.ok(tools.some((t) => t.tools.some((x) => x.effect === "write")), "tools say whether they change data");
      const db = await api.previewSource({ kind: "database", connection: "warehouse", query: "SELECT case_id FROM cases LIMIT 3", columns: ["case_id"] });
      assert.equal(db.rows.length, 3);
    });

    test("delete checks the revision and keeps the runs", async () => {
      const w = await api.getWorkflow(exampleIds.partnerQuestions);
      await rejects(api.deleteWorkflow(w.id, w.revision - 1), "conflict", 409);
      await api.deleteWorkflow(w.id, w.revision);
      await rejects(api.getWorkflow(w.id), "not_found", 404);
      assert.ok((await api.listRuns({ workflowId: w.id })).length > 0);
    });
  });
}

describe("HTTP client", () => {
  let server: DummyServer, api: HttpAiglueApi;
  before(async () => { server = await startDummyServer(); api = new HttpAiglueApi({ baseUrl: server.baseUrl + "/", pollMs: 10 }); });
  after(() => server.close());
  const last = () => server.requests.at(-1)!;

  test("sends the contract's methods, paths and bodies under the app's prefix", async () => {
    const w = await api.getWorkflow(exampleIds.feedbackTriage);
    assert.deepEqual(last(), { method: "GET", path: `/workflows/${w.id}`, query: {}, body: undefined });
    await api.saveDraft(w.id, { revision: w.revision, draft: w.draft });
    assert.equal(last().method, "PUT");
    assert.equal(last().path, `/workflows/${w.id}/draft`);
    assert.equal((last().body as { revision: number }).revision, w.revision);
    await api.listRuns({ workflowId: w.id, limit: 3 });
    assert.deepEqual([last().path, last().query], ["/runs", { workflowId: w.id, limit: "3" }]);
    await api.listFiles();
    assert.deepEqual(last().query, {}, "an empty prefix is left out");
    await api.uploadFile("inputs/a b.txt", new Blob(["hello"], { type: "text/plain" }), { overwrite: true });
    assert.deepEqual([last().method, last().path, last().query, last().body], ["PUT", "/files/inputs/a%20b.txt", { overwrite: "true" }, "hello"]);
    const count = server.requests.length;
    await rejects(api.readFile("../etc/passwd"), "validation");
    assert.equal(server.requests.length, count, "a path outside storage is never sent");
    await api.deleteWorkflow(exampleIds.ticketLabels, (await api.getWorkflow(exampleIds.ticketLabels)).revision);
    assert.equal(last().method, "DELETE");
    assert.match(Object.keys(last().query).join(), /revision/);
  });

  test("turns error responses into ApiError, contract shape or not", async () => {
    server.override = () => ({ status: 403, type: "application/json", body: JSON.stringify({ code: "forbidden", message: "You can only view this workflow." }) });
    await assert.rejects(api.listWorkflows(), (e) => e instanceof ApiError && e.status === 403 && e.body.message === "You can only view this workflow.");
    server.override = () => ({ status: 502, type: "text/html", body: "<html>Bad gateway</html>" });
    await rejects(api.listWorkflows(), "source_unavailable", 502);
    server.override = () => ({ status: 500, type: "application/json", body: JSON.stringify({ error: "boom" }) });
    await rejects(api.listWorkflows(), "internal", 500);
    server.override = () => ({ status: 200, type: "text/html", body: "<html>Sign in</html>" });
    await rejects(api.listWorkflows(), "unauthenticated");
    server.override = () => ({ status: 200, type: "application/json", body: JSON.stringify({ id: "x" }) });
    await rejects(api.getWorkflow("x"), "internal", 502);
    server.override = null;
    const unreachable = new HttpAiglueApi({ baseUrl: "http://127.0.0.1:1/api" });
    await assert.rejects(unreachable.listModels(), (e) => e instanceof ApiError && e.status === 0);
  });

  test("tells listeners about writes, and polls while a run is active", async () => {
    let calls = 0;
    const stop = api.subscribe(() => { calls++; });
    const w = await api.getWorkflow(exampleIds.feedbackTriage);
    workflowSchema.parse(w);
    await api.saveDraft(w.id, { revision: w.revision, draft: w.draft });
    assert.equal(calls, 1, "a write tells the listeners");
    const run = await api.startRun(w.id, { version: "draft", trigger: "try" });
    await finished(server.backend, run.id);
    await wait(60);
    assert.ok(calls > 2, "polled while the run was active");
    const settled = calls;
    await wait(60);
    assert.equal(calls, settled, "polling stops once no run is active");
    stop();
  });
});

test("the backend setting picks the local mock or an API address", () => {
  assert.deepEqual(backendSetting(undefined), { kind: "local" });
  assert.deepEqual(backendSetting(" local "), { kind: "local" });
  assert.deepEqual(backendSetting("/apps/aiglue/api/"), { kind: "http", baseUrl: "/apps/aiglue/api" });
  assert.deepEqual(backendSetting("https://dash.example.com/aiglue/api"), { kind: "http", baseUrl: "https://dash.example.com/aiglue/api" });
  assert.throws(() => backendSetting("aiglue/api"), /NEXT_PUBLIC_AIGLUE_API_URL/);
});
