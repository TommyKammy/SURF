import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const pc = { itemId:'pc-loan', revision:1, answers:{
  model:'Windows ノート', startDate:'2027-01-12', pickup:'東京本社', reason:'承認者だけに見せる理由',
} };
let app;
let dir;
let origin;
let requester;
let manager;
let owner;
let agent;
let admin;

before(async () => {
  dir = await mkdtemp(join(tmpdir(),'surf-catalog-test-'));
  app = await start({ persist:dir });
  origin = app.url.origin;
  [requester,manager,owner,agent,admin] = await Promise.all(
    ['requester','manager','service-owner','agent','admin'].map(login),
  );
});
after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir,{ recursive:true, force:true });
});

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status,200);
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, cookie, payload, key = crypto.randomUUID()) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) Object.assign(headers,{ origin, 'content-type':'application/json', 'idempotency-key':key });
  return fetch(origin + '/api/v1/' + path, {
    headers, method: payload === undefined ? 'GET' : 'POST', body: JSON.stringify(payload),
  });
}

async function submit(input = pc) {
  const response = await call('requests',requester,input);
  assert.equal(response.status,201,await response.clone().text());
  return (await response.json()).targetId;
}

function act(id, persona, version, decision = 'approve', key, reason = '') {
  return call('requests/' + id + '/decision',persona,{ version,decision,reason },key);
}

async function detail(id, person = requester) {
  const response = await call('requests/' + id,person);
  assert.equal(response.status,200,await response.clone().text());
  return response.json();
}

test('generates distinct trusted schemas and validates answers on the server', async () => {
  const { items } = await (await call('catalog',requester)).json();
  assert.deepEqual(items.map((item) => item.item_id),
    ['access-grant','offboarding','onboarding','pc-loan','saas-account']);
  const laptop = (await (await call('catalog/pc-loan',requester)).json()).item;
  const saas = (await (await call('catalog/saas-account',requester)).json()).item;
  assert.deepEqual(laptop.fields.map((f) => f.key),['model','startDate','pickup','reason']);
  assert.deepEqual(saas.fields.map((f) => f.key),['service','displayName','team','reason']);
  for (const answers of [
    { ...pc.answers,startDate:'2027-02-30' },
    { ...pc.answers,model:'無効' },
    { ...pc.answers,requestedBy:'another' },
    { ...pc.answers,reason:'' },
  ]) assert.equal((await call('requests',requester,{ ...pc,answers })).status,400);
  assert.equal((await call('requests',manager,pc)).status,409);
});

test('enforces ordered approvals and fulfills exactly once in the destination group', async () => {
  const [a,b] = await Promise.all([call('requests',requester,pc,'aa000000-0000-4000-8000-000000000001'),
    call('requests',requester,pc,'aa000000-0000-4000-8000-000000000001')]);
  assert.deepEqual([a.status,b.status].sort(),[200,201]);
  const [{ targetId:id }, repeat] = await Promise.all([a.json(),b.json()]);
  assert.equal(repeat.targetId,id);
  assert.equal((await call('requests/' + id,owner)).status,404);
  assert.equal((await act(id, requester, 1)).status,403);
  assert.equal((await act(id, admin, 1)).status,403);
  assert.deepEqual((await (await call('requests?mode=approval',manager)).json()).requests.map((r) => r.id),[id]);
  assert.equal((await act(id,manager,1)).status,200);
  assert.equal((await detail(id)).request.ticket,null);
  assert.equal((await detail(id,owner)).request.can_decide,true);
  assert.equal((await act(id,manager,2)).status,403);

  const key = crypto.randomUUID();
  const [last,replay] = await Promise.all([act(id,owner,2,'approve',key),act(id,owner,2,'approve',key)]);
  assert.equal(last.status,200,await last.clone().text());
  assert.equal(replay.status,200,await replay.clone().text());
  assert.deepEqual([(await last.json()).replay,(await replay.json()).replay].sort(),[false,true]);
  assert.equal((await act(id,owner,2)).status,409);
  const completed = await detail(id);
  assert.equal(completed.request.state,'approved');
  assert.equal(completed.history.length,2);
  const ticketId = completed.request.ticket.id;
  assert.equal((await detail(id,owner)).request.ticket,null);
  const { ticket } = await (await call('tickets/' + ticketId,agent)).json();
  assert.equal(ticket.group_id,'helpdesk');
  assert.equal(ticket.kind,'request');
  assert.match(ticket.description,/東京本社/);
  assert.doesNotMatch(ticket.description,/承認者だけに見せる理由/);
  assert.equal((await app.db.prepare("SELECT count(*) AS n FROM tickets WHERE title = 'PC 貸与'").first()).n,1);
  const receipts = await app.db.prepare(`SELECT detail FROM operations WHERE target_id = ? AND action = 'catalog.decision'`).bind(id).all();
  assert.ok(receipts.results.some(({ detail }) => JSON.parse(detail).workTicketId === ticketId));
  assert.ok(receipts.results.every(({ detail }) => /^[a-f0-9]{64}$/.test(JSON.parse(detail).workflowDigest)));
});

test('returns, edits and restarts from step one using the original catalog revision', async () => {
  const create = { itemId:'access-grant', revision:1, answers:{ system:'社内ポータル',access:'閲覧',reason:'確認' } };
  const id = await submit(create);
  assert.equal((await act(id,manager,1)).status,200);
  assert.equal((await act(id,owner,2,'return',undefined,'利用期間の確認')).status,200);
  await app.db.batch([
    app.db.prepare(`INSERT INTO catalog_revisions
      (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision)
      SELECT item_id,2,title,summary,fields_json,ticket_category,
      fulfillment_group_id,workflow_revision FROM catalog_revisions WHERE item_id='access-grant' AND revision=1`),
    app.db.prepare("UPDATE catalog_items SET current_revision=2 WHERE item_id='access-grant'"),
  ]);
  assert.equal((await call('requests',requester,create)).status,409);
  assert.equal((await call('requests/' + id + '/resubmit',requester,{
    version:3, answers:{ ...create.answers,endDate:'2027-01-30' },
  })).status,200);
  const resent = await detail(id);
  assert.equal(resent.request.state,'manager');
  assert.equal(resent.request.revision,1);
  assert.equal(resent.request.content_version,2);
  assert.equal(resent.history[0].content_version,1);
  assert.equal((await call('requests/' + id,owner)).status,404);
  assert.equal((await act(id,manager,4,'reject',undefined,'対象外の権限')).status,200);
  assert.equal((await detail(id)).request.state,'rejected');
  assert.equal((await detail(id)).request.ticket,null);
});

test('rolls back failed fulfillment and recovers after restart', async () => {
  const id = await submit({ itemId:'saas-account',revision:1,answers:{
    service:'Slack', displayName:'サンプル', team:'IT', reason:'業務利用',
  } });
  assert.equal((await act(id,manager,1)).status,200);
  await app.db.prepare(`CREATE TRIGGER test_fail_fulfillment BEFORE INSERT ON tickets
    WHEN NEW.title = 'SaaS アカウント発行' BEGIN SELECT RAISE(ABORT, 'injected test failure'); END`).run();
  const key = crypto.randomUUID();
  assert.equal((await act(id,owner,2,'approve',key)).status,500);
  assert.equal((await detail(id)).request.state,'owner');
  assert.equal((await detail(id)).history.length,1);
  assert.equal(await app.db.prepare('SELECT event_id FROM operations WHERE operation_id = ?').bind(key).first(),null);
  await app.db.prepare('DROP TRIGGER test_fail_fulfillment').run();

  await app.mf.dispose();
  app = await start({ persist:dir });
  origin = app.url.origin;
  assert.equal((await act(id,owner,2,'approve',key)).status,200);
  const result = await detail(id);
  assert.equal(result.request.state,'approved');
  assert.ok(result.request.ticket.id);
});

test('checks live approval assignment and serializes cancellation against fulfillment', async () => {
  const id = await submit();
  assert.equal((await act(id,manager,1)).status,200);
  await app.db.prepare("UPDATE catalog_owners SET approver_id='agent' WHERE item_id='pc-loan'").run();
  assert.equal((await act(id,owner,2)).status,404);
  assert.equal((await act(id,agent,2)).status,404);
  await app.db.prepare("UPDATE catalog_owners SET approver_id='service-owner' WHERE item_id='pc-loan'").run();
  const results = await Promise.all([act(id,owner,2),call('requests/' + id + '/cancel',requester,{ version:2 })]);
  assert.equal(results.filter(({ status }) => status === 200).length,1);
  const final = await detail(id);
  assert.ok(['approved','cancelled'].includes(final.request.state));
  assert.equal(Boolean(final.request.ticket),final.request.state === 'approved');
});

test('only admins can publish routing revisions and active approval owners stay pinned', async () => {
  assert.equal((await call('workflows',requester)).status,403);
  const { items } = await (await call('workflows',admin)).json();
  const item = items.find(i=>i.item_id === 'pc-loan');
  await submit();
  const input = { item:item.item_id, version:item.revision, owner:'agent', group:'platform' };
  assert.equal((await call('workflows',admin,input)).status,409);
  assert.equal((await call('workflows',agent,input)).status,403);
  assert.equal((await call('workflows',admin,{ ...input,owner:item.approver_id })).status,200);
  assert.equal((await call('workflows',admin,{ ...input,owner:item.approver_id })).status,409);
  const updated = (await (await call('catalog/pc-loan',requester)).json()).item;
  assert.equal(updated.revision,item.revision+1);
});

test('external catalog limits published questions and requires the owner to fill conditional fields',async t=>{
  const {drafts,itemId,path,answers,input}=await import('./draft-helpers.mjs');
  const {ok}=await import('./company-helpers.mjs');
  const s=await drafts(t);
  const view=await ok(await s.machine('catalog-items/'+itemId));
  assert.equal(view.revision,1);
  assert.deepEqual(view.fields.map(f=>f.key),['device','start','delivery']);
  assert.doesNotMatch(JSON.stringify(view),/workflow|manager|phone|subject|address|visibleWhen|contact/);
  assert.equal((await s.machine('catalog-items/pc-loan')).status,404);
  for (const answers of [{phone:'secret'},{delivery:'unknown'},{subject:'other'},{start:'bad'}])
    assert.equal((await s.machine(path,{...input,answers})).status,400);
  const id=await s.create({...input,answers:{delivery:'発送'}});
  const detail=await ok(await s.human(id));
  assert.ok(detail.missing.includes('受取先') && detail.missing.includes('連絡先'));
  assert.equal((await s.human(id,'/review',{revision:1,answers:{...answers,delivery:'発送'}})).status,400);
  assert.equal((await s.human(id,'/review',{revision:1,answers:{...answers,address:'hidden'}})).status,403);
  assert.equal(await s.count('catalog_requests',"item_id='trial-laptop'"),0);
});
