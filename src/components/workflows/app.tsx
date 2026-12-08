"use client";
import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { FolderOpen, History, PanelLeftClose, PanelLeftOpen, Plus, Settings, Workflow as WorkflowIcon } from "lucide-react";
import type { RunSummary } from "@/aiglue/api";
import type { SearchDoc } from "@/ui/search";
import { leavesWorkflow, parseRoute, routeHash, type Route, type WorkflowTab } from "@/ui/route";
import { readThemePref, subscribeTheme } from "@/ui/theme";
import { AiglueMark } from "../shell/aiglue-mark";
import { Modal } from "../shell/dialogs";
import { HubSearch, type SearchPage } from "../shell/search";
import { NewWorkflowDialog, SettingsDialog } from "./dialogs";
import { FilesPage } from "./files-page";
import { RunsHome, WorkflowsHome } from "./home";
import { Button, api, statusClass, useApiData, useToast } from "./parts";
import { WorkflowPage } from "./workflow-page";
import "../shell/app.css";
import "./workflows.css";

type Area = "Workflows" | "Runs" | "Files";
type Target = { type: "route"; route: Route } | { type: "new" } | { type: "settings" };
const areaOf = (r: Route): Area => r.page === "runs" ? "Runs" : r.page === "files" ? "Files" : "Workflows";
const areaRoute = (a: Area): Route => ({ page: a === "Runs" ? "runs" : a === "Files" ? "files" : "workflows" });
const workflowRoute = (id: string, tab: WorkflowTab = "Overview", runId: string | null = null): Route => ({ page: "workflow", id, tab, runId });

const SIDEBAR_KEY = "aiglue.sidebar.v1";
/** Up to MID_WIDTH the sidebar starts as a rail and opens on request; up to SMALL_WIDTH it is always a rail (app.css). */
const MID_WIDTH = "(max-width: 900px)";
const SMALL_WIDTH = "(max-width: 720px)";
const mediaNow = (query: string) => () => typeof matchMedia === "function" && matchMedia(query).matches;
const subscribeMedia = (query: string) => (change: () => void) => { if (typeof matchMedia !== "function") return () => {}; const q = matchMedia(query); q.addEventListener("change", change); return () => q.removeEventListener("change", change); };
const midWidthNow = mediaNow(MID_WIDTH), subscribeMidWidth = subscribeMedia(MID_WIDTH);
const smallWidthNow = mediaNow(SMALL_WIDTH), subscribeSmallWidth = subscribeMedia(SMALL_WIDTH);
const noSubscribe = () => () => {};

export function AiglueApp() {
  // Everything is in browser storage, so render only on the client.
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);
  return ready ? <App /> : <div className="hub-loading">Opening aiglue…</div>;
}

const tiles = [{ name: "Workflows", icon: WorkflowIcon }, { name: "Runs", icon: History }, { name: "Files", icon: FolderOpen }] as const;

function App() {
  const workflows = useApiData(() => api().listWorkflows(), []);
  const runs = useApiData(() => api().listRuns(), []).data ?? [];
  const list = workflows.data ?? [];
  // Where the user is lives in the URL hash (see src/ui/route.ts), so reloads and links land there.
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [dialog, setDialog] = useState<"new" | "settings" | null>(null);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [toast, notify] = useToast();
  // Set by the open workflow page while it has unsaved edits; it resets when the page closes.
  const dirty = useRef(false);
  const onDirty = useCallback((d: boolean) => { dirty.current = d; }, []);

  function navigate(to: Route, replace = false) {
    const hash = routeHash(to);
    if (hash !== routeHash(route)) { if (replace) history.replaceState(null, "", hash); else history.pushState(null, "", hash); }
    setRoute(to);
  }
  /** Runs `action` now, or after the user agrees to drop unsaved edits. */
  function guard(action: () => void) { if (dirty.current) setLeave(() => action); else action(); }
  function go(target: Target) {
    if (target.type === "settings") setDialog("settings");
    else if (target.type === "new") guard(() => setDialog("new"));
    else if (leavesWorkflow(route, target.route)) guard(() => navigate(target.route));
    else navigate(target.route);
  }
  function openRun(r: RunSummary) { go({ type: "route", route: workflowRoute(r.workflowId, "Runs", r.id) }); }

  // Back, forward, and a hash typed or pasted into the address bar. Unsaved edits are guarded here too:
  // the address goes back to the open workflow until the user agrees to leave it.
  const onHashChange = useEffectEvent(() => {
    const to = parseRoute(window.location.hash), hash = routeHash(to);
    // Always written back, even when already tidy: Next.js ignores fragment changes it did not make, and
    // would otherwise later restore the address it last saw from one of our pushState calls.
    if (window.location.hash) history.replaceState(null, "", hash);
    if (hash === routeHash(route)) return;
    if (dirty.current && leavesWorkflow(route, to)) {
      history.replaceState(null, "", routeHash(route));
      setLeave(() => () => { history.replaceState(null, "", hash); setRoute(to); });
      return;
    }
    setRoute(to);
  });
  useEffect(() => {
    onHashChange(); // tidies an address that is not in the usual form
    const listener = () => onHashChange();
    window.addEventListener("hashchange", listener);
    return () => window.removeEventListener("hashchange", listener);
  }, []);

  const [collapsedPref, setCollapsedPref] = useState(() => { try { return localStorage.getItem(SIDEBAR_KEY) === "collapsed"; } catch { return false; } });
  const midWidth = useSyncExternalStore(subscribeMidWidth, midWidthNow, () => false);
  const smallWidth = useSyncExternalStore(subscribeSmallWidth, smallWidthNow, () => false);
  useSyncExternalStore(subscribeTheme, readThemePref, () => "light" as const);
  const [midOpen, setMidOpen] = useState(false);
  const collapsed = smallWidth || (midWidth ? !midOpen : collapsedPref);
  function toggleSidebar() {
    if (midWidth) { setMidOpen((o) => !o); return; }
    const next = !collapsedPref; setCollapsedPref(next); try { localStorage.setItem(SIDEBAR_KEY, next ? "collapsed" : "open"); } catch { /* preference only */ }
  }

  const selected = route.page === "workflow" ? route.id : null;
  const area = areaOf(route);
  const searchDocs = (): SearchDoc<Target>[] => list.map((w) => ({ id: w.id, kind: "workflow", title: w.name, crumbs: ["Workflows"], keywords: "", sections: w.description ? [{ label: "Description", text: w.description, target: { type: "route", route: workflowRoute(w.id) } }] : [], target: { type: "route", route: workflowRoute(w.id) } }));
  const pages: SearchPage<Target>[] = [
    { id: "workflows", title: "Workflows", keywords: "list all", icon: WorkflowIcon, target: { type: "route", route: { page: "workflows" } } },
    { id: "runs", title: "Runs", keywords: "history traces", icon: History, target: { type: "route", route: { page: "runs" } } },
    { id: "files", title: "Files", keywords: "upload sheets storage", icon: FolderOpen, target: { type: "route", route: { page: "files" } } },
    { id: "new", title: "New workflow", keywords: "create add", icon: Plus, target: { type: "new" } },
    { id: "settings", title: "Settings", keywords: "theme backup restore", icon: Settings, target: { type: "settings" } },
  ];

  const toList = () => go({ type: "route", route: { page: "workflows" } });
  return <div className={"hub" + (collapsed ? " is-collapsed" : "")}>
    <aside className="app-sidebar" aria-label="Sidebar">
      <div className="app-sidebar-top">
        <button type="button" className="app-brand" title={collapsed ? "aiglue" : undefined} onClick={toList}><span className="app-mark"><AiglueMark size={15} /></span><span className="app-brand-name">aiglue</span></button>
        <button type="button" className="hub-icon-button app-collapse" aria-expanded={!collapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button>
      </div>
      <HubSearch docs={searchDocs} pages={pages} filters={[{ kind: "workflow", label: "Workflows" }]} icons={{ workflow: WorkflowIcon }} placeholder="Search workflows and pages" onSelect={go} />
      <nav className="app-tiles" aria-label="Main navigation">
        {tiles.map(({ name, icon: Icon }) => <button key={name} type="button" className={area === name && !selected ? "active" : ""} aria-current={area === name && !selected ? "page" : undefined} title={collapsed ? name : undefined} onClick={() => go({ type: "route", route: areaRoute(name) })}><Icon size={16} /><span>{name}</span></button>)}
        <button type="button" title={collapsed ? "Settings" : undefined} onClick={() => go({ type: "settings" })}><Settings size={16} /><span>Settings</span></button>
      </nav>
      <div className="app-list">
        <div className="app-list-head"><span>Workflows</span><small>{list.length}</small></div>
        <button type="button" className="app-list-new" title={collapsed ? "New workflow" : undefined} onClick={() => go({ type: "new" })}><Plus size={15} /><span>New workflow</span></button>
        <ul aria-label="Workflows">{list.map((w) => <li key={w.id}><button type="button" className={selected === w.id ? "active" : ""} aria-current={selected === w.id ? "page" : undefined} title={w.name} onClick={() => go({ type: "route", route: workflowRoute(w.id) })}>
          <i className={"app-dot " + statusClass(w.lastRun?.status ?? "never")} aria-hidden="true" /><span>{w.name}</span><small className="hub-sr-only">{w.lastRun ? `Last run ${w.lastRun.status}` : "Not run yet"}</small></button></li>)}</ul>
      </div>
    </aside>
    <main className="app-main">
      {workflows.error ? <div className="hub-alert is-danger app-storage-alert" role="alert"><div><strong>Keep your work safe</strong><p>{workflows.error}</p></div><div className="hub-actions"><Button secondary onClick={() => setDialog("settings")}>Recovery options</Button></div></div> : null}
      {route.page === "workflow" ? <WorkflowPage key={route.id} id={route.id} tab={route.tab} runId={route.runId} row={route.row ?? null}
        show={(tab, runId = null, row = null, replace = false) => navigate({ ...workflowRoute(route.id, tab, tab === "Runs" ? runId : null), ...(tab === "Runs" && runId && row !== null ? { row } : {}) }, replace)} onDirty={onDirty} notify={notify}
        toList={toList} openWorkflow={(id) => go({ type: "route", route: workflowRoute(id, "Build") })} onDeleted={() => navigate({ page: "workflows" }, true)} />
        : route.page === "runs" ? <RunsHome workflows={list} runs={runs} openRun={openRun} />
        : route.page === "files" ? <FilesPage notify={notify} />
        : <WorkflowsHome workflows={list} open={(id) => go({ type: "route", route: workflowRoute(id) })} create={() => go({ type: "new" })} />}
      <div className={"hub-toast" + (toast ? " is-visible" : "")} role="status" aria-live="polite">{toast}</div>
    </main>
    {dialog === "new" ? <NewWorkflowDialog close={() => setDialog(null)} created={(id) => { setDialog(null); navigate(workflowRoute(id, "Build")); notify("Workflow created. Adjust it, then try it on a few rows."); }} /> : null}
    {dialog === "settings" ? <SettingsDialog close={() => setDialog(null)} notify={notify} guard={guard} /> : null}
    {leave ? <Modal className="hub-confirm-dialog" title="Discard unsaved changes?" close={() => setLeave(null)}><p>Your changes to this workflow have not been saved.</p><div className="hub-actions">
      <Button secondary onClick={() => setLeave(null)}>Keep editing</Button>
      <Button onClick={() => { const action = leave; setLeave(null); action(); }}>Discard changes</Button>
    </div></Modal> : null}
  </div>;
}
