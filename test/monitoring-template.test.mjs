import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { site } from './company-helpers.mjs';
import { ALERT_KINDS, TASK_NAMES, THRESHOLDS } from '../local/monitor-rules.mjs';

const templateUrl = new URL('../docs/examples/zabbix/surf-template.json', import.meta.url);
const docsUrl = new URL('../docs/monitoring.md', import.meta.url);
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const BASE = Date.parse('2026-12-27T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const taskKey = (task) => task.replaceAll('-', '_');
const digestOf = (company, key) => createHash('sha256').update(company + ':' + key).digest('hex');

const HEADINGS = {
  service: '停止・DBの異常',
  'monitor-access': '監視の状態取得失敗',
  scheduled: '定時の処理の停止',
  errors: '内部エラーの増加',
  deliveries: '通知配送の滞留・失敗',
  'work-jobs': '承認済み作業の滞留',
  integrations: '外部連携の滞留・失敗',
  'access-ledger': '権限の控えの書き出し',
  retention: '保持データの自動削除',
  'scheduler-key': '定時の鍵の期限',
  'monitor-key': '監視の鍵の期限',
};

const THRESHOLD_MACROS = {
  serviceFailures: '{$SURF.SERVICE.FAILURES}',
  recoveryChecks: '{$SURF.RECOVERY.CHECKS}',
  observationGapMs: '{$SURF.OBSERVATION.GAP}',
  scheduledMaxAgeMs: '{$SURF.SCHEDULED.MAX.AGE}',
  accessLedgerMaxAgeMs: '{$SURF.ACCESS.LEDGER.MAX.AGE}',
  accessLedgerAheadMs: '{$SURF.ACCESS.LEDGER.AHEAD}',
  retentionPendingFileMs: '{$SURF.RETENTION.PENDING.MAX.AGE}',
  errorsThreshold: '{$SURF.ERRORS.THRESHOLD}',
  deliveriesOverdueMs: '{$SURF.DELIVERIES.OVERDUE}',
  deliveriesFailedThreshold: '{$SURF.DELIVERIES.FAILED.THRESHOLD}',
  workJobsOverdueMs: '{$SURF.WORKJOBS.OVERDUE}',
  workJobsAttentionThreshold: '{$SURF.WORKJOBS.ATTENTION.THRESHOLD}',
  integrationsWaitingMs: '{$SURF.INTEGRATIONS.WAITING}',
  integrationsAttentionThreshold: '{$SURF.INTEGRATIONS.ATTENTION.THRESHOLD}',
  keyWarnMs: '{$SURF.KEY.WARN}',
};

// Constants that no template macro can change, each with the reason.
const NO_MACRO = {
  monitorAccessFailures: 'expressed as {$SURF.MONITOR.ACCESS.NODATA} seconds',
  repeatMs: 'repeating a notice belongs to the monitoring tool',
  errorsWindowSeconds: 'SURF counts this window itself',
  deliveriesFailureWindowMs: 'SURF counts this window itself',
  integrationsRunningStaleMs: 'SURF applies this limit itself',
  keyUrgentMs: 'the template raises one problem at 14 days',
  keyExpiredMs: 'the template raises one problem at 14 days',
};

function expectedMacroValue(name, value) {
  if (name === 'errorsWindowSeconds') return value;
  if (name.endsWith('Ms')) return value / 1000;
  return value;
}

function getItems(template) {
  return template.zabbix_export.templates[0].items;
}

function getTriggers(template) {
  return getItems(template).flatMap((item) => item.triggers ?? []);
}

function preprocessingStep(item, type) {
  return (item.preprocessing ?? []).find((step) => step.type === type);
}

function compileScript(script) {
  return new Function('value', script);
}

function parseJsonPath(path) {
  assert.ok(path.startsWith('$'), path);
  const segments = [];
  let rest = path.slice(1);
  while (rest.length > 0) {
    if (rest.startsWith('.')) {
      rest = rest.slice(1);
      const match = /^[A-Za-z0-9_-]+/.exec(rest);
      assert.ok(match, `JSONPath ${path} の構文`);
      segments.push(match[0]);
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith('[')) {
      const match = /^\[['"]([^'"]+)['"]\]/.exec(rest);
      assert.ok(match, `JSONPath ${path} の構文`);
      segments.push(match[1]);
      rest = rest.slice(match[0].length);
    } else {
      assert.fail(`JSONPath ${path} の構文`);
    }
  }
  return segments;
}

function resolveSimpleJsonPath(body, path) {
  const parts = parseJsonPath(path);
  let current = body;
  for (const part of parts) {
    assert.ok(current !== null && typeof current === 'object' && Object.hasOwn(current, part),
      `JSONPath ${path} の ${part} が見つかりません`);
    current = current[part];
  }
  return current;
}

function responseLeafPaths(body, prefix = '') {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return [prefix];
  }
  const result = [];
  for (const [key, value] of Object.entries(body)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      result.push(...responseLeafPaths(value, path));
    } else {
      result.push(path);
    }
  }
  return result;
}

function markdownSection(text, heading) {
  const start = text.indexOf(`## ${heading}\n`);
  assert.ok(start >= 0, `docs/monitoring.md に「${heading}」がありません`);
  const next = text.indexOf('\n## ', start + 1);
  return next >= 0 ? text.slice(start, next) : text.slice(start);
}

test('Zabbix template JSON covers every live status field, macros match THRESHOLDS, and scripts handle boundaries', async (t) => {
  const template = JSON.parse(await readFile(templateUrl, 'utf8'));
  assert.equal(template.zabbix_export.version, '7.0');
  assert.equal(template.zabbix_export.templates.length, 1);
  const tpl = template.zabbix_export.templates[0];
  const items = getItems(template);
  const triggers = getTriggers(template);
  const macros = new Map(tpl.macros.map((macro) => [macro.macro, macro]));
  const docs = await readFile(docsUrl, 'utf8');

  // Live SURF response with a configured monitoring key.
  const company = 'monitoring-template';
  const monitorKey = 'surf_mon_v1_' + randomBytes(32).toString('hex');
  const jobKey = 'surf_job_v1_' + randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 30 * DAY;
  const s = await site(t, company, {
    scheduler: { keys: [{ digest: digestOf(company, jobKey), expiresAt }] },
    monitor: { keys: [{ digest: digestOf(company, monitorKey), expiresAt }] },
  });
  const health = await fetch(s.origin + '/api/v1/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const statusResponse = await fetch(s.origin + '/api/v1/monitoring/status', {
    headers: {
      authorization: 'Bearer ' + monitorKey,
      'x-surf-runner-company': company,
    },
  });
  assert.equal(statusResponse.status, 200);
  const status = await statusResponse.json();
  assert.deepEqual(Object.keys(status.scheduled.tasks), TASK_NAMES);

  // Required HTTP agent items and headers.
  const healthItem = items.find((item) => item.key === 'surf.health');
  assert.ok(healthItem);
  assert.equal(healthItem.type, 'HTTP_AGENT');
  assert.equal(healthItem.delay, '{$SURF.POLL.INTERVAL}');
  assert.match(healthItem.url, /\/api\/v1\/health$/);
  const statusItem = items.find((item) => item.key === 'surf.status');
  assert.ok(statusItem);
  assert.equal(statusItem.type, 'HTTP_AGENT');
  assert.equal(statusItem.delay, '{$SURF.POLL.INTERVAL}');
  assert.equal(statusItem.history, '0');
  assert.equal(statusItem.value_type, 'TEXT');
  assert.match(statusItem.url, /\/api\/v1\/monitoring\/status$/);
  const headers = new Map((statusItem.headers ?? []).map((header) => [header.name.toLowerCase(), header.value]));
  assert.equal(headers.get('authorization'), 'Bearer {$SURF.MONITOR.KEY}');
  assert.equal(headers.get('x-surf-runner-company'), '{$SURF.COMPANY}');
  assert.equal(headers.get('host'), '{$SURF.HOST}');
  assert.equal(statusItem.verify_peer, 'YES');
  assert.equal(statusItem.verify_host, 'YES');
  assert.ok(healthItem.preprocessing?.some((step) => step.type === 'JAVASCRIPT'));
  assert.ok(statusItem.preprocessing?.some((step) => step.type === 'JAVASCRIPT'));
  for (const item of items.filter((entry) => entry.type === 'DEPENDENT')) {
    assert.equal(item.master_item?.key, 'surf.status');
    assert.equal(item.delay, '0');
  }

  // JS preprocessing actually runs as a function (not only string presence).
  const scripted = new Map(items.map((item) => [item.key, item]));
  const transformStatus = compileScript(preprocessingStep(statusItem, 'JAVASCRIPT').parameters[0]);
  const transform = (body) => JSON.parse(transformStatus(JSON.stringify(body)));
  const runDerivedScript = (key, value) => {
    const item = scripted.get(key);
    assert.ok(item, `item ${key}`);
    const step = preprocessingStep(item, 'JAVASCRIPT');
    assert.ok(step, `JavaScript preprocessing for ${key}`);
    return compileScript(step.parameters[0])(value);
  };

  const statusAt = (nowMs, patch = {}) => ({
    schemaVersion: 1,
    now: iso(nowMs),
    scheduled: {
      tasks: Object.fromEntries(TASK_NAMES.map((task) => [task, { lastSucceededAt: iso(nowMs) }])),
      keyExpiresAt: nowMs + 30 * DAY,
      ...(patch.scheduled ?? {}),
    },
    monitorKeyExpiresAt: patch.monitorKeyExpiresAt ?? nowMs + 30 * DAY,
    errors: { windowSeconds: 300, count: 0, ...(patch.errors ?? {}) },
    deliveries: { oldestDueAt: null, dueCount: 0, failedLastHour: 0, ...(patch.deliveries ?? {}) },
    workJobs: { oldestDueAt: null, dueCount: 0, attention: 0, ...(patch.workJobs ?? {}) },
    integrations: { oldestWaitingAt: null, waitingCount: 0, attention: 0, ...(patch.integrations ?? {}) },
    accessLedger: { lastExportedAt: iso(nowMs), ...(patch.accessLedger ?? {}) },
    retention: {
      deletion: 'off', clockBlockedAt: null, lastDeletedAt: null, lastFailedAt: null,
      pendingFiles: 0, oldestPendingFileAt: null, restorePending: false,
      ...(patch.retention ?? {}),
    },
  });

  // Boundary: 1ms before threshold vs exactly threshold for elapsed seconds.
  const scheduledSeconds = THRESHOLDS.scheduledMaxAgeMs / 1000;
  const beforeElapsed = transform(statusAt(BASE, {
    scheduled: {
      tasks: Object.fromEntries(TASK_NAMES.map((task) => [
        task,
        { lastSucceededAt: iso(BASE - THRESHOLDS.scheduledMaxAgeMs + 1) },
      ])),
    },
  })).scheduled.tasks[TASK_NAMES[0]].lastSucceededAt;
  const exactElapsed = transform(statusAt(BASE, {
    scheduled: {
      tasks: Object.fromEntries(TASK_NAMES.map((task) => [
        task,
        { lastSucceededAt: iso(BASE - THRESHOLDS.scheduledMaxAgeMs) },
      ])),
    },
  })).scheduled.tasks[TASK_NAMES[0]].lastSucceededAt;
  assert.ok(beforeElapsed < scheduledSeconds && beforeElapsed > scheduledSeconds - 0.01, String(beforeElapsed));
  assert.equal(exactElapsed, scheduledSeconds);
  assert.ok(beforeElapsed < scheduledSeconds && exactElapsed >= scheduledSeconds);

  // null means no target (0 seconds), and scheduled null is distinguishable as never succeeded.
  const allNullTasks = Object.fromEntries(TASK_NAMES.map((task) => [task, { lastSucceededAt: null }]));
  const nullStatus = statusAt(BASE, { scheduled: { tasks: allNullTasks } });
  const convertedNull = transform(nullStatus);
  for (const task of TASK_NAMES) {
    assert.equal(convertedNull.scheduled.tasks[task].lastSucceededAt, 0, `${task} null elapsed`);
  }
  assert.deepEqual(convertedNull.neverSucceededTasks, TASK_NAMES);
  assert.equal(runDerivedScript('surf.status.scheduled.never_count', JSON.stringify(convertedNull)), TASK_NAMES.length);
  assert.equal(runDerivedScript('surf.status.scheduled.never_tasks', JSON.stringify(convertedNull)), TASK_NAMES.join(','));
  const convertedNormal = transform(statusAt(BASE));
  assert.equal(runDerivedScript('surf.status.scheduled.never_count', JSON.stringify(convertedNormal)), 0);
  assert.equal(runDerivedScript('surf.status.scheduled.never_tasks', JSON.stringify(convertedNormal)), '');
  assert.equal(convertedNull.deliveries.oldestDueAt, 0);
  assert.equal(convertedNull.workJobs.oldestDueAt, 0);
  assert.equal(convertedNull.integrations.oldestWaitingAt, 0);
  const noExport = statusAt(BASE, { accessLedger: { lastExportedAt: null } });
  const convertedNoExport = transform(noExport);
  assert.equal(convertedNoExport.accessLedger.lastExportedAt, 0);
  assert.equal(convertedNoExport.accessLedgerNever, 1);
  assert.equal(runDerivedScript('surf.status.access_ledger.never', JSON.stringify(convertedNoExport)), 1);
  assert.equal(runDerivedScript('surf.status.access_ledger.never', JSON.stringify(convertedNormal)), 0);
  assert.equal(transform(statusAt(BASE, {
    accessLedger: { lastExportedAt: iso(BASE - THRESHOLDS.accessLedgerMaxAgeMs) },
  })).accessLedger.lastExportedAt, THRESHOLDS.accessLedgerMaxAgeMs / 1000);
  const oldTimestamps = statusAt(BASE, {
    deliveries: { oldestDueAt: iso(BASE - 15 * 60_000), dueCount: 1, failedLastHour: 0 },
    workJobs: { oldestDueAt: iso(BASE - 15 * 60_000), dueCount: 1, attention: 0 },
    integrations: { oldestWaitingAt: iso(BASE - 15 * 60_000), waitingCount: 1, attention: 0 },
  });
  assert.equal(transform(oldTimestamps).deliveries.oldestDueAt, 900);
  assert.equal(transform(oldTimestamps).workJobs.oldestDueAt, 900);
  assert.equal(transform(oldTimestamps).integrations.oldestWaitingAt, 900);

  // Retention values: timestamps become elapsed seconds, booleans become 0/1,
  // and a failure counts until the server clears lastFailedAt.
  const retentionConverted = transform(statusAt(BASE, {
    retention: {
      deletion: 'clock_blocked',
      clockBlockedAt: iso(BASE - 60_000),
      lastDeletedAt: iso(BASE - THRESHOLDS.retentionPendingFileMs),
      lastFailedAt: iso(BASE - 30_000),
      pendingFiles: 2,
      oldestPendingFileAt: iso(BASE - THRESHOLDS.retentionPendingFileMs),
      restorePending: true,
    },
  }));
  assert.equal(retentionConverted.retention.deletion, 'clock_blocked');
  assert.equal(retentionConverted.retention.clockBlockedAt, 60);
  assert.equal(retentionConverted.retention.oldestPendingFileAt, THRESHOLDS.retentionPendingFileMs / 1000);
  assert.equal(retentionConverted.retention.restorePending, 1);
  assert.equal(retentionConverted.retention.clockBlocked, 1);
  assert.equal(retentionConverted.retention.failed, 1);
  assert.equal(runDerivedScript('surf.status.retention.clock_blocked', JSON.stringify(retentionConverted)), 1);
  assert.equal(runDerivedScript('surf.status.retention.failed', JSON.stringify(retentionConverted)), 1);
  const retentionNormal = transform(statusAt(BASE, {
    retention: { deletion: 'on', lastDeletedAt: iso(BASE - MINUTE), lastFailedAt: null },
  }));
  assert.equal(retentionNormal.retention.failed, 0);
  assert.equal(runDerivedScript('surf.status.retention.failed', JSON.stringify(retentionNormal)), 0);
  assert.equal(transform(statusAt(BASE, {
    retention: { deletion: 'on', lastDeletedAt: iso(BASE - MINUTE), lastFailedAt: iso(BASE - HOUR) },
  })).retention.failed, 1);
  const sameRun = { lastDeletedAt: iso(BASE - MINUTE), lastFailedAt: iso(BASE - MINUTE) };
  assert.equal(transform(statusAt(BASE, { retention: { deletion: 'on', ...sameRun } })).retention.failed, 1);
  assert.equal(transform(statusAt(BASE, { retention: { deletion: 'off', ...sameRun } })).retention.failed, 0);
  assert.throws(() => transformStatus(JSON.stringify({ ...statusAt(BASE), retention: { deletion: 'bad' } })));

  // Key remaining seconds: warn/urgent boundaries and expired.
  const warnSeconds = THRESHOLDS.keyWarnMs / 1000;
  const urgentSeconds = THRESHOLDS.keyUrgentMs / 1000;
  assert.equal(transform(statusAt(BASE, {
    scheduled: { tasks: allNullTasks, keyExpiresAt: BASE + THRESHOLDS.keyWarnMs },
  })).scheduled.keyExpiresAt, warnSeconds);
  const warnJustBelow = transform(statusAt(BASE, {
    scheduled: { tasks: allNullTasks, keyExpiresAt: BASE + THRESHOLDS.keyWarnMs - 1 },
  })).scheduled.keyExpiresAt;
  assert.ok(warnJustBelow < warnSeconds && warnJustBelow > warnSeconds - 0.01);
  assert.equal(transform(statusAt(BASE, {
    monitorKeyExpiresAt: BASE + THRESHOLDS.keyUrgentMs,
  })).monitorKeyExpiresAt, urgentSeconds);
  assert.equal(transform(statusAt(BASE, {
    scheduled: { tasks: allNullTasks, keyExpiresAt: BASE },
  })).scheduled.keyExpiresAt, 0);
  assert.equal(transform(statusAt(BASE, {
    monitorKeyExpiresAt: BASE - 1,
  })).monitorKeyExpiresAt, -0.001);
  assert.ok(transform(statusAt(BASE, {
    monitorKeyExpiresAt: BASE + THRESHOLDS.keyExpiredMs,
  })).monitorKeyExpiresAt <= THRESHOLDS.keyExpiredMs / 1000);

  // Health script: status code and body status=ok; non-200/body mismatch are not normal.
  const healthScript = healthItem.preprocessing.find((step) => step.type === 'JAVASCRIPT').parameters[0];
  const runHealth = compileScript(healthScript);
  assert.equal(runHealth('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"status":"ok"}'), 1);
  assert.equal(runHealth('HTTP/1.1 503 Service Unavailable\r\n\r\n{"status":"error"}'), 0);
  assert.equal(runHealth('HTTP/1.1 200 OK\r\n\r\n{"status":"error"}'), 0);
  assert.equal(runHealth('HTTP/1.1 200 OK\r\n\r\n{"status":"ok","extra":1}'), 0);
  assert.equal(runHealth(''), 0);
  const convertedLive = transform(status);
  assert.equal(convertedLive.schemaVersion, status.schemaVersion);
  assert.equal(convertedLive.now, status.now);
  assert.throws(() => transformStatus('{}'));
  assert.throws(() => transformStatus('not json'));

  // Macro defaults match THRESHOLDS, and every referenced macro is defined.
  for (const [name, value] of Object.entries(THRESHOLDS)) {
    if (NO_MACRO[name]) {
      assert.equal(THRESHOLD_MACROS[name], undefined, name);
      continue;
    }
    const macroName = THRESHOLD_MACROS[name];
    assert.ok(macroName, `macro mapping for ${name}`);
    const macro = macros.get(macroName);
    assert.ok(macro, `missing macro ${macroName}`);
    assert.equal(Number(macro.value), expectedMacroValue(name, value), macroName);
  }
  assert.equal(macros.get('{$SURF.MONITOR.KEY}').type, 'SECRET_TEXT');
  assert.equal(macros.get('{$SURF.MONITOR.KEY}').value, '');
  assert.equal(JSON.stringify(template).includes('surf_mon_v1_'), false);
  assert.equal(macros.get('{$SURF.POLL.INTERVAL}').value, '60s');
  assert.equal(macros.get('{$SURF.SERVICE.NODATA}').value, String(THRESHOLDS.serviceFailures * 60));
  assert.equal(macros.get('{$SURF.MONITOR.ACCESS.NODATA}').value, String(THRESHOLDS.monitorAccessFailures * 60));
  assert.equal(macros.get('{$SURF.RECOVERY.PERIOD}').value, String(THRESHOLDS.recoveryChecks * 60));

  const triggerText = triggers.map((trigger) => [
    trigger.expression, trigger.recovery_expression, trigger.description,
  ].filter(Boolean).join('\n')).join('\n');
  for (const match of triggerText.matchAll(/\{\$[A-Z0-9_.]+\}/g)) {
    assert.ok(macros.has(match[0]), `undefined macro ${match[0]}`);
  }
  // A macro that nothing reads would silently ignore the operator's change.
  const used = JSON.stringify({ ...template.zabbix_export, templates: [{ ...tpl, macros: undefined }] });
  for (const name of macros.keys()) assert.ok(used.includes(name), `unused macro ${name}`);
  // The window must always hold N checks: as long as N-1 intervals or less, it
  // would hold the Nth failure only by chance.
  const window = Number(macros.get('{$SURF.SERVICE.PERIOD}').value);
  assert.ok(window > (THRESHOLDS.serviceFailures - 1) * 60 && window < THRESHOLDS.serviceFailures * 60);
  for (const trigger of triggers) {
    assert.doesNotMatch(trigger.expression, /#\{\$/, 'Zabbix drops triggers with this form silently');
    assert.doesNotMatch(trigger.expression, /\b(?:300|600|900|1800|3600|1209600|259200)\b/);
    assert.doesNotMatch(trigger.expression, /\b\d+[smhd]\b/);
    assert.match(trigger.expression, /nodata\(/);
    assert.equal(trigger.recovery_mode, 'RECOVERY_EXPRESSION');
    assert.ok(trigger.recovery_expression?.length > 0);
    if (trigger.name !== HEADINGS.service) {
      assert.ok(trigger.dependencies?.some((dep) => dep.name === HEADINGS.service),
        `${trigger.name} must depend on ${HEADINGS.service}`);
    }
  }

  // Exactly eleven triggers for ALERT_KINDS, Japanese names and docs headings.
  assert.deepEqual([...ALERT_KINDS].sort(), Object.keys(HEADINGS).sort());
  assert.equal(triggers.length, 11);
  const triggerByName = new Map(triggers.map((trigger) => [trigger.name, trigger]));
  for (const kind of ALERT_KINDS) {
    const heading = HEADINGS[kind];
    const trigger = triggerByName.get(heading);
    assert.ok(trigger, `trigger for ${kind}: ${heading}`);
    assert.ok(trigger.description.includes(`docs/monitoring.md「${heading}」`));
    assert.match(docs, new RegExp(`^### ${heading}$`, 'm'));
  }
  const serviceTrigger = triggerByName.get(HEADINGS.service);
  for (const trigger of triggers) {
    if (trigger.name === HEADINGS.service) continue;
    const depends = trigger.dependencies.some((dep) => dep.name === serviceTrigger.name
      && dep.expression === serviceTrigger.expression && dep.recovery_expression === serviceTrigger.recovery_expression);
    assert.ok(depends, `${trigger.name} depends on service`);
  }
  for (const name of [
    HEADINGS.scheduled, HEADINGS.errors, HEADINGS.deliveries, HEADINGS['work-jobs'],
    HEADINGS.integrations, HEADINGS['access-ledger'], HEADINGS.retention,
    HEADINGS['scheduler-key'], HEADINGS['monitor-key'],
  ]) {
    const trigger = triggerByName.get(name);
    assert.ok(trigger.dependencies.some((dep) => dep.name === HEADINGS['monitor-access']),
      `${name} depends on monitor-access`);
  }
  assert.match(serviceTrigger.recovery_expression, /\{\$SURF\.RECOVERY\.CHECKS\}/);
  assert.match(serviceTrigger.recovery_expression, /\{\$SURF\.RECOVERY\.PERIOD\}/);

  // Every JSONPath in the template exists in the live response.
  const jsonPaths = new Set();
  for (const item of items) {
    const step = preprocessingStep(item, 'JSONPATH');
    if (!step) continue;
    const path = step.parameters[0];
    jsonPaths.add(parseJsonPath(path).join('.'));
    const value = resolveSimpleJsonPath(status, path);
    assert.notEqual(value, undefined, `${item.key}: ${path}`);
  }
  assert.ok(jsonPaths.size > 0);

  // Conversely, every response leaf is represented in template and docs table.
  const leafPaths = responseLeafPaths(status);
  assert.ok(leafPaths.includes('scheduled.tasks.' + TASK_NAMES[0] + '.lastSucceededAt'));
  const metricsSection = markdownSection(docs, '監視の指標');
  for (const path of leafPaths) {
    assert.ok(metricsSection.includes(path), `docs metrics table missing ${path}`);
    assert.ok(jsonPaths.has(path), `template has no item for response field ${path}`);
  }
  assert.ok(scripted.has('surf.status.scheduled.never_count'));
  assert.ok(scripted.has('surf.status.scheduled.never_tasks'));
});
