import { z } from "zod";
import { templateVariables } from "./template";
import { TOOL_REF } from "./tools";

/**
 * The workflow definition format: the contract between this front end and the internal Python
 * backend that runs workflows. A workflow reads rows from a source, passes each row through its
 * steps in order, checks the results with evals, and writes output columns.
 *
 * Every name a template can use is either an input column of the source or the key of an earlier
 * step (plus `key.field` for steps with structured output). The checks at the end of this file
 * make sure no template refers to anything else.
 */

export const WORKFLOW_FORMAT = "aiglue-workflow";
export const MAX_ROWS = 50;
export const MAX_STEPS = 10;

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Use letters, digits, - and _ only.");
const timestamp = z.iso.datetime();
/** How steps and structured fields are named in templates: `answer`, `category`, `follow_up`. */
export const keySchema = z.string().max(40).regex(/^[a-z][a-z0-9_]*$/, "Start with a lowercase letter; use lowercase letters, digits and _.");
const columnName = z.string().trim().min(1).max(100).refine((s) => !/[{}]/.test(s), "Column names cannot contain { or }.");
/** A path inside the project's file storage, always relative and never leaving it. */
export function isStoragePath(p: string): boolean {
  return p.trim() !== "" && !p.startsWith("/") && !p.startsWith("\\") && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes("..");
}
const storagePath = z.string().trim().min(1).max(300).refine(isStoragePath, "Use a path inside file storage, such as inputs/questions.csv.");
const template = z.string().trim().min(1).max(20_000);
const label = z.string().trim().min(1).max(120);

// Source ---------------------------------------------------------------------------------------

export const sheetSourceSchema = z.object({
  kind: z.literal("sheet"),
  /** A connection configured on the backend. Credentials never appear in a workflow. */
  connection: z.string().min(1).max(100),
  spreadsheet: z.string().trim().min(1).max(200),
  tab: z.string().trim().min(1).max(100),
  /** The input columns the workflow uses. Other columns in the sheet are left alone. */
  columns: z.array(columnName).min(1).max(50),
  /** Skip rows whose output columns are already filled in, so each run picks up only new rows. */
  skipDone: z.boolean().default(false),
});

export const fileSourceSchema = z.object({
  kind: z.literal("file"),
  path: storagePath,
  format: z.enum(["csv", "json", "jsonl"]),
  columns: z.array(columnName).min(1).max(50),
});

/**
 * A query that only reads: one statement starting with SELECT or WITH. The backend also runs it
 * with a read-only account; this check is for faster feedback.
 */
export function isReadOnlyQuery(query: string): boolean {
  const q = query.replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ").trim().replace(/;\s*$/, "");
  return /^(select|with)\b/i.test(q) && !q.includes(";");
}

export const databaseSourceSchema = z.object({
  kind: z.literal("database"),
  /** A database connection configured on the backend. */
  connection: z.string().min(1).max(100),
  query: z.string().trim().min(1).max(10_000).refine(isReadOnlyQuery, "Use one query that only reads: it starts with SELECT or WITH."),
  columns: z.array(columnName).min(1).max(50),
});

export const sourceSchema = z.discriminatedUnion("kind", [sheetSourceSchema, fileSourceSchema, databaseSourceSchema]);

// Step output format ---------------------------------------------------------------------------

export const fieldSchema = z.object({
  name: keySchema,
  type: z.enum(["text", "number", "yes_no", "choice", "list"]),
  description: z.string().max(500).default(""),
  /** The allowed values of a choice field. */
  options: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  required: z.boolean().default(true),
});

export const outputFormatSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text") }),
  z.object({ kind: z.literal("json"), fields: z.array(fieldSchema).min(1).max(30) }),
]);

// Evals ----------------------------------------------------------------------------------------

export const ruleCheckSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("not_empty") }),
  z.object({ type: z.literal("min_words"), value: z.int().min(1) }),
  z.object({ type: z.literal("max_words"), value: z.int().min(1) }),
  z.object({ type: z.literal("contains"), text: z.string().min(1), caseSensitive: z.boolean().default(false) }),
  z.object({ type: z.literal("not_contains"), text: z.string().min(1), caseSensitive: z.boolean().default(false) }),
  z.object({ type: z.literal("matches"), pattern: z.string().min(1).max(500) }),
  z.object({ type: z.literal("number_between"), min: z.number().nullable().default(null), max: z.number().nullable().default(null) }),
]);

/** What an eval looks at, as a template: `{{answer}}`, `{{classify.category}}`. */
const subject = template;

export const evalSchema = z.discriminatedUnion("kind", [
  /** A simple check that needs no model. */
  z.object({ id, kind: z.literal("rule"), label, subject, check: ruleCheckSchema }),
  /** A model scores the subject from 1 to 5 against a rubric written in plain language. */
  z.object({ id, kind: z.literal("judge"), label, subject, model: z.string().min(1), rubric: template, passScore: z.int().min(1).max(5).default(4) }),
  /**
   * A model answers yes or no: does the subject meet the criterion? The criterion can refer to the
   * input, for example "The answer responds to this question: {{Question}}".
   */
  z.object({ id, kind: z.literal("criterion"), label, subject, model: z.string().min(1), criterion: template }),
]);

// Examples and steps ---------------------------------------------------------------------------

/** A good or bad example. Good ones are shown to the model; both kinds guide the judges. */
export const exampleSchema = z.object({
  id,
  kind: z.enum(["good", "bad"]),
  /** Values for the names the step's prompt uses. */
  input: z.record(z.string(), z.string()),
  output: z.string().min(1).max(20_000),
  note: z.string().max(1_000).default(""),
});

export const stepSchema = z.object({
  id,
  key: keySchema,
  label,
  model: z.string().min(1).max(100),
  /** Standing instructions (the system prompt). Optional. */
  instructions: z.string().max(20_000).default(""),
  prompt: template,
  output: outputFormatSchema.default({ kind: "text" }),
  examples: z.array(exampleSchema).max(30).default([]),
  /** Files in storage the model can use, such as a glossary. */
  references: z.array(storagePath).max(20).default([]),
  /** Tools the model may call for each row, as `server/tool`; see tools.ts. */
  tools: z.array(z.string().regex(TOOL_REF, "Name a tool as server/tool.")).max(20).default([]),
  /** The most tool calls the model may make for one row; more is a model error. */
  maxToolCalls: z.int().min(1).max(20).default(5),
  evals: z.array(evalSchema).max(20).default([]),
});

// Output ---------------------------------------------------------------------------------------

export const outputColumnSchema = z.object({ column: columnName, value: template });

export const outputSchema = z.discriminatedUnion("kind", [
  /** Writes the columns next to the input rows of the source sheet. */
  z.object({ kind: z.literal("sheet"), columns: z.array(outputColumnSchema).min(1).max(30) }),
  z.object({
    kind: z.literal("file"),
    path: storagePath,
    format: z.enum(["csv", "json", "jsonl"]),
    columns: z.array(outputColumnSchema).min(1).max(30),
    /** Also copy the input columns into each output row. */
    includeInput: z.boolean().default(true),
  }),
]);

// Definition -----------------------------------------------------------------------------------

export type Source = z.infer<typeof sourceSchema>;
export type Field = z.infer<typeof fieldSchema>;
export type OutputFormat = z.infer<typeof outputFormatSchema>;
export type RuleCheck = z.infer<typeof ruleCheckSchema>;
export type Eval = z.infer<typeof evalSchema>;
export type Example = z.infer<typeof exampleSchema>;
export type Step = z.infer<typeof stepSchema>;
export type Output = z.infer<typeof outputSchema>;

const definitionShape = z.object({
  source: sourceSchema,
  steps: z.array(stepSchema).min(1).max(MAX_STEPS),
  output: outputSchema,
  /** Evals on the whole row once every step has run. */
  evals: z.array(evalSchema).max(20).default([]),
  maxRows: z.int().min(1).max(MAX_ROWS).default(MAX_ROWS),
});

type DefinitionShape = z.infer<typeof definitionShape>;

/** The names templates can use at one point of the workflow. */
type Scope = { names: Set<string>; fields: Map<string, Set<string>> };

function inScope(name: string, scope: Scope): boolean {
  if (scope.names.has(name)) return true;
  const dot = name.indexOf(".");
  return dot > 0 && (scope.fields.get(name.slice(0, dot))?.has(name.slice(dot + 1)) ?? false);
}

function evalTemplates(e: Eval): [string, string][] {
  if (e.kind === "judge") return [["subject", e.subject], ["rubric", e.rubric]];
  if (e.kind === "criterion") return [["subject", e.subject], ["criterion", e.criterion]];
  return [["subject", e.subject]];
}

function checkDefinition(d: DefinitionShape, ctx: z.RefinementCtx) {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const scope: Scope = { names: new Set(d.source.columns), fields: new Map() };
  const checkTemplate = (path: (string | number)[], text: string, where: string) => {
    for (const name of templateVariables(text)) {
      if (name === "") issue(path, `${where} has empty braces {{}}.`);
      else if (!inScope(name, scope)) issue(path, `${where} refers to {{${name}}}, which is not an input column or an earlier step.`);
    }
  };
  const checkEval = (path: (string | number)[], e: Eval) => {
    for (const [prop, text] of evalTemplates(e)) checkTemplate([...path, prop], text, `The eval "${e.label}"`);
    if (e.kind === "rule" && e.check.type === "matches") {
      try { new RegExp(e.check.pattern); } catch { issue([...path, "check", "pattern"], `The eval "${e.label}" has a pattern that is not a valid regular expression.`); }
    }
    if (e.kind === "rule" && e.check.type === "number_between" && e.check.min !== null && e.check.max !== null && e.check.min > e.check.max) {
      issue([...path, "check"], `The eval "${e.label}" has a minimum above its maximum.`);
    }
  };

  const columns = new Set<string>();
  d.source.columns.forEach((c, i) => {
    if (columns.has(c)) issue(["source", "columns", i], `The column "${c}" is listed twice.`);
    columns.add(c);
  });

  const ids = new Set<string>();
  const uniqueId = (path: (string | number)[], value: string) => {
    if (ids.has(value)) issue(path, `The id "${value}" is used more than once.`);
    ids.add(value);
  };

  d.steps.forEach((step, i) => {
    const at = ["steps", i];
    uniqueId([...at, "id"], step.id);
    if (scope.names.has(step.key)) issue([...at, "key"], `The step key "${step.key}" is already used by an input column or an earlier step.`);
    checkTemplate([...at, "instructions"], step.instructions, `The instructions of "${step.label}"`);
    checkTemplate([...at, "prompt"], step.prompt, `The prompt of "${step.label}"`);
    step.examples.forEach((ex, j) => {
      uniqueId([...at, "examples", j, "id"], ex.id);
      for (const name of Object.keys(ex.input)) {
        if (!inScope(name, scope)) issue([...at, "examples", j, "input", name], `An example of "${step.label}" gives a value for "${name}", which is not an input column or an earlier step.`);
      }
    });
    if (step.output.kind === "json") {
      const names = new Set<string>();
      step.output.fields.forEach((f, j) => {
        if (names.has(f.name)) issue([...at, "output", "fields", j, "name"], `The field "${f.name}" is listed twice.`);
        names.add(f.name);
        if (f.type === "choice" && f.options.length < 2) issue([...at, "output", "fields", j, "options"], `The choice field "${f.name}" needs at least two options.`);
        if (f.type !== "choice" && f.options.length) issue([...at, "output", "fields", j, "options"], `Only choice fields have options; "${f.name}" is a ${f.type} field.`);
      });
      scope.fields.set(step.key, names);
    }
    const tools = new Set<string>();
    step.tools.forEach((t, j) => { if (tools.has(t)) issue([...at, "tools", j], `The tool "${t}" is listed twice.`); tools.add(t); });
    // A step's own evals can look at its output.
    scope.names.add(step.key);
    step.evals.forEach((e, j) => { uniqueId([...at, "evals", j, "id"], e.id); checkEval([...at, "evals", j], e); });
  });

  d.evals.forEach((e, j) => { uniqueId(["evals", j, "id"], e.id); checkEval(["evals", j], e); });

  const written = new Set<string>();
  d.output.columns.forEach((c, i) => {
    const at = ["output", "columns", i];
    if (written.has(c.column)) issue([...at, "column"], `The output column "${c.column}" is listed twice.`);
    written.add(c.column);
    if (d.output.kind === "sheet" && columns.has(c.column)) issue([...at, "column"], `The output column "${c.column}" would overwrite an input column.`);
    checkTemplate([...at, "value"], c.value, `The output column "${c.column}"`);
  });

  if (d.output.kind === "sheet" && d.source.kind !== "sheet") issue(["output", "kind"], "Output columns can only be added to a sheet when the source is a sheet.");
  if (d.source.kind === "sheet" && d.source.skipDone && d.output.kind !== "sheet") issue(["source", "skipDone"], "Skipping finished rows needs the output written back to the source sheet.");
}

export const definitionSchema = definitionShape.superRefine(checkDefinition);
export type Definition = z.infer<typeof definitionSchema>;

// Workflow record ------------------------------------------------------------------------------

export const versionSchema = z.object({
  number: z.int().min(1),
  savedAt: timestamp,
  note: z.string().max(500).default(""),
  definition: definitionSchema,
});

export const workflowSchema = z.object({
  id,
  name: label,
  description: z.string().max(2_000).default(""),
  createdAt: timestamp,
  updatedAt: timestamp,
  /** Goes up by one on every save; a save based on an older revision is rejected. */
  revision: z.int().min(0),
  /** What the editor works on. Runs use a saved version, or the draft for a try-out. */
  draft: definitionSchema,
  versions: z.array(versionSchema).default([]),
}).superRefine((w, ctx) => {
  w.versions.forEach((v, i) => {
    if (v.number !== i + 1) ctx.addIssue({ code: "custom", path: ["versions", i, "number"], message: `Versions must be numbered 1, 2, 3 and so on; found ${v.number} in position ${i + 1}.` });
  });
});

export type Version = z.infer<typeof versionSchema>;
export type Workflow = z.infer<typeof workflowSchema>;

export const workflowFileSchema = z.object({ format: z.literal(WORKFLOW_FORMAT), version: z.literal(1), workflow: workflowSchema });

export function workflowJson(workflow: Workflow): string {
  return JSON.stringify({ format: WORKFLOW_FORMAT, version: 1, workflow }, null, 2);
}

export function parseWorkflowFile(raw: string): Workflow {
  return workflowFileSchema.parse(JSON.parse(raw)).workflow;
}

/** The version a run would use: the latest saved one, or null if none has been saved yet. */
export function latestVersion(workflow: Workflow): Version | null {
  return workflow.versions.at(-1) ?? null;
}
