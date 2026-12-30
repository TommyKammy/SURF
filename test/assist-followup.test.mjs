// The requester's explicit answer is the only signal for this workflow. Run
// through the Worker, including its ordinary intake, delivery and survey paths.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixture } from '../local/assist-fixture.mjs';
import { inquiry, publish, toggle } from '../local/policy-auto-fixture.mjs';
import { start } from '../local/runtime.mjs';

let app;
const cookies = {};
const escalation = 'assist/escalation';
const autoReply = 'assist/auto-reply';
const [article] = fixture.articles;
const articles = [{ id: article.id, version: article.version, keyword: 'TypeScript' }];
const routes = [{ groupId: 'platform', keywords: ['TypeScript'] }];
const incident = {
  kind: fixture.kind, title: fixture.title, category: fixture.category,
  description: fixture.description, impact: 1, urgency: 1,
};

before(async () => {
  const path = fileURLToPath(new URL('../dist/index.js', import.meta.url));
  const mock = `import { env as testEnv } from 'cloudflare:workers';
    const fetch = async (_url, init) => {
      const args = JSON.parse(init.body);
      await testEnv.DB.prepare('INSERT INTO test_calls(model) VALUES (?)').bind(args.model).run();
      const { articles } = JSON.parse(args.messages[1].content);
      const advice = { action: 'answer', articleId: articles[0]?.id, groupId: null,
        draft: 'Draft only', reason: 'Staff only' };
      return Response.json({ model: args.model, choices: [{ finish_reason: 'stop',
        message: { content: JSON.stringify(advice) } }] });
    };`;
  app = await start({
    assist: { enabled: true, openai: 'test-only-key' },
    modules: [{ type: 'ESModule', path, contents: mock + await readFile(path, 'utf8') }],
  });
  await app.db.batch([
    app.db.prepare('CREATE TABLE test_calls(model TEXT)'),
    app.db.prepare("INSERT INTO users(id,issuer,subject,name,role) VALUES ('other','urn:surf:local','other','別の依頼者','requester')"),
    app.db.prepare("INSERT INTO support_groups(id,name) VALUES ('apps','開発')"),
    app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('agent','apps')"),
    app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
    app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES (?,1,?,'IT',?,'company','admin',?)`).bind(article.id, article.title, article.body, new Date().toISOString()),
  ]);
  for (const persona of ['requester', 'other', 'agent', 'admin', 'platform-agent']) {
    const response = await api(persona, 'local/login', { persona });
    assert.equal(response.status, 200);
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
  await configure(autoReply, { provider: 'local', articles });
});
after(async () => app?.mf.dispose());

function api(who, path, body, key = crypto.randomUUID(), method = body ? 'POST' : 'GET') {
  const origin = app.url.origin;
  return fetch(origin + '/api/v1/' + path, {
    method, body: JSON.stringify(body),
    headers: { origin, cookie: cookies[who] || '', 'content-type': 'application/json', 'idempotency-key': key },
  });
}

async function ok(...args) {
  const result = await api(...args);
  const data = await result.json();
  assert.ok(result.ok, args[1] + ' ' + result.status + ' ' + JSON.stringify(data));
  return data;
}

async function configure(path, settings) {
  const { version } = await ok('admin', path);
  return ok('admin', path, { version, ...settings }, undefined, 'PUT');
}

const routing = (options = {}) => configure(escalation, { routes, provider: 'local', followUp: true, ...options });
const calls = async () => (await app.db.prepare('SELECT count(*) n FROM test_calls').first()).n;
const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
const state = id => one(`SELECT t.status,t.group_id,t.resolved_at,s.first_response_at,
    (SELECT count(*) FROM replies WHERE ticket_id=t.id AND author_id='surf-assist') sent,
    (SELECT count(*) FROM assist_escalations WHERE ticket_id=t.id) moved,
    (SELECT count(*) FROM assist_reply_outcomes WHERE ticket_id=t.id) recorded
    FROM tickets t JOIN ticket_sla s ON s.ticket_id=t.id WHERE t.id=?`, id);

async function answered(patch = {}, who = 'requester') {
  const { targetId: id } = await ok(who, 'tickets', { ...incident, autoReply: 'local', ...patch });
  const path = 'tickets/' + id;
  for (let i = 0; i < 200; i++) {
    const done = await one(`SELECT 1 FROM assist_reply_jobs j LEFT JOIN assist_routing_jobs r ON r.ticket_id=j.ticket_id
      WHERE j.ticket_id=? AND j.state='answered' AND coalesce(r.state,'kept') NOT IN ('pending','running')`, id);
    if (done) {
      const { ticket, replies } = await ok(who, path);
      assert.equal(replies.length, 1);
      assert.equal(replies[0].auto_reply, true);
      const replyId = replies[0].id;
      if (who === 'requester') {
        assert.deepEqual(ticket.assist_followup, {
          replyId, canRespond: true, outcome: null, handling: null, respondedAt: null,
        });
      }
      return { id, path, url: path + '/assist/outcome', input: { version: ticket.version, replyId } };
    }
    await wait(25);
  }
  assert.fail('Automatic reply did not complete for ' + id);
}

const respond = (item, outcome, key) => ok('requester', item.url, { ...item.input, outcome }, key);

function checkRecorded(ticket, outcome, handling) {
  const answer = ticket.assist_followup;
  assert.deepEqual([answer.canRespond, answer.outcome, answer.handling], [false, outcome, handling]);
  assert.ok(Number.isFinite(Date.parse(answer.respondedAt)));
}

test('follow-up routing defaults off and never activates retroactively', async () => {
  const initial = await ok('admin', escalation);
  assert.equal(initial.followUp, false);
  const invalid = { provider: 'local', version: initial.version, routes, followUp: 'true' };
  assert.equal((await api('admin', escalation, invalid, undefined, 'PUT')).status, 400);
  assert.equal((await api('agent', escalation, { ...invalid, followUp: true }, undefined, 'PUT')).status, 403);
  const off = await answered();
  const configured = await configure(escalation, { provider: 'local', routes });
  assert.equal(configured.followUp, false);
  const disabled = await answered();
  assert.equal((await routing()).followUp, true);
  for (const item of [off, disabled]) {
    const { ticket } = await respond(item, 'unresolved');
    checkRecorded(ticket, 'unresolved', 'helpdesk');
    assert.equal(ticket.group_id, 'helpdesk');
    assert.equal((await state(item.id)).moved, 0);
  }
  await ok('admin', 'deliveries/process', { limit: 100 });
  assert.ok(await one(`SELECT 1 FROM delivery_events e JOIN delivery_messages m ON m.event_id=e.id
    WHERE e.aggregate_id=? AND e.event_type='ticket.reply.public' AND e.actor_id='requester'
      AND m.recipient_user_id='agent'`, disabled.id));
  assert.equal(await calls(), 0);
});

test('only the owning requester can answer an exact, live automatic reply', async () => {
  await routing();
  const item = await answered();
  const body = { ...item.input, outcome: 'resolved' };
  for (const who of ['agent', 'admin', 'platform-agent', 'other']) {
    assert.ok([403,404].includes((await api(who, item.url, body)).status), who);
  }
  const staff = await answered({}, 'agent');
  assert.equal((await api('agent', staff.url, { ...staff.input, outcome: 'resolved' })).status, 403);
  const other = await answered();
  for (const invalid of [
    { outcome: 'yes' }, { version: 0 }, { replyId: '' }, { body: 'Forged public reply' }, { language: 'unsupported' },
  ]) {
    assert.equal((await api('requester', item.url, { ...body, ...invalid })).status, 400, JSON.stringify(invalid));
  }
  for (const patch of [{ version: body.version - 1 }, { replyId: other.input.replyId }]) {
    assert.equal((await api('requester', item.url, { ...body, ...patch })).status, 409);
  }
  assert.equal((await state(item.id)).recorded, 0);
  assert.equal((await ok('requester', item.path)).ticket.assist_followup.canRespond, true);
});

test('stale, wrong-reply and unreplied outcome requests leave every record unchanged', async () => {
  await routing();
  const item = await answered();
  const other = await answered();
  const snapshot = async id => JSON.stringify((await app.db.batch([
    app.db.prepare('SELECT * FROM replies WHERE ticket_id=? ORDER BY rowid').bind(id),
    app.db.prepare('SELECT * FROM assist_reply_outcomes WHERE ticket_id=?').bind(id),
    app.db.prepare('SELECT * FROM policy_auto_outcomes WHERE ticket_id=?').bind(id),
    app.db.prepare('SELECT * FROM assist_reply_jobs WHERE ticket_id=?').bind(id),
    app.db.prepare('SELECT * FROM assist_routing_jobs WHERE ticket_id=?').bind(id),
    app.db.prepare('SELECT * FROM assist_escalations WHERE ticket_id=?').bind(id),
    app.db.prepare('SELECT * FROM tickets WHERE id=?').bind(id),
    app.db.prepare('SELECT count(*) n FROM operations'),
  ])).map(result => result.results));
  const before = await snapshot(item.id);
  for (const [who, body, status] of [
    ['requester', { ...item.input, version: item.input.version - 1, outcome: 'resolved' }, 409],
    ['requester', { ...item.input, replyId: other.input.replyId, outcome: 'resolved' }, 409],
    ['agent', { ...item.input, outcome: 'resolved' }, 403],
  ]) {
    assert.equal((await api(who, item.url, body)).status, status);
    assert.equal(await snapshot(item.id), before);
  }
  const { targetId: plain } = await ok('requester', 'tickets', incident);
  // Let the background checks finish so that only the request below can change a row.
  for (let i = 0; ; i++) {
    assert.ok(i < 250, 'background checks did not settle');
    const settled = await one(`SELECT 1 FROM ticket_assist_runs s WHERE s.ticket_id=? AND s.state='ready'
      AND NOT EXISTS (SELECT 1 FROM assist_routing_jobs j WHERE j.run_id=s.id AND j.state IN ('pending','running'))`, plain);
    if (settled) break;
    await wait(20);
  }
  const plainBefore = await snapshot(plain);
  assert.equal((await api('requester', 'tickets/' + plain + '/assist/outcome', {
    version: 1, replyId: crypto.randomUUID(), outcome: 'resolved',
  })).status, 409);
  assert.equal(await snapshot(plain), plainBefore);
});

test('conflicting outcome requests leave pending legacy jobs, dialogues and operations unchanged', async () => {
  await configure(escalation, { provider: 'off', routes });
  const now = new Date().toISOString();
  const replyBase = (await one('SELECT max(version) v FROM assist_reply_policies')).v;
  const routingBase = (await one('SELECT max(version) v FROM assist_routing_policies')).v;
  const externalReply = replyBase + 1;
  const currentReply = replyBase + 2;
  const externalRouting = routingBase + 1;
  const offRouting = routingBase + 2;
  const serializedArticles = JSON.stringify(articles.map(({ id, version, keyword }) => ({
    id, version, keywords: [keyword],
  })));
  const serializedRoutes = JSON.stringify(routes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(externalReply, 'openai', serializedArticles, now),
    app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(currentReply, 'local', serializedArticles, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(externalRouting, 'openai', serializedRoutes, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(offRouting, 'off', serializedRoutes, now),
  ]);
  const policyApi = async (who, path, body, method) => {
    const response = await api(who, path, body, crypto.randomUUID(), method ?? (body ? 'POST' : 'GET'));
    const data = await response.json();
    assert.ok(response.ok, path + ' ' + response.status + ' ' + JSON.stringify(data));
    return data;
  };
  const policy = await publish(policyApi);
  await toggle(policyApi, policy);
  async function policyTicket() {
    const { targetId: id } = await ok('requester', 'tickets', { ...inquiry });
    for (let i = 0; i < 300; i++) {
      const ready = await one(`SELECT 1 FROM policy_auto_jobs j
        JOIN ticket_assist_runs s ON s.id=j.run_id
        WHERE j.ticket_id=? AND j.state='answered' AND s.state<>'pending'`, id);
      if (ready) {
        const view = await ok('requester', 'tickets/' + id);
        const reply = view.replies.find(item => item.author === 'SURF Assist');
        if (reply) {
          await wait(50);
          return { id, path: 'tickets/' + id, replyId: reply.id, version: view.ticket.version };
        }
      }
      await wait(20);
    }
    assert.fail('Policy reply did not finish for ' + id);
  }
  const first = await policyTicket();
  const second = await policyTicket();
  for (const [item, state, routingState] of [
    [first, 'pending', 'running'],
    [second, 'running', 'pending'],
  ]) {
    const run = await one(`SELECT id FROM ticket_assist_runs
      WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`, item.id);
    await app.db.batch([
      app.db.prepare(`INSERT INTO assist_reply_jobs
        (ticket_id,run_id,policy_version,provider,state,started_at)
        VALUES(?,?,?,'local',?,?)`).bind(item.id, run.id, externalReply, state, now),
      app.db.prepare(`INSERT INTO assist_routing_jobs
        (ticket_id,run_id,policy_version,consent,state,started_at)
        VALUES(?,?,?,NULL,?,?)`).bind(item.id, run.id, externalRouting, routingState, now),
      app.db.prepare(`INSERT INTO assist_dialogs
        (ticket_id,run_id,question,step,state,reason,started_at)
        VALUES(?,?,'service',1,?,?,?)`)
        .bind(item.id, run.id, state === 'pending' ? 'asking' : 'checking',
          state === 'pending' ? null : 'requested', now),
    ]);
  }
  const snapshot = async item => JSON.stringify((await app.db.batch([
    app.db.prepare('SELECT * FROM assist_reply_jobs WHERE ticket_id=?').bind(item.id),
    app.db.prepare('SELECT * FROM assist_routing_jobs WHERE ticket_id=?').bind(item.id),
    app.db.prepare('SELECT * FROM assist_dialogs WHERE ticket_id=?').bind(item.id),
    app.db.prepare('SELECT * FROM policy_auto_jobs WHERE ticket_id=?').bind(item.id),
    app.db.prepare('SELECT * FROM replies WHERE ticket_id=? ORDER BY rowid').bind(item.id),
    app.db.prepare('SELECT * FROM tickets WHERE id=?').bind(item.id),
    app.db.prepare('SELECT count(*) n FROM operations'),
  ])).map(result => result.results));
  for (const item of [first, second]) {
    const before = await snapshot(item);
    const other = item === first ? second : first;
    for (const body of [
      { version: item.version - 1, replyId: item.replyId, outcome: 'resolved' },
      { version: item.version, replyId: other.replyId, outcome: 'resolved' },
      { version: item.version, replyId: other.replyId, outcome: 'unresolved' },
    ]) {
      assert.equal((await api('requester', item.path + '/assist/outcome', body)).status, 409);
      assert.equal(await snapshot(item), before);
    }
  }
});

test('an ordinary human reply never offers the automatic reply controls', async () => {
  await routing();
  const { targetId: id } = await ok('requester', 'tickets', incident);
  const path = 'tickets/' + id;
  await ok('agent', path + '/replies', { body: article.body, visibility: 'public' });
  const { ticket, replies } = await ok('requester', path);
  assert.ok(!ticket.assist_followup);
  const input = { replyId: replies[0].id, version: ticket.version, outcome: 'resolved' };
  assert.equal((await api('requester', path + '/assist/outcome', input)).status, 409);
  assert.equal((await state(id)).recorded, 0);
});

test('resolved enables the normal survey and waives human first response only until reopening', async () => {
  await routing();
  const item = await answered();
  const key = crypto.randomUUID();
  const { ticket } = await respond(item, 'resolved', key);
  checkRecorded(ticket, 'resolved', 'resolved');
  assert.equal(ticket.status, 'resolved');
  assert.ok(ticket.resolved_at);
  assert.equal(ticket.can_answer_survey, true);
  const replay = await respond(item, 'resolved', key);
  assert.equal(replay.ticket.version, ticket.version);
  assert.equal((await api('requester', item.url, { ...item.input, outcome: 'unresolved' }, key)).status, 409);
  assert.deepEqual(await state(item.id), {
    status: 'resolved', group_id: 'helpdesk', resolved_at: ticket.resolved_at,
    first_response_at: null, sent: 1, moved: 0, recorded: 1,
  });
  const waiver = () => one('SELECT first_response_waived FROM ticket_sla WHERE ticket_id=?', item.id);
  const firstResponse = async () => (await ok('agent', item.path + '/sla')).sla.firstResponse.status;
  const listed = async filter => (await ok('agent', 'tickets?due=' + filter)).tickets.some(row => row.id === item.id);
  const report = () => ok('admin', 'reports?from=' + encodeURIComponent(ticket.created_at));
  assert.equal((await waiver()).first_response_waived, 1);
  assert.equal(await firstResponse(), 'not_applicable');
  for (const filter of ['any', 'first_response', 'first_response&dueState=open', 'first_response&dueState=completed']) {
    assert.equal(await listed(filter), false, filter);
  }
  assert.equal(await listed('resolution&dueState=completed'), true);
  const totals = await report();
  assert.equal(totals.counts.total, 1);
  assert.equal(totals.sla.first_response.eligible, 0);
  assert.equal(totals.sla.first_response.denominator, 0);
  assert.equal(totals.sla.resolution.eligible, 1);
  const result = await ok('requester', item.path + '/survey', { rating: 5 });
  assert.equal(result.survey.rating, 5);
  assert.equal((await ok('requester', item.path)).ticket.can_answer_survey, false);
  await ok('agent', item.path, {
    version: ticket.version, status: 'open', category: incident.category, impact: 1, urgency: 1,
    groupId: 'helpdesk', assigneeId: null, tags: '',
  }, undefined, 'PATCH');
  assert.equal((await waiver()).first_response_waived, 0);
  assert.notEqual(await firstResponse(), 'not_applicable');
  assert.equal(await listed('first_response'), true);
  assert.equal((await report()).sla.first_response.eligible, 1);
  const past = await ok('admin', 'reports?from=' + ticket.created_at + '&to=' + ticket.resolved_at);
  assert.equal(past.sla.first_response.eligible, 0);
  assert.equal(past.summary.resolved_count, 1);
  assert.equal(past.mttr.sample, 1);
  assert.ok(!(await ok('requester', item.path)).ticket.assist_followup?.canRespond);
  await ok('agent', item.path + '/replies', { body: '状況を確認します。', visibility: 'public' });
  assert.ok((await state(item.id)).first_response_at);
});

test('after self-resolution a staff courtesy reply cannot turn the waiver into an SLA success', async () => {
  const item = await answered();
  const { ticket } = await respond(item, 'resolved');
  const { ticket: updated } = await ok('agent', item.path + '/replies', { body: 'ご確認ありがとうございます。', visibility: 'public' });
  assert.ok((await state(item.id)).first_response_at);
  const { ticket: closed } = await ok('requester', item.path + '/resolution', { action: 'confirm', version: updated.version });
  assert.equal(closed.status, 'closed');
  const { sla } = await ok('agent', item.path + '/sla');
  assert.equal(sla.firstResponse.status, 'not_applicable');
  const report = await ok('admin', 'reports?from=' + encodeURIComponent(ticket.created_at));
  assert.equal(report.sla.first_response.eligible, 0);
  const { ticket: reopened } = await ok('requester', item.path + '/resolution', { action: 'reopen', version: closed.version });
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.assist_followup.canRespond, false);
  assert.equal(reopened.assist_followup.reopened,true);
  assert.equal((await ok('agent',item.path)).ticket.assist_followup.reopened,true);
  assert.ok((await ok('agent', item.path + '/sla')).sla.firstResponse.completedAt);
});

test('a local unresolved decision transfers once under the configured policy', async () => {
  await routing();
  const before = await calls();
  const item = await answered();
  const key = crypto.randomUUID();
  const { ticket, replies } = await respond(item, 'unresolved', key);
  checkRecorded(ticket, 'unresolved', 'transferred');
  assert.deepEqual(await state(item.id), {
    status: 'open', group_id: 'platform', resolved_at: null, first_response_at: null, sent: 1, moved: 1, recorded: 1,
  });
  assert.equal(replies.length, 2);
  const follow = replies.find(r => r.id !== item.input.replyId);
  assert.ok(follow.body && !follow.auto_reply);
  assert.equal(follow.body, '解決しなかったため、担当者の対応を希望します。');
  assert.deepEqual(await one('SELECT author_id,visibility FROM replies WHERE id=?', follow.id),
    { author_id: 'requester', visibility: 'public' });
  const replay = await respond(item, 'unresolved', key);
  assert.equal(replay.replies.length, 2);
  assert.equal(replay.ticket.version, ticket.version);
  assert.equal(await calls(), before);

  const { status, handoff } = await ok('platform-agent', item.path + '/assist');
  assert.deepEqual([status, handoff.provider, handoff.canAccept], ['transferred', 'local', true]);
  assert.equal((await api('agent', item.path + '/assist')).status, 404);
  await ok('platform-agent', item.path + '/assist/accept', {});
  assert.equal((await state(item.id)).first_response_at, null);
  await ok('admin', 'deliveries/process', { limit: 100 });
  assert.ok(await one(`SELECT 1 FROM delivery_events e JOIN delivery_messages m ON m.event_id=e.id
    WHERE e.aggregate_id=? AND e.event_type='ticket.assignment.changed' AND m.recipient_user_id='platform-agent'`, item.id));
  const event = await one(`SELECT count(*) n FROM delivery_events WHERE aggregate_id=?
    AND event_type='ticket.reply.public' AND actor_id='requester'`, item.id);
  assert.equal(event.n, 1);
  const audit = (await ok('admin', 'audit')).events.filter(e => e.target_id === item.id);
  for (const action of ['ticket.assist.outcome', 'ticket.escalation.transfer']) {
    assert.equal(audit.filter(e => e.action === action).length, 1);
  }
  const outcome = audit.find(e => e.action === 'ticket.assist.outcome');
  const transfer = audit.find(e => e.action === 'ticket.escalation.transfer');
  assert.equal(outcome.actor, follow.author);
  const detail = JSON.parse(transfer.detail);
  assert.deepEqual([detail.provider, detail.decision, detail.sourceEvent], ['local', 'unresolved', outcome.event_id]);
});

test('disabled, revised, ambiguous, unmatched or unavailable routes keep the request at the helpdesk', async () => {
  const before = await calls();
  for (const change of ['off', 'revision', 'ambiguous', 'unmatched', 'absence']) {
    const policyRoutes = change === 'ambiguous' ? [...routes, { groupId: 'apps', keywords: ['TS2307'] }]
      : change === 'unmatched' ? [{ groupId: 'platform', keywords: ['OtherApp'] }] : routes;
    await routing({ routes: policyRoutes });
    const item = await answered();
    let absence;
    if (change === 'off') await routing({ provider: 'off', followUp: false });
    if (change === 'revision') {
      await routing({ followUp: false });
      await routing();
    }
    if (change === 'absence') {
      absence = await ok('platform-agent', 'absences', {
        standInId: 'agent', startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 3600000).toISOString(),
      });
    }
    try {
      const { ticket } = await respond(item, 'unresolved');
      checkRecorded(ticket, 'unresolved', 'helpdesk');
      assert.equal(ticket.group_id, 'helpdesk', change);
      assert.equal((await state(item.id)).moved, 0, change);
    } finally {
      if (absence) await ok('platform-agent', 'absences/' + absence.targetId + '/cancel', {});
    }
  }
  assert.equal(await calls(), before);
});

test('ordinary replies, private staff notes and edits cancel the prompt without inferring an outcome', async () => {
  await routing();
  for (const change of ['requester', 'agent', 'note', 'edit']) {
    const item = await answered();
    if (change === 'edit') {
      await ok('agent', item.path, {
        version: item.input.version, status: 'open', category: incident.category, impact: 1, urgency: 1,
        groupId: 'helpdesk', assigneeId: null, tags: 'triage',
      }, undefined, 'PATCH');
    } else {
      await ok(change === 'note' ? 'agent' : change, item.path + '/replies', {
        body: '解決しませんでした。', visibility: change === 'note' ? 'private' : 'public',
      });
    }
    const { ticket } = await ok('requester', item.path);
    assert.ok(!ticket.assist_followup?.canRespond, change);
    assert.equal(ticket.assist_followup.exchange,undefined);
    const {exchange,outcome}= (await ok('agent',item.path)).ticket.assist_followup;
    assert.equal(outcome,null);
    assert.equal(exchange.requesterReply,change==='requester'?'解決しませんでした。':null);
    assert.equal(exchange.lastSpeaker,['requester','agent'].includes(change) ? change==='agent'?'staff':'requester' : null);
    const stale = { ...item.input, version: ticket.version, outcome: 'unresolved' };
    assert.equal((await api('requester', item.url, stale)).status, 409, change);
    const row = await state(item.id);
    assert.equal(row.recorded, 0);
    assert.equal(row.moved, 0);
  }
});

test('merging disables old responses for both the source and destination', async () => {
  await routing();
  const source = await answered();
  const target = await answered();
  await ok('agent', source.path + '/merge', {
    targetId: target.id, sourceVersion: source.input.version, targetVersion: target.input.version, reason: '同じ問い合わせ',
  });
  for (const item of [source, target]) {
    const { ticket } = await ok('requester', item.path);
    assert.ok(!ticket.assist_followup?.canRespond);
    const body = { ...item.input, version: ticket.version, outcome: 'resolved' };
    assert.equal((await api('requester', item.url, body)).status, 409);
    assert.equal((await state(item.id)).recorded, 0);
  }
});

test('two conflicting answers in flight commit exactly one outcome and one matching ticket transition', async () => {
  await routing();
  const item = await answered();
  const outcomes = ['resolved', 'unresolved'];
  const responses = await Promise.all(outcomes.map(outcome => api('requester', item.url, { ...item.input, outcome })));
  const winner = responses.findIndex(response => response.ok);
  assert.ok(winner >= 0);
  assert.equal(responses[1 - winner].status, 409);
  const { ticket } = await ok('requester', item.path);
  const resolved = outcomes[winner] === 'resolved';
  checkRecorded(ticket, outcomes[winner], resolved ? 'resolved' : 'transferred');
  const row = await state(item.id);
  assert.equal(row.recorded, 1);
  assert.equal(row.moved, Number(!resolved));
  assert.equal(row.status, resolved ? 'resolved' : 'open');
  assert.equal(row.first_response_at, null);
  assert.equal(row.sent, 1);
});

test('a repeated operation cannot create another reply or transfer, or be reused on a second ticket', async () => {
  await routing();
  const item = await answered();
  const key = crypto.randomUUID();
  const [first, replay] = await Promise.all([respond(item, 'unresolved', key), respond(item, 'unresolved', key)]);
  assert.equal(first.ticket.version, replay.ticket.version);
  assert.deepEqual(first.replies.map(r => r.id), replay.replies.map(r => r.id));
  assert.equal(first.replies.length, 2);
  const other = await answered();
  assert.equal((await api('requester', other.url, { ...other.input, outcome: 'unresolved' }, key)).status, 409);
  assert.equal((await state(other.id)).recorded, 0);
  const saved = await state(item.id);
  assert.equal(saved.moved, 1);
  assert.equal(saved.recorded, 1);
});

test('optional progress is scoped to the exact outcome and survives handoff, retries and a long thread',async()=>{
  await routing();
  const item=await answered();
  const key=crypto.randomUUID();
  const input={...item.input,outcome:'unresolved',attempt:'blocked'};
  const send=(patch={})=>api('requester',item.url,{...input,...patch},key);
  for (const patch of [{outcome:'resolved'},{attempt:'custom text'},{attempt:null}]) {
    assert.equal((await send(patch)).status,400);
  }
  assert.equal((await send()).ok,true);
  assert.equal((await send()).ok,true);
  assert.equal((await send({attempt:'completed'})).status,409);
  const owner=await ok('requester',item.path);
  assert.equal(owner.ticket.assist_followup.attempt,'blocked');
  assert.equal(owner.ticket.assist_followup.exchange,undefined);
  assert.equal(owner.replies.length,2);
  assert.equal(owner.replies.find(r=>!r.auto_reply).body,'解決しなかったため、担当者の対応を希望します。');
  assert.equal((await api('agent',item.path)).status,404);
  const staff=async()=>(await ok('platform-agent',item.path)).ticket.assist_followup;
  const follow=await staff();
  assert.equal(follow.attempt,'blocked');
  assert.equal(follow.exchange.articleVersion,1);
  assert.equal(follow.exchange.guidance,article.body);
  assert.equal(follow.exchange.requesterReply,null);
  assert.equal(follow.exchange.lastSpeaker,null);
  await ok('requester',item.path+'/replies',{body:'2番目の手順で停止します。',visibility:'public'});
  await app.db.batch(Array.from({length:101},()=>app.db.prepare(`INSERT INTO replies
    (id,ticket_id,author_id,visibility,body,created_at) VALUES (?,?,'platform-agent','private','private only',?)`)
    .bind(crypto.randomUUID(),item.id,new Date().toISOString())));
  const page=await ok('platform-agent',item.path);
  assert.equal(page.truncated,true);
  const exchange=page.ticket.assist_followup.exchange;
  assert.equal(exchange.guidance,article.body);
  assert.equal(exchange.requesterReply,'2番目の手順で停止します。');
  assert.equal(exchange.lastSpeaker,'requester');
  assert.doesNotMatch(JSON.stringify(exchange),/private only/);
  await ok('platform-agent',item.path+'/replies',{body:'確認中です。',visibility:'public'});
  assert.equal((await staff()).exchange.lastSpeaker,'staff');
});
