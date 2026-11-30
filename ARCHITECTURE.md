# Architecture

One Cloudflare Worker serves a static React build and same-origin `/api/*` routes backed by one D1 database. No ORM, no state library, no UI kit. Endpoint contract: `docs/API.md`.

```
browser (React, src/)  --same-origin fetch-->  Worker (Hono, worker/index.ts)  -->  D1 (migrations/)
        |                                              |
        | pdf.js, only on upload                       +--> worker/meter.ts --> Anthropic API (pilot workspaces only)
        +--> /walkthrough/ (one static file)
```

## Data flow

1. **Documents in.** The demo seeds `fixtures/synthetic-case.json` into a new disposable workspace. A pilot uploads a PDF: the browser reads its text with pdf.js, the Worker checks the file signature and size, stores the bytes in `file_chunks` and the text in `pages`, and flags pages with no readable text.
2. **Extraction.** A job (`jobs` table: queued, running, reviewable, failed, cancelled) produces obligations with a document ID, page and verbatim quote. In the demo the job replays `fixtures/recorded-extraction.json`; in a pilot workspace with a key it calls the model.
3. **Verification.** `applyExtraction` (`worker/analyze.ts`) checks every quote against the stored page text (`worker/spans.ts`), stores offsets for the highlight, and marks what changed against the latest earlier full version.
4. **Matching.** `worker/match.ts` picks at most three candidate evidence items per requirement by keyword overlap, takes the model's assessment, verifies the evidence quote, and applies the expiry rule.
5. **Review.** People edit wording, ignore, assign and approve. Every mutation checks a row version and writes `audit_events`.
6. **Export.** A snapshot of the matrix is stored in `exports`. CSV, the printable brief and the share link all render from the snapshot.

## What the model may do and what only code does

| The model proposes | Code decides |
|---|---|
| Obligations, with a quote, class and deadline as written | Whether the quote is on the page (`verifySpan`). A quote that is not found is stored unverified, downgraded to `uncertain`, never highlighted, never approvable |
| An assessment of one requirement against candidates it was given | Which candidates it is given; rejecting an evidence ID outside them; verifying the evidence quote; turning unverified "support" into a gap |
| A rationale in words | The expiry rule: evidence that ends before the due date cannot support a requirement |
| | Change marks (unchanged, changed, new, deleted) and which version supersedes which |
| | Approval. `review_status` is written only by the review endpoint, on a person's request, and only when `shape()` in `worker/domain.ts` says the row is approvable |
| | What an export calls a fact |

Page text, evidence text, reviewer text and model output are all treated as untrusted content. The prompts say so, and nothing in them is executed: text is stored as strings and rendered by React as text.

## The ledger

`worker/meter.ts` is the only module that imports the Anthropic SDK. Amounts are integer nano-USD.

1. Count the prompt's tokens (free endpoint). Refuse if the key is missing, the price table is older than 45 days, the model is unknown or the prompt is too large.
2. Reserve the worst case (counted input plus the whole output allowance) in one SQL statement that succeeds only if `settled + reserved + this <= cap` and the kill switch is off. Concurrent requests cannot both pass.
3. Call the API with no automatic retries and a 60 second timeout.
4. Settle from the response's usage. A 4xx releases the reservation. A timeout or dropped connection leaves the row `unknown` and keeps the reservation until a person reconciles it.

The cap for this product is 45 USD (`migrations/0001_ledger.sql`). The public demo never reaches this module: `mode()` in `worker/index.ts` returns `recorded` for every demo workspace whatever is bound. Budget figures are served only by `GET /api/admin/ledger` behind `ADMIN_TOKEN`.

## Tenancy and sessions

Every table row carries `workspace_id` and every query filters on the session's workspace. The session is a signed, httpOnly, SameSite=Lax cookie; the member's role is re-read from the database on each request. Demo workspaces expire after 24 hours and are swept on the next demo start. Invite codes and share tokens are stored as SHA-256 hashes.

## Files

| Path | Holds |
|---|---|
| `worker/index.ts` | Routes, session gate, rate limits, uploads, share links |
| `worker/domain.ts` | Demo seed, the requirement view (`shape`), export snapshot, job runner |
| `worker/analyze.ts`, `worker/match.ts`, `worker/spans.ts` | Extraction pipeline, evidence matching, quote verification |
| `worker/meter.ts`, `worker/lib.ts` | Ledger and metered call; D1 adapter, session signing, CSV |
| `src/` | Landing, dossier, evidence, review, export, usage, pricing, sign-in; `pdf.ts` is loaded only on upload |
| `migrations/` | Five numbered migrations; applied ones are never edited |
