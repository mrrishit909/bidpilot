# Testing

All suites run on fixtures. None needs an API key, and none can reach the Anthropic API: the SDK is mocked where live paths are tested, and CI has no secrets.

| Command | What runs | Count at this commit |
|---|---|---|
| `npm run typecheck` | `tsc --noEmit` over `worker/`, `src/`, `e2e/` | |
| `npm test` | Vitest, in Node, with `node:sqlite` standing in for D1 and the real migrations | 62 tests in 6 files |
| `npm run e2e` | Playwright against the production build served by the Worker on port 8797 with local D1; Chromium and WebKit | 30 pass (Chromium 11 journey + 8 screenshot specs, WebKit 11 journey), 8 skipped by design |
| `node scripts/scale.mjs` | Local query timing on a throwaway database; prints `evidence/scale.md` | |

`npm run e2e` also rewrites the screenshots and PDFs in `evidence/`. CI (`.github/workflows/ci.yml`) runs typecheck, unit tests, build and the Chromium e2e.

## What the acceptance tests prove

| Acceptance case | Test | It proves |
|---|---|---|
| A changed deadline supersedes the original and both stay viewable | `worker/api.test.ts` "the deadline changed by Amendment 0002 supersedes the original..."; e2e demo journey | Version 3 is current with the December 18 date, versions 1 and 2 keep December 11, the current row links to the row it supersedes, and the original page still opens with the old sentence marked |
| A reference from an earlier version opens the right document version and page | `worker/api.test.ts` "a requirement reference from an earlier version..."; e2e (R-41) | A deleted obligation in the current matrix cites the original document, page 12 of 60, and its stored offsets select the quote there; the same page number in the current version holds different text |
| An unsupported certification never appears as an approved fact | `worker/api.test.ts` "an unsupported certification never appears..."; `worker/pilot.test.ts` share-link test; e2e CSV and shared-page checks | Approval of R-12 is refused (422); even a row forced to `approved` in storage is exported as an open gap; a proposed match is not a fact; the CSV and the public shared copy say "Open gap" |

## What the other tests prove

- **Ledger** (`worker/core.test.ts`): ten concurrent reservations near the cap admit only what fits; a repeated run ID never reserves twice; settle, release and unknown behave as documented; the kill switch and stale prices refuse.
- **Quote verification** (`worker/core.test.ts`): quotes are found across line wraps, curly quotes and dashes with offsets into the original text; invented, too-short and ambiguous quotes are rejected.
- **Pipeline** (`worker/analyze.test.ts`): unverified quotes are downgraded; reviewer wording survives reanalysis; changed, deleted and new are detected; an answers-only amendment deletes nothing; rows are updated in place; unreadable pages are stored.
- **Evaluator findings** (`worker/pipeline.test.ts`): a page cannot close its prompt wrapper and an embedded instruction stays content; escaped quotes still verify and are stored unescaped; a deadline not on the page is dropped and flagged; conflicts are validated and recorded on both rows; a repeated quote verifies at its first occurrence; near-identical wording is unchanged but a moved number never is; the matching prompt carries the due date; evidence quotes verify against body, title or holder; an undated certification or insurance item is partial at most and cannot be approved.
- **API** (`worker/api.test.ts`): cookie flags, seed idempotency and its refusal on a non-demo workspace, workspace isolation, reader denied on every mutation, 409 on a stale version, an audit event per mutation, body validation and size cap, CSV formula neutralising, the recorded job run once per idempotency key, cancel, the operator ledger endpoint.
- **Pilot and live** (`worker/pilot.test.ts`, SDK mocked): sign-in and its rate cap; upload signature, size, chunking and text-quality flags; share links (expired 410, revoked 410, other workspace 404); pilot interest; live success, refusal, truncation, malformed output, timeout (ledger row `unknown`), cap reached; the expiry rule overriding the model; nothing approved by the model; the demo never calling the SDK with a key bound.
- **Diff** (`src/diff.test.ts`): the diff rebuilds both inputs; the landing clause is cut from the stored page text; the four changes are derived.
- **Browser** (`e2e/journey.spec.ts`): the demo journey end to end including refresh midway, CSV reopened and the share link; recorded analysis; reader role and reset; keyboard grid; phone sheet with focus return and three rows in the first viewport; five rows at 1024x768; pilot sign-in and a real PDF through pdf.js; pricing form; walkthrough by keyboard with no further requests; 404 status; axe with no WCAG A or AA violations on six screens.

## Not tested

A real model call. Real devices. Screen readers. Firefox. The deploy script. D1 itself (tests use `node:sqlite`; the e2e uses wrangler's local D1). Load beyond the local scale note.
