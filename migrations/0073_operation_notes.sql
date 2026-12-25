-- Free-text reasons, comments and memos belong with the business record they
-- explain. They are stored outside operations.detail; the audit row carries
-- only whether such text was recorded. Existing operations rows are neither
-- rewritten nor migrated.
--
-- Updates are forbidden so a recorded note cannot be replaced. Deletion is
-- intentionally allowed here so a retention period can remove old notes once
-- that period is decided.
CREATE TABLE operation_notes (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES operations(event_id),
  note TEXT NOT NULL CHECK(length(trim(note)) > 0 AND length(note) <= 4000),
  created_at TEXT NOT NULL
);
CREATE TRIGGER operation_note_no_update BEFORE UPDATE ON operation_notes
BEGIN SELECT RAISE(ABORT, 'Append-only operation notes'); END;
