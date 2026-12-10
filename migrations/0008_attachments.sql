-- Stage 3: local-only ticket/request attachments.
--
-- D1 stores the authorization, inspection, and audit metadata. R2 stores the
-- bytes under two prefixes:
--   quarantine/{target_type}/{target_id}/{attachment_id}
--   approved/{target_type}/{target_id}/{attachment_id}
-- The attachment id is the upload operation id, so retrying the same accepted
-- upload cannot create a second record or object key. Only promoted rows may
-- be downloaded; the promoted bytes must match sha256 and byte_size.
CREATE TABLE attachments (
  id TEXT PRIMARY KEY NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('ticket','request')),
  target_id TEXT NOT NULL,
  uploader_id TEXT NOT NULL REFERENCES users(id),
  filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 120),
  content_type TEXT NOT NULL CHECK (content_type IN (
    'text/plain','text/csv','application/pdf','image/png','image/jpeg'
  )),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 8388608),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  visibility TEXT NOT NULL CHECK (visibility IN ('public','private')),
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  hold_reason TEXT CHECK (hold_reason IS NULL OR hold_reason IN (
    'scanner_unavailable','scanner_error','promotion_failed','staging_missing','manual_review'
  )),
  rejection_reason TEXT,
  staging_key TEXT NOT NULL UNIQUE,
  object_key TEXT UNIQUE,
  inspected_sha256 TEXT,
  inspected_size INTEGER,
  inspected_type TEXT,
  scanner TEXT,
  inspection_attempts INTEGER NOT NULL DEFAULT 0 CHECK (inspection_attempts >= 0),
  created_at TEXT NOT NULL,
  inspected_at TEXT,
  promoted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (
    (status = 'approved'
      AND object_key IS NOT NULL
      AND promoted_at IS NOT NULL
      AND inspected_sha256 = sha256
      AND inspected_size = byte_size)
    OR
    (status <> 'approved' AND object_key IS NULL)
  ),
  CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL)
);
CREATE INDEX attachment_target ON attachments(target_type, target_id, created_at DESC, id DESC);
CREATE INDEX attachment_pending ON attachments(status, created_at);
CREATE INDEX attachment_uploader ON attachments(uploader_id, created_at DESC);

-- The identity of the file must not be rewritten after upload. Inspection only
-- changes status/evidence/promotion columns. Records are retained for audit.
CREATE TRIGGER attachment_no_rebind
BEFORE UPDATE OF id, target_type, target_id, uploader_id, filename, content_type,
  byte_size, sha256, visibility, staging_key, created_at ON attachments
BEGIN SELECT RAISE(ABORT, 'Attachment identity is immutable'); END;
CREATE TRIGGER attachment_no_delete BEFORE DELETE ON attachments
BEGIN SELECT RAISE(ABORT, 'Append-only attachments'); END;
