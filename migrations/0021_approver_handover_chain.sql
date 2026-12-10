-- Forward repair for databases that applied the earlier 0006 approval runtime.
--
-- The first 0006 distribution keyed catalog_approver_handovers by
-- (request_id, content_version, step_index, old_user_id). The approval runtime
-- already writes a second row with the original pinned approver as old_user_id
-- when a successor is handed over again, so the old four-column key silently
-- dropped the second handover. The current 0006 keys the same rows by
-- (request_id, content_version, step_index, old_user_id, successor_id).
--
-- Rebuild the table in place so an old database keeps every existing handover
-- row, its foreign keys, its rowid order and the successor lookup index. The
-- same SQL is a no-op in meaning on a fresh database that already has the
-- five-column key. No request, approval, operation or handover row is deleted.
--
-- A handover back to the originally pinned approver is also possible. It is
-- recorded as old_user_id = successor_id for that pinned step, after the
-- earlier rows, so readers that filter old_user_id to the pinned approver
-- still resolve the current person. The strict inequality check from the
-- earlier table would reject that audit row, so this repair intentionally keeps
-- the five-column key and foreign keys but allows the return-to-original row.
CREATE TABLE IF NOT EXISTS catalog_approver_handovers (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  content_version INTEGER NOT NULL CHECK (content_version > 0),
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (request_id, content_version, step_index, old_user_id, successor_id)
);

-- Remove the old triggers before the short window where the table is renamed;
-- they are recreated with the chain-aware bodies below. The delivery trigger
-- is attached to the handover table, so dropping that table would remove it;
-- recreate the 0020 definition byte-for-byte after the rename.
DROP TRIGGER IF EXISTS catalog_request_manager_handover;
DROP TRIGGER IF EXISTS catalog_request_owner_handover;
DROP TRIGGER IF EXISTS delivery_catalog_handover;

DROP TABLE IF EXISTS catalog_approver_handovers_0021;
CREATE TABLE catalog_approver_handovers_0021 (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  content_version INTEGER NOT NULL CHECK (content_version > 0),
  step_index INTEGER NOT NULL CHECK (step_index >= 0),
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (request_id, content_version, step_index, old_user_id, successor_id)
);
INSERT INTO catalog_approver_handovers_0021
  (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
SELECT request_id,content_version,step_index,old_user_id,successor_id,occurred_at
FROM catalog_approver_handovers
ORDER BY rowid;
DROP TABLE catalog_approver_handovers;
ALTER TABLE catalog_approver_handovers_0021 RENAME TO catalog_approver_handovers;
CREATE INDEX catalog_approver_handover_successor
  ON catalog_approver_handovers(successor_id, occurred_at DESC);

-- The old triggers only recorded a handover when the updated manager/owner was
-- still the approver pinned in route_json. A second handover starts from the
-- first successor, which no longer matches that pinned id, so the chain stopped
-- after one row. Record both the direct handover and every existing handover
-- row whose successor is now being handed over. The carried row keeps the
-- original pinned old_user_id, which is the id the runtime and inbox filter on.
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
  SELECT h.request_id,h.content_version,h.step_index,h.old_user_id,NEW.manager_id,NEW.updated_at
  FROM catalog_approver_handovers h
  WHERE h.request_id = NEW.id
    AND h.content_version = NEW.content_version
    AND h.successor_id = OLD.manager_id;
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
  SELECT h.request_id,h.content_version,h.step_index,h.old_user_id,NEW.owner_id,NEW.updated_at
  FROM catalog_approver_handovers h
  WHERE h.request_id = NEW.id
    AND h.content_version = NEW.content_version
    AND h.successor_id = OLD.owner_id;
END;

CREATE TRIGGER delivery_catalog_handover
AFTER INSERT ON catalog_approver_handovers
BEGIN
  INSERT OR IGNORE INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
  SELECT
    'catalog-handover:' || NEW.request_id || ':' || NEW.content_version || ':' ||
      NEW.step_index || ':' || NEW.old_user_id || ':' || NEW.successor_id,
    'catalog.approval_required','catalog_request',NEW.request_id,NULL,
    json_object(
      'requestId',NEW.request_id,'itemId',r.item_id,'catalogRevision',r.catalog_revision,
      'fromState',r.state,'state',r.state,'workflowState',r.workflow_state,
      'stepIndex',NEW.step_index,'contentVersion',NEW.content_version,
      'previousApproverId',NEW.old_user_id,'approverId',NEW.successor_id,
      'requesterId',r.requester_id,'managerId',r.manager_id,'ownerId',r.owner_id,
      'ticketId',r.ticket_id,'version',r.version,'source','handover'
    ),
    'catalog.handover:' || NEW.request_id || ':' || NEW.content_version || ':' ||
      NEW.step_index || ':' || NEW.old_user_id || ':' || NEW.successor_id,
    NEW.occurred_at
  FROM catalog_requests r
  WHERE r.id = NEW.request_id
    AND r.content_version = NEW.content_version
    AND r.step_index = NEW.step_index
    AND r.workflow_state = 'step-' || NEW.step_index;
END;
