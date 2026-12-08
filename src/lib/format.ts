export function pct(x: number, digits = 1): string {
  if (!Number.isFinite(x)) return "—";
  return `${(x * 100).toFixed(digits)}%`;
}

export function compactInt(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${Math.round(n / 1000)}k`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return Math.round(n).toLocaleString("en-GB");
}

export function ratio(x: number): string {
  if (!Number.isFinite(x)) return "—";
  return `${x.toFixed(1)}×`;
}

/** Newer en-GB locale data abbreviates September as "Sept"; keep every month to three letters. */
export const threeLetterMonths = (s: string) => s.replace(/\bSept\b/g, "Sep");

export function isoDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return threeLetterMonths(d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }));
}

/** One date style across the app: "29 May 2026". Date-only ISO strings are read as calendar days (no timezone shift). */
export function dayLabel(value: string | null | undefined): string {
  if (!value) return "";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const d = new Date(dateOnly ? value + "T00:00:00Z" : value);
  if (Number.isNaN(d.getTime())) return value;
  return threeLetterMonths(d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", ...(dateOnly ? { timeZone: "UTC" } : {}) }));
}
/** Date and minute: "28 Sep 2026, 16:57". */
export function dateTimeLabel(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return threeLetterMonths(d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }));
}
