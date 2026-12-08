import type { Table } from "./csv";

/**
 * Runs simple read-only queries over the sample tables, so a database source works without a
 * database. It understands one shape:
 *
 *   SELECT * | col, col FROM table [WHERE col op value [AND ...]] [ORDER BY col [ASC|DESC]] [LIMIT n]
 *
 * with `=`, `!=`, `<>`, `<`, `<=`, `>`, `>=` and values in 'single quotes' or plain numbers. The
 * real backend runs the query on the database itself, with a read-only account.
 */

export class QueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueryError";
  }
}

const SHAPE = "The local stand-in understands simple queries only: SELECT columns FROM table, with optional WHERE … AND …, ORDER BY and LIMIT.";
const IDENT = "[A-Za-z_][A-Za-z0-9_]*";
const QUERY = new RegExp(`^select\\s+(.+?)\\s+from\\s+(${IDENT})(?:\\s+where\\s+(.+?))?(?:\\s+order\\s+by\\s+(${IDENT})(?:\\s+(asc|desc))?)?(?:\\s+limit\\s+(\\d+))?$`, "is");
const CONDITION = new RegExp(`^(${IDENT})\\s*(=|!=|<>|<=|>=|<|>)\\s*('(?:[^']|'')*'|-?\\d+(?:\\.\\d+)?)$`, "s");

const isNumber = (v: string) => v.trim() !== "" && Number.isFinite(Number(v));
function compare(a: string, b: string): number {
  return isNumber(a) && isNumber(b) ? Number(a) - Number(b) : a.localeCompare(b);
}

export function runMockQuery(query: string, tables: Record<string, Table>): Table {
  const text = query.replace(/--[^\n]*/g, " ").replace(/\s+/g, " ").trim().replace(/;$/, "").trim();
  const m = QUERY.exec(text);
  if (!m) throw new QueryError(SHAPE);
  const [, select, tableName, where, orderBy, direction, limit] = m;
  const table = Object.entries(tables).find(([n]) => n.toLowerCase() === tableName.toLowerCase())?.[1];
  if (!table) throw new QueryError(`There is no table "${tableName}". Tables here: ${Object.keys(tables).join(", ")}.`);
  const column = (name: string) => {
    const found = table.columns.find((c) => c.toLowerCase() === name.toLowerCase());
    if (!found) throw new QueryError(`There is no column "${name}" in ${tableName}. Columns: ${table.columns.join(", ")}.`);
    return found;
  };

  const columns = select.trim() === "*" ? table.columns : select.split(",").map((c) => {
    const name = c.trim();
    if (!new RegExp(`^${IDENT}$`).test(name)) throw new QueryError(SHAPE);
    return column(name);
  });
  const conditions = where ? where.split(/\s+and\s+/i).map((c) => {
    const cm = CONDITION.exec(c.trim());
    if (!cm) throw new QueryError(`Could not read the condition "${c.trim()}". ${SHAPE}`);
    const value = cm[3].startsWith("'") ? cm[3].slice(1, -1).replace(/''/g, "'") : cm[3];
    return { column: column(cm[1]), op: cm[2], value };
  }) : [];

  let rows = table.rows.filter((r) => conditions.every(({ column: c, op, value }) => {
    const d = compare(r[c] ?? "", value);
    switch (op) {
      case "=": return d === 0;
      case "!=": case "<>": return d !== 0;
      case "<": return d < 0;
      case "<=": return d <= 0;
      case ">": return d > 0;
      default: return d >= 0;
    }
  }));
  if (orderBy) {
    const c = column(orderBy), sign = direction?.toLowerCase() === "desc" ? -1 : 1;
    rows = [...rows].sort((a, b) => sign * compare(a[c] ?? "", b[c] ?? ""));
  }
  if (limit) rows = rows.slice(0, Number(limit));
  return { columns, rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c] ?? ""]))) };
}
