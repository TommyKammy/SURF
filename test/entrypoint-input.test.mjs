import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function loadEntrypointModules() {
  const built = await build({
    stdin: {
      contents: `
        export { ENTRYPOINTS, INPUT_AUDIT_EXCLUSIONS, AUTH_LABELS, findEntrypoint, validateEntrypointDefinitions } from './entrypoints.ts';
        export { checkEntrypointInput } from './entrypoint-input.ts';
        export { jsonInput, UndefinedInputError, HttpError } from './http.ts';
        export {
          entryBodyLimit, DEFAULT_JSON_BODY_LIMIT, POLICY_JSON_BODY_LIMIT,
          ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT, CHAT_EVENT_BODY_LIMIT,
        } from './input-limits.ts';
      `,
      resolveDir: join(root, 'src'),
      loader: 'ts',
    },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

const {
  ENTRYPOINTS, INPUT_AUDIT_EXCLUSIONS, AUTH_LABELS, findEntrypoint, validateEntrypointDefinitions,
  checkEntrypointInput, jsonInput, UndefinedInputError, HttpError,
  entryBodyLimit, DEFAULT_JSON_BODY_LIMIT, POLICY_JSON_BODY_LIMIT,
  ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT, CHAT_EVENT_BODY_LIMIT,
} = await loadEntrypointModules();

const EXCLUDED_AUTH = new Set(['none', 'oidc', 'scim-key']);
const VALUES = {
  uuid: 'a0000000-0000-4000-8000-000000000001',
  directory: 'agent', item: 'onboarding', source: 'okta', chatSource: 'slack',
  category: 'network', clause: '1', slaPolicy: '1', uuid36: 'a0000000-0000-4000-8000-000000000001',
  number: '1', anyId: 'a0000000-0000-4000-8000-000000000001',
  company: 'alpha', safeId: 'support:a0000000-0000-4000-8000-000000000001',
  eventId: 'ticket-created:a0000000-0000-4000-8000-000000000001',
  scim: 'user-1', scimRest: 'User', rest: 'x', staticFile: 'app.js',
};

function concretePath(path) {
  return path.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name) => {
    if (!(name in VALUES)) throw new Error(`missing sample for ${whole}`);
    return VALUES[name];
  });
}

function requestFor(entry, path, init = {}) {
  return new Request('http://localhost' + path, { method: entry.method, ...init });
}

test('entrypoints declare audited query/body names and exclusion reasons', () => {
  const audited = ENTRYPOINTS.filter((entry) => !EXCLUDED_AUTH.has(entry.auth));
  const excluded = ENTRYPOINTS.filter((entry) => EXCLUDED_AUTH.has(entry.auth));
  assert.equal(ENTRYPOINTS.length, 421);
  assert.equal(audited.length, 393);
  for (const entry of audited) {
    assert.ok(Array.isArray(entry.query), `${entry.method} ${entry.path} query`);
    assert.ok(Array.isArray(entry.body) || entry.body === 'bytes', `${entry.method} ${entry.path} body`);
    assert.equal(new Set(entry.query).size, entry.query.length, `${entry.method} ${entry.path} duplicate query`);
    if (Array.isArray(entry.body)) {
      assert.equal(new Set(entry.body).size, entry.body.length, `${entry.method} ${entry.path} duplicate body`);
    }
    if (entry.method === 'GET' || entry.method === 'HEAD') {
      assert.deepEqual(entry.body, [], `${entry.method} ${entry.path} GET/HEAD body`);
    }
    if (entry.body === 'bytes') {
      assert.match(entry.path, /\/attachments$/, `${entry.method} ${entry.path} raw upload`);
    }
    for (const key of [...entry.query, ...(Array.isArray(entry.body) ? entry.body : [])]) {
      assert.ok(typeof key === 'string' && key.length > 0, `${entry.method} ${entry.path} key`);
    }
  }
  for (const entry of excluded) {
    assert.equal(Object.hasOwn(entry, 'query'), false, `${entry.method} ${entry.path} query`);
    assert.equal(Object.hasOwn(entry, 'body'), false, `${entry.method} ${entry.path} body`);
    assert.ok(INPUT_AUDIT_EXCLUSIONS[entry.auth]?.length > 0, `reason for ${entry.auth}`);
    assert.ok(AUTH_LABELS[entry.auth]);
  }
  assert.deepEqual([...new Set(excluded.map((entry) => entry.auth))].sort(),
    [...EXCLUDED_AUTH].sort());
});

test('entrypoint definition validation finds missing query, missing update body, and unreasoned exclusions', () => {
  const good = { method: 'GET', path: '/test/good', auth: 'session', query: ['q'], body: [] };
  const missingQuery = { method: 'GET', path: '/test/missing-query', auth: 'session', body: [] };
  const missingBody = { method: 'POST', path: '/test/missing-body', auth: 'session', query: [] };
  const missingReason = { method: 'GET', path: '/test/excluded', auth: 'none' };
  const problems = validateEntrypointDefinitions(
    [good, missingQuery, missingBody, missingReason],
    { oidc: 'OIDC area reason', 'scim-key': 'SCIM area reason' },
  );
  assert.deepEqual(validateEntrypointDefinitions(ENTRYPOINTS, INPUT_AUDIT_EXCLUSIONS), []);
  assert.ok(problems.some((problem) => problem.includes('/test/missing-query') && problem.includes('query is missing')));
  assert.ok(problems.some((problem) => problem.includes('/test/missing-body') && problem.includes('body is missing')));
  assert.ok(problems.some((problem) => problem.includes('/test/excluded') && problem.includes('exclusion reason is missing')));
  assert.equal(problems.some((problem) => problem.includes('/test/good')), false);
});

test('body limits are shared between entrypoint validation and handler jsonInput calls', () => {
  assert.equal(entryBodyLimit('POST', '/api/v1/tickets'), DEFAULT_JSON_BODY_LIMIT);
  assert.equal(entryBodyLimit('POST', '/api/v1/policies'), POLICY_JSON_BODY_LIMIT);
  assert.equal(entryBodyLimit('POST', '/api/v1/asset-review/import'), ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT);
  assert.equal(entryBodyLimit('POST', '/api/v1/integrations/{chatSource}/events'), CHAT_EVENT_BODY_LIMIT);
  assert.equal(entryBodyLimit('GET', '/api/v1/tickets'), DEFAULT_JSON_BODY_LIMIT);
});

test('every audited entry rejects unknown query names and defined-body entries reject unknown JSON fields', async () => {
  for (const entry of ENTRYPOINTS.filter((item) => !EXCLUDED_AUTH.has(item.auth))) {
    const path = concretePath(entry.path);
    const url = new URL('http://localhost' + path + '?__undefined_query__=1');
    const request = requestFor(entry, path + '?__undefined_query__=1');
    await assert.rejects(checkEntrypointInput(entry, request, url),
      (error) => error instanceof UndefinedInputError && error.status === 400
        && error.code === 'INVALID_INPUT' && error.message === '入力項目を確認してください。',
      `${entry.method} ${entry.path} query`);
    if (Array.isArray(entry.body) && !['GET', 'HEAD'].includes(entry.method)) {
      const cleanUrl = new URL('http://localhost' + path);
      const withBody = requestFor(entry, path, {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ __undefined_field__: true }),
      });
      await assert.rejects(checkEntrypointInput(entry, withBody, cleanUrl),
        (error) => error instanceof UndefinedInputError,
        `${entry.method} ${entry.path} body`);
    }
  }
  for (const entry of ENTRYPOINTS.filter((item) => EXCLUDED_AUTH.has(item.auth))) {
    const path = concretePath(entry.path);
    const url = new URL('http://localhost' + path + '?__excluded__=1');
    const request = requestFor(entry, path + '?__excluded__=1');
    assert.equal(await checkEntrypointInput(entry, request, url), undefined, `${entry.method} ${entry.path}`);
  }
});

test('body-less entries accept an empty JSON body while field entries keep the JSON error', async () => {
  const logoutEntry = findEntrypoint('POST', '/api/v1/local/logout');
  const emptyJson = new Request('http://localhost/api/v1/local/logout', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '',
  });
  assert.equal(await checkEntrypointInput(logoutEntry, emptyJson, new URL(emptyJson.url)), undefined);
  assert.deepEqual(await jsonInput(emptyJson, []), {});

  const emptyStream = new Request('http://localhost/api/v1/local/logout', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: new ReadableStream({ start(controller) { controller.close(); } }), duplex: 'half',
  });
  assert.equal(await checkEntrypointInput(logoutEntry, emptyStream, new URL(emptyStream.url)), undefined);
  assert.deepEqual(await jsonInput(emptyStream, []), {});

  const emptyObject = new Request('http://localhost/api/v1/local/logout', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.deepEqual(await checkEntrypointInput(logoutEntry, emptyObject, new URL(emptyObject.url)), {});

  const ticketEntry = findEntrypoint('POST', '/api/v1/tickets');
  const missing = new Request('http://localhost/api/v1/tickets', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '',
  });
  await assert.rejects(checkEntrypointInput(ticketEntry, missing, new URL(missing.url)),
    (error) => error instanceof HttpError && error.status === 400
      && error.message === '有効な JSON を入力してください。');
});

test('undefined detection uses exact field names including prototype keys and case', async () => {
  const ticketEntry = findEntrypoint('POST', '/api/v1/tickets');
  const allowed = { title: 'x', description: 'y', category: 'other', impact: 2, urgency: 2 };
  for (const name of ['__proto__', 'constructor', 'toString', 'Title', 'GROUPID']) {
    const raw = name === '__proto__'
      ? JSON.stringify(allowed).slice(0, -1) + ',"__proto__":"marker"}'
      : JSON.stringify({ ...allowed, [name]: 'marker' });
    const request = new Request('http://localhost/api/v1/tickets', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: raw,
    });
    await assert.rejects(checkEntrypointInput(ticketEntry, request, new URL(request.url)), UndefinedInputError, name);
  }
  const listEntry = findEntrypoint('GET', '/api/v1/tickets');
  for (const name of ['__proto__', 'constructor', 'toString', 'GROUPID']) {
    const url = new URL('http://localhost/api/v1/tickets?groupId=helpdesk&' + encodeURIComponent(name) + '=marker');
    await assert.rejects(checkEntrypointInput(listEntry, new Request(url), url), UndefinedInputError, name);
  }
});

test('body parsing, cache reuse, limits and raw uploads follow the entry definition', async () => {
  const ticketEntry = findEntrypoint('POST', '/api/v1/tickets');
  const allowedRequest = new Request('http://localhost/api/v1/tickets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: '件名' }),
  });
  const cached = await checkEntrypointInput(ticketEntry, allowedRequest, new URL(allowedRequest.url));
  assert.equal(cached.title, '件名');
  assert.equal(allowedRequest.bodyUsed, true);
  const handler = await jsonInput(allowedRequest, ['title']);
  assert.equal(handler.title, '件名');
  await assert.rejects(jsonInput(allowedRequest, ['description']), UndefinedInputError);

  const invalidJson = new Request('http://localhost/api/v1/tickets', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  });
  await assert.rejects(checkEntrypointInput(ticketEntry, invalidJson, new URL(invalidJson.url)),
    (error) => error instanceof HttpError && error.status === 400
      && error.message === '有効な JSON を入力してください。');

  const wrongType = new Request('http://localhost/api/v1/tickets', {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}',
  });
  await assert.rejects(checkEntrypointInput(ticketEntry, wrongType, new URL(wrongType.url)),
    (error) => error instanceof HttpError && error.status === 415 && error.code === 'UNSUPPORTED_FORMAT');

  const emptyStream = new Request('http://localhost/api/v1/local/logout', {
    method: 'POST',
    body: new ReadableStream({ start(controller) { controller.close(); } }),
    duplex: 'half',
  });
  assert.equal(await checkEntrypointInput(findEntrypoint('POST', '/api/v1/local/logout'),
    emptyStream, new URL(emptyStream.url)), undefined);

  const oversized = new Request('http://localhost/api/v1/tickets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'x', description: 'a'.repeat(49 * 1024) }),
  });
  await assert.rejects(checkEntrypointInput(ticketEntry, oversized, new URL(oversized.url)),
    (error) => error instanceof HttpError && error.status === 413 && error.code === 'BODY_TOO_LARGE');

  for (const [path, payload] of [
    ['/api/v1/policies', { body: 'a'.repeat(49 * 1024) }],
    ['/api/v1/asset-review/import', { campaign: 'c', csv: 'a'.repeat(49 * 1024) }],
  ]) {
    const entry = findEntrypoint('POST', path);
    const request = new Request('http://localhost' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const value = await checkEntrypointInput(entry, request, new URL(request.url));
    assert.equal(typeof value, 'object');
  }

  const uploadPath = '/api/v1/tickets/a0000000-0000-4000-8000-000000000001/attachments';
  const uploadEntry = findEntrypoint('POST', uploadPath);
  const upload = new Request('http://localhost' + uploadPath + '?filename=note.txt&visibility=public', {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello',
  });
  assert.equal(await checkEntrypointInput(uploadEntry, upload, new URL(upload.url)), undefined);
  assert.equal(upload.bodyUsed, false);
  const badUpload = new Request('http://localhost' + uploadPath + '?filename=note.txt&visibility=public&extra=1', {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello',
  });
  await assert.rejects(checkEntrypointInput(uploadEntry, badUpload, new URL(badUpload.url)), UndefinedInputError);
  assert.equal(badUpload.bodyUsed, false);
});

let app;
let origin;
let admin;
let agent;
let requester;

before(async () => {
  app = await start();
  origin = app.url.origin;
  async function login(persona) {
    const response = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  [admin, agent, requester] = await Promise.all([login('admin'), login('agent'), login('requester')]);
});

after(async () => app?.mf.dispose());

function call(path, { cookie, method = 'GET', body, rawBody, headers = {} } = {}) {
  const next = { ...headers };
  if (cookie) next.cookie = cookie;
  if (method !== 'GET' && method !== 'HEAD') {
    next.origin = origin;
    next['idempotency-key'] = randomUUID();
  }
  if (body !== undefined) {
    next['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method, headers: next, body: body !== undefined ? JSON.stringify(body) : rawBody,
  });
}

async function event(correlationId) {
  return app.db.prepare('SELECT * FROM access_events WHERE correlation_id = ?').bind(correlationId).first();
}

async function countTickets() {
  return Number((await app.db.prepare('SELECT count(*) AS n FROM tickets').first()).n);
}

test('undefined query names return the current 400 and record UNDEFINED_INPUT', async () => {
  const response = await call('tickets?groupId=helpdesk&bogus=1', { cookie: admin });
  const data = await response.json();
  assert.equal(response.status, 400);
  assert.equal(data.code, 'INVALID_INPUT');
  assert.equal(data.message, '入力項目を確認してください。');
  const row = await event(data.correlationId);
  assert.ok(row);
  assert.equal(row.reason_code, 'UNDEFINED_INPUT');
  assert.ok(JSON.parse(row.request_targets).some((entry) => entry.field === 'groupId' && entry.id === 'helpdesk'));

  for (const path of ['tickets', 'assets', 'reports', 'audit', 'inbox']) {
    const entry = findEntrypoint('GET', '/api/v1/' + path);
    assert.ok(entry && Array.isArray(entry.query));
    const rejected = await call(path + '?__undefined_query__=1', { cookie: admin });
    const body = await rejected.json();
    assert.equal(rejected.status, 400, path);
    assert.equal(body.code, 'INVALID_INPUT', path);
    assert.equal(body.message, '入力項目を確認してください。', path);
    assert.equal((await event(body.correlationId))?.reason_code, 'UNDEFINED_INPUT', path);
  }

  const valid = await call('tickets?groupId=helpdesk', { cookie: admin });
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).tickets.length > 0, true);

  const invalidValue = await call('assets/renewals?limit=bad', { cookie: admin });
  const invalidData = await invalidValue.json();
  assert.equal(invalidValue.status, 400);
  assert.equal(invalidData.code, 'INVALID_INPUT');
  assert.notEqual(invalidData.message, '入力項目を確認してください。');
  assert.equal(await event(invalidData.correlationId), null);
});

test('undefined JSON body fields return the current 400 and record UNDEFINED_INPUT', async () => {
  const before = await countTickets();
  const rejected = await call('tickets', {
    cookie: admin, method: 'POST',
    body: { title: 'x', description: 'y', category: 'other', impact: 2, urgency: 2, groupIds: ['helpdesk'] },
  });
  const data = await rejected.json();
  assert.equal(rejected.status, 400);
  assert.equal(data.code, 'INVALID_INPUT');
  assert.equal(data.message, '入力項目を確認してください。');
  assert.equal(await countTickets(), before);
  const row = await event(data.correlationId);
  assert.equal(row?.reason_code, 'UNDEFINED_INPUT');
  assert.ok(JSON.parse(row.request_targets).some((entry) => entry.field === 'groupIds' && entry.id === 'helpdesk'));

  // The entry union admits intakeVersion for company intake, while the
  // handler's narrower check rejects it in a non-company environment.
  const narrow = await call('tickets', { cookie: admin, method: 'POST', body: { intakeVersion: 'v1' } });
  const narrowData = await narrow.json();
  assert.equal(narrow.status, 400);
  assert.equal(narrowData.message, '入力項目を確認してください。');
  assert.equal((await event(narrowData.correlationId))?.reason_code, 'UNDEFINED_INPUT');

  const invalidJson = await call('tickets', {
    cookie: admin, method: 'POST', rawBody: '{',
    headers: { 'content-type': 'application/json' },
  });
  const invalidData = await invalidJson.json();
  assert.equal(invalidJson.status, 400);
  assert.equal(invalidData.message, '有効な JSON を入力してください。');
  assert.equal(await event(invalidData.correlationId), null);

  const wrongType = await call('tickets', {
    cookie: admin, method: 'POST', rawBody: '{}', headers: { 'content-type': 'text/plain' },
  });
  assert.equal(wrongType.status, 415);
  assert.equal((await wrongType.json()).code, 'UNSUPPORTED_FORMAT');

  const oversized = await call('tickets', {
    cookie: admin, method: 'POST',
    body: { title: 'x', description: 'a'.repeat(49 * 1024), category: 'other', impact: 2, urgency: 2 },
  });
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).code, 'BODY_TOO_LARGE');

  const created = await call('tickets', {
    cookie: admin, method: 'POST',
    body: { title: '入力確認の起票', description: '許可された項目だけを送る', category: 'other', impact: 2, urgency: 2 },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdData = await created.json();
  assert.ok(createdData.targetId);

  const uploadPath = `tickets/${createdData.targetId}/attachments`;
  const badUpload = await call(uploadPath + '?filename=note.txt&visibility=public&extra=1', {
    cookie: admin, method: 'POST', rawBody: 'hello', headers: { 'content-type': 'text/plain' },
  });
  const badUploadData = await badUpload.json();
  assert.equal(badUpload.status, 400);
  assert.equal(badUploadData.message, '入力項目を確認してください。');
  assert.equal((await event(badUploadData.correlationId))?.reason_code, 'UNDEFINED_INPUT');

  const upload = await call(uploadPath + '?filename=note.txt&visibility=public', {
    cookie: admin, method: 'POST', rawBody: 'hello', headers: { 'content-type': 'text/plain' },
  });
  assert.equal(upload.status, 201, await upload.clone().text());
});

test('role-restricted ticket intake fields return 403 instead of 400', async () => {
  for (const field of ['dialogue', 'policyQuestion', 'policyAutoReply']) {
    const response = await call('tickets', {
      cookie: agent, method: 'POST',
      body: { title: 'x', description: 'y', category: 'other', impact: 2, urgency: 2, [field]: true },
    });
    const data = await response.json();
    assert.equal(response.status, 403, `${field}: ${JSON.stringify(data)}`);
    assert.equal(data.code, 'FORBIDDEN', field);
    assert.equal((await event(data.correlationId))?.reason_code, 'FORBIDDEN', field);
  }
  const malformed = await call('tickets', {
    cookie: requester, method: 'POST',
    body: { title: 'x', description: 'y', category: 'other', impact: 2, urgency: 2, dialogue: true },
  });
  const malformedData = await malformed.json();
  assert.equal(malformed.status, 400);
  assert.equal(malformedData.code, 'INVALID_INPUT');
  assert.notEqual(malformedData.message, '入力項目を確認してください。');
});
