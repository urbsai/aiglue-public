const MINUS = "−";
/** Numbers for people: compact from 10,000 (12.9K, 4.2M), at most two decimals, a true minus sign. */
export function formatNumber(v: number) {
  const big = Math.abs(v) >= 10_000;
  return new Intl.NumberFormat("en", { maximumFractionDigits: big ? 1 : 2, notation: big ? "compact" : "standard" }).format(v).replace("-", MINUS);
}
export function formatSigned(v: number) { return (v > 0 ? "+" : "") + formatNumber(v); }
/**
 * One formatter per axis: compact or not is decided by the axis extent, and precision by the step, so labels
 * stay consistent (5K, 10K, not 5,000, 10K) and distinct (1.25M, 1.3M, not 1.3M, 1.3M).
 */
export function tickFormatter(ticks: number[], step: number) {
  const extent = Math.max(...ticks.map(Math.abs)), big = extent >= 10_000, scale = !big ? 1 : extent >= 1e9 ? 1e9 : extent >= 1e6 ? 1e6 : 1e3;
  const digits = Math.max(0, Math.min(3, -Math.floor(Math.log10(step / scale) + 1e-9)));
  const format = new Intl.NumberFormat("en", { maximumFractionDigits: digits, notation: big ? "compact" : "standard" });
  return (v: number) => format.format(v).replace("-", MINUS);
}
/** Short unit label: "percentage points" → "pp". */
export function unitLabel(unit: string) { const u = unit.trim(); return /^percentage points?$/i.test(u) ? "pp" : u; }
/** The unit of a difference: two percentages differ in percentage points, written out as "points". */
export function deltaUnit(unit: string) { return unitLabel(unit) === "%" ? "points" : unit; }
/** A formatted number with its unit, written the way people write it: 72%, 5 pp, $4.2M, $445k, 1,515 teams. */
export function withUnit(text: string, unit: string) {
  const u = unitLabel(unit);
  if (!u) return text;
  if (u === "%") return text + "%";
  if (u.startsWith("$")) { const sign = /^[+−]/.test(text) ? text[0] : ""; return sign + "$" + text.slice(sign.length) + u.slice(1); }
  return `${text} ${u}`;
}
export const valueText = (v: number, unit: string, signed = false) => withUnit(signed ? formatSigned(v) : formatNumber(v), unit);
/** "+3.1 to +6.9 pp", or "+3.1% to +6.9%" for units written against the number. */
export function rangeText(lo: number, hi: number, unit: string, signed = false) {
  const u = unitLabel(unit), a = signed ? formatSigned(lo) : formatNumber(lo), b = signed ? formatSigned(hi) : formatNumber(hi);
  return u === "%" || u.startsWith("$") ? `${withUnit(a, unit)} to ${withUnit(b, unit)}` : withUnit(`${a} to ${b}`, unit);
}

/**
 * Round axis ticks: 0 / 100 / 200 rather than 0 / 217 / 434. Picks the smallest round step that keeps the
 * span within count + 2 steps. `lo`/`hi` round outward to whole steps for axes that should end on a tick;
 * `inside` keeps only ticks within [min, max] for axes that hug the data.
 */
export function niceTicks(min: number, max: number, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { lo: 0, hi: 1, step: 1, ticks: [0, 1], inside: [0, 1] };
  if (min === max) { const pad = Math.abs(min) || 1; min -= pad; max += pad; }
  const mag = 10 ** Math.floor(Math.log10((max - min) / Math.max(1, count + 2)));
  const step = [1, 2, 2.5, 5, 10, 20, 25, 50].map(n => n * mag).find(s => (max - min) / s <= count + 2) ?? 100 * mag;
  const clean = (v: number) => Number(v.toPrecision(12)), lo = clean(Math.floor(min / step + 1e-9) * step), hi = clean(Math.ceil(max / step - 1e-9) * step);
  const ticks: number[] = [];
  for (let i = 0; lo + i * step <= hi + step * 1e-9; i++) ticks.push(clean(lo + i * step));
  return { lo, hi, step, ticks, inside: ticks.filter(t => t >= min - step * 1e-9 && t <= max + step * 1e-9) };
}

/** Chart colours: `hex` for marks and fills, `text` (a CSS variable with a fallback) for readable type. */
export const chartColors = {
  default: { label: "Default", hex: "#236CFF", text: "var(--chart-ink-default, #1a55d6)" },
  favorable: { label: "Favorable", hex: "#38D85E", text: "var(--chart-ink-favorable, #17702f)" },
  unfavorable: { label: "Unfavorable", hex: "#FF4F3F", text: "var(--chart-ink-unfavorable, #c22a1d)" },
  neutral: { label: "Neutral", hex: "#8d929b", text: "var(--chart-ink-neutral, #5b616d)" },
} as const;
export type ChartColor = keyof typeof chartColors;
