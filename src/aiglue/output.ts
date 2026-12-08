import type { EvalResult } from "./run";
import type { TemplateValue } from "./template";
import type { Field, OutputFormat, RuleCheck } from "./workflow";

/**
 * Checking what a model returned against a step's output format, and the rule evals. Both are
 * plain functions with no model involved, so the internal backend can port them line for line.
 */

export type ParsedOutput = { ok: true; value: string | Record<string, TemplateValue> } | { ok: false; message: string };

/** Models often wrap JSON in a Markdown code fence; accept that. */
function stripFence(raw: string): string {
  const m = raw.trim().match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return m ? m[1] : raw.trim();
}

function parseField(field: Field, value: unknown): { ok: true; value: TemplateValue } | { ok: false; message: string } {
  const got = JSON.stringify(value);
  switch (field.type) {
    case "text":
      return typeof value === "string" ? { ok: true, value } : { ok: false, message: `${field.name} must be text; got ${got}.` };
    case "number": {
      const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, message: `${field.name} must be a number; got ${got}.` };
    }
    case "yes_no": {
      if (typeof value === "boolean") return { ok: true, value };
      const s = typeof value === "string" ? value.trim().toLowerCase() : "";
      if (s === "yes" || s === "true") return { ok: true, value: true };
      if (s === "no" || s === "false") return { ok: true, value: false };
      return { ok: false, message: `${field.name} must be yes or no; got ${got}.` };
    }
    case "choice": {
      const match = typeof value === "string" ? field.options.find((o) => o.toLowerCase() === value.trim().toLowerCase()) : undefined;
      return match !== undefined ? { ok: true, value: match } : { ok: false, message: `${field.name} must be one of ${field.options.join(", ")}; got ${got}.` };
    }
    case "list": {
      if (!Array.isArray(value)) return { ok: false, message: `${field.name} must be a list; got ${got}.` };
      if (!value.every((v) => typeof v === "string" || typeof v === "number")) return { ok: false, message: `${field.name} must be a list of text items.` };
      return { ok: true, value: value.map(String) };
    }
  }
}

/**
 * Turns raw model output into the step's value. Text must not be empty. Structured output must be a
 * JSON object with every required field of the right type; optional fields that are missing become
 * null, and keys the format does not name are dropped.
 */
export function parseStepOutput(raw: string, format: OutputFormat): ParsedOutput {
  if (format.kind === "text") {
    const text = raw.trim();
    return text ? { ok: true, value: text } : { ok: false, message: "The model returned no text." };
  }
  let data: unknown;
  try { data = JSON.parse(stripFence(raw)); } catch { return { ok: false, message: "The model did not return valid JSON." }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, message: "The model did not return a JSON object." };
  const record = data as Record<string, unknown>;
  const value: Record<string, TemplateValue> = {};
  for (const field of format.fields) {
    const v = record[field.name];
    if (v === undefined || v === null || v === "") {
      if (field.required) return { ok: false, message: `${field.name} is missing.` };
      value[field.name] = null;
      continue;
    }
    const parsed = parseField(field, v);
    if (!parsed.ok) return parsed;
    value[field.name] = parsed.value;
  }
  return { ok: true, value };
}

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Runs a rule eval on the subject, already filled in as text. */
export function runRuleCheck(evalId: string, check: RuleCheck, subject: string): EvalResult {
  const result = (passed: boolean, reason = ""): EvalResult => ({ evalId, outcome: passed ? "passed" : "failed", score: null, reason, inputTokens: 0, outputTokens: 0 });
  switch (check.type) {
    case "not_empty":
      return subject.trim() ? result(true) : result(false, "The text is empty.");
    case "min_words": {
      const n = countWords(subject);
      return n >= check.value ? result(true) : result(false, `${n} words; the minimum is ${check.value}.`);
    }
    case "max_words": {
      const n = countWords(subject);
      return n <= check.value ? result(true) : result(false, `${n} words; the limit is ${check.value}.`);
    }
    case "contains":
    case "not_contains": {
      const has = check.caseSensitive ? subject.includes(check.text) : subject.toLowerCase().includes(check.text.toLowerCase());
      if (check.type === "contains") return has ? result(true) : result(false, `Does not contain "${check.text}".`);
      return has ? result(false, `Contains "${check.text}".`) : result(true);
    }
    case "matches": {
      try {
        return new RegExp(check.pattern).test(subject) ? result(true) : result(false, `Does not match ${check.pattern}.`);
      } catch {
        return { evalId, outcome: "error", score: null, reason: `The pattern ${check.pattern} is not a valid regular expression.`, inputTokens: 0, outputTokens: 0 };
      }
    }
    case "number_between": {
      const n = subject.trim() === "" ? NaN : Number(subject);
      if (!Number.isFinite(n)) return result(false, `"${subject}" is not a number.`);
      if (check.min !== null && n < check.min) return result(false, `${n} is below the minimum of ${check.min}.`);
      if (check.max !== null && n > check.max) return result(false, `${n} is above the maximum of ${check.max}.`);
      return result(true);
    }
  }
}
