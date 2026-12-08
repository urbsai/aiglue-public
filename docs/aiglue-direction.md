# aiglue: direction and handoff

Updated 8 December 2026 after a brainstorming session with the owner. Read this first. It records what aiglue is, the decisions made so far, what was kept from the earlier prototype it started from, and what is still open.

## What aiglue is

An internal tool for building and running **LLM data transformation workflows**, a sibling of superglue (an open-source data pipeline orchestration tool).

It is for the **Customer Success (CS)** team. Examples, templates and sample data fit CS work: support cases and tickets, customer feedback, escalations, help articles and contact reasons. Not sales or account management.

An analyst builds a workflow: read rows from a source, pass them through one or more LLM steps, check the results, and write the output somewhere. Examples: classify free-text feedback, label tickets, research escalated cases against customer history and help articles, answer questions submitted through a Google Form.

An earlier draft framed aiglue as a question-and-answer inbox. That is dropped. Q&A is now just one workflow: questions land in a Google Sheet (or a file), a workflow answers them, and the answers are written back to the sheet.

## Where it is built and where it runs

- **Built here first, then moved internally.** Development happens in this repository. The tool then moves to the internal side and is published to a **Dash Enterprise** server.
- **Deployment shape:** the React front end from this repository, with a **Python API** behind it on Dash Enterprise.
- **Split of work:**
  - **Here:** the UI, the workflow definition format and its validation, prompt template rendering and preview, eval definitions, and a **mock runner**. Nothing here calls a real LLM.
  - **Internal (owner):** the Python API, the real runner, the LLM gateway, Google Sheets and file storage access, sign-in, and storage of workflow definitions.
- **The contract between the two is the workflow definition format**: a versioned JSON spec, validated with zod here and with Pydantic (or similar) internally. The front end talks to storage and to the runner through small interfaces: local or mock implementations here, HTTP calls to the Python API internally. Write the API contract down here so the internal build has a clear target.

## Decisions so far

| Topic | Decision |
|---|---|
| Who builds workflows | Admins and analysts. There is no separate "asker" role in the tool. |
| Usability | Must be very simple and plain. No chat-first builder, no sparkle or magic-wand styling, no wordy copy, no settings nobody needs. Sensible defaults; advanced options tucked away. |
| Workflow shape | Linear: source → steps in order → output. No branching or merging. |
| Failure | Fail fast on real errors only (a model or connection error, or output that does not match the step's format): the run stops and the rest is not executed. No automatic retries. A failed eval does not stop the run; it is recorded and shown in the results. |
| Run order | Row by row: each row goes through every step before the next row starts. When an error stops a run, the rows before it are complete. |
| Run size | Small: at most about 50 rows per run for now. No batching, rate limiting, or partial reruns needed. |
| Sources and destinations | Google Sheets and the project's persistent file storage only. Standalone: no superglue integration for now. |
| Writing to Google Sheets | Output columns are added next to the input rows. |
| Evals | Three kinds: **rule checks** (valid JSON, contains a number, under N words), an **LLM judge** scoring against a rubric written in plain language, and a **content check** against a given criterion, such as "does this answer the user's question?", which compares the output with its input row. Good and bad examples feed both the prompt (as few-shot examples) and the judge. |
| Runner here | Mock only: realistic-looking outputs, simulated delays, token counts and eval scores, and failures that can be triggered on purpose, so every screen state can be built and tested without spending tokens. |

## Feature scope

**First version**

- Workflows with versions; every run records the version it used.
- Source: a Google Sheet range or a file in storage. Each row is a record.
- Steps: model, prompt template with variables from the row and earlier steps, output format (text or a JSON schema), good and bad examples, reference files the model can use.
- Output: columns next to the input rows in the sheet, or a file in storage.
- Evals on each step and on the final output.
- **Try it on a few rows** from the step editor before saving, using the mock runner.
- Run history with a trace for every row: input, the filled-in prompt, raw output, parsed output, eval results, tokens, time, errors.
- Performance over time: eval pass rates and scores per workflow version.

**Later**

- Cost estimation (simple arithmetic at 50 rows).
- Schedules and other triggers (manual runs first).
- Comparing two prompts or two models on the same rows side by side (the chart components fit this).
- A human review step whose corrections become new good and bad examples.
- Templates and cloning; import and export of workflow definitions.
- Alerts when a run fails or eval scores drop.

**Not now**

- Branching workflows, non-LLM steps (SQL, Python), tool-using LLM steps, superglue integration, other sources.

## Rough object model

```
Workflow ── versions ──► WorkflowVersion
                           ├ source         (Google Sheet range | storage file)
                           ├ steps[]        (model, prompt template, output format,
                           │                 examples, reference files, evals)
                           ├ output         (sheet columns | storage file)
                           └ final evals
Run (version, trigger, status) ──► RowResult (trace per step, eval results, tokens, time, error)
```

## The formats

Defined with zod in `src/aiglue/`, tested in `tests/aiglue-format.test.ts`. The internal backend should mirror them.

- `workflow.ts`: the workflow definition (source, steps, output, evals) and the workflow record (draft, numbered saved versions, a revision for rejecting stale saves). Validation checks that every template refers only to input columns or earlier steps, that names and ids are unique, that output columns do not overwrite input columns, and that storage paths stay inside file storage.
- `template.ts`: `{{Column name}}`, `{{step_key}}` and `{{step_key.field}}`. A missing value is an error, never an empty string.
- `run.ts`: a run with a copy of the definition it ran, and per row a trace of every step (filled-in prompt, raw and parsed output, eval results, tokens, time, error). Validation enforces fail-fast: only the last row of a failed run can fail, and no step runs after a failed one. An eval that could not be scored is recorded with the outcome "error" and does not stop the run.
- `examples.ts`: four synthetic workflows (partner questions, feedback triage, support ticket labels, and escalated-case research that reads cases from a database and uses tools) and one failed run. They are also the templates offered for a new workflow.
- Sources are a Google Sheet, a file in storage, or a read-only query on a database connection (`databaseSourceSchema`, `isReadOnlyQuery`).
- `tools.ts`: tools a step's model may call for each row (`step.tools` as `server/tool`, capped by `maxToolCalls`). Servers (MCP servers or the backend's own) are configured on the backend by name, like connections, and listed by `listTools`. Tools that change data are skipped on try-outs. Each call is recorded on the step's trace (`toolCalls` in `run.ts`).
- `engine.ts`: runs a workflow over rows, with the model calls behind an `Executor` interface. It is the reference for how the backend's runner behaves, including the tool-call loop: the model answers or asks for tool calls, the engine makes them through a `ToolRunner` and asks again with the results. `output.ts` checks model output against a step's format and runs rule checks.
- `mock-executor.ts`: the mock model. Repeatable made-up answers built from the row's own text, simulated tokens and timings, optional delays, and failures that can be planned (model, connection, format, unreachable judge).
- `api.ts`: what the front end needs from the backend. [api-contract.md](api-contract.md) describes the HTTP routes, errors, revisions and run behaviour for the Python API.

## Current state of the repository

- Started from an earlier prototype app. Its domain screens were removed; what could be reused (shell, dialogs, menus, search, theme, charts, tokens) was kept and made generic.
- Stack: Next.js 16 (App Router; read `AGENTS.md`, because the APIs differ from older Next), React 19, TypeScript, Tailwind 4 plus plain CSS, zod 4. No backend, no database, no sign-in, no LLM calls.
- `src/aiglue/local-api.ts` implements `AiglueApi` in the browser: workflows, runs, files and simulated Google Sheets in `localStorage` (`aiglue.*` keys), the mock model, revision checks across tabs, cancellable runs, and backup and restore. `sample-data.ts` holds the synthetic sheets, files, database tables (support cases and monthly contacts), customer case histories and help articles. `mock-database.ts` answers simple SELECT queries over the tables; `mock-tools.ts` simulates three tool servers (case history, help article search, warehouse queries); the mock model calls a step's tools before it answers. In the app (not in tests, where `exampleHistory` is off) the feedback example also gets a run on each of `exampleHistoryDays`, made by the mock model with the clock set to that day, so Runs and Performance start with a history. The front end talks only to `AiglueApi`; `src/aiglue/backend.ts` picks the implementation from `NEXT_PUBLIC_AIGLUE_API_URL` (unset: this local one).
- Screens (`src/components/workflows/`): a workflow list and a Runs list; each workflow is a record with Overview (`overview.tsx`: until a run succeeds, a "Getting started" strip of build, try, save a version, run, with one action for the current stage; after that, one quiet line under the description (colour only on its icon) when something needs doing, such as a stopped run, a draft ahead of its version, no checks or a check passing under 60%; how runs are going with the latest runs; the steps, each opening its part of Build; versions, with what the draft changes since the last one from `draftChanges` in `editor-model.ts`), Build (the editor: source → steps → output → checks, as one numbered flow with an outline that follows the scroll and shows where the problems are; the step name and model sit in the step's heading; prompts highlight `{{names}}`, unknown ones in red, with an Insert bar for the names a step can use; rows per run sits with the source; errors read as plain sentences via `plainMessage` in `editor-model.ts`; a step's Tools part lists the servers' tools to tick, marks the ones that change data, and sets the most calls per row), Runs (a list with live progress, plain-language errors, pass rate and time taken, filtered to runs or try-outs; one run with its numbers, the error and a button to its row, check totals that filter the rows to those a check did not pass, and each row's trace in the side panel: filled-in prompts, each tool call with its input and what came back, outputs, what the model returned when a step failed, and check results; ↑ and ↓ step through rows, and `#/workflows/<id>/runs/<run>/rows/<n>` opens a run at one row, which is how Performance links to a failure) and Performance (pass rate on the last run with its change, runs, tokens and model time; checks passed per run with a line where each version starts; every check weakest first with its own trend, which opens its latest failures and their reasons in the side panel; versions side by side once there are several). Files lists storage, the simulated sheets and the simulated database tables. Settings has the theme, backup and restore, and adding the examples back.
- Behaviour: edits go into the draft, saved with Save changes; "Try on 3 rows" runs the draft and writes nothing; a real run uses the latest saved version. Leaving with unsaved edits asks first, including with the browser's Back button. A save that clashes with another tab is refused, with the choice to download your edits or discard them.
- Addresses: the page lives in the URL hash (`#/runs`, `#/files`, `#/workflows/<id>/build`, `#/workflows/<id>/runs/<run id>`, `…/runs/<run id>/rows/<row index>`; `src/ui/route.ts`). Workflow and run ids are UUIDs, so names never decide an address, so reloads, Back and Forward, and shared links work. A hash works under whatever path prefix Dash Enterprise serves the app from, with no server routes. Back away from unsaved edits puts the workflow's address back and asks; because a browser cannot cancel Back, that history entry now holds the workflow's address.
- Checks: `npm test`, `npm run lint`, `npx tsc --noEmit`, `npm run build`.
- Dev server: `npm run dev` on port 3000 (`.claude/launch.json` has a `next-dev` entry for the preview pane).

### Provisional choices in the local API

- When a real run stops on an error, the rows finished before it are written (open question 1). Changing it is one place in `local-api.ts`.
- A draft must be valid to save; Save is disabled while the editor shows problems.
- Model prices are left empty until the internal gateway's models are known, so there is no cost estimate yet.

## Kept from the earlier prototype

- **The Arc-style shell** (`src/components/shell/app.css`, markup in `workflows/app.tsx`): the window is a soft tinted frame; the sidebar sits on it without a border, with search, section tiles (Workflows, Runs, Files, Settings), then the workflows beneath like open tabs and a "+ New workflow" row. The page floats beside it in an inset panel. The sidebar collapses to an icon rail, and is always a rail below 720px.
- **Name and mark:** "aiglue", lowercase. The logo is a glue drop holding two linked nodes (`shell/aiglue-mark.tsx`, favicon `src/app/icon.svg`).
- **Look:** a blue-led palette (a strong blue on white and near-black ink, periwinkle tints, green, sunshine and coral for status) at a compact density: 13px type, a 44px page header bar (breadcrumbs, title, tabs and actions in one row, no big titles or subtitles), lists as flat tables, hairlines rather than cards, at most one box deep, thin scrollbars. Tokens for light and dark are in `shell/tokens.css`; shared classes in `shell/app.css`; workflow screens in `workflows/workflows.css`.
- **Page parts** (`workflows/parts.tsx`): `PageHeader`, `HeaderTabs`, `PageBody`, `Panel` (a flat titled section), `Button`, `Empty`, badges. Workflow pages put the content on the left and properties in a column on the right. `SidePanel` opens details in the page's right-hand column: a run's row traces, a check's failures on Performance, and on Build each step's optional parts (standing instructions, examples, reference files, checks), listed as rows under the step.
- **Reusable UI:** `shell/dialogs.tsx` (Modal), global search with Ctrl+K (`shell/search.tsx`, `src/ui/search.ts`, generic over what it finds), the theme switcher (`src/ui/theme.ts`), and the charts (`components/charts/`: `ChartFigure`, `TrendChart`, `BarsChart`).
- **Protections:** stale-write detection, guarded navigation, validated restore previews and a raw-data download for recovery. The server-backed version should keep these using server revisions.

## Still to replace

- **Browser storage** with the Python API. The client is ready: `src/aiglue/http-api.ts` implements `AiglueApi` over the routes in [api-contract.md](api-contract.md), checks workflows and runs against the formats, turns every error into an `ApiError` (a sign-in page served in place of data counts as `unauthenticated`), and polls active runs every 1.5 s while a screen listens. `tests/aiglue-http-api.test.ts` runs one set of contract tests against the local stand-in and against the client talking to `tests/dummy-server.ts`. Point the app at the Python API with `NEXT_PUBLIC_AIGLUE_API_URL` (see the README). Still open: backup and restore, the simulated sheets and file deletion exist only locally, and the contract has no routes for them.
## Constraints

- Keep real data, internal URLs and credentials out of this repository; use synthetic examples. The UI refers to connections by name only; credentials live in the internal backend's configuration.
- Sign-in, roles, audit logging and data-classification rules (which data may go to which model) are handled on the internal side, but the UI should leave room for them.

## Open questions

1. When a run stops on an error, are the rows finished before it written to the output, or is nothing written?
2. Which models will be available through the internal gateway, so the model picker and mock runner use realistic names?
3. Which file types in storage: CSV, JSON, plain text, PDF?
4. Manual runs only at first, or is a daily schedule needed in the first version?

## Suggested next steps

1. Answer the open questions above; none of them blocks the front end.
2. ~~Define the workflow definition format and the run and trace format in zod, with synthetic example workflows.~~ Done; see "The formats".
3. ~~Build the mock runner on top of the formats, and write down the API contract for the Python backend.~~ Done; see "The formats" and [api-contract.md](api-contract.md).
4. ~~Remove the legacy routes and the experiment domain.~~ Done.
5. ~~Build a local implementation of `AiglueApi` and the screens on the existing shell.~~ Done; see "Current state".
6. Try the screens with the people who will build workflows, and simplify what they stumble on.
7. On the internal side: the Python API, real Google Sheets and file storage, the model gateway, then an HTTP `AiglueApi` in place of the local one.
