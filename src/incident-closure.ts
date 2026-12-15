import { loanGate } from './equipment-loans.js';
import { deviceGate } from './device-work.js';
import { equipmentGate, tasksComplete } from './fulfillment.js';
import { activeActor, committed, rows, staffTicket, statement, type Context } from './store.js';

export const followupPrefix = 'incident-followup:';

// An arbitrary link is visible from both sides. Only its originating ticket
// waits for the target, otherwise two active tickets could never be resolved.
export function completionBlock(alias:string, owner:string) {
  return `CASE
    WHEN NOT EXISTS (SELECT 1 FROM users a JOIN memberships m ON m.user_id=a.id
      JOIN support_groups g ON g.id=m.group_id JOIN surf_reply_policy policy
      WHERE a.id=${owner} AND m.group_id=${alias}.group_id AND g.active=1 AND a.active=1
      AND a.role IN ('agent','admin') AND a.id NOT IN (SELECT value FROM json_each(policy.approvers)))
      THEN 'owner'
    WHEN NULLIF(trim(${alias}.category),'') IS NULL THEN 'category'
    WHEN NOT ${tasksComplete(alias)} THEN 'tasks'
    WHEN EXISTS (SELECT 1 FROM delivery_work_jobs j WHERE j.ticket_id=${alias}.id
      AND j.state NOT IN ('succeeded','rejected','cancelled')) THEN 'jobs'
    WHEN EXISTS (SELECT 1 FROM surf_current_links l JOIN tickets other ON other.id=l.destination
      WHERE l.origin=${alias}.id AND other.status NOT IN ('resolved','closed')) THEN 'linked'
    END`;
}

// Ordinary tickets retain their pre-existing rules. The editor can select
// the assignee in the same save that resolves a ticket.
export function completionGate(ctx:Context, alias='t', owner=alias+'.assignee_id') {
  return ctx.company ? `${deviceGate(alias)}${loanGate(alias)}${equipmentGate(ctx,alias)} AND NOT EXISTS (SELECT 1 FROM surf_contract_jobs cj WHERE cj.ticket_id=${alias}.id AND cj.status<>'verified')
    AND (NOT EXISTS (SELECT 1 FROM surf_incidents WHERE ticket_id=${alias}.id)
    OR (${completionBlock(alias,owner)}) IS NULL)` : '';
}

export async function completionInfo(ctx:Context,id:string) {
  return statement(ctx,`SELECT ${completionBlock('t','t.assignee_id')} AS reason,
    EXISTS (SELECT 1 FROM surf_followups f WHERE f.ticket_id=t.id AND f.cycle=i.cycle
      AND f.action='prompt') AS prompted
    FROM tickets t JOIN surf_incidents i ON i.ticket_id=t.id JOIN users u ON ${activeActor}
    WHERE t.id=? AND ${staffTicket}`,ctx.actor.id,id).first();
}

type Candidate = {id:string; cycle:number; since:string; version:number; action:string};
const hours = (now:string,count:number) => new Date(Date.parse(now)-count*3600000).toISOString();

// Check the same predicates in the read and in the commit. A concurrent
// edit invalidates the snapshot. The next scan will see the new version.
const eligible = `i.state IN ('waiting_user','resolved') AND i.since<=?
    AND t.merged_into_id IS NULL AND t.parent_ticket_id IS NULL
    AND EXISTS (SELECT 1 FROM surf_reply_policy WHERE enabled=1)
    AND ((i.state='waiting_user' AND t.status='open') OR (i.state='resolved' AND t.status='resolved'))
    AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.ticket_id=t.id AND r.visibility='public'
      AND r.author_id=t.requester_id AND r.created_at>i.since)
    AND (CASE WHEN i.state='waiting_user' AND i.since>? THEN
      NOT EXISTS (SELECT 1 FROM surf_followups f WHERE f.ticket_id=i.ticket_id AND f.cycle=i.cycle AND f.action='prompt')
      ELSE (${completionBlock('t','t.assignee_id')}) IS NULL END)`;

export async function dueFollowups(ctx:Context,now:string,limit:number):Promise<Candidate[]> {
  if (!ctx.company?.intake) return [];
  const deadline=hours(now,240);
  return rows<Candidate>(statement(ctx,`SELECT t.id,i.cycle,i.since,t.version,
    CASE WHEN i.state='resolved' THEN 'close' WHEN i.since<=? THEN 'timeout' ELSE 'prompt' END AS action
    FROM surf_incidents i JOIN tickets t ON t.id=i.ticket_id
    WHERE ${eligible} ORDER BY i.since,t.id LIMIT ?`,deadline,hours(now,48),deadline,limit));
}

export function recordFollowups(ctx:Context,items:Candidate[],event:string,now:string) {
  const deadline=hours(now,240);
  return statement(ctx,`INSERT INTO surf_followups(id,ticket_id,cycle,since,version,action,operation,occurred_at)
    SELECT '${followupPrefix}' || (j.value->>'$.action') || ':' || i.cycle || ':' || t.id,
      t.id,i.cycle,i.since,t.version,j.value->>'$.action',?,?
    FROM json_each(?) j JOIN tickets t ON t.id=(j.value->>'$.id')
    JOIN surf_incidents i ON i.ticket_id=t.id
    WHERE t.version=(j.value->>'$.version') AND i.cycle=(j.value->>'$.cycle')
      AND i.since=(j.value->>'$.since') AND ${committed}
      AND ${eligible}`,event,now,JSON.stringify(items),event,hours(now,48),deadline);
}

// The requester, state generation, notification preference and remaining
// response window are rechecked both at fan-out and inside the sink write.
export const followupCurrent = `EXISTS (SELECT 1 FROM surf_followups f
  JOIN surf_incidents i ON i.ticket_id=f.ticket_id JOIN surf_reply_policy p ON p.enabled=1
  WHERE f.id=e.id AND f.ticket_id=t.id AND t.merged_into_id IS NULL
    AND t.requester_id=u.id AND t.requester_id=json_extract(e.payload,'$.requesterId')
    AND u.active=1 AND COALESCE((SELECT email FROM delivery_preferences
      WHERE user_id=u.id AND kind='status_change'),1)=1
    AND ((f.action='prompt' AND i.state='waiting_user' AND i.cycle=f.cycle AND i.since=f.since
        AND i.since>?)
      OR (f.action<>'prompt' AND i.state='closed' AND i.cycle=f.cycle+1 AND t.status='closed')))`;

export const waitCutoff = (now:string) => hours(now,240);
