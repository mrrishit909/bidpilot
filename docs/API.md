# BidPilot API

Same-origin JSON under `/api/*`, served by `worker/index.ts`. Written before the UI; the UI uses nothing else.

## Rules that hold for every endpoint

- **Auth.** A signed, httpOnly, `SameSite=Lax` cookie `bp_session` (HMAC-SHA-256, `worker/lib.ts`). Only `POST /api/demo/start` works without it. A missing, expired or tampered cookie gets `401 no_session`.
- **Workspace authorization.** The cookie names a workspace and a member. On every request the member row is read again from the database, so the role is the stored one, and every SQL statement is scoped by that `workspace_id`. A resource in another workspace is `404`, never `403`, so IDs do not leak.
- **Roles.** `owner` and `reviewer` may change things. `reader` gets `403 forbidden` on every mutation. No workspace role sees product-wide budget figures; those are behind the operator endpoint below.
- **Limits.** Request bodies over 16 KB get `413 too_large`. Bodies are validated with Zod; a bad body gets `400 bad_request` with `issues`. Lists are capped (50 or 100 rows). A non-GET request whose `Origin` host differs from the request host gets `403 cross_origin`. At most 400 demo workspaces exist at once (`503 demo_full`); each expires after 24 hours and is swept on the next demo start.
- **Error shape.** `{ "error": { "code": string, "message": string, ...extra } }`. Messages are safe to show to the user. Provider error text is never returned or stored.
- **Optimistic concurrency.** A mutation sends the `version` it last read. If the row has moved on: `409 version_conflict` with `current_version`, and nothing changes.
- **Idempotency.** Job and export creation take a client `idempotency_key` (8 to 64 characters of `A-Z a-z 0-9 _ -`), which becomes the row ID. Repeating the request returns the existing row with `reused: true`.
- **Audit.** Every mutation writes one `audit_events` row: time, actor, action, subject, detail.
- **Untrusted content.** Page text, fixture text, reviewer text and model output are data. They are stored and returned as strings and rendered by React as text. Nothing in them is executed or followed.
- **Responses** carry `Cache-Control: no-store`.

## Demo (public, no sign-up)

| Method and path | Role | Body | Success | Errors | Audit |
|---|---|---|---|---|---|
| `POST /api/demo/start` | none | `{ role?: "owner" \| "reviewer" \| "reader" }` | `201 { workspace_id, member, counts, expires_at }` and the cookie. Creates a new disposable workspace seeded from `fixtures/synthetic-case.json`. | `503 demo_full` | `demo.start` |
| `POST /api/demo/reset` | any, demo only | none | `200 { workspace_id, counts }`. Restores the fixture; all edits, jobs, exports and the log are removed. This is the one write a reader may make, because the workspace is the visitor's own disposable copy. | `403 not_demo` | `demo.reset` |
| `POST /api/demo/actor` | any, demo only | `{ member_id }` | `200 { member }` and a new cookie for that demo actor. | `404`, `403 not_demo` | `demo.actor` |

The seed (`seedDemo`) deletes the workspace's rows and reloads them, so running it twice gives the same result. It throws for any workspace whose `kind` is not `demo`.

## Reads (any role)

| Path | Returns |
|---|---|
| `GET /api/session` | `{ workspace, member, members[], analysis_mode: "recorded" \| "live", recorded_label }` |
| `GET /api/notices` | `{ opportunities[], awards[], refresh[] }`. Current notices only. Opportunities and historical awards are separate lists. `refresh[]` gives, per source, `last_ok_at`, `last_attempt_at`, `last_error`. |
| `GET /api/notices/:id` | `{ id, versions[], documents[], unreadable_pages[], jobs[], company, analysis_mode }`. `unreadable_pages[]` lists pages an analysis could not read (`document_id`, `page_no`, `filename`, `page_count`, `notice_version`); the dossier shows each as "could not be read, review it by hand". Every version with its due date, timezone, amendment number and summary, `is_current`, `requirement_count`, `recorded_available`. |
| `GET /api/notices/:id/versions/:v/requirements` | `{ notice_id, version, requirements[] }`. See "Requirement" below. |
| `GET /api/documents/:id/pages/:n` | One stored page: `{ document_id, filename, page_count, text_quality, notice_id, notice_version, amendment_number, posted_date, is_current, page_no, text, unreadable }`. |
| `GET /api/evidence` | `{ profile, items[] }`, each item with `used_by[]` (current requirements that cite it). |
| `GET /api/review` | `{ notice, awaiting[], gaps[], decided[] }` for the current version of the working notice. |
| `GET /api/audit` | `{ events[] }`, newest first, 50 at most. |
| `GET /api/usage` | `{ analysis_mode, live_available, jobs[], calls }`. The workspace's own runs and whether live analysis is available to it. No budget figures, for any role. |
| `GET /api/jobs/:id` | `{ job }` |
| `GET /api/exports` | `{ notice, exports[] }` with each snapshot's summary. |
| `GET /api/exports/:id` | `{ id, created_at, snapshot }` |
| `GET /api/exports/:id/csv` | `text/csv` attachment built from the stored snapshot. |

### Requirement

`id`, `version`, `obligation`, `reviewer_edit`, `quote`, `classification`, `change` (`unchanged`, `changed`, `new`, `deleted`), `responsible_party`, `deadline` (as written), `span` (`{ start, end }` into the page text, or `null` when the quote was not verified), `span_status`, `source` (`document_id`, `filename`, `page_no`, `page_count`, `text_quality`, `notice_version`), `supersedes` (the earlier-version row this one replaces, with its own document and page), `ignored`, `stale`, `provenance` (`origin`, `run_id`, `model`, `prompt_version`, `recorded`), `status` (`supported`, `gap`, `unassigned`, `not_assessed`, `deleted`), `match` (with its own `version`), `approvable`, `approval_blocked` (the reason, in words), `approved_fact`.

`approved_fact` is true only when a person approved the match AND the assessment is `supports` AND the quote is verified AND the evidence does not expire before the due date AND the row is neither ignored nor deleted.

## Mutations (owner or reviewer)

| Method and path | Body | Success | Errors | Audit |
|---|---|---|---|---|
| `PATCH /api/requirements/:id` | `{ version, reviewer_edit?: string(1..500) \| null, ignored?: boolean }` | `200 { requirement }` | `400`, `403`, `404`, `409` | `requirement.edit`, `requirement.ignore`, `requirement.restore` |
| `PUT /api/requirements/:id/assignment` | `{ version: match version, member_id: string \| null }` | `200 { requirement }` | `404` no match, `409`, `422 unknown_member` | `match.assign` |
| `POST /api/requirements/:id/review` | `{ version: match version, decision: "approved" \| "rejected" \| "proposed" }` | `200 { requirement }` | `404` no match, `409`, `422 not_approvable` with the reason | `match.approve`, `match.reject`, `match.reopen` |

Ignore is reversible and keeps the name of who ignored the row. Reviewer wording survives reanalysis.

## Analysis job

| Method and path | Body | Success | Errors | Audit |
|---|---|---|---|---|
| `POST /api/notices/:id/versions/:v/analyze` | `{ idempotency_key }` | `202 { job, reused: false }`, or `200 { job, reused: true }` for a repeated key or a run already in flight for that version | `403`, `404`, `422 no_recording` | `job.create` |
| `POST /api/jobs/:id/cancel` | none | `200 { job }` with status `cancelled` | `404`, `409 already_finished` | `job.cancel` |

Job states: `queued`, `running`, `reviewable`, `failed`, `cancelled`. The client polls `GET /api/jobs/:id`. `GET /api/notices/:id` lists recent jobs, so a refreshed page finds the job again.

`mode` is fixed when the job is created:

- `recorded`: no API key, or any demo workspace. The job replays `fixtures/recorded-extraction.json` through `applyExtraction`, the same verification a live result gets. If no recording exists for that version the request is refused with `422 no_recording`; nothing is invented.
- `live`: a pilot workspace with `ANTHROPIC_API_KEY` set. The job calls `meteredClaude` (the only module that touches the SDK) with `EXTRACT_SYSTEM` and `extractUser`. The public demo never reaches this branch.

A live job ends `failed` with a short code and is never shown as a result when the key is missing (`no_key`), the budget refuses (`cap_reached`, `kill_switch`, `stale_prices`, `prompt_too_large`, `ledger_unavailable`, `duplicate_run`), the call times out (`timeout`, 90 s), the model refuses (`refusal`), the output is cut off (`truncated`) or does not match the schema (`malformed`), or the provider errors (`provider_error`). A cancelled job does not apply its draft.

On `reviewable`, `job.result` holds `{ inserted, unverified, carried, changed, deleted, unreadable, run_id, model, prompt_version, unreadable_pages }`.

### How a run marks changes (`worker/analyze.ts`)

- **Baseline.** The latest earlier version that has obligations and restates the solicitation (`notices.restates_full_text = 1`). An answers-only amendment is skipped as a baseline and never implies deletions.
- **Unchanged.** The clause is the same sentence as a baseline clause: identical after normalization, ignoring case and punctuation at the ends; or a word-set overlap of 0.95 or more with the same number-bearing words on both sides. A pair whose numbers differ is never unchanged, however long the sentence.
- **Changed.** Marks are decided on the clause, not on the quote: for every verified row the whole sentence or sentences of the stored page around its span are taken (`clauseAround` in `worker/spans.ts`; a sentence ends at `.`, `!`, `?` or `;` before white space and a non-lower-case character, or at a blank line; a span that opens with a quotation mark starts its clause there). A longer or shorter quote of the same clause therefore gets the same mark. A row whose clause is not the same sentence as a baseline clause is paired with the unmatched baseline row it scores highest against, best first, each side once, when the score is 0.6 or more; the score is the word-set overlap (Jaccard, lower case, punctuation dropped) of the two clauses or of their best pair of sentences. The pair is `unchanged` if every sentence of the new clause stands word for word in the baseline version's pages, otherwise `changed` with `supersedes_id`. Text that stood in the baseline pages is never `new`, even when the earlier run drafted no row for it. The 0.6 threshold was set on synthetic text and two development runs; it is not validated on real solicitations.
- **New.** Anything left over.
- **Deleted.** A baseline obligation with no counterpart gets a `deleted` row in the new version that cites the original document and page.
- **Reanalysis.** An existing draft is updated in place: same ID, `version` plus one, reviewer wording, ignore flag and matches untouched. Drafts the new run did not produce are marked `stale`.
- **Repeated quotes.** A quote that occurs more than once on its page is verified; the first occurrence is highlighted and `span_count` holds the number of occurrences.
- **Whole words.** A span never starts or ends inside a word. A quote that stops mid-word (for example at a line-wrap hyphen) is extended to the word boundary in the stored text, and the stored quote is the page's wording of the extended span. It is extended, not rejected, because the extension only completes a word the page already has at that position.
- **Deadlines.** A deadline is a calendar date or a period counted in hours, days, weeks, months or years ("within 10 business days after notice of award"). A drafted deadline is kept only if it is one in that sense and its words are in the verified quote or elsewhere on the same page; if several phrases were joined with semicolons, the first that passes is kept. A phrase that only says when or where a duty applies ("with its proposal", "during installation"), hours of coverage, or a look-back window is not stored: the row carries `deadline_dropped: true` and `deadline_drop_reason` (`not_a_deadline` or `not_found`).
- **Conflicts.** The model may list `conflicts_with: [{ quote, reason }]` on an obligation, naming the other passage by its quote (positions in the list are not accepted: models miscount them). Code keeps a link only when that quote resolves to exactly one other obligation in the same answer, both quotes are verified, the two passages share a subject word, and the reason is non-empty; it is recorded on both rows as `conflicts: [{ id, reason }]` and shown in the dossier in words. Nothing is resolved.
- **Prompt escaping.** Every untrusted string in both prompts has `& < > "` written as entities, so page or evidence text cannot open or close a prompt tag. A quote the model copies in escaped form is verified after turning the entities back; stored text is never escaped.
- **Unreadable pages.** Pages the model lists are stored in `unreadable_pages`; the document's `text_quality` drops to `ocr_low`, or `unreadable` when every stored page is listed.

The seeded 43-row matrix carries change marks written in the fixture; it is not produced by this code path.

## Export

| Method and path | Body | Success | Errors | Audit |
|---|---|---|---|---|
| `POST /api/exports` | `{ idempotency_key, notice_id, version }` | `201 { id, created_at, reused: false }`, or `200` with `reused: true` | `403`, `404` | `export.create` |

An export is an immutable JSON snapshot taken at creation. The CSV and the printable brief (`/brief/:id`) are rendered from the snapshot, so later review decisions do not change an export that was already made.

In a snapshot a row is `approved_fact`, `open_gap`, `not_assessed`, `ignored` or `deleted`. Evidence is named only on `approved_fact` rows. A proposed, rejected, partial or unsupported match is an `open_gap`. CSV cells that start with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with a quote mark.

## Operator endpoint

| Method and path | Auth | Success | Errors |
|---|---|---|---|
| `GET /api/admin/ledger` | Header `X-Admin-Token` equal to the `ADMIN_TOKEN` secret. No session is used or accepted in its place. | `200 { budget: { cap_nano, settled_nano, reserved_nano, kill }, by_status[], recent[] (50 at most), key_configured }` | `404` when `ADMIN_TOKEN` is not set (the endpoint is off), `401 bad_token` |

Read-only. It is the only place the product-wide spend ledger is exposed. It is not linked from the app.

| Method and path | Auth | Body | Success | Errors |
|---|---|---|---|---|
| `POST /api/admin/eval` | Same header as the ledger route; 404 when `ADMIN_TOKEN` is unset | `{ run_id, model, input: { extract: { pages[] }, match?: { response_due, evidence_file[], requirements[] }, notice?: { response_due_tz } } }`, at most 64 KB. `extract` and `match` are the objects of an evaluation case as they are; other keys in them are ignored | `200 { ok: true, output, raw, checks, model, prompt_version, prompt_versions, cost_nano, latency_ms }`. A model-side failure is `200 { ok: false, step, reason, detail, cost_nano }`; for `malformed`, `detail` names the schema paths and rule codes that failed (never model text) | `400`, `401`, `402 { error: { code } }` when the paid call is refused (`no_key`, `stale_prices`, `unknown_model`, `prompt_too_large`, `cap_reached`, `kill_switch`, `ledger_unavailable`, `duplicate_run`), `413`, `502` when the provider call does not complete |

It runs one labeled case through the same two metered calls a live job makes (same system prompts, builders, schemas and output allowances) with purpose `eval`, ledger run IDs `run_id` and `run_id:match`, and then the same checks (`checkExtraction`, `judgeAssessment`). `output` is `{ extraction, matching, usage, latency_ms }` after those checks (each obligation also carries `span_start`, `span_end` and `clause`, the text change detection compares); `raw` is what the model returned. If the matching call fails after the extraction succeeded, the response still carries the checked extraction: `{ ok: false, step: "match", reason, cost_nano, output: { extraction, matching: { assessments: [] }, matching_error }, raw }`, and the 402 and 502 errors at that step carry the same `output` inside `error`. It reads and writes no workspace data; only the ledger changes. A repeated `run_id` is refused, so a retry cannot spend twice.

## Pilot sign-in

| Method and path | Auth | Body | Success | Errors | Audit |
|---|---|---|---|---|---|
| `POST /api/login` | none | `{ workspace_id, invite_code }` | `200 { workspace_id, member }` and a 7-day cookie | `401 bad_login` (same answer for an unknown workspace and a wrong code), `429 rate_limited` after 5 attempts per address and workspace in 15 minutes | `auth.login` |
| `POST /api/logout` | none | none | `200`, cookie cleared | | |

Invite codes are stored as SHA-256 hashes and compared without an early exit. A pilot workspace is created by the operator with `node scripts/create-pilot.mjs "Workspace" "Owner" [--remote]`, which prints the code once. Demo workspaces have no invite codes.

## Live analysis availability

`GET /api/session` and `GET /api/usage` carry `live: { available, reason, message }`. `reason` is `demo`, `no_key`, `stale_prices`, `kill_switch`, `cap_reached` or `ledger_unavailable`. For a pilot workspace `POST .../analyze` returns `422 live_unavailable` with that reason and message before any job is created, and `422 unreadable_document` when the version has no readable page text. The public sample is always `recorded`, whatever is bound.

A job has two steps. Extraction is as described above. Matching then picks at most three candidate evidence items per verified requirement by keyword overlap in code and makes one metered call (`match-v3`); the prompt states when offers are due and tells the model, per item, whether it is `valid`, `expired` or `unknown` on that date (worked out in code; `valid_to` counts through the end of that day), and each answer is checked: an item of a kind that lapses whose own text says it expired, lapsed or was not renewed becomes `does_not_support`, an evidence ID outside the candidates is dropped, the evidence quote is verified against what the model was shown (the item's body, title or holder; `evidence_quote_status` is `verified`, `verified:title`, `verified:holder` or `verified:shown`), a certification, clearance or insurance item with no validity date is `partial` at most and cannot be approved as support, a claim of `supports` or `partial` whose quote is not found becomes a `gap`, and evidence that expires before the due date becomes `does_not_support` by rule. Matches a person has decided are left alone. `review_status` is never written by this code. If matching fails, the job is still `reviewable` and `job.result.matching_error` holds the code. Recorded mode replays `fixtures/recorded-matching.json` through the same checks.

## Uploads (pilot workspace, owner or reviewer)

| Method and path | Body | Success | Errors | Audit |
|---|---|---|---|---|
| `POST /api/documents?filename=&title=&notice_id=` | The PDF bytes, at most 2 MB. `title` for a new solicitation, or `notice_id` to add the file as the next version of an existing one. | `201 { document_id, notice_id, version, reused: false }`; the same file again returns `200` with `reused: true` | `400 empty_file`, `400 bad_request`, `403 pilot_only`, `413 too_large`, `415 not_pdf` (the file must start with the PDF signature), `422 quota` (25 documents) | `document.upload` |
| `PUT /api/documents/:id/pages` | `{ pages: [{ page_no, text }] }`, at most 500 pages and 3 MB, text extracted in the browser | `200 { page_count, text_quality, unreadable_pages[] }` | `404`, `409 already_stored` | `document.pages` |
| `GET /api/documents/:id/file` | | The stored PDF, reassembled from `file_chunks` (512 KB rows) | `404` | |
| `POST /api/evidence` | `{ kind, title, holder?, body, valid_from_date?, valid_to_date? }` | `201 { id }` | `403 pilot_only`, `422 quota` (200 items) | `evidence.add` |

A document is stored as `unreadable` until its page text arrives. A page with fewer than 20 letters or digits is flagged in `unreadable_pages`; a document where every page is like that stays `unreadable`, is held for manual review and is not sent for analysis.

## Share link

| Method and path | Auth | Success | Errors | Audit |
|---|---|---|---|---|
| `POST /api/exports/:id/share` | owner or reviewer of that workspace | `201 { token, path, expires_at }`. Body `{ expires_in_days: 1..30 }`, default 7. The token (32 random bytes) is returned once; its SHA-256 hash is stored. A new link replaces the old one. | `403`, `404` | `export.share` |
| `DELETE /api/exports/:id/share` | owner or reviewer of that workspace | `200 { revoked: true }` | `403`, `404` | `export.unshare` |
| `GET /api/shared/:token` | none | `200 { id, created_at, expires_at, snapshot }` | `404` unknown token, `410 expired`, `410 revoked`, `429` | |

## Pilot interest

`POST /api/pilot-interest` with `{ email, organisation?, note?, consent: true }` stores one row in `pilot_interest`. `201 { ok: true }`; `400` without consent or a valid email; `429` after 5 per address per hour or 300 per day in total. No route reads the table back.

## Indexing

Every `/api/*` response and every app route except `/` and `/pricing` sends `X-Robots-Tag: noindex`. `public/robots.txt` says the same.

## Not built yet

SAM.gov and USAspending refresh, editing or deleting evidence and documents, inviting more members from the UI, retention controls, OCR for scanned pages, an outline draft.
