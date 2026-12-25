# BidPilot case study (draft)

Live URL: https://bidpilot.mrrishit909.workers.dev. Live model: claude-sonnet-5-5. Cost of a live analysis (two calls, synthetic two-page RFP): about $0.027 to $0.031. Repository: github.com/mrrishit909/bidpilot.

## The buyer's decision

A proposal lead at a small IT services contractor has staff committed to a bid. An amendment lands. The question is narrow and has a deadline: does the bid still hold, and if not, what exactly is missing and who will close it?

The public first-party pages of the tools in this market that were read for this project either trace a requirement to a highlighted passage or summarise an amendment separately; none of them showed, in the matrix a team already reviews, which obligations an amendment changed, added or deleted. BidPilot is built around that gap. Its first screen is one clause in two versions with a control that marks every changed word, and the list of changes under it is computed from that difference and links to the matrix rows.

## What it does

- Lists every obligation with the document version, the page and the exact wording, and shows the passage in its page.
- Marks obligations as changed, new or deleted against the last full version, and keeps the superseded original readable.
- Compares obligations with a company evidence file and shows which are supported and which are gaps.
- Lets reviewers reword, ignore, assign and approve, with a log of who did what.
- Exports a CSV matrix and a printable brief in which only approved matches are stated as facts. It never submits a bid.

The sample journey uses a fictional vendor: Amendment 0002 adds an Information Security Lead who must hold Security+; the company file has an ITIL certificate (supported) and only an expired Network+ certificate (not a match). The gap can be assigned but cannot be approved.

## One technical tradeoff: the model proposes, code verifies

The obvious build is to ask a model for obligations and show its answer. The problem is that a compliance matrix is only useful if a wrong row is rare and visible, and a fluent wrong quote is neither.

So the model's output is treated as a proposal and three things are decided in code instead:

1. **Quotes.** Every quoted passage is checked against the stored page text with a documented normalisation (line wraps, curly quotes, dashes, soft hyphens). A quote that is not found is kept, marked unverified, downgraded to "uncertain", never highlighted and never approvable.
2. **Evidence.** The model only sees candidates code picked for it. Its evidence quote is verified the same way; a claim of support that rests on text not in the item becomes a gap. Evidence that expires before the due date cannot support anything, whatever the model said.
3. **Approval.** Only a person can approve, and an export states a fact only when approval, a supporting assessment, a verified quote and the expiry rule all hold.

The cost of this choice is real: verification is strict string matching, so a correct obligation the model paraphrased instead of quoting is shown as unverified and a person has to read the page; and the keyword step can fail to offer the right evidence. Those errors are visible and err toward "check this", which is the direction a bid team can live with.

## Measured results

Only what was measured, all on a local build with synthetic data:

| What | Result | How |
|---|---|---|
| Unit and API tests | 62 passing | `npm test` |
| Browser journey | 30 passing across Chromium and WebKit | `npm run e2e` |
| Accessibility scan | No WCAG A or AA violations on six screens | axe-core in the e2e suite |
| Landing page, lab, emulated mobile | Performance 100, accessibility 100, LCP 0.8 s, CLS 0.041 | One Lighthouse 13.6 run, `evidence/lighthouse.md` |
| Matrix query on 72,000 obligations in 40 workspaces | Median 0.43 ms for 150 rows, by index | `evidence/scale.md`, local SQLite, not D1 |
| Reflow | No horizontal scrolling at 320 px or at 200% zoom (emulated) on landing and dossier | `e2e/evidence.spec.ts` |

Measured live (2026-12-03, Sonnet 5.5, synthetic documents, one independent evaluator): on 8 held-out cases, 78 of 78 obligations found with verified quotes, 114 of 114 citations correct, every amendment change detected, 0 critical failures, median 12.1 s and at most $0.058 per solicitation. A pilot journey on the deployed site (sign in, evidence, upload, live analysis) listed 8 of 8 obligations with 0 unverified quotes in 14.9 s for $0.027. Eight cases cannot establish a rate. Total model spend for development, evaluation and live runs: $1.28.

Not measured, and so not claimed: time from document receipt to a reviewed matrix, scanned or full-length solicitations, and anything on a real device. The price on the pricing page is a hypothesis; there are no customers, no pilots and no revenue.

## Try it

- `npm install && npm run preview`, then open http://localhost:8787.
- The walkthrough at `/walkthrough/` takes two minutes and needs no account.
- Example output: `examples/bid-matrix-NRTA-SYN-26-0042.csv` and `examples/bid-brief-NRTA-SYN-26-0042.pdf`.
- A dependency-free script (`tools/review-amended-clause/diff.mjs`) shows the word-level change in a clause and checks quotes verbatim, with no API key.

Limits are listed in `LIMITATIONS.md`.
