import { rankedArticles } from '../assist-search.js';
import { HttpError, field, json, jsonInput } from '../http.js';
import { activeActor, commit, committed, statement, type Context } from '../store.js';
import { localContract } from './contracts.js';
import { booleanInput, digest, nowIso, type Db } from './shared.js';

export async function retrieveAuthorizedArticles(db: Db, userId: string, query: string) {
  return { results: await rankedArticles(db, userId, query, 'manual') };
}

function excerpt(body: string) {
  const flat = body.replace(/\s+/g, ' ').trim();
  return flat.length > 280 ? flat.slice(0, 279) + '…' : flat;
}

async function preference(db: Db, userId: string) {
  return db.prepare(`SELECT enabled,updated_at FROM integration_ai_preferences WHERE user_id = ?`)
    .bind(userId).first<{ enabled: number; updated_at: string }>();
}

export async function aiPreferencesRead(ctx: Context) {
  const row = await preference(ctx.db, ctx.actor.id);
  const count = await ctx.db.prepare(`SELECT count(*) AS n FROM integration_ai_queries WHERE user_id = ?`)
    .bind(ctx.actor.id).first<{ n: number }>();
  return json({
    ...localContract,
    enabled: Number(row?.enabled ?? 0) === 1,
    updatedAt: row?.updated_at ?? null,
    queryCount: count?.n ?? 0,
    scope: 'published-visible-articles-only',
    model: 'local-extractive-v1',
    note: 'AI検索・回答は任意です。有効にした本人の既存KB閲覧権限で、取得前に文書を絞り込みます。',
  });
}

export async function aiPreferencesUpdate(ctx: Context) {
  const body = await jsonInput(ctx.request, ['enabled']);
  const enabled = booleanInput(body.enabled, 'AI検索の利用');
  const now = nowIso();
  const result = await commit(ctx, {
    action: 'integration.ai.preference.update',
    target: ctx.actor.id,
    input: [enabled],
    gate: `SELECT 1 FROM users u WHERE ${activeActor}`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('enabled',?)", detailArgs: [enabled ? 1 : 0],
    write: (event) => [
      statement(ctx, `INSERT INTO integration_ai_preferences(user_id,enabled,updated_at)
        SELECT ?,?,? WHERE ${committed}
        ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled,updated_at = excluded.updated_at`,
      ctx.actor.id, enabled ? 1 : 0, now, event),
    ],
  });
  const row = await preference(ctx.db, ctx.actor.id);
  return json({
    ...result,
    ...localContract,
    enabled: Number(row?.enabled ?? 0) === 1,
    updatedAt: row?.updated_at ?? now,
  });
}

export async function aiSearch(ctx: Context) {
  const current = await preference(ctx.db, ctx.actor.id);
  if (Number(current?.enabled ?? 0) !== 1) {
    throw new HttpError(403, 'AI_OPT_IN_REQUIRED', 'AI検索・回答を利用するには本人のオプトインが必要です。');
  }
  const body = await jsonInput(ctx.request, ['query']);
  const query = field(body.query, '検索語', 200, 2);
  const found = await retrieveAuthorizedArticles(ctx.db, ctx.actor.id, query);
  const citations = found.results.map((article) => ({
    articleId: article.id,
    version: article.version,
    title: article.title,
    visibility: article.visibility,
    department: article.department,
    published: true,
    excerpt: excerpt(article.body),
    link: `#article/${article.id}`,
  }));
  const answer = citations.length === 0 ? null
    : `閲覧できる公開版の記事から、確認できた内容だけを示します。\n\n`
      + citations.map((citation, index) => `${index + 1}. ${citation.title}（第${citation.version}版）\n${citation.excerpt}`).join('\n\n');
  const id = crypto.randomUUID();
  const now = nowIso();
  await ctx.db.prepare(`INSERT INTO integration_ai_queries
    (id,user_id,query,answer,citations,result_count,scope,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    id, ctx.actor.id, query, answer, JSON.stringify(citations), citations.length,
    'visibleArticle+published_version', now,
  ).run();
  return json({
    ...localContract,
    id,
    query,
    answer,
    citations,
    resultCount: citations.length,
    includedBeforeRetrieval: true,
    scope: 'existing-kb-visibility+published-version',
    model: 'local-extractive-v1',
    generatedBy: 'local-extractive-summary',
    note: citations.length === 0
      ? '現在の閲覧権限で公開版の一致記事がありません。回答は生成していません。'
      : '実AIサービスは未検証です。回答は認可済み公開版の抜粋だけを並べたローカル契約です。',
    createdAt: now,
    queryHash: await digest(`${ctx.actor.id}:${query}:${now}`),
  });
}

export async function aiUsageSummary(db: Db) {
  const [queries, optIn] = await Promise.all([
    db.prepare(`SELECT count(*) AS total FROM integration_ai_queries`).first<{ total: number }>(),
    db.prepare(`SELECT count(*) AS total FROM integration_ai_preferences WHERE enabled = 1`)
      .first<{ total: number }>(),
  ]);
  return { queries: queries?.total ?? 0, optInUsers: optIn?.total ?? 0 };
}
