-- Preserve recorded SLA events and fixed reports. Only new public replies
-- by eligible staff other than the actual requester can start this event.
DROP TRIGGER ticket_sla_first_response;
CREATE TRIGGER ticket_sla_first_response AFTER INSERT ON replies
WHEN NEW.visibility = 'public' AND EXISTS (
  SELECT 1 FROM tickets t
  JOIN ticket_sla s ON s.ticket_id = t.id
  JOIN users author ON author.id = NEW.author_id
  WHERE t.id = NEW.ticket_id AND t.requester_id <> author.id
    AND s.first_response_at IS NULL AND author.active = 1
    AND (author.role = 'admin' OR (author.role = 'agent' AND EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = author.id AND m.group_id = t.group_id
    )))
)
BEGIN
  UPDATE ticket_sla SET first_response_at = NEW.created_at, updated_at = NEW.created_at
    WHERE ticket_id = NEW.ticket_id;
  INSERT INTO ticket_sla_events(ticket_id,kind,target,occurred_at,detail)
    VALUES (NEW.ticket_id,'first_response','first_response',NEW.created_at,json_object('replyId',NEW.id));
END;
