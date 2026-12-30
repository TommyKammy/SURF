import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  createWorld, loadEntrypoints, requestViaHttp, resetAuthFailures, KEYS,
} from './entrypoint-roles.support.mjs';
import {
  EXPECTED, FIXTURE_DENIED_CELLS, HIDDEN_AS_CONFLICT, PEOPLE,
} from './entrypoint-roles.expected.mjs';
import { planFor } from './entrypoint-roles.plans.mjs';

const { ENTRYPOINTS } = await loadEntrypoints();
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const KEY_AUTHS = new Set(['scim-key', 'scheduler-key', 'monitor-key', 'report-key', 'external-key']);

let world;
before(async () => { world = await createWorld(); });
after(async () => { if (world) await world.close(); });

function keyOf(entry) {
  return `${entry.method} ${entry.path}`;
}

function normalize(headers) {
  const copy = { ...headers };
  for (const key of Object.keys(copy)) if (copy[key] === undefined) delete copy[key];
  return copy;
}

async function sendPlan(plan, { person = null, path = plan.path, body = plan.body, freshKey = false } = {}) {
  const headers = normalize(plan.headers);
  if (person) headers.cookie = plan.app === 'dev' ? world.cookies.dev[person] : world.cookies.company[person];
  if (freshKey && plan.method !== 'GET' && plan.method !== 'HEAD') {
    headers['idempotency-key'] = randomUUID();
  }
  return requestViaHttp(plan.origin, plan.method, path, headers, body, world.keepAlive);
}

function comparableBody(parsed) {
  const copy = { ...parsed };
  delete copy.correlationId;
  return copy;
}

function errorSignature(response) {
  let parsed = null;
  try { parsed = JSON.parse(response.text); } catch { /* non-JSON */ }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return JSON.stringify({ status: response.status, body: comparableBody(parsed) });
  }
  return JSON.stringify({ status: response.status, text: response.text });
}

function idsIn(plan) {
  const found = new Set();
  const text = `${plan.path}\n${plan.body ?? ''}`;
  for (const match of text.match(UUID_PATTERN) ?? []) found.add(match);
  return [...found];
}

async function assertMissingMatches(entryKey, person, plan, hidden, expectedStatus) {
  assert.equal(hidden.status, expectedStatus, `${entryKey} | ${person} | hidden status: ${hidden.text.slice(0, 160)}`);
  const expectedSignature = errorSignature(hidden);
  const ids = idsIn(plan);
  if (!ids.length) {
    if (entryKey === 'GET /policy-ocr/{rest}' || entryKey === 'HEAD /policy-ocr/{rest}') {
      const missingPath = plan.path.replace(/\/policy-ocr\/[^/?]+/, '/policy-ocr/' + randomUUID());
      const response = await sendPlan(plan, { path: missingPath });
      assert.equal(errorSignature(response), expectedSignature, `${entryKey} | ${person} | missing path differs`);
    }
    return 0;
  }
  for (const id of ids) {
    const replacement = randomUUID();
    const path = plan.path.split(id).join(replacement);
    const body = plan.body === undefined ? undefined : plan.body.split(id).join(replacement);
    const response = await sendPlan(plan, { path, body, freshKey: true });
    assert.equal(
      errorSignature(response),
      expectedSignature,
      `${entryKey} | ${person} | missing ID ${id} differs: ${response.status} ${response.text.slice(0, 140)}`,
    );
  }
  return ids.length;
}

test('all denied 404 and 409 cells hide existing targets like missing IDs', async () => {
  const failures = [];
  let checked = 0;
  let replacements = 0;
  for (const entry of ENTRYPOINTS) {
    const key = keyOf(entry);
    const row = EXPECTED[key];
    const denied = PEOPLE.filter((person) => [404, 409].includes(row[person])
      && !FIXTURE_DENIED_CELLS.includes(`${key}|${person}`));
    if (!denied.length) continue;
    if (entry.auth !== 'none' && entry.auth !== 'session') {
      failures.push(`${key} | unexpected auth with 404/409 expectation: ${entry.auth}`);
      continue;
    }
    if (KEY_AUTHS.has(entry.auth)) await resetAuthFailures(world, entry.auth);
    for (const person of denied) {
      if (person === 'none' && entry.auth === 'session') continue;
      let plan;
      try {
        plan = await planFor(world, entry, person, { prepare: false });
      } catch (error) {
        failures.push(`${key} | ${person} | plan error ${error.message}`);
        continue;
      }
      try {
        const hidden = await sendPlan(plan);
        assert.equal(hidden.status, row[person], `${key}|${person}|hidden status`);
        if (!(entry.auth === 'none' && key.startsWith('/policy-ocr/'))
            && key !== 'GET /policy-ocr/{rest}' && key !== 'HEAD /policy-ocr/{rest}') {
          const parsed = (() => { try { return JSON.parse(hidden.text); } catch { return null; } })();
          assert.ok(parsed && Object.hasOwn(parsed, 'code'),
            `${key}|${person}|hidden response must be JSON with code: ${hidden.text.slice(0, 120)}`);
          assert.ok(typeof parsed.message === 'string' && parsed.message.length > 0,
            `${key}|${person}|hidden response message missing`);
          assert.ok(typeof parsed.correlationId === 'string' && parsed.correlationId.length > 0,
            `${key}|${person}|hidden response correlationId missing`);
        }
        replacements += await assertMissingMatches(key, person, plan, hidden, row[person]);
        checked += 1;
      } catch (error) {
        failures.push(`${key} | ${person} | ${error.message}`);
      }
    }
  }
  const summary = `checked ${checked} denied cells with ${replacements} missing-ID replacements`;
  assert.equal(failures.length, 0, `${summary}\n${failures.join('\n')}`);
  assert.ok(checked > 180, `${summary}: expected broad coverage`);
});


// A 403 may differ from a missing-target response only when the actor can see
// the existing target and is refused an operation on it. Each row records the
// source visibility rule and the exact status/code expected for each replaced ID.
function visible403(entry, person, reason, missingKeys) {
  const missing = {};
  for (const key of missingKeys) missing[key] = { status: 404, code: 'NOT_FOUND' };
  return { entry, person, reason, missing };
}

const VISIBLE_FORBIDDEN_403 = Object.freeze([
  visible403('POST /api/v1/tickets/{uuid}/assist/accept', 'admin',
    'admin can view the ticket but is not a member of the destination group', ['path:uuid']),
  visible403('POST /api/v1/requests/{uuid}/decision', 'owner',
    'requester sees the request but is not its approver', ['path:uuid']),
  visible403('POST /api/v1/requests/{uuid}/decision', 'admin',
    'admin sees every request but is not its approver', ['path:uuid']),
  visible403('POST /api/v1/requests/{uuid}/resubmit', 'admin',
    'admin sees every request but only the requester can resubmit', ['path:uuid']),
  visible403('POST /api/v1/requests/{uuid}/cancel', 'admin',
    'admin sees every request but only the requester can cancel', ['path:uuid']),
  visible403('POST /api/v1/requests/{uuid}/route', 'owner',
    'requester sees the held request but only helpdesk staff can route', ['path:uuid']),
  visible403('PATCH /api/v1/tickets/{uuid}', 'owner',
    'requester sees the ticket but only its handling group can update', ['path:uuid']),
  visible403('POST /api/v1/tickets/{uuid}/accept', 'owner',
    'requester sees the ticket but only its handling group can accept', ['path:uuid']),
  visible403('POST /api/v1/tickets/{uuid}/resolution', 'agent',
    'handling staff can see the ticket but only the requester can resolve or reopen', ['path:uuid']),
  visible403('POST /api/v1/tickets/{uuid}/resolution', 'admin',
    'admin can see the ticket but only the requester can resolve or reopen', ['path:uuid']),
  visible403('GET /api/v1/tickets/{uuid}/merge', 'owner',
    'requester sees both tickets but merge preview requires handling staff', ['path:uuid', 'query:targetId']),
  visible403('POST /api/v1/tickets/{uuid}/merge', 'owner',
    'requester sees both tickets but merge requires handling staff', ['path:uuid']),
  visible403('POST /api/v1/support-proposals/{safeId}/adopt', 'owner',
    'requester sees the ticket but only its handling group can manage proposals', ['path:safeId']),
  visible403('POST /api/v1/support-proposals/{safeId}/skip', 'owner',
    'requester sees the ticket but only its handling group can manage proposals', ['path:safeId']),
  visible403('POST /api/v1/support-proposals/{safeId}/approve', 'owner',
    'requester sees the ticket but only its handling group can manage proposals', ['path:safeId']),
  visible403('POST /api/v1/support-proposals/{safeId}/execute', 'owner',
    'requester sees the ticket but only its handling group can manage proposals', ['path:safeId']),
  visible403('POST /api/v1/tickets/{anyId}/work-jobs', 'owner',
    'requester sees the ticket but only its handling group can create jobs', ['path:anyId']),
  visible403('POST /api/v1/work-jobs/{uuid}/approve', 'owner',
    'requester sees the job ticket but only its handling group can approve jobs', ['path:uuid']),
  visible403('POST /api/v1/work-jobs/{uuid}/approve', 'admin',
    'admin sees the job but cannot approve a job they created', ['path:uuid']),
  visible403('POST /api/v1/work-jobs/{anyId}/execute', 'owner',
    'requester sees the job ticket but only its handling group can execute jobs', ['path:anyId']),
  visible403('POST /api/v1/work-jobs/{uuid}/retry', 'owner',
    'requester sees the job ticket but only its handling group can retry jobs', ['path:uuid']),
  visible403('POST /api/v1/changes/{uuid}/decision', 'agent',
    'change author sees the change but is not its assigned approver', ['path:uuid']),
  visible403('POST /api/v1/changes/{uuid}/review', 'agent',
    'change creator sees the change but is not its assigned reviewer', ['path:uuid']),
  visible403('POST /api/v1/governance/reviews/{uuid}/decisions', 'admin',
    'review creator sees the review but only the independent supervisor can decide', ['path:uuid']),
  visible403('POST /api/v1/governance/reviews/{uuid}/complete', 'admin',
    'review creator sees the review but only the independent supervisor can complete', ['path:uuid']),
  visible403('PATCH /api/v1/licenses/{uuid36}', 'outsider',
    'staff can see the license but only its group or an admin can update it', ['path:uuid36']),
  visible403('POST /api/v1/licenses/{uuid36}/seats', 'outsider',
    'staff can see the license but only its group or an admin can assign seats', ['path:uuid36']),
  visible403('POST /api/v1/licenses/{uuid36}/seats/{uuid36}/release', 'outsider',
    'staff can see the license but only its group or an admin can release seats', ['path:uuid36']),
  visible403('PATCH /api/v1/outages/{uuid36}', 'outsider',
    'staff can see the outage but only its group or an admin can update it', ['path:uuid36']),
  visible403('POST /api/v1/outages/{uuid36}/updates', 'outsider',
    'staff can see the outage but only its group or an admin can post updates', ['path:uuid36']),
  visible403('POST /api/v1/outages/{uuid36}/tickets', 'outsider',
    'staff can see the outage but only its group or an admin can link tickets', ['path:uuid36']),
  visible403('PATCH /api/v1/schedules/{anyId}', 'outsider',
    'staff can see the schedule but only its group or an admin can update it', ['path:anyId']),
  visible403('POST /api/v1/schedules/{anyId}/run', 'outsider',
    'staff can see the schedule but only its group or an admin can run it', ['path:anyId']),
  visible403('POST /api/v1/absences/{anyId}/cancel', 'outsider',
    'staff can see the absence list but only its subject, creator or an admin can cancel', ['path:anyId']),
  visible403('PUT /api/v1/oncall/{directory}', 'outsider',
    'staff can see active groups but only a member or an admin can update on-call', ['path:directory']),
  visible403('POST /api/v1/tickets/{uuid}/survey', 'agent',
    'handling staff can see the ticket but only the requester can answer the survey', ['path:uuid']),
  visible403('POST /api/v1/tickets/{uuid}/survey', 'admin',
    'admin can see the ticket but only the requester can answer the survey', ['path:uuid']),
  visible403('PATCH /api/v1/assets/{uuid}', 'owner',
    'requester sees the asset but only its handling group can update it', ['path:uuid']),
  visible403('POST /api/v1/assets/{uuid}/relations', 'owner',
    'requester sees the asset but only its handling group can manage relations', ['path:uuid']),
  visible403('POST /api/v1/assets/{uuid}/assign', 'owner',
    'requester sees the asset but only its handling group can assign it', ['path:uuid']),
  visible403('POST /api/v1/assets/{uuid}/assignment', 'owner',
    'requester sees the asset but only its handling group can assign it', ['path:uuid']),
  visible403('POST /api/v1/assets/{uuid}/tickets', 'owner',
    'requester sees the asset but only its handling group can link tickets', ['path:uuid']),
  visible403('POST /api/v1/tickets/{uuid}/route', 'owner',
    'requester sees the ticket but only its handling group can route by category', ['path:uuid']),
]);

const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SOURCE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function nonUuidMissing(name) {
  if (name === 'directory') return 'missing-user';
  if (name === 'item') return 'missing-item';
  if (name === 'slaPolicy' || name === 'number') return '999';
  if (name === 'clause') return '999999';
  return null;
}

function replaceUuidText(value) {
  UUID_SOURCE.lastIndex = 0;
  return value.replace(UUID_SOURCE, () => randomUUID());
}

function replaceAtPath(value, path, replacement) {
  if (path.length === 0) return replacement;
  const [head, ...rest] = path;
  if (Array.isArray(value)) {
    const copy = [...value];
    copy[Number(head)] = replaceAtPath(value[Number(head)], rest, replacement);
    return copy;
  }
  return { ...value, [head]: replaceAtPath(value[head], rest, replacement) };
}

function bodyStringVariants(value, pathParts, output) {
  if (typeof value === 'string') {
    UUID_SOURCE.lastIndex = 0;
    if (UUID_SOURCE.test(value)) {
      UUID_SOURCE.lastIndex = 0;
      output.push({ path: pathParts, original: value, replacement: replaceUuidText(value) });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => bodyStringVariants(entry, [...pathParts, String(index)], output));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [name, entry] of Object.entries(value)) {
      bodyStringVariants(entry, [...pathParts, name], output);
    }
  }
}

function missingVariants(entry, plan) {
  const variants = [];
  const [rawPath, rawQuery = ''] = plan.path.split('?');
  const entrySegments = entry.path.split('/');
  const planSegments = rawPath.split('/');
  for (let index = 0; index < entrySegments.length; index += 1) {
    if (!entrySegments[index].startsWith('{')) continue;
    const name = entrySegments[index].slice(1, -1);
    const concrete = planSegments[index];
    if (!concrete) continue;
    let replacement = null;
    if (UUID_ONLY.test(concrete) || UUID_SOURCE.test(concrete)) {
      UUID_SOURCE.lastIndex = 0;
      replacement = replaceUuidText(concrete);
    } else {
      replacement = nonUuidMissing(name);
    }
    if (!replacement) continue;
    const nextPath = planSegments
      .map((segment, segmentIndex) => segmentIndex === index ? replacement : segment)
      .join('/') + (rawQuery ? '?' + rawQuery : '');
    variants.push({ key: `path:${name}`, path: nextPath, body: plan.body, targetId: concrete });
  }
  if (rawQuery) {
    const params = new URLSearchParams(rawQuery);
    for (const [name, value] of [...params.entries()]) {
      UUID_SOURCE.lastIndex = 0;
      if (!UUID_SOURCE.test(value)) continue;
      UUID_SOURCE.lastIndex = 0;
      const next = new URLSearchParams(params);
      next.set(name, replaceUuidText(value));
      variants.push({
        key: `query:${name}`,
        path: rawPath + '?' + next.toString(),
        body: plan.body,
        targetId: value,
      });
    }
  }
  if (plan.body !== undefined) {
    let parsedBody = null;
    try { parsedBody = JSON.parse(plan.body); } catch { /* malformed body */ }
    if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)) {
      const leaves = [];
      bodyStringVariants(parsedBody, [], leaves);
      for (const leaf of leaves) {
        const replaced = replaceAtPath(parsedBody, leaf.path, leaf.replacement);
        variants.push({
          key: `body:${leaf.path.join('.')}`,
          path: plan.path,
          body: JSON.stringify(replaced),
          targetId: leaf.original,
        });
      }
    }
  }
  const seen = new Map();
  return variants.map((variant) => {
    const count = (seen.get(variant.key) ?? 0) + 1;
    seen.set(variant.key, count);
    return { ...variant, key: count === 1 ? variant.key : `${variant.key}#${count}` };
  });
}

async function sendView(plan, person, path) {
  const viewPlan = { ...plan, method: 'GET', path, body: undefined, headers: { ...plan.headers } };
  delete viewPlan.headers['content-type'];
  delete viewPlan.headers['idempotency-key'];
  return sendPlan(viewPlan, { person });
}

async function assertActorCanView(entryKey, person, plan, variants, expectKeys) {
  const expectedVariants = expectKeys.map((key) => variants.find((variant) => variant.key === key));
  assert.ok(expectedVariants.every(Boolean), `${entryKey}: expected missing variant not produced`);
  if (entryKey.includes('/tickets/{uuid}/merge')) {
    const pathId = plan.path.split('?')[0].split('/')[4];
    let targetId;
    if (plan.method === 'GET') {
      targetId = new URL(plan.path, 'http://view.test').searchParams.get('targetId');
    } else {
      targetId = JSON.parse(plan.body).targetId;
    }
    for (const id of [pathId, targetId]) {
      const response = await sendView(plan, person, `/api/v1/tickets/${id}`);
      assert.equal(response.status, 200, `view ticket ${id}: ${response.status}`);
      const data = JSON.parse(response.text);
      assert.equal(data.ticket?.id, id, `view ticket ${id} id`);
    }
    return;
  }
  if (entryKey.startsWith('POST /api/v1/support-proposals/')) {
    for (const variant of expectedVariants) {
      const safeId = variant.targetId;
      const ticketId = safeId.replace(/^support:/, '');
      const response = await sendView(plan, person, `/api/v1/tickets/${ticketId}/support-proposals`);
      assert.equal(response.status, 200, `view proposal ${safeId}: ${response.status}`);
      const data = JSON.parse(response.text);
      assert.ok(data.proposals?.some((proposal) => proposal.id === safeId), `view proposal ${safeId}`);
    }
    return;
  }
  if (entryKey.startsWith('PUT /api/v1/oncall/')) {
    const response = await sendView(plan, person, '/api/v1/oncall');
    assert.equal(response.status, 200, `view oncall: ${response.status}`);
    const data = JSON.parse(response.text);
    for (const variant of expectedVariants) {
      assert.ok(data.groups?.some((group) => group.id === variant.targetId),
        `view oncall group ${variant.targetId}`);
    }
    return;
  }
  const pathSegments = plan.path.split('?')[0].split('/');
  const collection = pathSegments[3];
  const resourceId = collection === 'governance' ? pathSegments[5] : pathSegments[4];
  const viewerPaths = {
    requests: `/api/v1/requests/${resourceId}`,
    tickets: `/api/v1/tickets/${resourceId}`,
    'work-jobs': `/api/v1/work-jobs/${resourceId}`,
    changes: `/api/v1/changes/${resourceId}`,
    governance: `/api/v1/governance/reviews/${resourceId}`,
    licenses: `/api/v1/licenses/${resourceId}`,
    outages: `/api/v1/outages/${resourceId}`,
    schedules: `/api/v1/schedules/${resourceId}`,
    absences: `/api/v1/absences/${resourceId}`,
    assets: `/api/v1/assets/${resourceId}`,
  };
  const viewerPath = viewerPaths[collection];
  assert.ok(viewerPath, `${entryKey}: no viewer defined`);
  const response = await sendView(plan, person, viewerPath);
  assert.equal(response.status, 200, `view ${viewerPath}: ${response.status}`);
  const data = JSON.parse(response.text);
  for (const variant of expectedVariants) {
    assert.ok(JSON.stringify(data).includes(variant.targetId),
      `view ${viewerPath} missing ${variant.targetId}`);
  }
}

test('visible 403 refusals differ from missing targets only in the listed cases', async () => {
  const allowed = new Map();
  for (const row of VISIBLE_FORBIDDEN_403) {
    assert.ok(ENTRYPOINTS.some((entry) => keyOf(entry) === row.entry),
      `visibility row entrypoint missing: ${row.entry}`);
    assert.ok(PEOPLE.includes(row.person) && row.person !== 'none',
      `visibility row person: ${row.person}`);
    assert.equal(EXPECTED[row.entry][row.person], 403,
      `visibility row must be a 403 cell: ${row.entry} | ${row.person}`);
    assert.ok(row.reason.length >= 20, `visibility reason too short: ${row.entry}`);
    assert.ok(row.missing && Object.keys(row.missing).length > 0,
      `visibility row missing expectations: ${row.entry} | ${row.person}`);
    for (const [variantKey, expected] of Object.entries(row.missing)) {
      assert.match(variantKey, /^(path|query|body):/, `bad visibility variant ${variantKey}`);
      assert.ok(expected && [403, 404, 409].includes(expected.status),
        `visibility expectation status ${row.entry} | ${row.person} | ${variantKey}`);
      assert.ok(typeof expected.code === 'string' && expected.code.length > 0,
        `visibility expectation code ${row.entry} | ${row.person} | ${variantKey}`);
    }
    assert.equal(allowed.has(`${row.entry} | ${row.person}`), false,
      `duplicate visibility row: ${row.entry} | ${row.person}`);
    allowed.set(`${row.entry} | ${row.person}`, row);
  }
  const observed = new Set();
  const failures = [];
  let checked = 0;
  for (const entry of ENTRYPOINTS) {
    if (entry.auth !== 'session') continue;
    const entryKey = keyOf(entry);
    const row = EXPECTED[entryKey];
    for (const person of PEOPLE) {
      if (person === 'none' || row[person] !== 403) continue;
      let plan;
      try {
        plan = await planFor(world, entry, person, { prepare: false });
      } catch (error) {
        failures.push(`${entryKey} | ${person} | plan error ${error.message}`);
        continue;
      }
      const hidden = await sendPlan(plan, { person });
      if (hidden.status !== 403) {
        failures.push(`${entryKey} | ${person} | expected 403, got ${hidden.status}: ${hidden.text.slice(0, 120)}`);
        continue;
      }
      let hiddenBody = null;
      try { hiddenBody = JSON.parse(hidden.text); } catch { /* non-JSON */ }
      if (!hiddenBody || typeof hiddenBody !== 'object' || Array.isArray(hiddenBody)) {
        failures.push(`${entryKey} | ${person} | hidden response must be JSON`);
        continue;
      }
      if (typeof hiddenBody.code !== 'string' || !hiddenBody.code) {
        failures.push(`${entryKey} | ${person} | hidden response code missing`);
        continue;
      }
      if (typeof hiddenBody.correlationId !== 'string' || !hiddenBody.correlationId) {
        failures.push(`${entryKey} | ${person} | hidden correlationId missing`);
        continue;
      }
      const variants = missingVariants(entry, plan);
      if (!variants.length) continue;
      checked += 1;
      const key = `${entryKey} | ${person}`;
      const visibilityRow = allowed.get(key);
      const expectedMap = visibilityRow?.missing ?? {};
      const hiddenSignature = errorSignature(hidden);
      const variantKeys = new Set(variants.map((variant) => variant.key));
      for (const expectedKey of Object.keys(expectedMap)) {
        if (!variantKeys.has(expectedKey)) {
          failures.push(`${key} | expected replacement ${expectedKey} was not generated`);
        }
      }
      let sawDifference = false;
      const seenExpected = new Set();
      for (const variant of variants) {
        const missing = await sendPlan(plan, {
          person, path: variant.path, body: variant.body, freshKey: true,
        });
        let missingBody = null;
        try { missingBody = JSON.parse(missing.text); } catch { /* non-JSON */ }
        if (!missingBody || typeof missingBody !== 'object' || Array.isArray(missingBody)) {
          failures.push(`${key} | ${variant.key} | missing response must be JSON`);
          continue;
        }
        if (typeof missingBody.correlationId !== 'string' || !missingBody.correlationId) {
          failures.push(`${key} | ${variant.key} | missing correlationId missing`);
        }
        if (missing.status === 500 || missing.status >= 500 || missing.status === 429
          || missing.status < 400 || missing.status === 400) {
          failures.push(`${key} | ${variant.key} | disallowed status ${missing.status} ${missingBody.code ?? ''}`);
          continue;
        }
        const expected = Object.hasOwn(expectedMap, variant.key) ? expectedMap[variant.key] : null;
        if (expected) {
          seenExpected.add(variant.key);
          if (missing.status !== expected.status || missingBody.code !== expected.code) {
            failures.push(`${key} | ${variant.key} | expected ${expected.status} ${expected.code}, `
              + `got ${missing.status} ${missingBody.code ?? ''}`);
          } else {
            sawDifference = true;
          }
          continue;
        }
        if (missing.status !== hidden.status || errorSignature(missing) !== hiddenSignature) {
          sawDifference = true;
          failures.push(`${key} | ${variant.key} | unlisted change: ${missing.status} ${missingBody.code ?? ''}`);
        }
      }
      for (const expectedKey of Object.keys(expectedMap)) {
        if (!seenExpected.has(expectedKey)) {
          failures.push(`${key} | expected replacement ${expectedKey} was not observed`);
        }
      }
      if (sawDifference) observed.add(key);
      if (visibilityRow) {
        try {
          await assertActorCanView(entryKey, person, plan, variants, Object.keys(expectedMap));
        } catch (error) {
          failures.push(`${key} | visibility check: ${error.message}`);
        }
      }
    }
  }
  for (const [key, row] of allowed) {
    if (!observed.has(key)) {
      failures.push(`${key} | unused visibility row (${row.reason})`);
    }
  }
  const summary = `checked ${checked} 403 combinations against ${observed.size} differences`;
  assert.equal(failures.length, 0, `${summary}\n${failures.join('\n')}`);
  assert.ok(checked > 300, `${summary}: expected broad coverage`);
});

test('HIDDEN_AS_CONFLICT entries succeed for a control and hide like a missing target', async () => {
  const cases = [
    { key: 'POST /api/v1/policies/corrections', control: 'agent', denied: 'outsider' },
    { key: 'POST /api/v1/tickets/{uuid}/assist/policy-question', control: 'owner', denied: 'other' },
    { key: 'POST /api/v1/tickets/{uuid}/assist/feedback', control: 'agent', denied: 'outsider' },
    { key: 'POST /api/v1/tickets/{uuid}/handover', control: 'agent', denied: 'outsider' },
    { key: 'POST /api/v1/tickets/{uuid}/related', control: 'agent', denied: 'outsider' },
  ];
  assert.deepEqual(cases.map((item) => item.key).sort(), [...HIDDEN_AS_CONFLICT].sort());
  const failures = [];
  for (const item of cases) {
    const entry = ENTRYPOINTS.find((candidate) => keyOf(candidate) === item.key);
    assert.ok(entry, `missing entry ${item.key}`);
    try {
      const controlPlan = await planFor(world, entry, item.control, { prepare: true });
      const control = await sendPlan(controlPlan, { person: item.control, freshKey: true });
      assert.equal(control.status, 200, `control ${item.control} status ${control.status}: ${control.text.slice(0, 160)}`);

      const hiddenPlan = await planFor(world, entry, item.denied, { prepare: false });
      const hidden = await sendPlan(hiddenPlan);
      assert.equal(hidden.status, 409, `hidden ${item.denied} status ${hidden.status}: ${hidden.text.slice(0, 160)}`);
      const hiddenData = JSON.parse(hidden.text);
      assert.equal(hiddenData.code, 'CONFLICT');
      assert.ok(typeof hiddenData.correlationId === 'string' && hiddenData.correlationId.length > 0,
        `${item.key} hidden correlationId`);
      const ids = idsIn(hiddenPlan);
      assert.ok(ids.length >= 1, `${item.key} hidden plan has no target ID`);
      for (const id of ids) {
        const replacement = randomUUID();
        const missing = await sendPlan(hiddenPlan, {
          path: hiddenPlan.path.split(id).join(replacement),
          body: hiddenPlan.body === undefined ? undefined : hiddenPlan.body.split(id).join(replacement),
          freshKey: true,
        });
        assert.equal(missing.status, 409, `${item.key} missing ${id} status ${missing.status}`);
        const missingData = JSON.parse(missing.text);
        assert.ok(typeof missingData.correlationId === 'string' && missingData.correlationId.length > 0,
          `${item.key} missing correlationId`);
        assert.deepEqual(comparableBody(missingData), comparableBody(hiddenData),
          `${item.key} missing ${id} body differs`);
      }
    } catch (error) {
      failures.push(`${item.key} | ${error.message}`);
    }
  }
  assert.equal(failures.length, 0, failures.join('\n'));
});
