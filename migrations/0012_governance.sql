-- Stage 5 governance: dedicated auditor grants, access reviews, retention
-- policy, read-access evidence and restore comparison receipts.
--
-- Compatibility note: this migration number was reserved before 0013/0014 and
-- is applied by filename order on a fresh database. It intentionally does not
-- alter users.role (the old role CHECK stays intact) and does not reference
-- restore_reports with a foreign key, because 0014 may already exist on an
-- upgraded database while it is created later on a fresh database. Authorisation
-- is an additive grant; historical evidence tables stay append-only.

CREATE TABLE governance_auditor_grants (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  granted_by TEXT NOT NULL REFERENCES users(id),
  granted_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  log_from TEXT NOT NULL,
  log_to TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL,
  CHECK (expires_at > granted_at),
  CHECK (log_to >= log_from)
);
CREATE INDEX governance_auditor_grant_user
  ON governance_auditor_grants(user_id, granted_at DESC, id DESC);
CREATE INDEX governance_auditor_grant_window
  ON governance_auditor_grants(log_from, log_to, expires_at);
CREATE TRIGGER governance_auditor_grant_no_update
BEFORE UPDATE ON governance_auditor_grants
BEGIN SELECT RAISE(ABORT, 'Append-only auditor grants'); END;
CREATE TRIGGER governance_auditor_grant_no_delete
BEFORE DELETE ON governance_auditor_grants
BEGIN SELECT RAISE(ABORT, 'Append-only auditor grants'); END;

CREATE TABLE governance_auditor_revocations (
  id TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES governance_auditor_grants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  revoked_by TEXT NOT NULL REFERENCES users(id),
  revoked_at TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX governance_auditor_revocation_grant
  ON governance_auditor_revocations(grant_id);
CREATE INDEX governance_auditor_revocation_user
  ON governance_auditor_revocations(user_id, revoked_at DESC);
CREATE TRIGGER governance_auditor_revocation_no_update
BEFORE UPDATE ON governance_auditor_revocations
BEGIN SELECT RAISE(ABORT, 'Append-only auditor revocations'); END;
CREATE TRIGGER governance_auditor_revocation_no_delete
BEFORE DELETE ON governance_auditor_revocations
BEGIN SELECT RAISE(ABORT, 'Append-only auditor revocations'); END;

-- Each row records that an authorised reader opened audit/governance evidence.
-- Reading the audit stream therefore leaves its own immutable receipt.
CREATE TABLE governance_access_events (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  grant_id TEXT REFERENCES governance_auditor_grants(id),
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  log_from TEXT,
  log_to TEXT,
  detail TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail) AND json_type(detail) = 'object'),
  correlation_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX governance_access_recent
  ON governance_access_events(occurred_at DESC, id DESC);
CREATE INDEX governance_access_actor
  ON governance_access_events(actor_id, occurred_at DESC);
CREATE TRIGGER governance_access_no_update
BEFORE UPDATE ON governance_access_events
BEGIN SELECT RAISE(ABORT, 'Append-only governance access evidence'); END;
CREATE TRIGGER governance_access_no_delete
BEFORE DELETE ON governance_access_events
BEGIN SELECT RAISE(ABORT, 'Append-only governance access evidence'); END;

CREATE TABLE governance_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  period_from TEXT NOT NULL,
  period_to TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','in_review','completed','cancelled')),
  created_by TEXT NOT NULL REFERENCES users(id),
  supervisor_id TEXT NOT NULL REFERENCES users(id),
  created_event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  completed_by TEXT REFERENCES users(id),
  completed_event_id TEXT REFERENCES operations(event_id),
  completed_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (period_from <= period_to),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (completed_by IS NULL OR completed_by = supervisor_id)
);
CREATE INDEX governance_review_recent
  ON governance_reviews(created_at DESC, id DESC);
CREATE INDEX governance_review_period
  ON governance_reviews(period_from, period_to, status);
CREATE INDEX governance_review_supervisor
  ON governance_reviews(supervisor_id, status, updated_at DESC);
CREATE TRIGGER governance_review_no_update_of_scope
BEFORE UPDATE OF id, title, period_from, period_to, created_by, supervisor_id, created_event_id
ON governance_reviews
BEGIN SELECT RAISE(ABORT, 'Governance review scope is immutable'); END;
CREATE TRIGGER governance_review_no_delete
BEFORE DELETE ON governance_reviews
BEGIN SELECT RAISE(ABORT, 'Governance reviews cannot be deleted'); END;

-- The subject snapshot is the evidence used for the decision. It is never
-- updated in place: a new review is required to refresh a person's assignments
-- and permissions.
CREATE TABLE governance_review_subjects (
  id TEXT PRIMARY KEY NOT NULL,
  review_id TEXT NOT NULL REFERENCES governance_reviews(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  active INTEGER NOT NULL CHECK (active IN (0,1)),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json) AND json_type(snapshot_json) = 'object'),
  assignment_json TEXT NOT NULL CHECK (json_valid(assignment_json) AND json_type(assignment_json) = 'object'),
  permissions_json TEXT NOT NULL CHECK (json_valid(permissions_json) AND json_type(permissions_json) = 'object'),
  snapshot_hash TEXT NOT NULL CHECK (length(snapshot_hash) = 64),
  event_id TEXT NOT NULL REFERENCES operations(event_id),
  created_at TEXT NOT NULL,
  UNIQUE (review_id, user_id)
);
CREATE INDEX governance_subject_review
  ON governance_review_subjects(review_id, created_at, id);
CREATE INDEX governance_subject_user
  ON governance_review_subjects(user_id, created_at DESC);
CREATE TRIGGER governance_subject_no_update
BEFORE UPDATE ON governance_review_subjects
BEGIN SELECT RAISE(ABORT, 'Append-only governance subject snapshots'); END;
CREATE TRIGGER governance_subject_no_delete
BEFORE DELETE ON governance_review_subjects
BEGIN SELECT RAISE(ABORT, 'Append-only governance subject snapshots'); END;

CREATE TABLE governance_review_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  review_id TEXT NOT NULL REFERENCES governance_reviews(id),
  subject_id TEXT NOT NULL UNIQUE REFERENCES governance_review_subjects(id),
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('retain','revoke','follow_up')),
  reason TEXT NOT NULL DEFAULT '',
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  decided_at TEXT NOT NULL
);
CREATE INDEX governance_decision_review
  ON governance_review_decisions(review_id, decided_at, id);
CREATE INDEX governance_decision_reviewer
  ON governance_review_decisions(reviewer_id, decided_at DESC);
CREATE TRIGGER governance_decision_no_update
BEFORE UPDATE ON governance_review_decisions
BEGIN SELECT RAISE(ABORT, 'Append-only governance decisions'); END;
CREATE TRIGGER governance_decision_no_delete
BEFORE DELETE ON governance_review_decisions
BEGIN SELECT RAISE(ABORT, 'Append-only governance decisions'); END;

CREATE TABLE governance_review_events (
  id TEXT PRIMARY KEY NOT NULL,
  review_id TEXT NOT NULL REFERENCES governance_reviews(id),
  kind TEXT NOT NULL CHECK (kind IN ('create','snapshot','decision','complete','cancel')),
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL DEFAULT '',
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  occurred_at TEXT NOT NULL
);
CREATE INDEX governance_review_event_stream
  ON governance_review_events(review_id, occurred_at, id);
CREATE TRIGGER governance_review_event_no_update
BEFORE UPDATE ON governance_review_events
BEGIN SELECT RAISE(ABORT, 'Append-only governance review events'); END;
CREATE TRIGGER governance_review_event_no_delete
BEFORE DELETE ON governance_review_events
BEGIN SELECT RAISE(ABORT, 'Append-only governance review events'); END;

CREATE TABLE governance_review_completions (
  id TEXT PRIMARY KEY NOT NULL,
  review_id TEXT NOT NULL UNIQUE REFERENCES governance_reviews(id),
  subject_count INTEGER NOT NULL CHECK (subject_count > 0),
  decision_count INTEGER NOT NULL CHECK (decision_count >= 0),
  summary_json TEXT NOT NULL CHECK (json_valid(summary_json) AND json_type(summary_json) = 'object'),
  summary_sha256 TEXT NOT NULL CHECK (length(summary_sha256) = 64),
  completed_by TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  completed_at TEXT NOT NULL,
  CHECK (subject_count = decision_count)
);
CREATE TRIGGER governance_completion_no_update
BEFORE UPDATE ON governance_review_completions
BEGIN SELECT RAISE(ABORT, 'Append-only governance completions'); END;
CREATE TRIGGER governance_completion_no_delete
BEFORE DELETE ON governance_review_completions
BEGIN SELECT RAISE(ABORT, 'Append-only governance completions'); END;

CREATE TABLE governance_retention_policies (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  retention_days INTEGER NOT NULL CHECK (retention_days > 0),
  disposition TEXT NOT NULL CHECK (disposition IN ('retain','archive','delete')),
  tables_json TEXT NOT NULL CHECK (json_valid(tables_json) AND json_type(tables_json) = 'array'),
  basis TEXT NOT NULL,
  legal_status TEXT NOT NULL CHECK (legal_status IN ('confirmed','provisional','pending')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO governance_retention_policies
  (id,label,retention_days,disposition,tables_json,basis,legal_status,created_at,updated_at)
VALUES
  ('audit','監査履歴',1825,'archive',
   '["operations","access_events","governance_access_events"]',
   '段階5の監査証跡。5年は法務確定前の暫定値。','provisional',
   strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('ticket','チケット・会話履歴',730,'archive',
   '["tickets","replies"]',
   'SOLVI のローカル同等性判定に合わせた2年。削除ではなく退避の対象。','confirmed',
   strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('session','ローカルセッション',30,'delete',
   '["local_sessions"]',
   'localhost 試用の短期セッション。期限切れのみ削除対象。','provisional',
   strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('restore','復元照合レポート',1825,'retain',
   '["restore_reports"]',
   '復元後の照合結果を保持し、削除・書換えはアプリから提供しない。','provisional',
   strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('governance','権限棚卸し履歴',1825,'retain',
   '["governance_reviews","governance_review_subjects","governance_review_decisions","governance_review_events","governance_review_completions"]',
   '対象者別スナップショットと独立した判断の証跡。','provisional',
   strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'));

-- A check is persisted only by a non-auditor administrator. The report id is a
-- plain text reference so this migration remains valid when 0014 is applied
-- later on a fresh database.
CREATE TABLE governance_restore_checks (
  id TEXT PRIMARY KEY NOT NULL,
  report_id TEXT NOT NULL,
  checked_by TEXT NOT NULL REFERENCES users(id),
  checked_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('match','mismatch','unverifiable')),
  checks_json TEXT NOT NULL CHECK (json_valid(checks_json) AND json_type(checks_json) = 'array'),
  result_sha256 TEXT NOT NULL CHECK (length(result_sha256) = 64),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL
);
CREATE INDEX governance_restore_check_report
  ON governance_restore_checks(report_id, checked_at DESC, id DESC);
CREATE INDEX governance_restore_check_recent
  ON governance_restore_checks(checked_at DESC, id DESC);
CREATE TRIGGER governance_restore_check_no_update
BEFORE UPDATE ON governance_restore_checks
BEGIN SELECT RAISE(ABORT, 'Append-only restore comparison checks'); END;
CREATE TRIGGER governance_restore_check_no_delete
BEFORE DELETE ON governance_restore_checks
BEGIN SELECT RAISE(ABORT, 'Append-only restore comparison checks'); END;
