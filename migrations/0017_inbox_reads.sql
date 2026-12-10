-- Role-based work inbox read receipts.
-- The inbox itself is a projection over the existing ticket, catalog request
-- and change tables; this migration stores only the reader's canonical read
-- position. A new target version (or an explicit event key supplied by the
-- caller) is a different receipt, so a read item becomes new again only when
-- its assignment/version advances. Terminal work is removed from the
-- projection rather than by deleting receipts, which keeps the history
-- append-only and lets an old receipt never resurrect a closed target.

CREATE TABLE inbox_reads (
  user_id TEXT NOT NULL REFERENCES users(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('catalog_request','ticket','change')),
  target_id TEXT NOT NULL,
  target_version INTEGER NOT NULL CHECK (target_version > 0),
  event_key TEXT NOT NULL DEFAULT '',
  read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, target_type, target_id, target_version, event_key)
);
CREATE INDEX inbox_read_user ON inbox_reads(user_id, read_at DESC);
CREATE INDEX inbox_read_target ON inbox_reads(target_type, target_id, target_version);
