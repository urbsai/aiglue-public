"use client";
import { useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import { chartColors, unitLabel, type ChartColor } from "./format";
import "./charts.css";

/** Full: with source and data table. Rail: a narrow column, plot only. */
export type ChartVariant = "full" | "rail";

/** Container width in CSS px, kept current through resizes. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(Math.round(el.getBoundingClientRect().width));
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A hoverable, focusable value: where it sits in the plot, and what the tooltip says (value first, then label). */
export type TipMark = { x: number; y: number; title: string; rows: { value: string; label: string; color?: string }[] };
const tipText = (m: TipMark) => `${m.title}: ${m.rows.map(r => r.label ? `${r.label} ${r.value}` : r.value).join(", ")}`;

/**
 * One tab stop per chart. Arrow keys step through the marks, Home/End jump to the ends, Escape closes.
 * Keyboard focus opens the first mark; a mouse click that focuses the chart doesn't.
 */
export function useTipNav(count: number) {
  const [active, setActive] = useState<number | null>(null);
  const props = count ? {
    tabIndex: 0,
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      const k = e.key;
      const step = (a: number | null) => k === "ArrowRight" || k === "ArrowDown" ? Math.min(count - 1, (a ?? -1) + 1) : k === "ArrowLeft" || k === "ArrowUp" ? Math.max(0, (a ?? count) - 1) : k === "Home" ? 0 : k === "End" ? count - 1 : null;
      if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End", "Escape"].includes(k)) return;
      e.preventDefault(); setActive(step);
    },
    onFocus: (e: FocusEvent<HTMLElement>) => { if (e.currentTarget.matches(":focus-visible")) setActive(a => a ?? 0); },
    onBlur: () => setActive(null),
    onPointerLeave: () => setActive(null),
  } : {};
  return { active: active !== null && active < count ? active : null, setActive, props };
}

/** The tooltip: kept inside the plot's width by its measured size, flipped below the mark when there is no room above. The pointer stays on the mark. */
export function ChartTip({ mark, width }: { mark: TipMark; width: number }) {
  const ref = useRef<HTMLDivElement>(null), [tipW, setTipW] = useState(160);
  useLayoutEffect(() => { if (ref.current) setTipW(ref.current.offsetWidth); }, [mark.title, mark.rows]);
  const half = tipW / 2, left = Math.max(half, Math.min(width - half, mark.x)), below = mark.y < 64;
  return <div ref={ref} className={"hc-tip" + (below ? " is-below" : "")} style={{ left, top: mark.y, "--arrow": `${Math.max(12, Math.min(tipW - 12, half + mark.x - left))}px` } as CSSProperties} aria-hidden="true">
    <span className="hc-tip-title">{mark.title}</span>
    {mark.rows.map((r, i) => <span key={i} className="hc-tip-row">{r.color ? <i style={{ background: r.color }} /> : null}<strong>{r.value}</strong>{r.label ? <span>{r.label}</span> : null}</span>)}
  </div>;
}
/** Screen readers hear the same thing the tooltip shows. */
export function TipLive({ mark }: { mark: TipMark | null }) {
  return <span className="hub-sr-only" aria-live="polite">{mark ? tipText(mark) : ""}</span>;
}

/**
 * An SVG drawn at 1:1 with its container, so chart text keeps its CSS size at any width.
 * With `marks`, the plot gets the hover and keyboard layer: `snap="x"` picks the nearest column or period
 * (with `crosshair`, a hairline and a ringed dot follow it); `snap="point"` picks the nearest marker within reach.
 */
export function Plot({ height, label, className = "", marks, snap = "x", crosshair = false, children }: {
  height: number; label: string; className?: string; marks?: (width: number) => TipMark[]; snap?: "x" | "point"; crosshair?: boolean;
  children: (width: number, active: number | null) => ReactNode;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const list = width > 0 && marks ? marks(width) : [];
  const { active, setActive, props } = useTipNav(list.length), mark = active === null ? null : list[active];
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    if (!list.length) return;
    const r = e.currentTarget.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    let best = -1, distance = Infinity;
    list.forEach((m, i) => { const d = snap === "x" ? Math.abs(m.x - px) : Math.hypot(m.x - px, m.y - py); if (d < distance) { distance = d; best = i; } });
    setActive(snap === "x" || distance < 36 ? best : null);
  };
  return <div ref={ref} className={"hc-plot " + className + (mark ? " has-active" : "") + (list.length ? " is-interactive" : "")} style={{ height }}
    {...props} role={list.length ? "group" : undefined} aria-label={list.length ? `${label} Use the arrow keys to step through the values.` : undefined}
    onPointerMove={pick} onPointerDown={pick}>
    {width > 0 ? <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
      {children(width, active)}
      {mark && crosshair ? <><line className="hc-crosshair" x1={mark.x} x2={mark.x} y1={4} y2={height - 22} /><circle className="hc-hover-dot" cx={mark.x} cy={mark.y} r={5.5} /></> : null}
      {mark && snap === "point" ? <circle className="hc-hover-ring" cx={mark.x} cy={mark.y} r={11} /> : null}
    </svg> : null}
    {mark ? <ChartTip mark={mark} width={width} /> : null}
    {list.length ? <TipLive mark={mark} /> : null}
  </div>;
}

/** For HTML charts (rows of bars or dumbbells): the tooltip anchors to the element marked data-tip-anchor in the active row. */
export function useRowTips(ref: RefObject<HTMLDivElement | null>, rows: Omit<TipMark, "x" | "y">[]) {
  const { active, setActive, props } = useTipNav(rows.length);
  const [spot, setSpot] = useState<{ x: number; y: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current, anchor = active === null ? null : box?.querySelector<HTMLElement>(`[data-tip-row="${active}"] [data-tip-anchor]`);
    if (!box || !anchor) { setSpot(null); return; }
    const b = box.getBoundingClientRect(), a = anchor.getBoundingClientRect();
    setSpot({ x: a.left + a.width / 2 - b.left, y: a.top - b.top - 2, width: b.width });
  }, [active, ref]);
  const mark = active !== null && spot ? { ...rows[active], x: spot.x, y: spot.y } : null;
  return { active, props: { ...props, onPointerLeave: () => setActive(null) }, row: (i: number) => ({ "data-tip-row": i, onPointerEnter: () => setActive(i), onPointerDown: () => setActive(i) }),
    layer: <>{mark && spot ? <ChartTip mark={mark} width={spot.width} /> : null}<TipLive mark={mark} /></> };
}

/** Diagonal hatch: the uncertainty band, and the backup cue for decreases where colour alone could fail. */
export function Hatch({ id, color, light = false }: { id: string; color: string; light?: boolean }) {
  return <pattern id={id} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    {light ? null : <rect width="5" height="5" fill={color} fillOpacity=".12" />}
    <line x1="0" y1="0" x2="0" y2="5" stroke={light ? "#fff" : color} strokeWidth="1.6" strokeOpacity={light ? ".5" : ".55"} />
  </pattern>;
}
/** Soft lift under key markers (estimate dots, end points). */
export function MarkerShadow({ id }: { id: string }) {
  return <filter id={id} x="-60%" y="-60%" width="220%" height="220%"><feDropShadow dx="0" dy="1" stdDeviation="1.4" floodColor="#14171f" floodOpacity=".24" /></filter>;
}
/** Bar or column with a rounded data end and a square baseline. `end` is the side the value grows toward. */
export function barPath(x: number, y: number, w: number, h: number, end: "top" | "bottom" | "left" | "right", r = 4) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  if (end === "top") return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  if (end === "bottom") return `M${x},${y}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w - r}Q${x + w},${y + h} ${x + w},${y + h - r}V${y}Z`;
  if (end === "right") return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  return `M${x + w},${y}H${x + r}Q${x},${y} ${x},${y + r}V${y + h - r}Q${x},${y + h} ${x + r},${y + h}H${x + w}Z`;
}
/** Roughly how wide a label renders at 11px, for deciding which axis labels fit. */
export const textWidth = (text: string, px = 11) => text.length * px * 0.58 + 4;
export const truncate = (text: string, room: number, px = 11) => { const max = Math.max(1, Math.floor((room - 4) / (px * 0.58))); return text.length > max ? text.slice(0, Math.max(1, max - 1)) + "…" : text; };

export function accentStyle(color: ChartColor = "default") {
  return { "--result-accent": chartColors[color].hex, "--result-accent-text": chartColors[color].text } as CSSProperties;
}

/** The headline number, value first, with an optional change chip ("▲ +315 (+26%) since Jul"). */
export function Headline({ value, caption, delta }: { value: string; caption?: string; delta?: { text: string; direction: number } }) {
  const Arrow = !delta ? null : delta.direction > 0 ? ArrowUpRight : delta.direction < 0 ? ArrowDownRight : ArrowRight;
  return <div className="hc-headline"><strong>{value}</strong>{caption ? <span>{caption}</span> : null}
    {delta && Arrow ? <span className={"hc-delta " + (delta.direction > 0 ? "is-up" : delta.direction < 0 ? "is-down" : "is-flat")}><Arrow size={13} aria-hidden="true" />{delta.text}</span> : null}</div>;
}

/** One frame for every chart: title and unit, a plain-language summary, the plot, then source and the data behind it. */
export function ChartFigure({ title, unit = "", color, variant = "full", headline, summary, legend, source, table, children }: {
  title: string; unit?: string; color?: ChartColor; variant?: ChartVariant; headline?: ReactNode; summary?: string | null;
  legend?: ReactNode; source?: string; table?: ReactNode; children: ReactNode;
}) {
  return <figure className={"hc-figure is-" + variant} style={accentStyle(color)}>
    <header className="hc-head"><strong className="hc-title" title={title}>{title}</strong>{unit.trim() ? <span className="hc-unit" title={unit}>{unitLabel(unit)}</span> : null}</header>
    {headline}
    {summary ? <p className="hc-summary">{summary}</p> : null}
    {legend}
    {children}
    {variant === "full" ? <>
      {source ? <p className="hc-source">{source}</p> : null}
      {table ? <details className="hc-details"><summary>Data</summary>{table}</details> : null}
    </> : null}
  </figure>;
}

/** The values behind a chart as a real table: the dependable way to read every number. */
export function DataTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return <table className="hc-table"><thead><tr>{head.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i}>{row.map((cell, k) => k === 0 ? <th key={k} scope="row">{cell}</th> : <td key={k}>{cell}</td>)}</tr>)}</tbody></table>;
}
