import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { companyOptions } from '../local/company.mjs';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;
const OLD = '2019-01-01T00:00:00.000Z';
const iso = (ms) => new Date(ms).toISOString();

let mod;
let retention;
async function loadModule() {
  if (mod) return mod;
  const result = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  mod = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
  retention = mod;
  return mod;
}

async function adminSession(app) {
  const cookie = await app.login('admin');
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  await app.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?')
    .bind(4_102_444_800, session).run();
  const actor = await app.db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id='admin'`).first();
  return { session, actor };
}

async function scan(target, company, now, bucket) {
  const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: '{}',
  });
  const response = await mod.retentionScan({
    db: target.db, actor: target.actor, request, correlation: crypto.randomUUID(),
    session: target.session, company,
  }, { now, ...(bucket === undefined ? {} : { bucket }) });
  return { status: response.status, body: await response.json() };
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

async function previousRun(db, nowMs) {
  await insertOp(db, iso(nowMs - 2 * DAY), 'retention.run');
}

async function insertTicket(db, { id = crypto.randomUUID(), status = 'resolved', resolvedAt = null,
  updatedAt = oldIso(), parent = null, merged = null, title = 'retention-delete' } = {}) {
  await db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind,parent_ticket_id,merged_into_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, 'requester', title, 'detail', 'other', 1, 1, status, 'helpdesk', 'agent', '',
    oldIso(), updatedAt, resolvedAt, 'incident', parent, merged,
  ).run();
  return id;
}

function oldIso() { return new Date(Date.now() - 4000 * DAY).toISOString(); }

function policyDays(db) {
  return db.prepare('SELECT id,retention_days FROM governance_retention_policies').all()
    .then((result) => Object.fromEntries(result.results.map((row) => [row.id, Number(row.retention_days)])));
}

async function insertKindRoot(db, kind, id, endedAt, nowIso) {
  switch (kind) {
    case 'ticket':
      await insertTicket(db, {
        id, status: 'resolved', resolvedAt: endedAt, updatedAt: endedAt,
        title: 'retention-delete-' + id,
      });
      break;
    case 'request': {
      const cat = await db.prepare('SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
      await db.prepare(`INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        id, cat.item_id, cat.revision, 'requester', 'manager', 'service-owner', 1, 1, 'rejected', null,
        oldIso(), endedAt,
      ).run();
      break;
    }
    case 'change': {
      const ticket = (await db.prepare('SELECT id FROM tickets LIMIT 1').first())?.id;
      if (!ticket) await insertTicket(db, { id: 'keep-ticket-for-change', status: 'open', updatedAt: nowIso });
      const ticketId = ticket ?? 'keep-ticket-for-change';
      const event = await insertOp(db, nowIso);
      await db.prepare(`INSERT INTO changes
        (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,title,purpose,impact,risk,
         implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,started_at,finished_at,
         created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        id, ticketId, 'agent', 'admin', 'platform-agent', 'service-owner', event, 'completed', 't', 'p', 'i', 'low',
        'plan', 'test', 'backout', OLD, nowIso, 'a'.repeat(64), OLD, endedAt, OLD, endedAt,
      ).run();
      break;
    }
    case 'knowledge': {
      await db.batch([
        db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,?,NULL)').bind(id, 1),
        db.prepare(`INSERT INTO article_versions
          (article_id,version,title,category,body,visibility,department,author_id,created_at)
          VALUES (?,1,'a','c','b','company',NULL,'admin',?)`).bind(id, endedAt),
      ]);
      break;
    }
    case 'asset': {
      const tag = 'TAG-' + id.slice(-10);
      await db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES (?,?,?,'device','in_use','helpdesk',?,?)`).bind(id, tag, 'asset-' + id, OLD, OLD).run();
      await db.prepare("UPDATE assets SET status='retired' WHERE id=?").bind(id).run();
      await db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('assets',?,?)")
        .bind(id, endedAt).run();
      break;
    }
    case 'settings': {
      await db.prepare(`INSERT INTO reply_templates
        (id,scope,owner_id,group_id,title,body,active,created_by,created_at,updated_by,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
        id, 'global', null, null, 't-' + id, 'b', 1, 'admin', OLD, 'admin', OLD,
      ).run();
      await db.prepare("UPDATE reply_templates SET active=0 WHERE id=?").bind(id).run();
      await db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('reply_templates',?,?)")
        .bind(id, endedAt).run();
      break;
    }
    case 'draft':
      await db.prepare(`INSERT INTO article_drafts
        (id,author_id,title,category,body,visibility,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,'approved',?,?)`).bind(
        id, 'admin', 'draft-' + id, 'c', 'body', 'company', OLD, endedAt).run();
      break;
    case 'user': {
      const event = await insertOp(db, nowIso);
      await db.prepare(`INSERT INTO agent_absences
        (id,user_id,stand_in_id,starts_at,ends_at,reason,handover,state,created_by,created_at,updated_at,event_id)
        VALUES (?,?,?,?,?,?,0,'active',?,?,?,?)`).bind(
        id, 'requester', 'agent', iso(Date.parse(endedAt) - 3_600_000), endedAt, '', 'admin', OLD, endedAt, event,
      ).run();
      break;
    }
    case 'audit': {
      await db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
        VALUES (?,?,?,?,?)`).bind(id, 'admin', 'test.event', 'OK', endedAt).run();
      break;
    }
    case 'record': {
      await db.prepare(`INSERT INTO assist_api_usage(request_id,purpose,provider,model,started_at,success)
        VALUES (?,?,?,?,?,?)`).bind(id, 'reply', 'openai', 'm', endedAt, 1).run();
      break;
    }
    default: throw new Error('unknown kind ' + kind);
  }
}

const BUSINESS_KINDS = ['ticket', 'request', 'change', 'knowledge', 'asset', 'settings', 'draft', 'user', 'audit', 'record'];

async function seedPairs(db, nowMs, daysByKind) {
  const nowIso = iso(nowMs);
  for (const kind of BUSINESS_KINDS) {
    const days = daysByKind[kind];
    const cutoff = nowMs - days * DAY;
    const expiredId = `rt-del-${kind}-expired-${days}`;
    const keepId = `rt-del-${kind}-keep-${days}`;
    await insertKindRoot(db, kind, expiredId, iso(cutoff), nowIso);
    await insertKindRoot(db, kind, keepId, iso(cutoff + 1), nowIso);
  }
}

async function exists(db, table, column, id) {
  return Boolean(await db.prepare(`SELECT 1 FROM "${table}" WHERE "${column}"=?`).bind(id).first());
}

async function checkClean(db) {
  assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length, 0);
  assert.equal((await db.prepare('PRAGMA quick_check').first()).quick_check, 'ok');
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM retention_expired').first()).n), 0);
  assert.equal(Number((await db.prepare('SELECT count(*) AS n FROM retention_checks').first()).n), 0);
}

before(async () => {
  await loadModule();
});

test('SURF_RETENTION accepts delete and clockConfirmed and rejects invalid values', () => {
  const good = companyOptions({ id: 'alpha', retention: { delete: true, clockConfirmed: '2027-03-01' } });
  assert.deepEqual(good.retention, { delete: true, clockConfirmed: '2027-03-01' });
  assert.deepEqual(companyOptions({ id: 'alpha', retention: { days: { ticket: 30 } } }).retention,
    { days: { ticket: 30 } });
  const invalid = [
    {}, { delete: 'true' }, { delete: 1 }, { clockConfirmed: '2027-02-30' },
    { clockConfirmed: '2027-3-1' }, { clockConfirmed: '2027-03-01T00:00:00Z' },
    { days: {}, delete: true }, { days: { ticket: 100 }, delete: null },
    { days: { ticket: 100 }, clockConfirmed: '2027-13-01' },
    { delete: true, extra: 1 }, { clockConfirmed: '2027-03-01', unknown: true },
  ];
  for (const value of invalid) {
    assert.throws(() => companyOptions({ id: 'alpha', retention: value }), /Invalid SURF retention settings/);
  }
  const parsed = companyOptions({ id: 'alpha', retention: { days: { ticket: 100 }, delete: true } });
  assert.deepEqual(parsed.retention, { days: { ticket: 100 }, delete: true });
});

test('migration 0079 guards every delete trigger and direct deletes stay blocked', async (t) => {
  const s = await site(t, 'rt-del-triggers', {
    scheduler: { keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + DAY }] },
  });
  const triggers = (await s.db.prepare(
    "SELECT name,tbl_name,sql FROM sqlite_master WHERE type='trigger' ORDER BY tbl_name,name",
  ).all()).results.filter((row) => /BEFORE DELETE ON/.test(row.sql) && /RAISE/.test(row.sql)
    && row.name !== 'surf_scheduler_row_delete');
  assert.ok(triggers.length >= 96, String(triggers.length));
  for (const trigger of triggers) {
    const table = /BEFORE DELETE ON\s+([a-z0-9_]+)/i.exec(trigger.sql)?.[1];
    assert.ok(table, trigger.name);
    const tableSql = (await s.db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name=?").bind(table).first())?.sql ?? '';
    let key;
    if (/WITHOUT ROWID/i.test(tableSql)) {
      const pk = (await s.db.prepare(`PRAGMA table_info("${table}")`).all()).results
        .filter((row) => Number(row.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk))
        .map((row) => 'OLD.' + row.name);
      key = `json_array(${pk.join(',')})`;
    } else {
      key = 'CAST(OLD.rowid AS TEXT)';
    }
    const normalized = trigger.sql.replace(/\s+/g, ' ');
    const expected = `WHEN NOT EXISTS ( SELECT 1 FROM retention_expired e WHERE e.table_name='${table}' AND e.row_key=${key} )`
      .replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
    assert.ok(normalized.includes(expected), `${trigger.name}: ${trigger.sql}`);
  }

  // A row not in retention_expired stays protected; another row in the same
  // table does not unlock it.
  await s.db.batch([
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES ('del-guard-a','admin','test','OK',?)`).bind(OLD),
    s.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES ('del-guard-b','admin','test','OK',?)`).bind(OLD),
  ]);
  const a = await s.db.prepare("SELECT rowid FROM access_events WHERE correlation_id='del-guard-a'").first();
  await s.db.prepare("INSERT INTO retention_expired(table_name,row_key) VALUES ('access_events',?)")
    .bind(String(a.rowid)).run();
  await assert.rejects(
    s.db.prepare("DELETE FROM access_events WHERE correlation_id='del-guard-b'").run(),
    /Append-only access events/,
  );
  await s.db.prepare("DELETE FROM access_events WHERE correlation_id='del-guard-a'").run();
  await assert.rejects(
    s.db.prepare("DELETE FROM access_events WHERE correlation_id='del-guard-b'").run(),
    /Append-only access events/,
  );
});

test('default retention days delete every expired kind and keep the 1ms boundary', async (t) => {
  const nowMs = Date.now();
  const now = iso(nowMs);
  const s = await site(t, 'rt-del-default', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-default', mode: 'demo', retention: { delete: true } };
  const days = await policyDays(s.db);
  await previousRun(s.db, nowMs);
  await seedPairs(s.db, nowMs, days);
  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.ok(Object.keys(result.body.deletion.deleted).length >= 8);
  for (const kind of BUSINESS_KINDS) {
    const expiredId = `rt-del-${kind}-expired-${days[kind]}`;
    const keepId = `rt-del-${kind}-keep-${days[kind]}`;
    const table = {
      ticket: 'tickets', request: 'catalog_requests', change: 'changes',
      knowledge: 'articles', asset: 'assets', settings: 'reply_templates',
      draft: 'article_drafts', user: 'agent_absences', audit: 'access_events',
      record: 'assist_api_usage',
    }[kind];
    const column = { knowledge: 'id', record: 'request_id', audit: 'correlation_id' }[kind] ?? 'id';
    assert.equal(await exists(s.db, table, column, expiredId), false, `${kind} expired`);
    assert.equal(await exists(s.db, table, column, keepId), true, `${kind} boundary`);
  }
  assert.equal(await exists(s.db, 'article_versions', 'article_id', `rt-del-knowledge-expired-${days.knowledge}`), false);
  assert.equal(await exists(s.db, 'article_versions', 'article_id', `rt-del-knowledge-keep-${days.knowledge}`), true);
  assert.equal(await exists(s.db, 'retention_ends', 'target_id', `rt-del-settings-expired-${days.settings}`), false);
  assert.equal(await exists(s.db, 'retention_ends', 'target_id', `rt-del-settings-keep-${days.settings}`), true);
  await checkClean(s.db);
});

test('company-specific days use a different cutoff for each kind', async (t) => {
  const nowMs = Date.now();
  const now = iso(nowMs);
  const days = {
    ticket: 31, request: 32, change: 33, knowledge: 34, asset: 35,
    settings: 36, draft: 37, user: 38, audit: 39, record: 40,
  };
  const s = await site(t, 'rt-del-custom', { retention: { days, delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-custom', mode: 'demo', retention: { days, delete: true } };
  await previousRun(s.db, nowMs);
  await seedPairs(s.db, nowMs, days);
  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  for (const kind of BUSINESS_KINDS) {
    const table = {
      ticket: 'tickets', request: 'catalog_requests', change: 'changes',
      knowledge: 'articles', asset: 'assets', settings: 'reply_templates',
      draft: 'article_drafts', user: 'agent_absences', audit: 'access_events',
      record: 'assist_api_usage',
    }[kind];
    const column = { knowledge: 'id', record: 'request_id', audit: 'correlation_id' }[kind] ?? 'id';
    assert.equal(await exists(s.db, table, column, `rt-del-${kind}-expired-${days[kind]}`), false, `${kind} expired`);
    assert.equal(await exists(s.db, table, column, `rt-del-${kind}-keep-${days[kind]}`), true, `${kind} boundary`);
  }
  await checkClean(s.db);
});

test('record rows owned by their source stay with the parent and delete when the parent expires', async (t) => {
  const nowMs = Date.now();
  const nowIso = iso(nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-record-own', { retention: { delete: true } });
  const admin = await s.login('admin');
  await insertOp(s.db, iso(nowMs - 2 * DAY), 'retention.run');
  const opNow = await insertOp(s.db, nowIso);
  const monthlyAddress = (await s.db.prepare(`SELECT address FROM surf_destinations
    WHERE user_id='admin' AND channel='email'`).first()).address;
  await s.db.batch([
    // Policy versions: returned (expired) and approved in the future (live).
    s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES ('rt-edge-policy-old','EDGE-POL-OLD',1,'e','old','owner','2019-01-01',NULL,'internal','company',
       NULL,NULL,0,0,0,'p.txt','policies/rt-edge-old',1,?,'body',?,'admin','manager',?)`)
      .bind('a'.repeat(64), 'b'.repeat(64), old),
    s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES ('rt-edge-policy-old','returned','manager','',?)`).bind(old),
    s.db.prepare(`INSERT INTO policy_review_reads(user_id,version_id,seq,event_key,read_at)
      VALUES ('requester','rt-edge-policy-old',1,'',?)`).bind(old),
    s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES ('rt-edge-policy-live','EDGE-POL-LIVE',1,'e','live','owner','2090-01-01',NULL,'internal','company',
       NULL,NULL,0,0,0,'p.txt','policies/rt-edge-live',1,?,'body',?,'admin','manager',?)`)
      .bind('a'.repeat(64), 'b'.repeat(64), old),
    s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES ('rt-edge-policy-live','approved','manager','',?)`).bind(old),
    s.db.prepare(`INSERT INTO policy_review_reads(user_id,version_id,seq,event_key,read_at)
      VALUES ('requester','rt-edge-policy-live',1,'',?)`).bind(old),

    // Monthly reports and their mail records.
    s.db.prepare(`INSERT INTO report_recipients
      (user_id,active,version,updated_by,created_at,updated_at)
      VALUES ('admin',1,1,'admin',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO monthly_reports
      (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
      VALUES ('2019-01','{}',0,0,0,'admin',?,?)`).bind(old, opNow),
    s.db.prepare(`INSERT INTO report_mailings(month,user_id,address,subject,body,sent_at)
      VALUES ('2019-01','admin',?,'s','b',?)`).bind(monthlyAddress, old),
    s.db.prepare(`INSERT INTO monthly_reports
      (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
      VALUES ('2099-01','{}',0,0,0,'admin',?,?)`).bind(nowIso, await insertOp(s.db, nowIso)),
    s.db.prepare(`INSERT INTO report_mailings(month,user_id,address,subject,body,sent_at)
      VALUES ('2099-01','admin',?,'s','b',?)`).bind(monthlyAddress, old),

    // Asset contracts and expiry mail.
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rt-edge-contract-asset-old','EDGE-CONTRACT-OLD','old contract asset','service','in_stock','helpdesk',?,?)`)
      .bind(old, old),
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rt-edge-contract-asset-live','EDGE-CONTRACT-LIVE','live contract asset','service','in_stock','helpdesk',?,?)`)
      .bind(old, old),
    s.db.prepare(`INSERT INTO asset_contracts
      (id,asset_id,kind,name,contact,expires_on,version,created_at,updated_at)
      VALUES ('rt-edge-contract-old','rt-edge-contract-asset-old','warranty','old','contact','2019-01-01',1,?,?)`)
      .bind(old, old),
    s.db.prepare(`INSERT INTO asset_contracts
      (id,asset_id,kind,name,contact,expires_on,version,created_at,updated_at)
      VALUES ('rt-edge-contract-live','rt-edge-contract-asset-live','warranty','live','contact','2090-01-01',1,?,?)`)
      .bind(old, old),
    s.db.prepare(`INSERT INTO surf_expiry_mail
      (contract_id,version,recipient,group_id,address,expires_on,event_id,sent_at,subject,body)
      VALUES ('rt-edge-contract-old',1,'admin','helpdesk','old@example.test','2019-01-01',?,?,'s','b')`)
      .bind(opNow, old),
    s.db.prepare(`INSERT INTO surf_expiry_mail
      (contract_id,version,recipient,group_id,address,expires_on,event_id,sent_at,subject,body)
      VALUES ('rt-edge-contract-live',1,'admin','helpdesk','live@example.test','2090-01-01',?,?,'s','b')`)
      .bind(opNow, old),

    // Asset review campaigns and their mail records.
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rt-edge-count-asset','EDGE-COUNT-ASSET','count asset','device','in_stock','helpdesk',?,?)`)
      .bind(old, old),
    s.db.prepare(`INSERT INTO surf_counts(id,title,opened,created_by,closed,closed_by)
      VALUES ('rt-edge-count-old','old campaign',?,?,?,?)`).bind(old, opNow, old, opNow),
    s.db.prepare(`INSERT INTO surf_counts(id,title,opened,created_by,closed,closed_by)
      VALUES ('rt-edge-count-live','live campaign',?,?,?,?)`).bind(old, opNow, nowIso, opNow),
    s.db.prepare(`INSERT INTO surf_count_items
      (campaign,asset,baseline,expected,status,note,revision,last_event)
      VALUES ('rt-edge-count-old','rt-edge-count-asset','{}','{}','waiting','',1,?)`).bind(opNow),
    s.db.prepare(`INSERT INTO surf_count_items
      (campaign,asset,baseline,expected,status,note,revision,last_event)
      VALUES ('rt-edge-count-live','rt-edge-count-asset','{}','{}','waiting','',1,?)`).bind(opNow),
    s.db.prepare(`INSERT INTO surf_count_mail
      (campaign,asset,revision,recipient,address,kind,subject,body,sent,event_id)
      VALUES ('rt-edge-count-old','rt-edge-count-asset',1,'admin','old@example.test','request','s','b',?,?)`)
      .bind(old, opNow),
    s.db.prepare(`INSERT INTO surf_count_mail
      (campaign,asset,revision,recipient,address,kind,subject,body,sent,event_id)
      VALUES ('rt-edge-count-live','rt-edge-count-asset',1,'admin','live@example.test','request','s','b',?,?)`)
      .bind(old, opNow),
  ]);
  const result = await s.call('retention/scan', admin, {});
  assert.equal(result.status, 200, await result.clone().text());
  const body = await result.json();
  assert.equal(body.deletion.state, 'ran');
  assert.equal(body.deletion.failed, 0, JSON.stringify(body.deletion));
  for (const [table, column, values] of [
    ['policy_versions', 'id', ['rt-edge-policy-old', 'rt-edge-policy-live']],
    ['policy_review_reads', 'version_id', ['rt-edge-policy-old', 'rt-edge-policy-live']],
    ['monthly_reports', 'month', ['2019-01', '2099-01']],
    ['report_mailings', 'month', ['2019-01', '2099-01']],
    ['asset_contracts', 'id', ['rt-edge-contract-old', 'rt-edge-contract-live']],
    ['surf_expiry_mail', 'contract_id', ['rt-edge-contract-old', 'rt-edge-contract-live']],
    ['surf_counts', 'id', ['rt-edge-count-old', 'rt-edge-count-live']],
    ['surf_count_items', 'campaign', ['rt-edge-count-old', 'rt-edge-count-live']],
    ['surf_count_mail', 'campaign', ['rt-edge-count-old', 'rt-edge-count-live']],
  ]) {
    const [expired, live] = values;
    assert.equal(await exists(s.db, table, column, expired), false, `${table} expired`);
    assert.equal(await exists(s.db, table, column, live), true, `${table} live parent keeps row`);
  }
  await checkClean(s.db);
});

test('deletion is off, first-run only, clock-blocked until confirmed, and recovers', async (t) => {
  const base = Date.now();
  const s = await site(t, 'rt-del-clock', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const ticket = 'rt-del-clock-ticket';
  await insertTicket(s.db, {
    id: ticket, status: 'resolved',
    resolvedAt: iso(base - 4000 * DAY), updatedAt: iso(base - 4000 * DAY),
  });

  const first = await scan(target, { id: 'rt-del-clock', mode: 'demo', retention: { delete: true } }, base);
  assert.equal(first.body.deletion.state, 'first_run');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);

  const off = await scan(target, { id: 'rt-del-clock', mode: 'demo', retention: { delete: false } }, base + DAY);
  assert.equal(off.body.deletion.state, 'off');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);

  const noConfig = await scan(target, { id: 'rt-del-clock', mode: 'demo' }, base + 2 * DAY);
  assert.equal(noConfig.body.deletion.state, 'off');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);

  // A real 40-day gap records the clock stop and keeps deleting no business rows.
  const gapTime = base + 45 * DAY;
  const blocked = await scan(target, { id: 'rt-del-clock', mode: 'demo', retention: { delete: true } }, gapTime);
  assert.equal(blocked.status, 200);
  assert.equal(blocked.body.clockSkipped, true);
  assert.equal(blocked.body.deletion.state, 'clock_blocked');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);
  const state = await s.db.prepare('SELECT clock_blocked_at FROM retention_state WHERE singleton=1').first();
  assert.ok(state.clock_blocked_at);

  const nextDay = await scan(target, { id: 'rt-del-clock', mode: 'demo', retention: { delete: true } }, gapTime + DAY);
  assert.equal(nextDay.body.skipped, false);
  assert.equal(nextDay.body.clockSkipped, false);
  assert.equal(nextDay.body.deletion.state, 'clock_blocked');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);

  const wrongConfirm = await scan(target, {
    id: 'rt-del-clock', mode: 'demo', retention: { delete: true, clockConfirmed: '2000-01-01' },
  }, gapTime + 2 * DAY);
  assert.equal(wrongConfirm.body.deletion.state, 'clock_blocked');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);

  const blockedDay = new Date(gapTime + 9 * 3_600_000).toISOString().slice(0, 10);
  const confirmed = await scan(target, {
    id: 'rt-del-clock', mode: 'demo', retention: { delete: true, clockConfirmed: blockedDay },
  }, gapTime + 3 * DAY);
  assert.equal(confirmed.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), false);
  assert.equal((await s.db.prepare('SELECT clock_blocked_at FROM retention_state WHERE singleton=1').first()).clock_blocked_at, null);

  // A block recorded in the future is cleared automatically.
  const futureTicket = 'rt-del-clock-future-ticket';
  await insertTicket(s.db, {
    id: futureTicket, status: 'resolved',
    resolvedAt: iso(base - 4000 * DAY), updatedAt: iso(base - 4000 * DAY),
  });
  const futureNow = gapTime + 4 * DAY;
  await s.db.prepare('UPDATE retention_state SET clock_blocked_at=? WHERE singleton=1')
    .bind(iso(futureNow + 5 * DAY)).run();
  const auto = await scan(target, { id: 'rt-del-clock', mode: 'demo', retention: { delete: true } }, futureNow);
  assert.equal(auto.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'tickets', 'id', futureTicket), false);
  assert.equal((await s.db.prepare('SELECT clock_blocked_at FROM retention_state WHERE singleton=1').first()).clock_blocked_at, null);
  await checkClean(s.db);
});

test('R2 keys delete after commit, retry after failure, and stay while referenced', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-r2', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-r2', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const op = await insertOp(s.db, iso(nowMs));
  const insertPolicy = (id, objectKey) => s.db.batch([
    s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES (?,?,1,'e','title','owner','2019-01-01',NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
      .bind(id, 'CODE-' + id, objectKey, 'a'.repeat(64), 'body', 'b'.repeat(64), 'admin', 'manager', old),
    s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES (?,'returned','manager','',?)`).bind(id, old),
    s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES (?,?,2,'e','title','owner','2020-01-01',NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
      .bind(id + '-latest', 'CODE-' + id, objectKey + '-latest', 'a'.repeat(64), 'body2', 'b'.repeat(64), 'admin', 'manager', iso(nowMs)),
  ]);
  await insertPolicy('rt-r2-policy-ok', 'policies/rt-r2-ok');
  await insertPolicy('rt-r2-policy-fail', 'policies/rt-r2-fail');
  const ticketId = 'rt-r2-ticket';
  await insertTicket(s.db, { id: ticketId, status: 'resolved', resolvedAt: old, updatedAt: old });
  await s.db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
    VALUES ('rt-r2-attachment','ticket',?,'admin','a.txt','text/plain',1,?,'public','pending','staging/rt-r2',?)`)
    .bind(ticketId, 'c'.repeat(64), old).run();
  // A queued key still referenced by a live row must not be removed from R2.
  await s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts)
    VALUES ('approved/still-used',?,0)`).bind(iso(nowMs)).run();
  await insertTicket(s.db, { id: 'other-ticket', status: 'open', updatedAt: iso(nowMs) });
  await s.db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
    VALUES ('rt-r2-keep-attachment','ticket','other-ticket','admin','b.txt','text/plain',1,?,'public','pending','approved/still-used',?)`)
    .bind('d'.repeat(64), old).run();

  const objects = new Set(['policies/rt-r2-ok', 'policies/rt-r2-fail', 'staging/rt-r2', 'approved/still-used']);
  const failKeys = new Set(['policies/rt-r2-fail']);
  const bucket = {
    deletedKeys: [],
    async delete(key) {
      if (failKeys.has(key)) throw new Error('simulated r2 failure');
      this.deletedKeys.push(key);
      objects.delete(key);
    },
  };
  const first = await scan(target, company, nowMs, bucket);
  assert.equal(first.status, 200);
  assert.equal(first.body.deletion.state, 'ran');
  assert.ok(first.body.deletion.files.deleted >= 2);
  assert.equal(objects.has('policies/rt-r2-ok'), false);
  assert.equal(objects.has('staging/rt-r2'), false);
  assert.equal(objects.has('approved/still-used'), true);
  assert.equal(objects.has('policies/rt-r2-fail'), true);
  const failedRow = await s.db.prepare("SELECT attempts FROM retention_files WHERE object_key='policies/rt-r2-fail'").first();
  assert.equal(Number(failedRow.attempts), 1);
  assert.equal(await s.db.prepare("SELECT 1 FROM retention_files WHERE object_key='approved/still-used'").first(), null);
  assert.equal(await s.db.prepare("SELECT 1 FROM retention_files WHERE object_key='staging/rt-r2'").first(), null);
  assert.equal(first.body.deletion.files.pending, 1);

  failKeys.clear();
  const nextDay = await scan(target, company, nowMs + DAY, bucket);
  assert.equal(nextDay.body.deletion.state, 'ran');
  assert.equal(objects.has('policies/rt-r2-fail'), false);
  assert.equal(await s.db.prepare("SELECT 1 FROM retention_files WHERE object_key='approved/still-used'").first(), null);
  const failedAfter = await s.db.prepare("SELECT 1 FROM retention_files WHERE object_key='policies/rt-r2-fail'").first();
  assert.equal(failedAfter, null);
  await s.db.prepare("UPDATE tickets SET status='resolved',resolved_at=?,updated_at=? WHERE id='other-ticket'")
    .bind(old, old).run();
  const thirdDay = await scan(target, company, nowMs + 2 * DAY, bucket);
  assert.equal(thirdDay.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'attachments', 'id', 'rt-r2-keep-attachment'), false);
  assert.equal(objects.has('approved/still-used'), false);
  await checkClean(s.db);
  void op;
});

test('R2 deletion keys are read from live rows in the delete batch', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-live-key', { retention: { delete: true } });
  const session = await adminSession(s);
  const company = { id: 'rt-del-live-key', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const ticket = 'rt-del-live-key-ticket';
  await insertTicket(s.db, { id: ticket, status: 'resolved', resolvedAt: old, updatedAt: old });
  const attachment = 'rt-del-live-key-attachment';
  const staging = `quarantine/ticket/${ticket}/${attachment}`;
  await s.db.prepare(`INSERT INTO attachments
    (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
     staging_key,created_at,version)
    VALUES (?,'ticket',?,'admin','live.txt','text/plain',1,?,'public','pending',?,?,1)`)
    .bind(attachment, ticket, 'a'.repeat(64), staging, old).run();
  // The upload could not settle its reservation, so the key is queued for later.
  await s.db.prepare('INSERT INTO retention_files(object_key,queued_at,attempts) VALUES (?,?,0)')
    .bind(staging, iso(nowMs + DAY)).run();
  const real = s.db;
  let mutated = false;
  const proxy = {
    prepare(sql) {
      const raw = real.prepare(sql);
      const wrap = (bound) => ({
        sql,
        __raw: bound ?? raw,
        bind(...args) { return wrap(raw.bind(...args)); },
        first(...args) { return (bound ?? raw).first(...args); },
        all(...args) { return (bound ?? raw).all(...args); },
        run(...args) { return (bound ?? raw).run(...args); },
      });
      return wrap(null);
    },
    async batch(statements) {
      if (!mutated && statements.some((entry) => entry.sql.includes('INSERT INTO retention_files'))) {
        mutated = true;
        await real.prepare(`UPDATE attachments SET status='approved',object_key='approved/new-live-key',
          inspected_sha256=?,inspected_size=1,inspected_type='text/plain',scanner='test',inspected_at=?,promoted_at=?
          WHERE id=?`).bind('a'.repeat(64), old, old, attachment).run();
      }
      return real.batch(statements.map((entry) => entry.__raw));
    },
  };
  const result = await scan({ db: proxy, ...session }, company, nowMs);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 0);
  assert.equal(await exists(real, 'attachments', 'id', attachment), false);
  assert.equal(await exists(real, 'tickets', 'id', ticket), false);
  const queued = (await real.prepare(
    'SELECT object_key FROM retention_files ORDER BY object_key').all()).results
    .map((row) => row.object_key);
  assert.ok(queued.includes('approved/new-live-key'), queued.join(','));
  assert.ok(queued.includes(staging), queued.join(','));
  assert.equal(result.body.deletion.files.pending, 2);
  const details = (await real.prepare(
    "SELECT detail FROM operations WHERE action='retention.delete'").all()).results.map((row) => JSON.parse(row.detail));
  assert.equal(details.reduce((sum, detail) => sum + Number(detail.files ?? 0), 0), 2);
  await checkClean(real);
});

test('a root that is no longer expired at commit time is kept', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-reopened', { retention: { delete: true } });
  const session = await adminSession(s);
  const company = { id: 'rt-del-reopened', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  for (const id of ['rt-reopen-a', 'rt-reopen-b']) {
    await insertTicket(s.db, { id, status: 'resolved', resolvedAt: old, updatedAt: old });
  }
  const real = s.db;
  let reopened = false;
  const wrap = (sql, bound) => ({
    sql, __raw: bound,
    bind: (...args) => wrap(sql, bound.bind(...args)),
    first: (...args) => bound.first(...args), all: (...args) => bound.all(...args), run: (...args) => bound.run(...args),
  });
  const db = {
    prepare: (sql) => wrap(sql, real.prepare(sql)),
    async batch(statements) {
      if (!reopened && statements.some((entry) => entry.sql.includes('INSERT INTO retention_expired'))) {
        reopened = true;
        // Only the date changes: a new status would also add rows that stop the deletion.
        await real.prepare("UPDATE tickets SET resolved_at=? WHERE id='rt-reopen-a'").bind(iso(nowMs)).run();
      }
      return real.batch(statements.map((entry) => entry.__raw));
    },
  };
  await scan({ db, ...session }, company, nowMs);
  assert.equal(reopened, true);
  assert.equal(await exists(real, 'tickets', 'id', 'rt-reopen-a'), true);
  assert.equal(await exists(real, 'tickets', 'id', 'rt-reopen-b'), false);
  await checkClean(real);
});

test('a reserved key of a running upload is neither deleted nor counted until a day has passed', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-reserved', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-reserved', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  await s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts) VALUES ('quarantine/running',?,0)`)
    .bind(iso(nowMs + DAY / 2)).run();
  const deleted = [];
  const bucket = { async delete(key) { deleted.push(key); } };
  const first = await scan(target, company, nowMs, bucket);
  assert.deepEqual(deleted, []);
  assert.equal(first.body.deletion.files.pending, 0);
  await scan(target, company, nowMs + DAY, bucket);
  assert.deepEqual(deleted, ['quarantine/running']);
});

test('files of failed uploads are removed even where deletion is turned off', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-off-files');
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-off-files', mode: 'demo', retention: { delete: false } };
  await previousRun(s.db, nowMs);
  await s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts) VALUES ('quarantine/left',?,0)`)
    .bind(iso(nowMs - 1)).run();
  const deleted = [];
  const result = await scan(target, company, nowMs, { async delete(key) { deleted.push(key); } });
  assert.equal(result.body.deletion.state, 'off');
  assert.deepEqual(result.body.deletion.files, { deleted: 1, pending: 0 });
  assert.deepEqual(deleted, ['quarantine/left']);
});

test('audit operations remain while referenced and are removed after the referrer', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-audit', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-audit', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const t1 = await insertTicket(s.db, { id: 'rt-del-audit-t1', status: 'open', resolvedAt: null, updatedAt: iso(nowMs) });
  const t2 = await insertTicket(s.db, { id: 'rt-del-audit-t2', status: 'open', resolvedAt: null, updatedAt: iso(nowMs) });
  const old = iso(nowMs - 4000 * DAY);
  const opRef = await insertOp(s.db, old);
  await s.db.prepare(`INSERT INTO ticket_merges
    (source_ticket_id,source_number,target_ticket_id,target_number,reason,merged_by,merged_at,event_id)
    VALUES (?,?,?,?,?,?,?,?)`).bind(t1, 1, t2, 2, '', 'admin', old, opRef).run();

  const first = await scan(target, company, nowMs);
  assert.equal(first.body.deletion.state, 'ran');
  assert.ok(await exists(s.db, 'operations', 'event_id', opRef));

  await s.db.batch([
    s.db.prepare("UPDATE tickets SET status='resolved',resolved_at=?,updated_at=? WHERE id IN (?,?)")
      .bind(old, old, t1, t2),
  ]);
  const second = await scan(target, company, nowMs + DAY);
  assert.equal(second.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'tickets', 'id', t1), false);
  assert.equal(await exists(s.db, 'tickets', 'id', t2), false);
  assert.ok(await exists(s.db, 'operations', 'event_id', opRef));
  const third = await scan(target, company, nowMs + 2 * DAY);
  assert.equal(third.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'operations', 'event_id', opRef), false);
  await checkClean(s.db);
});

test('unresolved tickets hold, reopening stays count-only, and a change after planning rolls back', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-reopen', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-reopen', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const parent = await insertTicket(s.db, { id: 'rt-del-parent', status: 'resolved', resolvedAt: old, updatedAt: old });
  const childOpen = await insertTicket(s.db, {
    id: 'rt-del-child-open', status: 'open', resolvedAt: null, updatedAt: old, parent,
  });
  const reopened = await insertTicket(s.db, { id: 'rt-del-reopened', status: 'resolved', resolvedAt: old, updatedAt: old });
  await s.db.prepare("UPDATE tickets SET status='open',resolved_at=NULL WHERE id=?").bind(reopened).run();

  const first = await scan(target, company, nowMs);
  assert.equal(first.status, 200);
  assert.equal(await exists(s.db, 'tickets', 'id', parent), true);
  assert.equal(await exists(s.db, 'tickets', 'id', childOpen), true);
  assert.equal(await exists(s.db, 'tickets', 'id', reopened), true);
  assert.equal(Object.keys(first.body.deletion.deleted).length, 0);

  await s.db.batch([
    s.db.prepare("UPDATE tickets SET status='resolved',resolved_at=?,updated_at=? WHERE id=?")
      .bind(old, old, reopened),
  ]);
  const second = await scan(target, company, nowMs + DAY);
  assert.equal(second.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'tickets', 'id', reopened), false);
  assert.equal(await exists(s.db, 'tickets', 'id', parent), true);

  // Reopen after planning: the whole delete batch is rolled back.
  const raceSite = await site(t, 'rt-del-race', { retention: { delete: true } });
  const raceSession = await adminSession(raceSite);
  const raceCompany = { id: 'rt-del-race', mode: 'demo', retention: { delete: true } };
  await previousRun(raceSite.db, nowMs);
  const raceTicket = 'rt-del-race-ticket';
  await insertTicket(raceSite.db, { id: raceTicket, status: 'resolved', resolvedAt: old, updatedAt: old });
  await raceSite.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES ('rt-del-race-reply',?,'agent','public','body',?)`).bind(raceTicket, old).run();
  const real = raceSite.db;
  let mutated = false;
  const proxy = {
    prepare(sql) {
      const raw = real.prepare(sql);
      const wrap = (bound) => ({
        sql,
        __raw: bound ?? raw,
        bind(...args) { return wrap(raw.bind(...args)); },
        first(...args) { return (bound ?? raw).first(...args); },
        all(...args) { return (bound ?? raw).all(...args); },
        run(...args) { return (bound ?? raw).run(...args); },
      });
      return wrap(null);
    },
    async batch(statements) {
      if (!mutated && statements.some((entry) => entry.sql.includes('INSERT INTO retention_expired'))) {
        mutated = true;
        await real.prepare("UPDATE tickets SET status='open',resolved_at=NULL WHERE id=?")
          .bind(raceTicket).run();
      }
      return real.batch(statements.map((entry) => entry.__raw));
    },
  };
  const raced = await scan({ db: proxy, ...raceSession }, raceCompany, nowMs);
  assert.equal(raced.status, 200);
  assert.equal(raced.body.deletion.state, 'ran');
  assert.equal(raced.body.deletion.failed, 1);
  assert.equal(raced.body.deletion.deleted.ticket, undefined);
  assert.equal(await exists(real, 'tickets', 'id', raceTicket), true);
  assert.equal(await exists(real, 'replies', 'id', 'rt-del-race-reply'), true);
  assert.equal(await real.prepare("SELECT 1 FROM operations WHERE action='retention.delete'").first(), null);
  assert.equal(Number((await real.prepare('SELECT count(*) AS n FROM retention_expired').first()).n), 0);
  assert.equal(Number((await real.prepare('SELECT count(*) AS n FROM retention_checks').first()).n), 0);
  assert.ok((await real.prepare('SELECT last_failed_at FROM retention_state WHERE singleton=1').first()).last_failed_at);
});

test('failed batches split by group, skip only the failing group and keep the 200 response', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-split', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-split', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const ids = ['rt-del-split-a', 'rt-del-split-m', 'rt-del-split-z'];
  for (const id of ids) await insertTicket(s.db, { id, status: 'resolved', resolvedAt: old, updatedAt: old });
  await s.db.prepare(`CREATE TRIGGER rt_del_fail BEFORE DELETE ON tickets
    WHEN OLD.id='rt-del-split-m'
    BEGIN SELECT RAISE(ABORT,'retention test failure'); END`).run();
  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(result.body.deletion.failed, 1);
  assert.equal(result.body.deletion.deleted.ticket, 2);
  assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-split-a'), false);
  assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-split-m'), true);
  assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-split-z'), false);
  const mark = () => s.db.prepare('SELECT last_deleted_at,last_failed_at FROM retention_state WHERE singleton=1').first();
  const failedMark = await mark();
  assert.ok(failedMark.last_failed_at);
  assert.ok(failedMark.last_failed_at >= failedMark.last_deleted_at);
  await checkClean(s.db);
  // The mark goes away once a whole pass finishes without a failure, even when nothing is deleted.
  await s.db.prepare('DROP TRIGGER rt_del_fail').run();
  await s.db.prepare("UPDATE tickets SET status='open',resolved_at=NULL WHERE id='rt-del-split-m'").run();
  const clean = await scan(target, company, nowMs + DAY);
  assert.equal(clean.body.deletion.state, 'ran');
  assert.equal(clean.body.deletion.failed, 0);
  assert.equal((await mark()).last_failed_at, null);
});

test('a failure mark is cleared only after both stages finished a lap that began later', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-laps', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-laps', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const generic = { kind: 'settings', endedAt: iso(0), table: 'x', id: 'x', rowKey: '1' };
  const user = { kind: 'user', endedAt: iso(0), table: 'users', id: 'x', rowKey: '1' };
  let day = 0;
  // Each run finishes both stages; the cursors say where the laps were resumed.
  const resume = async (cursor, laps, failed) => {
    await s.db.prepare('UPDATE retention_state SET scan_cursor=?,laps=?,last_failed_at=? WHERE singleton=1')
      .bind(JSON.stringify(cursor), JSON.stringify(laps), failed).run();
    const result = await scan(target, company, nowMs + day * DAY);
    day += 1;
    assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
    const row = await s.db.prepare('SELECT scan_cursor,laps,last_failed_at FROM retention_state WHERE singleton=1').first();
    return { ...row, laps: JSON.parse(row.laps) };
  };
  const [early, failed, late] = [3, 2, 1].map((n) => iso(nowMs - n * DAY));
  assert.deepEqual(await resume(generic, { generic: { began: late } }, failed),
    { scan_cursor: null, laps: { generic: { done: late }, user: { done: iso(nowMs) } }, last_failed_at: null });
  // One of the laps was already under way when the failure happened.
  assert.equal((await resume(generic, { generic: { began: early } }, failed)).last_failed_at, failed);
  assert.equal((await resume({ ...user, phase: 'users' }, { user: { began: early } }, failed)).last_failed_at, failed);
  // A lap whose start is unknown does not count, but an earlier finished one still does.
  assert.equal((await resume(generic, {}, failed)).last_failed_at, failed);
  assert.equal((await resume(generic, { generic: { done: late } }, failed)).last_failed_at, null);
  // The next run starts both from the beginning and ends on the same day.
  await s.db.prepare('UPDATE retention_state SET last_failed_at=?').bind(iso(nowMs)).run();
  await scan(target, company, nowMs + day * DAY);
  assert.equal(await s.db.prepare('SELECT last_failed_at FROM retention_state').first('last_failed_at'), null);
});

test('deletion stops when the record of earlier cutoffs is not readable', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-record', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-record', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  await s.db.prepare(`INSERT INTO ticket_labels(id,name,color,created_by,created_at)
    VALUES ('rt-record-label','rt record','#467db0','admin',?)`).bind(iso(nowMs - 4000 * DAY)).run();
  const label = () => exists(s.db, 'ticket_labels', 'id', 'rt-record-label');
  for (const [day, value] of ['', '{broken', '[]', '{"unknown":"x"}',
    '{"temporary":"2026-01-01T00:00:00.000Z"}', '{"ticket":"+012026-01-01T00:00:00.000Z"}'].entries()) {
    await s.db.prepare('UPDATE retention_state SET deleted_cutoffs=?,last_failed_at=NULL').bind(value).run();
    const run = await scan(target, company, nowMs + day * DAY);
    assert.equal(run.status, 200);
    assert.equal(run.body.deletion.failed, 1, value);
    assert.deepEqual({ ...await s.db.prepare('SELECT deleted_cutoffs,last_failed_at FROM retention_state').first() },
      { deleted_cutoffs: value, last_failed_at: iso(nowMs + day * DAY) });
    assert.equal(await label(), true);
  }
  await s.db.prepare("UPDATE retention_state SET deleted_cutoffs='{}'").run();
  await scan(target, company, nowMs + 6 * DAY);
  assert.equal(await label(), false);
});

test('a disabled contractor account stays while an older job for it is still open', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-contract', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-contract', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const item = await s.db.prepare('SELECT item_id,revision FROM catalog_revisions LIMIT 1').first();
  for (const status of ['ready', 'verified']) {
    const id = 'rt-contract-' + status;
    await s.db.batch([
      s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,kind)
        VALUES (?,'requester','t','d','account',1,1,'open','platform','admin','',?,?,'request')`).bind(id, old, old),
      s.db.prepare(`INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,ticket_id,created_at,updated_at)
        VALUES (?,?,?,'requester','manager','admin','approved',?,?,?)`).bind(id, item.item_id, item.revision, id, old, old),
      s.db.prepare(`INSERT INTO surf_contract_jobs(ticket_id,request_id,external_id,kind,status,updated_at)
        VALUES (?,?,?,'issue',?,?)`).bind(id, id, 'ext-' + status, status, old),
      s.db.prepare('INSERT INTO surf_mock_accounts(external_id,active,contractor_group,version,last_ticket) VALUES (?,0,0,2,9)')
        .bind('ext-' + status),
    ]);
  }
  await s.db.prepare("UPDATE retention_ends SET ended_at=? WHERE table_name='surf_mock_accounts'").bind(old).run();
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  assert.deepEqual((await s.db.prepare("SELECT external_id FROM surf_mock_accounts WHERE external_id LIKE 'ext-%'").all()).results,
    [{ external_id: 'ext-ready' }]);
});

test('confirmed account work stays while earlier work on the same account is waiting', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-order', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-order', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const item = await s.db.prepare('SELECT item_id,revision FROM catalog_revisions LIMIT 1').first();
  const rows = [['rt-order-done-before', 'ext-a', 'verified'], ['rt-order-waiting', 'ext-a', 'ready'],
    ['rt-order-done-after', 'ext-a', 'verified'], ['rt-order-done-other', 'ext-b', 'verified']];
  for (const [id, external, status] of rows) {
    const open = status === 'ready';
    await s.db.batch([
      s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?,'requester','t','d','account',1,1,?,'platform','admin','',?,?,?,'request')`)
        .bind(id, open ? 'open' : 'resolved', old, old, open ? null : old),
      s.db.prepare(`INSERT INTO catalog_requests
        (id,item_id,catalog_revision,requester_id,manager_id,owner_id,state,ticket_id,created_at,updated_at)
        VALUES (?,?,?,'requester','manager','admin',?,?,?,?)`)
        .bind(id, item.item_id, item.revision, 'approved', id, old, old),
      s.db.prepare(`INSERT INTO surf_contract_jobs(ticket_id,request_id,external_id,kind,status,updated_at)
        VALUES (?,?,?,'issue',?,?)`).bind(id, id, external, status, old),
    ]);
  }
  const left = async () => (await s.db.prepare(
    "SELECT ticket_id FROM surf_contract_jobs WHERE ticket_id LIKE 'rt-order-%' ORDER BY ticket_id").all())
    .results.map((row) => row.ticket_id);
  const first = await scan(target, company, nowMs);
  assert.equal(first.body.deletion.failed, 0, JSON.stringify(first.body));
  assert.deepEqual(await left(), ['rt-order-done-after', 'rt-order-waiting']);
  await s.db.prepare("DELETE FROM surf_contract_jobs WHERE ticket_id='rt-order-waiting'").run();
  await scan(target, company, nowMs + DAY);
  assert.deepEqual(await left(), []);
  await checkClean(s.db);
});

test('rows that the screens still use stay: newest handover, newest device comparison, an edited automation', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-in-use', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-in-use', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const older = iso(nowMs - 4100 * DAY);
  const user = (id) => s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active)
    VALUES (?,'urn:test',?,?,'agent',1)`).bind(id, id, id);
  await s.db.batch(['rt-left', 'rt-left-unused'].map(user));
  const handover = (from, to, at) => s.db.prepare(
    'INSERT INTO catalog_user_handovers(old_user_id,successor_id,occurred_at) VALUES (?,?,?)').bind(from, to, at);
  const run = async (day, at) => s.db.prepare('INSERT INTO surf_intune_runs(day,event_id,collected) VALUES (?,?,?)')
    .bind(day, await insertOp(s.db, old), at);
  await s.db.batch([
    handover('rt-left', 'agent', older), handover('rt-left', 'admin', old),
    handover('rt-left-unused', 'admin', old),
    s.db.prepare(`INSERT INTO surf_df_drafts(id,version,draft,published,enabled) VALUES
      ('rt-df-idle',1,'{"a":1}',0,0),('rt-df-edited',1,'{"a":1}',0,0)`),
    s.db.prepare("UPDATE retention_ends SET ended_at=? WHERE table_name='surf_df_drafts'").bind(old),
    s.db.prepare(`UPDATE surf_df_drafts SET draft='{"a":2}' WHERE id='rt-df-edited'`),
    // The published route still names the person who left.
    s.db.prepare(`INSERT INTO catalog_revisions
      (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision,workflow_json,created_at)
      SELECT item_id,revision+100,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision,
        '{"steps":[{"kind":"fixed","approver_id":"rt-left"}]}','2013-01-01T00:00:00.000Z'
      FROM catalog_revisions LIMIT 1`),
    await run('2013-01-01', older), await run('2014-01-01', old),
  ]);
  const result = await scan(target, company, nowMs);
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
  assert.deepEqual((await s.db.prepare('SELECT old_user_id,successor_id FROM catalog_user_handovers').all()).results,
    [{ old_user_id: 'rt-left', successor_id: 'admin' }]);
  assert.deepEqual((await s.db.prepare("SELECT day FROM surf_intune_runs WHERE day<'2020'").all()).results,
    [{ day: '2014-01-01' }]);
  assert.deepEqual((await s.db.prepare("SELECT id FROM surf_df_drafts WHERE id LIKE 'rt-df-%'").all()).results,
    [{ id: 'rt-df-edited' }]);
  await checkClean(s.db);
});

test('the update counts an unpublished automation from its last save before the update', async (t) => {
  const s = await site(t, 'rt-del-df-update', {});
  const [old, saved] = [iso(Date.now() - 4000 * DAY), iso(Date.now() - DAY)];
  const sql = await readFile(new URL('../local/retention-delete.sql', import.meta.url), 'utf8');
  await s.db.batch([
    s.db.prepare(`INSERT INTO surf_df_drafts(id,version,draft,published,enabled) VALUES
      ('rt-df-saved',2,'{}',0,0),('rt-df-untouched',1,'{}',0,0)`),
    s.db.prepare("UPDATE retention_ends SET ended_at=? WHERE table_name='surf_df_drafts'").bind(old),
    s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-df-op','admin','rt-df-op','draflow.save','rt-df-saved','h','{}','c',?)`).bind(saved),
    s.db.prepare(/^UPDATE retention_ends[\s\S]*?;$/m.exec(sql)[0]),
  ]);
  assert.deepEqual((await s.db.prepare(`SELECT target_id,ended_at FROM retention_ends
    WHERE table_name='surf_df_drafts' AND target_id LIKE 'rt-df-%' ORDER BY target_id`).all()).results,
  [{ target_id: 'rt-df-saved', ended_at: saved }, { target_id: 'rt-df-untouched', ended_at: old }]);
});

test('temporary rows expired for a week all go on the same day', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-overdue', {});
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-overdue', mode: 'demo' };
  await previousRun(s.db, nowMs);
  const fill = (prefix, at, n) => s.db.prepare(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM i WHERE n<?)
    INSERT INTO surf_scim_requests(id,occurred_at) SELECT ?||n,? FROM i`).bind(n, prefix, at).run();
  await fill('rt-a-recent-', nowMs - DAY, 600);
  await fill('rt-b-overdue-', nowMs - 8 * DAY, 1200);
  const count = async (prefix) => Number(await s.db.prepare(
    'SELECT count(*) n FROM surf_scim_requests WHERE id LIKE ?').bind(prefix + '%').first('n'));
  const run = await scan(target, company, nowMs);
  assert.equal(await count('rt-b-overdue-'), 0);
  assert.equal(await count('rt-a-recent-'), 100);
  assert.equal(run.body.counts.temporary.deleted, 1700);
  const report = await (await s.call('governance/retention', await s.login('admin'))).json();
  assert.equal(report.latest_deleted_count, 1700);
  assert.equal(report.policies.find((policy) => policy.id === 'temporary').deleted_count, 1700);
});

test('a request cancelled before it got a manager is deleted with its rows', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-unrouted', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-unrouted', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const item = await s.db.prepare('SELECT item_id,revision FROM catalog_revisions LIMIT 1').first();
  const rows = [['rt-queue-old', 'cancelled', old], ['rt-queue-recent', 'cancelled', iso(nowMs - DAY)],
    ['rt-queue-waiting', 'routing', old]];
  for (const [id, state, at] of rows) {
    const submitted = await insertOp(s.db, old);
    const finished = state === 'cancelled' ? await insertOp(s.db, at) : null;
    await s.db.batch([
      s.db.prepare(`INSERT INTO surf_manager_queue
        (id,item_id,catalog_revision,requester_id,answers_json,state,created_at,updated_at,submit_event,finish_event)
        VALUES (?,?,?,'requester','{}',?,?,?,?,?)`)
        .bind(id, item.item_id, item.revision, state, old, at, submitted, finished),
      s.db.prepare("INSERT INTO surf_request_read_holds(request_id,requester_id,version) VALUES (?,'requester',1)").bind(id),
      s.db.prepare("INSERT INTO surf_case_links(source,external_ref,kind,target_id) VALUES ('monitor',?,'request',?)").bind(id, id),
      s.db.prepare('INSERT INTO surf_fulfillment_pins(request_id,revision) VALUES (?,1)').bind(id),
    ]);
  }
  const result = await scan(target, company, nowMs);
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
  assert.equal(result.body.deletion.deleted.request, 1);
  for (const [table, column] of [['surf_manager_queue', 'id'], ['surf_request_read_holds', 'request_id'],
    ['surf_case_links', 'target_id'], ['surf_fulfillment_pins', 'request_id']]) {
    for (const [id] of rows) assert.equal(await exists(s.db, table, column, id), id !== 'rt-queue-old', `${table} ${id}`);
  }
  await checkClean(s.db);
});

test('a work template that a waiting request is pinned to is kept', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-pinned', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-pinned', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const item = (await s.db.prepare(`SELECT f.item_id FROM fulfillment_templates f
    JOIN catalog_revisions c ON c.item_id=f.item_id ORDER BY f.item_id LIMIT 1`).first()).item_id;
  const base = (await s.db.prepare('SELECT max(revision) AS n FROM fulfillment_templates WHERE item_id=?').bind(item).first()).n;
  const revision = (await s.db.prepare('SELECT revision FROM catalog_revisions WHERE item_id=? LIMIT 1').bind(item).first()).revision;
  // Two versions that were replaced long ago, then the current one.
  for (const number of [1, 2, 3]) {
    await s.db.prepare(`INSERT INTO fulfillment_templates(item_id,revision,template_json,created_by,created_at)
      SELECT item_id,?,template_json,created_by,? FROM fulfillment_templates WHERE item_id=? AND revision=?`)
      .bind(base + number, old, item, base).run();
  }
  await s.db.batch([
    s.db.prepare(`INSERT INTO surf_manager_queue
      (id,item_id,catalog_revision,requester_id,answers_json,state,created_at,updated_at,submit_event)
      VALUES ('rt-pinned',?,?,'requester','{}','routing',?,?,?)`)
      .bind(item, revision, old, old, await insertOp(s.db, old)),
    s.db.prepare("INSERT INTO surf_fulfillment_pins(request_id,revision) VALUES ('rt-pinned',?)").bind(base + 1),
    // What was read of a waiting request stays with it.
    ...['rt-pinned', 'rt-unknown'].map((id) => s.db.prepare(`INSERT INTO inbox_reads
      (user_id,target_type,target_id,target_version,event_key,read_at)
      VALUES ('manager','catalog_request',?,1,'',?)`).bind(id, old)),
  ]);
  const result = await scan(target, company, nowMs);
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
  const left = (await s.db.prepare('SELECT revision FROM fulfillment_templates WHERE item_id=? AND revision>? ORDER BY revision')
    .bind(item, base).all()).results.map((row) => row.revision);
  assert.deepEqual(left, [base + 1, base + 3]);
  assert.deepEqual((await s.db.prepare("SELECT target_id FROM inbox_reads WHERE target_id LIKE 'rt-%'").all()).results,
    [{ target_id: 'rt-pinned' }]);
  await checkClean(s.db);
});

test('received messages without a ticket are deleted, and a chat question goes with its outcome', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-inbound', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-inbound', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const recent = iso(nowMs - DAY);
  await insertTicket(s.db, { id: 'rt-in-open', status: 'open', resolvedAt: null, updatedAt: old });
  await insertTicket(s.db, { id: 'rt-in-ended', status: 'resolved', resolvedAt: old, updatedAt: old });
  await s.db.prepare(`INSERT OR IGNORE INTO integration_connections
    (source,kind,display_name,mode,status,capabilities,note,version,updated_at)
    VALUES ('slack','chat','Slack','local_mock','available','[]','',1,?)`).bind(old).run();
  const add = (id, status, at, { kind = 'message', replyTo = null, ticket = null } = {}) =>
    s.db.prepare(`INSERT INTO integration_inbound_messages
      (id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,request_hash,ticket_id,
       status,reason,created_at,kind)
      VALUES (?,'slack',?,?,?,'U1','requester','','text','h',?,?,'',?,?)`)
      .bind(id, id, id, replyTo, ticket, status, at, kind).run();
  await add('rejected-old', 'rejected', old);
  await add('rejected-recent', 'rejected', recent);
  await add('unanswered-old', 'suggested', old);
  await add('unanswered-recent', 'suggested', recent);
  for (const [name, status, at, ticket] of [['open', 'ticket_created', old, 'rt-in-open'],
    ['ended', 'ticket_created', old, 'rt-in-ended'], ['solved', 'deflected', old, null],
    ['solved-later', 'deflected', recent, null]]) {
    await add('ask-' + name, 'suggested', old);
    await add('done-' + name, status, at, { kind: 'action', replyTo: 'ask-' + name, ticket });
  }
  const result = await scan(target, company, nowMs);
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body));
  const left = (await s.db.prepare('SELECT id FROM integration_inbound_messages ORDER BY id').all()).results.map((row) => row.id);
  assert.deepEqual(left, ['ask-open', 'ask-solved-later', 'done-open', 'done-solved-later', 'rejected-recent', 'unanswered-recent']);
  assert.equal(await exists(s.db, 'tickets', 'id', 'rt-in-ended'), false);
  await checkClean(s.db);
});

test('a retired asset stays while a move proposal waits for a decision', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-move', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-move', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  for (const [id, state] of [['rt-move-waiting', 'pending'], ['rt-move-decided', 'rejected']]) {
    const decided = state === 'pending' ? null : await insertOp(s.db, iso(nowMs));
    await s.db.batch([
      s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
        VALUES (?,?,?,'device','retired','helpdesk',?,?)`).bind(id, id.toUpperCase(), id, old, old),
      s.db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('assets',?,?)").bind(id, old),
      s.db.prepare(`INSERT INTO surf_moves(asset,before_values,proposed,created,source,state,decision,resolved)
        VALUES (?,'{}','{}',?,'test',?,?,?)`).bind(id, old, state, decided, decided && old),
    ]);
  }
  // Held, not merely stopped by the foreign key, which would count as a failure.
  const held = await scan(target, company, nowMs);
  assert.equal(held.body.deletion.failed, 0, JSON.stringify(held.body));
  assert.equal(await exists(s.db, 'assets', 'id', 'rt-move-waiting'), true);
  assert.equal(await exists(s.db, 'surf_moves', 'asset', 'rt-move-waiting'), true);
  assert.equal(await exists(s.db, 'assets', 'id', 'rt-move-decided'), false);
  await s.db.prepare("UPDATE surf_moves SET state='rejected',decision=?,resolved=? WHERE asset='rt-move-waiting'")
    .bind(await insertOp(s.db, iso(nowMs)), iso(nowMs)).run();
  await scan(target, company, nowMs + DAY);
  assert.equal(await exists(s.db, 'assets', 'id', 'rt-move-waiting'), false);
  await checkClean(s.db);
});

test('daily root limits advance the cursor past held roots to later roots', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-limits', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-limits', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const heldTime = iso(nowMs - 5000 * DAY);
  const laterTime = iso(nowMs - 4000 * DAY);
  for (const id of ['rt-del-limit-h1', 'rt-del-limit-h2', 'rt-del-limit-h3']) {
    await insertTicket(s.db, { id, status: 'resolved', resolvedAt: heldTime, updatedAt: heldTime });
    const event = await insertOp(s.db, iso(nowMs));
    await s.db.prepare(`INSERT INTO changes
      (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,title,purpose,impact,risk,
       implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      'chg-' + id, id, 'agent', 'admin', 'platform-agent', 'service-owner', event, 'draft',
      't', 'p', 'i', 'low', 'plan', 'test', 'backout', OLD, iso(nowMs + DAY), 'a'.repeat(64), OLD, iso(nowMs),
    ).run();
  }
  const later = ['rt-del-limit-l1', 'rt-del-limit-l2'];
  for (const id of later) {
    await insertTicket(s.db, { id, status: 'resolved', resolvedAt: laterTime, updatedAt: laterTime });
  }
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRoots = 2;
    limits.batchRoots = 100;
    limits.dayRows = 50000;
    const day1 = await scan(target, company, nowMs);
    assert.equal(day1.status, 200);
    assert.equal(day1.body.deletion.failed, 0);
    assert.equal(await exists(s.db, 'tickets', 'id', later[0]), true);
    assert.equal(await exists(s.db, 'tickets', 'id', later[1]), true);
    assert.ok((await s.db.prepare('SELECT scan_cursor FROM retention_state WHERE singleton=1').first()).scan_cursor);

    const day2 = await scan(target, company, nowMs + DAY);
    assert.equal(day2.body.deletion.state, 'ran');
    assert.equal(day2.body.deletion.deleted.ticket, 1);
    assert.equal(await exists(s.db, 'tickets', 'id', later[0]), false);
    assert.equal(await exists(s.db, 'tickets', 'id', later[1]), true);

    const day3 = await scan(target, company, nowMs + 2 * DAY);
    assert.equal(day3.body.deletion.deleted.ticket, 1);
    assert.equal(await exists(s.db, 'tickets', 'id', later[1]), false);
    assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-limit-h1'), true);
    assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-limit-h2'), true);
    assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-limit-h3'), true);
    assert.equal((await s.db.prepare('SELECT scan_cursor FROM retention_state WHERE singleton=1').first()).scan_cursor, null);
    await checkClean(s.db);
  } finally {
    Object.assign(limits, saved);
  }
});

test('current settings, provider approvals, articles, publications and policy versions stay', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-current', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-current', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const nowIso = iso(nowMs);
  const oldStart = nowMs - 4000 * DAY;
  const op = await insertOp(s.db, nowIso);

  await s.db.batch([
    s.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at) VALUES (100,'normal','[{"id":"x"}]',NULL,?)`).bind(iso(oldStart)),
    s.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at) VALUES (101,'normal','[{"id":"y"}]',NULL,?)`).bind(iso(oldStart + DAY)),
    s.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at) VALUES (102,'normal',NULL,NULL,?)`).bind(iso(oldStart + 2 * DAY)),
    s.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,event_id,created_at) VALUES (100,'off','[]',NULL,?)`).bind(iso(oldStart)),
    s.db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,event_id,created_at) VALUES (101,'off','[]',NULL,?)`).bind(iso(oldStart + DAY)),
    s.db.prepare(`INSERT INTO automation_revisions(revision,rules,checksum,published_by,published_at,event_id)
      VALUES (100,'[]','c1','admin',?,?)`).bind(iso(oldStart), 'rev-event-100'),
    s.db.prepare(`INSERT INTO automation_revisions(revision,rules,checksum,published_by,published_at,event_id)
      VALUES (101,'[]','c2','admin',?,?)`).bind(iso(oldStart + DAY), 'rev-event-101'),
  ]);
  await s.db.prepare(`INSERT INTO automation_state(id,current_revision,version,updated_at)
    VALUES (1,101,1,?) ON CONFLICT(id) DO UPDATE SET current_revision=101, updated_at=excluded.updated_at`)
    .bind(nowIso).run();
  await s.db.prepare(`INSERT OR IGNORE INTO automation_draft(id,rules,base_revision,version,updated_at)
    VALUES (1,'[]',0,1,?)`).bind(nowIso).run();
  for (const [version, provider, createdAt] of [
    [100, 'openai', oldStart], [101, 'openai', oldStart + DAY], [102, 'opencode-go', oldStart + DAY],
  ]) {
    const event = await insertOp(s.db, nowIso);
    await s.db.prepare(`INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at) VALUES (?,?,?,?,?,?,?)`)
      .bind(version, provider, 'https://example.test', 'model', '{}', event, iso(createdAt)).run();
  }
  await s.db.prepare(`INSERT INTO surf_df_drafts(id,version,draft,published,enabled)
    VALUES ('rt-df-draft',1,'{}',2,0)`).run();
  await s.db.prepare(`INSERT INTO surf_df_publications
    (id,revision,definition,publisher,authz_version,restored_from,operation)
    VALUES ('rt-df-draft',1,'{}','admin',1,NULL,?),('rt-df-draft',2,'{}','admin',1,NULL,?)`)
    .bind(op, op).run();
  await s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('surf_df_publications','rt-df-draft:1',?)`).bind(iso(oldStart)).run();

  const eventA = await insertOp(s.db, nowIso);
  await s.db.batch([
    s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,NULL)').bind('rt-art-u'),
    s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,3,2)').bind('rt-art-a'),
    ...[1, 2].map((version) => s.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES ('rt-art-u',?,'a','c','b','company',NULL,'admin',?)`).bind(version, iso(oldStart))),
    ...[1, 2, 3].map((version) => s.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES ('rt-art-a',?,'a','c','b','company',NULL,'admin',?)`).bind(version, iso(oldStart))),
  ]);
  await s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
    VALUES ('article_versions','rt-art-a:1',?)`).bind(iso(oldStart)).run();

  const insertPolicy = (id, revision, effective) => s.db.batch([
    s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES (?,?,?,'e','title','owner',?,NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
      .bind(id, 'RT-POL-DEL', revision, effective, 'policies/' + id, 'a'.repeat(64), 'body', 'b'.repeat(64),
        'admin', 'manager', iso(oldStart)),
    s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES (?,'approved','manager','',?)`).bind(id, iso(oldStart)),
  ]);
  await insertPolicy('rt-del-pv1', 1, '2019-01-01');
  await insertPolicy('rt-del-pv2', 2, '2020-01-01');

  const bucket = {
    objects: new Set(['policies/rt-del-pv1', 'policies/rt-del-pv2']),
    deleted: [],
    async delete(key) { this.deleted.push(key); this.objects.delete(key); },
  };
  const result = await scan(target, company, nowMs, bucket);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'assist_modes', 'version', 100), false);
  assert.equal(await exists(s.db, 'assist_modes', 'version', 101), true);
  assert.equal(await exists(s.db, 'assist_modes', 'version', 102), true);
  assert.equal(await exists(s.db, 'assist_reply_policies', 'version', 100), false);
  assert.equal(await exists(s.db, 'assist_reply_policies', 'version', 101), true);
  assert.equal(await exists(s.db, 'automation_revisions', 'revision', 100), false);
  assert.equal(await exists(s.db, 'automation_revisions', 'revision', 101), true);
  assert.equal(await exists(s.db, 'assist_external_approvals', 'version', 100), false);
  assert.equal(await exists(s.db, 'assist_external_approvals', 'version', 101), true);
  assert.equal(await exists(s.db, 'assist_external_approvals', 'version', 102), true);
  assert.equal(await exists(s.db, 'surf_df_publications', 'id', 'rt-df-draft'), true);
  assert.equal(Number((await s.db.prepare("SELECT count(*) AS n FROM surf_df_publications WHERE id='rt-df-draft'").first()).n), 1);
  assert.equal(await exists(s.db, 'articles', 'id', 'rt-art-u'), false);
  assert.equal(Number((await s.db.prepare("SELECT count(*) AS n FROM article_versions WHERE article_id='rt-art-u'").first()).n), 0);
  assert.equal(await exists(s.db, 'articles', 'id', 'rt-art-a'), true);
  assert.equal(await exists(s.db, 'article_versions', 'article_id', 'rt-art-a'), true);
  assert.equal(Number((await s.db.prepare("SELECT count(*) AS n FROM article_versions WHERE article_id='rt-art-a'").first()).n), 2);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-del-pv1'), false);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-del-pv2'), true);
  assert.equal(bucket.objects.has('policies/rt-del-pv1'), false);
  assert.equal(bucket.objects.has('policies/rt-del-pv2'), true);
  void eventA;
  await checkClean(s.db);
});

test('active loans and unreturned substitutes hold their parent while terminal ones delete', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-loans', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-loans', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const oldTime = iso(nowMs - 4000 * DAY);
  const nowIso = iso(nowMs);
  const cat = await s.db.prepare('SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  const permanent = await insertTicket(s.db, { id: 'rt-loan-permanent', status: 'open', updatedAt: nowIso });

  const makeLoan = async (suffix, state, assetId = null) => {
    const ticketId = `rt-loan-ticket-${suffix}`;
    const requestId = `rt-loan-request-${suffix}`;
    await insertTicket(s.db, { id: ticketId, status: 'resolved', resolvedAt: oldTime, updatedAt: oldTime });
    await s.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      requestId, cat.item_id, cat.revision, 'requester', 'manager', 'service-owner', 1, 1, 'approved', ticketId, oldTime, oldTime,
    ).run();
    await s.db.prepare(`INSERT INTO ticket_tasks
      (ticket_id,parent_ticket_id,request_id,template_item_id,template_revision,task_key,position,title,due_on,
       check_kind,subject_user_id,created_at)
      VALUES (?,?,?,?,?,?,0,'task','2027-01-01','none',NULL,?)`).bind(
      ticketId, permanent, requestId, 'onboarding', 1, 'task-' + suffix, oldTime,
    ).run();
    const event = await insertOp(s.db, nowIso);
    await s.db.prepare(`INSERT INTO surf_loans
      (parent,request_id,kind,task,method,asset_id,state,version,last_event,updated_at)
      VALUES (?,?,?,?,?,?,?,1,?,?)`).bind(
      ticketId, requestId, 'pc', ticketId, '発送', assetId, state, event, oldTime,
    ).run();
    return { ticketId, requestId };
  };

  const activeAsset = 'rt-loan-active-asset';
  await s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
    VALUES (?,?,?,'device','in_use','helpdesk',?,?)`).bind(activeAsset, 'LOAN-ACTIVE', 'active', oldTime, oldTime).run();
  const active = await makeLoan('active', 'received', activeAsset);
  const terminal = await makeLoan('terminal', 'waiting');

  const assetOpen = 'rt-sub-open';
  const assetReturned = 'rt-sub-returned';
  const spareOpen = 'rt-sub-spare-open';
  const spareReturned = 'rt-sub-spare-returned';
  for (const [id, tag] of [[assetOpen, 'SUB-OPEN'], [assetReturned, 'SUB-RET'], [spareOpen, 'SUB-SPARE-OPEN'], [spareReturned, 'SUB-SPARE-RET']]) {
    await s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES (?,?,?,'device','in_use','helpdesk',?,?)`).bind(id, tag, id, oldTime, oldTime).run();
  }
  for (const id of [assetOpen, assetReturned]) {
    await s.db.prepare("UPDATE assets SET status='retired' WHERE id=?").bind(id).run();
    await s.db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('assets',?,?)")
      .bind(id, oldTime).run();
  }
  const issuedOpen = await insertOp(s.db, nowIso);
  const issuedReturned = await insertOp(s.db, nowIso);
  const returnedEvent = await insertOp(s.db, nowIso);
  await s.db.batch([
    s.db.prepare(`INSERT INTO surf_substitutes(issued,original,spare,holder,returned)
      VALUES (?,?,?,?,NULL)`).bind(issuedOpen, assetOpen, spareOpen, 'requester'),
    s.db.prepare(`INSERT INTO surf_substitutes(issued,original,spare,holder,returned)
      VALUES (?,?,?,?,?)`).bind(issuedReturned, assetReturned, spareReturned, 'requester', returnedEvent),
  ]);

  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.ok(result.body.deletion.held >= 1);
  assert.equal(await exists(s.db, 'tickets', 'id', active.ticketId), true);
  assert.equal(await exists(s.db, 'catalog_requests', 'id', active.requestId), true);
  assert.equal(Number((await s.db.prepare("SELECT count(*) AS n FROM surf_loans WHERE parent=?").bind(active.ticketId).first()).n), 1);
  assert.equal(await exists(s.db, 'tickets', 'id', terminal.ticketId), false);
  assert.equal(await exists(s.db, 'catalog_requests', 'id', terminal.requestId), false);
  assert.equal(Number((await s.db.prepare("SELECT count(*) AS n FROM surf_loans WHERE parent=?").bind(terminal.ticketId).first()).n), 0);
  assert.equal(await exists(s.db, 'assets', 'id', assetOpen), true);
  assert.equal(await exists(s.db, 'surf_substitutes', 'issued', issuedOpen), true);
  assert.equal(await exists(s.db, 'assets', 'id', assetReturned), false);
  assert.equal(await exists(s.db, 'surf_substitutes', 'issued', issuedReturned), false);
  assert.equal(await exists(s.db, 'assets', 'id', spareReturned), true);
  await checkClean(s.db);
});


function insertChangeRow(db, { id, ticketId, state, createdAt, updatedAt, finishedAt = null }) {
  return insertOp(db, iso(Date.now())).then((event) => db.prepare(`INSERT INTO changes
    (id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,state,title,purpose,impact,risk,
     implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,created_at,updated_at,finished_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    id, ticketId, 'agent', 'admin', 'platform-agent', 'service-owner', event, state,
    't', 'p', 'i', 'low', 'plan', 'test', 'backout', OLD, iso(Date.now() + DAY), 'a'.repeat(64),
    createdAt, updatedAt, finishedAt,
  ).run());
}

test('a blocked ticket does not prevent its expired referrer from deleting', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-direction', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-direction', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const ticket = 'rt-del-direction-ticket';
  await insertTicket(s.db, { id: ticket, status: 'resolved', resolvedAt: old, updatedAt: old });
  const expiredChange = 'rt-del-direction-change';
  const freshChange = 'rt-del-direction-fresh';
  await insertChangeRow(s.db, {
    id: expiredChange, ticketId: ticket, state: 'completed',
    createdAt: old, updatedAt: old, finishedAt: old,
  });
  await insertChangeRow(s.db, {
    id: freshChange, ticketId: ticket, state: 'draft',
    createdAt: old, updatedAt: iso(nowMs), finishedAt: null,
  });

  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(result.body.deletion.deleted.change, 1);
  assert.equal(result.body.deletion.deleted.ticket, undefined);
  assert.ok(result.body.deletion.held >= 1);
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);
  assert.equal(await exists(s.db, 'changes', 'id', expiredChange), false);
  assert.equal(await exists(s.db, 'changes', 'id', freshChange), true);
  await checkClean(s.db);
});

test('3,000 expired tickets referencing an old settings version delete in bounded batches and the version then deletes', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-many', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-many', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const nowIso = iso(nowMs);
  await s.db.batch([
    s.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at)
      VALUES (5001,'normal',NULL,NULL,?)`).bind(old),
    s.db.prepare(`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at)
      VALUES (5002,'normal',NULL,NULL,?)`).bind(old),
  ]);
  const digits = 'WITH d(x) AS (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9))';
  const seq = 'a.x*1000+b.x*100+c.x*10+e.x';
  const suffix = `a.x||b.x||c.x||e.x`;
  await s.db.prepare(`${digits}
    INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,group_id,
      assignee_id,tags,created_at,updated_at,resolved_at,kind)
    SELECT 'many-ticket-'||${suffix},'requester','many','many','other',1,2,'resolved','helpdesk',
      'agent','',?,?,?,'incident'
    FROM d a,d b,d c,d e WHERE ${seq} < 3000`).bind(old, old, old).run();
  await s.db.prepare(`${digits}
    INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,
      correlation_id,occurred_at)
    SELECT 'many-op-'||${suffix},'admin','many-op-'||${suffix},'many.setup','test','h','{}',
      'many-corr-'||${suffix},?
    FROM d a,d b,d c,d e WHERE ${seq} < 3000`).bind(nowIso).run();
  await s.db.prepare(`${digits}
    INSERT INTO ticket_assist_runs
      (id,ticket_id,ticket_version,provider,model,consent,state,created_at,mode_version)
    SELECT 'many-op-'||${suffix},'many-ticket-'||${suffix},1,'local','m','true','ready',?,5001
    FROM d a,d b,d c,d e WHERE ${seq} < 3000`).bind(old).run();

  let body;
  for (let day = 0; day < 2; day += 1) {
    const result = await scan(target, company, nowMs + day * DAY);
    assert.equal(result.status, 200);
    body = result.body;
    const remaining = Number(await s.db.prepare(
      "SELECT count(*) AS n FROM tickets WHERE id LIKE 'many-ticket-%'").first('n'));
    const version = await s.db.prepare('SELECT 1 FROM assist_modes WHERE version=5001').first();
    if (remaining === 0 && !version) break;
  }
  assert.equal(body.deletion.state, 'ran');
  assert.equal(body.deletion.failed, 0);
  assert.equal(Number(await s.db.prepare(
    "SELECT count(*) AS n FROM tickets WHERE id LIKE 'many-ticket-%'").first('n')), 0);
  assert.equal(await s.db.prepare('SELECT 1 FROM assist_modes WHERE version=5001').first(), null);
  assert.ok(await s.db.prepare('SELECT 1 FROM assist_modes WHERE version=5002').first());
  const deletes = (await s.db.prepare(
    "SELECT detail FROM operations WHERE action='retention.delete'").all()).results;
  assert.ok(deletes.length > 1, `delete batches ${deletes.length}`);
  const parsed = deletes.map((row) => JSON.parse(row.detail));
  assert.ok(parsed.every((detail) => Number(detail.ticket ?? 0) <= 100));
  await checkClean(s.db);
});

test('referrer tracing stops for a unit over the expansion limit without holding other roots', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-expand-limit', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-expand-limit', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const startOld = iso(nowMs - 5000 * DAY);
  const nowIso = iso(nowMs);
  const ticket = 'rt-del-expand-ticket';
  await insertTicket(s.db, { id: ticket, status: 'resolved', resolvedAt: old, updatedAt: old });
  const op1 = await insertOp(s.db, nowIso);
  const op2 = await insertOp(s.db, nowIso);
  const moved1 = await insertOp(s.db, nowIso);
  const moved2 = await insertOp(s.db, nowIso);
  await s.db.batch([
    s.db.prepare(`INSERT INTO agent_absences
      (id,user_id,stand_in_id,starts_at,ends_at,reason,handover,state,created_by,created_at,updated_at,version,event_id)
      VALUES ('rt-del-abs-1','requester','agent',?,?,'',0,'active','admin',?,?,1,?)`)
      .bind(startOld, old, old, old, op1),
    s.db.prepare(`INSERT INTO agent_absences
      (id,user_id,stand_in_id,starts_at,ends_at,reason,handover,state,created_by,created_at,updated_at,version,event_id)
      VALUES ('rt-del-abs-2','requester','agent',?,?,'',0,'active','admin',?,?,1,?)`)
      .bind(startOld, old, old, old, op2),
    s.db.prepare(`INSERT INTO absence_handovers(absence_id,ticket_id,moved_at,moved_event_id)
      VALUES ('rt-del-abs-1',?,?,?)`).bind(ticket, old, moved1),
    s.db.prepare(`INSERT INTO absence_handovers(absence_id,ticket_id,moved_at,moved_event_id)
      VALUES ('rt-del-abs-2',?,?,?)`).bind(ticket, old, moved2),
  ]);
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.fetchRoots = 1;
    limits.expandRoots = 1;
    limits.expandRows = 10000;
    const first = await scan(target, company, nowMs);
    assert.equal(first.status, 200);
    assert.equal(first.body.deletion.state, 'ran');
    assert.equal(first.body.deletion.failed, 0);
    assert.equal(first.body.deletion.deleted.ticket, undefined);
    assert.ok(first.body.deletion.held >= 1);
    assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);
    assert.equal(await s.db.prepare("SELECT 1 FROM agent_absences WHERE id LIKE 'rt-del-abs-%' LIMIT 1").first(), null);
  } finally {
    Object.assign(limits, saved);
  }
  const second = await scan(target, company, nowMs + DAY);
  assert.equal(second.status, 200);
  assert.equal(second.body.deletion.deleted.ticket, 1);
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), false);
  await checkClean(s.db);
});

test('request and ticket in different retention periods stay together and delete in one batch once both expire', async (t) => {
  const nowMs = Date.now();
  const days = { ticket: 30, request: 61 };
  const s = await site(t, 'rt-del-cycle', { retention: { days, delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-cycle', mode: 'demo', retention: { days, delete: true } };
  await previousRun(s.db, nowMs);
  const ended = iso(nowMs - 35 * DAY);
  const ticket = 'rt-del-cycle-ticket';
  const requestId = 'rt-del-cycle-request';
  await insertTicket(s.db, { id: ticket, status: 'resolved', resolvedAt: ended, updatedAt: ended });
  const cat = await s.db.prepare(
    'SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  await s.db.prepare(`INSERT INTO catalog_requests
    (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,ticket_id,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
    requestId, cat.item_id, cat.revision, 'requester', 'manager', 'service-owner',
    1, 1, 'approved', ticket, ended, ended,
  ).run();

  const first = await scan(target, company, nowMs);
  assert.equal(first.status, 200);
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);
  assert.equal(await exists(s.db, 'catalog_requests', 'id', requestId), true);
  assert.equal(first.body.deletion.deleted.ticket, undefined);
  assert.equal(first.body.deletion.deleted.request, undefined);

  const second = await scan(target, company, nowMs + 30 * DAY);
  assert.equal(second.status, 200);
  assert.equal(second.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), false);
  assert.equal(await exists(s.db, 'catalog_requests', 'id', requestId), false);
  assert.ok(second.body.deletion.deleted.ticket >= 1);
  assert.equal(second.body.deletion.deleted.request, 1);
  const deletes = (await s.db.prepare(
    "SELECT detail FROM operations WHERE action='retention.delete' AND occurred_at=?")
    .bind(iso(nowMs + 30 * DAY)).all()).results;
  assert.equal(deletes.length, 1);
  const detail = JSON.parse(deletes[0].detail);
  assert.ok(Number(detail.ticket) >= 1);
  assert.equal(Number(detail.request), 1);
  await checkClean(s.db);
});

test('a failed prerequisite batch leaves dependent units undeleted in that run', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-dependency-fail', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-dependency-fail', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const ticket = 'rt-del-dependency-fail-ticket';
  const change = 'rt-del-dependency-fail-change';
  await insertTicket(s.db, { id: ticket, status: 'resolved', resolvedAt: old, updatedAt: old });
  await insertChangeRow(s.db, {
    id: change, ticketId: ticket, state: 'completed',
    createdAt: old, updatedAt: old, finishedAt: old,
  });
  await s.db.prepare(`CREATE TRIGGER rt_del_dep_fail BEFORE DELETE ON changes
    WHEN OLD.id='${change}'
    BEGIN SELECT RAISE(ABORT,'dependency failure'); END`).run();
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => { logged.push(args); };
  let result;
  try {
    result = await scan(target, company, nowMs);
  } finally {
    console.error = originalError;
  }
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(result.body.deletion.failed, 1);
  assert.ok(result.body.deletion.held >= 1);
  assert.equal(await exists(s.db, 'changes', 'id', change), true);
  assert.equal(await exists(s.db, 'tickets', 'id', ticket), true);
  assert.equal(result.body.deletion.deleted.ticket, undefined);
  assert.equal(result.body.deletion.deleted.change, undefined);
  assert.deepEqual(logged, [['{"code":"RETENTION_DELETE_FAILED"}']]);
  await checkClean(s.db);
});

test('expired users run in the dedicated stage after other kinds while held child roots remain', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-no-users', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-no-users', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const userId = 'rt-del-gone-user';
  const groupId = 'rt-del-gone-group';
  await s.db.batch([
    s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,active,version,updated_at)
      VALUES (?,'urn:surf:local','gone-user','Gone User','agent','IT',0,1,?)`).bind(userId, old),
    s.db.prepare(`INSERT INTO support_groups(id,name,active) VALUES (?,?,0)`).bind(groupId, 'Gone Group'),
    s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('users',?,?)`).bind(userId, old),
    s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('support_groups',?,?)`).bind(groupId, old),
    s.db.prepare('INSERT INTO memberships(user_id,group_id) VALUES (?,?)').bind(userId, groupId),
  ]);
  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  // The generic stage holds the group because the membership references another
  // root; the dedicated user stage then erases/deletes the user and its own
  // membership row. The group waits for the next scan.
  assert.equal(await exists(s.db, 'users', 'id', userId), false);
  assert.equal(await exists(s.db, 'memberships', 'user_id', userId), false);
  assert.equal(await exists(s.db, 'support_groups', 'id', groupId), true);
  assert.ok(result.body.deletion.held >= 1);
  assert.equal(result.body.deletion.deleted.erasedUsers, 1);
  assert.equal(result.body.deletion.deleted.erasedUserRows, 1);
  assert.equal(result.body.deletion.deleted.user, undefined);
  const next = await scan(target, company, nowMs + DAY);
  assert.equal(next.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'support_groups', 'id', groupId), false);
  await checkClean(s.db);
});

test('a non-foreign-key attachment added after planning rolls back the deletion batch', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-nonfk-race', { retention: { delete: true } });
  const session = await adminSession(s);
  const company = { id: 'rt-del-nonfk-race', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const ticket = 'rt-del-nonfk-race-ticket';
  await insertTicket(s.db, { id: ticket, status: 'resolved', resolvedAt: old, updatedAt: old });
  const real = s.db;
  let added = false;
  const proxy = {
    prepare(sql) {
      const raw = real.prepare(sql);
      const wrap = (bound) => ({
        sql,
        __raw: bound ?? raw,
        bind(...args) { return wrap(raw.bind(...args)); },
        first(...args) { return (bound ?? raw).first(...args); },
        all(...args) { return (bound ?? raw).all(...args); },
        run(...args) { return (bound ?? raw).run(...args); },
      });
      return wrap(null);
    },
    async batch(statements) {
      if (!added && statements.some((entry) => entry.sql.includes('INSERT INTO retention_expired'))) {
        added = true;
        await real.prepare(`INSERT INTO attachments
          (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
          VALUES ('rt-del-nonfk-race-attachment','ticket',?,'admin','late.txt','text/plain',1,?,'public','pending','late/rt-del',?)`)
          .bind(ticket, 'e'.repeat(64), old).run();
      }
      return real.batch(statements.map((entry) => entry.__raw));
    },
  };
  const previous = console.error;
  console.error = () => {};
  let result;
  try {
    result = await scan({ db: proxy, ...session }, company, nowMs);
  } finally {
    console.error = previous;
  }
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(result.body.deletion.failed, 1);
  assert.equal(await exists(real, 'tickets', 'id', ticket), true);
  assert.equal(await exists(real, 'attachments', 'id', 'rt-del-nonfk-race-attachment'), true);
  assert.equal(result.body.deletion.deleted.ticket, undefined);
  assert.equal(Number((await real.prepare('SELECT count(*) AS n FROM retention_expired').first()).n), 0);
  assert.equal(Number((await real.prepare('SELECT count(*) AS n FROM retention_checks').first()).n), 0);
  await checkClean(real);
});

test('policy versions delete the last version and original only when every version is expired', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-policy-last', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-policy-last', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  await insertOp(s.db, iso(nowMs));
  const old = iso(nowMs - 4000 * DAY);
  const insertPolicy = (id, code, revision, effective, expires, objectKey, createdAt) => s.db.prepare(`INSERT INTO policy_versions
    (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
     allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
     reviewer_id,created_at)
    VALUES (?,?,?,'e','title','owner',?,?,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
    .bind(id, code, revision, effective, expires, objectKey, 'a'.repeat(64), 'body', 'b'.repeat(64),
      'admin', 'manager', createdAt).run();
  const decide = (id, outcome, when) => s.db.prepare(
    `INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
     VALUES (?,?,'manager','',?)`).bind(id, outcome, when).run();
  // All versions of ALL-EXPIRED are expired, so the latest version and original go too.
  await insertPolicy('rt-pl-all-1', 'ALL-EXPIRED', 1, '2019-01-01', null, 'policies/rt-pl-all-1', old);
  await decide('rt-pl-all-1', 'returned', old);
  await insertPolicy('rt-pl-all-2', 'ALL-EXPIRED', 2, '2019-01-01', null, 'policies/rt-pl-all-2', old);
  await decide('rt-pl-all-2', 'returned', old);
  // PARTIAL has an older unexpired version, so its latest expired version stays.
  await insertPolicy('rt-pl-partial-1', 'PARTIAL', 1, '2019-01-01', '2099-01-01', 'policies/rt-pl-partial-1', old);
  await decide('rt-pl-partial-1', 'approved', old);
  await insertPolicy('rt-pl-partial-2', 'PARTIAL', 2, '2019-01-01', null, 'policies/rt-pl-partial-2', old);
  await decide('rt-pl-partial-2', 'returned', old);

  const objects = new Set([
    'policies/rt-pl-all-1', 'policies/rt-pl-all-2',
    'policies/rt-pl-partial-1', 'policies/rt-pl-partial-2',
  ]);
  const bucket = {
    async delete(key) { objects.delete(key); },
  };
  const result = await scan(target, company, nowMs, bucket);
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-pl-all-1'), false);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-pl-all-2'), false);
  assert.equal(objects.has('policies/rt-pl-all-1'), false);
  assert.equal(objects.has('policies/rt-pl-all-2'), false);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-pl-partial-2'), true);
  assert.equal(objects.has('policies/rt-pl-partial-2'), true);
  await checkClean(s.db);
});

test('R2 queue removes referenced keys and prefers never-attempted keys over old failures', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-r2-order', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-r2-order', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const nowIso = iso(nowMs);
  const old = iso(nowMs - 4000 * DAY);
  await s.db.batch([
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/old-failure',?,1,?)`).bind(iso(nowMs - 10 * DAY), nowIso),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/new-never',?,0,NULL)`).bind(nowIso),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/referenced',?,0,NULL)`).bind(nowIso),
    s.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,staging_key,created_at)
      VALUES ('rt-del-r2-ref','ticket','missing-ticket','admin','ref.txt','text/plain',1,?,'public','pending','r2/referenced',?)`)
      .bind('f'.repeat(64), old),
  ]);
  const objects = new Set(['r2/old-failure', 'r2/new-never', 'r2/referenced']);
  const deletedKeys = [];
  const bucket = {
    async delete(key) {
      if (key === 'r2/old-failure') throw new Error('fail old');
      deletedKeys.push(key);
      objects.delete(key);
    },
  };
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.r2Files = 1;
    const first = await scan(target, company, nowMs, bucket);
    assert.equal(first.status, 200);
    assert.deepEqual(deletedKeys, ['r2/new-never']);
    assert.equal(first.body.deletion.files.deleted, 1);
    assert.equal(objects.has('r2/new-never'), false);
    assert.equal(objects.has('r2/old-failure'), true);
    assert.equal(objects.has('r2/referenced'), true);
    const failRow = await s.db.prepare(
      "SELECT attempts FROM retention_files WHERE object_key='r2/old-failure'").first();
    assert.equal(Number(failRow.attempts), 1);
  } finally {
    Object.assign(limits, saved);
  }
  const second = await scan(target, company, nowMs + DAY, bucket);
  assert.equal(second.status, 200);
  assert.equal(await s.db.prepare(
    "SELECT 1 FROM retention_files WHERE object_key='r2/referenced'").first(), null);
  assert.equal(objects.has('r2/referenced'), true);
  const failRow = await s.db.prepare(
    "SELECT attempts,last_attempt_at FROM retention_files WHERE object_key='r2/old-failure'").first();
  assert.equal(Number(failRow.attempts), 2);
  assert.equal(failRow.last_attempt_at, iso(nowMs + DAY));
  assert.equal(objects.has('r2/old-failure'), true);
});

test('a failed R2 key is retried before newer keys beyond the per-scan limit', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-r2-retry-order', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-r2-retry-order', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  await s.db.batch([
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/zz-failed',?,1,?)`).bind(iso(nowMs - 10 * DAY), iso(nowMs - DAY)),
    ...[1, 2, 3, 4].map((index) => s.db.prepare(`INSERT INTO retention_files
      (object_key,queued_at,attempts,last_attempt_at) VALUES (?,?,0,NULL)`)
      .bind('r2/new-' + index, iso(nowMs))),
  ]);
  const deleted = [];
  const bucket = {
    async delete(key) {
      if (key === 'r2/zz-failed') throw new Error('still failing');
      deleted.push(key);
    },
  };
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.r2Files = 2;
    const result = await scan(target, company, nowMs, bucket);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.deletion.state, 'ran');
  } finally {
    Object.assign(limits, saved);
  }
  const failed = await s.db.prepare(`SELECT attempts,last_attempt_at FROM retention_files
    WHERE object_key='r2/zz-failed'`).first();
  assert.equal(Number(failed.attempts), 2);
  assert.equal(failed.last_attempt_at, iso(nowMs));
  assert.deepEqual(deleted, ['r2/new-1']);
  await checkClean(s.db);
});

test('a file whose reference check fails does not hold back the files after it', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-r2-isolated', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-r2-isolated', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  await s.db.batch([
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/first',?,0,NULL)`).bind(iso(nowMs - 10 * DAY)),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/second',?,0,NULL)`).bind(iso(nowMs)),
  ]);
  const real = target.db;
  const db = {
    batch: (...args) => real.batch(...args),
    prepare(sql) {
      const query = real.prepare(sql);
      if (!/DELETE FROM retention_files\s+WHERE object_key=\?1 AND/.test(sql)) return query;
      return { bind: (key) => {
        if (key === 'r2/first') return { run: async () => { throw new Error('check failed'); } };
        return query.bind(key);
      } };
    },
  };
  const deleted = [];
  const result = await scan({ ...target, db }, company, nowMs, { async delete(key) { deleted.push(key); } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(deleted, ['r2/second']);
  const left = (await s.db.prepare('SELECT object_key,attempts,last_attempt_at FROM retention_files').all()).results;
  assert.deepEqual(left.map((row) => ({ ...row })),
    [{ object_key: 'r2/first', attempts: 1, last_attempt_at: iso(nowMs) }]);
});

test('a file whose failure cannot be recorded does not hold back the files after it', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-r2-unrecorded', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-r2-unrecorded', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  await s.db.batch([
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/first',?,0,NULL)`).bind(iso(nowMs - 10 * DAY)),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('r2/second',?,0,NULL)`).bind(iso(nowMs)),
  ]);
  const real = target.db;
  const db = {
    batch: (...args) => real.batch(...args),
    prepare(sql) {
      const query = real.prepare(sql);
      if (/SET attempts=attempts\+1/.test(sql)) {
        return { bind: () => ({ run: async () => { throw new Error('record failed'); } }) };
      }
      if (!/DELETE FROM retention_files\s+WHERE object_key=\?1 AND/.test(sql)) return query;
      return { bind: (key) => {
        if (key === 'r2/first') return { run: async () => { throw new Error('check failed'); } };
        return query.bind(key);
      } };
    },
  };
  const deleted = [];
  const result = await scan({ ...target, db }, company, nowMs, { async delete(key) { deleted.push(key); } });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(deleted, ['r2/second']);
  assert.equal(result.body.deletion.files.pending, 1);
  const left = (await s.db.prepare('SELECT object_key,attempts,last_attempt_at FROM retention_files').all()).results;
  assert.deepEqual(left.map((row) => ({ ...row })),
    [{ object_key: 'r2/first', attempts: 0, last_attempt_at: null }]);
});

test('an absence whose tickets have not been returned is kept until they are', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-absence-return', { retention: { days: { user: 30 }, delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-absence-return', mode: 'demo', retention: { days: { user: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 400 * DAY);
  const rows = [];
  for (const row of [['rt-abs-open', old, null], ['rt-abs-done', old, old], ['rt-abs-none', null, null]]) {
    rows.push([...row, await insertOp(s.db, iso(nowMs)), await insertOp(s.db, iso(nowMs))]);
  }
  await s.db.batch(rows.map(([id, handed, returned, event, cancelled]) => s.db.prepare(`INSERT INTO agent_absences
      (id,user_id,stand_in_id,starts_at,ends_at,handover,state,handed_over_at,returned_at,created_by,created_at,
       updated_at,event_id,cancelled_at,cancelled_by,cancel_event_id)
      VALUES (?,'agent','admin',?,?,1,'cancelled',?,?,'admin',?,?,?,?,'admin',?)`)
      .bind(id, old, iso(nowMs + 30 * DAY), handed, returned, old, old, event, old, cancelled)));
  const left = async () => (await s.db.prepare(
    "SELECT id FROM agent_absences WHERE id LIKE 'rt-abs-%' ORDER BY id").all()).results.map((row) => row.id);
  assert.equal((await scan(target, company, nowMs)).body.deletion.failed, 0);
  assert.deepEqual(await left(), ['rt-abs-open']);
  await s.db.prepare("UPDATE agent_absences SET returned_at=? WHERE id='rt-abs-open'").bind(iso(nowMs)).run();
  assert.equal((await scan(target, company, nowMs + DAY)).body.deletion.failed, 0);
  assert.deepEqual(await left(), []);
  await checkClean(s.db);
});

test('a 409 permission loss stops the batch without splitting retries', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-auth-409', { retention: { delete: true } });
  const session = await adminSession(s);
  const company = { id: 'rt-del-auth-409', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  for (const id of ['rt-del-auth-409-a', 'rt-del-auth-409-b']) {
    await insertTicket(s.db, { id, status: 'resolved', resolvedAt: old, updatedAt: old });
  }
  const real = s.db;
  let attempts = 0;
  const proxy = {
    prepare(sql) {
      const raw = real.prepare(sql);
      const wrap = (bound) => ({
        sql,
        __raw: bound ?? raw,
        bind(...args) { return wrap(raw.bind(...args)); },
        first(...args) { return (bound ?? raw).first(...args); },
        all(...args) { return (bound ?? raw).all(...args); },
        run(...args) { return (bound ?? raw).run(...args); },
      });
      return wrap(null);
    },
    async batch(statements) {
      if (statements.some((entry) => entry.sql.includes('INSERT INTO retention_expired'))) {
        attempts += 1;
        await real.prepare("UPDATE local_sessions SET expires_at=0 WHERE token=?").bind(session.session).run();
      }
      return real.batch(statements.map((entry) => entry.__raw));
    },
  };
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => { logged.push(args); };
  let result;
  try {
    result = await scan({ db: proxy, ...session }, company, nowMs);
  } finally {
    console.error = originalError;
  }
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.state, 'ran');
  assert.equal(result.body.deletion.failed, 1);
  assert.equal(attempts, 1);
  assert.deepEqual(logged, [['{"code":"RETENTION_DELETE_FAILED"}']]);
  for (const id of ['rt-del-auth-409-a', 'rt-del-auth-409-b']) {
    assert.equal(await exists(real, 'tickets', 'id', id), true);
  }
  assert.equal(Number((await real.prepare('SELECT count(*) AS n FROM retention_expired').first()).n), 0);
  assert.equal(Number((await real.prepare('SELECT count(*) AS n FROM retention_checks').first()).n), 0);
});

test('two deletion runs on the same day use distinct operation IDs and never count replays', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-same-day', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-same-day', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  await insertTicket(s.db, { id: 'rt-del-same-day-a', status: 'resolved', resolvedAt: old, updatedAt: old });
  const first = await scan(target, company, nowMs);
  assert.equal(first.status, 200);
  assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-same-day-a'), false);
  await insertTicket(s.db, { id: 'rt-del-same-day-b', status: 'resolved', resolvedAt: old, updatedAt: old });
  // Simulate a second deletion run later the same day (for example after restore startup)
  // by moving today's retention.run record outside today's daily gate.
  const triggers = (await s.db.prepare(
    "SELECT name,sql FROM sqlite_master WHERE type='trigger' AND tbl_name='operations'").all()).results;
  for (const trigger of triggers) {
    await s.db.prepare(`DROP TRIGGER "${trigger.name.replaceAll('"', '""')}"`).run();
  }
  try {
    await s.db.prepare(`UPDATE operations SET occurred_at=?
      WHERE action='retention.run' AND occurred_at>=? AND occurred_at<=?`)
      .bind(iso(nowMs - DAY), iso(nowMs - DAY), iso(nowMs)).run();
  } finally {
    for (const trigger of triggers) {
      if (trigger.sql) await s.db.prepare(trigger.sql).run().catch(() => {});
    }
  }
  const second = await scan(target, company, nowMs);
  assert.equal(second.status, 200);
  assert.equal(second.body.replay, false);
  assert.equal(second.body.deletion.deleted.ticket, 1);
  assert.equal(await exists(s.db, 'tickets', 'id', 'rt-del-same-day-b'), false);
  const ops = (await s.db.prepare(
    "SELECT operation_id FROM operations WHERE action='retention.delete' ORDER BY occurred_at").all()).results;
  assert.ok(ops.length >= 2);
  assert.equal(new Set(ops.map((row) => row.operation_id)).size, ops.length);
});

test('a single task larger than the daily limits runs when nothing has been deleted yet', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-oversize', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-oversize', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  for (const id of ['rt-del-oversize-a', 'rt-del-oversize-b']) {
    await insertTicket(s.db, { id, status: 'resolved', resolvedAt: old, updatedAt: old });
  }
  const limits = mod.RETENTION_DELETE_LIMITS;
  const saved = { ...limits };
  try {
    limits.dayRows = 2;
    limits.dayRoots = 1;
    const first = await scan(target, company, nowMs);
    assert.equal(first.status, 200);
    assert.equal(first.body.deletion.state, 'ran');
    assert.equal(first.body.deletion.failed, 0);
    assert.equal(first.body.deletion.deleted.ticket, 1);
    const remainingAfterFirst = Number(await s.db.prepare(
      "SELECT count(*) AS n FROM tickets WHERE id LIKE 'rt-del-oversize-%'").first('n'));
    assert.equal(remainingAfterFirst, 1);
    const second = await scan(target, company, nowMs + DAY);
    assert.equal(second.status, 200);
    assert.equal(second.body.deletion.state, 'ran');
    assert.equal(second.body.deletion.deleted.ticket, 1);
    assert.equal(Number(await s.db.prepare(
      "SELECT count(*) AS n FROM tickets WHERE id LIKE 'rt-del-oversize-%'").first('n')), 0);
  } finally {
    Object.assign(limits, saved);
  }
  await checkClean(s.db);
});

test('a reused rowid on a non-root row fails the batch and keeps the new link', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-rowid-reuse', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-rowid-reuse', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const nowIso = iso(nowMs);
  const expiredTicket = 'rt-del-rowid-expired';
  const keptTicket = 'rt-del-rowid-kept';
  const assetId = 'rt-del-rowid-asset';
  await insertTicket(s.db, {
    id: expiredTicket, status: 'resolved', resolvedAt: old, updatedAt: old,
  });
  await insertTicket(s.db, {
    id: keptTicket, status: 'open', resolvedAt: null, updatedAt: nowIso,
  });
  await s.db.batch([
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES (?,?,'rowid asset','device','in_use','helpdesk',?,?)`).bind(assetId, 'ROWID-ASSET', old, old),
    s.db.prepare(`INSERT INTO asset_tickets(asset_id,ticket_id,linked_by,linked_at)
      VALUES (?,?,'admin',?)`).bind(assetId, expiredTicket, old),
  ]);
  const link = await s.db.prepare(`SELECT rowid FROM asset_tickets
    WHERE asset_id=? AND ticket_id=?`).bind(assetId, expiredTicket).first();
  const reusedRowid = Number(link.rowid);
  const real = s.db;
  let mutated = false;
  const proxy = {
    prepare(sql) {
      const raw = real.prepare(sql);
      const wrap = (bound) => ({
        sql,
        __raw: bound ?? raw,
        bind(...args) { return wrap(raw.bind(...args)); },
        first(...args) { return (bound ?? raw).first(...args); },
        all(...args) { return (bound ?? raw).all(...args); },
        run(...args) { return (bound ?? raw).run(...args); },
      });
      return wrap(null);
    },
    async batch(statements) {
      if (!mutated && statements.some((entry) => entry.sql.includes('INSERT INTO retention_expired'))) {
        mutated = true;
        await real.batch([
          real.prepare('DELETE FROM asset_tickets WHERE rowid=?').bind(reusedRowid),
          real.prepare(`INSERT INTO asset_tickets(rowid,asset_id,ticket_id,linked_by,linked_at)
            VALUES (?,?,?,'admin',?)`).bind(reusedRowid, assetId, keptTicket, nowIso),
        ]);
      }
      return real.batch(statements.map((entry) => entry.__raw));
    },
  };
  const previousError = console.error;
  console.error = () => {};
  let result;
  try {
    result = await scan({ db: proxy, ...session }, company, nowMs);
  } finally {
    console.error = previousError;
  }
  assert.equal(result.status, 200);
  assert.equal(result.body.deletion.failed, 1);
  assert.equal(result.body.deletion.deleted.ticket, undefined);
  assert.ok(await exists(real, 'tickets', 'id', expiredTicket));
  assert.ok(await exists(real, 'tickets', 'id', keptTicket));
  const links = (await real.prepare(`SELECT rowid,asset_id,ticket_id,linked_by,linked_at
    FROM asset_tickets WHERE asset_id=?`).bind(assetId).all()).results;
  assert.deepEqual(links, [{
    rowid: reusedRowid, asset_id: assetId, ticket_id: keptTicket, linked_by: 'admin', linked_at: nowIso,
  }]);
  await checkClean(real);

  // The next run has no reused row to delete; only the expired ticket goes.
  const next = await scan(target, company, nowMs + DAY);
  assert.equal(next.status, 200);
  assert.equal(next.body.deletion.failed, 0);
  assert.equal(await exists(real, 'tickets', 'id', expiredTicket), false);
  assert.equal(await exists(real, 'tickets', 'id', keptTicket), true);
  assert.equal(Number((await real.prepare(
    'SELECT count(*) AS n FROM asset_tickets WHERE asset_id=?').bind(assetId).first()).n), 1);
  assert.equal((await real.prepare(
    'SELECT ticket_id FROM asset_tickets WHERE asset_id=?').bind(assetId).first()).ticket_id, keptTicket);
  await checkClean(real);
});

test('auditor grants keep valid authority and revocations delete with their grant', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-gov-grant', {
    retention: { days: { audit: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-gov-grant', mode: 'demo', retention: { days: { audit: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  const insertGrant = async (id, userId, grantedAt, expiresAt) => {
    const event = await insertOp(s.db, iso(nowMs));
    await s.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?,?,'admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
      .bind(id, userId, grantedAt, expiresAt, event, grantedAt).run();
    return event;
  };
  // Audit retention is 30 days, the grant lasts 365 days: day 31 must keep it.
  await insertGrant('rt-grant-active', 'agent', iso(nowMs - 31 * DAY), iso(nowMs + 334 * DAY));
  const revokedEvent = await insertOp(s.db, iso(nowMs));
  await insertGrant('rt-grant-revoked', 'manager', old, iso(nowMs - 3000 * DAY));
  await s.db.prepare(`INSERT INTO governance_auditor_revocations
    (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
    VALUES ('rt-grant-revoke','rt-grant-revoked','manager','admin',?,'',?,?)`)
    .bind(iso(nowMs - 3500 * DAY), revokedEvent, iso(nowMs - 3500 * DAY)).run();
  // An older long-lived grant and a newer expired grant must both stay so the
  // expired newer grant cannot expose the old grant as the newest authority.
  await insertGrant('rt-grant-long-old', 'platform-agent', old, iso(nowMs + 1000 * DAY));
  await insertGrant('rt-grant-short-new', 'platform-agent', iso(nowMs - 40 * DAY), iso(nowMs - 35 * DAY));

  await s.db.prepare(`CREATE TRIGGER rt_fail_grant_revoke_delete
    BEFORE DELETE ON governance_auditor_revocations
    WHEN OLD.id='rt-grant-revoke'
    BEGIN SELECT RAISE(ABORT, 'test revoke delete'); END`).run();
  const previousError = console.error;
  console.error = () => {};
  let blocked;
  try {
    blocked = await scan(target, company, nowMs);
  } finally {
    console.error = previousError;
  }
  assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
  assert.equal(blocked.body.deletion.failed, 1);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-grant-revoked'), true);
  assert.equal(await exists(s.db, 'governance_auditor_revocations', 'id', 'rt-grant-revoke'), true);
  const agent = await s.login('agent');
  const manager = await s.login('manager');
  const platform = await s.login('platform-agent');
  assert.equal((await (await s.call('governance/status', agent)).json()).auditor.granted, true);
  assert.equal((await (await s.call('governance/status', manager)).json()).auditor.granted, false);
  assert.equal((await (await s.call('governance/status', platform)).json()).auditor.granted, false);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-grant-long-old'), true);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-grant-short-new'), true);

  await s.db.prepare('DROP TRIGGER rt_fail_grant_revoke_delete').run();
  const next = await scan(target, company, nowMs + DAY);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.deletion.failed, 0, JSON.stringify(next.body.deletion));
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-grant-revoked'), false);
  assert.equal(await exists(s.db, 'governance_auditor_revocations', 'id', 'rt-grant-revoke'), false);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-grant-active'), true);
  const managerAgain = await s.login('manager');
  assert.equal((await (await s.call('governance/status', managerAgain)).json()).auditor.granted, false);
  await checkClean(s.db);
});

test('an expired old auditor grant whose deletion fails does not restore authority', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-old-grant-fail', {
    retention: { days: { audit: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = {
    id: 'rt-del-old-grant-fail', mode: 'demo',
    retention: { days: { audit: 30 }, delete: true },
  };
  await previousRun(s.db, nowMs);
  const insertGrant = async (id, grantedAt, expiresAt) => {
    const event = await insertOp(s.db, iso(nowMs));
    await s.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?, 'agent','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
      .bind(id, grantedAt, expiresAt, event, grantedAt).run();
  };
  await insertGrant('rt-old-grant', iso(nowMs - 4000 * DAY), iso(nowMs - 3900 * DAY));
  await insertGrant('rt-new-grant', iso(nowMs - 3000 * DAY), iso(nowMs - 2500 * DAY));
  await s.db.prepare(`CREATE TRIGGER rt_fail_old_grant_delete
    BEFORE DELETE ON governance_auditor_grants
    WHEN OLD.id='rt-old-grant'
    BEGIN SELECT RAISE(ABORT, 'old grant delete failed'); END`).run();
  const previousError = console.error;
  console.error = () => {};
  let result;
  try {
    result = await scan(target, company, nowMs);
  } finally {
    console.error = previousError;
  }
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 1);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-old-grant'), true);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-new-grant'), false);
  const agent = await s.login('agent');
  assert.equal((await (await s.call('governance/status', agent)).json()).auditor.granted, false);

  await s.db.prepare('DROP TRIGGER rt_fail_old_grant_delete').run();
  const next = await scan(target, company, nowMs + DAY);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.deletion.failed, 0);
  assert.equal(await exists(s.db, 'governance_auditor_grants', 'id', 'rt-old-grant'), false);
  await checkClean(s.db);
});

test('unfinished governance reviews stay intact and expire with children only after completion', async (t) => {
  const base = Date.now();
  const old = iso(base - 4000 * DAY);
  const s = await site(t, 'rt-del-gov-review', {
    retention: { days: { audit: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-gov-review', mode: 'demo', retention: { days: { audit: 30 }, delete: true } };
  await previousRun(s.db, base);
  const reviewId = crypto.randomUUID();
  const subjectId = 'rt-review-subject';
  const decisionId = 'rt-review-decision';
  const eventId = 'rt-review-event';
  const createdEvent = await insertOp(s.db, old);
  const subjectEvent = await insertOp(s.db, old);
  const decisionEvent = await insertOp(s.db, old);
  const reviewEvent = await insertOp(s.db, old);
  await s.db.batch([
    s.db.prepare(`INSERT INTO governance_reviews
      (id,title,period_from,period_to,status,created_by,supervisor_id,created_event_id,
       completed_by,completed_event_id,completed_at,version,created_at,updated_at)
      VALUES (?,?,?,?, 'in_review','admin','agent',?,NULL,NULL,NULL,2,?,?)`)
      .bind(reviewId, '期限切れ棚卸し', '2019-01-01T00:00:00.000Z', '2019-02-01T00:00:00.000Z',
        createdEvent, old, old),
    s.db.prepare(`INSERT INTO governance_review_subjects
      (id,review_id,user_id,role,active,snapshot_json,assignment_json,permissions_json,
       snapshot_hash,event_id,created_at)
      VALUES (?,?,'requester','requester',1,'{}','{}','{}',?,?,?)`)
      .bind(subjectId, reviewId, 'a'.repeat(64), subjectEvent, old),
    s.db.prepare(`INSERT INTO governance_review_decisions
      (id,review_id,subject_id,reviewer_id,decision,reason,event_id,decided_at)
      VALUES (?,?,?,'agent','retain','',?,?)`)
      .bind(decisionId, reviewId, subjectId, decisionEvent, old),
    s.db.prepare(`INSERT INTO governance_review_events
      (id,review_id,kind,from_status,to_status,actor_id,reason,event_id,occurred_at)
      VALUES (?,?,'decision','draft','in_review','agent','',?,?)`)
      .bind(eventId, reviewId, reviewEvent, old),
  ]);
  const first = await scan(target, company, base);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.deletion.failed, 0, JSON.stringify(first.body.deletion));
  assert.equal(await exists(s.db, 'governance_reviews', 'id', reviewId), true);
  assert.equal(await exists(s.db, 'governance_review_subjects', 'id', subjectId), true);
  assert.equal(await exists(s.db, 'governance_review_decisions', 'id', decisionId), true);
  assert.equal(await exists(s.db, 'governance_review_events', 'id', eventId), true);

  const agent = await s.login('agent');
  const completed = await s.call(`governance/reviews/${reviewId}/complete`, agent, {
    version: 2, reason: '棚卸し完了',
  });
  assert.equal(completed.status, 200, await completed.clone().text());
  assert.equal((await s.db.prepare('SELECT status FROM governance_reviews WHERE id=?')
    .bind(reviewId).first()).status, 'completed');
  assert.equal(Number(await s.db.prepare(
    'SELECT count(*) AS n FROM governance_review_completions WHERE review_id=?').bind(reviewId).first('n')), 1);

  // 31 days later the audit window has passed the completion date.
  const next = await scan(target, company, base + 31 * DAY);
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(next.body.deletion.failed, 0, JSON.stringify(next.body.deletion));
  for (const [table, column] of [
    ['governance_reviews', 'id'],
    ['governance_review_subjects', 'id'],
    ['governance_review_decisions', 'id'],
    ['governance_review_events', 'id'],
    ['governance_review_completions', 'review_id'],
  ]) {
    assert.equal(await exists(s.db, table, column, table === 'governance_reviews' ? reviewId
      : table === 'governance_review_subjects' ? subjectId
        : table === 'governance_review_decisions' ? decisionId
          : table === 'governance_review_events' ? eventId : reviewId), false, table);
  }
  await checkClean(s.db);
});

test('article drafts expire by last update in every state, and newer policy versions do not revive old state', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-draft-policy', {
    retention: { days: { draft: 30, knowledge: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-draft-policy', mode: 'demo', retention: { days: { draft: 30, knowledge: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  await s.db.batch([
    s.db.prepare(`INSERT INTO article_drafts
      (id,author_id,title,category,body,visibility,status,created_at,updated_at)
      VALUES ('rt-draft-unfinished','admin','draft','c','body','company','in_review',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO article_drafts
      (id,author_id,title,category,body,visibility,status,created_at,updated_at)
      VALUES ('rt-draft-approved','admin','draft','c','body','company','approved',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO article_drafts
      (id,author_id,title,category,body,visibility,status,created_at,updated_at)
      VALUES ('rt-draft-edited','admin','draft','c','body','company','draft',?,?)`).bind(old, iso(nowMs - DAY)),
    s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (\'rt-pol-art\',1,1)'),
    s.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES ('rt-pol-art',1,'published','c','body','company',NULL,'admin',?)`).bind(old),
  ]);
  const insertPolicy = async (id, revision, effective, expires) => {
    const event = await insertOp(s.db, iso(nowMs));
    await s.db.batch([
      s.db.prepare(`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
         reviewer_id,created_at)
        VALUES (?,?,?, 'e','title','owner',?,?,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
        .bind(id, 'RT-REVIVE', revision, effective, expires, 'policies/' + id, 'a'.repeat(64),
          'body', 'b'.repeat(64), 'admin', 'manager', old),
      s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
        VALUES (?,'approved','manager','',?)`).bind(id, old),
    ]);
    return event;
  };
  await insertPolicy('rt-policy-old', 1, '2019-01-01', null);
  await insertPolicy('rt-policy-new', 2, '2020-01-01', '2021-01-01');
  await s.db.prepare(`INSERT INTO policy_reply_stops
    (article_id,version,policy_id,reason,cause,stopped_at)
    VALUES ('rt-pol-art',1,'rt-policy-old','removed','revision',?)`).bind(old).run();

  const first = await scan(target, company, nowMs);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.deletion.failed, 0, JSON.stringify(first.body.deletion));
  assert.equal(await exists(s.db, 'article_drafts', 'id', 'rt-draft-approved'), false);
  assert.equal(await exists(s.db, 'article_drafts', 'id', 'rt-draft-unfinished'), false);
  assert.equal(await exists(s.db, 'article_drafts', 'id', 'rt-draft-edited'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-policy-old'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-policy-new'), true);

  await checkClean(s.db);
});

test('a returned or cancelled revision between an applied one and a new one is deleted', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-returned', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-returned', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const insert = async (id, revision, outcome) => {
    await s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES (?,'RT-MIDDLE',?,'e','title','owner','2015-01-01',NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,
        'body',?,'admin','manager',?)`)
      .bind(id, revision, 'policies/' + id, 'a'.repeat(64), 'b'.repeat(64), old).run();
    if (outcome) await s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES (?,?,'manager','',?)`).bind(id, outcome, old).run();
  };
  await insert('rt-mid-applied', 1, 'approved');
  await insert('rt-mid-returned', 2, 'returned');
  await insert('rt-mid-cancelled', 3, 'cancelled');
  await insert('rt-mid-waiting', 4, null);
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  const left = (await s.db.prepare("SELECT id FROM policy_versions WHERE code='RT-MIDDLE' ORDER BY revision").all()).results;
  assert.deepEqual(left.map((row) => row.id), ['rt-mid-applied', 'rt-mid-waiting']);
  await checkClean(s.db);
});

test('records that decide what is allowed stay as long as the row they are about', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-origin', { retention: { days: { audit: 30 }, delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-origin', mode: 'demo', retention: { days: { audit: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 40 * DAY);
  const queued = await insertOp(s.db, old);
  const item = await s.db.prepare('SELECT item_id,revision FROM catalog_revisions LIMIT 1').first();
  await s.db.batch([
    s.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,created_at,updated_at,kind)
      VALUES ('rt-origin-ticket','requester','t','d','other',1,1,'open','helpdesk','admin','',?,?,'incident')`).bind(old, old),
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rt-origin-asset','RT-ORIGIN','a','other','in_stock','helpdesk',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO surf_manager_queue
      (id,item_id,catalog_revision,requester_id,answers_json,state,created_at,updated_at,submit_event)
      VALUES ('rt-origin-request',?,?,'requester','{}','routing',?,?,?)`)
      .bind(item.item_id, item.revision, old, old, queued),
  ]);
  const record = (action, id, detail = {}) => s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'agent',?,?,?,'hash',?,'c',?)`)
    .bind(`${action}:${id}`, crypto.randomUUID(), action, id, JSON.stringify(detail), old);
  const device = { changes: { category: { from: 'device', to: 'other' } } };
  await s.db.batch([
    record('ticket.create', 'rt-origin-ticket'), record('ticket.create', 'rt-origin-gone'),
    record('ticket.update', 'rt-origin-ticket'),
    record('catalog.submit', 'rt-origin-request'), record('catalog.submit', 'rt-origin-gone'),
    record('asset.update', 'rt-origin-asset', device), record('asset.update', 'rt-origin-gone', device),
    s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('asset.update:name',
        'agent',?,'asset.update','rt-origin-asset','hash','{"changes":{"name":{"from":"a"}}}','c',?)`).bind(crypto.randomUUID(), old),
  ]);
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  const left = (await s.db.prepare("SELECT event_id FROM operations WHERE target_id LIKE 'rt-origin-%' ORDER BY event_id").all())
    .results.map((row) => row.event_id);
  assert.deepEqual(left, ['asset.update:rt-origin-asset', 'catalog.submit:rt-origin-request', 'ticket.create:rt-origin-ticket']);
  await checkClean(s.db);
});

test('rows named inside remaining settings stay, and slots that cannot be created again are never deleted', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-named', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-named', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 4000 * DAY);
  const named = ['rules', 'rotation', 'free'];
  await s.db.batch([
    ...named.flatMap((name) => [
      s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active,version)
        VALUES (?,'urn:surf:local',?,'消す利用者','agent',0,1)`).bind('rt-user-' + name, 'rt-user-' + name),
      s.db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('users',?,?)")
        .bind('rt-user-' + name, old),
      s.db.prepare("INSERT INTO support_groups(id,name,active) VALUES (?,?,0)").bind('rt-group-' + name, 'rt ' + name),
      s.db.prepare("INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at) VALUES ('support_groups',?,?)")
        .bind('rt-group-' + name, old),
      s.db.prepare(`INSERT INTO ticket_labels(id,name,color,created_by,created_at)
        SELECT ?,?,coalesce((SELECT color FROM ticket_labels LIMIT 1),'gray'),'admin',?`).bind('rt-label-' + name, 'rt ' + name, old),
    ]),
  ]);
  const rules = JSON.stringify([{ name: 'r', conditions: { groupIds: [] },
    actions: { groupId: 'rt-group-rules', assigneeId: 'rt-user-rules', labelIds: ['rt-label-rules'] } }]);
  await s.db.batch([
    s.db.prepare('UPDATE automation_draft SET rules=?,updated_at=? WHERE id=1').bind(rules, old),
    s.db.prepare(`INSERT INTO oncall_rotations(group_id,member_ids,shift_days,starts_at,active,version,updated_by,created_at,updated_at)
      VALUES ('helpdesk',?,7,?,1,1,'admin',?,?)`).bind(JSON.stringify(['rt-user-rotation']), old, old, old),
    s.db.prepare("UPDATE integration_connections SET status='disabled' WHERE source='email'"),
    s.db.prepare("UPDATE sla_category_routes SET active=0 WHERE category='software'"),
    s.db.prepare("UPDATE retention_ends SET ended_at=? WHERE table_name IN ('integration_connections','sla_category_routes')").bind(old),
  ]);
  const slots = async () => (await s.db.prepare(`SELECT (SELECT count(*) FROM integration_connections) AS connections,
    (SELECT count(*) FROM sla_category_routes) AS routes,(SELECT count(*) FROM automation_draft) AS draft`).first());
  const before = await slots();
  const ids = async (table) => (await s.db.prepare(`SELECT id FROM ${table} WHERE id LIKE 'rt-%' ORDER BY id`).all())
    .results.map((row) => row.id);
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  assert.deepEqual(await slots(), before);
  assert.deepEqual(await ids('ticket_labels'), ['rt-label-rules']);
  assert.deepEqual(await ids('support_groups'), ['rt-group-rules']);
  assert.deepEqual(await ids('users'), ['rt-user-rotation', 'rt-user-rules']);
  const admin = await s.login('admin');
  assert.equal((await s.call('automation', admin)).status, 200);
  await checkClean(s.db);
});

test('a renewal ticket stays until its renewal date so that the schedule does not create it again', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-renewal', { retention: { days: { ticket: 30 }, delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-renewal', mode: 'demo', retention: { days: { ticket: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  const old = iso(nowMs - 40 * DAY);
  const day = (by) => iso(nowMs + 9 * 3_600_000 + by * DAY).slice(0, 10);
  await s.db.prepare(`INSERT INTO ticket_schedules
    (id,name,kind,source,lead_days,title,description,category,impact,urgency,group_id,requester_id,active,version,created_by,created_at,updated_at)
    VALUES ('rt-renewal','r','renewal','asset_contract',90,'t','d','other',1,1,'helpdesk','requester',1,1,'admin',?,?)`).bind(old, old).run();
  for (const [id, occurrence] of [
    ['rt-renewal-today', `asset_contract:c1:${day(0)}`], ['rt-renewal-past', `asset_contract:c2:${day(-1)}`],
    ['rt-renewal-daily', day(0)],
  ]) {
    await s.db.batch([
      s.db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?,'requester','t','d','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`).bind(id, old, old, old),
      s.db.prepare(`INSERT INTO ticket_schedule_runs(id,schedule_id,occurrence,ticket_id,outcome,missed,ran_at,event_id)
        VALUES (?,'rt-renewal',?,?,'created',0,?,?)`).bind(id, occurrence, id, old, await insertOp(s.db, old)),
    ]);
  }
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  for (const table of ['tickets', 'ticket_schedule_runs']) {
    assert.deepEqual((await s.db.prepare(`SELECT id FROM ${table} WHERE id LIKE 'rt-renewal%'`).all()).results,
      [{ id: 'rt-renewal-today' }], table);
  }
  await checkClean(s.db);
});

test('a policy edition cited by an article or a draft stays until the citation is gone', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-cited', { retention: { delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-cited', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  for (const code of ['RT-CITED', 'RT-DRAFT', 'RT-FREE']) {
    for (const [revision, effective] of [[1, '2012-01-01'], [2, '2013-01-01']]) {
      const id = code.toLowerCase() + '-' + revision;
      await s.db.batch([
        s.db.prepare(`INSERT INTO policy_versions
          (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
           allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
           reviewer_id,created_at)
          VALUES (?,?,?,'e','title','owner',?,NULL,'internal','company',NULL,NULL,1,0,0,'p.txt',?,1,?,
            'body',?,'admin','manager',?)`)
          .bind(id, code, revision, effective, 'policies/' + id, 'a'.repeat(64), 'b'.repeat(64), old),
        s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
          VALUES (?,'approved','manager','',?)`).bind(id, old),
      ]);
    }
  }
  const link = (id, code) => JSON.stringify([{ id, code, revision: 1, ordinal: 1, sha: 'b'.repeat(64), article: '' }]);
  await s.db.batch([
    s.db.prepare("INSERT INTO articles(id,current_version,published_version) VALUES ('rt-citing',1,1)"),
    s.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,author_id,created_at,policy_links)
      VALUES ('rt-citing',1,'t','c','body','company','admin',?,?)`).bind(old, link('rt-cited-1', 'RT-CITED')),
    s.db.prepare(`INSERT INTO article_drafts
      (id,author_id,title,category,body,visibility,status,created_at,updated_at,policy_links)
      VALUES ('rt-citing-draft','admin','t','c','body','company','draft',?,?,?)`)
      .bind(old, iso(nowMs), link('rt-draft-1', 'RT-DRAFT')),
  ]);
  const left = async () => (await s.db.prepare("SELECT id FROM policy_versions WHERE code LIKE 'RT-%' ORDER BY id").all())
    .results.map((row) => row.id);
  const first = await scan(target, company, nowMs);
  assert.equal(first.body.deletion.failed, 0, JSON.stringify(first.body));
  assert.deepEqual(await left(), ['rt-cited-1', 'rt-cited-2', 'rt-draft-1', 'rt-draft-2', 'rt-free-2']);
  await s.db.prepare("DELETE FROM article_drafts WHERE id='rt-citing-draft'").run();
  await scan(target, company, nowMs + DAY);
  assert.deepEqual(await left(), ['rt-cited-1', 'rt-cited-2', 'rt-draft-2', 'rt-free-2']);
  await checkClean(s.db);
});

test('a published edition stays confirmed after its approved draft was deleted', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 40 * DAY);
  const s = await site(t, 'rt-del-confirmed', { retention: { days: { draft: 30 }, delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-confirmed', mode: 'demo', retention: { days: { draft: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  const { outputFiles } = await build({
    stdin: { contents: "export { checkReplies } from './src/policy-reply.ts'; export { checkedSources } from './src/policy-impact.ts';",
      resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const { checkReplies, checkedSources } = await import('data:text/javascript;base64,'
    + Buffer.from(outputFiles[0].text).toString('base64'));
  const sources = JSON.stringify([{ id: 'rt-conf-policy', sha: 'b'.repeat(64), article: '1' }]);
  await s.db.prepare(`INSERT INTO policy_versions
    (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
     allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
     reviewer_id,created_at)
    VALUES ('rt-conf-policy','RT-CONF',1,'e','title','owner','2015-01-01',NULL,'internal','company',NULL,NULL,1,0,0,
      'p.txt','policies/rt-conf',1,?,'body',?,'admin','manager',?)`).bind('a'.repeat(64), 'b'.repeat(64), old).run();
  for (const [id, reviewer] of [['rt-conf-other', 'manager'], ['rt-conf-self', 'agent']]) {
    const events = [await insertOp(s.db, old), await insertOp(s.db, old)];
    await s.db.batch([
      s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,2,2)').bind(id),
      ...[1, 2].map((version) => s.db.prepare(`INSERT INTO article_versions
        (article_id,version,title,category,body,visibility,author_id,created_at)
        VALUES (?,?,'t','c','body','company','agent',?)`).bind(id, version, old)),
      s.db.prepare(`INSERT INTO policy_reply_stops(article_id,version,policy_id,reason,cause,stopped_at)
        VALUES (?,1,'rt-conf-policy','removed','revision',?)`).bind(id, old),
      s.db.prepare(`INSERT INTO article_drafts
        (id,article_id,base_version,author_id,title,category,body,visibility,status,created_at,updated_at)
        VALUES (?,?,1,'agent','t','c','body','company','approved',?,?)`).bind(id + '-draft', id, old, old),
      s.db.prepare('INSERT INTO policy_impact_drafts(draft_id,event_id,sources) VALUES (?,?,?)')
        .bind(id + '-draft', events[0], sources),
      s.db.prepare(`INSERT INTO article_reviews
        (id,draft_id,draft_version,reviewer_id,decision,published_visibility,published_version,event_id,decided_at)
        VALUES (?,?,1,?,'approve','company',2,?,?)`).bind(id + '-review', id + '-draft', reviewer, events[1], old),
    ]);
  }
  const state = async () => ({
    blocked: [...(await checkReplies(s.db, ['rt-conf-other', 'rt-conf-self'])).blocked],
    checked: (await s.db.prepare(`SELECT ${checkedSources} AS checked FROM articles a
      JOIN article_versions k ON k.article_id=a.id AND k.version=2 WHERE a.id LIKE 'rt-conf-%' ORDER BY a.id`).all())
      .results.map((row) => row.checked),
  });
  const before = await state();
  assert.deepEqual(before, { blocked: [['rt-conf-self', 'review']], checked: [sources, sources] });
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  for (const table of ['article_drafts', 'article_reviews', 'policy_impact_drafts']) {
    assert.equal(Number((await s.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n), 0, table);
  }
  assert.deepEqual(await state(), before);

  // The remaining note is deleted together with the edition.
  await s.db.batch([
    s.db.prepare("UPDATE articles SET published_version=NULL WHERE id LIKE 'rt-conf-%'"),
    s.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      SELECT 'article_versions',article_id || ':' || version,? FROM article_versions WHERE article_id LIKE 'rt-conf-%'`)
      .bind(iso(nowMs - 4000 * DAY)),
  ]);
  const shorter = { ...company, retention: { days: { draft: 30, knowledge: 30 }, delete: true } };
  const later = await scan(target, shorter, nowMs + DAY);
  assert.equal(later.body.deletion.failed, 0, JSON.stringify(later.body));
  assert.equal(Number((await s.db.prepare('SELECT count(*) AS n FROM article_version_checks').first()).n), 0);
  await checkClean(s.db);
});

test('a fixed monthly report stays while the scheduled run still looks at its month', async (t) => {
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-month', { retention: { days: { draft: 30 }, delete: true } });
  const target = { db: s.db, ...await adminSession(s) };
  const company = { id: 'rt-del-month', mode: 'demo', retention: { days: { draft: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  // The run changes its month at 09:00 in Tokyo on the 1st, which is 00:00 UTC.
  const month = (by) => {
    const now = new Date(nowMs);
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - by, 1)).toISOString().slice(0, 7);
  };
  for (const by of [1, 2]) {
    await s.db.prepare(`INSERT INTO monthly_reports(month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
      VALUES (?,'{}',0,0,1,'admin',?,?)`).bind(month(by), iso(nowMs - 40 * DAY), await insertOp(s.db, iso(nowMs))).run();
  }
  const run = await scan(target, company, nowMs);
  assert.equal(run.body.deletion.failed, 0, JSON.stringify(run.body));
  assert.deepEqual((await s.db.prepare('SELECT month FROM monthly_reports').all()).results, [{ month: month(1) }]);
  const admin = await s.login('admin');
  const again = await (await s.call('reports/monthly/scan', admin, {})).json();
  assert.equal(again.fixed, false, JSON.stringify(again));
});

test('a policy withdrawal stays while another revision remains so old approval does not revive', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-policy-withdraw', {
    retention: { days: { knowledge: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = {
    id: 'rt-del-policy-withdraw', mode: 'demo',
    retention: { days: { knowledge: 30 }, delete: true },
  };
  await previousRun(s.db, nowMs);
  await s.db.batch([
    s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (\'rt-w-art\',1,1)'),
    s.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES ('rt-w-art',1,'published','c','body','company',NULL,'admin',?)`).bind(old),
  ]);
  const insertPolicy = async (id, code, revision, effective, outcome = 'approved') => {
    await s.db.batch([
      s.db.prepare(`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
         reviewer_id,created_at)
        VALUES (?,?,?,'e','title','owner',?,NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
        .bind(id, code, revision, effective, 'policies/' + id, 'a'.repeat(64),
          'body', 'b'.repeat(64), 'admin', 'manager', old),
      s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
        VALUES (?,?,'manager','',?)`).bind(id, outcome, old),
    ]);
  };
  await insertPolicy('rt-w-old', 'RT-WITHDRAW', 1, '2019-01-01');
  await insertPolicy('rt-w-new', 'RT-WITHDRAW', 2, '2020-01-01');
  await s.db.prepare(`INSERT INTO policy_withdrawals
    (code,version_id,actor_id,reason,withdrawn_at)
    VALUES ('RT-WITHDRAW','rt-w-new','manager','withdrawn',?)`).bind(old).run();
  // The reference holds the old revision while the newer withdrawn revision
  // and its withdrawal are considered for deletion.
  await s.db.prepare(`INSERT INTO policy_reply_stops
    (article_id,version,policy_id,reason,cause,stopped_at)
    VALUES ('rt-w-art',1,'rt-w-old','removed','revision',?)`).bind(old).run();
  await insertPolicy('rt-w-alone', 'RT-WITHDRAW-ALONE', 1, '2019-01-01');
  await s.db.prepare(`INSERT INTO policy_withdrawals
    (code,version_id,actor_id,reason,withdrawn_at)
    VALUES ('RT-WITHDRAW-ALONE','rt-w-alone','manager','withdrawn',?)`).bind(old).run();

  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-w-old'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-w-new'), true);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'version_id', 'rt-w-new'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-w-alone'), false);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'version_id', 'rt-w-alone'), false);
  await checkClean(s.db);
});

test('withdrawal on a pending or returned latest revision expires every revision after the period', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const recentWithdrawal = iso(nowMs - 20 * DAY);
  const s = await site(t, 'rt-del-policy-withdraw-all', {
    retention: { days: { knowledge: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = {
    id: 'rt-del-policy-withdraw-all', mode: 'demo',
    retention: { days: { knowledge: 30 }, delete: true },
  };
  await previousRun(s.db, nowMs);
  const insertPolicy = async (id, code, revision, outcome, decidedAt = null) => {
    await s.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES (?,?,?,'e','title','owner','2019-01-01',NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
      .bind(id, code, revision, 'policies/' + id, 'a'.repeat(64), 'body', 'b'.repeat(64),
        'admin', 'manager', old).run();
    if (outcome !== null) {
      await s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
        VALUES (?,?,'manager','',?)`).bind(id, outcome, decidedAt).run();
    }
  };
  const withdraw = (code, versionId, at) => s.db.prepare(`INSERT INTO policy_withdrawals
    (code,version_id,actor_id,reason,withdrawn_at) VALUES (?,?,'manager','',?)`)
    .bind(code, versionId, at).run();
  await insertPolicy('rt-wa-pend-1', 'RT-WITHDRAW-PEND', 1, 'approved', old);
  await insertPolicy('rt-wa-pend-2', 'RT-WITHDRAW-PEND', 2, null);
  await withdraw('RT-WITHDRAW-PEND', 'rt-wa-pend-2', old);
  await insertPolicy('rt-wa-ret-1', 'RT-WITHDRAW-RET', 1, 'approved', old);
  await insertPolicy('rt-wa-ret-2', 'RT-WITHDRAW-RET', 2, 'returned', old);
  await withdraw('RT-WITHDRAW-RET', 'rt-wa-ret-2', recentWithdrawal);

  const objects = new Set([
    'policies/rt-wa-pend-1', 'policies/rt-wa-pend-2',
    'policies/rt-wa-ret-1', 'policies/rt-wa-ret-2',
  ]);
  const bucket = { async delete(key) { objects.delete(key); } };
  const first = await scan(target, company, nowMs, bucket);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.deletion.failed, 0, JSON.stringify(first.body.deletion));
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-pend-1'), false);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-pend-2'), true);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'code', 'RT-WITHDRAW-PEND'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-1'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-2'), true);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'code', 'RT-WITHDRAW-RET'), true);
  assert.equal(objects.has('policies/rt-wa-pend-1'), false);
  assert.equal(objects.has('policies/rt-wa-pend-2'), true);
  assert.equal(objects.has('policies/rt-wa-ret-1'), true);

  const second = await scan(target, company, nowMs + DAY, bucket);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.deletion.failed, 0, JSON.stringify(second.body.deletion));
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-pend-2'), false);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'code', 'RT-WITHDRAW-PEND'), false);
  assert.equal(objects.has('policies/rt-wa-pend-2'), false);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-1'), true);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-2'), true);

  const later = nowMs + 16 * DAY;
  const third = await scan(target, company, later, bucket);
  assert.equal(third.status, 200, JSON.stringify(third.body));
  assert.equal(third.body.deletion.failed, 0, JSON.stringify(third.body.deletion));
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-1'), false);
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-2'), true);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'code', 'RT-WITHDRAW-RET'), true);
  const fourth = await scan(target, company, later + DAY, bucket);
  assert.equal(fourth.status, 200, JSON.stringify(fourth.body));
  assert.equal(fourth.body.deletion.failed, 0, JSON.stringify(fourth.body.deletion));
  assert.equal(await exists(s.db, 'policy_versions', 'id', 'rt-wa-ret-2'), false);
  assert.equal(await exists(s.db, 'policy_withdrawals', 'code', 'RT-WITHDRAW-RET'), false);
  assert.equal(objects.has('policies/rt-wa-ret-1'), false);
  assert.equal(objects.has('policies/rt-wa-ret-2'), false);
  await checkClean(s.db);
});

test('unreviewed assist watch stops keep their blocking state and reviews are owned by stops', async (t) => {
  const nowMs = Date.now();
  const old = iso(nowMs - 4000 * DAY);
  const s = await site(t, 'rt-del-watch-stop', {
    retention: { days: { settings: 30 }, delete: true },
  });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-watch-stop', mode: 'demo', retention: { days: { settings: 30 }, delete: true } };
  await previousRun(s.db, nowMs);
  const ticketId = 'c0000000-0000-4000-8000-000000000001';
  const reviewEvent = await insertOp(s.db, old);
  await s.db.batch([
    s.db.prepare(`INSERT INTO assist_watch_cases
      (ticket_id,grant_key,mode_version,action,target,revision,category,kind,acted_at)
      VALUES (?, 'grant-watch', 1, 'answer', 'b0000000-0000-4000-8000-000000000001', 1, 'IT', 'kind', ?)`)
      .bind(ticketId, old),
    s.db.prepare(`INSERT INTO assist_watch_stops
      (version,ticket_id,reason,affected,denominator,stopped_at)
      VALUES (900, ?, 'unresolved', 1, 2, ?)`).bind(ticketId, old),
    s.db.prepare(`INSERT INTO assist_watch_stops
      (version,ticket_id,reason,affected,denominator,stopped_at)
      VALUES (901, ?, 'unresolved', 1, 2, ?)`).bind(ticketId, iso(nowMs - 3999 * DAY)),
    s.db.prepare(`INSERT INTO assist_watch_reviews(version,event_id,cause,reviewed_at)
      VALUES (901, ?, 'unknown', ?)`).bind(reviewEvent, old),
  ]);
  const result = await scan(target, company, nowMs);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.deletion.failed, 0, JSON.stringify(result.body.deletion));
  assert.equal(await exists(s.db, 'assist_watch_stops', 'version', '900'), true);
  assert.equal(await exists(s.db, 'assist_watch_stops', 'version', '901'), true);
  assert.equal(await exists(s.db, 'assist_watch_reviews', 'version', '901'), true);
  await checkClean(s.db);
});

test('10,000 expired tickets delete within the daily limits and resume until empty', async (t) => {
  await loadModule();
  const nowMs = Date.now();
  const s = await site(t, 'rt-del-perf', { retention: { delete: true } });
  const session = await adminSession(s);
  const target = { db: s.db, ...session };
  const company = { id: 'rt-del-perf', mode: 'demo', retention: { delete: true } };
  await previousRun(s.db, nowMs);
  const digits = 'WITH d(x) AS (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9))';
  const old = iso(nowMs - 4000 * DAY);
  const fixtureStart = performance.now();
  await s.db.prepare(`${digits}
    INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,group_id,
      assignee_id,tags,created_at,updated_at,resolved_at,kind)
    SELECT 'perf-del-ticket-' || a.x || b.x || c.x || e.x, 'requester', 'perf', 'perf', 'other', 1, 2,
      'resolved', 'helpdesk', 'agent', '', ?, ?, ?, 'incident'
    FROM d a, d b, d c, d e`).bind(old, old, old).run();
  const fixtureMs = performance.now() - fixtureStart;
  assert.equal(Number(await s.db.prepare("SELECT count(*) AS n FROM tickets WHERE id LIKE 'perf-del-ticket-%'").first('n')), 10_000);

  const scans = [];
  for (let day = 0; day < 4; day += 1) {
    const started = performance.now();
    const result = await scan(target, company, nowMs + day * DAY);
    const elapsed = performance.now() - started;
    assert.equal(result.status, 200);
    scans.push({ elapsed, body: result.body });
    if (result.body.deletion.state === 'ran') {
      assert.equal(result.body.deletion.failed, 0);
      assert.ok(result.body.deletion.deleted.ticket >= 0);
    }
    const remaining = Number(await s.db.prepare("SELECT count(*) AS n FROM tickets WHERE id LIKE 'perf-del-ticket-%'").first('n'));
    if (remaining === 0) break;
  }
  const remaining = Number(await s.db.prepare("SELECT count(*) AS n FROM tickets WHERE id LIKE 'perf-del-ticket-%'").first('n'));
  assert.equal(remaining, 0);
  const first = scans[0];
  assert.equal(first.body.deletion.state, 'ran');
  assert.ok(first.body.deletion.deleted.ticket > 0);
  assert.equal(first.body.deletion.held, 0);
  assert.equal(first.body.deletion.failed, 0);
  const summary = {
    tickets: 10_000,
    fixtureMs: Math.round(fixtureMs),
    firstScanMs: Math.round(first.elapsed),
    totalScans: scans.length,
    deletedFirstScan: first.body.deletion.deleted.ticket,
  };
  t.diagnostic(`retention deletion performance ${JSON.stringify(summary)}`);
  console.log('RETENTION_DELETE_PERF ' + JSON.stringify(summary));
  await checkClean(s.db);
});
