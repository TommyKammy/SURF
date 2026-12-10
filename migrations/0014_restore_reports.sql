-- Stage 5: append-only receipts for local D1 + R2 restore verification.
--
-- local/restore.mjs writes one row after copying a backup into a new
-- persistence directory. The row records both the byte-level manifest and the
-- logical checks (row counts/digests, attachment SHA-256, ACL, search, ticket
-- and approval history). The admin API in src/restore-report.ts is read-only.
CREATE TABLE restore_reports (
  id TEXT PRIMARY KEY NOT NULL,
  backup_id TEXT NOT NULL,
  label TEXT,
  status TEXT NOT NULL CHECK (status IN ('verified','failed')),
  generated_at TEXT NOT NULL,
  restored_at TEXT NOT NULL,
  source_created_at TEXT NOT NULL,
  format_version INTEGER NOT NULL CHECK (format_version > 0),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  target_path TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL CHECK (length(manifest_sha256) = 64),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  source_tree_sha256 TEXT NOT NULL CHECK (length(source_tree_sha256) = 64),
  summary_json TEXT NOT NULL CHECK (json_valid(summary_json) AND json_type(summary_json) = 'object'),
  counts_json TEXT NOT NULL CHECK (json_valid(counts_json) AND json_type(counts_json) = 'object'),
  attachments_json TEXT NOT NULL CHECK (json_valid(attachments_json) AND json_type(attachments_json) = 'object'),
  acl_json TEXT NOT NULL CHECK (json_valid(acl_json) AND json_type(acl_json) = 'object'),
  search_json TEXT NOT NULL CHECK (json_valid(search_json) AND json_type(search_json) = 'object'),
  history_json TEXT NOT NULL CHECK (json_valid(history_json) AND json_type(history_json) = 'object'),
  checks_json TEXT NOT NULL CHECK (json_valid(checks_json) AND json_type(checks_json) = 'array'),
  report_json TEXT NOT NULL CHECK (json_valid(report_json) AND json_type(report_json) = 'object'),
  created_at TEXT NOT NULL
);
CREATE INDEX restore_report_recent ON restore_reports(generated_at DESC, id DESC);
CREATE INDEX restore_report_backup ON restore_reports(backup_id, generated_at DESC);
CREATE INDEX restore_report_status ON restore_reports(status, generated_at DESC);
CREATE TRIGGER restore_report_no_update BEFORE UPDATE ON restore_reports
BEGIN SELECT RAISE(ABORT, 'Append-only restore reports'); END;
CREATE TRIGGER restore_report_no_delete BEFORE DELETE ON restore_reports
BEGIN SELECT RAISE(ABORT, 'Append-only restore reports'); END;
