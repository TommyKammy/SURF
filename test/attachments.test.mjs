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
    export { retentionScan } from ${JSON.stringify(join(root, 'src/retention.ts'))};
    export { processQueuedFiles, reserveFile, settleFile } from ${JSON.stringify(join(root, 'src/retention-delete.ts'))};
    export { policies } from ${JSON.stringify(join(root, 'src/policies.ts'))};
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
  const sameObjects = await r2.list({ prefix: `approved/ticket/${ticket}/${operation}/` });
  assert.equal(sameObjects.objects.length, 1);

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

test('concurrent clean inspections keep one promoted file and delete unreferenced zero-row writes', async () => {
  const pending = await upload('agent', 'ticket', ticket, {
    filename: 'barrier-inspect.txt',
    inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
  });
  assert.equal(pending.data.attachment.status, 'pending');
  let waiting = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const barrier = {
    name: 'barrier-clean',
    async inspect() {
      waiting += 1;
      if (waiting === 2) release();
      await gate;
      return { outcome: 'clean' };
    },
  };
  const [first, second] = await Promise.all([
    inspect('agent', 'ticket', ticket, pending.data.attachment.id, { inspector: barrier }),
    inspect('agent', 'ticket', ticket, pending.data.attachment.id, { inspector: barrier }),
  ]);
  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  assert.equal(first.data.attachment.status, 'approved');
  assert.equal(second.data.attachment.status, 'approved');
  const { object_key: keptKey } = await db.prepare('SELECT object_key FROM attachments WHERE id=?')
    .bind(pending.data.attachment.id).first();
  const kept = await r2.list({ prefix: `approved/ticket/${ticket}/${pending.data.attachment.id}/` });
  assert.deepEqual(kept.objects.map((object) => object.key), [keptKey], 'only the recorded file stays');

  const contextWithZeroRowUpdate = async (attachmentId) => {
    const ctx = await contextFor('agent', {
      method: 'POST',
      path: `/api/v1/tickets/${ticket}/attachments/${attachmentId}/inspect`,
      headers: { 'idempotency-key': crypto.randomUUID() },
    });
    const real = ctx.db;
    const wrap = (sql, bound) => ({
      raw: bound,
      bind(...args) { return wrap(sql, bound.bind(...args)); },
      run(...args) {
        if (sql.includes("UPDATE attachments SET status = 'approved'")) {
          return Promise.resolve({ success: true, results: [], meta: { changes: 0 } });
        }
        return bound.run(...args);
      },
      first(...args) { return bound.first(...args); },
      all(...args) { return bound.all(...args); },
    });
    ctx.db = {
      prepare(sql) { return wrap(sql, real.prepare(sql)); },
      batch(statements) {
        return real.batch(statements.map((statement) => statement.raw ?? statement));
      },
    };
    return ctx;
  };
  const callZeroRowInspection = async (attachmentId, onPut = async () => {}) => {
    const bucket = {
      get: (...args) => r2.get(...args), delete: (...args) => r2.delete(...args),
      async put(name, ...args) { await onPut(name); return r2.put(name, ...args); },
    };
    const ctx = await contextWithZeroRowUpdate(attachmentId);
    const response = await attachments.attachmentInspect(
      ctx, { ...env, ATTACHMENTS: bucket }, 'ticket', ticket, attachmentId,
      { inspector: { name: 'zero-row-clean', async inspect() { return { outcome: 'clean' }; } } },
    );
    return { response, data: await response.json() };
  };

  const orphan = await upload('agent', 'ticket', ticket, {
    filename: 'zero-row-orphan.txt',
    inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
  });
  assert.equal(orphan.data.attachment.status, 'pending');
  let orphanKey;
  const orphanResult = await callZeroRowInspection(orphan.data.attachment.id, async (name) => { orphanKey = name; });
  assert.ok(orphanKey);
  assert.equal(orphanResult.response.status, 200);
  assert.equal(orphanResult.data.attachment.status, 'pending');
  assert.equal(await r2.head(orphanKey), null);

  const referenced = await upload('agent', 'ticket', ticket, {
    filename: 'zero-row-referenced.txt',
    inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
  });
  assert.equal(referenced.data.attachment.status, 'pending');
  let referencedKey;
  const referenceId = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    const referencedResult = await callZeroRowInspection(referenced.data.attachment.id, async (name) => {
      referencedKey = name;
      await db.prepare(`INSERT INTO attachments
        (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
         staging_key,created_at)
        VALUES (?,'ticket',?,'agent','reference.txt','text/plain',1,?,'public','pending',?,?)`)
        .bind(referenceId, ticket, 'f'.repeat(64), name, now).run();
    });
    assert.equal(referencedResult.response.status, 200);
    assert.equal(referencedResult.data.attachment.status, 'pending');
    assert.ok(await r2.head(referencedKey), 'a referenced key must not be deleted');
  } finally {
    const row = await db.prepare('SELECT rowid AS rowid FROM attachments WHERE id = ?')
      .bind(referenceId).first();
    await db.batch([
      db.prepare("INSERT INTO retention_expired(table_name,row_key) VALUES ('attachments',?)")
        .bind(String(row.rowid)),
      db.prepare('DELETE FROM attachments WHERE id = ?').bind(referenceId),
      db.prepare("DELETE FROM retention_expired WHERE table_name='attachments' AND row_key=?")
        .bind(String(row.rowid)),
    ]);
    await r2.delete(referencedKey);
  }
});

test('a failed zero-row promotion cleanup stays queued for the next retention scan', async () => {
  const pending = await upload('agent', 'ticket', ticket, {
    filename: 'queued-cleanup.txt',
    inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
  });
  assert.equal(pending.data.attachment.status, 'pending');
  const id = pending.data.attachment.id;
  let key;
  const ctx = await contextFor('agent', {
    method: 'POST',
    path: `/api/v1/tickets/${ticket}/attachments/${id}/inspect`,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  const real = ctx.db;
  const wrap = (sql, bound) => ({
    raw: bound,
    bind(...args) { return wrap(sql, bound.bind(...args)); },
    run(...args) {
      if (sql.includes("UPDATE attachments SET status = 'approved'")) {
        return Promise.resolve({ success: true, results: [], meta: { changes: 0 } });
      }
      return bound.run(...args);
    },
    first(...args) { return bound.first(...args); },
    all(...args) { return bound.all(...args); },
  });
  ctx.db = {
    prepare(sql) { return wrap(sql, real.prepare(sql)); },
    batch(statements) {
      return real.batch(statements.map((statement) => statement.raw ?? statement));
    },
  };
  let deleteAttempts = 0;
  const flaky = {
    get(...args) { return r2.get(...args); },
    put(name, ...args) { key = name; return r2.put(name, ...args); },
    async delete(value) {
      deleteAttempts += 1;
      if (deleteAttempts === 1) throw new Error('simulated cleanup failure');
      return r2.delete(value);
    },
  };
  const flakyEnv = { ...env, ATTACHMENTS: flaky };
  const response = await attachments.attachmentInspect(
    ctx, flakyEnv, 'ticket', ticket, id,
    { inspector: { name: 'queued-clean', async inspect() { return { outcome: 'clean' }; } } },
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).attachment.status, 'pending');
  assert.ok(await db.prepare('SELECT 1 FROM retention_files WHERE object_key=?').bind(key).first());
  assert.ok(await r2.head(key));

  const yesterday = new Date(Date.now() - 2 * 86400000).toISOString();
  await db.prepare('UPDATE retention_files SET queued_at=? WHERE object_key=?').bind(yesterday, key).run();
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
    .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), yesterday).run();
  const scanCtx = await contextFor('admin', {
    method: 'POST',
    path: '/api/v1/retention/scan',
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  scanCtx.company = {
    id: 'attachments-local', mode: 'demo', retention: { delete: true },
  };
  const scanResponse = await attachments.retentionScan(scanCtx, {
    now: Date.now(), bucket: env.ATTACHMENTS,
  });
  const scanBody = await scanResponse.json();
  assert.equal(scanResponse.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.state, 'ran');
  assert.equal(await db.prepare('SELECT 1 FROM retention_files WHERE object_key=?').bind(key).first(), null);
  assert.equal(await r2.head(key), null);
});

test('a failed policy original cleanup survives in the retention queue until the next scan', async () => {
  const ctx = await contextFor('admin', {
    method: 'POST',
    path: '/api/v1/policies',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      code: 'RT-QUEUE-01', previousId: crypto.randomUUID(), edition: '1',
      title: 'Queue policy', owner: 'IT', effective: '2026-01-01', expires: null,
      classification: 'internal', audience: 'company', reviewer: 'agent',
      ai: false, external: false, reply: false, filename: 'q.txt',
      bytes: Buffer.from('queue policy').toString('base64'),
    }),
  });
  let deleteAttempts = 0;
  const flaky = {
    get(...args) { return r2.get(...args); },
    put(...args) { return r2.put(...args); },
    async delete(key) {
      deleteAttempts += 1;
      if (deleteAttempts === 1) throw new Error('simulated policy cleanup failure');
      return r2.delete(key);
    },
  };
  let failure;
  try {
    await attachments.policies(
      ctx, flaky, ['policies'], new URL(ctx.request.url),
    );
  } catch (error) {
    failure = error;
  }
  assert.equal(failure?.status, 409);
  assert.equal(deleteAttempts, 1);
  const queued = (await db.prepare(
    "SELECT object_key FROM retention_files WHERE object_key LIKE 'policies/%'").all()).results;
  assert.equal(queued.length, 1);
  const key = queued[0].object_key;
  assert.ok(await r2.head(key));

  const yesterday = new Date(Date.now() - 2 * 86400000).toISOString();
  await db.prepare('UPDATE retention_files SET queued_at=? WHERE object_key=?').bind(yesterday, key).run();
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
    .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), yesterday).run();
  const scanCtx = await contextFor('admin', {
    method: 'POST',
    path: '/api/v1/retention/scan',
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  scanCtx.company = {
    id: 'attachments-local', mode: 'demo', retention: { delete: true },
  };
  const scanResponse = await attachments.retentionScan(scanCtx, {
    now: Date.now() + 86400000, bucket: env.ATTACHMENTS,
  });
  const scanBody = await scanResponse.json();
  assert.equal(scanResponse.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.state, 'ran');
  assert.equal(await db.prepare('SELECT 1 FROM retention_files WHERE object_key=?').bind(key).first(), null);
  assert.equal(await r2.head(key), null);
  // The scan ran on the next day so it would execute past the earlier
  // same-day retention.run. Temporary sessions expired at that time, so let
  // later tests in this file create fresh sessions.
  sessions.clear();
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
  assert.deepEqual((await r2.list({ prefix: `quarantine/ticket/${ticket}/${failedOperation}` })).objects, []);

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

// A ticket of their own, so the tests below do not reach the file limit above.
const cleanupTicket = 'c0000000-0000-4000-8000-000000000009';
test('cleanup tests start with their own ticket', async () => {
  const columns = (await db.prepare("SELECT name FROM pragma_table_info('tickets')").all()).results
    .map((row) => row.name).filter((name) => name !== 'number');
  const values = columns.map((name) => (name === 'id' ? '?' : name));
  await db.prepare(`INSERT INTO tickets(${columns.join(',')}) SELECT ${values.join(',')} FROM tickets WHERE id=?`)
    .bind(cleanupTicket, ticket).run();
});

test('a quarantine file whose record and cleanup both fail stays queued', async () => {
  const operation = crypto.randomUUID();
  const remove = env.ATTACHMENTS;
  let key;
  await db.prepare(`CREATE TRIGGER test_attachment_queue_fail
    BEFORE INSERT ON attachments WHEN NEW.filename = 'queue-fail.txt'
    BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
  env.ATTACHMENTS = {
    get: (...args) => remove.get(...args),
    put(name, ...args) { key = name; return remove.put(name, ...args); },
    async delete() { throw new Error('simulated cleanup failure'); },
  };
  try {
    const failed = await uploadResult('agent', 'ticket', cleanupTicket, { filename: 'queue-fail.txt', operation });
    assert.equal(failed.error.status, 500);
  } finally {
    env.ATTACHMENTS = remove;
    await db.prepare('DROP TRIGGER test_attachment_queue_fail').run();
  }
  assert.ok(await r2.head(key));
  assert.ok(key.startsWith(`quarantine/ticket/${cleanupTicket}/${operation}/`));
  assert.ok(await db.prepare('SELECT 1 FROM retention_files WHERE object_key=?').bind(key).first());

  // Sending the same operation again never reuses the queued object, so the
  // cleanup of the first attempt cannot take the bytes of the second.
  const retried = await upload('agent', 'ticket', cleanupTicket, {
    filename: 'queue-fail.txt', operation,
    inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
  });
  assert.equal(retried.data.attachment.status, 'pending');
  const { staging_key: staged } = await db.prepare('SELECT staging_key FROM attachments WHERE id=?')
    .bind(operation).first();
  assert.notEqual(staged, key);
  assert.ok(await r2.head(staged));
  await db.prepare('DELETE FROM retention_files WHERE object_key=?').bind(key).run();
  await r2.delete(key);
});

test('a promotion that fails keeps its file only when it was recorded', async () => {
  for (const mode of ['failed', 'unreadable', 'answer lost']) {
    const pending = await upload('agent', 'ticket', cleanupTicket, {
      filename: 'promotion.txt',
      inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
    });
    const id = pending.data.attachment.id;
    const ctx = await contextFor('agent', {
      method: 'POST', path: `/api/v1/tickets/${cleanupTicket}/attachments/${id}/inspect`,
      headers: { 'idempotency-key': crypto.randomUUID() },
    });
    const real = ctx.db;
    let failing = false;
    const wrap = (sql, bound) => ({
      raw: bound,
      bind(...args) { return wrap(sql, bound.bind(...args)); },
      async run(...args) {
        if (failing && mode === 'unreadable') throw new Error('simulated read failure');
        if (sql.includes("UPDATE attachments SET status = 'approved'")) {
          failing = true;
          if (mode === 'answer lost') await bound.run(...args);
          throw new Error('simulated update failure');
        }
        return bound.run(...args);
      },
      first: (...args) => bound.first(...args),
      all: (...args) => bound.all(...args),
    });
    ctx.db = {
      prepare(sql) { return wrap(sql, real.prepare(sql)); },
      batch(statements) { return real.batch(statements.map((statement) => statement.raw ?? statement)); },
    };
    await assert.rejects(attachments.attachmentInspect(ctx, env, 'ticket', cleanupTicket, id,
      { inspector: { name: 'clean', async inspect() { return { outcome: 'clean' }; } } }), /simulated update/);
    const files = (await r2.list({ prefix: `approved/ticket/${cleanupTicket}/${id}/` })).objects.map((object) => object.key);
    const queued = (await db.prepare('SELECT object_key FROM retention_files WHERE instr(object_key,?)=1')
      .bind(`approved/ticket/${cleanupTicket}/${id}/`).all()).results.map((row) => row.object_key);
    assert.equal(files.length, mode === 'failed' ? 0 : 1, mode);
    assert.deepEqual(queued, mode === 'unreadable' ? files : [], mode);
    const row = await db.prepare('SELECT status,object_key FROM attachments WHERE id=?').bind(id).first();
    assert.deepEqual(row, mode === 'answer lost'
      ? { status: 'approved', object_key: files[0] } : { status: 'pending', object_key: null }, mode);
  }
});

test('nothing is stored when the key cannot be registered first', async () => {
  const puts = [];
  const original = env.ATTACHMENTS;
  await db.prepare(`CREATE TRIGGER test_reserve_fail BEFORE INSERT ON retention_files
    BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
  env.ATTACHMENTS = { put: async (name) => { puts.push(name); }, get: async () => null, delete: async () => {} };
  try {
    const failed = await uploadResult('agent', 'ticket', cleanupTicket, { filename: 'unreserved.txt' });
    assert.equal(failed.error.status, 500);
  } finally {
    env.ATTACHMENTS = original;
    await db.prepare('DROP TRIGGER test_reserve_fail').run();
  }
  assert.deepEqual(puts, []);
});

test('a repeated request whose answer cannot be read back does not leave its own file', async () => {
  const operation = crypto.randomUUID();
  const first = await upload('agent', 'ticket', cleanupTicket, { filename: 'twice.txt', operation });
  assert.equal(first.response.status, 201);
  const kept = (await db.prepare('SELECT staging_key FROM attachments WHERE id=?').bind(operation).first()).staging_key;
  // The early replay check misses, as it does when both requests run at once.
  const ctx = await contextFor('agent', {
    method: 'POST', path: `/api/v1/tickets/${cleanupTicket}/attachments?filename=twice.txt&visibility=public`,
    headers: { 'content-type': 'text/plain', 'idempotency-key': operation }, body: new TextEncoder().encode('attachment body'),
  });
  const real = ctx.db;
  let missed = false;
  let written;
  const wrap = (sql, bound) => ({
    raw: bound,
    bind(...args) { return wrap(sql, bound.bind(...args)); },
    run: (...args) => bound.run(...args),
    async first(...args) {
      if (!missed && /SELECT request_hash FROM operations/.test(sql)) { missed = true; return null; }
      if (written && /a\.staging_key/.test(sql)) throw new Error('simulated read failure');
      return bound.first(...args);
    },
    all: (...args) => bound.all(...args),
  });
  ctx.db = {
    prepare(sql) { return wrap(sql, real.prepare(sql)); },
    batch(statements) { return real.batch(statements.map((statement) => statement.raw ?? statement)); },
  };
  const bucket = {
    get: (...args) => r2.get(...args), delete: (...args) => r2.delete(...args),
    put(name, ...args) { written = name; return r2.put(name, ...args); },
  };
  await assert.rejects(attachments.attachmentUpload(ctx, { ...env, ATTACHMENTS: bucket }, 'ticket', cleanupTicket),
    /simulated read failure/);
  assert.ok(written && written !== kept);
  assert.equal(await r2.head(written), null);
  assert.ok(await r2.head(kept));
});

test('a key that the cleanup already took can no longer be recorded', async () => {
  const real = env.ATTACHMENTS;
  const written = [];
  // As when the clock jumps while the object is being written.
  env.ATTACHMENTS = {
    get: (...args) => real.get(...args), delete: (...args) => real.delete(...args),
    async put(name, ...args) {
      const object = await real.put(name, ...args);
      written.push(name);
      if (taken === 'claimed') {
        await db.prepare('UPDATE retention_files SET claim=? WHERE object_key=?').bind('scan', name).run();
      } else await db.prepare('DELETE FROM retention_files WHERE object_key=?').bind(name).run();
      return object;
    },
  };
  let taken;
  try {
    for (taken of ['claimed', 'removed']) {
      const operation = crypto.randomUUID();
      const failed = await uploadResult('agent', 'ticket', cleanupTicket, { filename: 'late.txt', operation });
      assert.equal(failed.error?.status ?? failed.response?.status, 409, taken);
      assert.equal(await db.prepare('SELECT 1 FROM attachments WHERE id=?').bind(operation).first(), null);
    }
    env.ATTACHMENTS = real;
    const pending = await upload('agent', 'ticket', cleanupTicket, {
      filename: 'late.txt', inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
    });
    const id = pending.data.attachment.id;
    env.ATTACHMENTS = { get: (...args) => real.get(...args), delete: (...args) => real.delete(...args),
      async put(name, ...args) {
        written.push(name);
        await db.prepare('DELETE FROM retention_files WHERE object_key=?').bind(name).run();
        return real.put(name, ...args);
      } };
    const late = await inspect('agent', 'ticket', cleanupTicket, id,
      { inspector: { name: 'clean', async inspect() { return { outcome: 'clean' }; } } });
    assert.equal(late.data.attachment.status, 'pending');
  } finally {
    env.ATTACHMENTS = real;
  }
  assert.equal(written.length, 3);
  for (const name of written) {
    assert.equal(await r2.head(name), null, name);
    assert.equal(await db.prepare('SELECT 1 FROM retention_files WHERE object_key=?').bind(name).first(), null);
  }
});

test('a cleanup that ends late does not drop the key of an object written again', async () => {
  const { reserveFile, settleFile, processQueuedFiles } = attachments;
  const due = new Date(Date.now() + 2 * 86400000).toISOString();
  const tables = new Set(['attachments', 'policy_versions']);
  const queued = (key) => db.prepare('SELECT 1 FROM retention_files WHERE object_key=?').bind(key).first();
  // The scan ends before any statement of the upload's own cleanup, or after all of them.
  for (let step = 0; step < 4; step += 1) {
    const key = `quarantine/ticket/${cleanupTicket}/late-cleanup-${step}`;
    await reserveFile({ db }, key);
    let inR2;
    const deletedByScan = new Promise((resolve) => { inR2 = resolve; });
    let finish;
    const gate = new Promise((resolve) => { finish = resolve; });
    const scan = processQueuedFiles({ db }, { async delete(name) {
      await r2.delete(name);
      if (name === key) { inR2(); await gate; }
    } }, tables, due);
    await deletedByScan;
    // The upload ends now: its object arrives and its own deletion fails.
    await r2.put(key, 'late');
    let statements = 0;
    const hold = async () => {
      if (statements === step) { finish(); await scan; }
      statements += 1;
    };
    const wrap = (bound) => ({
      bind: (...args) => wrap(bound.bind(...args)),
      async first(...args) { await hold(); return bound.first(...args); },
      async run(...args) { await hold(); return bound.run(...args); },
    });
    await settleFile({ db: { prepare: (sql) => wrap(db.prepare(sql)) } },
      { async delete() { throw new Error('simulated cleanup failure'); } }, key);
    finish();
    await scan;
    assert.ok(await r2.head(key), String(step));
    assert.ok(await queued(key), String(step));
    await processQueuedFiles({ db }, r2, tables, due);
    assert.equal(await r2.head(key), null);
    assert.equal(await queued(key), null);
  }
});

test('an attachment deleted during its inspection answers as not found', async () => {
  for (const outcome of ['clean', 'rejected', 'unavailable']) {
    const pending = await upload('agent', 'ticket', cleanupTicket, {
      filename: 'gone.txt', inspector: { name: 'offline', async inspect() { return { outcome: 'unavailable' }; } },
    });
    const id = pending.data.attachment.id;
    const ctx = await contextFor('agent', {
      method: 'POST', path: `/api/v1/tickets/${cleanupTicket}/attachments/${id}/inspect`,
      headers: { 'idempotency-key': crypto.randomUUID() },
    });
    await assert.rejects(attachments.attachmentInspect(ctx, env, 'ticket', cleanupTicket, id, {
      inspector: { name: 'slow', async inspect() {
        await db.batch([
          db.prepare(`INSERT INTO retention_expired(table_name,row_key)
            SELECT 'attachments',CAST(rowid AS TEXT) FROM attachments WHERE id=?`).bind(id),
          db.prepare('DELETE FROM attachments WHERE id=?').bind(id),
          db.prepare("DELETE FROM retention_expired WHERE table_name='attachments'"),
        ]);
        return { outcome };
      } },
    }), (error) => error.status === 404, outcome);
    assert.equal((await r2.list({ prefix: `approved/ticket/${cleanupTicket}/${id}/` })).objects.length, 0);
  }
});

test('an attachment deleted right after it was recorded answers as not found', async () => {
  const operation = crypto.randomUUID();
  const ctx = await contextFor('agent', {
    method: 'POST',
    path: `/api/v1/tickets/${cleanupTicket}/attachments?filename=short.txt&visibility=public`,
    headers: { 'content-type': 'text/plain', 'idempotency-key': operation },
    body: new TextEncoder().encode('attachment body'),
  });
  const session = ctx.db;
  let recorded = 0;
  ctx.db = {
    prepare: (sql) => session.prepare(sql),
    async batch(statements) {
      const results = await session.batch(statements);
      if (await db.prepare('SELECT 1 FROM attachments WHERE id=?').bind(operation).first()) {
        recorded += 1;
        await db.batch([
          db.prepare(`INSERT INTO retention_expired(table_name,row_key)
            SELECT 'attachments',CAST(rowid AS TEXT) FROM attachments WHERE id=?`).bind(operation),
          db.prepare('DELETE FROM attachments WHERE id=?').bind(operation),
          db.prepare("DELETE FROM retention_expired WHERE table_name='attachments'"),
        ]);
      }
      return results;
    },
  };
  await assert.rejects(attachments.attachmentUpload(ctx, env, 'ticket', cleanupTicket, {}),
    (error) => error.status === 404);
  assert.equal(recorded, 1);
});

test('an upload repeated after its attachment expired answers as not found', async () => {
  const operation = crypto.randomUUID();
  const first = await upload('agent', 'ticket', cleanupTicket, { filename: 'expired.txt', operation });
  assert.equal(first.response.status, 201);
  await db.batch([
    db.prepare(`INSERT INTO retention_expired(table_name,row_key)
      SELECT 'attachments',CAST(rowid AS TEXT) FROM attachments WHERE id=?`).bind(operation),
    db.prepare('DELETE FROM attachments WHERE id=?').bind(operation),
    db.prepare("DELETE FROM retention_expired WHERE table_name='attachments'"),
  ]);
  const again = await uploadResult('agent', 'ticket', cleanupTicket, { filename: 'expired.txt', operation });
  assert.equal(again.error?.status, 404);
});
