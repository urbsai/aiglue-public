/**
 * Where the user is, kept in the URL hash: `#/runs`, `#/files`, `#/workflows/<id>/build`,
 * `#/workflows/<id>/runs/<run id>`, `#/workflows/<id>/runs/<run id>/rows/<row index>`. A hash works under any path prefix Dash Enterprise serves the
 * app from and needs no server routes, so reloads and shared links land in the same place.
 */
export type WorkflowTab = "Overview" | "Build" | "Runs" | "Performance";
export const WORKFLOW_TABS: WorkflowTab[] = ["Overview", "Build", "Runs", "Performance"];

export type Route =
  | { page: "workflows" }
  | { page: "runs" }
  | { page: "files" }
  /** `row` is a row's position in the run (its `index`), for a run opened at one row's trace. */
  | { page: "workflow"; id: string; tab: WorkflowTab; runId: string | null; row?: number | null };

const tabSlug = (t: WorkflowTab) => t.toLowerCase();
const slugTab = new Map(WORKFLOW_TABS.map((t) => [tabSlug(t), t]));

/** Reads a hash such as `#/workflows/w-1/runs/r-2`. Anything it does not recognise is the workflow list. */
export function parseRoute(hash: string): Route {
  let parts: string[];
  try { parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent); }
  catch { return { page: "workflows" }; }
  const [first, id, tab, runId, rows, rowText] = parts;
  if (first === "runs" && parts.length === 1) return { page: "runs" };
  if (first === "files" && parts.length === 1) return { page: "files" };
  if (first === "workflows" && id) {
    const t = tab === undefined ? "Overview" : slugTab.get(tab);
    if (t && (runId === undefined || t === "Runs") && parts.length <= 4) return { page: "workflow", id, tab: t, runId: runId ?? null };
    if (t === "Runs" && runId && rows === "rows" && /^\d{1,4}$/.test(rowText ?? "") && parts.length === 6) return { page: "workflow", id, tab: t, runId, row: Number(rowText) };
  }
  return { page: "workflows" };
}

/** The hash for a route; the inverse of `parseRoute`. */
export function routeHash(route: Route): string {
  if (route.page !== "workflow") return route.page === "workflows" ? "#/" : `#/${route.page}`;
  const base = `#/workflows/${encodeURIComponent(route.id)}`;
  if (route.tab === "Overview") return base;
  const run = route.tab === "Runs" && route.runId ? `/${encodeURIComponent(route.runId)}${route.row != null ? `/rows/${route.row}` : ""}` : "";
  return `${base}/${tabSlug(route.tab)}${run}`;
}

/** True when going from one route to the other closes the open workflow, which drops unsaved edits. */
export function leavesWorkflow(from: Route, to: Route): boolean {
  return from.page === "workflow" && !(to.page === "workflow" && to.id === from.id);
}
