# BidPilot

A workspace for a small IT services contractor deciding whether to keep staff on a bid after an amendment lands. It lists every obligation in a solicitation with the page it came from, marks what an amendment changed, added or deleted, shows whether the company file supports each one, and exports a reviewed compliance matrix and a printable bid brief. It never submits an offer.

This build is a thin working journey in **fixture mode**. All data is synthetic: the agency, the solicitation, the vendor and every person named are fictional.

## Quick start (demo mode, no accounts, no API key)

Needs Node 24 or later.

```
npm install
npm run preview        # builds, applies local D1 migrations, serves http://localhost:8787
```

Open http://localhost:8787, press "Show what Amendment 0002 changed", then open the sample dossier. `npm run dev` does the same with a rebuild on change. The first run creates `.dev.vars` with a random local `SESSION_SECRET`; see `.env.example` for the variable names.

| Command | What it does |
|---|---|
| `npm run dev` | Vite build in watch mode plus `wrangler dev` with local D1 on port 8787 |
| `npm run build` | Static frontend to `dist/` |
| `npm run preview` | Production build served by the Worker locally |
| `npm run migrate:local` | Applies `migrations/` to the local D1 |
| `npm run seed` | Against a running local server: starts a demo workspace, resets it, checks both seeds match |
| `npm run fixture` | Regenerates `fixtures/synthetic-case.json` from `scripts/build-fixture.mjs` |
| `npm test` | Vitest: ledger, span check, pipeline, API, diff |
| `npm run e2e` | Playwright on Chromium and WebKit against the built app; also writes `evidence/*.png` |
| `npm run typecheck` | `tsc --noEmit` |

## What is fixture and what is live

| Part | In this build |
|---|---|
| Solicitation, amendments, page text, evidence library, people | Fixture. Hand-written synthetic case in `fixtures/synthetic-case.json`. |
| The 43-row matrix and its evidence assessments | Fixture. Written by hand to stand in for model output, and labeled "Recorded example, not a live analysis" on screen. |
| Analysis of Amendment 0001 | Recorded. `fixtures/recorded-extraction.json` was written by hand in the model's output format and is replayed through the real pipeline. It includes one quote that is not on the page and a page with an embedded instruction. |
| Quote verification, highlight offsets | Real. Computed by `worker/spans.ts` at seed time and on every analysis; the fixture cannot mark its own quotes as verified. |
| Amendment diff and the list of changes on the landing page | Real. Computed in the browser from the two clause texts (`src/diff.ts`). |
| Approval rules, role checks, optimistic concurrency, audit log, export snapshots, CSV | Real, in `worker/`, stored in D1. |
| Pilot sign-in, PDF upload, evidence entry, share links, pricing page with a pilot-interest form | Real, in `worker/` and `src/`. A pilot workspace is created with `npm run create-pilot -- "Workspace" "Owner"`. PDF text is read in the browser with pdf.js, loaded only when a file is chosen. |
| Evidence matching | Real pipeline (`worker/match.ts`); in the sample it replays `fixtures/recorded-matching.json`, written by hand. |
| Claude API call | Written and tested against a mocked SDK only. `worker/meter.ts` is the only module that calls the SDK. It runs only for a pilot workspace with `ANTHROPIC_API_KEY` set. No call has been made and nothing has been spent. |
| SAM.gov and USAspending refresh | Not built. The source list shows "not connected", plus one synthetic failed refresh so the failure state can be seen. |
| OCR, evidence editing, member invites from the UI, deployment | Not built. |
| CI | `.github/workflows/ci.yml`: typecheck, unit tests, build, Chromium journey. Fixtures only, no secrets. Not yet run on GitHub: nothing has been pushed. |

To enable live mode later: create a pilot workspace, set `ANTHROPIC_API_KEY` and `SESSION_SECRET` with `wrangler secret put`, confirm the model IDs and prices in `worker/meter.ts`, and run one smoke call inside the smoke budget. The public demo stays recorded either way.

## Layout

```
worker/      Hono API: index.ts (routes), domain.ts (seed, views, export, job), analyze.ts, spans.ts, meter.ts, lib.ts
src/         React frontend, plain CSS, no UI kit
fixtures/    Synthetic case and recorded extraction
migrations/  Numbered D1 migrations
e2e/         Playwright journey and screenshots
docs/API.md  Endpoint contract
```

Fonts: Spectral and Source Sans 3, Latin subsets, self-hosted under the SIL Open Font License (`public/fonts/OFL.txt`). The app makes no third-party requests.

## Claude Code skill: review an amended clause

The repo is also a Claude Code plugin with one skill, `review-amended-clause`. Given two versions of a clause and a company evidence list, it reports what changed, which obligations are new, changed or deleted, and which lack evidence, quoting every source verbatim. It runs inside Claude Code, needs no API key, and does not call the BidPilot server.

Install:

```
/plugin install bidpilot --marketplace mrrishit909/bidpilot
```

Or clone the repo and open it in Claude Code: the skill in `.claude/skills/` is picked up as a project skill.

Try it on the synthetic example:

```
/review-amended-clause examples/amended-clause/original.txt examples/amended-clause/amended.txt examples/amended-clause/evidence.md
```

`examples/amended-clause/expected-review.md` is the hand-checked review that input should produce. The helper `diff.mjs` marks the word-level difference and checks that a quote is verbatim; it has no dependencies.

## Walkthrough

`/walkthrough/` is a two-minute, four-step page with synthetic data: no sign-in, no API call. Its single source is `walkthrough/standalone.html`, which also works opened straight from disk. `walkthrough/ARTIFACT_PROMPT.md` holds a prompt that recreates it as a Claude.ai Artifact.

## More documentation

`ARCHITECTURE.md` (data flow, model and code boundary, ledger), `docs/API.md`, `DATA_SOURCES.md`, `TESTING.md`, `LIMITATIONS.md`, `DEPLOYMENT.md` (deploy script, rollback, data deletion), `VISUAL_DESIGN.md`, `MOTION_SYSTEM.md`, `CASE_STUDY.md` (draft), `evidence/lighthouse.md` and `evidence/scale.md` (lab and local measurements). Example output of the demo: `examples/bid-matrix-NRTA-SYN-26-0042.csv` and `examples/bid-brief-NRTA-SYN-26-0042.pdf`.
