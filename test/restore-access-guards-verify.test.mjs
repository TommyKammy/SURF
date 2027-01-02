import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { digestJson } from '../local/backup-common.mjs';
import { withPersistence } from '../local/backup-snapshot.mjs';
import {
  RESTORE_FORMAT, RESTORE_PENDING_FILE, RESTORE_PENDING_FORMAT,
  RESTORE_REPORT_FILE, RESTORE_STATE_FILE, pathExists, sha256Hex,
} from '../local/backup-common.mjs';
import {
  ACCESS_RESULT_FILE, applyAccessApply, buildAccessLedger, planAccessApply,
} from '../local/restore-access.mjs';

const MANIFEST = 'a'.repeat(64);
const BACKUP_ID = 'backup-verify';
const BACKUP_CREATED = '2026-01-10T00:00:00.000Z';
const LEDGER_TIME = Date.parse('2026-02-01T00:00:00.000Z');
const APPLIED_EVENT = 'event-applied';
const PLAN_SHA256 = 'f'.repeat(64);
const COMPANY_MARKER = 'surf-organization-v1';
const VERIFY_MESSAGE = '適用後の状態が権限の控えと一致しません。';

let base;
let fixtureRoot;
let fixtureLedger;
let caseCounter = 0;

const SCHEMA = [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY, active INTEGER, role TEXT, department TEXT, manager_id TEXT,
    issuer TEXT, subject TEXT, updated_at TEXT, version INTEGER)`,
  'CREATE TABLE support_groups (id TEXT PRIMARY KEY, active INTEGER, successor_id TEXT, version INTEGER)',
  'CREATE TABLE memberships (user_id TEXT, group_id TEXT)',
  'CREATE TABLE catalog_items (item_id TEXT PRIMARY KEY)',
  'CREATE TABLE catalog_owners (item_id TEXT PRIMARY KEY, approver_id TEXT)',
  'CREATE TABLE catalog_managers (user_id TEXT PRIMARY KEY, approver_id TEXT)',
  'CREATE TABLE catalog_approval_delegations (id TEXT PRIMARY KEY, state TEXT)',
  'CREATE TABLE governance_auditor_grants (id TEXT PRIMARY KEY, user_id TEXT)',
  'CREATE TABLE governance_auditor_revocations (id TEXT, grant_id TEXT, user_id TEXT, revoked_by TEXT, revoked_at TEXT)',
  'CREATE TABLE assist_external_approvals (version INTEGER, provider TEXT, endpoint TEXT, model TEXT, scope TEXT, created_at TEXT)',
  'CREATE TABLE assist_modes (version INTEGER, mode TEXT)',
  'CREATE TABLE delivery_destinations (user_id TEXT, channel TEXT, active INTEGER)',
  'CREATE TABLE integration_connections (source TEXT PRIMARY KEY, status TEXT)',
  'CREATE TABLE integration_external_ids (source TEXT, resource_type TEXT, external_id TEXT, active INTEGER)',
  'CREATE TABLE external_stops (version INTEGER, kind TEXT, target TEXT, stopped INTEGER, created_at TEXT)',
  'CREATE TABLE policy_versions (id TEXT PRIMARY KEY, code TEXT, revision INTEGER)',
  'CREATE TABLE policy_withdrawals (code TEXT, version_id TEXT, actor_id TEXT, withdrawn_at TEXT)',
  'CREATE TABLE articles (id TEXT PRIMARY KEY, published_version INTEGER)',
  'CREATE TABLE article_versions (article_id TEXT, version INTEGER, visibility TEXT, department TEXT)',
  'CREATE TABLE agent_absences (id TEXT PRIMARY KEY, state TEXT)',
  'CREATE TABLE report_recipients (user_id TEXT PRIMARY KEY, active INTEGER)',
  'CREATE TABLE integration_ai_preferences (user_id TEXT PRIMARY KEY, enabled INTEGER)',
  'CREATE TABLE surf_request_drafts (id TEXT PRIMARY KEY, state TEXT)',
  'CREATE TABLE surf_request_read_holds (request_id TEXT PRIMARY KEY, requester_id TEXT, version INTEGER)',
  'CREATE TABLE surf_scim_users (id TEXT PRIMARY KEY, user_id TEXT, deleted_at TEXT, external_id TEXT)',
  'CREATE TABLE surf_scim_groups (id TEXT PRIMARY KEY)',
  'CREATE TABLE surf_scim_group_members (group_id TEXT, scim_user_id TEXT)',
  'CREATE TABLE surf_request_read_releases (request_id TEXT, client TEXT, source TEXT, viewer TEXT, coverage TEXT, authz TEXT)',
  'CREATE TABLE ticket_label_links (ticket_id TEXT, label_id TEXT)',
  'CREATE TABLE tickets (id TEXT PRIMARY KEY, assignee_id TEXT, status TEXT)',
  'CREATE TABLE local_sessions (token TEXT PRIMARY KEY, user_id TEXT)',
  `CREATE TABLE operations (
    event_id TEXT PRIMARY KEY, actor_id TEXT, operation_id TEXT, action TEXT, target_id TEXT,
    request_hash TEXT, detail TEXT, correlation_id TEXT, occurred_at TEXT)`,
];

const ROWS = [
  `INSERT INTO users
    (id,active,role,department,manager_id,issuer,subject,updated_at,version) VALUES
    ('admin',1,'admin','General Affairs',NULL,'urn:test:issuer','sub-admin','2026-01-01T00:00:00.000Z',1),
    ('bob',1,'agent','IT',NULL,'urn:test:issuer','sub-bob','2026-01-01T00:00:00.000Z',1),
    ('carol',1,'agent','IT',NULL,'urn:test:issuer','sub-carol','2026-01-01T00:00:00.000Z',1)`,
  `INSERT INTO support_groups (id,active,successor_id,version) VALUES
    ('helpdesk',1,NULL,1), ('platform',1,NULL,1)`,
  `INSERT INTO memberships (user_id,group_id) VALUES ('bob','helpdesk')`,
  `INSERT INTO catalog_items (item_id) VALUES ('item-1')`,
  `INSERT INTO catalog_owners (item_id,approver_id) VALUES ('item-1','bob')`,
  `INSERT INTO catalog_managers (user_id,approver_id) VALUES ('bob','admin')`,
  `INSERT INTO catalog_approval_delegations (id,state) VALUES ('del-1','cancelled')`,
  `INSERT INTO governance_auditor_grants (id,user_id) VALUES ('g1','bob')`,
  `INSERT INTO governance_auditor_revocations
    (id,grant_id,user_id,revoked_by,revoked_at) VALUES
    ('rev-1','g1','bob','admin','2026-01-02T00:00:00.000Z')`,
  `INSERT INTO assist_external_approvals
    (version,provider,endpoint,model,scope,created_at) VALUES
    (1,'openai','https://api.example.test/v1','model-1',?,'2026-01-01T00:00:00.000Z')`,
  `INSERT INTO assist_modes (version,mode) VALUES (1,'active'), (2,'active')`,
  `INSERT INTO external_stops (version,kind,target,stopped,created_at) VALUES
    (1,'email','',1,'2026-01-01T00:00:00.000Z')`,
  `INSERT INTO policy_versions (id,code,revision) VALUES ('pol-1','P-1',1)`,
  `INSERT INTO policy_withdrawals (code,version_id,actor_id,withdrawn_at) VALUES
    ('P-1','pol-1','admin','2026-01-03T00:00:00.000Z')`,
  `INSERT INTO articles (id,published_version) VALUES ('art-1',1)`,
  `INSERT INTO article_versions (article_id,version,visibility,department) VALUES
    ('art-1',1,'company','IT')`,
  `INSERT INTO agent_absences (id,state) VALUES ('abs-1','cancelled')`,
  `INSERT INTO report_recipients (user_id,active) VALUES ('bob',0)`,
  `INSERT INTO integration_ai_preferences (user_id,enabled) VALUES ('bob',0)`,
  `INSERT INTO surf_request_drafts (id,state) VALUES ('draft-1','discarded')`,
  `INSERT INTO surf_request_read_holds (request_id,requester_id,version) VALUES
    ('req-1','bob',2)`,
  `INSERT INTO surf_scim_users (id,user_id,deleted_at,external_id) VALUES
    ('scim-1','bob',NULL,'ext-1'),
    ('scim-2','bob','2026-01-04T00:00:00.000Z','ext-2')`,
  `INSERT INTO surf_scim_groups (id) VALUES ('scim-group-1')`,
  `INSERT INTO surf_scim_group_members (group_id,scim_user_id) VALUES
    ('scim-group-1','scim-1')`,
  `INSERT INTO surf_request_read_releases
    (request_id,client,source,viewer,coverage,authz) VALUES
    ('req-1','desk','manual','bob','full','v1')`,
  `INSERT INTO ticket_label_links (ticket_id,label_id) VALUES ('ticket-1','label-1')`,
  `INSERT INTO tickets (id,assignee_id,status) VALUES ('ticket-1',NULL,'closed')`,
  `INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?, 'admin', 'op-applied', 'restore.access.apply', ?, 'hash', '{}', ?,
      '2026-02-02T00:00:00.000Z')`,
];

async function writeMetadata(directory) {
  const report = {
    id: 'report-1',
    backup_id: BACKUP_ID,
    manifest_sha256: MANIFEST,
    source_created_at: BACKUP_CREATED,
    status: 'verified',
    summary: { failed: 0 },
  };
  const reportBytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, RESTORE_REPORT_FILE), reportBytes);
  const state = {
    format: RESTORE_FORMAT,
    format_version: 1,
    backup_id: BACKUP_ID,
    backup_manifest_sha256: MANIFEST,
    report_id: 'report-1',
    report_sha256: sha256Hex(reportBytes),
    status: 'complete',
    phase: 'complete',
  };
  await writeFile(join(directory, RESTORE_STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

async function buildFixture() {
  await writeMetadata(fixtureRoot);
  const data = join(fixtureRoot, 'data');
  await mkdir(data, { recursive: true });
  await withPersistence(data, {}, async ({ db }) => {
    await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
    await db.batch(ROWS.map((sql) => {
      const statement = db.prepare(sql);
      return sql.includes('(version,provider,endpoint,model,scope,created_at)')
        ? statement.bind(JSON.stringify({ draft: ['title'] }))
        : sql.includes('VALUES (?, \'admin\'')
          ? statement.bind(APPLIED_EVENT, BACKUP_ID, PLAN_SHA256)
          : statement;
    }));
    fixtureLedger = await buildAccessLedger(db, { company: null, now: LEDGER_TIME });
    await db.prepare('UPDATE operations SET detail=? WHERE event_id=?').bind(
      JSON.stringify({ ledger_sha256: fixtureLedger.sha256, backup_id: BACKUP_ID }),
      APPLIED_EVENT,
    ).run();
  });
}

async function cloneFixture() {
  caseCounter += 1;
  const directory = join(base, 'cases', `case-${caseCounter}`);
  await cp(fixtureRoot, directory, { recursive: true });
  return { directory, data: join(directory, 'data') };
}

async function treeDigest(directory) {
  const hash = createHash('sha256');
  async function walk(current) {
    const entries = await readdir(current, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const full = join(current, entry.name);
      hash.update(entry.name + '\0');
      if (entry.isDirectory()) {
        hash.update('d\0');
        await walk(full);
      } else if (entry.isFile()) {
        hash.update('f\0');
        hash.update(await readFile(full));
      } else {
        hash.update('o\0');
      }
    }
  }
  await walk(directory);
  return hash.digest('hex');
}

async function expectVerifyError(error, problems) {
  assert.ok(error, 'expected the call to reject');
  assert.equal(error.name, 'BackupError');
  assert.equal(error.code, 'RESTORE_ACCESS_VERIFY_FAILED');
  assert.equal(error.message, VERIFY_MESSAGE);
  assert.deepEqual(error.details, { problems });
}

async function runCase(item) {
  const { directory, data } = await cloneFixture();
  let ledger = fixtureLedger;
  if (item.ledger) {
    const { sha256, ...raw } = structuredClone(fixtureLedger);
    item.ledger(raw);
    ledger = { ...raw, sha256: digestJson(raw) };
  }
  await withPersistence(data, {}, async ({ db }) => {
    if (item.mutate) await item.mutate(db);
    if (item.ledger) {
      await db.prepare('UPDATE operations SET detail=? WHERE event_id=?').bind(
        JSON.stringify({ ledger_sha256: ledger.sha256, backup_id: BACKUP_ID }), APPLIED_EVENT,
      ).run();
    }
  });
  if (!item.problems) {
    const result = await applyAccessApply({ data, ledger, actor: 'admin', confirm: PLAN_SHA256 });
    assert.equal(result.ok, true);
    return;
  }
  const beforeDigest = await treeDigest(directory);
  let error = null;
  try {
    await applyAccessApply({
      data,
      ledger,
      actor: item.actor ?? 'admin',
      confirm: PLAN_SHA256,
    });
  } catch (caught) {
    error = caught;
  }
  await expectVerifyError(error, item.problems);
  assert.equal(await treeDigest(directory), beforeDigest, 'restored files changed');
}

async function makePendingVariant() {
  const { directory, data } = await cloneFixture();
  const marker = {
    format: RESTORE_PENDING_FORMAT,
    backup_id: BACKUP_ID,
    backup_created_at: BACKUP_CREATED,
    manifest_sha256: MANIFEST,
  };
  await writeFile(join(data, RESTORE_PENDING_FILE), `${JSON.stringify(marker, null, 2)}\n`);
  await withPersistence(data, {}, async ({ db }) => {
    await db.prepare(`CREATE TABLE surf_restore_pending (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), backup_id TEXT NOT NULL,
      backup_created_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`).run();
    await db.prepare(`INSERT INTO surf_restore_pending
      (singleton,backup_id,backup_created_at,manifest_sha256) VALUES (1,?,?,?)`)
      .bind(BACKUP_ID, BACKUP_CREATED, MANIFEST).run();
  });
  const plan = await planAccessApply({
    data, ledger: fixtureLedger, actor: 'admin',
  });
  return { directory, data, plan };
}

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'surf-restore-access-verify-'));
  fixtureRoot = join(base, 'fixture');
  await buildFixture();
});

after(async () => {
  if (base) await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('a fully applied restored state passes verification', async () => {
  const { directory, data } = await cloneFixture();
  assert.equal(await pathExists(join(directory, ACCESS_RESULT_FILE)), false);
  const result = await applyAccessApply({
    data, ledger: fixtureLedger, actor: 'admin', confirm: PLAN_SHA256,
  });
  assert.equal(result.ok, true);
  assert.equal(result.replay, true);
  assert.equal(result.finished_only, false);
  assert.equal(result.ledger_sha256, fixtureLedger.sha256);
  assert.equal(result.plan_sha256, PLAN_SHA256);
  const saved = JSON.parse(await readFile(join(directory, ACCESS_RESULT_FILE), 'utf8'));
  assert.equal(saved.plan_sha256, PLAN_SHA256);
});

const CASES = [
  {
    name: 'user active state differs from the ledger',
    mutate: (db) => db.prepare("UPDATE users SET active=0 WHERE id='bob'").run(),
    problems: [{ code: 'user_active', id: 'bob' }],
  },
  {
    name: 'user department differs from the ledger',
    mutate: (db) => db.prepare("UPDATE users SET department='Finance' WHERE id='bob'").run(),
    problems: [{ code: 'user_department', id: 'bob' }],
  },
  {
    name: 'user manager differs from the ledger',
    mutate: (db) => db.prepare("UPDATE users SET manager_id='admin' WHERE id='bob'").run(),
    problems: [{ code: 'user_manager', id: 'bob' }],
  },
  {
    name: 'user login identity differs from the ledger',
    mutate: (db) => db.prepare("UPDATE users SET subject='other-sub' WHERE id='bob'").run(),
    problems: [{ code: 'user_identity', id: 'bob' }],
  },
  {
    name: 'user login issuer differs from the ledger',
    mutate: (db) => db.prepare("UPDATE users SET issuer='urn:other:issuer' WHERE id='bob'").run(),
    problems: [{ code: 'user_identity', id: 'bob' }],
  },
  {
    name: 'actor is absent from the restored users and ledger',
    actor: 'ghost',
    problems: [{ code: 'actor', actor: 'ghost' }],
  },
  {
    name: 'actor exists in the ledger but not in the restored users',
    actor: 'bob',
    mutate: async (db) => {
      await db.prepare("DELETE FROM users WHERE id='bob'").run();
      await db.prepare("DELETE FROM memberships WHERE user_id='bob'").run();
      await db.prepare("DELETE FROM catalog_owners WHERE item_id='item-1'").run();
      await db.prepare("DELETE FROM catalog_managers WHERE user_id='bob'").run();
    },
    problems: [{ code: 'actor', actor: 'bob' }],
  },
  {
    name: 'actor exists in the restored users but not in the ledger',
    actor: 'new-only',
    mutate: (db) => db.prepare(`INSERT INTO users
      (id,active,role,department,manager_id,issuer,subject,updated_at,version)
      VALUES ('new-only',0,'requester',NULL,NULL,NULL,NULL,'2026-01-01T00:00:00.000Z',1)`).run(),
    problems: [{ code: 'actor', actor: 'new-only' }],
  },
  {
    name: 'no active administrator remains',
    actor: 'bob',
    mutate: async (db) => {
      await db.prepare("DELETE FROM catalog_managers WHERE approver_id='admin'").run();
      await db.prepare("DELETE FROM users WHERE id='admin'").run();
    },
    problems: [{ code: 'no_active_admin' }],
  },
  {
    name: 'group active state differs from the ledger',
    mutate: (db) => db.prepare("UPDATE support_groups SET active=0 WHERE id='helpdesk'").run(),
    problems: [{ code: 'group_active', id: 'helpdesk' }],
  },
  {
    name: 'group successor differs from the ledger',
    mutate: (db) => db.prepare("UPDATE support_groups SET successor_id='platform' WHERE id='helpdesk'").run(),
    problems: [{ code: 'group_successor', id: 'helpdesk' }],
  },
  {
    name: 'membership count differs from the ledger',
    mutate: (db) => db.prepare("INSERT INTO memberships (user_id,group_id) VALUES ('admin','platform')").run(),
    problems: [{ code: 'memberships' }],
  },
  {
    name: 'membership pair differs from the ledger with the same count',
    mutate: async (db) => {
      await db.prepare("DELETE FROM memberships WHERE user_id='bob' AND group_id='helpdesk'").run();
      await db.prepare("INSERT INTO memberships (user_id,group_id) VALUES ('bob','platform')").run();
    },
    problems: [{ code: 'memberships' }],
  },
  {
    name: 'catalog owner differs from the ledger',
    mutate: (db) => db.prepare("UPDATE catalog_owners SET approver_id='admin' WHERE item_id='item-1'").run(),
    problems: [{ code: 'catalog_owners' }],
  },
  {
    name: 'catalog owner row remains without a catalog item',
    mutate: (db) => db.prepare("DELETE FROM catalog_items WHERE item_id='item-1'").run(),
    problems: [{ code: 'catalog_owners' }],
  },
  {
    name: 'catalog manager differs from the ledger',
    mutate: (db) => db.prepare("UPDATE catalog_managers SET approver_id='carol' WHERE user_id='bob'").run(),
    problems: [{ code: 'catalog_managers' }],
  },
  {
    name: 'catalog manager row remains for a user missing from restored users',
    mutate: async (db) => {
      await db.prepare("DELETE FROM users WHERE id='bob'").run();
      await db.prepare("DELETE FROM memberships WHERE user_id='bob'").run();
      await db.prepare("DELETE FROM catalog_owners WHERE item_id='item-1'").run();
    },
    problems: [{ code: 'catalog_managers' }],
  },
  {
    name: 'cancelled delegation is active in the restored state',
    mutate: (db) => db.prepare("UPDATE catalog_approval_delegations SET state='active' WHERE id='del-1'").run(),
    problems: [{ code: 'delegation', id: 'del-1' }],
  },
  {
    name: 'auditor revocation recorded in the ledger is missing',
    mutate: (db) => db.prepare("DELETE FROM governance_auditor_revocations WHERE grant_id='g1'").run(),
    problems: [{ code: 'auditor_revocation', grant_id: 'g1' }],
  },
  {
    name: 'external approval scope differs from the ledger',
    mutate: (db) => db.prepare("UPDATE assist_external_approvals SET scope=? WHERE provider='openai'")
      .bind(JSON.stringify({ draft: ['title'], reply: ['body'] })).run(),
    problems: [{ code: 'external_approval', provider: 'openai', actual: ['draft', 'reply'] }],
  },
  {
    name: 'automation newer than the restored state is not paused',
    mutate: (db) => db.prepare('DELETE FROM assist_modes WHERE version=2').run(),
    problems: [{ code: 'assist_pause' }],
  },
  {
    name: 'external stop recorded in the ledger is not stopped',
    mutate: (db) => db.prepare("UPDATE external_stops SET stopped=0 WHERE kind='email' AND target=''").run(),
    problems: [{ code: 'external_stop', kind: 'email', target: '' }],
  },
  {
    name: 'cancelled absence is active in the restored state',
    mutate: (db) => db.prepare("UPDATE agent_absences SET state='active' WHERE id='abs-1'").run(),
    problems: [{ code: 'absence', id: 'abs-1' }],
  },
  {
    name: 'stopped report recipient is active in the restored state',
    mutate: (db) => db.prepare("UPDATE report_recipients SET active=1 WHERE user_id='bob'").run(),
    problems: [{ code: 'report_recipient', id: 'bob' }],
  },
  {
    name: 'disabled AI preference is enabled in the restored state',
    mutate: (db) => db.prepare("UPDATE integration_ai_preferences SET enabled=1 WHERE user_id='bob'").run(),
    problems: [{ code: 'ai_preference', id: 'bob' }],
  },
  {
    name: 'policy withdrawal recorded in the ledger is missing',
    mutate: (db) => db.prepare("DELETE FROM policy_withdrawals WHERE code='P-1'").run(),
    problems: [{ code: 'policy_withdrawal', code: 'P-1' }],
  },
  {
    name: 'article visibility differs from the ledger',
    mutate: (db) => db.prepare("UPDATE article_versions SET visibility='agents' WHERE article_id='art-1' AND version=1").run(),
    problems: [{ code: 'article_published', id: 'art-1' }],
  },
  {
    name: 'discarded draft is not discarded in the restored state',
    mutate: (db) => db.prepare("UPDATE surf_request_drafts SET state='draft' WHERE id='draft-1'").run(),
    problems: [{ code: 'draft_discarded', id: 'draft-1' }],
  },
  {
    name: 'read hold recorded in the ledger is missing',
    mutate: (db) => db.prepare("DELETE FROM surf_request_read_holds WHERE request_id='req-1'").run(),
    problems: [{ code: 'read_hold', request_id: 'req-1' }],
  },
  {
    name: 'read hold requester differs from the ledger',
    mutate: (db) => db.prepare("UPDATE surf_request_read_holds SET requester_id='admin' WHERE request_id='req-1'").run(),
    problems: [{ code: 'read_hold', request_id: 'req-1' }],
  },
  {
    name: 'read hold version is older than the ledger',
    mutate: (db) => db.prepare("UPDATE surf_request_read_holds SET version=1 WHERE request_id='req-1'").run(),
    problems: [{ code: 'read_hold', request_id: 'req-1' }],
  },
  {
    name: 'SCIM external id differs from the ledger',
    mutate: (db) => db.prepare("UPDATE surf_scim_users SET external_id='ext-other' WHERE id='scim-1'").run(),
    problems: [{ code: 'scim_external_id', id: 'scim-1' }],
  },
  {
    name: 'deleted SCIM user is not marked deleted',
    mutate: (db) => db.prepare("UPDATE surf_scim_users SET deleted_at=NULL WHERE id='scim-2'").run(),
    problems: [{ code: 'scim_user_deleted_at', id: 'scim-2' }],
  },
  {
    name: 'an outside id of an erased person remains',
    mutate: async (db) => db.batch([
      db.prepare('CREATE TABLE surf_entra_bindings (external_id TEXT PRIMARY KEY, user_id TEXT NOT NULL)'),
      db.prepare("INSERT INTO surf_entra_bindings VALUES ('ext-gone','user-gone'),('ext-admin','admin')"),
      db.prepare(`INSERT INTO users (id,issuer,subject,role,active)
        VALUES ('user-gone','urn:surf:deleted','user-gone','requester',0)`),
    ]),
    problems: [{ code: 'personal_row_erased', table: 'surf_entra_bindings', user_id: 'user-gone' }],
  },
  {
    name: 'SCIM group absent from the ledger remains',
    mutate: (db) => db.prepare("INSERT INTO surf_scim_groups (id) VALUES ('scim-group-2')").run(),
    problems: [{ code: 'scim_group', id: 'scim-group-2' }],
  },
  {
    name: 'SCIM group member absent from the ledger remains',
    mutate: (db) => db.prepare("INSERT INTO surf_scim_group_members (group_id,scim_user_id) VALUES ('scim-group-1','scim-2')").run(),
    problems: [{ code: 'scim_member', group_id: 'scim-group-1', scim_user_id: 'scim-2' }],
  },
  {
    name: 'read release differs from the ledger',
    mutate: (db) => db.prepare("UPDATE surf_request_read_releases SET viewer='admin' WHERE request_id='req-1' AND client='desk'").run(),
    problems: [{ code: 'read_release', request_id: 'req-1', client: 'desk' }],
  },
  {
    name: 'deleted row not present in the ledger remains',
    mutate: (db) => db.prepare("INSERT INTO ticket_label_links (ticket_id,label_id) VALUES ('ticket-1','label-2')").run(),
    problems: [{ code: 'deleted_row', table: 'ticket_label_links', key: '["ticket-1","label-2"]' }],
  },
  {
    name: 'retained row not present in the ledger remains',
    mutate: (db) => db.prepare("INSERT INTO tickets (id,assignee_id,status) VALUES ('ticket-2',NULL,'closed')").run(),
    problems: [{ code: 'retained_row', table: 'tickets', key: '["ticket-2"]' }],
  },
  {
    name: 'login row remains in a login table',
    mutate: (db) => db.prepare("INSERT INTO local_sessions (token,user_id) VALUES ('session-token','bob')").run(),
    problems: [{ code: 'login_rows', tables: { local_sessions: 1 } }],
  },
  {
    name: 'an auditor grant missing from the ledger is still in force',
    mutate: (db) => db.prepare(`INSERT INTO governance_auditor_grants (id,user_id)
      VALUES ('g2','carol')`).run(),
    problems: [{ code: 'auditor_revocation', grant_id: 'g2' }],
  },
  {
    name: 'a delivery destination missing from the ledger is still active',
    mutate: (db) => db.prepare("INSERT INTO delivery_destinations VALUES ('bob','email',1)").run(),
    problems: [{ code: 'delivery_destination', user_id: 'bob', channel: 'email' }],
  },
  {
    name: 'a connection missing from the ledger is still available',
    mutate: (db) => db.prepare("INSERT INTO integration_connections VALUES ('hr','available')").run(),
    problems: [{ code: 'integration_connection', source: 'hr' }],
  },
  {
    name: 'an external id missing from the ledger is still active',
    mutate: (db) => db.prepare("INSERT INTO integration_external_ids VALUES ('hr','user','x-1',1)").run(),
    problems: [{
      code: 'integration_external_id', source: 'hr', resource_type: 'user', external_id: 'x-1',
    }],
  },
  {
    name: 'a ledger that cannot tell which auditor grants were deleted',
    ledger: (raw) => {
      delete raw.tables.governance_auditor_grants;
      raw.retention = { deleted_cutoffs: { audit: '2026-01-01T00:00:00.000Z' } };
    },
    problems: [{ code: 'auditor_grants_unknown' }],
  },
  {
    name: 'a synchronized copy of an erased person missing from the ledger',
    ledger: (raw) => {
      raw.tables.users.rows.find((row) => row.id === 'bob').issuer = 'urn:surf:deleted';
      raw.tables.surf_scim_users.rows = raw.tables.surf_scim_users.rows
        .filter((row) => row.id !== 'scim-2');
    },
    mutate: (db) => db.prepare("UPDATE users SET issuer='urn:surf:deleted' WHERE id='bob'").run(),
    problems: [{ code: 'scim_user_erased', id: 'scim-2' }],
  },
  {
    name: 'a synchronized copy of a person who was not erased is accepted',
    ledger: (raw) => {
      raw.tables.surf_scim_users.rows = raw.tables.surf_scim_users.rows
        .filter((row) => row.id !== 'scim-2');
    },
  },
  {
    name: 'a grant of a person who is not in the restored data is accepted',
    mutate: (db) => db.prepare(`INSERT INTO governance_auditor_grants (id,user_id)
      VALUES ('g2','ghost-user')`).run(),
  },
  {
    name: 'a ledger with deleted audit records and the grants is accepted',
    ledger: (raw) => {
      raw.retention = { deleted_cutoffs: { audit: '2026-01-01T00:00:00.000Z' } };
    },
  },
  {
    name: 'a ledger made before the newer tables were recorded is accepted',
    ledger: (raw) => {
      for (const table of ['governance_auditor_grants', 'delivery_destinations',
        'integration_connections', 'integration_external_ids']) delete raw.tables[table];
      delete raw.retention;
    },
  },
];

test('verification reports only the condition that differs from the ledger', { concurrency: 3 }, async (t) => {
  for (const item of CASES) {
    t.test(item.name, () => runCase(item));
  }
});

test('a company mismatch detected after the batch is reported by verification', async () => {
  const { directory, data, plan } = await makePendingVariant();
  let error = null;
  try {
    await applyAccessApply({
      data,
      ledger: fixtureLedger,
      actor: 'admin',
      confirm: plan.plan_sha256,
      hooks: {
        async afterBatch() {
          await withPersistence(data, {}, async ({ db, r2 }) => {
            await db.batch([
              db.prepare(`CREATE TABLE surf_company (
                singleton INTEGER PRIMARY KEY CHECK(singleton=1), company TEXT NOT NULL,
                pair TEXT NOT NULL, run TEXT)`),
              db.prepare(`INSERT INTO surf_company (singleton,company,pair,run)
                VALUES (1,'other-company','pair-1',NULL)`),
            ]);
            await r2.put(COMPANY_MARKER, 'pair-1');
          });
        },
      },
    });
  } catch (caught) {
    error = caught;
  }
  await expectVerifyError(error, [{
    code: 'company', expected: null, actual: 'other-company',
  }]);
  assert.equal(await pathExists(join(directory, ACCESS_RESULT_FILE)), false);
  assert.equal(await pathExists(join(data, RESTORE_PENDING_FILE)), true);
});

test('a pending table recreated after the batch is rejected', async () => {
  const { directory, data, plan } = await makePendingVariant();
  let error = null;
  try {
    await applyAccessApply({
      data,
      ledger: fixtureLedger,
      actor: 'admin',
      confirm: plan.plan_sha256,
      hooks: {
        async afterBatch() {
          await withPersistence(data, {}, async ({ db }) => {
            await db.prepare(`CREATE TABLE surf_restore_pending (
              singleton INTEGER PRIMARY KEY CHECK(singleton=1), backup_id TEXT NOT NULL,
              backup_created_at TEXT NOT NULL, manifest_sha256 TEXT NOT NULL)`).run();
          });
        },
      },
    });
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'expected the call to reject');
  assert.equal(error.name, 'BackupError');
  assert.equal(error.code, 'RESTORE_ACCESS_VERIFY_FAILED');
  assert.equal(error.message, '適用後に保留の印が残っています。');
  assert.equal(error.details, undefined);
  assert.equal(await pathExists(join(directory, ACCESS_RESULT_FILE)), false);
});
