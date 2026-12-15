-- The first receipt pins the work even if manager assignment is deferred.
-- For older receipts reconstruct the last version published by that time.
CREATE TABLE surf_fulfillment_pins (
  request_id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL
);
INSERT INTO surf_fulfillment_pins(request_id,revision)
  SELECT o.target_id,COALESCE((SELECT max(f.revision) FROM fulfillment_templates f
    WHERE f.item_id=json_extract(o.detail,'$.item') AND f.created_at<=o.occurred_at),0)
  FROM operations o WHERE o.action='catalog.submit' AND json_extract(o.detail,'$.item') LIKE 'trial-%';

CREATE TRIGGER surf_pin_work AFTER INSERT ON operations
WHEN NEW.action='catalog.submit' AND json_extract(NEW.detail,'$.item') LIKE 'trial-%'
BEGIN
  INSERT INTO surf_fulfillment_pins(request_id,revision)
    SELECT NEW.target_id,COALESCE(max(revision),0) FROM fulfillment_templates
    WHERE item_id=json_extract(NEW.detail,'$.item');
END;


-- One current assignment per pending step. Match the effective approver
-- and handover generation used by catalog-approver.ts and catalogStageScope.
CREATE VIEW surf_mail_stages AS
SELECT r.id,
  COALESCE((SELECT h.successor_id FROM catalog_approver_handovers h
    WHERE h.request_id=r.id AND h.content_version=r.content_version AND h.step_index=r.step_index
      AND h.old_user_id=json_extract(r.route_json,'$.steps[' || r.step_index || '].approver_id')
    ORDER BY h.occurred_at DESC,h.rowid DESC LIMIT 1),
    json_extract(r.route_json,'$.steps[' || r.step_index || '].approver_id')) AS approver,
  'catalog-approval:' || r.id || ':workflow:' || r.content_version || ':' ||
    r.step_index || ':' || r.workflow_state || COALESCE((
      SELECT ':handover:' || MAX(h.event_seq) FROM catalog_approver_handovers h
      WHERE h.request_id=r.id AND h.content_version=r.content_version AND h.step_index=r.step_index
    ),'') || ':email:' AS prefix
FROM catalog_requests r WHERE r.workflow_state LIKE 'step-%' AND r.step_index IS NOT NULL;

-- A direct assignment has no grant. Never infer one for an old delegate
-- message, even when the same people are involved in the next delegation.
CREATE VIEW surf_valid_approval_messages AS
SELECT m.id,m.recipient_user_id,m.target_id
FROM delivery_messages m JOIN surf_mail_stages stage ON stage.id=m.target_id
WHERE m.channel='email' AND m.target_type='catalog_request'
  AND m.dedupe_key=stage.prefix || m.recipient_user_id || ':approval_request' ||
    CASE WHEN m.recipient_user_id=stage.approver THEN ''
    ELSE (SELECT ':grant:' || d.id FROM catalog_approval_delegations d
      WHERE d.delegator_id=stage.approver AND d.delegate_id=m.recipient_user_id
        AND d.state='active' AND d.starts_at<=strftime('%FT%H:%M:%fZ','now')
        AND d.ends_at>=strftime('%FT%H:%M:%fZ','now')
      ORDER BY d.starts_at DESC,d.id LIMIT 1) END;

DROP VIEW surf_current_approval_mail;
CREATE VIEW surf_current_approval_mail AS
SELECT v.id,v.recipient_user_id,v.target_id
FROM surf_valid_approval_messages v JOIN delivery_messages m ON m.id=v.id
JOIN delivery_sink s ON s.message_id=v.id
WHERE m.status='delivered' AND s.channel='email'
  AND instr(s.body,'#request/' || v.target_id || '?mail=' || v.id)>0
  AND julianday(s.created_at) <= julianday('now')
  AND julianday(s.created_at) > julianday('now','-1 day')
  AND NOT EXISTS (SELECT 1 FROM surf_mail_decisions used WHERE used.message_id=v.id);

-- Re-evaluate existing pending steps at the start of a new delegation.
-- Existing direct messages keep their key, including across upgrades.
CREATE VIEW surf_grant_notices AS
SELECT 'grant:' || d.id || ':' || stage.id AS id,stage.id AS request_id,
  d.id AS grant_id,d.delegator_id,max(d.created_at,d.starts_at) AS due
FROM surf_mail_stages stage JOIN catalog_approval_delegations d ON d.delegator_id=stage.approver
WHERE d.state='active' AND d.ends_at>=strftime('%FT%H:%M:%fZ','now');

INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
  SELECT id,'catalog.approval_required','catalog_request',request_id,delegator_id,
    json_object('grantId',grant_id),id,due FROM surf_grant_notices;

CREATE TRIGGER surf_notify_delegate AFTER INSERT ON catalog_approval_delegations
BEGIN
  INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT id,'catalog.approval_required','catalog_request',request_id,delegator_id,
      json_object('grantId',grant_id),id,due FROM surf_grant_notices WHERE grant_id=NEW.id;
END;
