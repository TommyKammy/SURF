import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { site } from './company-helpers.mjs';
import enGovernance from '../public/locales/en-governance.js';
import { renderRetentionReport } from '../public/governance-ui.js';

const DAY = 86_400_000;
const digestOf = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');

async function statusFor(t, id, config, monitorKey) {
  const s = await site(t, id, config);
  const headers = { authorization: 'Bearer ' + monitorKey, 'x-surf-runner-company': id };
  const response = await fetch(s.origin + '/api/v1/monitoring/status', { headers });
  assert.equal(response.status, 200, await response.clone().text());
  return { s, body: await response.json(), headers };
}

test('monitoring status reports retention deletion, clock block, failure, pending files and restore marker', async (t) => {
  const id = 'rt-monitor-retention';
  const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
  const jobKey = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 30 * DAY;
  const config = {
    scheduler: { keys: [{ digest: digestOf(id, jobKey), expiresAt }] },
    monitor: { keys: [{ digest: digestOf(id, monitorKey), expiresAt }] },
    retention: { delete: true },
  };
  const { s, body, headers } = await statusFor(t, id, config, monitorKey);
  assert.equal(body.retention.deletion, 'on');
  assert.deepEqual(body.retention, {
    deletion: 'on', clockBlockedAt: null, lastDeletedAt: null, lastFailedAt: null,
    pendingFiles: 0, oldestPendingFileAt: null, restorePending: false,
  });
  const blockedAt = new Date(Date.now() - 60_000).toISOString();
  const deletedAt = new Date(Date.now() - 120_000).toISOString();
  const failedAt = new Date(Date.now() - 30_000).toISOString();
  const queuedAt = new Date(Date.now() - 4 * DAY).toISOString();
  await s.db.batch([
    s.db.prepare(`UPDATE retention_state SET clock_blocked_at=?,last_deleted_at=?,last_failed_at=?,
      restore_pending=1 WHERE singleton=1`).bind(blockedAt, deletedAt, failedAt),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('k-old',?,1,?)`).bind(queuedAt, queuedAt),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('k-new',?,0,NULL)`).bind(new Date().toISOString()),
  ]);
  const changed = await (await fetch(s.origin + '/api/v1/monitoring/status', { headers })).json();
  assert.deepEqual(changed.retention, {
    deletion: 'clock_blocked',
    clockBlockedAt: blockedAt,
    lastDeletedAt: deletedAt,
    lastFailedAt: failedAt,
    pendingFiles: 2,
    oldestPendingFileAt: queuedAt,
    restorePending: true,
  });
});

test('monitoring status reports off when deletion is disabled even with an old clock block row', async (t) => {
  const id = 'rt-monitor-off';
  const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
  const jobKey = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 30 * DAY;
  const config = {
    scheduler: { keys: [{ digest: digestOf(id, jobKey), expiresAt }] },
    monitor: { keys: [{ digest: digestOf(id, monitorKey), expiresAt }] },
    retention: { delete: false },
  };
  const { s, body } = await statusFor(t, id, config, monitorKey);
  assert.equal(body.retention.deletion, 'off');
  await s.db.prepare(`UPDATE retention_state SET clock_blocked_at=? WHERE singleton=1`)
    .bind(new Date().toISOString()).run();
  const after = await (await fetch(s.origin + '/api/v1/monitoring/status', {
    headers: { authorization: 'Bearer ' + monitorKey, 'x-surf-runner-company': id },
  })).json();
  assert.equal(after.retention.deletion, 'off');
});

test('governance retention report exposes modes, automatic deletion and last deletion counts', async (t) => {
  const id = 'rt-gov-retention';
  const s = await site(t, id, {
    scheduler: { keys: [{ digest: 'a'.repeat(64), expiresAt: Date.now() + 30 * DAY }] },
    retention: { delete: true },
  });
  const admin = await s.login('admin');
  const old = new Date(Date.now() - 4000 * DAY).toISOString();
  await s.db.prepare(`INSERT INTO tickets
    (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
     created_at,updated_at,resolved_at,kind)
    VALUES (?,'requester','gov expired','detail','other',1,1,'resolved','helpdesk','admin','',?,?,?,'incident')`)
    .bind(crypto.randomUUID(), old, old, old).run();
  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`).bind(
    crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(),
    new Date(Date.now() - 2 * DAY).toISOString(),
  ).run();
  const scan = await s.call('retention/scan', admin, {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const scanBody = await scan.json();
  assert.equal(scanBody.deletion.state, 'ran');
  const report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.deletion_mode, 'daily');
  assert.ok(report.latest_deleted_at);
  assert.ok(Number(report.latest_deleted_count) >= 1);
  assert.equal(report.policies.every((policy) => policy.deletion_mode === 'daily'), true);
  assert.equal(report.policies.every((policy) => policy.automatic_deletion === true), true);
  const ticket = report.policies.find((policy) => policy.id === 'ticket');
  assert.ok(Number(ticket.deleted_count) >= 1);
  assert.equal(ticket.last_deleted_at, report.latest_deleted_at);
  const html = renderRetentionReport(report);
  assert.match(html, /data-deletion-mode="daily"/);
  assert.match(html, /期限切れのデータを毎日削除します。/);
  assert.match(html, /最後に削除/);
  assert.match(html, /削除済み/);
  assert.equal(enGovernance['期限切れのデータを毎日削除します。'], 'Expired data is deleted every day.');
  assert.equal(enGovernance['最後に削除'], 'Last deleted');

  // With delete off (scheduler present), only temporary data is automatic.
  const offSite = await site(t, 'rt-gov-off', {
    scheduler: { keys: [{ digest: 'b'.repeat(64), expiresAt: Date.now() + 30 * DAY }] },
    retention: { delete: false },
  });
  const offAdmin = await offSite.login('admin');
  const offReport = await (await offSite.call('governance/retention', offAdmin)).json();
  assert.equal(offReport.deletion_mode, 'daily_temporary');
  assert.equal(offReport.policies.find((policy) => policy.id === 'temporary').automatic_deletion, true);
  assert.equal(offReport.policies.find((policy) => policy.id === 'ticket').automatic_deletion, false);

  // Clock-blocked mode disables business automatic deletion and has its own guidance.
  await s.db.prepare(`UPDATE retention_state SET clock_blocked_at=? WHERE singleton=1`)
    .bind(new Date().toISOString()).run();
  const blockedReport = await (await s.call('governance/retention', admin)).json();
  assert.equal(blockedReport.deletion_mode, 'clock_blocked');
  assert.equal(blockedReport.policies.find((policy) => policy.id === 'ticket').automatic_deletion, false);
  assert.equal(blockedReport.policies.find((policy) => policy.id === 'temporary').automatic_deletion, true);
  assert.match(renderRetentionReport(blockedReport), /clockConfirmed/);

  // A scan started without scheduler keys also deletes temporary data.
  const manualSite = await site(t, 'rt-gov-manual', {});
  const manualReport = await (await manualSite.call('governance/retention', await manualSite.login('admin'))).json();
  assert.equal(manualReport.deletion_mode, 'daily_temporary');
  assert.equal(
    enGovernance['時計のずれで、一時データ以外の自動削除を止めています。時計と clockConfirmed の確認をしてください。'],
    'Automatic deletion, except for temporary data, is stopped because of a clock difference. Check the clock and clockConfirmed.',
  );
});

test('governance deletion counts come from the newest run that deleted something', async (t) => {
  const id = 'rt-gov-temp-pref';
  const s = await site(t, id, {
    scheduler: { keys: [{ digest: 'e'.repeat(64), expiresAt: Date.now() + 30 * DAY }] },
    retention: { delete: true },
  });
  const admin = await s.login('admin');
  const now = Date.now();
  const op = (when, action, detail, correlation) => s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,?,?,'h',?,?,?)`).bind(
    crypto.randomUUID(), crypto.randomUUID(), action, 'retention:scan', detail, correlation, when,
  );
  await s.db.batch([
    op(new Date(now - 3 * 60_000).toISOString(), 'retention.run',
      JSON.stringify({ temporary: { counted: 10, deleted: 4 }, ticket: { counted: 1, deleted: 0 } }),
      crypto.randomUUID()),
    op(new Date(now - 2 * 60_000).toISOString(), 'retention.delete',
      JSON.stringify({ ticket: 1, temporary: 7 }), crypto.randomUUID()),
  ]);
  let report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.policies.find((policy) => policy.id === 'temporary').deleted_count, 7);
  assert.equal(report.policies.find((policy) => policy.id === 'ticket').deleted_count, 1);

  await s.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
    VALUES (?,'admin',?,'retention.delete','retention:scan','h',?,?,?)`).bind(
    crypto.randomUUID(), crypto.randomUUID(), JSON.stringify({ ticket: 2, temporary: 0 }),
    crypto.randomUUID(), new Date(now - 60_000).toISOString(),
  ).run();
  report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.policies.find((policy) => policy.id === 'temporary').deleted_count, 0);
  assert.equal(report.policies.find((policy) => policy.id === 'ticket').deleted_count, 2);

  // A later scan that deletes only temporary data, then one that deletes nothing.
  const later = new Date(now - 30_000).toISOString();
  await s.db.batch([
    op(later, 'retention.run', JSON.stringify({ temporary: { counted: 4, deleted: 4 } }), crypto.randomUUID()),
    op(new Date(now - 20_000).toISOString(), 'retention.run',
      JSON.stringify({ temporary: { counted: 0, deleted: 0 } }), crypto.randomUUID()),
  ]);
  report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.latest_deleted_at, later);
  assert.equal(report.latest_deleted_count, 4);
  assert.equal(report.policies.find((policy) => policy.id === 'temporary').deleted_count, 4);
  assert.equal(report.policies.find((policy) => policy.id === 'ticket').deleted_count, 0);
});

test('governance retention reports failure and pending files, respects the auditor window and clears after a clean run', async (t) => {
  const id = 'rt-gov-warning';
  const s = await site(t, id, {
    scheduler: { keys: [{ digest: 'c'.repeat(64), expiresAt: Date.now() + 30 * DAY }] },
    retention: { delete: true },
  });
  const admin = await s.login('admin');
  const failedAt = new Date(Date.now() - 120_000).toISOString();
  await s.db.batch([
    s.db.prepare('UPDATE retention_state SET last_failed_at=? WHERE singleton=1').bind(failedAt),
    s.db.prepare(`INSERT INTO retention_files(object_key,queued_at,attempts,last_attempt_at)
      VALUES ('rt-gov-pending',?,0,NULL)`).bind(new Date().toISOString()),
  ]);
  let report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.last_failed_at, failedAt);
  assert.equal(report.pending_files, 1);
  let html = renderRetentionReport(report);
  assert.match(html, /最後の削除で失敗/);
  assert.match(html, /R2 の削除待ち/);
  assert.equal(enGovernance['最後の削除で失敗'], 'Last deletion failed');
  assert.equal(enGovernance['R2 の削除待ち'], 'Pending R2 deletions');

  const oldFailedAt = new Date(Date.now() - 2 * DAY).toISOString();
  await s.db.prepare('UPDATE retention_state SET last_failed_at=? WHERE singleton=1')
    .bind(oldFailedAt).run();
  const now = Date.now();
  const granted = await s.call('governance/auditors', admin, {
    userId: 'platform-agent', reason: 'window check',
    logFrom: new Date(now - 60_000).toISOString(),
    logTo: new Date(now + 3_600_000).toISOString(),
  });
  assert.equal(granted.status, 201, await granted.clone().text());
  const auditor = await s.login('platform-agent');
  const scoped = await (await s.call('governance/retention', auditor)).json();
  assert.equal(scoped.last_failed_at, null);
  assert.equal(scoped.pending_files, 1);
  report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.last_failed_at, oldFailedAt);

  await s.db.batch([
    s.db.prepare(`INSERT INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'retention.run','retention:scan','h','{}',?,?)`).bind(
      crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(),
      new Date(Date.now() - 2 * DAY).toISOString(),
    ),
    s.db.prepare('UPDATE retention_state SET last_failed_at=? WHERE singleton=1').bind(failedAt),
  ]);
  const scan = await s.call('retention/scan', admin, {});
  assert.equal(scan.status, 200, await scan.clone().text());
  const body = await scan.json();
  assert.equal(body.deletion.state, 'ran');
  assert.equal(body.deletion.failed, 0);
  assert.equal(body.deletion.files.pending, 0);
  report = await (await s.call('governance/retention', admin)).json();
  assert.equal(report.last_failed_at, null);
  assert.equal(report.pending_files, 0);
  html = renderRetentionReport(report);
  assert.doesNotMatch(html, /最後の削除で失敗/);
  assert.doesNotMatch(html, /R2 の削除待ち/);
});
