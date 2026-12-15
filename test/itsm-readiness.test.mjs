import assert from 'node:assert/strict';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';

// Every site has its own disposable Miniflare, even though all seed IDs match.
async function site(t) {
  const app = await start({ persist: false });
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  async function call(path, cookie, body, method = body ? 'POST' : 'GET') {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    if (body) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = crypto.randomUUID();
    }
    return fetch(origin + '/api/v1/' + path, { method, headers, body: JSON.stringify(body) });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const [admin, requester, agent] = await Promise.all(['admin','requester','agent'].map(login));
  return { ...app, call, admin, requester, agent };
}

async function ok(response) {
  const data = await response.json();
  assert.ok(response.ok, JSON.stringify(data));
  return data;
}

async function openTicket(s, title) {
  const { ticket } = await ok(await s.call('tickets', s.requester, {
    title, description: 'Synthetic service desk acceptance example', category:'other', impact:2, urgency:2,
  }));
  assert.equal(ticket.group_id, 'helpdesk');
  return ticket;
}

test('manager route without a manager stops before approval or work creation (baseline)', async t => {
  const s = await site(t);
  const itemId = 'missing-manager';
  const { draft } = await ok(await s.call('catalog-designer', s.admin, {
    itemId, title:'経路の確認', summary:'合成申請の承認先を確認します。',
    category:'other', fulfillmentGroupId:'helpdesk',
    fields:[{ key:'note', label:'内容', type:'text', required:true, maxLength:120 }],
    workflow:{ schema:'surf.catalog.workflow', schemaVersion:1, template:'multi', steps:[
      { key:'manager', title:'上長', kind:'manager' },
      { key:'owner', title:'責任者', kind:'fixed', approver_id:'service-owner' },
    ] },
  }));
  await ok(await s.call('catalog-designer/' + itemId + '/publish', s.admin,
    { draftVersion:draft.version, expectedRevision:0 }));
  const submit = () => s.call('requests', s.requester, { itemId, revision:1, answers:{note:'経路確認'} });
  // A successful control rules out a generally invalid form.
  const accepted = await ok(await submit());
  const { request } = await ok(await s.call('requests/' + accepted.targetId, s.requester));
  assert.equal(request.route.steps[0].approver_id, 'manager');
  await s.db.prepare("UPDATE users SET manager_id = NULL WHERE id = 'requester'").run();
  const counts = () => s.db.prepare(`SELECT
    (SELECT count(*) FROM catalog_requests) AS requests,
    (SELECT count(*) FROM tickets) AS tickets,
    (SELECT count(*) FROM delivery_events) AS events`).first();
  const before = await counts();
  const response = await submit();
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'ROUTE_UNAVAILABLE');
  assert.deepEqual(await counts(), before);
  t.diagnostic('Gap: a manual approval queue and a receipt are still required.');
});

test('unassigned resolution is currently allowed (baseline, not an acceptance criterion)', async t => {
  const s = await site(t);
  const ticket = await openTicket(s, 'Unassigned incident');
  assert.equal(ticket.assignee_id, null);
  const path = 'tickets/' + ticket.id;
  await ok(await s.call(path, s.admin, {
    version:ticket.version, status:'resolved', category:ticket.category, impact:ticket.impact,
    urgency:ticket.urgency, groupId:ticket.group_id, assigneeId:null, tags:ticket.tags,
  }, 'PATCH'));
  const current = (await ok(await s.call(path, s.admin))).ticket;
  assert.equal(current.status, 'resolved');
  assert.equal(current.assignee_id, null);
  t.diagnostic('Gap: replace this baseline with a rejection test when resolution rules are enabled.');
});

const jst = local => new Date('2026-12-' + local + '+09:00').toISOString();
async function insertIncident(s, impact, urgency, createdAt) {
  const id = crypto.randomUUID();
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,kind)
    VALUES (?,'requester','Synthetic SLA','Calendar check','other',?,?,'open','helpdesk','agent',
     '',?,?,'incident')`).bind(id,impact,urgency,createdAt,createdAt).run();
  return id;
}

test('four business-hour policies, calendar revisions, pending, resume and just-in-time reply', async t => {
  const s = await site(t);
  const settings = () => s.call('sla/settings', s.admin).then(ok);
  const sla = async id => (await ok(await s.call('tickets/' + id + '/sla', s.admin))).sla;
  const { policies, settings: calendar } = await settings();
  assert.deepEqual(calendar.business_days, [1,2,3,4,5]);
  assert.deepEqual([calendar.start,calendar.end], ['09:00','17:30']);
  const cases = [
    [1,3,3,60,240,'07T10:00:00','07T13:00:00'],
    [2,2,2,240,720,'07T13:00:00','08T12:30:00'],
    [3,1,2,480,1440,'07T17:00:00','09T16:00:00'],
    [4,1,1,1440,4320,'09T16:00:00','17T13:00:00'],
  ];
  const ids = [];
  for (const [p,i,u,firstResponseMinutes,resolutionMinutes,first,end] of cases) {
    await ok(await s.call('sla/policies/' + p, s.admin, {
      version:policies.find(row => row.priority === p).policy_revision,
      firstResponseMinutes,resolutionMinutes,
    }, 'PATCH'));
    const id = await insertIncident(s,i,u,jst('07T09:00:00'));
    ids.push(id);
    const view = await sla(id);
    assert.equal(view.priority,p);
    assert.deepEqual([view.firstResponse.dueAt,view.resolution.dueAt], [jst(first),jst(end)]);
  }
  await ok(await s.call('sla/settings',s.admin,{
    version:calendar.version, holidays:['2026-12-08'],
  },'PATCH'));
  assert.equal((await sla(ids[1])).resolution.dueAt,jst('08T12:30:00'));
  const id = await insertIncident(s,3,3,jst('07T16:30:00'));
  assert.equal((await sla(id)).resolution.dueAt,jst('09T12:00:00'));
  await s.db.prepare("UPDATE tickets SET status='pending', updated_at=? WHERE id=?")
    .bind(jst('07T16:45:00'),id).run();
  const reply = (author,at) => s.db.prepare(`INSERT INTO replies
    (id,ticket_id,author_id,visibility,body,created_at) VALUES (?,?,?,'public','reply',?)`)
    .bind(crypto.randomUUID(),id,author,jst(at)).run();
  await reply('requester','07T17:15:00');
  const resumed = await sla(id);
  assert.equal(resumed.ticketStatus,'open');
  assert.equal(resumed.paused,false);
  assert.equal(resumed.firstResponse.dueAt,jst('09T09:30:00'));
  assert.equal(resumed.resolution.dueAt,jst('09T12:30:00'));
  await reply('agent','09T09:29:59');
  assert.equal((await sla(id)).firstResponse.status,'met');
});

test('separate runtimes isolate same-name users, tickets, objects and delivery records', async t => {
  const a = await site(t);
  const b = await site(t);
  const staff = s => s.db.prepare("SELECT id,name,department FROM users WHERE id='agent'").first();
  assert.deepEqual(await staff(a),await staff(b));
  const ta = await openTicket(a, 'Site A case');
  const tb = await openTicket(b, 'Site B case');
  for (const [here,there,own,other] of [[a,b,ta,tb],[b,a,tb,ta]]) {
    assert.equal((await here.call('me',there.admin)).status,401);
    for (const user of [here.requester,here.agent,here.admin]) {
      assert.equal((await here.call('tickets/' + own.id,user)).status,200);
      assert.equal((await here.call('tickets/' + other.id,user)).status,404);
      const list = await ok(await here.call('tickets?q=' + encodeURIComponent(other.title),user));
      assert.equal(list.tickets.length,0);
    }
    await ok(await here.call('deliveries/process',here.admin,{limit:100}));
    const messages = (await here.db.prepare(`SELECT target_id,recipient_user_id FROM delivery_messages
      WHERE target_id IN (?,?) AND status='delivered'`).bind(own.id,other.id).all()).results;
    assert.ok(messages.some(m => m.recipient_user_id === 'agent'));
    assert.ok(messages.every(m => m.target_id === own.id));
    const bucket = await here.mf.getR2Bucket('ATTACHMENTS');
    await bucket.put('same-object-key',own.id);
  }
  for (const [s,own] of [[a,ta],[b,tb]]) {
    const bucket = await s.mf.getR2Bucket('ATTACHMENTS');
    assert.equal(await (await bucket.get('same-object-key')).text(),own.id);
  }
});
