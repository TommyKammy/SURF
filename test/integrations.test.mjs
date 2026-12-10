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
import { integrationRoute, integrationAnonymousRoute } from '${root}src/integrations/router.ts';
import { HttpError } from '${root}src/http.ts';
import { unauthenticated } from '${root}src/identity.ts';
const integrationPath = (path) => path === '/api/v1/integrations' || path.startsWith('/api/v1/integrations/');
const anonymousPath = (path, method) => method === 'GET'
  ? /^\\/api\\/v1\\/integrations\\/idp\\/(session)$/.test(path)
  : /^\\/api\\/v1\\/integrations\\/idp\\/(exchange|revoke)$/.test(path);
const cookie = (request) => /(?:^|;\\s*)surf_session=([a-f\\d.-]{73})(?:;|$)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '';
async function digest(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2,'0')).join('');
}
function actorFor(db, session) {
  return db.prepare(\`SELECT u.id,u.role,u.name,u.department,u.authz_version FROM local_sessions s
    JOIN users u ON u.id = s.user_id AND u.active = 1 WHERE s.token = ? AND s.expires_at > unixepoch()\`).bind(session).first();
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!integrationPath(url.pathname)) return base.fetch(request, env);
    const db = env.DB.withSession('first-primary');
    const correlation = crypto.randomUUID();
    try {
      if (request.method !== 'GET' && request.headers.get('origin') !== url.origin) {
        throw new HttpError(403, 'ORIGIN_DENIED', '同じオリジンから送信してください。');
      }
      if (anonymousPath(url.pathname, request.method)) {
        const anonymous = await integrationAnonymousRoute(request, db, url);
        if (anonymous !== undefined) return anonymous;
      }
      const session = await digest(cookie(request));
      const actor = await actorFor(db, session);
      if (!actor) throw unauthenticated();
      const response = await integrationRoute({ db, actor, request, correlation, session }, url);
      if (response !== undefined) return response;
      return base.fetch(request, env);
    } catch (err) {
      const error = err instanceof HttpError ? err : new HttpError(500, 'INTERNAL_ERROR', '処理を完了できませんでした。');
      if (error.status === 500) console.error(JSON.stringify({ correlation, error: String(err), stack: err?.stack }));
      return Response.json({ schemaVersion: 1, code: error.code, message: error.message, correlationId: correlation }, { status: error.status });
    }
  }
};`;

let app;
let dir;
let work;
let worker;
let origin;
let requester;
let agent;
let platformAgent;
let admin;
let requesterEmail;
let adminEmail;

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'surf-integrations-worker-'));
  await writeFile(join(work, 'wrapper.ts'), wrapperSource);
  worker = join(work, 'worker.mjs');
  await build({
    entryPoints: [join(work, 'wrapper.ts')], bundle: true, platform: 'neutral',
    format: 'esm', target: 'es2023', outfile: worker,
  });
  dir = await mkdtemp(join(tmpdir(), 'surf-integrations-test-'));
  app = await start({
    persist: dir,
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: work,
  });
  origin = app.url.origin;
  [requester, agent, platformAgent, admin] = await Promise.all(
    ['requester', 'agent', 'platform-agent', 'admin'].map(login),
  );
  requesterEmail = (await app.db.prepare(`SELECT email FROM users WHERE id = 'requester'`).first()).email;
  adminEmail = (await app.db.prepare(`SELECT email FROM users WHERE id = 'admin'`).first()).email;
});

after(async () => {
  await app?.mf.dispose();
  if (dir) await rm(dir, { recursive: true, force: true });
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
  const method = options.method ?? (payload === undefined ? 'GET' : 'POST');
  if (method !== 'GET') {
    headers.origin = origin;
    headers['idempotency-key'] = options.key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

async function json(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

async function count(sql, ...args) {
  return (await app.db.prepare(sql).bind(...args).first()).n;
}

async function issueAssertion(payload) {
  return json(await call('integrations/idp/assertions', admin, {
    subject: 'external-admin', email: adminEmail, displayName: '高橋 蓮',
    audience: 'surf-local', nonce: 'nonce-stage6-123', redirectUri: 'http://localhost:8794/integrations/callback',
    ttlSeconds: 120, ...payload,
  }));
}

test('migrates stage 6 and exposes only local per-source contract tests', async () => {
  assert.equal(await count(`SELECT count(*) AS n FROM integration_connections`), 10);
  assert.equal((await app.db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
  assert.equal((await call('integrations', requester)).status, 403);

  const dashboard = await json(await call('integrations', admin));
  assert.equal(dashboard.mode, 'local_mock');
  assert.equal(dashboard.external, false);
  assert.equal(dashboard.realServiceVerified, false);
  assert.match(dashboard.note, /未検証/);
  assert.equal(dashboard.sources.length, 10);
  assert.ok(dashboard.sources.every((source) => source.mode === 'local_mock'));

  const tested = await call('integrations/tests', admin, {});
  assert.equal(tested.status, 201, await tested.clone().text());
  const result = await json(tested);
  assert.equal(result.runs.length, 10);
  assert.ok(result.runs.every((run) => run.state === 'passed'), JSON.stringify(result.runs));
  assert.ok(result.runs.every((run) => run.external === 0 && run.verification === 'local_mock_contract'));
  assert.match(result.note, /実外部サービスは未検証/);

  const specific = await json(await call('integrations/tests/scim-okta', admin, {}));
  assert.equal(specific.runs.length, 1);
  assert.equal(specific.runs[0].source, 'scim-okta');
  assert.equal(await count(`SELECT count(*) AS n FROM integration_test_runs WHERE external != 0`), 0);
});

test('separates the IdP assertion/session boundary from surf_session', async () => {
  const issued = await issueAssertion();
  assert.equal(issued.mode, 'local_mock');
  assert.equal(issued.external, false);
  assert.ok(issued.assertion);

  const exchanged = await call('integrations/idp/exchange', undefined, {
    assertion: issued.assertion, nonce: 'nonce-stage6-123',
    redirectUri: 'http://localhost:8794/integrations/callback', audience: 'surf-local',
  });
  assert.equal(exchanged.status, 200, await exchanged.clone().text());
  const session = await exchanged.json();
  assert.equal(session.coreSession, false);
  assert.equal(session.scope, 'integration');
  assert.equal(session.separation, 'integration_session_only');
  assert.equal(session.localUser.id, 'admin');
  const integrationCookie = exchanged.headers.get('set-cookie').split(';')[0];
  assert.match(integrationCookie, /^surf_integration_session=/);

  const read = await json(await call('integrations/idp/session', integrationCookie));
  assert.equal(read.identity.subject, 'external-admin');
  assert.equal(read.coreSession, false);

  assert.equal((await call('integrations/idp/session', admin)).status, 401);
  assert.equal((await call('me', integrationCookie)).status, 401,
    'the integration cookie must not authenticate the business API');
  assert.equal((await call('integrations/idp/exchange', undefined, {
    assertion: issued.assertion, nonce: 'nonce-stage6-123',
    redirectUri: 'http://localhost:8794/integrations/callback', audience: 'surf-local',
  })).status, 401);

  const wrongNonce = await issueAssertion({ nonce: 'nonce-stage6-456' });
  assert.equal((await call('integrations/idp/exchange', undefined, {
    assertion: wrongNonce.assertion, nonce: 'nonce-stage6-999',
    redirectUri: 'http://localhost:8794/integrations/callback', audience: 'surf-local',
  })).status, 401);

  const expired = await issueAssertion({ subject: 'expired-admin', nonce: 'nonce-stage6-789' });
  await app.db.prepare(`UPDATE integration_idp_assertions SET expires_at = 0
    WHERE subject = 'expired-admin'`).run();
  assert.equal((await call('integrations/idp/exchange', undefined, {
    assertion: expired.assertion, nonce: 'nonce-stage6-789',
    redirectUri: 'http://localhost:8794/integrations/callback', audience: 'surf-local',
  })).status, 401);

  assert.equal((await call('integrations/idp/revoke', integrationCookie, {})).status, 200);
  assert.equal((await call('integrations/idp/session', integrationCookie)).status, 401);
  assert.equal((await call('integrations/idp/assertions', requester, {
    subject: 'nope', email: requesterEmail, displayName: '権限なし', nonce: 'nonce-stage6-000',
    redirectUri: 'http://localhost:8794/callback',
  })).status, 403);
});

test('syncs SCIM departments, managers and deactivation by external id without duplicates', async () => {
  const users = [
    {
      externalId: 'okta-mgr', userName: 'okta.mgr@example.test', displayName: '岡田 部長',
      active: true, department: '連携検証部', departmentExternalId: 'dept-ext-1', jobTitle: '部長',
    },
    {
      externalId: 'okta-user-1', userName: 'okta.user@example.test', displayName: '岡田 太郎',
      active: true, department: '連携検証部', departmentExternalId: 'dept-ext-1',
      managerExternalId: 'okta-mgr', jobTitle: '担当',
    },
  ];
  const first = await call('integrations/scim/scim-okta/sync', admin, { users });
  assert.equal(first.status, 201, await first.clone().text());
  const firstRun = await json(first);
  assert.equal(firstRun.run.state, 'succeeded');
  assert.deepEqual(
    [firstRun.run.summary.created, firstRun.run.summary.updated, firstRun.run.summary.rejected],
    [2, 0, 0],
  );
  const rows = (await app.db.prepare(`SELECT id,issuer,subject,name,email,active,manager_id,department
    FROM users WHERE issuer = 'urn:surf:scim:scim-okta' ORDER BY subject`).all()).results;
  assert.equal(rows.length, 2);
  const manager = rows.find((row) => row.subject === 'okta-mgr');
  const member = rows.find((row) => row.subject === 'okta-user-1');
  assert.equal(member.manager_id, manager.id);
  assert.equal(member.department, '連携検証部');
  assert.equal(await count(`SELECT count(*) AS n FROM integration_external_ids
    WHERE source = 'scim-okta' AND resource_type = 'user'`), 2);

  const repeated = await json(await call('integrations/scim/scim-okta/sync', admin, { users }));
  assert.equal(repeated.run.summary.created, 0);
  assert.equal(repeated.run.summary.unchanged, 2);
  assert.equal(await count(`SELECT count(*) AS n FROM users WHERE issuer = 'urn:surf:scim:scim-okta'`), 2);

  const updatedUsers = users.map((user) => user.externalId === 'okta-user-1'
    ? { ...user, displayName: '岡田 次郎', jobTitle: '主任' } : user);
  const updated = await json(await call('integrations/scim/scim-okta/sync', admin, { users: updatedUsers }));
  assert.equal(updated.run.summary.updated, 1);

  const token = crypto.randomUUID() + '.' + crypto.randomUUID();
  const digest = async (value) => {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  };
  await app.db.prepare(`INSERT INTO local_sessions(token,user_id,expires_at) VALUES (?,?,unixepoch() + 3600)`)
    .bind(await digest(token), member.id).run();
  const session = 'surf_session=' + token;
  assert.equal((await call('me', session)).status, 200);

  const deactivated = await json(await call('integrations/scim/scim-okta/sync', admin, {
    users: updatedUsers.map((user) => user.externalId === 'okta-user-1' ? { ...user, active: false } : user),
  }));
  assert.equal(deactivated.run.summary.deactivated, 1);
  assert.equal((await app.db.prepare('SELECT active FROM users WHERE id = ?').bind(member.id).first()).active, 0);
  assert.equal((await call('me', session)).status, 401);
  assert.equal((await app.db.prepare(`SELECT active FROM integration_external_ids
    WHERE source = 'scim-okta' AND resource_type = 'user' AND external_id = 'okta-user-1'`).first()).active, 0);

  const rejected = await json(await call('integrations/scim/scim-okta/sync', admin, {
    users: [{
      externalId: 'okta-duplicate', userName: adminEmail, displayName: '重複 ユーザー',
      active: true, department: '連携検証部',
    }],
  }));
  assert.equal(rejected.run.state, 'manual_required');
  assert.equal(rejected.run.summary.rejected, 1);
  assert.equal(rejected.manualRequired, true);
  assert.ok((await json(await call('integrations', admin))).manual.some((row) => row.reason === 'EMAIL_TAKEN'));
});

test('creates tickets and thread replies from authorized senders only', async () => {
  const created = await call('integrations/email/inbound', admin, {
    from: requesterEmail, subject: 'VPN 接続でエラーになります',
    text: '今朝から VPN の認証エラーが続いています。', messageId: '<mail-stage6-1@example.test>',
  });
  assert.equal(created.status, 201, await created.clone().text());
  const result = await json(created);
  assert.equal(result.status, 'ticket_created');
  assert.equal(result.ticket.title, 'VPN 接続でエラーになります');
  const ticketId = result.ticket.id;
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_events
    WHERE aggregate_id = ? AND event_type = 'ticket.created'`, ticketId), 1);

  const duplicate = await json(await call('integrations/email/inbound', admin, {
    from: requesterEmail, subject: 'VPN 接続でエラーになります',
    text: '今朝から VPN の認証エラーが続いています。', messageId: '<mail-stage6-1@example.test>',
  }));
  assert.equal(duplicate.replay, true);
  assert.equal(await count(`SELECT count(*) AS n FROM integration_inbound_messages
    WHERE external_message_id = '<mail-stage6-1@example.test>'`), 1);
  assert.equal((await call('integrations/email/inbound', admin, {
    from: requesterEmail, subject: 'VPN 接続でエラーになります',
    text: '内容を変えた再送', messageId: '<mail-stage6-1@example.test>',
  })).status, 409);

  const reply = await json(await call('integrations/email/inbound', admin, {
    from: requesterEmail, subject: 'Re: VPN 接続でエラーになります',
    text: '再起動後も同じエラーです。', messageId: '<mail-stage6-2@example.test>',
    inReplyTo: '<mail-stage6-1@example.test>',
  }));
  assert.equal(reply.status, 'reply_created');
  assert.equal(reply.ticket.id, ticketId);
  assert.equal(await count(`SELECT count(*) AS n FROM replies WHERE ticket_id = ? AND body = ?`,
    ticketId, '再起動後も同じエラーです。'), 1);
  assert.equal(await count(`SELECT count(*) AS n FROM delivery_events
    WHERE aggregate_id = ? AND event_type = 'ticket.reply.public'`, ticketId), 1);

  const unknown = await call('integrations/email/inbound', admin, {
    from: 'unknown@example.invalid', subject: '外部からの問い合わせ',
    text: 'この送信者は社員ではありません。', messageId: '<mail-stage6-3@example.invalid>',
  });
  assert.equal(unknown.status, 202);
  assert.equal((await unknown.json()).reason, 'SENDER_NOT_AUTHORIZED');
  assert.equal(await count(`SELECT count(*) AS n FROM tickets WHERE title = '外部からの問い合わせ'`), 0);

  const outsider = await call('integrations/email/inbound', admin, {
    from: 'platform-agent@example.test', subject: 'Re: VPN 接続でエラーになります',
    text: '担当外グループからの返信です。', messageId: '<mail-stage6-4@example.test>',
    inReplyTo: '<mail-stage6-1@example.test>',
  });
  assert.equal(outsider.status, 202);
  assert.equal((await outsider.json()).reason, 'SENDER_NOT_AUTHORIZED');
});

test('delivers chat through the outbox and supports destination failures plus manual retry', async () => {
  const slack = await json(await call('integrations/connections/slack', admin, { status: 'disabled' }, { method: 'PATCH' }));
  assert.equal(slack.connection.status, 'disabled');
  const created = await json(await call('tickets', requester, {
    title: 'チャット配送の確認', description: 'outbox のローカル配送を確認します。',
    category: 'other', impact: 2, urgency: 2, kind: 'incident',
  }));
  const ticketId = created.targetId;
  const first = await json(await call('integrations/deliveries/process', admin, {
    limit: 100, maxAttempts: 2,
  }));
  assert.equal(first.external, false);
  assert.ok(first.notifications.retried >= 1, JSON.stringify(first.notifications));
  const slackMessages = (await app.db.prepare(`SELECT id,status,address FROM delivery_messages
    WHERE target_id = ? AND channel = 'slack'`).bind(ticketId).all()).results;
  assert.ok(slackMessages.length >= 1);
  assert.ok(slackMessages.every((message) => ['retry', 'failed'].includes(message.status)));

  await json(await call('integrations/connections/slack', admin, { status: 'available' }, { method: 'PATCH' }));
  const retried = await call('integrations/deliveries/' + slackMessages[0].id + '/retry', admin, {});
  assert.equal(retried.status, 200, await retried.clone().text());
  const second = await json(await call('integrations/deliveries/process', admin, { limit: 100, maxAttempts: 2 }));
  assert.ok(second.notifications.delivered >= 1);
  assert.equal((await app.db.prepare('SELECT status FROM delivery_messages WHERE id = ?')
    .bind(slackMessages[0].id).first()).status, 'delivered');
  const sink = await app.db.prepare(`SELECT detail FROM delivery_sink WHERE message_id = ?`)
    .bind(slackMessages[0].id).first();
  assert.equal(JSON.parse(sink.detail).external, false);
  assert.equal(JSON.parse(sink.detail).integrationSource, 'slack');

  const destination = await app.db.prepare(`SELECT address FROM delivery_destinations
    WHERE user_id = 'agent' AND channel = 'slack'`).first();
  await app.db.prepare(`UPDATE delivery_destinations SET address = 'https://outside.example/slack'
    WHERE user_id = 'agent' AND channel = 'slack'`).run();
  const created2 = await json(await call('tickets', requester, {
    title: '宛先認可の確認', description: '外部URLはローカル宛先として拒否します。',
    category: 'other', impact: 2, urgency: 2, kind: 'incident',
  }));
  const denied = await json(await call('integrations/deliveries/process', admin, { limit: 100, maxAttempts: 1 }));
  assert.ok(denied.notifications.failed >= 1, JSON.stringify({
    notifications: denied.notifications,
    messages: (await app.db.prepare(`SELECT channel,address,status,last_error FROM delivery_messages
      WHERE target_id = ?`).bind(created2.targetId).all()).results,
  }));
  const deniedMessage = await app.db.prepare(`SELECT id,status,last_error FROM delivery_messages
    WHERE target_id = ? AND channel = 'slack'`).bind(created2.targetId).first();
  assert.equal(deniedMessage.status, 'failed');
  assert.match(deniedMessage.last_error, /LOCAL_ADDRESS_REQUIRED|RECIPIENT_NOT_AUTHORIZED/);

  await app.db.prepare(`UPDATE delivery_destinations SET address = ?
    WHERE user_id = 'agent' AND channel = 'slack'`).bind(destination.address).run();
  assert.equal((await call('integrations/deliveries/' + deniedMessage.id + '/retry', admin, {})).status, 200);
  await json(await call('integrations/deliveries/process', admin, { limit: 100, maxAttempts: 1 }));
  assert.equal((await app.db.prepare('SELECT status FROM delivery_messages WHERE id = ?')
    .bind(deniedMessage.id).first()).status, 'delivered');
});

test('runs Okta/Entra/device jobs idempotently and continues after manual failure', async () => {
  const assetPayload = {
    externalId: 'okta-asset-1', assetTag: 'OKTA-ASSET-1', name: 'Okta 管理端末',
    category: 'device', status: 'in_use', groupId: 'helpdesk', assignedUserEmail: adminEmail,
    serialNumber: 'SN-OKTA-1', location: '東京本社',
  };
  const created = await call('integrations/okta/jobs', admin, {
    operationKey: 'asset-create-1', kind: 'asset.sync', payload: assetPayload, externalId: 'okta-asset-1',
    maxAttempts: 2,
  });
  assert.equal(created.status, 201, await created.clone().text());
  const job = await json(created);
  const processed = await json(await call('integrations/jobs/process', admin, { limit: 50 }));
  assert.ok(processed.jobs.succeeded >= 1);
  const asset = await app.db.prepare(`SELECT id,asset_tag,name,status FROM assets WHERE asset_tag = 'OKTA-ASSET-1'`)
    .first();
  assert.equal(asset.name, 'Okta 管理端末');
  assert.equal(await count(`SELECT count(*) AS n FROM integration_external_ids
    WHERE source = 'okta' AND resource_type = 'asset' AND external_id = 'okta-asset-1'`), 1);

  const replay = await json(await call('integrations/okta/jobs', admin, {
    operationKey: 'asset-create-1', kind: 'asset.sync', payload: assetPayload, externalId: 'okta-asset-1',
    maxAttempts: 2,
  }));
  assert.equal(replay.replay, true);
  assert.equal((await call('integrations/okta/jobs', admin, {
    operationKey: 'asset-create-1', kind: 'asset.sync', payload: { ...assetPayload, name: '別名' },
    externalId: 'okta-asset-1', maxAttempts: 2,
  })).status, 409);

  await json(await call('integrations/okta/jobs', admin, {
    operationKey: 'asset-update-1', kind: 'asset.sync',
    payload: { ...assetPayload, name: 'Okta 管理端末（更新）', status: 'maintenance' },
    externalId: 'okta-asset-1', maxAttempts: 2,
  }));
  await json(await call('integrations/jobs/process', admin, { limit: 50 }));
  assert.equal((await app.db.prepare(`SELECT name,status FROM assets WHERE id = ?`).bind(asset.id).first()).name,
    'Okta 管理端末（更新）');
  assert.ok(await count(`SELECT count(*) AS n FROM asset_history WHERE asset_id = ?`, asset.id) >= 2);

  const failing = await json(await call('integrations/entra/jobs', admin, {
    operationKey: 'entra-fail-1', kind: 'device.sync',
    payload: { ...assetPayload, externalId: 'entra-asset-1', assetTag: 'ENTRA-ASSET-1', fail: true },
    externalId: 'entra-asset-1', maxAttempts: 2,
  }));
  let cycle = await json(await call('integrations/jobs/process', admin, { limit: 50, source: 'entra' }));
  assert.ok(cycle.jobs.retried >= 1);
  cycle = await json(await call('integrations/jobs/process', admin, { limit: 50, source: 'entra' }));
  assert.ok(cycle.jobs.manual >= 1);
  const manualJob = await app.db.prepare(`SELECT state,last_error FROM integration_jobs WHERE id = ?`)
    .bind(failing.job.id).first();
  assert.equal(manualJob.state, 'manual_required');
  assert.match(manualJob.last_error, /LOCAL_MOCK_FAILURE/);
  assert.ok((await json(await call('integrations', admin))).manual.some((row) => row.resource_id === failing.job.id));

  const retried = await call('integrations/jobs/' + failing.job.id + '/retry', admin, {
    payload: { ...assetPayload, externalId: 'entra-asset-1', assetTag: 'ENTRA-ASSET-1', name: 'Entra 端末' },
  });
  assert.equal(retried.status, 200, await retried.clone().text());
  cycle = await json(await call('integrations/jobs/process', admin, { limit: 50, source: 'entra' }));
  assert.ok(cycle.jobs.succeeded >= 1);
  assert.equal((await app.db.prepare('SELECT state FROM integration_jobs WHERE id = ?')
    .bind(failing.job.id).first()).state, 'succeeded');

  const device = await call('integrations/asset-sync/jobs', admin, {
    operationKey: 'device-sync-1', kind: 'device.sync',
    payload: {
      externalId: 'mdm-device-1', assetTag: 'MDM-DEVICE-1', name: 'MDM 端末',
      category: 'device', status: 'in_stock', groupId: 'helpdesk',
    },
    externalId: 'mdm-device-1', maxAttempts: 2,
  });
  assert.equal(device.status, 201);
  await json(await call('integrations/jobs/process', admin, { limit: 50, source: 'asset-sync' }));
  assert.equal(await count(`SELECT count(*) AS n FROM assets WHERE asset_tag = 'MDM-DEVICE-1'`), 1);

  const deactivate = await call('integrations/okta/jobs', admin, {
    operationKey: 'deactivate-okta-user-1', kind: 'user.deactivate',
    payload: { externalId: 'okta-user-1' }, maxAttempts: 2,
  });
  assert.equal(deactivate.status, 201);
  await json(await call('integrations/jobs/process', admin, { limit: 50, source: 'okta' }));
  assert.equal((await app.db.prepare(`SELECT active FROM users WHERE issuer = 'urn:surf:scim:scim-okta'
    AND subject = 'okta-user-1'`).first()).active, 0);
});

test('requires opt-in and returns only pre-authorized published KB citations', async () => {
  const initial = await json(await call('integrations/ai/preferences', requester));
  assert.equal(initial.enabled, false);
  const denied = await call('integrations/ai/search', requester, { query: 'VPN' });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'AI_OPT_IN_REQUIRED');

  await json(await call('integrations/ai/preferences', requester, { enabled: true }, { method: 'PATCH' }));
  const found = await json(await call('integrations/ai/search', requester, { query: 'VPN' }));
  assert.equal(found.includedBeforeRetrieval, true);
  assert.equal(found.external, false);
  assert.ok(found.citations.length >= 1);
  for (const citation of found.citations) {
    const article = await app.db.prepare('SELECT published_version FROM articles WHERE id = ?')
      .bind(citation.articleId).first();
    assert.equal(citation.version, article.published_version);
    assert.notEqual(citation.visibility, 'staff');
    assert.equal(citation.published, true);
  }

  const hidden = await json(await call('integrations/ai/search', requester, { query: 'トリアージ' }));
  assert.equal(hidden.resultCount, 0);
  assert.equal(hidden.answer, null);
  assert.equal((await call('integrations/ai/search', agent, { query: 'トリアージ' })).status, 403,
    'agent must opt in first');
  await json(await call('integrations/ai/preferences', agent, { enabled: true }, { method: 'PATCH' }));
  const staffAllowed = await json(await call('integrations/ai/search', agent, { query: 'トリアージ' }));
  assert.ok(staffAllowed.citations.some((citation) => citation.visibility === 'staff'));

  const id = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO articles(id,current_version,published_version) VALUES (?,1,NULL)`).bind(id),
    app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,department,
      author_id,created_at) VALUES (?,1,'未公開の固有語','IT','未公開本文','company',NULL,'admin',?)`)
      .bind(id, new Date().toISOString()),
  ]);
  await json(await call('integrations/ai/preferences', admin, { enabled: true }, { method: 'PATCH' }));
  const unpublished = await json(await call('integrations/ai/search', admin, { query: '未公開の固有語' }));
  assert.equal(unpublished.resultCount, 0);
  assert.ok(await count(`SELECT count(*) AS n FROM integration_ai_queries`) >= 4);

  await json(await call('integrations/ai/preferences', requester, { enabled: false }, { method: 'PATCH' }));
  assert.equal((await call('integrations/ai/search', requester, { query: 'VPN' })).status, 403);
});

test('renders the integration UI with explicit local-only and manual states', async () => {
  const ui = await import('../public/integrations-ui.js');
  const data = {
    mode: 'local_mock', external: false, realServiceVerified: false,
    summary: { openManual: 1, pendingJobs: 1, rejectedInbound: 1 },
    sources: [{
      source: 'scim-okta', kind: 'scim', label: 'Okta <script>alert(1)</script>',
      boundary: 'ローカル模擬のみ', status: 'available', capabilities: ['scim.user.sync'],
      lastTest: { state: 'passed', finishedAt: new Date().toISOString(), checks: [{ name: 'local', ok: true, detail: 'ok' }] },
    }],
    manual: [{ source: 'entra', resource_type: 'job', resource_id: 'job-1', reason: 'LOCAL_MOCK_FAILURE' }],
    inbound: [{ subject: '件名', sender: 'a@example.test', thread_key: 't', status: 'rejected', reason: 'SENDER_NOT_AUTHORIZED', created_at: new Date().toISOString() }],
    jobs: [{ id: 'job-1', source: 'entra', kind: 'device.sync', operation_key: 'k', state: 'manual_required', attempts: 2, max_attempts: 2, last_error: 'x', created_at: new Date().toISOString() }],
    deliveries: { counts: [], recent: [] },
  };
  const html = ui.renderIntegrations(data, { enabled: false });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /localhost の模擬接続だけ/);
  assert.match(html, /実 OIDC \/ SCIM/);
  assert.match(html, /手動継続/);
  assert.match(html, /再投入/);
  assert.match(html, /オプトイン/);
  assert.match(html, /模擬受信・同期・ジョブ投入/);
  assert.match(html, /data-integration-form="email-inbound"/);
  assert.equal(ui.localOnlyNotice().includes('外部への送信・接続'), true);
  const answer = ui.renderAiAnswer({
    answer: '確認済み', note: 'ローカル',
    citations: [{ articleId: 'a', version: 2, title: '<b>記事</b>', visibility: 'company', link: '#article/a' }],
  });
  assert.match(answer, /第2版/);
  assert.doesNotMatch(answer, /<b>記事<\/b>/);
});
