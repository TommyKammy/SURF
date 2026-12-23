import { restrictedReply, replyDecision, type ReplyReason } from './assist-auto-reply.js';
import { caution, keywordIn, type Db, type Ticket } from './assist-common.js';
import { localAdvice } from './assist-local.js';
import { matchPolicy } from './assist-regulations.js';
import { parseReplyArticles } from './assist-reply-policy.js';
import { draftEvidence } from './assist-search.js';
import { assistAdmin } from './assist-shadow.js';
import { automationFor, predicate, type Rule } from './automation.js';
import { categories } from './domain.js';
import { choice, field, HttpError, integer, invalid, json, jsonInput } from './http.js';
import { checkReplies } from './policy-reply.js';
import type { Env } from './identity.js';
import type { Context } from './store.js';

const kinds = ['incident', 'request'] as const;

async function creationRuleMatches(db: Db, ticket: Ticket, rules: Rule[], now: string, department: string | null) {
  for (const rule of rules) {
    const where = predicate(rule, now);
    const query = `SELECT 1 FROM (
        SELECT ? AS id,? AS title,? AS description,? AS category,? AS kind,? AS priority,
          ? AS group_id,NULL AS assignee_id,'open' AS status,NULL AS merged_into_id,? AS updated_at
      ) t JOIN (SELECT ? AS department) requester
      WHERE ${where.sql} LIMIT 1`;
    const hit = await db.prepare(query).bind(
      ticket.id, ticket.title, ticket.description, ticket.category, ticket.kind, ticket.priority,
      ticket.group_id, now, department, ...where.args,
    ).first();
    if (hit) return true;
  }
  return false;
}

export async function autoReplyTrial(ctx: Context, env: Env) {
  await assistAdmin(ctx);
  if (ctx.company?.intake) {
    throw new HttpError(409, 'CONFLICT', '会社別構造化受付モードでは自動返信の試行はできません。');
  }
  if (ctx.request.method !== 'POST') throw new HttpError(404, 'NOT_FOUND', '対象を表示できません。');
  const body = await jsonInput(ctx.request, ['title','description','kind','category','priority','articles']);
  const title = field(body.title, '件名', 140);
  const description = field(body.description, '詳細', 8000);
  const kind = body.kind === undefined ? 'incident' : choice(body.kind, kinds);
  const category = choice(body.category, categories);
  const priority = integer(body.priority, 1, 4);
  const selections = parseReplyArticles(body.articles);

  // Validate selected articles against the same live publication and policy
  // stop checks as the saved settings, without persisting or mutating a stop.
  if (selections.length) {
    const check = await checkReplies(ctx.db, selections.map(item => item.id), false, true);
    for (const item of selections) {
      const article = check.articles.find(a => a.id === item.id && a.version === item.version);
      if (!article) return invalid('自動返信に利用できる全社公開記事の最新版を選択してください。');
      if (check.blocked.has(item.id)) {
        return invalid('規程の見直し対象です。修正・レビュー済みの公開版を確認してください。');
      }
      if (!keywordIn(article.title.normalize('NFKC').toLowerCase(), item.keyword)) {
        return invalid('記事のタイトルに含まれるキーワードを指定してください。');
      }
    }
  }

  const createdRules = await automationFor(ctx.db, 'ticket.created');
  const [replyPolicy, modeRow, route] = await Promise.all([
    ctx.db.prepare('SELECT provider FROM assist_reply_policies ORDER BY version DESC LIMIT 1')
      .first<{ provider: string }>(),
    ctx.db.prepare(`SELECT CASE WHEN scopes IS NOT NULL THEN 'limited' ELSE mode END AS mode
      FROM assist_modes ORDER BY version DESC LIMIT 1`).first<{ mode: string }>(),
    ctx.db.prepare(`SELECT coalesce((SELECT r.group_id FROM sla_category_routes r
      JOIN support_groups g ON g.id=r.group_id AND g.active=1
      WHERE r.category=? AND r.active=1),'helpdesk') AS group_id`).bind(category).first<{ group_id: string }>(),
  ]);
  const provider = replyPolicy?.provider ?? 'off';
  const externalCheck = provider === 'openai' || provider === 'opencode-go';
  const mode = modeRow?.mode ?? 'normal';
  const groupId = route?.group_id ?? 'helpdesk';
  const notes = ['consent_required', 'department_scope'];
  if (createdRules?.rules.length) notes.push('rules_exist');
  if (externalCheck) notes.push('external_check');
  if (provider === 'off') notes.push('provider_off');
  if (env.POLICY_EMBEDDINGS) notes.push('embeddings_skipped');

  const ticket: Ticket = {
    id: crypto.randomUUID(), version: 1, requester_id: ctx.actor.id, group_id: groupId,
    category, title, description, kind, priority, eligible: 1, assignee_id: null,
  };
  const response = (outcome: 'reply' | 'no_reply', reason: ReplyReason,
    extra: Record<string, unknown> = {}) => json({
      outcome, reason, ...extra, externalCheck, mode, notes,
    });

  // Reason precedence follows production intake, then runAssist/replyAfterCreate.
  if (priority !== 4) return response('no_reply', 'priority_not_p4');
  if (category === 'account') return response('no_reply', 'account_category');
  if (groupId !== 'helpdesk') return response('no_reply', 'category_route');

  if (createdRules?.rules.length) {
    const matches = await creationRuleMatches(ctx.db, ticket, createdRules.rules,
      new Date().toISOString(), ctx.actor.department ?? null);
    if (matches) return response('no_reply', 'creation_rule');
  }
  if (caution(ticket)) return response('no_reply', 'protected_human');
  if (!selections.length) return response('no_reply', 'article_not_found');

  const query = title + '\n' + description;
  // Embeddings are never passed to the trial path so it cannot send data to
  // an external encoder. The response notes the production difference.
  const [evidence, policy] = await Promise.all([
    draftEvidence(ctx.db, ctx.actor.id, query, false),
    matchPolicy(ctx.db, ticket),
  ]);
  if (evidence.sourceConflict) return response('no_reply', 'policy_stopped');
  if (policy) {
    if (mode === 'shadow') notes.push('policy_not_checked_in_shadow');
    return response('no_reply', 'policy_review');
  }
  if (restrictedReply(ticket)) return response('no_reply', 'restricted_reply');

  const advice = localAdvice(ticket, evidence.articles, null);
  const decision = replyDecision(ticket, JSON.stringify(selections), {
    decision: advice.action, articles: evidence.articles,
  });
  if (decision.outcome !== 'reply') {
    return response('no_reply', decision.reason,
      decision.related ? { related: decision.related } : {});
  }
  const live = await checkReplies(ctx.db, [decision.article.id], false, true);
  if (live.blocked.has(decision.article.id) || live.articles[0]?.version !== decision.article.version) {
    return response('no_reply', 'policy_stopped');
  }
  return response('reply', 'matched', {
    article: { id: decision.article.id, version: decision.article.version, title: decision.article.title },
    excerpt: decision.excerpt,
  });
}
