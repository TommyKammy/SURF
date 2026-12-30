import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { signChatEvent } from '../local/chat-signature.mjs';
import { approveAssist } from '../local/assist-approval.mjs';
import { fixture } from '../local/assist-fixture.mjs';
import { publishContractors } from '../local/contractor-demo.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const now = Date.now();
const expiresAt = now + 3_600_000;
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const mk = (...parts) => parts.join('');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Markers are assembled at runtime so this test file itself never contains one.
const mJobHex = mk('a1b2c3d4', 'e5f6a7b8', 'c9d0e1f2', '3a4b5c6d', '7e8f9a0b', '1c2d3e4f', '5a6b7c8d', '9e0f1a2b');
const mMonitorHex = mk('b2c3d4e5', 'f6a7b8c9', 'd0e1f2a3', '4b5c6d7e', '8f9a0b1c', '2d3e4f5a', '6b7c8d9e', '0f1a2b3c');
const mReportHex = mk('c3d4e5f6', 'a7b8c9d0', 'e1f2a3b4', '5c6d7e8f', '9a0b1c2d', '3e4f5a6b', '7c8d9e0f', '1a2b3c4d');
const mCaseHex = mk('d4e5f6a7', 'b8c9d0e1', 'f2a3b4c5', '6d7e8f9a', '0b1c2d3e', '4f5a6b7c', '8d9e0f1a', '2b3c4d5e');
const jobToken = mk('surf_job_v1_', mJobHex);
const monitorToken = mk('surf_mon_v1_', mMonitorHex);
const caseToken = mk('surf_ext_v1_', mCaseHex);

// Secrets the application accepts or is configured with. Each entry names the
// operation that consumes it. Signed attachment download URLs are intentionally
// handed to authorized users; they contain an HMAC signature derived from the
// key, not the signing key itself, so they are not part of the marker scan.
const INVENTORY = [
  { name: 'Env.ATTACHMENT_SIGNING_KEY', use: '添付の署名付きURL発行とダウンロード（/api/v1/tickets/:id/attachments/:id/download）', value: mk('MkAttach', '+Sign/Key=', '9f3a7c2e5b81d4f6') },
  { name: 'Env.CHAT_SIGNING_SECRET', use: '署名付きチャットWebhookの検証（/api/v1/integrations/slack/events）', value: mk('MkChat', '-Sign/Secret=', '4d8e2a9c7f16b305') },
  { name: 'Env.OPENAI_API_KEY', use: '外部AI（OpenAIをまねた相手）への下書き依頼（https://api.openai.com/v1/chat/completions）', value: mk('MkOpenAI', '+Key/', '6b2d9f4a7c1e8305') },
  { name: 'Env.OPENCODE_GO_API_KEY', use: '外部AI（OpenCode Goをまねた相手）への下書き依頼の失敗（https://opencode.ai/inference/go/openai/v1/chat/completions）', value: mk('MkOpenCode', '+Key/', '8c4e1a7d5f2b9063') },
  { name: 'company.oidc.clientSecret', use: 'OIDCトークン取得のBasic認証（/oidc/token、相手の失敗）', value: mk('MkOidc', '+Client/Secret=', '3a9f7c2e5b81d460') },
  { name: 'company.oktaProvisioning.apiToken', use: 'Okta委託者APIのSSWS認証（/api/v1/users と /api/v1/groups、成功と相手の失敗）', value: mk('MkOkta', '+Api/Token=', '7d2b5f9a1c3e8460') },
  { name: 'company.scim.keys.raw', use: 'SCIM利用者一覧の認証（/api/v1/scim/v2/Users）', value: mk('MkScim', '+Token/', '5f1c9a3e7b2d8460') },
  { name: 'company.scheduler.keys.raw', use: '定時SLAスキャンの認証（/api/v1/scheduled/sla-alerts）', value: jobToken },
  { name: 'company.scheduler.keys.suffix', use: '定時SLAスキャンの認証の生値の一部（/api/v1/scheduled/sla-alerts）', value: mJobHex },
  { name: 'company.monitor.keys.raw', use: '監視状態照会の認証（/api/v1/monitoring/status）', value: monitorToken },
  { name: 'company.monitor.keys.suffix', use: '監視状態照会の認証の生値の一部（/api/v1/monitoring/status）', value: mMonitorHex },
  { name: 'company.reportClients.keys.raw', use: '集計サマリー照会の認証（/api/v1/external/summary）', value: mReportHex },
  { name: 'company.caseClients.keys.raw', use: '外部インシデント照会の認証（/api/v1/external/incidents）', value: caseToken },
  { name: 'company.caseClients.keys.suffix', use: '外部インシデント照会の認証の生値の一部（/api/v1/external/incidents）', value: mCaseHex },
];
const marker = (name) => INVENTORY.find((item) => item.name === name).value;
const ENV_SECRET_NAMES = ['ATTACHMENT_SIGNING_KEY', 'CHAT_SIGNING_SECRET', 'OPENAI_API_KEY', 'OPENCODE_GO_API_KEY'];

const OIDC_CLIENT_ID = 'sample-client';
const oidcForm = (value) => new URLSearchParams([['v', value]]).toString().slice(2);
const oidcBasic = Buffer.from(`${oidcForm(OIDC_CLIENT_ID)}:${oidcForm(marker('company.oidc.clientSecret'))}`).toString('base64');
const oidcHeader = `Basic ${oidcBasic}`;
const HEADER_FORMS = [
  { name: 'Auth.OIDC.Basic', value: oidcHeader },
  { name: 'Auth.OIDC.BasicCredentials', value: oidcBasic },
  { name: 'Auth.Okta.SSWS', value: `SSWS ${marker('company.oktaProvisioning.apiToken')}` },
  ...['Env.OPENAI_API_KEY', 'Env.OPENCODE_GO_API_KEY', 'company.scim.keys.raw', 'company.scheduler.keys.raw', 'company.monitor.keys.raw', 'company.reportClients.keys.raw', 'company.caseClients.keys.raw']
    .map((name) => ({ name: `Auth.Bearer.${name}`, value: `Bearer ${marker(name)}` })),
];
const ALL_MARKERS = [...HEADER_FORMS, ...INVENTORY.map((item) => ({ name: item.name, value: item.value }))];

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
  for (const item of ALL_MARKERS) {
    if (formsOf(item.value).some((form) => text.includes(form))) return item.name;
  }
  return null;
}
function scrub(text) {
  let result = String(text);
  for (const item of ALL_MARKERS) {
    for (const form of formsOf(item.value)) result = result.split(form).join(`<${item.name}>`);
  }
  return result;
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
function verifyAttachmentToken(token, secret) {
  const [body, signature] = token.split('.');
  if (!body || !signature) return false;
  const key = createHash('sha256').update(`surf-attachments-v1:${secret}`).digest();
  const expected = createHmac('sha256', key).update(body).digest('base64url');
  return signature === expected;
}

test('Env secret field inventory tracks every secret-like field', async () => {
  const source = readFileSync(join(root, 'src/identity.ts'), 'utf8');
  const block = /export interface Env \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? '';
  const fields = [...block.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\??\s*:/gm)].map((match) => match[1]);
  const secretLike = fields.filter((name) => /(?:secret|token|passw(?:or)?d|passphrase|credential|key)/i.test(name));
  assert.deepEqual(secretLike.sort(), [...ENV_SECRET_NAMES].sort());
  assert.ok(INVENTORY.length >= ENV_SECRET_NAMES.length + 8);
  assert.equal(new Set(INVENTORY.map((item) => item.name)).size, INVENTORY.length);
  for (const name of ENV_SECRET_NAMES) {
    assert.ok(INVENTORY.some((item) => item.name === `Env.${name}`), `Env.${name} が秘密の一覧にない`);
  }
  for (const item of INVENTORY) {
    assert.ok(item.use && item.use.trim().length > 0 && item.use.includes('/'), `${item.name} に使う経路がない`);
  }
});

test('combined authentication header markers are detected and redacted', () => {
  assert.equal(
    Buffer.from(oidcBasic, 'base64').toString('latin1'),
    `${oidcForm(OIDC_CLIENT_ID)}:${oidcForm(marker('company.oidc.clientSecret'))}`,
  );
  for (const item of HEADER_FORMS) {
    const sample = `before ${item.value} after`;
    assert.equal(leakedName(sample), item.name, `${item.name} を見つけられない`);
    const cleaned = scrub(sample);
    assert.ok(!cleaned.includes(item.value), `${item.name} を伏せ字にできない`);
    assert.equal(leakedName(cleaned), null, `${item.name} の伏せ字が残る`);
  }
});

const CHILD_SCRIPT = `
import { start } from ${JSON.stringify(pathToFileURL(join(root, 'local/runtime.mjs')).href)};

const state = {
  markers: null, mode: null, issuer: null, clientId: null, baseUrl: null,
  oktaFail: false, oktaUsers: new Map(), oktaCounter: 0,
  evidence: { openai: false, opencode: false, oidc: false, oktaSuccess: false, oktaFailure: false },
};
let app = null;

function form(value) {
  return new URLSearchParams([['v', value]]).toString().slice(2);
}
function oktaFind(key) {
  for (const user of state.oktaUsers.values()) {
    if (user.id === key || user.login === key || user.email === key) return user;
  }
  return null;
}
async function devOutbound(request) {
  const url = new URL(request.url);
  const auth = request.headers.get('authorization') || '';
  if (url.hostname === 'api.openai.com') {
    if (auth !== 'Bearer ' + state.markers.openai) return new Response(null, { status: 401 });
    state.evidence.openai = true;
    const body = await request.json();
    const input = JSON.parse(body.messages[1].content);
    const articles = input.articles || [];
    const value = articles.length
      ? { action: 'answer', articleId: articles[0].id, groupId: null, draft: '依存関係を復元してからビルドを再実行してください。', reason: '記事の手順で解決できます。' }
      : { action: 'clarify', articleId: null, groupId: null, draft: '追加の情報を確認してください。', reason: '確認が必要です。' };
    return Response.json({
      model: body.model,
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }],
    });
  }
  if (url.hostname === 'opencode.ai') {
    if (auth !== 'Bearer ' + state.markers.opencode) return new Response(null, { status: 401 });
    state.evidence.opencode = true;
    return new Response('partner error ' + state.markers.opencode, { status: 500 });
  }
  return new Response(null, { status: 500 });
}
async function companyOutbound(request) {
  const url = new URL(request.url);
  const auth = request.headers.get('authorization') || '';
  const issuerUrl = new URL(state.issuer);
  if (url.origin === issuerUrl.origin) {
    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return Response.json({
        issuer: state.issuer,
        authorization_endpoint: state.issuer + '/authorize',
        token_endpoint: state.issuer + '/token',
        jwks_uri: state.issuer + '/jwks',
      });
    }
    if (url.pathname === '/oidc/token') {
      const expected = 'Basic ' + Buffer.from(form(state.clientId) + ':' + form(state.markers.oidc)).toString('base64');
      if (auth === expected) state.evidence.oidc = true;
      return new Response(null, { status: 500 });
    }
    return new Response(null, { status: 500 });
  }
  if (url.origin === new URL(state.baseUrl).origin) {
    if (auth !== 'SSWS ' + state.markers.okta) return new Response(null, { status: 401 });
    if (state.oktaFail) {
      state.evidence.oktaFailure = true;
      return new Response(null, { status: 500 });
    }
    state.evidence.oktaSuccess = true;
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (request.method === 'POST' && parts.length === 3 && parts[2] === 'users') {
      const body = await request.json();
      const profile = body.profile || {};
      const id = 'okta-user-' + (++state.oktaCounter);
      const activate = url.searchParams.get('activate') === 'true';
      const user = { id, status: activate ? 'ACTIVE' : 'STAGED', login: profile.login, email: profile.email, profile, groups: new Set() };
      state.oktaUsers.set(id, user);
      return Response.json({ id, status: user.status, profile }, { status: 201 });
    }
    if (request.method === 'GET' && parts.length === 5 && parts[2] === 'users' && parts[4] === 'groups') {
      const user = oktaFind(parts[3]);
      if (!user) return Response.json({ errorCode: 'E0000007' }, { status: 404 });
      return Response.json([...user.groups].map((id) => ({ id })));
    }
    if ((request.method === 'PUT' || request.method === 'DELETE') && parts.length === 6 && parts[2] === 'groups' && parts[4] === 'users') {
      const user = oktaFind(parts[5]);
      if (!user) return Response.json({ errorCode: 'E0000007' }, { status: 404 });
      if (request.method === 'PUT') user.groups.add(parts[3]);
      else user.groups.delete(parts[3]);
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && parts.length === 6 && parts[2] === 'users' && parts[4] === 'lifecycle' && parts[5] === 'deactivate') {
      const user = oktaFind(parts[3]);
      if (!user) return Response.json({ errorCode: 'E0000007' }, { status: 404 });
      user.status = 'DEPROVISIONED';
      return new Response(null, { status: 200 });
    }
    if (request.method === 'GET' && parts.length === 4 && parts[2] === 'users') {
      const user = oktaFind(parts[3]);
      if (!user) return Response.json({ errorCode: 'E0000007' }, { status: 404 });
      return Response.json({ id: user.id, status: user.status, profile: user.profile });
    }
    return Response.json({ errorCode: 'E0000002' }, { status: 404 });
  }
  return new Response(null, { status: 500 });
}
async function outbound(request) {
  if (state.mode === 'dev') return devOutbound(request);
  return companyOutbound(request);
}
function reply(message, value, sent) {
  const payload = { ...value, requestId: message.requestId };
  if (sent) process.send(payload, undefined, undefined, sent);
  else process.send(payload);
}
process.on('message', async (message) => {
  try {
    if (message.type === 'init') {
      state.markers = message.markers;
      state.mode = message.mode;
      state.issuer = message.issuer;
      state.clientId = message.clientId;
      state.baseUrl = message.baseUrl;
      if (state.mode === 'dev') process.env.SURF_ATTACHMENT_SIGNING_KEY = state.markers.attachment;
      app = await start({ ...message.options, environment: 'development', outboundService: outbound });
      reply(message, { type: 'ready', origin: app.url.origin });
    } else if (message.type === 'evidence') {
      reply(message, { type: 'evidence', evidence: state.evidence });
    } else if (message.type === 'setOktaFail') {
      state.oktaFail = Boolean(message.value);
      reply(message, { type: 'ok', value: true });
    } else if (message.type === 'createFailureTrigger') {
      await app.db.prepare("CREATE TRIGGER sample_secret_failure BEFORE INSERT ON tickets BEGIN SELECT RAISE(ABORT,'sample'); END").run();
      reply(message, { type: 'ok', value: true });
    } else if (message.type === 'dropFailureTrigger') {
      await app.db.prepare('DROP TRIGGER sample_secret_failure').run();
      reply(message, { type: 'ok', value: true });
    } else if (message.type === 'tables') {
      const found = await app.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all();
      const tables = [];
      for (const row of found.results || []) {
        const name = String(row.name).replaceAll('"', '""');
        const rows = await app.db.prepare('SELECT * FROM "' + name + '"').all();
        tables.push({ name: row.name, rows: rows.results || [] });
      }
      reply(message, { type: 'tables', tables });
    } else if (message.type === 'dispose') {
      if (app) await app.mf.dispose();
      reply(message, { type: 'bye' }, () => {
        process.removeAllListeners('message');
        if (process.connected) process.disconnect();
      });
    }
  } catch {
    if (message.type === 'init') {
      process.exitCode = 1;
      reply(message, { type: 'error' }, () => {
        process.removeAllListeners('message');
        if (process.connected) process.disconnect();
      });
    } else {
      reply(message, { type: 'error' });
    }
  }
});
process.stdout.write('child-output-probe' + String.fromCharCode(10));
process.stderr.write('child-error-probe' + String.fromCharCode(10));
process.send({ type: 'boot' });
`;

function waitForEvent(promise, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ timedOut: true });
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ timedOut: false, error });
      },
    );
  });
}

function startChild(mode, payload) {
  const scriptDir = mkdtempSync(join(tmpdir(), 'surf-secret-child-'));
  const scriptPath = join(scriptDir, 'server.mjs');
  writeFileSync(scriptPath, CHILD_SCRIPT);
  const child = spawn(process.execPath, [scriptPath], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(Buffer.from(chunk)));
  child.stderr.on('data', (chunk) => stderr.push(Buffer.from(chunk)));
  const pending = new Map();
  let nextId = 0;
  let ready = false;
  let exited = false;
  let exitInfo = null;
  let origin = null;
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const closePromise = new Promise((resolve) => child.once('close', (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
    if (!ready) rejectReady(new Error('server process exited before ready'));
    for (const resolver of pending.values()) resolver({ type: 'error' });
    pending.clear();
    resolve(exitInfo);
  }));
  child.once('error', () => { if (!ready) rejectReady(new Error('server process failed to start')); });
  child.on('message', (message) => {
    if (message?.type === 'boot') { ready = true; resolveReady(); return; }
    if (message?.requestId !== undefined) {
      const resolver = pending.get(message.requestId);
      if (resolver) { pending.delete(message.requestId); resolver(message); }
    }
  });
  function request(message) {
    if (exited) return Promise.reject(new Error('server process already exited'));
    const requestId = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(requestId, (reply) => {
        if (!reply || reply.type === 'error') reject(new Error(`server request failed: ${message.type}`));
        else resolve(reply);
      });
      try { child.send({ ...message, requestId }); }
      catch { pending.delete(requestId); reject(new Error('server process could not be reached')); }
    });
  }
  const api = {
    get origin() { return origin; },
    get stdout() { return Buffer.concat(stdout).toString('utf8'); },
    get stderr() { return Buffer.concat(stderr).toString('utf8'); },
    async start() {
      await readyPromise;
      const result = await request({ type: 'init', ...payload });
      origin = result.origin;
      return api;
    },
    request,
    async dispose() {
      const issues = [];
      try {
        if (exited) {
          issues.push('child exited before dispose request');
        } else {
          const response = await waitForEvent(request({ type: 'dispose' }), 5000);
          const normal = !response.timedOut && !response.error;
          if (response.timedOut) issues.push('dispose response timed out');
          else if (response.error) issues.push(`dispose failed: ${response.error.message}`);
          if (normal) {
            const closed = await waitForEvent(closePromise, 5000);
            if (closed.timedOut) {
              issues.push('child did not exit naturally after dispose response');
              try { child.kill('SIGKILL'); } catch { /* already gone */ }
              const killed = await waitForEvent(closePromise, 5000);
              if (killed.timedOut) issues.push('child did not close after forced termination');
            }
          } else {
            if (!exited) {
              try { child.kill('SIGKILL'); } catch { /* already gone */ }
            }
            const closed = await waitForEvent(closePromise, 5000);
            if (closed.timedOut) issues.push('child did not close after failed dispose');
          }
        }
        if (!exitInfo) {
          const late = await waitForEvent(closePromise, 5000);
          if (late.timedOut) issues.push('child exit status was not observed');
        }
        if (exitInfo) {
          if (exitInfo.signal) issues.push(`child terminated by signal ${exitInfo.signal}`);
          else if (exitInfo.code !== 0) issues.push(`child exited with code ${exitInfo.code}`);
        }
      } finally {
        try { rmSync(scriptDir, { recursive: true, force: true }); }
        catch (error) { issues.push(`temp directory cleanup failed: ${error.message}`); }
      }
      if (issues.length) throw new Error(issues.join('; '));
    },
  };
  return api;
}

test('server responses, logs, public files and audit tables never expose secrets', { timeout: 120_000 }, async () => {
  const surfaces = [];
  const apps = [];
  const used = new Set();
  const failures = [];
  const keyDir = mkdtempSync(join(tmpdir(), 'surf-secret-exposure-'));
  for (const [file, name] of [
    ['scheduler.key', 'company.scheduler.keys.raw'],
    ['monitor.key', 'company.monitor.keys.raw'],
    ['report.key', 'company.reportClients.keys.raw'],
    ['case.key', 'company.caseClients.keys.raw'],
    ['scim.key', 'company.scim.keys.raw'],
  ]) writeFileSync(join(keyDir, file), marker(name), { mode: 0o600 });
  const keyFromFile = (file) => readFileSync(join(keyDir, file), 'utf8');
  let dev;
  let company;
  let failure = null;

  function markUsed(...names) {
    for (const name of names) used.add(name);
  }
  async function send(label, url, init) {
    const response = await fetch(url, init);
    const headers = [...response.headers].map(([key, value]) => `${key}: ${value}`).join('\n');
    const cookies = response.headers.getSetCookie?.() ?? [];
    const text = await response.text();
    surfaces.push({ name: label, text: `${response.status}\n${headers}\n${cookies.join('\n')}\n${text}` });
    return { response, text, cookies };
  }
  function expectStatus(result, expected, label) {
    if (result.response.status !== expected) {
      throw new Error(`${label}: status ${result.response.status} (expected ${expected})`);
    }
  }
  function parseJson(result, label) {
    try { return JSON.parse(result.text); }
    catch { throw new Error(`${label}: response was not JSON`); }
  }
  function apiFor(origin, cookies) {
    async function api(who, path, body, method = body === undefined ? 'GET' : 'POST', key = crypto.randomUUID()) {
      const headers = { origin };
      if (cookies[who]) headers.cookie = cookies[who];
      if (method !== 'GET' && method !== 'HEAD') headers['idempotency-key'] = key;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const result = await send(`api ${who} ${method} ${path}`, origin + '/api/v1/' + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!result.response.ok) throw new Error(`api ${who} ${method} ${path}: status ${result.response.status}`);
      return parseJson(result, `api ${who} ${method} ${path}`);
    }
    return api;
  }
  async function login(origin, persona) {
    const result = await send(`login ${persona}`, origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona }),
    });
    expectStatus(result, 200, `login ${persona}`);
    const cookie = result.response.headers.get('set-cookie')?.split(';')[0];
    if (!cookie) throw new Error(`login ${persona}: cookie was not issued`);
    return cookie;
  }

  try {
    const devMarkers = {
      attachment: marker('Env.ATTACHMENT_SIGNING_KEY'),
      chat: marker('Env.CHAT_SIGNING_SECRET'),
      openai: marker('Env.OPENAI_API_KEY'),
      opencode: marker('Env.OPENCODE_GO_API_KEY'),
    };
    dev = startChild('dev', {
      markers: devMarkers,
      mode: 'dev',
      options: {
        chatSigningSecret: devMarkers.chat,
        assist: { enabled: true, openai: devMarkers.openai, 'opencode-go': devMarkers.opencode },
      },
    });
    apps.push(['dev', dev]);
    await dev.start();
    const devOrigin = dev.origin;
    const devCookies = {};
    for (const persona of ['admin', 'requester', 'agent']) devCookies[persona] = await login(devOrigin, persona);
    const devApi = apiFor(devOrigin, devCookies);

    expectStatus(await send('dev me', devOrigin + '/api/v1/me', { headers: { cookie: devCookies.admin } }), 200, 'dev me');
    expectStatus(await send('dev static', devOrigin + '/app.js'), 200, 'dev static');
    expectStatus(await send('dev health', devOrigin + '/api/v1/health'), 200, 'dev health');
    expectStatus(await send('dev providers', devOrigin + '/api/v1/assist/providers', { headers: { cookie: devCookies.admin } }), 200, 'dev providers');
    expectStatus(await send('dev no login', devOrigin + '/api/v1/me'), 401, 'dev no login');
    expectStatus(await send('dev broken json', devOrigin + '/api/v1/tickets', {
      method: 'POST', headers: { origin: devOrigin, cookie: devCookies.requester, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: '{"title":',
    }), 400, 'dev broken json');
    expectStatus(await send('dev undefined field', devOrigin + '/api/v1/tickets', {
      method: 'POST', headers: { origin: devOrigin, cookie: devCookies.requester, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ title: 'x', description: 'y', category: 'other', impact: 1, urgency: 1, unexpected: true }),
    }), 400, 'dev undefined field');
    expectStatus(await send('dev missing path', devOrigin + '/api/v1/no-such-path', { headers: { cookie: devCookies.admin } }), 404, 'dev missing path');
    expectStatus(await send('dev missing path anonymous', devOrigin + '/api/v1/no-such-path'), 401, 'dev missing path anonymous');
    expectStatus(await send('dev wrong key', devOrigin + '/api/v1/monitoring/status', {
      headers: { authorization: 'Bearer ' + mk('wrong-monitor-', '00000000') },
    }), 404, 'dev wrong key');

    await dev.request({ type: 'createFailureTrigger' });
    expectStatus(await send('dev processing error', devOrigin + '/api/v1/tickets', {
      method: 'POST', headers: { origin: devOrigin, cookie: devCookies.requester, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ title: 'failure', description: 'failure', category: 'other', impact: 1, urgency: 1 }),
    }), 500, 'dev processing error');
    await dev.request({ type: 'dropFailureTrigger' });

    // Chat signing uses the configured secret and accepts only a valid signature.
    const chatRaw = JSON.stringify({ type: 'url_verification', challenge: 'sample-challenge' });
    const chat = await send('chat signed event', devOrigin + '/api/v1/integrations/slack/events', {
      method: 'POST', headers: { 'content-type': 'application/json', ...signChatEvent(marker('Env.CHAT_SIGNING_SECRET'), 'slack', chatRaw) },
      body: chatRaw,
    });
    expectStatus(chat, 200, 'chat signed event');
    if (parseJson(chat, 'chat signed event').challenge !== 'sample-challenge') {
      throw new Error('chat signed event: challenge did not match');
    }
    markUsed('Env.CHAT_SIGNING_SECRET');
    const chatBad = await send('chat wrong signature', devOrigin + '/api/v1/integrations/slack/events', {
      method: 'POST', headers: { 'content-type': 'application/json', ...signChatEvent(mk('wrong-chat-', '00000000'), 'slack', chatRaw) },
      body: chatRaw,
    });
    expectStatus(chatBad, 401, 'chat wrong signature');

    // Attachment signing uses the attachment signing key.
    const seededTicket = 'c0000000-0000-4000-8000-000000000001';
    const uploaded = await send('attachment upload', devOrigin + `/api/v1/tickets/${seededTicket}/attachments?filename=note.txt&visibility=public`, {
      method: 'POST',
      headers: { origin: devOrigin, cookie: devCookies.admin, 'content-type': 'text/plain', 'idempotency-key': crypto.randomUUID() },
      body: 'attachment sample body',
    });
    expectStatus(uploaded, 201, 'attachment upload');
    const attachmentId = parseJson(uploaded, 'attachment upload').attachment?.id;
    if (typeof attachmentId !== 'string') throw new Error('attachment upload: attachment id missing');
    const signed = await send('attachment sign', devOrigin + `/api/v1/tickets/${seededTicket}/attachments/${attachmentId}/download`, {
      method: 'POST', headers: { origin: devOrigin, cookie: devCookies.admin, 'idempotency-key': crypto.randomUUID() },
    });
    expectStatus(signed, 200, 'attachment sign');
    const downloadUrl = parseJson(signed, 'attachment sign').download?.url;
    if (typeof downloadUrl !== 'string' || !downloadUrl.includes('token=')) {
      throw new Error('attachment sign: download URL missing');
    }
    const token = new URL(downloadUrl, devOrigin).searchParams.get('token') || '';
    if (!verifyAttachmentToken(token, marker('Env.ATTACHMENT_SIGNING_KEY'))) {
      throw new Error('attachment sign: token was not signed with the configured key');
    }
    const downloaded = await send('attachment download', new URL(downloadUrl, devOrigin).href, { headers: { cookie: devCookies.admin } });
    expectStatus(downloaded, 200, 'attachment download');
    markUsed('Env.ATTACHMENT_SIGNING_KEY');

    // External AI calls use both provider keys through a simulated partner.
    const [article] = fixture.articles;
    await devApi('admin', 'articles', {
      title: article.title, body: article.body, category: 'IT/開発', visibility: 'company', publication: 'publish',
    });
    await approveAssist(devApi, 'openai', ['draft']);
    await approveAssist(devApi, 'opencode-go', ['draft']);
    const incident = {
      kind: fixture.kind, category: fixture.category, impact: 1, urgency: 1,
      title: fixture.title, description: fixture.description,
    };
    async function waitAssist(api, id) {
      for (let i = 0; i < 300; i += 1) {
        const data = await api('agent', 'tickets/' + id + '/assist');
        if (data.status !== 'pending' && data.routingNote !== 'pending') return data;
        await wait(20);
      }
      throw new Error('assist did not settle');
    }
    for (const provider of ['openai', 'opencode-go']) {
      const created = await devApi('requester', 'tickets', { ...incident, externalAssist: [provider] });
      await waitAssist(devApi, created.targetId);
      await devApi('agent', 'tickets/' + created.targetId + '/assist', { provider });
    }
    const devEvidence = (await dev.request({ type: 'evidence' })).evidence;
    if (devEvidence.openai) markUsed('Env.OPENAI_API_KEY');
    if (devEvidence.opencode) markUsed('Env.OPENCODE_GO_API_KEY');
    if (!devEvidence.openai || !devEvidence.opencode) failures.push('外部AIの秘密が使われた記録がない');

    const issuer = 'http://127.0.0.1:41092/oidc';
    const baseUrl = 'http://127.0.0.1:41093';
    const companyMarkers = {
      oidc: marker('company.oidc.clientSecret'),
      okta: marker('company.oktaProvisioning.apiToken'),
    };
    company = startChild('company', {
      markers: companyMarkers,
      mode: 'company',
      issuer,
      clientId: OIDC_CLIENT_ID,
      baseUrl,
      options: {
        company: {
          id: 'alpha', mode: 'demo', approvers: ['manager'], managerAlternates: [],
          oidc: {
            provider: 'okta', issuer, clientId: OIDC_CLIENT_ID, clientSecret: companyMarkers.oidc,
            subjectClaim: 'sub', scopes: ['openid', 'profile', 'email'],
            requireMfa: false, requireVerifiedEmail: false, clockSkewSeconds: 60, disableLocalLogin: false,
          },
          oktaProvisioning: {
            baseUrl, apiToken: companyMarkers.okta,
            contractorGroupId: '00g-sample', loginDomain: 'contractors.example.test',
            activateOnCreate: true, timeoutMs: 1000,
          },
          scim: {
            provider: 'okta', keys: [{ digest: sha256('alpha:' + keyFromFile('scim.key')), expiresAt }],
            perMinute: 120, linkOidc: false,
          },
          scheduler: { keys: [{ digest: sha256('alpha:' + keyFromFile('scheduler.key')), expiresAt }] },
          monitor: { keys: [{ digest: sha256('alpha:' + keyFromFile('monitor.key')), expiresAt }] },
          reportClients: [{
            company: 'alpha', id: 'report', perMinute: 10,
            digest: sha256('alpha:' + keyFromFile('report.key')), expiresAt,
          }],
          caseClients: [{
            grant: {
              company: 'alpha', client: 'case-client', source: 'monitor', purpose: 'monitoring',
              enabled: true, mode: 'machine', coverage: 'group', groups: ['helpdesk'],
              scopes: ['incident.read'], expiresAt,
            },
            perMinute: 10,
            keys: [{ digest: sha256('alpha:' + keyFromFile('case.key')), expiresAt }],
          }],
        },
      },
    });
    apps.push(['company', company]);
    await company.start();
    const companyOrigin = company.origin;
    const companyCookies = {};
    for (const persona of ['admin', 'requester', 'manager', 'platform-agent']) {
      companyCookies[persona] = await login(companyOrigin, persona);
    }
    const companyApi = apiFor(companyOrigin, companyCookies);

    const scimHeaders = { authorization: 'Bearer ' + keyFromFile('scim.key'), accept: 'application/scim+json' };
    expectStatus(await send('scim list', companyOrigin + '/api/v1/scim/v2/Users', { headers: scimHeaders }), 200, 'scim list');
    expectStatus(await send('scim wrong key', companyOrigin + '/api/v1/scim/v2/Users', {
      headers: { ...scimHeaders, authorization: 'Bearer ' + mk('wrong-scim-', 'key-000000') },
    }), 401, 'scim wrong key');
    markUsed('company.scim.keys.raw');
    expectStatus(await send('report summary', companyOrigin + '/api/v1/external/summary', {
      headers: { authorization: 'Bearer ' + keyFromFile('report.key') },
    }), 200, 'report summary');
    expectStatus(await send('report wrong key', companyOrigin + '/api/v1/external/summary', {
      headers: { authorization: 'Bearer ' + mk('0'.repeat(64)) },
    }), 401, 'report wrong key');
    markUsed('company.reportClients.keys.raw');
    expectStatus(await send('case incidents', companyOrigin + '/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + keyFromFile('case.key') },
    }), 200, 'case incidents');
    expectStatus(await send('case wrong key', companyOrigin + '/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + mk('surf_ext_v1_', '0'.repeat(64)) },
    }), 401, 'case wrong key');
    markUsed('company.caseClients.keys.raw', 'company.caseClients.keys.suffix');
    expectStatus(await send('scheduled sla', companyOrigin + '/api/v1/scheduled/sla-alerts', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + keyFromFile('scheduler.key'), 'x-surf-runner-company': 'alpha',
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({}),
    }), 200, 'scheduled sla');
    expectStatus(await send('scheduled wrong key', companyOrigin + '/api/v1/scheduled/sla-alerts', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + mk('surf_job_v1_', '0'.repeat(64)), 'x-surf-runner-company': 'alpha',
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({}),
    }), 401, 'scheduled wrong key');
    markUsed('company.scheduler.keys.raw', 'company.scheduler.keys.suffix');
    expectStatus(await send('monitor status', companyOrigin + '/api/v1/monitoring/status', {
      headers: { authorization: 'Bearer ' + keyFromFile('monitor.key'), 'x-surf-runner-company': 'alpha' },
    }), 200, 'monitor status');
    expectStatus(await send('monitor wrong key', companyOrigin + '/api/v1/monitoring/status', {
      headers: { authorization: 'Bearer ' + mk('surf_mon_v1_', '0'.repeat(64)), 'x-surf-runner-company': 'alpha' },
    }), 401, 'monitor wrong key');
    markUsed('company.monitor.keys.raw', 'company.monitor.keys.suffix');

    // OIDC token exchange sends the configured client secret.
    const sso = await send('oidc start', companyOrigin + '/api/v1/auth/sso/start', { redirect: 'manual' });
    expectStatus(sso, 302, 'oidc start');
    const location = sso.response.headers.get('location');
    if (!location) throw new Error('oidc start: redirect location missing');
    const state = new URL(location).searchParams.get('state');
    const tx = sso.cookies.find((value) => value.startsWith('surf_oidc_tx_alpha='))?.split(';')[0];
    if (!state || !tx) throw new Error('oidc start: state or transaction cookie missing');
    const callback = await send('oidc token failure',
      companyOrigin + `/api/v1/auth/sso/callback?code=sample-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: tx } });
    expectStatus(callback, 503, 'oidc token failure');

    // Contractor API token: success and simulated upstream failure.
    await publishContractors((path, body, method = 'POST') => companyApi('admin', path, body, method), { identity: true });
    async function runContractor(target) {
      const created = await companyApi('requester', 'requests', {
        itemId: 'contract-start', revision: 1,
        answers: {
          subject: 'Sato Taro', dept: '開発', supervisor: 'Synthetic',
          start: '2028-01-01', end: '2028-06-30', pesv: true, target,
        },
      });
      const requestId = created.targetId;
      await companyApi('manager', 'requests/' + requestId + '/decision', { decision: 'approve', version: 1 });
      await companyApi('platform-agent', 'requests/' + requestId + '/decision', { decision: 'approve', version: 2 });
      const detail = await companyApi('requester', 'requests/' + requestId);
      const ticketId = detail.request.ticket.id;
      const ticket = await companyApi('platform-agent', 'tickets/' + ticketId);
      const version = ticket.ticket.contractJob.version;
      await companyApi('platform-agent', 'tickets/' + ticketId + '/contract-work', { version, mode: 'execute' });
      return ticketId;
    }
    await runContractor('contractor-01');
    await company.request({ type: 'setOktaFail', value: true });
    await runContractor('contractor-02');

    expectStatus(await send('company me', companyOrigin + '/api/v1/me', { headers: { cookie: companyCookies.admin } }), 200, 'company me');
    expectStatus(await send('company missing path', companyOrigin + '/api/v1/no-such-path', { headers: { cookie: companyCookies.admin } }), 404, 'company missing path');

    const companyEvidence = (await company.request({ type: 'evidence' })).evidence;
    if (companyEvidence.oidc) markUsed('company.oidc.clientSecret');
    if (companyEvidence.oktaSuccess && companyEvidence.oktaFailure) markUsed('company.oktaProvisioning.apiToken');
    if (companyEvidence.oidc !== true) failures.push('OIDCの秘密が使われた記録がない');
    if (companyEvidence.oktaSuccess !== true || companyEvidence.oktaFailure !== true) {
      failures.push('Oktaの秘密が成功・失敗の両方で使われた記録がない');
    }
  } catch (error) {
    failure = error;
  } finally {
    for (const [label, app] of [['dev', dev], ['company', company]]) {
      if (!app) continue;
      try {
        const tables = await app.request({ type: 'tables' });
        for (const table of tables.tables ?? []) {
          surfaces.push({ name: `${label}:table:${table.name}`, text: JSON.stringify(table.rows ?? []) });
        }
      } catch { failures.push(`${label}: table inspection failed`); }
      try { await app.dispose(); } catch (error) { failures.push(`${label}: server shutdown failed (${scrub(error.message)})`); }
      if (label === 'dev' && (!app.stdout.includes('child-output-probe') || !app.stderr.includes('child-error-probe'))) {
        failures.push('dev: child stdout or stderr was not captured');
      }
      surfaces.push({ name: `${label} stdout`, text: app.stdout });
      surfaces.push({ name: `${label} stderr`, text: app.stderr });
    }
    rmSync(keyDir, { recursive: true, force: true });

    // Leak checks always run, even after an earlier assertion failed.
    for (const file of publicFiles()) {
      const name = leakedName(readFileSync(file).toString('latin1'));
      if (name) failures.push(`public/${file.slice(join(root, 'public').length + 1)} に秘密の目印（${name}）が出ている`);
    }
    for (const surface of surfaces) {
      const name = leakedName(surface.text);
      if (name) failures.push(`${surface.name} に秘密の目印（${name}）が出ている`);
    }
  }

  if (failure) failures.unshift(scrub(failure.message));
  for (const item of INVENTORY) {
    if (!used.has(item.name)) failures.push(`秘密の目印を使う処理が実行されていない（${item.name}）`);
  }
  if (failures.length) throw new Error(failures.join('\n'));
});
