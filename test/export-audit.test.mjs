import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { site, ok } from './company-helpers.mjs';
import { example } from '../local/policies-fixture.mjs';
import { snapshotPersistence } from '../local/backup-snapshot.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const ticket = 'c0000000-0000-4000-8000-000000000001';
const newActions = [
  'report.export', 'report.monthly.export', 'inventory.export',
  'attachment.download.issue', 'attachment.download', 'policy.original.download',
];
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const actionSql = newActions.map((action) => `'${action}'`).join(', ');

const rows = async (s, sql, ...args) => (await s.db.prepare(sql).bind(...args).all()).results;
const one = async (s, sql, ...args) => s.db.prepare(sql).bind(...args).first();
const exportRows = (s) => rows(s,
  `SELECT * FROM operations WHERE action IN (${actionSql}) ORDER BY occurred_at, rowid`);

function csvDataRows(text) {
  return text.replace(/\r\n$/, '').split('\r\n').length - 1;
}

async function upload(s, cookie, type, targetId, {
  filename = 'export.txt',
  bytes = Buffer.from('export attachment body'),
  contentType = 'text/plain',
  visibility = 'public',
} = {}) {
  const collection = type === 'request' ? 'requests' : 'tickets';
  const query = new URLSearchParams({ filename, visibility });
  const response = await fetch(`${s.origin}/api/v1/${collection}/${targetId}/attachments?${query}`, {
    method: 'POST',
    headers: {
      origin: s.origin, cookie, 'content-type': contentType, 'idempotency-key': crypto.randomUUID(),
    },
    body: bytes,
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return data.attachment;
}

async function sign(s, cookie, type, targetId, attachmentId) {
  const collection = type === 'request' ? 'requests' : 'tickets';
  const response = await s.call(
    `${collection}/${targetId}/attachments/${attachmentId}/download`, cookie, undefined, 'POST');
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data.download;
}

async function download(s, cookie, url) {
  const response = await fetch(new URL(url, s.origin), { headers: cookie ? { cookie } : {} });
  const bytes = new Uint8Array(await response.clone().arrayBuffer());
  return { response, bytes };
}

function tokenPayload(url) {
  const token = new URL(url, 'http://localhost').searchParams.get('token');
  assert.ok(token);
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
}

async function createRequest(s) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await s.db.batch([
    s.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,created_at,updated_at)
      VALUES (?, 'pc-loan', 1, 'requester', 'manager', 'service-owner', 'manager', ?, ?)`)
      .bind(id, now, now),
    s.db.prepare(`INSERT INTO catalog_submissions
      (request_id,content_version,answers_json,submitted_at) VALUES (?, 1, ?, ?)`)
      .bind(id, JSON.stringify({ reason: '書き出し監査の対象' }), now),
  ]);
  return id;
}

async function createCampaign(s, admin) {
  await ok(await s.call('assets', admin, {
    assetTag: `EXPORT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
    name: '書き出し監査の対象',
    category: 'device',
    status: 'in_use',
    groupId: 'helpdesk',
    assignedUserId: 'requester',
    location: '東京',
    serialNumber: 'EXPORT-001',
    equipment: { kind: 'pc', product: 'Model', department: '総務' },
  }));
  return (await ok(await s.call('asset-review/open', admin, { title: '書き出し監査' }))).targetId;
}

async function createPolicy(s, admin, overrides = {}) {
  return (await ok(await s.call('policies', admin, { ...example, ...overrides }))).targetId;
}

test('successful exports and downloads record actor, time, target, conditions and row counts', async (t) => {
  const s = await site(t, 'alpha');
  const [admin, agent, requester] = await Promise.all(
    ['admin', 'agent', 'requester'].map((persona) => s.login(persona)));
  const started = Date.now();

  const period = 'from=2024-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z';
  const filtered = `${period}&category=network&groupId=helpdesk&assigneeId=agent`;
  const summaryResponse = await s.call(`reports?${filtered}&format=csv`, admin);
  assert.equal(summaryResponse.status, 200);
  const summaryText = await summaryResponse.text();
  assert.match(summaryText, /^"開始\(UTC\)"/);
  const detailsResponse = await s.call(`reports?${filtered}&format=details`, admin);
  assert.equal(detailsResponse.status, 200);
  const detailsText = await detailsResponse.text();
  assert.match(detailsText, /^"番号"/);

  const campaign = await createCampaign(s, admin);
  const inventoryResponse = await s.call(`asset-review/export?campaign=${campaign}`, admin);
  assert.equal(inventoryResponse.status, 200);
  const inventoryText = await inventoryResponse.text();
  assert.match(inventoryText, /^棚卸ID,/);

  await ok(await s.call('reports/monthly', admin, { month: '2024-02' }));
  const organizationResponse = await s.call('reports/monthly?month=2024-02&format=csv', admin);
  assert.equal(organizationResponse.status, 200);
  const organizationText = await organizationResponse.text();
  const visibleResponse = await s.call('reports/monthly?month=2024-02&format=csv', agent);
  assert.equal(visibleResponse.status, 200);
  const visibleText = await visibleResponse.text();

  const policyId = await createPolicy(s, admin);
  const originalResponse = await s.call(`policies/${policyId}/original`, agent);
  assert.equal(originalResponse.status, 200);
  assert.equal(await originalResponse.text(),
    Buffer.from(example.bytes, 'base64').toString('utf8'));

  const ticketAttachment = await upload(s, agent, 'ticket', ticket, {
    filename: 'ticket-export.txt', bytes: Buffer.from('ticket export attachment body'),
  });
  const ticketIssue = await sign(s, agent, 'ticket', ticket, ticketAttachment.id);
  const ticketIssuePayload = tokenPayload(ticketIssue.url);
  const ticketDownload = await download(s, agent, ticketIssue.url);
  assert.equal(ticketDownload.response.status, 200);
  assert.equal(Buffer.from(ticketDownload.bytes).toString(), 'ticket export attachment body');

  const requestId = await createRequest(s);
  const requestAttachment = await upload(s, requester, 'request', requestId, {
    filename: 'request-export.txt', bytes: Buffer.from('request export attachment body'),
  });
  const requestIssue = await sign(s, requester, 'request', requestId, requestAttachment.id);
  const requestIssuePayload = tokenPayload(requestIssue.url);
  const requestDownload = await download(s, requester, requestIssue.url);
  assert.equal(requestDownload.response.status, 200);
  assert.equal(Buffer.from(requestDownload.bytes).toString(), 'request export attachment body');

  const events = await exportRows(s);
  const byAction = (action) => events.filter((row) => row.action === action);
  assert.equal(byAction('report.export').length, 2);
  assert.equal(byAction('report.monthly.export').length, 2);
  assert.equal(byAction('inventory.export').length, 1);
  assert.equal(byAction('attachment.download.issue').length, 2);
  assert.equal(byAction('attachment.download').length, 2);
  assert.equal(byAction('policy.original.download').length, 1);

  const occurred = (row) => {
    assert.ok(Date.parse(row.occurred_at) >= started - 1000);
    assert.ok(Date.parse(row.occurred_at) <= Date.now() + 1000);
  };
  const shape = (row) => {
    assert.match(row.event_id, uuidPattern);
    assert.match(row.operation_id, uuidPattern);
    assert.match(row.request_hash, /^[0-9a-f]{64}$/);
    assert.ok(row.correlation_id);
    occurred(row);
  };
  const detail = (row) => JSON.parse(row.detail);

  const summaryEvent = byAction('report.export').find((row) => row.target_id === 'report:summary');
  const detailsEvent = byAction('report.export').find((row) => row.target_id === 'report:details');
  assert.ok(summaryEvent && detailsEvent);
  for (const row of [summaryEvent, detailsEvent]) {
    shape(row);
    assert.equal(row.actor_id, 'admin');
  }
  assert.deepEqual(detail(summaryEvent), {
    format: 'csv', rows: csvDataRows(summaryText),
    from: '2024-01-01T00:00:00.000Z', to: '2099-01-01T00:00:00.000Z',
    category: 'network', groupId: 'helpdesk', assigneeId: 'agent',
  });
  assert.deepEqual(detail(detailsEvent), {
    format: 'details', rows: csvDataRows(detailsText),
    from: '2024-01-01T00:00:00.000Z', to: '2099-01-01T00:00:00.000Z',
    category: 'network', groupId: 'helpdesk', assigneeId: 'agent',
  });

  const inventoryEvent = byAction('inventory.export')[0];
  shape(inventoryEvent);
  assert.equal(inventoryEvent.actor_id, 'admin');
  assert.equal(inventoryEvent.target_id, campaign);
  assert.deepEqual(detail(inventoryEvent), { format: 'csv', rows: csvDataRows(inventoryText) });

  const monthlyEvents = byAction('report.monthly.export');
  const organizationEvent = monthlyEvents.find((row) => detail(row).scope === 'organization');
  const visibleEvent = monthlyEvents.find((row) => detail(row).scope === 'visible');
  assert.ok(organizationEvent && visibleEvent);
  shape(organizationEvent);
  shape(visibleEvent);
  assert.equal(organizationEvent.actor_id, 'admin');
  assert.equal(organizationEvent.target_id, 'monthly-report:2024-02');
  assert.deepEqual(detail(organizationEvent), {
    format: 'csv', rows: csvDataRows(organizationText), month: '2024-02', scope: 'organization',
  });
  assert.equal(visibleEvent.actor_id, 'agent');
  assert.equal(visibleEvent.target_id, 'monthly-report:2024-02');
  assert.deepEqual(detail(visibleEvent), {
    format: 'csv', rows: csvDataRows(visibleText), month: '2024-02', scope: 'visible',
  });

  const issueEvents = byAction('attachment.download.issue');
  const ticketIssueEvent = issueEvents.find((row) => row.target_id === ticketAttachment.id);
  const requestIssueEvent = issueEvents.find((row) => row.target_id === requestAttachment.id);
  assert.ok(ticketIssueEvent && requestIssueEvent);
  for (const row of [ticketIssueEvent, requestIssueEvent]) shape(row);
  assert.equal(ticketIssueEvent.actor_id, 'agent');
  assert.deepEqual(detail(ticketIssueEvent), { targetType: 'ticket', targetId: ticket });
  assert.equal(ticketIssuePayload.issueEventId, ticketIssueEvent.event_id);
  assert.equal(requestIssueEvent.actor_id, 'requester');
  assert.deepEqual(detail(requestIssueEvent), { targetType: 'request', targetId: requestId });
  assert.equal(requestIssuePayload.issueEventId, requestIssueEvent.event_id);

  const downloadEvents = byAction('attachment.download');
  const ticketDownloadEvent = downloadEvents.find((row) => row.target_id === ticketAttachment.id);
  const requestDownloadEvent = downloadEvents.find((row) => row.target_id === requestAttachment.id);
  assert.ok(ticketDownloadEvent && requestDownloadEvent);
  for (const row of [ticketDownloadEvent, requestDownloadEvent]) shape(row);
  assert.equal(ticketDownloadEvent.actor_id, 'agent');
  assert.deepEqual(detail(ticketDownloadEvent), {
    targetType: 'ticket', targetId: ticket, issueEventId: ticketIssueEvent.event_id,
  });
  assert.equal(requestDownloadEvent.actor_id, 'requester');
  assert.deepEqual(detail(requestDownloadEvent), {
    targetType: 'request', targetId: requestId, issueEventId: requestIssueEvent.event_id,
  });

  const policyEvent = byAction('policy.original.download')[0];
  shape(policyEvent);
  assert.equal(policyEvent.actor_id, 'agent');
  assert.equal(policyEvent.target_id, policyId);
  assert.deepEqual(detail(policyEvent), {});
});

test('every export is refused with 500 and no data when its audit insert fails, then succeeds after the trigger is removed', async (t) => {
  const s = await site(t, 'alpha');
  const [admin, agent, requester] = await Promise.all(
    ['admin', 'agent', 'requester'].map((persona) => s.login(persona)));
  const period = 'from=2024-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z';
  const campaign = await createCampaign(s, admin);
  await ok(await s.call('reports/monthly', admin, { month: '2024-02' }));
  const policyId = await createPolicy(s, admin);
  const ticketAttachment = await upload(s, agent, 'ticket', ticket, {
    filename: 'blocked-ticket.txt', bytes: Buffer.from('ticket attachment export body'),
  });
  const requestId = await createRequest(s);
  const requestAttachment = await upload(s, requester, 'request', requestId, {
    filename: 'blocked-request.txt', bytes: Buffer.from('request attachment export body'),
  });
  const ticketIssue = await sign(s, agent, 'ticket', ticket, ticketAttachment.id);
  const requestIssue = await sign(s, requester, 'request', requestId, requestAttachment.id);

  const blocked = async (action, send, absent) => {
    const before = Number((await one(s,
      'SELECT count(*) AS n FROM operations WHERE action = ?', action)).n);
    await s.db.prepare(`CREATE TRIGGER block_export_audit BEFORE INSERT ON operations
      WHEN NEW.action = '${action}' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`).run();
    let response;
    let body;
    try {
      response = await send();
      body = await response.text();
    } finally {
      await s.db.prepare('DROP TRIGGER block_export_audit').run();
    }
    assert.equal(response.status, 500, body);
    assert.equal(response.headers.get('content-disposition'), null);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
    for (const marker of absent) {
      assert.equal(body.includes(marker), false, `response leaked ${marker}`);
    }
    const after = Number((await one(s,
      'SELECT count(*) AS n FROM operations WHERE action = ?', action)).n);
    assert.equal(after, before);
    const retried = await send();
    assert.equal(retried.status, 200);
    await retried.arrayBuffer();
    const incremented = Number((await one(s,
      'SELECT count(*) AS n FROM operations WHERE action = ?', action)).n);
    assert.equal(incremented, before + 1);
  };

  await blocked('report.export',
    () => s.call(`reports?${period}&format=csv`, admin), ['開始(UTC)', '全体']);
  await blocked('report.export',
    () => s.call(`reports?${period}&format=details`, admin), ['受付(UTC)', '番号']);
  await blocked('report.monthly.export',
    () => s.call('reports/monthly?month=2024-02&format=csv', admin), ['対象月(JST)']);
  await blocked('inventory.export',
    () => s.call(`asset-review/export?campaign=${campaign}`, admin), ['棚卸ID', '資産ID']);
  await blocked('attachment.download.issue',
    () => s.call(`tickets/${ticket}/attachments/${ticketAttachment.id}/download`, agent, undefined, 'POST'),
    ['token=', '"download"']);
  await blocked('attachment.download.issue',
    () => s.call(`requests/${requestId}/attachments/${requestAttachment.id}/download`, requester, undefined, 'POST'),
    ['token=', '"download"']);
  await blocked('attachment.download',
    () => fetch(new URL(ticketIssue.url, s.origin), { headers: { cookie: agent } }),
    ['ticket attachment export body']);
  await blocked('attachment.download',
    () => fetch(new URL(requestIssue.url, s.origin), { headers: { cookie: requester } }),
    ['request attachment export body']);
  await blocked('policy.original.download',
    () => s.call(`policies/${policyId}/original`, admin), ['第1条', '貸与端末']);
});

test('recordExport writes nothing and returns the same 401 when the session or authorization changed', async (t) => {
  const s = await site(t, 'alpha');
  const cookie = await s.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  const actor = await one(s,
    "SELECT id,role,name,department,authz_version FROM users WHERE id = 'admin'");
  const built = await build({
    entryPoints: [join(root, 'src/export-audit.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const { recordExport } = await import(
    'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
  const headerKey = crypto.randomUUID();
  const context = (current = actor) => ({
    db: s.db.withSession('first-primary'),
    actor: current,
    session,
    correlation: crypto.randomUUID(),
    request: new Request('http://127.0.0.1:8794/api/v1/reports', {
      headers: { 'idempotency-key': headerKey },
    }),
  });
  const count = async () => Number((await one(s,
    "SELECT count(*) AS n FROM operations WHERE action = 'report.export'")).n);

  const before = await count();
  const eventId = await recordExport(context(), {
    action: 'report.export', target: 'report:summary', detail: { format: 'csv', rows: 1 },
  });
  assert.match(eventId, uuidPattern);
  assert.equal(await count(), before + 1);
  const stored = await one(s, "SELECT * FROM operations WHERE event_id = ?", eventId);
  assert.notEqual(stored.operation_id, headerKey);
  assert.match(stored.operation_id, uuidPattern);
  assert.equal(stored.actor_id, 'admin');

  await s.db.prepare('UPDATE local_sessions SET expires_at = unixepoch() - 1 WHERE token = ?')
    .bind(session).run();
  try {
    await assert.rejects(
      () => recordExport(context(), {
        action: 'report.export', target: 'report:summary', detail: { format: 'csv', rows: 1 },
      }),
      (error) => {
        assert.equal(error.status, 401);
        assert.equal(error.code, 'AUTH_REQUIRED');
        assert.equal(error.message, 'サインインが必要です。');
        return true;
      },
    );
    assert.equal(await count(), before + 1);
  } finally {
    await s.db.prepare('UPDATE local_sessions SET expires_at = unixepoch() + 28800 WHERE token = ?')
      .bind(session).run();
  }

  await s.db.prepare("UPDATE users SET authz_version = authz_version + 1 WHERE id = 'admin'").run();
  try {
    await assert.rejects(
      () => recordExport(context({ ...actor }), {
        action: 'report.export', target: 'report:summary', detail: { format: 'csv', rows: 1 },
      }),
      (error) => error.status === 401 && error.code === 'AUTH_REQUIRED',
    );
    assert.equal(await count(), before + 1);
  } finally {
    await s.db.prepare('UPDATE users SET authz_version = ? WHERE id = ?')
      .bind(actor.authz_version, 'admin').run();
  }
});

test('audit details keep only fixed fields and never store file names, content, tokens, or unknown IDs', async (t) => {
  const s = await site(t, 'alpha');
  const [admin, agent, requester] = await Promise.all(
    ['admin', 'agent', 'requester'].map((persona) => s.login(persona)));
  const marker = `marker-${crypto.randomUUID()}`;
  const unknownGroup = `group-${marker}`;
  const unknownAssignee = `assignee-${marker}`;

  const policyId = await createPolicy(s, admin, {
    code: `M-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
    title: marker,
    filename: `${marker}.md`,
    bytes: Buffer.from(`# ${marker}\n本文 ${marker}`).toString('base64'),
  });
  const original = await s.call(`policies/${policyId}/original`, admin);
  assert.equal(original.status, 200);
  assert.ok((await original.text()).includes(marker));

  const attachment = await upload(s, agent, 'ticket', ticket, {
    filename: `${marker}.txt`, bytes: Buffer.from(`attachment body ${marker}`),
  });
  const issue = await sign(s, agent, 'ticket', ticket, attachment.id);
  assert.equal(issue.attachment.filename, `${marker}.txt`);
  const fetched = await download(s, agent, issue.url);
  assert.equal(fetched.response.status, 200);
  assert.ok(Buffer.from(fetched.bytes).toString().includes(marker));

  const period = 'from=2024-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z';
  const unknownResponse = await s.call(
    `reports?${period}&format=csv&category=device&groupId=${encodeURIComponent(unknownGroup)}` +
    `&assigneeId=${encodeURIComponent(unknownAssignee)}`, admin);
  assert.equal(unknownResponse.status, 200);
  await unknownResponse.arrayBuffer();
  const plainResponse = await s.call(`reports?${period}&format=details`, admin);
  assert.equal(plainResponse.status, 200);
  await plainResponse.arrayBuffer();

  const events = await exportRows(s);
  const unknown = events.find((row) =>
    row.action === 'report.export' && row.target_id === 'report:summary' &&
    JSON.parse(row.detail).unknownGroup === true);
  assert.ok(unknown);
  const unknownDetail = JSON.parse(unknown.detail);
  assert.deepEqual(unknownDetail, {
    format: 'csv', rows: 1,
    from: '2024-01-01T00:00:00.000Z', to: '2099-01-01T00:00:00.000Z',
    category: 'device', unknownGroup: true, unknownAssignee: true,
  });
  assert.equal(JSON.stringify(unknown).includes(unknownGroup), false);
  assert.equal(JSON.stringify(unknown).includes(unknownAssignee), false);

  const plain = events.find((row) =>
    row.action === 'report.export' && row.target_id === 'report:details');
  assert.ok(plain);
  const plainDetail = JSON.parse(plain.detail);
  assert.equal(plainDetail.category, null);
  assert.equal(plainDetail.groupId, null);
  assert.equal(plainDetail.assigneeId, null);

  const allowed = {
    'report.export': new Set([
      'format', 'rows', 'from', 'to', 'category', 'groupId', 'assigneeId',
      'unknownGroup', 'unknownAssignee',
    ]),
    'report.monthly.export': new Set(['format', 'rows', 'month', 'scope']),
    'inventory.export': new Set(['format', 'rows']),
    'attachment.download.issue': new Set(['targetType', 'targetId']),
    'attachment.download': new Set(['targetType', 'targetId', 'issueEventId']),
    'policy.original.download': new Set(),
  };
  for (const row of events) {
    for (const key of Object.keys(JSON.parse(row.detail))) {
      assert.ok(allowed[row.action].has(key), `${row.action} has unexpected key ${key}`);
    }
  }

  const allOperations = await rows(s, 'SELECT * FROM operations');
  assert.equal(JSON.stringify(allOperations).includes(marker), false);
});

test('denied or broken exports keep access_events and add no success audit row', async (t) => {
  const s = await site(t, 'alpha');
  const [admin, agent, requester, platformAgent] = await Promise.all(
    ['admin', 'agent', 'requester', 'platform-agent'].map((persona) => s.login(persona)));
  const period = 'from=2024-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z';
  const policyId = await createPolicy(s, admin);
  const attachment = await upload(s, agent, 'ticket', ticket, {
    filename: 'denied.txt', bytes: Buffer.from('denied attachment body'),
  });
  const countNew = async () => Number((await one(s,
    `SELECT count(*) AS n FROM operations WHERE action IN (${actionSql})`)).n);
  const denied = async (response, status, reason) => {
    assert.equal(response.status, status);
    const body = await response.json();
    const event = await one(s,
      'SELECT actor_id, reason_code FROM access_events WHERE correlation_id = ?', body.correlationId);
    assert.ok(event, `missing access_events row for ${body.correlationId}`);
    assert.equal(event.reason_code, reason);
    return body;
  };

  assert.equal(await countNew(), 0);
  await denied(await s.call(`reports?${period}&format=csv`, requester), 403, 'FORBIDDEN');
  await denied(await s.call(`reports?${period}&format=details`, requester), 403, 'FORBIDDEN');
  await denied(await s.call('reports/monthly?month=2024-02&format=csv', requester), 403, 'FORBIDDEN');
  await denied(await s.call('asset-review/export?campaign=' + crypto.randomUUID(), agent), 403, 'FORBIDDEN');
  await denied(await s.call(`tickets/${ticket}/attachments/${attachment.id}/download`,
    platformAgent, undefined, 'POST'), 404, 'NOT_FOUND');
  await denied(await s.call(`tickets/${ticket}/attachments/${attachment.id}/download`,
    agent), 403, 'DOWNLOAD_TOKEN_INVALID');
  await denied(await s.call(`policies/${policyId}/original`, requester), 404, 'NOT_FOUND');
  assert.equal(await countNew(), 0);

  const pendingId = crypto.randomUUID();
  const pendingBytes = Buffer.from('pending attachment body');
  const pendingHash = createHash('sha256').update(pendingBytes).digest('hex');
  const stagingKey = `quarantine/ticket/${ticket}/${pendingId}`;
  await s.db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,
     visibility,status,staging_key,created_at)
    VALUES (?,'ticket',?,'agent','pending.txt','text/plain',?,?,'public','pending',?,?)`)
    .bind(pendingId, ticket, pendingBytes.length, pendingHash, stagingKey, new Date().toISOString()).run();
  await denied(await s.call(`tickets/${ticket}/attachments/${pendingId}/download`,
    agent, undefined, 'POST'), 409, 'ATTACHMENT_NOT_READY');
  assert.equal(await countNew(), 0);

  const issue = await sign(s, agent, 'ticket', ticket, attachment.id);
  const beforeDownload = Number((await one(s,
    "SELECT count(*) AS n FROM operations WHERE action = 'attachment.download'")).n);
  const bucket = await s.mf.getR2Bucket('ATTACHMENTS');
  const { object_key: approvedKey } = await one(s,
    'SELECT object_key FROM attachments WHERE id = ?', attachment.id);
  await bucket.put(approvedKey, Buffer.from('tampered attachment'));
  await denied(await download(s, agent, issue.url).then(({ response }) => response),
    409, 'ATTACHMENT_CORRUPTED');
  assert.equal(Number((await one(s,
    "SELECT count(*) AS n FROM operations WHERE action = 'attachment.download'")).n), beforeDownload);

  const brokenPolicy = await createPolicy(s, admin, {
    code: `B-${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
  });
  await bucket.put(`policies/${brokenPolicy}`, Buffer.from('tampered policy'));
  const beforePolicy = Number((await one(s,
    "SELECT count(*) AS n FROM operations WHERE action = 'policy.original.download'")).n);
  await denied(await s.call(`policies/${brokenPolicy}/original`, admin), 409, 'POLICY_INTEGRITY');
  assert.equal(Number((await one(s,
    "SELECT count(*) AS n FROM operations WHERE action = 'policy.original.download'")).n), beforePolicy);
});

test('audit kind filter and q search cover only the fixed export actions and targetId field', async (t) => {
  const s = await site(t, 'alpha');
  const [admin, agent] = await Promise.all(['admin', 'agent'].map((persona) => s.login(persona)));
  const period = 'from=2024-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z';
  const reportResponse = await s.call(`reports?${period}&format=csv`, admin);
  assert.equal(reportResponse.status, 200);
  await reportResponse.arrayBuffer();
  const attachment = await upload(s, agent, 'ticket', ticket, {
    filename: 'search.txt', bytes: Buffer.from('search attachment body'),
  });
  const issue = await sign(s, agent, 'ticket', ticket, attachment.id);
  const fetched = await download(s, agent, issue.url);
  assert.equal(fetched.response.status, 200);

  const marker = `hidden-${crypto.randomUUID()}`;
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?, 'admin', ?, 'ticket.update', ?, ?, ?, ?, ?)`)
    .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), 'h'.repeat(64),
      JSON.stringify({ targetId: marker }), crypto.randomUUID(), new Date().toISOString()).run();

  const exportAudit = await ok(await s.call('audit?kind=export', admin));
  assert.ok(exportAudit.events.length >= 1);
  const read = await one(s, `SELECT detail FROM governance_access_events
    WHERE action = 'audit.read' ORDER BY rowid DESC LIMIT 1`);
  assert.equal(JSON.parse(read.detail).filtered, true);
  assert.ok(exportAudit.events.every((event) => event.action === 'report.export'));
  assert.ok(exportAudit.events.some((event) => event.target_id === 'report:summary'));

  const downloadAudit = await ok(await s.call('audit?kind=download', admin));
  assert.ok(downloadAudit.events.some((event) => event.action === 'attachment.download'));
  assert.ok(downloadAudit.events.some((event) => event.action === 'attachment.download.issue'));
  assert.ok(downloadAudit.events.every((event) =>
    ['attachment.download.issue', 'attachment.download', 'policy.original.download'].includes(event.action)));

  const invalidKind = await s.call('audit?kind=other', admin);
  assert.equal(invalidKind.status, 400);
  assert.equal((await invalidKind.json()).code, 'INVALID_INPUT');

  const byTicket = await ok(await s.call(`audit?q=${encodeURIComponent(ticket)}`, admin));
  const found = byTicket.events.find((event) => event.action === 'attachment.download');
  assert.ok(found, 'ticket ID should find the attachment download');
  assert.equal(JSON.parse(found.detail).targetId, ticket);

  const otherDetail = await ok(await s.call(`audit?q=${encodeURIComponent(marker)}`, admin));
  assert.deepEqual(otherDetail.events, []);
});

test('export operations stay out of notifications and requester history and remain in backup snapshots', async (t) => {
  const s = await site(t, 'alpha');
  const [admin, agent, requester] = await Promise.all(
    ['admin', 'agent', 'requester'].map((persona) => s.login(persona)));
  const requestId = await createRequest(s);
  const attachment = await upload(s, requester, 'request', requestId, {
    filename: 'consumer.txt', bytes: Buffer.from('consumer attachment body'),
  });
  const requestBefore = await ok(await s.call(`requests/${requestId}`, requester));
  const before = {
    deliveryEvents: Number((await one(s, 'SELECT count(*) AS n FROM delivery_events')).n),
    deliveryMessages: Number((await one(s, 'SELECT count(*) AS n FROM delivery_messages')).n),
    watchSignals: Number((await one(s, 'SELECT count(*) AS n FROM assist_watch_signals')).n),
    shadowCases: Number((await one(s, 'SELECT count(*) AS n FROM assist_shadow_cases')).n),
    pins: Number((await one(s, 'SELECT count(*) AS n FROM surf_fulfillment_pins')).n),
  };

  const period = 'from=2024-01-01T00:00:00.000Z&to=2099-01-01T00:00:00.000Z';
  const reportResponse = await s.call(`reports?${period}&format=csv`, admin);
  assert.equal(reportResponse.status, 200);
  await reportResponse.arrayBuffer();
  const issue = await sign(s, requester, 'request', requestId, attachment.id);
  const fetched = await download(s, requester, issue.url);
  assert.equal(fetched.response.status, 200);
  const policyId = await createPolicy(s, admin);
  const original = await s.call(`policies/${policyId}/original`, admin);
  assert.equal(original.status, 200);
  await original.arrayBuffer();

  assert.equal(Number((await one(s, 'SELECT count(*) AS n FROM delivery_events')).n), before.deliveryEvents);
  assert.equal(Number((await one(s, 'SELECT count(*) AS n FROM delivery_messages')).n), before.deliveryMessages);
  assert.equal(Number((await one(s, 'SELECT count(*) AS n FROM assist_watch_signals')).n), before.watchSignals);
  assert.equal(Number((await one(s, 'SELECT count(*) AS n FROM assist_shadow_cases')).n), before.shadowCases);
  assert.equal(Number((await one(s, 'SELECT count(*) AS n FROM surf_fulfillment_pins')).n), before.pins);

  const requestAfter = await ok(await s.call(`requests/${requestId}`, requester));
  assert.deepEqual(requestAfter.history, requestBefore.history);
  assert.equal(JSON.stringify(requestAfter).includes('attachment.download'), false);

  const snapshot = await snapshotPersistence(s.db, await s.mf.getR2Bucket('ATTACHMENTS'));
  const byAction = new Map(snapshot.history.operations.by_action.map((row) => [row.action, Number(row.count)]));
  assert.equal(byAction.get('report.export'), 1);
  assert.equal(byAction.get('attachment.download.issue'), 1);
  assert.equal(byAction.get('attachment.download'), 1);
  assert.equal(byAction.get('policy.original.download'), 1);
});

test('the same signed URL records two downloads with one issueEventId and rejects tokens without it', async (t) => {
  const s = await site(t, 'alpha');
  const agent = await s.login('agent');
  const attachment = await upload(s, agent, 'ticket', ticket, {
    filename: 'repeat.txt', bytes: Buffer.from('repeat attachment body'),
  });
  const issue = await sign(s, agent, 'ticket', ticket, attachment.id);
  const issueEvent = await one(s,
    "SELECT event_id FROM operations WHERE action = 'attachment.download.issue' AND target_id = ?",
    attachment.id);
  assert.ok(issueEvent);

  for (let index = 0; index < 2; index += 1) {
    const fetched = await download(s, agent, issue.url);
    assert.equal(fetched.response.status, 200);
    assert.equal(Buffer.from(fetched.bytes).toString(), 'repeat attachment body');
  }
  const downloads = await rows(s,
    "SELECT * FROM operations WHERE action = 'attachment.download' AND target_id = ? ORDER BY rowid",
    attachment.id);
  assert.equal(downloads.length, 2);
  assert.notEqual(downloads[0].event_id, downloads[1].event_id);
  assert.notEqual(downloads[0].operation_id, downloads[1].operation_id);
  for (const row of downloads) {
    assert.deepEqual(JSON.parse(row.detail), {
      targetType: 'ticket', targetId: ticket, issueEventId: issueEvent.event_id,
    });
  }

  const bindings = await s.mf.getBindings();
  const secret = bindings.ATTACHMENT_SIGNING_KEY;
  const key = createHash('sha256').update(`surf-attachments-v1:${secret}`).digest();
  const url = new URL(issue.url, s.origin);
  const token = url.searchParams.get('token');
  const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
  for (const value of [undefined, 'not-a-uuid']) {
    const copy = { ...payload };
    if (value === undefined) delete copy.issueEventId;
    else copy.issueEventId = value;
    const body = Buffer.from(JSON.stringify(copy)).toString('base64url');
    const signature = createHmac('sha256', key).update(body).digest('base64url');
    url.searchParams.set('token', `${body}.${signature}`);
    const response = await fetch(url, { headers: { cookie: agent } });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'DOWNLOAD_TOKEN_INVALID');
  }
  const after = await rows(s,
    "SELECT count(*) AS n FROM operations WHERE action = 'attachment.download' AND target_id = ?",
    attachment.id);
  assert.equal(Number(after[0].n), 2);
});

test('new export actions are counted under audit retention', async (t) => {
  const s = await site(t, 'alpha');
  const admin = await s.login('admin');
  const old = '2020-01-01T00:00:00.000Z';
  for (const action of newActions) {
    await s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?, 'admin', ?, ?, ?, ?, '{}', ?, ?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), action, `old-${action}`,
        '0'.repeat(64), crypto.randomUUID(), old).run();
  }
  const scan = await s.call('retention/scan', admin, {});
  const body = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(body));
  assert.ok(body.counts.audit.counted >= newActions.length, JSON.stringify(body.counts.audit));
  const report = await ok(await s.call('governance/retention', admin));
  const audit = report.policies.find((policy) => policy.id === 'audit');
  assert.ok(audit.expired_count >= newActions.length);
  for (const action of newActions) {
    const row = await one(s, 'SELECT count(*) AS n FROM operations WHERE action = ? AND occurred_at = ?',
      action, old);
    assert.equal(Number(row.n), 1);
  }
});

test('content-disposition locations are fixed and match the operations that record exports', async () => {
  const files = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  }
  await walk(join(root, 'src'));
  const found = [];
  for (const file of files.sort()) {
    const source = await readFile(file, 'utf8');
    if (/content-disposition/i.test(source)) {
      found.push(file.slice(root.length).replaceAll('\\', '/'));
    }
  }
  const locations = [
    {
      file: 'src/report-csv.ts',
      operations: [
        { file: 'src/reports.ts', action: 'report.export' },
        { file: 'src/surveys.ts', action: 'report.monthly.export' },
      ],
    },
    {
      file: 'src/asset-count.ts',
      operations: [{ file: 'src/asset-count.ts', action: 'inventory.export' }],
    },
    {
      file: 'src/attachments.ts',
      operations: [{ file: 'src/attachments.ts', action: 'attachment.download' }],
    },
    {
      file: 'src/policies.ts',
      operations: [{ file: 'src/policies.ts', action: 'policy.original.download' }],
    },
  ];
  assert.deepEqual(found, locations.map((location) => location.file).sort());
  for (const location of locations) {
    assert.ok(location.operations.length > 0);
    for (const operation of location.operations) {
      const source = await readFile(join(root, operation.file), 'utf8');
      assert.ok(source.includes('recordExport('),
        `${location.file} operation ${operation.action} must call recordExport in ${operation.file}`);
      assert.ok(source.includes(`'${operation.action}'`),
        `${location.file} operation ${operation.action} is not named in ${operation.file}`);
    }
  }
});
