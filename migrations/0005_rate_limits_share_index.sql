-- Fixed-window counters for the public endpoints (sign-in, pilot interest, shared links).
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,   -- unix seconds
  count INTEGER NOT NULL
);
-- A share token is looked up by its hash, and one hash can open only one export.
CREATE UNIQUE INDEX exports_share_token ON exports (share_token_hash) WHERE share_token_hash IS NOT NULL;
CREATE INDEX documents_sha ON documents (workspace_id, sha256);
