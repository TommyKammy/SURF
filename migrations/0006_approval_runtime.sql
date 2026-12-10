-- Stage 1b approval execution.
-- Published revisions from 0005 carry form_json/workflow_json/state_definition_json
-- and are executed through the per-request route snapshot. Rows published before
-- 0005 keep route_json NULL and continue through the legacy two-step runtime.
-- This migration only adds tables/columns; no old request, approval or publication
-- row is rewritten.

-- Actual Draflow state for requests created from an extended publication.
-- The legacy catalog_requests.state column keeps its CHECK-compatible projection
-- (manager/owner/returned/approved/rejected/cancelled) for old readers.
ALTER TABLE catalog_requests ADD COLUMN workflow_state TEXT;

-- One append-only receipt for each approval-stage decision. route_json remains the
-- pinned authority; this table makes the applied decisions and delegation chain
-- queryable without weakening the legacy catalog_approvals CHECK constraints.
CREATE TABLE catalog_request_steps (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  content_version INTEGER NOT NULL CHECK (content_version > 0),
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  step_key TEXT NOT NULL,
  step_title TEXT NOT NULL,
  step_kind TEXT NOT NULL CHECK (step_kind IN ('fixed','manager','group')),
  approver_id TEXT NOT NULL REFERENCES users(id),
  actor_id TEXT NOT NULL REFERENCES users(id),
  delegated_from TEXT REFERENCES users(id),
  authority TEXT NOT NULL DEFAULT 'direct' CHECK (authority IN ('direct','delegate','handover')),
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject','return')),
  reason TEXT NOT NULL,
  route_digest TEXT NOT NULL,
  workflow_digest TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  decided_at TEXT NOT NULL,
  PRIMARY KEY (request_id, content_version, step_index)
);
CREATE INDEX catalog_request_steps_actor
  ON catalog_request_steps(actor_id, decided_at DESC);
CREATE INDEX catalog_request_steps_delegated
  ON catalog_request_steps(delegated_from, decided_at DESC) WHERE delegated_from IS NOT NULL;
CREATE INDEX catalog_request_steps_history
  ON catalog_request_steps(request_id, content_version DESC, step_index);
CREATE TRIGGER catalog_request_step_no_update BEFORE UPDATE ON catalog_request_steps
BEGIN SELECT RAISE(ABORT, 'Append-only request steps'); END;
CREATE TRIGGER catalog_request_step_no_delete BEFORE DELETE ON catalog_request_steps
BEGIN SELECT RAISE(ABORT, 'Append-only request steps'); END;

-- A named delegate may act only inside [starts_at, ends_at]. Cancelling keeps the
-- original period and reason for the audit trail; expiry is evaluated at read time
-- so no background job is required.
CREATE TABLE catalog_approval_delegations (
  id TEXT PRIMARY KEY NOT NULL,
  delegator_id TEXT NOT NULL REFERENCES users(id),
  delegate_id TEXT NOT NULL REFERENCES users(id),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','cancelled')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  cancelled_at TEXT,
  cancel_reason TEXT,
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  cancel_event_id TEXT UNIQUE REFERENCES operations(event_id),
  CHECK (delegator_id != delegate_id),
  CHECK (starts_at < ends_at),
  CHECK ((state = 'active' AND cancelled_at IS NULL AND cancel_event_id IS NULL)
    OR (state = 'cancelled' AND cancelled_at IS NOT NULL AND cancel_event_id IS NOT NULL))
);
CREATE INDEX catalog_delegation_delegator
  ON catalog_approval_delegations(delegator_id, state, starts_at, ends_at);
CREATE INDEX catalog_delegation_delegate
  ON catalog_approval_delegations(delegate_id, state, starts_at, ends_at);
CREATE TRIGGER catalog_delegation_no_delete BEFORE DELETE ON catalog_approval_delegations
BEGIN SELECT RAISE(ABORT, 'Append-only approval delegations'); END;

-- 1a handover updates catalog_requests.manager_id/owner_id for pending requests.
-- These triggers remember which pinned route step moved so the runtime does not
-- need to rewrite the original route snapshot or its digest.
CREATE TABLE catalog_approver_handovers (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  content_version INTEGER NOT NULL CHECK (content_version > 0),
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (request_id, content_version, step_index, old_user_id, successor_id),
  CHECK (old_user_id != successor_id)
);
CREATE INDEX catalog_approver_handover_successor
  ON catalog_approver_handovers(successor_id, occurred_at DESC);

-- Global successor chain from 1a user handover. New applications resolve fixed
-- approvers through this table; the request-level table above is only for
-- requests that were already pending at the time of the handover.
CREATE TABLE catalog_user_handovers (
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (old_user_id, successor_id),
  CHECK (old_user_id != successor_id)
);
CREATE INDEX catalog_user_handover_successor
  ON catalog_user_handovers(successor_id, occurred_at DESC);

CREATE TRIGGER catalog_request_manager_handover
AFTER UPDATE OF manager_id ON catalog_requests
WHEN NEW.route_json IS NOT NULL AND NEW.manager_id IS NOT OLD.manager_id
  AND NEW.workflow_state LIKE 'step-%'
BEGIN
  INSERT OR IGNORE INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
  SELECT NEW.id,NEW.content_version,CAST(j.key AS INTEGER),OLD.manager_id,NEW.manager_id,NEW.updated_at
  FROM json_each(NEW.route_json,'$.steps') j
  WHERE json_extract(j.value,'$.approver_id') = OLD.manager_id;
END;

CREATE TRIGGER catalog_request_owner_handover
AFTER UPDATE OF owner_id ON catalog_requests
WHEN NEW.route_json IS NOT NULL AND NEW.owner_id IS NOT OLD.owner_id
  AND NEW.workflow_state LIKE 'step-%'
BEGIN
  INSERT OR IGNORE INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
  SELECT NEW.id,NEW.content_version,CAST(j.key AS INTEGER),OLD.owner_id,NEW.owner_id,NEW.updated_at
  FROM json_each(NEW.route_json,'$.steps') j
  WHERE json_extract(j.value,'$.approver_id') = OLD.owner_id;
END;
