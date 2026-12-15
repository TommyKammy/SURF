-- Only portal tickets enrolled in the company intake have a row. The four
-- original ticket statuses remain the contract for SLA, queues and reports.
CREATE TABLE surf_incidents (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES tickets(id),
  state TEXT NOT NULL CHECK (state IN ('open','working','waiting_user','waiting_vendor','replied','resolved','closed')),
  since TEXT NOT NULL,
  matrix TEXT CHECK (matrix IS NULL OR json_valid(matrix)),
  impact INTEGER CHECK (impact BETWEEN 1 AND 4),
  urgency INTEGER CHECK (urgency BETWEEN 1 AND 4),
  CHECK ((matrix IS NULL AND impact IS NULL AND urgency IS NULL) OR
         (matrix IS NOT NULL AND impact IS NOT NULL AND urgency IS NOT NULL))
);
CREATE INDEX surf_incidents_queue ON surf_incidents(state,since);

-- Earlier portal receipts have no finer wait reason. Preserve the existing
-- clock and leave those tickets on their legacy policy and status vocabulary.

-- Cover acceptance, requester confirmation/reopen, automation and merges.
-- A specific manual substate is applied by the same batch as ticket.update.
CREATE TRIGGER surf_incident_status AFTER UPDATE OF status,assignee_id ON tickets
WHEN NEW.status <> OLD.status OR (NEW.assignee_id IS NOT NULL AND OLD.assignee_id IS NULL)
BEGIN
  UPDATE surf_incidents SET state = CASE
    WHEN NEW.status='pending' THEN 'waiting_vendor'
    WHEN NEW.status IN ('resolved','closed') THEN NEW.status
    WHEN NEW.assignee_id IS NOT NULL THEN 'working' ELSE 'open' END,
    since=NEW.updated_at
  WHERE ticket_id=NEW.id AND (NEW.status <> OLD.status OR state='open');
END;

-- A public reply from the requester resumes the running SLA even when a
-- vendor was being consulted. Existing SLA triggers close the pause.
CREATE TRIGGER surf_incident_reply AFTER INSERT ON replies
WHEN NEW.visibility='public' AND EXISTS (
  SELECT 1 FROM surf_incidents i JOIN tickets t ON t.id=i.ticket_id
  WHERE i.ticket_id=NEW.ticket_id AND t.requester_id=NEW.author_id AND t.merged_into_id IS NULL)
BEGIN
  UPDATE tickets SET status='open',resolved_at=NULL,updated_at=NEW.created_at
    WHERE id=NEW.ticket_id AND status <> 'open';
  UPDATE surf_incidents SET state='replied',since=NEW.created_at
    WHERE ticket_id=NEW.ticket_id AND state <> 'replied';
END;
