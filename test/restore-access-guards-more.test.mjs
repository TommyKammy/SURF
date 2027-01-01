import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import {
  cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import {
  ACCESS_PLAN_FORMAT, applyAccessApply, assertLedgerLocation,
  assertNoBackupChildren, buildAccessLedger, exportAccessLedger, planAccessApply, validateLedger,
} from '../local/restore-access.mjs';
import {
  BACKUP_STATE_FILE, BackupError, RESTORE_FORMAT, RESTORE_REPORT_FILE,
  RESTORE_STATE_FILE, RESTORE_PENDING_FILE, digestJson,
  pathExists, sha256Hex, writeRestorePendingMarker,
} from '../local/backup-common.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const MANIFEST = 'a'.repeat(64);
const BACKUP_ID = 'backup-1';
const BACKUP_CREATED = '2026-01-10T00:00:00.000Z';
const LEDGER_TIME = Date.parse('2026-02-01T00:00:00.000Z');
const PLAN_NOW = Date.parse('2026-02-02T00:00:00.000Z');
const APPLY_NOW = Date.parse('2026-02-03T00:00:00.000Z');

let baseDir;
let fixture;
let basePlan;

function resign(raw) {
  delete raw.sha256;
  raw.sha256 = digestJson(raw);
  return raw;
}

function signedLedger(baseLedger, mutate) {
  const raw = structuredClone(baseLedger);
  delete raw.sha256;
  if (mutate) mutate(raw);
  return resign(raw);
}

async function temporary(t, prefix = 'surf-restore-more-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function expectBackupError(action, expected) {
  await assert.rejects(action, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.name, 'BackupError');
    assert.equal(error.code, expected.code);
    if (expected.message !== undefined) assert.equal(error.message, expected.message);
    if (expected.details !== undefined) assert.deepEqual(error.details, expected.details);
    return true;
  });
}

async function treeDigest(directory) {
  const hash = createHash('sha256');
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = join(current, entry.name);
      hash.update(entry.name + '\0');
      if (entry.isDirectory()) {
        hash.update('d\0');
        await walk(full);
      } else if (entry.isFile()) {
        hash.update('f\0');
        hash.update(await readFile(full));
      } else {
        hash.update('o\0');
      }
    }
  }
  await walk(directory);
  return hash.digest('hex');
}

async function writeMetadataFiles(directory) {
  const report = {
    id: 'report-1',
    backup_id: BACKUP_ID,
    manifest_sha256: MANIFEST,
    source_created_at: BACKUP_CREATED,
    status: 'verified',
    summary: { failed: 0 },
  };
  await mkdir(directory, { recursive: true });
  const reportBytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(directory, RESTORE_REPORT_FILE), reportBytes);
  const state = {
    format: RESTORE_FORMAT,
    format_version: 1,
    backup_id: BACKUP_ID,
    backup_manifest_sha256: MANIFEST,
    report_id: 'report-1',
    report_sha256: sha256Hex(reportBytes),
    status: 'complete',
    phase: 'complete',
  };
  await writeFile(
    join(directory, RESTORE_STATE_FILE),
    `${JSON.stringify(state, null, 2)}\n`,
  );
}

async function writePendingMarker(data) {
  await writeRestorePendingMarker(data, {
    backup_id: BACKUP_ID,
    backup_created_at: BACKUP_CREATED,
    manifest_sha256: MANIFEST,
  });
}

const BASE_SCHEMA = [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY, active INTEGER, role TEXT, department TEXT, manager_id TEXT,
    issuer TEXT, subject TEXT, updated_at TEXT, version INTEGER)`,
  'CREATE TABLE support_groups (id TEXT PRIMARY KEY, active INTEGER, successor_id TEXT, version INTEGER)',
  'CREATE TABLE memberships (user_id TEXT, group_id TEXT)',
  'CREATE TABLE catalog_owners (item_id TEXT PRIMARY KEY, approver_id TEXT)',
  'CREATE TABLE catalog_managers (user_id TEXT PRIMARY KEY, approver_id TEXT)',
  `CREATE TABLE catalog_approval_delegations (
    id TEXT PRIMARY KEY, state TEXT, cancelled_at TEXT, cancel_reason TEXT,
    cancel_event_id TEXT, version INTEGER, updated_at TEXT)`,
  'CREATE TABLE governance_auditor_grants (id TEXT PRIMARY KEY, user_id TEXT)',
  `CREATE TABLE governance_auditor_revocations (
    id TEXT, grant_id TEXT, user_id TEXT, revoked_by TEXT, revoked_at TEXT,
    reason TEXT, event_id TEXT, created_at TEXT)`,
  `CREATE TABLE assist_external_approvals (
    version INTEGER, provider TEXT, endpoint TEXT, model TEXT, scope TEXT,
    event_id TEXT, created_at TEXT)`,
  'CREATE TABLE assist_modes (version INTEGER, mode TEXT, scopes TEXT, event_id TEXT, created_at TEXT)',
  'CREATE TABLE policy_versions (id TEXT PRIMARY KEY, code TEXT, revision INTEGER)',
  `CREATE TABLE policy_withdrawals (
    code TEXT, version_id TEXT, actor_id TEXT, reason TEXT, withdrawn_at TEXT)`,
  `CREATE TABLE surf_request_read_holds (
    request_id TEXT PRIMARY KEY, requester_id TEXT, version INTEGER)`,
  `CREATE TABLE surf_scim_users (
    id TEXT PRIMARY KEY, user_id TEXT, deleted_at TEXT, external_id TEXT, updated_at TEXT)`,
  'CREATE TABLE surf_scim_groups (id TEXT PRIMARY KEY)',
  'CREATE TABLE surf_scim_group_members (group_id TEXT, scim_user_id TEXT)',
  `CREATE TABLE operations (
    event_id TEXT PRIMARY KEY, actor_id TEXT, operation_id TEXT, action TEXT, target_id TEXT,
    request_hash TEXT, detail TEXT, correlation_id TEXT, occurred_at TEXT)`,
  `CREATE TABLE surf_restore_pending (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), backup_id TEXT NOT NULL,
    backup_created_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`,
];

async function createBaseFixture() {
  const directory = join(baseDir, 'base');
  const data = join(directory, 'data');
  await mkdir(data, { recursive: true });
  let ledger;
  await withPersistence(data, {}, async ({ db }) => {
    await db.batch(BASE_SCHEMA.map((sql) => db.prepare(sql)));
    await db.batch([
      db.prepare(`INSERT INTO users
        (id,active,role,department,manager_id,issuer,subject,updated_at,version) VALUES
        ('admin',1,'admin','総務',NULL,'urn:test:issuer','sub-admin','2026-01-01T00:00:00.000Z',1),
        ('alice',1,'admin','IT',NULL,'urn:test:issuer','sub-alice','2026-01-01T00:00:00.000Z',1),
        ('bob',1,'agent','IT',NULL,'urn:test:issuer','sub-bob','2026-01-01T00:00:00.000Z',1)`),
      db.prepare(`INSERT INTO support_groups (id,active,successor_id,version) VALUES
        ('helpdesk',1,NULL,1), ('platform',1,NULL,1)`),
      db.prepare("INSERT INTO memberships (user_id,group_id) VALUES ('admin','helpdesk')"),
      db.prepare(`INSERT INTO assist_external_approvals
        (version,provider,endpoint,model,scope,event_id,created_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(1, 'openai', 'restored-endpoint', 'model-1',
          JSON.stringify({ draft: ['a'] }), 'event-approval', '2026-01-05T00:00:00.000Z'),
      db.prepare(`INSERT INTO surf_scim_users
        (id,user_id,deleted_at,external_id,updated_at) VALUES
        ('scim-1','alice',NULL,'ext-1','2026-01-01T00:00:00.000Z'),
        ('scim-2','bob','2026-01-04T00:00:00.000Z','ext-2','2026-01-01T00:00:00.000Z'),
        ('scim-3','admin',NULL,'ext-3','2026-01-01T00:00:00.000Z')`),
      db.prepare(`INSERT INTO surf_restore_pending
        (singleton,backup_id,backup_created_at,manifest_sha256) VALUES (1,?,?,?)`)
        .bind(BACKUP_ID, BACKUP_CREATED, MANIFEST),
    ]);
    ledger = await buildAccessLedger(db, { company: null, now: LEDGER_TIME });
  });
  await writeMetadataFiles(directory);
  await writePendingMarker(data);
  return { directory, data, ledger };
}

async function cloneFixture(t) {
  const dir = await temporary(t, 'surf-restore-case-');
  const copy = join(dir, 'copy');
  await cp(fixture.directory, copy, { recursive: true });
  return { directory: copy, data: join(copy, 'data') };
}

async function sqlitePath(data) {
  const dir = join(data, 'd1', 'miniflare-D1DatabaseObject');
  const name = (await readdir(dir)).find((entry) => entry.endsWith('.sqlite') && entry !== 'metadata.sqlite');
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

before(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'surf-restore-more-base-'));
  fixture = await createBaseFixture();
  basePlan = await planAccessApply({
    data: fixture.data,
    ledger: fixture.ledger,
    actor: 'admin',
    now: PLAN_NOW,
  });
});

after(async () => {
  if (baseDir) await rm(baseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

// ---------------------------------------------------------------------------
// Ledger construction and validation

test('ledger construction keeps tables missing from the database absent', () => {
  assert.deepEqual(fixture.ledger.tables.agent_absences, {
    present: false, columns: [], rows: [],
  });
  assert.deepEqual(fixture.ledger.tables.surf_request_drafts, {
    present: false, columns: [], rows: [],
  });
});

test('ledger validation rejects a ledger with another format marker', () => {
  const raw = structuredClone(fixture.ledger);
  delete raw.sha256;
  raw.format = 'other-ledger-format';
  raw.sha256 = digestJson(raw);
  assert.throws(() => validateLedger(raw), (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, 'LEDGER_FORMAT');
    assert.equal(error.message, '権限の控えの形式が一致しません。');
    return true;
  });
});

test('ledger location rejects an output path under the source even when a symlink escapes', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const outside = join(base, 'outside');
  await mkdir(source, { mode: 0o700 });
  await mkdir(outside, { mode: 0o700 });
  await symlink(outside, join(source, 'escape'));
  const target = join(source, 'escape', 'ledger.json');
  await expectBackupError(
    () => assertLedgerLocation({ source, path: target }),
    {
      code: 'OUTPUT_IN_SOURCE',
      message: '権限の控えは取得元のデータの中に書けません。',
    },
  );
  assert.equal(await pathExists(target), false);
  assert.deepEqual(await readdir(outside), []);
});

test('backup child guard ignores symlinked directories below the target directory', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'backup');
  const parent = join(base, 'parent');
  await mkdir(backup);
  await mkdir(parent);
  const stateText = '{"format":"probe"}\n';
  await writeFile(join(backup, BACKUP_STATE_FILE), stateText);
  const link = join(parent, 'linked-backup');
  await symlink(backup, link);
  assert.equal(await assertNoBackupChildren(parent), undefined);
  assert.equal((await lstat(link)).isSymbolicLink(), true);
  assert.equal(await readFile(join(backup, BACKUP_STATE_FILE), 'utf8'), stateText);
});

test('backup child guard ignores a directory removed between stat and listing', async (t) => {
  const base = await temporary(t);
  const parent = join(base, 'parent');
  await mkdir(parent, { mode: 0o700 });
  const original = fs.promises.lstat;
  let removed = false;
  fs.promises.lstat = async (path, options) => {
    const info = await original.call(fs.promises, path, options);
    if (!removed && String(path) === parent) {
      removed = true;
      fs.rmSync(parent, { recursive: true, force: true });
    }
    return info;
  };
  syncBuiltinESMExports();
  try {
    assert.equal(await assertNoBackupChildren(parent), undefined);
  } finally {
    fs.promises.lstat = original;
    syncBuiltinESMExports();
  }
  assert.equal(removed, true);
  assert.equal(await pathExists(parent), false);
});

test('ledger export refuses a source with a pending restore marker without writing output', async (t) => {
  const base = await temporary(t);
  const source = join(base, 'source');
  const output = join(base, 'exported.json');
  await mkdir(source, { mode: 0o700 });
  await withPersistence(source, {}, async ({ db }) => {
    await db.prepare('CREATE TABLE probe (id INTEGER)').run();
  });
  await writePendingMarker(source);
  await expectBackupError(
    () => exportAccessLedger({ source, out: output }),
    {
      code: 'SOURCE_PENDING',
      message: '保留中のデータからはバックアップも権限の控えも作れません。',
    },
  );
  assert.equal(await pathExists(output), false);
  assert.equal(await pathExists(join(source, RESTORE_PENDING_FILE)), true);
});

// ---------------------------------------------------------------------------
// Plan analysis

test('restore access plan does not report null references as unresolved', () => {
  assert.equal(basePlan.counts.unresolved_references, 0);
  assert.deepEqual(basePlan.target_ids.unresolved_references, []);
});

test('restore access plan does not add memberships that already exist', () => {
  assert.equal(basePlan.counts.memberships_added, 0);
  assert.deepEqual(basePlan.target_ids.memberships_added, []);
});

test('restore access plan keeps approvals whose purposes all remain valid', () => {
  assert.equal(basePlan.counts.external_approvals_changed, 0);
  assert.deepEqual(basePlan.target_ids.external_approvals, []);
});

test('restore access plan does not update SCIM users whose deletion time is null', () => {
  assert.equal(basePlan.counts.scim_users_updated, 0);
  assert.deepEqual(basePlan.target_ids.scim_users_updated, []);
});

test('restore access plan rejects an inactive actor without changing restored data', async () => {
  const ledger = signedLedger(fixture.ledger, (raw) => {
    raw.tables.users.rows.find((row) => row.id === 'admin').active = 0;
  });
  const beforeDigest = await treeDigest(fixture.directory);
  await expectBackupError(
    () => planAccessApply({
      data: fixture.data, ledger, actor: 'admin', now: PLAN_NOW,
    }),
    {
      code: 'RESTORE_ACCESS_ACTOR',
      message: '実行者は控えで有効な管理者で、復元先にも存在する必要があります。',
      details: { actor: 'admin' },
    },
  );
  assert.equal(await treeDigest(fixture.directory), beforeDigest);
});

test('restore access plan does not require retained user ids to be listed under users', async () => {
  const ledger = signedLedger(fixture.ledger, (raw) => {
    raw.remaining_ids.retained.users.rows = raw.remaining_ids.retained.users.rows
      .filter((row) => row.id !== 'admin');
  });
  const beforeDigest = await treeDigest(fixture.directory);
  const plan = await planAccessApply({
    data: fixture.data, ledger, actor: 'admin', now: PLAN_NOW,
  });
  assert.equal(plan.format, ACCESS_PLAN_FORMAT);
  assert.match(plan.plan_sha256, /^[a-f0-9]{64}$/);
  assert.equal(await treeDigest(fixture.directory), beforeDigest);
});

// ---------------------------------------------------------------------------
// Apply statement construction and verification

test('apply updates a user identity without an extra ordinary user update', async (t) => {
  const { data } = await cloneFixture(t);
  const ledger = signedLedger(fixture.ledger, (raw) => {
    const row = raw.tables.users.rows.find((item) => item.id === 'alice');
    row.issuer = 'urn:test:issuer-new';
    row.subject = 'sub-alice-new';
  });
  const plan = await planAccessApply({ data, ledger, actor: 'admin', now: PLAN_NOW });
  assert.equal(plan.counts.user_identities_updated, 1);
  const result = await applyAccessApply({
    data, ledger, actor: 'admin', confirm: plan.plan_sha256, now: APPLY_NOW,
  });
  assert.equal(result.ok, true);
  const row = await rawDb(data, (db) => db.prepare(
    'SELECT issuer,subject,version FROM users WHERE id=?',
  ).get('alice'));
  assert.equal(row.issuer, 'urn:test:issuer-new');
  assert.equal(row.subject, 'sub-alice-new');
  assert.equal(row.version, 2);
});

test('apply does not repeat a deactivation already issued as a user update', async (t) => {
  const { data } = await cloneFixture(t);
  const ledger = signedLedger(fixture.ledger, (raw) => {
    raw.tables.users.rows.find((item) => item.id === 'alice').active = 0;
  });
  const plan = await planAccessApply({ data, ledger, actor: 'admin', now: PLAN_NOW });
  assert.equal(plan.counts.users_deactivated, 1);
  const result = await applyAccessApply({
    data, ledger, actor: 'admin', confirm: plan.plan_sha256, now: APPLY_NOW,
  });
  assert.equal(result.ok, true);
  const row = await rawDb(data, (db) => db.prepare(
    'SELECT active,version FROM users WHERE id=?',
  ).get('alice'));
  assert.equal(row.active, 0);
  assert.equal(row.version, 2);
});

test('apply deactivates a restored-only user without a retained-data error', async (t) => {
  const { data } = await cloneFixture(t);
  await rawDb(data, (db) => {
    db.prepare(`INSERT INTO users
      (id,active,role,department,manager_id,issuer,subject,updated_at,version)
      VALUES (?,?,?,?,NULL,?,?,?,1)`).run(
      'late-user', 1, 'agent', 'IT', 'urn:test:issuer', 'sub-late',
      '2026-01-11T00:00:00.000Z',
    );
  });
  const plan = await planAccessApply({
    data, ledger: fixture.ledger, actor: 'admin', now: PLAN_NOW,
  });
  assert.equal(plan.counts.users_deactivated, 1);
  const result = await applyAccessApply({
    data, ledger: fixture.ledger, actor: 'admin', confirm: plan.plan_sha256, now: APPLY_NOW,
  });
  assert.equal(result.ok, true);
  const row = await rawDb(data, (db) => db.prepare(
    'SELECT active,version FROM users WHERE id=?',
  ).get('late-user'));
  assert.equal(row.active, 0);
  assert.equal(row.version, 2);
});

test('apply rejects restored state changed after the precheck before writing', async (t) => {
  const { data } = await cloneFixture(t);
  const plan = await planAccessApply({
    data, ledger: fixture.ledger, actor: 'admin', now: PLAN_NOW,
  });
  const original = fs.promises.mkdtemp;
  let snapshots = 0;
  let mutated = false;
  fs.promises.mkdtemp = async (prefix, options) => {
    const created = await original.call(fs.promises, prefix, options);
    if (String(prefix).includes('surf-snapshot-')) {
      snapshots += 1;
      if (snapshots === 2 && !mutated) {
        mutated = true;
        await rawDb(data, (db) => {
          db.prepare(`INSERT INTO users
            (id,active,role,department,manager_id,issuer,subject,updated_at,version)
            VALUES (?,?,?,?,NULL,?,?,?,1)`).run(
            'late-at-apply', 1, 'agent', 'IT', 'urn:test:issuer', 'sub-late',
            '2026-01-12T00:00:00.000Z',
          );
        });
      }
    }
    return created;
  };
  syncBuiltinESMExports();
  try {
    await expectBackupError(
      () => applyAccessApply({
        data, ledger: fixture.ledger, actor: 'admin', confirm: plan.plan_sha256, now: APPLY_NOW,
      }),
      {
        code: 'RESTORE_ACCESS_PLAN_MISMATCH',
        message: '計画が変わっています。plan を実行し直し、表示された SHA-256 を指定してください。',
      },
    );
    assert.equal(mutated, true);
    const row = await rawDb(data, (db) => db.prepare(
      'SELECT active FROM users WHERE id=?',
    ).get('late-at-apply'));
    assert.equal(row.active, 1);
  } finally {
    fs.promises.mkdtemp = original;
    syncBuiltinESMExports();
  }
});

test('apply rejects a mismatched confirmation before rehearsing the batch', async (t) => {
  const { data } = await cloneFixture(t);
  await rawDb(data, (db) => {
    db.exec(`CREATE TRIGGER block_operation BEFORE INSERT ON operations
      BEGIN SELECT RAISE(ABORT, 'operations blocked'); END`);
  });
  const plan = await planAccessApply({
    data, ledger: fixture.ledger, actor: 'admin', now: PLAN_NOW,
  });
  const confirm = '0'.repeat(64);
  assert.notEqual(confirm, plan.plan_sha256);
  const beforeDigest = await treeDigest(join(data, '..'));
  await expectBackupError(
    () => applyAccessApply({
      data, ledger: fixture.ledger, actor: 'admin', confirm, now: APPLY_NOW,
    }),
    {
      code: 'RESTORE_ACCESS_PLAN_MISMATCH',
      message: '計画が変わっています。plan を実行し直し、表示された SHA-256 を指定してください。',
      details: { expected: plan.plan_sha256, received: confirm },
    },
  );
  assert.equal(await treeDigest(join(data, '..')), beforeDigest);
});

// ---------------------------------------------------------------------------
// Startup migration check

test('start skips reading an already applied migration file', async (t) => {
  const dir = await temporary(t);
  const persist = join(dir, 'data');
  const migrationsDir = join(dir, 'migrations');
  await mkdir(migrationsDir, { recursive: true });
  const sourceMigrations = join(root, 'migrations');
  for (const name of await readdir(sourceMigrations)) {
    if (/^\d+_.+\.sql$/.test(name) && name !== '0054_policy_clauses.sql') {
      await cp(join(sourceMigrations, name), join(migrationsDir, name));
    }
  }
  await writeFile(
    join(migrationsDir, '0000_prepare.sql'),
    "INSERT INTO local_migrations(version) VALUES ('9999_probe.sql');\n",
  );
  await mkdir(join(migrationsDir, '9999_probe.sql'), { recursive: true });
  const app = await start({
    environment: 'development',
    persist,
    migrationsDir,
  });
  try {
    assert.ok(app.url);
    const row = await app.db.prepare(
      "SELECT 1 AS present FROM local_migrations WHERE version='9999_probe.sql'",
    ).first();
    assert.equal(row?.present, 1);
  } finally {
    await app.mf.dispose();
  }
});
