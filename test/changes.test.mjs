import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const vpn = 'c0000000-0000-4000-8000-000000000001';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';

// Stage 5 is mounted in front of the real worker so the test exercises the
// documented /api/v1/changes routes, sessions, loopback and static delivery
// without editing the shared src/index.ts or public/app.js.
const workerSource = String.raw`
import index from './src/index.ts';
import { changesRoute } from './src/changes.ts';
import { HttpError, json } from './src/http.ts';

const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function harden(response) {
  const hardened = new Response(response.body, response);
  hardened.headers.set('content-security-policy', policy);
  hardened.headers.set('x-content-type-options', 'nosniff');
  hardened.headers.set('referrer-policy', 'no-referrer');
  return hardened;
}
function cookie(request) {
  return /(?:^|;\s*)surf_session=([a-f\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
}
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function actorFor(db, session) {
  return db.prepare("SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()").bind(session).first();
}
function changePath(pathname) {
  return pathname === '/api/v1/changes' || pathname.startsWith('/api/v1/changes/') ||
    /^\/api\/v1\/(tickets|assets)\/[0-9a-f-]{36}\/changes$/.test(pathname);
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!changePath(url.pathname)) return index.fetch(request, env);
    const host = request.headers.get('host');
    if (!local.test(url.host) || (host !== null && !local.test(host))) return new Response(null, { status: 421 });
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    let actor = null;
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      const session = await digest(cookie(request));
      actor = await actorFor(db, session);
      if (!actor) throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
      const response = await changesRoute({ db, actor, request, correlation, session }, url);
      if (!response) throw new HttpError(404, 'NOT_FOUND', '対象を表示できません。');
      const current = await actorFor(db, session);
      if (!current || current.authz_version !== actor.authz_version) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'サインインが必要です。');
      }
      return harden(response);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if ([401, 403, 404, 409, 500].includes(error.status)) {
        try {
          await db.prepare('INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at) VALUES (?,?,?,?,?)')
            .bind(correlation, actor ? actor.id : null, url.pathname.split('/')[3] ?? 'changes', error.code, new Date().toISOString()).run();
        } catch { /* keep the original error */ }
      }
      return harden(json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, error.status));
    }
  },
};
`;

let app;
let dir;
let origin;
let requester;
let agent;
let platformAgent;
let admin;
let manager;
let serviceOwner;
const ids = {};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-changes-test-'));
  const worker = join(dir, 'worker.mjs');
  await build({
    stdin: {
      contents: workerSource,
      resolveDir: root,
      sourcefile: join(dir, 'worker.ts'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    outfile: worker,
    logLevel: 'silent',
  });
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: dir,
  });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin, manager, serviceOwner] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin', 'manager', 'service-owner'].map(login),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, { method, key, from = origin } = {}) {
  const headers = { origin: from };
  if (cookie) headers.cookie = cookie;
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (key) headers['idempotency-key'] = key;
  return fetch(origin + '/api/v1/' + path, {
    method: method ?? (payload === undefined ? 'GET' : 'POST'),
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

function mutate(path, cookie, payload, options = {}) {
  return call(path, cookie, payload, { key: crypto.randomUUID(), ...options });
}

async function login(persona) {
  const response = await call('local/login', null, { persona }, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function failed(response, status) {
  assert.equal(response.status, status);
  return response.json();
}

async function detail(cookie, id) {
  return body(await call('changes/' + id, cookie));
}

async function count(sql, ...args) {
  return Number((await app.db.prepare(sql).bind(...args).first())?.n ?? 0);
}

function planPayload(overrides = {}) {
  const now = Date.now();
  return {
    title: 'VPN 認証設定の更新 <script>alert(1)</script>',
    purpose: '認証タイムアウトを調整し、接続確認後に段階適用します。',
    impact: 'VPN 利用者全体。設定は監視付きで切り替えます。',
    risk: 'medium',
    implementationPlan: '設定変更後にテスト端末から接続確認します。',
    testPlan: '本社・在宅の2端末で認証、再接続、タイムアウトを確認します。',
    backoutPlan: '旧設定に戻し、接続確認が取れるまで監視します。',
    plannedStart: new Date(now - 5 * 60_000).toISOString(),
    plannedEnd: new Date(now + 2 * 3600_000).toISOString(),
    ticketId: vpn,
    assetIds: [ids.pc],
    ownerId: 'agent',
    approverId: 'manager',
    reviewerId: 'service-owner',
    reason: '段階5の受入試験',
    ...overrides,
  };
}

test('change management, independent approval, execution and review', async (t) => {
  await t.test('creates the stage 4 assets used by the change tests', async () => {
    const pc = await body(await mutate('assets', admin, {
      assetTag: 'CHG-PC-1', name: '変更対象ノートPC', category: 'device', status: 'in_use',
      groupId: 'helpdesk', assignedUserId: 'requester', serialNumber: 'CHG-SN-1',
      location: '東京本社',
    }));
    ids.pc = pc.targetId;
    const server = await body(await mutate('assets', admin, {
      assetTag: 'CHG-SRV-1', name: '変更対象サーバー', category: 'service', status: 'in_use',
      groupId: 'platform', assignedUserId: 'platform-agent',
    }));
    ids.server = server.targetId;
    assert.equal((await call('assets/' + ids.pc, platformAgent)).status, 404);
    assert.equal((await call('assets/' + ids.server, agent)).status, 404);
  });

  await t.test('creates once, replays, scopes reads and refuses unapproved execution', async () => {
    const payload = planPayload();
    const key = crypto.randomUUID();
    const createdResponse = await mutate('changes', admin, payload, { key });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    assert.equal(created.replay, false);
    assert.match(created.number, /^CHG-\d{6}$/);
    assert.equal(created.state, 'draft');
    assert.equal(created.revision, 1);
    assert.ok(created.eventId);
    ids.change1 = created.targetId;

    const replay = await mutate('changes', admin, payload, { key });
    assert.equal(replay.status, 200);
    const replayed = await replay.json();
    assert.equal(replayed.replay, true);
    assert.equal(replayed.targetId, ids.change1);
    assert.equal(await count('SELECT count(*) AS n FROM changes'), 1);
    assert.equal(await count('SELECT count(*) AS n FROM change_revisions WHERE change_id = ?', ids.change1), 1);
    assert.equal((await mutate('changes', admin, { ...payload, title: 'different' }, { key })).status, 409);

    assert.equal((await call('changes', requester)).status, 403);
    assert.equal((await call('changes/' + ids.change1, platformAgent)).status, 404);
    assert.equal((await call('changes/' + ids.change1, requester)).status, 404);
    const agentList = await body(await call('changes', agent));
    assert.equal(agentList.changes.some((change) => change.id === ids.change1), true);
    const managerList = await body(await call('changes', manager));
    assert.equal(managerList.changes.some((change) => change.id === ids.change1), true);
    const platformList = await body(await call('changes', platformAgent));
    assert.equal(platformList.changes.some((change) => change.id === ids.change1), false);

    const view = await detail(admin, ids.change1);
    assert.equal(view.change.assets[0].id, ids.pc);
    assert.equal(view.change.ticket.id, vpn);
    assert.equal(view.change.availableActions.includes('submit'), true);
    assert.equal(view.change.availableActions.includes('decision'), false);
    assert.equal(view.change.snapshot.title, payload.title);
    assert.equal(view.change.assets[0].canOpen, true);

    const ticketView = await body(await call('tickets/' + vpn + '/changes', agent));
    assert.equal(ticketView.changes.some((change) => change.id === ids.change1), true);
    assert.equal(ticketView.canCreate, true);
    const requesterTicketView = await body(await call('tickets/' + vpn + '/changes', requester));
    assert.deepEqual(requesterTicketView.changes, []);
    assert.equal(requesterTicketView.canCreate, false);
    assert.equal((await call('tickets/' + vpn + '/changes', platformAgent)).status, 404);
    const assetView = await body(await call('assets/' + ids.pc + '/changes', agent));
    assert.equal(assetView.changes.some((change) => change.id === ids.change1), true);
    assert.equal((await call('assets/' + ids.pc + '/changes', platformAgent)).status, 404);

    const approvalId = crypto.randomUUID();
    const hash = '0'.repeat(64);
    assert.equal((await mutate('changes/' + ids.change1 + '/schedule', admin, {
      version: 1, approvalId, snapshotHash: hash, conflictIds: [],
    })).status, 409);
    assert.equal((await mutate('changes/' + ids.change1 + '/start', admin, {
      version: 1, approvalId, snapshotHash: hash,
    })).status, 409);
    assert.equal((await mutate('changes/' + ids.change1 + '/result', agent, {
      version: 1, approvalId, snapshotHash: hash, outcome: 'completed',
      summary: 'unapproved', testResults: 'none', externalChanges: 0,
    })).status, 409);
    assert.equal(await count("SELECT count(*) AS n FROM operations WHERE action LIKE 'change.start'"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM operations WHERE action LIKE 'change.result'"), 0);
    assert.equal(await count('SELECT count(*) AS n FROM change_results'), 0);
  });

  await t.test('rejects self approval, records independent decisions and requires reapproval after edits', async () => {
    const self = planPayload({ approverId: 'agent' });
    assert.equal((await mutate('changes', admin, self)).status, 400);
    const creatorApprover = planPayload({ approverId: 'admin' });
    assert.equal((await mutate('changes', admin, creatorApprover)).status, 400);
    const ownerReviewer = planPayload({ reviewerId: 'agent' });
    assert.equal((await mutate('changes', admin, ownerReviewer)).status, 400);

    const submitted = await body(await mutate('changes/' + ids.change1 + '/submit', admin, { version: 1 }));
    assert.equal(submitted.state, 'review');
    const review = await detail(manager, ids.change1);
    assert.equal(review.readiness.issues.length, 0);
    assert.equal(review.change.availableActions.includes('decision'), true);
    const approvalId = review.change.currentApprovalId;
    const snapshotHash = review.change.snapshotHash;
    const version = review.change.version;
    assert.ok(approvalId);
    assert.match(snapshotHash, /^[a-f0-9]{64}$/);

    assert.equal((await mutate('changes/' + ids.change1 + '/decision', agent, {
      version, decision: 'approve', reason: '', approvalId, snapshotHash,
    })).status, 403);
    assert.equal((await mutate('changes/' + ids.change1 + '/decision', admin, {
      version, decision: 'approve', reason: '', approvalId, snapshotHash,
    })).status, 403);

    const inbox = await body(await call('changes/inbox', manager));
    assert.equal(inbox.counts.pending, 1);
    assert.equal(inbox.pending[0].id, ids.change1);

    const decisionKey = crypto.randomUUID();
    const decisionPayload = {
      version, decision: 'approve', reason: '影響と切戻しを確認しました。', approvalId, snapshotHash,
    };
    const decided = await body(await mutate('changes/' + ids.change1 + '/decision', manager,
      decisionPayload, { key: decisionKey }));
    assert.equal(decided.state, 'approved');
    assert.ok(decided.decisionId);
    const decisionReplay = await body(await mutate('changes/' + ids.change1 + '/decision', manager,
      decisionPayload, { key: decisionKey }));
    assert.equal(decisionReplay.replay, true);
    assert.equal(decisionReplay.decisionId, decided.decisionId);
    assert.equal(await count('SELECT count(*) AS n FROM change_decisions WHERE change_id = ?', ids.change1), 1);
    assert.equal((await mutate('changes/' + ids.change1 + '/decision', manager,
      { ...decisionPayload, reason: 'changed payload' }, { key: decisionKey })).status, 409);
    assert.equal((await mutate('changes/' + ids.change1 + '/decision', manager,
      { ...decisionPayload, reason: 'second decision' })).status, 409);

    const approved = await detail(admin, ids.change1);
    const edited = await body(await mutate('changes/' + ids.change1, admin, {
      version: approved.change.version,
      title: 'VPN 認証設定の更新（計画変更）',
      purpose: '対象の資産状態を確認したうえで、認証タイムアウトを調整します。',
      reason: '対象と計画を更新',
    }, { method: 'PATCH' }));
    assert.equal(edited.state, 'draft');
    assert.equal(edited.revision, 2);
    assert.equal(edited.approvalCleared, true);
    const afterEdit = await detail(admin, ids.change1);
    assert.equal(afterEdit.change.currentApprovalId, null);
    assert.equal(afterEdit.revisions.length, 2);
    assert.equal(afterEdit.approvals.length, 1);
    assert.equal((await mutate('changes/' + ids.change1 + '/start', admin, {
      version: edited.version, approvalId, snapshotHash,
    })).status, 409);
    assert.equal(await count("SELECT count(*) AS n FROM operations WHERE action = 'change.start'"), 0);
  });

  await t.test('invalidates approval when a stage 4 target changes and recovers through reapproval', async () => {
    let current = await detail(admin, ids.change1);
    assert.equal(current.change.state, 'draft');
    const resubmitted = await body(await mutate('changes/' + ids.change1 + '/submit', admin,
      { version: current.change.version }));
    assert.equal(resubmitted.state, 'review');
    assert.notEqual(resubmitted.approvalId, current.change.currentApprovalId);

    current = await detail(manager, ids.change1);
    const approved = await body(await mutate('changes/' + ids.change1 + '/decision', manager, {
      version: current.change.version,
      decision: 'approve',
      reason: '変更後の計画を承認',
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    }));
    assert.equal(approved.state, 'approved');

    current = await detail(admin, ids.change1);
    const scheduled = await body(await mutate('changes/' + ids.change1 + '/schedule', admin, {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
      conflictIds: [],
    }));
    assert.equal(scheduled.state, 'scheduled');

    const asset = await body(await call('assets/' + ids.pc, admin));
    await body(await mutate('assets/' + ids.pc, admin, {
      version: asset.asset.version,
      status: 'maintenance',
      notes: '変更承認後に保守状態へ更新',
    }, { method: 'PATCH' }));
    const changed = await detail(admin, ids.change1);
    assert.equal(changed.readiness.issues.some((issue) => issue.code === 'TARGET_CHANGED'), true);
    const refusal = await failed(await mutate('changes/' + ids.change1 + '/start', admin, {
      version: changed.change.version,
      approvalId: changed.change.currentApprovalId,
      snapshotHash: changed.change.snapshotHash,
    }), 409);
    assert.equal(refusal.code, 'REAPPROVAL_REQUIRED');
    assert.equal(await count("SELECT count(*) AS n FROM operations WHERE action = 'change.start'"), 0);

    const refreshed = await body(await mutate('changes/' + ids.change1, admin, {
      version: changed.change.version,
      purpose: '対象資産の保守状態を確認し、認証タイムアウトを調整します。',
      reason: '対象資産の変更を反映して再承認',
    }, { method: 'PATCH' }));
    assert.equal(refreshed.state, 'draft');
    assert.equal(refreshed.revision, 3);

    current = await detail(admin, ids.change1);
    await body(await mutate('changes/' + ids.change1 + '/submit', admin, { version: current.change.version }));
    current = await detail(manager, ids.change1);
    await body(await mutate('changes/' + ids.change1 + '/decision', manager, {
      version: current.change.version,
      decision: 'approve',
      reason: '対象変更後の計画を再承認',
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    }));
    current = await detail(admin, ids.change1);
    await body(await mutate('changes/' + ids.change1 + '/schedule', admin, {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
      conflictIds: [],
    }));

    // The second change overlaps the same asset and window. It can only be
    // scheduled after the operator confirms the current conflict set.
    const second = await body(await mutate('changes', admin, planPayload({
      title: 'VPN 認証設定の第2段階',
      purpose: '同じ資産の認証設定を続けて更新します。',
      reason: '競合確認試験',
    })));
    ids.change2 = second.targetId;
    await body(await mutate('changes/' + ids.change2 + '/submit', admin, { version: 1 }));
    const secondReview = await detail(manager, ids.change2);
    await body(await mutate('changes/' + ids.change2 + '/decision', manager, {
      version: secondReview.change.version,
      decision: 'approve',
      reason: '重複予定を確認して承認',
      approvalId: secondReview.change.currentApprovalId,
      snapshotHash: secondReview.change.snapshotHash,
    }));
    let secondApproved = await detail(admin, ids.change2);
    const conflictResponse = await failed(await mutate('changes/' + ids.change2 + '/schedule', admin, {
      version: secondApproved.change.version,
      approvalId: secondApproved.change.currentApprovalId,
      snapshotHash: secondApproved.change.snapshotHash,
      conflictIds: [],
    }), 409);
    assert.equal(conflictResponse.code, 'CONFLICT');
    assert.equal(secondApproved.readiness.conflicts.some((conflict) => conflict.id === ids.change1), true);
    const conflictList = await body(await call('changes/conflicts?' + new URLSearchParams({
      from: secondApproved.change.plannedStart,
      to: secondApproved.change.plannedEnd,
      assetIds: ids.pc,
      excludeId: ids.change2,
    }), admin));
    assert.equal(conflictList.conflicts.some((conflict) => conflict.id === ids.change1), true);
    const secondScheduled = await body(await mutate('changes/' + ids.change2 + '/schedule', admin, {
      version: secondApproved.change.version,
      approvalId: secondApproved.change.currentApprovalId,
      snapshotHash: secondApproved.change.snapshotHash,
      conflictIds: [ids.change1],
    }));
    assert.equal(secondScheduled.state, 'scheduled');
  });

  await t.test('starts once under concurrency, records results and requires an independent reviewer', async () => {
    const current = await detail(admin, ids.change1);
    const payload = {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    };
    const [first, second] = await Promise.all([
      mutate('changes/' + ids.change1 + '/start', admin, payload),
      mutate('changes/' + ids.change1 + '/start', admin, payload),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 409]);
    const firstBody = await (first.status === 200 ? first : second).json();
    assert.equal(firstBody.state, 'in_progress');

    let running = await detail(admin, ids.change1);
    assert.equal(running.change.state, 'in_progress');
    assert.ok(running.change.startedAt);

    const resultKey = crypto.randomUUID();
    const resultPayload = {
      version: running.change.version,
      approvalId: running.change.currentApprovalId,
      snapshotHash: running.change.snapshotHash,
      outcome: 'completed',
      summary: '認証タイムアウトを更新し、接続確認に成功した。',
      testResults: '本社・在宅の2端末で認証と再接続を確認。',
      backoutSummary: '',
      externalChanges: 0,
    };
    const result = await body(await mutate('changes/' + ids.change1 + '/result', agent,
      resultPayload, { key: resultKey }));
    assert.equal(result.state, 'completed');
    assert.ok(result.resultId);
    const resultReplay = await body(await mutate('changes/' + ids.change1 + '/result', agent,
      resultPayload, { key: resultKey }));
    assert.equal(resultReplay.replay, true);
    assert.equal(resultReplay.resultId, result.resultId);
    assert.equal(await count('SELECT count(*) AS n FROM change_results WHERE change_id = ?', ids.change1), 1);

    assert.equal((await mutate('changes/' + ids.change1 + '/review', agent, {
      version: resultReplay.version ?? (await detail(admin, ids.change1)).change.version,
      decision: 'accepted', rootCause: 'none', lessons: 'none', prevention: 'none',
    })).status, 403);
    const completed = await detail(admin, ids.change1);
    const reviewKey = crypto.randomUUID();
    const reviewPayload = {
      version: completed.change.version,
      decision: 'accepted',
      rootCause: '設定値の調整のみで、想定どおりの結果だった。',
      lessons: '実施前の対象資産バージョン確認が有効だった。',
      prevention: '次回も承認時のスナップショットと実資産の版を照合する。',
    };
    const reviewed = await body(await mutate('changes/' + ids.change1 + '/review', serviceOwner,
      reviewPayload, { key: reviewKey }));
    assert.equal(reviewed.state, 'reviewed');
    assert.ok(reviewed.reviewId);
    const reviewReplay = await body(await mutate('changes/' + ids.change1 + '/review', serviceOwner,
      reviewPayload, { key: reviewKey }));
    assert.equal(reviewReplay.replay, true);
    assert.equal(reviewReplay.reviewId, reviewed.reviewId);
    assert.equal(await count('SELECT count(*) AS n FROM change_reviews WHERE change_id = ?', ids.change1), 1);

    const reviewDetail = await detail(admin, ids.change1);
    assert.equal(reviewDetail.change.state, 'reviewed');
    assert.equal(reviewDetail.result.outcome, 'completed');
    assert.equal(reviewDetail.review.decision, 'accepted');
    assert.ok(reviewDetail.result.event_id);
    assert.ok(reviewDetail.review.event_id);
    assert.equal(reviewDetail.audit.some((event) => event.event_id === reviewDetail.review.event_id), true);
    const decision = reviewDetail.approvals.find((approval) => approval.decision);
    assert.ok(decision.decision.eventId);
    assert.equal(reviewDetail.audit.some((event) => event.event_id === decision.decision.eventId), true);

    const audit = await body(await call('changes/' + ids.change1 + '/audit', admin));
    assert.equal(audit.audit.some((event) => event.action === 'change.decision'), true);
    assert.equal(audit.audit.some((event) => event.action === 'change.result'), true);
    assert.equal(audit.audit.some((event) => event.action === 'change.review'), true);
    const globalAudit = await body(await call('audit', admin));
    for (const action of ['change.decision', 'change.result', 'change.review']) {
      assert.equal(globalAudit.events.some((event) => event.action === action && event.target_id === ids.change1), true);
    }
    const decisionRow = await app.db.prepare('SELECT event_id FROM change_decisions WHERE change_id = ?').bind(ids.change1).first();
    const decisionAudit = await app.db.prepare('SELECT detail FROM operations WHERE event_id = ?').bind(decisionRow.event_id).first();
    assert.equal(JSON.parse(decisionAudit.detail).changeId, ids.change1);
    await assert.rejects(app.db.prepare('UPDATE change_decisions SET reason = ? WHERE change_id = ?')
      .bind('rewritten', ids.change1).run());
    await assert.rejects(app.db.prepare('DELETE FROM change_revisions WHERE change_id = ?')
      .bind(ids.change1).run());
    await assert.rejects(app.db.prepare('UPDATE change_reviews SET decision = ? WHERE change_id = ?')
      .bind('follow_up', ids.change1).run());

    const ownerInbox = await body(await call('changes/inbox', agent));
    assert.equal(ownerInbox.assignee.id, 'agent');
    assert.equal(ownerInbox.schedule.some((change) => change.id === ids.change2), true);
    const reviewerInbox = await body(await call('changes/inbox', serviceOwner));
    assert.equal(reviewerInbox.reviewQueue.some((change) => change.id === ids.change1), false);
    const projected = await body(await call('changes/inbox?assignee=agent', admin));
    assert.equal(projected.assignee.id, 'agent');
    assert.equal((await call('changes/inbox?assignee=manager', agent)).status, 403);
  });

  await t.test('records failure, rolls back and keeps the review independent from the executor', async () => {
    let current = await detail(admin, ids.change2);
    assert.equal(current.change.state, 'scheduled');
    const started = await body(await mutate('changes/' + ids.change2 + '/start', agent, {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    }));
    assert.equal(started.state, 'in_progress');
    const mutableAsset = await body(await call('assets/' + ids.pc, admin));
    await body(await mutate('assets/' + ids.pc, admin, {
      version: mutableAsset.asset.version,
      notes: '実施中に更新された資産情報',
    }, { method: 'PATCH' }));
    current = await detail(admin, ids.change2);
    assert.equal(current.readiness.issues.some((issue) => issue.code === 'TARGET_CHANGED'), false);
    const versionBefore = current.change.version;
    const resultKey = crypto.randomUUID();
    const resultPayload = {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
      outcome: 'failed',
      summary: 'atomic fail',
      testResults: '接続確認に失敗した。',
      backoutSummary: '',
      externalChanges: 0,
    };
    await app.db.prepare(`CREATE TRIGGER test_abort_change_result BEFORE INSERT ON change_results
      WHEN NEW.summary = 'atomic fail' BEGIN SELECT RAISE(ABORT, 'test'); END`).run();
    let aborted;
    try {
      aborted = await mutate('changes/' + ids.change2 + '/result', agent, resultPayload, { key: resultKey });
    } finally {
      await app.db.prepare('DROP TRIGGER test_abort_change_result').run();
    }
    assert.equal(aborted.status, 500);
    const afterAbort = await detail(admin, ids.change2);
    assert.equal(afterAbort.change.state, 'in_progress');
    assert.equal(afterAbort.change.version, versionBefore);
    assert.equal(afterAbort.result, null);
    assert.equal(await count('SELECT count(*) AS n FROM operations WHERE operation_id = ?', resultKey), 0);
    assert.equal(await count('SELECT count(*) AS n FROM change_results WHERE change_id = ?', ids.change2), 0);

    const result = await body(await mutate('changes/' + ids.change2 + '/result', agent,
      resultPayload, { key: resultKey }));
    assert.equal(result.state, 'failed');
    const failedDetail = await detail(admin, ids.change2);
    assert.equal(failedDetail.result.outcome, 'failed');
    assert.equal(failedDetail.result.backout_performed, 0);

    assert.equal((await mutate('changes/' + ids.change2 + '/review', agent, {
      version: failedDetail.change.version,
      decision: 'follow_up', rootCause: '実行者の自己レビュー',
      lessons: '不可', prevention: '不可',
    })).status, 403);
    const backout = await body(await mutate('changes/' + ids.change2 + '/backout', agent, {
      version: failedDetail.change.version,
      status: 'completed',
      summary: '旧設定へ戻し、接続確認が回復した。',
    }));
    assert.equal(backout.state, 'rolled_back');
    const rolledBack = await detail(admin, ids.change2);
    assert.equal(rolledBack.backouts.length, 1);
    assert.equal(rolledBack.backouts[0].status, 'completed');
    assert.equal((await mutate('changes/' + ids.change2 + '/backout', agent, {
      version: rolledBack.change.version, status: 'completed', summary: 'duplicate',
    })).status, 409);

    const reviewed = await body(await mutate('changes/' + ids.change2 + '/review', serviceOwner, {
      version: rolledBack.change.version,
      decision: 'follow_up',
      rootCause: '設定反映後に認証が失敗した。',
      lessons: '切戻しを先に確認すべきだった。',
      prevention: '次回は切戻し手順を同時に準備して承認する。',
    }));
    assert.equal(reviewed.state, 'reviewed');
    const final = await detail(admin, ids.change2);
    assert.equal(final.change.state, 'reviewed');
    assert.equal(final.review.decision, 'follow_up');
    assert.equal(final.result.outcome, 'failed');
    assert.equal(final.audit.some((event) => event.action === 'change.backout'), true);
  });

  await t.test('blocks the person who recorded the result from reviewing it', async () => {
    const fifth = await body(await mutate('changes', admin, planPayload({
      title: '自己レビューの拒否',
      purpose: '実施記録者と事後レビュー担当者の分離を確認します。',
      reviewerId: 'admin',
      reason: '独立レビュー試験',
    })));
    await body(await mutate('changes/' + fifth.targetId + '/submit', admin, { version: 1 }));
    let current = await detail(manager, fifth.targetId);
    await body(await mutate('changes/' + fifth.targetId + '/decision', manager, {
      version: current.change.version,
      decision: 'approve',
      reason: '独立レビュー条件を確認して承認',
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    }));
    current = await detail(admin, fifth.targetId);
    await body(await mutate('changes/' + fifth.targetId + '/schedule', admin, {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
      conflictIds: [],
    }));
    current = await detail(admin, fifth.targetId);
    await body(await mutate('changes/' + fifth.targetId + '/start', admin, {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    }));
    current = await detail(admin, fifth.targetId);
    await body(await mutate('changes/' + fifth.targetId + '/result', admin, {
      version: current.change.version,
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
      outcome: 'completed',
      summary: '管理者が実施記録を保存した。',
      testResults: '確認済み。',
      backoutSummary: '',
      externalChanges: 0,
    }));
    const completed = await detail(admin, fifth.targetId);
    assert.equal(completed.change.state, 'completed');
    assert.equal(completed.change.canReview, false);
    assert.equal(completed.change.availableActions.includes('review'), false);
    const adminInbox = await body(await call('changes/inbox', admin));
    assert.equal(adminInbox.reviewQueue.some((item) => item.id === fifth.targetId), false);
    assert.equal((await mutate('changes/' + fifth.targetId + '/review', admin, {
      version: completed.change.version,
      decision: 'accepted',
      rootCause: '記録者本人',
      lessons: '分離が必要',
      prevention: '別担当者がレビューする',
    })).status, 403);
    assert.equal((await mutate('changes/' + fifth.targetId + '/review', agent, {
      version: completed.change.version,
      decision: 'accepted',
      rootCause: '担当外',
      lessons: '指名が必要',
      prevention: '指名レビュー担当者が実施する',
    })).status, 403);
  });

  await t.test('denies after DB permission changes and rejects an unapproved executive action', async () => {
    const third = await body(await mutate('changes', admin, planPayload({
      title: '権限失効の確認',
      purpose: '承認者の失効と権限変更を確認します。',
      reason: '権限失効試験',
    })));
    ids.change3 = third.targetId;
    await body(await mutate('changes/' + ids.change3 + '/submit', admin, { version: 1 }));
    let current = await detail(admin, ids.change3);
    assert.equal(current.change.state, 'review');

    await app.db.prepare("UPDATE users SET active = 0 WHERE id = 'manager'").run();
    assert.equal((await call('changes/' + ids.change3, manager)).status, 401);
    const expired = await detail(admin, ids.change3);
    assert.equal(expired.readiness.issues.some((issue) => issue.code === 'APPROVER_INACTIVE'), true);
    assert.equal((await mutate('changes/' + ids.change3 + '/decision', admin, {
      version: expired.change.version,
      decision: 'approve',
      reason: 'not independent',
      approvalId: expired.change.currentApprovalId,
      snapshotHash: expired.change.snapshotHash,
    })).status, 403);
    await app.db.prepare("UPDATE users SET active = 1 WHERE id = 'manager'").run();
    manager = await login('manager');

    await app.db.prepare("UPDATE users SET role = 'requester' WHERE id = 'manager'").run();
    manager = await login('manager');
    assert.equal((await call('changes', manager)).status, 403);
    assert.equal((await call('changes/' + ids.change3, manager)).status, 404);
    const blocked = await mutate('changes/' + ids.change3 + '/decision', manager, {
      version: expired.change.version,
      decision: 'approve',
      reason: 'role revoked',
      approvalId: expired.change.currentApprovalId,
      snapshotHash: expired.change.snapshotHash,
    });
    assert.equal(blocked.status, 403);
    await app.db.prepare("UPDATE users SET role = 'agent' WHERE id = 'manager'").run();
    manager = await login('manager');

    current = await detail(manager, ids.change3);
    const decided = await body(await mutate('changes/' + ids.change3 + '/decision', manager, {
      version: current.change.version,
      decision: 'approve',
      reason: '権限復旧後に独立承認',
      approvalId: current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    }));
    assert.equal(decided.state, 'approved');
    assert.equal((await mutate('changes/' + ids.change3 + '/start', agent, {
      version: decided.version,
      approvalId: decided.approvalId ?? current.change.currentApprovalId,
      snapshotHash: current.change.snapshotHash,
    })).status, 409);
    assert.equal(await count("SELECT count(*) AS n FROM operations WHERE action = 'change.start' AND target_id = ?", ids.change3), 0);

    const fourth = await body(await mutate('changes', admin, planPayload({
      title: '却下経路の確認',
      purpose: '承認者が理由付きで却下する経路を確認します。',
      reason: '却下試験',
    })));
    await body(await mutate('changes/' + fourth.targetId + '/submit', admin, { version: 1 }));
    let fourthDetail = await detail(manager, fourth.targetId);
    assert.equal((await mutate('changes/' + fourth.targetId + '/decision', manager, {
      version: fourthDetail.change.version,
      decision: 'reject',
      reason: '',
      approvalId: fourthDetail.change.currentApprovalId,
      snapshotHash: fourthDetail.change.snapshotHash,
    })).status, 400);
    const rejected = await body(await mutate('changes/' + fourth.targetId + '/decision', manager, {
      version: fourthDetail.change.version,
      decision: 'reject',
      reason: '切戻し手順が不足しています。',
      approvalId: fourthDetail.change.currentApprovalId,
      snapshotHash: fourthDetail.change.snapshotHash,
    }));
    assert.equal(rejected.state, 'rejected');
    fourthDetail = await detail(admin, fourth.targetId);
    assert.equal(fourthDetail.change.availableActions.includes('edit'), true);
    assert.equal(fourthDetail.approvals.find((approval) => approval.decision)?.decision.decision, 'reject');
    assert.equal(fourthDetail.audit.some((event) => event.action === 'change.decision'), true);
  });

  await t.test('serves the changes UI module without trusting user text', async () => {
    const response = await fetch(origin + '/changes-ui.js');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /javascript/);
    const ui = await import('../public/changes-ui.js');
    assert.equal(typeof ui.mountChanges, 'function');
    assert.equal(typeof ui.createChangesApi, 'function');
    assert.equal(typeof ui.changeRequest, 'function');
    assert.ok(ui.changesUiRoutes.some((route) => route.includes('/changes/:id/decision')));
    const decisionRequest = ui.changeRequest('decision', {
      version: '3', decision: 'approve', reason: '', approvalId: 'approval-1', snapshotHash: 'a'.repeat(64),
    }, { id: 'change-1' });
    assert.equal(decisionRequest.path, 'changes/change-1/decision');
    assert.equal(decisionRequest.method, 'POST');
    assert.equal(decisionRequest.payload.version, 3);
    assert.equal(decisionRequest.payload.approvalId, 'approval-1');
    const scheduleRequest = ui.changeRequest('schedule', {
      version: '3', approvalId: 'approval-1', snapshotHash: 'a'.repeat(64), conflictIds: ['one', 'two'],
    }, { id: 'change-1' });
    assert.deepEqual(scheduleRequest.payload.conflictIds, ['one', 'two']);
    const createRequest = ui.changeRequest('create', {
      title: 't', purpose: 'p', impact: 'i', risk: 'low', implementationPlan: 'i',
      testPlan: 't', backoutPlan: 'b', plannedStart: '2026-12-09T09:00:00+09:00',
      plannedEnd: '2026-12-09T10:00:00+09:00', ticketId: vpn, assetIds: [ids.pc],
      ownerId: 'agent', approverId: 'manager', reviewerId: 'service-owner',
    });
    assert.equal(createRequest.path, 'changes');
    assert.equal(createRequest.payload.plannedStart, '2026-12-09T00:00:00.000Z');
    assert.deepEqual(createRequest.payload.assetIds, [ids.pc]);
    let captured = null;
    const fakeApi = ui.createChangesApi(async (path, options) => {
      captured = { path, options };
      return { ok: true, json: async () => ({ replay: false }) };
    });
    await fakeApi('changes', { method: 'POST', payload: { title: 't' }, operation: 'operation-1' });
    assert.equal(captured.path, '/api/v1/changes');
    assert.equal(captured.options.method, 'POST');
    assert.equal(captured.options.headers['idempotency-key'], 'operation-1');
    const page = ui.changesPage(new URLSearchParams('q=%3Cscript%3E'), {
      changes: [{
        id: 'change-1',
        number: 'CHG-000001',
        title: '<img src=x onerror=alert(1)>',
        state: 'review',
        plannedStart: new Date().toISOString(),
        plannedEnd: new Date(Date.now() + 3600_000).toISOString(),
        owner: { id: 'agent', name: '<b>owner</b>' },
        approver: { id: 'manager', name: 'manager' },
        reviewer: { id: 'service-owner', name: 'reviewer' },
        ticket: { id: vpn, number: 1, title: 'ticket' },
        assets: [{ id: ids.pc, assetTag: 'PC-<x>', name: 'asset' }],
      }],
      total: 1,
      truncated: false,
      canCreate: true,
    }, { role: 'admin' });
    assert.match(page, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.match(page, /PC-&lt;x&gt;/);
    assert.doesNotMatch(page, /<img src=x/);
    assert.match(page, /data-change-open="change-1"/);
    const panel = ui.changePanel({
      id: 'change-1', number: 'CHG-000001', title: 'Change <x>',
      state: 'review', version: 2, revision: 1, risk: 'low',
      plannedStart: new Date().toISOString(), plannedEnd: new Date(Date.now() + 3600_000).toISOString(),
      owner: { id: 'agent', name: 'owner' }, approver: { id: 'manager', name: 'approver' },
      reviewer: { id: 'service-owner', name: 'reviewer' },
      createdBy: { id: 'admin', name: 'creator' },
      ticket: { id: vpn, number: 1, title: 'ticket', canOpen: true },
      assets: [{ id: ids.pc, assetTag: 'PC-1', name: 'asset', canOpen: true }],
      availableActions: ['decision'], canManage: false, canExecute: false, canReview: false,
      currentApprovalId: 'aaaa-bbbb', snapshotHash: 'f'.repeat(64),
      readiness: { issues: [], conflicts: [], withinWindow: true, now: new Date().toISOString() },
      approvals: [{
        id: 'approval-1', approver_name: 'approver', expires_at: new Date(Date.now() + 3600_000).toISOString(),
        decision: null, isCurrent: true, canDecide: true,
      }],
      revisions: [], result: null, backouts: [], review: null,
      audit: [{ event_id: 'event-1', action: 'change.submit', actor: 'creator', occurred_at: new Date().toISOString(), detail: {} }],
    }, { options: { assets: [], owners: [], approvers: [], reviewers: [], tickets: [] } }, { role: 'agent', id: 'manager' });
    assert.match(panel, /Change &lt;x&gt;/);
    assert.match(panel, /data-change-form="decision"/);
    assert.match(panel, /data-change-audit-event="event-1"/);
  });
});
