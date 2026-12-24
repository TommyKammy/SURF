import { restrictedReply, supported } from './assist-auto-reply.js';
import { caution, normalizeReplySelections, type ReplySelection, type Ticket } from './assist-common.js';
import { localAdvice } from './assist-local.js';
import { matchPolicy } from './assist-regulations.js';
import { draftEvidence } from './assist-search.js';
import { assistAdmin } from './assist-shadow.js';
import { choice, conflict, field, invalid, json, jsonInput, missing, uuid } from './http.js';
import { eligible, hash } from './policy-access.js';
import { revisedClause } from './policy-auto-reply.js';
import { checkReplies } from './policy-reply.js';
import { activeActor, commit, committed, replayed, statement, type Context } from './store.js';

type Ref={id:string;revision:number;ordinal:number;title:string;edition:string|null};
type Candidate=Ref & {body:string;enabled:boolean};
type Case=Ticket & {
  number:number;source:'article'|'policy';sourceId:string;revision:number;ordinal:number;label:string;
  code:string|null;edition:string|null;original:string;quote:string;answers:string|null;
  prior:string;approved:string;provider:string;stamp:string;
};
type Counts={replies:number;responded:number;requested:number;resolved:number;reopened:number;
  firstAt:string|null;lastAt:string|null};

// Recheck the same ticket, conversation, requester visibility, publication
// generation and settings immediately before returning or recording a result.
const stamp=`json_array(t.version,(SELECT count(*) FROM replies WHERE ticket_id=t.id),
  req.authz_version,req.department,(SELECT stamp FROM assist_publication),
  (SELECT max(version) FROM assist_reply_policies),(SELECT max(seq) FROM policy_reply_grants))`;
const fromCase=`FROM assist_reply_queue x JOIN tickets t ON t.id=x.ticket_id
  JOIN users u ON ${activeActor} JOIN users req ON req.id=t.requester_id`;
const allowed=`WHERE x.reply_id=? AND u.role='admin' AND ${eligible('u')} AND req.role='requester' AND ${eligible('req')}`;
const unchanged=`${fromCase} ${allowed} AND ${stamp}=?`;

async function loadCase(ctx:Context,reply:string) {
  // The original automatic reply guarantees P4 at intake. Later team
  // assignments, priorities and staff comments are not input to retrieval.
  const row=await statement(ctx,`SELECT t.id,t.version,t.kind,t.number,t.requester_id,t.title,t.description,
      4 AS priority,s.intake_category AS category,x.source,x.source_id AS sourceId,x.revision,x.ordinal,
      coalesce(a.title,p.title) AS label,p.code,p.edition,json_extract(s.policy_ref,'$.quote') AS quote,
      r.body AS original,old.articles AS prior,live.articles AS approved,live.provider,${stamp} AS stamp,
      (SELECT group_concat(answer,char(10) ORDER BY step) FROM assist_dialog_turns WHERE ticket_id=t.id) AS answers
    ${fromCase}
    JOIN replies r ON r.id=x.reply_id AND r.ticket_id=t.id AND r.author_id='surf-assist' AND r.visibility='public'
    JOIN ticket_assist_runs s ON s.id=x.run_id
    LEFT JOIN article_versions a ON x.source='article' AND a.article_id=x.source_id AND a.version=x.revision
    LEFT JOIN assist_reply_jobs j ON j.reply_id=x.reply_id
    LEFT JOIN assist_reply_policies old ON old.version=j.policy_version
    JOIN assist_reply_policies live ON live.version=(SELECT max(version) FROM assist_reply_policies)
    LEFT JOIN policy_versions p ON x.source='policy' AND p.id=x.source_id
    ${allowed}`,
    ctx.actor.id,reply).first<Case>();
  if(!row) return missing();
  return row;
}

async function assess(ctx:Context,row:Case):Promise<{status:'unchanged'|'unavailable'|'held'|'matched';candidate:Candidate|null}> {
  const db=ctx.db;
  const ticket=row.answers?{...row,title:row.answers+'\n'+row.title}:row;
  const unavailable={status:'unavailable' as const,candidate:null};
  const unchanged={status:'unchanged' as const,candidate:null};
  const held={status:'held' as const,candidate:null};
  if(!ticket.category || ticket.category==='account' || caution(ticket) || restrictedReply(ticket)) return held;
  if(row.source==='policy') {
    const match=await matchPolicy(db,ticket);
    if(!match || !('id' in match) || match.code!==row.code || !row.quote || ticket.category!=='other') return held;
    if(match.revision<=row.revision) return unchanged;
    const candidate=await revisedClause(db,ticket,row.code,row.quote,match);
    return candidate ? {status:'matched',candidate} : held;
  }
  const check=await checkReplies(db,[row.sourceId]);
  const article=check.articles[0];
  if(!article || check.blocked.size) return unavailable;
  if(article.version<=row.revision) return unchanged;
  const approved:ReplySelection[]=normalizeReplySelections(JSON.parse(row.approved));
  const live=approved.find(a=>a.id===article.id && a.version===article.version);
  // Before reapproval the original keywords are hypothetical. Never grant
  // permission, discard another selection, or invoke an external provider.
  const prior=normalizeReplySelections(JSON.parse(row.prior)).find(a=>a.id===article.id && a.version===row.revision);
  const evidence=await draftEvidence(db,row.requester_id,ticket.title+'\n'+row.description);
  if(!prior || evidence.sourceConflict || await matchPolicy(db,ticket)) return held;
  const selections=[...approved.filter(a=>a.id!==article.id),live??{...prior,version:article.version}];
  const advice=localAdvice(ticket,evidence.articles,null);
  const hit=supported(ticket,JSON.stringify(selections),{decision:advice.action,articles:evidence.articles});
  if(!hit || hit.article.id!==article.id || hit.article.version!==article.version) return held;
  return {status:'matched',candidate:{id:article.id,revision:article.version,ordinal:0,title:article.title,
    edition:null,body:hit.excerpt,enabled:!!live && row.provider!=='off'}};
}

// Use every normal reply in the sample, including those that never
// generated a review task. The two cohorts use independent denominators.
const recent=`SELECT count(*) AS replies,count(handling) AS responded,
    count(*) FILTER(WHERE handling IN ('helpdesk','transferred')) AS requested,
    count(*) FILTER(WHERE handling='resolved') AS resolved,count(reopened) AS reopened,
    min(finished_at) AS firstAt,max(finished_at) AS lastAt
  FROM (SELECT finished_at,handling,reopened FROM assist_normal_replies
    WHERE source=? AND source_id=? AND revision=? AND ordinal=?
    ORDER BY finished_at DESC,reply_id DESC LIMIT 30)`;
function measure(c:Counts) {
  return {replies:c.replies,firstAt:c.firstAt,lastAt:c.lastAt,unanswered:c.replies-c.responded,
    self:[c.resolved-c.reopened,c.replies],help:[c.requested,c.responded],reopen:[c.reopened,c.resolved]};
}

async function inspect(ctx:Context,reply:string) {
  const row=await loadCase(ctx,reply);
  const {status,candidate}=await assess(ctx,row);
  const before={id:row.sourceId,revision:row.revision,ordinal:row.ordinal,title:row.label,edition:row.edition};
  const preview=candidate ? await hash(new TextEncoder().encode(JSON.stringify([reply,row.stamp,candidate]))) : null;
  const sample=(r:Ref)=>statement(ctx,recent,row.source,r.id,r.revision,r.ordinal);
  const [guard,first,history,second]=await ctx.db.batch<Record<string,unknown>>([
    statement(ctx,`SELECT (SELECT minimum FROM assist_watch_policy) AS minimum ${unchanged}`,ctx.actor.id,reply,row.stamp),
    sample(before),
    statement(ctx,`SELECT v.revision,v.ordinal,v.verdict,o.occurred_at AS at,u.name AS reviewer
      FROM assist_reply_evaluations v JOIN operations o ON o.event_id=v.event_id
      JOIN users u ON u.id=o.actor_id WHERE v.reply_id=? ORDER BY v.revision DESC LIMIT 10`,reply),
    ...(candidate?[sample(candidate)]:[]),
  ]);
  if(!guard.results.length) return conflict();
  const judged=candidate && history.results.some(h=>h.revision===candidate.revision && h.ordinal===candidate.ordinal);
  const view={minimum:guard.results[0].minimum,ticketId:row.id,kind:row.kind,number:row.number,source:row.source,code:row.code,replyId:reply,status,
    before:{...before,body:row.original,metrics:measure(first.results[0] as Counts)},
    after:candidate?{...candidate,metrics:measure(second.results[0] as Counts)}:null,
    preview:judged?null:preview,history:history.results};
  return {view,stamp:row.stamp};
}

export async function replyEffect(ctx:Context,url:URL) {
  await assistAdmin(ctx);
  const reply=url.searchParams.get('replyId')??'';
  if(!uuid.test(reply) || [...url.searchParams.keys()].length!==1) return invalid('返信を確認してください。');
  return json((await inspect(ctx,reply)).view);
}

export async function evaluateReply(ctx:Context) {
  await assistAdmin(ctx);
  const body=await jsonInput(ctx.request,['replyId','preview','verdict']);
  const reply=field(body.replyId,'返信',36,36);
  const preview=field(body.preview,'比較',64,64);
  const verdict=choice(body.verdict,['better','same','worse'] as const);
  if(!uuid.test(reply) || !/^[a-f0-9]{64}$/.test(preview)) return invalid('比較対象を確認してください。');
  const action='ticket.assist.reply-evaluation';
  const input=[reply,preview,verdict];
  const prior=await replayed(ctx,action,input);
  if(prior) return json(prior);
  const {view,stamp}=await inspect(ctx,reply);
  const next=view.after;
  if(!next || preview!==view.preview) return conflict();
  const key=[reply,view.source,next.id,next.revision,next.ordinal];
  return json(await commit(ctx,{
    action,input,target:view.ticketId,
    gate:`SELECT 1 ${unchanged} AND NOT EXISTS(SELECT 1 FROM assist_reply_evaluations
      WHERE reply_id=? AND source=? AND source_id=? AND revision=? AND ordinal=?)`,
    gateArgs:[ctx.actor.id,reply,stamp,...key],
    detail:"json_object('replyId',?,'source',?,'sourceId',?,'revision',?,'ordinal',?,'verdict',?)",
    detailArgs:[...key,verdict],
    write:event=>[statement(ctx,`INSERT INTO assist_reply_evaluations
      (reply_id,source,source_id,revision,ordinal,verdict,preview,event_id)
      SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,...key,verdict,preview,event,event)],
  }));
}
