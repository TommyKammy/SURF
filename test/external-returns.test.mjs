import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { site, ok, temporary } from './company-helpers.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';
import { companyOptions } from '../local/company.mjs';
import { caseClientsFor, issueCaseClient } from '../local/case-client.mjs';
import { lookup as mcpLookup } from '../local/case-mcp.mjs';
import { client as proposalClient, example as proposalExample, setup as proposalSetup } from './proposal-helpers.mjs';
import { drafts, input as draftInput, answers as draftAnswers, scopes as draftScopes } from './draft-helpers.mjs';

const exec = promisify(execFile);
const digest = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');
const expiresAt = () => Date.now() + 3600000;
const pc = {
  itemId: 'pc-loan', revision: 1,
  answers: { model: 'Windows ノート', startDate: '2028-01-10', pickup: '東京本社', reason: 'private' },
};

function caseClient(company, name, changes = {}, perMinute = 100) {
  const key = 'surf_ext_v1_' + randomBytes(32).toString('hex');
  const grant = {
    company, client: name, source: 'monitor', purpose: 'monitoring', mode: 'machine',
    coverage: 'group', groups: ['helpdesk'], scopes: ['incident.read', 'request.read'],
    enabled: true, expiresAt: expiresAt(), ...changes,
  };
  return {
    key,
    config: { grant, perMinute, keys: [{ digest: digest(company, key), expiresAt: grant.expiresAt }] },
  };
}

function reportClient(company = 'alpha') {
  const token = randomBytes(32).toString('hex');
  return {
    token,
    config: { id: 'report', company, perMinute: 100, expiresAt: expiresAt(), digest: digest(company, token) },
  };
}

async function publishDraftForm(s, admin) {
  const form = additionalForms().find((entry) => entry.itemId === 'trial-laptop');
  const { itemId, ...fields } = form;
  const { draft } = await ok(await s.call('catalog-designer', admin, form));
  await ok(await s.call('catalog-designer/' + itemId + '/publish', admin, {
    draftVersion: draft.version, expectedRevision: 0,
  }));
}

async function fullSite(t, { persist = false, extra = {}, publishDraft = true, company = 'alpha' } = {}) {
  const desk = caseClient(company, 'desk', { purpose: 'monitoring' });
  const limited = caseClient(company, 'limited', { purpose: 'monitoring', scopes: ['incident.read'] }, 1);
  const lookup = caseClient(company, 'lookup', {
    purpose: 'user-support', mode: 'delegated', viewerId: 'requester',
    scopes: ['incident.read', 'request.read'],
  });
  const proposer = caseClient(company, 'proposer', {
    purpose: 'intake', source: 'watch', coverage: 'linked',
    scopes: ['proposal.create', 'proposal.read', 'incident.read'],
  });
  const drafter = caseClient(company, 'drafter', {
    purpose: 'intake', source: 'watch', coverage: 'linked',
    scopes: ['catalog.read', 'draft.create', 'draft.read', 'request.read'],
  });
  const report = reportClient(company);
  const clients = { desk, limited, lookup, proposer, drafter };
  const s = await site(t, company, {
    intake: true,
    proposals: 'open',
    caseClients: Object.values(clients).map((entry) => entry.config),
    requestDrafts: [{
      client: 'drafter', itemId: 'trial-laptop', mode: 'open', fields: ['device', 'delivery', 'start'],
      recipients: [{ ref: 'r-001', userId: 'requester', department: '総務' }],
    }],
    reportClients: [report.config],
    proxies: { agent: ['requester'] },
    ...extra,
  }, persist);
  const [admin, requester, agent] = await Promise.all([
    s.login('admin'), s.login('requester'), s.login('agent'),
  ]);
  if (publishDraft) await publishDraftForm(s, admin);
  return { ...s, admin, requester, agent, clients, desk, limited, lookup, proposer, drafter, report };
}

const call = (s, path, key, method = 'GET', extra = {}) => fetch(s.origin + '/api/v1/external/' + path, {
  method, headers: { authorization: 'Bearer ' + key, ...extra },
});
const callJson = async (s, path, key, method = 'GET') => {
  const response = await call(s, path, key, method);
  return { response, body: await response.json() };
};
async function createAccepted(s, topic = 'network', fields = {}) {
  const { ticket } = await ok(await s.call('tickets', s.requester, {
    title: 'Synthetic case title', description: 'Synthetic case body',
    impact: 2, urgency: 2, intakeVersion: '1', topic, ...fields,
  }));
  await ok(await s.call('tickets/' + ticket.id + '/accept', s.agent, {}));
  return ticket.id;
}
async function createRequest(s) {
  return (await ok(await s.call('requests', s.requester, pc))).targetId;
}
const targets = async (s, correlation) => (await s.db.prepare(
  'SELECT kind,target_id FROM surf_external_targets WHERE correlation_id=? ORDER BY kind,target_id',
).bind(correlation).all()).results.map((row) => row.kind + ':' + row.target_id);
const txRows = (s, table, correlation) =>
  s.db.prepare('SELECT * FROM ' + table + ' WHERE correlation_id=?').bind(correlation).all();
async function oneRow(s, table, correlation) {
  const rows = (await txRows(s, table, correlation)).results;
  assert.equal(rows.length, 1, `${table} rows for ${correlation}: ${rows.length}`);
  return rows[0];
}
const pair = (s, client, cookie) => s.call('case-viewers', cookie, {
  client: client.config.grant.client, action: 'issue',
}).then(ok);

test('returned case IDs match recorded targets for single, paged lists, externalRef, delegated and MCP', async (t) => {
  const s = await fullSite(t);
  const incidentIds = [];
  for (let i = 0; i < 3; i++) incidentIds.push(await createAccepted(s));
  const requestId = await createRequest(s);
  await s.db.prepare("INSERT INTO surf_case_links VALUES('monitor','ref-inc-1','incident',?)")
    .bind(incidentIds[0]).run();
  await s.db.prepare("INSERT INTO surf_case_links VALUES('monitor','ref-req-1','request',?)")
    .bind(requestId).run();
  await s.db.prepare("INSERT INTO surf_case_links VALUES('watch','ref-inc-watch','incident',?)")
    .bind(incidentIds[0]).run();

  // All pages of a list return the exact set recorded in the same batch.
  const collected = [];
  let cursor = null;
  let pages = 0;
  for (;;) {
    const suffix = 'incidents?limit=1' + (cursor ? '&cursor=' + cursor : '');
    const { response, body } = await callJson(s, suffix, s.desk.key);
    assert.equal(response.status, 200);
    const ids = body.items.map((item) => item.id);
    assert.ok(ids.length <= 1);
    collected.push(...ids);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.client_id, 'desk');
    assert.equal(audit.purpose, 'monitoring');
    assert.equal(audit.result, 'OK');
    assert.equal(audit.returned, ids.length);
    assert.equal(audit.operation, 'list');
    assert.deepEqual(await targets(s, body.correlationId), ids.map((id) => 'incident:' + id));
    cursor = body.nextCursor;
    pages++;
    if (!cursor) break;
    assert.ok(pages < 10);
  }
  assert.deepEqual([...collected].sort(), [...incidentIds].sort());

  // Single read.
  {
    const { response, body } = await callJson(s, 'incidents/' + incidentIds[0], s.desk.key);
    assert.equal(response.status, 200);
    assert.equal(body.id, incidentIds[0]);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.operation, 'get');
    assert.equal(audit.purpose, 'monitoring');
    assert.equal(audit.client_id, 'desk');
    assert.equal(audit.viewer_id, null);
    assert.deepEqual(await targets(s, body.correlationId), ['incident:' + incidentIds[0]]);
  }

  // Machine externalRef lookup.
  {
    const { response, body } = await callJson(s, 'incidents?externalRef=ref-inc-1', s.desk.key);
    assert.equal(response.status, 200);
    assert.deepEqual(body.items.map((item) => item.id), [incidentIds[0]]);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.operation, 'list');
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, body.correlationId), ['incident:' + incidentIds[0]]);
  }

  // Delegated viewer single and externalRef count as "get" and keep viewer + purpose.
  const proof = await pair(s, s.lookup, s.requester);
  const delegatedHeaders = { 'x-surf-viewer': proof.token };
  {
    const response = await call(s, 'incidents/' + incidentIds[0], s.lookup.key, 'GET', delegatedHeaders);
    const body = await ok(response);
    assert.equal(body.delegated, true);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.operation, 'get');
    assert.equal(audit.client_id, 'lookup');
    assert.equal(audit.viewer_id, 'requester');
    assert.equal(audit.purpose, 'user-support');
    assert.deepEqual(await targets(s, body.correlationId), ['incident:' + incidentIds[0]]);
  }
  {
    const response = await call(s, 'requests?externalRef=ref-req-1', s.lookup.key, 'GET', delegatedHeaders);
    const body = await ok(response);
    assert.equal(body.delegated, true);
    assert.deepEqual(body.items.map((item) => item.id), [requestId]);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.kind, 'request');
    assert.equal(audit.operation, 'get');
    assert.equal(audit.viewer_id, 'requester');
    assert.equal(audit.purpose, 'user-support');
    assert.deepEqual(await targets(s, body.correlationId), ['request:' + requestId]);
  }

  // MCP lookup goes through the same HTTP endpoints and writes the same targets.
  const cfg = {
    origin: s.origin, company: 'alpha', client: 'lookup', key: s.lookup.key,
    token: proof.token, expiresAt: proof.expiresAt,
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const single = await mcpLookup(cfg, { name: 'get_incident', arguments: { id: incidentIds[0] } }, new AbortController().signal);
    assert.equal(single.isError, undefined);
    assert.equal(single.structuredContent.result, 'found');
    const singleAudit = await oneRow(s, 'surf_case_reads', single.structuredContent.correlationId);
    assert.equal(singleAudit.operation, 'get');
    assert.equal(singleAudit.client_id, 'lookup');
    assert.equal(singleAudit.viewer_id, 'requester');
    assert.equal(singleAudit.purpose, 'user-support');
    assert.deepEqual(await targets(s, single.structuredContent.correlationId),
      ['incident:' + incidentIds[0]]);

    const listed = await mcpLookup(cfg, { name: 'list_incidents', arguments: { limit: 2 } }, new AbortController().signal);
    assert.equal(listed.isError, undefined);
    const listedIds = listed.structuredContent.items.map((item) => item.id);
    assert.equal(listedIds.length, 2);
    const listAudit = await oneRow(s, 'surf_case_reads', listed.structuredContent.correlationId);
    assert.equal(listAudit.operation, 'list');
    assert.equal(listAudit.purpose, 'user-support');
    assert.equal(listAudit.viewer_id, 'requester');
    assert.deepEqual(await targets(s, listed.structuredContent.correlationId),
      listedIds.map((id) => 'incident:' + id).sort());
  } finally {
    console.error = originalError;
  }
});

test('zero rows, 403, 404, 429 and authentication failures keep existing audit rows without targets', async (t) => {
  const s = await fullSite(t);
  const incidentId = await createAccepted(s);
  const beforeTargets = await s.db.prepare('SELECT count(*) n FROM surf_external_targets').first('n');

  // Zero results: cases use OK returned=0; proposal/draft lookups use EMPTY.
  {
    const { response, body } = await callJson(s, 'incidents?status=closed', s.desk.key);
    assert.equal(response.status, 200);
    assert.deepEqual(body.items, []);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.result, 'OK');
    assert.equal(audit.returned, 0);
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const { response, body } = await callJson(s, 'incident-proposals?externalRef=missing-ref', s.proposer.key);
    assert.equal(response.status, 200);
    assert.deepEqual(body.items, []);
    const audit = await oneRow(s, 'surf_proposal_access', body.correlationId);
    assert.equal(audit.result, 'EMPTY');
    assert.equal(audit.client_id, 'proposer');
    assert.equal(audit.purpose, 'intake');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const { response, body } = await callJson(s, 'request-drafts?externalRef=missing-ref', s.drafter.key);
    assert.equal(response.status, 200);
    assert.deepEqual(body.items, []);
    const audit = await oneRow(s, 'surf_draft_access', body.correlationId);
    assert.equal(audit.result, 'EMPTY');
    assert.equal(audit.client_id, 'drafter');
    assert.equal(audit.purpose, 'intake');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }

  // 403 on each family, with the authenticated client's purpose preserved.
  {
    const response = await call(s, 'incidents', s.desk.key, 'POST');
    const body = await response.json();
    assert.equal(response.status, 403);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.result, 'FORBIDDEN');
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const { response, body } = await callJson(s, 'incident-proposals?externalRef=x', s.desk.key);
    assert.equal(response.status, 403);
    const audit = await oneRow(s, 'surf_proposal_access', body.correlationId);
    assert.equal(audit.result, 'FORBIDDEN');
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const { response, body } = await callJson(s, 'request-drafts?externalRef=x', s.desk.key);
    assert.equal(response.status, 403);
    const audit = await oneRow(s, 'surf_draft_access', body.correlationId);
    assert.equal(audit.result, 'FORBIDDEN');
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }

  // 404 on each family.
  {
    const missing = randomUUID();
    const { response, body } = await callJson(s, 'incidents/' + missing, s.desk.key);
    assert.equal(response.status, 404);
    const audit = await oneRow(s, 'surf_case_reads', body.correlationId);
    assert.equal(audit.result, 'NOT_FOUND');
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const missing = randomUUID();
    const { response, body } = await callJson(s, 'incident-proposals/' + missing, s.proposer.key);
    assert.equal(response.status, 404);
    const audit = await oneRow(s, 'surf_proposal_access', body.correlationId);
    assert.equal(audit.result, 'NOT_FOUND');
    assert.equal(audit.purpose, 'intake');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const missing = randomUUID();
    const { response, body } = await callJson(s, 'request-drafts/' + missing, s.drafter.key);
    assert.equal(response.status, 404);
    const audit = await oneRow(s, 'surf_draft_access', body.correlationId);
    assert.equal(audit.result, 'NOT_FOUND');
    assert.equal(audit.purpose, 'intake');
    assert.deepEqual(await targets(s, body.correlationId), []);
  }

  // 429 after one admitted call, with purpose on the limit row and no target.
  {
    const first = await callJson(s, 'incidents', s.limited.key);
    assert.equal(first.response.status, 200);
    const beforeSecond = await s.db.prepare('SELECT count(*) n FROM surf_external_targets').first('n');
    const second = await callJson(s, 'incidents', s.limited.key);
    assert.equal(second.response.status, 429);
    assert.equal(second.response.headers.get('retry-after'), '60');
    const audit = await oneRow(s, 'surf_case_reads', second.body.correlationId);
    assert.equal(audit.result, 'CASE_LIMIT');
    assert.equal(audit.purpose, 'monitoring');
    assert.deepEqual(await targets(s, second.body.correlationId), []);
    assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_external_targets').first('n'), beforeSecond);
  }

  // Authentication failures have no client and therefore NULL purpose.
  for (const [path, table] of [
    ['incidents/' + incidentId, 'surf_case_reads'],
    ['incident-proposals?externalRef=x', 'surf_proposal_access'],
    ['request-drafts?externalRef=x', 'surf_draft_access'],
  ]) {
    const response = await call(s, path, 'surf_ext_v1_' + 'a'.repeat(64));
    const body = await response.json();
    assert.equal(response.status, 401);
    const audit = await oneRow(s, table, body.correlationId);
    assert.equal(audit.client_id, null);
    assert.equal(audit.purpose, null);
    assert.ok(['CLIENT_INVALID', 'CLIENT_LIMIT'].includes(audit.result));
    assert.deepEqual(await targets(s, body.correlationId), []);
  }
  {
    const before = await s.db.prepare('SELECT count(*) n FROM surf_report_reads').first('n');
    const response = await call(s, 'summary', 'f'.repeat(64));
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.ok(body.correlationId);
    assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_report_reads').first('n'), before);
  }
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_case_reads WHERE result=\'CLIENT_INVALID\'')
    .first('n'), 1);
  assert.ok((await s.db.prepare('SELECT count(*) n FROM surf_external_targets').first('n'))
    >= beforeTargets);
});

test('target or audit write failures roll back the batch and return no case ID', async (t) => {
  const s = await fullSite(t);
  const incidentId = await createAccepted(s);
  // Create a proposal with a JSON body for lookup failure tests.
  const proposalResponse = await corePost(s, 'incident-proposals', s.proposer.key, {
    externalRef: 'trig-ref', title: 'Trigger title', description: 'Trigger body',
    intakeVersion: '1', topic: 'network', impact: 2, urgency: 2,
  });
  assert.equal(proposalResponse.response.status, 201);
  const existingProposal = proposalResponse.body.id;
  const draftResponse = await corePost(s, 'request-drafts', s.drafter.key, draftInput);
  assert.equal(draftResponse.response.status, 201);
  const existingDraft = draftResponse.body.id;

  await s.db.prepare(`CREATE TRIGGER fail_targets BEFORE INSERT ON surf_external_targets
    BEGIN SELECT RAISE(ABORT,'test'); END`).run();
  try {
    const cases = await callJson(s, 'incidents/' + incidentId, s.desk.key);
    assert.equal(cases.response.status, 503);
    assert.equal(cases.body.code, 'CASE_UNAVAILABLE');
    assert.equal(JSON.stringify(cases.body).includes(incidentId), false);
    {
      const audit = await oneRow(s, 'surf_case_reads', cases.body.correlationId);
      assert.equal(audit.result, 'CASE_UNAVAILABLE');
      assert.equal(audit.purpose, 'monitoring');
      assert.deepEqual(await targets(s, cases.body.correlationId), []);
    }

    const proposalCreate = await corePost(s, 'incident-proposals', s.proposer.key, {
      ...proposalExample, externalRef: 'trigger-proposal-new',
    });
    assert.equal(proposalCreate.response.status, 503);
    assert.equal(proposalCreate.body.code, 'PROPOSAL_UNAVAILABLE');
    assert.equal(JSON.stringify(proposalCreate.body).includes('trigger-proposal-new'), false);
    {
      const audit = await oneRow(s, 'surf_proposal_access', proposalCreate.body.correlationId);
      assert.equal(audit.result, 'PROPOSAL_UNAVAILABLE');
      assert.equal(audit.purpose, 'intake');
      assert.deepEqual(await targets(s, proposalCreate.body.correlationId), []);
    }
    assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_incident_proposals WHERE external_ref=?')
      .bind('trigger-proposal-new').first('n'), 0);

    const proposalLookup = await callJson(s, 'incident-proposals/' + existingProposal, s.proposer.key);
    assert.equal(proposalLookup.response.status, 503);
    assert.equal(proposalLookup.body.code, 'PROPOSAL_UNAVAILABLE');
    assert.equal(JSON.stringify(proposalLookup.body).includes(existingProposal), false);
    {
      const audit = await oneRow(s, 'surf_proposal_access', proposalLookup.body.correlationId);
      assert.equal(audit.result, 'PROPOSAL_UNAVAILABLE');
      assert.equal(audit.purpose, 'intake');
      assert.deepEqual(await targets(s, proposalLookup.body.correlationId), []);
    }

    const draftCreate = await corePost(s, 'request-drafts', s.drafter.key, {
      ...draftInput, externalRef: 'trigger-draft-new',
    });
    assert.equal(draftCreate.response.status, 503);
    assert.equal(draftCreate.body.code, 'DRAFT_UNAVAILABLE');
    assert.equal(JSON.stringify(draftCreate.body).includes('trigger-draft-new'), false);
    {
      const audit = await oneRow(s, 'surf_draft_access', draftCreate.body.correlationId);
      assert.equal(audit.result, 'DRAFT_UNAVAILABLE');
      assert.equal(audit.purpose, 'intake');
      assert.deepEqual(await targets(s, draftCreate.body.correlationId), []);
    }
    assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_request_drafts WHERE external_ref=?')
      .bind('trigger-draft-new').first('n'), 0);

    const draftLookup = await callJson(s, 'request-drafts/' + existingDraft, s.drafter.key);
    assert.equal(draftLookup.response.status, 503);
    assert.equal(draftLookup.body.code, 'DRAFT_UNAVAILABLE');
    assert.equal(JSON.stringify(draftLookup.body).includes(existingDraft), false);
    {
      const audit = await oneRow(s, 'surf_draft_access', draftLookup.body.correlationId);
      assert.equal(audit.result, 'DRAFT_UNAVAILABLE');
      assert.equal(audit.purpose, 'intake');
      assert.deepEqual(await targets(s, draftLookup.body.correlationId), []);
    }
  } finally {
    await s.db.prepare('DROP TRIGGER fail_targets').run();
  }

  // Audit failures: no OK row and no target may remain; the failure row uses the
  // same error code and purpose and is unique per correlation.
  for (const [table, when, trigger, path, key, code, purpose] of [
    ['surf_case_reads', "WHEN NEW.result='OK'", 'fail_case_audit', 'incidents/' + incidentId, s.desk.key,
      'CASE_UNAVAILABLE', 'monitoring'],
    ['surf_proposal_access', "WHEN NEW.operation='create' AND NEW.result IN ('NEW','REPLAY')", 'fail_proposal_audit',
      'incident-proposals', s.proposer.key, 'PROPOSAL_UNAVAILABLE', 'intake'],
    ['surf_proposal_access', "WHEN NEW.result='OK'", 'fail_proposal_lookup_audit',
      'incident-proposals/' + existingProposal, s.proposer.key, 'PROPOSAL_UNAVAILABLE', 'intake'],
    ['surf_draft_access', "WHEN NEW.operation='create' AND NEW.result IN ('NEW','REPLAY')", 'fail_draft_audit',
      'request-drafts', s.drafter.key, 'DRAFT_UNAVAILABLE', 'intake'],
    ['surf_draft_access', "WHEN NEW.result='OK'", 'fail_draft_lookup_audit',
      'request-drafts/' + existingDraft, s.drafter.key, 'DRAFT_UNAVAILABLE', 'intake'],
  ]) {
    await s.db.prepare(`CREATE TRIGGER ${trigger} BEFORE INSERT ON ${table} ${when}
      BEGIN SELECT RAISE(ABORT,'test'); END`).run();
    try {
      let result;
      if (path === 'incident-proposals') {
        result = await corePost(s, path, key, { ...proposalExample, externalRef: 'audit-fail-proposal' });
      } else if (path === 'request-drafts') {
        result = await corePost(s, path, key, { ...draftInput, externalRef: 'audit-fail-draft' });
      } else {
        result = await callJson(s, path, key);
      }
      assert.equal(result.response.status, 503, `${path}: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.code, code);
      const audit = await oneRow(s, table, result.body.correlationId);
      assert.equal(audit.result, code);
      assert.equal(audit.purpose, purpose);
      assert.deepEqual(await targets(s, result.body.correlationId), []);
      assert.equal((await s.db.prepare(`SELECT count(*) n FROM ${table}
        WHERE correlation_id=? AND result='OK'`).bind(result.body.correlationId).first('n')), 0);
    } finally {
      await s.db.prepare(`DROP TRIGGER ${trigger}`).run();
    }
  }
});

async function corePost(s, path, key, body) {
  const response = await fetch(s.origin + '/api/v1/external/' + path, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + key,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    },
    body: JSON.stringify(body),
  });
  return { response, body: await response.json() };
}

test('proposal incidentId and draft requestId are recorded exactly when returned, including after permission changes', async (t) => {
  // Proposal flow with persistence for a permission change.
  {
    const dir = await temporary(t);
    const c = proposalClient('alpha', 'proposal', ['proposal.create', 'proposal.read', 'incident.read'], {
      purpose: 'intake', source: 'watch', coverage: 'linked',
    });
    const s = await proposalSetup(t, { dir, clients: [c] });
    const agent = await s.login('agent');
    const created = await ok(await s.machine('', proposalExample));
    const createRow = await s.db.prepare('SELECT * FROM surf_proposal_access WHERE proposal_id=? AND operation=?')
      .bind(created.id, 'create').first();
    assert.equal(createRow.purpose, 'intake');
    assert.deepEqual(await targets(s, createRow.correlation_id), ['proposal:' + created.id]);

    const pending = await ok(await s.machine('/' + created.id));
    assert.equal(pending.incidentId, undefined);
    const pendingAudit = await oneRow(s, 'surf_proposal_access', pending.correlationId);
    assert.equal(pendingAudit.purpose, 'intake');
    assert.deepEqual(await targets(s, pending.correlationId), ['proposal:' + created.id]);

    const review = await s.review(created.id, agent);
    const { ticket } = await ok(await s.decide(review, agent));
    await ok(await s.call('tickets/' + ticket.id + '/accept', agent, {}));
    const withIncident = await ok(await s.machine('/' + created.id));
    assert.equal(withIncident.incidentId, ticket.id);
    const withAudit = await oneRow(s, 'surf_proposal_access', withIncident.correlationId);
    assert.equal(withAudit.purpose, 'intake');
    assert.deepEqual(await targets(s, withIncident.correlationId),
      ['incident:' + ticket.id, 'proposal:' + created.id]);

    const byRef = await ok(await s.machine('?externalRef=' + proposalExample.externalRef));
    assert.equal(byRef.items[0].incidentId, ticket.id);
    assert.deepEqual(await targets(s, byRef.correlationId),
      ['incident:' + ticket.id, 'proposal:' + created.id]);

    await s.close();
    c.config.grant.scopes = ['proposal.read'];
    const next = await proposalSetup(t, { dir, clients: [c] });
    const hidden = await ok(await next.machine('/' + created.id));
    assert.equal(hidden.incidentId, undefined);
    const hiddenAudit = await oneRow(next, 'surf_proposal_access', hidden.correlationId);
    assert.equal(hiddenAudit.purpose, 'intake');
    assert.deepEqual(await targets(next, hidden.correlationId), ['proposal:' + created.id]);
    // The earlier returned incident stays recorded for its own correlation.
    assert.deepEqual(await targets(next, withIncident.correlationId),
      ['incident:' + ticket.id, 'proposal:' + created.id]);
    await next.close();
  }

  // Draft flow with persistence for a permission change.
  {
    const dir = await temporary(t);
    const c = proposalClient('alpha', 'monitor', draftScopes, { purpose: 'intake' });
    const s = await drafts(t, { persist: dir, clients: [c] });
    const created = await corePost(s, 'request-drafts', c.key, draftInput);
    assert.equal(created.response.status, 201);
    const draftId = created.body.id;
    const createAudit = await oneRow(s, 'surf_draft_access', created.body.correlationId);
    assert.equal(createAudit.purpose, 'intake');
    assert.equal(createAudit.operation, 'create');
    assert.deepEqual(await targets(s, created.body.correlationId), ['draft:' + draftId]);

    const beforeSubmit = await ok(await s.machine('request-drafts/' + draftId));
    assert.equal(beforeSubmit.requestId, undefined);
    assert.equal((await oneRow(s, 'surf_draft_access', beforeSubmit.correlationId)).purpose, 'intake');
    assert.deepEqual(await targets(s, beforeSubmit.correlationId), ['draft:' + draftId]);

    const proof = await s.review(draftId);
    const { targetId: requestId } = await ok(await s.human(draftId, '/submit', proof));
    const afterSubmit = await ok(await s.machine('request-drafts/' + draftId));
    assert.equal(afterSubmit.requestId, requestId);
    assert.equal((await oneRow(s, 'surf_draft_access', afterSubmit.correlationId)).purpose, 'intake');
    assert.deepEqual(await targets(s, afterSubmit.correlationId),
      ['draft:' + draftId, 'request:' + requestId]);

    // Staff know a fulfilled request by its ticket ID; both IDs find the return.
    const admin = await s.login('admin');
    const { ticket } = await ok(await s.call('tickets', admin, {
      title: 'Work', description: 'Work', impact: 2, urgency: 2, intakeVersion: '1', topic: 'network',
    }));
    const before = await s.db.prepare('SELECT state FROM catalog_requests WHERE id=?').bind(requestId).first('state');
    await s.db.prepare("UPDATE catalog_requests SET state='approved',ticket_id=? WHERE id=?").bind(ticket.id, requestId).run();
    for (const id of [requestId, ticket.id]) {
      const found = await ok(await s.call('governance/external-returns?target=' + id, admin));
      assert.deepEqual(found.items.map((item) => [item.kind, item.entry, item.correlation_id]),
        [['request', 'draft', afterSubmit.correlationId]], id);
    }
    await s.db.prepare('UPDATE catalog_requests SET state=?,ticket_id=NULL WHERE id=?').bind(before, requestId).run();

    const byRef = await ok(await s.machine('request-drafts?externalRef=' + draftInput.externalRef));
    assert.equal(byRef.items[0].requestId, requestId);
    assert.deepEqual(await targets(s, byRef.correlationId),
      ['draft:' + draftId, 'request:' + requestId]);

    await s.close();
    c.config.grant.scopes = c.config.grant.scopes.filter((scope) => scope !== 'request.read');
    const next = await drafts(t, { persist: dir, clients: [c], publish: false });
    const hidden = await ok(await next.machine('request-drafts/' + draftId));
    assert.equal(hidden.requestId, undefined);
    assert.equal((await oneRow(next, 'surf_draft_access', hidden.correlationId)).purpose, 'intake');
    assert.deepEqual(await targets(next, hidden.correlationId), ['draft:' + draftId]);
    assert.deepEqual(await targets(next, afterSubmit.correlationId),
      ['draft:' + draftId, 'request:' + requestId]);
    await next.close();
  }
});

test('recorded audit tables contain no synthetic titles, bodies, names, external refs or keys and are append-only', async (t) => {
  const s = await fullSite(t);
  const titleMarker = 'TITLE_MARKER_57';
  const bodyMarker = 'BODY_MARKER_57';
  const proposalRefMarker = 'REF_MARKER_PROPOSAL_57';
  const draftRefMarker = 'REF_MARKER_DRAFT_57';
  const answerMarker = 'ANSWER_MARKER_57';
  const incidentId = await createAccepted(s, 'network', { title: titleMarker, description: bodyMarker });
  await callJson(s, 'incidents/' + incidentId, s.desk.key);
  const proposal = await corePost(s, 'incident-proposals', s.proposer.key, {
    ...proposalExample, externalRef: proposalRefMarker, title: titleMarker, description: bodyMarker,
  });
  assert.ok([200, 201].includes(proposal.response.status));
  const draft = await corePost(s, 'request-drafts', s.drafter.key, {
    ...draftInput, externalRef: draftRefMarker, answers: { ...draftInput.answers, device: answerMarker },
  });
  assert.ok([200, 201].includes(draft.response.status));
  const summary = await call(s, 'summary', s.report.token);
  assert.equal(summary.status, 200);
  assert.equal(JSON.stringify(await summary.json()).includes(bodyMarker), false);

  const tables = ['surf_case_reads', 'surf_proposal_access', 'surf_draft_access',
    'surf_report_reads', 'surf_external_targets'];
  const dumped = [];
  for (const table of tables) {
    const rows = (await s.db.prepare('SELECT * FROM ' + table).all()).results;
    assert.ok(rows.length > 0, table);
    dumped.push(JSON.stringify(rows));
  }
  const all = dumped.join('\n');
  const markers = [titleMarker, bodyMarker, proposalRefMarker, draftRefMarker, answerMarker, '佐藤 美咲',
    ...Object.values(s.clients).map((entry) => entry.key),
    ...Object.values(s.clients).map((entry) => entry.config.keys[0].digest),
    s.report.token, s.report.config.digest];
  for (const marker of markers) assert.equal(all.includes(marker), false, marker);

  const targetRow = (await s.db.prepare('SELECT * FROM surf_external_targets LIMIT 1').first());
  assert.ok(targetRow);
  const caseCorrelation = (await s.db.prepare('SELECT correlation_id FROM surf_case_reads LIMIT 1').first()).correlation_id;
  await assert.rejects(s.db.prepare('UPDATE surf_external_targets SET target_id=? WHERE correlation_id=?')
    .bind(randomUUID(), targetRow.correlation_id).run(), /Append-only external targets/);
  await assert.rejects(s.db.prepare('DELETE FROM surf_external_targets WHERE correlation_id=?')
    .bind(targetRow.correlation_id).run(), /Append-only external targets/);
  await assert.rejects(s.db.prepare('UPDATE surf_case_reads SET purpose=? WHERE correlation_id=?')
    .bind('reporting', caseCorrelation).run(), /Append-only case audit/);
  await assert.rejects(s.db.prepare('DELETE FROM surf_report_reads').run(), /Append-only report reads/);
});

test('missing or unknown purposes fail startup with a Japanese client-specific message and no secret', async (t) => {
  const dir = await temporary(t);
  const base = caseClient('alpha', 'desk-cli', { purpose: 'monitoring' }).config;
  for (const [grant, expected] of [
    [(({ purpose, ...rest }) => rest)(base.grant), /クライアント「desk-cli」.*purpose.*ありません/],
    [{ ...base.grant, purpose: 'exports' }, /クライアント「desk-cli」.*purpose.*user-support/],
  ]) {
    assert.throws(() => companyOptions({ id: 'alpha', caseClients: [{ ...base, grant }] }), (error) => {
      assert.match(error.message, /SURF_CASE_CLIENTS/);
      assert.match(error.message, expected);
      assert.equal(error.message.includes(base.keys[0].digest), false);
      assert.equal(error.message.includes('surf_ext_v1_'), false);
      return true;
    });
  }
  const keyFile = join(dir, 'missing.key');
  await assert.rejects(issueCaseClient(
    (({ purpose, ...rest }) => rest)(base.grant), 10, keyFile,
  ), /クライアント「desk-cli」.*purpose.*ありません/);
  await assert.rejects(stat(keyFile), { code: 'ENOENT' });
  assert.throws(() => caseClientsFor('alpha', [{ ...base, grant: { ...base.grant, purpose: 'unknown' } }]),
    /クライアント「desk-cli」.*purpose/);

  // The published contract also rejects missing/unknown values at runtime.
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/external-contract.ts', import.meta.url))],
    bundle: true, write: false, format: 'esm', platform: 'browser',
  });
  const { permits } = await import('data:text/javascript;base64,'
    + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const now = Date.now();
  const grant = { ...base.grant, expiresAt: now + 60000, scopes: ['incident.read'] };
  assert.equal(permits(grant, 'incident.read', 'alpha', null, now), true);
  assert.equal(permits({ ...grant, purpose: undefined }, 'incident.read', 'alpha', null, now), false);
  assert.equal(permits({ ...grant, purpose: 'unknown' }, 'incident.read', 'alpha', null, now), false);

  // CLI accepts purpose and refuses a missing value without printing secrets.
  const cliKey = join(dir, 'cli.key');
  const expiryText = new Date(Date.now() + 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const cliRoot = { cwd: fileURLToPath(new URL('../', import.meta.url)) };
  const valid = await exec(process.execPath, [
    'local/case-client.mjs', 'alpha', 'desk-cli', 'monitor', 'group', 'helpdesk',
    'incident.read', 'monitoring', expiryText, '30', cliKey,
  ], cliRoot);
  const issued = JSON.parse(valid.stdout.trim());
  assert.equal(issued[0].grant.purpose, 'monitoring');
  assert.equal(valid.stdout.includes(await readFile(cliKey, 'utf8')), false);
  let failure;
  try {
    await exec(process.execPath, [
      'local/case-client.mjs', 'alpha', 'desk-missing', 'monitor', 'group', 'helpdesk',
      'incident.read', expiryText, '30', join(dir, 'never.key'),
    ], cliRoot);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure);
  const text = String(failure.stderr ?? '') + String(failure.message ?? '');
  assert.match(text, /クライアント「desk-missing」.*purpose/);
  assert.equal(text.includes('surf_ext_v1_'), false);
  await assert.rejects(stat(join(dir, 'never.key')), { code: 'ENOENT' });
});

test('old company DB without purpose or targets upgrades on startup and keeps old rows NULL', async (t) => {
  const dir = await temporary(t);
  const first = await fullSite(t, { persist: dir, publishDraft: true });
  // Produce one row in each audit table that has no purpose in the old schema.
  const incidentId = await createAccepted(first);
  await callJson(first, 'incidents/' + incidentId, first.desk.key);
  const proposal = await corePost(first, 'incident-proposals', first.proposer.key, {
    ...proposalExample, externalRef: 'old-ref',
  });
  assert.equal(proposal.response.status, 201);
  const draft = await corePost(first, 'request-drafts', first.drafter.key, {
    ...draftInput, externalRef: 'old-draft-ref',
  });
  assert.equal(draft.response.status, 201);
  assert.equal((await call(first, 'summary', first.report.token)).status, 200);

  const oldCorrelations = {
    case: (await first.db.prepare('SELECT correlation_id FROM surf_case_reads LIMIT 1').first()).correlation_id,
    proposal: (await first.db.prepare('SELECT correlation_id FROM surf_proposal_access LIMIT 1').first()).correlation_id,
    draft: (await first.db.prepare('SELECT correlation_id FROM surf_draft_access LIMIT 1').first()).correlation_id,
    report: (await first.db.prepare('SELECT id FROM surf_report_reads LIMIT 1').first()).id,
  };
  const counts = {};
  for (const table of ['surf_case_reads', 'surf_proposal_access', 'surf_draft_access', 'surf_report_reads']) {
    counts[table] = await first.db.prepare('SELECT count(*) n FROM ' + table).first('n');
  }
  // Reconstruct the pre-migration company schema in this disposable database.
  await first.db.batch([
    first.db.prepare('DROP TABLE surf_external_targets'),
    first.db.prepare('ALTER TABLE surf_case_reads DROP COLUMN purpose'),
    first.db.prepare('ALTER TABLE surf_proposal_access DROP COLUMN purpose'),
    first.db.prepare('ALTER TABLE surf_draft_access DROP COLUMN purpose'),
    first.db.prepare('ALTER TABLE surf_report_reads DROP COLUMN purpose'),
    first.db.prepare("DELETE FROM local_migrations WHERE version='local-external-returns-v1'"),
  ]);
  assert.equal(await first.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_external_targets'")
    .first(), null);
  await first.close();

  // Startup applies local-external-returns-v1 to the old database.
  const next = await fullSite(t, { persist: dir, publishDraft: false });
  for (const table of Object.keys(counts)) {
    assert.equal(await next.db.prepare('SELECT count(*) n FROM ' + table).first('n'), counts[table]);
  }
  assert.equal(await next.db.prepare('SELECT purpose FROM surf_case_reads WHERE correlation_id=?')
    .bind(oldCorrelations.case).first('purpose'), null);
  assert.equal(await next.db.prepare('SELECT purpose FROM surf_proposal_access WHERE correlation_id=?')
    .bind(oldCorrelations.proposal).first('purpose'), null);
  assert.equal(await next.db.prepare('SELECT purpose FROM surf_draft_access WHERE correlation_id=?')
    .bind(oldCorrelations.draft).first('purpose'), null);
  assert.equal(await next.db.prepare('SELECT purpose FROM surf_report_reads WHERE id=?')
    .bind(oldCorrelations.report).first('purpose'), null);
  assert.equal(await next.db.prepare('SELECT count(*) n FROM surf_external_targets').first('n'), 0);

  const fresh = await callJson(next, 'incidents/' + incidentId, next.desk.key);
  assert.equal(fresh.response.status, 200);
  const freshAudit = await oneRow(next, 'surf_case_reads', fresh.body.correlationId);
  assert.equal(freshAudit.purpose, 'monitoring');
  assert.deepEqual(await targets(next, fresh.body.correlationId), ['incident:' + incidentId]);
  const summary = await call(next, 'summary', next.report.token);
  assert.equal(summary.status, 200);
  const summaryBody = await summary.json();
  const reportRow = await next.db.prepare('SELECT purpose FROM surf_report_reads WHERE id=?')
    .bind(summaryBody.correlationId).first();
  assert.equal(reportRow.purpose, 'reporting');
  await next.close();
});

test('external returns API authorizes admin/auditors, constrains the window, validates target, and records reads', async (t) => {
  const s = await fullSite(t);
  const incidentId = await createAccepted(s, 'network', {
    title: 'GOVERNANCE_TITLE_MARKER', description: 'GOVERNANCE_BODY_MARKER',
  });
  const deskRead = await callJson(s, 'incidents/' + incidentId, s.desk.key);
  assert.equal(deskRead.response.status, 200);
  const proof = await pair(s, s.lookup, s.requester);
  const delegated = await call(s, 'incidents/' + incidentId, s.lookup.key, 'GET', { 'x-surf-viewer': proof.token });
  const delegatedBody = await ok(delegated);

  // Admin sees both records with ISO timestamps, viewer details only for delegated.
  const url = 'governance/external-returns?target=' + incidentId;
  const adminResponse = await s.call(url, s.admin);
  assert.equal(adminResponse.status, 200);
  const data = await adminResponse.json();
  assert.equal(data.more, false);
  assert.equal(data.items.length, 2);
  const deskItem = data.items.find((item) => item.correlation_id === deskRead.body.correlationId);
  const delegatedItem = data.items.find((item) => item.correlation_id === delegatedBody.correlationId);
  assert.deepEqual(Object.keys(deskItem).sort(), [
    'client_id', 'correlation_id', 'entry', 'kind', 'occurred_at', 'operation',
    'purpose', 'viewer_id', 'viewer_name',
  ]);
  assert.equal(deskItem.kind, 'incident');
  assert.equal(deskItem.entry, 'case');
  assert.equal(deskItem.operation, 'get');
  assert.equal(deskItem.client_id, 'desk');
  assert.equal(deskItem.purpose, 'monitoring');
  assert.equal(deskItem.viewer_id, null);
  assert.equal(deskItem.viewer_name, null);
  assert.match(deskItem.occurred_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(Number.isFinite(Date.parse(deskItem.occurred_at)), true);
  assert.equal(delegatedItem.client_id, 'lookup');
  assert.equal(delegatedItem.purpose, 'user-support');
  assert.equal(delegatedItem.viewer_id, 'requester');
  assert.equal(delegatedItem.viewer_name, '佐藤 美咲');
  assert.equal(JSON.stringify(data).includes('GOVERNANCE_TITLE_MARKER'), false);
  assert.equal(JSON.stringify(data).includes('GOVERNANCE_BODY_MARKER'), false);

  const viewRecord = await s.db.prepare(`SELECT actor_id,target_type,target_id,action FROM governance_access_events
    WHERE action='governance.external-returns.read' AND actor_id='admin'
    ORDER BY occurred_at DESC,id DESC LIMIT 1`).first();
  assert.deepEqual(viewRecord, {
    actor_id: 'admin', target_type: 'external_return', target_id: incidentId,
    action: 'governance.external-returns.read',
  });

  // Validation errors.
  for (const query of [
    'governance/external-returns',
    'governance/external-returns?target=not-a-uuid',
    'governance/external-returns?target=' + incidentId + '&from=2000-01-01T00:00:00.000Z',
    'governance/external-returns?target=' + incidentId + '&target=' + incidentId,
    'governance/external-returns?target=' + incidentId + '&before=yesterday',
  ]) {
    assert.equal((await s.call(query, s.admin)).status, 400, query);
  }

  // A user without admin or auditor grant is forbidden.
  assert.equal((await s.call(url, s.requester)).status, 403);
  assert.equal((await s.call(url, s.agent)).status, 403);

  // Auditor with a wide window sees records; auditor with a past window sees none.
  const now = Date.now();
  const wide = await s.call('governance/auditors', s.admin, {
    userId: 'agent', reason: 'external returns wide',
    logFrom: new Date(now - 60000).toISOString(), logTo: new Date(now + 3600000).toISOString(),
  });
  assert.equal(wide.status, 201);
  const auditorResponse = await s.call(url, s.agent);
  assert.equal(auditorResponse.status, 200);
  const auditorData = await auditorResponse.json();
  assert.equal(auditorData.items.length, 2);
  const auditorRecord = await s.db.prepare(`SELECT actor_id,target_id,grant_id FROM governance_access_events
    WHERE action='governance.external-returns.read' AND actor_id='agent' LIMIT 1`).first();
  assert.equal(auditorRecord.target_id, incidentId);
  assert.ok(auditorRecord.grant_id);

  const platformCookie = await s.login('platform-agent');
  const narrow = await s.call('governance/auditors', s.admin, {
    userId: 'platform-agent', reason: 'external returns past',
    logFrom: '2000-01-01T00:00:00.000Z', logTo: '2000-01-02T00:00:00.000Z',
  });
  assert.equal(narrow.status, 201);
  const narrowResponse = await s.call(url, platformCookie);
  assert.equal(narrowResponse.status, 200);
  const narrowData = await narrowResponse.json();
  assert.deepEqual(narrowData.items, []);
  assert.equal(narrowData.more, false);
  assert.ok(await s.db.prepare(`SELECT 1 FROM governance_access_events
    WHERE action='governance.external-returns.read' AND actor_id='platform-agent' AND target_id=?`).bind(incidentId).first());

  // Newest first, max 100, and more=true when additional rows exist.
  const bulkTarget = randomUUID();
  const base = Math.floor(Date.now() / 1000) - 500;
  const statements = [];
  for (let i = 0; i < 101; i++) {
    const correlation = randomUUID();
    // Pairs share a second, so the page boundary falls inside a tie.
    const occurred = base + Math.floor(i / 2);
    statements.push(s.db.prepare(`INSERT INTO surf_case_reads
      (correlation_id,company,client_id,kind,operation,viewer_id,result,returned,occurred_at,purpose)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
      correlation, 'alpha', 'desk', 'incident', 'list', null, 'OK', 1, occurred, 'monitoring'));
    statements.push(s.db.prepare(`INSERT INTO surf_external_targets
      (correlation_id,kind,target_id,occurred_at) VALUES (?,?,?,?)`)
      .bind(correlation, 'incident', bulkTarget, occurred));
  }
  await s.db.batch(statements);
  const bulkResponse = await s.call('governance/external-returns?target=' + bulkTarget, s.admin);
  assert.equal(bulkResponse.status, 200);
  const bulk = await bulkResponse.json();
  assert.equal(bulk.items.length, 100);
  assert.equal(bulk.more, true);
  const times = bulk.items.map((item) => Date.parse(item.occurred_at));
  for (let i = 1; i < times.length; i++) assert.ok(times[i - 1] >= times[i]);
  assert.equal(bulk.items[0].occurred_at, new Date((base + 50) * 1000).toISOString());
  assert.equal(bulk.items[99].occurred_at, new Date(base * 1000).toISOString());
  const rest = await ok(await s.call('governance/external-returns?target=' + bulkTarget
    + '&before=' + encodeURIComponent(bulk.next), s.admin));
  assert.equal(rest.items.length, 1);
  assert.equal(rest.more, false);
  assert.equal(rest.next, null);
  assert.equal(new Set([...bulk.items, ...rest.items].map((item) => item.correlation_id)).size, 101);

  // Company-less environments return 404.
  const unscoped = await start({});
  t.after(() => unscoped.mf.dispose());
  const origin = unscoped.url.origin;
  const login = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const noCompany = await fetch(origin + '/api/v1/governance/external-returns?target=' + incidentId, {
    headers: { cookie },
  });
  assert.equal(noCompany.status, 404);
});
