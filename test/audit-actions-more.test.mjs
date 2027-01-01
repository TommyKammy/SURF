import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;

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

let app;
let db;
let origin;
const modules = new Map();
const sessions = new Map();

async function sourceModule(relative) {
  if (!modules.has(relative)) {
    const built = await build({
      entryPoints: [join(root, relative)],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'es2023',
      write: false,
    });
    const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
    modules.set(relative, import(url));
  }
  return modules.get(relative);
}

async function login(persona) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona }),
  });
  assert.equal(response.status, 200, `${persona}: ${response.status} ${await response.clone().text()}`);
  const token = await db.prepare(
    'SELECT token FROM local_sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT 1',
  ).bind(persona).first('token');
  assert.ok(token, `session for ${persona}`);
  sessions.set(persona, token);
}

function requestFor(path, { method = 'POST', body, headers = {} } = {}) {
  const next = { ...headers };
  if (method !== 'GET' && method !== 'HEAD' && !next['idempotency-key']) {
    next['idempotency-key'] = randomUUID();
  }
  let payload;
  if (body !== undefined) {
    next['content-type'] ??= 'application/json';
    payload = JSON.stringify(body);
  }
  return new Request('http://127.0.0.1' + path, { method, headers: next, body: payload });
}

async function contextFor(userId, request) {
  const actor = await db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id=? AND active=1`).bind(userId).first();
  assert.ok(actor, `active actor ${userId}`);
  return {
    db,
    actor,
    session: sessions.get(userId) ?? '',
    request,
    correlation: randomUUID(),
  };
}

async function insertTicket({ requester = 'requester', group = 'helpdesk', assignee = 'agent' } = {}) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,kind,version)
    VALUES (?,?,?,?, 'other',2,2,'open',?,?,'',?,?,'incident',1)`).bind(
    id, requester, 'Audit ticket', 'audit fixture', group, assignee, now, now,
  ).run();
  return id;
}

before(async () => {
  app = await start({ environment: 'development', company: { id: 'alpha', mode: 'demo' } });
  db = app.db;
  origin = app.url.origin;
  await login('agent');
  await login('admin');
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
});

test('schedule creation records the schedule.create operation', async () => {
  const { scheduleCreate } = await sourceModule('src/schedules.ts');
  const startsOn = new Date(Date.now() + DAY).toISOString().slice(0, 10);
  const ctx = await contextFor('agent', requestFor('/api/v1/schedules', {
    body: {
      name: 'Audit schedule', kind: 'recurring', title: 'Audit schedule title',
      description: '', category: 'other', ticketKind: 'request', impact: 2, urgency: 2,
      groupId: 'helpdesk', assigneeId: null, active: true, frequency: 'daily',
      every: 1, time: '09:00', startsOn, skipIfOpen: true,
    },
  }));
  const response = await scheduleCreate(ctx);
  const text = await response.text();
  assert.equal(response.status, 201, `${response.status}: ${text.slice(0, 300)}`);
  const result = JSON.parse(text);
  const schedule = await db.prepare('SELECT id,requester_id FROM ticket_schedules WHERE id=?')
    .bind(result.targetId).first();
  assert.ok(schedule, 'schedule row exists');
  assert.equal(schedule.requester_id, 'agent');
  const operations = (await db.prepare(
    'SELECT action,actor_id,target_id FROM operations WHERE target_id=? ORDER BY rowid',
  ).bind(result.targetId).all()).results;
  assert.deepEqual(operations, [{
    action: 'schedule.create', actor_id: 'agent', target_id: result.targetId,
  }]);
});

test('monthly recipient save records the report.recipient operation', async () => {
  const { recipientSave } = await sourceModule('src/surveys.ts');
  const userId = 'audit-recipient-' + randomBytes(4).toString('hex');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,email)
    VALUES (?,'urn:surf:local',?,?,'requester','IT',1,?)`).bind(
    userId, userId, 'Audit Recipient', `${userId}@example.test`,
  ).run();
  const ctx = await contextFor('admin', requestFor(`/api/v1/reports/monthly/recipients/${userId}`, {
    method: 'PUT', body: { active: true, version: null },
  }));
  const response = await recipientSave(ctx, userId);
  const text = await response.text();
  assert.equal(response.status, 201, `${response.status}: ${text.slice(0, 300)}`);
  const row = await db.prepare('SELECT user_id,active,version FROM report_recipients WHERE user_id=?')
    .bind(userId).first();
  assert.deepEqual({ ...row }, { user_id: userId, active: 1, version: 1 });
  const operations = (await db.prepare(
    'SELECT action,actor_id,target_id FROM operations WHERE target_id=? ORDER BY rowid',
  ).bind(userId).all()).results;
  assert.deepEqual(operations, [{
    action: 'report.recipient', actor_id: 'admin', target_id: userId,
  }]);
});

test('ticket relation changes record ticket.link and ticket.unlink operations', async () => {
  const { updateRelation } = await sourceModule('src/ticket-transfer.ts');
  const source = await insertTicket();
  const target = await insertTicket();
  const linkKey = randomUUID();
  const linkCtx = await contextFor('admin', requestFor(`/api/v1/tickets/${source}/related`, {
    headers: { 'idempotency-key': linkKey },
    body: { ticketId: target, version: 1, relatedVersion: 1 },
  }));
  const linked = await updateRelation(linkCtx, source, false);
  const linkedText = await linked.text();
  assert.equal(linked.status, 200, `${linked.status}: ${linkedText.slice(0, 300)}`);
  const [first, second] = [source, target].sort();
  const link = await db.prepare(
    'SELECT event_id FROM surf_ticket_links WHERE first_id=? AND second_id=?',
  ).bind(first, second).first();
  assert.ok(link?.event_id, 'relation row exists');
  const linkOperation = await db.prepare(
    'SELECT action,actor_id,target_id,operation_id FROM operations WHERE operation_id=?',
  ).bind(linkKey).first();
  assert.deepEqual({ ...linkOperation }, {
    action: 'ticket.link', actor_id: 'admin', target_id: source, operation_id: linkKey,
  });
  const unlinkKey = randomUUID();
  const unlinkCtx = await contextFor('admin', requestFor(`/api/v1/tickets/${source}/related`, {
    method: 'DELETE',
    headers: { 'idempotency-key': unlinkKey },
    body: { ticketId: target, version: 1, relatedVersion: 1, linkId: link.event_id },
  }));
  const unlinked = await updateRelation(unlinkCtx, source, true);
  const unlinkedText = await unlinked.text();
  assert.equal(unlinked.status, 200, `${unlinked.status}: ${unlinkedText.slice(0, 300)}`);
  const remaining = await db.prepare(
    'SELECT count(*) AS n FROM surf_ticket_links WHERE first_id=? AND second_id=?',
  ).bind(first, second).first('n');
  assert.equal(Number(remaining), 0);
  const unlinkOperation = await db.prepare(
    'SELECT action,actor_id,target_id,operation_id FROM operations WHERE operation_id=?',
  ).bind(unlinkKey).first();
  assert.deepEqual({ ...unlinkOperation }, {
    action: 'ticket.unlink', actor_id: 'admin', target_id: source, operation_id: unlinkKey,
  });
});

test('workflow configuration records the workflow.configure operation', async () => {
  const { workflows } = await sourceModule('src/workflow-admin.ts');
  const itemId = 'audit-workflow-' + randomBytes(4).toString('hex');
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO catalog_revisions
    (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision)
    VALUES (?,1,'Audit item','Audit summary','[]','other','helpdesk',1)`).bind(itemId).run();
  await db.prepare('INSERT INTO catalog_items(item_id,current_revision) VALUES (?,1)').bind(itemId).run();
  const ctx = await contextFor('admin', requestFor('/api/v1/workflows', {
    body: { item: itemId, version: 1, owner: 'agent', group: 'helpdesk' },
  }));
  const response = await workflows(ctx);
  const text = await response.text();
  assert.equal(response.status, 200, `${response.status}: ${text.slice(0, 300)}`);
  const item = await db.prepare('SELECT current_revision FROM catalog_items WHERE item_id=?')
    .bind(itemId).first();
  assert.equal(Number(item?.current_revision), 2);
  const revision = await db.prepare(
    'SELECT title FROM catalog_revisions WHERE item_id=? AND revision=2',
  ).bind(itemId).first();
  assert.equal(revision?.title, 'Audit item');
  const owner = await db.prepare('SELECT approver_id FROM catalog_owners WHERE item_id=?')
    .bind(itemId).first();
  assert.equal(owner?.approver_id, 'agent');
  const operations = (await db.prepare(
    'SELECT action,actor_id,target_id FROM operations WHERE target_id=? ORDER BY rowid',
  ).bind(itemId).all()).results;
  assert.deepEqual(operations, [{
    action: 'workflow.configure', actor_id: 'admin', target_id: itemId,
  }]);
});
