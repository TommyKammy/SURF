import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile as execFileCallback, spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { companyOptions } from '../local/company.mjs';
import { companyFromEnv } from '../local/company-env.mjs';
import { issueMonitorKey } from '../local/monitor-key.mjs';
import { issueSchedulerKey } from '../local/scheduler-key.mjs';
import { createInitialState, TASK_NAMES, THRESHOLDS } from '../local/monitor-rules.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withDataCopy, withPersistence } from '../local/backup-snapshot.mjs';
import { exportAccessLedger, planAccessApply, applyAccessApply } from '../local/restore-access.mjs';
import { seal, unseal } from '../local/company-vault.mjs';
import { site, temporary } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const monitorScript = join(root, 'local/monitor.mjs');
const receiverScript = join(root, 'local/monitor-receiver.mjs');
const monitorKeyScript = join(root, 'local/monitor-key.mjs');
const startScript = join(root, 'local/start.mjs');
const execFile = promisify(execFileCallback);
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const SECOND = 1000;
const digestOf = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');
const newJobKey = () => 'surf_job_v1_' + randomBytes(32).toString('hex');
const newMonitorKey = () => 'surf_mon_v1_' + randomBytes(32).toString('hex');
const iso = (ms) => new Date(ms).toISOString();

function cleanEnv(overrides = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    ...overrides,
  };
}

async function launchCompany(t, {
  id = 'alpha', config = {}, persist = false,
  jobKey = newJobKey(), monitorKey = newMonitorKey(),
  jobExpiresAt = Date.now() + 30 * DAY, monitorExpiresAt = Date.now() + 30 * DAY,
  jobKeys = null, monitorKeys = null,
} = {}) {
  const scheduler = {
    keys: jobKeys ?? [{ digest: digestOf(id, jobKey), expiresAt: jobExpiresAt }],
  };
  const monitor = {
    keys: monitorKeys ?? [{ digest: digestOf(id, monitorKey), expiresAt: monitorExpiresAt }],
  };
  const s = await site(t, id, {
    mode: 'demo', ...config, scheduler, monitor,
  }, persist);
  return {
    ...s, jobKey, monitorKey, scheduler, monitor,
    jobExpiresAt, monitorExpiresAt,
  };
}

async function statusCall(s, {
  key = s.monitorKey, company = s.id, headers = {}, query = '', method = 'GET',
  includeCompany = true, includeKey = true,
} = {}) {
  const merged = { ...headers };
  if (includeKey) merged.authorization = 'Bearer ' + key;
  if (includeCompany) merged['x-surf-runner-company'] = company;
  return fetch(s.origin + '/api/v1/monitoring/status' + query, {
    method,
    headers: merged,
  });
}

async function status(s, options = {}) {
  const response = await statusCall(s, options);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body;
}

async function scheduledRaw(s, task, body = {}, {
  key = s.jobKey, method = 'POST', headers = {}, operation = randomUUID(),
  omitOperation = false,
} = {}) {
  const merged = {
    authorization: 'Bearer ' + key,
    'x-surf-runner-company': s.id,
    ...headers,
  };
  if (method !== 'GET' && method !== 'HEAD') {
    merged['content-type'] ??= 'application/json';
    if (!omitOperation) merged['idempotency-key'] = operation;
  }
  return fetch(s.origin + '/api/v1/scheduled/' + task, {
    method,
    headers: merged,
    body: JSON.stringify(body),
  });
}

async function row(target, sql, ...args) {
  const db = target?.prepare ? target : target.db;
  return db.prepare(sql).bind(...args).first();
}
async function rows(target, sql, ...args) {
  const db = target?.prepare ? target : target.db;
  return (await db.prepare(sql).bind(...args).all()).results;
}
async function count(target, sql, ...args) {
  return Number((await row(target, sql, ...args))?.n ?? 0);
}

async function loadBundled(entry) {
  const result = await build({
    entryPoints: [join(root, entry)],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64');
  return import(url);
}

async function loadEntrypoints() {
  const result = await build({
    entryPoints: [join(root, 'src/entrypoints.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64');
  return import(url);
}

test('SURF_MONITOR settings, monitor key issuance and startup refusal', async (t) => {
  const good = { digest: 'a'.repeat(64), expiresAt: Date.now() + HOUR };
  const other = { digest: 'b'.repeat(64), expiresAt: Date.now() + HOUR };
  const normalized = companyOptions({
    id: 'alpha', mode: 'locked',
    scheduler: { keys: [good] }, monitor: { keys: [other] },
  });
  assert.deepEqual(normalized.scheduler, { keys: [good] });
  assert.deepEqual(normalized.monitor, { keys: [other] });
  const invalid = [
    { keys: [] },
    { keys: [other], extra: true },
    { keys: [other, good, { digest: 'c'.repeat(64), expiresAt: good.expiresAt }] },
    { keys: [other, other] },
    { keys: [{ ...other, digest: other.digest.toUpperCase() }] },
    { keys: [{ ...other, extra: 1 }] },
    { keys: [{ ...other, expiresAt: 0 }] },
    { keys: [{ ...other, expiresAt: 1.5 }] },
    { keys: [{ ...other, expiresAt: Number.MAX_SAFE_INTEGER + 1 }] },
    { keys: 'bad' },
  ];
  for (const monitor of invalid) {
    assert.throws(() => companyOptions({
      id: 'alpha', mode: 'locked', scheduler: { keys: [good] }, monitor,
    }), /Invalid SURF monitor settings/);
  }
  assert.throws(() => companyOptions({ id: 'alpha', mode: 'locked', monitor: { keys: [other] } }),
    /SURF_SCHEDULER/);
  assert.throws(() => companyOptions({
    id: 'alpha', mode: 'locked',
    scheduler: { keys: [good] }, monitor: { keys: [good] },
  }), /must differ/);
  assert.throws(() => companyFromEnv({ SURF_MONITOR: '{"keys":[]}' }),
    /SURF_COMPANY_ID is required for company settings/);
  assert.throws(() => companyFromEnv({
    SURF_COMPANY_ID: 'alpha', SURF_SCHEDULER: JSON.stringify({ keys: [good] }),
    SURF_MONITOR: '{bad',
  }), /Invalid SURF monitor settings/);

  const dir = await temporary(t);
  await mkdir(join(dir, 'keys'), { mode: 0o700 });
  const file = join(dir, 'keys', 'monitor.key');
  const expiry = new Date(Date.now() + 2 * DAY).toISOString();
  const result = await execFile(process.execPath, [monitorKeyScript, 'alpha', expiry, file], {
    env: cleanEnv(),
  });
  const issued = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(issued).sort(), ['digest', 'expiresAt']);
  assert.equal(issued.expiresAt, Date.parse(expiry));
  const key = await readFile(file, 'utf8');
  assert.match(key, /^surf_mon_v1_[a-f0-9]{64}$/);
  assert.equal(issued.digest, digestOf('alpha', key));
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(result.stdout.includes(key), false);
  assert.equal(result.stderr.includes(key), false);
  const before = await readFile(file, 'utf8');
  await assert.rejects(execFile(process.execPath, [monitorKeyScript, 'alpha', expiry, file], { env: cleanEnv() }));
  assert.equal(await readFile(file, 'utf8'), before);
  await assert.rejects(execFile(process.execPath, [
    monitorKeyScript, 'alpha', new Date(Date.now() - 1000).toISOString(), join(dir, 'past.key'),
  ], { env: cleanEnv() }));
  await assert.rejects(execFile(process.execPath, [
    monitorKeyScript, 'alpha', new Date(Date.now() + 367 * DAY).toISOString(), join(dir, 'long.key'),
  ], { env: cleanEnv() }));
  await assert.rejects(execFile(process.execPath, [
    monitorKeyScript, 'Alpha', expiry, join(dir, 'bad-company.key'),
  ], { env: cleanEnv() }));
  await assert.rejects(execFile(process.execPath, [
    monitorKeyScript, 'alpha', '2027-02-30T00:00:00Z', join(dir, 'bad-date.key'),
  ], { env: cleanEnv() }));
  const direct = await issueMonitorKey({
    company: 'alpha', expiresAt: Date.now() + HOUR, output: join(dir, 'direct.key'),
  });
  assert.equal((await stat(join(dir, 'direct.key'))).mode & 0o777, 0o600);
  assert.equal(direct.digest, digestOf('alpha', await readFile(join(dir, 'direct.key'), 'utf8')));

  const persist = join(dir, 'data');
  const spawnStart = (env) => spawnSync(process.execPath, [startScript], {
    cwd: root, env: cleanEnv(env), encoding: 'utf8', timeout: 15_000,
  });
  const badMonitor = spawnStart({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
    SURF_SCHEDULER: JSON.stringify({ keys: [good] }),
    SURF_MONITOR: JSON.stringify({ keys: [other], extra: true }),
  });
  assert.equal(badMonitor.status, 1);
  assert.match(badMonitor.stderr, /Invalid SURF monitor settings/);
  assert.equal(badMonitor.stdout, '');
  const noScheduler = spawnStart({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
    SURF_MONITOR: JSON.stringify({ keys: [other] }),
  });
  assert.equal(noScheduler.status, 1);
  assert.match(noScheduler.stderr, /SURF_SCHEDULER/);
  const sameDigest = spawnStart({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
    SURF_SCHEDULER: JSON.stringify({ keys: [good] }),
    SURF_MONITOR: JSON.stringify({ keys: [good] }),
  });
  assert.equal(sameDigest.status, 1);
  assert.match(sameDigest.stderr, /must differ/);
  const noCompany = spawnStart({
    SURF_ENVIRONMENT: 'development', SURF_MONITOR: JSON.stringify({ keys: [other] }),
  });
  assert.equal(noCompany.status, 1);
  assert.match(noCompany.stderr, /SURF_COMPANY_ID is required for company settings/);
  assert.equal(noCompany.stdout.includes(await readFile(file, 'utf8')), false);
});

test('health works without login, avoids writes, and fails closed on DB or company errors', async (t) => {
  const dev = await start();
  t.after(() => dev.mf.dispose());
  const beforeEvents = await count(dev.db, 'SELECT count(*) AS n FROM access_events');
  const beforeOps = await count(dev.db, 'SELECT count(*) AS n FROM operations');
  const healthy = await fetch(dev.url.origin + '/api/v1/health');
  assert.equal(healthy.status, 200);
  assert.equal(healthy.headers.get('cache-control'), 'no-store');
  assert.equal(await healthy.text(), '{"status":"ok"}');
  assert.equal(await count(dev.db, 'SELECT count(*) AS n FROM access_events'), beforeEvents);
  assert.equal(await count(dev.db, 'SELECT count(*) AS n FROM operations'), beforeOps);
  const unknownPost = await fetch(dev.url.origin + '/api/v1/health', { method: 'POST' });
  const unlistedPost = await fetch(dev.url.origin + '/api/v1/no-such-entry', { method: 'POST' });
  assert.equal(unknownPost.status, unlistedPost.status);
  const unknownBody = await unknownPost.json();
  const unlistedBody = await unlistedPost.json();
  assert.equal(unknownBody.code, unlistedBody.code);
  assert.equal(unknownBody.message, unlistedBody.message);
  assert.equal(unknownBody.schemaVersion, unlistedBody.schemaVersion);

  const company = await launchCompany(t);
  const companyEvents = await count(company.db, 'SELECT count(*) AS n FROM access_events');
  const companyOps = await count(company.db, 'SELECT count(*) AS n FROM operations');
  const ok = await fetch(company.origin + '/api/v1/health');
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '{"status":"ok"}');
  await company.db.prepare("UPDATE surf_company SET run = 'changed-run' WHERE singleton=1").run();
  const broken = await fetch(company.origin + '/api/v1/health');
  assert.equal(broken.status, 503);
  assert.equal(broken.headers.get('cache-control'), 'no-store');
  assert.equal(await broken.text(), '{"status":"error"}');
  assert.equal(await count(company.db, 'SELECT count(*) AS n FROM access_events'), companyEvents);
  assert.equal(await count(company.db, 'SELECT count(*) AS n FROM operations'), companyOps);

  const { healthRoute } = await loadBundled('src/monitoring.ts');
  const d1 = (first) => ({
    withSession() {
      return { prepare() { return { first, bind() { return this; } }; } };
    },
  });
  const env = (db, companyText) => ({ DB: db, ...(companyText ? { SURF_COMPANY: companyText } : {}) });
  const throwingSession = await healthRoute(env({ withSession() { throw new Error('db'); } }));
  assert.equal(throwingSession.status, 503);
  assert.equal(await throwingSession.text(), '{"status":"error"}');
  const rejecting = await healthRoute(env(d1(() => Promise.reject(new Error('db')))));
  assert.equal(rejecting.status, 503);
  assert.equal(await rejecting.text(), '{"status":"error"}');
  const malformedCompany = await healthRoute(env(d1(() => Promise.resolve({ ok: 1 })), '{bad'));
  assert.equal(malformedCompany.status, 503);
  assert.equal(await malformedCompany.text(), '{"status":"error"}');
  const mismatch = await healthRoute(env(
    d1(() => Promise.resolve({ company: 'alpha', run: 'other' })),
    JSON.stringify({ id: 'alpha', run: 'expected' }),
  ));
  assert.equal(mismatch.status, 503);

  // The timeout timer is always cleared, and a hung DB answers 503 after 5 seconds.
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let cleared = false;
  const pendingTimers = new Map();
  globalThis.setTimeout = (fn, ms) => {
    const handle = { fn, ms };
    pendingTimers.set(handle, fn);
    return handle;
  };
  globalThis.clearTimeout = (handle) => {
    cleared = true;
    pendingTimers.delete(handle);
  };
  try {
    const resolved = await healthRoute(env(d1(() => Promise.resolve({ ok: 1 }))));
    assert.equal(resolved.status, 200);
    assert.equal(cleared, true);
    assert.equal(pendingTimers.size, 0);
    const never = new Promise(() => {});
    const timedOutPromise = healthRoute(env(d1(() => never)));
    for (const fn of pendingTimers.values()) fn();
    const timedOut = await timedOutPromise;
    assert.equal(timedOut.status, 503);
    assert.equal(await timedOut.text(), '{"status":"error"}');
    assert.equal(pendingTimers.size, 0);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
});

test('monitor status counts every boundary, excludes suppressed deliveries, hides data, and writes nothing', async (t) => {
  const jobKey1 = newJobKey();
  const key1Expiry = Date.now() + HOUR;
  const key2Expiry = Date.now() + 2 * HOUR;
  const monitorExpiry = Date.now() + 3 * HOUR;
  const s = await launchCompany(t, {
    jobKey: jobKey1,
    jobExpiresAt: key1Expiry,
    monitorExpiresAt: monitorExpiry,
    jobKeys: [
      { digest: digestOf('alpha', jobKey1), expiresAt: key1Expiry },
      { digest: digestOf('alpha', 'surf_job_v1_' + 'f'.repeat(64)), expiresAt: key2Expiry },
    ],
  });
  const beforeEvents = await count(s.db, 'SELECT count(*) AS n FROM access_events');
  const beforeOps = await count(s.db, 'SELECT count(*) AS n FROM operations');
  const beforeLedger = await count(s.db, 'SELECT count(*) AS n FROM surf_ledger_exports');
  const initial = await status(s);
  assert.deepEqual(Object.keys(initial), [
    'schemaVersion', 'now', 'scheduled', 'monitorKeyExpiresAt',
    'errors', 'deliveries', 'workJobs', 'integrations', 'accessLedger', 'retention',
  ]);
  assert.equal(initial.schemaVersion, 1);
  assert.ok(Number.isFinite(Date.parse(initial.now)));
  assert.deepEqual(Object.keys(initial.scheduled.tasks), TASK_NAMES);
  for (const task of TASK_NAMES) assert.deepEqual(initial.scheduled.tasks[task], { lastSucceededAt: null });
  assert.equal(initial.scheduled.keyExpiresAt, key2Expiry);
  assert.equal(initial.monitorKeyExpiresAt, monitorExpiry);
  assert.deepEqual(initial.errors, { windowSeconds: 300, count: 0 });
  assert.deepEqual(initial.deliveries, { oldestDueAt: null, dueCount: 0, failedLastHour: 0 });
  assert.deepEqual(initial.workJobs, { oldestDueAt: null, dueCount: 0, attention: 0 });
  assert.deepEqual(initial.integrations, { oldestWaitingAt: null, waitingCount: 0, attention: 0 });
  assert.deepEqual(initial.accessLedger, { lastExportedAt: null });
  assert.equal(initial.retention.deletion, 'off');
  assert.equal(initial.retention.clockBlockedAt, null);
  assert.equal(initial.retention.lastDeletedAt, null);
  assert.equal(initial.retention.lastFailedAt, null);
  assert.equal(initial.retention.pendingFiles, 0);
  assert.equal(initial.retention.oldestPendingFileAt, null);
  assert.equal(initial.retention.restorePending, false);
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM access_events'), beforeEvents);
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM operations'), beforeOps);
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM surf_ledger_exports'), beforeLedger);

  const withQuery = await statusCall(s, { query: '?x=1' });
  assert.equal(withQuery.status, 400);
  const withQueryBody = await withQuery.json();
  assert.equal(withQueryBody.code, 'INVALID_INPUT');
  assert.equal(withQueryBody.message, '入力項目を確認してください。');
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM access_events'), beforeEvents + 1);
  const queryEvent = await s.db.prepare(
    'SELECT reason_code FROM access_events WHERE correlation_id = ?',
  ).bind(withQueryBody.correlationId).first();
  assert.equal(queryEvent?.reason_code, 'UNDEFINED_INPUT');
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM operations'), beforeOps);

  const marker = 'MARKER_FREE_TEXT_' + randomUUID();
  const now = Date.now();
  const ticket = 'c0000000-0000-4000-8000-000000000001';
  const deliveryEvent = randomUUID();
  await s.db.prepare(`INSERT INTO delivery_events
    (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
    VALUES (?,'ticket.created','ticket',?,'admin','{}',?,?)`)
    .bind(deliveryEvent, ticket, `delivery-event:${deliveryEvent}`, iso(now)).run();
  const addDelivery = async (id, statusName, opts = {}) => {
    await s.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
       target_label,dedupe_key,status,attempts,next_attempt_at,lease_owner,lease_until,last_error,
       delivered_at,created_at,updated_at)
      VALUES (?,?, 'email','requester',?,?,?,?, 'ticket',?,?,?,?,0,?,?,?,?,NULL,?,?)`)
      .bind(
        id, deliveryEvent, `${marker} name`, `${marker}@example.test`, `${marker} subject`,
        `${marker} body`, ticket, `${marker} label`, `dedupe:${id}`, statusName,
        opts.nextAttempt ?? iso(now), opts.leaseOwner ?? null, opts.leaseUntil ?? null,
        `${marker} error`, iso(now), opts.updatedAt ?? iso(now),
      ).run();
  };
  const pendingDueId = randomUUID();
  const retryDueId = randomUUID();
  const processingDueId = randomUUID();
  const pendingFutureId = randomUUID();
  const processingFutureId = randomUUID();
  const failedRecentId = randomUUID();
  const failedOldId = randomUUID();
  const suppressedId = randomUUID();
  await addDelivery(pendingDueId, 'pending', { nextAttempt: iso(now - MINUTE) });
  await addDelivery(retryDueId, 'retry', { nextAttempt: iso(now - 30 * SECOND) });
  await addDelivery(processingDueId, 'processing', {
    nextAttempt: iso(now - 2 * HOUR), leaseOwner: 'test', leaseUntil: iso(now - 10 * SECOND),
  });
  await addDelivery(pendingFutureId, 'pending', { nextAttempt: iso(now + 10 * MINUTE) });
  await addDelivery(processingFutureId, 'processing', {
    nextAttempt: iso(now - 2 * HOUR), leaseOwner: 'test', leaseUntil: iso(now + 10 * MINUTE),
  });
  await addDelivery(failedRecentId, 'failed', { updatedAt: iso(now - HOUR + MINUTE) });
  await addDelivery(failedOldId, 'failed', { updatedAt: iso(now - HOUR - MINUTE) });
  await addDelivery(suppressedId, 'failed', { updatedAt: iso(now - MINUTE) });
  await s.db.prepare(`INSERT INTO delivery_attempts
    (message_id,attempt,consumer_id,outcome,detail,occurred_at)
    VALUES (?,1,'test','failed',?,?)`)
    .bind(suppressedId, JSON.stringify({ error: marker, suppressed: true }), iso(now - MINUTE)).run();

  async function addWorkJob(state, { nextAttempt = iso(now), leaseUntil = null, approved = true } = {}) {
    const id = randomUUID();
    await s.db.prepare(`INSERT INTO delivery_work_jobs
      (id,ticket_id,kind,summary,payload,request_hash,state,created_by,approved_by,approval_reason,
       approved_at,attempts,max_attempts,next_attempt_at,lease_owner,lease_until,last_error,
       result_event_id,completed_at,version,created_at,updated_at)
      VALUES (?,?,'local_notice',?,?,?,?, 'admin','admin',?,?,0,3,?,?,?,?,?,NULL,1,?,?)`)
      .bind(
        id, ticket, `${marker} summary`, JSON.stringify({ marker }), `hash:${id}`, state,
        `${marker} reason`, approved ? iso(now) : null, nextAttempt,
        state === 'running' ? 'test' : null, leaseUntil, `${marker} last error`,
        randomUUID(), iso(now), iso(now),
      ).run();
    return id;
  }
  await addWorkJob('approved', { nextAttempt: iso(now - 50 * SECOND) });
  await addWorkJob('approved', { nextAttempt: iso(now + 10 * MINUTE) });
  await addWorkJob('running', {
    nextAttempt: iso(now - 2 * HOUR), leaseUntil: iso(now - 5 * SECOND),
  });
  await addWorkJob('running', {
    nextAttempt: iso(now - 2 * HOUR), leaseUntil: iso(now + 10 * MINUTE),
  });
  await addWorkJob('failed');
  await addWorkJob('retry');

  async function addIntegrationJob(state, { nextAttempt = iso(now), updatedAt = iso(now) } = {}) {
    const id = randomUUID();
    await s.db.prepare(`INSERT INTO integration_jobs
      (id,source,kind,operation_key,request_hash,payload,external_id,state,attempts,max_attempts,
       next_attempt_at,last_error,result,created_by,created_at,updated_at)
      VALUES (?,'okta','user.provision',?,?,?,?,?,0,3,?,?,?,'admin',?,?)`)
      .bind(
        id, `op:${id}`, `req:${id}`, JSON.stringify({ marker }), `${marker}-ext`, state,
        nextAttempt, `${marker} error`, JSON.stringify({ marker }), iso(now), updatedAt,
      ).run();
    return id;
  }
  await addIntegrationJob('queued', { nextAttempt: iso(now - 40 * SECOND) });
  await addIntegrationJob('retry', { nextAttempt: iso(now - 20 * SECOND) });
  await addIntegrationJob('queued', { nextAttempt: iso(now + 10 * MINUTE) });
  await addIntegrationJob('failed');
  await addIntegrationJob('manual_required');
  await addIntegrationJob('running', { updatedAt: iso(now - 31 * MINUTE) });
  await addIntegrationJob('running', { updatedAt: iso(now - 1 * MINUTE) });

  async function addContractJob(statusName, ticketId, requestId) {
    await s.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,ticket_id,created_at,updated_at)
      VALUES (?, 'onboarding', 1, 'requester', 'manager', 'service-owner', 'approved', ?, ?, ?)`)
      .bind(requestId, ticketId, iso(now), iso(now)).run();
    await s.db.prepare(`INSERT INTO surf_contract_jobs
      (ticket_id,request_id,external_id,kind,status,result,version,updated_at)
      VALUES (?,?,?, 'issue', ?, ?, 1, ?)`)
      .bind(ticketId, requestId, `${marker}-contract`, statusName, `${marker}-${statusName}`, iso(now)).run();
  }
  await addContractJob('manual', 'c0000000-0000-4000-8000-000000000001', randomUUID());
  await addContractJob('check', 'c0000000-0000-4000-8000-000000000002', randomUUID());
  await addContractJob('verified', 'c0000000-0000-4000-8000-000000000004', randomUUID());

  async function addDeviceJob(statusName) {
    const parent = randomUUID();
    const deploy = randomUUID();
    const check = randomUUID();
    const requestId = randomUUID();
    for (const [id, parentId] of [[parent, null], [deploy, parent], [check, parent]]) {
      await s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,parent_ticket_id,kind)
        VALUES (?, 'requester', ?, 'device fixture', 'account', 1, 1, 'open', 'helpdesk', NULL, '',
          ?, ?, ?, 'request')`)
        .bind(id, `${marker} ${statusName}`, iso(now), iso(now), parentId).run();
    }
    await s.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,ticket_id,created_at,updated_at)
      VALUES (?, 'onboarding', 1, 'requester', 'manager', 'service-owner', 'approved', ?, ?, ?)`)
      .bind(requestId, parent, iso(now), iso(now)).run();
    await s.db.prepare(`INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,
       title,due_on,check_kind,subject_user_id,created_at)
      VALUES (?,?,?,'onboarding',1,'deploy',0,?,'2026-12-27','none',NULL,?)`)
      .bind(deploy, parent, requestId, `${marker} deploy`, iso(now)).run();
    await s.db.prepare(`INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,
       title,due_on,check_kind,subject_user_id,created_at)
      VALUES (?,?,?,'onboarding',1,'check',1,?,'2026-12-27','none',NULL,?)`)
      .bind(check, parent, requestId, `${marker} check`, iso(now)).run();
    await s.db.prepare(`INSERT INTO surf_device_jobs
      (parent,request_id,deploy_task,check_task,asset_tag,app,binding,status,version,last_event)
      VALUES (?,?,?,?,?,?,NULL,?,1,NULL)`)
      .bind(parent, requestId, deploy, check, `${marker}-asset`, `${marker}-app`, statusName).run();
  }
  await addDeviceJob('failed');
  await addDeviceJob('unknown');
  await addDeviceJob('waiting');

  await s.db.batch([
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?, 'test', 'INTERNAL_ERROR', ?)`)
      .bind(randomUUID(), null, iso(now - 240 * SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?, 'scim', 'SCIM_INTERNAL_ERROR', ?)`)
      .bind(randomUUID(), null, iso(now - SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?, 'test', 'INTERNAL_ERROR', ?)`)
      .bind(randomUUID(), null, iso(now - 301 * SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,?, 'test', 'COMPANY_NOT_READY', ?)`)
      .bind(randomUUID(), null, iso(now - SECOND)),
  ]);

  const full = await status(s);
  const serialized = JSON.stringify(full);
  assert.equal(serialized.includes(marker), false, 'status leaked free text');
  assert.equal(full.errors.count, 2);
  assert.equal(full.deliveries.dueCount, 3);
  assert.equal(full.deliveries.oldestDueAt, iso(now - 2 * HOUR));
  assert.equal(full.deliveries.failedLastHour, 1);
  assert.equal(full.workJobs.dueCount, 2);
  assert.equal(full.workJobs.oldestDueAt, iso(now - 2 * HOUR));
  assert.equal(full.workJobs.attention, 2);
  assert.equal(full.integrations.waitingCount, 2);
  assert.equal(full.integrations.oldestWaitingAt, iso(now - 40 * SECOND));
  assert.equal(full.integrations.attention, 7);
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM access_events'), beforeEvents + 5);
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM operations'), beforeOps);
  assert.equal(await count(s.db, 'SELECT count(*) AS n FROM surf_ledger_exports'), beforeLedger);

  // The partial index and existing queue indexes are used instead of full scans.
  const explain = async (sql, ...args) => rows(s,
    'EXPLAIN QUERY PLAN ' + sql, ...args);
  const errorPlan = await explain(`SELECT count(*) AS n FROM access_events
    WHERE reason_code IN ('INTERNAL_ERROR','SCIM_INTERNAL_ERROR') AND occurred_at >= ?`,
  iso(now - 300 * SECOND));
  assert.ok(errorPlan.some((plan) => String(plan.detail).includes('surf_access_internal_errors')),
    JSON.stringify(errorPlan));
  assert.equal(errorPlan.some((plan) => /^SCAN access_events/.test(String(plan.detail))), false,
    JSON.stringify(errorPlan));
  for (const [sql, args, indexName] of [
    [`SELECT count(*) FROM delivery_messages
      WHERE status IN ('pending','retry') AND next_attempt_at <= ?`, [iso(now)], 'delivery_message_queue'],
    [`SELECT count(*) FROM delivery_work_jobs
      WHERE state = 'approved' AND next_attempt_at <= ?`, [iso(now)], 'delivery_work_job_queue'],
    [`SELECT count(*) FROM integration_jobs
      WHERE state IN ('queued','retry') AND next_attempt_at <= ?`, [iso(now)], 'integration_job_queue'],
  ]) {
    const plan = await explain(sql, ...args);
    assert.ok(plan.some((item) => String(item.detail).includes(indexName)), `${indexName}: ${JSON.stringify(plan)}`);
  }
});

test('monitor status authentication, key misuse, rotation, and failure limits', async (t) => {
  const expiredKey = newMonitorKey();
  const validKey = newMonitorKey();
  const s = await launchCompany(t, {
    jobKey: newJobKey(),
    monitorKeys: [
      { digest: digestOf('alpha', expiredKey), expiresAt: Date.now() - 1000 },
      { digest: digestOf('alpha', validKey), expiresAt: Date.now() + HOUR },
    ],
  });
  // Set the helper's default key to the valid one for calls.
  const active = { ...s, monitorKey: validKey };
  const healthy = await status(active);
  assert.equal(healthy.schemaVersion, 1);
  assert.equal((await statusCall(active, { key: expiredKey })).status, 401);

  const { ENTRYPOINTS } = await loadEntrypoints();
  const values = {
    uuid: 'a0000000-0000-4000-8000-000000000001', directory: 'agent', item: 'onboarding',
    source: 'okta', chatSource: 'slack', category: 'network', clause: '1', slaPolicy: '1',
    uuid36: 'a0000000-0000-4000-8000-000000000001', number: '1',
    anyId: 'a0000000-0000-4000-8000-000000000001', company: 'alpha',
    safeId: 'support:a0000000-0000-4000-8000-000000000001',
    eventId: 'ticket-created:a0000000-0000-4000-8000-000000000001',
    scim: 'user-1', scimRest: 'User', rest: 'x', staticFile: 'app.js',
  };
  const concrete = (path) => path.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name) => {
    if (!(name in values)) throw new Error(`missing sample for ${whole}`);
    return values[name];
  });
  for (const entry of ENTRYPOINTS) {
    if (entry.method === 'GET' && entry.path === '/api/v1/monitoring/status') continue;
    const response = await fetch(s.origin + concrete(entry.path), {
      method: entry.method,
      headers: { authorization: 'Bearer ' + validKey },
    });
    assert.equal(response.status, 403, `${entry.method} ${entry.path}`);
  }
  // The key cannot cross to scheduled or health, and the scheduled key cannot cross here.
  const statusWithJobKey = await fetch(s.origin + '/api/v1/monitoring/status', {
    headers: { authorization: 'Bearer ' + s.jobKey, 'x-surf-runner-company': 'alpha' },
  });
  assert.equal(statusWithJobKey.status, 403);
  const statusWithHealthKey = await fetch(s.origin + '/api/v1/health', {
    headers: { authorization: 'Bearer ' + validKey },
  });
  assert.equal(statusWithHealthKey.status, 403);
  const scheduledWithMonitor = await scheduledRaw(s, 'sla-alerts', {}, { key: validKey });
  assert.equal(scheduledWithMonitor.status, 403);
  const trailing = await fetch(s.origin + '/api/v1/monitoring/status/', {
    headers: { authorization: 'Bearer ' + validKey, 'x-surf-runner-company': 'alpha' },
  });
  assert.equal(trailing.status, 403);

  // Cookie sessions are not accepted on the machine entrypoint.
  const admin = await s.login('admin');
  const withCookie = await statusCall(active, { headers: { cookie: admin } });
  assert.equal(withCookie.status, 401);
  assert.equal((await withCookie.json()).code, 'MONITOR_AUTH_INVALID');
  const missingRunner = await statusCall(active, { includeCompany: false });
  assert.equal(missingRunner.status, 401);
  const wrongRunner = await statusCall(active, { company: 'beta' });
  assert.equal(wrongRunner.status, 401);

  // Eleven invalid attempts use the same 60-second bounded window as scheduler.
  const fresh = await launchCompany(t);
  let last = null;
  for (let i = 0; i < 11; i += 1) {
    last = await statusCall(fresh, { key: newMonitorKey() });
    if (i < 10) {
      assert.equal(last.status, 401, `attempt ${i}`);
      assert.equal((await last.json()).code, 'MONITOR_AUTH_INVALID');
    } else {
      assert.equal(last.status, 429);
      assert.equal(last.headers.get('retry-after'), '60');
      assert.equal((await last.json()).code, 'MONITOR_AUTH_LIMIT');
    }
  }
  const authRows = await rows(fresh.db,
    "SELECT reason_code FROM access_events WHERE action = 'monitor.auth'");
  assert.equal(authRows.filter((entry) => entry.reason_code === 'MONITOR_AUTH_INVALID').length, 10);
  assert.equal(authRows.filter((entry) => entry.reason_code === 'MONITOR_AUTH_LIMIT').length, 1);
});

test('scheduled successful runs update all seven markers, never regress, and failures do not update', async (t) => {
  const key1 = newJobKey();
  const key2 = newJobKey();
  const expiry1 = Date.now() + HOUR;
  const expiry2 = Date.now() + 2 * HOUR;
  const s = await launchCompany(t, {
    jobKey: key1,
    jobExpiresAt: expiry1,
    jobKeys: [
      { digest: digestOf('alpha', key1), expiresAt: expiry1 },
      { digest: digestOf('alpha', key2), expiresAt: expiry2 },
    ],
  });
  const initial = await status(s);
  assert.equal(initial.scheduled.keyExpiresAt, expiry2);
  for (const task of TASK_NAMES) {
    const response = await scheduledRaw(s, task, task === 'deliveries' ? { limit: 1 } : {});
    assert.equal(response.status, 200, `${task}: ${await response.clone().text()}`);
    const run = await row(s, 'SELECT task, succeeded_at, key_expires_at FROM surf_scheduled_runs WHERE task = ?', task);
    assert.ok(run, `row for ${task}`);
    assert.equal(run.task, task);
    assert.ok(Number.isFinite(Date.parse(run.succeeded_at)), run.succeeded_at);
    assert.equal(run.key_expires_at, expiry1);
  }
  const after = await status(s);
  for (const task of TASK_NAMES) {
    const run = await row(s, 'SELECT succeeded_at FROM surf_scheduled_runs WHERE task = ?', task);
    assert.equal(after.scheduled.tasks[task].lastSucceededAt, iso(Date.parse(run.succeeded_at)));
  }
  assert.equal(after.scheduled.keyExpiresAt, expiry1);

  // A different scheduler key updates the recorded key expiry.
  const response2 = await scheduledRaw(s, 'deliveries', { limit: 1 }, { key: key2 });
  assert.equal(response2.status, 200);
  assert.equal((await status(s)).scheduled.keyExpiresAt, expiry2);

  // An older/later finish never moves the timestamp backwards.
  const future = '2099-01-01T00:00:00.000Z';
  await s.db.prepare(`UPDATE surf_scheduled_runs SET succeeded_at = ?, key_expires_at = ? WHERE task = 'sla-alerts'`)
    .bind(future, 12345).run();
  const oldKey = await scheduledRaw(s, 'sla-alerts', {}, { key: key1 });
  assert.equal(oldKey.status, 200);
  const kept = await row(s, "SELECT succeeded_at, key_expires_at FROM surf_scheduled_runs WHERE task = 'sla-alerts'");
  assert.equal(kept.succeeded_at, future);
  assert.equal(kept.key_expires_at, 12345);

  // A rejected request does not touch the last success.
  const beforeReject = await row(s, "SELECT succeeded_at FROM surf_scheduled_runs WHERE task = 'automation'");
  const rejected = await scheduledRaw(s, 'automation', { extra: 1 });
  assert.equal(rejected.status, 400);
  assert.deepEqual(await row(s, "SELECT succeeded_at FROM surf_scheduled_runs WHERE task = 'automation'"), beforeReject);
  const missingOp = await scheduledRaw(s, 'automation', {}, { omitOperation: true });
  assert.equal(missingOp.status, 400);
  assert.deepEqual(await row(s, "SELECT succeeded_at FROM surf_scheduled_runs WHERE task = 'automation'"), beforeReject);

  // A handler failure does not update either.
  const failure = await launchCompany(t);
  await failure.db.prepare('DROP TABLE ticket_sla_alerts').run();
  const failed = await scheduledRaw(failure, 'sla-alerts', {});
  assert.equal(failed.status, 500);
  assert.equal(await count(failure.db,
    "SELECT count(*) AS n FROM surf_scheduled_runs WHERE task = 'sla-alerts'"), 0);

  // If marker writing fails, the completed response is unchanged.
  const broken = await launchCompany(t);
  await broken.db.prepare('DROP TABLE surf_scheduled_runs').run();
  const completed = await scheduledRaw(broken, 'deliveries', { limit: 1 });
  assert.equal(completed.status, 200);
});

test('SCIM internal errors record a UUID-only access event and are counted by status', async (t) => {
  const scimKey = 'scim-secret-token-' + randomUUID();
  const s = await launchCompany(t, {
    config: {
      scim: {
        provider: 'scim',
        keys: [{ digest: digestOf('alpha', scimKey), expiresAt: Date.now() + HOUR }],
        perMinute: 120, linkOidc: false,
      },
    },
  });
  const marker = 'SCIM_SECRET_' + randomUUID();
  // Force the user creation path to fail inside the database after reading the body,
  // without removing tables that the audit trigger references.
  await s.db.prepare(`CREATE TRIGGER test_scim_internal_failure
    BEFORE INSERT ON surf_scim_users BEGIN SELECT RAISE(ABORT, 'TEST_SCIM_FAIL'); END`).run();
  const response = await fetch(s.origin + '/api/v1/scim/v2/Users', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + scimKey,
      'content-type': 'application/scim+json',
    },
    body: JSON.stringify({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: marker,
      displayName: marker,
      emails: [{ value: `${marker}@example.test`, type: 'work', primary: true }],
      active: true,
    }),
  });
  assert.equal(response.status, 500);
  const body = await response.json();
  assert.deepEqual(body.schemas, ['urn:ietf:params:scim:api:messages:2.0:Error']);
  assert.equal(body.status, '500');
  assert.equal(body.detail, 'Internal SCIM error');
  assert.equal(JSON.stringify(body).includes(marker), false);
  const event = await row(s, `SELECT actor_id, action, operation, reason_code, target_id, request_targets
    FROM access_events WHERE reason_code = 'SCIM_INTERNAL_ERROR' ORDER BY rowid DESC LIMIT 1`);
  assert.ok(event);
  assert.equal(event.actor_id, null);
  assert.equal(event.action, 'scim');
  assert.equal(event.operation, 'submit.v2.Users');
  assert.equal(event.reason_code, 'SCIM_INTERNAL_ERROR');
  assert.equal(JSON.stringify(event).includes(marker), false);

  const result = await status(s);
  assert.ok(result.errors.count >= 1);

  // Even if recording fails, the SCIM response stays the same.
  await s.db.prepare('DROP TABLE access_events').run();
  const again = await fetch(s.origin + '/api/v1/scim/v2/Users', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + scimKey,
      'content-type': 'application/scim+json',
    },
    body: JSON.stringify({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: marker,
      active: true,
    }),
  });
  assert.equal(again.status, 500);
  assert.equal((await again.json()).detail, 'Internal SCIM error');
});

test('backup, restore, access ledger and audit vault work with scheduled run rows present', async (t) => {
  const dir = await temporary(t);
  const source = join(dir, 'source');
  const backup = join(dir, 'backup');
  const restored = join(dir, 'restored');
  const ledgerFile = join(dir, 'ledger.json');
  const vaultKey = randomBytes(32).toString('hex');
  const s = await launchCompany(t, { persist: source });
  const response = await scheduledRaw(s, 'deliveries', { limit: 1 });
  assert.equal(response.status, 200);
  const originalRun = await row(s, "SELECT * FROM surf_scheduled_runs WHERE task = 'deliveries'");
  assert.ok(originalRun);
  await s.close();

  await createBackup({ source, destination: backup, label: 'monitoring fixture' });
  const restoredResult = await restoreBackup({ backup, target: restored });
  assert.equal(restoredResult.report.status, 'verified');
  const data = join(restored, 'data');
  await withDataCopy(data, {}, async ({ db }) => {
    const run = await db.prepare("SELECT * FROM surf_scheduled_runs WHERE task = 'deliveries'").first();
    assert.deepEqual(run, originalRun);
  });
  const exported = await exportAccessLedger({ source, out: ledgerFile, company: 'alpha' });
  assert.equal(exported.ok, true);
  const plan = await planAccessApply({ data, ledger: ledgerFile, actor: 'admin', company: 'alpha' });
  assert.match(plan.plan_sha256, /^[a-f0-9]{64}$/);
  const applied = await applyAccessApply({
    data, ledger: ledgerFile, actor: 'admin', company: 'alpha', confirm: plan.plan_sha256,
  });
  assert.equal(applied.ok, true);
  await withDataCopy(data, {}, async ({ db }) => {
    const run = await db.prepare("SELECT * FROM surf_scheduled_runs WHERE task = 'deliveries'").first();
    assert.deepEqual(run, originalRun);
  });

  const auditFile = join(dir, 'audit.enc');
  const sealed = await seal({
    company: 'alpha', key: vaultKey, source, kind: 'audit', output: auditFile,
  });
  assert.equal(sealed.company, 'alpha');
  const archive = await unseal({ company: 'alpha', key: vaultKey, kind: 'audit', input: auditFile });
  assert.ok(archive.accessLedger);
  assert.equal(JSON.stringify(archive).includes(vaultKey), false);
});

// ---- Child-process monitor tests -----------------------------------------

function spawnTracked(t, command, args, options = {}) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { output.stdout += chunk; });
  child.stderr.on('data', (chunk) => { output.stderr += chunk; });
  let exited = null;
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exited = { code, signal };
      resolve(exited);
    });
  });
  const kill = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await withTimeout(exitPromise, 1000);
    }
  };
  t.after(kill);
  return { child, output, exitPromise, get exited() { return exited; }, kill };
}

function withTimeout(promise, ms, value = null) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(value), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitFor(check, timeout, failure) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(typeof failure === 'function' ? await failure() : failure);
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

async function secureWrite(path, content) {
  await writeFile(path, content, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function makeKeyFiles(dir, company = 'alpha', expiry = Date.now() + 30 * DAY) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const jobPath = join(dir, 'scheduler.key');
  const monitorPath = join(dir, 'monitor.key');
  const job = await issueSchedulerKey({ company, expiresAt: expiry, output: jobPath });
  const monitor = await issueMonitorKey({ company, expiresAt: expiry, output: monitorPath });
  return {
    jobPath, monitorPath, job, monitor,
    jobKey: await readFile(jobPath, 'utf8'),
    monitorKey: await readFile(monitorPath, 'utf8'),
  };
}

async function startReceiver(t, dir, name = 'received.jsonl') {
  const outPath = join(dir, name);
  const child = spawnTracked(t, process.execPath, [receiverScript, '--port', '0', '--out', outPath], {
    cwd: root, env: cleanEnv(),
  });
  const origin = await waitFor(() => {
    const match = /monitor receiver (http:\/\/127\.0\.0\.1:\d+)/.exec(child.output.stdout);
    return match?.[1] ?? null;
  }, 8000, () => `receiver did not start: ${child.output.stdout} ${child.output.stderr}`);
  const url = origin + '/hook';
  const lines = async () => {
    const text = await readFile(outPath, 'utf8').catch(() => '');
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const stop = async () => {
    if (child.exited) return child.exited;
    child.child.kill('SIGTERM');
    const result = await withTimeout(child.exitPromise, 5000);
    if (!result) await child.kill();
    return result;
  };
  return { ...child, origin, url, outPath, lines, stop };
}

function monitorEnv({
  url, company = 'alpha', keyFile = null, destinationFile, stateFile,
  format = undefined, interval = undefined, environment = 'development', extra = {},
}) {
  return cleanEnv({
    ...(environment === null ? {} : { SURF_ENVIRONMENT: environment }),
    SURF_MONITOR_URL: url,
    ...(company ? { SURF_COMPANY_ID: company } : {}),
    ...(keyFile ? { SURF_MONITOR_KEY_FILE: keyFile } : {}),
    SURF_MONITOR_DESTINATION_FILE: destinationFile,
    SURF_MONITOR_STATE: stateFile,
    ...(format ? { SURF_MONITOR_FORMAT: format } : {}),
    ...(interval ? { SURF_MONITOR_INTERVAL_MS: String(interval) } : {}),
    ...extra,
  });
}

async function runMonitorOnce(t, env, args = ['--once'], timeout = 15_000) {
  const child = spawnTracked(t, process.execPath, [monitorScript, ...args], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = await withTimeout(child.exitPromise, timeout);
  if (!exited) {
    await child.kill();
    throw new Error(`monitor did not finish: ${child.output.stdout} ${child.output.stderr}`);
  }
  return { ...exited, stdout: child.output.stdout, stderr: child.output.stderr };
}

function parseLogLines(stdout) {
  return stdout.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line));
}

function statusFixture(nowMs, patch = {}) {
  const base = {
    schemaVersion: 1,
    now: iso(nowMs),
    scheduled: {
      tasks: Object.fromEntries(TASK_NAMES.map((task) => [task, { lastSucceededAt: iso(nowMs) }])),
      keyExpiresAt: nowMs + 30 * DAY,
      ...(patch.scheduled ?? {}),
    },
    monitorKeyExpiresAt: patch.monitorKeyExpiresAt ?? nowMs + 30 * DAY,
    errors: { windowSeconds: 300, count: 0, ...(patch.errors ?? {}) },
    deliveries: { oldestDueAt: null, dueCount: 0, failedLastHour: 0, ...(patch.deliveries ?? {}) },
    workJobs: { oldestDueAt: null, dueCount: 0, attention: 0, ...(patch.workJobs ?? {}) },
    integrations: { oldestWaitingAt: null, waitingCount: 0, attention: 0, ...(patch.integrations ?? {}) },
    accessLedger: { lastExportedAt: iso(nowMs), ...(patch.accessLedger ?? {}) },
    retention: {
      deletion: 'off', clockBlockedAt: null, lastDeletedAt: null, lastFailedAt: null,
      pendingFiles: 0, oldestPendingFileAt: null, restorePending: false,
      ...(patch.retention ?? {}),
    },
  };
  return base;
}

async function startFakeSurf(t, initial = {}) {
  const state = {
    health: initial.health ?? { status: 200, body: { status: 'ok' } },
    statusResponse: initial.statusResponse ?? { status: 200, body: statusFixture(Date.now()) },
    healthRedirect: null,
    statusRedirect: null,
    requests: [],
    holdStatus: false,
  };
  const server = createServer((request, response) => {
    state.requests.push({ url: request.url, headers: request.headers });
    if (request.url === '/api/v1/health') {
      if (state.healthRedirect) {
        response.writeHead(302, { location: state.healthRedirect, connection: 'close' });
        response.end();
        return;
      }
      response.writeHead(state.health.status, { 'content-type': 'application/json', connection: 'close' });
      response.end(typeof state.health.body === 'string' ? state.health.body : JSON.stringify(state.health.body));
      return;
    }
    if (request.url === '/api/v1/monitoring/status') {
      if (state.statusRedirect) {
        response.writeHead(302, { location: state.statusRedirect, connection: 'close' });
        response.end();
        return;
      }
      if (state.holdStatus) return;
      response.writeHead(state.statusResponse.status, { 'content-type': 'application/json', connection: 'close' });
      response.end(typeof state.statusResponse.body === 'string'
        ? state.statusResponse.body : JSON.stringify(state.statusResponse.body));
      return;
    }
    response.writeHead(404, { connection: 'close' });
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  return { origin, state };
}

async function setupMonitorFiles(dir, receiver, {
  company = 'alpha', surfUrl, key = true, expiry, destination = null, state = null,
} = {}) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const files = key ? await makeKeyFiles(dir, company, expiry) : null;
  const destinationFile = join(dir, 'destination');
  await secureWrite(destinationFile, (destination ?? receiver.url) + '\n');
  const stateFile = join(dir, 'state.json');
  const env = monitorEnv({
    url: surfUrl,
    company,
    keyFile: files?.monitorPath,
    destinationFile,
    stateFile,
  });
  return { files, destinationFile, stateFile, env };
}

async function setupAppMonitorFiles(dir, s, receiver) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const monitorPath = join(dir, 'monitor.key');
  await secureWrite(monitorPath, s.monitorKey);
  // This app runs without local/start.mjs, which exports the access ledger.
  await s.db.prepare('INSERT INTO surf_ledger_exports(singleton,exported_at) VALUES (1,?)')
    .bind(iso(Date.now())).run();
  const destinationFile = join(dir, 'destination');
  await secureWrite(destinationFile, receiver.url + '\n');
  const stateFile = join(dir, 'state.json');
  const env = monitorEnv({
    url: s.origin,
    company: s.id,
    keyFile: monitorPath,
    destinationFile,
    stateFile,
  });
  return {
    files: { monitorPath, monitorKey: s.monitorKey },
    destinationFile, stateFile, env,
  };
}

test('monitor child sends slack/teams test messages to the local receiver and health-only mode', async (t) => {
  const dir = await temporary(t);
  const receiver = await startReceiver(t, dir, 'received.jsonl');
  const stateFile = join(dir, 'state.json');
  const destinationFile = join(dir, 'destination');
  await secureWrite(destinationFile, receiver.url + '\n');
  const env = monitorEnv({
    url: 'http://127.0.0.1:1',
    company: null,
    keyFile: null,
    destinationFile,
    stateFile,
    format: 'slack',
  });
  const testResult = await runMonitorOnce(t, env, ['--test']);
  assert.equal(testResult.code, 0, testResult.stderr);
  await waitFor(async () => (await receiver.lines()).length === 1, 3000, 'test notification');
  const first = (await receiver.lines())[0];
  assert.equal(typeof first.at, 'string');
  assert.equal(typeof first.body.text, 'string');
  assert.match(first.body.text, /試験通知/);
  const testLog = parseLogLines(testResult.stdout);
  assert.deepEqual(testLog[0].types, ['test']);
  assert.equal(testLog[0].sent, true);
  assert.equal(testResult.stdout.includes('http://127.0.0.1:'), false);

  const teamsReceiver = await startReceiver(t, dir, 'received-teams.jsonl');
  const teamsDest = join(dir, 'destination-teams');
  await secureWrite(teamsDest, teamsReceiver.url + '\n');
  const teams = await runMonitorOnce(t, monitorEnv({
    url: 'http://127.0.0.1:1', company: null, keyFile: null,
    destinationFile: teamsDest, stateFile: join(dir, 'state-teams.json'), format: 'teams',
  }), ['--test']);
  assert.equal(teams.code, 0, teams.stderr);
  await waitFor(async () => (await teamsReceiver.lines()).length === 1, 3000, 'teams test notification');
  const teamsBody = (await teamsReceiver.lines())[0].body;
  assert.equal(teamsBody.type, 'message');
  assert.equal(teamsBody.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(teamsBody.attachments[0].content.version, '1.4');
  assert.equal(teamsBody.attachments[0].content.body[0].type, 'TextBlock');
  assert.equal(teamsBody.attachments[0].content.body[0].wrap, true);
  assert.match(teamsBody.attachments[0].content.body[0].text, /試験通知/);

  // Health-only mode announces itself and writes a normal log line.
  const fake = await startFakeSurf(t);
  const healthOnly = await setupMonitorFiles(dir + '-health', receiver, {
    surfUrl: fake.origin, key: false,
  });
  const healthDest = join(dir + '-health', 'destination2');
  await secureWrite(healthDest, receiver.url + '\n');
  const healthEnv = monitorEnv({
    url: fake.origin, company: null, keyFile: null,
    destinationFile: healthDest, stateFile: healthOnly.stateFile,
  });
  const healthRun = await runMonitorOnce(t, healthEnv);
  assert.equal(healthRun.code, 0, healthRun.stderr);
  assert.match(healthRun.stdout, /health だけ/);
  const healthLog = parseLogLines(healthRun.stdout);
  assert.deepEqual(healthLog[0].types, []);
  assert.equal(healthLog[0].sent, null);

  const help = await runMonitorOnce(t, cleanEnv(), ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /SURF_MONITOR_URL/);
  const badArg = await runMonitorOnce(t, cleanEnv(), ['--unknown']);
  assert.equal(badArg.code, 1);
});

test('monitor child detects real data backlogs and writes nothing secret', async (t) => {
  const dir = await temporary(t);
  const s = await launchCompany(t);
  const marker = 'MONITOR_MARKER_' + randomUUID();
  const now = Date.now();
  const ticket = 'c0000000-0000-4000-8000-000000000001';
  const eventId = randomUUID();
  await s.db.batch([
    s.db.prepare(`INSERT INTO delivery_events
      (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?,'admin','{}',?,?)`)
      .bind(eventId, ticket, `monitor-event:${eventId}`, iso(now)),
    s.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
       target_label,dedupe_key,status,attempts,next_attempt_at,lease_owner,lease_until,last_error,
       delivered_at,created_at,updated_at)
      VALUES (?,?,'email','requester',?,?,?,?, 'ticket',?,?,?, 'pending',0,?,NULL,NULL,?,NULL,?,?)`)
      .bind(randomUUID(), eventId, marker, marker + '@example.test', marker, marker, ticket, marker,
        'dedupe-monitor-1', iso(now - 20 * MINUTE), marker, iso(now), iso(now)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,NULL,'test','INTERNAL_ERROR',?)`).bind(randomUUID(), iso(now - SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,NULL,'test','INTERNAL_ERROR',?)`).bind(randomUUID(), iso(now - 2 * SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,NULL,'test','INTERNAL_ERROR',?)`).bind(randomUUID(), iso(now - 3 * SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,NULL,'test','INTERNAL_ERROR',?)`).bind(randomUUID(), iso(now - 4 * SECOND)),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES (?,NULL,'test','INTERNAL_ERROR',?)`).bind(randomUUID(), iso(now - 5 * SECOND)),
    s.db.prepare(`INSERT INTO delivery_work_jobs
      (id,ticket_id,kind,summary,payload,request_hash,state,created_by,approved_by,approval_reason,
       approved_at,attempts,max_attempts,next_attempt_at,lease_owner,lease_until,last_error,
       result_event_id,completed_at,version,created_at,updated_at)
      VALUES (?,?,'local_notice',?,?,'monitor-job-hash','retry','admin','admin',?,?,0,3,?,NULL,NULL,?,?,NULL,1,?,?)`)
      .bind(randomUUID(), ticket, marker, JSON.stringify({ marker }), marker, iso(now),
        iso(now + MINUTE), marker, randomUUID(), iso(now), iso(now)),
    s.db.prepare(`INSERT INTO integration_jobs
      (id,source,kind,operation_key,request_hash,payload,external_id,state,attempts,max_attempts,
       next_attempt_at,last_error,result,created_by,created_at,updated_at)
      VALUES (?,'okta','user.provision',?,'req-monitor',?,?, 'manual_required',0,3,?,?,?,'admin',?,?)`)
      .bind(randomUUID(), `monitor-op-${randomUUID()}`, JSON.stringify({ marker }), marker,
        iso(now), marker, JSON.stringify({ marker }), iso(now), iso(now)),
  ]);
  // Add one failed delivery, one approved overdue work job, and one overdue integration.
  await s.db.batch([
    s.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
       target_label,dedupe_key,status,attempts,next_attempt_at,lease_owner,lease_until,last_error,
       delivered_at,created_at,updated_at)
      VALUES (?,?,'email','requester',?,?,?,?, 'ticket',?,?,?, 'failed',1,?,NULL,NULL,?,NULL,?,?)`)
      .bind(randomUUID(), eventId, marker, marker + '@example.test', marker, marker, ticket, marker,
        'dedupe-monitor-failed', iso(now), marker, iso(now), iso(now - MINUTE)),
    s.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
       target_label,dedupe_key,status,attempts,next_attempt_at,lease_owner,lease_until,last_error,
       delivered_at,created_at,updated_at)
      VALUES (?,?,'email','requester',?,?,?,?, 'ticket',?,?,?, 'failed',1,?,NULL,NULL,?,NULL,?,?)`)
      .bind(randomUUID(), eventId, marker, marker + '@example.test', marker, marker, ticket, marker,
        'dedupe-monitor-suppressed', iso(now), marker, iso(now), iso(now - MINUTE)),
  ]);
  const suppressedMessage = await row(s.db,
    "SELECT id FROM delivery_messages WHERE dedupe_key = 'dedupe-monitor-suppressed'");
  await s.db.prepare(`INSERT INTO delivery_attempts
    (message_id,attempt,consumer_id,outcome,detail,occurred_at)
    VALUES (?,1,'monitor-test','failed',?,?)`)
    .bind(suppressedMessage.id, JSON.stringify({ error: marker, suppressed: true }), iso(now - MINUTE)).run();
  await s.db.batch([
    s.db.prepare(`INSERT INTO delivery_work_jobs
      (id,ticket_id,kind,summary,payload,request_hash,state,created_by,approved_by,approval_reason,
       approved_at,attempts,max_attempts,next_attempt_at,lease_owner,lease_until,last_error,
       result_event_id,completed_at,version,created_at,updated_at)
      VALUES (?,?,'local_notice',?,?,'monitor-job-approved','approved','admin','admin',?,?,0,3,?,NULL,NULL,?,?,NULL,1,?,?)`)
      .bind(randomUUID(), ticket, marker, JSON.stringify({ marker }), marker, iso(now),
        iso(now - 20 * MINUTE), marker, randomUUID(), iso(now), iso(now)),
    s.db.prepare(`INSERT INTO integration_jobs
      (id,source,kind,operation_key,request_hash,payload,external_id,state,attempts,max_attempts,
       next_attempt_at,last_error,result,created_by,created_at,updated_at)
      VALUES (?,'okta','user.provision',?,'req-monitor-waiting',?,?, 'queued',0,3,?,NULL,'{}','admin',?,?)`)
      .bind(randomUUID(), `monitor-op-${randomUUID()}`, JSON.stringify({ marker }), marker,
        iso(now - 40 * MINUTE), iso(now), iso(now)),
  ]);

  const receiver = await startReceiver(t, dir, 'real.jsonl');
  const setup = await setupAppMonitorFiles(dir, s, receiver);
  const run = await runMonitorOnce(t, setup.env);
  assert.equal(run.code, 0, run.stderr);
  await waitFor(async () => (await receiver.lines()).length === 1, 3000, 'combined notification');
  const received = await receiver.lines();
  const text = received[0].body.text;
  for (const [label, detail] of [
    ['内部エラーの増加', '件数: 5件'],
    ['通知配送の滞留・失敗', '未配送 1件、直近1時間の失敗 1件'],
    ['承認済み作業の滞留', '未処理 1件、要対応 1件'],
    ['外部連携の滞留・失敗', '待機 1件、要対応 1件'],
  ]) {
    assert.ok(text.includes(label), `missing ${label}: ${text}`);
    assert.ok(text.includes(detail), `missing ${detail}: ${text}`);
    assert.ok(text.includes(`docs/monitoring.md「${label}」`), `missing heading: ${label}`);
  }
  assert.match(text, /異常/);
  assert.match(text, /JST/);
  assert.equal(text.includes(marker), false);
  const allOutput = run.stdout + run.stderr;
  const stateText = await readFile(setup.stateFile, 'utf8');
  for (const secret of [setup.files.monitorKey, receiver.url, marker, 'Authorization']) {
    assert.equal(allOutput.includes(secret), false, `stdout leaked ${secret}`);
    assert.equal(stateText.includes(secret), false, `state leaked ${secret}`);
    assert.equal(JSON.stringify(received).includes(secret), false, `notification leaked ${secret}`);
  }
  assert.equal((await stat(setup.stateFile)).mode & 0o777, 0o600);
  const log = parseLogLines(run.stdout);
  assert.equal(log.at(-1).sent, true);
  assert.ok(log.at(-1).types.includes('errors'));

  // A restart does not repeat the same active anomaly.
  const restart = await runMonitorOnce(t, setup.env);
  assert.equal(restart.code, 0, restart.stderr);
  assert.equal((await receiver.lines()).length, 1);
  assert.deepEqual(parseLogLines(restart.stdout).at(-1).types, []);
  assert.equal(parseLogLines(restart.stdout).at(-1).sent, null);
});

test('monitor child sees a stopped database binding, then recovers after five good checks', async (t) => {
  const dir = await temporary(t);
  const s = await launchCompany(t);
  const receiver = await startReceiver(t, dir, 'db.jsonl');
  const setup = await setupAppMonitorFiles(dir, s, receiver);
  const runBefore = (await s.db.prepare('SELECT run FROM surf_company WHERE singleton=1').first()).run;
  await s.db.prepare("UPDATE surf_company SET run = 'mismatch' WHERE singleton=1").run();
  for (let i = 0; i < 2; i += 1) {
    const run = await runMonitorOnce(t, setup.env);
    assert.equal(run.code, 1);
    assert.equal((await receiver.lines()).length, 0);
  }
  const third = await runMonitorOnce(t, setup.env);
  assert.equal(third.code, 1);
  assert.equal(third.stderr, '');
  await waitFor(async () => (await receiver.lines()).length === 1, 3000, 'service notification');
  const alert = (await receiver.lines())[0].body.text;
  assert.ok(alert.includes('停止・DBの異常'));
  assert.ok(alert.includes('異常'));

  await s.db.prepare('UPDATE surf_company SET run = ? WHERE singleton=1').bind(runBefore).run();
  for (let i = 0; i < THRESHOLDS.recoveryChecks; i += 1) {
    const run = await runMonitorOnce(t, setup.env);
    assert.equal(run.code, 0, `${run.stderr}\n${run.stdout}`);
  }
  await waitFor(async () => (await receiver.lines()).length === 2, 5000,
    async () => `recovery notification: ${JSON.stringify(await receiver.lines())} state=${await readFile(setup.stateFile, 'utf8')}`);
  const recoveryList = await receiver.lines();
  const recovery = recoveryList.find((line) => line.body.text.includes('回復')).body.text;
  assert.ok(recovery.includes('停止・DBの異常'));
  assert.ok(recovery.includes('回復'));
});

test('monitor child detects scheduled stop, advances key stages, and recovers (fake clock)', async (t) => {
  const dir = await temporary(t);
  const observer = await startReceiver(t, dir, 'scheduled.jsonl');
  const initialTime = Date.parse('2026-12-27T00:00:00.000Z');
  const fake = await startFakeSurf(t, {
    statusResponse: { status: 200, body: statusFixture(initialTime) },
  });
  const setup = await setupMonitorFiles(dir, observer, {
    surfUrl: fake.origin, expiry: initialTime + 30 * DAY,
  });
  // Start from a trusted state because fake server time is far from the test clock.
  await secureWrite(setup.stateFile, JSON.stringify(createInitialState({
    url: fake.origin, company: 'alpha',
  })));

  // One continuous monitor: the first status sets upSince, the next sees 10 minutes pass.
  const continuous = spawnTracked(t, process.execPath, [monitorScript], {
    cwd: root, env: monitorEnv({
      url: fake.origin, company: 'alpha', keyFile: setup.files.monitorPath,
      destinationFile: setup.destinationFile, stateFile: setup.stateFile, interval: 1000,
    }), stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitFor(() => parseLogLines(continuous.output.stdout).length >= 1, 5000,
    () => `monitor did not check: ${continuous.output.stdout} ${continuous.output.stderr}`);
  fake.state.statusResponse = {
    status: 200,
    body: statusFixture(initialTime + THRESHOLDS.scheduledMaxAgeMs, {
      scheduled: {
        tasks: Object.fromEntries(TASK_NAMES.map((task) => [
          task, { lastSucceededAt: iso(initialTime) },
        ])),
        keyExpiresAt: initialTime + 30 * DAY,
      },
    }),
  };
  await waitFor(async () => (await observer.lines()).length >= 1, 6000,
    () => `scheduled notification not received: ${continuous.output.stdout} ${continuous.output.stderr}`);
  const scheduledText = (await observer.lines())[0].body.text;
  assert.match(scheduledText, /定時の処理の停止/);
  assert.match(scheduledText, /異常/);

  // Recover: five consecutive normal checks.
  const recoveredAt = initialTime + THRESHOLDS.scheduledMaxAgeMs + 1000;
  fake.state.statusResponse = {
    status: 200,
    body: statusFixture(recoveredAt, {
      scheduled: {
        tasks: Object.fromEntries(TASK_NAMES.map((task) => [
          task, { lastSucceededAt: iso(recoveredAt) },
        ])),
        keyExpiresAt: recoveredAt + 30 * DAY,
      },
    }),
  };
  await waitFor(async () => (await observer.lines()).length >= 2, 10_000,
    () => `scheduled recovery not received: ${continuous.output.stdout}\n${continuous.output.stderr}`);
  const recoveryText = (await observer.lines())[1].body.text;
  assert.match(recoveryText, /定時の処理の停止/);
  assert.match(recoveryText, /回復/);
  continuous.child.kill('SIGTERM');
  const stopResult = await withTimeout(continuous.exitPromise, 5000);
  assert.equal(stopResult?.code, 0);
  assert.equal(await stat(setup.stateFile + '.lock').then(() => true, () => false), false);
});

test('monitor child retries failed sends, combines recovery, and stage-progresses keys', async (t) => {
  const dir = await temporary(t);
  const fake = await startFakeSurf(t);
  const keyPath = join(dir, 'monitor.key');
  const monitorEntry = await issueMonitorKey({
    company: 'alpha', expiresAt: Date.now() + 30 * DAY, output: keyPath,
  });
  const monitorKey = await readFile(keyPath, 'utf8');
  const destPath = join(dir, 'destination');
  const statePath = join(dir, 'state.json');
  const requests = [];
  let fail = true;
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ headers: request.headers, body });
      if (fail) {
        response.writeHead(500, { 'content-type': 'application/json', connection: 'close' });
        response.end('{"error":"temporary"}');
      } else {
        response.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        response.end('{"ok":true}');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  const destUrl = `http://127.0.0.1:${server.address().port}/hook`;
  await secureWrite(destPath, destUrl + '\n');
  const t0 = Date.parse('2026-12-27T00:00:00.000Z');
  fake.state.statusResponse = {
    status: 200,
    body: statusFixture(t0, { errors: { windowSeconds: 300, count: 5 } }),
  };
  const env = monitorEnv({
    url: fake.origin, company: 'alpha', keyFile: keyPath,
    destinationFile: destPath, stateFile: statePath,
  });
  // Trusted state with matching URL/company, but no alerts.
  await secureWrite(statePath, JSON.stringify(createInitialState({ url: fake.origin, company: 'alpha' })));
  const first = await runMonitorOnce(t, env);
  assert.equal(first.code, 1);
  assert.equal(parseLogLines(first.stdout).at(-1).sent, false);
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).pending.events[0].kind, 'errors');

  // Keep failing while the condition recovers: five normal checks accumulate both events.
  fake.state.statusResponse = { status: 200, body: statusFixture(t0) };
  for (let i = 0; i < THRESHOLDS.recoveryChecks; i += 1) {
    const result = await runMonitorOnce(t, env);
    assert.equal(result.code, 1);
  }
  const pending = JSON.parse(await readFile(statePath, 'utf8')).pending;
  assert.deepEqual(pending.events.map((event) => `${event.kind}:${event.state}`),
    ['errors:anomaly', 'errors:recovery']);
  fail = false;
  const sent = await runMonitorOnce(t, env);
  assert.equal(sent.code, 0, sent.stderr);
  assert.equal(parseLogLines(sent.stdout).at(-1).sent, true);
  const success = requests.at(-1);
  assert.match(success.body, /内部エラーの増加/);
  assert.match(success.body, /異常/);
  assert.match(success.body, /回復/);
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')).pending, null);
  for (const secret of [monitorKey, destUrl, 'Authorization']) {
    assert.equal(first.stdout.includes(secret) || first.stderr.includes(secret), false);
    assert.equal((await readFile(statePath, 'utf8')).includes(secret), false);
    assert.equal(requests.map((item) => item.body).join('').includes(secret), false);
  }

  // Key stages progress without waiting four hours, and renewal recovers once.
  const keyDir = join(dir, 'keys');
  const keySetup = await setupMonitorFiles(keyDir, { url: destUrl }, { surfUrl: fake.origin });
  await secureWrite(keySetup.stateFile, JSON.stringify(createInitialState({
    url: fake.origin, company: 'alpha',
  })));
  const keyRequests = [];
  const keyServer = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      keyRequests.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, { connection: 'close' });
      response.end('{"ok":true}');
    });
  });
  await new Promise((resolve) => keyServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    keyServer.closeAllConnections?.();
    keyServer.close(resolve);
  }));
  const keyDest = `http://127.0.0.1:${keyServer.address().port}/hook`;
  await secureWrite(keySetup.destinationFile, keyDest + '\n');
  const base = t0;
  const setExpiry = (expiry) => {
    fake.state.statusResponse = {
      status: 200,
      body: statusFixture(base, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(base) },
          ])),
          keyExpiresAt: expiry,
        },
        monitorKeyExpiresAt: base + 30 * DAY,
      }),
    };
  };
  setExpiry(base + 10 * DAY);
  await runMonitorOnce(t, keySetup.env);
  assert.equal(keyRequests.length, 1);
  assert.match(keyRequests[0], /定時の鍵の期限/);
  setExpiry(base + 10 * DAY);
  await runMonitorOnce(t, keySetup.env);
  assert.equal(keyRequests.length, 1, 'same key stage must not repeat');
  setExpiry(base + 2 * DAY);
  await runMonitorOnce(t, keySetup.env);
  assert.equal(keyRequests.length, 2);
  assert.match(keyRequests[1], /残り3日以下/);
  setExpiry(base + 30 * DAY);
  await runMonitorOnce(t, keySetup.env);
  assert.equal(keyRequests.length, 3);
  assert.match(keyRequests[2], /回復/);
});

test('monitor child rejects corrupt state, duplicate locks, bad destinations, redirects, and bad response shapes', async (t) => {
  const dir = await temporary(t);
  const fake = await startFakeSurf(t);
  const receiver = await startReceiver(t, dir, 'reject.jsonl');
  const setup = await setupMonitorFiles(dir, receiver, { surfUrl: fake.origin });

  // Corrupt state is not silently initialized.
  await secureWrite(setup.stateFile, '{not json');
  const corrupt = await runMonitorOnce(t, setup.env);
  assert.equal(corrupt.code, 1);
  assert.match(corrupt.stderr, /状態ファイル/);
  assert.equal(await readFile(setup.stateFile, 'utf8'), '{not json');
  const badShape = createInitialState({ url: fake.origin, company: 'alpha' });
  badShape.extra = true;
  await secureWrite(setup.stateFile, JSON.stringify(badShape));
  const shape = await runMonitorOnce(t, setup.env);
  assert.equal(shape.code, 1);
  assert.match(shape.stderr, /形式/);
  const wrongCompany = createInitialState({ url: fake.origin, company: 'beta' });
  await secureWrite(setup.stateFile, JSON.stringify(wrongCompany));
  const mismatch = await runMonitorOnce(t, setup.env);
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.stderr, /一致しません/);
  const wrongUrl = createInitialState({ url: 'http://127.0.0.1:1', company: 'alpha' });
  await secureWrite(setup.stateFile, JSON.stringify(wrongUrl));
  const urlMismatch = await runMonitorOnce(t, setup.env);
  assert.equal(urlMismatch.code, 1);
  assert.match(urlMismatch.stderr, /一致しません/);
  await rm(setup.stateFile, { force: true });

  // An active lock blocks a second process; a stale lock is taken over.
  const lockFile = setup.stateFile + '.lock';
  await secureWrite(lockFile, JSON.stringify({ pid: process.pid }) + '\n');
  const busy = await runMonitorOnce(t, setup.env);
  assert.equal(busy.code, 1);
  assert.match(busy.stderr, /既に動いています/);
  assert.equal(await readFile(lockFile, 'utf8'), JSON.stringify({ pid: process.pid }) + '\n');
  await secureWrite(lockFile, JSON.stringify({ pid: 2147483647 }) + '\n');
  const takeover = await runMonitorOnce(t, setup.env);
  assert.equal(takeover.code, 0, takeover.stderr);
  assert.equal(await stat(lockFile).then(() => true, () => false), false);

  // External destinations require approval, non-development, https and no credentials.
  const destFile = join(dir, 'external-destination');
  const stateFile = join(dir, 'external-state.json');
  const baseEnv = monitorEnv({
    url: fake.origin, company: 'alpha', keyFile: setup.files.monitorPath,
    destinationFile: destFile, stateFile,
  });
  for (const [label, destination, extra, pattern] of [
    // .invalid never resolves, so a broken guard cannot reach a real host.
    ['unapproved', 'https://surf-monitor.invalid/hook', { SURF_ENVIRONMENT: undefined }, /SURF_MONITOR_EXTERNAL=approved/],
    ['development', 'https://surf-monitor.invalid/hook', { SURF_MONITOR_EXTERNAL: 'approved' }, /development/],
    ['http-external', 'http://surf-monitor.invalid/hook', { SURF_MONITOR_EXTERNAL: 'approved', SURF_ENVIRONMENT: undefined }, /https/],
    ['credentials', `http://user:pass@127.0.0.1:${receiver.url.split(':')[2].split('/')[0]}/hook`, {}, /利用者名/],
  ]) {
    await secureWrite(destFile, destination + '\n');
    const env = { ...baseEnv, ...extra };
    if ('SURF_ENVIRONMENT' in extra && extra.SURF_ENVIRONMENT === undefined) delete env.SURF_ENVIRONMENT;
    const result = await runMonitorOnce(t, env, ['--test']);
    assert.equal(result.code, 1, label);
    assert.match(result.stderr, pattern, `${label}: ${result.stderr}`);
    assert.equal((result.stdout + result.stderr).includes(destination), false, label);
    assert.equal((result.stdout + result.stderr).includes(setup.files.monitorKey), false, label);
  }
  // Insecure file modes and missing files are refused without leaking contents.
  const looseDest = join(dir, 'loose-dest');
  await writeFile(looseDest, receiver.url + '\n', { mode: 0o644 });
  await chmod(looseDest, 0o644);
  const loose = await runMonitorOnce(t, { ...baseEnv, SURF_MONITOR_DESTINATION_FILE: looseDest }, ['--test']);
  assert.equal(loose.code, 1);
  assert.match(loose.stderr, /SURF_MONITOR_DESTINATION_FILE/);
  const looseKey = join(dir, 'loose-key');
  await writeFile(looseKey, setup.files.monitorKey, { mode: 0o644 });
  await chmod(looseKey, 0o644);
  await secureWrite(destFile, receiver.url + '\n');
  const badKey = await runMonitorOnce(t, {
    ...baseEnv, SURF_MONITOR_DESTINATION_FILE: destFile, SURF_MONITOR_KEY_FILE: looseKey,
  }, ['--once']);
  assert.equal(badKey.code, 1);
  assert.match(badKey.stderr, /SURF_MONITOR_KEY_FILE/);
  assert.equal(badKey.stderr.includes(setup.files.monitorKey), false);

  // Redirects are never followed for notification or SURF requests.
  let followedHits = 0;
  const target = createServer((request, response) => {
    followedHits += 1;
    response.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
    response.end('{"status":"ok"}');
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    target.closeAllConnections?.();
    target.close(resolve);
  }));
  const targetUrl = `http://127.0.0.1:${target.address().port}/hook`;
  const redirector = createServer((request, response) => {
    response.writeHead(302, { location: targetUrl, connection: 'close' });
    response.end();
  });
  await new Promise((resolve) => redirector.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => {
    redirector.closeAllConnections?.();
    redirector.close(resolve);
  }));
  const redirectDest = `http://127.0.0.1:${redirector.address().port}/hook`;
  await secureWrite(destFile, redirectDest + '\n');
  const redirectSend = await runMonitorOnce(t, { ...baseEnv, SURF_MONITOR_STATE: join(dir, 'r1.json') }, ['--test']);
  assert.equal(redirectSend.code, 1);
  assert.equal(followedHits, 0);
  fake.state.healthRedirect = targetUrl;
  const redirectHealth = await runMonitorOnce(t, {
    ...baseEnv, SURF_MONITOR_STATE: join(dir, 'r2.json'), SURF_MONITOR_DESTINATION_FILE: setup.destinationFile,
    SURF_MONITOR_KEY_FILE: setup.files.monitorPath,
  });
  assert.equal(redirectHealth.code, 1);
  assert.equal(followedHits, 0);
  // Restore normal notification and capture a healthy baseline.
  fake.state.healthRedirect = null;
  await secureWrite(setup.destinationFile, receiver.url + '\n');

  // Oversized or malformed status responses are treated as unreadable state.
  const badStatusDir = join(dir, 'bad-status');
  const badSetup = await setupMonitorFiles(badStatusDir, receiver, { surfUrl: fake.origin });
  fake.state.statusResponse = {
    status: 200, body: JSON.stringify({ ...statusFixture(Date.now()), huge: 'x'.repeat(70 * 1024) }),
  };
  for (let i = 0; i < 2; i += 1) {
    const run = await runMonitorOnce(t, badSetup.env);
    assert.equal(run.code, 1);
  }
  fake.state.statusResponse = { status: 200, body: JSON.stringify({ schemaVersion: 1 }) };
  const thirdBad = await runMonitorOnce(t, badSetup.env);
  assert.equal(thirdBad.code, 1);
  await waitFor(async () => (await receiver.lines()).some((line) =>
    JSON.stringify(line).includes('監視の状態取得失敗')), 3000, 'monitor-access notification');
});

test('production start.mjs locked server works with monitor; stopping SURF notifies and SIGTERM cleans up', async (t) => {
  const dir = await temporary(t);
  const persist = join(dir, 'data');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const keys = await makeKeyFiles(dir, 'alpha', Date.now() + 30 * DAY);
  const receiver = await startReceiver(t, dir, 'production.jsonl');
  const destinationFile = join(dir, 'destination');
  await secureWrite(destinationFile, receiver.url + '\n');
  const stateFile = join(dir, 'monitor-state.json');
  const startEnv = cleanEnv({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
    SURF_SCHEDULER: JSON.stringify({ keys: [keys.job] }),
    SURF_SCHEDULER_KEY_FILE: keys.jobPath,
    SURF_MONITOR: JSON.stringify({ keys: [keys.monitor] }),
    SURF_OPERATIONS_RUNNER: 'off',
  });
  const server = spawnTracked(t, process.execPath, [startScript], {
    cwd: root, env: startEnv, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const origin = await waitFor(() => {
    const match = /SURF ITSM\s+\|\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(server.output.stdout);
    return match?.[1] ?? null;
  }, 30000, () => `start.mjs did not start: ${server.output.stdout} ${server.output.stderr}`);
  assert.equal(server.output.stdout.includes(keys.jobKey), false);
  assert.equal(server.output.stderr.includes(keys.jobKey), false);
  assert.equal(server.output.stdout.includes(keys.monitorKey), false);
  await waitFor(async () => (await fetch(origin + '/api/v1/health')).status === 200, 10000, 'health');

  const monitor = spawnTracked(t, process.execPath, [monitorScript], {
    cwd: root,
    env: monitorEnv({
      url: origin, company: 'alpha', keyFile: keys.monitorPath,
      destinationFile, stateFile, interval: 1000, environment: null,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitFor(() => parseLogLines(monitor.output.stdout).length >= 1, 10_000,
    () => `monitor did not check: ${monitor.output.stdout} ${monitor.output.stderr}`);
  assert.equal((await receiver.lines()).length, 0);
  const stateInfo = await stat(stateFile);
  assert.equal(stateInfo.mode & 0o777, 0o600);
  const initialState = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(typeof initialState.upSince, 'string');
  assert.equal(await stat(stateFile + '.lock').then(() => true, () => false), true);

  // Stop the real SURF process; the separate monitor notices after three checks.
  server.child.kill('SIGTERM');
  const serverExit = await withTimeout(server.exitPromise, 8000);
  assert.equal(serverExit?.code, 0);
  await waitFor(async () => (await receiver.lines()).length >= 1, 10_000,
    () => `service notification not received: ${monitor.output.stdout} ${monitor.output.stderr}`);
  const text = (await receiver.lines())[0].body.text;
  assert.match(text, /停止・DBの異常/);
  assert.match(text, /異常/);

  const monitorText = monitor.output.stdout + monitor.output.stderr;
  const stateText = await readFile(stateFile, 'utf8');
  for (const secret of [keys.monitorKey, receiver.url, 'Authorization']) {
    assert.equal(monitorText.includes(secret), false, `monitor output leaked ${secret}`);
    assert.equal(stateText.includes(secret), false, `state leaked ${secret}`);
    assert.equal(JSON.stringify(await receiver.lines()).includes(secret), false, `notice leaked ${secret}`);
  }
  monitor.child.kill('SIGTERM');
  const monitorExit = await withTimeout(monitor.exitPromise, 5000);
  assert.equal(monitorExit?.code, 0);
  assert.equal(await stat(stateFile + '.lock').then(() => true, () => false), false);
});

test('a running monitor survives unreadable files, a failed state write and a stop during a request', async (t) => {
  // Registered first: the temporary folder can only be removed once writable.
  let dir;
  t.after(() => chmod(join(dir, 'blocked'), 0o700).catch(() => {}));
  dir = await temporary(t);
  const fake = await startFakeSurf(t);
  const receiver = await startReceiver(t, dir, 'survive.jsonl');
  const setup = await setupMonitorFiles(join(dir, 'run'), receiver, { surfUrl: fake.origin });
  setup.env.SURF_MONITOR_INTERVAL_MS = '1000';
  const good = await readFile(setup.env.SURF_MONITOR_KEY_FILE, 'utf8');

  // The key file is unsafe for a while: the monitor reports it and goes on.
  const child = spawnTracked(t, process.execPath, [monitorScript], { env: setup.env });
  await waitFor(() => fake.state.requests.some((item) => item.url.endsWith('/status')), 10_000, 'no first check');
  await chmod(setup.env.SURF_MONITOR_KEY_FILE, 0o644);
  await waitFor(async () => (await receiver.lines()).some((line) => line.body.text.includes('監視の状態取得失敗')),
    15_000, 'an unreadable key was not reported');
  const used = fake.state.requests.filter((item) => item.url.endsWith('/status')).length;
  assert.equal(child.child.exitCode, null);
  await chmod(setup.env.SURF_MONITOR_KEY_FILE, 0o600);
  await waitFor(() => fake.state.requests.filter((item) => item.url.endsWith('/status')).length > used,
    10_000, 'the key was not read again');

  // A stop while SURF is answering is not counted as a failed check.
  const held = fake.state.requests.length;
  fake.state.holdStatus = true;
  await waitFor(() => fake.state.requests.slice(held).some((item) => item.url.endsWith('/status')), 10_000, 'no held request');
  const exited = once(child.child, 'exit');
  child.child.kill('SIGTERM');
  await exited;
  const stopped = JSON.parse(await readFile(setup.stateFile, 'utf8'));
  assert.equal(stopped.healthFailures, 0);
  assert.equal(stopped.statusFailures, 0);
  fake.state.holdStatus = false;

  // The notice goes out even when the state cannot be written (for example, a full disk).
  const blocked = await setupMonitorFiles(join(dir, 'blocked'), receiver, { surfUrl: fake.origin });
  blocked.env.SURF_MONITOR_INTERVAL_MS = '1000';
  fake.state.statusResponse = { status: 200, body: statusFixture(Date.now()) };
  const second = spawnTracked(t, process.execPath, [monitorScript], { env: blocked.env });
  await waitFor(() => stat(blocked.stateFile).then(() => true, () => false), 10_000, 'no state');
  await chmod(join(dir, 'blocked'), 0o500);
  fake.state.statusResponse = {
    status: 200, body: statusFixture(Date.now(), { errors: { windowSeconds: 300, count: 6 } }),
  };
  await waitFor(async () => (await receiver.lines()).some((line) => line.body.text.includes('内部エラーの増加')),
    10_000, 'the notice stopped with the state file');
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(second.child.exitCode, null);
  assert.equal((await receiver.lines()).filter((line) => line.body.text.includes('内部エラーの増加')).length, 1);
  await chmod(join(dir, 'blocked'), 0o700);
  const ended = once(second.child, 'exit');
  second.child.kill('SIGTERM');
  await ended;

  // A lock left from before the last boot does not block, even if its PID is in use.
  const lockFile = setup.stateFile + '.lock';
  await secureWrite(lockFile, JSON.stringify({ pid: process.pid }) + '\n');
  await utimes(lockFile, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  fake.state.statusResponse = { status: 200, body: statusFixture(Date.now()) };
  const result = await runMonitorOnce(t, setup.env);
  assert.equal(result.code, 0, result.stderr);
  for (const text of [result.stdout, result.stderr]) assert.equal(text.includes(good.trim()), false);
});
