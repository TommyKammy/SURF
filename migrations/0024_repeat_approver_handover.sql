-- Append-only repair for repeated approval handovers.
--
-- 0021 rebuilt the old four-column key as
-- (request_id, content_version, step_index, old_user_id, successor_id) and kept
-- old_user_id pinned to the original route approver. That resolves A->B->C, but
-- a later A->B after A->B->A->B collides with the first A->B row, so
-- INSERT OR IGNORE drops the new event and readers keep the older successor.
--
-- Give every handover event its own sequence and include occurred_at in the
-- logical key. Existing rows keep their rowid order and values; readers can
-- still filter old_user_id to the pinned approver and take the newest row.
-- The same SQL runs on old 0006 databases, on databases that already applied
-- 0021, and on a fresh database, so all three converge on one definition.
DROP TRIGGER IF EXISTS catalog_request_manager_handover;
DROP TRIGGER IF EXISTS catalog_request_owner_handover;
DROP TRIGGER IF EXISTS delivery_catalog_handover;

DROP TABLE IF EXISTS catalog_approver_handovers_0024;
CREATE TABLE catalog_approver_handovers_0024 (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  content_version INTEGER NOT NULL CHECK (content_version > 0),
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  event_seq INTEGER PRIMARY KEY
);
-- Preserve the original event order. Multiple events in one handover operation
-- share occurred_at and are deduplicated by the unique index below.
INSERT INTO catalog_approver_handovers_0024
  (event_seq,request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
SELECT rowid,request_id,content_version,step_index,old_user_id,successor_id,occurred_at
FROM catalog_approver_handovers
ORDER BY rowid;
DROP TABLE catalog_approver_handovers;
ALTER TABLE catalog_approver_handovers_0024 RENAME TO catalog_approver_handovers;

CREATE UNIQUE INDEX catalog_approver_handover_event
  ON catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at);
CREATE INDEX catalog_approver_handover_successor
  ON catalog_approver_handovers(successor_id, occurred_at DESC);

-- The global successor table used by new applications has the same repeated
-- pair problem: A->B, B->C, C->A, A->B would otherwise keep the stale A->B row
-- and make the resolver loop. Record root snapshots and give each event a
-- sequence so the newest row for the original user is authoritative. The
-- fallback definition keeps this file independent of whether 0022 ran first.
CREATE TABLE IF NOT EXISTS catalog_user_handovers (
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (old_user_id, successor_id),
  CHECK (old_user_id != successor_id)
);
DROP TABLE IF EXISTS catalog_user_handovers_0024;
CREATE TABLE catalog_user_handovers_0024 (
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  event_seq INTEGER PRIMARY KEY
);
INSERT INTO catalog_user_handovers_0024
  (event_seq,old_user_id,successor_id,occurred_at)
SELECT rowid,old_user_id,successor_id,occurred_at
FROM catalog_user_handovers
ORDER BY rowid;
DROP TABLE catalog_user_handovers;
ALTER TABLE catalog_user_handovers_0024 RENAME TO catalog_user_handovers;
CREATE UNIQUE INDEX catalog_user_handover_event
  ON catalog_user_handovers(old_user_id,successor_id,occurred_at);
CREATE INDEX catalog_user_handover_successor
  ON catalog_user_handovers(successor_id, occurred_at DESC);

-- Record both the direct handover and every latest chain row whose current
-- successor is the user being handed over. Select only the latest row for a
-- pinned step; matching every historical row could resurrect a chain that has
-- already moved on to a different successor.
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

  INSERT OR IGNORE INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
  SELECT DISTINCT h.request_id,h.content_version,h.step_index,h.old_user_id,
    NEW.manager_id,NEW.updated_at
  FROM catalog_approver_handovers h
  WHERE h.request_id = NEW.id
    AND h.content_version = NEW.content_version
    AND h.successor_id = OLD.manager_id
    AND NOT EXISTS (
      SELECT 1 FROM catalog_approver_handovers h2
      WHERE h2.request_id = h.request_id
        AND h2.content_version = h.content_version
        AND h2.step_index = h.step_index
        AND h2.old_user_id = h.old_user_id
        AND (h2.occurred_at > h.occurred_at
          OR (h2.occurred_at = h.occurred_at AND h2.rowid > h.rowid))
    );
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

  INSERT OR IGNORE INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
  SELECT DISTINCT h.request_id,h.content_version,h.step_index,h.old_user_id,
    NEW.owner_id,NEW.updated_at
  FROM catalog_approver_handovers h
  WHERE h.request_id = NEW.id
    AND h.content_version = NEW.content_version
    AND h.successor_id = OLD.owner_id
    AND NOT EXISTS (
      SELECT 1 FROM catalog_approver_handovers h2
      WHERE h2.request_id = h.request_id
        AND h2.content_version = h.content_version
        AND h2.step_index = h.step_index
        AND h2.old_user_id = h.old_user_id
        AND (h2.occurred_at > h.occurred_at
          OR (h2.occurred_at = h.occurred_at AND h2.rowid > h.rowid))
    );
END;

-- Each handover event must reach the outbox even when the same two people
-- trade the same stage again. event_seq keeps the delivery key unique without
-- changing the recipient selection at fan-out time.
--
-- old_user_id stays pinned to the original route approver so the runtime and
-- inbox keep resolving the whole chain from one key. The actual predecessor of
-- a successor is therefore the previous event for that same pinned step, not
-- old_user_id itself: A->B->C->A->B reports A,B,C,A while every row still
-- carries old_user_id=A. Use event_seq rather than timestamp so events written
-- by one handover operation keep their insertion order.
CREATE TRIGGER delivery_catalog_handover
AFTER INSERT ON catalog_approver_handovers
BEGIN
  INSERT OR IGNORE INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
  SELECT
    'catalog-handover:' || NEW.request_id || ':' || NEW.content_version || ':' ||
      NEW.step_index || ':' || NEW.old_user_id || ':' || NEW.successor_id || ':' || NEW.event_seq,
    'catalog.approval_required','catalog_request',NEW.request_id,NULL,
    json_object(
      'requestId',NEW.request_id,'itemId',r.item_id,'catalogRevision',r.catalog_revision,
      'fromState',r.state,'state',r.state,'workflowState',r.workflow_state,
      'stepIndex',NEW.step_index,'contentVersion',NEW.content_version,
      'handoverSeq',NEW.event_seq,
      'previousApproverId',COALESCE((
        SELECT h.successor_id FROM catalog_approver_handovers h
        WHERE h.request_id = NEW.request_id
          AND h.content_version = NEW.content_version
          AND h.step_index = NEW.step_index
          AND h.old_user_id = NEW.old_user_id
          AND h.event_seq < NEW.event_seq
        ORDER BY h.event_seq DESC LIMIT 1
      ),NEW.old_user_id),'approverId',NEW.successor_id,
      'requesterId',r.requester_id,'managerId',r.manager_id,'ownerId',r.owner_id,
      'ticketId',r.ticket_id,'version',r.version,'source','handover'
    ),
    'catalog.handover:' || NEW.request_id || ':' || NEW.content_version || ':' ||
      NEW.step_index || ':' || NEW.old_user_id || ':' || NEW.successor_id || ':' || NEW.event_seq,
    NEW.occurred_at
  FROM catalog_requests r
  WHERE r.id = NEW.request_id
    AND r.content_version = NEW.content_version
    AND r.step_index = NEW.step_index
    AND r.workflow_state = 'step-' || NEW.step_index;
END;
