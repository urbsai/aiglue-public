"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ApiError, type AiglueApi, type RunSummary } from "@/aiglue/api";
import { appApi } from "@/aiglue/backend";
import type { Run } from "@/aiglue/run";
import { ChevronRight, X } from "lucide-react";

/** Small building blocks shared by the workflow screens, on the shell's existing classes. */

export function api(): AiglueApi { return appApi(); }

export function Button({ children, onClick, secondary, ghost, danger, disabled, title, type = "button" }: { children: ReactNode; onClick?: () => void; secondary?: boolean; ghost?: boolean; danger?: boolean; disabled?: boolean; title?: string; type?: "button" | "submit" }) {
  const look = secondary ? " secondary" : ghost ? " ghost" : danger ? " danger" : "";
  return <button type={type} disabled={disabled} title={title} className={"hub-button" + look} onClick={onClick}>{children}</button>;
}

export function Field({ label, hint, error, children, wide }: { label: string; hint?: ReactNode; error?: string; children: ReactNode; wide?: boolean }) {
  return <label className={"hub-field" + (wide ? " ag-wide" : "") + (error ? " ag-has-error" : "")}><span>{label}</span>{children}{error ? <small className="ag-error" role="alert">{error}</small> : hint ? <small className="hub-help">{hint}</small> : null}</label>;
}

/**
 * The bar at the top of every page: where you are, the page's own tabs, and its actions.
 * The page title lives here; pages do not repeat it as a heading.
 */
export function PageHeader({ crumbs = [], title, count, tabs, actions }: { crumbs?: { label: string; onClick: () => void }[]; title: string; count?: number; tabs?: ReactNode; actions?: ReactNode }) {
  return <header className="app-header">
    <nav className="app-crumbs" aria-label="Breadcrumb">
      {crumbs.map((c) => <span key={c.label} style={{ display: "contents" }}><button type="button" onClick={c.onClick}>{c.label}</button><ChevronRight size={13} aria-hidden="true" /></span>)}
      <h1>{title}</h1>{count !== undefined ? <span className="app-count">{count}</span> : null}
    </nav>
    {tabs}
    {actions ? <div className="app-header-actions">{actions}</div> : null}
  </header>;
}

/** Tabs in the page header: the workflow's sections, or a list's filters. */
export function HeaderTabs<T extends string>({ label, items, value, change }: { label: string; items: { value: T; label: string; count?: number; alert?: number }[]; value: T; change: (v: T) => void }) {
  return <div className="app-tabs" role="tablist" aria-label={label}>{items.map((t) => <button key={t.value} type="button" role="tab" aria-selected={value === t.value} className={value === t.value ? "active" : ""} onClick={() => change(t.value)}>
    {t.label}{t.alert ? <span className="app-tab-alert" aria-label={`${t.alert} problems`}>{t.alert}</span> : t.count ? <span className="app-tab-count">{t.count}</span> : null}
  </button>)}</div>;
}

/** The scrolling area under the header. `flush` lets a list run edge to edge. */
export function PageBody({ children, narrow, flush }: { children: ReactNode; narrow?: boolean; flush?: boolean }) {
  const [side, setSide] = useState<HTMLElement | null>(null);
  return <div className="app-body">
    <div className="app-page"><div className={"app-page-inner" + (narrow ? " is-narrow" : "") + (flush ? " is-flush" : "")}><SideSlot.Provider value={side}>{children}</SideSlot.Provider></div></div>
    <aside ref={setSide} className="app-side" aria-label="Details" />
  </div>;
}

const SideSlot = createContext<HTMLElement | null>(null);

/** A panel in the page's right-hand column, beside the content; Escape and the close button call `close`. */
export function SidePanel({ title, actions, close, children }: { title: ReactNode; actions?: ReactNode; close: () => void; children: ReactNode }) {
  const slot = useContext(SideSlot);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!slot) return null;
  return createPortal(<>
    <header className="app-side-head"><h2>{title}</h2><div className="app-side-actions">{actions}<button type="button" className="hub-icon-button is-small" aria-label="Close details" title="Close (Esc)" onClick={close}><X size={15} /></button></div></header>
    <div className="app-side-body">{children}</div>
  </>, slot);
}

/** A titled part of a page. Flat: a small heading over its content, never a box. */
export function Panel({ title, count, actions, children, id }: { title: string; count?: number; actions?: ReactNode; children: ReactNode; id?: string }) {
  return <section className="app-section" id={id}><header><h2>{title}</h2>{count !== undefined ? <span className="app-count">{count}</span> : null}{actions ? <div className="hub-actions">{actions}</div> : null}</header>{children}</section>;
}

export function Empty({ icon, title, children, actions }: { icon: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className="hub-empty" role="status"><span className="hub-empty-icon" aria-hidden="true">{icon}</span><strong>{title}</strong>{children ? <p>{children}</p> : null}{actions ? <div className="hub-actions">{actions}</div> : null}</div>;
}

// Run status ---------------------------------------------------------------------------------

const statusLook: Record<Run["status"] | "never", { label: string; cls: string }> = {
  queued: { label: "Queued", cls: "planning" },
  running: { label: "Running", cls: "running" },
  succeeded: { label: "Succeeded", cls: "completed" },
  failed: { label: "Failed", cls: "stopped" },
  cancelled: { label: "Cancelled", cls: "paused" },
  never: { label: "Not run yet", cls: "idea" },
};
export const statusLabel = (s: Run["status"] | "never") => statusLook[s].label;
export const statusClass = (s: Run["status"] | "never") => statusLook[s].cls;

export function RunBadge({ status }: { status: Run["status"] | "never" }) {
  return <span className={`hub-badge ${statusClass(status)}`}><i />{statusLabel(status)}</span>;
}

/** Share of scored evals that passed, 0–100, or null when nothing was scored. */
export function passRate(evals: RunSummary["evals"]): number | null {
  let passed = 0, scored = 0;
  for (const t of Object.values(evals)) { passed += t.passed; scored += t.passed + t.failed; }
  return scored ? Math.round(passed / scored * 100) : null;
}

/** A pass rate's colour class: green from 90%, red under 60%, amber between. */
export const rateTone = (rate: number | null) => rate === null ? "" : rate >= 90 ? " is-good" : rate < 60 ? " is-bad" : " is-mid";

export const isActive = (r: { status: Run["status"] }) => r.status === "queued" || r.status === "running";

// Dates and numbers ----------------------------------------------------------------------------

export function when(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso), today = new Date();
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return `Today ${time}`;
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`;
}
export const tokens = (n: number) => n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString("en");
export const seconds = (ms: number) => ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

// Errors ---------------------------------------------------------------------------------------

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.body.message;
  return e instanceof Error ? e.message : "Something went wrong.";
}

// Data from the API ----------------------------------------------------------------------------

/**
 * Loads data and reloads it whenever the API says something changed (a save here or in another
 * tab, a run making progress). Keeps the last good value while reloading.
 */
export function useApiData<T>(load: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string; reload: () => void } {
  const [state, setState] = useState<{ data: T | undefined; error: string }>({ data: undefined, error: "" });
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });
  const reload = useCallback(() => {
    loadRef.current().then((data) => setState({ data, error: "" }), (e) => setState((s) => ({ data: s.data, error: errorMessage(e) })));
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { reload(); return api().subscribe(reload); }, [reload, ...deps]);
  return { ...state, reload };
}

/** A message that fades after a few seconds. */
export function useToast(): [string, (message: string) => void] {
  const [message, setMessage] = useState("");
  useEffect(() => { if (!message) return; const t = setTimeout(() => setMessage(""), 5000); return () => clearTimeout(t); }, [message]);
  return [message, setMessage];
}
