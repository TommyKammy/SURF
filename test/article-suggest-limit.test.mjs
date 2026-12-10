import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
let sequence = 0;
const cookies = {};

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of ['requester', 'agent', 'admin']) cookies[persona] = await login(persona);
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

async function get(path, persona) {
  const response = await fetch(origin + '/api/v1/' + path, {
    headers: { cookie: cookies[persona] },
  });
  const body = await response.json();
  assert.ok(response.ok, `${persona} ${path}: ${response.status} ${JSON.stringify(body)}`);
  return body;
}

function id() {
  sequence += 1;
  return `d0000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
}

function at(second) {
  return new Date(Date.UTC(2026, 11, 10, 0, 0, second)).toISOString();
}

async function insertArticles(entries) {
  const statements = [];
  for (const entry of entries) {
    const versions = entry.versions ?? [{
      version: 1,
      title: entry.title,
      body: entry.body ?? entry.title,
      visibility: entry.visibility,
      department: entry.department,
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
        entry.id, version.version, version.title, entry.category ?? 'IT/テスト',
        version.body ?? version.title, version.visibility ?? 'company',
        version.department ?? null, 'admin', version.createdAt,
      ));
    }
  }
  await app.db.batch(statements);
}

test('suggest limit is applied after visibility, published version and order', async () => {
  const term = 'SuggestScope4';
  const company = [1, 2, 3, 4].map((number) => ({
    id: id(),
    title: `${term} 全社 ${number}`,
    createdAt: at(number),
  }));
  const department = {
    id: id(),
    title: `${term} 部署限定`,
    visibility: 'department',
    department: 'IT',
    createdAt: at(8),
  };
  const staff = {
    id: id(),
    title: `${term} 担当者限定`,
    visibility: 'staff',
    createdAt: at(9),
  };
  await insertArticles([...company, department, staff]);

  // The requester sees only the four company articles. The unlimited response
  // is the old top-N contract used to verify that LIMIT does not reorder rows.
  const requesterAll = await get(`articles?mode=suggest&q=${term}`, 'requester');
  assert.deepEqual(
    requesterAll.articles.map((article) => article.id),
    [company[3].id, company[2].id, company[1].id, company[0].id],
  );
  assert.equal(requesterAll.truncated, false);
  const requesterLimited = await get(`articles?mode=suggest&q=${term}&limit=3`, 'requester');
  assert.deepEqual(requesterLimited.articles, requesterAll.articles.slice(0, 3));
  assert.equal(requesterLimited.articles.length, 3);
  assert.equal(requesterLimited.truncated, true);

  // Visibility is part of the SQL filter, so restricted newer articles cannot
  // consume the three slots meant for this requester.
  assert.equal(requesterLimited.articles.some((article) =>
    article.id === department.id || article.id === staff.id), false);

  const agentAll = await get(`articles?mode=suggest&q=${term}`, 'agent');
  assert.deepEqual(
    agentAll.articles.map((article) => article.id),
    [staff.id, department.id, company[3].id, company[2].id, company[1].id, company[0].id],
  );
  const agentLimited = await get(`articles?mode=suggest&q=${term}&limit=3`, 'agent');
  assert.deepEqual(agentLimited.articles.map((article) => article.id),
    [staff.id, department.id, company[3].id]);
  assert.equal(agentLimited.truncated, true);

  // The same search without suggest mode keeps its usual result set.
  const normal = await get(`articles?q=${term}`, 'requester');
  assert.deepEqual(normal.articles.map((article) => article.id),
    [company[3].id, company[2].id, company[1].id, company[0].id]);
  assert.equal(normal.truncated, false);

  // A draft v2 must not replace a matching published v1 in suggestions.
  const publishedOld = {
    id: id(),
    current: 2,
    published: 1,
    versions: [
      {
        version: 1,
        title: 'LegacyPublished4 公開版',
        body: 'LegacyPublished4 の公開版本文',
        createdAt: at(10),
      },
      {
        version: 2,
        title: 'LegacyPublished4 次版',
        body: 'LegacyPublished4 の下書き本文',
        createdAt: at(20),
      },
    ],
  };
  // A published v2 must replace its older non-matching v1.
  const publishedCurrent = {
    id: id(),
    current: 2,
    published: 2,
    versions: [
      {
        version: 1,
        title: 'LegacyCurrent4 旧版',
        body: 'LegacyCurrent4 の旧版本文',
        createdAt: at(11),
      },
      {
        version: 2,
        title: 'LegacyCurrent4 新版',
        body: 'LegacyCurrent4 の公開版本文',
        createdAt: at(21),
      },
    ],
  };
  await insertArticles([publishedOld, publishedCurrent]);

  const oldPublished = await get('articles?mode=suggest&q=LegacyPublished4&limit=3', 'requester');
  assert.equal(oldPublished.articles.length, 1);
  assert.equal(oldPublished.articles[0].version, 1);
  assert.equal(oldPublished.articles[0].title, 'LegacyPublished4 公開版');
  assert.equal(oldPublished.truncated, false);

  const oldCurrent = await get('articles?mode=suggest&q=LegacyCurrent4&limit=3', 'requester');
  assert.equal(oldCurrent.articles.length, 1);
  assert.equal(oldCurrent.articles[0].version, 2);
  assert.equal(oldCurrent.articles[0].title, 'LegacyCurrent4 新版');
});

test('article list keeps the 60 item default with truncated', async () => {
  const term = 'Default60';
  const entries = Array.from({ length: 61 }, (_, index) => ({
    id: id(),
    title: `${term} ${String(index + 1).padStart(2, '0')}`,
    createdAt: at(index + 100),
  }));
  await insertArticles(entries);

  const normal = await get(`articles?q=${term}`, 'requester');
  assert.equal(normal.articles.length, 60);
  assert.equal(normal.truncated, true);
  assert.equal(normal.articles[0].id, entries[60].id);
  const normalWithLimit = await get(`articles?q=${term}&limit=3`, 'requester');
  assert.equal(normalWithLimit.articles.length, 60);
  assert.equal(normalWithLimit.truncated, true);

  const suggestDefault = await get(`articles?mode=suggest&q=${term}`, 'requester');
  assert.equal(suggestDefault.articles.length, 60);
  assert.equal(suggestDefault.truncated, true);
  assert.deepEqual(suggestDefault.articles.map((article) => article.id),
    normal.articles.map((article) => article.id));

  const suggestLimited = await get(`articles?mode=suggest&q=${term}&limit=3`, 'requester');
  assert.equal(suggestLimited.articles.length, 3);
  assert.equal(suggestLimited.truncated, true);
  assert.deepEqual(suggestLimited.articles.map((article) => article.id),
    normal.articles.slice(0, 3).map((article) => article.id));

  const suggestUpper = await get(`articles?mode=suggest&q=${term}&limit=10`, 'requester');
  assert.equal(suggestUpper.articles.length, 3);
  assert.equal(suggestUpper.truncated, true);
  assert.deepEqual(suggestUpper.articles.map((article) => article.id),
    suggestLimited.articles.map((article) => article.id));

  const edit = await get(`articles?mode=edit&q=${term}`, 'admin');
  assert.equal(edit.articles.length, 60);
  assert.equal(edit.truncated, true);
});
