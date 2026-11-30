# Local scale note

Produced by `node scripts/scale.mjs` on 2026-11-30 against a throwaway SQLite file on this machine (Node v24.21.0, node:sqlite), built from the repository's migrations. **Local, synthetic, not D1.** D1 adds a network hop per statement and has its own limits; these numbers show query shape and index use, not production latency. No public infrastructure was touched.

## What was seeded

| Table | Rows |
|---|---:|
| workspaces | 40 |
| notices | 480 |
| documents | 480 |
| pages | 28,800 |
| requirements | 72,000 |
| matches | 72,000 |
| evidence_items | 1,200 |
| audit_events | 80,000 |

40 workspaces, each with 4 notices of 3 versions, 150 obligations per version, 60 pages per document and 2,000 audit events. Seeding took 1.8 s in one transaction. Database file: 139 MB.

## The three most common reads

### Compliance matrix for one notice version (requirements joined to document, notice, match and evidence)

150 rows. Median 0.434 ms, 95th percentile 0.592 ms over 300 runs.

Query plan:

    SEARCH n USING INDEX sqlite_autoindex_notices_1 (workspace_id=? AND external_id=? AND version=?)
    SEARCH r USING INDEX requirements_notice (workspace_id=? AND notice_external_id=? AND notice_version=?)
    SEARCH d USING INDEX sqlite_autoindex_documents_1 (workspace_id=? AND id=?)
    SEARCH m USING INDEX sqlite_autoindex_matches_1 (workspace_id=? AND requirement_id=?) LEFT-JOIN
    SEARCH e USING INDEX sqlite_autoindex_evidence_items_1 (workspace_id=? AND id=?) LEFT-JOIN

### One source page with its document and notice

1 rows. Median 0.006 ms, 95th percentile 0.015 ms over 300 runs.

Query plan:

    SEARCH p USING INDEX sqlite_autoindex_pages_1 (workspace_id=? AND document_id=? AND page_no=?)
    SEARCH d USING INDEX sqlite_autoindex_documents_1 (workspace_id=? AND id=?)
    SEARCH n USING INDEX sqlite_autoindex_notices_1 (workspace_id=? AND external_id=? AND version=?)

### Review log: latest 50 audit events of a workspace

50 rows. Median 0.037 ms, 95th percentile 0.082 ms over 300 runs.

Query plan:

    SEARCH a USING INDEX audit_ws (workspace_id=?)
    SEARCH m USING INDEX sqlite_autoindex_members_1 (workspace_id=? AND id=?) LEFT-JOIN

## First bottleneck

Every one of the three reads is an index search on a key that starts with `workspace_id`; none scans a table. (The first run of this script showed the matrix query walking all of a workspace's requirements by primary key because of `ORDER BY r.id`: median 0.568 ms for 1,800 rows visited. The sort now happens in the Worker and the query uses `requirements_notice`.) The slowest is "Compliance matrix for one notice version (requirements joined to document, notice, match and evidence)" at 0.434 ms, and its cost is the number of rows returned (150 obligations with four joins), not the size of the database. So the first limit is not a query. It is **D1's single-writer database and its size ceiling**:

- Page text is the bulk of the data: 28,800 pages here are most of the 139 MB file. Stored PDFs (up to 2 MB each, 25 per workspace, in `file_chunks`) would grow faster still: 40 workspaces at the quota would hold up to 2 GB of files. That is the first thing to move out, to R2.
- The demo seed writes about 180 rows per visitor and all writes share one writer. The app caps live demo workspaces at 400 and sweeps expired ones.
- The matrix read returns every obligation of a version in one response. It has no pagination; at several hundred obligations per version that response, not the SQL, becomes the cost.

## Model cost and contribution per paying workspace

Prices are read from `worker/meter.ts` (checked on the date in that file). Everything else below is an **assumption**, stated so it can be replaced with measured numbers after the first live runs. No live call has been made, so no token count here is measured.

Assumptions:

- One analysis = one extraction call plus one matching call on a 60-page solicitation at 600 tokens per page, yielding 43 obligations (the size of the synthetic case).
- Extraction output 120 tokens per obligation. Matching input 440 tokens per obligation (the requirement plus three candidate evidence items), output 80.
- That is 54,920 input and 8,600 output tokens per analysis.
- Light month: 2 solicitations, 3 versions each, analysed once (6 analyses). Heavy month: 4 solicitations, 4 versions each, analysed 3 times (48 analyses).
- Price hypothesis: $199 per month per bid team (untested, see /pricing).
- Hosting is taken as $0 within the free Workers and D1 allowances at pilot scale. Support time, payment fees and taxes are **not** costed.

| Model (price per token in nano-USD, checked 2026-11-29) | Cost per analysis | Light month | Heavy month | Contribution, light | Contribution, heavy |
|---|---:|---:|---:|---:|---:|
| claude-haiku-5-5 (in 100, out 500) | $0.0098 | $0.06 | $0.47 | $198.94 | $198.53 |
| claude-sonnet-5-5 (in 2000, out 10000) | $0.1958 | $1.18 | $9.40 | $197.82 | $189.60 |

Under these assumptions model cost is a small part of the price on either model, so the choice between them should rest on measured extraction quality, not on cost. The reservation the ledger takes before a call is larger than these figures, because it reserves the full output allowance (8,000 and 6,000 tokens).
