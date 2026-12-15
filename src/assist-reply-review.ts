import { assistAdmin } from './assist-shadow.js';
import { eligible } from './policy-access.js';
import { choice, field, integer, invalid, json, jsonInput, uuid } from './http.js';
import { activeActor, commit, committed, replayed, statement, type Context, type Value } from './store.js';

const admin=`EXISTS (SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin' AND ${eligible('u')})`;
const size=8;
const sourceJoin=`LEFT JOIN article_versions a ON x.source='article' AND a.article_id=x.source_id AND a.version=x.revision
  LEFT JOIN policy_versions p ON x.source='policy' AND p.id=x.source_id`;
const sourceFields=`x.source,x.source_id AS sourceId,x.revision,x.ordinal,coalesce(a.title,p.title) AS label,
  p.code,p.edition`;

// The monitoring overview shows open work even when a source no longer
// crosses a threshold, including work on a previous publication.
export const reviewOverview=`SELECT
  (SELECT count(*) FROM assist_reply_signals WHERE help_alert OR reopen_alert) AS alerts,
  count(*) FILTER(WHERE stage='pending') AS pending,count(*) FILTER(WHERE stage='active') AS active
  FROM assist_reply_queue HAVING ${admin}`;

export async function replyQuality(ctx:Context,url:URL) {
  await assistAdmin(ctx);
  const params=url.searchParams;
  for(const key of params.keys()) {
    if(!['stage','source','focus','page','sources'].includes(key) || params.getAll(key).length!==1)
      return invalid('集計条件を確認してください。');
  }
  const stage=choice(params.get('stage')??'pending',['pending','active','done'] as const);
  const source=choice(params.get('source')??'all',['all','article','policy'] as const);
  const page=integer(Number(params.get('page')??1),1,1000000);
  const sources=integer(Number(params.get('sources')??1),1,1000000);
  const focus=params.get('focus');
  const scope=source==='all'?'1':'x.source=?';
  const args:Value[]=[ctx.actor.id,...source==='all'?[]:[source]];
  const filters=[scope];
  const queueArgs=[...args];
  if(focus!==null) {
    const [id,version,ordinal,...rest]=focus.split('/');
    if(!uuid.test(id) || !/^[1-9]\d{0,8}$/.test(version) || !/^\d{1,9}$/.test(ordinal) || rest.length)
      return invalid('根拠を確認してください。');
    filters.push('x.source_id=? AND x.revision=? AND x.ordinal=?');
    queueArgs.push(id,Number(version),Number(ordinal));
  }
  const where=filters.join(' AND ');
  const [totals,signals,counts,entries]=await ctx.db.batch<Record<string,unknown>>([
    statement(ctx,`SELECT (SELECT minimum FROM assist_watch_policy) AS minimum,
        (SELECT percent FROM assist_watch_policy) AS percent,coalesce(sum(replies),0) AS replies,
        coalesce(sum(responded),0) AS responded,coalesce(sum(resolved-reopened),0) AS selfResolved,
        count(*) FILTER(WHERE help_alert OR reopen_alert) AS alerts
      FROM assist_reply_signals x WHERE ${admin} AND ${scope}`,...args),
    statement(ctx,`SELECT ${sourceFields},x.replies,x.responded,x.requested,x.resolved,x.reopened,
        x.help_alert AS helpAlert,x.reopen_alert AS reopenAlert
      FROM assist_reply_signals x ${sourceJoin} WHERE ${admin} AND ${scope}
      ORDER BY (x.help_alert OR x.reopen_alert) DESC,x.requested+x.reopened DESC,x.replies DESC,
        x.source,x.source_id,x.revision DESC,x.ordinal LIMIT ? OFFSET ?`,...args,size+1,(sources-1)*size),
    statement(ctx,`SELECT count(*) FILTER(WHERE stage='pending') AS pending,
        count(*) FILTER(WHERE stage='active') AS active,count(*) FILTER(WHERE stage='done') AS done
      FROM assist_reply_queue x WHERE ${admin} AND ${where}`,...queueArgs),
    statement(ctx,`SELECT ${sourceFields},t.id AS ticketId,t.number,t.kind,t.version,x.reply_id AS replyId,
        (SELECT count(*) FROM replies r WHERE r.ticket_id=t.id) AS replyCount,
        CASE WHEN x.reopened IS NOT NULL THEN 'reopened' ELSE x.handling END AS handling,
        coalesce(x.reopened,x.responded_at) AS occurredAt,x.cause,x.result,o.occurred_at AS reviewedAt,
        reviewer.name AS reviewer
      FROM assist_reply_queue x JOIN tickets t ON t.id=x.ticket_id ${sourceJoin}
      LEFT JOIN operations o ON o.event_id=x.last_event LEFT JOIN users reviewer ON reviewer.id=o.actor_id
      WHERE ${admin} AND ${where} AND x.stage=?
      ORDER BY occurredAt DESC,t.id LIMIT ? OFFSET ?`,...queueArgs,stage,size+1,(page-1)*size),
  ]);
  return json({stage,source,focus,page,sources,totals:totals.results[0],counts:counts.results[0],
    signals:signals.results.slice(0,size),moreSources:signals.results.length>size,
    entries:entries.results.slice(0,size),more:entries.results.length>size});
}

// Only a human classification and its confirmation are recorded. Neither
// operation writes a ticket, a grant, a route, or a publication.
export async function reviewReply(ctx:Context) {
  await assistAdmin(ctx);
  const body=await jsonInput(ctx.request,['ticketId','version','replyId','replyCount','stage','finding']);
  const ticket=field(body.ticketId,'チケット',36,36);
  const reply=field(body.replyId,'返信',36,36);
  if(!uuid.test(ticket) || !uuid.test(reply)) return invalid('対象を確認してください。');
  const version=integer(body.version,1,2147483647);
  // A private staff note changes the evidence without bumping the public ticket version.
  const replyCount=integer(body.replyCount,1,2147483647);
  const stage=choice(body.stage,['pending','active'] as const);
  const finding=stage==='pending' ? choice(body.finding,['expected','content','scope','routing'] as const)
    : choice(body.finding,['corrected','suspended','verified'] as const);
  const action='ticket.assist.reply-review';
  const input=[ticket,reply,version,replyCount,stage,finding];
  const prior=await replayed(ctx,action,input);
  if(prior) return json(prior);
  return json(await commit(ctx,{
    action,input,target:ticket,
    gate:`SELECT 1 FROM assist_reply_queue x JOIN tickets t ON t.id=x.ticket_id
      WHERE ${admin} AND t.id=? AND t.version=? AND x.reply_id=? AND x.stage=?
      AND (SELECT count(*) FROM replies r WHERE r.ticket_id=t.id)=?`,
    gateArgs:[ctx.actor.id,ticket,version,reply,stage,replyCount],
    detail:"json_object('replyId',?,'stage',?,'finding',?)",detailArgs:[reply,stage,finding],
    write:event=>[statement(ctx,`INSERT INTO assist_reply_reviews(reply_id,step,event_id,finding)
      SELECT ?,?,?,? WHERE ${committed}`,reply,stage==='pending'?1:2,event,finding,event)],
  }));
}
