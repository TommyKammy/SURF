-- Undirected, non-owning relationship. History stays in operations.
CREATE TABLE surf_ticket_links (
  first_id TEXT NOT NULL REFERENCES tickets(id),
  second_id TEXT NOT NULL REFERENCES tickets(id),
  event_id TEXT NOT NULL UNIQUE REFERENCES operations(event_id),
  PRIMARY KEY(first_id,second_id),
  CHECK (first_id < second_id)
);
CREATE INDEX surf_ticket_links_reverse ON surf_ticket_links(second_id,first_id);

-- Also normalize moves made by a directory change or a published rule.
-- Updating the status closes any open SLA pause via the normal SLA trigger.
DROP TRIGGER surf_incident_status;
CREATE TRIGGER surf_incident_status AFTER UPDATE OF status,assignee_id ON tickets
WHEN (OLD.group_id=NEW.group_id OR NEW.status IN ('resolved','closed'))
 AND (NEW.status <> OLD.status OR (NEW.assignee_id IS NOT NULL AND OLD.assignee_id IS NULL))
BEGIN
  UPDATE surf_incidents SET state = CASE
    WHEN NEW.status='pending' THEN 'waiting_vendor'
    WHEN NEW.status IN ('resolved','closed') THEN NEW.status
    WHEN NEW.assignee_id IS NOT NULL THEN 'working' ELSE 'open' END,
    since=NEW.updated_at
  WHERE ticket_id=NEW.id AND (NEW.status <> OLD.status OR state='open');
END;

CREATE TRIGGER surf_incident_move AFTER UPDATE OF group_id ON tickets
WHEN OLD.group_id <> NEW.group_id AND NEW.status IN ('open','pending')
  AND EXISTS (SELECT 1 FROM surf_incidents WHERE ticket_id=NEW.id)
BEGIN
  UPDATE tickets SET status='open',assignee_id=NULL
    WHERE id=NEW.id AND (status <> 'open' OR assignee_id IS NOT NULL);
  UPDATE surf_incidents SET state='open',since=NEW.updated_at WHERE ticket_id=NEW.id;
END;
