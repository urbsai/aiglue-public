/**
 * A small full-text search over documents the app builds from its own data. Every query word must
 * appear in a document; title matches rank first. Targets are opaque to this module: the app decides
 * what a target means and how to navigate to it.
 */
export type SearchSection<T> = { label: string; text: string; target: T };
export type SearchDoc<T, K extends string = string> = { id: string; kind: K; title: string; crumbs: string[]; keywords: string; sections: SearchSection<T>[]; target: T };
export type Highlight = { text: string; ranges: [number, number][] };
export type SearchHit<T, K extends string = string> = { doc: SearchDoc<T, K>; title: Highlight; sections: { label: string; snippet: Highlight; target: T }[]; score: number };

const terms = (query: string) => [...new Set(query.toLowerCase().split(/\s+/).map(t => t.trim()).filter(Boolean))];
const wordStart = (text: string, at: number) => at === 0 || /[^a-z0-9]/i.test(text[at - 1]);

/** Every occurrence of every term, merged into non-overlapping ranges. */
export function highlight(text: string, query: string): Highlight {
  const lower = text.toLowerCase(), found: [number, number][] = [];
  for (const t of terms(query)) for (let at = lower.indexOf(t); at >= 0; at = lower.indexOf(t, at + t.length)) found.push([at, at + t.length]);
  found.sort((a, b) => a[0] - b[0]);
  const ranges: [number, number][] = [];
  for (const r of found) { const last = ranges.at(-1); if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else ranges.push([...r]); }
  return { text, ranges };
}

/** A short window of text around the first match, highlighted; long fields read as "…context match context…". */
export function snippet(text: string, query: string, room = 110): Highlight {
  const flat = text.replace(/\s+/g, " ").trim(), first = highlight(flat, query).ranges[0];
  if (!first || flat.length <= room) return highlight(flat.length <= room ? flat : flat.slice(0, room).trimEnd() + "…", query);
  let start = Math.max(0, first[0] - Math.floor(room / 3)), end = Math.min(flat.length, start + room);
  start = Math.max(0, end - room);
  if (start > 0) { const space = flat.indexOf(" ", start); if (space > 0 && space < first[0]) start = space + 1; }
  if (end < flat.length) { const space = flat.lastIndexOf(" ", end); if (space > first[1]) end = space; }
  return highlight((start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : ""), query);
}

/**
 * Every query word must appear somewhere in a document (title, path, keywords, or a section). Title matches rank
 * first, then whole-word and prefix matches, then section matches. Up to three matching sections per document.
 */
export function search<T, K extends string>(docs: SearchDoc<T, K>[], query: string, kind: K | "all" = "all", limit = 8, pageKind?: K): SearchHit<T, K>[] {
  const ts = terms(query);
  if (!ts.length) return [];
  const hits: SearchHit<T, K>[] = [];
  for (const doc of docs) {
    if (kind !== "all" && doc.kind !== kind && doc.kind !== pageKind) continue;
    const title = doc.title.toLowerCase(), head = [doc.title, ...doc.crumbs, doc.keywords].join(" ").toLowerCase();
    const sections = doc.sections.map(s => ({ s, text: (s.label + " " + s.text).toLowerCase() }));
    if (!ts.every(t => head.includes(t) || sections.some(x => x.text.includes(t)))) continue;
    let score = doc.kind === pageKind ? 6 : 0;
    for (const t of ts) {
      const at = title.indexOf(t);
      if (at >= 0) score += 20 + (wordStart(title, at) ? 12 : 0) + (at === 0 ? 8 : 0);
      else if (head.includes(t)) score += 8;
    }
    if (title === ts.join(" ")) score += 40;
    const matched = sections.filter(x => ts.some(t => x.text.includes(t))).sort((a, b) => ts.filter(t => b.text.includes(t)).length - ts.filter(t => a.text.includes(t)).length);
    score += Math.min(3, matched.length) * 3;
    hits.push({ doc, score, title: highlight(doc.title, query), sections: matched.slice(0, 3).map(({ s }) => ({ label: s.label, snippet: snippet(s.text, query), target: s.target })) });
  }
  return hits.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title)).slice(0, limit);
}
