import { assistPaused, metered } from './assist-usage.js';
import { externalApproved } from './assist-external.js';
import { absentAt, nowSql } from './absences.js';
import { inScope, caution, keptOutcome, keyFor, keywordIn, models, protectedReason, unattended, withinBudget, type Db, type Provider, type Ticket } from './assist-common.js';
import { efforts, providerAdvice } from './assist-provider.js';
import { type Route } from './assist-policy.js';
import { samePublication, type AssistArticle } from './assist-search.js';
import { conflict, forbidden, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';

export const receiving = `g.active=1 AND g.id<>'helpdesk' AND EXISTS (
  SELECT 1 FROM memberships m JOIN users a ON a.id=m.user_id AND a.active=1 AND a.role IN ('agent','admin')
  WHERE m.group_id=g.id AND NOT ` + absentAt('a.id', nowSql) + `)`;

// Reuse for both the preflight reservation and the final atomic transfer.
// A memo, a new assignment, a revised policy or a newer assist run wins.
const movable = `${inScope('transfer',true)} AND p.version=(SELECT max(version) FROM assist_routing_policies)
  AND (p.provider='local' OR p.provider=j.consent)
  AND (` + unattended + `)
  AND EXISTS (SELECT 1 FROM json_each(p.routes) path WHERE json_extract(path.value,'$.groupId')=g.id)
  AND ` + receiving;
const ticketJoin = ` JOIN tickets t ON t.id=j.ticket_id
  JOIN ticket_assist_runs s ON s.id=j.run_id AND s.ticket_id=t.id
  JOIN assist_routing_policies p ON p.version=j.policy_version
  JOIN support_groups g ON g.id=? `;

// The automatic path may only send company-wide published evidence.
// A changed citation cancels the transfer even if another article matched.
const fresh = `NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS (
  SELECT 1 FROM articles a JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
  WHERE a.id=json_extract(ref.value,'$.id') AND v.version=json_extract(ref.value,'$.version')
    AND v.visibility='company'))`;

export function matches(ticket: Pick<Ticket, 'title' | 'description'>, routes: Route[]) {
  const text = (ticket.title + '\n' + ticket.description).normalize('NFKC').toLowerCase();
  return routes.filter(route => route.keywords.some(word => keywordIn(text, word)));
}

export type IntakeJob = Ticket & { run:string; dialogue:number; shadow:number; routes:string|null; provider:Provider|null; reply_provider:Provider|null; approvals:string|null };

// Only called after the local recommendation for an enrolled Web creation.
// The model returns data, has no credentials for SURF and cannot pick an
// arbitrary destination. Policy and model must agree on exactly one group.
export async function routeIntake(db: Db, ticket: IntakeJob, env: Env,
  local: { decision:string; articles:AssistArticle[]; policyBound?:boolean; sourceConflict?:boolean; publication?:string|null } | undefined) {
  const provider = ticket.provider;
  if (!provider || !ticket.routes) return;
  const finish = async (outcome:string, decision:string|null=null, failed=false) => {
    await db.prepare(`UPDATE assist_routing_jobs AS job SET state=?,outcome=${keptOutcome},decision=?,finished_at=?
      WHERE run_id=? AND state IN ('pending','running')`)
      .bind(failed ? 'failed' : 'kept', outcome, decision, new Date().toISOString(), ticket.run).run();
  };
  try {
    if (!local) return await finish('local_unavailable', null, true);
    if (local.policyBound || local.sourceConflict) return await finish('protected');
    const external = provider !== 'local';
    if (external ? caution(ticket) : protectedReason(ticket)) return await finish('protected');
    const matched = matches(ticket, JSON.parse(ticket.routes));
    if (matched.length !== 1) return await finish(matched.length ? 'ambiguous' : 'unmatched');
    const target = matched[0].groupId;
    if (!external && local.decision !== 'escalate') return await finish('no_escalation', local.decision);
    const articles = external ? local.articles : [];
    const evidence = JSON.stringify(articles.map(a => ({ id:a.id, version:a.version })));
    const guard = external ? samePublication + ' AND ' + fresh : fresh;
    const guardArgs = external ? [local.publication ?? null, evidence] : [evidence];
    let decision = local.decision;
    // Only a network request needs a separate reservation. A local transfer
    // can validate directly inside the same transaction that moves the ticket.
    if (external) {
      const key = keyFor(env, provider);
      if (!key) return await finish('provider_disabled', null, true);
      const started = new Date().toISOString();
      const claim = await db.prepare(`UPDATE assist_routing_jobs AS job SET state='running',started_at=?,model=?,effort=?,evidence=?
        WHERE job.run_id=? AND job.state='pending' AND EXISTS (
          SELECT 1 FROM assist_routing_jobs j ` + ticketJoin + ` WHERE j.ticket_id=job.ticket_id AND `
          + movable + ` AND ` + guard + ') AND NOT ' + assistPaused
          + ' AND ' + externalApproved(provider, 'routing') + ' AND ' + withinBudget)
        .bind(started, models[provider], efforts[provider], evidence, ticket.run, target, ...guardArgs).run();
      if (!claim.meta.changes) return await finish('guard_or_limit');
      const teams = await db.prepare(`SELECT g.id,g.name FROM assist_routing_jobs j ` + ticketJoin +
        ` WHERE j.run_id=? AND j.state='running' AND ` + movable + ` AND ` + guard)
        .bind(target, ticket.run, ...guardArgs).first<{id:string;name:string}>();
      if (!teams) return await finish('changed');
      const advice = await metered(db,ticket.run,'routing','routing',provider,models[provider],usage=>providerAdvice(provider, key, models[provider], {
        title:ticket.title, description:ticket.description, category:ticket.category, kind:ticket.kind,
        articles, groups:[teams],
      },fetch,usage));
      decision = advice.action;
      if (decision !== 'escalate') return await finish('no_escalation', decision);
      if (advice.groupId !== target) return await finish('destination_mismatch', decision);
    }

    if (ticket.shadow) {
      const result = await db.prepare(`UPDATE assist_routing_jobs SET state='kept',outcome='shadow_transfer',
        shadow_group_id=?,decision=?,model=?,finished_at=? WHERE run_id=? AND EXISTS (
        SELECT 1 FROM assist_routing_jobs j ` + ticketJoin + ` WHERE j.run_id=? AND j.state=? AND `
        + movable + ' AND ' + guard + ')')
        .bind(target,decision,models[provider],new Date().toISOString(),ticket.run,target,ticket.run,
          external ? 'running' : 'pending',...guardArgs).run();
      if (!result.meta.changes) await finish('changed');
      return;
    }
    // Store a bounded explanation, never model prose or internal ticket text.
    const ja = /[ぁ-んァ-ヶ一-龯]/.test(ticket.title + ticket.description);
    const reason = external
      ? (ja ? 'AIが有人対応を推奨し、登録されたキーワードの担当先と一致しました。'
        : 'The model recommended human support and agreed with the configured keyword route.')
      : ticket.dialogue ? (ja ? '追加確認後、登録されたキーワードに基づき担当チームへ引き継ぎました。'
        : 'Routed by the configured keyword after clarification.')
      : caution(ticket) || (ja ? '一致する公開記事がないため、キーワードに対応するチームへ引き継ぎました。'
        : 'No published article matched. The configured keyword route identified the receiving team.');
    const expected = external ? 'running' : 'pending';
    const transfer = crypto.randomUUID();
    const at = new Date().toISOString();
    // Only the batch that inserted this transfer ID can change the ticket.
    // Existing assignment delivery triggers fire once. No status/SLA change,
    // no ticket.updated rules, no second invocation of the triage service.
    await db.batch([
      db.prepare(`INSERT INTO assist_escalations(id,ticket_id,from_group_id,to_group_id,reason,created_at)
        SELECT ?,t.id,t.group_id,g.id,?,? FROM assist_routing_jobs j ` + ticketJoin +
        ` WHERE j.run_id=? AND j.state=? AND ` + movable + ` AND ` + guard +
        ` ON CONFLICT(ticket_id) DO NOTHING`).bind(transfer, reason, at, target, ticket.run, expected, ...guardArgs),
      db.prepare(`UPDATE tickets SET group_id=?,updated_at=?,version=version+1
        WHERE id=? AND EXISTS(SELECT 1 FROM assist_escalations WHERE id=? AND ticket_id=tickets.id)`)
        .bind(target, at, ticket.id, transfer),
      db.prepare(`UPDATE assist_routing_jobs SET state=CASE WHEN EXISTS(
          SELECT 1 FROM assist_escalations WHERE id=?) THEN 'transferred' ELSE 'kept' END,
        outcome=CASE WHEN EXISTS(SELECT 1 FROM assist_escalations WHERE id=?) THEN 'matched' ELSE 'changed' END,
        started_at=coalesce(started_at,?),finished_at=?,model=?,decision=? WHERE run_id=? AND state=?`)
        .bind(transfer, transfer, at, at, models[provider], decision, ticket.run, expected),
    ]);
  } catch {
    await finish('unavailable', null, true);
  }
}

const canAccept = `e.to_group_id=t.group_id AND t.status IN ('open','pending') AND t.merged_into_id IS NULL
  AND EXISTS (SELECT 1 FROM memberships m JOIN support_groups g ON g.id=m.group_id AND g.active=1
    WHERE m.group_id=e.to_group_id AND m.user_id=u.id)
  AND NOT EXISTS (SELECT 1 FROM assist_escalation_receipts r WHERE r.ticket_id=e.ticket_id)`;

export async function handoff(ctx: Context, id:string) {
  const row = await statement(ctx, `SELECT src.name AS source,dst.name AS destination,
    CASE WHEN e.followup_event IS NULL THEN p.provider ELSE 'local' END AS provider,
    CASE WHEN e.followup_event IS NULL THEN j.model ELSE 'requester-followup-v1' END AS model,
    CASE WHEN e.followup_event IS NULL THEN j.effort END AS effort,
    e.reason,e.created_at,o.occurred_at AS accepted_at,a.name AS accepted_by,(` + canAccept + `) AS can_accept
    FROM assist_escalations e JOIN tickets t ON t.id=e.ticket_id JOIN users u ON ` + activeActor + `
    JOIN support_groups src ON src.id=e.from_group_id JOIN support_groups dst ON dst.id=e.to_group_id
    JOIN assist_routing_jobs j ON j.ticket_id=t.id JOIN assist_routing_policies p ON p.version=j.policy_version
    LEFT JOIN assist_escalation_receipts r ON r.ticket_id=t.id
    LEFT JOIN operations o ON o.event_id=r.event_id LEFT JOIN users a ON a.id=o.actor_id
    WHERE t.id=? AND ` + staffTicket, ctx.actor.id, id).first();
  if (!row) return null;
  return {
    status:'transferred', suggestion:null, availableProviders:[],
    handoff:{ from:row.source, to:row.destination, reason:row.reason, createdAt:row.created_at,
      provider:row.provider, model:row.model, effort:row.effort, acceptedAt:row.accepted_at,
      acceptedBy:row.accepted_by, canAccept:Boolean(row.can_accept) },
  };
}

export async function acceptHandoff(ctx:Context, id:string) {
  await jsonInput(ctx.request, []);
  const action = 'ticket.escalation.accept';
  const input = [id];
  const current = await handoff(ctx, id);
  if (!current) return missing();
  if (await replayed(ctx, action, input)) return json(current);
  if (current.handoff.acceptedAt) return conflict();
  if (!current.handoff.canAccept) return forbidden();
  await commit(ctx, {
    action, input, target:id,
    gate: `SELECT 1 FROM assist_escalations e JOIN tickets t ON t.id=e.ticket_id
      JOIN users u ON ` + activeActor + ` WHERE t.id=? AND ` + staffTicket + ` AND ` + canAccept,
    gateArgs:[ctx.actor.id, id],
    write:event => [statement(ctx, `INSERT INTO assist_escalation_receipts(ticket_id,event_id)
      SELECT ?,? WHERE ` + committed, id,event,event)],
  });
  return json(await handoff(ctx,id) ?? missing());
}
