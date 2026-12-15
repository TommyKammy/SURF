import { completionBlock } from './incident-closure.js';
import { committed, statement, type Context } from './store.js';

export const guidancePrefix = 'incident-guidance:';

// The address is information for the requester, never a delivery destination.
// Keep the ticket version and owner pinned so a retry cannot repurpose an old case.
export function queueGuidance(ctx:Context,event:string,id:string,now:string,department:string) {
  const key=guidancePrefix+id;
  return statement(ctx,`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    SELECT ?,'ticket.status.changed','ticket',t.id,NULL,
      json_object('ticketId',t.id,'requesterId',t.requester_id,'department',c.department,
        'contact',c.email,'owner',c.owner,'version',t.version,'operation',?),?,?
    FROM tickets t JOIN surf_app_contacts c ON c.department=?
    WHERE t.id=? AND ${committed}`,key,event,key,now,department,id,event);
}

// Aliases e (immutable event), t (ticket), u (requester). Repeat the same
// checks at fan-out, at the mock sink and inside the receipt transaction.
export const guidanceCurrent = `t.id=e.aggregate_id AND e.id='${guidancePrefix}' || t.id
  AND u.id=t.requester_id AND u.active=1 AND t.requester_id=e.payload->>'$.requesterId'
  AND t.version=e.payload->>'$.version' AND t.group_id='helpdesk' AND t.assignee_id IS NULL
  AND t.status='open' AND t.merged_into_id IS NULL AND t.parent_ticket_id IS NULL
  AND EXISTS (SELECT 1 FROM surf_incidents i WHERE i.ticket_id=t.id AND i.state='open'
    AND i.cycle=1 AND i.guidance_message IS NULL)
  AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.ticket_id=t.id)
  AND EXISTS (SELECT 1 FROM surf_reply_policy WHERE enabled=1)
  AND COALESCE((SELECT email FROM delivery_preferences WHERE user_id=u.id AND kind='status_change'),1)=1
  AND EXISTS (SELECT 1 FROM surf_app_contacts c WHERE c.department=e.payload->>'$.department'
    AND c.email=e.payload->>'$.contact' AND c.owner=e.payload->>'$.owner'
    AND c.owner<>t.requester_id AND (${completionBlock('t','c.owner')}) IS NULL)`;

export function resolveGuidance(db:D1Database|D1DatabaseSession,messageId:string,now:string) {
  // Only the delivered message with its own sink receipt can finish the ticket.
  return [
    db.prepare(`UPDATE surf_incidents SET guidance_message=?
      WHERE ticket_id=(SELECT t.id FROM delivery_messages m JOIN delivery_sink s ON s.message_id=m.id
        JOIN delivery_events e ON e.id=m.event_id JOIN tickets t ON t.id=m.target_id
        JOIN users u ON u.id=m.recipient_user_id
        WHERE m.id=? AND m.status='delivered' AND m.delivered_at=? AND m.channel='email'
          AND ${guidanceCurrent})`).bind(messageId,messageId,now),
    db.prepare(`UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=version+1,
        assignee_id=(SELECT e.payload->>'$.owner' FROM delivery_events e WHERE e.id='${guidancePrefix}' || tickets.id)
      WHERE id=(SELECT ticket_id FROM surf_incidents WHERE guidance_message=?) AND status='open'
        AND version=(SELECT e.payload->>'$.version' FROM delivery_events e WHERE e.id='${guidancePrefix}' || tickets.id)`)
      .bind(now,now,messageId),
    // Waive only the human response target for this resolution. The existing
    // assist_reopen_sla trigger restores the original deadline on reopen.
    db.prepare(`UPDATE ticket_sla SET first_response_waived=1
      WHERE first_response_at IS NULL AND resolved_at=? AND ticket_id IN
        (SELECT ticket_id FROM surf_incidents WHERE guidance_message=?)`).bind(now,messageId),
  ];
}
