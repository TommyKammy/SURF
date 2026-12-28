import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { REQUEST_TARGET_FIELDS } from '../src/access-audit.ts';

const MIGRATIONS = new URL('../migrations/', import.meta.url);
const HELP_TICKET = 'c0000000-0000-4000-8000-000000000001';
const PLATFORM_TICKET = 'c0000000-0000-4000-8000-000000000006';
const MISSING_UUID = '00000000-0000-4000-8000-000000000999';
const CHECK_UUID = '11111111-1111-4111-8111-111111111111';
const GOOD_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEEP_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

const OPERATION_KEYS = [
  ["POST", "/api/v1/requests"],
  ["POST", "/api/v1/requests/:id/route"],
  ["POST", "/api/v1/tickets"],
  ["GET", "/api/v1/automation/draflow"],
  ["POST", "/api/v1/automation/draflow/:action"],
  ["GET", "/api/v1/assets"],
  ["GET", "/api/v1/desk/article-drafts"],
  ["PATCH", "/api/v1/tickets/:id"],
  ["PATCH", "/api/v1/tickets/:id/labels"],
  ["POST", "/api/v1/tickets/:id/replies"],
  ["GET", "/api/v1/tickets"],
  ["GET", "/api/v1/tickets/views"],
  ["GET", "/api/v1/tickets/revision"],
  ["GET", "/api/v1/tickets/:id/merge"],
  ["POST", "/api/v1/tickets/:id/merge"],
  ["POST", "/api/v1/tickets/:id/handover"],
  ["POST", "/api/v1/tickets/:id/related"],
  ["DELETE", "/api/v1/tickets/:id/related"],
  ["POST", "/api/v1/articles"],
  ["PATCH", "/api/v1/articles/:id"],
  ["POST", "/api/v1/users"],
  ["PATCH", "/api/v1/users/:id"],
  ["POST", "/api/v1/groups"],
  ["PATCH", "/api/v1/groups/:id"],
  ["POST", "/api/v1/departments"],
  ["PATCH", "/api/v1/departments/:id"],
  ["POST", "/api/v1/assets"],
  ["PATCH", "/api/v1/assets/:id"],
  ["POST", "/api/v1/assets/:id/assign"],
  ["POST", "/api/v1/assets/:id/assignment"],
  ["POST", "/api/v1/assets/:id/tickets"],
  ["POST", "/api/v1/assets/:id/tickets/unlink"],
  ["POST", "/api/v1/assets/:id/unlink"],
  ["POST", "/api/v1/assets/:id/relations"],
  ["POST", "/api/v1/assets/:id/relations/unlink"],
  ["GET", "/api/v1/assets/renewals"],
  ["GET", "/api/v1/assets/suggest"],
  ["POST", "/api/v1/assets/import"],
  ["POST", "/api/v1/assets/import/preview"],
  ["POST", "/api/v1/asset-review/close"],
  ["POST", "/api/v1/asset-review/check"],
  ["GET", "/api/v1/asset-review/export"],
  ["POST", "/api/v1/asset-review/import"],
  ["POST", "/api/v1/asset-review/propose"],
  ["POST", "/api/v1/catalog-designer"],
  ["PUT", "/api/v1/catalog-designer/:itemId/draft"],
  ["POST", "/api/v1/catalog-designer/:itemId/preview"],
  ["POST", "/api/v1/workflows"],
  ["PUT", "/api/v1/fulfillment-templates/:itemId"],
  ["POST", "/api/v1/external/request-drafts"],
  ["POST", "/api/v1/request-drafts/:id/submit"],
  ["POST", "/api/v1/incident-proposals/:id/review"],
  ["POST", "/api/v1/incident-proposals/:id/accept"],
  ["POST", "/api/v1/incident-proposals/:id/reject"],
  ["POST", "/api/v1/changes"],
  ["PATCH", "/api/v1/changes/:id"],
  ["POST", "/api/v1/changes/:id/decision"],
  ["POST", "/api/v1/changes/:id/schedule"],
  ["POST", "/api/v1/changes/:id/start"],
  ["POST", "/api/v1/changes/:id/result"],
  ["GET", "/api/v1/changes"],
  ["GET", "/api/v1/changes/conflicts"],
  ["GET", "/api/v1/changes/inbox"],
  ["PATCH", "/api/v1/sla/settings"],
  ["PATCH", "/api/v1/sla/routes/:category"],
  ["GET", "/api/v1/sla/alerts"],
  ["POST", "/api/v1/absences"],
  ["PUT", "/api/v1/oncall/:groupId"],
  ["POST", "/api/v1/outages"],
  ["PATCH", "/api/v1/outages/:id"],
  ["POST", "/api/v1/outages/:id/tickets"],
  ["POST", "/api/v1/schedules"],
  ["PATCH", "/api/v1/schedules/:id"],
  ["POST", "/api/v1/licenses"],
  ["PATCH", "/api/v1/licenses/:id"],
  ["POST", "/api/v1/reply-templates"],
  ["PATCH", "/api/v1/reply-templates/:id"],
  ["GET", "/api/v1/reply-templates/:id/insert"],
  ["GET", "/api/v1/deliveries"],
  ["GET", "/api/v1/work-jobs"],
  ["POST", "/api/v1/inbox/read"],
  ["POST", "/api/v1/approval-delegations"],
  ["GET", "/api/v1/approval-delegations"],
  ["PUT", "/api/v1/automation/draft"],
  ["POST", "/api/v1/policies"],
  ["POST", "/api/v1/policies/impact"],
  ["POST", "/api/v1/policies/corrections"],
  ["POST", "/api/v1/policies/reviews"],
  ["GET", "/api/v1/policies/reviews"],
  ["POST", "/api/v1/governance/auditors"],
  ["POST", "/api/v1/governance/reviews"],
  ["POST", "/api/v1/governance/reviews/:id/snapshot"],
  ["POST", "/api/v1/governance/reviews/:id/decisions"],
  ["POST", "/api/v1/governance/restore/verify"],
  ["GET", "/api/v1/governance/external-returns"],
  ["GET", "/api/v1/reports"],
  ["GET", "/api/v1/audit"],
  ["POST", "/api/v1/tickets/:id/assist"],
  ["POST", "/api/v1/tickets/:id/assist/feedback"],
  ["POST", "/api/v1/tickets/:id/assist/outcome"],
  ["POST", "/api/v1/tickets/:id/assist/knowledge"],
  ["PUT", "/api/v1/assist/reply-review"],
  ["PUT", "/api/v1/assist/reply-evaluation"],
  ["GET", "/api/v1/reports/reply-effect"],
  ["GET", "/api/v1/reports/reply-quality"],
  ["PUT", "/api/v1/assist/wrong-route"],
  ["PUT", "/api/v1/assist/scope"],
  ["PUT", "/api/v1/assist/escalation"],
  ["POST", "/api/v1/assist/auto-reply-trial"],
  ["PUT", "/api/v1/assist/auto-reply"],
  ["GET", "/api/v1/assist/auto-reply"],
  ["POST", "/api/v1/desk/article-drafts"],
  ["PATCH", "/api/v1/desk/article-drafts/:id"],
  ["POST", "/api/v1/desk/article-drafts/:id/submit"],
  ["GET", "/api/v1/integrations/chat/threads"],
  ["POST", "/api/v1/scim/v2/Groups"],
  ["PATCH", "/api/v1/scim/v2/Users/:id"],
  ["PATCH", "/api/v1/scim/v2/Groups/:id"],
];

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
    const target = path.startsWith('/') ? origin + path : origin + '/api/v1/' + path;
    const headers = { ...(opts.headers ?? {}) };
    const verb = method ?? (body === undefined ? 'GET' : 'POST');
    if (opts.origin !== false && verb !== 'GET' && verb !== 'HEAD') headers.origin ??= origin;
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body !== undefined) {
      headers['content-type'] ??= 'application/json';
      headers['idempotency-key'] ??= opts.key ?? crypto.randomUUID();
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    if (opts.rawBody !== undefined) {
      payload = opts.rawBody;
      headers['content-type'] ??= 'application/json';
      headers['idempotency-key'] ??= opts.key ?? crypto.randomUUID();
    }
    return fetch(target, { method: verb, headers, body: payload });
  }
  async function login(persona, appOrigin = origin) {
    const response = await fetch(appOrigin + '/api/v1/local/login', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: appOrigin },
      body: JSON.stringify({ persona }),
    });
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
    if (code) assert.equal(body.code, code);
    assert.ok(body.correlationId);
    const row = await event(body.correlationId);
    assert.ok(row, 'a rejected request has an access_events row');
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

function targets(row) {
  if (row.request_targets === null) return [];
  const parsed = JSON.parse(row.request_targets);
  assert.ok(Array.isArray(parsed));
  return parsed;
}

function parseTargetField(token) {
  const match = /^(body|query)\.(.+?)\s*\(([a-z_]+)\)$/.exec(token.trim());
  assert.ok(match, `bad documented field token: ${token}`);
  const [, source, left, kind] = match;
  const [pathPart, alias] = left.split('→').map((part) => part.trim());
  const leaf = pathPart.split('.').pop().split('[')[0];
  return { token: token.trim(), source, path: pathPart, field: alias ?? leaf, kind };
}

function docRows(markdown) {
  const rows = [];
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 3) continue;
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(cells[0]) || !cells[1].startsWith('/api/v1/')) continue;
    rows.push({
      method: cells[0],
      path: cells[1],
      fields: cells[2].split(';').map((entry) => parseTargetField(entry)),
    });
  }
  return rows;
}

function idFor(kind) {
  switch (kind) {
    case 'users': return 'agent';
    case 'support_groups': return 'helpdesk';
    case 'departments': return 'dept-hq';
    case 'catalog_items': return 'pc-loan';
    case 'ticket_labels': return 'network';
    case 'departments_or_support_groups': return 'helpdesk';
    case 'uuid': return CHECK_UUID;
    default: throw new Error(`unknown kind ${kind}`);
  }
}

const PLURAL_IDS = new Set([
  'assetIds', 'conflictIds', 'labelIds', 'addLabelIds', 'memberIds', 'member_ids',
  'groupIds', 'group_ids', 'userIds', 'user_ids', 'add_member_ids', 'remove_member_ids',
]);

function setNested(root, path, value) {
  const parts = path.split('.');
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    let key = parts[index];
    const array = key.endsWith('[]');
    if (array) key = key.slice(0, -2);
    const last = index === parts.length - 1;
    if (last) {
      assert.ok(!array, `array leaf not expected: ${path}`);
      current[key] = PLURAL_IDS.has(key) && !Array.isArray(value) ? [value] : value;
    } else if (array) {
      if (!Array.isArray(current[key])) current[key] = [{}];
      current = current[key][0];
    } else {
      if (!current[key] || typeof current[key] !== 'object') current[key] = {};
      current = current[key];
    }
  }
}

function buildDocRequest(row) {
  const body = {};
  const query = new URLSearchParams();
  const expected = [];
  for (const entry of row.fields) {
    const id = idFor(entry.kind);
    if (entry.source === 'body') {
      const value = entry.path === 'Operations[].path'
        ? `members[value eq "${id}"]`
        : id;
      setNested(body, entry.path, value);
    } else {
      if (entry.path === 'assetIds' || entry.path === 'label') query.append(entry.path, id);
      else query.append(entry.path, id);
    }
    expected.push({ field: entry.field, id });
  }
  return { body, query, expected };
}

function concretePath(path) {
  return path
    .replaceAll(':itemId', 'pc-loan')
    .replaceAll(':groupId', 'helpdesk')
    .replaceAll(':category', 'network')
    .replaceAll(':action', 'save')
    .replace(/:[A-Za-z]+/g, MISSING_UUID);
}

test('tickets merge rejection records both source and target IDs when either side is unauthorized', async (t) => {
  const app = await launch(t);
  const agent = await app.login('agent');

  const sourceDenied = await app.call(`tickets/${PLATFORM_TICKET}/merge`, agent, {
    targetId: HELP_TICKET, sourceVersion: 1, targetVersion: 1, reason: '',
  });
  const sourceBody = await sourceDenied.json();
  assert.equal(sourceBody.code, 'NOT_FOUND');
  assert.ok([403, 404].includes(sourceDenied.status));
  const sourceRow = await app.event(sourceBody.correlationId);
  assert.ok(sourceRow);
  assert.equal(sourceRow.target_id, PLATFORM_TICKET);
  assert.ok(targets(sourceRow).some((entry) => entry.field === 'targetId' && entry.id === HELP_TICKET));

  const targetDenied = await app.call(`tickets/${HELP_TICKET}/merge`, agent, {
    targetId: PLATFORM_TICKET, sourceVersion: 1, targetVersion: 1, reason: '',
  });
  const targetBody = await targetDenied.json();
  assert.ok([403, 404].includes(targetDenied.status));
  assert.ok(['FORBIDDEN', 'NOT_FOUND'].includes(targetBody.code));
  const targetRow = await app.event(targetBody.correlationId);
  assert.ok(targetRow);
  assert.equal(targetRow.target_id, HELP_TICKET);
  assert.ok(targets(targetRow).some((entry) => entry.field === 'targetId' && entry.id === PLATFORM_TICKET));

  const beforeTarget = await app.db.prepare('SELECT merged_into_id FROM tickets WHERE id = ?').bind(PLATFORM_TICKET).first();
  const beforeSource = await app.db.prepare('SELECT merged_into_id FROM tickets WHERE id = ?').bind(HELP_TICKET).first();
  assert.equal(beforeTarget.merged_into_id, null);
  assert.equal(beforeSource.merged_into_id, null);
});

test('URL UUIDs after the primary target are recorded as path targets in order', async (t) => {
  const app = await launch(t);
  const response = await app.call(
    `/api/v1/tickets/${HELP_TICKET}/attachments/${CHECK_UUID}/download/${GOOD_UUID}`,
    null, undefined, 'POST');
  const body = await response.json();
  assert.equal(response.status, 401);
  const row = await app.event(body.correlationId);
  assert.ok(row);
  assert.equal(row.target_id, HELP_TICKET);
  const entries = targets(row);
  assert.deepEqual(entries, [
    { field: 'path', id: CHECK_UUID },
    { field: 'path', id: GOOD_UUID },
  ]);
});

test('every documented body/query target operation is rejected and records its expected targets', { timeout: 120_000 }, async (t) => {
  const app = await launch(t);
  const requester = await app.login('requester');
  const agent = await app.login('agent');
  const markdown = await readFile(new URL('../docs/denied-request-targets.md', import.meta.url), 'utf8');
  const rows = docRows(markdown);
  assert.equal(rows.length, OPERATION_KEYS.length);
  const byKey = new Map(rows.map((row) => [`${row.method} ${row.path}`, row]));
  assert.deepEqual([...byKey.keys()].sort(), OPERATION_KEYS.map(([method, path]) => `${method} ${path}`).sort());

  const observedStatuses = new Set();
  const observedCodes = new Set();
  for (const [method, path] of OPERATION_KEYS) {
    const row = byKey.get(`${method} ${path}`);
    assert.ok(row, `${method} ${path}`);
    const built = buildDocRequest(row);
    const { body, query } = built;
    let expected = built.expected;
    let target = concretePath(path);
    if (query.size) target += '?' + query.toString();
    let cookie = null;
    let origin = true;
    let response;
    let customBody;

    if (method === 'POST' && path === '/api/v1/users') {
      cookie = requester;
      response = await app.call(target, cookie, body, method);
    } else if (method === 'POST' && path === '/api/v1/tickets') {
      origin = false;
      response = await app.call(target, null, body, method, { origin });
    } else if (method === 'PATCH' && path === '/api/v1/tickets/:id') {
      const current = await app.db.prepare(`SELECT version,status,category,impact,urgency,group_id,assignee_id,tags
        FROM tickets WHERE id = ?`).bind(HELP_TICKET).first();
      response = await app.call(`tickets/${HELP_TICKET}`, agent, {
        ...body, version: current.version + 1, status: current.status, category: current.category,
        impact: current.impact, urgency: current.urgency, tags: current.tags,
      }, method);
    } else if (method === 'GET' && path === '/api/v1/tickets/:id/merge') {
      cookie = agent;
      query.set('targetId', PLATFORM_TICKET);
      expected = [{ field: 'targetId', id: PLATFORM_TICKET }];
      target = `/api/v1/tickets/${HELP_TICKET}/merge?${query.toString()}`;
      response = await app.call(target, cookie, undefined, method);
    } else if (method === 'POST' && path === '/api/v1/tickets/:id/merge') {
      cookie = agent;
      target = target.replace(MISSING_UUID, HELP_TICKET);
      customBody = { ...body, sourceVersion: 1, targetVersion: 1, reason: '' };
      response = await app.call(target, cookie, customBody, method);
    } else {
      response = await app.call(target, cookie, (method === 'GET' ? undefined : body), method, { origin });
    }

    const text = await response.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = {}; }
    assert.ok([401, 403, 404, 409, 429, 500].includes(response.status),
      `${method} ${path}: ${response.status} ${text}`);
    assert.ok(parsed.correlationId, `${method} ${path}: missing correlationId in ${text}`);
    const audit = await app.event(parsed.correlationId);
    assert.ok(audit, `${method} ${path}: missing access_events row for ${response.status} ${text}`);
    observedStatuses.add(response.status);
    observedCodes.add(parsed.code);
    const actual = targets(audit);
    for (const wanted of expected) {
      assert.ok(actual.some((entry) => entry.field === wanted.field && entry.id === wanted.id),
        `${method} ${path}: expected ${JSON.stringify(wanted)} in ${JSON.stringify(actual)}`);
    }
    for (const entry of actual) {
      assert.ok(Object.hasOwn(REQUEST_TARGET_FIELDS, entry.field) || entry.field === 'path',
        `${method} ${path}: unknown field ${entry.field}`);
    }
  }

  assert.ok(observedStatuses.has(401), 'documented operations include unauthenticated 401');
  assert.ok(observedStatuses.has(403), 'documented operations include 403');
  assert.ok(observedStatuses.has(404), 'documented operations include post-check 404');
  assert.ok(observedStatuses.has(409), 'documented operations include post-check 409');
  assert.ok(observedCodes.has('ORIGIN_DENIED'));
  assert.ok(observedCodes.has('FORBIDDEN'));
  assert.ok(observedCodes.has('NOT_FOUND'));
  assert.ok(observedCodes.has('CONFLICT'));
});

test('malformed values, free-text, containers and deep nesting never enter access_events while valid IDs remain', { timeout: 120_000 }, async (t) => {
  const app = await launch(t);
  const requester = await app.login('requester');
  const fields = Object.keys(REQUEST_TARGET_FIELDS);
  assert.ok(fields.length > 50);
  const markers = [
    'MARKER_500_' + 'x'.repeat(500),
    'MARKER_NAME_山田 太郎',
    'taro.yamada+67@example.test',
    '03-1234-5678',
    'taro.yamada',
    'MARKER_OBJECT_VALUE',
    '424242',
    '__proto__',
    'constructor',
    DEEP_UUID,
  ];

  function badBody(makeValue, extra = {}) {
    const body = {};
    for (const field of fields) body[field] = makeValue(field);
    body.policyLinks = [{ id: GOOD_UUID }];
    return { ...body, ...extra };
  }

  const variants = [
    badBody(() => 'MARKER_NAME_山田 太郎'),
    badBody(() => 'MARKER_500_' + 'x'.repeat(500)),
    badBody(() => 'taro.yamada+67@example.test'),
    badBody(() => '03-1234-5678'),
    badBody(() => 'taro.yamada'),
    badBody(() => ({ nested: 'MARKER_OBJECT_VALUE' })),
    badBody(() => 424242),
    badBody((field) => field.length % 2 ? '__proto__' : 'constructor'),
  ];

  for (const body of variants) {
    const response = await app.call('users', requester, body, 'POST');
    const data = await response.json();
    assert.equal(response.status, 400, JSON.stringify(data));
    assert.equal(data.code, 'INVALID_INPUT');
    assert.equal(data.message, '入力項目を確認してください。');
    const row = await app.event(data.correlationId);
    assert.ok(row);
    assert.equal(row.reason_code, 'UNDEFINED_INPUT');
    const serialized = JSON.stringify(row);
    for (const marker of markers.slice(0, 9)) assert.equal(serialized.includes(marker), false, marker);
    const actual = targets(row);
    assert.ok(actual.some((entry) => entry.field === 'id' && entry.id === GOOD_UUID),
      `valid nested id missing: ${JSON.stringify(actual)}`);
    for (const entry of actual) {
      assert.ok(UUID_RE.test(entry.id) || entry.id === 'agent' || entry.id === 'helpdesk' ||
        entry.id === 'dept-hq' || entry.id === 'pc-loan' || entry.id === 'network', JSON.stringify(entry));
    }
  }

  // Arguments with "__proto__" and "constructor" keys must not be traversed as containers.
  const prototypeMarker = 'MARKER_PROTOTYPE_9f8e';
  const literalRaw = `{"__proto__":{"targetId":"${prototypeMarker}"},"constructor":{"targetId":"${prototypeMarker}"},"nested":{"targetId":"${prototypeMarker}"},"policyLinks":[{"id":"${GOOD_UUID}"}]}`;
  const valuesRaw = `{"__proto__":{"targetId":"${prototypeMarker}"},"constructor":{"targetId":"${prototypeMarker}"},` +
    JSON.stringify(badBody((field) => field.length % 2 ? '__proto__' : 'constructor')).slice(1);
  for (const raw of [literalRaw, valuesRaw]) {
    const response = await app.call('users', requester, undefined, 'POST', { rawBody: raw });
    const data = await response.json();
    assert.equal(response.status, 400, JSON.stringify(data));
    assert.equal(data.code, 'INVALID_INPUT');
    const row = await app.event(data.correlationId);
    assert.ok(row);
    assert.equal(row.reason_code, 'UNDEFINED_INPUT');
    const rowJson = JSON.stringify(row);
    assert.equal(rowJson.includes(prototypeMarker), false);
    assert.equal(rowJson.includes('__proto__'), false);
    assert.equal(rowJson.includes('constructor'), false);
    assert.ok(targets(row).some((entry) => entry.field === 'id' && entry.id === GOOD_UUID));
  }

  // Deep nesting beyond the limit is not traversed; valid shallow IDs still work.
  const deepBody = {};
  for (const field of fields) {
    let nested = { targetId: DEEP_UUID };
    for (let depth = 0; depth < 30; depth += 1) nested = { a: nested };
    deepBody[field] = nested;
  }
  deepBody.policyLinks = [{ id: GOOD_UUID }];
  const deepResponse = await app.call('users', requester, deepBody, 'POST');
  const deepData = await deepResponse.json();
  assert.equal(deepResponse.status, 400);
  assert.equal(deepData.code, 'INVALID_INPUT');
  const deepRow = await app.event(deepData.correlationId);
  assert.ok(deepRow);
  assert.equal(deepRow.reason_code, 'UNDEFINED_INPUT');
  assert.equal(JSON.stringify(deepRow).includes(DEEP_UUID), false);
  assert.ok(targets(deepRow).some((entry) => entry.field === 'id' && entry.id === GOOD_UUID));

  // Free-form containers are skipped even when they contain known key names.
  const skippedUUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const containerBody = {
    answers: { targetId: skippedUUID },
    payload: { targetId: skippedUUID },
    definition: { targetId: skippedUUID },
    mapping: { targetId: skippedUUID },
    fields: [{ targetId: skippedUUID }],
    workflow: { steps: [{ group_id: 'helpdesk', approver_id: 'agent' }] },
    policyLinks: [{ id: GOOD_UUID }],
  };
  const containerResponse = await app.call('users', requester, containerBody, 'POST');
  const containerData = await containerResponse.json();
  assert.equal(containerResponse.status, 400);
  assert.equal(containerData.code, 'INVALID_INPUT');
  const containerRow = await app.event(containerData.correlationId);
  assert.ok(containerRow);
  assert.equal(containerRow.reason_code, 'UNDEFINED_INPUT');
  const containerTargets = targets(containerRow);
  assert.equal(containerTargets.some((entry) => entry.id === skippedUUID), false);
  assert.ok(containerTargets.some((entry) => entry.field === 'group_id' && entry.id === 'helpdesk'));
  assert.ok(containerTargets.some((entry) => entry.field === 'approver_id' && entry.id === 'agent'));
  assert.ok(containerTargets.some((entry) => entry.field === 'id' && entry.id === GOOD_UUID));

  // The same bad values supplied in the query string are rejected too.
  const query = new URLSearchParams();
  for (const field of fields) query.append(field, 'MARKER_NAME_山田 太郎');
  query.append('targetId', GOOD_UUID);
  const queryResponse = await app.call('audit?' + query.toString(), requester);
  const queryData = await queryResponse.json();
  assert.equal(queryResponse.status, 400, JSON.stringify(queryData));
  assert.equal(queryData.code, 'INVALID_INPUT');
  assert.equal(queryData.message, '入力項目を確認してください。');
  const queryRow = await app.event(queryData.correlationId);
  assert.ok(queryRow);
  assert.equal(queryRow.reason_code, 'UNDEFINED_INPUT');
  assert.equal(JSON.stringify(queryRow).includes('MARKER_NAME_山田 太郎'), false);
  assert.ok(targets(queryRow).some((entry) => entry.field === 'targetId' && entry.id === GOOD_UUID));

  // Query list values are split where the reader splits them.
  const splitResponse = await app.call(
    `changes/conflicts?assetIds=${CHECK_UUID},${GOOD_UUID}&label=network,access`, requester);
  const splitData = await splitResponse.json();
  assert.equal(splitResponse.status, 400, JSON.stringify(splitData));
  assert.equal(splitData.code, 'INVALID_INPUT');
  const splitRow = await app.event(splitData.correlationId);
  assert.ok(splitRow);
  assert.equal(splitRow.reason_code, 'UNDEFINED_INPUT');
  const splitTargets = targets(splitRow);
  assert.ok(splitTargets.filter((entry) => entry.field === 'assetIds').length === 2);
  assert.ok(splitTargets.filter((entry) => entry.field === 'label').length === 2);
});

test('unread body limits, content types, malformed JSON, already-read bodies and key rejection follow the rejection path', { timeout: 120_000 }, async (t) => {
  const app = await launch(t);
  const requester = await app.login('requester');
  const agent = await app.login('agent');

  const smallBody = await app.call('tickets', null, { groupId: 'helpdesk' }, 'POST');
  const smallData = await smallBody.json();
  assert.equal(smallBody.status, 401);
  const smallRow = await app.event(smallData.correlationId);
  assert.ok(smallRow);
  assert.ok(targets(smallRow).some((entry) => entry.field === 'groupId' && entry.id === 'helpdesk'));

  const tooLarge = await app.call('tickets', null, {
    groupId: 'helpdesk', pad: 'x'.repeat(49 * 1024),
  }, 'POST');
  const tooLargeData = await tooLarge.json();
  assert.equal(tooLarge.status, 401);
  const tooLargeRow = await app.event(tooLargeData.correlationId);
  assert.ok(tooLargeRow);
  assert.equal(tooLargeRow.request_targets, null);

  const loggedInLarge = await app.call('users', requester, {
    groupId: 'helpdesk', pad: 'x'.repeat(60 * 1024),
  }, 'POST');
  const loggedInLargeData = await loggedInLarge.json();
  assert.equal(loggedInLarge.status, 413);
  assert.equal(loggedInLargeData.code, 'BODY_TOO_LARGE');
  assert.equal(await app.event(loggedInLargeData.correlationId), null);

  const badJson = await app.call('tickets', null, undefined, 'POST', { rawBody: '{not-json' });
  const badJsonData = await badJson.json();
  assert.equal(badJson.status, 401);
  assert.equal((await app.event(badJsonData.correlationId)).request_targets, null);

  const nonObject = await app.call('tickets', null, undefined, 'POST', { rawBody: '["group"]' });
  const nonObjectData = await nonObject.json();
  assert.equal(nonObject.status, 401);
  assert.equal((await app.event(nonObjectData.correlationId)).request_targets, null);

  const wrongType = await fetch(app.origin + '/api/v1/tickets', {
    method: 'POST', headers: { origin: app.origin, 'content-type': 'text/plain' },
    body: JSON.stringify({ groupId: 'helpdesk' }),
  });
  const wrongTypeData = await wrongType.json();
  assert.equal(wrongType.status, 401);
  assert.equal((await app.event(wrongTypeData.correlationId)).request_targets, null);

  // Slow incomplete body: the rejection must not wait beyond two seconds.
  let controller;
  const stream = new ReadableStream({
    start(streamController) {
      controller = streamController;
      streamController.enqueue(new TextEncoder().encode('{"groupId":"helpdesk"'));
    },
  });
  const started = performance.now();
  const slow = await fetch(app.origin + '/api/v1/tickets', {
    method: 'POST', headers: { origin: app.origin, 'content-type': 'application/json' },
    body: stream, duplex: 'half',
  });
  const slowData = await slow.json();
  const elapsed = performance.now() - started;
  try { controller.close(); } catch { /* already cancelled */ }
  assert.equal(slow.status, 401, JSON.stringify(slowData));
  // The limit is 1.8 s; the margin only absorbs a busy test host.
  assert.ok(elapsed < 4000, `slow body rejection took ${elapsed}ms`);
  const slowRow = await app.event(slowData.correlationId);
  assert.ok(slowRow);
  assert.equal(slowRow.request_targets, null);

  // jsonInput parsed the body before a later conflict; the WeakMap supplies it.
  const current = await app.db.prepare(`SELECT version,status,category,impact,urgency,tags
    FROM tickets WHERE id = ?`).bind(HELP_TICKET).first();
  const stale = await app.call(`tickets/${HELP_TICKET}`, agent, {
    version: current.version + 1, status: current.status, category: current.category,
    impact: current.impact, urgency: current.urgency, groupId: 'helpdesk',
    assigneeId: 'agent', tags: current.tags,
  }, 'PATCH');
  const staleData = await stale.json();
  assert.equal(stale.status, 409);
  const staleRow = await app.event(staleData.correlationId);
  assert.ok(staleRow);
  assert.ok(targets(staleRow).some((entry) => entry.field === 'groupId' && entry.id === 'helpdesk'));
  assert.ok(targets(staleRow).some((entry) => entry.field === 'assigneeId' && entry.id === 'agent'));

  // Key validation returns 400 and records the undefined input with its target.
  const before = await app.countEvents();
  const badKey = await app.call('requests', requester, {
    itemId: 'pc-loan', revision: 1, answers: {}, onBehalfOf: 'requester', extraKey: 'x',
  }, 'POST');
  const badKeyData = await badKey.json();
  assert.equal(badKey.status, 400);
  assert.equal(badKeyData.code, 'INVALID_INPUT');
  assert.equal(badKeyData.message, '入力項目を確認してください。');
  assert.equal(await app.countEvents(), before + 1);
  const badKeyRow = await app.event(badKeyData.correlationId);
  assert.ok(badKeyRow);
  assert.equal(badKeyRow.reason_code, 'UNDEFINED_INPUT');
  assert.ok(targets(badKeyRow).some((entry) => entry.field === 'itemId' && entry.id === 'pc-loan'));
});

test('audit write failure keeps the rejection response and leaves business data unchanged', async (t) => {
  const app = await launch(t);
  const agent = await app.login('agent');
  const requester = await app.login('requester');
  const requestId = await createRequest(app, requester);
  const ticketBefore = await app.db.prepare(`SELECT status,category,impact,urgency,group_id,assignee_id,tags,version
    FROM tickets WHERE id = ?`).bind(HELP_TICKET).first();
  const repliesBefore = await app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id = ?')
    .bind(HELP_TICKET).first('n');
  const requestBefore = await app.db.prepare('SELECT state,version FROM catalog_requests WHERE id = ?')
    .bind(requestId).first();
  await app.db.prepare(`CREATE TRIGGER test_block_access_audit BEFORE INSERT ON access_events
    BEGIN SELECT RAISE(ABORT, 'AUDIT_WRITE_BLOCKED'); END`).run();
  const eventsBefore = await app.countEvents();

  const missing = await app.call(`tickets/${PLATFORM_TICKET}`, agent);
  const missingData = await missing.json();
  assert.equal(missing.status, 404);
  assert.equal(missingData.code, 'NOT_FOUND');

  const stale = await app.call(`tickets/${HELP_TICKET}`, agent, {
    version: ticketBefore.version + 1, status: ticketBefore.status, category: ticketBefore.category,
    impact: ticketBefore.impact, urgency: ticketBefore.urgency, groupId: 'helpdesk',
    assigneeId: 'agent', tags: ticketBefore.tags,
  }, 'PATCH');
  const staleData = await stale.json();
  assert.equal(stale.status, 409);
  assert.equal(staleData.code, 'CONFLICT');

  const forbidden = await app.call(`requests/${requestId}/decision`, requester, {
    version: 1, decision: 'approve', reason: '',
  }, 'POST');
  const forbiddenData = await forbidden.json();
  assert.equal(forbidden.status, 403);
  assert.equal(forbiddenData.code, 'FORBIDDEN');

  assert.equal(await app.countEvents(), eventsBefore);
  assert.deepEqual(await app.db.prepare(`SELECT status,category,impact,urgency,group_id,assignee_id,tags,version
    FROM tickets WHERE id = ?`).bind(HELP_TICKET).first(), ticketBefore);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id = ?')
    .bind(HELP_TICKET).first('n'), repliesBefore);
  assert.deepEqual(await app.db.prepare('SELECT state,version FROM catalog_requests WHERE id = ?')
    .bind(requestId).first(), requestBefore);
});

test('a rejection is still recorded without targets when the targets cannot be stored', async (t) => {
  const app = await launch(t);
  await app.db.prepare(`CREATE TRIGGER test_block_targets BEFORE INSERT ON access_events
    WHEN NEW.request_targets IS NOT NULL BEGIN SELECT RAISE(ABORT, 'BLOCKED'); END`).run();
  const { row } = await app.rejection(
    await app.call(`tickets/${HELP_TICKET}/merge`, null, { targetId: PLATFORM_TICKET }), 401, 'AUTH_REQUIRED');
  assert.equal(row.target_id, HELP_TICKET);
  assert.equal(row.operation, 'submit.merge');
  assert.equal(row.request_targets, null);
});

test('one audit row is bounded even when a large accepted-limit body names many IDs', async (t) => {
  const app = await launch(t);
  const admin = await app.login('admin');
  const memberIds = Array.from({ length: 30_000 }, (_, index) =>
    `${index.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`);
  const response = await app.call('policies', admin, { conflictIds: memberIds }, 'POST');
  const data = await response.json();
  assert.equal(response.status, 400);
  assert.equal(data.code, 'INVALID_INPUT');
  const row = await app.event(data.correlationId);
  assert.ok(row);
  assert.equal(row.reason_code, 'UNDEFINED_INPUT');
  assert.equal(targets(row).length, 2000);
  assert.deepEqual(targets(row)[0], { field: 'conflictIds', id: memberIds[0] });
});

test('rejection status, body and headers stay unchanged when targets are present', async (t) => {
  const app = await launch(t);
  const agent = await app.login('agent');
  const without = await app.call('tickets?queue=group&groupId=platform', agent);
  const withTargets = await app.call(
    'tickets?queue=group&groupId=platform&label=network', agent);
  const withoutBody = await without.clone().json();
  const withBody = await withTargets.clone().json();
  const strip = ({ correlationId, ...rest }) => rest;
  assert.equal(without.status, withTargets.status);
  assert.deepEqual(strip(withoutBody), strip(withBody));
  assert.deepEqual(
    [...without.headers].sort(([a], [b]) => a.localeCompare(b)),
    [...withTargets.headers].sort(([a], [b]) => a.localeCompare(b)),
  );
  assert.ok(targets(await app.event(withBody.correlationId)).some((entry) => entry.field === 'label' && entry.id === 'network'));

  const anonymousWithout = await app.call('tickets?groupId=helpdesk', null);
  const anonymousWith = await app.call('tickets?groupId=helpdesk&label=network', null);
  const anonymousWithoutBody = await anonymousWithout.clone().json();
  const anonymousWithBody = await anonymousWith.clone().json();
  assert.equal(anonymousWithout.status, anonymousWith.status);
  assert.deepEqual(strip(anonymousWithoutBody), strip(anonymousWithBody));
  assert.deepEqual(
    [...anonymousWithout.headers].sort(([a], [b]) => a.localeCompare(b)),
    [...anonymousWith.headers].sort(([a], [b]) => a.localeCompare(b)),
  );
});

test('SCIM and external client authentication failures keep limits and UUID-only targets', { timeout: 120_000 }, async (t) => {
  const scimToken = 'valid-scim-token-123456';
  const scimSite = await launch(t, {
    company: {
      id: 'scimco', mode: 'demo',
      scim: {
        provider: 'okta', perMinute: 120,
        keys: [{
          digest: createHash('sha256').update('scimco:' + scimToken).digest('hex'),
          expiresAt: Date.now() + 600000,
        }],
      },
    },
  });
  const bodyUuid = '20000000-0000-4000-8000-000000000001';
  const managerUuid = '20000000-0000-4000-8000-000000000002';
  const extUuid = '20000000-0000-4000-8000-000000000003';
  const filterUuid = '20000000-0000-4000-8000-000000000004';
  const patchUuid = '20000000-0000-4000-8000-000000000005';
  const opManagerUuid = '20000000-0000-4000-8000-000000000006';
  const scimBody = JSON.stringify({
    members: [{ value: bodyUuid }, { value: 'agent' }],
    manager: { value: managerUuid },
    'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User': { manager: { value: extUuid } },
    Operations: [
      { op: 'add', path: `members[value eq "${filterUuid}"]`, value: [{ value: patchUuid }] },
      { op: 'replace', value: { manager: { value: opManagerUuid } } },
    ],
    externalId: 'not-a-uuid',
    userName: 'agent',
  });
  const scimResponses = [];
  for (let index = 0; index < 14; index += 1) {
    const response = await fetch(scimSite.origin + `/api/v1/scim/v2/Groups/${MISSING_UUID}`, {
      method: 'PATCH',
      headers: {
        authorization: 'Bearer ' + 'x'.repeat(32),
        'content-type': 'application/scim+json',
      },
      body: scimBody,
    });
    scimResponses.push({ status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json() });
  }
  assert.equal(scimResponses.filter((entry) => entry.status === 401).length, 10);
  assert.equal(scimResponses.filter((entry) => entry.status === 429).length, 4);
  for (const entry of scimResponses) {
    assert.equal(entry.body.status, String(entry.status));
    if (entry.status === 429) assert.equal(entry.retryAfter, '60');
  }
  const scimRows = (await scimSite.db.prepare(`SELECT * FROM access_events
    WHERE action = 'scim.auth' ORDER BY occurred_at,rowid`).all()).results;
  assert.equal(scimRows.length, 11);
  assert.equal(scimRows.filter((row) => row.reason_code === 'SCIM_AUTH_INVALID').length, 10);
  assert.equal(scimRows.filter((row) => row.reason_code === 'SCIM_AUTH_LIMIT').length, 1);
  for (const row of scimRows) {
    assert.equal(row.target_id, MISSING_UUID);
    const entries = targets(row);
    assert.ok(entries.length > 0);
    for (const entry of entries) assert.ok(UUID_RE.test(entry.id), JSON.stringify(entry));
    assert.ok(entries.some((entry) => entry.field === 'members' && entry.id === bodyUuid));
    assert.ok(entries.some((entry) => entry.field === 'manager' && entry.id === managerUuid));
    assert.ok(entries.some((entry) => entry.field === 'manager' && entry.id === extUuid));
    assert.ok(entries.some((entry) => entry.field === 'members' && entry.id === filterUuid));
    assert.ok(entries.some((entry) => entry.field === 'members' && entry.id === patchUuid));
    assert.ok(entries.some((entry) => entry.field === 'manager' && entry.id === opManagerUuid));
    const serialized = JSON.stringify(row);
    assert.equal(serialized.includes('agent'), false);
    assert.equal(serialized.includes('not-a-uuid'), false);
  }

  const reportKey = randomBytes(32).toString('hex');
  const externalSite = await launch(t, {
    company: {
      id: 'alpha', mode: 'demo',
      reportClients: [{
        id: 'metrics', company: 'alpha', perMinute: 60,
        digest: createHash('sha256').update('alpha:' + reportKey).digest('hex'),
        expiresAt: Date.now() + 600000,
      }],
    },
  });
  const queryTarget = '30000000-0000-4000-8000-000000000001';
  const bodyTarget = '30000000-0000-4000-8000-000000000002';
  const externalResponses = [];
  for (let index = 0; index < 14; index += 1) {
    const response = await fetch(
      externalSite.origin + `/api/v1/external/summary?targetId=${queryTarget}&groupId=helpdesk`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + 'a'.repeat(64),
          'content-type': 'application/json',
          origin: externalSite.origin,
        },
        body: JSON.stringify({ targetId: bodyTarget, groupId: 'helpdesk', email: 'taro.yamada@example.test' }),
      });
    externalResponses.push({
      status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json(),
    });
  }
  assert.equal(externalResponses.filter((entry) => entry.status === 401).length, 10);
  assert.equal(externalResponses.filter((entry) => entry.status === 429).length, 4);
  assert.ok(externalResponses.filter((entry) => entry.status === 401).every((entry) => entry.body.code === 'CLIENT_INVALID'));
  assert.ok(externalResponses.filter((entry) => entry.status === 429).every((entry) => entry.body.code === 'CLIENT_LIMIT' && entry.retryAfter === '60'));
  const externalRows = (await externalSite.db.prepare(`SELECT * FROM access_events
    WHERE action = 'external' ORDER BY occurred_at,rowid`).all()).results;
  assert.equal(externalRows.length, 11);
  assert.equal(externalRows.filter((row) => row.reason_code === 'CLIENT_INVALID').length, 10);
  assert.equal(externalRows.filter((row) => row.reason_code === 'CLIENT_LIMIT').length, 1);
  for (const row of externalRows) {
    assert.equal(row.target_id, null);
    const entries = targets(row);
    assert.deepEqual(entries.map((entry) => entry.id).sort(), [queryTarget, bodyTarget].sort());
    assert.ok(entries.every((entry) => entry.field === 'targetId' && UUID_RE.test(entry.id)));
    const serialized = JSON.stringify(row);
    assert.equal(serialized.includes('helpdesk'), false);
    assert.equal(serialized.includes('example.test'), false);
  }
});

test('migration 0076 keeps previous rows and append-only protection, and validates request_targets', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-request-targets-migration-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const oldMigrations = join(dir, 'old-migrations');
  await mkdir(oldMigrations, { recursive: true });
  for (const file of (await readdir(MIGRATIONS)).sort()) {
    if (/^\d+_.+\.sql$/.test(file) && file <= '0075_ticket_intakes.sql') {
      await copyFile(new URL(file, MIGRATIONS), join(oldMigrations, file));
    }
  }
  const persist = join(dir, 'db');
  let app = await start({ persist, migrationsDir: oldMigrations });
  try {
    await app.db.prepare(`INSERT INTO access_events
      (correlation_id,actor_id,action,operation,target_id,reason_code,occurred_at)
      VALUES ('before-0076','admin','tickets','update','c0000000-0000-4000-8000-000000000001','CONFLICT','2026-12-09T00:00:00.000Z')`).run();
    await app.mf.dispose();
    app = await start({ persist });
    const columns = (await app.db.prepare('PRAGMA table_info(access_events)').all()).results;
    const targetColumn = columns.find((column) => column.name === 'request_targets');
    assert.ok(targetColumn);
    assert.equal(Number(targetColumn.notnull), 0);
    const oldRow = await app.db.prepare(`SELECT * FROM access_events WHERE correlation_id = 'before-0076'`).first();
    assert.equal(oldRow.action, 'tickets');
    assert.equal(oldRow.operation, 'update');
    assert.equal(oldRow.target_id, HELP_TICKET);
    assert.equal(oldRow.reason_code, 'CONFLICT');
    assert.equal(oldRow.request_targets, null);

    const arrayJson = JSON.stringify([{ field: 'targetId', id: CHECK_UUID }]);
    await app.db.prepare(`INSERT INTO access_events
      (correlation_id,actor_id,action,operation,target_id,request_targets,reason_code,occurred_at)
      VALUES ('after-0076','admin','tickets','update',?,?,'CONFLICT','2026-12-09T00:01:00.000Z')`)
      .bind(HELP_TICKET, arrayJson).run();
    const newRow = await app.db.prepare(`SELECT * FROM access_events WHERE correlation_id = 'after-0076'`).first();
    assert.equal(newRow.request_targets, arrayJson);
    for (const invalid of ['not-json', '{}', '{"a":1}', '"text"', '1', 'null']) {
      await assert.rejects(
        app.db.prepare(`INSERT INTO access_events
          (correlation_id,actor_id,action,request_targets,reason_code,occurred_at)
          VALUES (?,NULL,'tickets',?,'FORBIDDEN','2026-12-09T00:00:00.000Z')`)
          .bind('invalid-' + crypto.randomUUID(), invalid).run(),
        /CHECK|constraint/i,
      );
    }
    await assert.rejects(
      app.db.prepare("UPDATE access_events SET request_targets = '[]' WHERE correlation_id = 'after-0076'").run(),
      /Append-only/,
    );
    await assert.rejects(
      app.db.prepare("DELETE FROM access_events WHERE correlation_id = 'after-0076'").run(),
      /Append-only/,
    );
  } finally {
    await app?.mf.dispose();
  }
});

const NON_TARGET_FIELDS_BY_REASON = Object.freeze({
  freeFormContainer: [
    'answers', 'payload', 'definition', 'mapping', 'fields', 'users', 'items',
    'preferences', 'equipment', 'newLabels',
  ],
  structuredContainer: ['articles', 'policyLinks', 'rules', 'routes', 'tasks', 'workflow'],
  externalOrCredentialValue: [
    'assertion', 'assetTag', 'bytes', 'client', 'code', 'company', 'csv', 'email', 'eventKey',
    'externalChanges', 'externalId', 'externalRef', 'external_id', 'filename', 'inReplyTo', 'mail',
    'messageId', 'nonce', 'operationKey', 'recipientRef', 'serialNumber', 'sha', 'sha256',
    'bodySha256', 'snapshotHash', 'threadId', 'token',
  ],
  freeTextValue: [
    'answer', 'backoutPlan', 'backoutSummary', 'body', 'color', 'comment', 'contact', 'description',
    'displayName', 'feedback', 'finding', 'implementationPlan', 'job', 'jobTitle', 'job_title',
    'lessons', 'location', 'name', 'note', 'notes', 'prevention', 'reason', 'reply', 'rootCause',
    'subject', 'summary', 'symptoms', 'tag', 'tags', 'testPlan', 'testResults', 'text', 'title',
    'tried', 'vendor', 'workaround',
  ],
  nonTargetScalarOrValidation: [
    'acknowledgeRevision', 'action', 'active', 'ai', 'alertLeadMinutes', 'application', 'approved',
    'archived', 'articleVersion', 'assignable', 'attempt', 'audience', 'autoEscalation', 'autoReply',
    'automatic', 'baseRevision', 'base_revision', 'before', 'billing', 'businessDays', 'category',
    'cause', 'channel', 'channelCompany', 'classification', 'costPerSeat', 'count', 'criticality',
    'cursor', 'deadline', 'deadlineState', 'deadlineWithin', 'decision', 'department', 'dialogue',
    'disposal', 'draftVersion', 'draft_version', 'dryRun', 'due', 'dueState', 'dueWithin', 'edition',
    'effective', 'enabled', 'end', 'endsAt', 'ends_at', 'equipmentKind', 'erase', 'escalationAfterMinutes',
    'every', 'excludedAttributes', 'expected', 'expectedRevision', 'expectedUserActive', 'expected_revision',
    'expires', 'expiresAt', 'expiresOn', 'expires_at', 'external', 'externalAssist', 'externalConsent',
    'fault', 'filter', 'firstResponseMinutes', 'followUp', 'format', 'frequency', 'from', 'handover',
    'hasHeader', 'helpful', 'history', 'holidays', 'impact', 'intakeVersion', 'kind', 'knowledgeAssist',
    'language', 'leadDays', 'ledger', 'limit', 'limitedVersion', 'logFrom', 'logTo', 'log_from', 'log_to',
    'maxAttempts', 'mode', 'month', 'monthDay', 'monthWeek', 'monthWeekday', 'needsReview', 'nextStatus',
    'offset', 'operation', 'ordinal', 'os', 'osVersion', 'outcome', 'page', 'path', 'periodFrom',
    'periodTo', 'period_from', 'period_to', 'persona', 'plannedEnd', 'plannedStart', 'policyAssist',
    'policyAutoReply', 'policyFollowUp', 'policyQuestion', 'preview', 'priority', 'provider', 'public',
    'publication', 'published', 'purpose', 'purposes', 'q', 'query', 'queue', 'rating', 'redirectUri',
    'rejectOnly', 'relatedVersion', 'renewsOn', 'replyCount', 'replyToTickets', 'resolutionMinutes',
    'resolveTickets', 'restoredFrom', 'restored_from', 'result', 'returnTo', 'revision', 'risk', 'role',
    'seats', 'section', 'seq', 'shadowVersion', 'shiftDays', 'skipIfOpen', 'slack', 'source',
    'sourceVersion', 'sources', 'stage', 'stale', 'start', 'startIndex', 'startsAt', 'startsOn',
    'starts_at', 'state', 'status', 'step', 'stock', 'subcategory', 'subjectField', 'targetType',
    'targetVersion', 'teams', 'ticketCategory', 'ticketKind', 'ticket_category', 'time', 'to', 'today',
    'topic', 'ttlSeconds', 'type', 'urgency', 'verdict', 'verified', 'version', 'view', 'visibility',
    'warrantyEnd', 'weekdays', 'yearEndClosure', 'year_end_closure',
  ],
});

const SRC_ROOT = fileURLToPath(new URL('../src/', import.meta.url));

async function collectSourceKeys() {
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    const out = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...await walk(full));
      else if (entry.name.endsWith('.ts')) out.push(full);
    }
    return out;
  }
  const files = await walk(SRC_ROOT);
  const texts = new Map();
  const arrays = new Map();
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    texts.set(file, text);
    const vars = new Map();
    const re = /\bconst\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*/g;
    let match;
    while ((match = re.exec(text))) {
      let index = match.index + match[0].length;
      const commentEnd = skipSourceComment(text, index);
      if (commentEnd !== index) index = commentEnd;
      if (text[index] === '[') {
        const end = matchSourceBracket(text, index, '[', ']');
        const tail = text.slice(end, end + 12);
        if (/^\s*(?:as\s+const)?\s*[;\n]/.test(tail)) vars.set(match[1], text.slice(index, end));
      }
    }
    arrays.set(file, vars);
  }

  function resolveImport(file, name) {
    const text = texts.get(file) ?? '';
    for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
      for (const part of match[1].split(',')) {
        const pieces = part.trim().split(/\s+as\s+/);
        const imported = pieces[0];
        const local = pieces[1] ?? pieces[0];
        if (local !== name) continue;
        const spec = match[2];
        if (!spec.startsWith('.')) continue;
        const target = join(file, '..', spec).replace(/\.js$/, '.ts');
        return { file: target, raw: arrays.get(target)?.get(imported) };
      }
    }
    return null;
  }

  function evalExpr(expression, file, seen = new Set()) {
    let text = expression.trim();
    while (text.startsWith('(')) {
      const end = matchSourceBracket(text, 0, '(', ')');
      if (end !== text.length) break;
      text = text.slice(1, -1).trim();
    }
    if (!text) return [];
    if (text.startsWith('[')) {
      const end = matchSourceBracket(text, 0, '[', ']');
      if (end !== text.length) return [];
      return splitSourceTop(text.slice(1, -1)).flatMap((part) => {
        let token = part.trim();
        while (token.startsWith('...')) token = token.slice(3).trim();
        return evalExpr(token, file, seen);
      });
    }
    const question = findSourceTop(text, '?');
    if (question >= 0) {
      const colon = findSourceTop(text.slice(question + 1), ':');
      if (colon >= 0) {
        const left = text.slice(question + 1, question + 1 + colon).trim();
        const right = text.slice(question + 1 + colon + 1).trim();
        return [...evalExpr(left, file, seen), ...evalExpr(right, file, seen)];
      }
    }
    const literal = parseSourceString(text);
    if (literal !== null) return [literal];
    if (text.startsWith('`') && text.endsWith('`') && !text.includes('${')) return [text.slice(1, -1)];
    if (/^[A-Za-z_$][\w$]*$/.test(text)) {
      if (seen.has(text)) return [];
      const next = new Set(seen);
      next.add(text);
      const raw = arrays.get(file)?.get(text);
      if (raw) return evalExpr(raw, file, next);
      const imported = resolveImport(file, text);
      if (imported?.raw) return evalExpr(imported.raw, imported.file, next);
    }
    return [];
  }

  const body = new Map();
  const query = new Map();
  const add = (map, key, file, index) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(`${file}:${texts.get(file).slice(0, index).split('\n').length}`);
  };
  for (const file of files) {
    const text = texts.get(file);
    for (let i = 0; i < text.length;) {
      const commentEnd = skipSourceComment(text, i);
      if (commentEnd !== i) { i = commentEnd; continue; }
      if (text[i] === '\'' || text[i] === '"' || text[i] === '`') {
        i = skipSourceString(text, i);
        continue;
      }
      if (text.startsWith('jsonInput', i) && !/[\w$]/.test(text[i - 1] ?? '')
        && !/[\w$]/.test(text[i + 9] ?? '')) {
        let j = i + 9;
        while (/\s/.test(text[j])) j += 1;
        if (text[j] === '(') {
          const args = sourceCallArgs(text, j);
          if (args.length >= 2) {
            for (const key of evalExpr(args[1], file)) add(body, key, file, i);
            i = j + 1;
            continue;
          }
        }
      }
      i += 1;
    }
    for (const match of text.matchAll(/searchParams\s*\.\s*(?:get|getAll)\s*\(\s*(['"])([^'"]+)\1\s*\)/g)) {
      add(query, match[2], file, match.index);
    }
    for (const match of text.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)[^{]*\{/g)) {
      const open = text.indexOf('{', match.index + match[0].length - 1);
      const end = matchSourceBracket(text, open, '{', '}');
      const bodyText = text.slice(open, end);
      const params = match[2].split(',').map((param) => param.trim().split(/\s*[:=]/)[0]);
      for (const inner of bodyText.matchAll(/searchParams\.(?:get|getAll)\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
        const paramIndex = params.indexOf(inner[1]);
        if (paramIndex < 0) continue;
        const helper = match[1];
        const callPattern = new RegExp(`\\b${helper}\\s*\\(`, 'g');
        for (const call of text.matchAll(callPattern)) {
          const args = sourceCallArgs(text, call.index + call[0].length - 1);
          const literal = parseSourceString((args[paramIndex] ?? '').trim());
          if (literal !== null) add(query, literal, file, call.index);
        }
      }
    }
  }
  return { body, query, texts };
}

function skipSourceComment(text, i) {
  if (text.startsWith('//', i)) {
    const end = text.indexOf('\n', i);
    return end < 0 ? text.length : end + 1;
  }
  if (text.startsWith('/*', i)) {
    const end = text.indexOf('*/', i + 2);
    return end < 0 ? text.length : end + 2;
  }
  return i;
}
function skipSourceString(text, i) {
  const q = text[i];
  if (q !== '\'' && q !== '"' && q !== '`') return i;
  i += 1;
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue; }
    if (q === '`' && text[i] === '$' && text[i + 1] === '{') {
      i = matchSourceBracket(text, i + 1, '{', '}');
      continue;
    }
    if (text[i] === q) return i + 1;
    i += 1;
  }
  return i;
}
function matchSourceBracket(text, i, open, close) {
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    const commentEnd = skipSourceComment(text, i);
    if (commentEnd !== i) { i = commentEnd; continue; }
    if (c === '\'' || c === '"' || c === '`') { i = skipSourceString(text, i); continue; }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return text.length;
}
function findSourceTop(text, ch) {
  let depth = 0;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    const commentEnd = skipSourceComment(text, i);
    if (commentEnd !== i) { i = commentEnd; continue; }
    if (c === '\'' || c === '"' || c === '`') { i = skipSourceString(text, i); continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (depth === 0 && c === ch) return i;
    i += 1;
  }
  return -1;
}
function splitSourceTop(text) {
  const parts = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length;) {
    const c = text[i];
    const commentEnd = skipSourceComment(text, i);
    if (commentEnd !== i) { i = commentEnd; continue; }
    if (c === '\'' || c === '"' || c === '`') { i = skipSourceString(text, i); continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (depth === 0 && c === ',') {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}
function sourceCallArgs(text, openIndex) {
  let i = openIndex + 1;
  let depth = 1;
  let start = i;
  const args = [];
  while (i < text.length && depth > 0) {
    const c = text[i];
    const commentEnd = skipSourceComment(text, i);
    if (commentEnd !== i) { i = commentEnd; continue; }
    if (c === '\'' || c === '"' || c === '`') { i = skipSourceString(text, i); continue; }
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) {
      depth -= 1;
      if (depth === 0) {
        args.push(text.slice(start, i));
        break;
      }
    } else if (c === ',' && depth === 1) {
      args.push(text.slice(start, i));
      start = i + 1;
    }
    i += 1;
  }
  return args.map((arg) => arg.trim());
}
function parseSourceString(text) {
  if (text.length < 2) return null;
  const quote = text[0];
  if ((quote !== '\'' && quote !== '"') || text[text.length - 1] !== quote) return null;
  return text.slice(1, -1);
}

test('documented target operations and tested operations match exactly', async () => {
  const markdown = await readFile(new URL('../docs/denied-request-targets.md', import.meta.url), 'utf8');
  const documented = docRows(markdown);
  const docKeys = documented.map((row) => `${row.method} ${row.path}`).sort();
  const testKeys = OPERATION_KEYS.map(([method, path]) => `${method} ${path}`).sort();
  assert.deepEqual(docKeys, testKeys);
  assert.ok(documented.length > 100);
  for (const row of documented) {
    assert.ok(row.fields.length > 0, `${row.method} ${row.path} has no fields`);
    for (const field of row.fields) {
      assert.ok(Object.hasOwn(REQUEST_TARGET_FIELDS, field.field),
        `${row.method} ${row.path}: ${field.field} is not a fixed request target field`);
    }
  }
  const documentedFields = new Set(documented.flatMap((row) => row.fields.map((field) => field.field)));
  for (const field of Object.keys(REQUEST_TARGET_FIELDS)) {
    assert.ok(documentedFields.has(field), `mapping field not documented: ${field}`);
  }
});

test('every body and query input key is classified and classification is not stale', async () => {
  const { body, query, texts } = await collectSourceKeys();
  assert.ok(body.size >= 300, `only ${body.size} body keys collected`);
  assert.ok(query.size >= 70, `only ${query.size} query keys collected`);
  const discovered = new Set([...body.keys(), ...query.keys()]);
  const ignored = new Map();
  for (const [reason, keys] of Object.entries(NON_TARGET_FIELDS_BY_REASON)) {
    for (const key of keys) {
      assert.equal(ignored.has(key), false, `duplicate non-target key ${key}`);
      assert.equal(Object.hasOwn(REQUEST_TARGET_FIELDS, key), false,
        `key ${key} is both mapped and listed as non-target`);
      ignored.set(key, reason);
    }
  }
  for (const key of discovered) {
    assert.ok(Object.hasOwn(REQUEST_TARGET_FIELDS, key) || ignored.has(key),
      `unclassified input key: ${key}`);
  }
  const nestedOnly = new Set(['approver_id']);
  const catalogPublication = texts.get(join(SRC_ROOT, 'catalog-publication.ts')) ?? '';
  assert.ok(catalogPublication.includes("'approver_id'"), 'nested approver_id mapping is stale');
  for (const key of [...Object.keys(REQUEST_TARGET_FIELDS), ...ignored.keys()]) {
    assert.ok(discovered.has(key) || nestedOnly.has(key), `unused classified input key: ${key}`);
  }
});
