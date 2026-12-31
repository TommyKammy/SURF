import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { companyOptions } from '../local/company.mjs';
import { companyFromEnv } from '../local/company-env.mjs';
import { createBackup, pruneBackups } from '../local/backup.mjs';
import { pruneAccessLedgers } from '../local/restore-access.mjs';
import { seal, pruneVaultArchives } from '../local/company-vault.mjs';
import { digestJson, sha256Hex, BACKUP_FORMAT } from '../local/backup-common.mjs';
import { ACCESS_LEDGER_FORMAT, ACCESS_LEDGER_VERSION, STATE_TABLE_KEYS, DELETED_ROW_TABLES, RETAINED_TABLE_KEYS } from '../local/restore-access.mjs';
import { site, browser, temporary } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;
const CUTOFF = '2020-01-01T00:00:00.000Z';
const CUTOFF_MS = Date.parse(CUTOFF);
const iso = (ms) => new Date(ms).toISOString();
const at = (ms) => iso(CUTOFF_MS + ms);

let mod;
let shared;
let sharedSession;

async function loadModule() {
  const result = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

async function adminSession(db, app) {
  const response = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST',
    headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  const session = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const actor = await db.prepare("SELECT id,role,name,department,authz_version FROM users WHERE id='admin'").first();
  return { session, actor };
}

function contextFor(db, actor, session, now, id = crypto.randomUUID()) {
  return {
    db, actor, session, correlation: crypto.randomUUID(),
    request: new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': id },
      body: '{}',
    }),
    company: sharedCompany,
  };
}

let sharedCompany;
async function scanAt(target, actor, session, now, id) {
  const previousCompany = sharedCompany;
  sharedCompany = target.company;
  try {
    const ctx = contextFor(target.db, actor, session, now, id);
    const response = await mod.retentionScan(ctx, { now });
    const body = await response.json();
    return { status: response.status, body };
  } finally {
    sharedCompany = previousCompany;
  }
}

async function insertOp(db, when, action = 'test.event') {
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).bind(
    id, 'admin', crypto.randomUUID(), action, 'test', 'hash', '{}', crypto.randomUUID(), when,
  ).run();
  return id;
}

async function insertTicket(db, { id = crypto.randomUUID(), status = 'resolved', resolvedAt = null,
  updatedAt = at(0), parent = null, merged = null, kind = 'incident' } = {}) {
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind,parent_ticket_id,merged_into_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', 'retention-test', 'detail', 'other', 1, 1, status, 'helpdesk', 'agent', '',
    at(-DAY), updatedAt, resolvedAt, kind, parent, merged,
  ).run();
  return id;
}

async function catalogTarget(db) {
  const row = await db.prepare('SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  assert.ok(row);
  return row;
}

before(async () => {
  mod = await loadModule();
  const expiresAt = Date.now() + DAY;
  sharedCompany = {
    id: 'retention-shared', mode: 'demo',
    scheduler: { keys: [{ digest: 'a'.repeat(64), expiresAt }] },
    scim: { provider: 'scim', keys: [{ digest: 'b'.repeat(64), expiresAt }], allowReactivation: true },
  };
  shared = await start({ company: sharedCompany });
  ({ session: sharedSession } = await adminSession(shared.db, shared));
});

after(async () => {
  await shared?.mf.dispose();
});

test('retention catalog covers every table and documented defaults come from the DB', async () => {
  const dev = await start();
  const company = await start({ company: { id: 'catalog', mode: 'demo' } });
  try {
    const tables = async (db) => (await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
    ).all()).results.map((row) => row.name).sort();
    const devTables = await tables(dev.db);
    const companyTables = await tables(company.db);
    // surf_scheduled_runs exists only when SURF_SCHEDULER is configured; it is
    // still part of the company runtime schema and must be classified.
    const expected = new Set([
      ...devTables, ...companyTables, 'surf_restore_pending', 'surf_scheduled_runs',
    ]);
    assert.deepEqual(Object.keys(mod.TABLE_RETENTION).sort(), [...expected].sort());

    const doc = await readFile(join(root, 'docs/data-retention.md'), 'utf8');
    const docTables = new Map();
    for (const line of doc.split('\n')) {
      const match = /^\| `([a-z][a-z0-9_]*)` \| `([a-z]+)` \|/.exec(line);
      if (match) docTables.set(match[1], match[2]);
    }
    assert.deepEqual([...docTables.keys()].sort(), [...expected].sort());
    for (const [table, kind] of docTables) assert.equal(mod.TABLE_RETENTION[table].kind, kind, table);

    const policies = (await company.db.prepare(
      'SELECT id,retention_days,disposition,tables_json,legal_status,basis FROM governance_retention_policies ORDER BY id',
    ).all()).results;
    assert.deepEqual(policies.map((row) => row.id).sort(), [...mod.RETENTION_KINDS].sort());
    const docDays = new Map();
    for (const line of doc.split('\n')) {
      const match = /^\| `([a-z]+)`[^|]*\|[^|]*\| (\d+)[^|]*\|/.exec(line);
      if (match && mod.RETENTION_KINDS.includes(match[1])) docDays.set(match[1], Number(match[2]));
    }
    for (const policy of policies) {
      assert.equal(policy.retention_days, docDays.get(policy.id), policy.id);
      const listed = JSON.parse(policy.tables_json).sort();
      const expectedTables = Object.entries(mod.TABLE_RETENTION)
        .filter(([, value]) => value.kind === policy.id).map(([name]) => name).sort();
      assert.deepEqual(listed, expectedTables, policy.id);
      assert.match(policy.basis, /2026-12-26/);
    }
    assert.equal(policies.find((row) => row.id === 'temporary').retention_days, 30);
    assert.equal(policies.find((row) => row.id === 'ticket').retention_days, 1825);
  } finally {
    await dev.mf.dispose();
    await company.mf.dispose();
  }
});

test('SURF_RETENTION validates shape and overrides only company-configurable kinds', async () => {
  const good = companyOptions({ id: 'alpha', retention: { days: { ticket: 2555, audit: 3650 } } });
  assert.deepEqual(good.retention, { days: { ticket: 2555, audit: 3650 } });
  const invalid = [
    {}, [], null, { days: {} }, { days: [] }, { days: { ticket: 29 } },
    { days: { ticket: 36501 } }, { days: { ticket: 100.5 } }, { days: { ticket: '100' } },
    { days: { temporary: 30 } }, { days: { unknown: 100 } }, { days: { ticket: 100 }, extra: 1 },
    { days: { ticket: 100 }, version: 1 },
  ];
  for (const value of invalid) {
    assert.throws(() => companyOptions({ id: 'alpha', retention: value }), /Invalid SURF retention settings/);
  }
  assert.throws(() => companyFromEnv({ SURF_COMPANY_ID: 'alpha', SURF_RETENTION: '{' }),
    /Invalid SURF retention settings/);
  assert.throws(() => companyFromEnv({ SURF_RETENTION: '{"days":{"ticket":100}}' }),
    /SURF_COMPANY_ID is required for company settings/);
  const parsed = companyFromEnv({ SURF_COMPANY_ID: 'alpha', SURF_RETENTION: '{"days":{"ticket":2555}}' });
  assert.deepEqual(parsed.company.retention, { days: { ticket: 2555 } });

  const target = await temporary({ after() {} });
  void target;
});

test('company retention override is displayed by the API and used by the scan', async (t) => {
  const s = await site(t, 'override', {
    retention: { days: { ticket: 2555 } },
    scheduler: { keys: [{ digest: 'c'.repeat(64), expiresAt: Date.now() + DAY }] },
  });
  const admin = await s.login('admin');
  const before = await fetch(s.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: { cookie: admin, origin: s.origin, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: '{}',
  });
  assert.equal(before.status, 200);
  await before.json();
  const report = await (await fetch(s.origin + '/api/v1/governance/retention', { headers: { cookie: admin } })).json();
  const ticket = report.policies.find((policy) => policy.id === 'ticket');
  assert.equal(ticket.retention_days, 2555);
  assert.equal(ticket.default_days, 1825);
  assert.equal(ticket.source, 'company');
  assert.equal(ticket.is_company_setting, true);
  assert.equal(ticket.start_rule, mod.START_RULES.ticket);
  assert.equal(report.policies.find((policy) => policy.id === 'audit').source, 'default');
  assert.equal(report.policies.find((policy) => policy.id === 'temporary').automatic_deletion, true);
  assert.equal(ticket.expired_count, 0);
  assert.ok(ticket.last_counted_at);

  const now = Date.parse('2027-06-01T00:00:00.000Z');
  const { session, actor } = await adminSession(s.db, s);
  const idExact = crypto.randomUUID();
  const idLater = crypto.randomUUID();
  await insertTicket(s.db, {
    id: idExact, status: 'resolved', resolvedAt: iso(now - 2555 * DAY), updatedAt: iso(now - 2555 * DAY),
  });
  await insertTicket(s.db, {
    id: idLater, status: 'resolved', resolvedAt: iso(now - 2555 * DAY + 1), updatedAt: iso(now - 2555 * DAY + 1),
  });
  const response = await scanAt({
    db: s.db,
    company: { id: 'override', mode: 'demo', retention: { days: { ticket: 2555 } } },
  }, actor, session, now, crypto.randomUUID());
  assert.equal(response.status, 200);
  assert.equal(response.body.counts.ticket.counted, 1);
  assert.equal(response.body.counts.ticket.deleted, 0);
  // The earlier HTTP scan used the real clock, so this later fixed time is
  // more than 35 days ahead: counts still run, deletions are skipped.
  assert.equal(response.body.clockSkipped, true);
});

test('ticket, request, change and outage expiry follow graph, terminal and reopen rules', async () => {
  const db = shared.db;
  const tag = 'rt-graph-';
  const exact = await insertTicket(db, { id: tag + 'exact', status: 'resolved', resolvedAt: CUTOFF, updatedAt: CUTOFF });
  const later = await insertTicket(db, { id: tag + 'later', status: 'resolved', resolvedAt: at(1), updatedAt: at(1) });
  const open = await insertTicket(db, { id: tag + 'open', status: 'open', resolvedAt: null, updatedAt: at(-DAY) });
  const parent = await insertTicket(db, { id: tag + 'parent', status: 'resolved', resolvedAt: CUTOFF, updatedAt: CUTOFF });
  const childOpen = await insertTicket(db, {
    id: tag + 'child-open', status: 'open', resolvedAt: null, updatedAt: at(-DAY), parent,
  });
  const childOk = await insertTicket(db, {
    id: tag + 'child-ok', status: 'resolved', resolvedAt: at(-DAY), updatedAt: at(-DAY),
  });
  const parentOk = await insertTicket(db, {
    id: tag + 'parent-ok', status: 'resolved', resolvedAt: CUTOFF, updatedAt: CUTOFF, parent: null,
  });
  await db.prepare('UPDATE tickets SET parent_ticket_id=? WHERE id=?').bind(parentOk, childOk).run();
  const mergedSource = await insertTicket(db, {
    id: tag + 'merged-source', status: 'closed', resolvedAt: at(-DAY), updatedAt: at(-DAY),
  });
  const mergedOpen = await insertTicket(db, {
    id: tag + 'merged-open', status: 'open', resolvedAt: null, updatedAt: at(-DAY), merged: mergedSource,
  });
  const cycleA = await insertTicket(db, { id: tag + 'cycle-a', status: 'resolved', resolvedAt: CUTOFF, updatedAt: CUTOFF });
  const cycleB = await insertTicket(db, { id: tag + 'cycle-b', status: 'resolved', resolvedAt: at(-DAY), updatedAt: at(-DAY) });
  await db.prepare('UPDATE tickets SET parent_ticket_id=? WHERE id=?').bind(cycleB, cycleA).run();
  await db.prepare('UPDATE tickets SET parent_ticket_id=? WHERE id=?').bind(cycleA, cycleB).run();

  const roots = (await mod.expiredRoots(db, 'ticket', CUTOFF)).filter((row) => row.id.startsWith(tag));
  const ids = new Set(roots.map((row) => row.id));
  assert.ok(ids.has(exact));
  assert.ok(ids.has(parentOk));
  assert.ok(ids.has(childOk));
  assert.ok(ids.has(cycleA) && ids.has(cycleB));
  assert.equal(ids.has(later), false);
  assert.equal(ids.has(open), false);
  assert.equal(ids.has(parent), false);
  assert.equal(ids.has(childOpen), false);
  assert.equal(ids.has(mergedSource), false);
  assert.equal(ids.has(mergedOpen), false);
  for (const id of [parentOk, childOk, cycleA, cycleB]) {
    assert.equal(roots.find((row) => row.id === id).ended_at, CUTOFF);
  }
  const laterRoots = await mod.expiredRoots(db, 'ticket', at(1));
  assert.ok(laterRoots.some((row) => row.id === later));
  // Reopening clears the resolved date and excludes the ticket again.
  await db.prepare("UPDATE tickets SET status='open', resolved_at=NULL WHERE id=?").bind(exact).run();
  assert.equal((await mod.expiredRoots(db, 'ticket', CUTOFF)).some((row) => row.id === exact), false);

  const cat = await catalogTarget(db);
  const mkRequest = async (id, state, updatedAt, ticketId = null) => {
    await db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, cat.item_id, cat.revision, 'requester', 'manager', 'service-owner', 1, 1, state, ticketId, at(-DAY), updatedAt,
    ).run();
  };
  const reqRejected = tag + 'req-rejected';
  const reqCancelled = tag + 'req-cancelled';
  const reqApprovedExpired = tag + 'req-approved-expired';
  const reqApprovedOpen = tag + 'req-approved-open';
  const reqPending = tag + 'req-pending';
  await mkRequest(reqRejected, 'rejected', CUTOFF);
  await mkRequest(reqCancelled, 'cancelled', at(1));
  const ticketForReq = await insertTicket(db, { status: 'resolved', resolvedAt: CUTOFF, updatedAt: CUTOFF });
  const ticketForReqOpen = await insertTicket(db, { status: 'open', resolvedAt: null, updatedAt: at(-DAY) });
  await mkRequest(reqApprovedExpired, 'approved', CUTOFF, ticketForReq);
  await mkRequest(reqApprovedOpen, 'approved', CUTOFF, ticketForReqOpen);
  await mkRequest(reqPending, 'manager', at(-DAY));
  const reqRoots = new Set((await mod.expiredRoots(db, 'request', CUTOFF)).map((row) => row.id));
  assert.ok(reqRoots.has(reqRejected));
  assert.equal(reqRoots.has(reqCancelled), false);
  assert.ok(reqRoots.has(reqApprovedExpired));
  assert.equal(reqRoots.has(reqApprovedOpen), false);
  assert.equal(reqRoots.has(reqPending), false);

  const existingTicket = (await db.prepare('SELECT id FROM tickets WHERE id NOT LIKE ? LIMIT 1').bind(tag + '%').first()).id;
  const makeChange = async (id, state, finishedAt, updatedAt) => {
    const event = await insertOp(db, at(-DAY));
    await db.prepare(`INSERT INTO changes
      (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,title,purpose,impact,risk,
       implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,started_at,finished_at,
       created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, existingTicket, 'agent', 'admin', 'platform-agent', 'service-owner', event, state, 't', 'p', 'i', 'low',
      'plan', 'test', 'backout', at(-2 * DAY), at(2 * DAY), 'a'.repeat(64), at(-DAY), finishedAt, at(-DAY), updatedAt,
    ).run();
  };
  const chDone = tag + 'ch-done';
  const chLater = tag + 'ch-later';
  const chCancel = tag + 'ch-cancel';
  const chDraft = tag + 'ch-draft';
  await makeChange(chDone, 'completed', CUTOFF, CUTOFF);
  await makeChange(chLater, 'completed', at(1), at(1));
  await makeChange(chCancel, 'cancelled', null, CUTOFF);
  await makeChange(chDraft, 'draft', null, at(-DAY));
  const outResolved = tag + 'out-resolved';
  await db.prepare(`INSERT INTO outages
    (id,title,symptoms,workaround,status,published,group_id,category,started_at,resolved_at,created_by,version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    outResolved, 'outage', '', '', 'resolved', 0, 'helpdesk', 'other', at(-2 * DAY), CUTOFF, 'admin', 1, at(-2 * DAY), CUTOFF,
  ).run();
  const outOpen = tag + 'out-open';
  await db.prepare(`INSERT INTO outages
    (id,title,symptoms,workaround,status,published,group_id,category,started_at,resolved_at,created_by,version,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    outOpen, 'outage2', '', '', 'investigating', 0, 'helpdesk', 'other', at(-2 * DAY), null, 'admin', 1, at(-2 * DAY), at(-DAY),
  ).run();
  const chRoots = new Set((await mod.expiredRoots(db, 'change', CUTOFF)).map((row) => row.id));
  assert.ok(chRoots.has(chDone));
  assert.ok(chRoots.has(chCancel));
  assert.ok(chRoots.has(outResolved));
  assert.equal(chRoots.has(chLater), false);
  assert.equal(chRoots.has(chDraft), false);
  assert.equal(chRoots.has(outOpen), false);
});

test('knowledge, asset, settings, draft, user, audit and record roots use recorded end dates', async () => {
  const db = shared.db;
  const tag = 'rt-kinds-';
  // An article with no published version ends every version at its created day.
  const articleId = tag + 'article';
  await db.batch([
    db.prepare("INSERT INTO articles(id,current_version,published_version) VALUES (?,?,?)")
      .bind(articleId, 2, null),
    db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,1,'a','c','b','company',NULL,'admin',?)`).bind(articleId, at(-2 * DAY)),
    db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,2,'a','c','b','company',NULL,'admin',?)`).bind(articleId, CUTOFF),
  ]);
  const unpubId = tag + 'unpub';
  await db.batch([
    db.prepare("INSERT INTO articles(id,current_version,published_version) VALUES (?,?,?)")
      .bind(unpubId, 1, null),
    db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,1,'a','c','b','company',NULL,'admin',?)`).bind(unpubId, at(-5 * DAY)),
    db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('article_versions',?,?)")
      .bind(unpubId + ':1', CUTOFF),
  ]);
  const pvOld = tag + 'pv-old';
  const pvNew = tag + 'pv-new';
  const code = 'RT-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  const insertPolicy = async (id, revision, effective, expires = null, revisionCode = code) => {
    const op = await insertOp(db, at(-2 * DAY));
    await db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,reviewer_id,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      id, revisionCode, revision, 'e', 'title', 'owner', effective, expires, 'internal', 'company', null, null,
      0, 0, 0, 'p.txt', 'p/' + id, 1, 'a'.repeat(64), 'body', 'b'.repeat(64), 'admin', 'manager', at(-3 * DAY),
    ).run();
    return op;
  };
  await insertPolicy(pvOld, 1, '2019-01-01');
  await insertPolicy(pvNew, 2, CUTOFF.slice(0, 10));
  await db.prepare("INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at) VALUES (?,?,?,?,?)")
    .bind(pvOld, 'approved', 'manager', '', at(-2 * DAY)).run();
  await db.prepare("INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at) VALUES (?,?,?,?,?)")
    .bind(pvNew, 'approved', 'manager', '', at(-2 * DAY)).run();
  const pvWithdraw = tag + 'pv-withdraw';
  await insertPolicy(pvWithdraw, 3, '2019-01-01', null, code + 'W');
  await db.prepare("INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at) VALUES (?,?,?,?,?)")
    .bind(pvWithdraw, 'approved', 'manager', '', at(-2 * DAY)).run();
  await db.prepare("INSERT INTO policy_withdrawals(code,version_id,actor_id,reason,withdrawn_at) VALUES (?,?,?,?,?)")
    .bind(code + 'W', pvWithdraw, 'admin', '', CUTOFF).run();
  const pvRejected = tag + 'pv-rejected';
  await insertPolicy(pvRejected, 1, '2019-01-01', null, code + 'R');
  await db.prepare("INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at) VALUES (?,?,?,?,?)")
    .bind(pvRejected, 'returned', 'manager', '', CUTOFF).run();
  const knowledgeIds = new Set((await mod.expiredRoots(db, 'knowledge', CUTOFF)).map((row) => row.id));
  assert.ok(knowledgeIds.has(articleId + ':1'));
  assert.ok(knowledgeIds.has(articleId + ':2'));
  assert.ok(knowledgeIds.has(unpubId + ':1'));
  assert.ok(knowledgeIds.has(pvOld));
  assert.equal(knowledgeIds.has(pvNew), false);
  assert.ok(knowledgeIds.has(pvWithdraw));
  assert.ok(knowledgeIds.has(pvRejected));

  // Assets: retired asset via retention_ends, expired contract, inactive license.
  const assetId = tag + 'asset';
  const event = await insertOp(db, at(-2 * DAY));
  await db.prepare("INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .bind(assetId, assetId, 'asset', 'device', 'in_use', 'helpdesk', at(-2 * DAY), at(-2 * DAY)).run();
  await db.prepare("INSERT INTO retention_ends(table_name,target_id,ended_at) VALUES ('assets',?,?)")
    .bind(assetId, CUTOFF).run();
  await db.prepare("UPDATE assets SET status='retired', updated_at=? WHERE id=?").bind(at(-2 * DAY), assetId).run();
  // Re-insert the old end because the trigger recorded now.
  await db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('assets',?,?)")
    .bind(assetId, CUTOFF).run();
  const contractId = tag + 'contract';
  await db.prepare("INSERT INTO asset_contracts(id,asset_id,kind,name,contact,expires_on,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
    .bind(contractId, assetId, 'support', 'c', 'x', '2019-12-31', at(-2 * DAY), at(-2 * DAY)).run();
  const licenseId = tag + 'license';
  await db.prepare(`INSERT INTO saas_licenses
    (id,name,vendor,group_id,seats,cost_per_seat,billing,active,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(
    licenseId, 'lic', 'v', 'helpdesk', 1, 0, 'monthly', 1, at(-2 * DAY), at(-2 * DAY),
  ).run();
  await db.prepare("UPDATE saas_licenses SET active=0, updated_at=? WHERE id=?").bind(at(-2 * DAY), licenseId).run();
  await db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('saas_licenses',?,?)")
    .bind(licenseId, CUTOFF).run();
  const assetIds = new Set((await mod.expiredRoots(db, 'asset', CUTOFF)).map((row) => row.id));
  assert.ok(assetIds.has(assetId));
  assert.ok(assetIds.has(contractId));
  assert.ok(assetIds.has(licenseId));

  // Settings: old automation version, disabled reply template, unused label.
  await db.prepare("INSERT INTO assist_modes(version,mode,event_id,created_at) VALUES (?,?,?,?)")
    .bind(901, 'normal', null, at(-2 * DAY)).run();
  await db.prepare("INSERT INTO assist_modes(version,mode,event_id,created_at) VALUES (?,?,?,?)")
    .bind(902, 'normal', null, CUTOFF).run();
  // A later change of another item does not end an earlier one.
  for (const [version, kind, stopped] of [[9001, 'email', 1], [9002, 'slack', 1], [9003, 'slack', 0]]) {
    await db.prepare(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,
      detail,correlation_id,occurred_at) VALUES (?,'admin',?,'external.stop',?,'h','{}',?,?)`)
      .bind(tag + version, tag + version, kind, tag + version, CUTOFF).run();
    await db.prepare(`INSERT INTO external_stops(version,kind,target,stopped,event_id,created_at)
      VALUES (?,?,'',?,?,?)`).bind(version, kind, stopped, tag + version, CUTOFF).run();
  }
  const templateId = tag + 'template';
  await db.prepare(`INSERT INTO reply_templates
    (id,scope,owner_id,group_id,title,body,active,created_by,created_at,updated_by,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
    templateId, 'global', null, null, 't', 'b', 1, 'admin', at(-2 * DAY), 'admin', at(-2 * DAY),
  ).run();
  await db.prepare("UPDATE reply_templates SET active=0, updated_at=? WHERE id=?").bind(at(-2 * DAY), templateId).run();
  await db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('reply_templates',?,?)")
    .bind(templateId, CUTOFF).run();
  const labelId = tag + 'label';
  await db.prepare("INSERT INTO ticket_labels(id,name,color,created_by,created_at) VALUES (?,?,?,?,?)")
    .bind(labelId, 'label', '#000', 'admin', CUTOFF).run();
  const settingsIds = new Set((await mod.expiredRoots(db, 'settings', CUTOFF)).map((row) => row.id));
  assert.ok(settingsIds.has('901'));
  assert.equal(settingsIds.has('902'), false);
  assert.deepEqual(['9001', '9002', '9003'].filter((id) => settingsIds.has(id)), ['9002']);
  assert.ok(settingsIds.has(templateId));
  assert.ok(settingsIds.has(labelId));

  // Drafts.
  const draftId = tag + 'draft';
  await db.prepare(`INSERT INTO article_drafts
    (id,author_id,title,category,body,visibility,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    draftId, 'admin', 'draft', 'c', 'body', 'company', at(-2 * DAY), CUTOFF,
  ).run();
  const reportMonth = '2000-01';
  const reportEvent = await insertOp(db, at(-2 * DAY));
  await db.prepare(`INSERT INTO monthly_reports
    (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    reportMonth, '{}', 0, 0, 1, 'admin', CUTOFF, reportEvent,
  ).run();
  const draftIds = new Set((await mod.expiredRoots(db, 'draft', CUTOFF)).map((row) => row.id));
  assert.ok(draftIds.has(draftId));
  assert.ok(draftIds.has(reportMonth));

  // User inactivity from retention_ends.
  const inactiveId = tag + 'user';
  await db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active,updated_at)
    VALUES (?,?,?,?,?,?,?)`).bind(inactiveId, 'urn:test', inactiveId, 'Inactive', 'requester', 0, at(-2 * DAY)).run();
  await db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)")
    .bind(inactiveId, CUTOFF).run();
  const userIds = new Set((await mod.expiredRoots(db, 'user', CUTOFF)).map((row) => row.id));
  assert.ok(userIds.has(inactiveId));

  // Audit operations referenced by business data stay; unreferenced and other audit tables expire.
  const unreferenced = await insertOp(db, CUTOFF);
  const referenced = await insertOp(db, CUTOFF);
  const existing = (await db.prepare('SELECT id FROM tickets WHERE id NOT LIKE ? LIMIT 2').bind(tag + '%').all()).results;
  await db.prepare(`INSERT INTO ticket_merges
    (source_ticket_id,source_number,target_ticket_id,target_number,reason,merged_by,merged_at,event_id)
    VALUES (?,?,?,?,?,?,?,?)`).bind(
    existing[0].id, 1, existing[1].id, 2, '', 'admin', CUTOFF, referenced,
  ).run();
  const accessId = tag + 'access';
  await db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
    VALUES (?,?,?,?,?)`).bind(accessId, 'admin', 'test', 'TEST', CUTOFF).run();
  const auditRoots = await mod.expiredRoots(db, 'audit', CUTOFF);
  const auditIds = new Set(auditRoots.map((row) => row.id));
  assert.ok(auditIds.has(unreferenced));
  assert.equal(auditIds.has(referenced), false);
  assert.ok(auditIds.has(accessId));

  // Records: terminal vs pending.
  const recordEvent = tag + 'record-event';
  await db.prepare("INSERT INTO assist_api_usage(request_id,purpose,provider,model,started_at,success) VALUES (?,?,?,?,?,?)")
    .bind(recordEvent, 'reply', 'openai', 'm', CUTOFF, 1).run();
  const msgId = tag + 'message';
  const deliveryEventId = tag + 'delivery-event';
  await db.prepare("INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,payload,dedupe_key,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(deliveryEventId, 'ticket.created', 'ticket', existing[0].id, '{}', deliveryEventId, at(-2 * DAY)).run();
  await db.prepare(`INSERT INTO delivery_messages
    (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
     dedupe_key,status,attempts,next_attempt_at,delivered_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    msgId, deliveryEventId, 'email', 'requester', 'Req', 'r@example.test', 's', 'b', 'ticket', existing[0].id, 't',
    msgId, 'delivered', 1, CUTOFF, CUTOFF, at(-2 * DAY), CUTOFF,
  ).run();
  const orphanMsgId = tag + 'message-orphan';
  await db.prepare(`INSERT INTO delivery_messages
    (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
     dedupe_key,status,attempts,next_attempt_at,delivered_at,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    orphanMsgId, deliveryEventId, 'email', 'requester', 'Req', 'r@example.test', 's', 'b', 'ticket',
    'missing-target-id', 't', orphanMsgId, 'delivered', 1, CUTOFF, CUTOFF, at(-2 * DAY), CUTOFF,
  ).run();
  const recordIds = new Set((await mod.expiredRoots(db, 'record', CUTOFF)).map((row) => row.id));
  assert.ok(recordIds.has(recordEvent));
  assert.equal(recordIds.has(msgId), false);
  assert.ok(recordIds.has(orphanMsgId));
});

test('Chrome: retention report shows counts, source and guards in Japanese and English at 390px', {
  skip: !chromeAvailable,
}, async (t) => {
  const s = await site(t, 'rt-ui', { retention: { days: { ticket: 2555 } } });
  const admin = await s.login('admin');
  const now = Date.now();
  const iso = (offset) => new Date(now + offset).toISOString();
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    crypto.randomUUID(), 'requester', 'retention ui old ticket', 'old', 'other', 1, 1, 'resolved',
    'helpdesk', 'agent', '', iso(-2555 * DAY), iso(-2555 * DAY), iso(-2555 * DAY), 'incident',
  ).run();
  const scan = await s.call('retention/scan', admin, {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const scanBody = await scan.json();
  assert.equal(scanBody.counts.ticket.counted, 1);

  await browser(t, async ({ cdp, evaluate, until, go, signIn }) => {
    await cdp.send('Page.navigate', { url: s.origin + '/' });
    await until("!!document.querySelector('[data-action=login][data-id=admin]')");
    await signIn('admin');
    await go('#governance');
    await until(`!!document.querySelector('[data-governance-retention] [data-retention-kind="ticket"]')`);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 1, mobile: false,
    });
    await until('innerWidth === 390');
    await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate(`document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth <= 1`), true);
    const ja = await evaluate(`document.querySelector('[data-governance-retention]').innerText`);
    assert.match(ja, /保持条件/);
    assert.match(ja, /期限を過ぎたデータの自動削除はまだ動きません。件数だけを表示しています。/);
    assert.match(ja, /一時データは、期限切れのものを毎日削除します。/);
    assert.match(ja, /追記専用ガード/);
    assert.match(ja, /operations/);
    assert.match(ja, /一時データは毎日の保持処理で削除されます。/);
    const jaTicket = await evaluate(`document.querySelector('[data-retention-kind="ticket"]').innerText`);
    assert.match(jaTicket, /2555日/);
    assert.match(jaTicket, /会社の設定/);
    assert.match(jaTicket, /既定 1825日/);
    assert.match(jaTicket, /数え始める日: 解決した日。再開したら数え直す/);
    assert.match(jaTicket, /期限切れ: 1件/);
    assert.match(jaTicket, /最後に数えた日:/);

    await go('#settings?id=LANG');
    await until(`!!document.querySelector('#language-form')`);
    await evaluate(`(() => {
      const select = document.querySelector('#language-form [name="language"]');
      select.value = 'en';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await evaluate(`document.querySelector('#language-form button.primary').click()`);
    await until(`document.documentElement.lang === 'en' && !document.querySelector('#main').hasAttribute('aria-busy')`);
    await go('#governance');
    await until(`!!document.querySelector('[data-governance-retention] [data-retention-kind="ticket"]')`);
    await evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 390'), true);
    assert.equal(await evaluate(`document.querySelector('#main').scrollWidth - document.querySelector('#main').clientWidth <= 1`), true);
    const en = await evaluate(`document.querySelector('[data-governance-retention]').innerText`);
    assert.match(en, /Retention policy/);
    assert.match(en, /Automatic deletion of expired data is not running yet. Only counts are shown./);
    assert.match(en, /Expired temporary data is deleted once a day./);
    assert.match(en, /Append-only guard/);
    assert.match(en, /operations/);
    assert.match(en, /Temporary data is deleted by the daily retention scan./);
    const enTicket = await evaluate(`document.querySelector('[data-retention-kind="ticket"]').innerText`);
    assert.match(enTicket, /Tickets, conversations and attachments/);
    assert.match(enTicket, /2555 days/);
    assert.match(enTicket, /Company setting/);
    assert.match(enTicket, /Default 1825 days/);
    assert.match(enTicket, /Starts counting: The day it was resolved; reopening restarts the count./);
    assert.match(enTicket, /Expired: 1 items/);
    assert.match(enTicket, /Last counted:/);
    assert.equal(/[ぁ-んァ-ヶ一-龯]/.test(en), false, en);
  });
});
