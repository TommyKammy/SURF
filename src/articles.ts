import { linkInput, saveLinks, saveLinkGate, showLinks } from './article-policy-links.js';
import { rankedArticles } from './assist-search.js';
import { choice, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import { decodePageCursor, encodePageCursor } from './page-cursor.js';
import { activeActor, commit, committed, replayed, rows, statement, visibleArticle, type Context, type Value } from './store.js';

const articlePageSize = 60;
const suggestionPageSize = 3;

interface ArticleBoundary { at: string; id: string }
interface ArticleListRow {
  id: string;
  created_at: string;
  [column: string]: unknown;
}
interface ArticleFilters {
  mode: 'published' | 'edit';
  terms: string[];
  category: string;
}
interface ArticleCursor extends ArticleBoundary {
  v: 1;
  list: 'articles';
  user: string;
  authz: number;
  filters: ArticleFilters;
}

function cursorInvalid() {
  return invalid('記事の続きを取得できません。');
}

function articleFilters(value: unknown): ArticleFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if ((row.mode !== 'published' && row.mode !== 'edit') || !Array.isArray(row.terms) ||
    row.terms.length > 6 || row.terms.some((term) => typeof term !== 'string' ||
      term.length === 0 || term.length > 120 || term.includes('\0')) ||
    typeof row.category !== 'string' || row.category.length > 80 || row.category.includes('\0')) {
    return null;
  }
  return row as unknown as ArticleFilters;
}

function articleBoundary(row: Record<string, unknown>) {
  return typeof row.at === 'string' && row.at.length > 0 && row.at.length <= 64 &&
    typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 128;
}

function requestedTerms(url: URL) {
  return field(url.searchParams.get('q') ?? '', '検索語', 120, 0)
    .split(/\s+/).filter(Boolean).slice(0, 6);
}

function requestedCategory(url: URL) {
  return field(url.searchParams.get('category') ?? '', 'カテゴリ', 80, 0);
}

function encodeArticleCursor(ctx: Context, mode: ArticleFilters['mode'], terms: string[],
  category: string, row: ArticleListRow) {
  return encodePageCursor(ctx, 'articles', { mode, terms, category }, {
    at: row.created_at,
    id: row.id,
  });
}

async function selectArticles(
  ctx: Context,
  { terms, category, admin, suggest, limit, before }: {
    terms: string[]; category: string; admin: boolean; suggest: boolean; limit: number;
    before?: ArticleBoundary;
  },
) {
  const termChecks = terms.map(() => `(instr(lower(v.title),lower(?)) > 0 OR instr(lower(v.body),lower(?)) > 0
    OR instr(lower(v.category),lower(?)) > 0)`);
  const where = [
    admin ? "u.role = 'admin'" : visibleArticle,
    `(? = '' OR v.category = ? OR instr(v.category, ? || '/') = 1)`,
  ];
  const args: Value[] = [ctx.actor.id, category, category, category];
  if (termChecks.length) {
    where.push('(' + termChecks.join(suggest ? ' OR ' : ' AND ') + ')');
    for (const term of terms) args.push(term, term, term);
  }
  if (before) {
    // The list is newest first, with the article id as the tie breaker. The
    // strict (created_at, id) boundary keeps equal timestamps stable and never
    // repeats the last row of the previous page.
    where.push('(v.created_at < ? OR (v.created_at = ? AND a.id > ?))');
    args.push(before.at, before.at, before.id);
  }
  args.push(limit);
  const snippet = suggest ? ',substr(v.body,1,180) AS snippet' : '';
  return rows<ArticleListRow>(statement(ctx, `SELECT a.id, v.title, v.category, v.visibility, v.created_at,
    v.version, ${admin ? 'a.published_version' : 'v.version AS published_version'}${snippet}
    FROM articles a JOIN article_versions v ON v.article_id = a.id
    AND v.version = a.${admin ? 'current_version' : 'published_version'}
    JOIN users u ON ${activeActor} WHERE ${where.join(' AND ')}
    ORDER BY v.created_at DESC, a.id LIMIT ?`, ...args));
}

export { searchTerms as chatSearchTerms } from './assist-search.js';

export async function chatArticleSuggestions(ctx: Context, text: string, limit = 3) {
  const found = await rankedArticles(ctx.db, ctx.actor.id, text, 'chat');
  return found.slice(0, limit).map(({ id, title, category, version }) => ({ id, title, category, version }));
}

// Pick three recently updated topics. Count exactly what a category link
// would show, including visible subcategories, never drafts or hidden titles.
export function portalTopics(ctx: Context) {
  return rows<{ category: string; title: string; total: number }>(statement(ctx, `WITH visible AS (
      SELECT a.id, v.title, v.category, v.created_at
      FROM articles a JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
      JOIN users u ON ${activeActor} WHERE ${visibleArticle}
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY category ORDER BY created_at DESC, id) AS rank FROM visible
    ), topics AS (
      SELECT * FROM ranked WHERE rank=1 ORDER BY created_at DESC, id LIMIT 3
    )
    SELECT t.category,t.title,(SELECT count(*) FROM visible v WHERE v.category=t.category
      OR instr(v.category,t.category||'/')=1) AS total FROM topics t
    ORDER BY t.created_at DESC, t.id`, ctx.actor.id));
}

export async function recentArticles(ctx: Context, limit: number) {
  return selectArticles(ctx, { terms: [], category: '', admin: false, suggest: false, limit });
}

export async function articleList(ctx: Context, url: URL) {
  const rawCursor = url.searchParams.get('cursor');
  const modeValue = url.searchParams.get('mode');
  const filterProvided = url.searchParams.has('q') || url.searchParams.has('category');
  let cursor: ArticleCursor | null = null;
  if (rawCursor !== null) {
    cursor = await decodePageCursor<ArticleCursor>(ctx, rawCursor, {
      list: 'articles',
      validate: (row) => articleFilters(row.filters) !== null && articleBoundary(row),
      filters: (row) => {
        const stored = articleFilters(row.filters);
        if (!stored) return null;
        if (modeValue !== null && modeValue !== stored.mode) return null;
        return filterProvided
          ? { mode: stored.mode, terms: requestedTerms(url), category: requestedCategory(url) }
          : { mode: stored.mode, terms: stored.terms, category: stored.category };
      },
    });
    if (!cursor) return cursorInvalid();
  }

  const mode: 'published' | 'edit' | 'suggest' = cursor ? cursor.filters.mode
    : modeValue === 'edit' ? 'edit'
      : modeValue === 'suggest' ? 'suggest' : 'published';
  const admin = mode === 'edit';
  if (admin && ctx.actor.role !== 'admin') return forbidden();
  const suggest = mode === 'suggest';

  const terms = cursor && !filterProvided ? cursor.filters.terms : requestedTerms(url);
  const category = cursor && !filterProvided ? cursor.filters.category : requestedCategory(url);

  const limitValue = url.searchParams.get('limit');
  const limit = suggest && limitValue !== null && limitValue !== ''
    ? Math.min(integer(Number(limitValue), 1, 60), suggestionPageSize)
    : articlePageSize;
  const result = await selectArticles(ctx, {
    terms, category, admin, suggest, limit: limit + 1,
    before: cursor ? { at: cursor.at, id: cursor.id } : undefined,
  });
  const articles = result.slice(0, limit);
  const nextCursor = (mode === 'published' || mode === 'edit') && result.length > limit && articles.length
    ? await encodeArticleCursor(ctx, mode, terms, category, articles[articles.length - 1])
    : null;
  return json({ articles, truncated: result.length > limit, nextCursor });
}

async function published(ctx: Context, id: string) {
  return statement(ctx, `SELECT a.id, v.title, v.category, v.body, v.visibility, v.created_at, v.version,
    (SELECT helpful FROM feedback f WHERE f.article_id = a.id AND f.article_version = v.version
     AND f.user_id = u.id) AS helpful
    FROM articles a JOIN article_versions v ON v.article_id = a.id AND v.version = a.published_version
    JOIN users u ON ${activeActor} WHERE a.id = ? AND ${visibleArticle}`, ctx.actor.id, id)
    .first<{ version: number }>();
}

export async function articleRead(ctx: Context, id: string, url: URL) {
  if (url.searchParams.get('mode') !== 'edit') {
    const article = await published(ctx, id);
    if (!article) return missing();
    return json({ article:{...article,...await showLinks(ctx,{article:id,version:article.version})} });
  }
  if (ctx.actor.role !== 'admin') return forbidden();
  const value = url.searchParams.get('version');
  const revision = value === null ? null : integer(Number(value), 1, 2_147_483_647);
  const [record, history] = await ctx.db.batch([
    statement(ctx, `SELECT a.id, a.current_version, a.published_version, v.version, v.title, v.category,
      v.body, v.visibility, v.department, v.created_at FROM articles a
      JOIN article_versions v ON v.article_id = a.id AND v.version = coalesce(?, a.current_version)
      JOIN users u ON ${activeActor} WHERE a.id = ? AND u.role = 'admin'`, revision, ctx.actor.id, id),
    statement(ctx, `SELECT v.version,v.created_at,author.name AS author FROM article_versions v
      JOIN users u ON ${activeActor} JOIN users author ON author.id = v.author_id
      WHERE v.article_id = ? AND u.role = 'admin' ORDER BY v.version DESC LIMIT 100`, ctx.actor.id, id),
  ]);
  if (!record.results[0]) return missing();
  const article=record.results[0] as {version:number};
  return json({ article:{...article,...await showLinks(ctx,{article:id,version:article.version})}, revisions: history.results });
}

export async function articleSave(ctx: Context, id?: string) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const body = await jsonInput(ctx.request, id
    ? ['version','title','category','body','visibility','department','publication','policyLinks']
    : ['title','category','body','visibility','department','publication','policyLinks']);
  const title = field(body.title, 'タイトル', 140);
  const category = field(body.category, 'カテゴリ', 80);
  if (category.split('/').some((part) => !part || part !== part.trim())) {
    return invalid('カテゴリの階層は「IT/アカウント」のように入力してください。');
  }
  const content = field(body.body, '本文', 10000);
  const visibility = choice(body.visibility, ['company','department','staff'] as const);
  const department = visibility === 'department' ? field(body.department, '部署', 80) : null;
  const publication = choice(body.publication, ['draft','publish','unpublish'] as const);
  const version = id ? integer(body.version, 1, 2_147_483_647) : 0;
  const target = id ?? crypto.randomUUID();
  const next = version + 1;
  const choices=linkInput(body.policyLinks);
  const action=id ? 'article.update' : 'article.create';
  const input=[id ?? null, version, title, category, content, visibility, department, publication,...choices?[choices]:[]];
  const previous=await replayed(ctx,action,input);
  if(previous) return json(previous);
  const links=await saveLinks(ctx,choices,id?{id,version}:undefined);
  const check=publication==='publish'||choices ? links : '[]';
  const result = await commit(ctx, {
    action, target, input,
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'
      AND (? = 0 OR EXISTS (SELECT 1 FROM articles WHERE id = ? AND current_version = ?))${saveLinkGate}`,
    gateArgs: [ctx.actor.id, version, target, version,check,check],
    detail: "json_object('version',?,'publication',?,'visibility',?)",
    detailArgs: [next, publication, visibility],
    write: (event, now) => [
      id
        ? statement(ctx, `UPDATE articles SET current_version = ?, published_version =
          CASE ? WHEN 'publish' THEN ? WHEN 'unpublish' THEN NULL ELSE published_version END
          WHERE id = ? AND ${committed}`, next, publication, next, target, event)
        : statement(ctx, `INSERT INTO articles (id,current_version,published_version)
          SELECT ?,1,? WHERE ${committed}`, target, publication === 'publish' ? 1 : null, event),
      statement(ctx, `INSERT INTO article_versions
        (article_id,version,title,category,body,visibility,department,author_id,created_at,policy_links)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${committed}`, target, next, title, category, content,
      visibility, department, ctx.actor.id, now, links,event),
    ],
  });
  return json(result, id || result.replay ? 200 : 201);
}

export async function articleFeedback(ctx: Context, id: string) {
  if (!await published(ctx, id)) return missing();
  const body = await jsonInput(ctx.request, ['version','helpful']);
  const version = integer(body.version, 1, 2_147_483_647);
  if (typeof body.helpful !== 'boolean') return invalid('評価を選択してください。');
  const helpful = Number(body.helpful);
  const result = await commit(ctx, {
    action: 'article.feedback', target: id, input: [id, version, helpful],
    gate: `SELECT 1 FROM articles a JOIN article_versions v ON v.article_id = a.id
      AND v.version = a.published_version JOIN users u ON ${activeActor}
      WHERE a.id = ? AND v.version = ? AND ${visibleArticle}`,
    gateArgs: [ctx.actor.id, id, version],
    write: (event) => [statement(ctx, `INSERT INTO feedback (article_id,article_version,user_id,helpful)
      SELECT ?,?,?,? WHERE ${committed} ON CONFLICT(article_id,article_version,user_id)
      DO UPDATE SET helpful = excluded.helpful`, id, version, ctx.actor.id, helpful, event)],
  });
  return json(result);
}
