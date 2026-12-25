import { commitSubmission, type SubmissionContext } from './draft-submission.js';
import { notSubmitter } from './request-access.js';
import { conflict, field, forbidden, integer, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';
import { noteWrite, reasonRecorded } from './audit-notes.js';
import { ticketParticipant } from './company.js';
import { resolveWorkflowRoute, type ApprovalWorkflow, type Directory } from './catalog-publication.js';

export const deskOperator = `(u.role='admin' OR (u.role='agent' AND EXISTS (
  SELECT 1 FROM memberships m JOIN support_groups g ON g.id=m.group_id
  WHERE m.user_id=u.id AND g.id='helpdesk' AND g.active=1))) AND ${ticketParticipant(true,'u.id')}`;

export const noManager = `NOT EXISTS (SELECT 1 FROM users boss WHERE boss.id=p.manager_id
  AND boss.id<>p.id AND boss.active=1 AND boss.role IN ('agent','admin'))`;

export interface QueueEntry {
  id:string; requester_id:string; requester_name:string; item_id:string; catalog_revision:number;
  version:number; content_version:number; created_at:string; answers_json:string; state:'routing'|'cancelled'; updated_at:string; title:string; can_route:number;
}

export function submissionInput(ctx:SubmissionContext, item:string, revision:number, answers:unknown, requester:string) {
  return [item,revision,answers,...(requester===ctx.actor.id ? [] : [requester]),
    ...(ctx.draft ? [ctx.draft.id,ctx.draft.reviewId] : [])];
}

export async function holdRequest(ctx:SubmissionContext, item:string, revision:number, answers:unknown, requester:string) {
  const id=crypto.randomUUID();
  const result=await commitSubmission(ctx,{
    action:'catalog.submit',target:id,input:submissionInput(ctx,item,revision,answers,requester),
    gate:`SELECT 1 FROM users p WHERE p.id=? AND p.active=1 AND ${noManager}
      ${requester!==ctx.actor.id ? "AND p.role='requester'" : ''}`,
    gateArgs:[requester],
    detail:"json_object('item',?,'requesterId',?,'catalogRevision',?,'contentVersion',1,'state','routing','reason','manager_unavailable')",
    detailArgs:[item,requester,revision],
    write:(event,at)=>[statement(ctx,`INSERT INTO surf_manager_queue
      (id,item_id,catalog_revision,requester_id,answers_json,created_at,updated_at,submit_event)
      SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,id,item,revision,requester,JSON.stringify(answers),at,at,event,event)],
  });
  return json(result,result.replay?200:201);
}

// No new submission or approver until the desk explicitly starts the route.
// The previous content remains immutable, including its return decision.
export async function holdReturned(ctx:Context,id:string,version:number,answers:unknown,input:unknown) {
  return json(await commit(ctx,{
    action:'catalog.resubmit',target:id,input,
    gate:`SELECT 1 FROM catalog_requests r JOIN users p ON p.id=r.requester_id
      WHERE r.id=? AND r.version=? AND r.workflow_state='returned' AND r.state='returned'
        AND p.id=? AND p.active=1 AND ${noManager}`,
    gateArgs:[id,version,ctx.actor.id],
    detail:"json_object('from','returned','state','routing','reason','manager_unavailable')",
    write:(event,at)=>[
      statement(ctx,`INSERT INTO surf_manager_queue
        (id,item_id,catalog_revision,requester_id,answers_json,created_at,updated_at,submit_event,version,content_version)
        SELECT r.id,r.item_id,r.catalog_revision,r.requester_id,?,r.created_at,?,o.event_id,r.version+1,r.content_version
        FROM catalog_requests r JOIN operations o ON o.target_id=r.id AND o.action='catalog.submit'
        WHERE r.id=? AND ${committed}
        ON CONFLICT(id) DO UPDATE SET state='routing',updated_at=excluded.updated_at,
          answers_json=excluded.answers_json,approver_id=NULL,finish_event=NULL,
          version=excluded.version,content_version=excluded.content_version`,JSON.stringify(answers),at,id,event),
      statement(ctx,`UPDATE catalog_requests SET workflow_state='routing',step_index=NULL,
        version=version+1,updated_at=? WHERE id=? AND ${committed}`,at,id,event),
    ],
  }));
}

const independentDesk=`${deskOperator} AND ${notSubmitter('q.id','u.id')}`;
export const queueVisible=`(p.id=u.id OR u.role='admin' OR (q.state='routing' AND ${independentDesk}))`;
const queueJoin=`FROM surf_manager_queue q JOIN users p ON p.id=q.requester_id
  JOIN catalog_revisions v ON v.item_id=q.item_id AND v.revision=q.catalog_revision
  JOIN users u ON ${activeActor}`;

export async function queueList(ctx:Context,mode:string) {
  const canRoute=!!ctx.company && ['agent','admin'].includes(ctx.actor.role) &&
    !!await statement(ctx,`SELECT 1 FROM users u WHERE ${activeActor} AND ${deskOperator}`,ctx.actor.id).first();
  if(mode==='routing' && !canRoute) forbidden();
  if(!ctx.company || mode==='approval') return {requests:[],canRoute};
  const filter=mode==='routing' ? `q.state='routing' AND ${independentDesk} AND p.id<>u.id` :
    mode==='all' ? "u.role='admin'" : 'p.id=u.id';
  const requests=await rows<Record<string,unknown>>(statement(ctx,`SELECT q.id,v.title,q.state,q.updated_at,
    p.name AS requester_name,q.content_version ${queueJoin} WHERE (q.state='routing' OR
      (q.state='cancelled' AND NOT EXISTS(SELECT 1 FROM catalog_requests r WHERE r.id=q.id))) AND ${filter}
    ORDER BY q.updated_at ${mode==='routing'?'ASC':'DESC'},q.id LIMIT 101`,ctx.actor.id));
  return {requests,canRoute};
}

export function queueEntry(ctx:Context,id:string) {
  return statement(ctx,`SELECT q.id,q.item_id,q.catalog_revision,q.requester_id,q.state,q.version,q.content_version,q.created_at,q.updated_at,
    p.name AS requester_name,v.title,q.answers_json,
    (q.state='routing' AND ${independentDesk} AND p.id<>u.id) AS can_route
    ${queueJoin} WHERE q.id=? AND q.state<>'routed'
    AND ${queueVisible}`,ctx.actor.id,id).first<QueueEntry>();
}

// Try only explicitly authorized substitutes. If the directory has been
// repaired, the actual manager is the sole choice. Never edit the directory.
export function routingChoices(ctx:Context, requester:string, workflow:ApprovalWorkflow, directory:Directory) {
  const person=directory.users.get(requester);
  if(!person?.active) return [];
  const boss=person.manager_id ? directory.users.get(person.manager_id) : undefined;
  const restored=boss?.active && boss.id!==person.id && ['agent','admin'].includes(boss.role);
  const ids=restored ? [boss.id] : ctx.company?.managerAlternates ?? [];
  return ids.flatMap(id=>{
    if(id===ctx.actor.id || id===person.id) return [];
    const users=new Map(directory.users);
    users.set(person.id,{...person,manager_id:id});
    const route=resolveWorkflowRoute(workflow,person.id,{...directory,users});
    const manager=route.steps.find(s=>s.kind==='manager');
    if(!route.ok || manager?.approver_id!==id) return [];
    return [{id,name:manager.approver_name,route,restored:!!restored}];
  });
}

export async function cancelHeld(ctx:Context,id:string) {
  const body=await jsonInput(ctx.request,['version','reason']);
  const version=integer(body.version,1,2147483647);
  const reason=field(body.reason??'','取消理由',600,0);
  const input=[id,version,null,reason,null];
  const replay=await replayed(ctx,'catalog.cancel',input);
  if(replay) return json(replay);
  const entry=await queueEntry(ctx,id);
  if(!entry) return missing();
  if(entry.requester_id!==ctx.actor.id) forbidden();
  if(version!==entry.version || entry.state!=='routing') conflict();
  return json(await commit(ctx,{
    action:'catalog.cancel',target:id,input,
    gate:"SELECT 1 FROM surf_manager_queue WHERE id=? AND requester_id=? AND version=? AND state='routing'",
    gateArgs:[id,ctx.actor.id,version],
    detail:`json_object('from','routing','state','cancelled'${reasonRecorded(reason)})`,
    write:(event,at)=>[
      statement(ctx,`UPDATE surf_manager_queue SET state='cancelled',updated_at=?,finish_event=?,version=version+1
        WHERE id=? AND ${committed}`,at,event,id,event),
      statement(ctx,`UPDATE catalog_requests SET workflow_state='cancelled',state='cancelled',updated_at=?,version=version+1
        WHERE id=? AND workflow_state='routing' AND ${committed}`,at,id,event),
      ...noteWrite(ctx,event,at,reason),
    ],
  }));
}
