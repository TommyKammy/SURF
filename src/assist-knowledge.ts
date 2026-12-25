import { checkReplies, currentArticle, sameSnapshot } from './policy-reply.js';
import { assistPaused, AssistPausedError, blockedConflict, isAssistPaused, metered } from './assist-usage.js';
import { approvedProviders, externalApproved, ExternalNotApprovedError } from './assist-external.js';
import { assistProviders, keyFor, models, protectedReason, providers, withinBudget, type Ticket } from './assist-common.js';
import { efforts, knowledgeDraft, type KnowledgeInput } from './assist-provider.js';
import { restrictedText } from './assist-reply-policy.js';
import { choice, conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, type Context } from './store.js';

export type KnowledgeSource = Ticket & {
  reply_id: string; resolution: string; author: string; requester: string; knowledge_consent: string;
  reason: 'reopened' | 'unresolved' | 'escalated' | 'assisted';
  article_id: string | null; article_version: number; article_title: string; article_body: string; article_category: string;
  draft_id: string | null; busy: number; completed: number;
};

// A timed-out reservation may be replaced, but its late result can never win.
const fresh = `strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 seconds')`;
const reopened = `(SELECT max(e.occurred_at) FROM ticket_sla_events e
  WHERE e.ticket_id=t.id AND e.kind='reopened')`;

// Use the last public staff reply in the final resolution cycle. A requester
// closing a ticket without a human answer is not evidence of a new procedure.
// Reuse this query for preview, reservation and the final conditional insert.
export const knowledgeSource = (tickets:'t.id=?'|'t.id IN (SELECT id FROM recent)') => `SELECT t.id,t.version,t.title,t.description,t.priority,t.category,
    requester.name AS requester,author.name AS author,r.id AS reply_id,r.body AS resolution,s.knowledge_consent,
    CASE WHEN ${reopened} IS NOT NULL THEN 'reopened'
      WHEN o.outcome='unresolved' THEN 'unresolved' WHEN h.id IS NOT NULL THEN 'escalated' ELSE 'assisted' END AS reason,
    v.article_id,v.version AS article_version,v.title AS article_title,v.body AS article_body,v.category AS article_category,
    d.id AS draft_id,(k.event_id IS NOT NULL AND d.id IS NULL) AS busy,
    (k.state='ready' AND d.id IS NULL) AS completed
  FROM tickets t JOIN users u ON ${activeActor}
  JOIN users requester ON requester.id=t.requester_id AND requester.active=1
  JOIN ticket_assist_runs s ON s.rowid=(SELECT min(i.rowid) FROM ticket_assist_runs i WHERE i.ticket_id=t.id)
  JOIN operations intake ON intake.event_id=s.id AND intake.action='ticket.create' AND intake.actor_id=t.requester_id
  LEFT JOIN assist_reply_jobs j ON j.ticket_id=t.id AND j.state='answered'
  LEFT JOIN assist_reply_outcomes o ON o.ticket_id=t.id
  LEFT JOIN assist_escalations h ON h.ticket_id=t.id
  JOIN replies r ON r.id=(SELECT p.id FROM replies p JOIN users by_user ON by_user.id=p.author_id
    WHERE p.ticket_id=t.id AND p.visibility='public' AND p.author_id NOT IN (t.requester_id,'surf-assist')
      AND by_user.role IN ('agent','admin') AND p.created_at<=t.resolved_at
    ORDER BY p.created_at DESC,p.id DESC LIMIT 1)
  JOIN users author ON author.id=r.author_id AND author.active=1
  LEFT JOIN articles a ON a.id=j.article_id AND a.current_version=j.article_version AND a.published_version=j.article_version
  LEFT JOIN article_versions v ON v.article_id=a.id AND v.version=a.current_version AND v.visibility='company'
    AND ${currentArticle('a.id','v.version')}
    AND NOT EXISTS (SELECT 1 FROM article_drafts other WHERE other.author_id=u.id AND other.article_id=a.id
      AND other.base_version=a.current_version AND other.status<>'approved')
  LEFT JOIN assist_knowledge_runs k ON k.ticket_id=t.id AND k.reply_id=r.id
    AND (k.state='ready' OR (k.state='running' AND k.started_at>${fresh}))
  LEFT JOIN article_drafts d ON d.id=k.draft_id AND d.author_id=u.id
  WHERE NOT EXISTS (SELECT 1 FROM policy_corrections pc WHERE pc.correction_id=r.id)
    AND NOT EXISTS (SELECT 1 FROM ticket_assist_reviews ar JOIN ticket_assist_runs origin ON origin.id=ar.run_id
      WHERE ar.event_id=r.id AND origin.policy_ref IS NOT NULL)
    AND ${tickets} AND ${staffTicket} AND t.status IN ('resolved','closed') AND t.resolved_at IS NOT NULL
    AND t.category<>'account' AND t.priority>2 AND t.parent_ticket_id IS NULL AND t.merged_into_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM outage_tickets ot WHERE ot.ticket_id=t.id)
    AND NOT EXISTS (SELECT 1 FROM ticket_merges m WHERE m.target_ticket_id=t.id)
    AND (o.outcome IS NOT 'resolved' OR ${reopened}>=o.responded_at)
    AND r.created_at>=max(coalesce(${reopened},''),coalesce(o.responded_at,''),coalesce(h.created_at,''),
      coalesce(j.finished_at,''))`;

const source = knowledgeSource('t.id=?');

function restricted(row: KnowledgeSource, value: string) {
  const text = value.normalize('NFKC');
  const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '');
  return restrictedText(text) || /https?:|www\.|\]\(|\[redacted\]|@|\b(?:INC|REQ)-\d+|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/i.test(text)
    || [row.requester, row.author].some(name => compact(text).includes(compact(name)));
}

async function candidate(ctx: Context, id: string, env: Env) {
  const row = await statement(ctx, source, ctx.actor.id, id).first<KnowledgeSource>();
  if (!row) {
    if (!await statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id=? AND ${staffTicket}`, ctx.actor.id, id).first()) return missing();
    return null;
  }
  const content = reusableContent(row);
  if (!content) return null;
  const {resolution} = content;
  const check = content.article ? await checkReplies(ctx.db,[content.article.id],false,true) : null;
  const article = content.article && check && !check.blocked.has(content.article.id)
    && check.articles[0]?.version===content.article.version ? content.article : null;
  const consent: string[] = JSON.parse(row.knowledge_consent);
  const baseProviders = assistProviders(env).filter(provider => consent.includes(provider));
  const permittedProviders = baseProviders.length
    ? (await approvedProviders(ctx.db, env, 'knowledge')).filter(provider => baseProviders.includes(provider))
    : [];
  const evidence = { version: row.version, replyId: row.reply_id, reason: row.reason, resolution, article,
    providers: baseProviders };
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([id, ctx.actor.id, evidence])));
  const preview = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
  // The preview identifies the content, so a stop or approval change must not change it.
  const externalPaused = baseProviders.length > 0 && await isAssistPaused(ctx.db);
  const externalUnapproved = baseProviders.length > 0 && permittedProviders.length === 0;
  return { row, stamp:check?.stamp, baseProviders, permittedProviders,
    view: { ...evidence, providers: externalPaused ? [] : permittedProviders,
      ...(externalPaused ? { externalPaused } : {}), ...(externalUnapproved ? { externalUnapproved: true } : {}),
      preview, draftId: row.draft_id, busy: !!row.busy, completed: !!row.completed } };
}

export function reusableContent(row: KnowledgeSource) {
  const resolution = row.resolution.trim();
  if (protectedReason(row) || resolution.length < 12 || resolution.length > 6000 || restricted(row, resolution)) return null;
  const article = row.article_id && row.article_body.length <= 6000 &&
    !restricted(row, row.article_title + '\n' + row.article_body) && !row.article_body.includes(resolution)
    ? { id: row.article_id, version: row.article_version, title: row.article_title, body: row.article_body } : null;
  return {resolution,article};
}

// Local mode is extractive. Keep the original steps verbatim and isolate
// the follow-up. A new article gets no text from the original request.
function extract({ article, resolution }: KnowledgeInput) {
  if (article) {
    // Keep short procedures eligible for separate auto-reply approval.
    // Markdown headings or extra blank lines would alter the public excerpt.
    return { title: article.title, body: article.body.trimEnd() + '\n' + resolution };
  }
  const first = resolution.split(/場合は|[。！？\n]|[.!?]\s/)[0].trim();
  const title = (first || resolution).split('\n')[0];
  return { title: title.length > 72 ? [...title].slice(0, 68).join('') + '…' : title, body: resolution };
}

async function previous(ctx: Context, id: string, draftId: string) {
  const ready = await statement(ctx, `SELECT 1 FROM assist_knowledge_runs k JOIN tickets t ON t.id=k.ticket_id
    JOIN users u ON ${activeActor} JOIN article_drafts d ON d.id=k.draft_id AND d.author_id=u.id
    WHERE t.id=? AND d.id=? AND ${staffTicket}`, ctx.actor.id, id, draftId).first();
  return ready ? json({ draftId }) : conflict();
}

export async function knowledgeAssist(ctx: Context, id: string, env: Env) {
  if (ctx.actor.role === 'requester') return forbidden();
  if (ctx.request.method === 'GET') return json({ candidate: (await candidate(ctx, id, env))?.view ?? null });
  if (ctx.request.method !== 'POST') return missing();

  const body = await jsonInput(ctx.request, ['version','replyId','preview','mode','provider','externalConsent']);
  const version = integer(body.version, 1, 2_147_483_647);
  const replyId = field(body.replyId, '返信', 80);
  const preview = field(body.preview, 'プレビュー', 64);
  const mode = choice(body.mode, ['new','improve'] as const);
  const provider = choice(body.provider, ['local', ...providers] as const);
  const external = provider !== 'local';
  if (external && body.externalConsent !== true) return forbidden();
  if (!external && body.externalConsent !== undefined && body.externalConsent !== false) return invalid('送信の設定を確認してください。');
  const action = 'article.draft.assist';
  const input = [id, version, replyId, preview, mode, provider, external];
  const prior = await replayed(ctx, action, input);
  if (prior) return previous(ctx, id, prior.targetId);
  const data = await candidate(ctx, id, env);
  if (!data || data.view.busy || data.view.draftId || data.view.preview !== preview
    || data.view.replyId !== replyId || data.view.version !== version) return conflict();
  const { row, view } = data;
  const article = mode === 'improve' ? view.article : null;
  if (mode === 'improve' && !article) return conflict();
  if (external) {
    if (!data.baseProviders.includes(provider)) return forbidden();
    if (view.externalPaused) throw new AssistPausedError();
    if (!data.permittedProviders.includes(provider)) throw new ExternalNotApprovedError();
    if (await ctx.db.prepare('SELECT 1 WHERE NOT (' + withinBudget + ')').first()) {
      throw new HttpError(429, 'ASSIST_LIMIT', '外部AIの試験は24時間で20件までです。');
    }
  }

  // Match the exact preview in the same transaction as each write. The
  // requester's consent for answer suggestions is intentionally irrelevant.
  const eligible = `SELECT 1 FROM (${source}) q JOIN local_sessions session ON session.token=?
    JOIN users viewer ON viewer.id=session.user_id AND viewer.id=? AND viewer.authz_version=?
    WHERE session.expires_at>unixepoch() AND q.version=? AND q.reply_id=? AND q.resolution=? AND q.reason=?
      AND NOT EXISTS (SELECT 1 FROM governance_auditor_grants g
        LEFT JOIN governance_auditor_revocations rv ON rv.grant_id=g.id WHERE g.user_id=viewer.id
        AND rv.grant_id IS NULL AND g.granted_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      ${article ? 'AND q.article_id=? AND q.article_version=? AND q.article_title=? AND q.article_body=? AND '+sameSnapshot : ''}
      ${external ? 'AND EXISTS (SELECT 1 FROM json_each(q.knowledge_consent) WHERE value=?)' : ''}`;
  const args = [ctx.actor.id, id, ctx.session, ctx.actor.id, ctx.actor.authz_version, version, replyId, row.resolution, row.reason,
    ...(article ? [article.id, article.version, article.title, article.body, data.stamp!] : []), ...(external ? [provider] : [])];
  const draftId = crypto.randomUUID();
  const model = external ? models[provider] : 'local-knowledge-extractive-v1';
  const effort = external ? efforts[provider] : null;
  const reservation = await commit(ctx, {
    action, target: draftId, input,
    gate: eligible + ' AND q.busy=0 AND q.draft_id IS NULL' + (external ? ' AND NOT ' + assistPaused
      + ' AND ' + externalApproved(provider, 'knowledge') + ' AND ' + withinBudget : ''),
    gateArgs: args,
    detail: `json_object('provider',?,'model',?,'effort',?,'mode',?,'reason',?,'baseVersion',?)`,
    detailArgs: [provider, model, effort, mode, row.reason, article?.version ?? 0],
    write: (event, now) => [
      statement(ctx, `UPDATE assist_knowledge_runs SET state='stale',finished_at=? WHERE ticket_id=? AND reply_id=?
        AND state='running' AND started_at<=${fresh} AND ${committed}`, now, id, replyId, event),
      statement(ctx, `INSERT INTO assist_knowledge_runs(event_id,ticket_id,ticket_version,reply_id,reason,mode,
          article_id,article_version,provider,model,effort,started_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      event, id, version, replyId, row.reason, mode, article?.id ?? null, article?.version ?? null,
      provider, model, effort, now, event),
    ],
  }).catch(external ? blockedConflict(ctx.db, provider, 'knowledge') : undefined);
  if (reservation.replay) return previous(ctx, id, reservation.targetId);

  const running = `event_id=(SELECT event_id FROM operations WHERE actor_id=? AND operation_id=?) AND state='running'`;
  const operation = [ctx.actor.id, reservation.operationId];
  const current = `EXISTS (SELECT 1 FROM assist_knowledge_runs WHERE ${running} AND started_at>${fresh})
    AND EXISTS (${eligible})`;
  const stop = (state: 'failed' | 'stale') => statement(ctx, `UPDATE assist_knowledge_runs
    SET state=?,finished_at=? WHERE ${running}`, state, new Date().toISOString(), ...operation).run();
  const evidence = { mode, resolution: view.resolution, article: article && { title: article.title, body: article.body } };
  if (external && !await statement(ctx, 'SELECT 1 WHERE ' + current, ...operation, ...args).first()) {
    await stop('stale');
    return conflict();
  }
  let proposal;
  try {
    proposal = external ? await metered(ctx.db,draftId,'knowledge','knowledge',provider,model,
      usage=>knowledgeDraft(provider, keyFor(env, provider)!, model, evidence, fetch, usage)) : extract(evidence);
    if (restricted(row, proposal.title + '\n' + proposal.body) || proposal.body.length > 10000
      || proposal.body === article?.body) throw Error();
  } catch (error) {
    await stop('failed');
    if (error instanceof AssistPausedError || error instanceof ExternalNotApprovedError) throw error;
    throw new HttpError(502, 'ASSIST_PROVIDER_FAILED', '記事案を作成できませんでした。下書きは保存されていません。');
  }
  const now = new Date().toISOString();
  const categories: Record<string, string> = { device: '端末', network: 'ネットワーク', software: 'ソフトウェア' };
  const category = article ? row.article_category : 'IT/' + (categories[row.category] ?? 'その他');
  // Ticket provenance stays in the restricted run. Ordinary drafts would
  // expose source_ticket_id and the original title to any assigned reviewer.
  const [created] = await ctx.db.batch([
    statement(ctx, `INSERT INTO article_drafts
      (id,article_id,author_id,base_version,version,status,title,category,body,visibility,created_at,updated_at)
      SELECT ?,?,?,?,1,'draft',?,?,?,?,?,? WHERE ${current}`,
    draftId, article?.id ?? null, ctx.actor.id, article?.version ?? 0, proposal.title, category, proposal.body,
    article ? 'company' : 'staff', now, now, ...operation, ...args),
    statement(ctx, `UPDATE assist_knowledge_runs
      SET draft_id=(SELECT id FROM article_drafts WHERE id=?),finished_at=?,
        state=CASE WHEN EXISTS (SELECT 1 FROM article_drafts WHERE id=?) THEN 'ready' ELSE 'stale' END
      WHERE ${running}`, draftId, now, draftId, ...operation),
  ]);
  return created.meta.changes ? json({ draftId }, 201) : conflict();
}
