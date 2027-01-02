import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { withPersistence } from '../local/backup-snapshot.mjs';
import {
  RESTORE_FORMAT, RESTORE_PENDING_FILE, RESTORE_PENDING_FORMAT, RESTORE_REPORT_FILE,
  RESTORE_STATE_FILE, digestJson, pathExists, sha256Hex,
} from '../local/backup-common.mjs';
import {
  DELETED_ROW_TABLES, RETAINED_TABLE_KEYS, STATE_TABLE_KEYS, assertLedgerLocation,
  assertNoBackupChildren, buildAccessLedger, exportAccessLedger, planAccessApply,
  readLedgerFile, validateLedger,
} from '../local/restore-access.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const MANIFEST = 'a'.repeat(64);
const BACKUP_ID = 'backup-1';
const BACKUP_CREATED = '2026-01-10T00:00:00.000Z';
const LEDGER_TIME = Date.parse('2026-02-01T00:00:00.000Z');
const IDENTITY_CONFLICT_MESSAGE =
  '控えにない利用者が、控えの利用者と同じログインの紐付けを持っています。バックアップより後に作った控えを指定してください。';

let base;
let fixture;
let companyData;

function makeEmptyLedger() {
  const entry = () => ({ present: true, columns: [], rows: [] });
  return {
    format: 'surf-restore-access',
    format_version: 1,
    company: null,
    created_at: '2026-01-01T00:00:00.000Z',
    last_operation_at: null,
    operation_ids: [],
    tables: Object.fromEntries(STATE_TABLE_KEYS.map((key) => [key, entry()])),
    remaining_ids: {
      deleted: Object.fromEntries(Object.keys(DELETED_ROW_TABLES).map((key) => [key, entry()])),
      retained: Object.fromEntries(Object.keys(RETAINED_TABLE_KEYS).map((key) => [key, entry()])),
    },
  };
}

function resignLedger(raw) {
  delete raw.sha256;
  raw.sha256 = digestJson(raw);
  return raw;
}

function signedLedger(baseLedger, mutate) {
  const raw = structuredClone(baseLedger);
  delete raw.sha256;
  if (mutate) mutate(raw);
  return resignLedger(raw);
}

async function expectBackupError(run, expected) {
  let error;
  try {
    await run();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'expected the call to reject');
  assert.equal(error.name, 'BackupError');
  assert.equal(error.code, expected.code);
  if (expected.message !== undefined) assert.equal(error.message, expected.message);
  if (expected.details !== undefined) assert.deepEqual(error.details, expected.details);
  return error;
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

async function expectNoWrites(directory, run) {
  const beforeDigest = await treeDigest(directory);
  const result = await run();
  assert.equal(await treeDigest(directory), beforeDigest, 'restored files changed');
  return result;
}

async function expectRejectNoWrites(directory, run, expected) {
  const beforeDigest = await treeDigest(directory);
  await expectBackupError(run, expected);
  assert.equal(await treeDigest(directory), beforeDigest, 'restored files changed');
}

async function writeMetadataFiles(directory, options = {}) {
  const {
    reportId = 'report-1', backupId = BACKUP_ID, manifest = MANIFEST,
    backupCreated = BACKUP_CREATED, reportStatus = 'verified', summary = { failed: 0 },
    reportMutate, stateMutate, removeState = false, removeReport = false,
  } = options;
  const report = {
    id: reportId,
    backup_id: backupId,
    manifest_sha256: manifest,
    source_created_at: backupCreated,
    status: reportStatus,
    summary: { ...summary },
  };
  if (reportMutate) reportMutate(report);
  await mkdir(directory, { recursive: true });
  const reportPath = join(directory, RESTORE_REPORT_FILE);
  const reportBytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  if (!removeReport) await writeFile(reportPath, reportBytes);
  const state = {
    format: RESTORE_FORMAT,
    format_version: 1,
    backup_id: backupId,
    backup_manifest_sha256: manifest,
    report_id: reportId,
    report_sha256: removeReport ? '0'.repeat(64) : sha256Hex(reportBytes),
    status: 'complete',
    phase: 'complete',
  };
  if (stateMutate) stateMutate(state);
  const statePath = join(directory, RESTORE_STATE_FILE);
  if (!removeState) await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  return { report, state, reportPath, statePath };
}

async function writePendingMarker(data, details = {}) {
  const marker = {
    format: RESTORE_PENDING_FORMAT,
    backup_id: BACKUP_ID,
    backup_created_at: BACKUP_CREATED,
    manifest_sha256: MANIFEST,
    ...details,
  };
  await writeFile(join(data, RESTORE_PENDING_FILE), `${JSON.stringify(marker, null, 2)}\n`);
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
  `CREATE TABLE surf_restore_pending (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), backup_id TEXT NOT NULL,
    backup_created_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`,
];

async function createBaseFixture() {
  const directory = join(base, 'base');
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
      db.prepare(`INSERT INTO governance_auditor_grants (id,user_id) VALUES
        ('g1','admin'), ('g2','ghost-user')`),
      db.prepare(`INSERT INTO governance_auditor_revocations
        (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at) VALUES
        ('r1','g1','admin','admin','2026-01-02T00:00:00.000Z','','e1','2026-01-02T00:00:00.000Z')`),
      db.prepare(`INSERT INTO policy_versions (id,code,revision) VALUES ('pol-1','P-1',1)`),
      db.prepare(`INSERT INTO policy_withdrawals (code,version_id,actor_id,reason,withdrawn_at) VALUES
        ('P-1','pol-1','admin','','2026-01-03T00:00:00.000Z')`),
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

async function createVariant(name, mutate) {
  const source = fixture.directory;
  const directory = join(base, `variant-${name}`);
  await cp(source, directory, { recursive: true });
  const data = join(directory, 'data');
  if (mutate) await withPersistence(data, {}, mutate);
  return { directory, data };
}

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'surf-restore-access-guards-'));
  fixture = await createBaseFixture();
  companyData = join(base, 'company-data');
  await mkdir(companyData, { recursive: true });
  await withPersistence(companyData, {}, async ({ db }) => {
    await db.prepare(`CREATE TABLE surf_company (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), company TEXT NOT NULL,
      pair TEXT NOT NULL, run TEXT)`).run();
  });
});

after(async () => {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('restore access ledger entries reject malformed table shapes', async (t) => {
  const entryMessage = '控えの users の形式が不正です。';
  const rowMessage = '控えの users の行が不正です。';
  const functionEntry = Object.assign(function empty() {}, {
    present: true, columns: [], rows: [],
  });
  const arrayEntry = Object.assign([], { present: true, columns: [], rows: [] });
  const cases = [
    { name: 'null table entry', entry: null, message: entryMessage },
    { name: 'non-object table entry', entry: functionEntry, message: entryMessage },
    { name: 'array table entry', entry: arrayEntry, message: entryMessage },
    { name: 'non-boolean present flag', entry: { present: 'yes', columns: [], rows: [] }, message: entryMessage },
    { name: 'non-array columns', entry: { present: true, columns: null, rows: [] }, message: entryMessage },
    { name: 'non-array rows', entry: { present: true, columns: [], rows: null }, message: entryMessage },
    { name: 'null row', entry: { present: true, columns: [], rows: [null] }, message: rowMessage },
    { name: 'primitive row', entry: { present: true, columns: [], rows: [42] }, message: rowMessage },
    { name: 'array row', entry: { present: true, columns: [], rows: [[]] }, message: rowMessage },
  ];
  for (const item of cases) {
    await t.test(item.name, () => {
      const raw = makeEmptyLedger();
      raw.tables.users = item.entry;
      resignLedger(raw);
      assert.throws(
        () => validateLedger(raw),
        (error) => {
          assert.equal(error.name, 'BackupError');
          assert.equal(error.code, 'LEDGER_FORMAT');
          assert.equal(error.message, item.message);
          return true;
        },
      );
    });
  }
});

test('restore access ledger validation rejects malformed top-level fields', async (t) => {
  const signed = (mutate) => {
    const raw = makeEmptyLedger();
    mutate(raw);
    return resignLedger(raw);
  };
  const cases = [
    { name: 'missing raw ledger', value: null, code: 'LEDGER_FORMAT', message: '権限の控えが読み取れません。' },
    { name: 'primitive raw ledger', value: 'bad', code: 'LEDGER_FORMAT', message: '権限の控えが読み取れません。' },
    { name: 'array raw ledger', value: [], code: 'LEDGER_FORMAT', message: '権限の控えが読み取れません。' },
    {
      name: 'non-string digest',
      value: (() => {
        const raw = makeEmptyLedger();
        resignLedger(raw);
        raw.sha256 = new String('a'.repeat(64));
        return raw;
      })(),
      code: 'LEDGER_SHA256',
      message: '権限の控えの SHA-256 がありません。',
    },
    {
      name: 'malformed digest',
      value: (() => {
        const raw = makeEmptyLedger();
        resignLedger(raw);
        raw.sha256 = 'abc';
        return raw;
      })(),
      code: 'LEDGER_SHA256',
      message: '権限の控えの SHA-256 がありません。',
    },
    {
      name: 'invalid company type',
      value: signed((raw) => { raw.company = 42; }),
      code: 'LEDGER_FORMAT',
      message: '控えの会社IDが不正です。',
    },
    {
      name: 'non-string created time',
      value: signed((raw) => { raw.created_at = ['2026-01-01T00:00:00.000Z']; }),
      code: 'LEDGER_FORMAT',
      message: '控えの作成時刻が不正です。',
    },
    {
      name: 'unparseable created time',
      value: signed((raw) => { raw.created_at = 'not-a-date'; }),
      code: 'LEDGER_FORMAT',
      message: '控えの作成時刻が不正です。',
    },
    {
      name: 'unparseable last operation time',
      value: signed((raw) => { raw.last_operation_at = 'not-a-date'; }),
      code: 'LEDGER_FORMAT',
      message: '控えの最終操作時刻が不正です。',
    },
    {
      name: 'non-array operation ids',
      value: signed((raw) => { raw.operation_ids = { some: () => false }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの操作一覧が不正です。',
    },
    {
      name: 'non-string operation id',
      value: signed((raw) => { raw.operation_ids = ['ok', 7]; }),
      code: 'LEDGER_FORMAT',
      message: '控えの操作一覧が不正です。',
    },
    {
      name: 'missing tables',
      value: signed((raw) => { raw.tables = null; }),
      code: 'LEDGER_FORMAT',
      message: '控えに状態の表がありません。',
    },
    {
      name: 'primitive tables',
      value: signed((raw) => { raw.tables = 'bad'; }),
      code: 'LEDGER_FORMAT',
      message: '控えに状態の表がありません。',
    },
    {
      name: 'array tables',
      value: signed((raw) => { raw.tables = []; }),
      code: 'LEDGER_FORMAT',
      message: '控えに状態の表がありません。',
    },
    {
      name: 'missing remaining ids',
      value: signed((raw) => { raw.remaining_ids = null; }),
      code: 'LEDGER_FORMAT',
      message: '控えに残っているIDの一覧がありません。',
    },
    {
      name: 'primitive remaining ids',
      value: signed((raw) => { raw.remaining_ids = 'bad'; }),
      code: 'LEDGER_FORMAT',
      message: '控えに残っているIDの一覧がありません。',
    },
    {
      name: 'array remaining ids',
      value: signed((raw) => { raw.remaining_ids = []; }),
      code: 'LEDGER_FORMAT',
      message: '控えに残っているIDの一覧がありません。',
    },
    {
      name: 'missing deleted map',
      value: signed((raw) => { raw.remaining_ids.deleted = null; }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted の一覧がありません。',
    },
    {
      name: 'primitive deleted map',
      value: signed((raw) => { raw.remaining_ids.deleted = 'bad'; }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted の一覧がありません。',
    },
    {
      name: 'array deleted map',
      value: signed((raw) => { raw.remaining_ids.deleted = []; }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted の一覧がありません。',
    },
    {
      name: 'missing deleted table entry',
      value: signed((raw) => { delete raw.remaining_ids.deleted.asset_relations; }),
      code: 'LEDGER_TABLE_MISSING',
      message: '控えに asset_relations の表がありません。',
      details: { table: 'asset_relations' },
    },
    {
      name: 'null retention',
      value: signed((raw) => { raw.retention = null; }),
      code: 'LEDGER_FORMAT',
      message: '控えの保持削除の形式が不正です。',
    },
    {
      name: 'array retention',
      value: signed((raw) => { raw.retention = []; }),
      code: 'LEDGER_FORMAT',
      message: '控えの保持削除の形式が不正です。',
    },
    {
      name: 'extra retention key',
      value: signed((raw) => { raw.retention = { deleted_cutoffs: {}, extra: true }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの保持削除の形式が不正です。',
    },
    {
      name: 'non-object deleted cutoffs',
      value: signed((raw) => { raw.retention = { deleted_cutoffs: [] }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted_cutoffs の形式が不正です。',
    },
    {
      name: 'deleted cutoff for an unknown kind',
      value: signed((raw) => {
        raw.retention = { deleted_cutoffs: { temporary: '2026-01-01T00:00:00.000Z' } };
      }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted_cutoffs の値が不正です。',
      details: { kind: 'temporary' },
    },
    {
      name: 'deleted cutoff with a date-only value',
      value: signed((raw) => {
        raw.retention = { deleted_cutoffs: { ticket: '2026-01-01' } };
      }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted_cutoffs の値が不正です。',
      details: { kind: 'ticket' },
    },
    {
      name: 'deleted cutoff that is not a real calendar instant',
      value: signed((raw) => {
        raw.retention = { deleted_cutoffs: { ticket: '2026-02-30T00:00:00.000Z' } };
      }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted_cutoffs の値が不正です。',
      details: { kind: 'ticket' },
    },
    ...[null, 5].map((value) => ({
      name: `deleted cutoffs given as ${value}`,
      value: signed((raw) => { raw.retention = { deleted_cutoffs: value }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted_cutoffs の形式が不正です。',
    })),
    ...['+010000-01-01T00:00:00.000Z', '2026-13-01T00:00:00.000Z',
      ['2026-01-01T00:00:00.000Z']].map((value) => ({
      name: `deleted cutoff given as ${JSON.stringify(value)}`,
      value: signed((raw) => { raw.retention = { deleted_cutoffs: { ticket: value } }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの deleted_cutoffs の値が不正です。',
      details: { kind: 'ticket' },
    })),
    {
      name: 'end dates without deleted cutoffs',
      value: signed((raw) => { raw.retention = { ended: [] }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの保持削除の形式が不正です。',
    },
    {
      name: 'end dates that are not a list',
      value: signed((raw) => { raw.retention = { deleted_cutoffs: {}, ended: {} }; }),
      code: 'LEDGER_FORMAT',
      message: '控えの終わりの日の形式が不正です。',
    },
  ];
  for (const item of cases) {
    await t.test(item.name, () => {
      assert.throws(
        () => validateLedger(item.value),
        (error) => {
          assert.equal(error.name, 'BackupError');
          assert.equal(error.code, item.code);
          assert.equal(error.message, item.message);
          if (item.details) assert.deepEqual(error.details, item.details);
          return true;
        },
      );
    });
  }
});

test('restore access ledger keeps old ledgers readable and accepts valid deleted cutoffs', () => {
  const old = makeEmptyLedger();
  assert.equal(validateLedger(resignLedger(old)).retention, undefined);
  const withRetention = makeEmptyLedger();
  withRetention.retention = {
    deleted_cutoffs: {
      audit: '2026-01-02T03:04:05.678Z',
      ticket: '2026-01-01T00:00:00.000Z',
    },
  };
  const accepted = validateLedger(resignLedger(withRetention));
  assert.deepEqual(accepted.retention.deleted_cutoffs, {
    audit: '2026-01-02T03:04:05.678Z',
    ticket: '2026-01-01T00:00:00.000Z',
  });
});

test('readLedgerFile rejects a missing ledger without creating a file', async () => {
  const missing = join(base, 'missing-ledger.json');
  await expectBackupError(() => readLedgerFile(missing), {
    code: 'LEDGER_MISSING',
    message: `権限の控えが見つかりません: ${resolve(missing)}`,
  });
  assert.equal(await pathExists(missing), false);
});

test('ledger output guards reject missing paths, source containment and unreadable paths', async (t) => {
  await t.test('source is required', async () => {
    const output = join(base, 'missing-source-output.json');
    await expectBackupError(() => assertLedgerLocation({ path: output }), {
      code: 'SOURCE_REQUIRED',
      message: '控えの取得元を指定してください。',
    });
    assert.equal(await pathExists(output), false);
  });
  await t.test('output path is required', async () => {
    await expectBackupError(() => assertLedgerLocation({ source: base }), {
      code: 'OUTPUT_REQUIRED',
      message: '控えの保存先を指定してください。',
    });
  });
  await t.test('filesystem root as source contains every output', async () => {
    const output = join(base, 'root-source-output.json');
    await expectBackupError(() => assertLedgerLocation({ source: '/', path: output }), {
      code: 'OUTPUT_IN_SOURCE',
      message: '権限の控えは取得元のデータの中に書けません。',
    });
    assert.equal(await pathExists(output), false);
  });
  await t.test('unexpected path resolution error is propagated', async () => {
    const output = join(base, 'long-source-output.json');
    const longSource = join(base, 'a'.repeat(300));
    let error;
    try {
      await assertLedgerLocation({ source: longSource, path: output });
    } catch (caught) {
      error = caught;
    }
    assert.ok(error);
    assert.notEqual(error.name, 'BackupError');
    assert.equal(error.code, 'ENAMETOOLONG');
    assert.equal(await pathExists(output), false);
  });
});

test('backup child directory guard accepts missing paths and regular files', async (t) => {
  await t.test('missing path returns', async () => {
    const missing = join(base, 'not-a-directory-yet');
    assert.equal(await assertNoBackupChildren(missing), undefined);
    assert.equal(await pathExists(missing), false);
  });
  await t.test('regular file returns without reading children', async () => {
    const file = join(base, 'plain-file.txt');
    await writeFile(file, 'keep');
    assert.equal(await assertNoBackupChildren(file), undefined);
    assert.equal(await readFile(file, 'utf8'), 'keep');
    assert.equal((await stat(file)).isFile(), true);
  });
});

test('exportAccessLedger validates required inputs and source company settings', async (t) => {
  await t.test('source is required', async () => {
    const output = join(base, 'export-no-source.json');
    await expectBackupError(() => exportAccessLedger({ out: output }), {
      code: 'SOURCE_REQUIRED',
      message: '控えの取得元を指定してください。',
    });
    assert.equal(await pathExists(output), false);
  });
  await t.test('output is required', async () => {
    const source = join(base, 'export-missing-source');
    await expectBackupError(() => exportAccessLedger({ source }), {
      code: 'OUTPUT_REQUIRED',
      message: '控えの保存先を指定してください。',
    });
    assert.equal(await pathExists(source), false);
  });
  await t.test('source directory must exist', async () => {
    const source = join(base, 'export-missing-source-dir');
    const output = join(base, 'export-missing-source.json');
    await expectBackupError(() => exportAccessLedger({ source, out: output }), {
      code: 'SOURCE_MISSING',
      message: `控えの取得元が見つかりません: ${resolve(source)}`,
    });
    assert.equal(await pathExists(output), false);
  });
  await t.test('company data requires a company id', async () => {
    const output = join(base, 'export-company-missing.json');
    await expectRejectNoWrites(companyData, () => exportAccessLedger({
      source: companyData, out: output,
    }), {
      code: 'COMPANY_REQUIRED',
      message: '会社別のデータには SURF_COMPANY_ID を指定してください。',
    });
    assert.equal(await pathExists(output), false);
  });
});

test('planAccessApply validates required arguments and the data directory', async (t) => {
  const ledger = resignLedger(makeEmptyLedger());
  const missingData = join(base, 'plan-no-data-dir');
  const cases = [
    {
      name: 'data is required',
      args: { ledger, actor: 'admin' },
      expected: { code: 'DATA_REQUIRED', message: '復元先の data を指定してください。' },
    },
    {
      name: 'ledger is required',
      args: { data: missingData, actor: 'admin' },
      expected: { code: 'LEDGER_REQUIRED', message: '権限の控えを指定してください。' },
    },
    {
      name: 'empty actor is rejected',
      args: { data: missingData, ledger, actor: '' },
      expected: { code: 'ACTOR_REQUIRED', message: '管理者のIDを指定してください。' },
    },
    {
      name: 'non-string actor is rejected',
      args: { data: missingData, ledger, actor: 42 },
      expected: { code: 'ACTOR_REQUIRED', message: '管理者のIDを指定してください。' },
    },
    {
      name: 'missing data directory is rejected',
      args: { data: missingData, ledger, actor: 'admin' },
      expected: {
        code: 'DATA_MISSING',
        message: `復元先の data が見つかりません: ${resolve(missingData)}`,
      },
    },
  ];
  for (const item of cases) {
    await t.test(item.name, async () => {
      await expectBackupError(() => planAccessApply(item.args), item.expected);
      assert.equal(await pathExists(missingData), false);
    });
  }
});

test('restore metadata validation rejects incomplete or inconsistent records', async (t) => {
  const ledger = resignLedger(makeEmptyLedger());
  const cases = [
    {
      name: 'missing state file',
      options: { removeState: true },
      expected: {
        code: 'RESTORE_STATE_MISSING',
        message: '復元の状態ファイルが見つかりません。復元先の data を指定してください。',
      },
    },
    {
      name: 'missing report file',
      options: { removeReport: true },
      expected: { code: 'RESTORE_REPORT_MISSING', message: '復元照合レポートが見つかりません。' },
    },
    {
      name: 'wrong state format',
      options: { stateMutate: (state) => { state.format = 'another-format'; } },
      expected: { code: 'RESTORE_NOT_COMPLETE', message: '復元と照合が完了していません。' },
    },
    {
      name: 'incomplete state status',
      options: { stateMutate: (state) => { state.status = 'running'; } },
      expected: { code: 'RESTORE_NOT_COMPLETE', message: '復元と照合が完了していません。' },
    },
    {
      name: 'incomplete state phase',
      options: { stateMutate: (state) => { state.phase = 'verify'; } },
      expected: { code: 'RESTORE_NOT_COMPLETE', message: '復元と照合が完了していません。' },
    },
    {
      name: 'unverified report',
      options: { reportMutate: (report) => { report.status = 'failed'; } },
      expected: { code: 'RESTORE_VERIFY_FAILED', message: '復元の照合に成功していません。' },
    },
    {
      name: 'report digest mismatch',
      options: { stateMutate: (state) => { state.report_sha256 = '0'.repeat(64); } },
      expected: {
        code: 'RESTORE_REPORT_INVALID',
        message: '復元照合レポートのハッシュが一致しません。',
      },
    },
    {
      name: 'report id mismatch',
      options: { stateMutate: (state) => { state.report_id = 'another-report'; } },
      expected: {
        code: 'RESTORE_REPORT_INVALID',
        message: '復元照合レポートの ID が一致しません。',
      },
    },
    {
      name: 'backup id mismatch',
      options: { stateMutate: (state) => { state.backup_id = 'another-backup'; } },
      expected: {
        code: 'RESTORE_REPORT_INVALID',
        message: '復元の状態と照合レポートが一致しません。',
      },
    },
    {
      name: 'backup manifest mismatch',
      options: { stateMutate: (state) => { state.backup_manifest_sha256 = 'b'.repeat(64); } },
      expected: {
        code: 'RESTORE_REPORT_INVALID',
        message: '復元の状態と照合レポートが一致しません。',
      },
    },
    {
      name: 'non-string source creation time',
      options: {
        reportMutate: (report) => { report.source_created_at = ['2026-01-01T00:00:00.000Z']; },
      },
      expected: {
        code: 'RESTORE_REPORT_INVALID',
        message: 'バックアップの作成時刻がありません。',
      },
    },
    {
      name: 'unparseable source creation time',
      options: { reportMutate: (report) => { report.source_created_at = 'not-a-date'; } },
      expected: {
        code: 'RESTORE_REPORT_INVALID',
        message: 'バックアップの作成時刻がありません。',
      },
    },
  ];
  for (const [index, item] of cases.entries()) {
    await t.test(item.name, async () => {
      const target = join(base, `metadata-${index}`);
      await writeMetadataFiles(target, item.options);
      const data = join(target, 'data');
      await mkdir(data, { recursive: true });
      const output = join(target, 'must-not-appear.json');
      await expectRejectNoWrites(target, () => planAccessApply({
        data, ledger, actor: 'admin',
      }), item.expected);
      assert.equal(await pathExists(output), false);
    });
  }
});

test('restore access command line rejects unknown arguments and missing option values', async (t) => {
  const script = join(root, 'local/restore-access.mjs');
  const run = (args) => spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, SURF_ENVIRONMENT: 'development', NO_COLOR: '1' },
  });
  const cases = [
    {
      name: 'unknown positional argument',
      args: ['export', 'bad'],
      code: 'ARGUMENT_INVALID',
      message: '不明な引数: bad',
    },
    {
      name: 'empty option value',
      args: ['export', '--source', ''],
      code: 'ARGUMENT_REQUIRED',
      message: '--source を指定してください。',
    },
    {
      name: 'flag without option value',
      args: ['export', '--source', '--out', join(base, 'cli-flag-output.json')],
      code: 'ARGUMENT_REQUIRED',
      message: '--source を指定してください。',
    },
    {
      name: 'export command reaches export validation',
      args: ['export', '--source', join(base, 'cli-missing-source'),
        '--out', join(base, 'cli-export-output.json')],
      code: 'SOURCE_MISSING',
      message: `控えの取得元が見つかりません: ${resolve(join(base, 'cli-missing-source'))}`,
    },
  ];
  for (const item of cases) {
    await t.test(item.name, async () => {
      const result = run(item.args);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      const body = JSON.parse(result.stderr.trim());
      assert.equal(body.ok, false);
      assert.equal(body.code, item.code);
      assert.equal(body.message, item.message);
      assert.equal(body.details, null);
    });
  }
  assert.equal(await pathExists(join(base, 'cli-flag-output.json')), false);
  assert.equal(await pathExists(join(base, 'cli-export-output.json')), false);
});

test('restore access planning guards reject mismatches without changing restored data', async (t) => {
  const approvalSource = await createVariant('approvals', async ({ db }) => {
    await db.prepare(`INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(1, 'openai', 'restored-endpoint', 'model-1',
        JSON.stringify({ draft: ['a'] }), 'event-approval', '2026-01-05T00:00:00.000Z').run();
  });
  const duplicateUsersSource = await createVariant('duplicate-users', async ({ db }) => {
    await db.batch([
      db.prepare('DROP TABLE users'),
      db.prepare(`CREATE TABLE users (
        id TEXT, active INTEGER, role TEXT, department TEXT, manager_id TEXT,
        issuer TEXT, subject TEXT, updated_at TEXT, version INTEGER)`),
      db.prepare(`INSERT INTO users
        (id,active,role,department,manager_id,issuer,subject,updated_at,version) VALUES
        ('admin',1,'admin','総務',NULL,'urn:test:issuer','sub-admin','2026-01-01T00:00:00.000Z',1),
        ('alice',1,'admin','IT',NULL,'urn:test:issuer','sub-alice','2026-01-01T00:00:00.000Z',1),
        ('bob',1,'agent','IT',NULL,'urn:test:issuer','sub-bob','2026-01-01T00:00:00.000Z',1),
        ('ghost',1,'agent','IT',NULL,'urn:test:issuer','sub-ghost','2026-01-01T00:00:00.000Z',1),
        ('ghost',1,'agent','IT',NULL,'urn:test:issuer','sub-ghost','2026-01-01T00:00:00.000Z',1)`),
    ]);
  });
  const attachmentSource = await createVariant('attachment-without-parent', async ({ db }) => {
    await db.batch([
      db.prepare('CREATE TABLE attachments (id TEXT PRIMARY KEY)'),
      db.prepare("INSERT INTO attachments (id) VALUES ('file-unknown')"),
    ]);
  });
  const noAssistModesSource = await createVariant('no-assist-modes', async ({ db }) => {
    await db.prepare('DROP TABLE assist_modes').run();
  });

  const approvalRow = (overrides = {}) => ({
    version: 1, provider: 'openai', endpoint: 'restored-endpoint', model: 'model-1',
    scope: JSON.stringify({ draft: ['a'] }), created_at: '2026-01-05T00:00:00.000Z',
    ...overrides,
  });
  const restoredScim = (id) => fixture.ledger.tables.surf_scim_users.rows.find((row) => row.id === id);

  const scenarios = [
    {
      name: 'inspectRestored rejects a different requested company',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => fixture.ledger,
      args: { company: 'alpha' },
      error: {
        code: 'RESTORE_ACCESS_COMPANY_MISMATCH',
        message: '権限の控えと復元先の会社が一致しません。',
        details: { expected: 'alpha', actual: null },
      },
    },
    {
      name: 'assertTableLedger rejects a ledger table marked absent',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.users.present = false;
      }),
      error: {
        code: 'LEDGER_TABLE_MISSING',
        message: '控えに users の表がありません。',
        details: { table: 'users' },
      },
    },
    {
      name: 'sharedPurposes narrows approvals when the ledger has no provider row',
      data: () => approvalSource.data,
      tree: () => approvalSource.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.assist_external_approvals.rows = [];
      }),
      check: (plan) => {
        assert.equal(plan.counts.external_approvals_changed, 1);
        assert.deepEqual(plan.target_ids.external_approvals, [{ provider: 'openai', purposes: [] }]);
      },
    },
    {
      name: 'sharedPurposes narrows approvals when endpoints differ',
      data: () => approvalSource.data,
      tree: () => approvalSource.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.assist_external_approvals.rows = [
          approvalRow({ endpoint: 'ledger-endpoint' }),
        ];
      }),
      check: (plan) => {
        assert.equal(plan.counts.external_approvals_changed, 1);
        assert.deepEqual(plan.target_ids.external_approvals, [{ provider: 'openai', purposes: [] }]);
      },
    },
    {
      name: 'sharedPurposes narrows approvals when models differ',
      data: () => approvalSource.data,
      tree: () => approvalSource.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.assist_external_approvals.rows = [
          approvalRow({ model: 'ledger-model' }),
        ];
      }),
      check: (plan) => {
        assert.equal(plan.counts.external_approvals_changed, 1);
        assert.deepEqual(plan.target_ids.external_approvals, [{ provider: 'openai', purposes: [] }]);
      },
    },
    {
      name: 'parseScope treats an array scope as empty instead of parsing its text',
      data: () => approvalSource.data,
      tree: () => approvalSource.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.assist_external_approvals.rows = [
          approvalRow({ scope: ['{"draft":["a"]}'] }),
        ];
      }),
      check: (plan) => {
        assert.equal(plan.counts.external_approvals_changed, 1);
        assert.deepEqual(plan.target_ids.external_approvals, [{ provider: 'openai', purposes: [] }]);
      },
    },
    {
      name: 'automationMustStop pauses automation for a paused ledger mode',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.assist_modes.rows = [{ version: 1, mode: 'paused' }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.assist_paused, 1);
      },
    },
    {
      name: 'a grant of a person missing from the restored data is not revoked',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.governance_auditor_grants.rows = [];
      }),
      check: (plan) => {
        assert.deepEqual(plan.target_ids.auditor_revocations_added, []);
      },
    },
    {
      name: 'a missing attachment whose parent cannot be read is not taken as expired',
      data: () => attachmentSource.data,
      tree: () => attachmentSource.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.retention = { deleted_cutoffs: { ticket: '2026-01-01T00:00:00.000Z' } };
        raw.remaining_ids.retained.attachments = { present: true, columns: ['id'], rows: [] };
      }),
      error: { code: 'RESTORE_ACCESS_RETAINED_DATA_MISSING' },
    },
    {
      name: 'clear keeps an omitted optional manager field out of unresolved references',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        delete raw.tables.users.rows.find((row) => row.id === 'admin').manager_id;
      }),
      check: (plan) => {
        assert.equal(plan.counts.unresolved_references, 0);
        assert.deepEqual(plan.target_ids.unresolved_references, []);
      },
    },
    {
      name: 'actor must exist in the ledger',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => fixture.ledger,
      args: { actor: 'ghost' },
      error: {
        code: 'RESTORE_ACCESS_ACTOR',
        message: '実行者は控えで有効な管理者で、復元先にも存在する必要があります。',
        details: { actor: 'ghost' },
      },
    },
    {
      name: 'actor must be active in the ledger',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.users.rows.find((row) => row.id === 'admin').active = 0;
      }),
      error: {
        code: 'RESTORE_ACCESS_ACTOR',
        message: '実行者は控えで有効な管理者で、復元先にも存在する必要があります。',
        details: { actor: 'admin' },
      },
    },
    {
      name: 'actor must be an administrator in the ledger',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.users.rows.find((row) => row.id === 'admin').role = 'agent';
      }),
      error: {
        code: 'RESTORE_ACCESS_ACTOR',
        message: '実行者は控えで有効な管理者で、復元先にも存在する必要があります。',
        details: { actor: 'admin' },
      },
    },
    {
      name: 'actor must exist in restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.users.rows.push({
          id: 'ledger-only', active: 1, role: 'admin', department: 'IT', manager_id: null,
          issuer: 'urn:test:issuer', subject: 'sub-ledger-only',
        });
      }),
      args: { actor: 'ledger-only' },
      error: {
        code: 'RESTORE_ACCESS_ACTOR',
        message: '実行者は控えで有効な管理者で、復元先にも存在する必要があります。',
        details: { actor: 'ledger-only' },
      },
    },
    {
      name: 'identity updates reject duplicate target links',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        for (const id of ['alice', 'bob']) {
          const row = raw.tables.users.rows.find((item) => item.id === id);
          row.issuer = 'urn:test:issuer';
          row.subject = 'same-target-subject';
        }
      }),
      error: {
        code: 'RESTORE_ACCESS_IDENTITY_CONFLICT',
        message: '控えの利用者に同じログインの紐付けが重複しています。',
      },
    },
    {
      name: 'deactivation list is deduplicated for repeated restored user rows',
      data: () => duplicateUsersSource.data,
      tree: () => duplicateUsersSource.directory,
      ledger: () => fixture.ledger,
      check: (plan) => {
        assert.equal(plan.counts.users_deactivated, 1);
        assert.deepEqual(plan.target_ids.deactivate_users, ['ghost']);
      },
    },
    {
      name: 'membership additions skip a missing restored user',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.memberships.rows = [{ user_id: 'ghost', group_id: 'helpdesk' }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.memberships_added, 0);
        assert.deepEqual(plan.target_ids.memberships_added, []);
      },
    },
    {
      name: 'membership additions skip a missing restored group',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.memberships.rows = [{ user_id: 'admin', group_id: 'ghost-group' }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.memberships_added, 0);
        assert.deepEqual(plan.target_ids.memberships_added, []);
      },
    },
    {
      name: 'catalog owners skip an item that is not in the catalog',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.catalog_owners.rows = [{ item_id: 'ghost-item', approver_id: 'admin' }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.catalog_owners_changed, 0);
        assert.deepEqual(plan.target_ids.catalog_owners, []);
      },
    },
    {
      name: 'catalog managers skip a user missing from restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.catalog_managers.rows = [{ user_id: 'ghost-user', approver_id: 'admin' }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.catalog_managers_changed, 0);
        assert.deepEqual(plan.target_ids.catalog_managers, []);
      },
    },
    {
      name: 'delegation state outside active and cancelled is rejected',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.catalog_approval_delegations.rows = [{ id: 'deleg-1', state: 'invalid' }];
      }),
      error: { code: 'LEDGER_FORMAT', message: '控えの委任の状態が不正です。' },
    },
    {
      name: 'auditor revocation already present in restored data is skipped',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => fixture.ledger,
      check: (plan) => {
        assert.equal(plan.counts.auditor_revocations_added, 0);
        assert.deepEqual(plan.target_ids.auditor_revocations_added, []);
      },
    },
    {
      name: 'auditor revocation skips a grant missing from restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.governance_auditor_revocations.rows = [{
          grant_id: 'g3', user_id: 'admin', revoked_by: 'admin',
          revoked_at: '2026-01-05T00:00:00.000Z',
        }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.auditor_revocations_added, 0);
        assert.deepEqual(plan.target_ids.auditor_revocations_added, []);
      },
    },
    {
      name: 'auditor revocation skips when neither recorded user exists',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.governance_auditor_revocations.rows = [{
          grant_id: 'g2', user_id: 'ledger-ghost', revoked_by: 'admin',
          revoked_at: '2026-01-05T00:00:00.000Z',
        }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.auditor_revocations_added, 0);
        assert.deepEqual(plan.target_ids.auditor_revocations_added, []);
      },
    },
    {
      name: 'automation stop requires the restored assist_modes table',
      data: () => noAssistModesSource.data,
      tree: () => noAssistModesSource.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.assist_modes.rows = [{ version: 1, mode: 'paused' }];
      }),
      error: {
        code: 'RESTORE_SCHEMA_MISMATCH',
        message: '復元先に AI の停止を記録する表がないため、控えの停止を反映できません。',
        details: { table: 'assist_modes' },
      },
    },
    {
      name: 'external stops require the restored external_stops table',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.external_stops = {
          present: true,
          columns: ['version', 'kind', 'target', 'stopped', 'created_at'],
          rows: [{
            version: 1, kind: 'case', target: 'desk', stopped: 1,
            created_at: '2026-01-05T00:00:00.000Z',
          }],
        };
      }),
      error: {
        code: 'RESTORE_SCHEMA_MISMATCH',
        message: '復元先に外部の停止を記録する表がないため、控えの停止を反映できません。',
        details: { table: 'external_stops' },
      },
    },
    {
      name: 'policy withdrawal already present in restored data is skipped',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => fixture.ledger,
      check: (plan) => {
        assert.equal(plan.counts.policy_withdrawals_added, 0);
        assert.deepEqual(plan.target_ids.policy_withdrawals, []);
      },
    },
    {
      name: 'policy withdrawal skips a version missing from restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.policy_withdrawals.rows = [{
          code: 'P-2', version_id: 'missing-version', actor_id: 'admin',
          withdrawn_at: '2026-01-05T00:00:00.000Z',
        }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.policy_withdrawals_added, 0);
        assert.deepEqual(plan.target_ids.policy_withdrawals, []);
      },
    },
    {
      name: 'read hold update skips a requester missing from restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.surf_request_read_holds.rows = [{
          request_id: 'req-1', requester_id: 'ghost', version: 1,
        }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.read_holds_changed, 0);
        assert.deepEqual(plan.target_ids.read_holds_changed, []);
      },
    },
    {
      name: 'SCIM user update skips an omitted deleted_at field',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        const row = raw.tables.surf_scim_users.rows.find((item) => item.id === 'scim-1');
        delete row.deleted_at;
      }),
      check: (plan) => {
        assert.equal(plan.counts.scim_users_updated, 0);
        assert.deepEqual(plan.target_ids.scim_users_updated, []);
      },
    },
    {
      name: 'SCIM user update skips a user missing from restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.surf_scim_users.rows = [{
          id: 'scim-ghost', user_id: 'alice', deleted_at: '2026-01-06T00:00:00.000Z',
          external_id: 'ext-ghost',
        }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.scim_users_updated, 0);
        assert.deepEqual(plan.target_ids.scim_users_updated, []);
      },
    },
    {
      name: 'SCIM user update skips a user already deleted in restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.surf_scim_users.rows = [restoredScim('scim-2')];
      }),
      check: (plan) => {
        assert.equal(plan.counts.scim_users_updated, 0);
        assert.deepEqual(plan.target_ids.scim_users_updated, []);
      },
    },
    {
      name: 'SCIM external id update skips a user missing from restored data',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.surf_scim_users.rows = [{
          id: 'scim-ghost-2', user_id: 'alice', deleted_at: null,
          external_id: 'ext-ghost-2',
        }];
      }),
      check: (plan) => {
        assert.equal(plan.counts.scim_external_ids_updated, 0);
        assert.deepEqual(plan.target_ids.scim_external_ids_updated, []);
      },
    },
    {
      name: 'SCIM external id update skips an unchanged external id',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.surf_scim_users.rows = [restoredScim('scim-1')];
      }),
      check: (plan) => {
        assert.equal(plan.counts.scim_external_ids_updated, 0);
        assert.deepEqual(plan.target_ids.scim_external_ids_updated, []);
      },
    },
    {
      name: 'SCIM external id update rejects an id held by a newer restored user',
      data: () => fixture.data,
      tree: () => fixture.directory,
      ledger: () => signedLedger(fixture.ledger, (raw) => {
        raw.tables.surf_scim_users.rows = [{
          ...restoredScim('scim-1'), external_id: 'ext-3',
        }];
      }),
      error: { code: 'RESTORE_ACCESS_IDENTITY_CONFLICT', message: IDENTITY_CONFLICT_MESSAGE },
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, async () => {
      const ledger = scenario.ledger();
      const data = scenario.data();
      const tree = scenario.tree();
      const args = {
        data, ledger, actor: scenario.args?.actor ?? 'admin',
        ...(scenario.args?.company ? { company: scenario.args.company } : {}),
      };
      if (scenario.error) {
        await expectRejectNoWrites(tree, () => planAccessApply(args), scenario.error);
      } else {
        const plan = await expectNoWrites(tree, () => planAccessApply(args));
        scenario.check(plan);
      }
    });
  }
});
