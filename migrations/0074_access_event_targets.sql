-- Rejected operations record the attempted operation and the primary target.
-- Existing rows keep their values without an operation or target identifier.
ALTER TABLE access_events
  ADD COLUMN operation TEXT CHECK (operation IS NULL OR length(operation) <= 80);
ALTER TABLE access_events
  ADD COLUMN target_id TEXT CHECK (target_id IS NULL OR length(target_id) <= 80);
