import { caution, models, untouched, type Db, type Ticket } from './assist-common.js';
import { catalogue, matchPolicy, permitted, policyAdvice, unsafe } from './assist-regulations.js';
import { localAdvice } from './assist-local.js';
import { draftEvidence } from './assist-search.js';
import { eligible, policyFrom } from './policy-access.js';
import { fold } from './policy-clauses.js';
import { choice, conflict, field, forbidden, jsonInput } from './http.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';

type Question = {state:'asking'; token:string; topic:string; catalogue:string; id:string; ordinal:number; sha:string};
type Candidate = Pick<Question,'id'|'ordinal'|'sha'> & {content:string};
const aspects=/返納場所|返却場所|受取場所|受付場所|保管場所|交換窓口|利用期間|貸出期間|宿泊期間|受付時間|利用時間/g;

function oneSubstitution(a:string,b:string) {
  if(a.length!==b.length) return false;
  let count=0;
  for(let i=0;i<a.length;i++) if(a[i]!==b[i]) count++;
  return count===1;
}

// Confirm a bounded noun + aspect, never a free-form heading, policy value
// or an inferred correction to an identifier. Require an independent anchor.
async function candidate(db:Db,ticket:Ticket) {
  const title=fold(ticket.title);
  const text=title+' '+fold(ticket.description);
  if(ticket.category==='account' || caution(ticket) || unsafe(text) ||
    /[0-9a-z]|第.+[条章節]|ではな|じゃな|でなく|以外|除外|例外|取り消|取消|延長|故障|原因|理由/.test(text)) return;
  const nouns=title.match(/[ァ-ヶー]+/g);
  if(nouns?.length!==1 || nouns[0].length<5 || nouns[0].length>24) return;
  const noun=nouns[0];
  const nights=/何泊|何連泊|何日泊ま/.test(title);
  const anchors=[...new Set(title.match(aspects))];
  if(nights ? anchors.length : anchors.length!==1) return;
  const anchor=nights ? noun : anchors[0];
  const {results}=await db.prepare(`SELECT v.id,c.ordinal,c.content,v.body_sha256 AS sha
    ${policyFrom('JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256')}
    AND ${permitted} AND instr(c.content,?)>0 LIMIT 33`).bind(ticket.requester_id,anchor).all<Candidate>();
  if(results.length>32) return;
  const matches=[];
  for(const hit of results) {
    const labels=[...new Set(hit.content.match(aspects))];
    if(labels.length!==1) continue;
    const label=labels[0];
    if(nights && (!/^(利用|宿泊)期間$/.test(label) || !/[0-9一二三四五六七八九十]泊/.test(hit.content))) continue;
    const terms=new Set(hit.content.match(/[ァ-ヶー]+/g));
    for(const term of terms) {
      // The spelling must identify the subject, not the value of the rule
      // (such as a location that happens to look like the misspelling).
      if(!hit.content.includes(term+'の'+label)) continue;
      if(nights ? term===noun : oneSubstitution(noun,term)) matches.push({hit,topic:term+'の'+label});
    }
  }
  return matches.length===1 ? matches[0] : undefined;
}

async function search(db:Db,ticket:Ticket,topic:string) {
  // Retain both the original intent and every safety check. No embedding
  // service or external provider is called for a clarification.
  const query={...ticket,title:topic+'　'+ticket.title};
  const match=await matchPolicy(db,query);
  if(!match || !('id' in match) || !match.catalogue || match.semantic) return;
  const evidence=await draftEvidence(db,ticket.requester_id,query.title+'\n'+query.description);
  if(evidence.sourceConflict || evidence.articles.length) return;
  return match;
}

export async function prepareQuestion(db:Db,ticket:Ticket):Promise<Question|null> {
  const found=await candidate(db,ticket);
  if(!found) return null;
  const {hit,topic}=found;
  const match=await search(db,ticket,topic);
  if(!match?.catalogue || match.id!==hit.id || match.ordinal!==hit.ordinal || match.sha!==hit.sha) return null;
  return {state:'asking',topic,token:crypto.randomUUID(),catalogue:match.catalogue,id:hit.id,ordinal:hit.ordinal,sha:hit.sha};
}

const prop=(key:string)=>`json_extract(s.policy_question,'$.${key}')`;
const available=`(${untouched}) AND ((s.search_status='empty' AND s.decision='escalate'
  AND ${prop('state')}='asking' AND ${prop('catalogue')}=(${catalogue})) AND (
  EXISTS (SELECT 1 FROM assist_modes m WHERE m.version=s.mode_version AND m.mode='normal' AND m.scopes IS NULL)
  AND NOT EXISTS (SELECT 1 FROM assist_reply_jobs j WHERE j.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM assist_routing_jobs j WHERE j.ticket_id=t.id AND j.state<>'kept')
  AND NOT EXISTS (SELECT 1 FROM assist_shadow_cases sh WHERE sh.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM assist_dialogs d WHERE d.ticket_id=t.id)))`;
const owner=`u.role='requester' AND u.id=t.requester_id AND ${eligible('u')}`;

// Do not expose the candidate evidence, version IDs, catalogue, or a token
// to staff. Only actual decisions persist in the visible conversation.
export const policyQuestionColumn=`(SELECT CASE
    WHEN ${prop('state')} IN ('confirmed','human')
      THEN json_object('state',${prop('state')},'topic',${prop('topic')})
    WHEN (${owner}) AND (s.state='pending' OR (${prop('state')}='asking' AND EXISTS
      (SELECT 1 FROM assist_routing_jobs j WHERE j.run_id=s.id AND j.state IN ('pending','running'))))
      AND s.created_at>strftime('%FT%H:%M:%fZ','now','-60 seconds')
      THEN json_object('state','pending')
    WHEN (${available}) THEN CASE WHEN (${owner})
      THEN json_object('state','asking','topic',${prop('topic')},'token',${prop('token')})
      ELSE json_object('state','waiting') END
  END FROM ticket_assist_runs s WHERE s.ticket_id=t.id AND s.policy_question IS NOT NULL
    AND ((${owner}) OR ((${staffTicket}) AND ${eligible('u')})) ORDER BY s.rowid DESC LIMIT 1) AS policy_question`;

const from=`FROM tickets t JOIN users u ON ${activeActor} JOIN ticket_assist_runs s ON s.ticket_id=t.id
  WHERE t.id=? AND ${prop('token')}=? AND (${owner}) AND (${available})`;

export async function recordPolicyAnswer(ctx:Context,id:string) {
  if(ctx.actor.role!=='requester') return forbidden();
  const body=await jsonInput(ctx.request,['token','answer']);
  const token=field(body.token,'確認質問',36,36);
  const answer=choice(body.answer,['confirmed','human'] as const);
  const action='ticket.assist.policy-question';
  const input=[id,token,answer];
  const prior=await replayed(ctx,action,input);
  if(prior) return prior;
  const args=[ctx.actor.id,id,token];
  const ticket=await statement(ctx,`SELECT t.id,t.requester_id,t.group_id,t.title,t.description,t.kind,t.priority,
    t.version,t.category,s.mode_version,s.policy_question ${from}`,...args)
    .first<Ticket & {policy_question:string;mode_version:number}>();
  if(!ticket) return conflict();
  const q:Question=JSON.parse(ticket.policy_question);
  const match=answer==='confirmed' ? await search(ctx.db,ticket,q.topic) : null;
  if(answer==='confirmed' && (!match || match.id!==q.id || match.ordinal!==q.ordinal || match.sha!==q.sha ||
    match.catalogue!==q.catalogue)) return conflict();
  const base=localAdvice(ticket,[],null);
  const advice=match ? policyAdvice(match,base,[]) : {...base,draft:'',reason:'依頼者が担当者への相談を希望しています。'};
  const decision=JSON.stringify({state:answer,topic:q.topic});
  return commit(ctx,{
    action,target:id,input,gate:'SELECT 1 '+from,gateArgs:args,
    detail:"json_object('answer',?)",detailArgs:[answer],
    write:(event,now)=>[statement(ctx,`INSERT INTO ticket_assist_runs
      (id,ticket_id,ticket_version,provider,model,consent,created_at,finished_at,state,decision,draft,reason,
       mode_version,policy_ref,policy_question,search_status)
      SELECT ?,?,?,'local',?,'[]',?,?,'ready',?,?,?,?,?,?,? WHERE ${committed}`,
      event,id,ticket.version,models.local,now,now,advice.action,advice.draft,advice.reason,ticket.mode_version,
      JSON.stringify(match ?? {hold:true}),decision,match?'found':'empty',event)],
  });
}
