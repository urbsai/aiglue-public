"use client";
import { useId, useRef, type CSSProperties } from "react";
import { deltaUnit, formatNumber, niceTicks, tickFormatter, unitLabel, valueText, chartColors, type ChartColor } from "./format";
import { ChartFigure, DataTable, Headline, MarkerShadow, Plot, textWidth, truncate, useRowTips, type ChartVariant } from "./frame";

/**
 * Charts that take plain data. Adapted from an earlier prototype's charts: same frame, tooltips,
 * keyboard stepping and data table, without the experiment model behind them.
 */

export type Point = { label: string; value: number; color?: ChartColor };

const ids = (base: string) => base.replace(/:/g, "");
/** Values on marks keep units written against the number (72%, $4.2M); word units stay in the header chip. */
const markText = (v: number, unit: string) => { const u = unitLabel(unit); return u === "%" || u.startsWith("$") ? valueText(v, unit) : formatNumber(v); };

/** A line over time with a soft area beneath, the latest value as the headline. Needs at least two points. */
export function TrendChart({ title, unit = "", points, color = "default", variant = "full", source, summary, fixedRange, showHeadline = true, markers = [] }: {
  title: string; unit?: string; points: Point[]; color?: ChartColor; variant?: ChartVariant; source?: string; summary?: string | null;
  /** Keep the axis to this range, such as 0 to 100 for percentages. */
  fixedRange?: [number, number];
  /** Leave out the latest value above the plot, when the page already shows it. */
  showHeadline?: boolean;
  /** Labelled vertical lines at points, such as where a new version starts. */
  markers?: { at: number; label: string }[];
}) {
  const rail = variant === "rail", id = ids(useId());
  const values = points.map(p => p.value), n = points.length;
  const [min, max] = fixedRange ?? [Math.min(0, ...values), Math.max(0, ...values)];
  const { lo, hi, ticks, step } = niceTicks(min, max, rail ? 3 : 4);
  const first = points[0], last = points.at(-1)!, change = last.value - first.value;
  const height = rail ? 130 : 210, top = 22, bottom = 24, axisW = Math.ceil(Math.max(...ticks.map(t => textWidth(tickFormatter(ticks, step)(t))))) + 6;
  const geometry = (w: number) => {
    const left = axisW, right = w - 10;
    return { left, right, x: (i: number) => left + 6 + (n > 1 ? i / (n - 1) : 0.5) * (right - left - 6), y: (v: number) => top + (hi - v) / (hi - lo) * (height - top - bottom) };
  };
  return <ChartFigure title={title} unit={unit} color={color} variant={variant} source={source} summary={summary}
    headline={showHeadline ? <Headline value={valueText(last.value, unit)} caption={last.label} delta={n > 1 ? { text: `${valueText(change, deltaUnit(unit), true)} since ${first.label}`, direction: Math.sign(change) } : undefined} /> : undefined}
    table={<DataTable head={["", unitLabel(unit) || "Value"]} rows={points.map(p => [p.label, formatNumber(p.value)])} />}>
    <Plot height={height} crosshair label={`${title}: ${points.map(p => `${p.label} ${valueText(p.value, unit)}`).join(", ")}`}
      marks={w => { const { x, y } = geometry(w); return points.map((p, i) => ({ x: x(i), y: y(p.value), title: p.label, rows: [{ value: valueText(p.value, unit), label: "", color: "var(--result-accent)" }, ...(i ? [{ value: valueText(p.value - points[i - 1].value, deltaUnit(unit), true), label: `vs ${points[i - 1].label}` }] : [])] })); }}>{w => {
      const { left, x, y } = geometry(w);
      const line = points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.value)}`).join(" "), base = y(Math.max(lo, Math.min(hi, 0)));
      const labelGap = Math.max(...points.map(p => textWidth(p.label))) + 10;
      return <>
        <defs><linearGradient id={id + "g"} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--result-accent)" stopOpacity=".22" /><stop offset="1" stopColor="var(--result-accent)" stopOpacity=".02" /></linearGradient><MarkerShadow id={id + "s"} /></defs>
        {ticks.map(t => <g key={t}><line className={t === 0 ? "hc-baseline" : "hc-grid hc-grid-h"} x1={left} x2={w} y1={y(t)} y2={y(t)} /><text className="hc-tick" x={left - 6} y={y(t) + 4} textAnchor="end">{tickFormatter(ticks, step)(t)}</text></g>)}
        {markers.filter(m => m.at >= 0 && m.at < n).map(m => <g key={m.at} className="hc-marker"><line x1={x(m.at)} x2={x(m.at)} y1={top - 8} y2={height - bottom} /><text x={x(m.at) + 4} y={top - 10}>{m.label}</text></g>)}
        {n > 1 ? <path d={`${line} L${x(n - 1)},${base} L${x(0)},${base}Z`} fill={`url(#${id}g)`} /> : null}
        {n > 1 ? <path className="hc-line" d={line} /> : null}
        {n <= 24 ? points.slice(0, -1).map((p, i) => <circle key={i} className="hc-point" cx={x(i)} cy={y(p.value)} r={3} />) : null}
        <circle className="hc-end" cx={x(n - 1)} cy={y(last.value)} r={5} filter={`url(#${id}s)`} />
        <text className="hc-value is-strong" x={x(n - 1) - 8} y={y(last.value) - 10} textAnchor="end">{markText(last.value, unit)}</text>
        {axisLabels(points.map(p => p.label), x).map(({ i, anchor }) => <text key={i} className="hc-tick" x={x(i)} y={height - 6} textAnchor={anchor}>{truncate(points[i].label, labelGap)}</text>)}
      </>;
    }}</Plot>
  </ChartFigure>;
}

/**
 * Which labels fit along a time axis: the first and last are anchored to the ends, the rest centred;
 * a label is drawn only when it clears the one before and the last one by a gap.
 */
function axisLabels(labels: string[], x: (i: number) => number, gap = 14) {
  const n = labels.length, last = n - 1;
  const span = (i: number) => {
    const w = textWidth(labels[i]) * 1.08, anchor: "start" | "end" | "middle" = n > 1 && i === 0 ? "start" : n > 1 && i === last ? "end" : "middle";
    const start = anchor === "start" ? x(i) : anchor === "end" ? x(i) - w : x(i) - w / 2;
    return { anchor, start, end: start + w };
  };
  const final = span(last), out: { i: number; anchor: "start" | "end" | "middle" }[] = [];
  let reach = -Infinity;
  for (let i = 0; i < last; i++) {
    const s = span(i);
    if (s.start >= reach + gap && s.end <= final.start - gap) { out.push({ i, anchor: s.anchor }); reach = s.end; }
  }
  return [...out, { i: last, anchor: final.anchor }];
}

/** Horizontal bars, one per category, with values beside them. */
export function BarsChart({ title, unit = "", points, color = "default", variant = "full", source, summary, fixedMax }: {
  title: string; unit?: string; points: Point[]; color?: ChartColor; variant?: ChartVariant; source?: string; summary?: string | null;
  /** Scale bars against this maximum, such as 100 for percentages. */
  fixedMax?: number;
}) {
  const fallback = chartColors[color].hex;
  const values = points.map(p => p.value), lo = Math.min(0, ...values), hi = Math.max(fixedMax ?? 0, ...values), span = hi - lo || 1;
  const { inside, ticks, step } = niceTicks(lo, hi, variant === "rail" ? 3 : 4), pct = (v: number) => (v - lo) / span * 100;
  const room = (vs: number[]) => vs.length ? Math.ceil(Math.max(...vs.map(v => textWidth(markText(v, unit))))) + 8 : 0;
  const style = { "--label-w": `min(${Math.min(168, Math.ceil(Math.max(...points.map(p => textWidth(p.label, 12)))))}px, 36%)`, "--pad-r": `${room(values.filter(v => v >= 0))}px`, "--pad-l": `${room(values.filter(v => v < 0))}px` } as CSSProperties;
  const box = useRef<HTMLDivElement>(null);
  const tips = useRowTips(box, points.map(p => ({ title: p.label, rows: [{ value: valueText(p.value, unit), label: "", color: p.color ? chartColors[p.color].hex : fallback }] })));
  return <ChartFigure title={title} unit={unit} color={color} variant={variant} source={source} summary={summary}
    table={<DataTable head={["", unitLabel(unit) || "Value"]} rows={points.map(p => [p.label, formatNumber(p.value)])} />}>
    <div ref={box} className={"hc-hbars" + (tips.active !== null ? " has-active" : "")} style={style} {...tips.props} role="group" aria-label={`${title}: ${points.map(p => `${p.label} ${valueText(p.value, unit)}`).join(", ")}. Use the arrow keys to step through the bars.`}>
      <div className="hc-hbars-grid" aria-hidden="true">{inside.map(t => <i key={t} className={t === 0 ? "is-zero" : ""} style={{ left: pct(t) + "%" }} />)}</div>
      {points.map((p, i) => <div key={p.label + i} className={"hc-hbar" + (tips.active === i ? " is-active" : "")} {...tips.row(i)}>
        <span className="hc-hbar-label">{p.label}</span>
        <span className="hc-hbar-scale">
          <i className={p.value < 0 ? "is-negative" : ""} data-tip-anchor style={{ left: pct(Math.min(0, p.value)) + "%", width: Math.max(0.6, Math.abs(p.value) / span * 100) + "%", background: p.color ? chartColors[p.color].hex : fallback }} />
          <b style={p.value < 0 ? { right: `calc(${100 - pct(p.value)}% + 6px)` } : { left: `calc(${pct(p.value)}% + 6px)` }}>{markText(p.value, unit)}</b>
        </span>
      </div>)}
      <div className="hc-hbars-axis" aria-hidden="true">{inside.map(t => <span key={t} style={{ left: pct(t) + "%" }}>{tickFormatter(ticks, step)(t)}</span>)}</div>
      {tips.layer}
    </div>
  </ChartFigure>;
}
