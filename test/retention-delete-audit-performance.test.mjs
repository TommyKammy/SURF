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

test('20,000 operations and 30,000 access events delete within daily limits and finish on the next run', async (t) => {
  const mod = await loadRetention();
  const nowMs = Date.now();
  const s = await site(t, 'rt-perf-audit', { retention: { delete: true } });
  const cookie = await s.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  await s.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?')
    .bind(4_102_444_800, session).run();
  const actor = await s.db.prepare(
    "SELECT id,role,name,department,authz_version FROM users WHERE id='admin'").first();
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES ('rt-perf-audit-prev','admin','rt-perf-audit-prev','retention.run','retention:scan','h','{}','c',?)`)
    .bind(new Date(nowMs - 2 * DAY).toISOString()).run();

  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const digits = 'WITH d(x) AS (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9))';
  const seq = 'a.x*10000+b.x*1000+c.x*100+d.x*10+e.x';
  const suffix = 'a.x||b.x||c.x||d.x||e.x';
  const fixtureStart = performance.now();
  await s.db.prepare(`${digits}
    INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,
      correlation_id,occurred_at)
    SELECT 'audit-perf-op-'||${suffix},'admin','audit-perf-op-'||${suffix},'audit.perf.event',
      'perf','hash','{}','audit-perf-corr-'||${suffix},?
    FROM d a,d b,d c,d d,d e WHERE ${seq} < 20000`).bind(old).run();
  await s.db.prepare(`${digits}
    INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
    SELECT 'audit-perf-access-'||${suffix},'admin','audit.perf','OK',?
    FROM d a,d b,d c,d d,d e WHERE ${seq} < 30000`).bind(old).run();
  const fixtureMs = performance.now() - fixtureStart;
  const countRows = async () => ({
    operations: Number(await s.db.prepare(
      "SELECT count(*) AS n FROM operations WHERE event_id LIKE 'audit-perf-op-%'").first('n')),
    events: Number(await s.db.prepare(
      "SELECT count(*) AS n FROM access_events WHERE correlation_id LIKE 'audit-perf-access-%'").first('n')),
  });
  const initial = await countRows();
  assert.deepEqual(initial, { operations: 20000, events: 30000 });

  const company = { id: 'rt-perf-audit', mode: 'demo', retention: { delete: true } };
  const scan = async (now) => {
    const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: '{}',
    });
    const started = performance.now();
    const response = await mod.retentionScan({
      db: s.db, actor, request, correlation: crypto.randomUUID(), session, company,
    }, { now });
    return { status: response.status, body: await response.json(), elapsed: performance.now() - started };
  };
  const first = await scan(nowMs);
  assert.equal(first.status, 200);
  assert.equal(first.body.deletion.state, 'ran');
  assert.equal(first.body.deletion.failed, 0);
  const afterFirst = await countRows();
  const deletedFirst = initial.operations + initial.events - afterFirst.operations - afterFirst.events;
  assert.ok(deletedFirst > 0);
  let scans = 1;
  let remaining = afterFirst;
  while (remaining.operations + remaining.events > 0 && scans < 4) {
    const next = await scan(nowMs + scans * DAY);
    assert.equal(next.status, 200);
    assert.equal(next.body.deletion.state, 'ran');
    assert.equal(next.body.deletion.failed, 0);
    scans += 1;
    remaining = await countRows();
  }
  assert.deepEqual(remaining, { operations: 0, events: 0 });
  const summary = {
    operations: 20000, events: 30000,
    fixtureMs: Math.round(fixtureMs),
    firstScanMs: Math.round(first.elapsed),
    firstScanDeleted: deletedFirst,
    firstScanRemaining: afterFirst.operations + afterFirst.events,
    totalScans: scans,
  };
  t.diagnostic(`retention audit deletion performance ${JSON.stringify(summary)}`);
  console.log('RETENTION_DELETE_AUDIT_PERF ' + JSON.stringify(summary));
  assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM retention_expired').first('n')), 0);
  assert.equal(Number(await s.db.prepare('SELECT count(*) AS n FROM retention_checks').first('n')), 0);
});
