import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { start } from '../local/runtime.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { runRestoreRetentionDeletion } from '../dist/index.js';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';
import { digestJson } from '../local/backup-common.mjs';
import { tempDir, companyConfig, DAY } from './retention-restore-helpers.mjs';

test('a backup restored with a post-deletion ledger is accepted by deleted cutoffs and expired rows stay gone', async (t) => {
  const id = 'rt-restore-cutoffs';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id);
  const app = await start({ persist: source, company: config, environment: 'development' });
  let appDisposed = false;
  t.after(() => (appDisposed ? undefined : app.mf.dispose()));
  const nowMs = Date.now();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const recent = new Date(nowMs - 60_000).toISOString();
  const attachmentBytes = new Uint8Array([0x61]);
  const attachmentSha = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', attachmentBytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const policyBytes = new Uint8Array([0x62]);
  const policySha = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', policyBytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const sourceBucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await sourceBucket.put('approved/ticket/rt-exp-ticket/rt-exp-attachment', attachmentBytes);
  await sourceBucket.put('policies/rt-exp-policy', policyBytes);
  const cat = await app.db.prepare(
    'SELECT item_id,revision FROM catalog_revisions ORDER BY item_id,revision LIMIT 1').first();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-exp-op','admin','rt-exp-op-op','test.expired','x','h','{}','rt-exp-op-corr',?)`)
      .bind(old),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-keep-op','admin','rt-keep-op-op','test.keep','x','h','{}','rt-keep-op-corr',?)`)
      .bind(recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-exp-delegation-event','admin','rt-exp-delegation-event-op','test.delegation','x','h','{}','rt-exp-delegation-corr',?)`)
      .bind(recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-previous-run','admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), new Date(nowMs - 2 * DAY).toISOString()),
    app.db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      VALUES ('rt-exp-access','admin','test.expired','OK',?)`).bind(old),
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-exp-ticket','requester','expired','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(old, old, old),
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-keep-ticket','requester','keep','detail','other',1,1,'open','helpdesk','admin','',?,?,NULL,'incident')`)
      .bind(recent, recent),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-exp-reply','rt-exp-ticket','admin','public','old reply',?)`).bind(old),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES ('rt-exp-attachment','ticket','rt-exp-ticket','admin','expired.txt','text/plain',1,?,'public','approved',
       'quarantine/ticket/rt-exp-ticket/rt-exp-attachment','approved/ticket/rt-exp-ticket/rt-exp-attachment',
       ?,1,'test',?,?,?,1)`)
      .bind(attachmentSha, attachmentSha, old, old, old),
    app.db.prepare(`INSERT INTO catalog_requests
      (id,item_id,catalog_revision,requester_id,manager_id,owner_id,version,content_version,state,
       ticket_id,created_at,updated_at)
      VALUES ('rt-exp-request',?,?,'requester','manager','service-owner',1,1,'rejected',NULL,?,?)`)
      .bind(cat.item_id, cat.revision, old, old),
    app.db.prepare(`INSERT INTO assets
      (id,asset_tag,name,category,status,group_id,created_at,updated_at)
      VALUES ('rt-exp-asset','RT-EXP-ASSET','expired asset','device','retired','helpdesk',?,?)`)
      .bind(old, old),
    app.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('assets','rt-exp-asset',?)`).bind(old),
    app.db.prepare(`INSERT INTO articles(id,current_version,published_version)
      VALUES ('rt-exp-article',1,NULL)`),
    app.db.prepare(`INSERT INTO article_versions
      (article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES ('rt-exp-article',1,'expired article','other','body','company','admin',?)`).bind(old),
    app.db.prepare(`INSERT INTO policy_versions
      (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
       allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
       reviewer_id,created_at)
      VALUES ('rt-exp-policy','RT-EXP-POL',1,'e','expired policy','owner','2019-01-01',NULL,'internal','company',
       NULL,NULL,0,0,0,'p.txt','policies/rt-exp-policy',1,?,'body',?,'admin','manager',?)`)
      .bind(policySha, 'c'.repeat(64), old),
    app.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
      VALUES ('rt-exp-policy','returned','manager','',?)`).bind(old),
    app.db.prepare(`INSERT INTO policy_review_reads(user_id,version_id,seq,event_key,read_at)
      VALUES ('requester','rt-exp-policy',1,'',?)`).bind(old),
    app.db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,email,job_title,active,manager_id,version,updated_at)
      VALUES ('rt-exp-user','urn:surf:local','rt-exp-user','expired user','agent','IT',NULL,NULL,0,'admin',1,?)`)
      .bind(old),
    app.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('users','rt-exp-user',?)`).bind(old),
    app.db.prepare(`INSERT INTO support_groups(id,name,active,successor_id)
      VALUES ('rt-exp-group','Expired group',0,'helpdesk')`),
    app.db.prepare(`INSERT OR REPLACE INTO retention_ends(table_name,target_id,ended_at)
      VALUES ('support_groups','rt-exp-group',?)`).bind(old),
    app.db.prepare(`INSERT INTO catalog_approval_delegations
      (id,delegator_id,delegate_id,starts_at,ends_at,reason,state,version,created_at,updated_at,event_id)
      VALUES ('rt-exp-delegation','admin','agent',?,?,'old','active',1,?,?,'rt-exp-delegation-event')`)
      .bind(old, new Date(Date.parse(old) + 3_600_000).toISOString(), old, old),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'before retention' });
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  assert.equal(scan.status, 200, await scan.clone().text());
  const scanBody = await scan.json();
  assert.equal(scanBody.deletion.state, 'ran');
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  const ledgerAfter = join(dir, 'ledger-after.json');
  await exportAccessLedger({ source, out: ledgerAfter, company: id });
  const ledger = JSON.parse(await readFile(ledgerAfter, 'utf8'));
  for (const kind of ['audit', 'ticket', 'request', 'asset', 'knowledge', 'settings', 'user']) {
    assert.ok(ledger.retention.deleted_cutoffs[kind], kind);
  }
  await app.mf.dispose();
  appDisposed = true;

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerAfter, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.retention_deleted_operations >= 1);
  assert.ok(plan.counts.retention_deleted_rows.tickets >= 1);
  assert.ok(plan.counts.retention_deleted_rows.replies >= 1);
  assert.ok(plan.counts.retention_deleted_rows.attachments >= 1);
  assert.ok(plan.target_ids.retention_deleted_operations.includes('rt-exp-op'));
  assert.ok(plan.target_ids.retention_deleted_rows.tickets.some((row) => row.id === 'rt-exp-ticket'));
  assert.equal(plan.counts.articles_unpublished, 0);
  assert.equal(plan.counts.groups_updated, 1);
  assert.ok(plan.target_ids.changed_groups.includes('rt-exp-group'));
  assert.equal(await applyAccessApply({ ...options, confirm: plan.plan_sha256 }).then((r) => r.ok), true);
  const restored = await start({ persist: data, company: config, environment: 'development' });
  try {
    for (const [table, column, value] of [
      ['operations', 'event_id', 'rt-exp-op'],
      ['access_events', 'correlation_id', 'rt-exp-access'],
      ['tickets', 'id', 'rt-exp-ticket'],
      ['replies', 'id', 'rt-exp-reply'],
      ['attachments', 'id', 'rt-exp-attachment'],
      ['catalog_requests', 'id', 'rt-exp-request'],
      ['assets', 'id', 'rt-exp-asset'],
      ['articles', 'id', 'rt-exp-article'],
      ['article_versions', 'article_id', 'rt-exp-article'],
      ['policy_versions', 'id', 'rt-exp-policy'],
      ['policy_decisions', 'version_id', 'rt-exp-policy'],
      ['policy_review_reads', 'version_id', 'rt-exp-policy'],
      ['users', 'id', 'rt-exp-user'],
      ['support_groups', 'id', 'rt-exp-group'],
      ['catalog_approval_delegations', 'id', 'rt-exp-delegation'],
    ]) {
      assert.equal(await restored.db.prepare(
        `SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).bind(value).first(), null, table);
    }
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM tickets WHERE id='rt-keep-ticket'").first());
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM operations WHERE event_id='rt-keep-op'").first());
  } finally {
    await restored.mf.dispose();
  }

  // A newer operation missing from the ledger is still a lineage failure.
  const newerLedger = join(dir, 'ledger-newer-op.json');
  const rawNewer = structuredClone(ledger);
  delete rawNewer.sha256;
  rawNewer.operation_ids = rawNewer.operation_ids.filter((item) => item !== 'rt-keep-op');
  rawNewer.retention.deleted_cutoffs.audit = new Date(nowMs - 2000 * DAY).toISOString();
  rawNewer.sha256 = digestJson(rawNewer);
  await writeFile(newerLedger, JSON.stringify(rawNewer, null, 2) + '\n');
  const opTarget = join(dir, 'restored-newer-op');
  await restoreBackup({ backup, target: opTarget });
  await assert.rejects(
    planAccessApply({ data: join(opTarget, 'data'), ledger: newerLedger, actor: 'admin', company: id }),
    (error) => error.code === 'RESTORE_ACCESS_LINEAGE',
  );

  // A newer ticket missing from the ledger is still a retained-data failure.
  const newerTicketLedger = join(dir, 'ledger-newer-ticket.json');
  const rawTicket = structuredClone(ledger);
  delete rawTicket.sha256;
  rawTicket.remaining_ids.retained.tickets.rows = rawTicket.remaining_ids.retained.tickets.rows
    .filter((row) => row.id !== 'rt-keep-ticket');
  rawTicket.retention.deleted_cutoffs.ticket = new Date(nowMs - 2000 * DAY).toISOString();
  rawTicket.sha256 = digestJson(rawTicket);
  await writeFile(newerTicketLedger, JSON.stringify(rawTicket, null, 2) + '\n');
  const ticketTarget = join(dir, 'restored-newer-ticket');
  await restoreBackup({ backup, target: ticketTarget });
  await assert.rejects(
    planAccessApply({ data: join(ticketTarget, 'data'), ledger: newerTicketLedger, actor: 'admin', company: id }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' && error.details?.table === 'tickets',
  );
});

test('retention cutoffs accept expired roots with recent children and reject unresolved or parent-retained rows', async (t) => {
  const id = 'rt-restore-root-cutoffs';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id);
  const app = await start({ persist: source, company: config, environment: 'development' });
  let appDisposed = false;
  t.after(() => (appDisposed ? undefined : app.mf.dispose()));
  const nowMs = Date.now();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const recent = new Date(nowMs - 60_000).toISOString();
  const attachmentId = 'rt-cutoff-attachment';
  const attachmentBytes = new Uint8Array([0x61]);
  const attachmentSha = Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', attachmentBytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(`approved/ticket/rt-cutoff-ticket/${attachmentId}`, attachmentBytes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-cutoff-ticket','requester','expired','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(old, old, old),
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES ('rt-cutoff-keep','requester','keep','detail','other',1,1,'open','helpdesk','admin','',?,?,NULL,'incident')`)
      .bind(recent, recent),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-cutoff-reply','rt-cutoff-ticket','admin','public','after resolution',?)`).bind(recent),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-cutoff-keep-reply','rt-cutoff-keep','admin','public','keep reply',?)`).bind(recent),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES (?,'ticket','rt-cutoff-ticket','admin','late.txt','text/plain',1,?,'public','approved',
       'quarantine/ticket/rt-cutoff-ticket/${attachmentId}','approved/ticket/rt-cutoff-ticket/${attachmentId}',
       ?,1,'test',?,?,?,1)`)
      .bind(attachmentId, attachmentSha, attachmentSha, recent, recent, recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('rt-cutoff-prev','admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), new Date(nowMs - 2 * DAY).toISOString()),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'root cutoffs' });
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const scanBody = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  assert.equal(ledger.remaining_ids.retained.tickets.rows.some((row) => row.id === 'rt-cutoff-ticket'), false);
  assert.equal(ledger.remaining_ids.retained.replies.rows.some((row) => row.id === 'rt-cutoff-reply'), false);
  assert.equal(ledger.remaining_ids.retained.attachments.rows.some((row) => row.id === attachmentId), false);
  await app.mf.dispose();
  appDisposed = true;

  // The expired ticket plus its recent reply and attachment are allowed by the
  // retention root SQL on the restored backup.
  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.retention_deleted_rows.tickets >= 1);
  assert.ok(plan.counts.retention_deleted_rows.replies >= 1);
  assert.ok(plan.counts.retention_deleted_rows.attachments >= 1);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const restored = await start({ persist: data, company: config, environment: 'development' });
  try {
    for (const [table, column, value] of [
      ['tickets', 'id', 'rt-cutoff-ticket'],
      ['replies', 'id', 'rt-cutoff-reply'],
      ['attachments', 'id', attachmentId],
    ]) {
      assert.equal(await restored.db.prepare(
        `SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`).bind(value).first(), null, table);
    }
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM tickets WHERE id='rt-cutoff-keep'").first());
    assert.ok(await restored.db.prepare(
      "SELECT 1 FROM replies WHERE id='rt-cutoff-keep-reply'").first());
  } finally {
    await restored.mf.dispose();
  }

  // At backup time the second ticket was still unresolved, so it cannot be
  // allowed even if the ledger has a ticket cutoff.
  const unresolvedLedger = join(dir, 'ledger-unresolved.json');
  const rawUnresolved = structuredClone(ledger);
  delete rawUnresolved.sha256;
  rawUnresolved.remaining_ids.retained.tickets.rows = rawUnresolved.remaining_ids.retained.tickets.rows
    .filter((row) => row.id !== 'rt-cutoff-keep');
  rawUnresolved.sha256 = digestJson(rawUnresolved);
  await writeFile(unresolvedLedger, JSON.stringify(rawUnresolved, null, 2) + '\n');
  const unresolvedTarget = join(dir, 'restored-unresolved');
  await restoreBackup({ backup, target: unresolvedTarget });
  await assert.rejects(
    planAccessApply({
      data: join(unresolvedTarget, 'data'), ledger: unresolvedLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'tickets' &&
      error.details.ids.includes('rt-cutoff-keep') &&
      /バックアップが保持期間より古い可能性/.test(error.message),
  );

  // The parent ticket remains in the ledger, so a missing reply is rejected
  // even though it is older than its cutoff.
  const parentRetainedLedger = join(dir, 'ledger-parent-retained.json');
  const rawParent = structuredClone(ledger);
  delete rawParent.sha256;
  rawParent.remaining_ids.retained.replies.rows = rawParent.remaining_ids.retained.replies.rows
    .filter((row) => row.id !== 'rt-cutoff-keep-reply');
  rawParent.sha256 = digestJson(rawParent);
  await writeFile(parentRetainedLedger, JSON.stringify(rawParent, null, 2) + '\n');
  const parentTarget = join(dir, 'restored-parent');
  await restoreBackup({ backup, target: parentTarget });
  await assert.rejects(
    planAccessApply({
      data: join(parentTarget, 'data'), ledger: parentRetainedLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'replies' &&
      error.details.ids.includes('rt-cutoff-keep-reply'),
  );

  // The ledger still has the expired ticket, so its reply was not deleted with it.
  const heldLedger = join(dir, 'ledger-held-parent.json');
  const rawHeld = structuredClone(ledger);
  delete rawHeld.sha256;
  rawHeld.remaining_ids.retained.tickets.rows.push({ id: 'rt-cutoff-ticket' });
  rawHeld.sha256 = digestJson(rawHeld);
  await writeFile(heldLedger, JSON.stringify(rawHeld, null, 2) + '\n');
  await assert.rejects(
    planAccessApply({
      data: join(parentTarget, 'data'), ledger: heldLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'replies' &&
      error.details.ids.includes('rt-cutoff-reply'),
  );
});

test('a deleted auditor grant cannot be restored as active with a post-deletion ledger', async (t) => {
  const id = 'rt-restore-grant-gone';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id, { retention: { delete: true, days: { audit: 30 } } });
  const app = await start({ persist: source, company: config, environment: 'development' });
  const nowMs = Date.now();
  const recent = new Date(nowMs - 60_000).toISOString();
  const old = new Date(nowMs - 4000 * DAY).toISOString();
  const grantId = 'rt-restore-grant-id';
  const marker = 'GRANT-SECRET-REASON';
  const grantEvent = crypto.randomUUID();
  const revokeEvent = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.grant',?,'h','{}',?,?)`)
      .bind(grantEvent, crypto.randomUUID(), grantId, crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.revoke',?,'h','{}',?,?)`)
      .bind(revokeEvent, crypto.randomUUID(), grantId, crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES (?,'platform-agent','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z',?,?,?)`)
      .bind(grantId, old, new Date(nowMs + 365 * DAY).toISOString(), marker, grantEvent, old),
  ]);
  // Still running, but a newer grant for the same person is revoked later.
  const supersede = async (grant, at) => {
    const event = crypto.randomUUID();
    await app.db.batch([
      app.db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES (?,'admin',?,'governance.auditor.grant',?,'h','{}',?,?)`)
        .bind(event, crypto.randomUUID(), grant, crypto.randomUUID(), recent),
      app.db.prepare(`INSERT INTO governance_auditor_grants
        (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
        VALUES (?,'manager','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
        .bind(grant, at, new Date(nowMs + 365 * DAY).toISOString(), event, at),
    ]);
  };
  await supersede('rt-grant-older', new Date(nowMs - 3 * DAY).toISOString());
  // In force before and after the backup: applying the ledger leaves it alone.
  const keptEvent = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.grant','rt-grant-kept','h','{}',?,?)`)
      .bind(keptEvent, crypto.randomUUID(), crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES ('rt-grant-kept','requester','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
      .bind(recent, new Date(nowMs + 365 * DAY).toISOString(), keptEvent, recent),
  ]);
  // Expired on its own inside the period: nothing revoked it.
  const expiredEvent = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.grant','rt-expired-grant','h','{}',?,?)`)
      .bind(expiredEvent, crypto.randomUUID(), crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      VALUES ('rt-expired-grant','agent','admin',?,?,'2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','',?,?)`)
      .bind(old, new Date(nowMs - 5 * DAY).toISOString(), expiredEvent, old),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'active auditor grant' });
  await supersede('rt-grant-newer', new Date(nowMs - 2 * DAY).toISOString());
  const newerRevoked = crypto.randomUUID();
  await app.db.batch([
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'governance.auditor.revoke','rt-grant-newer','h','{}',?,?)`)
      .bind(newerRevoked, crypto.randomUUID(), crypto.randomUUID(), recent),
    app.db.prepare(`INSERT INTO governance_auditor_revocations
      (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
      VALUES ('rt-newer-revoked','rt-grant-newer','manager','admin',?,'',?,?)`)
      .bind(recent, newerRevoked, recent),
  ]);
  await app.db.prepare(`INSERT INTO governance_auditor_revocations
    (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
    VALUES ('rt-restore-grant-revoked',?, 'platform-agent','admin',?,?,?,?)`)
    .bind(grantId, old, marker, revokeEvent, old).run();
  await app.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
    .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(),
      new Date(nowMs - 2 * DAY).toISOString()).run();
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const scanBody = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  assert.equal(await app.db.prepare(
    'SELECT 1 FROM governance_auditor_grants WHERE id=?').bind(grantId).first(), null);
  assert.equal(await app.db.prepare(
    'SELECT 1 FROM governance_auditor_revocations WHERE grant_id=?').bind(grantId).first(), null);
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  const ledgerText = await readFile(ledgerPath, 'utf8');
  const ledger = JSON.parse(ledgerText);
  assert.equal(ledger.tables.governance_auditor_grants.rows.some(
    (row) => row.id === grantId), false);
  assert.equal(ledgerText.includes(marker), false);
  await app.mf.dispose();

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.auditor_revocations_added >= 1);
  assert.ok(plan.target_ids.auditor_revocations_added.includes(grantId));
  assert.equal(plan.target_ids.auditor_revocations_added.includes('rt-grant-kept'), false);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const restored = await start({ persist: data, company: config, environment: 'development' });
  try {
    for (const sql of ['SELECT 1 FROM governance_auditor_grants WHERE id=?',
      'SELECT 1 FROM governance_auditor_revocations WHERE grant_id=?']) {
      assert.equal(await restored.db.prepare(sql).bind(grantId).first(), null);
    }
    assert.equal(await restored.db.prepare(
      'SELECT 1 FROM governance_auditor_revocations WHERE grant_id=?').bind('rt-expired-grant').first(), null);
    assert.ok(await restored.db.prepare(
      'SELECT 1 FROM governance_auditor_grants WHERE id=?').bind('rt-expired-grant').first());
    // The older grant stays as a record, but does not become the one in force.
    assert.ok(await restored.db.prepare(
      'SELECT 1 FROM governance_auditor_grants WHERE id=?').bind('rt-grant-older').first());
    assert.ok((await restored.db.prepare(
      'SELECT revoked_at FROM governance_auditor_revocations WHERE grant_id=?')
      .bind('rt-grant-older').first()).revoked_at >= recent);
    const platform = await fetch(restored.url.origin + '/api/v1/local/login', {
      method: 'POST', headers: { origin: restored.url.origin, 'content-type': 'application/json' },
      body: JSON.stringify({ persona: 'platform-agent' }),
    });
    assert.equal(platform.status, 200, await platform.clone().text());
    const status = await fetch(restored.url.origin + '/api/v1/governance/status', {
      headers: { cookie: platform.headers.get('set-cookie').split(';')[0] },
    });
    assert.equal(status.status, 200, await status.clone().text());
    assert.equal((await status.json()).auditor.granted, false);
  } finally {
    await restored.mf.dispose();
  }
});

test('restore retention deletion uses the later of current and restored cutoffs for extended periods', async (t) => {
  const id = 'rt-restore-extended-cutoff';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id, { retention: { delete: true, days: { ticket: 30 } } });
  const app = await start({ persist: source, company: config, environment: 'development' });
  const nowMs = Date.now();
  const old = new Date(nowMs - 60 * DAY).toISOString();
  const ticketId = 'rt-extended-ticket';
  const attachmentId = 'rt-extended-attachment';
  const objectKey = 'approved/ticket/' + ticketId + '/' + attachmentId;
  const bytes = new TextEncoder().encode('extended cutoff attachment');
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const bucket = await app.mf.getR2Bucket('ATTACHMENTS');
  await bucket.put(objectKey, bytes);
  await app.db.batch([
    app.db.prepare(`INSERT INTO tickets
      (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
       created_at,updated_at,resolved_at,kind)
      VALUES (?,'requester','old ticket','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
      .bind(ticketId, old, old, old),
    app.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES ('rt-extended-reply',?,'admin','public','old reply',?)`).bind(ticketId, old),
    app.db.prepare(`INSERT INTO attachments
      (id,target_type,target_id,uploader_id,filename,content_type,byte_size,sha256,visibility,status,
       staging_key,object_key,inspected_sha256,inspected_size,scanner,created_at,inspected_at,promoted_at,version)
      VALUES (?,'ticket',?,'admin','old.txt','text/plain',?,?,'public','approved',?,?,?,?,'test',?,?,?,1)`)
      .bind(attachmentId, ticketId, bytes.length, digest,
        'quarantine/ticket/' + ticketId + '/' + attachmentId, objectKey, digest, bytes.length, old, old, old),
    app.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`)
      .bind(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(),
        new Date(nowMs - 2 * DAY).toISOString()),
  ]);
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'before short deletion' });
  const login = await fetch(app.url.origin + '/api/v1/local/login', {
    method: 'POST', headers: { origin: app.url.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ persona: 'admin' }),
  });
  assert.equal(login.status, 200, await login.clone().text());
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const scan = await fetch(app.url.origin + '/api/v1/retention/scan', {
    method: 'POST',
    headers: {
      origin: app.url.origin, cookie, 'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: '{}',
  });
  const scanBody = await scan.json();
  assert.equal(scan.status, 200, JSON.stringify(scanBody));
  assert.equal(scanBody.deletion.failed, 0, JSON.stringify(scanBody.deletion));
  assert.equal(await app.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketId).first(), null);
  assert.equal(await app.db.prepare('SELECT 1 FROM replies WHERE ticket_id=?').bind(ticketId).first(), null);
  assert.equal(await app.db.prepare('SELECT 1 FROM attachments WHERE target_id=?').bind(ticketId).first(), null);
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
  assert.ok(ledger.retention.deleted_cutoffs.ticket);
  await app.mf.dispose();

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  await applyAccessApply({ ...options, confirm: plan.plan_sha256 });
  const extended = {
    ...config, retention: { delete: true, days: { ticket: 1825 } },
  };
  const restored = await start({ persist: data, company: extended, environment: 'development' });
  try {
    const state = await restored.db.prepare(
      'SELECT restore_pending FROM retention_state WHERE singleton=1').first();
    assert.equal(Number(state.restore_pending), 0);
    assert.equal(await restored.db.prepare('SELECT 1 FROM tickets WHERE id=?').bind(ticketId).first(), null);
    assert.equal(await restored.db.prepare('SELECT 1 FROM replies WHERE ticket_id=?').bind(ticketId).first(), null);
    assert.equal(await restored.db.prepare('SELECT 1 FROM attachments WHERE target_id=?').bind(ticketId).first(), null);
    assert.equal(Number((await restored.db.prepare(
      'SELECT count(*) AS n FROM retention_files').first()).n), 0);
    const restoredBucket = await restored.mf.getR2Bucket('ATTACHMENTS');
    assert.equal(await restoredBucket.get(objectKey), null);
  } finally {
    await restored.mf.dispose();
  }
});

test('restore accepts policy revisions deleted over several passes and rejects a held revision in the ledger', async (t) => {
  const id = 'rt-restore-policy-multi';
  const dir = await tempDir(t);
  const source = join(dir, 'source');
  const config = companyConfig(id);
  const app = await start({ persist: source, company: config, environment: 'development' });
  const old = new Date(Date.now() - 4000 * DAY).toISOString();
  const sourceBucket = await app.mf.getR2Bucket('ATTACHMENTS');
  const digestOf = async (bytes) => Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  ).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const insertPolicy = async (versionId, code, revision, effective, expires) => {
    const bytes = new TextEncoder().encode('policy original ' + versionId);
    const body = '第1条 本文 ' + versionId;
    const bodySha = await digestOf(new TextEncoder().encode(body));
    const key = 'policies/' + versionId;
    await sourceBucket.put(key, bytes);
    await app.db.batch([
      app.db.prepare(`INSERT INTO policy_versions
        (id,code,revision,edition,title,owner,effective,expires,classification,audience,department_id,group_id,
         allow_ai,allow_external,allow_reply,filename,object_key,byte_size,sha256,body,body_sha256,author_id,
         reviewer_id,created_at)
        VALUES (?,?,?,'e','title','owner',?,?,'internal','company',NULL,NULL,0,0,0,'p.txt',?,?,?,?,?,?,?,?)`)
        .bind(versionId, code, revision, effective, expires, key, bytes.length, await digestOf(bytes),
          body, bodySha, 'admin', 'manager', old),
      app.db.prepare(`INSERT INTO policy_decisions(version_id,outcome,actor_id,reason,decided_at)
        VALUES (?,'approved','manager','',?)`).bind(versionId, old),
    ]);
  };
  await insertPolicy('rt-mp-a1', 'RT-MULTI-A', 1, '2019-01-01', null);
  await insertPolicy('rt-mp-a2', 'RT-MULTI-A', 2, '2020-01-01', '2021-01-01');
  await insertPolicy('rt-mp-b1', 'RT-MULTI-B', 1, '2019-01-01', null);
  await insertPolicy('rt-mp-b2', 'RT-MULTI-B', 2, '2020-01-01', null);
  await insertPolicy('rt-mp-b3', 'RT-MULTI-B', 3, '2021-01-01', '2022-01-01');
  // The citing draft expired and went first; the backup still has both.
  await app.db.prepare(`INSERT INTO article_drafts
    (id,author_id,title,category,body,visibility,status,created_at,updated_at,policy_links)
    VALUES ('rt-mp-draft','admin','t','c','body','company','draft',?,?,?)`).bind(old, old,
    JSON.stringify([{ id: 'rt-mp-a1', code: 'RT-MULTI-A', revision: 1, ordinal: 1, sha: 'b'.repeat(64), article: '' }])).run();
  await app.mf.dispose();
  const backup = join(dir, 'backup');
  await createBackup({ source, destination: backup, label: 'all policy revisions' });
  const cleanup = await start({ persist: source, company: config, environment: 'development' });
  await cleanup.db.prepare(`UPDATE retention_state SET restore_pending=1 WHERE singleton=1`).run();
  const bucket = await cleanup.mf.getR2Bucket('ATTACHMENTS');
  await runRestoreRetentionDeletion({
    db: cleanup.db, company: { ...config }, bucket, now: Date.now(),
  });
  assert.equal(Number((await cleanup.db.prepare(
    'SELECT count(*) AS n FROM policy_versions WHERE code LIKE \'RT-MULTI-%\'').first()).n), 0);
  const ledgerPath = join(dir, 'ledger.json');
  await exportAccessLedger({ source, out: ledgerPath, company: id });
  await cleanup.mf.dispose();

  const target = join(dir, 'restored');
  await restoreBackup({ backup, target });
  const data = join(target, 'data');
  const options = { data, ledger: ledgerPath, actor: 'admin', company: id };
  const plan = await planAccessApply(options);
  assert.ok(plan.counts.retention_deleted_rows.policy_versions >= 5,
    JSON.stringify(plan.counts.retention_deleted_rows));

  const heldLedger = join(dir, 'ledger-held.json');
  const raw = JSON.parse(await readFile(ledgerPath, 'utf8'));
  const entry = raw.remaining_ids.retained.policy_versions;
  entry.rows = [
    { id: 'rt-mp-a1' }, { id: 'rt-mp-a2' }, { id: 'rt-mp-b1' }, { id: 'rt-mp-b3' },
  ];
  entry.columns = [...new Set([...(entry.columns ?? []), 'id'])];
  delete raw.sha256;
  raw.sha256 = digestJson(raw);
  await writeFile(heldLedger, JSON.stringify(raw, null, 2) + '\n');
  const heldTarget = join(dir, 'restored-held');
  await restoreBackup({ backup, target: heldTarget });
  await assert.rejects(
    planAccessApply({
      data: join(heldTarget, 'data'), ledger: heldLedger, actor: 'admin', company: id,
    }),
    (error) => error.code === 'RESTORE_ACCESS_RETAINED_DATA_MISSING' &&
      error.details?.table === 'policy_versions' &&
      error.details.ids.includes('rt-mp-b2') &&
      !error.details.ids.includes('rt-mp-a1') &&
      !error.details.ids.includes('rt-mp-a2') &&
      !error.details.ids.includes('rt-mp-b1') &&
      !error.details.ids.includes('rt-mp-b3'),
  );
});
