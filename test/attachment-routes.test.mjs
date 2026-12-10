// Stage 3 attachment integration tests.
//
// These tests use the real local/runtime.mjs entrypoint (dist/index.js), real
// D1 and the real Miniflare R2 bucket. Requests go through the normal Worker
// URL so loopback, session, same-origin, RBAC and hardening are exercised.
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const ticket = 'c0000000-0000-4000-8000-000000000001';

let main;
let mainDir;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function collection(type) {
  return type === 'request' ? 'requests' : 'tickets';
}

async function launch(options = {}) {
  const app = await start(options);
  return { ...app, origin: app.url.origin };
}

async function call(app, path, { method = 'GET', cookie, headers = {}, body, origin } = {}) {
  const next = { ...headers };
  if (cookie) next.cookie = cookie;
  if (method !== 'GET' && origin !== null) next.origin = origin ?? app.origin;
  return fetch(`${app.origin}/api/v1/${path}`, { method, headers: next, body });
}

async function login(app, persona) {
  const response = await call(app, 'local/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  if (response.status !== 200) {
    assert.fail(`login ${persona} failed: ${response.status} ${await response.text()}`);
  }
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie, `set-cookie for ${persona}`);
  return cookie.split(';')[0];
}

async function launchWithLogins(options = {}) {
  const app = await launch(options);
  const cookies = {};
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin']) {
    cookies[persona] = await login(app, persona);
  }
  return { app, cookies };
}

async function upload(app, cookie, type, targetId, {
  filename = 'note.txt',
  bytes = Buffer.from('attachment body'),
  contentType = 'text/plain',
  visibility = 'public',
  operation = crypto.randomUUID(),
} = {}) {
  const query = new URLSearchParams({ filename, visibility });
  const response = await call(app, `${collection(type)}/${targetId}/attachments?${query}`, {
    method: 'POST',
    cookie,
    headers: { 'content-type': contentType, 'idempotency-key': operation },
    body: bytes,
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  return { response, data, operation };
}

async function list(app, cookie, type, targetId) {
  const response = await call(app, `${collection(type)}/${targetId}/attachments`, { cookie });
  return { response, data: await response.json() };
}

async function sign(app, cookie, type, targetId, attachmentId) {
  const response = await call(app,
    `${collection(type)}/${targetId}/attachments/${attachmentId}/download`,
    { method: 'POST', cookie });
  return { response, data: await response.json() };
}

async function download(app, cookie, path) {
  const response = await fetch(new URL(path, app.origin), {
    headers: cookie ? { cookie } : {},
  });
  if (response.ok) {
    return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
  }
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  return { response, data };
}

// Re-sign the same payload with a past expiry using the local runtime key. This
// tests the real verification path without sleeping for the 60 second TTL.
async function expiredUrl(app, path) {
  const url = new URL(path, app.origin);
  const token = url.searchParams.get('token');
  assert.ok(token, 'download token');
  const [body] = token.split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  payload.e = Math.floor(Date.now() / 1000) - 1;
  const nextBody = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const bindings = await app.mf.getBindings();
  const secret = bindings.ATTACHMENT_SIGNING_KEY;
  assert.ok(typeof secret === 'string' && secret.length >= 16, 'runtime signing key');
  const key = createHash('sha256').update(`surf-attachments-v1:${secret}`).digest();
  const signature = createHmac('sha256', key).update(nextBody).digest('base64url');
  url.searchParams.set('token', `${nextBody}.${signature}`);
  return url.href;
}

before(async () => {
  mainDir = await mkdtemp(join(tmpdir(), 'surf-attachment-routes-'));
  main = await launchWithLogins({ persist: mainDir });
});

after(async () => {
  await main?.app.mf.dispose().catch(() => {});
  if (mainDir) await rm(mainDir, { recursive: true, force: true });
});

test('serves binary uploads and signed GETs through the normal worker URL', async () => {
  const { app, cookies } = main;
  const bytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x53, 0x55, 0x52, 0x46, 0x2d, 0x50, 0x4e, 0x47,
  ]);
  const operation = crypto.randomUUID();
  const first = await upload(app, cookies.agent, 'ticket', ticket, {
    filename: 'diagram.png',
    bytes,
    contentType: 'image/png',
    operation,
  });
  assert.equal(first.response.status, 201, JSON.stringify(first.data));
  assert.equal(first.data.operationId, operation);
  assert.equal(first.data.targetId, first.data.attachment.id);
  assert.equal(first.data.attachment.status, 'approved');
  assert.equal(first.data.attachment.visibility, 'public');
  assert.equal(first.data.attachment.filename, 'diagram.png');
  assert.equal(first.data.attachment.content_type, 'image/png');
  assert.equal(first.data.attachment.byte_size, bytes.length);
  assert.equal(first.data.attachment.sha256, sha256(bytes));

  const replay = await upload(app, cookies.agent, 'ticket', ticket, {
    filename: 'diagram.png',
    bytes,
    contentType: 'image/png',
    operation,
  });
  assert.equal(replay.response.status, 200, JSON.stringify(replay.data));
  assert.equal(replay.data.replay, true);
  assert.equal(replay.data.attachment.id, first.data.attachment.id);

  const changed = await upload(app, cookies.agent, 'ticket', ticket, {
    filename: 'diagram.png',
    bytes: Buffer.from('different bytes for the same operation'),
    contentType: 'image/png',
    operation,
  });
  assert.equal(changed.response.status, 409);
  assert.equal(changed.data.code, 'CONFLICT');

  const listed = await list(app, cookies.requester, 'ticket', ticket);
  assert.equal(listed.response.status, 200);
  assert.ok(listed.data.attachments.some((item) => item.id === first.data.attachment.id));
  assert.ok(listed.data.policy.max_bytes >= bytes.length);

  const signed = await sign(app, cookies.agent, 'ticket', ticket, first.data.attachment.id);
  assert.equal(signed.response.status, 200, JSON.stringify(signed.data));
  assert.match(signed.data.download.url,
    new RegExp(`^/api/v1/tickets/${ticket}/attachments/${first.data.attachment.id}/download\\?token=`));
  assert.equal(signed.data.download.expires_in, 60);

  const fetched = await download(app, cookies.agent, signed.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.deepEqual(Buffer.from(fetched.bytes), bytes);
  assert.equal(fetched.response.headers.get('content-type'), 'image/png');
  assert.match(fetched.response.headers.get('content-disposition'), /^attachment;/);
  assert.match(fetched.response.headers.get('cache-control'), /private, no-store/);
  assert.equal(fetched.response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(fetched.response.headers.get('x-attachment-sha256'), sha256(bytes));
  assert.match(fetched.response.headers.get('content-security-policy'), /^sandbox/);
  assert.equal(fetched.response.headers.get('referrer-policy'), 'no-referrer');

  const unauthenticated = await download(app, null, signed.data.download.url);
  assert.equal(unauthenticated.response.status, 401);
  assert.equal(unauthenticated.data.code, 'AUTH_REQUIRED');
});

test('keeps private notes out of requester scope and enforces actor/expiry binding', async () => {
  const { app, cookies } = main;
  const bytes = Buffer.from('private staff note');
  const uploaded = await upload(app, cookies.agent, 'ticket', ticket, {
    filename: 'staff-private.txt',
    bytes,
    visibility: 'private',
  });
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  const id = uploaded.data.attachment.id;
  assert.equal(uploaded.data.attachment.visibility, 'private');

  const requesterList = await list(app, cookies.requester, 'ticket', ticket);
  assert.equal(requesterList.response.status, 200);
  assert.equal(requesterList.data.attachments.some((item) => item.id === id), false);

  const requesterSign = await sign(app, cookies.requester, 'ticket', ticket, id);
  assert.equal(requesterSign.response.status, 404);
  assert.equal(requesterSign.data.code, 'NOT_FOUND');

  const otherGroup = await list(app, cookies['platform-agent'], 'ticket', ticket);
  assert.equal(otherGroup.response.status, 404);

  const agentSign = await sign(app, cookies.agent, 'ticket', ticket, id);
  assert.equal(agentSign.response.status, 200, JSON.stringify(agentSign.data));
  const requesterToken = await download(app, cookies.requester, agentSign.data.download.url);
  assert.equal(requesterToken.response.status, 403);
  assert.equal(requesterToken.data.code, 'DOWNLOAD_TOKEN_INVALID');

  const agentDownload = await download(app, cookies.agent, agentSign.data.download.url);
  assert.equal(agentDownload.response.status, 200);
  assert.deepEqual(Buffer.from(agentDownload.bytes), bytes);

  const expired = await expiredUrl(app, agentSign.data.download.url);
  const expiredDownload = await download(app, cookies.agent, expired);
  assert.equal(expiredDownload.response.status, 403);
  assert.equal(expiredDownload.data.code, 'DOWNLOAD_TOKEN_EXPIRED');
});

test('holds pending inspection, keeps replies usable, then promotes on re-inspection', async () => {
  const { app, cookies } = main;
  const id = crypto.randomUUID();
  const bytes = Buffer.from('pending inspection body');
  const hash = sha256(bytes);
  const stagingKey = `quarantine/ticket/${ticket}/${id}`;
  const db = await app.mf.getD1Database('DB');
  const r2 = await app.mf.getR2Bucket('ATTACHMENTS');
  await r2.put(stagingKey, bytes, {
    sha256: hash,
    httpMetadata: { contentType: 'text/plain' },
  });
  await db.prepare(`INSERT INTO attachments
    (id, target_type, target_id, uploader_id, filename, content_type, byte_size,
     sha256, visibility, status, staging_key, created_at)
    VALUES (?, 'ticket', ?, 'agent', 'held.txt', 'text/plain', ?, ?, 'public',
      'pending', ?, ?)`)
    .bind(id, ticket, bytes.length, hash, stagingKey, new Date().toISOString()).run();

  const listed = await list(app, cookies.requester, 'ticket', ticket);
  assert.equal(listed.response.status, 200);
  const held = listed.data.attachments.find((item) => item.id === id);
  assert.ok(held);
  assert.equal(held.status, 'pending');
  assert.equal(held.can_download, false);

  const notReady = await sign(app, cookies.agent, 'ticket', ticket, id);
  assert.equal(notReady.response.status, 409);
  assert.equal(notReady.data.code, 'ATTACHMENT_NOT_READY');

  const reply = await call(app, `tickets/${ticket}/replies`, {
    method: 'POST',
    cookie: cookies.requester,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({
      body: '検査待ちの添付があっても通常の返信を投稿できます。',
      visibility: 'public',
    }),
  });
  assert.equal(reply.status, 201, await reply.text());

  const inspected = await call(app, `tickets/${ticket}/attachments/${id}/inspect`, {
    method: 'POST',
    cookie: cookies.agent,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  const inspectedData = await inspected.json();
  assert.equal(inspected.status, 200, JSON.stringify(inspectedData));
  assert.equal(inspectedData.attachment.status, 'approved');
  assert.equal(inspectedData.attachment.can_download, true);

  const signed = await sign(app, cookies.agent, 'ticket', ticket, id);
  assert.equal(signed.response.status, 200, JSON.stringify(signed.data));
  const fetched = await download(app, cookies.agent, signed.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.deepEqual(Buffer.from(fetched.bytes), bytes);
  assert.ok(await r2.head(stagingKey), 'quarantine copy remains after promotion');
});

test('runs with a temporary Miniflare R2 bucket when persistence is disabled', async () => {
  const app = await launch();
  try {
    const cookie = await login(app, 'agent');
    const bytes = Buffer.from('temporary bucket body');
    const uploaded = await upload(app, cookie, 'ticket', ticket, {
      filename: 'temporary.txt',
      bytes,
    });
    assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
    const signed = await sign(app, cookie, 'ticket', ticket, uploaded.data.attachment.id);
    assert.equal(signed.response.status, 200, JSON.stringify(signed.data));
    const fetched = await download(app, cookie, signed.data.download.url);
    assert.equal(fetched.response.status, 200);
    assert.deepEqual(Buffer.from(fetched.bytes), bytes);
  } finally {
    await app.mf.dispose();
  }
});

test('persists D1 and R2 in one directory while keeping the signing key process-local', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-attachment-routes-persist-'));
  let first;
  let second;
  try {
    first = await launch({ persist: dir });
    const firstCookie = await login(first, 'agent');
    const bytes = Buffer.from('persistent attachment body');
    const uploaded = await upload(first, firstCookie, 'ticket', ticket, {
      filename: 'persisted.txt',
      bytes,
    });
    assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
    const id = uploaded.data.attachment.id;
    const signed = await sign(first, firstCookie, 'ticket', ticket, id);
    assert.equal(signed.response.status, 200, JSON.stringify(signed.data));
    await first.mf.dispose();
    first = null;

    second = await launch({ persist: dir });
    const oldLink = await download(second, firstCookie, signed.data.download.url);
    assert.equal(oldLink.response.status, 403);
    assert.equal(oldLink.data.code, 'DOWNLOAD_TOKEN_INVALID');

    const secondCookie = await login(second, 'agent');
    const listed = await list(second, secondCookie, 'ticket', ticket);
    assert.equal(listed.response.status, 200);
    assert.ok(listed.data.attachments.some((item) => item.id === id));

    const resigned = await sign(second, secondCookie, 'ticket', ticket, id);
    assert.equal(resigned.response.status, 200, JSON.stringify(resigned.data));
    const fetched = await download(second, secondCookie, resigned.data.download.url);
    assert.equal(fetched.response.status, 200);
    assert.deepEqual(Buffer.from(fetched.bytes), bytes);
  } finally {
    if (first) await first.mf.dispose().catch(() => {});
    if (second) await second.mf.dispose().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test('accepts catalog request attachments through the normal request URL', async () => {
  const { app, cookies } = main;
  const request = 'e0000000-0000-4000-8000-000000000001';
  const db = await app.mf.getD1Database('DB');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
    VALUES (?, 'pc-loan', 1, 'requester', 'manager', 'service-owner', 'manager', ?, ?)`)
    .bind(request, now, now).run();

  const bytes = Buffer.from('request attachment body');
  const uploaded = await upload(app, cookies.requester, 'request', request, {
    filename: 'request-note.txt',
    bytes,
  });
  assert.equal(uploaded.response.status, 201, JSON.stringify(uploaded.data));
  assert.equal(uploaded.data.attachment.target_type, 'request');
  assert.equal(uploaded.data.attachment.target_id, request);

  const listed = await list(app, cookies.requester, 'request', request);
  assert.equal(listed.response.status, 200);
  assert.ok(listed.data.attachments.some((item) => item.id === uploaded.data.attachment.id));

  const signed = await sign(app, cookies.requester, 'request', request,
    uploaded.data.attachment.id);
  assert.equal(signed.response.status, 200, JSON.stringify(signed.data));
  assert.match(signed.data.download.url,
    new RegExp(`^/api/v1/requests/${request}/attachments/`));
  const fetched = await download(app, cookies.requester, signed.data.download.url);
  assert.equal(fetched.response.status, 200);
  assert.deepEqual(Buffer.from(fetched.bytes), bytes);
});

test('keeps loopback, same-origin, authentication and path validation', async () => {
  const { app, cookies } = main;
  const external = await app.mf.dispatchFetch(
    `http://external.test/api/v1/tickets/${ticket}/attachments`,
  );
  assert.equal(external.status, 421);

  const unauthenticated = await call(app, `tickets/${ticket}/attachments`);
  assert.equal(unauthenticated.status, 401);
  assert.equal((await unauthenticated.json()).code, 'AUTH_REQUIRED');

  const csrf = await call(app, `tickets/${ticket}/attachments`, {
    method: 'POST',
    cookie: cookies.agent,
    headers: {
      'content-type': 'text/plain',
      'idempotency-key': crypto.randomUUID(),
    },
    body: Buffer.from('same-origin check'),
    origin: 'http://evil.test',
  });
  assert.equal(csrf.status, 403);
  assert.equal((await csrf.json()).code, 'ORIGIN_DENIED');

  const badTarget = await call(app, 'tickets/not-a-uuid/attachments', { cookie: cookies.agent });
  assert.equal(badTarget.status, 404);

  const missingToken = await call(app,
    `tickets/${ticket}/attachments/${crypto.randomUUID()}/download`,
    { cookie: cookies.agent });
  assert.equal(missingToken.status, 403);
  assert.equal((await missingToken.json()).code, 'DOWNLOAD_TOKEN_INVALID');
});
