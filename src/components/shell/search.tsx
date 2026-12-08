"use client";
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { CornerDownLeft, Hash, History, Search, type LucideIcon } from "lucide-react";
import { search, type Highlight, type SearchDoc } from "@/ui/search";
import "./hub-search.css";

const RECENT_KEY = "aiglue.search.recent.v1";
/** A shortcut shown before typing, and found by its title and keywords. */
export type SearchPage<T> = { id: string; title: string; keywords: string; icon: LucideIcon; target: T };
type Recent<T> = { title: string; crumbs: string[]; kind: string; target: T };

const noSubscribe = () => () => {};
function readRecent<T>(): Recent<T>[] { try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(r) ? r.slice(0, 5) : []; } catch { return []; } }

/** Text with matched words marked. Labels come from user data, so they render as text, never HTML. */
function Marked({ value }: { value: Highlight }) {
  const out: ReactNode[] = []; let at = 0;
  for (const [a, b] of value.ranges) { if (a > at) out.push(value.text.slice(at, a)); out.push(<mark key={a}>{value.text.slice(a, b)}</mark>); at = b; }
  out.push(value.text.slice(at));
  return <>{out}</>;
}

type Row<T> = { key: string; target: T; recent: Recent<T>; render: (active: boolean) => ReactNode; indent?: boolean };

/**
 * Global search: a trigger in the header and a dialog opened with Ctrl/⌘ K or "/". The app supplies
 * the documents (built when the dialog opens), the shortcuts shown before typing, and what a choice does.
 */
export function HubSearch<T>({ docs: buildDocs, pages, filters, icons, placeholder, onSelect }: {
  docs: () => SearchDoc<T>[]; pages: SearchPage<T>[]; filters: { kind: string; label: string }[]; icons: Record<string, LucideIcon>; placeholder: string; onSelect: (target: T) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null), id = useId().replace(/:/g, "");
  const [open, setOpen] = useState(false), [query, setQuery] = useState(""), [kind, setKind] = useState("all"), [active, setActive] = useState(0);
  const [recent, setRecent] = useState<Recent<T>[]>([]), [docs, setDocs] = useState<SearchDoc<T>[]>([]);
  // The server renders "Ctrl"; the client shows ⌘ on Apple devices without a hydration mismatch.
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent), () => false);
  const pageDocs = useMemo<SearchDoc<T>[]>(() => pages.map((p) => ({ id: "page-" + p.id, kind: "page", title: p.title, crumbs: [], keywords: p.keywords, sections: [], target: p.target })), [pages]);

  function show() { setDocs(buildDocs()); setRecent(readRecent<T>()); setQuery(""); setActive(0); setOpen(true); }
  function hide() { setOpen(false); }
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const editing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey) && !e.altKey) { e.preventDefault(); if (dialog.current?.open) hide(); else show(); }
    else if (e.key === "/" && !editing && !e.metaKey && !e.ctrlKey && !document.querySelector("dialog[open]")) { e.preventDefault(); show(); }
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) { d.showModal(); requestAnimationFrame(() => input.current?.focus()); }
    if (!open && d.open) d.close();
  }, [open]);

  function choose(row: Row<T>) {
    const next = [row.recent, ...readRecent<T>().filter(r => JSON.stringify(r.target) !== JSON.stringify(row.target))].slice(0, 5);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* recent searches are a convenience */ }
    hide();
    onSelect(row.target);
  }

  // One flat list of rows, so arrow keys and the active-option announcement work across groups.
  const groups: { label?: string; rows: Row<T>[] }[] = [];
  const q = query.trim();
  const docRows = (doc: SearchDoc<T>, title: Highlight, sections: { label: string; snippet: Highlight; target: T }[]): Row<T>[] => {
    const Icon = doc.kind === "page" ? pages.find((p) => "page-" + p.id === doc.id)?.icon ?? Hash : icons[doc.kind] ?? Hash, recentOf = { title: doc.title, crumbs: doc.crumbs, kind: doc.kind, target: doc.target };
    if (doc.kind === "page") return [{ key: doc.id, target: doc.target, recent: recentOf, render: () => <span className="hs-jump"><Icon size={15} aria-hidden="true" /><span>Jump to <strong><Marked value={title} /></strong></span></span> }];
    return [
      { key: doc.id, target: doc.target, recent: recentOf, render: () => <span className="hs-doc"><Icon size={16} aria-hidden="true" /><span>{doc.crumbs.length ? <small>{doc.crumbs.join(" › ")}</small> : null}<strong><Marked value={title} /></strong></span></span> },
      ...sections.map((s, i): Row<T> => ({ key: `${doc.id}#${i}`, target: s.target, recent: recentOf, indent: true, render: () => <span className="hs-section"><span className="hs-section-label"><Hash size={12} aria-hidden="true" />{s.label}</span><span className="hs-snippet"><Marked value={s.snippet} /></span></span> })),
    ];
  };
  if (q) {
    const hits = search([...pageDocs, ...docs], q, kind, 8, "page");
    const pages = hits.filter(h => h.doc.kind === "page"), rest = hits.filter(h => h.doc.kind !== "page");
    if (pages.length) groups.push({ rows: pages.flatMap(h => docRows(h.doc, h.title, [])) });
    for (const h of rest) groups.push({ rows: docRows(h.doc, h.title, h.sections) });
  } else {
    if (recent.length) groups.push({ label: "Recent", rows: recent.map((r, i): Row<T> => ({ key: "recent" + i, target: r.target, recent: r, render: () => <span className="hs-doc"><History size={16} aria-hidden="true" /><span>{r.crumbs.length ? <small>{r.crumbs.join(" › ")}</small> : null}<strong>{r.title}</strong></span></span> })) });
    groups.push({ label: "Go to", rows: pages.map((p): Row<T> => ({ key: p.id, target: p.target, recent: { title: p.title, crumbs: [], kind: "page", target: p.target }, render: () => <span className="hs-jump"><p.icon size={15} aria-hidden="true" /><span>{p.title}</span><em>{p.keywords}</em></span> })) });
  }
  const rows = groups.flatMap(g => g.rows), current = Math.min(active, Math.max(0, rows.length - 1));
  useEffect(() => { list.current?.querySelector(`#${id}-o${current}`)?.scrollIntoView({ block: "nearest" }); }, [current, id]);

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (rows.length) setActive((current + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length); }
    else if (e.key === "Enter" && rows[current]) { e.preventDefault(); choose(rows[current]); }
  }
  let index = -1;
  return <>
    <button type="button" className="hs-trigger" onClick={show} aria-haspopup="dialog" aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}>
      <Search size={15} aria-hidden="true" /><span className="hs-trigger-label">Search</span><span className="hs-keys" aria-hidden="true"><kbd>{mac ? "⌘" : "Ctrl"}</kbd><kbd>K</kbd></span>
    </button>
    <dialog ref={dialog} className="hs-dialog" aria-label="Search the workspace" onCancel={e => { e.preventDefault(); hide(); }} onClick={e => { if (e.target === e.currentTarget) hide(); }}>
      <div className="hs-panel">
        <div className="hs-input">
          <Search size={18} aria-hidden="true" />
          <input ref={input} value={query} onChange={e => { setQuery(e.target.value); setActive(0); }} onKeyDown={onKeyDown} placeholder={placeholder} aria-label="Search" role="combobox" aria-expanded="true" aria-controls={id + "-list"} aria-activedescendant={rows.length ? `${id}-o${current}` : undefined} autoComplete="off" spellCheck={false} />
          <button type="button" className="hs-esc" onClick={hide} aria-label="Close search"><kbd>Esc</kbd></button>
        </div>
        <div ref={list} className="hs-results" role="listbox" id={id + "-list"} aria-label="Results">
          {q && !rows.length ? <div className="hs-none"><strong>No results for “{q}”</strong><span>{kind !== "all" ? <>Searching {filters.find(f => f.kind === kind)?.label.toLowerCase()} only. <button type="button" onClick={() => setKind("all")}>Search everything</button></> : "Try fewer or different words."}</span></div> : null}
          {groups.map((g, gi) => <div key={gi} className={"hs-group" + (g.rows.some(r => r.indent) ? " has-sections" : "")} role="group" aria-label={g.label}>
            {g.label ? <div className="hs-group-label">{g.label}</div> : null}
            {g.rows.map(row => { index += 1; const i = index; return <div key={row.key} id={`${id}-o${i}`} role="option" aria-selected={i === current} className={"hs-option" + (row.indent ? " is-section" : "") + (i === current ? " is-active" : "")}
              onPointerMove={() => { if (i !== current) setActive(i); }} onClick={() => choose(row)}>{row.render(i === current)}{i === current ? <CornerDownLeft className="hs-enter" size={14} aria-hidden="true" /> : null}</div>; })}
          </div>)}
        </div>
        <footer className="hs-foot">
          <div className="hs-filter" role="group" aria-label="Search in">{[{ kind: "all", label: "All" }, ...filters].map(f => <button key={f.kind} type="button" aria-pressed={kind === f.kind} className={kind === f.kind ? "active" : ""} onClick={() => { setKind(f.kind); setActive(0); input.current?.focus(); }}>{f.label}</button>)}</div>
          <div className="hs-hints" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd>navigate</span><span><kbd>↵</kbd>open</span></div>
        </footer>
      </div>
    </dialog>
  </>;
}
