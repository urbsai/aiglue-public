/** Minimal CSV reading and writing (RFC 4180 quoting), enough for small input and output files. */

export type Table = { columns: string[]; rows: Record<string, string>[] };

function parseRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = "", record: string[] = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") { record.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      record.push(field); records.push(record); record = []; field = "";
    } else field += c;
  }
  if (field !== "" || record.length) { record.push(field); records.push(record); }
  return records.filter((r) => r.some((v) => v.trim() !== ""));
}

/** The first line is the header. Missing cells are empty strings; extra cells are dropped. */
export function parseCsv(text: string): Table {
  const [head = [], ...body] = parseRecords(text.replace(/^﻿/, ""));
  const columns = head.map((h) => h.trim());
  return { columns, rows: body.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] ?? ""]))) };
}

const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function toCsv(table: Table): string {
  return [table.columns, ...table.rows.map((r) => table.columns.map((c) => r[c] ?? ""))].map((r) => r.map(quote).join(",")).join("\n") + "\n";
}
