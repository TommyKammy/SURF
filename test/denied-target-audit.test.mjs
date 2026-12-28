import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { start } from '../local/runtime.mjs';
import { publishPolicy } from '../local/assist-regulations-fixture.mjs';

const HELP_TICKET = 'c0000000-0000-4000-8000-000000000001';
const MISSING_UUID = '00000000-0000-4000-8000-000000000999';
const COMPANY_ARTICLE = 'b0000000-0000-4000-8000-000000000001';
const DEPT_ARTICLE = 'b0000000-0000-4000-8000-000000000003';
const STAFF_ARTICLE = 'b0000000-0000-4000-8000-000000000004';
const ADOBE = 'd0000000-0000-4000-8000-000000000003';
const INACTIVE_GROUP = 'inactive-team-79';
const MISSING_GROUP = 'missing-team-79';
const DAY = 86_400_000;
const JST = 9 * 3_600_000;

const OPERATIONS = [
  ['POST', '/api/v1/tickets/:id/replies'],
  ['POST', '/api/v1/reply-templates'],
  ['PATCH', '/api/v1/reply-templates/:id'],
  ['POST', '/api/v1/outages'],
  ['PATCH', '/api/v1/outages/:id'],
  ['POST', '/api/v1/licenses'],
  ['PATCH', '/api/v1/licenses/:id'],
  ['POST', '/api/v1/articles'],
  ['PATCH', '/api/v1/articles/:id'],
  ['POST', '/api/v1/desk/article-drafts'],
  ['PATCH', '/api/v1/desk/article-drafts/:id'],
  ['POST', '/api/v1/assets/import/preview'],
  ['POST', '/api/v1/assets/import'],
  ['POST', '/api/v1/schedules'],
  ['PATCH', '/api/v1/schedules/:id'],
];

const testedOperations = new Set();
function markOperation(method, path) {
  testedOperations.add(`${method} ${path}`);
}

async function launch(t, options = {}) {
  const app = await start(options);
  let closed = false;
  async function close() {
    if (!closed) await app.mf.dispose();
    closed = true;
  }
  t.after(close);
  const origin = app.url.origin;
  function call(path, cookie, body, method, opts = {}) {
    const target = path.startsWith('/') ? origin + path : origin + '/api/v1/' + path;
    const headers = { ...(opts.headers ?? {}) };
    const verb = method ?? (body === undefined ? 'GET' : 'POST');
    if (opts.origin !== false && verb !== 'GET' && verb !== 'HEAD') headers.origin ??= origin;
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body !== undefined) {
      headers['content-type'] ??= 'application/json';
      headers['idempotency-key'] ??= opts.key ?? crypto.randomUUID();
      payload = typeof body === 'string' ? body : JSON.stringify(body);
    }
    return fetch(target, { method: verb, headers, body: payload });
  }
  async function login(persona) {
    const response = await fetch(origin + '/api/v1/local/login', {
      method: 'POST', headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ persona }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  async function event(correlationId) {
    return app.db.prepare('SELECT * FROM access_events WHERE correlation_id = ?')
      .bind(correlationId).first();
  }
  async function lastEvent() {
    return app.db.prepare('SELECT * FROM access_events ORDER BY rowid DESC LIMIT 1').first();
  }
  async function countEvents() {
    return app.db.prepare('SELECT count(*) AS n FROM access_events').first('n');
  }
  async function countOperations() {
    return app.db.prepare('SELECT count(*) AS n FROM operations').first('n');
  }
  async function countRows(table) {
    return app.db.prepare(`SELECT count(*) AS n FROM ${table}`).first('n');
  }
  async function api(who, path, body, method = body === undefined ? 'GET' : 'POST') {
    const response = await call(path, cookies[who], body, method);
    const data = await response.json();
    assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(data)}`);
    return data;
  }
  const cookies = {};
  for (const persona of ['admin', 'agent', 'platform-agent', 'requester']) {
    cookies[persona] = await login(persona);
  }
  await app.db.prepare(`INSERT OR IGNORE INTO support_groups (id,name,active) VALUES (?,?,0)`)
    .bind(INACTIVE_GROUP, 'Inactive team 79').run();
  return { ...app, origin, call, login, event, lastEvent, countEvents, countOperations,
    countRows, api, cookies, close };
}

function targets(row) {
  if (row.request_targets === null) return [];
  const parsed = JSON.parse(row.request_targets);
  assert.ok(Array.isArray(parsed));
  return parsed;
}

async function denied(app, response, expected, { eventsBefore, operationsBefore } = {}) {
  const body = await response.json();
  const status = expected.status ?? 400;
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(body.code, expected.code ?? 'INVALID_INPUT', JSON.stringify(body));
  if (expected.message) assert.equal(body.message, expected.message, JSON.stringify(body));
  assert.ok(body.correlationId, JSON.stringify(body));
  const row = await app.event(body.correlationId);
  assert.ok(row, 'a denied target has an access_events row');
  assert.equal(row.actor_id, expected.actor);
  assert.equal(row.action, expected.action);
  assert.equal(row.operation, expected.operation);
  if (Object.hasOwn(expected, 'targetId')) assert.equal(row.target_id, expected.targetId);
  assert.equal(row.reason_code, expected.reason ?? 'TARGET_NOT_ALLOWED');
  for (const wanted of expected.targets ?? []) {
    assert.ok(targets(row).some((entry) => entry.field === wanted.field && entry.id === wanted.id),
      `${JSON.stringify(wanted)} in ${row.request_targets}`);
  }
  if (eventsBefore !== undefined) assert.equal(await app.countEvents(), eventsBefore + 1);
  if (operationsBefore !== undefined) assert.equal(await app.countOperations(), operationsBefore);
  return { body, row };
}

const scheduleBody = (extra = {}) => ({
  name: 'Denied target schedule', kind: 'recurring', title: '{date} 定期確認',
  description: '{month}の確認を行う。', category: 'software', ticketKind: 'request',
  impact: 3, urgency: 2, groupId: 'helpdesk', assigneeId: null, frequency: 'daily', every: 1,
  time: '00:00', startsOn: new Date(Date.now() + JST - DAY).toISOString().slice(0, 10),
  skipIfOpen: true, ...extra,
});

const licenseBody = (extra = {}) => ({
  name: 'Denied target license', vendor: 'Vendor', groupId: 'helpdesk', seats: 1,
  costPerSeat: 100, billing: 'monthly', renewsOn: null, notes: '', ...extra,
});

const outageBody = (extra = {}) => ({
  title: 'Denied target outage', symptoms: '症状', workaround: '回避策',
  published: false, groupId: 'helpdesk', category: 'software', ...extra,
});

async function responseShape(response, body) {
  return { status: response.status, code: body.code, message: body.message };
}

function assertSameShapes(shapes, label) {
  assert.ok(shapes.length >= 2, label);
  for (const shape of shapes.slice(1)) assert.deepEqual(shape, shapes[0], `${label}: ${JSON.stringify(shapes)}`);
}

test('reply and reply-template target denials are recorded', async (t) => {
  const app = await launch(t);
  const { agent, admin, 'platform-agent': platformAgent } = app.cookies;
  markOperation('POST', '/api/v1/tickets/:id/replies');
  markOperation('POST', '/api/v1/reply-templates');
  markOperation('PATCH', '/api/v1/reply-templates/:id');

  const foreign = await app.api('platform-agent', 'reply-templates', {
    scope: 'personal', title: 'Platform private template', body: 'platform only',
  });
  const foreignId = foreign.targetId;

  // POST /tickets/:id/replies with a template the agent cannot read.
  let events = await app.countEvents();
  let operations = await app.countOperations();
  let replies = await app.countRows('replies');
  let ticket = await app.db.prepare('SELECT * FROM tickets WHERE id = ?').bind(HELP_TICKET).first();
  const deniedTemplate = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
    body: 'MARKER_REPLY_BODY_79', visibility: 'public', templateId: foreignId,
  });
  const templateAudit = await denied(app, deniedTemplate, {
    actor: 'agent', action: 'tickets', operation: 'submit.replies',
    targetId: HELP_TICKET, message: 'この定型返信は使用できません。',
    targets: [{ field: 'templateId', id: foreignId }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(templateAudit.row).includes('MARKER_REPLY_BODY_79'), false);
  assert.equal(await app.countRows('replies'), replies);
  assert.deepEqual(await app.db.prepare('SELECT * FROM tickets WHERE id = ?').bind(HELP_TICKET).first(), ticket);

  const ownTemplate = await app.api('agent', 'reply-templates', {
    scope: 'personal', title: 'Agent template', body: 'hello',
  });
  const allowedTemplateReply = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
    body: '定型返信を使った返信です。', visibility: 'public', templateId: ownTemplate.targetId,
  });
  assert.equal(allowedTemplateReply.status, 201, await allowedTemplateReply.clone().text());

  // POST /tickets/:id/replies citing an article the requester cannot read.
  events = await app.countEvents();
  operations = await app.countOperations();
  replies = await app.countRows('replies');
  const deniedCitation = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
    body: 'MARKER_CITATION_BODY_79', visibility: 'public',
    articleId: STAFF_ARTICLE, articleVersion: 1,
  });
  const citationAudit = await denied(app, deniedCitation, {
    actor: 'agent', action: 'tickets', operation: 'submit.replies',
    targetId: HELP_TICKET, message: '依頼者が閲覧できない記事版は公開返信に引用できません。',
    targets: [{ field: 'articleId', id: STAFF_ARTICLE }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(citationAudit.row).includes('MARKER_CITATION_BODY_79'), false);
  assert.equal(await app.countRows('replies'), replies);

  const allowedCitation = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
    body: '公開記事を引用した返信です。', visibility: 'public',
    articleId: COMPANY_ARTICLE, articleVersion: 1,
  });
  assert.equal(allowedCitation.status, 201, await allowedCitation.clone().text());

  // POST /reply-templates with an unreadable article.
  events = await app.countEvents();
  operations = await app.countOperations();
  let templates = await app.countRows('reply_templates');
  const deniedArticleTemplate = await app.call('reply-templates', agent, {
    scope: 'personal', title: 'MARKER_TEMPLATE_TITLE_79', body: 'MARKER_TEMPLATE_BODY_79',
    articleId: DEPT_ARTICLE, articleVersion: 1,
  });
  const articleTemplateAudit = await denied(app, deniedArticleTemplate, {
    actor: 'agent', action: 'reply-templates', operation: 'create',
    targetId: null, message: '引用する記事版が見つからないか、閲覧できません。',
    targets: [{ field: 'articleId', id: DEPT_ARTICLE }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(articleTemplateAudit.row).includes('MARKER_TEMPLATE_TITLE_79'), false);
  assert.equal(JSON.stringify(articleTemplateAudit.row).includes('MARKER_TEMPLATE_BODY_79'), false);
  assert.equal(await app.countRows('reply_templates'), templates);

  // POST /reply-templates in a group the agent does not belong to.
  events = await app.countEvents();
  operations = await app.countOperations();
  templates = await app.countRows('reply_templates');
  const deniedGroupTemplate = await app.call('reply-templates', agent, {
    scope: 'group', groupId: 'platform', title: 'MARKER_GROUP_TITLE_79', body: 'MARKER_GROUP_BODY_79',
  });
  const groupAudit = await denied(app, deniedGroupTemplate, {
    actor: 'agent', action: 'reply-templates', operation: 'create',
    targetId: null, message: '所属している有効な担当グループを選んでください。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(groupAudit.row).includes('MARKER_GROUP_TITLE_79'), false);
  assert.equal(await app.countRows('reply_templates'), templates);

  const allowedTemplate = await app.api('agent', 'reply-templates', {
    scope: 'personal', title: 'Agent template', body: 'hello',
    articleId: COMPANY_ARTICLE, articleVersion: 1,
  });
  const allowedGroupTemplate = await app.api('agent', 'reply-templates', {
    scope: 'group', groupId: 'helpdesk', title: 'Helpdesk template', body: 'hello',
  });
  assert.ok(allowedGroupTemplate.template.id);

  // PATCH /reply-templates/:id with an unreadable article.
  events = await app.countEvents();
  operations = await app.countOperations();
  const templateBefore = await app.db.prepare('SELECT * FROM reply_templates WHERE id = ?')
    .bind(allowedTemplate.targetId).first();
  const deniedTemplateUpdate = await app.call(`reply-templates/${allowedTemplate.targetId}`, agent, {
    version: 1, title: 'Updated title', body: 'Updated body',
    articleId: DEPT_ARTICLE, articleVersion: 1,
  }, 'PATCH');
  await denied(app, deniedTemplateUpdate, {
    actor: 'agent', action: 'reply-templates', operation: 'update',
    targetId: allowedTemplate.targetId, message: '引用する記事版が見つからないか、閲覧できません。',
    targets: [{ field: 'articleId', id: DEPT_ARTICLE }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.deepEqual(await app.db.prepare('SELECT * FROM reply_templates WHERE id = ?')
    .bind(allowedTemplate.targetId).first(), templateBefore);

  const allowedUpdate = await app.call(`reply-templates/${allowedTemplate.targetId}`, agent, {
    version: 1, title: 'Updated title', body: 'Updated body',
    articleId: COMPANY_ARTICLE, articleVersion: 1,
  }, 'PATCH');
  assert.equal(allowedUpdate.status, 200, await allowedUpdate.clone().text());
  assert.equal((await allowedUpdate.json()).template.article.id, COMPANY_ARTICLE);
});

test('outage, license and schedule target denials are recorded', async (t) => {
  const app = await launch(t);
  const { agent } = app.cookies;
  markOperation('POST', '/api/v1/outages');
  markOperation('PATCH', '/api/v1/outages/:id');
  markOperation('POST', '/api/v1/licenses');
  markOperation('PATCH', '/api/v1/licenses/:id');
  markOperation('POST', '/api/v1/schedules');
  markOperation('PATCH', '/api/v1/schedules/:id');

  // Outage create.
  let events = await app.countEvents();
  let operations = await app.countOperations();
  let outages = await app.countRows('outages');
  const deniedOutageCreate = await app.call('outages', agent, outageBody({
    title: 'MARKER_OUTAGE_TITLE_79', groupId: 'platform',
  }));
  const outageCreateAudit = await denied(app, deniedOutageCreate, {
    actor: 'agent', action: 'outages', operation: 'create', targetId: null,
    message: '担当グループは、有効で自分が所属するグループから選んでください。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(outageCreateAudit.row).includes('MARKER_OUTAGE_TITLE_79'), false);
  assert.equal(await app.countRows('outages'), outages);

  const allowedOutage = await app.api('agent', 'outages', outageBody({ title: 'Allowed outage' }));
  const outageId = allowedOutage.targetId;
  let outage = (await app.api('agent', `outages/${outageId}`)).outage;

  // Outage update.
  events = await app.countEvents();
  operations = await app.countOperations();
  const outageBefore = await app.db.prepare('SELECT * FROM outages WHERE id = ?').bind(outageId).first();
  const deniedOutageUpdate = await app.call(`outages/${outageId}`, agent, outageBody({
    version: outage.version, title: 'MARKER_OUTAGE_UPDATE_79', groupId: 'platform',
  }), 'PATCH');
  await denied(app, deniedOutageUpdate, {
    actor: 'agent', action: 'outages', operation: 'update', targetId: outageId,
    message: '担当グループは、有効で自分が所属するグループから選んでください。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.deepEqual(await app.db.prepare('SELECT * FROM outages WHERE id = ?').bind(outageId).first(), outageBefore);

  const allowedOutageUpdate = await app.call(`outages/${outageId}`, agent, outageBody({
    version: outage.version, title: 'Allowed outage update', groupId: 'helpdesk',
  }), 'PATCH');
  assert.equal(allowedOutageUpdate.status, 200, await allowedOutageUpdate.clone().text());

  // License create.
  events = await app.countEvents();
  operations = await app.countOperations();
  let licenses = await app.countRows('saas_licenses');
  const deniedLicenseCreate = await app.call('licenses', agent, licenseBody({
    name: 'MARKER_LICENSE_NAME_79', vendor: 'MARKER_VENDOR_79', notes: 'MARKER_NOTE_79',
    groupId: 'platform',
  }));
  const licenseCreateAudit = await denied(app, deniedLicenseCreate, {
    actor: 'agent', action: 'licenses', operation: 'create', targetId: null,
    message: '担当グループは、有効で自分が所属するグループから選んでください。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  for (const marker of ['MARKER_LICENSE_NAME_79', 'MARKER_VENDOR_79', 'MARKER_NOTE_79']) {
    assert.equal(JSON.stringify(licenseCreateAudit.row).includes(marker), false, marker);
  }
  assert.equal(await app.countRows('saas_licenses'), licenses);

  const allowedLicense = await app.api('agent', 'licenses', licenseBody({ name: 'Allowed license 79' }));
  assert.ok(allowedLicense.targetId);

  // License update.
  const license = (await app.api('agent', `licenses/${ADOBE}`)).license;
  events = await app.countEvents();
  operations = await app.countOperations();
  const licenseBefore = await app.db.prepare('SELECT * FROM saas_licenses WHERE id = ?').bind(ADOBE).first();
  const updateLicenseBody = (extra = {}) => ({
    version: license.version, name: license.name, vendor: license.vendor, groupId: 'helpdesk',
    seats: license.seats, costPerSeat: license.costPerSeat, billing: license.billing,
    renewsOn: license.renewsOn, notes: license.notes, active: true, ...extra,
  });
  const deniedLicenseUpdate = await app.call(`licenses/${ADOBE}`, agent, updateLicenseBody({
    groupId: 'platform', notes: 'MARKER_LICENSE_UPDATE_79',
  }), 'PATCH');
  const licenseUpdateAudit = await denied(app, deniedLicenseUpdate, {
    actor: 'agent', action: 'licenses', operation: 'update', targetId: ADOBE,
    message: '担当グループは、有効で自分が所属するグループから選んでください。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(licenseUpdateAudit.row).includes('MARKER_LICENSE_UPDATE_79'), false);
  assert.deepEqual(await app.db.prepare('SELECT * FROM saas_licenses WHERE id = ?').bind(ADOBE).first(), licenseBefore);

  const allowedLicenseUpdate = await app.call(`licenses/${ADOBE}`, agent,
    updateLicenseBody({ notes: 'Allowed update' }), 'PATCH');
  assert.equal(allowedLicenseUpdate.status, 200, await allowedLicenseUpdate.clone().text());

  // Schedule create.
  events = await app.countEvents();
  operations = await app.countOperations();
  let schedules = await app.countRows('ticket_schedules');
  const deniedScheduleCreate = await app.call('schedules', agent, scheduleBody({
    name: 'MARKER_SCHEDULE_NAME_79', groupId: 'platform',
  }));
  const scheduleCreateAudit = await denied(app, deniedScheduleCreate, {
    actor: 'agent', action: 'schedules', operation: 'create', targetId: null,
    status: 403, code: 'FORBIDDEN', reason: 'FORBIDDEN', message: 'この操作を実行できません。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(scheduleCreateAudit.row).includes('MARKER_SCHEDULE_NAME_79'), false);
  assert.equal(await app.countRows('ticket_schedules'), schedules);

  const allowedSchedule = await app.api('agent', 'schedules', scheduleBody({ name: 'Allowed schedule 79' }));
  const scheduleId = allowedSchedule.targetId;
  const schedule = (await app.api('agent', `schedules/${scheduleId}`)).schedule;

  // Schedule update.
  events = await app.countEvents();
  operations = await app.countOperations();
  const scheduleBefore = await app.db.prepare('SELECT * FROM ticket_schedules WHERE id = ?').bind(scheduleId).first();
  const deniedScheduleUpdate = await app.call(`schedules/${scheduleId}`, agent, {
    ...scheduleBody({ name: 'MARKER_SCHEDULE_UPDATE_79', groupId: 'platform' }),
    version: schedule.version,
  }, 'PATCH');
  await denied(app, deniedScheduleUpdate, {
    actor: 'agent', action: 'schedules', operation: 'update', targetId: scheduleId,
    status: 403, code: 'FORBIDDEN', reason: 'FORBIDDEN', message: 'この操作を実行できません。',
    targets: [{ field: 'groupId', id: 'platform' }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.deepEqual(await app.db.prepare('SELECT * FROM ticket_schedules WHERE id = ?').bind(scheduleId).first(), scheduleBefore);

  const allowedScheduleUpdate = await app.call(`schedules/${scheduleId}`, agent, {
    ...scheduleBody({ name: 'Allowed schedule update 79', groupId: 'helpdesk' }),
    version: schedule.version,
  }, 'PATCH');
  assert.equal(allowedScheduleUpdate.status, 200, await allowedScheduleUpdate.clone().text());
});

test('article and draft policy link denials are recorded', async (t) => {
  const app = await launch(t);
  const { admin, agent } = app.cookies;
  markOperation('POST', '/api/v1/articles');
  markOperation('PATCH', '/api/v1/articles/:id');
  markOperation('POST', '/api/v1/desk/article-drafts');
  markOperation('PATCH', '/api/v1/desk/article-drafts/:id');

  const validPolicy = await publishPolicy(app.api, { code: 'TR-901', title: '有効な規程' });
  const restrictedPolicy = await publishPolicy(app.api, {
    code: 'SEC-902', title: '制限規程', classification: 'confidential', audience: 'staff',
  });

  // Article create with a restricted policy link.
  let events = await app.countEvents();
  let operations = await app.countOperations();
  let articles = await app.countRows('articles');
  const deniedArticleCreate = await app.call('articles', admin, {
    title: 'MARKER_ARTICLE_TITLE_79', category: 'IT/テスト', body: 'MARKER_ARTICLE_BODY_79',
    visibility: 'company', publication: 'publish',
    policyLinks: [{ id: restrictedPolicy, ordinal: 2 }],
  });
  const articleCreateAudit = await denied(app, deniedArticleCreate, {
    actor: 'admin', action: 'articles', operation: 'create', targetId: null,
    message: '現行の参照可能な条文を選び直してください。',
    targets: [{ field: 'id', id: restrictedPolicy }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(articleCreateAudit.row).includes('MARKER_ARTICLE_TITLE_79'), false);
  assert.equal(JSON.stringify(articleCreateAudit.row).includes('MARKER_ARTICLE_BODY_79'), false);
  assert.equal(await app.countRows('articles'), articles);

  const allowedArticle = await app.api('admin', 'articles', {
    title: 'Allowed article 79', category: 'IT/テスト', body: '許可された規程を引用します。',
    visibility: 'company', publication: 'publish',
    policyLinks: [{ id: validPolicy, ordinal: 2 }],
  });
  assert.ok(allowedArticle.targetId);

  // Article update with a restricted policy link.
  const current = (await app.api('admin', `articles/${COMPANY_ARTICLE}`)).article;
  events = await app.countEvents();
  operations = await app.countOperations();
  const articleBefore = await app.db.prepare('SELECT * FROM article_versions WHERE article_id = ? AND version = ?')
    .bind(COMPANY_ARTICLE, current.version).first();
  const deniedArticleUpdate = await app.call(`articles/${COMPANY_ARTICLE}`, admin, {
    version: current.version, title: current.title, category: current.category, body: current.body,
    visibility: current.visibility, publication: 'publish',
    policyLinks: [{ id: restrictedPolicy, ordinal: 2 }],
  }, 'PATCH');
  await denied(app, deniedArticleUpdate, {
    actor: 'admin', action: 'articles', operation: 'update', targetId: COMPANY_ARTICLE,
    message: '現行の参照可能な条文を選び直してください。',
    targets: [{ field: 'id', id: restrictedPolicy }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.deepEqual(await app.db.prepare('SELECT * FROM article_versions WHERE article_id = ? AND version = ?')
    .bind(COMPANY_ARTICLE, current.version).first(), articleBefore);

  const allowedArticleUpdate = await app.call(`articles/${COMPANY_ARTICLE}`, admin, {
    version: current.version, title: current.title, category: current.category, body: current.body,
    visibility: current.visibility, publication: 'publish',
    policyLinks: [{ id: validPolicy, ordinal: 2 }],
  }, 'PATCH');
  assert.equal(allowedArticleUpdate.status, 200, await allowedArticleUpdate.clone().text());

  // A clause number that does not exist has the same response as an unreadable regulation.
  events = await app.countEvents();
  operations = await app.countOperations();
  const missingClause = await app.call('articles', admin, {
    title: 'Missing clause article', category: 'IT/テスト', body: '本文',
    visibility: 'company', publication: 'publish',
    policyLinks: [{ id: validPolicy, ordinal: 77 }],
  });
  // The policy is allowed, so a wrong clause number is an input error only.
  const missingClauseBody = await missingClause.json();
  assert.equal(missingClause.status, 400);
  assert.equal(missingClauseBody.message, '現行の参照可能な条文を選び直してください。');
  assert.equal(await app.countEvents(), events);
  assert.equal(await app.countOperations(), operations);

  // Desk draft create with a restricted policy link.
  events = await app.countEvents();
  operations = await app.countOperations();
  let drafts = await app.countRows('article_drafts');
  const deniedDraftCreate = await app.call('desk/article-drafts', agent, {
    title: 'MARKER_DRAFT_TITLE_79', category: 'IT/テスト', body: 'MARKER_DRAFT_BODY_79',
    visibility: 'company', policyLinks: [{ id: restrictedPolicy, ordinal: 2 }],
  });
  const draftCreateAudit = await denied(app, deniedDraftCreate, {
    actor: 'agent', action: 'desk', operation: 'submit.article-drafts', targetId: null,
    message: '現行の参照可能な条文を選び直してください。',
    targets: [{ field: 'id', id: restrictedPolicy }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.equal(JSON.stringify(draftCreateAudit.row).includes('MARKER_DRAFT_TITLE_79'), false);
  assert.equal(JSON.stringify(draftCreateAudit.row).includes('MARKER_DRAFT_BODY_79'), false);
  assert.equal(await app.countRows('article_drafts'), drafts);

  const allowedDraft = await app.api('agent', 'desk/article-drafts', {
    title: 'Allowed draft 79', category: 'IT/テスト', body: '許可された規程を引用します。',
    visibility: 'company', policyLinks: [{ id: validPolicy, ordinal: 2 }],
  });
  const draftId = allowedDraft.targetId;
  const draft = allowedDraft.draft;

  // Desk draft update with a restricted policy link.
  events = await app.countEvents();
  operations = await app.countOperations();
  const draftBefore = await app.db.prepare('SELECT * FROM article_drafts WHERE id = ?').bind(draftId).first();
  const deniedDraftUpdate = await app.call(`desk/article-drafts/${draftId}`, agent, {
    version: draft.version, title: draft.title, category: draft.category, body: draft.body,
    visibility: draft.visibility, policyLinks: [{ id: restrictedPolicy, ordinal: 2 }],
  }, 'PATCH');
  await denied(app, deniedDraftUpdate, {
    actor: 'agent', action: 'desk', operation: 'update.article-drafts', targetId: draftId,
    message: '現行の参照可能な条文を選び直してください。',
    targets: [{ field: 'id', id: restrictedPolicy }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.deepEqual(await app.db.prepare('SELECT * FROM article_drafts WHERE id = ?').bind(draftId).first(), draftBefore);

  const allowedDraftUpdate = await app.call(`desk/article-drafts/${draftId}`, agent, {
    version: draft.version, title: draft.title, category: draft.category, body: draft.body,
    visibility: draft.visibility, policyLinks: [{ id: validPolicy, ordinal: 2 }],
  }, 'PATCH');
  assert.equal(allowedDraftUpdate.status, 200, await allowedDraftUpdate.clone().text());
});

test('asset CSV target denials are recorded once per request', async (t) => {
  const app = await launch(t);
  const { agent, admin } = app.cookies;
  markOperation('POST', '/api/v1/assets/import/preview');
  markOperation('POST', '/api/v1/assets/import');

  const platformAsset = await app.api('admin', 'assets', {
    assetTag: 'CSV-PLAT-79', name: 'Platform asset', category: 'service', status: 'in_stock',
    groupId: 'platform',
  });

  // Default group denial on preview and import.
  for (const [path, operation] of [
    ['assets/import/preview', 'read.import.preview'],
    ['assets/import', 'submit.import'],
  ]) {
    const events = await app.countEvents();
    const operations = await app.countOperations();
    const assets = await app.countRows('assets');
    const response = await app.call(path, agent, {
      csv: 'CSV-DEF-79,Default group asset\n', hasHeader: false, defaultGroupId: 'platform',
    });
    await denied(app, response, {
      actor: 'agent', action: 'assets', operation, targetId: null,
      message: '既定の担当グループを確認してください。',
      targets: [{ field: 'defaultGroupId', id: 'platform' }],
    }, { eventsBefore: events, operationsBefore: operations });
    assert.equal(await app.countRows('assets'), assets);
  }

  // Allowed default group succeeds and does not add an event.
  let events = await app.countEvents();
  const allowedPreview = await app.call('assets/import/preview', agent, {
    csv: 'CSV-OK-79,Allowed default asset\n', hasHeader: false, defaultGroupId: 'helpdesk',
  });
  assert.equal(allowedPreview.status, 200);
  assert.equal((await allowedPreview.json()).summary.valid, 1);
  assert.equal(await app.countEvents(), events);
  const allowedImport = await app.call('assets/import', agent, {
    csv: 'CSV-OK-79,Allowed default asset\n', hasHeader: false, defaultGroupId: 'helpdesk',
  });
  assert.equal(allowedImport.status, 200, await allowedImport.clone().text());
  assert.equal(await app.db.prepare('SELECT group_id FROM assets WHERE asset_tag = ?').bind('CSV-OK-79').first('group_id'), 'helpdesk');
  assert.equal(await app.countEvents(), events);

  // Preview a row with an unauthorized group.
  events = await app.countEvents();
  let operations = await app.countOperations();
  const assetsBefore = await app.countRows('assets');
  const previewDenied = await app.call('assets/import/preview', agent, {
    csv: 'assetTag,name,groupId\nCSV-ROW-PREVIEW-79,Denied row,platform\n', hasHeader: true,
  });
  assert.equal(previewDenied.status, 200);
  const previewBody = await previewDenied.json();
  assert.equal(previewBody.rows[0].action, 'invalid');
  assert.equal(previewBody.rows[0].errors[0].message, '担当グループは、有効で自分が管理できるグループを指定してください。');
  assert.equal(await app.countEvents(), events + 1);
  assert.equal(await app.countOperations(), operations);
  assert.equal(await app.countRows('assets'), assetsBefore);
  const previewEvent = await app.lastEvent();
  assert.equal(previewEvent.actor_id, 'agent');
  assert.equal(previewEvent.action, 'assets');
  assert.equal(previewEvent.operation, 'read.import.preview');
  assert.equal(previewEvent.reason_code, 'TARGET_NOT_ALLOWED');
  assert.ok(targets(previewEvent).some((entry) => entry.field === 'groupId' && entry.id === 'platform'));

  // Import a mixed CSV: only the allowed row is written, and one event covers both denied targets.
  events = await app.countEvents();
  const mixedCsv = 'assetTag,name,groupId\n'
    + 'CSV-DENIED-79,MARKER_CSV_ROW_79,platform\n'
    + 'CSV-ALLOWED-79,Allowed row 79,helpdesk\n';
  const key = crypto.randomUUID();
  const mixedImport = await app.call('assets/import', agent, {
    csv: mixedCsv, hasHeader: true,
  }, undefined, { key });
  assert.equal(mixedImport.status, 200, await mixedImport.clone().text());
  const mixedBody = await mixedImport.json();
  assert.deepEqual(mixedBody.summary, { total: 2, valid: 1, invalid: 1, create: 1, update: 0, unchanged: 0 });
  assert.equal(mixedBody.skipped, 1);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assets WHERE asset_tag = ?').bind('CSV-ALLOWED-79').first('n'), 1);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assets WHERE asset_tag = ?').bind('CSV-DENIED-79').first('n'), 0);
  assert.equal(await app.countEvents(), events + 1);
  const mixedEvent = await app.lastEvent();
  assert.equal(mixedEvent.operation, 'submit.import');
  assert.equal(mixedEvent.reason_code, 'TARGET_NOT_ALLOWED');
  assert.ok(targets(mixedEvent).some((entry) => entry.field === 'groupId' && entry.id === 'platform'));
  assert.equal(JSON.stringify(mixedEvent).includes('MARKER_CSV_ROW_79'), false);

  // An existing asset outside the agent's groups is not manageable.
  events = await app.countEvents();
  operations = await app.countOperations();
  const unmanagedCsv = 'assetTag,name,groupId\nCSV-PLAT-79,Denied update,helpdesk\n';
  const unmanagedPreview = await app.call('assets/import/preview', agent, { csv: unmanagedCsv, hasHeader: true });
  assert.equal(unmanagedPreview.status, 200);
  const unmanagedPreviewBody = await unmanagedPreview.json();
  assert.equal(unmanagedPreviewBody.rows[0].action, 'invalid');
  assert.equal(unmanagedPreviewBody.rows[0].errors[0].message, 'この資産IDは更新できません。');
  assert.equal(await app.countEvents(), events + 1);
  const unmanagedEvent = await app.lastEvent();
  assert.ok(targets(unmanagedEvent).some((entry) => entry.field === 'assetId' && entry.id === platformAsset.targetId));
  assert.deepEqual(await app.db.prepare('SELECT name, group_id, version FROM assets WHERE id = ?')
    .bind(platformAsset.targetId).first(), { name: 'Platform asset', group_id: 'platform', version: 1 });

  // No valid rows left and the row was denied by permission: 400 with one audit row.
  events = await app.countEvents();
  operations = await app.countOperations();
  const unmanagedImport = await app.call('assets/import', agent, { csv: unmanagedCsv, hasHeader: true });
  await denied(app, unmanagedImport, {
    actor: 'agent', action: 'assets', operation: 'submit.import', targetId: null,
    message: '取り込める行がありません。プレビューで不正な行を修正してください。',
    targets: [{ field: 'assetId', id: platformAsset.targetId }],
  }, { eventsBefore: events, operationsBefore: operations });
  assert.deepEqual(await app.db.prepare('SELECT name, group_id, version FROM assets WHERE id = ?')
    .bind(platformAsset.targetId).first(), { name: 'Platform asset', group_id: 'platform', version: 1 });

  // A retry of a stored result does not add a second denied-target row.
  events = await app.countEvents();
  const replayCsv = 'assetTag,name,groupId\n'
    + 'CSV-REPLAY-79,Allowed replay row,helpdesk\n'
    + 'CSV-PLAT-79,Denied update,helpdesk\n';
  const replayKey = crypto.randomUUID();
  const firstReplay = await app.call('assets/import', agent, {
    csv: replayCsv, hasHeader: true,
  }, undefined, { key: replayKey });
  assert.equal(firstReplay.status, 200, await firstReplay.clone().text());
  const firstReplayBody = await firstReplay.json();
  assert.equal(firstReplayBody.summary.valid, 1);
  assert.equal(firstReplayBody.summary.invalid, 1);
  assert.equal(await app.countEvents(), events + 1);
  events = await app.countEvents();
  const replay = await app.call('assets/import', agent, {
    csv: replayCsv, hasHeader: true,
  }, undefined, { key: replayKey });
  assert.equal(replay.status, 200, await replay.clone().text());
  const replayBody = await replay.json();
  assert.equal(replayBody.replay, true);
  assert.deepEqual(replayBody.summary, firstReplayBody.summary);
  assert.equal(await app.countEvents(), events);
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assets WHERE asset_tag = ?').bind('CSV-REPLAY-79').first('n'), 1);
});

test('missing, invalid and unauthorized targets return the same response', async (t) => {
  const app = await launch(t);
  const { agent, admin, 'platform-agent': platformAgent } = app.cookies;
  const validPolicy = await publishPolicy(app.api, { code: 'TR-903', title: '有効な規程' });
  const restrictedPolicy = await publishPolicy(app.api, {
    code: 'SEC-904', title: '制限規程', classification: 'confidential', audience: 'staff',
  });

  // Reply template variants: missing, archived and another user's template.
  const foreign = await app.api('platform-agent', 'reply-templates', {
    scope: 'personal', title: 'Foreign template 79', body: 'foreign',
  });
  const archived = await app.api('platform-agent', 'reply-templates', {
    scope: 'personal', title: 'Archived template 79', body: 'archived',
  });
  await app.api('platform-agent', `reply-templates/${archived.targetId}`, { version: 1, archived: true }, 'PATCH');
  const templateShapes = [];
  for (const templateId of [MISSING_UUID, archived.targetId, foreign.targetId]) {
    const response = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
      body: 'x', visibility: 'public', templateId,
    });
    templateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(templateShapes, 'reply template target');

  // Citation variants: missing and unreadable by the actor share the recorded 404.
  const citationShapes = [];
  for (const articleId of [MISSING_UUID, DEPT_ARTICLE]) {
    const before = await app.countEvents();
    const response = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
      body: 'x', visibility: 'public', articleId, articleVersion: 1,
    });
    const body = await response.json();
    citationShapes.push(await responseShape(response, body));
    assert.equal(await app.countEvents(), before + 1);
    assert.equal(response.status, 404);
    assert.equal((await app.event(body.correlationId)).reason_code, 'NOT_FOUND');
  }
  assertSameShapes(citationShapes, 'reply citation target');

  // Reply-template article and group variants.
  const templateArticleShapes = [];
  for (const body of [
    { articleId: MISSING_UUID, articleVersion: 1 },
    { articleId: DEPT_ARTICLE, articleVersion: 1 },
    { articleId: COMPANY_ARTICLE, articleVersion: 99 },
  ]) {
    const response = await app.call('reply-templates', agent, {
      scope: 'personal', title: 'x', body: 'y', ...body,
    });
    templateArticleShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(templateArticleShapes, 'reply template article target');

  const groupVariants = [MISSING_GROUP, INACTIVE_GROUP, 'platform'];
  const templateGroupShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call('reply-templates', agent, {
      scope: 'group', groupId, title: 'x', body: 'y',
    });
    templateGroupShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(templateGroupShapes, 'reply template group target');

  const allowedTemplate = await app.api('agent', 'reply-templates', {
    scope: 'personal', title: 'Agent template 79', body: 'hello',
    articleId: COMPANY_ARTICLE, articleVersion: 1,
  });
  const templateUpdateShapes = [];
  for (const body of [
    { articleId: MISSING_UUID, articleVersion: 1 },
    { articleId: DEPT_ARTICLE, articleVersion: 1 },
    { articleId: COMPANY_ARTICLE, articleVersion: 99 },
  ]) {
    const response = await app.call(`reply-templates/${allowedTemplate.targetId}`, agent, {
      version: 1, title: 'x', body: 'y', ...body,
    }, 'PATCH');
    templateUpdateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(templateUpdateShapes, 'reply template update article target');

  // Outage create and update group variants.
  const outageShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call('outages', agent, outageBody({ groupId }));
    outageShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(outageShapes, 'outage create group target');
  const allowedOutage = await app.api('agent', 'outages', outageBody({ title: 'Equality outage' }));
  const outage = (await app.api('agent', `outages/${allowedOutage.targetId}`)).outage;
  const outageUpdateShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call(`outages/${allowedOutage.targetId}`, agent,
      outageBody({ version: outage.version, groupId }), 'PATCH');
    outageUpdateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(outageUpdateShapes, 'outage update group target');

  // License create and update group variants.
  const licenseShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call('licenses', agent, licenseBody({ name: `Equality ${groupId}`, groupId }));
    licenseShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(licenseShapes, 'license create group target');
  const license = (await app.api('agent', `licenses/${ADOBE}`)).license;
  const licenseUpdateBase = {
    version: license.version, name: license.name, vendor: license.vendor, seats: license.seats,
    costPerSeat: license.costPerSeat, billing: license.billing, renewsOn: license.renewsOn,
    notes: license.notes, active: true,
  };
  const licenseUpdateShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call(`licenses/${ADOBE}`, agent,
      { ...licenseUpdateBase, groupId }, 'PATCH');
    licenseUpdateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(licenseUpdateShapes, 'license update group target');

  // Schedule variants: all 403 for agents; admins keep 400 GROUP_NOT_FOUND.
  const scheduleCreateShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call('schedules', agent, scheduleBody({ name: `Eq ${groupId}`, groupId }));
    scheduleCreateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(scheduleCreateShapes, 'schedule create group target');
  assert.equal(scheduleCreateShapes[0].status, 403);
  const allowedSchedule = await app.api('agent', 'schedules', scheduleBody({ name: 'Equality schedule' }));
  const schedule = (await app.api('agent', `schedules/${allowedSchedule.targetId}`)).schedule;
  const scheduleUpdateShapes = [];
  for (const groupId of groupVariants) {
    const response = await app.call(`schedules/${allowedSchedule.targetId}`, agent, {
      ...scheduleBody({ name: `Eq ${groupId}`, groupId }), version: schedule.version,
    }, 'PATCH');
    scheduleUpdateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(scheduleUpdateShapes, 'schedule update group target');
  assert.equal(scheduleUpdateShapes[0].status, 403);

  const adminMissingShapes = [];
  for (const groupId of [MISSING_GROUP, INACTIVE_GROUP]) {
    const response = await app.call('schedules', admin, scheduleBody({ name: `Admin ${groupId}`, groupId }));
    adminMissingShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(adminMissingShapes, 'admin schedule missing group');
  assert.equal(adminMissingShapes[0].status, 400);
  assert.equal(adminMissingShapes[0].code, 'GROUP_NOT_FOUND');
  const adminAllowed = await app.call('schedules', admin, scheduleBody({ name: 'Admin platform', groupId: 'platform' }));
  assert.equal(adminAllowed.status, 201, await adminAllowed.clone().text());

  // Policy link variants: missing, restricted and an existing regulation with a missing clause.
  const policyCreateShapes = [];
  for (const policyLinks of [
    [{ id: MISSING_UUID, ordinal: 1 }],
    [{ id: restrictedPolicy, ordinal: 2 }],
    [{ id: validPolicy, ordinal: 77 }],
  ]) {
    const response = await app.call('articles', admin, {
      title: 'x', category: 'IT/テスト', body: 'y', visibility: 'company', publication: 'publish', policyLinks,
    });
    policyCreateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(policyCreateShapes, 'article policy link target');
  const currentArticle = (await app.api('admin', `articles/${COMPANY_ARTICLE}`)).article;
  const policyUpdateShapes = [];
  for (const policyLinks of [
    [{ id: MISSING_UUID, ordinal: 1 }],
    [{ id: restrictedPolicy, ordinal: 2 }],
    [{ id: validPolicy, ordinal: 77 }],
  ]) {
    const response = await app.call(`articles/${COMPANY_ARTICLE}`, admin, {
      version: currentArticle.version, title: currentArticle.title, category: currentArticle.category,
      body: currentArticle.body, visibility: currentArticle.visibility, publication: 'publish', policyLinks,
    }, 'PATCH');
    policyUpdateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(policyUpdateShapes, 'article policy link update target');

  // Asset CSV default group variants and row group variants.
  for (const path of ['assets/import/preview', 'assets/import']) {
    const shapes = [];
    for (const defaultGroupId of groupVariants) {
      const response = await app.call(path, agent, {
        csv: `EQ-${path.endsWith('preview') ? 'P' : 'I'}-${defaultGroupId.replaceAll('-', '')},Equality asset\n`,
        hasHeader: false, defaultGroupId,
      });
      shapes.push(await responseShape(response, await response.json()));
    }
    assertSameShapes(shapes, `${path} default group target`);
  }
  const rowMessages = [];
  for (const groupId of groupVariants) {
    const response = await app.call('assets/import/preview', agent, {
      csv: `assetTag,name,groupId\nEQ-ROW-${groupId.replaceAll('-', '')},Equality row,${groupId}\n`,
      hasHeader: true,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    rowMessages.push({ status: response.status, message: body.rows[0].errors[0].message });
  }
  assertSameShapes(rowMessages, 'asset row group target');

  // Desk draft create/update share the policy link responses.
  const draftCreateShapes = [];
  for (const policyLinks of [
    [{ id: MISSING_UUID, ordinal: 1 }],
    [{ id: restrictedPolicy, ordinal: 2 }],
    [{ id: validPolicy, ordinal: 77 }],
  ]) {
    const response = await app.call('desk/article-drafts', agent, {
      title: 'x', category: 'IT/テスト', body: 'y', visibility: 'company', policyLinks,
    });
    draftCreateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(draftCreateShapes, 'draft policy link target');
  const allowedDraft = await app.api('agent', 'desk/article-drafts', {
    title: 'Equality draft', category: 'IT/テスト', body: 'y', visibility: 'company',
    policyLinks: [{ id: validPolicy, ordinal: 2 }],
  });
  const draft = allowedDraft.draft;
  const draftUpdateShapes = [];
  for (const policyLinks of [
    [{ id: MISSING_UUID, ordinal: 1 }],
    [{ id: restrictedPolicy, ordinal: 2 }],
    [{ id: validPolicy, ordinal: 77 }],
  ]) {
    const response = await app.call(`desk/article-drafts/${allowedDraft.targetId}`, agent, {
      version: draft.version, title: draft.title, category: draft.category, body: draft.body,
      visibility: draft.visibility, policyLinks,
    }, 'PATCH');
    draftUpdateShapes.push(await responseShape(response, await response.json()));
  }
  assertSameShapes(draftUpdateShapes, 'draft update policy link target');
});

test('denied target audit rows never contain request free text or CSV content', async (t) => {
  const app = await launch(t);
  const { admin, agent, 'platform-agent': platformAgent } = app.cookies;
  const markers = [
    'MARKER_BODY_79', 'MARKER_TITLE_79', 'MARKER_CSV_79', 'MARKER_NAME_79',
    'MARKER_NOTES_79', 'MARKER_MISSING_GROUP_79', 'MARKER_DESCRIPTION_79',
  ];
  const assertClean = (row, label) => {
    const serialized = JSON.stringify(row);
    for (const marker of markers) assert.equal(serialized.includes(marker), false, `${label}: ${marker}`);
  };

  const foreign = await app.api('platform-agent', 'reply-templates', {
    scope: 'personal', title: 'MARKER_TITLE_79', body: 'MARKER_BODY_79',
  });
  let response = await app.call(`tickets/${HELP_TICKET}/replies`, agent, {
    body: 'MARKER_BODY_79', visibility: 'public', templateId: foreign.targetId,
  });
  let { row } = await denied(app, response, {
    actor: 'agent', action: 'tickets', operation: 'submit.replies', targetId: HELP_TICKET,
  });
  assertClean(row, 'reply template');

  response = await app.call('reply-templates', agent, {
    scope: 'personal', title: 'MARKER_TITLE_79', body: 'MARKER_BODY_79',
    articleId: DEPT_ARTICLE, articleVersion: 1,
  });
  ({ row } = await denied(app, response, {
    actor: 'agent', action: 'reply-templates', operation: 'create', targetId: null,
  }));
  assertClean(row, 'reply template create');

  response = await app.call('outages', agent, outageBody({
    title: 'MARKER_TITLE_79', symptoms: 'MARKER_BODY_79', workaround: 'MARKER_NOTES_79',
    groupId: 'platform',
  }));
  ({ row } = await denied(app, response, {
    actor: 'agent', action: 'outages', operation: 'create', targetId: null,
  }));
  assertClean(row, 'outage');

  response = await app.call('licenses', agent, licenseBody({
    name: 'MARKER_NAME_79', vendor: 'MARKER_VENDOR_79', notes: 'MARKER_NOTES_79', groupId: 'platform',
  }));
  ({ row } = await denied(app, response, {
    actor: 'agent', action: 'licenses', operation: 'create', targetId: null,
  }));
  assertClean(row, 'license');

  response = await app.call('articles', admin, {
    title: 'MARKER_TITLE_79', category: 'IT/テスト', body: 'MARKER_BODY_79',
    visibility: 'company', publication: 'publish', policyLinks: [{ id: MISSING_UUID, ordinal: 1 }],
  });
  ({ row } = await denied(app, response, {
    actor: 'admin', action: 'articles', operation: 'create', targetId: null,
  }));
  assertClean(row, 'article');

  response = await app.call('schedules', agent, scheduleBody({
    name: 'MARKER_NAME_79', title: 'MARKER_TITLE_79', description: 'MARKER_DESCRIPTION_79',
    groupId: 'platform',
  }));
  ({ row } = await denied(app, response, {
    actor: 'agent', action: 'schedules', operation: 'create', targetId: null,
    status: 403, code: 'FORBIDDEN', reason: 'FORBIDDEN',
  }));
  assertClean(row, 'schedule');

  // CSV with free text and a missing group name still never keeps the marker or name.
  const events = await app.countEvents();
  const operationsBeforeCsv = await app.countOperations();
  response = await app.call('assets/import/preview', agent, {
    csv: 'assetTag,name,groupId,notes\n'
      + 'MARKER_CSV_79,MARKER_NAME_79,MARKER_MISSING_GROUP_79,MARKER_NOTES_79\n',
    hasHeader: true,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).rows[0].action, 'invalid');
  assert.equal(await app.countEvents(), events + 1);
  row = await app.lastEvent();
  assert.equal(row.reason_code, 'TARGET_NOT_ALLOWED');
  assertClean(row, 'asset csv');
  assert.equal(JSON.stringify(row).includes('MARKER_MISSING_GROUP_79'), false);
  assert.equal(await app.countRows('assets'), 0);
  assert.equal(await app.countOperations(), operationsBeforeCsv);
});

test('audit write failure keeps the denial response and business data unchanged', async (t) => {
  const app = await launch(t);
  const { agent, admin } = app.cookies;
  const license = (await app.api('agent', `licenses/${ADOBE}`)).license;
  const licenseUpdateBody = {
    version: license.version, name: license.name, vendor: license.vendor, groupId: 'platform',
    seats: license.seats, costPerSeat: license.costPerSeat, billing: license.billing,
    renewsOn: license.renewsOn, notes: license.notes, active: true,
  };
  await app.db.prepare(`CREATE TRIGGER test_block_access_audit BEFORE INSERT ON access_events
    BEGIN SELECT RAISE(ABORT, 'AUDIT_WRITE_BLOCKED'); END`).run();
  const eventsBefore = await app.countEvents();
  const operationsBefore = await app.countOperations();
  const counts = {
    replies: await app.countRows('replies'),
    reply_templates: await app.countRows('reply_templates'),
    outages: await app.countRows('outages'),
    articles: await app.countRows('articles'),
    article_drafts: await app.countRows('article_drafts'),
    ticket_schedules: await app.countRows('ticket_schedules'),
    assets: await app.countRows('assets'),
  };
  const licenseBefore = await app.db.prepare('SELECT * FROM saas_licenses WHERE id = ?').bind(ADOBE).first();

  const cases = [
    {
      run: () => app.call(`tickets/${HELP_TICKET}/replies`, agent, {
        body: 'x', visibility: 'public', templateId: MISSING_UUID,
      }),
      status: 400, code: 'INVALID_INPUT', message: 'この定型返信は使用できません。',
    },
    {
      run: () => app.call('reply-templates', agent, {
        scope: 'personal', title: 'x', body: 'y', articleId: DEPT_ARTICLE, articleVersion: 1,
      }),
      status: 400, code: 'INVALID_INPUT', message: '引用する記事版が見つからないか、閲覧できません。',
    },
    {
      run: () => app.call('outages', agent, outageBody({ groupId: 'platform' })),
      status: 400, code: 'INVALID_INPUT',
      message: '担当グループは、有効で自分が所属するグループから選んでください。',
    },
    {
      run: () => app.call(`licenses/${ADOBE}`, agent, licenseUpdateBody, 'PATCH'),
      status: 400, code: 'INVALID_INPUT',
      message: '担当グループは、有効で自分が所属するグループから選んでください。',
    },
    {
      run: () => app.call('articles', admin, {
        title: 'x', category: 'IT/テスト', body: 'y', visibility: 'company', publication: 'publish',
        policyLinks: [{ id: MISSING_UUID, ordinal: 1 }],
      }),
      status: 400, code: 'INVALID_INPUT', message: '現行の参照可能な条文を選び直してください。',
    },
    {
      run: () => app.call('desk/article-drafts', agent, {
        title: 'x', category: 'IT/テスト', body: 'y', visibility: 'company',
        policyLinks: [{ id: MISSING_UUID, ordinal: 1 }],
      }),
      status: 400, code: 'INVALID_INPUT', message: '現行の参照可能な条文を選び直してください。',
    },
    {
      run: () => app.call('schedules', agent, scheduleBody({ groupId: 'platform' })),
      status: 403, code: 'FORBIDDEN', message: 'この操作を実行できません。',
    },
    {
      run: () => app.call('assets/import/preview', agent, {
        csv: 'CSV-BLOCK-79,Blocked\n', hasHeader: false, defaultGroupId: 'platform',
      }),
      status: 400, code: 'INVALID_INPUT', message: '既定の担当グループを確認してください。',
    },
    {
      run: () => app.call('assets/import', agent, {
        csv: 'assetTag,name,groupId\nCSV-BLOCK-79,Blocked,platform\n', hasHeader: true,
      }),
      status: 400, code: 'INVALID_INPUT',
      message: '取り込める行がありません。プレビューで不正な行を修正してください。',
    },
  ];
  for (const entry of cases) {
    const response = await entry.run();
    const body = await response.json();
    assert.equal(response.status, entry.status, JSON.stringify(body));
    assert.equal(body.code, entry.code);
    assert.equal(body.message, entry.message);
    assert.ok(body.correlationId);
  }

  // A partial preview still returns its normal 200 response when the audit insert fails.
  const preview = await app.call('assets/import/preview', agent, {
    csv: 'assetTag,name,groupId\nCSV-BLOCK-PREVIEW-79,Blocked,platform\n', hasHeader: true,
  });
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).rows[0].action, 'invalid');

  assert.equal(await app.countEvents(), eventsBefore);
  assert.equal(await app.countOperations(), operationsBefore);
  for (const [table, count] of Object.entries(counts)) {
    assert.equal(await app.countRows(table), count, table);
  }
  assert.deepEqual(await app.db.prepare('SELECT * FROM saas_licenses WHERE id = ?').bind(ADOBE).first(), licenseBefore);
});

test('missing, malformed and out-of-choice input is not recorded as a denied target', async (t) => {
  const app = await launch(t);
  const { agent, admin } = app.cookies;
  const eventsBefore = await app.countEvents();

  const cases = [
    { status: 400, run: () => app.call(`tickets/${HELP_TICKET}/replies`, agent, { visibility: 'public' }) },
    { status: 400, run: () => app.call(`tickets/${HELP_TICKET}/replies`, agent, {
      body: 'x', visibility: 'public', articleId: COMPANY_ARTICLE,
    }) },
    { status: 400, run: () => app.call('reply-templates', agent, { scope: 'personal', body: 'x' }) },
    { status: 400, run: () => app.call('reply-templates', agent, {
      scope: 'not-a-scope', title: 'x', body: 'y',
    }) },
    { status: 400, run: () => app.call('outages', agent, outageBody({ category: 'not-a-category' })) },
    { status: 400, run: () => app.call('outages', agent, outageBody({ title: '' })) },
    { status: 400, run: () => app.call('licenses', agent, licenseBody({ billing: 'weekly' })) },
    { status: 400, run: () => app.call('articles', admin, {
      title: 'x', category: 'IT/テスト', body: 'y', visibility: 'company', publication: 'publish',
      policyLinks: [{ id: MISSING_UUID, ordinal: 1 }, { id: MISSING_UUID, ordinal: 1 }],
    }) },
    { status: 400, run: () => app.call('schedules', agent, scheduleBody({ time: '25:00' })) },
    { status: 200, run: () => app.call('assets/import/preview', agent, {
      csv: 'assetTag,name,groupId\n,Missing name,helpdesk\nBAD TAG,X,helpdesk\n', hasHeader: true,
    }) },
    { status: 400, run: () => app.call('assets/import', agent, {
      csv: 'assetTag,name,groupId\n,Missing name,helpdesk\nBAD TAG,X,helpdesk\n', hasHeader: true,
    }) },
  ];
  for (const entry of cases) {
    const response = await entry.run();
    assert.equal(response.status, entry.status, await response.clone().text());
    assert.equal(response.status < 300 || (await response.json()).code === 'INVALID_INPUT', true);
  }
  assert.equal(await app.countEvents(), eventsBefore);
});

function documentedOperations(markdown) {
  const heading = '## 入力の誤りと同じ応答で断る操作';
  const start = markdown.indexOf(heading);
  assert.ok(start >= 0, 'documented section exists');
  const rest = markdown.slice(start + heading.length);
  const next = rest.indexOf('\n## ');
  const section = next >= 0 ? rest.slice(0, next) : rest;
  const keys = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 2) continue;
    if (!/^(GET|POST|PUT|PATCH|DELETE)$/.test(cells[0]) || !cells[1].startsWith('/api/v1/')) continue;
    keys.push(`${cells[0]} ${cells[1]}`);
  }
  return [...new Set(keys)].sort();
}

test('documented denied target operations match the exercised operations', async () => {
  const markdown = await readFile(new URL('../docs/denied-request-targets.md', import.meta.url), 'utf8');
  const documented = documentedOperations(markdown);
  const expected = OPERATIONS.map(([method, path]) => `${method} ${path}`).sort();
  assert.deepEqual(documented, expected);
  assert.deepEqual([...testedOperations].sort(), expected);
});
