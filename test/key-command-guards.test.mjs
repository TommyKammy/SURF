import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import {
  chmod, cp, mkdir, mkdtemp, readdir, rm, stat, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { BackupError } from '../local/backup-common.mjs';
import { issueCredentialKey, parseExpirationArgument } from '../local/credential-key.mjs';
import { applyFirstAdmin, planFirstAdmin } from '../local/first-admin.mjs';
import { start } from '../local/runtime.mjs';
import { send } from '../local/summary-transfer.mjs';
import { config, pair } from './summary-transfer-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const monitorScript = join(root, 'local/monitor-key.mjs');
const schedulerScript = join(root, 'local/scheduler-key.mjs');
const DAY = 86_400_000;

let baseDir;
let baselineDir;
let companyConfig;

function cleanEnv(extra = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    ...extra,
  };
}

async function tempDir(t, prefix = 'surf-key-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function copyBaseline(t) {
  const dir = await tempDir(t, 'surf-key-case-');
  const data = join(dir, 'data');
  await cp(baselineDir, data, { recursive: true });
  return { dir, data };
}

async function sqlitePath(data) {
  const dir = join(data, 'd1', 'miniflare-D1DatabaseObject');
  const entries = await readdir(dir);
  const name = entries.find((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite');
  assert.ok(name, 'sqlite file exists');
  return join(dir, name);
}

async function withRawDb(data, callback) {
  const db = new DatabaseSync(await sqlitePath(data));
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

function adminArgs(data, overrides = {}) {
  return {
    company: companyConfig,
    data,
    subject: 'new-admin-sub',
    name: '新規 管理者',
    email: 'new-admin@example.test',
    executor: '実行 太郎',
    approver: '承認 花子',
    reason: '最初の管理者を登録する理由',
    ...overrides,
  };
}

async function insertUser(data, {
  id, issuer, subject, email = 'user@example.test', role = 'admin', active = 1, name = '対象 利用者',
}) {
  const now = new Date().toISOString();
  await withRawDb(data, (db) => {
    db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
       language,version,updated_at)
      VALUES (?,?,?,?,?,NULL,?,?,NULL,NULL,'ja',1,?)`).run(
      id, issuer, subject, name, role, active, email, now,
    );
  });
}

async function insertFirstAdminOperation(data, {
  actorId, targetId, detail, correlation,
}) {
  await withRawDb(data, (db) => {
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      randomUUID(), actorId, randomUUID(), 'user.first_admin', targetId,
      'a'.repeat(64), JSON.stringify(detail), correlation, new Date().toISOString(),
    );
  });
}

before(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'surf-key-baseline-'));
  baselineDir = join(baseDir, 'baseline');
  const oidc = {
    provider: 'okta',
    issuer: 'https://idp.example.test/oidc',
    clientId: 'key-guards-client',
    clientSecret: randomBytes(32).toString('hex'),
  };
  companyConfig = { id: 'alpha', mode: 'locked', oidc };
  const app = await start({
    environment: 'production', persist: baselineDir, company: companyConfig,
  });
  await app.mf.dispose();
});

after(async () => {
  if (baseDir) await rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('credential key issuance rejects a non-safe expiration without writing', async (t) => {
  const dir = await tempDir(t);
  const output = join(dir, 'key.txt');
  await assert.rejects(issueCredentialKey({
    prefix: 'surf_test_v1_', company: 'alpha',
    expiresAt: Number.MAX_SAFE_INTEGER + 1, output,
  }), (error) => {
    assert.equal(error.message, 'Invalid expiration');
    return true;
  });
  await assert.rejects(stat(output), (error) => error.code === 'ENOENT');
});

test('expiration parser rejects invalid text formats', () => {
  assert.throws(() => parseExpirationArgument('2099-01-01T00:00:00+00:00'), (error) => {
    assert.equal(error.message, 'Use UTC ISO-8601 expiration such as 2027-01-01T00:00:00Z');
    return true;
  });
});

test('key command scripts require company, expiration and output arguments', async (t) => {
  const dir = await tempDir(t);
  const expiry = new Date(Date.now() + DAY).toISOString();
  const scripts = [
    [monitorScript, 'local/monitor-key.mjs'],
    [schedulerScript, 'local/scheduler-key.mjs'],
  ];
  for (const [script, name] of scripts) {
    const usage = `Usage: node ${name} <company> <UTC expiry ISO> <new file>`;
    const rows = [
      ['company', ['', expiry, join(dir, basename(name) + '-company.key')]],
      ['expiry', ['alpha', '', join(dir, basename(name) + '-expiry.key')]],
      ['output', ['alpha', expiry, '']],
    ];
    for (const [label, args] of rows) {
      const result = spawnSync(process.execPath, [script, ...args], {
        cwd: root, env: cleanEnv(), encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL',
      });
      assert.equal(result.status, 1, `${name} ${label}: ${result.stderr}`);
      assert.match(result.stderr, new RegExp('Error: ' + usage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), label);
      assert.equal(result.stdout, '', label);
      if (args[2]) {
        await assert.rejects(stat(args[2]), (error) => error.code === 'ENOENT', label);
      }
    }
  }
  assert.deepEqual(await readdir(dir), []);
});

test('first-admin storage check propagates SQLite storage errors other than lock or damage', async (t) => {
  const { dir, data } = await copyBaseline(t);
  const sqlite = await sqlitePath(data);
  const db = new DatabaseSync(sqlite);
  let walData;
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    db.exec('CREATE TABLE _wal_probe(x); INSERT INTO _wal_probe VALUES(1);');
    walData = join(dir, 'wal-data');
    await cp(data, walData, { recursive: true });
    const walDir = join(walData, 'd1', 'miniflare-D1DatabaseObject');
    for (const name of await readdir(walDir)) {
      if (name.endsWith('-shm')) await rm(join(walDir, name), { force: true });
    }
    for (const name of await readdir(walDir)) {
      if (!name.endsWith('-wal')) continue;
      await rm(join(walDir, name), { force: true });
      await mkdir(join(walDir, name));
    }
    assert.equal((await readdir(walDir)).some((name) => name.endsWith('-wal')), true);
  } finally {
    db.close();
  }
  await assert.rejects(planFirstAdmin(adminArgs(walData)), (error) => {
    assert.equal(error instanceof BackupError, false);
    assert.match(error.message, /unable to open database file|disk I\/O error/i);
    return true;
  });
});

test('first-admin replay ignores inactive users and continues to target validation', async (t) => {
  const { data } = await copyBaseline(t);
  const confirm = 'a'.repeat(64);
  const issuer = companyConfig.oidc.issuer;
  const subject = 'inactive-sub';
  await insertUser(data, {
    id: 'inactive-admin', issuer, subject, role: 'admin', active: 0,
    email: 'inactive@example.test',
  });
  await insertFirstAdminOperation(data, {
    actorId: 'inactive-admin', targetId: 'inactive-admin',
    detail: { mode: 'create' }, correlation: confirm,
  });
  await assert.rejects(applyFirstAdmin(adminArgs(data, {
    subject, email: 'inactive@example.test', confirm,
  })), (error) => {
    assert.ok(error instanceof BackupError);
    assert.equal(error.code, 'TARGET_INACTIVE');
    return true;
  });
});

test('first-admin replay ignores missing or malformed operation records', async (t) => {
  const issuer = companyConfig.oidc.issuer;
  {
    const { data } = await copyBaseline(t);
    const confirm = 'b'.repeat(64);
    await insertUser(data, {
      id: 'active-admin', issuer, subject: 'active-sub', role: 'admin', active: 1,
      email: 'active@example.test',
    });
    await assert.rejects(applyFirstAdmin(adminArgs(data, {
      subject: 'active-sub', email: 'active@example.test', confirm,
    })), (error) => {
      assert.ok(error instanceof BackupError);
      assert.equal(error.code, 'ACTIVE_ADMIN_EXISTS');
      return true;
    });
  }
  {
    const { data } = await copyBaseline(t);
    const confirm = 'c'.repeat(64);
    await insertUser(data, {
      id: 'active-admin', issuer, subject: 'active-sub', role: 'admin', active: 1,
      email: 'active@example.test',
    });
    await insertFirstAdminOperation(data, {
      actorId: 'active-admin', targetId: 'active-admin',
      detail: {}, correlation: confirm,
    });
    await assert.rejects(applyFirstAdmin(adminArgs(data, {
      subject: 'active-sub', email: 'active@example.test', confirm,
    })), (error) => {
      assert.ok(error instanceof BackupError);
      assert.equal(error.code, 'ACTIVE_ADMIN_EXISTS');
      return true;
    });
  }
});

test('first-admin apply returns a replay produced after the rehearsal hook', async (t) => {
  const { data } = await copyBaseline(t);
  const args = adminArgs(data);
  const plan = await planFirstAdmin(args);
  let inner;
  const outer = await applyFirstAdmin({
    ...args,
    confirm: plan.plan_sha256,
    hooks: {
      beforeWrite: async () => {
        inner = await applyFirstAdmin({ ...args, confirm: plan.plan_sha256 });
      },
    },
  });
  assert.equal(inner.replay, false);
  assert.equal(outer.replay, true);
  assert.equal(outer.user_id, inner.user_id);
  assert.equal(outer.event_id, inner.event_id);
  const counts = await withRawDb(data, (db) => ({
    users: db.prepare("SELECT count(*) AS n FROM users WHERE role='admin' AND active=1").get().n,
    operations: db.prepare("SELECT count(*) AS n FROM operations WHERE action='user.first_admin'").get().n,
    notes: db.prepare('SELECT count(*) AS n FROM operation_notes').get().n,
  }));
  assert.deepEqual(counts, { users: 1, operations: 1, notes: 1 });
});

test('report key reader treats a non-canonical token as unavailable', async (t) => {
  const dir = await tempDir(t);
  const p = await pair(dir);
  const token = randomBytes(32).toString('hex').toUpperCase();
  const keyFile = join(p.sendDir, 'report.key');
  await writeFile(keyFile, token);
  await chmod(keyFile, 0o600);
  const calls = [];
  const server = createServer((request, response) => {
    calls.push(request.url);
    request.resume();
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ code: 'UNAUTHENTICATED' }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    config(p.sendDir, { surfPort: server.address().port });
    assert.equal(await send(p.sendDir), 'SOURCE_DELIVERY');
    assert.deepEqual(calls, []);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
