import test from "node:test";
import assert from "node:assert/strict";
import { exampleRun, exampleWorkflowInputs, exampleWorkflows } from "../src/aiglue/examples";
import { evalTallies, parseRun, runSchema, runUsage } from "../src/aiglue/run";
import { TemplateError, renderTemplate, templateVariables } from "../src/aiglue/template";
import { definitionSchema, parseWorkflowFile, workflowJson, workflowSchema } from "../src/aiglue/workflow";

const clone = <T>(value: T): T => structuredClone(value);
const qa = () => clone(exampleWorkflowInputs[0].draft);
const triage = () => clone(exampleWorkflowInputs[1].draft);
function messages(input: unknown): string[] {
  const result = definitionSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.message);
}

test("templates list their names once and fill them in", () => {
  assert.deepEqual(templateVariables("{{ Question }} and {{Raised by}} then {{Question}}"), ["Question", "Raised by"]);
  const values = { "Question": "Why?", "Raised by": "Sam", classify: { category: "Billing", urgent: true }, "Version 2.1": "new" };
  assert.equal(renderTemplate("{{Question}} from {{ Raised by }}", values), "Why? from Sam");
  assert.equal(renderTemplate("{{classify.category}} / {{classify.urgent}}", values), "Billing / true");
  assert.equal(renderTemplate("{{classify}}", values), '{"category":"Billing","urgent":true}');
  assert.equal(renderTemplate("{{Version 2.1}}", values), "new", "an exact name wins over a field lookup");
});

test("a template with a missing value is an error, not an empty string", () => {
  assert.throws(() => renderTemplate("{{Question}} {{answer}}", { Question: "Why?" }), (e) => e instanceof TemplateError && e.missing.join() === "answer");
});

test("the example workflows are valid and survive a file round trip", () => {
  assert.equal(exampleWorkflows.length, 4);
  for (const w of exampleWorkflows) assert.deepEqual(parseWorkflowFile(workflowJson(w)), w);
  assert.equal(exampleWorkflows[1].draft.steps[0].examples.length, 0, "defaults are filled in");
  assert.equal(exampleWorkflows[2].draft.maxRows, 50);
});

test("templates may only refer to input columns and earlier steps", () => {
  const d = triage();
  d.steps[0].prompt = "Classify {{comment}} given {{summary}}";
  assert.match(messages(d).join("\n"), /refers to \{\{summary\}\}, which is not an input column or an earlier step/);

  const typo = triage();
  typo.steps[1].prompt = "{{classify.colour}} {{comment}}";
  assert.match(messages(typo).join("\n"), /\{\{classify\.colour\}\}/);

  const empty = qa();
  empty.steps[0].prompt = "Answer {{}}";
  assert.match(messages(empty).join("\n"), /empty braces/);

  const later = qa();
  later.output.columns.push({ column: "Missing", value: "{{nothing}}" });
  assert.match(messages(later).join("\n"), /The output column "Missing" refers to \{\{nothing\}\}/);
});

test("a step's evals can read its own output; examples only give known inputs", () => {
  assert.deepEqual(messages(qa()), []);
  const d = qa();
  d.steps[0].examples![0].input = { Question: "x", Region: "north" };
  assert.match(messages(d).join("\n"), /gives a value for "Region"/);
});

test("names, ids and columns must be unique and must not clash", () => {
  const keys = triage();
  keys.steps[1].key = "classify";
  assert.match(messages(keys).join("\n"), /step key "classify" is already used/);

  const column = triage();
  column.steps[1].key = "comment";
  assert.match(messages(column).join("\n"), /step key "comment" is already used/);

  const ids = qa();
  ids.steps[0].evals![1].id = "e-answers";
  assert.match(messages(ids).join("\n"), /id "e-answers" is used more than once/);

  const overwrite = qa();
  overwrite.output.columns[0].column = "Question";
  assert.match(messages(overwrite).join("\n"), /would overwrite an input column/);
});

test("structured output fields are checked", () => {
  const d = triage();
  const out = d.steps[0].output!;
  assert.equal(out.kind, "json");
  if (out.kind !== "json") return;
  out.fields[0].options = ["Billing"];
  out.fields[2].options = ["yes"];
  const found = messages(d).join("\n");
  assert.match(found, /choice field "category" needs at least two options/);
  assert.match(found, /Only choice fields have options/);
});

test("where output can go depends on the source", () => {
  const sheetFromFile = triage();
  sheetFromFile.output = { kind: "sheet", columns: [{ column: "summary", value: "{{summary}}" }] };
  assert.match(messages(sheetFromFile).join("\n"), /only be added to a sheet when the source is a sheet/);

  const skip = qa();
  skip.output = { kind: "file", path: "outputs/answers.csv", format: "csv", columns: [{ column: "answer", value: "{{answer}}" }] };
  assert.match(messages(skip).join("\n"), /Skipping finished rows needs the output written back/);
});

test("limits, paths and patterns are enforced", () => {
  assert.notDeepEqual(messages({ ...qa(), maxRows: 51 }), []);
  for (const path of ["../secrets.csv", "/etc/data.csv", "C:/data.csv", "inputs/../../x.csv"]) {
    const d = triage();
    d.source = { kind: "file", path, format: "csv", columns: ["id", "comment"] };
    assert.notDeepEqual(messages(d), [], path);
  }
  const pattern = qa();
  pattern.steps[0].evals!.push({ id: "e-bad", kind: "rule", label: "Pattern", subject: "{{answer}}", check: { type: "matches", pattern: "([" } });
  assert.match(messages(pattern).join("\n"), /not a valid regular expression/);
});

test("saved versions are numbered from 1 without gaps", () => {
  const w = clone(exampleWorkflowInputs[1]);
  w.versions![0].number = 2;
  assert.equal(workflowSchema.safeParse(w).success, false);
});

test("the example run is valid and tallies its evals and usage", () => {
  assert.deepEqual(parseRun(JSON.stringify(exampleRun)), exampleRun);
  assert.deepEqual(evalTallies(exampleRun).get("e-summary-short"), { passed: 1, failed: 1, error: 0 });
  assert.deepEqual(runUsage(exampleRun), { inputTokens: 771, outputTokens: 115, durationMs: 3660 });
});

test("a run stops at its first real error", () => {
  const rowAfterFailure = clone(exampleRun);
  rowAfterFailure.rows.push({ ...clone(exampleRun.rows[0]), index: 3, sourceRow: 5 });
  assert.equal(runSchema.safeParse(rowAfterFailure).success, false, "no row runs after the failed one");

  const stepAfterFailure = clone(exampleRun);
  stepAfterFailure.rows[2].steps.push(clone(exampleRun.rows[0].steps[1]));
  assert.equal(runSchema.safeParse(stepAfterFailure).success, false, "no step runs after the failed one");

  const noError = clone(exampleRun);
  noError.error = null;
  assert.equal(runSchema.safeParse(noError).success, false, "a failed run says why");

  const partialSuccess = clone(exampleRun);
  partialSuccess.status = "succeeded";
  partialSuccess.error = null;
  partialSuccess.rows = partialSuccess.rows.slice(0, 2);
  assert.equal(runSchema.safeParse(partialSuccess).success, false, "success means every planned row ran");

  const failedEvalStillSucceeds = clone(exampleRun);
  failedEvalStillSucceeds.status = "succeeded";
  failedEvalStillSucceeds.error = null;
  failedEvalStillSucceeds.plannedRows = 2;
  failedEvalStillSucceeds.rows = failedEvalStillSucceeds.rows.slice(0, 2);
  assert.equal(runSchema.safeParse(failedEvalStillSucceeds).success, true, "a failed eval does not fail the run");
});
