import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { withDataCopy, withPersistence } from '../local/backup-snapshot.mjs';
import {
  RESTORE_FORMAT, RESTORE_PENDING_FILE, RESTORE_PENDING_FORMAT, RESTORE_REPORT_FILE,
  RESTORE_STATE_FILE, pathExists, sha256Hex,
} from '../local/backup-common.mjs';
import {
  ACCESS_RESULT_FILE, applyAccessApply, buildAccessLedger, planAccessApply,
} from '../local/restore-access.mjs';

const MANIFEST = 'a'.repeat(64);
const BACKUP_ID = 'backup-1';
const BACKUP_CREATED = '2026-01-10T00:00:00.000Z';
const LEDGER_TIME = Date.parse('2026-02-01T00:00:00.000Z');

let base;
let fixture;
const variants = new Map();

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

async function expectRejectNoWrites(directory, run, expected) {
  const beforeDigest = await treeDigest(directory);
  await expectBackupError(run, expected);
  assert.equal(await treeDigest(directory), beforeDigest, 'restored files changed');
}

const BASE_SCHEMA = [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY, active INTEGER, role TEXT, department TEXT, manager_id TEXT,
    issuer TEXT, subject TEXT, updated_at TEXT, version INTEGER)`,
  'CREATE TABLE support_groups (id TEXT PRIMARY KEY, active INTEGER, successor_id TEXT, version INTEGER)',
  'CREATE TABLE catalog_managers (user_id TEXT PRIMARY KEY, approver_id TEXT)',
  `CREATE TABLE operations (
    event_id TEXT PRIMARY KEY, actor_id TEXT, operation_id TEXT, action TEXT, target_id TEXT,
    request_hash TEXT, detail TEXT, correlation_id TEXT, occurred_at TEXT)`,
  `CREATE TABLE surf_restore_pending (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), backup_id TEXT NOT NULL,
    backup_created_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`,
];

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
  await writeFile(join(directory, RESTORE_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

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
      db.prepare(`INSERT INTO surf_restore_pending
        (singleton,backup_id,backup_created_at,manifest_sha256) VALUES (1,?,?,?)`)
        .bind(BACKUP_ID, BACKUP_CREATED, MANIFEST),
    ]);
    ledger = await buildAccessLedger(db, { company: null, now: LEDGER_TIME });
  });
  await writeMetadataFiles(directory);
  await writeFile(join(data, RESTORE_PENDING_FILE), `${JSON.stringify({
    format: RESTORE_PENDING_FORMAT,
    backup_id: BACKUP_ID,
    backup_created_at: BACKUP_CREATED,
    manifest_sha256: MANIFEST,
  }, null, 2)}\n`);
  return { directory, data, ledger };
}

async function createVariant(name, factory) {
  if (!variants.has(name)) {
    const promise = (async () => {
      const directory = join(base, `variant-${name}`);
      await cp(fixture.directory, directory, { recursive: true });
      const data = join(directory, 'data');
      const extra = factory ? await factory({ directory, data }) : {};
      return { directory, data, ...extra };
    })();
    variants.set(name, promise);
  }
  return variants.get(name);
}

async function dropPendingTable(db) {
  await db.prepare('DROP TABLE surf_restore_pending').run();
}

const APPLIED_PLAN = 'b'.repeat(64);
const APPLIED_AT = '2026-02-02T00:00:00.000Z';

async function insertAppliedOperation(db, detail, { actor = 'admin' } = {}) {
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    'event-applied', actor, 'op-applied', 'restore.access.apply', BACKUP_ID,
    'hash', JSON.stringify(detail), APPLIED_PLAN, APPLIED_AT,
  ).run();
}

async function completeVariant(name, mutate) {
  return createVariant(name, async ({ directory, data }) => {
    await rm(join(data, RESTORE_PENDING_FILE), { force: true });
    await withPersistence(data, {}, async ({ db }) => {
      await dropPendingTable(db);
      if (mutate) await mutate(db);
    });
    return { directory, data };
  });
}

async function cloneVariant(source, name) {
  const directory = join(base, `clone-${name}`);
  await cp(source.directory, directory, { recursive: true });
  return { directory, data: join(directory, 'data') };
}

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'surf-restore-access-guards-apply-'));
  fixture = await createBaseFixture();
});

after(async () => {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('applyAccessApply validates required arguments before touching restored data', async (t) => {
  const missingData = join(base, 'apply-missing-data');
  const ledger = fixture.ledger;
  const confirm = 'a'.repeat(64);
  const cases = [
    {
      name: 'data is required',
      args: { ledger, actor: 'admin', confirm },
      expected: { code: 'DATA_REQUIRED', message: '復元先の data を指定してください。' },
    },
    {
      name: 'ledger is required',
      args: { data: missingData, actor: 'admin', confirm },
      expected: { code: 'LEDGER_REQUIRED', message: '権限の控えを指定してください。' },
    },
    {
      name: 'empty actor is rejected',
      args: { data: missingData, ledger, actor: '', confirm },
      expected: { code: 'ACTOR_REQUIRED', message: '管理者のIDを指定してください。' },
    },
    {
      name: 'non-string actor is rejected',
      args: { data: missingData, ledger, actor: 42, confirm },
      expected: { code: 'ACTOR_REQUIRED', message: '管理者のIDを指定してください。' },
    },
    {
      name: 'malformed confirmation is rejected',
      args: { data: missingData, ledger, actor: 'admin', confirm: 'abc' },
      expected: {
        code: 'PLAN_CONFIRM_REQUIRED',
        message: '計画の SHA-256 を --confirm に指定してください。',
      },
    },
    {
      name: 'missing data directory is rejected',
      args: { data: missingData, ledger, actor: 'admin', confirm },
      expected: {
        code: 'DATA_MISSING',
        message: `復元先の data が見つかりません: ${resolve(missingData)}`,
      },
    },
  ];
  for (const item of cases) {
    await t.test(item.name, async () => {
      await expectBackupError(() => applyAccessApply(item.args), item.expected);
      assert.equal(await pathExists(missingData), false);
    });
  }
});

test('restore marker guards reject missing files and mismatched D1 markers', async (t) => {
  await t.test('missing pending marker file', async () => {
    const variant = await createVariant('marker-missing', async ({ data }) => {
      await rm(join(data, RESTORE_PENDING_FILE), { force: true });
    });
    await expectRejectNoWrites(variant.directory, () => planAccessApply({
      data: variant.data, ledger: fixture.ledger, actor: 'admin',
    }), {
      code: 'RESTORE_PENDING_MISSING',
      message: '復元の保留の印ファイルがありません。',
    });
  });
  await t.test('pending table exists without a row', async () => {
    const variant = await createVariant('pending-row-missing', async ({ data }) => {
      await withPersistence(data, {}, async ({ db }) => {
        await db.prepare('DELETE FROM surf_restore_pending').run();
      });
    });
    await expectRejectNoWrites(variant.directory, () => planAccessApply({
      data: variant.data, ledger: fixture.ledger, actor: 'admin',
    }), {
      code: 'RESTORE_PENDING_MISMATCH',
      message: '復元先の D1 に保留の印がありません。',
    });
  });
  await t.test('pending D1 marker field mismatch', async () => {
    const variant = await createVariant('pending-field-mismatch', async ({ data }) => {
      await withPersistence(data, {}, async ({ db }) => {
        await db.prepare(`UPDATE surf_restore_pending SET backup_id='other-backup'`).run();
      });
    });
    await expectRejectNoWrites(variant.directory, () => planAccessApply({
      data: variant.data, ledger: fixture.ledger, actor: 'admin',
    }), {
      code: 'RESTORE_PENDING_MISMATCH',
      message: '保留の印ファイルと D1 の印、復元情報が一致しません。',
      details: { field: 'backup_id' },
    });
  });
});

test('already applied restore replays without touching the restored data set twice', async (t) => {
  const valid = await completeVariant('complete-valid', async (db) => {
    await insertAppliedOperation(db, {
      ledger_sha256: fixture.ledger.sha256,
      backup_id: BACKUP_ID,
    });
  });
  await t.test('complete branch is entered when marker and pending table are absent', async () => {
    const variant = await cloneVariant(valid, 'complete-branch');
    const confirm = APPLIED_PLAN;
    const result = await applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm,
    });
    assert.equal(result.ok, true);
    assert.equal(result.replay, true);
    assert.equal(result.finished_only, false);
    assert.equal(result.plan_sha256, confirm);
    assert.equal(result.ledger_sha256, fixture.ledger.sha256);
    assert.equal(await pathExists(join(variant.directory, ACCESS_RESULT_FILE)), true);
  });
  await t.test('complete mode returns the saved result and leaves the file as it is', async () => {
    const variant = await cloneVariant(valid, 'complete-mode');
    const file = join(variant.directory, ACCESS_RESULT_FILE);
    const saved = `${JSON.stringify({
      ok: true, plan_sha256: APPLIED_PLAN, actor: 'admin', target_ids: { users_updated: ['bob'] },
    })}\n`;
    await writeFile(file, saved);
    const result = await applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: APPLIED_PLAN,
    });
    assert.deepEqual(result, { ...JSON.parse(saved), finished_only: false, replay: true });
    assert.equal(await readFile(file, 'utf8'), saved);
  });
  await t.test('a hash other than the applied plan is rejected with and without a result file', async () => {
    const received = 'c'.repeat(64);
    for (const stored of [null, { ok: true }, { ok: true, plan_sha256: received }]) {
      const variant = await cloneVariant(valid, `complete-other-plan-${stored ? Object.keys(stored).length : 0}`);
      if (stored) {
        await writeFile(join(variant.directory, ACCESS_RESULT_FILE), `${JSON.stringify(stored)}\n`);
      }
      await expectRejectNoWrites(variant.directory, () => applyAccessApply({
        data: variant.data, ledger: fixture.ledger, actor: 'admin', confirm: received,
      }), {
        code: 'RESTORE_ACCESS_PLAN_MISMATCH',
        message: '適用した計画の SHA-256 と一致しません。',
        details: { expected: APPLIED_PLAN, received },
      });
    }
  });
  await t.test('a rebuilt result names who applied the plan and when, not this retry', async () => {
    const variant = await completeVariant('complete-other-actor', async (db) => {
      await insertAppliedOperation(db, {
        ledger_sha256: fixture.ledger.sha256, backup_id: BACKUP_ID, counts: { users_updated: 2 },
      }, { actor: 'former-admin' });
    });
    await applyAccessApply({
      data: variant.data, ledger: fixture.ledger, actor: 'admin', confirm: APPLIED_PLAN,
    });
    const saved = JSON.parse(await readFile(join(variant.directory, ACCESS_RESULT_FILE), 'utf8'));
    assert.equal(saved.plan_sha256, APPLIED_PLAN);
    assert.equal(saved.actor, 'former-admin');
    assert.equal(saved.applied_at, APPLIED_AT);
    assert.equal(saved.blank_period.to, APPLIED_AT);
    assert.deepEqual(saved.counts, { users_updated: 2 });
  });
  await t.test('result file with another plan hash is rejected', async () => {
    const variant = await cloneVariant(valid, 'complete-result-mismatch');
    const storedHash = 'd'.repeat(64);
    const confirm = APPLIED_PLAN;
    await writeFile(join(variant.directory, ACCESS_RESULT_FILE), `${JSON.stringify({
      ok: true, plan_sha256: storedHash,
    }, null, 2)}\n`);
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm,
    }), {
      code: 'RESTORE_ACCESS_PLAN_MISMATCH',
      message: '計画の SHA-256 が一致しません。',
      details: { expected: storedHash, received: confirm },
    });
  });
  await t.test('complete mode without an applied operation is not pending', async () => {
    const variant = await completeVariant('complete-no-operation');
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: 'f'.repeat(64),
    }), {
      code: 'RESTORE_ACCESS_NOT_PENDING',
      message: 'この復元先は権限の控えの適用待ちではありません。',
    });
  });
  await t.test('finish mode without an applied operation has no D1 marker', async () => {
    const variant = await createVariant('finish-no-operation', async ({ data }) => {
      await withPersistence(data, {}, async ({ db }) => {
        await dropPendingTable(db);
      });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '1'.repeat(64),
    }), {
      code: 'RESTORE_PENDING_MISMATCH',
      message: 'D1 に保留の印がありません。',
    });
  });
  await t.test('pending table without marker file is refused', async () => {
    const variant = await createVariant('pending-marker-missing', async ({ data }) => {
      await rm(join(data, RESTORE_PENDING_FILE), { force: true });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '2'.repeat(64),
    }), {
      code: 'RESTORE_PENDING_MISMATCH',
      message: '保留の印ファイルがありません。',
    });
  });
  await t.test('applied operation with another ledger digest is not recognized', async () => {
    const variant = await completeVariant('applied-wrong-ledger', async (db) => {
      await insertAppliedOperation(db, {
        ledger_sha256: '0'.repeat(64),
        backup_id: BACKUP_ID,
      });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '3'.repeat(64),
    }), {
      code: 'RESTORE_ACCESS_NOT_PENDING',
      message: 'この復元先は権限の控えの適用待ちではありません。',
    });
  });
  await t.test('applied operation with another backup id is not recognized', async () => {
    const variant = await completeVariant('applied-wrong-backup', async (db) => {
      await insertAppliedOperation(db, {
        ledger_sha256: fixture.ledger.sha256,
        backup_id: 'other-backup',
      });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '4'.repeat(64),
    }), {
      code: 'RESTORE_ACCESS_NOT_PENDING',
      message: 'この復元先は権限の控えの適用待ちではありません。',
    });
  });
});

test('post-apply verification rejects users and groups missing from the ledger', async (t) => {
  await t.test('restored user missing from ledger cannot remain active', async () => {
    const variant = await completeVariant('extra-user', async (db) => {
      await db.prepare(`INSERT INTO users
        (id,active,role,department,manager_id,issuer,subject,updated_at,version) VALUES
        ('extra',1,'agent','IT',NULL,'urn:test:issuer','sub-extra','2026-01-01T00:00:00.000Z',1)`)
        .run();
      await insertAppliedOperation(db, {
        ledger_sha256: fixture.ledger.sha256,
        backup_id: BACKUP_ID,
      });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '5'.repeat(64),
    }), {
      code: 'RESTORE_ACCESS_VERIFY_FAILED',
      message: '適用後の状態が権限の控えと一致しません。',
      details: { problems: [{ code: 'user_not_deactivated', id: 'extra' }] },
    });
  });
  await t.test('restored group missing from ledger cannot remain active', async () => {
    const variant = await completeVariant('extra-group', async (db) => {
      await db.prepare(`INSERT INTO support_groups (id,active,successor_id,version)
        VALUES ('extra-group',1,NULL,1)`).run();
      await insertAppliedOperation(db, {
        ledger_sha256: fixture.ledger.sha256,
        backup_id: BACKUP_ID,
      });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '6'.repeat(64),
    }), {
      code: 'RESTORE_ACCESS_VERIFY_FAILED',
      message: '適用後の状態が権限の控えと一致しません。',
      details: { problems: [{ code: 'group_not_deactivated', id: 'extra-group' }] },
    });
  });
  await t.test('any recorded verification problem blocks successful replay', async () => {
    const variant = await completeVariant('role-mismatch', async (db) => {
      await db.prepare(`UPDATE users SET role='manager' WHERE id='bob'`).run();
      await insertAppliedOperation(db, {
        ledger_sha256: fixture.ledger.sha256,
        backup_id: BACKUP_ID,
      });
    });
    await expectRejectNoWrites(variant.directory, () => applyAccessApply({
      data: variant.data,
      ledger: fixture.ledger,
      actor: 'admin',
      confirm: '7'.repeat(64),
    }), {
      code: 'RESTORE_ACCESS_VERIFY_FAILED',
      message: '適用後の状態が権限の控えと一致しません。',
      details: { problems: [{ code: 'user_role', id: 'bob' }] },
    });
  });
});

test('apply anonymizes a restored-only user absent from a newer identity-tracking ledger', async () => {
  const variant = await createVariant('manager-removal', async ({ data }) => {
    await withPersistence(data, {}, async ({ db }) => {
      await db.batch([
        db.prepare(`INSERT INTO users
          (id,active,role,department,manager_id,issuer,subject,updated_at,version) VALUES
          ('new-user',1,'agent','IT','admin','urn:test:issuer','sub-new-user','2026-01-01T00:00:00.000Z',1)`),
        db.prepare(`INSERT INTO catalog_managers (user_id,approver_id)
          VALUES ('new-user','admin')`),
      ]);
    });
  });
  const plan = await planAccessApply({
    data: variant.data, ledger: fixture.ledger, actor: 'admin',
  });
  assert.equal(plan.counts.catalog_managers_changed, 1);
  assert.equal(plan.counts.users_deactivated, 1);
  const applied = await applyAccessApply({
    data: variant.data,
    ledger: fixture.ledger,
    actor: 'admin',
    confirm: plan.plan_sha256,
  });
  assert.equal(applied.ok, true);
  await withDataCopy(variant.data, {}, async ({ db }) => {
    const user = await db.prepare(
      "SELECT active,manager_id,department,issuer,subject,version FROM users WHERE id='new-user'").first();
    assert.deepEqual(user, {
      active: 0, manager_id: null, department: null,
      issuer: 'urn:surf:deleted', subject: 'new-user', version: 2,
    });
    const managers = await db.prepare(
      "SELECT count(*) AS n FROM catalog_managers WHERE user_id='new-user'").first();
    assert.equal(managers.n, 0);
    const ended = await db.prepare(
      "SELECT ended_at FROM retention_ends WHERE table_name='users' AND target_id='new-user'").first();
    assert.equal(ended?.ended_at, '1970-01-01T00:00:00.000Z');
  });
});

test('apply rejects a restored data set that still carries the pending table after the batch', async () => {
  const variant = await createVariant('post-apply-pending', async ({ data }) => {
    return { data };
  });
  const plan = await planAccessApply({
    data: variant.data, ledger: fixture.ledger, actor: 'admin',
  });
  await expectBackupError(() => applyAccessApply({
    data: variant.data,
    ledger: fixture.ledger,
    actor: 'admin',
    confirm: plan.plan_sha256,
    hooks: {
      async afterBatch() {
        await withPersistence(variant.data, {}, async ({ db }) => {
          await db.prepare(`CREATE TABLE surf_restore_pending (
            singleton INTEGER PRIMARY KEY CHECK(singleton=1), backup_id TEXT NOT NULL,
            backup_created_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`).run();
        });
      },
    },
  }), {
    code: 'RESTORE_ACCESS_VERIFY_FAILED',
    message: '適用後に保留の印が残っています。',
  });
  assert.equal(await pathExists(join(variant.directory, ACCESS_RESULT_FILE)), false);
  assert.equal(await pathExists(join(variant.data, RESTORE_PENDING_FILE)), true);
});
