// Requester home (UI refinement F).
//
// GET /home/portal gives the requester's own requests as next steps. A
// pending ticket whose latest public reply is from staff is waiting on the
// requester and quotes the latest staff question; private memos and support group names
// never reach the requester. Answering from the home is an ordinary public
// reply, so it reaches the assignee's inbox as an unread item.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';
import { portal } from '../public/views/portal.js';
import { ticketPanel } from '../public/views/tickets.js';

let app;
let origin;
const cookies = {};
const waitingId = 'c8000000-0000-4000-8000-000000000001';
const otherId = 'c8000000-0000-4000-8000-000000000002';

before(async () => {
  app = await start();
  origin = app.url.origin;
  for (const persona of ['agent', 'requester']) cookies[persona] = await login(persona);
  const now = new Date().toISOString();
  for (const [id, requester, title] of [[waitingId, 'requester', '回答待ちの依頼'], [otherId, 'agent', '他人の依頼']]) {
    await app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
       tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, requester, title, '依頼者ホームの試験です。', 'other', 2, 2, 'open', 'helpdesk', 'agent', '', now, now, null, 'incident',
    ).run();
  }
});

after(async () => app?.mf.dispose());

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200, persona);
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, { cookie, body, method = 'GET' } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET') headers['idempotency-key'] = crypto.randomUUID();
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

async function agentInboxItem() {
  const inbox = await json(await call('inbox?limit=200', { cookie: cookies.agent }));
  return inbox.items.find((item) => item.type === 'ticket' && item.targetId === waitingId);
}

test('a staff question on a pending ticket puts it first, waiting on the requester', async () => {
  await json(await call(`tickets/${waitingId}/replies`, { method: 'POST', cookie: cookies.agent,
    body: { body: '内部メモ：ネットワーク班に確認中', visibility: 'private' } }));
  await json(await call(`tickets/${waitingId}/replies`, { method: 'POST', cookie: cookies.agent,
    body: { body: '接続先の拠点名を教えてください。', visibility: 'public' } }));
  const current = (await json(await call(`tickets/${waitingId}`, { cookie: cookies.agent }))).ticket;
  await json(await call(`tickets/${waitingId}`, { method: 'PATCH', cookie: cookies.agent, body: {
    version: current.version, status: 'pending', category: current.category, impact: Number(current.impact),
    urgency: Number(current.urgency), groupId: current.group_id, assigneeId: current.assignee_id, tags: current.tags } }));

  const response = await call('home/portal', { cookie: cookies.requester });
  const text = await response.clone().text();
  const data = await json(response);
  assert.equal(data.items[0].id, waitingId);
  assert.equal(data.items[0].waiting, true);
  assert.deepEqual(data.items[0].next, { step: 'answer', from: '青木 直樹', question: '接続先の拠点名を教えてください。' });
  assert.equal(data.waiting, data.items.filter((item) => item.waiting).length);
  assert.equal(data.items.some((item) => item.id === otherId), false);
  assert.doesNotMatch(text, /内部メモ|IT ヘルプデスク|group/);
  assert.ok(data.articles.length <= 4 && data.services.length <= 3);
});

test('answering from the home reaches the assignee inbox as unread', async () => {
  const before = await agentInboxItem();
  assert.ok(before);
  await json(await call('inbox/read', { method: 'POST', cookie: cookies.agent, body: {
    targetType: 'ticket', targetId: waitingId, targetVersion: before.version, eventKey: before.eventKey } }));
  assert.equal((await agentInboxItem()).unread, false);

  await json(await call(`tickets/${waitingId}/replies`, { method: 'POST', cookie: cookies.requester,
    body: { body: '本社 3F です。', visibility: 'public' } }));
  assert.equal((await agentInboxItem()).unread, true);

  const data = await json(await call('home/portal', { cookie: cookies.requester }));
  const item = data.items.find((entry) => entry.id === waitingId);
  assert.equal(item.waiting, false);
  // The requester's reply reopens the pending ticket, so it is back with staff.
  assert.equal(item.status, 'open');
  assert.deepEqual(item.next, { step: 'working', from: '青木 直樹' });
});

test('the requester home shows next steps and progress, highlighting what waits on the requester', async () => {
  const html = await portal({
    waiting: 1, total: 3,
    items: [
      { type: 'ticket', id: 'a', number: 2, kind: 'request', title: 'アカウント発行', status: 'pending', link: '#tickets?id=a',
        waiting: true, next: { step: 'answer', from: '青木 直樹', question: '入社日を<教えて>ください。' } },
      { type: 'request', id: 'r', number: 'REQ-1', kind: 'catalog', title: 'SaaS', status: 'manager', link: '#requests?id=r',
        waiting: false, next: { step: 'manager', from: '井上 彩', stage: null } },
      { type: 'ticket', id: 'b', number: 1, kind: 'incident', title: 'VPN', status: 'open', link: '#tickets?id=b',
        waiting: false, next: { step: 'working', from: '青木 直樹' } },
    ],
    articles: [{ id: 'k', title: 'VPN の手順', category: 'ネットワーク' }],
    services: [{ item_id: 'pc', title: 'PC 貸与', summary: '業務用 PC' }],
  });
  assert.match(html, /<form id="portal-search" role="search">/);
  assert.match(html, /data-action="new-ticket"/);
  assert.match(html, /1 件があなたの回答を待っています/);
  assert.equal(html.match(/class="portal-request is-waiting"/g).length, 1);
  assert.match(html, /<b>青木 直樹からの質問<\/b>「入社日を&lt;教えて&gt;ください。」/);
  assert.match(html, /data-action="portal-answer" data-id="a"/);
  assert.match(html, /上長 井上 彩の承認を待っています。/);
  assert.match(html, /<li aria-current="step">上長承認<\/li>/);
  assert.match(html, /青木 直樹が対応しています。/);
  assert.match(html, /href="#catalog\?id=pc"/);
  assert.doesNotMatch(html, /dashboard-grid|metric/);
  assert.doesNotMatch(html, /portal-outages/);
});

test('the requester home shows published outages with a report button or a link to the report', async () => {
  const base = { waiting: 0, total: 0, items: [], articles: [], services: [] };
  const html = await portal({ ...base, outages: [
    { id: 'o1', title: 'メール<障害>', status: 'identified', symptoms: '送れない', workaround: 'Web 版を使う',
      latest: { body: '復旧作業中です。', postedAt: '2026-12-12T01:00:00Z' }, reportedTicketId: null },
    { id: 'o2', title: 'VPN', status: 'investigating', symptoms: '接続できない', workaround: '', latest: null, reportedTicketId: 't9' },
    { id: 'o3', title: 'プリンター', status: 'resolved', symptoms: '', workaround: '再起動', latest: { body: '復旧しました。' }, reportedTicketId: null },
  ] });
  assert.equal(html.match(/class="card padded outage-banner/g).length, 3);
  assert.match(html, /メール&lt;障害&gt;/);
  assert.match(html, /<p>復旧作業中です。<\/p>/);
  assert.match(html, /<strong>回避策<\/strong>：Web 版を使う/);
  assert.match(html, /data-action="outage-report" data-id="o1"/);
  assert.match(html, /<p>接続できない<\/p>/);
  assert.match(html, /href="#tickets\?id=t9">報告済み/);
  assert.doesNotMatch(html, /data-id="o2"|data-id="o3"/);
  assert.doesNotMatch(html, /再起動/);
  assert.match(html, /outage-banner done/);
});

test('guide titles and subtree counts reflect only published articles the requester can open', async () => {
  const cookie = await login('admin');
  async function add(title, category, visibility = 'company', publication = 'publish') {
    const body = { title, category, visibility, publication, body: '本文' };
    if (visibility === 'department') body.department = '別の部署';
    await json(await call('articles', { cookie, method: 'POST', body }));
  }
  await add('公開の手順', '備品');
  await add('貸出の手順', '備品/貸出');
  await add('非公開の資料', '備品', 'staff');
  await add('別部署の資料', '備品/貸出', 'department');
  await add('未公開の資料', '備品/修理', 'company', 'draft');
  await add('非公開の分類', '内部専用', 'staff');
  const viewer = { cookie: cookies.requester };
  const { topics } = await json(await call('home/portal', viewer));
  assert.equal(topics.length, 3);
  assert.doesNotMatch(JSON.stringify(topics), /非公開|別部署|未公開|内部専用|修理/);
  assert.deepEqual(topics.find(t => t.category === '備品'), { category: '備品', title: '公開の手順', total: 2 });
  for (const { category, total } of topics) {
    const { articles } = await json(await call('articles?' + new URLSearchParams({ category }), viewer));
    assert.equal(articles.length, total);
  }
});

test('the requester ticket detail does not name the support group', () => {
  const ticket = {
    id: waitingId, number: 9, kind: 'incident', title: 'T', status: 'open', priority: 2, category: 'other',
    group_name: 'IT ヘルプデスク', requester: '佐藤 美咲', requester_id: 'requester', assignee: '青木 直樹',
    description: '本文', created_at: '2026-12-11T00:00:00.000Z', labels: [], can_manage: false, can_accept: false,
  };
  assert.doesNotMatch(ticketPanel(ticket, [], false, { id: 'requester', role: 'requester' }, {}), /IT ヘルプデスク/);
  assert.match(ticketPanel({ ...ticket, can_manage: true }, [], false, { id: 'agent', role: 'agent' }, {}), /IT ヘルプデスク/);
});
