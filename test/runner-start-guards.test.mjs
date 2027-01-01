import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import {
  chmod, mkdir, mkdtemp, readdir, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const runnerScript = join(root, 'local/delivery-runner.mjs');
const startScript = join(root, 'local/start.mjs');
const DAY = 86_400_000;

function cleanEnv(extra = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    ...extra,
  };
}

async function tempDir(t, prefix = 'surf-runner-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

function startRunner(args, env = {}) {
  const child = spawn(process.execPath, [runnerScript, ...args], {
    cwd: root,
    env: cleanEnv({ SURF_ENVIRONMENT: 'development', SURF_COMPANY_ID: 'alpha', ...env }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  state.exited = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({
      code, signal, stdout: state.stdout, stderr: state.stderr,
    }));
  });
  return state;
}

function waitForText(state, pattern, label) {
  if (pattern.test(state.stdout)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`${label} timed out: ${state.stderr.slice(-500)}`));
    }, 30000);
    timer.unref?.();
    const onData = () => {
      if (pattern.test(state.stdout)) {
        cleanup();
        resolve();
      }
    };
    const onClose = (code, signal) => {
      cleanup();
      reject(new Error(`${label} exited early (${code}/${signal}): ${state.stderr.slice(-500)}`));
    };
    function cleanup() {
      clearTimeout(timer);
      state.child.stdout.off('data', onData);
      state.child.off('close', onClose);
    }
    state.child.stdout.on('data', onData);
    state.child.on('close', onClose);
  });
}

const successResponse = (path) => path === '/api/v1/local/login'
  ? { status: 200, headers: { 'set-cookie': 'surf_session_alpha=demo; Path=/' }, body: {} }
  : { status: 200, body: {} };

test('delivery runner validates options, reports failures and stops cleanly on signals', async (t) => {
  const dir = await tempDir(t);
  let handler = async ({ path }) => successResponse(path);
  const requests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const entry = { path: request.url, method: request.method, headers: request.headers, body };
    requests.push(entry);
    try {
      const result = await handler(entry);
      response.writeHead(result.status ?? 200, {
        'content-type': 'application/json', ...(result.headers ?? {}),
      });
      response.end(JSON.stringify(result.body ?? {}));
    } catch {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ code: 'TEST_ERROR' }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const active = new Set();
  async function run(args, env = {}) {
    const state = startRunner(args, env);
    active.add(state);
    try {
      return await state.exited;
    } finally {
      active.delete(state);
    }
  }
  function reset(next = successResponse) {
    handler = async (entry) => next(entry.path, entry);
    requests.length = 0;
  }
  try {
    reset();
    let result = await run(['bad', 'value', '--url', base, '--once']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /不明な引数です: bad/);
    assert.equal(requests.length, 0);

    reset();
    result = await run(['--url']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /url の値がありません。/);
    assert.doesNotMatch(result.stderr, /TypeError/);
    assert.equal(requests.length, 0);

    reset();
    result = await run(['--url', base, '--once'], { SURF_SCHEDULER_KEY_FILE: '' });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SURF_SCHEDULER_KEY_FILE を指定してください。/);
    assert.doesNotMatch(result.stderr, /読み取れません/);
    assert.equal(requests.length, 0);

    reset();
    result = await run(['--url', base, '--once'], {
      SURF_SCHEDULER_KEY_FILE: join(dir, 'missing.key'),
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SURF_SCHEDULER_KEY_FILE の鍵ファイルを読み取れません。/);
    assert.equal(requests.length, 0);

    const keyDir = join(dir, 'key-dir');
    await mkdir(keyDir, { mode: 0o700 });
    await chmod(keyDir, 0o700);
    reset();
    result = await run(['--url', base, '--once'], { SURF_SCHEDULER_KEY_FILE: keyDir });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /SURF_SCHEDULER_KEY_FILE は通常ファイルにしてください。/);
    assert.equal(requests.length, 0);

    reset((path) => path === '/api/v1/local/login'
      ? { status: 403, body: { code: 'FORBIDDEN' } }
      : { status: 200, body: {} });
    result = await run(['--url', base, '--once']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /ログインできません \(403\)/);
    assert.doesNotMatch(result.stderr, /Cookie/);
    assert.deepEqual(requests.map((entry) => entry.path), ['/api/v1/local/login']);

    reset((path) => path === '/api/v1/local/login'
      ? { status: 200, body: {} }
      : { status: 200, body: {} });
    result = await run(['--url', base, '--once']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /ローカルセッション Cookie を取得できませんでした。/);
    assert.equal(requests.length, 1);

    reset((path) => {
      if (path === '/api/v1/sla/alerts/scan') {
        return { status: 403, body: { code: 'FORBIDDEN', message: 'denied' } };
      }
      return successResponse(path);
    });
    result = await run(['--url', base, '--once']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /\/api\/v1\/sla\/alerts\/scan: 403 FORBIDDEN denied/);
    assert.doesNotMatch(result.stderr, /"correlationId"/);
    assert.deepEqual(requests.map((entry) => entry.path),
      ['/api/v1/local/login', '/api/v1/sla/alerts/scan']);

    const schedulerKeyFile = join(dir, 'scheduler-key.txt');
    await writeFile(schedulerKeyFile, 'surf_job_v1_' + randomBytes(32).toString('hex'), { mode: 0o600 });
    await chmod(schedulerKeyFile, 0o600);
    reset((path) => path === '/api/v1/scheduled/sla-alerts'
      ? { status: 403, body: { code: 'FORBIDDEN', message: 'denied' } }
      : { status: 200, body: {} });
    result = await run(['--url', base, '--once'], { SURF_SCHEDULER_KEY_FILE: schedulerKeyFile });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /\/api\/v1\/scheduled\/sla-alerts: 403 FORBIDDEN denied/);
    assert.doesNotMatch(result.stderr, /"error":/);
    assert.deepEqual(requests.map((entry) => entry.path), ['/api/v1/scheduled/sla-alerts']);

    reset((path) => path === '/api/v1/retention/scan'
      ? {
        status: 200,
        body: { operationId: 'operation-1', counts: { audit: null, ticket: { counted: 2, deleted: 1 } } },
      }
      : successResponse(path));
    result = await run(['--url', base, '--once']);
    assert.equal(result.code, 0, result.stderr);
    const summaries = result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const retention = summaries.find((entry) => entry.retention);
    assert.deepEqual(retention.retention, { counted: 2, deleted: 1, clockSkipped: false });

    reset();
    result = await run(['--url', base + '/extra', '--once']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /localhost \/ 127\.0\.0\.1 の URL だけを使用できます。/);
    assert.equal(requests.length, 0);

    for (const interval of ['abc', '500']) {
      reset();
      result = await run(['--url', base, '--interval', interval, '--once']);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /interval は 1000 以上で指定してください。/);
      assert.equal(requests.length, 0);
    }
    for (const limit of ['1.5', '0', '101']) {
      reset();
      result = await run(['--url', base, '--limit', limit, '--once']);
      assert.equal(result.code, 1);
      assert.match(result.stderr, /limit は 1〜100 で指定してください。/);
      assert.equal(requests.length, 0);
    }

    let seenResolve;
    const seen = new Promise((resolve) => { seenResolve = resolve; });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let released = false;
    reset(async (path) => {
      if (path === '/api/v1/local/login') return successResponse(path);
      if (path === '/api/v1/sla/alerts/scan') {
        seenResolve();
        await gate;
        return { status: 403, body: { code: 'FORBIDDEN', message: 'stopped' } };
      }
      return { status: 200, body: {} };
    });
    const state = startRunner(['--url', base, '--interval', '1000']);
    active.add(state);
    try {
      await Promise.race([
        seen,
        state.exited.then((ended) => {
          throw new Error(`runner exited before request: ${ended.stderr}`);
        }),
      ]);
      state.child.kill('SIGTERM');
      await waitForText(state, /"stopped":true/, 'runner signal');
      release();
      released = true;
      const ended = await state.exited;
      assert.equal(ended.code, 0, ended.stderr);
      assert.equal(ended.signal, null);
      assert.match(ended.stdout, /"stopped":true/);
      assert.doesNotMatch(ended.stderr, /\/api\/v1\/sla\/alerts\/scan/);
    } finally {
      if (!released) release();
      if (state.child.exitCode === null && state.child.signalCode === null) {
        state.child.kill('SIGKILL');
        await state.exited.catch(() => {});
      }
      active.delete(state);
    }
  } finally {
    for (const state of active) {
      if (state.child.exitCode === null && state.child.signalCode === null) {
        state.child.kill('SIGKILL');
      }
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test('start script rejects invalid environment settings before listening', async (t) => {
  const rows = [
    ['intake', { SURF_INTAKE: '2' }, /Invalid SURF_INTAKE/],
    ['port non-integer', { SURF_PORT: 'abc' },
      /SURF_PORT は 0（自動割当）または 1024〜65535 で指定してください。/],
    ['port negative', { SURF_PORT: '-1' },
      /SURF_PORT は 0（自動割当）または 1024〜65535 で指定してください。/],
    ['port too high', { SURF_PORT: '65536' },
      /SURF_PORT は 0（自動割当）または 1024〜65535 で指定してください。/],
    ['port privileged', { SURF_PORT: '1023' },
      /SURF_PORT は 0（自動割当）または 1024〜65535 で指定してください。/],
    ['interval non-finite', { SURF_OPERATIONS_INTERVAL_MS: 'abc' },
      /SURF_OPERATIONS_INTERVAL_MS は 1000 以上で指定してください。/],
    ['interval low', { SURF_OPERATIONS_INTERVAL_MS: '999' },
      /SURF_OPERATIONS_INTERVAL_MS は 1000 以上で指定してください。/],
  ];
  for (const [name, extra, pattern] of rows) {
    const result = spawnSync(process.execPath, [startScript], {
      cwd: root,
      env: cleanEnv({ SURF_PERSIST: '', ...extra }),
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(result.status, 1, `${name}: ${result.stderr}`);
    assert.match(result.stderr, pattern, name);
    assert.equal(result.stdout, '', name);
  }
  const tmp = await tempDir(t);
  {
    const persist = join(tmp, 'weak-data');
    const keyFile = join(tmp, 'weak.key');
    await writeFile(keyFile, 'short', { mode: 0o600 });
    await chmod(keyFile, 0o600);
    const result = spawnSync(process.execPath, [startScript], {
      cwd: root,
      env: cleanEnv({
        SURF_ENVIRONMENT: 'production',
        SURF_COMPANY_ID: 'alpha',
        SURF_COMPANY_MODE: 'locked',
        SURF_PORT: '0',
        SURF_PERSIST: persist,
        SURF_LEDGER_DIR: persist,
        SURF_SCHEDULER: JSON.stringify({
          keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + DAY }],
        }),
        SURF_SCHEDULER_KEY_FILE: keyFile,
        SURF_OPERATIONS_RUNNER: 'off',
      }),
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /弱い秘密があります（SURF_SCHEDULER_KEY_FILE）/);
    assert.doesNotMatch(result.stderr, /権限の控えは取得元/);
    assert.equal(result.stdout, '');
  }
  {
    const keyDir = join(tmp, 'key-dir');
    await mkdir(keyDir, { mode: 0o700 });
    await chmod(keyDir, 0o700);
    const result = spawnSync(process.execPath, [startScript], {
      cwd: root,
      env: cleanEnv({
        SURF_ENVIRONMENT: 'development',
        SURF_COMPANY_ID: 'alpha',
        SURF_COMPANY_MODE: 'locked',
        SURF_PORT: '0',
        SURF_PERSIST: join(tmp, 'data'),
        SURF_SCHEDULER: JSON.stringify({
          keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + DAY }],
        }),
        SURF_SCHEDULER_KEY_FILE: keyDir,
      }),
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SURF_SCHEDULER_KEY_FILE は通常ファイルにしてください。/);
    assert.equal(result.stdout, '');
  }
});

test('start script devices distinguish an invalid ledger path and scheduled route needs actor', async (t) => {
  const dir = await tempDir(t, 'surf-start-server-');
  const dataDir = join(dir, 'data');
  const ledgerDir = join(dir, 'x'.repeat(300), 'ledgers');
  const key = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const keyFile = join(dir, 'scheduler.key');
  await writeFile(keyFile, key, { mode: 0o600 });
  await chmod(keyFile, 0o600);
  const digest = createHash('sha256').update('alpha:' + key).digest('hex');
  const expiresAt = Date.now() + DAY;
  const child = spawn(process.execPath, [startScript], {
    cwd: root,
    env: cleanEnv({
      SURF_ENVIRONMENT: 'production',
      SURF_COMPANY_ID: 'alpha',
      SURF_COMPANY_MODE: 'locked',
      SURF_PORT: '0',
      SURF_PERSIST: dataDir,
      SURF_LEDGER_DIR: ledgerDir,
      SURF_SCHEDULER: JSON.stringify({ keys: [{ digest, expiresAt }] }),
      SURF_SCHEDULER_KEY_FILE: keyFile,
      SURF_OPERATIONS_RUNNER: 'off',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  const exited = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  try {
    await waitForText(state, /自動処理\s+\|/, 'startup');
    assert.match(state.stdout, /SURF ITSM\s+\|\s+http:\/\/127\.0\.0\.1:\d+\s+\|/);
    assert.doesNotMatch(state.stdout, /警告: 権限の控えの書き出し先が元のデータと同じディスクです/);
    const origin = state.stdout.match(/SURF ITSM\s+\|\s+(http:\/\/127\.0\.0\.1:\d+)\s+\|/)[1];

    const dbDir = join(dataDir, 'd1', 'miniflare-D1DatabaseObject');
    const files = await readdir(dbDir);
    const dbName = files.find((name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite');
    assert.ok(dbName, 'sqlite database exists');
    const dbPath = join(dbDir, dbName);
    const db = new DatabaseSync(dbPath, { timeout: 5000 });
    let before;
    try {
      db.exec("DROP TRIGGER IF EXISTS surf_scheduler_row_delete; DELETE FROM users WHERE id='system-scheduler'");
      assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE id='system-scheduler'").get().n, 0);
      before = db.prepare("SELECT count(*) AS n FROM surf_scheduled_runs WHERE task='retention'").get().n;
    } finally {
      db.close();
    }
    const response = await fetch(origin + '/api/v1/scheduled/retention', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        'x-surf-runner-company': 'alpha',
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: '{}',
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.code, 'SCHEDULER_NOT_READY');
    assert.equal(body.message, '定時の処理の開始準備ができていません。');
    const check = new DatabaseSync(dbPath, { timeout: 5000 });
    try {
      assert.equal(
        check.prepare("SELECT count(*) AS n FROM surf_scheduled_runs WHERE task='retention'").get().n,
        before,
      );
    } finally {
      check.close();
    }
    child.kill('SIGTERM');
    const ended = await exited;
    assert.equal(ended.code, 0, state.stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
  }
});
