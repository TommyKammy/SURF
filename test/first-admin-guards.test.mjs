import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import {
  cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import {
  BackupError, RESTORE_PENDING_FILE, pathExists,
} from '../local/backup-common.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { checkCompany, companyOptions } from '../local/company.mjs';
import { applyFirstAdmin, planFirstAdmin } from '../local/first-admin.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const firstAdminScript = fileURLToPath(new URL('../local/first-admin.mjs', import.meta.url));
const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const USAGE = '使い方: node local/first-admin.mjs plan --data <dir> --subject <id> --name <氏名> --email <mail> --executor <名前> --approver <名前> --reason <理由> | apply （同じ引数） --confirm <planのsha256>';
const PENDING_MESSAGE = '復元の適用待ちです。先に node local/restore-access.mjs plan と apply で権限の控えを適用してから実行してください。';
const PLAN_MISMATCH_MESSAGE = '計画が変わっています。plan を実行し直し、表示された plan_sha256 を --confirm に指定してください。';

const oidcConfig = {
  provider: 'okta',
  issuer: 'https://idp.example.test/oidc',
  clientId: 'client-first-admin',
  clientSecret: randomBytes(32).toString('hex'),
  requireMfa: true,
  requireVerifiedEmail: true,
};
const companyInput = { id: 'alpha', mode: 'locked', oidc: oidcConfig };

function validArgs(data, overrides = {}) {
  return {
    company: companyInput,
    data,
    subject: 'new-admin-sub',
    name: '新規 管理者',
    email: 'new-admin@example.test',
    executor: '山田 太郎',
    approver: '佐藤 花子',
    reason: '最初の管理者を登録する理由',
    ...overrides,
  };
}

async function temporary(t, prefix = 'surf-first-admin-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

async function withCwd(dir, callback) {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    return await callback();
  } finally {
    process.chdir(previous);
  }
}

async function expectBackupError(action, code, message) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  });
}

async function sqlitePath(data) {
  const dir = join(data, 'd1', 'miniflare-D1DatabaseObject');
  const entries = await readdir(dir);
  const name = entries.find((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite');
  assert.ok(name, 'sqlite file exists');
  return join(dir, name);
}

async function rawDb(data, callback) {
  const db = new DatabaseSync(await sqlitePath(data), { timeout: 5000 });
  try {
    return callback(db);
  } finally {
    db.close();
  }
}

async function snapshot(data) {
  return rawDb(data, (db) => ({
    users: db.prepare('SELECT * FROM users ORDER BY id').all(),
    operations: db.prepare('SELECT * FROM operations ORDER BY event_id').all(),
    notes: db.prepare('SELECT * FROM operation_notes ORDER BY event_id').all(),
  }));
}

function runCli(args, envExtra = {}, cwd) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SURF_')) delete env[key];
  }
  Object.assign(env, { NO_COLOR: '1' }, envExtra);
  const result = spawnSync(process.execPath, [firstAdminScript, ...args], {
    cwd, env, encoding: 'utf8',
  });
  let payload = null;
  try {
    payload = JSON.parse(result.stderr);
  } catch {
    payload = null;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, payload };
}

let fixture = null;

async function getFixture() {
  if (fixture) return fixture;
  const root = await mkdtemp(join(tmpdir(), 'surf-first-admin-fixture-'));
  const baseline = join(root, 'baseline');
  await mkdir(baseline, { recursive: true });
  const company = companyOptions(companyInput);
  await withPersistence(baseline, {}, async ({ db, r2 }) => {
    await checkCompany(db, r2, { id: company.id }, { initialize: true });
    await db.prepare('CREATE TABLE local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    await db.prepare("INSERT INTO local_migrations(version) VALUES ('local-production-v1')").run();
    const files = (await readdir(migrationsDir))
      .filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
    for (const file of files) {
      const sql = await readFile(join(migrationsDir, file), 'utf8');
      const parts = splitSqlStatements(sql, file);
      await db.batch([
        ...parts.map((part) => db.prepare(part)),
        db.prepare('INSERT INTO local_migrations(version) VALUES (?)').bind(file),
      ]);
    }
  });
  fixture = { root, baseline };
  return fixture;
}

after(async () => {
  if (fixture) {
    await rm(fixture.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function copyBaseline(t) {
  const { baseline } = await getFixture();
  const dir = await mkdtemp(join(tmpdir(), 'surf-first-admin-case-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const data = join(dir, 'data');
  await cp(baseline, data, { recursive: true });
  return { dir, data };
}

// ---------------------------------------------------------------------------
// Option and input validation

const optionKeyCases = [
  { name: 'null', options: null },
  { name: 'a primitive string', options: 'x' },
  { name: 'an array', options: [] },
];

for (const item of optionKeyCases) {
  test(`planFirstAdmin rejects options that are ${item.name}`, async (t) => {
    const cwd = await temporary(t);
    await withCwd(cwd, async () => {
      await expectBackupError(
        () => planFirstAdmin(item.options),
        'OPTIONS_INVALID',
        '入力項目を確認してください。',
      );
      assert.deepEqual(await readdir(cwd), []);
    });
  });
}

const companyCases = [
  {
    name: 'a null company',
    company: null,
    code: 'COMPANY_REQUIRED',
    message: 'SURF_COMPANY_ID と会社の設定を指定してください。',
  },
  {
    name: 'an empty company',
    company: '',
    code: 'COMPANY_REQUIRED',
    message: 'SURF_COMPANY_ID と会社の設定を指定してください。',
  },
  {
    name: 'a function carrying valid company fields',
    company: Object.assign(function carrier() {}, companyInput),
    code: 'COMPANY_INVALID',
    message: '会社と OIDC の設定が不正です。SURF_COMPANY_ID と SURF_OIDC を確認してください。',
  },
  {
    name: 'an array carrying valid company fields',
    company: Object.assign([], companyInput),
    code: 'COMPANY_INVALID',
    message: '会社と OIDC の設定が不正です。SURF_COMPANY_ID と SURF_OIDC を確認してください。',
  },
];

for (const item of companyCases) {
  test(`planFirstAdmin rejects ${item.name}`, async (t) => {
    const base = await temporary(t);
    const data = join(base, 'missing');
    await expectBackupError(
      () => planFirstAdmin(validArgs(data, { company: item.company })),
      item.code,
      item.message,
    );
    assert.equal(await pathExists(data), false);
    assert.deepEqual(await readdir(base), []);
  });
}

const dataCases = [
  {
    name: 'a whitespace data path',
    data: () => '   ',
    code: 'DATA_REQUIRED',
    message: '--data に保存先を指定してください。',
  },
  {
    name: 'a data path with a control character',
    data: (base) => join(base, 'bad\u0007path'),
    code: 'FIELD_CONTROL',
    message: '保存先に制御文字は指定できません。',
  },
];

for (const item of dataCases) {
  test(`planFirstAdmin rejects ${item.name}`, async (t) => {
    const base = await temporary(t);
    const data = item.data(base);
    await withCwd(base, async () => {
      await expectBackupError(
        () => planFirstAdmin(validArgs(data)),
        item.code,
        item.message,
      );
      assert.deepEqual(await readdir(base), []);
    });
  });
}

test('planFirstAdmin rejects a non-string name as a required field', async (t) => {
  const base = await temporary(t);
  const data = join(base, 'missing');
  await expectBackupError(
    () => planFirstAdmin(validArgs(data, { name: 123 })),
    'FIELD_REQUIRED',
    '氏名を指定してください。',
  );
  assert.deepEqual(await readdir(base), []);
});

test('planFirstAdmin rejects a non-finite timestamp', async (t) => {
  const base = await temporary(t);
  const data = join(base, 'missing');
  await expectBackupError(
    () => planFirstAdmin(validArgs(data, { now: 'not-a-number' })),
    'OPTIONS_INVALID',
    '時刻の指定を確認してください。',
  );
  assert.deepEqual(await readdir(base), []);
});

const hookCases = [
  {
    name: 'a null hooks value',
    hooks: null,
    code: 'HOOKS_INVALID',
    message: 'apply の hooks はオブジェクトで指定してください。',
  },
  {
    name: 'a string hooks value',
    hooks: 'x',
    code: 'HOOKS_INVALID',
    message: 'apply の hooks はオブジェクトで指定してください。',
  },
  {
    name: 'an array hooks value',
    hooks: [],
    code: 'HOOKS_INVALID',
    message: 'apply の hooks はオブジェクトで指定してください。',
  },
  {
    name: 'an unknown hook key',
    hooks: { afterWrite: true },
    code: 'OPTION_UNKNOWN',
    message: '不明な hooks です: afterWrite',
  },
  {
    name: 'a non-function beforeWrite hook',
    hooks: { beforeWrite: 'not-a-function' },
    code: 'HOOKS_INVALID',
    message: 'beforeWrite は関数で指定してください。',
  },
];

for (const item of hookCases) {
  test(`applyFirstAdmin rejects ${item.name}`, async (t) => {
    const base = await temporary(t);
    const data = join(base, 'missing');
    await expectBackupError(
      () => applyFirstAdmin({
        ...validArgs(data, { hooks: item.hooks }),
        confirm: 'a'.repeat(64),
      }),
      item.code,
      item.message,
    );
    assert.deepEqual(await readdir(base), []);
  });
}

const bucketOptionCases = [
  { name: 'an empty d1Name', key: 'd1Name', value: '' },
  { name: 'a numeric d1Name', key: 'd1Name', value: 123 },
  { name: 'an empty r2Bucket', key: 'r2Bucket', value: '' },
  { name: 'a numeric r2Bucket', key: 'r2Bucket', value: 3 },
];

for (const item of bucketOptionCases) {
  test(`planFirstAdmin rejects ${item.name}`, async (t) => {
    const base = await temporary(t);
    const data = join(base, 'missing');
    await expectBackupError(
      () => planFirstAdmin(validArgs(data, { [item.key]: item.value })),
      'OPTIONS_INVALID',
      `${item.key} を確認してください。`,
    );
    assert.deepEqual(await readdir(base), []);
  });
}

// ---------------------------------------------------------------------------
// Data directory guards

test('planFirstAdmin rejects a D1 storage path that is a regular file', async (t) => {
  const base = await temporary(t);
  const data = join(base, 'data');
  const storage = join(data, 'd1', 'miniflare-D1DatabaseObject');
  await mkdir(join(data, 'd1'), { recursive: true });
  await writeFile(storage, 'not a directory');
  await expectBackupError(
    () => planFirstAdmin(validArgs(data)),
    'D1_STORAGE_MISSING',
    'D1 の保存先が見つかりません。本番で起動した保存先の data を指定してください。',
  );
  assert.equal(await readFile(storage, 'utf8'), 'not a directory');
  assert.deepEqual((await readdir(base)).sort(), ['data']);
});

test('planFirstAdmin maps a disappearing D1 storage directory to D1_STORAGE_MISSING', async (t) => {
  const base = await temporary(t);
  const data = join(base, 'data');
  const storage = join(data, 'd1', 'miniflare-D1DatabaseObject');
  await mkdir(storage, { recursive: true });
  const original = fs.promises.readdir;
  fs.promises.readdir = async (path, options) => {
    if (String(path) === storage) {
      const error = new Error('storage disappeared');
      error.code = 'ENOENT';
      throw error;
    }
    return original.call(fs.promises, path, options);
  };
  syncBuiltinESMExports();
  try {
    await expectBackupError(
      () => planFirstAdmin(validArgs(data)),
      'D1_STORAGE_MISSING',
      'D1 の保存先が見つかりません。本番で起動した保存先の data を指定してください。',
    );
  } finally {
    fs.promises.readdir = original;
    syncBuiltinESMExports();
  }
  assert.deepEqual(await readdir(storage), []);
  assert.deepEqual((await readdir(base)).sort(), ['data']);
});

test('planFirstAdmin converts an unreadable restore-pending marker to RESTORE_PENDING', async (t) => {
  const base = await temporary(t);
  const data = join(base, 'data');
  const storage = join(data, 'd1', 'miniflare-D1DatabaseObject');
  await mkdir(storage, { recursive: true });
  const db = new DatabaseSync(join(storage, 'main.sqlite'));
  try {
    db.exec('CREATE TABLE example (id INTEGER PRIMARY KEY)');
  } finally {
    db.close();
  }
  const marker = join(data, RESTORE_PENDING_FILE);
  await writeFile(marker, '{ not json');
  await expectBackupError(
    () => planFirstAdmin(validArgs(data)),
    'RESTORE_PENDING',
    PENDING_MESSAGE,
  );
  assert.equal(await readFile(marker, 'utf8'), '{ not json');
  assert.deepEqual(await readdir(data), ['d1', RESTORE_PENDING_FILE].sort());
});

test('planFirstAdmin rejects data without a local_migrations table', async (t) => {
  const { data } = await copyBaseline(t);
  await rawDb(data, (db) => db.exec('DROP TABLE local_migrations'));
  const before = await snapshot(data);
  await expectBackupError(
    () => planFirstAdmin(validArgs(data)),
    'PRODUCTION_NOT_INITIALIZED',
    'この保存先は本番として起動された記録がありません。先に一度起動して停止し、本番のマイグレーションを適用してから実行してください。',
  );
  assert.deepEqual(await snapshot(data), before);
  const table = await rawDb(data, (db) => db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='local_migrations'",
  ).get());
  assert.equal(table, undefined);
});

// ---------------------------------------------------------------------------
// CLI argument and environment guards

const cliParseCases = [
  {
    name: 'a positional argument',
    args: ['plan', 'bad'],
    code: 'OPTION_UNKNOWN',
    message: `不明な引数があります。${USAGE}`,
  },
  {
    name: 'a bare double-dash argument',
    args: ['plan', '--'],
    code: 'OPTION_UNKNOWN',
    message: `不明な引数があります。${USAGE}`,
  },
  {
    name: 'an unknown command',
    args: ['bogus'],
    code: 'COMMAND_INVALID',
    message: USAGE,
  },
  {
    name: 'an option value that starts with dashes',
    args: ['plan', '--name', '--email', 'x@example.test'],
    code: 'ARGUMENT_REQUIRED',
    message: '--name の値を指定してください。',
  },
];

for (const item of cliParseCases) {
  test(`first-admin CLI rejects ${item.name}`, async (t) => {
    const cwd = await temporary(t);
    const result = runCli(item.args, {}, cwd);
    assert.equal(result.status, 1);
    assert.ok(result.payload, result.stderr);
    assert.equal(result.payload.code, item.code);
    assert.equal(result.payload.message, item.message);
    assert.deepEqual(await readdir(cwd), []);
  });
}

test('first-admin CLI rejects an empty argument list', async (t) => {
  const cwd = await temporary(t);
  const result = runCli([], {}, cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'COMMAND_INVALID');
  assert.equal(result.payload.message, USAGE);
  assert.deepEqual(await readdir(cwd), []);
});

test('first-admin CLI maps a missing company id with other settings to COMPANY_REQUIRED', async (t) => {
  const cwd = await temporary(t);
  const result = runCli(['plan'], { SURF_OIDC: '{}' }, cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'COMPANY_REQUIRED');
  assert.equal(result.payload.message, 'SURF_COMPANY_ID を指定して会社の設定を行ってください。');
  assert.deepEqual(await readdir(cwd), []);
});

// ---------------------------------------------------------------------------
// Plan confirmation guards

async function promotionFixture(t) {
  const { data } = await copyBaseline(t);
  await rawDb(data, (db) => {
    const now = '2026-01-01T00:00:00.000Z';
    db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
       language,version,updated_at)
      VALUES ('target-user',?,?,'対象 利用者','requester',NULL,1,?,
        NULL,NULL,'ja',1,?)`).run(
      oidcConfig.issuer, 'target-sub', 'target@example.test', now,
    );
  });
  return {
    data,
    args: validArgs(data, {
      subject: 'target-sub',
      email: 'target@example.test',
      name: '入力だけの氏名',
    }),
  };
}

test('applyFirstAdmin refuses a stale confirmation before calling beforeWrite', async (t) => {
  const { data, args } = await promotionFixture(t);
  const plan = await planFirstAdmin(args);
  await rawDb(data, (db) => {
    db.prepare('UPDATE users SET version=version+1 WHERE id=?').run('target-user');
  });
  const before = await snapshot(data);
  let hookCalls = 0;
  await assert.rejects(
    () => applyFirstAdmin({
      ...args,
      confirm: plan.plan_sha256,
      hooks: { beforeWrite: async () => { hookCalls += 1; } },
    }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'PLAN_MISMATCH');
      assert.equal(error.message, PLAN_MISMATCH_MESSAGE);
      assert.equal(error.details?.received, plan.plan_sha256);
      assert.notEqual(error.details?.expected, plan.plan_sha256);
      return true;
    },
  );
  assert.equal(hookCalls, 0);
  assert.deepEqual(await snapshot(data), before);
});

test('applyFirstAdmin refuses a plan that changes after the write hook', async (t) => {
  const { data, args } = await promotionFixture(t);
  const plan = await planFirstAdmin(args);
  let hookCalls = 0;
  await assert.rejects(
    () => applyFirstAdmin({
      ...args,
      confirm: plan.plan_sha256,
      hooks: {
        beforeWrite: async () => {
          hookCalls += 1;
          await rawDb(data, (db) => {
            db.prepare('UPDATE users SET version=version+1 WHERE id=?').run('target-user');
          });
        },
      },
    }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'PLAN_MISMATCH');
      assert.equal(error.message, PLAN_MISMATCH_MESSAGE);
      assert.equal(error.details?.received, plan.plan_sha256);
      assert.notEqual(error.details?.expected, plan.plan_sha256);
      return true;
    },
  );
  assert.equal(hookCalls, 1);
  const after = await snapshot(data);
  assert.equal(after.users.find((row) => row.id === 'target-user').role, 'requester');
  assert.equal(after.users.find((row) => row.id === 'target-user').version, 2);
  assert.equal(after.operations.length, 0);
  assert.equal(after.notes.length, 0);
});

// ---------------------------------------------------------------------------
// Post-write verification

let sharedTamper = null;
let sharedPlans = null;

async function getSharedTamper() {
  if (sharedTamper) return sharedTamper;
  const { root, baseline } = await getFixture();
  const data = join(root, 'tamper');
  await cp(baseline, data, { recursive: true });
  await rawDb(data, (db) => {
    db.exec(`
      DROP TRIGGER IF EXISTS no_operation_update;
      DROP TRIGGER IF EXISTS no_operation_delete;
      DROP TRIGGER IF EXISTS operation_note_no_update;
      DROP TRIGGER IF EXISTS users_last_admin_guard;
      CREATE TABLE IF NOT EXISTS tamper_ids (id TEXT);
    `);
    const now = '2026-01-01T00:00:00.000Z';
    const insert = db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,
       language,version,updated_at)
      VALUES (?,?,?,?, 'requester',NULL,1,?,NULL,NULL,'ja',1,?)`);
    insert.run('target-user', oidcConfig.issuer, 'target-sub', '対象 利用者',
      'target@example.test', now);
    insert.run('other-actor', oidcConfig.issuer, 'actor-sub', '別 利用者',
      'other-actor@example.test', now);
  });
  sharedTamper = { data };
  return sharedTamper;
}

async function getSharedPlan(mode) {
  const { data } = await getSharedTamper();
  sharedPlans ??= {};
  if (!sharedPlans[mode]) {
    const args = mode === 'create'
      ? validArgs(data)
      : validArgs(data, {
        subject: 'target-sub',
        email: 'target@example.test',
        name: '入力だけの氏名',
      });
    const plan = await planFirstAdmin(args);
    assert.equal(plan.mode, mode);
    sharedPlans[mode] = { args, plan };
  }
  return sharedPlans[mode];
}

const verifyCases = [
  {
    name: 'user issuer',
    mode: 'create',
    sql: `UPDATE users SET issuer = issuer || '-changed'
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'user subject',
    mode: 'create',
    sql: `UPDATE users SET subject = subject || '-changed'
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'user name',
    mode: 'create',
    sql: `UPDATE users SET name = name || '-changed'
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'user email',
    mode: 'create',
    sql: `UPDATE users SET email = 'changed@example.test'
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'user role',
    mode: 'create',
    sql: `UPDATE users SET role = 'requester'
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'user active flag',
    mode: 'create',
    sql: `UPDATE users SET active = 0
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'new user version',
    mode: 'create',
    sql: `UPDATE users SET version = version + 1
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'promoted user version',
    mode: 'promote',
    sql: `UPDATE users SET version = version + 1
      WHERE id = (SELECT target_id FROM operations WHERE event_id = NEW.event_id);`,
  },
  {
    name: 'missing user row',
    mode: 'create',
    sql: `INSERT INTO tamper_ids SELECT target_id FROM operations WHERE event_id = NEW.event_id;
      DELETE FROM operation_notes WHERE event_id = NEW.event_id;
      DELETE FROM operations WHERE event_id = NEW.event_id;
      DELETE FROM delivery_destinations WHERE user_id IN (SELECT id FROM tamper_ids);
      DELETE FROM users WHERE id IN (SELECT id FROM tamper_ids);
      DELETE FROM tamper_ids;`,
  },
  {
    name: 'missing operation row',
    mode: 'create',
    sql: `DELETE FROM operation_notes WHERE event_id = NEW.event_id;
      DELETE FROM operations WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'missing operation note',
    mode: 'create',
    sql: 'DELETE FROM operation_notes WHERE event_id = NEW.event_id;',
  },
  {
    name: 'operation action',
    mode: 'create',
    sql: `UPDATE operations SET action = 'other.action'
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation actor',
    mode: 'create',
    sql: `UPDATE operations SET actor_id = 'other-actor'
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation target',
    mode: 'create',
    sql: `UPDATE operations SET target_id = 'other-target'
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation correlation id',
    mode: 'create',
    sql: `UPDATE operations SET correlation_id = correlation_id || '-changed'
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation timestamp',
    mode: 'create',
    sql: `UPDATE operations SET occurred_at = occurred_at || '-changed'
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation detail mode',
    mode: 'create',
    sql: `UPDATE operations SET detail = json_set(detail, '$.mode', 'changed-mode')
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation detail after role',
    mode: 'create',
    sql: `UPDATE operations SET detail = json_set(detail, '$.after.role', 'agent')
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation detail after active',
    mode: 'create',
    sql: `UPDATE operations SET detail = json_set(detail, '$.after.active', 0)
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation detail reason flag',
    mode: 'create',
    sql: `UPDATE operations SET detail = json_set(detail, '$.reasonRecorded', 0)
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'create changed fields',
    mode: 'create',
    sql: `UPDATE operations SET detail = json_set(detail, '$.changedFields', json('["name"]'))
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'promote previous role',
    mode: 'promote',
    sql: `UPDATE operations SET detail = json_set(detail, '$.before', 'agent')
      WHERE event_id = NEW.event_id;`,
  },
  {
    name: 'operation note text',
    mode: 'create',
    sql: `UPDATE operation_notes SET note = 'changed note'
      WHERE event_id = NEW.event_id;`,
  },
];

for (const item of verifyCases) {
  test(`applyFirstAdmin reports APPLY_VERIFY_FAILED when the stored ${item.name} differs`, async () => {
    const { data } = await getSharedTamper();
    const { args, plan } = await getSharedPlan(item.mode);
    const before = await snapshot(data);
    await rawDb(data, (db) => {
      db.exec('DROP TRIGGER IF EXISTS tamper_case;');
      db.exec('DELETE FROM tamper_ids;');
      db.exec(`CREATE TRIGGER tamper_case AFTER INSERT ON operation_notes BEGIN
        ${item.sql}
      END;`);
    });
    try {
      await expectBackupError(
        () => applyFirstAdmin({ ...args, confirm: plan.plan_sha256 }),
        'APPLY_VERIFY_FAILED',
        '更新後の状態を確認できませんでした。保存先の状態を確認してください。',
      );
      assert.deepEqual(await snapshot(data), before);
    } finally {
      await rawDb(data, (db) => {
        db.exec('DROP TRIGGER IF EXISTS tamper_case;');
        db.exec('DELETE FROM tamper_ids;');
      });
    }
  });
}
