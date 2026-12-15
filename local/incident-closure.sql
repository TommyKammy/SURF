-- Changes within a state do not restart the timer. A leave/re-enter pair
-- must be distinguishable even when it has the same millisecond timestamp.
ALTER TABLE surf_incidents ADD COLUMN cycle INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER surf_incident_cycle AFTER UPDATE OF state ON surf_incidents
WHEN OLD.state<>NEW.state
BEGIN
  UPDATE surf_incidents SET cycle=OLD.cycle+1 WHERE ticket_id=NEW.ticket_id;
END;

CREATE TABLE surf_followups (
  id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES tickets(id),
  cycle INTEGER NOT NULL,
  since TEXT NOT NULL,
  version INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('prompt','timeout','close')),
  operation TEXT NOT NULL REFERENCES operations(event_id),
  occurred_at TEXT NOT NULL,
  UNIQUE(ticket_id,cycle,action)
);
CREATE INDEX surf_followups_operation ON surf_followups(operation);
CREATE TRIGGER surf_followups_no_update BEFORE UPDATE ON surf_followups
BEGIN SELECT RAISE(ABORT,'Append-only follow-ups'); END;
CREATE TRIGGER surf_followups_no_delete BEFORE DELETE ON surf_followups
BEGIN SELECT RAISE(ABORT,'Append-only follow-ups'); END;

-- Reserve the normal status event's dedupe key for a close, so the existing
-- ticket trigger cannot also send a generic close message to the requester.
CREATE TRIGGER surf_followup_record AFTER INSERT ON surf_followups
BEGIN
  INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT NEW.id,'ticket.status.changed','ticket',t.id,NULL,
      json_object('ticketId',t.id,'requesterId',t.requester_id,'followup',NEW.action,
        'fromStatus',t.status,'status',CASE WHEN NEW.action='prompt' THEN t.status ELSE 'closed' END,
        'cycle',NEW.cycle,'since',NEW.since,'operation',NEW.operation),
      CASE WHEN NEW.action='prompt' THEN NEW.id ELSE 'ticket.status:' || t.id || ':' || (NEW.version+1) END,
      NEW.occurred_at FROM tickets t WHERE t.id=NEW.ticket_id;
  UPDATE tickets SET status='closed',version=version+1,updated_at=NEW.occurred_at,
    resolved_at=COALESCE(resolved_at,NEW.occurred_at)
    WHERE id=NEW.ticket_id AND NEW.action<>'prompt' AND version=NEW.version;
END;
