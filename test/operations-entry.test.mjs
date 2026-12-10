// Central HTTP entry acceptance for stages 2, 3, 5 and 6.
//
// This test intentionally starts the normal built Worker (local/runtime.mjs uses
// dist/index.js) and talks to it over the loopback HTTP URL. It does not mount
// src/index.ts behind a test-only wrapper, so every request below crosses the
// real localhost check, Origin check, surf_session lookup, auditor gate,
// central router and post-request authz_version recheck.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const vpnTicket = 'c0000000-0000-4000-8000-000000000001';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';

let app;
let dir;
let origin;
let cookies;
let serviceTicketId;
let managedAssetId;
let changeId;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-operations-entry-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  cookies = {};
  for (const persona of ['requester', 'agent', 'platform-agent', 'admin', 'manager', 'service-owner']) {
    cookies[persona] = await login(persona);
  }
});

after(async () => {
  await app?.mf.dispose().catch(() => {});
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, `login ${persona}: ${await response.clone().text()}`);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie, `set-cookie for ${persona}`);
  return cookie.split(';')[0];
}

function call(path, cookie, payload, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  const method = options.method ?? (payload === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (method !== 'GET' && options.originHeader !== null) {
    headers.origin = options.originHeader ?? origin;
    headers['idempotency-key'] = options.key ?? crypto.randomUUID();
    if (payload !== undefined && !headers['content-type']) {
      headers['content-type'] = 'application/json';
    }
  }
  return fetch(origin + '/api/v1/' + path, {
    method,
    headers,
    body: payload === undefined ? options.rawBody : JSON.stringify(payload),
  });
}

async function json(response) {
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { text }; }
  assert.ok(response.ok, `${response.status}: ${text}`);
  return body;
}

async function failure(response, status, code) {
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  if (code) assert.equal(body.code, code);
  return body;
}

async function first(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

async function all(sql, ...args) {
  return (await app.db.prepare(sql).bind(...args).all()).results;
}

async function count(sql, ...args) {
  return Number((await first(sql, ...args))?.n ?? 0);
}

test('normal Worker mounts stage 2/3/5/6 behind the existing HTTP boundary', async () => {
  const home = await fetch(origin + '/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type') ?? '', /text\/html/);
  assert.match(home.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);

  await failure(await fetch(origin + '/api/v1/me'), 401, 'AUTH_REQUIRED');
  const wrongOrigin = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin: 'http://external.test', 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  await failure(wrongOrigin, 403, 'ORIGIN_DENIED');
  assert.equal((await app.mf.dispatchFetch('http://external.test/api/v1/me')).status, 421);

  const routes = [
    ['desk/queues', 'agent'],
    ['notification-preferences', 'requester'],
    ['changes', 'agent'],
    ['governance/status', 'admin'],
    ['integrations', 'admin'],
    ['restore-reports', 'admin'],
    ['deliveries', 'admin'],
    ['sla/settings', 'admin'],
  ];
  for (const [path, persona] of routes) {
    const response = await call(path, cookies[persona]);
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
  }
  await failure(await call('restore-reports', cookies.agent), 403, 'FORBIDDEN');
  await failure(await call('does-not-exist', cookies.admin), 404, 'NOT_FOUND');

  // Sign-out and sign-in are life-cycle routes, not business mutations.
  const temporary = await login('requester');
  await json(await call('local/logout', temporary, undefined, { method: 'POST' }));
  await failure(await call('me', temporary), 401, 'AUTH_REQUIRED');
  assert.equal((await call('local/accounts')).status, 200);
});

test('service operations, D1 outbox and work jobs run through the normal entry', async () => {
  const created = await json(await call('tickets', cookies.requester, {
    title: '中央HTTP受入のデスク確認',
    description: '通常入口から起票し、SLA・提案・outbox を作成します。',
    category: 'device', impact: 2, urgency: 2, kind: 'incident',
  }));
  serviceTicketId = created.targetId;
  assert.equal(await count('SELECT count(*) AS n FROM ticket_sla WHERE ticket_id = ?', serviceTicketId), 1);
  assert.equal(await count(
    'SELECT count(*) AS n FROM ticket_support_proposals WHERE ticket_id = ?', serviceTicketId), 1);

  const label = await json(await call('desk/labels', cookies.agent, {
    name: '中央HTTP受入', color: '#467DB0',
  }));
  assert.equal(label.label.name, '中央HTTP受入');
  const queues = await json(await call('desk/queues', cookies.agent));
  assert.ok(queues.groups.some((group) => group.id === 'helpdesk'));

  const preferences = await json(await call('notification-preferences', cookies.requester));
  assert.equal(preferences.note.includes('localhost'), true);

  const scan = await json(await call('sla/alerts/scan', cookies.admin, {}));
  assert.ok(scan.alerts.length > 0);
  await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
  assert.ok(await count(`SELECT count(*) AS n FROM delivery_messages m
    JOIN delivery_events e ON e.id = m.event_id
    WHERE e.event_type = 'ticket.sla.alert' AND m.status = 'delivered'`) > 0);

  const job = await json(await call(`tickets/${serviceTicketId}/work-jobs`, cookies.agent, {
    kind: 'local_notice', summary: '中央HTTP受入のローカル模擬通知',
    payload: { note: 'local only' },
  }));
  const approved = await json(await call(`work-jobs/${job.targetId}/approve`, cookies.admin, {
    version: job.job.version, decision: 'approve', reason: '通常入口の独立承認',
  }));
  assert.equal(approved.job.state, 'approved');
  await json(await call('deliveries/process', cookies.admin, { limit: 100 }));
  const executed = await json(await call(`work-jobs/${job.targetId}`, cookies.admin));
  assert.equal(executed.job.state, 'succeeded');
  assert.equal(executed.job.result.result.external, false);
  assert.equal(executed.job.result.result.mode, 'localhost-d1-simulation');
  assert.equal(await count(
    `SELECT count(*) AS n FROM operations WHERE target_id = ? AND action = 'work.job.execute'`,
    serviceTicketId), 1);

  const proposals = await json(await call(
    `tickets/${serviceTicketId}/support-proposals`, cookies.agent));
  const proposal = proposals.proposals[0];
  assert.ok(proposal);
  const adopted = await json(await call(`support-proposals/${proposal.id}/adopt`, cookies.agent, {
    version: proposal.version, reason: '中央HTTP受入で採用',
  }));
  const proposalApproved = await json(await call(
    `support-proposals/${proposal.id}/approve`, cookies.admin, {
      version: adopted.proposal.version, decision: 'approve', reason: '別担当による承認',
    }));
  const proposalExecuted = await json(await call(
    `support-proposals/${proposal.id}/execute`, cookies.agent, {
      version: proposalApproved.proposal.version,
    }));
  assert.equal(proposalExecuted.proposal.state, 'executed');
  const run = await first('SELECT result,checksum,event_id FROM support_proposal_runs WHERE proposal_id = ?',
    proposal.id);
  assert.equal(JSON.parse(run.result).external, false);
  assert.match(run.checksum, /^[a-f0-9]{64}$/);
  assert.equal(await count(
    `SELECT count(*) AS n FROM operations WHERE event_id = ? AND action = 'support.proposal.executed'`,
    run.event_id), 1);
});

test('change management is reachable and keeps ticket/asset visibility', async () => {
  const asset = await json(await call('assets', cookies.admin, {
    assetTag: 'CENTRAL-ASSET-1', name: '中央受入の変更対象', category: 'device',
    status: 'in_use', groupId: 'helpdesk', assignedUserId: 'requester',
    serialNumber: 'CENTRAL-SN-1', location: '東京本社',
  }));
  managedAssetId = asset.targetId;
  await failure(await call('assets/' + managedAssetId, cookies['platform-agent']), 404, 'NOT_FOUND');
  assert.equal((await call('assets/' + managedAssetId, cookies.requester)).status, 200);
  assert.equal((await call('assets/' + managedAssetId, cookies.agent)).status, 200);

  const now = Date.now();
  const plan = {
    title: '中央HTTP受入の変更計画',
    purpose: '通常入口から変更計画を作成し、独立承認と実施を確認します。',
    impact: '中央受入用の端末1台。',
    risk: 'medium',
    implementationPlan: '設定を変更し、接続確認を行います。',
    testPlan: '通常起動のHTTP経由で状態遷移を確認します。',
    backoutPlan: '旧設定に戻します。',
    plannedStart: new Date(now - 5 * 60_000).toISOString(),
    plannedEnd: new Date(now + 2 * 3600_000).toISOString(),
    ticketId: serviceTicketId,
    assetIds: [managedAssetId],
    ownerId: 'agent',
    approverId: 'manager',
    reviewerId: 'service-owner',
    reason: '中央HTTP受入',
  };
  const created = await json(await call('changes', cookies.admin, plan));
  changeId = created.targetId;
  assert.equal(created.state, 'draft');
  await failure(await call('changes', cookies.requester), 403, 'FORBIDDEN');
  await failure(await call('changes/' + changeId, cookies['platform-agent']), 404, 'NOT_FOUND');
  const agentList = await json(await call('changes', cookies.agent));
  assert.ok(agentList.changes.some((change) => change.id === changeId));

  let detail = await json(await call('changes/' + changeId, cookies.admin));
  const submitted = await json(await call(`changes/${changeId}/submit`, cookies.admin, {
    version: detail.change.version,
  }));
  assert.equal(submitted.state, 'review');

  detail = await json(await call('changes/' + changeId, cookies.manager));
  const approval = detail.approvals.find((entry) => entry.isCurrent);
  assert.ok(approval);
  const decided = await json(await call(`changes/${changeId}/decision`, cookies.manager, {
    version: detail.change.version, decision: 'approve', reason: '',
    approvalId: approval.id, snapshotHash: approval.snapshot_hash,
  }));
  assert.equal(decided.state, 'approved');

  detail = await json(await call('changes/' + changeId, cookies.admin));
  const scheduled = await json(await call(`changes/${changeId}/schedule`, cookies.admin, {
    version: detail.change.version,
    approvalId: detail.approvals[0].id,
    snapshotHash: detail.approvals[0].snapshot_hash,
    conflictIds: [],
  }));
  assert.equal(scheduled.state, 'scheduled');

  detail = await json(await call('changes/' + changeId, cookies.agent));
  const started = await json(await call(`changes/${changeId}/start`, cookies.agent, {
    version: detail.change.version,
    approvalId: detail.approvals[0].id,
    snapshotHash: detail.approvals[0].snapshot_hash,
  }));
  assert.equal(started.state, 'in_progress');

  detail = await json(await call('changes/' + changeId, cookies.agent));
  const resulted = await json(await call(`changes/${changeId}/result`, cookies.agent, {
    version: detail.change.version,
    approvalId: detail.approvals[0].id,
    snapshotHash: detail.approvals[0].snapshot_hash,
    outcome: 'completed', summary: '通常入口で実施を記録', testResults: 'HTTP受入成功',
    backoutSummary: '', externalChanges: 0,
  }));
  assert.equal(resulted.state, 'completed');

  detail = await json(await call('changes/' + changeId, cookies['service-owner']));
  const reviewed = await json(await call(`changes/${changeId}/review`, cookies['service-owner'], {
    version: detail.change.version, decision: 'accepted',
    rootCause: '通常の計画変更', lessons: '中央配線を確認', prevention: '同経路を回帰試験に含める',
  }));
  assert.equal(reviewed.state, 'reviewed');

  const ticketChanges = await json(await call(`tickets/${serviceTicketId}/changes`, cookies.requester));
  assert.equal(ticketChanges.canCreate, false);
  assert.deepEqual(ticketChanges.changes, []);
  const assetChanges = await json(await call('assets/' + managedAssetId + '/changes', cookies.agent));
  assert.ok(assetChanges.changes.some((change) => change.id === changeId));
});

test('auditor read-only gate blocks every business router and revocation restores writes', async () => {
  const granted = await json(await call('governance/auditors', cookies.admin, {
    userId: 'agent',
    reason: '中央HTTP受入の監査',
    logFrom: '2000-01-01T00:00:00.000Z',
    logTo: '2999-01-01T00:00:00.000Z',
  }));
  assert.equal(granted.grant.active, true);

  const status = await json(await call('governance/status', cookies.agent));
  assert.equal(status.auditor.granted, true);
  assert.equal(status.auditor.read_only, true);

  for (const path of ['governance', 'audit', 'reports', 'changes', 'desk/queues', 'tickets']) {
    const response = await call(path, cookies.agent);
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
  }

  const operationsBefore = await count('SELECT count(*) AS n FROM operations');
  const mutations = [
    ['tickets', { title: '監査者は起票不可', description: 'deny', category: 'other', impact: 3, urgency: 3 }, 'POST'],
    [`tickets/${vpnTicket}`, { version: 1, status: 'open' }, 'PATCH'],
    [`tickets/${vpnTicket}/replies`, { body: '監査者は返信不可', visibility: 'public' }, 'POST'],
    [`tickets/${serviceTicketId}/accept`, {}, 'POST'],
    [`tickets/${serviceTicketId}/resolution`, { version: 1, resolution: 'deny' }, 'POST'],
    [`tickets/${serviceTicketId}/labels`, { version: 1, add: [], remove: [] }, 'PATCH'],
    [`tickets/${serviceTicketId}/merge`, { targetId: vpnTicket, version: 1 }, 'POST'],
    ['desk/labels', { name: '監査者は作成不可', color: '#000000' }, 'POST'],
    ['desk/article-drafts', {
      title: '監査者は下書き保存不可', category: 'IT', body: 'deny', visibility: 'company',
    }, 'POST'],
    ['notification-preferences', { preferences: [] }, 'PATCH'],
    ['requests', { itemId: 'pc-loan', revision: 1, answers: {} }, 'POST'],
    ['articles', { title: '監査者は記事保存不可', category: 'IT', body: 'deny', visibility: 'company' }, 'POST'],
    ['users/requester', { version: 1, role: 'agent' }, 'PATCH'],
    ['me/profile', { name: '監査者は変更不可' }, 'PATCH'],
    ['me/language', { language: 'en' }, 'PATCH'],
    ['sla/settings', { version: 1 }, 'PATCH'],
    ['sla/alerts/scan', {}, 'POST'],
    ['assets', {
      assetTag: 'AUDITOR-DENY', name: '監査者は作成不可', category: 'device',
      status: 'in_stock', groupId: 'helpdesk',
    }, 'POST'],
    [`assets/${managedAssetId}`, { version: 1, name: '監査者は更新不可' }, 'PATCH'],
    [`assets/${managedAssetId}/assign`, { version: 1, userId: 'requester' }, 'POST'],
    [`assets/${managedAssetId}/tickets`, { ticketId: serviceTicketId }, 'POST'],
    ['assets/import', { csv: 'assetTag,name\nAUDITOR-CSV,deny' }, 'POST'],
    ['changes', { ...planPayloadForAuditDeny() }, 'POST'],
    [`changes/${changeId}`, { version: 1, title: '監査者は編集不可' }, 'PATCH'],
    [`changes/${changeId}/submit`, { version: 1 }, 'POST'],
    ['deliveries/process', { limit: 10 }, 'POST'],
    [`tickets/${serviceTicketId}/work-jobs`, {
      kind: 'local_notice', summary: '監査者は作業を作成不可', payload: {},
    }, 'POST'],
    [`support-proposals/${crypto.randomUUID()}/adopt`, { version: 1 }, 'POST'],
    ['integrations/tests', {}, 'POST'],
    ['integrations/scim/scim-okta/sync', { users: [] }, 'POST'],
    ['integrations/email/inbound', { messageId: 'auditor-deny', from: 'nobody@example.test' }, 'POST'],
    ['integrations/jobs/process', { limit: 10 }, 'POST'],
    ['integrations/idp/assertions', {
      subject: 'auditor-deny', email: 'nobody@example.test', displayName: 'deny',
      nonce: 'auditor-deny-nonce', redirectUri: 'http://localhost:8794/callback',
    }, 'POST'],
    ['integrations/connections/slack', { status: 'disabled' }, 'PATCH'],
    ['integrations/ai/preferences', { enabled: true }, 'PATCH'],
    ['governance/auditors', { userId: 'platform-agent' }, 'POST'],
    ['governance/reviews', {
      title: '監査者は棚卸しを作成不可', periodFrom: '2026-12-01T00:00:00.000Z',
      periodTo: '2026-12-02T00:00:00.000Z', supervisorId: 'admin',
    }, 'POST'],
    ['governance/restore/verify', { reportId: crypto.randomUUID() }, 'POST'],
  ];
  for (const [path, payload, method] of mutations) {
    const response = await call(path, cookies.agent, payload, { method });
    await failure(response, 403, 'AUDITOR_READ_ONLY');
  }
  const upload = await call(
    `tickets/${vpnTicket}/attachments?filename=deny.txt&visibility=public`,
    cookies.agent, undefined, {
      method: 'POST', headers: { 'content-type': 'text/plain' }, rawBody: 'auditor deny',
    },
  );
  await failure(upload, 403, 'AUDITOR_READ_ONLY');
  assert.equal(await count('SELECT count(*) AS n FROM operations'), operationsBefore);

  // Logout and sign-in remain available while the grant is active.
  await json(await call('local/logout', cookies.agent, undefined, { method: 'POST' }));
  await failure(await call('me', cookies.agent), 401, 'AUTH_REQUIRED');
  const signedInAgain = await login('agent');
  assert.equal((await json(await call('governance/status', signedInAgain))).auditor.granted, true);

  const revoked = await json(await call('governance/auditors/agent/revoke', cookies.admin, {
    reason: '中央HTTP受入の終了',
  }));
  assert.equal(revoked.revoked, true);
  assert.equal((await json(await call('governance/status', signedInAgain))).auditor.granted, false);
  await failure(await call('audit', signedInAgain), 403, 'FORBIDDEN');
  const writeAgain = await call(`tickets/${vpnTicket}/replies`, signedInAgain, {
    body: '監査権限取消後の通常返信', visibility: 'public',
  });
  assert.equal(writeAgain.status, 201, await writeAgain.clone().text());
  cookies.agent = signedInAgain;
});

function planPayloadForAuditDeny() {
  const now = Date.now();
  return {
    title: '監査者は変更を作成不可', purpose: 'deny', impact: 'deny', risk: 'low',
    implementationPlan: 'deny', testPlan: 'deny', backoutPlan: 'deny',
    plannedStart: new Date(now - 60_000).toISOString(),
    plannedEnd: new Date(now + 3_600_000).toISOString(),
    ticketId: serviceTicketId, assetIds: [managedAssetId],
    ownerId: 'agent', approverId: 'manager', reviewerId: 'service-owner',
  };
}

test('local integration jobs and the IdP boundary use the central entry', async () => {
  const dashboard = await json(await call('integrations', cookies.admin));
  assert.equal(dashboard.mode, 'local_mock');
  assert.equal(dashboard.external, false);
  assert.equal(dashboard.realServiceVerified, false);
  assert.equal(dashboard.sources.length, 10);

  const tested = await call('integrations/tests', cookies.admin, {});
  assert.equal(tested.status, 201, await tested.clone().text());
  const testResult = await json(tested);
  assert.equal(testResult.runs.length, 10);
  assert.ok(testResult.runs.every((run) => run.state === 'passed'));
  assert.ok(testResult.runs.every((run) => run.external === 0));

  const adminEmail = (await first(`SELECT email FROM users WHERE id = 'admin'`)).email;
  const issued = await json(await call('integrations/idp/assertions', cookies.admin, {
    subject: 'central-external-admin', email: adminEmail, displayName: '高橋 蓮',
    audience: 'surf-local', nonce: 'central-nonce-123',
    redirectUri: 'http://localhost:8794/integrations/callback', ttlSeconds: 120,
  }));
  assert.ok(issued.assertion);
  const exchanged = await call('integrations/idp/exchange', undefined, {
    assertion: issued.assertion, nonce: 'central-nonce-123',
    redirectUri: 'http://localhost:8794/integrations/callback', audience: 'surf-local',
  });
  assert.equal(exchanged.status, 200, await exchanged.clone().text());
  const integrationCookie = exchanged.headers.get('set-cookie').split(';')[0];
  assert.match(integrationCookie, /^surf_integration_session=/);
  assert.equal((await call('me', integrationCookie)).status, 401);
  assert.equal((await json(await call('integrations/idp/session', integrationCookie))).coreSession, false);
  await json(await call('integrations/idp/revoke', integrationCookie, {}));
  await failure(await call('integrations/idp/session', integrationCookie), 401, 'AUTH_REQUIRED');

  const job = await json(await call('integrations/okta/jobs', cookies.admin, {
    operationKey: 'central-asset-sync-1', kind: 'asset.sync',
    externalId: 'central-asset-1', maxAttempts: 2,
    payload: {
      externalId: 'central-asset-1', assetTag: 'CENTRAL-OKTA-1', name: '中央受入の連携端末',
      category: 'device', status: 'in_stock', groupId: 'helpdesk',
    },
  }));
  assert.equal(job.job.state, 'queued');
  const processed = await json(await call('integrations/jobs/process', cookies.admin, {
    limit: 50, source: 'okta',
  }));
  assert.ok(processed.jobs.succeeded >= 1);
  const imported = await first(`SELECT id,name,status FROM assets WHERE asset_tag = 'CENTRAL-OKTA-1'`);
  assert.equal(imported.name, '中央受入の連携端末');
  assert.equal(await count(`SELECT count(*) AS n FROM integration_external_ids
    WHERE source = 'okta' AND resource_type = 'asset' AND external_id = 'central-asset-1'`), 1);
});

test('restore reports and ticket/asset/report visibility stay consistent', async () => {
  const users = await count('SELECT count(*) AS n FROM users');
  const tickets = await count('SELECT count(*) AS n FROM tickets');
  const now = new Date().toISOString();
  const reportId = crypto.randomUUID();
  const acl = await all(`SELECT id,role,active,department,manager_id,authz_version
    FROM users ORDER BY id`);
  const groups = await all('SELECT id,active,successor_id FROM support_groups ORDER BY id');
  const memberships = await all('SELECT user_id,group_id FROM memberships ORDER BY user_id,group_id');
  const departments = await all('SELECT id,title,parent_id,head_user_id FROM departments ORDER BY id');
  await app.db.prepare(`INSERT INTO restore_reports
    (id,backup_id,label,status,generated_at,restored_at,source_created_at,format_version,
     schema_version,target_path,manifest_sha256,payload_sha256,source_tree_sha256,summary_json,
     counts_json,attachments_json,acl_json,search_json,history_json,checks_json,report_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    reportId, 'central-backup', '中央HTTP受入の復元', 'verified', now, now, now, 1, 1,
    '/tmp/surf-central-entry-restored', 'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64),
    JSON.stringify({ status: 'verified', failed: 0 }),
    JSON.stringify({ users, tickets }),
    JSON.stringify({ counts: { total: 0, approved: 0, pending: 0, rejected: 0, approved_bytes: 0 } }),
    JSON.stringify({ users: acl, groups, memberships, departments }),
    JSON.stringify({ digest: null }), JSON.stringify({}),
    JSON.stringify([{ id: 'restored', status: 'pass' }]), JSON.stringify({}), now,
  ).run();

  const reports = await json(await call('restore-reports', cookies.admin));
  assert.ok(reports.reports.some((entry) => entry.id === reportId));
  assert.equal((await call('restore-reports/' + reportId, cookies.admin)).status, 200);
  await failure(await call('restore-reports', cookies.agent), 403, 'FORBIDDEN');
  await failure(await call('restore-reports/' + reportId, cookies.requester), 403, 'FORBIDDEN');
  const restore = await json(await call('governance/restore', cookies.admin));
  assert.equal(restore.latest.report_id, reportId);
  assert.equal(restore.latest.status, 'match');
  const verified = await call('governance/restore/verify', cookies.admin, { reportId });
  assert.equal(verified.status, 201, await verified.clone().text());

  await failure(await call('tickets/' + platformTicket, cookies.requester), 404, 'NOT_FOUND');
  assert.equal((await call('tickets/' + platformTicket, cookies['platform-agent'])).status, 200);
  const requesterTickets = await json(await call('tickets', cookies.requester));
  assert.equal(requesterTickets.tickets.some((ticket) => ticket.id === platformTicket), false);

  const requesterReport = await json(await call('reports', cookies.requester));
  assert.ok(requesterReport.byGroup.every((group) => group.group_id !== 'platform'));
  const adminReport = await json(await call('reports', cookies.admin));
  assert.ok(adminReport.byGroup.some((group) => group.group_id === 'platform'));

  const platformAssets = await json(await call('assets', cookies['platform-agent']));
  assert.equal(platformAssets.assets.some((asset) => asset.id === managedAssetId), false);
  assert.equal((await call('assets/' + managedAssetId, cookies['platform-agent'])).status, 404);
  assert.equal((await call('assets/' + managedAssetId, cookies.requester)).status, 200);

  const privateUpload = await call(
    `tickets/${serviceTicketId}/attachments?filename=central-private.txt&visibility=private`,
    cookies.agent, undefined, {
      method: 'POST', headers: { 'content-type': 'text/plain' }, rawBody: 'private staff note',
    },
  );
  assert.equal(privateUpload.status, 201, await privateUpload.clone().text());
  const privateId = (await privateUpload.json()).attachment.id;
  const requesterAttachments = await json(await call(
    `tickets/${serviceTicketId}/attachments`, cookies.requester));
  assert.equal(requesterAttachments.attachments.some((entry) => entry.id === privateId), false);
  const agentAttachments = await json(await call(
    `tickets/${serviceTicketId}/attachments`, cookies.agent));
  assert.ok(agentAttachments.attachments.some((entry) => entry.id === privateId));
  await failure(await call(
    `tickets/${serviceTicketId}/attachments/${privateId}/download`, cookies.requester,
    undefined, { method: 'POST' }), 404, 'NOT_FOUND');
});
