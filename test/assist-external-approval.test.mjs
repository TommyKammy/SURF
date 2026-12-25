// External AI is sent only for an approved destination, purpose and item set.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { openCase, publishPolicy, publishSteps, steps } from '../local/assist-regulations-fixture.mjs';
import { start } from '../local/runtime.mjs';

const [article] = fixture.articles;
const incident = {
  kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
  title: fixture.title, description: fixture.description,
};
const routeIncident = {
  ...incident, title: 'BuildRunner で処理が進まない', description: 'ジョブが待機したままです。調査してください。',
};

function modelReply(record) {
  const { body } = record;
  const system = body.messages[0].content;
  const input = JSON.parse(body.messages[1].content);
  const respond = value => Response.json({
    model: body.model,
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }],
  });
  if (system.includes('Review the applicability')) {
    return respond({ decision: input.article ? 'both' : 'policy', citation: 'P1' });
  }
  if (system.includes('Draft a reusable IT support article')) {
    return respond({
      title: input.article?.title ?? '依存関係の導入',
      body: input.article ? input.article.body + '\n' + input.resolution : input.resolution,
    });
  }
  if (input.groups?.length && input.title.includes('BuildRunner')) {
    return respond({
      action: 'escalate', articleId: null, groupId: input.groups[0].id,
      draft: '担当チームで確認します。', reason: '担当チームへの引き継ぎが必要です。',
    });
  }
  const articles = input.articles ?? [];
  if (articles.length) {
    return respond({
      action: 'answer', articleId: articles[0].id, groupId: null,
      draft: '依存関係を復元してからビルドを再実行してください。', reason: '記事の手順で解決できます。',
    });
  }
  return respond({
    action: 'escalate', articleId: null, groupId: input.groups?.[0]?.id ?? null,
    draft: '担当チームで確認します。', reason: '担当チームへの引き継ぎが必要です。',
  });
}

async function setup(t, { keys = true, responder = modelReply } = {}) {
  const sent = [];
  let reply = responder;
  const app = await start({
    assist: keys ? { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-key' } : undefined,
    outboundService: async request => {
      const body = await request.json();
      const record = { body, system: body.messages[0].content, input: JSON.parse(body.messages[1].content) };
      sent.push(record);
      return reply(record);
    },
  });
  t.after(() => app.mf.dispose());
  const ctx = await client(app, ['platform-agent']);
  return { app, ...ctx, sent, setResponder(next) { reply = next; } };
}

async function addArticle(api) {
  return (await api('admin', 'articles', {
    title: article.title, body: article.body, category: 'IT/開発', visibility: 'company', publication: 'publish',
  })).targetId;
}

async function createTicket(api, patch = {}) {
  return (await api('requester', 'tickets', { ...incident, ...patch })).targetId;
}

async function waitAssist(api, id, who = 'agent') {
  for (let i = 0; i < 300; i++) {
    const data = await api(who, 'tickets/' + id + '/assist');
    if (data.status !== 'pending' && data.routingNote !== 'pending') return data;
    await wait(20);
  }
  assert.fail('assist suggestion did not settle');
}

async function waitJobs(app, id) {
  for (let i = 0; i < 400; i++) {
    const row = await app.db.prepare(`SELECT s.state,s.provider,s.mode_version,
        j.state AS reply_state,j.outcome AS reply_outcome,j.started_at AS reply_started,
        r.state AS routing_state,r.outcome AS routing_outcome,r.started_at AS routing_started
      FROM ticket_assist_runs s
      LEFT JOIN assist_reply_jobs j ON j.run_id=s.id
      LEFT JOIN assist_routing_jobs r ON r.run_id=s.id
      WHERE s.ticket_id=? ORDER BY s.rowid DESC LIMIT 1`).bind(id).first();
    if (row && row.state !== 'pending'
      && !['pending', 'running'].includes(row.reply_state)
      && !['pending', 'running'].includes(row.routing_state)) return row;
    await wait(25);
  }
  assert.fail('assist jobs did not settle');
}

async function quotaAndUsage(s) {
  const [monitor, usage, externalRuns] = await Promise.all([
    s.api('admin', 'reports/monitor?page=1'),
    s.app.db.prepare('SELECT count(*) AS n FROM assist_api_usage').first(),
    s.app.db.prepare(`SELECT
      (SELECT count(*) FROM ticket_assist_runs WHERE provider<>'local')
      + (SELECT count(*) FROM assist_knowledge_runs WHERE provider<>'local')
      + (SELECT count(*) FROM assist_reply_jobs WHERE provider<>'local' AND started_at IS NOT NULL)
      + (SELECT count(*) FROM assist_routing_jobs WHERE consent IS NOT NULL AND started_at IS NOT NULL) AS n`).first(),
  ]);
  return { reserved: monitor.reserved, usage: usage.n, externalRuns: externalRuns.n };
}

async function revokeExternal(api, provider) {
  const current = await api('admin', 'assist/external');
  const items = Object.fromEntries(current.purposes.map(item => [item.id, [...item.items]]));
  return api('admin', 'assist/external', {
    version: current.version, provider, purposes: [], items,
  }, 'PUT');
}

async function expectNotApproved(response) {
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.code, 'ASSIST_NOT_APPROVED');
  assert.equal(body.message, 'この送信先と目的は、管理者が承認していません。');
  return body;
}

async function expectPaused(response) {
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, 'ASSIST_PAUSED');
  assert.equal(body.message, '緊急停止中のため、外部AIは使えません。');
  return body;
}

function knowledgeInput(candidate, provider = 'openai', mode = 'new') {
  return {
    version: candidate.version, replyId: candidate.replyId, preview: candidate.preview,
    mode, provider, externalConsent: provider !== 'local',
  };
}

async function resolvedKnowledge(s, body = steps, consent = ['openai']) {
  const id = await createTicket(s.api, { knowledgeAssist: consent });
  const path = 'tickets/' + id;
  await s.api('agent', path + '/replies', { visibility: 'private', body: '内部メモは共有しない。' });
  await s.api('agent', path + '/replies', { visibility: 'public', body });
  const { ticket } = await s.api('agent', path);
  await s.api('agent', path, {
    version: ticket.version, status: 'resolved', category: ticket.category, impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');
  const { candidate } = await s.api('agent', path + '/assist/knowledge');
  assert.ok(candidate);
  return { id, path, candidate };
}

async function configureExternalPolicies(s, articleId) {
  await approveAssist(s.api, 'openai', ['reply']);
  const reply = await s.api('admin', 'assist/auto-reply');
  await s.api('admin', 'assist/auto-reply', {
    version: reply.version, provider: 'openai',
    articles: [{ id: articleId, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  await approveAssist(s.api, 'openai', ['routing']);
  const routing = await s.api('admin', 'assist/escalation');
  await s.api('admin', 'assist/escalation', {
    version: routing.version, provider: 'openai', routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
  }, 'PUT');
  await revokeExternal(s.api, 'openai');
}

function sqlText(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function keyPaths(value, prefix = '') {
  if (Array.isArray(value)) {
    return value.flatMap(item => keyPaths(item, prefix));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => keyPaths(item, prefix ? prefix + '.' + key : key));
  }
  return prefix ? [prefix] : [];
}

test('keys and consent alone send nothing for every purpose; approval enables each purpose once', async t => {
  const s = await setup(t);
  const articleId = await addArticle(s.api);
  await configureExternalPolicies(s, articleId);
  await publishPolicy(s.api, { external: true });
  await publishSteps(s.api);

  const policyTicket = await openCase(s.api, { externalAssist: ['openai'], policyAssist: true });
  const draftId = await createTicket(s.api, { externalAssist: ['openai'] });
  const draftReady = await waitAssist(s.api, draftId);
  assert.equal(draftReady.status, 'ready');
  assert.deepEqual(draftReady.availableProviders, []);
  assert.equal(draftReady.externalUnapproved, true);

  const replyId = await createTicket(s.api, { autoReply: 'openai' });
  const routeId = await createTicket(s.api, { ...routeIncident, autoEscalation: 'openai' });
  const knowledge = await resolvedKnowledge(s);
  assert.deepEqual(knowledge.candidate.providers, []);
  assert.equal(knowledge.candidate.externalUnapproved, true);
  const preview = knowledge.candidate.preview;

  const baseline = await quotaAndUsage(s);

  await expectNotApproved(await s.request('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' }));
  await expectNotApproved(await s.request('agent', policyTicket.path + '/assist', {
    provider: 'openai', policyRunId: policyTicket.suggestion.id,
  }));
  await expectNotApproved(await s.request('agent', knowledge.path + '/assist/knowledge', knowledgeInput(knowledge.candidate)));
  const replyJob = await waitJobs(s.app, replyId);
  assert.equal(replyJob.reply_state, 'kept');
  assert.equal(replyJob.reply_started, null);
  const routeJob = await waitJobs(s.app, routeId);
  assert.equal(routeJob.routing_state, 'kept');
  assert.equal(routeJob.routing_started, null);
  assert.equal(s.sent.length, 0);
  assert.deepEqual(await quotaAndUsage(s), baseline);
  assert.equal((await s.api('requester', 'tickets/' + replyId)).replies.length, 0);
  assert.equal((await s.api('requester', 'tickets/' + routeId)).ticket.group_id, 'helpdesk');

  await approveAssist(s.api, 'openai', ['draft']);
  await s.api('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 1);
  assert.equal((await quotaAndUsage(s)).usage, 1);

  await approveAssist(s.api, 'openai', ['policy']);
  await s.api('agent', policyTicket.path + '/assist', { provider: 'openai', policyRunId: policyTicket.suggestion.id });
  assert.equal(s.sent.length, 2);
  const policyUsage = await s.app.db.prepare(`SELECT purpose FROM assist_api_usage
    ORDER BY started_at DESC, rowid DESC LIMIT 1`).first();
  assert.equal(policyUsage.purpose, 'draft');

  await approveAssist(s.api, 'openai', ['reply']);
  const reply2 = await createTicket(s.api, { autoReply: 'openai' });
  await waitJobs(s.app, reply2);
  assert.equal((await s.api('requester', 'tickets/' + reply2)).replies.length, 1);
  assert.equal(s.sent.length, 3);

  await approveAssist(s.api, 'openai', ['routing']);
  const route2 = await createTicket(s.api, { ...routeIncident, autoEscalation: 'openai' });
  await waitJobs(s.app, route2);
  assert.equal((await s.api('requester', 'tickets/' + route2)).ticket.group_id, 'platform');
  assert.equal(s.sent.length, 4);

  await approveAssist(s.api, 'openai', ['knowledge']);
  const resumed = await s.api('agent', knowledge.path + '/assist/knowledge');
  assert.equal(resumed.candidate.preview, preview);
  assert.deepEqual(resumed.candidate.providers, ['openai']);
  assert.equal(resumed.candidate.externalUnapproved, undefined);
  const draft = await s.api('agent', knowledge.path + '/assist/knowledge', knowledgeInput(resumed.candidate));
  assert.ok(draft.draftId);
  assert.equal(s.sent.length, 5);
  assert.equal((await quotaAndUsage(s)).usage, 5);
});

test('approving one purpose or one destination sends nothing through the other four purposes or provider', async t => {
  const s = await setup(t);
  const articleId = await addArticle(s.api);
  await configureExternalPolicies(s, articleId);
  await publishPolicy(s.api, { external: true });
  await publishSteps(s.api);
  await approveAssist(s.api, 'openai', ['draft']);

  const draftId = await createTicket(s.api, { externalAssist: ['openai', 'opencode-go'] });
  const draft = await waitAssist(s.api, draftId);
  assert.deepEqual(draft.availableProviders, ['openai']);
  assert.equal(draft.externalUnapproved, undefined);
  await expectNotApproved(await s.request('agent', 'tickets/' + draftId + '/assist', { provider: 'opencode-go' }));
  await s.api('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 1);

  const policyTicket = await openCase(s.api, { externalAssist: ['openai', 'opencode-go'], policyAssist: true });
  await expectNotApproved(await s.request('agent', policyTicket.path + '/assist', {
    provider: 'openai', policyRunId: policyTicket.suggestion.id,
  }));
  await expectNotApproved(await s.request('agent', policyTicket.path + '/assist', {
    provider: 'opencode-go', policyRunId: policyTicket.suggestion.id,
  }));

  const replyId = await createTicket(s.api, { autoReply: 'openai' });
  await waitJobs(s.app, replyId);
  assert.equal((await s.api('requester', 'tickets/' + replyId)).replies.length, 0);
  const routeId = await createTicket(s.api, { ...routeIncident, autoEscalation: 'openai' });
  await waitJobs(s.app, routeId);
  assert.equal((await s.api('requester', 'tickets/' + routeId)).ticket.group_id, 'helpdesk');

  const knowledge = await resolvedKnowledge(s, steps, ['openai', 'opencode-go']);
  assert.deepEqual(knowledge.candidate.providers, []);
  assert.equal(knowledge.candidate.externalUnapproved, true);
  await expectNotApproved(await s.request('agent', knowledge.path + '/assist/knowledge', knowledgeInput(knowledge.candidate)));
  await expectNotApproved(await s.request('agent', knowledge.path + '/assist/knowledge',
    knowledgeInput(knowledge.candidate, 'opencode-go')));
  assert.equal(s.sent.length, 1);
  assert.equal((await quotaAndUsage(s)).usage, 1);
});

test('revocation stops sends and reapproval resumes', async t => {
  const s = await setup(t);
  await addArticle(s.api);
  await approveAssist(s.api, 'openai', ['draft']);
  const first = await createTicket(s.api, { externalAssist: ['openai'] });
  await waitAssist(s.api, first);
  await s.api('agent', 'tickets/' + first + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 1);

  const revoked = await revokeExternal(s.api, 'openai');
  assert.equal(revoked.version, 2);
  assert.equal(revoked.destinations.find(item => item.provider === 'openai').current, null);
  assert.deepEqual(revoked.history[0].purposes, []);
  const second = await createTicket(s.api, { externalAssist: ['openai'] });
  const ready = await waitAssist(s.api, second);
  assert.deepEqual(ready.availableProviders, []);
  assert.equal(ready.externalUnapproved, true);
  await expectNotApproved(await s.request('agent', 'tickets/' + second + '/assist', { provider: 'openai' }));
  assert.equal(s.sent.length, 1);

  await approveAssist(s.api, 'openai', ['draft']);
  await s.api('agent', 'tickets/' + second + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 2);
});

test('revoking after the reservation but before the provider send sends nothing', async t => {
  const s = await setup(t);
  await addArticle(s.api);
  await approveAssist(s.api, 'openai', ['draft']);
  const id = await createTicket(s.api, { externalAssist: ['openai'] });
  await waitAssist(s.api, id);
  const operation = await s.app.db.prepare(`SELECT event_id FROM operations
    WHERE action='ticket.create' ORDER BY occurred_at DESC, event_id DESC LIMIT 1`).first();
  assert.ok(operation);
  await s.app.db.prepare(`CREATE TRIGGER test_revoke_after_reservation AFTER INSERT ON ticket_assist_runs
    WHEN NEW.provider='openai'
    BEGIN
      INSERT INTO assist_external_approvals(version,provider,endpoint,model,scope,event_id,created_at)
      SELECT (SELECT max(version)+1 FROM assist_external_approvals), NEW.provider, a.endpoint, a.model,
        '{}', ${sqlText(operation.event_id)}, strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM assist_external_approvals a
      WHERE a.provider=NEW.provider AND a.version=(SELECT max(version) FROM assist_external_approvals WHERE provider=NEW.provider);
    END`).run();
  try {
    await expectNotApproved(await s.request('agent', 'tickets/' + id + '/assist', { provider: 'openai' }));
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_revoke_after_reservation').run();
  }
  assert.equal(s.sent.length, 0);
  assert.equal((await quotaAndUsage(s)).usage, 0);
  assert.equal(await s.app.db.prepare(`SELECT state FROM ticket_assist_runs
    WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`).bind(id).first('state'), 'failed');
  await approveAssist(s.api, 'openai', ['draft']);
  const next = await createTicket(s.api, { externalAssist: ['openai'] });
  await waitAssist(s.api, next);
  await s.api('agent', 'tickets/' + next + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 1);
});

test('knowledge approval revoked after reservation sends nothing, saves no draft and returns 403', async t => {
  const s = await setup(t);
  await approveAssist(s.api, 'openai', ['knowledge']);
  const knowledge = await resolvedKnowledge(s);
  assert.deepEqual(knowledge.candidate.providers, ['openai']);
  const preview = knowledge.candidate.preview;
  const operation = await s.app.db.prepare(`SELECT event_id FROM operations
    WHERE action='ticket.create' ORDER BY occurred_at DESC, event_id DESC LIMIT 1`).first();
  assert.ok(operation);
  await s.app.db.prepare(`CREATE TRIGGER test_revoke_knowledge AFTER INSERT ON assist_knowledge_runs
    WHEN NEW.provider='openai'
    BEGIN
      INSERT INTO assist_external_approvals(version,provider,endpoint,model,scope,event_id,created_at)
      SELECT (SELECT max(version)+1 FROM assist_external_approvals), NEW.provider, a.endpoint, a.model,
        '{}', ${sqlText(operation.event_id)}, strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM assist_external_approvals a
      WHERE a.provider=NEW.provider AND a.version=(SELECT max(version) FROM assist_external_approvals WHERE provider=NEW.provider);
    END`).run();
  try {
    await expectNotApproved(await s.request('agent', knowledge.path + '/assist/knowledge', knowledgeInput(knowledge.candidate)));
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_revoke_knowledge').run();
  }
  assert.equal(s.sent.length, 0);
  assert.equal((await quotaAndUsage(s)).usage, 0);
  assert.deepEqual(await s.app.db.prepare(`SELECT state,draft_id FROM assist_knowledge_runs
    WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`).bind(knowledge.id).first(), { state: 'failed', draft_id: null });

  await approveAssist(s.api, 'openai', ['knowledge']);
  const resumed = await s.api('agent', knowledge.path + '/assist/knowledge');
  assert.equal(resumed.candidate.preview, preview);
  assert.deepEqual(resumed.candidate.providers, ['openai']);
  const draft = await s.api('agent', knowledge.path + '/assist/knowledge', knowledgeInput(resumed.candidate));
  assert.ok(draft.draftId);
  assert.equal(s.sent.length, 1);
  assert.equal((await quotaAndUsage(s)).usage, 1);
});

test('automatic reply and routing claims reject after revocation before sending', async t => {
  const s = await setup(t);
  const articleId = await addArticle(s.api);
  await approveAssist(s.api, 'openai', ['reply', 'routing']);
  const reply = await s.api('admin', 'assist/auto-reply');
  await s.api('admin', 'assist/auto-reply', {
    version: reply.version, provider: 'openai',
    articles: [{ id: articleId, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  const routing = await s.api('admin', 'assist/escalation');
  await s.api('admin', 'assist/escalation', {
    version: routing.version, provider: 'openai', routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
  }, 'PUT');
  const unusedOperation = async () => {
    const row = await s.app.db.prepare(`SELECT o.event_id FROM operations o
      WHERE NOT EXISTS (SELECT 1 FROM assist_external_approvals a WHERE a.event_id=o.event_id)
      ORDER BY o.occurred_at DESC, o.event_id DESC LIMIT 1`).first();
    assert.ok(row);
    return row.event_id;
  };
  const revokeRow = (table, state, event) => `CREATE TRIGGER test_revoke_after_claim AFTER UPDATE OF state ON ${table}
    WHEN NEW.state='${state}'
    BEGIN
      INSERT INTO assist_external_approvals(version,provider,endpoint,model,scope,event_id,created_at)
      SELECT (SELECT max(version)+1 FROM assist_external_approvals), 'openai', a.endpoint, a.model,
        '{}', ${sqlText(event)}, strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM assist_external_approvals a
      WHERE a.provider='openai' AND a.version=(SELECT max(version) FROM assist_external_approvals WHERE provider='openai');
    END`;
  await s.app.db.prepare(revokeRow('assist_reply_jobs', 'running', await unusedOperation())).run();
  try {
    const replyId = await createTicket(s.api, { autoReply: 'openai' });
    await waitJobs(s.app, replyId);
    assert.equal((await s.api('requester', 'tickets/' + replyId)).replies.length, 0);
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_revoke_after_claim').run();
  }
  assert.equal(s.sent.length, 0);
  await approveAssist(s.api, 'openai', ['reply', 'routing']);
  await s.app.db.prepare(revokeRow('assist_routing_jobs', 'running', await unusedOperation())).run();
  try {
    const routeId = await createTicket(s.api, { ...routeIncident, autoEscalation: 'openai' });
    await waitJobs(s.app, routeId);
    assert.equal((await s.api('requester', 'tickets/' + routeId)).ticket.group_id, 'helpdesk');
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_revoke_after_claim').run();
  }
  assert.equal(s.sent.length, 0);
  assert.equal((await quotaAndUsage(s)).usage, 0);
});

for (const variant of ['endpoint', 'model', 'items']) {
  test(`latest approval with a different ${variant} is unapproved and listed as outdated`, async t => {
    const s = await setup(t);
    await addArticle(s.api);
    const sendId = await createTicket(s.api, { externalAssist: ['openai'] });
    const ready = await waitAssist(s.api, sendId);
    assert.equal(ready.status, 'ready');
    const operation = await s.app.db.prepare(`SELECT event_id FROM operations
      WHERE action='ticket.create' ORDER BY occurred_at DESC, event_id DESC LIMIT 1`).first();
    assert.ok(operation);
    const endpoint = variant === 'endpoint' ? "'https://outdated.example.invalid/v1/chat/completions'" : 'NEW.endpoint';
    const model = variant === 'model' ? "'outdated-model'" : 'NEW.model';
    const scope = variant === 'items' ? sqlText(JSON.stringify({ draft: ['title'] })) : 'NEW.scope';
    await s.app.db.prepare(`CREATE TRIGGER test_outdated AFTER INSERT ON assist_external_approvals
      WHEN NEW.provider='openai'
      BEGIN
        INSERT INTO assist_external_approvals(version,provider,endpoint,model,scope,event_id,created_at)
        VALUES (NEW.version+1,NEW.provider,${endpoint},${model},${scope},${sqlText(operation.event_id)},NEW.created_at);
      END`).run();
    try {
      await approveAssist(s.api, 'openai', ['draft']);
    } finally {
      await s.app.db.prepare('DROP TRIGGER test_outdated').run();
    }
    const state = await s.api('admin', 'assist/external');
    const destination = state.destinations.find(item => item.provider === 'openai');
    assert.deepEqual(destination.current.purposes, []);
    assert.deepEqual(destination.current.outdated, ['draft']);
    const ticket = await waitAssist(s.api, sendId);
    assert.deepEqual(ticket.availableProviders, []);
    assert.equal(ticket.externalUnapproved, true);
    await expectNotApproved(await s.request('agent', 'tickets/' + sendId + '/assist', { provider: 'openai' }));
    assert.equal(s.sent.length, 0);

    await approveAssist(s.api, 'openai', ['draft']);
    const approved = await s.api('agent', 'tickets/' + sendId + '/assist');
    assert.deepEqual(approved.availableProviders, ['openai']);
    assert.equal(approved.externalUnapproved, undefined);
    await s.api('agent', 'tickets/' + sendId + '/assist', { provider: 'openai' });
    assert.equal(s.sent.length, 1);
  });
}

test('sent user-message keys match the purpose item definitions for all five purposes', async t => {
  const s = await setup(t);
  const articleId = await addArticle(s.api);
  await approveAssist(s.api, 'openai', ['draft', 'policy', 'reply', 'routing', 'knowledge']);
  const replySettings = await s.api('admin', 'assist/auto-reply');
  await s.api('admin', 'assist/auto-reply', {
    version: replySettings.version, provider: 'openai',
    articles: [{ id: articleId, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  const routeSettings = await s.api('admin', 'assist/escalation');
  await s.api('admin', 'assist/escalation', {
    version: routeSettings.version, provider: 'openai', routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
  }, 'PUT');
  await publishPolicy(s.api, { external: true });
  await publishSteps(s.api);
  const definitions = Object.fromEntries((await s.api('admin', 'assist/external')).purposes.map(item => [item.id, [...item.items].sort()]));
  const check = (purpose, expectedExtra = []) => {
    const record = s.sent.at(-1);
    assert.ok(record);
    const keys = [...new Set(keyPaths(record.input))].sort();
    assert.deepEqual(keys, definitions[purpose], purpose);
    for (const extra of expectedExtra) assert.ok(keys.includes(extra), purpose + ' ' + extra);
  };

  const draftId = await createTicket(s.api, { externalAssist: ['openai'] });
  await waitAssist(s.api, draftId);
  await s.api('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' });
  check('draft', ['articles.id', 'groups.id']);

  const policyTicket = await openCase(s.api, { externalAssist: ['openai'], policyAssist: true });
  await s.api('agent', policyTicket.path + '/assist', { provider: 'openai', policyRunId: policyTicket.suggestion.id });
  check('policy', ['clause.id', 'article']);

  const replyId = await createTicket(s.api, { autoReply: 'openai' });
  await waitJobs(s.app, replyId);
  assert.equal((await s.api('requester', 'tickets/' + replyId)).replies.length, 1);
  check('reply', ['articles.id']);
  assert.ok(!keyPaths(s.sent.at(-1).input).includes('groups.id'));

  const routeId = await createTicket(s.api, {
    ...routeIncident, title: 'TypeScript TS2307 BuildRunner が止まる', autoEscalation: 'openai',
  });
  await waitJobs(s.app, routeId);
  assert.equal((await s.api('requester', 'tickets/' + routeId)).ticket.group_id, 'platform');
  check('routing', ['articles.id', 'groups.id']);

  const localReply = await s.api('admin', 'assist/auto-reply');
  await s.api('admin', 'assist/auto-reply', {
    version: localReply.version, provider: 'local',
    articles: [{ id: articleId, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  const improve = await createTicket(s.api, { knowledgeAssist: ['openai'], autoReply: 'local' });
  const improvePath = 'tickets/' + improve;
  for (let i = 0; i < 200; i++) {
    if ((await s.api('requester', improvePath)).replies[0]?.auto_reply) break;
    await wait(25);
  }
  await s.api('agent', improvePath + '/replies', { visibility: 'public', body: '手順を実行して確認してください。' });
  const { ticket } = await s.api('agent', improvePath);
  await s.api('agent', improvePath, {
    version: ticket.version, status: 'resolved', category: ticket.category, impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');
  const { candidate } = await s.api('agent', improvePath + '/assist/knowledge');
  assert.ok(candidate.article);
  const draft = await s.api('agent', improvePath + '/assist/knowledge',
    { ...knowledgeInput(candidate, 'openai', 'improve') });
  assert.ok(draft.draftId);
  check('knowledge', ['article.title', 'article.body']);
  assert.equal(s.sent.length, 5);
});

test('approval metadata appears in GET and audit, keys are omitted, and rows cannot be updated or deleted', async t => {
  const s = await setup(t);
  const current = await s.api('admin', 'assist/external');
  assert.equal(current.version, 0);
  assert.deepEqual(current.destinations.map(item => ({
    provider: item.provider, endpointHost: item.endpointHost, model: item.model, configured: item.configured, current: item.current,
  })), [
    { provider: 'openai', endpointHost: 'api.openai.com', model: 'gpt-6.1-terra', configured: true, current: null },
    { provider: 'opencode-go', endpointHost: 'opencode.ai', model: 'deepseek-v4.1-flash', configured: true, current: null },
  ]);
  assert.deepEqual(current.history, []);
  const items = Object.fromEntries(current.purposes.filter(item => ['draft', 'policy'].includes(item.id))
    .map(item => [item.id, [...item.items]]));

  let response = await s.request('admin', 'assist/external', {
    version: 0, provider: 'openai', purposes: ['draft', 'policy'], items,
  }, 'PUT');
  assert.equal(response.status, 200);
  let state = await response.json();
  assert.equal(state.version, 1);
  const destination = state.destinations.find(item => item.provider === 'openai');
  assert.deepEqual(destination.current.purposes, ['draft', 'policy']);
  assert.deepEqual(destination.current.outdated, []);
  assert.deepEqual(destination.current.approvedBy, { id: 'admin', name: '高橋 蓮' });
  assert.ok(Date.parse(destination.current.approvedAt));
  assert.equal(state.history.length, 1);
  assert.deepEqual({
    version: state.history[0].version, provider: state.history[0].provider,
    model: state.history[0].model, endpointHost: state.history[0].endpointHost,
    purposes: state.history[0].purposes, by: state.history[0].by,
  }, {
    version: 1, provider: 'openai', model: 'gpt-6.1-terra', endpointHost: 'api.openai.com',
    purposes: ['draft', 'policy'], by: '高橋 蓮',
  });
  assert.ok(!JSON.stringify(state).includes('test-only-key'));

  const audit = await s.api('admin', 'audit');
  const approved = audit.events.filter(event => event.action === 'assist.external.approve');
  assert.equal(approved.length, 1);
  assert.equal(approved[0].actor, '高橋 蓮');
  assert.equal(approved[0].target_id, 'openai');
  const approvedDetail = JSON.parse(approved[0].detail);
  assert.equal(approvedDetail.provider, 'openai');
  assert.equal(approvedDetail.endpoint, 'https://api.openai.com/v1/chat/completions');
  assert.equal(approvedDetail.model, 'gpt-6.1-terra');
  assert.deepEqual(approvedDetail.scope, Object.fromEntries(
    current.purposes.filter(item => ['draft', 'policy'].includes(item.id)).map(item => [item.id, item.items])));
  assert.ok(!approved[0].detail.includes('test-only-key'));

  assert.equal((await s.app.db.prepare('SELECT count(*) AS n FROM assist_external_approvals').first()).n, 1);
  await assert.rejects(
    s.app.db.prepare("UPDATE assist_external_approvals SET model='changed'").run(),
    /Append-only external approvals/,
  );
  await assert.rejects(
    s.app.db.prepare('DELETE FROM assist_external_approvals').run(),
    /Append-only external approvals/,
  );
  assert.equal(await s.app.db.prepare('SELECT model FROM assist_external_approvals').first('model'), 'gpt-6.1-terra');

  response = await s.request('admin', 'assist/external', {
    version: 1, provider: 'openai', purposes: [], items: Object.fromEntries(current.purposes.map(item => [item.id, item.items])),
  }, 'PUT');
  assert.equal(response.status, 200);
  state = await response.json();
  assert.equal(state.version, 2);
  assert.equal(state.destinations.find(item => item.provider === 'openai').current, null);
  assert.equal(state.history.length, 2);
  assert.deepEqual(state.history[0].purposes, []);
  assert.equal(state.history[0].by, '高橋 蓮');
  const revoked = (await s.api('admin', 'audit')).events.filter(event => event.action === 'assist.external.revoke');
  assert.equal(revoked.length, 1);
  const revokedDetail = JSON.parse(revoked[0].detail);
  assert.deepEqual([revokedDetail.provider, revokedDetail.endpoint, revokedDetail.model, revokedDetail.scope],
    ['openai', 'https://api.openai.com/v1/chat/completions', 'gpt-6.1-terra', {}]);

  await s.api('admin', 'governance/auditors', { userId: 'admin', reason: '外部AI承認の監査権限試験' });
  assert.equal((await s.request('admin', 'assist/external')).status, 403);
  assert.equal((await s.request('admin', 'assist/external', {
    version: 2, provider: 'openai', purposes: ['draft'], items: { draft: current.purposes.find(item => item.id === 'draft').items },
  }, 'PUT')).status, 403);
});

test('external approval API validates authorization, purpose lists, items, version, keys, conflicts and replay', async t => {
  const s = await setup(t);
  const initial = await s.api('admin', 'assist/external');
  const draftItems = initial.purposes.find(item => item.id === 'draft').items;
  const allItems = Object.fromEntries(initial.purposes.map(item => [item.id, [...item.items]]));
  const requestBody = (patch = {}) => ({
    version: 0, provider: 'openai', purposes: ['draft'], items: { draft: [...draftItems] }, ...patch,
  });

  const anonymous = await fetch(s.app.url.origin + '/api/v1/assist/external', { headers: { origin: s.app.url.origin } });
  assert.equal(anonymous.status, 401);
  for (const who of ['requester', 'agent']) {
    assert.equal((await s.request(who, 'assist/external')).status, 403);
    assert.equal((await s.request(who, 'assist/external', requestBody(), 'PUT')).status, 403);
  }

  assert.equal((await s.request('admin', 'assist/external', requestBody({ purposes: ['unknown'] }), 'PUT')).status, 400);
  assert.equal((await s.request('admin', 'assist/external', requestBody({ purposes: ['draft', 'draft'] }), 'PUT')).status, 400);
  assert.equal((await s.request('admin', 'assist/external', requestBody({ items: { draft: ['title'] } }), 'PUT')).status, 409);
  assert.equal((await s.request('admin', 'assist/external', requestBody({ items: {} }), 'PUT')).status, 409);
  for (const items of [undefined, null, []]) {
    assert.equal((await s.request('admin', 'assist/external', requestBody({ items }), 'PUT')).status, 400);
  }

  const operation = crypto.randomUUID();
  let response = await s.request('admin', 'assist/external', requestBody(), 'PUT', operation);
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.version, 1);
  const replay = await s.request('admin', 'assist/external', requestBody(), 'PUT', operation);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).version, 1);
  assert.equal((await s.api('admin', 'assist/external')).history.length, 1);
  const reused = await s.request('admin', 'assist/external', requestBody({
    purposes: ['policy'], items: { policy: allItems.policy },
  }), 'PUT', operation);
  assert.equal(reused.status, 409);

  assert.equal((await s.request('admin', 'assist/external', requestBody({ version: 0 }), 'PUT')).status, 409);
  const unchanged = await s.request('admin', 'assist/external', requestBody({ version: 1 }), 'PUT');
  assert.equal(unchanged.status, 400);
  assert.match((await unchanged.json()).message, /変更がありません/);
  assert.equal((await s.api('admin', 'assist/external')).history.length, 1);

  const missingKey = await setup(t, { keys: false });
  const noKeyState = await missingKey.api('admin', 'assist/external');
  assert.equal(noKeyState.destinations.find(item => item.provider === 'openai').configured, false);
  const noKeyItems = Object.fromEntries(noKeyState.purposes.map(item => [item.id, [...item.items]]));
  assert.equal((await missingKey.request('admin', 'assist/external', {
    version: 0, provider: 'openai', purposes: ['draft'], items: { draft: noKeyItems.draft },
  }, 'PUT')).status, 400);
  const nothing = await missingKey.request('admin', 'assist/external', {
    version: 0, provider: 'openai', purposes: [],
  }, 'PUT');
  assert.equal(nothing.status, 400);
  assert.match((await nothing.json()).message, /変更がありません/);
  assert.equal((await missingKey.api('admin', 'assist/external')).history.length, 0);

  // An approval recorded before the key was removed can still be revoked.
  await createTicket(missingKey.api);
  await missingKey.app.db.prepare(`INSERT INTO assist_external_approvals
    (version,provider,endpoint,model,scope,event_id,created_at)
    SELECT 1,'openai','https://api.openai.com/v1/chat/completions','gpt-6.1-terra',?,event_id,'2026-01-01T00:00:00.000Z'
    FROM operations LIMIT 1`).bind(JSON.stringify({ draft: noKeyItems.draft })).run();
  assert.equal((await missingKey.api('admin', 'assist/external')).history.length, 1);
  assert.equal((await missingKey.request('admin', 'assist/external', {
    version: 1, provider: 'openai', purposes: [],
  }, 'PUT')).status, 200);
  assert.deepEqual((await missingKey.api('admin', 'assist/external')).history.map(row => row.purposes), [[], ['draft']]);
});

test('the emergency stop takes priority over missing approval and consent is still required after approval', async t => {
  const s = await setup(t);
  await addArticle(s.api);
  const paused = await s.api('admin', 'assist/mode', { version: 1, mode: 'paused' }, 'PUT');
  assert.equal(paused.mode, 'paused');
  const draftId = await createTicket(s.api, { externalAssist: ['openai'] });
  const ready = await waitAssist(s.api, draftId);
  assert.equal(ready.status, 'ready');
  await expectPaused(await s.request('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' }));
  const id = await createTicket(s.api, { knowledgeAssist: ['openai'] });
  await waitAssist(s.api, id);
  const path = 'tickets/' + id;
  await s.api('agent', path + '/replies', { visibility: 'public', body: steps });
  const { ticket } = await s.api('agent', path);
  await s.api('agent', path, {
    version: ticket.version, status: 'resolved', category: ticket.category, impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');
  const { candidate } = await s.api('agent', path + '/assist/knowledge');
  assert.equal(candidate.externalPaused, true);
  assert.deepEqual(candidate.providers, []);
  await expectPaused(await s.request('agent', path + '/assist/knowledge', knowledgeInput(candidate)));
  assert.equal(s.sent.length, 0);
  assert.equal((await quotaAndUsage(s)).usage, 0);

  await s.api('admin', 'assist/mode', { version: paused.version, mode: 'normal' }, 'PUT');
  await approveAssist(s.api, 'openai', ['draft', 'knowledge']);
  const noConsent = await createTicket(s.api);
  await waitAssist(s.api, noConsent);
  assert.equal((await s.request('agent', 'tickets/' + noConsent + '/assist', { provider: 'openai' })).status, 403);
  assert.equal(s.sent.length, 0);
  await s.api('admin', 'assist/mode', { version: paused.version + 1, mode: 'paused' }, 'PUT');
  await expectPaused(await s.request('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' }));
  assert.equal(s.sent.length, 0);
  await s.api('admin', 'assist/mode', { version: paused.version + 2, mode: 'normal' }, 'PUT');
  await s.api('agent', 'tickets/' + draftId + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 1);
  const reopened = await s.api('agent', path + '/assist/knowledge');
  assert.equal(reopened.candidate.preview, candidate.preview);
});

test('a ticket submitted from a form opened before revocation succeeds and sends nothing', async t => {
  const s = await setup(t);
  const articleId = await addArticle(s.api);
  await configureExternalPolicies(s, articleId);
  const response = await s.request('requester', 'tickets', {
    ...incident, externalAssist: ['openai'], autoReply: 'openai',
  });
  assert.equal(response.status, 201);
  const { targetId: id } = await response.json();
  const job = await waitJobs(s.app, id);
  assert.equal(job.reply_state, 'kept');
  assert.equal(job.reply_started, null);
  assert.equal((await s.api('requester', 'tickets/' + id)).replies.length, 0);
  assert.equal((await s.api('requester', 'tickets/' + id)).ticket.group_id, 'helpdesk');
  assert.equal(s.sent.length, 0);
  assert.equal((await quotaAndUsage(s)).usage, 0);
});
