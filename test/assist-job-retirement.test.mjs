import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { fixture } from '../local/assist-fixture.mjs';
import { start } from '../local/runtime.mjs';

const [article] = fixture.articles;
const root = fileURLToPath(new URL('../', import.meta.url));
async function loadRetirement() {
  const source = `export { retireExternalJobs } from ${JSON.stringify(new URL('../src/assist-retirement.ts', import.meta.url).pathname)};`;
  const built = await build({
    stdin: { contents: source, resolveDir: root, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return (await import(url)).retireExternalJobs;
}
const retireExternalJobs = await loadRetirement();

function schedulerKey(company) {
  const key = 'surf_job_v1_' + randomBytes(32).toString('hex');
  return {
    key,
    digest: createHash('sha256').update(company + ':' + key).digest('hex'),
  };
}

async function setup(t) {
  const company = 'cleanup';
  const { key, digest } = schedulerKey(company);
  const app = await start({
    company: { id: company, mode: 'demo', scheduler: { keys: [{ digest, expiresAt: Date.now() + 3_600_000 }] } },
  });
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  const cookies = {};
  async function request(who, path, body, method = body ? 'POST' : 'GET') {
    return fetch(origin + '/api/v1/' + path, {
      method, body: JSON.stringify(body),
      headers: {
        origin, cookie: cookies[who] ?? '', 'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      },
    });
  }
  async function api(...args) {
    const response = await request(...args);
    const data = await response.json();
    assert.ok(response.ok, args[1] + ' ' + response.status + ' ' + JSON.stringify(data));
    return data;
  }
  for (const persona of ['requester', 'admin']) {
    const response = await request(persona, 'local/login', { persona });
    assert.equal(response.status, 200);
    cookies[persona] = response.headers.get('set-cookie').split(';')[0];
  }
  const now = new Date().toISOString();
  await app.db.batch([
    app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
    app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES (?,1,?,'IT/開発',?,'company','admin',?)`)
      .bind(article.id, article.title, article.body, now),
  ]);
  const one = (sql, ...args) => app.db.prepare(sql).bind(...args).first();
  async function ready(patch = {}) {
    const id = (await api('requester', 'tickets', {
      title: 'cleanup ' + crypto.randomUUID(), description: '合成の確認です。',
      kind: 'incident', category: 'other', impact: 1, urgency: 1, ...patch,
    })).targetId;
    for (let i = 0; i < 200; i++) {
      const row = await one(`SELECT id FROM ticket_assist_runs WHERE ticket_id=? AND state='ready'`, id);
      if (row) {
        await wait(50);
        return { id, run: row.id };
      }
      await wait(20);
    }
    assert.fail('assist run did not settle');
  }
  async function scheduled() {
    const response = await fetch(origin + '/api/v1/scheduled/automation', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key, 'x-surf-runner-company': company,
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: '{}',
    });
    assert.equal(response.status, 200, await response.clone().text());
  }
  async function context({ expiresAt = Date.now() + 3_600_000, companyPatch = {} } = {}) {
    const companyRow = await one('SELECT company,run FROM surf_company WHERE singleton=1');
    const actor = await one(`SELECT authz_version FROM users WHERE id='system-scheduler'`);
    const correlation = randomUUID();
    return {
      db: app.db,
      actor: {
        id: 'system-scheduler', role: 'admin', name: '定時の処理', department: null,
        authz_version: Number(actor.authz_version),
      },
      request: new Request(origin + '/api/v1/scheduled/automation', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
        body: '{}',
      }),
      correlation,
      session: `scheduler:${correlation}`,
      company: { id: companyRow.company, run: companyRow.run, ...companyPatch },
      scheduler: { expiresAt },
    };
  }
  return { app, api, one, ready, scheduled, context };
}

async function policyVersions(app, s) {
  const now = new Date().toISOString();
  const replyBase = (await s.one('SELECT max(version) v FROM assist_reply_policies')).v;
  const routingBase = (await s.one('SELECT max(version) v FROM assist_routing_policies')).v;
  const reply = { external: replyBase + 1, local: replyBase + 2 };
  const routing = { external: routingBase + 1, local: routingBase + 2, off: routingBase + 3 };
  const replyArticles = JSON.stringify([{ id: article.id, version: 1, keywords: ['TypeScript'] }]);
  const routes = JSON.stringify([{ groupId: 'platform', keywords: ['BuildRunner'] }]);
  await app.db.batch([
    app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(reply.external, 'openai', replyArticles, now),
    app.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES (?,?,?,?)`)
      .bind(reply.local, 'local', replyArticles, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(routing.external, 'openai', routes, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(routing.local, 'local', routes, now),
    app.db.prepare(`INSERT INTO assist_routing_policies(version,provider,routes,created_at) VALUES (?,?,?,?)`)
      .bind(routing.off, 'off', routes, now),
  ]);
  return { reply, routing };
}

test('scheduled processing finishes only retired external jobs and reply dialogues in bounded idempotent batches', async t => {
  const s = await setup(t);
  const versions = await policyVersions(s.app, s);
  const now = new Date().toISOString();
  const a = await s.ready();
  const b = await s.ready();
  const c = await s.ready();
  const d = await s.ready();
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,started_at)
      VALUES (?,?,?,'openai','pending',NULL)`).bind(a.id, a.run, versions.reply.local),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state,started_at)
      VALUES (?,?,?,'openai','pending',NULL)`).bind(a.id, a.run, versions.routing.local),
    s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,started_at)
      VALUES (?,?,'service',1,'asking',?)`).bind(a.id, a.run, now),
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,started_at)
      VALUES (?,?,?,'local','running',?)`).bind(b.id, b.run, versions.reply.external, now),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state,started_at)
      VALUES (?,?,?,NULL,'running',?)`).bind(b.id, b.run, versions.routing.external, now),
    s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,reason,started_at)
      VALUES (?,?,'symptom',1,'checking','requested',?)`).bind(b.id, b.run, now),
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,started_at)
      VALUES (?,?,?,'local','pending',NULL)`).bind(c.id, c.run, versions.reply.local),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state,started_at)
      VALUES (?,?,?,NULL,'pending',NULL)`).bind(c.id, c.run, versions.routing.local),
    s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,started_at)
      VALUES (?,?,'service',1,'asking',?)`).bind(c.id, c.run, now),
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,outcome,finished_at)
      VALUES (?,?,?,'openai','kept','legacy',?)`).bind(d.id, d.run, versions.reply.local, now),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state,outcome,finished_at)
      VALUES (?,?,?,'openai','kept','legacy',?)`).bind(d.id, d.run, versions.routing.local, now),
    s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,started_at)
      VALUES (?,?,'service',1,'answered',?)`).bind(d.id, d.run, now),
  ]);
  const operations = async () => (await s.one('SELECT count(*) n FROM operations')).n;
  const beforeOps = await operations();
  const snapshot = async () => JSON.stringify((await s.app.db.batch([
    s.app.db.prepare('SELECT ticket_id,state,outcome,finished_at FROM assist_reply_jobs ORDER BY ticket_id'),
    s.app.db.prepare('SELECT ticket_id,state,outcome,finished_at FROM assist_routing_jobs ORDER BY ticket_id'),
    s.app.db.prepare('SELECT ticket_id,state,reason FROM assist_dialogs ORDER BY ticket_id'),
  ])).map(result => result.results));
  await s.scheduled();
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', a.id),
    { state: 'failed', outcome: 'unavailable' });
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', a.id),
    { state: 'failed', outcome: 'provider_disabled' });
  assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', a.id),
    { state: 'human', reason: 'unconfirmed' });
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', b.id),
    { state: 'failed', outcome: 'unavailable' });
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', b.id),
    { state: 'failed', outcome: 'provider_disabled' });
  assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', b.id),
    { state: 'human', reason: 'requested' });
  assert.deepEqual(await s.one('SELECT state,outcome,finished_at FROM assist_reply_jobs WHERE ticket_id=?', c.id),
    { state: 'pending', outcome: null, finished_at: null });
  assert.deepEqual(await s.one('SELECT state,outcome,finished_at FROM assist_routing_jobs WHERE ticket_id=?', c.id),
    { state: 'pending', outcome: null, finished_at: null });
  assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', c.id),
    { state: 'asking', reason: null });
  assert.deepEqual(await s.one('SELECT state,outcome,finished_at FROM assist_reply_jobs WHERE ticket_id=?', d.id),
    { state: 'kept', outcome: 'legacy', finished_at: now });
  assert.deepEqual(await s.one('SELECT state,outcome,finished_at FROM assist_routing_jobs WHERE ticket_id=?', d.id),
    { state: 'kept', outcome: 'legacy', finished_at: now });
  assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', d.id),
    { state: 'answered', reason: null });
  assert.equal((await s.one('SELECT count(*) n FROM assist_reply_jobs WHERE finished_at IS NOT NULL')).n, 3);
  const after = await snapshot();
  await s.scheduled();
  assert.equal(await snapshot(), after);
  assert.equal(await operations(), beforeOps);

  const e = await s.ready();
  const f = await s.ready();
  const g = await s.ready();
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      VALUES (?,?,?,'openai','pending')`).bind(e.id, e.run, versions.reply.local),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state)
      VALUES (?,?,?,'openai','pending')`).bind(f.id, f.run, versions.routing.local),
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      VALUES (?,?,?,'openai','pending')`).bind(g.id, g.run, versions.reply.local),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state)
      VALUES (?,?,?,NULL,'running')`).bind(g.id, g.run, versions.routing.external),
    s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,started_at)
      VALUES (?,?,'service',1,'asking',?)`).bind(g.id, g.run, now),
  ]);
  const ctx = await s.context();
  const finished = async () => (await s.one(`SELECT
      (SELECT count(*) FROM assist_reply_jobs WHERE ticket_id IN (?,?,?) AND state='failed' AND outcome='unavailable')
      + (SELECT count(*) FROM assist_routing_jobs WHERE ticket_id IN (?,?,?) AND state='failed' AND outcome='provider_disabled') n`,
    e.id, f.id, g.id, e.id, f.id, g.id)).n;
  for (let count = 1; count <= 4; count++) {
    assert.equal(await retireExternalJobs(ctx, 1), 1);
    assert.equal(await finished(), count);
  }
  assert.equal(await retireExternalJobs(ctx, 1), 0);
  assert.equal(await finished(), 4);
  assert.deepEqual(await s.one('SELECT state FROM assist_dialogs WHERE ticket_id=?', g.id), { state: 'human' });
});

test('external routing cleanup leaves local dialogues unchanged and asking continues to a local reply', async t => {
  const s = await setup(t);
  const versions = await policyVersions(s.app, s);
  const now = new Date().toISOString();
  const vague = {
    title: '作業中にエラーが出ます', description: '初回の作業で先に進めません。',
    kind: 'incident', category: 'other', impact: 1, urgency: 1,
  };
  async function dialogueTicket(marker) {
    const { targetId: id } = await s.api('requester', 'tickets', {
      ...vague, title: marker + ' ' + vague.title, autoReply: 'local', dialogue: true,
    });
    for (let i = 0; i < 200; i++) {
      const view = await s.api('requester', 'tickets/' + id);
      if (view.ticket.assist_dialog?.state === 'asking') {
        const job = await s.one('SELECT run_id FROM assist_reply_jobs WHERE ticket_id=?', id);
        return { id, run: job.run_id };
      }
      await wait(20);
    }
    assert.fail('dialogue did not ask');
  }
  const askingPending = await dialogueTicket('local-asking-pending');
  const askingRunning = await dialogueTicket('local-asking-running');
  const checkingPending = await dialogueTicket('local-checking-pending');
  const checkingRunning = await dialogueTicket('local-checking-running');
  for (const [item, state, version, consent] of [
    [askingPending, 'pending', versions.routing.external, 'NULL'],
    [askingRunning, 'running', versions.routing.local, "'openai'"],
    [checkingPending, 'pending', versions.routing.external, 'NULL'],
    [checkingRunning, 'running', versions.routing.local, "'openai'"],
  ]) {
    await s.app.db.prepare(`INSERT INTO assist_routing_jobs
      (ticket_id,run_id,policy_version,consent,state,started_at)
      VALUES (?,?,?,${consent},?,${state === 'running' ? '?' : 'NULL'})`)
      .bind(...(state === 'running'
        ? [item.id, item.run, version, state, now]
        : [item.id, item.run, version, state])).run();
  }
  await s.app.db.batch([
    s.app.db.prepare(`UPDATE assist_dialogs SET state='checking',reason='requested' WHERE ticket_id=?`)
      .bind(checkingPending.id),
    s.app.db.prepare(`UPDATE assist_dialogs SET state='checking',reason=null WHERE ticket_id=?`)
      .bind(checkingRunning.id),
  ]);
  await s.scheduled();
  for (const item of [askingPending, askingRunning]) {
    assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', item.id),
      { state: 'asking', reason: null });
    assert.deepEqual(await s.one('SELECT state,outcome,finished_at FROM assist_reply_jobs WHERE ticket_id=?', item.id),
      { state: 'pending', outcome: null, finished_at: null });
    assert.deepEqual(await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', item.id),
      { state: 'failed', outcome: 'provider_disabled' });
    const path = 'tickets/' + item.id;
    const first = await s.api('requester', path + '/assist/dialog', {
      version: 1, step: 1, action: 'answer', answer: 'TypeScript',
    });
    assert.equal(first.ticket.assist_dialog.question, 'symptom');
    const second = await s.api('requester', path + '/assist/dialog', {
      version: 1, step: 2, action: 'answer', answer: 'TS2307',
    });
    assert.equal(second.ticket.assist_dialog.state, 'answered');
    assert.equal(second.replies.filter(reply => reply.author === 'SURF Assist').length, 1);
  }
  for (const [item, reason] of [[checkingPending, 'requested'], [checkingRunning, null]]) {
    assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', item.id),
      { state: 'checking', reason });
    assert.deepEqual(await s.one('SELECT state,outcome,finished_at FROM assist_reply_jobs WHERE ticket_id=?', item.id),
      { state: 'pending', outcome: null, finished_at: null });
    assert.deepEqual(await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', item.id),
      { state: 'failed', outcome: 'provider_disabled' });
  }
});

test('scheduled cleanup checks company, run, key expiry and scheduler in the write batch', async t => {
  const s = await setup(t);
  const versions = await policyVersions(s.app, s);
  const now = new Date().toISOString();
  const ticket = await s.ready();
  await s.app.db.batch([
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state,started_at)
      VALUES (?,?,?,'openai','pending',NULL)`).bind(ticket.id, ticket.run, versions.reply.local),
    s.app.db.prepare(`INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent,state,started_at)
      VALUES (?,?,?,'openai','pending',NULL)`).bind(ticket.id, ticket.run, versions.routing.local),
    s.app.db.prepare(`INSERT INTO assist_dialogs(ticket_id,run_id,question,step,state,started_at)
      VALUES (?,?,'service',1,'asking',?)`).bind(ticket.id, ticket.run, now),
  ]);
  const snapshot = async () => JSON.stringify((await s.app.db.batch([
    s.app.db.prepare('SELECT * FROM assist_reply_jobs WHERE ticket_id=?').bind(ticket.id),
    s.app.db.prepare('SELECT * FROM assist_routing_jobs WHERE ticket_id=?').bind(ticket.id),
    s.app.db.prepare('SELECT * FROM assist_dialogs WHERE ticket_id=?').bind(ticket.id),
  ])).map(result => result.results));
  const unchanged = await snapshot();
  for (const patch of [
    { expiresAt: Date.now() - 1000 },
    { companyPatch: { run: 'changed' } },
    { companyPatch: { id: 'other-company' } },
  ]) {
    assert.equal(await retireExternalJobs(await s.context(patch)), 0);
    assert.equal(await snapshot(), unchanged);
  }
  assert.equal(await retireExternalJobs(await s.context()), 2);
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?', ticket.id),
    { state: 'failed', outcome: 'unavailable' });
  assert.deepEqual(await s.one('SELECT state,outcome FROM assist_routing_jobs WHERE ticket_id=?', ticket.id),
    { state: 'failed', outcome: 'provider_disabled' });
  assert.deepEqual(await s.one('SELECT state,reason FROM assist_dialogs WHERE ticket_id=?', ticket.id),
    { state: 'human', reason: 'unconfirmed' });
});

test('one scheduled run finishes a full batch of 100 jobs and the next run finishes the rest', async t => {
  const s = await setup(t);
  const versions = await policyVersions(s.app, s);
  const base = await s.ready();
  const copy = async (table, key, id, values) => {
    const { results } = await s.app.db.prepare(`PRAGMA table_info(${table})`).all();
    const names = results.map(row => row.name).filter(name => name !== 'number');
    return s.app.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<101)
      INSERT INTO ${table}(${names.join(',')})
      SELECT ${names.map(name => values[name] ?? 'x.' + name).join(',')} FROM ${table} x,n WHERE x.${key}=?`).bind(id);
  };
  await s.app.db.batch([
    await copy('tickets', 'id', base.id, { id: "'bulk-ticket-'||n.i" }),
    await copy('operations', 'event_id', base.run, { event_id: "'bulk-run-'||n.i", operation_id: "'bulk-operation-'||n.i" }),
    await copy('ticket_assist_runs', 'id', base.run, { id: "'bulk-run-'||n.i", ticket_id: "'bulk-ticket-'||n.i" }),
    s.app.db.prepare(`INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,state)
      SELECT ticket_id,id,?,'openai','pending' FROM ticket_assist_runs WHERE id LIKE 'bulk-run-%'`)
      .bind(versions.reply.local),
  ]);
  const pending = async () => (await s.one(`SELECT count(*) n FROM assist_reply_jobs WHERE state='pending'`)).n;
  assert.equal(await pending(), 101);
  await s.scheduled();
  assert.equal(await pending(), 1);
  await s.scheduled();
  assert.equal(await pending(), 0);
});
