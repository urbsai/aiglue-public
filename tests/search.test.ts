import test from "node:test";
import assert from "node:assert/strict";
import { highlight, search, snippet, type SearchDoc } from "../src/ui/search";

type Target = { id: string };
const doc = (id: string, kind: string, title: string, sections: [string, string][] = [], keywords = ""): SearchDoc<Target> =>
  ({ id, kind, title, crumbs: [], keywords, sections: sections.map(([label, text]) => ({ label, text, target: { id: `${id}#${label}` } })), target: { id } });

const docs = [
  doc("triage", "workflow", "Triage customer feedback", [["Description", "Sort free-text feedback into categories"]]),
  doc("questions", "workflow", "Answer partner questions", [["Description", "Questions arrive in a sheet; each gets a draft answer"]]),
  doc("notes", "workflow", "Extract facts from visit notes", [["Description", "Pull out the visitor count and issues"]]),
  doc("page-runs", "page", "Runs", [], "history traces"),
];

test("title matches rank first and matching sections point at where they live", () => {
  const [top, next] = search(docs, "feedback");
  assert.equal(top.doc.id, "triage");
  assert.equal(next, undefined);
  assert.deepEqual(top.sections[0].target, { id: "triage#Description" });
  assert.equal(search(docs, "sheet")[0].doc.id, "questions", "section text is searched too");
});

test("every word must match somewhere, and filters narrow by kind", () => {
  assert.deepEqual(search(docs, "feedback zzzz"), []);
  assert.deepEqual(search(docs, "   "), [], "a blank query returns nothing; the dialog shows recents instead");
  assert.ok(search(docs, "runs", "workflow", 8, "page").some((h) => h.doc.kind === "page"), "pages stay findable under a filter");
  assert.equal(search(docs, "runs", "workflow").length, 0);
});

test("pages are found by their keywords", () => {
  assert.equal(search(docs, "traces", "all", 8, "page")[0].doc.id, "page-runs");
});

test("highlights merge overlapping matches and snippets centre on the first match", () => {
  assert.deepEqual(highlight("Retention retained", "ret retention").ranges, [[0, 9], [10, 13]]);
  const long = "Lorem ipsum ".repeat(30) + "the unsubscribe margin held " + "dolor sit ".repeat(30);
  const s = snippet(long, "unsubscribe");
  assert.ok(s.text.startsWith("…") && s.text.endsWith("…") && s.text.length <= 113);
  assert.equal(s.text.slice(s.ranges[0][0], s.ranges[0][1]), "unsubscribe");
});
