import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
let app;
let dir;
let origin;
let requester;
let agent;
let platformAgent;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-delivery-normal-entry-'));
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
  [requester, agent, platformAgent] = await Promise.all(
    ['requester', 'agent', 'platform-agent'].map(login),
  );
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

async function assertSameRefusal(label, hiddenPath, missingPath, body, expectedStatus, expectedCode) {
  const hidden = await call(hiddenPath, platformAgent, body);
  const missing = await call(missingPath, platformAgent, body);
  assert.equal(hidden.status, expectedStatus, `${label} hidden: ${hidden.status} ${await hidden.clone().text()}`);
  assert.equal(missing.status, expectedStatus, `${label} missing: ${missing.status} ${await missing.clone().text()}`);
  const [hiddenBody, missingBody] = await Promise.all([
    comparableBody(hidden, `${label} hidden`),
    comparableBody(missing, `${label} missing`),
  ]);
  assert.equal(hiddenBody.code, expectedCode, `${label} code`);
  assert.deepEqual(missingBody, hiddenBody, `${label} body`);
}

test('support proposal action checks listed input before target visibility', async () => {
  const created = await call('tickets', requester, {
    title: 'support proposal input order',
    description: 'support proposal input order',
    category: 'other', impact: 2, urgency: 2,
  });
  assert.equal(created.status, 201, await created.clone().text());
  const ticketId = (await created.json()).targetId;
  assert.match(ticketId, UUID);
  const listed = await call(`tickets/${ticketId}/support-proposals`, agent);
  assert.equal(listed.status, 200, await listed.clone().text());
  const proposals = (await listed.json()).proposals;
  assert.equal(proposals.length, 1, 'support proposal fixture');
  const proposalId = proposals[0].id;
  const missingProposalId = `support:${crypto.randomUUID()}`;

  await assertSameRefusal(
    'support proposal undefined field',
    `support-proposals/${proposalId}/adopt`,
    `support-proposals/${missingProposalId}/adopt`,
    { unexpected: true },
    400,
    'INVALID_INPUT',
  );
  await assertSameRefusal(
    'support proposal invalid value',
    `support-proposals/${proposalId}/adopt`,
    `support-proposals/${missingProposalId}/adopt`,
    { version: 'invalid' },
    404,
    'NOT_FOUND',
  );
});
