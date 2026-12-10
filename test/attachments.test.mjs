// Stage 3 attachment tests.
//
// local/runtime.mjs belongs to the integration workstream and is intentionally
// not edited here. This file starts the same Miniflare/workerd + D1 stack and
// adds a real R2 binding, applies the project migrations/seed against that
// running instance, bundles the new module with the existing esbuild dev
// dependency, and calls the real attachment functions with real D1/R2 handles.
// No fake bucket or fake D1 is used for the storage assertions.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ticket = 'c0000000-0000-4000-8000-000000000001';
const request = 'e0000000-0000-4000-8000-000000000001';
const maxBytes = 8 * 1024 * 1024;

let mf;
let db;
let r2;
let attachments;
let tempDir;
let env;
const sessions = new Map();

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(bytes) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

async function apply(db, path, version) {
  const already = await db.prepare('SELECT version FROM local_migrations WHERE version = ?')
    .bind(version).first();
  if (already) return;
  const sql = await readFile(path, 'utf8');
  await db.batch([
    ...splitSqlStatements(sql, path).map((part) => db.prepare(part)),
    db.prepare('INSERT INTO local_migrations(version) VALUES (?)').bind(version),
  ]);
}

async function sessionFor(userId) {
  const existing = sessions.get(userId);
  if (existing) return existing;
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = await sha256(new TextEncoder().encode(token));
  await db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
    VALUES (?,?,unixepoch() + 28800)`).bind(hash, userId).run();
  sessions.set(userId, hash);
  return hash;
}

async function contextFor(userId, {
  method = 'GET', path = '/api/v1/tickets', headers = {}, body, url,
} = {}) {
  const actor = await db.prepare(`SELECT id, role, name, department, authz_version
    FROM users WHERE id = ? AND active = 1`).bind(userId).first();
  assert.ok(actor, `active user ${userId}`);
  const session = await sessionFor(userId);
  const request = new Request(url ?? 'http://127.0.0.1:8794' + path, {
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

async function upload(userId, type, targetId, {
  filename = 'note.txt',
  bytes = new TextEncoder().encode('attachment body'),
  contentType = 'text/plain',
  visibility = 'public',
  operation = crypto.randomUUID(),
  inspector,
  now,
} = {}) {
  const target = type === 'ticket' ? 'tickets' : 'requests';
  const query = new URLSearchParams({ filename, visibility });
  const ctx = await contextFor(userId, {
    method: 'POST',
    path: `/api/v1/${target}/${targetId}/attachments?${query}`,
    headers: { 'content-type': contentType, 'idempotency-key': operation },
    body: bytes,
  });
  try {
    const response = await attachments.attachmentUpload(ctx, env, type, targetId, { inspector, now });
    const data = await response.json();
    return { response, data, ctx, operation };
  } catch (error) {
    const status = error?.status ?? 500;
    const data = { code: error?.code, message: error?.message };
    return { response: { status }, data, error: { ...data, status }, ctx, operation };
  }
}

async function uploadResult(...args) {
  return upload(...args);
}

async function list(userId, type, targetId) {
  const target = type === 'ticket' ? 'tickets' : 'requests';
  const ctx = await contextFor(userId, { path: `/api/v1/${target}/${targetId}/attachments` });
  try {
    const response = await attachments.attachmentList(ctx, type, targetId);
    return { response, data: await response.json() };
  } catch (error) {
    const status = error?.status ?? 500;
    const data = { code: error?.code, message: error?.message };
    return { response: { status }, data, error: { ...data, status } };
  }
}

async function sign(userId, type, targetId, attachmentId, options = {}) {
  const target = type === 'ticket' ? 'tickets' : 'requests';
  const ctx = await contextFor(userId, {
    method: 'POST',
    path: `/api/v1/${target}/${targetId}/attachments/${attachmentId}/download`,
  });
  try {
    const response = await attachments.attachmentSign(ctx, env, type, targetId, attachmentId, options);
    return { response, data: await response.json() };
  } catch (error) {
    const status = error?.status ?? 500;
    const data = { code: error?.code, message: error?.message };
    return { response: { status }, data, error: { ...data, status } };
  }
}

async function download(userId, type, targetId, attachmentId, url, options = {}) {
  const parsed = new URL(url, 'http://127.0.0.1:8794');
  const ctx = await contextFor(userId, { path: parsed.pathname + parsed.search });
  try {
    const response = await attachments.attachmentDownload(
      ctx, env, type, targetId, attachmentId, parsed, options,
    );
    if (response.ok) {
      return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
    }
    return { response, error: await response.json() };
  } catch (error) {
    const status = error?.status ?? 500;
    const body = { code: error?.code, message: error?.message };
    return { response: { status }, error: { ...body, status } };
  }
}

async function inspect(userId, type, targetId, attachmentId, options = {}) {
  const target = type === 'ticket' ? 'tickets' : 'requests';
  const ctx = await contextFor(userId, {
    method: 'POST',
    path: `/api/v1/${target}/${targetId}/attachments/${attachmentId}/inspect`,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  try {
    const response = await attachments.attachmentInspect(
      ctx, env, type, targetId, attachmentId, options,
    );
    return { response, data: await response.json() };
  } catch (error) {
    const status = error?.status ?? 500;
    const data = { code: error?.code, message: error?.message };
    return { response: { status }, data, error: { ...data, status } };
  }
}

async function reply(userId, ticketId, body = '検査待ちでも返信できます。') {
  const ctx = await contextFor(userId, {
    method: 'POST',
    path: `/api/v1/tickets/${ticketId}/replies`,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ body, visibility: 'public' }),
  });
  const response = await attachments.replyCreate(ctx, ticketId);
  return { response, data: await response.json() };
}

async function bundleModule() {
  tempDir = await mkdtemp(join(tmpdir(), 'surf-attachments-'));
  const worker = join(tempDir, 'worker.mjs');
  await writeFile(worker, 'export default { fetch() { return new Response("test"); } };\n');
  const outfile = join(tempDir, 'module.mjs');
  const entry = `
    export * from ${JSON.stringify(join(root, 'src/attachments.ts'))};
    export { replyCreate } from ${JSON.stringify(join(root, 'src/tickets.ts'))};
  `;
  await build({
    stdin: { contents: entry, resolveDir: root, sourcefile: 'attachment-test-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2023',
    outfile,
    logLevel: 'silent',
  });
  return { worker, module: await import(pathToFileURL(outfile).href + '?v=' + Date.now()) };
}

before(async () => {
  const bundled = await bundleModule();
  attachments = bundled.module;
  mf = new Miniflare({
    ...convertV4MiniflareOptions({
      compatibilityDate: '2026-12-08',
      modules: [{ type: 'ESModule', path: bundled.worker }],
      modulesRoot: tempDir,
      d1Databases: { DB: 'surf-attachments-test' },
      r2Buckets: { ATTACHMENTS: 'surf-attachments-local' },
    }),
    telemetry: { enabled: false },
    enableDevRegistry: false,
  });
  db = await mf.getD1Database('DB');
  r2 = await mf.getR2Bucket('ATTACHMENTS');
  env = { ATTACHMENTS: r2, ATTACHMENT_SIGNING_KEY: 'local-test-only-signing-key-32-bytes-minimum' };
  await db.prepare('CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
  for (const file of (await readdir(join(root, 'migrations'))).sort()) {
    if (/^\d+_.+\.sql$/.test(file)) await apply(db, join(root, 'migrations', file), file);
  }
  await apply(db, join(root, 'local/seed.sql'), 'local-seed-v1');
  await apply(db, join(root, 'local/catalog-seed.sql'), 'local-catalog-seed-v1');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
    VALUES (?, 'pc-loan', 1, 'requester', 'manager', 'service-owner', 'manager', ?, ?)`)
    .bind(request, now, now).run();
});

after(async () => {
  await mf?.dispose();
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test('scopes public/private attachments to the current ticket audience', async () => {
  const empty = await list('requester', 'ticket', ticket);
  assert.equal(empty.response.status, 200);
  assert.equal(empty.data.attachments.length, 0);

  const own = await upload('requester', 'ticket', ticket, {
    filename: 'requester-public.txt',
  });
  assert.equal(own.response.status, 201);
  assert.equal(own.data.attachment.status, 'approved');
  assert.equal(own.data.attachment.visibility, 'public');

  const denied = await upload('requester', 'ticket', ticket, {
    filename: 'requester-private.txt', visibility: 'private',
  });
  assert.equal(denied.response.status, 403);

  const note = await upload('agent', 'ticket', ticket, {
    filename: 'staff-private.txt', visibility: 'private',
  });
  assert.equal(note.response.status, 201);
  assert.equal(note.data.attachment.status, 'approved');

  const requesterView = await list('requester', 'ticket', ticket);
  assert.deepEqual(requesterView.data.attachments.map((item) => item.filename), ['requester-public.txt']);
  assert.equal(requesterView.data.can_manage, false);
  assert.equal(requesterView.data.usage.count, 1);

  const agentView = await list('agent', 'ticket', ticket);
  assert.deepEqual(agentView.data.attachments.map((item) => item.filename).sort(),
    ['requester-public.txt', 'staff-private.txt']);
  assert.equal(agentView.data.can_manage, true);

  const otherGroup = await list('platform-agent', 'ticket', ticket);
  assert.equal(otherGroup.response.status, 404);

  const adminView = await list('admin', 'ticket', ticket);
  assert.equal(adminView.response.status, 200);
  assert.equal(adminView.data.attachments.length, 2);

  const stored = await db.prepare(`SELECT staging_key, object_key, sha256, byte_size
    FROM attachments WHERE id = ?`).bind(own.data.attachment.id).first();
  assert.match(stored.staging_key, new RegExp(`^quarantine/ticket/${ticket}/`));
  assert.match(stored.object_key, new RegExp(`^approved/ticket/${ticket}/`));
  const object = await r2.get(stored.object_key);
  assert.ok(object);
  assert.equal(await sha256(new Uint8Array(await object.arrayBuffer())), stored.sha256);
  assert.equal(object.size, stored.byte_size);
});

test('enforces explicit size, extension, and content-type limits', async () => {
  const path = await upload('agent', 'ticket', ticket, {
    filename: '../escape.txt',
  });
  assert.equal(path.response.status, 400);

  const executable = await upload('agent', 'ticket', ticket, {
    filename: 'payload.exe',
    contentType: 'application/x-msdownload',
    bytes: new Uint8Array([0x4d, 0x5a]),
  });
  assert.equal(executable.response.status, 415);

  const wrongExtension = await upload('agent', 'ticket', ticket, {
    filename: 'payload.exe', contentType: 'text/plain',
  });
  assert.equal(wrongExtension.response.status, 415);

  const mismatched = await upload('agent', 'ticket', ticket, {
    filename: 'photo.png',
    contentType: 'image/png',
    bytes: new TextEncoder().encode('not actually a png'),
  });
  assert.equal(mismatched.response.status, 201);
  assert.equal(mismatched.data.attachment.status, 'rejected');
  assert.equal(mismatched.data.attachment.rejection_reason, 'signature_mismatch');
  const hidden = await sign('agent', 'ticket', ticket, mismatched.data.attachment.id);
  assert.equal(hidden.response.status, 409);
  assert.equal(hidden.data.code, 'ATTACHMENT_NOT_READY');

  const large = await uploadResult('agent', 'ticket', ticket, {
    filename: 'large.txt',
    bytes: new Uint8Array(maxBytes + 1),
  });
  assert.equal(large.error.status, 413);

  const empty = await uploadResult('agent', 'ticket', ticket, {
    filename: 'empty.txt', bytes: new Uint8Array(),
  });
  assert.equal(empty.error.status, 400);

  const csv = await upload('agent', 'ticket', ticket, {
    filename: 'report.csv',
    contentType: 'text/csv',
    bytes: new TextEncoder().encode('name,count\nVPN,3\n'),
  });
  assert.equal(csv.response.status, 201);
  assert.equal(csv.data.attachment.status, 'approved');
});

test('promotes the exact inspected bytes and detects later corruption', async () => {
  const original = new TextEncoder().encode('the bytes that were inspected');
  const operation = crypto.randomUUID();
  const tampered = new TextEncoder().encode('a different staging payload');
  const inspector = {
    name: 'test-hook-scanner',
    async inspect() {
      const row = await db.prepare('SELECT staging_key FROM attachments WHERE id = ?')
        .bind(operation).first();
      await r2.put(row.staging_key, tampered, { sha256: await sha256(tampered) });
      return { outcome: 'clean' };
    },
  };
  const uploaded = await upload('agent', 'ticket', ticket, {
    filename: 'exact.txt', bytes: original, operation, inspector,
  });
  assert.equal(uploaded.response.status, 201);
  assert.equal(uploaded.data.attachment.status, 'approved');
  assert.equal(uploaded.data.attachment.sha256, await sha256(original));

  const stored = await db.prepare('SELECT object_key FROM attachments WHERE id = ?')
    .bind(uploaded.data.attachment.id).first();
  const promoted = new Uint8Array(await (await r2.get(stored.object_key)).arrayBuffer());
  assert.deepEqual(promoted, original);

  const signed = await sign('agent', 'ticket', ticket, uploaded.data.attachment.id);
  const fetched = await download('agent', 'ticket', ticket, uploaded.data.attachment.id,
    signed.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.deepEqual(fetched.bytes, original);

  const corrupt = new TextEncoder().encode('tampered approved object');
  await r2.put(stored.object_key, corrupt, { sha256: await sha256(corrupt) });
  const rejected = await download('agent', 'ticket', ticket, uploaded.data.attachment.id,
    signed.data.download.url);
  assert.equal(rejected.response.status, 409);
  assert.equal(rejected.error.code, 'ATTACHMENT_CORRUPTED');

  await r2.put(stored.object_key, original, { sha256: await sha256(original) });
  await r2.delete(stored.object_key);
  const missing = await download('agent', 'ticket', ticket, uploaded.data.attachment.id,
    signed.data.download.url);
  assert.equal(missing.response.status, 409);
  assert.equal(missing.error.code, 'ATTACHMENT_UNAVAILABLE');
});

test('holds unavailable inspections, keeps replies usable, and retries later', async () => {
  const offline = {
    name: 'offline-local-scanner',
    async inspect() { return { outcome: 'unavailable', reason: 'offline' }; },
  };
  const pending = await upload('agent', 'ticket', ticket, {
    filename: 'held.txt', inspector: offline,
  });
  assert.equal(pending.response.status, 201);
  assert.equal(pending.data.attachment.status, 'pending');
  assert.equal(pending.data.attachment.hold_reason, 'scanner_unavailable');
  assert.equal(pending.data.attachment.inspection_attempts, 1);

  const notReady = await sign('agent', 'ticket', ticket, pending.data.attachment.id);
  assert.equal(notReady.response.status, 409);

  const replied = await reply('agent', ticket, '検査サービス停止中でも通常の返信を投稿します。');
  assert.equal(replied.response.status, 201);
  const replyRows = await db.prepare('SELECT body FROM replies WHERE ticket_id = ? AND body = ?')
    .bind(ticket, '検査サービス停止中でも通常の返信を投稿します。').first();
  assert.equal(replyRows.body, '検査サービス停止中でも通常の返信を投稿します。');

  const thrown = await upload('agent', 'ticket', ticket, {
    filename: 'thrown.txt',
    inspector: { name: 'throwing-scanner', async inspect() { throw new Error('timeout'); } },
  });
  assert.equal(thrown.data.attachment.status, 'pending');
  assert.equal(thrown.data.attachment.hold_reason, 'scanner_error');

  const recovered = {
    name: 'recovered-local-scanner',
    async inspect() { return { outcome: 'clean' }; },
  };
  const retried = await inspect('agent', 'ticket', ticket, pending.data.attachment.id, {
    inspector: recovered,
  });
  assert.equal(retried.response.status, 200);
  assert.equal(retried.data.attachment.status, 'approved');

  const signed = await sign('agent', 'ticket', ticket, pending.data.attachment.id);
  const fetched = await download('agent', 'ticket', ticket, pending.data.attachment.id,
    signed.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.equal(new TextDecoder().decode(fetched.bytes), 'attachment body');
});

test('checks signed-link expiry, actor binding, private scope, and current membership', async () => {
  const publicFile = await upload('agent', 'ticket', ticket, {
    filename: 'signed-public.txt',
  });
  const signed = await sign('agent', 'ticket', ticket, publicFile.data.attachment.id);
  assert.match(signed.data.download.url, /[?&]token=/);
  const ok = await download('agent', 'ticket', ticket, publicFile.data.attachment.id,
    signed.data.download.url);
  assert.equal(ok.response.status, 200);
  assert.equal(new TextDecoder().decode(ok.bytes), 'attachment body');

  const wrongActor = await download('requester', 'ticket', ticket,
    publicFile.data.attachment.id, signed.data.download.url);
  assert.equal(wrongActor.response.status, 403);
  assert.equal(wrongActor.error.code, 'DOWNLOAD_TOKEN_INVALID');

  const short = await sign('agent', 'ticket', ticket, publicFile.data.attachment.id,
    { ttlSeconds: 5 });
  const expired = await download('agent', 'ticket', ticket, publicFile.data.attachment.id,
    short.data.download.url, { now: Date.now() + 6000 });
  assert.equal(expired.response.status, 403);
  assert.equal(expired.error.code, 'DOWNLOAD_TOKEN_EXPIRED');

  const privateFile = await upload('agent', 'ticket', ticket, {
    filename: 'signed-private.txt', visibility: 'private',
  });
  const privateSign = await sign('agent', 'ticket', ticket, privateFile.data.attachment.id);
  assert.equal(privateSign.response.status, 200);
  const requesterPrivate = await sign('requester', 'ticket', ticket,
    privateFile.data.attachment.id);
  assert.equal(requesterPrivate.response.status, 404);
  const requesterToken = await download('requester', 'ticket', ticket,
    privateFile.data.attachment.id, privateSign.data.download.url);
  assert.equal(requesterToken.response.status, 403);

  const staleLink = await sign('agent', 'ticket', ticket, publicFile.data.attachment.id);
  await db.prepare("DELETE FROM memberships WHERE user_id = 'agent' AND group_id = 'helpdesk'").run();
  try {
    const lost = await download('agent', 'ticket', ticket, publicFile.data.attachment.id,
      staleLink.data.download.url);
    assert.equal(lost.response.status, 404);
    const cannotSign = await sign('agent', 'ticket', ticket, publicFile.data.attachment.id);
    assert.equal(cannotSign.response.status, 404);
  } finally {
    await db.prepare("INSERT INTO memberships VALUES ('agent','helpdesk')").run();
  }
});

test('handles retry, concurrent uploads, and concurrent inspection without duplicates', async () => {
  const operation = crypto.randomUUID();
  const bytes = new TextEncoder().encode('concurrent same operation');
  const [first, second] = await Promise.all([
    upload('agent', 'ticket', ticket, { filename: 'same.txt', bytes, operation }),
    upload('agent', 'ticket', ticket, { filename: 'same.txt', bytes, operation }),
  ]);
  assert.deepEqual([first.response.status, second.response.status].sort(), [200, 201]);
  assert.equal(first.data.attachment.id, second.data.attachment.id);
  const sameRows = await db.prepare('SELECT count(*) AS count FROM attachments WHERE id = ?')
    .bind(operation).first();
  assert.equal(sameRows.count, 1);
  const sameObject = await r2.head(`approved/ticket/${ticket}/${operation}`);
  assert.ok(sameObject);

  const [third, fourth] = await Promise.all([
    upload('agent', 'ticket', ticket, {
      filename: 'parallel-a.txt', bytes: new TextEncoder().encode('parallel a'),
    }),
    upload('agent', 'ticket', ticket, {
      filename: 'parallel-b.txt', bytes: new TextEncoder().encode('parallel b'),
    }),
  ]);
  assert.equal(third.response.status, 201);
  assert.equal(fourth.response.status, 201);
  assert.notEqual(third.data.attachment.id, fourth.data.attachment.id);

  const pending = await upload('agent', 'ticket', ticket, {
    filename: 'parallel-inspect.txt',
    inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
  });
  assert.equal(pending.data.attachment.status, 'pending');
  const recovered = {
    name: 'parallel-recovered',
    async inspect() { return { outcome: 'clean' }; },
  };
  const [left, right] = await Promise.all([
    inspect('agent', 'ticket', ticket, pending.data.attachment.id, { inspector: recovered }),
    inspect('agent', 'ticket', ticket, pending.data.attachment.id, { inspector: recovered }),
  ]);
  assert.equal(left.response.status, 200);
  assert.equal(right.response.status, 200);
  assert.equal(left.data.attachment.status, 'approved');
  assert.equal(right.data.attachment.status, 'approved');
  const objects = await r2.list({ prefix: `approved/ticket/${ticket}/${pending.data.attachment.id}` });
  assert.equal(objects.objects.length, 1);
});

test('rolls back a failed insert and recovers a failed promotion', async () => {
  const failedOperation = crypto.randomUUID();
  await db.prepare(`CREATE TRIGGER test_attachment_insert_fail
    BEFORE INSERT ON attachments WHEN NEW.filename = 'insert-fail.txt'
    BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
  try {
    const failed = await uploadResult('agent', 'ticket', ticket, {
      filename: 'insert-fail.txt', operation: failedOperation,
    });
    assert.equal(failed.error.status, 500);
  } finally {
    await db.prepare('DROP TRIGGER test_attachment_insert_fail').run();
  }
  assert.equal(await db.prepare('SELECT id FROM attachments WHERE id = ?')
    .bind(failedOperation).first(), null);
  assert.equal(await db.prepare('SELECT event_id FROM operations WHERE operation_id = ?')
    .bind(failedOperation).first(), null);
  assert.equal(await r2.head(`quarantine/ticket/${ticket}/${failedOperation}`), null);

  const retriedUpload = await upload('agent', 'ticket', ticket, {
    filename: 'insert-fail.txt', operation: failedOperation,
  });
  assert.equal(retriedUpload.response.status, 201);
  assert.equal(retriedUpload.data.attachment.id, failedOperation);
  assert.equal(retriedUpload.data.attachment.status, 'approved');

  const promotionOperation = crypto.randomUUID();
  await db.prepare(`CREATE TRIGGER test_attachment_promotion_fail
    BEFORE UPDATE OF status ON attachments
    WHEN NEW.filename = 'promotion-fail.txt' AND NEW.status = 'approved'
    BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
  let promoted;
  try {
    promoted = await uploadResult('agent', 'ticket', ticket, {
      filename: 'promotion-fail.txt', operation: promotionOperation,
    });
    assert.equal(promoted.error.status, 500);
  } finally {
    await db.prepare('DROP TRIGGER test_attachment_promotion_fail').run();
  }
  const pending = await db.prepare('SELECT status, object_key FROM attachments WHERE id = ?')
    .bind(promotionOperation).first();
  assert.equal(pending.status, 'pending');
  assert.equal(pending.object_key, null);

  const retried = await inspect('agent', 'ticket', ticket, promotionOperation, {
    inspector: { name: 'promotion-recovered', async inspect() { return { outcome: 'clean' }; } },
  });
  assert.equal(retried.response.status, 200);
  assert.equal(retried.data.attachment.status, 'approved');
  const signed = await sign('agent', 'ticket', ticket, promotionOperation);
  const fetched = await download('agent', 'ticket', ticket, promotionOperation,
    signed.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.equal(new TextDecoder().decode(fetched.bytes), 'attachment body');
});

test('exposes a small route adapter for the shared router', async () => {
  const ctx = await contextFor('agent', {
    path: `/api/v1/tickets/${ticket}/attachments`,
  });
  const response = await attachments.attachmentRoute(ctx, env, new URL(ctx.request.url));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(Array.isArray(data.attachments));
  assert.equal(data.policy.max_per_target, 20);

  const unknown = await contextFor('agent', { path: '/api/v1/tickets/not-a-uuid/attachments' });
  assert.equal(await attachments.attachmentRoute(unknown, env, new URL(unknown.request.url)), undefined);
});

test('exports a side-effect-free lazy ESM panel', async () => {
  const ui = await import(pathToFileURL(join(root, 'public/attachments-ui.js')).href + '?v=' + Date.now());
  assert.equal(typeof ui.mountAttachments, 'function');
  assert.equal(typeof ui.mountTicketAttachments, 'function');
  assert.equal(typeof ui.mountRequestAttachments, 'function');
  assert.equal(typeof ui.unmountAttachments, 'function');
  assert.equal(typeof ui.attachmentPanelHtml, 'function');
  const html = ui.attachmentPanelHtml({
    targetType: 'ticket', targetId: ticket, can_manage: true,
    attachments: [],
    usage: { count: 0, bytes: 0 },
    policy: {
      max_bytes: maxBytes, max_per_target: 20, max_total_bytes: 40 * 1024 * 1024,
      allowed_types: [{ content_type: 'text/plain', extensions: ['.txt'] }],
    },
  }, { id: 'agent' });
  assert.match(html, /添付ファイル/);
  assert.match(html, /data-attachment-upload/);
  assert.match(html, /type="file"/);
});

test('supports catalog request attachments with the request approval audience', async () => {
  const own = await upload('requester', 'request', request, {
    filename: 'request-public.txt',
  });
  assert.equal(own.response.status, 201);
  assert.equal(own.data.attachment.status, 'approved');

  const denied = await upload('requester', 'request', request, {
    filename: 'request-private.txt', visibility: 'private',
  });
  assert.equal(denied.response.status, 403);

  const managerPrivate = await upload('manager', 'request', request, {
    filename: 'manager-private.txt', visibility: 'private',
  });
  assert.equal(managerPrivate.response.status, 201);
  assert.equal(managerPrivate.data.attachment.status, 'approved');

  const requesterView = await list('requester', 'request', request);
  assert.deepEqual(requesterView.data.attachments.map((item) => item.filename), ['request-public.txt']);
  assert.equal(requesterView.data.can_manage, false);

  const managerView = await list('manager', 'request', request);
  assert.deepEqual(managerView.data.attachments.map((item) => item.filename).sort(),
    ['manager-private.txt', 'request-public.txt']);
  assert.equal(managerView.data.can_manage, true);

  const ownerBeforeOwnerStep = await list('service-owner', 'request', request);
  assert.equal(ownerBeforeOwnerStep.response.status, 404);

  await db.prepare("UPDATE catalog_requests SET state = 'owner' WHERE id = ?")
    .bind(request).run();
  const ownerView = await list('service-owner', 'request', request);
  assert.equal(ownerView.response.status, 200);
  assert.equal(ownerView.data.can_manage, true);
  assert.deepEqual(ownerView.data.attachments.map((item) => item.filename).sort(),
    ['manager-private.txt', 'request-public.txt']);

  const managerDownload = await sign('manager', 'request', request, own.data.attachment.id);
  const fetched = await download('manager', 'request', request, own.data.attachment.id,
    managerDownload.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.equal(new TextDecoder().decode(fetched.bytes), 'attachment body');

  const requesterPrivate = await sign('requester', 'request', request,
    managerPrivate.data.attachment.id);
  assert.equal(requesterPrivate.response.status, 404);
});
