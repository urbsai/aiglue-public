import test from "node:test";
import assert from "node:assert/strict";
import { definitionSchema } from "../src/aiglue/workflow";
import { blankDefinition, draftChanges, draftIssues } from "../src/components/workflows/editor-model";

const base = () => blankDefinition("claude-sonnet-5-5", "team-sheets");

test("empty required text reads as plain language, not zod's wording", () => {
  const draft = base();
  draft.steps[0].examples = [{ id: "ex-1", kind: "good", input: { Input: "a" }, output: "", note: "" }];
  const issues = draftIssues(draft);
  assert.deepEqual(issues.get("steps.0.examples.0.output"), ["Fill this in."]);
});

test("custom messages from the format pass through unchanged", () => {
  const draft = base();
  draft.steps[0].prompt = "Use {{missing}}";
  const message = draftIssues(draft).get("steps.0.prompt")?.[0] ?? "";
  assert.match(message, /missing/);
  assert.doesNotMatch(message, /expected/);
});

test("a valid draft has no issues", () => {
  assert.equal(draftIssues(definitionSchema.parse(base())).size, 0);
});

test("draft changes name what differs from the saved version, step by step", () => {
  const saved = base();
  assert.deepEqual(draftChanges(saved, structuredClone(saved)), []);
  const draft = structuredClone(saved);
  draft.steps[0].prompt += " Be brief.";
  draft.steps[0].label = "Tidy";
  draft.maxRows = 10;
  draft.steps.push({ ...structuredClone(saved.steps[0]), id: "s-new", key: "extra", label: "Translate" });
  assert.deepEqual(draftChanges(saved, draft), ["Rows per run", `Tidy: renamed from “${saved.steps[0].label}”, prompt`, "New step: Translate"]);
  assert.deepEqual(draftChanges(draft, saved), ["Rows per run", `${saved.steps[0].label}: renamed from “Tidy”, prompt`, "Removed step: Translate"]);
});
