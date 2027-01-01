import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile as execFileCallback, spawn, spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { companyOptions } from '../local/company.mjs';
import { companyFromEnv } from '../local/company-env.mjs';
import { issueSchedulerKey } from '../local/scheduler-key.mjs';
import { withDataCopy, withPersistence } from '../local/backup-snapshot.mjs';
import { createBackup } from '../local/backup.mjs';
import { restoreBackup } from '../local/restore.mjs';
import { exportAccessLedger, planAccessApply, applyAccessApply } from '../local/restore-access.mjs';
import { seal, unseal } from '../local/company-vault.mjs';
import { site, temporary } from './company-helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const startScript = join(root, 'local/start.mjs');
const runnerScript = join(root, 'local/delivery-runner.mjs');
const keyScript = join(root, 'local/scheduler-key.mjs');
const DAY = 86_400_000;
const HOUR = 3_600_000;
const execFile = promisify(execFileCallback);
const digestOf = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');
const newKey = () => 'surf_job_v1_' + randomBytes(32).toString('hex');

function dueMonth(ms = Date.now()) {
  const JST = 9 * HOUR;
  const local = new Date(ms + JST);
  const current = `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`;
  const monthStart = (month) => {
    const [year, number] = month.split('-').map(Number);
    return Date.UTC(year, number - 1, 1) - JST;
  };
  const shift = (month, by) => {
    const [year, number] = month.split('-').map(Number);
    const date = new Date(Date.UTC(year, number - 1 + by, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  return ms >= monthStart(current) + 9 * HOUR ? shift(current, -1) : shift(current, -2);
}

function cleanEnv(overrides = {}) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    TMPDIR: process.env.TMPDIR ?? '',
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    ...overrides,
  };
}

async function launchScheduled(t, {
  id = 'alpha', config = {}, persist = false, keys = null,
} = {}) {
  const entries = keys ?? [{ key: newKey(), expiresAt: Date.now() + HOUR }];
  const scheduler = {
    keys: entries.map(({ key, expiresAt }) => ({
      digest: digestOf(id, key), expiresAt,
    })),
  };
  const s = await site(t, id, { ...config, scheduler }, persist);
  return { ...s, key: entries[0].key, keys: entries, scheduler };
}

async function scheduledRaw(s, path, {
  key = s.key, body, headers = {}, method = 'POST', operation, omitKey = false, omitRunner = false,
  company = s.id,
} = {}) {
  const merged = { ...headers };
  if (!omitKey) merged.authorization = 'Bearer ' + key;
  if (!omitRunner) merged['x-surf-runner-company'] ??= company;
  if (method !== 'GET' && method !== 'HEAD') {
    merged['content-type'] ??= 'application/json';
    merged['idempotency-key'] ??= operation ?? randomUUID();
  }
  return fetch(s.origin + '/api/v1/scheduled/' + path, {
    method,
    headers: merged,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function scheduled(s, path, body = {}, options = {}) {
  const response = await scheduledRaw(s, path, { ...options, body });
  const value = await response.json();
  assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(value)}`);
  return value;
}

async function login(s, persona) {
  return s.login(persona);
}

const first = (s, sql, ...args) => s.db.prepare(sql).bind(...args).first();
const all = async (s, sql, ...args) => (await s.db.prepare(sql).bind(...args).all()).results;
const count = async (s, sql, ...args) => Number((await first(s, sql, ...args)).n ?? 0);

async function noSecretInDatabase(s, secrets) {
  const tables = await all(s,
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`);
  for (const { name } of tables) {
    const rows = await all(s, `SELECT * FROM "${String(name).replaceAll('"', '""')}"`);
    const text = JSON.stringify(rows);
    for (const secret of secrets) {
      assert.equal(text.includes(secret), false, `secret leaked in table ${name}`);
    }
  }
}

async function waitFor(check, timeout, message) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(typeof message === 'function' ? message() : message);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

test('SURF_SCHEDULER settings, key issuance and startup refusal', async (t) => {
  const good = { digest: 'a'.repeat(64), expiresAt: Date.now() + HOUR };
  const normalized = companyOptions({ id: 'alpha', mode: 'locked', scheduler: { keys: [good] } });
  assert.deepEqual(normalized.scheduler, { keys: [good] });
  const invalid = [
    { keys: [] },
    { keys: [good], extra: true },
    { keys: [good, { digest: 'b'.repeat(64), expiresAt: good.expiresAt }, { digest: 'c'.repeat(64), expiresAt: good.expiresAt }] },
    { keys: [good, good] },
    { keys: [{ ...good, digest: good.digest.toUpperCase() }] },
    { keys: [{ ...good, extra: 1 }] },
    { keys: [{ ...good, expiresAt: 0 }] },
    { keys: [{ ...good, expiresAt: 1.5 }] },
    { keys: [{ ...good, expiresAt: Number.MAX_SAFE_INTEGER + 1 }] },
    { keys: 'bad' },
  ];
  for (const scheduler of invalid) {
    assert.throws(() => companyOptions({ id: 'alpha', mode: 'locked', scheduler }),
      /Invalid SURF scheduler settings/);
  }
  assert.throws(() => companyFromEnv({ SURF_SCHEDULER: '{"keys":[]}' }),
    /SURF_COMPANY_ID is required for company settings/);

  const dir = await temporary(t);
  await mkdir(join(dir, 'keys'), { mode: 0o700 });
  const file = join(dir, 'keys', 'alpha.key');
  const expiry = new Date(Date.now() + 2 * DAY).toISOString();
  const result = await execFile(process.execPath, [keyScript, 'alpha', expiry, file]);
  const issued = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(issued).sort(), ['digest', 'expiresAt']);
  assert.equal(issued.expiresAt, Date.parse(expiry));
  const key = await readFile(file, 'utf8');
  assert.match(key, /^surf_job_v1_[a-f0-9]{64}$/);
  assert.equal(issued.digest, digestOf('alpha', key));
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(result.stdout.includes(key), false);
  assert.equal(result.stderr.includes(key), false);
  const before = await readFile(file, 'utf8');
  await assert.rejects(execFile(process.execPath, [keyScript, 'alpha', expiry, file]));
  assert.equal(await readFile(file, 'utf8'), before);
  await assert.rejects(execFile(process.execPath, [
    keyScript, 'alpha', new Date(Date.now() - 1000).toISOString(), join(dir, 'past.key'),
  ]));
  await assert.rejects(execFile(process.execPath, [
    keyScript, 'alpha', new Date(Date.now() + 367 * DAY).toISOString(), join(dir, 'long.key'),
  ]));
  await assert.rejects(execFile(process.execPath, [
    keyScript, 'Alpha', expiry, join(dir, 'bad-company.key'),
  ]));
  await assert.rejects(execFile(process.execPath, [
    keyScript, 'alpha', '2027-02-30T00:00:00Z', join(dir, 'bad-date.key'),
  ]));
  const direct = await issueSchedulerKey({
    company: 'alpha', expiresAt: Date.now() + HOUR, output: join(dir, 'direct.key'),
  });
  assert.equal((await stat(join(dir, 'direct.key'))).mode & 0o777, 0o600);
  assert.equal(direct.digest, digestOf('alpha', await readFile(join(dir, 'direct.key'), 'utf8')));

  // Invalid startup settings are refused before any listener opens.
  const persist = join(dir, 'data');
  const badStart = spawnSyncStart(cleanEnv({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
    SURF_SCHEDULER: JSON.stringify({ keys: [good], extra: true }),
    SURF_SCHEDULER_KEY_FILE: file,
  }));
  assert.equal(badStart.status, 1);
  assert.match(badStart.stderr, /Invalid SURF scheduler settings/);
  assert.equal(badStart.stdout, '');
  await assert.rejects(stat(persist), (error) => error.code === 'ENOENT');

  const scheduler = JSON.stringify({ keys: [{ digest: issued.digest, expiresAt: issued.expiresAt }] });
  for (const [label, overrides, pattern] of [
    ['missing file', { SURF_SCHEDULER: scheduler, SURF_SCHEDULER_KEY_FILE: '' }, /SURF_SCHEDULER_KEY_FILE/],
    ['missing setting', { SURF_SCHEDULER: scheduler, SURF_SCHEDULER_KEY_FILE: join(dir, 'none.key') }, /読み取れません/],
    ['different key', { SURF_SCHEDULER: JSON.stringify({ keys: [{ digest: 'b'.repeat(64), expiresAt: Date.now() + HOUR }] }) }, /一致しません/],
    ['expired key', { SURF_SCHEDULER: JSON.stringify({ keys: [{ digest: issued.digest, expiresAt: Date.now() - 1000 }] }) }, /期限切れ/],
  ]) {
    const result = spawnSyncStart(cleanEnv({
      SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
      ...overrides,
      ...('SURF_SCHEDULER_KEY_FILE' in overrides ? {} : { SURF_SCHEDULER_KEY_FILE: file }),
    }));
    assert.equal(result.status, 1, label);
    assert.match(result.stderr, pattern, `${label}: ${result.stderr}`);
    assert.equal(result.stdout, '', label);
    assert.equal(result.stdout.includes(key) || result.stderr.includes(key), false, label);
    assert.equal(result.stderr.includes(issued.digest), false, label);
  }

  const loose = join(dir, 'loose.key');
  await writeFile(loose, await readFile(file, 'utf8'), { mode: 0o644 });
  await chmod(loose, 0o644);
  const looseResult = spawnSyncStart(cleanEnv({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: persist,
    SURF_SCHEDULER: scheduler, SURF_SCHEDULER_KEY_FILE: loose,
  }));
  assert.equal(looseResult.status, 1);
  assert.match(looseResult.stderr, /SURF_SCHEDULER_KEY_FILE/);
  assert.equal(looseResult.stdout.includes(await readFile(loose, 'utf8')), false);

  // A pre-existing scheduler row without the local migration ledger is not overwritten.
  const existingPersist = join(dir, 'existing');
  const withoutScheduler = await start({
    environment: 'production', persist: existingPersist,
    company: { id: 'alpha', mode: 'locked' },
  });
  await withoutScheduler.mf.dispose();
  await withPersistence(existingPersist, {}, async ({ db }) => {
    await db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department,active)
      VALUES ('system-scheduler','existing','existing','既存','requester',NULL,0)`).run();
  });
  const existing = spawnSyncStart(cleanEnv({
    SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0', SURF_PERSIST: existingPersist,
    SURF_SCHEDULER: scheduler, SURF_SCHEDULER_KEY_FILE: file,
  }));
  assert.equal(existing.status, 1);
  assert.match(existing.stderr, /既に存在する/);
  assert.equal(existing.stdout, '');
  assert.equal(existing.stderr.includes(key) || existing.stderr.includes(issued.digest), false);
});

function spawnSyncStart(env, timeout = 15000) {
  return spawnSync(process.execPath, [startScript], {
    cwd: root, env, encoding: 'utf8', timeout,
  });
}

test('each dedicated scheduled endpoint changes data as system-scheduler', async (t) => {
  // SLA alerts
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const requester = await login(s, 'requester');
    const created = await s.call('tickets', requester, {
      title: '定時のSLAアラート', description: '期限超過を確認します。', category: 'other', impact: 3, urgency: 3,
    });
    assert.equal(created.status, 201, await created.clone().text());
    const ticketId = (await created.json()).targetId;
    const old = new Date(Date.now() - 10 * DAY).toISOString();
    await s.db.prepare(`UPDATE tickets SET created_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
      .bind(old, old, ticketId).run();
    await s.db.prepare(`UPDATE ticket_sla SET created_at = ?, updated_at = ? WHERE ticket_id = ?`)
      .bind(old, old, ticketId).run();
    const result = await scheduled(s, 'sla-alerts');
    assert.ok(Array.isArray(result.alerts) && result.alerts.some((alert) => alert.ticketId === ticketId),
      JSON.stringify(result));
    assert.ok(await count(s, 'SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?', ticketId) > 0);
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'sla.alert.scan'`), 1);
    const cursor = await first(s, `SELECT id FROM ticket_sla_scan_cursors WHERE id = 'global'`);
    assert.ok(cursor);
    assert.equal((await s.call('audit', admin)).status, 200);
  }

  // Idle automation
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const requester = await login(s, 'requester');
    const current = await (await s.call('automation', admin)).json();
    const rule = {
      id: randomUUID(), name: '定時の放置ルール', enabled: true, trigger: 'ticket.idle', stop: false,
      conditions: { categories: ['account'], assigned: 'unassigned', idleMinutes: 30 },
      actions: { priority: 2 },
    };
    const saved = await s.call('automation/draft', admin, { version: current.draft.version, rules: [rule] }, 'PUT');
    assert.equal(saved.status, 200, await saved.clone().text());
    const draft = await saved.json();
    const published = await s.call('automation/publish', admin, { draftVersion: draft.draft.version });
    assert.equal(published.status, 201, await published.clone().text());
    const created = await s.call('tickets', requester, {
      title: '定時の自動化対象', description: '放置します。', category: 'account', impact: 3, urgency: 3,
    });
    assert.equal(created.status, 201);
    const ticketId = (await created.json()).targetId;
    const old = new Date(Date.now() - 2 * HOUR).toISOString();
    await s.db.prepare('UPDATE tickets SET updated_at = ?, assignee_id = NULL WHERE id = ?').bind(old, ticketId).run();
    const result = await scheduled(s, 'automation');
    assert.ok(result.applied >= 1, JSON.stringify(result));
    assert.equal(await count(s, 'SELECT count(*) AS n FROM automation_runs WHERE ticket_id = ?', ticketId), 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'automation.scan'`), 1);
    const row = await first(s, 'SELECT priority FROM tickets WHERE id = ?', ticketId);
    assert.equal(row.priority, 2);
    // Two overlapping scans apply the rule to the next idle ticket once.
    const next = await s.call('tickets', requester, {
      title: '同時に走査する対象', description: '放置します。', category: 'account', impact: 3, urgency: 3,
    });
    assert.equal(next.status, 201);
    const nextId = (await next.json()).targetId;
    await s.db.prepare('UPDATE tickets SET updated_at = ?, assignee_id = NULL WHERE id = ?').bind(old, nextId).run();
    const responses = await Promise.all([
      scheduledRaw(s, 'automation', { body: {} }), scheduledRaw(s, 'automation', { body: {} }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await count(s, 'SELECT count(*) AS n FROM automation_runs WHERE ticket_id = ?', nextId), 1);
  }

  // Draflow
  {
    const s = await launchScheduled(t, { config: { intake: true } });
    const admin = await login(s, 'admin');
    const requester = await login(s, 'requester');
    const read = await (await s.call('automation/draflow?id=new', admin)).json();
    const { draft, catalog } = read;
    const condition = catalog.events[0].rules.find((rule) => rule.id === 'category-network');
    const definition = { ...draft, event: 'open', wait: undefined, condition, arguments: { body: { value: '定時のご案内' } } };
    const published = await s.call('automation/draflow/publish', admin, {
      id: definition.id, version: 0, definition,
    });
    assert.equal(published.status, 200, await published.clone().text());
    const created = await s.call('tickets', requester, {
      title: 'Draflowの定時案内', description: 'ネットワークの確認です。', topic: 'network',
      impact: 2, urgency: 2, intakeVersion: '1',
    });
    assert.equal(created.status, 201, await created.clone().text());
    const ticketId = (await created.json()).targetId;
    const result = await scheduled(s, 'draflow');
    assert.ok(result.processed >= 1, JSON.stringify(result));
    assert.equal(await count(s, `SELECT count(*) AS n FROM replies
      WHERE ticket_id = ? AND author_id = 'admin' AND body = '定時のご案内'`, ticketId), 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'draflow.run' AND target_id = ?`, ticketId), 1);
    // A failed job is moved back in the queue, then two overlapping scans run it once.
    const next = await s.call('tickets', requester, {
      title: 'Draflowの失敗と再試行', description: 'ネットワークの確認です。', topic: 'network',
      impact: 2, urgency: 2, intakeVersion: '1',
    });
    assert.equal(next.status, 201, await next.clone().text());
    const nextId = (await next.json()).targetId;
    await s.db.prepare(`CREATE TRIGGER fail_reply BEFORE INSERT ON replies
      BEGIN SELECT RAISE(ABORT, 'reply failure fixture'); END`).run();
    assert.equal((await scheduledRaw(s, 'draflow', { body: {} })).status, 500);
    const failedJob = await first(s, 'SELECT status,last_failure_ms FROM surf_df_jobs WHERE ticket_id = ?', nextId);
    assert.equal(failedJob.status, 'pending');
    assert.ok(failedJob.last_failure_ms > 0, JSON.stringify(failedJob));
    await s.db.prepare('DROP TRIGGER fail_reply').run();
    const responses = await Promise.all([
      scheduledRaw(s, 'draflow', { body: {} }), scheduledRaw(s, 'draflow', { body: {} }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await count(s, `SELECT count(*) AS n FROM replies
      WHERE ticket_id = ? AND body = '定時のご案内'`, nextId), 1);
  }

  // Scheduled tickets
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const today = (offset = 0) => new Date(Date.now() + 9 * HOUR + offset * DAY).toISOString().slice(0, 10);
    const created = await s.call('schedules', admin, {
      name: '定時の定期起票', kind: 'recurring', title: '{date} の点検', description: '点検します。',
      category: 'software', ticketKind: 'request', impact: 2, urgency: 2, groupId: 'helpdesk',
      assigneeId: 'agent', frequency: 'daily', every: 1, time: '00:00', startsOn: today(-10),
      skipIfOpen: true,
    });
    assert.equal(created.status, 201, await created.clone().text());
    const scheduleId = (await created.json()).targetId;
    const midnight = Math.floor((Date.now() + 9 * HOUR) / DAY) * DAY - 9 * HOUR - DAY;
    await s.db.prepare('UPDATE ticket_schedules SET next_run_at = ? WHERE id = ?')
      .bind(new Date(midnight).toISOString(), scheduleId).run();
    const result = await scheduled(s, 'schedules');
    const runs = result.runs.filter((run) => run.scheduleId === scheduleId);
    assert.equal(runs.length, 1, JSON.stringify(result));
    assert.equal(runs[0].outcome, 'created');
    assert.equal(await count(s, 'SELECT count(*) AS n FROM tickets WHERE id = ?', runs[0].ticketId), 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'schedule.scan'`), 1);
  }

  // Absence handover
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    await s.db.batch([
      s.db.prepare(`INSERT INTO support_groups (id,name) VALUES ('fieldops','現場サポート')`),
      s.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES
        ('field-a','urn:surf:local','field-a','現場 一郎','agent','IT'),
        ('field-b','urn:surf:local','field-b','現場 二郎','agent','IT')`),
      s.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('field-a','fieldops'),('field-b','fieldops')`),
    ]);
    const requester = await login(s, 'requester');
    const createdTicket = await s.call('tickets', requester, {
      title: '不在の振り替え対象', description: '担当を移します。', category: 'other', impact: 3, urgency: 3,
    });
    assert.equal(createdTicket.status, 201);
    const ticketId = (await createdTicket.json()).targetId;
    await s.db.prepare(`UPDATE tickets SET group_id = 'fieldops', assignee_id = 'field-a', version = version + 1 WHERE id = ?`)
      .bind(ticketId).run();
    const now = Date.now();
    const createdAbsence = await s.call('absences', admin, {
      userId: 'field-a', standInId: 'field-b',
      startsAt: new Date(now + HOUR).toISOString(), endsAt: new Date(now + DAY).toISOString(),
      reason: '定時の振り替え', handover: true,
    });
    assert.equal(createdAbsence.status, 201, await createdAbsence.clone().text());
    const absenceId = (await createdAbsence.json()).targetId;
    // Start it in the past so the periodic scan performs the handover itself.
    await s.db.prepare('UPDATE agent_absences SET starts_at = ? WHERE id = ?')
      .bind(new Date(now - HOUR).toISOString(), absenceId).run();
    const result = await scheduled(s, 'absences');
    const item = result.absences.find((entry) => entry.id === absenceId);
    assert.ok(item && item.started && item.moved === 1, JSON.stringify(result));
    assert.equal((await first(s, 'SELECT assignee_id FROM tickets WHERE id = ?', ticketId)).assignee_id, 'field-b');
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'absence.scan'`), 1);
  }

  // Monthly report
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const result = await scheduled(s, 'monthly-report');
    assert.equal(result.fixed, true, JSON.stringify(result));
    const row = await first(s, 'SELECT generated_by,automatic FROM monthly_reports WHERE month = ?', result.month);
    assert.deepEqual(row, { generated_by: 'system-scheduler', automatic: 1 });
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'report.monthly'`), 1);
    const read = await (await s.call('reports/monthly?month=' + result.month, admin)).json();
    assert.equal(read.fixed.generatedBy, '定時の処理');
  }

  // Deliveries and approved work jobs
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const requester = await login(s, 'requester');
    const agent = await login(s, 'agent');
    const created = await s.call('tickets', requester, {
      title: '定時の配送対象', description: '通知と作業を実行します。', category: 'other', impact: 2, urgency: 2,
    });
    assert.equal(created.status, 201);
    const ticketId = (await created.json()).targetId;
    const jobResponse = await s.call(`tickets/${ticketId}/work-jobs`, agent, {
      kind: 'local_notice', summary: '定時の承認済み作業', payload: {},
    });
    assert.equal(jobResponse.status, 201, await jobResponse.clone().text());
    const jobId = (await jobResponse.json()).job.id;
    const approved = await s.call(`work-jobs/${jobId}/approve`, admin, {
      version: 1, decision: 'approve', reason: '定時の承認',
    });
    assert.equal(approved.status, 200, await approved.clone().text());
    const result = await scheduled(s, 'deliveries', { limit: 100 });
    assert.ok(result.notifications.delivered >= 1, JSON.stringify(result));
    assert.equal((await first(s, 'SELECT state FROM delivery_work_jobs WHERE id = ?', jobId)).state, 'succeeded');
    assert.ok(await count(s, 'SELECT count(*) AS n FROM delivery_sink') >= 1);
    assert.ok(await count(s, `SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'delivery.process'`) >= 1);
    assert.equal(await count(s, 'SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ? AND ticket_id = ?', jobId, ticketId), 1);
  }
});

test('scheduled endpoints with no targets add no operations', async (t) => {
  const dir = await temporary(t);
  const key = newKey();
  const entry = { digest: digestOf('empty', key), expiresAt: Date.now() + HOUR };
  const persist = join(dir, 'data');
  const app = await start({
    environment: 'production', persist,
    company: { id: 'empty', mode: 'locked', scheduler: { keys: [entry] } },
  });
  let closed = false;
  t.after(async () => {
    if (!closed) await app.mf.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  const s = { ...app, id: 'empty', origin: app.url.origin, key };
  // The due month is already fixed in this fixture; no other target exists.
  const month = dueMonth();
  await app.db.prepare(`INSERT INTO monthly_reports
    (month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
    VALUES (?, '{}', 0, 0, 1, 'system-scheduler', ?, ?)`)
    .bind(month, new Date().toISOString(), randomUUID()).run();
  const before = await count(s, 'SELECT count(*) AS n FROM operations');
  const calls = [
    ['sla-alerts', {}], ['automation', {}], ['draflow', {}], ['schedules', {}], ['absences', {}],
    ['monthly-report', {}], ['deliveries', { limit: 10 }],
  ];
  for (const [path, body] of calls) {
    const response1 = await scheduledRaw(s, path, { body });
    assert.equal(response1.status, 200, path);
    const response2 = await scheduledRaw(s, path, { body });
    assert.equal(response2.status, 200, path);
  }
  assert.equal(await count(s, 'SELECT count(*) AS n FROM operations'), before);
  assert.equal(before, 0);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM delivery_messages'), 0);
  await app.mf.dispose();
  closed = true;
});

test('scheduled authentication rejects invalid keys, company, cookie and method and never stores secrets', async (t) => {
  const s = await launchScheduled(t);
  const admin = await login(s, 'admin');
  const requester = await login(s, 'requester');
  const created = await s.call('tickets', requester, {
    title: '拒否試験の対象', description: '変更されないこと。', category: 'other', impact: 3, urgency: 3,
  });
  assert.equal(created.status, 201);
  const ticketId = (await created.json()).targetId;
  const old = new Date(Date.now() - 10 * DAY).toISOString();
  await s.db.prepare('UPDATE tickets SET created_at = ?, updated_at = ? WHERE id = ?').bind(old, old, ticketId).run();
  await s.db.prepare('UPDATE ticket_sla SET created_at = ?, updated_at = ? WHERE ticket_id = ?').bind(old, old, ticketId).run();
  const before = {
    operations: await count(s, 'SELECT count(*) AS n FROM operations'),
    alerts: await count(s, 'SELECT count(*) AS n FROM ticket_sla_alerts'),
    tickets: await count(s, 'SELECT count(*) AS n FROM tickets'),
    events: await count(s, 'SELECT count(*) AS n FROM access_events'),
  };
  const otherKey = newKey();
  const cases = [];
  // no key
  cases.push(await scheduledRaw(s, 'sla-alerts', { body: {}, key: null, omitKey: true }));
  // wrong key
  cases.push(await scheduledRaw(s, 'sla-alerts', { body: {}, key: newKey() }));
  // another company's key
  cases.push(await scheduledRaw(s, 'sla-alerts', { body: {}, key: otherKey }));
  // expired: a matching key whose configured expiry has passed.
  const expiredKeyForAlpha = newKey();
  const expiredApp = await start({
    environment: 'production', persist: false,
    company: {
      id: 'expired-co', mode: 'locked',
      scheduler: { keys: [{ digest: digestOf('expired-co', expiredKeyForAlpha), expiresAt: Date.now() - 1000 }] },
    },
  });
  t.after(() => expiredApp.mf.dispose());
  const expiredResponse = await fetch(expiredApp.url.origin + '/api/v1/scheduled/sla-alerts', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + expiredKeyForAlpha, 'x-surf-runner-company': 'expired-co',
      'content-type': 'application/json', 'idempotency-key': randomUUID(),
    },
    body: '{}',
  });
  assert.equal(expiredResponse.status, 401);
  const expiredBody = await expiredResponse.json();
  assert.ok(expiredBody.correlationId);
  // header mismatch / missing
  cases.push(await scheduledRaw(s, 'sla-alerts', { body: {}, company: 'bravo' }));
  cases.push(await scheduledRaw(s, 'sla-alerts', { body: {}, omitRunner: true }));
  // cookie with a valid key
  cases.push(await scheduledRaw(s, 'sla-alerts', {
    body: {}, headers: { cookie: admin },
  }));
  // wrong body fields
  const badBody = await scheduledRaw(s, 'sla-alerts', { body: { automatic: true } });
  assert.equal(badBody.status, 400);
  const badLimit = await scheduledRaw(s, 'deliveries', { body: { limit: 101 } });
  assert.equal(badLimit.status, 400);
  const extraLimit = await scheduledRaw(s, 'automation', { body: { limit: 10 } });
  assert.equal(extraLimit.status, 400);
  const caseTexts = [];
  for (const response of cases) {
    assert.equal(response.status, 401, await response.clone().text());
    const text = await response.clone().text();
    caseTexts.push(text);
    assert.equal(text.includes(digestOf('alpha', s.key)), false);
    const body = JSON.parse(text);
    assert.ok(body.correlationId);
    const row = await first(s, 'SELECT action, reason_code FROM access_events WHERE correlation_id = ?', body.correlationId);
    assert.equal(row?.action, 'scheduler.auth');
    assert.ok(['SCHEDULER_AUTH_INVALID', 'SCHEDULER_AUTH_LIMIT'].includes(row.reason_code));
    assert.equal(JSON.stringify(row).includes(s.key), false);
    assert.equal(JSON.stringify(row).includes(digestOf('alpha', s.key)), false);
  }
  // GET on a listed path and an unlisted scheduled path are refused as 404.
  const getResponse = await scheduledRaw(s, 'sla-alerts', { method: 'GET', omitKey: false });
  assert.equal(getResponse.status, 404);
  const getBody = await getResponse.json();
  assert.ok(await first(s, 'SELECT 1 AS x FROM access_events WHERE correlation_id = ?', getBody.correlationId));
  const unknown = await scheduledRaw(s, 'unknown', { body: {} });
  assert.equal(unknown.status, 404);
  const unknownBody = await unknown.json();
  assert.ok(await first(s, 'SELECT 1 AS x FROM access_events WHERE correlation_id = ?', unknownBody.correlationId));
  // A screen session (admin cookie) cannot call the dedicated route.
  const cookieResponse = await s.call('scheduled/sla-alerts', admin, {});
  assert.equal(cookieResponse.status, 401);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM operations'), before.operations);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM ticket_sla_alerts'), before.alerts);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM tickets'), before.tickets);
  assert.ok(await count(s, 'SELECT count(*) AS n FROM access_events') > before.events);
  await noSecretInDatabase(s, [s.key, digestOf('alpha', s.key), otherKey, digestOf('alpha', otherKey)]);
  for (const text of caseTexts) assert.equal(text.includes(s.key), false);
});

test('auth failure rate limit follows the existing 10-per-minute window', async (t) => {
  const s = await launchScheduled(t);
  const responses = [];
  for (let index = 0; index < 14; index += 1) {
    const response = await scheduledRaw(s, 'sla-alerts', { body: {}, key: newKey() });
    responses.push({ status: response.status, body: await response.json() });
  }
  assert.equal(responses.filter((entry) => entry.status === 401).length, 10);
  assert.equal(responses.filter((entry) => entry.status === 429).length, 4);
  assert.ok(responses.filter((entry) => entry.status === 429).every((entry) => entry.body.code === 'SCHEDULER_AUTH_LIMIT'));
  const rows = await all(s, `SELECT reason_code FROM access_events WHERE action = 'scheduler.auth'`);
  assert.equal(rows.filter((row) => row.reason_code === 'SCHEDULER_AUTH_INVALID').length, 10);
  assert.equal(rows.filter((row) => row.reason_code === 'SCHEDULER_AUTH_LIMIT').length, 1);
  await noSecretInDatabase(s, [s.key, digestOf('alpha', s.key)]);
});

test('dedicated key is refused with 403 on every non-scheduled entrypoint', async (t) => {
  const { ENTRYPOINTS } = await loadEntrypoints();
  const s = await launchScheduled(t, { config: { intake: true } });
  const samples = {
    uuid: 'a0000000-0000-4000-8000-000000000001', directory: 'agent', item: 'onboarding',
    source: 'okta', chatSource: 'slack', category: 'network', clause: '1', slaPolicy: '1',
    uuid36: 'b0000000-0000-4000-8000-000000000001', number: '1', anyId: 'a0000000-0000-4000-8000-000000000001',
    company: 'alpha', safeId: 'support:a0000000-0000-4000-8000-000000000001',
    eventId: 'ticket-created:a0000000-0000-4000-8000-000000000001', scim: 'user-1', scimRest: 'User',
    rest: 'x', staticFile: 'app.js',
  };
  const concrete = (path) => path.replace(/\{([A-Za-z0-9]+)\}/g, (_, name) => samples[name]);
  const entries = ENTRYPOINTS.filter((entry) => entry.auth !== 'scheduler-key');
  assert.ok(entries.length > 300);
  for (const entry of entries) {
    const response = await fetch(s.origin + concrete(entry.path), {
      method: entry.method,
      headers: {
        authorization: 'Bearer ' + s.key,
        'x-surf-runner-company': s.id,
        ...(entry.method !== 'GET' && entry.method !== 'HEAD' ? { origin: s.origin } : {}),
      },
    });
    assert.equal(response.status, 403, `${entry.method} ${entry.path}`);
    if (entry.method !== 'HEAD') {
      assert.equal((await response.json()).code, 'FORBIDDEN', `${entry.method} ${entry.path}`);
    }
  }
});

async function loadEntrypoints() {
  const built = await build({
    entryPoints: [join(root, 'src/entrypoints.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

test('two concurrent scheduled requests apply once for alerts, schedules, absences, monthly and deliveries', async (t) => {
  // Schedule creation once.
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const today = (offset = 0) => new Date(Date.now() + 9 * HOUR + offset * DAY).toISOString().slice(0, 10);
    const created = await s.call('schedules', admin, {
      name: '同時実行の定期起票', kind: 'recurring', title: '{date} の点検', description: '同時実行',
      category: 'software', ticketKind: 'request', impact: 2, urgency: 2, groupId: 'helpdesk',
      assigneeId: 'agent', frequency: 'daily', every: 1, time: '00:00', startsOn: today(-10), skipIfOpen: false,
    });
    assert.equal(created.status, 201);
    const id = (await created.json()).targetId;
    const midnight = Math.floor((Date.now() + 9 * HOUR) / DAY) * DAY - 9 * HOUR;
    await s.db.prepare('UPDATE ticket_schedules SET next_run_at = ? WHERE id = ?')
      .bind(new Date(midnight).toISOString(), id).run();
    const responses = await Promise.all([
      scheduledRaw(s, 'schedules', { body: {} }), scheduledRaw(s, 'schedules', { body: {} }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await count(s, 'SELECT count(*) AS n FROM ticket_schedule_runs WHERE schedule_id = ?', id), 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM tickets WHERE title LIKE '%の点検'`), 1);
  }

  // SLA alert / notification once.
  {
    const s = await launchScheduled(t);
    const requester = await login(s, 'requester');
    const created = await s.call('tickets', requester, {
      title: '同時実行のSLA', description: '通知は1回です。', category: 'other', impact: 3, urgency: 3,
    });
    assert.equal(created.status, 201);
    const id = (await created.json()).targetId;
    const old = new Date(Date.now() - 10 * DAY).toISOString();
    await s.db.batch([
      s.db.prepare('UPDATE tickets SET created_at = ?, updated_at = ? WHERE id = ?').bind(old, old, id),
      s.db.prepare('UPDATE ticket_sla SET created_at = ?, updated_at = ? WHERE ticket_id = ?').bind(old, old, id),
    ]);
    const responses = await Promise.all([
      scheduledRaw(s, 'sla-alerts', { body: {} }), scheduledRaw(s, 'sla-alerts', { body: {} }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await count(s, 'SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?', id) >= 1, true);
    const alerts = await count(s, `SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ? AND target = 'first_response' AND kind = 'overdue'`, id);
    assert.equal(alerts, 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM delivery_events
      WHERE aggregate_id = ? AND event_type = 'ticket.sla.alert' AND json_extract(payload,'$.target') = 'first_response'
        AND json_extract(payload,'$.kind') = 'overdue'`, id), 1);
  }

  // Absence handover once.
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    await s.db.batch([
      s.db.prepare(`INSERT INTO support_groups (id,name) VALUES ('concurrent','同時実行')`),
      s.db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department) VALUES
        ('con-a','urn:surf:local','con-a','同時 一','agent','IT'),
        ('con-b','urn:surf:local','con-b','同時 二','agent','IT')`),
      s.db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES ('con-a','concurrent'),('con-b','concurrent')`),
    ]);
    const requester = await login(s, 'requester');
    const ticket = await s.call('tickets', requester, {
      title: '同時実行の振り替え', description: '1回だけ移します。', category: 'other', impact: 3, urgency: 3,
    });
    assert.equal(ticket.status, 201);
    const ticketId = (await ticket.json()).targetId;
    await s.db.prepare(`UPDATE tickets SET group_id = 'concurrent', assignee_id = 'con-a', version = version + 1 WHERE id = ?`)
      .bind(ticketId).run();
    const now = Date.now();
    const absence = await s.call('absences', admin, {
      userId: 'con-a', standInId: 'con-b', startsAt: new Date(now + HOUR).toISOString(),
      endsAt: new Date(now + DAY).toISOString(), handover: true,
    });
    assert.equal(absence.status, 201);
    const absenceId = (await absence.json()).targetId;
    await s.db.prepare('UPDATE agent_absences SET starts_at = ? WHERE id = ?')
      .bind(new Date(now - HOUR).toISOString(), absenceId).run();
    const responses = await Promise.all([
      scheduledRaw(s, 'absences', { body: {} }), scheduledRaw(s, 'absences', { body: {} }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await count(s, 'SELECT count(*) AS n FROM absence_handovers WHERE absence_id = ?', absenceId), 1);
    assert.equal((await first(s, 'SELECT assignee_id FROM tickets WHERE id = ?', ticketId)).assignee_id, 'con-b');
    assert.equal((await first(s, 'SELECT moved FROM agent_absences WHERE id = ?', absenceId)).moved, 1);
  }

  // Monthly report once.
  {
    const s = await launchScheduled(t);
    const responses = await Promise.all([
      scheduledRaw(s, 'monthly-report', { body: {} }), scheduledRaw(s, 'monthly-report', { body: {} }),
      scheduledRaw(s, 'monthly-report', { body: {} }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    assert.equal(await count(s, 'SELECT count(*) AS n FROM monthly_reports'), 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM operations
      WHERE action = 'report.monthly' AND actor_id = 'system-scheduler'`), 1);
  }

  // Delivery / work jobs once.
  {
    const s = await launchScheduled(t);
    const admin = await login(s, 'admin');
    const requester = await login(s, 'requester');
    const agent = await login(s, 'agent');
    const created = await s.call('tickets', requester, {
      title: '同時実行の配送', description: '1回だけ配送します。', category: 'other', impact: 2, urgency: 2,
    });
    assert.equal(created.status, 201);
    const ticketId = (await created.json()).targetId;
    const job = await s.call(`tickets/${ticketId}/work-jobs`, agent, {
      kind: 'local_notice', summary: '同時実行の承認済み作業', payload: {},
    });
    assert.equal(job.status, 201);
    const jobId = (await job.json()).job.id;
    await s.call(`work-jobs/${jobId}/approve`, admin, { version: 1, decision: 'approve', reason: '承認' });
    const responses = await Promise.all([
      scheduledRaw(s, 'deliveries', { body: { limit: 100 } }),
      scheduledRaw(s, 'deliveries', { body: { limit: 100 } }),
    ]);
    for (const response of responses) assert.equal(response.status, 200, await response.clone().text());
    // Each request claims work under its own name.
    const consumers = await Promise.all(responses.map(async (response) => (await response.clone().json()).fanout.consumer));
    assert.equal(new Set(consumers).size, 2, JSON.stringify(consumers));
    assert.equal((await first(s, 'SELECT state FROM delivery_work_jobs WHERE id = ?', jobId)).state, 'succeeded');
    assert.equal(await count(s, 'SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?', jobId), 1);
    const messages = await count(s, 'SELECT count(*) AS n FROM delivery_messages WHERE target_id = ?', ticketId);
    assert.ok(messages >= 1);
    assert.equal(await count(s, `SELECT count(*) AS n FROM delivery_sink s
      JOIN delivery_messages m ON m.id = s.message_id WHERE m.target_id = ?`, ticketId), messages);
    assert.equal(await count(s, 'SELECT count(*) AS n FROM delivery_work_job_results WHERE job_id = ?', jobId), 1);
  }
});

test('scheduler keys rotate with two keys and removing the old one rejects only the old key', async (t) => {
  const dir = await temporary(t);
  const persist = join(dir, 'data');
  const oldKey = newKey();
  const newKeyValue = newKey();
  const oldExpiry = Date.now() + 2 * HOUR;
  const newExpiry = Date.now() + 2 * DAY;
  const s1 = await launchScheduled(t, {
    persist, keys: [
      { key: oldKey, expiresAt: oldExpiry },
      { key: newKeyValue, expiresAt: newExpiry },
    ],
  });
  assert.equal((await scheduledRaw(s1, 'deliveries', { key: oldKey, body: { limit: 10 } })).status, 200);
  assert.equal((await scheduledRaw(s1, 'deliveries', { key: newKeyValue, body: { limit: 10 } })).status, 200);
  await s1.close();
  const s2 = await site(t, 'alpha', {
    scheduler: { keys: [{ digest: digestOf('alpha', newKeyValue), expiresAt: newExpiry }] },
  }, persist);
  const oldResponse = await scheduledRaw({ ...s2, key: newKeyValue }, 'deliveries', { key: oldKey, body: { limit: 10 } });
  assert.equal(oldResponse.status, 401);
  const newResponse = await scheduledRaw({ ...s2, key: newKeyValue }, 'deliveries', { key: newKeyValue, body: { limit: 10 } });
  assert.equal(newResponse.status, 200, await newResponse.clone().text());
});

test('scheduled writes stop when the key expires or the company run changes mid-flight', async (t) => {
  const s = await launchScheduled(t);
  const admin = await login(s, 'admin');
  const requester = await login(s, 'requester');
  const created = await s.call('tickets', requester, {
    title: '途中で無効になる試験', description: '書き込まれないこと。', category: 'other', impact: 3, urgency: 3,
  });
  assert.equal(created.status, 201);
  const ticketId = (await created.json()).targetId;
  const old = new Date(Date.now() - 10 * DAY).toISOString();
  await s.db.batch([
    s.db.prepare('UPDATE tickets SET created_at = ?, updated_at = ? WHERE id = ?').bind(old, old, ticketId),
    s.db.prepare('UPDATE ticket_sla SET created_at = ?, updated_at = ? WHERE ticket_id = ?').bind(old, old, ticketId),
  ]);
  const appRow = await first(s, 'SELECT run FROM surf_company WHERE singleton=1');
  const actorRow = await first(s, `SELECT authz_version FROM users WHERE id = 'system-scheduler'`);
  const company = companyOptions({
    id: 'alpha', mode: 'demo', scheduler: s.scheduler,
  });
  company.run = appRow.run;
  const api = await loadScheduledBridge();
  const makeCtx = ({ expiresAt = Date.now() + HOUR, request, company: ctxCompany = company, correlation = randomUUID() } = {}) => ({
    db: s.db,
    actor: { id: 'system-scheduler', role: 'admin', name: '定時の処理', department: null, authz_version: Number(actorRow.authz_version) },
    request: request ?? new Request(s.origin + '/api/v1/scheduled/deliveries', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ automatic: true, limit: 10 }),
    }),
    correlation,
    session: `scheduler:${correlation}`,
    company: ctxCompany,
    scheduler: { expiresAt },
  });
  const operationsBefore = await count(s, 'SELECT count(*) AS n FROM operations');
  await assert.rejects(() => api.scanTicketSlaAlerts(makeCtx({ expiresAt: Date.now() - 1 }), { manual: false }),
    (error) => error.status === 403);
  await assert.rejects(() => api.deliveryProcess(makeCtx({ expiresAt: Date.now() - 1 })),
    (error) => error.status === 403);
  await assert.rejects(() => api.scanTicketSlaAlerts(makeCtx({
    company: { ...company, run: 'changed' },
  }), { manual: false }), (error) => error.status === 403);
  await assert.rejects(() => api.deliveryProcess(makeCtx({
    company: { ...company, run: 'changed' },
  })), (error) => error.status === 403);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM ticket_sla_alerts WHERE ticket_id = ?', ticketId), 0);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM operations'), operationsBefore);
  // commit() itself verifies the same three conditions in the write batch.
  await s.db.prepare('CREATE TABLE scheduler_probe(x TEXT)').run();
  const probe = (ctx) => (event) => [api.statement(ctx,
    `INSERT INTO scheduler_probe(x) SELECT 'probe' WHERE EXISTS
      (SELECT 1 FROM operations WHERE event_id = ?)`, event)];
  await assert.rejects(() => api.commit(makeCtx({ expiresAt: Date.now() - 1 }), {
    action: 'scheduler.probe', target: 'probe', input: [],
    gate: 'SELECT 1', gateArgs: [],
    write: probe(makeCtx()),
  }), (error) => error.status === 409);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM scheduler_probe'), 0);
  await assert.rejects(() => api.commit(makeCtx({ company: { ...company, run: 'changed' } }), {
    action: 'scheduler.probe', target: 'probe', input: [],
    gate: 'SELECT 1', gateArgs: [],
    write: probe(makeCtx()),
  }), (error) => error.status === 409);
  assert.equal(await count(s, 'SELECT count(*) AS n FROM scheduler_probe'), 0);
  const validCtx = makeCtx();
  await api.commit(validCtx, {
    action: 'scheduler.probe', target: 'probe', input: [],
    gate: 'SELECT 1', gateArgs: [],
    write: probe(validCtx),
  });
  assert.equal(await count(s, 'SELECT count(*) AS n FROM scheduler_probe'), 1);
  assert.equal((await first(s, `SELECT actor_id FROM operations WHERE action = 'scheduler.probe'`)).actor_id, 'system-scheduler');
  assert.equal((await s.call('audit', admin)).status, 200);
});

async function loadScheduledBridge() {
  const source = [
    `export { commit, statement } from ${JSON.stringify(join(root, 'src/store.ts'))};`,
    `export { scanTicketSlaAlerts } from ${JSON.stringify(join(root, 'src/ticket-sla.ts'))};`,
    `export { deliveryProcess } from ${JSON.stringify(join(root, 'src/delivery.ts'))};`,
  ].join('\n');
  const built = await build({
    stdin: { contents: source, resolveDir: root, loader: 'ts' },
    bundle: true, platform: 'node', format: 'esm', write: false,
  });
  const url = 'data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64');
  return import(url);
}

test('the scheduler user is hidden from screen APIs, cannot be changed or selected, and stays out of admin counts', async (t) => {
  const s = await launchScheduled(t);
  const admin = await login(s, 'admin');
  const row = await first(s, `SELECT id,issuer,subject,name,role,active,department,email
    FROM users WHERE id = 'system-scheduler'`);
  assert.deepEqual(row, {
    id: 'system-scheduler', issuer: 'surf-system', subject: 'scheduler', name: '定時の処理',
    role: 'requester', active: 0, department: null, email: null,
  });
  for (const status of ['', 'active', 'inactive']) {
    const list = await (await s.call('users' + (status ? '?status=' + status : ''), admin)).json();
    assert.equal(JSON.stringify(list).includes('system-scheduler'), false, status);
    assert.equal(JSON.stringify(list).includes('定時の処理'), false, status);
  }
  const search = await (await s.call('users?q=' + encodeURIComponent('定時'), admin)).json();
  assert.equal(search.users.length, 0);
  assert.equal((await s.call('users/system-scheduler', admin)).status, 404);
  assert.equal((await s.call('users/system-scheduler/impact', admin)).status, 404);
  assert.equal((await s.call('users/system-scheduler', admin, { version: 1, role: 'admin' }, 'PATCH')).status, 404);
  assert.equal((await s.call('users/system-scheduler/identity', admin, {
    version: 1, external_id: 'scheduler', reason: '試験',
  }, 'PUT')).status, 404);

  const creationAttempts = [
    ['groups/helpdesk', { add_member_ids: ['system-scheduler'] }, 'PATCH'],
    ['groups', { name: '定時候補の試験', member_ids: ['system-scheduler'] }, 'POST'],
  ];
  for (const [path, body, method] of creationAttempts) {
    const response = await s.call(path, admin, body, method);
    assert.ok([400, 403, 409].includes(response.status), `${path}: ${response.status}`);
  }
  const now = Date.now();
  const absence = await s.call('absences', admin, {
    userId: 'system-scheduler', standInId: 'agent',
    startsAt: new Date(now + HOUR).toISOString(), endsAt: new Date(now + 2 * HOUR).toISOString(),
  });
  assert.ok([400, 403, 404, 409].includes(absence.status));
  const delegation = await s.call('approval-delegations', admin, {
    delegateId: 'system-scheduler', startsAt: new Date(now + HOUR).toISOString(),
    endsAt: new Date(now + 2 * HOUR).toISOString(), reason: '試験',
  });
  assert.ok([400, 403, 409].includes(delegation.status));
  const recipient = await s.call('reports/monthly/recipients/system-scheduler', admin, {
    active: true, version: null,
  }, 'PUT');
  assert.ok([400, 403, 409].includes(recipient.status));
  const grant = await s.call('governance/auditors', admin, {
    userId: 'system-scheduler', reason: '試験',
    logFrom: '2026-01-01T00:00:00.000Z', logTo: '2999-01-01T00:00:00.000Z',
  });
  assert.equal(grant.status, 400);
  const review = await s.call('governance/reviews', admin, {
    title: '定時の利用者を選べない', periodFrom: '2026-12-01T00:00:00.000Z',
    periodTo: '2026-12-31T23:59:59.999Z', supervisorId: 'admin',
  });
  assert.equal(review.status, 201);
  const reviewId = (await review.json()).review.id;
  const snapshot = await s.call(`governance/reviews/${reviewId}/snapshot`, admin, {
    userIds: ['system-scheduler'],
  });
  assert.equal(snapshot.status, 400);
  const validSnapshot = await s.call(`governance/reviews/${reviewId}/snapshot`, admin, {
    userIds: ['requester', 'agent'],
  });
  assert.equal(validSnapshot.status, 200, await validSnapshot.clone().text());
  assert.equal(JSON.stringify(await validSnapshot.json()).includes('system-scheduler'), false);

  const options = await Promise.all([
    s.call('assignment-options', admin).then((r) => r.json()),
    s.call('approval-delegations/options', admin).then((r) => r.json()),
    s.call('absences', admin).then((r) => r.json()),
    s.call('assets/options', admin).then((r) => r.json()),
    s.call('reports/monthly/recipients', admin).then((r) => r.json()),
    s.call('groups/helpdesk', admin).then((r) => r.json()),
  ]);
  for (const value of options) {
    assert.equal(JSON.stringify(value).includes('system-scheduler'), false);
  }
  // The only admin can still not be demoted while system-scheduler exists.
  const demote = await s.call('users/admin', admin, { version: 1, role: 'requester' }, 'PATCH');
  assert.equal(demote.status, 409);
  assert.equal((await (await s.call('me', admin)).json()).user.id, 'admin');

  // Protected columns and delete are enforced by triggers; unchanged updates pass.
  for (const sql of [
    `UPDATE users SET role = 'admin' WHERE id = 'system-scheduler'`,
    `UPDATE users SET active = 1 WHERE id = 'system-scheduler'`,
    `UPDATE users SET issuer = 'x' WHERE id = 'system-scheduler'`,
    `UPDATE users SET subject = 'x' WHERE id = 'system-scheduler'`,
    `UPDATE users SET id = 'system-scheduler-2' WHERE id = 'system-scheduler'`,
    `DELETE FROM users WHERE id = 'system-scheduler'`,
  ]) {
    await assert.rejects(s.db.prepare(sql).run(), /system scheduler row is protected/);
  }
  await assert.doesNotReject(s.db.prepare(`UPDATE users SET version = version + 1,
    updated_at = '2026-12-27T00:00:00.000Z' WHERE id = 'system-scheduler'`).run());
  assert.equal((await first(s, `SELECT role FROM users WHERE id = 'system-scheduler'`)).role, 'requester');

  // Audit screen and monthly report show the display name after scheduled work.
  const requester = await login(s, 'requester');
  const created = await s.call('tickets', requester, {
    title: '監査表示の配送対象', description: '監査に表示します。', category: 'other', impact: 2, urgency: 2,
  });
  assert.equal(created.status, 201);
  const deliveries = await scheduled(s, 'deliveries', { limit: 10 });
  assert.ok(deliveries);
  const audit = await (await s.call('audit?q=' + encodeURIComponent('system-scheduler'), admin)).json();
  assert.ok(audit.events.some((event) => event.actor_id === 'system-scheduler' && event.actor === '定時の処理'));
  const monthly = await scheduled(s, 'monthly-report');
  const report = await (await s.call('reports/monthly?month=' + monthly.month, admin)).json();
  assert.equal(report.fixed.generatedBy, '定時の処理');
});

test('delivery runner key mode reads the key file, recovers after 401, continues after 500 and rejects insecure files', async (t) => {
  const dir = await temporary(t);
  await mkdir(join(dir, 'keys'), { mode: 0o700 });
  const keyFile = join(dir, 'keys', 'alpha.key');
  const initial = newKey();
  const replacement = newKey();
  await writeFile(keyFile, initial, { mode: 0o600 });
  const calls = [];
  const server = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      calls.push({
        path: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (calls.length === 1) {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'SCHEDULER_AUTH_INVALID' }));
        return;
      }
      if (request.url.endsWith('/scheduled/automation')) {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ code: 'INTERNAL_ERROR', correlationId: 'test-500' }));
        return;
      }
      const body = request.url.endsWith('/scheduled/deliveries')
        ? { operationId: null, notifications: { delivered: 0 } } : {};
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const child = spawn(process.execPath, [runnerScript, '--url', url, '--interval', '1000'], {
    cwd: root, env: cleanEnv({
      SURF_COMPANY_ID: 'alpha', SURF_SCHEDULER_KEY_FILE: keyFile,
      SURF_OPERATIONS_INTERVAL_MS: '1000',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => { child.once('close', resolve); });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const firstCycle = await waitFor(() => calls.length >= 1 ? calls.slice() : null, 5000,
    () => `runner did not start: ${stderr}`);
  // First cycle aborted at the 401; the next cycle re-reads the file.
  assert.equal(firstCycle.length, 1);
  await writeFile(keyFile, replacement, { mode: 0o600 });
  await chmod(keyFile, 0o600);
  await waitFor(() => calls.some((call) => call.headers.authorization === 'Bearer ' + replacement), 5000,
    () => `runner did not recover: ${calls.length} calls, ${stderr}`);
  await waitFor(() => calls.some((call) => call.path === '/api/v1/scheduled/deliveries'
    && call.headers.authorization === 'Bearer ' + replacement), 5000,
    () => `second cycle incomplete: ${calls.length}, ${stderr}`);
  assert.ok(calls.every((call) => !call.path.includes('/local/login')), 'key mode must not log in');
  assert.ok(calls.every((call) => call.headers.cookie === undefined));
  assert.ok(calls.every((call) => call.headers.origin === undefined));
  assert.ok(calls.every((call) => call.headers['x-surf-runner-company'] === 'alpha'));
  const secondPaths = calls.filter((call) => call.headers.authorization === 'Bearer ' + replacement)
    .map((call) => call.path).sort();
  assert.deepEqual(secondPaths, [
    '/api/v1/scheduled/absences', '/api/v1/scheduled/automation',
    '/api/v1/scheduled/deliveries', '/api/v1/scheduled/draflow',
    '/api/v1/scheduled/monthly-report', '/api/v1/scheduled/retention',
    '/api/v1/scheduled/schedules', '/api/v1/scheduled/sla-alerts',
  ]);
  const sla = calls.find((call) => call.path === '/api/v1/scheduled/sla-alerts'
    && call.headers.authorization === 'Bearer ' + replacement);
  assert.deepEqual(JSON.parse(sla.body), {});
  const deliveries = calls.find((call) => call.path === '/api/v1/scheduled/deliveries'
    && call.headers.authorization === 'Bearer ' + replacement);
  assert.deepEqual(JSON.parse(deliveries.body), { limit: 50 });
  child.kill('SIGTERM');
  assert.equal(await settles(closed), true, 'runner did not stop');
  assert.equal(stdout.includes(initial) || stdout.includes(replacement), false);
  assert.equal(stderr.includes(initial) || stderr.includes(replacement), false);
  assert.equal((stderr.match(/"error"/g) ?? []).length >= 2, true, stderr);

  // --once with a 401 exits 1 and emits one error line.
  const onceCalls = [];
  let onceStatus = 401;
  const onceServer = createServer((request, response) => {
    onceCalls.push(request.url);
    response.writeHead(onceStatus, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ code: onceStatus === 401 ? 'SCHEDULER_AUTH_INVALID' : 'INTERNAL_ERROR' }));
  });
  onceServer.listen(0, '127.0.0.1');
  await once(onceServer, 'listening');
  t.after(() => onceServer.close());
  const onceUrl = 'http://127.0.0.1:' + onceServer.address().port;
  const onceResult = await runRunner([runnerScript, '--url', onceUrl, '--once'], cleanEnv({
    SURF_COMPANY_ID: 'alpha', SURF_SCHEDULER_KEY_FILE: keyFile,
  }));
  assert.equal(onceResult.code, 1);
  assert.equal(onceCalls.length, 1);
  assert.equal((onceResult.stderr.match(/"error"/g) ?? []).length, 1);
  assert.equal(onceResult.stderr.includes(replacement), false);

  // Loose permissions stop before any request.
  const loose = join(dir, 'keys', 'loose.key');
  await writeFile(loose, replacement, { mode: 0o644 });
  await chmod(loose, 0o644);
  const looseCalls = [];
  const looseServer = createServer((request, response) => {
    looseCalls.push(request.url);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  looseServer.listen(0, '127.0.0.1');
  await once(looseServer, 'listening');
  t.after(() => looseServer.close());
  const looseResult = await runRunner([
    runnerScript, '--url', 'http://127.0.0.1:' + looseServer.address().port, '--once',
  ], cleanEnv({ SURF_COMPANY_ID: 'alpha', SURF_SCHEDULER_KEY_FILE: loose }));
  assert.equal(looseResult.code, 1);
  assert.match(looseResult.stderr, /SURF_SCHEDULER_KEY_FILE/);
  assert.equal(looseResult.stderr.includes(replacement), false);
  assert.equal(looseCalls.length, 0);
});

// A child's output is complete at 'close'; 'exit' can come before the last of it.
async function settles(closed, limit = 20000) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, limit, false); });
  try {
    return await Promise.race([closed.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function runRunner(args, env) {
  const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => { child.once('close', resolve); });
  if (!await settles(closed)) {
    child.kill('SIGKILL');
    assert.fail(`runner did not stop: ${stdout} ${stderr}`);
  }
  return { code: child.exitCode, signal: child.signalCode, stdout, stderr };
}

test('production start.mjs with locked company and key mode runs scheduled work without exposing the key', async (t) => {
  const dir = await temporary(t);
  const persist = join(dir, 'data');
  const keyFile = join(dir, 'alpha.key');
  const expiry = new Date(Date.now() + 2 * DAY).toISOString();
  const issued = JSON.parse((await execFile(process.execPath, [keyScript, 'alpha', expiry, keyFile])).stdout);
  const key = await readFile(keyFile, 'utf8');
  assert.equal(issued.digest, digestOf('alpha', key));
  const scheduler = JSON.stringify({ keys: [issued] });

  // Prepare an empty production store, then seed targets through a working copy.
  const created = await start({
    environment: 'production', persist,
    company: { id: 'alpha', mode: 'locked', scheduler: { keys: [issued] } },
  });
  await created.mf.dispose();
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 10 * DAY).toISOString();
  const ticketId = 'c0000000-0000-4000-8000-000000000001';
  await withPersistence(persist, {}, async ({ db }) => {
    await db.batch([
      db.prepare(`INSERT INTO users (id,issuer,subject,name,role,department,active) VALUES
        ('requester','urn:surf:local','requester','佐藤 美咲','requester','総務',1),
        ('agent','urn:surf:local','agent','青木 直樹','agent','IT',1),
        ('worker-a','urn:surf:local','worker-a','担当 一','agent','IT',1),
        ('worker-b','urn:surf:local','worker-b','担当 二','agent','IT',1),
        ('admin','urn:surf:local','admin','高橋 蓮','admin','IT',1)`),
      db.prepare(`INSERT INTO memberships (user_id,group_id) VALUES
        ('agent','helpdesk'),('worker-a','helpdesk'),('worker-b','helpdesk')`),
      db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?, 'requester', '本番設定のSLA対象', '期限超過です。', 'other', 3, 3, 'open',
         'helpdesk', 'worker-a', '', ?, ?, NULL, 'incident')`).bind(ticketId, old, old),
      db.prepare('UPDATE ticket_sla SET created_at = ?, updated_at = ? WHERE ticket_id = ?').bind(old, old, ticketId),
    ]);
    // Another open ticket in the same group for the absence handover.
    const handoverTicket = 'c0000000-0000-4000-8000-000000000002';
    const absenceEvent = randomUUID();
    await db.batch([
      db.prepare(`INSERT INTO operations
        (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
        VALUES (?, 'admin', ?, 'fixture.prepare', 'fixture', ?, '{}', ?, ?)`)
        .bind(absenceEvent, randomUUID(), 'hash-fixture', randomUUID(), now),
      db.prepare(`INSERT INTO tickets
        (id,requester_id,title,description,category,impact,urgency,status,group_id,assignee_id,tags,
         created_at,updated_at,resolved_at,kind)
        VALUES (?, 'requester', '本番設定の振替対象', '不在で移します。', 'other', 3, 3, 'open',
         'helpdesk', 'worker-a', '', ?, ?, NULL, 'incident')`).bind(handoverTicket, now, now),
      db.prepare(`INSERT INTO agent_absences
        (id,user_id,stand_in_id,starts_at,ends_at,reason,handover,created_by,created_at,updated_at,event_id)
        VALUES (?, 'worker-a', 'worker-b', ?, ?, '試験', 1, 'admin', ?, ?, ?)`)
        .bind(randomUUID(), new Date(Date.now() - HOUR).toISOString(),
          new Date(Date.now() + DAY).toISOString(), now, now, absenceEvent),
      // The schedule is due at its last JST midnight and creates a ticket.
      db.prepare(`INSERT INTO ticket_schedules
        (id,name,kind,title,description,category,ticket_kind,impact,urgency,group_id,assignee_id,
         requester_id,frequency,every,at_time,starts_on,skip_if_open,active,next_run_at,created_by,
         version,created_at,updated_at)
        VALUES (?, '本番の定期起票', 'recurring', '本番の点検', '点検です。', 'software', 'request', 2, 2,
         'helpdesk', 'agent', 'admin', 'daily', 1, '00:00', ?, 1, 1, ?, 'admin', 1, ?, ?)`)
        .bind(randomUUID(), '2026-01-01',
          new Date(Math.floor((Date.now() + 9 * HOUR) / DAY) * DAY - 9 * HOUR).toISOString(),
          now, now),
      // An approved local work job and its event are processed by deliveries.
      db.prepare(`INSERT INTO delivery_work_jobs
        (id,ticket_id,kind,summary,payload,request_hash,state,created_by,approved_by,approval_reason,
         approved_at,attempts,max_attempts,next_attempt_at,result_event_id,version,created_at,updated_at)
        VALUES (?, ?, 'local_notice', '本番の承認済み作業', '{}', ?, 'approved', 'agent', 'admin',
         '試験', ?, 0, 3, ?, ?, 1, ?, ?)`)
        .bind(randomUUID(), ticketId, 'hash-' + randomUUID(), now, now, randomUUID(), now, now),
    ]);
  });

  const child = spawn(process.execPath, [startScript], {
    cwd: root,
    env: cleanEnv({
      SURF_COMPANY_ID: 'alpha', SURF_COMPANY_MODE: 'locked', SURF_PORT: '0',
      SURF_PERSIST: persist, SURF_SCHEDULER: scheduler, SURF_SCHEDULER_KEY_FILE: keyFile,
      SURF_OPERATIONS_INTERVAL_MS: '1000',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => { child.once('close', resolve); });
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  let stopped = false;
  try {
    // The expiry is on the last start line, which comes after a disk check.
    await waitFor(() => /^自動処理 .*\n/m.test(stdout), 30000,
      () => `start.mjs did not start: ${stdout} ${stderr}`);
    assert.match(stdout, /本番/);
    assert.match(stdout, /alpha \/ locked/);
    assert.match(stdout, new RegExp(expiry.slice(0, 10)));
    assert.equal(stdout.includes(key) || stderr.includes(key), false);
    assert.equal(stdout.includes(issued.digest) || stderr.includes(issued.digest), false);
    await waitFor(() => stdout.includes('"sla"') && stdout.includes('"schedules"')
      && stdout.includes('"absences"') && stdout.includes('"monthlyReport"')
      && stdout.includes('"fanout"'), 30000,
      () => `scheduled work did not complete: ${stdout}\n${stderr}`);
    assert.equal(stdout.includes(key) || stderr.includes(key), false);
  } finally {
    child.kill('SIGTERM');
    stopped = await settles(closed);
  }
  assert.equal(stopped, true, `start.mjs did not stop: ${stdout} ${stderr}`);
  const finalStdout = stdout;
  const finalStderr = stderr;
  assert.equal(finalStderr.includes('"error"'), false, finalStderr);
  assert.equal(finalStdout.includes(key) || finalStderr.includes(key), false);
  assert.equal(finalStdout.includes(issued.digest) || finalStderr.includes(issued.digest), false);
  // Verify persisted results, including the actor recorded for scheduled work.
  await withDataCopy(persist, {}, async ({ db }) => {
    const firstOne = (sql, ...args) => db.prepare(sql).bind(...args).first();
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'sla.alert.scan'`)).n) >= 1);
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'schedule.scan'`)).n) >= 1);
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'absence.scan'`)).n) >= 1);
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'report.monthly'`)).n) >= 1);
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM operations
      WHERE actor_id = 'system-scheduler' AND action = 'delivery.process'`)).n) >= 1);
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM delivery_work_job_results`)).n) >= 1);
    assert.ok(Number((await firstOne(`SELECT count(*) AS n FROM delivery_sink`)).n) >= 1);
    const secrets = await db.prepare(`SELECT name FROM sqlite_master WHERE type='table'
      AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`).all();
    for (const table of secrets.results) {
      const rows = await db.prepare(`SELECT * FROM "${String(table.name).replaceAll('"', '""')}"`).all();
      assert.equal(JSON.stringify(rows).includes(key), false, `key in ${table.name}`);
      assert.equal(JSON.stringify(rows).includes(issued.digest), false, `digest in ${table.name}`);
    }
  });
});

test('access ledger, audit archive and restore work with the scheduler row present', async (t) => {
  const dir = await temporary(t);
  const source = join(dir, 'source');
  const backup = join(dir, 'backup');
  const baseline = join(dir, 'baseline');
  const ledger = join(dir, 'ledger.json');
  const key = newKey();
  const scheduler = { keys: [{ digest: digestOf('alpha', key), expiresAt: Date.now() + HOUR }] };
  const s = await site(t, 'alpha', { scheduler }, source);
  const admin = await s.login('admin');
  const requester = await s.login('requester');
  const created = await s.call('tickets', requester, {
    title: '権限控えの対象', description: '控えと復元を確認します。', category: 'other', impact: 2, urgency: 2,
  });
  assert.equal(created.status, 201);
  const deliveries = await scheduled({ ...s, key }, 'deliveries', { limit: 50 });
  assert.ok(deliveries);
  assert.equal((await s.call('audit', admin)).status, 200);
  await s.close();

  await createBackup({ source, destination: backup, label: 'scheduler row fixture' });
  const exported = await exportAccessLedger({ source, out: ledger, company: 'alpha' });
  assert.equal(exported.ok, true);
  const ledgerJson = JSON.parse(await readFile(ledger, 'utf8'));
  assert.ok(ledgerJson.tables.users.rows.some((row) => row.id === 'system-scheduler'));
  const restored = await restoreBackup({ backup, target: baseline });
  assert.equal(restored.report.status, 'verified');
  const data = join(baseline, 'data');
  const plan = await planAccessApply({ data, ledger, actor: 'admin', company: 'alpha' });
  assert.match(plan.plan_sha256, /^[a-f0-9]{64}$/);
  const applied = await applyAccessApply({ data, ledger, actor: 'admin', company: 'alpha', confirm: plan.plan_sha256 });
  assert.equal(applied.ok, true);
  await withDataCopy(data, {}, async ({ db }) => {
    const row = await db.prepare(`SELECT id,name,role,active,issuer,subject FROM users
      WHERE id = 'system-scheduler'`).first();
    assert.deepEqual(row, {
      id: 'system-scheduler', name: '定時の処理', role: 'requester', active: 0,
      issuer: 'surf-system', subject: 'scheduler',
    });
    const ops = await db.prepare(`SELECT actor_id,action FROM operations
      WHERE actor_id = 'system-scheduler' ORDER BY occurred_at`).all();
    assert.ok(ops.results.some((entry) => entry.action === 'delivery.process'));
  });

  // Audit archive seal/unseal includes the scheduler operations and no secrets.
  const auditFile = join(dir, 'audit.enc');
  const auditKey = randomBytes(32).toString('hex');
  await seal({ company: 'alpha', key: auditKey, source, kind: 'audit', output: auditFile });
  const archive = await unseal({ company: 'alpha', key: auditKey, kind: 'audit', input: auditFile });
  assert.ok(archive.records.operations.some((entry) => entry.actor_id === 'system-scheduler'));
  assert.equal(JSON.stringify(archive).includes(key), false);
  assert.equal(JSON.stringify(archive).includes(digestOf('alpha', key)), false);
});
