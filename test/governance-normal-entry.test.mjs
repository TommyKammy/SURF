import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
let app;
let dir;
let origin;
let admin;
let platformAgent;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-governance-normal-entry-'));
  const outfile = join(dir, 'worker.mjs');
  await build({
    entryPoints: [join(root, 'src/index.ts')],
    outfile,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    absWorkingDir: root,
    logLevel: 'silent',
  });
  app = await start({ modules: [{ type: 'ESModule', path: outfile }], modulesRoot: dir });
  origin = app.url.origin;
  [admin, platformAgent] = await Promise.all(['admin', 'platform-agent'].map(login));
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key } = {}) {
  const headers = {};
  const verb = method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    headers.origin = origin;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
    redirect: 'manual',
  });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function comparableBody(response, label) {
  const data = await response.json();
  assert.ok(typeof data.correlationId === 'string' && data.correlationId.length > 0, `${label}: correlationId`);
  delete data.correlationId;
  return data;
}

async function assertSameRefusal(label, hiddenPath, missingPath, body, expectedStatus, expectedCode, method = 'POST') {
  const hidden = await call(hiddenPath, platformAgent, body, { method });
  const missing = await call(missingPath, platformAgent, body, { method });
  assert.equal(hidden.status, expectedStatus, `${label} hidden: ${hidden.status} ${await hidden.clone().text()}`);
  assert.equal(missing.status, expectedStatus, `${label} missing: ${missing.status} ${await missing.clone().text()}`);
  const [hiddenBody, missingBody] = await Promise.all([
    comparableBody(hidden, `${label} hidden`),
    comparableBody(missing, `${label} missing`),
  ]);
  assert.equal(hiddenBody.code, expectedCode, `${label} code`);
  assert.deepEqual(missingBody, hiddenBody, `${label} body`);
}

test('governance review input checks follow the normal worker order', async () => {
  const created = await call('governance/reviews', admin, {
    title: 'normal worker review',
    periodFrom: '2026-01-01T00:00:00.000Z',
    periodTo: '2026-02-01T00:00:00.000Z',
    supervisorId: 'admin',
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = await created.json();
  const reviewId = createdBody.review?.id ?? createdBody.targetId;
  const missingId = crypto.randomUUID();

  assert.ok(reviewId && missingId);
  await assertSameRefusal(
    'review detail undefined query',
    `governance/reviews/${reviewId}?unexpected=1`,
    `governance/reviews/${missingId}?unexpected=1`,
    undefined, 400, 'INVALID_INPUT', 'GET',
  );

  const actions = [
    ['decisions', { unexpected: true }, { subjectId: 'missing', decision: 'retain', reason: '', version: 'invalid' }],
    ['complete', { unexpected: true }, { version: 'invalid' }],
    ['cancel', { unexpected: true }, { version: 'invalid' }],
  ];
  for (const [action, undefinedBody, invalidValueBody] of actions) {
    await assertSameRefusal(
      `review ${action} undefined field`,
      `governance/reviews/${reviewId}/${action}`,
      `governance/reviews/${missingId}/${action}`,
      undefinedBody, 400, 'INVALID_INPUT',
    );
    await assertSameRefusal(
      `review ${action} invalid value`,
      `governance/reviews/${reviewId}/${action}`,
      `governance/reviews/${missingId}/${action}`,
      invalidValueBody, 404, 'NOT_FOUND',
    );
  }
});
