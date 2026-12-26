// Ticket automation rules (SMB operations automation, item 1).
//
// Rules are a versioned, ordered set: a draft is saved, tried read-only and
// published as an immutable revision. Published rules run in the same D1
// batch as the ticket create/update (or the scheduled idle scan) and leave an
// append-only run record per applied rule.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

let app;
let origin;
const cookies = {};

before(async () => {
  app = await start();
  origin = app.url.origin;
  // Two more helpdesk agents so round robin and "fewest open" have a choice.
  await app.db.batch([
    app.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES
      ('agent-b','urn:surf:local','agent-b','B 担当','agent','IT'),
      ('agent-c','urn:surf:local','agent-c','C 担当','agent','IT')`),
    app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('agent-b','helpdesk'),('agent-c','helpdesk')`),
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

function rule(name, trigger, conditions, actions, extra = {}) {
  return { id: crypto.randomUUID(), name, enabled: true, trigger, stop: false, conditions, actions, ...extra };
}

async function publish(rules) {
  const current = await json(await call('automation', { cookie: cookies.admin }));
  const saved = await json(await call('automation/draft', {
    method: 'PUT', cookie: cookies.admin, body: { version: current.draft.version, rules },
  }));
  return json(await call('automation/publish', {
    method: 'POST', cookie: cookies.admin, body: { draftVersion: saved.draft.version },
  }));
}

async function create(title, { category = 'other', description = '自動化の試験です。', impact = 1, urgency = 1 } = {}) {
  const result = await json(await call('tickets', {
    method: 'POST', cookie: cookies.requester,
    body: { title, description, category, impact, urgency },
  }));
  return result.targetId;
}

const ticket = (id) => app.db.prepare('SELECT * FROM tickets WHERE id = ?').bind(id).first();
const runs = (id) => app.db.prepare('SELECT * FROM automation_runs WHERE ticket_id = ? ORDER BY created_at')
  .bind(id).all().then((result) => result.results);

test('only administrators read, save and publish rules, and invalid rules are refused', async () => {
  for (const persona of ['agent', 'requester']) {
    assert.equal((await call('automation', { cookie: cookies[persona] })).status, 403, persona);
    assert.equal((await call('automation/publish', {
      method: 'POST', cookie: cookies[persona], body: { draftVersion: 1 },
    })).status, 403, persona);
  }
  const current = await json(await call('automation', { cookie: cookies.admin }));
  const bad = [
    [rule('グループなし', 'ticket.created', {}, { groupId: 'no-such-group' }), '担当グループ'],
    [rule('処理なし', 'ticket.created', {}, {}), '処理を1つ以上'],
    [rule('時間なし', 'ticket.idle', {}, { priority: 2 }), '時間'],
    [rule('起票で状態', 'ticket.created', { statuses: ['open'] }, { priority: 2 }), '状態'],
    [rule('所属外の担当者', 'ticket.created', {}, { groupId: 'platform', assign: 'fixed', assigneeId: 'agent' }), '所属'],
  ];
  for (const [entry, message] of bad) {
    const response = await call('automation/draft', {
      method: 'PUT', cookie: cookies.admin, body: { version: current.draft.version, rules: [entry] },
    });
    assert.equal(response.status, 400, entry.name);
    assert.match((await response.json()).message, new RegExp(message), entry.name);
  }
  const stale = await call('automation/draft', {
    method: 'PUT', cookie: cookies.admin, body: { version: current.draft.version + 5, rules: [] },
  });
  assert.equal(stale.status, 409);
});

test('a created ticket is routed, prioritised, labelled and recorded in the same batch', async () => {
  const published = await publish([
    rule('VPN は基盤へ', 'ticket.created', { keywords: ['vpn'] },
      { groupId: 'platform', priority: 2, labelIds: ['network'], note: 'VPN の切り分け手順を確認' }),
  ]);
  const id = await create('VPN に接続できない', { category: 'network' });
  const row = await ticket(id);
  assert.equal(row.group_id, 'platform');
  assert.equal(row.priority, 2);
  const sla = await app.db.prepare('SELECT priority,first_response_minutes FROM ticket_sla WHERE ticket_id = ?')
    .bind(id).first();
  assert.equal(sla.priority, 2, 'a priority set at intake moves the SLA targets with it');
  const label = await app.db.prepare('SELECT assigned_by FROM ticket_label_links WHERE ticket_id = ? AND label_id = ?')
    .bind(id, 'network').first();
  assert.ok(label);
  assert.equal(label.assigned_by, null);
  const [run] = await runs(id);
  assert.equal(run.revision, published.revision);
  assert.equal(run.trigger, 'ticket.created');
  assert.equal(run.note, 'VPN の切り分け手順を確認');
  const result = await app.db.prepare('SELECT * FROM automation_run_results WHERE run_id = ?').bind(run.id).first();
  assert.equal(result.group_id, 'platform');
  const op = await app.db.prepare('SELECT action FROM operations WHERE event_id = ?').bind(run.event_id).first();
  assert.equal(op.action, 'ticket.create');

  const other = await create('プリンターの紙詰まり', { category: 'device' });
  assert.equal((await ticket(other)).group_id, 'helpdesk');
  assert.equal((await runs(other)).length, 0);

  const audit = await json(await call('audit', { cookie: cookies.admin }));
  const event = audit.events.find((entry) => entry.event_id === run.id);
  assert.equal(event.action, 'automation.apply');
  assert.equal(event.actor, '自動化');
  assert.equal(event.target_link, `#tickets?id=${id}`);
  assert.equal(JSON.parse(event.detail).revision, published.revision);

  // Staff of the ticket's group see its runs; others do not.
  const seen = await json(await call(`tickets/${id}/automation`, { cookie: cookies['platform-agent'] }));
  assert.equal(seen.runs.length, 1);
  assert.equal(seen.runs[0].group_name !== undefined, true);
  assert.equal((await call(`tickets/${id}/automation`, { cookie: cookies.requester })).status, 404);
  assert.equal((await call(`tickets/${id}/automation`, { cookie: cookies.agent })).status, 404);
});

test('round robin gives eight concurrent tickets to the active members without duplicates', async () => {
  await publish([
    rule('端末は順番に', 'ticket.created', { categories: ['device'] }, { assign: 'round_robin' }, { stop: true }),
  ]);
  const ids = await Promise.all(Array.from({ length: 8 }, (_, index) =>
    create(`端末の不具合 ${index}`, { category: 'device' })));
  const assignees = await Promise.all(ids.map(async (id) => (await ticket(id)).assignee_id));
  assert.ok(assignees.every((id) => ['agent', 'agent-b', 'agent-c'].includes(id)), assignees.join(','));
  const counts = Object.values(Object.groupBy(assignees, (id) => id)).map((list) => list.length).sort();
  assert.deepEqual(counts, [2, 3, 3]);

  // A deactivated member is skipped, and so is one removed from the group.
  await app.db.prepare(`UPDATE users SET active = 0 WHERE id = 'agent-c'`).run();
  await app.db.prepare(`DELETE FROM memberships WHERE user_id = 'agent-b' AND group_id = 'helpdesk'`).run();
  const later = await Promise.all(Array.from({ length: 3 }, (_, index) =>
    create(`端末の追加 ${index}`, { category: 'device' })));
  for (const id of later) assert.equal((await ticket(id)).assignee_id, 'agent');
  await app.db.prepare(`UPDATE users SET active = 1 WHERE id = 'agent-c'`).run();
  await app.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('agent-b','helpdesk')`).run();
});

test('stop ends processing, update rules run once per update and never re-trigger', async () => {
  await publish([
    rule('ソフトは P3', 'ticket.created', { categories: ['software'] }, { priority: 3 }, { stop: true }),
    rule('ここまで来ない', 'ticket.created', { categories: ['software'] }, { labelIds: ['device'] }),
    rule('保留はラベル', 'ticket.updated', { statuses: ['pending'] }, { labelIds: ['access'] }),
    rule('ラベル後も一度だけ', 'ticket.updated', { statuses: ['pending'] }, { priority: 1 }),
  ]);
  const id = await create('ソフトの更新', { category: 'software' });
  const created = await runs(id);
  assert.deepEqual(created.map((run) => run.rule_name), ['ソフトは P3']);
  assert.equal((await ticket(id)).priority, 3);

  const before = await ticket(id);
  const updated = await json(await call(`tickets/${id}`, {
    method: 'PATCH', cookie: cookies.agent,
    body: { version: before.version, status: 'pending', category: 'software', impact: before.impact,
      urgency: before.urgency, groupId: 'helpdesk', assigneeId: 'agent', tags: '' },
  }));
  const after = await runs(id);
  const fromUpdate = after.filter((run) => run.trigger === 'ticket.updated');
  assert.deepEqual(fromUpdate.map((run) => run.rule_name).sort(), ['ラベル後も一度だけ', '保留はラベル']);
  const applied = (await json(await call('audit', { cookie: cookies.admin }))).events
    .filter((event) => event.action === 'automation.apply' && event.target_id === id);
  assert.equal(applied.length, after.length);
  for (const event of applied) {
    const detail = JSON.parse(event.detail);
    assert.ok(after.some((run) => run.rule_id === detail.ruleId && run.revision === detail.revision));
    assert.equal(after.some((run) => event.detail.includes(run.rule_name)), false);
  }
  assert.ok(fromUpdate.every((run) => run.event_id === fromUpdate[0].event_id));
  const op = await app.db.prepare('SELECT operation_id FROM operations WHERE event_id = ?')
    .bind(fromUpdate[0].event_id).first();
  assert.equal(op.operation_id, updated.operationId);
  const row = await ticket(id);
  assert.equal(row.priority, 1);
  const sla = await app.db.prepare('SELECT priority FROM ticket_sla WHERE ticket_id = ?').bind(id).first();
  assert.equal(sla.priority, 3, 'a later priority change keeps the creation-time SLA');
  assert.equal(row.version, before.version + 2, 'the update and one automation write');
});

test('an idle rule applies once per idle period, keeps the idle clock and writes nothing when idle', async () => {
  await publish([
    rule('放置の未割当', 'ticket.idle', { assigned: 'unassigned', idleMinutes: 60, categories: ['account'] },
      { assign: 'least_open', labelIds: ['access'], note: '1時間更新なし' }),
  ]);
  const id = await create('アカウントの権限', { category: 'account' });
  const old = new Date(Date.now() - 2 * 3600_000).toISOString();
  await app.db.prepare('UPDATE tickets SET updated_at = ?, assignee_id = NULL WHERE id = ?').bind(old, id).run();

  const first = await json(await call('automation/scan', { method: 'POST', cookie: cookies.admin, body: { automatic: true } }));
  assert.ok(first.applied >= 1);
  const row = await ticket(id);
  const members = (await app.db.prepare('SELECT user_id FROM memberships WHERE group_id = ?')
    .bind(row.group_id).all()).results.map((member) => member.user_id);
  assert.ok(row.assignee_id && members.includes(row.assignee_id), `${row.group_id}: ${row.assignee_id}`);
  assert.equal(row.updated_at, old, 'the idle clock is not reset by automation');
  assert.equal((await runs(id)).length, 1);

  // Same idle period: nothing to do, and an automatic tick leaves no audit row.
  const operations = await app.db.prepare(`SELECT count(*) AS n FROM operations WHERE action = 'automation.scan'`).first();
  const second = await json(await call('automation/scan', { method: 'POST', cookie: cookies.admin, body: { automatic: true } }));
  assert.equal(second.operationId, null);
  assert.equal((await app.db.prepare(`SELECT count(*) AS n FROM operations WHERE action = 'automation.scan'`).first()).n,
    operations.n);

  // A new idle period (the ticket was updated, then left again) applies again.
  const older = new Date(Date.now() - 3 * 3600_000).toISOString();
  await app.db.prepare('UPDATE tickets SET updated_at = ?, assignee_id = NULL WHERE id = ?').bind(older, id).run();
  await json(await call('automation/scan', { method: 'POST', cookie: cookies.admin, body: { automatic: true } }));
  assert.equal((await runs(id)).length, 2);

  assert.equal((await call('automation/scan', { method: 'POST', cookie: cookies.agent, body: {} })).status, 403);
});

test('a trial shows matching tickets without writing anything', async () => {
  const current = await json(await call('automation', { cookie: cookies.admin }));
  await json(await call('automation/draft', {
    method: 'PUT', cookie: cookies.admin, body: {
      version: current.draft.version,
      rules: [rule('端末の試行', 'ticket.created', { categories: ['device'] }, { priority: 1 })],
    },
  }));
  const before = await app.db.prepare('SELECT count(*) AS n FROM automation_runs').first();
  const versions = await app.db.prepare('SELECT sum(version) AS n FROM tickets').first();
  const trial = await json(await call('automation/preview', { cookie: cookies.admin }));
  assert.equal(trial.source, 'draft');
  assert.ok(trial.rules[0].matched > 0);
  const matched = trial.tickets.filter((entry) => entry.rules.length);
  assert.ok(matched.length > 0);
  assert.ok(matched.every((entry) => entry.rules[0].name === '端末の試行'));
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM automation_runs').first()).n, before.n);
  assert.equal((await app.db.prepare('SELECT sum(version) AS n FROM tickets').first()).n, versions.n);
  assert.equal((await call('automation/preview', { cookie: cookies.agent })).status, 403);

  const published = await json(await call('automation', { cookie: cookies.admin }));
  assert.equal(published.draft.changed, true);
  assert.notEqual(published.published.rules[0].name, '端末の試行', 'saving a draft does not change the published set');
});

test('an unchanged draft cannot be published twice and revisions are append-only', async () => {
  const data = await json(await call('automation', { cookie: cookies.admin }));
  await json(await call('automation/publish', {
    method: 'POST', cookie: cookies.admin, body: { draftVersion: data.draft.version },
  }));
  const again = await call('automation/publish', {
    method: 'POST', cookie: cookies.admin, body: { draftVersion: data.draft.version },
  });
  assert.equal(again.status, 400);
  await assert.rejects(app.db.prepare('UPDATE automation_revisions SET rules = ? WHERE revision = 1').bind('[]').run());
  await assert.rejects(app.db.prepare('DELETE FROM automation_runs').run());
});

const proposalProfile = (db, tid) => db.prepare(`SELECT t.priority,t.group_id,t.assignee_id,t.requester_id,t.kind,t.status,
  i.state,COALESCE(i.impact,t.impact) impact,COALESCE(i.urgency,t.urgency) urgency,
  s.priority sla,s.first_response_minutes,s.resolution_minutes FROM tickets t
  JOIN surf_incidents i ON t.id=i.ticket_id JOIN ticket_sla s ON s.ticket_id=t.id WHERE t.id=?`).bind(tid).first();

async function assertSlaPromoted(db, profile, expectedPriority = 2, initialPriority = 3) {
  const expected = await db.prepare(
    'SELECT first_response_minutes,resolution_minutes FROM sla_policies WHERE priority=?',
  ).bind(expectedPriority).first();
  const initial = await db.prepare(
    'SELECT first_response_minutes,resolution_minutes FROM sla_policies WHERE priority=?',
  ).bind(initialPriority).first();
  assert.ok(expected && initial);
  assert.notDeepEqual(expected, initial);
  assert.equal(profile.priority, expectedPriority);
  assert.equal(profile.sla, expectedPriority);
  assert.equal(profile.first_response_minutes, expected.first_response_minutes);
  assert.equal(profile.resolution_minutes, expected.resolution_minutes);
  assert.equal(profile.impact, 2);
  assert.equal(profile.urgency, 2);
}

async function publishVpnRule(s, admin) {
  const current = await json(await s.call('automation', admin));
  const saved = await json(await s.call('automation/draft', admin, {
    version: current.draft.version,
    rules: [rule('VPN', 'ticket.created', { keywords: ['vpn'] }, { groupId: 'helpdesk', assign: 'fixed', assigneeId: 'agent', priority: 2 })],
  }, 'PUT'));
  await json(await s.call('automation/publish', admin, { draftVersion: saved.draft.version }));
}

test('proposal acceptance uses the portal routing, assignment, priority and SLA exactly once',async t=>{
  const {setup,example}=await import('./proposal-helpers.mjs');
  const s=await setup(t);
  const agent=await s.login('agent'),admin=await s.login('admin');
  // Start below P2 (1*2 -> P3) so the VPN rule visibly promotes priority and SLA to P2.
  const proposal={...example,impact:1,urgency:2};
  const id=await s.propose(proposal);
  const stale=await s.review(id,agent);
  await publishVpnRule(s,admin);
  assert.equal((await s.decide(stale,agent)).status,409);
  const {externalRef,...input}=proposal;
  const normal=await json(await s.call('tickets',agent,input));
  const reviewed=await s.review(id,agent);
  assert.equal(reviewed.related[0]?.id,normal.targetId);
  const via=await json(await s.decide(reviewed,agent));
  const actual=await proposalProfile(s.db,via.targetId);
  assert.deepEqual(actual,await proposalProfile(s.db,normal.targetId));
  assert.equal(actual.assignee_id,'agent');
  await assertSlaPromoted(s.db,actual);
  assert.equal((await s.propose(proposal)),id);
  assert.equal(await s.count('automation_runs','ticket_id=?',via.targetId),1);
  assert.equal(await s.count('delivery_events',"aggregate_id=? AND event_type='ticket.created'",via.targetId),1);
  assert.equal((await json(await s.machine('/'+id))).incidentId,via.targetId);
});

test('proposal acceptance rejects a stale review after an intervening matching ticket and allows only the re-reviewer once',async t=>{
  const {setup,example}=await import('./proposal-helpers.mjs');
  const s=await setup(t);
  const agent=await s.login('agent'),admin=await s.login('admin'),requester=await s.login('requester');
  await publishVpnRule(s,admin);
  const proposal={...example,impact:1,urgency:2};
  const id=await s.propose(proposal);
  const agentStale=await s.review(id,agent);
  const adminStale=await s.review(id,admin);
  assert.ok(!agentStale.related.some(r=>r.sameTitle));
  const {externalRef,...input}=proposal;
  const intervening=await json(await s.call('tickets',requester,{...input,title:'  vpn connection  '}));
  const ticketsBefore=await s.count('tickets');
  const runsBefore=await s.count('automation_runs');
  const noticesBefore=await s.count('delivery_events',"event_type='ticket.created'");
  assert.equal((await s.decide(agentStale,agent)).status,409);
  assert.equal((await s.decide(adminStale,admin)).status,409);
  assert.equal(await s.count('tickets'),ticketsBefore);
  assert.equal(await s.count('surf_case_links'),0);
  assert.equal(await s.count('automation_runs'),runsBefore);
  assert.equal(await s.count('delivery_events',"event_type='ticket.created'"),noticesBefore);
  assert.equal((await json(await s.machine('/'+id))).incidentId ?? null,null);
  const renewed=await s.review(id,agent);
  assert.equal(renewed.related[0]?.id,intervening.targetId);
  assert.equal(renewed.related[0]?.sameTitle,1);
  assert.equal(renewed.related[0]?.sameRequester,0);
  // Neither reviewer can reuse a stale review, and another staff member cannot use agent's fresh review.
  assert.equal((await s.decide(agentStale,agent)).status,409);
  assert.equal((await s.decide(adminStale,admin)).status,409);
  assert.equal((await s.decide(renewed,admin)).status,409);
  assert.equal(await s.count('tickets'),ticketsBefore);
  assert.equal(await s.count('surf_case_links'),0);
  // Concurrent retries with the same fresh review must create at most one ticket.
  const race=await Promise.all([s.decide(renewed,agent),s.decide(renewed,agent)]);
  assert.equal(race.filter(r=>r.status===201).length,1);
  assert.ok(race.filter(r=>r.status!==201).every(r=>[404,409].includes(r.status)));
  const via=await json(race.find(r=>r.status===201));
  const viaProfile=await proposalProfile(s.db,via.targetId);
  const {requester_id:viaReq,...viaMeta}=viaProfile;
  const {requester_id:intReq,...intMeta}=await proposalProfile(s.db,intervening.targetId);
  assert.equal(viaReq,'agent');
  assert.equal(intReq,'requester');
  assert.deepEqual(viaMeta,intMeta);
  await assertSlaPromoted(s.db,viaProfile);
  assert.equal(await s.count('tickets'),ticketsBefore+1);
  assert.equal(await s.count('surf_case_links'),1);
  assert.equal(await s.count('automation_runs','ticket_id=?',via.targetId),1);
  assert.equal(await s.count('delivery_events',"aggregate_id=? AND event_type='ticket.created'",via.targetId),1);
  assert.equal((await s.decide(renewed,agent)).status,404);
  assert.equal(await s.count('tickets'),ticketsBefore+1);
  assert.equal((await s.propose(proposal)),id);
  const machine=await json(await s.machine('/'+id));
  assert.equal(machine.status,'created');
  assert.equal(machine.incidentId,via.targetId);
});

test('proxy proposal conflicts on normalized same-title tickets and matches normal proxy routing and SLA',async t=>{
  const {setup,example}=await import('./proposal-helpers.mjs');
  const s=await setup(t,{proxies:{agent:['requester'],admin:['requester']}});
  const agent=await s.login('agent'),admin=await s.login('admin');
  await publishVpnRule(s,admin);
  const proposal={...example,impact:1,urgency:2};
  const id=await s.propose(proposal);
  const target={onBehalfOf:'requester'};
  const stale=await s.review(id,agent,target);
  const {externalRef,...input}=proposal;
  const normalProxy=await json(await s.call('tickets',admin,{...input,title:'  VPN CONNECTION  ',...target}));
  const ticketsBefore=await s.count('tickets');
  const runsBefore=await s.count('automation_runs');
  const noticesBefore=await s.count('delivery_events',"event_type='ticket.created'");
  assert.equal((await s.decide(stale,agent)).status,409);
  assert.equal(await s.count('tickets'),ticketsBefore);
  assert.equal(await s.count('surf_case_links'),0);
  assert.equal(await s.count('automation_runs'),runsBefore);
  assert.equal(await s.count('delivery_events',"event_type='ticket.created'"),noticesBefore);
  const renewed=await s.review(id,agent,target);
  assert.equal(renewed.onBehalfOf,'requester');
  assert.equal(renewed.related[0]?.id,normalProxy.targetId);
  assert.equal(renewed.related[0]?.sameTitle,1);
  assert.equal(renewed.related[0]?.sameRequester,1);
  const via=await json(await s.decide(renewed,agent));
  assert.notEqual(via.targetId,normalProxy.targetId);
  const actual=await proposalProfile(s.db,via.targetId);
  assert.deepEqual(actual,await proposalProfile(s.db,normalProxy.targetId));
  assert.equal(actual.requester_id,'requester');
  assert.equal(actual.assignee_id,'agent');
  await assertSlaPromoted(s.db,actual);
  assert.equal(await s.count('tickets'),ticketsBefore+1);
  assert.equal(await s.count('surf_case_links'),1);
  assert.equal(await s.count('automation_runs','ticket_id=?',via.targetId),1);
  assert.equal(await s.count('delivery_events',"aggregate_id=? AND event_type='ticket.created'",via.targetId),1);
  const machine=await json(await s.machine('/'+id));
  assert.equal(machine.status,'created');
  assert.equal(machine.incidentId,undefined);
});

test('concurrent distinct-reference proposals across different requesters serialize with automation and SLA parity',async t=>{
  const {setup,example}=await import('./proposal-helpers.mjs');
  const s=await setup(t,{proxies:{agent:['requester']}});
  const agent=await s.login('agent'),admin=await s.login('admin');
  await publishVpnRule(s,admin);
  const proposal={...example,impact:1,urgency:2};
  const first=await s.propose(proposal);
  const second=await s.propose({...proposal,externalRef:'event-18'});
  const revA=await s.review(first,agent,{onBehalfOf:'requester'});
  const revB=await s.review(second,admin);
  const ticketsBefore=await s.count('tickets');
  const race=await Promise.all([s.decide(revA,agent),s.decide(revB,admin)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
  const winnerIdx=race[0].status===201 ? 0 : 1;
  const winner=await json(race[winnerIdx]);
  assert.equal(await s.count('tickets'),ticketsBefore+1);
  assert.equal(await s.count('surf_case_links'),1);
  assert.equal(await s.count('automation_runs','ticket_id=?',winner.targetId),1);
  assert.equal(await s.count('delivery_events',"aggregate_id=? AND event_type='ticket.created'",winner.targetId),1);
  const [loserId,loserCookie,loserStale,loserOpts]=winnerIdx===0
    ? [second,admin,revB,{}]
    : [first,agent,revA,{onBehalfOf:'requester'}];
  assert.equal((await json(await s.machine('/'+loserId))).incidentId ?? null,null);
  const fresh=await s.review(loserId,loserCookie,loserOpts);
  assert.equal(fresh.related[0]?.id,winner.targetId);
  assert.equal(fresh.related[0]?.sameTitle,1);
  assert.equal(fresh.related[0]?.sameRequester,0);
  assert.equal((await s.decide(loserStale,loserCookie)).status,409);
  const secondCreated=await json(await s.decide(fresh,loserCookie));
  const firstTicketId=winnerIdx===0 ? winner.targetId : secondCreated.targetId;
  const secondTicketId=winnerIdx===0 ? secondCreated.targetId : winner.targetId;
  const firstProfile=await proposalProfile(s.db,firstTicketId);
  const secondProfile=await proposalProfile(s.db,secondTicketId);
  const {requester_id:firstReq,...firstMeta}=firstProfile;
  const {requester_id:secondReq,...secondMeta}=secondProfile;
  assert.equal(firstReq,'requester');
  assert.equal(secondReq,'admin');
  assert.deepEqual(firstMeta,secondMeta);
  assert.equal(firstMeta.assignee_id,'agent');
  await assertSlaPromoted(s.db,firstProfile);
  await assertSlaPromoted(s.db,secondProfile);
  assert.equal(await s.count('tickets'),ticketsBefore+2);
  assert.equal(await s.count('surf_case_links'),2);
  assert.equal(await s.count('automation_runs','ticket_id=?',secondCreated.targetId),1);
  assert.equal(await s.count('delivery_events',"aggregate_id=? AND event_type='ticket.created'",secondCreated.targetId),1);
  // Proxy-created incident (event-17) keeps incidentId private externally; self-filed (event-18) exposes it.
  const firstMachine=await json(await s.machine('/'+first));
  const secondMachine=await json(await s.machine('/'+second));
  assert.equal(firstMachine.status,'created');
  assert.equal(firstMachine.incidentId,undefined);
  assert.equal(secondMachine.status,'created');
  assert.equal(secondMachine.incidentId,secondTicketId);
});
