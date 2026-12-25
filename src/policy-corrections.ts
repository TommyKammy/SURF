import { choice, conflict, field, forbidden, integer, invalid, json, jsonInput } from './http.js';
import { eligible, hash } from './policy-access.js';
import { checkedSources, findingsFor, impactChanges } from './policy-impact.js';
import { sameSnapshot } from './policy-reply.js';
import { activeActor, commit, committed, replayed, rows, staffTicket, statement, type Context } from './store.js';
import { replyStatements } from './ticket-reply-write.js';

type Edition={links:string;key:string;title:string;body:string;checked:string|null;stop:string|null;reason:string|null};
type Answer={id:string;ticket:string;number:number;kind:string;title:string;status:string;version:number;
  requester:string;recipient:string;message:string;posted:string;article:string;edition:number;publication:number|null;
  key:string;canReply:number;articleTitle:string};
type Evidence={id:string;effective?:string;reason:string;article?:string;ordinal?:number;code?:string;revision?:number;clause?:string};

const editionKey="j.article_id||':'||j.article_version";
// Join the actual public post back to its immutable receipt. The current publication
// and the current auto-reply allowlist cannot identify what a requester received.
const source=`FROM assist_reply_jobs j JOIN replies r ON r.id=j.reply_id AND r.ticket_id=j.ticket_id
    AND r.article_id=j.article_id AND r.article_version=j.article_version
    AND r.visibility='public' AND r.author_id='surf-assist'
  JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ${activeActor}
  JOIN users recipient ON recipient.id=t.requester_id
  JOIN articles a ON a.id=j.article_id JOIN article_versions k ON k.article_id=j.article_id
    AND k.version=j.article_version AND k.visibility='company'
  LEFT JOIN policy_corrections c ON c.original_id=r.id`;
const access=`j.state='answered' AND ${staffTicket} AND ${eligible('u')}`;
const canReply=`t.status<>'closed' AND t.merged_into_id IS NULL AND recipient.active=1`;
const columns=`r.id,t.id AS ticket,t.number,t.kind,t.title,t.status,t.version,t.requester_id AS recipient,
  recipient.name AS requester,r.body AS message,r.created_at AS posted,k.article_id AS article,
  k.version AS edition,k.title AS articleTitle,a.published_version AS publication,${editionKey} AS key,
  (SELECT count(*) FROM replies later WHERE later.ticket_id=t.id AND later.visibility='public'
    AND later.id<>r.id AND later.created_at>=r.created_at) AS later,
  (${canReply}) AS canReply`;
const order=' ORDER BY r.created_at DESC,r.id DESC LIMIT 10 OFFSET ?';

async function history(ctx:Context,page:number) {
  const from=`${source} JOIN operations op ON op.event_id=c.event_id JOIN users reviewer ON reviewer.id=op.actor_id
    LEFT JOIN replies sent ON sent.id=c.correction_id AND sent.ticket_id=t.id AND sent.visibility='public'
    WHERE ${access}`;
  const [count,answers]=await ctx.db.batch([
    statement(ctx,'SELECT count(*) AS n '+from,ctx.actor.id),
    statement(ctx,`SELECT ${columns},c.decision,c.reason,json_extract(c.sources,'$[0].reason') AS finding,
      op.occurred_at AS decided,reviewer.name AS reviewer,
      sent.body AS correction ${from} ORDER BY op.occurred_at DESC,op.event_id DESC LIMIT 10 OFFSET ?`,
      ctx.actor.id,(page-1)*10),
  ]);
  const total=(count.results[0] as {n:number}).n;
  return json({total,items:answers.results,more:total>page*10});
}

async function pending(ctx:Context,page:number,id?:string) {
  const stamp=await ctx.db.prepare('SELECT stamp FROM policy_reply_snapshot').first<string>('stamp');
  if(stamp===null) return conflict();
  const {all,skipped}=stamp ? await impactChanges(ctx) : {all:[],skipped:0};
  const evidence=new Map<string,Evidence[]>();
  // Check each distinct historical edition once, regardless of ticket volume.
  let last='';
  for(;;) {
    const batch=await rows<Edition>(statement(ctx,`SELECT ${editionKey} AS key,k.title,k.body,k.policy_links AS links,${checkedSources} AS checked,
        h.policy_id AS stop,CASE WHEN h.cause='expiry' THEN 'expiry' ELSE h.reason END AS reason ${source}
      LEFT JOIN policy_reply_stops h ON h.article_id=k.article_id AND h.version=k.version
      WHERE ${access} AND c.original_id IS NULL AND ${editionKey}>? ${id?'AND r.id=?':''}
      GROUP BY j.article_id,j.article_version ORDER BY key LIMIT 50`,ctx.actor.id,last,...id?[id]:[]));
    for(const article of batch) {
      const refs:Evidence[]=findingsFor(all,article).map(({reason,change:{source,article,ordinal,after}})=>({
        id:source.id,code:source.code,revision:source.revision,effective:source.effective,article,ordinal,reason,
        clause:after.length>420 ? after.slice(0,420)+'…' : after,
      }));
      // Preserve an earlier hold after expiry or supersession, without disclosing
      // obsolete policy text. Only live evidence may support a correction here.
      if(!refs.length && article.stop && article.reason) refs.push({id:article.stop,reason:article.reason});
      if(refs.length) evidence.set(article.key,refs);
      last=article.key;
    }
    if(batch.length<50) break;
  }
  const where=`${source} WHERE ${access} AND c.original_id IS NULL AND ${editionKey} IN (SELECT value FROM json_each(?))
    ${id?'AND r.id=?':''}`;
  const args=[ctx.actor.id,JSON.stringify([...evidence.keys()]),...id?[id]:[]];
  const [check,count,answers]=await ctx.db.batch([
    statement(ctx,`SELECT 1 WHERE ${sameSnapshot}`,stamp),
    statement(ctx,'SELECT count(*) AS n '+where,...args),
    statement(ctx,`SELECT ${columns} ${where} ${order}`,...args,(page-1)*10),
  ]);
  if(!check.results.length) return conflict();
  const total=(count.results[0] as {n:number}).n;
  const items=await Promise.all((answers.results as Answer[]).map(async answer=>{
    const refs=evidence.get(answer.key)!;
    const token=await hash(new TextEncoder().encode(JSON.stringify([stamp,answer,refs])));
    const findings=refs.filter(ref=>ref.code).slice(0,20);
    return {...answer,token,findings,overflow:refs.length>20,reason:refs[0].reason,
      canReply:!!answer.canReply && !!findings.length && refs.length<=20,
      sources:refs.map(({id,article,reason})=>({id,article,reason}))};
  }));
  return {stamp,items,total,skipped,more:total>page*10};
}

export async function policyCorrections(ctx:Context,url:URL) {
  if(ctx.actor.role==='requester') return forbidden();
  if(ctx.request.method==='GET') {
    const page=integer(Number(url.searchParams.get('page')??1),1,100000);
    if(url.searchParams.get('history')==='1') return history(ctx,page);
    const {items,...report}=await pending(ctx,page);
    return json({total:report.total,skipped:report.skipped,more:report.more,items:items.map(({sources,...item})=>item)});
  }
  const data=await jsonInput(ctx.request,['id','token','decision','text','approved']);
  const id=field(data.id,'回答',80),token=field(data.token,'照合結果',64,64);
  const decision=choice(data.decision,['send','skip'] as const);
  const send=decision==='send';
  if(data.approved!==true) return invalid('確認してから実行してください。');
  const text=field(data.text,send?'訂正案内':'理由',send?2000:500);
  const input=['policy.correction',id,token,decision,text];
  const action=send?'ticket.reply':'policy.correction.skip';
  const previous=await replayed(ctx,action,input);
  if(previous) return json(previous);
  const {items:[answer],stamp}=await pending(ctx,1,id);
  if(answer) ctx.auditTargetId=answer.ticket;
  if(!answer || answer.token!==token || (send && !answer.canReply)) return conflict();
  if(send && text===answer.message.trim()) return invalid('訂正内容を入力してください。');
  return json(await commit(ctx,{
    action,target:answer.ticket,input,
    gate:`SELECT 1 ${source} WHERE ${access} AND c.original_id IS NULL AND r.id=? AND t.id=? AND t.version=?
      AND t.requester_id=? AND r.body=? AND a.published_version IS ? AND ${sameSnapshot}
      ${send?'AND '+canReply:''}`,
    gateArgs:[ctx.actor.id,id,answer.ticket,answer.version,answer.recipient,answer.message,answer.publication,stamp],
    detail:`json_object('correctionOf',?,'decision',?,'visibility',?)`,detailArgs:[id,decision,send?'public':null],
    write:(event,now)=>[
      ...send?replyStatements(ctx,event,now,answer.ticket,text,'public'):[],
      statement(ctx,`INSERT INTO policy_corrections(original_id,event_id,decision,correction_id,reason,sources)
        SELECT ?,?,?,?,?,? WHERE ${committed}`,id,event,decision,send?event:null,send?null:text,JSON.stringify(answer.sources),event),
    ],
  }));
}
