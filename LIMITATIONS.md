# Limitations

Stated plainly, as of this commit.

## Fixture only

- The 43-row sample matrix, its evidence assessments and its change marks are written by hand in `fixtures/synthetic-case.json`. They stand in for model output and are labeled "Recorded example, not a live analysis".
- The recorded extraction and the recorded matching are hand-written files in the model's output format. They do go through the real verification code.
- No real solicitation has been analysed. The sample is one fictional solicitation with two amendments.

## Written but never exercised for real

- **The Claude API call.** `worker/meter.ts` and the two prompts have only run against a mocked SDK. No request has been sent, nothing has been spent, and the model IDs and prices in `meter.ts` have not been confirmed by a real response. Extraction quality (recall, citation accuracy, unsupported-claim rate) and cost per solicitation are unmeasured. There is no evaluation corpus yet.
- **Deployment.** `scripts/deploy.sh` has been syntax-checked only. Nothing is deployed; there is no live URL.
- **CI** has run on GitHub for earlier commits; the newest tests have not run there yet.

## Heuristics with known ceilings

- "Unchanged" includes a word-set overlap of 0.95 or more when the number-bearing words are the same. In a sentence of 40 words or more, a single changed word that is not a number (a weekday, a place, "shall" to "may") would therefore still read as unchanged.
- A conflict is flagged only if the model reports it; code checks the flag but does not search for conflicts itself.
- A conflict link is kept when the two passages share one subject word. That stops links between unrelated clauses; it does not prove the two really disagree.
- The deadline field holds only a calendar date or a counted period. An event-relative duty ("on the date of award", "before starting work") has no deadline in the matrix; it is in the quoted passage only.
- "Says it lapsed" is a word list applied to certification, clearance and insurance items (expired, lapsed, not renewed, revoked and similar). It can miss other wordings and can fire on an odd sentence; it only ever lowers an assessment.
- An item whose validity ends on the due date itself counts as valid, whatever the hour or time zone.
- Change marks compare the stored sentence around each quote. Sentences are found by punctuation (a period, question mark, exclamation mark or semicolon before white space and a capital, digit or bracket, or a blank line), so an abbreviation such as "No. 5" can cut a clause short, and a table row with no end punctuation runs to the next one.
- "Changed" means a word-set overlap of 0.6 or more with an earlier clause, measured on the clauses or on their best pair of sentences. Two different clauses that share one long boilerplate sentence could be paired. The threshold was set on the synthetic case, not evaluated on real documents. A heavily reworded obligation will show as one deletion plus one new row.
- Evidence candidates are picked by shared keywords, three at most. Relevant evidence that uses different words is not offered to the model.
- A page counts as unreadable when it has fewer than 20 letters or digits. There is no OCR: a scanned document is held for a person and not analysed.
- The expiry rule compares dates only. Uploaded notices have no due date field yet, so the rule does nothing for them.
- One match per requirement. One analysis call covers at most 60 requirements.
- Token counts in `evidence/scale.md` are assumptions.

## Missing

- SAM.gov and USAspending refresh. The source list shows "not connected" and one synthetic failed refresh.
- Editing or deleting evidence, documents and notices; inviting members from the UI; company profile editing.
- A due date, agency and amendment summary for uploaded notices.
- An outline draft. The brief lists facts and gaps; it does not draft proposal text.
- Pagination of the matrix. Deletion and retention are manual (see `DEPLOYMENT.md`).
- Billing. The price on `/pricing` is a hypothesis; nothing can be bought.
- `og:url` and a share image (no URL exists yet).

## Not verified

- Real phones and tablets (all layout checks are emulated viewports), screen readers, Firefox, browser zoom through the browser's own control, printing from WebKit.
- Lighthouse was run once, locally, on the landing page only.
- D1 behaviour under concurrent writes; tests use `node:sqlite` and wrangler's local D1.
- A stuck `running` job is not recovered automatically.
