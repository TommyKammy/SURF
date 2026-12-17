import { field, forbidden, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { activeActor, commit, committed, rows, staffTicket, staffTicketAs, statement, type Context } from './store.js';
import { assignedIntake, claimedIntake, assistAfterAssignment } from './assist.js';
import { replyStatements } from './ticket-reply-write.js';

const source = `FROM tickets t JOIN users u ON ${activeActor}
  JOIN surf_incidents i ON i.ticket_id=t.id
  WHERE t.id=? AND t.status IN ('open','pending') AND t.merged_into_id IS NULL AND ${staffTicket}`;

// A handover grants no access to the receiving group's membership or queue.
// Exclude approval-only accounts even when the directory calls them agents.
export const staffedTeam = `FROM support_groups g JOIN memberships m ON m.group_id=g.id
  JOIN users a ON a.id=m.user_id
  WHERE g.active=1 AND a.active=1 AND a.role IN ('agent','admin')
    AND a.id NOT IN (SELECT value FROM json_each(?))`;

export async function handoverOptions(ctx:Context,id:string) {
  if (ctx.actor.role === 'requester') forbidden();
  const excluded = JSON.stringify(ctx.company?.approvers ?? []);
  const [ticket,groups,people] = await ctx.db.batch([
    statement(ctx,`SELECT t.version,t.group_id,t.assignee_id ${source}`,ctx.actor.id,id),
    statement(ctx,`SELECT DISTINCT g.id,g.name ${staffedTeam}
      AND EXISTS (SELECT 1 ${source} AND g.id<>t.group_id) ORDER BY g.name`,excluded,ctx.actor.id,id),
    statement(ctx,`SELECT a.id,a.name ${staffedTeam}
      AND EXISTS (SELECT 1 ${source} AND g.id=t.group_id AND a.id IS NOT t.assignee_id)
      ORDER BY a.name,a.id`,excluded,ctx.actor.id,id),
  ]);
  if (!ticket.results.length) missing();
  return json({ticket:ticket.results[0],groups:groups.results,agents:people.results});
}

export async function handover(ctx:Context,id:string) {
  if (ctx.actor.role === 'requester') forbidden();
  const body = await jsonInput(ctx.request,['version','groupId','assigneeId','note']);
  const version = integer(body.version,1,2147483647);
  const group = field(body.groupId,'担当グループ',80);
  const assignee = body.assigneeId === null ? null : field(body.assigneeId,'担当者',80);
  const note = body.note === undefined ? '' : field(body.note,'引継ぎメモ',8000,0);
  // No assignee on a group move. A named successor belongs to the current
  // group. The same gate also handles concurrent removal and reassignment.
  const move = assignee === null;
  const result = await commit(ctx,{
    action:'ticket.handover',target:id,input:[id,version,group,assignee,note],
    gate:`SELECT 1 ${source} AND t.version=? AND EXISTS (SELECT 1 ${staffedTeam}
      AND g.id=? AND ${move ? 'g.id<>t.group_id' : 'g.id=t.group_id AND a.id=? AND a.id IS NOT t.assignee_id'})`,
    gateArgs:[ctx.actor.id,id,version,JSON.stringify(ctx.company?.approvers ?? []),group,...(move ? [] : [assignee])],
    detail:`(SELECT json_object('fromGroup',t.group_id,'group',?,'fromAssignee',t.assignee_id,
      'assignee',?,'fromState',i.state,'state',${move ? "'open'" : "CASE WHEN i.state='open' THEN 'working' ELSE i.state END"},
      'privateNote',?) FROM tickets t JOIN surf_incidents i ON i.ticket_id=t.id WHERE t.id=?)`,
    detailArgs:[group,assignee,Number(!!note),id],
    write:(event,now)=>[
      statement(ctx,`UPDATE tickets SET group_id=?,assignee_id=?,routing_source='manual',
        status=${move ? "'open'" : 'status'},updated_at=?,version=version+1
        WHERE id=? AND ${committed}`,group,assignee,now,id,event),
      ...(note ? replyStatements(ctx,event,now,id,note,'private') : []),
      ...(assignee && !note ? [assignedIntake(ctx,event,id,now),claimedIntake(ctx,event,id,now)] : []),
    ],
  });
  if (assignee && !note && !result.replay) await assistAfterAssignment(ctx,result.operationId);
  // After transfer the operator may no longer see the ticket. Return only
  // the receipt, including on a retry with the same idempotency key.
  return json(result);
}

const accessiblePair = `t.merged_into_id IS NULL AND other.merged_into_id IS NULL
  AND ${staffTicket} AND ${staffTicketAs('other')}`;
const edge = `l.first_id=min(t.id,other.id) AND l.second_id=max(t.id,other.id)`;
const columns = 'other.id,other.number,other.kind,other.title,other.status,other.version';

export async function relatedTickets(ctx:Context,id:string) {
  return rows(statement(ctx,`SELECT ${columns}, l.event_id AS linkId
    FROM tickets t JOIN users u ON ${activeActor}
    JOIN surf_current_links l ON l.first_id=t.id OR l.second_id=t.id
    JOIN tickets other ON other.id=CASE WHEN l.first_id=t.id THEN l.second_id ELSE l.first_id END
    WHERE t.id=? AND ${accessiblePair} ORDER BY other.number DESC`,ctx.actor.id,id));
}

export async function relatedCandidates(ctx:Context,id:string,url:URL) {
  if (ctx.actor.role === 'requester') forbidden();
  const term = field(url.searchParams.get('q') ?? '','検索語',80,0);
  const [ticket,candidates] = await ctx.db.batch<{version:number}>([
    statement(ctx,`SELECT t.version FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id=? AND t.merged_into_id IS NULL AND ${staffTicket}`,ctx.actor.id,id),
    statement(ctx,`SELECT ${columns} FROM tickets t JOIN users u ON ${activeActor}
      JOIN tickets other ON other.id<>t.id
      WHERE t.id=? AND ${accessiblePair} AND NOT EXISTS (SELECT 1 FROM surf_current_links l WHERE ${edge})
      AND (instr(lower(other.title),lower(?))>0 OR CAST(other.number AS TEXT)=?
        OR printf('%s-%04d',CASE other.kind WHEN 'request' THEN 'REQ' ELSE 'INC' END,other.number)=upper(?))
      ORDER BY other.updated_at DESC,other.number DESC LIMIT 30`,ctx.actor.id,id,term,term,term),
  ]);
  if (!ticket.results.length) missing();
  return json({version:ticket.results[0].version,tickets:candidates.results});
}

export async function updateRelation(ctx:Context,id:string,remove:boolean) {
  if (ctx.actor.role === 'requester' || (remove && ctx.actor.role !== 'admin')) forbidden();
  const body = await jsonInput(ctx.request,['ticketId','version','relatedVersion',...(remove ? ['linkId'] : [])]);
  const other = field(body.ticketId,'関連チケット',36);
  const link = remove ? field(body.linkId,'関連付け',36) : null;
  if (!uuid.test(other) || id===other || (link && !uuid.test(link))) invalid('関連付けを確認してください。');
  const version = integer(body.version,1,2147483647);
  const relatedVersion = integer(body.relatedVersion,1,2147483647);
  const [first,second] = [id,other].sort();
  const result = await commit(ctx,{
    action:remove ? 'ticket.unlink' : 'ticket.link',target:id,input:[id,other,version,relatedVersion,link],
    gate:`SELECT 1 FROM tickets t JOIN users u ON ${activeActor} JOIN tickets other ON other.id=?
      WHERE t.id=? AND t.version=? AND other.version=? AND ${accessiblePair}
        AND ${remove ? "u.role='admin' AND" : 'NOT'} EXISTS (SELECT 1 FROM surf_current_links l
          WHERE ${edge} ${remove ? 'AND l.event_id=?' : ''})`,
    gateArgs:[ctx.actor.id,other,id,version,relatedVersion,...(link ? [link] : [])],
    detail:"json_object('relatedId',?,'previousLink',?)",detailArgs:[other,link],
    write:event=>[remove
      ? statement(ctx,`DELETE FROM surf_ticket_links WHERE event_id=? AND ${committed}`,link,event)
      : statement(ctx,`INSERT INTO surf_ticket_links(first_id,second_id,event_id)
          SELECT ?,?,? WHERE ${committed}`,first,second,event,event)],
  });
  return json(result);
}
