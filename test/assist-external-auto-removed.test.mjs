import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixture } from '../local/assist-fixture.mjs';
import { inquiry, publish, toggle } from '../local/policy-auto-fixture.mjs';
import { start } from '../local/runtime.mjs';

const article = fixture.articles[0];
const incident = {
  kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
  title: fixture.title, description: fixture.description,
};
const routeIncident = {
  ...incident, title: 'BuildRunner で処理が進まない', description: 'ジョブが待機したままです。調査してください。',
};
const oldScope = {
  draft: ['title', 'description', 'kind', 'category',
    'articles.id', 'articles.version', 'articles.title', 'articles.body',
    'groups.id', 'groups.name'],
  policy: ['title', 'description', 'clause.id', 'clause.text', 'article'],
  reply: ['title', 'description', 'kind', 'category',
    'articles.id', 'articles.version', 'articles.title', 'articles.body'],
  routing: ['title', 'description', 'kind', 'category',
    'articles.id', 'articles.version', 'articles.title', 'articles.body',
    'groups.id', 'groups.name'],
  knowledge: ['mode', 'resolution', 'article.title', 'article.body'],
};

async function setup(t, { oldApproval = true } = {}) {
  let outbound = 0;
  const app = await start({
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-go-key' },
    outboundService: async request => {
      outbound++;
      const body = await request.json();
      const input = JSON.parse(body.messages[1].content);
      const groupId = input.groups?.[0]?.id ?? null;
      const answer = input.articles?.length
        ? { action: 'answer', articleId: input.articles[0].id, groupId: null,
          draft: '担当者の下書き', reason: '根拠記事があります。' }
        : { action: 'escalate', articleId: null, groupId,
          draft: '担当者へ確認します。', reason: '担当者が必要です。' };
      return Response.json({ model: body.model, choices: [{ finish_reason: 'stop',
        message: { content: JSON.stringify(answer) } }] });
    },
  });
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  const cookies = {};
  async function request(who, path, body, method = body ? 'POST' : 'GET', key = crypto.randomUUID()) {
    return fetch(origin + '/api/v1/' + path, {
      method, body: JSON.stringify(body),
      headers: { origin, cookie: cookies[who] ?? '', 'content-type': 'application/json', 'idempotency-key': key },
    });
  }
  async function api(...args) {
    const response = await request(...args);
    const data = await response.json();
    assert.ok(response.ok, args[1] + ' ' + response.status + ' ' + JSON.stringify(data));
    return data;
  }
  for (const persona of ['requester', 'agent', 'admin', 'platform-agent']) {
    const response = await request(persona, 'local/login', { persona });
    assert.equal(response.status, 200);
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
  const { targetId: articleId } = await api('admin', 'articles', {
    title: article.title, body: article.body, category: 'IT/開発', visibility: 'company', publication: 'publish',
  });
  const { targetId: setupTicket } = await api('requester', 'tickets', {
    title: 'legacy approval setup', description: '承認行の準備です。', kind: 'incident',
    category: 'device', impact: 1, urgency: 2,
  });
  if (oldApproval) {
    const operation = await app.db.prepare(`SELECT event_id FROM operations
      WHERE action='ticket.create' AND target_id=? ORDER BY occurred_at DESC LIMIT 1`).bind(setupTicket).first();
    assert.ok(operation);
    await app.db.prepare(`INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at)
      VALUES (1,'openai','https://api.openai.com/v1/chat/completions','gpt-6.1-terra',?,?,?)`)
      .bind(JSON.stringify(oldScope), operation.event_id, new Date().toISOString()).run();
  }
  const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
  const calls = () => outbound;
  async function until(read, description) {
    for (let i = 0; i < 300; i++) {
      const row = await read();
      if (row) return row;
      await wait(20);
    }
    assert.fail('Timed out waiting for ' + description);
  }
  async function settled(id) {
    await until(() => one(`SELECT 1 FROM ticket_assist_runs s
      LEFT JOIN assist_reply_jobs j ON j.ticket_id=s.ticket_id
      LEFT JOIN assist_routing_jobs r ON r.ticket_id=s.ticket_id
      WHERE s.ticket_id=? AND s.state<>'pending' AND coalesce(j.state,'kept') NOT IN ('pending','running')
        AND coalesce(r.state,'kept') NOT IN ('pending','running')`, id), id);
    return one(`SELECT t.status,t.version,t.group_id,t.assignee_id,
      (SELECT count(*) FROM replies WHERE ticket_id=t.id AND author_id='surf-assist') sent,
      (SELECT count(*) FROM assist_escalations WHERE ticket_id=t.id) moved
      FROM tickets t WHERE t.id=?`, id);
  }
  async function configure(path, settings) {
    const current = await api('admin', path);
    return api('admin', path, { version: current.version, ...settings }, 'PUT');
  }
  return { app, request, api, one, calls, until, settled, configure, articleId, cookies };
}

function sqlText(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

test('ticket creation, dialogue, handoff acceptance and unresolved follow-up send nothing to an old approved external provider', async t => {
  const s = await setup(t);
  assert.equal(s.calls(), 0);
  const chat = await s.api('requester', 'tickets', { ...incident, externalAssist: ['openai'] });
  await s.settled(chat.targetId);
  assert.equal((await s.one("SELECT count(*) n FROM replies WHERE ticket_id=? AND author_id='surf-assist'", chat.targetId)).n, 0);
  assert.equal((await s.one('SELECT count(*) n FROM assist_reply_jobs WHERE ticket_id=?', chat.targetId)).n, 0);
  assert.equal(s.calls(), 0);

  await s.configure('assist/auto-reply', {
    provider: 'local', articles: [{ id: s.articleId, version: 1, keyword: 'TypeScript' }],
  });
  const dialogue = await s.api('requester', 'tickets', {
    title: '作業中にエラーが出ます', description: '初回の作業で先に進めません。',
    kind: 'incident', category: 'other', impact: 1, urgency: 1, autoReply: 'local', dialogue: true,
    externalAssist: ['openai'],
  });
  const dialoguePath = 'tickets/' + dialogue.targetId;
  await s.until(async () => (await s.api('requester', dialoguePath)).ticket.assist_dialog?.state === 'asking', 'dialogue question');
  const first = await s.api('requester', dialoguePath + '/assist/dialog', {
    version: 1, step: 1, action: 'answer', answer: 'TypeScript',
  });
  assert.equal(first.ticket.assist_dialog.question, 'symptom');
  const second = await s.api('requester', dialoguePath + '/assist/dialog', {
    version: 1, step: 2, action: 'answer', answer: 'TS2307',
  });
  assert.equal(second.ticket.assist_dialog.state, 'answered');
  assert.equal(s.calls(), 0);

  await s.configure('assist/escalation', {
    provider: 'local', routes: [{ groupId: 'platform', keywords: ['BuildRunner', 'TypeScript'] }], followUp: true,
  });
  const route = await s.api('requester', 'tickets', routeIncident);
  const moved = await s.settled(route.targetId);
  assert.equal(moved.moved, 1);
  assert.equal(moved.group_id, 'platform');
  const accepted = await s.api('platform-agent', 'tickets/' + route.targetId + '/assist/accept', {});
  assert.equal(accepted.status, 'transferred');
  assert.ok(accepted.handoff.acceptedAt);
  assert.equal(s.calls(), 0);

  const replied = await s.api('requester', 'tickets', { ...incident, autoReply: 'local' });
  await s.until(() => s.one("SELECT 1 FROM replies WHERE ticket_id=? AND author_id='surf-assist'", replied.targetId), 'local reply');
  const outcome = await s.api('requester', 'tickets/' + replied.targetId + '/assist/outcome', {
    version: 2, replyId: (await s.one('SELECT reply_id FROM assist_reply_jobs WHERE ticket_id=?', replied.targetId)).reply_id,
    outcome: 'unresolved',
  });
  assert.equal(outcome.ticket.assist_followup.handling, 'transferred');
  assert.equal(outcome.ticket.group_id, 'platform');
  assert.equal(s.calls(), 0);
});

test('stored external normal, limited and shadow policies never reply, transfer or switch to local', async t => {
  const s = await setup(t);
  const replyVersion = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v + 1;
  const routingVersion = (await s.one('SELECT max(version) v FROM assist_routing_policies')).v + 1;
  const articles = JSON.stringify([{ id: s.articleId, version: 1, keywords: ['TypeScript'] }]);
  const routes = JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner', 'TypeScript'] }]);
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(replyVersion, 'openai', articles, new Date().toISOString()),
    s.app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(routingVersion, 'openai', routes, new Date().toISOString()),
  ]);
  const normalId = (await s.api('requester', 'tickets', { ...incident, autoReply: 'local' })).targetId;
  const normal = await s.settled(normalId);
  assert.deepEqual([normal.sent, normal.moved, normal.group_id], [0, 0, 'helpdesk']);
  assert.equal((await s.one('SELECT count(*) n FROM assist_reply_jobs WHERE ticket_id=?', normalId)).n, 0);
  const routingId = (await s.api('requester', 'tickets', routeIncident)).targetId;
  const routing = await s.settled(routingId);
  assert.equal(routing.moved, 0);
  assert.equal(routing.group_id, 'helpdesk');
  assert.equal((await s.one('SELECT count(*) n FROM assist_routing_jobs WHERE ticket_id=?', routingId)).n, 0);

  const modeVersion = (await s.one('SELECT max(version) v FROM assist_modes')).v + 1;
  const scopes = [
    { id: crypto.randomUUID(), category: 'other', kind: 'incident', action: 'answer',
      target: s.articleId, revision: 1, policy: replyVersion },
    { id: crypto.randomUUID(), category: 'other', kind: 'incident', action: 'transfer',
      target: 'platform', policy: routingVersion },
  ];
  await s.app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (?,?,?,?)`)
    .bind(modeVersion, 'normal', JSON.stringify(scopes), new Date().toISOString()).run();
  const limitedReply = await s.settled((await s.api('requester', 'tickets', {
    ...incident, kind: 'incident', category: 'other', autoReply: 'local', limitedVersion: modeVersion,
  })).targetId);
  assert.deepEqual([limitedReply.sent, limitedReply.moved, limitedReply.group_id], [0, 0, 'helpdesk']);
  const limitedRoute = await s.settled((await s.api('requester', 'tickets', {
    ...routeIncident, kind: 'incident', category: 'other', autoReply: 'local', limitedVersion: modeVersion,
  })).targetId);
  assert.deepEqual([limitedRoute.sent, limitedRoute.moved, limitedRoute.group_id], [0, 0, 'helpdesk']);

  const shadowVersion = modeVersion + 1;
  await s.app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (?,?,NULL,?)`)
    .bind(shadowVersion, 'shadow', new Date().toISOString()).run();
  const shadowId = (await s.api('requester', 'tickets', {
    ...incident, kind: 'incident', category: 'other', autoReply: 'local', shadowVersion,
  })).targetId;
  const shadow = await s.settled(shadowId);
  assert.deepEqual([shadow.sent, shadow.moved, shadow.group_id], [0, 0, 'helpdesk']);
  const shadowRow = await s.one('SELECT ai,result FROM assist_shadow_decisions WHERE id=?', shadowId);
  assert.ok(shadowRow);
  assert.deepEqual(shadowRow, { ai: 'skipped', result: 'skipped' });
  assert.equal(s.calls(), 0);

  const replySettings = await s.api('admin', 'assist/auto-reply');
  assert.equal(replySettings.retired, true);
  assert.equal(replySettings.version, replyVersion);
  assert.equal(replySettings.provider, 'openai');
  assert.equal('providers' in replySettings, false);
  assert.equal('unapproved' in replySettings, false);
  const routingSettings = await s.api('admin', 'assist/escalation');
  assert.equal(routingSettings.retired, true);
  assert.equal(routingSettings.version, routingVersion);
  assert.equal(routingSettings.provider, 'openai');
  assert.equal('providers' in routingSettings, false);
  assert.equal('unapproved' in routingSettings, false);
  const mode = await s.api('admin', 'assist/mode');
  assert.deepEqual([mode.ready.reply, mode.ready.routing, mode.effectiveReply, mode.effectiveRouting],
    [false, false, 'off', 'off']);
  const providers = await s.api('requester', 'assist/providers');
  assert.deepEqual([providers.autoProvider, providers.autoReplyProvider], [null, null]);

  // Local policies and a local limited approval work for the same inputs.
  const localReply = replyVersion + 1;
  const localRouting = routingVersion + 1;
  const controlMode = shadowVersion + 1;
  const controlScopes = [
    { id: crypto.randomUUID(), category: 'other', kind: 'incident', action: 'answer',
      target: s.articleId, revision: 1, policy: localReply },
    { id: crypto.randomUUID(), category: 'other', kind: 'incident', action: 'transfer',
      target: 'platform', policy: localRouting },
  ];
  const now = new Date().toISOString();
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(localReply, 'local', articles, now),
    s.app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(localRouting, 'local', routes, now),
    s.app.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,created_at) VALUES (?,?,?,?)`)
      .bind(controlMode, 'normal', JSON.stringify(controlScopes), now),
  ]);
  const controlReply = await s.settled((await s.api('requester', 'tickets', {
    ...incident, kind: 'incident', category: 'other', autoReply: 'local', limitedVersion: controlMode,
  })).targetId);
  assert.deepEqual([controlReply.sent, controlReply.moved, controlReply.group_id], [1, 0, 'helpdesk']);
  const controlRoute = await s.settled((await s.api('requester', 'tickets', {
    ...routeIncident, kind: 'incident', category: 'other', autoReply: 'local', limitedVersion: controlMode,
  })).targetId);
  assert.deepEqual([controlRoute.sent, controlRoute.moved, controlRoute.group_id], [0, 1, 'platform']);
  assert.equal(s.calls(), 0);
});

test('legacy pending and running jobs finish without sending, replying or routing', async t => {
  const s = await setup(t);
  const externalReplyVersion = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v + 1;
  const externalRoutingVersion = (await s.one('SELECT max(version) v FROM assist_routing_policies')).v + 1;
  const articles = JSON.stringify([{ id: s.articleId, version: 1, keywords: ['TypeScript'] }]);
  const routes = JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner', 'TypeScript'] }]);
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(externalReplyVersion, 'openai', articles, new Date().toISOString()),
    s.app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(externalRoutingVersion, 'openai', routes, new Date().toISOString()),
  ]);
  for (const state of ['pending', 'running']) {
    const marker = 'legacy-job-' + state;
    const started = state === 'running' ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : 'NULL';
    await s.app.db.prepare(`CREATE TRIGGER test_legacy_jobs_${state} AFTER INSERT ON ticket_assist_runs
      WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${marker}%')
      BEGIN
        INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,started_at)
        VALUES(NEW.ticket_id,NEW.id,${externalReplyVersion},'openai','${state}',${started});
        INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state,started_at)
        VALUES(NEW.ticket_id,NEW.id,${externalRoutingVersion},'openai','${state}',${started});
      END`).run();
    try {
      const id = (await s.api('requester', 'tickets', {
        ...incident, title: marker + ' ' + fixture.title,
      })).targetId;
      const row = await s.settled(id);
      assert.equal(row.sent, 0);
      assert.equal(row.moved, 0);
      assert.equal(row.group_id, 'helpdesk');
      const replyJob = await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', id);
      assert.deepEqual(replyJob, { state: 'kept', outcome: 'changed' }, state + ' reply');
      const routingJob = await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', id);
      assert.deepEqual(routingJob, { state: 'kept', outcome: 'no_escalation' }, state + ' routing');
    } finally {
      await s.app.db.prepare(`DROP TRIGGER test_legacy_jobs_${state}`).run();
    }
  }
  assert.equal(s.calls(), 0);

  // The final reply guard also blocks a local job pinned to an external policy.
  const trigger = 'legacy-local-job';
  await s.app.db.prepare(`CREATE TRIGGER test_legacy_local_job AFTER INSERT ON ticket_assist_runs
    WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${trigger}%')
    BEGIN
      INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      VALUES(NEW.ticket_id,NEW.id,${externalReplyVersion},'local','pending');
    END`).run();
  try {
    const id = (await s.api('requester', 'tickets', { ...incident, title: trigger + ' ' + fixture.title })).targetId;
    const row = await s.settled(id);
    assert.equal(row.sent, 0);
    assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', id),
      { state: 'kept', outcome: 'changed' });
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_legacy_local_job').run();
  }

  // A local policy with an external legacy consent also cannot post a reply.
  const localReplyVersion = externalReplyVersion + 1;
  await s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
    .bind(localReplyVersion, 'local', articles, new Date().toISOString()).run();
  const extJob = 'legacy-external-job';
  await s.app.db.prepare(`CREATE TRIGGER test_legacy_external_job AFTER INSERT ON ticket_assist_runs
    WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${extJob}%')
    BEGIN
      INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      VALUES(NEW.ticket_id,NEW.id,${localReplyVersion},'openai','pending');
    END`).run();
  try {
    const id = (await s.api('requester', 'tickets', { ...incident, title: extJob + ' ' + fixture.title })).targetId;
    const row = await s.settled(id);
    assert.equal(row.sent, 0);
    assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', id),
      { state: 'kept', outcome: 'changed' });
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_legacy_external_job').run();
  }
  assert.equal(s.calls(), 0);
});

test('legacy routing final guards block external policy and external consent, and follow-up guards block external follow-up policies', async t => {
  const s = await setup(t);
  const replyPolicy = async provider => {
    const version = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v + 1;
    await s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(version, provider, JSON.stringify([{ id: s.articleId, version: 1, keywords: ['TypeScript'] }]),
        new Date().toISOString()).run();
    return version;
  };
  const routingPolicy = async (provider, followUp = false) => {
    const version = (await s.one('SELECT max(version) v FROM assist_routing_policies')).v + 1;
    await s.app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at,follow_up) VALUES (?,?,?,?,?)`)
      .bind(version, provider, JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner', 'TypeScript'] }]),
        new Date().toISOString(), Number(followUp)).run();
    return version;
  };
  // The same route input transfers with a local routing setting.
  await routingPolicy('local');
  const controlId = (await s.api('requester', 'tickets', {
    ...routeIncident, title: 'local-route-control BuildRunner',
  })).targetId;
  const control = await s.settled(controlId);
  assert.equal(control.moved, 1);
  assert.equal(control.group_id, 'platform');
  // External routing policy with local (null) consent.
  const extRouting = await routingPolicy('openai');
  await replyPolicy('openai');
  for (const state of ['running', 'pending']) {
    const marker = 'legacy-route-policy-' + state;
    const trigger = 'test_legacy_route_policy_' + state;
    await s.app.db.prepare(`CREATE TRIGGER ${trigger} AFTER INSERT ON ticket_assist_runs
      WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${marker}%')
      BEGIN
        INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state)
        VALUES(NEW.ticket_id,NEW.id,${extRouting},NULL,'${state}');
      END`).run();
    try {
      const id = (await s.api('requester', 'tickets', { ...routeIncident, title: marker + ' BuildRunner' })).targetId;
      const moved = await s.settled(id);
      assert.equal(moved.moved, 0, state);
      const job = await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', id);
      assert.deepEqual(job, { state: 'kept', outcome: 'changed' }, state);
    } finally {
      await s.app.db.prepare(`DROP TRIGGER ${trigger}`).run();
    }
  }
  // Use a local routing policy with external consent.
  await routingPolicy('local');
  const marker2 = 'legacy-consent-route';
  await s.app.db.prepare(`CREATE TRIGGER test_legacy_consent_route AFTER INSERT ON assist_routing_jobs
    WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${marker2}%')
    BEGIN
      UPDATE assist_routing_jobs SET consent='openai' WHERE ticket_id=NEW.ticket_id;
    END`).run();
  try {
    const id = (await s.api('requester', 'tickets', { ...routeIncident, title: marker2 + ' BuildRunner' })).targetId;
    const result = await s.settled(id);
    assert.equal(result.moved, 0);
    const job = await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', id);
    assert.deepEqual(job, { state: 'kept', outcome: 'changed' });
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_legacy_consent_route').run();
  }
  assert.equal(s.calls(), 0);

  // A follow-up reply job pinned to an external follow-up policy does not transfer.
  const followExt = await routingPolicy('openai', true);
  await replyPolicy('local');
  const marker3 = 'legacy-followup-policy';
  await s.app.db.prepare(`CREATE TRIGGER test_legacy_followup_policy AFTER INSERT ON assist_reply_jobs
    WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${marker3}%')
    BEGIN
      UPDATE assist_reply_jobs SET followup_version=${followExt} WHERE ticket_id=NEW.ticket_id;
    END`).run();
  try {
    const id = (await s.api('requester', 'tickets', {
      ...incident, title: marker3 + ' ' + fixture.title, autoReply: 'local',
    })).targetId;
    await s.until(() => s.one("SELECT 1 FROM replies WHERE ticket_id=? AND author_id='surf-assist'", id), 'legacy followup reply');
    const replyId = (await s.one('SELECT reply_id FROM assist_reply_jobs WHERE ticket_id=?', id)).reply_id;
    const outcome = await s.api('requester', 'tickets/' + id + '/assist/outcome', {
      version: 2, replyId, outcome: 'unresolved',
    });
    assert.equal(outcome.ticket.assist_followup.handling, 'helpdesk');
    assert.equal(outcome.ticket.group_id, 'helpdesk');
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_legacy_followup_policy').run();
  }

  // A local follow-up job with an external legacy consent does not transfer.
  await routingPolicy('local', true);
  await replyPolicy('local');
  await s.configure('assist/escalation', {
    provider: 'local', followUp: true, routes: [{ groupId: 'platform', keywords: ['TypeScript'] }],
  });
  await s.configure('assist/auto-reply', {
    provider: 'local', articles: [{ id: s.articleId, version: 1, keyword: 'TypeScript' }],
  });
  const marker4 = 'legacy-followup-consent';
  await s.app.db.prepare(`CREATE TRIGGER test_legacy_followup_consent AFTER INSERT ON assist_routing_jobs
    WHEN EXISTS (SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title LIKE '${marker4}%')
    BEGIN
      UPDATE assist_routing_jobs SET consent='openai' WHERE ticket_id=NEW.ticket_id;
    END`).run();
  try {
    const id = (await s.api('requester', 'tickets', {
      ...incident, title: marker4 + ' ' + fixture.title, autoReply: 'local',
    })).targetId;
    await s.until(() => s.one("SELECT 1 FROM replies WHERE ticket_id=? AND author_id='surf-assist'", id), 'consent followup reply');
    const replyId = (await s.one('SELECT reply_id FROM assist_reply_jobs WHERE ticket_id=?', id)).reply_id;
    const outcome = await s.api('requester', 'tickets/' + id + '/assist/outcome', {
      version: 2, replyId, outcome: 'unresolved',
    });
    assert.equal(outcome.ticket.assist_followup.handling, 'helpdesk');
    assert.equal(outcome.ticket.group_id, 'helpdesk');
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_legacy_followup_consent').run();
  }
  assert.equal(s.calls(), 0);
});

test('legacy external dialogue jobs and policies are never shown as actionable or accepted', async t => {
  const s = await setup(t);
  const addPolicy = async provider => {
    const version = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v + 1;
    await s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(version, provider, JSON.stringify([{ id: s.articleId, version: 1, keywords: ['TypeScript'] }]),
        new Date().toISOString()).run();
    return version;
  };
  const legacyDialogue = async (provider, policyVersion) => {
    const id = (await s.api('requester', 'tickets', {
      title: '作業中にエラーが出ます', description: '初回の作業で先に進めません。',
      kind: 'incident', category: 'other', impact: 1, urgency: 1,
    })).targetId;
    const run = await s.until(() => s.one(`SELECT id FROM ticket_assist_runs
      WHERE ticket_id=? AND state='ready' ORDER BY rowid DESC LIMIT 1`, id), 'ready run');
    await s.app.db.batch([
      s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,dialogue,state)
        VALUES(?,?,?,?,1,'pending')`).bind(id, run.id, policyVersion, provider),
      s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,started_at)
        VALUES(?,?,'service',1,'asking',?)`).bind(id, run.id, new Date().toISOString()),
    ]);
    const view = await s.api('requester', 'tickets/' + id);
    assert.equal(view.ticket.assist_dialog?.state, 'human');
    const snapshot = async () => JSON.stringify((await s.app.db.batch([
      s.app.db.prepare('SELECT * FROM assist_reply_jobs WHERE ticket_id=?').bind(id),
      s.app.db.prepare('SELECT * FROM assist_dialogs WHERE ticket_id=?').bind(id),
      s.app.db.prepare('SELECT * FROM tickets WHERE id=?').bind(id),
      s.app.db.prepare('SELECT count(*) n FROM operations'),
      s.app.db.prepare('SELECT count(*) n FROM replies WHERE ticket_id=?').bind(id),
    ])).map(result => result.results));
    const before = await snapshot();
    const response = await s.request('requester', 'tickets/' + id + '/assist/dialog', {
      version: 1, step: 1, action: 'answer', answer: 'TypeScript',
    });
    assert.equal(response.status, 409);
    assert.equal(await snapshot(), before);
    assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', id),
      { state: 'pending', outcome: null });
    assert.equal((await s.one('SELECT state FROM assist_dialogs WHERE ticket_id=?', id)).state, 'asking');
  };
  const localVersion = await addPolicy('local');
  await legacyDialogue('openai', localVersion);
  const externalVersion = await addPolicy('openai');
  await legacyDialogue('local', externalVersion);
  const olderLocal = await addPolicy('local');
  const latestExternal = await addPolicy('openai');
  assert.ok(latestExternal > olderLocal);
  await legacyDialogue('local', olderLocal);
  assert.equal(s.calls(), 0);
});

test('stored external follow-up policy is not attached to local reply or policy reply jobs', async t => {
  const s = await setup(t);
  const routingVersion = (await s.one('SELECT max(version) v FROM assist_routing_policies')).v + 1;
  const replyVersion = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v + 1;
  const now = new Date().toISOString();
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_routing_policies
      (version,provider,routes,created_at,follow_up,policy_follow_up) VALUES (?,?,?,?,1,1)`)
      .bind(routingVersion, 'openai',
        JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner', 'TypeScript'] }]), now),
    s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(replyVersion, 'local',
        JSON.stringify([{ id: s.articleId, version: 1, keywords: ['TypeScript'] }]), now),
  ]);
  const replyTicket = await s.api('requester', 'tickets', { ...incident, autoReply: 'local' });
  await s.settled(replyTicket.targetId);
  assert.equal((await s.one('SELECT followup_version FROM assist_reply_jobs WHERE ticket_id=?', replyTicket.targetId))
    .followup_version, null);

  const policy = await publish(s.api);
  await toggle(s.api, policy);
  const { targetId: policyTicket } = await s.api('requester', 'tickets', { ...inquiry });
  await s.until(() => s.one('SELECT 1 FROM policy_auto_jobs WHERE ticket_id=?', policyTicket), 'policy reply job');
  const policyJob = await s.one('SELECT run_id,followup_version FROM policy_auto_jobs WHERE ticket_id=?', policyTicket);
  assert.equal(policyJob.followup_version, null);
  const policyReplyId = await s.until(async () => (await s.one(
    "SELECT id FROM replies WHERE ticket_id=? AND author_id='surf-assist'", policyTicket))?.id, 'policy reply');
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      VALUES (?,?,?,'openai','pending')`).bind(policyTicket, policyJob.run_id, replyVersion),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state)
      VALUES (?,?,?,NULL,'pending')`).bind(policyTicket, policyJob.run_id, routingVersion),
  ]);
  const current = await s.api('requester', 'tickets/' + policyTicket);
  await s.api('requester', 'tickets/' + policyTicket + '/assist/outcome', {
    version: current.ticket.version, replyId: policyReplyId, outcome: 'unresolved',
  });
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', policyTicket),
    { state: 'pending', outcome: null });
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', policyTicket),
    { state: 'pending', outcome: null });

  const localTicket = (await s.api('requester', 'tickets', { ...inquiry })).targetId;
  const localReplyId = await s.until(async () => (await s.one(
    "SELECT id FROM replies WHERE ticket_id=? AND author_id='surf-assist'", localTicket))?.id, 'second policy reply');
  const localJob = await s.one('SELECT run_id FROM policy_auto_jobs WHERE ticket_id=?', localTicket);
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      VALUES (?,?,?,'local','pending')`).bind(localTicket, localJob.run_id, replyVersion),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state)
      VALUES (?,?,1,NULL,'pending')`).bind(localTicket, localJob.run_id),
  ]);
  const localCurrent = await s.api('requester', 'tickets/' + localTicket);
  await s.api('requester', 'tickets/' + localTicket + '/assist/outcome', {
    version: localCurrent.ticket.version, replyId: localReplyId, outcome: 'unresolved',
  });
  assert.equal((await s.one('SELECT state FROM assist_reply_jobs WHERE ticket_id=?', localTicket)).state, 'pending');
  assert.equal((await s.one('SELECT state FROM assist_routing_jobs WHERE ticket_id=?', localTicket)).state, 'pending');
  assert.equal(s.calls(), 0);
});


test('external policy shadow decisions are not offered for limited-scope approval', async t => {
  const s = await setup(t);
  const mode = await s.api('admin', 'assist/mode');
  await s.api('admin', 'assist/mode', { version: mode.version, mode: 'shadow' }, 'PUT');
  const now = new Date().toISOString();
  const replyVersion = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v + 1;
  await s.app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
    .bind(replyVersion, 'openai', JSON.stringify([{ id: s.articleId, version: 1, keywords: ['TypeScript'] }]), now).run();
  const replyId = (await s.api('requester', 'tickets', {
    ...incident, category: 'other', shadowVersion: 2,
  })).targetId;
  const replyRun = await s.until(() => s.one(`SELECT id,article_id,article_version FROM ticket_assist_runs
    WHERE ticket_id=? AND state<>'pending' ORDER BY rowid DESC LIMIT 1`, replyId), 'shadow reply run');
  const articleId = replyRun.article_id ?? s.articleId;
  const articleVersion = replyRun.article_version ?? 1;
  await s.app.db.prepare(`INSERT INTO assist_reply_jobs
    (ticket_id,run_id,policy_version,provider,state,outcome,model,article_id,article_version,finished_at)
    VALUES (?,?,?,'openai','kept','shadow_answer','gpt-6.1-terra',?,?,?)`)
    .bind(replyId, replyRun.id, replyVersion, articleId, articleVersion, now).run();
  await s.api('agent', 'tickets/' + replyId + '/replies', {
    visibility: 'public', body: '担当者が確認しました。', articleId, articleVersion,
  });

  const routingVersion = (await s.one('SELECT max(version) v FROM assist_routing_policies')).v + 1;
  await s.app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
    .bind(routingVersion, 'openai', JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner'] }]), now).run();
  const routeId = (await s.api('requester', 'tickets', {
    ...routeIncident, category: 'other', shadowVersion: 2,
  })).targetId;
  const routeRun = await s.until(() => s.one(`SELECT id FROM ticket_assist_runs
    WHERE ticket_id=? AND state<>'pending' ORDER BY rowid DESC LIMIT 1`, routeId), 'shadow route run');
  await s.app.db.prepare(`INSERT INTO assist_routing_jobs
    (ticket_id,run_id,policy_version,consent,state,outcome,shadow_group_id,model,finished_at)
    VALUES (?,?,?,NULL,'kept','shadow_transfer','platform','gpt-6.1-terra',?)`)
    .bind(routeId, routeRun.id, routingVersion, now).run();
  const routeTicket = await s.api('admin', 'tickets/' + routeId);
  await s.api('admin', 'tickets/' + routeId, {
    version: routeTicket.ticket.version, status: routeTicket.ticket.status, category: 'other',
    impact: 1, urgency: 1, groupId: 'platform', assigneeId: null, tags: '',
  }, 'PATCH');

  // Both observations match what staff did; only the external policy excludes them.
  const decision = id => s.one('SELECT ai,result,policy,target FROM assist_shadow_decisions WHERE id=?', id);
  assert.deepEqual(await decision(replyId),
    { ai: 'answer', result: 'matched', policy: replyVersion, target: articleId });
  assert.deepEqual(await decision(routeId),
    { ai: 'transfer', result: 'matched', policy: routingVersion, target: 'platform' });

  const candidates = (await s.api('admin', 'reports/improvement')).candidates;
  assert.equal(candidates.some(item => item.action === 'answer' && item.category === 'other'
    && item.kind === 'incident' && item.target === articleId && item.revision === articleVersion), false);
  assert.equal(candidates.some(item => item.action === 'transfer' && item.category === 'other'
    && item.kind === 'incident' && item.target === 'platform'), false);
  assert.equal(s.calls(), 0);
});

test('external setting, approval and ticket requests return 400 without changing records', async t => {
  const s = await setup(t);
  const replySettings = await s.api('admin', 'assist/auto-reply');
  for (const provider of ['openai', 'opencode-go']) {
    const response = await s.request('admin', 'assist/auto-reply', {
      version: replySettings.version, provider,
      articles: [{ id: s.articleId, version: 1, keyword: 'TypeScript' }],
    }, 'PUT');
    assert.equal(response.status, 400);
  }
  assert.deepEqual(await s.api('admin', 'assist/auto-reply'), replySettings);
  const routingSettings = await s.api('admin', 'assist/escalation');
  for (const provider of ['openai', 'opencode-go']) {
    const response = await s.request('admin', 'assist/escalation', {
      version: routingSettings.version, provider,
      routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
    }, 'PUT');
    assert.equal(response.status, 400);
  }
  assert.deepEqual(await s.api('admin', 'assist/escalation'), routingSettings);

  const approvals = await s.api('admin', 'assist/external');
  const items = Object.fromEntries(approvals.purposes.map(item => [item.id, [...item.items]]));
  for (const purposes of [['reply'], ['routing'], ['draft', 'reply']]) {
    const response = await s.request('admin', 'assist/external', {
      version: approvals.version, provider: 'openai', purposes,
      items: { ...items, ...(purposes.includes('reply') ? { reply: oldScope.reply } : {}),
        ...(purposes.includes('routing') ? { routing: oldScope.routing } : {}) },
    }, 'PUT');
    assert.equal(response.status, 400);
  }
  const afterApproval = await s.api('admin', 'assist/external');
  assert.equal(afterApproval.version, approvals.version);
  assert.equal(afterApproval.history.length, approvals.history.length);

  const before = await s.app.db.batch([
    s.app.db.prepare('SELECT count(*) n FROM tickets'),
    s.app.db.prepare('SELECT count(*) n FROM assist_reply_jobs'),
    s.app.db.prepare('SELECT count(*) n FROM assist_routing_jobs'),
    s.app.db.prepare("SELECT count(*) n FROM replies WHERE author_id='surf-assist'"),
  ]);
  for (const patch of [
    { autoReply: 'openai' }, { autoReply: 'opencode-go' },
    { autoEscalation: 'openai' }, { autoEscalation: 'local' },
  ]) {
    const response = await s.request('requester', 'tickets', { ...incident, ...patch });
    assert.equal(response.status, 400, JSON.stringify(patch));
  }
  const after = await s.app.db.batch([
    s.app.db.prepare('SELECT count(*) n FROM tickets'),
    s.app.db.prepare('SELECT count(*) n FROM assist_reply_jobs'),
    s.app.db.prepare('SELECT count(*) n FROM assist_routing_jobs'),
    s.app.db.prepare("SELECT count(*) n FROM replies WHERE author_id='surf-assist'"),
  ]);
  assert.deepEqual(after.map(result => result.results[0].n), before.map(result => result.results[0].n));
  assert.equal(s.calls(), 0);
});

test('old five-purpose approval keeps draft working; history names retired purposes; staff send is required', async t => {
  const s = await setup(t);
  const state = await s.api('admin', 'assist/external');
  assert.deepEqual(state.purposes.map(item => item.id), ['draft', 'policy', 'knowledge']);
  assert.equal(state.history.length, 1);
  assert.deepEqual(state.history[0].purposes, ['draft', 'policy', 'reply', 'routing', 'knowledge']);
  const openai = state.destinations.find(item => item.provider === 'openai');
  assert.deepEqual(openai.current.purposes, ['draft', 'policy', 'knowledge']);
  assert.deepEqual(openai.current.outdated, []);

  const id = (await s.api('requester', 'tickets', { ...incident, externalAssist: ['openai'] })).targetId;
  await s.until(() => s.one("SELECT 1 FROM ticket_assist_runs WHERE ticket_id=? AND provider='local' AND state='ready'", id), 'local run');
  const response = await s.api('agent', 'tickets/' + id + '/assist', { provider: 'openai' });
  assert.equal(s.calls(), 1);
  assert.equal(response.provider, 'openai');
  assert.equal(response.suggestion.action, 'answer');
  assert.equal(response.suggestion.draft, '担当者の下書き');
  const run = await s.one(`SELECT provider,state,decision,draft,article_id FROM ticket_assist_runs
    WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`, id);
  assert.deepEqual([run.provider, run.state, run.decision, run.draft, run.article_id],
    ['openai', 'ready', 'answer', '担当者の下書き', s.articleId]);
  const before = await s.one(`SELECT t.group_id,t.version,
    (SELECT count(*) FROM replies WHERE ticket_id=t.id) replies FROM tickets t WHERE t.id=?`, id);
  assert.deepEqual(before, { group_id: 'helpdesk', version: 1, replies: 0 });
  await s.api('agent', 'tickets/' + id + '/replies', { body: response.suggestion.draft, visibility: 'public' });
  const after = await s.one(`SELECT t.group_id,(SELECT count(*) FROM replies WHERE ticket_id=t.id) replies
    FROM tickets t WHERE t.id=?`, id);
  assert.deepEqual(after, { group_id: 'helpdesk', replies: 1 });
});

test('source metered calls stay limited to staff draft and knowledge paths', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  }
  await walk(join(root, 'src'));
  const callers = [];
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    if (/\bmetered\s*\(/.test(text) && !/function\s+metered\b/.test(text)) callers.push(file.slice(root.length));
  }
  assert.deepEqual(callers.sort(), ['src/assist-knowledge.ts', 'src/assist.ts']);
});
