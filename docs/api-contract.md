# aiglue API contract

What the front end expects from the Python API on Dash Enterprise. Written 8 December 2026 alongside the formats in `src/aiglue/`; read [aiglue-direction.md](aiglue-direction.md) first.

The TypeScript side of this contract is `src/aiglue/api.ts` (`AiglueApi`). The data formats are `src/aiglue/workflow.ts` (workflows) and `src/aiglue/run.ts` (runs). The reference for how a run behaves is `src/aiglue/engine.ts`; `src/aiglue/output.ts` holds the output parsing and rule checks to port. Where this document and the code disagree, the code and its tests win; fix the document.

## Conventions

- **Paths** are relative to the app's own prefix on Dash Enterprise (`<prefix>/api/...`). The front end never calls a root `/api`.
- **JSON** in and out, UTF-8. Timestamps are ISO 8601 in UTC (`2026-12-08T09:00:00.000Z`).
- **Sign-in:** every route, file downloads included, requires a signed-in user, taken from Dash Enterprise's sign-in on the server. The front end never sends a user name. Roles (who can edit, who can only view) are decided on the server.
- **Validation happens on the server.** Port the zod schemas, including the cross-checks in `checkDefinition` and the run checks, and reject anything that does not pass. Client checks are only for faster feedback.
- **Ids.** The server makes workflow and run ids as random UUIDs (version 4), never from names: two workflows can share a name, and a rename must not change the address. The front end treats ids as opaque and puts them in its URLs (`#/workflows/<id>/runs/<run id>`). Ids inside a definition (steps, checks, examples) are made by the front end and only need to be unique within the workflow.
- **No credentials in workflows.** A workflow names a connection (`team-sheets`); the backend's configuration holds what the name means.

## Errors

Every error is JSON in this shape, with a matching HTTP status:

```json
{ "code": "conflict", "message": "The workflow changed since you opened it.", "currentRevision": 7 }
```

| Code | Status | When |
|---|---|---|
| `unauthenticated` | 401 | No signed-in user, or the session expired. |
| `forbidden` | 403 | Signed in, but not allowed to do this. |
| `not_found` | 404 | No such workflow, run or file. Unknown API routes also return this as JSON, never as an HTML page. |
| `validation` | 422 | The body does not pass validation. `issues` lists `{ path, message }`, the same shape zod uses, so the editor can point at the field. |
| `conflict` | 409 | The `revision` sent is not the current one. `currentRevision` says what it is now. Nothing was written. |
| `run_in_progress` | 409 | The workflow already has a queued or running manual or scheduled run. |
| `source_unavailable` | 502 | The sheet or file could not be read (missing, no access, connection down). |
| `internal` | 500 | Anything else. The message is safe to show; details go to the server log. |

## Revisions

Every workflow has a `revision` that goes up by one on every write. Writes send the revision they started from. If it is not the current one, the write is rejected with `conflict` and nothing changes. The front end then keeps the user's edits as a draft and offers to reload. Check and write under one lock or transaction, so two writers cannot both pass the check.

## Routes

### Workflows

| Method and path | Body | Returns |
|---|---|---|
| `GET /api/workflows` | | `WorkflowSummary[]`, most recently updated first |
| `POST /api/workflows` | `{ name, description?, draft }` | `Workflow`, 201. The server sets `id`, timestamps and `revision: 0`. |
| `GET /api/workflows/{id}` | | `Workflow` |
| `PUT /api/workflows/{id}/draft` | `{ revision, name?, description?, draft }` | `Workflow` with the next revision |
| `POST /api/workflows/{id}/versions` | `{ revision, note? }` | `Workflow`. Copies the draft into the next numbered version. |
| `DELETE /api/workflows/{id}?revision=N` | | 204. Its runs are kept for the record. |

### Runs

| Method and path | Body | Returns |
|---|---|---|
| `POST /api/workflows/{id}/runs` | `{ version, trigger, rowLimit? }` | `Run` with status `queued`, 202 |
| `GET /api/runs?workflowId=&limit=` | | `RunSummary[]`, newest first |
| `GET /api/runs/{id}` | | `Run`. The front end polls this every second or two while the run is queued or running. |
| `POST /api/runs/{id}/cancel` | | `Run`. Cancelling a finished run returns it unchanged. |

- `version` is a saved version number, or `"draft"` for a try run only.
- `trigger` is `manual` or `try`. Scheduled runs are started by the server with `trigger: "schedule"`.
- **Try runs** read at most `rowLimit` rows (default 3) and **never write output**. Any number can run at once.
- **Manual and scheduled runs**: at most one queued or running per workflow, otherwise `run_in_progress`. This keeps two runs from writing to the same sheet.

### Sources, files and models

| Method and path | Body | Returns |
|---|---|---|
| `POST /api/sources/preview` | `{ source, limit?, outputColumns? }` | `SourcePreview`: every column found, the first rows, the row count, and the rows still to do when `skipDone` is on (counted against `outputColumns`) |
| `GET /api/connections` | | `Connection[]` |
| `GET /api/files?prefix=` | | `StorageFile[]` |
| `PUT /api/files/{path}?overwrite=true` | the file's bytes | `StorageFile`. Without `overwrite`, an existing file is a `conflict`. |
| `GET /api/files/{path}` | | The file's bytes |
| `GET /api/models` | | `ModelInfo[]`, with prices per million tokens when known (for cost estimates later) |
| `GET /api/tools` | | `ToolServer[]`: the tool servers steps can use, each with its tools, their inputs and whether they only read or also change data (`effect`). Shape in `src/aiglue/tools.ts`. |

File paths stay inside file storage: reject absolute paths and `..`, as `storagePath` in `workflow.ts` does.

### Database sources

A source with `kind: "database"` names a database connection (a `Connection` with `kind: "database"`) and one query. Run it with a read-only account, and reject anything but a single `SELECT` or `WITH` statement (`isReadOnlyQuery` in `workflow.ts` is the client's check). The query's result is the rows, in its order; `sourceRow` is the row's position in the result, from 1. `previewSource` runs the query and returns its columns and first rows. A query that fails is `source_unavailable`, with the database's message when it is safe to show.

### Tools

A step lists the tools its model may call as `server/tool` (`tools`) and caps the calls per row (`maxToolCalls`, default 5). Tool servers are MCP servers or the backend's own, configured on the backend by name like connections; workflows never hold credentials. `startRun` rejects a definition that names a tool the server does not offer with `validation`.

## How a run behaves

`engine.ts` is the reference; the backend runner does the same:

1. **Read the source.** Take the rows in order. With `skipDone`, skip rows whose output columns are already filled in. Take at most `maxRows` (or `rowLimit` for a try run). Each row's values are text; a missing cell is an empty string. If the source cannot be read, the run fails with a `source` error and no rows.
2. **Process row by row.** Each row goes through every step before the next row starts. Each step:
   - fills in the instructions and prompt from the row and earlier steps' output;
   - calls the model (see below). While the model asks for tool calls, make them, record each on the step (`toolCalls`: tool, input, output or error, time) and call the model again with the results. More calls than `maxToolCalls` for one row is a `model` error. A tool that fails is not a run error: record the error and tell the model, which carries on. A tool with `effect: "write"` is never called on a try run: record it as `skipped` and tell the model it was not run;
   - checks the output against the step's format with `parseStepOutput`. Output that does not match is a `format` error;
   - runs the step's evals.
3. **Stop at the first real error:** `source`, `model`, `connection`, `format`, `output` or `internal`. The failing row is the last one recorded, with the steps up to and including the failed one. Later rows and steps never run. There are no automatic retries.
4. **Evals never stop a run.** A failed eval is recorded. A judge that cannot be reached, or that returns no usable answer, is recorded with the outcome `error`.
5. **After each row:** run the workflow-level evals, then fill in the output columns. That row's `output` is what gets written.
6. **Write the output** for manual and scheduled runs, never for try runs. A failure to write is an `output` error.
7. **Save the run** as it progresses, so `GET /api/runs/{id}` shows rows as they finish. A run must pass `runSchema` at every point it is saved.
8. **Cancelling** stops before the next model call. A row cut short is dropped, so the run only holds complete rows.

### Model calls

A step's call carries what `StepRequest` in `engine.ts` holds:

- the filled-in instructions (as the system prompt) and prompt;
- the step's good examples, as example inputs and outputs;
- the contents of its reference files;
- the step's tools, with their descriptions and inputs, and the results of the calls made so far;
- for structured output, the field list. Ask for a single JSON object with those fields, using the gateway's structured-output support if it has any. `parseStepOutput` accepts a JSON object, optionally inside a Markdown code fence.

A judge call carries the filled-in subject and the rubric (`judge`) or criterion (`criterion`), plus the step's good and bad examples with their notes. A judge returns a score from 1 to 5; a criterion check returns yes or no. Both return a short reason. Record tokens for both kinds of call.

## Storage

A suggested layout in persistent file storage:

```
aiglue/workflows/{workflowId}.json        aiglue-workflow format
aiglue/runs/{workflowId}/{runId}.json     aiglue-run format
files/...                                  user files: inputs, outputs, reference documents
```

Write each file to a temporary name and rename it into place, so a crash never leaves half a file. Hold a lock per workflow while checking and bumping its revision.

## Open

- When a run stops on an error, are the rows finished before it written to the output, or is nothing written? Until this is decided, the runner can write after each row (finished rows are kept) or at the end (all or nothing).
- Schedules: whether the first version needs them, and how they are configured.
