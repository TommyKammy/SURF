import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrapperSource = `import base from '${root}src/index.ts';
import { governanceRoute, auditorReadOnlyGate } from '${root}src/governance.ts';
import { HttpError, json } from '${root}src/http.ts';

const cookie = (request) => /(?:^|;\\s*)surf_session=([a-f\\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}
function actorFor(db, session) {
  return db.prepare(\`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()\`)
    .bind(session).first();
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/v1/')) return base.fetch(request, env);
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    let actor = null;
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin
        && url.pathname !== '/api/v1/local/login') {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      actor = await actorFor(db, session);
      if (!actor) return base.fetch(request, env);
      const ctx = { db, actor, request, correlation, session };
      await auditorReadOnlyGate(ctx);
      if (url.pathname === '/api/v1/governance' || url.pathname.startsWith('/api/v1/governance/')) {
        const response = await governanceRoute(ctx, url);
        if (response) return response;
      }
      return base.fetch(request, env);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      return json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, error.status);
    }
  }
};`;

let app;
let work;
let origin;
let requester;
let agent;
let platformAgent;
let admin;

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'surf-governance-worker-'));
  const wrapper = join(work, 'wrapper.ts');
  const worker = join(work, 'worker.mjs');
  await writeFile(wrapper, wrapperSource);
  await build({
    entryPoints: [wrapper], bundle: true, platform: 'neutral',
    format: 'esm', target: 'es2023', outfile: worker,
  });
  app = await start({
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: work,
  });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (work) await rm(work, { recursive: true, force: true });
});

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

function call(path, cookie, payload, options = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) Object.assign(headers, {
    origin, 'content-type': 'application/json', 'idempotency-key': options.key ?? crypto.randomUUID(),
  });
  return fetch(origin + '/api/v1/' + path, {
    method: options.method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

async function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, options);
}

function count(sql, ...args) {
  return app.db.prepare(sql).bind(...args).first();
}

test('operation reports use the persisted SLA snapshot and current ticket visibility', async () => {
  const mine = await body(await call('reports', requester));
  assert.equal(mine.counts.total, 3);
  assert.equal(mine.counts.unresolved, 2);
  for (const key of ['first_response', 'resolution']) {
    assert.equal(typeof mine.sla[key].denominator, 'number');
    assert.equal(typeof mine.sla[key].achievement_percent, 'number');
  }
  assert.equal(typeof mine.mttr.sample, 'number');

  const adminFiltered = await body(await call(
    'reports?groupId=platform&category=network&assigneeId=platform-agent', admin));
  assert.equal(adminFiltered.counts.total, 1);
  assert.equal(adminFiltered.byGroup[0].group_id, 'platform');
  assert.equal(adminFiltered.byAssignee[0].assignee_id, 'platform-agent');

  const hidden = await body(await call(
    'reports?groupId=platform&category=network&assigneeId=platform-agent', agent));
  assert.equal(hidden.counts.total, 0);

  const zero = await body(await call(
    'reports?from=2999-01-01T00:00:00.000Z&to=2999-01-02T00:00:00.000Z', admin));
  assert.equal(zero.counts.total, 0);
  assert.equal(zero.sla.first_response.denominator, 0);
  assert.equal(zero.sla.resolution.denominator, 0);
  assert.equal(zero.sla.first_response.zero_denominator, true);
  assert.equal(zero.sla.resolution.achievement_percent, 0);
  assert.equal(zero.mttr.sample, 0);
  assert.equal(zero.mttr.hours, null);

  const before = await body(await call(
    'reports?groupId=platform&category=network&assigneeId=platform-agent', admin));
  const currentPolicy = await count('SELECT policy_revision FROM sla_policies WHERE priority = 1');
  const policy = await mutate('sla/policies/1', admin, {
    version: currentPolicy.policy_revision, firstResponseMinutes: 1, resolutionMinutes: 2,
  }, { method: 'PATCH' });
  assert.equal(policy.status, 200, await policy.clone().text());
  const after = await body(await call(
    'reports?groupId=platform&category=network&assigneeId=platform-agent', admin));
  assert.deepEqual(after.sla, before.sla);
  assert.equal(after.mttr.sample, before.mttr.sample);
});

test('dedicated auditor grant is read-only for every mutation and revocation applies to the old session', async () => {
  const granted = await mutate('governance/auditors', admin, {
    userId: 'agent',
    reason: '段階5の監査受入',
    logFrom: '2026-01-01T00:00:00.000Z',
    logTo: '2999-01-01T00:00:00.000Z',
  });
  assert.equal(granted.status, 201, await granted.clone().text());
  const grantBody = await granted.json();
  assert.equal(grantBody.grant.active, true);
  assert.match(grantBody.grant.event_id, /^[a-f0-9-]{36}$/);

  const status = await body(await call('governance/status', agent));
  assert.equal(status.auditor.granted, true);
  assert.equal(status.auditor.read_only, true);
  assert.equal(status.auditor.effective_role, 'auditor');

  const audit = await body(await call('audit', agent));
  assert.ok(Array.isArray(audit.events));
  assert.equal(audit.auditor.read_only, true);
  const readEvidence = await count(`SELECT count(*) AS n FROM governance_access_events
    WHERE actor_id = 'agent' AND action = 'audit.read'`);
  assert.ok(readEvidence.n >= 1);

  const mutations = [
    ['tickets', { title: '監査者は起票不可', description: 'deny', category: 'other', impact: 3, urgency: 3 }, 'POST'],
    ['me/profile', { name: '変更不可' }, 'PATCH'],
    ['users/requester', { version: 1, role: 'agent' }, 'PATCH'],
    ['governance/reviews', {
      title: '監査者は作成不可',
      periodFrom: '2026-12-01T00:00:00.000Z',
      periodTo: '2026-12-02T00:00:00.000Z',
      supervisorId: 'admin',
    }, 'POST'],
    ['governance/auditors', { userId: 'platform-agent' }, 'POST'],
  ];
  for (const [path, payload, method] of mutations) {
    const response = await mutate(path, agent, payload, { method });
    assert.equal(response.status, 403, `${method} ${path}: ${await response.clone().text()}`);
    assert.equal((await response.json()).code, 'AUDITOR_READ_ONLY');
  }

  const revoked = await mutate(`governance/auditors/agent/revoke`, admin, {
    reason: '受入試験の終了',
  });
  assert.equal(revoked.status, 200, await revoked.clone().text());
  assert.equal((await (await call('governance/status', agent)).json()).auditor.granted, false);
  assert.equal((await call('audit', agent)).status, 403);
  assert.equal((await call('governance', agent)).status, 403);

  const writeAgain = await mutate('tickets/c0000000-0000-4000-8000-000000000001/replies',
    agent, { body: '監査権限取消後の通常返信', visibility: 'public' });
  assert.equal(writeAgain.status, 201, await writeAgain.clone().text());
});

test('auditor log range hides older evidence and out-of-range reviews', async () => {
  const review = await body(await mutate('governance/reviews', admin, {
    title: '範囲外の過去棚卸し',
    periodFrom: '2000-01-01T00:00:00.000Z',
    periodTo: '2000-01-02T00:00:00.000Z',
    supervisorId: 'admin',
  }));
  const reviewId = review.review.id;

  const now = Date.now();
  const logFrom = new Date(now - 60_000).toISOString();
  const logTo = new Date(now + 3_600_000).toISOString();
  const ranged = await mutate('governance/auditors', admin, {
    userId: 'platform-agent',
    reason: '過去ログ範囲の試験',
    logFrom,
    logTo,
  });
  assert.equal(ranged.status, 201, await ranged.clone().text());

  const audit = await body(await call(
    'audit?from=2000-01-01T00:00:00.000Z&to=2000-01-02T00:00:00.000Z', platformAgent));
  assert.deepEqual(audit.events, []);
  assert.equal(audit.window.from, logFrom);
  assert.equal(audit.window.to, '2000-01-02T00:00:00.000Z');
  const rangedHidden = await call('governance/reviews/' + reviewId, platformAgent);
  assert.equal(rangedHidden.status, 404);
  const rangedMissing = await call('governance/reviews/' + crypto.randomUUID(), platformAgent);
  assert.equal(rangedMissing.status, 404);
  const rangedHiddenBody = await rangedHidden.json();
  const rangedMissingBody = await rangedMissing.json();
  assert.ok(rangedHiddenBody.correlationId);
  assert.ok(rangedMissingBody.correlationId);
  delete rangedHiddenBody.correlationId;
  delete rangedMissingBody.correlationId;
  assert.deepEqual(rangedHiddenBody, rangedMissingBody);

  const list = await body(await call('governance/reviews', platformAgent));
  assert.ok(list.reviews.every((entry) => entry.period_to >= logFrom));

  const revoked = await mutate('governance/auditors/platform-agent/revoke', admin, {
    reason: '範囲試験の終了',
  });
  assert.equal(revoked.status, 200);
});

test('access review snapshots assignments, requires independent decisions and completes only at zero pending', async () => {
  const created = await mutate('governance/reviews', admin, {
    title: '2026年12月 権限棚卸し',
    periodFrom: '2026-12-01T00:00:00.000Z',
    periodTo: '2026-12-31T23:59:59.999Z',
    supervisorId: 'admin',
  });
  assert.equal(created.status, 201, await created.clone().text());
  const reviewId = (await created.json()).review.id;

  const snapshot = await mutate(`governance/reviews/${reviewId}/snapshot`, admin, {
    userIds: ['requester', 'agent'],
    reason: '担当と権限を固定',
  });
  assert.equal(snapshot.status, 200, await snapshot.clone().text());
  let detail = await body(await call('governance/reviews/' + reviewId, admin));
  assert.equal(detail.subjects.length, 2);
  assert.equal(detail.review.pending_count, 2);
  for (const subject of detail.subjects) {
    assert.match(subject.snapshot_hash, /^[a-f0-9]{64}$/);
    assert.ok(subject.assignment.groups);
    assert.equal(typeof subject.permissions.can_approve, 'boolean');
    assert.ok(subject.audit_link.startsWith('#audit?id='));
  }

  const requesterSubject = detail.subjects.find((subject) => subject.user_id === 'requester');
  const agentSubject = detail.subjects.find((subject) => subject.user_id === 'agent');
  const denied = await mutate(`governance/reviews/${reviewId}/decisions`, requester, {
    subjectId: requesterSubject.id, decision: 'retain', reason: '',
  });
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).code, 'NOT_FOUND');
  const hidden = await mutate(`governance/reviews/${reviewId}/decisions`, requester, {
    subjectId: requesterSubject.id, decision: 'retain', reason: '',
  });
  const malformedHidden = await call(`governance/reviews/${reviewId}/decisions`, requester, { unexpected: true });
  const malformedMissing = await call(
    `governance/reviews/${crypto.randomUUID()}/decisions`, requester, { unexpected: true });
  for (const response of [hidden, malformedHidden, malformedMissing]) {
    assert.equal(response.status, 404);
  }
  const [hiddenBody, malformedHiddenBody, malformedMissingBody] = await Promise.all([
    hidden.json(), malformedHidden.json(), malformedMissing.json(),
  ]);
  for (const body of [hiddenBody, malformedHiddenBody, malformedMissingBody]) delete body.correlationId;
  assert.deepEqual(hiddenBody, malformedHiddenBody);
  assert.deepEqual(malformedHiddenBody, malformedMissingBody);

  const first = await mutate(`governance/reviews/${reviewId}/decisions`, admin, {
    subjectId: requesterSubject.id, decision: 'retain', reason: '',
  });
  assert.equal(first.status, 201, await first.clone().text());
  const early = await mutate(`governance/reviews/${reviewId}/complete`, admin, {
    version: (await first.json()).review.version,
  });
  assert.equal(early.status, 409);
  assert.equal((await early.json()).code, 'REVIEW_PENDING');

  const second = await mutate(`governance/reviews/${reviewId}/decisions`, admin, {
    subjectId: agentSubject.id, decision: 'follow_up', reason: '担当範囲を次期確認',
  });
  assert.equal(second.status, 201, await second.clone().text());
  detail = await body(await call('governance/reviews/' + reviewId, admin));
  assert.equal(detail.review.pending_count, 0);

  const completed = await mutate(`governance/reviews/${reviewId}/complete`, admin, {
    version: detail.review.version,
  });
  assert.equal(completed.status, 200, await completed.clone().text());
  const completedBody = await completed.json();
  assert.equal(completedBody.review.status, 'completed');
  assert.equal(completedBody.completion.subject_count, 2);
  assert.equal(completedBody.completion.decision_count, 2);
  assert.equal(completedBody.completion.summary.decisions.retain, 1);
  assert.equal(completedBody.completion.summary.decisions.follow_up, 1);
  assert.ok(completedBody.completion.audit_link.startsWith('#audit?id='));
  assert.equal((await mutate(`governance/reviews/${reviewId}/decisions`, admin, {
    subjectId: agentSubject.id, decision: 'revoke', reason: '再判断',
  })).status, 409);

  const independent = await body(await mutate('governance/reviews', admin, {
    title: '監督者と対象者の独立性',
    periodFrom: '2026-12-01T00:00:00.000Z',
    periodTo: '2026-12-31T23:59:59.999Z',
    supervisorId: 'agent',
  }));
  const independentId = independent.review.id;
  const selfSnapshot = await mutate(`governance/reviews/${independentId}/snapshot`, admin, {
    userIds: ['agent'],
  });
  assert.equal(selfSnapshot.status, 400);
  const otherSnapshot = await mutate(`governance/reviews/${independentId}/snapshot`, admin, {
    userIds: ['requester'],
  });
  assert.equal(otherSnapshot.status, 200, await otherSnapshot.clone().text());
  const otherDetail = await body(await call('governance/reviews/' + independentId, admin));
  const otherSubject = otherDetail.subjects[0];
  const notSupervisor = await mutate(`governance/reviews/${independentId}/decisions`, admin, {
    subjectId: otherSubject.id, decision: 'retain', reason: '',
  });
  assert.equal(notSupervisor.status, 403);
  assert.equal((await notSupervisor.json()).code, 'REVIEW_SUPERVISOR_REQUIRED');
  const supervisorDecision = await mutate(`governance/reviews/${independentId}/decisions`, agent, {
    subjectId: otherSubject.id, decision: 'retain', reason: '',
  });
  assert.equal(supervisorDecision.status, 201, await supervisorDecision.clone().text());
});

test('retention reports conditions and append-only guards without a delete path', async () => {
  const retention = await body(await call('governance/retention', admin));
  assert.ok(retention.policies.length >= 5);
  const audit = retention.policies.find((policy) => policy.id === 'audit');
  const tickets = retention.policies.find((policy) => policy.id === 'ticket');
  assert.equal(audit.retention_days, 1825);
  assert.equal(tickets.retention_days, 1825);
  assert.equal(audit.deletion_api, false);
  assert.equal(audit.application_mutation, 'forbidden');
  assert.ok(retention.guards.some((guard) => guard.table === 'operations'
    && guard.update_blocked && guard.delete_blocked));
  assert.ok(retention.guards.some((guard) => guard.table === 'governance_review_decisions'
    && guard.update_blocked && guard.delete_blocked));

  await assert.rejects(() => app.db.prepare(
    `UPDATE operations SET action = 'tampered' WHERE event_id = (SELECT event_id FROM operations LIMIT 1)`
  ).run(), /Append-only|immutable/i);
  await assert.rejects(() => app.db.prepare(
    `UPDATE governance_reviews SET title = 'tampered'`
  ).run(), /immutable/i);
  await assert.rejects(() => app.db.prepare(
    'DELETE FROM governance_review_decisions'
  ).run(), /Append-only/i);
  await assert.rejects(() => app.db.prepare(
    'DELETE FROM governance_access_events'
  ).run(), /Append-only/i);
});

test('restore reconciliation compares counts, ACL and history without rewriting the report', async () => {
  const users = await count('SELECT count(*) AS n FROM users');
  const tickets = await count('SELECT count(*) AS n FROM tickets');
  const now = new Date().toISOString();
  const reportId = crypto.randomUUID();
  const acl = await app.db.prepare(`SELECT id,role,active,department,manager_id,authz_version
    FROM users ORDER BY id`).all();
  const groups = await app.db.prepare(`SELECT id,active,successor_id
    FROM support_groups ORDER BY id`).all();
  const memberships = await app.db.prepare(`SELECT user_id,group_id
    FROM memberships ORDER BY user_id,group_id`).all();
  const departments = await app.db.prepare(`SELECT id,title,parent_id,head_user_id
    FROM departments ORDER BY id`).all();
  const insertReport = (id, counts, generatedAt = now) => app.db.prepare(`INSERT INTO restore_reports
    (id,backup_id,label,status,generated_at,restored_at,source_created_at,format_version,
     schema_version,target_path,manifest_sha256,payload_sha256,source_tree_sha256,summary_json,
     counts_json,attachments_json,acl_json,search_json,history_json,checks_json,report_json,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'backup-' + id, '隔離復元', 'verified', generatedAt, generatedAt, generatedAt, 1, 1,
    '/tmp/surf-governance-restored', 'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64),
    JSON.stringify({ status: 'verified', failed: 0 }),
    JSON.stringify(counts),
    JSON.stringify({ counts: { total: 0, approved: 0, pending: 0, rejected: 0, approved_bytes: 0 } }),
    JSON.stringify({
      users: acl.results, groups: groups.results,
      memberships: memberships.results, departments: departments.results,
    }),
    JSON.stringify({ digest: null }),
    JSON.stringify({}),
    JSON.stringify([{ id: 'restored', status: 'pass' }]),
    JSON.stringify({}),
    generatedAt,
  ).run();

  await insertReport(reportId, { users: users.n, tickets: tickets.n });
  let restore = await body(await call('governance/restore', admin));
  assert.equal(restore.latest.report_id, reportId);
  assert.equal(restore.latest.status, 'match');
  assert.ok(restore.latest.checks.some((entry) => entry.id === 'database.tables'
    && entry.status === 'pass'));
  assert.ok(restore.latest.checks.some((entry) => entry.id === 'acl'
    && entry.status === 'pass'));
  assert.ok(restore.latest.checks.some((entry) => entry.id === 'database.history'));
  assert.ok(restore.latest.checks.some((entry) => entry.id === 'attachments.bytes'
    && entry.status === 'unverifiable'));

  const verified = await mutate('governance/restore/verify', admin, { reportId });
  assert.equal(verified.status, 201, await verified.clone().text());
  const verifiedBody = await verified.json();
  assert.equal(verifiedBody.reconciliation.status, 'match');
  assert.match(verifiedBody.check_id, /^[a-f0-9-]{36}$/);

  const mismatchId = crypto.randomUUID();
  await insertReport(mismatchId, { users: Number(users.n) + 1, tickets: tickets.n },
    new Date(Date.now() + 60_000).toISOString());
  restore = await body(await call('governance/restore', admin));
  assert.equal(restore.latest.report_id, mismatchId);
  assert.equal(restore.latest.status, 'mismatch');
  assert.ok(restore.latest.checks.some((entry) => entry.id === 'database.tables'
    && entry.status === 'fail'));

  const granted = await mutate('governance/auditors', admin, {
    userId: 'platform-agent', reason: '復元照合の読取試験',
  });
  assert.equal(granted.status, 201);
  const read = await body(await call('governance/restore', platformAgent));
  assert.equal(read.latest.status, 'mismatch');
  assert.equal((await mutate('governance/restore/verify', platformAgent, { reportId })).status, 403);
  await mutate('governance/auditors/platform-agent/revoke', admin, { reason: '試験終了' });
});

test('governance UI module is import-safe and renders zero-denominator, review and restore parts', async () => {
  const ui = await import('../public/governance-ui.js');
  for (const name of ['renderOperationsReport', 'renderAccessReview', 'renderGovernanceOverview',
    'renderRetentionReport', 'renderRestoreReconciliation', 'renderAuditorGrant', 'mountGovernance']) {
    assert.equal(typeof ui[name], 'function', name);
  }
  const zero = ui.renderOperationsReport({
    filters: { from: 'A', to: 'B' },
    summary: { target_count: 0, resolved_count: 0, unresolved_count: 0 },
    counts: { total: 0, unresolved: 0, resolved_total: 0, mttr_hours: null },
    sla: {
      first_response: { met: 0, denominator: 0, achievement_percent: 0, breached_open: 0, open: 0 },
      resolution: { met: 0, denominator: 0, achievement_percent: 0, breached_open: 0, open: 0 },
    },
    mttr: { sample: 0, hours: null },
    byCategory: [], byGroup: [], byAssignee: [],
  });
  assert.match(zero, /母数0件/);
  assert.match(zero, /0 \/ 0/);
  const review = ui.renderAccessReview({
    review: { title: '棚卸し', status: 'in_review', subject_count: 1, decision_count: 0 },
    subjects: [{
      id: 's1', user_id: 'requester', name: '佐藤', role: 'requester', active: true,
      snapshot_hash: 'a'.repeat(64), audit_link: '#audit?id=1',
      assignment: { groups: [] }, permissions: { auditor: null },
    }],
    pending_count: 1,
    can: { decide: true, complete: false },
  });
  assert.match(review, /未判断 1 名/);
  assert.match(review, /data-decision="retain"/);
  const restore = ui.renderRestoreReconciliation({
    status: 'match', target_path: '/tmp/restore', generated_at: '2026-12-09T00:00:00.000Z',
    checks: [{ id: 'database.tables', label: '件数', status: 'pass' }],
  });
  assert.match(restore, /件数/);
});
