-- Stage 5: change management.
-- A change is linked to exactly one existing ticket and one or more stage 4
-- assets. Every plan edit creates a new immutable revision; approvals, results,
-- backouts and post-implementation reviews are append-only and each carries the
-- operations.event_id that proves the decision in the shared audit stream.
-- No external executor or network connection is used: results are records only.

CREATE TABLE changes (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  owner_id TEXT NOT NULL REFERENCES users(id),
  approver_id TEXT NOT NULL REFERENCES users(id),
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN (
    'draft','review','approved','rejected','scheduled','in_progress',
    'completed','failed','rolled_back','reviewed','cancelled')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  current_approval_id TEXT,
  title TEXT NOT NULL,
  purpose TEXT NOT NULL,
  impact TEXT NOT NULL,
  risk TEXT NOT NULL CHECK (risk IN ('low','medium','high')),
  implementation_plan TEXT NOT NULL,
  test_plan TEXT NOT NULL,
  backout_plan TEXT NOT NULL,
  planned_start TEXT NOT NULL,
  planned_end TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (planned_start < planned_end),
  CHECK (owner_id <> approver_id),
  CHECK (owner_id <> reviewer_id),
  CHECK (created_by <> approver_id)
);
CREATE INDEX change_state_window ON changes(state, planned_start, planned_end, updated_at DESC);
CREATE INDEX change_ticket ON changes(ticket_id, updated_at DESC);
CREATE INDEX change_owner ON changes(owner_id, state, planned_start);
CREATE INDEX change_approver ON changes(approver_id, state, updated_at DESC);
CREATE INDEX change_reviewer ON changes(reviewer_id, state, updated_at DESC);
CREATE INDEX change_approval_current ON changes(current_approval_id);

-- The asset version is captured for each revision. If stage 4 changes the asset
-- afterwards the execution gate refuses until the plan is edited and approved
-- again, so the approval always points at the target state that was reviewed.
CREATE TABLE change_assets (
  change_id TEXT NOT NULL REFERENCES changes(id),
  asset_id TEXT NOT NULL REFERENCES assets(id),
  asset_version INTEGER NOT NULL CHECK (asset_version > 0),
  linked_by TEXT NOT NULL REFERENCES users(id),
  linked_at TEXT NOT NULL,
  PRIMARY KEY (change_id, asset_id)
);
CREATE INDEX change_asset_reverse ON change_assets(asset_id, change_id);

CREATE TABLE change_revisions (
  change_id TEXT NOT NULL REFERENCES changes(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot) AND json_type(snapshot) = 'object'),
  snapshot_hash TEXT NOT NULL CHECK (length(snapshot_hash) = 64),
  reason TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (change_id, revision)
);
CREATE TRIGGER change_revision_no_update BEFORE UPDATE ON change_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only change revisions'); END;
CREATE TRIGGER change_revision_no_delete BEFORE DELETE ON change_revisions
BEGIN SELECT RAISE(ABORT, 'Append-only change revisions'); END;

CREATE TABLE change_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  change_id TEXT NOT NULL REFERENCES changes(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  snapshot_hash TEXT NOT NULL CHECK (length(snapshot_hash) = 64),
  approver_id TEXT NOT NULL REFERENCES users(id),
  requested_by TEXT NOT NULL REFERENCES users(id),
  requested_event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (change_id, revision)
);
CREATE INDEX change_approval_approver ON change_approvals(approver_id, created_at DESC);
CREATE TRIGGER change_approval_no_update BEFORE UPDATE ON change_approvals
BEGIN SELECT RAISE(ABORT, 'Append-only change approvals'); END;
CREATE TRIGGER change_approval_no_delete BEFORE DELETE ON change_approvals
BEGIN SELECT RAISE(ABORT, 'Append-only change approvals'); END;

CREATE TABLE change_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  approval_id TEXT NOT NULL UNIQUE REFERENCES change_approvals(id),
  change_id TEXT NOT NULL REFERENCES changes(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  reason TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  decided_at TEXT NOT NULL
);
CREATE INDEX change_decision_change ON change_decisions(change_id, decided_at DESC);
CREATE TRIGGER change_decision_no_update BEFORE UPDATE ON change_decisions
BEGIN SELECT RAISE(ABORT, 'Append-only change decisions'); END;
CREATE TRIGGER change_decision_no_delete BEFORE DELETE ON change_decisions
BEGIN SELECT RAISE(ABORT, 'Append-only change decisions'); END;

CREATE TABLE change_results (
  id TEXT PRIMARY KEY NOT NULL,
  change_id TEXT NOT NULL UNIQUE REFERENCES changes(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  approval_id TEXT NOT NULL REFERENCES change_approvals(id),
  snapshot_hash TEXT NOT NULL CHECK (length(snapshot_hash) = 64),
  outcome TEXT NOT NULL CHECK (outcome IN ('completed','failed','rolled_back')),
  summary TEXT NOT NULL,
  test_results TEXT NOT NULL,
  backout_performed INTEGER NOT NULL DEFAULT 0 CHECK (backout_performed IN (0,1)),
  backout_summary TEXT NOT NULL DEFAULT '',
  external_changes INTEGER NOT NULL DEFAULT 0 CHECK (external_changes >= 0),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  CHECK (outcome <> 'rolled_back' OR backout_performed = 1)
);
CREATE TRIGGER change_result_no_update BEFORE UPDATE ON change_results
BEGIN SELECT RAISE(ABORT, 'Append-only change results'); END;
CREATE TRIGGER change_result_no_delete BEFORE DELETE ON change_results
BEGIN SELECT RAISE(ABORT, 'Append-only change results'); END;

-- A failed or completed change may be rolled back after the result was recorded.
-- The extra row keeps the first result and the later backout independently
-- auditable while the change state becomes rolled_back.
CREATE TABLE change_backouts (
  id TEXT PRIMARY KEY NOT NULL,
  change_id TEXT NOT NULL REFERENCES changes(id),
  result_id TEXT NOT NULL UNIQUE REFERENCES change_results(id),
  status TEXT NOT NULL CHECK (status IN ('completed','failed','partial')),
  summary TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  occurred_at TEXT NOT NULL
);
CREATE INDEX change_backout_change ON change_backouts(change_id, occurred_at DESC);
CREATE TRIGGER change_backout_no_update BEFORE UPDATE ON change_backouts
BEGIN SELECT RAISE(ABORT, 'Append-only change backouts'); END;
CREATE TRIGGER change_backout_no_delete BEFORE DELETE ON change_backouts
BEGIN SELECT RAISE(ABORT, 'Append-only change backouts'); END;

CREATE TABLE change_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  change_id TEXT NOT NULL UNIQUE REFERENCES changes(id),
  result_id TEXT NOT NULL UNIQUE REFERENCES change_results(id),
  decision TEXT NOT NULL CHECK (decision IN ('accepted','follow_up')),
  root_cause TEXT NOT NULL,
  lessons TEXT NOT NULL,
  prevention TEXT NOT NULL,
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  reviewed_at TEXT NOT NULL
);
CREATE TRIGGER change_review_no_update BEFORE UPDATE ON change_reviews
BEGIN SELECT RAISE(ABORT, 'Append-only change reviews'); END;
CREATE TRIGGER change_review_no_delete BEFORE DELETE ON change_reviews
BEGIN SELECT RAISE(ABORT, 'Append-only change reviews'); END;
