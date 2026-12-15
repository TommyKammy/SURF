-- The local sink is proof of delivery. The ID in the link grants no authority.
CREATE INDEX surf_submit_actor ON operations(target_id,actor_id) WHERE action='catalog.submit';
CREATE TABLE surf_mail_decisions (
  message_id TEXT PRIMARY KEY NOT NULL REFERENCES delivery_messages(id),
  event_id TEXT UNIQUE NOT NULL REFERENCES operations(event_id)
);
CREATE VIEW surf_current_approval_mail AS
SELECT m.id, m.recipient_user_id, m.target_id
FROM delivery_messages m JOIN delivery_sink s ON s.message_id=m.id
JOIN catalog_requests r ON r.id=m.target_id
WHERE m.status='delivered' AND m.channel='email' AND m.target_type='catalog_request'
  AND s.channel='email' AND instr(s.body,'#request/' || r.id || '?mail=' || m.id)>0
  AND julianday(s.created_at) <= julianday('now')
  AND julianday(s.created_at) > julianday('now','-1 day')
  AND r.workflow_state LIKE 'step-%' AND r.step_index IS NOT NULL
  AND m.dedupe_key='catalog-approval:' || r.id || ':workflow:' || r.content_version || ':' ||
    r.step_index || ':' || r.workflow_state || COALESCE((
      SELECT ':handover:' || MAX(h.event_seq) FROM catalog_approver_handovers h
      WHERE h.request_id=r.id AND h.content_version=r.content_version AND h.step_index=r.step_index
    ),'') || ':email:' || m.recipient_user_id || ':approval_request'
  AND NOT EXISTS (SELECT 1 FROM surf_mail_decisions used WHERE used.message_id=m.id);

-- Keep the previous server policy to invalidate only the affected approvals
-- on restart, including removal of a resource or its entire owner directory.
CREATE TABLE surf_catalog_owner_policy (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  owners TEXT NOT NULL CHECK(json_valid(owners))
);
INSERT INTO surf_catalog_owner_policy VALUES(1,'{}');
CREATE TABLE surf_owner_resets (
  request_id TEXT NOT NULL REFERENCES catalog_requests(id),
  version INTEGER NOT NULL,
  occurred_at TEXT NOT NULL,
  PRIMARY KEY(request_id,version)
);
CREATE TRIGGER surf_change_catalog_owners AFTER UPDATE OF owners ON surf_catalog_owner_policy
WHEN NEW.owners<>OLD.owners
BEGIN
  INSERT INTO surf_owner_resets(request_id,version,occurred_at)
  SELECT r.id,r.version,strftime('%FT%H:%M:%fZ','now')
  FROM catalog_requests r
  JOIN catalog_submissions s ON s.request_id=r.id AND s.content_version=r.content_version
  JOIN json_each(r.route_json,'$.steps') step
  LEFT JOIN json_each(OLD.owners) previous ON previous.key=r.item_id
  LEFT JOIN json_each(NEW.owners) current ON current.key=r.item_id
  WHERE r.workflow_state LIKE 'step-%' AND r.item_id LIKE 'trial-%'
    AND json_extract(step.value,'$.title') IN ('オーナー','入力管理者')
    AND (previous.key IS NOT NULL OR current.key IS NOT NULL)
    AND json_extract(step.value,'$.approver_id') IS NOT CASE WHEN current.key IS NULL THEN 'service-owner'
      ELSE (SELECT value FROM json_each(current.value)
        WHERE key=CASE WHEN json_extract(step.value,'$.title')='入力管理者'
          THEN json_extract(s.answers_json,'$.name') ELSE '*' END) END;
  UPDATE catalog_requests SET state='returned',workflow_state='returned',step_index=NULL,
    version=version+1,updated_at=strftime('%FT%H:%M:%fZ','now')
  WHERE EXISTS (SELECT 1 FROM surf_owner_resets reset
    WHERE reset.request_id=catalog_requests.id AND reset.version=catalog_requests.version);
END;
