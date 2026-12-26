import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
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
import { withDataCopy, withPersistence } from '../local/backup-snapshot.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import {
  applyAccessApply, exportAccessLedger, planAccessApply,
} from '../local/restore-access.mjs';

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

const lockedCompany = {
  id: 'alpha',
  mode: 'locked',
  oidc: { provider: 'okta', issuer: 'https://idp.example.test', clientId: 'production-client' },
};
const PRODUCTION_REFUSES_DEVELOPMENT =
  '開発用の架空のデータが入った保存先は、本番環境で起動できません。本番では新しい保存先を指定してください。開発で使う場合は SURF_ENVIRONMENT=development を指定してください。';
const DEVELOPMENT_REFUSES_PRODUCTION =
  '本番環境で作った保存先は、開発環境で起動できません。架空の利用者が混ざるためです。SURF_ENVIRONMENT=production を指定するか、開発用の別の保存先を指定してください。';

async function tableCount(db, table) {
  return Number(await db.prepare(`SELECT count(*) AS n FROM ${table}`).first('n'));
}

async function migrationsOf(db) {
  const { results } = await db.prepare('SELECT version FROM local_migrations ORDER BY version').all();
  return results.map((row) => row.version);
}

async function insertOidcUsers(db) {
  await db.batch([
    db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
      VALUES ('admin','https://idp.example.test','admin-subject','管理者','admin','IT')`),
    db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
      VALUES ('requester','https://idp.example.test','requester-subject','依頼者','requester','総務')`),
  ]);
}

async function insertLocalUser(db) {
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
    VALUES ('local-user','urn:surf:local','local-subject','画面登録利用者','requester','総務')`).run();
}

async function insertSession(db, userId, companyId = 'alpha') {
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = createHash('sha256').update(token).digest('hex');
  await db.batch([
    db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at)
      VALUES (?,?,unixepoch() + 28800)`).bind(hash, userId),
    db.prepare('INSERT INTO surf_oidc_sessions(token) VALUES (?)').bind(hash),
  ]);
  return { token, cookie: `surf_session_${companyId}=${token}` };
}

async function persistenceState(persist) {
  return withDataCopy(persist, {}, async ({ db }) => {
    const { results: schema } = await db.prepare(
      'SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name,tbl_name',
    ).all();
    const counts = {};
    for (const row of schema) {
      if (row.type !== 'table' || row.name.startsWith('sqlite_') || row.name.startsWith('_cf_')) continue;
      const quoted = '"' + row.name.replaceAll('"', '""') + '"';
      counts[row.name] = Number(await db.prepare(`SELECT count(*) AS n FROM ${quoted}`).first('n'));
    }
    return { schema, counts, migrations: await migrationsOf(db) };
  });
}

test('production starts empty with the production mark and no synthetic data', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-production-empty-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const persist = join(base, 'data');
  let app;
  try {
    app = await start({ environment: 'production', persist, company: lockedCompany });
    for (const table of [
      'users', 'tickets', 'replies', 'articles', 'memberships',
      'catalog_managers', 'catalog_owners', 'saas_licenses', 'saas_license_assignments',
    ]) {
      assert.equal(await tableCount(app.db, table), 0, table);
    }
    const migrations = await migrationsOf(app.db);
    assert.ok(migrations.includes('local-production-v1'));
    for (const seed of [
      'local-seed-v1', 'local-catalog-seed-v1', 'local-fulfillment-seed-v1', 'local-license-seed-v1',
    ]) {
      assert.ok(!migrations.includes(seed), seed);
    }
    const files = (await readdir(join(root, 'migrations')))
      .filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
    for (const file of files) assert.ok(migrations.includes(file), file);
    for (const table of ['support_groups', 'departments', 'catalog_items', 'catalog_revisions']) {
      assert.ok(await tableCount(app.db, table) > 0, table);
    }
  } finally {
    await app?.mf.dispose();
  }
});

test('production keeps only users added to an empty store across restarts', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-production-users-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const persist = join(base, 'data');
  const emptyTables = [
    'tickets', 'replies', 'articles', 'memberships',
    'catalog_managers', 'catalog_owners', 'saas_licenses', 'saas_license_assignments',
  ];
  let app;
  try {
    app = await start({ environment: 'production', persist, company: lockedCompany });
    await insertOidcUsers(app.db);
    await app.mf.dispose();
    app = null;
    app = await start({ environment: 'production', persist, company: lockedCompany });
    assert.equal(await tableCount(app.db, 'users'), 2);
    assert.deepEqual(
      (await app.db.prepare('SELECT id,issuer FROM users ORDER BY id').all()).results,
      [
        { id: 'admin', issuer: 'https://idp.example.test' },
        { id: 'requester', issuer: 'https://idp.example.test' },
      ],
    );
    for (const table of emptyTables) assert.equal(await tableCount(app.db, table), 0, table);
    await insertLocalUser(app.db);
    await app.mf.dispose();
    app = null;
    app = await start({ environment: 'production', persist, company: lockedCompany });
    assert.equal(await tableCount(app.db, 'users'), 3);
    assert.equal(
      await app.db.prepare("SELECT count(*) AS n FROM users WHERE issuer = 'urn:surf:local'").first('n'),
      1,
    );
    for (const table of emptyTables) assert.equal(await tableCount(app.db, table), 0, table);
  } finally {
    await app?.mf.dispose();
  }
});

test('production sessions read main screens without 500 and requester creates a ticket', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-production-screens-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const persist = join(base, 'data');
  let app;
  try {
    app = await start({ environment: 'production', persist, company: lockedCompany });
    await insertOidcUsers(app.db);
    await insertLocalUser(app.db);
    const sessions = {
      admin: await insertSession(app.db, 'admin'),
      requester: await insertSession(app.db, 'requester'),
    };
    const routes = [
      '/api/v1/me',
      '/api/v1/home',
      '/api/v1/home/portal?page=1',
      '/api/v1/home/metrics',
      '/api/v1/home/recent',
      '/api/v1/home/today',
      '/api/v1/tickets',
      '/api/v1/tickets?due=any',
      '/api/v1/tickets/views',
      '/api/v1/articles',
      '/api/v1/desk/queues',
      '/api/v1/desk/labels',
      '/api/v1/catalog',
      '/api/v1/requests?mode=mine',
      '/api/v1/requests?mode=approval',
      '/api/v1/requests?mode=all',
      '/api/v1/users?status=active',
      '/api/v1/departments',
      '/api/v1/groups',
      '/api/v1/sla/settings',
      '/api/v1/sla/alerts?state=open',
      '/api/v1/assignment-options',
      '/api/v1/assets',
      '/api/v1/assets/summary',
      '/api/v1/assets/options',
      '/api/v1/licenses?view=all',
      '/api/v1/reports',
      '/api/v1/audit',
      '/api/v1/inbox',
      '/api/v1/governance/status',
    ];
    const origin = app.url.origin;
    for (const [role, session] of Object.entries(sessions)) {
      for (const path of routes) {
        const response = await fetch(origin + path, {
          headers: { origin, cookie: session.cookie },
        });
        const text = await response.text();
        assert.notEqual(response.status, 401, `${role} GET ${path}: ${text}`);
        assert.ok(response.status < 500, `${role} GET ${path}: ${response.status} ${text}`);
      }
    }
    const created = await fetch(origin + '/api/v1/tickets', {
      method: 'POST',
      headers: {
        origin,
        cookie: sessions.requester.cookie,
        'content-type': 'application/json',
        'idempotency-key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        title: '本番の起動確認', description: '開発用の初期データを含まない保存先での起票です。',
        category: 'other', impact: 2, urgency: 2,
      }),
    });
    const createdText = await created.text();
    assert.ok([200, 201].includes(created.status), `${created.status} ${createdText}`);
  } finally {
    await app?.mf.dispose();
  }
});

test('start refuses stores created under the other environment without changes', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-environment-cross-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  let app;
  try {
    const devPersist = join(base, 'dev');
    app = await start({ environment: 'development', persist: devPersist, company: lockedCompany });
    await app.mf.dispose();
    app = null;
    const devBefore = await persistenceState(devPersist);
    await assert.rejects(
      () => refusedStart({ environment: 'production', persist: devPersist, company: lockedCompany }),
      (error) => {
        assert.equal(error.message, PRODUCTION_REFUSES_DEVELOPMENT);
        return true;
      },
    );
    assert.deepEqual(await persistenceState(devPersist), devBefore);
    app = await start({ environment: 'development', persist: devPersist, company: lockedCompany });
    await app.mf.dispose();
    app = null;

    const prodPersist = join(base, 'prod');
    app = await start({ environment: 'production', persist: prodPersist, company: lockedCompany });
    await app.mf.dispose();
    app = null;
    const prodBefore = await persistenceState(prodPersist);
    await assert.rejects(
      () => refusedStart({ environment: 'development', persist: prodPersist, company: lockedCompany }),
      (error) => {
        assert.equal(error.message, DEVELOPMENT_REFUSES_PRODUCTION);
        return true;
      },
    );
    assert.deepEqual(await persistenceState(prodPersist), prodBefore);
    app = await start({ environment: 'production', persist: prodPersist, company: lockedCompany });
    assert.ok((await migrationsOf(app.db)).includes('local-production-v1'));
  } finally {
    await app?.mf.dispose();
  }
});

test('production mark alone refuses development and an empty store starts in both', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-environment-marker-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const partial = join(base, 'partial');
  await mkdir(partial, { recursive: true });
  await withPersistence(partial, {}, async ({ db }) => {
    await db.prepare('CREATE TABLE local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    await db.prepare("INSERT INTO local_migrations(version) VALUES ('local-production-v1')").run();
  });
  await assert.rejects(
    () => refusedStart({ environment: 'development', persist: partial }),
    (error) => {
      assert.equal(error.message, DEVELOPMENT_REFUSES_PRODUCTION);
      return true;
    },
  );
  let app;
  try {
    const emptyDev = join(base, 'empty-dev');
    await mkdir(emptyDev);
    app = await start({ environment: 'development', persist: emptyDev, company: lockedCompany });
    await app.mf.dispose();
    app = null;
    const emptyProd = join(base, 'empty-prod');
    await mkdir(emptyProd);
    app = await start({ environment: 'production', persist: emptyProd, company: lockedCompany });
    await app.mf.dispose();
    app = null;
  } finally {
    await app?.mf.dispose();
  }
});

test('development seeds keep their counts and carry no production mark', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-development-seeds-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const persist = join(base, 'data');
  let app;
  try {
    app = await start({ environment: 'development', persist });
    assert.equal(await tableCount(app.db, 'users'), 6);
    assert.equal(await tableCount(app.db, 'tickets'), 6);
    assert.equal(await tableCount(app.db, 'articles'), 4);
    assert.equal(await tableCount(app.db, 'saas_licenses'), 4);
    assert.equal(await tableCount(app.db, 'saas_license_assignments'), 13);
    const migrations = await migrationsOf(app.db);
    assert.ok(!migrations.includes('local-production-v1'));
    for (const seed of [
      'local-seed-v1', 'local-catalog-seed-v1', 'local-fulfillment-seed-v1', 'local-license-seed-v1',
    ]) {
      assert.ok(migrations.includes(seed), seed);
    }
  } finally {
    await app?.mf.dispose();
  }
});

test('restored production backup keeps the mark and refuses development', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-environment-restore-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const source = join(base, 'source');
  const backup = join(base, 'backup');
  const ledger = join(base, 'ledger.json');
  const target = join(base, 'restored');
  let app;
  try {
    app = await start({ environment: 'production', persist: source, company: lockedCompany });
    await app.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
      VALUES ('admin','https://idp.example.test','restore-admin','管理者','admin','IT')`).run();
    await app.mf.dispose();
    app = null;
    await createBackup({ source, destination: backup, label: 'environment mark restore' });
    await exportAccessLedger({ source, out: ledger, company: 'alpha' });
    const restored = await restoreBackup({ backup, target });
    assert.equal(restored.report.status, 'verified');
    const data = restored.data;
    const beforeApply = await withDataCopy(data, {}, ({ db }) => migrationsOf(db));
    assert.ok(beforeApply.includes('local-production-v1'));
    const plan = await planAccessApply({ data, ledger, actor: 'admin', company: 'alpha' });
    await applyAccessApply({
      data, ledger, actor: 'admin', company: 'alpha', confirm: plan.plan_sha256,
    });
    app = await start({ environment: 'production', persist: data, company: lockedCompany });
    assert.ok((await migrationsOf(app.db)).includes('local-production-v1'));
    await app.mf.dispose();
    app = null;
    const beforeRefusal = await persistenceState(data);
    await assert.rejects(
      () => refusedStart({ environment: 'development', persist: data, company: lockedCompany }),
      (error) => {
        assert.equal(error.message, DEVELOPMENT_REFUSES_PRODUCTION);
        return true;
      },
    );
    assert.deepEqual(await persistenceState(data), beforeRefusal);
  } finally {
    await app?.mf.dispose();
  }
});

async function assertStartScriptRefusal(t, { environment, persist, message }) {
  const child = spawn(process.execPath, [startScript], {
    cwd: root,
    env: cleanEnvironment({
      SURF_ENVIRONMENT: environment,
      SURF_COMPANY_ID: 'alpha',
      SURF_COMPANY_MODE: 'locked',
      SURF_OIDC: JSON.stringify(lockedCompany.oidc),
      SURF_PORT: '0',
      SURF_PERSIST: persist,
      SURF_OPERATIONS_RUNNER: '0',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const { exited, output } = captureChild(child);
  const result = await waitForExit(child, exited, 30000);
  const { stdout, stderr } = output();
  assert.equal(result.code, 1, `${stdout} ${stderr}`);
  assert.equal(stdout, '');
  const text = stderr.trim();
  assert.equal(text, message);
  assert.doesNotMatch(text, /\n\s+at\s/);
}

test('start.mjs reports only the environment mixup reason and exits 1', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'surf-environment-start-script-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const prodPersist = join(base, 'prod');
  const devPersist = join(base, 'dev');
  let app;
  try {
    app = await start({ environment: 'production', persist: prodPersist, company: lockedCompany });
    await app.mf.dispose();
    app = null;
    await assertStartScriptRefusal(t, {
      environment: 'development', persist: prodPersist, message: DEVELOPMENT_REFUSES_PRODUCTION,
    });
    app = await start({ environment: 'development', persist: devPersist, company: lockedCompany });
    await app.mf.dispose();
    app = null;
    await assertStartScriptRefusal(t, {
      environment: 'production', persist: devPersist, message: PRODUCTION_REFUSES_DEVELOPMENT,
    });
  } finally {
    await app?.mf.dispose();
  }
});
