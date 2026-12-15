import { reviewOverview } from './assist-reply-review.js';
import { dialogueState } from './assist-dialog.js';
import { quotaUsed } from './assist-common.js';
import { assistAdmin, needsApproval } from './assist-shadow.js';
import { choice, field, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { activeActor, commit, committed, replayed, statement, type Context } from './store.js';

const admin=`EXISTS (SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin')`;
const current=`(SELECT max(version) FROM assist_modes)`;
const active=`EXISTS (SELECT 1 FROM assist_watch_grants g WHERE g.version=${current} AND g.grant_key=c.grant_key)`;
const labels=`LEFT JOIN article_versions a ON c.action='answer' AND a.article_id=c.target AND a.version=c.revision
  LEFT JOIN support_groups h ON c.action='transfer' AND h.id=c.target`;

export async function monitorReport(ctx:Context,url:URL,demo:boolean,comparison?:string) {
  await assistAdmin(ctx);
  const page=url.searchParams.get('page') ?? '1';
  if (!/^[1-9][0-9]{0,5}$/.test(page)) return invalid('ページ番号を確認してください。');
  const limit=12;
  const query=(sql:string,...args:number[])=>statement(ctx,sql,ctx.actor.id,...args);
  const cases=`FROM assist_watch_recent_cases c JOIN tickets t ON t.id=c.ticket_id ${labels}
    WHERE ${admin} AND (c.outcome='unresolved' OR c.reopened IS NOT NULL OR c.action='transfer')`;
  const [state,stats,stops,usage,entries,dialogue,byDialogue,normal]=await ctx.db.batch<Record<string,unknown>>([
    query(`SELECT m.version,${needsApproval} AS needsApproval,CASE WHEN m.scopes IS NULL THEN m.mode ELSE 'limited' END AS mode,
      p.minimum,p.percent,${quotaUsed} AS reserved FROM assist_modes m CROSS JOIN assist_watch_policy p
      WHERE m.version=${current} AND ${admin}`),
    query(`SELECT c.*,coalesce(a.title,h.name) AS label,${active} AS active
      FROM assist_watch_stats c ${labels} WHERE ${admin} ORDER BY active DESC,latest DESC,grant_key`),
    query(`SELECT z.version,z.ticket_id AS id,z.stopped_at AS stoppedAt,z.reason,z.affected,z.denominator,z.dialogue,
        c.action,c.revision,coalesce(a.title,h.name) AS label,t.kind,t.number,r.cause,r.reviewed_at AS reviewedAt
      FROM assist_watch_stops z JOIN assist_watch_cases c ON c.ticket_id=z.ticket_id
      JOIN tickets t ON t.id=c.ticket_id ${labels} LEFT JOIN assist_watch_reviews r ON r.version=z.version
      WHERE ${admin} ORDER BY z.version DESC LIMIT 10`),
    query(`SELECT provider,model,count(*) AS calls,sum(1-success) AS failed,count(*)-count(usd) AS unknown,
        sum(input) AS input,sum(cached) AS cached,sum(output) AS output,sum(usd) AS usd
      FROM assist_api_usage WHERE ${admin} AND started_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
      GROUP BY provider,model ORDER BY provider,model`),
    query(`SELECT c.ticket_id AS id,c.acted_at AS actedAt,c.action,t.kind,t.number,c.revision,
        coalesce(a.title,h.name) AS label,c.outcome,c.reopened,c.rerouted,c.wrong,
        EXISTS(SELECT 1 FROM assist_dialogs d WHERE d.ticket_id=c.ticket_id) AS dialogue,${active} AS active
      ${cases} ORDER BY (c.wrong IS NOT NULL OR c.rerouted IS NOT NULL OR c.action='answer') DESC,
        c.acted_at DESC,c.ticket_id LIMIT ? OFFSET ?`,limit+1,(Number(page)-1)*limit),
    // Count displayed questions, including the last unanswered one. A
    // conversation that never led to an action has no Phase 11 case.
    query(`WITH conversations AS MATERIALIZED (
        SELECT d.step,${dialogueState} AS status,c.action,c.outcome,c.reopened,c.wrong
        FROM assist_dialogs d JOIN ticket_assist_runs s ON s.id=d.run_id
        JOIN assist_modes m ON m.version=s.mode_version AND m.scopes IS NOT NULL
        JOIN tickets t ON t.id=d.ticket_id JOIN assist_reply_jobs j ON j.run_id=d.run_id
        LEFT JOIN assist_watch_recent_cases c ON c.ticket_id=d.ticket_id
        WHERE ${admin} AND d.started_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
      ) SELECT count(*) AS started,coalesce(sum(step),0) AS questions,
        count(*) FILTER(WHERE status IN ('asking','checking')) AS waiting,
        count(*) FILTER(WHERE status='human' AND action IS NULL) AS desk,
        count(*) FILTER(WHERE action='transfer') AS transferred,count(wrong) AS wrong,
        count(*) FILTER(WHERE action='answer') AS answered,count(outcome) AS responded,
        count(*) FILTER(WHERE outcome='resolved' AND reopened IS NULL) AS resolved,count(reopened) AS reopened
      FROM conversations`),
    query(`SELECT c.*,coalesce(a.title,h.name) AS label,${active} AS active
      FROM assist_dialog_stats c ${labels} WHERE ${admin} ORDER BY active DESC,latest DESC,grant_key`),
    query(reviewOverview),
  ]);
  if (!state.results[0] || !normal.results[0]) return missing();
  return json({...state.results[0],normal:normal.results[0],demo,dialogue:dialogue.results[0],byDialogue:byDialogue.results,
    ...(demo && comparison ? {comparison:JSON.parse(comparison)}:{}),stats:stats.results,stops:stops.results,usage:usage.results,
    entries:entries.results.slice(0,limit),page:Number(page),more:entries.results.length>limit});
}

// A review records the administrator's finding only. The normal-mode and
// scope gates independently require a new, post-stop shadow approval.
export async function reviewStop(ctx:Context) {
  await assistAdmin(ctx);
  const body=await jsonInput(ctx.request,['version','cause']);
  const version=integer(body.version,1,2147483647);
  const cause=choice(body.cause,['knowledge','routing','policy','expected','unknown'] as const);
  const action='automation.assist.review';
  const input=[version,cause];
  const prior=await replayed(ctx,action,input);
  if (prior) return json(prior);
  return json(await commit(ctx,{
    action,input,target:'assist-stop-'+version,
    gate:`SELECT 1 FROM assist_watch_stops z WHERE ${admin} AND z.version=?
      AND NOT EXISTS (SELECT 1 FROM assist_watch_reviews r WHERE r.version=z.version)`,
    gateArgs:[ctx.actor.id,version],detail:"json_object('version',?,'cause',?)",detailArgs:[version,cause],
    write:(event,now)=>[statement(ctx,`INSERT INTO assist_watch_reviews(version,event_id,cause,reviewed_at)
      SELECT ?,?,?,? WHERE ${committed}`,version,event,cause,now,event)],
  }));
}

export async function wrongRoute(ctx:Context) {
  await assistAdmin(ctx);
  const body=await jsonInput(ctx.request,['version','ticketId']);
  const version=integer(body.version,1,2147483647);
  const id=field(body.ticketId,'チケット',80);
  if (!uuid.test(id)) return invalid('チケットを確認してください。');
  const action='automation.assist.wrong';
  const input=[version,id];
  const prior=await replayed(ctx,action,input);
  if (prior) return json(prior);
  return json(await commit(ctx,{
    action,input,target:id,
    gate:`SELECT 1 FROM assist_watch_recent_cases c WHERE ${admin} AND c.ticket_id=? AND c.action='transfer'
      AND c.wrong IS NULL AND ${current}=?`,gateArgs:[ctx.actor.id,id,version],
    detail:"json_object('version',?)",detailArgs:[version],
    write:(event,now)=>[statement(ctx,`INSERT INTO assist_watch_signals(ticket_id,kind,occurred_at,event_id)
      SELECT ?,'wrong',?,? WHERE ${committed}`,id,now,event,event)],
  }));
}
