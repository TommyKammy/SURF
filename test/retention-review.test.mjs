import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';
import { site } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DAY = 86_400_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let mod;
async function loadRetention() {
  if (mod) return mod;
  const built = await build({
    entryPoints: [join(root, 'src/retention.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false,
  });
  mod = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
  return mod;
}

async function sessionFor(app, persona = 'admin') {
  const cookie = await app.login(persona);
  const token = cookie.slice(cookie.indexOf('=') + 1);
  const session = createHash('sha256').update(token).digest('hex');
  await app.db.prepare('UPDATE local_sessions SET expires_at=? WHERE token=?')
    .bind(4_102_444_800, session).run();
  const actor = await app.db.prepare(`SELECT id,role,name,department,authz_version
    FROM users WHERE id=?`).bind(persona).first();
  return { cookie, session, actor };
}

async function directScan(app, { now, session, db = null, company = null } = {}) {
  const request = new Request('http://127.0.0.1:8794/api/v1/retention/scan', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: '{}',
  });
  const response = await mod.retentionScan({
    db: db ?? app.db, actor: session.actor, request, correlation: crypto.randomUUID(),
    session: session.session, company: company ?? { id: app.id ?? 'review', mode: 'demo' },
  }, { now });
  return { status: response.status, body: await response.json() };
}

async function endedAt(db, table, targetId) {
  const row = await db.prepare('SELECT ended_at FROM retention_ends WHERE table_name=? AND target_id=?')
    .bind(table, targetId).first();
  return row?.ended_at ?? null;
}

test('retention_ends keys by table_name so settings and asset records do not collide', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-keys');
  await s.db.prepare("UPDATE support_groups SET active=0 WHERE id='helpdesk'").run();
  await s.db.prepare(`INSERT INTO oncall_rotations
    (group_id,member_ids,shift_days,starts_at,active,version,updated_by,created_at,updated_at)
    VALUES ('helpdesk','["agent"]',7,'2026-01-01',1,1,'admin','2026-01-01','2026-01-01')`).run();
  await s.db.prepare("UPDATE oncall_rotations SET active=0 WHERE group_id='helpdesk'").run();
  let rows = (await s.db.prepare(
    "SELECT table_name FROM retention_ends WHERE target_id='helpdesk' ORDER BY table_name",
  ).all()).results;
  assert.deepEqual(rows.map((row) => row.table_name), ['oncall_rotations', 'support_groups']);
  await s.db.prepare("UPDATE oncall_rotations SET active=1 WHERE group_id='helpdesk'").run();
  assert.ok(await endedAt(s.db, 'support_groups', 'helpdesk'));
  assert.equal(await endedAt(s.db, 'oncall_rotations', 'helpdesk'), null);

  const shared = 'shared-asset-id';
  await s.db.batch([
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES (?,?,'shared','device','in_use','helpdesk','2026-01-01','2026-01-01')`).bind(shared, 'SHARED-1'),
    s.db.prepare(`INSERT INTO saas_licenses
      (id,name,vendor,group_id,seats,cost_per_seat,billing,active,created_at,updated_at)
      VALUES (?,'shared','v','helpdesk',1,0,'monthly',1,'2026-01-01','2026-01-01')`).bind(shared),
  ]);
  await s.db.prepare("UPDATE assets SET status='retired' WHERE id=?").bind(shared).run();
  await s.db.prepare("UPDATE saas_licenses SET active=0 WHERE id=?").bind(shared).run();
  rows = (await s.db.prepare(
    "SELECT table_name FROM retention_ends WHERE target_id=? ORDER BY table_name",
  ).bind(shared).all()).results;
  assert.deepEqual(rows.map((row) => row.table_name), ['assets', 'saas_licenses']);
  await s.db.prepare('UPDATE saas_licenses SET active=1 WHERE id=?').bind(shared).run();
  assert.ok(await endedAt(s.db, 'assets', shared));
  assert.equal(await endedAt(s.db, 'saas_licenses', shared), null);

  await s.db.prepare(`INSERT INTO surf_mock_accounts(external_id,active,contractor_group,version,last_ticket)
    VALUES ('mock-local',0,0,1,1)`).run();
  assert.ok(await endedAt(s.db, 'surf_mock_accounts', 'mock-local'));
  assert.ok(!(await s.db.prepare("SELECT 1 FROM retention_ends WHERE target_id LIKE 'surf_mock_accounts:%'").first()));
});

test('article versions never expire the published version and end every version of unpublished articles', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-articles');
  const admin = await s.login('admin');
  const post = async (path, body, method = 'POST') => {
    const response = await s.call(path, admin, body, method);
    assert.ok(response.ok, `${response.status} ${await response.clone().text()}`);
    return response.json();
  };
  const articleBody = (title, publication) => ({
    title, category: 'IT', body: '本文 '.repeat(10), visibility: 'company', publication,
  });
  const future = '2999-01-01T00:00:00.000Z';
  const created = await post('articles', articleBody('article v1', 'publish'));
  const id = created.targetId;
  assert.equal(await endedAt(s.db, 'article_versions', id + ':1'), null);
  assert.equal((await mod.expiredRoots(s.db, 'knowledge', future)).some((row) => row.id === id + ':1'), false);

  const draftStart = new Date().toISOString();
  await sleep(15);
  await post('articles/' + id, { ...articleBody('article v2 draft', 'draft'), version: 1 }, 'PATCH');
  assert.equal(await endedAt(s.db, 'article_versions', id + ':1'), null);
  assert.equal(await endedAt(s.db, 'article_versions', id + ':2'), null);
  let ids = new Set((await mod.expiredRoots(s.db, 'knowledge', future)).map((row) => row.id));
  assert.equal(ids.has(id + ':1'), false);
  assert.equal(ids.has(id + ':2'), false);

  const publishStart = new Date().toISOString();
  await post('articles/' + id, { ...articleBody('article v3 published', 'publish'), version: 2 }, 'PATCH');
  const v1End = await endedAt(s.db, 'article_versions', id + ':1');
  assert.ok(v1End && v1End >= publishStart, `${v1End} >= ${publishStart} >= ${draftStart}`);
  const passedEnd = await endedAt(s.db, 'article_versions', id + ':2');
  assert.ok(passedEnd, 'a version passed over without publication also ends');
  assert.equal(await endedAt(s.db, 'article_versions', id + ':3'), null);
  ids = new Set((await mod.expiredRoots(s.db, 'knowledge', future)).map((row) => row.id));
  assert.ok(ids.has(id + ':1'));
  assert.ok(ids.has(id + ':2'));
  assert.equal(ids.has(id + ':3'), false);

  await sleep(15);
  const unpublishStart = new Date().toISOString();
  await post('articles/' + id, { ...articleBody('article v4 unpublished', 'unpublish'), version: 3 }, 'PATCH');
  assert.equal(await endedAt(s.db, 'article_versions', id + ':1'), v1End);
  const v2End = await endedAt(s.db, 'article_versions', id + ':2');
  const v3End = await endedAt(s.db, 'article_versions', id + ':3');
  const v4End = await endedAt(s.db, 'article_versions', id + ':4');
  assert.equal(v2End, passedEnd);
  assert.ok(v3End && v3End >= unpublishStart);
  assert.ok(v4End && v4End >= unpublishStart);
  ids = new Set((await mod.expiredRoots(s.db, 'knowledge', future)).map((row) => row.id));
  assert.ok(ids.has(id + ':1') && ids.has(id + ':2') && ids.has(id + ':3') && ids.has(id + ':4'));

  // Never-published articles get an end date for every version at creation.
  await sleep(15);
  const neverStart = new Date().toISOString();
  const never = await post('articles', articleBody('never published v1', 'draft'));
  const neverId = never.targetId;
  const n1 = await endedAt(s.db, 'article_versions', neverId + ':1');
  assert.ok(n1 && n1 >= neverStart);
  await post('articles/' + neverId, { ...articleBody('never published v2', 'draft'), version: 1 }, 'PATCH');
  const n2 = await endedAt(s.db, 'article_versions', neverId + ':2');
  assert.ok(n2);
  ids = new Set((await mod.expiredRoots(s.db, 'knowledge', future)).map((row) => row.id));
  assert.ok(ids.has(neverId + ':1') && ids.has(neverId + ':2'));
});

test('ended dates come only from retention_ends, never an earlier updated_at', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-ended');
  const old = '2000-01-01T00:00:00.000Z';
  await s.db.batch([
    s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,active,updated_at)
      VALUES ('old-inactive','urn:test','old-inactive','Old','requester',0,?)`).bind(old),
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('old-retired','OLD-RETIRED','Old','device','retired','helpdesk',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO saas_licenses
      (id,name,vendor,group_id,seats,cost_per_seat,billing,active,created_at,updated_at)
      VALUES ('old-license','Old license','v','helpdesk',1,0,'monthly',0,?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO reply_templates
      (id,scope,owner_id,group_id,title,body,active,created_by,created_at,updated_by,updated_at)
      VALUES ('old-template','global',NULL,NULL,'t','b',0,'admin',?,'admin',?)`).bind(old, old),
  ]);
  const cutoff = '2010-01-01T00:00:00.000Z';
  for (const [kind, table, id] of [
    ['user', 'users', 'old-inactive'],
    ['asset', 'assets', 'old-retired'],
    ['asset', 'saas_licenses', 'old-license'],
    ['settings', 'reply_templates', 'old-template'],
  ]) {
    const roots = await mod.expiredRoots(s.db, kind, cutoff);
    assert.equal(roots.some((row) => row.table === table && row.id === id), false, `${kind}:${id}`);
  }
});

async function recordFixture(s) {
  const ticket = (await s.db.prepare('SELECT id FROM tickets LIMIT 1').first()).id;
  const old = '2000-01-01T00:00:00.000Z';
  const missing = 'missing-target-id';
  const ops = [];
  for (const suffix of ['ex', 'mi']) {
    const id = 'record-op-' + suffix;
    ops.push(id);
    await s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'test.record','x','h','{}',?,?)`)
      .bind(id, 'op-' + id, 'corr-' + id, old).run();
  }
  const recordStatements = [
    s.db.prepare(`INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,payload,dedupe_key,created_at)
      VALUES ('rec-event-ex','ticket.created','ticket',?,'{}','rec-event-ex',?)`).bind(ticket, old),
    s.db.prepare(`INSERT INTO delivery_events(id,event_type,aggregate_type,aggregate_id,payload,dedupe_key,created_at)
      VALUES ('rec-event-mi','ticket.created','ticket',?,'{}','rec-event-mi',?)`).bind(missing, old),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO delivery_messages
      (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,target_label,
       dedupe_key,status,attempts,next_attempt_at,delivered_at,created_at,updated_at)
      VALUES (?,?, 'email','requester','Req','r@example.test','s','b','ticket',?,'t',?, 'delivered',1,?,?,?,?)`)
      .bind('rec-msg-' + suffix, 'rec-event-' + suffix, suffix === 'ex' ? ticket : missing,
        'rec-msg-' + suffix, old, old, old, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO delivery_event_dispatches
      (event_id,dispatched_at,message_count,consumer_id)
      VALUES (?,?,1,'test')`)
      .bind('rec-event-' + suffix, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO delivery_sink
      (id,message_id,channel,address,subject,body,created_at)
      VALUES (?,?, 'email','r@example.test','s','b',?)`)
      .bind('rec-sink-' + suffix, 'rec-msg-' + suffix, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO delivery_attempts
      (message_id,attempt,consumer_id,outcome,detail,occurred_at)
      VALUES (?,1,'test','delivered','{}',?)`).bind('rec-msg-' + suffix, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO surf_mail_decisions(message_id,event_id)
      VALUES (?,?)`).bind('rec-msg-' + suffix, ops[suffix === 'ex' ? 0 : 1])),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO inbox_reads
      (user_id,target_type,target_id,target_version,event_key,read_at)
      VALUES ('requester','ticket',?,1,'',?)`).bind(suffix === 'ex' ? ticket : missing, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO chat_threads
      (source,user_id,thread_key,target_type,target_id,origin,created_at)
      VALUES ('slack','requester',?,'ticket',?,'intake',?)`)
      .bind('rec-thread-' + suffix, suffix === 'ex' ? ticket : missing, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO integration_jobs
      (id,source,kind,operation_key,request_hash,payload,state,attempts,max_attempts,next_attempt_at,result,
       created_by,created_at,updated_at)
      VALUES (?, 'idp-oidc','user.provision',?,'h',?,'succeeded',1,3,?,'{}','admin',?,?)`)
      .bind('rec-job-' + suffix, 'rec-job-' + suffix,
        JSON.stringify({ localUserId: suffix === 'ex' ? 'requester' : 'missing-user' }),
        old, old, old)),
    ...['ex', 'mi'].map((suffix) => s.db.prepare(`INSERT INTO integration_job_events
      (job_id,kind,actor_id,detail,occurred_at)
      VALUES (?, 'succeeded','admin','{}',?)`)
      .bind('rec-job-' + suffix, old)),
  ];
  await s.db.batch(recordStatements);
  const policyId = 'rec-policy-version';
  const policyOp = ops[0];
  await s.db.prepare(`INSERT INTO policy_versions
    (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
     allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
     reviewer_id,created_at)
    VALUES (?,?,1,'e','title','owner','2000-01-01',NULL,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
    .bind(policyId, 'REC-POL', 'p/' + policyId, 'a'.repeat(64), 'body', 'b'.repeat(64),
      'admin', 'manager', old).run();
  await s.db.prepare(`INSERT INTO policy_review_reads
    (user_id,version_id,seq,event_key,read_at) VALUES ('requester',?,1,'',?)`)
    .bind(policyId, old).run();
  await s.db.prepare(`INSERT INTO asset_contracts
    (id,asset_id,kind,name,contact,expires_on,created_at,updated_at)
    VALUES ('rec-contract','rec-asset','support','c','x','2000-01-01',?,?)`).bind(old, old).run().catch(async () => {
    await s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rec-asset','REC-ASSET','Rec asset','device','in_use','helpdesk',?,?)`).bind(old, old).run();
    await s.db.prepare(`INSERT INTO asset_contracts
      (id,asset_id,kind,name,contact,expires_on,created_at,updated_at)
      VALUES ('rec-contract','rec-asset','support','c','x','2000-01-01',?,?)`).bind(old, old).run();
  });
  await s.db.prepare(`INSERT INTO surf_expiry_mail
    (contract_id,version,recipient,group_id,address,expires_on,event_id,sent_at,subject,body)
    VALUES ('rec-contract',1,'requester','helpdesk','r@example.test','2000-01-01',?,?,'s','b')`)
    .bind(policyOp, old).run();
  const companyId = (await s.db.prepare('SELECT company FROM surf_company WHERE singleton=1').first()).company;
  const monthlyAddress = `requester@${companyId}.example.test`;
  await s.db.batch([
    s.db.prepare("UPDATE delivery_destinations SET address='requester@example.test',active=1 WHERE user_id='requester' AND channel='email'"),
    s.db.prepare(`INSERT INTO report_recipients(user_id,active,version,updated_by,created_at,updated_at)
      VALUES ('requester',1,1,'admin',?,?) ON CONFLICT(user_id) DO UPDATE SET active=1`).bind(old, old),
    s.db.prepare(`INSERT INTO monthly_reports
      (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
      VALUES ('2000-01','{}',0,0,1,'admin',?,?)`).bind(old, policyOp),
    s.db.prepare(`INSERT INTO report_mailings(month,user_id,address,subject,body,sent_at)
      VALUES ('2000-01','requester',?,'s','b',?)`).bind(monthlyAddress, old),
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rec-count-asset','REC-COUNT-ASSET','Count asset','device','in_use','helpdesk',?,?)`).bind(old, old),
    s.db.prepare(`INSERT INTO surf_counts(id,title,opened,created_by)
      VALUES ('rec-campaign','Campaign',?,?)`).bind(old, policyOp),
    s.db.prepare(`INSERT INTO surf_count_items
      (campaign,asset,baseline,expected,status,last_event)
      VALUES ('rec-campaign','rec-count-asset','{}','{}','waiting',?)`).bind(policyOp),
    s.db.prepare(`INSERT INTO surf_count_mail
      (campaign,asset,revision,recipient,address,kind,subject,body,sent,event_id)
      VALUES ('rec-campaign','rec-count-asset',1,'requester','r@example.test','request','s','b',?,?)`)
      .bind(old, policyOp),
  ]);
  return { ticket, missing, old };
}

test('record rows stay uncounted while their original ticket, contract or version exists', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-records');
  const { ticket, missing } = await recordFixture(s);
  const cutoff = '2010-01-01T00:00:00.000Z';
  const roots = await mod.expiredRoots(s.db, 'record', cutoff);
  const pairs = new Set(roots.map((row) => `${row.table}:${row.id}`));
  assert.equal(pairs.has('delivery_events:rec-event-ex'), false);
  assert.ok(pairs.has('delivery_events:rec-event-mi'));
  assert.equal(pairs.has('delivery_messages:rec-msg-ex'), false);
  assert.ok(pairs.has('delivery_messages:rec-msg-mi'));
  assert.equal(pairs.has('inbox_reads:requester:ticket:' + ticket), false);
  assert.ok(pairs.has('inbox_reads:requester:ticket:' + missing));
  assert.equal(pairs.has('chat_threads:slack:requester:rec-thread-ex'), false);
  assert.ok(pairs.has('chat_threads:slack:requester:rec-thread-mi'));
  // Integration jobs have no original ticket: they count from their own end,
  // even while the user they provisioned is still active.
  assert.ok(pairs.has('integration_jobs:rec-job-ex'));
  assert.ok(pairs.has('integration_jobs:rec-job-mi'));
  // Children follow their parent row and are not counted twice.
  for (const table of ['delivery_attempts', 'delivery_sink', 'delivery_event_dispatches',
    'surf_mail_decisions', 'integration_job_events']) {
    assert.equal(roots.some((row) => row.table === table), false, table);
  }
  assert.equal(pairs.has('policy_review_reads:requester:rec-policy-version:1'), false);
  assert.equal(roots.some((row) => row.table === 'surf_expiry_mail'), false);
  assert.equal(roots.some((row) => row.table === 'report_mailings'), false);
  assert.equal(roots.some((row) => row.table === 'surf_count_mail'), false);
});

test('temporary deletion skips payload-less expired drafts and reaches payload rows past the first 500 drafts', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-payloads');
  const admin = await s.login('admin');
  const nowMs = Date.now();
  const past = nowMs - 3_600_000;
  const iso = new Date(nowMs).toISOString();
  const statements = [];
  const addDraft = (id, payload) => {
    statements.push(s.db.prepare(`INSERT INTO surf_request_drafts
      (id,source,client_id,external_ref,correlation_id,initial_hash,item_id,revision,group_id,
       recipient_ref,recipient_id,authz,department,external_fields,created_at,expires_at,updated_at,state,version)
      VALUES (?, 'external','client',?,?,'hash','pc-loan',1,'helpdesk','requester','requester',1,
        '総務','{}',?,?,?,'draft',1)`)
      .bind(id, 'ref-' + id, crypto.randomUUID(), iso, past, iso));
    if (payload) {
      statements.push(s.db.prepare('INSERT INTO surf_draft_payloads(draft_id,answers) VALUES (?,?)')
        .bind(id, '{}'));
    }
  };
  for (let index = 0; index < 505; index += 1) addDraft('a' + String(index).padStart(4, '0'), false);
  for (let index = 0; index < 501; index += 1) addDraft('b' + String(index).padStart(4, '0'), true);
  for (let offset = 0; offset < statements.length; offset += 100) {
    await s.db.batch(statements.slice(offset, offset + 100));
  }
  const scan = await s.call('retention/scan', admin, {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const body = await scan.json();
  assert.equal(body.counts.temporary.counted, 501);
  assert.equal(body.counts.temporary.deleted, 500);
  assert.equal(Number((await s.db.prepare('SELECT count(*) AS n FROM surf_draft_payloads').first()).n), 1);
  assert.equal(Number((await s.db.prepare(
    "SELECT count(*) AS n FROM surf_draft_payloads p JOIN surf_request_drafts d ON d.id=p.draft_id WHERE d.id LIKE 'a%'",
  ).first()).n), 0);
});

test('temporary deleted counts are evaluated in the operations insert batch before deletes', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-batch');
  const session = await sessionFor(s, 'admin');
  const pastSec = Math.floor(Date.now() / 1000) - 3600;
  await s.db.prepare("INSERT INTO local_sessions(token,user_id,expires_at) VALUES ('batch-victim','requester',?)")
    .bind(pastSec).run();
  const real = s.db;
  let externalDeleted = 0;
  const dbProxy = {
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
      const result = await real.batch(statements.map((entry) => entry.__raw));
      const sqls = statements.map((entry) => entry.sql);
      if (sqls.length && sqls.every((sql) => sql.startsWith('SELECT count(*) AS n FROM '))) {
        const deleted = await real.prepare("DELETE FROM local_sessions WHERE token='batch-victim'").run();
        externalDeleted += deleted.meta.changes;
      }
      return result;
    },
  };
  const scan = await directScan(s, {
    now: Date.now(), session, db: dbProxy, company: { id: 'rt-review-batch', mode: 'demo' },
  });
  assert.equal(scan.status, 200);
  const detail = JSON.parse((await real.prepare(
    "SELECT detail FROM operations WHERE action='retention.run' ORDER BY occurred_at DESC LIMIT 1",
  ).first('detail')));
  const remaining = Number((await real.prepare(
    "SELECT count(*) AS n FROM local_sessions WHERE token='batch-victim'",
  ).first('n')));
  const scanDeleted = 1 - remaining - externalDeleted;
  assert.equal(externalDeleted, 0, 'new path has no separate pre-delete count batch');
  assert.equal(detail.temporary.deleted, scanDeleted);
  assert.equal(scan.body.counts.temporary.deleted, detail.temporary.deleted);
});

test('future retention runs are ignored when comparing the clock and the 35-day gap', async (t) => {
  await loadRetention();
  const insertRun = async (s, eventId, occurredAt) => {
    await s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(eventId, 'op-' + eventId, 'corr-' + eventId, occurredAt).run();
  };
  const first = await site(t, 'rt-review-future');
  const firstSession = await sessionFor(first, 'admin');
  await insertRun(first, 'future-run', '2027-06-01T00:00:00.000Z');
  const runNow = await directScan(first, {
    now: '2027-05-01T00:00:00.000Z', session: firstSession,
    company: { id: 'rt-review-future', mode: 'demo' },
  });
  assert.equal(runNow.body.skipped, false);
  assert.ok(runNow.body.counts.ticket);
  assert.equal(Number((await first.db.prepare(
    "SELECT count(*) AS n FROM operations WHERE action='retention.run'").first()).n), 2);

  const second = await site(t, 'rt-review-future2');
  const secondSession = await sessionFor(second, 'admin');
  await insertRun(second, 'future-run-2', '2027-06-01T00:00:00.000Z');
  await insertRun(second, 'old-run', '2027-03-20T00:00:00.000Z');
  const pastSec = Math.floor(Date.parse('2027-04-01T00:00:00.000Z') / 1000);
  await second.db.prepare("INSERT INTO local_sessions(token,user_id,expires_at) VALUES ('future-clock-temp','requester',?)")
    .bind(pastSec).run();
  const skippedDeletion = await directScan(second, {
    now: '2027-05-01T00:00:00.000Z', session: secondSession,
    company: { id: 'rt-review-future2', mode: 'demo' },
  });
  assert.equal(skippedDeletion.body.skipped, false);
  assert.equal(skippedDeletion.body.clockSkipped, true);
  assert.ok(skippedDeletion.body.counts.temporary.counted >= 1);
  assert.equal(skippedDeletion.body.counts.temporary.deleted, 0);
  assert.equal(Number((await second.db.prepare(
    "SELECT count(*) AS n FROM local_sessions WHERE token='future-clock-temp'").first()).n), 1);

  const third = await site(t, 'rt-review-future3');
  const thirdSession = await sessionFor(third, 'admin');
  await insertRun(third, 'future-run-3', '2027-06-01T00:00:00.000Z');
  const arrived = await directScan(third, {
    now: '2027-06-01T03:00:00.000Z', session: thirdSession,
    company: { id: 'rt-review-future3', mode: 'demo' },
  });
  assert.equal(arrived.body.skipped, true);
});

test('retention_run_day is a partial index used by the daily and previous-run queries', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-index');
  const index = await s.db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='index' AND name='retention_run_day'",
  ).first();
  assert.match(index.sql, /WHERE\s+action\s*=\s*'retention\.run'/i);
  const list = (await s.db.prepare("PRAGMA index_list('operations')").all()).results;
  const entry = list.find((row) => row.name === 'retention_run_day');
  assert.equal(Number(entry.partial), 1);
  const plan = async (sql, ...args) => {
    const rows = (await s.db.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...args).all()).results;
    return rows.map((row) => String(row.detail)).join('\n');
  };
  const daily = await plan(`SELECT occurred_at FROM operations
    WHERE action='retention.run' AND occurred_at >= ? AND occurred_at < ? AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`, '2027-01-01T00:00:00Z', '2027-01-02T00:00:00Z', '2027-01-01T03:00:00Z');
  const previous = await plan(`SELECT occurred_at FROM operations
    WHERE action='retention.run' AND occurred_at <= ?
    ORDER BY occurred_at DESC LIMIT 1`, '2027-01-01T03:00:00Z');
  assert.match(daily, /retention_run_day/);
  assert.match(previous, /retention_run_day/);
});

test('asset contract and policy dates are interpreted as Japanese calendar dates', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-jst');
  const assetId = 'jst-asset';
  await s.db.batch([
    s.db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES (?, 'JST-ASSET', 'Asset', 'device', 'in_use', 'helpdesk', '2019-01-01', '2019-01-01')`).bind(assetId),
    s.db.prepare(`INSERT INTO asset_contracts
      (id,asset_id,kind,name,contact,expires_on,created_at,updated_at)
      VALUES ('jst-contract',?,'support','c','x','2020-01-01','2019-01-01','2019-01-01')`).bind(assetId),
  ]);
  const insertPolicy = async (id, code, revision, effective, expires) => {
    await s.db.batch([
      s.db.prepare(`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
         reviewer_id,created_at)
        VALUES (?,?,?,'e','title','owner',?,?,'internal','company',NULL,NULL,0,0,0,'p.txt',?,1,?,?,?,?,?,?)`)
        .bind(id, code, revision, effective, expires, 'p/' + id, 'a'.repeat(64), 'body', 'b'.repeat(64),
          'admin', 'manager', '2019-01-01T00:00:00.000Z'),
      s.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
        VALUES (?,'approved','manager','','2019-01-01T00:00:00.000Z')`).bind(id),
    ]);
  };
  await insertPolicy('jst-policy-exp', 'JST-EXP', 1, '2019-01-01', '2020-01-01');
  await insertPolicy('jst-policy-next-1', 'JST-NEXT', 1, '2019-01-01', null);
  await insertPolicy('jst-policy-next-2', 'JST-NEXT', 2, '2020-01-01', null);

  const beforeContract = await mod.expiredRoots(s.db, 'asset', '2020-01-01T14:59:59.999Z');
  assert.equal(beforeContract.some((row) => row.id === 'jst-contract'), false);
  const atContract = await mod.expiredRoots(s.db, 'asset', '2020-01-01T15:00:00.000Z');
  const contract = atContract.find((row) => row.id === 'jst-contract');
  assert.equal(contract?.ended_at, '2020-01-01T15:00:00.000Z');

  const beforeExpires = await mod.expiredRoots(s.db, 'knowledge', '2020-01-01T14:59:59.999Z');
  assert.equal(beforeExpires.some((row) => row.id === 'jst-policy-exp'), false);
  const atExpires = await mod.expiredRoots(s.db, 'knowledge', '2020-01-01T15:00:00.000Z');
  assert.equal(atExpires.find((row) => row.id === 'jst-policy-exp')?.ended_at, '2020-01-01T15:00:00.000Z');

  const beforeNext = await mod.expiredRoots(s.db, 'knowledge', '2019-12-31T14:59:59.999Z');
  assert.equal(beforeNext.some((row) => row.id === 'jst-policy-next-1'), false);
  const atNext = await mod.expiredRoots(s.db, 'knowledge', '2019-12-31T15:00:00.000Z');
  assert.equal(atNext.find((row) => row.id === 'jst-policy-next-1')?.ended_at, '2019-12-31T15:00:00.000Z');
  assert.equal(atNext.some((row) => row.id === 'jst-policy-next-2'), false);
});

test('every typed table has an end rule and current-state tables are declared as current', async () => {
  await loadRetention();
  const moved = [
    'departments', 'governance_retention_policies', 'surf_app_contacts',
    'surf_mock_deployments', 'surf_mock_devices', 'surf_notice_templates',
    'surf_scim_group_members', 'surf_scim_groups',
  ];
  for (const [table, entry] of Object.entries(mod.TABLE_RETENTION)) {
    if (entry.kind === 'system' || entry.kind === 'current') continue;
    assert.ok(entry.follow && !/^none\b/i.test(entry.follow), `${table} has no end rule: ${entry.follow}`);
  }
  for (const table of moved) {
    assert.equal(mod.TABLE_RETENTION[table]?.kind, 'current', table);
    assert.equal(mod.TABLE_RETENTION[table]?.follow, null, table);
  }
  const { readFile } = await import('node:fs/promises');
  const doc = await readFile(join(root, 'docs/data-retention.md'), 'utf8');
  const currentSection = doc.split('### `current`')[1]?.split('## 全テーブル')[0] ?? '';
  for (const table of moved) assert.ok(currentSection.includes('`' + table + '`'), table);
});

test('OPERATION_REFERENCES matches every foreign key to operations and keeps operations referenced by record rows', async (t) => {
  await loadRetention();
  const s = await site(t, 'rt-review-refs', {
    scheduler: { keys: [{ digest: 'd'.repeat(64), expiresAt: Date.now() + DAY }] },
  });
  const admin = await s.login('admin');
  const tables = (await s.db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all()).results.map((row) => row.name);
  const fk = new Set();
  for (const table of tables) {
    const rows = (await s.db.prepare(`PRAGMA foreign_key_list("${table.replaceAll('"', '""')}")`).all()).results;
    for (const row of rows) if (row.table === 'operations') fk.add(table + '.' + row.from);
  }
  const code = new Set(mod.OPERATION_REFERENCES.map(([table, column]) => table + '.' + column));
  assert.deepEqual([...code].sort(), [...fk].sort());

  const old = '2000-01-01T00:00:00.000Z';
  await s.db.batch([
    s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('record-referenced-op','admin','record-referenced-op','test.record','x','h','{}','c',?)`).bind(old),
    s.db.prepare(`INSERT INTO integration_sync_runs
      (id,source,kind,state,summary,started_at,finished_at,event_id)
      VALUES ('record-sync-run','idp-oidc','test','succeeded','{}',?,?,'record-referenced-op')`).bind(old, old),
  ]);
  const audit = await mod.expiredRoots(s.db, 'audit', '2010-01-01T00:00:00.000Z');
  assert.equal(audit.some((row) => row.id === 'record-referenced-op'), false);
  assert.ok(admin);
});

test('rejected and cancelled request timestamps are not rewritten by handover or sync triggers', async (t) => {
  const s = await site(t, 'rt-review-terminal');
  const cat = await s.db.prepare('SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  const old = '2000-01-01T00:00:00.000Z';
  for (const state of ['rejected', 'cancelled']) {
    const id = 'terminal-' + state;
    await s.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,
       workflow_state,route_json,created_at,updated_at)
      VALUES (?,?,?,'requester','manager','service-owner',1,1,?,?,NULL,?,?)`)
      .bind(id, cat.item_id, cat.revision, state, state, old, old).run();
    await s.db.prepare(`INSERT INTO surf_routing_resets(request_id,version,reason,occurred_at)
      VALUES (?,1,'manager',?)`).bind(id, old).run();
    const row = await s.db.prepare('SELECT updated_at FROM catalog_requests WHERE id=?').bind(id).first();
    assert.equal(row.updated_at, old);
  }
  await s.db.prepare(`UPDATE surf_catalog_owner_policy SET owners='{"pc-loan":["service-owner"]}' WHERE singleton=1`).run();
  for (const state of ['rejected', 'cancelled']) {
    const row = await s.db.prepare('SELECT updated_at FROM catalog_requests WHERE id=?')
      .bind('terminal-' + state).first();
    assert.equal(row.updated_at, old);
  }
});
