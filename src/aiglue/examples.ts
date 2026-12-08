import type { z } from "zod";
import { runSchema, type Run } from "./run";
import { workflowSchema, type Workflow } from "./workflow";

/**
 * Synthetic example workflows and one run. They are made up: no real questions, data,
 * spreadsheets or connections. They serve as fixtures for tests and as starting content for the UI.
 */

const MODEL = "claude-sonnet-5-5";
const JUDGE = "claude-haiku-5-5";
const CREATED = "2026-12-01T09:00:00.000Z";

/** Workflow and run ids are UUIDs, made by the server. The examples keep fixed ones so tests and links can name them. */
export const exampleIds = {
  partnerQuestions: "f24837ea-0933-42bc-ab48-4c40c3a7853c",
  feedbackTriage: "8f09b1cf-c961-450a-b5ec-eabf9b57bc00",
  ticketLabels: "3c6d2e8a-71f4-4b0e-9a52-d1e08c4f7b16",
  escalatedCases: "e1a7c5d2-3b84-4f19-a6d0-7c2e9b158f43",
  triageRun: "4a0ee9ee-5b70-4434-bb29-88f8774b775a",
} as const;

const partnerQuestions: z.input<typeof workflowSchema> = {
  id: exampleIds.partnerQuestions,
  name: "Answer partner questions",
  description: "Questions arrive in a sheet from a form. Each new row gets a draft answer for review.",
  createdAt: CREATED,
  updatedAt: CREATED,
  revision: 1,
  draft: {
    source: {
      kind: "sheet",
      connection: "team-sheets",
      spreadsheet: "Partner questions (example)",
      tab: "Questions",
      columns: ["Question", "What they've seen", "Raised by"],
      skipDone: true,
    },
    steps: [{
      id: "s-answer",
      key: "answer",
      label: "Draft an answer",
      model: MODEL,
      instructions: "You answer business questions from partners. Use only the metric definitions provided. If the question cannot be answered from them, say what is missing.",
      prompt: "Question: {{Question}}\n\nWhat they have seen: {{What they've seen}}\n\nWrite a short, plain answer.",
      references: ["reference/metric-definitions.md"],
      examples: [
        {
          id: "ex-good-1",
          kind: "good",
          input: { "Question": "Why did weekly active users drop last week?", "What they've seen": "The dashboard shows 8% fewer users." },
          output: "Weekly active users counts people who opened the app at least once in seven days. A drop of 8% in one week usually follows a holiday; check whether last week included one before treating it as a trend.",
          note: "Defines the metric, gives a likely cause, and suggests a check.",
        },
        {
          id: "ex-bad-1",
          kind: "bad",
          input: { "Question": "Why did weekly active users drop last week?", "What they've seen": "The dashboard shows 8% fewer users." },
          output: "Great question! There are many possible reasons why users might drop, including seasonality, product changes, marketing, competition and more.",
          note: "Generic and padded; answers nothing.",
        },
      ],
      evals: [
        { id: "e-answers", kind: "criterion", label: "Answers the question", subject: "{{answer}}", model: JUDGE, criterion: "The text directly answers this question: {{Question}}" },
        { id: "e-length", kind: "rule", label: "Under 200 words", subject: "{{answer}}", check: { type: "max_words", value: 200 } },
      ],
    }],
    output: {
      kind: "sheet",
      columns: [{ column: "Draft answer", value: "{{answer}}" }],
    },
    evals: [
      { id: "e-grounded", kind: "judge", label: "Grounded in the definitions", subject: "{{answer}}", model: JUDGE, rubric: "Score 5 if every claim follows from the metric definitions, 1 if the answer relies on guesses.", passScore: 4 },
    ],
    maxRows: 25,
  },
  versions: [],
};

const feedbackTriage: z.input<typeof workflowSchema> = {
  id: exampleIds.feedbackTriage,
  name: "Triage customer feedback",
  description: "Sort free-text feedback into categories and write a one-line summary for each comment.",
  createdAt: CREATED,
  updatedAt: "2026-12-03T14:30:00.000Z",
  revision: 4,
  draft: {
    source: { kind: "file", path: "inputs/feedback.csv", format: "csv", columns: ["id", "comment"] },
    steps: [
      {
        id: "s-classify",
        key: "classify",
        label: "Classify",
        model: MODEL,
        prompt: "Classify this customer comment.\n\n{{comment}}",
        output: {
          kind: "json",
          fields: [
            { name: "category", type: "choice", options: ["Billing", "Product", "Support", "Other"] },
            { name: "sentiment", type: "choice", options: ["positive", "neutral", "negative"] },
            { name: "urgent", type: "yes_no", description: "Someone should reply today." },
          ],
        },
      },
      {
        id: "s-summary",
        key: "summary",
        label: "Summarise",
        model: MODEL,
        prompt: "Summarise this {{classify.category}} comment in one line of at most 20 words.\n\n{{comment}}",
        evals: [
          { id: "e-summary-short", kind: "rule", label: "At most 20 words", subject: "{{summary}}", check: { type: "max_words", value: 20 } },
        ],
      },
    ],
    output: {
      kind: "file",
      path: "outputs/feedback-triaged.csv",
      format: "csv",
      columns: [
        { column: "category", value: "{{classify.category}}" },
        { column: "sentiment", value: "{{classify.sentiment}}" },
        { column: "urgent", value: "{{classify.urgent}}" },
        { column: "summary", value: "{{summary}}" },
      ],
    },
  },
  versions: [],
};
// The first saved version is the same as the draft.
feedbackTriage.versions = [{ number: 1, savedAt: "2026-12-03T14:30:00.000Z", note: "First version", definition: feedbackTriage.draft }];

const ticketLabels: z.input<typeof workflowSchema> = {
  id: exampleIds.ticketLabels,
  name: "Label support tickets",
  description: "Give each new ticket one product area from a fixed list, with how sure the model is.",
  createdAt: CREATED,
  updatedAt: CREATED,
  revision: 0,
  draft: {
    source: { kind: "sheet", connection: "team-sheets", spreadsheet: "Support tickets (example)", tab: "Tickets", columns: ["Ticket", "Subject", "Message"], skipDone: true },
    steps: [{
      id: "s-label",
      key: "label",
      label: "Label",
      model: MODEL,
      instructions: "You sort support tickets by product area. Pick the one area that fits best. Use Other only when none of the areas fits.",
      prompt: "Subject: {{Subject}}\n\n{{Message}}",
      output: {
        kind: "json",
        fields: [
          { name: "area", type: "choice", options: ["Billing", "Account access", "Reporting", "Integrations", "Other"] },
          { name: "confidence", type: "choice", options: ["high", "medium", "low"], description: "How clearly the ticket fits the area." },
        ],
      },
      examples: [
        {
          id: "ex-good-1",
          kind: "good",
          input: { "Subject": "Can't sign in after reset", "Message": "I reset my password but the login page still says my details are wrong." },
          output: "{\"area\": \"Account access\", \"confidence\": \"high\"}",
          note: "Sign-in trouble is account access, even though a reset is mentioned.",
        },
      ],
      evals: [
        { id: "e-fits", kind: "criterion", label: "Area fits the ticket", subject: "{{label.area}}", model: JUDGE, criterion: "This product area fits the ticket: {{Subject}}. {{Message}}" },
        { id: "e-sure", kind: "rule", label: "Not low confidence", subject: "{{label.confidence}}", check: { type: "not_contains", text: "low" } },
      ],
    }],
    output: {
      kind: "sheet",
      columns: [
        { column: "Area", value: "{{label.area}}" },
        { column: "Confidence", value: "{{label.confidence}}" },
      ],
    },
  },
  versions: [],
};

const escalatedCases: z.input<typeof workflowSchema> = {
  id: exampleIds.escalatedCases,
  name: "Research escalated cases",
  description: "Escalated cases come from the data warehouse. For each, check the customer's history and the help articles, and suggest the likely cause and next step.",
  createdAt: CREATED,
  updatedAt: CREATED,
  revision: 0,
  draft: {
    source: {
      kind: "database",
      connection: "warehouse",
      query: "SELECT case_id, customer, product_area, priority, summary FROM cases WHERE status = 'Escalated' ORDER BY opened",
      columns: ["case_id", "customer", "product_area", "priority", "summary"],
    },
    steps: [{
      id: "s-research",
      key: "findings",
      label: "Research the case",
      model: MODEL,
      instructions: "You help customer success agents with escalated cases. Look up the customer's history, then search the help articles for what the case and history point to. Use only what the tools return, and say when something is not known.",
      prompt: "Case {{case_id}} from {{customer}} ({{product_area}}, {{priority}} priority):\n\n{{summary}}",
      output: {
        kind: "json",
        fields: [
          { name: "likely_cause", type: "text", description: "What most likely went wrong, in one or two sentences." },
          { name: "next_step", type: "text", description: "What the agent should do or tell the customer next." },
          { name: "article", type: "text", description: "The help article to send, if one fits.", required: false },
        ],
      },
      tools: ["cases/customer_history", "help/search"],
      evals: [
        { id: "e-specific", kind: "criterion", label: "Uses the customer's history", subject: "{{findings.likely_cause}}", model: JUDGE, criterion: "The cause refers to something specific from {{customer}}'s history or case, not general advice." },
        { id: "e-short", kind: "rule", label: "Next step under 50 words", subject: "{{findings.next_step}}", check: { type: "max_words", value: 50 } },
      ],
    }],
    output: {
      kind: "file",
      path: "outputs/escalation-findings.csv",
      format: "csv",
      columns: [
        { column: "likely_cause", value: "{{findings.likely_cause}}" },
        { column: "next_step", value: "{{findings.next_step}}" },
        { column: "article", value: "{{findings.article}}" },
      ],
    },
    maxRows: 20,
  },
  versions: [],
};

export const exampleWorkflowInputs = [partnerQuestions, feedbackTriage, ticketLabels, escalatedCases];
export const exampleWorkflows: Workflow[] = exampleWorkflowInputs.map((w) => workflowSchema.parse(w));

/** A run of the feedback workflow that stopped on row 3, when the model returned output that did not match the format. */
const triageRunInput: z.input<typeof runSchema> = {
  format: "aiglue-run",
  version: 1,
  id: exampleIds.triageRun,
  workflowId: exampleIds.feedbackTriage,
  workflowVersion: 1,
  definition: feedbackTriage.draft,
  trigger: "manual",
  runner: "mock",
  status: "failed",
  createdAt: "2026-12-04T08:00:00.000Z",
  startedAt: "2026-12-04T08:00:01.000Z",
  finishedAt: "2026-12-04T08:00:09.000Z",
  plannedRows: 5,
  rows: [
    {
      index: 0, sourceRow: 2, status: "succeeded",
      input: { id: "c-101", comment: "I was charged twice this month and nobody has answered my email." },
      steps: [
        { stepId: "s-classify", model: MODEL, prompt: "Classify this customer comment.\n\nI was charged twice this month and nobody has answered my email.", rawOutput: "{\"category\":\"Billing\",\"sentiment\":\"negative\",\"urgent\":true}", value: { category: "Billing", sentiment: "negative", urgent: true }, inputTokens: 212, outputTokens: 24, durationMs: 840 },
        { stepId: "s-summary", model: MODEL, prompt: "Summarise this Billing comment in one line of at most 20 words.\n\nI was charged twice this month and nobody has answered my email.", rawOutput: "Customer was double-charged this month and has had no reply to their email.", value: "Customer was double-charged this month and has had no reply to their email.", evals: [{ evalId: "e-summary-short", outcome: "passed" }], inputTokens: 64, outputTokens: 18, durationMs: 610 },
      ],
      output: { category: "Billing", sentiment: "negative", urgent: "true", summary: "Customer was double-charged this month and has had no reply to their email." },
    },
    {
      index: 1, sourceRow: 3, status: "succeeded",
      input: { id: "c-102", comment: "The new export button is great, it saves me ten minutes every morning, thank you so much to the whole team for adding it." },
      steps: [
        { stepId: "s-classify", model: MODEL, prompt: "Classify this customer comment.\n\nThe new export button is great, it saves me ten minutes every morning, thank you so much to the whole team for adding it.", rawOutput: "{\"category\":\"Product\",\"sentiment\":\"positive\",\"urgent\":false}", value: { category: "Product", sentiment: "positive", urgent: false }, inputTokens: 220, outputTokens: 24, durationMs: 790 },
        { stepId: "s-summary", model: MODEL, prompt: "Summarise this Product comment in one line of at most 20 words.\n\nThe new export button is great, it saves me ten minutes every morning, thank you so much to the whole team for adding it.", rawOutput: "Customer really likes the new export button because it saves them about ten minutes every single morning, and thanks the team.", value: "Customer really likes the new export button because it saves them about ten minutes every single morning, and thanks the team.", evals: [{ evalId: "e-summary-short", outcome: "failed", reason: "21 words; the limit is 20." }], inputTokens: 70, outputTokens: 26, durationMs: 650 },
      ],
      output: { category: "Product", sentiment: "positive", urgent: "false", summary: "Customer really likes the new export button because it saves them about ten minutes every single morning, and thanks the team." },
    },
    {
      index: 2, sourceRow: 4, status: "failed",
      input: { id: "c-103", comment: "App crashes when I open settings." },
      steps: [
        { stepId: "s-classify", model: MODEL, prompt: "Classify this customer comment.\n\nApp crashes when I open settings.", rawOutput: "{\"category\":\"Bug\",\"sentiment\":\"negative\",\"urgent\":true}", value: null, inputTokens: 205, outputTokens: 23, durationMs: 770, error: { kind: "format", message: "category must be one of Billing, Product, Support, Other; got \"Bug\".", rowIndex: 2, stepId: "s-classify" } },
      ],
    },
  ],
  error: { kind: "format", message: "category must be one of Billing, Product, Support, Other; got \"Bug\".", rowIndex: 2, stepId: "s-classify" },
};

export const exampleRun: Run = runSchema.parse(triageRunInput);

/** The days after that run on which the app runs the feedback example again, so it starts with a history. */
export const exampleHistoryDays = ["2026-12-05", "2026-12-06", "2026-12-07"];
