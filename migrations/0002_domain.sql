-- BidPilot domain. Every row belongs to one workspace. Times are ISO 8601 UTC text
-- unless the column name ends in _date (date only) or carries its own _tz column.

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('demo','pilot')),  -- demo rows are disposable and resettable
  created_at TEXT NOT NULL,
  expires_at TEXT                                      -- demo workspaces are swept after this
);

CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','reviewer','reader')),
  invite_hash TEXT,                                    -- SHA-256 of the invite code; null for demo actors
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE company_profile (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL, uei TEXT, naics TEXT, set_asides TEXT, summary TEXT,
  version INTEGER NOT NULL DEFAULT 1                   -- optimistic concurrency
);

-- A notice is keyed by its external ID plus our own version counter, because the
-- public SAM.gov API returns only the latest state. kind separates live
-- opportunities from historical awards (USAspending context).
CREATE TABLE notices (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('opportunity','award')),
  source TEXT NOT NULL CHECK (source IN ('sam.gov','usaspending','synthetic','upload')),
  source_url TEXT,
  fetched_at TEXT NOT NULL,
  title TEXT NOT NULL,
  agency TEXT,
  solicitation_number TEXT,
  amendment_number TEXT,                               -- e.g. 0002; null for the base notice
  amendment_summary TEXT,                              -- FAR 15.206(g): description of the change
  posted_date TEXT,
  response_due TEXT,                                   -- local wall time or date as published, never invented
  response_due_tz TEXT,                                -- IANA zone when the source states one
  response_due_has_time INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, external_id, version)
);
CREATE INDEX notices_current ON notices (workspace_id, kind, is_current, response_due);

CREATE TABLE refresh_state (
  workspace_id TEXT NOT NULL, source TEXT NOT NULL,
  last_ok_at TEXT, last_attempt_at TEXT, last_error TEXT,
  PRIMARY KEY (workspace_id, source)
);

CREATE TABLE documents (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  notice_external_id TEXT NOT NULL, notice_version INTEGER NOT NULL,
  filename TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  page_count INTEGER NOT NULL,
  text_quality TEXT NOT NULL CHECK (text_quality IN ('text','ocr_low','unreadable')),
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE pages (
  workspace_id TEXT NOT NULL, document_id TEXT NOT NULL, page_no INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (workspace_id, document_id, page_no)
);

CREATE TABLE file_chunks (                              -- ceiling: 2 MB per document, R2 if this is outgrown
  workspace_id TEXT NOT NULL, sha256 TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL,
  PRIMARY KEY (workspace_id, sha256, seq)
);

CREATE TABLE requirements (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  notice_external_id TEXT NOT NULL, notice_version INTEGER NOT NULL,
  document_id TEXT NOT NULL, page_no INTEGER NOT NULL,
  span_start INTEGER, span_end INTEGER,                -- offsets into pages.text; null when unverified
  span_status TEXT NOT NULL CHECK (span_status IN ('verified','not_found','ambiguous','empty')),
  quote TEXT NOT NULL,
  obligation TEXT NOT NULL,
  responsible_party TEXT,
  deadline TEXT,
  classification TEXT NOT NULL CHECK (classification IN ('mandatory','optional','uncertain')),
  change TEXT NOT NULL DEFAULT 'unchanged' CHECK (change IN ('unchanged','changed','new','deleted')),
  supersedes_id TEXT,                                  -- the requirement this one replaces in an earlier version
  origin TEXT NOT NULL CHECK (origin IN ('model','reviewer','rule')),
  run_id TEXT, model TEXT, prompt_version TEXT,
  stale INTEGER NOT NULL DEFAULT 0,                    -- set when the source document changes
  reviewer_edit TEXT,                                  -- reviewer wording survives reanalysis
  ignored_by TEXT, ignored_at TEXT,                    -- reversible; both actions are in audit_events
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX requirements_notice ON requirements (workspace_id, notice_external_id, notice_version, page_no);

CREATE TABLE evidence_items (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,                                  -- certification, past_performance, resume, policy
  title TEXT NOT NULL, holder TEXT, body TEXT NOT NULL,
  valid_from_date TEXT, valid_to_date TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE matches (
  workspace_id TEXT NOT NULL, requirement_id TEXT NOT NULL, evidence_id TEXT,  -- null evidence = recorded gap
  assessment TEXT NOT NULL CHECK (assessment IN ('supports','partial','does_not_support','gap')),
  rationale TEXT NOT NULL,
  evidence_quote TEXT, evidence_quote_status TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('model','reviewer','rule')),
  run_id TEXT,
  -- Only a human sets this. Export shows a match as fact only when it is 'approved'.
  review_status TEXT NOT NULL DEFAULT 'proposed' CHECK (review_status IN ('proposed','approved','rejected')),
  reviewed_by TEXT, reviewed_at TEXT,
  assigned_to TEXT,                                    -- who closes the gap
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, requirement_id, evidence_id)
);

CREATE TABLE jobs (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,        -- id is the client idempotency key
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','reviewable','failed','cancelled')),
  input TEXT NOT NULL, error TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('live','recorded')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE exports (                                 -- immutable snapshot of what was approved at export time
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,
  notice_external_id TEXT NOT NULL, notice_version INTEGER NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  share_token_hash TEXT, share_expires_at TEXT, share_revoked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT
);
CREATE INDEX audit_ws ON audit_events (workspace_id, id);

CREATE TABLE pilot_interest (                          -- private; never served by a public route
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, email TEXT NOT NULL, company TEXT, note TEXT,
  consent INTEGER NOT NULL CHECK (consent = 1)
);
