/**
 * Prompt templates. A template refers to values with double braces: `{{Question}}` for an input
 * column, `{{answer}}` for the output of an earlier step, and `{{classify.category}}` for one field
 * of a step that returns structured output. Spaces inside the braces are ignored, so column names
 * that contain spaces work as written: `{{Raised by}}`.
 */

const VARIABLE = /\{\{\s*([^{}]*?)\s*\}\}/g;

export type TemplateValue = string | number | boolean | null | TemplateValue[] | { [key: string]: TemplateValue };
export type TemplateValues = Record<string, TemplateValue>;

/** The names a template refers to, each once, in order of first use. Empty braces are returned as "". */
export function templateVariables(template: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(VARIABLE)) if (!names.includes(match[1])) names.push(match[1]);
  return names;
}

/**
 * Looks a name up: an exact key wins (so a column called "Version 2.1" still works), otherwise
 * `step.field` reads one field of a structured step output.
 */
export function lookupVariable(name: string, values: TemplateValues): { found: true; value: TemplateValue } | { found: false } {
  if (Object.hasOwn(values, name)) return { found: true, value: values[name] };
  const dot = name.indexOf(".");
  if (dot <= 0) return { found: false };
  const parent = values[name.slice(0, dot)];
  const field = name.slice(dot + 1);
  if (parent && typeof parent === "object" && !Array.isArray(parent) && Object.hasOwn(parent, field)) return { found: true, value: parent[field] };
  return { found: false };
}

export class TemplateError extends Error {
  constructor(readonly missing: string[]) {
    super(`The template refers to ${missing.map((m) => `{{${m}}}`).join(", ")}, which ${missing.length === 1 ? "has" : "have"} no value.`);
    this.name = "TemplateError";
  }
}

function asText(value: TemplateValue): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Fills a template in. Every name must have a value; a missing one is an error, never an empty string. */
export function renderTemplate(template: string, values: TemplateValues): string {
  const missing = templateVariables(template).filter((name) => !lookupVariable(name, values).found);
  if (missing.length) throw new TemplateError(missing);
  return template.replace(VARIABLE, (_, name: string) => {
    const hit = lookupVariable(name, values);
    return hit.found ? asText(hit.value) : "";
  });
}
