// Reply templates (SMB operations automation, item 2).
//
// Templates are kept in personal, group and global scopes, inserted into the
// reply box with their variables expanded on the screen, and sent as ordinary
// replies. Only the use is recorded; nothing about the template reaches the
// requester.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { expandTemplate } from '../public/reply-template-vars.js';

let app;
let origin;
const cookies = {};
const company = 'b0000000-0000-4000-8000-000000000001';
const superseded = 'b0000000-0000-4000-8000-000000000002';
const otherDepartment = 'b0000000-0000-4000-8000-000000000003';
const staffOnly = 'b0000000-0000-4000-8000-000000000004';
const unpublished = 'b0000000-0000-4000-8000-000000000005';

before(async () => {
  app = await start();
  origin = app.url.origin;
  const now = new Date().toISOString();
  await app.db.batch([
    // Article 2 gets a newer published version; article 5 is never published.
    app.db.prepare(`INSERT INTO article_versions (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,2,'パスワードを忘れたとき（改訂）','account','改訂版','company',NULL,'admin',?)`).bind(superseded, now),
    app.db.prepare('UPDATE articles SET current_version = 2, published_version = 2 WHERE id = ?').bind(superseded),
    app.db.prepare('INSERT INTO articles (id,current_version,published_version) VALUES (?,1,NULL)').bind(unpublished),
    app.db.prepare(`INSERT INTO article_versions (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,1,'下書きの記事','other','未公開','company',NULL,'admin',?)`).bind(unpublished, now),
  ]);
  for (const persona of ['admin', 'agent', 'requester', 'platform-agent']) cookies[persona] = await login(persona);
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, { cookie, body, method = 'GET', key } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (key || method !== 'GET') headers['idempotency-key'] = key ?? crypto.randomUUID();
  if (body !== undefined) headers['content-type'] = 'application/json';
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function createTemplate(persona, body) {
  return json(await call('reply-templates', { method: 'POST', cookie: cookies[persona], body }));
}

const list = async (persona, q = '') =>
  (await json(await call('reply-templates' + (q ? '?q=' + encodeURIComponent(q) : ''), { cookie: cookies[persona] }))).templates;

async function helpdeskTicket(title = '定型返信の試験') {
  const result = await json(await call('tickets', {
    method: 'POST', cookie: cookies.requester,
    body: { title, description: '定型返信の試験です。', category: 'other', impact: 1, urgency: 1 },
  }));
  return result.targetId;
}

test('templates are read and edited only within their scope', async () => {
  for (const method of ['GET', 'POST']) {
    const response = await call('reply-templates', {
      method, cookie: cookies.requester, body: method === 'POST' ? { scope: 'personal', title: 'x', body: 'y' } : undefined,
    });
    assert.equal(response.status, 403, method);
  }
  const personal = await createTemplate('agent', { scope: 'personal', title: '自分用の挨拶', body: 'お世話になっております。' });
  const group = await createTemplate('agent', { scope: 'group', groupId: 'helpdesk', title: 'ヘルプデスク共有', body: '受付しました。' });
  assert.equal(personal.template.scope, 'personal');
  assert.equal(group.template.groupId, 'helpdesk');

  // A group the agent does not belong to, and the global scope, are refused.
  assert.equal((await call('reply-templates', { method: 'POST', cookie: cookies.agent,
    body: { scope: 'group', groupId: 'platform', title: '他グループ', body: 'x' } })).status, 400);
  assert.equal((await call('reply-templates', { method: 'POST', cookie: cookies.agent,
    body: { scope: 'global', title: '全体', body: 'x' } })).status, 403);
  const global = await createTemplate('admin', { scope: 'global', title: '全体の締めの挨拶', body: '以上、よろしくお願いいたします。' });

  const agentIds = (await list('agent')).map((template) => template.id);
  assert.ok(agentIds.includes(personal.targetId) && agentIds.includes(group.targetId) && agentIds.includes(global.targetId));
  const platformIds = (await list('platform-agent')).map((template) => template.id);
  assert.ok(!platformIds.includes(personal.targetId), 'another agent cannot see a personal template');
  assert.ok(!platformIds.includes(group.targetId), 'a non-member cannot see a group template');
  assert.ok(platformIds.includes(global.targetId));
  const adminIds = (await list('admin')).map((template) => template.id);
  assert.ok(adminIds.includes(group.targetId) && !adminIds.includes(personal.targetId));

  assert.equal((await call(`reply-templates/${personal.targetId}`, { cookie: cookies['platform-agent'] })).status, 404);
  assert.equal((await call(`reply-templates/${group.targetId}`, { method: 'PATCH', cookie: cookies['platform-agent'],
    body: { version: 1, title: 'x', body: 'y' } })).status, 404);
  const agentGlobal = (await list('agent')).find((template) => template.id === global.targetId);
  assert.equal(agentGlobal.canEdit, false);
  assert.equal((await call(`reply-templates/${global.targetId}`, { method: 'PATCH', cookie: cookies.agent,
    body: { version: 1, title: 'x', body: 'y' } })).status, 403);

  const edited = await json(await call(`reply-templates/${group.targetId}`, { method: 'PATCH', cookie: cookies.agent,
    body: { version: 1, title: 'ヘルプデスク共有（改）', body: '受付しました。担当から連絡します。', nextStatus: 'pending' } }));
  assert.equal(edited.template.version, 2);
  assert.equal(edited.template.nextStatus, 'pending');
  assert.equal((await call(`reply-templates/${group.targetId}`, { method: 'PATCH', cookie: cookies.agent,
    body: { version: 1, title: '古い版', body: 'x' } })).status, 409);
  assert.deepEqual((await list('agent', '担当から連絡')).map((template) => template.id), [group.targetId]);

  await json(await call(`reply-templates/${personal.targetId}`, { method: 'PATCH', cookie: cookies.agent,
    body: { version: 1, archived: true } }));
  assert.ok(!(await list('agent')).some((template) => template.id === personal.targetId));
});

test('inserting expands variables on the screen and the sent text is the edited text', async () => {
  const ticketId = await helpdeskTicket('VPN が切れる');
  const template = await createTemplate('agent', {
    scope: 'personal', title: '受付の連絡',
    body: '{{依頼者名}} 様\n{{受付番号}} を {{担当者名}} が受け付けました。期限: {{期限}} {{unknown}}',
    nextStatus: 'pending',
  });
  assert.equal((await call(`reply-templates/${template.targetId}/insert?ticketId=${ticketId}`, { cookie: cookies.requester })).status, 403);
  assert.equal((await call(`reply-templates/${template.targetId}/insert?ticketId=${ticketId}`, { cookie: cookies['platform-agent'] })).status, 404);
  const inserted = await json(await call(`reply-templates/${template.targetId}/insert?ticketId=${ticketId}`, { cookie: cookies.agent }));
  assert.equal(inserted.template.nextStatus, 'pending');
  assert.equal(inserted.values.requester, '佐藤 美咲');
  assert.equal(inserted.values.assignee, null);
  assert.ok(Number.isInteger(inserted.values.number));
  assert.ok(Date.parse(inserted.values.dueAt) > Date.now());

  const { text, unknown } = expandTemplate(inserted.template.body, inserted.values, {
    number: (value) => 'INC-' + String(value).padStart(4, '0'), time: () => '12月13日 17:00',
    unassigned: '未割当', noDue: '期限なし',
  });
  assert.equal(text, `佐藤 美咲 様\nINC-${String(inserted.values.number).padStart(4, '0')} を 未割当 が受け付けました。期限: 12月13日 17:00 {{unknown}}`);
  assert.deepEqual(unknown, ['{{unknown}}']);

  // The agent edits the expanded text; exactly that text is stored.
  const sent = text.replace(' {{unknown}}', '') + '\n追加の確認をお願いします。';
  const key = crypto.randomUUID();
  await json(await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: cookies.agent, key,
    body: { body: sent, visibility: 'public', templateId: template.targetId } }));
  await json(await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: cookies.agent, key,
    body: { body: sent, visibility: 'public', templateId: template.targetId } }));
  const replies = (await app.db.prepare('SELECT * FROM replies WHERE ticket_id = ?').bind(ticketId).all()).results;
  assert.equal(replies.length, 1);
  assert.equal(replies[0].body, sent);
  const uses = (await app.db.prepare('SELECT * FROM reply_template_uses WHERE ticket_id = ?').bind(ticketId).all()).results;
  assert.equal(uses.length, 1, 'a replayed reply is counted once');
  assert.equal(uses[0].reply_id, replies[0].id);
  const listed = (await list('agent')).find((entry) => entry.id === template.targetId);
  assert.equal(listed.uses, 1);
  assert.ok(listed.lastUsedAt);

  // Nothing about the template reaches the requester.
  for (const path of [`tickets/${ticketId}`, `tickets/${ticketId}/replies`]) {
    const text = JSON.stringify(await json(await call(path, { cookie: cookies.requester })));
    assert.ok(!text.includes(template.targetId) && !text.includes('受付の連絡'), path);
  }

  // A template the sender cannot read, or a requester naming one, is refused.
  const foreign = await createTemplate('platform-agent', { scope: 'personal', title: '基盤用', body: 'x' });
  assert.equal((await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: cookies.agent,
    body: { body: 'x', visibility: 'public', templateId: foreign.targetId } })).status, 400);
  assert.equal((await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: cookies.requester,
    body: { body: 'x', visibility: 'public', templateId: template.targetId } })).status, 403);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM reply_template_uses').first()).n, 1);
});

test('article versions are cited only when the requester can read a published version', async () => {
  const ticketId = await helpdeskTicket('記事の引用');
  const make = async (title, articleId, articleVersion) =>
    (await createTemplate('agent', { scope: 'personal', title, body: '記事をご確認ください。', articleId, articleVersion })).targetId;
  const insert = async (id, visibility = 'public') =>
    json(await call(`reply-templates/${id}/insert?ticketId=${ticketId}&visibility=${visibility}`, { cookie: cookies.agent }));

  const ok = await insert(await make('公開記事', company, 1));
  assert.deepEqual([ok.citation?.articleId, ok.citation?.version, ok.citationProblem], [company, 1, null]);
  const staff = await make('担当者向け記事', staffOnly, 1);
  assert.deepEqual([(await insert(staff)).citation, (await insert(staff)).citationProblem], [null, 'requester']);
  assert.equal((await insert(staff, 'private')).citation.articleId, staffOnly, 'an internal note may cite it');
  assert.equal((await insert(await make('古い版', superseded, 1))).citationProblem, 'superseded');
  assert.equal((await insert(await make('未公開', unpublished, 1))).citationProblem, 'withdrawn');
  // An article the agent cannot read cannot be attached at all.
  assert.equal((await call('reply-templates', { method: 'POST', cookie: cookies.agent,
    body: { scope: 'personal', title: '他部署', body: 'x', articleId: otherDepartment, articleVersion: 1 } })).status, 400);
});

test('administrators review group and global templates unused for 90 days', async () => {
  const old = await createTemplate('admin', { scope: 'global', title: '古い全体の返信', body: '古い' });
  const used = await createTemplate('admin', { scope: 'global', title: '使われている全体の返信', body: '使用中' });
  const personal = await createTemplate('admin', { scope: 'personal', title: '古い個人の返信', body: '個人' });
  const longAgo = new Date(Date.now() - 120 * 86_400_000).toISOString();
  await app.db.prepare('UPDATE reply_templates SET created_at = ? WHERE id IN (?,?,?)')
    .bind(longAgo, old.targetId, used.targetId, personal.targetId).run();
  const ticketId = await helpdeskTicket('使用の記録');
  await json(await call(`tickets/${ticketId}/replies`, { method: 'POST', cookie: cookies.agent,
    body: { body: '使用中', visibility: 'private', templateId: used.targetId } }));

  assert.equal((await call('reply-templates/stale', { cookie: cookies.agent })).status, 403);
  const stale = await json(await call('reply-templates/stale', { cookie: cookies.admin }));
  const ids = stale.templates.map((template) => template.id);
  assert.equal(stale.staleDays, 90);
  assert.ok(ids.includes(old.targetId));
  assert.ok(!ids.includes(used.targetId), 'a recently used template is not stale');
  assert.ok(!ids.includes(personal.targetId), 'personal templates are not reviewed');

  await assert.rejects(app.db.prepare('DELETE FROM reply_template_uses').run(), /append-only/);
  await assert.rejects(app.db.prepare("UPDATE reply_template_uses SET used_at = 'x'").run(), /append-only/);
});
