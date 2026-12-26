import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../local/runtime.mjs';
import { describeAccess, ACCESS_ROUTE_WORDS } from '../src/access-audit.ts';

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const HELP_TICKET = 'c0000000-0000-4000-8000-000000000001';
const PLATFORM_TICKET = 'c0000000-0000-4000-8000-000000000006';
const MISSING_UUID = '00000000-0000-4000-8000-000000000999';

async function launch(t, options = {}) {
  const app = await start(options);
  let closed = false;
  async function close() {
    if (!closed) await app.mf.dispose();
    closed = true;
  }
  t.after(close);
  const origin = app.url.origin;
  function call(path, cookie, body, method, opts = {}) {
    const headers = { ...(opts.headers ?? {}) };
    const verb = method ?? (body === undefined ? 'GET' : 'POST');
    if (opts.origin !== false && verb !== 'GET' && verb !== 'HEAD') headers.origin = origin;
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body !== undefined) {
      headers['content-type'] ??= 'application/json';
      headers['idempotency-key'] ??= opts.key ?? crypto.randomUUID();
      payload = JSON.stringify(body);
    }
    const target = path.startsWith('/') ? origin + path : origin + '/api/v1/' + path;
    return fetch(target, { method: verb, headers, body: payload });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona }, 'POST');
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  async function event(correlationId) {
    return app.db.prepare('SELECT * FROM access_events WHERE correlation_id = ?')
      .bind(correlationId).first();
  }
  async function rejection(response, status, code) {
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.equal(body.code, code);
    assert.ok(body.correlationId);
    const row = await event(body.correlationId);
    assert.ok(row, 'a rejected request has one access_events row');
    return { body, row };
  }
  async function countEvents() {
    return app.db.prepare('SELECT count(*) AS n FROM access_events').first('n');
  }
  return { ...app, origin, call, login, event, rejection, countEvents, close };
}

async function createRequest(app, cookie) {
  const response = await app.call('requests', cookie, {
    itemId: 'pc-loan', revision: 1,
    answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: '監査確認' },
  });
  const body = await response.json();
  assert.ok(response.ok, JSON.stringify(body));
  return body.targetId;
}

function expectAudit(row, expected) {
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(row[key], value, `${key}: ${JSON.stringify(row)}`);
  }
}

test('rejected ticket, request, admin, unauthenticated, origin and conflict operations keep full audit fields', async t => {
  const app = await launch(t);
  const [agent, platform, requester] = await Promise.all([
    app.login('agent'), app.login('platform-agent'), app.login('requester'),
  ]);

  const platformView = await app.call('tickets/' + PLATFORM_TICKET, agent);
  const platformViewBody = await platformView.json();
  assert.equal(platformView.status, 404);
  assert.equal(platformViewBody.code, 'NOT_FOUND');
  expectAudit(await app.event(platformViewBody.correlationId), {
    actor_id: 'agent', action: 'tickets', operation: 'read',
    target_id: PLATFORM_TICKET, reason_code: 'NOT_FOUND',
  });

  const platformUpdate = await app.call('tickets/' + PLATFORM_TICKET, agent, {}, 'PATCH');
  const platformUpdateBody = await platformUpdate.json();
  assert.equal(platformUpdate.status, 404);
  assert.equal(platformUpdateBody.code, 'NOT_FOUND');
  expectAudit(await app.event(platformUpdateBody.correlationId), {
    actor_id: 'agent', action: 'tickets', operation: 'update',
    target_id: PLATFORM_TICKET, reason_code: 'NOT_FOUND',
  });

  const platformReply = await app.call('tickets/' + PLATFORM_TICKET + '/replies', agent,
    { body: '確認します', visibility: 'public' });
  const platformReplyBody = await platformReply.json();
  assert.equal(platformReply.status, 404);
  assert.equal(platformReplyBody.code, 'NOT_FOUND');
  expectAudit(await app.event(platformReplyBody.correlationId), {
    actor_id: 'agent', action: 'tickets', operation: 'submit.replies',
    target_id: PLATFORM_TICKET, reason_code: 'NOT_FOUND',
  });

  const requestId = await createRequest(app, requester);
  const decision = await app.call('requests/' + requestId + '/decision', requester,
    { version: 1, decision: 'approve', reason: '' });
  const decisionBody = await decision.json();
  assert.equal(decision.status, 403);
  expectAudit(await app.event(decisionBody.correlationId), {
    actor_id: 'requester', action: 'requests', operation: 'submit.decision',
    target_id: requestId, reason_code: 'FORBIDDEN',
  });

  const cancel = await app.call('requests/' + requestId + '/cancel', platform, { version: 1 });
  const cancelBody = await cancel.json();
  assert.equal(cancel.status, 404);
  expectAudit(await app.event(cancelBody.correlationId), {
    actor_id: 'platform-agent', action: 'requests', operation: 'submit.cancel',
    target_id: requestId, reason_code: 'NOT_FOUND',
  });

  const adminOnly = await app.call('audit', requester);
  const adminBody = await adminOnly.json();
  assert.equal(adminOnly.status, 403);
  expectAudit(await app.event(adminBody.correlationId), {
    actor_id: 'requester', action: 'audit', operation: 'read',
    target_id: null, reason_code: 'FORBIDDEN',
  });

  const anonymous = await app.call('tickets/' + HELP_TICKET, null);
  const anonymousBody = await anonymous.json();
  assert.equal(anonymous.status, 401);
  assert.equal(anonymousBody.code, 'AUTH_REQUIRED');
  expectAudit(await app.event(anonymousBody.correlationId), {
    actor_id: null, action: 'tickets', operation: 'read',
    target_id: HELP_TICKET, reason_code: 'AUTH_REQUIRED',
  });

  const noOrigin = await app.call('tickets/' + HELP_TICKET, agent, {}, 'PATCH', { origin: false });
  const noOriginBody = await noOrigin.json();
  assert.equal(noOrigin.status, 403);
  assert.equal(noOriginBody.code, 'ORIGIN_DENIED');
  expectAudit(await app.event(noOriginBody.correlationId), {
    actor_id: null, action: 'tickets', operation: 'update',
    target_id: HELP_TICKET, reason_code: 'ORIGIN_DENIED',
  });

  const missing = await app.call('tickets/' + MISSING_UUID, agent);
  const missingBody = await missing.json();
  assert.equal(missing.status, 404);
  assert.equal(missingBody.code, 'NOT_FOUND');
  expectAudit(await app.event(missingBody.correlationId), {
    actor_id: 'agent', action: 'tickets', operation: 'read',
    target_id: MISSING_UUID, reason_code: 'NOT_FOUND',
  });
  const withoutCorrelation = body => {
    const { correlationId, ...rest } = body;
    assert.ok(correlationId);
    return rest;
  };
  assert.deepEqual(withoutCorrelation(platformViewBody), withoutCorrelation(missingBody));

  const current = await app.db.prepare(`SELECT status,category,impact,urgency,group_id,assignee_id,tags,version
    FROM tickets WHERE id = ?`).bind(HELP_TICKET).first();
  const stale = await app.call('tickets/' + HELP_TICKET, agent, {
    version: current.version + 1, status: current.status, category: current.category,
    impact: current.impact, urgency: current.urgency, groupId: current.group_id,
    assigneeId: current.assignee_id, tags: current.tags,
  }, 'PATCH');
  const staleBody = await stale.json();
  assert.equal(stale.status, 409);
  assert.equal(staleBody.code, 'CONFLICT');
  expectAudit(await app.event(staleBody.correlationId), {
    actor_id: 'agent', action: 'tickets', operation: 'update',
    target_id: HELP_TICKET, reason_code: 'CONFLICT',
  });
  assert.equal((await app.db.prepare('SELECT version FROM tickets WHERE id = ?')
    .bind(HELP_TICKET).first('version')), current.version);
});

test('company approver-only, external cases, SCIM failures and channel replies record the expected fields', async t => {
  const approverSite = await launch(t, {
    company: { id: 'alpha', mode: 'demo', approvers: ['agent'] },
  });
  const approver = await approverSite.login('agent');
  const denied = await approverSite.call('tickets', approver);
  const deniedBody = await denied.json();
  assert.equal(denied.status, 403);
  expectAudit(await approverSite.event(deniedBody.correlationId), {
    actor_id: 'agent', action: 'tickets', operation: 'read',
    target_id: null, reason_code: 'FORBIDDEN',
  });

  const caseKey = 'surf_ext_v1_' + randomBytes(32).toString('hex');
  const caseGrant = {
    company: 'alpha', client: 'desk', source: 'monitor', purpose: 'monitoring',
    mode: 'machine', coverage: 'group',
    groups: ['helpdesk'], scopes: ['incident.read'], enabled: true, expiresAt: Date.now() + 300000,
  };
  const caseSite = await launch(t, {
    company: {
      id: 'alpha', mode: 'demo', intake: true,
      caseClients: [{
        grant: caseGrant, perMinute: 100,
        keys: [{
          digest: createHash('sha256').update('alpha:' + caseKey).digest('hex'),
          expiresAt: caseGrant.expiresAt,
        }],
      }],
    },
  });
  const caseResponse = await fetch(caseSite.origin + '/api/v1/external/incidents/' + MISSING_UUID, {
    headers: { authorization: 'Bearer ' + caseKey },
  });
  const caseBody = await caseResponse.json();
  assert.equal(caseResponse.status, 404);
  assert.equal(caseBody.code, 'NOT_FOUND');
  expectAudit(await caseSite.event(caseBody.correlationId), {
    actor_id: null, action: 'external', operation: 'read.incidents',
    target_id: MISSING_UUID, reason_code: 'NOT_FOUND',
  });

  const scimSite = await launch(t, {
    company: {
      id: 'scimco', mode: 'demo',
      scim: {
        provider: 'okta', perMinute: 120,
        keys: [{
          digest: createHash('sha256').update('scimco:valid-token-value-123456').digest('hex'),
          expiresAt: Date.now() + 300000,
        }],
      },
    },
  });
  const scimResponse = await fetch(scimSite.origin + '/api/v1/scim/v2/Users/' + MISSING_UUID, {
    headers: {
      accept: 'application/scim+json',
      authorization: 'Bearer ' + 'x'.repeat(32),
    },
  });
  assert.equal(scimResponse.status, 401);
  const scimRow = await scimSite.db.prepare(`SELECT * FROM access_events
    WHERE action = 'scim.auth' AND target_id = ? ORDER BY rowid DESC LIMIT 1`).bind(MISSING_UUID).first();
  assert.ok(scimRow);
  expectAudit(scimRow, {
    actor_id: null, action: 'scim.auth', operation: 'read.v2.Users',
    target_id: MISSING_UUID, reason_code: 'SCIM_AUTH_INVALID',
  });

  const channelSite = await launch(t, {
    company: {
      id: 'alpha', mode: 'demo', intake: true, channelDemo: true,
      noticeTemplates: {
        'ticket.created': { subject: '【受付】{number} {title}', body: '受付完了 {link}' },
        'ticket.reply.public': { subject: '【返信】{number}', body: '回答をご確認ください。{link}' },
        'ticket.status.changed': { subject: '【進捗】{number}', body: '進捗のお知らせ {link}' },
      },
    },
  });
  const channelUser = await channelSite.login('requester');
  const created = await channelSite.call('tickets', channelUser, {
    title: '日本語の問い合わせ', description: '非公開テスト詳細', topic: 'network',
    intakeVersion: '1', impact: 2, urgency: 2,
    channel: 'teams', channelCompany: 'alpha', messageId: 'incoming-1',
  });
  const createdBody = await created.json();
  assert.ok(created.ok, JSON.stringify(createdBody));
  const ticketId = createdBody.targetId;
  const replyBody = {
    channel: 'teams', channelCompany: 'alpha', messageId: 'reply-1',
    inReplyTo: 'in:incoming-1', body: '受信しました',
  };
  const firstReply = await channelSite.call('channel-replies', channelUser, replyBody);
  assert.ok(firstReply.ok, await firstReply.text());
  const conflictReply = await channelSite.call('channel-replies', channelUser,
    { ...replyBody, body: '変更した本文' });
  const conflictBody = await conflictReply.json();
  assert.equal(conflictReply.status, 409);
  assert.equal(conflictBody.code, 'CONFLICT');
  expectAudit(await channelSite.event(conflictBody.correlationId), {
    actor_id: 'requester', action: 'channel-replies', operation: 'create',
    target_id: ticketId, reason_code: 'CONFLICT',
  });
});

test('marker values in body, query, unknown path, ids, encoding and long urls never enter access_events', async t => {
  const app = await launch(t);
  const [admin, agent, requester] = await Promise.all([
    app.login('admin'), app.login('agent'), app.login('requester'),
  ]);
  const markers = [];
  const cases = [
    {
      marker: 'BODY_MARKER_7f3a9c',
      run: async marker => {
        const response = await app.call('tickets/' + HELP_TICKET + '/replies', requester,
          { body: marker, visibility: 'private' });
        return response;
      },
    },
    {
      marker: 'QUERY_MARKER_8d2b1e',
      run: async marker => app.call('audit?q=' + encodeURIComponent(marker), requester),
    },
    {
      marker: 'SEGMENT_MARKER_4c6a0f',
      run: async marker => app.call('tickets/' + HELP_TICKET + '/' + marker, agent),
    },
    {
      marker: 'missing-user-marker-5b7d',
      run: async marker => app.call('users/' + marker, admin),
    },
    {
      marker: 'ENCODED_MARKER_91ee',
      encoded: true,
      run: async marker => {
        const encoded = [...marker].map(character =>
          '%' + character.charCodeAt(0).toString(16).padStart(2, '0')).join('');
        return app.call('users/' + encoded, admin);
      },
    },
    {
      marker: HELP_TICKET.toUpperCase(),
      run: async marker => app.call('tickets/' + marker, agent),
    },
    {
      marker: 'LONGMARKER_2f8b',
      long: true,
      run: async marker => app.call('tickets/' + HELP_TICKET + '/' + marker + 'x'.repeat(2400), agent),
    },
    {
      marker: 'PROPFIND',
      method: true,
      run: async marker => app.call('tickets/' + HELP_TICKET, agent, {}, marker),
    },
  ];
  for (const item of cases) {
    markers.push(item.marker);
    if (item.encoded) {
      markers.push([...item.marker].map(character =>
        '%' + character.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
    }
    if (item.long) markers.push(item.marker);
    const before = await app.countEvents();
    const response = await item.run(item.marker);
    const body = await response.json();
    assert.ok([403, 404, 409].includes(response.status), JSON.stringify(body));
    assert.ok(body.correlationId);
    const rows = await app.db.prepare('SELECT count(*) AS n FROM access_events WHERE correlation_id = ?')
      .bind(body.correlationId).first('n');
    assert.equal(rows, 1, item.marker);
    assert.equal(await app.countEvents(), before + 1, item.marker);
  }
  const all = await app.db.prepare('SELECT * FROM access_events').all();
  const serialized = JSON.stringify(all.results);
  for (const marker of markers) assert.equal(serialized.includes(marker), false, marker);
});

test('real directory and catalog identifiers remain and missing identifiers become null', async t => {
  const app = await launch(t);
  const requester = await app.login('requester');
  await app.db.prepare("INSERT INTO support_groups(id,name) VALUES ('network','ネットワーク')").run();
  const cases = [
    ['users/agent', 'agent', 'users'],
    ['users/missing-user-9a1', null, 'users'],
    ['groups/helpdesk', 'helpdesk', 'support_groups'],
    ['groups/missing-group-9a1', null, 'support_groups'],
    ['departments/dept-hq', 'dept-hq', 'departments'],
    ['departments/missing-dept-9a1', null, 'departments'],
    ['catalog-designer/pc-loan', 'pc-loan', 'catalog_items'],
    ['groups/network', 'network', 'support_groups'],
    ['catalog-designer/missing-item-xyz', null, 'catalog_items'],
  ];
  for (const [path, expected] of cases) {
    const response = await app.call(path, requester);
    const body = await response.json();
    assert.equal(response.status, 403, JSON.stringify(body));
    const row = await app.event(body.correlationId);
    assert.ok(row);
    assert.equal(row.target_id, expected, path);
    assert.equal(row.operation, 'read', path);
  }
});

test('audit write failure keeps the rejection response and leaves business data unchanged', async t => {
  const app = await launch(t);
  const [agent, platform, requester] = await Promise.all([
    app.login('agent'), app.login('platform-agent'), app.login('requester'),
  ]);
  const requestId = await createRequest(app, requester);
  const ticketBefore = await app.db.prepare(`SELECT status,category,impact,urgency,group_id,assignee_id,tags,version
    FROM tickets WHERE id = ?`).bind(HELP_TICKET).first();
  const repliesBefore = await app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id = ?')
    .bind(HELP_TICKET).first('n');
  const requestBefore = await app.db.prepare(`SELECT state,version FROM catalog_requests WHERE id = ?`)
    .bind(requestId).first();
  await app.db.prepare(`CREATE TRIGGER test_block_access_audit BEFORE INSERT ON access_events
    BEGIN SELECT RAISE(ABORT, 'AUDIT_WRITE_BLOCKED'); END`).run();
  const eventsBefore = await app.countEvents();

  const view = await app.call('tickets/' + PLATFORM_TICKET, agent);
  assert.equal(view.status, 404);
  assert.equal((await view.json()).code, 'NOT_FOUND');

  const update = await app.call('tickets/' + HELP_TICKET, agent, {
    version: ticketBefore.version + 1, status: ticketBefore.status, category: ticketBefore.category,
    impact: ticketBefore.impact, urgency: ticketBefore.urgency, groupId: ticketBefore.group_id,
    assigneeId: ticketBefore.assignee_id, tags: ticketBefore.tags,
  }, 'PATCH');
  assert.equal(update.status, 409);
  assert.equal((await update.json()).code, 'CONFLICT');

  const reply = await app.call('tickets/' + HELP_TICKET + '/replies', requester,
    { body: '非公開メモ', visibility: 'private' });
  assert.equal(reply.status, 403);
  assert.equal((await reply.json()).code, 'FORBIDDEN');

  const approval = await app.call('requests/' + requestId + '/decision', requester,
    { version: 1, decision: 'approve', reason: '' });
  assert.equal(approval.status, 403);
  assert.equal((await approval.json()).code, 'FORBIDDEN');

  assert.equal(await app.countEvents(), eventsBefore);
  assert.deepEqual(await app.db.prepare(`SELECT status,category,impact,urgency,group_id,assignee_id,tags,version
    FROM tickets WHERE id = ?`).bind(HELP_TICKET).first(), ticketBefore);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id = ?')
    .bind(HELP_TICKET).first('n'), repliesBefore);
  assert.deepEqual(await app.db.prepare(`SELECT state,version FROM catalog_requests WHERE id = ?`)
    .bind(requestId).first(), requestBefore);
});

test('describeAccess maps methods, fixed words, identifiers and safe fallbacks', () => {
  const ticket = HELP_TICKET;
  const other = '11111111-1111-4111-8111-111111111111';
  const rows = [
    ['GET', '/api/v1/tickets/' + ticket,
      { action: 'tickets', operation: 'read', targetId: ticket, targetTable: null }],
    ['HEAD', '/api/v1/tickets/' + ticket,
      { action: 'tickets', operation: 'read', targetId: ticket, targetTable: null }],
    ['PATCH', '/api/v1/tickets/' + ticket,
      { action: 'tickets', operation: 'update', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/tickets',
      { action: 'tickets', operation: 'read', targetId: null, targetTable: null }],
    ['POST', '/api/v1/tickets',
      { action: 'tickets', operation: 'create', targetId: null, targetTable: null }],
    ['POST', '/api/v1/tickets/' + ticket + '/replies',
      { action: 'tickets', operation: 'submit.replies', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/tickets/' + ticket + '/replies',
      { action: 'tickets', operation: 'read.replies', targetId: ticket, targetTable: null }],
    ['POST', '/api/v1/requests/' + ticket + '/decision',
      { action: 'requests', operation: 'submit.decision', targetId: ticket, targetTable: null }],
    ['POST', '/api/v1/requests/' + ticket + '/cancel',
      { action: 'requests', operation: 'submit.cancel', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/tickets/' + ticket + '/attachments',
      { action: 'tickets', operation: 'read.attachments', targetId: ticket, targetTable: null }],
    ['POST', '/api/v1/tickets/' + ticket + '/attachments/' + other + '/download',
      { action: 'tickets', operation: 'read.attachments.download', targetId: ticket, targetTable: null }],
    ['POST', '/api/v1/requests/' + ticket + '/attachments/' + other + '/download',
      { action: 'requests', operation: 'read.attachments.download', targetId: ticket, targetTable: null }],
    ['POST', '/api/v1/tickets/' + ticket + '/attachments/' + other + '/inspect',
      { action: 'tickets', operation: 'submit.attachments.inspect', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/reports/shadow',
      { action: 'reports', operation: 'read.shadow', targetId: null, targetTable: null }],
    ['POST', '/api/v1/assets/import/preview',
      { action: 'assets', operation: 'read.import.preview', targetId: null, targetTable: null }],
    ['POST', '/api/v1/catalog-designer/pc-loan/preview',
      { action: 'catalog-designer', operation: 'read.preview', targetId: 'pc-loan', targetTable: 'catalog_items' }],
    ['POST', '/api/v1/catalog-designer/pc-loan/validate',
      { action: 'catalog-designer', operation: 'read.validate', targetId: 'pc-loan', targetTable: 'catalog_items' }],
    ['POST', '/api/v1/assist/auto-reply-trial',
      { action: 'assist', operation: 'read.auto-reply-trial', targetId: null, targetTable: null }],
    ['POST', '/api/v1/integrations/ai/search',
      { action: 'integrations', operation: 'read.ai.search', targetId: null, targetTable: null }],
    ['PATCH', '/api/v1/assets/' + ticket + '/contracts/' + other,
      { action: 'assets', operation: 'update.contracts', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/governance/auditors/agent/revoke',
      { action: 'governance', operation: 'read.auditors.revoke', targetId: 'agent', targetTable: 'users' }],
    ['GET', '/api/v1/external/catalog-items/pc-loan',
      { action: 'external', operation: 'read.catalog-items', targetId: 'pc-loan', targetTable: 'catalog_items' }],
    ['GET', '/api/v1/external/incidents/' + ticket,
      { action: 'external', operation: 'read.incidents', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/external/requests/' + ticket,
      { action: 'external', operation: 'read.requests', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/external/request-drafts/' + ticket,
      { action: 'external', operation: 'read.request-drafts', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/external/incident-proposals/' + ticket,
      { action: 'external', operation: 'read.incident-proposals', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/scim/v2/Users/' + ticket,
      { action: 'scim', operation: 'read.v2.Users', targetId: ticket, targetTable: null }],
    ['POST', '/api/v1/integrations/deliveries/' + ticket + '/retry',
      { action: 'integrations', operation: 'submit.deliveries.retry', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/users/agent',
      { action: 'users', operation: 'read', targetId: 'agent', targetTable: 'users' }],
    ['GET', '/api/v1/groups/helpdesk',
      { action: 'groups', operation: 'read', targetId: 'helpdesk', targetTable: 'support_groups' }],
    ['GET', '/api/v1/groups/network/impact',
      { action: 'groups', operation: 'read.impact', targetId: 'network', targetTable: 'support_groups' }],
    ['GET', '/api/v1/catalog-designer/options',
      { action: 'catalog-designer', operation: 'read.options', targetId: null, targetTable: null }],
    ['PUT', '/api/v1/oncall/network',
      { action: 'oncall', operation: 'update', targetId: 'network', targetTable: 'support_groups' }],
    ['GET', '/company/alpha/other',
      { action: 'company', operation: 'read.unknown', targetId: null, targetTable: null }],
    ['GET', '/api/v1/departments/dept-hq',
      { action: 'departments', operation: 'read', targetId: 'dept-hq', targetTable: 'departments' }],
    ['GET', '/api/v1/catalog/pc-loan',
      { action: 'catalog', operation: 'read', targetId: 'pc-loan', targetTable: 'catalog_items' }],
    ['POST', '/api/v1/channel-replies',
      { action: 'channel-replies', operation: 'create', targetId: null, targetTable: null }],
    ['GET', '/company/alpha',
      { action: 'company', operation: 'read', targetId: null, targetTable: null }],
    ['GET', '/api/v1/',
      { action: 'unknown', operation: 'read.unknown', targetId: null, targetTable: null }],
    ['GET', '/api/v1/tickets/' + ticket + '/not-a-route',
      { action: 'tickets', operation: 'read.unknown', targetId: ticket, targetTable: null }],
    ['GET', '/api/v1/not-a-route/value',
      { action: 'unknown', operation: 'read.unknown', targetId: null, targetTable: null }],
    ['GET', '/api/v1/tickets/' + ticket.toUpperCase(),
      { action: 'tickets', operation: 'read', targetId: null, targetTable: null }],
    ['GET', '/api/v1/users/%61gent',
      { action: 'users', operation: 'read.unknown', targetId: null, targetTable: null }],
    ['GET', '/api/v1/tickets//replies',
      { action: 'tickets', operation: 'read.replies.unknown', targetId: null, targetTable: null }],
    ['GET', '/api/v1/tickets/' + 'a'.repeat(3000),
      { action: 'unknown', operation: 'read.unknown', targetId: null, targetTable: null }],
    ['PROPFIND', '/api/v1/tickets/' + ticket,
      { action: 'tickets', operation: 'other', targetId: ticket, targetTable: null }],
  ];
  for (const [method, pathname, expected] of rows) {
    assert.deepEqual(describeAccess(method, pathname), expected, `${method} ${pathname}`);
  }
  assert.doesNotThrow(() => describeAccess('GET', null));
  assert.deepEqual(describeAccess('GET', null),
    { action: 'unknown', operation: 'read.unknown', targetId: null, targetTable: null });
});

test('migration 0074 preserves old access events and keeps append-only protection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-access-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const oldMigrations = join(dir, 'old-migrations');
  await mkdir(oldMigrations, { recursive: true });
  for (const file of (await readdir(MIGRATIONS)).sort()) {
    if (/^\d+_.+\.sql$/.test(file) && file <= '0073_operation_notes.sql') {
      await copyFile(new URL(file, MIGRATIONS), join(oldMigrations, file));
    }
  }
  const persist = join(dir, 'db');
  let app = await start({ persist, migrationsDir: oldMigrations });
  try {
    await app.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES ('legacy-row','admin','tickets','FORBIDDEN','2026-12-09T00:00:00.000Z')`).run();
    await app.mf.dispose();
    app = await start({ persist });
    const columns = (await app.db.prepare('PRAGMA table_info(access_events)').all()).results;
    const operationColumn = columns.find(column => column.name === 'operation');
    const targetColumn = columns.find(column => column.name === 'target_id');
    assert.ok(operationColumn && Number(operationColumn.notnull) === 0);
    assert.ok(targetColumn && Number(targetColumn.notnull) === 0);
    const legacy = await app.db.prepare(`SELECT * FROM access_events WHERE correlation_id = 'legacy-row'`).first();
    assert.equal(legacy.action, 'tickets');
    assert.equal(legacy.reason_code, 'FORBIDDEN');
    assert.equal(legacy.operation, null);
    assert.equal(legacy.target_id, null);
    await app.db.prepare(`INSERT INTO access_events
      (correlation_id,actor_id,action,operation,target_id,reason_code,occurred_at)
      VALUES ('new-row','admin','tickets','update',?,'CONFLICT','2026-12-09T00:01:00.000Z')`)
      .bind(MISSING_UUID).run();
    const inserted = await app.db.prepare(`SELECT operation,target_id FROM access_events
      WHERE correlation_id = 'new-row'`).first();
    assert.deepEqual(inserted, { operation: 'update', target_id: MISSING_UUID });
    await assert.rejects(
      app.db.prepare(`INSERT INTO access_events
        (correlation_id,actor_id,action,operation,reason_code,occurred_at)
        VALUES ('too-long',NULL,'tickets',?,'FORBIDDEN','2026-12-09T00:02:00.000Z')`)
        .bind('x'.repeat(81)).run(),
      /CHECK|constraint/i,
    );
    await assert.rejects(
      app.db.prepare(`INSERT INTO access_events
        (correlation_id,actor_id,action,target_id,reason_code,occurred_at)
        VALUES ('too-long-target',NULL,'tickets',?,'FORBIDDEN','2026-12-09T00:02:00.000Z')`)
        .bind('y'.repeat(81)).run(),
      /CHECK|constraint/i,
    );
    await assert.rejects(
      app.db.prepare("UPDATE access_events SET operation = 'read' WHERE correlation_id = 'legacy-row'").run(),
      /Append-only/,
    );
    await assert.rejects(
      app.db.prepare("DELETE FROM access_events WHERE correlation_id = 'new-row'").run(),
      /Append-only/,
    );
  } finally {
    await app?.mf.dispose();
  }
});

test('every fixed route word in the route definitions is in the shared list', async () => {
  const known = new Set([
    ...ACCESS_ROUTE_WORDS.actions,
    ...ACCESS_ROUTE_WORDS.words,
    ...ACCESS_ROUTE_WORDS.categories,
    ...ACCESS_ROUTE_WORDS.sources,
  ]);
  // These literals are compared in non-path code: request-body actions or
  // scopes (dismiss, global, group, personal), query filter values
  // (published), a Draflow editor key (new), and JavaScript type names
  // (string). They are not fixed URL words.
  const nonRouteValues = new Set([
    'dismiss', 'global', 'group', 'new', 'personal', 'published', 'string',
  ]);
  const files = [
    'src/index.ts', 'src/attachments.ts', 'src/policies.ts', 'src/assist.ts',
    'src/module-routes.ts', 'src/changes.ts', 'src/governance.ts', 'src/restore-report.ts',
    'src/integrations/router.ts', 'src/integrations/chat.ts', 'src/oidc.ts', 'src/scim.ts',
    'src/company.ts', 'src/desk.ts', 'src/delivery.ts', 'src/catalog.ts',
    'src/catalog-publication.ts', 'src/personal-drafts.ts', 'src/request-drafts.ts',
    'src/incident-proposals.ts', 'src/external-cases.ts', 'src/asset-review.ts',
    'src/workflow-runtime.ts', 'src/workflow-admin.ts', 'src/automation.ts', 'src/draflow.ts',
    'src/reply-templates.ts', 'src/fulfillment.ts', 'src/licenses.ts', 'src/outages.ts',
    'src/schedules.ts', 'src/absences.ts', 'src/surveys.ts', 'src/inbox.ts',
  ];
  const discovered = new Set();
  const add = value => {
    if (!nonRouteValues.has(value) && /^[A-Za-z][A-Za-z0-9-]*$/.test(value)
      && !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(value)) {
      discovered.add(value);
    }
  };
  const addPath = value => {
    for (const part of value.split('/')) {
      if (!part || part === 'api' || part === 'v1' || part.startsWith(':') || part.includes('(')) continue;
      add(part.replace(/\\/g, ''));
    }
  };
  for (const file of files) {
    const source = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    for (const match of source.matchAll(
      /\b(?:collection|id|part|action|detail|subaction|scope|file|operation|source)\s*(?:===|!==)\s*'([^']+)'/g,
    )) add(match[1]);
    for (const match of source.matchAll(
      /\b(?:rest|parts|path)\[(\d+)\]\s*(?:===|!==)\s*'([^']+)'/g,
    )) add(match[2]);
    for (const match of source.matchAll(
      /\b(?:path|url\.pathname)\s*(?:===|!==|\.startsWith\()\s*'([^']+)'/g,
    )) addPath(match[1]);
    for (const match of source.matchAll(
      /\[((?:'[^']+'\s*,\s*)*'[^']+')\]\s*\.includes\(\s*(?:action|method|part|id|collection)/g,
    )) {
      for (const item of match[1].matchAll(/'([^']+)'/g)) add(item[1]);
    }
  }
  // The asset-review router dispatches its POST actions with a switch.
  const assetReview = await readFile(new URL('../src/asset-review.ts', import.meta.url), 'utf8');
  for (const match of assetReview.matchAll(/case '([^']+)'/g)) add(match[1]);
  // External path regex constants are defined in company.ts.
  const company = await readFile(new URL('../src/company.ts', import.meta.url), 'utf8');
  for (const name of ['draftPath', 'proposalPath', 'externalCasePath', 'scimPath']) {
    const line = company.split('\n').find(row => row.startsWith('export const ' + name + ' ='));
    assert.ok(line, name);
  }
  for (const word of ['catalog-items', 'request-drafts', 'incident-proposals', 'incidents', 'requests',
    'external', 'scim', 'v2']) add(word);
  // Integration source identifiers are constrained parameter values in router.ts.
  const router = await readFile(new URL('../src/integrations/router.ts', import.meta.url), 'utf8');
  const sourcePattern = /const sourcePattern = \/\^\(\?:([^)]+)\)\$\/;/.exec(router);
  assert.ok(sourcePattern);
  for (const word of sourcePattern[1].split('|')) add(word);
  // SLA category routes use the category values defined in domain.ts.
  const domain = await readFile(new URL('../src/domain.ts', import.meta.url), 'utf8');
  const categories = /export const categories = \[([^\]]+)\]/.exec(domain);
  assert.ok(categories);
  for (const item of categories[1].matchAll(/'([^']+)'/g)) add(item[1]);
  // The HTML company entry path is outside /api/v1.
  add('company');
  const missing = [...discovered].filter(word => !known.has(word)).sort();
  assert.deepEqual(missing, []);
});
