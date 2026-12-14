import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

let app;
let assistSearch;
let rankedArticles;

before(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/assist-search.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', target: 'es2023',
  });
  ({ assistSearch, rankedArticles } = await import('data:text/javascript;base64,'
    + Buffer.from(bundle.outputFiles[0].contents).toString('base64')));
  app = await start();
});
after(async () => app?.mf.dispose());

test('Japanese questions, English filler words and width variants match specific evidence', async () => {
  for (const mode of ['assist', 'manual', 'chat']) {
    for (const query of ['ＶＰＮに接続できません', "I can't connect to my VPN. Please help."]) {
      const rows = await rankedArticles(app.db, 'requester', query, mode);
      assert.deepEqual(rows.map((r) => r.title), ['VPN に接続できないとき']);
    }
    assert.deepEqual(await rankedArticles(app.db, 'requester', 'LedgerBuild のソースコード修正が必要です', mode), []);
    const password = await rankedArticles(app.db, 'requester', 'パスワードを忘れました', mode);
    assert.deepEqual(password.map((r) => r.title), ['パスワードを忘れたとき']);
    const network = await rankedArticles(app.db, 'requester', '社内ネットワークに繋がりません', mode);
    assert.ok(network.every((r) => !r.title.includes('入社前')));
    assert.deepEqual(await rankedArticles(app.db, 'requester', 'プリンターでエラーが発生', mode), []);
  }
});

test('assistant evidence excludes staff even for admins, obeys requester department and requires active users', async () => {
  for (const user of ['requester', 'admin', 'agent']) {
    assert.deepEqual(await assistSearch(app.db, user, 'トリアージ'), []);
    assert.equal((await assistSearch(app.db, user, '入社前')).length, user === 'requester' ? 1 : 0);
  }
  assert.equal((await rankedArticles(app.db, 'agent', 'トリアージ', 'manual')).length, 1);
  assert.deepEqual(await assistSearch(app.db, 'unknown', 'VPN'), []);
  await app.db.prepare("UPDATE users SET active = 0 WHERE id = 'platform-agent'").run();
  assert.deepEqual(await assistSearch(app.db, 'platform-agent', 'VPN'), []);
});

test('ranking precedes the result limit, and drafts, withdrawn articles and truncated evidence cannot match', async () => {
  const rows = [];
  const article = (id, title, body, published = 1) => {
    rows.push(app.db.prepare('INSERT INTO articles (id,current_version,published_version) VALUES (?,1,?)')
      .bind(id, published));
    rows.push(version(id, 1, title, body));
  };
  const version = (id, v, title, body) => app.db.prepare(`INSERT INTO article_versions
    (article_id,version,title,category,body,visibility,author_id,created_at)
    VALUES (?,?,?,'IT',?,'company','admin',?)`).bind(id, v, title, body, new Date().toISOString());
  for (let i = 0; i < 32; ++i) article('a-' + i, 'Guide', 'DeviceToken');
  article('z', 'DeviceToken', 'x'.repeat(1200) + 'RemovedText');
  rows.push(version('z', 2, 'DraftOnly', 'New procedure'));
  rows.push(app.db.prepare("UPDATE articles SET current_version=2 WHERE id='z'"));
  article('withdrawn', 'WithdrawnOnly', 'Old procedure', null);
  await app.db.batch(rows);
  const hits = await assistSearch(app.db, 'requester', 'DeviceToken');
  assert.equal(hits.length, 3);
  assert.deepEqual(hits[0], { id: 'z', version: 1, title: 'DeviceToken', score: 4, body: 'x'.repeat(1200) });
  assert.equal((await rankedArticles(app.db, 'requester', 'DeviceToken', 'manual'))[0].id, 'z');
  for (const term of ['RemovedText', 'DraftOnly', 'WithdrawnOnly', '  ']) {
    assert.deepEqual(await assistSearch(app.db, 'requester', term), []);
  }
});
