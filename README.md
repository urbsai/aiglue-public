# aiglue

An internal tool for building LLM data transformation workflows. A workflow reads rows from a Google Sheet or a file, runs each row through a few model steps, checks the results, and writes new columns back next to the input. Admins and analysts build the workflows; the tool is meant to stay simple.

The production version runs on the company's Dash Enterprise server, with a Python API built internally. This repository holds the front end, the shared formats, and a local stand-in for the backend: everything runs in the browser, with a mock model and simulated sheets, so no LLM calls are made and nothing leaves the machine.

Read [docs/aiglue-direction.md](docs/aiglue-direction.md) for the decisions and scope, and [docs/api-contract.md](docs/api-contract.md) for what the Python API must provide.

## Run it

Install Node.js 22.13 or newer, then:

```bash
npm ci
npm run dev
```

Open http://localhost:3000. Four synthetic example workflows, two simulated sheets, two files and a small simulated database are added on first load; simulated tool servers (case history, help article search, warehouse queries) are always there. Use **Try on 3 rows** to run the draft without writing anything, save a version, then **Run** it.

## What is where

- `src/aiglue/`: the formats (zod), the run engine, the mock model, the API interface, `local-api.ts` (the browser stand-in for the backend), `http-api.ts` (the client for the real one) and `backend.ts` (which one the app uses).
- `src/components/workflows/`: the screens. A workflow is a record with Overview, Build, Runs and Performance tabs.
- `src/components/shell/` and `src/components/charts/`: the reusable shell, dialogs, menus, search and charts.
- `src/ui/`: theme and search logic shared by the components.

Everything is stored in this browser's `localStorage` under `aiglue.*` keys. Download a backup from Settings before clearing browser data or moving machines.

## Backend

By default the app uses the local stand-in. To use a server that follows [docs/api-contract.md](docs/api-contract.md), set `NEXT_PUBLIC_AIGLUE_API_URL` to its base URL, up to and including `/api`, when you build or start the dev server:

```bash
NEXT_PUBLIC_AIGLUE_API_URL=/aiglue/api npm run build
```

A path uses the app's own origin (the usual case on Dash Enterprise); a full `https://` address works if that server allows the app's origin. `local`, or leaving it unset, keeps the stand-in. The value is written into the build, so changing it needs a rebuild or a dev-server restart. On a real backend, Settings shows only Appearance, and Files hides the simulated sheets and the delete button, which the contract has no route for.

`tests/aiglue-http-api.test.ts` runs the same contract tests against the stand-in and against the HTTP client talking to `tests/dummy-server.ts`, a small server that puts the stand-in behind the contract's routes.

## Checks

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```

## Data

Keep real data, internal URLs and credentials out of this repository; use synthetic examples only. Workflows refer to connections by name; what a name means lives in the internal backend's configuration.
