import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
// Stage 4 is tested through the documented asset routes and the real
// session/actor checks. The normal entry is additionally covered by the
// supervisor replay script and test/module-routes.test.mjs, so an unrelated
// workstream cannot make this boundary suite fail.
const workerSource = String.raw`
import {
  assetAssign, assetCreate, assetImport, assetImportPreview, assetLinkTicket, assetList,
  assetOptions, assetRead, assetSummary, assetSuggest, assetUnlinkTicket, assetUpdate, ticketAssets,
} from './src/assets.ts';
import { HttpError, field, json, jsonInput, uuid } from './src/http.ts';
import type { Actor } from './src/identity.ts';
import type { Context } from './src/store.ts';

const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function route(ctx: Context, url: URL) {
  const parts = url.pathname.slice('/api/v1/'.length).split('/');
  const [collection, id, action, sub] = parts;
  const method = ctx.request.method;
  if (collection === 'tickets' && id && action === 'assets' && parts.length === 3 && method === 'GET') {
    return ticketAssets(ctx, id);
  }
  if (collection !== 'assets') return null;
  if (parts.length === 1) {
    if (method === 'GET') return assetList(ctx, url);
    if (method === 'POST') return assetCreate(ctx);
  }
  if (parts.length === 2 && method === 'GET') {
    if (id === 'summary') return assetSummary(ctx);
    if (id === 'suggest') return assetSuggest(ctx, url);
    if (id === 'options') return assetOptions(ctx, url);
  }
  if (id === 'import' && parts.length === 2 && method === 'POST') return assetImport(ctx);
  if (id === 'import' && action === 'preview' && parts.length === 3 && method === 'POST') {
    return assetImportPreview(ctx);
  }
  if (id && uuid.test(id)) {
    if (parts.length === 2) {
      if (method === 'GET') return assetRead(ctx, id);
      if (method === 'PATCH') return assetUpdate(ctx, id);
    }
    if (parts.length === 3 && method === 'POST') {
      if (action === 'assign') return assetAssign(ctx, id);
      if (action === 'tickets') return assetLinkTicket(ctx, id);
    }
    if (parts.length === 4 && action === 'tickets' && sub === 'unlink' && method === 'POST') {
      return assetUnlinkTicket(ctx, id);
    }
  }
  return null;
}

function harden(response: Response) {
  const hardened = new Response(response.body, response);
  hardened.headers.set('content-security-policy', policy);
  hardened.headers.set('x-content-type-options', 'nosniff');
  hardened.headers.set('referrer-policy', 'no-referrer');
  return hardened;
}

function cookie(request: Request) {
  return /(?:^|;\s*)surf_session=([a-f\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
}

async function digest(token: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function actorFor(db: D1DatabaseSession, session: string) {
  return db.prepare("SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()").bind(session).first<Actor>();
}

async function login(request: Request, db: D1DatabaseSession) {
  const body = await jsonInput(request, ['persona']);
  const id = field(body.persona, 'アカウント', 80);
  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const hash = await digest(token);
  const old = await digest(cookie(request));
  const result = await db.batch([
    db.prepare('DELETE FROM local_sessions WHERE expires_at <= unixepoch() OR token = ?').bind(old),
    db.prepare("INSERT INTO local_sessions(token,user_id,expires_at) SELECT ?,id,unixepoch() + 28800 FROM users WHERE id = ? AND issuer = 'urn:surf:local' AND active = 1").bind(hash, id),
  ]);
  if (result[1].meta.changes !== 1) throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
  const response = json({ ok: true });
  response.headers.set('set-cookie', 'surf_session=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800');
  return response;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const host = request.headers.get('host');
    if (!local.test(url.host) || (host !== null && !local.test(host))) return new Response(null, { status: 421 });
    if (!url.pathname.startsWith('/api/v1/')) return harden(json({ code: 'NOT_FOUND' }, 404));
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    let actor = null;
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      if (url.pathname === '/api/v1/local/login' && request.method === 'POST') {
        return harden(await login(request, db));
      }
      const session = await digest(cookie(request));
      actor = await actorFor(db, session);
      if (!actor) throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
      const ctx: Context = { db, actor, request, correlation, session };
      const response = await route(ctx, url);
      if (!response) throw new HttpError(404, 'NOT_FOUND', '対象を表示できません。');
      const current = await actorFor(db, session);
      if (!current || current.authz_version !== actor.authz_version) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
      }
      return harden(response);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if (error.status === 500) console.error(JSON.stringify({ correlation, code: error.code }));
      return harden(json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, error.status));
    }
  },
};
`;

let app;
let dir;
let origin;
let admin;
let agent;
let platformAgent;

function call(path, cookie, payload, { method, key } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) {
    headers.origin = origin;
    headers['content-type'] = 'application/json';
    if (key) headers['idempotency-key'] = key;
  }
  return fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, { key: crypto.randomUUID(), ...options });
}

async function body(response) {
  const data = await response.json();
  assert.ok(response.ok, JSON.stringify(data));
  return data;
}

async function login(persona) {
  const response = await call('local/login', null, { persona }, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function dbFirst(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

async function count(sql, ...args) {
  return Number((await dbFirst(sql, ...args))?.n ?? 0);
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function createCsv(prefix, count, { name = (index) => `PC ${index}`, status = 'in_stock' } = {}) {
  return 'assetTag,name,category,status,groupId\n'
    + Array.from({ length: count }, (_, index) =>
      `${prefix}-${index},${name(index)},device,${status},helpdesk`).join('\n');
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-asset-boundary-'));
  const worker = join(dir, 'worker.mjs');
  await build({
    stdin: {
      contents: workerSource,
      resolveDir: root,
      sourcefile: join(dir, 'worker.ts'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    outfile: worker,
    logLevel: 'silent',
  });
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: dir,
  });
  origin = app.url.origin;
  [admin, agent, platformAgent] = await Promise.all(
    ['admin', 'agent', 'platform-agent'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('asset import and update boundaries', async (t) => {
  await t.test('previews and commits 100 and 500 row CSV files through the asset routes', async () => {
    for (const total of [100, 500]) {
      const csv = createCsv(`R${total}`, total);
      const preview = await body(await mutate('assets/import/preview', admin, { csv, hasHeader: true }));
      assert.deepEqual(preview.summary, {
        total, valid: total, invalid: 0, create: total, update: 0, unchanged: 0,
      });
      assert.equal(preview.rows.length, total);
      const imported = await body(await mutate('assets/import', admin, { csv, hasHeader: true }));
      assert.deepEqual(imported.summary, preview.summary);
      assert.equal(imported.skipped, 0);
      assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag LIKE ?', `R${total}-%`), total);
    }
    assert.equal(await count(`SELECT count(*) AS n FROM asset_history h JOIN assets a ON a.id = h.asset_id
      WHERE a.asset_tag LIKE 'R500-%' AND h.kind = 'created'`), 500);
  });

  await t.test('commits a 500 row create/update/unchanged/invalid mix and reuses only its receipt', async () => {
    const rows = [];
    for (let index = 0; index < 200; index += 1) {
      rows.push(`R500-${index},Mixed ${index},device,in_use,helpdesk`);
    }
    for (let index = 200; index < 400; index += 1) {
      rows.push(`R500-${index},PC ${index},device,in_stock,helpdesk`);
    }
    for (let index = 400; index < 450; index += 1) {
      rows.push(`R500-${index},Invalid ${index},device,broken,helpdesk`);
    }
    for (let index = 450; index < 500; index += 1) {
      rows.push(`BAD TAG ${index},Invalid ${index},device,in_stock,helpdesk`);
    }
    const csv = 'assetTag,name,category,status,groupId\n' + rows.join('\n');
    const preview = await body(await mutate('assets/import/preview', admin, { csv, hasHeader: true }));
    assert.deepEqual(preview.summary, {
      total: 500, valid: 400, invalid: 100, create: 0, update: 200, unchanged: 200,
    });
    const key = crypto.randomUUID();
    const imported = await body(await mutate('assets/import', admin, { csv, hasHeader: true }, { key }));
    assert.deepEqual(imported.summary, preview.summary);
    assert.equal(imported.skipped, 100);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag LIKE ?', 'R500-%'), 500);
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag LIKE 'R500-%' AND version = 2`), 200);
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag LIKE 'R500-%' AND version = 1`), 300);
    assert.equal(await count(`SELECT count(*) AS n FROM asset_history h JOIN assets a ON a.id = h.asset_id
      WHERE a.asset_tag LIKE 'R500-%' AND h.kind = 'import'`), 200);

    const unchanged = await body(await mutate('assets/import', admin, { csv, hasHeader: true }));
    assert.deepEqual(unchanged.summary, {
      total: 500, valid: 400, invalid: 100, create: 0, update: 0, unchanged: 400,
    });
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag LIKE 'R500-%' AND version > 2`), 0);
    assert.equal(await count(`SELECT count(*) AS n FROM asset_history h JOIN assets a ON a.id = h.asset_id
      WHERE a.asset_tag LIKE 'R500-%' AND h.kind = 'import'`), 200);

    const replay = await body(await mutate('assets/import', admin, { csv, hasHeader: true }, { key }));
    assert.equal(replay.replay, true);
    assert.deepEqual(replay.summary, preview.summary);
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag LIKE 'R500-%' AND version > 2`), 0);
    assert.equal((await mutate('assets/import', admin, {
      csv: csv.replace('Mixed 0', 'Mixed changed'), hasHeader: true,
    }, { key })).status, 409);
  });

  await t.test('rolls back all 500 mixed writes when one row fails', async () => {
    const rows = Array.from({ length: 500 }, (_, index) =>
      `R500-${index},${index === 250 ? 'atomic-fail-500' : `TX ${index}`},device,maintenance,helpdesk`);
    const csv = 'assetTag,name,category,status,groupId\n' + rows.join('\n');
    await app.db.prepare(`CREATE TRIGGER test_abort_asset_boundary BEFORE UPDATE ON assets
      WHEN NEW.name = 'atomic-fail-500' BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
    const key = crypto.randomUUID();
    try {
      assert.equal((await mutate('assets/import', admin, { csv, hasHeader: true }, { key })).status, 500);
    } finally {
      await app.db.prepare('DROP TRIGGER test_abort_asset_boundary').run();
    }
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE name LIKE 'TX %'`), 0);
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag LIKE 'R500-%' AND version > 2`), 0);
    assert.equal(await count('SELECT count(*) AS n FROM operations WHERE operation_id = ?', key), 0);
    assert.equal(await count(`SELECT count(*) AS n FROM asset_history h JOIN assets a ON a.id = h.asset_id
      WHERE a.asset_tag LIKE 'R500-%' AND h.kind = 'import' AND json_extract(h.detail,'$.importId') IS NOT NULL`), 200);
  });

  await t.test('keeps a manual edit made after preview instead of overwriting it with the preview version', async () => {
    const created = await body(await mutate('assets', admin, {
      assetTag: 'CONCURRENT-1', name: 'Concurrent old', category: 'device', status: 'in_stock',
      groupId: 'helpdesk', notes: 'manual-old',
    }));
    const csv = 'assetTag,name,groupId\nCONCURRENT-1,Concurrent CSV,helpdesk\n';
    const preview = await body(await mutate('assets/import/preview', admin, { csv, hasHeader: true }));
    assert.equal(preview.summary.update, 1);
    const manual = await body(await mutate('assets/' + created.targetId, admin,
      { version: 1, notes: 'manual-new' }, { method: 'PATCH' }));
    assert.equal(manual.version, 2);
    const imported = await body(await mutate('assets/import', admin, { csv, hasHeader: true }));
    assert.equal(imported.summary.update, 1);
    const row = await dbFirst('SELECT * FROM assets WHERE id = ?', created.targetId);
    assert.equal(row.name, 'Concurrent CSV');
    assert.equal(row.notes, 'manual-new');
    assert.equal(row.version, 3);
  });

  await t.test('replays the originally accepted PATCH version without reverting later edits', async () => {
    const created = await body(await mutate('assets', admin, {
      assetTag: 'REPLAY-1', name: 'original', category: 'device', status: 'in_stock',
      groupId: 'helpdesk', assignedUserId: 'agent',
    }));
    const id = created.targetId;
    const firstKey = crypto.randomUUID();
    const first = await body(await mutate('assets/' + id, agent,
      { version: 1, name: 'first', notes: 'first-notes' }, { method: 'PATCH', key: firstKey }));
    assert.equal(first.version, 2);
    const second = await body(await mutate('assets/' + id, agent,
      { version: 2, notes: 'later' }, { method: 'PATCH' }));
    assert.equal(second.version, 3);

    const replay = await body(await mutate('assets/' + id, agent,
      { version: 1, name: 'first', notes: 'first-notes' }, { method: 'PATCH', key: firstKey }));
    assert.equal(replay.replay, true);
    assert.equal(replay.version, 2);
    let row = await dbFirst('SELECT * FROM assets WHERE id = ?', id);
    assert.equal(row.name, 'first');
    assert.equal(row.notes, 'later');
    assert.equal(row.version, 3);

    assert.equal((await mutate('assets/' + id, agent,
      { version: 1, name: 'different' }, { method: 'PATCH', key: firstKey })).status, 409);
    assert.equal((await mutate('assets/' + id, agent,
      { version: 1, name: 'first' }, { method: 'PATCH', key: firstKey })).status, 409);

    await app.db.prepare('DELETE FROM memberships WHERE user_id = ? AND group_id = ?')
      .bind('agent', 'helpdesk').run();
    try {
      assert.equal((await mutate('assets/' + id, agent,
        { version: 1, name: 'first', notes: 'first-notes' }, { method: 'PATCH', key: firstKey })).status, 403);
    } finally {
      await app.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)')
        .bind('agent', 'helpdesk').run();
    }
    const restored = await body(await mutate('assets/' + id, agent,
      { version: 1, name: 'first', notes: 'first-notes' }, { method: 'PATCH', key: firstKey }));
    assert.equal(restored.version, 2);
    row = await dbFirst('SELECT * FROM assets WHERE id = ?', id);
    assert.equal(row.version, 3);
  });

  await t.test('keeps receipts written before the stable fingerprint compatible', async () => {
    const created = await body(await mutate('assets', admin, {
      assetTag: 'LEGACY-1', name: 'legacy-old', category: 'device', status: 'in_stock',
      groupId: 'helpdesk',
    }));
    const id = created.targetId;
    const legacyKey = crypto.randomUUID();
    const legacyInput = [id, 1, 'legacy-new', 'device', 'in_stock', 'helpdesk',
      null, null, null, null];
    const legacyHash = digest(JSON.stringify(['asset.update', legacyInput]));
    await app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      crypto.randomUUID(), 'agent', legacyKey, 'asset.update', id, legacyHash,
      crypto.randomUUID(), new Date().toISOString(),
      JSON.stringify({ version: 2, changes: JSON.stringify({
        name: { from: 'legacy-old', to: 'legacy-new' },
      }) }),
    ).run();
    await app.db.prepare(`UPDATE assets SET name = 'legacy-new', version = 2, updated_at = ?
      WHERE id = ?`).bind(new Date().toISOString(), id).run();
    const later = await body(await mutate('assets/' + id, agent,
      { version: 2, notes: 'after-legacy' }, { method: 'PATCH' }));
    assert.equal(later.version, 3);
    const replay = await body(await mutate('assets/' + id, agent,
      { version: 1, name: 'legacy-new' }, { method: 'PATCH', key: legacyKey }));
    assert.equal(replay.replay, true);
    assert.equal(replay.version, 2);
    const row = await dbFirst('SELECT * FROM assets WHERE id = ?', id);
    assert.equal(row.name, 'legacy-new');
    assert.equal(row.notes, 'after-legacy');
    assert.equal(row.version, 3);
    assert.equal((await mutate('assets/' + id, agent,
      { version: 1, name: 'legacy-other' }, { method: 'PATCH', key: legacyKey })).status, 409);
  });

  await t.test('blocks new assignment and import after a support group is disabled', async () => {
    const created = await body(await mutate('assets', admin, {
      assetTag: 'GROUP-1', name: 'Platform asset', category: 'service', status: 'in_stock',
      groupId: 'platform',
    }));
    await app.db.prepare('UPDATE support_groups SET active = 0 WHERE id = ?').bind('platform').run();
    try {
      assert.equal((await mutate('assets', admin, {
        assetTag: 'GROUP-NEW', name: 'Blocked', category: 'device', status: 'in_stock',
        groupId: 'platform',
      })).status, 403);
      assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'GROUP-NEW'), 0);
      assert.equal((await mutate('assets/' + created.targetId + '/assign', admin,
        { version: 1, userId: 'platform-agent' })).status, 403);
      assert.equal((await mutate('assets/' + created.targetId, admin,
        { version: 1, notes: 'blocked' }, { method: 'PATCH' })).status, 403);
      const csv = 'assetTag,name,category,status,groupId\nGROUP-IMPORT,Blocked,device,in_stock,platform\n';
      const preview = await body(await mutate('assets/import/preview', admin, { csv, hasHeader: true }));
      assert.equal(preview.summary.valid, 0);
      assert.equal(preview.summary.invalid, 1);
      assert.equal((await mutate('assets/import', admin, { csv, hasHeader: true })).status, 400);
      assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'GROUP-IMPORT'), 0);
      const options = await body(await call('assets/options', admin));
      assert.equal(options.groups.some((group) => group.id === 'platform'), false);
      const unchanged = await dbFirst('SELECT * FROM assets WHERE id = ?', created.targetId);
      assert.equal(unchanged.version, 1);
      assert.equal(unchanged.notes, null);
    } finally {
      await app.db.prepare('UPDATE support_groups SET active = 1 WHERE id = ?').bind('platform').run();
    }
  });

  await t.test('resolves only referenced users when the directory is large', async () => {
    await app.db.prepare(`WITH RECURSIVE n(x) AS (
      SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 1200
    ) INSERT INTO users (id,issuer,subject,name,role,department,active)
      SELECT 'bulk-' || x, 'urn:surf:local', 'bulk-' || x,
        'Bulk User ' || x, 'requester', '総務', 1 FROM n`).run();
    const csv = 'assetTag,name,category,status,groupId,assignedUserId\n'
      + Array.from({ length: 500 }, (_, index) =>
        `BULK-${index},Bulk ${index},device,in_stock,helpdesk,Bulk User 1199`).join('\n');
    const preview = await body(await mutate('assets/import/preview', admin, { csv, hasHeader: true }));
    assert.deepEqual(preview.summary, {
      total: 500, valid: 500, invalid: 0, create: 500, update: 0, unchanged: 0,
    });
    const imported = await body(await mutate('assets/import', admin, { csv, hasHeader: true }));
    assert.deepEqual(imported.summary, preview.summary);
    assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag LIKE 'BULK-%'
      AND assigned_user_id = 'bulk-1199'`), 500);
  });
});
