# BidPilot: working notes for Claude Code

Commission and plan: `~/Projects/five-builds-studio/FIVE-BUILDS.md` (section 1) and `PLAN.md`. Design: `design/bidpilot/brief.md`, `prototype.html`, `design/REVIEW.md` items 1 to 3. API contract: `docs/API.md`.

## Domain invariants (tests enforce these; do not weaken them)

- A match is an approved fact only if a person approved it AND the assessment is `supports` AND the quote is verified AND the evidence does not expire before the due date AND the row is not ignored or deleted. One place decides this: `shape()` in `worker/domain.ts`. Exports read that result.
- An unsupported certification can be assigned but never approved. The server returns `422 not_approvable`.
- Only code verifies a quote (`worker/spans.ts`). A quote that is not found is stored as unverified, downgraded to `uncertain`, and never highlighted.
- A later version supersedes an earlier one; the earlier notice, document, page and requirement rows stay and stay readable. A deleted obligation cites the superseded original page.
- Reviewer wording and ignore flags survive reanalysis. Ignore is reversible and names who did it.
- Exports are immutable snapshots. CSV and the brief render from the snapshot.
- Every query is scoped by the session's `workspace_id`. Reader role cannot mutate. Every mutation checks `version` (409 on mismatch) and writes an audit event.
- Page text, fixture text, reviewer text and model output are untrusted. Zod on every body, 16 KB cap, React text rendering only. Never use `dangerouslySetInnerHTML`. No inline styles or scripts (CSP in `public/_headers`).
- Change marks come from code (`applyExtraction`): baseline is the latest earlier version that restates the solicitation; word overlap of 0.6 or more means `changed`; an answers-only amendment deletes nothing. Reanalysis updates rows in place and bumps `version`.
- Product-wide budget figures are never returned to a workspace session. Only `GET /api/admin/ledger` with `ADMIN_TOKEN` shows them.
- The model never approves: `worker/match.ts` does not write `review_status`. Evidence quotes are verified; unverified support becomes a gap; the expiry rule overrides the model.
- Live analysis is reachable only from a pilot workspace with the key bound. The public sample never calls the SDK. Uploads are pilot only, PDF signature and 2 MB checked on the server.
- Invite codes and share tokens are stored as SHA-256 hashes only.
- Recorded output is always labeled "Recorded example, not a live analysis". A missing key, timeout, refusal, truncation or malformed response ends a job as `failed`, never as a result.

## Run

`npm run preview` (build + local D1 + Worker on 8787), `npm test`, `npm run e2e`, `npm run typecheck`. Details in `README.md`.

## Source policy

- Migrations: add a new numbered file. Never edit an applied one.
- `worker/meter.ts` is the only module that may import the Anthropic SDK. Do not rewrite or duplicate `meter.ts`, `spans.ts`, `analyze.ts`, `lib.ts`.
- No ORM, state library, UI kit or CSS framework. Plain CSS with the brief's tokens; the paper is cool white, not cream.
- Fixtures are generated: edit `scripts/build-fixture.mjs`, run `npm run fixture`, commit both.
- The characters U+2014 and U+2015 must not appear anywhere (files, copy, commits). Build one from a code point if code needs it.
- No invented customers, logos, testimonials or performance numbers. All sample data stays visibly fictional.

## Budget boundary

- Hard cap for this product: 45 USD, in `migrations/0001_ledger.sql`. Smoke stage 2 USD. Nothing has been spent.
- Never export an API key into the shell or the Claude Code process. The key lives only in the Worker environment (`.dev.vars` locally, `wrangler secret` when deployed).
- The public demo never makes a paid call, with or without a key. Tests and CI are fixtures only.
- Do not deploy, push or create a remote without the owner asking.

## Release checklist

1. `npm run typecheck`, `npm test`, `npm run e2e` all green on Chromium and WebKit.
2. Open the screenshots in `evidence/` and read them: landing and dossier at 1440, 1024, 768 and 390.
3. Replace the placeholder `database_id` in `wrangler.jsonc`; apply migrations to a disposable D1 first.
4. Set `SESSION_SECRET` (and the API key only when live mode is being enabled) as secrets.
5. After deploy: check `/`, a refresh on `/dossier`, the demo journey, CSV, brief, a 404, and that no paid call happened.
6. Record the commit, migration state, URL and spend in `five-builds-studio/STATE.json`.
