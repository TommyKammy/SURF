import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { createBackup, pruneBackups } from '../local/backup.mjs';
import { buildAccessLedger, pruneAccessLedgers } from '../local/restore-access.mjs';
import { seal, pruneVaultArchives } from '../local/company-vault.mjs';
import { BackupError } from '../local/backup-common.mjs';
import { PRUNE_RESIDUE_MARKER } from '../local/prune-common.mjs';

const DAY = 86_400_000;
// The CLI runs use the real clock, so a fixed date would stop being "now".
const NOW = Date.now();
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

async function workDir(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof BackupError, String(error));
    assert.equal(error.code, code, `${error.code}: ${error.message}`);
    return true;
  });
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

test('backup prune keeps the newest intact backup, excludes bad entries and reports dry runs', async (t) => {
  const dir = await workDir(t, 'surf-prune-backup-');
  const source = join(dir, 'source');
  const app = await start({
    environment: 'development', persist: source, company: { id: 'prune-src', mode: 'demo' },
  });
  await app.mf.dispose();

  const root = join(dir, 'backups');
  await mkdir(root);
  await createBackup({ source, destination: join(root, 'old-valid'), now: NOW - 60 * DAY });
  await createBackup({ source, destination: join(root, 'newest-valid'), now: NOW - 50 * DAY });
  await createBackup({ source, destination: join(root, 'future-valid'), now: NOW + DAY });
  await createBackup({ source, destination: join(root, 'tampered'), now: NOW - 70 * DAY });
  const manifestBytes = await readFile(join(root, 'tampered', 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestBytes);
  const payloadFile = manifest.payload.files[0].path;
  await writeFile(join(root, 'tampered', 'data', payloadFile), 'tampered bytes');
  await mkdir(join(root, 'no-manifest'));
  await writeFile(join(root, 'no-manifest', 'note.txt'), 'not a backup');
  await mkdir(join(root, 'folder'));
  await writeFile(join(root, 'not-dir'), 'plain file');
  await mkdir(join(root, 'human.surf-prune-notes'));
  await writeFile(join(root, 'human.surf-prune-notes', 'note.txt'), 'keep');
  await mkdir(join(root, 'keep.surf-prune-1234567'));
  await writeFile(join(root, 'keep.surf-prune-1234567', 'note.txt'), 'keep');
  await symlink(join(root, 'old-valid'), join(root, 'link-old'));

  const dry = await pruneBackups({ dir: root, days: 30, now: NOW });
  assert.equal(dry.ok, true);
  assert.equal(dry.apply, false);
  assert.equal(dry.days, 30);
  assert.deepEqual(dry.keep.map((item) => [item.name, item.reason]),
    [['newest-valid', 'newest']]);
  assert.deepEqual(dry.delete.map((item) => item.name), ['old-valid']);
  const reasons = new Map(dry.excluded.map((item) => [item.name, item.reason]));
  assert.equal(reasons.get('future-valid'), 'future');
  assert.equal(reasons.get('tampered'), 'integrity');
  assert.equal(reasons.get('no-manifest'), 'manifest-missing');
  assert.equal(reasons.get('folder'), 'manifest-missing');
  assert.equal(reasons.get('not-dir'), 'not-directory');
  assert.equal(reasons.get('human.surf-prune-notes'), 'manifest-missing');
  assert.equal(reasons.get('keep.surf-prune-1234567'), 'manifest-missing');
  assert.equal(reasons.get('link-old'), 'symlink');
  assert.deepEqual(dry.removed, []);
  assert.ok(await exists(join(root, 'old-valid')));
  assert.ok(await exists(join(root, 'newest-valid')));

  const cli = spawnSync(process.execPath, [
    join(repoRoot, 'local/backup.mjs'), 'prune', '--dir', root, '--days', '30',
  ], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const cliPlan = JSON.parse(cli.stdout);
  assert.deepEqual(cliPlan.delete.map((item) => item.name), ['old-valid']);
  assert.equal(cliPlan.apply, false);

  await assert.rejects(pruneBackups({
    dir: root, days: 30, apply: true, now: NOW,
    hooks: { afterRename: async () => { throw new Error('simulated failure'); } },
  }), (error) => {
    assert.ok(error instanceof BackupError);
    assert.equal(error.code, 'PRUNE_REMOVE_FAILED');
    assert.ok(error.details.failures.some((item) => item.name === 'old-valid'));
    assert.deepEqual(error.details.removed, []);
    return true;
  });
  const residue = (await readdir(root)).filter((name) => /\.surf-prune-[0-9a-f]{8}$/.test(name));
  assert.equal(residue.length, 1);
  assert.match(residue[0], /^old-valid\.surf-prune-/);
  assert.equal(await exists(join(root, 'old-valid')), false);
  assert.ok(await exists(join(root, 'human.surf-prune-notes')));
  assert.ok(await exists(join(root, 'keep.surf-prune-1234567')));

  const cleaned = await pruneBackups({ dir: root, days: 30, apply: true, now: NOW });
  assert.equal(cleaned.ok, true);
  assert.ok(cleaned.removed.includes(residue[0]));
  assert.deepEqual(cleaned.delete, []);
  assert.equal(await exists(join(root, residue[0])), false);
  assert.ok(await exists(join(root, 'newest-valid')));

  await createBackup({ source, destination: join(root, 'older-valid'), now: NOW - 90 * DAY });
  const applied = await pruneBackups({ dir: root, days: 30, apply: true, now: NOW });
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.delete.map((item) => item.name), ['older-valid']);
  assert.deepEqual(applied.removed, ['older-valid']);
  assert.equal(await exists(join(root, 'older-valid')), false);
  assert.ok(await exists(join(root, 'newest-valid')));
  assert.ok(await exists(join(root, 'future-valid')));
  assert.ok(await exists(join(root, 'tampered')));
  assert.ok(await exists(join(root, 'human.surf-prune-notes')));
  assert.ok(await exists(join(root, 'keep.surf-prune-1234567')));

  await expectCode(pruneBackups({ dir: join(root, 'newest-valid'), now: NOW }), 'PRUNE_DIR_PROTECTED');
  await expectCode(pruneBackups({ dir: root, days: -1, now: NOW }), 'PRUNE_DAYS_INVALID');
  for (const days of [0, 1.5, 'abc', 36501]) {
    await expectCode(pruneBackups({ dir: root, days, now: NOW }), 'PRUNE_DAYS_INVALID');
  }

  const running = join(dir, 'running');
  await mkdir(join(running, 'd1'), { recursive: true });
  await expectCode(pruneBackups({ dir: running, now: NOW }), 'PRUNE_DIR_PROTECTED');
  for (const marker of ['restore-state.json', 'restore-report.json', 'surf-restore-pending.json']) {
    const protectedDir = join(dir, marker.replaceAll('.', '-'));
    await mkdir(protectedDir);
    await writeFile(join(protectedDir, marker), '{}');
    await expectCode(pruneBackups({ dir: protectedDir, now: NOW }), 'PRUNE_DIR_PROTECTED');
  }
  const linkRoot = join(dir, 'root-link');
  await symlink(root, linkRoot);
  await expectCode(pruneBackups({ dir: linkRoot, now: NOW }), 'PRUNE_DIR_SYMLINK');
  await expectCode(pruneBackups({ dir: join(dir, 'missing'), now: NOW }), 'PRUNE_DIR_MISSING');
  await expectCode(pruneBackups({ dir: join(dir, 'plain'), now: NOW }), 'PRUNE_DIR_MISSING');
  await writeFile(join(dir, 'plain'), 'file');
  await expectCode(pruneBackups({ dir: join(dir, 'plain'), now: NOW }), 'PRUNE_DIR_INVALID');

  const badOnly = join(dir, 'bad-only');
  await mkdir(badOnly);
  await writeFile(join(badOnly, 'junk.txt'), 'junk');
  await expectCode(pruneBackups({ dir: badOnly, now: NOW }), 'PRUNE_NO_VALID_BACKUP');
  assert.ok(await exists(join(badOnly, 'junk.txt')));
});

test('access ledger prune validates ledgers and removes only old intact records', async (t) => {
  const dir = await workDir(t, 'surf-prune-ledger-');
  const app = await start({ environment: 'development' });
  let ledgerOld;
  let ledgerNew;
  let ledgerFuture;
  try {
    ledgerOld = await buildAccessLedger(app.db, { company: null, now: NOW - 60 * DAY });
    ledgerNew = await buildAccessLedger(app.db, { company: null, now: NOW - 50 * DAY });
    ledgerFuture = await buildAccessLedger(app.db, { company: null, now: NOW + DAY });
  } finally {
    await app.mf.dispose();
  }
  const root = join(dir, 'ledgers');
  await mkdir(root);
  await writeFile(join(root, 'old.json'), JSON.stringify(ledgerOld));
  await writeFile(join(root, 'new.json'), JSON.stringify(ledgerNew));
  await writeFile(join(root, 'future.json'), JSON.stringify(ledgerFuture));
  await writeFile(join(root, 'tampered.json'), JSON.stringify({ ...ledgerOld, sha256: '0'.repeat(64) }));
  await writeFile(join(root, 'not-ledger.json'), JSON.stringify({ ok: true }));
  await writeFile(join(root, 'notes.txt'), 'text');
  await mkdir(join(root, 'folder'));
  await symlink(join(root, 'old.json'), join(root, 'old-link.json'));

  const dry = await pruneAccessLedgers({ dir: root, days: 30, now: NOW });
  assert.equal(dry.ok, true);
  assert.deepEqual(dry.keep.map((item) => [item.name, item.reason]), [['new.json', 'newest']]);
  assert.deepEqual(dry.delete.map((item) => item.name), ['old.json']);
  const reasons = new Map(dry.excluded.map((item) => [item.name, item.reason]));
  assert.equal(reasons.get('future.json'), 'future');
  assert.equal(reasons.get('tampered.json'), 'ledger-invalid');
  assert.equal(reasons.get('not-ledger.json'), 'ledger-invalid');
  assert.equal(reasons.get('notes.txt'), 'not-json');
  assert.equal(reasons.get('folder'), 'not-file');
  assert.equal(reasons.get('old-link.json'), 'symlink');
  assert.ok(await exists(join(root, 'old.json')));

  const cli = spawnSync(process.execPath, [
    join(repoRoot, 'local/restore-access.mjs'), 'prune', '--dir', root, '--days', '30',
  ], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout).delete.map((item) => item.name), ['old.json']);

  const applied = await pruneAccessLedgers({ dir: root, days: 30, apply: true, now: NOW });
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.removed, ['old.json']);
  assert.equal(await exists(join(root, 'old.json')), false);
  assert.ok(await exists(join(root, 'new.json')));

  const badOnly = join(dir, 'bad');
  await mkdir(badOnly);
  await writeFile(join(badOnly, 'broken.json'), '{}');
  await expectCode(pruneAccessLedgers({ dir: badOnly, now: NOW }), 'PRUNE_NO_VALID_BACKUP');
});

test('vault prune authenticates archives and uses audit/backup defaults and keep-newest rule', async (t) => {
  const dir = await workDir(t, 'surf-prune-vault-');
  const source = join(dir, 'source');
  const company = 'vault-prune';
  const key = randomBytes(32).toString('hex');
  const app = await start({
    environment: 'development', persist: source, company: { id: company, mode: 'demo' },
  });
  await app.mf.dispose();
  const root = join(dir, 'vault');
  await mkdir(root);
  await seal({ company, key, source, kind: 'backup', output: join(root, 'old-backup.enc'), now: NOW - 60 * DAY });
  await seal({ company, key, source, kind: 'backup', output: join(root, 'new-backup.enc'), now: NOW - 50 * DAY });
  await seal({ company, key, source, kind: 'backup', output: join(root, 'future-backup.enc'), now: NOW + DAY });
  await seal({ company, key, source, kind: 'audit', output: join(root, 'old-audit.enc'), now: NOW - 3000 * DAY });
  await seal({ company, key, source, kind: 'audit', output: join(root, 'new-audit.enc'), now: NOW - 2000 * DAY });
  await writeFile(join(root, 'broken.enc'), 'not-an-archive');
  await writeFile(join(root, 'receipt.json'), '{}');
  await mkdir(join(root, 'folder'));
  await symlink(join(root, 'old-backup.enc'), join(root, 'link-backup.enc'));

  const backupDry = await pruneVaultArchives({ company, kind: 'backup', key, dir: root, now: NOW });
  assert.equal(backupDry.ok, true);
  assert.equal(backupDry.days, 30);
  assert.deepEqual(backupDry.keep.map((item) => [item.name, item.reason]), [['new-backup.enc', 'newest']]);
  assert.deepEqual(backupDry.delete.map((item) => item.name), ['old-backup.enc']);
  const backupReasons = new Map(backupDry.excluded.map((item) => [item.name, item.reason]));
  assert.equal(backupReasons.get('future-backup.enc'), 'future');
  assert.equal(backupReasons.get('old-audit.enc'), 'invalid-archive');
  assert.equal(backupReasons.get('new-audit.enc'), 'invalid-archive');
  assert.equal(backupReasons.get('broken.enc'), 'invalid-archive');
  assert.equal(backupReasons.get('receipt.json'), 'not-archive');
  assert.equal(backupReasons.get('folder'), 'not-file');
  assert.equal(backupReasons.get('link-backup.enc'), 'symlink');

  const cli = spawnSync(process.execPath, [
    join(repoRoot, 'local/company-vault.mjs'), 'prune', '--kind', 'backup',
    '--dir', root, '--days', '30', '--apply',
  ], {
    cwd: repoRoot, encoding: 'utf8',
    env: { ...process.env, SURF_COMPANY_ID: company, SURF_VAULT_KEY: key },
  });
  assert.equal(cli.status, 0, cli.stderr);
  const backupApplied = JSON.parse(cli.stdout);
  assert.deepEqual(backupApplied.removed, ['old-backup.enc']);
  assert.equal(await exists(join(root, 'old-backup.enc')), false);
  assert.ok(await exists(join(root, 'new-backup.enc')));
  assert.ok(await exists(join(root, 'old-audit.enc')));

  const auditLong = await pruneVaultArchives({
    company, kind: 'audit', key, dir: root, now: NOW, days: 4000,
  });
  assert.equal(auditLong.days, 4000);
  assert.deepEqual(auditLong.delete, []);
  assert.deepEqual(auditLong.keep.map((item) => [item.name, item.reason]),
    [['new-audit.enc', 'newest'], ['old-audit.enc', 'not_expired']]);

  const auditDefault = await pruneVaultArchives({ company, kind: 'audit', key, dir: root, now: NOW });
  assert.equal(auditDefault.days, 1825);
  assert.deepEqual(auditDefault.keep.map((item) => [item.name, item.reason]),
    [['new-audit.enc', 'newest']]);
  assert.deepEqual(auditDefault.delete.map((item) => item.name), ['old-audit.enc']);
  assert.equal(auditDefault.excluded.find((item) => item.name === 'new-backup.enc')?.reason, 'invalid-archive');

  const auditApplied = await pruneVaultArchives({
    company, kind: 'audit', key, dir: root, now: NOW, apply: true,
  });
  assert.deepEqual(auditApplied.removed, ['old-audit.enc']);
  assert.equal(await exists(join(root, 'old-audit.enc')), false);
  assert.ok(await exists(join(root, 'new-audit.enc')));

  await assert.rejects(pruneVaultArchives({ company, kind: 'other', key, dir: root }),
    /Expected audit or backup/);
  await assert.rejects(pruneVaultArchives({ company, kind: 'backup', key: 'short', dir: root }),
    /32-byte/);
  await expectCode(pruneVaultArchives({ company, kind: 'backup', key, dir: join(dir, 'missing'), now: NOW }),
    'PRUNE_DIR_MISSING');
  const empty = join(dir, 'empty');
  await mkdir(empty);
  await expectCode(pruneVaultArchives({ company, kind: 'backup', key, dir: empty, now: NOW }),
    'PRUNE_NO_VALID_BACKUP');
});
