-- Only company demo databases. A revision is the monotonically increasing
-- sequence of the synthetic feed, not a Microsoft Graph token.
CREATE TABLE surf_entra_runs (
  revision INTEGER PRIMARY KEY CHECK(revision>0),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  summary TEXT NOT NULL CHECK(json_valid(summary)),
  applied_at TEXT NOT NULL
);
CREATE TABLE surf_entra_bindings (
  external_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id)
);
CREATE TABLE surf_routing_resets (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  version INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('manager','alternate','department')),
  occurred_at TEXT NOT NULL,
  sync_event TEXT REFERENCES operations(event_id),
  PRIMARY KEY(request_id,version)
);
ALTER TABLE surf_manager_queue ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE surf_manager_queue ADD COLUMN content_version INTEGER NOT NULL DEFAULT 1;
UPDATE surf_manager_queue SET version=2 WHERE state='cancelled';

-- Keep the original receipt and answers. Reset the active stage before
-- making the desk entry visible. Old decisions remain append-only.
CREATE TRIGGER surf_hold_changed_route AFTER INSERT ON surf_routing_resets
BEGIN
  INSERT INTO surf_manager_queue
    (id,item_id,catalog_revision,requester_id,answers_json,created_at,updated_at,submit_event,version,content_version)
    SELECT r.id,r.item_id,r.catalog_revision,r.requester_id,s.answers_json,r.created_at,NEW.occurred_at,
      (SELECT event_id FROM operations WHERE target_id=r.id AND action='catalog.submit' LIMIT 1),
      r.version+1,r.content_version
    FROM catalog_requests r JOIN catalog_submissions s ON s.request_id=r.id AND s.content_version=r.content_version
    WHERE r.id=NEW.request_id AND r.version=NEW.version AND r.workflow_state LIKE 'step-%'
    ON CONFLICT(id) DO UPDATE SET state='routing',updated_at=excluded.updated_at,
      answers_json=excluded.answers_json,approver_id=NULL,finish_event=NULL,
      version=excluded.version,content_version=excluded.content_version;
  UPDATE catalog_requests SET workflow_state='routing',step_index=NULL,version=version+1,updated_at=NEW.occurred_at
    WHERE id=NEW.request_id AND version=NEW.version AND workflow_state LIKE 'step-%';
END;

-- Also used on a company restart after changing the nomination policy.
CREATE VIEW surf_pending_managers AS
  SELECT r.id,r.version,r.requester_id,p.manager_id AS registered,
    json_extract(j.value,'$.approver_id') AS nominated,q.approver_id AS manual
  FROM catalog_requests r JOIN users p ON p.id=r.requester_id
    JOIN json_each(r.route_json,'$.steps') j
    LEFT JOIN surf_manager_queue q ON q.id=r.id AND q.state='routed'
  WHERE r.workflow_state LIKE 'step-%' AND json_extract(j.value,'$.kind')='manager';
