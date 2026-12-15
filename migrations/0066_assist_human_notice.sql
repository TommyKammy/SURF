-- Assist can end without a public reply or a change to the ticket itself.
-- Use the status-change subscription with an explicit Assist state. Do not
-- copy the question, answer, article or policy into the delivery outbox.
CREATE TRIGGER assist_policy_human_notice AFTER INSERT ON ticket_assist_runs
WHEN NEW.state='ready' AND json_extract(NEW.policy_question,'$.state')='human'
BEGIN
  INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT 'assist-human:'||NEW.id,'ticket.status.changed','ticket',t.id,t.requester_id,
      json_object('ticketId',t.id,'assistState','human'),'assist-human:'||NEW.id,NEW.created_at
    FROM tickets t WHERE t.id=NEW.ticket_id;
END;

-- The routing decision precedes this transition. A successful transfer
-- already has its own assignment event. An intervening staff action must
-- not generate a second handoff. Use the committed turn for the event time.
CREATE TRIGGER assist_dialog_human_notice AFTER UPDATE OF state ON assist_dialogs
WHEN OLD.state='checking' AND NEW.state='human'
BEGIN
  INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT 'assist-human:'||turn.event_id,'ticket.status.changed','ticket',t.id,t.requester_id,
      json_object('ticketId',t.id,'assistState','human'),'assist-human:'||turn.event_id,turn.created_at
    FROM tickets t JOIN assist_dialog_turns turn ON turn.ticket_id=t.id AND turn.step=NEW.step
    WHERE t.id=NEW.ticket_id AND t.version=1 AND t.status='open' AND t.assignee_id IS NULL
      AND t.group_id='helpdesk' AND NOT EXISTS (SELECT 1 FROM assist_escalations e WHERE e.ticket_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.ticket_id=t.id);
END;

-- Resolve ties at the reporting boundary by insertion order.
CREATE INDEX ticket_sla_resolution_history ON ticket_sla_events(ticket_id,occurred_at DESC,id DESC)
  WHERE kind IN ('resolved','reopened');
