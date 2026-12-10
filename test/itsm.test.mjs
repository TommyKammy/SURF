import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const vpnTicket = 'c0000000-0000-4000-8000-000000000001';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';
const staffArticle = 'b0000000-0000-4000-8000-000000000004';
const departmentArticle = 'b0000000-0000-4000-8000-000000000003';
let app;
let origin;
let requester;
let agent;
let admin;

before(async () => {
  app = await start();
  origin = app.url.origin;
  [requester, agent, admin] = await Promise.all(['requester','agent','admin'].map((persona) => login(persona)));
});
after(async () => app?.mf.dispose());

function call(path, { cookie, body, method = 'GET', operation, from = origin, headers: extra = {} } = {}) {
  const headers = { origin: from, ...extra };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function login(persona, cookie) {
  const response = await call('local/login', { method:'POST', body:{ persona }, cookie });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

function mutate(path, cookie, body, { method = 'POST', operation = crypto.randomUUID() } = {}) {
  return call(path, { cookie, body, method, operation });
}

test('serves the app on loopback and checks authentication and origin', async () => {
  const page = await fetch(origin);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await page.text(), /lang="ja"/);
  assert.equal((await call('me', { headers:{ 'cf-access-jwt-assertion':'test' } })).status, 401);
  assert.equal((await call('local/login', { method:'POST', from:'http://example.test', body:{ persona:'admin' } })).status, 403);
  assert.equal((await app.mf.dispatchFetch('http://external.test/api/v1/me')).status, 421);
  const local = await login('requester');
  const replacement = await login('platform-agent', local);
  assert.equal((await call('me',{ cookie:local })).status, 401);
  assert.equal((await call('me',{ cookie:replacement })).status, 200);
});

test('scopes list, detail, notes, mutation and reports consistently', async () => {
  const list = await (await call('tickets',{ cookie:requester })).json();
  assert.equal(list.tickets.length, 3);
  assert.equal((await (await call('reports',{ cookie:requester })).json()).counts.total, 3);
  assert.equal((await (await call('tickets?q=REQ-0002&kind=request',{ cookie:requester })).json()).tickets.length, 1);
  const mine = await (await call('tickets/' + vpnTicket,{ cookie:requester })).json();
  assert.deepEqual(mine.replies.map((reply) => reply.visibility), ['public']);
  assert.equal((await call('tickets/' + platformTicket,{ cookie:agent })).status, 404);
  assert.equal((await mutate('tickets/' + vpnTicket + '/replies',requester,{ body:'denied',visibility:'private' })).status, 403);
  assert.equal((await call('audit',{ cookie:agent })).status, 403);
  await app.db.prepare("DELETE FROM memberships WHERE user_id = 'agent' AND group_id = 'helpdesk'").run();
  assert.equal((await call('tickets/' + vpnTicket,{ cookie:agent })).status, 404);
  await app.db.prepare("INSERT INTO memberships VALUES ('agent','helpdesk')").run();
});

test('applies a logical submission once and rolls back audit on failed writes', async () => {
  const body = { title:'新しい依頼', description:'動作を確認します。', category:'other', kind:'request', impact:3, urgency:3 };
  const operation = crypto.randomUUID();
  const [a,b] = await Promise.all([mutate('tickets',requester,body,{ operation }),mutate('tickets',requester,body,{ operation })]);
  assert.deepEqual([a.status,b.status].sort(),[200,201]);
  const [first,second] = await Promise.all([a.json(),b.json()]);
  assert.equal(first.targetId,second.targetId);
  assert.equal(first.ticket.priority,1);
  assert.equal(first.ticket.kind,'request');
  assert.equal((await mutate('tickets',requester,{ ...body,title:'別の依頼' },{ operation })).status,409);
  assert.equal((await mutate('tickets',requester,{ ...body,role:'admin' })).status,400);

  const fault = crypto.randomUUID();
  await app.db.prepare(`CREATE TRIGGER test_abort_ticket BEFORE INSERT ON tickets
    WHEN NEW.title = 'rollback test' BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
  assert.equal((await mutate('tickets',requester,{ ...body,title:'rollback test' },{ operation:fault })).status,500);
  assert.equal(await app.db.prepare('SELECT event_id FROM operations WHERE operation_id = ?').bind(fault).first(), null);
  assert.equal(await app.db.prepare("SELECT id FROM tickets WHERE title = 'rollback test'").first(), null);
});

test('enforces one-writer ticket versions and keeps note timing private', async () => {
  const path = 'tickets/' + vpnTicket;
  const before = (await (await call(path,{ cookie:requester })).json()).ticket;
  assert.equal((await mutate(path + '/replies',agent,{ body:'担当者向けメモ',visibility:'private' })).status,201);
  const after = await (await call(path,{ cookie:requester })).json();
  assert.equal(after.ticket.version,before.version);
  assert.equal(after.ticket.updated_at,before.updated_at);
  assert.equal(after.replies.some((reply) => reply.body === '担当者向けメモ'),false);

  const changes = { version:before.version, status:'resolved', category:'network', impact:2, urgency:3, groupId:'helpdesk', assigneeId:'agent', tags:'VPN' };
  const [a,b] = await Promise.all([
    mutate(path,agent,changes,{ method:'PATCH' }),
    mutate(path,agent,{ ...changes,status:'pending' },{ method:'PATCH' }),
  ]);
  assert.deepEqual([a.status,b.status].sort(),[200,409]);
  assert.equal((await mutate(path,requester,changes,{ method:'PATCH' })).status,403);
  const audit = await (await call('audit',{ cookie:admin })).json();
  assert.equal(audit.events.filter((event) => event.target_id === vpnTicket && event.action === 'ticket.update').length, 1);
  await assert.rejects(() => app.db.prepare('DELETE FROM operations').run(), /Append-only/);
});

test('search and suggestions respect published version and audience', async () => {
  assert.equal((await call('articles/' + staffArticle,{ cookie:requester })).status,404);
  assert.equal((await call('articles/' + departmentArticle,{ cookie:agent })).status,404);
  assert.equal((await call('articles/' + departmentArticle,{ cookie:requester })).status,200);
  assert.equal((await (await call('articles?mode=suggest&q=' + encodeURIComponent('トリアージ'),{ cookie:requester })).json()).articles.length,0);
  const input = { title:'記事テスト', category:'IT/手順', body:'初版本文', visibility:'company', department:'', publication:'publish' };
  const response = await mutate('articles',admin,input);
  assert.equal(response.status,201);
  const { targetId } = await response.json();
  const path = 'articles/' + targetId;
  assert.equal((await mutate(path,admin,{ ...input,version:1, body:'限定公開の下書き', visibility:'staff', publication:'draft' },{ method:'PATCH' })).status,200);
  assert.equal((await (await call(path,{ cookie:requester })).json()).article.body,'初版本文');
  assert.equal((await mutate(path + '/feedback',requester,{ version:1,helpful:true })).status,200);
  const edit = await (await call(path + '?mode=edit&version=1',{ cookie:admin })).json();
  assert.equal(edit.revisions.length,2);
  assert.equal(edit.article.current_version,2);
  assert.equal((await mutate(path,admin,{ ...input,version:2, visibility:'staff' },{ method:'PATCH' })).status,200);
  assert.equal((await call(path,{ cookie:requester })).status,404);
  assert.equal((await call(path,{ cookie:agent })).status,200);
});
