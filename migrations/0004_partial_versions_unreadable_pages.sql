-- 0 for an amendment whose documents do not restate the solicitation (answers only, notices).
-- Such a version is never used as the baseline for change detection and never implies deletions.
ALTER TABLE notices ADD COLUMN restates_full_text INTEGER NOT NULL DEFAULT 1;
-- Set when an analysis reports that it could not read the page. A person reviews those by hand.
CREATE TABLE unreadable_pages (
  workspace_id TEXT NOT NULL, document_id TEXT NOT NULL, page_no INTEGER NOT NULL, run_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, document_id, page_no)
);
