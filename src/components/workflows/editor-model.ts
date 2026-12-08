import { templateVariables } from "@/aiglue/template";
import { definitionSchema, type Definition, type Eval, type Step } from "@/aiglue/workflow";

/** Plain helpers behind the editor: problems by field, the names a template can use, new parts. */

export type Issues = Map<string, string[]>;

/** Every problem in a draft, keyed by its path ("steps.0.prompt"). */
export function draftIssues(draft: Definition): Issues {
  const result = definitionSchema.safeParse(draft);
  const issues: Issues = new Map();
  if (result.success) return issues;
  for (const i of result.error.issues) {
    const key = i.path.map(String).join(".");
    issues.set(key, [...(issues.get(key) ?? []), plainMessage(i)]);
  }
  return issues;
}

type ZodIssue = { code: string; message: string; origin?: string; minimum?: unknown; maximum?: unknown };

/** Zod's generic wording ("Too small: expected string to have >=1 characters") in plain language; custom messages pass through. */
export function plainMessage(i: ZodIssue): string {
  const min = Number(i.minimum), max = Number(i.maximum);
  if (i.code === "too_small") {
    if (i.origin === "string") return min <= 1 ? "Fill this in." : `Use at least ${min} characters.`;
    if (i.origin === "array" || i.origin === "set") return min <= 1 ? "Add at least one." : `Add at least ${min}.`;
    if (i.origin === "number" || i.origin === "int") return `Use ${min} or more.`;
  }
  if (i.code === "too_big") {
    if (i.origin === "string") return `Keep this under ${max.toLocaleString("en-GB")} characters.`;
    if (i.origin === "array" || i.origin === "set") return `There can be at most ${max}.`;
    if (i.origin === "number" || i.origin === "int") return `Use ${max} or less.`;
  }
  if (i.code === "invalid_type") return "Fill this in.";
  return i.message;
}

/** The problems at a path and below it, for showing on a card. */
export function issuesUnder(issues: Issues, prefix: string): string[] {
  return [...issues.entries()].filter(([k]) => k === prefix || k.startsWith(prefix + ".")).flatMap(([, v]) => v);
}
export const issueAt = (issues: Issues, path: string) => issues.get(path)?.[0];

/** Names a template can use before step `index` runs (or after all steps, for output and final evals). */
export function namesBefore(d: Definition, index = d.steps.length): string[] {
  const names = [...d.source.columns];
  for (const step of d.steps.slice(0, index)) {
    names.push(step.key);
    if (step.output.kind === "json") names.push(...step.output.fields.map((f) => `${step.key}.${f.name}`));
  }
  return names;
}

/** What a step produces, as template names: `{{answer}}`, or each field of structured output. */
export function stepOutputs(step: Step): string[] {
  return step.output.kind === "json" ? step.output.fields.map((f) => `${step.key}.${f.name}`) : [step.key];
}

/** The top-level names a step's prompt uses, which is what its examples need values for. */
export function promptInputs(step: Step): string[] {
  const roots = templateVariables(step.instructions + "\n" + step.prompt).map((n) => n.split(".")[0]);
  return [...new Set(roots.filter(Boolean))];
}

export function keyFromLabel(label: string, taken: string[]): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "s_$1").slice(0, 30) || "step";
  let key = /^[a-z]/.test(base) ? base : `s_${base}`, n = 2;
  while (taken.includes(key)) key = `${base}_${n++}`;
  return key;
}

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

export function newStep(d: Definition, model: string): Step {
  const taken = [...d.source.columns, ...d.steps.map((s) => s.key)];
  const label = `Step ${d.steps.length + 1}`;
  const previous = d.steps.at(-1);
  return {
    id: newId("s"), key: keyFromLabel(label, taken), label, model, instructions: "",
    prompt: previous ? `{{${previous.key}}}` : d.source.columns.map((c) => `{{${c}}}`).join("\n") || "Write the instruction here.",
    output: { kind: "text" }, examples: [], references: [], tools: [], maxToolCalls: 5, evals: [],
  };
}

/** A source in a few words: the sheet and tab, the file, or the database it queries. */
export function sourceLabel(source: Definition["source"]): string {
  if (source.kind === "sheet") return source.spreadsheet && source.tab ? `${source.spreadsheet} › ${source.tab}` : "";
  if (source.kind === "file") return source.path;
  return source.query ? `Query on ${source.connection}` : "";
}

/** The name a new check of each kind starts with. */
export const defaultEvalLabel: Record<Eval["kind"], string> = { rule: "Not empty", judge: "Quality", criterion: "Meets the criterion" };

export function newEval(kind: Eval["kind"], subject: string, model: string): Eval {
  const id = newId("e"), label = defaultEvalLabel[kind];
  if (kind === "rule") return { id, kind, label, subject, check: { type: "not_empty" } };
  if (kind === "judge") return { id, kind, label, subject, model, rubric: "Score 5 if the output is accurate, clear and complete; 1 if it is wrong or unusable.", passScore: 4 };
  return { id, kind, label, subject, model, criterion: "The output does what was asked." };
}

/** A small valid workflow to start from: rows from a sheet, one text step, one column back. */
export function blankDefinition(model: string, connection: string): Definition {
  return definitionSchema.parse({
    source: { kind: "sheet", connection, spreadsheet: "My sheet", tab: "Sheet1", columns: ["Input"] },
    steps: [{ id: newId("s"), key: "result", label: "Transform", model, prompt: "Rewrite this in plain English:\n\n{{Input}}" }],
    output: { kind: "sheet", columns: [{ column: "Output", value: "{{result}}" }] },
  });
}

/** Renaming a step's key also renames it in every template that uses it. */
export function renameKey(d: Definition, from: string, to: string): Definition {
  const swap = (t: string) => t.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (m, name: string) => name === from ? `{{${to}}}` : name.startsWith(from + ".") ? `{{${to}${name.slice(from.length)}}}` : m);
  const evals = (list: Eval[]) => list.map((e) => ({ ...e, subject: swap(e.subject), ...(e.kind === "judge" ? { rubric: swap(e.rubric) } : e.kind === "criterion" ? { criterion: swap(e.criterion) } : {}) }) as Eval);
  return {
    ...d,
    steps: d.steps.map((s) => ({ ...s, key: s.key === from ? to : s.key, prompt: swap(s.prompt), instructions: swap(s.instructions), evals: evals(s.evals), examples: s.examples.map((x) => ({ ...x, input: Object.fromEntries(Object.entries(x.input).map(([k, v]) => [k === from ? to : k, v])) })) })),
    output: { ...d.output, columns: d.output.columns.map((c) => ({ ...c, value: swap(c.value) })) },
    evals: evals(d.evals),
  };
}

/**
 * What the draft changes compared with a saved version, in a few words each, for the version
 * history: "Source", "Summarise: prompt, checks", "New step: Translate".
 */
export function draftChanges(before: Definition, after: Definition): string[] {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const out: string[] = [];
  if (!same(before.source, after.source)) out.push("Source");
  if (before.maxRows !== after.maxRows) out.push("Rows per run");
  const old = new Map(before.steps.map((s) => [s.id, s]));
  const parts: [keyof Step, string][] = [["model", "model"], ["prompt", "prompt"], ["instructions", "standing instructions"], ["output", "what it returns"], ["examples", "examples"], ["references", "reference files"], ["tools", "tools"], ["maxToolCalls", "tool calls per row"], ["evals", "checks"]];
  for (const s of after.steps) {
    const was = old.get(s.id);
    if (!was) { out.push(`New step: ${s.label}`); continue; }
    const changed = parts.filter(([k]) => !same(was[k], s[k])).map(([, words]) => words);
    if (was.label !== s.label) changed.unshift(`renamed from “${was.label}”`);
    if (changed.length) out.push(`${s.label}: ${changed.join(", ")}`);
  }
  const kept = new Set(after.steps.map((s) => s.id));
  for (const s of before.steps) if (!kept.has(s.id)) out.push(`Removed step: ${s.label}`);
  const order = (d: Definition) => d.steps.map((s) => s.id).filter((id) => old.has(id) && kept.has(id));
  if (!same(order(before), order(after))) out.push("Step order");
  if (!same(before.output, after.output)) out.push("Output");
  if (!same(before.evals, after.evals)) out.push("Checks on the finished row");
  return out;
}
