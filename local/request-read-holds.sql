-- Existing requests stay on hold across return moves and routing changes.
-- Never edit a source link or the original submission to restore access.
CREATE TABLE surf_request_read_holds (
  request_id TEXT PRIMARY KEY NOT NULL,
  requester_id TEXT NOT NULL REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX surf_request_read_owner ON surf_request_read_holds(requester_id);

CREATE TABLE surf_request_read_releases (
  request_id TEXT NOT NULL REFERENCES surf_request_read_holds(request_id),
  client TEXT NOT NULL,
  source TEXT NOT NULL,
  viewer TEXT NOT NULL,
  coverage TEXT NOT NULL,
  authz INTEGER NOT NULL,
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  PRIMARY KEY(request_id,client)
);

-- Submitted drafts retain an immutable recipient snapshot across upgrades.
INSERT INTO surf_request_read_holds(request_id,requester_id)
SELECT d.request_id,d.recipient_id FROM surf_request_drafts d JOIN users u ON u.id=d.recipient_id
WHERE d.state='submitted' AND (u.department IS NOT d.department OR u.authz_version<>d.authz);

-- For older ordinary requests use recorded directory changes. Historical
-- Entra runs retain the after-image only, so hold a changed identity if
-- its authorization version may also have changed. No raw profile is copied.
INSERT OR IGNORE INTO surf_request_read_holds(request_id,requester_id)
WITH changes AS (
  SELECT target_id AS person,occurred_at AS at FROM operations
  WHERE action='user.update' AND json_extract(detail,'$.before.department') IS NOT json_extract(detail,'$.after.department')
  UNION ALL
  SELECT u.id,e.applied_at FROM surf_entra_runs e JOIN json_each(e.summary,'$.changes') j
    JOIN users u ON u.id=json_extract(j.value,'$.id') AND u.authz_version>1
), last_change AS (
  SELECT person,MAX(at) AS at FROM changes GROUP BY person
)
SELECT o.target_id,o.actor_id FROM operations o JOIN last_change m ON m.person=o.actor_id
WHERE o.action='catalog.submit' AND o.occurred_at<=m.at
  AND NOT EXISTS (SELECT 1 FROM surf_request_drafts d WHERE d.request_id=o.target_id);

CREATE TRIGGER surf_request_transfer AFTER UPDATE OF department ON users
WHEN OLD.department IS NOT NEW.department
BEGIN
  INSERT INTO surf_request_read_holds(request_id,requester_id)
    SELECT id,NEW.id FROM (
      SELECT id FROM catalog_requests WHERE requester_id=NEW.id
      UNION SELECT id FROM surf_manager_queue WHERE requester_id=NEW.id
    ) WHERE 1
    ON CONFLICT(request_id) DO UPDATE SET version=version+1;
  DELETE FROM surf_request_read_releases WHERE request_id IN
    (SELECT request_id FROM surf_request_read_holds WHERE requester_id=NEW.id);
END;
