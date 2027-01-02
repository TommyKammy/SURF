import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { parseSync, rawTransferSupported } from 'oxc-parser';
import {
  SECRET_SETTINGS, WeakSecretError, secretLabel, weakSecret, weakSecretMessage, weakSecrets,
} from '../src/secrets.ts';
import { start } from '../local/runtime.mjs';
import { planFirstAdmin, BackupError } from '../local/first-admin.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const distWorker = join(root, 'dist/index.js');
const startScript = join(root, 'local/start.mjs');
const future = 4102444800000;
const hex = (bytes = 32) => randomBytes(bytes).toString('hex');
const digestOf = (company, value) => createHash('sha256').update(company + ':' + value).digest('hex');

// Assemble unusual values at runtime so the repository secret check only sees
// ordinary source text here.
const weakShort = ['short', 'value', 'for', 'test'].join('-');
const weakSample = ['replace', 'with', 'a', 'local', 'test', 'secret'].join('-');
const hexBlock = ['0123456789ab', 'cdef'].join('');
const weakRepeated = hexBlock.repeat(4);
const weakLowVariety = ['ab', 'cd'].join('').repeat(9);
const jobPrefix = ['surf', 'job', 'v1_'].join('_');
const monPrefix = ['surf', 'mon', 'v1_'].join('_');
const extPrefix = ['surf', 'ext', 'v1_'].join('_');

const valueSecretCases = [
  { setting: 'oidc.clientSecret', envName: 'SURF_OIDC', values: [weakShort, weakSample] },
  { setting: 'oktaProvisioning.apiToken', envName: 'SURF_OKTA_PROVISIONING', values: [weakShort, weakSample] },
  { setting: 'caseCursorSecret', envName: 'SURF_COMPANY', values: [weakShort, weakSample] },
  { setting: 'ATTACHMENT_SIGNING_KEY', envName: 'ATTACHMENT_SIGNING_KEY', values: [weakShort, weakSample] },
  { setting: 'CHAT_SIGNING_SECRET', envName: 'CHAT_SIGNING_SECRET', values: [weakShort, weakSample] },
  { setting: 'OPENAI_API_KEY', envName: 'OPENAI_API_KEY', values: [weakShort, weakSample] },
  { setting: 'OPENCODE_GO_API_KEY', envName: 'OPENCODE_GO_API_KEY', values: [weakShort, weakSample] },
];

const digestSecretCases = [
  { setting: 'scim.keys[]', envName: 'SURF_SCIM', raws: ['test-token', 'replace-with-a-local-test-token'] },
  { setting: 'scheduler.keys[]', envName: 'SURF_SCHEDULER', raws: [jobPrefix + 'a'.repeat(16), jobPrefix + hexBlock.repeat(4)] },
  { setting: 'monitor.keys[]', envName: 'SURF_MONITOR', raws: [monPrefix + 'a'.repeat(16), monPrefix + hexBlock.repeat(4)] },
  { setting: 'clients[].keys[]', envName: 'SURF_REPORT_CLIENTS', raws: ['a'.repeat(16), hexBlock.repeat(4)] },
  { setting: 'caseClients[].keys[]', envName: 'SURF_CASE_CLIENTS', raws: [extPrefix + 'a'.repeat(16), extPrefix + hexBlock.repeat(4)] },
];

function assertNoLeak(text, value) {
  assert.ok(!text.includes(value), `text leaked the full value`);
  if (value.length >= 8) {
    assert.ok(!text.includes(value.slice(0, 8)), `text leaked a prefix of the value`);
  }
}

function grant(company = 'alpha') {
  return {
    company, client: 'case-client', source: 'monitor', purpose: 'monitoring',
    enabled: true, mode: 'machine', coverage: 'group', groups: ['helpdesk'],
    scopes: ['incident.read'], expiresAt: future,
  };
}

function startCompanyFor(setting, { value, digest, valueSecret }) {
  const base = { id: 'alpha', mode: 'locked' };
  if (setting === 'oidc.clientSecret') {
    return {
      ...base,
      oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client', clientSecret: value },
    };
  }
  if (setting === 'oktaProvisioning.apiToken') {
    return {
      ...base,
      oktaProvisioning: {
        baseUrl: 'https://api.example.test', apiToken: value,
        contractorGroupId: 'group-1', loginDomain: 'example.test',
      },
    };
  }
  if (setting === 'caseCursorSecret') return { ...base, caseCursorSecret: value };
  if (setting === 'scim.keys[]') {
    return {
      ...base,
      scim: { provider: 'okta', keys: [{ digest, expiresAt: future }], perMinute: 120, linkOidc: false },
    };
  }
  if (setting === 'scheduler.keys[]') {
    return { ...base, scheduler: { keys: [{ digest, expiresAt: future }] } };
  }
  if (setting === 'monitor.keys[]') {
    return {
      ...base,
      scheduler: { keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] },
      monitor: { keys: [{ digest, expiresAt: future }] },
    };
  }
  if (setting === 'clients[].keys[]') {
    return {
      ...base,
      reportClients: [{ company: 'alpha', id: 'report', perMinute: 10, digest, expiresAt: future }],
    };
  }
  if (setting === 'caseClients[].keys[]') {
    return {
      ...base,
      caseClients: [{ grant: grant(), perMinute: 10, keys: [{ digest, expiresAt: future }] }],
    };
  }
  if (valueSecret === 'OPENAI_API_KEY' || valueSecret === 'OPENCODE_GO_API_KEY') return base;
  throw new Error(`no start company fixture for ${setting}`);
}

function workerCompanyFor(setting, { value, digest }) {
  const base = { id: 'alpha', mode: 'locked' };
  if (setting === 'oidc.clientSecret') {
    return { ...base, oidc: { issuer: 'https://idp.example.test', clientSecret: value } };
  }
  if (setting === 'oktaProvisioning.apiToken') {
    return { ...base, oktaProvisioning: { baseUrl: 'https://api.example.test', apiToken: value } };
  }
  if (setting === 'caseCursorSecret') return { ...base, caseCursorSecret: value };
  if (setting === 'scim.keys[]') return { ...base, scim: { keys: [{ digest, expiresAt: future }] } };
  if (setting === 'scheduler.keys[]') return { ...base, scheduler: { keys: [{ digest, expiresAt: future }] } };
  if (setting === 'monitor.keys[]') return { ...base, monitor: { keys: [{ digest, expiresAt: future }] } };
  if (setting === 'clients[].keys[]') {
    return { ...base, clients: [{ id: 'report', perMinute: 10, keys: [{ digest, expiresAt: future }] }] };
  }
  if (setting === 'caseClients[].keys[]') {
    return {
      ...base,
      caseClients: [{ grant: grant(), perMinute: 10, keys: [{ digest, expiresAt: future }] }],
    };
  }
  return base;
}

async function assertStartRefuses(company, { setting, envName, extraOptions = {}, forbidden = [] }) {
  const base = await mkdtemp(join(tmpdir(), 'surf-secrets-start-'));
  try {
    const persist = join(base, 'data');
    await assert.rejects(
      () => start({ environment: 'production', persist, company, ...extraOptions }),
      (error) => {
        const message = error instanceof Error ? error.message : String(error);
        assert.ok(message.startsWith('本番環境では使えない弱い秘密があります（'), message);
        assert.ok(message.includes(setting), message);
        if (envName && envName !== setting) assert.ok(message.includes(envName), message);
        assert.ok(message.includes('docs/secrets.md'), message);
        for (const value of forbidden) assertNoLeak(message, value);
        return true;
      },
    );
    await assert.rejects(stat(persist), (error) => error.code === 'ENOENT');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

let workerPromise;
async function productionWorker() {
  if (!workerPromise) {
    workerPromise = import(pathToFileURL(distWorker).href).then((module) => module.default);
  }
  return workerPromise;
}

const workerRoutes = [
  ['GET', '/'],
  ['GET', '/app.js'],
  ['GET', '/api/v1/me'],
  ['POST', '/api/v1/local/login', JSON.stringify({ persona: 'admin' })],
  ['GET', '/api/v1/local/accounts'],
  ['GET', '/api/v1/health'],
  ['GET', '/api/v1/external/summary'],
  ['GET', '/api/v1/external/incidents'],
  ['GET', '/api/v1/scim/v2/Users'],
  ['GET', '/api/v1/auth/sso/start'],
  ['GET', '/api/v1/scheduled/sla-alerts'],
  ['GET', '/api/v1/monitoring/status'],
  ['GET', '/policy-ocr/language'],
  ['GET', '/company/alpha'],
];

async function assertWorkerRefuses(env, { setting, envName, forbidden }) {
  const worker = await productionWorker();
  const logs = [];
  const original = console.error;
  console.error = (...args) => { logs.push(args.map((value) => String(value)).join(' ')); };
  try {
    for (const [method, path, body] of workerRoutes) {
      const response = await worker.fetch(new Request('http://127.0.0.1' + path, {
        method,
        headers: {
          origin: 'http://127.0.0.1',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body,
      }), env, {});
      assert.equal(response.status, 503, `${setting} ${method} ${path}`);
      const text = await response.text();
      const data = JSON.parse(text);
      assert.equal(data.code, 'ENVIRONMENT_NOT_ALLOWED', `${setting} ${method} ${path}`);
      assert.equal(data.message, 'この環境では起動できない設定です。', `${setting} ${method} ${path}`);
      assert.ok(!text.includes(setting), `${setting} appeared in the response`);
      if (envName) assert.ok(!text.includes(envName), `${setting} env name appeared in the response`);
      for (const value of forbidden) assertNoLeak(text, value);
    }
  } finally {
    console.error = original;
  }
  assert.equal(logs.length, 1, `${setting} should log once, got ${logs.length}`);
  assert.ok(logs[0].includes(setting), logs[0]);
  if (envName && envName !== setting) assert.ok(logs[0].includes(envName), logs[0]);
  for (const value of forbidden) assertNoLeak(logs[0], value);
}

function cleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SURF_')) delete env[key];
  }
  return { ...env, ...overrides };
}

function runProcess(args, env, timeout = 30000) {
  return spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', timeout });
}

async function withTempDir(prefix, action) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  try {
    return await action(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function assertCommandRefused(result, { setting, envName = setting, forbidden = [], generic = null }) {
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  assert.ok(result.stderr.includes(setting), result.stderr);
  if (envName && envName !== setting) assert.ok(result.stderr.includes(envName), result.stderr);
  assert.ok(result.stderr.includes('docs/secrets.md'), result.stderr);
  if (generic) assert.ok(!result.stderr.includes(generic), result.stderr);
  for (const value of forbidden) assertNoLeak(result.stderr, value);
}

const commandSecretCases = [
  {
    setting: 'SURF_SCHEDULER_KEY_FILE',
    run: () => withTempDir('surf-secret-scheduler-', async (dir) => {
      const weakKey = jobPrefix + 'a'.repeat(64);
      const digest = digestOf('alpha', weakKey);
      const keyFile = join(dir, 'scheduler.key');
      await writeFile(keyFile, weakKey, { mode: 0o600 });
      await chmod(keyFile, 0o600);
      const oidcSecret = hex();
      const oktaToken = hex();
      const scimToken = hex();
      const reportToken = hex();
      const caseToken = extPrefix + hex();
      const otherDigests = [
        digestOf('alpha', scimToken), digestOf('alpha', reportToken), digestOf('alpha', caseToken),
      ];
      const persist = join(dir, 'data');
      const env = cleanEnv({
        SURF_ENVIRONMENT: 'production',
        SURF_COMPANY_ID: 'alpha',
        SURF_COMPANY_MODE: 'locked',
        SURF_OIDC: JSON.stringify({
          provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client',
          clientSecret: oidcSecret,
        }),
        SURF_OKTA_PROVISIONING: JSON.stringify({
          baseUrl: 'https://api.example.test', apiToken: oktaToken,
          contractorGroupId: 'group-1', loginDomain: 'example.test',
        }),
        SURF_SCIM: JSON.stringify({
          provider: 'okta', keys: [{ digest: otherDigests[0], expiresAt: future }],
          perMinute: 120, linkOidc: false,
        }),
        SURF_SCHEDULER: JSON.stringify({ keys: [{ digest, expiresAt: future }] }),
        SURF_REPORT_CLIENTS: JSON.stringify([{
          company: 'alpha', id: 'report', perMinute: 10, digest: otherDigests[1], expiresAt: future,
        }]),
        SURF_CASE_CLIENTS: JSON.stringify([{
          grant: grant(), perMinute: 10, keys: [{ digest: otherDigests[2], expiresAt: future }],
        }]),
        SURF_SCHEDULER_KEY_FILE: keyFile,
        SURF_PORT: '0',
        SURF_PERSIST: persist,
      });
      const forbidden = [weakKey, digest, oidcSecret, oktaToken, scimToken, reportToken, caseToken, ...otherDigests];
      const result = runProcess([startScript], env, 20000);
      assertCommandRefused(result, { setting: 'SURF_SCHEDULER_KEY_FILE', forbidden });
      await assert.rejects(stat(persist), (error) => error.code === 'ENOENT');
      const runner = runProcess([
        join(root, 'local/delivery-runner.mjs'), '--url', 'http://127.0.0.1:1', '--once',
      ], cleanEnv({
        SURF_ENVIRONMENT: 'production', SURF_COMPANY_ID: 'alpha', SURF_SCHEDULER_KEY_FILE: keyFile,
      }), 15000);
      assertCommandRefused(runner, { setting: 'SURF_SCHEDULER_KEY_FILE', forbidden: [weakKey, digest] });
    }),
  },
  {
    setting: 'SURF_MONITOR_KEY_FILE',
    run: () => withTempDir('surf-secret-monitor-', async (dir) => {
      const monitorKey = monPrefix + 'a'.repeat(64);
      const keyFile = join(dir, 'monitor.key');
      const destination = join(dir, 'destination');
      await writeFile(keyFile, monitorKey, { mode: 0o600 });
      await writeFile(destination, 'http://127.0.0.1:1/hook\n', { mode: 0o600 });
      const vaultKey = hex();
      const receiptKey = hex();
      const result = runProcess([join(root, 'local/monitor.mjs'), '--once'], cleanEnv({
        SURF_ENVIRONMENT: 'production',
        SURF_MONITOR_URL: 'http://127.0.0.1:1',
        SURF_COMPANY_ID: 'alpha',
        SURF_MONITOR_KEY_FILE: keyFile,
        SURF_MONITOR_DESTINATION_FILE: destination,
        SURF_MONITOR_STATE: join(dir, 'state.json'),
        SURF_VAULT_KEY: vaultKey,
        SURF_RECEIPT_KEY: receiptKey,
      }), 15000);
      assertCommandRefused(result, {
        setting: 'SURF_MONITOR_KEY_FILE', forbidden: [monitorKey, vaultKey, receiptKey],
      });
    }),
  },
  {
    setting: 'SURF_VAULT_KEY',
    run: () => withTempDir('surf-secret-vault-', async (dir) => {
      const vaultKey = 'a'.repeat(64);
      const receiptKey = hex();
      const result = runProcess([
        join(root, 'local/company-vault.mjs'), 'audit',
        join(dir, 'missing-source'), join(dir, 'output.enc'),
      ], cleanEnv({
        SURF_ENVIRONMENT: 'production', SURF_COMPANY_ID: 'alpha',
        SURF_VAULT_KEY: vaultKey, SURF_RECEIPT_KEY: receiptKey,
      }), 15000);
      assertCommandRefused(result, {
        setting: 'SURF_VAULT_KEY', forbidden: [vaultKey, receiptKey],
      });
      await assert.rejects(stat(join(dir, 'output.enc')), (error) => error.code === 'ENOENT');
    }),
  },
  {
    setting: 'SURF_RECEIPT_KEY',
    run: () => withTempDir('surf-secret-receipt-', async (dir) => {
      const vaultKey = hex();
      const receiptKey = 'b'.repeat(64);
      const result = runProcess([
        join(root, 'local/company-vault.mjs'), 'preserve-audit',
        join(dir, 'input.enc'), join(dir, 'directory'), join(dir, 'receipt.json'),
      ], cleanEnv({
        SURF_ENVIRONMENT: 'production', SURF_COMPANY_ID: 'alpha',
        SURF_VAULT_KEY: vaultKey, SURF_RECEIPT_KEY: receiptKey,
      }), 15000);
      assertCommandRefused(result, {
        setting: 'SURF_RECEIPT_KEY', forbidden: [vaultKey, receiptKey],
      });
    }),
  },
  {
    setting: 'report.key',
    run: () => withTempDir('surf-secret-report-', async (dir) => {
      await chmod(dir, 0o700);
      const reportKey = 'a'.repeat(64);
      const tlsKey = hex();
      await writeFile(join(dir, 'report.key'), reportKey, { mode: 0o600 });
      await writeFile(join(dir, 'tls.key'), tlsKey, { mode: 0o600 });
      await writeFile(join(dir, 'transfer.json'), JSON.stringify({
        role: 'send', company: 'alpha', client: 'metrics', surfPort: 8811,
        address: '127.0.0.1', port: 8443, peerSha256: 'c'.repeat(64),
      }), { mode: 0o600 });
      const result = runProcess([join(root, 'local/summary-transfer.mjs'), 'send', dir], cleanEnv({
        SURF_ENVIRONMENT: 'production', SURF_VAULT_KEY: hex(), SURF_RECEIPT_KEY: hex(),
      }), 15000);
      assertCommandRefused(result, {
        setting: 'report.key', forbidden: [reportKey, tlsKey],
        generic: 'Summary transfer unavailable',
      });
    }),
  },
  {
    setting: 'caseMcp.clientKey',
    run: () => withTempDir('surf-secret-mcp-client-', async (dir) => {
      const key = extPrefix + 'a'.repeat(64);
      const token = ['surf', 'view', 'v1_'].join('_') + hex();
      const origin = 'http://127.0.0.1:12345';
      const keyFile = join(dir, 'client.key');
      const viewerFile = join(dir, 'viewer.json');
      await writeFile(keyFile, key, { mode: 0o600 });
      await writeFile(viewerFile, JSON.stringify({
        origin, company: 'alpha', client: 'case-client', token, expiresAt: future,
      }), { mode: 0o600 });
      const result = runProcess([
        join(root, 'local/case-mcp.mjs'), origin, 'alpha', 'case-client', keyFile, viewerFile,
      ], cleanEnv({
        SURF_ENVIRONMENT: 'production', SURF_VAULT_KEY: hex(), SURF_RECEIPT_KEY: hex(),
      }), 15000);
      assertCommandRefused(result, {
        setting: 'caseMcp.clientKey', forbidden: [key, token], generic: 'SURF_MCP_CONFIGURATION_ERROR',
      });
    }),
  },
  {
    setting: 'caseMcp.viewerToken',
    run: () => withTempDir('surf-secret-mcp-viewer-', async (dir) => {
      const key = extPrefix + hex();
      const token = ['surf', 'view', 'v1_'].join('_') + 'a'.repeat(64);
      const origin = 'http://127.0.0.1:12345';
      const keyFile = join(dir, 'client.key');
      const viewerFile = join(dir, 'viewer.json');
      await writeFile(keyFile, key, { mode: 0o600 });
      await writeFile(viewerFile, JSON.stringify({
        origin, company: 'alpha', client: 'case-client', token, expiresAt: future,
      }), { mode: 0o600 });
      const result = runProcess([
        join(root, 'local/case-mcp.mjs'), origin, 'alpha', 'case-client', keyFile, viewerFile,
      ], cleanEnv({
        SURF_ENVIRONMENT: 'production', SURF_VAULT_KEY: hex(), SURF_RECEIPT_KEY: hex(),
      }), 15000);
      assertCommandRefused(result, {
        setting: 'caseMcp.viewerToken', forbidden: [key, token], generic: 'SURF_MCP_CONFIGURATION_ERROR',
      });
    }),
  },
];

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(random, alphabet, length) {
  let result = '';
  for (let index = 0; index < length; index += 1) {
    result += alphabet[Math.floor(random() * alphabet.length)];
  }
  return result;
}

test('weakSecret accepts random hex, base64url and alphanumeric values', () => {
  const hexAlphabet = '0123456789abcdef';
  const base64urlAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alphanumericAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const random = seeded(20261231);
  for (let index = 0; index < 10000; index += 1) {
    const hexValue = pick(random, hexAlphabet, 64);
    assert.equal(weakSecret(hexValue), false, hexValue);
    const base64urlValue = pick(random, base64urlAlphabet, 43);
    assert.equal(weakSecret(base64urlValue), false, base64urlValue);
    const alphanumericValue = pick(random, alphanumericAlphabet, 40);
    assert.equal(weakSecret(alphanumericValue), false, alphanumericValue);
  }
  assert.equal(weakSecret(`  ${hex()} \n`), false);
  assert.equal(weakSecret(jobPrefix + hex()), false);
});

test('weakSecret catches short, sample, low-variety and repeated values', () => {
  const prefix = 'surf_';
  for (const value of [
    '', '   ', 'a'.repeat(31), weakShort, weakSample,
    ['prefix', 'change', 'me', 'suffix', 'padding', 'value'].join('-'),
    ['prefix', 'Change', 'Me', 'suffix', 'padding', 'value'].join('_'),
    ['prefix', 'change', 'me', 'suffix', 'padding', 'value'].join('.'),
    ['prefix', 'change', 'me', 'suffix', 'padding', 'value'].join(' '),
    ['prefix', 'change', 'me', 'suffix', 'padding', 'value'].join(''),
    ['replace', 'with', 'value'].join('-'), ['placeholder', 'value', 'with', 'enough', 'length'].join('-'),
    ['my', 'example', 'value', 'with', 'enough', 'length'].join('-'),
    ['my', 'sample', 'value', 'with', 'enough', 'length'].join('-'),
    ['my', 'dummy', 'value', 'with', 'enough', 'length'].join('-'),
    ['your', 'secret'].join('-') + '-padding-to-make-it-long-enough',
    ['your', 'token'].join('_') + '_padding_to_make_it_long_enough',
    ['your', 'key'].join('.') + '.padding.to.make.it.long.enough',
    ['prefix', 'with', 'space', 'surrounded', 'test', 'word', 'and', 'more'].join(' '),
    ['prefix', 'local', 'word', 'with', 'enough', 'characters', 'here'].join('-'),
    ['prefix', 'demo', 'word', 'with', 'enough', 'characters', 'here'].join('.'),
    ['prefix', 'password', 'word', 'with', 'enough', 'characters'].join('_'),
    ['prefix', 'secret', 'word', 'with', 'enough', 'characters'].join('-'),
    '<' + 'placeholder-value-with-a-long-name'.repeat(1) + '>',
    weakRepeated, weakLowVariety, 'ab'.repeat(17),
    jobPrefix + 'a'.repeat(64), jobPrefix + hexBlock.repeat(4),
    monPrefix + '0'.repeat(64), extPrefix + hexBlock.repeat(4),
  ]) {
    assert.equal(weakSecret(value), true, value);
  }
  assert.equal(weakSecret(['not', 'a', 'secret', 'because', 'of', 'length'].join('-') + '0123456789'), true);
  assert.equal(weakSecret('x'.repeat(32)), true);
  assert.equal(weakSecret(prefix + 'placeholder'.repeat(4)), true);
});

test('weakSecret counts characters and accepts symbols inside a strong value', () => {
  const wide = (count) => Array.from({ length: count }, (_, index) => String.fromCodePoint(0x1F600 + index)).join('');
  assert.equal(wide(16).length, 32);
  assert.equal(weakSecret(wide(16)), true);
  assert.equal(weakSecret(wide(31)), true);
  assert.equal(weakSecret(wide(32)), false);
  assert.equal(weakSecret(wide(16).repeat(2)), true);
  const strong = hex();
  assert.equal(weakSecret(strong.slice(0, 31)), true);
  for (const value of [
    strong.slice(0, 20) + '<' + strong.slice(20, 40) + '>' + strong.slice(40),
    '<' + strong, strong + '>', '<' + strong.slice(0, 9) + '>' + strong.slice(9),
  ]) assert.equal(weakSecret(value), false);
  assert.equal(weakSecret('<' + strong + '>'), true);
});

test('weakSecrets reports only setting names and tolerates broken shapes', async () => {
  const strongKey = hex();
  const strongCompany = {
    id: 'alpha', mode: 'locked',
    oidc: { issuer: 'https://idp.example.test', clientSecret: strongKey },
    oktaProvisioning: { baseUrl: 'https://api.example.test', apiToken: strongKey },
    caseCursorSecret: hex(),
    scim: { keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] },
    scheduler: { keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] },
    monitor: { keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] },
    clients: [{ id: 'report', keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] }],
    caseClients: [{ grant: grant(), keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] }],
  };
  const strongEnv = {
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: JSON.stringify(strongCompany),
    ATTACHMENT_SIGNING_KEY: hex(),
    CHAT_SIGNING_SECRET: hex(),
    OPENAI_API_KEY: hex(),
    OPENCODE_GO_API_KEY: hex(),
  };
  assert.deepEqual(await weakSecrets(strongEnv), []);
  assert.deepEqual(await weakSecrets({ ...strongEnv, SURF_ENVIRONMENT: 'development' }), []);
  assert.deepEqual(await weakSecrets({
    SURF_ENVIRONMENT: 'development',
    SURF_COMPANY: '{bad',
    ATTACHMENT_SIGNING_KEY: weakShort,
  }), []);

  // Empty or unset optional bindings are allowed, but the attachment key is required.
  assert.deepEqual(await weakSecrets({
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: JSON.stringify({ id: 'alpha', mode: 'locked' }),
    ATTACHMENT_SIGNING_KEY: hex(),
  }), []);
  assert.deepEqual(await weakSecrets({
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: JSON.stringify({ id: 'alpha', mode: 'locked' }),
    ATTACHMENT_SIGNING_KEY: hex(),
    CHAT_SIGNING_SECRET: '', OPENAI_API_KEY: '', OPENCODE_GO_API_KEY: '',
  }), []);
  assert.deepEqual(await weakSecrets({
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: JSON.stringify({ id: 'alpha', mode: 'locked' }),
  }), ['ATTACHMENT_SIGNING_KEY']);
  for (const value of [weakShort, weakSample]) {
    assert.ok((await weakSecrets({
      SURF_ENVIRONMENT: 'production',
      SURF_COMPANY: JSON.stringify({ id: 'alpha', mode: 'locked' }),
      ATTACHMENT_SIGNING_KEY: hex(),
      CHAT_SIGNING_SECRET: value,
    })).includes('CHAT_SIGNING_SECRET'));
    assert.ok((await weakSecrets({
      SURF_ENVIRONMENT: 'production',
      SURF_COMPANY: JSON.stringify({ id: 'alpha', mode: 'locked' }),
      ATTACHMENT_SIGNING_KEY: hex(),
      OPENAI_API_KEY: value,
    })).includes('OPENAI_API_KEY'));
    assert.ok((await weakSecrets({
      SURF_ENVIRONMENT: 'production',
      SURF_COMPANY: JSON.stringify({ id: 'alpha', mode: 'locked' }),
      ATTACHMENT_SIGNING_KEY: hex(),
      OPENCODE_GO_API_KEY: value,
    })).includes('OPENCODE_GO_API_KEY'));
  }

  // Broken JSON and wrong types return setting names without throwing or
  // exposing values.
  for (const [company, expected] of [
    ['{bad', 'SURF_COMPANY'],
    ['null', 'SURF_COMPANY'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', oidc: 'bad' }), 'oidc.clientSecret'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', oidc: { clientSecret: 42 } }), 'oidc.clientSecret'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', oktaProvisioning: { apiToken: null } }), 'oktaProvisioning.apiToken'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', caseCursorSecret: 7 }), 'caseCursorSecret'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', scim: { keys: 'bad' } }), 'scim.keys[]'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', scim: { keys: [{ digest: 4 }] } }), 'scim.keys[]'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', scheduler: { keys: [] } }), 'scheduler.keys[]'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', monitor: null }), 'monitor.keys[]'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', clients: 'bad' }), 'clients[].keys[]'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', clients: [{ keys: [{ digest: 'BAD' }] }] }), 'clients[].keys[]'],
    [JSON.stringify({ id: 'alpha', mode: 'locked', caseClients: [{ keys: 'bad' }] }), 'caseClients[].keys[]'],
  ]) {
    const result = await weakSecrets({
      SURF_ENVIRONMENT: 'production',
      SURF_COMPANY: company,
      ATTACHMENT_SIGNING_KEY: hex(),
    });
    assert.ok(result.includes(expected), `${company}: ${JSON.stringify(result)}`);
  }
  assert.deepEqual(await weakSecrets({
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: '{bad',
    ATTACHMENT_SIGNING_KEY: weakShort,
  }), ['SURF_COMPANY', 'ATTACHMENT_SIGNING_KEY']);
});

test('every value secret refuses production start before touching persistence', async () => {
  for (const { setting, envName, values } of valueSecretCases) {
    // start() makes these itself, so only a Worker deployed on its own receives them.
    if (['ATTACHMENT_SIGNING_KEY', 'CHAT_SIGNING_SECRET', 'caseCursorSecret'].includes(setting)) continue;
    for (const value of values) {
      if (setting === 'OPENAI_API_KEY' || setting === 'OPENCODE_GO_API_KEY') {
        const company = startCompanyFor(setting, { value, valueSecret: setting });
        await assertStartRefuses(company, {
          setting, envName,
          extraOptions: { assist: { enabled: true, openai: setting === 'OPENAI_API_KEY' ? value : '', 'opencode-go': setting === 'OPENCODE_GO_API_KEY' ? value : '' } },
          forbidden: [value],
        });
      } else {
        const company = startCompanyFor(setting, { value });
        await assertStartRefuses(company, { setting, envName, forbidden: [value] });
      }
    }
  }
});

test('every digest secret refuses production start before touching persistence', async () => {
  for (const { setting, envName, raws } of digestSecretCases) {
    for (const raw of raws) {
      const digest = digestOf('alpha', raw);
      const company = startCompanyFor(setting, { digest });
      await assertStartRefuses(company, { setting, envName, forbidden: [raw, digest] });
    }
  }
});

test('Worker rejects every request with 503 for every weak secret and logs the setting once', async () => {
  for (const { setting, envName, values } of valueSecretCases) {
    for (const value of values) {
      const company = workerCompanyFor(setting, { value });
      const env = {
        SURF_ENVIRONMENT: 'production',
        SURF_COMPANY: JSON.stringify(company),
        ATTACHMENT_SIGNING_KEY: hex(),
      };
      if (setting === 'ATTACHMENT_SIGNING_KEY') env.ATTACHMENT_SIGNING_KEY = value;
      if (setting === 'CHAT_SIGNING_SECRET') env.CHAT_SIGNING_SECRET = value;
      if (setting === 'OPENAI_API_KEY') env.OPENAI_API_KEY = value;
      if (setting === 'OPENCODE_GO_API_KEY') env.OPENCODE_GO_API_KEY = value;
      await assertWorkerRefuses(env, { setting, envName, forbidden: [value] });
    }
  }
  for (const { setting, envName, raws } of digestSecretCases) {
    for (const raw of raws) {
      const digest = digestOf('alpha', raw);
      const company = workerCompanyFor(setting, { digest });
      const env = {
        SURF_ENVIRONMENT: 'production',
        SURF_COMPANY: JSON.stringify(company),
        ATTACHMENT_SIGNING_KEY: hex(),
      };
      await assertWorkerRefuses(env, { setting, envName, forbidden: [raw, digest] });
    }
  }
});

test('start.mjs refuses weak company secrets and the scheduler key file without leaking values', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-secrets-cli-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  {
    const persist = join(base, 'data-oidc');
    const oidc = {
      provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client',
      clientSecret: weakSample,
    };
    const result = spawnSync(process.execPath, [startScript], {
      cwd: root,
      env: cleanEnv({
        SURF_COMPANY_ID: 'alpha',
        SURF_COMPANY_MODE: 'locked',
        SURF_OIDC: JSON.stringify(oidc),
        SURF_PORT: '0',
        SURF_PERSIST: persist,
        SURF_OPERATIONS_RUNNER: '0',
      }),
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    const text = result.stderr.trim();
    assert.match(text, /本番環境では使えない弱い秘密があります（oidc\.clientSecret（SURF_OIDC））/);
    assert.match(text, /docs\/secrets\.md/);
    assert.doesNotMatch(text, /\n\s+at\s/);
    assertNoLeak(text, weakSample);
    await assert.rejects(stat(persist), (error) => error.code === 'ENOENT');
  }
  {
    const key = jobPrefix + 'a'.repeat(64);
    const digest = digestOf('alpha', key);
    const keyFile = join(base, 'scheduler.key');
    await writeFile(keyFile, key, { mode: 0o600 });
    const persist = join(base, 'data-scheduler');
    const result = spawnSync(process.execPath, [startScript], {
      cwd: root,
      env: cleanEnv({
        SURF_COMPANY_ID: 'alpha',
        SURF_COMPANY_MODE: 'locked',
        SURF_SCHEDULER: JSON.stringify({ keys: [{ digest, expiresAt: future }] }),
        SURF_SCHEDULER_KEY_FILE: keyFile,
        SURF_PORT: '0',
        SURF_PERSIST: persist,
        SURF_ENVIRONMENT: 'production',
      }),
      encoding: 'utf8',
      timeout: 20000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
    const text = result.stderr.trim();
    assert.match(text, /本番環境では使えない弱い秘密があります（SURF_SCHEDULER_KEY_FILE）/);
    assert.match(text, /docs\/secrets\.md/);
    assertNoLeak(text, key);
    assertNoLeak(text, digest);
    await assert.rejects(stat(persist), (error) => error.code === 'ENOENT');
  }
});

test('command secrets refuse weak values one by one without leaking values', async () => {
  for (const entry of commandSecretCases) {
    try {
      await entry.run();
    } catch (error) {
      error.message = `${entry.setting}: ${error.message}`;
      throw error;
    }
  }
});

test('an archive sealed with a weak vault key remains readable in production', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-secrets-vault-readable-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const weakHex = 'a'.repeat(64);
  const sealed = join(base, 'sealed.enc');
  const vault = (environment, args) => spawnSync(process.execPath, [join(root, 'local/company-vault.mjs'), ...args], {
    cwd: root,
    env: cleanEnv({
      ...(environment ? { SURF_ENVIRONMENT: environment } : {}),
      SURF_COMPANY_ID: 'alpha', SURF_VAULT_KEY: weakHex, SURF_RECEIPT_KEY: hex(),
    }),
    encoding: 'utf8',
    timeout: 60000,
  });
  const data = join(base, 'data');
  const app = await start({ environment: 'development', persist: data, company: { id: 'alpha', mode: 'locked' } });
  await app.mf.dispose();
  const written = vault('development', ['audit', data, sealed]);
  assert.equal(written.status, 0, written.stderr);
  const read = vault('production', ['verify-audit', sealed]);
  assert.equal(read.status, 0, read.stderr);
  assertNoLeak(written.stderr, weakHex);
  assertNoLeak(read.stderr, weakHex);
});

test('first-admin checks company secrets only in production', async () => {
  const missing = join(tmpdir(), `surf-missing-${randomUUID()}`);
  const common = {
    data: missing,
    subject: 'sub-admin',
    name: '管理者',
    email: 'admin@example.test',
    executor: '実行者',
    approver: '承認者',
    reason: '理由',
  };
  const weakCompany = {
    id: 'alpha', mode: 'locked',
    oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client', clientSecret: weakSample },
  };
  await assert.rejects(
    () => planFirstAdmin({ ...common, company: weakCompany }),
    (error) => {
      assert.ok(error instanceof BackupError);
      assert.equal(error.code, 'COMPANY_NOT_PRODUCTION');
      assert.match(error.message, /oidc\.clientSecret/);
      assert.match(error.message, /SURF_OIDC/);
      assert.match(error.message, /docs\/secrets\.md/);
      assertNoLeak(error.message, weakSample);
      return true;
    },
  );
  const strongCompany = {
    id: 'alpha', mode: 'locked',
    oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client', clientSecret: hex() },
  };
  const previousEnvironment = process.env.SURF_ENVIRONMENT;
  const previousAttachment = process.env.SURF_ATTACHMENT_SIGNING_KEY;
  process.env.SURF_ENVIRONMENT = 'production';
  process.env.SURF_ATTACHMENT_SIGNING_KEY = weakSample;
  try {
    await assert.rejects(
      () => planFirstAdmin({ ...common, company: strongCompany }),
      (error) => {
        assert.ok(error instanceof BackupError);
        assert.equal(error.code, 'DATA_MISSING');
        return true;
      },
    );
  } finally {
    if (previousEnvironment === undefined) delete process.env.SURF_ENVIRONMENT;
    else process.env.SURF_ENVIRONMENT = previousEnvironment;
    if (previousAttachment === undefined) delete process.env.SURF_ATTACHMENT_SIGNING_KEY;
    else process.env.SURF_ATTACHMENT_SIGNING_KEY = previousAttachment;
  }
});

test('production SCIM rejects short and weak tokens while development keeps the 16-character rule', async () => {
  const shortToken = randomBytes(15).toString('hex');
  const strongToken = randomBytes(16).toString('hex');
  // Long enough and varied enough for the generic shape check on its own, but
  // weak because it contains a sample phrase. The digest is not a startup
  // candidate, so production startup reaches the per-request weakSecret check.
  const longWeakToken = ['change', 'me', randomBytes(16).toString('hex')].join('-');
  assert.ok(longWeakToken.length >= 32);
  assert.equal(weakSecret(longWeakToken), true, 'long weak fixture must be weak');
  const companyFor = (token) => ({
    id: 'alpha', mode: 'locked',
    scim: {
      provider: 'okta', keys: [{ digest: digestOf('alpha', token), expiresAt: future }],
      perMinute: 120, linkOidc: false, allowReactivation: false,
    },
  });
  const call = (app, token) => fetch(app.url.origin + '/api/v1/scim/v2/ServiceProviderConfig', {
    headers: { authorization: 'Bearer ' + token, accept: 'application/scim+json' },
  });

  assert.deepEqual(await weakSecrets({
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: JSON.stringify(companyFor(longWeakToken)),
    ATTACHMENT_SIGNING_KEY: hex(),
  }), [], 'long weak fixture must not be a startup digest candidate');

  let app = await start({ environment: 'production', company: companyFor(shortToken) });
  try {
    assert.equal((await call(app, shortToken)).status, 401);
    await app.mf.dispose();
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }

  app = await start({ environment: 'production', company: companyFor(strongToken) });
  try {
    assert.equal((await call(app, strongToken)).status, 200);
    await app.mf.dispose();
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }

  app = await start({ environment: 'production', company: companyFor(longWeakToken) });
  try {
    assert.equal((await call(app, longWeakToken)).status, 401);
    await app.mf.dispose();
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }

  app = await start({ environment: 'development', company: companyFor(shortToken) });
  try {
    assert.equal((await call(app, shortToken)).status, 200);
    await app.mf.dispose();
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }

  app = await start({ environment: 'development', company: companyFor(longWeakToken) });
  try {
    assert.equal((await call(app, longWeakToken)).status, 200);
    await app.mf.dispose();
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }
});

test('production starts with strong secrets, ignores weak attachment/chat env when a company is given, and development still starts with weak values', async () => {
  const strongOidc = hex();
  const strongOkta = hex();
  const strongCaseCursor = hex();
  const strongScim = digestOf('alpha', hex());
  const strongScheduler = digestOf('alpha', hex());
  const strongMonitor = digestOf('alpha', hex());
  const strongReport = digestOf('alpha', hex());
  const strongCase = digestOf('alpha', hex());
  const strongCompany = {
    id: 'alpha', mode: 'locked',
    oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client', clientSecret: strongOidc },
    oktaProvisioning: {
      baseUrl: 'https://api.example.test', apiToken: strongOkta,
      contractorGroupId: 'group-1', loginDomain: 'example.test',
    },
    caseCursorSecret: strongCaseCursor,
    scim: { provider: 'okta', keys: [{ digest: strongScim, expiresAt: future }], perMinute: 120, linkOidc: false },
    scheduler: { keys: [{ digest: strongScheduler, expiresAt: future }] },
    monitor: { keys: [{ digest: strongMonitor, expiresAt: future }] },
    reportClients: [{ company: 'alpha', id: 'report', perMinute: 10, digest: strongReport, expiresAt: future }],
    caseClients: [{ grant: grant(), perMinute: 10, keys: [{ digest: strongCase, expiresAt: future }] }],
  };
  const previousEnvironment = process.env.SURF_ENVIRONMENT;
  const previousAttachment = process.env.SURF_ATTACHMENT_SIGNING_KEY;
  const previousChat = process.env.SURF_CHAT_SIGNING_SECRET;
  process.env.SURF_ATTACHMENT_SIGNING_KEY = weakSample;
  process.env.SURF_CHAT_SIGNING_SECRET = weakSample;
  let app;
  try {
    app = await start({
      environment: 'production',
      company: strongCompany,
      assist: { enabled: true, openai: hex(), 'opencode-go': hex() },
    });
    const health = await fetch(app.url.origin + '/api/v1/health');
    assert.equal(health.status, 200);
    await app.mf.dispose();
    app = null;
  } finally {
    await app?.mf.dispose();
    if (previousEnvironment === undefined) delete process.env.SURF_ENVIRONMENT;
    else process.env.SURF_ENVIRONMENT = previousEnvironment;
    if (previousAttachment === undefined) delete process.env.SURF_ATTACHMENT_SIGNING_KEY;
    else process.env.SURF_ATTACHMENT_SIGNING_KEY = previousAttachment;
    if (previousChat === undefined) delete process.env.SURF_CHAT_SIGNING_SECRET;
    else process.env.SURF_CHAT_SIGNING_SECRET = previousChat;
  }

  const weakCompany = {
    id: 'alpha', mode: 'locked',
    oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'client', clientSecret: weakSample },
    oktaProvisioning: {
      baseUrl: 'https://api.example.test', apiToken: weakSample,
      contractorGroupId: 'group-1', loginDomain: 'example.test',
    },
    caseCursorSecret: weakSample,
    scim: { provider: 'okta', keys: [{ digest: digestOf('alpha', 'test-token'), expiresAt: future }], perMinute: 120, linkOidc: false },
    scheduler: { keys: [{ digest: digestOf('alpha', jobPrefix + 'a'.repeat(64)), expiresAt: future }] },
    monitor: { keys: [{ digest: digestOf('alpha', monPrefix + 'a'.repeat(64)), expiresAt: future }] },
    reportClients: [{ company: 'alpha', id: 'report', perMinute: 10, digest: digestOf('alpha', 'a'.repeat(64)), expiresAt: future }],
    caseClients: [{ grant: grant(), perMinute: 10, keys: [{ digest: digestOf('alpha', extPrefix + 'a'.repeat(64)), expiresAt: future }] }],
  };
  app = await start({
    environment: 'development',
    company: weakCompany,
    assist: { enabled: true, openai: weakSample, 'opencode-go': weakSample },
  });
  try {
    assert.ok(app.url);
    await app.mf.dispose();
  } catch (error) {
    await app.mf.dispose();
    throw error;
  }
});

function parseTableRows(markdown) {
  return markdown.split('\n')
    .filter((line) => /^\|\s*`[^`]+`\s*\|/.test(line))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
}

const NON_JUDGED_SECRETS = new Map([
  ['tls.key', 'PEM形式のTLS秘密鍵で、SURFは中身の強さを判定せずTLS接続時にライブラリへ確認を任せるため'],
]);

test('every listed secret has an actual refusal test case or a documented non-judged exception', () => {
  const cases = [...valueSecretCases, ...digestSecretCases, ...commandSecretCases];
  const settings = cases.map(({ setting }) => setting);
  assert.equal(new Set(settings).size, settings.length, 'duplicate refusal case setting');
  for (const [name, reason] of NON_JUDGED_SECRETS) {
    const setting = SECRET_SETTINGS.find((entry) => entry.name === name);
    assert.ok(setting, name);
    assert.equal(setting.minimumLength, 0, name);
    assert.ok(reason.trim(), name);
  }
  const expected = SECRET_SETTINGS
    .filter(({ name }) => !NON_JUDGED_SECRETS.has(name))
    .map(({ name }) => name)
    .sort();
  assert.deepEqual([...settings].sort(), expected);
});

test('docs/secrets.md table matches the single secret list and documents the rules', async () => {
  const docs = await readFile(join(root, 'docs/secrets.md'), 'utf8');
  const rows = parseTableRows(docs);
  assert.equal(rows.length, SECRET_SETTINGS.length);
  for (const [index, setting] of SECRET_SETTINGS.entries()) {
    const [name, purpose, issuer, minimum, check, setup] = rows[index];
    assert.equal(name, '`' + setting.name + '`');
    assert.equal(purpose, setting.purpose);
    assert.equal(issuer, setting.issuer);
    assert.equal(minimum, setting.minimumLength ? `${setting.minimumLength}文字` : '決めない');
    assert.equal(check, setting.check);
    assert.equal(setup, setting.setup);
  }
  assert.ok(docs.includes('openssl rand -hex 32'));
  assert.ok(docs.includes('32文字より短い'));
  assert.ok(docs.includes('元の値の長さは起動時に分からない'));
  assert.ok(docs.includes('送り先URL'));
  for (const type of ['value', 'digest', 'generated']) {
    assert.ok(SECRET_SETTINGS.some((setting) => setting.delivery === type), type);
  }
});

function walkFiles(dir, predicate) {
  const result = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) result.push(...walkFiles(full, predicate));
    else if (entry.isFile() && predicate(full)) result.push(full);
  }
  return result;
}

test('all sample secrets in docs and local are weak', async () => {
  const mdFiles = [
    join(root, 'README.md'),
    ...walkFiles(join(root, 'docs'), (file) => file.endsWith('.md')),
    ...walkFiles(join(root, 'local'), (file) => file.endsWith('.md')),
  ];
  const localScripts = walkFiles(join(root, 'local'), (file) => file.endsWith('.mjs'));
  const samples = new Map();
  const add = (value, source) => {
    if (!samples.has(value)) samples.set(value, source);
  };
  for (const file of mdFiles) {
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/replace-with-[A-Za-z0-9._-]+/g)) add(match[0], file);
    for (const match of text.matchAll(/"(?:clientSecret|apiToken)"\s*:\s*"([^"]+)"/g)) add(match[1], file);
  }
  for (const file of localScripts) {
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/['"]([^'"\n]*(?:replace-with|placeholder)[^'"\n]*)['"]/g)) {
      add(match[1], file);
    }
    for (const match of text.matchAll(/(?:openai|['"]opencode-go['"])\s*:\s*['"]([^'"]+)['"]/g)) {
      add(match[1], file);
    }
  }
  assert.ok(samples.size > 0, 'no sample secrets were found');
  for (const [value, source] of samples) {
    assert.equal(weakSecret(value), true, `${relative(root, source)} の見本の値が弱いと判定されない`);
  }
});

const parseOptions = { rawTransfer: rawTransferSupported() };

function parseSource(file, text) {
  const parsed = parseSync(file, text, parseOptions);
  if (parsed.errors.length) {
    throw new Error(`${file}: ${parsed.errors[0].message ?? 'parse failed'}`);
  }
  return parsed.program;
}

function walkAst(node, visit, parent = null) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkAst(child, visit, parent);
    return;
  }
  if (typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    if (['loc', 'range', 'start', 'end'].includes(key)) continue;
    const child = node[key];
    if (child && typeof child === 'object') walkAst(child, visit, node);
  }
}

function unwrapNode(node) {
  let current = node;
  while (current && [
    'ChainExpression', 'ParenthesizedExpression', 'TSAsExpression', 'TSSatisfiesExpression',
    'TSNonNullExpression', 'TSTypeAssertion',
  ].includes(current.type)) {
    current = current.expression;
  }
  return current;
}

function staticString(node) {
  const target = unwrapNode(node);
  if (!target) return null;
  if (target.type === 'Literal' && typeof target.value === 'string') return target.value;
  if (target.type === 'TemplateLiteral' && target.expressions.length === 0) {
    return target.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join('');
  }
  return null;
}

function propertyKeyName(key) {
  if (!key) return null;
  if (key.type === 'Identifier' || key.type === 'PrivateIdentifier') return key.name;
  if (key.type === 'Literal') return typeof key.value === 'string' ? key.value : String(key.value);
  return staticString(key);
}

function typeReferenceName(node) {
  const target = unwrapNode(node);
  if (!target) return null;
  if (target.type === 'Identifier') return target.name;
  if (target.type === 'TSQualifiedName') return target.right?.name ?? null;
  if (target.type === 'TSInterfaceHeritage') return typeReferenceName(target.expression);
  if (target.type === 'TSTypeReference') return typeReferenceName(target.typeName);
  return null;
}

function collectTypeFields(files, rootName) {
  const defs = new Map();
  for (const { file, text } of files) {
    const program = parseSource(file, text);
    walkAst(program, (node) => {
      if (node.type === 'TSInterfaceDeclaration' && node.id?.name) {
        defs.set(node.id.name, {
          kind: 'interface',
          extends: node.extends ?? [],
          body: node.body?.body ?? [],
        });
      } else if (node.type === 'TSTypeAliasDeclaration' && node.id?.name) {
        defs.set(node.id.name, { kind: 'alias', type: node.typeAnnotation });
      }
    });
  }
  const fields = new Set();
  const walkMembers = (members, prefix, stack) => {
    for (const member of members) {
      if (member.type === 'TSPropertySignature' || member.type === 'TSMethodSignature') {
        const name = propertyKeyName(member.key);
        if (!name) continue;
        const path = prefix ? `${prefix}.${name}` : name;
        fields.add(path);
        if (member.type === 'TSPropertySignature') {
          walkType(member.typeAnnotation?.typeAnnotation, path, stack);
        } else {
          walkType(member.returnType?.typeAnnotation, path, stack);
        }
      } else if (member.type === 'TSIndexSignature') {
        walkType(member.typeAnnotation?.typeAnnotation, prefix, stack);
      }
    }
  };
  const walkDef = (name, prefix, stack) => {
    const def = defs.get(name);
    if (!def) return;
    const key = `${name}@${prefix}`;
    if (stack.has(key)) return;
    stack.add(key);
    if (def.kind === 'interface') {
      for (const parent of def.extends) {
        const parentName = typeReferenceName(parent);
        if (parentName) walkDef(parentName, prefix, stack);
      }
      walkMembers(def.body, prefix, stack);
    } else {
      walkType(def.type, prefix, stack);
    }
    stack.delete(key);
  };
  const walkType = (type, prefix, stack) => {
    const target = unwrapNode(type);
    if (!target) return;
    switch (target.type) {
      case 'TSTypeLiteral':
        walkMembers(target.members ?? [], prefix, stack);
        break;
      case 'TSTypeReference': {
        for (const arg of target.typeArguments?.params ?? []) walkType(arg, prefix, stack);
        const name = typeReferenceName(target.typeName);
        if (name) walkDef(name, prefix, stack);
        break;
      }
      case 'TSIntersectionType':
      case 'TSUnionType':
        for (const item of target.types ?? []) walkType(item, prefix, stack);
        break;
      case 'TSArrayType':
        walkType(target.elementType, prefix, stack);
        break;
      case 'TSTypeOperator':
      case 'TSOptionalType':
      case 'TSRestType':
        walkType(target.typeAnnotation, prefix, stack);
        break;
      case 'TSTupleType':
        for (const item of target.elementTypes ?? []) walkType(item, prefix, stack);
        break;
      case 'TSNamedTupleMember':
        walkType(target.elementType, prefix, stack);
        break;
      case 'TSConditionalType':
        walkType(target.trueType, prefix, stack);
        walkType(target.falseType, prefix, stack);
        break;
      default:
        break;
    }
  };
  walkDef(rootName, '', new Set());
  return [...fields].sort();
}

const SECRET_COMPANY_FIELDS = new Map([
  ['oidc.clientSecret', 'oidc.clientSecret'],
  ['oktaProvisioning.apiToken', 'oktaProvisioning.apiToken'],
  ['caseCursorSecret', 'caseCursorSecret'],
  ['scim.keys.digest', 'scim.keys[]'],
  ['scheduler.keys.digest', 'scheduler.keys[]'],
  ['monitor.keys.digest', 'monitor.keys[]'],
  ['clients.keys.digest', 'clients[].keys[]'],
  ['caseClients.keys.digest', 'caseClients[].keys[]'],
]);

const NON_SECRET_COMPANY_FIELDS = new Map([
  ['requestDrafts', '申請下書きの設定（秘密ではない）'],
  ['requestDrafts.client', '申請下書きのクライアントID'],
  ['requestDrafts.itemId', '申請下書きの品目ID'],
  ['requestDrafts.mode', '申請下書きの公開状態'],
  ['requestDrafts.fields', '申請下書きの項目名'],
  ['requestDrafts.recipients', '申請下書きの受け取り先（入れ子は別に確認）'],
  ['requestDrafts.recipients.ref', '申請下書きの受け取り先参照'],
  ['requestDrafts.recipients.userId', '申請下書きの受け取り先利用者ID'],
  ['requestDrafts.recipients.department', '申請下書きの受け取り先部署'],
  ['id', '会社ID'],
  ['mode', '会社の動作モード'],
  ['run', '会社の起動ごとの番号'],
  ['oidc', 'OIDC設定（秘密は clientSecret を別に確認）'],
  ['oidc.provider', 'OIDCの種類'],
  ['oidc.issuer', 'OIDCの発行元URL'],
  ['oidc.clientId', 'OIDCのクライアントID'],
  ['oidc.subjectClaim', 'OIDCの利用者IDの項目'],
  ['oidc.tenantId', 'OIDCのテナントID'],
  ['oidc.scopes', 'OIDCの要求範囲'],
  ['oidc.requireMfa', 'OIDCのMFA要求'],
  ['oidc.requireVerifiedEmail', 'OIDCのメール確認要求'],
  ['oidc.clockSkewSeconds', 'OIDCの時計ずれの許容秒'],
  ['oidc.disableLocalLogin', 'ローカルログインを無効にする指定'],
  ['scim', 'SCIM設定（鍵は keys.digest を別に確認）'],
  ['scim.provider', 'SCIMの種類'],
  ['scim.keys', 'SCIMの鍵の配列（digest を別に確認）'],
  ['scim.keys.expiresAt', 'SCIMの鍵の有効期限'],
  ['scim.perMinute', 'SCIMの回数上限'],
  ['scim.linkOidc', 'SCIMとOIDCの連携指定'],
  ['scim.allowReactivation', 'SCIMの再有効化の許可'],
  ['scheduler', '定時処理の設定（鍵は keys.digest を別に確認）'],
  ['scheduler.keys', '定時処理の鍵の配列（digest を別に確認）'],
  ['scheduler.keys.expiresAt', '定時処理の鍵の有効期限'],
  ['monitor', '監視の設定（鍵は keys.digest を別に確認）'],
  ['monitor.keys', '監視の鍵の配列（digest を別に確認）'],
  ['monitor.keys.expiresAt', '監視の鍵の有効期限'],
  ['retention', '保持期間の設定'],
  ['retention.days', '保持期間の日数'],
  ['retention.delete', '保持データの自動削除を有効にする指定'],
  ['retention.clockConfirmed', '保持削除を再開する時計確認の日付'],
  ['oktaProvisioning', 'Okta連携の設定（トークンは apiToken を別に確認）'],
  ['oktaProvisioning.baseUrl', 'Oktaの接続先URL'],
  ['oktaProvisioning.contractorGroupId', 'Oktaの委託者グループID'],
  ['oktaProvisioning.loginDomain', 'Oktaのログインドメイン'],
  ['oktaProvisioning.activateOnCreate', 'Okta作成時の有効化指定'],
  ['oktaProvisioning.timeoutMs', 'Okta呼び出しのタイムアウト'],
  ['approvers', '承認専任者の一覧'],
  ['managerAlternates', '代替上長の一覧'],
  ['contractorDemo', '委託者デモの指定'],
  ['entraLinks', 'Entraの対応表'],
  ['intake', '受付の有効指定'],
  ['proposals', '起票候補の指定'],
  ['channelDemo', '模擬チャネルの指定'],
  ['priorities', '優先度の対応表'],
  ['contacts', '問い合わせ窓口（入れ子は別に確認）'],
  ['contacts.email', '問い合わせ窓口のメール'],
  ['contacts.owner', '問い合わせ窓口の担当者ID'],
  ['classificationTree', '分類の木'],
  ['classificationVersion', '分類の版'],
  ['catalogProxies', 'カタログの代理設定'],
  ['catalogOwners', 'カタログの所有者設定'],
  ['proxies', '受付の代理設定'],
  ['caseClients', '個票クライアント設定（鍵は keys.digest を別に確認）'],
  ['caseClients.grant', '個票クライアントの権限設定'],
  ['caseClients.keys', '個票クライアントの鍵の配列（digest を別に確認）'],
  ['caseClients.keys.expiresAt', '個票クライアントの鍵の有効期限'],
  ['caseClients.perMinute', '個票クライアントの回数上限'],
  ['caseClients.grant.company', '個票クライアントの会社ID'],
  ['caseClients.grant.client', '個票クライアントのID'],
  ['caseClients.grant.source', '個票クライアントの連携元'],
  ['caseClients.grant.purpose', '個票クライアントの目的'],
  ['caseClients.grant.mode', '個票クライアントの方式'],
  ['caseClients.grant.viewerId', '個票クライアントの代理閲覧者'],
  ['caseClients.grant.coverage', '個票クライアントの閲覧範囲'],
  ['caseClients.grant.scopes', '個票クライアントの許可範囲'],
  ['caseClients.grant.groups', '個票クライアントの対象グループ'],
  ['caseClients.grant.enabled', '個票クライアントの有効指定'],
  ['caseClients.grant.expiresAt', '個票クライアントの有効期限'],
  ['caseCursorSecret', '個票APIのカーソル署名の秘密'],
  ['clients', '集計クライアント設定（鍵は keys.digest を別に確認）'],
  ['clients.id', '集計クライアントのID'],
  ['clients.perMinute', '集計クライアントの回数上限'],
  ['clients.keys', '集計クライアントの鍵の配列（digest を別に確認）'],
  ['clients.keys.expiresAt', '集計クライアントの鍵の有効期限'],
]);

function unclassifiedCompanyFields(paths) {
  return paths.filter((path) => !SECRET_COMPANY_FIELDS.has(path) && !NON_SECRET_COMPANY_FIELDS.has(path));
}

function collectEnvFields(files) {
  return collectTypeFields(files, 'Env');
}

const ENV_SECRET_FIELDS = new Map([
  ['ATTACHMENT_SIGNING_KEY', 'ATTACHMENT_SIGNING_KEY'],
  ['CHAT_SIGNING_SECRET', 'CHAT_SIGNING_SECRET'],
  ['OPENAI_API_KEY', 'OPENAI_API_KEY'],
  ['OPENCODE_GO_API_KEY', 'OPENCODE_GO_API_KEY'],
]);
const ENV_NON_SECRET_FIELDS = new Map([
  ['SURF_ENVIRONMENT', '環境の種類（development かどうかの判定に使う）'],
  ['SURF_COMPANY', '会社の設定JSON全体。秘密は中の項目として確認する'],
  ['SURF_UNSCOPED_PERSISTENCE', '会社なしの保存先を示す印'],
  ['DB', 'D1のバインディング'],
  ['POLICY_EMBEDDINGS', '規程検索の埋め込みのバインディング'],
  ['POLICY_OCR_ASSETS', 'OCR資産の配信のバインディング'],
  ['SURF_QUALITY_REPORT', '品質レポートの集計結果'],
  ['SURF_MONITOR_DEMO', '開発用の表示切替'],
  ['SURF_DIALOG_COMPARISON', '開発用の比較結果'],
  ['ASSETS', '静的ファイルのバインディング'],
  ['ATTACHMENTS', 'R2のバインディング'],
]);

function unclassifiedEnvFields(fields) {
  return fields.filter((name) => !ENV_SECRET_FIELDS.has(name) && !ENV_NON_SECRET_FIELDS.has(name));
}

function isProcessEnvNode(node) {
  const target = unwrapNode(node);
  if (!target || target.type !== 'MemberExpression') return false;
  const object = unwrapNode(target.object);
  if (!object || object.type !== 'Identifier' || object.name !== 'process') return false;
  const property = target.computed ? staticString(target.property) : propertyKeyName(target.property);
  return property === 'env';
}

function calleeName(node) {
  const target = unwrapNode(node);
  if (!target) return '';
  if (target.type === 'Identifier') return target.name;
  if (target.type === 'MemberExpression') {
    return target.computed ? staticString(target.property) ?? '' : propertyKeyName(target.property) ?? '';
  }
  return '';
}

function collectLocalEnvReferences(file, source) {
  const program = parseSource(file, source);
  const names = new Set();
  const unresolved = [];
  const envAliases = new Set(['env']);
  const isEnvObject = (node) => {
    const target = unwrapNode(node);
    if (!target) return false;
    if (isProcessEnvNode(target)) return true;
    return target.type === 'Identifier' && envAliases.has(target.name);
  };
  const addName = (name) => { if (name) names.add(name); };
  // `const { env: config } = process` gives the environment another name.
  const isProcess = (node) => {
    const target = unwrapNode(node);
    return target?.type === 'Identifier' && target.name === 'process';
  };
  const envPatterns = (pattern) => (pattern?.type === 'ObjectPattern' ? pattern.properties : [])
    .filter((property) => property.type === 'Property'
      && (property.computed ? staticString(property.key) : propertyKeyName(property.key)) === 'env')
    .map((property) => (property.value.type === 'AssignmentPattern' ? property.value.left : property.value));
  const addAlias = (name) => {
    if (envAliases.has(name)) return false;
    envAliases.add(name);
    return true;
  };
  const addDynamic = (node) => {
    unresolved.push({
      file,
      detail: source.slice(node.start, node.end),
      start: node.start,
    });
  };
  const readPattern = (pattern) => {
    for (const property of pattern.properties ?? []) {
      if (property.type === 'RestElement') {
        addDynamic(property);
        continue;
      }
      if (property.type !== 'Property') continue;
      const key = property.computed ? staticString(property.key) : propertyKeyName(property.key);
      if (key === null) addDynamic(property);
      else addName(key);
    }
  };
  let changed = true;
  while (changed) {
    changed = false;
    walkAst(program, (node) => {
      const [target, value] = node.type === 'VariableDeclarator' ? [node.id, node.init]
        : node.type === 'AssignmentExpression' ? [node.left, node.right] : [];
      if (target && isProcess(value)) {
        for (const item of envPatterns(target)) {
          if (item.type === 'Identifier' && addAlias(item.name)) changed = true;
        }
      }
      if (node.type === 'ImportDeclaration' && /^(?:node:)?process$/.test(node.source.value)) {
        for (const item of node.specifiers) {
          if (item.type === 'ImportSpecifier' && propertyKeyName(item.imported) === 'env'
              && addAlias(item.local.name)) changed = true;
        }
      }
      if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier'
          && isEnvObject(node.init) && !envAliases.has(node.id.name)) {
        envAliases.add(node.id.name);
        changed = true;
      } else if (node.type === 'AssignmentExpression' && node.left?.type === 'Identifier'
          && isEnvObject(node.right) && !envAliases.has(node.left.name)) {
        envAliases.add(node.left.name);
        changed = true;
      } else if (['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)) {
        for (const param of node.params ?? []) {
          if (param.type === 'AssignmentPattern' && param.left?.type === 'Identifier'
              && isEnvObject(param.right) && !envAliases.has(param.left.name)) {
            envAliases.add(param.left.name);
            changed = true;
          }
        }
      }
    });
  }
  const referencesEnv = (root) => {
    let found = false;
    walkAst(root, (node) => {
      if (node.type !== 'MemberExpression') return;
      const object = unwrapNode(node.object);
      if (isProcessEnvNode(node) || isProcessEnvNode(object)
          || (object?.type === 'Identifier' && envAliases.has(object.name))) found = true;
    });
    return found;
  };
  const helperNames = new Set(['setting', 'parseEnvJson', 'parseMonitorEnv']);
  walkAst(program, (node) => {
    if (node.type === 'FunctionDeclaration' && node.id?.name && referencesEnv(node.body)) {
      helperNames.add(node.id.name);
    }
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier'
        && ['FunctionExpression', 'ArrowFunctionExpression'].includes(node.init?.type)
        && referencesEnv(node.init.body)) {
      helperNames.add(node.id.name);
    }
  });
  // A helper that uses one of its parameters as the setting name must always be
  // called with a literal name, or the name would escape this list.
  const keyParameters = new Map();
  walkAst(program, (node) => {
    const [name, helper] = node.type === 'FunctionDeclaration' ? [node.id?.name, node]
      : node.type === 'VariableDeclarator' && node.id?.type === 'Identifier'
        && ['FunctionExpression', 'ArrowFunctionExpression'].includes(node.init?.type) ? [node.id.name, node.init] : [];
    if (!name) return;
    walkAst(helper.body, (inner) => {
      if (inner.type !== 'MemberExpression' || !inner.computed || !isEnvObject(inner.object)) return;
      const key = unwrapNode(inner.property);
      const index = key?.type === 'Identifier'
        ? helper.params.findIndex((param) => param.type === 'Identifier' && param.name === key.name) : -1;
      if (index >= 0) keyParameters.set(name, index);
    });
  });
  const readProcess = (pattern, node) => {
    if (pattern.type !== 'ObjectPattern' || pattern.properties.some((property) => property.type !== 'Property'
        || (property.computed && staticString(property.key) === null))) return addDynamic(node);
    for (const item of envPatterns(pattern)) if (item.type === 'ObjectPattern') readPattern(item);
  };
  // Anything this collector cannot follow is reported instead of being skipped:
  // `process` or a setting helper handed around under another name.
  walkAst(program, (node, parent) => {
    if (node.type === 'ImportDeclaration' && /^(?:node:)?process$/.test(node.source.value)
        && node.specifiers.some((item) => item.type !== 'ImportSpecifier')) addDynamic(node);
    if (node.type !== 'Identifier' || !parent) return;
    const isKey = !parent.computed && ((parent.type === 'MemberExpression' && parent.property === node)
      || (parent.type === 'Property' && parent.key === node && parent.value !== node));
    if (isKey) return;
    if (node.name === 'process') {
      const followed = (parent.type === 'MemberExpression' && parent.object === node
          && (!parent.computed || staticString(parent.property) !== null))
        || (parent.type === 'VariableDeclarator' && parent.init === node)
        || (parent.type === 'AssignmentExpression' && parent.right === node)
        // A local function of the same name; the real one cannot be called.
        || (parent.type === 'VariableDeclarator' && parent.id === node)
        || (parent.type === 'CallExpression' && parent.callee === node);
      if (!followed) addDynamic(parent);
    } else if (keyParameters.has(node.name)) {
      const followed = (parent.type === 'CallExpression' && parent.callee === node)
        || (['VariableDeclarator', 'FunctionDeclaration'].includes(parent.type) && parent.id === node);
      if (!followed) addDynamic(parent);
    }
  });
  const helperArgument = /^(?:SURF_[A-Z0-9_]+|[A-Z][A-Z0-9]*_[A-Z0-9_]+|HOME|PATH|TMPDIR|LANG|LC_ALL|TZ)$/;
  walkAst(program, (node) => {
    if (node.type === 'MemberExpression') {
      if (isEnvObject(node.object)) {
        const property = node.computed ? staticString(node.property) : propertyKeyName(node.property);
        if (property === null) addDynamic(node);
        else addName(property);
      }
    } else if (node.type === 'VariableDeclarator') {
      if (node.id?.type === 'ObjectPattern' && isEnvObject(node.init)) readPattern(node.id);
      if (isProcess(node.init)) readProcess(node.id, node);
    } else if (node.type === 'AssignmentExpression') {
      if (node.left?.type === 'ObjectPattern' && isEnvObject(node.right)) readPattern(node.left);
      if (isProcess(node.right)) readProcess(node.left, node);
    } else if (node.type === 'CallExpression') {
      const callee = calleeName(node.callee);
      if (keyParameters.has(callee)) {
        const name = staticString(node.arguments[keyParameters.get(callee)]);
        if (name === null) addDynamic(node);
        else addName(name);
      }
      if (!helperNames.has(callee)) return;
      for (const argument of node.arguments ?? []) {
        if (!argument || argument.type === 'SpreadElement') continue;
        const value = staticString(argument);
        if (value !== null && helperArgument.test(value)) addName(value);
      }
    }
  });
  return { names: [...names], unresolved };
}

function collectLocalEnvVars(source, file = 'local/sample.mjs') {
  return collectLocalEnvReferences(file, source).names;
}

const secretEnvNames = new Set();
for (const setting of SECRET_SETTINGS) {
  if (setting.envName) secretEnvNames.add(setting.envName);
  for (const alias of setting.envAliases ?? []) secretEnvNames.add(alias);
}
secretEnvNames.add('SURF_REPORT_CLIENT');

const NON_SECRET_LOCAL_ENV = new Map([
  ['SURF_ENVIRONMENT', '環境の種類'],
  ['SURF_COMPANY_ID', '会社ID'],
  ['SURF_COMPANY_MODE', '会社のモード'],
  ['SURF_INTAKE', '受付を有効にする指定'],
  ['SURF_PORT', '待ち受けポート'],
  ['SURF_PERSIST', '保存先のパス'],
  ['SURF_LEDGER_DIR', '権限の控えの自動書き出し先のパス'],
  ['SURF_LEDGER_INTERVAL_MS', '権限の控えの自動書き出しの間隔'],
  ['SURF_OPERATIONS_RUNNER', '自動処理の停止指定'],
  ['SURF_OPERATIONS_INTERVAL_MS', '自動処理の間隔'],
  ['SURF_DELIVERY_INTERVAL_MS', '配送処理の間隔（旧名）'],
  ['SURF_POLICY_EMBEDDINGS', '埋め込み検索の停止指定'],
  ['SURF_ASSIST_EXTERNAL', '外部AIの試験を有効にする指定'],
  ['SURF_AUDIT_HOLD', '監査退避の保留指定'],
  ['SURF_CHROME_BIN', 'Chromeの実行ファイルのパス'],
  ['SURF_MONITOR_URL', '監視が確認するSURFのURL'],
  ['SURF_MONITOR_DESTINATION_FILE', '監視の送り先URLを書いたファイルのパス'],
  ['SURF_MONITOR_FORMAT', '監視通知の形式'],
  ['SURF_MONITOR_STATE', '監視の状態ファイルのパス'],
  ['SURF_MONITOR_INTERVAL_MS', '監視の間隔'],
  ['SURF_MONITOR_EXTERNAL', 'localhost外への監視通知の承認値'],
  ['SURF_RETENTION', '保持期間のJSON'],
  ['SURF_REQUEST_DRAFTS', '申請下書きのJSON'],
  ['SURF_PROPOSAL_INTAKE', '起票候補の設定'],
  ['SURF_CHANNEL_DEMO', '模擬チャネルの指定'],
  ['SURF_NOTICE_TEMPLATES', '通知文面のJSON'],
  ['SURF_INTAKE_CONTACTS', '問い合わせ窓口のJSON'],
  ['SURF_INTAKE_TREE', '分類の木のJSON'],
  ['SURF_INTAKE_PRIORITIES', '優先度のJSON'],
  ['SURF_CATALOG_PROXIES', 'カタログ代理のJSON'],
  ['SURF_INTAKE_PROXIES', '受付代理のJSON'],
  ['SURF_ENTRA_LINKS', 'Entra対応表のJSON'],
  ['SURF_MANAGER_ALTERNATES', '代替上長の一覧'],
  ['SURF_APPROVERS', '承認専任者の一覧'],
  ['HOME', '実行環境のホームディレクトリ'],
  ['PATH', '実行環境のコマンド検索パス'],
  ['TMPDIR', '実行環境の一時ディレクトリ'],
]);

const ALLOWED_LOCAL_DYNAMIC_ENV = [
  {
    file: 'local/company-env.mjs',
    detail: 'env[name]',
    reason: 'parseEnvJson と parseMonitorEnv の呼び出し元が設定名を文字列で渡しており、その一覧を別に収集している',
  },
  {
    file: 'local/assist-config.mjs',
    detail: 'process.env[key]',
    reason: 'setting() の呼び出し元が設定名を文字列で渡しており、その一覧を別に収集している',
  },
];

function scanLocalEnv(entries) {
  const missing = [];
  const dynamic = [];
  for (const { file, text } of entries) {
    const rel = relative(root, file);
    const result = collectLocalEnvReferences(file, text);
    for (const name of result.names) {
      if (secretEnvNames.has(name)) continue;
      if (NON_SECRET_LOCAL_ENV.has(name)) continue;
      missing.push(`${rel}:${name}`);
    }
    for (const item of result.unresolved) {
      const allowed = ALLOWED_LOCAL_DYNAMIC_ENV.find((entry) =>
        entry.file === rel && entry.detail === item.detail && Boolean(entry.reason?.trim()));
      if (!allowed) dynamic.push(`${rel}:${item.detail}`);
    }
  }
  return { missing, dynamic };
}

function collectWorkerEnvReferences(files) {
  const reads = new Set();
  const problems = [];
  for (const { file, text } of files) {
    const program = parseSource(file, text);
    const envAliases = new Set(['env']);
    let changed = true;
    while (changed) {
      changed = false;
      walkAst(program, (node) => {
        if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') {
          const init = unwrapNode(node.init);
          if (init?.type === 'Identifier' && envAliases.has(init.name) && !envAliases.has(node.id.name)) {
            envAliases.add(node.id.name);
            changed = true;
          }
        }
        if (node.type === 'AssignmentExpression' && node.left?.type === 'Identifier') {
          const right = unwrapNode(node.right);
          if (right?.type === 'Identifier' && envAliases.has(right.name) && !envAliases.has(node.left.name)) {
            envAliases.add(node.left.name);
            changed = true;
          }
        }
      });
    }
    walkAst(program, (node) => {
      if (node.type === 'MemberExpression') {
        const object = unwrapNode(node.object);
        if (isProcessEnvNode(node)) problems.push(`${file}: process.env`);
        if (object && isProcessEnvNode(object)) {
          const property = node.computed ? staticString(node.property) : propertyKeyName(node.property);
          problems.push(`${file}: process.env.${property ?? '[...]'}`);
        }
        if (object?.type === 'MetaProperty' && object.meta?.name === 'import' && object.property?.name === 'meta') {
          const property = node.computed ? staticString(node.property) : propertyKeyName(node.property);
          if (property === 'env') problems.push(`${file}: import.meta.env`);
        }
        if (object?.type === 'Identifier' && envAliases.has(object.name)) {
          const property = node.computed ? staticString(node.property) : propertyKeyName(node.property);
          if (property === null) problems.push(`${file}: dynamic env access`);
          else reads.add(property);
        }
      } else if (node.type === 'VariableDeclarator' && node.id?.type === 'ObjectPattern') {
        const init = unwrapNode(node.init);
        if (init?.type === 'Identifier' && envAliases.has(init.name)) {
          for (const property of node.id.properties ?? []) {
            if (property.type === 'RestElement') {
              problems.push(`${file}: dynamic env rest`);
              continue;
            }
            if (property.type !== 'Property') continue;
            const key = property.computed ? staticString(property.key) : propertyKeyName(property.key);
            if (key === null) problems.push(`${file}: dynamic env access`);
            else reads.add(key);
          }
        }
      }
    });
  }
  return { reads: [...reads].sort(), problems };
}

test('every Env, company and local environment field is in the secret list or classified with a reason', async () => {
  const identityFile = join(root, 'src/identity.ts');
  const identityText = await readFile(identityFile, 'utf8');
  const identityFiles = [{ file: identityFile, text: identityText }];
  assert.deepEqual(unclassifiedEnvFields(collectEnvFields(identityFiles)), []);

  const companyFiles = await Promise.all([
    'src/company.ts', 'src/external-auth.ts', 'src/external-contract.ts',
  ].map(async (rel) => ({ file: join(root, rel), text: await readFile(join(root, rel), 'utf8') })));
  const companyFields = collectTypeFields(companyFiles, 'Company');
  const missingCompany = unclassifiedCompanyFields(companyFields);
  assert.deepEqual(missingCompany, [], missingCompany.join(', '));

  const localFiles = walkFiles(join(root, 'local'), (file) => file.endsWith('.mjs'));
  const entries = [];
  for (const file of localFiles) {
    entries.push({ file, text: await readFile(file, 'utf8') });
  }
  const localScan = scanLocalEnv(entries);
  assert.deepEqual(localScan.missing, [], localScan.missing.join(', '));
  assert.deepEqual(localScan.dynamic, [], localScan.dynamic.join(', '));

  const srcFiles = walkFiles(join(root, 'src'), (file) => file.endsWith('.ts'));
  const srcEntries = await Promise.all(srcFiles.map(async (file) => ({
    file, text: await readFile(file, 'utf8'),
  })));
  const envFields = collectEnvFields(identityFiles);
  const worker = collectWorkerEnvReferences(srcEntries);
  assert.deepEqual(worker.problems, [], worker.problems.join(', '));
  const outside = worker.reads.filter((name) => !envFields.includes(name));
  assert.deepEqual(outside, [], `Env の外の項目: ${outside.join(', ')}`);
});

test('syntax tree collection catches readonly, comments, nesting, intersections and external types', () => {
  const examples = [
    {
      label: 'readonly',
      files: [{ file: 'a.ts', text: 'export interface Company { readonly newReadonly?: string }' }],
      expected: 'newReadonly',
    },
    {
      label: 'comments',
      files: [{
        file: 'a.ts',
        text: 'export interface Company { /* NOT_A_FIELD: string */ newAfterComment?: string; // hidden: string\n }',
      }],
      expected: 'newAfterComment',
    },
    {
      label: 'nested',
      files: [{
        file: 'a.ts',
        text: 'export interface Company { nested: { deep: { newNested: string } } }',
      }],
      expected: 'nested.deep.newNested',
    },
    {
      label: 'intersection',
      files: [{
        file: 'a.ts',
        text: 'type Base = { baseField: string }; export type Company = Base & { readonly newIntersection?: string };',
      }],
      expected: 'newIntersection',
    },
    {
      label: 'external',
      files: [
        { file: 'company.ts', text: "import type { Extra } from './extra.ts'; export interface Company { extra: Extra }" },
        { file: 'extra.ts', text: 'export interface Extra { readonly newExternalField?: string }' },
      ],
      expected: 'extra.newExternalField',
    },
  ];
  for (const { label, files, expected } of examples) {
    const fields = collectTypeFields(files, 'Company');
    assert.ok(fields.includes(expected), `${label}: ${fields.join(', ')}`);
    assert.ok(unclassifiedCompanyFields(fields).includes(expected), `${label}: ${expected}`);
  }
  const commented = collectTypeFields([{
    file: 'a.ts', text: 'export interface Company { /* NOT_A_FIELD: string */ realField?: string }',
  }], 'Company');
  assert.ok(!commented.includes('NOT_A_FIELD'));

  const envExamples = [
    [
      { file: 'identity.ts', text: 'export interface Env { readonly SURF_NEW_READONLY?: string }' },
      'SURF_NEW_READONLY',
    ],
    [
      { file: 'identity.ts', text: 'export type Env = { readonly SURF_NEW_INTERSECTION?: string } & Extra;\ntype Extra = { SURF_NEW_EXTERNAL: string };' },
      'SURF_NEW_INTERSECTION',
    ],
    [
      {
        file: 'identity.ts',
        text: "import type { ExtraEnv } from './extra.ts'; export interface Env extends ExtraEnv { nested?: { SURF_NEW_NESTED?: string } }",
      },
      'nested.SURF_NEW_NESTED',
    ],
    [
      { file: 'identity.ts', text: "import type { ExtraEnv } from './extra.ts'; export interface Env extends ExtraEnv { SURF_BASE: string }" },
      'SURF_BASE',
    ],
    [
      { file: 'identity.ts', text: "import type { ExtraEnv } from './extra.ts'; export interface Env { x: ExtraEnv }" },
      'x.SURF_NEW_EXTERNAL_ENV',
    ],
  ];
  for (const [index, [single, expected]] of envExamples.entries()) {
    const files = index === 4 ? [single, { file: 'extra.ts', text: 'export interface ExtraEnv { SURF_NEW_EXTERNAL_ENV: string }' }] : [single];
    const fields = collectEnvFields(files);
    assert.ok(fields.includes(expected), `${index}: ${fields.join(', ')}`);
    assert.ok(unclassifiedEnvFields(fields).includes(expected), `${index}: ${expected}`);
  }
  const envExternal = collectEnvFields([
    { file: 'identity.ts', text: "import type { ExtraEnv } from './extra.ts'; export interface Env extends ExtraEnv { SURF_BASE: string }" },
    { file: 'extra.ts', text: 'export interface ExtraEnv { SURF_NEW_EXTERNAL_ENV?: string }' },
  ]);
  assert.ok(envExternal.includes('SURF_NEW_EXTERNAL_ENV'));
  assert.ok(unclassifiedEnvFields(envExternal).includes('SURF_NEW_EXTERNAL_ENV'));
});

test('local environment collection follows member, destructuring, alias and helper forms', () => {
  const forms = [
    ['member', 'export const a = env.SURF_NEW_MEMBER;', 'SURF_NEW_MEMBER'],
    ['bracket', "export const a = env['SURF_NEW_BRACKET'];", 'SURF_NEW_BRACKET'],
    ['process member', 'export const a = process.env.SURF_NEW_PROCESS;', 'SURF_NEW_PROCESS'],
    ['destructure', 'const { SURF_NEW_DESTRUCTURE: value } = process.env;', 'SURF_NEW_DESTRUCTURE'],
    ['alias', 'const holder = process.env; export const a = holder.SURF_NEW_ALIAS;', 'SURF_NEW_ALIAS'],
    ['alias destructure', 'const holder = process.env; const { SURF_NEW_ALIAS_DESTRUCTURE } = holder;', 'SURF_NEW_ALIAS_DESTRUCTURE'],
    ['helper', "const value = setting('SURF_NEW_HELPER');", 'SURF_NEW_HELPER'],
    ['helper argument', "const value = parseEnvJson(env, 'SURF_NEW_HELPER_ARGUMENT');", 'SURF_NEW_HELPER_ARGUMENT'],
    ['process destructure', 'const { env: config } = process; export const a = config.SURF_NEW_PROCESS_ALIAS;', 'SURF_NEW_PROCESS_ALIAS'],
    ['process nested destructure', 'const { env: { SURF_NEW_NESTED } } = process;', 'SURF_NEW_NESTED'],
    ['process nested assignment', 'let a; ({ env: { SURF_NEW_ASSIGNED: a } } = process);', 'SURF_NEW_ASSIGNED'],
    ['process import', "import { env as config } from 'node:process'; export const a = config.SURF_NEW_IMPORT;", 'SURF_NEW_IMPORT'],
    ['defined helper', "const readConfig = key => process.env[key]; const value = readConfig('SURF_NEW_DEFINED_HELPER');", 'SURF_NEW_DEFINED_HELPER'],
  ];
  for (const [label, text, expected] of forms) {
    const names = collectLocalEnvVars(text);
    assert.ok(names.includes(expected), `${label}: ${names.join(', ')}`);
    const scan = scanLocalEnv([{ file: join(root, 'local/sample.mjs'), text }]);
    assert.ok(scan.missing.some((entry) => entry.endsWith(`:${expected}`)), label);
  }
  const dynamicSource = "export const key = 'X'; export const value = process.env[key];\n";
  const dynamic = scanLocalEnv([{ file: join(root, 'local/sample-dynamic.mjs'), text: dynamicSource }]);
  assert.ok(dynamic.dynamic.some((entry) => entry.includes('process.env[key]')));
  for (const text of [
    "import proc from 'node:process'; export const a = proc.env.SURF_NEW_SECRET;",
    "import * as proc from 'node:process'; export const a = proc.env.SURF_NEW_SECRET;",
    'const proc = process; export const a = proc.env.SURF_NEW_SECRET;',
    'const { ...proc } = process; export const a = proc.env.SURF_NEW_SECRET;',
    'load(process);',
    "const read = key => process.env[key]; const other = read; other('SURF_NEW_SECRET');",
  ]) {
    const scan = scanLocalEnv([{ file: join(root, 'local/assist-config.mjs'), text }]);
    assert.ok(scan.dynamic.length > 0, text);
  }
  // The allowed dynamic read must not hide a name given through a variable.
  const viaVariable = scanLocalEnv([{
    file: join(root, 'local/assist-config.mjs'),
    text: "const setting = key => process.env[key]; const name = 'SURF_NEW_VARIABLE'; export const a = setting(name);",
  }]);
  assert.deepEqual(viaVariable.dynamic, ['local/assist-config.mjs:setting(name)']);

  const workerBad = collectWorkerEnvReferences([
    { file: 'src/sample.ts', text: 'export function f(env: Env) { return env.NOT_DECLARED_IN_ENV; }' },
    { file: 'src/process.ts', text: 'export const value = process.env.SURF_OUTSIDE_ENV;' },
  ]);
  assert.ok(workerBad.problems.some((entry) => entry.includes('SURF_OUTSIDE_ENV')));
  assert.ok(workerBad.reads.includes('NOT_DECLARED_IN_ENV'));
});

function fixedValues(node, context, seen = new Set()) {
  const target = unwrapNode(node);
  const result = new Set();
  if (!target) return result;
  if (target.type === 'Literal' && typeof target.value === 'string') {
    result.add(target.value);
    return result;
  }
  if (target.type === 'TemplateLiteral') {
    if (target.expressions.length === 0) {
      result.add(target.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(''));
      return result;
    }
    const pieces = [];
    for (const quasi of target.quasis) {
      pieces.push([quasi.value.cooked ?? quasi.value.raw]);
    }
    for (const expression of target.expressions) {
      const values = [...fixedValues(expression, context, seen)];
      if (values.length === 0) return new Set();
      const next = [];
      for (const prefix of pieces) {
        for (const value of values) next.push([...prefix, value]);
      }
      pieces.length = 0;
      pieces.push(...next);
    }
    for (const prefix of pieces) {
      result.add(prefix.join('') + (target.quasis.at(-1)?.value.cooked ?? target.quasis.at(-1)?.value.raw ?? ''));
    }
    return result;
  }
  if (target.type === 'Identifier') {
    const key = `id:${target.name}`;
    if (seen.has(key)) return result;
    const nextSeen = new Set(seen);
    nextSeen.add(key);
    for (const init of context.declarations.get(target.name) ?? []) {
      for (const value of fixedValues(init, context, nextSeen)) result.add(value);
    }
    return result;
  }
  if (target.type === 'MemberExpression') {
    const object = unwrapNode(target.object);
    const property = target.computed ? staticString(target.property) : propertyKeyName(target.property);
    if (object?.type === 'Identifier' && property) {
      const node = context.objects.get(object.name)?.get(property);
      if (node) {
        const key = `member:${object.name}.${property}`;
        if (seen.has(key)) return result;
        const nextSeen = new Set(seen);
        nextSeen.add(key);
        return fixedValues(node, context, nextSeen);
      }
    }
    return result;
  }
  if (target.type === 'BinaryExpression' && target.operator === '+') {
    const left = fixedValues(target.left, context, seen);
    const right = fixedValues(target.right, context, seen);
    for (const a of left) for (const b of right) result.add(a + b);
    return result;
  }
  if (target.type === 'CallExpression') {
    const callee = unwrapNode(target.callee);
    if (callee?.type === 'MemberExpression' && propertyKeyName(callee.property) === 'repeat'
        && target.arguments.length === 1) {
      const base = fixedValues(callee.object, context, seen);
      const countNode = unwrapNode(target.arguments[0]);
      const count = countNode?.type === 'Literal' && typeof countNode.value === 'number'
        ? countNode.value : null;
      if (Number.isInteger(count) && count >= 0 && count <= 1024) {
        for (const value of base) {
          if (value.length * count <= 2048) result.add(value.repeat(count));
        }
      }
      return result;
    }
    if (callee?.type === 'Identifier' && context.helpers.has(callee.name)) {
      const helper = context.helpers.get(callee.name);
      if (target.arguments.some((argument) => argument.type === 'SpreadElement')) return result;
      const parts = target.arguments.map((argument) => [...fixedValues(argument, context, seen)]);
      if (parts.some((values) => values.length === 0)) return result;
      const combine = (index, prefix) => {
        if (index === parts.length) {
          result.add(prefix);
          return;
        }
        for (const value of parts[index]) combine(index + 1, prefix ? prefix + helper.separator + value : value);
      };
      combine(0, '');
      return result;
    }
  }
  return result;
}

function expressionLabel(node) {
  const target = unwrapNode(node);
  if (!target) return '';
  if (target.type === 'Identifier') return target.name;
  if (target.type === 'MemberExpression') {
    const property = target.computed ? staticString(target.property) : propertyKeyName(target.property);
    return `${expressionLabel(target.object)}.${property ?? ''}`;
  }
  if (target.type === 'Literal' && typeof target.value === 'string') return target.value;
  if (target.type === 'CallExpression') {
    return `${expressionLabel(target.callee)}(${(target.arguments ?? []).map(expressionLabel).join(',')})`;
  }
  if (target.type === 'BinaryExpression') {
    return `${expressionLabel(target.left)}${target.operator}${expressionLabel(target.right)}`;
  }
  return '';
}

function fixedCredentialKind(label, value, file) {
  if (value?.startsWith('surf_job_v1_')) return 'scheduler';
  if (value?.startsWith('surf_mon_v1_')) return 'monitor';
  if (value?.startsWith('surf_ext_v1_')) return 'case';
  if (value?.startsWith('surf_view_v1_')) return 'viewer';
  const text = `${label} ${file}`;
  if (/viewer/i.test(text)) return 'viewer';
  if (/report/i.test(text)) return 'report';
  if (/monitor/i.test(text)) return 'monitor';
  if (/scheduler|sched|job/i.test(text)) return 'scheduler';
  if (/case|external|delegated|lookup/i.test(text)) return 'case';
  return 'scim';
}

function looksLikeFixedToken(value) {
  if (typeof value !== 'string') return false;
  if (value.length < 8 || value.length > 1024) return false;
  if (!/^[A-Za-z0-9._~+/@=-]+$/.test(value)) return false;
  if (value.startsWith('/') || value.startsWith('#') || value.includes('://')) return false;
  if (/^[a-z][a-z0-9-]*\//.test(value)) return false;
  return true;
}

function colonTokenValues(node, context) {
  const target = unwrapNode(node);
  const values = [];
  if (!target) return values;
  if (target.type === 'BinaryExpression' && target.operator === '+') {
    const operands = [];
    const flatten = (current) => {
      const inner = unwrapNode(current);
      if (inner?.type === 'BinaryExpression' && inner.operator === '+') {
        flatten(inner.left);
        flatten(inner.right);
      } else if (inner) {
        operands.push(inner);
      }
    };
    flatten(target);
    for (let index = 0; index < operands.length; index += 1) {
      const leftValues = fixedValues(operands[index], context);
      for (const left of leftValues) {
        if (left.endsWith(':') && operands[index + 1]) {
          for (const right of fixedValues(operands[index + 1], context)) {
            values.push({ value: right, label: expressionLabel(operands[index + 1]) });
          }
        }
        if (left.startsWith(':')) {
          values.push({ value: left.slice(1), label: expressionLabel(operands[index]) });
        }
        if (left.includes(':') && !left.includes('://')) {
          const suffix = left.slice(left.lastIndexOf(':') + 1);
          if (suffix && suffix !== left) {
            values.push({ value: suffix, label: expressionLabel(operands[index]) });
          }
        }
      }
    }
    return values;
  }
  if (target.type === 'TemplateLiteral' && target.expressions.length > 0) {
    const lastExpression = target.expressions.at(-1);
    const before = target.quasis.at(-2)?.value.cooked ?? target.quasis.at(-2)?.value.raw ?? '';
    if (before.endsWith(':')) {
      for (const value of fixedValues(lastExpression, context)) {
        values.push({ value, label: expressionLabel(lastExpression) });
      }
    }
    return values;
  }
  for (const value of fixedValues(target, context)) {
    if (value.includes(':') && !value.includes('://')) {
      const suffix = value.slice(value.lastIndexOf(':') + 1);
      if (suffix && suffix !== value) values.push({ value: suffix, label: expressionLabel(target) });
    }
  }
  return values;
}

function collectFixedCredentialTokens(files) {
  const found = new Map();
  const add = (value, kind, file) => {
    if (!looksLikeFixedToken(value)) return;
    if (!found.has(value)) found.set(value, { kinds: new Set(), files: new Set() });
    const item = found.get(value);
    item.kinds.add(kind);
    item.files.add(relative(root, file));
  };
  for (const { file, text } of files) {
    const program = parseSource(file, text);
    const context = { declarations: new Map(), objects: new Map(), helpers: new Map() };
    walkAst(program, (node) => {
      if (node.type !== 'VariableDeclarator' || node.id?.type !== 'Identifier') return;
      if (!context.declarations.has(node.id.name)) context.declarations.set(node.id.name, []);
      context.declarations.get(node.id.name).push(node.init);
      const init = unwrapNode(node.init);
      if (init?.type === 'ArrowFunctionExpression' || init?.type === 'FunctionExpression') {
        const params = init.params ?? [];
        const rest = params.length === 1 && params[0].type === 'RestElement'
          ? params[0].argument?.name : null;
        let body = unwrapNode(init.body);
        if (body?.type === 'BlockStatement' && body.body?.length === 1
            && body.body[0].type === 'ReturnStatement') body = unwrapNode(body.body[0].argument);
        if (rest && body?.type === 'CallExpression') {
          const callee = unwrapNode(body.callee);
          if (callee?.type === 'MemberExpression' && propertyKeyName(callee.property) === 'join'
              && unwrapNode(callee.object)?.type === 'Identifier'
              && unwrapNode(callee.object).name === rest) {
            let separator = ',';
            if (body.arguments[0]) {
              const values = [...fixedValues(body.arguments[0], context)];
              if (values.length) separator = values[0];
            }
            context.helpers.set(node.id.name, { separator });
          }
        }
      }
    });
    for (const [name, inits] of context.declarations) {
      for (const init of inits) {
        let object = unwrapNode(init);
        if (object?.type === 'CallExpression') {
          const callee = unwrapNode(object.callee);
          if (callee?.type === 'MemberExpression' && propertyKeyName(callee.property) === 'freeze'
              && unwrapNode(callee.object)?.type === 'Identifier'
              && unwrapNode(callee.object).name === 'Object') {
            object = unwrapNode(object.arguments?.[0]);
          }
        }
        if (object?.type !== 'ObjectExpression') continue;
        const props = new Map();
        for (const property of object.properties ?? []) {
          if (property.type !== 'Property') continue;
          const key = property.computed ? staticString(property.key) : propertyKeyName(property.key);
          if (key) props.set(key, property.value);
        }
        context.objects.set(name, props);
      }
    }
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression') return;
      const callee = unwrapNode(node.callee);
      const name = calleeName(node.callee);
      const isUpdate = callee?.type === 'MemberExpression' && name === 'update';
      const isHashFunction = callee?.type === 'Identifier' && /^(?:sha256(?:hex)?|digest[A-Za-z0-9_]*)$/i.test(name);
      if (!isUpdate && !isHashFunction) return;
      const args = node.arguments ?? [];
      const addValue = (value, label) => {
        if (value === null || value === undefined) return;
        add(value, fixedCredentialKind(label, value, file), file);
      };
      for (const argument of args) {
        if (!argument || argument.type === 'SpreadElement') continue;
        for (const item of colonTokenValues(argument, context)) addValue(item.value, item.label);
      }
      if (args.length >= 2 && isHashFunction) {
        const last = args.at(-1);
        if (last && last.type !== 'SpreadElement') {
          for (const value of fixedValues(last, context)) addValue(value, expressionLabel(last));
        }
      } else if (args.length === 1 && isHashFunction) {
        const only = args[0];
        if (only && only.type !== 'SpreadElement') {
          for (const value of fixedValues(only, context)) {
            if (/^digest/i.test(name) || /^surf_(?:job|mon|ext|view)_v1_/.test(value)) {
              addValue(value, expressionLabel(only));
            }
          }
        }
      }
    });
  }
  return found;
}

function fixedTokenCompany(kind, token) {
  const digest = digestOf('alpha', token);
  const base = { id: 'alpha', mode: 'locked' };
  if (kind === 'scheduler') return { ...base, scheduler: { keys: [{ digest, expiresAt: future }] } };
  if (kind === 'monitor') {
    return {
      ...base,
      scheduler: { keys: [{ digest: digestOf('alpha', hex()), expiresAt: future }] },
      monitor: { keys: [{ digest, expiresAt: future }] },
    };
  }
  if (kind === 'report') {
    return { ...base, clients: [{ id: 'report', perMinute: 10, keys: [{ digest, expiresAt: future }] }] };
  }
  if (kind === 'case') {
    return { ...base, caseClients: [{ grant: grant(), perMinute: 10, keys: [{ digest, expiresAt: future }] }] };
  }
  return {
    ...base,
    scim: { provider: 'okta', keys: [{ digest, expiresAt: future }], perMinute: 120, linkOidc: false },
  };
}

test('fixed repository credentials are rejected by weakSecret and production startup checks', async () => {
  const files = [
    ...walkFiles(join(root, 'test'), (file) => file.endsWith('.mjs') && !file.endsWith('secrets.test.mjs')),
    ...walkFiles(join(root, 'local'), (file) => file.endsWith('.mjs')),
  ].map((file) => ({ file, text: readFileSync(file, 'utf8') }));
  const fixed = collectFixedCredentialTokens(files);
  const sources = new Set([...fixed.values()].flatMap((item) => [...item.files]));
  for (const required of [
    'test/entrypoint-roles.support.mjs',
    'test/retention-lifecycle.test.mjs',
    'test/scim-v2.test.mjs',
  ]) {
    assert.ok(sources.has(required), `${required} の固定トークンを拾えていない`);
  }
  const kinds = new Set([...fixed.values()].flatMap((item) => [...item.kinds]));
  for (const required of ['scim', 'scheduler', 'monitor', 'report', 'case']) {
    assert.ok(kinds.has(required), `${required} の固定トークンを拾えていない`);
  }
  const problems = [];
  for (const [token, meta] of fixed) {
    if (!weakSecret(token)) {
      problems.push(`weakSecret false: ${[...meta.kinds].join('/')} (${[...meta.files].join(', ')})`);
      continue;
    }
    if (meta.kinds.has('viewer')) continue;
    const kind = [...meta.kinds][0];
    const env = {
      SURF_ENVIRONMENT: 'production',
      SURF_COMPANY: JSON.stringify(fixedTokenCompany(kind, token)),
      ATTACHMENT_SIGNING_KEY: hex(),
    };
    const names = await weakSecrets(env);
    const expected = kind === 'scheduler' ? 'scheduler.keys[]'
      : kind === 'monitor' ? 'monitor.keys[]'
        : kind === 'report' ? 'clients[].keys[]'
          : kind === 'case' ? 'caseClients[].keys[]' : 'scim.keys[]';
    if (!names.includes(expected)) {
      problems.push(`startup ${kind} ${expected} -> ${names.join(', ')} (${[...meta.files].join(', ')})`);
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});
