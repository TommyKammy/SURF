import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cp, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BACKUP_DATA_DIR, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, BACKUP_MANIFEST_FILE,
  BackupError, RESTORE_FORMAT, RESTORE_FORMAT_VERSION, RESTORE_REPORT_FILE,
  RESTORE_STATE_FILE, digestJson, filesDigest, sha256Hex,
} from '../local/backup-common.mjs';
import { insertRestoreReport, restoreBackup } from '../local/restore.mjs';
import { backfillPolicyClauses, start } from '../local/runtime.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';

const restoreScript = fileURLToPath(new URL('../local/restore.mjs', import.meta.url));

async function temporary(t, prefix = 'surf-restore-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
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

function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [restoreScript, ...args], {
    cwd, env: { ...process.env, NO_COLOR: '1' }, encoding: 'utf8',
  });
  let payload = null;
  try {
    payload = JSON.parse(result.stderr);
  } catch {
    payload = null;
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, payload };
}

async function makeBackup(root, {
  files = [], backupId = 'backup-guard-1', createdAt = '2026-01-01T00:00:00.000Z',
} = {}) {
  await mkdir(root, { recursive: true });
  const dataRoot = join(root, BACKUP_DATA_DIR);
  await mkdir(dataRoot, { recursive: true });
  const payloadFiles = [];
  for (const file of files) {
    const bytes = Buffer.from(file.content);
    const target = join(dataRoot, ...file.path.split('/'));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    payloadFiles.push({ path: file.path, size: bytes.length, sha256: sha256Hex(bytes) });
  }
  const tree = filesDigest(payloadFiles);
  const manifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: backupId,
    label: null,
    created_at: createdAt,
    completed_at: createdAt,
    source: {
      root: join(root, 'source-placeholder'),
      d1_name: 'surf-local',
      r2_bucket: 'surf-attachments-local',
    },
    payload: {
      root: BACKUP_DATA_DIR,
      files: payloadFiles,
      file_count: payloadFiles.length,
      byte_size: payloadFiles.reduce((sum, file) => sum + file.size, 0),
      tree_sha256: tree,
    },
    integrity: {
      source_tree_sha256: tree,
      payload_tree_sha256: tree,
      logical_sha256: digestJson({}),
    },
    logical: {},
    checks: { source_stable: true, files_verified: true, logical_verified: true },
  };
  const text = JSON.stringify(manifest, null, 2) + '\n';
  await writeFile(join(root, BACKUP_MANIFEST_FILE), text);
  return { manifest, manifestSha256: sha256Hex(Buffer.from(text)) };
}

function baseState(manifestSha256, backupId) {
  return {
    format: RESTORE_FORMAT,
    format_version: RESTORE_FORMAT_VERSION,
    backup_id: backupId,
    backup_manifest_sha256: manifestSha256,
    target_path: '',
    report_id: 'report-guard-1',
    started_at: '2026-01-01T00:00:00.000Z',
    status: 'in_progress',
    phase: 'verify',
    files: {},
  };
}

function makeReport() {
  return {
    id: 'report-guard-1',
    backup_id: 'backup-guard-1',
    label: null,
    status: 'verified',
    generated_at: '2026-01-01T00:00:00.000Z',
    restored_at: '2026-01-01T00:00:00.000Z',
    source_created_at: '2026-01-01T00:00:00.000Z',
    format_version: 1,
    schema_version: 1,
    target_path: '/tmp/target',
    manifest_sha256: 'a'.repeat(64),
    payload_sha256: 'b'.repeat(64),
    source_tree_sha256: 'c'.repeat(64),
    summary: { status: 'verified' },
    counts: {},
    attachments: {},
    acl: {},
    search: {},
    history: {},
    checks: [],
  };
}

function reportDb(stored) {
  let inserted = false;
  return {
    get inserted() {
      return inserted;
    },
    prepare(sql) {
      if (/^INSERT OR IGNORE INTO restore_reports/.test(sql)) {
        return {
          bind() {
            return {
              async run() {
                inserted = true;
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      }
      if (/^SELECT id, status FROM restore_reports/.test(sql)) {
        return {
          bind() {
            return {
              async first() {
                return stored;
              },
            };
          },
        };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
}

test('insertRestoreReport rejects when the saved row cannot be read back', async () => {
  const db = reportDb(null);
  await expectBackupError(
    () => insertRestoreReport(db, makeReport()),
    'RESTORE_REPORT_WRITE_FAILED',
    '復元照合レポートを D1 に保存できませんでした。',
  );
  assert.equal(db.inserted, true);
});

test('insertRestoreReport rejects when the saved status differs from the report', async () => {
  const report = makeReport();
  const db = reportDb({ id: report.id, status: 'failed' });
  await expectBackupError(
    () => insertRestoreReport(db, report),
    'RESTORE_REPORT_WRITE_FAILED',
    '復元照合レポートを D1 に保存できませんでした。',
  );
  assert.equal(db.inserted, true);
});

test('restoreBackup requires a backup path and creates nothing', async (t) => {
  const base = await temporary(t);
  const target = join(base, 'target');
  await withCwd(base, async () => {
    await expectBackupError(
      () => restoreBackup({ target }),
      'BACKUP_REQUIRED',
      'バックアップを指定してください。',
    );
    assert.deepEqual(await readdir(base), []);
  });
  await assert.rejects(() => lstat(target), (error) => error.code === 'ENOENT');
});

test('restoreBackup requires a target path and creates nothing', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'missing-backup');
  await withCwd(base, async () => {
    await expectBackupError(
      () => restoreBackup({ backup }),
      'TARGET_REQUIRED',
      '復元先を指定してください。',
    );
    assert.deepEqual(await readdir(base), []);
  });
});

test('restoreBackup rejects the same directory for backup and target', async (t) => {
  const base = await temporary(t);
  const dir = join(base, 'same');
  await mkdir(dir);
  await expectBackupError(
    () => restoreBackup({ backup: dir, target: dir }),
    'RESTORE_PATH_OVERLAP',
    'バックアップと復元先は互いの内側に置けません。',
  );
  assert.deepEqual(await readdir(dir), []);
});

test('restoreBackup rejects a target inside the backup directory', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'backup');
  const target = join(backup, 'nested');
  await mkdir(backup);
  await expectBackupError(
    () => restoreBackup({ backup, target }),
    'RESTORE_PATH_OVERLAP',
    'バックアップと復元先は互いの内側に置けません。',
  );
  assert.deepEqual(await readdir(backup), []);
  await assert.rejects(() => lstat(target), (error) => error.code === 'ENOENT');
});

test('restoreBackup rejects a backup inside the target directory', async (t) => {
  const base = await temporary(t);
  const target = join(base, 'target');
  const backup = join(target, 'backup');
  await expectBackupError(
    () => restoreBackup({ backup, target }),
    'RESTORE_PATH_OVERLAP',
    'バックアップと復元先は互いの内側に置けません。',
  );
  await assert.rejects(() => lstat(target), (error) => error.code === 'ENOENT');
});

test('restoreBackup rejects a backup without a manifest before touching the target', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'backup');
  const target = join(base, 'target');
  await mkdir(backup);
  const logs = [];
  await expectBackupError(
    () => restoreBackup({ backup, target, log: (line) => logs.push(line) }),
    'MANIFEST_MISSING',
    `マニフェストが見つかりません: ${join(backup, BACKUP_MANIFEST_FILE)}`,
  );
  assert.deepEqual(logs, []);
  assert.deepEqual(await readdir(backup), []);
  await assert.rejects(() => lstat(target), (error) => error.code === 'ENOENT');
});

test('restoreBackup rejects a target that is not a directory and leaves it unchanged', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'backup');
  const target = join(base, 'target');
  await makeBackup(backup);
  await writeFile(target, 'keep me');
  await expectBackupError(
    () => restoreBackup({ backup, target }),
    'TARGET_NOT_EMPTY',
    '復元先がディレクトリではありません。',
  );
  assert.equal(await readFile(target, 'utf8'), 'keep me');
  assert.deepEqual((await readdir(base)).sort(), ['backup', 'target']);
});

const stateCases = [
  {
    name: 'format',
    override: () => ({ format: 'other-format' }),
    code: 'RESTORE_STATE_INVALID',
    message: '復元先の状態ファイルが不正です。',
  },
  {
    name: 'format version',
    override: () => ({ format_version: RESTORE_FORMAT_VERSION + 1 }),
    code: 'RESTORE_STATE_INVALID',
    message: '復元先の状態ファイルが不正です。',
  },
  {
    name: 'failed status',
    override: () => ({ status: 'failed' }),
    code: 'RESTORE_FAILED',
    message: 'この復元先は照合に失敗しています。既存データは上書きしません。',
  },
  {
    name: 'backup id',
    override: () => ({ backup_id: 'other-backup' }),
    code: 'RESTORE_STATE_MISMATCH',
    message: '復元先の状態とバックアップが一致しません。上書きしません。',
  },
  {
    name: 'manifest digest',
    override: () => ({ backup_manifest_sha256: '0'.repeat(64) }),
    code: 'RESTORE_STATE_MISMATCH',
    message: '復元先の状態とバックアップが一致しません。上書きしません。',
  },
];

for (const item of stateCases) {
  test(`restoreBackup rejects a resume state with a wrong ${item.name} without writing`, async (t) => {
    const base = await temporary(t);
    const backup = join(base, 'backup');
    const target = join(base, 'target');
    await makeBackup(backup, { backupId: 'backup-guard-1' });
    await mkdir(target);
    const manifestText = await readFile(join(backup, BACKUP_MANIFEST_FILE));
    const manifestSha256 = sha256Hex(manifestText);
    const state = {
      ...baseState(manifestSha256, 'backup-guard-1'),
      phase: 'failed',
      ...item.override(),
    };
    const stateText = JSON.stringify(state, null, 2) + '\n';
    await writeFile(join(target, RESTORE_STATE_FILE), stateText);

    await expectBackupError(
      () => restoreBackup({ backup, target }),
      item.code,
      item.message,
    );
    assert.deepEqual(await readdir(target), [RESTORE_STATE_FILE]);
    assert.equal(await readFile(join(target, RESTORE_STATE_FILE), 'utf8'), stateText);
  });
}

test('restoreBackup stops when verified target files differ from the manifest', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'backup');
  const target = join(base, 'target');
  await makeBackup(backup, { files: [{ path: 'a.txt', content: 'good' }] });
  await mkdir(join(target, BACKUP_DATA_DIR), { recursive: true });
  await writeFile(join(target, BACKUP_DATA_DIR, 'a.txt'), 'bad');
  const manifestText = await readFile(join(backup, BACKUP_MANIFEST_FILE));
  const state = baseState(sha256Hex(manifestText), 'backup-guard-1');
  const stateText = JSON.stringify(state, null, 2) + '\n';
  await writeFile(join(target, RESTORE_STATE_FILE), stateText);

  await assert.rejects(
    () => restoreBackup({ backup, target }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'RESTORE_TARGET_MODIFIED');
      assert.equal(error.message, 'コピー後の復元先がマニフェストと一致しません。上書きしません。');
      assert.ok(error.details.errors.some((entry) => entry.path === 'a.txt'));
      return true;
    },
  );
  assert.equal(await readFile(join(target, BACKUP_DATA_DIR, 'a.txt'), 'utf8'), 'bad');
  assert.equal(await readFile(join(target, RESTORE_STATE_FILE), 'utf8'), stateText);
  await assert.rejects(
    () => lstat(join(target, RESTORE_REPORT_FILE)),
    (error) => error.code === 'ENOENT',
  );
});

test('restoreBackup returns to verification when a write-report state has no report file', async (t) => {
  const base = await temporary(t);
  const backup = join(base, 'backup');
  const target = join(base, 'target');
  await makeBackup(backup, { files: [{ path: 'a.txt', content: 'good' }] });
  await mkdir(join(target, BACKUP_DATA_DIR), { recursive: true });
  await writeFile(join(target, BACKUP_DATA_DIR, 'a.txt'), 'bad');
  const manifestText = await readFile(join(backup, BACKUP_MANIFEST_FILE));
  const state = {
    ...baseState(sha256Hex(manifestText), 'backup-guard-1'),
    phase: 'write-report',
  };
  await writeFile(join(target, RESTORE_STATE_FILE), JSON.stringify(state, null, 2) + '\n');

  await assert.rejects(
    () => restoreBackup({ backup, target }),
    (error) => {
      assert.ok(error instanceof BackupError, String(error));
      assert.equal(error.code, 'RESTORE_TARGET_MODIFIED');
      return true;
    },
  );
  const saved = JSON.parse(await readFile(join(target, RESTORE_STATE_FILE), 'utf8'));
  assert.equal(saved.phase, 'verify');
  await assert.rejects(
    () => lstat(join(target, RESTORE_REPORT_FILE)),
    (error) => error.code === 'ENOENT',
  );
});

test('restore CLI rejects a positional argument', async (t) => {
  const cwd = await temporary(t);
  const result = runCli(['bad'], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'ARGUMENT_INVALID');
  assert.equal(result.payload.message, '不明な引数: bad');
  assert.deepEqual(await readdir(cwd), []);
});

test('restore CLI requires --backup and writes nothing', async (t) => {
  const base = await temporary(t);
  const cwd = join(base, 'cwd');
  await mkdir(cwd);
  const target = join(base, 'target');
  const result = runCli(['--target', target], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'BACKUP_REQUIRED');
  assert.equal(result.payload.message, '--backup を指定してください。');
  assert.deepEqual(await readdir(cwd), []);
  await assert.rejects(() => lstat(target), (error) => error.code === 'ENOENT');
});

test('restore CLI requires --target and writes nothing', async (t) => {
  const base = await temporary(t);
  const cwd = join(base, 'cwd');
  await mkdir(cwd);
  const result = runCli(['--backup', join(base, 'missing-backup')], cwd);
  assert.equal(result.status, 1);
  assert.ok(result.payload, result.stderr);
  assert.equal(result.payload.code, 'TARGET_REQUIRED');
  assert.equal(result.payload.message, '--target を指定してください。');
  assert.deepEqual(await readdir(cwd), []);
});

test('backfillPolicyClauses skips a row whose stored body digest does not match', async () => {
  const warnings = [];
  const batches = [];
  const originalWarn = console.warn;
  let reads = 0;
  const db = {
    prepare(sql) {
      return {
        bind() {
          return this;
        },
        async all() {
          reads += 1;
          if (reads === 1) {
            return {
              results: [{
                id: 'policy-1',
                title: 'Title',
                body: '第1条 総則\n第2条 目的',
                body_sha256: '0'.repeat(64),
              }],
            };
          }
          return { results: [] };
        },
      };
    },
    async batch(statements) {
      batches.push(statements);
      return statements.map(() => ({ success: true }));
    },
  };
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    await backfillPolicyClauses(db);
  } finally {
    console.warn = originalWarn;
  }
  assert.ok(warnings.some((line) => line.includes('Policy transcript checksum mismatch')
    && line.includes('policy-1')));
  assert.equal(batches.length, 0);
});

let runtimeBaseRoot;
let runtimeBase;
before(async () => {
  runtimeBaseRoot = await mkdtemp(join(tmpdir(), 'surf-runtime-guards-'));
  runtimeBase = join(runtimeBaseRoot, 'base');
  const app = await start({
    environment: 'development',
    persist: runtimeBase,
    company: { id: 'runtime-guard', mode: 'locked' },
  });
  await app.mf.dispose();
});
after(() => rm(runtimeBaseRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

async function copyRuntimeBase(name) {
  const dir = join(runtimeBaseRoot, name);
  await cp(runtimeBase, dir, { recursive: true });
  return dir;
}

async function expectStartError(options, message) {
  let app = null;
  let caught = null;
  try {
    app = await start(options);
  } catch (error) {
    caught = error;
  }
  if (app) await app.mf.dispose();
  assert.ok(caught, 'start should reject');
  assert.equal(caught.message, message);
}

const scheduler = { keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + 3_600_000 }] };

test('start refuses an existing scheduler row when the scheduler migration is not applied', async () => {
  const dir = await copyRuntimeBase('existing-scheduler');
  await withPersistence(dir, {}, async ({ db }) => {
    await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active)
      VALUES (?,?,?,?,?,?,?)`)
      .bind('system-scheduler', 'x', 'x', 'x', 'requester', null, 0).run();
  });
  await expectStartError({
    environment: 'development',
    persist: dir,
    company: { id: 'runtime-guard', mode: 'locked', scheduler },
  }, 'system-scheduler の行が既に存在するため起動できません。定時の処理の行を確認してください。');
});

test('start refuses a missing scheduler row when the scheduler migration is already applied', async () => {
  const dir = await copyRuntimeBase('missing-scheduler');
  await withPersistence(dir, {}, async ({ db }) => {
    await db.prepare('INSERT INTO local_migrations(version) VALUES (?)')
      .bind('local-scheduler-v1').run();
  });
  await expectStartError({
    environment: 'development',
    persist: dir,
    company: { id: 'runtime-guard', mode: 'locked', scheduler },
  }, 'system-scheduler の行を確認できません。定時の処理の行を確認してください。');
});
