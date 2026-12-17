import { currentArticle } from './policy-reply.js';
import { completionGate } from './incident-closure.js';
import { draftEvidence, samePublication } from './assist-search.js';
import { localAdvice } from './assist-local.js';
import { supported } from './assist-auto-reply.js';
import type { Ticket } from './assist-common.js';
import { currentGrant, stillUncontested } from './policy-auto-reply.js';
import { matches, receiving } from './assist-escalation.js';
import { choice, field, forbidden, integer, invalid, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';

// Both the detail page and the atomic write check the original automatic
// reply. Even a private note (which doesn't bump the ticket version) wins.
const respondable = `u.role='requester' AND t.requester_id=u.id AND t.version=2
  AND j.state='answered' AND f.ticket_id IS NULL AND t.status='open' AND t.priority=4
  AND t.group_id='helpdesk' AND t.assignee_id IS NULL AND t.merged_into_id IS NULL
  AND t.parent_ticket_id IS NULL AND NOT EXISTS (SELECT 1 FROM tickets child WHERE child.parent_ticket_id=t.id)
  AND EXISTS (SELECT 1 FROM replies r WHERE r.id=j.reply_id AND r.ticket_id=t.id
    AND r.author_id='surf-assist' AND r.visibility='public')
  AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.ticket_id=t.id AND r.id<>j.reply_id)
  AND NOT EXISTS (SELECT 1 FROM assist_escalations e WHERE e.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM outage_tickets ot WHERE ot.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM automation_runs a WHERE a.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM ticket_merges m WHERE m.target_ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.target_type='ticket' AND a.target_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM asset_tickets a WHERE a.ticket_id=t.id)
  AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.ticket_id=t.id)`;

// Only the original, still-enabled clause can waive a human response or
// trigger an automatic transfer. A requester can always ask the desk instead.
const liveClause=`EXISTS (SELECT 1 FROM policy_reply_grants g JOIN policy_versions v ON v.id=g.version_id
  JOIN policy_decisions d ON d.version_id=v.id LEFT JOIN policy_withdrawals w ON w.code=v.code
  JOIN policy_clauses c ON c.version_id=v.id AND c.ordinal=g.ordinal AND c.body_sha256=g.sha
  WHERE g.seq=j.grant_seq AND ${currentGrant})`;

const liveArticle=`EXISTS(SELECT 1 FROM articles a WHERE a.id=j.article_id AND a.published_version=j.article_version
  AND ${currentArticle('a.id','j.article_version')})`;
const articles={jobs:'assist_reply_jobs',outcomes:'assist_reply_outcomes',permission:'follow_up',live:liveArticle};
const policies={jobs:'policy_auto_jobs',outcomes:'policy_auto_outcomes',permission:'policy_follow_up',live:liveClause};
type Source=typeof articles;

// The original citation may remain published while a second source has
// appeared. Repeat the original checks against the requester's current
// evidence, then compare the publication stamp again inside the write.
export async function followupEvidence(ctx:Context,id:string,reply:string,policy:boolean) {
  const source=policy ? policies : articles;
  const row=await statement(ctx,`SELECT t.id,t.requester_id,t.title,t.description,t.category,t.kind,t.priority,
      (SELECT stamp FROM assist_publication) AS publication,
      ${policy ? 'g.version_id,g.ordinal' : `j.article_id,j.article_version,p.articles,
        (SELECT group_concat(answer,char(10) ORDER BY step) FROM assist_dialog_turns WHERE ticket_id=t.id) AS answers`}
    FROM tickets t JOIN users u ON ${activeActor}
    JOIN ${source.jobs} j ON j.ticket_id=t.id
    ${policy ? 'JOIN policy_reply_grants g ON g.seq=j.grant_seq' : 'JOIN assist_reply_policies p ON p.version=j.policy_version'}
    WHERE t.id=? AND t.requester_id=u.id AND u.role='requester' AND j.reply_id=? AND j.state='answered'
      AND (${source.live})`,ctx.actor.id,id,reply).first<Ticket & {
        publication:string;version_id:string;ordinal:number;
        article_id:string;article_version:number;articles:string;answers:string|null
      }>();
  if (!row) return null;
  if (policy) {
    return await stillUncontested(ctx.db,row,row.version_id,row.ordinal) ? row.publication : null;
  }
  const ticket=row.answers ? {...row,title:row.answers+'\n'+row.title} : row;
  const evidence=await draftEvidence(ctx.db,row.requester_id,ticket.title+'\n'+ticket.description);
  if (evidence.sourceConflict || evidence.publication!==row.publication) return null;
  const advice=localAdvice(ticket,evidence.articles,null);
  const match=supported(ticket,row.articles,{decision:advice.action,articles:evidence.articles});
  return match && match.article.id===row.article_id && match.article.version===row.article_version
    ? row.publication : null;
}

// Summarize only the actual public exchange. The outcome receipt doubles
// as the fixed requester reply ID, not a free-form report of attempted steps.
// Read through the same ticket authorization and snapshot as the conversation,
// even when the automatic reply has fallen off the latest page.
const exchange = `SELECT json_object(
    'guidance',substr(sent.body,1,241),'articleVersion',sent.article_version,
    'requesterReply',(SELECT substr(r.body,1,241) FROM replies r
      WHERE r.ticket_id=t.id AND r.visibility='public' AND r.author_id=t.requester_id
        AND r.rowid>sent.rowid AND r.id IS NOT f.event_id ORDER BY r.rowid DESC LIMIT 1),
    'lastSpeaker',(SELECT CASE WHEN r.author_id=t.requester_id THEN 'requester' ELSE 'staff' END
      FROM replies r
      WHERE r.ticket_id=t.id AND r.rowid>sent.rowid AND r.visibility='public'
        AND r.author_id<>'surf-assist' AND r.id IS NOT f.event_id
        AND NOT EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=r.id)
      ORDER BY r.rowid DESC LIMIT 1))
    FROM replies sent WHERE sent.id=j.reply_id AND sent.ticket_id=t.id
      AND sent.visibility='public' AND sent.author_id='surf-assist'`;

function followup(source:Source) {
  return `(SELECT json_object('replyId',j.reply_id,'outcome',f.outcome,
    'handling',f.handling,'respondedAt',f.responded_at,'canRespond',CASE WHEN ${respondable} THEN 1 ELSE 0 END,
    'attempt',json_extract(receipt.detail,'$.attempt'),
    'exchange',json(CASE WHEN ${staffTicket} THEN (${exchange}) END),
    'reopened',EXISTS(SELECT 1 FROM ticket_sla_events e WHERE e.ticket_id=t.id
        AND f.outcome='resolved' AND e.kind='reopened' AND e.occurred_at>=f.responded_at)
    ${source===policies ? `, 'policy',1,'canResolve',${liveClause}` : ''})
    FROM ${source.jobs} j LEFT JOIN ${source.outcomes} f ON f.ticket_id=j.ticket_id
    LEFT JOIN operations receipt ON receipt.event_id=f.event_id AND receipt.target_id=t.id
    WHERE j.ticket_id=t.id AND j.state='answered')`;
}

export const followupColumn=`coalesce(${followup(articles)},${followup(policies)}) AS assist_followup`;

// The administrator opted in at intake. No later policy, including one
// re-enabled with identical keywords, can grant permission retroactively.
const destinationFor = (source:Source) => ` FROM ${source.jobs} j
  JOIN assist_routing_policies p ON p.version=j.followup_version
  JOIN support_groups g ON g.id=?
  JOIN ticket_assist_runs s ON s.id=j.run_id JOIN assist_modes m ON m.version=s.mode_version
  WHERE m.mode='normal' AND m.scopes IS NULL AND m.version=(SELECT max(version) FROM assist_modes)
    AND j.ticket_id=? AND p.${source.permission}=1 AND p.provider<>'off' AND ${samePublication} AND (${source.live})
    AND p.version=(SELECT max(version) FROM assist_routing_policies)
    AND ` + receiving + ` AND ` + committed;

function transfer(ctx:Context, id:string, target:string, event:string, now:string, reason:string,source:Source,publication:string) {
  const destination=destinationFor(source);
  return [
    // An external intake policy may not have a routing job (no consent).
    // Retain the original job if present, otherwise attach a terminal local
    // record for the existing handoff/receipt path. Never queue a new run.
    statement(ctx, `INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,state,outcome,finished_at)
      SELECT j.ticket_id,j.run_id,j.followup_version,'kept','followup_only',?` + destination +
      ` ON CONFLICT(ticket_id) DO NOTHING`, now, target, id, publication, event),
    statement(ctx, `INSERT INTO assist_escalations(id,ticket_id,from_group_id,to_group_id,reason,created_at,followup_event)
      SELECT ?,j.ticket_id,'helpdesk',g.id,?,?,?` + destination + `
      AND EXISTS (SELECT 1 FROM assist_routing_jobs h WHERE h.ticket_id=j.ticket_id
        AND h.policy_version=j.followup_version AND h.run_id=j.run_id)`,
    crypto.randomUUID(), reason, now, event, target, id, publication, event),
  ];
}

export async function recordOutcome(ctx:Context, id:string) {
  if (ctx.actor.role !== 'requester') return forbidden();
  const body = await jsonInput(ctx.request, ['version','replyId','outcome','language','attempt']);
  const version = integer(body.version, 1, 2147483646);
  const replyId = field(body.replyId, '返信ID', 80);
  const outcome = choice(body.outcome, ['resolved','unresolved'] as const);
  const language = body.language === undefined ? null : choice(body.language, ['ja','en'] as const);
  const action = 'ticket.assist.outcome';
  const attempt = body.attempt === undefined ? null : choice(body.attempt, ['not_started','blocked','completed'] as const);
  if (attempt && outcome!=='unresolved') return invalid('未解決の場合だけ実施状況を選択できます。');
  const input = [id, version, replyId, outcome, language, ...(attempt ? [attempt] : [])];
  const prior = await replayed(ctx, action, input);
  if (prior) return prior;

  const ticket = await statement(ctx, `SELECT t.title,t.description || ' ' || coalesce((
      SELECT group_concat(answer,' ') FROM assist_dialog_turns WHERE ticket_id=t.id
    ),'') AS description,u.language,p.routes,pj.run_id AS policy
    FROM tickets t JOIN users u ON ` + activeActor + `
    LEFT JOIN assist_reply_jobs j ON j.ticket_id=t.id
    LEFT JOIN policy_auto_jobs pj ON pj.ticket_id=t.id AND pj.state='answered'
    LEFT JOIN assist_routing_policies p ON p.version=coalesce(pj.followup_version,j.followup_version)
    WHERE t.id=? AND t.requester_id=u.id AND t.parent_ticket_id IS NULL`, ctx.actor.id, id)
    .first<{title:string; description:string; language:string; routes:string|null; policy:string|null}>();
  if (!ticket) return missing();
  const source=ticket.policy ? policies : articles;
  const resolved = outcome === 'resolved';
  const routes = !resolved && ticket.routes ? matches(ticket, JSON.parse(ticket.routes)) : [];
  const publication = resolved || routes.length===1
    ? await followupEvidence(ctx,id,replyId,source===policies) : null;
  const en = (language ?? ticket.language) === 'en';
  const reason = en ? 'The automatic reply did not resolve the issue. The requester asked for human help.'
    : '自動返信では解決せず、依頼者が担当者による対応を希望しました。';
  const message = en ? 'The issue is still unresolved. I would like help from a person.'
    : '解決しなかったため、担当者の対応を希望します。';
  return commit(ctx, {
    action, input, target:id,
    gate:`SELECT 1 FROM tickets t JOIN users u ON ` + activeActor + `
      JOIN ${source.jobs} j ON j.ticket_id=t.id LEFT JOIN ${source.outcomes} f ON f.ticket_id=t.id
      WHERE t.id=? AND t.version=? AND j.reply_id=? AND (${resolved ? samePublication+' AND ('+source.live+')' : '1'}) AND (${respondable})
        ${resolved ? completionGate(ctx) : ''}`,
    gateArgs:[ctx.actor.id, id, version, replyId,...(resolved?[publication]:[])],
    detail:'?', detailArgs:[JSON.stringify({replyId,outcome,
      ...(source===policies ? {source:'policy'} : {}), ...(attempt ? {attempt} : {})})],
    write:(event, now) => [
      ...(routes.length === 1 && publication ? transfer(ctx, id, routes[0].groupId, event, now, reason,source,publication) : []),
      statement(ctx, `INSERT INTO ${source.outcomes}(ticket_id,reply_id,event_id,outcome,handling,responded_at)
        SELECT ?,?,?,?,CASE WHEN ?='resolved' THEN 'resolved'
          WHEN EXISTS (SELECT 1 FROM assist_escalations WHERE followup_event=?) THEN 'transferred'
          ELSE 'helpdesk' END,? WHERE ` + committed, id, replyId, event, outcome, outcome, event, now, event),
      ...(resolved ? [
        statement(ctx, `UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=version+1
          WHERE id=? AND ` + committed, now, now, id, event),
        statement(ctx, `UPDATE ticket_sla SET first_response_waived=1
          WHERE ticket_id=? AND first_response_at IS NULL AND ` + committed, id, event),
      ] : [
        // Update the group before publishing the confirmed requester message
        // so normal public-reply delivery uses the actual receiving team.
        statement(ctx, `UPDATE tickets SET group_id=coalesce(
          (SELECT to_group_id FROM assist_escalations WHERE followup_event=?),group_id),
          updated_at=?,version=version+1 WHERE id=? AND ` + committed, event, now, id, event),
        statement(ctx, `INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
          SELECT ?,?,?,'public',?,? WHERE ` + committed, event, id, ctx.actor.id, message, now, event),
      ]),
    ],
  });
}
