import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;

async function loadRetention() {
  const built = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
}

test('10,000 tickets and 10,000 operations are counted and recorded without deleting business rows', async (t) => {
  const mod = await loadRetention();
  const s = await site(t, 'rt-perf');
  const cookie = await s.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const sessionHash = createHash('sha256').update(token).digest('hex');
  await s.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?')
    .bind(4_102_444_800, sessionHash).run();
  const actor = await s.db.prepare(`SELECT id,role,name,department,authz_version FROM users WHERE id='admin'`).first();

  const digits = 'WITH d(x) AS (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9))';
  const old = '2019-01-01T00:00:00.000Z';
  const fixtureStart = performance.now();
  await s.db.prepare(`${digits}
    INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,group_id,
      assignee_id,tags,created_at,updated_at,resolved_at,kind)
    SELECT 'perf-ticket-' || a.x || b.x || c.x || e.x, 'requester', 'perf', 'perf', 'other', 1, 2,
      'resolved', 'helpdesk', 'agent', '', ?, ?, ?, 'incident'
    FROM d a, d b, d c, d e`).bind(old, old, old).run();
  await s.db.prepare(`${digits}
    INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,
      correlation_id,occurred_at)
    SELECT 'perf-op-' || a.x || b.x || c.x || e.x, 'admin', 'perf-operation-' || a.x || b.x || c.x || e.x,
      'perf.event', 'perf', 'hash', '{}', 'perf-corr-' || a.x || b.x || c.x || e.x, ?
    FROM d a, d b, d c, d e`).bind(old).run();
  const fixtureMs = performance.now() - fixtureStart;
  const tickets = Number(await s.db.prepare('SELECT count(*) AS n FROM tickets').first('n'));
  const operations = Number(await s.db.prepare('SELECT count(*) AS n FROM operations').first('n'));
  assert.ok(tickets >= 10_000);
  assert.ok(operations >= 10_000);

  const company = { id: 'rt-perf', mode: 'demo' };
  const run = async (now) => {
    const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: '{}',
    });
    const started = performance.now();
    const response = await mod.retentionScan({
      db: s.db, actor, request, correlation: crypto.randomUUID(), session: sessionHash, company,
    }, { now });
    const elapsed = performance.now() - started;
    return { status: response.status, body: await response.json(), elapsed };
  };
  const now = Date.parse('2027-01-01T00:00:00.000Z');
  const first = await run(now);
  assert.equal(first.status, 200);
  assert.equal(first.body.skipped, false);
  assert.equal(first.body.clockSkipped, false);
  assert.ok(first.body.counts.ticket.counted >= 10_000);
  assert.ok(first.body.counts.audit.counted >= 10_000);
  assert.equal(first.body.counts.ticket.deleted, 0);
  assert.equal(first.body.counts.audit.deleted, 0);
  assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM tickets').first('n')), tickets);
  assert.equal(Number(await s.db.prepare("SELECT count(*) AS n FROM operations WHERE action='perf.event'").first('n')), 10_000);

  const second = await run(now + DAY);
  assert.equal(second.status, 200);
  assert.equal(second.body.skipped, false);
  assert.ok(second.body.counts.ticket.counted >= 10_000);
  assert.ok(second.body.counts.audit.counted >= 10_000);
  assert.equal(second.body.counts.ticket.deleted, 0);
  assert.equal(second.body.counts.audit.deleted, 0);
  assert.equal(second.body.counts.temporary.deleted, 0);

  const summary = {
    tickets: 10_000, operations: 10_000,
    fixtureMs: Math.round(fixtureMs),
    firstScanMs: Math.round(first.elapsed),
    secondScanMs: Math.round(second.elapsed),
    ticketCounted: first.body.counts.ticket.counted,
    auditCounted: first.body.counts.audit.counted,
  };
  t.diagnostic(`retention performance ${JSON.stringify(summary)}`);
  console.log('RETENTION_PERF ' + JSON.stringify(summary));
});
