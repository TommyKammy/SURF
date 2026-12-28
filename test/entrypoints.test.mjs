import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { caseClientsFor } from '../local/case-client.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const docsPath = new URL('../docs/entrypoints.md', import.meta.url);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

async function loadEntrypoints(source = null) {
  const options = {
    entryPoints: [join(root, 'src/entrypoints.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false,
  };
  if (source !== null) {
    options.stdin = { contents: source, resolveDir: join(root, 'src'), loader: 'ts' };
    options.entryPoints = undefined;
  }
  const built = await build(options);
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}
const { ENTRYPOINTS, AUTH_LABELS, findEntrypoint, hasEntrypointPath } = await loadEntrypoints();
const doc = await readFile(docsPath, 'utf8');

function parseAuthDoc(markdown) {
  const sections = new Map();
  const lines = markdown.split('\n');
  let current = null;
  for (let i = 0; i < lines.length; i += 1) {
    const heading = /^### (.*)（`([a-z-]+)`）$/.exec(lines[i]);
    if (heading) {
      const [, label, auth] = heading;
      if (!AUTH_LABELS[auth]) { current = null; continue; }
      assert.equal(label, AUTH_LABELS[auth], `heading label for ${auth}`);
      assert.equal(sections.has(auth), false, `duplicate section ${auth}`);
      current = { auth, rows: [] };
      sections.set(auth, current);
      continue;
    }
    if (/^#{2,3} /.test(lines[i])) { current = null; continue; }
    if (!current) continue;
    if (lines[i].startsWith('| METHOD 経路 |')) {
      assert.match(lines[i], /^\| METHOD 経路 \| できること \| 誰が使えるか \| 権限を確かめる場所 \|$/);
      i += 1;
      assert.match(lines[i], /^\|---\|---\|---\|---\|$/);
      while (i + 1 < lines.length && lines[i + 1].startsWith('|')) {
        i += 1;
        const cells = lines[i].slice(1, -1).split('|').map((cell) => cell.trim());
        assert.equal(cells.length, 4, `doc row cells: ${lines[i]}`);
        const pathCell = /^`([A-Z]+) (\/[^`]*)`$/.exec(cells[0]);
        assert.ok(pathCell, `doc path cell: ${cells[0]}`);
        assert.ok(['照会', '更新'].includes(cells[1]), `doc kind: ${cells[1]}`);
        assert.ok(cells[2].length > 0, `doc who: ${cells[0]}`);
        const location = /^`(src\/[^`]+)` の `([A-Za-z0-9_$]+)`$/.exec(cells[3]);
        assert.ok(location, `doc location: ${cells[3]}`);
        current.rows.push({
          method: pathCell[1], path: pathCell[2], auth: current.auth,
          kind: cells[1], who: cells[2], file: location[1], fn: location[2],
        });
      }
    }
  }
  return sections;
}

test('documented HTTP entrypoints match src/entrypoints.ts in both directions', () => {
  const sections = parseAuthDoc(doc);
  const documented = [...sections.values()].flatMap((section) => section.rows);
  const normalizedDoc = documented.map(({ method, path, auth }) => ({ method, path, auth }))
    .sort((a, b) => `${a.method} ${a.path} ${a.auth}`.localeCompare(`${b.method} ${b.path} ${b.auth}`));
  const normalizedCode = ENTRYPOINTS.map(({ method, path, auth }) => ({ method, path, auth }))
    .sort((a, b) => `${a.method} ${a.path} ${a.auth}`.localeCompare(`${b.method} ${b.path} ${b.auth}`));
  assert.deepEqual(normalizedDoc, normalizedCode);
  assert.ok(documented.length >= 400, `too few documented rows: ${documented.length}`);
  const triples = new Set();
  const pairs = new Set();
  for (const row of documented) {
    const triple = `${row.method} ${row.path} ${row.auth}`;
    assert.equal(triples.has(triple), false, `duplicate doc row ${triple}`);
    triples.add(triple);
    assert.equal(pairs.has(`${row.method} ${row.path}`), false, `duplicate method+path ${row.method} ${row.path}`);
    pairs.add(`${row.method} ${row.path}`);
  }
  assert.equal(new Set(sections.keys()).size, Object.keys(AUTH_LABELS).length);
});

test('documented authorization locations exist in source', async () => {
  const sections = parseAuthDoc(doc);
  const rows = [...sections.values()].flatMap((section) => section.rows);
  const cache = new Map();
  for (const row of rows) {
    let source = cache.get(row.file);
    if (!source) {
      source = await readFile(new URL('../' + row.file, import.meta.url), 'utf8');
      cache.set(row.file, source);
    }
    const escaped = row.fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(source, new RegExp(`(?:function\\s+${escaped}\\b|(?:const|let|var)\\s+${escaped}\\s*=|\\b${escaped}\\s*\\()`),
      `${row.method} ${row.path}: ${row.file} の ${row.fn}`);
  }
});

test('non-GET 照会 rows are only reviewed read-like operations', () => {
  const sections = parseAuthDoc(doc);
  const rows = [...sections.values()].flatMap((section) => section.rows);
  const reasons = new Map([
    ['HEAD /', '静的配信の存在確認だけを行う'],
    ['HEAD /{staticFile}', '画面の配信ファイルの存在確認だけを行う'],
    ['HEAD /policy-ocr/{rest}', 'ローカル OCR 資産の存在確認だけを行う'],
    ['POST /api/v1/assist/auto-reply-trial', '試行結果を返すだけで、設定・履歴・業務データを保存しない'],
    ['POST /api/v1/tickets/{uuid}/attachments/{uuid}/download', '署名付きダウンロード URL を発行するだけで、保存しない'],
    ['POST /api/v1/requests/{uuid}/attachments/{uuid}/download', '署名付きダウンロード URL を発行するだけで、保存しない'],
    ['POST /api/v1/catalog-designer/{item}/preview', '入力内容の試算結果を返すだけで、下書き・公開版を変更しない'],
    ['POST /api/v1/catalog-designer/{item}/validate', '定義の検証結果を返すだけで、下書き・公開版を変更しない'],
    ['POST /api/v1/assets/import/preview', 'CSV の検証結果を返すだけで、資産を書き込まない'],
    ['POST /api/v1/integrations/ai/search', '検索の実行記録だけを保存し、業務データや設定を変更しない'],
  ]);
  const actual = rows.filter((row) => row.method !== 'GET' && row.kind === '照会')
    .map((row) => `${row.method} ${row.path}`).sort();
  assert.deepEqual(actual, [...reasons.keys()].sort(), 'non-GET 照会 rows changed; review reason list');
  for (const [key, reason] of reasons) assert.ok(reason.length > 0, key);
  const impact = rows.find((row) => row.method === 'POST' && row.path === '/api/v1/policies/impact');
  assert.equal(impact?.kind, '更新', 'POST /api/v1/policies/impact writes drafts');
});

test('documented people are concrete and match handler rules', () => {
  const sections = parseAuthDoc(doc);
  const rows = [...sections.values()].flatMap((section) => section.rows);
  const byKey = new Map(rows.map((row) => [`${row.method} ${row.path}`, row]));
  for (const row of rows) {
    assert.equal(row.who.length > 0, true, `${row.method} ${row.path} who`);
    assert.doesNotMatch(row.who, /閲覧可能者|閲覧可能な|閲覧範囲|権限を持つ担当者|管理権限を持つ|権限保有者|対象範囲|関係者/,
      `${row.method} ${row.path} vague who: ${row.who}`);
  }
  assert.equal(byKey.get('GET /api/v1/sla/routes/{category}')?.who, 'ログイン利用者');
  assert.match(byKey.get('GET /api/v1/reports/monthly')?.who ?? '', /監査者を除く.*全社.*担当者は閲覧できるチケットだけ/);
  assert.match(byKey.get('POST /api/v1/requests/{uuid}/decision')?.who ?? '', /現在の承認者.*代理承認者/);
  assert.match(byKey.get('GET /api/v1/reports')?.who ?? '', /監査者.*CSV/);
});

test('external summary requires an explicit fixed entrypoint predicate', async () => {
  const source = await readFile(new URL('../src/company.ts', import.meta.url), 'utf8');
  assert.match(source, /hasEntrypoint:\s*\(method:\s*string,\s*pathname:\s*string\)\s*=>\s*boolean/);
  assert.doesNotMatch(source, /hasEntrypoint[^)]*=\s*\(\)\s*=>\s*true/);
});

const UUID = 'a0000000-0000-4000-8000-000000000001';
const TICKET = 'c0000000-0000-4000-8000-000000000001';
const ARTICLE = 'b0000000-0000-4000-8000-000000000001';
const VALUES = {
  uuid: UUID, directory: 'agent', item: 'onboarding', source: 'okta', chatSource: 'slack',
  category: 'network', clause: '1', slaPolicy: '1', uuid36: UUID, number: '1', anyId: UUID,
  company: 'alpha', safeId: 'support:' + UUID, eventId: 'ticket-created:' + UUID,
  scim: 'user-1', scimRest: 'User', rest: 'x', staticFile: 'app.js',
};
function concrete(path) {
  return path.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name) => {
    if (!(name in VALUES)) throw new Error(`missing sample for ${whole}`);
    return VALUES[name];
  });
}

const externalKey = 'surf_ext_v1_' + 'a'.repeat(64);
const reportKey = 'b'.repeat(64);
const scimKey = 's'.repeat(32);
const companyId = 'alpha';
const expiresAt = Date.now() + 3_600_000;
const externalClient = {
  grant: {
    company: companyId, client: 'monitor', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'machine', coverage: 'group', scopes: [
      'incident.read', 'request.read', 'proposal.create', 'proposal.read',
      'catalog.read', 'draft.create', 'draft.read',
    ], groups: ['helpdesk'], expiresAt,
  },
  perMinute: 100,
  keys: [{ digest: sha256(companyId + ':' + externalKey), expiresAt }],
};
const delegatedClient = {
  grant: {
    company: companyId, client: 'lookup-requester', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'delegated', viewerId: 'requester', coverage: 'group',
    scopes: ['incident.read', 'request.read'], groups: ['helpdesk'], expiresAt,
  },
  perMinute: 100,
  keys: [{ digest: sha256(companyId + ':delegated'), expiresAt }],
};
caseClientsFor(companyId, [externalClient, delegatedClient]);
const companyConfig = {
  id: companyId, mode: 'demo', intake: true, proposals: 'open', channelDemo: true,
  contractorDemo: true, approvers: ['manager'], managerAlternates: [],
  entraLinks: { 'ext-agent': 'agent' },
  caseClients: [externalClient, delegatedClient],
  requestDrafts: [{
    client: 'monitor', itemId: 'trial-laptop', mode: 'open',
    fields: ['device', 'delivery', 'start'],
    recipients: [{ ref: 'r-001', userId: 'requester', department: '総務' }],
  }],
  reportClients: [{ company: companyId, id: 'report-a', perMinute: 30, digest: sha256(companyId + ':' + reportKey), expiresAt }],
  scim: { provider: 'scim', keys: [{ digest: sha256(companyId + ':' + scimKey), expiresAt }], perMinute: 120, linkOidc: false },
};
const oidcStub = { server: null, issuer: '' };

async function login(origin, persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}
function call(origin, path, { cookie, method = 'GET', body, rawBody, headers = {}, originValue, redirect } = {}) {
  const next = { ...headers };
  if (cookie) next.cookie = cookie;
  if (originValue !== undefined) next.origin = originValue;
  else if (method !== 'GET' && method !== 'HEAD') next.origin = origin;
  let payload;
  if (body !== undefined) {
    next['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  } else if (rawBody !== undefined) {
    payload = rawBody;
  }
  return fetch(origin + path, { method, headers: next, body: payload, redirect });
}
async function bodyOf(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { return text; }
}

let devApp, companyApp, devOrigin, companyOrigin, devAdmin, companyAdmin, companyRequester, companyAgent, requestDraftId;

before(async () => {
  oidcStub.server = createServer((req, res) => {
    if (req.url === '/oidc/.well-known/openid-configuration') {
      res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify({
        issuer: oidcStub.issuer,
        authorization_endpoint: oidcStub.issuer + '/authorize',
        token_endpoint: oidcStub.issuer + '/token',
        jwks_uri: oidcStub.issuer + '/jwks',
        end_session_endpoint: oidcStub.issuer + '/logout',
      }));
      return;
    }
    res.writeHead(404, { connection: 'close' });
    res.end();
  });
  await new Promise((resolve) => oidcStub.server.listen(0, '127.0.0.1', resolve));
  oidcStub.issuer = `http://127.0.0.1:${oidcStub.server.address().port}/oidc`;
  const fullCompany = {
    ...companyConfig,
    oidc: {
      provider: 'okta', issuer: oidcStub.issuer, clientId: 'client-1',
      subjectClaim: 'sub', scopes: ['openid', 'profile', 'email'],
      requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60,
      disableLocalLogin: false,
    },
  };
  devApp = await start();
  companyApp = await start({ company: fullCompany });
  devOrigin = devApp.url.origin;
  companyOrigin = companyApp.url.origin;
  [devAdmin, companyAdmin, companyRequester, companyAgent] = await Promise.all([
    login(devOrigin, 'admin'), login(companyOrigin, 'admin'), login(companyOrigin, 'requester'),
    login(companyOrigin, 'agent'),
  ]);
  const form = additionalForms().find((item) => item.itemId === 'trial-laptop');
  assert.ok(form, 'trial-laptop form exists');
  const createdCatalog = await call(companyOrigin, '/api/v1/catalog-designer', {
    method: 'POST', cookie: companyAdmin, headers: { 'idempotency-key': randomUUID() }, body: form,
  });
  assert.equal(createdCatalog.status, 201, await createdCatalog.clone().text());
  const createdForm = await createdCatalog.json();
  const publishedCatalog = await call(companyOrigin, '/api/v1/catalog-designer/trial-laptop/publish', {
    method: 'POST', cookie: companyAdmin, headers: { 'idempotency-key': randomUUID() },
    body: { draftVersion: createdForm.draft.version, expectedRevision: 0 },
  });
  assert.equal(publishedCatalog.status, 200, await publishedCatalog.clone().text());
  const draftCreated = await call(companyOrigin, '/api/v1/external/request-drafts', {
    method: 'POST', headers: { authorization: 'Bearer ' + externalKey, 'idempotency-key': randomUUID() },
    body: {
      externalRef: 'entrypoints-1', itemId: 'trial-laptop', revision: 1, recipientRef: 'r-001',
      answers: { device: 'model-A', delivery: '手渡し' },
    },
  });
  assert.equal(draftCreated.status, 201, await draftCreated.clone().text());
  requestDraftId = (await draftCreated.json()).id;
});

after(async () => {
  await companyApp?.mf.dispose();
  await devApp?.mf.dispose();
  await new Promise((resolve) => oidcStub.server?.close(resolve));
});

test('unauthenticated HTTP entrypoints answer according to their documented authentication', async () => {
  const devEntries = ENTRYPOINTS.filter((entry) => ['local-login', 'chat-signature', 'mock-idp-assertion', 'mock-idp-session'].includes(entry.auth)
    || (entry.auth === 'session' && entry.path !== '/api/v1/auth/sso/logout'));
  for (const entry of devEntries) {
    const path = concrete(entry.path);
    const origin = devOrigin;
    if (entry.auth === 'local-login') {
      const response = entry.method === 'POST'
        ? await call(origin, path, { method: 'POST', body: {}, headers: { origin } })
        : await call(origin, path, { headers: { origin } });
      if (entry.method === 'POST') {
        assert.equal(response.status, 400, `local login ${entry.path}`);
        assert.equal((await response.json()).code, 'INVALID_INPUT');
      } else {
        assert.equal(response.status, 200, `local accounts ${entry.path}`);
      }
      continue;
    }
    if (entry.auth === 'chat-signature') {
      const response = await call(origin, path, { method: entry.method, body: {}, headers: { origin } });
      assert.equal(response.status, 401, `chat ${entry.path}`);
      assert.equal((await response.json()).code, 'CHAT_SIGNATURE_INVALID');
      continue;
    }
    if (entry.auth === 'mock-idp-assertion') {
      const response = await call(origin, path, { method: entry.method, body: {}, headers: { origin } });
      assert.equal(response.status, 400, `idp exchange ${entry.path}`);
      assert.equal((await response.json()).code, 'INVALID_INPUT');
      continue;
    }
    const response = await call(origin, path, { method: entry.method, headers: { origin } });
    const body = await bodyOf(response);
    assert.equal(response.status, 401, `${entry.method} ${entry.path} (${entry.auth})`);
    assert.equal(body.code, 'AUTH_REQUIRED', `${entry.method} ${entry.path}`);
  }
  // A core session does not authenticate the mock IdP integration session.
  const crossed = await call(devOrigin, '/api/v1/integrations/idp/session', { cookie: devAdmin });
  assert.equal(crossed.status, 401);
  assert.equal((await crossed.json()).code, 'AUTH_REQUIRED');

  // Static and public paths do not require a login.
  for (const [method, path] of [['GET', '/'], ['HEAD', '/'], ['GET', '/app.js'], ['HEAD', '/app.js'], ['GET', '/policy-ocr/x'], ['HEAD', '/policy-ocr/x']]) {
    const response = await fetch(devOrigin + path, { method });
    assert.notEqual(response.status, 401, `${method} ${path}`);
  }
  const devCompanyEntry = await call(devOrigin, '/company/alpha');
  assert.equal(devCompanyEntry.status, 404);
  const companyEntry = await call(companyOrigin, '/company/alpha', { redirect: 'manual' });
  assert.equal(companyEntry.status, 303);
  assert.equal(companyEntry.headers.get('location'), '/');

  // OIDC endpoints only exist with an OIDC company configuration.
  const oidcStatus = await call(companyOrigin, '/api/v1/auth/sso/status');
  assert.equal(oidcStatus.status, 200);
  assert.equal((await oidcStatus.json()).enabled, true);
  const oidcStart = await call(companyOrigin, '/api/v1/auth/sso/start', { redirect: 'manual' });
  assert.equal(oidcStart.status, 302);
  assert.ok(oidcStart.headers.get('location').startsWith(oidcStub.issuer + '/authorize'));
  const oidcCallback = await call(companyOrigin, '/api/v1/auth/sso/callback');
  assert.equal(oidcCallback.status, 401);
  assert.equal((await oidcCallback.json()).code, 'OIDC_STATE_INVALID');
  const ssoLogout = await call(companyOrigin, '/api/v1/auth/sso/logout', { method: 'POST', headers: { origin: companyOrigin } });
  assert.equal(ssoLogout.status, 401);
  assert.equal((await ssoLogout.json()).code, 'AUTH_REQUIRED');
  const devOidc = await call(devOrigin, '/api/v1/auth/sso/status');
  assert.equal(devOidc.status, 404);
  // Unlisted methods and paths under the OIDC prefix are rejected before
  // Origin checks and before a session lookup, matching oidcRoute's old 404.
  for (const [label, origin, method, path, originValue] of [
    ['company unknown GET', companyOrigin, 'GET', '/api/v1/auth/sso/unknown'],
    ['company unknown POST bad Origin', companyOrigin, 'POST', '/api/v1/auth/sso/unknown', 'http://evil.example'],
    ['company status POST bad Origin', companyOrigin, 'POST', '/api/v1/auth/sso/status', 'http://evil.example'],
    ['company status POST', companyOrigin, 'POST', '/api/v1/auth/sso/status'],
    ['company logout GET', companyOrigin, 'GET', '/api/v1/auth/sso/logout'],
    ['company trailing slash', companyOrigin, 'GET', '/api/v1/auth/sso/status/'],
    ['dev unknown GET', devOrigin, 'GET', '/api/v1/auth/sso/unknown'],
    ['dev unknown POST bad Origin', devOrigin, 'POST', '/api/v1/auth/sso/unknown', 'http://evil.example'],
  ]) {
    const response = await call(origin, path, {
      method, ...(method === 'POST' ? { body: {}, ...(originValue ? { originValue } : {}) } : {}),
    });
    assert.equal(response.status, 404, label);
    const body = await response.json();
    assert.equal(body.code, 'NOT_FOUND', label);
    assert.equal(body.message, '対象を表示できません。', label);
  }

  // SCIM authenticated 404/405 responses keep the SCIM error envelope.
  const scimHeaders = { authorization: 'Bearer ' + scimKey, accept: 'application/scim+json' };
  const scimConfig = await fetch(companyOrigin + '/api/v1/scim/v2/ServiceProviderConfig', { headers: scimHeaders });
  assert.equal(scimConfig.status, 200);
  assert.ok(String(scimConfig.headers.get('content-type')).startsWith('application/scim+json'));
  const scimMissing = await fetch(companyOrigin + '/api/v1/scim/v2/Users/missing-user', { headers: scimHeaders });
  assert.equal(scimMissing.status, 404);
  assert.ok(String(scimMissing.headers.get('content-type')).startsWith('application/scim+json'));
  let scimShape = await scimMissing.json();
  assert.deepEqual(scimShape.schemas, ['urn:ietf:params:scim:api:messages:2.0:Error']);
  assert.equal(scimShape.status, '404');
  assert.equal(scimShape.detail, 'Resource not found');
  const scimMethod = await fetch(companyOrigin + '/api/v1/scim/v2/ServiceProviderConfig', {
    method: 'POST', headers: { ...scimHeaders, 'content-type': 'application/scim+json' }, body: '{}',
  });
  assert.equal(scimMethod.status, 405);
  scimShape = await scimMethod.json();
  assert.equal(scimShape.schemas[0], 'urn:ietf:params:scim:api:messages:2.0:Error');
  assert.equal(scimShape.status, '405');
  assert.equal(scimShape.detail, 'Method not allowed');

  // SCIM entries share one authentication-failure window of 60 seconds.
  const scimEntries = ENTRYPOINTS.filter((entry) => entry.auth === 'scim-key');
  let invalid = 0, limited = 0;
  for (const entry of scimEntries) {
    const response = await call(companyOrigin, concrete(entry.path), { method: entry.method, headers: { origin: companyOrigin } });
    const body = await response.json();
    assert.ok(String(response.headers.get('content-type')).startsWith('application/scim+json'));
    assert.equal(body.schemas[0], 'urn:ietf:params:scim:api:messages:2.0:Error');
    if (response.status === 401) {
      invalid += 1;
      assert.equal(body.status, '401');
      assert.equal(body.detail, 'Invalid SCIM bearer token');
    } else {
      assert.equal(response.status, 429, `${entry.method} ${entry.path}`);
      assert.equal(response.headers.get('retry-after'), '60');
      assert.equal(body.status, '429');
      limited += 1;
    }
  }
  assert.equal(invalid, 10);
  assert.equal(limited, scimEntries.length - 10);

  const summary = await call(companyOrigin, '/api/v1/external/summary');
  assert.equal(summary.status, 401);
  assert.equal((await summary.json()).code, 'CLIENT_INVALID');
  const report = await call(companyOrigin, '/api/v1/external/summary', {
    headers: { authorization: 'Bearer ' + reportKey },
  });
  assert.equal(report.status, 200);
  const reportBody = await report.json();
  assert.equal(reportBody.schemaVersion, 1);
  assert.equal(reportBody.company, companyId);
  assert.ok(Array.isArray(reportBody.counts));
  const reportQuery = await call(companyOrigin, '/api/v1/external/summary?x=1', {
    headers: { authorization: 'Bearer ' + reportKey },
  });
  assert.equal(reportQuery.status, 400);
  const reportQueryBody = await reportQuery.json();
  assert.equal(reportQueryBody.code, 'INVALID_INPUT');
  assert.equal(reportQueryBody.message, '入力項目を確認してください。');
  const reportQueryAudit = await companyApp.db.prepare(
    `SELECT reason_code FROM access_events WHERE correlation_id = ?`,
  ).bind(reportQueryBody.correlationId).first();
  assert.equal(reportQueryAudit?.reason_code, 'UNDEFINED_INPUT');

  const missingIncident = '00000000-0000-4000-8000-000000000999';
  const incidentList = await call(companyOrigin, '/api/v1/external/incidents', {
    headers: { authorization: 'Bearer ' + externalKey },
  });
  assert.equal(incidentList.status, 200);
  assert.equal((await incidentList.json()).schemaVersion, 1);
  const missingIncidentResponse = await call(companyOrigin, '/api/v1/external/incidents/' + missingIncident, {
    headers: { authorization: 'Bearer ' + externalKey },
  });
  assert.equal(missingIncidentResponse.status, 404);
  const missingIncidentBody = await missingIncidentResponse.json();
  assert.equal(missingIncidentBody.code, 'NOT_FOUND');
  assert.equal(missingIncidentBody.schemaVersion, 1);
  const externalAudit = await companyApp.db.prepare(
    'SELECT actor_id,action,operation,target_id,request_targets,reason_code FROM access_events WHERE correlation_id = ?',
  ).bind(missingIncidentBody.correlationId).first();
  assert.deepEqual(externalAudit, {
    actor_id: null, action: 'external', operation: 'read.incidents',
    target_id: missingIncident, request_targets: null, reason_code: 'NOT_FOUND',
  });
  const wrongDraft = await call(companyOrigin, '/api/v1/external/catalog-items/onboarding', {
    headers: { authorization: 'Bearer ' + externalKey },
  });
  assert.equal(wrongDraft.status, 404);
  assert.equal((await wrongDraft.json()).code, 'NOT_FOUND');

  const externalEntries = ENTRYPOINTS.filter((entry) => entry.auth === 'external-key');
  for (const entry of externalEntries) {
    const response = await call(companyOrigin, concrete(entry.path), { method: entry.method, headers: { origin: companyOrigin } });
    const body = await response.json();
    assert.equal(response.status, 401, `${entry.method} ${entry.path}`);
    assert.equal(body.code, 'CLIENT_INVALID', `${entry.method} ${entry.path}`);
    assert.equal(body.schemaVersion, 1);
  }
});

test('every entrypoint path is still handled after the login and authorization checks', async () => {
  const allow = new Map([
    ['POST /api/v1/integrations/tests/{source}', '模擬連携の契約試験が結果表を書くため'],
  ]);
  for (const [key, reason] of allow) {
    const [method, ...parts] = key.split(' ');
    const path = parts.join(' ');
    assert.ok(ENTRYPOINTS.some((entry) => entry.method === method && entry.path === path), key);
    assert.ok(reason.length > 0);
  }
  const db = companyApp.db;
  const now = new Date().toISOString();
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const futureEnd = new Date(Date.now() + 172_800_000).toISOString();
  // Request fixture.
  const requestId = 'f0000000-0000-4000-8000-000000000001';
  await db.batch([
    db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
      VALUES (?, 'onboarding', 1, 'requester','manager','service-owner','manager',?,?)`).bind(requestId, now, now),
    db.prepare(`INSERT INTO catalog_submissions(request_id,content_version,answers_json,submitted_at)
      VALUES (?,1,'{}',?)`).bind(requestId, now),
  ]);
  // Policy fixture.
  const policyId = '40000000-0000-4000-8000-000000000001';
  const policyBody = '第一条 テスト\n';
  const policyBytes = Buffer.from(policyBody);
  const policyResponse = await call(companyOrigin, '/api/v1/policies', {
    cookie: companyAdmin, method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
    body: {
      code: 'STALE-1', edition: '第1版', title: 'テスト規程', owner: '総務',
      effective: '2026-01-01', classification: 'internal', audience: 'company',
      reviewer: 'agent', ai: false, external: false, reply: false,
      filename: 'reg.txt', bytes: policyBytes.toString('base64'),
    },
  });
  assert.equal(policyResponse.status, 200, await policyResponse.clone().text());
  const createdPolicy = await policyResponse.json();
  assert.ok(createdPolicy.targetId);
  const approvedPolicy = await call(companyOrigin, `/api/v1/policies/${createdPolicy.targetId}/decision`, {
    cookie: companyAgent, method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { outcome: 'approved', reason: '', sha256: sha256(policyBytes), bodySha256: sha256(policyBody) },
  });
  assert.equal(approvedPolicy.status, 200, await approvedPolicy.clone().text());
  // Incident proposal fixture.
  const proposalId = '50000000-0000-4000-8000-000000000001';
  await db.batch([
    db.prepare(`INSERT INTO surf_incident_proposals
      (id,source,external_ref,group_id,client_id,correlation_id,initial_hash,input_hash,version,state,created_at,updated_at,expires_at)
      VALUES (?, 'monitor','stale-proposal','helpdesk','monitor',?,'h','h',1,'pending',?,?,?)`)
      .bind(proposalId, randomUUID(), now, now, Date.now() + 86_400_000),
    db.prepare(`INSERT INTO surf_proposal_payloads SELECT ?, '{"title":"stale"}'`).bind(proposalId),
  ]);
  // Asset, contract, change, work job, attachment and other fixtures through the API.
  const assetResponse = await call(companyOrigin, '/api/v1/assets', {
    cookie: companyAdmin, method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { assetTag: 'STALE-ASSET-1', name: 'stale', category: 'device', status: 'in_stock', groupId: 'helpdesk' },
  });
  assert.equal(assetResponse.status, 201, await assetResponse.clone().text());
  const assetId = (await db.prepare("SELECT id FROM assets WHERE asset_tag='STALE-ASSET-1'").first()).id;
  const contractResponse = await call(companyOrigin, `/api/v1/assets/${assetId}/contracts`, {
    cookie: companyAdmin, method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { kind: 'warranty', name: 'warranty', contact: 'ベンダー', expiresOn: '2027-01-01' },
  });
  assert.equal(contractResponse.status, 201, await contractResponse.clone().text());
  const contractId = (await contractResponse.json()).contract.id;
  const changeResponse = await call(companyOrigin, '/api/v1/changes', {
    cookie: companyAdmin, method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: {
      title: 'stale change', purpose: 'test', impact: 'test', risk: 'low',
      implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
      plannedStart: future, plannedEnd: futureEnd, ticketId: TICKET, assetIds: [assetId],
      ownerId: 'agent', approverId: 'manager', reviewerId: 'service-owner',
      reason: 'fixture',
    },
  });
  assert.equal(changeResponse.status, 201, await changeResponse.clone().text());
  const changeId = (await changeResponse.json()).targetId;
  const jobResponse = await call(companyOrigin, `/api/v1/tickets/${TICKET}/work-jobs`, {
    cookie: companyAdmin, method: 'POST',
    body: { kind: 'local_notice', summary: 'stale job', payload: {} },
    headers: { 'idempotency-key': randomUUID() },
  });
  assert.equal(jobResponse.status, 201, await jobResponse.clone().text());
  const jobId = (await jobResponse.json()).job.id;
  // Attachment on the seed ticket and on the request fixture.
  const upload = async (base) => {
    const key = randomUUID();
    const response = await call(companyOrigin, `/api/v1/${base}/attachments?filename=a.txt&visibility=public`, {
      method: 'POST', cookie: companyAdmin,
      rawBody: 'hello', headers: { 'content-type': 'text/plain', 'idempotency-key': key },
    });
    assert.equal(response.status, 201, await response.clone().text());
    return key;
  };
  const ticketAttachment = await upload(`tickets/${TICKET}`);
  const requestAttachment = await upload(`requests/${requestId}`);
  // Remaining small fixtures.
  await db.batch([
    db.prepare(`INSERT INTO surf_incidents(ticket_id,state,since,matrix,impact,urgency)
      VALUES (?, 'open', ?, '{}', 2, 2)`).bind(TICKET, now),
    db.prepare(`INSERT INTO article_drafts
      (id,article_id,author_id,source_ticket_id,reviewer_id,base_version,version,status,title,category,body,visibility,
       department,review_note,submitted_at,reviewed_at,created_at,updated_at,policy_links)
      VALUES (?,?, 'admin',NULL,'agent',0,1,'draft','stale draft','IT','body','company',NULL,NULL,NULL,NULL,?,?, '[]')`)
      .bind(UUID, ARTICLE, now, now),
    db.prepare(`INSERT INTO reply_templates
      (id,scope,owner_id,group_id,title,body,next_status,article_id,article_version,created_by,created_at,updated_by,updated_at)
      VALUES (?,'global',NULL,NULL,'stale','body',NULL,NULL,NULL,'admin',?,'admin',?)`).bind(UUID, now, now),
    db.prepare(`INSERT INTO outages
      (id,title,symptoms,workaround,status,published,group_id,category,started_at,created_by,version,created_at,updated_at)
      VALUES (?, 'stale outage','','', 'investigating',0,'helpdesk','network',?,'admin',1,?,?)`).bind(UUID, now, now, now),
    db.prepare(`INSERT INTO ticket_schedules
      (id,name,kind,title,description,category,ticket_kind,impact,urgency,group_id,assignee_id,requester_id,
       frequency,every,weekdays,month_day,month_week,month_weekday,at_time,starts_on,skip_if_open,source,lead_days,
       active,last_run_at,created_by,version,created_at,updated_at,next_run_at)
      VALUES (?, 'stale schedule','recurring','stale','','other','request',2,2,'helpdesk',NULL,'admin',
       'daily',1,NULL,NULL,NULL,NULL,'09:00','2026-01-01',1,NULL,NULL,0,NULL,'admin',1,?,?,NULL)`)
      .bind(UUID, now, now),
    db.prepare(`INSERT INTO restore_reports
      (id,backup_id,label,status,generated_at,restored_at,source_created_at,format_version,schema_version,target_path,
       manifest_sha256,payload_sha256,source_tree_sha256,summary_json,counts_json,attachments_json,acl_json,
       search_json,history_json,checks_json,report_json,created_at)
      VALUES (?,'backup','stale','verified',?,?,?,1,1,'/tmp',?,?,?,'{}','{}','{}','{}','{}','{}','[]','{}',?)`)
      .bind(UUID, now, now, now, 'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), now),
    db.prepare(`INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?,'admin','{}',?,?)`).bind('stale-event:' + UUID, TICKET, 'stale:' + UUID, now),
    db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?, 'email','requester','佐藤 美咲','requester@example.test','s','b','ticket',?,'label',?,'delivered',0,?,?,?)`)
      .bind(UUID, 'stale-event:' + UUID, TICKET, 'stale-msg:' + UUID, now, now, now),
  ]);
  const absenceResponse = await call(companyOrigin, '/api/v1/absences', {
    cookie: companyAdmin, method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { userId: 'agent', standInId: 'platform-agent', startsAt: future, endsAt: futureEnd, handover: false },
  });
  assert.equal(absenceResponse.status, 201, await absenceResponse.clone().text());
  const absenceId = (await absenceResponse.json()).targetId;
  const reviewResponse = await call(companyOrigin, '/api/v1/governance/reviews', {
    cookie: companyAdmin, method: 'POST', headers: { 'idempotency-key': randomUUID() },
    body: { title: 'stale review', periodFrom: '2026-01-01T00:00:00.000Z', periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent' },
  });
  assert.equal(reviewResponse.status, 201, await reviewResponse.clone().text());
  const reviewId = (await reviewResponse.json()).review.id;
  const licenseId = (await db.prepare('SELECT id FROM saas_licenses ORDER BY id LIMIT 1').first()).id;
  const idsByType = {
    ticket: TICKET, request: requestId, policy: createdPolicy.targetId, proposal: proposalId,
    asset: assetId, contract: contractId, change: changeId, job: jobId, absence: absenceId,
    review: reviewId, license: licenseId, attachmentTicket: ticketAttachment,
    attachmentRequest: requestAttachment,
  };
  const concreteRow = (entry) => {
    let path = entry.path.replaceAll('{anyId}', entry.path.includes('/auditors/') ? '{directory}' : '{uuid}');
    if (path.startsWith('/api/v1/request-drafts/{uuid}')) {
      path = path.replace('{uuid}', requestDraftId);
    } else if (path.startsWith('/api/v1/incident-proposals/{uuid}')) {
      path = path.replace('{uuid}', idsByType.proposal);
    } else if (path.startsWith('/api/v1/policies/{uuid}')) {
      path = path.replace('{uuid}', idsByType.policy);
    } else if (path.startsWith('/api/v1/requests/{uuid}/attachments/{uuid}')) {
      path = path.replace('{uuid}', idsByType.request).replace('{uuid}', idsByType.attachmentRequest);
    } else if (path.startsWith('/api/v1/requests/{uuid}/attachments')) {
      path = path.replace('{uuid}', idsByType.request);
    } else if (path.startsWith('/api/v1/requests/{uuid}')) {
      path = path.replace('{uuid}', idsByType.request);
    } else if (path.startsWith('/api/v1/tickets/{uuid}/attachments/{uuid}')) {
      path = path.replace('{uuid}', idsByType.ticket).replace('{uuid}', idsByType.attachmentTicket);
    } else if (path.startsWith('/api/v1/tickets/{uuid}')) {
      path = path.replace('{uuid}', idsByType.ticket);
    } else if (path.startsWith('/api/v1/articles/{uuid}')) {
      path = path.replace('{uuid}', ARTICLE);
    } else if (path.startsWith('/api/v1/desk/articles/{uuid}')) {
      path = path.replace('{uuid}', ARTICLE);
    } else if (path.startsWith('/api/v1/support-proposals/{safeId}')) {
      path = path.replace('{safeId}', 'support:' + TICKET);
    } else if (path.startsWith('/api/v1/assets/{uuid}/contracts/{uuid}')) {
      path = path.replace('{uuid}', idsByType.asset).replace('{uuid}', idsByType.contract);
    } else if (path.startsWith('/api/v1/assets/{uuid}')) {
      path = path.replace('{uuid}', idsByType.asset);
    } else if (path.startsWith('/api/v1/changes/{uuid}')) {
      path = path.replace('{uuid}', idsByType.change);
    } else if (path.startsWith('/api/v1/work-jobs/{uuid}')) {
      path = path.replace('{uuid}', idsByType.job);
    } else if (path.startsWith('/api/v1/absences/{uuid}')) {
      path = path.replace('{uuid}', idsByType.absence);
    } else if (path.startsWith('/api/v1/governance/reviews/{uuid}')) {
      path = path.replace('{uuid}', idsByType.review);
    } else if (path.startsWith('/api/v1/restore-reports/{uuid}')) {
      path = path.replace('{uuid}', UUID);
    } else if (path.startsWith('/api/v1/licenses/{uuid36}')) {
      path = path.replaceAll('{uuid36}', idsByType.license);
    } else if (path.startsWith('/api/v1/outages/{uuid36}')) {
      path = path.replaceAll('{uuid36}', UUID);
    } else if (path.startsWith('/api/v1/reply-templates/{uuid36}')) {
      path = path.replaceAll('{uuid36}', UUID);
    } else if (path.startsWith('/api/v1/deliveries/events/{eventId}/retry')) {
      path = path.replace('{eventId}', 'stale-event:' + UUID);
    } else if (path.startsWith('/api/v1/deliveries/{uuid}')) {
      path = path.replace('{uuid}', UUID);
    } else if (path.startsWith('/api/v1/schedules/{uuid}')) {
      path = path.replace('{uuid}', UUID);
    } else if (path.startsWith('/api/v1/groups/{directory}')) {
      path = path.replace('{directory}', 'helpdesk');
    } else if (path.startsWith('/api/v1/departments/{directory}')) {
      path = path.replace('{directory}', 'dept-hq');
    } else if (path.startsWith('/api/v1/oncall/{directory}')) {
      path = path.replace('{directory}', 'helpdesk');
    }
    return concrete(path);
  };
  const checkEntries = (app, origin, cookie, filter, fixedOnly = false) => {
    const requests = [];
    for (const entry of ENTRYPOINTS.filter(filter)) {
      if (fixedOnly && entry.path.includes('{')) continue;
      if (allow.has(`${entry.method} ${entry.path}`)) continue;
      const path = concreteRow(entry);
      const isRead = entry.method === 'GET' || entry.method === 'HEAD';
      const method = entry.method;
      const headers = { origin };
      if (method !== 'GET' && method !== 'HEAD') {
        headers['content-type'] = 'application/json';
      }
      if (path.includes('/attachments') && method === 'POST') headers['idempotency-key'] = randomUUID();
      requests.push({ entry, path, method, headers, isRead });
    }
    return requests;
  };
  // Company environment: session entries except dev-only integrations.
  const companyEntries = checkEntries(companyApp, companyOrigin, companyAdmin, (entry) => entry.auth === 'session'
    && !entry.path.startsWith('/api/v1/integrations'), false);
  const staleFailures = [];
  for (const request of companyEntries) {
    if (request.entry.path === '/api/v1/restore-reports') {
      // The trailing slash form accepted by restoreReportRoute must still work.
      const slash = await call(companyOrigin, '/api/v1/restore-reports/', { cookie: companyAdmin });
      assert.equal(slash.status, 200, 'GET /api/v1/restore-reports/');
    }
    if (request.entry.path === '/api/v1/local/logout' || request.entry.path === '/api/v1/auth/sso/logout') continue;
    const reviewEntry = request.entry.method === 'POST'
      && (request.entry.path === '/api/v1/desk/article-drafts/{uuid}/review'
        || request.entry.path === '/api/v1/desk/article-reviews/{uuid}');
    const cookie = request.entry.path.startsWith('/api/v1/request-drafts') ? companyRequester
      : reviewEntry ? companyAgent
        : request.entry.path === '/api/v1/local/logout' ? await login(companyOrigin, 'admin') : companyAdmin;
    const options = {
      cookie, method: request.method, headers: request.headers,
      ...(request.method === 'GET' || request.method === 'HEAD' ? {} : { rawBody: '{' }),
    };
    const requestPath = request.entry.path === '/api/v1/catalog-designer/{item}/diff'
      ? request.path + '?from=1&to=1' : request.path;
    const response = await call(companyOrigin, requestPath, options);
    const body = await bodyOf(response);
    // The malformed body is intended to stop writes before they happen.
    if (response.status === 404 && body && body.code === 'NOT_FOUND' && body.message === '対象を表示できません。') {
      staleFailures.push(`${request.entry.method} ${request.entry.path} -> ${response.status} ${JSON.stringify(body)}`);
    }
  }
  // Logout routes need a valid session and are checked last on disposable sessions.
  for (const path of ['/api/v1/local/logout', '/api/v1/auth/sso/logout']) {
    const cookie = await login(companyOrigin, 'admin');
    const response = await call(companyOrigin, path, { method: 'POST', cookie, headers: { origin: companyOrigin, 'content-type': 'application/json' }, rawBody: '{}' });
    assert.equal(response.status, 200, path);
  }
  // Dev-only integration entries (session auth) are checked on the dev app.
  const devNow = new Date().toISOString();
  await devApp.db.batch([
    devApp.db.prepare(`INSERT OR IGNORE INTO delivery_events
      (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?,'admin','{}',?,?)`)
      .bind('stale-dev-event:' + UUID, TICKET, 'stale-dev:' + UUID, devNow),
    devApp.db.prepare(`INSERT OR IGNORE INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?,'email','requester','佐藤 美咲','requester@example.test','s','b','ticket',?,'label',?,'delivered',0,?,?,?)`)
      .bind(UUID, 'stale-dev-event:' + UUID, TICKET, 'stale-dev-msg:' + UUID, devNow, devNow, devNow),
  ]);
  const integrationEntries = checkEntries(devApp, devOrigin, devAdmin, (entry) => entry.auth === 'session'
    && entry.path.startsWith('/api/v1/integrations'), false);
  for (const request of integrationEntries) {
    const options = {
      cookie: devAdmin, method: request.method, headers: request.headers,
      ...(request.method === 'GET' || request.method === 'HEAD' ? {} : { rawBody: '{' }),
    };
    const response = await call(devOrigin, request.path, options);
    const body = await bodyOf(response);
    if (response.status === 404 && body && body.code === 'NOT_FOUND' && body.message === '対象を表示できません。') {
      staleFailures.push(`${request.entry.method} ${request.entry.path} -> ${response.status} ${JSON.stringify(body)}`);
    }
  }
  assert.deepEqual(staleFailures, []);
  assert.ok(companyEntries.length > 300);
});

test('missing HTTP entrypoints are blocked before business handlers', async () => {
  const original = await readFile(new URL('../src/entrypoints.ts', import.meta.url), 'utf8');
  const removed = [
    ['GET', '/api/v1/home'],
    ['POST', '/api/v1/tickets'],
    ['POST', '/api/v1/local/login'],
    ['GET', '/api/v1/local/accounts'],
    ['POST', '/api/v1/integrations/{chatSource}/events'],
    ['POST', '/api/v1/integrations/idp/exchange'],
    ['GET', '/api/v1/auth/sso/status'],
    ['GET', '/api/v1/scim/v2/ServiceProviderConfig'],
    ['GET', '/api/v1/external/summary'],
    ['GET', '/api/v1/external/incidents'],
    ['GET', '/api/v1/external/incident-proposals'],
    ['GET', '/api/v1/incident-proposals'],
    ['GET', '/api/v1/external/request-drafts'],
    ['GET', '/api/v1/request-drafts'],
    ['GET', '/api/v1/external/catalog-items/{item}'],
    ['GET', '/api/v1/scim/v2/Users'],
  ];
  let modified = original;
  for (const [method, path] of removed) {
    const escaped = `  e('${method}', '${path}', '`;
    const at = modified.indexOf(escaped);
    assert.ok(at >= 0, `entry not found in source: ${method} ${path}`);
    const end = modified.indexOf('\n', at);
    modified = modified.slice(0, at) + modified.slice(end + 1);
  }
  const temp = await mkdtemp(join(tmpdir(), 'surf-entrypoints-inject-'));
  const workerPath = join(temp, 'worker.mjs');
  try {
    await build({
      entryPoints: [join(root, 'src/index.ts')],
      bundle: true, platform: 'browser', format: 'esm', target: 'es2023',
      outfile: workerPath, logLevel: 'silent',
      plugins: [{
        name: 'remove-entrypoints',
        setup(b) {
          b.onLoad({ filter: /entrypoints\.ts$/ }, () => ({ contents: modified, loader: 'ts' }));
        },
      }],
    });
    const app = await start({
      company: {
        ...companyConfig,
        oidc: {
          provider: 'okta', issuer: oidcStub.issuer, clientId: 'client-1',
          subjectClaim: 'sub', scopes: ['openid', 'profile', 'email'],
          requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60,
          disableLocalLogin: false,
        },
      },
      modules: [{ type: 'ESModule', path: workerPath }], modulesRoot: temp,
    });
    const dev = await start({
      modules: [{ type: 'ESModule', path: workerPath }], modulesRoot: temp,
    });
    try {
      const origin = app.url.origin;
      const unassociatedOrigin = dev.url.origin;
      // Insert a session directly so the removed login route is not needed to test other branches.
      const token = crypto.randomUUID() + '.' + crypto.randomUUID();
      const tokenHash = sha256(token);
      await app.db.prepare('INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,unixepoch()+3600)')
        .bind(tokenHash, 'admin').run();
      const admin = 'surf_session_alpha=' + token;
      const home = await call(origin, '/api/v1/home', { cookie: admin });
      assert.equal(home.status, 404);
      assert.equal((await home.json()).code, 'NOT_FOUND');
      const ticketBefore = await app.db.prepare('SELECT count(*) AS n FROM tickets').first('n');
      const create = await call(origin, '/api/v1/tickets', { method: 'POST', cookie: admin, body: {} });
      assert.equal(create.status, 404);
      assert.equal((await create.json()).code, 'NOT_FOUND');
      const ticketAfter = await app.db.prepare('SELECT count(*) AS n FROM tickets').first('n');
      assert.equal(ticketAfter, ticketBefore);
      const loginRemoved = await call(origin, '/api/v1/local/login', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ persona: 'admin' }),
      });
      assert.equal(loginRemoved.status, 401);
      assert.equal((await loginRemoved.json()).code, 'AUTH_REQUIRED');
      const oidcStatus = await call(origin, '/api/v1/auth/sso/status');
      assert.equal(oidcStatus.status, 404);
      assert.equal((await oidcStatus.json()).code, 'NOT_FOUND');
      for (const path of ['/api/v1/incident-proposals', '/api/v1/request-drafts']) {
        const response = await call(origin, path, { cookie: admin });
        assert.equal(response.status, 404, path);
        assert.equal((await response.json()).code, 'NOT_FOUND', path);
      }

      // No-company launch proves these fixed-path gates rather than the company gate.
      const localAccounts = await call(unassociatedOrigin, '/api/v1/local/accounts');
      assert.equal(localAccounts.status, 401);
      assert.equal((await localAccounts.json()).code, 'AUTH_REQUIRED');
      const idpBefore = await dev.db.prepare('SELECT count(*) AS n FROM integration_idp_sessions').first('n');
      const idpExchange = await call(unassociatedOrigin, '/api/v1/integrations/idp/exchange', {
        method: 'POST', originValue: unassociatedOrigin, body: {},
      });
      assert.equal(idpExchange.status, 401);
      assert.equal((await idpExchange.json()).code, 'AUTH_REQUIRED');
      assert.equal(await dev.db.prepare('SELECT count(*) AS n FROM integration_idp_sessions').first('n'), idpBefore);
      const chatRemoved = await call(unassociatedOrigin, '/api/v1/integrations/slack/events', {
        method: 'POST', originValue: unassociatedOrigin, body: {},
      });
      assert.equal(chatRemoved.status, 401);
      assert.equal((await chatRemoved.json()).code, 'AUTH_REQUIRED');

      // OIDC/chat origin and company gate checks are not reached for a route absent from the list.
      const scimMissing = await fetch(origin + '/api/v1/scim/v2/ServiceProviderConfig', {
        headers: { authorization: 'Bearer ' + scimKey },
      });
      assert.equal(scimMissing.status, 404);
      assert.ok((await scimMissing.json()).schemas.includes('urn:ietf:params:scim:api:messages:2.0:Error'));
      const scimMethod = await fetch(origin + '/api/v1/scim/v2/Users', {
        headers: { authorization: 'Bearer ' + scimKey },
      });
      assert.equal(scimMethod.status, 405);
      assert.ok((await scimMethod.json()).schemas.includes('urn:ietf:params:scim:api:messages:2.0:Error'));
      const summary = await fetch(origin + '/api/v1/external/summary', {
        headers: { authorization: 'Bearer ' + reportKey },
      });
      assert.equal(summary.status, 403);
      assert.equal((await summary.json()).code, 'FORBIDDEN');
      for (const path of [
        '/api/v1/external/incidents',
        '/api/v1/external/incident-proposals',
        '/api/v1/external/request-drafts',
        '/api/v1/external/catalog-items/trial-laptop',
      ]) {
        const response = await fetch(origin + path, {
          headers: { authorization: 'Bearer ' + externalKey },
        });
        assert.equal(response.status, 404, path);
        assert.equal((await response.json()).code, 'NOT_FOUND', path);
      }
    } finally {
      await app.mf.dispose();
      await dev.mf.dispose();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('unknown paths and wrong methods keep the pre-change responses and audit rows', async () => {
  const expected = [
    {
      method: 'GET', path: '/api/v1/no-such-route', status: 401, code: 'AUTH_REQUIRED',
      audit: { actor_id: null, action: 'unknown', operation: 'read.unknown', target_id: null, request_targets: null, reason_code: 'AUTH_REQUIRED' },
    },
    {
      method: 'GET', path: '/api/v1/no-such-route', cookie: devAdmin, status: 404, code: 'NOT_FOUND',
      audit: { actor_id: 'admin', action: 'unknown', operation: 'read.unknown', target_id: null, request_targets: null, reason_code: 'NOT_FOUND' },
    },
    {
      method: 'PUT', path: '/api/v1/me', cookie: devAdmin, status: 404, code: 'NOT_FOUND',
      audit: { actor_id: 'admin', action: 'me', operation: 'update', target_id: null, request_targets: null, reason_code: 'NOT_FOUND' },
    },
    {
      method: 'POST', path: '/api/v1/tickets', originValue: 'http://evil.example', status: 403, code: 'ORIGIN_DENIED',
      audit: { actor_id: null, action: 'tickets', operation: 'create', target_id: null, request_targets: null, reason_code: 'ORIGIN_DENIED' },
    },
    {
      method: 'POST', path: '/api/v1/no-such-route', originValue: 'http://evil.example', status: 403, code: 'ORIGIN_DENIED',
      audit: { actor_id: null, action: 'unknown', operation: 'submit.unknown', target_id: null, request_targets: null, reason_code: 'ORIGIN_DENIED' },
    },
    {
      method: 'POST', path: '/api/v1/no-such-route', cookie: devAdmin, status: 404, code: 'NOT_FOUND',
      audit: { actor_id: 'admin', action: 'unknown', operation: 'submit.unknown', target_id: null, request_targets: null, reason_code: 'NOT_FOUND' },
    },
    {
      method: 'DELETE', path: '/api/v1/tickets', cookie: devAdmin, status: 404, code: 'NOT_FOUND',
      audit: { actor_id: 'admin', action: 'tickets', operation: 'delete', target_id: null, request_targets: null, reason_code: 'NOT_FOUND' },
    },
  ];
  for (const item of expected) {
    const response = await call(devOrigin, item.path, {
      method: item.method, cookie: item.cookie, originValue: item.originValue, body: item.method === 'GET' ? undefined : {},
    });
    const body = await response.json();
    assert.equal(response.status, item.status, `${item.method} ${item.path}`);
    assert.equal(body.code, item.code);
    if (item.status === 401) assert.equal(body.message, 'サインインが必要です。');
    if (item.status === 403) assert.equal(body.message, '同じオリジンから送信してください。');
    const audit = await devApp.db.prepare(
      'SELECT actor_id,action,operation,target_id,request_targets,reason_code FROM access_events WHERE correlation_id = ?',
    ).bind(body.correlationId).first();
    assert.deepEqual(audit, item.audit, `${item.method} ${item.path} audit`);
  }
});

test('auditor writes, company gates and unready persistence keep rejection responses', async () => {
  // Company 404s for a mismatched entry, a search on the entry, and dev-only integrations.
  for (const path of ['/company/beta', '/company/alpha?next=1', '/api/v1/integrations']) {
    const response = await call(companyOrigin, path);
    assert.equal(response.status, 404, path);
    assert.equal((await response.json()).code, 'NOT_FOUND', path);
  }

  // An auditor session may read but is refused before the business handler writes.
  const devPlatform = await login(devOrigin, 'platform-agent');
  const grantEvent = randomUUID();
  const at = new Date();
  await devApp.db.batch([
    devApp.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      grantEvent, 'admin', randomUUID(), 'governance.auditor_grant', 'platform-agent',
      'a'.repeat(64), randomUUID(), at.toISOString()),
    devApp.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
      randomUUID(), 'platform-agent', 'admin', at.toISOString(),
      new Date(Date.now() + 3_600_000).toISOString(),
      '1970-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', '入口試験', grantEvent,
      at.toISOString()),
  ]);
  const beforeTickets = await devApp.db.prepare('SELECT count(*) AS n FROM tickets').first('n');
  const auditorRead = await call(devOrigin, '/api/v1/tickets', { cookie: devPlatform });
  assert.equal(auditorRead.status, 200);
  const auditorWrite = await call(devOrigin, '/api/v1/tickets', {
    cookie: devPlatform, method: 'POST', body: {},
  });
  const auditorBody = await auditorWrite.json();
  assert.equal(auditorWrite.status, 403);
  assert.equal(auditorBody.code, 'AUDITOR_READ_ONLY');
  assert.equal(await devApp.db.prepare('SELECT count(*) AS n FROM tickets').first('n'), beforeTickets);
  const auditorAudit = await devApp.db.prepare(
    'SELECT actor_id,action,operation,target_id,request_targets,reason_code FROM access_events WHERE correlation_id = ?',
  ).bind(auditorBody.correlationId).first();
  assert.deepEqual(auditorAudit, {
    actor_id: 'platform-agent', action: 'tickets', operation: 'create',
    target_id: null, request_targets: null, reason_code: 'AUDITOR_READ_ONLY',
  });

  // A persistent unscoped database with company/recovery state is not ready to serve.
  const dir = await mkdtemp(join(tmpdir(), 'surf-company-not-ready-'));
  let unready;
  try {
    unready = await start({ persist: dir });
    await unready.db.prepare('CREATE TABLE surf_restore_pending(x)').run();
    const response = await call(unready.url.origin, '/api/v1/me');
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: 'COMPANY_NOT_READY' });
  } finally {
    await unready?.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('findEntrypoint validates every path type and edge case', () => {
  const hit = (method, path) => findEntrypoint(method, path);
  assert.equal(hit('GET', `/api/v1/tickets/${UUID}`)?.path, '/api/v1/tickets/{uuid}');
  assert.equal(hit('GET', '/api/v1/tickets/' + UUID.toUpperCase()), undefined);
  assert.equal(hit('GET', '/api/v1/tickets/not-a-uuid'), undefined);
  assert.equal(hit('GET', `/api/v1/users/${VALUES.directory}`)?.path, '/api/v1/users/{directory}');
  assert.equal(hit('GET', '/api/v1/users/%61gent'), undefined);
  assert.equal(hit('GET', `/api/v1/users/${'a'.repeat(81)}`), undefined);
  assert.equal(hit('GET', '/api/v1/catalog/onboarding')?.path, '/api/v1/catalog/{item}');
  assert.equal(hit('GET', '/api/v1/catalog/A'), undefined);
  assert.equal(hit('GET', '/api/v1/catalog/' + 'a'.repeat(41)), undefined);
  assert.equal(hit('PATCH', '/api/v1/integrations/connections/okta')?.path, '/api/v1/integrations/connections/{source}');
  assert.equal(hit('PATCH', '/api/v1/integrations/connections/unknown'), undefined);
  assert.equal(hit('POST', '/api/v1/integrations/slack/events')?.path, '/api/v1/integrations/{chatSource}/events');
  assert.equal(hit('POST', '/api/v1/integrations/email/events'), undefined);
  assert.equal(hit('GET', '/api/v1/sla/routes/network')?.path, '/api/v1/sla/routes/{category}');
  assert.equal(hit('GET', '/api/v1/sla/routes/unknown'), undefined);
  assert.equal(hit('GET', `/api/v1/policies/${UUID}/clauses/12`)?.path, '/api/v1/policies/{uuid}/clauses/{clause}');
  assert.equal(hit('GET', `/api/v1/policies/${UUID}/clauses/0`), undefined);
  assert.equal(hit('PATCH', '/api/v1/sla/policies/1')?.path, '/api/v1/sla/policies/{slaPolicy}');
  assert.equal(hit('PATCH', '/api/v1/sla/policies/0'), undefined);
  assert.equal(hit('PATCH', '/api/v1/sla/policies/1000'), undefined);
  assert.equal(hit('GET', `/api/v1/reply-templates/${UUID}`)?.path, '/api/v1/reply-templates/{uuid36}');
  assert.equal(hit('GET', `/api/v1/reply-templates/${UUID.toUpperCase()}`), undefined);
  assert.equal(hit('GET', `/api/v1/catalog-designer/onboarding/revisions/1`)?.path, '/api/v1/catalog-designer/{item}/revisions/{number}');
  assert.equal(hit('GET', '/api/v1/catalog-designer/onboarding/revisions/abc'), undefined);
  assert.equal(hit('GET', '/api/v1/desk/articles/' + ARTICLE + '/versions/1')?.path, '/api/v1/desk/articles/{anyId}/versions/{anyId}');
  assert.equal(hit('GET', '/company/alpha')?.path, '/company/{company}');
  assert.equal(hit('GET', '/company/Alpha'), undefined);
  assert.equal(hit('POST', `/api/v1/support-proposals/support:${UUID}/adopt`)?.path, '/api/v1/support-proposals/{safeId}/adopt');
  assert.equal(hit('POST', '/api/v1/support-proposals/bad!id/adopt'), undefined);
  assert.equal(hit('POST', `/api/v1/deliveries/events/incident-guidance:${UUID}/retry`)?.path, '/api/v1/deliveries/events/{eventId}/retry');
  assert.equal(hit('POST', '/api/v1/deliveries/events/bad!id/retry'), undefined);
  assert.equal(hit('GET', '/api/v1/scim/v2/Users/abc')?.path, '/api/v1/scim/v2/Users/{scim}');
  assert.equal(hit('GET', '/api/v1/scim/v2/Users/'), undefined);
  assert.equal(hit('GET', '/api/v1/scim/v2/ResourceTypes/foo/bar')?.path, '/api/v1/scim/v2/ResourceTypes/{scimRest}');
  assert.equal(hit('GET', '/policy-ocr/foo/bar')?.path, '/policy-ocr/{rest}');
  assert.equal(hit('GET', '/app.js')?.path, '/{staticFile}');
  assert.equal(hit('GET', '/nested/file.css')?.path, '/{staticFile}');
  assert.equal(hit('GET', '/nested/file.txt'), undefined);
  assert.equal(hit('GET', '/app.js/'), undefined);
  assert.equal(hit('GET', '/api/v1/restore-reports/')?.path, '/api/v1/restore-reports');
  assert.equal(hit('GET', '/api/v1/governance/')?.path, '/api/v1/governance');
  assert.equal(hit('GET', '/api/v1/restore-reports//'), undefined);
  assert.equal(hit('GET', '/api/v1/tickets//replies'), undefined);
  assert.equal(hit('GET', '/api/v1//tickets'), undefined);
  assert.equal(hit('GET', '/api/v1/tickets/'), undefined);
  assert.equal(hit('HEAD', '/')?.method, 'HEAD');
  assert.equal(hit('HEAD', '/app.js')?.method, 'HEAD');
  assert.equal(hit('HEAD', '/api/v1/me'), undefined);
  assert.equal(hit('OPTIONS', '/api/v1/me'), undefined);
  assert.equal(hit('GET', '/api/v1/' + 'a'.repeat(5000)), undefined);
  assert.equal(hit('get', '/api/v1/me'), undefined);
  // Every placeholder type in the fixed inventory has valid and invalid cases.
  const placeholders = new Set();
  for (const entry of ENTRYPOINTS) {
    for (const match of entry.path.matchAll(/\{([^}]+)\}/g)) placeholders.add(match[1]);
  }
  assert.deepEqual([...placeholders].sort(), [
    'anyId', 'category', 'chatSource', 'clause', 'company', 'directory', 'eventId', 'item', 'number',
    'rest', 'safeId', 'scim', 'scimRest', 'slaPolicy', 'source', 'staticFile', 'uuid', 'uuid36',
  ]);
  assert.equal(hit('GET', '/api/v1/sla/routes/account')?.path, '/api/v1/sla/routes/{category}');
  assert.equal(hit('GET', '/api/v1/sla/routes/other')?.path, '/api/v1/sla/routes/{category}');
  assert.equal(hit('GET', '/api/v1/sla/routes/other/'), undefined);
  assert.equal(hit('GET', '/api/v1/policies/' + UUID + '/clauses/123456')?.path,
    '/api/v1/policies/{uuid}/clauses/{clause}');
  assert.equal(hit('GET', '/api/v1/policies/' + UUID + '/clauses/1234567'), undefined);
  assert.equal(hit('PATCH', '/api/v1/sla/policies/999')?.path, '/api/v1/sla/policies/{slaPolicy}');
  assert.equal(hit('GET', '/api/v1/reply-templates/' + UUID.slice(1)), undefined);
  assert.equal(hit('GET', '/api/v1/catalog-designer/onboarding/revisions/-12')?.path,
    '/api/v1/catalog-designer/{item}/revisions/{number}');
  assert.equal(hit('GET', '/api/v1/catalog-designer/onboarding/revisions/1.5'), undefined);
  assert.equal(hit('GET', '/company/a-b')?.path, '/company/{company}');
  assert.equal(hit('GET', '/company/a'), undefined);
  assert.equal(hit('POST', '/api/v1/support-proposals/' + 'a'.repeat(81) + '/adopt'), undefined);
  assert.equal(hit('POST', '/api/v1/support-proposals/-bad/adopt'), undefined);
  assert.equal(hit('POST', '/api/v1/deliveries/events/' + 'a'.repeat(255) + '/retry')?.path,
    '/api/v1/deliveries/events/{eventId}/retry');
  assert.equal(hit('POST', '/api/v1/deliveries/events/' + 'a'.repeat(256) + '/retry'), undefined);
  assert.equal(hit('POST', '/api/v1/deliveries/events/-bad/retry'), undefined);
  assert.equal(hit('POST', '/api/v1/integrations/teams/events')?.path, '/api/v1/integrations/{chatSource}/events');
  assert.equal(hit('PATCH', '/api/v1/integrations/connections/entra')?.path,
    '/api/v1/integrations/connections/{source}');
  assert.equal(hit('PATCH', '/api/v1/integrations/connections/slack/extra'), undefined);
  assert.equal(hit('GET', '/api/v1/scim/v2/Users/a/b'), undefined);
  assert.equal(hit('GET', '/api/v1/scim/v2/Schemas/foo/bar')?.path, '/api/v1/scim/v2/Schemas/{scimRest}');
  assert.equal(hit('GET', '/api/v1/scim/v2/Users/a%2Fb')?.path, '/api/v1/scim/v2/Users/{scim}');
  assert.equal(hit('GET', '/policy-ocr')?.path, undefined);
  assert.equal(hit('HEAD', '/policy-ocr/x')?.method, 'HEAD');
  assert.equal(hit('GET', '/a/b/c.svg')?.path, '/{staticFile}');
  assert.equal(hit('GET', '/a/b/c'), undefined);
  assert.equal(hit('GET', null), undefined);
  assert.equal(hit(null, '/'), undefined);
  assert.equal(hit('GET', ''), undefined);
  assert.equal(hit('GET', '/api/v1/me?x=1'), undefined);

  // Trailing slashes are accepted only on the routes whose handlers allow them.
  const trailing = [
    ['GET', '/api/v1/asset-review/', '/api/v1/asset-review'],
    ['GET', '/api/v1/notification-preferences/', '/api/v1/notification-preferences'],
    ['PATCH', '/api/v1/me/notification-preferences/', '/api/v1/me/notification-preferences'],
    ['POST', `/api/v1/support-proposals/support:${UUID}/adopt/`, '/api/v1/support-proposals/{safeId}/adopt'],
    ['GET', '/api/v1/work-jobs/', '/api/v1/work-jobs'],
    ['GET', `/api/v1/work-jobs/${UUID}/`, '/api/v1/work-jobs/{uuid}'],
    ['GET', `/api/v1/tickets/${UUID}/support-proposals/`, '/api/v1/tickets/{uuid}/support-proposals'],
    ['GET', `/api/v1/tickets/${UUID}/work-jobs/`, '/api/v1/tickets/{uuid}/work-jobs'],
    ['GET', '/api/v1/integrations/', '/api/v1/integrations'],
    ['GET', '/api/v1/deliveries/', '/api/v1/deliveries'],
    ['GET', '/api/v1/deliveries/' + UUID + '/', '/api/v1/deliveries/{uuid}'],
    ['GET', '/api/v1/governance/status/', '/api/v1/governance/status'],
  ];
  for (const [method, path, expected] of trailing) {
    assert.equal(hit(method, path)?.path, expected, `${method} ${path}`);
  }
  for (const [method, path] of [
    ['GET', '/api/v1/users/agent/'], ['GET', '/api/v1/me/'], ['GET', '/api/v1/policies/'],
    ['GET', '/api/v1/asset-review/mine/'], ['GET', '/api/v1/tickets/'],
    ['GET', `/api/v1/restore-reports/${UUID}/`],
  ]) {
    assert.equal(hit(method, path), undefined, `${method} ${path}`);
  }
  assert.equal(hasEntrypointPath('/api/v1/scim/v2/Users/x'), true);
  assert.equal(hasEntrypointPath('/api/v1/scim/v2/Users/'), false);
  assert.equal(hasEntrypointPath('/api/v1/me/'), false);
  assert.equal(hasEntrypointPath('/api/v1/' + 'a'.repeat(5000)), false);
  // Only the routes whose handler answers 400 for a malformed ID accept one.
  assert.equal(hit('GET', '/api/v1/tickets/not-a-uuid/copilot')?.path, '/api/v1/tickets/{anyId}/copilot');
  assert.equal(hit('GET', '/api/v1/tickets/not-a-uuid'), undefined);
  assert.equal(hit('POST', '/api/v1/tickets/not-a-uuid/copilot'), undefined);
  assert.equal(hit('GET', '/api/v1/tickets//copilot'), undefined);
  assert.deepEqual(ENTRYPOINTS.filter((entry) => entry.path.includes('{anyId}'))
    .map((entry) => `${entry.method} ${entry.path}`).sort(), [
    'GET /api/v1/desk/articles/{anyId}/versions/{anyId}', 'GET /api/v1/tickets/{anyId}/copilot',
    'PATCH /api/v1/schedules/{anyId}', 'POST /api/v1/absences/{anyId}/cancel',
    'POST /api/v1/governance/auditors/{anyId}/revoke', 'POST /api/v1/schedules/{anyId}/run',
    'POST /api/v1/tickets/{anyId}/work-jobs', 'POST /api/v1/work-jobs/{anyId}/execute',
  ]);
});

test('middleware pathname branches before the route lookup stay explicit', async () => {
  const index = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8');
  const startAt = index.indexOf('async fetch(');
  const until = index.indexOf('const listed = findEntrypoint', startAt);
  assert.ok(startAt >= 0 && until > startAt);
  const before = index.slice(startAt, until);
  const patterns = [];
  for (const match of before.matchAll(/url\.pathname\s*(?:===|!==)\s*'([^']+)'/g)) patterns.push(match[1]);
  for (const match of before.matchAll(/url\.pathname\.startsWith\('([^']+)'\)/g)) patterns.push(match[1] + '*');
  for (const match of before.matchAll(/([A-Za-z0-9_$]+)\.(?:test|exec)\(url\.pathname\)/g)) patterns.push(match[1]);
  const expected = ['/api/v1/*', '/policy-ocr/*', '/', '/company/', '/company/*', 'staticFile', 'scimPath',
    '/api/v1/external/summary', 'draftPath', 'proposalPath', 'externalCasePath',
    'scheduledPath', '/api/v1/scheduled/*', '/api/v1/health', '/api/v1/monitoring/status'];
  assert.deepEqual([...new Set(patterns)].sort(), [...expected].sort());
  const source = await readFile(docsPath, 'utf8');
  assert.match(source, /確かめた版: `main` の `ed7b383` にこの変更を加えた版/);
  assert.match(source, /確かめた日: 2026-12-27/);
});

// Static route-word scan: every TypeScript file under src (no module list).
// Only the inventory file itself is skipped; audit vocabulary and helper
// modules are scanned like routes, so a new path word cannot hide there.
function stripCommentsKeepingStrings(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    const quote = text[i];
    if (quote === "'" || quote === '"' || quote === '`') {
      let j = i + 1;
      out += quote;
      while (j < text.length) {
        if (text[j] === '\\') { out += text.slice(j, j + 2); j += 2; continue; }
        if (quote === '`' && text[j] === '$' && text[j + 1] === '{') {
          out += '${';
          j += 2;
          let depth = 1;
          while (j < text.length && depth) {
            if (text[j] === '{') depth += 1;
            else if (text[j] === '}') depth -= 1;
            out += text[j];
            j += 1;
          }
          continue;
        }
        if (text[j] === quote) { out += quote; j += 1; break; }
        out += text[j];
        j += 1;
      }
      i = j;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

async function collectRouteWords() {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts')) files.push(full);
    }
  }
  await walk(join(root, 'src'));
  const words = new Set();
  const primitive = new Set(['string', 'number', 'boolean', 'object', 'function',
    'undefined', 'symbol', 'bigint', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
  const add = (value) => {
    if (/^[A-Za-z][A-Za-z0-9-]*$/.test(value) && !primitive.has(value)) words.add(value);
  };
  const addPath = (value) => {
    if (value.includes('${')) return;
    for (const part of value.split('/')) {
      if (!part || part.startsWith('{') || part.startsWith(':')) continue;
      add(part.replace(/[?*].*$/, ''));
    }
  };
  const slots = /^(?:collection|id|action|detail|subaction|part|file|operation|scope|extra|segment|path)$/;
  for (const file of files) {
    const relative = file.slice(root.length);
    if (relative === 'src/entrypoints.ts') continue;
    const source = stripCommentsKeepingStrings(await readFile(file, 'utf8'));
    const routeVars = new Set();
    for (const match of source.matchAll(/(?:const|let|var)\s*\[([^\]]*)\]\s*=\s*(?:path|parts|rest)\b/g)) {
      for (const part of match[1].split(',')) {
        const name = part.trim().split(':')[0].trim();
        if (slots.test(name)) routeVars.add(name);
      }
    }
    for (const match of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:path|parts|rest)\[\d+\]/g)) {
      if (slots.test(match[1])) routeVars.add(match[1]);
    }
    for (const match of source.matchAll(/(?:export\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(([^)]*)\)/g)) {
      const params = match[1];
      if (/\bpath\s*:\s*string\[\]/.test(params)) {
        for (const name of ['id', 'action', 'detail', 'part', 'subaction', 'file', 'operation', 'scope', 'extra', 'segment']) {
          if (new RegExp(`\\b${name}\\b`).test(params)) routeVars.add(name);
        }
      }
      if (/\bpath\s*:\s*string\b(?!\[\])/.test(params)) routeVars.add('path');
      if (/\burl\s*:\s*URL/.test(params) && /\baction\s*\??\s*:/.test(params)) routeVars.add('action');
    }
    if (/(?:const|let|var)\s+path\s*=\s*url\.pathname/.test(source)) routeVars.add('path');
    // Full URL paths and public prefix literals.
    for (const match of source.matchAll(/['"`](\/(?:api\/v1|policy-ocr|company)(?:\/[^'"`]*)?)['"`]/g)) {
      addPath(match[1]);
    }
    // Route tables such as externalOperations and *ApiRoutes.
    for (const match of source.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*(?:Operations|Routes))\s*=\s*(?:Object\.freeze\()?\[([\s\S]*?)\]\s*\)?\s*;/g)) {
      for (const item of match[2].matchAll(/'([^']+)'|"([^"]+)"/g)) {
        let value = item[1] ?? item[2];
        const full = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\/\S+)$/.exec(value);
        if (full) value = full[1];
        if (value.startsWith('/')) addPath(value);
        else if (/^[a-z][a-z0-9-]*(?:\/.*)?$/.test(value) && !primitive.has(value)) addPath(value);
      }
    }
    // Branch literals for the variables extracted from path segments.
    for (const name of routeVars) {
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      const comparison = new RegExp(`(?<![.\\w$])${name}\\s*(?:===|!==)\\s*'([^']+)'`, 'g');
      for (const match of source.matchAll(comparison)) {
        if (match[1].startsWith('/')) addPath(match[1]);
        else if (!match[1].includes(' ') && !match[1].includes('\n')) add(match[1]);
      }
      const includes = new RegExp(`\\[((?:\\s*'[^']+'\\s*,?)+)\\]\\s*\\.includes\\(\\s*${name}(?:\\s*\\?\\?\\s*'')?\\s*\\)`, 'g');
      for (const match of source.matchAll(includes)) {
        for (const item of match[1].matchAll(/'([^']+)'/g)) add(item[1]);
      }
    }
    for (const match of source.matchAll(/(?:path|parts|rest)\[\d+\]\s*(?:===|!==)\s*'([^']+)'/g)) add(match[1]);
    for (const match of source.matchAll(/\[((?:\s*'[^']+'\s*,?)+)\]\s*\.includes\(\s*(?:path|parts|rest)\[\d+\]\s*\)/g)) {
      for (const item of match[1].matchAll(/'([^']+)'/g)) add(item[1]);
    }
    for (const match of source.matchAll(/url\.pathname\s*(?:===|!==)\s*'([^']+)'/g)) addPath(match[1]);
    for (const match of source.matchAll(/url\.pathname\.startsWith\(\s*'([^']+)'/g)) addPath(match[1]);
    if (/switch\s*\(\s*action\s*\)/.test(source)) {
      for (const match of source.matchAll(/case\s+'([^']+)'\s*:/g)) add(match[1]);
    }
  }
  return words;
}

test('route words in source and fixed words in entrypoint paths agree', async () => {
  const sourceWords = await collectRouteWords();
  const fixed = new Set();
  for (const entry of ENTRYPOINTS) {
    if (entry.path === '/{staticFile}') continue;
    for (const part of entry.path.split('/')) {
      if (!part || part.startsWith('{')) continue;
      fixed.add(part);
    }
  }
  // workflowRuntimeRoute retains a legacy `delegations` alias, but moduleRoute
  // mounts only `approval-delegations`; the alias is unreachable in the worker.
  const unreachableAliases = new Set(['delegations']);
  assert.equal(ENTRYPOINTS.some((entry) => entry.path.startsWith('/api/v1/delegations')), false);
  const missingFromList = [...sourceWords].filter((word) => !fixed.has(word) && !unreachableAliases.has(word)).sort();
  const missingFromSource = [...fixed].filter((word) => !sourceWords.has(word)).sort();
  assert.ok(sourceWords.size >= 200, `only ${sourceWords.size} route words collected`);
  assert.deepEqual(missingFromList, []);
  assert.deepEqual(missingFromSource, []);
});

function markdownTableUnder(markdown, headingPrefix, firstHeaderCell) {
  const lines = markdown.split('\n');
  const at = lines.findIndex((line) => line.startsWith('### ') && line.includes(headingPrefix));
  assert.ok(at >= 0, `heading not found: ${headingPrefix}`);
  let i = at + 1;
  while (i < lines.length && !lines[i].startsWith('| ' + firstHeaderCell + ' |')) {
    if (/^#{2,3} /.test(lines[i])) break;
    i += 1;
  }
  assert.ok(i < lines.length, `table not found: ${headingPrefix}`);
  const rows = [];
  i += 2;
  while (i < lines.length && lines[i].startsWith('|')) {
    rows.push(lines[i].slice(1, -1).split('|').map((cell) => cell.trim()));
    i += 1;
  }
  return rows;
}

test('MCP tools, runner routes, npm scripts and directly executable local scripts match the document', async () => {
  // MCP tools.
  const mcpSource = await readFile(new URL('../local/case-mcp.mjs', import.meta.url), 'utf8');
  const definitionsBlock = mcpSource.slice(mcpSource.indexOf('const definitions=['),
    mcpSource.indexOf('];', mcpSource.indexOf('const definitions=[')) + 2);
  const tools = [...definitionsBlock.matchAll(/name:'([A-Za-z0-9_]+)'/g)].map((match) => match[1]);
  const toolRows = markdownTableUnder(doc, 'MCP', '道具');
  assert.deepEqual(toolRows.map((row) => row[0].replace(/`/g, '')).sort(), [...new Set(tools)].sort());
  assert.ok(tools.length >= 4);

  // Runner routes.
  const runner = await readFile(new URL('../local/delivery-runner.mjs', import.meta.url), 'utf8');
  const runnerPaths = new Set();
  runnerPaths.add('/api/v1/local/login');
  for (const match of runner.matchAll(/\brun\('([^']+)'/g)) runnerPaths.add('/api/v1/' + match[1]);
  const runnerRows = markdownTableUnder(doc, '定時の処理', '呼ぶ経路');
  const documentedRunnerPaths = new Set();
  for (const row of runnerRows) {
    for (const match of row[0].matchAll(/`(POST) (\/api\/v1\/[^`]+)`/g)) documentedRunnerPaths.add(match[2]);
  }
  assert.deepEqual([...documentedRunnerPaths].sort(), [...runnerPaths].sort());

  // package.json scripts.
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const scriptRows = markdownTableUnder(doc, '保守用のコマンド', 'スクリプト');
  const documentedScripts = new Set(scriptRows.map((row) => row[0].replace(/`/g, '')));
  assert.deepEqual([...documentedScripts].sort(), Object.keys(pkg.scripts).sort());
  assert.ok(scriptRows.length >= 50);

  // Directly executable local/**/*.mjs files.
  const localFiles = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.mjs')) localFiles.push(full);
    }
  }
  await walk(join(root, 'local'));
  const texts = new Map();
  for (const file of localFiles) texts.set(file, await readFile(file, 'utf8'));
  const importers = new Map();
  const resolveLocal = (from, spec) => {
    const base = from.split('/');
    base.pop();
    for (const part of spec.split('/')) {
      if (part === '.' || part === '') continue;
      if (part === '..') base.pop(); else base.push(part);
    }
    let target = base.join('/');
    if (!target.endsWith('.mjs')) target += '.mjs';
    return target;
  };
  for (const file of localFiles) {
    for (const match of texts.get(file).matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const target = resolveLocal(file, match[1]);
      if (!importers.has(target)) importers.set(target, new Set());
      importers.get(target).add(file);
    }
  }
  const directFiles = new Set();
  for (const file of localFiles) {
    const source = texts.get(file);
    const guard = source.includes('import.meta.main')
      || /isMain\(import\.meta\.url\)/.test(source)
      || (source.includes('import.meta.url') && source.includes('process.argv[1]'));
    const exported = /^export\s/m.test(source);
    const imported = (importers.get(file)?.size ?? 0) > 0;
    if (guard || (!exported && !imported)) directFiles.add(file);
  }
  const localRows = markdownTableUnder(doc, '直接実行する', 'ファイル');
  const documentedLocal = new Set(localRows.map((row) => row[0].replace(/`/g, '')));
  const actualLocal = new Set([...directFiles].map((file) => file.slice(root.length)));
  assert.deepEqual([...documentedLocal].sort(), [...actualLocal].sort());
  assert.ok(localRows.length >= 45);
  // The criterion and the non-entry helpers it excludes are documented.
  assert.match(doc, /直接実行するファイルは、`import\.meta\.main` などの入口ガードがあるか、`export` がなく他のローカルファイルから静的に import されていないファイルとして見分けました。/);
  assert.match(doc, /`benchmark-worker\.mjs`（worker として読み込む補助）/);
  assert.equal(documentedLocal.has('local/benchmark-worker.mjs'), false);
  assert.equal(documentedLocal.has('local/runtime.mjs'), false);
  assert.match(doc, /### サーバー側で応答の後に動く処理/);
  assert.match(doc, /execution\.waitUntil\(\)/);
});
