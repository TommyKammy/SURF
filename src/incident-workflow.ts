import { priorityPairs } from './automation.js';
import { choice, integer } from './http.js';
import { committed, statement, type Context } from './store.js';

export const incidentStates = ['open','working','waiting_user','waiting_vendor','replied','resolved','closed'] as const;
type State = typeof incidentStates[number];

export function incidentStatus(value: unknown) {
  const state = choice(value,incidentStates);
  const status = state === 'waiting_vendor' ? 'pending'
    : state === 'resolved' || state === 'closed' ? state : 'open';
  return {state,status} as const;
}

// Only the vendor wait uses the legacy paused state. Keep the original
// generated priority column authoritative for queues, automations and scans.
export function incidentLevels(body: Record<string,unknown>, matrix?: number[][], prior?: Record<string,unknown>) {
  const impact = integer(body.impact,1,matrix ? 4 : 3);
  const urgency = integer(body.urgency,1,matrix ? 4 : 3);
  const unchanged = prior && prior.impact === impact && prior.urgency === urgency;
  const [storedImpact,storedUrgency] = matrix
    ? priorityPairs[unchanged ? Number(prior.priority) : matrix[impact-1][urgency-1]]
    : [impact,urgency];
  return { impact,urgency,storedImpact,storedUrgency };
}

export function startIncident(ctx:Context, event:string, id:string, now:string, impact:number, urgency:number) {
  const matrix = ctx.company?.priorities;
  const writes = [statement(ctx, `INSERT INTO surf_incidents(ticket_id,state,since,matrix,impact,urgency)
    SELECT id,CASE WHEN assignee_id IS NULL THEN 'open' ELSE 'working' END,?,?,?,?
    FROM tickets WHERE id=? AND ${committed}`,
    now,matrix ? JSON.stringify(matrix) : null,matrix ? impact : null,matrix ? urgency : null,id,event)];
  if (matrix) {
    // Snapshot the final initial priority after created-rules. A disabled
    // legacy policy must not silently remove the profile's SLA.
    writes.push(statement(ctx, `INSERT INTO ticket_sla(ticket_id,priority,policy_revision,
      first_response_minutes,resolution_minutes,calendar_revision,alert_lead_minutes,
      escalation_after_minutes,escalation_group_id,created_at,updated_at)
      SELECT t.id,t.priority,1,
        CASE t.priority WHEN 1 THEN 60 WHEN 2 THEN 240 WHEN 3 THEN 480 ELSE 1440 END,
        CASE t.priority WHEN 1 THEN 240 WHEN 2 THEN 720 WHEN 3 THEN 1440 ELSE 4320 END,
        c.revision,c.alert_lead_minutes,c.escalation_after_minutes,c.escalation_group_id,t.created_at,t.updated_at
      FROM tickets t JOIN sla_calendar_state s ON s.id=1
      JOIN sla_calendar_revisions c ON c.revision=s.current_revision
      WHERE t.id=? AND ${committed}
      ON CONFLICT(ticket_id) DO UPDATE SET priority=excluded.priority,policy_revision=excluded.policy_revision,
        first_response_minutes=excluded.first_response_minutes,resolution_minutes=excluded.resolution_minutes`,id,event));
  }
  return writes;
}

export function changeIncident(ctx:Context,event:string,id:string,now:string,state:State,impact:number,urgency:number) {
  return statement(ctx,`UPDATE surf_incidents SET
    since=CASE WHEN state<>? THEN ? ELSE since END,state=?,
    impact=CASE WHEN matrix IS NOT NULL THEN ? END,urgency=CASE WHEN matrix IS NOT NULL THEN ? END
    WHERE ticket_id=? AND ${committed}`,state,now,state,impact,urgency,id,event);
}
