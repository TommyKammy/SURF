import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { knowledge } from '../public/views/knowledge.js';

let app;
let origin;
let sequence = 0;
const cookies = {};

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin']) {
    cookies[persona] = await login(persona);
  }
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function call(path, persona, {
  method = 'GET', payload, key = crypto.randomUUID(),
} = {}) {
  const headers = {};
  if (persona) headers.cookie = cookies[persona];
  if (method !== 'GET') {
    headers.origin = origin;
    headers['idempotency-key'] = key;
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  const response = await fetch(origin + '/api/v1/' + path, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  let body = null;
  try { body = await response.json(); } catch { /* no body */ }
  return { response, body };
}

async function ok(path, persona, options) {
  const { response, body } = await call(path, persona, options);
  assert.ok(response.ok, `${persona ?? 'anonymous'} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

function id(prefix = 'a1') {
  sequence += 1;
  return `${prefix}000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

function at(second) {
  return new Date(Date.UTC(2026, 11, 10, 0, 0, second)).toISOString();
}

async function batch(statements) {
  for (let index = 0; index < statements.length; index += 100) {
    await app.db.batch(statements.slice(index, index + 100));
  }
}

async function insertArticles(entries) {
  for (let index = 0; index < entries.length; index += 40) {
    const statements = [];
    for (const entry of entries.slice(index, index + 40)) {
      const versions = entry.versions ?? [{
        version: 1,
        title: entry.title,
        body: entry.body ?? entry.title,
        visibility: entry.visibility ?? 'company',
        department: entry.department ?? null,
        createdAt: entry.createdAt,
      }];
      const current = entry.current ?? Math.max(...versions.map((version) => version.version));
      const published = entry.published === undefined ? current : entry.published;
      statements.push(app.db.prepare(
        'INSERT INTO articles (id,current_version,published_version) VALUES (?,?,?)',
      ).bind(entry.id, current, published));
      for (const version of versions) {
        statements.push(app.db.prepare(`INSERT INTO article_versions
          (article_id,version,title,category,body,visibility,department,author_id,created_at)
          VALUES (?,?,?,?,?,?,?,?,?)`).bind(
          entry.id, version.version, version.title, version.category ?? entry.category ?? 'IT/テスト',
          version.body ?? version.title, version.visibility ?? entry.visibility ?? 'company',
          version.department ?? entry.department ?? null, version.author ?? entry.author ?? 'admin',
          version.createdAt ?? entry.createdAt,
        ));
      }
    }
    await app.db.batch(statements);
  }
}

async function insertDrafts(entries) {
  const statements = entries.map((entry) => app.db.prepare(`INSERT INTO article_drafts
    (id,article_id,author_id,source_ticket_id,reviewer_id,base_version,version,status,title,category,
     body,visibility,department,review_note,submitted_at,reviewed_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    entry.id, entry.article_id ?? null, entry.author_id ?? 'admin',
    entry.source_ticket_id ?? null, entry.reviewer_id ?? null,
    entry.base_version ?? 0, entry.version ?? 1, entry.status ?? 'draft',
    entry.title, entry.category ?? 'IT/テスト', entry.body ?? entry.title,
    entry.visibility ?? 'company', entry.department ?? null,
    entry.review_note ?? null, entry.submitted_at ?? null, entry.reviewed_at ?? null,
    entry.created_at ?? at(1), entry.updated_at ?? entry.created_at ?? at(1),
  ));
  await batch(statements);
}

async function pages(base, persona, limit = 20) {
  const items = [];
  const pageBodies = [];
  let cursor = null;
  for (let index = 0; index < limit; index += 1) {
    const path = base + (cursor ? `${base.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : '');
    const body = await ok(path, persona);
    pageBodies.push(body);
    items.push(...(body.articles ?? body.drafts ?? []));
    if (!body.nextCursor) return { items, pages: pageBodies };
    assert.equal(typeof body.nextCursor, 'string');
    cursor = body.nextCursor;
  }
  assert.fail('pagination did not reach the end');
}

function rowKeys(items) {
  return items.map((item) => `${item.kind ?? 'article'}:${item.id}`);
}

function cursorPayload(cursor) {
  const [body] = cursor.split('.');
  assert.ok(body, 'cursor must have a payload part');
  return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
}

function sessionDigest(cookie) {
  const token = cookie.slice(cookie.indexOf('=') + 1);
  return createHash('sha256').update(token).digest('hex');
}

function tamper(cursor) {
  const [body, signature] = cursor.split('.');
  return `${body[0] === 'A' ? 'B' : 'A'}${body.slice(1)}.${signature}`;
}

function assertNoSessionMaterial(cursor, cookie) {
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const payload = cursorPayload(cursor);
  assert.equal(Object.hasOwn(payload, 'session'), false);
  assert.equal(Object.hasOwn(payload, 'cookie'), false);
  assert.equal(JSON.stringify(payload).includes(sessionDigest(cookie)), false);
  assert.equal(cursor.includes(token), false);
  assert.equal(cursor.includes(sessionDigest(cookie)), false);
}

test('published article pages reach the end with stable ties, ACL and body-only search', async () => {
  const term = 'PagePub9';
  const entries = Array.from({ length: 125 }, (_, index) => ({
    id: id(),
    title: `${term} 全社 ${String(index + 1).padStart(3, '0')}`,
    category: 'IT/ネットワーク/詳細',
    createdAt: at(100),
  }));
  await insertArticles(entries);
  await insertArticles([
    {
      id: id(), title: `${term} 部署限定`, visibility: 'department', department: 'IT',
      category: 'IT/ネットワーク/制限', createdAt: at(200),
    },
    {
      id: id(), title: `${term} 担当者限定`, visibility: 'staff',
      category: 'IT/ネットワーク/制限', createdAt: at(201),
    },
  ]);
  const bodyOnly = {
    id: id(), title: '本文だけの記事', body: 'タイトルには無い語 BodyOnly9 を本文に含みます。',
    category: 'IT/検索', createdAt: at(1),
  };
  await insertArticles([bodyOnly]);

  const first = await ok(`articles?q=${term}`, 'requester');
  assert.equal(first.articles.length, 60);
  assert.equal(first.truncated, true);
  assert.equal(typeof first.nextCursor, 'string');
  assert.equal(first.articles.some((article) => article.visibility !== 'company'), false);
  assert.equal(first.articles.some((article) => Object.hasOwn(article, 'body')), false);

  const publishedPages = await pages(`articles?q=${term}`, 'requester');
  const items = publishedPages.items;
  assert.equal(items.length, 125);
  assert.equal(new Set(items.map((article) => article.id)).size, 125);
  assert.equal(publishedPages.pages.at(-1).nextCursor, null);
  assert.equal(items.some((article) => article.title.includes('部署限定')), false);
  assert.equal(items.some((article) => article.title.includes('担当者限定')), false);
  assert.equal(items.some((article) => Object.hasOwn(article, 'body')), false);

  const byCategory = await pages(`articles?q=${term}&category=${encodeURIComponent('IT/ネットワーク')}`, 'requester');
  assert.equal(byCategory.items.length, 125);

  const bodyMatch = await ok('articles?q=BodyOnly9', 'requester');
  assert.deepEqual(bodyMatch.articles.map((article) => article.id), [bodyOnly.id]);

  const suggestions = await ok(`articles?mode=suggest&q=${term}&limit=3`, 'requester');
  assert.equal(suggestions.articles.length, 3);
  assert.ok(suggestions.articles.every((article) => typeof article.snippet === 'string'));
  assert.ok(suggestions.articles.every((article) => !Object.hasOwn(article, 'body')));

  const cursor = first.nextCursor;
  assert.equal((await call(`articles?q=OtherTerm9&cursor=${encodeURIComponent(cursor)}`, 'requester')).response.status, 400);
  assert.equal((await call(`articles?cursor=${encodeURIComponent(cursor)}`, 'agent')).response.status, 400);
});

test('article management pages keep the editing version separate from the published version', async () => {
  const term = 'PageEdit9';
  const entries = Array.from({ length: 125 }, (_, index) => {
    const articleId = id();
    return {
      id: articleId,
      current: 2,
      published: 1,
      category: 'IT/編集',
      versions: [
        {
          version: 1, title: `${term} 公開 ${String(index + 1).padStart(3, '0')}`,
          body: `published body ${index}`, createdAt: at(10),
        },
        {
          version: 2, title: `${term} 編集中 ${String(index + 1).padStart(3, '0')}`,
          body: `editing body ${index}`, createdAt: at(300),
        },
      ],
    };
  });
  await insertArticles(entries);

  const published = await ok(`articles?q=${term}`, 'requester');
  assert.equal(published.articles.length, 60);
  assert.equal(published.articles.every((article) => article.title.includes('公開')), true);
  assert.equal(published.articles.every((article) => article.version === 1), true);
  assert.equal(published.articles.every((article) => !Object.hasOwn(article, 'body')), true);

  const editFirst = await ok(`articles?mode=edit&q=${term}`, 'admin');
  assert.equal(editFirst.articles.length, 60);
  assert.equal(editFirst.articles.every((article) => article.title.includes('編集中')), true);
  assert.equal(editFirst.articles.every((article) => article.version === 2), true);
  assert.equal(editFirst.articles.every((article) => article.published_version === 1), true);
  assert.equal(editFirst.articles.every((article) => !Object.hasOwn(article, 'body')), true);

  const editSecond = await ok(`articles?cursor=${encodeURIComponent(editFirst.nextCursor)}`, 'admin');
  assert.equal(editSecond.articles.length, 60);
  assert.equal(editSecond.articles.every((article) => article.title.includes('編集中')), true);

  const all = await pages(`articles?mode=edit&q=${term}`, 'admin');
  assert.equal(all.items.length, 125);
  assert.equal(all.items.every((article) => article.version === 2 && article.published_version === 1), true);
  assert.equal(new Set(all.items.map((article) => article.id)).size, 125);

  assert.equal((await call(`articles?mode=edit&q=${term}`, 'agent')).response.status, 403);
  assert.equal((await call(`articles?mode=edit&q=${term}`, 'requester')).response.status, 403);
});

test('draft pages combine personal and admin-only article drafts without duplicate boundaries', async () => {
  const term = 'PageDraft9';
  const personal = Array.from({ length: 99 }, (_, index) => ({
    id: `d9000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    author_id: 'admin',
    title: `${term} 個人 ${index + 1}`,
    body: `${term} personal body ${index + 1}`,
    review_note: 'personal review note must stay out of lists',
    created_at: at(500),
    updated_at: at(500),
  }));
  await insertDrafts(personal);

  const articleId = 'd8000000-0000-4000-8000-000000000001';
  await insertArticles([{
    id: articleId,
    current: 2,
    published: 1,
    category: 'IT/下書き',
    versions: [
      { version: 1, title: `${term} 公開版`, body: 'published', createdAt: at(400) },
      { version: 2, title: `${term} 管理記事`, body: 'managed current body', createdAt: at(500) },
    ],
  }]);
  await insertDrafts([{
    id: articleId,
    author_id: 'admin',
    title: `${term} 個人境界`,
    body: 'personal same-id body',
    review_note: 'same-id review note must stay out of lists',
    created_at: at(500),
    updated_at: at(500),
  }, {
    id: 'd7000000-0000-4000-8000-000000000001',
    author_id: 'agent',
    title: '担当者の個人下書き',
    body: `本文だけに ${term} を含む担当者下書き`,
    review_note: 'agent review note must stay out of lists',
    created_at: at(600),
    updated_at: at(600),
  }]);

  const first = await ok(`desk/article-drafts?q=${term}`, 'admin');
  assert.equal(first.drafts.length, 100);
  assert.equal(first.truncated, true);
  assert.equal(typeof first.nextCursor, 'string');
  assert.equal(first.drafts.some((draft) => Object.hasOwn(draft, 'body')), false);
  assert.equal(first.drafts.some((draft) => Object.hasOwn(draft, 'review_note')), false);

  const all = await pages(`desk/article-drafts?q=${term}`, 'admin');
  assert.equal(all.items.length, 101);
  assert.equal(new Set(rowKeys(all.items)).size, 101);
  assert.equal(all.items.some((draft) => Object.hasOwn(draft, 'body')), false);
  assert.equal(all.items.some((draft) => Object.hasOwn(draft, 'review_note')), false);
  const sameId = all.items.filter((draft) => draft.id === articleId);
  assert.deepEqual(sameId.map((draft) => draft.kind), ['personal', 'article']);

  const agentList = await ok(`desk/article-drafts?q=${term}`, 'agent');
  assert.equal(agentList.drafts.length, 1);
  assert.equal(agentList.drafts[0].author_id, 'agent');
  assert.equal(agentList.drafts[0].kind, 'personal');
  assert.equal(Object.hasOwn(agentList.drafts[0], 'body'), false);
  assert.equal(Object.hasOwn(agentList.drafts[0], 'review_note'), false);

  const created = await ok('desk/article-drafts', 'agent', {
    method: 'POST',
    payload: {
      title: 'Nobita 保存確認9', category: 'IT/保存',
      body: '保存前の本文です。', visibility: 'company',
    },
  });
  assert.equal(created.draft.body, '保存前の本文です。');
  const detail = await ok(`desk/article-drafts/${created.draft.id}`, 'agent');
  assert.equal(detail.draft.body, '保存前の本文です。');
  await ok(`desk/article-drafts/${created.draft.id}`, 'agent', {
    method: 'PATCH',
    payload: {
      version: detail.draft.version, title: detail.draft.title, category: detail.draft.category,
      body: 'Nobita 保存後の本文です。', visibility: 'company', department: '',
    },
  });
  const savedDetail = await ok(`desk/article-drafts/${created.draft.id}`, 'agent');
  assert.equal(savedDetail.draft.body, 'Nobita 保存後の本文です。');
  const savedList = await ok('desk/article-drafts?q=Nobita%20保存確認9', 'agent');
  assert.equal(savedList.drafts.length, 1);
  assert.equal(Object.hasOwn(savedList.drafts[0], 'body'), false);
  assert.equal(Object.hasOwn(savedList.drafts[0], 'review_note'), false);
});

test('review pages expose only the current reviewer scope and row metadata', async () => {
  const term = 'PageReview9';
  const reviews = Array.from({ length: 103 }, (_, index) => ({
    id: `d6000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    author_id: 'admin',
    reviewer_id: 'agent',
    status: 'in_review',
    title: `${term} ${String(index + 1).padStart(3, '0')}`,
    body: `${term} review body ${index + 1}`,
    review_note: 'review note must stay out of the queue',
    submitted_at: at(700),
    updated_at: at(700),
  }));
  await insertDrafts(reviews);
  await insertDrafts(Array.from({ length: 4 }, (_, index) => ({
    id: `d5000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    author_id: 'admin',
    reviewer_id: 'platform-agent',
    status: 'in_review',
    title: `${term} 他担当 ${index + 1}`,
    body: 'not assigned to this reviewer',
    submitted_at: at(701),
    updated_at: at(701),
  })));
  await insertDrafts([{
    id: 'd4000000-0000-4000-8000-000000000001',
    author_id: 'admin',
    reviewer_id: 'agent',
    status: 'draft',
    title: `${term} 未依頼`,
    submitted_at: null,
    updated_at: at(702),
  }]);

  const first = await ok('desk/article-reviews', 'agent');
  assert.equal(first.drafts.length, 100);
  assert.equal(first.truncated, true);
  assert.equal(typeof first.nextCursor, 'string');
  assert.equal(first.drafts.every((draft) => draft.can_review === true), true);
  assert.equal(first.drafts.some((draft) => Object.hasOwn(draft, 'body')), false);
  assert.equal(first.drafts.some((draft) => Object.hasOwn(draft, 'review_note')), false);

  const all = await pages('desk/article-reviews', 'agent');
  assert.equal(all.items.length, 103);
  assert.equal(new Set(all.items.map((draft) => draft.id)).size, 103);
  assert.equal(all.items.some((draft) => draft.title.includes('他担当')), false);
  assert.equal(all.items.some((draft) => draft.title.includes('未依頼')), false);
  assert.equal(all.items.some((draft) => Object.hasOwn(draft, 'body')), false);
  assert.equal(all.items.some((draft) => Object.hasOwn(draft, 'review_note')), false);
  assert.equal(all.pages.at(-1).nextCursor, null);
  assert.equal((await call(`desk/article-reviews?cursor=${encodeURIComponent(first.nextCursor)}`, 'platform-agent')).response.status, 400);
});

test('page cursors are signed, session scoped, and reject changed authorization', async () => {
  const articleTerm = 'CursorSafe9';
  await insertArticles(Array.from({ length: 61 }, (_, index) => ({
    id: id(),
    title: `${articleTerm} ${String(index + 1).padStart(2, '0')}`,
    createdAt: at(1100),
  })));
  const articles = await ok(`articles?q=${articleTerm}`, 'agent');
  assert.equal(typeof articles.nextCursor, 'string');
  assertNoSessionMaterial(articles.nextCursor, cookies.agent);
  assert.equal((await call(`articles?q=${articleTerm}&cursor=${encodeURIComponent(tamper(articles.nextCursor))}`, 'agent')).response.status, 400);

  cookies['agent-other-session'] = await login('agent');
  assert.equal((await call(`articles?q=${articleTerm}&cursor=${encodeURIComponent(articles.nextCursor)}`, 'agent-other-session')).response.status, 400);
  delete cookies['agent-other-session'];

  const platform = await ok(`articles?q=${articleTerm}`, 'platform-agent');
  const before = await app.db.prepare('SELECT authz_version FROM users WHERE id = ?')
    .bind('platform-agent').first();
  try {
    await app.db.prepare('UPDATE users SET authz_version = authz_version + 1 WHERE id = ?')
      .bind('platform-agent').run();
    assert.equal((await call(`articles?q=${articleTerm}&cursor=${encodeURIComponent(platform.nextCursor)}`, 'platform-agent')).response.status, 400);
  } finally {
    await app.db.prepare('UPDATE users SET authz_version = ? WHERE id = ?')
      .bind(before.authz_version, 'platform-agent').run();
  }

  const draftTerm = 'CursorDraftSafe9';
  await insertDrafts(Array.from({ length: 101 }, (_, index) => ({
    id: `ca000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    author_id: 'admin',
    title: `${draftTerm} ${String(index + 1).padStart(3, '0')}`,
    body: `${draftTerm} body`,
    updated_at: at(1200),
  })));
  const drafts = await ok(`desk/article-drafts?q=${draftTerm}`, 'admin');
  assert.equal(typeof drafts.nextCursor, 'string');
  assertNoSessionMaterial(drafts.nextCursor, cookies.admin);
  assert.equal((await call(`desk/article-drafts?q=${draftTerm}&cursor=${encodeURIComponent(tamper(drafts.nextCursor))}`, 'admin')).response.status, 400);
  assert.equal((await call(`desk/article-drafts?q=${draftTerm}&cursor=${encodeURIComponent(drafts.nextCursor)}`, 'agent')).response.status, 400);

  const reviewTerm = 'CursorReviewSafe9';
  await insertDrafts(Array.from({ length: 101 }, (_, index) => ({
    id: `cb000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    author_id: 'admin',
    reviewer_id: 'agent',
    status: 'in_review',
    title: `${reviewTerm} ${String(index + 1).padStart(3, '0')}`,
    body: `${reviewTerm} body`,
    submitted_at: at(1300),
    updated_at: at(1300),
  })));
  const reviews = await ok(`desk/article-reviews?q=${reviewTerm}`, 'agent');
  assert.equal(typeof reviews.nextCursor, 'string');
  assertNoSessionMaterial(reviews.nextCursor, cookies.agent);
  assert.equal((await call(`desk/article-reviews?q=${reviewTerm}&cursor=${encodeURIComponent(tamper(reviews.nextCursor))}`, 'agent')).response.status, 400);
  assert.equal((await call(`desk/article-reviews?q=${reviewTerm}&cursor=${encodeURIComponent(reviews.nextCursor)}`, 'platform-agent')).response.status, 400);
  assert.equal((await call(`desk/article-drafts?q=${reviewTerm}&cursor=${encodeURIComponent(reviews.nextCursor)}`, 'agent')).response.status, 400);
});

test('maximum length Japanese query and category keep the suggest and pagination contracts', async () => {
  const term = 'あ'.repeat(120);
  const category = 'い'.repeat(80);
  const entries = Array.from({ length: 61 }, (_, index) => ({
    id: id(),
    title: `最大検索 ${String(index + 1).padStart(2, '0')}`,
    body: `${term} ${index + 1}`,
    category,
    createdAt: at(1400),
  }));
  await insertArticles(entries);

  const query = `articles?q=${encodeURIComponent(term)}&category=${encodeURIComponent(category)}`;
  const first = await ok(query, 'requester');
  assert.equal(first.articles.length, 60);
  assert.equal(first.truncated, true);
  assert.equal(typeof first.nextCursor, 'string');
  assert.ok(first.nextCursor.length < 8192);
  assertNoSessionMaterial(first.nextCursor, cookies.requester);
  assert.equal(first.articles.some((article) => Object.hasOwn(article, 'body')), false);

  const second = await ok(`articles?cursor=${encodeURIComponent(first.nextCursor)}`, 'requester');
  assert.equal(second.articles.length, 1);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.articles, ...second.articles].map((article) => article.id)).size, 61);
  assert.equal((await call(`${query}&cursor=${encodeURIComponent(tamper(first.nextCursor))}`, 'requester')).response.status, 400);
  const otherQuery = `articles?q=${encodeURIComponent(term)}&category=${encodeURIComponent('う'.repeat(80))}&cursor=${encodeURIComponent(first.nextCursor)}`;
  assert.equal((await call(otherQuery, 'requester')).response.status, 400);

  const suggestions = await ok(`articles?mode=suggest&q=${encodeURIComponent(term)}&category=${encodeURIComponent(category)}`, 'requester');
  assert.equal(suggestions.articles.length, 60);
  assert.equal(suggestions.truncated, true);
  assert.ok(suggestions.articles.every((article) => typeof article.snippet === 'string'));
  assert.equal(suggestions.articles.some((article) => Object.hasOwn(article, 'body')), false);
  const limited = await ok(`articles?mode=suggest&q=${encodeURIComponent(term)}&category=${encodeURIComponent(category)}&limit=3`, 'requester');
  assert.deepEqual(limited.articles, suggestions.articles.slice(0, 3));
  assert.equal(limited.truncated, true);
});

test('review search applies body and category filters before the limit and binds them to the cursor', async () => {
  const term = 'ReviewBody9';
  const category = 'IT/検索/レビュー';
  const matching = Array.from({ length: 105 }, (_, index) => ({
    id: `db000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    author_id: 'admin',
    reviewer_id: 'agent',
    status: 'in_review',
    title: `レビュー対象 ${String(index + 1).padStart(3, '0')}`,
    body: `本文だけに ${term} を含むレビュー ${index + 1}`,
    category,
    submitted_at: at(1500),
    updated_at: at(1500),
  }));
  await insertDrafts([
    ...matching,
    ...Array.from({ length: 6 }, (_, index) => ({
      id: `dc000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      author_id: 'admin',
      reviewer_id: 'agent',
      status: 'in_review',
      title: `新しい別件 ${index + 1}`,
      body: '検索語を含まない本文',
      category: 'IT/その他',
      submitted_at: at(1600),
      updated_at: at(1600),
    })),
    ...Array.from({ length: 3 }, (_, index) => ({
      id: `dd000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      author_id: 'admin',
      reviewer_id: 'platform-agent',
      status: 'in_review',
      title: `他担当 ${index + 1}`,
      body: `本文だけに ${term} を含む`,
      category,
      submitted_at: at(1550),
      updated_at: at(1550),
    })),
    {
      id: 'de000000-0000-4000-8000-000000000001',
      author_id: 'admin',
      reviewer_id: 'agent',
      status: 'draft',
      title: '未依頼',
      body: `本文だけに ${term} を含む`,
      category,
      submitted_at: null,
      updated_at: at(1550),
    },
  ]);

  const query = `desk/article-reviews?q=${encodeURIComponent(term)}&category=${encodeURIComponent('IT/検索')}`;
  const first = await ok(query, 'agent');
  assert.equal(first.drafts.length, 100);
  assert.equal(first.truncated, true);
  assert.equal(typeof first.nextCursor, 'string');
  assert.equal(first.drafts.every((draft) => draft.can_review === true), true);
  assert.equal(first.drafts.every((draft) => draft.reviewer_id === 'agent'), true);
  assert.equal(first.drafts.every((draft) => draft.status === 'in_review'), true);
  assert.equal(first.drafts.every((draft) => draft.category.startsWith('IT/検索')), true);
  assert.equal(first.drafts.every((draft) => !Object.hasOwn(draft, 'body')), true);
  assert.equal(first.drafts.every((draft) => !Object.hasOwn(draft, 'review_note')), true);
  assertNoSessionMaterial(first.nextCursor, cookies.agent);

  const all = await pages(query, 'agent');
  assert.equal(all.items.length, 105);
  assert.equal(new Set(all.items.map((draft) => draft.id)).size, 105);
  assert.equal(all.items.every((draft) => draft.reviewer_id === 'agent'), true);
  assert.equal(all.items.some((draft) => draft.title.includes('別件')), false);
  assert.equal(all.items.some((draft) => draft.title.includes('他担当')), false);
  assert.equal(all.items.some((draft) => draft.title.includes('未依頼')), false);
  assert.equal(all.items.some((draft) => Object.hasOwn(draft, 'body')), false);
  assert.equal(all.pages.at(-1).nextCursor, null);

  const continuation = await ok(`desk/article-reviews?cursor=${encodeURIComponent(first.nextCursor)}`, 'agent');
  assert.equal(continuation.drafts.length, 5);
  assert.deepEqual([...first.drafts, ...continuation.drafts].map((draft) => draft.id),
    all.items.map((draft) => draft.id));
  assert.equal(continuation.nextCursor, null);

  const cursor = first.nextCursor;
  const encodedCursor = encodeURIComponent(cursor);
  assert.equal((await call(`desk/article-reviews?q=DifferentReview9&category=${encodeURIComponent('IT/検索')}&cursor=${encodedCursor}`, 'agent')).response.status, 400);
  assert.equal((await call(`desk/article-reviews?q=${encodeURIComponent(term)}&cursor=${encodedCursor}`, 'agent')).response.status, 400);
  assert.equal((await call(`desk/article-reviews?q=${encodeURIComponent(term)}&category=${encodeURIComponent('IT/検索/別')}&cursor=${encodedCursor}`, 'agent')).response.status, 400);
  assert.equal((await call(`desk/article-reviews?q=${encodeURIComponent(term)}&category=${encodeURIComponent('IT/検索')}&cursor=${encodeURIComponent(tamper(cursor))}`, 'agent')).response.status, 400);
});

test('knowledge list renders the next-page control instead of a fixed 60 item notice', () => {
  const html = knowledge(new URLSearchParams('q=test'), [], false, false, true, '', {
    mode: 'published',
    nextCursor: 'cursor-value',
  });
  assert.match(html, /data-knowledge-list/);
  assert.match(html, /data-action="load-more"/);
  assert.match(html, /data-cursor="cursor-value"/);
  assert.doesNotMatch(html, /先頭の60件を表示しています。/);
});
