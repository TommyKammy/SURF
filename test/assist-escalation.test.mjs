// Phase 3 crosses the normal authenticated Worker entry. Only the model is
// replaced. A test-only D1 barrier lets a human edit or stop the policy after
// a request reaches the provider but before its decision returns.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { chatMessage, postChatEvent } from '../local/chat-signature.mjs';

let app;
const cookies = {};
const secret = crypto.randomUUID();
const policy = 'assist/escalation';
const routes = [
  { groupId: 'platform', keywords: ['ProxyGateway', 'VPN'] },
  { groupId: 'apps', keywords: ['ExpensePortal'] },
];
const incident = {
  kind: 'incident', category: 'other', impact: 1, urgency: 1,
  title: 'ProxyGateway', description: 'サービスに接続できません。',
};
const external = { autoEscalation: 'openai' };

before(async () => {
  const path = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const stub = `import { env as testEnv } from 'cloudflare:workers';
    const fetch = async (url, init) => {
      const args = JSON.parse(init.body);
      const input = JSON.parse(args.messages[1].content);
      const db = testEnv.DB;
      const hold = input.title.includes('hold-');
      await db.prepare('INSERT INTO test_calls(title,hold) VALUES (?,?)').bind(input.title, Number(hold)).run();
      if (hold) {
        for (let i = 0; i < 100; i++) {
          if (!await db.prepare('SELECT 1 FROM test_calls WHERE title=? AND hold=1').bind(input.title).first()) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
      if (input.title.includes('failure')) return new Response('', {status:503});
      const content = {
        action: input.title.includes('ask') ? 'clarify' : 'escalate',
        groupId: input.title.includes('mismatch') ? 'apps' : 'platform',
        draft: 'Please confirm the time of the incident.',
        reason: 'Internal model recommendation', articleId: null,
      };
      return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]});
    };`;
  app = await start({
    chatSigningSecret: secret,
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-go-key' },
    modules: [{ type: 'ESModule', path, contents: stub + await readFile(path, 'utf8') }],
  });
  await app.db.batch([
    app.db.prepare('CREATE TABLE test_calls(title TEXT, hold INTEGER)'),
    app.db.prepare("INSERT INTO support_groups(id,name) VALUES ('apps','アプリ開発'),('empty','担当不在')"),
    app.db.prepare("INSERT INTO users(id,issuer,subject,name,role) VALUES ('dev','urn:surf:local','dev','開発担当','agent')"),
    app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('dev','apps')"),
  ]);
  for (const persona of ['requester', 'agent', 'admin', 'platform-agent', 'dev']) {
    const response = await api(persona, 'local/login', { persona });
    assert.equal(response.status, 200);
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
  await approveAssist(ok, 'openai', ['routing', 'draft']);
  await approveAssist(ok, 'opencode-go', ['routing']);
});
after(async () => app?.mf.dispose());

function api(who, path, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
  const origin = app.url.origin;
  return fetch(origin + '/api/v1/' + path, {
    method, body: JSON.stringify(body),
    headers: { origin, cookie: cookies[who] || '', 'content-type': 'application/json', 'idempotency-key': key },
  });
}

async function ok(...args) {
  const response = await api(...args);
  const data = await response.json();
  assert.ok(response.ok, args[1] + ' ' + response.status + ' ' + JSON.stringify(data));
  return data;
}

const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const modelCalls = async () => (await app.db.prepare('SELECT count(*) n FROM test_calls').first()).n;
const ticket = id => one(`SELECT t.number,t.version,t.status,t.group_id,t.assignee_id,t.priority,s.first_response_at,
  (SELECT count(*) FROM replies WHERE ticket_id=t.id) replies,
  (SELECT count(*) FROM assist_escalations WHERE ticket_id=t.id) moves
  FROM tickets t JOIN ticket_sla s ON s.ticket_id=t.id WHERE t.id=?`, id);
const assist = id => 'tickets/' + id + '/assist';
const create = async (patch = {}, key) =>
  (await ok('requester', 'tickets', { ...incident, ...patch }, 'POST', key)).targetId;

async function setPolicy(provider) {
  const { version } = await ok('admin', policy);
  return ok('admin', policy, { version, provider, routes }, 'PUT');
}

async function until(read, description) {
  for (let i = 0; i < 200; i++) {
    const row = await read();
    if (row) return row;
    await wait(25);
  }
  assert.fail('Timed out waiting for ' + description);
}

async function settled(id) {
  await until(() => one(`SELECT 1 FROM ticket_assist_runs s
    LEFT JOIN assist_routing_jobs j ON j.ticket_id=s.ticket_id
    WHERE s.ticket_id=? AND s.state<>'pending' AND coalesce(j.state,'kept') NOT IN ('pending','running')`, id), id);
  return ticket(id);
}

async function publish(rules) {
  const { draft } = await ok('admin', 'automation');
  const saved = await ok('admin', 'automation/draft', { version: draft.version, rules }, 'PUT');
  await ok('admin', 'automation/publish', { draftVersion: saved.draft.version });
}

test('default off and versioned, administrator-only policy with explicit staffed targets', async () => {
  const { version, provider, groups } = await ok('admin', policy);
  assert.equal(provider, 'off');
  assert.ok(groups.some(g => g.id === 'platform'));
  assert.ok(!groups.some(g => g.id === 'helpdesk' || g.id === 'empty'));
  assert.equal((await ok('requester', 'assist/providers')).autoProvider, null);
  assert.equal((await settled(await create())).moves, 0);
  const config = { version, provider: 'local', routes };
  for (const user of ['requester','agent']) {
    assert.equal((await api(user, policy)).status, 403);
    assert.equal((await api(user, policy, config, 'PUT')).status, 403);
  }
  for (const invalid of [
    { provider: 'other' }, { routes: [] }, { routes: [routes[0], routes[0]] },
    { routes: [routes[0], { groupId: 'apps', keywords: ['ｖｐｎ'] }] },
    ...['helpdesk','empty','missing'].map(groupId => ({ routes: [{ groupId, keywords: ['VPN'] }] })),
    ...[[], ['x'], ['VPN,Proxy'], ['VPN、Proxy'], ['x'.repeat(49)], Array.from({ length: 13 }, (_, i) => 'key' + i)]
      .map(keywords => ({ routes: [{ groupId: 'platform', keywords }] })),
  ]) {
    const response = await api('admin', policy, { ...config, ...invalid }, 'PUT');
    assert.equal(response.status, 400, JSON.stringify(invalid));
  }
  const key = crypto.randomUUID();
  const saved = await ok('admin', policy, config, 'PUT', key);
  assert.equal(saved.version, version + 1);
  assert.equal((await ok('requester', 'assist/providers')).autoProvider, 'local');
  assert.equal((await ok('admin', policy, config, 'PUT', key)).version, saved.version);
  assert.equal((await api('admin', policy, config, 'PUT')).status, 409);
});

test('one local transfer keeps the ticket, triggers assignment delivery and allows a private receipt only', async () => {
  const config = await setPolicy('local');
  const key = crypto.randomUUID();
  const created = await ok('requester', 'tickets', incident, 'POST', key);
  const id = created.targetId;
  const moved = await settled(id);
  assert.equal(await create({}, key), id);
  assert.deepEqual(moved, {
    number: created.ticket.number, version: created.ticket.version + 1, status: 'open', group_id: 'platform', assignee_id: null,
    priority: 4, first_response_at: null, replies: 0, moves: 1,
  });
  const note = await ok('platform-agent', assist(id));
  assert.equal(note.status, 'transferred');
  assert.equal(note.handoff.provider, 'local');
  assert.equal(note.handoff.canAccept, true);
  assert.equal(note.handoff.acceptedAt, null);
  assert.ok(note.handoff.from && note.handoff.to && note.handoff.reason);
  assert.equal((await ok('platform-agent', 'tickets/' + id)).ticket.has_handoff, true);
  assert.equal((await api('platform-agent', assist(id), { provider: 'local' })).status, 409);
  assert.equal((await api('agent', assist(id))).status, 404);
  assert.equal((await api('requester', assist(id))).status, 403);
  const visible = await ok('requester', 'tickets/' + id);
  assert.equal(visible.ticket.number, moved.number);
  assert.ok(!('has_handoff' in visible.ticket));
  assert.ok(!JSON.stringify(visible).includes(note.handoff.reason));

  await ok('admin', 'deliveries/process', { limit: 100 });
  const events = await one(`SELECT count(*) n FROM delivery_events
    WHERE aggregate_id=? AND event_type='ticket.assignment.changed'`, id);
  assert.equal(events.n, 1);
  assert.ok(await one(`SELECT 1 FROM delivery_messages m JOIN delivery_events e ON e.id=m.event_id
    WHERE e.aggregate_id=? AND e.event_type='ticket.assignment.changed' AND m.recipient_user_id='platform-agent'`, id));

  const receipt = assist(id) + '/accept';
  for (const user of ['agent','requester','dev','admin']) {
    assert.ok([403,404].includes((await api(user, receipt, {})).status));
  }
  const operation = crypto.randomUUID();
  const accepted = await ok('platform-agent', receipt, {}, 'POST', operation);
  assert.ok(accepted.handoff.acceptedBy && accepted.handoff.acceptedAt);
  assert.equal(accepted.handoff.canAccept, false);
  const replay = await ok('platform-agent', receipt, {}, 'POST', operation);
  assert.equal(replay.handoff.acceptedAt, accepted.handoff.acceptedAt);
  assert.equal((await api('platform-agent', receipt, {})).status, 409);
  assert.deepEqual(await ticket(id), moved);
  const audit = (await ok('admin', 'audit')).events.filter(event => event.target_id === id);
  const transfers = audit.filter(event => event.action === 'ticket.escalation.transfer');
  const receipts = audit.filter(event => event.action === 'ticket.escalation.accept');
  assert.equal(transfers.length, 1);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].actor, accepted.handoff.acceptedBy);
  assert.equal(transfers[0].actor, 'SURF Assist');
  assert.equal(transfers[0].target_link, '#tickets?id=' + id);
  const detail = JSON.parse(transfers[0].detail);
  assert.equal(detail.sourceEvent, audit.find(event => event.action === 'ticket.create').event_id);
  assert.deepEqual([detail.fromGroup, detail.group, detail.provider, detail.policyVersion],
    ['helpdesk', 'platform', 'local', config.version]);
});

test('local matching distinguishes KB answers, ambiguous routes, protected tickets, and unambiguous requests', async () => {
  await setPolicy('local');
  const second = await settled(await create({
    title: '照会', description: 'ExpensePortal', kind: 'request', impact: 2,
  }));
  assert.equal(second.group_id, 'apps');
  assert.equal(second.priority, 3);
  assert.equal(second.moves, 1);
  const tried = await settled(await create({ title: 'ｖｐｎの手順を試しました' }));
  assert.equal(tried.group_id, 'platform');
  for (const patch of [
    { title: 'VPNに接続できません' }, { title: 'ProxyGateway ExpensePortal' }, { title: 'Unmatched' },
    { title: 'LegacyProxyGateway' }, { title: 'ProxyGatewayV2' },
    { impact: 3, urgency: 3 }, { impact: 2, urgency: 2 }, { title: 'ProxyGateway 権限付与' },
    { title: 'ProxyGateway 不正アクセス' }, { category: 'network' },
  ]) {
    const row = await settled(await create(patch));
    assert.equal(row.moves, 0, JSON.stringify(patch));
    assert.equal(row.group_id, patch.category === 'network' ? 'platform' : 'helpdesk');
  }
});

test('a published assignment rule wins and the same keywords from chat or email do not enroll', async () => {
  await setPolicy('local');
  await publish([{
    id: crypto.randomUUID(), name: '先に割当', enabled: true, trigger: 'ticket.created', stop: true,
    conditions: { keywords: ['ProxyGateway'] }, actions: { groupId: 'helpdesk', assign: 'fixed', assigneeId: 'agent' },
  }, {
    id: crypto.randomUUID(), name: '窓口で対応', enabled: true, trigger: 'ticket.created', stop: true,
    conditions: { keywords: ['ExpensePortal'] }, actions: { groupId: 'helpdesk' },
  }]);
  try {
    const row = await settled(await create());
    assert.equal(row.assignee_id, 'agent');
    assert.equal(row.moves, 0);
    const explicit = await settled(await create({ title: 'ExpensePortal' }));
    assert.equal(explicit.group_id, 'helpdesk');
    assert.equal(explicit.moves, 0);
  } finally {
    await publish([]);
  }
  const mail = await ok('admin', 'integrations/email/inbound', {
    from: 'requester@example.test', subject: incident.title, text: incident.description,
    messageId: '<trial@example.test>',
  });
  const slack = await postChatEvent(app.url.origin, secret, 'slack', chatMessage('slack', {
    id: 'slack-' + crypto.randomUUID(), user: '@requester.slack.mock', text: 'ProxyGateway',
  }));
  for (const id of [mail.ticket.id, slack.body.ticket.id]) {
    assert.equal(await one('SELECT 1 FROM assist_routing_jobs WHERE ticket_id=?', id), null);
    assert.equal((await ticket(id)).moves, 0);
  }
});

test('manual model permission is independent and never enables autonomous decisions', async () => {
  await setPolicy('openai');
  const before = await modelCalls();
  assert.equal((await ok('requester', 'assist/providers')).autoProvider, 'openai');
  for (const autoEscalation of [true, ['openai'], 'local', 'unknown']) {
    assert.equal((await api('requester', 'tickets', { ...incident, autoEscalation })).status, 400);
  }
  for (const patch of [
    {}, { ...external, impact: 3, urgency: 3 }, { ...external, title: 'ProxyGateway 権限付与' },
    { ...external, title: 'ProxyGateway MFA' }, { ...external, title: 'ProxyGateway 認証コード' },
    { ...external, title: 'ProxyGateway 入社前の社内アカウント準備' }, // Department-only evidence.
    { ...external, title: 'ProxyGateway ExpensePortal' }, { ...external, title: 'VPNの手順を試しました' },
  ]) {
    assert.equal((await settled(await create(patch))).moves, 0);
  }
  const id = await create({ externalAssist: ['openai'] });
  assert.equal((await settled(id)).moves, 0);
  assert.equal(await modelCalls(), before);
  const manual = await ok('agent', assist(id), { provider: 'openai' });
  assert.equal(manual.suggestion.action, 'escalate');
  assert.equal((await ticket(id)).moves, 0);
  assert.equal(await modelCalls(), before + 1);
});

test('external routing requires matching authorization and one explicit escalation decision, never a public reply', async () => {
  await setPolicy('openai');
  const before = await modelCalls();
  const key = crypto.randomUUID();
  const id = await create(external, key);
  assert.equal(await create(external, key), id);
  const row = await settled(id);
  assert.equal(row.group_id, 'platform');
  assert.equal(row.moves, 1);
  assert.equal(row.first_response_at, null);
  assert.equal(row.replies, 0);
  assert.equal(await modelCalls(), before + 1);
  const { handoff } = await ok('platform-agent', assist(id));
  assert.deepEqual([handoff.provider, handoff.model, handoff.effort], ['openai','gpt-6.1-terra','low']);
  const detail = await ok('requester', 'tickets/' + id);
  assert.doesNotMatch(JSON.stringify(detail), /Internal model recommendation|test-only-key/);
  for (const title of ['ProxyGateway ask', 'ProxyGateway mismatch', 'ProxyGateway failure']) {
    const kept = await settled(await create({ ...external, title }));
    assert.equal(kept.moves, 0, title);
    assert.equal(kept.group_id, 'helpdesk');
    assert.equal(kept.replies, 0);
  }
  assert.equal(await modelCalls(), before + 4);
});

test('a different provider requires its own consent, with the configured model and effort', async () => {
  await setPolicy('opencode-go');
  const before = await modelCalls();
  assert.equal((await settled(await create(external))).moves, 0);
  assert.equal(await modelCalls(), before);
  const id = await create({ autoEscalation: 'opencode-go' });
  assert.equal((await settled(id)).moves, 1);
  const { handoff } = await ok('platform-agent', assist(id));
  assert.deepEqual([handoff.provider, handoff.model, handoff.effort], ['opencode-go','deepseek-v4.1-flash','max']);
  assert.equal(await modelCalls(), before + 1);
});

test('an absent team is skipped before sending, and a withdrawn article cancels a pending transfer', async () => {
  await setPolicy('openai');
  const { targetId } = await ok('platform-agent', 'absences', {
    standInId: 'agent', startsAt: new Date(Date.now() - 60000).toISOString(),
    endsAt: new Date(Date.now() + 3600000).toISOString(),
  });
  try {
    const count = await modelCalls();
    assert.equal((await settled(await create(external))).moves, 0);
    assert.equal(await modelCalls(), count);
  } finally {
    await ok('platform-agent', 'absences/' + targetId + '/cancel', {});
  }
  const title = 'VPN hold-publication';
  const id = await create({ ...external, title });
  const vpn = 'b0000000-0000-4000-8000-000000000001';
  await until(() => one('SELECT 1 FROM test_calls WHERE title=? AND hold=1', title), title);
  try {
    await app.db.prepare('UPDATE articles SET published_version=NULL WHERE id=?').bind(vpn).run();
    await app.db.prepare('UPDATE test_calls SET hold=0 WHERE title=?').bind(title).run();
    assert.equal((await settled(id)).moves, 0);
    assert.equal((await one('SELECT outcome FROM assist_routing_jobs WHERE ticket_id=?', id)).outcome, 'changed');
  } finally {
    await app.db.prepare('UPDATE articles SET published_version=1 WHERE id=?').bind(vpn).run();
  }
});

test('while the model is busy, a note, manual assignment, loss of staffing, or policy stop takes precedence', async () => {
  for (const change of ['note','assignment','staffing','stop']) {
    await setPolicy('openai');
    const title = 'ProxyGateway hold-' + change;
    const id = await create({ ...external, title });
    await until(() => one('SELECT 1 FROM test_calls WHERE title=? AND hold=1', title), title);
    try {
      if (change === 'note') {
        await ok('agent', 'tickets/' + id + '/replies', { visibility: 'private', body: '調査中' });
      } else if (change === 'assignment') {
        await ok('agent', 'tickets/' + id, {
          version: 1, status: 'open', category: 'other', impact: 1, urgency: 1,
          groupId: 'helpdesk', assigneeId: 'agent', tags: '',
        }, 'PATCH');
      } else if (change === 'staffing') {
        await app.db.prepare("DELETE FROM memberships WHERE group_id='platform' AND user_id='platform-agent'").run();
      } else {
        await setPolicy('off');
        await setPolicy('openai'); // Same settings but a new revision must still invalidate earlier work.
      }
      await app.db.prepare('UPDATE test_calls SET hold=0 WHERE title=?').bind(title).run();
      const kept = await settled(id);
      assert.equal(kept.group_id, 'helpdesk', change);
      assert.equal(kept.moves, 0, change);
      assert.equal(kept.first_response_at, null, change);
      if (change === 'assignment') assert.equal(kept.assignee_id, 'agent');
    } finally {
      if (change === 'staffing') {
        await app.db.prepare("INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES('platform-agent','platform')").run();
      }
    }
  }
});

test('manual and automatic calls share the daily cap across providers, including failures', async () => {
  await setPolicy('openai');
  const id = await create({ title: 'ProxyGateway failure', externalAssist: ['openai'] });
  await settled(id);
  const calls = await modelCalls();
  assert.ok(calls < 20);
  for (let i = calls; i < 20; i++) {
    assert.equal((await ok('agent', assist(id), { provider: 'openai' })).status, 'failed');
  }
  assert.equal((await api('agent', assist(id), { provider: 'openai' })).status, 429);
  assert.equal((await settled(await create(external))).moves, 0);
  assert.equal(await modelCalls(), 20);
  await setPolicy('local');
  assert.equal((await settled(await create())).moves, 1);
});
