import { replyAfterCreate, restrictedReply, supported } from './assist-auto-reply.js';
import { caution, dialogueWindow, dialogueScope, exchangeFields, untouched } from './assist-common.js';
import { routeIntake, type IntakeJob } from './assist-escalation.js';
import { localAdvice } from './assist-local.js';
import { restrictedText } from './assist-reply-policy.js';
import { draftEvidence } from './assist-search.js';
import { choice, conflict, field, forbidden, integer, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';

const active = `d.state='asking' AND j.dialogue=1 AND j.state='pending'
  AND j.policy_version=(SELECT max(version) FROM assist_reply_policies)
  AND ${dialogueScope}
  AND ${dialogueWindow} AND ${untouched}`;
const links = `
  JOIN assist_dialogs d ON d.ticket_id=t.id AND d.run_id=j.run_id
  JOIN ticket_assist_runs s ON s.id=d.run_id AND s.ticket_id=t.id`;
const joins = `JOIN assist_reply_jobs j ON j.ticket_id=t.id ${links}`;

export const dialogueState = `CASE WHEN d.state='answered' THEN 'answered' WHEN ${active} THEN 'asking'
  WHEN d.state='checking' AND ${dialogueWindow} AND ${untouched} AND ${dialogueScope}
    AND j.state IN ('pending','running') THEN 'checking' ELSE 'human' END`;

// A timed-out or superseded question never appears actionable, even if
// the worker stopped between committing a turn and checking the article.
export const dialogueColumn = `(SELECT json_object(
    'state',${dialogueState},
    'question',d.question,'step',d.step,'reason',d.reason,'startedAt',d.started_at,
    'provider',j.provider,'articleVersion',j.article_version,
    'exchange',json(CASE WHEN j.state<>'answered' AND (${staffTicket}) THEN json_object(${exchangeFields(false)}) END),
    'turns',json((SELECT json_group_array(json_object('question',question,'answer',answer,'tried',tried))
      FROM (SELECT question,answer,tried FROM assist_dialog_turns WHERE ticket_id=d.ticket_id ORDER BY step))))
  FROM assist_reply_jobs j ${links}
  WHERE j.ticket_id=t.id AND ((u.role='requester' AND u.id=t.requester_id) OR (${staffTicket}))) AS assist_dialog`;

const gate = `SELECT 1 FROM tickets t JOIN users u ON ${activeActor} ${joins}
  WHERE t.id=? AND u.role='requester' AND u.id=t.requester_id AND t.version=? AND d.step=? AND ${active}`;

export async function recordDialogue(ctx:Context, id:string) {
  if (ctx.actor.role !== 'requester') return forbidden();
  const body = await jsonInput(ctx.request,['version','step','action','answer','tried']);
  const version = integer(body.version,1,2147483646);
  const step = integer(body.step,1,2);
  const request = choice(body.action,['answer','human'] as const);
  const answer = field(body.answer ?? '', '回答',160,request==='human'?0:1);
  const tried = field(body.tried ?? '', '試した手順',240,0);
  const action = 'ticket.assist.dialog';
  const input = [id,version,step,request,answer,tried];
  const prior = await replayed(ctx,action,input);
  if (prior) return prior;
  const ticket = await statement(ctx,`SELECT t.id,t.requester_id,t.group_id,t.title,t.description,t.kind,
    t.priority,t.version,t.category,d.run_id AS run,d.step,d.question,j.dialogue,0 AS shadow,
    j.provider AS reply_provider,p.provider AS reply_policy_provider,p.articles AS approvals,
    (SELECT provider FROM assist_reply_policies ORDER BY version DESC LIMIT 1) AS latest_reply_provider,
    r.provider,r.routes,h.consent AS routing_consent,
    (SELECT answer FROM assist_dialog_turns WHERE ticket_id=t.id AND step=1) AS previous
    FROM tickets t JOIN users u ON ${activeActor} ${joins}
    JOIN assist_reply_policies p ON p.version=j.policy_version
    LEFT JOIN assist_routing_jobs h ON h.run_id=d.run_id AND h.state IN ('pending','running')
    LEFT JOIN assist_routing_policies r ON r.version=h.policy_version
    WHERE t.id=? AND t.requester_id=u.id`,ctx.actor.id,id)
    .first<IntakeJob & {step:number;question:string;previous:string|null;approvals:string;
      reply_policy_provider:string;latest_reply_provider:string|null;routing_consent:string|null}>();
  if (!ticket) return missing();
  const external = (value: string|null|undefined) => Boolean(value && value !== 'off' && value !== 'local');
  if (ticket.reply_provider !== 'local' || external(ticket.reply_policy_provider) || external(ticket.latest_reply_provider)) {
    return conflict();
  }
  if (ticket.step!==step || ticket.version!==version) return conflict();

  const answers = [ticket.previous,answer].filter(Boolean).join('\n');
  const combined = {...ticket,title:answers+'\n'+ticket.title};
  const sensitive = restrictedText(answer+'\n'+tried) || restrictedReply(combined);
  const reason = sensitive ? 'restricted' : request==='human' ? 'requested' : tried ? 'tried'
    : caution(combined) ? 'uncertain' : null;
  const {articles,sourceConflict,publication} = reason ? {articles:[],sourceConflict:false,publication:null}
    : await draftEvidence(ctx.db,ticket.requester_id,combined.title+'\n'+ticket.description,true);
  const advice = localAdvice(combined,articles,null);
  const local = {decision:advice.action,articles,publication,sourceConflict};
  const match = !reason && supported(combined,ticket.approvals,local);
  // Only ask for the symptom after the service. If intake already
  // identified the service, there is nothing new to ask after that.
  const askAgain = !sourceConflict && !reason && !match && step===1 && ticket.question==='service';
  const result = await commit(ctx,{
    action,input,target:id,gate,gateArgs:[ctx.actor.id,id,version,step],
    detail:"json_object('step',?,'action',?,'withheld',?)",detailArgs:[step,request,Number(sensitive)],
    write:(event,now)=>[
      statement(ctx,`INSERT INTO assist_dialog_turns(event_id,ticket_id,step,question,answer,tried,created_at)
        SELECT ?,?,?,?,?,?,? WHERE `+committed,event,id,step,ticket.question,sensitive?'':answer,sensitive?'':tried,now,event),
      statement(ctx,`UPDATE assist_dialogs SET step=?,question=?,state=?,reason=? WHERE ticket_id=? AND `+committed,
        askAgain?2:step,askAgain?'symptom':ticket.question,askAgain?'asking':'checking',
        askAgain || match ? null : reason ?? 'uncertain',id,event),
      // The original local run is unreviewed and locked against staff use.
      // Bind the new citation to it for the normal publication transaction.
      ...(match ? [statement(ctx,`UPDATE ticket_assist_runs SET decision='answer',group_id=NULL,search_status='found',
        reason=?,draft=?,article_id=?,article_version=?,evidence=? WHERE id=? AND `+committed,
        advice.reason,match.excerpt,match.article.id,match.article.version,
        JSON.stringify(articles.map(({id,version})=>({id,version}))),ticket.run,event)] : []),
    ],
  });
  if (result.replay || askAgain) return result;

  if (match) {
    await replyAfterCreate(ctx.db,{...combined,reply_provider:ticket.reply_provider,approvals:ticket.approvals},local);
  } else if (!sourceConflict && !sensitive && ticket.provider==='local') {
    await routeIntake(ctx.db,combined,{decision:'escalate',articles:[]});
  }
  const doneAt = new Date().toISOString();
  await ctx.db.batch([
    statement(ctx,`UPDATE assist_dialogs SET state='human',reason=coalesce(reason,'unconfirmed')
      WHERE run_id=? AND state='checking'`,ticket.run),
    // Surface a helpdesk handoff in the normal work queue. An intervening
    // note, assignment or completed transfer keeps its own timestamp.
    statement(ctx,`UPDATE tickets SET updated_at=?,version=version+1 WHERE id=? AND version=1
      AND EXISTS(SELECT 1 FROM tickets t ${joins} WHERE t.id=tickets.id AND d.run_id=? AND d.state='human'
        AND j.policy_version=(SELECT max(version) FROM assist_reply_policies)
        AND ${dialogueWindow} AND ${untouched})`,doneAt,id,ticket.run),
    ...['assist_reply_jobs','assist_routing_jobs'].map(table=>statement(ctx,
      `UPDATE ${table} SET state='kept',outcome='dialog_done',finished_at=? WHERE run_id=? AND state IN ('pending','running')`,doneAt,ticket.run)),
  ]);
  return result;
}
