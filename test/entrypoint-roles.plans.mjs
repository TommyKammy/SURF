import { randomUUID } from 'node:crypto';
import { KEYS, digestOf, requestViaHttp, sha256 } from './entrypoint-roles.support.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';

// Fixture time policy: random choices are replaced by fixed counters/free
// windows and monthly reports pick unused months in a fixed order. Clock-based
// timestamps remain only for row metadata and flows whose contract compares
// against the current time (planned change times, review day, conflict range).

// Static value used by overrides; the asset fixture ID is fixed in both worlds.
const ASSET_ID = 'daea0000-0000-4000-8000-000000000001';
const DRAFT_ANSWERS = Object.freeze({
  subject: '佐藤 美咲', phone: '000-1111', device: 'model-B',
  start: '2029-01-03', delivery: '手渡し',
});
const INVENTORY_COLUMNS = [
  '棚卸ID', '資産ID', '行版', '開始時使用者', '開始時部署', '開始時場所', '開始時管理先',
  '使用者', '部署', '場所', '管理先', '状態', '機器種別', '製品名・型番', 'シリアル',
  '照合', '確認記録', '実査結果', '実査メモ',
];
const CLOSED_INCIDENT = 'open';

function replaceOnce(path, name, value) {
  const token = `{${name}}`;
  const at = path.indexOf(token);
  if (at < 0) return path;
  return path.slice(0, at) + value + path.slice(at + token.length);
}

export function concretePath(world, entry) {
  const ids = world.ids;
  let path = entry.path;
  const p = path;
  if (p.startsWith('/api/v1/tickets/') && p.includes('/attachments/{uuid}/')) {
    path = replaceOnce(path, 'uuid', ids.ticket);
    path = replaceOnce(path, 'uuid', ids.ticketAttachment);
  } else if (p.startsWith('/api/v1/requests/') && p.includes('/attachments/{uuid}/')) {
    path = replaceOnce(path, 'uuid', ids.request);
    path = replaceOnce(path, 'uuid', ids.requestAttachment);
  } else if (p.startsWith('/api/v1/tickets/')) {
    path = replaceOnce(path, 'uuid', ids.ticket);
    path = replaceOnce(path, 'anyId', ids.ticket);
  } else if (p.startsWith('/api/v1/requests/')) {
    path = replaceOnce(path, 'uuid', ids.request);
  } else if (p.startsWith('/api/v1/assets/') && p.includes('/contracts/{uuid}')) {
    path = replaceOnce(path, 'uuid', ids.asset);
    path = replaceOnce(path, 'uuid', ids.contract);
  } else if (p.startsWith('/api/v1/assets/')) {
    path = replaceOnce(path, 'uuid', ids.asset);
  } else if (p.startsWith('/api/v1/articles/')) {
    path = replaceOnce(path, 'uuid', ids.article);
  } else if (p.startsWith('/api/v1/desk/article-drafts/')) {
    path = replaceOnce(path, 'uuid', ids.articleDraft);
  } else if (p.startsWith('/api/v1/desk/article-reviews/')) {
    path = replaceOnce(path, 'uuid', ids.articleDraft);
  } else if (p.startsWith('/api/v1/desk/articles/')) {
    path = replaceOnce(path, 'anyId', ids.article);
    path = replaceOnce(path, 'anyId', '1');
  } else if (p.startsWith('/api/v1/changes/')) {
    path = replaceOnce(path, 'uuid', ids.change);
  } else if (p.startsWith('/api/v1/work-jobs/')) {
    path = replaceOnce(path, 'uuid', ids.workJob);
    path = replaceOnce(path, 'anyId', ids.workJob);
  } else if (p.startsWith('/api/v1/deliveries/events/')) {
    path = replaceOnce(path, 'eventId', ids.eventId);
  } else if (p.startsWith('/api/v1/deliveries/')) {
    path = replaceOnce(path, 'uuid', ids.delivery);
  } else if (p.startsWith('/api/v1/support-proposals/')) {
    path = replaceOnce(path, 'safeId', 'support:' + ids.ticket);
  } else if (p.startsWith('/api/v1/policies/') && p.includes('/clauses/')) {
    path = replaceOnce(path, 'uuid', ids.policy);
    path = replaceOnce(path, 'clause', '1');
  } else if (p.startsWith('/api/v1/policies/')) {
    path = replaceOnce(path, 'uuid', ids.policy);
  } else if (p.startsWith('/api/v1/governance/reviews/')) {
    path = replaceOnce(path, 'uuid', ids.review);
  } else if (p.startsWith('/api/v1/governance/auditors/')) {
    path = replaceOnce(path, 'anyId', 'revoke-target');
  } else if (p.startsWith('/api/v1/catalog-designer/')) {
    path = replaceOnce(path, 'item', 'onboarding');
    path = replaceOnce(path, 'number', '1');
  } else if (p.startsWith('/api/v1/fulfillment-templates/')) {
    path = replaceOnce(path, 'item', 'onboarding');
  } else if (p.startsWith('/api/v1/licenses/') && p.includes('/seats/{uuid36}/release')) {
    path = replaceOnce(path, 'uuid36', ids.license);
    path = replaceOnce(path, 'uuid36', ids.seat);
  } else if (p.startsWith('/api/v1/licenses/')) {
    path = replaceOnce(path, 'uuid36', ids.license);
  } else if (p.startsWith('/api/v1/outages/') && p.includes('/tickets/{uuid36}/unlink')) {
    path = replaceOnce(path, 'uuid36', ids.outage);
    path = replaceOnce(path, 'uuid36', ids.ticket);
  } else if (p.startsWith('/api/v1/outages/')) {
    path = replaceOnce(path, 'uuid36', ids.outage);
  } else if (p.startsWith('/api/v1/schedules/')) {
    path = replaceOnce(path, 'uuid', ids.schedule);
    path = replaceOnce(path, 'anyId', ids.schedule);
  } else if (p.startsWith('/api/v1/absences/')) {
    path = replaceOnce(path, 'uuid', ids.absence);
    path = replaceOnce(path, 'anyId', ids.absence);
  } else if (p.startsWith('/api/v1/oncall/')) {
    path = replaceOnce(path, 'directory', 'helpdesk');
  } else if (p.startsWith('/api/v1/users/')) {
    path = replaceOnce(path, 'directory', 'agent');
  } else if (p.startsWith('/api/v1/groups/')) {
    path = replaceOnce(path, 'directory', 'helpdesk');
  } else if (p.startsWith('/api/v1/departments/')) {
    path = replaceOnce(path, 'directory', 'dept-hq');
  } else if (p.startsWith('/api/v1/reply-templates/')) {
    path = replaceOnce(path, 'uuid36', ids.replyTemplate);
  } else if (p.startsWith('/api/v1/sla/policies/')) {
    path = replaceOnce(path, 'slaPolicy', '1');
  } else if (p.startsWith('/api/v1/sla/routes/')) {
    path = replaceOnce(path, 'category', 'network');
  } else if (p.startsWith('/api/v1/incident-proposals/')) {
    path = replaceOnce(path, 'uuid', ids.proposal);
  } else if (p.startsWith('/api/v1/request-drafts/')) {
    path = replaceOnce(path, 'uuid', ids.requestDraft);
  } else if (p.startsWith('/api/v1/integrations/jobs/')) {
    path = replaceOnce(path, 'uuid', ids.integrationJob);
  } else if (p.startsWith('/api/v1/integrations/tests/')) {
    path = replaceOnce(path, 'source', 'okta');
  } else if (p.startsWith('/api/v1/integrations/scim/')) {
    path = replaceOnce(path, 'source', 'okta');
  } else if (p.startsWith('/api/v1/integrations/deliveries/')) {
    path = replaceOnce(path, 'uuid', ids.delivery);
  } else if (p.startsWith('/api/v1/integrations/') && p.includes('{chatSource}')) {
    path = replaceOnce(path, 'chatSource', 'slack');
  } else if (p.startsWith('/api/v1/external/incidents/')) {
    path = replaceOnce(path, 'uuid', ids.ticket);
  } else if (p.startsWith('/api/v1/external/requests/') && p !== '/api/v1/external/requests') {
    path = replaceOnce(path, 'uuid', ids.request);
  } else if (p.startsWith('/api/v1/external/incident-proposals/')) {
    path = replaceOnce(path, 'uuid', ids.proposal);
  } else if (p.startsWith('/api/v1/external/catalog-items/')) {
    path = replaceOnce(path, 'item', 'trial-laptop');
  } else if (p.startsWith('/api/v1/external/request-drafts/')) {
    path = replaceOnce(path, 'uuid', ids.requestDraft);
  } else if (p.startsWith('/api/v1/scim/v2/')) {
    path = replaceOnce(path, 'scim', 'agent');
    path = replaceOnce(path, 'scimRest', 'User');
  } else if (p.startsWith('/api/v1/external/')) {
    // no placeholder for these paths
  } else if (p === '/{staticFile}') {
    path = '/app.js';
  } else if (p.startsWith('/policy-ocr/')) {
    path = replaceOnce(path, 'rest', 'x');
  } else if (p.startsWith('/company/')) {
    path = replaceOnce(path, 'company', 'alpha');
  }
  if (path.includes('{')) {
    // Last-resort concrete values for any remaining placeholder.
    const values = {
      uuid: ids.genericUuid, directory: 'agent', item: 'onboarding', source: 'okta',
      chatSource: 'slack', category: 'network', clause: '1', slaPolicy: '1',
      uuid36: ids.genericUuid, number: '1', anyId: ids.genericUuid, company: 'alpha',
      safeId: 'support:' + ids.ticket, eventId: ids.eventId, scim: 'agent',
      scimRest: 'User', rest: 'x', staticFile: 'app.js',
    };
    path = path.replace(/\{([A-Za-z0-9]+)\}/g, (whole, name) => {
      if (!(name in values)) throw new Error(`missing sample for ${whole}`);
      return values[name];
    });
  }
  return path;
}

const json = (body) => ({ body });

async function apiJson(world, person, method, path, body, app = 'company', headers = {}) {
  const response = await world.api(person, method, path, { body, app, headers });
  let data = null;
  try { data = JSON.parse(response.text); } catch { /* not JSON */ }
  return { status: response.status, data, text: response.text };
}

async function dbFirst(world, sql, ...args) {
  return world.companyApp.db.prepare(sql).bind(...args).first();
}

async function dbAll(world, sql, ...args) {
  return (await world.companyApp.db.prepare(sql).bind(...args).all()).results;
}

async function freshRequestDraft(world, answers = { device: 'model-A', delivery: '手渡し' }) {
  const created = await apiJson(world, null, 'POST', '/api/v1/external/request-drafts', {
    externalRef: 'role-' + randomUUID(), itemId: 'trial-laptop', revision: 1, recipientRef: 'r-001', answers,
  }, 'company', { authorization: 'Bearer ' + KEYS.external });
  if (created.status !== 201) throw new Error(`fresh draft: ${created.status} ${created.text}`);
  return created.data.id;
}

async function freshProposal(world) {
  const created = await apiJson(world, null, 'POST', '/api/v1/external/incident-proposals', {
    externalRef: 'role-' + randomUUID(), title: 'role proposal', description: 'role proposal detail',
    impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
  });
  // The external client credential is added by the caller; this helper is
  // replaced below with a direct request carrying the fixture key.
  return created;
}

async function freshProposalWithKey(world) {
  const response = await requestViaHttp(world.companyOrigin, 'POST', '/api/v1/external/incident-proposals', {
    authorization: 'Bearer ' + KEYS.external, 'content-type': 'application/json',
    'idempotency-key': randomUUID(),
  }, JSON.stringify({
    externalRef: 'role-' + randomUUID(), title: 'role proposal', description: 'role proposal detail',
    impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
  }), world.keepAlive);
  if (response.status !== 201) throw new Error(`fresh proposal: ${response.status} ${response.text}`);
  return JSON.parse(response.text).id;
}

export async function freshTicket(world, {
  requester = 'requester', group = 'helpdesk', assignee = 'agent', status = 'open',
  category = 'other', kind = 'incident', version = 1, title = 'fixture ticket',
  incident = false, resolved = false, impact = 2, urgency = 2,
} = {}) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,kind,resolved_at,version)
      VALUES (?,?,?,?,?,?,?,?,?,?,'',?,?,?,?,?)`).bind(
      id, requester, title, 'fixture', category, impact, urgency, status, group, assignee, now, now, kind,
      resolved ? now : null, version),
    ...(incident ? [world.companyApp.db.prepare(
      `INSERT OR IGNORE INTO surf_incidents(ticket_id,state,since,matrix,impact,urgency) VALUES (?, 'open', ?, '{}', 2, 2)`,
    ).bind(id, now)] : []),
  ]);
  return id;
}

export async function freshAsset(world, group = 'helpdesk') {
  const tag = 'ROLE-' + randomUUID().slice(0, 8);
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/assets', {
    assetTag: tag, name: 'role fixture asset', category: 'device', status: 'in_stock', groupId: group,
  });
  if (created.status !== 201) throw new Error(`fresh asset: ${created.status} ${created.text}`);
  return created.data.targetId ?? created.data.id;
}

async function freshChange(world, targetState = 'draft', options = {}) {
  const assetId = options.assetId ?? await freshAsset(world);
  const now = Date.now();
  const created = await apiJson(world, 'agent', 'POST', '/api/v1/changes', {
    title: 'role change ' + randomUUID(), purpose: 'fixture', impact: 'fixture', risk: 'low',
    implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
    plannedStart: new Date(now - 3_600_000).toISOString(),
    plannedEnd: new Date(now + 2 * 86_400_000).toISOString(),
    ticketId: world.ids.ticket, assetIds: [assetId],
    ownerId: 'agent', approverId: options.approverId ?? 'admin',
    reviewerId: options.reviewerId ?? 'service-owner', reason: 'fixture ' + randomUUID(),
  });
  if (created.status !== 201) throw new Error(`fresh change create: ${created.status} ${created.text}`);
  const id = created.data.targetId;
  const row = async () => dbFirst(world, 'SELECT version,state,current_approval_id,snapshot_hash FROM changes WHERE id=?', id);
  if (targetState === 'draft') return { id, approvalId: null, snapshotHash: null, version: 1 };
  let current = await row();
  const submit = await apiJson(world, 'agent', 'POST', `/api/v1/changes/${id}/submit`, { version: current.version });
  if (submit.status !== 200) throw new Error(`fresh change submit: ${submit.status} ${submit.text}`);
  if (targetState === 'review') {
    current = await row();
    return { id, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash, version: current.version };
  }
  current = await row();
  let decision = await apiJson(world, options.approverId ?? 'admin', 'POST', `/api/v1/changes/${id}/decision`, {
    version: current.version, decision: 'approve', reason: '',
    approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash,
  });
  if (decision.status !== 200) throw new Error(`fresh change decision: ${decision.status} ${decision.text}`);
  if (targetState === 'approved') {
    current = await row();
    return { id, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash, version: current.version };
  }
  current = await row();
  const schedule = await apiJson(world, 'agent', 'POST', `/api/v1/changes/${id}/schedule`, {
    version: current.version, approvalId: current.current_approval_id,
    snapshotHash: current.snapshot_hash, conflictIds: [],
  });
  if (schedule.status !== 200) throw new Error(`fresh change schedule: ${schedule.status} ${schedule.text}`);
  if (targetState === 'scheduled') {
    current = await row();
    return { id, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash, version: current.version };
  }
  current = await row();
  const start = await apiJson(world, 'agent', 'POST', `/api/v1/changes/${id}/start`, {
    version: current.version, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash,
  });
  if (start.status !== 200) throw new Error(`fresh change start: ${start.status} ${start.text}`);
  if (targetState === 'in_progress') {
    current = await row();
    return { id, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash, version: current.version };
  }
  current = await row();
  const result = await apiJson(world, 'agent', 'POST', `/api/v1/changes/${id}/result`, {
    version: current.version, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash,
    outcome: 'completed', summary: 'fixture result', testResults: 'ok', backoutSummary: '', externalChanges: 0,
  });
  if (result.status !== 200) throw new Error(`fresh change result: ${result.status} ${result.text}`);
  current = await row();
  return { id, approvalId: current.current_approval_id, snapshotHash: current.snapshot_hash, version: current.version };
}

const fixtureCache = new WeakMap();
function cacheFor(world) {
  let cache = fixtureCache.get(world);
  if (!cache) {
    cache = new Map();
    fixtureCache.set(world, cache);
  }
  return cache;
}

async function cachedFreshChange(world, targetState = 'draft', options = {}) {
  const key = `change:${targetState}:${options.approverId ?? ''}:${options.reviewerId ?? ''}`;
  const cache = cacheFor(world);
  if (!cache.has(key)) cache.set(key, await freshChange(world, targetState, options));
  return cache.get(key);
}

async function cachedFreshMergePair(world) {
  const cache = cacheFor(world);
  const key = 'merge-pair';
  if (!cache.has(key)) {
    const source = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    const target = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    cache.set(key, { source, target });
  }
  return cache.get(key);
}

async function freshActiveDelegation(world, delegator = 'agent') {
  const delegateId = delegator === 'admin' ? 'agent' : 'admin';
  const window = await freeDelegationWindow(world, world.userIds[delegator] ?? delegator);
  const created = await apiJson(world, delegator, 'POST', '/api/v1/approval-delegations', {
    delegateId, ...window, reason: 'fixture',
  });
  if (created.status !== 201) throw new Error(`fresh delegation: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshReviewedProposal(world, actor = 'agent') {
  const id = await freshProposalWithKey(world);
  const reviewed = await apiJson(world, actor, 'POST', `/api/v1/incident-proposals/${id}/review`, { version: 1 });
  if (reviewed.status !== 200) throw new Error(`proposal review: ${reviewed.status} ${reviewed.text}`);
  return { id, version: reviewed.data.version ?? 1, reviewId: reviewed.data.reviewId };
}

async function freshArticleDraft(world, actor = 'agent', submitted = false) {
  const created = await apiJson(world, actor, 'POST', '/api/v1/desk/article-drafts', {
    title: 'fixture draft ' + randomUUID().slice(0, 8), category: 'IT', body: 'fixture body',
    visibility: 'company', policyLinks: [],
  });
  if (created.status !== 201) throw new Error(`fresh article draft: ${created.status} ${created.text}`);
  const id = created.data.targetId ?? created.data.draft?.id ?? created.data.id;
  if (!submitted) return { id, version: 1 };
  const submittedResult = await apiJson(world, actor, 'POST', `/api/v1/desk/article-drafts/${id}/submit`, {
    version: 1, reviewerId: 'admin', note: '',
  });
  if (submittedResult.status !== 200) throw new Error(`fresh review submit: ${submittedResult.status} ${submittedResult.text}`);
  return { id, version: submittedResult.data.draft?.version ?? 2 };
}

async function freshWorkJob(world, state = 'pending_approval', createdBy = 'admin') {
  const id = randomUUID();
  const now = new Date().toISOString();
  const resultEvent = randomUUID();
  await world.companyApp.db.prepare(`INSERT INTO delivery_work_jobs
    (id,ticket_id,kind,summary,payload,request_hash,state,created_by,approved_by,approved_at,attempts,max_attempts,
     next_attempt_at,result_event_id,last_error,version,created_at,updated_at)
    VALUES (?,?,'local_notice',?, '{}',?,?,?,?,?,0,3,?,?,?,?,?,?)`).bind(
    id, world.ids.ticket, 'fixture job ' + randomUUID(), randomUUID(), state, createdBy,
    state === 'pending_approval' ? null : 'agent',
    state === 'pending_approval' ? null : now,
    now, resultEvent, state === 'retry' ? 'fixture error' : null,
    state === 'pending_approval' ? 1 : 2, now, now,
  ).run();
  return id;
}

async function freshOutage(world, group = 'helpdesk') {
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/outages', {
    title: 'fixture outage ' + randomUUID(), symptoms: 'symptoms', workaround: '', published: true,
    groupId: group, category: 'network',
  });
  if (created.status !== 201) throw new Error(`fresh outage: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshSchedule(world, group = 'helpdesk') {
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/schedules', {
    name: 'fixture schedule ' + randomUUID(), kind: 'recurring', title: 'fixture', description: '',
    category: 'other', ticketKind: 'request', impact: 2, urgency: 2, groupId: group,
    active: true, frequency: 'daily', every: 1, time: '09:00', startsOn: '2026-01-01',
    skipIfOpen: true, source: 'manual', leadDays: 1,
  });
  if (created.status !== 201) throw new Error(`fresh schedule: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshAbsence(world, userId = 'agent', standInId = 'platform-agent') {
  const window = await freeAbsenceWindow(world, userId, standInId);
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/absences', {
    userId, standInId, ...window, reason: 'fixture', handover: false,
  });
  if (created.status !== 201) throw new Error(`fresh absence: ${created.status} ${created.text}`);
  return created.data.targetId;
}

export async function freshPolicyDraft(world, { reviewer = 'agent', code = null } = {}) {
  const bodyText = '第11条（返納場所）\nビデオカメラの返納場所は映像室とする。';
  const bytes = Buffer.from(bodyText);
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/policies', {
    code: code ?? 'ROLE-' + randomUUID().slice(0, 8), edition: '第1版', title: '役割試験規程', owner: '総務',
    effective: '2026-01-01', classification: 'internal', audience: 'company',
    reviewer, ai: true, external: false, reply: true,
    filename: 'reg.txt', bytes: bytes.toString('base64'),
  });
  if (created.status !== 200) throw new Error(`fresh policy: ${created.status} ${created.text}`);
  return { id: created.data.targetId, body: bodyText, bytes };
}

async function freshSeedOperation(world, actor, action, target) {
  const eventId = randomUUID();
  const now = new Date().toISOString();
  await world.companyApp.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    eventId, actor, randomUUID(), action, target, 'a'.repeat(64), '{}', randomUUID(), now).run();
  return eventId;
}

async function ensureFixtureTemplate(world, itemId, category = 'other') {
  const now = new Date().toISOString();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT OR IGNORE INTO catalog_revisions
      (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision)
      VALUES (?,1,'fixture item','fixture item','[]',?,'helpdesk',1)`).bind(itemId, category),
    world.companyApp.db.prepare(`INSERT OR IGNORE INTO catalog_items(item_id,current_revision) VALUES (?,1)`).bind(itemId),
    world.companyApp.db.prepare(`INSERT OR IGNORE INTO fulfillment_templates
      (item_id,revision,template_json,created_by,created_at)
      VALUES (?,1,'{"subjectField":null,"tasks":[]}',NULL,?)`).bind(itemId, now),
  ]);
}

async function freshCatalogRequest(world, itemId, ticketId) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await world.companyApp.db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
    VALUES (?,?,1,'requester','manager','service-owner',1,1,'approved',?,?,?)`).bind(
    id, itemId, ticketId, now, now).run();
  return id;
}

async function freshLoanFixture(world, who) {
  await ensureFixtureTemplate(world, 'trial-laptop', 'other');
  const parent = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', category: 'device', version: 1,
  });
  const createdAsset = await apiJson(world, 'admin', 'POST', '/api/v1/assets', {
    assetTag: 'LOAN-' + randomUUID().slice(0, 8), name: 'fixture loan asset', category: 'device',
    status: 'in_stock', groupId: 'helpdesk', location: 'fixture store',
    equipment: { kind: 'pc', product: 'Fixture PC', department: 'IT' },
  });
  if (createdAsset.status !== 201) throw new Error(`loan asset: ${createdAsset.status} ${createdAsset.text}`);
  const assetId = createdAsset.data.targetId ?? createdAsset.data.id;
  const asset = await dbFirst(world, 'SELECT id,asset_tag,version FROM assets WHERE id=?', assetId);
  const requestId = await freshCatalogRequest(world, 'trial-laptop', parent);
  const taskTicket = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', version: 1,
  });
  const now = new Date().toISOString();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,title,
       due_on,check_kind,subject_user_id,created_at)
      VALUES (?,?,?,'trial-laptop',1,'handoff',0,'handoff','2030-01-01','none',NULL,?)`).bind(
      taskTicket, parent, requestId, now),
  ]);
  const event = await freshSeedOperation(world, 'admin', 'fixture.equipment', parent);
  const shipped = who === 'owner';
  await world.companyApp.db.prepare(`INSERT INTO surf_loans
    (parent,request_id,kind,task,method,asset_id,state,version,last_event,updated_at)
    VALUES (?,?,'pc',?,'発送',?,?,1,?,?)`).bind(
    parent, requestId, taskTicket, shipped ? asset.id : null, shipped ? 'shipped' : 'waiting', event, now).run();
  return { parent, asset };
}

async function freshReviewPolicy(world, assignee) {
  const fresh = await freshPolicyDraft(world, { code: 'REV-' + randomUUID().slice(0, 8) });
  const approved = await apiJson(world, 'agent', 'POST', `/api/v1/policies/${fresh.id}/decision`, {
    outcome: 'approved', reason: '', sha256: sha256(fresh.bytes), bodySha256: sha256(fresh.body),
  });
  if (approved.status !== 200) throw new Error(`review policy approve: ${approved.status} ${approved.text}`);
  const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  if (assignee) {
    const assigned = await apiJson(world, 'admin', 'POST', '/api/v1/policies/reviews', {
      id: fresh.id, seq: 0, today: day, action: 'request', assignee, note: 'fixture review assignment',
    });
    if (assigned.status !== 200) throw new Error(`review assign: ${assigned.status} ${assigned.text}`);
  }
  return { id: fresh.id, day, seq: assignee ? 1 : 0 };
}

async function freshDeviceFixture(world) {
  await ensureFixtureTemplate(world, 'trial-custom-app', 'other');
  const now = new Date().toISOString();
  const parent = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', category: 'software', version: 1,
  });
  const deploy = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', category: 'software', version: 1,
  });
  const check = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', category: 'software', version: 1,
  });
  const requestId = await freshCatalogRequest(world, 'trial-custom-app', parent);
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,title,
       due_on,check_kind,subject_user_id,created_at)
      VALUES (?,?,?,'trial-custom-app',1,'deploy',0,'deploy','2030-01-01','none',NULL,?)`).bind(
      deploy, parent, requestId, now),
    world.companyApp.db.prepare(`INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,title,
       due_on,check_kind,subject_user_id,created_at)
      VALUES (?,?,?,'trial-custom-app',1,'verify',1,'verify','2030-01-01','none',NULL,?)`).bind(
      check, parent, requestId, now),
  ]);
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const tag = 'DEV-' + suffix;
  const serial = 'SYNTH-' + suffix;
  const appName = 'Fixture App ' + suffix;
  const assetId = randomUUID();
  const deviceId = randomUUID();
  const appId = randomUUID();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO assets
      (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,version,created_at,updated_at)
      VALUES (?,?,?,'device','in_use','helpdesk','requester',?,'fixture',1,?,?)`).bind(
      assetId, tag, appName, serial, now, now),
    world.companyApp.db.prepare(`INSERT INTO surf_mock_devices
      (device_id,asset_tag,serial,user_id,os,managed) VALUES (?,?,?,'requester','Windows 11',1)`).bind(
      deviceId, tag, serial),
    world.companyApp.db.prepare(`INSERT INTO surf_mock_apps(app_id,name,enabled) VALUES (?,?,1)`).bind(
      appId, appName),
    world.companyApp.db.prepare(`INSERT INTO surf_device_jobs
      (parent,request_id,deploy_task,check_task,asset_tag,app,binding,status,version,last_event)
      VALUES (?,?,?,?,?,?,NULL,'new',1,NULL)`).bind(
      parent, requestId, deploy, check, tag, appName),
  ]);
  return parent;
}

async function freshContractFixture(world) {
  const parent = await freshTicket(world, {
    requester: 'requester', group: 'platform', assignee: 'platform-agent', status: 'open', category: 'other', version: 1,
  });
  const requestId = await freshCatalogRequest(world, 'trial-laptop', parent);
  const now = new Date().toISOString();
  await world.companyApp.db.prepare(`INSERT INTO surf_contract_jobs
    (ticket_id,request_id,external_id,kind,status,result,version,updated_at)
    VALUES (?,?,?,'issue','ready','pending',1,?)`).bind(
    parent, requestId, 'role-contract-' + randomUUID(), now).run();
  return parent;
}

export async function freshAcceptFixture(world) {
  const ticketId = await freshTicket(world, {
    requester: 'requester', group: 'platform', assignee: 'platform-agent', status: 'open', version: 1,
  });
  const now = new Date().toISOString();
  const runId = await freshSeedOperation(world, 'requester', 'fixture.assist', ticketId);
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO ticket_assist_runs
      (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,decision,evidence,
       knowledge_consent,mode_version,intake_category,search_status,policy_consent,source_blocked)
      VALUES (?,?,1,'local','requester-followup-v1','[]','ready',?,?,'escalate','[]','[]',1,'other','empty',0,0)`).bind(
      runId, ticketId, now, now),
    world.companyApp.db.prepare(`INSERT INTO assist_routing_jobs
      (ticket_id,run_id,policy_version,consent,state,started_at,finished_at,decision,outcome,model,effort,evidence)
      VALUES (?,?,1,NULL,'transferred',NULL,?,NULL,NULL,'requester-followup-v1',NULL,NULL)`).bind(
      ticketId, runId, now),
    world.companyApp.db.prepare(`INSERT INTO assist_escalations
      (id,ticket_id,from_group_id,to_group_id,reason,created_at)
      VALUES (?,?,'helpdesk','platform','fixture transfer',?)`).bind(
      randomUUID(), ticketId, now),
  ]);
  return ticketId;
}

export async function freshFeedbackFixture(world) {
  const ticketId = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: null, status: 'open', impact: 1, urgency: 1, version: 1,
  });
  const now = new Date().toISOString();
  const runId = await freshSeedOperation(world, 'requester', 'fixture.assist', ticketId);
  await world.companyApp.db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,decision,draft,reason,
     evidence,knowledge_consent,mode_version,intake_category,search_status,policy_consent,source_blocked)
    VALUES (?,?,1,'local','local-staff-v5','[]','ready',?,?,'clarify','','','[]','[]',1,'other','empty',0,0)`).bind(
    runId, ticketId, now, now).run();
  return { ticketId, runId };
}

export async function freshPolicyQuestionFixture(world) {
  const fresh = await freshPolicyDraft(world, { code: 'PQ-' + randomUUID().slice(0, 8) });
  const approved = await apiJson(world, 'agent', 'POST', `/api/v1/policies/${fresh.id}/decision`, {
    outcome: 'approved', reason: '', sha256: sha256(fresh.bytes), bodySha256: sha256(fresh.body),
  });
  if (approved.status !== 200) throw new Error(`question policy approve: ${approved.status} ${approved.text}`);
  const catalogueRow = await dbFirst(world, `SELECT 'scope-v2:' || coalesce(group_concat(id,','),'') AS catalogue FROM (
    SELECT v.id FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id
    LEFT JOIN policy_withdrawals w ON w.code=v.code
    WHERE d.outcome='approved' AND w.code IS NULL
      AND v.effective<=date('now','+9 hours')
      AND (v.expires IS NULL OR v.expires>=date('now','+9 hours'))
      AND NOT EXISTS (SELECT 1 FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id
        WHERE n.code=v.code AND n.revision>v.revision AND nd.outcome='approved'
          AND n.effective<=date('now','+9 hours'))
      AND v.audience='company' AND v.classification='internal' AND v.allow_ai=1
    ORDER BY v.id)`);
  const ticketId = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: null, status: 'open', impact: 1, urgency: 1, version: 1,
  });
  const now = new Date().toISOString();
  const runId = await freshSeedOperation(world, 'requester', 'fixture.assist', ticketId);
  const token = randomUUID();
  const question = JSON.stringify({
    state: 'asking', topic: 'fixture topic', token, catalogue: catalogueRow.catalogue,
    id: fresh.id, ordinal: 1, sha: 'a'.repeat(64),
  });
  await world.companyApp.db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,decision,
     evidence,knowledge_consent,mode_version,intake_category,search_status,policy_question,policy_consent,source_blocked)
    VALUES (?,?,1,'local','local-extractive-v2','[]','ready',?,?,'escalate','[]','[]',1,'other','empty',?,0,0)`).bind(
    runId, ticketId, now, now, question).run();
  return { ticketId, token, answer: 'human' };
}

export async function freshCorrectionFixture(world) {
  const slug = randomUUID().slice(0, 8);
  const oldBody = '第11条（返納場所）\nビデオカメラの返納場所は映像室とする。';
  const newBody = '第11条（返納場所）\nビデオカメラの返納場所は放送室とする。';
  const publish = async (body, extra = {}) => {
    const bytes = Buffer.from(body);
    const created = await apiJson(world, 'admin', 'POST', '/api/v1/policies', {
      code: 'CORR-' + slug, edition: extra.edition ?? '1.0', title: '訂正試験規程', owner: '総務',
      effective: '2026-01-01', classification: 'internal', audience: 'company',
      reviewer: 'agent', ai: true, external: false, reply: true,
      filename: 'reg.txt', bytes: bytes.toString('base64'),
      ...(extra.previousId ? { previousId: extra.previousId } : {}),
    });
    if (created.status !== 200) throw new Error(`correction policy: ${created.status} ${created.text}`);
    const id = created.data.targetId;
    const decided = await apiJson(world, 'agent', 'POST', `/api/v1/policies/${id}/decision`, {
      outcome: 'approved', reason: '', sha256: sha256(bytes), bodySha256: sha256(body),
    });
    if (decided.status !== 200) throw new Error(`correction policy decision: ${decided.status} ${decided.text}`);
    return id;
  };
  const first = await publish(oldBody);
  await publish(newBody, { previousId: first, edition: '2.0' });
  const article = await apiJson(world, 'admin', 'POST', '/api/v1/articles', {
    title: '訂正試験記事 ' + slug, category: 'IT', body: oldBody,
    visibility: 'company', publication: 'publish', policyLinks: [],
  });
  if (article.status !== 201) throw new Error(`correction article: ${article.status} ${article.text}`);
  const articleId = article.data.targetId;
  const ticketId = await freshTicket(world, {
    requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open',
    version: 1, title: 'correction ticket ' + slug,
  });
  const now = new Date().toISOString();
  await world.companyApp.db.prepare(`INSERT OR IGNORE INTO users
    (id,issuer,subject,name,role,active,department)
    VALUES ('surf-assist','urn:surf:system','surf-assist','SURF Assist','requester',0,NULL)`).run();
  const runId = await freshSeedOperation(world, 'requester', 'fixture.assist', ticketId);
  await world.companyApp.db.prepare(`INSERT INTO ticket_assist_runs
    (id,ticket_id,ticket_version,provider,model,consent,state,created_at,finished_at,decision,
     evidence,knowledge_consent,mode_version,intake_category,search_status,policy_consent,source_blocked)
    VALUES (?,?,1,'local','local-staff-v5','[]','ready',?,?,'answer','[]','[]',1,'other','found',0,0)`).bind(
    runId, ticketId, now, now).run();
  const replyId = randomUUID();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO assist_reply_jobs
      (ticket_id,run_id,policy_version,provider,state,model,started_at,finished_at,article_id,article_version,reply_id)
      VALUES (?,?,1,'local','answered','local-extractive-v2',?,?,?,1,?)`).bind(
      ticketId, runId, now, now, articleId, replyId),
    world.companyApp.db.prepare(`INSERT INTO replies
      (id,ticket_id,author_id,visibility,body,created_at,article_id,article_version)
      VALUES (?,?,'surf-assist','public',?,?,?,1)`).bind(
      replyId, ticketId, oldBody, now, articleId),
  ]);
  const list = await apiJson(world, 'agent', 'GET', '/api/v1/policies/corrections');
  const item = list.data?.items?.find((entry) => entry.id === replyId);
  if (list.status !== 200 || !item) throw new Error(`correction fixture missing: ${list.status} ${list.text.slice(0, 160)}`);
  return { ticketId, replyId, token: item.token };
}

async function unusedMonth(world) {
  for (let year = 2000; year < 2100; year += 1) {
    for (let month = 1; month <= 12; month += 1) {
      const value = `${year}-${String(month).padStart(2, '0')}`;
      const exists = await dbFirst(world, 'SELECT 1 AS x FROM monthly_reports WHERE month=?', value);
      if (!exists) return value;
    }
  }
  throw new Error('no unused monthly report month');
}

async function freshDeliveryMessage(world, status = 'failed') {
  const eventId = 'fixture-event:' + randomUUID();
  const messageId = randomUUID();
  const now = new Date().toISOString();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO delivery_events
      (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?, 'requester','{}',?,?)`).bind(
      eventId, world.ids.ticket, 'fixture:' + eventId, now),
    world.companyApp.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?, 'email','requester','佐藤 美咲','requester@example.test','s','b','ticket',?,'label',?,?,1,?,?,?)`).bind(
      messageId, eventId, world.ids.ticket, 'fixture-msg:' + messageId, status, now, now, now),
  ]);
  return { eventId, messageId };
}

export const OVERRIDES = {
  'GET /api/v1/requests': { query: { mode: 'approval' } },
  'GET /api/v1/assets/renewals': { query: {} },
  'GET /api/v1/policies/search': { query: { q: '役割' } },
  'GET /api/v1/policies/reviews': { query: {} },
  'GET /api/v1/catalog-designer/{item}/diff': { query: { from: '1', to: '1' } },
  'GET /api/v1/reply-templates/{uuid36}/insert': { query: { ticketId: null, visibility: 'public' } },
  'GET /api/v1/asset-review/export': (world) => ({ query: { campaign: world.ids.campaign } }),
  'GET /api/v1/reports/reply-effect': { query: { replyId: 'invalid' } },
  'GET /api/v1/governance/external-returns': (world) => ({ query: { target: world.ids.genericUuid } }),
  'PUT /api/v1/governance/external-stops': async (world) => {
    const row = await dbFirst(world, `SELECT version,stopped FROM external_stops
      WHERE kind='email' AND target='' ORDER BY version DESC LIMIT 1`);
    return {
      body: {
        version: Number(row?.version ?? 0), kind: 'email', target: '',
        stopped: Number(row?.stopped ?? 0) !== 1,
      },
    };
  },
  'GET /api/v1/changes/conflicts': (world) => ({
    query: {
      from: new Date(Date.now() + 86_400_000).toISOString(),
      to: new Date(Date.now() + 172_800_000).toISOString(),
      assetIds: world.ids.asset,
    },
  }),
  'POST /api/v1/tickets/{uuid}/merge': (world) => ({
    body: {
      targetId: world.ids.ticket2,
      sourceVersion: 1, targetVersion: 1, reason: 'fixture',
    },
  }),
  'GET /api/v1/policies/{uuid}/original': (world) => ({ path: `/api/v1/policies/${world.ids.policyDraft}/original` }),
  'POST /api/v1/policies/{uuid}/decision': (world) => ({
    path: `/api/v1/policies/${world.ids.policyDraft}/decision`,
    body: {
      outcome: 'approved', reason: '',
      sha256: sha256(world.ids.policyDraftBytes),
      bodySha256: sha256(world.ids.policyDraftBody),
      expected: 'pending',
    },
  }),

  'POST /api/v1/local/login': json({ persona: 'requester' }),
  'POST /api/v1/case-viewers': json({ client: 'lookup-requester', action: 'issue' }),
  'POST /api/v1/request-drafts/{uuid}/discard': json({}),
  'POST /api/v1/request-drafts/{uuid}/review': json({
    revision: 1, answers: { device: 'model-A', delivery: '手渡し', subject: '佐藤 美咲' }, acknowledgeRevision: true,
  }),
  'POST /api/v1/request-drafts/{uuid}/submit': json({
    revision: 1, answers: { device: 'model-A', delivery: '手渡し', subject: '佐藤 美咲' }, reviewId: null,
  }),
  'POST /api/v1/asset-review/open': json({ title: 'fixture count' }),
  'POST /api/v1/asset-review/close': (world) => ({ body: { campaign: world.ids.campaign } }),
  'POST /api/v1/asset-review/check': (world) => ({
    body: { campaign: world.ids.campaign, asset: world.ids.asset, revision: 1, mode: 'confirm', note: '' },
  }),
  'POST /api/v1/asset-review/import': (world) => ({ body: { campaign: world.ids.campaign, csv: '' } }),
  'POST /api/v1/asset-review/propose': json({ tag: 'TAG-1', holder: 'requester', group: 'helpdesk', location: '東京' }),
  'POST /api/v1/asset-review/decide': json({ id: '1', mode: 'approve', reason: 'fixture' }),
  'POST /api/v1/asset-review/collect': json({}),
  'POST /api/v1/directory-sync/entra': json({ company: 'alpha', revision: 1, users: [], dryRun: true, preview: true }),
  'POST /api/v1/policies': json({}),
  'GET /api/v1/policies/impact': { query: {} },
  'POST /api/v1/policies/impact': json({ id: '00000000-0000-4000-8000-000000000001', token: 'a'.repeat(64) }),
  'GET /api/v1/policies/corrections': { query: {} },
  'POST /api/v1/policies/corrections': async (world, entry, who) => {
    if (['agent', 'admin', 'outsider'].includes(who)) {
      const fixture = await freshCorrectionFixture(world);
      return {
        path: '/api/v1/policies/corrections',
        body: {
          id: fixture.replyId, token: fixture.token, decision: 'skip',
          text: 'fixture skip reason', approved: true,
        },
      };
    }
    return {
      path: '/api/v1/policies/corrections',
      body: {
        id: world.ids.genericUuid, token: 'a'.repeat(64), decision: 'skip',
        text: 'fixture skip reason', approved: true,
      },
    };
  },
  'POST /api/v1/policies/reviews': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      const day = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
      return { body: { id: world.ids.policyDraft, seq: 0, today: day, action: 'retain', note: 'fixture review' } };
    }
    if (who === 'admin') {
      const fresh = await freshReviewPolicy(world, null);
      return {
        path: `/api/v1/policies/reviews`,
        body: { id: fresh.id, seq: 0, today: fresh.day, action: 'request', assignee: 'agent', note: 'fixture review' },
      };
    }
    const assignee = world.userIds[who];
    const fresh = await freshReviewPolicy(world, assignee);
    return {
      path: `/api/v1/policies/reviews`,
      body: { id: fresh.id, seq: fresh.seq, today: fresh.day, action: 'retain', note: 'fixture review' },
    };
  },
  'POST /api/v1/policies/{uuid}/auto-reply': json({ ordinal: 1, seq: 1, sha: 'a'.repeat(64), enabled: true }),
  'GET /api/v1/policies/{uuid}': {},
  'GET /api/v1/reports/reply-quality': { query: {} },
  'GET /api/v1/reports/monitor': { query: {} },
  'GET /api/v1/reports/shadow': { query: {} },
  'PUT /api/v1/assist/reply-evaluation': json({ replyId: 'f0000000-0000-4000-8000-000000000001', preview: 'a'.repeat(64), verdict: 'better' }),
  'PUT /api/v1/assist/reply-review': json({ ticketId: 'c0000000-0000-4000-8000-000000000001', version: 1, replyId: 'f0000000-0000-4000-8000-000000000001', replyCount: 1, stage: 'pending', finding: 'content' }),
  'PUT /api/v1/assist/review-stop': json({ version: 1, cause: 'knowledge' }),
  'PUT /api/v1/assist/wrong-route': json({ version: 1, ticketId: 'c0000000-0000-4000-8000-000000000001' }),
  'PUT /api/v1/assist/scope': json({ version: 1, operation: 'approve', caseId: 'c0000000-0000-4000-8000-000000000001' }),
  'PUT /api/v1/assist/mode': json({ version: 1, mode: 'shadow' }),
  'PUT /api/v1/assist/external': json({ version: 1, provider: 'openai', purposes: [], items: {} }),
  'POST /api/v1/assist/auto-reply-trial': json({ title: 'x', description: 'y', kind: 'incident', category: 'other', priority: 4, articles: [] }),
  'PUT /api/v1/assist/auto-reply': json({ version: 1, provider: 'off', articles: [] }),
  'PUT /api/v1/assist/escalation': json({ version: 1, provider: 'off', routes: [], followUp: false, policyFollowUp: false }),
  'PATCH /api/v1/me': json({ version: 1, name: 'name' }),
  'PATCH /api/v1/me/profile': json({ version: 1, name: 'name' }),
  'PATCH /api/v1/me/language': json({ version: 1, language: 'ja' }),
  'POST /api/v1/requests': json({ itemId: 'pc-loan', revision: 1, answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'test' } }),
  'POST /api/v1/requests/{uuid}/decision': json({ version: 1, decision: 'approve', reason: '' }),
  'POST /api/v1/requests/{uuid}/resubmit': json({ version: 2, answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'test' } }),
  'POST /api/v1/requests/{uuid}/cancel': json({ version: 1 }),
  'POST /api/v1/requests/{uuid}/route': json({ version: 1, approverId: 'manager', reason: 'fixture' }),
  'POST /api/v1/requests/{uuid}/read-review': json({ client: 'lookup-requester', revision: 1, decision: 'approve' }),
  'POST /api/v1/workflows': json({ item: 'onboarding', version: 1, owner: 'service-owner', group: 'helpdesk' }),
  'POST /api/v1/tickets': json({ title: 'fixture ticket', description: 'fixture description', category: 'other', impact: 2, urgency: 2 }),
};

async function closeOpenCounts(world) {
  const event = await dbFirst(world, 'SELECT event_id FROM operations LIMIT 1');
  await world.companyApp.db.prepare(
    "UPDATE surf_counts SET closed=?, closed_by=? WHERE closed IS NULL",
  ).bind(new Date().toISOString(), event?.event_id ?? 'none').run();
}

async function openCount(world, title = 'fixture count') {
  await closeOpenCounts(world);
  const opened = await apiJson(world, 'admin', 'POST', '/api/v1/asset-review/open', { title });
  if (opened.status !== 200) throw new Error(`open count: ${opened.status} ${opened.text}`);
  return opened.data.targetId;
}

async function freshCountAsset(world, { tag = 'COUNT-' + randomUUID().slice(0, 8), status = 'in_stock', holder = null, group = 'helpdesk' } = {}) {
  const id = randomUUID();
  const now = new Date().toISOString();
  await world.companyApp.db.batch([
    world.companyApp.db.prepare(`INSERT INTO assets
      (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,notes,created_at,updated_at)
      VALUES (?,?,?,'device',?,?,?,?,?,'',?,?)`).bind(
      id, tag, 'fixture count asset', status, group, holder, 'SN-' + tag, '東京', now, now),
    world.companyApp.db.prepare(`INSERT INTO surf_equipment(asset_id,kind,product,department)
      VALUES (?,'pc','Fixture PC','総務')`).bind(id),
  ]);
  return { id, tag };
}

Object.assign(OVERRIDES, {
  'POST /api/v1/request-drafts/{uuid}/discard': async (world, entry, who, { prepare }) => {
    const id = prepare ? await freshRequestDraft(world) : world.ids.requestDraft;
    return { path: `/api/v1/request-drafts/${id}/discard`, body: {} };
  },
  'POST /api/v1/request-drafts/{uuid}/review': async (world, entry, who, { prepare }) => {
    const id = prepare ? await freshRequestDraft(world) : world.ids.requestDraft;
    return {
      path: `/api/v1/request-drafts/${id}/review`,
      body: { revision: 1, answers: DRAFT_ANSWERS, acknowledgeRevision: true },
    };
  },
  'POST /api/v1/request-drafts/{uuid}/submit': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        path: `/api/v1/request-drafts/${world.ids.requestDraft}/submit`,
        body: { revision: 1, answers: DRAFT_ANSWERS, reviewId: world.ids.genericUuid },
      };
    }
    const id = await freshRequestDraft(world);
    const reviewed = await apiJson(world, 'owner', 'POST', `/api/v1/request-drafts/${id}/review`, {
      revision: 1, answers: DRAFT_ANSWERS, acknowledgeRevision: true,
    });
    if (reviewed.status !== 200) throw new Error(`draft review: ${reviewed.status} ${reviewed.text}`);
    return {
      path: `/api/v1/request-drafts/${id}/submit`,
      body: {
        revision: reviewed.data.revision, answers: reviewed.data.answers, reviewId: reviewed.data.reviewId,
      },
    };
  },
  'POST /api/v1/incident-proposals/{uuid}/review': async (world, entry, who, { prepare }) => {
    const id = prepare ? await freshProposalWithKey(world) : world.ids.proposal;
    return { path: `/api/v1/incident-proposals/${id}/review`, body: { version: 1 } };
  },
  'POST /api/v1/incident-proposals/{uuid}/accept': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      const fixture = await freshReviewedProposal(world, 'agent');
      return {
        path: `/api/v1/incident-proposals/${fixture.id}/accept`,
        body: { version: fixture.version, reviewId: fixture.reviewId },
      };
    }
    const fixture = await freshReviewedProposal(world, who);
    return { path: `/api/v1/incident-proposals/${fixture.id}/accept`, body: { version: fixture.version, reviewId: fixture.reviewId } };
  },
  'POST /api/v1/incident-proposals/{uuid}/reject': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      const fixture = await freshReviewedProposal(world, 'agent');
      return {
        path: `/api/v1/incident-proposals/${fixture.id}/reject`,
        body: { version: fixture.version, reviewId: fixture.reviewId },
      };
    }
    const fixture = await freshReviewedProposal(world, who);
    return { path: `/api/v1/incident-proposals/${fixture.id}/reject`, body: { version: fixture.version, reviewId: fixture.reviewId } };
  },
  'POST /api/v1/asset-review/open': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { title: 'fixture count' } };
    await closeOpenCounts(world);
    return { body: { title: 'fixture count ' + randomUUID() } };
  },
  'POST /api/v1/asset-review/close': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { campaign: world.ids.campaign } };
    await closeOpenCounts(world);
    const event = await dbFirst(world, 'SELECT event_id FROM operations LIMIT 1');
    const id = randomUUID();
    await world.companyApp.db.prepare(
      'INSERT INTO surf_counts(id,title,opened,created_by) VALUES (?,?,?,?)',
    ).bind(id, 'fixture close', new Date().toISOString(), event.event_id).run();
    return { body: { campaign: id } };
  },
  'POST /api/v1/asset-review/propose': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { tag: 'PC-DEMO-01', holder: 'requester', group: 'helpdesk', location: '東京' } };
    const asset = await freshCountAsset(world, { status: 'in_use', holder: 'requester' });
    return { body: { tag: asset.tag, holder: 'requester', group: 'helpdesk', location: '東京' } };
  },
  'POST /api/v1/asset-review/decide': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { id: 1, mode: 'dismiss', reason: 'fixture' } };
    const asset = await freshCountAsset(world, { status: 'in_use', holder: 'requester' });
    const proposed = await apiJson(world, 'admin', 'POST', '/api/v1/asset-review/propose', {
      tag: asset.tag, holder: 'requester', group: 'helpdesk', location: '東京',
    });
    if (proposed.status !== 200) throw new Error(`propose move: ${proposed.status} ${proposed.text}`);
    const move = await dbFirst(world, "SELECT id FROM surf_moves WHERE state='pending' ORDER BY id DESC LIMIT 1");
    return { body: { id: move.id, mode: 'dismiss', reason: 'fixture' } };
  },
  'POST /api/v1/asset-review/check': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        body: {
          campaign: world.ids.campaign, asset: world.ids.asset, revision: 1,
          mode: 'verify', note: 'fixture', version: 1,
        },
      };
    }
    if (who === 'admin') {
      const asset = await freshCountAsset(world);
      await closeOpenCounts(world);
      const campaign = await openCount(world, 'fixture admin check');
      return {
        body: {
          campaign, asset: asset.id, revision: 1, mode: 'verify', note: 'checked', version: 1,
        },
      };
    }
    const campaign = await openCount(world, 'fixture owner check');
    return {
      body: { campaign, asset: world.ids.asset, revision: 1, mode: 'confirm', note: '' },
    };
  },
  'POST /api/v1/asset-review/import': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { campaign: world.ids.campaign, csv: '' } };
    const asset = await freshCountAsset(world);
    const campaign = await openCount(world, 'fixture import');
    const review = await dbFirst(world,
      'SELECT revision FROM surf_count_review WHERE campaign=? AND asset=?', campaign, asset.id);
    const cells = [campaign, asset.tag, String(review.revision),
      ...Array(14).fill(''), '一致', 'fixture memo'];
    const row = cells.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',');
    return {
      body: {
        campaign,
        csv: INVENTORY_COLUMNS.map((cell) => `"${cell}"`).join(',') + '\r\n' + row + '\r\n',
      },
    };
  },
  'POST /api/v1/directory-sync/entra': {
    body: {
      company: 'alpha', revision: 1, dryRun: true,
      users: [{ externalId: 'ext-agent', active: true, department: 'IT', managerExternalId: null }],
    },
  },
  'POST /api/v1/policies': async (world) => {
    const bodyText = '第一条 テスト\n';
    const bytes = Buffer.from(bodyText);
    return {
      body: {
        code: 'ROLE-WRITE-' + randomUUID().slice(0, 8), edition: '第1版', title: '役割試験規程', owner: '総務',
        effective: '2026-01-01', classification: 'internal', audience: 'company',
        reviewer: 'agent', ai: true, external: false, reply: true,
        filename: 'reg.txt', bytes: bytes.toString('base64'),
      },
    };
  },
  'POST /api/v1/policies/{uuid}/decision': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        path: `/api/v1/policies/${world.ids.policyDraft}/decision`,
        body: who === 'admin'
          ? { outcome: 'withdrawn', reason: 'fixture', expected: 'pending' }
          : {
            outcome: 'approved', reason: '',
            sha256: sha256(Buffer.from('第一条 下書き\n')), bodySha256: sha256('第一条 下書き\n'), expected: 'pending',
          },
      };
    }
    const fresh = await freshPolicyDraft(world, { reviewer: 'agent' });
    if (who === 'admin') {
      return {
        path: `/api/v1/policies/${fresh.id}/decision`,
        body: { outcome: 'withdrawn', reason: 'fixture', expected: 'pending' },
      };
    }
    return {
      path: `/api/v1/policies/${fresh.id}/decision`,
      body: {
        outcome: 'approved', reason: '',
        sha256: sha256(fresh.bytes), bodySha256: sha256(fresh.body), expected: 'pending',
      },
    };
  },
  'PUT /api/v1/assist/mode': async (world) => {
    const row = await world.devApp.db.prepare('SELECT max(version) AS version FROM assist_modes').first();
    return { app: 'dev', body: { version: row.version ?? 1, mode: 'shadow' } };
  },
  'PUT /api/v1/assist/external': async (world) => {
    const row = await world.devApp.db.prepare('SELECT coalesce(max(version),0) AS version FROM assist_external_approvals').first();
    return { app: 'dev', body: { version: row.version, provider: 'openai', purposes: [], items: {} } };
  },
  'POST /api/v1/assist/auto-reply-trial': {
    app: 'dev',
    body: { title: 'x', description: 'y', kind: 'incident', category: 'other', priority: 4, articles: [] },
  },
  'PUT /api/v1/assist/auto-reply': async (world) => {
    const row = await world.devApp.db.prepare('SELECT max(version) AS version FROM assist_reply_policies').first();
    return { app: 'dev', body: { version: row.version ?? 1, provider: 'off', articles: [] } };
  },
  'PUT /api/v1/assist/escalation': async (world) => {
    const row = await world.devApp.db.prepare('SELECT max(version) AS version FROM assist_routing_policies').first();
    return { app: 'dev', body: { version: row.version ?? 1, provider: 'off', routes: [], followUp: false, policyFollowUp: false } };
  },
  'PATCH /api/v1/me': async (world, entry, who) => {
    if (who === 'none') return { body: { version: 1, name: 'role fixture' } };
    const user = await dbFirst(world, 'SELECT version FROM users WHERE id=?', world.userIds[who]);
    return { body: { version: user.version, name: 'role fixture' } };
  },
  'PATCH /api/v1/me/profile': async (world, entry, who) => {
    if (who === 'none') return { body: { version: 1, name: 'role fixture' } };
    const user = await dbFirst(world, 'SELECT version FROM users WHERE id=?', world.userIds[who]);
    return { body: { version: user.version, name: 'role fixture' } };
  },
  'PATCH /api/v1/me/language': async (world, entry, who) => {
    if (who === 'none') return { body: { version: 1, language: 'ja' } };
    const user = await dbFirst(world, 'SELECT version FROM users WHERE id=?', world.userIds[who]);
    return { body: { version: user.version, language: 'ja' } };
  },
  'POST /api/v1/requests': async (world) => ({
    body: {
      itemId: 'pc-loan', revision: 1,
      answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
    },
  }),
  'POST /api/v1/requests/{uuid}/decision': async (world, entry, who, { prepare }) => {
    let id = world.ids.request;
    if (prepare) {
      const created = await apiJson(world, 'owner', 'POST', '/api/v1/requests', {
        itemId: 'pc-loan', revision: 1,
        answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
      });
      if (created.status !== 201) throw new Error(`fresh request: ${created.status} ${created.text}`);
      id = created.data.targetId;
    }
    return { path: `/api/v1/requests/${id}/decision`, body: { version: 1, decision: 'approve', reason: '' } };
  },
  'POST /api/v1/requests/{uuid}/resubmit': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        path: `/api/v1/requests/${world.ids.requestReturned}/resubmit`,
        body: {
          version: 2,
          answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
        },
      };
    }
    const created = await apiJson(world, 'owner', 'POST', '/api/v1/requests', {
      itemId: 'pc-loan', revision: 1,
      answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
    });
    const id = created.data.targetId;
    const returned = await apiJson(world, 'approver', 'POST', `/api/v1/requests/${id}/decision`, {
      version: 1, decision: 'return', reason: 'fixture',
    });
    if (returned.status !== 200) throw new Error(`return request: ${returned.status} ${returned.text}`);
    return {
      path: `/api/v1/requests/${id}/resubmit`,
      body: {
        version: 2,
        answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
      },
    };
  },
  'POST /api/v1/requests/{uuid}/cancel': async (world, entry, who, { prepare }) => {
    let id = world.ids.request;
    if (prepare) {
      const created = await apiJson(world, 'owner', 'POST', '/api/v1/requests', {
        itemId: 'pc-loan', revision: 1,
        answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
      });
      id = created.data.targetId;
    }
    return { path: `/api/v1/requests/${id}/cancel`, body: { version: 1 } };
  },
  'POST /api/v1/tickets': {
    body: {
      title: 'fixture ticket', description: 'fixture description', topic: 'network',
      impact: 2, urgency: 2, intakeVersion: '1',
    },
  },
  'PATCH /api/v1/tickets/{uuid}': async (world, entry, who, { prepare }) => {
    const id = prepare ? await freshTicket(world) : world.ids.ticket;
    return {
      path: `/api/v1/tickets/${id}`,
      body: {
        version: 1, status: 'open', category: 'other', impact: 2, urgency: 2,
        groupId: 'helpdesk', assigneeId: 'agent', tags: '',
      },
    };
  },
  'POST /api/v1/tickets/{uuid}/replies': {
    body: { body: 'fixture reply', visibility: 'public' },
  },
  'POST /api/v1/tickets/{uuid}/attachments': {
    query: { filename: 'fixture.txt', visibility: 'public' },
    rawBody: 'fixture', contentType: 'text/plain',
  },
  'POST /api/v1/requests/{uuid}/attachments': {
    query: { filename: 'fixture.txt', visibility: 'public' },
    rawBody: 'fixture', contentType: 'text/plain',
  },
  'POST /api/v1/tickets/{uuid}/attachments/{uuid}/inspect': { body: {} },
  'POST /api/v1/requests/{uuid}/attachments/{uuid}/inspect': { body: {} },
  'POST /api/v1/tickets/{uuid}/attachments/{uuid}/download': { body: {} },
  'POST /api/v1/requests/{uuid}/attachments/{uuid}/download': { body: {} },
  'GET /api/v1/desk/articles/{anyId}/versions/{anyId}': async (world) => {
    const row = await dbFirst(world,
      'SELECT coalesce(published_version,current_version) AS version FROM articles WHERE id=?',
      world.ids.article);
    return { path: `/api/v1/desk/articles/${world.ids.article}/versions/${row.version}` };
  },
  'POST /api/v1/articles': {
    body: {
      title: 'fixture article', category: 'IT', body: 'fixture body',
      visibility: 'company', publication: 'draft', policyLinks: [],
    },
  },
  'PATCH /api/v1/articles/{uuid}': async (world) => {
    const row = await dbFirst(world, 'SELECT current_version FROM articles WHERE id=?', world.ids.article);
    return {
      body: {
        version: row.current_version, title: 'fixture article', category: 'IT', body: 'fixture body',
        visibility: 'company', publication: 'publish', policyLinks: [],
      },
    };
  },
  'POST /api/v1/articles/{uuid}/feedback': async (world) => {
    const row = await dbFirst(world, 'SELECT published_version FROM articles WHERE id=?', world.ids.article);
    return { body: { version: row.published_version ?? 1, helpful: true } };
  },
  'POST /api/v1/channel-replies': {
    body: {
      body: 'fixture channel reply', channel: 'teams', channelCompany: 'alpha',
      messageId: 'fixture-' + randomUUID(), inReplyTo: 'in:fixture',
    },
  },
});

export async function freshUser(world, fields = {}) {
  const id = 'fixture-' + randomUUID().slice(0, 12);
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/users', {
    name: 'Fixture ' + id, email: id + '@example.test', role: 'requester',
    department: '総務', manager_id: 'manager', ...fields,
  });
  if (created.status !== 201) throw new Error(`fresh user: ${created.status} ${created.text}`);
  return created.data.targetId ?? created.data.user?.id;
}

async function freshGroup(world) {
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/groups', {
    name: 'fixture-group-' + randomUUID().slice(0, 10), active: true, member_ids: ['agent'],
  });
  if (created.status !== 201) throw new Error(`fresh group: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshDepartment(world) {
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/departments', {
    name: 'fixture-dept-' + randomUUID().slice(0, 10),
  });
  if (created.status !== 201) throw new Error(`fresh department: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshLicense(world, fields = {}) {
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/licenses', {
    name: 'fixture-license-' + randomUUID(), vendor: 'Fixture', groupId: 'helpdesk',
    seats: 3, costPerSeat: 100, billing: 'monthly', renewsOn: '2028-01-01', notes: '',
    ...fields,
  });
  if (created.status !== 201) throw new Error(`fresh license: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshTemplate(world, createdBy = 'agent') {
  const created = await apiJson(world, createdBy, 'POST', '/api/v1/reply-templates', {
    scope: 'group', groupId: 'helpdesk', title: 'fixture template ' + randomUUID(), body: 'fixture body',
  });
  if (created.status !== 201) throw new Error(`fresh template: ${created.status} ${created.text}`);
  return created.data.targetId;
}

async function freshSupportTicket(world) {
  const id = await freshTicket(world, { category: 'other' });
  return id;
}

Object.assign(OVERRIDES, {
  'POST /api/v1/users': ({ }) => ({
    body: {
      name: 'Fixture ' + randomUUID().slice(0, 8), email: 'fixture-' + randomUUID().slice(0, 8) + '@example.test',
      role: 'requester', department: '総務', manager_id: 'manager',
    },
  }),
  'PATCH /api/v1/users/{directory}': async (world, entry, who, { prepare }) => {
    if (!prepare) return { path: '/api/v1/users/agent', body: { version: 1, name: 'fixture renamed' } };
    const id = await freshUser(world);
    return { path: `/api/v1/users/${id}`, body: { version: 1, name: 'fixture renamed' } };
  },
  'PUT /api/v1/users/{directory}/identity': async (world, entry, who, { prepare }) => {
    if (!prepare) return { path: '/api/v1/users/agent/identity', body: { version: 1, external_id: 'idp-fixture', reason: 'fixture' } };
    const id = await freshUser(world);
    return {
      path: `/api/v1/users/${id}/identity`,
      body: { version: 1, external_id: 'idp-fixture-' + randomUUID(), reason: 'fixture' },
    };
  },
  'POST /api/v1/groups': () => ({
    body: { name: 'fixture-group-' + randomUUID().slice(0, 10), active: true, member_ids: ['agent'] },
  }),
  'PATCH /api/v1/groups/{directory}': async (world, entry, who, { prepare }) => {
    if (!prepare) return { path: '/api/v1/groups/helpdesk', body: { version: 1, name: 'fixture renamed' } };
    const id = await freshGroup(world);
    return { path: `/api/v1/groups/${id}`, body: { version: 1, name: 'fixture renamed ' + randomUUID().slice(0, 6) } };
  },
  'POST /api/v1/departments': () => ({
    body: { name: 'fixture-dept-' + randomUUID().slice(0, 10) },
  }),
  'PATCH /api/v1/departments/{directory}': async (world, entry, who, { prepare }) => {
    if (!prepare) return { path: '/api/v1/departments/dept-hq', body: { version: 1, head_user_id: 'manager' } };
    const id = await freshDepartment(world);
    return { path: `/api/v1/departments/${id}`, body: { version: 1, head_user_id: 'manager' } };
  },
  'POST /api/v1/assets': (world, entry, who) => ({
    body: {
      assetTag: 'ROLE-' + randomUUID().slice(0, 8), name: 'fixture asset',
      category: 'device', status: 'in_stock', groupId: who === 'outsider' ? 'platform' : 'helpdesk',
    },
  }),
  'PATCH /api/v1/assets/{uuid}': async (world, entry, who, { prepare }) => {
    const id = prepare ? await freshAsset(world) : world.ids.asset;
    return { path: `/api/v1/assets/${id}`, body: { version: 1, name: 'fixture updated asset' } };
  },
  'POST /api/v1/assets/{uuid}/contracts': () => ({
    body: {
      kind: 'warranty', name: 'fixture contract ' + randomUUID().slice(0, 8),
      contact: 'vendor@example.test', expiresOn: '2028-01-01',
    },
  }),
  'PATCH /api/v1/assets/{uuid}/contracts/{uuid}': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        body: {
          version: 1, kind: 'warranty', name: 'fixture contract updated',
          contact: 'vendor@example.test', expiresOn: '2028-02-01',
        },
      };
    }
    const assetId = await freshAsset(world);
    const created = await apiJson(world, 'admin', 'POST', `/api/v1/assets/${assetId}/contracts`, {
      kind: 'warranty', name: 'fixture contract ' + randomUUID(), contact: 'vendor@example.test',
      expiresOn: '2028-01-01',
    });
    if (created.status !== 201) throw new Error(`fresh contract: ${created.status} ${created.text}`);
    return {
      path: `/api/v1/assets/${assetId}/contracts/${created.data.contractId}`,
      body: {
        version: 1, kind: 'warranty', name: 'fixture contract updated ' + randomUUID(),
        contact: 'vendor@example.test', expiresOn: '2028-02-01',
      },
    };
  },
  'POST /api/v1/assets/{uuid}/relations': async (world, entry, who, { prepare }) => {
    if (!prepare && who === 'owner') {
      return { body: { targetId: world.ids.asset2, type: 'depends_on' } };
    }
    if (!prepare) {
      const cache = cacheFor(world);
      const key = 'asset-relation-pair';
      if (!cache.has(key)) {
        cache.set(key, { source: await freshAsset(world, 'helpdesk'), target: await freshAsset(world, 'helpdesk') });
      }
      const pair = cache.get(key);
      return { path: `/api/v1/assets/${pair.source}/relations`, body: { targetId: pair.target, type: 'depends_on' } };
    }
    const group = who === 'outsider' ? 'platform' : 'helpdesk';
    const source = await freshAsset(world, group);
    const target = await freshAsset(world, group);
    return { path: `/api/v1/assets/${source}/relations`, body: { targetId: target, type: 'depends_on' } };
  },
  'DELETE /api/v1/assets/{uuid}/relations': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { targetId: world.ids.asset2, type: 'depends_on' } };
    const source = await freshAsset(world);
    const target = await freshAsset(world);
    const linked = await apiJson(world, 'admin', 'POST', `/api/v1/assets/${source}/relations`, { targetId: target, type: 'depends_on' });
    if (linked.status !== 201) throw new Error(`fresh relation: ${linked.status} ${linked.text}`);
    return { path: `/api/v1/assets/${source}/relations`, body: { targetId: target, type: 'depends_on' } };
  },
  'POST /api/v1/assets/{uuid}/relations/unlink': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { targetId: world.ids.asset2, type: 'depends_on' } };
    const source = await freshAsset(world);
    const target = await freshAsset(world);
    const linked = await apiJson(world, 'admin', 'POST', `/api/v1/assets/${source}/relations`, { targetId: target, type: 'depends_on' });
    if (linked.status !== 201) throw new Error(`fresh relation: ${linked.status} ${linked.text}`);
    return { path: `/api/v1/assets/${source}/relations/unlink`, body: { targetId: target, type: 'depends_on' } };
  },
  'POST /api/v1/assets/{uuid}/assign': async (world, entry, who, { prepare }) => {
    const id = (!prepare && who === 'owner') ? world.ids.asset : await freshAsset(world);
    return { path: `/api/v1/assets/${id}/assign`, body: { version: 1, userId: 'requester' } };
  },
  'POST /api/v1/assets/{uuid}/assignment': async (world, entry, who, { prepare }) => {
    const id = (!prepare && who === 'owner') ? world.ids.asset : await freshAsset(world);
    return { path: `/api/v1/assets/${id}/assignment`, body: { version: 1, userId: 'requester' } };
  },
  'POST /api/v1/assets/{uuid}/tickets': async (world, entry, who, { prepare }) => {
    const id = prepare ? await freshAsset(world) : world.ids.asset;
    return { path: `/api/v1/assets/${id}/tickets`, body: { ticketId: world.ids.ticket } };
  },
  'POST /api/v1/assets/{uuid}/tickets/unlink': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { ticketId: world.ids.ticket } };
    const id = await freshAsset(world);
    await world.companyApp.db.prepare(
      "INSERT OR IGNORE INTO asset_tickets(asset_id,ticket_id,linked_by,linked_at) VALUES (?,?, 'admin', ?)",
    ).bind(id, world.ids.ticket, new Date().toISOString()).run();
    return { path: `/api/v1/assets/${id}/tickets/unlink`, body: { ticketId: world.ids.ticket } };
  },
  'POST /api/v1/assets/{uuid}/unlink': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { ticketId: world.ids.ticket } };
    const id = await freshAsset(world);
    await world.companyApp.db.prepare(
      "INSERT OR IGNORE INTO asset_tickets(asset_id,ticket_id,linked_by,linked_at) VALUES (?,?, 'admin', ?)",
    ).bind(id, world.ids.ticket, new Date().toISOString()).run();
    return { path: `/api/v1/assets/${id}/unlink`, body: { ticketId: world.ids.ticket } };
  },
  'POST /api/v1/assets/import': {
    body: { csv: '資産ID,名称,分類,状態,担当グループ\n', hasHeader: true, defaultGroupId: 'helpdesk' },
  },
  'POST /api/v1/assets/import/preview': {
    body: { csv: '資産ID,名称,分類,状態,担当グループ\n', hasHeader: true, defaultGroupId: 'helpdesk' },
  },
  'POST /api/v1/licenses': (world, entry, who) => ({
    body: {
      name: 'fixture-license-' + randomUUID(), vendor: 'Fixture',
      groupId: who === 'outsider' ? 'platform' : 'helpdesk',
      seats: 3, costPerSeat: 100, billing: 'monthly', renewsOn: '2028-01-01', notes: '',
    },
  }),
  'PATCH /api/v1/licenses/{uuid36}': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        body: {
          version: 1, active: true, name: 'fixture-license-updated', vendor: 'Fixture',
          groupId: 'helpdesk', seats: 4, costPerSeat: 100, billing: 'monthly',
          renewsOn: '2028-01-01', notes: '',
        },
      };
    }
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const id = await freshLicense(world, { groupId });
    return {
      path: `/api/v1/licenses/${id}`,
      body: {
        version: 1, active: true, name: 'fixture-license-updated-' + randomUUID(), vendor: 'Fixture',
        groupId, seats: 4, costPerSeat: 100, billing: 'monthly',
        renewsOn: '2028-01-01', notes: '',
      },
    };
  },
  'POST /api/v1/licenses/{uuid36}/seats': async (world, entry, who, { prepare }) => {
    const email = (await dbFirst(world, "SELECT email FROM users WHERE id='grant-target'")).email;
    if (!prepare) return { body: { email } };
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const id = await freshLicense(world, { seats: 2, groupId });
    return { path: `/api/v1/licenses/${id}/seats`, body: { email } };
  },
  'POST /api/v1/licenses/{uuid36}/seats/{uuid36}/release': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { reason: 'returned', note: '' } };
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const id = await freshLicense(world, { seats: 2, groupId });
    const email = (await dbFirst(world, "SELECT email FROM users WHERE id='grant-target'")).email;
    const assigned = await apiJson(world, 'admin', 'POST', `/api/v1/licenses/${id}/seats`, { email });
    if (assigned.status !== 201) throw new Error(`fresh seat: ${assigned.status} ${assigned.text}`);
    return {
      path: `/api/v1/licenses/${id}/seats/${assigned.data.seatId}/release`,
      body: { reason: 'returned', note: '' },
    };
  },
  'POST /api/v1/outages': (world, entry, who) => ({
    body: {
      title: 'fixture outage ' + randomUUID().slice(0, 8), symptoms: 'symptoms', workaround: '',
      published: true, groupId: who === 'outsider' ? 'platform' : 'helpdesk', category: 'network',
    },
  }),
  'PATCH /api/v1/outages/{uuid36}': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        body: {
          version: 1, title: 'fixture outage updated', symptoms: 'symptoms', workaround: '',
          published: true, groupId: 'helpdesk', category: 'network',
        },
      };
    }
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const id = await freshOutage(world, groupId);
    return {
      path: `/api/v1/outages/${id}`,
      body: {
        version: 1, title: 'fixture outage updated', symptoms: 'symptoms', workaround: '',
        published: true, groupId, category: 'network',
      },
    };
  },
  'POST /api/v1/outages/{uuid36}/updates': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return { body: { version: 1, status: 'monitoring', body: 'update', public: true } };
    }
    const id = await freshOutage(world, who === 'outsider' ? 'platform' : 'helpdesk');
    return { path: `/api/v1/outages/${id}/updates`, body: { version: 1, status: 'monitoring', body: 'update', public: true } };
  },
  'POST /api/v1/outages/{uuid36}/tickets': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { ticketId: world.ids.ticket } };
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const id = await freshOutage(world, groupId);
    const ticket = await freshTicket(world, { group: groupId });
    return { path: `/api/v1/outages/${id}/tickets`, body: { ticketId: ticket } };
  },
  'POST /api/v1/outages/{uuid36}/report': async (world, entry, who, { prepare }) => {
    if (!prepare) return { path: `/api/v1/outages/${world.ids.outage}/report`, body: { note: 'fixture report' } };
    const id = await freshOutage(world);
    return { path: `/api/v1/outages/${id}/report`, body: { note: 'fixture report' } };
  },
  'POST /api/v1/outages/{uuid36}/tickets/{uuid36}/unlink': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: {} };
    const id = await freshOutage(world);
    const ticket = await freshTicket(world);
    const linked = await apiJson(world, 'admin', 'POST', `/api/v1/outages/${id}/tickets`, { ticketId: ticket });
    if (linked.status !== 201) throw new Error(`fresh outage link: ${linked.status} ${linked.text}`);
    return { path: `/api/v1/outages/${id}/tickets/${ticket}/unlink`, body: {} };
  },
  'POST /api/v1/schedules': (world, entry, who) => ({
    body: {
      name: 'fixture schedule ' + randomUUID(), kind: 'recurring', title: 'fixture', description: '',
      category: 'other', ticketKind: 'request', impact: 2, urgency: 2,
      groupId: who === 'outsider' ? 'platform' : 'helpdesk',
      active: true, frequency: 'daily', every: 1, time: '09:00', startsOn: '2026-01-01',
      skipIfOpen: true, source: 'manual', leadDays: 1,
    },
  }),
  'PATCH /api/v1/schedules/{anyId}': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        body: {
          version: 1, name: 'fixture schedule updated', kind: 'recurring', title: 'fixture', description: '',
          category: 'other', ticketKind: 'request', impact: 2, urgency: 2, groupId: 'helpdesk',
          active: true, frequency: 'daily', every: 1, time: '09:00', startsOn: '2026-01-01',
          skipIfOpen: true, source: 'manual', leadDays: 1,
        },
      };
    }
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const id = await freshSchedule(world, groupId);
    return {
      path: `/api/v1/schedules/${id}`,
      body: {
        version: 1, name: 'fixture schedule updated', kind: 'recurring', title: 'fixture', description: '',
        category: 'other', ticketKind: 'request', impact: 2, urgency: 2, groupId,
        active: true, frequency: 'daily', every: 1, time: '09:00', startsOn: '2026-01-01',
        skipIfOpen: true, source: 'manual', leadDays: 1,
      },
    };
  },
  'POST /api/v1/schedules/{anyId}/run': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: {} };
    const id = await freshSchedule(world, who === 'outsider' ? 'platform' : 'helpdesk');
    return { path: `/api/v1/schedules/${id}/run`, body: {} };
  },
  'POST /api/v1/absences': async (world, entry, who) => {
    const standIn = who === 'agent' ? 'platform-agent' : who === 'outsider' ? 'agent' : 'platform-agent';
    return {
      body: {
        standInId: standIn,
        startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
        reason: 'fixture', handover: false,
      },
    };
  },
  'POST /api/v1/absences/{anyId}/cancel': async (world, entry, who, { prepare }) => {
    if (!prepare) return { path: `/api/v1/absences/${world.ids.absence}/cancel`, body: { version: 1 } };
    const id = await freshAbsence(world, who === 'admin' ? 'agent' : 'agent', 'platform-agent');
    return { path: `/api/v1/absences/${id}/cancel`, body: { version: 1 } };
  },
  'PUT /api/v1/oncall/{directory}': async (world, entry, who, { prepare }) => {
    if (prepare) {
      await world.companyApp.db.prepare("DELETE FROM oncall_rotations WHERE group_id='helpdesk'").run();
    }
    return {
      path: '/api/v1/oncall/helpdesk',
      body: {
        memberIds: ['agent'], shiftDays: 7,
        startsAt: new Date(Date.now() + 3_600_000).toISOString(), active: true,
      },
    };
  },
  'POST /api/v1/reports/monthly': { body: { month: '2026-11' } },
  'POST /api/v1/reports/monthly/retry': { body: { month: '2026-11' } },
  'PUT /api/v1/reports/monthly/recipients/{directory}': {
    path: '/api/v1/reports/monthly/recipients/grant-target',
    body: { active: true },
  },
  'PATCH /api/v1/notification-preferences': {
    body: { kind: 'public_reply', email: true, slack: true, teams: true },
  },
  'POST /api/v1/notification-preferences': {
    body: { kind: 'public_reply', email: true, slack: true, teams: true },
  },
  'PATCH /api/v1/me/notification-preferences': {
    body: { kind: 'public_reply', email: true, slack: true, teams: true },
  },
  'POST /api/v1/me/notification-preferences': {
    body: { kind: 'public_reply', email: true, slack: true, teams: true },
  },
  'POST /api/v1/deliveries/process': { body: { limit: 1, automatic: false } },
  'POST /api/v1/deliveries/{uuid}/retry': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: {} };
    const fresh = await freshDeliveryMessage(world, 'failed');
    return { path: `/api/v1/deliveries/${fresh.messageId}/retry`, body: {} };
  },
  'POST /api/v1/deliveries/events/{eventId}/retry': { body: {} },
  'POST /api/v1/support-proposals/{safeId}/adopt': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 1, reason: 'fixture' } };
    const ticket = await freshSupportTicket(world);
    return { path: `/api/v1/support-proposals/support:${ticket}/adopt`, body: { version: 1, reason: 'fixture' } };
  },
  'POST /api/v1/support-proposals/{safeId}/skip': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 1, reason: 'fixture' } };
    const ticket = await freshSupportTicket(world);
    return { path: `/api/v1/support-proposals/support:${ticket}/skip`, body: { version: 1, reason: 'fixture' } };
  },
  'POST /api/v1/support-proposals/{safeId}/approve': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 2, decision: 'approve', reason: 'fixture' } };
    const ticket = await freshSupportTicket(world);
    const id = `support:${ticket}`;
    const adopter = who === 'admin' ? 'agent' : 'admin';
    const adopted = await apiJson(world, adopter, 'POST', `/api/v1/support-proposals/${id}/adopt`, {
      version: 1, reason: 'fixture adopt',
    });
    if (adopted.status !== 200) throw new Error(`support proposal adopt: ${adopted.status} ${adopted.text}`);
    const version = adopted.data?.proposal?.version ?? 2;
    return {
      path: `/api/v1/support-proposals/${id}/approve`,
      body: { version, decision: 'approve', reason: 'fixture' },
    };
  },
  'POST /api/v1/support-proposals/{safeId}/execute': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 3 } };
    const ticket = await freshSupportTicket(world);
    const id = `support:${ticket}`;
    const adopter = who === 'admin' ? 'agent' : 'admin';
    const adopted = await apiJson(world, adopter, 'POST', `/api/v1/support-proposals/${id}/adopt`, {
      version: 1, reason: 'fixture adopt',
    });
    if (adopted.status !== 200) throw new Error(`support proposal adopt: ${adopted.status} ${adopted.text}`);
    const approved = await apiJson(world, who, 'POST', `/api/v1/support-proposals/${id}/approve`, {
      version: adopted.data?.proposal?.version ?? 2, decision: 'approve', reason: 'fixture approve',
    });
    if (approved.status !== 200) throw new Error(`support proposal approve: ${approved.status} ${approved.text}`);
    const version = approved.data?.proposal?.version ?? 3;
    return { path: `/api/v1/support-proposals/${id}/execute`, body: { version } };
  },
  'POST /api/v1/tickets/{anyId}/work-jobs': {
    body: { kind: 'local_notice', summary: 'fixture job ' + randomUUID(), payload: {} },
  },
  'POST /api/v1/work-jobs/{uuid}/approve': async (world, entry, who, { prepare }) => {
    if (!prepare && !['other', 'outsider'].includes(who)) return { body: { version: 1, decision: 'approve', reason: '' } };
    const id = await freshWorkJob(world, 'pending_approval', 'admin');
    return { path: `/api/v1/work-jobs/${id}/approve`, body: { version: 1, decision: 'approve', reason: '' } };
  },
  'POST /api/v1/work-jobs/{anyId}/execute': async (world, entry, who, { prepare }) => {
    if (!prepare && !['other', 'outsider'].includes(who)) return { body: { version: 2 } };
    const id = await freshWorkJob(world, 'approved', 'admin');
    return { path: `/api/v1/work-jobs/${id}/execute`, body: { version: 2 } };
  },
  'POST /api/v1/work-jobs/{uuid}/retry': async (world, entry, who, { prepare }) => {
    if (!prepare && !['other', 'outsider'].includes(who)) return { body: { version: 2 } };
    const id = await freshWorkJob(world, 'retry', 'admin');
    return { path: `/api/v1/work-jobs/${id}/retry`, body: { version: 2 } };
  },
  'PATCH /api/v1/changes/{uuid}': async (world, entry, who, { prepare }) => {
    const change = prepare ? await freshChange(world, 'draft') : await cachedFreshChange(world, 'draft');
    return { path: `/api/v1/changes/${change.id}`, body: { version: change.version, title: 'fixture changed' } };
  },
  'POST /api/v1/changes/{uuid}/submit': async (world, entry, who, { prepare }) => {
    const change = prepare ? await freshChange(world, 'draft') : await cachedFreshChange(world, 'draft');
    return { path: `/api/v1/changes/${change.id}/submit`, body: { version: change.version } };
  },
  'POST /api/v1/changes/{uuid}/decision': async (world, entry, who, { prepare }) => {
    const change = prepare
      ? await freshChange(world, 'review', { approverId: 'admin' })
      : await cachedFreshChange(world, 'review', { approverId: 'admin' });
    return {
      path: `/api/v1/changes/${change.id}/decision`,
      body: {
        version: change.version, decision: 'approve', reason: '',
        approvalId: change.approvalId, snapshotHash: change.snapshotHash,
      },
    };
  },
  'POST /api/v1/changes/{uuid}/schedule': async (world, entry, who, { prepare }) => {
    const change = prepare
      ? await freshChange(world, 'approved')
      : await cachedFreshChange(world, 'approved');
    return {
      path: `/api/v1/changes/${change.id}/schedule`,
      body: { version: change.version, approvalId: change.approvalId, snapshotHash: change.snapshotHash, conflictIds: [] },
    };
  },
  'POST /api/v1/changes/{uuid}/start': async (world, entry, who, { prepare }) => {
    const change = prepare
      ? await freshChange(world, 'scheduled')
      : await cachedFreshChange(world, 'scheduled');
    return {
      path: `/api/v1/changes/${change.id}/start`,
      body: { version: change.version, approvalId: change.approvalId, snapshotHash: change.snapshotHash },
    };
  },
  'POST /api/v1/changes/{uuid}/result': async (world, entry, who, { prepare }) => {
    const change = prepare
      ? await freshChange(world, 'in_progress')
      : await cachedFreshChange(world, 'in_progress');
    return {
      path: `/api/v1/changes/${change.id}/result`,
      body: {
        version: change.version, approvalId: change.approvalId, snapshotHash: change.snapshotHash,
        outcome: 'completed', summary: 'done', testResults: 'ok', backoutSummary: '', externalChanges: 0,
      },
    };
  },
  'POST /api/v1/changes/{uuid}/backout': async (world, entry, who, { prepare }) => {
    const change = prepare
      ? await freshChange(world, 'completed')
      : await cachedFreshChange(world, 'completed');
    return {
      path: `/api/v1/changes/${change.id}/backout`,
      body: { version: change.version, status: 'completed', summary: 'fixture' },
    };
  },
  'POST /api/v1/changes/{uuid}/review': async (world, entry, who, { prepare }) => {
    const change = prepare
      ? await freshChange(world, 'completed', { reviewerId: 'admin' })
      : await cachedFreshChange(world, 'completed', { reviewerId: 'admin' });
    return {
      path: `/api/v1/changes/${change.id}/review`,
      body: { version: change.version, decision: 'accepted', rootCause: 'x', lessons: 'x', prevention: 'x' },
    };
  },
  'POST /api/v1/changes/{uuid}/cancel': async (world, entry, who, { prepare }) => {
    const change = prepare ? await freshChange(world, 'draft') : await cachedFreshChange(world, 'draft');
    return { path: `/api/v1/changes/${change.id}/cancel`, body: { version: change.version, reason: 'fixture' } };
  },
  'POST /api/v1/changes': () => ({
    body: {
      title: 'fixture change ' + randomUUID(), purpose: 'test', impact: 'test', risk: 'low',
      implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
      plannedStart: new Date(Date.now() + 86_400_000).toISOString(),
      plannedEnd: new Date(Date.now() + 172_800_000).toISOString(),
      ticketId: 'c0000000-0000-4000-8000-000000000001', assetIds: [ASSET_ID],
      ownerId: 'agent', approverId: 'admin', reviewerId: 'service-owner', reason: 'fixture',
    },
  }),
  'POST /api/v1/governance/auditors': {
    body: {
      userId: 'grant-target', reason: 'fixture',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
  },
  'POST /api/v1/governance/auditors/{anyId}/revoke': { body: { reason: 'fixture' } },
  'POST /api/v1/governance/reviews': ({
    body: {
      title: 'fixture review ' + randomUUID(), periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent',
    },
  }),
  'POST /api/v1/governance/reviews/{uuid}/snapshot': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { userIds: ['requester'], reason: 'fixture' } };
    const created = await apiJson(world, 'admin', 'POST', '/api/v1/governance/reviews', {
      title: 'fixture snapshot ' + randomUUID(), periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent',
    });
    const id = created.data.review.id;
    return { path: `/api/v1/governance/reviews/${id}/snapshot`, body: { userIds: ['requester'], reason: 'fixture' } };
  },
  'POST /api/v1/governance/reviews/{uuid}/decisions': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { subjectId: world.ids.genericUuid, decision: 'retain', reason: '' } };
    const created = await apiJson(world, 'admin', 'POST', '/api/v1/governance/reviews', {
      title: 'fixture decision ' + randomUUID(), periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent',
    });
    const id = created.data.review.id;
    const snap = await apiJson(world, 'admin', 'POST', `/api/v1/governance/reviews/${id}/snapshot`, {
      userIds: ['requester'], reason: 'fixture',
    });
    if (snap.status !== 200) throw new Error(`snapshot: ${snap.status} ${snap.text}`);
    const subject = snap.data.subjects.find((item) => item.user_id === 'requester');
    return {
      path: `/api/v1/governance/reviews/${id}/decisions`,
      body: { subjectId: subject.id, decision: 'retain', reason: '' },
    };
  },
  'POST /api/v1/governance/reviews/{uuid}/complete': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { reason: 'fixture' } };
    const created = await apiJson(world, 'admin', 'POST', '/api/v1/governance/reviews', {
      title: 'fixture complete ' + randomUUID(), periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent',
    });
    const id = created.data.review.id;
    const snap = await apiJson(world, 'admin', 'POST', `/api/v1/governance/reviews/${id}/snapshot`, {
      userIds: ['requester'], reason: 'fixture',
    });
    const subject = snap.data.subjects.find((item) => item.user_id === 'requester');
    const decided = await apiJson(world, 'agent', 'POST', `/api/v1/governance/reviews/${id}/decisions`, {
      subjectId: subject.id, decision: 'retain', reason: '',
    });
    if (decided.status !== 201 && decided.status !== 200) throw new Error(`decision: ${decided.status} ${decided.text}`);
    return { path: `/api/v1/governance/reviews/${id}/complete`, body: { reason: 'fixture' } };
  },
  'POST /api/v1/governance/reviews/{uuid}/cancel': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { reason: 'fixture' } };
    const created = await apiJson(world, 'admin', 'POST', '/api/v1/governance/reviews', {
      title: 'fixture cancel ' + randomUUID(), periodFrom: '2026-01-01T00:00:00.000Z',
      periodTo: '2026-02-01T00:00:00.000Z', supervisorId: 'agent',
    });
    const id = created.data.review.id;
    return { path: `/api/v1/governance/reviews/${id}/cancel`, body: { reason: 'fixture' } };
  },
  'POST /api/v1/retention/scan': { body: { automatic: false } },
  'POST /api/v1/governance/restore/verify': { body: {} },
  'PUT /api/v1/automation/draft': async (world) => {
    const row = await dbFirst(world, 'SELECT version FROM automation_draft WHERE id=1');
    return { body: { version: row.version, rules: [] } };
  },
  'POST /api/v1/automation/publish': async (world) => {
    const row = await dbFirst(world, 'SELECT version,rules FROM automation_draft WHERE id=1');
    if (row) {
      const published = await dbFirst(world, `SELECT r.checksum FROM automation_state s
        JOIN automation_revisions r ON r.revision=s.current_revision WHERE s.id=1`);
      if (published && published.checksum === sha256(row.rules)) {
        const alt = JSON.stringify([{
          id: randomUUID(), name: 'fixture rule', enabled: false, trigger: 'ticket.created', stop: false,
          conditions: {}, actions: { note: 'fixture' },
        }]);
        await world.companyApp.db.prepare('UPDATE automation_draft SET rules=? WHERE id=1').bind(alt).run();
      }
    }
    return { body: { draftVersion: row.version } };
  },
  'POST /api/v1/automation/scan': { body: { automatic: false } },
  'POST /api/v1/automation/draflow/scan': { body: {} },
  'POST /api/v1/inbox/read': {
    path: '/api/v1/inbox/read',
    body: { targetType: 'ticket', targetId: '' },
  },
  'POST /api/v1/approval-delegations': async (world, entry, who) => {
    const delegate = who === 'admin' ? 'agent' : 'admin';
    return {
      body: {
        delegateId: delegate,
        startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
        reason: 'fixture',
      },
    };
  },
  'POST /api/v1/approval-delegations/{uuid}/cancel': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { reason: 'fixture' } };
    const delegate = who === 'admin' ? 'agent' : 'admin';
    const created = await apiJson(world, who, 'POST', '/api/v1/approval-delegations', {
      delegateId: delegate,
      startsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 4 * 86_400_000).toISOString(), reason: 'fixture',
    });
    if (created.status !== 201) throw new Error(`fresh delegation: ${created.status} ${created.text}`);
    return {
      path: `/api/v1/approval-delegations/${created.data.targetId}/cancel`,
      body: { version: 1, reason: 'fixture' },
    };
  },
  'POST /api/v1/reply-templates': () => ({
    body: {
      scope: 'group', groupId: 'helpdesk', title: 'fixture template ' + randomUUID(), body: 'fixture body',
    },
  }),
  'PATCH /api/v1/reply-templates/{uuid36}': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 1, title: 'fixture updated', body: 'fixture updated body' } };
    const id = await freshTemplate(world, who === 'admin' ? 'admin' : 'agent');
    return {
      path: `/api/v1/reply-templates/${id}`,
      body: { version: 1, title: 'fixture updated', body: 'fixture updated body' },
    };
  },
  'PUT /api/v1/fulfillment-templates/{item}': {
    body: { revision: 1, subjectField: 'subject', tasks: [] },
  },
  'PATCH /api/v1/integrations/ai/preferences': { body: { enabled: true } },
  'POST /api/v1/integrations/ai/search': { body: { query: 'fixture' } },
  'POST /api/v1/integrations/idp/assertions': {
    body: {
      subject: 'fixture-subject', email: 'requester@example.test', displayName: 'Fixture Subject',
      audience: 'surf-local', nonce: 'nonce-' + randomUUID(), redirectUri: 'http://localhost:8794/callback',
      ttlSeconds: 300,
    },
  },
  'PATCH /api/v1/integrations/connections/{source}': { body: { status: 'available' } },
  'POST /api/v1/integrations/email/inbound': {
    body: {
      from: 'requester@example.test', subject: 'fixture email', text: 'fixture body',
      messageId: 'fixture-' + randomUUID(),
    },
  },
  'POST /api/v1/integrations/deliveries/process': { body: { limit: 1, maxAttempts: 1 } },
  'POST /api/v1/integrations/jobs': { body: { limit: 1 } },
  'POST /api/v1/integrations/okta/jobs': () => ({
    body: {
      operationKey: 'fixture-' + randomUUID(), kind: 'asset.sync',
      payload: { externalId: 'fixture', assetTag: 'FIX-' + randomUUID().slice(0, 8), name: 'fixture' },
    },
  }),
  'POST /api/v1/integrations/entra/jobs': () => ({
    body: {
      operationKey: 'fixture-' + randomUUID(), kind: 'asset.sync',
      payload: { externalId: 'fixture', assetTag: 'FIX-' + randomUUID().slice(0, 8), name: 'fixture' },
    },
  }),
  'POST /api/v1/integrations/asset-sync/jobs': () => ({
    body: {
      operationKey: 'fixture-' + randomUUID(), kind: 'asset.sync',
      payload: { externalId: 'fixture', assetTag: 'FIX-' + randomUUID().slice(0, 8), name: 'fixture' },
    },
  }),
  'POST /api/v1/integrations/okta/jobs/process': { body: {} },
  'POST /api/v1/integrations/entra/jobs/process': { body: {} },
  'POST /api/v1/integrations/asset-sync/jobs/process': { body: {} },
  'POST /api/v1/integrations/jobs/process': { body: { limit: 1 } },
  'POST /api/v1/integrations/scim/{source}/sync': { body: { dryRun: true, users: [] } },
});


async function freshOncallGroup(world) {
  const group = await freshGroup(world);
  const startsAt = new Date(Date.now() + 3_600_000).toISOString();
  const created = await apiJson(world, 'admin', 'PUT', `/api/v1/oncall/${group}`, {
    memberIds: ['agent'], shiftDays: 7, startsAt, active: true,
  });
  if (created.status !== 201) throw new Error(`fresh oncall: ${created.status} ${created.text}`);
  return group;
}

function freeWindow(world, rows, people, daysMin = 5, daysMax = 340) {
  const base = Date.UTC(2099, 0, 1);
  for (let day = daysMin; day <= daysMax; day += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      const startMs = base + day * 86_400_000 + hour * 3_600_000;
      const endMs = startMs + 2 * 3_600_000;
      const clash = rows.some((row) => Date.parse(row.ends_at ?? row.endsAt) > startMs
        && Date.parse(row.starts_at ?? row.startsAt) < endMs
        && (row.user_id === undefined
          ? people.includes(row.delegator_id)
          : people.includes(row.user_id) || people.includes(row.stand_in_id)));
      if (!clash) return { startsAt: new Date(startMs).toISOString(), endsAt: new Date(endMs).toISOString() };
    }
  }
  throw new Error('no free fixture window');
}

async function freeAbsenceWindow(world, userId, standInId) {
  const rows = await dbAll(world,
    "SELECT user_id,stand_in_id,starts_at,ends_at FROM agent_absences WHERE state='active'");
  const people = [...new Set([userId, standInId])];
  const { startsAt, endsAt } = freeWindow(world, rows, people);
  return { startsAt, endsAt };
}

async function freeDelegationWindow(world, delegatorId) {
  const rows = await dbAll(world,
    "SELECT delegator_id,starts_at,ends_at FROM catalog_approval_delegations WHERE state='active'")
    .then((list) => list.map((row) => ({ ...row, user_id: row.delegator_id, start: row.starts_at, end: row.ends_at })));
  const mapped = rows.map((row) => ({ ...row, user_id: row.delegator_id, stand_in_id: '__none__' }));
  const { startsAt, endsAt } = freeWindow(world, mapped, [delegatorId]);
  return { startsAt, endsAt };
}

let catalogFormCounter = 0;
function freshCatalogForm() {
  const base = additionalForms().find((form) => form.itemId === 'trial-laptop');
  if (!base) throw new Error('trial-laptop form missing');
  catalogFormCounter += 1;
  let number = catalogFormCounter;
  let suffix = '';
  for (let index = 0; index < 8; index += 1) {
    suffix = String.fromCharCode(97 + (number % 26)) + suffix;
    number = Math.floor(number / 26);
  }
  return { ...base, itemId: 'fixture-' + suffix };
}

async function freshCatalogItem(world) {
  const form = freshCatalogForm();
  const created = await apiJson(world, 'admin', 'POST', '/api/v1/catalog-designer', form);
  if (created.status !== 201) throw new Error(`fresh catalog: ${created.status} ${created.text}`);
  return { ...form, draft: created.data.draft };
}

function draflowDefinition(id, revision = 1) {
  return {
    schema: 'draflow.automation', schemaVersion: 1, id, revision,
    event: 'waiting_user',
    wait: { afterMs: 86400000, key: 'record', cancel: { event: 'replied', key: 'record' } },
    operation: 'notice',
    arguments: { body: { value: 'ご確認のうえ、チケットにご返信ください。' } },
  };
}

async function freshDraflow(world, kind) {
  const id = randomUUID();
  if (kind === 'save') return { id, version: 0, definition: draflowDefinition(id, 1) };
  const saved = await apiJson(world, 'admin', 'POST', '/api/v1/automation/draflow/save', {
    id, version: 0, definition: draflowDefinition(id, 1),
  });
  if (saved.status !== 200) throw new Error(`fresh draflow save: ${saved.status} ${saved.text}`);
  if (kind === 'publish') return { id, version: 1, definition: draflowDefinition(id, 1) };
  const published = await apiJson(world, 'admin', 'POST', '/api/v1/automation/draflow/publish', {
    id, version: 1, definition: draflowDefinition(id, 1),
  });
  if (published.status !== 200) throw new Error(`fresh draflow publish: ${published.status} ${published.text}`);
  return { id, version: 2 };
}

async function freshReplyTemplate(world, createdBy, groupId) {
  const created = await apiJson(world, createdBy, 'POST', '/api/v1/reply-templates', {
    scope: 'group', groupId, title: 'fixture template ' + randomUUID(), body: 'fixture body',
  });
  if (created.status !== 201) throw new Error(`fresh reply template: ${created.status} ${created.text}`);
  return created.data.targetId ?? created.data.template?.id ?? created.data.id;
}

async function freshDevDelivery(world) {
  const eventId = 'fixture-event:' + randomUUID();
  const messageId = randomUUID();
  const now = new Date().toISOString();
  await world.devApp.db.batch([
    world.devApp.db.prepare(`INSERT INTO delivery_events
      (id,event_type,aggregate_type,aggregate_id,actor_id,payload,dedupe_key,created_at)
      VALUES (?,'ticket.created','ticket',?, 'requester','{}',?,?)`).bind(
      eventId, 'c0000000-0000-4000-8000-000000000001', 'fixture:' + eventId, now),
    world.devApp.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,created_at,updated_at)
      VALUES (?,?, 'email','requester','佐藤 美咲','requester@example.test','s','b','ticket',?,'label',?, 'failed',1,?,?,?)`).bind(
      messageId, eventId, 'c0000000-0000-4000-8000-000000000001', 'fixture-msg:' + messageId, now, now, now),
  ]);
  return messageId;
}

async function seedExternalApproval(world) {
  const db = world.devApp.db;
  const max = (await db.prepare('SELECT coalesce(max(version),0) AS version FROM assist_external_approvals').first()).version;
  const next = max + 1;
  const event = randomUUID();
  const now = new Date().toISOString();
  const scope = JSON.stringify({ reply: [
    'title','description','kind','category','articles.id','articles.version','articles.title','articles.body',
  ] });
  await db.batch([
    db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
      VALUES (?,?,?,?,?,?,?,?,'{}')`).bind(
      event, 'admin', randomUUID(), 'assist.external.approve', 'openai', 'a'.repeat(64), randomUUID(), now),
    db.prepare(`INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at) VALUES (?,?,?,?,?,?,?)`).bind(
      next, 'openai', 'https://api.openai.com/v1/chat/completions', 'gpt-6.1-terra', scope, event, now),
  ]);
  return next;
}

async function freshRuntimeRequest(world, requester = 'requester') {
  const db = world.companyApp.db;
  const original = (await db.prepare('SELECT manager_id FROM users WHERE id=?').bind(requester).first()).manager_id;
  await db.prepare('UPDATE users SET manager_id=NULL WHERE id=?').bind(requester).run();
  try {
    const created = await apiJson(world, requester === 'requester' ? 'owner' : requester, 'POST', '/api/v1/requests', {
      itemId: 'trial-laptop', revision: 1,
      answers: { subject: '佐藤 美咲', phone: '000-1111', device: 'model-B', start: '2029-01-03', delivery: '手渡し' },
    });
    if (created.status !== 201) throw new Error(`fresh runtime request: ${created.status} ${created.text}`);
    await db.prepare('UPDATE users SET manager_id=? WHERE id=?').bind(original, requester).run();
    return created.data.targetId;
  } catch (error) {
    await db.prepare('UPDATE users SET manager_id=? WHERE id=?').bind(original, requester).run();
    throw error;
  }
}

Object.assign(OVERRIDES, {
  'POST /api/v1/channel-replies': async (world) => {
    const ticket = await freshTicket(world, {
      requester: 'requester', group: 'helpdesk', assignee: null, status: 'open', incident: true, version: 1,
    });
    return {
      body: {
        body: 'fixture channel reply', channel: 'teams', channelCompany: 'alpha',
        messageId: 'fixture-' + randomUUID(), inReplyTo: `case:${ticket}:1`,
      },
    };
  },
  'POST /api/v1/tickets/{uuid}/route': async (world) => {
    const ticket = await freshTicket(world, {
      requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', category: 'network',
    });
    return { path: `/api/v1/tickets/${ticket}/route`, body: {} };
  },
  'POST /api/v1/tickets/{anyId}/work-jobs': () => ({
    body: { kind: 'local_notice', summary: 'fixture job ' + randomUUID(), payload: {} },
  }),
  'POST /api/v1/inbox/read': async (world, entry, who, { prepare }) => {
    let targetType = 'ticket';
    let targetId = world.ids.ticket;
    if (prepare) {
      let list = await apiJson(world, who, 'GET', '/api/v1/inbox');
      let items = list.data?.items ?? [];
      if (!items.length && who === 'other') {
        const created = await apiJson(world, 'other', 'POST', '/api/v1/requests', {
          itemId: 'pc-loan', revision: 1,
          answers: { model: 'Windows ノート', startDate: '2027-02-01', pickup: '東京本社', reason: 'fixture' },
        });
        if (created.status !== 201) throw new Error(`inbox request: ${created.status} ${created.text}`);
        list = await apiJson(world, who, 'GET', '/api/v1/inbox');
        items = list.data?.items ?? [];
      }
      if (items.length) {
        targetType = items[0].type;
        targetId = items[0].targetId;
      }
    }
    return { body: { targetType, targetId } };
  },
  'POST /api/v1/approval-delegations': async (world, entry, who) => {
    const delegate = who === 'admin' ? 'agent' : 'admin';
    const window = await freeDelegationWindow(world, world.userIds[who]);
    return { body: { delegateId: delegate, ...window, reason: 'fixture' } };
  },
  'POST /api/v1/approval-delegations/{uuid}/cancel': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      const id = await freshActiveDelegation(world, 'agent');
      return { path: `/api/v1/approval-delegations/${id}/cancel`, body: { version: 1, reason: 'fixture' } };
    }
    const id = await freshActiveDelegation(world, who);
    return {
      path: `/api/v1/approval-delegations/${id}/cancel`,
      body: { version: 1, reason: 'fixture' },
    };
  },
  'POST /api/v1/absences': async (world, entry, who) => {
    const userId = world.userIds[who];
    const standInId = who === 'agent' ? 'platform-agent' : who === 'outsider' ? 'agent' : 'platform-agent';
    const window = await freeAbsenceWindow(world, userId, standInId);
    return { body: { standInId, ...window, reason: 'fixture', handover: false } };
  },
  'POST /api/v1/absences/{anyId}/cancel': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return { path: `/api/v1/absences/${world.ids.absence}/cancel`, body: { version: 1 } };
    }
    const window = await freeAbsenceWindow(world, 'agent', 'platform-agent');
    const created = await apiJson(world, 'admin', 'POST', '/api/v1/absences', {
      userId: 'agent', standInId: 'platform-agent', ...window, reason: 'fixture', handover: false,
    });
    if (created.status !== 201) throw new Error(`fresh absence: ${created.status} ${created.text}`);
    return { path: `/api/v1/absences/${created.data.targetId}/cancel`, body: { version: 1 } };
  },
  'PUT /api/v1/oncall/{directory}': async (world, entry, who, { prepare }) => {
    const group = prepare ? await freshOncallGroup(world) : 'helpdesk';
    return {
      path: `/api/v1/oncall/${group}`,
      body: {
        version: 1, memberIds: ['agent'], shiftDays: 7,
        startsAt: new Date(Date.now() + 3_600_000).toISOString(), active: true,
      },
    };
  },
  'POST /api/v1/reports/monthly': async (world) => {
    const month = await unusedMonth(world);
    return { body: { month } };
  },
  'POST /api/v1/reports/monthly/retry': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { month: '2024-01' } };
    const user = await freshUser(world);
    const email = user + '@example.test';
    const now = new Date().toISOString();
    const month = await unusedMonth(world);
    await world.companyApp.db.prepare(`INSERT INTO report_recipients
      (user_id,active,version,updated_by,created_at,updated_at) VALUES (?,1,1,'admin',?,?)`)
      .bind(user, now, now).run();
    await world.companyApp.db.prepare(
      "UPDATE delivery_destinations SET active=0 WHERE user_id=? AND channel='email'").bind(user).run();
    const fixed = await apiJson(world, 'admin', 'POST', '/api/v1/reports/monthly', { month });
    if (fixed.status !== 201) throw new Error(`monthly fix: ${fixed.status} ${fixed.text}`);
    await world.companyApp.db.prepare(`INSERT INTO delivery_destinations
      (user_id,channel,address,active,updated_at) VALUES (?,'email',?,1,?)
      ON CONFLICT(user_id,channel) DO UPDATE SET address=excluded.address,active=1,updated_at=excluded.updated_at`)
      .bind(user, email, now).run();
    return { body: { month } };
  },
  'PUT /api/v1/reports/monthly/recipients/{directory}': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return { path: '/api/v1/reports/monthly/recipients/grant-target', body: { active: true, version: 1 } };
    }
    const user = await freshUser(world);
    const now = new Date().toISOString();
    await world.companyApp.db.prepare(`INSERT INTO report_recipients
      (user_id,active,version,updated_by,created_at,updated_at) VALUES (?,0,1,'admin',?,?)`)
      .bind(user, now, now).run();
    return { path: `/api/v1/reports/monthly/recipients/${user}`, body: { active: true, version: 1 } };
  },
  'POST /api/v1/automation/draflow/save': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { id: randomUUID(), version: 0, definition: draflowDefinition(randomUUID(), 1) } };
    return { body: await freshDraflow(world, 'save') };
  },
  'POST /api/v1/automation/draflow/publish': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { id: randomUUID(), version: 1, definition: draflowDefinition(randomUUID(), 1) } };
    return { body: await freshDraflow(world, 'publish') };
  },
  'POST /api/v1/automation/draflow/restore': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { id: randomUUID(), version: 1, from: 1 } };
    const fresh = await freshDraflow(world, 'restore');
    return { body: { id: fresh.id, version: fresh.version, from: 1 } };
  },
  'POST /api/v1/automation/draflow/pause': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { id: randomUUID(), version: 1 } };
    const fresh = await freshDraflow(world, 'pause');
    return { body: { id: fresh.id, version: fresh.version } };
  },
  'POST /api/v1/reply-templates': async (world, entry, who) => {
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    return { body: { scope: 'group', groupId, title: 'fixture template ' + randomUUID(), body: 'fixture body' } };
  },
  'PATCH /api/v1/reply-templates/{uuid36}': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 1, title: 'fixture updated', body: 'fixture updated body' } };
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    const createdBy = who === 'admin' ? 'admin' : who === 'outsider' ? 'outsider' : 'agent';
    const id = await freshReplyTemplate(world, createdBy, groupId);
    return {
      path: `/api/v1/reply-templates/${id}`,
      body: { version: 1, title: 'fixture updated', body: 'fixture updated body' },
    };
  },
  'PUT /api/v1/fulfillment-templates/{item}': async (world) => {
    const row = await dbFirst(world,
      "SELECT coalesce(max(revision),0) AS revision FROM fulfillment_templates WHERE item_id='onboarding'");
    return {
      body: {
        revision: row.revision,
        subjectField: null,
        tasks: [{
          key: 'fixture-task', title: 'Fixture task', groupId: 'helpdesk',
          dueField: 'approval', dueOffset: 1, check: 'none', note: '',
        }],
      },
    };
  },
  'PUT /api/v1/assist/mode': async (world) => {
    const row = await world.devApp.db.prepare(
      'SELECT version,mode FROM assist_modes ORDER BY version DESC LIMIT 1').first();
    return {
      app: 'dev',
      body: { version: row.version, mode: row.mode === 'shadow' ? 'normal' : 'shadow' },
    };
  },
  'PUT /api/v1/assist/external': async (world, entry, who, { prepare }) => {
    let version = (await world.devApp.db.prepare(
      'SELECT coalesce(max(version),0) AS version FROM assist_external_approvals').first()).version;
    if (prepare) version = await seedExternalApproval(world);
    return { app: 'dev', body: { version, provider: 'openai', purposes: [], items: {} } };
  },
  'POST /api/v1/integrations/email/inbound': () => ({
    body: {
      from: 'requester@example.test', subject: 'fixture email', text: 'fixture body',
      messageId: 'fixture-' + randomUUID(),
    },
  }),
  'POST /api/v1/integrations/scim/{source}/sync': {
    path: '/api/v1/integrations/scim/scim-okta/sync',
    body: { dryRun: true, users: [{ externalId: 'fixture-scim', email: 'scim-fixture@example.test', displayName: 'SCIM Fixture', active: true }] },
  },
  'POST /api/v1/integrations/deliveries/{uuid}/retry': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: {} };
    const id = await freshDevDelivery(world);
    return { path: `/api/v1/integrations/deliveries/${id}/retry`, body: {} };
  },
  'POST /api/v1/catalog-designer': () => ({ body: freshCatalogForm() }),
  'PUT /api/v1/catalog-designer/{item}/draft': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 0 } };
    const form = await freshCatalogItem(world);
    const { itemId, draft, ...content } = form;
    return {
      path: `/api/v1/catalog-designer/${itemId}/draft`,
      body: { version: draft.version, ...content },
    };
  },
  'DELETE /api/v1/catalog-designer/{item}/draft': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 1 } };
    const form = await freshCatalogItem(world);
    return { path: `/api/v1/catalog-designer/${form.itemId}/draft`, body: { version: 1 } };
  },
  'POST /api/v1/catalog-designer/{item}/preview': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { requesterId: 'requester', source: 'published', answers: {} } };
    const form = await freshCatalogItem(world);
    return {
      path: `/api/v1/catalog-designer/${form.itemId}/preview`,
      body: { requesterId: 'requester', source: 'draft', version: form.draft.version, answers: {} },
    };
  },
  'POST /api/v1/catalog-designer/{item}/publish': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { draftVersion: 1, expectedRevision: 0 } };
    const form = await freshCatalogItem(world);
    return {
      path: `/api/v1/catalog-designer/${form.itemId}/publish`,
      body: { draftVersion: form.draft.version, expectedRevision: 0 },
    };
  },
  'POST /api/v1/catalog-designer/{item}/restore': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { revision: 1, mode: 'draft' } };
    const form = await freshCatalogItem(world);
    const published = await apiJson(world, 'admin', 'POST', `/api/v1/catalog-designer/${form.itemId}/publish`, {
      draftVersion: form.draft.version, expectedRevision: 0,
    });
    if (published.status !== 200) throw new Error(`fresh publish: ${published.status} ${published.text}`);
    return {
      path: `/api/v1/catalog-designer/${form.itemId}/restore`,
      body: { revision: 1, mode: 'draft' },
    };
  },
  'POST /api/v1/desk/labels': () => ({
    body: { name: 'fixture-label-' + randomUUID().slice(0, 8), color: '#467DB0' },
  }),
  'POST /api/v1/desk/article-drafts': () => ({
    body: {
      title: 'fixture draft ' + randomUUID().slice(0, 8), category: 'IT', body: 'fixture body',
      visibility: 'company', policyLinks: [],
    },
  }),
  'PATCH /api/v1/desk/article-drafts/{uuid}': async (world, entry, who, { prepare }) => {
    const fixture = await freshArticleDraft(world, prepare ? who : 'agent', false);
    return {
      path: `/api/v1/desk/article-drafts/${fixture.id}`,
      body: { version: fixture.version, title: 'fixture updated', body: 'fixture updated body', category: 'IT', visibility: 'company', policyLinks: [] },
    };
  },
  'POST /api/v1/desk/article-drafts/{uuid}/submit': async (world, entry, who, { prepare }) => {
    const fixture = await freshArticleDraft(world, prepare ? who : 'agent', false);
    return { path: `/api/v1/desk/article-drafts/${fixture.id}/submit`, body: { version: fixture.version, reviewerId: 'admin', note: '' } };
  },
  'POST /api/v1/desk/article-drafts/{uuid}/review': async (world) => {
    const fixture = await freshArticleDraft(world, 'agent', true);
    return {
      path: `/api/v1/desk/article-drafts/${fixture.id}/review`,
      body: { version: fixture.version, decision: 'approve', note: '', visibility: 'company' },
    };
  },
  'POST /api/v1/desk/article-reviews/{uuid}': async (world) => {
    const fixture = await freshArticleDraft(world, 'agent', true);
    return {
      path: `/api/v1/desk/article-reviews/${fixture.id}`,
      body: { version: fixture.version, decision: 'approve', note: '', visibility: 'company' },
    };
  },
  'POST /api/v1/tickets/{uuid}/handover': async (world) => {
    const ticket = await freshTicket(world, {
      requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'open', incident: true, version: 1,
    });
    return { path: `/api/v1/tickets/${ticket}/handover`, body: { version: 1, groupId: 'platform', assigneeId: null, note: 'fixture' } };
  },
  'POST /api/v1/tickets/{uuid}/related': async (world) => {
    const source = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    const target = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    return { path: `/api/v1/tickets/${source}/related`, body: { ticketId: target, version: 1, relatedVersion: 1 } };
  },
  'DELETE /api/v1/tickets/{uuid}/related': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return { path: `/api/v1/tickets/${world.ids.ticket}/related`, body: { ticketId: world.ids.ticket2, version: 1, relatedVersion: 1, linkId: world.ids.genericUuid } };
    }
    const source = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    const target = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    const linked = await apiJson(world, 'admin', 'POST', `/api/v1/tickets/${source}/related`, {
      ticketId: target, version: 1, relatedVersion: 1,
    });
    if (linked.status !== 200) throw new Error(`fresh related: ${linked.status} ${linked.text}`);
    const [first, second] = [source, target].sort();
    const row = await dbFirst(world,
      'SELECT event_id FROM surf_current_links WHERE first_id=? AND second_id=?', first, second);
    return {
      path: `/api/v1/tickets/${source}/related`,
      body: { ticketId: target, version: 1, relatedVersion: 1, linkId: row.event_id },
    };
  },
  'POST /api/v1/tickets/{uuid}/accept': async (world) => {
    const ticket = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: null, status: 'open', version: 1 });
    return { path: `/api/v1/tickets/${ticket}/accept`, body: {} };
  },
  'POST /api/v1/tickets/{uuid}/resolution': async (world) => {
    const ticket = await freshTicket(world, {
      requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'resolved', resolved: true, version: 1,
    });
    return { path: `/api/v1/tickets/${ticket}/resolution`, body: { action: 'confirm', version: 1 } };
  },
  'PATCH /api/v1/tickets/{uuid}/labels': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { version: 1, labelIds: [] } };
    const ticket = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    return { path: `/api/v1/tickets/${ticket}/labels`, body: { version: 1, labelIds: [] } };
  },
  'GET /api/v1/tickets/{uuid}/merge': async (world) => {
    const pair = await cachedFreshMergePair(world);
    return {
      path: `/api/v1/tickets/${pair.source}/merge`,
      query: { targetId: pair.target },
    };
  },
  'POST /api/v1/tickets/{uuid}/merge': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      const pair = await cachedFreshMergePair(world);
      return {
        path: `/api/v1/tickets/${pair.source}/merge`,
        body: { targetId: pair.target, sourceVersion: 1, targetVersion: 1, reason: 'fixture' },
      };
    }
    const source = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    const target = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    return {
      path: `/api/v1/tickets/${source}/merge`,
      body: { targetId: target, sourceVersion: 1, targetVersion: 1, reason: 'fixture' },
    };
  },
  'POST /api/v1/tickets/{uuid}/article-draft': async (world) => {
    const ticket = await freshTicket(world, {
      requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'resolved', resolved: true, version: 1,
    });
    return { path: `/api/v1/tickets/${ticket}/article-draft`, body: {} };
  },
  'POST /api/v1/tickets/{uuid}/survey': async (world) => {
    const ticket = await freshTicket(world, {
      requester: 'requester', group: 'helpdesk', assignee: 'agent', status: 'resolved', resolved: true, version: 1,
    });
    return { path: `/api/v1/tickets/${ticket}/survey`, body: { rating: 5, comment: '' } };
  },
  'POST /api/v1/changes': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        body: {
          title: 'fixture change ' + randomUUID(), purpose: 'test', impact: 'test', risk: 'low',
          implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
          plannedStart: new Date(Date.now() + 86_400_000).toISOString(),
          plannedEnd: new Date(Date.now() + 172_800_000).toISOString(),
          ticketId: world.ids.ticket, assetIds: [ASSET_ID],
          ownerId: 'agent', approverId: 'admin', reviewerId: 'service-owner', reason: 'fixture',
        },
      };
    }
    let ticketId = world.ids.ticket;
    let assetId = world.ids.asset;
    let ownerId = 'agent';
    let approverId = 'admin';
    if (world.userIds[who] === 'admin') {
      ownerId = 'admin';
      approverId = 'agent';
      const asset = await freshAsset(world, 'helpdesk');
      assetId = asset;
      ticketId = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    } else if (who === 'outsider') {
      ownerId = 'platform-agent';
      approverId = 'admin';
      const createdAsset = await apiJson(world, 'admin', 'POST', '/api/v1/assets', {
        assetTag: 'PLAT-' + randomUUID().slice(0, 8), name: 'platform fixture asset',
        category: 'device', status: 'in_stock', groupId: 'platform',
      });
      if (createdAsset.status !== 201) throw new Error(`platform asset: ${createdAsset.status} ${createdAsset.text}`);
      assetId = createdAsset.data.targetId ?? createdAsset.data.id;
      ticketId = await freshTicket(world, {
        requester: 'requester', group: 'platform', assignee: 'platform-agent', version: 1,
      });
    } else {
      const asset = await freshAsset(world, 'helpdesk');
      assetId = asset;
      ticketId = await freshTicket(world, { requester: 'requester', group: 'helpdesk', assignee: 'agent', version: 1 });
    }
    return {
      body: {
        title: 'fixture change ' + randomUUID(), purpose: 'test', impact: 'test', risk: 'low',
        implementationPlan: 'plan', testPlan: 'test', backoutPlan: 'backout',
        plannedStart: new Date(Date.now() + 86_400_000).toISOString(),
        plannedEnd: new Date(Date.now() + 172_800_000).toISOString(),
        ticketId, assetIds: [assetId], ownerId, approverId, reviewerId: 'service-owner', reason: 'fixture',
      },
    };
  },
  'POST /api/v1/assets/{uuid}/lifecycle': async (world) => {
    const asset = await freshCountAsset(world, { status: 'maintenance' });
    return { path: `/api/v1/assets/${asset.id}/lifecycle`, body: { mode: 'restock', version: 1, reason: 'fixture', location: '東京' } };
  },
  'POST /api/v1/assets/import': (world, entry, who) => {
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    return {
      body: {
        csv: '資産ID,名称,分類,状態,担当グループ\nROLE-' + randomUUID().slice(0, 8) + ',fixture imported,device,in_stock,' + groupId + '\n',
        hasHeader: true, defaultGroupId: groupId,
      },
    };
  },
  'POST /api/v1/assets/import/preview': (world, entry, who) => {
    const groupId = who === 'outsider' ? 'platform' : 'helpdesk';
    return {
      body: {
        csv: '資産ID,名称,分類,状態,担当グループ\nROLE-' + randomUUID().slice(0, 8) + ',fixture preview,device,in_stock,' + groupId + '\n',
        hasHeader: true, defaultGroupId: groupId,
      },
    };
  },
  'POST /api/v1/requests/{uuid}/route': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        path: `/api/v1/requests/${world.ids.heldRoute ?? world.ids.request}/route`,
        body: { version: 1, approverId: 'manager', reason: 'fixture' },
      };
    }
    const id = await freshRuntimeRequest(world, 'requester');
    return { path: `/api/v1/requests/${id}/route`, body: { version: 1, approverId: 'manager', reason: 'fixture' } };
  },
  'POST /api/v1/tickets/{uuid}/equipment': async (world, entry, who, { prepare }) => {
    if (!prepare && !['other', 'outsider'].includes(who)) {
      return { body: { kind: 'pc', mode: 'receive', version: 1, location: 'fixture' } };
    }
    if (!['owner', 'agent', 'admin'].includes(who)) {
      const fixture = await freshLoanFixture(world, 'owner');
      return {
        path: `/api/v1/tickets/${fixture.parent}/equipment`,
        body: { kind: 'pc', mode: 'receive', version: 1, location: 'fixture location' },
      };
    }
    const fixture = await freshLoanFixture(world, who);
    return who === 'owner'
      ? {
        path: `/api/v1/tickets/${fixture.parent}/equipment`,
        body: { kind: 'pc', mode: 'receive', version: 1, location: 'fixture location' },
      }
      : {
        path: `/api/v1/tickets/${fixture.parent}/equipment`,
        body: { kind: 'pc', mode: 'reserve', version: 1, assetTag: fixture.asset.asset_tag },
      };
  },
  'POST /api/v1/tickets/{uuid}/device-work': async (world, entry, who, { prepare }) => {
    const body = { version: 1, mode: 'inspect', fault: 'none' };
    if ((!prepare && who !== 'outsider') || (prepare && !['agent', 'admin'].includes(who))) return { body };
    const ticket = await freshDeviceFixture(world);
    return { path: `/api/v1/tickets/${ticket}/device-work`, body };
  },
  'POST /api/v1/tickets/{uuid}/contract-work': async (world, entry, who, { prepare }) => {
    const body = { version: 1, mode: 'execute', fault: 'none', reason: '' };
    if ((!prepare && who !== 'agent') || (prepare && !['outsider', 'admin'].includes(who))) return { body };
    const ticket = await freshContractFixture(world);
    return { path: `/api/v1/tickets/${ticket}/contract-work`, body };
  },
  'POST /api/v1/policies/{uuid}/auto-reply': async (world, entry, who, { prepare }) => {
    if (!prepare) {
      return {
        path: `/api/v1/policies/${world.ids.policyDraft}/auto-reply`,
        body: { ordinal: 1, seq: 0, sha: 'a'.repeat(64), enabled: true },
      };
    }
    const fresh = await freshPolicyDraft(world, { code: 'ROLE-AR-' + randomUUID().slice(0, 8) });
    const approved = await apiJson(world, 'agent', 'POST', `/api/v1/policies/${fresh.id}/decision`, {
      outcome: 'approved', reason: '',
      sha256: sha256(fresh.bytes), bodySha256: sha256(fresh.body),
    });
    if (approved.status !== 200) throw new Error(`auto-reply policy approve: ${approved.status} ${approved.text}`);
    const detail = await apiJson(world, 'admin', 'GET', `/api/v1/policies/${fresh.id}`);
    const grants = detail.data?.grants ?? [];
    if (!grants.length) throw new Error(`auto-reply grants missing: ${detail.status} ${detail.text.slice(0, 180)}`);
    const grant = grants[0];
    return {
      path: `/api/v1/policies/${fresh.id}/auto-reply`,
      body: { ordinal: grant.ordinal, seq: grant.seq ?? 0, sha: sha256(fresh.body), enabled: true },
    };
  },
  'POST /api/v1/tickets/{uuid}/assist': { body: { provider: 'local' } },
  'POST /api/v1/tickets/{uuid}/assist/policy-question': async (world, entry, who) => {
    if (!['owner', 'other'].includes(who)) {
      return { body: { token: 'a0000000-0000-4000-8000-000000000001', answer: 'human' } };
    }
    const fixture = await freshPolicyQuestionFixture(world);
    return {
      path: `/api/v1/tickets/${fixture.ticketId}/assist/policy-question`,
      body: { token: fixture.token, answer: fixture.answer },
    };
  },
  'POST /api/v1/tickets/{uuid}/assist/knowledge': {
    body: {
      version: 1, replyId: 'f0000000-0000-4000-8000-000000000001', preview: 'a'.repeat(64),
      mode: 'new', provider: 'local',
    },
  },
  'POST /api/v1/tickets/{uuid}/assist/outcome': {
    body: { version: 1, replyId: 'f0000000-0000-4000-8000-000000000001', outcome: 'unresolved' },
  },
  'POST /api/v1/tickets/{uuid}/assist/dialog': () => ({
    body: { version: 1, step: 1, action: 'human', answer: '', tried: '' },
  }),
  'POST /api/v1/tickets/{uuid}/assist/feedback': async (world, entry, who) => {
    if (!['agent', 'admin', 'outsider'].includes(who)) {
      return { body: { suggestionId: 'a0000000-0000-4000-8000-000000000001', feedback: 'helpful' } };
    }
    const fixture = await freshFeedbackFixture(world);
    return {
      path: `/api/v1/tickets/${fixture.ticketId}/assist/feedback`,
      body: { suggestionId: fixture.runId, feedback: 'helpful' },
    };
  },
  'POST /api/v1/tickets/{uuid}/assist/accept': async (world) => {
    // Denied people also need a real handoff: without one everybody gets 404.
    const ticketId = await freshAcceptFixture(world);
    return { path: `/api/v1/tickets/${ticketId}/assist/accept`, body: {} };
  },
  'POST /api/v1/requests/{uuid}/read-review': async (world, entry, who, { prepare }) => {
    if (!prepare) return { body: { client: 'monitor', revision: 'a'.repeat(64), decision: 'approve' } };
    const requestId = await freshRuntimeRequest(world, 'requester');
    const now = new Date().toISOString();
    await world.companyApp.db.prepare(`INSERT OR IGNORE INTO surf_request_read_holds(request_id,requester_id,version)
      VALUES (?, 'requester', 1)`).bind(requestId).run();
    const got = await apiJson(world, 'admin', 'GET', `/api/v1/requests/${requestId}`);
    const readReview = got.data?.request?.readReview;
    if (!readReview) throw new Error(`read-review fixture missing: ${got.status} ${got.text.slice(0,120)}`);
    return {
      path: `/api/v1/requests/${requestId}/read-review`,
      body: { client: 'monitor', revision: readReview.revision, decision: 'approve' },
    };
  },
});

export function basePlan(world, entry, who, override = {}) {
  const app = override.app ?? ((entry.auth === 'session' && entry.path.startsWith('/api/v1/integrations'))
    || ['chat-signature', 'mock-idp-assertion', 'mock-idp-session'].includes(entry.auth)
    ? 'dev' : 'company');
  const origin = app === 'dev' ? world.devOrigin : world.companyOrigin;
  const method = entry.method;
  let path = override.path ?? concretePath(world, entry);
  const headers = {};
  if (who !== 'none') headers.cookie = app === 'dev' ? world.cookies.dev[who] : world.cookies.company[who];
  let body;
  const rawBody = override.rawBody;
  const query = override.query;
  if (query) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === null) params.set(key, key === 'ticketId' ? world.ids.ticket : '');
      else params.set(key, String(value));
    }
    const text = params.toString();
    if (text) path += (path.includes('?') ? '&' : '?') + text;
  }
  if (method !== 'GET' && method !== 'HEAD') {
    headers.origin = origin;
    headers['idempotency-key'] = randomUUID();
    if (override.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(override.body);
    } else if (rawBody !== undefined) {
      headers['content-type'] = override.contentType ?? 'application/json';
      body = rawBody;
    } else if (entry.body === 'bytes') {
      headers['content-type'] = 'text/plain';
      body = 'fixture';
    } else if (Array.isArray(entry.body)) {
      headers['content-type'] = 'application/json';
      body = override.rawBody ?? JSON.stringify({});
    }
  }
  if (override.headers) Object.assign(headers, override.headers);
  return { app, origin, method, path, headers, body };
}

export async function planFor(world, entry, who, { prepare = false, claims = false, override = {} } = {}) {
  const key = `${entry.method} ${entry.path}`;
  let extra = {};
  if (typeof OVERRIDES[key] === 'function') {
    extra = await OVERRIDES[key](world, entry, who, { prepare });
  } else if (OVERRIDES[key]) {
    extra = { ...OVERRIDES[key] };
  }
  const plan = basePlan(world, entry, who, { ...extra, ...override });
  if (who !== 'none' && [
    'POST /api/v1/local/logout', 'POST /api/v1/auth/sso/logout',
  ].includes(key)) {
    plan.headers.cookie = await world.login(who, 'company');
  }
  if (claims) {
    Object.assign(plan.headers, {
      'x-user-id': 'admin',
      'x-surf-user': 'admin',
      'x-role': 'admin',
      'x-forwarded-user': 'admin',
      'x-forwarded-role': 'admin',
      'x-surf-role': 'admin',
    });
  }
  // Dedicated key entries receive their credential only in key-specific tests;
  // the role table sends only the person's screen session (or nothing).
  if (key === 'GET /api/v1/requests') {
    // already overridden
  }
  if ((key.includes('/scheduled/') || key === 'GET /api/v1/monitoring/status') && !plan.headers['x-surf-runner-company']) {
    plan.headers['x-surf-runner-company'] = 'alpha';
  }
  if (entry.auth === 'mock-idp-assertion') {
    plan.headers['content-type'] = 'application/json';
    plan.body = JSON.stringify({
      assertion: 'invalid.assertion', nonce: '12345678',
      redirectUri: 'http://localhost:8794/callback', audience: 'surf-local',
    });
  }
  if (entry.auth === 'chat-signature') {
    plan.headers['content-type'] = 'application/json';
    plan.body = JSON.stringify({
      type: 'event_callback', event_id: 'evt-' + randomUUID(),
      event: { type: 'message', user: 'U1', text: 'x', ts: '1' },
    });
  }
  if (entry.auth === 'external-key') {
    plan.headers.authorization = undefined;
  }
  if (entry.method === 'GET' && entry.auth === 'session' && /\/attachments\/[^/]+\/download$/.test(entry.path)) {
    const signHeaders = { ...plan.headers, origin: plan.origin, 'idempotency-key': randomUUID() };
    const signed = await requestViaHttp(plan.origin, 'POST', plan.path, signHeaders, undefined, world.keepAlive);
    if (signed.status === 200) {
      try {
        const url = new URL(JSON.parse(signed.text).download.url, plan.origin);
        const token = url.searchParams.get('token');
        if (token) plan.path += '?token=' + encodeURIComponent(token);
      } catch { /* leave without token */ }
    }
  }
  return plan;
}

export async function sendAs(world, entry, who, options = {}) {
  const plan = await planFor(world, entry, who, options);
  for (const key of Object.keys(plan.headers)) {
    if (plan.headers[key] === undefined) delete plan.headers[key];
  }
  const response = await requestViaHttp(plan.origin, plan.method, plan.path, plan.headers, plan.body, world.keepAlive);
  return { ...response, plan, app: plan.app === 'dev' ? world.devApp : world.companyApp };
}
