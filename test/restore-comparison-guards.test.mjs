import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  BACKUP_DATA_DIR, BACKUP_FORMAT, BACKUP_FORMAT_VERSION, BACKUP_MANIFEST_FILE,
  BACKUP_STATE_FILE, digestJson, filesDigest, pathExists, sha256Hex, verifyExpectedFiles,
} from '../local/backup-common.mjs';
import { verifyBackup } from '../local/backup.mjs';
import { compareSnapshots, snapshotPersistence, withPersistence } from '../local/backup-snapshot.mjs';
import { exportAccessLedger } from '../local/restore-access.mjs';

async function temporary(t, prefix = 'surf-comparison-guards-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

function baseManifest() {
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: 'backup-1',
    created_at: '2026-01-01T00:00:00.000Z',
    payload: { root: BACKUP_DATA_DIR, files: [], tree_sha256: filesDigest([]) },
    integrity: {
      source_tree_sha256: filesDigest([]),
      payload_tree_sha256: filesDigest([]),
      logical_sha256: digestJson({}),
    },
    logical: {},
  };
}

async function writeBackup(t, { manifest = baseManifest(), state, stateText } = {}) {
  const dir = await temporary(t);
  await mkdir(join(dir, BACKUP_DATA_DIR), { recursive: true });
  await writeFile(join(dir, BACKUP_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  if (stateText !== undefined) {
    await writeFile(join(dir, BACKUP_STATE_FILE), stateText);
  } else if (state !== undefined) {
    await writeFile(join(dir, BACKUP_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
  }
  return dir;
}

function validState(overrides = {}) {
  return {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    backup_id: 'backup-1',
    ...overrides,
  };
}

test('verifyBackup reports each recorded mismatch separately', async (t) => {
  await t.test('state backup id differs', async (t2) => {
    const dir = await writeBackup(t2, { state: validState({ backup_id: 'other' }) });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'state' && entry.code === 'BACKUP_ID_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('state manifest hash differs', async (t2) => {
    const dir = await writeBackup(t2, {
      state: validState({ manifest_sha256: '0'.repeat(64) }),
    });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'state' && entry.code === 'MANIFEST_HASH_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('state source tree differs', async (t2) => {
    const dir = await writeBackup(t2, {
      state: validState({ source_tree_sha256: '0'.repeat(64) }),
    });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'state' && entry.code === 'SOURCE_TREE_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('state file cannot be read', async (t2) => {
    const dir = await writeBackup(t2, { stateText: '{' });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'state' && entry.code === 'BACKUP_STATE_UNREADABLE'
    )), JSON.stringify(result.errors));
  });
  await t.test('source tree and payload tree differ', async (t2) => {
    const manifest = baseManifest();
    manifest.integrity.source_tree_sha256 = '1'.repeat(64);
    const dir = await writeBackup(t2, { manifest });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'manifest' && entry.code === 'SOURCE_PAYLOAD_TREE_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('payload files digest differs from payload tree', async (t2) => {
    const manifest = baseManifest();
    manifest.payload.tree_sha256 = '2'.repeat(64);
    manifest.integrity.source_tree_sha256 = '2'.repeat(64);
    const dir = await writeBackup(t2, { manifest });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'manifest' && entry.code === 'PAYLOAD_TREE_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('recorded payload tree differs from payload files digest', async (t2) => {
    const manifest = baseManifest();
    manifest.integrity.payload_tree_sha256 = '3'.repeat(64);
    const dir = await writeBackup(t2, { manifest });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'manifest' && entry.code === 'PAYLOAD_TREE_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('logical snapshot digest differs', async (t2) => {
    const manifest = baseManifest();
    manifest.logical = { marker: 1 };
    const dir = await writeBackup(t2, { manifest });
    const result = await verifyBackup({ backupDir: dir, deep: false });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'manifest' && entry.code === 'LOGICAL_DIGEST_MISMATCH'
    )), JSON.stringify(result.errors));
  });
  await t.test('deep comparison does not verify', async (t2) => {
    const dir = await writeBackup(t2);
    const result = await verifyBackup({ backupDir: dir });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => (
      entry.scope === 'logical' && entry.code === 'LOGICAL_VERIFICATION_FAILED'
    )), JSON.stringify(result.errors));
  });
});

test('verifyExpectedFiles reports a size difference and a hash difference', async (t) => {
  const base = await temporary(t);
  const root = join(base, 'data');
  await mkdir(root);
  const bytes = Buffer.from('abc');
  await writeFile(join(root, 'a.txt'), bytes);
  const sha = sha256Hex(bytes);

  await t.test('same hash but different size', async () => {
    const result = await verifyExpectedFiles(root, [{ path: 'a.txt', size: 4, sha256: sha }]);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => entry.code === 'MODIFIED' && entry.path === 'a.txt'),
      JSON.stringify(result.errors));
  });
  await t.test('same size but different hash', async () => {
    const result = await verifyExpectedFiles(root, [{
      path: 'a.txt', size: bytes.length, sha256: '0'.repeat(64),
    }]);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => entry.code === 'MODIFIED' && entry.path === 'a.txt'),
      JSON.stringify(result.errors));
  });
});

test('compareSnapshots fails on each comparison difference', async (t) => {
  const base = () => ({
    database: { quick_check: { ok: true }, tables: {}, table_digests: {}, migrations: [] },
    attachments: {
      present: false, ok: true, rows: [], missing_objects: [], mismatched_objects: [],
      orphan_targets: [], extra_objects: [], approved_sha256_digest: null,
    },
    acl: { digest: 'acl', users: [], memberships: [], groups: [], ticket_access: [] },
    search: { digest: 'search', terms: [] },
    history: {
      digest: 'history',
      tickets: { count: 0, number_range: null },
      approvals: { count: 0, rows_sha256: null },
    },
  });
  const cases = [
    ['SQLite quick check expected', 'database.quick_check', (expected) => {
      expected.database.quick_check = { ok: false };
    }],
    ['SQLite quick check actual', 'database.quick_check', (expected, actual) => {
      actual.database.quick_check = { ok: false };
    }],
    ['table counts', 'database.tables', (expected, actual) => {
      expected.database.tables = { tickets: 1 };
      actual.database.tables = { tickets: 2 };
    }],
    ['table digests', 'database.digests', (expected, actual) => {
      expected.database.table_digests = { tickets: 'a' };
      actual.database.table_digests = { tickets: 'b' };
    }],
    ['applied migrations', 'database.migrations', (expected, actual) => {
      expected.database.migrations = [1];
      actual.database.migrations = [1, 2];
    }],
    ['source attachment integrity', 'attachments.source_integrity', (expected) => {
      expected.attachments.ok = false;
    }],
    ['attachment targets', 'attachments.targets', (expected, actual) => {
      actual.attachments.orphan_targets = [
        { id: 'att-1', target_type: 'ticket', target_id: 'missing' },
      ];
    }],
    ['approved attachment missing objects', 'attachments.approved_sha256', (expected, actual) => {
      actual.attachments.missing_objects = [
        { id: 'att-1', status: 'approved', key: 'obj-1' },
      ];
    }],
    ['approved attachment mismatched objects', 'attachments.approved_sha256', (expected, actual) => {
      actual.attachments.mismatched_objects = [
        { id: 'att-1', status: 'approved', key: 'obj-1' },
      ];
    }],
    ['approved attachment status', 'attachments.approved_sha256', (expected, actual) => {
      actual.attachments.ok = false;
    }],
    ['staging bytes', 'attachments.staging', (expected, actual) => {
      actual.attachments.rows = [
        { id: 'att-1', status: 'pending', object_exists: false },
      ];
    }],
    ['attachment inventory', 'attachments.inventory', (expected, actual) => {
      expected.attachments.present = true;
      actual.attachments.present = true;
      expected.attachments.rows = [
        { id: 'att-1', status: 'approved', object_key: 'obj-1', staging_key: null },
      ];
      actual.attachments.rows = [
        { id: 'att-1', status: 'approved', object_key: 'obj-2', staging_key: null },
      ];
      expected.attachments.approved_sha256_digest = 'a';
      actual.attachments.approved_sha256_digest = 'a';
    }],
    ['ACL digest', 'acl', (expected, actual) => {
      actual.acl.digest = 'other';
    }],
    ['ACL users', 'acl', (expected) => {
      expected.acl.users = [{ id: 'user-1' }];
    }],
    ['ACL memberships', 'acl', (expected) => {
      expected.acl.memberships = [{ user_id: 'user-1', group_id: 'group-1' }];
    }],
    ['ACL groups', 'acl', (expected) => {
      expected.acl.groups = [{ id: 'group-1' }];
    }],
    ['ACL ticket access', 'acl', (expected) => {
      expected.acl.ticket_access = [
        { user_id: 'user-1', role: 'agent', count: 0, sample_ids: [] },
      ];
    }],
    ['search digest', 'search', (expected, actual) => {
      actual.search.digest = 'other';
    }],
    ['history digest', 'history', (expected, actual) => {
      actual.history.digest = 'other';
    }],
    ['history ticket number range', 'history', (expected) => {
      expected.history.tickets.number_range = { first: 1, last: 1 };
    }],
    ['history approval rows', 'history', (expected) => {
      expected.history.approvals.rows_sha256 = 'a'.repeat(64);
    }],
  ];
  for (const [name, checkId, mutate] of cases) {
    await t.test(name, () => {
      const expected = base();
      const actual = base();
      mutate(expected, actual);
      const comparison = compareSnapshots(expected, actual);
      assert.equal(comparison.status, 'failed');
      const check = comparison.checks.find((item) => item.id === checkId);
      assert.equal(check?.status, 'fail', JSON.stringify(comparison.checks));
    });
  }
});

function snapshotDb({ tables = ['attachments'], columns = {}, rows = {} } = {}) {
  const statementFor = (value) => ({
    bind() { return this; },
    async all() { return value; },
    async first() { return (value.results ?? [])[0] ?? null; },
    async run() { return { meta: { changes: 1 } }; },
  });
  return {
    prepare(sql) {
      if (/SELECT name FROM sqlite_master/.test(sql)) {
        return statementFor({ results: tables.map((name) => ({ name })) });
      }
      if (/PRAGMA quick_check/.test(sql)) {
        return statementFor({ results: [{ quick_check: 'ok' }] });
      }
      const pragma = /PRAGMA table_info\("?([^")]+)"?\)/.exec(sql);
      if (pragma) return statementFor({ results: columns[pragma[1]] ?? [] });
      if (/^SELECT \* FROM "[^"]+" ORDER BY .* LIMIT \? OFFSET \?/.test(sql)) {
        return statementFor({ results: [] });
      }
      if (/^SELECT \* FROM attachments ORDER BY id$/.test(sql)) {
        return statementFor({ results: rows.attachments ?? [] });
      }
      if (/^SELECT id FROM tickets$/.test(sql)) {
        return statementFor({ results: rows.tickets ?? [] });
      }
      if (/^SELECT pair FROM surf_company WHERE singleton=1$/.test(sql)) {
        return statementFor({ results: rows.surf_company ?? [] });
      }
      if (/^SELECT id,object_key,byte_size,sha256 FROM policy_versions ORDER BY id$/.test(sql)) {
        return statementFor({ results: rows.policy_versions ?? [] });
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
}

function snapshotR2(objects = {}) {
  const entries = Object.entries(objects);
  return {
    async list() {
      return {
        objects: entries.map(([key, item]) => ({
          key, size: item.size ?? item.bytes?.length ?? 0, etag: 'etag', uploaded: new Date(0),
        })),
        truncated: false,
      };
    },
    async get(key) {
      const item = objects[key];
      if (!item || item.missing) return null;
      const bytes = item.bytes ?? Buffer.alloc(item.size ?? 0);
      return {
        async arrayBuffer() {
          return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        },
      };
    },
  };
}

function attachmentRow(overrides = {}) {
  return {
    id: 'att-1',
    target_type: 'ticket',
    target_id: 'ticket-1',
    uploader_id: 'user-1',
    filename: 'file.txt',
    content_type: 'text/plain',
    byte_size: 3,
    sha256: sha256Hex('abc'),
    visibility: 'private',
    status: 'approved',
    staging_key: null,
    object_key: 'obj-1',
    inspected_sha256: null,
    inspected_size: null,
    ...overrides,
  };
}

test('snapshot inspection records each attachment difference', async (t) => {
  const inspect = (rows, objects, tables = ['attachments']) => snapshotPersistence(
    snapshotDb({ tables, rows }), snapshotR2(objects),
  );

  await t.test('orphan attachment target', async () => {
    const result = await inspect({
      attachments: [attachmentRow()],
      tickets: [],
    }, { 'obj-1': { bytes: Buffer.from('abc') } });
    assert.deepEqual(result.attachments.orphan_targets, [{
      id: 'att-1', target_type: 'ticket', target_id: 'ticket-1',
    }]);
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.mismatched_objects, []);
    assert.deepEqual(result.attachments.extra_objects, []);
    assert.equal(result.attachments.ok, false);
  });

  await t.test('attachment object is absent', async () => {
    const result = await inspect({
      attachments: [attachmentRow({ object_key: 'missing-key', byte_size: 0, sha256: '' })],
      tickets: [{ id: 'ticket-1' }],
    }, {});
    assert.deepEqual(result.attachments.missing_objects, [{
      id: 'att-1', status: 'approved', key: 'missing-key',
    }]);
    assert.deepEqual(result.attachments.mismatched_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
    assert.equal(result.attachments.ok, false);
  });

  await t.test('attachment object is listed but missing', async () => {
    const result = await inspect({
      attachments: [attachmentRow({ object_key: 'missing-key', byte_size: 0, sha256: '' })],
      tickets: [{ id: 'ticket-1' }],
    }, { 'missing-key': { missing: true, size: 3 } });
    assert.deepEqual(result.attachments.missing_objects, [{
      id: 'att-1', status: 'approved', key: 'missing-key',
    }]);
    assert.deepEqual(result.attachments.mismatched_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
    assert.equal(result.attachments.ok, false);
  });

  await t.test('attachment bytes differ', async () => {
    const result = await inspect({
      attachments: [attachmentRow({ sha256: '0'.repeat(64) })],
      tickets: [{ id: 'ticket-1' }],
    }, { 'obj-1': { bytes: Buffer.from('abc') } });
    assert.equal(result.attachments.ok, false);
    assert.equal(result.attachments.mismatched_objects.length, 1);
    assert.equal(result.attachments.mismatched_objects[0].id, 'att-1');
    assert.equal(result.attachments.mismatched_objects[0].key, 'obj-1');
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('attachment inspected hash differs', async () => {
    const result = await inspect({
      attachments: [attachmentRow({ inspected_sha256: 'f'.repeat(64) })],
      tickets: [{ id: 'ticket-1' }],
    }, { 'obj-1': { bytes: Buffer.from('abc') } });
    assert.equal(result.attachments.ok, false);
    assert.equal(result.attachments.mismatched_objects.length, 1);
    assert.equal(result.attachments.mismatched_objects[0].id, 'att-1');
    assert.equal(result.attachments.mismatched_objects[0].key, 'obj-1');
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('company binding row is absent', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      surf_company: [],
    }, {}, ['attachments', 'surf_company']);
    assert.equal(result.attachments.ok, false);
    assert.deepEqual(result.attachments.mismatched_objects, [{
      status: 'company', key: 'surf-organization-v1',
    }]);
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('company binding bytes differ', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      surf_company: [{ pair: 'pair-1' }],
    }, { 'surf-organization-v1': { bytes: Buffer.from('other') } }, ['attachments', 'surf_company']);
    assert.equal(result.attachments.ok, false);
    assert.deepEqual(result.attachments.mismatched_objects, [{
      status: 'company', key: 'surf-organization-v1',
    }]);
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  const policyRow = (overrides = {}) => ({
    id: 'policy-1',
    object_key: 'policies/policy-1',
    byte_size: 3,
    sha256: sha256Hex('abc'),
    ...overrides,
  });

  await t.test('policy object is absent', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      policy_versions: [policyRow()],
    }, {}, ['attachments', 'policy_versions']);
    assert.equal(result.attachments.ok, false);
    assert.deepEqual(result.attachments.missing_objects, [{
      id: 'policy-1', status: 'policy', key: 'policies/policy-1',
    }]);
    assert.deepEqual(result.attachments.mismatched_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('policy object is listed but missing', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      policy_versions: [policyRow()],
    }, { 'policies/policy-1': { missing: true, size: 3 } }, ['attachments', 'policy_versions']);
    assert.equal(result.attachments.ok, false);
    assert.deepEqual(result.attachments.missing_objects, [{
      id: 'policy-1', status: 'policy', key: 'policies/policy-1',
    }]);
    assert.deepEqual(result.attachments.mismatched_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('policy object key differs', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      policy_versions: [policyRow({ object_key: 'other' })],
    }, { other: { bytes: Buffer.from('abc') } }, ['attachments', 'policy_versions']);
    assert.equal(result.attachments.ok, false);
    assert.equal(result.attachments.mismatched_objects.length, 1);
    assert.equal(result.attachments.mismatched_objects[0].id, 'policy-1');
    assert.equal(result.attachments.mismatched_objects[0].key, 'other');
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('policy object size differs', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      policy_versions: [policyRow({ byte_size: 4 })],
    }, { 'policies/policy-1': { bytes: Buffer.from('abc') } }, ['attachments', 'policy_versions']);
    assert.equal(result.attachments.ok, false);
    assert.equal(result.attachments.mismatched_objects.length, 1);
    assert.equal(result.attachments.mismatched_objects[0].id, 'policy-1');
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });

  await t.test('policy object hash differs', async () => {
    const result = await inspect({
      attachments: [],
      tickets: [{ id: 'ticket-1' }],
      policy_versions: [policyRow({ sha256: '0'.repeat(64) })],
    }, { 'policies/policy-1': { bytes: Buffer.from('abc') } }, ['attachments', 'policy_versions']);
    assert.equal(result.attachments.ok, false);
    assert.equal(result.attachments.mismatched_objects.length, 1);
    assert.equal(result.attachments.mismatched_objects[0].id, 'policy-1');
    assert.deepEqual(result.attachments.missing_objects, []);
    assert.deepEqual(result.attachments.orphan_targets, []);
    assert.deepEqual(result.attachments.extra_objects, []);
  });
});

test('ledger export checks the company binding on each branch', async (t) => {
  await t.test('company table with a missing binding object', async (t2) => {
    const base = await temporary(t2);
    const source = join(base, 'source');
    const output = join(base, 'ledger.json');
    await mkdir(source);
    await withPersistence(source, {}, async ({ db }) => {
      await db.prepare(`CREATE TABLE surf_company (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        company TEXT NOT NULL, pair TEXT NOT NULL, run TEXT)`).run();
      await db.prepare(`INSERT INTO surf_company (singleton,company,pair)
        VALUES (1,'alpha','pair-1')`).run();
    });
    await assert.rejects(
      () => exportAccessLedger({ source, out: output, company: 'alpha' }),
      (error) => /SURF company binding mismatch/.test(error.message),
    );
    assert.equal(await pathExists(output), false);
  });

  await t.test('no company table with an existing binding object', async (t2) => {
    const base = await temporary(t2);
    const source = join(base, 'source');
    const output = join(base, 'ledger.json');
    await mkdir(source);
    await withPersistence(source, {}, async ({ db, r2 }) => {
      await db.prepare('CREATE TABLE probe (id INTEGER)').run();
      await r2.put('surf-organization-v1', 'pair-1');
    });
    await assert.rejects(
      () => exportAccessLedger({ source, out: output }),
      (error) => /SURF company binding mismatch/.test(error.message),
    );
    assert.equal(await pathExists(output), false);
  });
});
