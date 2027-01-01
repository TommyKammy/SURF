import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { start } from '../local/runtime.mjs';

const ticket = 'c0000000-0000-4000-8000-000000000001';

let app;
let origin;
let signingKey;
let db;
let r2;
let cookies = {};
let publicAttachment;
let privateAttachment;
let pendingPublic;
let pendingPrivate;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const b64url = value => Buffer.from(value).toString('base64url');

function cookieToken(cookie) {
  return cookie.slice(cookie.indexOf('=') + 1);
}

function bindingFor(cookie) {
  const digest = sha256(cookieToken(cookie));
  return sha256(digest).slice(0, 24);
}

function signToken(payload) {
  const key = createHash('sha256').update(`surf-attachments-v1:${signingKey}`).digest();
  const body = b64url(JSON.stringify(payload));
  const signature = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function validPayload(overrides = {}) {
  return {
    v: 1,
    a: publicAttachment,
    t: 'ticket',
    i: ticket,
    u: 'agent',
    s: bindingFor(cookies.agent),
    e: Math.floor(Date.now() / 1000) + 120,
    issueEventId: randomUUID(),
    ...overrides,
  };
}

async function api(path, { method = 'GET', cookie, body, headers = {} } = {}) {
  const next = { ...headers };
  if (cookie) next.cookie = cookie;
  if (method !== 'GET' && method !== 'HEAD') next.origin = origin;
  if (body !== undefined && typeof body === 'string') {
    next['content-type'] ??= 'text/plain';
  }
  return fetch(`${origin}/api/v1/${path}`, { method, headers: next, body });
}

async function login(persona) {
  const response = await fetch(`${origin}/api/v1/local/login`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function upload(cookie, { filename = 'note.txt', bytes = 'attachment body', visibility = 'public' } = {}) {
  const query = new URLSearchParams({ filename, visibility });
  return api(`tickets/${ticket}/attachments?${query}`, {
    method: 'POST', cookie,
    headers: { 'content-type': 'text/plain', 'idempotency-key': randomUUID() },
    body: bytes,
  });
}

async function download(id, token, cookie) {
  return api(`tickets/${ticket}/attachments/${id}/download?token=${encodeURIComponent(token)}`, { cookie });
}

async function expectRefused(response, status, code, message) {
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  assert.equal(data.code, code);
  if (message !== undefined) assert.equal(data.message, message);
  assert.equal(typeof data.correlationId, 'string');
  const events = await db.prepare(
    'SELECT reason_code FROM access_events WHERE correlation_id = ?',
  ).bind(data.correlationId).all();
  assert.ok(events.results.some(row => row.reason_code === code), JSON.stringify(events.results));
  return data;
}

async function attachmentSnapshot() {
  const [attachments, operations] = await db.batch([
    db.prepare('SELECT * FROM attachments ORDER BY id'),
    db.prepare('SELECT count(*) AS n FROM operations'),
  ]);
  return {
    attachments: attachments.results,
    operations: operations.results[0].n,
  };
}

async function expectNoChange(action) {
  const before = await attachmentSnapshot();
  const result = await action();
  assert.deepEqual(await attachmentSnapshot(), before);
  return result;
}

async function insertPending(id, visibility, uploader = 'agent') {
  const bytes = new TextEncoder().encode('pending attachment body');
  const hash = sha256(bytes);
  const staging = `quarantine/ticket/${ticket}/${id}`;
  await r2.put(staging, bytes, { sha256: hash, httpMetadata: { contentType: 'text/plain' } });
  await db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,
     visibility,status,staging_key,created_at)
    VALUES (?,'ticket',?,?,'held.txt','text/plain',?,?,?,'pending',?,?)`).bind(
    id, ticket, uploader, bytes.length, hash, visibility, staging, new Date().toISOString(),
  ).run();
}

before(async () => {
  app = await start({ environment: 'development' });
  origin = app.url.origin;
  db = app.db;
  r2 = await app.mf.getR2Bucket('ATTACHMENTS');
  const bindings = await app.mf.getBindings();
  signingKey = bindings.ATTACHMENT_SIGNING_KEY;
  assert.ok(typeof signingKey === 'string' && signingKey.length >= 16);
  [cookies.requester, cookies.agent] = await Promise.all([
    login('requester'), login('agent'),
  ]);

  const createdPublic = await upload(cookies.agent);
  assert.equal(createdPublic.status, 201, await createdPublic.clone().text());
  publicAttachment = (await createdPublic.json()).attachment.id;

  const createdPrivate = await upload(cookies.agent, { filename: 'private.txt', visibility: 'private' });
  assert.equal(createdPrivate.status, 201, await createdPrivate.clone().text());
  privateAttachment = (await createdPrivate.json()).attachment.id;

  pendingPublic = randomUUID();
  pendingPrivate = randomUUID();
  await insertPending(pendingPublic, 'public');
  await insertPending(pendingPrivate, 'private');
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
});

test('attachment inspection refuses private files and other uploaders for non-managers', async () => {
  const inspect = id => api(`tickets/${ticket}/attachments/${id}/inspect`, {
    method: 'POST', cookie: cookies.requester,
    headers: { 'idempotency-key': randomUUID() },
  });

  const privateResponse = await expectNoChange(() => inspect(pendingPrivate));
  await expectRefused(privateResponse, 404, 'NOT_FOUND', '対象を表示できません。');

  const publicResponse = await expectNoChange(() => inspect(pendingPublic));
  await expectRefused(publicResponse, 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('download tokens reject malformed envelopes and non-object payloads', async () => {
  // A server-issued token with an extra dot would be accepted only if the
  // segment count check is removed.
  const signed = await api(`tickets/${ticket}/attachments/${publicAttachment}/download`, {
    method: 'POST', cookie: cookies.agent,
  });
  assert.equal(signed.status, 200, await signed.clone().text());
  const url = (await signed.json()).download.url;
  const token = new URL(url, origin).searchParams.get('token');

  const extraSegment = await expectNoChange(() => download(publicAttachment, `${token}.extra`, cookies.agent));
  await expectRefused(extraSegment, 403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');

  const nullPayload = signToken(null);
  const nullResponse = await expectNoChange(() => download(publicAttachment, nullPayload, cookies.agent));
  await expectRefused(nullResponse, 403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');

  const wrongVersion = signToken(validPayload({ v: 2 }));
  const versionResponse = await expectNoChange(() => download(publicAttachment, wrongVersion, cookies.agent));
  await expectRefused(versionResponse, 403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');

  const nonIntegerExpiry = signToken(validPayload({ e: Math.floor(Date.now() / 1000) + 3600 + 0.5 }));
  const expiryResponse = await expectNoChange(() => download(publicAttachment, nonIntegerExpiry, cookies.agent));
  await expectRefused(expiryResponse, 403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
});

test('download token parsing rejects non-url-safe base64 characters', async () => {
  let token;
  for (let attempt = 0; attempt < 100; attempt++) {
    const candidate = signToken(validPayload({ pad: attempt }));
    const signature = candidate.split('.')[1];
    if (signature.includes('-')) {
      token = `${candidate.split('.')[0]}.${signature.replace('-', '+')}`;
      break;
    }
  }
  assert.ok(token, 'a signature with a url-safe dash was generated');
  const response = await expectNoChange(() => download(publicAttachment, token, cookies.agent));
  await expectRefused(response, 403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
});

test('download token binding checks attachment, type, target, and session', async () => {
  const cases = [
    ['attachment id', validPayload({ a: randomUUID() })],
    ['target type', validPayload({ t: 'request' })],
    ['target id', validPayload({ i: randomUUID() })],
    ['session binding', validPayload({ s: '0'.repeat(24) })],
  ];
  for (const [label, payload] of cases) {
    const token = signToken(payload);
    const response = await expectNoChange(() => download(publicAttachment, token, cookies.agent));
    await expectRefused(response, 403, 'DOWNLOAD_TOKEN_INVALID', 'ダウンロードリンクが無効です。');
    assert.ok(token && response, label);
  }
});

test('private attachments are hidden from requesters even with a valid bound token', async () => {
  const token = signToken(validPayload({
    a: privateAttachment, u: 'requester', s: bindingFor(cookies.requester),
  }));
  const response = await expectNoChange(() => download(privateAttachment, token, cookies.requester));
  await expectRefused(response, 404, 'NOT_FOUND', '対象を表示できません。');
});
