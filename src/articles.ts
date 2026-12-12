import { choice, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import { decodePageCursor, encodePageCursor } from './page-cursor.js';
import { activeActor, commit, committed, rows, statement, visibleArticle, type Context, type Value } from './store.js';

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

/**
 * Search terms in a free chat sentence. Japanese has no spaces, so besides
 * words split by spaces and punctuation it keeps runs of Latin letters and
 * digits, katakana and kanji: 「VPNに接続できません」 gives VPN and 接続.
 */
export function chatSearchTerms(text: string) {
  const terms = new Set<string>();
  const pattern = /[A-Za-z0-9][A-Za-z0-9.+#_-]*|[ァ-ヶー]{2,}|[一-龯々]{2,}/g;
  for (const match of text.normalize('NFKC').matchAll(pattern)) {
    const term = match[0].replace(/[.+#_-]+$/, '');
    if (term.length >= 2 && term.length <= 40) terms.add(term);
    if (terms.size >= 6) break;
  }
  return [...terms];
}

/**
 * Up to three published articles the person can read, for a chat message.
 * It uses the same query as the portal's "related knowledge" suggestions and
 * orders the matches by how many of the terms they contain, title first.
 */
export async function chatArticleSuggestions(ctx: Context, text: string, limit = 3) {
  const terms = chatSearchTerms(text);
  if (!terms.length) return [];
  const found = await selectArticles(ctx, { terms, category: '', admin: false, suggest: true, limit: 20 });
  const score = (row: ArticleListRow) => terms.reduce((total, term) => {
    const needle = term.toLowerCase();
    return total + (String(row.title).toLowerCase().includes(needle) ? 2 : 0)
      + (String(row.snippet ?? '').toLowerCase().includes(needle) ? 1 : 0);
  }, 0);
  return found.map((row) => ({ row, score: score(row) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ row }) => ({
      id: row.id, title: String(row.title), category: String(row.category), version: Number(row.version),
    }));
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
    return json({ article });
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
  return json({ article: record.results[0], revisions: history.results });
}

export async function articleSave(ctx: Context, id?: string) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const body = await jsonInput(ctx.request, id
    ? ['version','title','category','body','visibility','department','publication']
    : ['title','category','body','visibility','department','publication']);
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
  const result = await commit(ctx, {
    action: id ? 'article.update' : 'article.create',
    target, input: [id ?? null, version, title, category, content, visibility, department, publication],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'
      AND (? = 0 OR EXISTS (SELECT 1 FROM articles WHERE id = ? AND current_version = ?))`,
    gateArgs: [ctx.actor.id, version, target, version],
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
        (article_id,version,title,category,body,visibility,department,author_id,created_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${committed}`, target, next, title, category, content,
      visibility, department, ctx.actor.id, now, event),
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
