import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const now = Date.now();
const expiresAt = now + 3_600_000;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const mk = (...parts) => parts.join('');

// Markers are assembled at runtime so this test file itself never contains one.
const mJobHex = mk('a1b2c3d4', 'e5f6a7b8', 'c9d0e1f2', '3a4b5c6d', '7e8f9a0b', '1c2d3e4f', '5a6b7c8d', '9e0f1a2b');
const mMonitorHex = mk('b2c3d4e5', 'f6a7b8c9', 'd0e1f2a3', '4b5c6d7e', '8f9a0b1c', '2d3e4f5a', '6b7c8d9e', '0f1a2b3c');
const mReportHex = mk('c3d4e5f6', 'a7b8c9d0', 'e1f2a3b4', '5c6d7e8f', '9a0b1c2d', '3e4f5a6b', '7c8d9e0f', '1a2b3c4d');
const mCaseHex = mk('d4e5f6a7', 'b8c9d0e1', 'f2a3b4c5', '6d7e8f9a', '0b1c2d3e', '4f5a6b7c', '8d9e0f1a', '2b3c4d5e');
const jobToken = mk('surf_job_v1_', mJobHex);
const monitorToken = mk('surf_mon_v1_', mMonitorHex);
const caseToken = mk('surf_ext_v1_', mCaseHex);

// Secrets the application accepts or is configured with. Signed attachment
// download URLs are intentionally handed to authorized users; they contain an
// HMAC signature derived from the key, not the signing key itself, so they are
// not part of the marker scan.
const INVENTORY = [
  { name: 'Env.ATTACHMENT_SIGNING_KEY', value: mk('MkAttach', '+Sign/Key=', '9f3a7c2e5b81d4f6') },
  { name: 'Env.CHAT_SIGNING_SECRET', value: mk('MkChat', '-Sign/Secret=', '4d8e2a9c7f16b305') },
  { name: 'Env.OPENAI_API_KEY', value: mk('MkOpenAI', '+Key/', '6b2d9f4a7c1e8305') },
  { name: 'Env.OPENCODE_GO_API_KEY', value: mk('MkOpenCode', '+Key/', '8c4e1a7d5f2b9063') },
  { name: 'company.oidc.clientSecret', value: mk('MkOidc', '+Client/Secret=', '3a9f7c2e5b81d460') },
  { name: 'company.oktaProvisioning.apiToken', value: mk('MkOkta', '+Api/Token=', '7d2b5f9a1c3e8460') },
  { name: 'company.scim.keys.raw', value: mk('MkScim', '+Token/', '5f1c9a3e7b2d8460') },
  { name: 'company.scheduler.keys.raw', value: jobToken },
  { name: 'company.scheduler.keys.suffix', value: mJobHex },
  { name: 'company.monitor.keys.raw', value: monitorToken },
  { name: 'company.monitor.keys.suffix', value: mMonitorHex },
  { name: 'company.reportClients.keys.raw', value: mReportHex },
  { name: 'company.caseClients.keys.raw', value: caseToken },
  { name: 'company.caseClients.keys.suffix', value: mCaseHex },
];
const marker = (name) => INVENTORY.find((item) => item.name === name).value;
const ENV_SECRET_NAMES = ['ATTACHMENT_SIGNING_KEY', 'CHAT_SIGNING_SECRET', 'OPENAI_API_KEY', 'OPENCODE_GO_API_KEY'];

const formsCache = new Map();
function formsOf(value) {
  if (!formsCache.has(value)) {
    const forms = new Set([
      value,
      encodeURIComponent(value),
      Buffer.from(value).toString('base64'),
      Buffer.from(value).toString('base64').replace(/=+$/, ''),
      Buffer.from(value).toString('base64url'),
    ]);
    formsCache.set(value, [...forms].filter(Boolean));
  }
  return formsCache.get(value);
}
function leakedName(text) {
  for (const item of INVENTORY) {
    if (formsOf(item.value).some((form) => text.includes(form))) return item.name;
  }
  return null;
}
function assertNoMarker(label, text) {
  const name = leakedName(text);
  assert.equal(name, null, `${label} に秘密の目印（${name}）が出ている`);
}
function assertNoMarkerInBuffer(label, bytes) {
  for (const item of INVENTORY) {
    for (const form of formsOf(item.value)) {
      assert.equal(bytes.includes(Buffer.from(form)), false, `${label} に秘密の目印（${item.name}）が出ている`);
    }
  }
}

function publicFiles(dir = join(root, 'public')) {
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...publicFiles(full));
    else if (entry.isFile()) result.push(full);
  }
  return result;
}

async function tableSurfaces(app, label) {
  const tables = await app.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all();
  const surfaces = [];
  for (const { name } of tables.results ?? []) {
    const escaped = String(name).replaceAll('"', '""');
    const rows = await app.db.prepare(`SELECT * FROM "${escaped}"`).all();
    surfaces.push({ name: `${label}:table:${name}`, text: JSON.stringify(rows.results ?? []) });
  }
  return surfaces;
}

test('Env secret field inventory tracks every secret-like field', async () => {
  const source = readFileSync(join(root, 'src/identity.ts'), 'utf8');
  const block = /export interface Env \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
  const fields = [...block.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\??\s*:/gm)].map((match) => match[1]);
  const secretLike = fields.filter((name) => /(?:secret|token|passw(?:or)?d|passphrase|credential|key)/i.test(name));
  assert.deepEqual(secretLike.sort(), [...ENV_SECRET_NAMES].sort());
  // Company settings and key files covered by the inventory above:
  // oidc.clientSecret, oktaProvisioning.apiToken, SCIM/scheduler/monitor/report/case
  // digests and their raw key files. caseCursorSecret is generated randomly at
  // startup and is not an input configuration value.
  assert.ok(INVENTORY.length >= ENV_SECRET_NAMES.length + 8);
  assert.equal(new Set(INVENTORY.map((item) => item.name)).size, INVENTORY.length);
});

test('server responses, logs, public files and audit tables never expose secrets', { timeout: 120_000 }, async (t) => {
  const surfaces = [];
  const apps = [];
  const keyDir = mkdtempSync(join(tmpdir(), 'surf-secret-exposure-'));
  for (const [file, name] of [
    ['scheduler.key', 'company.scheduler.keys.raw'],
    ['monitor.key', 'company.monitor.keys.raw'],
    ['report.key', 'company.reportClients.keys.raw'],
    ['case.key', 'company.caseClients.keys.raw'],
    ['scim.key', 'company.scim.keys.raw'],
  ]) writeFileSync(join(keyDir, file), marker(name), { mode: 0o600 });
  const keyFromFile = (file) => readFileSync(join(keyDir, file), 'utf8');
  const previousAttachment = process.env.SURF_ATTACHMENT_SIGNING_KEY;
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  let stdout = '';
  let stderr = '';
  let dev, company;
  let devOrigin, companyOrigin;

  async function send(label, url, init) {
    const response = await fetch(url, init);
    const headers = [...response.headers].map(([key, value]) => `${key}: ${value}`).join('\n');
    const cookies = response.headers.getSetCookie?.() ?? [];
    const text = await response.text();
    surfaces.push({ name: label, text: `${response.status}\n${headers}\n${cookies.join('\n')}\n${text}` });
    return { response, text, cookies };
  }
  async function login(origin, persona) {
    const result = await send(`login ${persona}`, origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona }),
    });
    assert.equal(result.response.status, 200, await result.text);
    return result.response.headers.get('set-cookie').split(';')[0];
  }

  try {
    process.stdout.write = (chunk, ...args) => { stdout += String(chunk); return originalOut(chunk, ...args); };
    process.stderr.write = (chunk, ...args) => { stderr += String(chunk); return originalErr(chunk, ...args); };
    process.env.SURF_ATTACHMENT_SIGNING_KEY = marker('Env.ATTACHMENT_SIGNING_KEY');

    dev = await start({
      environment: 'development',
      chatSigningSecret: marker('Env.CHAT_SIGNING_SECRET'),
      assist: { enabled: true, openai: marker('Env.OPENAI_API_KEY'), 'opencode-go': marker('Env.OPENCODE_GO_API_KEY') },
      outboundService: async () => new Response(null, { status: 500 }),
    });
    apps.push(dev);
    devOrigin = dev.url.origin;

    const issuer = 'http://127.0.0.1:41092/oidc';
    const oidcOutbound = async (request) => {
      const url = new URL(request.url);
      if (url.href === issuer + '/.well-known/openid-configuration') {
        return Response.json({
          issuer,
          authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token',
          jwks_uri: issuer + '/jwks',
        });
      }
      return new Response(null, { status: 500 });
    };
    const scimKey = keyFromFile('scim.key');
    const schedulerKey = keyFromFile('scheduler.key');
    const monitorKey = keyFromFile('monitor.key');
    const reportKey = keyFromFile('report.key');
    const caseKey = keyFromFile('case.key');
    const caseGrant = {
      company: 'alpha', client: 'case-client', source: 'monitor', purpose: 'monitoring',
      enabled: true, mode: 'machine', coverage: 'group', groups: ['helpdesk'],
      scopes: ['incident.read'], expiresAt,
    };
    company = await start({
      environment: 'development',
      outboundService: oidcOutbound,
      company: {
        id: 'alpha', mode: 'demo', intake: true, approvers: ['manager'], managerAlternates: [],
        oidc: {
          provider: 'okta', issuer, clientId: 'sample-client', clientSecret: marker('company.oidc.clientSecret'),
          subjectClaim: 'sub', scopes: ['openid', 'profile', 'email'],
          requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60, disableLocalLogin: false,
        },
        oktaProvisioning: {
          baseUrl: 'http://127.0.0.1:9', apiToken: marker('company.oktaProvisioning.apiToken'),
          contractorGroupId: '00g-sample', loginDomain: 'contractors.example.test',
          activateOnCreate: true, timeoutMs: 1000,
        },
        scim: {
          provider: 'okta', keys: [{ digest: sha256('alpha:' + scimKey), expiresAt }],
          perMinute: 120, linkOidc: false,
        },
        scheduler: { keys: [{ digest: sha256('alpha:' + schedulerKey), expiresAt }] },
        monitor: { keys: [{ digest: sha256('alpha:' + monitorKey), expiresAt }] },
        reportClients: [{
          company: 'alpha', id: 'report', perMinute: 10,
          digest: sha256('alpha:' + reportKey), expiresAt,
        }],
        caseClients: [{
          grant: caseGrant, perMinute: 10,
          keys: [{ digest: sha256('alpha:' + caseKey), expiresAt }],
        }],
      },
    });
    apps.push(company);
    companyOrigin = company.url.origin;

    // Development app: success and failure requests.
    const admin = await login(devOrigin, 'admin');
    const requester = await login(devOrigin, 'requester');
    assert.equal((await send('dev me', devOrigin + '/api/v1/me', { headers: { cookie: admin } })).response.status, 200);
    assert.equal((await send('dev static', devOrigin + '/app.js')).response.status, 200);
    assert.equal((await send('dev health', devOrigin + '/api/v1/health')).response.status, 200);
    assert.equal((await send('dev providers', devOrigin + '/api/v1/assist/providers', { headers: { cookie: admin } })).response.status, 200);
    assert.equal((await send('dev no login', devOrigin + '/api/v1/me')).response.status, 401);
    assert.equal((await send('dev broken json', devOrigin + '/api/v1/tickets', {
      method: 'POST', headers: { origin: devOrigin, cookie: requester, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: '{"title":',
    })).response.status, 400);
    assert.equal((await send('dev undefined field', devOrigin + '/api/v1/tickets', {
      method: 'POST', headers: { origin: devOrigin, cookie: requester, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ title: 'x', description: 'y', category: 'other', impact: 1, urgency: 1, unexpected: true }),
    })).response.status, 400);
    assert.equal((await send('dev missing path', devOrigin + '/api/v1/no-such-path', { headers: { cookie: admin } })).response.status, 404);
    assert.equal((await send('dev missing path anonymous', devOrigin + '/api/v1/no-such-path')).response.status, 401);
    assert.equal((await send('dev wrong key', devOrigin + '/api/v1/monitoring/status', {
      headers: { authorization: 'Bearer ' + mk('wrong-monitor-', '00000000') },
    })).response.status, 404);

    // Force a processing failure and restore the table for later reads.
    await dev.db.prepare("CREATE TRIGGER sample_secret_failure BEFORE INSERT ON tickets BEGIN SELECT RAISE(ABORT,'sample'); END").run();
    assert.equal((await send('dev processing error', devOrigin + '/api/v1/tickets', {
      method: 'POST', headers: { origin: devOrigin, cookie: requester, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ title: 'failure', description: 'failure', category: 'other', impact: 1, urgency: 1 }),
    })).response.status, 500);
    await dev.db.prepare('DROP TRIGGER sample_secret_failure').run();

    // Company app: credential successes, wrong keys, and external OIDC failure.
    const scimHeaders = { authorization: 'Bearer ' + keyFromFile('scim.key'), accept: 'application/scim+json' };
    assert.equal((await send('scim list', companyOrigin + '/api/v1/scim/v2/Users', { headers: scimHeaders })).response.status, 200);
    assert.equal((await send('scim wrong key', companyOrigin + '/api/v1/scim/v2/Users', {
      headers: { ...scimHeaders, authorization: 'Bearer ' + mk('wrong-scim-', 'key-000000') },
    })).response.status, 401);
    assert.equal((await send('report summary', companyOrigin + '/api/v1/external/summary', {
      headers: { authorization: 'Bearer ' + keyFromFile('report.key') },
    })).response.status, 200);
    assert.equal((await send('report wrong key', companyOrigin + '/api/v1/external/summary', {
      headers: { authorization: 'Bearer ' + mk('0'.repeat(64)) },
    })).response.status, 401);
    assert.equal((await send('case incidents', companyOrigin + '/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + keyFromFile('case.key') },
    })).response.status, 200);
    assert.equal((await send('case wrong key', companyOrigin + '/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + mk('surf_ext_v1_', '0'.repeat(64)) },
    })).response.status, 401);
    assert.equal((await send('scheduled sla', companyOrigin + '/api/v1/scheduled/sla-alerts', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + keyFromFile('scheduler.key'), 'x-surf-runner-company': 'alpha',
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({}),
    })).response.status, 200);
    assert.equal((await send('scheduled wrong key', companyOrigin + '/api/v1/scheduled/sla-alerts', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + mk('surf_job_v1_', '0'.repeat(64)), 'x-surf-runner-company': 'alpha',
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({}),
    })).response.status, 401);
    assert.equal((await send('monitor status', companyOrigin + '/api/v1/monitoring/status', {
      headers: { authorization: 'Bearer ' + keyFromFile('monitor.key'), 'x-surf-runner-company': 'alpha' },
    })).response.status, 200);
    assert.equal((await send('monitor wrong key', companyOrigin + '/api/v1/monitoring/status', {
      headers: { authorization: 'Bearer ' + mk('surf_mon_v1_', '0'.repeat(64)), 'x-surf-runner-company': 'alpha' },
    })).response.status, 401);

    const sso = await send('oidc start', companyOrigin + '/api/v1/auth/sso/start', { redirect: 'manual' });
    assert.equal(sso.response.status, 302);
    const state = new URL(sso.response.headers.get('location')).searchParams.get('state');
    const tx = sso.cookies.find((value) => value.startsWith('surf_oidc_tx_alpha='))?.split(';')[0];
    assert.ok(state && tx);
    const callback = await send('oidc token failure',
      companyOrigin + `/api/v1/auth/sso/callback?code=sample-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: tx } });
    assert.equal(callback.response.status, 503);

    const companyAdmin = await login(companyOrigin, 'admin');
    assert.equal((await send('company me', companyOrigin + '/api/v1/me', { headers: { cookie: companyAdmin } })).response.status, 200);
    assert.equal((await send('company missing path', companyOrigin + '/api/v1/no-such-path', { headers: { cookie: companyAdmin } })).response.status, 404);

    // Screen files and all audit tables.
    for (const file of publicFiles()) {
      assertNoMarkerInBuffer('public/' + file.slice(join(root, 'public').length + 1), readFileSync(file));
    }
    surfaces.push(...await tableSurfaces(dev, 'dev'));
    surfaces.push(...await tableSurfaces(company, 'company'));
  } finally {
    for (const app of apps.reverse()) await app.mf.dispose();
    if (previousAttachment === undefined) delete process.env.SURF_ATTACHMENT_SIGNING_KEY;
    else process.env.SURF_ATTACHMENT_SIGNING_KEY = previousAttachment;
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
    rmSync(keyDir, { recursive: true, force: true });
  }

  surfaces.push({ name: 'stdout', text: stdout });
  surfaces.push({ name: 'stderr', text: stderr });
  for (const surface of surfaces) assertNoMarker(surface.name, surface.text);
});
