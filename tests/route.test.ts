import test from "node:test";
import assert from "node:assert/strict";
import { leavesWorkflow, parseRoute, routeHash, type Route } from "../src/ui/route";

test("routes survive a round trip through the hash", () => {
  const routes: Route[] = [
    { page: "workflows" }, { page: "runs" }, { page: "files" },
    { page: "workflow", id: "w-1", tab: "Overview", runId: null },
    { page: "workflow", id: "w-1", tab: "Build", runId: null },
    { page: "workflow", id: "w-1", tab: "Runs", runId: null },
    { page: "workflow", id: "w 1/ä", tab: "Runs", runId: "run#2" },
    { page: "workflow", id: "w-1", tab: "Performance", runId: null },
    { page: "workflow", id: "w-1", tab: "Runs", runId: "r-2", row: 0 },
    { page: "workflow", id: "w-1", tab: "Runs", runId: "r-2", row: 12 },
  ];
  for (const r of routes) assert.deepEqual(parseRoute(routeHash(r)), r, routeHash(r));
  assert.equal(routeHash({ page: "workflow", id: "w-1", tab: "Build", runId: null }), "#/workflows/w-1/build");
  assert.equal(routeHash({ page: "workflow", id: "w-1", tab: "Runs", runId: "r-2" }), "#/workflows/w-1/runs/r-2");
  assert.equal(routeHash({ page: "workflow", id: "w-1", tab: "Runs", runId: "r-2", row: 3 }), "#/workflows/w-1/runs/r-2/rows/3");
});

test("anything unrecognised opens the workflow list", () => {
  for (const hash of ["", "#", "#/", "#/nope", "#/workflows", "#/workflows/w-1/settings", "#/workflows/w-1/build/r-2", "#/runs/extra", "#/workflows/%E0%A4%A", "#/workflows/w-1/runs/r-2/rows", "#/workflows/w-1/runs/r-2/rows/x", "#/workflows/w-1/runs/r-2/rows/-1", "#/workflows/w-1/runs/r-2/cols/1", "#/workflows/w-1/build/r-2/rows/1"])
    assert.deepEqual(parseRoute(hash), { page: "workflows" }, hash);
});

test("only closing the open workflow counts as leaving it", () => {
  const build: Route = { page: "workflow", id: "w-1", tab: "Build", runId: null };
  assert.equal(leavesWorkflow(build, { ...build, tab: "Runs", runId: "r-1" }), false);
  assert.equal(leavesWorkflow(build, { ...build, id: "w-2" }), true);
  assert.equal(leavesWorkflow(build, { page: "files" }), true);
  assert.equal(leavesWorkflow({ page: "files" }, build), false);
});
