import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const vpnTicket = 'c0000000-0000-4000-8000-000000000001';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';

// Stage 4 is an isolated module until the router owner wires it. The test
// worker exposes the routes documented in assets-integration.md and delegates
// every other path to the real src/index.ts, so authentication, sessions and
// static assets are exercised without editing src/index.ts.
const workerSource = String.raw`
import index from './src/index.ts';
import {
  assetList, assetSummary, assetSuggest, assetOptions, assetRead, assetCreate, assetUpdate,
  assetAssign, assetLinkTicket, assetUnlinkTicket, ticketAssets, assetImportPreview, assetImport,
} from './src/assets.ts';
import { HttpError, json } from './src/http.ts';
import type { Context } from './src/store.ts';

const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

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
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function actorFor(db: D1DatabaseSession, session: string) {
  return db.prepare("SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()").bind(session).first();
}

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
  if (id === 'import' && action === 'preview' && parts.length === 3 && method === 'POST') return assetImportPreview(ctx);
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const assetRequest = url.pathname.startsWith('/api/v1/assets') ||
      /^\/api\/v1\/tickets\/[^/]+\/assets$/.test(url.pathname);
    if (!assetRequest) return index.fetch(request, env);
    const host = request.headers.get('host');
    if (!local.test(url.host) || (host !== null && !local.test(host))) return new Response(null, { status: 421 });
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    let actor: any = null;
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      actor = await actorFor(db, session);
      if (!actor) throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
      const ctx = { db, actor, request, correlation, session };
      const response = await route(ctx, url);
      if (!response) throw new HttpError(404, 'NOT_FOUND', '対象を表示できません。');
      const current = await actorFor(db, session);
      if (!current || current.authz_version !== actor.authz_version) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
      }
      return harden(response);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if ([401, 403, 404, 409, 500].includes(error.status)) {
        try {
          await db.prepare('INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at) VALUES (?,?,?,?,?)')
            .bind(correlation, actor ? actor.id : null, url.pathname.split('/')[3] ?? 'assets', error.code, new Date().toISOString()).run();
        } catch {
          // Keep the original error response if the audit insert is unavailable.
        }
      }
      return harden(json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, error.status));
    }
  },
};
`;

let app;
let dir;
let origin;
let requester;
let agent;
let platformAgent;
let admin;
const ids = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-assets-test-'));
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
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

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

async function login(persona) {
  const response = await call('local/login', null, { persona }, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const data = await response.json();
  assert.ok(response.ok, JSON.stringify(data));
  return data;
}

async function assetDetail(cookie, id) {
  return json(await call('assets/' + id, cookie));
}

async function dbFirst(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

async function count(sql, ...args) {
  return Number((await dbFirst(sql, ...args))?.n ?? 0);
}

test('asset and CMDB operations', async (t) => {
  await t.test('creates once, replays, and scopes reads to assignee or group', async () => {
    const input = {
      assetTag: 'PC-1001', name: '標準ノートPC', category: 'device', status: 'in_use',
      groupId: 'helpdesk', assignedUserId: 'requester', serialNumber: 'SN-001',
      location: '東京本社', notes: '受入試験',
    };
    const key = crypto.randomUUID();
    const created = await mutate('assets', admin, input, { key });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.replay, false);
    assert.ok(createdBody.operationId);
    ids.pc = createdBody.targetId;

    const replay = await mutate('assets', admin, input, { key });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.replay, true);
    assert.equal(replayBody.targetId, ids.pc);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE lower(asset_tag) = lower(?)', 'PC-1001'), 1);
    assert.equal(await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'created'", ids.pc), 1);

    assert.equal((await mutate('assets', admin, input)).status, 409);
    assert.equal((await mutate('assets', admin, { ...input, assetTag: 'BAD TAG' })).status, 400);
    assert.equal((await mutate('assets', admin, { ...input, category: 'unknown' })).status, 400);
    assert.equal((await mutate('assets', admin, { ...input, status: 'unknown' })).status, 400);
    assert.equal((await mutate('assets', requester, { ...input, assetTag: 'PC-REQ' })).status, 403);
    assert.equal((await mutate('assets', platformAgent, { ...input, assetTag: 'PC-PLAT' })).status, 403);

    const adminList = await json(await call('assets', admin));
    assert.ok(adminList.assets.some((asset) => asset.id === ids.pc));

    const requesterList = await json(await call('assets', requester));
    assert.deepEqual(requesterList.assets.map((asset) => asset.id), [ids.pc]);
    const requesterSummary = await json(await call('assets/summary', requester));
    assert.equal(requesterSummary.counts.total, 1);
    assert.equal(requesterSummary.counts.in_use, 1);
    const requesterDetail = await assetDetail(requester, ids.pc);
    assert.equal(requesterDetail.asset.can_manage, false);
    assert.equal(requesterDetail.asset.assignee, '佐藤 美咲');
    assert.equal(requesterDetail.history.some((entry) => entry.kind === 'created'), true);

    const agentList = await json(await call('assets', agent));
    assert.ok(agentList.assets.some((asset) => asset.id === ids.pc));
    assert.equal((await assetDetail(agent, ids.pc)).asset.can_manage, true);

    const hidden = await json(await call('assets', platformAgent));
    assert.equal(hidden.assets.some((asset) => asset.id === ids.pc), false);
    const hiddenSummary = await json(await call('assets/summary', platformAgent));
    assert.equal(hiddenSummary.counts.total, 0);
    assert.equal((await call('assets/' + ids.pc, platformAgent)).status, 404);
    assert.deepEqual((await json(await call('assets/suggest?q=PC-1001', platformAgent))).assets, []);
    assert.deepEqual((await json(await call('assets/suggest?q=PC-1001', requester))).assets.map((asset) => asset.id), [ids.pc]);

    assert.equal((await call('assets/options', requester)).status, 403);
    const agentOptions = await json(await call('assets/options', agent));
    assert.deepEqual(agentOptions.groups.map((group) => group.id), ['helpdesk']);
    assert.ok(agentOptions.users.some((user) => user.id === 'requester'));
    const adminOptions = await json(await call('assets/options', admin));
    assert.deepEqual(adminOptions.groups.map((group) => group.id).sort(), ['helpdesk', 'platform']);
  });

  await t.test('records status and assignee history and replays without a second version', async () => {
    const partial = await mutate('assets/' + ids.pc, agent, { version: 1, status: 'maintenance' }, { method: 'PATCH' });
    assert.equal(partial.status, 200);
    assert.equal((await partial.json()).version, 2);
    let detail = await assetDetail(requester, ids.pc);
    assert.equal(detail.asset.status, 'maintenance');
    const statusEntry = detail.history.find((entry) => entry.kind === 'status');
    assert.deepEqual(statusEntry.detail, { from: 'in_use', to: 'maintenance' });

    const updateKey = crypto.randomUUID();
    const update = {
      version: 2, name: '標準ノートPC', category: 'device', status: 'in_use',
      groupId: 'helpdesk', assignedUserId: 'agent', serialNumber: 'SN-001',
      location: '東京本社', notes: '更新済み',
    };
    const updated = await mutate('assets/' + ids.pc, agent, update, { method: 'PATCH', key: updateKey });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).version, 3);
    detail = await assetDetail(agent, ids.pc);
    assert.equal(detail.asset.version, 3);
    assert.equal(detail.asset.assignee, '青木 直樹');
    assert.equal(detail.history.some((entry) => entry.kind === 'status' && entry.detail.to === 'in_use'), true);
    const assigned = detail.history.find((entry) => entry.kind === 'assigned');
    assert.equal(assigned.from_user, '佐藤 美咲');
    assert.equal(assigned.to_user, '青木 直樹');
    assert.equal(detail.history.some((entry) => entry.kind === 'updated'), true);
    const historyCount = await count('SELECT count(*) AS n FROM asset_history WHERE asset_id = ?', ids.pc);

    const replay = await mutate('assets/' + ids.pc, agent, update, { method: 'PATCH', key: updateKey });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.replay, true);
    assert.equal(replayBody.version, 3);
    assert.equal(await count('SELECT count(*) AS n FROM asset_history WHERE asset_id = ?', ids.pc), historyCount);
    assert.equal(Number((await dbFirst('SELECT version FROM assets WHERE id = ?', ids.pc)).version), 3);

    assert.equal((await mutate('assets/' + ids.pc, agent, { version: 2, status: 'retired' }, { method: 'PATCH' })).status, 409);
    assert.equal((await mutate('assets/' + ids.pc, requester, { version: 3, notes: 'no' }, { method: 'PATCH' })).status, 404);
    assert.equal((await mutate('assets/' + ids.pc, platformAgent, { version: 3, notes: 'no' }, { method: 'PATCH' })).status, 404);

    const assignKey = crypto.randomUUID();
    const assign = await mutate('assets/' + ids.pc + '/assign', admin, { version: 3, userId: 'requester' }, { key: assignKey });
    assert.equal(assign.status, 200);
    const assignBody = await assign.json();
    assert.equal(assignBody.changed, true);
    assert.equal(assignBody.version, 4);
    const assignedCount = await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'assigned'", ids.pc);
    const assignReplay = await mutate('assets/' + ids.pc + '/assign', admin, { version: 3, userId: 'requester' }, { key: assignKey });
    assert.equal(assignReplay.status, 200);
    const assignReplayBody = await assignReplay.json();
    assert.equal(assignReplayBody.replay, true);
    assert.equal(assignReplayBody.version, 4);
    assert.equal(await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'assigned'", ids.pc), assignedCount);
    const noop = await (await mutate('assets/' + ids.pc + '/assign', admin, { version: 4, userId: 'requester' })).json();
    assert.equal(noop.changed, false);
    assert.equal(noop.version, 4);
    assert.equal((await mutate('assets/' + ids.pc + '/assign', admin, { version: 4, userId: 'missing' })).status, 400);
  });

  await t.test('links and unlinks a ticket from both directions with idempotent retries', async () => {
    const linkKey = crypto.randomUUID();
    const linked = await mutate('assets/' + ids.pc + '/tickets', agent, { ticketId: vpnTicket }, { key: linkKey });
    assert.equal(linked.status, 201);
    const linkedBody = await linked.json();
    assert.equal(linkedBody.linked, true);
    assert.equal(await count('SELECT count(*) AS n FROM asset_tickets WHERE asset_id = ? AND ticket_id = ?', ids.pc, vpnTicket), 1);
    const linkHistory = await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'ticket_link'", ids.pc);

    const linkReplay = await mutate('assets/' + ids.pc + '/tickets', agent, { ticketId: vpnTicket }, { key: linkKey });
    assert.equal(linkReplay.status, 200);
    const linkReplayBody = await linkReplay.json();
    assert.equal(linkReplayBody.replay, true);
    assert.equal(linkReplayBody.linked, true);
    assert.equal(await count('SELECT count(*) AS n FROM asset_tickets WHERE asset_id = ? AND ticket_id = ?', ids.pc, vpnTicket), 1);
    assert.equal(await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'ticket_link'", ids.pc), linkHistory);
    assert.equal((await mutate('assets/' + ids.pc + '/tickets', agent, { ticketId: vpnTicket })).status, 409);

    const assetView = await assetDetail(agent, ids.pc);
    assert.deepEqual(assetView.tickets.map((ticket) => ticket.id), [vpnTicket]);
    assert.equal(assetView.tickets[0].kind, 'incident');
    const linkEntry = assetView.history.find((entry) => entry.kind === 'ticket_link');
    assert.equal(linkEntry.detail.kind, 'incident');

    const ticketView = await json(await call('tickets/' + vpnTicket + '/assets', agent));
    assert.deepEqual(ticketView.assets.map((asset) => asset.id), [ids.pc]);
    const requesterTicketView = await json(await call('tickets/' + vpnTicket + '/assets', requester));
    assert.deepEqual(requesterTicketView.assets.map((asset) => asset.id), [ids.pc]);
    assert.equal((await call('tickets/' + vpnTicket + '/assets', platformAgent)).status, 404);
    assert.equal((await mutate('assets/' + ids.pc + '/tickets', agent, { ticketId: platformTicket })).status, 404);
    assert.equal((await mutate('assets/' + ids.pc + '/tickets', platformAgent, { ticketId: vpnTicket })).status, 404);
    assert.equal((await mutate('assets/' + ids.pc + '/tickets', agent, { ticketId: 'invalid' })).status, 400);

    const unlinkKey = crypto.randomUUID();
    const unlinked = await mutate('assets/' + ids.pc + '/tickets/unlink', agent, { ticketId: vpnTicket }, { key: unlinkKey });
    assert.equal(unlinked.status, 200);
    assert.equal((await unlinked.json()).linked, false);
    assert.equal(await count('SELECT count(*) AS n FROM asset_tickets WHERE asset_id = ? AND ticket_id = ?', ids.pc, vpnTicket), 0);
    const unlinkHistory = await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'ticket_unlink'", ids.pc);
    const unlinkReplay = await mutate('assets/' + ids.pc + '/tickets/unlink', agent, { ticketId: vpnTicket }, { key: unlinkKey });
    assert.equal(unlinkReplay.status, 200);
    assert.equal((await unlinkReplay.json()).replay, true);
    assert.equal(await count('SELECT count(*) AS n FROM asset_tickets WHERE asset_id = ? AND ticket_id = ?', ids.pc, vpnTicket), 0);
    assert.equal(await count("SELECT count(*) AS n FROM asset_history WHERE asset_id = ? AND kind = 'ticket_unlink'", ids.pc), unlinkHistory);
    assert.equal((await mutate('assets/' + ids.pc + '/tickets/unlink', agent, { ticketId: vpnTicket })).status, 404);
  });

  await t.test('previews, imports and re-imports CSV without deleting unrelated assets', async () => {
    const platformAsset = await json(await mutate('assets', admin, {
      assetTag: 'SRV-2001', name: '基盤サーバー', category: 'service', status: 'in_use',
      groupId: 'platform', assignedUserId: 'platform-agent',
    }));
    ids.platform = platformAsset.targetId;

    const csv = '\uFEFF資産ID,名称,分類,状態,担当グループ,利用者,シリアル番号,設置場所,備考\n'
      + 'PC-1001,標準ノートPC,端末,保守中,IT ヘルプデスク,agent,SN-001,東京本社,CSV 更新\n'
      + 'PC-1002,"新規ノート, 14インチ",デバイス,在庫,helpdesk,,SN-002,大阪,"複数行\nメモ"\n'
      + 'BAD TAG,不正,foo,unknown,unknown,missing,,,\n'
      + 'PC-1002,重複行,端末,在庫,helpdesk,,,,\n';
    const preview = await json(await mutate('assets/import/preview', admin, { csv, hasHeader: true }));
    assert.deepEqual(preview.summary, { total: 4, valid: 2, invalid: 2, create: 1, update: 1, unchanged: 0 });
    assert.equal(preview.rows[0].action, 'update');
    assert.equal(preview.rows[0].changes.some((change) => change.field === 'status'), true);
    assert.equal(preview.rows[1].action, 'create');
    assert.equal(preview.rows[2].action, 'invalid');
    assert.equal(preview.rows[2].errors.length >= 3, true);
    assert.equal(preview.rows[3].action, 'invalid');
    assert.equal(preview.rows[3].errors.some((error) => /重複/.test(error.message)), true);

    const importKey = crypto.randomUUID();
    const imported = await mutate('assets/import', admin, { csv, hasHeader: true }, { key: importKey });
    assert.equal(imported.status, 200);
    const importBody = await imported.json();
    assert.equal(importBody.replay, false);
    assert.deepEqual(importBody.summary, preview.summary);
    assert.equal(importBody.skipped, 2);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'PC-1002'), 1);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'BAD TAG'), 0);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE id = ?', ids.platform), 1);
    const importedRow = await dbFirst('SELECT * FROM assets WHERE asset_tag = ?', 'PC-1002');
    assert.equal(importedRow.name, '新規ノート, 14インチ');
    assert.equal(importedRow.status, 'in_stock');
    assert.equal(importedRow.group_id, 'helpdesk');
    assert.match(importedRow.notes, /複数行\nメモ/);
    const updatedRow = await dbFirst('SELECT * FROM assets WHERE id = ?', ids.pc);
    assert.equal(updatedRow.status, 'maintenance');
    assert.equal(updatedRow.assigned_user_id, 'agent');
    assert.equal(updatedRow.notes, 'CSV 更新');
    assert.equal(updatedRow.version, 5);
    const importHistory = await dbFirst("SELECT * FROM asset_history WHERE asset_id = ? AND kind = 'import'", ids.pc);
    assert.ok(importHistory);
    assert.equal(importHistory.from_status, 'in_use');
    assert.equal(importHistory.to_status, 'maintenance');
    assert.equal(importHistory.from_user_id, 'requester');
    assert.equal(importHistory.to_user_id, 'agent');
    assert.equal(JSON.parse(importHistory.detail).changes.some((change) => change.field === 'assignedUserId'), true);
    const createdHistory = await dbFirst("SELECT * FROM asset_history WHERE asset_id = ? AND kind = 'created'", importedRow.id);
    assert.equal(JSON.parse(createdHistory.detail).source, 'csv');

    const versionBeforeReimport = Number((await dbFirst('SELECT version FROM assets WHERE id = ?', ids.pc)).version);
    const reimport = await json(await mutate('assets/import', admin, { csv, hasHeader: true }));
    assert.deepEqual(reimport.summary, { total: 4, valid: 2, invalid: 2, create: 0, update: 0, unchanged: 2 });
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'PC-1002'), 1);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE id = ?', ids.platform), 1);
    assert.equal(Number((await dbFirst('SELECT version FROM assets WHERE id = ?', ids.pc)).version), versionBeforeReimport);

    const replay = await mutate('assets/import', admin, { csv, hasHeader: true }, { key: importKey });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.replay, true);
    assert.deepEqual(replayBody.summary, preview.summary);
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'PC-1002'), 1);

    const headerless = 'PC-1003,地図端末,デバイス,利用中,helpdesk,requester,SN-003,名古屋,列対応\n';
    const mapped = await json(await mutate('assets/import', admin, {
      csv: headerless, hasHeader: false,
      mapping: { assetTag: 0, name: 1, category: 2, status: 3, groupId: 4, assignedUserId: 5, serialNumber: 6, location: 7, notes: 8 },
    }));
    assert.equal(mapped.summary.create, 1);
    const mappedRow = await dbFirst('SELECT * FROM assets WHERE asset_tag = ?', 'PC-1003');
    assert.equal(mappedRow.name, '地図端末');
    assert.equal(mappedRow.assigned_user_id, 'requester');
    assert.equal(mappedRow.location, '名古屋');

    assert.equal((await mutate('assets/import', admin, { csv: 'BAD TAG,不正,foo,unknown,unknown,,,,\n', hasHeader: false })).status, 400);
    assert.equal((await mutate('assets/import/preview', admin, { csv: 'a,b\n"unclosed,c\n', hasHeader: true })).status, 400);
    assert.equal((await mutate('assets/import/preview', requester, { csv, hasHeader: true })).status, 403);
    const limitedPreview = await json(await mutate('assets/import/preview', platformAgent, { csv, hasHeader: true }));
    assert.equal(limitedPreview.summary.valid, 0);
    assert.equal((await mutate('assets/import', platformAgent, { csv, hasHeader: true })).status, 400);
  });

  await t.test('rolls back an import batch when one write fails and keeps history append-only', async () => {
    const survivor = await json(await mutate('assets', admin, {
      assetTag: 'AT-1', name: '原子性テスト', category: 'device', status: 'in_stock', groupId: 'helpdesk',
    }));
    const historyBefore = await count('SELECT count(*) AS n FROM asset_history WHERE asset_id = ?', survivor.targetId);
    await app.db.prepare(`CREATE TRIGGER test_abort_asset BEFORE UPDATE ON assets
      WHEN NEW.name = 'atomic fail' BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
    const csv = 'assetTag,name,category,status,groupId\n'
      + 'AT-1,atomic fail,device,in_stock,helpdesk\n'
      + 'AT-2,should rollback,device,in_stock,helpdesk\n';
    const key = crypto.randomUUID();
    try {
      assert.equal((await mutate('assets/import', admin, { csv, hasHeader: true }, { key })).status, 500);
    } finally {
      await app.db.prepare('DROP TRIGGER test_abort_asset').run();
    }
    assert.equal(await count('SELECT count(*) AS n FROM assets WHERE asset_tag = ?', 'AT-2'), 0);
    assert.equal((await dbFirst('SELECT name FROM assets WHERE id = ?', survivor.targetId)).name, '原子性テスト');
    assert.equal(await count('SELECT count(*) AS n FROM operations WHERE operation_id = ?', key), 0);
    assert.equal(await count('SELECT count(*) AS n FROM asset_history WHERE asset_id = ?', survivor.targetId), historyBefore);

    const history = await dbFirst('SELECT id FROM asset_history WHERE asset_id = ? LIMIT 1', survivor.targetId);
    await assert.rejects(app.db.prepare('UPDATE asset_history SET kind = ? WHERE id = ?').bind('updated', history.id).run());
    await assert.rejects(app.db.prepare('DELETE FROM asset_history WHERE id = ?').bind(history.id).run());
  });

  await t.test('keeps lists, suggestions and summaries inside the caller visibility', async () => {
    const assigned = await json(await mutate('assets/' + ids.platform + '/assign', admin, { version: 1, userId: 'platform-agent' }));
    assert.equal(assigned.changed, false);
    const agentList = await json(await call('assets', agent));
    assert.deepEqual(agentList.assets.map((asset) => asset.asset_tag).sort(), ['AT-1', 'PC-1001', 'PC-1002', 'PC-1003']);
    const platformList = await json(await call('assets', platformAgent));
    assert.deepEqual(platformList.assets.map((asset) => asset.asset_tag), ['SRV-2001']);
    const platformSummary = await json(await call('assets/summary', platformAgent));
    assert.equal(platformSummary.counts.total, 1);
    assert.equal(platformSummary.counts.in_use, 1);
    assert.equal(platformSummary.byCategory.find((entry) => entry.category === 'service').count, 1);

    assert.equal((await call('assets/suggest?q=PC&ticketId=nope', agent)).status, 400);
    assert.equal((await call('assets/suggest?q=PC&ticketId=00000000-0000-4000-8000-000000000000', agent)).status, 404);
    assert.deepEqual((await json(await call('assets/suggest?q=SRV', platformAgent))).assets.map((asset) => asset.asset_tag), ['SRV-2001']);
    assert.deepEqual((await json(await call('assets/suggest?q=PC', platformAgent))).assets, []);
    await json(await mutate('assets/' + ids.platform + '/tickets', platformAgent, { ticketId: platformTicket }));
    assert.deepEqual((await json(await call('assets/suggest?q=SRV&ticketId=' + platformTicket, platformAgent))).assets, []);
    assert.deepEqual((await json(await call('assets/suggest?q=SRV', platformAgent))).assets.map((asset) => asset.asset_tag), ['SRV-2001']);
    assert.equal((await call('assets/suggest', agent)).status, 200);
    assert.equal((await call('assets?status=lost', agent)).status, 400);
    assert.equal((await call('assets?category=lost', agent)).status, 400);
  });

  await t.test('serves a complete, escaping UI module', async () => {
    const response = await fetch(origin + '/assets-ui.js');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    const ui = await import('../public/assets-ui.js');
    const params = new URLSearchParams('q=%3Cscript%3E');
    const page = ui.assetsPage(params, {
      assets: [{
        id: 'asset-1', asset_tag: 'PC-<tag>', name: '<img src=x onerror=alert(1)>', category: 'device',
        status: 'in_use', group_id: 'helpdesk', group_name: 'IT ヘルプデスク', assignee: '<b>担当</b>',
      }],
      counts: { total: 1, in_use: 1, in_stock: 0, maintenance: 0, retired: 0, unassigned: 0, linked: 0 },
      options: { groups: [{ id: 'helpdesk', name: 'IT ヘルプデスク' }], users: [{ id: 'agent', name: '青木 直樹' }] },
      truncated: false,
    }, { role: 'agent' });
    assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(page, /PC-&lt;tag&gt;/);
    assert.doesNotMatch(page, /<img src=x/);
    assert.match(page, /data-action="asset-create"/);

    const createForm = ui.assetForm({}, { groups: [{ id: 'helpdesk', name: 'IT ヘルプデスク' }], users: [] }, true);
    assert.match(createForm, /name="assetTag"/);
    const editForm = ui.assetForm({
      id: 'asset-1', asset_tag: 'PC-1', name: '端末', category: 'device', status: 'in_use',
      group_id: 'helpdesk', version: 3,
    }, { groups: [], users: [] }, false);
    assert.doesNotMatch(editForm, /name="assetTag"/);
    assert.match(editForm, /data-version="3"/);

    const preview = ui.importPreview({
      summary: { total: 2, valid: 1, invalid: 1, create: 1, update: 0, unchanged: 0 },
      rows: [
        { line: 2, assetTag: 'PC-2', name: '<script>alert(1)</script>', action: 'create', errors: [], changes: [] },
        { line: 3, assetTag: 'BAD', name: '不正', action: 'invalid', errors: [{ field: 'status', message: '<b>状態</b>' }], changes: [] },
      ],
    }, { groups: [], users: [] });
    assert.match(preview, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(preview, /&lt;b&gt;状態&lt;\/b&gt;/);
    assert.match(preview, /data-action="asset-import-commit"/);

    const panel = ui.assetPanel({
      id: 'asset-1', asset_tag: 'PC-1', name: '端末', category: 'device', status: 'maintenance',
      group_name: 'IT ヘルプデスク', assignee: '青木 直樹', version: 2, updated_at: new Date().toISOString(),
      can_manage: true,
    }, [{ kind: 'status', actor: '青木 直樹', detail: { from: 'in_use', to: 'maintenance' }, occurred_at: new Date().toISOString() }],
    [{ id: vpnTicket, number: 1, kind: 'incident', title: 'VPN', status: 'open', linked_at: new Date().toISOString() }],
    { groups: [], users: [] }, { role: 'agent' });
    assert.match(panel, /状態変更/);
    assert.match(panel, /data-action="asset-unlink"/);
    assert.match(panel, /#tickets\?id=/);
  });
});
