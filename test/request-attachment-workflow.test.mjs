// Cross-stage attachment authorization regression tests.
//
// The real production Worker (dist/index.js) serves the normal ticket/request
// attachment API. A thin local wrapper also mounts the Draflow runtime route so
// delegation grants, cancellation and expiry are exercised through their real
// endpoints. Extended requests themselves are published and submitted through
// the normal catalog designer/request APIs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const ticket = 'c0000000-0000-4000-8000-000000000001';
const created = new Map();

let app;
let dir;
let origin;
let db;
let r2;
const cookies = {};

const workerEntry = `
import worker from ${JSON.stringify(join(root, 'src/index.ts'))};
import { workflowRuntimeRoute } from ${JSON.stringify(join(root, 'src/workflow-runtime.ts'))};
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
      if (actor) {
        const response = await workflowRuntimeRoute({
          db, actor, request, correlation: crypto.randomUUID(), session,
        }, url);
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
  dir = await mkdtemp(join(tmpdir(), 'surf-request-attachments-'));
  const entry = join(dir, 'worker.ts');
  await writeFile(entry, workerEntry);
  await build({
    entryPoints: [entry], bundle: true, platform: 'browser', format: 'esm', target: 'es2023',
    outfile: join(dir, 'worker.mjs'), absWorkingDir: root, logLevel: 'silent',
  });
  app = await start({
    persist: join(dir, 'db'),
    modules: [{ type: 'ESModule', path: join(dir, 'worker.mjs') }],
    modulesRoot: dir,
  });
  origin = app.url.origin;
  db = await app.mf.getD1Database('DB');
  r2 = await app.mf.getR2Bucket('ATTACHMENTS');
  for (const persona of ['requester', 'manager', 'service-owner', 'agent', 'platform-agent', 'admin']) {
    cookies[persona] = await login(persona);
  }
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function call(path, cookie, payload, {
  method, key, originHeader = origin, headers: extraHeaders = {}, body,
} = {}) {
  const headers = { ...extraHeaders };
  const verb = method ?? (payload === undefined && body === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    if (originHeader !== null) headers.origin = originHeader;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: body ?? (payload === undefined ? undefined : JSON.stringify(payload)),
  });
}

async function login(persona) {
  const response = await call('local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(body)}`);
  return body;
}

async function errorJson(response) {
  try { return await response.json(); } catch { return null; }
}

function fixedWorkflow(approverId) {
  return {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
    steps: [{ key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: approverId }],
  };
}

function groupWorkflow(groupId) {
  return {
    schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'single',
    steps: [{ key: 'group', title: '承認グループ', kind: 'group', group_id: groupId }],
  };
}

function payload(itemId, options = {}) {
  return {
    itemId,
    title: options.title ?? '添付認可の確認',
    summary: options.summary ?? '段階1bと添付の閲覧範囲を確認します。',
    category: options.category ?? 'other',
    fulfillmentGroupId: options.fulfillmentGroupId ?? 'helpdesk',
    fields: options.fields ?? [
      { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
      { key: 'reason', label: '申請理由', type: 'textarea', required: true,
        maxLength: 600, approvalOnly: true },
    ],
    workflow: options.workflow ?? fixedWorkflow('service-owner'),
  };
}

async function createDraft(config) {
  return json(await call('catalog-designer', cookies.admin, config));
}

async function ensurePublished(itemId, options = {}) {
  if (created.has(itemId)) return created.get(itemId);
  const config = payload(itemId, options);
  const draft = await createDraft(config);
  const published = await json(await call(`catalog-designer/${itemId}/publish`, cookies.admin, {
    draftVersion: draft.draft.version, expectedRevision: 0,
  }));
  created.set(itemId, published);
  return published;
}

async function submitId(itemId, answers = { note: '添付対象', reason: '添付確認' }) {
  return (await json(await call('requests', cookies.requester, {
    itemId, revision: 1, answers,
  }))).targetId;
}

function collection(type) {
  return type === 'request' ? 'requests' : 'tickets';
}

async function upload(type, targetId, cookie, {
  filename = 'note.txt',
  bytes = Buffer.from('attachment body'),
  contentType = 'text/plain',
  visibility = 'public',
  operation = crypto.randomUUID(),
} = {}) {
  const query = new URLSearchParams({ filename, visibility });
  const response = await call(`${collection(type)}/${targetId}/attachments?${query}`, cookie, undefined, {
    method: 'POST',
    key: operation,
    headers: { 'content-type': contentType },
    body: bytes,
  });
  const headers = response.headers;
  if (!headers.get('content-type')?.includes('application/json')) return { response, data: null };
  return { response, data: await response.json(), operation };
}

async function list(type, targetId, cookie) {
  const response = await call(`${collection(type)}/${targetId}/attachments`, cookie);
  return { response, data: await response.json() };
}

async function sign(type, targetId, attachmentId, cookie) {
  const response = await call(
    `${collection(type)}/${targetId}/attachments/${attachmentId}/download`, cookie, undefined,
    { method: 'POST' },
  );
  return { response, data: await response.json() };
}

async function download(path, cookie) {
  const response = await fetch(new URL(path, origin), { headers: cookie ? { cookie } : {} });
  if (response.ok) {
    return { response, bytes: new Uint8Array(await response.arrayBuffer()) };
  }
  return { response, data: await errorJson(response) };
}

async function insertPendingRequestAttachment(requestId, {
  uploader = 'agent', filename = 'pending-private.txt', visibility = 'private',
} = {}) {
  const id = crypto.randomUUID();
  const bytes = Buffer.from('pending inspection body');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const stagingKey = `quarantine/request/${requestId}/${id}`;
  await r2.put(stagingKey, bytes, { sha256: hash, httpMetadata: { contentType: 'text/plain' } });
  await db.prepare(`INSERT INTO attachments
    (id, target_type, target_id, uploader_id, filename, content_type, byte_size,
     sha256, visibility, status, staging_key, created_at)
    VALUES (?, 'request', ?, ?, ?, 'text/plain', ?, ?, ?, 'pending', ?, ?)`)
    .bind(id, requestId, uploader, filename, bytes.length, hash, visibility, stagingKey,
      new Date().toISOString()).run();
  return id;
}

async function inspect(type, targetId, attachmentId, cookie) {
  const response = await call(
    `${collection(type)}/${targetId}/attachments/${attachmentId}/inspect`, cookie, undefined,
    { method: 'POST' },
  );
  return { response, data: await response.json() };
}

async function createDelegation(delegatorCookie, delegateId, startsAt, endsAt, reason) {
  return json(await call('approval-delegations', delegatorCookie, {
    delegateId, startsAt, endsAt, reason,
  }));
}

async function cancelDelegation(delegatorCookie, id, version, reason) {
  return json(await call(`approval-delegations/${id}/cancel`, delegatorCookie, { version, reason }));
}

test('scopes extended fixed-route attachments to the effective approver, not compatibility columns', async () => {
  await ensurePublished('attach-fixed', { title: '添付固定承認' });
  const requestId = await submitId('attach-fixed');
  assert.equal((await call(`requests/${requestId}`, cookies.manager)).status, 404);
  assert.equal((await call(`requests/${requestId}`, cookies['service-owner'])).status, 200);

  const publicFile = await upload('request', requestId, cookies.requester, {
    filename: 'fixed-public.txt',
  });
  assert.equal(publicFile.response.status, 201, JSON.stringify(publicFile.data));
  assert.equal(publicFile.data.attachment.status, 'approved');

  const requesterPrivate = await upload('request', requestId, cookies.requester, {
    filename: 'fixed-requester-private.txt', visibility: 'private',
  });
  assert.equal(requesterPrivate.response.status, 403);

  // The legacy compatibility manager column names 'manager', but the pinned
  // one-step route names service-owner. requestRead only admits the latter.
  const managerList = await list('request', requestId, cookies.manager);
  assert.equal(managerList.response.status, 404);
  const managerPrivate = await upload('request', requestId, cookies.manager, {
    filename: 'fixed-manager-private.txt', visibility: 'private',
  });
  assert.equal(managerPrivate.response.status, 404);

  const ownerPrivate = await upload('request', requestId, cookies['service-owner'], {
    filename: 'fixed-owner-private.txt', visibility: 'private',
  });
  assert.equal(ownerPrivate.response.status, 201, JSON.stringify(ownerPrivate.data));

  const requesterView = await list('request', requestId, cookies.requester);
  assert.equal(requesterView.response.status, 200);
  assert.deepEqual(requesterView.data.attachments.map((entry) => entry.filename), ['fixed-public.txt']);
  assert.equal(requesterView.data.can_manage, false);

  const ownerView = await list('request', requestId, cookies['service-owner']);
  assert.equal(ownerView.response.status, 200);
  assert.deepEqual(ownerView.data.attachments.map((entry) => entry.filename).sort(),
    ['fixed-owner-private.txt', 'fixed-public.txt']);
  assert.equal(ownerView.data.can_manage, true);

  const adminView = await list('request', requestId, cookies.admin);
  assert.equal(adminView.response.status, 200);
  assert.equal(adminView.data.attachments.length, 2);

  const requesterPrivateSign = await sign('request', requestId,
    ownerPrivate.data.attachment.id, cookies.requester);
  assert.equal(requesterPrivateSign.response.status, 404);

  const ownerSign = await sign('request', requestId, publicFile.data.attachment.id,
    cookies['service-owner']);
  assert.equal(ownerSign.response.status, 200);
  const fetched = await download(ownerSign.data.download.url, cookies['service-owner']);
  assert.equal(fetched.response.status, 200);
  assert.deepEqual(Buffer.from(fetched.bytes), Buffer.from('attachment body'));
});

test('resolves group approval to the pinned group approver for attachment scope', async () => {
  await ensurePublished('attach-group', {
    title: '添付グループ承認', workflow: groupWorkflow('platform'),
  });
  const requestId = await submitId('attach-group');
  const route = await db.prepare(`SELECT json_extract(route_json,'$.steps[0].approver_id') AS approver
    FROM catalog_requests WHERE id = ?`).bind(requestId).first();
  assert.equal(route.approver, 'platform-agent');
  assert.equal((await call(`requests/${requestId}`, cookies.agent)).status, 404);
  assert.equal((await call(`requests/${requestId}`, cookies['platform-agent'])).status, 200);

  const helpdeskView = await list('request', requestId, cookies.agent);
  assert.equal(helpdeskView.response.status, 404);
  const managerView = await list('request', requestId, cookies.manager);
  assert.equal(managerView.response.status, 404);

  const groupPrivate = await upload('request', requestId, cookies['platform-agent'], {
    filename: 'group-private.txt', visibility: 'private',
  });
  assert.equal(groupPrivate.response.status, 201, JSON.stringify(groupPrivate.data));

  const groupView = await list('request', requestId, cookies['platform-agent']);
  assert.equal(groupView.response.status, 200);
  assert.equal(groupView.data.can_manage, true);
  assert.deepEqual(groupView.data.attachments.map((entry) => entry.filename), ['group-private.txt']);

  const requesterView = await list('request', requestId, cookies.requester);
  assert.equal(requesterView.response.status, 200);
  assert.equal(requesterView.data.attachments.length, 0);
});

test('grants an active delegate, then revokes list, upload, inspection and old signed links on cancellation', async () => {
  await ensurePublished('attach-delegate', { title: '添付代理承認' });
  const requestId = await submitId('attach-delegate');
  const publicFile = await upload('request', requestId, cookies.requester, {
    filename: 'delegate-public.txt',
  });
  assert.equal(publicFile.response.status, 201);

  const now = Date.now();
  const delegation = await createDelegation(cookies['service-owner'], 'agent',
    new Date(now - 60 * 60 * 1000).toISOString(),
    new Date(now + 60 * 60 * 1000).toISOString(), '出張中の代理');
  assert.equal(delegation.delegation.effective_state, 'active');

  const delegateView = await list('request', requestId, cookies.agent);
  assert.equal(delegateView.response.status, 200);
  assert.equal(delegateView.data.can_manage, true);

  const delegatePrivate = await upload('request', requestId, cookies.agent, {
    filename: 'delegate-private.txt', visibility: 'private',
  });
  assert.equal(delegatePrivate.response.status, 201, JSON.stringify(delegatePrivate.data));

  const signed = await sign('request', requestId, publicFile.data.attachment.id, cookies.agent);
  assert.equal(signed.response.status, 200);
  assert.equal((await download(signed.data.download.url, cookies.agent)).response.status, 200);

  const pendingId = await insertPendingRequestAttachment(requestId, { uploader: 'agent' });
  const pendingView = await list('request', requestId, cookies.agent);
  assert.ok(pendingView.data.attachments.some((entry) => entry.id === pendingId));

  const cancelled = await cancelDelegation(cookies['service-owner'], delegation.targetId,
    delegation.delegation.version, '帰任');
  assert.equal(cancelled.delegation.effective_state, 'cancelled');

  assert.equal((await list('request', requestId, cookies.agent)).response.status, 404);
  const staleLink = await download(signed.data.download.url, cookies.agent);
  assert.equal(staleLink.response.status, 404);
  const afterCancelUpload = await upload('request', requestId, cookies.agent, {
    filename: 'delegate-after-cancel.txt', visibility: 'private',
  });
  assert.equal(afterCancelUpload.response.status, 404);
  const afterCancelInspect = await inspect('request', requestId, pendingId, cookies.agent);
  assert.equal(afterCancelInspect.response.status, 404);

  const ownerView = await list('request', requestId, cookies['service-owner']);
  assert.equal(ownerView.response.status, 200);
  const ownerInspect = await inspect('request', requestId, pendingId, cookies['service-owner']);
  assert.equal(ownerInspect.response.status, 200);
  assert.equal(ownerInspect.data.attachment.status, 'approved');
  const requesterView = await list('request', requestId, cookies.requester);
  assert.deepEqual(requesterView.data.attachments.map((entry) => entry.filename), ['delegate-public.txt']);
});

test('re-evaluates delegation expiry on every signed-link use and keeps a decided delegate readable', async () => {
  await ensurePublished('attach-delegation-expiry', { title: '添付代理期限' });
  const requestId = await submitId('attach-delegation-expiry');
  const publicFile = await upload('request', requestId, cookies.requester, {
    filename: 'expiry-public.txt',
  });
  assert.equal(publicFile.response.status, 201);

  const now = Date.now();
  const delegation = await createDelegation(cookies['service-owner'], 'manager',
    new Date(now - 60 * 60 * 1000).toISOString(),
    new Date(now + 60 * 60 * 1000).toISOString(), '期限確認');
  const signed = await sign('request', requestId, publicFile.data.attachment.id, cookies.manager);
  assert.equal(signed.response.status, 200);
  assert.equal((await download(signed.data.download.url, cookies.manager)).response.status, 200);

  // Move the same active grant into the past. This mirrors the read-time end
  // check without sleeping for the real wall clock.
  await db.prepare(`UPDATE catalog_approval_delegations SET ends_at = ?
    WHERE id = ?`).bind(new Date(now - 60 * 1000).toISOString(), delegation.targetId).run();
  assert.equal((await list('request', requestId, cookies.manager)).response.status, 404);
  assert.equal((await download(signed.data.download.url, cookies.manager)).response.status, 404);
  await cancelDelegation(cookies['service-owner'], delegation.targetId,
    delegation.delegation.version, '期限切れ後の整理');

  const expired = await createDelegation(cookies['service-owner'], 'agent',
    '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z', '期限切れ');
  assert.equal(expired.delegation.effective_state, 'expired');
  assert.equal((await list('request', requestId, cookies.agent)).response.status, 404);

  // A delegate who actually decided keeps requestRead access for this content
  // version. Attachment visibility must follow that same history rule even
  // after the delegation row is cancelled.
  const active = await createDelegation(cookies['service-owner'], 'platform-agent',
    new Date(now - 60 * 60 * 1000).toISOString(),
    new Date(now + 60 * 60 * 1000).toISOString(), '代理判断');
  const detail = await json(await call(`requests/${requestId}`, cookies.requester));
  await json(await call(`requests/${requestId}/decision`, cookies['platform-agent'], {
    version: detail.request.version, decision: 'approve', reason: '代理で確認',
  }));
  await cancelDelegation(cookies['service-owner'], active.targetId,
    active.delegation.version, '代理終了');
  const pastDelegateView = await list('request', requestId, cookies['platform-agent']);
  assert.equal(pastDelegateView.response.status, 200);
  assert.equal(pastDelegateView.data.can_manage, true);
});

test('hands over a pinned approver without leaving the former owner or old links authorized', async () => {
  const mail = `attachment-handover-${Date.now()}@example.test`;
  const createdUser = await json(await call('users', cookies.admin, {
    name: '添付 引継', email: mail, role: 'agent', group_ids: ['helpdesk'], active: true,
  }));
  const oldOwner = createdUser.targetId;
  const oldCookie = await login(oldOwner);

  await ensurePublished('attach-handover', {
    title: '添付引継ぎ', workflow: fixedWorkflow(oldOwner),
  });
  const requestId = await submitId('attach-handover');

  const oldPrivate = await upload('request', requestId, oldCookie, {
    filename: 'handover-old-private.txt', visibility: 'private',
  });
  assert.equal(oldPrivate.response.status, 201, JSON.stringify(oldPrivate.data));
  const oldSign = await sign('request', requestId, oldPrivate.data.attachment.id, oldCookie);
  assert.equal(oldSign.response.status, 200);

  const before = await json(await call(`users/${oldOwner}`, cookies.admin));
  const handed = await json(await call(`users/${oldOwner}`, cookies.admin, {
    version: before.user.version, successor_id: 'platform-agent',
  }, { method: 'PATCH' }));
  assert.equal(handed.user.id, oldOwner);
  const handover = await db.prepare(`SELECT old_user_id,successor_id,step_index
    FROM catalog_approver_handovers WHERE request_id = ?`).bind(requestId).first();
  assert.equal(handover.old_user_id, oldOwner);
  assert.equal(handover.successor_id, 'platform-agent');
  assert.equal(handover.step_index, 0);
  assert.equal((await call(`requests/${requestId}`, oldCookie)).status, 404);
  assert.equal((await call(`requests/${requestId}`, cookies['platform-agent'])).status, 200);

  assert.equal((await list('request', requestId, oldCookie)).response.status, 404);
  const stale = await download(oldSign.data.download.url, oldCookie);
  assert.equal(stale.response.status, 404);

  const successorView = await list('request', requestId, cookies['platform-agent']);
  assert.equal(successorView.response.status, 200);
  assert.equal(successorView.data.can_manage, true);
  const successorPrivate = await upload('request', requestId, cookies['platform-agent'], {
    filename: 'handover-successor-private.txt', visibility: 'private',
  });
  assert.equal(successorPrivate.response.status, 201, JSON.stringify(successorPrivate.data));
});

test('keeps ticket attachment audience behavior unchanged through the normal ticket URL', async () => {
  const publicFile = await upload('ticket', ticket, cookies.requester, {
    filename: 'ticket-public.txt',
  });
  assert.equal(publicFile.response.status, 201);
  const requesterPrivate = await upload('ticket', ticket, cookies.requester, {
    filename: 'ticket-requester-private.txt', visibility: 'private',
  });
  assert.equal(requesterPrivate.response.status, 403);
  const agentPrivate = await upload('ticket', ticket, cookies.agent, {
    filename: 'ticket-agent-private.txt', visibility: 'private',
  });
  assert.equal(agentPrivate.response.status, 201);

  const requesterView = await list('ticket', ticket, cookies.requester);
  assert.equal(requesterView.response.status, 200);
  assert.deepEqual(requesterView.data.attachments.map((entry) => entry.filename), ['ticket-public.txt']);
  assert.equal(requesterView.data.can_manage, false);

  const otherGroup = await list('ticket', ticket, cookies['platform-agent']);
  assert.equal(otherGroup.response.status, 404);
  const adminView = await list('ticket', ticket, cookies.admin);
  assert.equal(adminView.response.status, 200);
  assert.equal(adminView.data.attachments.some((entry) => entry.id === agentPrivate.data.attachment.id), true);
});
