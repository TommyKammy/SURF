import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { globSync, existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { developmentSettings } from '../src/environment.ts';
import { start } from '../local/runtime.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const startScript = join(root, 'local/start.mjs');
const distWorker = join(root, 'dist/index.js');

const safeCompany = {
  id: 'alpha',
  mode: 'locked',
  oidc: { issuer: 'https://idp.example.test' },
  oktaProvisioning: { baseUrl: 'https://api.example.test' },
};

function bindings(overrides = {}) {
  return {
    SURF_ENVIRONMENT: 'production',
    SURF_COMPANY: JSON.stringify(safeCompany),
    ...overrides,
  };
}

test('developmentSettings treats only exact development as development', () => {
  const unsafeCompany = JSON.stringify({ id: 'alpha', mode: 'demo' });
  for (const value of [undefined, '', 'production', 'Development', 'development ', 'development\n', 'dev']) {
    const result = developmentSettings({ SURF_ENVIRONMENT: value, SURF_COMPANY: unsafeCompany });
    assert.ok(result.length > 0, `${JSON.stringify(value)} must be checked as production`);
  }
  assert.deepEqual(
    developmentSettings({ SURF_ENVIRONMENT: 'development', SURF_COMPANY: unsafeCompany }),
    [],
  );
  assert.deepEqual(
    developmentSettings({ SURF_ENVIRONMENT: 'development' }),
    [],
  );
  assert.deepEqual(
    developmentSettings(bindings()),
    [],
  );
});

test('developmentSettings reports every development-only setting without values', () => {
  const secret = 'SECRET-VALUE-MUST-NOT-APPEAR-0123456789';
  const cases = [
    ['missing company', { SURF_COMPANY: undefined }],
    ['unreadable company JSON', { SURF_COMPANY: '{"mode":"locked"' }],
    ['non-object company JSON', { SURF_COMPANY: 'null' }],
    ['mode is not locked', { SURF_COMPANY: JSON.stringify({ ...safeCompany, mode: 'demo' }) }],
    ['mode is not locked even with disableLocalLogin', {
      SURF_COMPANY: JSON.stringify({
        ...safeCompany,
        mode: 'demo',
        oidc: { issuer: 'https://idp.example.test', disableLocalLogin: true },
      }),
    }],
    ['channelDemo', { SURF_COMPANY: JSON.stringify({ ...safeCompany, channelDemo: true }) }],
    ['contractorDemo', { SURF_COMPANY: JSON.stringify({ ...safeCompany, contractorDemo: true }) }],
    ['SURF_MONITOR_DEMO', { SURF_MONITOR_DEMO: '1' }],
    ['SURF_DIALOG_COMPARISON', { SURF_DIALOG_COMPARISON: '{"dialogue":true}' }],
    ['http OIDC issuer', {
      SURF_COMPANY: JSON.stringify({
        ...safeCompany,
        oidc: { issuer: 'http://127.0.0.1:9999', clientSecret: secret },
      }),
    }],
    ['http oktaProvisioning.baseUrl', {
      SURF_COMPANY: JSON.stringify({
        ...safeCompany,
        oktaProvisioning: { baseUrl: 'http://127.0.0.1:9999', apiToken: secret },
      }),
    }],
  ];
  for (const [label, overrides] of cases) {
    const result = developmentSettings(bindings(overrides));
    assert.ok(result.length > 0, label);
    assert.ok(result.every((name) => typeof name === 'string' && name.length > 0), label);
    assert.ok(!result.join(' ').includes(secret), label);
  }
  assert.deepEqual(
    developmentSettings(bindings({ SURF_ENVIRONMENT: 'production' })),
    [],
  );
});

// Close a server that must not have started, so a failure ends the test at once.
async function refusedStart(options) {
  const app = await start(options);
  await app.mf.dispose();
}

async function pathState(path) {
  try {
    const info = await stat(path);
    if (!info.isDirectory()) return { type: 'file', content: await readFile(path, 'utf8') };
    const entries = (await readdir(path)).sort();
    const files = {};
    for (const entry of entries) {
      const entryPath = join(path, entry);
      const entryInfo = await stat(entryPath);
      files[entry] = entryInfo.isDirectory() ? await pathState(entryPath) : await readFile(entryPath, 'utf8');
    }
    return { type: 'directory', entries, files };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

test('start refuses production and unset environments before touching persistence', async (t) => {
  const cases = [
    { environment: '', company: undefined, reason: /SURF_COMPANY/ },
    { environment: 'production', company: undefined, reason: /SURF_COMPANY/ },
    { environment: '', company: { id: 'alpha', mode: 'demo' }, reason: /mode/ },
    { environment: 'production', company: { id: 'alpha', mode: 'demo' }, reason: /mode/ },
    { environment: 'Development', company: { id: 'alpha', mode: 'demo' }, reason: /Invalid SURF_ENVIRONMENT/ },
    { environment: 'development ', company: { id: 'alpha', mode: 'demo' }, reason: /Invalid SURF_ENVIRONMENT/ },
  ];
  for (const { environment, company, reason } of cases) {
    const base = await mkdtemp(join(tmpdir(), 'surf-environment-reject-'));
    t.after(() => rm(base, { recursive: true, force: true }));
    const persist = join(base, 'data');
    await assert.rejects(
      () => refusedStart({ environment, persist, company }),
      (error) => {
        assert.match(error.message, reason);
        if (!/Invalid SURF_ENVIRONMENT/.test(reason.source)) {
          assert.match(error.message, /docs\/environments\.md/);
          assert.match(error.message, /npm run dev/);
        }
        return true;
      },
    );
    assert.equal(await pathState(persist), null, `${JSON.stringify(environment)} must not create persistence`);
  }
});

test('start leaves existing persistence unchanged when production refuses a demo company', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-environment-existing-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const persist = join(base, 'data');
  await mkdir(persist);
  await writeFile(join(persist, 'marker.txt'), 'keep this byte-for-byte');
  const before = await pathState(persist);
  await assert.rejects(
    () => refusedStart({ environment: 'production', persist, company: { id: 'alpha', mode: 'demo' } }),
    /mode/,
  );
  assert.deepEqual(await pathState(persist), before);
});

test('start allows production with a locked company and https OIDC while local login stays closed', async () => {
  const base = await mkdtemp(join(tmpdir(), 'surf-environment-production-'));
  let app;
  try {
    app = await start({
      environment: 'production',
      persist: join(base, 'data'),
      company: {
        id: 'alpha',
        mode: 'locked',
        oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'production-client' },
      },
    });
    const origin = app.url.origin;
    const loginResponse = await fetch(origin + '/api/v1/local/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'admin' }),
    });
    assert.equal(loginResponse.status, 404);
    const accountsResponse = await fetch(origin + '/api/v1/local/accounts');
    assert.equal(accountsResponse.status, 404);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'), 0);
  } finally {
    await app?.mf.dispose();
    await rm(base, { recursive: true, force: true });
  }
});

async function sqliteBatch(db, sql, source) {
  const parts = splitSqlStatements(sql, source);
  await db.batch(parts.map((part) => db.prepare(part)));
}

async function standaloneWorker(environment) {
  const bindings = { ATTACHMENT_SIGNING_KEY: 'local-test-only-signing-key-32-bytes-minimum' };
  if (environment !== undefined) bindings.SURF_ENVIRONMENT = environment;
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      cf: false,
      compatibilityDate: '2026-12-08',
      compatibilityFlags: ['fetch_redirect_error'],
      modules: [{ type: 'ESModule', path: distWorker }],
      modulesRoot: root,
      d1Databases: { DB: 'surf-environment-' + crypto.randomUUID() },
      r2Buckets: { ATTACHMENTS: 'surf-environment-' + crypto.randomUUID() },
      bindings,
      assets: {
        directory: join(root, 'public'),
        binding: 'ASSETS',
        run_worker_first: true,
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
      },
    }),
    telemetry: { enabled: false },
    enableDevRegistry: false,
  });
  try {
    const url = await mf.ready;
    const db = await mf.getD1Database('DB');
    const migrationRoot = join(root, 'migrations');
    const migrations = (await readdir(migrationRoot)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
    for (const file of migrations) {
      await sqliteBatch(db, await readFile(join(migrationRoot, file), 'utf8'), file);
    }
    for (const file of ['seed.sql', 'catalog-seed.sql', 'fulfillment-seed.sql']) {
      await sqliteBatch(db, await readFile(join(root, 'local', file), 'utf8'), file);
    }
    return { mf, url, db };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

test('standalone Worker rejects all requests when production settings are active', async () => {
  const routes = [
    ['GET', '/'],
    ['GET', '/app.js'],
    ['GET', '/api/v1/local/accounts'],
    ['POST', '/api/v1/local/login', JSON.stringify({ persona: 'admin' })],
    ['GET', '/api/v1/me'],
    ['GET', '/api/v1/external/summary'],
    ['GET', '/api/v1/external/incidents'],
    ['GET', '/api/v1/scim/v2/Users'],
    ['GET', '/api/v1/auth/sso/start'],
    ['GET', '/policy-ocr/language'],
    ['GET', '/company/alpha'],
  ];
  for (const environment of [undefined, 'production', 'Development']) {
    const site = await standaloneWorker(environment);
    try {
      const origin = site.url.origin;
      const sessionsBefore = await site.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
      for (const [method, path, body] of routes) {
        const response = await site.mf.dispatchFetch(origin + path, {
          method,
          headers: {
            origin,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          body,
          redirect: 'manual',
        });
        const label = `${environment ?? 'unset'} ${method} ${path}`;
        assert.equal(response.status, 503, label);
        const data = await response.json();
        assert.equal(data.code, 'ENVIRONMENT_NOT_ALLOWED', label);
        assert.equal(data.message, 'この環境では起動できない設定です。', label);
      }
      assert.equal(
        await site.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'),
        sessionsBefore,
        `${environment ?? 'unset'} must not create sessions`,
      );
    } finally {
      await site.mf.dispose();
    }
  }
});

test('standalone Worker allows local login when SURF_ENVIRONMENT is development', async () => {
  const site = await standaloneWorker('development');
  try {
    const origin = site.url.origin;
    const before = await site.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n');
    const loginResponse = await site.mf.dispatchFetch(origin + '/api/v1/local/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'admin' }),
    });
    assert.equal(loginResponse.status, 200);
    assert.match(loginResponse.headers.get('set-cookie') ?? '', /^surf_session(?:_alpha)?=/);
    assert.equal(
      await site.db.prepare('SELECT count(*) AS n FROM local_sessions').first('n'),
      before + 1,
    );
    const accountsResponse = await site.mf.dispatchFetch(origin + '/api/v1/local/accounts');
    assert.equal(accountsResponse.status, 200);
  } finally {
    await site.mf.dispose();
  }
});

function cleanEnvironment(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('SURF_')) delete env[key];
  }
  return { ...env, ...overrides };
}

function captureChild(child) {
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exited = new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  return { exited, output: () => ({ stdout, stderr }) };
}

async function waitForExit(child, exited, timeoutMs) {
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  try {
    return await exited;
  } finally {
    clearTimeout(timer);
  }
}

test('start.mjs rejects unset and production environments with a short error and no persistence', async (t) => {
  for (const environment of [undefined, 'production']) {
    const base = await mkdtemp(join(tmpdir(), 'surf-start-environment-'));
    t.after(() => rm(base, { recursive: true, force: true }));
    const persist = join(base, 'data');
    const overrides = {
      SURF_COMPANY_ID: 'alpha',
      SURF_COMPANY_MODE: 'demo',
      SURF_PORT: '0',
      SURF_PERSIST: persist,
      SURF_OPERATIONS_RUNNER: '0',
    };
    if (environment !== undefined) overrides.SURF_ENVIRONMENT = environment;
    const child = spawn(process.execPath, [startScript], {
      cwd: root,
      env: cleanEnvironment(overrides),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const { exited, output } = captureChild(child);
    const result = await waitForExit(child, exited, 30000);
    const { stdout, stderr } = output();
    assert.equal(result.code, 1, `${environment ?? 'unset'}: ${stdout} ${stderr}`);
    assert.equal(stdout, '');
    const text = stderr.trim();
    assert.ok(text.length > 0 && text.length < 500, text);
    assert.doesNotMatch(text, /\n\s+at\s/);
    assert.match(text, /mode/);
    assert.match(text, /npm run dev/);
    assert.match(text, /docs\/environments\.md/);
    await assert.rejects(stat(persist), (error) => error.code === 'ENOENT');
  }
});

test('start.mjs starts development, logs in over HTTP and exits cleanly', async () => {
  const base = await mkdtemp(join(tmpdir(), 'surf-start-development-'));
  const child = spawn(process.execPath, [startScript], {
    cwd: root,
    env: cleanEnvironment({
      SURF_ENVIRONMENT: 'development',
      SURF_COMPANY_ID: 'alpha',
      SURF_COMPANY_MODE: 'demo',
      SURF_PORT: '0',
      SURF_PERSIST: join(base, 'data'),
      SURF_OPERATIONS_RUNNER: '0',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { exited, output } = captureChild(child);
  try {
    let origin = '';
    const deadline = Date.now() + 30000;
    while (!origin) {
      const { stdout, stderr } = output();
      if (child.exitCode !== null) assert.fail(`start.mjs exited early: ${stdout} ${stderr}`);
      const match = /SURF ITSM\s+\|\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
      if (match) origin = match[1];
      else if (Date.now() > deadline) assert.fail(`start.mjs did not become ready: ${stdout} ${stderr}`);
      else await delay(50);
    }
    const { stdout } = output();
    assert.match(stdout, /ローカルデモ/);
    assert.match(stdout, /development/);
    const loginResponse = await fetch(origin + '/api/v1/local/login', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'admin' }),
    });
    assert.equal(loginResponse.status, 200, await loginResponse.text());
    assert.match(loginResponse.headers.get('set-cookie') ?? '', /^surf_session(?:_alpha)?=/);
    child.kill('SIGTERM');
    const result = await Promise.race([
      exited,
      delay(10000).then(() => null),
    ]);
    assert.ok(result, 'start.mjs did not exit after SIGTERM');
    assert.equal(result.code, 0, output().stderr);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(base, { recursive: true, force: true });
  }
});

function resolveImport(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  const candidates = [
    base,
    base + '.mjs',
    base + '.js',
    base + '.ts',
    join(base, 'index.mjs'),
    join(base, 'index.js'),
    join(base, 'index.ts'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const importCache = new Map();
function reachesStart(file) {
  if (importCache.has(file)) return importCache.get(file);
  importCache.set(file, false);
  let result = file === resolve(root, 'local/runtime.mjs');
  if (!result) {
    const source = readFileSync(file, 'utf8');
    const specs = new Set();
    for (const pattern of [
      /\b(?:import|export)\s+[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
      /\bimport\s*['"]([^'"]+)['"]/g,
      /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    ]) {
      for (const match of source.matchAll(pattern)) specs.add(match[1]);
    }
    for (const spec of specs) {
      const target = resolveImport(file, spec);
      if (target && reachesStart(target)) {
        result = true;
        break;
      }
    }
  }
  importCache.set(file, result);
  return result;
}

function expandEntry(token, cwd) {
  if (/[*?[\]]/.test(token)) {
    return globSync(token, { cwd }).map((path) => resolve(cwd, path));
  }
  return [resolve(cwd, token)];
}

function nodeCommands(script, cwd) {
  const commands = [];
  for (const segment of script.split(/\s*(?:&&|\|\||;)\s*/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    const index = tokens.indexOf('node');
    if (index === -1) continue;
    const before = tokens.slice(0, index);
    const args = tokens.slice(index + 1);
    const entries = [];
    if (args.includes('--test')) {
      const testIndex = args.indexOf('--test');
      for (const token of args.slice(testIndex + 1)) {
        if (token.startsWith('-')) continue;
        entries.push(...expandEntry(token, cwd));
      }
    } else {
      let i = 0;
      while (i < args.length && args[i].startsWith('-')) i++;
      if (args[i]) entries.push(...expandEntry(args[i], cwd));
    }
    commands.push({ segment: segment.trim(), before, entries });
  }
  return commands;
}

test('package scripts reaching start() declare SURF_ENVIRONMENT=development', () => {
  const packagePath = join(root, 'package.json');
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  const reaching = [];
  for (const [name, script] of Object.entries(pkg.scripts)) {
    for (const command of nodeCommands(script, root)) {
      const files = command.entries.filter((file) => existsSync(file) && statSync(file).isFile());
      if (!files.some(reachesStart)) continue;
      reaching.push(name);
      assert.ok(
        command.before.includes('SURF_ENVIRONMENT=development'),
        `${name} must specify SURF_ENVIRONMENT=development on its node command: ${script}`,
      );
    }
  }
  assert.ok(reaching.length > 0);
});
