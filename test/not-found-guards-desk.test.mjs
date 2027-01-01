import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
if (typeof crypto.subtle.timingSafeEqual !== 'function') {
  Object.defineProperty(crypto.subtle, 'timingSafeEqual', {
    value(a, b) {
      const left = new Uint8Array(a);
      const right = new Uint8Array(b);
      if (left.length !== right.length) return false;
      let diff = 0;
      for (let index = 0; index < left.length; index += 1) diff |= left[index] ^ right[index];
      return diff === 0;
    },
  });
}
const EXTERNAL_KEY = 'surf_ext_v1_' + '7'.repeat(64);
const ASSET_ID = '11111111-1111-4111-8111-111111111111';
const TICKET_ID = 'c0000000-0000-4000-8000-000000000001';
const PLATFORM_TICKET = 'c0000000-0000-4000-8000-000000000006';
const LICENSE_ID = 'd0000000-0000-4000-8000-000000000003';

const MISSING = { status: 404, code: 'NOT_FOUND', message: '対象を表示できません。' };
const NOT_APPROVED = {
  status: 403, code: 'ASSIST_NOT_APPROVED',
  message: 'この送信先と目的は、管理者が承認していません。',
};

let app;
let db;
let origin;
let bucket;
let baseCompany;
let companyNoIntake;
let companyNoContractor;
let attachmentSecret;
let attachmentEnv;
let assistEnv;
let modules;
let quotaPromise = null;
const sessions = new Map();

const sha256Hex = value => createHash('sha256').update(value).digest('hex');
const b64url = value => Buffer.from(value).toString('base64url');

function signedAttachmentToken(payload, secret) {
  const key = createHash('sha256').update(`surf-attachments-v1:${secret}`).digest();
  const body = b64url(JSON.stringify(payload));
  const signature = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function requestFor(path, { method = 'GET', body, headers = {} } = {}) {
  const url = path.startsWith('http') ? path : 'http://127.0.0.1' + path;
  const next = { ...headers };
  if (method !== 'GET' && method !== 'HEAD') {
    next['idempotency-key'] ??= randomUUID();
  }
  let payload;
  if (body !== undefined) {
    next['content-type'] ??= 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return new Request(url, { method, headers: next, body: payload });
}

function urlFor(path) {
  return new URL(path.startsWith('http') ? path : 'http://127.0.0.1' + path);
}

async function contextFor(userId, request, { company = baseCompany } = {}) {
  const actor = await db.prepare(
    `SELECT id,role,name,department,authz_version FROM users WHERE id=? AND active=1`,
  ).bind(userId).first();
  assert.ok(actor, `active actor ${userId}`);
  const session = sessions.get(userId);
  assert.ok(session, `session for ${userId}`);
  return {
    db, actor, session, request, correlation: randomUUID(), company,
  };
}

async function loadModules() {
  const entries = {
    absences: './src/absences.ts',
    articles: './src/articles.ts',
    assetLifecycle: './src/asset-lifecycle.ts',
    assetReview: './src/asset-review.ts',
    assets: './src/assets.ts',
    assistAutoReplyTrial: './src/assist-auto-reply-trial.ts',
    assistEscalation: './src/assist-escalation.ts',
    assistExternalRoute: './src/assist-external-route.ts',
    assistKnowledge: './src/assist-knowledge.ts',
    assistMonitor: './src/assist-monitor.ts',
    assistPolicy: './src/assist-policy.ts',
    assistReplyPolicy: './src/assist-reply-policy.ts',
    assistScope: './src/assist-scope.ts',
    assistShadow: './src/assist-shadow.ts',
    assistUsage: './src/assist-usage.ts',
    assist: './src/assist.ts',
    attachments: './src/attachments.ts',
    changes: './src/changes.ts',
    contractorWork: './src/contractor-work.ts',
    deskArticles: './src/desk-articles.ts',
    deskTickets: './src/desk-tickets.ts',
    deviceWork: './src/device-work.ts',
    draflow: './src/draflow.ts',
    equipmentLoans: './src/equipment-loans.ts',
    governance: './src/governance.ts',
    incidentProposals: './src/incident-proposals.ts',
    licenses: './src/licenses.ts',
    outages: './src/outages.ts',
    policies: './src/policies.ts',
    replyTemplates: './src/reply-templates.ts',
    schedules: './src/schedules.ts',
    ticketSla: './src/ticket-sla.ts',
    tickets: './src/tickets.ts',
  };
  const contents = Object.entries(entries)
    .map(([name, file]) => `export * as ${name} from ${JSON.stringify(file)};`)
    .join('\n');
  const built = await build({
    stdin: {
      contents,
      resolveDir: root,
      sourcefile: 'guard-modules.ts',
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2023',
    write: false,
  });
  const url = 'data:text/javascript;base64,'
    + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

async function login(userId) {
  const response = await fetch(origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: userId }),
  });
  assert.equal(response.status, 200, `${userId}: ${response.status} ${await response.text()}`);
  const token = await db.prepare(
    `SELECT token FROM local_sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT 1`,
  ).bind(userId).first('token');
  assert.ok(token, `stored session for ${userId}`);
  sessions.set(userId, token);
}

async function snapshot(tables) {
  const results = await db.batch(tables.map(name => db.prepare(`SELECT * FROM "${name}"`)));
  return Object.fromEntries(tables.map((name, index) => [
    name,
    results[index].results.map(row => JSON.stringify(row)).sort().join('\n'),
  ]));
}

async function expectRefusal(label, action, expected, tables = []) {
  const before = tables.length ? await snapshot(tables) : null;
  let error = null;
  let value;
  try {
    value = await action();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, `${label}: expected ${expected.status} ${expected.code}, returned ${value?.status ?? String(value)}`);
  assert.equal(error.status, expected.status, `${label}: status (${error.message})`);
  assert.equal(error.code, expected.code, `${label}: code`);
  if (expected.message !== undefined) {
    assert.equal(error.message, expected.message, `${label}: message`);
  }
  if (before) {
    assert.deepEqual(await snapshot(tables), before, `${label}: database changed`);
  }
  return error;
}

async function insertOperation({
  actor = 'admin', action, target, detail = '{}', event = randomUUID(),
  operation = randomUUID(), input = null, occurredAt = new Date().toISOString(),
}) {
  const hash = input === null ? 'a'.repeat(64) : sha256Hex(JSON.stringify([action, input]));
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    event, actor, operation, action, target, hash, detail, randomUUID(), occurredAt,
  ).run();
  return { event, operation };
}

async function insertTicket({
  id = randomUUID(), requester = 'requester', group = 'helpdesk', assignee = null,
  status = 'open', category = 'other', kind = 'incident', title = 'Guard ticket',
  description = 'Guard ticket detail', impact = 2, urgency = 2, version = 1,
} = {}) {
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,
     tags,created_at,updated_at,kind,version)
    VALUES (?,?,?,?,?,?,?,?,?,?,'',?,?,?,?)`).bind(
    id, requester, title, description, category, impact, urgency, status, group,
    assignee, now, now, kind, version,
  ).run();
  return id;
}

async function temporarilyDelete(table, where, params, action) {
  const rows = (await db.prepare(`SELECT * FROM "${table}" WHERE ${where}`).bind(...params).all()).results;
  const triggers = (await db.prepare(
    `SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name=? ORDER BY name`,
  ).bind(table).all()).results;
  for (const trigger of triggers) {
    await db.prepare(`DROP TRIGGER "${trigger.name.replaceAll('"', '""')}"`).run();
  }
  try {
    await db.prepare(`DELETE FROM "${table}" WHERE ${where}`).bind(...params).run();
    return await action();
  } finally {
    for (const row of rows) {
      const columns = Object.keys(row);
      const sql = `INSERT OR REPLACE INTO "${table}" (${columns.map(c => `"${c}"`).join(',')})
        VALUES (${columns.map(() => '?').join(',')})`;
      await db.prepare(sql).bind(...columns.map(column => row[column])).run();
    }
    for (const trigger of triggers) {
      if (trigger.sql) await db.prepare(trigger.sql).run();
    }
  }
}

async function ensureQuotaExhausted() {
  if (!quotaPromise) {
    quotaPromise = (async () => {
      const ticketId = await insertTicket({
        title: 'Budget fixture', description: 'Budget fixture detail', category: 'other',
      });
      for (let index = 0; index < 20; index += 1) {
        const operation = await insertOperation({
          actor: 'requester', action: 'ticket.assist.budget', target: ticketId,
        });
        const now = new Date().toISOString();
        await db.prepare(`INSERT INTO ticket_assist_runs
          (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,evidence,source_blocked)
          VALUES (?,?,1,'openai','gpt-test','[]','ready',?,?,'[]',0)`).bind(
          operation.event, ticketId, now, now,
        ).run();
      }
    })();
  }
  await quotaPromise;
}

async function insertAssistRouteFixture() {
  const ticketId = await insertTicket({
    title: 'Printer queue status',
    description: 'One document is waiting in the office printer queue.',
    impact: 1, urgency: 1, category: 'other', group: 'helpdesk', assignee: null,
  });
  const operation = await insertOperation({
    actor: 'requester', action: 'ticket.create', target: ticketId,
  });
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,decision,draft,reason,evidence)
    VALUES (?,?,1,'local','local-extractive-v2',?,'ready',?,?,'answer','Draft','Guard','[]')`).bind(
    operation.event, ticketId, JSON.stringify(['openai']), now, now,
  ).run();
  return ticketId;
}

async function insertKnowledgeAssistFixture() {
  const ticketId = await insertTicket({
    title: 'Knowledge guard ticket', description: 'Guard fixture',
    category: 'software', impact: 1, urgency: 1,
  });
  const operation = await insertOperation({
    actor: 'requester', action: 'ticket.create', target: ticketId,
  });
  const now = new Date().toISOString();
  const replyId = randomUUID();
  await db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?, 'agent','public',?,?)`).bind(
    replyId, ticketId, '設定画面を開き、表示項目を選んで保存します。', now,
  ).run();
  await db.prepare(`UPDATE tickets SET status='resolved', resolved_at=?, version=version+1 WHERE id=?`)
    .bind(new Date(Date.now() + 1000).toISOString(), ticketId).run();
  await db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,knowledge_consent)
    VALUES (?,?,1,'local','local-extractive-v2','{}','ready',?,?,?)`).bind(
    operation.event, ticketId, now, now, JSON.stringify(['openai']),
  ).run();
  return { ticketId, replyId };
}

async function insertProposal({
  id = randomUUID(), group = 'helpdesk', source = 'monitor',
  ref = 'guard-' + randomUUID(), expiresAt = Date.now() + 86_400_000,
  body = {},
} = {}) {
  const now = new Date().toISOString();
  const payload = {
    title: 'Guard proposal', description: 'Guard proposal detail',
    impact: 2, urgency: 2, intakeVersion: '1', topic: 'network', ...body,
  };
  await db.batch([
    db.prepare(`INSERT INTO surf_incident_proposals
      (id,source,external_ref,group_id,client_id,correlation_id,initial_hash,input_hash,
       state,created_at,updated_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?)`).bind(
      id, source, ref, group, 'external', randomUUID(), 'a'.repeat(64), 'a'.repeat(64),
      now, now, expiresAt,
    ),
    db.prepare(`INSERT INTO surf_proposal_payloads (proposal_id,body) VALUES (?,?)`)
      .bind(id, JSON.stringify(payload)),
  ]);
  return id;
}

async function insertPendingPolicy({ reviewer = 'agent' } = {}) {
  const id = randomUUID();
  const code = 'GUARD-' + id.slice(0, 8).toUpperCase();
  const text = '第一条 端末の利用\n';
  const bytes = new TextEncoder().encode(text);
  const key = 'policies/' + id;
  const now = new Date().toISOString();
  await bucket.put(key, bytes, { sha256: sha256Hex(bytes) });
  await db.prepare(`INSERT INTO policy_versions
    (id,code,revision,edition,title,owner,effective,expires,classification,audience,
     department_id,group_id,allow_ai,allow_external,allow_reply,filename,object_key,
     byte_size,sha256,body,body_sha256,author_id,reviewer_id,created_at)
    VALUES (?,?,1,'1.0','Guard policy','総務','2026-01-01',NULL,'internal','company',
      NULL,NULL,0,0,0,'guard.txt',?,?,?,?,?,?,?,?)`).bind(
    id, code, key, bytes.length, sha256Hex(bytes), text, sha256Hex(text),
    'admin', reviewer, now,
  ).run();
  return { id, code, text, objectKey: key };
}

async function insertOutage({ id = randomUUID(), group = 'helpdesk', status = 'investigating' } = {}) {
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO outages
    (id,title,symptoms,workaround,status,published,group_id,category,source_ticket_id,
     started_at,resolved_at,created_by,version,created_at,updated_at)
    VALUES (?,?,'','',?,1,?,'network',NULL,?,NULL,'agent',1,?,?)`).bind(
    id, 'Guard outage ' + id.slice(0, 8), status, group, now, now, now,
  ).run();
  return id;
}

async function insertReplyTemplate({ id = randomUUID(), owner = 'agent' } = {}) {
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO reply_templates
    (id,scope,owner_id,group_id,title,body,next_status,article_id,article_version,
     active,version,created_by,created_at,updated_by,updated_at)
    VALUES (?,'personal',?,NULL,'Guard template','本文',NULL,NULL,NULL,1,1,?,?,?,?)`).bind(
    id, owner, owner, now, owner, now,
  ).run();
  return id;
}

async function insertEscalationFixture() {
  const ticketId = await insertTicket({
    title: 'Escalation guard ticket', description: 'Escalation guard detail',
    group: 'platform', status: 'open', category: 'other',
  });
  const operation = await insertOperation({
    actor: 'requester', action: 'ticket.create', target: ticketId,
  });
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,evidence)
    VALUES (?,?,1,'local','local-extractive-v2','[]','ready',?,?,'[]')`).bind(
    operation.event, ticketId, now, now,
  ).run();
  await db.prepare(`INSERT INTO assist_routing_jobs
    (ticket_id,run_id,policy_version,consent,state,started_at,finished_at,decision,outcome,model,evidence)
    VALUES (?,?,1,NULL,'transferred',?,?,'escalate','matched','local-extractive-v2','[]')`).bind(
    ticketId, operation.event, now, now,
  ).run();
  await db.prepare(`INSERT INTO assist_escalations
    (id,ticket_id,from_group_id,to_group_id,reason,created_at)
    VALUES (?,?,'helpdesk','platform',?,?)`).bind(
    randomUUID(), ticketId, 'Guard handoff', now,
  ).run();
  return ticketId;
}

before(async () => {
  const future = Date.now() + 86_400_000;
  const company = {
    id: 'alpha',
    mode: 'demo',
    intake: true,
    proposals: 'open',
    channelDemo: true,
    contractorDemo: true,
    approvers: ['manager'],
    managerAlternates: [],
    proxies: { agent: ['requester'], admin: ['requester'] },
    catalogProxies: { agent: ['requester'], admin: ['requester'] },
    caseClients: [{
      grant: {
        company: 'alpha', client: 'external', source: 'monitor', purpose: 'monitoring',
        enabled: true, mode: 'machine', coverage: 'group',
        scopes: ['incident.read', 'request.read', 'proposal.read', 'proposal.create'],
        groups: ['helpdesk'], expiresAt: future,
      },
      perMinute: 600,
      keys: [{ digest: sha256Hex('alpha:' + EXTERNAL_KEY), expiresAt: future }],
    }],
  };
  app = await start({ company, environment: 'development' });
  db = app.db;
  origin = app.url.origin;
  bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  const bindings = await app.mf.getBindings();
  baseCompany = JSON.parse(bindings.SURF_COMPANY);
  companyNoIntake = { ...baseCompany, intake: false };
  companyNoContractor = { ...baseCompany, contractorDemo: false };
  attachmentSecret = bindings.ATTACHMENT_SIGNING_KEY;
  attachmentEnv = { ATTACHMENTS: bucket, ATTACHMENT_SIGNING_KEY: attachmentSecret };
  assistEnv = { OPENAI_API_KEY: 'guard-openai-key', OPENCODE_GO_API_KEY: 'guard-opencode-key' };
  for (const userId of ['requester', 'agent', 'platform-agent', 'admin', 'manager', 'service-owner']) {
    await login(userId);
  }
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO assets
      (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,
       version,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,1,?,?)`).bind(
      ASSET_ID, 'GUARD-PC-01', 'Guard PC', 'device', 'in_use', 'helpdesk',
      'requester', 'GUARD-SERIAL-01', 'Tokyo', now, now,
    ),
    db.prepare(`INSERT OR IGNORE INTO surf_equipment (asset_id,kind,product,department)
      VALUES (?,?,?,?)`).bind(ASSET_ID, 'pc', 'Guard PC', '総務'),
  ]);
  modules = await loadModules();
});

after(async () => {
  if (app) await app.mf.dispose().catch(() => {});
});

// ---------------------------------------------------------------------------
// Assist state and policy reads
// ---------------------------------------------------------------------------

test('assist reports refuse when no operating mode row exists', async () => {
  const ctxAdmin = await contextFor('admin', requestFor('/api/v1/reports/monitor'));
  await temporarilyDelete('assist_modes', '1=1', [], async () => {
    await expectRefusal(
      'monitor report without mode row',
      () => modules.assistMonitor.monitorReport(ctxAdmin, urlFor('/api/v1/reports/monitor'), false),
      MISSING,
    );
    await expectRefusal(
      'improvement report without mode row',
      () => modules.assistScope.improvementReport(ctxAdmin),
      MISSING,
    );
  });
});

test('escalation settings refuse when no routing policy row exists', async () => {
  const ctxAdmin = await contextFor('admin', requestFor('/api/v1/assist/escalation'));
  await temporarilyDelete('assist_routing_policies', '1=1', [], async () => {
    await expectRefusal(
      'escalation settings without policy',
      () => modules.assistPolicy.escalationSettings(ctxAdmin),
      MISSING,
    );
  });
});

test('auto reply settings refuse when no reply policy row exists', async () => {
  const ctxAdmin = await contextFor('admin', requestFor('/api/v1/assist/auto-reply'));
  await temporarilyDelete('assist_reply_policies', '1=1', [], async () => {
    await expectRefusal(
      'auto reply settings without policy',
      () => modules.assistReplyPolicy.autoReplySettings(ctxAdmin, urlFor('/api/v1/assist/auto-reply')),
      MISSING,
    );
  });
});

// ---------------------------------------------------------------------------
// Assist write and route guards
// ---------------------------------------------------------------------------

test('assist configuration endpoints reject unsupported methods for admins', async () => {
  const trialCtx = await contextFor('admin', requestFor('/api/v1/assist/auto-reply-trial', {
    method: 'PUT',
    body: {
      title: 'Trial guard', description: 'A safe trial request.', kind: 'incident',
      category: 'other', priority: 4, articles: [],
    },
  }), { company: companyNoIntake });
  await expectRefusal(
    'auto reply trial non-POST', () => modules.assistAutoReplyTrial.autoReplyTrial(trialCtx, assistEnv),
    MISSING, ['operations', 'ticket_assist_runs'],
  );

  const externalCtx = await contextFor('admin', requestFor('/api/v1/assist/external', {
    method: 'POST', body: { version: 0, provider: 'openai', purposes: [] },
  }), { company: companyNoIntake });
  await expectRefusal(
    'external approvals non-PUT',
    () => modules.assistExternalRoute.externalApprovals(externalCtx, assistEnv),
    MISSING, ['operations', 'assist_external_approvals'],
  );

  const escalationCtx = await contextFor('admin', requestFor('/api/v1/assist/escalation', {
    method: 'POST', body: { version: 1, provider: 'off', routes: [] },
  }));
  await expectRefusal(
    'escalation settings non-PUT',
    () => modules.assistPolicy.escalationSettings(escalationCtx),
    MISSING, ['operations', 'assist_routing_policies'],
  );

  const replyCtx = await contextFor('admin', requestFor('/api/v1/assist/auto-reply', {
    method: 'POST', body: { version: 1, provider: 'off', articles: [] },
  }));
  await expectRefusal(
    'auto reply settings non-PUT',
    () => modules.assistReplyPolicy.autoReplySettings(replyCtx, urlFor('/api/v1/assist/auto-reply')),
    MISSING, ['operations', 'assist_reply_policies'],
  );

  const modeCtx = await contextFor('admin', requestFor('/api/v1/assist/mode', {
    method: 'POST', body: { version: 1, mode: 'paused' },
  }), { company: companyNoIntake });
  await expectRefusal(
    'assist mode non-PUT', () => modules.assistShadow.assistMode(modeCtx),
    MISSING, ['operations', 'assist_modes'],
  );
});

test('assist route distinguishes HTTP method from path shape', async () => {
  const ctx = await contextFor('agent', requestFor(`/api/v1/tickets/${TICKET_ID}/assist/feedback`, {
    method: 'GET',
  }));
  await expectRefusal(
    'assist feedback GET',
    () => modules.assist.assistRoute(ctx, TICKET_ID, assistEnv, ['tickets', TICKET_ID, 'assist', 'feedback']),
    MISSING, ['operations', 'ticket_assist_runs'],
  );

  const postCtx = await contextFor('agent', requestFor(`/api/v1/tickets/${TICKET_ID}/assist`, {
    method: 'POST', body: { provider: 'local' },
  }));
  await expectRefusal(
    'assist request with a short path',
    () => modules.assist.assistRoute(postCtx, TICKET_ID, assistEnv, ['tickets', TICKET_ID]),
    MISSING, ['operations', 'ticket_assist_runs'],
  );
});

test('assist protocol rejects external providers without approval before budget handling', async () => {
  await ensureQuotaExhausted();
  const ticketId = await insertAssistRouteFixture();
  const ctx = await contextFor('agent', requestFor(`/api/v1/tickets/${ticketId}/assist`, {
    method: 'POST', body: { provider: 'openai' },
  }));
  await expectRefusal(
    'assist external provider not approved',
    () => modules.assist.assistRoute(ctx, ticketId, assistEnv, ['tickets', ticketId, 'assist']),
    NOT_APPROVED, ['operations', 'ticket_assist_runs'],
  );
});

test('knowledge assistance rejects an unapproved external provider before budget handling', async () => {
  await ensureQuotaExhausted();
  const { ticketId } = await insertKnowledgeAssistFixture();
  const getCtx = await contextFor('agent', requestFor(`/api/v1/tickets/${ticketId}/assist/knowledge`, {
    method: 'GET',
  }));
  const response = await modules.assistKnowledge.knowledgeAssist(getCtx, ticketId, assistEnv);
  assert.equal(response.status, 200);
  const { candidate } = await response.json();
  assert.ok(candidate?.preview, JSON.stringify(candidate));
  const postCtx = await contextFor('agent', requestFor(`/api/v1/tickets/${ticketId}/assist/knowledge`, {
    method: 'POST',
    body: {
      version: candidate.version, replyId: candidate.replyId, preview: candidate.preview,
      mode: 'new', provider: 'openai', externalConsent: true,
    },
  }));
  await expectRefusal(
    'knowledge assistance external provider not approved',
    () => modules.assistKnowledge.knowledgeAssist(postCtx, ticketId, assistEnv),
    NOT_APPROVED, ['operations', 'assist_knowledge_runs', 'article_drafts'],
  );
});

test('knowledge assistance rejects unsupported methods', async () => {
  const ctx = await contextFor('agent', requestFor(`/api/v1/tickets/${TICKET_ID}/assist/knowledge`, {
    method: 'DELETE',
  }));
  await expectRefusal(
    'knowledge assistance DELETE',
    () => modules.assistKnowledge.knowledgeAssist(ctx, TICKET_ID, assistEnv),
    MISSING, ['operations', 'assist_knowledge_runs', 'article_drafts'],
  );
});

test('assist conflict mapping returns the approval error when not paused or approved', async () => {
  const mapError = modules.assistUsage.blockedConflict(db, 'openai', 'draft');
  let error = null;
  try {
    await mapError({ code: 'CONFLICT', status: 409, message: 'conflict' });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'expected a mapped rejection');
  assert.equal(error.status, NOT_APPROVED.status);
  assert.equal(error.code, NOT_APPROVED.code);
  assert.equal(error.message, NOT_APPROVED.message);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM assist_external_approvals').first('n'), 0);
});

test('escalation acceptance refuses when the escalation is re-read as absent', async () => {
  const ticketId = await insertEscalationFixture();
  const trigger = 'guard_escalation_hide';
  await db.prepare(`CREATE TRIGGER ${trigger}
    AFTER INSERT ON operations
    WHEN NEW.action='ticket.escalation.accept' AND NEW.target_id='${ticketId}'
    BEGIN UPDATE tickets SET group_id='helpdesk' WHERE id=NEW.target_id; END`).run();
  try {
    const ctx = await contextFor('platform-agent', requestFor(
      `/api/v1/tickets/${ticketId}/assist/accept`, { method: 'POST', body: {} },
    ));
    const before = await modules.assistEscalation.handoff(ctx, ticketId);
    assert.ok(before, 'escalation is visible before acceptance');
    assert.equal(before.status, 'transferred');
    assert.equal(before.handoff.canAccept, true);
    const beforeTicket = await db.prepare('SELECT group_id,status FROM tickets WHERE id=?')
      .bind(ticketId).first();
    assert.equal(beforeTicket?.group_id, 'platform');
    await expectRefusal(
      'accepted escalation re-read missing',
      () => modules.assistEscalation.acceptHandoff(ctx, ticketId),
      MISSING,
    );
    const afterTicket = await db.prepare('SELECT group_id,status FROM tickets WHERE id=?')
      .bind(ticketId).first();
    assert.equal(afterTicket?.group_id, 'helpdesk', 'trigger moved the ticket group');
    const operations = await db.prepare(
      "SELECT event_id,target_id FROM operations WHERE action='ticket.escalation.accept' AND target_id=?",
    ).bind(ticketId).all();
    assert.equal(operations.results.length, 1, 'acceptance operation was recorded');
    const receipts = await db.prepare(
      'SELECT ticket_id,event_id FROM assist_escalation_receipts WHERE ticket_id=?',
    ).bind(ticketId).all();
    assert.equal(receipts.results.length, 1, 'acceptance receipt was recorded');
    assert.equal(receipts.results[0].event_id, operations.results[0].event_id);
    assert.equal(await modules.assistEscalation.handoff(ctx, ticketId), null,
      'post-write handoff re-read is absent');
  } finally {
    await db.prepare(`DROP TRIGGER ${trigger}`).run();
  }
});

// ---------------------------------------------------------------------------
// Articles, absences, assets, and asset review
// ---------------------------------------------------------------------------

test('article edit reads and feedback reject absent articles', async () => {
  const missingId = randomUUID();
  const adminCtx = await contextFor('admin', requestFor(`/api/v1/articles/${missingId}?mode=edit`));
  await expectRefusal(
    'article edit read missing',
    () => modules.articles.articleRead(adminCtx, missingId, urlFor(`/api/v1/articles/${missingId}?mode=edit`)),
    MISSING, ['operations', 'articles', 'article_versions'],
  );

  const feedbackCtx = await contextFor('agent', requestFor(`/api/v1/articles/${missingId}/feedback`, {
    method: 'POST', body: { version: 1, helpful: true },
  }));
  await expectRefusal(
    'article feedback missing',
    () => modules.articles.articleFeedback(feedbackCtx, missingId),
    MISSING, ['operations', 'articles', 'article_versions', 'feedback'],
  );
});

test('absence reads reject an absent identifier', async () => {
  const id = randomUUID();
  const ctx = await contextFor('agent', requestFor(`/api/v1/absences/${id}`));
  await expectRefusal(
    'absence read missing',
    () => modules.absences.absenceRead(ctx, id),
    MISSING, ['operations', 'agent_absences'],
  );
});

test('asset review rejects missing company context, non-POST methods, and disabled collection', async () => {
  const noCompany = await contextFor('admin', requestFor('/api/v1/asset-review'), { company: null });
  await expectRefusal(
    'asset review without company',
    () => modules.assetReview.assetReview(noCompany, urlFor('/api/v1/asset-review')),
    MISSING, ['operations', 'surf_counts'],
  );

  const putCtx = await contextFor('admin', requestFor('/api/v1/asset-review/open', {
    method: 'PUT', body: { title: 'Guard count' },
  }));
  await expectRefusal(
    'asset review non-POST',
    () => modules.assetReview.assetReview(putCtx, urlFor('/api/v1/asset-review/open'), 'open'),
    MISSING, ['operations', 'surf_counts', 'surf_count_items'],
  );

  const collectCtx = await contextFor('admin', requestFor('/api/v1/asset-review/collect', {
    method: 'POST', body: {},
  }), { company: companyNoContractor });
  await expectRefusal(
    'asset review collect without contractor demo',
    () => modules.assetReview.assetReview(collectCtx, urlFor('/api/v1/asset-review/collect'), 'collect'),
    MISSING, ['operations', 'surf_intune_runs', 'surf_intune_results'],
  );
});

test('asset review proposal rejects an unknown asset tag', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/asset-review/propose', {
    method: 'POST',
    body: { tag: 'NO-SUCH-TAG', holder: 'requester', group: 'helpdesk', location: 'Tokyo' },
  }));
  await expectRefusal(
    'asset review propose missing asset',
    () => modules.assetReview.assetReview(ctx, urlFor('/api/v1/asset-review/propose'), 'propose'),
    MISSING, ['operations', 'surf_moves', 'assets'],
  );
});

test('asset lifecycle rejects contexts without a company', async () => {
  const ctx = await contextFor('agent', requestFor(`/api/v1/assets/${ASSET_ID}/lifecycle`, {
    method: 'POST', body: { mode: 'return', version: 1, reason: 'Guard', location: 'Tokyo' },
  }), { company: null });
  await expectRefusal(
    'asset lifecycle without company',
    () => modules.assetLifecycle.moveDevice(ctx, ASSET_ID, attachmentEnv),
    MISSING, ['operations', 'assets', 'asset_history'],
  );
});

test('asset unlink rejects an absent asset', async () => {
  const id = randomUUID();
  const ctx = await contextFor('agent', requestFor(`/api/v1/assets/${id}/tickets/unlink`, {
    method: 'POST', body: { ticketId: randomUUID() },
  }));
  await expectRefusal(
    'asset unlink missing asset',
    () => modules.assets.assetUnlinkTicket(ctx, id),
    MISSING, ['operations', 'asset_tickets', 'asset_history'],
  );
});

// ---------------------------------------------------------------------------
// Changes, desk, and attachment not-found guards
// ---------------------------------------------------------------------------

test('change creation rejects an unknown source ticket', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/changes', {
    method: 'POST',
    body: {
      title: 'Guard change', purpose: 'Guard purpose', impact: 'Guard impact', risk: 'low',
      implementationPlan: 'Plan', testPlan: 'Test', backoutPlan: 'Backout',
      plannedStart: '2030-01-01T00:00:00.000Z', plannedEnd: '2030-01-02T00:00:00.000Z',
      ticketId: randomUUID(), assetIds: [ASSET_ID],
      ownerId: 'agent', approverId: 'manager', reviewerId: 'service-owner',
      reason: 'Guard',
    },
  }));
  await expectRefusal(
    'change create missing ticket',
    () => modules.changes.changeCreate(ctx),
    MISSING, ['operations', 'changes', 'change_assets', 'change_revisions'],
  );
});

test('article drafts reject an unknown source article', async () => {
  const ctx = await contextFor('agent', requestFor('/api/v1/desk/article-drafts', {
    method: 'POST',
    body: {
      articleId: randomUUID(), title: 'Guard draft', category: 'IT/Guides',
      body: 'Guard body', visibility: 'company',
    },
  }));
  await expectRefusal(
    'draft create missing article',
    () => modules.deskArticles.draftSave(ctx),
    MISSING, ['operations', 'article_drafts'],
  );
});

test('ticket merge confirmation rejects a missing source or target', async () => {
  const missingSource = randomUUID();
  const sourceCtx = await contextFor('agent', requestFor(`/api/v1/tickets/${missingSource}/merge`, {
    method: 'POST',
    body: { targetId: TICKET_ID, sourceVersion: 1, targetVersion: 1, reason: 'Guard' },
  }));
  await expectRefusal(
    'merge missing source',
    () => modules.deskTickets.mergeConfirm(sourceCtx, missingSource),
    MISSING, ['operations', 'tickets', 'ticket_merges', 'ticket_merge_relations'],
  );

  for (const [name, targetId] of [
    ['absent', randomUUID()],
    ['invisible', PLATFORM_TICKET],
  ]) {
    const ctx = await contextFor('agent', requestFor(`/api/v1/tickets/${TICKET_ID}/merge`, {
      method: 'POST',
      body: { targetId, sourceVersion: 1, targetVersion: 1, reason: 'Guard' },
    }));
    await expectRefusal(
      `merge ${name} target`,
      () => modules.deskTickets.mergeConfirm(ctx, TICKET_ID),
      MISSING, ['operations', 'tickets', 'ticket_merges', 'ticket_merge_relations'],
    );
  }
});

test('ticket merge replay refuses when the current target is absent', async () => {
  const targetId = randomUUID();
  const key = randomUUID();
  const input = [TICKET_ID, targetId, 1, 1, 'Guard replay'];
  await insertOperation({
    actor: 'agent', action: 'ticket.merge', target: TICKET_ID,
    operation: key, input,
  });
  const ctx = await contextFor('agent', requestFor(`/api/v1/tickets/${TICKET_ID}/merge`, {
    method: 'POST',
    headers: { 'idempotency-key': key },
    body: { targetId, sourceVersion: 1, targetVersion: 1, reason: 'Guard replay' },
  }));
  await expectRefusal(
    'merge replay missing target',
    () => modules.deskTickets.mergeConfirm(ctx, TICKET_ID),
    MISSING, ['operations', 'tickets', 'ticket_merges'],
  );
});

test('attachment inspect, sign, and download reject unknown attachment identifiers', async () => {
  const missingId = randomUUID();
  const inspectCtx = await contextFor('agent', requestFor(
    `/api/v1/tickets/${TICKET_ID}/attachments/${missingId}/inspect`, { method: 'POST', body: {} },
  ));
  await expectRefusal(
    'attachment inspect missing row',
    () => modules.attachments.attachmentInspect(inspectCtx, attachmentEnv, 'ticket', TICKET_ID, missingId),
    MISSING, ['operations', 'attachments'],
  );

  const signCtx = await contextFor('agent', requestFor(
    `/api/v1/tickets/${TICKET_ID}/attachments/${missingId}/download`, { method: 'POST', body: {} },
  ));
  await expectRefusal(
    'attachment sign missing row',
    () => modules.attachments.attachmentSign(signCtx, attachmentEnv, 'ticket', TICKET_ID, missingId),
    MISSING, ['operations', 'attachments'],
  );

  const downloadCtx = await contextFor('agent', requestFor(
    `/api/v1/tickets/${TICKET_ID}/attachments/${missingId}/download`,
  ));
  const payload = {
    v: 1, a: missingId, t: 'ticket', i: TICKET_ID, u: 'agent',
    s: sha256Hex(downloadCtx.session).slice(0, 24),
    e: Math.floor(Date.now() / 1000) + 300,
    issueEventId: randomUUID(),
  };
  const token = signedAttachmentToken(payload, attachmentSecret);
  const url = urlFor(`/api/v1/tickets/${TICKET_ID}/attachments/${missingId}/download`);
  url.searchParams.set('token', token);
  await expectRefusal(
    'attachment download missing row',
    () => modules.attachments.attachmentDownload(
      downloadCtx, attachmentEnv, 'ticket', TICKET_ID, missingId, url,
    ),
    MISSING, ['operations', 'attachments'],
  );
});

test('attachment download rejects malformed attachment identifiers before token checks', async () => {
  const badId = 'not-a-uuid';
  const url = urlFor(`/api/v1/tickets/${TICKET_ID}/attachments/${badId}/download`);
  const ctx = await contextFor('agent', requestFor(url.href));
  await expectRefusal(
    'attachment download malformed id',
    () => modules.attachments.attachmentDownload(ctx, attachmentEnv, 'ticket', TICKET_ID, badId, url),
    MISSING, ['operations', 'attachments'],
  );
});

test('attachment list rejects malformed target identifiers', async () => {
  const ctx = await contextFor('agent', requestFor('/api/v1/tickets/not-a-uuid/attachments'));
  await expectRefusal(
    'attachment list malformed target',
    () => modules.attachments.attachmentList(ctx, 'ticket', 'not-a-uuid'),
    MISSING, ['operations', 'attachments'],
  );
});

// ---------------------------------------------------------------------------
// Contractor, device, equipment, draflow, and licensing guards
// ---------------------------------------------------------------------------

test('contractor, device, and equipment work reject disabled company demos', async () => {
  const ctx = await contextFor('agent', requestFor('/api/v1/tickets/x/contract-work', {
    method: 'POST', body: {},
  }), { company: companyNoContractor });
  await expectRefusal(
    'contract work disabled',
    () => modules.contractorWork.runContract(ctx, randomUUID()),
    MISSING, ['operations', 'surf_contract_jobs'],
  );

  const deviceCtx = await contextFor('agent', requestFor('/api/v1/tickets/x/device-work', {
    method: 'POST', body: {},
  }), { company: companyNoContractor });
  await expectRefusal(
    'device work disabled',
    () => modules.deviceWork.runDevice(deviceCtx, randomUUID()),
    MISSING, ['operations', 'surf_device_jobs'],
  );

  const equipmentCtx = await contextFor('agent', requestFor('/api/v1/tickets/x/equipment', {
    method: 'POST', body: {},
  }), { company: companyNoContractor });
  await expectRefusal(
    'equipment move disabled',
    () => modules.equipmentLoans.moveEquipment(equipmentCtx, randomUUID()),
    MISSING, ['operations', 'surf_loans'],
  );
});

test('draflow rejects malformed ids, missing company context, and disabled intake', async () => {
  const malformedId = 'guard-not-a-uuid';
  await db.prepare(`INSERT INTO surf_df_drafts (id,version,draft,published,enabled,restored_from)
    VALUES (?,1,?,0,0,NULL)`).bind(
    malformedId,
    JSON.stringify({
      schema: 'draflow.automation', schemaVersion: 1, id: malformedId, revision: 1,
      event: 'waiting_user', operation: 'notice', arguments: {},
    }),
  ).run();
  try {
    const ctxAdmin = await contextFor('admin', requestFor(
      `/api/v1/automation/draflow?id=${encodeURIComponent(malformedId)}`,
    ));
    await expectRefusal(
      'draflow malformed id',
      () => modules.draflow.draflowRoute(ctxAdmin, ['automation', 'draflow']),
      MISSING, ['operations', 'surf_df_drafts'],
    );
  } finally {
    await db.prepare('DELETE FROM surf_df_drafts WHERE id=?').bind(malformedId).run();
  }

  const noCompany = await contextFor('admin', requestFor('/api/v1/automation/draflow'), {
    company: null,
  });
  await expectRefusal(
    'draflow without company',
    () => modules.draflow.draflowRoute(noCompany, ['automation', 'draflow']),
    MISSING, ['operations', 'surf_df_drafts'],
  );

  const noIntake = await contextFor('admin', requestFor('/api/v1/automation/draflow'), {
    company: companyNoIntake,
  });
  await expectRefusal(
    'draflow without intake',
    () => modules.draflow.draflowRoute(noIntake, ['automation', 'draflow']),
    MISSING, ['operations', 'surf_df_drafts'],
  );
});

test('license reads and releases reject unknown records', async () => {
  const missingLicense = randomUUID();
  const readCtx = await contextFor('agent', requestFor(`/api/v1/licenses/${missingLicense}`));
  await expectRefusal(
    'license read missing',
    () => modules.licenses.licenseRead(readCtx, missingLicense, urlFor(`/api/v1/licenses/${missingLicense}`)),
    MISSING, ['operations', 'saas_licenses', 'saas_license_assignments'],
  );

  const releaseCtx = await contextFor('admin', requestFor(
    `/api/v1/licenses/${LICENSE_ID}/seats/${randomUUID()}/release`,
    { method: 'POST', body: { reason: 'returned', note: 'Guard' } },
  ));
  await expectRefusal(
    'license release missing seat',
    () => modules.licenses.licenseRelease(releaseCtx, LICENSE_ID, randomUUID()),
    MISSING, ['operations', 'saas_license_assignments'],
  );
});

// ---------------------------------------------------------------------------
// Governance guards
// ---------------------------------------------------------------------------

test('governance review snapshot refuses an unknown review', async () => {
  const id = randomUUID();
  const ctx = await contextFor('admin', requestFor(`/api/v1/governance/reviews/${id}/snapshot`, {
    method: 'POST', body: { userIds: ['agent'] },
  }));
  await expectRefusal(
    'review snapshot missing review',
    () => modules.governance.governanceRoute(ctx, urlFor(`/api/v1/governance/reviews/${id}/snapshot`)),
    MISSING, ['operations', 'governance_reviews', 'governance_review_subjects', 'governance_review_events'],
  );
});

test('governance review decision refuses an unknown subject', async () => {
  const createCtx = await contextFor('admin', requestFor('/api/v1/governance/reviews', {
    method: 'POST',
    body: {
      title: 'Guard review',
      periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-12-31T00:00:00.000Z',
      supervisorId: 'admin',
    },
  }));
  const created = await modules.governance.governanceRoute(createCtx, urlFor('/api/v1/governance/reviews'));
  assert.equal(created.status, 201, await created.clone().text());
  const reviewId = (await created.json()).review.id;
  const ctx = await contextFor('admin', requestFor(`/api/v1/governance/reviews/${reviewId}/decisions`, {
    method: 'POST',
    body: { subjectId: randomUUID(), decision: 'retain', reason: '', version: 1 },
  }));
  await expectRefusal(
    'review decision missing subject',
    () => modules.governance.governanceRoute(ctx, urlFor(`/api/v1/governance/reviews/${reviewId}/decisions`)),
    MISSING, ['operations', 'governance_reviews', 'governance_review_subjects', 'governance_review_decisions', 'governance_review_events'],
  );
});

test('governance restore verify refuses an unknown report', async () => {
  const ctx = await contextFor('admin', requestFor('/api/v1/governance/restore/verify', {
    method: 'POST', body: { reportId: randomUUID() },
  }));
  await expectRefusal(
    'restore verify missing report',
    () => modules.governance.governanceRoute(ctx, urlFor('/api/v1/governance/restore/verify')),
    MISSING, ['operations', 'governance_restore_checks', 'restore_reports'],
  );
});

test('governance auditor grant replay refuses a missing grant record', async () => {
  const key = randomUUID();
  const userId = 'agent';
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const logFrom = '2026-01-01T00:00:00.000Z';
  const logTo = '2027-12-31T23:59:59.999Z';
  const reason = 'Guard replay';
  const input = [userId, expiresAt, logFrom, logTo, reason];
  const missingGrant = randomUUID();
  await insertOperation({
    actor: 'admin', action: 'governance.auditor.grant', target: missingGrant,
    operation: key, input,
  });
  const ctx = await contextFor('admin', requestFor('/api/v1/governance/auditors', {
    method: 'POST',
    headers: { 'idempotency-key': key },
    body: { userId, expiresAt, logFrom, logTo, reason },
  }));
  await expectRefusal(
    'auditor grant replay missing grant',
    () => modules.governance.governanceRoute(ctx, urlFor('/api/v1/governance/auditors')),
    MISSING, ['operations', 'governance_auditor_grants'],
  );
});

// ---------------------------------------------------------------------------
// Incident proposals and external proposal lookup
// ---------------------------------------------------------------------------

test('external proposal lookup rejects a malformed id even when a row matches it', async () => {
  const malformedId = 'guard-malformed-proposal';
  await insertProposal({ id: malformedId });
  const correlation = randomUUID();
  const request = new Request(
    `http://127.0.0.1/api/v1/external/incident-proposals/${randomUUID()}`,
    { method: 'GET', headers: { authorization: 'Bearer ' + EXTERNAL_KEY } },
  );
  const before = await snapshot(['operations', 'surf_incident_proposals']);
  await expectRefusal(
    'external proposal lookup malformed id',
    () => modules.incidentProposals.externalProposals(db, baseCompany, request, correlation, malformedId),
    MISSING,
  );
  assert.deepEqual(await snapshot(['operations', 'surf_incident_proposals']), before);
  const receipt = await db.prepare(`SELECT client_id,operation,result,purpose
    FROM surf_proposal_access WHERE correlation_id=?`).bind(correlation).first();
  assert.deepEqual(receipt, {
    client_id: 'external', operation: 'read', result: 'NOT_FOUND', purpose: 'monitoring',
  });
});

test('proposal desk rejects malformed ids, query strings, wrong methods, and unknown actions', async () => {
  const malformedId = 'guard-malformed-desk-proposal';
  await insertProposal({ id: malformedId });
  const malformedCtx = await contextFor('agent', requestFor(`/api/v1/incident-proposals/${malformedId}`));
  await expectRefusal(
    'proposal desk malformed id',
    () => modules.incidentProposals.proposalDesk(malformedCtx, ['incident-proposals', malformedId]),
    MISSING, ['operations', 'surf_incident_proposals', 'surf_proposal_reviews'],
  );

  const proposalId = await insertProposal();
  const queryCtx = await contextFor('agent', requestFor(
    `/api/v1/incident-proposals/${proposalId}?x=1`,
  ));
  await expectRefusal(
    'proposal desk query string',
    () => modules.incidentProposals.proposalDesk(queryCtx, ['incident-proposals', proposalId]),
    MISSING, ['operations', 'surf_incident_proposals', 'surf_proposal_reviews'],
  );

  const getCtx = await contextFor('agent', requestFor(
    `/api/v1/incident-proposals/${proposalId}/review`, { method: 'GET' },
  ));
  await expectRefusal(
    'proposal desk non-POST action',
    () => modules.incidentProposals.proposalDesk(
      getCtx, ['incident-proposals', proposalId, 'review'],
    ),
    MISSING, ['operations', 'surf_incident_proposals', 'surf_proposal_reviews'],
  );

  const actionCtx = await contextFor('agent', requestFor(
    `/api/v1/incident-proposals/${proposalId}/approve`, { method: 'POST', body: {} },
  ));
  await expectRefusal(
    'proposal desk unknown action',
    () => modules.incidentProposals.proposalDesk(
      actionCtx, ['incident-proposals', proposalId, 'approve'],
    ),
    MISSING, ['operations', 'surf_incident_proposals', 'surf_proposal_reviews'],
  );
});

// ---------------------------------------------------------------------------
// Outages, policies, reply templates, schedules, and ticket SLA
// ---------------------------------------------------------------------------

test('outage reads, reports, links, and unlinks reject unknown targets', async () => {
  const missingOutage = randomUUID();
  const readCtx = await contextFor('requester', requestFor(`/api/v1/outages/${missingOutage}`));
  await expectRefusal(
    'outage read missing',
    () => modules.outages.outageRead(readCtx, missingOutage),
    MISSING, ['operations', 'outages', 'outage_tickets'],
  );

  const reportCtx = await contextFor('requester', requestFor(
    `/api/v1/outages/${missingOutage}/report`, { method: 'POST', body: {} },
  ));
  await expectRefusal(
    'outage report missing',
    () => modules.outages.outageReport(reportCtx, missingOutage),
    MISSING, ['operations', 'outages', 'outage_tickets', 'tickets'],
  );

  const createCtx = await contextFor('agent', requestFor('/api/v1/outages', {
    method: 'POST',
    body: {
      title: 'Guard outage', symptoms: '', workaround: '', published: false,
      groupId: 'helpdesk', category: 'network', sourceTicketId: randomUUID(),
    },
  }));
  await expectRefusal(
    'outage create missing source ticket',
    () => modules.outages.outageCreate(createCtx),
    MISSING, ['operations', 'outages', 'outage_tickets'],
  );

  const unlinkMissingCtx = await contextFor('agent', requestFor(
    `/api/v1/outages/${missingOutage}/tickets/${randomUUID()}/unlink`, { method: 'POST' },
  ));
  await expectRefusal(
    'outage unlink missing outage',
    () => modules.outages.outageUnlink(unlinkMissingCtx, missingOutage, randomUUID()),
    MISSING, ['operations', 'outages', 'outage_tickets'],
  );

  const outageId = await insertOutage();
  const ticketId = randomUUID();
  const unlinkCtx = await contextFor('agent', requestFor(
    `/api/v1/outages/${outageId}/tickets/${ticketId}/unlink`, { method: 'POST' },
  ));
  await expectRefusal(
    'outage unlink missing link',
    () => modules.outages.outageUnlink(unlinkCtx, outageId, ticketId),
    MISSING, ['operations', 'outages', 'outage_tickets'],
  );
});

test('policy original rechecks access after loading bytes and malformed policy ids are refused', async () => {
  const fixture = await insertPendingPolicy({ reviewer: 'agent' });
  const wrappedBucket = {
    get: async key => {
      const object = await bucket.get(key);
      await db.prepare(`UPDATE policy_versions SET reviewer_id='platform-agent' WHERE id=?`)
        .bind(fixture.id).run();
      return object;
    },
  };
  const agentCtx = await contextFor('agent', requestFor(
    `/api/v1/policies/${fixture.id}/original`,
  ));
  try {
    await expectRefusal(
      'policy original recheck',
      () => modules.policies.policies(
        agentCtx, wrappedBucket, ['policies', fixture.id, 'original'],
        urlFor(`/api/v1/policies/${fixture.id}/original`),
      ),
      MISSING, ['operations'],
    );
  } finally {
    await db.prepare(`UPDATE policy_versions SET reviewer_id='agent' WHERE id=?`)
      .bind(fixture.id).run();
  }

  const badId = 'guard-not-a-uuid';
  const adminCtx = await contextFor('admin', requestFor(
    `/api/v1/policies/${badId}/auto-reply`, {
      method: 'POST',
      body: { ordinal: 1, seq: 0, sha: 'a'.repeat(64), enabled: false },
    },
  ));
  await expectRefusal(
    'policy malformed id route',
    () => modules.policies.policies(
      adminCtx, bucket, ['policies', badId, 'auto-reply'],
      urlFor(`/api/v1/policies/${badId}/auto-reply`),
    ),
    MISSING, ['operations', 'policy_decisions', 'policy_withdrawals', 'policy_reply_grants'],
  );
});

test('reply template insert and update reject missing templates and tickets', async () => {
  const missingTemplate = randomUUID();
  const insertMissingTemplateCtx = await contextFor('agent', requestFor(
    `/api/v1/reply-templates/${missingTemplate}/insert?ticketId=${TICKET_ID}`,
  ));
  await expectRefusal(
    'reply template insert missing template',
    () => modules.replyTemplates.replyTemplateInsert(
      insertMissingTemplateCtx, missingTemplate,
      urlFor(`/api/v1/reply-templates/${missingTemplate}/insert?ticketId=${TICKET_ID}`),
    ),
    MISSING, ['operations', 'reply_templates'],
  );

  const templateId = await insertReplyTemplate({ owner: 'agent' });
  const missingTicket = randomUUID();
  const insertMissingTicketCtx = await contextFor('agent', requestFor(
    `/api/v1/reply-templates/${templateId}/insert?ticketId=${missingTicket}`,
  ));
  await expectRefusal(
    'reply template insert missing ticket',
    () => modules.replyTemplates.replyTemplateInsert(
      insertMissingTicketCtx, templateId,
      urlFor(`/api/v1/reply-templates/${templateId}/insert?ticketId=${missingTicket}`),
    ),
    MISSING, ['operations', 'reply_templates'],
  );

  const updateMissing = randomUUID();
  const updateCtx = await contextFor('agent', requestFor(
    `/api/v1/reply-templates/${updateMissing}`, {
      method: 'PATCH', body: { version: 1, archived: true },
    },
  ));
  await expectRefusal(
    'reply template update missing',
    () => modules.replyTemplates.replyTemplateUpdate(updateCtx, updateMissing),
    MISSING, ['operations', 'reply_templates', 'reply_template_uses'],
  );
});

test('schedule read rejects an absent schedule', async () => {
  const id = randomUUID();
  const ctx = await contextFor('agent', requestFor(`/api/v1/schedules/${id}`));
  await expectRefusal(
    'schedule read missing',
    () => modules.schedules.scheduleRead(ctx, id),
    MISSING, ['operations', 'ticket_schedules', 'ticket_schedule_runs'],
  );
});

test('ticket SLA reads and updates reject an absent route or priority', async () => {
  const ctxAdmin = await contextFor('admin', requestFor('/api/v1/sla/policies/999', {
    method: 'PATCH', body: {},
  }));
  await expectRefusal(
    'sla policy update missing priority',
    () => modules.ticketSla.ticketSlaPolicyUpdate(ctxAdmin, 999),
    MISSING, ['operations', 'sla_policies'],
  );

  const ctxAgent = await contextFor('agent', requestFor('/api/v1/sla/routes/other'));
  const ctxRouteUpdate = await contextFor('admin', requestFor('/api/v1/sla/routes/other', {
    method: 'PATCH', body: {},
  }));
  await temporarilyDelete('sla_category_routes', 'category=?', ['other'], async () => {
    await expectRefusal(
      'sla category route read missing',
      () => modules.ticketSla.ticketCategoryRouteRead(ctxAgent, 'other'),
      MISSING, ['operations', 'sla_category_routes'],
    );
    await expectRefusal(
      'sla category route update missing',
      () => modules.ticketSla.ticketSlaRouteUpdate(ctxRouteUpdate, 'other'),
      MISSING, ['operations', 'sla_category_routes'],
    );
  });
});

// ---------------------------------------------------------------------------
// Channel reply
// ---------------------------------------------------------------------------

test('channel reply refuses a company without channel demo enabled', async () => {
  const noChannel = { ...baseCompany, channelDemo: false };
  const ctx = await contextFor('requester', requestFor('/api/v1/channel-replies', {
    method: 'POST',
    body: { channel: 'teams', channelCompany: 'alpha', messageId: 'guard-message', inReplyTo: 'in:missing', body: 'Guard' },
  }), { company: noChannel });
  await expectRefusal(
    'channel reply without channel demo',
    () => modules.tickets.channelReply(ctx),
    MISSING, ['operations', 'replies', 'surf_channel_messages'],
  );
});
