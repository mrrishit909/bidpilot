-- How many times the verified quote occurs on its page (the first occurrence is the one highlighted).
ALTER TABLE requirements ADD COLUMN span_count INTEGER;
-- 'verified' when the deadline text is in the quote or on the same page; 'not_found' when a drafted deadline was dropped.
ALTER TABLE requirements ADD COLUMN deadline_status TEXT;
-- JSON array of { id, reason }: other requirements of the same version this one was flagged as conflicting with.
ALTER TABLE requirements ADD COLUMN conflicts TEXT;
