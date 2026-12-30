import { caution, untouchedTicket, type Db, type Ticket } from './assist-common.js';
import { assistVisibility, searchTerms } from './assist-search.js';
import { restrictedReply } from './assist-auto-reply.js';
import { catalogue, matchPolicy, permitted, unsafe, type PolicyMatch } from './assist-regulations.js';
import { eligible, hash, policyFrom } from './policy-access.js';
import { fold, splitClauses } from './policy-clauses.js';
import { scoped, warning } from './policy-comparison.js';
import { conflict, field, forbidden, integer, invalid, json, jsonInput } from './http.js';
import { commit, committed, replayed, statement, type Context } from './store.js';

// A place or duration statement with a matching heading. No instructions,
// arbitrary model prose, permissions, conditions or edited quotations.
const format=/^第[0-9一二三四五六七八九十百]+条[（(](返却場所|返納場所|受取場所|受付場所|貸出期間|利用期間|宿泊期間)[）)]\n([ァ-ヶー]{3,24}|[一-龯々]{3,16})の\1は([^。\n]{2,32})(?:です|とする)。$/u;
const risk=/禁止|例外|限り|対象外|条件|必要|場合|限定|特例|適用範囲|適用対象|利用者|対象者|承諾|許可|金庫|鍵|カード|社員証|入館|端末|媒体|印鑑|機器室|サーバ|データ|薬品|保険|診療|暗証|マイナンバー|本人|口座|決済|病歴|人事|警備|監視|防犯|防災|機密|緊急/;
function fact(quote:string) {
  const m=format.exec(quote);
  if(!m || unsafe(quote) || risk.test(quote) || scoped(quote) || warning([quote])) return;
  const [,aspect,subject,value]=m;
  const place=aspect.endsWith('場所');
  if(place ? !/^[ァ-ヶー一-龯々の]{1,20}(?:室|窓口|受付|カウンター|センター|案内所)$/.test(value)
    : !/^(?:最長)?[1-9][0-9]?(?:泊|日間|週間|時間)$/.test(value)) return;
  return {topic:subject+'の'+aspect,subject,place};
}

function options(title:string,body:string) {
  const parts=splitClauses(body);
  if(unsafe(title) || risk.test(title) || scoped(title) || scoped(body) || warning([body]) ||
    /適用範囲|適用対象|対象者|この限り|特例|例外/.test(body)) return [];
  return parts.flatMap(part=>{
    const quote=body.slice(part.start,part.end).trim().replace(/\r\n?/g,'\n');
    const item=fact(quote);
    return item && !scoped(part.chapter+part.section) && !risk.test(part.chapter+part.section)
      ? [{ordinal:part.ordinal,topic:item.topic,quote}] : [];
  });
}

export const currentGrant=`g.enabled=1 AND g.sha=v.body_sha256 AND v.allow_reply=1 AND (${permitted})
  AND g.seq=(SELECT max(last.seq) FROM policy_reply_grants last WHERE last.version_id=g.version_id AND last.ordinal=g.ordinal)`;
export const hasPolicyGrant=`EXISTS(SELECT 1 FROM policy_reply_grants g JOIN policy_versions v ON v.id=g.version_id
  JOIN policy_decisions d ON d.version_id=v.id LEFT JOIN policy_withdrawals w ON w.code=v.code
  WHERE ${currentGrant})`;

export async function clauseSettings(ctx:Context,id:string,title:string,body:string) {
  const allowed=options(title,body);
  const {results}=await statement(ctx,`SELECT seq,ordinal,enabled FROM policy_reply_grants g WHERE version_id=?
    AND seq=(SELECT max(seq) FROM policy_reply_grants WHERE version_id=g.version_id AND ordinal=g.ordinal)`,
    id).all<{seq:number;ordinal:number;enabled:number}>();
  const grants=new Map(results.map(item=>[item.ordinal,item]));
  return allowed.map(item=>({...item,seq:grants.get(item.ordinal)?.seq??0,enabled:!!grants.get(item.ordinal)?.enabled}));
}

export async function setClauseReply(ctx:Context,id:string) {
  if(ctx.actor.role!=='admin') return forbidden();
  const body=await jsonInput(ctx.request,['ordinal','seq','sha','enabled']);
  const ordinal=integer(body.ordinal,1,999999);
  const seq=integer(body.seq,0,2147483646);
  const sha=field(body.sha,'本文ハッシュ',64,64);
  if(typeof body.enabled!=='boolean') return invalid('自動返信の設定を確認してください。');
  const enabled=Number(body.enabled);
  const action='policy.reply.grant';
  const input=[id,ordinal,seq,sha,enabled];
  const prior=await replayed(ctx,action,input);
  if(prior) return json(prior);
  const access=`${policyFrom('JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256')}
    AND u.role='admin' AND v.id=? AND c.ordinal=? AND v.body_sha256=? AND v.allow_reply=1 AND ${permitted}`;
  const args=[ctx.actor.id,id,ordinal,sha];
  const row=await statement(ctx,`SELECT v.body,v.title,c.content ${access}`,...args)
    .first<{body:string;title:string;content:string}>();
  if(!row || await hash(new TextEncoder().encode(row.body))!==sha) return conflict();
  const item=options(row.title,row.body).find(o=>o.ordinal===ordinal);
  if(enabled && (!item || fold(item.quote)!==row.content)) return invalid('この条文は自動返信に使えません。');
  return json(await commit(ctx,{
    action,input,target:id,
    gate:`SELECT 1 ${access} AND v.body=? AND c.content=? AND
      coalesce((SELECT max(seq) FROM policy_reply_grants WHERE version_id=v.id AND ordinal=c.ordinal),0)=?
      AND coalesce((SELECT enabled FROM policy_reply_grants WHERE seq=?),0)<>?`,
    gateArgs:[...args,row.body,row.content,seq,seq,enabled],
    detail:"json_object('ordinal',?,'enabled',?,'sha',?)",detailArgs:[ordinal,enabled,sha],
    write:event=>[statement(ctx,`INSERT INTO policy_reply_grants(event_id,version_id,ordinal,sha,enabled)
      SELECT ?,?,?,?,? WHERE ${committed}`,event,id,ordinal,sha,enabled,event)]
  }));
}

export function policyReplyIntake(ctx:Context,event:string) {
  return statement(ctx,`INSERT INTO policy_auto_jobs(ticket_id,run_id,ceiling,followup_version)
    SELECT ticket_id,id,(SELECT max(seq) FROM policy_reply_grants),
      (SELECT CASE WHEN policy_follow_up=1 AND provider='local' THEN version END
         FROM assist_routing_policies ORDER BY version DESC LIMIT 1)
    FROM ticket_assist_runs
    WHERE id=? AND ${committed}`,event,event);
}

function exactQuestion(ticket:Ticket,topic:string,place:boolean) {
  const title=fold(ticket.title).replace(/[?。]$/,'');
  const detail=fold(ticket.description).replace(/[?。]$/,'');
  const suffix=place ? /^(?:はどこ(?:ですか)?|について|を教えてください)?$/ : /^(?:はどのくらい(?:ですか)?|について|を教えてください)?$/;
  if(!title.startsWith(topic) || !suffix.test(title.slice(topic.length))) return false;
  const question=detail.startsWith(topic) ? detail.slice(topic.length).replace(/^[をは]/,'') : detail;
  return /^(?:教えてください|知りたいです|確認したいです|お願いします)$/.test(question) ||
    (place ? /^(?:どこですか|どこでしょうか|場所を教えてください)$/
      : /^(?:どのくらいですか|期間を教えてください)$/).test(question);
}

// Keep independent checks grouped to fit D1's expression depth. The latest
// grant must predate intake, even when an identical permission was restored.
// Check both kinds of competing evidence inside the posting transaction.
// A second clause can name the same subject with a different heading.
// A knowledge article may have been published since the initial search.
const uncontested=`NOT EXISTS(SELECT 1 FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id
    LEFT JOIN policy_withdrawals w ON w.code=v.code JOIN policy_clauses alt ON alt.version_id=v.id
    WHERE (${permitted}) AND (v.id<>g.version_id OR alt.ordinal<>g.ordinal) AND instr(alt.content,?)>0)
  AND NOT EXISTS(SELECT 1 FROM articles a JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
    WHERE ${assistVisibility} AND EXISTS(SELECT 1 FROM json_each(?) term WHERE
      instr(lower(v.title),term.value)>0 OR instr(lower(v.body),term.value)>0))`;
// Bind by topic, not position. A new article inserted at the beginning
// of the document must not silently reassign the old clause's results.
// This local comparison may precede a grant and cannot authorize a post.
export async function revisedClause(db:Db,ticket:Ticket,code:string,original:string,match:PolicyMatch) {
  if(!match || !('id' in match) || match.semantic || match.code!==code || !match.catalogue) return;
  const item=fact(match.quote);
  if(!item || fact(original)?.topic!==item.topic || !exactQuestion(ticket,item.topic,item.place)) return;
  const row=await db.prepare(`SELECT v.title,v.body,EXISTS(
      SELECT 1 FROM policy_reply_grants r WHERE r.version_id=v.id AND r.ordinal=g.ordinal
        AND r.sha=v.body_sha256 AND r.enabled=1 AND r.seq=(SELECT max(seq) FROM policy_reply_grants
          WHERE version_id=v.id AND ordinal=g.ordinal)) AS enabled
    FROM users u JOIN policy_clauses g ON g.version_id=? AND g.ordinal=?
    JOIN policy_versions v ON v.id=g.version_id AND v.body_sha256=g.body_sha256
    JOIN policy_decisions d ON d.version_id=v.id LEFT JOIN policy_withdrawals w ON w.code=v.code
    WHERE u.id=? AND ${eligible('u')} AND ${permitted} AND v.allow_reply=1 AND g.content=?
      AND (${uncontested})`)
    .bind(match.id,match.ordinal,ticket.requester_id,fold(match.quote),
      item.subject,JSON.stringify(searchTerms(ticket.title+'\n'+ticket.description)))
    .first<{title:string;body:string;enabled:number}>();
  if(!row || !options(row.title,row.body).some(c=>c.ordinal===match.ordinal && c.quote===match.quote)) return;
  return {id:match.id,revision:match.revision,ordinal:match.ordinal,title:match.title,edition:match.edition,
    body:match.quote+'\n'+match.label,enabled:!!row.enabled};
}

// A separate current clause may add an exception without replacing the
// quoted document. Re-run matching as well as the exact posting exclusion.
export async function stillUncontested(db:Db,ticket:Ticket,id:string,ordinal:number) {
  const match=await matchPolicy(db,ticket);
  if (!match || !('id' in match) || match.semantic || match.id!==id || match.ordinal!==ordinal) return false;
  const item=fact(match.quote);
  if (!item || !exactQuestion(ticket,item.topic,item.place)) return false;
  return !!await db.prepare(`SELECT 1 FROM users u JOIN policy_reply_grants g ON g.version_id=? AND g.ordinal=?
    WHERE u.id=? AND ${eligible('u')} AND (${uncontested}) LIMIT 1`)
    .bind(id,ordinal,ticket.requester_id,item.subject,JSON.stringify(searchTerms(ticket.title+'\n'+ticket.description))).first();
}

const authorize=`UPDATE policy_auto_jobs SET state='answered',reply_id=?,finished_at=?,
  grant_seq=(SELECT max(seq) FROM policy_reply_grants WHERE version_id=? AND ordinal=?)
  WHERE run_id=? AND state='pending' AND EXISTS(
    SELECT 1 FROM tickets t JOIN users u ON u.id=t.requester_id
    JOIN ticket_assist_runs s ON s.ticket_id=t.id JOIN assist_modes m ON m.version=s.mode_version
    JOIN policy_reply_grants g ON g.version_id=? AND g.ordinal=? AND g.seq<=policy_auto_jobs.ceiling
    JOIN policy_versions v ON v.id=g.version_id JOIN policy_decisions d ON d.version_id=v.id
    LEFT JOIN policy_withdrawals w ON w.code=v.code
    JOIN policy_clauses c ON c.version_id=v.id AND c.ordinal=g.ordinal AND c.body_sha256=g.sha
    WHERE (${untouchedTicket}) AND (
      (s.id=policy_auto_jobs.run_id AND t.id=policy_auto_jobs.ticket_id AND m.mode='normal' AND m.scopes IS NULL
        AND t.priority=4 AND t.category='other' AND t.title=? AND t.description=? AND u.role='requester'
        AND s.created_at>strftime('%FT%H:%M:%fZ','now','-60 seconds'))
      AND (s.decision='answer' AND s.article_id IS NULL AND s.policy_ref=? AND s.draft=?
        AND g.sha=? AND c.content=? AND (${eligible('u')}))
      AND ((${currentGrant}) AND (${catalogue})=?)
      AND (${uncontested})
      AND (NOT EXISTS(SELECT 1 FROM assist_reply_jobs r JOIN assist_reply_policies rp ON rp.version=r.policy_version
          WHERE r.ticket_id=t.id AND r.provider='local' AND rp.provider IN ('off','local'))
        AND NOT EXISTS(SELECT 1 FROM assist_shadow_cases WHERE ticket_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM assist_routing_jobs h JOIN assist_routing_policies hp ON hp.version=h.policy_version
          WHERE h.ticket_id=t.id AND h.consent IS NULL AND hp.provider IN ('off','local')
            AND h.state<>'pending')
        AND NOT EXISTS(SELECT 1 FROM assist_escalations e WHERE e.ticket_id=t.id)
        AND NOT EXISTS(SELECT 1 FROM tickets child WHERE child.parent_ticket_id=t.id))
    ))`;

export async function tryPolicyReply(db:Db,ticket:Ticket & {run:string},match:PolicyMatch) {
  if(!match || !('id' in match) || !match.catalogue || match.semantic || ticket.priority!==4 ||
    ticket.category!=='other' || caution(ticket) || restrictedReply(ticket)) return;
  const item=fact(match.quote);
  if(!item || !exactQuestion(ticket,item.topic,item.place)) return;
  const terms=searchTerms(ticket.title+'\n'+ticket.description);
  const reply=crypto.randomUUID(), at=new Date().toISOString();
  await db.batch([
    db.prepare(authorize).bind(reply,at,match.id,match.ordinal,ticket.run,match.id,match.ordinal,
      ticket.title,ticket.description,JSON.stringify(match),match.quote+'\n'+match.label,match.sha,fold(match.quote),match.catalogue,
      item.subject,JSON.stringify(terms)),
    db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active,email)
      SELECT 'surf-assist','urn:surf:system','surf-assist','SURF Assist','requester',0,?
      WHERE EXISTS(SELECT 1 FROM policy_auto_jobs WHERE reply_id=?) ON CONFLICT(id) DO NOTHING`)
      .bind(reply+'@system.invalid',reply),
    db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      SELECT j.reply_id,j.ticket_id,'surf-assist','public',s.draft,j.finished_at
      FROM policy_auto_jobs j JOIN ticket_assist_runs s ON s.id=j.run_id WHERE j.reply_id=?`).bind(reply),
    db.prepare(`UPDATE tickets SET updated_at=?,version=version+1
      WHERE id=? AND EXISTS(SELECT 1 FROM replies WHERE id=? AND ticket_id=tickets.id)`).bind(at,ticket.id,reply)
  ]);
}
