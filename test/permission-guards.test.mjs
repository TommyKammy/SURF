import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createWorld, requestViaHttp, KEYS, EXCLUDED_TABLES,
} from './entrypoint-roles.support.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
if (typeof crypto.subtle.timingSafeEqual !== 'function') {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    value(a, b) {
      const left = new Uint8Array(a);
      const right = new Uint8Array(b);
      if (left.length !== right.length) return false;
      let diff = 0;
      for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
      return diff === 0;
    },
  });
}

let world;
let app;
let db;
let origin;
let baseCompany;
let directEnv;
let worker;
let tableNames = [];
let snapshotQueries = [];
let seq = 0;
const modules = new Map();

const nextId = prefix => `${prefix}-${++seq}-${randomUUID().slice(0, 8)}`;
const digest = value => createHash('sha256').update(value).digest('hex');

async function sourceModule(relative) {
  if (!modules.has(relative)) {
    const built = await build({
      entryPoints: [join(root, relative)],
      bundle: true, platform: 'node', format: 'esm', target: 'es2023', write: false,
    });
    const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
    modules.set(relative, import(url));
  }
  return modules.get(relative);
}

async function sourceOrWorker() {
  if (!worker) {
    const module = await import(pathToFileURL(join(root, 'dist/index.js')).href);
    worker = module.default;
  }
  return worker;
}

async function api(person, method, path, { body, rawBody, headers = {}, cookie } = {}) {
  const next = { ...headers };
  const alias = person === 'requester' ? 'owner'
    : person === 'manager' ? 'approver'
      : person === 'platform-agent' ? 'outsider' : person;
  const selected = cookie ?? (person ? world.cookies.company[alias] : undefined);
  if (selected) next.cookie = selected;
  if (method !== 'GET' && method !== 'HEAD') {
    next.origin = origin;
    next['idempotency-key'] ??= randomUUID();
  }
  let payload = rawBody;
  if (body !== undefined) {
    next['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const result = await requestViaHttp(origin, method, '/api/v1/' + path, next, payload, world.keepAlive);
  return new Response(result.text === '' ? null : result.text, { status: result.status });
}

async function success(response, status = 200) {
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { assert.fail(`invalid JSON ${response.status}: ${text.slice(0, 300)}`); }
  assert.equal(response.status, status, `${response.status}: ${text.slice(0, 500)}`);
  return data;
}

async function expectRefused(response, status, code, message) {
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { assert.fail(`invalid refusal JSON ${response.status}: ${text.slice(0, 300)}`); }
  assert.equal(response.status, status, `${response.status}: ${text.slice(0, 300)}`);
  assert.equal(data.code, code);
  if (message !== undefined) assert.equal(data.message, message);
  assert.equal(typeof data.correlationId, 'string');
  const events = await db.prepare(
    'SELECT reason_code FROM access_events WHERE correlation_id = ?',
  ).bind(data.correlationId).all();
  assert.ok(events.results.some(row => row.reason_code === code), JSON.stringify(events.results));
  return data;
}

function rowHash(rows) {
  return digest(rows.map(row => JSON.stringify(row)).sort().join('\n'));
}

async function businessState(exclude = []) {
  const excluded = new Set([...EXCLUDED_TABLES, ...exclude]);
  const results = await db.batch(snapshotQueries.map(sql => db.prepare(sql)));
  const state = {};
  for (const result of results) {
    for (const row of result.results) {
      if (excluded.has(row.tbl)) continue;
      const rows = row.rows ? JSON.parse(row.rows) : [];
      state[row.tbl] = {
        count: Number(row.n),
        hash: digest(rows.map(value => JSON.stringify(value)).sort().join('\n')),
      };
    }
  }
  return state;
}

function changedTables(before, after) {
  return Object.keys(before).filter(name =>
    before[name].count !== after[name].count || before[name].hash !== after[name].hash);
}

async function refuseWithoutChange(action, status, code, message, { exclude = [] } = {}) {
  const before = await businessState(exclude);
  const response = await action();
  const data = await expectRefused(response, status, code, message);
  const changed = changedTables(before, await businessState(exclude));
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
  return data;
}

async function expectRejectWithoutChange(action, status, code, message, { exclude = [] } = {}) {
  const before = await businessState(exclude);
  let error;
  try {
    await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'expected an error');
  assert.equal(error.status, status, String(error));
  assert.equal(error.code, code, String(error));
  if (message !== undefined) assert.equal(error.message, message, String(error));
  const changed = changedTables(before, await businessState(exclude));
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
  return error;
}

function sqlText(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function contextFor(userId, request, { company = baseCompany, dbOverride } = {}) {
  const actor = await db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id=? AND active=1`).bind(userId).first();
  assert.ok(actor, `active user ${userId}`);
  const session = await db.prepare(`SELECT token FROM local_sessions
    WHERE user_id=? AND expires_at>unixepoch() ORDER BY expires_at DESC LIMIT 1`).bind(userId).first('token');
  return {
    db: dbOverride ?? db,
    actor,
    session: session ?? '',
    request,
    correlation: randomUUID(),
    company,
  };
}

async function createUser(id, role = 'agent') {
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?,'urn:surf:local',?,?,?,'IT',1,?)`).bind(id, id, id, role, `${id}@example.test`).run();
}

async function createLoginUser(id, role = 'agent') {
  await createUser(id, role);
  return world.login(id);
}

async function insertGrant(userId) {
  const event = randomUUID();
  const id = randomUUID();
  const grantedAt = new Date(Date.now() - 1000).toISOString();
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'admin', randomUUID(), 'governance.auditor.grant', userId,
      'a'.repeat(64), randomUUID(), grantedAt),
    db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
      id, userId, 'admin', grantedAt, expiresAt,
      '1970-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z', 'guard test', event, grantedAt),
  ]);
  return id;
}

async function revokeGrantDirect(grantId, userId) {
  const event = randomUUID();
  const revokedAt = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'admin', randomUUID(), 'governance.auditor.revoke', grantId,
      'b'.repeat(64), randomUUID(), revokedAt),
    db.prepare(`INSERT INTO governance_auditor_revocations
      (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).bind(
      randomUUID(), grantId, userId, 'admin', revokedAt, 'guard test', event, revokedAt),
  ]);
}

async function createAsset(tag, groupId = 'helpdesk', assignedUserId = null) {
  const body = {
    assetTag: tag, name: tag, category: 'device', status: 'in_use', groupId,
    ...(assignedUserId ? { assignedUserId } : {}),
  };
  const response = await api('admin', 'POST', 'assets', { body });
  const data = await success(response, 201);
  return data.targetId;
}

async function insertTicket({
  requester = 'requester', groupId = 'helpdesk', title = 'Guard ticket',
  status = 'open', kind = 'incident', incident = false, category = 'other',
} = {}) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,kind)
    VALUES (?,?,?,?,?,1,1,?,?,'agent','',?,?,?)`).bind(
    id, requester, title, 'guard fixture', category, status, groupId, now, now, kind,
  ).run();
  if (incident) {
    await db.prepare(`INSERT INTO surf_incidents(ticket_id,state,since,matrix,impact,urgency)
      VALUES (?, 'open', ?, '{}', 1, 1)`).bind(id, now).run();
  }
  return id;
}

async function createChange(actor, {
  assetId, title = 'Guard change', ownerId = 'agent', approverId = 'manager',
  reviewerId = 'service-owner', ticketId = world.ids.ticket, ...overrides
} = {}) {
  const now = Date.now();
  const body = {
    title, purpose: 'guard', impact: 'guard', risk: 'low',
    implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
    plannedStart: new Date(now - 60_000).toISOString(),
    plannedEnd: new Date(now + 7_200_000).toISOString(),
    ticketId, assetIds: [assetId], ownerId, approverId, reviewerId,
    reason: 'guard', ...overrides,
  };
  const response = await api(actor, 'POST', 'changes', { body });
  const data = await success(response, 201);
  return data.targetId;
}

async function updateTable(table, id, fields) {
  assert.ok(/^[a-z_]+$/.test(table));
  const keys = Object.keys(fields);
  assert.ok(keys.every(key => /^[a-z_]+$/.test(key)));
  const assignments = keys.map(key => `${key}=?`).join(',');
  await db.prepare(`UPDATE ${table} SET ${assignments} WHERE id=?`)
    .bind(...keys.map(key => fields[key]), id).run();
}

before(async () => {
  world = await createWorld();
  app = world.companyApp;
  db = app.db;
  origin = world.companyOrigin;
  const bindings = await app.mf.getBindings();
  baseCompany = JSON.parse(bindings.SURF_COMPANY);
  directEnv = {
    DB: db,
    ATTACHMENTS: await app.mf.getR2Bucket('ATTACHMENTS'),
    ATTACHMENT_SIGNING_KEY: bindings.ATTACHMENT_SIGNING_KEY,
    CHAT_SIGNING_SECRET: bindings.CHAT_SIGNING_SECRET,
    SURF_ENVIRONMENT: 'development',
  };
  const tables = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all();
  tableNames = tables.results.map(row => row.name);
  const columns = new Map();
  for (let at = 0; at < tableNames.length; at += 40) {
    const chunk = tableNames.slice(at, at + 40);
    const info = await db.batch(chunk.map(name => db.prepare(`PRAGMA table_info("${name}")`)));
    info.forEach((entry, index) => {
      columns.set(chunk[index], entry.results.map(column => column.name));
    });
  }
  const selects = tableNames.map(name => {
    const quoted = name.replaceAll('"', '""');
    const cols = columns.get(name).map(column => `"${column.replaceAll('"', '""')}"`).join(',');
    return `SELECT ${sqlText(name)} AS tbl,
      (SELECT count(*) FROM "${quoted}") AS n,
      (SELECT json_group_array(json(r)) FROM (
        SELECT json_array(${cols}) AS r FROM "${quoted}"
      )) AS rows`;
  });
  snapshotQueries = [];
  for (let at = 0; at < selects.length; at += 5) {
    snapshotQueries.push(selects.slice(at, at + 5).join(' UNION ALL '));
  }
  world.cookies.company.requester = world.cookies.company.owner;
  world.cookies.company.manager = world.cookies.company.approver;
  world.cookies.company['platform-agent'] = world.cookies.company.outsider;
  world.cookies.company['service-owner'] = await world.login('service-owner');
});

after(async () => {
  if (world) await world.close();
});

// ---------------------------------------------------------------------------
// Asset contracts, assets and components
// ---------------------------------------------------------------------------

test('contract writes refuse an agent whose responsible group is inactive', async () => {
  const group = nextId('legacy');
  await db.prepare('INSERT INTO support_groups(id,name,active) VALUES (?,?,0)').bind(group, group).run();
  await db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)').bind('agent', group).run();
  const asset = await createAsset(nextId('TAG'));
  await db.prepare('UPDATE assets SET group_id=? WHERE id=?').bind(group, asset).run();
  try {
    await refuseWithoutChange(() => api('agent', 'POST', `assets/${asset}/contracts`, {
      body: { kind: 'warranty', name: 'guard', contact: 'guard', expiresOn: '2030-01-01' },
    }), 403, 'FORBIDDEN', 'この操作を実行できません。');
  } finally {
    await db.prepare('DELETE FROM memberships WHERE user_id=? AND group_id=?').bind('agent', group).run();
  }
});

test('contract responses refuse when the saved contract row disappears after commit', async () => {
  const asset = await createAsset(nextId('TAG'));
  await db.prepare(`CREATE TRIGGER test_contract_disappears AFTER INSERT ON asset_contracts
    WHEN NEW.asset_id=${sqlText(asset)}
    BEGIN DELETE FROM asset_contracts WHERE id=NEW.id; END`).run();
  try {
    await refuseWithoutChange(() => api('agent', 'POST', `assets/${asset}/contracts`, {
      body: { kind: 'warranty', name: 'guard', contact: 'guard', expiresOn: '2030-01-01' },
    }), 403, 'FORBIDDEN', 'この操作を実行できません。', { exclude: ['operations'] });
  } finally {
    await db.prepare('DROP TRIGGER IF EXISTS test_contract_disappears').run();
  }
});

test('contract update refuses when the contract becomes unreadable after commit', async () => {
  const asset = await createAsset(nextId('TAG'));
  const created = await success(await api('agent', 'POST', `assets/${asset}/contracts`, {
    body: { kind: 'warranty', name: 'baseline', contact: 'baseline', expiresOn: '2030-01-01' },
  }), 201);
  const contractId = created.contractId;
  const baseline = await db.prepare('SELECT updated_at FROM asset_contracts WHERE id=?').bind(contractId).first('updated_at');
  await db.prepare(`CREATE TRIGGER test_contract_restore AFTER UPDATE ON asset_contracts
    WHEN NEW.id=${sqlText(contractId)}
    BEGIN
      UPDATE asset_contracts SET kind='warranty',name='baseline',contact='baseline',
        expires_on='2030-01-01',version=1,updated_at=${sqlText(baseline)} WHERE id=NEW.id;
      UPDATE support_groups SET active=0 WHERE id='helpdesk';
    END`).run();
  try {
    await refuseWithoutChange(async () => {
      const response = await api('agent', 'PATCH', `assets/${asset}/contracts/${contractId}`, {
        body: { version: 1, kind: 'warranty', name: 'changed', contact: 'changed', expiresOn: '2030-01-01' },
      });
      await db.prepare("UPDATE support_groups SET active=1 WHERE id='helpdesk'").run();
      return response;
    }, 403, 'FORBIDDEN', 'この操作を実行できません。', { exclude: ['operations'] });
  } finally {
    await db.prepare('DROP TRIGGER IF EXISTS test_contract_restore').run();
    await db.prepare("UPDATE support_groups SET active=1 WHERE id='helpdesk'").run();
  }
});

test('asset ticket unlink refuses a visible asset the actor cannot manage', async () => {
  const { assetUnlinkTicket } = await sourceModule('src/assets.ts');
  const asset = await createAsset(nextId('TAG'), 'platform', 'agent');
  const url = new URL(`http://localhost/api/v1/assets/${asset}/tickets/unlink`);
  const ctx = await contextFor('agent', new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({ ticketId: world.ids.ticket }),
  }));
  await expectRejectWithoutChange(() => assetUnlinkTicket(ctx, asset),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('asset import replay refuses a receipt once group membership is lost', async () => {
  const tag = nextId('IMP').toUpperCase().replace(/[^A-Z0-9._-]/g, '-');
  const csv = `資産ID,名称,分類,状態,担当グループ\n${tag},Imported guard,デバイス,在庫,helpdesk\n`;
  const key = randomUUID();
  const imported = await success(await api('agent', 'POST', 'assets/import', {
    body: { csv, hasHeader: true }, headers: { 'idempotency-key': key },
  }), 200);
  assert.equal(imported.replay, false);
  await db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  try {
    await refuseWithoutChange(() => api('agent', 'POST', 'assets/import', {
      body: { csv, hasHeader: true }, headers: { 'idempotency-key': key },
    }), 403, 'FORBIDDEN', 'この操作を実行できません。');
  } finally {
    await db.prepare("INSERT OR IGNORE INTO memberships(user_id,group_id) VALUES ('agent','helpdesk')").run();
  }
});

test('assist report refuses when the actor row cannot be resolved', async () => {
  const { assistReport } = await sourceModule('src/assist-report.ts');
  const url = new URL('http://localhost/api/v1/reports/assist');
  const ctx = {
    db,
    actor: { id: 'ghost-report', role: 'admin', name: 'Ghost', department: 'IT', authz_version: 1 },
    session: '',
    request: new Request(url),
    correlation: randomUUID(),
    company: baseCompany,
  };
  await expectRejectWithoutChange(
    () => assistReport(ctx, url), 403, 'FORBIDDEN', 'この操作を実行できません。',
  );
});

// ---------------------------------------------------------------------------
// CMDB relations
// ---------------------------------------------------------------------------

test('relation creation refuses a source asset whose group is inactive', async () => {
  const source = await createAsset(nextId('TAG'));
  const target = await createAsset(nextId('TAG'));
  await success(await api('admin', 'POST', `assets/${source}/relations`, {
    body: { targetId: target, type: 'depends_on' },
  }), 201);
  await db.prepare("UPDATE support_groups SET active=0 WHERE id='helpdesk'").run();
  try {
    await refuseWithoutChange(() => api('admin', 'POST', `assets/${source}/relations`, {
      body: { targetId: target, type: 'depends_on' },
    }), 403, 'FORBIDDEN', 'この操作を実行できません。');
  } finally {
    await db.prepare("UPDATE support_groups SET active=1 WHERE id='helpdesk'").run();
  }
});

// ---------------------------------------------------------------------------
// Case viewers
// ---------------------------------------------------------------------------

test('case viewer pairing accepts only issue or revoke actions', async () => {
  const client = 'lookup-requester';
  try {
    await refuseWithoutChange(() => api('requester', 'POST', 'case-viewers', {
      body: { client, action: 'bogus' },
    }), 403, 'FORBIDDEN', 'この操作を実行できません。');
  } finally {
    await db.prepare('DELETE FROM surf_case_viewers WHERE client_id=?').bind(client).run();
  }
});

async function insertViewerRow({ client = 'lookup-requester', userId = 'requester', token, authzVersion = null } = {}) {
  const row = await db.prepare(`SELECT token FROM local_sessions WHERE user_id=? AND expires_at>unixepoch()
    ORDER BY expires_at DESC LIMIT 1`).bind(userId).first();
  assert.ok(row, `session for ${userId}`);
  const version = authzVersion ?? Number((await db.prepare('SELECT authz_version FROM users WHERE id=?')
    .bind(userId).first('authz_version')));
  const tokenHash = digest(JSON.stringify(['case.viewer', [baseCompany.id, baseCompany.run, client, token]]));
  await db.prepare(`INSERT INTO surf_case_viewers
    (client_id,user_id,session_hash,authz_version,token_hash,expires_at)
    VALUES (?,?,?,?,?,?)
    ON CONFLICT(client_id) DO UPDATE SET user_id=excluded.user_id,session_hash=excluded.session_hash,
      authz_version=excluded.authz_version,token_hash=excluded.token_hash,expires_at=excluded.expires_at`).bind(
    client, userId, row.token, version, tokenHash, Date.now() + 600_000,
  ).run();
}

async function directFetch(request, company) {
  const handler = await sourceOrWorker();
  return handler.fetch(request, { ...directEnv, SURF_COMPANY: JSON.stringify(company) }, {});
}

test('delegated viewer binding rejects malformed tokens even when a pairing exists', async () => {
  const token = 'bad-viewer-token';
  await insertViewerRow({ token });
  try {
    await refuseWithoutChange(() => fetch(origin + '/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + KEYS.delegated, 'x-surf-viewer': token },
    }), 401, 'VIEWER_INVALID', '本人確認をやり直してください。');
  } finally {
    await db.prepare('DELETE FROM surf_case_viewers WHERE client_id=?').bind('lookup-requester').run();
  }
});

test('delegated viewer binding rejects approvers configured for the company', async () => {
  const token = 'surf_view_v1_' + 'a'.repeat(64);
  const client = 'lookup-requester';
  await insertViewerRow({ client, userId: 'requester', token });
  const company = { ...baseCompany, approvers: [...baseCompany.approvers, 'requester'] };
  try {
    await refuseWithoutChange(() => directFetch(new Request('http://127.0.0.1/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + KEYS.delegated, 'x-surf-viewer': token },
    }), company), 401, 'VIEWER_INVALID', '本人確認をやり直してください。');
  } finally {
    await db.prepare('DELETE FROM surf_case_viewers WHERE client_id=?').bind(client).run();
  }
});

test('delegated viewer binding requires demo mode', async () => {
  const token = 'surf_view_v1_' + 'b'.repeat(64);
  const client = 'lookup-requester';
  await insertViewerRow({ client, userId: 'requester', token });
  const company = { ...baseCompany, mode: 'locked' };
  try {
    await refuseWithoutChange(() => directFetch(new Request('http://127.0.0.1/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + KEYS.delegated, 'x-surf-viewer': token },
    }), company), 401, 'VIEWER_INVALID', '本人確認をやり直してください。');
  } finally {
    await db.prepare('DELETE FROM surf_case_viewers WHERE client_id=?').bind(client).run();
  }
});

// ---------------------------------------------------------------------------
// Change management
// ---------------------------------------------------------------------------

test('change creation refuses assets the actor can see but cannot manage', async () => {
  const asset = await createAsset(nextId('TAG'), 'platform', 'agent');
  const response = await api('agent', 'POST', 'changes', {
    body: {
      title: 'Guard change', purpose: 'guard', impact: 'guard', risk: 'low',
      implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
      plannedStart: new Date(Date.now() - 60_000).toISOString(),
      plannedEnd: new Date(Date.now() + 7_200_000).toISOString(),
      ticketId: world.ids.ticket, assetIds: [asset],
      ownerId: 'agent', approverId: 'manager', reviewerId: 'service-owner', reason: 'guard',
    },
  });
  await expectRefused(response, 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change edit refuses a viewer who cannot manage the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('admin', { assetId: asset });
  await refuseWithoutChange(() => api('service-owner', 'PATCH', `changes/${change}`, {
    body: { version: 1, title: 'Changed by reviewer' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change edit refuses replacing targets when an existing target is outside the manager scope', async () => {
  const oldAsset = await createAsset(nextId('TAG'));
  const newAsset = await createAsset(nextId('TAG'));
  const change = await createChange('agent', { assetId: oldAsset, ownerId: 'agent' });
  await db.prepare("UPDATE assets SET group_id='platform' WHERE id=?").bind(oldAsset).run();
  await refuseWithoutChange(() => api('agent', 'PATCH', `changes/${change}`, {
    body: { version: 1, assetIds: [newAsset] },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change submit refuses a viewer who cannot manage the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('admin', { assetId: asset, ownerId: 'agent' });
  await refuseWithoutChange(() => api('service-owner', 'POST', `changes/${change}/submit`, {
    body: { version: 1 },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change schedule refuses a viewer who cannot manage the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('admin', { assetId: asset, ownerId: 'agent' });
  await updateTable('changes', change, { state: 'approved', version: 3 });
  await refuseWithoutChange(() => api('service-owner', 'POST', `changes/${change}/schedule`, {
    body: { version: 3, approvalId: randomUUID(), snapshotHash: 'c'.repeat(64) },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change start refuses a manager who cannot execute the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('agent', {
    assetId: asset, ownerId: 'platform-agent', approverId: 'manager',
  });
  await updateTable('changes', change, { state: 'scheduled', version: 4 });
  await refuseWithoutChange(() => api('agent', 'POST', `changes/${change}/start`, {
    body: { version: 4, approvalId: randomUUID(), snapshotHash: 'd'.repeat(64) },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change result refuses a manager who cannot execute the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('agent', {
    assetId: asset, ownerId: 'platform-agent', approverId: 'manager',
  });
  await updateTable('changes', change, { state: 'in_progress', version: 5 });
  await refuseWithoutChange(() => api('agent', 'POST', `changes/${change}/result`, {
    body: {
      version: 5, approvalId: randomUUID(), snapshotHash: 'e'.repeat(64),
      outcome: 'completed', summary: 'done', testResults: 'ok',
    },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change backout refuses a manager who cannot execute the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('agent', {
    assetId: asset, ownerId: 'platform-agent', approverId: 'manager',
  });
  await updateTable('changes', change, { state: 'completed', version: 6 });
  await refuseWithoutChange(() => api('agent', 'POST', `changes/${change}/backout`, {
    body: { version: 6, status: 'completed', summary: 'backout guard' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('change cancel refuses a viewer who cannot manage the change', async () => {
  const asset = await createAsset(nextId('TAG'));
  const change = await createChange('admin', { assetId: asset, ownerId: 'agent' });
  await refuseWithoutChange(() => api('service-owner', 'POST', `changes/${change}/cancel`, {
    body: { version: 1, reason: 'guard' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('delegated viewer binding rejects a grant without a viewer identity', async () => {
  const client = 'delegated-none';
  const token = 'surf_view_v1_' + 'c'.repeat(64);
  const now = new Date().toISOString();
  await db.prepare(`INSERT OR IGNORE INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES ('','urn:surf:local','empty-viewer','Empty Viewer','requester','総務',1,'empty@example.test')`).run();
  const authzVersion = Number(await db.prepare("SELECT authz_version FROM users WHERE id=''").first('authz_version'));
  const sessionToken = 'd'.repeat(64);
  await db.prepare(`INSERT OR REPLACE INTO local_sessions(token,user_id,expires_at)
    VALUES (?, '', unixepoch()+3600)`).bind(sessionToken).run();
  const tokenHash = digest(JSON.stringify(['case.viewer', [baseCompany.id, baseCompany.run, client, token]]));
  await db.prepare(`INSERT INTO surf_case_viewers
    (client_id,user_id,session_hash,authz_version,token_hash,expires_at)
    VALUES (?,?,?,?,?,?)`).bind(
    client, '', sessionToken, authzVersion, tokenHash, Date.now() + 600_000,
  ).run();
  const delegated = baseCompany.caseClients.find(client => client.grant.mode === 'delegated');
  const company = {
    ...baseCompany,
    caseClients: [{
      ...delegated,
      grant: { ...delegated.grant, client, viewerId: '' },
    }],
  };
  try {
    await refuseWithoutChange(() => directFetch(new Request('http://127.0.0.1/api/v1/external/incidents', {
      headers: { authorization: 'Bearer ' + KEYS.delegated, 'x-surf-viewer': token },
    }), company), 401, 'VIEWER_INVALID', '本人確認をやり直してください。');
  } finally {
    await db.prepare('DELETE FROM surf_case_viewers WHERE client_id=?').bind(client).run();
    await db.prepare("DELETE FROM local_sessions WHERE token=?").bind(sessionToken).run();
    await db.prepare("DELETE FROM delivery_destinations WHERE user_id=''").run();
    await db.prepare("DELETE FROM users WHERE id=''").run();
    void now;
  }
});
// ---------------------------------------------------------------------------
// Channel intake, company restrictions, copilot and delivery
// ---------------------------------------------------------------------------

test('channel inbound refuses when the company has no channel demo enabled', async () => {
  const { inbound } = await sourceModule('src/channel-demo.ts');
  const ctx = await contextFor('requester', new Request('http://localhost/api/v1/channel-replies'), {
    company: { ...baseCompany, channelDemo: false },
  });
  await expectRejectWithoutChange(() => inbound(ctx, {
    channel: 'email', channelCompany: baseCompany.id, messageId: nextId('msg'),
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('channel intake source refuses a non-portal channel without channel demo', async () => {
  const { intakeSource } = await sourceModule('src/channel-demo.ts');
  const ctx = await contextFor('requester', new Request('http://localhost/api/v1/tickets'), {
    company: { ...baseCompany, channelDemo: false },
  });
  await expectRejectWithoutChange(() => intakeSource(ctx, { channel: 'phone' }, true),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('channel intake source refuses proxy submission on chat channels', async () => {
  const { intakeSource } = await sourceModule('src/channel-demo.ts');
  const ctx = await contextFor('requester', new Request('http://localhost/api/v1/tickets'), {
    company: baseCompany,
  });
  await expectRejectWithoutChange(() => intakeSource(ctx, {
    channel: 'email', channelCompany: baseCompany.id, messageId: nextId('msg'),
  }, true), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('company approver restriction refuses an approver whose current role is admin', async () => {
  const company = { ...baseCompany, approvers: [...baseCompany.approvers, 'admin'] };
  await refuseWithoutChange(() => directFetch(new Request('http://127.0.0.1/api/v1/me', {
    headers: { cookie: world.cookies.company.admin },
  }), company), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('external summary refuses a query string even for an authorized report client', async () => {
  const { externalSummary } = await sourceModule('src/company.ts');
  const request = new Request('http://localhost/api/v1/external/summary?guard=1', {
    headers: { authorization: 'Bearer ' + KEYS.report },
  });
  await expectRejectWithoutChange(() => externalSummary(
    db, baseCompany, request, randomUUID(), () => true, async () => {},
  ), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('copilot route refuses a configured approver with an agent role', async () => {
  const { copilotRoute } = await sourceModule('src/copilot.ts');
  const url = new URL(`http://localhost/api/v1/tickets/${world.ids.ticket}/copilot`);
  const ctx = await contextFor('manager', new Request(url), { company: baseCompany });
  await expectRejectWithoutChange(() => copilotRoute(ctx, world.ids.ticket),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('support proposal execution refuses the ticket requester acting as staff', async () => {
  const ticket = await insertTicket({ requester: 'agent', title: 'VPN guard proposal' });
  const proposalId = 'support:' + ticket;
  const now = new Date().toISOString();
  await db.prepare(`UPDATE ticket_support_proposals SET state='approved',adopted_by='admin',
    adopted_at=?,approved_by='admin',approved_at=?,version=2 WHERE id=?`).bind(now, now, proposalId).run();
  await refuseWithoutChange(() => api('agent', 'POST', `support-proposals/${proposalId}/execute`, {
    body: { version: 2 },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('work job approval refuses the ticket requester', async () => {
  const ticket = await insertTicket({ requester: 'agent', title: 'Guard work job' });
  const created = await success(await api('admin', 'POST', `tickets/${ticket}/work-jobs`, {
    body: { kind: 'local_notice', summary: 'guard job ' + nextId('sum'), payload: {} },
  }), 201);
  const jobId = created.job?.id ?? created.targetId;
  await refuseWithoutChange(() => api('agent', 'POST', `work-jobs/${jobId}/approve`, {
    body: { version: 1, decision: 'approve', reason: '' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

// ---------------------------------------------------------------------------
// Desk articles, labels and merges
// ---------------------------------------------------------------------------

test('article draft from a ticket refuses a visible ticket the actor cannot manage', async () => {
  const ticket = await insertTicket({
    requester: 'platform-agent', groupId: 'helpdesk', status: 'resolved', title: 'Resolved guard ticket',
  });
  await refuseWithoutChange(() => api('platform-agent', 'POST', `tickets/${ticket}/article-draft`, {
    body: { title: 'Draft title', body: 'Draft body' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('ticket label update refuses a visible ticket the actor cannot manage', async () => {
  const ticket = await insertTicket({ requester: 'platform-agent', groupId: 'helpdesk' });
  await refuseWithoutChange(() => api('platform-agent', 'PATCH', `tickets/${ticket}/labels`, {
    body: { version: 1, labelIds: [] },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('merge preview refuses a visible target ticket the actor cannot manage', async () => {
  const target = await insertTicket({ requester: 'agent', groupId: 'platform', title: 'Target guard' });
  await refuseWithoutChange(() => api('agent', 'GET',
    `tickets/${world.ids.ticket}/merge?targetId=${target}`),
  403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('merge confirm refuses a visible target ticket the actor cannot manage', async () => {
  const target = await insertTicket({ requester: 'agent', groupId: 'platform', title: 'Target guard' });
  await refuseWithoutChange(() => api('agent', 'POST', `tickets/${world.ids.ticket}/merge`, {
    body: { targetId: target, sourceVersion: 1, targetVersion: 1, reason: '' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('merge replay refuses when the target ticket is no longer manageable', async () => {
  const source = await insertTicket({ requester: 'requester', groupId: 'helpdesk', title: 'Source merge' });
  const target = await insertTicket({ requester: 'requester', groupId: 'helpdesk', title: 'Target merge' });
  const key = randomUUID();
  const body = { targetId: target, sourceVersion: 1, targetVersion: 1, reason: 'guard merge' };
  const first = await api('agent', 'POST', `tickets/${source}/merge`, {
    body, headers: { 'idempotency-key': key },
  });
  await success(first, 200);
  await db.prepare("UPDATE tickets SET group_id='platform', requester_id='agent' WHERE id=?").bind(target).run();
  await refuseWithoutChange(() => api('agent', 'POST', `tickets/${source}/merge`, {
    body, headers: { 'idempotency-key': key },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

// ---------------------------------------------------------------------------
// Draflow
// ---------------------------------------------------------------------------

test('draflow scan refuses an administrator who holds an active auditor grant', async () => {
  const { draflowRoute } = await sourceModule('src/draflow.ts');
  const id = nextId('admin');
  await createUser(id, 'admin');
  const cookie = await world.login(id);
  assert.ok(cookie);
  await insertGrant(id);
  const url = new URL('http://localhost/api/v1/automation/draflow/scan');
  const ctx = await contextFor(id, new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: '{}',
  }));
  await expectRejectWithoutChange(() => draflowRoute(ctx, ['automation', 'draflow', 'scan']),
    403, 'FORBIDDEN', 'この操作を実行できません。', { exclude: ['operations'] });
});

// ---------------------------------------------------------------------------
// Governance
// ---------------------------------------------------------------------------

async function createReview(supervisorId) {
  const response = await api('admin', 'POST', 'governance/reviews', {
    body: {
      title: 'Guard review ' + nextId('r'),
      periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z',
      supervisorId,
    },
  });
  const data = await success(response, 201);
  return data.review.id;
}

test('governance write refuses an administrator holding an active auditor grant', async () => {
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const id = nextId('admin');
  await createUser(id, 'admin');
  await world.login(id);
  await insertGrant(id);
  const url = new URL('http://localhost/api/v1/governance/reviews');
  const ctx = await contextFor(id, new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({
      title: 'Blocked by grant',
      periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z',
      supervisorId: 'agent',
    }),
  }));
  await expectRejectWithoutChange(() => governanceRoute(ctx, url),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('auditor revocation returns not found when the user has no grant', async () => {
  await refuseWithoutChange(() => api('admin', 'POST', 'governance/auditors/other/revoke', {
    body: { reason: 'guard' },
  }), 404, 'NOT_FOUND', '対象を表示できません。');
});

test('review decision refuses an auditor grant holder', async () => {
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const supervisor = nextId('aud');
  await createUser(supervisor, 'agent');
  await world.login(supervisor);
  await insertGrant(supervisor);
  const review = await createReview(supervisor);
  await success(await api('admin', 'POST', `governance/reviews/${review}/snapshot`, {
    body: { userIds: ['requester'], reason: 'guard' },
  }), 200);
  const subject = await db.prepare(
    'SELECT id FROM governance_review_subjects WHERE review_id=? AND user_id=?',
  ).bind(review, 'requester').first('id');
  const url = new URL(`http://localhost/api/v1/governance/reviews/${review}/decisions`);
  const ctx = await contextFor(supervisor, new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({ subjectId: subject, decision: 'retain', reason: '' }),
  }));
  await expectRejectWithoutChange(() => governanceRoute(ctx, url),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('review decision refuses a supervisor judging their own subject', async () => {
  const review = await createReview('agent');
  const subjectId = randomUUID();
  const event = randomUUID();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'admin', randomUUID(), 'governance.review.snapshot', review,
      'c'.repeat(64), randomUUID(), now),
    db.prepare(`INSERT INTO governance_review_subjects
      (id,review_id,user_id,role,active,snapshot_json,assignment_json,permissions_json,
       snapshot_hash,event_id,created_at)
      VALUES (?,?,?,?,1,'{}','{}','{}',?,?,?)`).bind(
      subjectId, review, 'agent', 'agent', 'd'.repeat(64), event, now),
  ]);
  await refuseWithoutChange(() => api('agent', 'POST', `governance/reviews/${review}/decisions`, {
    body: { subjectId, decision: 'retain', reason: '', version: 1 },
  }), 403, 'SELF_REVIEW_FORBIDDEN', '本人は自分の棚卸しを判断できません。');
});

test('review completion refuses an auditor grant holder', async () => {
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const supervisor = nextId('aud');
  await createUser(supervisor, 'agent');
  await world.login(supervisor);
  await insertGrant(supervisor);
  const review = await createReview(supervisor);
  const url = new URL(`http://localhost/api/v1/governance/reviews/${review}/complete`);
  const ctx = await contextFor(supervisor, new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({ reason: '' }),
  }));
  await expectRejectWithoutChange(() => governanceRoute(ctx, url),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('review cancellation refuses an auditor grant holder', async () => {
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const supervisor = nextId('aud');
  await createUser(supervisor, 'agent');
  await world.login(supervisor);
  await insertGrant(supervisor);
  const review = await createReview(supervisor);
  const url = new URL(`http://localhost/api/v1/governance/reviews/${review}/cancel`);
  const ctx = await contextFor(supervisor, new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({ version: 1, reason: 'guard' }),
  }));
  await expectRejectWithoutChange(() => governanceRoute(ctx, url),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('review cancellation refuses a non-supervisor participant', async () => {
  const id = randomUUID();
  const event = randomUUID();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'platform-agent', randomUUID(), 'governance.review.create', id,
      'e'.repeat(64), randomUUID(), now),
    db.prepare(`INSERT INTO governance_reviews
      (id,title,period_from,period_to,status,created_by,supervisor_id,created_event_id,version,created_at,updated_at)
      VALUES (?,?,?,?, 'draft', 'platform-agent','agent',?,1,?,?)`).bind(
      id, 'Participant review', '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z',
      event, now, now),
  ]);
  await refuseWithoutChange(() => api('platform-agent', 'POST', `governance/reviews/${id}/cancel`, {
    body: { version: 1, reason: 'guard' },
  }), 403, 'REVIEW_SUPERVISOR_REQUIRED', '棚卸しの取消は監督者または管理者が実行します。');
});

function proxyDb(hook) {
  const wrap = (sql, statement) => ({
    __sql: sql,
    __statement: statement,
    bind(...args) { return wrap(sql, statement.bind(...args)); },
    async first(...args) {
      await hook('before-first', sql);
      const result = await statement.first(...args);
      await hook('first', sql, result);
      return result;
    },
    async all(...args) {
      await hook('before-all', sql);
      const result = await statement.all(...args);
      await hook('all', sql, result);
      return result;
    },
    async run(...args) {
      await hook('before-run', sql);
      const result = await statement.run(...args);
      await hook('run', sql, result);
      return result;
    },
  });
  return {
    prepare(sql) { return wrap(sql, db.prepare(sql)); },
    async batch(statements) {
      await hook('batch', statements.map(entry => entry.__sql ?? '').join('\n'), statements);
      const results = await db.batch(statements.map(entry => entry.__statement ?? entry));
      await hook('batch-done', statements.map(entry => entry.__sql ?? '').join('\n'));
      return results;
    },
  };
}

test('external stops read refuses when the authorizing grant is revoked during the read', async () => {
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const id = nextId('aud');
  await createUser(id, 'agent');
  await world.login(id);
  const grantId = await insertGrant(id);
  let revoked = false;
  const wrapped = proxyDb(async (type, sql) => {
    if (type === 'batch' && !revoked && sql.includes('FROM external_stops')) {
      revoked = true;
      await revokeGrantDirect(grantId, id);
    }
  });
  const url = new URL('http://localhost/api/v1/governance/external-stops');
  const ctx = await contextFor(id, new Request(url), { dbOverride: wrapped });
  await expectRejectWithoutChange(() => governanceRoute(ctx, url),
    403, 'FORBIDDEN', 'この操作を実行できません。',
    { exclude: ['operations', 'governance_auditor_revocations'] });
  assert.equal(revoked, true);
});

// ---------------------------------------------------------------------------
// Incident proposals, drafts and external intake
// ---------------------------------------------------------------------------

test('external proposal creation refuses an id-bearing path', async () => {
  const response = await fetch(origin + '/api/v1/external/incident-proposals/' + randomUUID(), {
    method: 'POST',
    headers: { authorization: 'Bearer ' + KEYS.external },
  });
  const before = await businessState();
  await expectRefused(response, 403, 'FORBIDDEN', 'この操作を実行できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

test('proposal desk refuses a configured approver', async () => {
  const { proposalDesk } = await sourceModule('src/incident-proposals.ts');
  const url = new URL('http://localhost/api/v1/incident-proposals');
  const ctx = await contextFor('manager', new Request(url), { company: baseCompany });
  await expectRejectWithoutChange(() => proposalDesk(ctx, ['incident-proposals']),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

function uncoveredCompany() {
  return {
    ...baseCompany,
    caseClients: (baseCompany.caseClients ?? []).map(client =>
      client.grant.client === 'monitor'
        ? { ...client, grant: { ...client.grant, groups: ['platform'] } }
        : client),
  };
}

test('external draft catalog refuses when the grant does not cover the item group', async () => {
  const response = await directFetch(new Request(
    'http://127.0.0.1/api/v1/external/catalog-items/trial-laptop',
    { headers: { authorization: 'Bearer ' + KEYS.external } },
  ), uncoveredCompany());
  const before = await businessState();
  await expectRefused(response, 404, 'NOT_FOUND', '対象を表示できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

test('external draft creation refuses when the grant does not cover the item group', async () => {
  const revision = await db.prepare(
    "SELECT current_revision FROM catalog_items WHERE item_id='trial-laptop'",
  ).first('current_revision');
  const body = {
    externalRef: nextId('ref'), itemId: 'trial-laptop', revision,
    recipientRef: 'r-001', answers: { device: 'model-A', delivery: '手渡し' },
  };
  const response = await directFetch(new Request('http://127.0.0.1/api/v1/external/request-drafts', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + KEYS.external,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    body: JSON.stringify(body),
  }), uncoveredCompany());
  const before = await businessState();
  await expectRefused(response, 404, 'NOT_FOUND', '対象を表示できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

test('external draft creation refuses an id-bearing create path', async () => {
  const response = await api(null, 'POST', 'external/request-drafts/' + randomUUID(), {
    headers: { authorization: 'Bearer ' + KEYS.external },
    body: {
      externalRef: nextId('ref'), itemId: 'trial-laptop', revision: 1,
      recipientRef: 'r-001', answers: { device: 'model-A' },
    },
  });
  const before = await businessState();
  await expectRefused(response, 403, 'FORBIDDEN', 'この操作を実行できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

test('external draft read refuses non-GET methods', async () => {
  const response = await api(null, 'PUT', 'external/catalog-items/trial-laptop', {
    headers: { authorization: 'Bearer ' + KEYS.external },
  });
  const before = await businessState();
  await expectRefused(response, 403, 'FORBIDDEN', 'この操作を実行できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

// ---------------------------------------------------------------------------
// Entry-point guards in the main worker
// ---------------------------------------------------------------------------

test('assistant quality report refuses an administrator with an active auditor grant', async () => {
  const id = nextId('admin');
  const cookie = await createLoginUser(id, 'admin');
  await insertGrant(id);
  await refuseWithoutChange(() => api(null, 'GET', 'reports/assist-quality', { cookie }),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('viewer header is refused outside external case paths', async () => {
  await refuseWithoutChange(() => api(null, 'GET', 'me', {
    headers: { 'x-surf-viewer': 'surf_view_v1_' + 'a'.repeat(64) },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('request draft endpoint is hidden when no case client grant is enabled', async () => {
  const company = {
    ...baseCompany,
    caseClients: (baseCompany.caseClients ?? []).map(client => ({
      ...client, grant: { ...client.grant, enabled: false },
    })),
  };
  const response = await directFetch(new Request('http://127.0.0.1/api/v1/external/request-drafts'), company);
  const before = await businessState();
  await expectRefused(response, 404, 'NOT_FOUND', '対象を表示できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

test('proposal endpoint is hidden when no case client grant is enabled', async () => {
  const company = {
    ...baseCompany,
    caseClients: (baseCompany.caseClients ?? []).map(client => ({
      ...client, grant: { ...client.grant, enabled: false },
    })),
  };
  const response = await directFetch(new Request('http://127.0.0.1/api/v1/external/incident-proposals'), company);
  const before = await businessState();
  await expectRefused(response, 404, 'NOT_FOUND', '対象を表示できません。');
  const changed = changedTables(before, await businessState());
  assert.deepEqual(changed, [], `unexpected table changes: ${changed.join(', ')}`);
});

// ---------------------------------------------------------------------------
// Manager routing, outages, personal drafts, policies and read review
// ---------------------------------------------------------------------------

test('held request cancellation refuses a non-requester actor', async () => {
  const held = world.ids.heldRoute;
  assert.ok(held, 'held request fixture');
  await refuseWithoutChange(() => api('admin', 'POST', `requests/${held}/cancel`, {
    body: { version: 1, reason: 'guard' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('outage unlink refuses a staff member who cannot manage the outage group', async () => {
  const { outageUnlink } = await sourceModule('src/outages.ts');
  const ticket = await insertTicket({ requester: 'requester', groupId: 'helpdesk', title: 'Outage link guard' });
  const created = await success(await api('admin', 'POST', 'outages', {
    body: {
      title: 'Guard outage', symptoms: 'symptom', workaround: '', published: true,
      groupId: 'platform', category: 'network',
    },
  }), 201);
  const outageId = created.targetId ?? created.id;
  await success(await api('admin', 'POST', `outages/${outageId}/tickets`, {
    body: { ticketId: ticket },
  }), 201);
  const url = new URL(`http://localhost/api/v1/outages/${outageId}/tickets/${ticket}/unlink`);
  const ctx = await contextFor('agent', new Request(url, {
    method: 'POST',
    headers: { 'idempotency-key': randomUUID() },
  }));
  await expectRejectWithoutChange(() => outageUnlink(ctx, outageId, ticket),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('personal drafts refuse chat contexts', async () => {
  const { personalDrafts } = await sourceModule('src/personal-drafts.ts');
  const url = new URL('http://localhost/api/v1/request-drafts');
  const ctx = await contextFor('requester', new Request(url), { company: baseCompany });
  ctx.chat = { source: 'slack', address: '@requester.slack.mock' };
  await expectRejectWithoutChange(() => personalDrafts(ctx, ['request-drafts'], url),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('policy cancellation decision refuses a non-admin reviewer', async () => {
  await refuseWithoutChange(() => api('agent', 'POST', `policies/${world.ids.policy}/decision`, {
    body: { outcome: 'cancelled', reason: 'guard' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('read review decision refuses chat contexts', async () => {
  const { decideReadReview } = await sourceModule('src/request-read-holds.ts');
  const id = randomUUID();
  const url = new URL(`http://localhost/api/v1/requests/${id}/read-review`);
  const ctx = await contextFor('admin', new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({ client: 'monitor', revision: 'r1', decision: 'approve' }),
  }));
  ctx.chat = { source: 'teams', address: '@admin.teams.mock' };
  await expectRejectWithoutChange(() => decideReadReview(ctx, id),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('read review decision refuses an unknown decision value', async () => {
  await refuseWithoutChange(() => api('admin', 'POST', `requests/${randomUUID()}/read-review`, {
    body: { client: 'monitor', revision: 'r1', decision: 'bogus' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('monthly recipient list refuses an administrator with an active auditor grant', async () => {
  const id = nextId('admin');
  const cookie = await createLoginUser(id, 'admin');
  await insertGrant(id);
  await refuseWithoutChange(() => api(null, 'GET', 'reports/monthly/recipients', { cookie }),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

// ---------------------------------------------------------------------------
// Ticket transfer, updates and workflow runtime
// ---------------------------------------------------------------------------

test('ticket relation removal refuses a non-admin agent', async () => {
  const { updateRelation } = await sourceModule('src/ticket-transfer.ts');
  const url = new URL(`http://localhost/api/v1/tickets/${world.ids.ticket}/related`);
  const ctx = await contextFor('agent', new Request(url, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
    body: JSON.stringify({
      ticketId: world.ids.ticket2, version: 1, relatedVersion: 1, linkId: randomUUID(),
    }),
  }));
  await expectRejectWithoutChange(() => updateRelation(ctx, world.ids.ticket, true),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('ticket update refuses assigning a configured approver', async () => {
  const detail = await success(await api('agent', 'GET', `tickets/${world.ids.ticket}`));
  const ticket = detail.ticket;
  await refuseWithoutChange(() => api('agent', 'PATCH', `tickets/${world.ids.ticket}`, {
    body: {
      version: ticket.version, status: 'open', category: ticket.category,
      impact: ticket.impact, urgency: ticket.urgency, groupId: ticket.group_id,
      assigneeId: 'manager', tags: '',
    },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
});

test('channel reply refuses source replies when the ticket has no incident state', async () => {
  const ticket = await insertTicket({ requester: 'requester', groupId: 'helpdesk', title: 'Channel guard' });
  const event = randomUUID();
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'requester', randomUUID(), 'channel.inbound', ticket,
      'f'.repeat(64), randomUUID(), now),
    db.prepare(`INSERT INTO surf_channel_messages
      (channel,message_id,user_id,ticket_id,reply_to,event_id)
      VALUES ('teams','guard-in-1','requester',?,NULL,?)`).bind(ticket, event),
  ]);
  await refuseWithoutChange(() => api('requester', 'POST', 'channel-replies', {
    body: {
      channel: 'teams', channelCompany: 'alpha', messageId: nextId('out'),
      inReplyTo: 'in:guard-in-1', body: 'guard reply',
    },
  }), 404, 'NOT_FOUND', '対象を表示できません。');
});

test('catalog request cancellation refuses a non-owner on a runtime request', async () => {
  const created = await success(await api('owner', 'POST', 'requests', {
    body: {
      itemId: 'trial-laptop', revision: 1,
      answers: {
        subject: '佐藤 美咲', phone: '000-1111', device: 'model-B',
        start: '2029-01-03', delivery: '手渡し',
      },
    },
  }), 201);
  const requestId = created.targetId;
  const detail = await success(await api('owner', 'GET', `requests/${requestId}`));
  const status = await refuseWithoutChange(() => api('admin', 'POST', `requests/${requestId}/cancel`, {
    body: { version: detail.request.version, reason: 'guard' },
  }), 403, 'FORBIDDEN', 'この操作を実行できません。');
  assert.equal(status.code, 'FORBIDDEN');
});

test('approval delegation creation refuses a missing actor and an inactive actor', async () => {
  const { approvalDelegationCreate } = await sourceModule('src/workflow-runtime.ts');
  const body = JSON.stringify({
    delegateId: 'agent',
    startsAt: '2099-01-01',
    endsAt: '2099-01-02',
    reason: 'guard',
  });
  const makeContext = (actorId) => ({
    db,
    actor: { id: actorId, role: 'admin', name: 'Actor', department: 'IT', authz_version: 1 },
    session: '',
    request: new Request('http://localhost/api/v1/approval-delegations', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body,
    }),
    correlation: randomUUID(),
    company: baseCompany,
  });
  await expectRejectWithoutChange(() => approvalDelegationCreate(makeContext('missing-approver')),
    403, 'FORBIDDEN', 'この操作を実行できません。');
  const inactive = nextId('inactive');
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?,'urn:surf:local',?,?,'admin','IT',0,?)`).bind(inactive, inactive, inactive, `${inactive}@example.test`).run();
  await expectRejectWithoutChange(() => approvalDelegationCreate(makeContext(inactive)),
    403, 'FORBIDDEN', 'この操作を実行できません。');
});
// __END__
