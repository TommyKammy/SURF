import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';
import { createDeskApi, deskUiRoutes, mountDesk } from '../public/desk-ui.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const vpn = 'c0000000-0000-4000-8000-000000000001';
const pending = 'c0000000-0000-4000-8000-000000000002';
const unassigned = 'c0000000-0000-4000-8000-000000000003';
const resolved = 'c0000000-0000-4000-8000-000000000004';
const closedTicket = 'c0000000-0000-4000-8000-000000000005';
const platformTicket = 'c0000000-0000-4000-8000-000000000006';
let app;
let bundleDir;
let origin;
let requester;
let agent;
let platformAgent;
let admin;

const workerEntry = `
import worker from ${JSON.stringify(join(root, 'src/index.ts'))};
import { deskRoute } from ${JSON.stringify(join(root, 'src/desk.ts'))};
import { HttpError } from ${JSON.stringify(join(root, 'src/http.ts'))};

function cookie(request) {
  return /(?:^|;\\s*)surf_session=([a-f\\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
}
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}
async function actorFor(db, session) {
  return db.prepare(\`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()\`)
    .bind(session).first();
}
function failed(error) {
  const status = error instanceof HttpError ? error.status : 500;
  return Response.json({ code: error instanceof HttpError ? error.code : 'INTERNAL_ERROR',
    message: error instanceof Error ? error.message : 'error' }, { status });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const db = env.DB.withSession('first-primary');
    let actor = null;
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', 'same origin required');
      }
      const session = await digest(cookie(request));
      actor = await actorFor(db, session);
      if (!actor && url.pathname.startsWith('/api/v1/desk/')) {
        throw new HttpError(401, 'AUTH_REQUIRED', 'sign in required');
      }
      if (actor) {
        const response = await deskRoute({ db, actor, request, correlation: crypto.randomUUID(), session }, url);
        if (response) return response;
      }
      return worker.fetch(request, env);
    } catch (error) {
      return failed(error);
    }
  },
};
`;

before(async () => {
  bundleDir = await mkdtemp(join(tmpdir(), 'surf-desk-test-'));
  const entry = join(bundleDir, 'worker.ts');
  await writeFile(entry, workerEntry);
  await build({
    entryPoints: [entry], bundle: true, platform: 'browser', format: 'esm', target: 'es2023',
    outfile: join(bundleDir, 'worker.mjs'), absWorkingDir: root, logLevel: 'silent',
  });
  app = await start({ modules: [{ type: 'ESModule', path: join(bundleDir, 'worker.mjs') }], modulesRoot: bundleDir });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map((persona) => login(persona)),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
});

function call(path, { cookie, body, method = 'GET', operation, from = origin, headers: extra = {} } = {}) {
  const headers = { origin: from, ...extra };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  return fetch(origin + '/api/v1/' + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function login(persona) {
  const response = await call('local/login', { method: 'POST', body: { persona } });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

function mutate(path, cookie, body, { method = 'POST', operation = crypto.randomUUID(), headers } = {}) {
  return call(path, { cookie, body, method, operation, headers });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function ticket(id, cookie = agent) {
  return (await body(await call('tickets/' + id, { cookie }))).ticket;
}

test('desk UI module is dependency-free and exposes the documented mount contract', () => {
  assert.equal(typeof mountDesk, 'function');
  assert.equal(typeof createDeskApi, 'function');
  assert.ok(deskUiRoutes.some((route) => route.includes('/desk/article-drafts')));
});

test('0013 migrates a pre-existing seeded database in place', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const files = (await readdir(new URL('../migrations/', import.meta.url)))
      .filter((file) => /^\d+_.+\.sql$/.test(file) && file < '0013_desk.sql').sort();
    const apply = (file, sql) => {
      db.exec('BEGIN');
      try {
        for (const statement of splitSqlStatements(sql, file)) db.exec(statement);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw new Error(`${file}: ${error.message}`);
      }
    };
    for (const file of files) apply(file, await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'));
    for (const file of ['../local/seed.sql', '../local/catalog-seed.sql']) {
      apply(file, await readFile(new URL(file, import.meta.url), 'utf8'));
    }
    const before = db.prepare(`SELECT
      (SELECT count(*) FROM users) AS users,
      (SELECT count(*) FROM support_groups) AS groups,
      (SELECT count(*) FROM tickets) AS tickets,
      (SELECT count(*) FROM replies) AS replies,
      (SELECT count(*) FROM articles) AS articles,
      (SELECT count(*) FROM article_versions) AS article_versions`).get();
    apply('0013_desk.sql', await readFile(new URL('../migrations/0013_desk.sql', import.meta.url), 'utf8'));
    const after = db.prepare(`SELECT
      (SELECT count(*) FROM users) AS users,
      (SELECT count(*) FROM support_groups) AS groups,
      (SELECT count(*) FROM tickets) AS tickets,
      (SELECT count(*) FROM replies) AS replies,
      (SELECT count(*) FROM articles) AS articles,
      (SELECT count(*) FROM article_versions) AS article_versions,
      (SELECT count(*) FROM ticket_labels) AS labels`).get();
    assert.deepEqual({ ...after, labels: undefined }, { ...before, labels: undefined });
    assert.equal(after.labels, 3);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT count(*) AS count FROM tickets WHERE merged_into_id IS NOT NULL').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM replies WHERE article_id IS NOT NULL').get().count, 0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM article_drafts').get().count, 0);
  } finally {
    db.close();
  }
});

test('applies 0013 to pre-existing data without rewriting tickets or articles', async () => {
  const versions = await app.db.prepare('SELECT version FROM local_migrations ORDER BY version').all();
  assert.ok(versions.results.some((row) => row.version === '0013_desk.sql'));
  const counts = await app.db.prepare(`SELECT
    (SELECT count(*) FROM users) AS users,
    (SELECT count(*) FROM tickets) AS tickets,
    (SELECT count(*) FROM replies) AS replies,
    (SELECT count(*) FROM articles) AS articles,
    (SELECT count(*) FROM article_versions) AS article_versions,
    (SELECT count(*) FROM ticket_labels) AS labels`).first();
  assert.deepEqual(counts, { users: 6, tickets: 6, replies: 2, articles: 4, article_versions: 4, labels: 3 });
  const detail = await ticket(vpn);
  assert.deepEqual(detail.labels, []);
  assert.equal(detail.merged_into, null);
  assert.equal(detail.can_accept, 0);
  assert.equal((await body(await call('articles/b0000000-0000-4000-8000-000000000001', { cookie: requester }))).article.version, 1);
});

test('queue authorization and acceptance stay single-writer and audited', async () => {
  const requesterQueues = await body(await call('desk/queues', { cookie: requester }));
  assert.deepEqual(requesterQueues.groups, []);
  const agentQueues = await body(await call('desk/queues', { cookie: agent }));
  assert.deepEqual(agentQueues.groups.map((group) => group.id), ['helpdesk']);
  assert.ok(agentQueues.groups[0].unassigned_count >= 1);

  assert.equal((await call('tickets?queue=unassigned&groupId=helpdesk', { cookie: requester })).status, 403);
  assert.equal((await call('tickets?queue=unassigned&groupId=helpdesk', { cookie: platformAgent })).status, 403);
  const queue = await body(await call('tickets?queue=unassigned&groupId=helpdesk', { cookie: agent }));
  assert.ok(queue.tickets.some((row) => row.id === unassigned));

  const acceptOperation = crypto.randomUUID();
  const accepted = await body(await mutate('tickets/' + unassigned + '/accept', agent, undefined, { operation: acceptOperation }));
  assert.equal(accepted.ticket.assignee_id, 'agent');
  assert.equal(accepted.ticket.status, 'open');
  const acceptReplay = await body(await mutate('tickets/' + unassigned + '/accept', agent, undefined, { operation: acceptOperation }));
  assert.equal(acceptReplay.replay, true);
  assert.equal(acceptReplay.ticket.assignee_id, 'agent');
  assert.equal((await mutate('tickets/' + unassigned + '/accept', agent)).status, 409);
  assert.equal((await mutate('tickets/' + platformTicket + '/accept', platformAgent)).status, 409);
  assert.equal((await mutate('tickets/' + vpn + '/accept', requester)).status, 403);

  const mine = await body(await call('tickets?queue=mine', { cookie: agent }));
  assert.ok(mine.tickets.some((row) => row.id === unassigned));
  const audit = await body(await call('audit', { cookie: admin }));
  assert.equal(audit.events.filter((event) => event.action === 'ticket.accept' && event.target_id === unassigned).length, 1);
});

test('labels are shared, atomic, reusable, filterable and audited', async () => {
  const labels = await body(await call('desk/labels', { cookie: agent }));
  const network = labels.labels.find((label) => label.name === 'ネットワーク');
  assert.ok(network);
  assert.equal((await call('desk/labels', { cookie: requester })).status, 403);
  const made = await body(await mutate('desk/labels', agent, { name: '検証ラベル', color: '青' }));
  assert.equal(made.label.color, '#467DB0');
  const same = await body(await mutate('desk/labels', agent, { name: '検証ラベル', color: '#000000' }));
  assert.equal(same.reused, true);
  assert.equal(same.label.id, made.label.id);

  let current = await ticket(vpn);
  const operation = crypto.randomUUID();
  const first = await body(await mutate('tickets/' + vpn + '/labels', agent, {
    version: current.version, labelIds: [network.id], newLabels: [{ name: 'VIP', color: '#ff0000' }],
  }, { method: 'PATCH', operation }));
  const vip = first.labels.find((label) => label.name === 'VIP');
  assert.equal(vip.color, '#FF0000');
  assert.equal(first.labels.length, 2);
  const replay = await body(await mutate('tickets/' + vpn + '/labels', agent, {
    version: current.version, labelIds: [network.id], newLabels: [{ name: 'VIP', color: '#ff0000' }],
  }, { method: 'PATCH', operation }));
  assert.equal(replay.replay, true);
  assert.equal(replay.labels.length, 2);

  current = await ticket(vpn);
  const reused = await body(await mutate('tickets/' + vpn + '/labels', agent, {
    version: current.version, labelIds: [network.id], newLabels: [{ name: 'vip', color: '#00ff00' }],
  }, { method: 'PATCH' }));
  assert.equal(reused.labels.find((label) => label.name === 'VIP').id, vip.id);
  assert.equal(reused.labels.find((label) => label.name === 'VIP').color, '#FF0000');

  current = await ticket(vpn);
  const removed = await body(await mutate('tickets/' + vpn + '/labels', agent, {
    version: current.version, labelIds: [vip.id], newLabels: [],
  }, { method: 'PATCH' }));
  assert.deepEqual(removed.labels.map((label) => label.name), ['VIP']);
  assert.equal((await ticket(vpn, requester)).labels[0].name, 'VIP');
  assert.equal((await mutate('tickets/' + vpn + '/labels', requester, {
    version: current.version, labelIds: [], newLabels: [],
  }, { method: 'PATCH' })).status, 403);
  const missingLabelTicket = crypto.randomUUID();
  const requesterMissing = await mutate('tickets/' + missingLabelTicket + '/labels', requester, {
    version: 1, labelIds: [], newLabels: [],
  }, { method: 'PATCH' });
  assert.equal(requesterMissing.status, 403);
  assert.equal((await requesterMissing.json()).code, 'FORBIDDEN');
  const outsiderExisting = await mutate('tickets/' + vpn + '/labels', platformAgent, {
    version: 1, labelIds: [], newLabels: [],
  }, { method: 'PATCH' });
  const outsiderMissing = await mutate('tickets/' + missingLabelTicket + '/labels', platformAgent, {
    version: 1, labelIds: [], newLabels: [],
  }, { method: 'PATCH' });
  assert.equal(outsiderExisting.status, 404);
  assert.equal(outsiderMissing.status, 404);
  const outsiderExistingBody = await outsiderExisting.json();
  const outsiderMissingBody = await outsiderMissing.json();
  assert.equal(outsiderExistingBody.code, 'NOT_FOUND');
  delete outsiderExistingBody.correlationId;
  delete outsiderMissingBody.correlationId;
  assert.deepEqual(outsiderExistingBody, outsiderMissingBody);

  const pendingTicket = await ticket(pending);
  await body(await mutate('tickets/' + pending + '/labels', agent, {
    version: pendingTicket.version, labelIds: [network.id], newLabels: [],
  }, { method: 'PATCH' }));

  const combined = await body(await call(
    `tickets?q=${encodeURIComponent('VPN')}&status=open&label=${vip.id}&queue=group&groupId=helpdesk`,
    { cookie: agent },
  ));
  assert.deepEqual(combined.tickets.map((row) => row.id), [vpn]);
  const noLabel = await body(await call(
    `tickets?q=${encodeURIComponent('VPN')}&status=open&label=none&queue=group&groupId=helpdesk`,
    { cookie: agent },
  ));
  assert.equal(noLabel.tickets.length, 0);
  const labelledMine = await body(await call(`tickets?status=pending&label=${network.id}&queue=mine`, { cookie: agent }));
  assert.ok(labelledMine.tickets.some((row) => row.id === pending));
  const anyLabel = await body(await call('tickets?label=any&queue=group&groupId=helpdesk', { cookie: agent }));
  assert.ok(anyLabel.tickets.length >= 2);

  const labelCount = await app.db.prepare('SELECT count(*) AS count FROM ticket_label_links WHERE ticket_id = ?').bind(vpn).first();
  const cancelled = await mutate('tickets/' + vpn + '/labels', agent, {
    version: (await ticket(vpn)).version,
    labelIds: [network.id],
    newLabels: [{ name: 'Cancelled', color: 'not-a-color' }],
  }, { method: 'PATCH' });
  assert.equal(cancelled.status, 400);
  assert.deepEqual(
    await app.db.prepare('SELECT count(*) AS count FROM ticket_label_links WHERE ticket_id = ?').bind(vpn).first(),
    labelCount,
  );
  assert.equal((await app.db.prepare("SELECT id FROM ticket_labels WHERE name = 'Cancelled'").first()), null);

  const audit = await body(await call('audit', { cookie: admin }));
  assert.ok(audit.events.some((event) => event.action === 'ticket.labels' && event.target_id === vpn));
});

test('requester reply releases pending and resolution confirmation/reopen are guarded', async () => {
  let current = await ticket(pending);
  await body(await mutate('tickets/' + pending, agent, {
    version: current.version, status: 'pending', category: current.category, impact: current.impact,
    urgency: current.urgency, groupId: current.group_id, assigneeId: 'agent', tags: current.tags,
  }, { method: 'PATCH' }));
  current = await ticket(pending);
  assert.equal(current.status, 'pending');

  await body(await mutate('tickets/' + pending + '/replies', requester, {
    body: '追加情報です。よろしくお願いします。', visibility: 'public',
  }));
  current = await ticket(pending);
  assert.equal(current.status, 'open');
  assert.ok(current.version >= 3);

  const resolution = await mutate('tickets/' + pending + '/resolution', requester, {
    action: 'confirm', version: current.version,
  });
  assert.equal(resolution.status, 409);
  assert.equal((await mutate('tickets/' + pending + '/resolution', agent, {
    action: 'confirm', version: current.version,
  })).status, 403);

  const resolvedTicket = await ticket(resolved);
  const confirmOperation = crypto.randomUUID();
  const close = await body(await mutate('tickets/' + resolved + '/resolution', requester, {
    action: 'confirm', version: resolvedTicket.version,
  }, { operation: confirmOperation }));
  assert.equal(close.ticket.status, 'closed');
  const confirmReplay = await body(await mutate('tickets/' + resolved + '/resolution', requester, {
    action: 'confirm', version: resolvedTicket.version,
  }, { operation: confirmOperation }));
  assert.equal(confirmReplay.replay, true);
  assert.equal((await mutate('tickets/' + resolved + '/resolution', requester, {
    action: 'confirm', version: close.ticket.version,
  })).status, 409);
  const reopenOperation = crypto.randomUUID();
  const reopened = await body(await mutate('tickets/' + resolved + '/resolution', requester, {
    action: 'reopen', version: close.ticket.version,
  }, { operation: reopenOperation }));
  assert.equal(reopened.ticket.status, 'open');
  assert.equal(reopened.ticket.resolved_at, null);

  const audit = await body(await call('audit', { cookie: admin }));
  assert.ok(audit.events.some((event) => event.action === 'ticket.confirm' && event.target_id === resolved));
  assert.ok(audit.events.some((event) => event.action === 'ticket.reopen' && event.target_id === resolved));
});

test('duplicate merge previews, moves replies/labels and keeps the old number traceable', async () => {
  // Network intake is routed to platform by the category route, while this
  // merge is performed by the helpdesk agent. Use a helpdesk category so the
  // fixture exercises merge authorization instead of failing on visibility.
  const created = await body(await mutate('tickets', requester, {
    title: 'VPN 重複の問い合わせ', description: '同じ VPN 認証エラーの重複です。',
    category: 'software', kind: 'incident', impact: 1, urgency: 1,
  }));
  const sourceId = created.targetId;
  assert.equal(created.ticket.group_id, 'helpdesk');
  const source = await ticket(sourceId);
  const labels = await body(await call('desk/labels', { cookie: agent }));
  const network = labels.labels.find((label) => label.name === 'ネットワーク');
  await body(await mutate('tickets/' + sourceId + '/labels', agent, {
    version: source.version, labelIds: [network.id], newLabels: [],
  }, { method: 'PATCH' }));
  await body(await mutate('tickets/' + sourceId + '/replies', requester, {
    body: '重複側の追加情報です。', visibility: 'public',
  }));

  const freshSource = await ticket(sourceId);
  const target = await ticket(vpn);
  const preview = await body(await call(
    `tickets/${sourceId}/merge?targetId=${vpn}`, { cookie: agent },
  ));
  assert.equal(preview.source.id, sourceId);
  assert.equal(preview.target.id, vpn);
  assert.ok(preview.replies.total >= 1);
  assert.ok(preview.labels.union.some((label) => label.name === 'ネットワーク'));
  assert.equal(preview.preview.mergedSource.number, freshSource.number);
  assert.equal((await call(`tickets/${sourceId}/merge?targetId=${vpn}`, { cookie: platformAgent })).status, 404);

  const mergeOperation = crypto.randomUUID();
  const merged = await body(await mutate(`tickets/${sourceId}/merge`, agent, {
    targetId: vpn, sourceVersion: freshSource.version, targetVersion: target.version, reason: '同一問い合わせ',
  }, { operation: mergeOperation }));
  assert.equal(merged.source.ticket.merged_into.id, vpn);
  assert.equal(merged.source.ticket.merged_into.number, target.number);
  assert.equal(merged.source.ticket.status, 'closed');
  assert.deepEqual(merged.source.replies, []);
  assert.ok(merged.target.replies.some((reply) => reply.body === '重複側の追加情報です。'));
  assert.ok(merged.target.ticket.labels.some((label) => label.name === 'ネットワーク'));

  const byOldNumber = await body(await call(`tickets?q=INC-${String(freshSource.number).padStart(4, '0')}`, { cookie: agent }));
  assert.equal(byOldNumber.tickets[0].id, sourceId);
  assert.equal(byOldNumber.tickets[0].merged_into.id, vpn);
  const oldDetail = await ticket(sourceId, requester);
  assert.equal(oldDetail.merged_into.number, target.number);
  const mergeReplay = await body(await mutate(`tickets/${sourceId}/merge`, agent, {
    targetId: vpn, sourceVersion: freshSource.version, targetVersion: target.version, reason: '同一問い合わせ',
  }, { operation: mergeOperation }));
  assert.equal(mergeReplay.replay, true);
  assert.equal((await mutate(`tickets/${sourceId}/merge`, agent, {
    targetId: vpn, sourceVersion: freshSource.version, targetVersion: target.version, reason: '再送',
  })).status, 409);
  assert.equal((await mutate(`tickets/${sourceId}/replies`, requester, {
    body: '統合後の返信', visibility: 'public',
  })).status, 409);

  const audit = await body(await call('audit', { cookie: admin }));
  const event = audit.events.find((entry) => entry.action === 'ticket.merge' && entry.target_id === sourceId);
  assert.ok(event);
  assert.match(event.detail, /sourceNumber/);
});

test('personal article drafts survive review, publish scopes and fixed-version citations', async () => {
  assert.equal((await call('desk/article-drafts', { cookie: requester })).status, 403);
  const created = await body(await mutate(`tickets/${closedTicket}/article-draft`, agent, {}));
  const draftId = created.draft.id;
  assert.equal(created.draft.author_id, 'agent');
  assert.equal(created.draft.source_ticket_id, closedTicket);
  assert.equal(created.draft.status, 'draft');

  const own = await body(await call('desk/article-drafts', { cookie: agent }));
  assert.ok(own.drafts.some((draft) => draft.id === draftId));
  const other = await body(await call('desk/article-drafts', { cookie: platformAgent }));
  assert.ok(!other.drafts.some((draft) => draft.id === draftId));
  assert.equal((await call('desk/article-drafts/' + draftId, { cookie: platformAgent })).status, 404);
  assert.equal((await call('desk/article-drafts/' + draftId, { cookie: admin })).status, 404);

  const edit = await body(await mutate('desk/article-drafts/' + draftId, agent, {
    version: created.draft.version,
    title: 'プリンター設定の復旧手順',
    body: '## 復旧手順\n複合機のアドレスを再登録します。',
    category: 'IT/端末',
    visibility: 'company',
    department: '',
  }, { method: 'PATCH' }));
  assert.equal(edit.draft.status, 'draft');
  assert.match(edit.draft.body, /復旧手順/);
  const restored = await body(await call('desk/article-drafts/' + draftId, { cookie: agent }));
  assert.match(restored.draft.body, /アドレスを再登録/);

  assert.equal((await mutate('desk/article-drafts/' + draftId + '/submit', agent, {
    version: edit.draft.version, reviewerId: 'agent',
  })).status, 400);
  assert.equal((await mutate('desk/article-drafts/' + draftId + '/submit', agent, {
    version: edit.draft.version, reviewerId: 'requester',
  })).status, 400);
  let submitted = await body(await mutate('desk/article-drafts/' + draftId + '/submit', agent, {
    version: edit.draft.version, reviewerId: 'platform-agent', note: 'レビューをお願いします',
  }));
  assert.equal(submitted.draft.status, 'in_review');
  assert.equal((await mutate('desk/article-drafts/' + draftId + '/submit', agent, {
    version: submitted.draft.version, reviewerId: 'platform-agent',
  })).status, 409);

  const reviewerList = await body(await call('desk/reviewers', { cookie: agent }));
  assert.ok(reviewerList.reviewers.some((reviewer) => reviewer.id === 'platform-agent'));
  assert.equal((await call('desk/reviewers', { cookie: requester })).status, 403);
  const queue = await body(await call('desk/article-reviews', { cookie: platformAgent }));
  assert.ok(queue.drafts.some((draft) => draft.id === draftId));
  const returned = await body(await mutate('desk/article-drafts/' + draftId + '/review', platformAgent, {
    version: submitted.draft.version, decision: 'return', note: '手順の対象機種を追記してください。',
  }));
  assert.equal(returned.draft.status, 'changes_requested');
  const revised = await body(await mutate('desk/article-drafts/' + draftId, agent, {
    version: returned.draft.version, body: '## 復旧手順\n対象機種: A3 複合機\n複合機のアドレスを再登録します。',
  }, { method: 'PATCH' }));
  submitted = await body(await mutate('desk/article-drafts/' + draftId + '/submit', agent, {
    version: revised.draft.version, reviewerId: 'platform-agent',
  }));
  const publishOperation = crypto.randomUUID();
  const publishBody = {
    version: submitted.draft.version, decision: 'approve', note: '公開します', visibility: 'company',
  };
  const published = await body(await mutate('desk/article-drafts/' + draftId + '/review', platformAgent, publishBody, { operation: publishOperation }));
  assert.equal(published.article.version, 1);
  assert.equal(published.article.visibility, 'company');
  const articleId = published.article.id;
  const publishReplay = await body(await mutate('desk/article-drafts/' + draftId + '/review', platformAgent, publishBody, { operation: publishOperation }));
  assert.equal(publishReplay.replay, true);
  assert.equal(publishReplay.article.id, articleId);
  assert.equal(publishReplay.article.version, 1);
  assert.match((await body(await call('articles/' + articleId, { cookie: requester }))).article.body, /A3 複合機/);
  assert.equal((await body(await call('articles/' + articleId, { cookie: requester }))).article.version, 1);
  assert.equal((await call('desk/articles/' + articleId + '/versions/1', { cookie: requester })).status, 200);

  const second = await body(await mutate('desk/article-drafts', agent, {
    articleId, title: 'プリンター設定の復旧手順（限定版）', category: 'IT/端末',
    body: '担当者向けの詳細手順です。', visibility: 'staff', department: '',
  }));
  const secondSubmit = await body(await mutate('desk/article-drafts/' + second.draft.id + '/submit', agent, {
    version: second.draft.version, reviewerId: 'platform-agent',
  }));
  const secondPublished = await body(await mutate('desk/article-drafts/' + second.draft.id + '/review', platformAgent, {
    version: secondSubmit.draft.version, decision: 'approve', visibility: 'staff',
  }));
  assert.equal(secondPublished.article.version, 2);
  assert.equal((await call('articles/' + articleId, { cookie: requester })).status, 404);
  assert.equal((await call('articles/' + articleId, { cookie: agent })).status, 200);

  const cited = await body(await mutate('tickets/' + vpn + '/replies', agent, {
    body: '公開版の手順を引用します。', visibility: 'public',
    articleId, articleVersion: 1,
  }));
  assert.equal(cited.replies[0].citation.articleId, articleId);
  assert.equal(cited.replies[0].citation.version, 1);
  assert.equal(cited.replies[0].citation.visible, true);
  const requesterView = await body(await call('tickets/' + vpn, { cookie: requester }));
  const fixed = requesterView.replies.find((reply) => reply.body === '公開版の手順を引用します。');
  assert.equal(fixed.citation.version, 1);
  assert.equal(fixed.citation.visible, true);
  assert.equal((await body(await call('desk/articles/' + articleId + '/versions/1', { cookie: requester }))).article.version, 1);
  assert.equal((await call('desk/articles/' + articleId + '/versions/2', { cookie: requester })).status, 404);

  assert.equal((await mutate('tickets/' + vpn + '/replies', agent, {
    body: '限定版は依頼者に公開できません。', visibility: 'public',
    articleId, articleVersion: 2,
  })).status, 400);
  const privateCitation = await body(await mutate('tickets/' + vpn + '/replies', agent, {
    body: '担当者向け限定版を引用します。', visibility: 'private',
    articleId, articleVersion: 2,
  }));
  assert.equal(privateCitation.replies[0].citation.version, 2);
  const requesterAfterPrivate = await body(await call('tickets/' + vpn, { cookie: requester }));
  assert.ok(!requesterAfterPrivate.replies.some((reply) => reply.body === '担当者向け限定版を引用します。'));

  const audit = await body(await call('audit', { cookie: admin }));
  assert.ok(audit.events.some((event) => event.action === 'article.publish' && event.target_id === articleId));
  assert.ok(audit.events.some((event) => event.action === 'article.draft.submit' && event.target_id === draftId));
  assert.ok(audit.events.some((event) => event.action === 'article.draft.return' && event.target_id === draftId));
});

test('admin draft list includes article-management drafts and filters before the limit', async () => {
  const term = 'AdminManagedDraftScope';
  const category = `IT/${term}`;
  const base = Date.now();
  const at = (offset) => new Date(base + offset * 1000).toISOString();
  const unpublished = crypto.randomUUID();
  const newer = crypto.randomUUID();
  const current = crypto.randomUUID();
  const personal = crypto.randomUUID();
  const statements = [
    app.db.prepare('INSERT INTO articles (id,current_version,published_version) VALUES (?,?,?)')
      .bind(unpublished, 1, null),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      unpublished, 1, `${term} 未公開`, category, '記事管理の下書き本文', 'company', null, 'admin', at(1),
    ),
    app.db.prepare('INSERT INTO articles (id,current_version,published_version) VALUES (?,?,?)')
      .bind(newer, 2, 1),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      newer, 1, `${term} 公開版`, category, '公開済みの本文', 'company', null, 'admin', at(2),
    ),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      newer, 2, `${term} 新しい下書き版`, category, '新しい下書きの本文', 'company', null, 'admin', at(3),
    ),
    app.db.prepare('INSERT INTO articles (id,current_version,published_version) VALUES (?,?,?)')
      .bind(current, 1, 1),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).bind(
      current, 1, `${term} 公開済み`, category, '公開済みの記事', 'company', null, 'admin', at(4),
    ),
    app.db.prepare(`INSERT INTO article_drafts
      (id,article_id,author_id,source_ticket_id,base_version,version,status,title,category,body,
       visibility,department,created_at,updated_at)
      VALUES (?,NULL,?,NULL,0,1,'draft',?,?,?,?,NULL,?,?)`).bind(
      personal, 'admin', `${term} 個人下書き`, category, '個人下書きの本文', 'company', at(5), at(5),
    ),
    app.db.prepare(`INSERT INTO article_drafts
      (id,article_id,author_id,source_ticket_id,base_version,version,status,title,category,body,
       visibility,department,created_at,updated_at)
      VALUES (?,NULL,?,NULL,0,1,'draft',?,?,?,?,NULL,?,?)`).bind(
      crypto.randomUUID(), 'agent', `${term} 担当者下書き`, category, '担当者の私用下書き', 'company', at(6), at(6),
    ),
  ];
  // These newer rows must not consume the limit before the search filter runs.
  for (let index = 0; index < 101; index += 1) {
    const id = crypto.randomUUID();
    statements.push(
      app.db.prepare('INSERT INTO articles (id,current_version,published_version) VALUES (?,?,NULL)')
        .bind(id, 1),
      app.db.prepare(`INSERT INTO article_versions
        (article_id,version,title,category,body,visibility,department,author_id,created_at)
        VALUES (?,?,?,?,?,?,NULL,?,?)`).bind(
        id, 1, `AdminDraftNoise ${index}`, 'IT/ノイズ', '検索対象外の本文', 'company', 'admin', at(100 + index),
      ),
    );
  }
  await app.db.batch(statements);

  const listed = await body(await call('desk/article-drafts?q=' + term, { cookie: admin }));
  const byId = new Map(listed.drafts.map((draft) => [draft.id, draft]));
  assert.equal(byId.get(unpublished)?.kind, 'article');
  assert.equal(byId.get(unpublished)?.published_version, null);
  assert.equal(byId.get(newer)?.kind, 'article');
  assert.equal(byId.get(newer)?.version, 2);
  assert.equal(byId.get(newer)?.published_version, 1);
  assert.equal(byId.get(personal)?.kind, 'personal');
  assert.equal(byId.has(current), false);
  assert.equal(listed.drafts.some((draft) => draft.title.startsWith('AdminDraftNoise')), false);
  assert.equal(listed.drafts.some((draft) => draft.title.includes('担当者下書き')), false);

  const bodyMatch = await body(await call('desk/article-drafts?q=' + encodeURIComponent('新しい下書きの本文'), { cookie: admin }));
  assert.ok(bodyMatch.drafts.some((draft) => draft.id === newer));
  assert.ok(!bodyMatch.drafts.some((draft) => draft.id === unpublished));

  const categoryMatch = await body(await call('desk/article-drafts?category=' + encodeURIComponent(category), { cookie: admin }));
  assert.deepEqual(new Set(categoryMatch.drafts.map((draft) => draft.id)),
    new Set([unpublished, newer, personal]));

  const agentList = await body(await call('desk/article-drafts?q=' + term, { cookie: agent }));
  assert.ok(agentList.drafts.some((draft) => draft.title.includes('担当者下書き')));
  assert.ok(!agentList.drafts.some((draft) => draft.kind === 'article'));
  assert.ok(!agentList.drafts.some((draft) => [unpublished, newer, current, personal].includes(draft.id)));
  assert.equal((await call('desk/article-drafts?q=' + term, { cookie: requester })).status, 403);
});

test('synthetic backlog keeps filtered queue queries bounded', async () => {
  const now = new Date().toISOString();
  const inserts = [];
  for (let index = 0; index < 200; index += 1) {
    inserts.push(app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      crypto.randomUUID(), 'requester', `合成バックログ ${index}`, '負荷確認用の合成データです。',
      index % 2 ? 'device' : 'other', 2, 2, 'open', 'helpdesk', null, '', now, now,
    ));
  }
  await app.db.batch(inserts);
  const elapsed = [];
  for (let index = 0; index < 20; index += 1) {
    const started = performance.now();
    const result = await body(await call(
      'tickets?queue=group&groupId=helpdesk&status=open&label=none&q=合成',
      { cookie: agent },
    ));
    elapsed.push(performance.now() - started);
    assert.equal(result.truncated, true);
    assert.equal(result.tickets.length, 100);
  }
  elapsed.sort((left, right) => left - right);
  const p50 = elapsed[Math.floor(elapsed.length * 0.5)];
  const p95 = elapsed[Math.floor(elapsed.length * 0.95) - 1];
  console.log(`desk filtered queue: p50=${p50.toFixed(1)}ms p95=${p95.toFixed(1)}ms`);
  assert.ok(p95 < 2000, `p95 ${p95}ms`);
});
