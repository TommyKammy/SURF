import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const vpnTicket = 'c0000000-0000-4000-8000-000000000001';
const missingAsset = 'd0000000-0000-4000-8000-000000000000';
let app;
let dir;
let origin;
let requester;
let agent;
let platformAgent;
let admin;
let assetId;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-module-routes-test-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key, originHeader = origin } = {}) {
  const headers = {};
  const verb = method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    headers.origin = originHeader;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, { method: 'POST', ...options });
}

function patch(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, { method: 'PATCH', ...options });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, JSON.stringify(body));
  return body;
}

async function ticketSla(ticketId, cookie) {
  return (await json(await call('tickets/' + ticketId + '/sla', cookie))).sla;
}

test('keeps core and admin routes, loopback, headers and path validation', async () => {
  for (const [path, cookie] of [
    ['me', requester],
    ['tickets', requester],
    ['catalog', requester],
    ['reports', requester],
    ['users', admin],
    ['groups', admin],
    ['departments', admin],
    ['workflows', admin],
    ['audit', admin],
  ]) {
    assert.equal((await call(path, cookie)).status, 200, path);
  }

  const assets = await call('assets', agent);
  assert.equal(assets.status, 200);
  assert.match(assets.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(assets.headers.get('x-content-type-options'), 'nosniff');

  assert.equal((await app.mf.dispatchFetch('http://external.test/api/v1/assets')).status, 421);
  assert.equal((await call('assets/not-an-id', agent)).status, 404);
  assert.equal((await call('assets/' + missingAsset + '/extra', agent)).status, 404);
  assert.equal((await call('assets', agent, undefined, { method: 'DELETE' })).status, 404);

  const csrf = await fetch(origin + '/api/v1/assets', {
    method: 'POST',
    headers: {
      cookie: agent, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({}),
  });
  assert.equal(csrf.status, 403);
  assert.equal((await csrf.json()).code, 'ORIGIN_DENIED');
});

test('creates assets, scopes lists and summaries, and links tickets with replay', async () => {
  assert.deepEqual((await json(await call('assets', requester))).assets, []);
  assert.equal((await json(await call('assets/summary', requester))).counts.total, 0);
  assert.equal((await call('assets/options', requester)).status, 403);

  const payload = {
    assetTag: 'AS-ROUTE-001', name: 'VPN ルーター', category: 'network', status: 'in_use',
    groupId: 'helpdesk', assignedUserId: 'requester', serialNumber: 'SN-ROUTE-001',
    location: '東京本社 3F', notes: 'ルーター連携確認',
  };
  assert.equal((await mutate('assets', requester, payload)).status, 403);

  const createKey = crypto.randomUUID();
  const created = await json(await mutate('assets', agent, payload, { key: createKey }));
  assetId = created.targetId;
  assert.match(assetId, /^[a-f0-9-]{36}$/);
  assert.equal(created.replay, false);

  const replay = await mutate('assets', agent, payload, { key: createKey });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replay, true);
  assert.equal((await mutate('assets', agent, { ...payload, assetTag: 'AS-ROUTE-DUP' }, { key: createKey })).status, 409);
  assert.equal((await mutate('assets', agent, payload)).status, 409);

  const visible = await json(await call('assets', agent));
  assert.ok(visible.assets.some((asset) => asset.id === assetId));
  const own = await json(await call('assets', requester));
  assert.ok(own.assets.some((asset) => asset.id === assetId), 'assigned requester can see the asset');
  const outsider = await json(await call('assets', platformAgent));
  assert.equal(outsider.assets.some((asset) => asset.id === assetId), false);
  assert.equal((await json(await call('assets/summary', platformAgent))).counts.total, 0);
  assert.equal((await call('assets/' + assetId, platformAgent)).status, 404);
  assert.equal((await patch('assets/' + assetId, requester, { version: 1, name: '改変' })).status, 403);

  assert.equal((await mutate('assets/' + assetId + '/tickets', requester, { ticketId: vpnTicket })).status, 403);
  assert.equal((await mutate('assets/' + assetId + '/tickets', platformAgent, { ticketId: vpnTicket })).status, 404);

  const linkKey = crypto.randomUUID();
  const linked = await mutate('assets/' + assetId + '/tickets', agent, { ticketId: vpnTicket }, { key: linkKey });
  assert.equal(linked.status, 201);
  const linkedReplay = await mutate('assets/' + assetId + '/tickets', agent, { ticketId: vpnTicket }, { key: linkKey });
  assert.equal(linkedReplay.status, 200);
  assert.equal((await linkedReplay.json()).replay, true);

  const fromTicket = await json(await call('tickets/' + vpnTicket + '/assets', agent));
  assert.equal(fromTicket.ticket.id, vpnTicket);
  assert.ok(fromTicket.assets.some((asset) => asset.id === assetId));
  const requesterView = await json(await call('tickets/' + vpnTicket + '/assets', requester));
  assert.ok(requesterView.assets.some((asset) => asset.id === assetId));
  assert.equal((await call('tickets/' + vpnTicket + '/assets', platformAgent)).status, 404);

  const suggestions = await json(await call('assets/suggest?q=AS-ROUTE&ticketId=' + vpnTicket, agent));
  assert.equal(suggestions.assets.some((asset) => asset.id === assetId), false);

  const unlinked = await json(await mutate('assets/' + assetId + '/tickets/unlink', agent, { ticketId: vpnTicket }));
  assert.equal(unlinked.targetId, assetId);
  assert.equal((await json(await call('tickets/' + vpnTicket + '/assets', agent))).assets.length, 0);
  assert.equal((await mutate('assets/' + assetId + '/tickets', agent, { ticketId: vpnTicket })).status, 201);
  await json(await mutate('assets/' + assetId + '/unlink', agent, { ticketId: vpnTicket }));
  assert.equal((await json(await call('tickets/' + vpnTicket + '/assets', agent))).assets.length, 0);
});

test('updates, assigns and imports assets through the UI paths', async () => {
  const before = (await json(await call('assets/' + assetId, agent))).asset;
  assert.equal(before.can_manage, true);
  const updateKey = crypto.randomUUID();
  const updated = await json(await patch('assets/' + assetId, agent, {
    version: before.version, name: 'VPN ゲートウェイ', category: 'network', status: 'maintenance',
    groupId: before.group_id, assignedUserId: before.assigned_user_id,
    serialNumber: before.serial_number, location: before.location, notes: '保守中',
  }, { key: updateKey }));
  assert.equal(updated.version, before.version + 1);
  assert.equal((await json(await call('assets/' + assetId, agent))).asset.status, 'maintenance');
  assert.equal((await patch('assets/' + assetId, agent, {
    version: before.version, name: '古い版', category: 'network', status: 'maintenance',
    groupId: before.group_id, assignedUserId: before.assigned_user_id,
    serialNumber: before.serial_number, location: before.location, notes: '',
  })).status, 409);

  const assigned = await json(await mutate('assets/' + assetId + '/assignment', agent, {
    version: updated.version, userId: 'platform-agent',
  }));
  assert.equal(assigned.changed, true);
  const assignmentAlias = await json(await mutate('assets/' + assetId + '/assign', agent, {
    version: assigned.version, userId: 'platform-agent',
  }));
  assert.equal(assignmentAlias.changed, false);
  const platformView = await json(await call('assets/' + assetId, platformAgent));
  assert.equal(platformView.asset.assigned_user_id, 'platform-agent');
  assert.equal((await call('assets/' + assetId, requester)).status, 404);

  const csv = 'assetTag,name,category,status,group,assignee,serial,location,notes\n'
    + 'AS-ROUTE-002,予備端末,device,in_stock,helpdesk,,SN-ROUTE-002,倉庫,CSV 取込';
  const preview = await json(await mutate('assets/import/preview', agent, {
    csv, hasHeader: true, mapping: {}, defaultGroupId: 'helpdesk',
  }));
  assert.equal(preview.summary.create, 1);
  assert.equal(preview.summary.invalid, 0);
  assert.equal((await mutate('assets/import/preview', requester, { csv })).status, 403);

  const importKey = crypto.randomUUID();
  const imported = await json(await mutate('assets/import', agent, {
    csv, hasHeader: true, mapping: {}, defaultGroupId: 'helpdesk',
  }, { key: importKey }));
  assert.equal(imported.summary.create, 1);
  assert.equal(imported.skipped, 0);
  const importedReplay = await mutate('assets/import', agent, {
    csv, hasHeader: true, mapping: {}, defaultGroupId: 'helpdesk',
  }, { key: importKey });
  assert.equal(importedReplay.status, 200);
  assert.equal((await importedReplay.json()).replay, true);

  const listed = await json(await call('assets?q=AS-ROUTE-002', agent));
  assert.ok(listed.assets.some((asset) => asset.asset_tag === 'AS-ROUTE-002'));
  const summary = await json(await call('assets/summary', agent));
  assert.ok(summary.counts.total >= 2);
  assert.equal((await json(await call('assets?q=AS-ROUTE-002', requester))).assets.length, 0);
});

test('reads ticket SLA deadlines and limits scans to staff', async () => {
  const own = await ticketSla(vpnTicket, requester);
  assert.equal(own.ticketId, vpnTicket);
  assert.equal(own.canManage, false);
  assert.ok(Number.isFinite(Date.parse(own.firstResponse.dueAt)));
  assert.ok(Number.isFinite(Date.parse(own.resolution.dueAt)));

  const staff = await ticketSla(vpnTicket, agent);
  assert.equal(staff.canManage, true);
  assert.equal(staff.priority, 2);
  assert.ok(['running', 'paused', 'overdue', 'met', 'missed'].includes(staff.firstResponse.status));
  assert.equal((await call('tickets/' + vpnTicket + '/sla', platformAgent)).status, 404);
  assert.equal((await call('sla/alerts', requester)).status, 200);
  assert.equal((await mutate('sla/alerts/scan', requester, undefined)).status, 403);
});

test('lets admins change SLA settings, policies, routes and category routing', async () => {
  const current = await json(await call('sla/settings', admin));
  assert.equal(current.settings.revision, 1);
  assert.equal(current.settings.alert_lead_minutes, 30);
  assert.ok(current.policies.length >= 4);
  assert.ok(current.routes.some((route) => route.category === 'software' && route.group_id === 'helpdesk'));

  // Use an explicit 24x7 calendar so the deadline comes from the fixed policy
  // minutes, not from the current weekday, business hours or another test's
  // calendar revision. The holiday is outside this test's evaluation window.
  const settings = await json(await patch('sla/settings', admin, {
    version: current.settings.version,
    alertLeadMinutes: 10_080,
    businessDays: [0, 1, 2, 3, 4, 5, 6],
    start: '00:00',
    end: '24:00',
    holidays: ['2099-12-31'],
  }));
  assert.equal(settings.settings.alert_lead_minutes, 10_080);
  assert.deepEqual(settings.settings.business_days, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(settings.settings.start, '00:00');
  assert.equal(settings.settings.end, '24:00');
  assert.deepEqual(settings.settings.holidays, ['2099-12-31']);
  assert.equal(settings.settings.version, current.settings.version + 1);
  assert.equal((await patch('sla/settings', agent, {
    version: current.settings.version, alertLeadMinutes: 1,
  })).status, 403);

  const policy = settings.policies.find((entry) => entry.priority === 2);
  assert.equal(policy.first_response_minutes, 30);
  // 60 minutes is wider than the default 30-minute alert lead but still well
  // inside the widened seven-day lead, so the alert below proves the new lead
  // time is actually applied to the deadline calculation.
  const changedPolicy = await json(await patch('sla/policies/2', admin, {
    version: policy.policy_revision,
    firstResponseMinutes: 60,
  }));
  const refreshedPolicy = changedPolicy.policies.find((entry) => entry.priority === 2);
  assert.equal(refreshedPolicy.first_response_minutes, 60);
  assert.equal(refreshedPolicy.policy_revision, policy.policy_revision + 1);
  assert.equal((await patch('sla/policies/2', agent, {
    version: refreshedPolicy.policy_revision, firstResponseMinutes: 1,
  })).status, 403);

  const route = await json(await call('sla/routes/software', admin));
  assert.equal(route.route.group_id, 'helpdesk');
  const changedRoute = await json(await patch('sla/routes/software', admin, {
    version: route.route.version, groupId: 'platform', active: true,
  }));
  const refreshedRoute = changedRoute.routes.find((entry) => entry.category === 'software');
  assert.equal(refreshedRoute.group_id, 'platform');
  assert.equal(refreshedRoute.version, route.route.version + 1);
  assert.equal((await patch('sla/routes/software', agent, {
    version: refreshedRoute.version, groupId: 'helpdesk',
  })).status, 403);

  const created = await json(await mutate('tickets', requester, {
    title: 'SLA ルーティング確認', description: 'カテゴリ別ルーティングを確認します。',
    category: 'software', impact: 2, urgency: 2, kind: 'incident',
  }));
  const ticketId = created.targetId;
  assert.equal(created.ticket.group_id, 'platform');
  const routing = await app.db.prepare('SELECT group_id,routing_source FROM tickets WHERE id = ?')
    .bind(ticketId).first();
  assert.equal(routing.group_id, 'platform');
  assert.equal(routing.routing_source, 'category');
  assert.equal((await call('tickets/' + ticketId, agent)).status, 404);
  assert.equal((await json(await call('tickets/' + ticketId, platformAgent))).ticket.group_id, 'platform');

  const scan = await json(await mutate('sla/alerts/scan', platformAgent, undefined));
  assert.ok(Number.isFinite(Date.parse(scan.evaluatedAt)));
  const widened = scan.alerts.filter((alert) => alert.ticketId === ticketId);
  assert.ok(widened.length >= 1, 'the new ticket inherits the widened lead time');
  const firstResponseAlert = widened.find((alert) => alert.target === 'first_response');
  assert.ok(firstResponseAlert);
  assert.equal(firstResponseAlert.kind, 'due_soon');
  assert.ok(firstResponseAlert.remainingMinutes > 0 && firstResponseAlert.remainingMinutes <= 60);
  const alerts = await json(await call('sla/alerts?ticketId=' + ticketId + '&state=all', platformAgent));
  assert.ok(alerts.alerts.some((alert) => alert.ticket_id === ticketId));
  const ticketScan = await json(await mutate('tickets/' + ticketId + '/sla/alerts', platformAgent, undefined));
  assert.equal(ticketScan.alerts.every((alert) => alert.ticketId === ticketId), true);
  const shorthandScan = await json(await mutate('tickets/' + ticketId + '/sla/alerts/scan', platformAgent, undefined));
  assert.equal(shorthandScan.alerts.every((alert) => alert.ticketId === ticketId), true);

  const beforeRoute = await ticketSla(ticketId, platformAgent);
  assert.equal(beforeRoute.groupId, 'platform');
  assert.equal(beforeRoute.calendarRevision, settings.settings.revision);
  const ticketRow = await app.db.prepare('SELECT created_at FROM tickets WHERE id = ?')
    .bind(ticketId).first();
  // With the fixed 24x7 calendar the first response is exactly 60 minutes and
  // the resolution exactly 240 minutes after the fixed ticket creation time.
  assert.equal(Date.parse(beforeRoute.firstResponse.dueAt) - Date.parse(ticketRow.created_at),
    60 * 60 * 1000);
  assert.equal(Date.parse(beforeRoute.resolution.dueAt) - Date.parse(ticketRow.created_at),
    240 * 60 * 1000);

  // Moving the category route back does not silently move the existing ticket;
  // the explicit route action does, and visibility follows the new group.
  const routeBack = await json(await patch('sla/routes/software', admin, {
    version: refreshedRoute.version, groupId: 'helpdesk', active: true,
  }));
  const backRoute = routeBack.routes.find((entry) => entry.category === 'software');
  assert.equal(backRoute.group_id, 'helpdesk');
  assert.equal(backRoute.version, refreshedRoute.version + 1);
  const routed = await json(await mutate('tickets/' + ticketId + '/route', platformAgent, undefined));
  assert.equal(routed.routed, true);
  assert.equal(routed.fromGroupId, 'platform');
  assert.equal(routed.groupId, 'helpdesk');
  assert.equal((await call('tickets/' + ticketId + '/sla', platformAgent)).status, 404);
  const afterRoute = await ticketSla(ticketId, agent);
  assert.equal(afterRoute.groupId, 'helpdesk');
  assert.equal(afterRoute.calendarRevision, settings.settings.revision);
});
