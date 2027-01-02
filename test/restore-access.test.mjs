import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { start } from '../local/runtime.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { withDataCopy, withPersistence } from '../local/backup-snapshot.mjs';
import { splitSqlStatements } from '../local/sql-statements.mjs';
import {
  ACCESS_LEDGER_FORMAT, ACCESS_LEDGER_VERSION, DELETE_TABLE_POLICY,
  DELETED_ROW_TABLES, applyAccessApply, buildAccessLedger, exportAccessLedger, planAccessApply,
} from '../local/restore-access.mjs';
import {
  applyAuditAccess, planAuditAccess, recover, seal, unseal,
} from '../local/company-vault.mjs';
import {
  RESTORE_PENDING_FILE, digestJson, pathExists, sha256Hex,
} from '../local/backup-common.mjs';
import { client } from './proposal-helpers.mjs';
import { itemId, path as draftPath, policy, input, answers, scopes } from './draft-helpers.mjs';
import { additionalForms } from '../local/phase3-catalog.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const ticket1 = 'c0000000-0000-4000-8000-000000000001';
const markers = [
  'LEAK-NAME-REVOKE', 'LEAK-NAME-CHANGE', 'leak-revoke@example.test',
  'leak-change@example.test', 'LEAK-TITLE-MARKER', 'LEAK-BODY-MARKER',
  'LEAK-REPLY-MARKER', 'LEAK-DELEGATION-MARKER', 'LEAK-CANCEL-MARKER',
  'LEAK-AUDITOR-MARKER', 'LEAK-REVOKE-MARKER', 'LEAK-ARTICLE-TITLE',
  'LEAK-ARTICLE-BODY', 'LEAK-DRAFT-MARKER', 'LEAK-SCIM-GROUP',
];

let base;
let normal;
let company;
let legacy;

function okJson(response) {
  return response.json().then((body) => {
    assert.ok(response.ok, `${response.status} ${JSON.stringify(body)}`);
    return body;
  });
}

async function launch(options) {
  const app = await start(options);
  let closed = false;
  const origin = app.url.origin;
  async function call(url, cookie, body, method, key) {
    const headers = { origin };
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body !== undefined) {
      if (typeof body === 'string') {
        headers['content-type'] = headers['content-type'] ?? 'text/plain';
        payload = body;
      } else {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      headers['idempotency-key'] = key ?? randomUUID();
    }
    return fetch(origin + '/api/v1/' + url, {
      method: method ?? (body !== undefined ? 'POST' : 'GET'),
      headers,
      body: payload,
    });
  }
  async function login(persona) {
    const response = await call('local/login', null, { persona });
    assert.equal(response.status, 200, await response.clone().text());
    return response.headers.get('set-cookie').split(';')[0];
  }
  async function close() {
    if (!closed) await app.mf.dispose();
    closed = true;
  }
  return { ...app, origin, call, login, close };
}

async function approveExternal(site, cookie, provider, purposes) {
  const state = await okJson(await site.call('assist/external', cookie));
  const items = {};
  for (const purpose of purposes) {
    const entry = state.purposes.find((item) => item.id === purpose);
    assert.ok(entry, purpose);
    items[purpose] = [...entry.items];
  }
  const response = await site.call('assist/external', cookie, {
    version: state.version, provider, purposes, items,
  }, 'PUT');
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

async function createUser(site, admin, fields) {
  const response = await site.call('users', admin, fields);
  const body = await okJson(response);
  return body.targetId;
}

async function applyPlan(options) {
  const plan = await planAccessApply(options);
  const applied = await applyAccessApply({
    ...options, confirm: plan.plan_sha256,
  });
  return { plan, applied };
}

async function copyTarget(fixture, name) {
  const dest = join(fixture.dir, name);
  await cp(fixture.baseline, dest, { recursive: true });
  return { target: dest, data: join(dest, 'data') };
}

async function writeLedger(sourceLedger, dir, name, mutate, recompute = true) {
  const raw = JSON.parse(await readFile(sourceLedger, 'utf8'));
  const originalDigest = raw.sha256;
  delete raw.sha256;
  mutate(raw);
  if (recompute) raw.sha256 = digestJson(raw);
  else raw.sha256 = originalDigest;
  await mkdir(dir, { recursive: true });
  const file = join(dir, name);
  await writeFile(file, JSON.stringify(raw, null, 2) + '\n');
  return file;
}

async function targetFingerprint(dataDir) {
  const marker = await readFile(join(dataDir, RESTORE_PENDING_FILE), 'utf8');
  const resultFile = await pathExists(join(dataDir, '..', 'restore-access.json'));
  const state = await readFile(join(dataDir, '..', 'restore-state.json'), 'utf8');
  const dbState = await withDataCopy(dataDir, {}, async ({ db }) => ({
    pending: await db.prepare('SELECT * FROM surf_restore_pending WHERE singleton=1').first(),
    users: (await db.prepare(`SELECT id,active,role,department FROM users
      WHERE id IN ('admin','revoke-user','change-user') ORDER BY id`).all()).results,
  }));
  return { marker, resultFile, state, dbState };
}

async function buildNormalFixture() {
  const dir = join(base, 'normal');
  const source = join(dir, 'source');
  const backup = join(dir, 'backup');
  const ledgerPath = join(dir, 'ledger.json');
  await mkdir(dir, { recursive: true });
  const assist = { enabled: true, openai: 'test-openai-key', 'opencode-go': 'test-opencode-key' };
  let site = await launch({ persist: source, assist });
  const data = {};
  let oldCookies;
  try {
    const cookies = {
      admin: await site.login('admin'),
      requester: await site.login('requester'),
      agent: await site.login('agent'),
      manager: await site.login('manager'),
      platform: await site.login('platform-agent'),
      owner: await site.login('service-owner'),
    };
    data.revokeUserId = await createUser(site, cookies.admin, {
      name: 'LEAK-NAME-REVOKE', email: 'leak-revoke@example.test',
      department: '総務', role: 'agent', groupIds: ['helpdesk'],
    });
    data.changeUserId = await createUser(site, cookies.admin, {
      name: 'LEAK-NAME-CHANGE', email: 'leak-change@example.test',
      department: '総務', role: 'admin', groupIds: ['platform'],
    });
    cookies.revoke = await site.login(data.revokeUserId);
    cookies.change = await site.login(data.changeUserId);
    oldCookies = { ...cookies };
    assert.equal((await site.call('audit', cookies.change)).status, 200);

    let response = await site.call('tickets/' + ticket1 + '/labels', cookies.agent, {
      version: 1, labelIds: ['network'],
    }, 'PATCH');
    assert.equal(response.status, 200, await response.clone().text());
    {
      const current = (await okJson(await site.call('tickets/' + ticket1, cookies.admin))).ticket;
      response = await site.call('tickets/' + ticket1, cookies.admin, {
        version: current.version, status: current.status, category: current.category,
        impact: current.impact, urgency: current.urgency, groupId: current.group_id,
        assigneeId: data.revokeUserId, tags: current.tags ?? '',
      }, 'PATCH');
      assert.equal(response.status, 200, await response.clone().text());
    }
    response = await site.call('tickets', cookies.requester, {
      title: 'LEAK-TITLE-MARKER', description: 'LEAK-BODY-MARKER',
      category: 'other', impact: 2, urgency: 2,
    });
    data.markerTicket = (await okJson(response)).targetId;
    response = await site.call('tickets/' + ticket1 + '/replies', cookies.agent, {
      visibility: 'public', body: 'LEAK-REPLY-MARKER',
    });
    assert.ok(response.ok, await response.clone().text());

    const startsAt = new Date(Date.now() - 60000).toISOString();
    const endsAt = new Date(Date.now() + 86400000).toISOString();
    response = await site.call('approval-delegations', cookies.manager, {
      delegateId: 'service-owner', startsAt, endsAt, reason: 'LEAK-DELEGATION-MARKER',
    });
    const delegation = await okJson(response);
    data.delegationId = delegation.targetId;
    response = await site.call('governance/auditors', cookies.admin, {
      userId: 'platform-agent', reason: 'LEAK-AUDITOR-MARKER',
      logFrom: '2026-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
    });
    assert.ok(response.ok, await response.clone().text());
    assert.equal((await site.call('audit', cookies.platform)).status, 200);

    await approveExternal(site, cookies.admin, 'openai', ['draft']);
    await approveExternal(site, cookies.admin, 'opencode-go', ['draft']);
    const approvalState = await okJson(await site.call('assist/external', cookies.admin));
    const draftItems = approvalState.purposes.find((item) => item.id === 'draft').items;
    const legacyScope = {
      draft: [...draftItems],
      reply: ['title', 'description', 'kind', 'category'],
      routing: ['title', 'description', 'kind', 'category', 'groups.id', 'groups.name'],
    };
    const latestLegacy = await site.db.prepare(`SELECT version,provider,endpoint,model
      FROM assist_external_approvals WHERE provider='opencode-go' ORDER BY version DESC LIMIT 1`).first();
    const legacyEvent = await site.db.prepare(`SELECT o.event_id FROM operations o
      JOIN users u ON u.id=o.actor_id
      WHERE o.event_id NOT IN (SELECT event_id FROM assist_external_approvals)
      ORDER BY o.rowid DESC LIMIT 1`).first();
    await site.db.prepare(`INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at)
      VALUES (?,?,?,?,?,?,?)`).bind(
      latestLegacy.version + 1, latestLegacy.provider, latestLegacy.endpoint, latestLegacy.model,
      JSON.stringify(legacyScope), legacyEvent.event_id, new Date().toISOString(),
    ).run();
    response = await site.call('articles', cookies.admin, {
      title: 'LEAK-ARTICLE-TITLE', body: 'LEAK-ARTICLE-BODY',
      category: 'IT', visibility: 'company', publication: 'publish',
    });
    data.articleId = (await okJson(response)).targetId;
  } finally {
    await site.close();
  }

  await createBackup({ source, destination: backup, label: 'normal access fixture' });

  site = await launch({ persist: source, assist });
  try {
    const admin = await site.login('admin');
    const manager = await site.login('manager');
    const agent = await site.login('agent');
    let response = await site.call('users/' + data.revokeUserId, admin, {
      active: false, successor_id: 'agent',
    }, 'PATCH');
    assert.equal(response.status, 200, await response.clone().text());
    response = await site.call('users/' + data.changeUserId, admin, {
      role: 'agent', department: 'IT', groupIds: ['helpdesk'],
    }, 'PATCH');
    assert.equal(response.status, 200, await response.clone().text());
    response = await site.call('approval-delegations/' + data.delegationId + '/cancel', manager, {
      version: 1, reason: 'LEAK-CANCEL-MARKER',
    });
    assert.equal(response.status, 200, await response.clone().text());
    response = await site.call('governance/auditors/platform-agent/revoke', admin, {
      reason: 'LEAK-REVOKE-MARKER',
    });
    assert.equal(response.status, 200, await response.clone().text());
    await approveExternal(site, admin, 'openai', []);
    await approveExternal(site, admin, 'opencode-go', ['draft', 'knowledge']);
    const detail = await okJson(await site.call('tickets/' + ticket1, agent));
    response = await site.call('tickets/' + ticket1 + '/labels', agent, {
      version: detail.ticket.version, labelIds: [],
    }, 'PATCH');
    assert.equal(response.status, 200, await response.clone().text());
    response = await site.call('articles/' + data.articleId, admin, {
      version: 1, title: 'LEAK-ARTICLE-TITLE', body: 'LEAK-ARTICLE-BODY',
      category: 'IT', visibility: 'company', publication: 'unpublish',
    }, 'PATCH');
    assert.equal(response.status, 200, await response.clone().text());
  } finally {
    await site.close();
  }

  await exportAccessLedger({ source, out: ledgerPath });
  const baseline = join(dir, 'baseline');
  const restored = await restoreBackup({ backup, target: baseline });
  assert.equal(restored.report.status, 'verified');
  assert.equal(await pathExists(join(baseline, 'data', RESTORE_PENDING_FILE)), true);
  return {
    dir, source, backup, ledgerPath, baseline,
    backupCreatedAt: restored.report.source_created_at,
    ...data, oldCookies, assist,
  };
}

function scimToken() {
  const token = 'scim-token-' + randomUUID().replaceAll('-', '');
  return {
    token,
    config: {
      provider: 'okta', perMinute: 120, linkOidc: false,
      keys: [{
        digest: createHash('sha256').update('alpha:' + token).digest('hex'),
        expiresAt: Date.now() + 600000,
      }],
    },
  };
}

async function buildCompanyFixture() {
  const dir = join(base, 'company');
  const source = join(dir, 'source');
  const backupFile = join(dir, 'backup.enc');
  const auditFile = join(dir, 'audit.enc');
  const key = 'a'.repeat(64);
  const baseline = join(dir, 'baseline');
  await mkdir(dir, { recursive: true });
  const machineClient = client('alpha', 'monitor', scopes);
  const scim = scimToken();
  const companyConfig = {
    id: 'alpha', mode: 'demo', intake: false, proposals: 'off',
    caseClients: [machineClient.config], requestDrafts: [policy],
    scim: scim.config,
  };
  const assist = { enabled: true, openai: 'test-openai-key', 'opencode-go': 'test-opencode-key' };
  let site = await launch({ persist: source, company: companyConfig, assist });
  const data = {};
  let oldCookies;
  const machine = (url, body, method, token = machineClient.key) => fetch(
    site.origin + '/api/v1/external/' + url, {
      method: method ?? (body !== undefined ? 'POST' : 'GET'),
      headers: {
        authorization: 'Bearer ' + token,
        ...(body !== undefined ? {
          'content-type': 'application/json', 'idempotency-key': randomUUID(),
        } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
  async function createDraft(body) {
    const response = await machine('request-drafts', body);
    return (await okJson(response)).id;
  }
  async function reviewAndSubmit(id, cookie) {
    const reviewResponse = await site.call(draftPath + '/' + id + '/review', cookie, {
      revision: 1, answers,
    });
    const reviewText = await reviewResponse.clone().text();
    assert.ok(reviewResponse.ok, `review ${reviewResponse.status} ${reviewText}`);
    const reviewed = JSON.parse(reviewText);
    const review = {
      reviewId: reviewed.reviewId, revision: reviewed.revision, answers: reviewed.answers,
    };
    const submitResponse = await site.call(draftPath + '/' + id + '/submit', cookie, review);
    const submitText = await submitResponse.clone().text();
    assert.ok(submitResponse.ok, `submit ${submitResponse.status} ${submitText}`);
    return JSON.parse(submitText);
  }
  try {
    const cookies = {
      admin: await site.login('admin'),
      requester: await site.login('requester'),
      manager: await site.login('manager'),
      platform: await site.login('platform-agent'),
      agent: await site.login('agent'),
    };
    const form = additionalForms().find((item) => item.itemId === itemId);
    const created = await okJson(await site.call('catalog-designer', cookies.admin, form));
    const published = await site.call('catalog-designer/' + itemId + '/publish', cookies.admin, {
      draftVersion: created.draft.version, expectedRevision: 0,
    });
    assert.ok(published.ok, await published.clone().text());

    data.revokeUserId = await createUser(site, cookies.admin, {
      name: 'LEAK-NAME-REVOKE', email: 'leak-revoke@example.test',
      department: '総務', role: 'agent', groupIds: ['helpdesk'],
    });
    data.changeUserId = await createUser(site, cookies.admin, {
      name: 'LEAK-NAME-CHANGE', email: 'leak-change@example.test',
      department: '総務', role: 'admin', groupIds: ['platform'],
    });
    cookies.revoke = await site.login(data.revokeUserId);
    cookies.change = await site.login(data.changeUserId);
    oldCookies = { ...cookies };
    assert.equal((await site.call('audit', cookies.change)).status, 200);

    const startsAt = new Date(Date.now() - 60000).toISOString();
    const endsAt = new Date(Date.now() + 86400000).toISOString();
    const delegation = await okJson(await site.call('approval-delegations', cookies.manager, {
      delegateId: 'platform-agent', startsAt, endsAt, reason: 'LEAK-DELEGATION-MARKER',
    }));
    data.delegationId = delegation.targetId;
    data.pendingDraftId = await createDraft(input);
    data.pendingRequestId = (await reviewAndSubmit(data.pendingDraftId, cookies.requester)).targetId;
    assert.equal((await site.call('requests/' + data.pendingRequestId, cookies.platform)).status, 200);
    data.discardDraftId = await createDraft({
      ...input, externalRef: 'discard-me', answers: { ...input.answers, device: 'LEAK-DRAFT-MARKER' },
    });
    assert.equal((await site.call('request-drafts/' + data.discardDraftId, cookies.requester)).status, 200);

    const grant = await site.call('governance/auditors', cookies.admin, {
      userId: 'platform-agent', reason: 'LEAK-AUDITOR-MARKER',
      logFrom: '2026-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
    });
    assert.ok(grant.ok, await grant.clone().text());
    await approveExternal(site, cookies.admin, 'openai', ['draft']);
    await approveExternal(site, cookies.admin, 'opencode-go', ['draft']);

    const createGroup = await fetch(site.origin + '/api/v1/scim/v2/Groups', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + scim.token,
        accept: 'application/scim+json', 'content-type': 'application/scim+json',
      },
      body: JSON.stringify({
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
        displayName: 'LEAK-SCIM-GROUP',
      }),
    });
    data.scimGroupId = (await okJson(createGroup)).id;
  } finally {
    await site.close();
  }

  await seal({ company: 'alpha', kind: 'backup', key, source, output: backupFile });

  site = await launch({ persist: source, company: companyConfig, assist });
  try {
    const admin = await site.login('admin');
    const requester = await site.login('requester');
    const manager = await site.login('manager');
    const response = await site.call(draftPath + '/' + data.discardDraftId + '/discard', requester, {});
    assert.ok(response.ok, await response.clone().text());
    assert.notEqual((await site.call(draftPath + '/' + data.discardDraftId, requester)).status, 200);
    let deactivate = await site.call('users/' + data.revokeUserId, admin, { active: false }, 'PATCH');
    assert.equal(deactivate.status, 200, await deactivate.clone().text());
    deactivate = await site.call('users/' + data.changeUserId, admin, {
      role: 'agent', department: 'IT', groupIds: ['helpdesk'],
    }, 'PATCH');
    assert.equal(deactivate.status, 200, await deactivate.clone().text());
    deactivate = await site.call('approval-delegations/' + data.delegationId + '/cancel', manager, {
      version: 1, reason: 'LEAK-CANCEL-MARKER',
    });
    assert.equal(deactivate.status, 200, await deactivate.clone().text());
    deactivate = await site.call('governance/auditors/platform-agent/revoke', admin, {
      reason: 'LEAK-REVOKE-MARKER',
    });
    assert.equal(deactivate.status, 200, await deactivate.clone().text());
    await approveExternal(site, admin, 'openai', []);
    await approveExternal(site, admin, 'opencode-go', ['draft', 'knowledge']);
    const moved = await site.call('users/requester', admin, { department: 'IT' }, 'PATCH');
    assert.equal(moved.status, 200, await moved.clone().text());
    const scimDelete = await fetch(
      site.origin + '/api/v1/scim/v2/Groups/' + data.scimGroupId, {
        method: 'DELETE',
        headers: { authorization: 'Bearer ' + scim.token, accept: 'application/scim+json' },
      },
    );
    assert.equal(scimDelete.status, 204, await scimDelete.text());
  } finally {
    await site.close();
  }

  await seal({ company: 'alpha', kind: 'audit', key, source, output: auditFile });
  const archive = await unseal({ company: 'alpha', kind: 'audit', key, input: auditFile });
  assert.ok(archive.accessLedger);
  assert.equal(archive.accessLedger.format, ACCESS_LEDGER_FORMAT);
  assert.equal(archive.accessLedger.format_version, ACCESS_LEDGER_VERSION);
  assert.equal(archive.accessLedger.company, 'alpha');

  const recovered = await recover({ company: 'alpha', key, input: backupFile, target: baseline });
  assert.equal(recovered.summary.failed, 0);
  return {
    dir, source, backupFile, auditFile, key, baseline, companyConfig, assist,
    ledger: archive.accessLedger, ...data, oldCookies,
    machineClient, scimToken: scim.token,
  };
}

async function buildLegacyFixture() {
  const dir = join(base, 'legacy');
  const source = join(dir, 'source');
  const backup = join(dir, 'backup');
  const ledgerPath = join(dir, 'ledger.json');
  const baseline = join(dir, 'baseline');
  await mkdir(dir, { recursive: true });
  async function apply(db, path, version) {
    const existing = await db.prepare(
      'SELECT version FROM local_migrations WHERE version = ?').bind(version).first();
    if (existing) return;
    const sql = await readFile(path, 'utf8');
    await db.batch([
      ...splitSqlStatements(sql, path).map((part) => db.prepare(part)),
      db.prepare('INSERT INTO local_migrations(version) VALUES (?)').bind(version),
    ]);
  }
  await withPersistence(source, {}, async ({ db }) => {
    await db.prepare(
      'CREATE TABLE IF NOT EXISTS local_migrations (version TEXT PRIMARY KEY NOT NULL)').run();
    for (const file of (await readdir(join(root, 'migrations'))).sort()) {
      if (/^\d+_.+\.sql$/.test(file) && Number(file.slice(0, 4)) <= 73) {
        await apply(db, join(root, 'migrations', file), file);
      }
    }
    await apply(db, join(root, 'local/seed.sql'), 'local-seed-v1');
    await apply(db, join(root, 'local/catalog-seed.sql'), 'local-catalog-seed-v1');
  });
  const created = await createBackup({ source, destination: backup, label: 'schema 0073' });
  await exportAccessLedger({ source, out: ledgerPath });
  const restored = await restoreBackup({ backup, target: baseline });
  assert.equal(restored.report.status, 'verified');
  return { dir, source, backup, ledgerPath, baseline, backupCreatedAt: created.manifest.created_at };
}

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'surf-restore-access-'));
  normal = await buildNormalFixture();
  company = await buildCompanyFixture();
  legacy = await buildLegacyFixture();
});

after(async () => {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('normal restore applies authority revocations and deleted data before start', async () => {
  const { data } = await copyTarget(normal, 'scenario-normal');
  await assert.rejects(
    start({ persist: data }),
    /権限の控え/,
  );
  const { plan, applied } = await applyPlan({
    data, ledger: normal.ledgerPath, actor: 'admin',
  });
  assert.equal(plan.company, null);
  assert.ok(plan.counts.users_deactivated >= 1);
  assert.ok(plan.counts.delegations_cancelled >= 1);
  assert.ok(plan.counts.auditor_revocations_added >= 1);
  assert.ok(plan.counts.external_approvals_changed >= 1);
  assert.ok(plan.counts.articles_unpublished >= 1);
  assert.ok(plan.counts.deleted_rows.ticket_label_links >= 1);
  assert.ok(plan.counts.unassigned_tickets >= 1);
  assert.ok(plan.target_ids.deactivate_users.includes(normal.revokeUserId));
  assert.ok(plan.target_ids.changed_users.includes(normal.changeUserId));
  assert.deepEqual(plan.target_ids.delegations_cancelled, [normal.delegationId]);
  assert.ok(plan.target_ids.articles_unpublished.includes(normal.articleId));
  assert.equal(plan.blank_period.from, plan.ledger_created_at);
  assert.match(plan.plan_sha256, /^[a-f0-9]{64}$/);
  assert.equal(applied.ok, true);
  assert.equal(await pathExists(join(data, RESTORE_PENDING_FILE)), false);
  const resultFile = JSON.parse(await readFile(join(data, '..', 'restore-access.json'), 'utf8'));
  assert.equal(resultFile.ledger_sha256, plan.ledger_sha256);
  assert.equal(resultFile.plan_sha256, plan.plan_sha256);

  const site = await launch({ persist: data, assist: normal.assist });
  try {
    assert.equal((await site.call('me', normal.oldCookies.requester)).status, 401);
    assert.equal((await site.call('tickets/' + ticket1, normal.oldCookies.requester)).status, 401);
    const revokedLogin = await site.call('local/login', null, { persona: normal.revokeUserId });
    assert.equal(revokedLogin.status, 401);

    const changed = await site.login(normal.changeUserId);
    const me = await okJson(await site.call('me', changed));
    assert.equal(me.user.role, 'agent');
    assert.equal(me.user.department, 'IT');
    assert.equal((await site.call('audit', changed)).status, 403);
    assert.equal((await site.call('desk/labels', changed)).status, 200);

    const agent = await site.login('agent');
    assert.equal((await site.call('desk/labels', agent)).status, 200);
    const ticket = await okJson(await site.call('tickets/' + ticket1, agent));
    const labels = ticket.ticket.labels ?? [];
    assert.equal(labels.some((label) => label.id === 'network' || label.name === 'ネットワーク'), false);
    assert.equal(ticket.ticket.title.length > 0, true);
    assert.equal(ticket.ticket.assignee_id ?? null, null);
    assert.equal(ticket.ticket.group_id, 'helpdesk');

    const manager = await site.login('manager');
    const delegations = await okJson(await site.call('approval-delegations', manager));
    const delegation = delegations.delegations.find((item) => item.id === normal.delegationId);
    assert.ok(delegation);
    assert.equal(delegation.effective_state, 'cancelled');

    const platform = await site.login('platform-agent');
    assert.equal((await site.call('audit', platform)).status, 403);

    const admin = await site.login('admin');
    const external = await okJson(await site.call('assist/external', admin));
    assert.equal(external.destinations.find((item) => item.provider === 'openai').current, null);
    assert.deepEqual(
      external.destinations.find((item) => item.provider === 'opencode-go').current.purposes,
      ['draft'],
    );
    assert.ok(external.history.some((row) => row.provider === 'opencode-go'
      && row.purposes.includes('reply') && row.purposes.includes('routing')));
    assert.equal((await site.call('articles/' + normal.articleId, admin)).status, 404);

    const requester = await site.login('requester');
    assert.equal((await site.call('tickets/' + ticket1, requester)).status, 200);
    assert.equal((await site.call('tickets/' + normal.markerTicket, requester)).status, 200);
  } finally {
    await site.close();
  }
});

test('restore revokes active grants and stops destinations and connections missing from the ledger', async () => {
  const { data } = await copyTarget(normal, 'deleted-state-snapshots');
  let grant;
  const baselineLedger = await withPersistence(data, {}, async ({ db }) => {
    grant = await db.prepare(`SELECT g.id,g.user_id,g.expires_at
      FROM governance_auditor_grants g
      WHERE g.user_id='platform-agent'
        AND NOT EXISTS (SELECT 1 FROM governance_auditor_revocations r WHERE r.grant_id=g.id)
      LIMIT 1`).first();
    return buildAccessLedger(db, { company: null, now: Date.now() });
  });
  assert.ok(grant);
  const grantRows = baselineLedger.tables.governance_auditor_grants.rows;
  const recordedGrant = grantRows.find((row) => row.id === grant.id);
  assert.deepEqual(recordedGrant, {
    id: grant.id, user_id: 'platform-agent', expires_at: grant.expires_at, effective: 1,
  });
  assert.deepEqual(Object.keys(recordedGrant).sort(), ['effective', 'expires_at', 'id', 'user_id']);
  assert.equal(JSON.stringify(recordedGrant).includes('LEAK-AUDITOR-MARKER'), false);

  const at = '2026-12-01T00:00:00.000Z';
  await withPersistence(data, {}, async ({ db }) => {
    const event = await db.prepare('SELECT event_id FROM operations LIMIT 1').first('event_id');
    await db.batch([
      db.prepare(`INSERT INTO agent_absences(id,user_id,stand_in_id,starts_at,ends_at,created_by,created_at,updated_at,event_id)
        VALUES ('absence-1','agent','platform-agent',?,'2999-01-01T00:00:00.000Z','agent',?,?,?)`)
        .bind(at, at, at, event),
      db.prepare(`INSERT INTO report_recipients(user_id,updated_by,created_at,updated_at)
        VALUES ('requester','admin',?,?)`).bind(at, at),
      db.prepare(`INSERT INTO integration_external_ids
        (source,resource_type,external_id,local_id,checksum,active,created_at,updated_at)
        VALUES ('email','user','rt-deleted-ext','requester','x',1,?,?)`).bind(at, at),
    ]);
  });
  const cutoff = '2026-12-20T00:00:00.000Z';
  const ledger = await writeLedger(normal.ledgerPath, join(normal.dir, 'ledgers'),
    'deleted-state-snapshots.json', (raw) => {
      raw.retention = { deleted_cutoffs: { audit: cutoff, settings: cutoff, user: cutoff } };
      raw.tables.governance_auditor_grants.rows =
        raw.tables.governance_auditor_grants.rows.filter((row) => row.id !== grant.id);
      raw.tables.governance_auditor_revocations.rows =
        raw.tables.governance_auditor_revocations.rows.filter((row) => row.grant_id !== grant.id);
      raw.tables.catalog_approval_delegations.rows =
        raw.tables.catalog_approval_delegations.rows.filter((row) => row.id !== normal.delegationId);
      raw.tables.agent_absences.rows = [];
      raw.tables.report_recipients.rows =
        raw.tables.report_recipients.rows.filter((row) => row.user_id !== 'requester');
      raw.tables.delivery_destinations.rows =
        raw.tables.delivery_destinations.rows
          .filter((row) => !(row.user_id === 'requester' && row.channel === 'email'));
      const connection = raw.tables.integration_connections.rows.find((row) => row.source === 'email');
      if (connection) connection.status = 'disabled';
      else raw.tables.integration_connections.rows.push({ source: 'email', status: 'disabled' });
      raw.tables.integration_external_ids.rows =
        raw.tables.integration_external_ids.rows.filter((row) =>
          !(row.source === 'email' && row.resource_type === 'user' &&
            row.external_id === 'rt-deleted-ext'));
    });
  const { plan, applied } = await applyPlan({ data, ledger, actor: 'admin' });
  assert.ok(plan.target_ids.auditor_revocations_added.includes(grant.id));
  assert.ok(plan.target_ids.delegations_cancelled.includes(normal.delegationId));
  assert.ok(plan.target_ids.absences_cancelled.includes('absence-1'));
  assert.ok(plan.target_ids.report_recipients_stopped.includes('requester'));
  assert.ok(plan.target_ids.delivery_destinations_stopped.some((row) =>
    row.user_id === 'requester' && row.channel === 'email'));
  assert.ok(plan.target_ids.integration_connections_disabled.includes('email'));
  assert.ok(plan.target_ids.integration_external_ids_disabled.some((row) =>
    row.source === 'email' && row.resource_type === 'user' && row.external_id === 'rt-deleted-ext'));
  assert.equal(applied.ok, true);
  await withDataCopy(data, {}, async ({ db }) => {
    const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
    // Rows retention had removed keep an end inside the deleted period.
    assert.equal((await one('SELECT revoked_at FROM governance_auditor_revocations WHERE grant_id=?',
      grant.id)).revoked_at, cutoff);
    assert.ok((await one('SELECT cancelled_at FROM catalog_approval_delegations WHERE id=?',
      normal.delegationId)).cancelled_at <= cutoff);
    assert.equal((await one("SELECT cancelled_at FROM agent_absences WHERE id='absence-1'")).cancelled_at, cutoff);
    const endOf = async (table, id) => (await one(
      'SELECT ended_at FROM retention_ends WHERE table_name=? AND target_id=?', table, id))?.ended_at;
    assert.equal(await endOf('report_recipients', 'requester'), cutoff);
    assert.equal(await endOf('delivery_destinations', 'requester:email'), cutoff);
    assert.equal(await endOf('integration_external_ids', 'email:user:rt-deleted-ext'), cutoff);
    // The ledger still carries this row as disabled, so it was not removed.
    assert.ok(await endOf('integration_connections', 'email') > cutoff);
    assert.equal((await one('SELECT state FROM catalog_approval_delegations WHERE id=?',
      normal.delegationId)).state, 'cancelled');
    assert.equal((await one("SELECT state FROM agent_absences WHERE id='absence-1'")).state, 'cancelled');
    assert.equal(Number((await one("SELECT active FROM report_recipients WHERE user_id='requester'")).active), 0);
    assert.equal(Number((await one(`SELECT active FROM delivery_destinations
      WHERE user_id='requester' AND channel='email'`)).active), 0);
    assert.equal((await one("SELECT status FROM integration_connections WHERE source='email'")).status, 'disabled');
    assert.equal(Number((await one(`SELECT active FROM integration_external_ids
      WHERE source='email' AND resource_type='user' AND external_id='rt-deleted-ext'`)).active), 0);
  });

  // An old ledger without the active-grant snapshot is rejected when audit
  // retention cutoffs exist, because the active grants cannot be determined.
  const oldWithCutoff = await writeLedger(normal.ledgerPath,
    join(normal.dir, 'ledgers'), 'old-no-active-grants-cutoff.json', (raw) => {
      delete raw.tables.governance_auditor_grants;
      raw.retention = {
        deleted_cutoffs: { audit: new Date(Date.now() - 2 * 86400000).toISOString() },
      };
    });
  const oldData = await copyTarget(normal, 'old-ledger-active-grants-cutoff');
  await assert.rejects(
    planAccessApply({ data: oldData.data, ledger: oldWithCutoff, actor: 'admin' }),
    (error) => error.code === 'RESTORE_ACCESS_LEDGER_OLD',
  );
  const oldWithoutCutoff = await writeLedger(normal.ledgerPath,
    join(normal.dir, 'ledgers'), 'old-no-active-grants.json', (raw) => {
      delete raw.tables.governance_auditor_grants;
      raw.retention = { deleted_cutoffs: {} };
    });
  const legacyData = await copyTarget(normal, 'old-ledger-active-grants');
  const legacyPlan = await planAccessApply({
    data: legacyData.data, ledger: oldWithoutCutoff, actor: 'admin',
  });
  assert.match(legacyPlan.plan_sha256, /^[a-f0-9]{64}$/);
});

test('restore keeps state revocations, narrowing, disabled groups and removed SCIM/read grants with cutoffs', async () => {
  const { data } = await copyTarget(normal, 'scenario-cutoffs-all-kinds');
  const disabledGroup = 'rt-cutoff-group';
  await withPersistence(data, {}, async ({ db }) => {
    await db.prepare(`INSERT INTO support_groups(id,name,active,successor_id)
      VALUES (?,?,1,NULL)`).bind(disabledGroup, 'cutoff disabled group').run();
  });
  const ledger = await writeLedger(normal.ledgerPath, join(normal.dir, 'ledgers'),
    'cutoffs-all-kinds.json', (raw) => {
      raw.retention = {
        deleted_cutoffs: Object.fromEntries([
          'ticket', 'request', 'change', 'knowledge', 'asset',
          'settings', 'draft', 'user', 'audit', 'record',
        ].map((kind) => [kind, '2999-01-01T00:00:00.000Z'])),
      };
    });
  const { plan, applied } = await applyPlan({ data, ledger, actor: 'admin' });
  assert.ok(plan.counts.articles_unpublished >= 1);
  assert.ok(plan.counts.external_approvals_changed >= 1);
  assert.ok(plan.counts.groups_updated >= 1);
  assert.ok(plan.target_ids.changed_groups.includes(disabledGroup));
  assert.ok(plan.target_ids.memberships_removed.some((row) =>
    row.user_id === normal.changeUserId && row.group_id === 'platform'));
  assert.equal(applied.ok, true);
  await withDataCopy(data, {}, async ({ db }) => {
    const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
    assert.equal((await one('SELECT published_version FROM articles WHERE id=?',
      normal.articleId)).published_version, null);
    assert.equal((await one(`SELECT scope FROM assist_external_approvals
      WHERE provider='openai' ORDER BY version DESC LIMIT 1`)).scope, '{}');
    assert.equal(Number((await one('SELECT active FROM support_groups WHERE id=?',
      disabledGroup)).active), 0);
    assert.equal(Boolean(await one(`SELECT 1 FROM memberships
      WHERE user_id=? AND group_id='platform'`, normal.changeUserId)), false);
  });
});

test('restore keeps SCIM membership and read releases removed even with all retention cutoffs present', async () => {
  const { data } = await copyTarget(company, 'scenario-cutoffs-scim');
  const groupId = company.scimGroupId;
  const scimUser = 'rt-cutoff-scim-user';
  const readRequest = 'rt-cutoff-read-request';
  const at = '2026-12-01T00:00:00.000Z';
  await withPersistence(data, {
    d1Name: 'surf-local', r2Bucket: 'surf-attachments-local',
  }, async ({ db }) => {
    const event = await db.prepare('SELECT event_id FROM operations LIMIT 1').first('event_id');
    await db.batch([
      db.prepare(`INSERT INTO surf_scim_users
        (id,user_id,user_name,external_id,created_at,updated_at,deleted_at)
        VALUES (?,'requester',?,NULL,?,?,NULL)`).bind(scimUser, scimUser, at, at),
      db.prepare('INSERT INTO surf_scim_group_members(group_id,scim_user_id) VALUES (?,?)')
        .bind(groupId, scimUser),
      db.prepare(`INSERT INTO surf_request_read_holds(request_id,requester_id,version)
        VALUES (?, 'requester', 1)`).bind(readRequest),
      db.prepare(`INSERT INTO surf_request_read_releases
        (request_id,client,source,viewer,coverage,authz,event_id)
        VALUES (?,'desk','monitor','requester','group',1,?)`).bind(readRequest, event),
    ]);
  });
  const ledger = join(company.dir, 'cutoff-scim-ledger.json');
  const raw = structuredClone(company.ledger);
  delete raw.sha256;
  raw.retention = {
    deleted_cutoffs: Object.fromEntries([
      'ticket', 'request', 'change', 'knowledge', 'asset',
      'settings', 'draft', 'user', 'audit', 'record',
    ].map((kind) => [kind, '2999-01-01T00:00:00.000Z'])),
  };
  if (!raw.tables.surf_scim_groups.rows.some((row) => row.id === groupId)) {
    raw.tables.surf_scim_groups.rows.push({ id: groupId });
  }
  if (!raw.tables.surf_scim_users.rows.some((row) => row.id === scimUser)) {
    raw.tables.surf_scim_users.rows.push({
      id: scimUser, user_id: 'requester', deleted_at: null, external_id: null,
    });
  }
  raw.sha256 = digestJson(raw);
  await writeFile(ledger, JSON.stringify(raw, null, 2) + '\n');
  const options = { data, ledger, actor: 'admin', company: 'alpha' };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.scim_group_members_removed >= 1);
  assert.ok(plan.counts.read_releases_removed >= 1);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  await withDataCopy(data, {
    d1Name: 'surf-local', r2Bucket: 'surf-attachments-local',
  }, async ({ db }) => {
    assert.equal(Boolean(await db.prepare(`SELECT 1 FROM surf_scim_group_members
      WHERE group_id=? AND scim_user_id=?`).bind(groupId, scimUser).first()), false);
    assert.ok(await db.prepare('SELECT 1 FROM surf_scim_groups WHERE id=?').bind(groupId).first());
    assert.equal(Boolean(await db.prepare(
      'SELECT 1 FROM surf_request_read_releases WHERE request_id=?').bind(readRequest).first()), false);
  });
});

test('company restore keeps run null, applies revocations from the encrypted audit ledger and resumes', async () => {
  const { data } = await copyTarget(company, 'scenario-company');
  await assert.rejects(
    start({ persist: data, company: company.companyConfig }),
    /権限の控え/,
  );
  const before = await withDataCopy(data, { d1Name: 'surf-local', r2Bucket: 'surf-attachments-local' }, async ({ db }) => {
    const row = await db.prepare('SELECT run FROM surf_company WHERE singleton=1').first();
    return row ? row.run : 'missing';
  });
  assert.equal(before, null);
  const plan = await planAuditAccess({
    company: 'alpha', key: company.key, input: company.auditFile,
    data, actor: 'admin',
  });
  assert.equal(plan.company, 'alpha');
  assert.ok(plan.counts.delegations_cancelled >= 1);
  assert.ok(plan.counts.drafts_discarded >= 1);
  assert.ok(plan.counts.scim_groups_removed >= 1);
  assert.ok(plan.counts.deleted_rows.surf_draft_payloads >= 1);
  assert.ok(plan.target_ids.deactivate_users.includes(company.revokeUserId));
  assert.ok(plan.target_ids.delegations_cancelled.includes(company.delegationId));
  assert.ok(plan.target_ids.scim_groups_removed.includes(company.scimGroupId));
  assert.ok(plan.target_ids.drafts_discarded.includes(company.discardDraftId));
  const applied = await applyAuditAccess({
    company: 'alpha', key: company.key, input: company.auditFile,
    data, actor: 'admin', confirm: plan.plan_sha256,
  });
  assert.equal(applied.ok, true);
  const holdVersion = async (dir) => withDataCopy(dir, {}, async ({ db }) => db.prepare(
    'SELECT version FROM surf_request_read_holds WHERE request_id=?').bind(company.pendingRequestId).first('version'));
  assert.ok(await holdVersion(data) >= await holdVersion(company.source));
  const afterRun = await withDataCopy(data, { d1Name: 'surf-local', r2Bucket: 'surf-attachments-local' }, async ({ db }) => {
    const row = await db.prepare('SELECT run FROM surf_company WHERE singleton=1').first();
    const payloads = await db.prepare('SELECT count(*) AS n FROM surf_draft_payloads').first();
    const grants = await db.prepare(`SELECT count(*) AS n FROM governance_auditor_revocations
      WHERE grant_id IN (SELECT id FROM governance_auditor_grants WHERE user_id='platform-agent')`).first();
    return { run: row?.run ?? null, payloads: payloads.n, grants: grants.n };
  });
  assert.equal(afterRun.run, null);
  assert.equal(afterRun.payloads, 0);
  assert.equal(afterRun.grants, 1);

  const site = await launch({ persist: data, company: company.companyConfig, assist: company.assist });
  try {
    assert.equal((await site.call('me', company.oldCookies.requester)).status, 401);
    assert.equal((await site.call('local/login', null, { persona: company.revokeUserId })).status, 401);
    const changed = await site.login(company.changeUserId);
    const me = await okJson(await site.call('me', changed));
    assert.equal(me.user.role, 'agent');
    assert.equal(me.user.department, 'IT');
    assert.equal((await site.call('audit', changed)).status, 403);
    assert.equal((await site.call('desk/labels', changed)).status, 200);

    const platform = await site.login('platform-agent');
    assert.equal((await site.call('requests/' + company.pendingRequestId, platform)).status, 404);
    assert.ok([403, 404].includes((await site.call('requests/' + company.pendingRequestId + '/decision', platform, {
      version: 1, decision: 'approve', reason: '',
    })).status));
    assert.equal((await site.call('audit', platform)).status, 403);

    const manager = await site.login('manager');
    assert.equal((await site.call('requests/' + company.pendingRequestId, manager)).status, 200);
    const delegation = await okJson(await site.call('approval-delegations', manager));
    assert.equal(
      delegation.delegations.find((item) => item.id === company.delegationId).effective_state,
      'cancelled',
    );

    const requester = await site.login('requester');
    const drafts = await okJson(await site.call('request-drafts', requester));
    assert.equal(drafts.items.some((item) => item.id === company.discardDraftId), false);
    const externalDraft = await okJson(await fetch(
      site.origin + '/api/v1/external/request-drafts/' + company.discardDraftId, {
        headers: { authorization: 'Bearer ' + company.machineClient.key },
      },
    ));
    assert.equal(externalDraft.status, 'discarded');
    assert.notEqual(
      (await site.call('request-drafts/' + company.discardDraftId, requester)).status,
      200,
    );

    const admin = await site.login('admin');
    const external = await okJson(await site.call('assist/external', admin));
    assert.equal(external.destinations.find((item) => item.provider === 'openai').current, null);
    assert.deepEqual(
      external.destinations.find((item) => item.provider === 'opencode-go').current.purposes,
      ['draft'],
    );
    const scimGroup = await fetch(
      site.origin + '/api/v1/scim/v2/Groups/' + company.scimGroupId, {
        headers: {
          authorization: 'Bearer ' + company.scimToken,
          accept: 'application/scim+json',
        },
      },
    );
    assert.equal(scimGroup.status, 404);
  } finally {
    await site.close();
  }
});

test('decisions recorded only in the ledger are applied and unknown references are left empty', async () => {
  const { data } = await copyTarget(normal, 'ledger-decisions');
  const hash = 'a'.repeat(64);
  const at = '2026-12-01T00:00:00.000Z';
  await withPersistence(data, {}, async ({ db }) => {
    const event = await db.prepare('SELECT event_id FROM operations LIMIT 1').first('event_id');
    await db.batch([
      db.prepare(`INSERT INTO agent_absences(id,user_id,stand_in_id,starts_at,ends_at,created_by,created_at,updated_at,event_id)
        VALUES ('absence-1','agent','platform-agent',?,'2999-01-01T00:00:00.000Z','agent',?,?,?)`).bind(at, at, at, event),
      db.prepare(`INSERT INTO report_recipients(user_id,updated_by,created_at,updated_at) VALUES ('manager','admin',?,?)`).bind(at, at),
      db.prepare(`INSERT INTO integration_ai_preferences(user_id,enabled,updated_at) VALUES ('requester',1,?),('agent',1,?)`).bind(at, at),
      db.prepare(`INSERT INTO policy_versions(id,code,revision,edition,title,owner,effective,expires,classification,audience,
        allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,reviewer_id,created_at)
        VALUES ('policy-1','P-1',1,'1','Policy','IT','2026-01-01','2999-01-01','internal','company',0,0,0,'p.txt','p1',1,?,'body',?,'admin','manager',?)`)
        .bind(hash, hash, at),
    ]);
  });
  let narrowed;
  const ledger = await writeLedger(normal.ledgerPath, join(normal.dir, 'ledgers'), 'decisions.json', (raw) => {
    raw.tables.agent_absences.rows = [{ id: 'absence-1', state: 'cancelled' }];
    raw.tables.report_recipients.rows = [{ user_id: 'manager', active: 0 }];
    raw.tables.integration_ai_preferences.rows = [{ user_id: 'agent', enabled: 1 }, { user_id: 'requester', enabled: 0 }];
    raw.tables.policy_withdrawals.rows = [{ code: 'P-1', version_id: 'policy-1', actor_id: 'admin', withdrawn_at: at }];
    raw.remaining_ids.retained.policy_versions.rows = [{ id: 'policy-1' }, { id: 'policy-2' }];
    raw.tables.assist_reply_policies.rows.push({ version: 99 });
    narrowed = raw.tables.articles_published.rows.find((row) => row.visibility !== 'agents');
    narrowed.visibility = 'agents';
    raw.tables.users.rows.push({ id: 'new-user', active: 1, role: 'approver', department: 'IT', manager_id: null });
    raw.tables.users.rows.find((row) => row.id === 'requester').manager_id = 'new-user';
    raw.tables.catalog_managers.rows = [
      { user_id: 'agent', approver_id: 'admin' }, { user_id: 'requester', approver_id: 'new-user' }];
    raw.tables.catalog_owners.rows = raw.tables.catalog_owners.rows.map((row) => ({ ...row, approver_id: 'new-user' }));
  });
  const { plan } = await applyPlan({ data, ledger, actor: 'admin' });
  assert.deepEqual(plan.target_ids.only_in_ledger_users, ['new-user']);
  assert.ok(plan.target_ids.unresolved_references.some((row) => row.table === 'users' && row.id === 'requester'));
  assert.ok(plan.target_ids.unresolved_references.some((row) => row.table === 'catalog_owners'));
  assert.deepEqual(plan.target_ids.policy_versions_only_in_ledger, ['policy-2']);
  assert.ok(plan.target_ids.articles_unpublished.includes(narrowed.id));
  await withDataCopy(data, {}, async ({ db }) => {
    const one = (sql, ...args) => db.prepare(sql).bind(...args).first();
    assert.equal((await one("SELECT state FROM agent_absences WHERE id='absence-1'")).state, 'cancelled');
    assert.equal((await one("SELECT active FROM report_recipients WHERE user_id='manager'")).active, 0);
    assert.equal((await one("SELECT enabled FROM integration_ai_preferences WHERE user_id='requester'")).enabled, 0);
    assert.equal((await one("SELECT enabled FROM integration_ai_preferences WHERE user_id='agent'")).enabled, 1);
    assert.equal((await one('SELECT code FROM policy_withdrawals')).code, 'P-1');
    assert.equal((await one('SELECT mode FROM assist_modes ORDER BY version DESC LIMIT 1')).mode, 'paused');
    assert.equal((await one('SELECT published_version FROM articles WHERE id=?', narrowed.id)).published_version, null);
    assert.equal((await one("SELECT manager_id FROM users WHERE id='requester'")).manager_id, null);
    assert.equal((await one("SELECT count(*) AS n FROM catalog_managers WHERE user_id='requester'")).n, 0);
    assert.equal((await one('SELECT count(*) AS n FROM catalog_owners')).n, 0);
    assert.equal((await one("SELECT count(*) AS n FROM users WHERE id='new-user'")).n, 0);
  });
  const site = await launch({ persist: data, assist: normal.assist });
  try {
    await site.login('admin');
  } finally {
    await site.close();
  }
});

test('data from an older version without a recorded table can still take the ledger', async () => {
  const { data } = await copyTarget(legacy, 'older-table');
  await withPersistence(data, {}, async ({ db }) => { await db.prepare('DROP TABLE asset_relations').run(); });
  const ledger = await writeLedger(legacy.ledgerPath, join(legacy.dir, 'ledgers'), 'newer.json', (raw) => {
    raw.remaining_ids.deleted.asset_relations.rows.push({ source_id: 'a', target_id: 'b', type: 'uses' });
  });
  assert.match((await planAccessApply({ data, ledger, actor: 'admin' })).plan_sha256, /^[a-f0-9]{64}$/);
});

async function latestExternalStops(data) {
  return await withDataCopy(data, {}, async ({ db }) => {
    const rows = (await db.prepare(`SELECT s.kind,s.target,s.stopped FROM external_stops s
      WHERE s.version=(SELECT max(x.version) FROM external_stops x
        WHERE x.kind=s.kind AND x.target=s.target)`).all()).results;
    return Object.fromEntries(rows.map((row) => [row.kind + '\0' + row.target, row.stopped]));
  });
}

async function restoreOperations(data, action) {
  return await withDataCopy(data, {}, async ({ db }) =>
    (await db.prepare('SELECT target_id,detail FROM operations WHERE action=? ORDER BY target_id')
      .bind(action).all()).results);
}

async function insertRestoredStop(data, kind, target, stopped, version) {
  const eventId = randomUUID();
  await withPersistence(data, {}, async ({ db }) => {
    const now = new Date().toISOString();
    await db.batch([
      db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES (?, 'admin', ?, ?, ?, ?, ?, ?, ?)`).bind(
        eventId, randomUUID(), stopped ? 'external.stop' : 'external.resume',
        kind + (target ? ':' + target : ''), 'restore-test',
        JSON.stringify({ kind, target }), randomUUID(), now,
      ),
      db.prepare(`INSERT INTO external_stops(version,kind,target,stopped,event_id,created_at)
        VALUES (?,?,?,?,?,?)`).bind(version, kind, target, stopped ? 1 : 0, eventId, now),
    ]);
  });
  return eventId;
}

test('restore access restores stopped external integrations without resuming newer stops', async () => {
  {
    const { data } = await copyTarget(normal, 'restore-stops-ledger');
    const ledger = await writeLedger(normal.ledgerPath, join(normal.dir, 'ledgers'), 'stops.json', (raw) => {
      raw.tables.external_stops.rows = [
        { version: 1, kind: 'case', target: 'restore-desk', stopped: 1, created_at: '2026-12-01T00:00:00.000Z' },
        { version: 2, kind: 'email', target: '', stopped: 1, created_at: '2026-12-01T00:00:00.000Z' },
        { version: 3, kind: 'slack', target: '', stopped: 0, created_at: '2026-12-01T00:00:00.000Z' },
      ];
    });
    const plan = await planAccessApply({ data, ledger, actor: 'admin' });
    assert.equal(plan.counts.external_stops_added, 2);
    assert.deepEqual(plan.target_ids.external_stops, [
      { kind: 'case', target: 'restore-desk' },
      { kind: 'email', target: '' },
    ]);
    const applied = await applyAccessApply({
      data, ledger, actor: 'admin', confirm: plan.plan_sha256,
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.counts.external_stops_added, 2);
    assert.deepEqual(await latestExternalStops(data), {
      'case\0restore-desk': 1,
      'email\0': 1,
    });
    const audits = await restoreOperations(data, 'restore.access.external.stop');
    assert.deepEqual(audits.map((row) => row.target_id), ['case:restore-desk', 'email']);
  }

  {
    const { data } = await copyTarget(normal, 'restore-stops-kept');
    const stopEvents = [
      await insertRestoredStop(data, 'case', 'already-stopped', true, 4),
      await insertRestoredStop(data, 'summary', 'resumed-ledger', true, 5),
    ];
    const ledger = await writeLedger(normal.ledgerPath, join(normal.dir, 'ledgers'), 'kept-stops.json', (raw) => {
      raw.operation_ids.push(...stopEvents);
      raw.tables.external_stops.rows = [
        { version: 8, kind: 'case', target: 'already-stopped', stopped: 1, created_at: '2026-12-01T00:00:00.000Z' },
        { version: 9, kind: 'summary', target: 'resumed-ledger', stopped: 0, created_at: '2026-12-01T00:00:00.000Z' },
      ];
    });
    const plan = await planAccessApply({ data, ledger, actor: 'admin' });
    assert.equal(plan.counts.external_stops_added, 0);
    assert.deepEqual(plan.target_ids.external_stops, []);
    const applied = await applyAccessApply({
      data, ledger, actor: 'admin', confirm: plan.plan_sha256,
    });
    assert.equal(applied.ok, true);
    assert.deepEqual(await latestExternalStops(data), {
      'case\0already-stopped': 1,
      'summary\0resumed-ledger': 1,
    });
    assert.deepEqual(await restoreOperations(data, 'restore.access.external.stop'), []);
  }

  {
    const { data } = await copyTarget(normal, 'restore-stops-legacy-ledger');
    const ledger = await writeLedger(normal.ledgerPath, join(normal.dir, 'ledgers'), 'no-stops-table.json', (raw) => {
      delete raw.tables.external_stops;
    });
    const plan = await planAccessApply({ data, ledger, actor: 'admin' });
    assert.equal(plan.counts.external_stops_added, 0);
    assert.deepEqual(plan.target_ids.external_stops, []);
    const applied = await applyAccessApply({
      data, ledger, actor: 'admin', confirm: plan.plan_sha256,
    });
    assert.equal(applied.ok, true);
    assert.deepEqual(await restoreOperations(data, 'restore.access.external.stop'), []);
  }
});

test('pending restore refuses start for marker file, D1 marker, interrupted copy, verification failure and backup data', async () => {
  const baselineData = join(normal.baseline, 'data');
  await assert.rejects(start({ persist: baselineData }), /権限の控え/);

  const onlyMarker = await copyTarget(normal, 'pending-file-only');
  await withPersistence(onlyMarker.data, {}, async ({ db }) => {
    await db.prepare('DROP TABLE surf_restore_pending').run();
  });
  await assert.rejects(start({ persist: onlyMarker.data }), /権限の控え/);

  const onlyD1 = await copyTarget(normal, 'pending-d1-only');
  await rm(join(onlyD1.data, RESTORE_PENDING_FILE));
  await assert.rejects(start({ persist: onlyD1.data }), /権限の控え/);

  await assert.rejects(
    () => createBackup({
      source: join(normal.baseline, 'data'),
      destination: join(normal.dir, 'pending-backup'),
    }),
    (error) => error.code === 'SOURCE_PENDING',
  );
  await assert.rejects(
    () => exportAccessLedger({
      source: join(normal.baseline, 'data'),
      out: join(normal.dir, 'pending-ledger.json'),
    }),
    (error) => error.code === 'SOURCE_PENDING',
  );
  await assert.rejects(
    () => createBackup({
      source: onlyD1.data,
      destination: join(normal.dir, 'pending-d1-backup'),
    }),
    (error) => error.code === 'SOURCE_PENDING',
  );
  await assert.rejects(
    () => exportAccessLedger({
      source: onlyD1.data,
      out: join(normal.dir, 'pending-d1-ledger.json'),
    }),
    (error) => error.code === 'SOURCE_PENDING',
  );

  const interrupted = join(normal.dir, 'interrupted-copy');
  await assert.rejects(
    restoreBackup({
      backup: normal.backup,
      target: interrupted,
      hooks: {
        afterCopyFile() { throw new Error('interrupted'); },
      },
    }),
    /interrupted/,
  );
  assert.equal(await pathExists(join(interrupted, 'data', RESTORE_PENDING_FILE)), true);
  await assert.rejects(start({ persist: join(interrupted, 'data') }), /権限の控え/);

  const verificationBackup = join(normal.dir, 'verification-backup');
  await cp(normal.backup, verificationBackup, { recursive: true });
  const manifestPath = join(verificationBackup, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.logical.database.tables.tickets += 1;
  manifest.integrity.logical_sha256 = digestJson(manifest.logical);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await rm(join(verificationBackup, 'backup-state.json'), { force: true });
  const verificationTarget = join(normal.dir, 'verification-target');
  await assert.rejects(
    restoreBackup({ backup: verificationBackup, target: verificationTarget }),
    (error) => error.code === 'RESTORE_VERIFICATION_FAILED',
  );
  assert.equal(await pathExists(join(verificationTarget, 'data', RESTORE_PENDING_FILE)), true);
  await assert.rejects(start({ persist: join(verificationTarget, 'data') }), /権限の控え/);

  await assert.rejects(
    start({ persist: join(normal.backup, 'data') }),
    /バックアップ.*直接起動/,
  );
  const linked = join(normal.dir, 'linked-backup');
  await symlink(join(normal.backup, 'data'), linked);
  await assert.rejects(start({ persist: linked }), /バックアップ.*直接起動/);
});

test('requests before the startup check completes receive 503 while a restore marker exists', async () => {
  const { data } = await copyTarget(normal, 'pending-http');
  const mf = new Miniflare({ ...convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
    cf: false,
    compatibilityDate: '2026-12-08',
    compatibilityFlags: ['fetch_redirect_error'],
    modules: [{ type: 'ESModule', path: join(root, 'dist/index.js') }],
    modulesRoot: root,
    d1Databases: { DB: 'surf-local' },
    r2Buckets: { ATTACHMENTS: 'surf-attachments-local' },
    bindings: { SURF_ENVIRONMENT: 'development', SURF_UNSCOPED_PERSISTENCE: '1' },
    resourcePersistencePath: data,
    assets: {
      directory: join(root, 'public'),
      binding: 'ASSETS',
      run_worker_first: true,
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
    },
  }), telemetry: { enabled: false }, enableDevRegistry: false });
  try {
    const ready = await mf.ready;
    const response = await fetch(ready.origin + '/api/v1/tickets');
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.code, 'COMPANY_NOT_READY');
  } finally {
    await mf.dispose();
  }
});

test('every apply precheck fails without changing the restored data or allowing start', async () => {
  const fixture = normal;
  async function expectFailure(name, { ledger, actor = 'admin', confirm, code, company } = {}) {
    const { data } = await copyTarget(fixture, name);
    const plan = await planAccessApply({
      data, ledger: fixture.ledgerPath, actor: 'admin',
    });
    const before = await targetFingerprint(data);
    await assert.rejects(
      () => applyAccessApply({
        data, ledger: ledger ?? fixture.ledgerPath, actor,
        confirm: confirm ?? plan.plan_sha256, company,
      }),
      (error) => {
        if (code) assert.equal(error.code, code);
        return error instanceof Error;
      },
    );
    assert.deepEqual(await targetFingerprint(data), before);
    await assert.rejects(start({ persist: data }), /権限の控え/);
  }

  const oldLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'old.json', (raw) => {
    raw.created_at = new Date(Date.parse(fixture.backupCreatedAt) - 1000).toISOString();
  });
  await expectFailure('fail-old-ledger', { ledger: oldLedger, code: 'RESTORE_ACCESS_LEDGER_OLD' });

  const lineageLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'lineage.json', (raw) => {
    raw.operation_ids = [];
  });
  await expectFailure('fail-lineage', { ledger: lineageLedger, code: 'RESTORE_ACCESS_LINEAGE' });

  const companyLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'company.json', (raw) => {
    raw.company = 'bravo';
  });
  await expectFailure('fail-company', { ledger: companyLedger, code: 'RESTORE_ACCESS_COMPANY_MISMATCH' });

  const tamperedLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'tampered.json', (raw) => {
    raw.tables.users.rows = [];
  }, false);
  await expectFailure('fail-tampered', { ledger: tamperedLedger, code: 'LEDGER_SHA256' });

  await expectFailure('fail-confirm', { confirm: '0'.repeat(64), code: 'RESTORE_ACCESS_PLAN_MISMATCH' });
  await expectFailure('fail-actor', { actor: 'agent', code: 'RESTORE_ACCESS_ACTOR' });

  const noAdminLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'no-admin.json', (raw) => {
    raw.tables.users.rows = raw.tables.users.rows.map((row) => ({ ...row, active: 0, role: 'requester' }));
  });
  await expectFailure('fail-no-admin', { ledger: noAdminLedger, code: 'RESTORE_ACCESS_ACTOR' });

  const missingIdLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'missing-id.json', (raw) => {
    raw.remaining_ids.retained.tickets.rows = raw.remaining_ids.retained.tickets.rows
      .filter((row) => row.id !== ticket1);
  });
  {
    const { data } = await copyTarget(fixture, 'fail-missing-id');
    const before = await targetFingerprint(data);
    const planError = await planAccessApply({ data, ledger: missingIdLedger, actor: 'admin' })
      .then(() => null, (error) => error);
    assert.equal(planError?.code, 'RESTORE_ACCESS_RETAINED_DATA_MISSING');
    assert.ok((planError?.details?.ids ?? []).includes(ticket1));
    await assert.rejects(
      () => applyAccessApply({
        data, ledger: missingIdLedger, actor: 'admin', confirm: 'f'.repeat(64),
      }),
      (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING',
    );
    assert.deepEqual(await targetFingerprint(data), before);
    await assert.rejects(start({ persist: data }), /権限の控え/);
  }

  const missingTableLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'missing-table.json', (raw) => {
    delete raw.tables.users;
  });
  await expectFailure('fail-missing-table', { ledger: missingTableLedger, code: 'LEDGER_TABLE_MISSING' });

  const unknownVersionLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'unknown-version.json', (raw) => {
    raw.format_version = 2;
  });
  await expectFailure('fail-unknown-version', { ledger: unknownVersionLedger, code: 'LEDGER_FORMAT' });

  {
    const { data } = await copyTarget(fixture, 'fail-marker-mismatch');
    const markerPath = join(data, RESTORE_PENDING_FILE);
    const marker = JSON.parse(await readFile(markerPath, 'utf8'));
    marker.backup_id = 'different-backup';
    await writeFile(markerPath, JSON.stringify(marker, null, 2) + '\n');
    const before = await targetFingerprint(data);
    const plan = await planAccessApply({ data, ledger: fixture.ledgerPath, actor: 'admin' })
      .then(() => null, (error) => error);
    assert.equal(plan?.code, 'RESTORE_PENDING_MISMATCH');
    await assert.rejects(
      () => applyAccessApply({
        data, ledger: fixture.ledgerPath, actor: 'admin', confirm: 'f'.repeat(64),
      }),
      (error) => error.code === 'RESTORE_PENDING_MISMATCH',
    );
    assert.deepEqual(await targetFingerprint(data), before);
    await assert.rejects(start({ persist: data }), /権限の控え/);
  }
});

test('a failed apply batch rolls back and can be retried with the same confirmation', async () => {
  const { data } = await copyTarget(normal, 'retry-trigger');
  const plan = await planAccessApply({ data, ledger: normal.ledgerPath, actor: 'admin' });
  await withPersistence(data, {}, async ({ db }) => {
    await db.prepare(`CREATE TRIGGER fail_restore_access BEFORE UPDATE ON users
      WHEN NEW.id = '${normal.changeUserId}'
      BEGIN SELECT RAISE(ABORT, 'forced restore failure'); END`).run();
  });
  const before = await targetFingerprint(data);
  await assert.rejects(
    () => applyAccessApply({
      data, ledger: normal.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
    }),
    /forced restore failure|planned/i,
  );
  assert.deepEqual(await targetFingerprint(data), before);
  assert.equal(await pathExists(join(data, '..', 'restore-access.json')), false);
  await assert.rejects(start({ persist: data }), /権限の控え/);
  await withPersistence(data, {}, async ({ db }) => {
    await db.prepare('DROP TRIGGER fail_restore_access').run();
  });
  const applied = await applyAccessApply({
    data, ledger: normal.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
  });
  assert.equal(applied.ok, true);
  const site = await launch({ persist: data, assist: normal.assist });
  try {
    assert.equal((await site.call('local/login', null, { persona: normal.revokeUserId })).status, 401);
    assert.equal((await site.call('desk/labels', await site.login('agent'))).status, 200);
  } finally {
    await site.close();
  }
});

test('apply finishes when the batch completed but the pending file remains', async () => {
  const { data } = await copyTarget(normal, 'retry-marker-file');
  const plan = await planAccessApply({ data, ledger: normal.ledgerPath, actor: 'admin' });
  await assert.rejects(
    () => applyAccessApply({
      data, ledger: normal.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
      hooks: { afterBatch() { throw new Error('stop after batch'); } },
    }),
    /stop after batch/,
  );
  assert.equal(await pathExists(join(data, RESTORE_PENDING_FILE)), true);
  assert.equal(await pathExists(join(data, '..', 'restore-access.json')), false);
  await assert.rejects(start({ persist: data }), /権限の控え/);
  // Another plan neither finishes the apply nor leaves a result.
  await assert.rejects(
    () => applyAccessApply({
      data, ledger: normal.ledgerPath, actor: 'admin', confirm: '0'.repeat(64),
    }),
    (error) => error.code === 'RESTORE_ACCESS_PLAN_MISMATCH',
  );
  assert.equal(await pathExists(join(data, RESTORE_PENDING_FILE)), true);
  assert.equal(await pathExists(join(data, '..', 'restore-access.json')), false);
  const resumed = await applyAccessApply({
    data, ledger: normal.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
  });
  assert.equal(resumed.ok, true);
  assert.equal(resumed.finished_only, true);
  assert.deepEqual(resumed.counts, plan.counts);
  assert.equal(resumed.plan_sha256, plan.plan_sha256);
  assert.equal(await pathExists(join(data, RESTORE_PENDING_FILE)), false);
  const site = await launch({ persist: data, assist: normal.assist });
  try {
    assert.equal((await site.call('desk/labels', await site.login('agent'))).status, 200);
  } finally {
    await site.close();
  }
});

test('apply finishes with the saved result when only the pending file remains', async () => {
  const { data } = await copyTarget(normal, 'retry-saved-result');
  const plan = await planAccessApply({ data, ledger: normal.ledgerPath, actor: 'admin' });
  await assert.rejects(
    () => applyAccessApply({
      data, ledger: normal.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
      hooks: { beforeMarkerRemoval() { throw new Error('stop before marker removal'); } },
    }),
    /stop before marker removal/,
  );
  const file = join(data, '..', 'restore-access.json');
  const saved = await readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(saved).target_ids, plan.target_ids);
  const resumed = await applyAccessApply({
    data, ledger: normal.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
  });
  assert.deepEqual(resumed, { ...JSON.parse(saved), finished_only: true, replay: false });
  assert.equal(await readFile(file, 'utf8'), saved);
  assert.equal(await pathExists(join(data, RESTORE_PENDING_FILE)), false);
});

test('the access ledger excludes names, emails, ticket text, reasons and sessions', async () => {
  const normalText = await readFile(normal.ledgerPath, 'utf8');
  const archive = await unseal({
    company: 'alpha', kind: 'audit', key: company.key, input: company.auditFile,
  });
  const companyText = JSON.stringify(archive.accessLedger);
  for (const marker of markers) {
    assert.equal(normalText.includes(marker), false, `normal ledger contains ${marker}`);
    assert.equal(companyText.includes(marker), false, `company ledger contains ${marker}`);
  }
  for (const cookie of Object.values(normal.oldCookies)) {
    const token = cookie.split('=')[1];
    assert.equal(normalText.includes(token), false);
  }
  assert.equal(/"(?:name|email|title|description|body|reason)"\s*:/.test(normalText), false);
});

test('a schema up to 0073 restores, applies the ledger and starts with the next migration', async () => {
  const { data } = await copyTarget(legacy, 'scenario-0073');
  const before = await withDataCopy(data, {}, async ({ db }) => {
    const columns = (await db.prepare('PRAGMA table_info(access_events)').all()).results
      .map((row) => row.name);
    return { columns };
  });
  assert.equal(before.columns.includes('operation'), false);
  const { plan, applied } = await applyPlan({ data, ledger: legacy.ledgerPath, actor: 'admin' });
  assert.equal(plan.company, null);
  assert.equal(applied.ok, true);
  const afterApply = await withDataCopy(data, {}, async ({ db }) => {
    const columns = (await db.prepare('PRAGMA table_info(access_events)').all()).results
      .map((row) => row.name);
    const pending = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='surf_restore_pending'").first();
    return { columns, pending: pending?.name ?? null };
  });
  assert.equal(afterApply.columns.includes('operation'), false);
  assert.equal(afterApply.pending, null);
  const site = await launch({ persist: data });
  try {
    const columns = (await site.db.prepare('PRAGMA table_info(access_events)').all()).results
      .map((row) => row.name);
    assert.equal(columns.includes('operation'), true);
    assert.equal(await site.db.prepare('SELECT count(*) AS n FROM users').first('n'), 6);
    assert.equal((await site.call('local/login', null, { persona: 'admin' })).status, 200);
  } finally {
    await site.close();
  }
});

test('every table deleted from in src or local SQL is classified in the central list or excluded with a reason', async () => {
  async function filesIn(directory, extension) {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) files.push(...await filesIn(full, extension));
      else if (entry.name.endsWith(extension)) files.push(full);
    }
    return files;
  }
  const sourceFiles = await filesIn(join(root, 'src'), '.ts');
  const localSql = (await readdir(join(root, 'local')))
    .filter((name) => name.endsWith('.sql'))
    .map((name) => join(root, 'local', name));
  const found = new Set();
  for (const file of [...sourceFiles, ...localSql]) {
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/DELETE\s+FROM\s+([A-Za-z_][A-Za-z0-9_]*)/gi)) {
      found.add(match[1]);
    }
  }
  assert.ok(found.size > 0);
  for (const table of found) {
    const policy = DELETE_TABLE_POLICY[table];
    assert.ok(policy, `DELETE FROM table is not classified: ${table}`);
    if (policy.kind === 'deleted') {
      assert.ok(DELETED_ROW_TABLES[table]);
    } else {
      assert.equal(policy.kind, 'excluded');
      assert.ok(typeof policy.reason === 'string' && policy.reason.trim().length > 0,
        `excluded table needs a reason: ${table}`);
    }
  }
  for (const table of Object.keys(DELETED_ROW_TABLES)) {
    assert.equal(DELETE_TABLE_POLICY[table]?.kind, 'deleted');
  }
});

async function buildIdentityFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'surf-restore-identity-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const source = join(dir, 'source');
  const backup = join(dir, 'backup');
  const ledgerPath = join(dir, 'ledger.json');
  const baseline = join(dir, 'baseline');
  const issuer = 'https://idp.identity.test/oidc';
  const old = {
    agent: { issuer, subject: 'restore-old-agent' },
    requester: { issuer, subject: 'restore-old-requester' },
    manager: { issuer, subject: 'restore-old-manager' },
  };
  const next = {
    agent: { issuer, subject: 'restore-old-requester' },
    requester: { issuer, subject: 'restore-old-agent' },
    manager: { issuer, subject: 'restore-new-manager' },
  };
  const app = await start({ persist: source });
  try {
    await app.db.batch(Object.entries(old).map(([id, value]) => app.db.prepare(
      'UPDATE users SET issuer = ?, subject = ? WHERE id = ?').bind(value.issuer, value.subject, id)));
  } finally {
    await app.mf.dispose();
  }
  await createBackup({ source, destination: backup, label: 'identity fixture' });
  await withPersistence(source, {}, async ({ db }) => {
    await db.batch([
      db.prepare("UPDATE users SET subject = 'restore-temp-swap' WHERE id = 'agent'"),
      db.prepare('UPDATE users SET subject = ? WHERE id = ?').bind(next.requester.subject, 'requester'),
      db.prepare('UPDATE users SET subject = ? WHERE id = ?').bind(next.agent.subject, 'agent'),
      db.prepare('UPDATE users SET subject = ? WHERE id = ?').bind(next.manager.subject, 'manager'),
    ]);
  });
  await exportAccessLedger({ source, out: ledgerPath });
  await restoreBackup({ backup, target: baseline });
  return { dir, source, backup, ledgerPath, baseline, data: join(baseline, 'data'), issuer, old, next };
}

test('restore access reapplies changed and swapped login identities without printing their values', async (t) => {
  const fixture = await buildIdentityFixture(t);
  const plan = await planAccessApply({
    data: fixture.data, ledger: fixture.ledgerPath, actor: 'admin',
  });
  assert.equal(plan.identity_checked, true);
  assert.ok(plan.counts.user_identities_updated >= 3);
  assert.ok(plan.target_ids.changed_user_identities.includes('agent'));
  assert.ok(plan.target_ids.changed_user_identities.includes('requester'));
  assert.ok(plan.target_ids.changed_user_identities.includes('manager'));
  const applied = await applyAccessApply({
    data: fixture.data, ledger: fixture.ledgerPath, actor: 'admin', confirm: plan.plan_sha256,
  });
  assert.equal(applied.ok, true);
  const rows = await withDataCopy(fixture.data, {}, async ({ db }) =>
    (await db.prepare(`SELECT id,issuer,subject FROM users
      WHERE id IN ('agent','requester','manager') ORDER BY id`).all()).results);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.id, { issuer: row.issuer, subject: row.subject }])), fixture.next);
  const resultText = await readFile(join(fixture.baseline, 'restore-access.json'), 'utf8');
  const audits = await withDataCopy(fixture.data, {}, async ({ db }) =>
    (await db.prepare("SELECT detail FROM operations WHERE action = 'restore.access.apply'").all()).results);
  const output = JSON.stringify(plan) + resultText + JSON.stringify(audits);
  for (const value of [
    fixture.issuer,
    fixture.old.agent.subject, fixture.old.requester.subject, fixture.old.manager.subject,
    fixture.next.agent.subject, fixture.next.requester.subject, fixture.next.manager.subject,
  ]) {
    assert.equal(output.includes(value), false, value);
  }
});

test('restore access accepts an older ledger without identity columns and reports that it cannot check links', async (t) => {
  const fixture = await buildIdentityFixture(t);
  const ledger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'old-format.json', (raw) => {
    raw.tables.users.columns = raw.tables.users.columns
      .filter(column => column !== 'issuer' && column !== 'subject');
    for (const row of raw.tables.users.rows) {
      delete row.issuer;
      delete row.subject;
    }
  });
  const plan = await planAccessApply({ data: fixture.data, ledger, actor: 'admin' });
  assert.equal(plan.identity_checked, false);
  assert.ok(JSON.stringify(plan).includes('この控えには紐付けがないため、紐付けは確認できない'));
  assert.equal(plan.counts.user_identities_updated, 0);
  const applied = await applyAccessApply({
    data: fixture.data, ledger, actor: 'admin', confirm: plan.plan_sha256,
  });
  assert.equal(applied.ok, true);
  const rows = await withDataCopy(fixture.data, {}, async ({ db }) =>
    (await db.prepare(`SELECT id,issuer,subject FROM users
      WHERE id IN ('agent','requester','manager') ORDER BY id`).all()).results);
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.id, { issuer: row.issuer, subject: row.subject }])), fixture.old);
  const resultText = await readFile(join(fixture.baseline, 'restore-access.json'), 'utf8');
  for (const value of [fixture.issuer, fixture.old.agent.subject, fixture.old.requester.subject, fixture.old.manager.subject]) {
    assert.equal(JSON.stringify(plan).includes(value), false, value);
    assert.equal(resultText.includes(value), false, value);
  }
});

test('restore access refuses a link held by a protected account absent from the ledger without changing data', async (t) => {
  const fixture = await buildIdentityFixture(t);
  const held = { id: 'surf-assist', issuer: 'urn:surf:local', subject: 'surf-assist' };
  await withPersistence(fixture.data, {}, async ({ db }) => db.prepare(
    "INSERT INTO users(id,issuer,subject,name,role,active) VALUES (?,?,?,'assist','requester',0)")
    .bind(held.id, held.issuer, held.subject).run());
  const conflictLedger = await writeLedger(fixture.ledgerPath, join(fixture.dir, 'ledgers'), 'conflict.json', (raw) => {
    raw.tables.users.rows = raw.tables.users.rows.filter(row => row.id !== held.id);
    Object.assign(raw.tables.users.rows.find(row => row.id === 'agent'),
      { issuer: held.issuer, subject: held.subject });
  });
  const before = await targetFingerprint(fixture.data);
  await assert.rejects(
    () => planAccessApply({ data: fixture.data, ledger: conflictLedger, actor: 'admin' }),
    (error) => {
      assert.equal(error.code, 'RESTORE_ACCESS_IDENTITY_CONFLICT');
      assert.ok(/紐付け/.test(error.message));
      assert.equal(error.message.includes('restore-old'), false);
      assert.equal(JSON.stringify(error.details ?? {}).includes('restore-old'), false);
      return true;
    },
  );
  await assert.rejects(
    () => applyAccessApply({
      data: fixture.data, ledger: conflictLedger, actor: 'admin', confirm: 'f'.repeat(64),
    }),
    (error) => error.code === 'RESTORE_ACCESS_IDENTITY_CONFLICT',
  );
  assert.deepEqual(await targetFingerprint(fixture.data), before);
});

test('restore access keeps changed SCIM external IDs, so the next synchronization cannot revive an old link', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-restore-scim-identity-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const source = join(dir, 'source');
  const backup = join(dir, 'backup');
  const ledger = join(dir, 'ledger.json');
  const restored = join(dir, 'restored');
  const scim = scimToken();
  const issuer = 'https://idp.identity.test/oidc';
  const company = { id: 'alpha', mode: 'locked',
    oidc: { provider: 'okta', issuer, clientId: 'x' }, scim: { ...scim.config, linkOidc: true } };
  const run = async (persist, callback) => {
    const app = await start({ persist, company });
    try {
      return await callback(app, async (method, path, body) => {
        const response = await fetch(app.url.origin + '/api/v1/scim/v2/' + path, {
          method,
          headers: { authorization: 'Bearer ' + scim.token,
            accept: 'application/scim+json', 'content-type': 'application/scim+json' },
          body: JSON.stringify(body),
        });
        const text = await response.text();
        assert.ok(response.ok, `${method} ${response.status} ${text}`);
        return JSON.parse(text);
      });
    } finally {
      await app.mf.dispose();
    }
  };
  const patch = (path, value) => ({
    schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
    Operations: [{ op: 'replace', path, value }],
  });
  const links = async (db) => Object.fromEntries((await db.prepare(`SELECT s.user_name,s.external_id,u.issuer,u.subject
    FROM surf_scim_users s JOIN users u ON u.id=s.user_id ORDER BY s.user_name`).all()).results
    .map((row) => [row.user_name, [row.external_id, row.issuer, row.subject]]));
  const ids = await run(source, async (app, call) => {
    const created = {};
    for (const name of ['one', 'two', 'three']) {
      created[name] = (await call('POST', 'Users', {
        schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: name, externalId: 'old-' + name,
        name: { givenName: name, familyName: 'x' },
        emails: [{ value: name + '@example.test', primary: true }], active: true,
      })).id;
    }
    return created;
  });
  await createBackup({ source, destination: backup, label: 'scim identity' });
  await run(source, async (app, call) => {
    await call('PATCH', 'Users/' + ids.one, patch('externalId', 'parked'));
    await call('PATCH', 'Users/' + ids.two, patch('externalId', 'old-one'));
    await call('PATCH', 'Users/' + ids.one, patch('externalId', 'old-two'));
    await call('PATCH', 'Users/' + ids.three, patch('externalId', 'new-three'));
  });
  await exportAccessLedger({ source, out: ledger, company: 'alpha' });
  await restoreBackup({ backup, target: restored });
  const args = { data: join(restored, 'data'), ledger, actor: 'admin', company: 'alpha' };
  const plan = await planAccessApply(args);
  assert.equal(plan.counts.scim_external_ids_updated, 3);
  assert.equal(JSON.stringify(plan).includes('new-three'), false);
  assert.equal((await applyAccessApply({ ...args, confirm: plan.plan_sha256 })).ok, true);
  const expected = {
    one: ['old-two', issuer, 'old-two'], two: ['old-one', issuer, 'old-one'],
    three: ['new-three', issuer, 'new-three'],
  };
  await run(args.data, async (app, call) => {
    assert.deepEqual(await links(app.db), expected);
    await call('PATCH', 'Users/' + ids.three, patch('displayName', 'renamed'));
    assert.deepEqual(await links(app.db), expected);
  });
});
