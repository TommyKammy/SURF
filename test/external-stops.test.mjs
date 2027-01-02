import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { parseSync } from 'oxc-parser';
import { site, ok } from './company-helpers.mjs';
import { client as proposalClient, example as proposalExample } from './proposal-helpers.mjs';
import {
  drafts, itemId as draftItem, input as draftInput, policy as draftPolicy,
  scopes as draftScopes,
} from './draft-helpers.mjs';
import { publishContractors } from '../local/contractor-demo.mjs';
import { start } from '../local/runtime.mjs';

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
const digest = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');

function externalClient(company, name, scopes, changes = {}) {
  const key = 'surf_ext_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 3_600_000;
  const grant = {
    company, client: name, source: 'watch', purpose: 'intake', mode: 'machine',
    coverage: 'group', groups: ['helpdesk'], scopes, enabled: true, expiresAt, ...changes,
  };
  return {
    key,
    config: { grant, perMinute: 300, keys: [{ digest: digest(company, key), expiresAt }] },
  };
}

function reportClient(company, id) {
  const key = randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 3_600_000;
  return {
    key,
    config: { company, id, digest: digest(company, key), perMinute: 300, expiresAt },
  };
}

async function openSite(t, id, config = {}, options = {}) {
  const app = await start({
    company: { id, mode: 'demo', ...config },
    ...options,
  });
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  async function call(path, cookie, body, method = body !== undefined ? 'POST' : 'GET', key = crypto.randomUUID()) {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    const hasBody = body !== undefined && body !== null;
    if (hasBody) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = key;
    }
    return fetch(origin + '/api/v1/' + path, {
      method, headers, body: hasBody ? JSON.stringify(body) : undefined,
    });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  const count = (table, where = '1', ...args) =>
    app.db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE ' + where)
      .bind(...args).first('n');
  return { ...app, origin, call, login, count, id };
}

async function openBare(t) {
  const app = await start({});
  t.after(() => app.mf.dispose());
  const origin = app.url.origin;
  async function call(path, cookie, body, method = body !== undefined ? 'POST' : 'GET', key = crypto.randomUUID()) {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = key;
    }
    return fetch(origin + '/api/v1/' + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  return { ...app, origin, call, login };
}

async function external(s, path, key, { method, body, idempotencyKey, headers = {} } = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const requestHeaders = { authorization: 'Bearer ' + key, ...headers };
  if (body !== undefined) {
    requestHeaders['content-type'] = 'application/json';
    requestHeaders['idempotency-key'] = idempotencyKey ?? crypto.randomUUID();
  }
  return fetch(s.origin + '/api/v1/external/' + path, {
    method: verb, headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function stopState(s, admin) {
  const response = await s.call('governance/external-stops', admin);
  return ok(response);
}

async function setStop(s, admin, kind, target, stopped, options = {}) {
  const state = options.state ?? await stopState(s, admin);
  const item = state.items.find((entry) => entry.kind === kind && entry.target === target);
  const version = options.version ?? item?.version ?? 0;
  return s.call('governance/external-stops', admin, {
    version, kind, target, stopped,
  }, 'PUT', options.operation ?? crypto.randomUUID());
}

async function insertStopDirect(app, kind, target, stopped = true) {
  const event = crypto.randomUUID();
  const now = new Date().toISOString();
  const version = Number(await app.db.prepare(
    'SELECT coalesce(max(version),0)+1 AS version FROM external_stops',
  ).first('version'));
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      event, 'admin', crypto.randomUUID(), stopped ? 'external.stop' : 'external.resume',
      kind + (target ? ':' + target : ''), 'test', JSON.stringify({ kind, target }),
      crypto.randomUUID(), now,
    ),
    app.db.prepare(`INSERT INTO external_stops
      (version,kind,target,stopped,event_id,created_at) VALUES (?,?,?,?,?,?)`)
      .bind(version, kind, target, stopped ? 1 : 0, event, now),
  ]);
}

function proxyDb(app, hook) {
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
    prepare(sql) { return wrap(sql, app.db.prepare(sql)); },
    async batch(statements) {
      await hook('batch', statements.map((entry) => entry.__sql ?? '').join('\n'), statements);
      const results = await app.db.batch(statements.map((entry) => entry.__statement ?? entry));
      await hook('batch-done', statements.map((entry) => entry.__sql ?? '').join('\n'));
      return results;
    },
  };
}

const modules = new Map();
async function sourceModule(relative) {
  if (!modules.has(relative)) {
    const built = await build({
      entryPoints: [join(root, relative)], bundle: true, platform: 'node',
      format: 'esm', write: false,
    });
    modules.set(relative, import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64')));
  }
  return modules.get(relative);
}

async function returnFixture(t) {
  const a = externalClient('alpha', 'desk', [
    'incident.read', 'request.read', 'proposal.create', 'proposal.read',
    'catalog.read', 'draft.create', 'draft.read',
  ]);
  const b = externalClient('alpha', 'other', ['incident.read', 'proposal.read', 'draft.read']);
  const viewer = externalClient('alpha', 'person', ['incident.read'], { mode: 'delegated', viewerId: 'requester' });
  const sumA = reportClient('alpha', 'sum-a');
  const sumB = reportClient('alpha', 'sum-b');
  const s = await drafts(t, {
    clients: [a, b, viewer],
    requestDrafts: [{ ...draftPolicy, client: 'desk' }],
    proposals: 'open',
    reportClients: [sumA.config, sumB.config],
  });
  const admin = await s.login('admin');
  const agent = await s.login('agent');
  const { ticket } = await ok(await s.call('tickets', s.user, {
    title: 'Stopped case', description: 'Synthetic case for stops', impact: 2, urgency: 2,
    intakeVersion: '1', topic: 'network',
  }));
  await ok(await s.call('tickets/' + ticket.id + '/accept', agent, {}));
  const proof = await ok(await s.call('case-viewers', s.user, { client: 'person', action: 'issue' }));
  const proposal = await ok(await external(s, 'incident-proposals', a.key, {
    body: { ...proposalExample, externalRef: 'stop-proposal' },
  }));
  const draft = await ok(await external(s, 'request-drafts', a.key, {
    body: draftInput, idempotencyKey: randomUUID(),
  }));
  assert.equal((await external(s, 'summary', sumA.key)).status, 200);
  return { s, admin, agent, a, b, viewer, sumA, sumB, ticket, proof, proposal, draft };
}

test('external returns stop by kind and destination without restart, keep independence, and replay after resume', async (t) => {
  const f = await returnFixture(t);
  const { s, admin, a, b, viewer, sumA, sumB, ticket, proof, proposal, draft } = f;
  const stoppedPaths = new Set();
  const callStopped = async (path, key, options = {}, expect = 403) => {
    const response = await external(s, path, key, options);
    assert.equal(response.status, expect, `${path}: ${response.status} ${await response.clone().text()}`);
    if (expect === 403) {
      const body = await response.json();
      assert.equal(body.code, 'EXTERNAL_STOPPED', path);
      stoppedPaths.add(path.split('?')[0]);
    }
    return response;
  };

  assert.equal((await external(s, 'incidents', a.key)).status, 200);
  assert.equal((await external(s, `incidents/${ticket.id}`, a.key)).status, 200);
  assert.equal((await external(s, 'incidents', viewer.key, { headers: { 'x-surf-viewer': proof.token } })).status, 200);
  assert.equal((await external(s, 'incident-proposals/' + proposal.id, a.key)).status, 200);
  assert.equal((await external(s, 'request-drafts/' + draft.id, a.key)).status, 200);
  assert.equal((await external(s, 'catalog-items/' + draftItem, a.key)).status, 200);

  const stopResponse = await setStop(s, admin, 'case', 'desk', true);
  assert.equal(stopResponse.status, 200, await stopResponse.clone().text());
  const stopBody = await stopResponse.json();
  assert.equal(stopBody.item.stopped, true);
  assert.equal(stopBody.item.version, 1);

  const before = {
    proposals: await s.count('surf_incident_proposals'),
    drafts: await s.count('surf_request_drafts'),
    operations: await s.count('surf_proposal_operations'),
    draftOperations: await s.count('surf_draft_operations'),
  };
  const retryProposalKey = crypto.randomUUID();
  const retryDraftKey = crypto.randomUUID();
  await callStopped('incidents', a.key);
  await callStopped('incidents?externalRef=Ref-1', a.key);
  await callStopped(`incidents/${ticket.id}`, a.key);
  await callStopped('requests', a.key);
  await callStopped(`requests/${randomUUID()}`, a.key);
  await callStopped('incident-proposals', a.key, {
    body: { ...proposalExample, externalRef: 'after-resume' }, idempotencyKey: retryProposalKey,
  });
  await callStopped('incident-proposals?externalRef=stop-proposal', a.key);
  await callStopped('incident-proposals?externalRef=missing-proposal', a.key);
  await callStopped('incident-proposals/' + proposal.id, a.key);
  await callStopped('incident-proposals/' + randomUUID(), a.key);
  await callStopped('catalog-items/' + draftItem, a.key);
  await callStopped('request-drafts', a.key, {
    body: { ...draftInput, externalRef: 'draft-after-resume' }, idempotencyKey: retryDraftKey,
  });
  await callStopped('request-drafts?externalRef=pc-712', a.key);
  await callStopped('request-drafts?externalRef=missing-draft', a.key);
  await callStopped('request-drafts/' + draft.id, a.key);
  await callStopped('request-drafts/' + randomUUID(), a.key);
  assert.deepEqual({
    proposals: await s.count('surf_incident_proposals'),
    drafts: await s.count('surf_request_drafts'),
    operations: await s.count('surf_proposal_operations'),
    draftOperations: await s.count('surf_draft_operations'),
  }, before);
  assert.ok(await s.count('surf_case_reads', "result='EXTERNAL_STOPPED'") >= 1);
  assert.ok(await s.count('surf_proposal_access', "result='EXTERNAL_STOPPED'") >= 1);
  assert.ok(await s.count('surf_draft_access', "result='EXTERNAL_STOPPED'") >= 1);

  // Other case destinations, summary destinations and authentication are independent.
  assert.equal((await external(s, 'incidents', b.key)).status, 200);
  assert.equal((await external(s, 'summary', sumA.key)).status, 200);
  assert.equal((await external(s, 'summary', sumB.key)).status, 200);

  // Stop all returns: every case and summary destination stops, but a bad credential stays an auth failure.
  assert.equal((await setStop(s, admin, 'return', '', true)).status, 200);
  await callStopped('incidents', b.key);
  await callStopped('incidents', viewer.key, { headers: { 'x-surf-viewer': proof.token } });
  await callStopped('summary', sumA.key);
  await callStopped('summary', sumB.key);
  const badKey = 'surf_ext_v1_' + '0'.repeat(64);
  const bad = await external(s, 'incidents', badKey);
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).code, 'CLIENT_INVALID');

  // Resume all returns: individual stop on desk remains until resumed.
  assert.equal((await setStop(s, admin, 'return', '', false)).status, 200);
  assert.equal((await external(s, 'incidents', b.key)).status, 200);
  assert.equal((await external(s, 'summary', sumA.key)).status, 200);
  await callStopped('incidents', a.key);

  // Summary destination stop is independent from return and other summaries.
  assert.equal((await setStop(s, admin, 'summary', 'sum-a', true)).status, 200);
  await callStopped('summary', sumA.key);
  assert.equal((await external(s, 'summary', sumB.key)).status, 200);
  assert.equal((await setStop(s, admin, 'summary', 'sum-a', false)).status, 200);
  assert.equal((await external(s, 'summary', sumA.key)).status, 200);

  // Resume desk and reuse rejected operation IDs; nothing was reserved while stopped.
  assert.equal((await setStop(s, admin, 'case', 'desk', false)).status, 200);
  const proposalRetry = await external(s, 'incident-proposals', a.key, {
    body: { ...proposalExample, externalRef: 'after-resume' }, idempotencyKey: retryProposalKey,
  });
  assert.equal(proposalRetry.status, 201, await proposalRetry.clone().text());
  const draftRetry = await external(s, 'request-drafts', a.key, {
    body: { ...draftInput, externalRef: 'draft-after-resume' }, idempotencyKey: retryDraftKey,
  });
  assert.equal(draftRetry.status, 201, await draftRetry.clone().text());

  assert.ok(stoppedPaths.has('incidents'));
  assert.ok(stoppedPaths.has('incident-proposals'));
  assert.ok(stoppedPaths.has('request-drafts'));
  assert.ok(stoppedPaths.has('catalog-items/' + draftItem));
});

test('the last return gate stops concurrent reads and writes and still records the stop', async (t) => {
  const f = await returnFixture(t);
  const { s, a, b, sumA, ticket, proposal, draft } = f;
  const run = await s.db.prepare('SELECT company,run FROM surf_company WHERE singleton=1').first();
  assert.ok(run);
  const company = {
    id: 'alpha', run: run.run, caseClients: [a.config, b.config],
    requestDrafts: [{ ...draftPolicy, client: 'desk' }],
    clients: [sumA.config].map((entry) => ({
      id: entry.id, perMinute: entry.perMinute,
      keys: [{ digest: entry.digest, expiresAt: entry.expiresAt }],
    })),
    caseCursorSecret: 'b'.repeat(64),
    intake: true, proposals: 'open',
  };
  const expectStopped = async (promise, label) => {
    await assert.rejects(promise, (error) => {
      assert.equal(error.status, 403, label);
      assert.equal(error.code, 'EXTERNAL_STOPPED', label);
      return true;
    });
  };

  const { externalCases } = await sourceModule('src/external-cases.ts');
  const { externalProposals } = await sourceModule('src/incident-proposals.ts');
  const { externalDrafts } = await sourceModule('src/request-drafts.ts');
  const { externalSummary } = await sourceModule('src/company.ts');

  // Stop just before the final write and resume right after it: still refused as a stop.
  let stopped = false;
  const db = proxyDb(s, async (type, sql) => {
    if (type === 'batch-done' && stopped) await insertStopDirect(s, 'case', 'desk', false);
    if ((type === 'batch' || type === 'before-run') && !stopped
      && (sql.includes('INSERT INTO surf_case_reads') || sql.includes('INSERT INTO surf_proposal_access')
        || sql.includes('INSERT INTO surf_draft_access'))) {
      stopped = true;
      await insertStopDirect(s, 'case', 'desk', true);
    }
  });

  const request = (path, method = 'GET', body) => new Request(s.origin + path, {
    method,
    headers: {
      authorization: 'Bearer ' + a.key,
      ...(body === undefined ? {} : {
        'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const caseCorrelation = randomUUID();
  await expectStopped(externalCases(db, company,
    request('/api/v1/external/incidents'), caseCorrelation, 'incident'), 'case final gate');
  assert.equal(await s.count('surf_case_reads', "correlation_id=? AND result='EXTERNAL_STOPPED'",
    caseCorrelation), 1);
  await insertStopDirect(s, 'case', 'desk', false);

  stopped = false;
  const proposalCorrelation = randomUUID();
  await expectStopped(externalProposals(db, company,
    request('/api/v1/external/incident-proposals', 'POST', { ...proposalExample, externalRef: 'final-gate' }),
    proposalCorrelation), 'proposal final gate');
  assert.equal(await s.count('surf_proposal_access', "correlation_id=? AND result='EXTERNAL_STOPPED'",
    proposalCorrelation), 1);
  assert.equal(await s.count('surf_incident_proposals', 'external_ref=?', 'final-gate'), 0);
  await insertStopDirect(s, 'case', 'desk', false);

  stopped = false;
  const draftCorrelation = randomUUID();
  await expectStopped(externalDrafts(db, company,
    request('/api/v1/external/catalog-items/' + draftItem),
    draftCorrelation, 'catalog-items', draftItem), 'draft catalog final gate');
  assert.equal(await s.count('surf_draft_access', "correlation_id=? AND result='EXTERNAL_STOPPED'",
    draftCorrelation), 1);
  await insertStopDirect(s, 'case', 'desk', false);

  // Empty proposal/draft lookups also go through the final gate.
  let emptyStopped = false;
  const emptyDb = proxyDb(s, async (type, sql) => {
    if (type === 'batch-done' && emptyStopped) await insertStopDirect(s, 'case', 'desk', false);
    if (type === 'batch' && !emptyStopped && sql.includes("'EMPTY'")) {
      emptyStopped = true;
      await insertStopDirect(s, 'case', 'desk', true);
    }
  });
  const emptyProposalCorrelation = randomUUID();
  await expectStopped(externalProposals(emptyDb, company,
    request('/api/v1/external/incident-proposals?externalRef=no-such-ref'),
    emptyProposalCorrelation), 'empty proposal lookup');
  assert.equal(await s.count('surf_proposal_access', "correlation_id=? AND result='EXTERNAL_STOPPED'",
    emptyProposalCorrelation), 1);
  await insertStopDirect(s, 'case', 'desk', false);
  emptyStopped = false;
  const emptyDraftCorrelation = randomUUID();
  await expectStopped(externalDrafts(emptyDb, company,
    request('/api/v1/external/request-drafts?externalRef=no-such-ref'),
    emptyDraftCorrelation, 'request-drafts'), 'empty draft lookup');
  assert.equal(await s.count('surf_draft_access', "correlation_id=? AND result='EXTERNAL_STOPPED'",
    emptyDraftCorrelation), 1);
  await insertStopDirect(s, 'case', 'desk', false);

  // Summary is checked before admission and again after reading the counts.
  const summaryRequest = new Request(s.origin + '/api/v1/external/summary', {
    headers: { authorization: 'Bearer ' + sumA.key },
  });
  let summaryStopped = false;
  const summaryDb = proxyDb(s, async (type, sql) => {
    if (type === 'all' && !summaryStopped && /SELECT status,count\(\*\)/i.test(sql)) {
      summaryStopped = true;
      await insertStopDirect(s, 'summary', 'sum-a', true);
    }
  });
  await expectStopped(externalSummary(summaryDb, company, summaryRequest, randomUUID(),
    () => true, async () => {}), 'summary final check');
  await insertStopDirect(s, 'summary', 'sum-a', false);
  // A global stop saved right after the last check started reading is not missed.
  let lateStop = false;
  const lateDb = proxyDb(s, async (type, sql) => {
    if (type === 'all' && /SELECT status,count\(\*\)/i.test(sql)) lateStop = true;
    else if (lateStop && type === 'first' && /external_stops/.test(sql)) {
      lateStop = false;
      lateChecks += 1;
      await insertStopDirect(s, 'return', '', true);
    } else if (lateChecks && type === 'before-first' && /external_stops/.test(sql)) lateChecks += 1;
  });
  let lateChecks = 0;
  await externalSummary(lateDb, company, summaryRequest, randomUUID(), () => true, async () => {});
  assert.equal(lateChecks, 1, 'both stops are read by one statement');
  await expectStopped(externalSummary(s.db, company, summaryRequest, randomUUID(),
    () => true, async () => {}), 'summary after a global stop');
  await insertStopDirect(s, 'return', '', false);
  const summaryBefore = await s.count('surf_report_reads');
  await insertStopDirect(s, 'summary', 'sum-a', true);
  await expectStopped(externalSummary(summaryDb, company, summaryRequest, randomUUID(),
    () => true, async () => {}), 'summary before admission');
  assert.equal(await s.count('surf_report_reads'), summaryBefore);

  assert.ok(await s.count('surf_incident_proposals', 'external_ref=?', 'stop-proposal') >= 1);
  assert.ok(proposal.id);
  assert.ok(draft.id);
  assert.ok(ticket.id);
});

async function setupContractor(t, { okta = false, outboundService } = {}) {
  const config = {
    contractorDemo: !okta, approvers: ['manager'],
    ...(okta ? {
      oktaProvisioning: {
        baseUrl: 'http://127.0.0.1:18999',
        apiToken: 'ssws-test-token-0123456789abcdef',
        contractorGroupId: '00g-contractors',
        loginDomain: 'contractors.example.test',
        activateOnCreate: true,
        timeoutMs: 5000,
      },
    } : {}),
  };
  const s = await openSite(t, 'alpha', config, outboundService ? { outboundService } : {});
  const [admin, owner, platform, boss] = await Promise.all(
    ['admin', 'requester', 'platform-agent', 'manager'].map(s.login),
  );
  await publishContractors((path, body) => s.call(path, admin, body).then(ok), { identity: true });
  const issue = {
    itemId: 'contract-start', revision: 1,
    answers: {
      subject: 'Synthetic', end: '2028-05-01', target: 'employee-123',
      supervisor: 'Test', dept: 'Dept', start: '2028-01-01', pesv: true,
    },
  };
  async function plan(input = issue) {
    const created = await ok(await s.call('requests', owner, input));
    const path = 'requests/' + created.targetId;
    await ok(await s.call(path + '/decision', boss, { decision: 'approve', version: 1 }));
    await ok(await s.call(path + '/decision', platform, { decision: 'approve', version: 2 }));
    const detail = await ok(await s.call(path, owner));
    const ticketId = detail.request.ticket.id;
    const ticket = await ok(await s.call('tickets/' + ticketId, platform));
    return { ticketId, job: ticket.ticket.contractJob, path: 'tickets/' + ticketId };
  }
  const contract = (path, version, mode = 'execute', fault = 'none', reason = '', key = crypto.randomUUID()) =>
    s.call(path + '/contract-work', platform, { version, mode, fault, reason }, 'POST', key);
  return { s, config, admin, owner, platform, boss, plan, contract };
}

test('identity stop rejects mock and Okta work before state changes and records a stopped audit detail', async (t) => {
  const outbound = { calls: [], async handle() { return new Response(null, { status: 500 }); } };
  const okta = await setupContractor(t, {
    okta: true,
    outboundService: async (request) => {
      outbound.calls.push(request.url);
      return outbound.handle(request);
    },
  });
  const { ticketId, path, job } = await okta.plan();
  const stop = await setStop(okta.s, okta.admin, 'identity', '', true);
  assert.equal(stop.status, 200, await stop.clone().text());
  const before = await okta.s.db.prepare(
    'SELECT status,result,version,updated_at FROM surf_contract_jobs WHERE ticket_id=?',
  ).bind(ticketId).first();
  for (const mode of ['execute', 'reconcile', 'manual']) {
    const response = await okta.contract(path, job.version, mode, 'none', mode === 'manual' ? 'reason' : '');
    assert.equal(response.status, 409, mode);
    assert.equal((await response.json()).code, 'EXTERNAL_STOPPED', mode);
  }
  assert.equal(outbound.calls.length, 0);
  assert.deepEqual(await okta.s.db.prepare(
    'SELECT status,result,version,updated_at FROM surf_contract_jobs WHERE ticket_id=?',
  ).bind(ticketId).first(), before);

  const mockOutbound = { calls: 0 };
  const mock = await setupContractor(t, {
    outboundService: async () => { mockOutbound.calls += 1; return new Response(null, { status: 403 }); },
  });
  const mockPlan = await mock.plan();
  assert.equal((await setStop(mock.s, mock.admin, 'identity', '', true)).status, 200);
  const mockBefore = await mock.s.db.prepare(
    'SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?',
  ).bind(mockPlan.ticketId).first();
  const mockRun = await mock.contract(mockPlan.path, mockPlan.job.version, 'execute');
  assert.equal(mockRun.status, 409);
  assert.equal((await mockRun.json()).code, 'EXTERNAL_STOPPED');
  assert.equal(mockOutbound.calls, 0);
  assert.deepEqual(await mock.s.db.prepare(
    'SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?',
  ).bind(mockPlan.ticketId).first(), mockBefore);
});

test('identity stop rechecks before each Okta request and lets stop succeed while a response hangs', async (t) => {
  const calls = [];
  const users = new Map();
  let hook = null;
  let releaseHang = null;
  const outboundService = async (request) => {
    const url = new URL(request.url);
    const method = request.method;
    const body = request.method === 'POST' ? await request.clone().json().catch(() => null) : null;
    calls.push({ method, path: url.pathname, body });
    if (hook) await hook({ method, path: url.pathname, body });
    if (method === 'GET' && /^\/api\/v1\/users\/[^/]+$/.test(url.pathname)) {
      const login = decodeURIComponent(url.pathname.slice('/api/v1/users/'.length));
      if (!users.has(login)) return Response.json({ errorCode: 'not found' }, { status: 404 });
      return Response.json(users.get(login));
    }
    if (method === 'GET' && /\/groups$/.test(url.pathname)) {
      const id = decodeURIComponent(url.pathname.split('/')[4]);
      const user = [...users.values()].find((entry) => entry.id === id);
      return Response.json(user?.groups?.includes('00g-contractors')
        ? [{ id: '00g-contractors' }] : []);
    }
    if (method === 'POST' && url.pathname === '/api/v1/users') {
      if (body?.profile?.login) {
        const login = body.profile.login;
        users.set(login, { id: 'okta-user-1', status: 'PROVISIONED', groups: [] });
        return Response.json({ id: 'okta-user-1', status: 'PROVISIONED' }, { status: 201 });
      }
    }
    if (method === 'PUT' && /\/groups\/[^/]+\/users\//.test(url.pathname)) {
      const userId = decodeURIComponent(url.pathname.split('/').pop());
      const user = [...users.values()].find((entry) => entry.id === userId);
      if (user) user.groups = ['00g-contractors'];
      return new Response(null, { status: 204 });
    }
    if (method === 'DELETE' && /\/groups\/[^/]+\/users\//.test(url.pathname)) {
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && /\/lifecycle\/deactivate$/.test(url.pathname)) {
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };
  const okta = await setupContractor(t, { okta: true, outboundService });

  // Stop before the first mutating request: no mutation is sent and result is unreachable.
  {
    const pathPlan = await okta.plan();
    calls.length = 0;
    hook = async ({ method }) => {
      if (method === 'GET' && calls.length === 1) await insertStopDirect(okta.s, 'identity', '', true);
    };
    const response = await okta.contract(pathPlan.path, pathPlan.job.version, 'execute');
    assert.equal(response.status, 200, await response.clone().text());
    const job = await okta.s.db.prepare(
      'SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?',
    ).bind(pathPlan.ticketId).first();
    assert.equal(job.status, 'check');
    assert.equal(job.result, 'unreachable');
    assert.equal(calls.some((entry) => entry.method === 'POST' || entry.method === 'PUT'), false);
    const detail = await okta.s.db.prepare(
      "SELECT detail FROM operations WHERE action='contract.work' AND target_id=? ORDER BY rowid DESC LIMIT 1",
    ).bind(pathPlan.path.split('/')[1]).first('detail');
    assert.equal(JSON.parse(detail).stopped, true);
    hook = null;
    await setStop(okta.s, okta.admin, 'identity', '', false);
    const reconciled = await okta.contract(pathPlan.path, job.version, 'reconcile');
    assert.equal(reconciled.status, 200, await reconciled.clone().text());
  }

  // Stop after a mutating request was sent: no follow-up request, result is unknown.
  {
    users.clear();
    const pathPlan = await okta.plan();
    calls.length = 0;
    hook = async ({ method, path }) => {
      if (method === 'POST' && path === '/api/v1/users') await insertStopDirect(okta.s, 'identity', '', true);
    };
    const response = await okta.contract(pathPlan.path, pathPlan.job.version, 'execute');
    assert.equal(response.status, 200, await response.clone().text());
    const job = await okta.s.db.prepare(
      'SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?',
    ).bind(pathPlan.ticketId).first();
    assert.equal(job.status, 'check');
    assert.equal(job.result, 'unknown');
    assert.equal(calls.filter((entry) => entry.method === 'POST' && entry.path === '/api/v1/users').length, 1);
    assert.equal(calls.some((entry) => entry.method === 'PUT'), false);
    const detail = await okta.s.db.prepare(
      "SELECT detail FROM operations WHERE action='contract.work' AND target_id=? ORDER BY rowid DESC LIMIT 1",
    ).bind(pathPlan.path.split('/')[1]).first('detail');
    assert.equal(JSON.parse(detail).stopped, true);
    hook = null;
    await setStop(okta.s, okta.admin, 'identity', '', false);
    const reconciled = await okta.contract(pathPlan.path, job.version, 'reconcile');
    assert.equal(reconciled.status, 200, await reconciled.clone().text());
  }

  // A hung response keeps the run waiting, while the stop request succeeds immediately.
  {
    users.clear();
    const pathPlan = await okta.plan();
    calls.length = 0;
    hook = async ({ method, path }) => {
      if (method === 'POST' && path === '/api/v1/users') {
        await new Promise((resolve) => { releaseHang = resolve; });
      }
    };
    const runPromise = okta.contract(pathPlan.path, pathPlan.job.version, 'execute');
    for (let i = 0; i < 300; i += 1) {
      if (calls.some((entry) => entry.method === 'POST')) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(calls.some((entry) => entry.method === 'POST'));
    let settled = false;
    runPromise.then(() => { settled = true; });
    const started = Date.now();
    const stop = await setStop(okta.s, okta.admin, 'identity', '', true);
    assert.equal(stop.status, 200);
    assert.ok(Date.now() - started < 1500, 'stop PUT should not wait for the hung response');
    assert.equal(settled, false);
    releaseHang();
    const response = await runPromise;
    assert.equal(response.status, 200, await response.clone().text());
    const job = await okta.s.db.prepare(
      'SELECT status,result FROM surf_contract_jobs WHERE ticket_id=?',
    ).bind(pathPlan.ticketId).first();
    assert.equal(job.status, 'check');
    assert.equal(job.result, 'unknown');
    assert.equal(calls.some((entry) => entry.method === 'PUT'), false);
    hook = null;
    await setStop(okta.s, okta.admin, 'identity', '', false);
  }

  // A stop that was already resumed still ends the run that was under way.
  {
    users.clear();
    const pathPlan = await okta.plan();
    calls.length = 0;
    hook = async ({ method, path }) => {
      if (method === 'POST' && path === '/api/v1/users') {
        await insertStopDirect(okta.s, 'identity', '', true);
        await insertStopDirect(okta.s, 'identity', '', false);
      }
    };
    const response = await okta.contract(pathPlan.path, pathPlan.job.version, 'execute');
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal(calls.some((entry) => entry.method === 'PUT'), false);
    assert.deepEqual({ ...await okta.s.db.prepare('SELECT status,result FROM surf_contract_jobs WHERE ticket_id=?')
      .bind(pathPlan.ticketId).first() }, { status: 'check', result: 'unknown' });
  }

  // A stop while the last confirmation is read leaves the job for a person.
  {
    users.clear();
    const pathPlan = await okta.plan();
    calls.length = 0;
    hook = async ({ method, path }) => {
      if (method === 'GET' && path.endsWith('/groups') && calls.some((entry) => entry.method === 'PUT')) {
        await insertStopDirect(okta.s, 'identity', '', true);
      }
    };
    const response = await okta.contract(pathPlan.path, pathPlan.job.version, 'execute');
    assert.equal(response.status, 200, await response.clone().text());
    const job = await okta.s.db.prepare('SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?')
      .bind(pathPlan.ticketId).first();
    assert.deepEqual([job.status, job.result], ['check', 'unknown']);
    const detail = await okta.s.db.prepare(
      "SELECT detail FROM operations WHERE action='contract.work' AND target_id=? ORDER BY rowid DESC LIMIT 1",
    ).bind(pathPlan.ticketId).first('detail');
    assert.equal(JSON.parse(detail).stopped, true);
    hook = null;
    await insertStopDirect(okta.s, 'identity', '', false);
    assert.equal((await okta.contract(pathPlan.path, job.version, 'reconcile')).status, 200);
    assert.equal(await okta.s.db.prepare('SELECT status FROM surf_contract_jobs WHERE ticket_id=?')
      .bind(pathPlan.ticketId).first('status'), 'verified');
  }

  // A stop between the two steps of disabling an account skips the second step.
  {
    users.clear();
    users.set('employee-123@contractors.example.test', {
      id: 'okta-user-1', status: 'ACTIVE', groups: ['00g-contractors'],
    });
    const disablePlan = await okta.plan({
      itemId: 'contract-end', revision: 1,
      answers: { subject: 'Synthetic', end: '2028-05-01', target: 'employee-123', reason: 'End' },
    });
    calls.length = 0;
    hook = async ({ method }) => {
      if (method === 'DELETE') await insertStopDirect(okta.s, 'identity', '', true);
    };
    const response = await okta.contract(disablePlan.path, disablePlan.job.version, 'execute');
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(calls.filter((entry) => entry.method !== 'GET').map((entry) => entry.method), ['DELETE']);
    assert.equal(calls.at(-1).method, 'DELETE');
    const job = await okta.s.db.prepare(
      'SELECT status,result FROM surf_contract_jobs WHERE ticket_id=?',
    ).bind(disablePlan.ticketId).first();
    assert.deepEqual({ ...job }, { status: 'check', result: 'unknown' });
    hook = null;
  }
});

test('a stop after the first check keeps simulated identity work from being saved', async (t) => {
  const mock = await setupContractor(t);
  const { ticketId, job } = await mock.plan();
  const { runContract } = await sourceModule('src/contractor-work.ts');
  const actor = await mock.s.db.prepare(
    "SELECT id,role,name,department,authz_version FROM users WHERE id='platform-agent'").first();
  const session = await mock.s.db.prepare(
    "SELECT token FROM local_sessions WHERE user_id='platform-agent' ORDER BY expires_at DESC LIMIT 1").first('token');
  const company = await mock.s.db.prepare('SELECT company,run FROM surf_company WHERE singleton=1').first();
  const run = (db) => runContract({
    db, actor, session, correlation: randomUUID(),
    company: { id: company.company, run: company.run, contractorDemo: true },
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ version: job.version, mode: 'execute', fault: 'none', reason: '' }),
    }),
  }, ticketId);
  let stopped = false;
  await assert.rejects(run(proxyDb(mock.s, async (type, sql) => {
    if (type === 'batch' && !stopped && sql.includes('INSERT INTO operations')) {
      stopped = true;
      await insertStopDirect(mock.s, 'identity', '', true);
    }
  })), (error) => error.status === 409 && error.code === 'EXTERNAL_STOPPED');
  assert.equal(stopped, true);
  assert.equal(await mock.s.count('surf_mock_accounts'), 0);
  assert.equal(await mock.s.db.prepare('SELECT status FROM surf_contract_jobs WHERE ticket_id=?')
    .bind(ticketId).first('status'), 'ready');
  await insertStopDirect(mock.s, 'identity', '', false);
  assert.equal((await run(mock.s.db)).status, 200);
  assert.equal(await mock.s.count('surf_mock_accounts'), 1);
});

test('a stop just before the result of Okta work is saved, or during a mismatch, leaves it for a person', async (t) => {
  const okta = await setupContractor(t, { okta: true, outboundService: async () => new Response(null, { status: 500 }) });
  const { ticketId, job } = await okta.plan();
  const { runContract } = await sourceModule('src/contractor-work.ts');
  const read = (sql, ...args) => okta.s.db.prepare(sql).bind(...args).first();
  const actor = await read("SELECT id,role,name,department,authz_version FROM users WHERE id='platform-agent'");
  const session = (await read(
    "SELECT token FROM local_sessions WHERE user_id='platform-agent' ORDER BY expires_at DESC LIMIT 1")).token;
  const bound = await read('SELECT company,run FROM surf_company WHERE singleton=1');
  const run = (db, version, mode) => runContract({
    db, actor, session, correlation: randomUUID(),
    company: { id: bound.company, run: bound.run, oktaProvisioning: okta.config.oktaProvisioning },
    request: new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ version, mode, fault: 'none', reason: '' }),
    }),
  }, ticketId);
  const expectStopped = async (result) => {
    const row = await read('SELECT status,result,version FROM surf_contract_jobs WHERE ticket_id=?', ticketId);
    assert.deepEqual([row.status, row.result], ['check', result]);
    const { detail } = await read(
      "SELECT detail FROM operations WHERE action='contract.work' AND target_id=? ORDER BY rowid DESC LIMIT 1", ticketId);
    assert.equal(JSON.parse(detail).stopped, true);
    assert.equal(await okta.s.count('surf_contract_locks'), 0);
    await insertStopDirect(okta.s, 'identity', '', false);
    return row.version;
  };
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  // The account already matches, so nothing is changed on the other side.
  const matching = async (url) => Response.json(String(url).endsWith('/groups')
    ? [{ id: '00g-contractors' }] : { id: 'okta-user-1', status: 'ACTIVE' });
  globalThis.fetch = matching;
  let stopped = false;
  assert.equal((await run(proxyDb(okta.s, async (type, sql) => {
    if (type === 'batch' && !stopped && sql.includes('INSERT INTO surf_contract_attempts')) {
      stopped = true;
      await insertStopDirect(okta.s, 'identity', '', true);
    }
  }), job.version, 'execute')).status, 200);
  assert.equal(stopped, true);
  let version = await expectStopped('unreachable');

  globalThis.fetch = async () => {
    await insertStopDirect(okta.s, 'identity', '', true);
    return Response.json({ errorCode: 'not found' }, { status: 404 });
  };
  assert.equal((await run(okta.s.db, version, 'reconcile')).status, 200);
  version = await expectStopped('unreachable');

  globalThis.fetch = matching;
  assert.equal((await run(okta.s.db, version, 'reconcile')).status, 200);
  assert.equal((await read('SELECT status FROM surf_contract_jobs WHERE ticket_id=?', ticketId)).status, 'verified');
});

test('an administrator who became a read-only auditor meanwhile cannot save a stop', async (t) => {
  const s = await openSite(t, 'alpha');
  const admin = await s.login('admin');
  await s.db.prepare("UPDATE users SET role='admin' WHERE id='platform-agent'").run();
  await s.login('platform-agent');
  const { governanceRoute } = await sourceModule('src/governance.ts');
  const read = (sql) => s.db.prepare(sql).first();
  const actor = await read("SELECT id,role,name,department,authz_version FROM users WHERE id='platform-agent'");
  const session = (await read("SELECT token FROM local_sessions WHERE user_id='platform-agent' ORDER BY expires_at DESC LIMIT 1")).token;
  const url = new URL('http://localhost/api/v1/governance/external-stops');
  const put = (db) => governanceRoute({
    db, actor, session, correlation: randomUUID(),
    request: new Request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ version: 0, kind: 'email', target: '', stopped: true }),
    }),
  }, url);
  // A grant revoked while the state is read no longer allows the answer.
  await ok(await s.call('governance/auditors', admin, { userId: 'agent', reason: 'Revoked during a read' }));
  const agentActor = await read("SELECT id,role,name,department,authz_version FROM users WHERE id='agent'");
  let revoked = false;
  await assert.rejects(Promise.resolve(governanceRoute({
    db: proxyDb(s, async (type, sql) => {
      if (type === 'batch' && !revoked && sql.includes('FROM external_stops')) {
        revoked = true;
        const response = await s.call('governance/auditors/agent/revoke', admin, { reason: 'Ended' });
        assert.ok(response.ok, await response.clone().text());
      }
    }),
    actor: agentActor, session, correlation: randomUUID(), request: new Request(url),
  }, url)), (error) => error.status === 403);
  assert.equal(revoked, true);

  let granted = false;
  await assert.rejects(Promise.resolve(put(proxyDb(s, async (type, sql) => {
    if (type === 'batch' && !granted && sql.includes('INSERT INTO external_stops')) {
      granted = true;
      assert.equal((await s.call('governance/auditors', admin, {
        userId: 'platform-agent', reason: 'Granted during the change',
      })).status, 201);
    }
  }))), (error) => error.status === 403 && error.code === 'AUDITOR_READ_ONLY');
  assert.equal(granted, true);
  assert.equal(await s.count('external_stops'), 0);
});

test('an auditor with a limited log range sees the state but not who changed it outside the range', async (t) => {
  const s = await openSite(t, 'alpha');
  const admin = await s.login('admin');
  assert.equal((await setStop(s, admin, 'email', '', true)).status, 200);
  assert.equal((await s.call('governance/auditors', admin, {
    userId: 'platform-agent', reason: 'Limited range',
    logFrom: '2020-01-01T00:00:00.000Z', logTo: '2020-02-01T00:00:00.000Z',
  })).status, 201);
  const seen = await stopState(s, await s.login('platform-agent'));
  const email = seen.items.find((item) => item.kind === 'email');
  assert.deepEqual([email.stopped, email.version, email.changedAt, email.changedBy], [true, 1, null, null]);
  assert.deepEqual(seen.history, []);
  assert.equal((await stopState(s, admin)).history.length, 1);
});

test('an existing database gets the stop table and its retention kind without losing settings', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-stops-upgrade-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const old = join(dir, 'old-migrations');
  await mkdir(old);
  for (const file of await readdir(join(root, 'migrations'))) {
    if (/^\d+_.+\.sql$/.test(file) && file < '0078') await copyFile(join(root, 'migrations', file), join(old, file));
  }
  const persist = join(dir, 'db');
  const settings = async (app) => JSON.parse(await app.db.prepare(
    "SELECT tables_json FROM governance_retention_policies WHERE id='settings'").first('tables_json'));
  let app = await start({ persist, migrationsDir: old, environment: 'development' });
  let before;
  try {
    before = await settings(app);
    assert.equal(before.includes('external_stops'), false);
  } finally { await app.mf.dispose(); }
  // Only the migration under test: later ones change the same list again.
  const added = (await readdir(join(root, 'migrations'))).find((file) => file.startsWith('0078_'));
  await copyFile(join(root, 'migrations', added), join(old, added));
  app = await start({ persist, migrationsDir: old, environment: 'development' });
  try {
    assert.deepEqual(await settings(app), [...before, 'external_stops']);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM external_stops').first('n'), 0);
  } finally { await app.mf.dispose(); }
});

async function insertDeliveryMessage(app, ticketId, channel, suffix, { recipient = 'requester', status = 'pending', attempts = 0 } = {}) {
  const eventId = 'stop-event:' + suffix + ':' + randomUUID();
  const messageId = randomUUID();
  const now = new Date().toISOString();
  const address = await app.db.prepare(
    `SELECT address FROM ${await app.db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type='view' AND name='surf_destinations'",
    ).first('1') ? 'surf_destinations' : 'delivery_destinations'} WHERE user_id=? AND channel=? AND active=1`,
  ).bind(recipient, channel).first('address');
  assert.ok(address, channel);
  await app.db.batch([
    app.db.prepare(`INSERT INTO delivery_events
      (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?, 'requester','{}',?,?)`)
      .bind(eventId, ticketId, eventId, now),
    app.db.prepare(`INSERT INTO delivery_event_dispatches
      (event_id,dispatched_at,message_count,consumer_id) VALUES (?,?,0,'test')`)
      .bind(eventId, now),
    app.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
       target_label,dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?, 'ticket', ?, 'label', ?, ?, ?, ?, ?, ?)`)
      .bind(messageId, eventId, channel, recipient, recipient, address, 'subject', 'body',
        ticketId, 'stop:' + messageId, status, attempts, now, now, now),
  ]);
  return { eventId, messageId };
}

test('notification stops skip stopped channels, fill the limit with other channels, and restore waiting without attempts', async (t) => {
  const key = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 3_600_000;
  const s = await openSite(t, 'alpha', { scheduler: { keys: [{ digest: digest('alpha', key), expiresAt }] } });
  const admin = await s.login('admin');
  const requester = await s.login('requester');
  const agent = await s.login('agent');
  const { ticket } = await ok(await s.call('tickets', requester, {
    title: 'Delivery stop', description: 'Synthetic delivery', category: 'other', impact: 2, urgency: 2,
  }));
  await ok(await s.call('tickets/' + ticket.id + '/accept', agent, {}));
  const now = new Date().toISOString();
  await s.db.prepare(`INSERT OR IGNORE INTO delivery_event_dispatches
    (event_id,dispatched_at,message_count,consumer_id)
    SELECT id,?,0,'test' FROM delivery_events WHERE aggregate_id=?`).bind(now, ticket.id).run();

  const email1 = await insertDeliveryMessage(s, ticket.id, 'email', 'e1');
  const slack1 = await insertDeliveryMessage(s, ticket.id, 'slack', 's1');
  const teams1 = await insertDeliveryMessage(s, ticket.id, 'teams', 't1');
  const email2 = await insertDeliveryMessage(s, ticket.id, 'email', 'e2');
  assert.equal((await setStop(s, admin, 'email', '', true)).status, 200);

  // The automatic scheduled endpoint and the manual endpoint both leave email waiting.
  const scheduledResponse = await fetch(s.origin + '/api/v1/scheduled/deliveries', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + key, 'x-surf-runner-company': 'alpha',
      'content-type': 'application/json', 'idempotency-key': randomUUID(),
    },
    body: JSON.stringify({ limit: 100 }),
  });
  assert.equal(scheduledResponse.status, 200, await scheduledResponse.clone().text());
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(email1.messageId).first('status')), 'pending');
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(slack1.messageId).first('status')), 'delivered');
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(teams1.messageId).first('status')), 'delivered');
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(email2.messageId).first('status')), 'pending');

  const manual = await ok(await s.call('deliveries/process', admin, { limit: 100 }));
  assert.equal(manual.notifications.delivered, 0);
  assert.equal(await s.count('delivery_attempts', 'message_id=?', email1.messageId), 0);

  // Stopped channels do not consume a small limit; the other channel is still processed.
  const slack2 = await insertDeliveryMessage(s, ticket.id, 'slack', 's2');
  const teams2 = await insertDeliveryMessage(s, ticket.id, 'teams', 't2');
  assert.equal((await setStop(s, admin, 'slack', '', true)).status, 200);
  const limited = await ok(await s.call('deliveries/process', admin, { limit: 1 }));
  assert.ok(limited.notifications.delivered >= 1);
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(slack2.messageId).first('status')), 'pending');
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(teams2.messageId).first('status')), 'delivered');

  // Manual retry and event retry only requeue; stopped channels still do not deliver.
  const failed = await insertDeliveryMessage(s, ticket.id, 'slack', 's-failed', { status: 'failed', attempts: 1 });
  const retry = await s.call('deliveries/' + failed.messageId + '/retry', admin, {});
  assert.equal(retry.status, 200, await retry.clone().text());
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(failed.messageId).first('status')), 'pending');
  const failedEvent = await insertDeliveryMessage(s, ticket.id, 'slack', 's-event-failed', { status: 'failed', attempts: 1 });
  const eventRetry = await s.call('deliveries/events/' + failedEvent.eventId + '/retry', admin, {});
  assert.equal(eventRetry.status, 200, await eventRetry.clone().text());
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(failedEvent.messageId).first('status')), 'pending');
  await ok(await s.call('deliveries/process', admin, { limit: 100 }));
  for (const [id, attempts] of [
    [email1.messageId, 0], [email2.messageId, 0], [slack2.messageId, 0],
    [failed.messageId, 1], [failedEvent.messageId, 1],
  ]) {
    const row = await s.db.prepare('SELECT status,attempts FROM delivery_messages WHERE id=?').bind(id).first();
    assert.equal(row.status, 'pending', id);
    assert.equal(row.attempts, attempts, id);
  }
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(slack1.messageId).first('status')), 'delivered');
  assert.equal(await s.count('delivery_attempts', 'message_id=?', email1.messageId), 0);

  // Resume email; slack remains stopped and is not sent.
  assert.equal((await setStop(s, admin, 'email', '', false)).status, 200);
  await ok(await s.call('deliveries/process', admin, { limit: 100 }));
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(email1.messageId).first('status')), 'delivered');
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(email2.messageId).first('status')), 'delivered');
  assert.equal((await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(slack2.messageId).first('status')), 'pending');

  // The stop right before transport restores the waiting row without adding attempts.
  const { processDeliveryMessages } = await sourceModule('src/delivery.ts');
  const racing = await insertDeliveryMessage(s, ticket.id, 'teams', 'race');
  let stopped = false;
  let transportCalls = 0;
  const db = proxyDb(s, async (type, sql) => {
    if (type === 'first' && !stopped && sql.includes('SELECT 1 AS ok FROM delivery_messages')) {
      stopped = true;
      await insertStopDirect(s, 'teams', '', true);
    }
  });
  const raceResult = await processDeliveryMessages(db, {
    limit: 100,
    transport: async () => { transportCalls += 1; return {}; },
  });
  assert.equal(transportCalls, 0);
  assert.equal(raceResult.delivered, 0);
  assert.equal(raceResult.retried, 0);
  assert.equal(raceResult.failed, 0);
  const raceRow = await s.db.prepare(
    'SELECT status,attempts,lease_owner,lease_until FROM delivery_messages WHERE id=?',
  ).bind(racing.messageId).first();
  assert.deepEqual(raceRow, { status: 'pending', attempts: 0, lease_owner: null, lease_until: null });
  assert.equal(await s.count('delivery_sink', 'message_id=?', racing.messageId), 0);
  assert.equal(await s.count('delivery_attempts', 'message_id=?', racing.messageId), 0);

  // A stop just before the final write is also kept out by the write itself.
  await insertStopDirect(s, 'teams', '', false);
  let late = false;
  const lateDb = proxyDb(s, async (type, sql) => {
    if (type === 'batch-done' && late) await insertStopDirect(s, 'teams', '', false);
    if (type === 'batch' && !late && sql.includes('INTO delivery_sink')) {
      late = true;
      await insertStopDirect(s, 'teams', '', true);
    }
  });
  const lateResult = await processDeliveryMessages(lateDb, { limit: 100 });
  assert.equal(late, true);
  assert.deepEqual([lateResult.delivered, lateResult.retried, lateResult.failed, lateResult.suppressed], [0, 0, 0, 0]);
  assert.deepEqual(await s.db.prepare(
    'SELECT status,attempts,lease_owner,lease_until FROM delivery_messages WHERE id=?',
  ).bind(racing.messageId).first(), { status: 'pending', attempts: 0, lease_owner: null, lease_until: null });
  assert.equal(await s.count('delivery_sink', 'message_id=?', racing.messageId), 0);
});

test('governance external stops enforces roles, versions, idempotency and append-only audit history', async (t) => {
  const c = externalClient('alpha', 'desk', ['incident.read']);
  const sum = reportClient('alpha', 'sum-a');
  const s = await openSite(t, 'alpha', {
    caseClients: [c.config],
    reportClients: [sum.config],
    approvers: ['manager'],
  });
  const [admin, requester, agent, approver] = await Promise.all(
    ['admin', 'requester', 'agent', 'manager'].map(s.login),
  );
  let auditor = await s.login('platform-agent');
  assert.equal((await s.call('governance/auditors', admin, {
    userId: 'platform-agent', reason: 'stops audit',
  })).status, 201);
  auditor = await s.login('platform-agent');

  const initial = await stopState(s, admin);
  assert.deepEqual(initial.items.map((item) => [item.kind, item.target]).sort(), [
    ['case', 'desk'], ['email', ''], ['identity', ''], ['return', ''],
    ['slack', ''], ['summary', 'sum-a'], ['teams', ''],
  ].sort());
  for (const item of initial.items) {
    assert.equal(item.configured, true);
    assert.equal(item.stopped, false);
    assert.equal(item.version, 0);
    assert.equal(item.changedAt, null);
    assert.equal(item.changedBy, null);
  }
  assert.equal(JSON.stringify(initial).includes(c.key), false);
  assert.equal(JSON.stringify(initial).includes(c.config.grant.digest), false);

  // Company-less environments offer only the four fixed kinds.
  const bare = await openBare(t);
  const bareAdmin = await bare.login('admin');
  const bareState = await stopState(bare, bareAdmin);
  assert.deepEqual(bareState.items.map((item) => item.kind), ['identity', 'email', 'slack', 'teams']);

  // Administrators only; auditors may read but not write.
  for (const cookie of [requester, agent, approver, auditor]) {
    const denied = await s.call('governance/external-stops', cookie, {
      version: 0, kind: 'email', target: '', stopped: true,
    }, 'PUT');
    assert.equal(denied.status, 403);
  }
  const auditorRead = await stopState(s, auditor);
  assert.equal(auditorRead.can_edit, false);
  assert.equal(auditorRead.read_only, true);
  const missingTarget = await setStop(s, admin, 'case', 'no-such-client', true);
  assert.ok([400, 404].includes(missingTarget.status));
  const malformed = await s.call('governance/external-stops', admin, {
    version: 0, kind: 'case', target: '', stopped: true,
  }, 'PUT');
  assert.equal(malformed.status, 400);
  const unknownKind = await s.call('governance/external-stops', admin, {
    version: 0, kind: 'other', target: '', stopped: true,
  }, 'PUT');
  assert.equal(unknownKind.status, 400);
  const nonEmptyGlobal = await s.call('governance/external-stops', admin, {
    version: 0, kind: 'return', target: 'x', stopped: true,
  }, 'PUT');
  assert.equal(nonEmptyGlobal.status, 400);

  const operation = crypto.randomUUID();
  const stop = await setStop(s, admin, 'email', '', true, { operation });
  assert.equal(stop.status, 200, await stop.clone().text());
  const stopped = await stop.clone().json();
  assert.equal(stopped.item.stopped, true);
  assert.equal(stopped.item.version, 1);
  assert.ok(stopped.item.changedAt);
  assert.equal(stopped.item.changedBy, '高橋 蓮');
  assert.equal((await setStop(s, admin, 'email', '', true)).status, 409);
  assert.equal((await setStop(s, admin, 'email', '', false, { version: 0 })).status, 409);
  const replay = await setStop(s, admin, 'email', '', true, { operation, version: 0 });
  assert.equal(replay.status, 200, await replay.clone().text());
  assert.equal((await replay.json()).replay, true);
  assert.equal((await stopState(s, admin)).items.find((item) => item.kind === 'email').version, 1);
  const changedReplay = await setStop(s, admin, 'email', '', false, { operation, version: 1 });
  assert.equal(changedReplay.status, 409);
  const resume = await setStop(s, admin, 'email', '', false, { version: 1 });
  assert.equal(resume.status, 200, await resume.clone().text());

  const stateAfter = await stopState(s, admin);
  assert.equal(stateAfter.items.find((item) => item.kind === 'email').version, 2);
  const auditRows = (await s.db.prepare(
    `SELECT action,detail,actor_id,occurred_at FROM operations
      WHERE action IN ('external.stop','external.resume') ORDER BY rowid`,
  ).all()).results;
  assert.equal(auditRows.length, 2);
  assert.equal(auditRows[0].action, 'external.stop');
  assert.equal(auditRows[1].action, 'external.resume');
  for (const row of auditRows) {
    assert.equal(row.actor_id, 'admin');
    assert.ok(row.occurred_at);
    assert.equal(JSON.parse(row.detail).kind, 'email');
    assert.equal(JSON.parse(row.detail).target, '');
  }
  assert.equal(stateAfter.history.length, 2);
  assert.equal(stateAfter.history[0].stopped, false);
  assert.equal(stateAfter.history[1].stopped, true);
  assert.equal(stateAfter.history[0].by, '高橋 蓮');
  await assert.rejects(s.db.prepare("UPDATE external_stops SET stopped=1 WHERE kind='email'").run(), /Immutable/);
  await assert.rejects(s.db.prepare("DELETE FROM external_stops WHERE kind='email'").run(), /Permanent/);

  // A destination removed from configuration but still stopped is shown with configured:false.
  await insertStopDirect(s, 'case', 'retired', true);
  const withRemoved = await stopState(s, admin);
  const removed = withRemoved.items.find((item) => item.kind === 'case' && item.target === 'retired');
  assert.equal(removed.configured, false);
  assert.equal(removed.stopped, true);
});

test('ordinary ticket, reply and approval work continues while external returns and sends are stopped', async (t) => {
  const c = externalClient('alpha', 'desk', ['incident.read']);
  const s = await openSite(t, 'alpha', { caseClients: [c.config], approvers: ['manager'] });
  const [admin, requester, agent, approver] = await Promise.all(
    ['admin', 'requester', 'agent', 'manager'].map(s.login),
  );
  assert.equal((await setStop(s, admin, 'return', '', true)).status, 200);
  assert.equal((await setStop(s, admin, 'email', '', true)).status, 200);
  assert.equal((await setStop(s, admin, 'slack', '', true)).status, 200);
  assert.equal((await setStop(s, admin, 'teams', '', true)).status, 200);
  assert.equal((await setStop(s, admin, 'identity', '', true)).status, 200);

  const created = await ok(await s.call('tickets', requester, {
    title: 'Work continues', description: 'Ordinary work', category: 'other', impact: 2, urgency: 2,
  }));
  const ticketId = created.targetId;
  assert.equal((await s.call('tickets/' + ticketId + '/accept', agent, {})).status, 200);
  assert.equal((await s.call('tickets/' + ticketId + '/replies', agent, {
    body: 'Still working', visibility: 'public',
  })).status, 201);
  const { ticket } = await ok(await s.call('tickets/' + ticketId, agent));
  assert.equal((await s.call('tickets/' + ticketId, agent, {
    version: ticket.version, status: 'pending', category: ticket.category, impact: ticket.impact,
    urgency: ticket.urgency, groupId: ticket.group_id, assigneeId: ticket.assignee_id, tags: ticket.tags ?? '',
  }, 'PATCH')).status, 200);

  const request = await ok(await s.call('requests', requester, {
    itemId: 'pc-loan', revision: 1,
    answers: { model: 'Windows ノート', startDate: '2028-01-10', pickup: '東京本社', reason: 'work' },
  }));
  const path = 'requests/' + request.targetId;
  assert.equal((await s.call(path + '/decision', approver, { version: 1, decision: 'approve' })).status, 200);
});

function collectOutbound(source, file) {
  const parsed = parseSync(file, source, { lang: 'ts', sourceType: 'module' });
  assert.equal(parsed.errors.length, 0, file);
  const entries = [];
  const fetchParamNames = new Set();
  const walk = (node, parent = null) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) walk(child, parent); return; }
    if (typeof node.type !== 'string') return;
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression'
      || node.type === 'ArrowFunctionExpression') {
      for (const param of node.params ?? []) {
        if (param.type !== 'Identifier') continue;
        if (param.typeAnnotation?.typeAnnotation?.type === 'TSTypeQuery'
          && param.typeAnnotation.typeAnnotation.exprName?.name === 'fetch') fetchParamNames.add(param.name);
        if (param.type === 'AssignmentPattern' && param.left?.type === 'Identifier'
          && param.right?.type === 'Identifier' && param.right.name === 'fetch') fetchParamNames.add(param.left.name);
      }
    }
    if (node.type === 'CallExpression') {
      const callee = node.callee;
      if (callee?.type === 'Identifier' && callee.name === 'fetch') {
        entries.push({ file, line: lineOf(source, node.start), kind: 'fetch' });
      } else if (callee?.type === 'Identifier' && fetchParamNames.has(callee.name)) {
        entries.push({ file, line: lineOf(source, node.start), kind: 'outbound' });
      } else if (callee?.type === 'MemberExpression' && !callee.computed
        && callee.property?.name === 'fetch') {
        entries.push({ file, line: lineOf(source, node.start), kind: 'service' });
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
      walk(node[key], node);
    }
  };
  walk(parsed.program);
  return entries;
}

function lineOf(source, offset) {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

test('the source outbound communication inventory matches the allowed list and fails on an added fetch', async () => {
  const srcRoot = join(root, 'src');
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) files.push(full);
    }
  };
  await walk(srcRoot);
  const allowed = [
    { file: 'src/assist-provider.ts', kind: 'outbound', stop: 'assist' },
    { file: 'src/contractor-provider.ts', kind: 'fetch', stop: 'identity' },
    { file: 'src/index.ts', kind: 'service', stop: 'excluded: internal asset bindings' },
    { file: 'src/oidc.ts', kind: 'fetch', stop: 'excluded: login' },
    { file: 'src/policy-vectors.ts', kind: 'service', stop: 'excluded: local embeddings binding' },
  ];
  const found = [];
  for (const full of files) {
    const relativeFile = relative(root, full).replaceAll('\\', '/');
    const source = await readFile(full, 'utf8');
    for (const entry of collectOutbound(source, relativeFile)) found.push(entry);
  }
  const countBy = (list) => {
    const map = new Map();
    for (const item of list) {
      const key = item.file + ':' + item.kind;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  };
  const actual = countBy(found);
  const expected = new Map([
    ['src/assist-provider.ts:outbound', 1],
    ['src/contractor-provider.ts:fetch', 2],
    ['src/index.ts:service', 2],
    ['src/oidc.ts:fetch', 2],
    ['src/policy-vectors.ts:service', 1],
  ]);
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [key, count] of expected) assert.equal(actual.get(key), count, key);
  for (const entry of allowed) assert.ok(expected.has(entry.file + ':' + entry.kind), entry.file);
  // A new communication site is rejected.
  const sample = await readFile(join(root, 'src/external-stops.ts'), 'utf8');
  const added = collectOutbound(sample + "\nexport const sampleCall = () => fetch('https://example.invalid/');\n",
    'src/external-stops.ts');
  assert.ok(added.some((entry) => entry.kind === 'fetch'));
  const addedService = collectOutbound(sample + '\nexport const sampleFetch = (svc: Fetcher) => svc.fetch("/x");\n',
    'src/external-stops.ts');
  assert.ok(addedService.some((entry) => entry.kind === 'service'));

  // Every external-key and summary entrypoint is included in the stop coverage list.
  const built = await build({
    entryPoints: [join(root, 'src/entrypoints.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  const { ENTRYPOINTS } = await import('data:text/javascript;base64,' +
    Buffer.from(built.outputFiles[0].text).toString('base64'));
  const entries = ENTRYPOINTS.filter((entry) => entry.auth === 'external-key'
    || entry.path === '/api/v1/external/summary').map((entry) => `${entry.method} ${entry.path}`).sort();
  assert.deepEqual(entries, [
    'GET /api/v1/external/catalog-items/{item}',
    'GET /api/v1/external/incident-proposals',
    'GET /api/v1/external/incident-proposals/{uuid}',
    'GET /api/v1/external/incidents',
    'GET /api/v1/external/incidents/{uuid}',
    'GET /api/v1/external/request-drafts',
    'GET /api/v1/external/request-drafts/{uuid}',
    'GET /api/v1/external/requests',
    'GET /api/v1/external/requests/{uuid}',
    'GET /api/v1/external/summary',
    'POST /api/v1/external/incident-proposals',
    'POST /api/v1/external/request-drafts',
  ]);
});
