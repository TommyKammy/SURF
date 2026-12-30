import { currentArticle } from './policy-reply.js';
import { tryPolicyReply } from './policy-auto-reply.js';
import { prepareQuestion } from './assist-policy-question.js';
import { validLinks } from './article-policy-links.js';
import { livePolicy, matchPolicy, policyAdvice, type PolicyCitation, type PolicyMatch } from './assist-regulations.js';
import { localAdvice } from './assist-local.js';
import { applicationNames, ticketIntakeJsonSql } from './incident-intake.js';
import { softwareTargets } from '../public/intake-guidance.js';
import { assistPaused, AssistPausedError, blockedConflict, isAssistPaused, metered } from './assist-usage.js';
import { approvedProviders, externalApproved, ExternalNotApprovedError, isExternalApproved, type ExternalPurpose } from './assist-external.js';
import { answered, replyAfterCreate } from './assist-auto-reply.js';
import { acceptHandoff, handoff, routeIntake, type IntakeJob } from './assist-escalation.js';
import { assistProviders, caution, eligible, keyFor, latest, models, providers, withinBudget,
  type Db, type Group, type Provider, type Ticket } from './assist-common.js';
import { efforts, providerAdvice, reviewPolicy, type AssistAdvice } from './assist-provider.js';
import { draftEvidence, samePublication, type AssistArticle } from './assist-search.js';
import { choice, conflict, field, forbidden, HttpError, invalid, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';

type Run = {
  id: string; ticket_id: string; ticket_version: number; provider: Provider; model: string; effort: string | null; consent: string;
  state: 'pending' | 'ready' | 'failed' | 'stale'; created_at: string;
  reason: string; draft: string; decision: AssistAdvice['action']; group_id: string | null;
  article_id: string | null; article_version: number | null;
  policy_ref:string|null; policy_consent:number; source_blocked:number; evidence:string;
};
// A structured portal request has no consent for external processing or
// automatic actions. Pin a private local run to the post-assignment version.
// Only company databases have intake receipts and their partial index.
const structured = (ctx: Context) => ctx.company ? `EXISTS (SELECT 1 FROM operations o WHERE o.target_id=t.id
  AND o.action='ticket.create' AND json_extract(o.detail,'$.intake') IS NOT NULL)` : '0';
const application = (ctx: Context) => ctx.company ? `(SELECT CASE
  WHEN json_extract(${ticketIntakeJsonSql('t')},'$.topic')='teams' THEN 'Teams'
  ELSE json_extract(${ticketIntakeJsonSql('t')},'$.application') END)` : 'NULL';
// Older assigned drafts could mistake a vendor or alias for a symptom.
const staffModel = 'local-staff-v5';
const currentModel = `(s.provider<>'local' OR s.model='${staffModel}' OR s.article_id IS NULL
  OR t.assignee_id IS NULL OR t.category<>'software')`;
const assigned = `t.assignee_id IS NOT NULL AND t.priority IN (3,4) AND t.group_id<>'security'
  AND (SELECT mode='normal' AND scopes IS NULL FROM assist_modes ORDER BY version DESC LIMIT 1)`;
// A refresh gets a different event ID, but the assignment still scopes it.
const canUse = (ctx: Context) => `((t.assignee_id IS NULL AND NOT ${structured(ctx)}
  AND NOT EXISTS (SELECT 1 FROM ticket_assist_runs prior JOIN operations claim ON claim.event_id=prior.id
    WHERE prior.ticket_id=t.id AND claim.action='ticket.accept'))
  OR (${assigned} AND t.assignee_id=u.id))`;

const personalPortal = `EXISTS (SELECT 1 FROM operations o WHERE o.target_id=t.id AND o.action='ticket.create'
  AND json_extract(o.detail,'$.intake.proxy')=0 AND json_extract(o.detail,'$.proposalId') IS NULL
  AND coalesce(json_extract(o.detail,'$.intake.channel'),'portal')='portal'
  AND json_extract(o.detail,'$.intake.topic')<>'security'
  AND json_extract(o.detail,'$.intake.department') IS NULL
  AND coalesce(json_extract(o.detail,'$.intake.review'),'')<>'pending')`;

// A paused or urgent claim may have no run. Recheck the same portal rules
// on explicit first use, including ownership and the absence of a rival run.
const initialPortal = `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
  WHERE t.id=? AND t.assignee_id=u.id AND ${staffTicket} AND ${assigned}
    AND ${eligible} AND ${personalPortal}
    AND NOT EXISTS (SELECT 1 FROM ticket_assist_runs prior WHERE prior.ticket_id=t.id)
    AND NOT EXISTS (SELECT 1 FROM assist_shadow_cases WHERE ticket_id=t.id)
    AND NOT EXISTS (SELECT 1 FROM assist_dialogs WHERE ticket_id=t.id)`;

export function assignedIntake(ctx: Context, event: string, id: string, now: string) {
  return statement(ctx, `INSERT INTO ticket_assist_runs(id,ticket_id,ticket_version,provider,model,consent,created_at,mode_version,intake_category)
    SELECT ?,t.id,t.version,'local',?,'[]',?,(SELECT max(version) FROM assist_modes),t.category
    FROM tickets t WHERE t.id=? AND ${committed} AND ${eligible} AND ${assigned}
      AND ${personalPortal}`,
    event, staffModel, now, id, event);
}

// A standard Web claim gets its own local run. The creation receipt is
// proof of opt-in scope, not permission to replay an automatic action.
export function claimedIntake(ctx: Context, event: string, id: string, now: string) {
  return statement(ctx, `INSERT INTO ticket_assist_runs(id,ticket_id,ticket_version,provider,model,
      consent,knowledge_consent,policy_consent,created_at,mode_version,intake_category)
    SELECT ?,t.id,t.version,'local',?,s.consent,s.knowledge_consent,s.policy_consent,?,
      (SELECT max(version) FROM assist_modes),t.category
    FROM tickets t JOIN ticket_assist_runs s ON s.ticket_id=t.id
    JOIN operations o ON o.event_id=s.id AND o.action='ticket.create'
    WHERE t.id=? AND ${committed} AND ${eligible} AND ${assigned}
      AND json_extract(o.detail,'$.intake') IS NULL
      AND NOT EXISTS (SELECT 1 FROM assist_shadow_cases WHERE ticket_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM assist_dialogs WHERE ticket_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM assist_escalations WHERE ticket_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM ticket_assist_runs prior WHERE prior.ticket_id=t.id
        AND prior.policy_question IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM assist_reply_jobs j WHERE j.run_id=s.id AND j.outcome='policy_impact')`,
    event, staffModel, now, id, event);
}

export async function assistAfterAssignment(ctx: Context, operationId: string) {
  // Only finish this operation's reservation. Losing a race or a failed
  // search must never roll back an accepted ticket or start another job.
  try {
    const ticket = await statement(ctx, `SELECT t.id,t.requester_id,t.group_id,t.title,t.description,t.kind,
      t.priority,t.version,t.category,t.assignee_id,s.id AS run,${structured(ctx)} AS structured,
      ${application(ctx)} AS application FROM operations o
      JOIN ticket_assist_runs s ON s.id=o.event_id JOIN tickets t ON t.id=s.ticket_id
      WHERE o.actor_id=? AND o.operation_id=? AND s.state='pending' AND s.provider='local'
        AND s.ticket_version=t.version AND ${latest} AND ${eligible} AND ${assigned}`,
      ctx.actor.id, operationId).first<Ticket & {run:string}>();
    if (ticket) await runAssist(ctx.db, ticket, ticket.run, 'local', undefined,
      ticket.assignee_id===ctx.actor.id ? {ctx} : undefined);
  } catch {
    // A pending run times out in read() and can be retried by the assignee.
  }
}

export function assistIntake(ctx: Context, event: string, id: string, now: string, consent: string[], knowledgeConsent: string[], policyConsent:boolean, clarify:boolean) {
  return statement(ctx, `INSERT INTO ticket_assist_runs(id,ticket_id,ticket_version,provider,model,consent,knowledge_consent,policy_consent,policy_question,created_at,mode_version,intake_category)
    SELECT ?,t.id,t.version,'local',?,?,?,?,?,?,(SELECT max(version) FROM assist_modes),t.category FROM tickets t WHERE t.id=? AND ` + committed,
    event, models.local, JSON.stringify(consent), JSON.stringify(knowledgeConsent), Number(policyConsent), clarify ? JSON.stringify({state:'requested'}) : null, now, id, event);
}

const activeTeam = `g.active=1 AND EXISTS (SELECT 1 FROM memberships m JOIN users a ON a.id=m.user_id
  WHERE m.group_id=g.id AND a.active=1 AND a.role IN ('agent','admin'))`;
// Recheck the entire context, including non-cited evidence that an external
// model may have used. Both requester and reading agent must still have access.
const readableEvidence = `NOT EXISTS (
  SELECT 1 FROM json_each(s.evidence) ref WHERE NOT EXISTS (
    SELECT 1 FROM articles a JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
    JOIN users req ON req.id=t.requester_id AND req.active=1
    WHERE a.id=json_extract(ref.value,'$.id') AND v.version=json_extract(ref.value,'$.version')
      AND (v.visibility='company' OR (v.visibility='department' AND v.department=req.department
        AND (u.role='admin' OR v.department=u.department)))
  ))`;
// Keep this outside the nested access checks to fit D1's expression depth at commit.
const currentSources = `(s.evidence='[]' OR (
  s.article_policy_stamp=(SELECT stamp FROM policy_reply_snapshot)
  AND NOT EXISTS (SELECT 1 FROM json_each(s.evidence) ref
    WHERE NOT (${currentArticle("json_extract(ref.value,'$.id')","json_extract(ref.value,'$.version')")}))))`;
const usable = `((s.ticket_version=t.version AND (${readableEvidence}))
  AND ((s.group_id IS NULL OR EXISTS (SELECT 1 FROM support_groups g WHERE g.id=s.group_id AND ${activeTeam}))
    AND NOT EXISTS (SELECT 1 FROM assist_reply_jobs j WHERE j.run_id=s.id AND j.outcome='policy_impact')
    AND (${currentSources} AND ${livePolicy})))`;

export const assistApproval = (ctx: Context) => `SELECT 1 FROM ticket_assist_runs s JOIN tickets t ON t.id=s.ticket_id
  JOIN users u ON ` + activeActor + ` WHERE t.id=? AND s.id=? AND NOT EXISTS (SELECT 1 FROM assist_shadow_cases WHERE ticket_id=t.id) AND NOT EXISTS (SELECT 1 FROM assist_dialogs WHERE ticket_id=t.id) AND s.state='ready' AND ` + latest + ` AND `
  + staffTicket + ` AND ` + eligible + ` AND ` + canUse(ctx) + ` AND ` + currentModel + ` AND ` + usable;
export function reviewStatement(ctx: Context, event: string, run: string, feedback: string, body?: string) {
  return statement(ctx, `INSERT INTO ticket_assist_reviews(event_id,run_id,feedback)
    SELECT ?,id,CASE WHEN ? IS NOT NULL AND draft<>? THEN 'edited' ELSE ? END
    FROM ticket_assist_runs WHERE id=? AND ` + committed, event, body ?? null, body ?? null, feedback, run, event);
}

async function groupOptions(db: Db, ticket: Ticket) {
  // Use the configured service routes and actual post-rule assignment.
  // Do not send the entire organization directory to a provider.
  const hint = /VPN|Wi-Fi|ネットワーク|network|DNS/i.test(ticket.title) ? 'network'
    : /パスワード|アカウント|password|account/i.test(ticket.title) ? 'account'
    : /アプリ|application|software/i.test(ticket.title) ? 'software' : ticket.category;
  return (await db.prepare(`SELECT g.id,g.name FROM support_groups g
    WHERE (` + activeTeam + `) AND (g.id=? OR g.id IN (SELECT group_id FROM sla_category_routes WHERE active=1))
    ORDER BY CASE WHEN g.id=? AND g.id<>'helpdesk' THEN 0
      WHEN g.id=(SELECT group_id FROM sla_category_routes WHERE active=1 AND category=?) THEN 1
      WHEN g.id=? THEN 2 ELSE 3 END,g.id LIMIT 12`)
    .bind(ticket.group_id, ticket.group_id, hint, ticket.group_id).all<Group>()).results;
}

async function runAssist(db: Db, ticket: Ticket | (IntakeJob & {direct:number}), runId: string, provider: Provider, embeddings:Fetcher|undefined,
  manual?: { ctx: Context; key?: string; policy?:PolicyCitation; articleId?:string|null; articleVersion?:number|null }) {
  const complete = async (state: 'failed'|'stale') => {
    await db.prepare(`UPDATE ticket_assist_runs SET state=?,finished_at=?
      WHERE id=? AND state='pending'`).bind(state, new Date().toISOString(), runId).run();
  };
  try {
    const blocked = Boolean(caution(ticket));
    const query=ticket.title+'\n'+ticket.description;
    // Support ordinary Web drafts as well as structured claims. Do not
    // change the evidence/approval path for automated actions or providers.
    const automatic='reply_provider' in ticket && (ticket.reply_provider || ticket.provider || ticket.direct || ticket.shadow);
    const targets=provider==='local' && !automatic && !ticket.structured && ticket.category==='software'
      ? softwareTargets(query,applicationNames) : new Set<string>();
    if (targets.size===1) ticket={...ticket,application:[...targets][0]};
    const [{articles:found,sourceConflict,onlyContradictions,publication,policyStamp}, groups, policy] = await Promise.all([
      blocked || targets.size>1 ? {articles:[],sourceConflict:false,onlyContradictions:false,publication:null,policyStamp:null}
        : draftEvidence(db, ticket.requester_id, query,
          'reply_provider' in ticket && !!ticket.reply_provider,ticket.application),
      ticket.structured ? [] : groupOptions(db, ticket),
      provider==='local' && !ticket.structured && !blocked && !('shadow' in ticket && ticket.shadow)
        ? matchPolicy(db,ticket,embeddings) : manual?.policy ?? null,
    ]);
    let articles = found;
    if (manual) {
      const { ctx } = manual;
      if (provider!=='local' && sourceConflict) { await complete('stale'); return; }
      // A fresh read after the reservation prevents a stale session, note,
      // team change or unpublished version from reaching a provider.
      const live = await statement(ctx, `SELECT (
          SELECT json_group_array(a.id) FROM articles a
          JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
          JOIN json_each(?) ref ON a.id=json_extract(ref.value,'$.id') AND v.version=json_extract(ref.value,'$.version')
          WHERE NOT EXISTS (SELECT 1 FROM policy_reply_stops h WHERE h.article_id=a.id AND h.version=v.version)
            AND (v.policy_links='[]' OR ${validLinks('v.policy_links')})
            AND (v.visibility='company' OR (v.visibility='department' AND v.department=req.department
            AND (u.role='admin' OR u.department=v.department)))
        ) AS allowed
        FROM tickets t JOIN users u ON ` + activeActor +
        ` JOIN users req ON req.id=t.requester_id AND req.active=1
          JOIN local_sessions l ON l.user_id=u.id AND l.token=? AND l.expires_at>unixepoch()
          JOIN ticket_assist_runs s ON s.ticket_id=t.id WHERE u.authz_version=? AND t.id=?
          AND (? IS NULL OR ${samePublication}) AND (? IS NULL OR (SELECT stamp FROM policy_reply_snapshot)=?)
          AND s.id=? AND s.state='pending' AND s.ticket_version=t.version AND ${livePolicy} AND ` + latest +
          ` AND ` + staffTicket + ` AND ` + eligible, refs(found), ctx.actor.id, ctx.session,
        ctx.actor.authz_version, ticket.id, publication, publication, policyStamp, policyStamp, runId).first<{allowed:string}>();
      if (!live) { await complete('stale'); return; }
      const allowed: string[] = JSON.parse(live.allowed);
      articles = found.filter(item => allowed.includes(item.id));
      if (manual.policy) {
        articles=articles.filter(a=>a.id===manual.articleId && a.version===manual.articleVersion);
        if (manual.articleId && !articles.length) { await complete('stale'); return; }
      }
    }
    const input = { title: ticket.title, description: ticket.description, category: ticket.category, kind: ticket.kind, articles, groups };
    let advice:AssistAdvice;
    // Conflict removes every article. Staff may still review a current policy
    // on its own or a generic escalation for contradictory linked text.
    if (policy) {
      const base=localAdvice(ticket,articles,groups[0]?.id ?? null);
      advice=policyAdvice(policy,base,articles);
      if (provider!=='local' && 'id' in policy) {
        const decision=await metered(db,runId,'draft','policy',provider,models[provider],
          usage=>reviewPolicy(provider,manual!.key!,models[provider],{
            title:ticket.title,description:ticket.description,clause:{id:'P1',text:policy.quote},
            article:advice.articleId ? base.draft : null,
          },fetch,usage));
        advice=policyAdvice(policy,base,articles,decision);
      }
    } else {
      advice=provider === 'local'
        ? localAdvice(ticket, articles, groups[0]?.id ?? null)
        : await metered(db,runId,'draft','draft',provider,models[provider],
          usage=>providerAdvice(provider, manual!.key!, models[provider], input, fetch, usage));
    }
    const cited = articles.find(a => a.id === advice.articleId);
    if ((ticket.structured || (ticket.assignee_id && ticket.priority>=3)) && !cited && !policy && provider==='local') {
      advice.draft = '';
      if (!blocked && !sourceConflict) advice.action = 'clarify';
    }
    const evidence = provider === 'local' ? (cited ? [cited] : []) : articles;
    const question=provider==='local' && 'clarify' in ticket && ticket.clarify && !policy && !blocked && !found.length && !sourceConflict
      ? await prepareQuestion(db,ticket) : null;
    const state=sourceConflict && !policy && !onlyContradictions ? 'stale' : 'ready';
    const result = await db.prepare(`UPDATE ticket_assist_runs AS s SET state=?,decision=?,draft=?,reason=?,
      article_id=?,article_version=?,group_id=?,evidence=?,article_policy_stamp=?,source_blocked=?,policy_ref=?,policy_question=?,search_status=?,finished_at=?
      WHERE s.id=? AND s.state='pending' AND EXISTS (SELECT 1 FROM tickets t
        WHERE t.id=s.ticket_id AND t.version=s.ticket_version AND ` + latest + ` AND ` + eligible + `)`)
      .bind(state, advice.action, advice.draft, advice.reason, cited?.id ?? null, cited?.version ?? null,
        advice.groupId, refs(evidence), policyStamp, Number(sourceConflict), policy ? JSON.stringify(policy) : null, question ? JSON.stringify(question) : null, provider !== 'local' ? null : blocked ? 'blocked' : found.length || policy ? 'found' : 'empty', new Date().toISOString(), runId).run();
    if (!result.meta.changes) await complete('stale');
    else return { decision:advice.action, articles, policy, publication, sourceConflict, policyBound:!!policy || !!question };
  } catch (error) {
    await complete('failed');
    if (error instanceof AssistPausedError || error instanceof ExternalNotApprovedError) throw error;
  }
}

function refs(articles: AssistArticle[]) {
  return JSON.stringify(articles.map(({ id, version }) => ({ id, version })));
}

export async function assistAfterCreate(db: Db, id: string, env: Env) {
  let direct=false;
  try {
    const ticket = await db.prepare(`SELECT t.id,t.requester_id,t.group_id,t.title,t.description,t.kind,
      t.priority,t.version,t.category,s.id AS run,s.policy_question IS NOT NULL AS clarify,m.mode='shadow' AS shadow,
      EXISTS(SELECT 1 FROM policy_auto_jobs pj WHERE pj.run_id=s.id AND pj.state='pending') AS direct,
      p.routes,p.provider,jr.dialogue,jr.provider AS reply_provider,pr.articles AS approvals FROM tickets t
      JOIN ticket_assist_runs s ON s.ticket_id=t.id
      JOIN operations o ON o.event_id=s.id AND o.action='ticket.create'
      JOIN assist_modes m ON m.version=s.mode_version
      LEFT JOIN assist_routing_jobs j ON j.run_id=s.id
      LEFT JOIN assist_routing_policies p ON p.version=j.policy_version
      LEFT JOIN assist_reply_jobs jr ON jr.run_id=s.id AND jr.state IN ('pending','running')
      LEFT JOIN assist_reply_policies pr ON pr.version=jr.policy_version
      WHERE t.id=? AND s.provider='local' AND s.state='pending' AND s.ticket_version=t.version
      AND ` + latest + ` AND ` + eligible).bind(id).first<IntakeJob & {direct:number}>();
    if (ticket) {
      direct=!!ticket.direct;
      const local = await runAssist(db, ticket, ticket.run, 'local',env.POLICY_EMBEDDINGS);
      if(ticket.direct && local?.decision==='answer' && !local.sourceConflict && !local.articles.length) {
        await tryPolicyReply(db,ticket,local.policy);
      }
      const next = ticket.reply_provider ? await replyAfterCreate(db, ticket, local) : 'route';
      if (ticket.provider && next === 'route') await routeIntake(db, ticket, local);
      else if (ticket.provider && next !== 'ask') await db.prepare(`UPDATE assist_routing_jobs SET state='kept',outcome='reply_decision',
        finished_at=? WHERE run_id=? AND state IN ('pending','running')`).bind(new Date().toISOString(), ticket.run).run();
    } else {
      direct=true; // A staff action may have preempted the pending intake.
      const now = new Date().toISOString();
      await db.batch(['assist_routing_jobs','assist_reply_jobs'].map(table => db.prepare(
        `UPDATE ${table} SET state='kept',outcome='changed',finished_at=? WHERE ticket_id=? AND state IN ('pending','running')`)
        .bind(now, id)));
    }
  } catch {
    // A process interruption leaves an expired job retryable by a human.
    console.warn('ASSIST_INTAKE_INTERRUPTED');
  } finally {
    if(direct) await db.prepare(`UPDATE policy_auto_jobs SET state='kept',finished_at=? WHERE ticket_id=? AND state='pending'`)
      .bind(new Date().toISOString(),id).run();
  }
}

async function read(ctx: Context, id: string, env: Env) {
  const ticket = await statement(ctx, `SELECT t.id,t.requester_id,t.group_id,t.title,t.description,t.kind,${application(ctx)} AS application,
    t.priority,t.version,t.category,t.assignee_id,${structured(ctx)} AS structured,(` + eligible + ` AND NOT EXISTS (SELECT 1 FROM assist_shadow_cases WHERE ticket_id=t.id) AND NOT EXISTS (SELECT 1 FROM assist_dialogs WHERE ticket_id=t.id)) AS eligible FROM tickets t
    JOIN users u ON ` + activeActor + ` WHERE t.id=? AND ` + staffTicket, ctx.actor.id, id).first<Ticket>();
  if (!ticket) return missing();
  if (!ticket.eligible) return null;
  const run = await statement(ctx, `SELECT s.*, (${currentModel} AND ` + usable + `) AS usable,
    g.name AS team, v.title AS article, t.assignee_id=u.id AS mine,
    (SELECT j.state FROM assist_routing_jobs j WHERE j.run_id=s.id) AS routing,
    coalesce((SELECT j.state FROM assist_reply_jobs j WHERE j.run_id=s.id),
      (SELECT j.state FROM policy_auto_jobs j WHERE j.run_id=s.id AND j.state='pending')) AS posting,
    (SELECT j.outcome FROM assist_reply_jobs j WHERE j.run_id=s.id) AS replyOutcome,
    (SELECT r.feedback FROM ticket_assist_reviews r WHERE r.run_id=s.id ORDER BY r.rowid DESC LIMIT 1) AS feedback
    FROM ticket_assist_runs s JOIN tickets t ON t.id=s.ticket_id JOIN users u ON ` + activeActor + `
    LEFT JOIN support_groups g ON g.id=s.group_id
    LEFT JOIN article_versions v ON v.article_id=s.article_id AND v.version=s.article_version
    WHERE t.id=? AND ${latest} AND ${canUse(ctx)} AND ` + staffTicket + ` AND ` + eligible,
    ctx.actor.id, id).first<Run & {mine:number; routing:string|null; posting:string|null; replyOutcome:string|null; usable:number; team:string; article:string; feedback:string|null}>();
  if (!run) return null;
  const status = !run.usable ? 'stale'
    : run.state === 'pending' && Date.parse(run.created_at) < Date.now()-60000 ? 'failed' : run.state;
  const consent: string[] = JSON.parse(run.consent);
  const evidence:PolicyMatch=run.policy_ref ? JSON.parse(run.policy_ref) : null;
  let policy:PolicyCitation|null=null;
  if(evidence && 'id' in evidence) {
    // Version identifiers used for server-side freshness checks are private.
    const {catalogue,...citation}=evidence;
    policy=citation;
  }
  const bundle=evidence && 'sources' in evidence ? evidence : null;
  const externalBlocked=evidence && (!policy?.external || !run.policy_consent || status!=='ready' || run.decision!=='answer');
  const baseProviders = caution(ticket) || externalBlocked || run.source_blocked || (!run.usable && run.evidence!=='[]') ? [] : assistProviders(env).filter(p => consent.includes(p));
  const approvalPurpose: ExternalPurpose = policy ? 'policy' : 'draft';
  const approved = baseProviders.length ? (await approvedProviders(ctx.db, env, approvalPurpose)).filter(p => baseProviders.includes(p)) : [];
  const externalPaused = baseProviders.length > 0 && await isAssistPaused(ctx.db);
  const availableProviders = externalPaused ? [] : approved;
  const externalUnapproved = baseProviders.length > 0 && approved.length === 0;
  const suggestion = status === 'ready' ? {
    ...(policy ? {policy} : {}), ...(bundle ? {policies:bundle.sources} : {}), id: run.id, action: run.decision, draft: run.draft, reason: run.reason,
    article: run.article_id ? { id: run.article_id, version: run.article_version, title: run.article } : null,
    group: run.group_id ? { id: run.group_id, name: run.team } : null,
    ...(run.mine && ticket.version===run.ticket_version && ticket.priority>=3 && !caution(ticket)
      && run.provider==='local' && !evidence && !run.source_blocked && (run.article_id || run.decision==='clarify')
      ? { preparationVersion:run.ticket_version,
        ...(ticket.category==='software' ? {targetCount:softwareTargets(ticket.title+'\n'+ticket.description,applicationNames).size} : {}) } : {}),
    feedback: run.feedback, createdAt: run.created_at,
  } : null;
  const routingNote = [run.routing,run.posting].some(state => state === 'running' || state === 'pending')
    ? (Date.parse(run.created_at) < Date.now()-60000 ? 'failed' : 'pending') : run.routing;
  return { ticket, run, baseProviders, response: { status, routingNote, ...(externalPaused?{externalPaused:true}:{}), ...(externalUnapproved?{externalUnapproved:true}:{}), ...(run.source_blocked || run.replyOutcome==='policy_impact'?{replyPaused:true}:{}), provider: run.provider, model: run.model, effort: run.effort, availableProviders, suggestion } };
}

const ineligible = { status: 'ineligible', provider: 'local', model: models.local, availableProviders: [], suggestion: null };

export async function assistRoute(ctx: Context, id: string, env: Env, path: string[]) {
  if (ctx.actor.role === 'requester') return forbidden();
  const feedback = path.length === 4 && path[3] === 'feedback';
  if (ctx.request.method === 'POST' && path.length === 4 && path[3] === 'accept') return acceptHandoff(ctx, id);
  const current = async () => {
    const existing = await handoff(ctx,id) ?? await answered(ctx,id) ?? (await read(ctx,id,env))?.response;
    if (existing) return json(existing);
    const available = ctx.company?.intake && await statement(ctx,initialPortal,ctx.actor.id,id).first();
    return json(available ? {...ineligible,status:'available',model:staffModel} : ineligible);
  };
  if (ctx.request.method === 'GET' && path.length === 3) return current();
  if (ctx.request.method !== 'POST' || (!feedback && path.length !== 3)) return missing();
  if (feedback) {
    const body = await jsonInput(ctx.request, ['suggestionId','feedback']);
    const runId = field(body.suggestionId, '提案', 80);
    const rating = choice(body.feedback, ['helpful','incorrect','wrong_group'] as const);
    const input = [id, runId, rating];
    const action = 'assist.feedback';
    if (await replayed(ctx, action, input)) return current();
    await commit(ctx, {
      action, input, target: id, gate: assistApproval(ctx), gateArgs: [ctx.actor.id, id, runId],
      detail: "json_object('suggestionId',?,'feedback',?)", detailArgs: [runId, rating],
      write: event => [reviewStatement(ctx, event, runId, rating)],
    });
    return current();
  }
  const body = await jsonInput(ctx.request, ['provider','policyRunId']);
  const provider = choice(body.provider, ['local', ...providers] as const);
  const action = 'assist.request';
  const policyRunId=body.policyRunId===undefined ? null : field(body.policyRunId,'引用元の提案',80);
  const input = [id, provider,...(policyRunId ? [policyRunId] : [])];
  if (await replayed(ctx, action, input)) return current();
  const data = await read(ctx, id, env);
  if (!data && ctx.company?.intake && provider==='local' && policyRunId===null) {
    const result=await commit(ctx,{
      action,target:id,input,gate:initialPortal,gateArgs:[ctx.actor.id,id],
      detail:"json_object('provider','local','model',?,'effort',NULL)",detailArgs:[staffModel],
      write:(event,now)=>[assignedIntake(ctx,event,id,now)],
    });
    if (!result.replay) await assistAfterAssignment(ctx,result.operationId);
    return current();
  }
  if (!data || data.response.status === 'pending' || data.response.routingNote === 'transferred' || data.response.routingNote === 'pending') return conflict();
  const { run, ticket, response, baseProviders } = data;
  const external = provider !== 'local';
  const model = ticket.assignee_id && !external ? staffModel : models[provider];
  const policy=external ? response.suggestion?.policy : undefined;
  const approvalPurpose: ExternalPurpose = policy ? 'policy' : 'draft';
  if (external && !baseProviders.includes(provider)) return forbidden();
  if (external && response.externalPaused) throw new AssistPausedError();
  if (external && !await isExternalApproved(ctx.db, provider, approvalPurpose)) throw new ExternalNotApprovedError();
  if (policyRunId!==(policy ? run.id : null)) return conflict();
  if (!external && response.status === 'ready') return invalid('現在の提案を確認してください。');
  const effort = external ? efforts[provider] : null;
  if (external && await ctx.db.prepare('SELECT 1 WHERE NOT (' + withinBudget + ')').first()) {
    throw new HttpError(429, 'ASSIST_LIMIT', '外部AIの試験は24時間で20件までです。');
  }
  // Atomically reserve one call per operation and cap the entire local
  // installation at 20 external attempts per rolling day, failures included.
  const result = await commit(ctx, {
    action, target: id, input,
    gate: `SELECT 1 FROM tickets t JOIN ticket_assist_runs s ON s.ticket_id=t.id JOIN users u ON `
      + activeActor + ` WHERE t.id=? AND t.version=? AND s.id=? AND ` + latest + ` AND ` + staffTicket +
      ` AND ${canUse(ctx)} AND ` + eligible + (policy ? ` AND s.state='ready' AND s.policy_consent=1 AND ${usable}` : '') + (external ? ` AND EXISTS(SELECT 1 FROM json_each(s.consent) WHERE value=?)
        AND NOT ${assistPaused} AND ${externalApproved(provider, approvalPurpose)} AND ` + withinBudget : ''),
    gateArgs: [ctx.actor.id, id, ticket.version, run.id, ...(external ? [provider] : [])],
    detail: "json_object('provider',?,'model',?,'effort',?)", detailArgs: [provider, model, effort],
    write: (event, now) => [statement(ctx, `INSERT INTO ticket_assist_runs(id,ticket_id,ticket_version,provider,model,effort,consent,policy_consent,policy_ref,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ` + committed, event, id, ticket.version, provider, model, effort,
      run.consent, run.policy_consent, policy ? run.policy_ref : null, now, event)],
  }).catch(external ? blockedConflict(ctx.db, provider, approvalPurpose) : undefined);
  if (!result.replay) {
    const receipt = await statement(ctx, 'SELECT event_id FROM operations WHERE actor_id=? AND operation_id=?',
      ctx.actor.id, result.operationId).first<{event_id:string}>();
    if (!receipt) return conflict();
    await runAssist(ctx.db, ticket, receipt.event_id, provider, env.POLICY_EMBEDDINGS, { ctx, key: external ? keyFor(env, provider) : undefined,
      policy:policy ? JSON.parse(run.policy_ref!) : undefined,articleId:run.article_id,articleVersion:run.article_version });
  }
  return current();
}
