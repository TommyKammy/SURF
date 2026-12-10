// Cross-stage ticket merge boundaries.
//
// This suite runs the normal Worker entry (dist/index.js), the real D1 schema
// and a real Miniflare R2 bucket. It covers cross-group merges, retained
// private replies/citations, attachments, asset links, signed downloads,
// replay receipts and current-authorization re-checks.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../local/runtime.mjs';

const articleCompany = 'b0000000-0000-4000-8000-000000000001';
const articleStaff = 'b0000000-0000-4000-8000-000000000004';

let app;
let dir;
let origin;
let requester;
let agent;
let platformAgent;
let admin;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'surf-merge-boundaries-'));
  app = await start({ persist: dir });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map((persona) => login(persona)),
  );
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, { cookie, body, method = 'GET', operation, headers: extra = {} } = {}) {
  const headers = { origin, ...extra };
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

function mutate(path, cookie, body, { method = 'POST', operation = crypto.randomUUID() } = {}) {
  return call(path, { cookie, body, method, operation });
}

async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`);
  return value;
}

async function ticket(id, cookie) {
  return (await body(await call('tickets/' + id, { cookie }))).ticket;
}

async function upload(cookie, ticketId, {
  filename, bytes, visibility, contentType = 'text/plain',
} = {}) {
  const response = await fetch(origin + '/api/v1/' + `tickets/${ticketId}/attachments?` +
    new URLSearchParams({ filename, visibility }), {
    method: 'POST',
    headers: {
      origin, cookie, 'content-type': contentType,
      'idempotency-key': crypto.randomUUID(),
    },
    body: bytes,
  });
  return body(response);
}

async function download(cookie, url) {
  return fetch(new URL(url, origin), { headers: { cookie } });
}

async function removeMembership(userId, groupId) {
  await app.db.prepare('DELETE FROM memberships WHERE user_id = ? AND group_id = ?')
    .bind(userId, groupId).run();
}

test('normal tickets route ships the merge controls and history surface', async () => {
  const response = await fetch(origin + '/routes/tickets.js');
  assert.equal(response.status, 200);
  const source = await response.text();
  assert.match(source, /ticket-merge/);
  assert.match(source, /merge-confirm/);
  assert.match(source, /merge-records/);
});

test('cross-group merge keeps original authorization and replay boundaries', async () => {
  const created = await body(await mutate('tickets', requester, {
    title: '統合元の問い合わせ', description: 'グループをまたぐ重複の元チケットです。',
    category: 'software', kind: 'incident', impact: 1, urgency: 1,
  }));
  const sourceId = created.targetId;
  const createdTarget = await body(await mutate('tickets', requester, {
    title: '統合先の問い合わせ', description: '別グループで扱う重複先です。',
    category: 'network', kind: 'incident', impact: 1, urgency: 1,
  }));
  const targetId = createdTarget.targetId;

  const targetBeforeMove = await ticket(targetId, requester);
  await body(await mutate('tickets/' + targetId, admin, {
    version: targetBeforeMove.version,
    status: 'open',
    category: 'network',
    impact: 2,
    urgency: 2,
    groupId: 'platform',
    assigneeId: 'platform-agent',
    tags: '',
  }, { method: 'PATCH' }));

  await body(await mutate('tickets/' + sourceId + '/accept', agent));
  const source = await ticket(sourceId, agent);
  assert.equal(source.group_id, 'helpdesk');
  assert.equal(source.assignee_id, 'agent');
  const target = await ticket(targetId, platformAgent);
  assert.equal(target.group_id, 'platform');

  const labels = await body(await call('desk/labels', { cookie: agent }));
  const label = labels.labels.find((entry) => entry.name === 'ネットワーク');
  await body(await mutate('tickets/' + sourceId + '/labels', agent, {
    version: source.version, labelIds: [label.id], newLabels: [],
  }, { method: 'PATCH' }));

  await body(await mutate('tickets/' + sourceId + '/replies', agent, {
    body: '公開の調査結果です。', visibility: 'public',
    articleId: articleCompany, articleVersion: 1,
  }));
  await body(await mutate('tickets/' + sourceId + '/replies', agent, {
    body: '非公開の認証ログです。', visibility: 'private',
    articleId: articleStaff, articleVersion: 1,
  }));
  await body(await mutate('tickets/' + targetId + '/replies', platformAgent, {
    body: '統合先の公開返信です。', visibility: 'public',
  }));

  const publicBytes = Buffer.from('cross-group public attachment');
  const privateBytes = Buffer.from('cross-group private attachment');
  await upload(agent, sourceId, {
    filename: 'public.txt', bytes: publicBytes, visibility: 'public',
  });
  await upload(agent, sourceId, {
    filename: 'private.txt', bytes: privateBytes, visibility: 'private',
  });

  const asset = await body(await mutate('assets', admin, {
    assetTag: 'MERGE-ASSET-1', name: '統合用端末', category: 'device', status: 'in_use',
    groupId: 'helpdesk', assignedUserId: null, serialNumber: 'MERGE-SN-1',
    location: '東京本社', notes: '統合境界試験',
  }));
  await body(await mutate('assets/' + asset.targetId + '/tickets', agent, {
    ticketId: sourceId,
  }));

  // Before the merge, the target group cannot read the source or its private
  // material. The requester sees only the public conversation and attachment.
  assert.equal((await call('tickets/' + sourceId, { cookie: platformAgent })).status, 404);
  assert.equal((await call('tickets/' + sourceId + '/attachments', { cookie: platformAgent })).status, 404);
  const requesterSource = await body(await call('tickets/' + sourceId, { cookie: requester }));
  assert.ok(requesterSource.replies.some((reply) => reply.body === '公開の調査結果です。'));
  assert.ok(!requesterSource.replies.some((reply) => reply.body === '非公開の認証ログです。'));
  const requesterAttachments = await body(await call('tickets/' + sourceId + '/attachments', { cookie: requester }));
  assert.deepEqual(requesterAttachments.attachments.map((entry) => entry.filename), ['public.txt']);

  // Only a viewer who manages both original groups can merge. The agent gains
  // the target group explicitly so the later revocation test uses the same
  // operation receipt.
  assert.equal((await call(`tickets/${sourceId}/merge?targetId=${targetId}`, {
    cookie: agent,
  })).status, 404);
  await app.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('agent','platform')").run();

  const preview = await body(await call(`tickets/${sourceId}/merge?targetId=${targetId}`, {
    cookie: agent,
  }));
  assert.equal(preview.blocked, false);
  assert.equal(preview.relations.replies.moved, false);
  assert.ok(preview.warnings.some((warning) => warning.code === 'GROUP_DIFFERS'));
  assert.equal(preview.relations.replies.public, 1);
  assert.equal(preview.relations.replies.private, 1);
  assert.equal(preview.relations.replies.cited, 2);
  assert.equal(preview.relations.attachments.total, 2);
  assert.equal(preview.relations.attachments.private, 1);
  assert.equal(preview.relations.assets.total, 1);

  const sourceReady = await ticket(sourceId, agent);
  const targetReady = await ticket(targetId, agent);
  assert.equal(sourceReady.has_merge_history, false);
  assert.equal(targetReady.has_merge_history, false);
  const operation = crypto.randomUUID();
  const mergeInput = {
    targetId, sourceVersion: sourceReady.version, targetVersion: targetReady.version,
    reason: 'グループ横断の重複',
  };
  const merged = await body(await mutate(`tickets/${sourceId}/merge`, agent, mergeInput, {
    operation,
  }));
  assert.equal(merged.source.ticket.merged_into.id, targetId);
  assert.equal(merged.source.ticket.merged_into.number, target.number);
  assert.equal(merged.source.ticket.status, 'closed');
  assert.equal(merged.source.ticket.group_id, 'helpdesk');
  assert.equal(merged.source.ticket.assignee_id, 'agent');
  assert.equal(merged.mergedReplies, 2);
  assert.equal(merged.mergedLabels, 1);
  assert.equal(merged.mergedAttachments, 2);
  assert.equal(merged.mergedAssets, 1);
  assert.equal(merged.relations.replies.moved, false);
  assert.ok(merged.target.ticket.labels.some((entry) => entry.name === 'ネットワーク'));

  // Retained replies stay on the old number under the original group auth.
  const sourceAfter = await body(await call('tickets/' + sourceId, { cookie: agent }));
  assert.ok(sourceAfter.replies.some((reply) => reply.body === '非公開の認証ログです。'));
  assert.ok(sourceAfter.replies.some((reply) => reply.citation?.title === 'チケットの初動トリアージ'));
  assert.deepEqual(sourceAfter.ticket.labels, []);
  assert.equal(sourceAfter.ticket.has_merge_history, true);
  const targetAfter = await body(await call('tickets/' + targetId, { cookie: platformAgent }));
  assert.ok(targetAfter.replies.some((reply) => reply.body === '統合先の公開返信です。'));
  assert.ok(!targetAfter.replies.some((reply) => reply.body === '非公開の認証ログです。'));
  assert.ok(!targetAfter.replies.some((reply) => reply.body === '公開の調査結果です。'));
  assert.equal(targetAfter.ticket.has_merge_history, false);

  // The target group must not inherit the source records through the merge
  // ledger. The source group, admin and (because the requester is shared) the
  // requester see only what their existing permissions allow.
  const platformRecords = await body(await call(`tickets/${targetId}/merge-records`, {
    cookie: platformAgent,
  }));
  assert.deepEqual(platformRecords.sources, []);
  assert.deepEqual(platformRecords.totals, { replies: 0, attachments: 0, assets: 0 });

  const agentRecords = await body(await call(`tickets/${targetId}/merge-records`, {
    cookie: agent,
  }));
  assert.ok(agentRecords.sources.some((entry) => entry.id === sourceId));
  assert.ok(!agentRecords.sources.some((entry) => entry.id === targetId));
  const agentSourceRecord = agentRecords.sources.find((entry) => entry.id === sourceId);
  assert.equal(agentSourceRecord.original.replies, 2);
  assert.equal(agentSourceRecord.replies.private, 1);
  assert.deepEqual(agentSourceRecord.attachments.items.map((entry) => entry.filename).sort(),
    ['private.txt', 'public.txt']);
  assert.deepEqual(agentSourceRecord.assets.items.map((entry) => entry.asset_tag), ['MERGE-ASSET-1']);

  const requesterRecords = await body(await call(`tickets/${targetId}/merge-records`, {
    cookie: requester,
  }));
  const requesterSourceRecord = requesterRecords.sources.find((entry) => entry.id === sourceId);
  assert.equal(requesterSourceRecord.replies.private, null);
  assert.equal(requesterSourceRecord.replies.total, 1);
  assert.deepEqual(requesterSourceRecord.attachments.items.map((entry) => entry.filename), ['public.txt']);

  const adminRecords = await body(await call(`tickets/${targetId}/merge-records`, {
    cookie: admin,
  }));
  const adminSourceRecord = adminRecords.sources.find((entry) => entry.id === sourceId);
  assert.equal(adminSourceRecord.original.replies, 2);
  assert.equal(adminSourceRecord.replies.private, 1);
  assert.equal(adminSourceRecord.replies.cited, 2);
  assert.equal(adminSourceRecord.attachments.total, 2);
  assert.equal(adminSourceRecord.assets.total, 1);

  // Attachment signing keeps the original source target and session binding.
  const signed = await body(await call(`tickets/${sourceId}/attachments/` +
    agentSourceRecord.attachments.items.find((entry) => entry.visibility === 'private').id +
    '/download', { cookie: agent, method: 'POST' }));
  const signedDownload = await download(agent, signed.download.url);
  assert.equal(signedDownload.status, 200);
  assert.deepEqual(Buffer.from(await signedDownload.arrayBuffer()), privateBytes);
  const otherDownload = await download(platformAgent, signed.download.url);
  assert.equal(otherDownload.status, 403);
  assert.equal((await call(`tickets/${sourceId}/attachments/` +
    agentSourceRecord.attachments.items.find((entry) => entry.visibility === 'private').id +
    '/download', { cookie: platformAgent, method: 'POST' })).status, 404);

  // The same operation and exact input return the original receipt counts even
  // after the merge moved the source state. A different input is a conflict.
  const replay = await body(await mutate(`tickets/${sourceId}/merge`, agent, mergeInput, {
    operation,
  }));
  assert.equal(replay.replay, true);
  assert.equal(replay.mergedReplies, 2);
  assert.equal(replay.mergedAttachments, 2);
  assert.equal(replay.mergedAssets, 1);
  assert.equal(replay.receipt.sourceId, sourceId);
  assert.equal(replay.receipt.targetId, targetId);
  assert.equal(replay.receipt.sourceNumber, source.number);
  assert.equal(replay.receipt.targetNumber, target.number);
  assert.equal(replay.relations.privateReplies, 1);
  assert.equal(replay.source.ticket.merged_into.id, targetId);
  assert.equal((await mutate(`tickets/${sourceId}/merge`, agent, {
    ...mergeInput, reason: '異なる入力',
  }, { operation })).status, 409);
  assert.equal((await mutate(`tickets/${sourceId}/merge`, agent, mergeInput)).status, 409);

  // Losing the target group makes the receipt unusable on replay. Losing the
  // source group also invalidates the pre-merge signed download URL.
  await removeMembership('agent', 'platform');
  assert.equal((await mutate(`tickets/${sourceId}/merge`, agent, mergeInput, {
    operation,
  })).status, 404);
  assert.equal((await call('tickets/' + targetId, { cookie: agent })).status, 404);
  assert.equal((await call('tickets/' + sourceId, { cookie: agent })).status, 200);
  await removeMembership('agent', 'helpdesk');
  assert.equal((await call('tickets/' + sourceId, { cookie: agent })).status, 404);
  assert.equal((await download(agent, signed.download.url)).status, 404);

  // The source-group history remains visible to an administrator under the
  // normal global authorization, not because the merge ledger widened access.
  const adminSource = await body(await call('tickets/' + sourceId, { cookie: admin }));
  assert.ok(adminSource.replies.some((reply) => reply.body === '非公開の認証ログです。'));
  assert.deepEqual(adminSource.ticket.labels, []);
});
