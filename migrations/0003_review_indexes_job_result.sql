-- matches' primary key includes evidence_id, which is NULL for a recorded gap.
-- SQLite treats NULLs in a key as distinct, so 0002 alone allows any number of
-- gap rows per requirement. This index closes that.
CREATE UNIQUE INDEX matches_one_gap ON matches (workspace_id, requirement_id) WHERE evidence_id IS NULL;
-- The review queue and usage screens read these by workspace and time.
CREATE INDEX jobs_ws_time ON jobs (workspace_id, created_at);
CREATE INDEX exports_ws_time ON exports (workspace_id, created_at);
-- What a finished job produced (counts, run ID, model, prompt version) as JSON.
ALTER TABLE jobs ADD COLUMN result TEXT;
