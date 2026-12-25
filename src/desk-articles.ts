import { linkInput,saveLinks,saveLinkGate,showLinks,draftLinkGate } from './article-policy-links.js';
import { draftImpact, impactGate } from './policy-impact.js';
import { categories } from './domain.js';
import { choice, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import { decodePageCursor, encodePageCursor } from './page-cursor.js';
import { activeActor, commit, committed, replayed, staffTicket, statement, visibleArticle, visibleTicket, type Context, type Value } from './store.js';
import { reasonRecorded } from './audit-notes.js';

const statuses = ['draft','in_review','changes_requested','approved'] as const;
const visible = ['company','department','staff'] as const;
const categoryNames: Record<string, string> = {
  account: 'アカウント', device: '端末', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他',
};

interface DraftRow {
  id: string;
  article_id: string | null;
  author_id: string;
  source_ticket_id: string | null;
  reviewer_id: string | null;
  base_version: number;
  version: number;
  status: typeof statuses[number];
  title: string;
  category: string;
  body: string;
  visibility: typeof visible[number];
  department: string | null;
  review_note: string | null;
  submitted_at: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  author?: string;
  reviewer?: string | null;
  current_version?: number | null;
  published_version?: number | null;
  source_number?: number | null;
  source_title?: string | null;
  kind?: 'personal' | 'article';
}

const draftColumns = `d.id,d.article_id,d.author_id,d.source_ticket_id,d.reviewer_id,d.base_version,d.version,
  d.status,d.title,d.category,d.body,d.visibility,d.department,d.review_note,d.submitted_at,d.reviewed_at,
  d.created_at,d.updated_at,author.name AS author,reviewer.name AS reviewer,
  a.current_version,a.published_version,t.number AS source_number,t.title AS source_title`;
const draftFrom = `FROM article_drafts d JOIN users author ON author.id = d.author_id
  LEFT JOIN users reviewer ON reviewer.id = d.reviewer_id
  LEFT JOIN articles a ON a.id = d.article_id
  LEFT JOIN tickets t ON t.id = d.source_ticket_id
  JOIN users u ON ${activeActor}`;

// List responses deliberately exclude body and review_note. Those fields are
// only needed when a row is opened, and sending them for every draft made the
// list response grow with the full article text.
const draftListColumns = `d.id,d.article_id,d.author_id,d.source_ticket_id,d.reviewer_id,d.base_version,d.version,
  d.status,d.title,d.category,d.visibility,d.department,d.submitted_at,d.reviewed_at,
  d.created_at,d.updated_at,author.name AS author,reviewer.name AS reviewer,
  a.current_version,a.published_version,t.number AS source_number,t.title AS source_title`;

type DraftKind = 'personal' | 'article';

function draftSummary(draft: DraftRow) {
  return {
    id: draft.id,
    article_id: draft.article_id,
    author_id: draft.author_id,
    source_ticket_id: draft.source_ticket_id,
    reviewer_id: draft.reviewer_id,
    base_version: draft.base_version,
    version: draft.version,
    status: draft.status,
    title: draft.title,
    category: draft.category,
    visibility: draft.visibility,
    department: draft.department,
    submitted_at: draft.submitted_at,
    reviewed_at: draft.reviewed_at,
    created_at: draft.created_at,
    updated_at: draft.updated_at,
    author: draft.author,
    reviewer: draft.reviewer,
    current_version: draft.current_version ?? null,
    published_version: draft.published_version ?? null,
    source_number: draft.source_number ?? null,
    source_title: draft.source_title ?? null,
    kind: draft.kind ?? 'personal',
    can_review: false,
    stale: draft.article_id !== null && draft.current_version !== null
      && draft.current_version !== draft.base_version,
  };
}

interface DraftBoundary {
  at: string;
  id: string;
  kind: DraftKind;
}
interface DraftFilters {
  status: string;
  articleId: string;
  terms: string[];
  category: string;
}
interface DraftCursor extends DraftBoundary {
  v: 1;
  list: 'drafts';
  user: string;
  authz: number;
  filters: DraftFilters;
}
interface ReviewFilters {
  terms: string[];
  category: string;
}
interface ReviewCursor {
  v: 1;
  list: 'reviews';
  user: string;
  authz: number;
  filters: ReviewFilters;
  at: string;
  updated: string;
  id: string;
}

function cursorTerms(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 6 && value.every((term) =>
    typeof term === 'string' && term.length > 0 && term.length <= 120 && !term.includes('\0'));
}

function cursorText(value: unknown, max: number, empty = true) {
  return typeof value === 'string' && value.length <= max && (empty || value.length > 0) &&
    !value.includes('\0');
}

function draftFilters(value: unknown): DraftFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!cursorText(row.status, 20) || (row.status !== '' && !statuses.includes(row.status as typeof statuses[number])) ||
    !cursorText(row.articleId, 80) || !cursorTerms(row.terms) || !cursorText(row.category, 80)) {
    return null;
  }
  return row as unknown as DraftFilters;
}

function reviewFilters(value: unknown): ReviewFilters | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!cursorTerms(row.terms) || !cursorText(row.category, 80)) return null;
  return row as unknown as ReviewFilters;
}

function draftBoundary(row: Record<string, unknown>) {
  return cursorText(row.at, 64, false) && cursorText(row.id, 128, false) &&
    (row.kind === 'personal' || row.kind === 'article');
}

function reviewBoundary(row: Record<string, unknown>) {
  return cursorText(row.at, 64) && cursorText(row.updated, 64, false) &&
    cursorText(row.id, 128, false);
}

function requestedTerms(url: URL) {
  return field(url.searchParams.get('q') ?? '', '検索語', 120, 0)
    .split(/\s+/).filter(Boolean).slice(0, 6);
}

function requestedCategory(url: URL) {
  return field(url.searchParams.get('category') ?? '', 'カテゴリ', 80, 0);
}

function staff(ctx: Context) {
  if (ctx.actor.role === 'requester') return forbidden();
}

async function loadDraft(ctx: Context, id: string) {
  return statement(ctx, `SELECT ${draftColumns} ${draftFrom} WHERE d.id = ?`, ctx.actor.id, id)
    .first<DraftRow>();
}

function categoryValue(value: unknown, fallback?: string) {
  const category = value === undefined ? fallback : field(value, 'カテゴリ', 80);
  if (!category) return invalid('カテゴリを入力してください。');
  if (category.split('/').some((part) => !part || part !== part.trim())) {
    return invalid('カテゴリの階層は「IT/アカウント」のように入力してください。');
  }
  return category;
}

function audience(value: unknown, departmentValue: unknown, fallback?: Pick<DraftRow, 'visibility' | 'department'>) {
  const visibility = value === undefined
    ? fallback?.visibility ?? 'company'
    : choice(value, visible);
  const department = visibility === 'department'
    ? field(departmentValue === undefined ? fallback?.department : departmentValue, '部署', 80)
    : null;
  return { visibility, department };
}

function draftView(draft: DraftRow) {
  return {
    ...draft,
    can_review: false,
    stale: draft.article_id !== null && draft.current_version !== null
      && draft.current_version !== draft.base_version,
  };
}

export async function draftList(ctx: Context, url: URL) {
  staff(ctx);
  const rawCursor = url.searchParams.get('cursor');
  const rawStatus = url.searchParams.get('status');
  const rawArticleId = url.searchParams.get('articleId');
  const filterProvided = ['q', 'category', 'status', 'articleId']
    .some((key) => url.searchParams.has(key));
  let cursor: DraftCursor | null = null;
  if (rawCursor !== null) {
    cursor = await decodePageCursor<DraftCursor>(ctx, rawCursor, {
      list: 'drafts',
      validate: (row) => draftFilters(row.filters) !== null && draftBoundary(row),
      filters: (row) => {
        const stored = draftFilters(row.filters);
        if (!stored) return null;
        return filterProvided
          ? {
              status: rawStatus ?? '',
              articleId: rawArticleId ?? '',
              terms: requestedTerms(url),
              category: requestedCategory(url),
            }
          : {
              status: stored.status,
              articleId: stored.articleId,
              terms: stored.terms,
              category: stored.category,
            };
      },
    });
    if (!cursor) return invalid('下書きの続きを取得できません。');
  }

  let statusValue: string | null;
  let articleIdValue: string | null;
  let terms: string[];
  let category: string;
  if (cursor && !filterProvided) {
    statusValue = cursor.filters.status === '' ? null : cursor.filters.status;
    articleIdValue = cursor.filters.articleId === '' ? null : cursor.filters.articleId;
    terms = cursor.filters.terms;
    category = cursor.filters.category;
  } else {
    statusValue = rawStatus;
    articleIdValue = rawArticleId;
    terms = requestedTerms(url);
    category = requestedCategory(url);
  }

  const where = ['d.author_id = u.id'];
  const args: Value[] = [ctx.actor.id];
  const articleWhere = ["u.role = 'admin'",
    '(a.published_version IS NULL OR a.current_version > a.published_version)'];
  const articleArgs: Value[] = [ctx.actor.id];
  if (statusValue !== null && statusValue !== '') {
    const status = choice(statusValue, statuses);
    where.push('d.status = ?');
    args.push(status);
    if (status !== 'draft') articleWhere.push('0');
  }
  if (articleIdValue !== null && articleIdValue !== '') {
    const id = field(articleIdValue, '記事', 80);
    where.push('d.article_id = ?');
    args.push(id);
    articleWhere.push('a.id = ?');
    articleArgs.push(id);
  }
  if (category) {
    where.push('(d.category = ? OR instr(d.category, ? || \'/\') = 1)');
    args.push(category, category);
    articleWhere.push('(v.category = ? OR instr(v.category, ? || \'/\') = 1)');
    articleArgs.push(category, category);
  }
  if (terms.length) {
    const checks = terms.map(() => `(instr(lower(d.title),lower(?)) > 0
      OR instr(lower(d.body),lower(?)) > 0 OR instr(lower(d.category),lower(?)) > 0)`);
    where.push('(' + checks.join(' AND ') + ')');
    for (const term of terms) args.push(term, term, term);
    const articleChecks = terms.map(() => `(instr(lower(v.title),lower(?)) > 0
      OR instr(lower(v.body),lower(?)) > 0 OR instr(lower(v.category),lower(?)) > 0)`);
    articleWhere.push('(' + articleChecks.join(' AND ') + ')');
    for (const term of terms) articleArgs.push(term, term, term);
  }

  const personal = `SELECT ${draftListColumns},'personal' AS kind ${draftFrom}
    WHERE ${where.join(' AND ')}`;
  let inner: string;
  const params: Value[] = [...args];
  if (ctx.actor.role === 'admin') {
    // Article-management drafts are visible only to administrators. Both
    // branches are filtered (including role and search) before the shared
    // ORDER BY/LIMIT, so personal drafts cannot hide an authorized item and
    // restricted rows never consume the result limit.
    const managed = `SELECT a.id,a.id AS article_id,v.author_id AS author_id,
      NULL AS source_ticket_id,NULL AS reviewer_id,a.current_version AS base_version,
      a.current_version AS version,'draft' AS status,v.title,v.category,v.visibility,
      v.department,NULL AS submitted_at,NULL AS reviewed_at,
      v.created_at AS created_at,v.created_at AS updated_at,author.name AS author,
      NULL AS reviewer,a.current_version,a.published_version,NULL AS source_number,
      NULL AS source_title,'article' AS kind
      FROM articles a JOIN article_versions v ON v.article_id = a.id AND v.version = a.current_version
      JOIN users author ON author.id = v.author_id JOIN users u ON ${activeActor}
      WHERE ${articleWhere.join(' AND ')}`;
    inner = `${personal} UNION ALL ${managed}`;
    params.push(...articleArgs);
  } else {
    inner = personal;
  }

  // Include kind in the keyset boundary. A personal draft and an article can
  // share an id and updated_at value, and without this final discriminator the
  // page boundary could repeat or skip one of them.
  const boundary = cursor
    ? `WHERE (updated_at < ? OR (updated_at = ? AND (id < ? OR (id = ? AND kind < ?))))`
    : '';
  if (cursor) params.push(cursor.at, cursor.at, cursor.id, cursor.id, cursor.kind);
  params.push(101);
  const found = await statement(ctx, `SELECT * FROM (${inner}) ${boundary}
    ORDER BY updated_at DESC,id DESC,kind DESC LIMIT ?`, ...params).all<DraftRow>();
  const drafts = found.results.slice(0, 100);
  const nextCursor = found.results.length > 100 && drafts.length
    ? await encodePageCursor(ctx, 'drafts', {
        status: (statusValue ?? '') === '' ? '' : statusValue as string,
        articleId: articleIdValue ?? '',
        terms,
        category,
      }, {
        at: drafts[drafts.length - 1].updated_at,
        id: drafts[drafts.length - 1].id,
        kind: (drafts[drafts.length - 1].kind ?? 'personal') as DraftKind,
      })
    : null;
  return json({
    drafts: drafts.map(draftSummary),
    truncated: found.results.length > 100,
    nextCursor,
  });
}

export async function reviewQueue(ctx: Context, url?: URL) {
  staff(ctx);
  const rawCursor = url?.searchParams.get('cursor') ?? null;
  const filterProvided = url
    ? ['q', 'category'].some((key) => url.searchParams.has(key))
    : false;
  let cursor: ReviewCursor | null = null;
  if (rawCursor !== null) {
    if (!url) return invalid('レビューの続きを取得できません。');
    const requestUrl = url;
    cursor = await decodePageCursor<ReviewCursor>(ctx, rawCursor, {
      list: 'reviews',
      validate: (row) => reviewFilters(row.filters) !== null && reviewBoundary(row),
      filters: (row) => {
        const stored = reviewFilters(row.filters);
        if (!stored) return null;
        return filterProvided
          ? { terms: requestedTerms(requestUrl), category: requestedCategory(requestUrl) }
          : { terms: stored.terms, category: stored.category };
      },
    });
    if (!cursor) return invalid('レビューの続きを取得できません。');
  }

  const terms: string[] = cursor && !filterProvided ? cursor.filters.terms
    : url ? requestedTerms(url) : [];
  const category: string = cursor && !filterProvided ? cursor.filters.category
    : url ? requestedCategory(url) : '';
  const where = ["d.reviewer_id = u.id", "d.status = 'in_review'"];
  const params: Value[] = [ctx.actor.id];
  if (category) {
    where.push(`(d.category = ? OR instr(d.category, ? || '/') = 1)`);
    params.push(category, category);
  }
  if (terms.length) {
    const checks = terms.map(() => `(instr(lower(d.title),lower(?)) > 0
      OR instr(lower(d.body),lower(?)) > 0 OR instr(lower(d.category),lower(?)) > 0)`);
    where.push('(' + checks.join(' AND ') + ')');
    for (const term of terms) params.push(term, term, term);
  }
  if (cursor) {
    where.push(`(coalesce(d.submitted_at,'') > ? OR (coalesce(d.submitted_at,'') = ?
      AND (coalesce(d.updated_at,'') > ? OR (coalesce(d.updated_at,'') = ? AND d.id > ?))))`);
    params.push(cursor.at, cursor.at, cursor.updated, cursor.updated, cursor.id);
  }
  params.push(101);
  const drafts = await statement(ctx, `SELECT ${draftListColumns} ${draftFrom}
    WHERE ${where.join(' AND ')}
    ORDER BY coalesce(d.submitted_at,''),coalesce(d.updated_at,''),d.id LIMIT ?`, ...params)
    .all<DraftRow>();
  const visible = drafts.results.slice(0, 100);
  const nextCursor = drafts.results.length > 100 && visible.length
    ? await encodePageCursor(ctx, 'reviews', { terms, category }, {
        at: visible[visible.length - 1].submitted_at ?? '',
        updated: visible[visible.length - 1].updated_at,
        id: visible[visible.length - 1].id,
      })
    : null;
  return json({
    drafts: visible.map((draft) => ({ ...draftSummary(draft), can_review: true })),
    truncated: drafts.results.length > 100,
    nextCursor,
  });
}

export async function draftRead(ctx: Context, id: string) {
  staff(ctx);
  const draft = await loadDraft(ctx, id);
  if (!draft) return missing();
  if (draft.author_id !== ctx.actor.id && draft.reviewer_id !== ctx.actor.id) return missing();
  const impact=await draftImpact(ctx,id);
  const assist = await statement(ctx, `SELECT k.provider,k.model,k.mode,k.reason,
      CASE WHEN ${staffTicket} THEN t.id END AS ticketId
    FROM assist_knowledge_runs k JOIN tickets t ON t.id=k.ticket_id
    JOIN users u ON ${activeActor} WHERE k.draft_id=? AND k.state='ready'`, ctx.actor.id, id).first();
  return json({
    draft: { ...draftView(draft), ...await showLinks(ctx,{draft:id}), ...(impact ? {impact} : {}), ...(assist ? { assist } : {}),
      can_review: draft.reviewer_id === ctx.actor.id && draft.status === 'in_review' },
    article: draft.article_id ? {
      id: draft.article_id,
      current_version: draft.current_version,
      published_version: draft.published_version,
    } : null,
  });
}

async function ticketDefaults(ctx: Context, id: string) {
  const ticket = await statement(ctx, `SELECT t.id,t.title,t.description,t.status,t.category,
    ${staffTicket} AS can_manage
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket} AND t.merged_into_id IS NULL`,
  ctx.actor.id, id).first<{ id: string; title: string; description: string; status: string; category: string; can_manage: number }>();
  if (!ticket) return missing();
  if (!ticket.can_manage) return forbidden();
  if (!['resolved','closed'].includes(ticket.status)) {
    return invalid('解決済みまたはクローズ済みのチケットから記事の下書きを作成できます。');
  }
  const replies = await statement(ctx, `SELECT r.body,author.name AS author,
      EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=r.id) AS notice
    FROM replies r
    JOIN users author ON author.id = r.author_id
    WHERE r.ticket_id = ? AND r.visibility = 'public' ORDER BY r.created_at,r.id LIMIT 20`, id)
    .all<{ body: string; author: string; notice: number }>();
  const history = replies.results.map((reply) =>
    `- ${reply.author}${reply.notice ? '（自動案内・Draflow）' : ''}: ${reply.body}`).join('\n');
  const body = `${ticket.description}${history ? `\n\n## 対応履歴\n${history}` : ''}`.slice(0, 10000);
  return { ticket, body };
}

interface ArticleBase {
  id: string;
  current_version: number;
  published_version: number;
  title: string;
  category: string;
  body: string;
  visibility: typeof visible[number];
  department: string | null;
}

interface NewDraftInput {
  policyLinks?: unknown;
  articleId?: unknown;
  sourceTicketId?: unknown;
  title?: unknown;
  category?: unknown;
  body?: unknown;
  visibility?: unknown;
  department?: unknown;
}

async function createDraft(ctx: Context, body: NewDraftInput, forcedTicket?: string) {
  staff(ctx);
  const articleIdValue = body.articleId;
  const ticketIdValue = forcedTicket ?? body.sourceTicketId;
  if (articleIdValue !== undefined && ticketIdValue !== undefined) {
    return invalid('記事とチケットの両方を下書きの元に指定できません。');
  }
  const articleId = articleIdValue === undefined ? null : field(articleIdValue, '記事', 80);
  const sourceTicketId = ticketIdValue === undefined ? null : field(ticketIdValue, 'チケット', 80);
  if (articleId === null && sourceTicketId === null && (body.title === undefined || body.body === undefined)) {
    return invalid('タイトルと本文を入力してください。');
  }

  if (articleId !== null) {
    const existing = await statement(ctx, `SELECT ${draftColumns} ${draftFrom}
      WHERE d.article_id = ? AND d.author_id = u.id AND d.status != 'approved' AND d.base_version=a.published_version
      ORDER BY d.updated_at DESC LIMIT 1`, ctx.actor.id, articleId).first<DraftRow>();
    if (existing) return json({ draft: draftView(existing), reused: true });
  }
  if (sourceTicketId !== null) {
    const existing = await statement(ctx, `SELECT ${draftColumns} ${draftFrom}
      WHERE d.source_ticket_id = ? AND d.author_id = u.id AND d.status != 'approved'
      ORDER BY d.updated_at DESC LIMIT 1`, ctx.actor.id, sourceTicketId).first<DraftRow>();
    if (existing) return json({ draft: draftView(existing), reused: true });
  }

  let article: ArticleBase | null = null;
  let ticket: Awaited<ReturnType<typeof ticketDefaults>> | null = null;
  if (articleId !== null) {
    article = await statement(ctx, `SELECT a.id,a.current_version,a.published_version,v.title,v.category,v.body,
      v.visibility,v.department FROM articles a JOIN article_versions v
      ON v.article_id = a.id AND v.version = a.published_version JOIN users u ON ${activeActor}
      WHERE a.id = ? AND ${visibleArticle}`, ctx.actor.id, articleId)
      .first<ArticleBase>();
    if (!article) return missing();
  }
  if (sourceTicketId !== null) {
    const defaults = await ticketDefaults(ctx, sourceTicketId);
    if (defaults && 'ticket' in defaults) ticket = defaults;
    else return defaults;
  }

  const title = field(body.title ?? ticket?.ticket.title ?? article?.title, 'タイトル', 140);
  const category = categoryValue(body.category, article?.category
    ?? (ticket ? `IT/${categoryNames[ticket.ticket.category] ?? 'サポート'}` : undefined));
  const content = field(body.body ?? ticket?.body ?? article?.body, '本文', 10000);
  const scope = audience(body.visibility, body.department, article ?? undefined);
  const baseVersion = article?.published_version ?? 0;
  const choices=linkInput(body.policyLinks);
  const input=[articleId,sourceTicketId,title,category,content,scope.visibility,scope.department,baseVersion,...choices?[choices]:[]];
  const prior=await replayed(ctx,'article.draft.create',input,target=>[target,...input]);
  if(prior) {
    const draft=await loadDraft(ctx,prior.targetId);
    return json({...prior,draft:draft?.author_id===ctx.actor.id?draftView(draft):null});
  }
  const links=choices?await saveLinks(ctx,choices):null;
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'article.draft.create',
    target: id,input,
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role IN ('agent','admin')
      AND (? IS NULL OR EXISTS (SELECT 1 FROM articles a JOIN article_versions v
        ON v.article_id=a.id AND v.version=a.published_version
        WHERE a.id=? AND a.published_version=? AND ${visibleArticle}
        AND NOT EXISTS (SELECT 1 FROM article_drafts d WHERE d.article_id=a.id
          AND d.base_version=a.published_version AND d.author_id=u.id AND d.status != 'approved')))${saveLinkGate}`,
    gateArgs: [ctx.actor.id, articleId, articleId, baseVersion,links??'[]',links??'[]'],
    detail: `json_object('articleId',?,'sourceTicketId',?,'baseVersion',?,'visibility',?)`,
    detailArgs: [articleId, sourceTicketId, baseVersion, scope.visibility],
    write: (event, now) => [statement(ctx, `INSERT INTO article_drafts
      (id,article_id,author_id,source_ticket_id,base_version,version,status,title,category,body,
       visibility,department,created_at,updated_at,policy_links)
      SELECT ?,?,?,?,?,1,'draft',?,?,?,?,?,?,?,? WHERE ${committed}`,
    id, articleId, ctx.actor.id, sourceTicketId, baseVersion, title, category, content,
    scope.visibility, scope.department, now, now, links,event)],
  });
  const draft = await loadDraft(ctx, result.targetId);
  return json({ ...result, draft: draft ? draftView(draft) : null }, result.replay?200:201);
}

export async function draftSave(ctx: Context, id?: string) {
  staff(ctx);
  if (!id) {
    const body = await jsonInput(ctx.request, [
      'articleId','sourceTicketId','title','category','body','visibility','department','policyLinks',
    ]);
    return createDraft(ctx, body);
  }
  const draft = await loadDraft(ctx, id);
  if (!draft) return missing();
  if (draft.author_id !== ctx.actor.id) return missing();
  const body = await jsonInput(ctx.request, ['version','title','category','body','visibility','department','policyLinks']);
  const version = integer(body.version, 1, 2_147_483_647);
  const title = field(body.title ?? draft.title, 'タイトル', 140);
  const category = categoryValue(body.category, draft.category);
  const content = field(body.body ?? draft.body, '本文', 10000);
  const scope = audience(body.visibility, body.department, draft);
  const choices=linkInput(body.policyLinks);
  const input=[id,version,title,category,content,scope.visibility,scope.department,...choices?[choices]:[]];
  const prior=choices?await replayed(ctx,'article.draft.update',input):null;
  if(prior) return json({...prior,draft:draftView(draft)});
  const links=choices?await saveLinks(ctx,choices):null;
  const result = await commit(ctx, {
    action: 'article.draft.update',
    target: id,input,
    gate: `SELECT 1 FROM article_drafts d JOIN users u ON ${activeActor}
      WHERE d.id = ? AND d.author_id = u.id AND d.version = ?
      AND d.status IN ('draft','changes_requested')${saveLinkGate}`,
    gateArgs: [ctx.actor.id, id, version,links??'[]',links??'[]'],
    detail: "json_object('status','draft','visibility',?)",
    detailArgs: [scope.visibility],
    write: (event, now) => [statement(ctx, `UPDATE article_drafts SET status = 'draft',title = ?,
      category = ?,body = ?,visibility = ?,department = ?,policy_links=coalesce(?,policy_links),version = version + 1,updated_at = ?
      WHERE id = ? AND ${committed}`,
    title, category, content, scope.visibility, scope.department, links,now, id, event)],
  });
  const updated = await loadDraft(ctx, id);
  return json({ ...result, draft: updated ? draftView(updated) : null });
}

export async function draftSubmit(ctx: Context, id: string) {
  staff(ctx);
  const draft = await loadDraft(ctx, id);
  if (!draft) return missing();
  if (draft.author_id !== ctx.actor.id) return missing();
  const body = await jsonInput(ctx.request, ['version','reviewerId','note']);
  const version = integer(body.version, 1, 2_147_483_647);
  const reviewerId = field(body.reviewerId, 'レビュー担当', 80);
  if (reviewerId === ctx.actor.id) return invalid('自分の下書きは自分でレビューできません。');
  const note = body.note === undefined ? '' : field(body.note, 'レビュー依頼メモ', 2000, 0);
  const reviewer = await statement(ctx, `SELECT 1 FROM users reviewer JOIN users u ON ${activeActor}
    WHERE reviewer.id = ? AND reviewer.active = 1 AND reviewer.role IN ('agent','admin')`,
  ctx.actor.id, reviewerId).first();
  if (!reviewer) return invalid('有効な担当者をレビュー担当に指定してください。');
  const result = await commit(ctx, {
    action: 'article.draft.submit',
    target: id,
    input: [id, version, reviewerId, note],
    gate: `SELECT 1 FROM article_drafts d JOIN users u ON ${activeActor}
      WHERE d.id = ? AND d.author_id = u.id AND d.version = ?
      AND d.status IN ('draft','changes_requested')
      AND (d.article_id IS NULL OR EXISTS (SELECT 1 FROM articles a WHERE a.id=d.article_id
        AND a.current_version=d.base_version AND a.published_version=d.base_version))${impactGate}${draftLinkGate}`,
    gateArgs: [ctx.actor.id, id, version],
    detail: "json_object('status','in_review','reviewerId',?)",
    detailArgs: [reviewerId],
    write: (event, now) => [statement(ctx, `UPDATE article_drafts SET status = 'in_review',
      reviewer_id = ?,review_note = ?,submitted_at = ?,version = version + 1,updated_at = ?
      WHERE id = ? AND ${committed}`,
    reviewerId, note, now, now, id, event)],
  });
  const updated = await loadDraft(ctx, id);
  return json({ ...result, draft: updated ? draftView(updated) : null });
}

function reviewDecision(value: unknown) {
  if (value === 'approve' || value === 'return') return value;
  return invalid('レビュー結果を選択してください。');
}

export async function draftReview(ctx: Context, id: string) {
  staff(ctx);
  const draft = await loadDraft(ctx, id);
  if (!draft) return missing();
  if (draft.reviewer_id !== ctx.actor.id) return missing();
  const body = await jsonInput(ctx.request, ['version','decision','note','visibility','department']);
  const version = integer(body.version, 1, 2_147_483_647);
  const decision = reviewDecision(body.decision);
  const note = body.note === undefined ? '' : field(body.note, 'レビューコメント', 2000, 0);
  const reviewId = crypto.randomUUID();

  if (decision === 'return') {
    const result = await commit(ctx, {
      action: 'article.draft.return',
      target: id,
      input: [id, version, decision, note],
      gate: `SELECT 1 FROM article_drafts d JOIN users u ON ${activeActor}
        WHERE d.id = ? AND d.reviewer_id = u.id AND d.version = ? AND d.status = 'in_review'`,
      gateArgs: [ctx.actor.id, id, version],
      detail: `json_object('status','changes_requested'${reasonRecorded(note)})`,
      write: (event, now) => [
        statement(ctx, `UPDATE article_drafts SET status = 'changes_requested',review_note = ?,
          reviewed_at = ?,version = version + 1,updated_at = ? WHERE id = ? AND ${committed}`,
        note, now, now, id, event),
        statement(ctx, `INSERT INTO article_reviews
          (id,draft_id,draft_version,reviewer_id,decision,note,event_id,decided_at)
          SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
        reviewId, id, draft.version, ctx.actor.id, decision, note, event, now, event),
      ],
    });
    const updated = await loadDraft(ctx, id);
    return json({ ...result, draft: updated ? draftView(updated) : null });
  }

  const scope = audience(body.visibility, body.department, draft);
  const existingArticle = draft.article_id !== null;
  const nextVersion = existingArticle ? draft.base_version + 1 : 1;
  const targetArticleId = existingArticle ? draft.article_id as string : draft.id;
  const gate = existingArticle
    ? `SELECT 1 FROM article_drafts d JOIN users u ON ${activeActor}
        JOIN articles a ON a.id = ? AND a.current_version = ?
          AND a.published_version=d.base_version
        WHERE d.id = ? AND d.reviewer_id = u.id AND d.version = ? AND d.status = 'in_review'${impactGate}`
    : `SELECT 1 FROM article_drafts d JOIN users u ON ${activeActor}
        WHERE d.id = ? AND d.reviewer_id = u.id AND d.version = ? AND d.status = 'in_review'
        AND d.article_id IS NULL`;
  const gateArgs = existingArticle
    ? [ctx.actor.id, draft.article_id, draft.base_version, id, version]
    : [ctx.actor.id, id, version];
  const result = await commit(ctx, {
    action: 'article.publish',
    target: targetArticleId,
    input: [id, version, targetArticleId, nextVersion, decision, note, scope.visibility, scope.department],
    gate:gate+draftLinkGate,
    gateArgs,
    detail: `json_object('draftId',?,'decision',?,'version',?,'visibility',?,'department',?)`,
    detailArgs: [id, decision, nextVersion, scope.visibility, scope.department],
    write: (event, now) => {
      const writes = [];
      if (!existingArticle) {
        writes.push(statement(ctx, `INSERT INTO articles(id,current_version,published_version)
          SELECT ?,?,? WHERE ${committed}`, targetArticleId, nextVersion, nextVersion, event));
      }
      writes.push(statement(ctx, `INSERT INTO article_versions
        (article_id,version,title,category,body,visibility,department,author_id,created_at,policy_links)
        SELECT ?,?,?,?,?,?,?,?,?,policy_links FROM article_drafts WHERE id=? AND ${committed}`, targetArticleId, nextVersion, draft.title,
      draft.category, draft.body, scope.visibility, scope.department, draft.author_id, now,id,event));
      if (existingArticle) {
        writes.push(statement(ctx, `UPDATE articles SET current_version = ?,published_version = ?
          WHERE id = ? AND current_version = ? AND ${committed}`,
        nextVersion, nextVersion, targetArticleId, draft.base_version, event));
      }
      writes.push(statement(ctx, `UPDATE article_drafts SET status = 'approved',visibility = ?,
        department = ?,review_note = ?,reviewed_at = ?,version = version + 1,updated_at = ?
        WHERE id = ? AND ${committed}`,
      scope.visibility, scope.department, note, now, now, id, event));
      writes.push(statement(ctx, `INSERT INTO article_reviews
        (id,draft_id,draft_version,reviewer_id,decision,note,published_visibility,
         published_department,published_version,event_id,decided_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      reviewId, id, draft.version, ctx.actor.id, decision, note, scope.visibility,
      scope.department, nextVersion, event, now, event));
      return writes;
    },
  });
  const updated = await loadDraft(ctx, id);
  return json({
    ...result,
    article: {
      id: targetArticleId,
      version: nextVersion,
      visibility: scope.visibility,
      department: scope.department,
    },
    draft: updated ? draftView(updated) : null,
  });
}

export async function articleDraftFromTicket(ctx: Context, id: string) {
  const body = await jsonInput(ctx.request, ['title','category','body','visibility','department']);
  return createDraft(ctx, body, id);
}


export async function reviewerOptions(ctx: Context) {
  staff(ctx);
  const reviewers = await statement(ctx, `SELECT reviewer.id,reviewer.name,reviewer.department,reviewer.role
    FROM users reviewer JOIN users u ON ${activeActor}
    WHERE reviewer.active = 1 AND reviewer.role IN ('agent','admin') AND reviewer.id != u.id
    ORDER BY reviewer.name,reviewer.id LIMIT 100`, ctx.actor.id).all();
  return json({ reviewers: reviewers.results });
}

export async function articleVersionRead(ctx: Context, id: string, versionValue: string) {
  const version = integer(Number(versionValue), 1, 2_147_483_647);
  const article = await statement(ctx, `SELECT a.id,a.current_version,a.published_version,v.version,v.title,
    v.category,v.body,v.visibility,v.department,v.created_at,author.name AS author
    FROM articles a JOIN article_versions v ON v.article_id = a.id AND v.version = ?
    JOIN users author ON author.id = v.author_id JOIN users u ON ${activeActor}
    WHERE a.id = ? AND (${visibleArticle}) AND (
      v.version = a.published_version OR u.role = 'admin' OR EXISTS (
        SELECT 1 FROM replies r JOIN tickets t ON t.id = r.ticket_id
        WHERE r.article_id = a.id AND r.article_version = v.version
          AND (r.visibility = 'public' OR ${staffTicket})
          AND (t.requester_id = u.id OR ${staffTicket})
      )
    )`, version, ctx.actor.id, id).first<Record<string, unknown>>();
  if (!article) return missing();
  return json({ article:{...article,...await showLinks(ctx,{article:id,version})} });
}
