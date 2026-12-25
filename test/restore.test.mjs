// Stage 5 backup/restore round-trip test.
//
// The test uses a temporary Miniflare persistence directory with real D1 and a
// real R2 bucket. It applies every migration/seed, creates a real catalog
// approval history and real attachment bytes through src/attachments.ts, takes
// a backup, tampers with throwaway copies to prove detection, restores into a
// new directory, and reads the resulting admin report through
// src/restore-report.ts. The repository's .local directory is never touched.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  appendFile, cp, mkdtemp, readFile, readdir, rm, stat, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { compareSnapshots, withPersistence } from '../local/backup-snapshot.mjs';
import { createBackup, verifyBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';
import { pathExists, sha256Hex } from '../local/backup-common.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ticket = 'c0000000-0000-4000-8000-000000000001';
const signingKey = 'local-restore-test-signing-key-32-bytes-minimum';

let base;
let source;
let backup;
let resumedBackup;
let workTarget;
let tampered;
let missing;
let nonEmpty;
let bundle;
let esbuildDir;
let backupResult;
let expectedApproved;
let extendedRequestId;
let sessions = new Map();

function statements(sql) {
  return splitSqlStatements(sql, 'test');
}

async function apply(db, path, version) {
  const already = await db.prepare('SELECT version FROM local_migrations WHERE version = ?')
    .bind(version).first();
  if (already) return;
  const sql = await readFile(path, 'utf8');
  await db.batch([
    ...statements(sql).map((part) => db.prepare(part)),
    db.prepare('INSERT INTO local_migrations(version) VALUES (?)').bind(version),
  ]);
}

async function sessionFor(db, userId) {
  const existing = sessions.get(userId);
  if (existing) return existing;
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = sha256Hex(new TextEncoder().encode(token));
  await db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
    VALUES (?,?,unixepoch() + 28800)`).bind(hash, userId).run();
  sessions.set(userId, hash);
  return hash;
}

async function contextFor(db, userId, {
  method = 'GET', path = '/api/v1/tickets', headers = {}, body,
} = {}) {
  const actor = await db.prepare(`SELECT id, role, name, department, authz_version
    FROM users WHERE id = ? AND active = 1`).bind(userId).first();
  assert.ok(actor, `active user ${userId}`);
  const session = await sessionFor(db, userId);
  const request = new Request('http://127.0.0.1:8794' + path, {
    method,
    headers: { origin: 'http://127.0.0.1:8794', ...headers },
    body,
  });
  return {
    db: db.withSession('first-primary'),
    actor,
    session,
    request,
    correlation: crypto.randomUUID(),
  };
}

async function upload(db, r2, userId, type, targetId, {
  filename, bytes, contentType = 'text/plain', visibility = 'public', inspector,
}) {
  const collection = type === 'ticket' ? 'tickets' : 'requests';
  const query = new URLSearchParams({ filename, visibility });
  const ctx = await contextFor(db, userId, {
    method: 'POST',
    path: `/api/v1/${collection}/${targetId}/attachments?${query}`,
    headers: {
      'content-type': contentType,
      'idempotency-key': crypto.randomUUID(),
    },
    body: bytes,
  });
  const response = await bundle.attachmentUpload(ctx,
    { ATTACHMENTS: r2, ATTACHMENT_SIGNING_KEY: signingKey }, type, targetId, { inspector });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return data.attachment;
}

async function seedApprovalHistory(db) {
  const now = new Date().toISOString();
  const requestId = crypto.randomUUID();
  const generatedTicket = 'c0000000-0000-4000-8000-000000000007';
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    generatedTicket, 'requester', 'PC 貸与（復元照合）', '承認履歴を含む復元照合対象です。',
    'device', 1, 1, 'open', 'helpdesk', 'agent', '', now, now, null, 'request',
  ).run();
  await db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,
     state,ticket_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    requestId, 'pc-loan', 1, 'requester', 'manager', 'service-owner',
    3, 1, 'approved', generatedTicket, now, now,
  ).run();
  await db.prepare(`INSERT INTO catalog_submissions
    (request_id,content_version,answers_json,submitted_at) VALUES (?,?,?,?)`).bind(
    requestId, 1, JSON.stringify({
      model: 'Windows ノート', startDate: '2027-01-12', pickup: '東京本社',
      reason: '復元照合の承認履歴',
    }), now,
  ).run();
  for (const [step, actor] of [['manager', 'manager'], ['owner', 'service-owner']]) {
    const eventId = crypto.randomUUID();
    await db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      eventId, actor, crypto.randomUUID(), 'catalog.decision', requestId,
      sha256Hex(new TextEncoder().encode(`approval:${requestId}:${step}`)),
      JSON.stringify({ requestId, step, decision: 'approve' }),
      crypto.randomUUID(), now,
    ).run();
    await db.prepare(`INSERT INTO catalog_approvals
      (request_id,content_version,step,actor_id,decision,reason,event_id,decided_at)
      VALUES (?,?,?,?,?,?,?,?)`).bind(
      requestId, 1, step, actor, 'approve', '', eventId, now,
    ).run();
  }
  return { requestId, generatedTicket };
}

async function bundleModules() {
  esbuildDir = await mkdtemp(join(tmpdir(), 'surf-restore-bundle-'));
  const worker = join(esbuildDir, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("ok"); } };\n');
  const outfile = join(esbuildDir, 'module.mjs');
  const entry = `
    export { attachmentUpload, attachmentList } from ${JSON.stringify(join(root, 'src/attachments.ts'))};
    export { restoreReportRoute } from ${JSON.stringify(join(root, 'src/restore-report.ts'))};
  `;
  await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'restore-test-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2023',
    outfile,
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + '?v=' + Date.now());
}

before(async () => {
  bundle = await bundleModules();
  base = await mkdtemp(join(tmpdir(), 'surf-restore-test-'));
  source = join(base, 'source');
  backup = join(base, 'backup');
  resumedBackup = join(base, 'backup-interrupted');
  workTarget = join(base, 'restored-interrupted');
  tampered = join(base, 'tampered');
  missing = join(base, 'missing');
  nonEmpty = join(base, 'non-empty');
  await withPersistence(source, {}, async ({ db, r2 }) => {
    await db.prepare('CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    for (const file of (await readdir(join(root, 'migrations'))).sort()) {
      if (/^\d+_.+\.sql$/.test(file)) await apply(db, join(root, 'migrations', file), file);
    }
    await apply(db, join(root, 'local/seed.sql'), 'local-seed-v1');
    await apply(db, join(root, 'local/catalog-seed.sql'), 'local-catalog-seed-v1');
    for (const id of ['requester', 'agent', 'manager', 'service-owner', 'admin']) {
      await sessionFor(db, id);
    }

    // Approved request, two ordered approval receipts and the generated ticket.
    const { requestId, generatedTicket } = await seedApprovalHistory(db);

    // Extended (Draflow) request: its route is the authority, while the legacy
    // manager/owner columns are compatibility values. Request attachments are
    // still keyed by the canonical catalog_requests.id.
    extendedRequestId = crypto.randomUUID();
    const now = new Date().toISOString();
    const route = JSON.stringify({
      steps: [{ step_key: 'owner', step_kind: 'fixed', approver_id: 'service-owner' }],
    });
    await db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,
       state,workflow_state,step_index,ticket_id,route_json,route_digest,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      extendedRequestId, 'pc-loan', 1, 'requester', 'manager', 'service-owner',
      2, 1, 'manager', 'step-0', 0, null, route,
      sha256Hex(new TextEncoder().encode(route)), now, now,
    ).run();

    expectedApproved = new Map();
    const approvedTicket = await upload(db, r2, 'agent', 'ticket', ticket, {
      filename: 'ticket-evidence.txt',
      bytes: new TextEncoder().encode('approved ticket bytes for restore'),
    });
    expectedApproved.set(approvedTicket.id, approvedTicket.sha256);
    const approvedRequest = await upload(db, r2, 'requester', 'request', requestId, {
      filename: 'request-evidence.csv',
      bytes: new TextEncoder().encode('a,b\n1,2\n'),
      contentType: 'text/csv',
    });
    expectedApproved.set(approvedRequest.id, approvedRequest.sha256);
    const extendedEvidence = await upload(db, r2, 'requester', 'request', extendedRequestId, {
      filename: 'extended-request-evidence.txt',
      bytes: new TextEncoder().encode('extended request evidence bytes'),
    });
    expectedApproved.set(extendedEvidence.id, extendedEvidence.sha256);
    const pending = await upload(db, r2, 'agent', 'ticket', ticket, {
      filename: 'pending.log',
      bytes: new TextEncoder().encode('pending staging bytes'),
      inspector: { name: 'offline-test', inspect: async () => ({ outcome: 'unavailable' }) },
    });
    assert.equal(pending.status, 'pending');
    const rejected = await upload(db, r2, 'agent', 'ticket', ticket, {
      filename: 'rejected.txt',
      bytes: new TextEncoder().encode('SURF-SYNTHETIC-MALWARE'),
    });
    assert.equal(rejected.status, 'rejected');
    const generated = await upload(db, r2, 'agent', 'ticket', generatedTicket, {
      filename: 'approved-generated-ticket.txt',
      bytes: new TextEncoder().encode('approved generated ticket bytes'),
    });
    expectedApproved.set(generated.id, generated.sha256);
  });

  backupResult = await createBackup({
    source, destination: backup, label: 'restore round-trip',
  });
});

after(async () => {
  if (base) await rm(base, { recursive: true, force: true });
  if (esbuildDir) await rm(esbuildDir, { recursive: true, force: true });
});

test('backup manifest records D1/R2 counts, approved SHA-256, ACL, search and history', async () => {
  const manifest = JSON.parse(await readFile(join(backup, 'manifest.json'), 'utf8'));
  assert.equal(manifest.format, 'surf-local-backup');
  assert.equal(manifest.format_version, 1);
  assert.ok(manifest.payload.file_count > 0);
  assert.match(manifest.payload.tree_sha256, /^[a-f0-9]{64}$/);
  assert.match(manifest.integrity.logical_sha256, /^[a-f0-9]{64}$/);
  assert.equal(manifest.logical.database.quick_check.ok, true);
  assert.ok(manifest.logical.database.tables.tickets >= 7);
  assert.ok(manifest.logical.database.tables.catalog_approvals >= 2);
  assert.ok(manifest.logical.history.tickets.count >= 7);
  assert.ok(manifest.logical.history.approvals.count >= 2);
  assert.ok(manifest.logical.acl.users.length >= 6);
  assert.ok(manifest.logical.acl.ticket_access.length >= 5);
  assert.ok(manifest.logical.search.queries.length > 0);
  assert.equal(manifest.logical.attachments.counts.approved, expectedApproved.size);
  assert.equal(manifest.logical.attachments.counts.pending, 1);
  assert.equal(manifest.logical.attachments.counts.rejected, 1);
  assert.equal(manifest.logical.attachments.ok, true);
  assert.deepEqual(manifest.logical.attachments.missing_objects, []);
  assert.deepEqual(manifest.logical.attachments.mismatched_objects, []);
  assert.deepEqual(manifest.logical.attachments.orphan_targets, []);
  assert.deepEqual(manifest.logical.attachments.extra_objects, []);
  for (const row of manifest.logical.attachments.approved) {
    assert.equal(row.bytes_match, true);
    assert.equal(row.object_sha256, expectedApproved.get(row.id));
    assert.equal(row.sha256, expectedApproved.get(row.id));
    assert.equal(row.target_exists, true);
  }
  const evidence = manifest.logical.attachments.approved.find((row) => row.filename === 'ticket-evidence.txt');
  assert.equal(evidence.sha256, sha256Hex(new TextEncoder().encode('approved ticket bytes for restore')));
  const extended = manifest.logical.attachments.approved.find((row) => row.target_id === extendedRequestId);
  assert.ok(extended, 'extended request attachment is present');
  assert.equal(extended.target_type, 'request');
  assert.equal(extended.target_exists, true);
  const extraKeys = new Set(manifest.logical.attachments.extra_objects.map((object) => object.key));
  for (const row of manifest.logical.attachments.approved) {
    assert.equal(extraKeys.has(row.staging_key), false, `approved staging_key is referenced: ${row.id}`);
  }
  assert.ok(manifest.logical.attachments.rows.some((row) => row.status === 'pending' && row.object_exists));
  assert.ok(manifest.logical.attachments.rows.some((row) => row.status === 'rejected'));
});

test('an older manifest that listed an approved staging copy as extra still verifies', async () => {
  const manifest = JSON.parse(await readFile(join(backup, 'manifest.json'), 'utf8'));
  const expected = structuredClone(manifest.logical);
  const approved = expected.attachments.approved.find((row) => row.staging_key);
  assert.ok(approved);
  expected.attachments.extra_objects.push({
    key: approved.staging_key, size: approved.byte_size, sha256: approved.sha256,
  });

  const comparison = compareSnapshots(expected, manifest.logical);
  assert.equal(comparison.status, 'verified',
    JSON.stringify(comparison.checks.filter((check) => check.status !== 'pass')));
  assert.equal(comparison.checks.some((check) => check.id === 'attachments.extra_objects'), false);
});

test('an interrupted backup resumes with the same id and verifies', async () => {
  let copied = 0;
  await assert.rejects(
    () => createBackup({
      source,
      destination: resumedBackup,
      label: 'resume backup',
      hooks: {
        afterCopyFile() {
          copied += 1;
          if (copied === 2) throw new Error('simulated backup interruption');
        },
      },
    }),
    /simulated backup interruption/,
  );
  const statePath = join(resumedBackup, 'backup-state.json');
  const interrupted = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(interrupted.status, 'in_progress');
  assert.ok(Object.keys(interrupted.files).length >= 1);

  const resumed = await createBackup({
    source, destination: resumedBackup, label: 'resume backup',
  });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.manifest.backup_id, interrupted.backup_id);
  assert.equal(resumed.manifest.label, 'resume backup');
  const check = await verifyBackup({ backupDir: resumedBackup, deep: false });
  assert.equal(check.ok, true);
  const completed = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(completed.status, 'complete');
  assert.equal(completed.manifest_sha256, resumed.manifestSha256);
});

test('verification detects a modified payload file and a missing object payload', async () => {
  const good = await verifyBackup({ backupDir: backup });
  assert.equal(good.ok, true, JSON.stringify(good.errors));

  await cp(backup, tampered, { recursive: true });
  const sqliteFile = backupResult.manifest.payload.files.find((file) => file.path.endsWith('.sqlite'));
  assert.ok(sqliteFile);
  await appendFile(join(tampered, 'data', sqliteFile.path), Buffer.from([0]));
  const bad = await verifyBackup({ backupDir: tampered });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((error) => error.code === 'MODIFIED'));

  await assert.rejects(
    () => restoreBackup({ backup: tampered, target: join(base, 'must-not-exist') }),
    (error) => error.code === 'RESTORE_BACKUP_INVALID',
  );
  assert.equal(await pathExists(join(base, 'must-not-exist')), false);

  await cp(backup, missing, { recursive: true });
  const missingFile = backupResult.manifest.payload.files.find((file) => file.path.endsWith('.sqlite'));
  await rm(join(missing, 'data', missingFile.path));
  const absent = await verifyBackup({ backupDir: missing });
  assert.equal(absent.ok, false);
  assert.ok(absent.errors.some((error) => error.code === 'MISSING'));
});

test('restore refuses an existing target and preserves its bytes', async () => {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(nonEmpty, { recursive: true });
  await writeFile(join(nonEmpty, 'keep.txt'), 'do not overwrite\n');
  await assert.rejects(
    () => restoreBackup({ backup, target: nonEmpty }),
    (error) => error.code === 'TARGET_NOT_EMPTY',
  );
  assert.equal(await readFile(join(nonEmpty, 'keep.txt'), 'utf8'), 'do not overwrite\n');
});

test('an interrupted copy resumes from its marker and produces a verified report', async () => {
  let copied = 0;
  await assert.rejects(
    () => restoreBackup({
      backup,
      target: workTarget,
      hooks: {
        afterCopyFile() {
          copied += 1;
          if (copied === 3) throw new Error('simulated interruption');
        },
      },
    }),
    /simulated interruption/,
  );
  const statePath = join(workTarget, 'restore-state.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(state.status, 'in_progress');
  assert.equal(state.phase, 'copy');
  assert.ok(Object.keys(state.files).length >= 1);
  const stalePart = join(workTarget, 'data', Object.keys(state.files)[0] + '.surf-part');
  await writeFile(stalePart, 'stale temporary copy');

  const resumed = await restoreBackup({ backup, target: workTarget });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.report.status, 'verified');
  const finished = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(finished.status, 'complete');
  assert.equal(finished.phase, 'complete');
  assert.match(finished.report_sha256, /^[a-f0-9]{64}$/);
  const reportFile = JSON.parse(await readFile(join(workTarget, 'restore-report.json'), 'utf8'));
  assert.equal(reportFile.status, 'verified');
  assert.equal(reportFile.summary.failed, 0);
  assert.equal(reportFile.summary.approved_attachment_count, expectedApproved.size);
  assert.equal(reportFile.attachments.counts.rejected, 1);
  assert.deepEqual(reportFile.attachments.extra_objects, []);
  assert.ok(reportFile.checks.every((check) => check.status !== 'fail'));
  assert.equal(reportFile.history.approvals.count, 2);
  assert.equal(reportFile.history.tickets.count, 7);
  assert.equal(reportFile.history.tickets.number_range.last, 7);
  assert.equal(reportFile.acl.users.length, 6);
  assert.ok(reportFile.search.queries.some((query) => query.term === 'VPN'));
  for (const row of reportFile.attachments.approved) {
    assert.equal(row.bytes_match, true);
    assert.equal(row.object_sha256, expectedApproved.get(row.id));
    assert.equal(row.target_exists, true);
  }
  const extendedReportRow = reportFile.attachments.approved
    .find((row) => row.target_id === extendedRequestId);
  assert.ok(extendedReportRow, 'extended request attachment survives restore');
  assert.equal(extendedReportRow.target_exists, true);

  const stored = await withPersistence(join(workTarget, 'data'), {}, async ({ db }) => {
    const rows = await db.prepare(`SELECT id, status, summary_json, attachments_json,
      acl_json, search_json, history_json, checks_json, report_json
      FROM restore_reports ORDER BY generated_at DESC`).all();
    return rows.results;
  });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, reportFile.id);
  assert.equal(stored[0].status, 'verified');
  assert.equal(JSON.parse(stored[0].summary_json).failed, 0);
  assert.equal(JSON.parse(stored[0].attachments_json).counts.approved, expectedApproved.size);
  assert.ok(JSON.parse(stored[0].acl_json).ticket_access.length >= 5);
  assert.ok(JSON.parse(stored[0].search_json).queries.length > 0);
  assert.equal(JSON.parse(stored[0].history_json).approvals.count, 2);
  assert.ok(Array.isArray(JSON.parse(stored[0].checks_json)));
  assert.ok(JSON.parse(stored[0].report_json).database.tables);

  const before = await stat(join(workTarget, 'restore-report.json'));
  await assert.rejects(
    () => restoreBackup({ backup, target: workTarget }),
    (error) => error.code === 'RESTORE_EXISTS',
  );
  const afterStat = await stat(join(workTarget, 'restore-report.json'));
  assert.equal(afterStat.mtimeMs, before.mtimeMs);
});

test('the admin-only handler lists and reads the restored receipt', async () => {
  const adminReport = await withPersistence(join(workTarget, 'data'), {}, async ({ db }) => {
    const admin = await contextFor(db, 'admin', {
      path: '/api/v1/restore-reports',
    });
    const listResponse = await bundle.restoreReportRoute(admin, new URL('http://127.0.0.1:8794/api/v1/restore-reports'));
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json();
    assert.equal(list.reports.length, 1);
    assert.equal(list.reports[0].status, 'verified');
    const id = list.reports[0].id;

    const detailResponse = await bundle.restoreReportRoute(
      admin, new URL(`http://127.0.0.1:8794/api/v1/restore-reports/${id}`),
    );
    assert.equal(detailResponse.status, 200);
    const detail = (await detailResponse.json()).report;
    assert.equal(detail.id, id);
    assert.equal(detail.attachments.counts.approved, expectedApproved.size);
    assert.equal(detail.history.approvals.count, 2);
    assert.ok(Object.hasOwn(detail.database.tables, 'restore_reports'));

    const agent = await contextFor(db, 'agent', {
      path: '/api/v1/restore-reports',
    });
    await assert.rejects(
      () => bundle.restoreReportRoute(agent, new URL('http://127.0.0.1:8794/api/v1/restore-reports')),
      (error) => error.status === 403 && error.code === 'FORBIDDEN',
    );
    const notOwned = await bundle.restoreReportRoute(admin,
      new URL('http://127.0.0.1:8794/api/v1/tickets'));
    assert.equal(notOwned, undefined);
    return detail;
  });
  assert.equal(adminReport.label, 'restore round-trip');
});

test('an unreferenced R2 object is a warning while the restored copy still verifies', async () => {
  const orphanSource = join(base, 'orphan-source');
  const orphanBackup = join(base, 'orphan-backup');
  const orphanTarget = join(base, 'orphan-target');
  await cp(source, orphanSource, { recursive: true });
  await withPersistence(orphanSource, {}, async ({ r2 }) => {
    await r2.put('orphan/unreferenced.bin', new TextEncoder().encode('orphan bytes'));
  });

  const created = await createBackup({
    source: orphanSource, destination: orphanBackup, label: 'orphan warning',
  });
  assert.deepEqual(created.manifest.logical.attachments.extra_objects.map((object) => object.key),
    ['orphan/unreferenced.bin']);
  assert.equal(created.manifest.checks.logical_verified, true);

  const restored = await restoreBackup({ backup: orphanBackup, target: orphanTarget });
  assert.equal(restored.report.status, 'verified');
  assert.equal(restored.report.summary.failed, 0);
  assert.equal(restored.report.summary.warnings, 1);
  const warning = restored.report.checks.find((check) => check.id === 'attachments.extra_objects');
  assert.ok(warning);
  assert.equal(warning.status, 'warning');
  assert.deepEqual(warning.details.map((object) => object.key), ['orphan/unreferenced.bin']);
});

test('a pre-migration D1 generation backs up, restores, and starts with the new schema', async () => {
  const legacySource = join(base, 'legacy-source');
  const legacyBackup = join(base, 'legacy-backup');
  const legacyTarget = join(base, 'legacy-restored');
  await withPersistence(legacySource, {}, async ({ db }) => {
    await db.prepare(
      'CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    for (const file of ['0001_core.sql', '0002_request_and_policy.sql', '0003_service_catalog.sql']) {
      await apply(db, join(root, 'migrations', file), file);
    }
    await apply(db, join(root, 'local/seed.sql'), 'local-seed-v1');
    await apply(db, join(root, 'local/catalog-seed.sql'), 'local-catalog-seed-v1');
  });

  const created = await createBackup({
    source: legacySource, destination: legacyBackup, label: 'legacy schema',
  });
  const legacyLedger = join(base, 'legacy-access-ledger.json');
  await exportAccessLedger({ source: legacySource, out: legacyLedger });
  const logical = created.manifest.logical;
  assert.equal(logical.database.quick_check.ok, true);
  assert.equal(logical.attachments.present, false);
  assert.equal(logical.attachments.ok, true);
  assert.deepEqual(logical.acl.schema, {
    missing_tables: ['departments'],
    missing_columns: {
      users: ['manager_id'],
      support_groups: ['active', 'successor_id'],
    },
  });
  assert.deepEqual(logical.search.schema.missing_tables, []);
  assert.ok(logical.history.schema.missing_tables.includes('ticket_merges'));
  assert.equal(logical.database.tables.users, 6);
  assert.equal(logical.database.tables.tickets, 6);
  assert.equal(logical.history.tickets.count, 6);
  assert.equal(logical.acl.users.length, 6);
  assert.equal(logical.acl.ticket_access.length, 6);
  assert.match(logical.database.table_digests.users, /^[a-f0-9]{64}$/);
  assert.ok(logical.search.queries.length > 0);
  assert.deepEqual(Object.keys(logical.database.tables)
    .filter((name) => name.startsWith('_cf_') || name.startsWith('sqlite_')), []);

  const restored = await restoreBackup({ backup: legacyBackup, target: legacyTarget });
  const legacyPlan = await planAccessApply({
    data: restored.data, ledger: legacyLedger, actor: 'admin',
  });
  const legacyApplied = await applyAccessApply({
    data: restored.data, ledger: legacyLedger, actor: 'admin', confirm: legacyPlan.plan_sha256,
  });
  assert.equal(legacyApplied.ok, true);
  assert.equal(restored.report.status, 'verified');
  assert.equal(restored.report.summary.failed, 0);
  assert.equal(restored.report.summary.schema_applied, true);
  assert.deepEqual(restored.report.acl.schema, logical.acl.schema);
  assert.equal(restored.report.database.tables.tickets, 6);
  assert.equal(restored.report.database.tables.users, 6);
  assert.deepEqual(restored.report.attachments.extra_objects, []);

  const runtime = await import(pathToFileURL(join(root, 'local/runtime.mjs')).href + '?v=' + Date.now());
  const app = await runtime.start({ persist: join(legacyTarget, 'data') });
  try {
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM users').first('n'), 6);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM tickets').first('n'), 6);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM replies').first('n'), 2);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM articles').first('n'), 4);
    const userColumns = (await app.db.prepare('PRAGMA table_info(users)').all()).results
      .map((column) => column.name);
    assert.ok(userColumns.includes('manager_id'));
    const managers = await app.db.prepare(
      'SELECT count(*) AS n FROM users WHERE manager_id IS NOT NULL').first('n');
    assert.ok(managers >= 4, `manager_id was populated for ${managers} users`);
    const foreignKeys = await app.db.prepare('PRAGMA foreign_key_check').all();
    assert.equal(foreignKeys.results.length, 0);
    const ledger = await app.db.prepare(
      'SELECT count(*) AS n FROM local_migrations').first('n');
    assert.ok(ledger >= 22, `migrations applied: ${ledger}`);
  } finally {
    await app.mf.dispose();
  }
});

test('the restore screen is a side-effect-free module with complete report rendering', async () => {
  const module = await import(pathToFileURL(join(root, 'public/restore-ui.js')).href + '?v=' + Date.now());
  assert.equal(typeof module.mountRestoreReports, 'function');
  assert.equal(typeof module.unmountRestoreReports, 'function');
  assert.equal(typeof module.restoreReportDetailHtml, 'function');
  assert.equal(typeof module.restoreReportListHtml, 'function');
  const report = JSON.parse(await readFile(join(workTarget, 'restore-report.json'), 'utf8'));
  const html = module.restoreReportDetailHtml(report);
  assert.match(html, /許可済みバイトの SHA-256/);
  assert.match(html, /ACL・閲覧範囲/);
  assert.match(html, /チケット・承認履歴/);
  assert.match(html, new RegExp(expectedApproved.values().next().value));
  assert.match(html, /restore round-trip/);
});
