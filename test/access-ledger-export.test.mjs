import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';
import {
  buildAccessLedger, exportAccessLedger, validateLedger,
} from '../local/restore-access.mjs';
import {
  AUTO_LEDGER_PATTERN, DEFAULT_LEDGER_INTERVAL_MS, MAX_LEDGER_INTERVAL_MS,
  MIN_LEDGER_INTERVAL_MS, pruneAutoAccessLedgers, startAccessLedgerExports,
  validateAccessLedgerDirectory,
} from '../local/access-ledger-export.mjs';
import { digestJson } from '../local/backup-common.mjs';
import { withDataCopy, withPersistence } from '../local/backup-snapshot.mjs';
import {
  ALERT_KINDS, THRESHOLDS, confirmNotification, createInitialState, evaluateMonitor,
} from '../local/monitor-rules.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const startScript = join(root, 'local/start.mjs');
const backupScript = join(root, 'local/backup.mjs');
const restoreScript = join(root, 'local/restore.mjs');
const restoreAccessScript = join(root, 'local/restore-access.mjs');
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;

function cleanEnv(overrides = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    ...overrides,
  };
}

async function temporary(t, name = 'surf-ledger-export-') {
  const dir = await mkdtemp(join(tmpdir(), name));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, timeout, failure) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(typeof failure === 'function' ? await failure() : failure);
    }
    await delay(25);
  }
}

function stampOf(ms) {
  return new Date(ms).toISOString().replace(/[-:.]/g, '');
}

function autoName(ms) {
  return `auto-${stampOf(ms)}.json`;
}

function rehashLedger(base, createdAt, company) {
  const { sha256: _ignored, ...payload } = structuredClone(base);
  payload.created_at = new Date(createdAt).toISOString();
  payload.company = company;
  return { ...payload, sha256: digestJson(payload) };
}

async function writeAutoFile(dir, name, ledger) {
  const path = join(dir, name);
  await writeFile(path, JSON.stringify(ledger, null, 2) + '\n', { mode: 0o600 });
  return path;
}

async function listAutoFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const names = entries.filter((name) => AUTO_LEDGER_PATTERN.test(name)).sort();
  const result = [];
  for (const name of names) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) continue;
    try {
      const raw = JSON.parse(await readFile(path, 'utf8'));
      validateLedger(raw);
      result.push({ name, path, raw });
    } catch {
      // ignore broken files
    }
  }
  return result;
}

function digestOf(company, key) {
  return createHash('sha256').update(company + ':' + key).digest('hex');
}

async function login(origin, persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function callApi(origin, cookie, path, { method = 'GET', body, headers = {} } = {}) {
  const merged = { origin, ...headers };
  if (cookie) merged.cookie = cookie;
  if (body !== undefined) {
    merged['content-type'] = 'application/json';
    merged['idempotency-key'] = randomUUID();
  }
  return fetch(origin + '/api/v1/' + path, {
    method,
    headers: merged,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// The server starts a database process of its own. A machine crash ends both, so end the group:
// a survivor would keep the data open and keep this test process from finishing.
function killAll(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

function captureChild(t, child, onErrorKill = true) {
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
  const kill = async (signal = 'SIGKILL') => {
    if (child.exitCode === null && child.signalCode === null) {
      killAll(child, signal);
      await Promise.race([exitPromise, delay(5000)]);
    }
  };
  if (onErrorKill) t.after(() => kill());
  return { child, output, exitPromise, kill, get exited() { return exited; } };
}

async function spawnStart(t, env, timeout = 30000) {
  const tracked = captureChild(t, spawn(process.execPath, [startScript], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  }));
  const origin = await waitFor(() => {
    if (tracked.exited) {
      throw new Error(`start.mjs exited early: ${tracked.output.stdout}\n${tracked.output.stderr}`);
    }
    return /SURF ITSM\s+\|\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(tracked.output.stdout)?.[1] ?? null;
  }, timeout, () => `start.mjs did not start: ${tracked.output.stdout}\n${tracked.output.stderr}`);
  await waitFor(async () => {
    const response = await fetch(origin + '/api/v1/health').catch(() => null);
    return response?.status === 200;
  }, 15000, 'health did not become ready');
  return { ...tracked, origin };
}

async function stopStart(session, signal = 'SIGTERM', timeout = 10000) {
  if (session.exited) return session.exited;
  if (signal === 'SIGKILL') killAll(session.child, signal);
  else session.child.kill(signal);
  return Promise.race([session.exitPromise, delay(timeout).then(() => null)]);
}

async function recursiveFiles(dir, suffix) {
  const files = [];
  async function visit(current) {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && entry.name.endsWith(suffix)) files.push(full);
    }
  }
  await visit(dir);
  return files;
}

function runCommand(command, args, env = cleanEnv(), timeout = 120000) {
  return spawnSync(command, args, {
    cwd: root, env, encoding: 'utf8', timeout,
  });
}

function statusEvents(events) {
  return (events ?? []).map((event) => `${event.kind}:${event.state}`);
}

test('access ledger reads a single consistent snapshot and stamps the read time', async (t) => {
  const app = await start();
  t.after(() => app.mf.dispose());
  const initial = await app.db.prepare(
    'SELECT coalesce(max(version),0) AS version FROM assist_modes',
  ).first();
  let version = Number(initial?.version ?? 0);
  let firstCommitted;
  const firstCommit = new Promise((resolve) => { firstCommitted = resolve; });
  let writing = true;
  const writer = (async () => {
    while (writing) {
      const next = (version += 1);
      const eventId = randomUUID();
      const now = new Date().toISOString();
      await app.db.batch([
        app.db.prepare(`INSERT INTO operations
          (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
          VALUES (?, 'admin', ?, 'test.snapshot', 'snapshot', 'hash', '{}', ?, ?)`)
          .bind(eventId, randomUUID(), randomUUID(), now),
        app.db.prepare(`INSERT INTO assist_modes(version,mode,event_id,created_at)
          VALUES (?, 'normal', ?, ?)`).bind(next, eventId, now),
        app.db.prepare(`INSERT INTO assist_external_approvals
          (version,provider,endpoint,model,scope,event_id,created_at)
          VALUES (?, 'openai', 'https://example.test', 'model', '{}', ?, ?)`)
          .bind(next, eventId, now),
      ]);
      firstCommitted();
      await delay(1);
    }
  })();

  function wrapStatement(statement, sql) {
    const wrapped = {
      raw: statement,
      bind(...args) {
        return wrapStatement(statement.bind(...args), sql);
      },
      async all(...args) {
        const result = await statement.all(...args);
        if (/PRAGMA|sqlite_master/i.test(sql)) {
          await delay(2);
          schemaReadAt = Date.now();
        } else await delay(10);
        return result;
      },
      async first(...args) {
        const result = await statement.first(...args);
        if (!/PRAGMA|sqlite_master/i.test(sql)) await delay(10);
        return result;
      },
      run(...args) {
        return statement.run(...args);
      },
    };
    return wrapped;
  }
  let batchAt = null;
  let schemaReadAt = null;
  const wrappedDb = {
    prepare(sql) {
      return wrapStatement(app.db.prepare(sql), sql);
    },
    async batch(statements) {
      if (batchAt === null) batchAt = Date.now();
      return app.db.batch(statements.map((item) => item.raw ?? item));
    },
  };

  try {
    await firstCommit;
    for (let index = 0; index < 8; index += 1) {
      batchAt = null;
      const before = Date.now();
      const ledger = await buildAccessLedger(wrappedDb, { company: null });
      const modeVersion = Number(ledger.tables.assist_modes.rows[0].version);
      const approval = ledger.tables.assist_external_approvals.rows
        .find((row) => row.provider === 'openai');
      assert.ok(approval, 'external approval row');
      assert.equal(Number(approval.version), modeVersion,
        `snapshot ${index} mixed versions ${approval.version} and ${modeVersion}`);
      assert.ok(batchAt >= before);
      assert.ok(Date.parse(ledger.created_at) <= batchAt,
        `created_at ${ledger.created_at} is newer than the read ${new Date(batchAt).toISOString()}`);
      assert.ok(Date.parse(ledger.created_at) >= schemaReadAt,
        'created_at should be taken after the preparation, right before the read');
    }
  } finally {
    writing = false;
    await writer;
  }
});

test('access ledger export interval, defaults, non-overlap and stop', async (t) => {
  assert.equal(DEFAULT_LEDGER_INTERVAL_MS, 300000);
  assert.equal(MIN_LEDGER_INTERVAL_MS, 1000);
  assert.equal(MAX_LEDGER_INTERVAL_MS, 600000);
  assert.ok(MAX_LEDGER_INTERVAL_MS < 900000);
  assert.equal(THRESHOLDS.accessLedgerMaxAgeMs, 900000);
  assert.ok(ALERT_KINDS.includes('access-ledger'));

  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const app = await start();
  let active = 0;
  let maxActive = 0;
  const wrappedDb = {
    prepare(sql) { return app.db.prepare(sql); },
    async batch(statements) {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(12);
      try {
        return await app.db.batch(statements);
      } finally {
        active -= 1;
      }
    },
  };
  let clock = Date.parse('2026-12-31T00:00:00.000Z');
  const handle = startAccessLedgerExports({
    db: wrappedDb, dir, source, company: null,
    intervalMs: 20, retryMs: 20, now: () => (clock += 1000),
    log: () => {},
  });
  try {
    await waitFor(async () => (await listAutoFiles(dir)).length >= 2, 5000,
      () => 'two automatic ledgers were not written');
    const files = await listAutoFiles(dir);
    assert.ok(files.length >= 2);
    assert.equal(maxActive, 1, 'automatic exports overlapped');
    for (const file of files) {
      assert.match(file.name, AUTO_LEDGER_PATTERN);
      const info = await lstat(file.path);
      assert.equal(info.mode & 0o777, 0o600);
      assert.equal(file.raw.format, 'surf-restore-access');
      assert.equal(file.raw.company, null);
      assert.match(file.raw.sha256, /^[a-f0-9]{64}$/);
    }
    assert.equal((await lstat(dir)).mode & 0o777, 0o700);
    await handle.stop();
    const countAfterStop = (await listAutoFiles(dir)).length;
    await delay(100);
    assert.equal((await listAutoFiles(dir)).length, countAfterStop, 'wrote after stop');
  } finally {
    await handle.stop();
    await app.mf.dispose();
  }
});

test('access ledger failure keeps old files and status, logs only the error kind, and recovers', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const company = 'alpha';
  const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
  const schedulerKey = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 30 * DAY;
  const app = await start({
    company: {
      id: company, mode: 'demo',
      scheduler: { keys: [{ digest: digestOf(company, schedulerKey), expiresAt }] },
      monitor: { keys: [{ digest: digestOf(company, monitorKey), expiresAt }] },
    },
  });
  let handle;
  t.after(async () => {
    await chmod(dir, 0o700).catch(() => {});
    await handle?.stop();
    await app.mf.dispose();
  });
  const baseNow = Date.now();
  let clock = baseNow;
  const logs = [];
  const getStatus = async () => {
    const response = await fetch(app.url.origin + '/api/v1/monitoring/status', {
      headers: {
        authorization: 'Bearer ' + monitorKey,
        'x-surf-runner-company': company,
      },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  handle = startAccessLedgerExports({
    db: app.db, dir, source, company,
    intervalMs: 25, retryMs: 25, now: () => clock,
    log: (line) => logs.push(line),
  });
  // The file comes first and the status after it, so wait for the status.
  const first = await waitFor(async () => {
    const current = await getStatus();
    return current.accessLedger.lastExportedAt ? current : null;
  }, 60000, () => `first export: ${logs.join('\n')}`);
  assert.equal((await listAutoFiles(dir)).length, 1, logs.join('\n'));
  assert.equal(first.accessLedger.lastExportedAt, new Date(clock).toISOString());
  const oldFiles = await listAutoFiles(dir);
  const oldText = await readFile(oldFiles[0].path, 'utf8');
  const oldName = oldFiles[0].name;

  await chmod(dir, 0o500);
  clock += 5000;
  await waitFor(() => logs.some((line) => JSON.parse(line).code === 'EACCES'), 5000,
    'failure was not logged');
  const failedLogs = logs.splice(0).map((line) => JSON.parse(line));
  assert.ok(failedLogs.some((line) => line.ok === false && line.code === 'EACCES'),
    JSON.stringify(failedLogs));
  for (const line of failedLogs) {
    assert.deepEqual(Object.keys(line).sort(), ['code', 'ok']);
    assert.equal(JSON.stringify(line).includes(dir), false);
    assert.equal(JSON.stringify(line).includes(oldName), false);
  }
  const failedStatus = await getStatus();
  assert.equal(failedStatus.accessLedger.lastExportedAt, first.accessLedger.lastExportedAt);
  const filesWhileFailed = await listAutoFiles(dir);
  assert.deepEqual(filesWhileFailed.map((file) => file.name), [oldName]);
  assert.equal(await readFile(filesWhileFailed[0].path, 'utf8'), oldText);

  let state = createInitialState({ url: app.url.origin, company });
  const statusAt = (lastExportedAt, nowMs) => ({
    ...failedStatus,
    now: new Date(nowMs).toISOString(),
    scheduled: {
      ...failedStatus.scheduled,
      tasks: Object.fromEntries(Object.keys(failedStatus.scheduled.tasks).map((task) => [
        task, { lastSucceededAt: new Date(nowMs).toISOString() },
      ])),
      keyExpiresAt: nowMs + 30 * DAY,
    },
    monitorKeyExpiresAt: nowMs + 30 * DAY,
    accessLedger: { lastExportedAt },
  });
  const initialNow = Date.parse(first.accessLedger.lastExportedAt);
  let evaluated = evaluateMonitor({
    state, now: new Date(initialNow).toISOString(), health: true,
    status: statusAt(first.accessLedger.lastExportedAt, initialNow),
    statusChecked: true, keyMode: true,
  });
  assert.equal(statusEvents(evaluated.notification?.events).includes('access-ledger:anomaly'), false);
  state = evaluated.state;
  const staleAt = initialNow + THRESHOLDS.accessLedgerMaxAgeMs;
  state = { ...state, lastCheckedAt: new Date(staleAt - 1000).toISOString() };
  evaluated = evaluateMonitor({
    state, now: new Date(staleAt).toISOString(), health: true,
    status: statusAt(first.accessLedger.lastExportedAt, staleAt),
    statusChecked: true, keyMode: true,
  });
  assert.ok(statusEvents(evaluated.notification?.events).includes('access-ledger:anomaly'));
  state = confirmNotification(evaluated.state, new Date(staleAt).toISOString());

  clock = Math.max(clock, staleAt) + 5000;
  await chmod(dir, 0o700);
  await waitFor(async () => (await listAutoFiles(dir)).length === 2, 5000,
    () => `new ledger not written: ${logs.join('\n')}`);
  const recovered = await waitFor(async () => {
    const current = await getStatus();
    return current.accessLedger.lastExportedAt === new Date(clock).toISOString() ? current : null;
  }, 5000, async () => `status did not advance: ${JSON.stringify(await getStatus())}`);
  assert.ok(Date.parse(recovered.accessLedger.lastExportedAt) > Date.parse(first.accessLedger.lastExportedAt));
  await waitFor(() => logs.some((line) => JSON.parse(line).ok === true), 5000,
    'success after failure was not logged');
  const successLogs = logs.splice(0).map((line) => JSON.parse(line));
  assert.ok(successLogs.some((line) => line.ok === true));
  await handle.stop();
  handle = null;

  let recoveredState = state;
  const recoveredAt = Date.parse(recovered.accessLedger.lastExportedAt);
  for (let index = 0; index < THRESHOLDS.recoveryChecks; index += 1) {
    evaluated = evaluateMonitor({
      state: recoveredState,
      now: new Date(recoveredAt + index * 1000).toISOString(),
      health: true,
      status: statusAt(recovered.accessLedger.lastExportedAt, recoveredAt + index * 1000),
      statusChecked: true, keyMode: true,
    });
    recoveredState = evaluated.state;
  }
  assert.ok(statusEvents(evaluated.notification?.events).includes('access-ledger:recovery'));
});

test('a ledger that cannot be recorded does not pile up files, and recording recovers', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const app = await start({ company: { id: 'alpha', mode: 'demo' } });
  t.after(() => app.mf.dispose());
  let failing = true;
  let failures = 0;
  const db = {
    batch: (statements) => app.db.batch(statements),
    prepare(sql) {
      if (failing && sql.includes('INSERT INTO surf_ledger_exports')) {
        failures += 1;
        throw Object.assign(new Error('not writable'), { code: 'RECORD_FAILED' });
      }
      return app.db.prepare(sql);
    },
  };
  const recorded = () => app.db.prepare('SELECT exported_at FROM surf_ledger_exports').first();
  let clock = Date.parse('2026-12-31T00:00:00.000Z');
  const logs = [];
  const handle = startAccessLedgerExports({
    db, dir, source, company: 'alpha', intervalMs: 5, retryMs: 5,
    now: () => (clock += 1000), log: (line) => logs.push(JSON.parse(line)),
  });
  try {
    await waitFor(() => failures >= 15, 120000, () => `failures: ${failures}`);
    assert.ok((await listAutoFiles(dir)).length <= 13, 'files piled up');
    assert.equal(await recorded(), null, 'a failed record must not look like a success');
    assert.ok(logs.every((line) => line.ok === false), JSON.stringify(logs));
    assert.ok(logs.filter((line) => line.code === 'RECORD_FAILED').length >= 15, JSON.stringify(logs));
    failing = false;
    await waitFor(() => logs.some((line) => line.ok === true), 60000, 'did not recover');
  } finally {
    await handle.stop();
  }
  const files = await listAutoFiles(dir);
  assert.equal(files.length, 12);
  assert.equal((await recorded()).exported_at, files.at(-1).raw.created_at);
});

test('while the folder cannot be synced, the last synced ledger stays', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const app = await start({ company: { id: 'alpha', mode: 'demo' } });
  t.after(() => app.mf.dispose());
  let calls = 0;
  let failing = true;
  let clock = Date.parse('2026-12-31T00:00:00.000Z');
  const syncedName = autoName(clock + 1000);
  const logs = [];
  const begin = () => startAccessLedgerExports({
    db: app.db, dir, source, company: 'alpha', intervalMs: 5, retryMs: 5,
    now: () => (clock += 1000), log: (line) => logs.push(JSON.parse(line)),
    async syncDirectory() {
      calls += 1;
      if (calls > 1 && failing) throw Object.assign(new Error('sync'), { code: 'EIO' });
    },
  });
  const check = async (limit) => {
    const names = (await listAutoFiles(dir)).map((file) => file.name);
    assert.ok(names.includes(syncedName), 'the last synced ledger was removed');
    assert.ok(names.length <= limit, `files piled up: ${names.length}`);
    const row = await app.db.prepare('SELECT exported_at FROM surf_ledger_exports').first();
    assert.equal(autoName(Date.parse(row.exported_at)), syncedName);
  };
  let handle = begin();
  try {
    await waitFor(() => calls >= 16, 120000, () => `sync calls: ${calls}`);
    await handle.stop();
    await check(13);
    // A restart forgets which ledger was synced last, and must still not remove it.
    const before = calls;
    handle = begin();
    await waitFor(() => calls >= before + 15, 120000, () => `sync calls: ${calls}`);
    await handle.stop();
    await check(26);
    failing = false;
    handle = begin();
    await handle.firstAttempt;
  } finally {
    await handle.stop();
  }
  const names = (await listAutoFiles(dir)).map((file) => file.name);
  assert.equal(names.length, 12);
  assert.equal(names.includes(syncedName), false);
});

for (const full of ['ENOSPC', 'EDQUOT']) test(`a full disk (${full}) is tidied once the folder can be synced, and the export recovers`, async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const app = await start({ company: { id: 'alpha', mode: 'demo' } });
  t.after(() => app.mf.dispose());
  const room = 13;
  let calls = 0;
  let failing = true;
  let clock = Date.parse('2026-12-31T00:00:00.000Z');
  const logs = [];
  const handle = startAccessLedgerExports({
    db: app.db, dir, source, company: 'alpha', intervalMs: 5, retryMs: 5,
    now: () => (clock += 1000), log: (line) => logs.push(JSON.parse(line)),
    async syncDirectory() {
      calls += 1;
      if (calls > 1 && failing) throw Object.assign(new Error('sync'), { code: 'EIO' });
    },
    async openFile(...args) {
      const used = (await readdir(dir)).filter((name) => AUTO_LEDGER_PATTERN.test(name)).length;
      if (used >= room) throw Object.assign(new Error('full'), { code: full });
      return open(...args);
    },
  });
  try {
    await waitFor(async () => (await listAutoFiles(dir)).length === room, 120000, 'the disk did not fill');
    const from = calls;
    await waitFor(() => calls >= from + 5, 60000, 'no retry while full');
    assert.equal((await listAutoFiles(dir)).length, room);
    assert.equal(logs.some((line) => line.ok === true), false);
    failing = false;
    await waitFor(() => logs.some((line) => line.ok === true), 60000, 'did not recover');
  } finally {
    await handle.stop();
  }
  assert.ok(logs.some((line) => line.code === full));
  assert.equal((await listAutoFiles(dir)).length, 12);
});

test('access ledger refuses unsafe locations, permissions and another company', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  await mkdir(source, { mode: 0o700 });
  const app = await start();
  t.after(() => app.mf.dispose());
  const baseLedger = await buildAccessLedger(app.db, {
    company: 'alpha', now: Date.parse('2026-12-31T00:00:00Z'),
  });
  const expectCode = async (code, options) => {
    await assert.rejects(
      () => validateAccessLedgerDirectory({ source, ...options }),
      (error) => {
        assert.equal(error.code, code, error.message);
        return true;
      },
    );
  };
  await expectCode('OUTPUT_IN_SOURCE', { dir: join(source, 'ledgers'), company: 'alpha' });

  const backup = join(base, 'backup');
  await mkdir(join(backup, 'data'), { recursive: true, mode: 0o700 });
  await writeFile(join(backup, 'manifest.json'), JSON.stringify({ format: 'surf-local-backup' }), { mode: 0o600 });
  await expectCode('OUTPUT_IN_BACKUP', { dir: join(backup, 'data'), company: 'alpha' });
  await expectCode('OUTPUT_IN_BACKUP', { dir: backup, company: 'alpha' });

  const backupParent = join(base, 'backups');
  await mkdir(join(backupParent, 'before-update'), { recursive: true, mode: 0o700 });
  await writeFile(join(backupParent, 'before-update', 'manifest.json'),
    JSON.stringify({ format: 'surf-local-backup' }), { mode: 0o600 });
  await expectCode('OUTPUT_BACKUP_PARENT', { dir: backupParent, company: 'alpha' });

  // A backup whose manifest is broken is still not a safe place.
  await writeFile(join(backupParent, 'before-update', 'manifest.json'), '{broken', { mode: 0o600 });
  await expectCode('OUTPUT_BACKUP_UNKNOWN', { dir: backupParent, company: 'alpha' });
  await expectCode('OUTPUT_BACKUP_UNKNOWN', {
    dir: join(backupParent, 'before-update', 'ledgers'), company: 'alpha',
  });

  // An unfinished backup has only its state file.
  await rm(join(backupParent, 'before-update', 'manifest.json'));
  await writeFile(join(backupParent, 'before-update', 'backup-state.json'), '{}', { mode: 0o600 });
  await expectCode('OUTPUT_BACKUP_PARENT', { dir: backupParent, company: 'alpha' });
  await expectCode('OUTPUT_IN_BACKUP', {
    dir: join(backupParent, 'before-update', 'ledgers'), company: 'alpha',
  });

  // The automatic names are reserved, so a manual ledger is never pruned.
  const reserved = autoName(Date.parse('2026-12-31T00:00:00Z'));
  for (const name of [reserved, `.${reserved}.tmp-0123456789abcdef`]) {
    await assert.rejects(() => exportAccessLedger({
      source, out: join(base, name), company: 'alpha',
    }), (error) => error.code === 'OUTPUT_NAME_RESERVED');
  }

  const realDir = join(base, 'real-ledgers');
  await mkdir(realDir, { mode: 0o700 });
  const linkDir = join(base, 'link-ledgers');
  await symlink(realDir, linkDir);
  await expectCode('LEDGER_DIR_SYMLINK', { dir: linkDir, company: 'alpha' });

  const loop = join(base, 'loop');
  await symlink(loop, loop);
  await expectCode('OUTPUT_LINK_LOOP', { dir: loop, company: 'alpha' });
  await expectCode('OUTPUT_LINK_LOOP', { dir: join(loop, 'ledgers'), company: 'alpha' });

  const linkedParent = join(base, 'linked-data');
  await symlink(source, linkedParent);
  await expectCode('OUTPUT_IN_SOURCE', { dir: join(linkedParent, 'ledgers'), company: 'alpha' });

  const notDir = join(base, 'not-a-dir');
  await writeFile(notDir, 'file', { mode: 0o600 });
  await expectCode('LEDGER_DIR_INVALID', { dir: notDir, company: 'alpha' });

  const openDir = join(base, 'open-dir');
  await mkdir(openDir, { mode: 0o700 });
  await chmod(openDir, 0o755);
  await expectCode('LEDGER_DIR_PERMISSIONS', { dir: openDir, company: 'alpha' });
  await chmod(openDir, 0o700);

  const mismatchDir = join(base, 'other-company');
  await mkdir(mismatchDir, { mode: 0o700 });
  const otherLedger = rehashLedger(baseLedger, Date.parse('2026-12-31T00:00:00Z'), 'beta');
  const otherPath = await writeAutoFile(mismatchDir, autoName(Date.parse('2026-12-31T00:00:00Z')), otherLedger);
  await expectCode('LEDGER_COMPANY_MISMATCH', { dir: mismatchDir, company: 'alpha' });
  // One foreign ledger is enough, even when the newest one is ours.
  const ownNewer = autoName(Date.parse('2026-12-31T02:00:00Z'));
  await writeAutoFile(mismatchDir, ownNewer,
    rehashLedger(baseLedger, Date.parse('2026-12-31T02:00:00Z'), 'alpha'));
  await expectCode('LEDGER_COMPANY_MISMATCH', { dir: mismatchDir, company: 'alpha' });
  await rm(join(mismatchDir, ownNewer));
  // A broken newer file must not hide whose folder this is.
  const brokenNewer = autoName(Date.parse('2026-12-31T01:00:00Z'));
  await writeFile(join(mismatchDir, brokenNewer), '{broken', { mode: 0o600 });
  await expectCode('LEDGER_COMPANY_MISMATCH', { dir: mismatchDir, company: 'alpha' });
  await rm(join(mismatchDir, brokenNewer));
  const before = await readFile(otherPath, 'utf8');
  const logs = [];
  const handle = startAccessLedgerExports({
    db: app.db, dir: mismatchDir, source, company: 'alpha',
    intervalMs: 20, retryMs: 20, log: (line) => logs.push(line),
  });
  try {
    await waitFor(() => logs.length >= 1, 3000, 'company mismatch was not logged');
    assert.equal(JSON.parse(logs[0]).code, 'LEDGER_COMPANY_MISMATCH');
    assert.deepEqual((await readdir(mismatchDir)).sort(), [autoName(Date.parse('2026-12-31T00:00:00Z'))]);
    assert.equal(await readFile(otherPath, 'utf8'), before);
  } finally {
    await handle.stop();
  }
});

test('automatic ledger pruning keeps the newest 12 and one per JST day for 30 days', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  await mkdir(dir, { mode: 0o700 });
  const app = await start({ company: { id: 'alpha', mode: 'demo' } });
  t.after(() => app.mf.dispose());
  const current = Date.parse('2026-12-31T12:00:00.000Z');
  const baseLedger = await buildAccessLedger(app.db, { company: 'alpha', now: current });
  const jstDayStart = (ms) => Math.floor((ms + 9 * HOUR) / DAY) * DAY - 9 * HOUR;
  const todayStart = jstDayStart(current);
  const created = new Set();
  const write = async (ms, company = 'alpha') => {
    const name = autoName(ms);
    await writeAutoFile(dir, name, rehashLedger(baseLedger, ms, company));
    created.add(name);
    return name;
  };

  const recent = [];
  for (let index = 0; index < 20; index += 1) {
    recent.push(await write(current - (index + 1) * MINUTE));
  }
  const daily = new Map();
  for (let offset = 1; offset <= 40; offset += 1) {
    daily.set(offset, await write(todayStart - offset * DAY + 12 * HOUR));
  }
  const earlierSameDay = await write(todayStart - 5 * DAY + 6 * HOUR);

  const manual = 'before-restore.json';
  await writeAutoFile(dir, manual, rehashLedger(baseLedger, current - 1000, 'alpha'));
  const brokenName = 'auto-20200101T000000000Z.json';
  await writeFile(join(dir, brokenName), '{broken', { mode: 0o600 });
  const renamed = autoName(Date.parse('2020-01-02T00:00:00Z'));
  await writeAutoFile(dir, renamed, rehashLedger(baseLedger, Date.parse('2020-01-04T00:00:00Z'), 'alpha'));
  const target = join(dir, 'manual-target.json');
  await writeAutoFile(dir, 'manual-target.json', rehashLedger(baseLedger, current - 2000, 'alpha'));
  const symlinkName = 'auto-20200103T000000000Z.json';
  await symlink(target, join(dir, symlinkName));

  const logs = [];
  const handle = startAccessLedgerExports({
    db: app.db, dir, source, company: 'alpha',
    intervalMs: 600000, retryMs: 600000, now: () => current,
    log: (line) => logs.push(line),
  });
  const currentName = autoName(current);
  await waitFor(() => readFile(join(dir, currentName), 'utf8').then(() => true, () => false), 5000,
    () => `new ledger not written: ${logs.join('\n')}`);
  await handle.stop();

  const names = new Set(await readdir(dir));
  assert.ok(names.has(currentName));
  const keepRecent = recent.slice(0, 11);
  const deleteRecent = recent.slice(11);
  for (const name of keepRecent) assert.ok(names.has(name), `kept recent ${name}`);
  for (const name of deleteRecent) assert.equal(names.has(name), false, `deleted recent ${name}`);
  for (let offset = 1; offset <= 29; offset += 1) {
    assert.ok(names.has(daily.get(offset)), `kept day -${offset}`);
  }
  for (let offset = 30; offset <= 40; offset += 1) {
    assert.equal(names.has(daily.get(offset)), false, `deleted day -${offset}`);
  }
  assert.equal(names.has(earlierSameDay), false);
  assert.ok(names.has(manual));
  assert.ok(names.has(brokenName));
  assert.ok(names.has(renamed), 'a ledger whose name and time differ is not ours to remove');
  assert.ok(names.has(symlinkName));
  assert.equal((await lstat(join(dir, symlinkName))).isSymbolicLink(), true);
  assert.ok(names.has('manual-target.json'));
  await lstat(join(dir, manual));
  await lstat(target);

  // Rolling the clock back keeps the freshly written file even when newer files exist.
  const backDir = join(base, 'clock-back');
  await mkdir(backDir, { mode: 0o700 });
  const backNow = Date.parse('2026-12-30T00:00:00.000Z');
  const freshName = autoName(backNow);
  await writeAutoFile(backDir, freshName, rehashLedger(baseLedger, backNow, 'alpha'));
  for (let index = 1; index <= 12; index += 1) {
    const ms = backNow + index * HOUR;
    await writeAutoFile(backDir, autoName(ms), rehashLedger(baseLedger, ms, 'alpha'));
  }
  const pruned = await pruneAutoAccessLedgers({
    dir: backDir, company: 'alpha', currentName: freshName, now: backNow + 12 * HOUR,
  });
  assert.equal(pruned.failures.length, 0);
  assert.ok(await lstat(join(backDir, freshName)));
  assert.equal((await listAutoFiles(backDir)).length, 13);

  const foreign = Date.parse('2020-01-02T00:00:00Z');
  await writeAutoFile(backDir, autoName(foreign), rehashLedger(baseLedger, foreign, 'beta'));
  await pruneAutoAccessLedgers({ dir: backDir, company: 'alpha', now: backNow + 12 * HOUR });
  await lstat(join(backDir, autoName(foreign)));

  // Ledgers dated after the current clock neither push out the real newest ones nor get removed.
  const aheadDir = join(base, 'clock-ahead');
  await mkdir(aheadDir, { mode: 0o700 });
  const kept = [];
  for (let index = 0; index < 14; index += 1) {
    const ms = backNow + 5 * HOUR - index * MINUTE;
    await writeAutoFile(aheadDir, autoName(ms), rehashLedger(baseLedger, ms, 'alpha'));
    if (index < 12) kept.push(autoName(ms));
    const later = backNow + 400 * DAY + index * MINUTE;
    await writeAutoFile(aheadDir, autoName(later), rehashLedger(baseLedger, later, 'alpha'));
    kept.push(autoName(later));
  }
  await pruneAutoAccessLedgers({ dir: aheadDir, company: 'alpha', now: backNow + 5 * HOUR });
  assert.deepEqual((await listAutoFiles(aheadDir)).map((file) => file.name), kept.sort());
});

test('the automatic ledger excludes names, emails, ticket text, reasons and secrets', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'data');
  const dir = join(base, 'ledgers');
  await mkdir(source, { mode: 0o700 });
  const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
  const marker = 'AUTO-LEDGER-MARKER-' + randomUUID();
  const digest = digestOf('alpha', monitorKey);
  const app = await start({ company: {
    id: 'alpha', mode: 'demo', monitor: { keys: [{ digest, expiresAt: Date.now() + DAY }] },
    scheduler: { keys: [{
      digest: digestOf('alpha', 'surf_job_v1_' + randomBytes(32).toString('hex')),
      expiresAt: Date.now() + DAY,
    }] },
  } });
  t.after(() => app.mf.dispose());
  const ticketId = 'c0000000-0000-4000-8000-000000000001';
  await app.db.batch([
    app.db.prepare("UPDATE users SET name = ?, email = ? WHERE id = 'admin'")
      .bind(`${marker}-NAME`, `${marker}-email@example.test`),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES (?,?, 'agent', 'public', ?, ?)`)
      .bind(randomUUID(), ticketId, `${marker}-REPLY`, new Date().toISOString()),
    app.db.prepare(`UPDATE tickets SET title = ?, description = ? WHERE id = ?`)
      .bind(`${marker}-TITLE`, `${marker}-BODY`, ticketId),
  ]);
  const cookie = await login(app.url.origin, 'admin');
  const token = cookie.split('=')[1];
  const used = await fetch(app.url.origin + '/api/v1/monitoring/status', {
    headers: { authorization: 'Bearer ' + monitorKey, 'x-surf-runner-company': 'alpha' },
  });
  assert.equal(used.status, 200, 'the key is really configured');
  const handle = startAccessLedgerExports({
    db: app.db, dir, source, company: 'alpha',
    intervalMs: 600000, retryMs: 600000,
    log: () => {},
  });
  try {
    await waitFor(async () => (await listAutoFiles(dir)).length === 1, 5000, 'ledger not written');
  } finally {
    await handle.stop();
  }
  const [file] = await listAutoFiles(dir);
  const text = await readFile(file.path, 'utf8');
  for (const value of [
    marker, `${marker}-NAME`, `${marker}-email@example.test`, `${marker}-REPLY`,
    `${marker}-TITLE`, `${marker}-BODY`, token, monitorKey, digest,
  ]) {
    assert.equal(text.includes(value), false, `ledger contains ${value}`);
  }
  assert.equal(/"(?:name|email|title|description|body|reason)"\s*:/.test(text), false);
  assert.equal(text.includes('surf_mon_v1_'), false);
});

test('monitor rules, sample, template and startup ledger settings agree', async (t) => {
  // Access ledger rule boundaries, null handling, clock going back and recovery.
  const T0 = Date.parse('2026-12-27T00:00:00.000Z');
  const iso = (ms) => new Date(ms).toISOString();
  const status = (nowMs, lastExportedAt, tasksAt = nowMs) => ({
    schemaVersion: 1,
    now: iso(nowMs),
    scheduled: {
      tasks: Object.fromEntries(['sla-alerts', 'automation', 'draflow', 'schedules',
        'absences', 'monthly-report', 'deliveries', 'retention'].map((task) => [
        task, { lastSucceededAt: iso(tasksAt) },
      ])),
      keyExpiresAt: nowMs + 30 * DAY,
    },
    monitorKeyExpiresAt: nowMs + 30 * DAY,
    errors: { windowSeconds: 300, count: 0 },
    deliveries: { oldestDueAt: null, dueCount: 0, failedLastHour: 0 },
    workJobs: { oldestDueAt: null, dueCount: 0, attention: 0 },
    integrations: { oldestWaitingAt: null, waitingCount: 0, attention: 0 },
    accessLedger: { lastExportedAt },
    retention: {
      deletion: 'off', clockBlockedAt: null, lastDeletedAt: null, lastFailedAt: null,
      pendingFiles: 0, oldestPendingFileAt: null, restorePending: false,
    },
  });
  let state = createInitialState({ url: 'http://127.0.0.1:8794', company: 'alpha' });
  let minute = 0;
  const step = (lastExportedAt) => {
    const now = T0 + (minute += 1) * MINUTE;
    const result = evaluateMonitor({
      state, now: iso(now), health: true, statusChecked: true, keyMode: true,
      status: status(now, lastExportedAt === null ? null : iso(now + lastExportedAt)),
    });
    state = result.notification ? confirmNotification(result.state, iso(now)) : result.state;
    return statusEvents(result.notification?.events);
  };
  const recover = () => {
    const seen = [];
    for (let index = 0; index < THRESHOLDS.recoveryChecks; index += 1) seen.push(...step(0));
    assert.deepEqual(seen, ['access-ledger:recovery']);
  };
  assert.deepEqual(step(null), ['access-ledger:anomaly'], 'null is abnormal from the first check');
  recover();
  assert.deepEqual(step(-THRESHOLDS.accessLedgerMaxAgeMs + 1), []);
  assert.deepEqual(step(-THRESHOLDS.accessLedgerMaxAgeMs), ['access-ledger:anomaly']);
  recover();
  assert.deepEqual(step(THRESHOLDS.accessLedgerAheadMs - 1), []);
  assert.deepEqual(step(THRESHOLDS.accessLedgerAheadMs), ['access-ledger:anomaly'], 'the clock went back');
  recover();

  const template = JSON.parse(await readFile(
    join(root, 'docs/examples/zabbix/surf-template.json'), 'utf8',
  ));
  const items = template.zabbix_export.templates[0].items;
  assert.ok(items.some((item) => item.key === 'surf.status.access_ledger.elapsed'));
  assert.ok(items.some((item) => item.key === 'surf.status.access_ledger.never'));
  assert.ok(template.zabbix_export.templates[0].macros.some((macro) =>
    macro.macro === '{$SURF.ACCESS.LEDGER.MAX.AGE}' && macro.value === '900'));
  const docs = await readFile(join(root, 'docs/monitoring.md'), 'utf8');
  assert.match(docs, /^### 権限の控えの書き出し$/m);
  assert.match(docs, /accessLedger\.lastExportedAt/);
  assert.match(docs, /`accessLedgerMaxAgeMs` \| `900000`/);

  // Startup rejects invalid intervals before creating persistence.
  const base = await temporary(t);
  for (const value of ['999', '600001', '1500.5', 'abc', '']) {
    const persist = join(base, `bad-${value.replace('.', '_')}`);
    const result = runCommand(process.execPath, [startScript], cleanEnv({
      SURF_ENVIRONMENT: 'development',
      SURF_PORT: '0',
      SURF_PERSIST: persist,
      SURF_LEDGER_DIR: join(base, 'ledgers-bad'),
      SURF_LEDGER_INTERVAL_MS: value,
    }), 15000);
    assert.equal(result.status, 1, `${value}: ${result.stderr}`);
    assert.match(result.stderr, /SURF_LEDGER_INTERVAL_MS/);
    await assert.rejects(lstat(persist));
  }

  // Default path from SURF_PERSIST, startup display and ledger display.
  const devPersist = join(base, 'dev-data');
  const devLedgerDir = `${devPersist}-ledgers`;
  const dev = await spawnStart(t, cleanEnv({
    SURF_ENVIRONMENT: 'development',
    SURF_PORT: '0',
    SURF_PERSIST: devPersist,
    SURF_OPERATIONS_RUNNER: 'off',
  }));
  assert.match(dev.output.stdout, new RegExp(`権限の控え\\s+\\|\\s+${devLedgerDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+\\|\\s+300000ms`));
  assert.equal(dev.output.stdout.includes('別のディスク'), false);
  await waitFor(async () => (await listAutoFiles(devLedgerDir)).length >= 1, 5000,
    'default automatic ledger file was not written');
  assert.equal((await lstat(devLedgerDir)).mode & 0o777, 0o700);
  assert.equal((await stopStart(dev)).code, 0);

  // A folder that cannot be read right now does not stop the server; the failure is logged.
  // A trailing slash in the data path still puts the ledgers beside the data.
  const lockedPersist = join(base, 'locked-data');
  const lockedDir = `${lockedPersist}-ledgers`;
  await mkdir(lockedDir, { mode: 0o000 });
  const locked = await spawnStart(t, cleanEnv({
    SURF_ENVIRONMENT: 'development',
    SURF_PORT: '0',
    SURF_PERSIST: lockedPersist + '/',
    SURF_LEDGER_INTERVAL_MS: '1000',
    SURF_OPERATIONS_RUNNER: 'off',
  }));
  try {
    await waitFor(() => /"code":"EACCES"/.test(locked.output.stderr), 5000, 'failure was not logged');
  } finally {
    await chmod(lockedDir, 0o700);
  }
  await waitFor(async () => (await listAutoFiles(lockedDir)).length >= 1, 5000,
    'ledger was not written after the folder became usable');
  assert.equal((await stopStart(locked)).code, 0);

  // A stop during the first export still ends cleanly and never announces the server.
  const stopEarly = async (name, waitMs, method = 'open', part = '.json.tmp-') => {
    const early = captureChild(t, spawn(process.execPath, [startScript], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      env: cleanEnv({
        SURF_ENVIRONMENT: 'development', SURF_PORT: '0', SURF_PERSIST: join(base, name),
        SURF_OPERATIONS_RUNNER: 'off', NODE_OPTIONS: `--import=${new URL('data:text/javascript,'
          + encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
            const original = fs.promises.${method};
            fs.promises.${method} = async (path, ...rest) => {
              if (String(path).includes('${part}')) {
                console.error('EXPORT-WAITING');
                await new Promise((done) => setTimeout(done, ${waitMs}));
              }
              return original(path, ...rest);
            };
            syncBuiltinESMExports();`)).href}`,
      }),
    }));
    await waitFor(() => early.output.stderr.includes('EXPORT-WAITING'), 30000,
      () => `no first export: ${early.output.stdout} ${early.output.stderr}`);
    early.child.kill('SIGTERM');
    const exit = await Promise.race([early.exitPromise, delay(20000)]);
    assert.equal(early.output.stdout.includes('SURF ITSM'), false);
    const dir = join(base, `${name}-ledgers`);
    return { exit, output: early.output, files: await listAutoFiles(dir), names: await readdir(dir) };
  };
  const [finished, givenUp, unread, unnamed] = await Promise.all([
    stopEarly('early-data', 1500), stopEarly('stuck-data', 60000),
    stopEarly('unread-data', 60000, 'readFile'),
    stopEarly('unnamed-data', 60000, 'rename'),
  ]);
  assert.equal(finished.exit?.code, 0, finished.output.stderr);
  assert.equal(finished.files.length, 1, 'the running export was finished before the stop');
  // An export that does not end is given up, reported, and leaves no file that looks valid.
  for (const result of [givenUp, unread, unnamed]) {
    assert.equal(result.exit?.code, 1, result.output.stderr);
    assert.match(result.output.stderr, /"code":"LEDGER_STOP_TIMEOUT"/);
    assert.deepEqual(result.names.filter((name) => AUTO_LEDGER_PATTERN.test(name)), []);
  }

  // An empty data path is a mistake, not the current folder.
  const empty = runCommand(process.execPath, [startScript], cleanEnv({
    SURF_ENVIRONMENT: 'development', SURF_PORT: '0', SURF_PERSIST: '',
  }), 15000);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /SURF_PERSIST/);

  // Forbidden startup locations refuse before creating persistence.
  const forbiddenPersist = join(base, 'forbidden-data');
  const forbidden = runCommand(process.execPath, [startScript], cleanEnv({
    SURF_ENVIRONMENT: 'development',
    SURF_PORT: '0',
    SURF_PERSIST: forbiddenPersist,
    SURF_LEDGER_DIR: join(forbiddenPersist, 'ledgers'),
    SURF_OPERATIONS_RUNNER: 'off',
  }), 15000);
  assert.equal(forbidden.status, 1, forbidden.stderr);
  assert.equal(forbidden.stdout, '');
  assert.match(forbidden.stderr, /データの中/);
  await assert.rejects(lstat(forbiddenPersist));

  // Production warns when source and ledger directory share a device but still starts.
  const prodPersist = join(base, 'prod-data');
  const prodLedgerDir = join(base, 'prod-ledgers');
  const prod = await spawnStart(t, cleanEnv({
    SURF_COMPANY_ID: 'alpha',
    SURF_COMPANY_MODE: 'locked',
    SURF_PORT: '0',
    SURF_PERSIST: prodPersist,
    SURF_LEDGER_DIR: prodLedgerDir,
    SURF_OPERATIONS_RUNNER: 'off',
  }));
  assert.match(prod.output.stdout, /権限の控え/);
  assert.match(prod.output.stdout, /別のディスク/);
  assert.equal((await stopStart(prod)).code, 0);
});

test('company crash recovery uses only the automatic ledger with actual commands', { timeout: 240000 }, async (t) => {
  const base = await temporary(t, 'surf-auto-ledger-e2e-');
  const source = join(base, 'source');
  const backup = join(base, 'backup');
  const ledgers = join(base, 'ledgers');
  const restored = join(base, 'restored');
  const restoredLedgers = join(base, 'restored-ledgers');
  const company = 'alpha';
  const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
  const schedulerKey = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 30 * DAY;
  const companySettings = {
    SURF_COMPANY_ID: company,
    SURF_COMPANY_MODE: 'demo',
    SURF_SCHEDULER: JSON.stringify({ keys: [{ digest: digestOf(company, schedulerKey), expiresAt }] }),
    SURF_MONITOR: JSON.stringify({ keys: [{ digest: digestOf(company, monitorKey), expiresAt }] }),
    SURF_OPERATIONS_RUNNER: 'off',
  };
  const envFor = (persist, ledgerDir) => cleanEnv({
    SURF_ENVIRONMENT: 'development',
    ...companySettings,
    SURF_PORT: '0',
    SURF_PERSIST: persist,
    SURF_LEDGER_DIR: ledgerDir,
    SURF_LEDGER_INTERVAL_MS: '1000',
  });
  const statusCall = async (origin) => {
    const response = await fetch(origin + '/api/v1/monitoring/status', {
      headers: {
        authorization: 'Bearer ' + monitorKey,
        'x-surf-runner-company': company,
      },
    });
    assert.equal(response.status, 200);
    return response.json();
  };

  const ticketId = 'c0000000-0000-4000-8000-000000000001';
  const marker = 'AUTO-E2E-' + randomUUID();
  let first = await spawnStart(t, envFor(source, ledgers));
  let admin = await login(first.origin, 'admin');
  const createUser = await callApi(first.origin, admin, 'users', {
    method: 'POST',
    body: {
      name: marker + ' user', email: marker.toLowerCase() + '@example.test',
      department: '総務', role: 'requester', groupIds: ['helpdesk'],
    },
  });
  const createdUser = await createUser.json();
  assert.equal(createUser.status, 201, JSON.stringify(createdUser));
  const revokeUserId = createdUser.targetId;
  const requester = await login(first.origin, 'requester');
  const createdTicket = await callApi(first.origin, requester, 'tickets', {
    method: 'POST',
    body: {
      title: marker + ' ticket', description: marker + ' description',
      category: 'other', impact: 2, urgency: 2,
    },
  });
  const ticketBody = await createdTicket.json();
  assert.ok([200, 201].includes(createdTicket.status), JSON.stringify(ticketBody));
  const labelTarget = ticketBody.targetId ?? ticketId;
  const agent = await login(first.origin, 'agent');
  let detail = await (await callApi(first.origin, agent, 'tickets/' + labelTarget)).json();
  const labelName = 'LBL-' + randomUUID().slice(0, 8);
  const createdLabel = await callApi(first.origin, agent, 'desk/labels', {
    method: 'POST', body: { name: labelName, color: '#467DB0' },
  });
  const labelBody = await createdLabel.json();
  assert.ok([200, 201].includes(createdLabel.status), JSON.stringify(labelBody));
  const labelId = labelBody.label?.id ?? labelBody.id;
  assert.ok(labelId);
  const added = await callApi(first.origin, agent, 'tickets/' + labelTarget + '/labels', {
    method: 'PATCH', body: { version: detail.ticket.version, labelIds: [labelId] },
  });
  assert.equal(added.status, 200, await added.clone().text());
  const initialStatus = await waitFor(async () => {
    const current = await statusCall(first.origin);
    return current.accessLedger.lastExportedAt ? current : null;
  }, 10000, 'initial automatic ledger did not update status');
  const oldExportedAt = initialStatus.accessLedger.lastExportedAt;

  // This session goes into the backup.
  assert.equal((await callApi(first.origin, requester, 'me')).status, 200);
  assert.equal((await stopStart(first)).code, 0);
  first = null;

  const backupResult = runCommand(process.execPath, [backupScript, 'create',
    '--source', source, '--out', backup]);
  assert.equal(backupResult.status, 0, backupResult.stderr + backupResult.stdout);
  const manifest = JSON.parse(await readFile(join(backup, 'manifest.json'), 'utf8'));

  const second = await spawnStart(t, envFor(source, ledgers));
  admin = await login(second.origin, 'admin');
  const deactivated = await callApi(second.origin, admin, 'users/' + revokeUserId, {
    method: 'PATCH', body: { active: false },
  });
  assert.equal(deactivated.status, 200, await deactivated.clone().text());
  const agentSecond = await login(second.origin, 'agent');
  detail = await (await callApi(second.origin, agentSecond, 'tickets/' + labelTarget)).json();
  const removed = await callApi(second.origin, agentSecond, 'tickets/' + labelTarget + '/labels', {
    method: 'PATCH', body: { version: detail.ticket.version, labelIds: [] },
  });
  assert.equal(removed.status, 200, await removed.clone().text());
  const oldRequesterCookie = await login(second.origin, 'requester');
  const meBefore = await callApi(second.origin, oldRequesterCookie, 'me');
  assert.equal(meBefore.status, 200);
  const createdAfterBackup = Date.parse(manifest.created_at);

  const ledgerFile = await waitFor(async () => {
    const files = await listAutoFiles(ledgers);
    for (const file of files.reverse()) {
      if (Date.parse(file.raw.created_at) < createdAfterBackup) continue;
      const user = file.raw.tables.users.rows.find((row) => row.id === revokeUserId);
      if (!user || Number(user.active) !== 0) continue;
      const links = file.raw.remaining_ids.deleted.ticket_label_links.rows;
      if (links.some((row) => row.ticket_id === labelTarget && row.label_id === labelId)) continue;
      return file.path;
    }
    return null;
  }, 15000, async () => {
    const files = await listAutoFiles(ledgers);
    return `no automatic ledger with changes: ${JSON.stringify(files.map((file) => ({
      name: file.name, created_at: file.raw.created_at,
    })))}`;
  });
  assert.ok(Date.parse(JSON.parse(await readFile(ledgerFile, 'utf8')).created_at) >= createdAfterBackup);

  await stopStart(second, 'SIGKILL', 5000);
  const sqliteFiles = (await recursiveFiles(join(source, 'd1'), '.sqlite'));
  assert.ok(sqliteFiles.length > 0, 'sqlite files');
  for (const file of sqliteFiles) {
    await writeFile(file, Buffer.alloc(8192, 0xff));
    for (const suffix of ['-wal', '-shm']) {
      await writeFile(file + suffix, Buffer.alloc(4096, 0xff)).catch(() => {});
    }
    let unreadable = false;
    let db;
    try {
      db = new DatabaseSync(file);
      db.prepare('SELECT count(*) FROM users').get();
    } catch {
      unreadable = true;
    } finally {
      try { db?.close(); } catch { /* ignored */ }
    }
    assert.equal(unreadable, true, `sqlite remained readable: ${file}`);
  }

  const restoreResult = runCommand(process.execPath, [restoreScript,
    '--backup', backup, '--target', restored]);
  assert.equal(restoreResult.status, 0, restoreResult.stderr + restoreResult.stdout);
  const restoredSessions = async () => {
    for (const file of await recursiveFiles(join(restored, 'data', 'd1'), '.sqlite')) {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='local_sessions'").get()) continue;
        return db.prepare('SELECT count(*) AS n FROM local_sessions').get().n;
      } finally {
        db.close();
      }
    }
    throw new Error('restored session table not found');
  };
  assert.ok(await restoredSessions() > 0, 'the backup carries sessions');
  const accessEnv = cleanEnv({ SURF_ENVIRONMENT: 'development', SURF_COMPANY_ID: company });
  const planResult = runCommand(process.execPath, [restoreAccessScript, 'plan',
    '--data', join(restored, 'data'), '--ledger', ledgerFile, '--actor', 'admin'], accessEnv);
  assert.equal(planResult.status, 0, planResult.stderr + planResult.stdout);
  const plan = JSON.parse(planResult.stdout);
  assert.equal(plan.company, company);
  assert.ok(plan.counts.users_deactivated >= 1);
  assert.ok(plan.counts.deleted_rows.ticket_label_links >= 1);
  assert.ok(plan.target_ids.deactivate_users.includes(revokeUserId));
  assert.ok(plan.counts.users_updated >= 0);
  const applyResult = runCommand(process.execPath, [restoreAccessScript, 'apply',
    '--data', join(restored, 'data'), '--ledger', ledgerFile, '--actor', 'admin',
    '--confirm', plan.plan_sha256], accessEnv);
  assert.equal(applyResult.status, 0, applyResult.stderr + applyResult.stdout);
  const applied = JSON.parse(applyResult.stdout);
  assert.equal(applied.ok, true);
  assert.equal(await restoredSessions(), 0, 'apply ends every earlier session');

  const restoredSession = await spawnStart(t, envFor(join(restored, 'data'), restoredLedgers));
  const restoredStart = Date.now();
  const revokedLogin = await callApi(restoredSession.origin, null, 'local/login', {
    method: 'POST', body: { persona: revokeUserId },
  });
  assert.equal(revokedLogin.status, 401);
  const staleCookie = await callApi(restoredSession.origin, oldRequesterCookie, 'me');
  assert.equal(staleCookie.status, 401);
  const backedUpCookie = await callApi(restoredSession.origin, requester, 'me');
  assert.equal(backedUpCookie.status, 401);
  const restoredAgent = await login(restoredSession.origin, 'agent');
  const restoredDetail = await callApi(restoredSession.origin, restoredAgent, 'tickets/' + labelTarget);
  assert.equal(restoredDetail.status, 200);
  const restoredTicket = await restoredDetail.json();
  const restoredLabels = (restoredTicket.ticket.labels ?? []).map((label) => label.id ?? label.label_id);
  assert.equal(restoredLabels.includes(labelId), false, 'deleted label link is visible');
  const restoredStatus = await waitFor(async () => {
    const current = await statusCall(restoredSession.origin);
    return current.accessLedger.lastExportedAt
      && Date.parse(current.accessLedger.lastExportedAt) > Date.parse(oldExportedAt)
      && Date.parse(current.accessLedger.lastExportedAt) >= restoredStart - 5000
      ? current : null;
  }, 10000, async () => `restored status did not renew: ${JSON.stringify(await statusCall(restoredSession.origin))}`);
  assert.ok(Date.parse(restoredStatus.accessLedger.lastExportedAt) > Date.parse(oldExportedAt));
  await waitFor(async () => (await listAutoFiles(restoredLedgers)).length >= 1, 5000,
    'restored startup did not write a ledger');
  assert.equal((await stopStart(restoredSession)).code, 0);
});
