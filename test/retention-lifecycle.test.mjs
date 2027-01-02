import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrations = new URL('../migrations/', import.meta.url);
const DAY = 86_400_000;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let mod;
async function loadRetention() {
  if (mod) return mod;
  const built = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  mod = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
  return mod;
}

async function sessionFor(app, persona = 'admin') {
  assert.ok(typeof app.login === 'function', 'expected a site() instance');
  const cookie = await app.login(persona);
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = sha256(token);
  // Fixed-time scans run far ahead of the real clock; keep the test login
  // alive into 2100 so the scan's principal check and cleanup do not remove
  // the session the test is using.
  await app.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?')
    .bind(4_102_444_800, session).run();
  const actor = await app.db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id=?`).bind(persona).first();
  assert.ok(actor, `actor ${persona}`);
  return { cookie, session, actor };
}

function companyFor(id, config = {}) {
  return { id, mode: 'demo', ...(config.retention ? { retention: config.retention } : {}) };
}

async function directScan(app, company, now, session, key = randomUUID()) {
  const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key },
    body: '{}',
  });
  const response = await mod.retentionScan({
    db: app.db, actor: session.actor, request,
    correlation: randomUUID(), session: session.session, company,
  }, { now });
  return { status: response.status, body: await response.json() };
}

async function tableCounts(db, predicate = () => true) {
  const tables = (await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all()).results.map((row) => row.name).sort();
  const counts = {};
  for (const table of tables) {
    if (!predicate(table)) continue;
    const row = await db.prepare(`SELECT count(*) AS n FROM "${table.replaceAll('"', '""')}"`).first();
    counts[table] = Number(row.n);
  }
  return counts;
}

async function endedAt(db, tableName, targetId) {
  const row = await db.prepare('SELECT ended_at FROM retention_ends WHERE table_name=? AND target_id=?')
    .bind(tableName, targetId).first();
  return row?.ended_at ?? null;
}

test('retention_ends records screen, SCIM and Entra deactivation, inactive creation and reactivation', async (t) => {
  const id = 'rt-triggers';
  const scimToken = 'tok-' + 'a'.repeat(32);
  const s = await site(t, id, {
    scim: {
      provider: 'okta',
      keys: [{ digest: sha256(id + ':' + scimToken), expiresAt: Date.now() + 3_600_000 }],
      allowReactivation: true,
    },
    entraLinks: { employee: 'requester', boss: 'manager' },
  });
  const admin = await s.login('admin');
  const create = await s.call('users', admin, {
    name: '無効のまま作成', email: 'inactive-create@example.test', active: false,
  });
  assert.equal(create.status, 201, await create.clone().text());
  const created = await create.json();
  const createdId = created.user?.id ?? created.targetId;
  const createdRow = await s.db.prepare('SELECT id,active,version FROM users WHERE id=?')
    .bind(createdId).first();
  assert.equal(createdRow.active, 0);
  const firstEnd = await endedAt(s.db, 'users', createdId);
  assert.ok(firstEnd && Number.isFinite(Date.parse(firstEnd)));

  const reactivate = await s.call('users/' + createdId, admin, {
    active: true, version: createdRow.version,
  }, 'PATCH');
  assert.equal(reactivate.status, 200, await reactivate.clone().text());
  assert.equal(await endedAt(s.db, 'users', createdId), null);

  await sleep(15);
  const afterReactivate = await s.db.prepare('SELECT version FROM users WHERE id=?')
    .bind(createdId).first();
  const deactivate = await s.call('users/' + createdId, admin, {
    active: false, version: afterReactivate.version,
  }, 'PATCH');
  assert.equal(deactivate.status, 200, await deactivate.clone().text());
  const secondEnd = await endedAt(s.db, 'users', createdId);
  assert.ok(secondEnd && secondEnd > firstEnd, `${secondEnd} > ${firstEnd}`);

  // SCIM create/deactivate/reactivate uses the same users triggers.
  const scimHeaders = {
    authorization: 'Bearer ' + scimToken,
    accept: 'application/scim+json', 'content-type': 'application/scim+json',
  };
  const scimCreated = await fetch(s.origin + '/api/v1/scim/v2/Users', {
    method: 'POST', headers: scimHeaders,
    body: JSON.stringify({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'scim-retention@example.test',
      name: { givenName: 'Scim', familyName: 'Retention' },
      emails: [{ value: 'scim-retention@example.test', primary: true }],
      active: true,
    }),
  });
  const scimUser = await scimCreated.json();
  assert.equal(scimCreated.status, 201, JSON.stringify(scimUser));
  const scimRow = await s.db.prepare('SELECT user_id FROM surf_scim_users WHERE id=?')
    .bind(scimUser.id).first();
  assert.ok(scimRow?.user_id);
  const scimPatch = (active) => fetch(s.origin + '/api/v1/scim/v2/Users/' + scimUser.id, {
    method: 'PATCH', headers: scimHeaders,
    body: JSON.stringify({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
      Operations: [{ op: 'replace', path: 'active', value: active }],
    }),
  });
  let scimResponse = await scimPatch(false);
  assert.equal(scimResponse.status, 200, await scimResponse.clone().text());
  assert.equal((await scimResponse.json()).active, false);
  assert.ok(await endedAt(s.db, 'users', scimRow.user_id));
  await sleep(15);
  scimResponse = await scimPatch(true);
  assert.equal(scimResponse.status, 200, await scimResponse.clone().text());
  assert.equal(await endedAt(s.db, 'users', scimRow.user_id), null);
  scimResponse = await scimPatch(false);
  assert.equal(scimResponse.status, 200, await scimResponse.clone().text());
  assert.ok(await endedAt(s.db, 'users', scimRow.user_id));

  // Entra-compatible directory sync records the deactivation too.
  const endpoint = 'directory-sync/entra';
  const batch = {
    company: id, revision: 1, dryRun: true,
    users: [{ externalId: 'employee', active: false, department: '開発', managerExternalId: null }],
  };
  const previewResponse = await s.call(endpoint, admin, batch);
  assert.equal(previewResponse.status, 200, await previewResponse.clone().text());
  const preview = await previewResponse.json();
  assert.equal(preview.changed, 1);
  const sync = await s.call(endpoint, admin, {
    ...batch, dryRun: false, preview: preview.preview,
  }, 'POST', randomUUID());
  assert.equal(sync.status, 200, await sync.clone().text());
  assert.equal((await sync.json()).disabled, 1);
  assert.ok(await endedAt(s.db, 'users', 'requester'));
  assert.equal(await endedAt(s.db, 'users', 'admin'), null);

  // Company-local table triggers share the same retention_ends ledger.
  await s.db.prepare(`INSERT INTO surf_mock_accounts(external_id,active,contractor_group,version,last_ticket)
    VALUES ('mock-retention',1,1,1,1)`).run();
  await s.db.prepare(`UPDATE surf_mock_accounts SET active=0,contractor_group=0,version=2
    WHERE external_id='mock-retention'`).run();
  assert.ok(await endedAt(s.db, 'surf_mock_accounts', 'mock-retention'));
  await s.db.prepare(`UPDATE surf_mock_accounts SET active=1,contractor_group=1,version=3
    WHERE external_id='mock-retention'`).run();
  assert.equal(await endedAt(s.db, 'surf_mock_accounts', 'mock-retention'), null);
});

test('migration 0077 upgrades a 0076 database, backfills end dates and replaces the old policies', async (t) => {
  await loadRetention();
  const dir = await mkdtemp(join(tmpdir(), 'surf-retention-0076-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const oldMigrations = join(dir, 'old-migrations');
  await mkdir(oldMigrations, { recursive: true });
  for (const file of (await readdir(migrations)).sort()) {
    if (/^\d+_.+\.sql$/.test(file) && file < '0077_retention.sql') {
      await copyFile(new URL(file, migrations), join(oldMigrations, file));
    }
  }
  const persist = join(dir, 'db');
  const stamp = '2026-12-01T00:00:00.000Z';
  let app = await start({ persist, migrationsDir: oldMigrations, environment: 'development' });
  let beforeTables;
  try {
    await app.db.batch([
      app.db.prepare("UPDATE users SET active=0 WHERE id='requester'"),
      app.db.prepare("UPDATE articles SET published_version=NULL WHERE id='b0000000-0000-4000-8000-000000000001'"),
      app.db.prepare(`INSERT INTO saas_licenses
        (id,name,vendor,group_id,seats,cost_per_seat,billing,active,created_at,updated_at)
        VALUES ('old-license','Old license','Vendor','helpdesk',1,0,'monthly',0,?,?)`).bind(stamp, stamp),
      app.db.prepare(`INSERT INTO assets
        (id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES ('old-asset','OLD-1','Old asset','device','retired','helpdesk',?,?)`).bind(stamp, stamp),
      // Version 1 was replaced, version 2 is published and version 3 waits.
      app.db.prepare("INSERT INTO articles(id,current_version,published_version) VALUES ('old-article',3,2)"),
      ...[1, 2, 3].map((version) => app.db.prepare(`INSERT INTO article_versions
        (article_id,version,title,category,body,visibility,author_id,created_at)
        VALUES ('old-article',?,'Old','IT','Old','company','admin',?)`).bind(version, stamp)),
      app.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
        VALUES ('before-0077','admin','test.event','OK',?)`).bind(stamp),
    ]);
    beforeTables = await tableCounts(app.db, (table) =>
      table !== 'local_migrations' && table !== 'governance_retention_policies');
    await app.mf.dispose();
  } catch (error) {
    await app?.mf.dispose();
    throw error;
  }

  app = await start({ persist, environment: 'development' });
  try {
    assert.equal(await app.db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');
    const afterTables = await tableCounts(app.db, (table) =>
      table !== 'local_migrations' && table !== 'governance_retention_policies'
        && table !== 'retention_ends' && !table.startsWith('sqlite_'));
    for (const [table, count] of Object.entries(beforeTables)) {
      if (!(table in afterTables)) continue;
      assert.equal(afterTables[table], count, table);
    }
    const policies = (await app.db.prepare(
      'SELECT id,retention_days,disposition,legal_status FROM governance_retention_policies ORDER BY id',
    ).all()).results;
    assert.deepEqual(policies.map((row) => row.id).sort(), [...mod.RETENTION_KINDS].sort());
    const ticketPolicy = policies.find((row) => row.id === 'ticket');
    assert.equal(ticketPolicy.retention_days, 1825);
    assert.equal(ticketPolicy.disposition, 'delete');
    assert.equal(ticketPolicy.legal_status, 'provisional');
    assert.equal(policies.find((row) => row.id === 'audit').disposition, 'delete');

    const migrated = await endedAt(app.db, 'users', 'requester');
    assert.ok(migrated);
    assert.ok(migrated > stamp, `migration time counts existing inactive rows: ${migrated}`);
    assert.equal(await endedAt(app.db, 'users', 'admin'), null);
    assert.ok(await endedAt(app.db, 'saas_licenses', 'old-license'));
    assert.ok((await endedAt(app.db, 'assets', 'old-asset')) > stamp);
    assert.ok(await endedAt(app.db, 'article_versions', 'b0000000-0000-4000-8000-000000000001:1'));
    assert.ok((await endedAt(app.db, 'article_versions', 'old-article:1')) > stamp);
    assert.equal(await endedAt(app.db, 'article_versions', 'old-article:2'), null);
    assert.equal(await endedAt(app.db, 'article_versions', 'old-article:3'), null);

    // The triggers work after the upgrade and reactivation clears the row.
    await app.db.prepare("UPDATE users SET active=0 WHERE id='agent'").run();
    assert.ok(await endedAt(app.db, 'users', 'agent'));
    await app.db.prepare("UPDATE users SET active=1 WHERE id='agent'").run();
    assert.equal(await endedAt(app.db, 'users', 'agent'), null);
    await app.db.prepare("UPDATE users SET active=1 WHERE id='requester'").run();
    assert.equal(await endedAt(app.db, 'users', 'requester'), null);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM local_migrations WHERE version=?')
      .bind('0077_retention.sql').first('n'), 1);
  } finally {
    await app?.mf.dispose();
  }
});

test('manual and scheduler retention entrypoints accept only their own credentials and reject bad input', async (t) => {
  await loadRetention();
  const adminSite = await site(t, 'rt-admin');
  const admin = await adminSite.login('admin');
  const agent = await adminSite.login('agent');
  const requester = await adminSite.login('requester');
  const platformAgent = await adminSite.login('platform-agent');
  const post = (cookie, body = '{}', path = '/api/v1/retention/scan') => fetch(
    adminSite.origin + path, {
      method: 'POST',
      headers: {
        origin: adminSite.origin,
        ...(cookie ? { cookie } : {}),
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body,
    },
  );
  assert.equal((await post(null)).status, 401);
  assert.equal((await post(agent)).status, 403);
  assert.equal((await post(requester)).status, 403);
  assert.equal((await post(platformAgent)).status, 403);
  const getScan = await fetch(adminSite.origin + '/api/v1/retention/scan', {
    headers: { origin: adminSite.origin, cookie: admin },
  });
  assert.equal(getScan.status, 404);
  const noOperationKey = await fetch(adminSite.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: adminSite.origin, cookie: admin, 'content-type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(noOperationKey.status, 400);
  const badBody = await post(admin, '{"automatic":"yes"}');
  assert.equal(badBody.status, 400);
  const extraBody = await post(admin, '{"automatic":true,"extra":1}');
  assert.equal(extraBody.status, 400);
  assert.equal(await adminSite.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first('n'), 0);

  const first = await post(admin, '{"automatic":true}');
  assert.equal(first.status, 200, await first.clone().text());
  const firstBody = await first.json();
  assert.equal(firstBody.skipped, false);
  assert.match(firstBody.operationId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(firstBody.counts).sort(), [...mod.RETENTION_KINDS].sort());
  for (const entry of Object.values(firstBody.counts)) {
    assert.deepEqual(Object.keys(entry).sort(), ['counted', 'deleted']);
    assert.equal(typeof entry.counted, 'number');
    assert.equal(typeof entry.deleted, 'number');
  }
  const second = await post(admin);
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.skipped, true);
  assert.equal(secondBody.operationId, null);
  assert.deepEqual(secondBody.counts, {});
  assert.equal(await adminSite.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first('n'), 1);

  const id = 'rt-scheduler';
  const rawKey = 'surf_job_v1_' + 'b'.repeat(64);
  const expiresAt = Date.now() + 3_600_000;
  const scheduler = await site(t, id, {
    scheduler: { keys: [{ digest: sha256(id + ':' + rawKey), expiresAt }] },
  });
  const schedulerAdmin = await scheduler.login('admin');
  const send = (overrides = {}) => {
    const headers = {
      authorization: 'Bearer ' + (overrides.key ?? rawKey),
      'x-surf-runner-company': overrides.company ?? id,
      'content-type': 'application/json',
      'idempotency-key': overrides.operation ?? randomUUID(),
      ...(overrides.cookie ? { cookie: overrides.cookie } : {}),
    };
    if (overrides.key === null) delete headers.authorization;
    if (overrides.company === null) delete headers['x-surf-runner-company'];
    if (overrides.cookie) delete headers.authorization;
    if (overrides.omitOperation) delete headers['idempotency-key'];
    return fetch(scheduler.origin + '/api/v1/scheduled/retention', {
      method: overrides.method ?? 'POST',
      headers,
      body: overrides.method === 'GET' ? undefined : JSON.stringify(overrides.body ?? {}),
    });
  };
  assert.equal((await send({ key: null })).status, 401);
  assert.equal((await send({ key: 'surf_job_v1_' + 'c'.repeat(64) })).status, 401);
  assert.equal((await send({ company: null })).status, 401);
  assert.equal((await send({ company: 'other' })).status, 401);
  assert.equal((await send({ cookie: schedulerAdmin })).status, 401);
  assert.equal((await send({ method: 'GET' })).status, 404);
  assert.equal((await send({ body: { automatic: true } })).status, 400);
  assert.equal((await send({ omitOperation: true })).status, 400);
  assert.equal((await send({ operation: 'not-a-uuid' })).status, 400);
  assert.equal(await scheduler.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first('n'), 0);

  const scheduled = await send();
  assert.equal(scheduled.status, 200, await scheduled.clone().text());
  const scheduledBody = await scheduled.json();
  assert.equal(scheduledBody.skipped, false);
  const operation = await scheduler.db.prepare(
    "SELECT actor_id,occurred_at FROM operations WHERE action='retention.run'").first();
  assert.equal(operation.actor_id, 'system-scheduler');
  const marker = await scheduler.db.prepare(
    "SELECT succeeded_at,key_expires_at FROM surf_scheduled_runs WHERE task='retention'").first();
  assert.ok(marker?.succeeded_at);
  assert.equal(marker.key_expires_at, expiresAt);
  const again = await send();
  assert.equal(again.status, 200);
  const againBody = await again.json();
  assert.equal(againBody.skipped, true);
  assert.equal(await scheduler.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first('n'), 1);
});

test('concurrent scans apply once, future runs are ignored and 35 days runs count-only', async (t) => {
  await loadRetention();
  const race = await site(t, 'rt-race');
  const raceSession = await sessionFor(race, 'admin');
  const raceCompany = companyFor('rt-race');
  const now = '2027-03-10T03:00:00.000Z';
  const pair = await Promise.all([
    directScan(race, raceCompany, now, raceSession),
    directScan(race, raceCompany, now, raceSession),
  ]);
  assert.deepEqual(pair.map((entry) => entry.status), [200, 200]);
  assert.equal(pair.filter((entry) => entry.body.skipped === false).length, 1);
  assert.equal(pair.filter((entry) => entry.body.skipped === true).length, 1);
  assert.equal(await race.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first('n'), 1);

  const clock = await site(t, 'rt-clock');
  const clockSession = await sessionFor(clock, 'admin');
  const clockCompany = companyFor('rt-clock');
  const forward = await directScan(clock, clockCompany, '2027-03-10T03:00:00.000Z', clockSession);
  assert.equal(forward.body.skipped, false);
  // A future run is ignored when the clock moves back, so the earlier day runs.
  const backward = await directScan(clock, clockCompany, '2027-03-09T03:00:00.000Z', clockSession);
  assert.equal(backward.body.skipped, false);
  assert.equal(backward.body.clockSkipped, false);
  assert.ok(backward.body.counts.ticket);
  assert.equal(await clock.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first('n'), 2);

  const thirtyFour = await site(t, 'rt-34');
  const session34 = await sessionFor(thirtyFour, 'admin');
  const company34 = companyFor('rt-34');
  const startMs = Date.parse('2027-01-01T00:00:00.000Z');
  const first34 = await directScan(thirtyFour, company34, startMs, session34);
  assert.equal(first34.body.skipped, false);
  assert.equal(first34.body.clockSkipped, false);
  await thirtyFour.db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
    .bind('temp-34', 'requester', Math.floor(startMs / 1000) + 60).run();
  const at34 = await directScan(thirtyFour, company34, startMs + 34 * DAY, session34);
  assert.equal(at34.body.skipped, false);
  assert.equal(at34.body.clockSkipped, false);
  assert.ok(at34.body.counts.temporary.deleted >= 1);
  assert.equal(await thirtyFour.db.prepare(
    "SELECT count(*) AS n FROM local_sessions WHERE token='temp-34'").first('n'), 0);

  const thirtyFive = await site(t, 'rt-35');
  const session35 = await sessionFor(thirtyFive, 'admin');
  const company35 = companyFor('rt-35');
  const first35 = await directScan(thirtyFive, company35, startMs, session35);
  assert.equal(first35.body.skipped, false);
  await thirtyFive.db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
    .bind('temp-35', 'requester', Math.floor(startMs / 1000) + 60).run();
  const at35 = await directScan(thirtyFive, company35, startMs + 35 * DAY, session35);
  assert.equal(at35.body.skipped, false);
  assert.equal(at35.body.clockSkipped, true);
  assert.ok(at35.body.counts.temporary.counted >= 1);
  assert.equal(at35.body.counts.temporary.deleted, 0);
  assert.equal(await thirtyFive.db.prepare(
    "SELECT count(*) AS n FROM local_sessions WHERE token='temp-35'").first('n'), 1);
  const detail35 = await thirtyFive.db.prepare(
    "SELECT detail FROM operations WHERE action='retention.run' ORDER BY occurred_at DESC LIMIT 1")
    .first('detail');
  assert.equal(JSON.parse(detail35).clockSkipped, true);
  const nextDay = await directScan(thirtyFive, company35, startMs + 36 * DAY, session35);
  assert.equal(nextDay.body.skipped, false);
  assert.equal(nextDay.body.clockSkipped, false);
  assert.ok(nextDay.body.counts.temporary.deleted >= 1);
  assert.equal(await thirtyFive.db.prepare(
    "SELECT count(*) AS n FROM local_sessions WHERE token='temp-35'").first('n'), 0);
});

test('retention.run stores only per-kind counts, never the underlying records', async (t) => {
  await loadRetention();
  const id = 'rt-counts';
  const s = await site(t, id);
  const session = await sessionFor(s, 'admin');
  const admin = session.cookie;
  const marker = 'RETENTION-SECRET-MARKER-' + randomUUID();
  // The report shows only runs up to the real current time.
  const now = new Date().toISOString();
  await s.db.batch([
    s.db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,
      group_id,assignee_id,tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      randomUUID(), 'requester', marker, marker, 'other', 1, 1, 'resolved', 'helpdesk', 'agent',
      '', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', 'incident'),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?,?,?,?)`).bind('corr-' + marker, 'admin', marker, 'OK', '2020-01-01T00:00:00.000Z'),
  ]);
  const nonTemp = (table) => !['temporary', 'system', 'current'].includes(mod.TABLE_RETENTION[table]?.kind);
  const before = await tableCounts(s.db, nonTemp);
  const scan = await directScan(s, companyFor(id), now, session);
  assert.equal(scan.status, 200);
  assert.ok(scan.body.counts.ticket.counted >= 1);
  assert.ok(scan.body.counts.audit.counted >= 1);
  assert.equal(JSON.stringify(scan.body).includes(marker), false);
  const after = await tableCounts(s.db, nonTemp);
  for (const table of Object.keys(before)) {
    if (table === 'operations') {
      assert.equal(after[table], before[table] + 1, table);
    } else {
      assert.equal(after[table], before[table], table);
    }
  }
  const row = await s.db.prepare(`SELECT target_id,detail FROM operations
    WHERE action='retention.run' ORDER BY occurred_at DESC LIMIT 1`).first();
  assert.equal(row.target_id, 'retention:scan');
  assert.equal(row.detail.includes(marker), false);
  const detail = JSON.parse(row.detail);
  assert.deepEqual(Object.keys(detail).sort(), [...mod.RETENTION_KINDS].sort());
  for (const kind of mod.RETENTION_KINDS) {
    assert.deepEqual(Object.keys(detail[kind]).sort(), ['counted', 'deleted']);
    assert.equal(typeof detail[kind].counted, 'number');
    assert.equal(typeof detail[kind].deleted, 'number');
  }
  const report = await (await s.call('governance/retention', admin)).json();
  assert.equal(JSON.stringify(report).includes(marker), false);
  const ticket = report.policies.find((policy) => policy.id === 'ticket');
  assert.equal(ticket.expired_count, scan.body.counts.ticket.counted);
  assert.equal(ticket.counted, scan.body.counts.ticket.counted);
  assert.equal(ticket.deleted_count, scan.body.counts.ticket.deleted);
  assert.ok(ticket.last_counted_at);
  assert.equal(report.latest_counted_at, ticket.last_counted_at);

  // A run recorded by a wrong clock in the future is not shown as the latest.
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES ('future-report','admin','op-future-report','retention.run','retention:scan','h','{}','corr-future-report',?)`)
    .bind(new Date(Date.now() + 86_400_000).toISOString()).run();
  const later = await (await s.call('governance/retention', admin)).json();
  assert.equal(later.latest_counted_at, report.latest_counted_at);
});

test('more expired logins than one batch holds are deleted over several days', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-temp-many');
  const old = Math.floor(Date.now() / 1000) - 3600;
  const iso = new Date().toISOString();
  // The sessions sort opposite to their assertions, so the first batch of each differs.
  const numbers = `WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i+1 FROM n WHERE i<1699)`;
  await s.db.batch([
    s.db.prepare(`${numbers} INSERT INTO integration_idp_assertions
      (id,issuer,subject,audience,nonce,redirect_uri,email,display_name,expires_at,created_at)
      SELECT 'a'||i,'iss','sub'||i,'aud','n','http://127.0.0.1/cb','a@example.test','A',?,? FROM n`).bind(old, iso),
    s.db.prepare(`${numbers} INSERT INTO integration_idp_sessions
      (token_hash,assertion_id,issuer,subject,audience,email,display_name,expires_at,created_at)
      SELECT 's'||(5000-i),'a'||i,'iss','sub'||i,'aud','a@example.test','A',?,? FROM n`).bind(old, iso),
  ]);
  const left = async () => [
    await s.db.prepare('SELECT count(*) AS n FROM integration_idp_sessions').first('n'),
    await s.db.prepare('SELECT count(*) AS n FROM integration_idp_assertions').first('n'),
  ];
  const session = await sessionFor(s, 'admin');
  for (const [day, deleted, expected] of [[0, 1000, [200, 200]], [1, 400, [0, 0]]]) {
    const scan = await directScan(s, companyFor('rt-temp-many'), Date.now() + day * DAY, session);
    assert.equal(scan.status, 200, JSON.stringify(scan.body));
    assert.equal(scan.body.counts.temporary.deleted, deleted);
    assert.deepEqual(await left(), expected);
  }
});

test('the daily scan deletes only expired temporary rows and keeps active logins working', async (t) => {
  await loadRetention();
  const id = 'rt-temp';
  const s = await site(t, id);
  const admin = await s.login('admin');
  const requester = await s.login('requester');
  const nowMs = Date.now();
  const pastSec = Math.floor(nowMs / 1000) - 3600;
  const futureSec = Math.floor(nowMs / 1000) + 3600;
  const pastMs = nowMs - 3_600_000;
  const futureMs = nowMs + 3_600_000;
  const iso = new Date(nowMs).toISOString();
  await s.db.batch([
    s.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at) VALUES
      ('expired-local','requester',?),('viewer-expired-session','requester',?),
      ('viewer-valid-session','requester',?),('valid-local','requester',?)`)
      .bind(pastSec, pastSec, futureSec, futureSec),
    s.db.prepare(`INSERT INTO surf_oidc_sessions(token) VALUES ('expired-local'),('valid-local')`),
    s.db.prepare(`INSERT INTO surf_oidc_states
      (state_hash,binding_hash,nonce,code_verifier,redirect_uri,return_to,expires_at,created_at)
      VALUES ('expired-state','b','n','v','http://127.0.0.1/cb','/',?,?),
        ('valid-state','b','n','v','http://127.0.0.1/cb','/',?,?)`)
      .bind(pastSec, iso, futureSec, iso),
    s.db.prepare(`INSERT INTO surf_scim_requests(id,occurred_at) VALUES ('expired-scim',?),('recent-scim',?)`)
      .bind(nowMs - 120_000, nowMs - 30_000),
    s.db.prepare(`INSERT INTO integration_idp_assertions
      (id,issuer,subject,audience,nonce,redirect_uri,email,display_name,expires_at,created_at)
      VALUES ('expired-assert-expired-session','iss','sub','aud','n','http://127.0.0.1/cb','a@example.test','A',?,?),
        ('expired-assert-active-session','iss','sub','aud','n','http://127.0.0.1/cb','b@example.test','B',?,?),
        ('valid-assert','iss','sub','aud','n','http://127.0.0.1/cb','c@example.test','C',?,?)`)
      .bind(pastSec, iso, pastSec, iso, futureSec, iso),
    s.db.prepare(`INSERT INTO integration_idp_sessions
      (token_hash,assertion_id,issuer,subject,audience,email,display_name,expires_at,created_at)
      VALUES ('expired-session-hash','expired-assert-expired-session','iss','sub','aud','a@example.test','A',?,?),
        ('valid-session-hash','expired-assert-active-session','iss','sub','aud','b@example.test','B',?,?)`)
      .bind(pastSec, iso, futureSec, iso),
    s.db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,
      group_id,assignee_id,tags,created_at,updated_at,resolved_at,kind)
      VALUES ('temp-contract-ticket','requester','t','d','other',1,1,'open','helpdesk','agent','',?,?,NULL,'incident')`)
      .bind(iso, iso),
    s.db.prepare(`INSERT INTO catalog_requests(id,item_id,catalog_revision,requester_id,manager_id,owner_id,
      version,content_version,state,ticket_id,created_at,updated_at)
      VALUES ('temp-contract-request','pc-loan',1,'requester','manager','service-owner',1,1,'approved',
        'temp-contract-ticket',?,?)`).bind(iso, iso),
    s.db.prepare(`INSERT INTO surf_contract_jobs(ticket_id,request_id,external_id,kind,status,updated_at)
      VALUES ('temp-contract-ticket','temp-contract-request','ext-temp','disable','ready',?)`).bind(iso),
    s.db.prepare(`INSERT INTO surf_contract_locks(external_id,ticket_id,version,token,expires_at)
      VALUES ('temp-contract-ticket','temp-contract-ticket',1,'tok',?)`).bind(pastMs),
    s.db.prepare(`INSERT INTO surf_request_drafts(id,source,client_id,external_ref,correlation_id,
      initial_hash,item_id,revision,group_id,recipient_ref,recipient_id,authz,department,external_fields,
      created_at,expires_at,updated_at,state,version)
      VALUES ('expired-draft','external','client','ref-expired',?,'hash','pc-loan',1,'helpdesk','requester',
        'requester',1,'総務','{}',?,?,?,'draft',1),
        ('valid-draft','external','client','ref-valid',?,'hash','pc-loan',1,'helpdesk','requester',
        'requester',1,'総務','{}',?,?,?,'draft',1)`)
      .bind(randomUUID(), iso, pastMs, iso, randomUUID(), iso, futureMs, iso),
    s.db.prepare(`INSERT INTO surf_draft_payloads(draft_id,answers) VALUES ('expired-draft','{}'),('valid-draft','{}')`),
    s.db.prepare(`INSERT INTO surf_case_viewers(client_id,user_id,session_hash,authz_version,token_hash,expires_at)
      VALUES ('expired-viewer','requester','viewer-valid-session',1,'vh1',?),
        ('session-expired-viewer','requester','viewer-expired-session',1,'vh2',?),
        ('valid-viewer','requester','viewer-valid-session',1,'vh3',?)`)
      .bind(pastMs, futureMs, futureMs),
  ]);
  const scan = await s.call('retention/scan', admin, {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const body = await scan.json();
  assert.equal(body.skipped, false);
  assert.equal(body.counts.temporary.counted, 11);
  assert.equal(body.counts.temporary.deleted, 11);

  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM local_sessions WHERE token IN ('expired-local','viewer-expired-session')").first('n'), 0);
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM local_sessions WHERE token IN ('valid-local','viewer-valid-session')").first('n'), 2);
  assert.deepEqual((await s.db.prepare('SELECT token FROM surf_oidc_sessions ORDER BY token').all()).results,
    [{ token: 'valid-local' }]);
  assert.deepEqual((await s.db.prepare('SELECT state_hash FROM surf_oidc_states').all()).results,
    [{ state_hash: 'valid-state' }]);
  assert.deepEqual((await s.db.prepare('SELECT id FROM surf_scim_requests').all()).results,
    [{ id: 'recent-scim' }]);
  assert.deepEqual((await s.db.prepare('SELECT token_hash FROM integration_idp_sessions').all()).results,
    [{ token_hash: 'valid-session-hash' }]);
  assert.deepEqual((await s.db.prepare('SELECT id FROM integration_idp_assertions ORDER BY id').all()).results,
    [{ id: 'expired-assert-active-session' }, { id: 'valid-assert' }]);
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM surf_contract_locks WHERE external_id='temp-contract-ticket'").first('n'), 0);
  assert.deepEqual((await s.db.prepare('SELECT draft_id FROM surf_draft_payloads').all()).results,
    [{ draft_id: 'valid-draft' }]);
  assert.deepEqual((await s.db.prepare('SELECT id FROM surf_request_drafts ORDER BY id').all()).results,
    [{ id: 'expired-draft' }, { id: 'valid-draft' }]);
  assert.deepEqual((await s.db.prepare('SELECT client_id FROM surf_case_viewers').all()).results,
    [{ client_id: 'valid-viewer' }]);

  assert.equal((await s.call('me', admin)).status, 200);
  assert.equal((await s.call('me', requester)).status, 200);
});

test('temporary deletion stops at 500 rows per source and resumes on the next day', async (t) => {
  await loadRetention();
  const id = 'rt-limit';
  const s = await site(t, id);
  const session = await sessionFor(s, 'admin');
  const admin = session.cookie;
  const nowMs = Date.now();
  const pastSec = Math.floor(nowMs / 1000) - 3600;
  const statements = [];
  for (let index = 0; index < 505; index += 1) {
    statements.push(s.db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,?)')
      .bind('z' + String(index).padStart(4, '0'), 'requester', pastSec));
  }
  for (let offset = 0; offset < statements.length; offset += 100) {
    await s.db.batch(statements.slice(offset, offset + 100));
  }
  const scan = await s.call('retention/scan', admin, {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const body = await scan.json();
  assert.equal(body.counts.temporary.counted, 505);
  assert.equal(body.counts.temporary.deleted, 500);
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM local_sessions WHERE token LIKE 'z%'").first('n'), 5);

  const next = await directScan(s, companyFor(id), nowMs + DAY, session);
  assert.equal(next.status, 200);
  assert.equal(next.body.skipped, false);
  assert.ok(next.body.counts.temporary.deleted >= 5);
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM local_sessions WHERE token LIKE 'z%'").first('n'), 0);
});

test('business, audit and record table counts never decrease even when every row is long expired', async (t) => {
  await loadRetention();
  const id = 'rt-nodelete';
  const s = await site(t, id);
  const session = await sessionFor(s, 'admin');
  const old = '2000-01-01T00:00:00.000Z';
  const oldTicket = 'c0000000-0000-4000-8000-00000000a001';
  await s.db.batch([
    s.db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,
      group_id,assignee_id,tags,created_at,updated_at,resolved_at,kind)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      oldTicket, 'requester', 'old business row', 'keep', 'other', 1, 1, 'resolved', 'helpdesk',
      'agent', '', old, old, old, 'incident'),
    s.db.prepare(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,
      detail,correlation_id,occurred_at)
      VALUES ('old-op','admin',?, 'test.old','x','h','{}','old-op-corr',?)`).bind(randomUUID(), old),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES ('old-access','admin','test.old','OK',?)`).bind(old),
    s.db.prepare(`INSERT INTO assist_api_usage(request_id,purpose,provider,model,started_at,success)
      VALUES ('old-usage','reply','openai','m',?,1)`).bind(old),
    s.db.prepare(`INSERT INTO article_drafts(id,author_id,title,category,body,visibility,created_at,updated_at)
      VALUES ('old-draft','admin','old draft','c','body','company',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('old-asset-row','OLD-ROW','old asset','device','in_use','helpdesk',?,?)`).bind(old, old),
  ]);
  const nonTemp = (table) => !['temporary', 'system', 'current'].includes(mod.TABLE_RETENTION[table]?.kind);
  const before = await tableCounts(s.db, nonTemp);
  const now = Date.UTC(2200, 0, 1);
  const scan = await directScan(s, companyFor(id), now, session);
  assert.equal(scan.status, 200);
  assert.equal(scan.body.skipped, false);
  assert.ok(scan.body.counts.ticket.counted >= 2);
  assert.ok(scan.body.counts.audit.counted >= 2);
  assert.ok(scan.body.counts.record.counted >= 1);
  assert.ok(scan.body.counts.draft.counted >= 1);
  const after = await tableCounts(s.db, nonTemp);
  for (const [table, count] of Object.entries(before)) {
    if (table === 'operations') {
      assert.equal(after[table], count + 1, table);
    } else {
      assert.equal(after[table], count, table);
    }
  }
  assert.ok(await s.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(oldTicket).first());
  assert.ok(await s.db.prepare("SELECT 1 FROM operations WHERE event_id='old-op'").first());
  assert.ok(await s.db.prepare("SELECT 1 FROM access_events WHERE correlation_id='old-access'").first());
  assert.ok(await s.db.prepare("SELECT 1 FROM assist_api_usage WHERE request_id='old-usage'").first());
  assert.ok(await s.db.prepare("SELECT 1 FROM article_drafts WHERE id='old-draft'").first());
  assert.ok(await s.db.prepare("SELECT 1 FROM assets WHERE id='old-asset-row'").first());
});
