import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  createWorld, loadEntrypoints, requestViaHttp, KEYS, sha256,
} from './entrypoint-roles.support.mjs';
import { planFor } from './entrypoint-roles.plans.mjs';
import {
  freshCorrectionFixture, freshPolicyDraft, freshTicket,
} from './entrypoint-roles.plans.mjs';
import { EXPECTED_AUDIT, U, LABEL, SUPPORT, MONTHLY, prefix } from './entrypoint-audit.expected.mjs';
import { chatMessage, signChatEvent } from '../local/chat-signature.mjs';
import { seedImpact } from '../local/policy-impact-fixture.mjs';
import { client, settled, incident } from '../local/assist-shadow-fixture.mjs';
import { seedAssistShadow } from '../local/assist-shadow-fixture.mjs';
import { dialogueClient } from '../local/assist-dialog-fixture.mjs';
import { publishPolicy, publishSteps, openCase, quote } from '../local/assist-regulations-fixture.mjs';

const { ENTRYPOINTS } = await loadEntrypoints();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const AUDIT_TABLES = Object.freeze([
  'operations', 'access_events', 'governance_access_events',
  'surf_case_reads', 'surf_proposal_access', 'surf_draft_access', 'surf_report_reads',
]);
const SCIM_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCIM_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const SCIM_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const INVENTORY_COLUMNS = [
  '棚卸ID', '資産ID', '行版', '開始時使用者', '開始時部署', '開始時場所', '開始時管理先',
  '使用者', '部署', '場所', '管理先', '状態', '機器種別', '製品名・型番', 'シリアル',
  '照合', '確認記録', '実査結果', '実査メモ',
];

function entryKey(entry) { return `${entry.method} ${entry.path}`; }
function entryByKey(key) { return ENTRYPOINTS.find((entry) => entryKey(entry) === key); }

function rowShape(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return 'row must be an object';
  if (typeof row.store !== 'string') return 'row.store must be a string';
  if (row.store === 'operations') {
    if (typeof row.action !== 'string' || typeof row.actor !== 'string') return 'operation action/actor';
    if (!('target' in row)) return 'operation target';
    return null;
  }
  if (row.store === 'access_events') {
    if (typeof row.action !== 'string' || typeof row.reason !== 'string') return 'access action/reason';
    if (!('actor' in row) || !('target' in row)) return 'access actor/target';
    return null;
  }
  if (row.store === 'governance_access_events') {
    if (typeof row.action !== 'string' || typeof row.actor !== 'string'
      || typeof row.targetType !== 'string' || !('target' in row)) return 'governance row';
    return null;
  }
  if (row.store === 'receipt') {
    if (!['surf_case_reads', 'surf_proposal_access', 'surf_draft_access', 'surf_report_reads'].includes(row.table)) {
      return 'receipt table';
    }
    if (typeof row.action !== 'string' || !('actor' in row) || !('target' in row)) return 'receipt fields';
    return null;
  }
  return `unknown store ${row.store}`;
}

function checkTarget(actual, expected) {
  if (expected === null) return actual === null || actual === undefined;
  if (typeof expected === 'string') return actual === expected;
  return false;
}

function matchRow(expected, actual) {
  if (expected.store !== actual.store) return false;
  if (expected.table && expected.table !== actual.table) return false;
  if (expected.action !== actual.action) return false;
  if ((expected.actor ?? null) !== (actual.actor ?? null)) return false;
  if ('reason' in expected && expected.reason !== actual.reason) return false;
  if ('targetType' in expected && expected.targetType !== actual.targetType) return false;
  if ('result' in expected && expected.result !== actual.result) return false;
  if ('purpose' in expected && expected.purpose !== actual.purpose) return false;
  if (!checkTarget(actual.target ?? null, expected.target ?? null)) return false;
  return true;
}

function normalizeRow(table, row) {
  if (table === 'operations') {
    return { store: 'operations', action: row.action, actor: row.actor_id, target: row.target_id };
  }
  if (table === 'access_events') {
    return {
      store: 'access_events', action: row.action, actor: row.actor_id,
      reason: row.reason_code, target: row.target_id ?? null,
    };
  }
  if (table === 'governance_access_events') {
    return {
      store: 'governance_access_events', action: row.action, actor: row.actor_id,
      targetType: row.target_type, target: row.target_id ?? null,
    };
  }
  if (table === 'surf_case_reads') {
    return {
      store: 'receipt', table, action: `${row.kind}.${row.operation}`, actor: row.client_id,
      target: null, result: row.result, purpose: row.purpose,
    };
  }
  if (table === 'surf_proposal_access') {
    return {
      store: 'receipt', table, action: row.operation, actor: row.client_id,
      target: row.proposal_id ?? null, result: row.result, purpose: row.purpose,
    };
  }
  if (table === 'surf_draft_access') {
    return {
      store: 'receipt', table, action: row.operation, actor: row.client_id,
      target: row.draft_id ?? null, result: row.result, purpose: row.purpose,
    };
  }
  if (table === 'surf_report_reads') {
    return {
      store: 'receipt', table, action: 'summary', actor: row.client_id,
      target: null, purpose: row.purpose,
    };
  }
  return null;
}

function planUrl(plan) {
  return new URL(plan.path, plan.origin);
}

function planSegments(plan) {
  return planUrl(plan).pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
}

function planPathIds(plan) {
  return planSegments(plan).filter((part) => UUID_RE.test(part));
}

function planBody(plan) {
  if (!plan.body) return {};
  try {
    const value = JSON.parse(plan.body);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

async function resolveExpectedTarget({
  descriptor, store, action, entryKey, plan, responseJson, app,
}) {
  if (descriptor === null || typeof descriptor === 'string') return descriptor;
  if (!descriptor || typeof descriptor !== 'object') {
    throw new Error(`unsupported target descriptor: ${JSON.stringify(descriptor)}`);
  }
  const url = planUrl(plan);
  const segments = planSegments(plan);
  const pathIds = planPathIds(plan);
  const body = planBody(plan);
  const first = async (sql, ...args) => app.db.prepare(sql).bind(...args).first();
  const latestId = async (table, column = 'id') => {
    const row = await first(`SELECT ${column} AS id FROM ${table} ORDER BY rowid DESC LIMIT 1`);
    return row?.id ?? null;
  };

  if (descriptor.type === 'prefix') {
    if (action === 'automation.assist.review') return `assist-stop-${body.version}`;
    const marker = segments.indexOf('catalog-designer');
    if (marker >= 0 && segments[marker + 1]) return segments[marker + 1];
    if (typeof body.itemId === 'string') return body.itemId;
    throw new Error(`cannot resolve prefix target for ${action}`);
  }
  if (descriptor.type === 'support-proposal') {
    const marker = segments.indexOf('support-proposals');
    const value = marker >= 0 ? segments[marker + 1] : null;
    if (typeof value === 'string' && value.startsWith('support:')) return value;
    throw new Error(`cannot resolve support proposal target for ${entryKey}`);
  }
  if (descriptor.type === 'sha256') {
    if (action === 'integration.idp.assertion.issue' && typeof responseJson?.assertion === 'string') {
      return sha256(responseJson.assertion);
    }
    throw new Error(`cannot resolve digest target for ${action}`);
  }
  if (descriptor.type === 'label') {
    if (action === 'label.create' && typeof responseJson?.label?.id === 'string') {
      return responseJson.label.id;
    }
    if (typeof body.name === 'string') {
      return 'l-' + sha256(body.name.trim().toLocaleLowerCase()).slice(0, 24);
    }
    throw new Error(`cannot resolve label target for ${action}`);
  }
  if (descriptor.type === 'monthly-report') {
    if (action === 'report.monthly.export') {
      let month = url.searchParams.get('month');
      if (!month) {
        const row = await first('SELECT month FROM monthly_reports ORDER BY rowid DESC LIMIT 1');
        month = row?.month ?? null;
      }
      if (typeof month === 'string') return `monthly-report:${month}`;
    }
    if (action === 'report.monthly.retry' && typeof body.month === 'string') {
      return `monthly-report:${body.month}`;
    }
    if (action === 'report.monthly') {
      if (entryKey === 'POST /api/v1/scheduled/monthly-report') {
        const month = (await first('SELECT month FROM monthly_reports ORDER BY rowid DESC LIMIT 1'))?.month;
        if (typeof month === 'string') return `monthly-report:${month}`;
      }
      if (typeof body.month === 'string') return `monthly-report:${body.month}`;
    }
    throw new Error(`cannot resolve monthly target for ${entryKey}`);
  }
  if (descriptor.type !== 'uuid') {
    throw new Error(`unknown target descriptor: ${JSON.stringify(descriptor)}`);
  }

  // Exact targets for identifiers known before the request.
  if (action === 'inventory.export') return url.searchParams.get('campaign');
  if (action === 'policy.original.download') return pathIds.at(-1) ?? null;
  if (['attachment.download', 'attachment.download.issue', 'attachment.inspect'].includes(action)) {
    const match = /\/attachments\/([^/]+)\/(?:download|inspect)\/?$/.exec(url.pathname);
    if (match) return decodeURIComponent(match[1]);
  }
  if (action === 'attachment.upload') {
    if (typeof responseJson?.attachment?.id === 'string') return responseJson.attachment.id;
    return latestId('attachments');
  }
  if (action === 'governance.restore.read' || action === 'governance.restore.verify') {
    const row = await first('SELECT id FROM restore_reports ORDER BY generated_at DESC,id DESC LIMIT 1');
    return row?.id ?? null;
  }
  if (action === 'governance.external-returns.read') return url.searchParams.get('target');
  if (store === 'receipt' && (action === 'read' || action === 'create')) {
    if (action === 'create' && typeof responseJson?.id === 'string') return responseJson.id;
    if (entryKey.startsWith('GET /api/v1/external/incident-proposals')) {
      if (pathIds.length) return pathIds.at(-1);
      const ref = url.searchParams.get('externalRef');
      if (ref) {
        const row = await first('SELECT id FROM surf_incident_proposals WHERE external_ref=? ORDER BY rowid DESC LIMIT 1', ref);
        return row?.id ?? null;
      }
    }
    if (entryKey.startsWith('GET /api/v1/external/request-drafts')) {
      if (pathIds.length) return pathIds.at(-1);
      const ref = url.searchParams.get('externalRef');
      if (ref) {
        const row = await first('SELECT id FROM surf_request_drafts WHERE external_ref=? ORDER BY rowid DESC LIMIT 1', ref);
        return row?.id ?? null;
      }
    }
  }
  if (action === 'ticket.create') return latestId('tickets');
  if (action === 'integration.email.ticket.create') {
    if (typeof responseJson?.ticket?.id === 'string') return responseJson.ticket.id;
    if (typeof body.messageId === 'string') {
      const row = await first(
        "SELECT ticket_id AS id FROM integration_inbound_messages WHERE source='email' AND external_message_id=? ORDER BY rowid DESC LIMIT 1",
        body.messageId,
      );
      if (row?.id) return row.id;
    }
    return latestId('tickets');
  }
  if (action === 'catalog.submit') {
    if (entryKey === 'POST /api/v1/requests') return latestId('catalog_requests');
    if (entryKey === 'POST /api/v1/request-drafts/{uuid}/submit') return latestId('catalog_requests');
    return latestId('catalog_requests');
  }
  if (['catalog.decision', 'catalog.resubmit', 'catalog.cancel', 'catalog.route',
    'case.transfer.approve', 'case.transfer.revoke'].includes(action)) {
    return pathIds.at(-1);
  }
  if (action === 'draft.discard' || action === 'draft.review') return pathIds.at(-1);
  if (action === 'proposal.review' || action === 'proposal.reject') return pathIds.at(-1);
  if (action === 'inventory.open') return latestId('surf_counts');
  if (['inventory.close', 'inventory.import', 'inventory.register'].includes(action)) {
    return typeof body.campaign === 'string' ? body.campaign : null;
  }
  if (['inventory.confirm', 'inventory.report', 'inventory.verify'].includes(action)) {
    return typeof body.asset === 'string' ? body.asset : null;
  }
  if (action === 'inventory.propose') {
    const row = await first('SELECT id FROM assets WHERE asset_tag=? ORDER BY rowid DESC LIMIT 1', body.tag);
    return row?.id ?? null;
  }
  if (action === 'inventory.dismiss' || action === 'inventory.apply') {
    const row = await first('SELECT asset AS id FROM surf_moves WHERE id=?', body.id);
    return row?.id ?? null;
  }
  if (action === 'directory.entra.sync') {
    return typeof responseJson?.targetId === 'string' ? responseJson.targetId : null;
  }
  if (action === 'policy.submit') return latestId('policy_versions');
  if (action === 'policy.impact.draft') {
    const row = await first('SELECT draft_id AS id FROM policy_impact_drafts ORDER BY rowid DESC LIMIT 1');
    return row?.id ?? null;
  }
  if (action === 'policy.correction.skip' || (action === 'ticket.reply' && entryKey === 'POST /api/v1/policies/corrections')) {
    if (typeof body.id !== 'string') return null;
    const row = await first('SELECT ticket_id AS id FROM replies WHERE id=?', body.id);
    return row?.id ?? null;
  }
  if (action === 'policy.review.retain' || action === 'policy.review.request'
    || action === 'policy.review.revise' || action === 'policy.review.retire') {
    return typeof body.id === 'string' ? body.id : null;
  }
  if (['policy.approved', 'policy.returned', 'policy.withdrawn', 'policy.cancelled', 'policy.reply.grant'].includes(action)) {
    return pathIds.at(-1);
  }
  if (action === 'assist.request' || action === 'ticket.assist.dialog' || action === 'ticket.assist.outcome'
    || action === 'ticket.assist.policy-question' || action === 'assist.feedback') {
    return pathIds.at(-1);
  }
  if (action === 'article.draft.assist') return latestId('article_drafts');
  if (action === 'ticket.assist.reply-evaluation') {
    if (typeof body.replyId === 'string') {
      const row = await first('SELECT ticket_id AS id FROM replies WHERE id=?', body.replyId);
      if (row?.id) return row.id;
    }
    const row = await first('SELECT ticket_id AS id FROM assist_reply_jobs WHERE reply_id=? ORDER BY rowid DESC LIMIT 1', body.replyId);
    return row?.id ?? null;
  }
  if (action === 'ticket.assist.reply-review') return typeof body.ticketId === 'string' ? body.ticketId : null;
  if (action === 'automation.assist.scope') return typeof body.caseId === 'string' ? body.caseId : null;
  if (action === 'automation.assist.wrong') return typeof body.ticketId === 'string' ? body.ticketId : null;
  if (action === 'ticket.escalation.accept') return pathIds.at(-1);
  if (action === 'article.create') {
    return responseJson?.article?.id ?? (await latestId('articles'));
  }
  if (action === 'article.draft.create') {
    return responseJson?.draft?.id ?? (await latestId('article_drafts'));
  }
  if (action === 'article.publish') {
    if (typeof responseJson?.article?.id === 'string') return responseJson.article.id;
    if (pathIds.length) {
      const row = await first('SELECT article_id AS id FROM article_drafts WHERE id=?', pathIds.at(-1));
      return row?.id ?? pathIds.at(-1);
    }
    return null;
  }
  if (['article.update', 'article.feedback', 'article.draft.update', 'article.draft.submit', 'article.draft.return'].includes(action)) {
    return pathIds.at(-1);
  }
  if (action === 'user.create') return responseJson?.user?.id ?? (await latestId('users'));
  if (['user.update', 'user.identity.update', 'group.update', 'department.update'].includes(action)) {
    return pathIds.at(-1);
  }
  if (action === 'group.create') return responseJson?.group?.id ?? (await latestId('support_groups'));
  if (action === 'department.create') return responseJson?.department?.id ?? (await latestId('departments'));
  if (action === 'asset.create') return latestId('assets');
  if (action === 'asset.import') {
    const row = await first(`SELECT json_extract(detail,'$.importId') AS id FROM asset_history
      WHERE json_extract(detail,'$.importId') IS NOT NULL ORDER BY rowid DESC LIMIT 1`);
    return row?.id ?? null;
  }
  if (action === 'asset.update' || action === 'asset.assign' || action === 'asset.contract_create'
    || action === 'asset.contract_update' || action === 'asset.relation_create'
    || action === 'asset.relation_unlink' || action === 'asset.ticket_link'
    || action === 'asset.ticket_unlink' || action === 'asset.lifecycle.restock') {
    return pathIds[0] ?? null;
  }
  if (action === 'outage.create') return latestId('outages');
  if (action === 'outage.report') {
    const outageId = pathIds[0];
    const row = await first('SELECT ticket_id AS id FROM outage_tickets WHERE outage_id=? ORDER BY rowid DESC LIMIT 1', outageId);
    return row?.id ?? null;
  }
  if (['outage.update', 'outage.post', 'outage.link', 'outage.unlink'].includes(action)) return pathIds[0] ?? null;
  if (action === 'schedule.create') return latestId('ticket_schedules');
  if (action === 'schedule.update' || action === 'schedule.run') return pathIds.at(-1);
  if (action === 'absence.create') return latestId('agent_absences');
  if (action === 'absence.cancel') return pathIds.at(-1);
  if (action === 'oncall.save') return pathIds.at(-1) ?? segments.at(-1);
  if (action === 'report.recipient') return pathIds.at(-1) ?? segments.at(-1);
  if (action === 'sla.alert.scan') return pathIds.at(-1);
  if (action === 'equipment.receive' || action === 'device.work' || action === 'contract.work') return pathIds.at(-1);
  if (action === 'ticket.reply') {
    if (entryKey === 'POST /api/v1/channel-replies') {
      const match = typeof body.inReplyTo === 'string' ? /^case:([0-9a-f-]{36}):\d+$/.exec(body.inReplyTo) : null;
      return match?.[1] ?? null;
    }
    return pathIds.at(-1);
  }
  if (action.startsWith('ticket.')) return pathIds.at(-1);
  if (action === 'reply_template.create') return responseJson?.template?.id ?? (await latestId('reply_templates'));
  if (action === 'reply_template.update' || action === 'reply_template.archive') return pathIds.at(-1);
  if (action === 'license.create') return latestId('saas_licenses');
  if (action === 'license.update' || action === 'license.assign' || action === 'license.release') {
    return pathIds[0] ?? null;
  }
  if (action === 'delivery.retry') return pathIds.at(-1);
  if (action === 'work.job.create') return latestId('delivery_work_jobs');
  if (action === 'work.job.execute') {
    const row = await first('SELECT ticket_id AS id FROM delivery_work_jobs WHERE id=?', pathIds.at(-1));
    return row?.id ?? null;
  }
  if (action === 'work.job.approve' || action === 'work.job.retry') {
    return pathIds.at(-1);
  }
  if (action === 'change.create') return latestId('changes');
  if (action.startsWith('change.')) return pathIds.at(-1);
  if (action === 'governance.auditor.grant') return latestId('governance_auditor_grants');
  if (action === 'governance.auditor.revoke') {
    const userId = segments.at(-2);
    const row = await first(`SELECT id FROM governance_auditor_grants
      WHERE user_id=? ORDER BY granted_at DESC,id DESC LIMIT 1`, userId);
    return row?.id ?? null;
  }
  if (action === 'governance.review.create') return responseJson?.review?.id ?? responseJson?.id ?? null;
  if (action === 'governance.review.snapshot' || action === 'governance.review.decision'
    || action === 'governance.review.complete' || action === 'governance.review.cancel') {
    return pathIds.at(-1);
  }
  if (action === 'catalog.delegation.create') return latestId('catalog_approval_delegations');
  if (action === 'catalog.delegation.cancel') return pathIds.at(-1);
  if (action === 'draflow.save' || action === 'draflow.publish' || action === 'draflow.restore' || action === 'draflow.pause') {
    return typeof body.id === 'string' ? body.id : null;
  }
  if (action === 'integration.contract_test.run') return responseJson?.batchId ?? null;
  if (action === 'integration.scim.sync') return responseJson?.run?.id ?? null;
  if (action === 'integration.job.create') return responseJson?.job?.id ?? (await latestId('integration_jobs'));
  if (action === 'integration.job.requeue') return pathIds.at(-1);
  throw new Error(`cannot resolve target for ${entryKey} action ${action}`);
}

async function resolveExpectedRows(rows, context) {
  const resolved = [];
  for (const row of rows) {
    const target = await resolveExpectedTarget({
      descriptor: row.target, store: row.store, action: row.action, ...context,
    });
    if (target === undefined) throw new Error(`target resolution failed for ${row.action}`);
    resolved.push({ ...row, target });
  }
  return resolved;
}

async function tablesFor(app) {
  const rows = (await app.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?,?,?,?,?,?)",
  ).bind(...AUDIT_TABLES).all()).results;
  const names = rows.map((row) => row.name);
  return AUDIT_TABLES.filter((name) => names.includes(name));
}

async function markApp(app, tables) {
  if (!tables.length) return {};
  const columns = tables.map((name) => `(SELECT coalesce(max(rowid),0) FROM "${name}") AS "${name}"`).join(', ');
  const row = (await app.db.prepare(`SELECT ${columns}`).all()).results[0] ?? {};
  return Object.fromEntries(tables.map((name) => [name, Number(row[name] ?? 0)]));
}

async function addedRows(app, tables, before, after) {
  const found = [];
  for (const table of tables) {
    if ((after[table] ?? 0) <= (before[table] ?? 0)) continue;
    const max = before[table] ?? 0;
    const rows = (await app.db.prepare(`SELECT * FROM "${table}" WHERE rowid > ? ORDER BY rowid`).bind(max).all()).results;
    for (const row of rows) {
      const normalized = normalizeRow(table, row);
      if (normalized) found.push(normalized);
    }
  }
  return found;
}

async function snapshot(world, cache = {}) {
  cache.companyTables ??= await tablesFor(world.companyApp);
  cache.devTables ??= await tablesFor(world.devApp);
  return {
    companyTables: cache.companyTables, devTables: cache.devTables,
    company: await markApp(world.companyApp, cache.companyTables),
    dev: await markApp(world.devApp, cache.devTables),
  };
}

async function delta(world, before) {
  const afterCompany = await markApp(world.companyApp, before.companyTables);
  const afterDev = await markApp(world.devApp, before.devTables);
  return [
    ...await addedRows(world.companyApp, before.companyTables, before.company, afterCompany),
    ...await addedRows(world.devApp, before.devTables, before.dev, afterDev),
  ];
}

function sendPlan(plan, keepAlive) {
  for (const key of Object.keys(plan.headers)) {
    if (plan.headers[key] === undefined) delete plan.headers[key];
  }
  return requestViaHttp(plan.origin, plan.method, plan.path, plan.headers, plan.body, keepAlive);
}

function applyAuth(plan, entry) {
  if (entry.auth === 'scim-key') {
    plan.headers.authorization = 'Bearer ' + KEYS.scim;
  } else if (entry.auth === 'scheduler-key') {
    plan.headers.authorization = 'Bearer ' + KEYS.scheduler;
    plan.headers['x-surf-runner-company'] = 'alpha';
  } else if (entry.auth === 'report-key') {
    plan.headers.authorization = 'Bearer ' + KEYS.report;
  } else if (entry.auth === 'external-key') {
    plan.headers.authorization = 'Bearer ' + KEYS.external;
  }
  return plan;
}

async function scimCall(world, method, path, body) {
  const response = await requestViaHttp(world.companyOrigin, method, '/api/v1/scim/v2' + path, {
    authorization: 'Bearer ' + KEYS.scim,
    accept: 'application/scim+json',
    ...(body === undefined ? {} : { 'content-type': 'application/scim+json' }),
  }, body === undefined ? undefined : JSON.stringify(body), world.keepAlive);
  assert.ok(response.status >= 200 && response.status < 300,
    `SCIM ${method} ${path}: ${response.status} ${response.text.slice(0, 200)}`);
  return response.text ? JSON.parse(response.text) : null;
}

function scimUserBody(name, extra = {}) {
  return {
    schemas: [SCIM_USER], userName: name,
    name: { givenName: 'Audit', familyName: 'User' },
    emails: [{ value: `${name}@example.test`, primary: true }],
    displayName: 'Audit User', active: true, ...extra,
  };
}

async function createScimUser(world) {
  const name = 'audit-' + randomUUID().slice(0, 8);
  const body = scimUserBody(name);
  const created = await scimCall(world, 'POST', '/Users', body);
  return { id: created.id, name, body };
}

async function createScimGroup(world) {
  const displayName = 'Audit Group ' + randomUUID().slice(0, 8);
  const created = await scimCall(world, 'POST', '/Groups', { schemas: [SCIM_GROUP], displayName });
  return { id: created.id, displayName };
}

async function issueAssertion(world, nonce, redirectUri = 'http://localhost:8794/callback') {
  const email = (await world.devApp.db.prepare("SELECT email FROM users WHERE id='admin'").first())?.email
    ?? 'admin@example.test';
  const response = await world.api('admin', 'POST', '/api/v1/integrations/idp/assertions', {
    app: 'dev',
    body: {
      subject: 'audit-subject', email, displayName: 'Audit Subject', audience: 'surf-local',
      nonce, redirectUri, ttlSeconds: 300,
    },
  });
  assert.equal(response.status, 201, `issue assertion: ${response.status} ${response.text.slice(0, 200)}`);
  return JSON.parse(response.text).assertion;
}

function todayJst() {
  return new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
}

const JST_OFFSET_MS = 9 * 3600_000;
function monthOfJst(ms) {
  const local = new Date(ms + JST_OFFSET_MS);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthStartJst(month) {
  const [year, number] = month.split('-').map(Number);
  return Date.UTC(year, number - 1, 1) - JST_OFFSET_MS;
}
function shiftMonth(month, by) {
  const [year, number] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, number - 1 + by, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
function dueMonthJst(ms) {
  const current = monthOfJst(ms);
  return ms >= monthStartJst(current) + 9 * 3600_000
    ? shiftMonth(current, -1) : shiftMonth(current, -2);
}

async function createAssignedReviewPolicy(world) {
  for (let attempt = 0; ; attempt += 1) {
    const fresh = await freshPolicyDraft(world, { code: 'AUD-REV-' + randomUUID().slice(0, 8) });
    const approved = await world.api('agent', 'POST', `/api/v1/policies/${fresh.id}/decision`, {
      body: { outcome: 'approved', reason: '', sha256: sha256(fresh.bytes), bodySha256: sha256(fresh.body) },
    });
    assert.equal(approved.status, 200, `approve policy: ${approved.status} ${approved.text.slice(0, 200)}`);
    const day = todayJst();
    const assigned = await world.api('admin', 'POST', '/api/v1/policies/reviews', {
      body: { id: fresh.id, seq: 0, today: day, action: 'request', assignee: 'agent', note: 'fixture assignment' },
    });
    if (assigned.status === 200) return { id: fresh.id, day };
    const changed = todayJst() !== day;
    if (changed && attempt < 1) continue;
    assert.fail(`assign review: ${assigned.status} ${assigned.text.slice(0, 200)}${changed ? ' (date changed)' : ''}`);
  }
}

async function pendingAttachment(world, targetType, targetId, actorId) {
  const app = world.companyApp;
  const id = randomUUID();
  const now = new Date().toISOString();
  const bytes = new TextEncoder().encode('pending inspection body');
  const hash = await sha256(new TextDecoder().decode(bytes));
  const stagingKey = `quarantine/${targetType}/${targetId}/${id}`;
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(stagingKey, bytes, { sha256: hash, httpMetadata: { contentType: 'text/plain' } });
  await app.db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, targetType, targetId, actorId, 'audit-pending.txt', 'text/plain', bytes.byteLength,
    hash, 'public', 'pending', stagingKey, now).run();
  return id;
}

// Keep dev-app assist fixture cases together, before the settings entries
// that switch the automatic reply policy off.
const EARLY_KEYS = Object.freeze([
  'PUT /api/v1/assist/scope',
  'POST /api/v1/tickets/{uuid}/assist/dialog',
  'POST /api/v1/tickets/{uuid}/assist/outcome',
  'PUT /api/v1/assist/reply-review',
  'POST /api/v1/tickets/{uuid}/assist/knowledge',
  'POST /api/v1/tickets/{uuid}/assist',
  'PUT /api/v1/assist/reply-evaluation',
]);

test('audit table matches entrypoints and row declarations', () => {
  const tableKeys = Object.keys(EXPECTED_AUDIT);
  for (const entry of ENTRYPOINTS) {
    const key = entryKey(entry);
    if (entry.method !== 'GET' && entry.method !== 'HEAD') {
      assert.ok(Object.hasOwn(EXPECTED_AUDIT, key), `missing expected audit row for ${key}`);
    }
  }
  for (const key of tableKeys) {
    assert.ok(entryByKey(key), `expected audit row names an unknown entrypoint: ${key}`);
    const value = EXPECTED_AUDIT[key];
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${key} declaration`);
    const cases = Array.isArray(value.cases)
      ? value.cases
      : [{ name: 'default', ...value }];
    assert.ok(cases.length > 0, `${key} has no cases`);
    for (const item of cases) {
      assert.ok(item && typeof item === 'object', `${key} case`);
      if (Object.hasOwn(item, 'none')) {
        assert.equal(typeof item.none, 'string');
        assert.ok(item.none.trim().length >= 10, `${key} none reason must explain why`);
      } else {
        assert.ok(Array.isArray(item.rows), `${key} rows`);
        assert.ok(item.rows.length > 0, `${key} rows must not be empty; use none with a reason`);
        for (const [index, row] of item.rows.entries()) {
          const problem = rowShape(row);
          assert.equal(problem, null, `${key} ${item.name} row ${index}: ${problem}`);
        }
      }
    }
  }
  const getAudit = tableKeys.filter((key) => key.startsWith('GET ') || key.startsWith('HEAD '));
  for (const key of getAudit) {
    const value = EXPECTED_AUDIT[key];
    const cases = Array.isArray(value.cases) ? value.cases : [value];
    for (const item of cases) {
      assert.ok(Array.isArray(item.rows) && item.rows.length > 0,
        `${key} is a GET view/export row and must declare its audit row`);
      for (const [index, row] of item.rows.entries()) {
        const problem = rowShape(row);
        assert.equal(problem, null, `${key} GET row ${index}: ${problem}`);
      }
    }
  }
});

test('every entrypoint leaves exactly its declared audit rows on success', { timeout: 240_000 }, async (t) => {
  const world = await createWorld();
  t.after(() => world.close());
  const state = {};
  const failures = [];
  const allKeys = Object.keys(EXPECTED_AUDIT);
  const LATE_KEYS = [
    'PUT /api/v1/assist/review-stop',
    'PUT /api/v1/assist/wrong-route',
  ];
  const HANDLED_SEPARATELY = [
    'POST /api/v1/scheduled/monthly-report',
    'POST /api/v1/reports/monthly/scan',
  ];
  const orderedKeys = [
    ...EARLY_KEYS.filter((key) => Object.hasOwn(EXPECTED_AUDIT, key)),
    ...allKeys.filter((key) => !EARLY_KEYS.includes(key)
      && !LATE_KEYS.includes(key) && !HANDLED_SEPARATELY.includes(key)),
    ...LATE_KEYS.filter((key) => Object.hasOwn(EXPECTED_AUDIT, key)),
  ];

  async function ensureDev() {
    if (!state.dev) {
      const app = world.devApp;
      const seeded = await seedAssistShadow(app);
      state.dev = { app, api: seeded.api, seeded };
    }
    return state.dev;
  }

  async function ensureDevNormal(dev) {
    const row = await dev.app.db.prepare(
      'SELECT version,mode,scopes FROM assist_modes ORDER BY version DESC LIMIT 1').first();
    if (row.mode === 'normal' && row.scopes === null) return;
    const response = await dev.api('admin', 'assist/mode', { version: row.version, mode: 'normal' }, 'PUT');
    assert.equal(response && response.ok !== false, true, 'switch assist mode to normal');
  }

  const setups = {
    async 'external-incident'(entry, override) {
      if (!state.externalIncident) {
        const created = await world.api('owner', 'POST', '/api/v1/tickets', {
          body: {
            title: '外部照会の対象', description: '外部クライアントが参照する案件です。',
            intakeVersion: '1', topic: 'network', impact: 2, urgency: 2,
          },
        });
        assert.equal(created.status, 201, `external incident ticket: ${created.status} ${created.text.slice(0, 200)}`);
        const id = JSON.parse(created.text).ticket.id;
        const accepted = await world.api('agent', 'POST', `/api/v1/tickets/${id}/accept`, { body: {} });
        assert.equal(accepted.status, 200, `external incident accept: ${accepted.status} ${accepted.text.slice(0, 200)}`);
        state.externalIncident = id;
      }
      override.path = `/api/v1/external/incidents/${state.externalIncident}`;
      const plan = await planFor(world, entry, 'none', { prepare: true, override });
      return applyAuth(plan, entry);
    },
    async 'chat-ticket'() {
      const plan = await planFor(world, entryByKey('POST /api/v1/integrations/{chatSource}/events'), 'none', { prepare: true });
      const raw = JSON.stringify(chatMessage('slack', {
        id: 'evt-' + randomUUID(), user: '@requester.slack.mock', text: 'chat audit ticket ' + randomUUID(),
      }));
      plan.body = raw;
      plan.headers['content-type'] = 'application/json';
      Object.assign(plan.headers, signChatEvent(KEYS.chat, 'slack', raw));
      return plan;
    },
    async 'idp-exchange'(entry, override) {
      const nonce = 'audit-' + randomUUID();
      const assertion = await issueAssertion(world, nonce);
      const plan = await planFor(world, entry, 'none', { prepare: true, override });
      plan.headers['content-type'] = 'application/json';
      plan.body = JSON.stringify({
        assertion, nonce, redirectUri: 'http://localhost:8794/callback', audience: 'surf-local',
      });
      return plan;
    },
    async 'idp-revoke'(entry, override) {
      const nonce = 'audit-' + randomUUID();
      const assertion = await issueAssertion(world, nonce);
      const exchanged = await requestViaHttp(world.devOrigin, 'POST', '/api/v1/integrations/idp/exchange', {
        origin: world.devOrigin, 'content-type': 'application/json',
      }, JSON.stringify({
        assertion, nonce, redirectUri: 'http://localhost:8794/callback', audience: 'surf-local',
      }), world.keepAlive);
      assert.equal(exchanged.status, 200, `idp exchange setup: ${exchanged.status} ${exchanged.text.slice(0, 160)}`);
      const cookie = String(exchanged.headers['set-cookie'] ?? '').split(';')[0];
      assert.ok(cookie.startsWith('surf_integration_session='), 'integration session cookie');
      const plan = await planFor(world, entry, 'none', { prepare: true, override });
      plan.headers.cookie = cookie;
      return plan;
    },
    async 'scim-user-create'(entry, override) {
      const plan = await planFor(world, entry, 'none', { prepare: true, override });
      const body = scimUserBody('audit-' + randomUUID().slice(0, 8));
      plan.headers['content-type'] = 'application/scim+json';
      plan.headers.accept = 'application/scim+json';
      plan.body = JSON.stringify(body);
      return applyAuth(plan, entry);
    },
    async 'scim-user-put'(entry, override) {
      const target = await createScimUser(world);
      const plan = await planFor(world, entry, 'none', {
        prepare: true, override: { ...override, path: `/api/v1/scim/v2/Users/${target.id}` },
      });
      plan.headers['content-type'] = 'application/scim+json';
      plan.headers.accept = 'application/scim+json';
      plan.body = JSON.stringify(scimUserBody(target.name, { displayName: 'Audit Updated' }));
      return applyAuth(plan, entry);
    },
    async 'scim-user-patch'(entry, override) {
      const target = await createScimUser(world);
      const plan = await planFor(world, entry, 'none', {
        prepare: true, override: { ...override, path: `/api/v1/scim/v2/Users/${target.id}` },
      });
      plan.headers['content-type'] = 'application/scim+json';
      plan.headers.accept = 'application/scim+json';
      plan.body = JSON.stringify({
        schemas: [SCIM_PATCH],
        Operations: [{ op: 'replace', path: 'title', value: 'Audit Title' }],
      });
      return applyAuth(plan, entry);
    },
    async 'scim-user-delete'(entry, override) {
      const target = await createScimUser(world);
      const plan = await planFor(world, entry, 'none', {
        prepare: true, override: { ...override, path: `/api/v1/scim/v2/Users/${target.id}` },
      });
      plan.headers.accept = 'application/scim+json';
      delete plan.headers['content-type'];
      plan.body = undefined;
      return applyAuth(plan, entry);
    },
    async 'scim-group-create'(entry, override) {
      const plan = await planFor(world, entry, 'none', { prepare: true, override });
      plan.headers['content-type'] = 'application/scim+json';
      plan.headers.accept = 'application/scim+json';
      plan.body = JSON.stringify({
        schemas: [SCIM_GROUP], displayName: 'Audit Group ' + randomUUID().slice(0, 8),
      });
      return applyAuth(plan, entry);
    },
    async 'scim-group-put'(entry, override) {
      const target = await createScimGroup(world);
      const plan = await planFor(world, entry, 'none', {
        prepare: true, override: { ...override, path: `/api/v1/scim/v2/Groups/${target.id}` },
      });
      plan.headers['content-type'] = 'application/scim+json';
      plan.headers.accept = 'application/scim+json';
      plan.body = JSON.stringify({
        schemas: [SCIM_GROUP], displayName: target.displayName + ' Updated',
      });
      return applyAuth(plan, entry);
    },
    async 'scim-group-patch'(entry, override) {
      const target = await createScimGroup(world);
      const plan = await planFor(world, entry, 'none', {
        prepare: true, override: { ...override, path: `/api/v1/scim/v2/Groups/${target.id}` },
      });
      plan.headers['content-type'] = 'application/scim+json';
      plan.headers.accept = 'application/scim+json';
      plan.body = JSON.stringify({
        schemas: [SCIM_PATCH],
        Operations: [{ op: 'replace', value: { displayName: target.displayName + ' Patched' } }],
      });
      return applyAuth(plan, entry);
    },
    async 'scim-group-delete'(entry, override) {
      const target = await createScimGroup(world);
      const plan = await planFor(world, entry, 'none', {
        prepare: true, override: { ...override, path: `/api/v1/scim/v2/Groups/${target.id}` },
      });
      plan.headers.accept = 'application/scim+json';
      delete plan.headers['content-type'];
      plan.body = undefined;
      return applyAuth(plan, entry);
    },
    async 'external-proposal-create'(entry, override) {
      const plan = await planFor(world, entry, 'none', {
        prepare: true,
        override: {
          ...override,
          body: {
            externalRef: 'audit-' + randomUUID(), title: 'Audit proposal', description: 'Audit proposal detail',
            impact: 2, urgency: 2, topic: 'network', intakeVersion: '1',
          },
        },
      });
      return applyAuth(plan, entry);
    },
    async 'external-draft-create'(entry, override) {
      const plan = await planFor(world, entry, 'none', {
        prepare: true,
        override: {
          ...override,
          body: {
            externalRef: 'audit-' + randomUUID(), itemId: 'trial-laptop', revision: 1,
            recipientRef: 'r-001', answers: { device: 'model-A', delivery: '手渡し' },
          },
        },
      });
      return applyAuth(plan, entry);
    },
    async 'ticket-inspect'(entry, override) {
      const attachmentId = await pendingAttachment(world, 'ticket', world.ids.ticket, 'requester');
      const plan = await planFor(world, entry, 'owner', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/tickets/${world.ids.ticket}/attachments/${attachmentId}/inspect`,
        },
      });
      return plan;
    },
    async 'request-inspect'(entry, override) {
      const attachmentId = await pendingAttachment(world, 'request', world.ids.request, 'requester');
      const plan = await planFor(world, entry, 'owner', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/requests/${world.ids.request}/attachments/${attachmentId}/inspect`,
        },
      });
      return plan;
    },
    async 'policy-impact'(entry, override) {
      if (!state.impact) {
        await seedImpact(world.companyApp, false);
        const listed = await world.api('admin', 'GET', '/api/v1/policies/impact');
        assert.equal(listed.status, 200, `impact list: ${listed.status} ${listed.text.slice(0, 200)}`);
        const item = JSON.parse(listed.text).items[0];
        assert.ok(item?.token, 'impact candidate token');
        state.impact = item;
      }
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: { ...override, body: { id: state.impact.id, token: state.impact.token } },
      });
    },
    async 'policy-correction-send'(entry, override) {
      const plan = await planFor(world, entry, 'agent', { prepare: true });
      const body = JSON.parse(plan.body);
      body.decision = 'send';
      body.text = '訂正後の案内です。';
      plan.body = JSON.stringify(body);
      return plan;
    },
    async 'read-review-revoke'(entry, override) {
      const first = await planFor(world, entry, 'admin', { prepare: true });
      const approved = await sendPlan(first, world.keepAlive);
      assert.equal(approved.status, 200, `read-review approve setup: ${approved.status} ${approved.text.slice(0, 200)}`);
      const match = /\/requests\/([^/]+)\/read-review$/.exec(first.path);
      assert.ok(match, 'read-review request id');
      const requestId = match[1];
      const got = await world.api('admin', 'GET', `/api/v1/requests/${requestId}`);
      assert.equal(got.status, 200, `read-review request read: ${got.status} ${got.text.slice(0, 200)}`);
      const readReview = JSON.parse(got.text).request.readReview;
      assert.ok(readReview?.revision, 'read-review revision');
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/requests/${requestId}/read-review`,
          body: { client: 'monitor', revision: readReview.revision, decision: 'revoke' },
        },
      });
    },
    async 'policy-review-request'(entry, override) {
      return planFor(world, entry, 'admin', { prepare: true, override });
    },
    async 'policy-review-revise'(entry, override) {
      const fresh = await createAssignedReviewPolicy(world);
      return planFor(world, entry, 'agent', {
        prepare: true,
        override: {
          ...override,
          body: { id: fresh.id, seq: 1, today: fresh.day, action: 'revise', note: 'fixture revise' },
        },
      });
    },
    async 'policy-review-retire'(entry, override) {
      const fresh = await createAssignedReviewPolicy(world);
      return planFor(world, entry, 'agent', {
        prepare: true,
        override: {
          ...override,
          body: { id: fresh.id, seq: 1, today: fresh.day, action: 'retire', note: 'fixture retire' },
        },
      });
    },
    async 'inventory-check-report'(entry, override) {
      const plan = await planFor(world, entry, 'owner', { prepare: true, override });
      const body = JSON.parse(plan.body);
      body.mode = 'report';
      body.note = 'fixture report';
      plan.body = JSON.stringify(body);
      return plan;
    },
    async 'policy-decision-returned'(entry, override) {
      const fresh = await freshPolicyDraft(world, { reviewer: 'agent' });
      return planFor(world, entry, 'agent', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/policies/${fresh.id}/decision`,
          body: { outcome: 'returned', reason: 'fixture return' },
        },
      });
    },
    async 'policy-decision-withdrawn'(entry, override) {
      const fresh = await freshPolicyDraft(world, { reviewer: 'agent' });
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/policies/${fresh.id}/decision`,
          body: { outcome: 'withdrawn', reason: 'fixture withdraw', expected: 'pending' },
        },
      });
    },
    async 'policy-decision-cancelled'(entry, override) {
      const fresh = await freshPolicyDraft(world, { reviewer: 'agent' });
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/policies/${fresh.id}/decision`,
          body: { outcome: 'cancelled', reason: 'fixture cancel' },
        },
      });
    },
    async 'inventory-register'(entry, override) {
      const plan = await planFor(world, entry, 'admin', { prepare: true, override });
      const app = world.companyApp;
      const now = new Date().toISOString();
      await app.db.prepare(`UPDATE surf_counts SET closed=?,
        closed_by=coalesce(closed_by,(SELECT event_id FROM operations LIMIT 1)) WHERE closed IS NULL`).bind(now).run();
      const assetId = randomUUID();
      const tag = 'REG-' + randomUUID().slice(0, 8);
      await app.db.prepare(`INSERT INTO assets
        (id,asset_tag,name,category,status,group_id,assigned_user_id,serial_number,location,notes,created_at,updated_at)
        VALUES (?,?,?,'device','in_stock','helpdesk',NULL,?,?,'',?,?)`).bind(
        assetId, tag, 'Audit register asset', 'SN-' + tag, '東京', now, now).run();
      const opened = await world.api('admin', 'POST', '/api/v1/asset-review/open', {
        body: { title: 'audit register ' + randomUUID() },
      });
      assert.equal(opened.status, 200, `open count: ${opened.status} ${opened.text.slice(0, 200)}`);
      const campaign = JSON.parse(opened.text).targetId;
      const review = await app.db.prepare(
        'SELECT revision FROM surf_count_review WHERE campaign=? AND asset=?').bind(campaign, assetId).first();
      assert.ok(review?.revision, 'count review row for register asset');
      const cells = [
        campaign, tag, String(review.revision), '', '', '', '', '',
        '総務', '東京', '', '', 'pc', 'Audit PC', '', '', '', '補完', 'audit memo',
      ];
      assert.equal(cells.length, INVENTORY_COLUMNS.length);
      const line = cells.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(',');
      const csv = INVENTORY_COLUMNS.map((cell) => `"${cell}"`).join(',') + '\r\n' + line + '\r\n';
      plan.body = JSON.stringify({ campaign, csv });
      return plan;
    },
    async 'inventory-apply'(entry, override) {
      const propose = entryByKey('POST /api/v1/asset-review/propose');
      const proposePlan = await planFor(world, propose, 'admin', { prepare: true });
      const proposed = await sendPlan(proposePlan, world.keepAlive);
      assert.equal(proposed.status, 200, `apply propose setup: ${proposed.status} ${proposed.text.slice(0, 200)}`);
      const move = await world.companyApp.db.prepare(
        "SELECT id FROM surf_moves WHERE state='pending' ORDER BY id DESC LIMIT 1").first();
      assert.ok(move?.id, 'pending move for apply');
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: { ...override, body: { id: move.id, mode: 'apply', reason: 'fixture apply' } },
      });
    },
    async 'entra-sync'(entry, override) {
      const body = {
        company: 'alpha', revision: 1,
        users: [{ externalId: 'ext-agent', active: true, department: 'IT', managerExternalId: null }],
        dryRun: true,
      };
      const previewResponse = await world.api('admin', 'POST', '/api/v1/directory-sync/entra', { body });
      assert.equal(previewResponse.status, 200,
        `entra dry run: ${previewResponse.status} ${previewResponse.text.slice(0, 200)}`);
      const preview = JSON.parse(previewResponse.text).preview;
      assert.ok(preview, 'entra preview digest');
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: { ...override, body: { ...body, dryRun: false, preview } },
      });
    },
    async 'integration-scim-sync'(entry, override) {
      const plan = await planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          path: '/api/v1/integrations/scim/scim-okta/sync',
          body: {
            dryRun: false,
            users: [{
              externalId: 'audit-scim-' + randomUUID().slice(0, 8),
              email: `audit-scim-${randomUUID().slice(0, 8)}@example.test`,
              displayName: 'Audit SCIM User', active: true,
            }],
          },
        },
      });
      return plan;
    },
    async 'assist-scope'(entry, override) {
      const dev = await ensureDev();
      const report = await dev.api('admin', 'reports/improvement');
      assert.ok(report.candidates?.length, 'assist scope candidate');
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          body: {
            version: report.version, operation: 'approve', caseId: report.candidates[0].id,
          },
        },
      });
    },
    async 'assist-dialog'(entry, override) {
      const dev = await ensureDev();
      await ensureDevNormal(dev);
      const opened = await dialogueClient(dev.api).open();
      return planFor(world, entry, 'owner', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          path: `/api/v1/${opened}/assist/dialog`,
          body: { step: 1, version: 1, action: 'answer', answer: 'TypeScript', tried: '' },
        },
      });
    },
    async 'assist-outcome'(entry, override) {
      const dev = await ensureDev();
      await ensureDevNormal(dev);
      if (!state.dev.outcome) {
        const created = await dev.api('requester', 'tickets', { ...incident, autoReply: 'local' });
        const id = created.targetId;
        await settled(dev.app.db, id);
        const view = await dev.api('requester', 'tickets/' + id);
        const reply = view.replies.find((item) => item.auto_reply) ?? view.replies[0];
        assert.ok(reply?.id, 'assist outcome reply');
        state.dev.outcome = { id, replyId: reply.id, version: view.ticket.version };
      }
      const outcome = state.dev.outcome;
      return planFor(world, entry, 'owner', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          path: `/api/v1/tickets/${outcome.id}/assist/outcome`,
          body: { version: outcome.version, replyId: outcome.replyId, outcome: 'unresolved' },
        },
      });
    },
    async 'reply-review'(entry, override) {
      const dev = await ensureDev();
      await ensureDevNormal(dev);
      if (!state.dev.outcome) {
        const created = await dev.api('requester', 'tickets', { ...incident, autoReply: 'local' });
        const id = created.targetId;
        await settled(dev.app.db, id);
        const view = await dev.api('requester', 'tickets/' + id);
        const reply = view.replies.find((item) => item.auto_reply) ?? view.replies[0];
        const result = await dev.api('requester', `tickets/${id}/assist/outcome`, {
          version: view.ticket.version, replyId: reply.id, outcome: 'unresolved',
        });
        assert.ok(result?.operationId, 'outcome setup for review');
        state.dev.outcome = { id, replyId: reply.id, version: view.ticket.version };
      }
      const outcome = state.dev.outcome;
      const ticket = await dev.app.db.prepare('SELECT version FROM tickets WHERE id=?').bind(outcome.id).first();
      const replies = await dev.app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(outcome.id).first();
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          body: {
            ticketId: outcome.id, version: ticket.version, replyId: outcome.replyId,
            replyCount: replies.n, stage: 'pending', finding: 'content',
          },
        },
      });
    },
    async 'assist-knowledge'(entry, override) {
      const dev = await ensureDev();
      await ensureDevNormal(dev);
      if (!state.dev.knowledge) {
        const created = await dev.api('requester', 'tickets', {
          ...incident, title: 'TypeScript のビルドで TS2307 が発生します knowledge', autoReply: 'local',
        });
        const id = created.targetId;
        await settled(dev.app.db, id);
        await dev.api('agent', `tickets/${id}/replies`, { visibility: 'public', body: '手順を確認してください。' });
        await dev.api('agent', `tickets/${id}/replies`, { visibility: 'private', body: '内部メモです。' });
        const view = await dev.api('agent', `tickets/${id}`);
        const patched = await dev.api('agent', `tickets/${id}`, {
          version: view.ticket.version, category: view.ticket.category,
          impact: view.ticket.impact, urgency: view.ticket.urgency,
          groupId: view.ticket.group_id, assigneeId: view.ticket.assignee_id,
          status: 'resolved', tags: '',
        }, 'PATCH');
        assert.ok(patched, 'resolve ticket for knowledge');
        const candidate = await dev.api('agent', `tickets/${id}/assist/knowledge`);
        assert.ok(candidate.candidate?.preview, 'knowledge candidate');
        state.dev.knowledge = { id, candidate: candidate.candidate };
      }
      const knowledge = state.dev.knowledge;
      return planFor(world, entry, 'agent', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          path: `/api/v1/tickets/${knowledge.id}/assist/knowledge`,
          body: {
            version: knowledge.candidate.version, replyId: knowledge.candidate.replyId,
            preview: knowledge.candidate.preview, mode: 'new', provider: 'local',
          },
        },
      });
    },
    async 'assist-run'(entry, override) {
      const dev = await ensureDev();
      await ensureDevNormal(dev);
      if (!state.dev.runCase) {
        if (!state.dev.policy) state.dev.policy = await publishPolicy(dev.api);
        await publishSteps(dev.api);
        const opened = await openCase(dev.api);
        state.dev.runCase = { id: opened.id, policyId: state.dev.policy };
        await publishPolicy(dev.api, { previousId: state.dev.policy, edition: '9.9' },
          quote.replace('7日間', '19日間'));
      }
      const item = state.dev.runCase;
      return planFor(world, entry, 'agent', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          path: `/api/v1/tickets/${item.id}/assist`,
          body: { provider: 'local' },
        },
      });
    },
    async 'assist-initial'(entry, override) {
      if (!state.initialTicket) {
        const created = await world.api('owner', 'POST', '/api/v1/tickets', {
          body: {
            title: 'ポータル相談', description: '相談の詳細です。',
            intakeVersion: '1', topic: 'network', impact: 1, urgency: 1,
          },
        });
        assert.equal(created.status, 201, `portal ticket: ${created.status} ${created.text.slice(0, 200)}`);
        const id = JSON.parse(created.text).ticket.id;
        await world.companyApp.db.prepare(
          "UPDATE tickets SET assignee_id='agent' WHERE id=?").bind(id).run();
        state.initialTicket = id;
      }
      return planFor(world, entry, 'agent', {
        prepare: true,
        override: {
          ...override,
          path: `/api/v1/tickets/${state.initialTicket}/assist`,
          body: { provider: 'local' },
        },
      });
    },
    async 'reply-evaluation'(entry, override) {
      const dev = await ensureDev();
      await ensureDevNormal(dev);
      if (!state.dev.outcome) {
        const created = await dev.api('requester', 'tickets', { ...incident, autoReply: 'local' });
        const id = created.targetId;
        await settled(dev.app.db, id);
        const view = await dev.api('requester', 'tickets/' + id);
        const reply = view.replies.find((item) => item.auto_reply) ?? view.replies[0];
        await dev.api('requester', `tickets/${id}/assist/outcome`, {
          version: view.ticket.version, replyId: reply.id, outcome: 'unresolved',
        });
        state.dev.outcome = { id, replyId: reply.id, version: view.ticket.version };
      }
      const outcome = state.dev.outcome;
      if (!state.dev.evaluation) {
        const job = await dev.app.db.prepare(`SELECT reply_id,article_id FROM assist_reply_jobs
          WHERE state='answered' AND reply_id IS NOT NULL AND ticket_id=? ORDER BY finished_at DESC LIMIT 1`)
          .bind(outcome.id).first();
        assert.ok(job?.reply_id && job.article_id, 'assist job for evaluation');
        const got = await world.api('admin', 'GET', `/api/v1/articles/${job.article_id}`, { app: 'dev' });
        assert.equal(got.status, 200, `article read: ${got.status} ${got.text.slice(0, 160)}`);
        const article = JSON.parse(got.text).article;
        const updated = await world.api('admin', 'PATCH', `/api/v1/articles/${job.article_id}`, {
          app: 'dev',
          body: {
            version: article.version, title: article.title, category: article.category,
            body: article.body + '\n追加の手順を確認します。',
            visibility: article.visibility ?? 'company', publication: 'publish', policyLinks: [],
          },
        });
        assert.equal(updated.status, 200, `article update: ${updated.status} ${updated.text.slice(0, 160)}`);
        const effect = await world.api('admin', 'GET', `/api/v1/reports/reply-effect?replyId=${job.reply_id}`, { app: 'dev' });
        assert.equal(effect.status, 200, `reply effect: ${effect.status} ${effect.text.slice(0, 160)}`);
        state.dev.evaluation = {
          replyId: job.reply_id, preview: JSON.parse(effect.text).preview,
        };
      }
      const evaluation = state.dev.evaluation;
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: {
          ...override,
          app: 'dev',
          body: { replyId: evaluation.replyId, preview: evaluation.preview, verdict: 'better' },
        },
      });
    },
    async 'review-stop'(entry, override) {
      const dev = await ensureDev();
      const app = dev.app;
      const ticketId = (await app.db.prepare('SELECT id FROM tickets ORDER BY id LIMIT 1').first()).id;
      const now = new Date().toISOString();
      await app.db.prepare(`INSERT INTO assist_watch_cases
        (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
        VALUES (?,'audit-stop-grant',1,'answer','audit-target',1,'other','incident',?)`)
        .bind(ticketId + ':stop', now).run().catch(() => {});
      // The ticket id must reference an existing ticket.
      let staged = await app.db.prepare('SELECT ticket_id FROM assist_watch_cases WHERE grant_key=?')
        .bind('audit-stop-grant').first();
      if (!staged) {
        await app.db.prepare(`INSERT INTO assist_watch_cases
          (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
          VALUES (?,'audit-stop-grant',1,'answer','audit-target',1,'other','incident',?)`)
          .bind(ticketId, now).run();
        staged = { ticket_id: ticketId };
      }
      const max = (await app.db.prepare('SELECT max(version) AS version FROM assist_modes').first()).version ?? 1;
      const version = Number(max) + 1;
      await app.db.prepare(`INSERT INTO assist_watch_stops
        (version,ticket_id,reason,affected,denominator,stopped_at)
        VALUES (?,?,'unresolved',1,2,?)`).bind(version, staged.ticket_id, now).run();
      return planFor(world, entry, 'admin', {
        prepare: true, override: { ...override, app: 'dev', body: { version, cause: 'knowledge' } },
      });
    },
    async 'wrong-route'(entry, override) {
      const dev = await ensureDev();
      const app = dev.app;
      const ticketId = (await app.db.prepare('SELECT id FROM tickets ORDER BY id DESC LIMIT 1').first()).id;
      const now = new Date().toISOString();
      const existing = await app.db.prepare('SELECT ticket_id FROM assist_watch_cases WHERE grant_key=?')
        .bind('audit-wrong-grant').first();
      if (!existing) {
        await app.db.prepare(`INSERT INTO assist_watch_cases
          (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
          VALUES (?,'audit-wrong-grant',1,'transfer','platform',NULL,'other','incident',?)`)
          .bind(ticketId, now).run();
      }
      const version = (await app.db.prepare(
        'SELECT max(version) AS version FROM assist_modes').first()).version ?? 1;
      return planFor(world, entry, 'admin', {
        prepare: true,
        override: { ...override, app: 'dev', body: { version, ticketId } },
      });
    },
  };

  for (const key of orderedKeys) {
    const entry = entryByKey(key);
    const declaration = EXPECTED_AUDIT[key];
    const cases = Array.isArray(declaration.cases)
      ? declaration.cases
      : [{ name: 'default', ...declaration }];
    for (const item of cases) {
      const who = item.who ?? declaration.who ?? 'none';
      const label = `${key}${item.name === 'default' ? '' : ` [${item.name}]`}`;
      try {
        let plan;
        let before;
        let response;
        let added;
        let attempt = 0;
        for (;;) {
          const override = {
            ...(declaration.override ?? {}),
            ...(item.override ?? {}),
            ...(declaration.query || item.query
              ? { query: item.query ?? declaration.query }
              : {}),
            ...((declaration.app || item.app) ? { app: item.app ?? declaration.app } : {}),
          };
          if (item.setup) {
            const handler = setups[item.setup];
            assert.ok(handler, `missing setup handler ${item.setup}`);
            plan = await handler(entry, override, who);
          } else {
            const planDay = key === 'POST /api/v1/policies/reviews' ? todayJst() : null;
            try {
              plan = await planFor(world, entry, who, { prepare: true, override });
            } catch (error) {
              if (planDay !== null && todayJst() !== planDay && attempt < 1) {
                attempt += 1;
                continue;
              }
              throw error;
            }
            applyAuth(plan, entry);
          }
          assert.ok(plan && plan.origin && plan.method && plan.path, `${label} plan missing`);
          const planBodyValue = plan.body ? (() => {
            try { return JSON.parse(plan.body); } catch { return null; }
          })() : null;
          const reviewDay = key === 'POST /api/v1/policies/reviews'
            && planBodyValue && typeof planBodyValue.today === 'string'
            ? planBodyValue.today : null;
          if (reviewDay !== null && reviewDay !== todayJst() && attempt < 1) {
            attempt += 1;
            continue;
          }
          before = await snapshot(world, state.tables ??= {});
          response = await sendPlan(plan, world.keepAlive);
          added = await delta(world, before);
          if (reviewDay !== null && (response.status < 200 || response.status >= 400)
            && reviewDay !== todayJst() && attempt < 1) {
            attempt += 1;
            continue;
          }
          break;
        }
        if (response.status < 200 || response.status >= 400) {
          failures.push(`${label}: HTTP ${response.status} ${response.text.slice(0, 220)}`);
          continue;
        }
        if (Object.hasOwn(item, 'none') || Object.hasOwn(declaration, 'none')) {
          if (added.length) {
            failures.push(`${label}: expected no audit rows, got ${JSON.stringify(added).slice(0, 260)}`);
          }
          continue;
        }
        let responseJson = null;
        try { responseJson = JSON.parse(response.text); } catch { /* non-JSON */ }
        const app = plan.app === 'dev' ? world.devApp : world.companyApp;
        const expectedRows = await resolveExpectedRows(item.rows, {
          entryKey: key, plan, responseJson, app, item,
        });
        for (const [index, row] of expectedRows.entries()) {
          const problem = rowShape(row);
          assert.equal(problem, null, `${label} row ${index}: ${problem}`);
        }
        const remaining = [...added];
        const missing = [];
        for (const expected of expectedRows) {
          const index = remaining.findIndex((actual) => matchRow(expected, actual));
          if (index < 0) missing.push(expected);
          else remaining.splice(index, 1);
        }
        if (missing.length || remaining.length) {
          failures.push(`${label}: row mismatch missing=${JSON.stringify(missing).slice(0, 280)} extra=${JSON.stringify(remaining).slice(0, 280)}`);
        }
      } catch (error) {
        failures.push(`${label}: ${error.message}`);
      }
    }
  }
  if (failures.length) {
    console.log(`\nentrypoint audit failures (${failures.length}):`);
    for (const line of failures) console.log('FAIL ' + line);
  }
  assert.equal(failures.length, 0, `entrypoint audit: ${failures.length} failure(s)`);
});

test('monthly scheduled and manual scans use independently prepared months', { timeout: 240_000 }, async () => {
  async function attempt(kind) {
    const world = await createWorld();
    try {
      if (kind === 'scheduled') {
        const key = 'POST /api/v1/scheduled/monthly-report';
        const due = dueMonthJst(Date.now());
        const before = await snapshot(world);
        const response = await requestViaHttp(world.companyOrigin, 'POST', '/api/v1/scheduled/monthly-report', {
          authorization: 'Bearer ' + KEYS.scheduler,
          'x-surf-runner-company': 'alpha',
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        }, '{}', world.keepAlive);
        if (due !== dueMonthJst(Date.now())) return { retry: true };
        assert.equal(response.status, 200, `${response.status} ${response.text.slice(0, 200)}`);
        const added = await delta(world, before);
        const rows = await resolveExpectedRows(EXPECTED_AUDIT[key].rows, {
          entryKey: key,
          plan: {
            path: '/api/v1/scheduled/monthly-report', origin: world.companyOrigin,
            method: 'POST', app: 'company',
          },
          responseJson: JSON.parse(response.text),
          app: world.companyApp,
          item: { name: 'default' },
        });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].target, `monthly-report:${due}`);
        assert.equal(added.length, 1, JSON.stringify(added));
        assert.equal(matchRow(rows[0], added[0]), true, JSON.stringify(added));
        return { retry: false };
      }
      const key = 'POST /api/v1/reports/monthly/scan';
      const due = dueMonthJst(Date.now());
      await world.companyApp.db.prepare(`INSERT INTO monthly_reports
        (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
        VALUES (?,?,?,?,?,?,?,?)`).bind(
        due, '{}', 0, 0, 0, 'admin', '2026-01-01T00:00:00.000Z', 'fixture-monthly-' + randomUUID(),
      ).run();
      const before = await snapshot(world);
      const response = await world.api('admin', 'POST', '/api/v1/reports/monthly/scan', {});
      if (due !== dueMonthJst(Date.now())) return { retry: true };
      assert.equal(response.status, 200, `${response.status} ${response.text.slice(0, 200)}`);
      const added = await delta(world, before);
      assert.equal(added.length, 0, `expected no audit rows, got ${JSON.stringify(added).slice(0, 260)}`);
      assert.ok(EXPECTED_AUDIT[key].none);
      return { retry: false };
    } finally {
      await world.close();
    }
  }
  for (const kind of ['scheduled', 'scan']) {
    let result = await attempt(kind);
    if (result.retry) result = await attempt(kind);
    assert.equal(result.retry, false, `${kind}: date changed across both attempts`);
  }
});
