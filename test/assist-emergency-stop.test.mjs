// Emergency stop blocks every external AI send while local work continues.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { openCase, publishPolicy, publishSteps, steps } from '../local/assist-regulations-fixture.mjs';
import { start } from '../local/runtime.mjs';
import { approveAssist } from '../local/assist-approval.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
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
  const respond = (value) => Response.json({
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

async function setup(t, purposes = []) {
  const sent = [];
  let responder = modelReply;
  const app = await start({
    assist: { enabled: true, openai: 'test-only-key', 'opencode-go': 'test-only-key' },
    outboundService: async request => {
      const body = await request.json();
      const record = { body, system: body.messages[0].content, input: JSON.parse(body.messages[1].content) };
      sent.push(record);
      return responder(record);
    },
  });
  t.after(() => app.mf.dispose());
  const ctx = await client(app, ['platform-agent']);
  const { targetId: articleId } = await ctx.api('admin', 'articles', {
    title: article.title, body: article.body, category: 'IT/開発', visibility: 'company', publication: 'publish',
  });
  if (purposes.length) await approveAssist(ctx.api, 'openai', purposes);
  return { app, ...ctx, sent, articleId, setResponder(next) { responder = next; } };
}

async function setMode(ctx, mode) {
  const current = await ctx.api('admin', 'assist/mode');
  const saved = await ctx.api('admin', 'assist/mode', { version: current.version, mode }, 'PUT');
  assert.equal(saved.mode, mode);
  return saved;
}

async function quotaAndUsage(ctx, app) {
  const [monitor, usage] = await Promise.all([
    ctx.api('admin', 'reports/monitor?page=1'),
    app.db.prepare('SELECT count(*) AS n FROM assist_api_usage').first(),
  ]);
  return { reserved: monitor.reserved, usage: usage.n };
}

async function createTicket(ctx, patch = {}) {
  const result = await ctx.api('requester', 'tickets', { ...incident, ...patch });
  return result.targetId;
}

async function waitAssist(ctx, id, who = 'agent') {
  for (let i = 0; i < 300; i++) {
    const data = await ctx.api(who, 'tickets/' + id + '/assist');
    if (data.status !== 'pending' && data.routingNote !== 'pending') return data;
    await wait(20);
  }
  assert.fail('assist suggestion did not settle');
}

async function waitJobs(app, id) {
  for (let i = 0; i < 400; i++) {
    const row = await app.db.prepare(`SELECT s.state,s.mode_version,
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

async function expectPaused(response) {
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, 'ASSIST_PAUSED');
  assert.equal(body.message, '緊急停止中のため、外部AIは使えません。');
  return body;
}

function sqlText(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

async function resolveKnowledge(ctx, id, resolution = steps) {
  const path = 'tickets/' + id;
  await ctx.api('agent', path + '/replies', { visibility: 'private', body: '内部メモは共有しない。' });
  await ctx.api('agent', path + '/replies', { visibility: 'public', body: resolution });
  const { ticket } = await ctx.api('agent', path);
  await ctx.api('agent', path, {
    version: ticket.version, status: 'resolved', category: ticket.category, impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');
  return ctx.api('agent', path + '/assist/knowledge');
}

function knowledgeInput(candidate, provider = 'openai') {
  return {
    version: candidate.version, replyId: candidate.replyId, preview: candidate.preview,
    mode: 'new', provider, externalConsent: provider !== 'local',
  };
}

test('manual reply stops external sends, preserves local work, quota and replay', async (t) => {
  const s = await setup(t, ['draft']);
  const id = await createTicket(s, { externalAssist: ['openai'] });
  const path = 'tickets/' + id;
  const initial = await waitAssist(s, id);
  assert.deepEqual(initial.availableProviders, ['openai']);
  assert.equal(initial.externalPaused, undefined);
  const key = crypto.randomUUID();
  const sentReply = await s.api('agent', path + '/assist', { provider: 'openai' }, 'POST', key);
  assert.equal(s.sent.length, 1);
  assert.equal(sentReply.provider, 'openai');
  await setMode(s, 'paused');
  const paused = await s.api('agent', path + '/assist');
  assert.equal(paused.status, 'ready');
  assert.equal(paused.externalPaused, true);
  assert.deepEqual(paused.availableProviders, []);
  assert.ok(paused.suggestion.id);
  const before = await quotaAndUsage(s, s.app);
  const runsBefore = (await s.app.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs').first()).n;
  const replay = await s.api('agent', path + '/assist', { provider: 'openai' }, 'POST', key);
  assert.equal(replay.status, 'ready');
  assert.equal(s.sent.length, 1);
  const blocked = await expectPaused(await s.request('agent', path + '/assist', { provider: 'openai' }));
  assert.ok(blocked.code);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await quotaAndUsage(s, s.app), before);
  assert.equal((await s.app.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs').first()).n, runsBefore);
  assert.equal((await s.request('requester', path + '/assist')).status, 403);
  assert.equal((await s.request('platform-agent', path + '/assist')).status, 404);

  const afterId = await createTicket(s, { externalAssist: ['openai'] });
  const afterPath = 'tickets/' + afterId;
  const local = await waitAssist(s, afterId);
  assert.equal(local.status, 'ready');
  assert.equal(local.externalPaused, true);
  assert.deepEqual(local.availableProviders, []);
  assert.equal(local.suggestion.article.id, s.articleId);
  await s.api('agent', afterPath + '/replies', {
    visibility: 'public', body: local.suggestion.draft, assistId: local.suggestion.id,
    articleId: local.suggestion.article.id, articleVersion: local.suggestion.article.version,
  });
  const { ticket } = await s.api('agent', afterPath);
  await s.api('agent', afterPath, {
    version: ticket.version, status: 'pending', category: ticket.category, impact: 1, urgency: 1,
    groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: '',
  }, 'PATCH');

  await setMode(s, 'normal');
  const resumed = await s.api('agent', path + '/assist');
  assert.equal(resumed.externalPaused, undefined);
  assert.deepEqual(resumed.availableProviders, ['openai']);
  await s.api('agent', path + '/assist', { provider: 'openai' });
  assert.equal(s.sent.length, 2);

  const triggerId = await createTicket(s, { externalAssist: ['openai'] });
  const triggerPath = 'tickets/' + triggerId;
  await waitAssist(s, triggerId);
  await s.app.db.prepare(`CREATE TRIGGER test_pause_reply_reservation AFTER INSERT ON ticket_assist_runs
    WHEN NEW.provider='openai' AND NEW.ticket_id=${sqlText(triggerId)}
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  try {
    await expectPaused(await s.request('agent', triggerPath + '/assist', { provider: 'openai' }));
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_reply_reservation').run();
  }
  assert.equal(s.sent.length, 2);
  assert.equal((await s.app.db.prepare(`SELECT state FROM ticket_assist_runs
    WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`).bind(triggerId).first()).state, 'failed');
});

test('manual policy review stops external sends and keeps its approval state', async (t) => {
  const s = await setup(t, ['policy']);
  await publishPolicy(s.api, { external: true });
  await publishSteps(s.api);
  const consent = { externalAssist: ['openai', 'opencode-go'], policyAssist: true };
  const first = await openCase(s.api, consent);
  assert.ok(first.suggestion.policy);
  assert.deepEqual(first.availableProviders.includes('openai'), true);
  await s.api('agent', first.path + '/assist', { provider: 'openai', policyRunId: first.suggestion.id });
  assert.equal(s.sent.length, 1);
  const second = await openCase(s.api, consent);
  assert.equal(second.externalPaused, undefined);
  await setMode(s, 'paused');
  const paused = await s.api('agent', second.path + '/assist');
  assert.equal(paused.status, 'ready');
  assert.equal(paused.externalPaused, true);
  assert.deepEqual(paused.availableProviders, []);
  const before = await quotaAndUsage(s, s.app);
  await expectPaused(await s.request('agent', second.path + '/assist', { provider: 'openai', policyRunId: second.suggestion.id }));
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await quotaAndUsage(s, s.app), before);

  const third = await openCase(s.api, consent);
  await setMode(s, 'normal');
  await s.app.db.prepare(`CREATE TRIGGER test_pause_policy_reservation AFTER INSERT ON ticket_assist_runs
    WHEN NEW.provider='openai' AND NEW.ticket_id=${sqlText(third.id)}
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  try {
    await expectPaused(await s.request('agent', third.path + '/assist', { provider: 'openai', policyRunId: third.suggestion.id }));
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_policy_reservation').run();
  }
  assert.equal(s.sent.length, 1);
  assert.equal((await s.app.db.prepare(`SELECT state FROM ticket_assist_runs
    WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`).bind(third.id).first()).state, 'failed');
});

test('automatic reply stops for new tickets and when stopped at the claim or send', async (t) => {
  const s = await setup(t, ['reply']);
  const { version } = await s.api('admin', 'assist/auto-reply');
  await s.api('admin', 'assist/auto-reply', {
    version, provider: 'openai', articles: [{ id: s.articleId, version: 1, keyword: 'TypeScript' }],
  }, 'PUT');
  const beforeId = await createTicket(s, { autoReply: 'openai' });
  const beforeJob = await waitJobs(s.app, beforeId);
  assert.equal(beforeJob.reply_state, 'answered');
  assert.equal(s.sent.length, 1);

  await setMode(s, 'paused');
  const usage = await quotaAndUsage(s, s.app);
  // A form opened during the stop has no automatic options. One opened
  // earlier is refused rather than filed under terms that no longer apply.
  assert.equal((await s.api('requester', 'assist/providers')).autoReplyProvider, null);
  assert.equal((await s.request('requester', 'tickets', { ...incident, autoReply: 'openai' })).status, 409);
  const afterId = await createTicket(s);
  assert.equal((await waitJobs(s.app, afterId)).reply_state, null);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await quotaAndUsage(s, s.app), usage);

  await setMode(s, 'normal');
  await s.app.db.prepare(`CREATE TRIGGER test_pause_reply_claim AFTER UPDATE OF state ON assist_reply_jobs
    WHEN NEW.state='running'
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  try {
    const claimId = await createTicket(s, { autoReply: 'openai' });
    const claimJob = await waitJobs(s.app, claimId);
    assert.equal(claimJob.reply_state, 'kept');
    assert.equal(s.sent.length, 1);
    assert.equal((await quotaAndUsage(s, s.app)).usage, usage.usage);
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_reply_claim').run();
  }

  await setMode(s, 'normal');
  await s.app.db.prepare(`CREATE TRIGGER test_pause_reply_reservation AFTER INSERT ON ticket_assist_runs
    WHEN NEW.provider='local'
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  let reservedId;
  try {
    reservedId = await createTicket(s, { autoReply: 'openai' });
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_reply_reservation').run();
  }
  const reservedJob = await waitJobs(s.app, reservedId);
  assert.equal(reservedJob.reply_state, 'kept');
  assert.equal(reservedJob.reply_outcome, 'changed_or_limit');
  assert.equal(reservedJob.reply_started, null);
  assert.equal(s.sent.length, 1);
});

test('automatic routing stops for new tickets and when stopped at the claim or send', async (t) => {
  const s = await setup(t, ['routing']);
  const { version } = await s.api('admin', 'assist/escalation');
  await s.api('admin', 'assist/escalation', {
    version, provider: 'openai', followUp: false,
    routes: [{ groupId: 'platform', keywords: ['BuildRunner'] }],
  }, 'PUT');
  const beforeId = await createTicket(s, { ...routeIncident, autoEscalation: 'openai' });
  const beforeJob = await waitJobs(s.app, beforeId);
  assert.equal(beforeJob.routing_state, 'transferred');
  assert.equal(s.sent.length, 1);

  await setMode(s, 'paused');
  const usage = await quotaAndUsage(s, s.app);
  assert.equal((await s.api('requester', 'assist/providers')).autoProvider, null);
  assert.equal((await s.request('requester', 'tickets', { ...routeIncident, autoEscalation: 'openai' })).status, 409);
  const afterId = await createTicket(s, routeIncident);
  assert.equal((await waitJobs(s.app, afterId)).routing_state, null);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await quotaAndUsage(s, s.app), usage);

  await setMode(s, 'normal');
  await s.app.db.prepare(`CREATE TRIGGER test_pause_routing_claim AFTER UPDATE OF state ON assist_routing_jobs
    WHEN NEW.state='running'
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  try {
    const claimId = await createTicket(s, { ...routeIncident, autoEscalation: 'openai' });
    const claimJob = await waitJobs(s.app, claimId);
    assert.equal(claimJob.routing_state, 'kept');
    assert.equal(s.sent.length, 1);
    assert.equal((await quotaAndUsage(s, s.app)).usage, usage.usage);
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_routing_claim').run();
  }

  await setMode(s, 'normal');
  await s.app.db.prepare(`CREATE TRIGGER test_pause_routing_reservation AFTER INSERT ON ticket_assist_runs
    WHEN NEW.provider='local'
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  let reservedId;
  try {
    reservedId = await createTicket(s, { ...routeIncident, autoEscalation: 'openai' });
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_routing_reservation').run();
  }
  const reservedJob = await waitJobs(s.app, reservedId);
  assert.equal(reservedJob.routing_state, 'kept');
  assert.equal(reservedJob.routing_outcome, 'guard_or_limit');
  assert.equal(reservedJob.routing_started, null);
  assert.equal(s.sent.length, 1);
});

test('article draft stops external sends without changing the preview and keeps local drafts', async (t) => {
  const s = await setup(t, ['knowledge']);
  const firstId = await createTicket(s, { knowledgeAssist: ['openai'] });
  const firstPath = 'tickets/' + firstId;
  const { candidate: firstCandidate } = await resolveKnowledge(s, firstId);
  assert.deepEqual(firstCandidate.providers, ['openai']);
  assert.equal(firstCandidate.externalPaused, undefined);
  const firstCandidateInput = knowledgeInput(firstCandidate);
  const firstKey = crypto.randomUUID();
  const draft = await s.api('agent', firstPath + '/assist/knowledge', firstCandidateInput, 'POST', firstKey);
  assert.ok(draft.draftId);
  assert.equal(s.sent.length, 1);

  const beforeId = await createTicket(s, { knowledgeAssist: ['openai'] });
  const beforePath = 'tickets/' + beforeId;
  const { candidate: beforeCandidate } = await resolveKnowledge(s, beforeId);
  assert.deepEqual(beforeCandidate.providers, ['openai']);
  await setMode(s, 'paused');
  const { candidate: pausedCandidate } = await s.api('agent', beforePath + '/assist/knowledge');
  assert.equal(pausedCandidate.preview, beforeCandidate.preview);
  assert.equal(pausedCandidate.externalPaused, true);
  assert.deepEqual(pausedCandidate.providers, []);
  const before = await quotaAndUsage(s, s.app);
  const runsBefore = (await s.app.db.prepare('SELECT count(*) AS n FROM assist_knowledge_runs').first()).n;
  const replayed = await s.api('agent', firstPath + '/assist/knowledge', firstCandidateInput, 'POST', firstKey);
  assert.equal(replayed.draftId, draft.draftId);
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await quotaAndUsage(s, s.app), before);
  await expectPaused(await s.request('agent', beforePath + '/assist/knowledge', knowledgeInput(beforeCandidate)));
  assert.equal(s.sent.length, 1);
  assert.deepEqual(await quotaAndUsage(s, s.app), before);
  assert.equal((await s.app.db.prepare('SELECT count(*) AS n FROM assist_knowledge_runs').first()).n, runsBefore);
  const localDraft = await s.api('agent', beforePath + '/assist/knowledge', knowledgeInput(pausedCandidate, 'local'));
  assert.ok(localDraft.draftId);

  const afterId = await createTicket(s, { knowledgeAssist: ['openai'] });
  const afterPath = 'tickets/' + afterId;
  const { candidate: afterCandidate } = await resolveKnowledge(s, afterId);
  assert.equal(afterCandidate.externalPaused, true);
  assert.deepEqual(afterCandidate.providers, []);
  await expectPaused(await s.request('agent', afterPath + '/assist/knowledge', knowledgeInput(afterCandidate)));
  assert.equal(s.sent.length, 1);

  await setMode(s, 'normal');
  const { candidate: resumedCandidate } = await s.api('agent', afterPath + '/assist/knowledge');
  assert.equal(resumedCandidate.externalPaused, undefined);
  assert.deepEqual(resumedCandidate.providers, ['openai']);
  await s.api('agent', afterPath + '/assist/knowledge', knowledgeInput(resumedCandidate));
  assert.equal(s.sent.length, 2);

  const triggerId = await createTicket(s, { knowledgeAssist: ['openai'] });
  const triggerPath = 'tickets/' + triggerId;
  const { candidate: triggerCandidate } = await resolveKnowledge(s, triggerId);
  await s.app.db.prepare(`CREATE TRIGGER test_pause_knowledge_reservation AFTER INSERT ON assist_knowledge_runs
    WHEN NEW.provider='openai' AND NEW.ticket_id=${sqlText(triggerId)}
    BEGIN INSERT INTO assist_modes(version,mode,created_at)
      VALUES ((SELECT max(version)+1 FROM assist_modes),'paused',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END`).run();
  const usage = await quotaAndUsage(s, s.app);
  try {
    await expectPaused(await s.request('agent', triggerPath + '/assist/knowledge', knowledgeInput(triggerCandidate)));
  } finally {
    await s.app.db.prepare('DROP TRIGGER test_pause_knowledge_reservation').run();
  }
  assert.equal(s.sent.length, 2);
  assert.equal((await quotaAndUsage(s, s.app)).usage, usage.usage);
  assert.deepEqual(await s.app.db.prepare(`SELECT state,draft_id FROM assist_knowledge_runs
    WHERE ticket_id=? ORDER BY rowid DESC LIMIT 1`).bind(triggerId).first(), { state: 'failed', draft_id: null });
});

test('stopping succeeds while a provider response is pending and later sends are zero', async (t) => {
  const s = await setup(t, ['draft']);
  const id = await createTicket(s, { externalAssist: ['openai'] });
  const path = 'tickets/' + id;
  await waitAssist(s, id);
  const otherId = await createTicket(s, { externalAssist: ['openai'] });
  await waitAssist(s, otherId);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  s.setResponder(async record => {
    started.resolve();
    await release.promise;
    return modelReply(record);
  });
  const pending = s.request('agent', path + '/assist', { provider: 'openai' });
  await started.promise;
  try {
    await setMode(s, 'paused');
    await expectPaused(await s.request('agent', 'tickets/' + otherId + '/assist', { provider: 'openai' }));
    assert.equal(s.sent.length, 1);
  } finally {
    release.resolve();
  }
  assert.equal((await pending).status, 200);
  assert.equal(s.sent.length, 1);
});

test('provider send functions are called only inside metered arguments', async () => {
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  };
  await walk(join(root, 'src'));
  const targets = /\b(providerAdvice|knowledgeDraft|reviewPolicy)\s*\(/g;
  const metered = /\bmetered\s*\(/g;
  let calls = 0;
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    let masked = '';
    for (let i = 0; i < text.length;) {
      if (text.startsWith('//', i)) {
        const end = text.indexOf('\n', i);
        const next = end === -1 ? text.length : end;
        masked += ' '.repeat(next - i);
        i = next;
      } else if (text.startsWith('/*', i)) {
        const end = text.indexOf('*/', i + 2);
        const next = end === -1 ? text.length : end + 2;
        masked += text.slice(i, next).replace(/[^\n]/g, ' ');
        i = next;
      } else if (text[i] === "'" || text[i] === '"' || text[i] === '`') {
        const quote = text[i];
        let j = i + 1;
        while (j < text.length) {
          if (text[j] === '\\') j += 2;
          else if (text[j] === quote) { j++; break; }
          else j++;
        }
        masked += text.slice(i, j).replace(/[^\n]/g, ' ');
        i = j;
      } else {
        masked += text[i++];
      }
    }
    const isDeclaration = (index) => /(?:^|\s)(?:export\s+)?(?:async\s+)?function\s+$/.test(masked.slice(Math.max(0, index - 40), index));
    const spans = [];
    metered.lastIndex = 0;
    for (let m; (m = metered.exec(masked));) {
      let depth = 0;
      let end = -1;
      for (let i = m.index + m[0].length - 1; i < masked.length; i++) {
        if (masked[i] === '(') depth++;
        else if (masked[i] === ')' && --depth === 0) { end = i; break; }
      }
      assert.notEqual(end, -1, file + ' has an unclosed metered call');
      spans.push([m.index, end]);
    }
    targets.lastIndex = 0;
    for (let m; (m = targets.exec(masked));) {
      const nameIndex = m.index;
      if (isDeclaration(nameIndex)) continue;
      calls++;
      assert.ok(spans.some(([start, end]) => nameIndex > start && nameIndex < end),
        `${file} calls ${m[1]} outside metered`);
    }
  }
  assert.ok(calls >= 5, 'expected the known provider send call sites');
});
