// Normal HTTP regression for repeated approval handovers.
//
// Both an old database that applied the earlier four-column 0006 handover key
// and a fresh database are migrated by the normal startup path, then the same
// catalog request goes through A->B->C->A->B handovers via the ordinary user
// management API. The request detail, inbox, existing signed attachment,
// delivery recipients, handover history and the single final work ticket must
// all agree with the current successor.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const migrations = new URL('../migrations/', import.meta.url);
const historicalThrough = '0020_delivery_workflow.sql';

const oldUserHandoverBlock =
`-- Global successor chain from 1a user handover. New applications resolve fixed
-- approvers through this table; the request-level table above is only for
-- requests that were already pending at the time of the handover.
CREATE TABLE catalog_user_handovers (
  old_user_id TEXT NOT NULL REFERENCES users(id),
  successor_id TEXT NOT NULL REFERENCES users(id),
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (old_user_id, successor_id),
  CHECK (old_user_id != successor_id)
);
CREATE INDEX catalog_user_handover_successor
  ON catalog_user_handovers(successor_id, occurred_at DESC);

`;

let work;
let worker;
const scenarios = [];

async function migrationSnapshot(dir) {
  await mkdir(dir, { recursive: true });
  for (const file of await readdir(migrations)) {
    if (/^\d+_.+\.sql$/.test(file)) {
      await copyFile(new URL(file, migrations), join(dir, file));
    }
  }
  return dir;
}

async function materializeOld(sourceDir, dir) {
  await mkdir(dir, { recursive: true });
  for (const file of (await readdir(sourceDir)).filter((name) => /^\d+_.+\.sql$/.test(name))) {
    if (file > historicalThrough) continue;
    let sql = await readFile(join(sourceDir, file), 'utf8');
    if (file === '0006_approval_runtime.sql') {
      const currentPk = '  PRIMARY KEY (request_id, content_version, step_index, old_user_id, successor_id),';
      assert.ok(sql.includes(currentPk), 'current 0006 contains the five-column handover key');
      sql = sql.replace(
        currentPk,
        '  PRIMARY KEY (request_id, content_version, step_index, old_user_id),',
      );
      assert.ok(sql.includes(oldUserHandoverBlock), 'current 0006 contains the global handover table');
      sql = sql.replace(oldUserHandoverBlock, '');
    }
    await writeFile(join(dir, file), sql);
  }
  return dir;
}

function call(origin, path, cookie, payload, {
  method, key, headers: extraHeaders = {}, body,
} = {}) {
  const headers = { ...extraHeaders };
  const verb = method ?? (payload === undefined && body === undefined ? 'GET' : 'POST');
  if (cookie) headers.cookie = cookie;
  if (verb !== 'GET') {
    headers.origin = origin;
    headers['idempotency-key'] = key ?? crypto.randomUUID();
    if (payload !== undefined) headers['content-type'] = 'application/json';
  }
  return fetch(origin + '/api/v1/' + path, {
    method: verb,
    headers,
    body: body ?? (payload === undefined ? undefined : JSON.stringify(payload)),
  });
}

async function json(response) {
  const body = await response.json();
  assert.ok(response.ok, `${response.status} ${response.url} ${JSON.stringify(body)}`);
  return body;
}

async function login(origin, persona) {
  const response = await call(origin, 'local/login', null, { persona });
  assert.equal(response.status, 200, await response.clone().text());
  return response.headers.get('set-cookie').split(';')[0];
}

async function startScenario(kind) {
  const dir = await mkdtemp(join(tmpdir(), `surf-handover-repeat-${kind}-`));
  const source = await migrationSnapshot(join(dir, 'migrations'));
  const persist = join(dir, 'db');
  if (kind === 'old') {
    const oldDir = await materializeOld(source, join(dir, 'old-migrations'));
    const bootstrap = await start({ persist, migrationsDir: oldDir });
    const table = await bootstrap.db.prepare(`SELECT sql FROM sqlite_master
      WHERE type = 'table' AND name = 'catalog_approver_handovers'`).first();
    assert.match(table.sql, /PRIMARY KEY \(request_id, content_version, step_index, old_user_id\),/,
      'the old database starts with the historical four-column key');
    await bootstrap.mf.dispose();
  }
  const app = await start({
    persist,
    migrationsDir: source,
    modules: [{ type: 'ESModule', path: worker }],
    modulesRoot: work,
  });
  return { app, dir };
}

async function runScenario(kind) {
  const scenario = await startScenario(kind);
  scenarios.push(scenario);
  const { app } = scenario;
  const origin = app.url.origin;
  const [admin, requester, manager, serviceOwner, agent, platformAgent] = await Promise.all(
    ['admin', 'requester', 'manager', 'service-owner', 'agent', 'platform-agent']
      .map((persona) => login(origin, persona)),
  );
  const item = `handover-repeat-http-${kind}`;
  const title = `引継ぎ繰返し ${kind}`;
  const firstOwner = 'service-owner';

  assert.equal(await app.db.prepare(`SELECT count(*) AS n FROM local_migrations
    WHERE version = '0024_repeat_approver_handover.sql'`).first('n'), 1,
  '0024 is applied exactly once');

  await json(await call(origin, 'deliveries/process', admin, { limit: 100 }));

  const draft = await json(await call(origin, 'catalog-designer', admin, {
    itemId: item,
    title,
    summary: '通常HTTPで連続引継ぎを確認します。',
    category: 'other',
    fulfillmentGroupId: 'helpdesk',
    fields: [
      { key: 'note', label: '内容', type: 'text', required: true, maxLength: 120 },
      { key: 'reason', label: '申請理由', type: 'textarea', required: true,
        maxLength: 600, approvalOnly: true },
    ],
    workflow: {
      schema: 'surf.catalog.workflow', schemaVersion: 1, template: 'multi',
      steps: [
        { key: 'manager', title: '上長', kind: 'manager' },
        { key: 'owner', title: 'システム責任者', kind: 'fixed', approver_id: firstOwner },
      ],
    },
  }));
  await json(await call(origin, `catalog-designer/${item}/publish`, admin, {
    draftVersion: draft.draft.version, expectedRevision: 0,
  }));
  const created = await json(await call(origin, 'requests', requester, {
    itemId: item, revision: 1, answers: { note: '連続引継ぎ', reason: '最終承認の確認' },
  }));
  const requestId = created.targetId;

  let detail = await json(await call(origin, `requests/${requestId}`, manager));
  await json(await call(origin, `requests/${requestId}/decision`, manager, {
    version: detail.request.version, decision: 'approve', reason: '上長確認',
  }));
  detail = await json(await call(origin, `requests/${requestId}`, serviceOwner));
  assert.equal(detail.request.route.effective_approver_id, firstOwner);
  assert.equal(detail.request.route.current_index, 1);
  assert.equal(detail.history.length, 1);
  assert.equal(detail.history[0].actor_id, 'manager');

  const upload = await call(origin,
    `requests/${requestId}/attachments?${new URLSearchParams({
      filename: 'handover-signed.txt', visibility: 'private',
    })}`, serviceOwner, undefined, {
      method: 'POST', key: crypto.randomUUID(),
      headers: { 'content-type': 'text/plain' },
      body: Buffer.from('signed handover attachment'),
    });
  const attachment = await json(upload);
  assert.equal(attachment.attachment.status, 'approved');
  const signed = await json(await call(origin,
    `requests/${requestId}/attachments/${attachment.attachment.id}/download`, serviceOwner, undefined,
    { method: 'POST' }));
  const beforeHandoverDownload = await fetch(new URL(signed.download.url, origin),
    { headers: { cookie: serviceOwner } });
  assert.equal(beforeHandoverDownload.status, 200, 'the existing signature works before handover');

  const handover = async (from, to) => {
    const before = await json(await call(origin, `users/${from}`, admin));
    const response = await call(origin, `users/${from}`, admin, {
      version: before.user.version, successor_id: to,
    }, { method: 'PATCH' });
    assert.equal(response.status, 200, await response.clone().text());
  };
  const visible = async (cookie) => call(origin, `requests/${requestId}`, cookie);
  const inboxHas = async (cookie) => {
    const body = await json(await call(origin, 'inbox', cookie));
    return body.items.some((entry) => entry.type === 'catalog_request'
      && entry.targetId === requestId);
  };
  const process = async () => json(await call(origin, 'deliveries/process', admin, { limit: 100 }));
  const deliveries = async () => json(await call(origin,
    `deliveries?targetId=${encodeURIComponent(requestId)}`, admin));

  await handover(firstOwner, 'agent');
  assert.equal((await visible(serviceOwner)).status, 404, 'the former owner loses request access');
  detail = await json(await visible(agent));
  assert.equal(detail.request.route.effective_approver_id, 'agent');
  assert.equal(detail.request.route.authority, 'handover');
  assert.equal((await visible(platformAgent)).status, 404);
  assert.equal(await inboxHas(agent), true);
  assert.equal(await inboxHas(serviceOwner), false);
  assert.equal((await fetch(new URL(signed.download.url, origin),
    { headers: { cookie: serviceOwner } })).status, 404,
  'a signature issued to the former owner no longer authorizes the old link');
  const successorSign = await json(await call(origin,
    `requests/${requestId}/attachments/${attachment.attachment.id}/download`, agent, undefined,
    { method: 'POST' }));
  assert.equal((await fetch(new URL(successorSign.download.url, origin),
    { headers: { cookie: agent } })).status, 200,
  'the current successor can use the existing signed attachment');
  await process();
  let messages = (await deliveries()).messages;
  assert.ok(messages.some((message) => message.recipient_user_id === 'agent'
    && message.status === 'delivered'), 'the first handover reaches the successor');

  await handover('agent', 'platform-agent');
  assert.equal((await visible(agent)).status, 404);
  detail = await json(await visible(platformAgent));
  assert.equal(detail.request.route.effective_approver_id, 'platform-agent');
  assert.equal(await inboxHas(platformAgent), true);
  assert.equal(await inboxHas(agent), false);
  await process();
  messages = (await deliveries()).messages;
  assert.ok(messages.some((message) => message.recipient_user_id === 'platform-agent'
    && message.status === 'delivered'), 'the second handover reaches the new successor');

  await handover('platform-agent', firstOwner);
  detail = await json(await visible(serviceOwner));
  assert.equal(detail.request.route.effective_approver_id, firstOwner,
    'returning to the originally pinned approver resolves to that person');
  assert.equal(await inboxHas(serviceOwner), true);
  assert.equal(await inboxHas(platformAgent), false);
  await process();

  await handover(firstOwner, 'agent');
  detail = await json(await visible(agent));
  assert.equal(detail.request.route.effective_approver_id, 'agent',
    'a previously used successor can take over again');
  assert.equal(await inboxHas(agent), true);
  assert.equal(await inboxHas(serviceOwner), false);
  await process();

  const history = (await app.db.prepare(`SELECT old_user_id,successor_id,step_index,occurred_at
    FROM catalog_approver_handovers WHERE request_id = ? ORDER BY event_seq`)
    .bind(requestId).all()).results;
  assert.deepEqual(history.map((row) => [row.old_user_id, row.successor_id]),
    [
      [firstOwner, 'agent'],
      [firstOwner, 'platform-agent'],
      [firstOwner, firstOwner],
      [firstOwner, 'agent'],
    ],
    'every handover event is retained, including the repeated pair');
  assert.ok(history.every((row) => row.step_index === 1));
  const handoverEvents = (await app.db.prepare(`SELECT id,payload FROM delivery_events
    WHERE aggregate_id = ? AND event_type = 'catalog.approval_required'
      AND payload LIKE '%"source":"handover"%' ORDER BY rowid`)
    .bind(requestId).all()).results;
  assert.equal(handoverEvents.length, 4, 'each handover event reaches the delivery outbox');
  assert.deepEqual(handoverEvents.map((row) => {
    const payload = JSON.parse(row.payload);
    return [payload.previousApproverId, payload.approverId];
  }), [
    [firstOwner, 'agent'],
    ['agent', 'platform-agent'],
    ['platform-agent', firstOwner],
    [firstOwner, 'agent'],
  ], 'the outbox records the actual predecessor while old_user_id stays pinned');
  const noticeRows = (await app.db.prepare(`SELECT recipient_user_id,channel,status,dedupe_key
    FROM delivery_messages WHERE target_type = 'catalog_request' AND target_id = ?
      AND dedupe_key LIKE '%:handover:%' ORDER BY created_at,id`).bind(requestId).all()).results;
  const notices = new Map();
  for (const row of noticeRows) {
    const generation = Number(/:handover:(\d+):/.exec(row.dedupe_key)?.[1]);
    assert.ok(generation > 0, `handover notice has a generation: ${row.dedupe_key}`);
    if (!notices.has(generation)) notices.set(generation, []);
    notices.get(generation).push(row);
  }
  assert.equal(noticeRows.length, handoverEvents.length * 2,
    'each handover creates one notice per enabled channel, including the repeated successor');
  assert.equal(new Set(noticeRows.map((row) => row.dedupe_key)).size, noticeRows.length,
    'the repeated successor receives a new notice instead of a suppressed duplicate key');
  for (const event of handoverEvents) {
    const payload = JSON.parse(event.payload);
    const stageNotices = notices.get(Number(payload.handoverSeq)) ?? [];
    assert.equal(stageNotices.length, 2, `one notice per channel for handover ${payload.handoverSeq}`);
    assert.deepEqual(stageNotices.map((row) => row.recipient_user_id),
      [payload.approverId, payload.approverId]);
    assert.deepEqual(stageNotices.map((row) => row.channel).sort(), ['email', 'slack']);
    assert.ok(stageNotices.every((row) => row.status === 'delivered'));
  }

  detail = await json(await visible(agent));
  await json(await call(origin, `requests/${requestId}/decision`, agent, {
    version: detail.request.version, decision: 'approve', reason: '最終確認',
  }));
  const completed = await json(await visible(admin));
  assert.equal(completed.request.state, 'approved');
  assert.ok(completed.request.ticket?.id);
  assert.equal((await app.db.prepare('SELECT count(*) AS n FROM tickets WHERE title = ?')
    .bind(title).first('n')), 1, 'final approval creates exactly one work ticket');
  assert.equal(completed.history.length, 2);
  assert.equal(completed.history[0].actor_id, 'manager');
  assert.equal(completed.history[1].approver_id, firstOwner);
  assert.equal(completed.history[1].actor_id, 'agent');
  assert.equal(completed.history[1].authority, 'handover');
  assert.deepEqual((await app.db.prepare(`PRAGMA foreign_key_check`).all()).results, []);
  assert.equal(await app.db.prepare('PRAGMA quick_check').first('quick_check'), 'ok');

  const second = await json(await call(origin, 'requests', requester, {
    itemId: item, revision: 1, answers: { note: '再申請', reason: '引継ぎ後の経路確認' },
  }));
  const secondDetail = await json(await call(origin, `requests/${second.targetId}`, requester));
  assert.equal(secondDetail.request.route.steps[1].approver_id, 'agent',
    'a new application also resolves to the current successor');
}

before(async () => {
  work = await mkdtemp(join(tmpdir(), 'surf-handover-repeat-worker-'));
  worker = join(work, 'worker.mjs');
  await build({
    entryPoints: [join(root, 'src/index.ts')],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2023',
    outfile: worker,
    absWorkingDir: root,
    logLevel: 'silent',
  });
});

after(async () => {
  for (const scenario of scenarios) {
    await scenario.app?.mf.dispose();
    await rm(scenario.dir, { recursive: true, force: true });
  }
  if (work) await rm(work, { recursive: true, force: true });
});

test('old applied 0006 database keeps one current approver through repeated normal HTTP handovers', async () => {
  await runScenario('old');
});

test('fresh database keeps one current approver through repeated normal HTTP handovers', async () => {
  await runScenario('fresh');
});
