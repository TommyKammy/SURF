// Pure monitoring rules and state transitions. All clock-dependent decisions
// are passed in as arguments so tests can cross thresholds without waiting.
// Messages contain only fixed Japanese wording, fixed kinds and numbers.

export const TASK_NAMES = Object.freeze([
  'sla-alerts', 'automation', 'draflow', 'schedules',
  'absences', 'monthly-report', 'deliveries', 'retention',
]);

export const ALERT_KINDS = Object.freeze([
  'service', 'monitor-access', 'scheduled', 'errors', 'deliveries',
  'work-jobs', 'integrations', 'access-ledger', 'retention', 'scheduler-key', 'monitor-key',
]);

export const KEY_STAGES = Object.freeze(['14d', '3d', 'expired']);

export const THRESHOLDS = Object.freeze({
  serviceFailures: 3,
  monitorAccessFailures: 3,
  recoveryChecks: 5,
  observationGapMs: 5 * 60 * 1000,
  repeatMs: 4 * 60 * 60 * 1000,
  scheduledMaxAgeMs: 10 * 60 * 1000,
  accessLedgerMaxAgeMs: 15 * 60 * 1000,
  accessLedgerAheadMs: 60 * 1000,
  retentionPendingFileMs: 3 * 24 * 60 * 60 * 1000,
  errorsWindowSeconds: 300,
  errorsThreshold: 5,
  deliveriesOverdueMs: 15 * 60 * 1000,
  deliveriesFailedThreshold: 1,
  deliveriesFailureWindowMs: 60 * 60 * 1000,
  workJobsOverdueMs: 15 * 60 * 1000,
  workJobsAttentionThreshold: 1,
  integrationsWaitingMs: 30 * 60 * 1000,
  integrationsAttentionThreshold: 1,
  integrationsRunningStaleMs: 30 * 60 * 1000,
  keyWarnMs: 14 * 24 * 60 * 60 * 1000,
  keyUrgentMs: 3 * 24 * 60 * 60 * 1000,
  keyExpiredMs: 0,
});

const STATE_KEYS = [
  'version', 'url', 'company', 'upSince', 'lastCheckedAt', 'healthFailures', 'statusFailures',
  'alerts', 'recovery', 'pending',
];
const DETAIL_KEYS = [
  'count', 'tasks', 'dueCount', 'failedLastHour', 'attention',
  'waitingCount', 'stage', 'expiresAt', 'clockBlocked', 'failed', 'pendingFiles',
];
const DETAIL_NUMBERS = ['count', 'dueCount', 'failedLastHour', 'attention', 'waitingCount',
  'clockBlocked', 'failed', 'pendingFiles'];

const KIND_INFO = Object.freeze({
  service: { label: '停止・DBの異常', heading: '停止・DBの異常' },
  'monitor-access': { label: '監視の状態取得失敗', heading: '監視の状態取得失敗' },
  scheduled: { label: '定時の処理の停止', heading: '定時の処理の停止' },
  errors: { label: '内部エラーの増加', heading: '内部エラーの増加' },
  deliveries: { label: '通知配送の滞留・失敗', heading: '通知配送の滞留・失敗' },
  'work-jobs': { label: '承認済み作業の滞留', heading: '承認済み作業の滞留' },
  integrations: { label: '外部連携の滞留・失敗', heading: '外部連携の滞留・失敗' },
  'access-ledger': { label: '権限の控えの書き出し', heading: '権限の控えの書き出し' },
  retention: { label: '保持データの自動削除', heading: '保持データの自動削除' },
  'scheduler-key': { label: '定時の鍵の期限', heading: '定時の鍵の期限' },
  'monitor-key': { label: '監視の鍵の期限', heading: '監視の鍵の期限' },
});

const STAGE_LABELS = Object.freeze({
  '14d': '残り14日以下',
  '3d': '残り3日以下',
  expired: '期限切れ',
});

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function parseInstant(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isoAt(value) {
  const ms = parseInstant(value);
  if (ms === null) throw new Error('Invalid monitoring time');
  return new Date(ms).toISOString();
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isExpiry(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0;
  if (typeof value !== 'string') return false;
  const ms = parseInstant(value);
  return ms !== null && ms > 0;
}

function expiryMs(value) {
  return parseInstant(value);
}

export function keyStage(expiresAt, nowMs) {
  const remaining = expiresAt - nowMs;
  if (remaining <= THRESHOLDS.keyExpiredMs) return 'expired';
  if (remaining <= THRESHOLDS.keyUrgentMs) return '3d';
  if (remaining <= THRESHOLDS.keyWarnMs) return '14d';
  return null;
}

function validDetail(detail) {
  if (!isObject(detail)) return false;
  for (const key of Object.keys(detail)) {
    if (!DETAIL_KEYS.includes(key)) return false;
  }
  for (const key of DETAIL_NUMBERS) {
    if (key in detail && !isCount(detail[key])) return false;
  }
  if ('tasks' in detail) {
    if (!Array.isArray(detail.tasks)
      || detail.tasks.some((task) => typeof task !== 'string' || !TASK_NAMES.includes(task))) {
      return false;
    }
  }
  if ('stage' in detail && !KEY_STAGES.includes(detail.stage)) return false;
  if ('expiresAt' in detail && !Number.isSafeInteger(detail.expiresAt)) return false;
  return true;
}

function validEvent(event) {
  if (!isObject(event)) return false;
  if (Object.keys(event).some((key) => !['kind', 'state', 'startedAt', 'detail'].includes(key))) {
    return false;
  }
  if (!ALERT_KINDS.includes(event.kind)) return false;
  if (!['anomaly', 'recovery'].includes(event.state)) return false;
  if (parseInstant(event.startedAt) === null) return false;
  if (!validDetail(event.detail)) return false;
  return true;
}

export function validateStatus(value) {
  if (!isObject(value)) return false;
  const top = ['schemaVersion', 'now', 'scheduled', 'monitorKeyExpiresAt', 'errors',
    'deliveries', 'workJobs', 'integrations', 'accessLedger', 'retention'];
  if (Object.keys(value).some((key) => !top.includes(key))) return false;
  if (!top.every((key) => key in value)) return false;
  if (value.schemaVersion !== 1 || parseInstant(value.now) === null) return false;
  if (!isObject(value.scheduled)) return false;
  if (Object.keys(value.scheduled).some((key) => !['tasks', 'keyExpiresAt'].includes(key))) return false;
  if (!('tasks' in value.scheduled) || !isObject(value.scheduled.tasks)) return false;
  if (Object.keys(value.scheduled.tasks).some((key) => !TASK_NAMES.includes(key))) return false;
  for (const task of TASK_NAMES) {
    if (!Object.hasOwn(value.scheduled.tasks, task)) return false;
    const entry = value.scheduled.tasks[task];
    if (!isObject(entry) || Object.keys(entry).some((key) => key !== 'lastSucceededAt')) return false;
    if (!Object.hasOwn(entry, 'lastSucceededAt')) return false;
    if (entry.lastSucceededAt !== null && parseInstant(entry.lastSucceededAt) === null) return false;
  }
  if (!isExpiry(value.scheduled.keyExpiresAt) || !isExpiry(value.monitorKeyExpiresAt)) return false;
  if (!isObject(value.errors)) return false;
  if (Object.keys(value.errors).some((key) => !['windowSeconds', 'count'].includes(key))) return false;
  if (value.errors.windowSeconds !== THRESHOLDS.errorsWindowSeconds) return false;
  if (!isCount(value.errors.count)) return false;
  if (!isObject(value.deliveries)) return false;
  if (Object.keys(value.deliveries).some((key) => !['oldestDueAt', 'dueCount', 'failedLastHour'].includes(key))) return false;
  if (value.deliveries.oldestDueAt !== null && parseInstant(value.deliveries.oldestDueAt) === null) return false;
  if (!isCount(value.deliveries.dueCount) || !isCount(value.deliveries.failedLastHour)) return false;
  if (!isObject(value.workJobs)) return false;
  if (Object.keys(value.workJobs).some((key) => !['oldestDueAt', 'dueCount', 'attention'].includes(key))) return false;
  if (value.workJobs.oldestDueAt !== null && parseInstant(value.workJobs.oldestDueAt) === null) return false;
  if (!isCount(value.workJobs.dueCount) || !isCount(value.workJobs.attention)) return false;
  if (!isObject(value.integrations)) return false;
  if (Object.keys(value.integrations).some((key) => !['oldestWaitingAt', 'waitingCount', 'attention'].includes(key))) return false;
  if (value.integrations.oldestWaitingAt !== null && parseInstant(value.integrations.oldestWaitingAt) === null) return false;
  if (!isCount(value.integrations.waitingCount) || !isCount(value.integrations.attention)) return false;
  if (!isObject(value.accessLedger)) return false;
  if (Object.keys(value.accessLedger).some((key) => key !== 'lastExportedAt')) return false;
  if (!Object.hasOwn(value.accessLedger, 'lastExportedAt')) return false;
  if (value.accessLedger.lastExportedAt !== null && parseInstant(value.accessLedger.lastExportedAt) === null) return false;
  if (!isObject(value.retention)) return false;
  if (Object.keys(value.retention).some((key) => ![
    'deletion', 'clockBlockedAt', 'lastDeletedAt', 'lastFailedAt',
    'pendingFiles', 'oldestPendingFileAt', 'restorePending',
  ].includes(key))) return false;
  if (!['off', 'on', 'clock_blocked'].includes(value.retention.deletion)) return false;
  for (const key of ['clockBlockedAt', 'lastDeletedAt', 'lastFailedAt', 'oldestPendingFileAt']) {
    const raw = value.retention[key];
    if (raw !== null && parseInstant(raw) === null) return false;
  }
  if (!isCount(value.retention.pendingFiles) || typeof value.retention.restorePending !== 'boolean') return false;
  return true;
}

export function createInitialState({ url, company = null } = {}) {
  if (typeof url !== 'string' || !url) throw new Error('Invalid monitoring URL');
  if (company !== null && typeof company !== 'string') throw new Error('Invalid monitoring company');
  return {
    version: 1,
    url,
    company,
    upSince: null,
    lastCheckedAt: null,
    healthFailures: 0,
    statusFailures: 0,
    alerts: {},
    recovery: {},
    pending: null,
  };
}

export function validateState(value, { url, company = null } = {}) {
  const invalid = () => { throw new Error('状態ファイルの形式が正しくありません。'); };
  if (!isObject(value)) invalid();
  if (Object.keys(value).some((key) => !STATE_KEYS.includes(key)) || !STATE_KEYS.every((key) => key in value)) {
    invalid();
  }
  if (value.version !== 1) invalid();
  if (typeof value.url !== 'string') invalid();
  if (!(value.company === null || typeof value.company === 'string')) invalid();
  if (value.url !== url || value.company !== company) {
    throw new Error('状態ファイルの会社IDまたはURLが設定と一致しません。');
  }
  if (value.upSince !== null && parseInstant(value.upSince) === null) invalid();
  if (value.lastCheckedAt !== null && parseInstant(value.lastCheckedAt) === null) invalid();
  if (!isCount(value.healthFailures) || !isCount(value.statusFailures)) invalid();
  if (!isObject(value.alerts)) invalid();
  for (const [kind, alert] of Object.entries(value.alerts)) {
    if (!ALERT_KINDS.includes(kind) || !isObject(alert)
      || Object.keys(alert).some((key) => !['startedAt', 'lastNotifiedAt', 'detail'].includes(key))
      || parseInstant(alert.startedAt) === null
      || !(alert.lastNotifiedAt === null || parseInstant(alert.lastNotifiedAt) !== null)
      || !validDetail(alert.detail)) invalid();
  }
  if (!isObject(value.recovery)) invalid();
  for (const [kind, count] of Object.entries(value.recovery)) {
    if (!ALERT_KINDS.includes(kind) || !Number.isSafeInteger(count) || count < 1) invalid();
  }
  if (value.pending !== null) {
    if (!isObject(value.pending)
      || Object.keys(value.pending).some((key) => key !== 'events')
      || !Array.isArray(value.pending.events) || value.pending.events.length === 0
      || value.pending.events.some((event) => !validEvent(event))) invalid();
  }
  return value;
}

export function prepareStateForStart(state) {
  return {
    ...state,
    alerts: Object.fromEntries(Object.entries(state.alerts).map(([kind, alert]) => [
      kind, { ...alert, detail: { ...alert.detail } },
    ])),
    recovery: { ...state.recovery },
    pending: state.pending
      ? { events: state.pending.events.map((event) => ({ ...event, detail: { ...event.detail } })) }
      : null,
  };
}

function cloneEvent(event) {
  return {
    kind: event.kind,
    state: event.state,
    startedAt: event.startedAt,
    detail: {
      ...event.detail,
      ...(event.detail.tasks ? { tasks: [...event.detail.tasks] } : {}),
    },
  };
}

function hasPendingAnomaly(state, kind) {
  return Boolean(state.pending?.events.some((event) => event.kind === kind && event.state === 'anomaly'));
}

function addEvent(events, kind, stateName, startedAt, detail) {
  events.push(cloneEvent({ kind, state: stateName, startedAt, detail }));
}

function updateCondition(state, kind, abnormal, detail, startedAt, clockMs, events) {
  const alert = state.alerts[kind];
  if (abnormal) {
    delete state.recovery[kind];
    if (!alert) {
      state.alerts[kind] = { startedAt, lastNotifiedAt: null, detail };
      addEvent(events, kind, 'anomaly', startedAt, detail);
      return;
    }
    alert.detail = detail;
    if (alert.lastNotifiedAt === null) {
      if (!hasPendingAnomaly(state, kind) && !state.pending?.events.some((event) => event.kind === kind)) {
        addEvent(events, kind, 'anomaly', alert.startedAt, detail);
      }
      return;
    }
    if (clockMs - parseInstant(alert.lastNotifiedAt) >= THRESHOLDS.repeatMs
        && !hasPendingAnomaly(state, kind)) {
      addEvent(events, kind, 'anomaly', alert.startedAt, detail);
    }
    return;
  }
  if (!alert) {
    delete state.recovery[kind];
    return;
  }
  const count = (state.recovery[kind] ?? 0) + 1;
  if (count >= THRESHOLDS.recoveryChecks) {
    delete state.alerts[kind];
    delete state.recovery[kind];
    addEvent(events, kind, 'recovery', alert.startedAt, alert.detail);
  } else {
    state.recovery[kind] = count;
  }
}

function stageSeverity(stage) {
  return stage === 'expired' ? 3 : stage === '3d' ? 2 : stage === '14d' ? 1 : 0;
}

function updateKey(state, kind, expiresAt, stage, statusNowIso, clockMs, events) {
  const alert = state.alerts[kind];
  if (stage !== null) {
    delete state.recovery[kind];
    const detail = { count: 1, stage, expiresAt };
    if (!alert) {
      state.alerts[kind] = { startedAt: statusNowIso, lastNotifiedAt: null, detail };
      addEvent(events, kind, 'anomaly', statusNowIso, detail);
      return;
    }
    const oldDetail = alert.detail;
    if (expiresAt !== oldDetail.expiresAt) {
      if (expiresAt > oldDetail.expiresAt) {
        addEvent(events, kind, 'recovery', alert.startedAt, oldDetail);
        state.alerts[kind] = { startedAt: statusNowIso, lastNotifiedAt: null, detail };
        addEvent(events, kind, 'anomaly', statusNowIso, detail);
      } else {
        state.alerts[kind] = { startedAt: alert.startedAt, lastNotifiedAt: null, detail };
        addEvent(events, kind, 'anomaly', alert.startedAt, detail);
      }
      return;
    }
    if (stage !== oldDetail.stage) {
      if (stageSeverity(stage) > stageSeverity(oldDetail.stage)) {
        state.alerts[kind] = { startedAt: alert.startedAt, lastNotifiedAt: alert.lastNotifiedAt, detail };
        addEvent(events, kind, 'anomaly', alert.startedAt, detail);
      } else {
        addEvent(events, kind, 'recovery', alert.startedAt, oldDetail);
        state.alerts[kind] = { startedAt: statusNowIso, lastNotifiedAt: null, detail };
        addEvent(events, kind, 'anomaly', statusNowIso, detail);
      }
      return;
    }
    // Same stage and expiry: never repeat a key warning.
    alert.detail = detail;
    return;
  }
  if (!alert) {
    delete state.recovery[kind];
    return;
  }
  const oldExpiry = alert.detail.expiresAt;
  if (expiresAt !== oldExpiry) {
    delete state.alerts[kind];
    delete state.recovery[kind];
    addEvent(events, kind, 'recovery', alert.startedAt, alert.detail);
    return;
  }
  updateCondition(state, kind, false, alert.detail, statusNowIso, clockMs, events);
}

function mergePending(existing, incoming) {
  const result = (existing ?? []).map(cloneEvent);
  for (const event of incoming) {
    // Keep the newest event of a kind last, so one combined notice always ends
    // with the current state.
    const index = result.findIndex((item) => item.kind === event.kind && item.state === event.state);
    if (index >= 0) result.splice(index, 1);
    result.push(cloneEvent(event));
  }
  return result;
}

export function evaluateMonitor({
  state: previous,
  now,
  health,
  status = null,
  statusChecked = false,
  keyMode = false,
}) {
  const clockMs = parseInstant(now);
  if (clockMs === null) throw new Error('Invalid monitoring clock');
  if (typeof health !== 'boolean') throw new Error('Invalid health observation');
  const state = {
    ...previous,
    alerts: Object.fromEntries(Object.entries(previous.alerts).map(([kind, alert]) => [
      kind, { ...alert, detail: { ...alert.detail, ...(alert.detail.tasks ? { tasks: [...alert.detail.tasks] } : {}) } },
    ])),
    recovery: { ...previous.recovery },
    pending: previous.pending
      ? { events: previous.pending.events.map(cloneEvent) }
      : null,
  };
  const events = [];
  const startedAt = new Date(clockMs).toISOString();

  // Service availability from /health.
  if (health) state.healthFailures = 0;
  else state.healthFailures += 1;
  updateCondition(state, 'service', state.healthFailures >= THRESHOLDS.serviceFailures,
    { count: state.healthFailures }, startedAt, clockMs, events);

  // Monitoring status is only meaningful while health is normal.
  if (keyMode) {
    if (health) {
      if (statusChecked && status) state.statusFailures = 0;
      else state.statusFailures += 1;
      updateCondition(state, 'monitor-access',
        state.statusFailures >= THRESHOLDS.monitorAccessFailures,
        { count: state.statusFailures }, startedAt, clockMs, events);
    } else {
      state.statusFailures = 0;
    }
  }

  // Restart the grace period after a real outage or a gap in this monitor's own
  // observation. A single failed check does not hide work that has stopped.
  const lastChecked = parseInstant(state.lastCheckedAt);
  if (state.healthFailures >= THRESHOLDS.serviceFailures
      || state.statusFailures >= THRESHOLDS.monitorAccessFailures
      || (lastChecked !== null && clockMs - lastChecked >= THRESHOLDS.observationGapMs)) {
    state.upSince = null;
  }
  state.lastCheckedAt = startedAt;

  const hasStatus = keyMode && health && statusChecked && status !== null;
  if (hasStatus) {
    if (!validateStatus(status)) throw new Error('Invalid monitoring status shape');
    const statusNowMs = parseInstant(status.now);
    const statusNowIso = new Date(statusNowMs).toISOString();
    if (state.upSince === null) state.upSince = statusNowIso;
    const upSinceMs = parseInstant(state.upSince);

    // Scheduled work last success, measured against SURF's own clock.
    const stopped = [];
    for (const task of TASK_NAMES) {
      const last = parseInstant(status.scheduled.tasks[task].lastSucceededAt);
      // Once stopped work is reported, only a later success can recover it.
      const reported = state.alerts.scheduled?.detail.tasks?.includes(task);
      const baseline = reported ? last ?? -Infinity : Math.max(last ?? -Infinity, upSinceMs);
      if (statusNowMs - baseline >= THRESHOLDS.scheduledMaxAgeMs) stopped.push(task);
    }
    updateCondition(state, 'scheduled', stopped.length > 0,
      { count: stopped.length, tasks: stopped }, statusNowIso, clockMs, events);

    // Recent internal errors.
    const errorsCount = status.errors.count;
    updateCondition(state, 'errors', errorsCount >= THRESHOLDS.errorsThreshold,
      { count: errorsCount }, statusNowIso, clockMs, events);

    // Delivery backlog and failures.
    const oldestDue = parseInstant(status.deliveries.oldestDueAt);
    const deliveriesOverdue = status.deliveries.dueCount > 0 && oldestDue !== null
      && statusNowMs - oldestDue >= THRESHOLDS.deliveriesOverdueMs;
    const deliveriesFailed = status.deliveries.failedLastHour >= THRESHOLDS.deliveriesFailedThreshold;
    updateCondition(state, 'deliveries', deliveriesOverdue || deliveriesFailed, {
      count: status.deliveries.dueCount + status.deliveries.failedLastHour,
      dueCount: status.deliveries.dueCount,
      failedLastHour: status.deliveries.failedLastHour,
    }, statusNowIso, clockMs, events);

    // Approved work jobs.
    const oldestWork = parseInstant(status.workJobs.oldestDueAt);
    const workOverdue = status.workJobs.dueCount > 0 && oldestWork !== null
      && statusNowMs - oldestWork >= THRESHOLDS.workJobsOverdueMs;
    const workAttention = status.workJobs.attention >= THRESHOLDS.workJobsAttentionThreshold;
    updateCondition(state, 'work-jobs', workOverdue || workAttention, {
      count: status.workJobs.dueCount + status.workJobs.attention,
      dueCount: status.workJobs.dueCount,
      attention: status.workJobs.attention,
    }, statusNowIso, clockMs, events);

    // External integrations.
    const oldestWaiting = parseInstant(status.integrations.oldestWaitingAt);
    const integrationWaiting = status.integrations.waitingCount > 0 && oldestWaiting !== null
      && statusNowMs - oldestWaiting >= THRESHOLDS.integrationsWaitingMs;
    const integrationAttention = status.integrations.attention >= THRESHOLDS.integrationsAttentionThreshold;
    updateCondition(state, 'integrations', integrationWaiting || integrationAttention, {
      count: status.integrations.waitingCount + status.integrations.attention,
      waitingCount: status.integrations.waitingCount,
      attention: status.integrations.attention,
    }, statusNowIso, clockMs, events);

    // Access ledger export freshness. No grace period: the server exports right after it starts.
    // A time ahead of the server clock (the clock went back) says nothing about recent exports.
    const lastExported = parseInstant(status.accessLedger.lastExportedAt);
    const ledgerAge = lastExported === null ? Infinity : statusNowMs - lastExported;
    const ledgerStale = ledgerAge >= THRESHOLDS.accessLedgerMaxAgeMs
      || ledgerAge <= -THRESHOLDS.accessLedgerAheadMs;
    updateCondition(state, 'access-ledger', ledgerStale, { count: 1 }, statusNowIso, clockMs, events);

    // Retention deletion: missing clock confirmation, a failure that no later
    // full pass has settled (the server clears lastFailedAt then), or R2 pending
    // files older than three days.
    const retention = status.retention;
    const retentionClockBlocked = retention.deletion === 'clock_blocked';
    const lastFailed = parseInstant(retention.lastFailedAt);
    const retentionFailed = retention.deletion !== 'off' && lastFailed !== null;
    const oldestPending = parseInstant(retention.oldestPendingFileAt);
    const retentionPending = retention.pendingFiles > 0 && oldestPending !== null
      && statusNowMs - oldestPending >= THRESHOLDS.retentionPendingFileMs;
    const retentionProblems = Number(retentionClockBlocked) + Number(retentionFailed)
      + Number(retentionPending);
    updateCondition(state, 'retention', retentionProblems > 0, {
      count: Math.max(1, retentionProblems),
      clockBlocked: retentionClockBlocked ? 1 : 0,
      failed: retentionFailed ? 1 : 0,
      pendingFiles: retention.pendingFiles,
    }, statusNowIso, clockMs, events);

    // Key expiry stages, measured against SURF's own clock.
    for (const [kind, rawExpiry] of [
      ['scheduler-key', status.scheduled.keyExpiresAt],
      ['monitor-key', status.monitorKeyExpiresAt],
    ]) {
      const expiry = expiryMs(rawExpiry);
      if (expiry === null) throw new Error('Invalid monitoring key expiry');
      updateKey(state, kind, expiry, keyStage(expiry, statusNowMs),
        statusNowIso, clockMs, events);
    }
  }

  const pendingEvents = mergePending(state.pending?.events ?? [], events);
  state.pending = pendingEvents.length ? { events: pendingEvents } : null;
  return {
    state,
    notification: state.pending ? { events: state.pending.events.map(cloneEvent) } : null,
  };
}

export function confirmNotification(state, sentAt) {
  const sentIso = isoAt(sentAt);
  const next = {
    ...state,
    alerts: Object.fromEntries(Object.entries(state.alerts).map(([kind, alert]) => [
      kind, { ...alert, detail: { ...alert.detail, ...(alert.detail.tasks ? { tasks: [...alert.detail.tasks] } : {}) } },
    ])),
    recovery: { ...state.recovery },
    pending: null,
  };
  const sentKinds = new Set((state.pending?.events ?? [])
    .filter((event) => event.state === 'anomaly')
    .map((event) => event.kind));
  for (const kind of sentKinds) {
    if (next.alerts[kind]) next.alerts[kind].lastNotifiedAt = sentIso;
  }
  return next;
}

export function formatJst(value) {
  const ms = parseInstant(value);
  if (ms === null) return '時刻不明';
  const date = new Date(ms + 9 * 60 * 60 * 1000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  const hour = String(date.getUTCHours()).padStart(2, '0');
  const minute = String(date.getUTCMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${minute} JST`;
}

function fixedNumber(value, fallback = 0) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function detailText(event) {
  const detail = isObject(event.detail) ? event.detail : {};
  const count = fixedNumber(detail.count, 1);
  switch (event.kind) {
    case 'service':
    case 'monitor-access':
      return `続けて失敗: ${count}回`;
    case 'scheduled': {
      const tasks = Array.isArray(detail.tasks)
        ? detail.tasks.filter((task) => TASK_NAMES.includes(task))
        : [];
      return `件数: ${count}件${tasks.length ? `（${tasks.join('、')}）` : ''}`;
    }
    case 'deliveries':
      return `件数: ${count}件（未配送 ${fixedNumber(detail.dueCount)}件、直近1時間の失敗 ${fixedNumber(detail.failedLastHour)}件）`;
    case 'work-jobs':
      return `件数: ${count}件（未処理 ${fixedNumber(detail.dueCount)}件、要対応 ${fixedNumber(detail.attention)}件）`;
    case 'integrations':
      return `件数: ${count}件（待機 ${fixedNumber(detail.waitingCount)}件、要対応 ${fixedNumber(detail.attention)}件）`;
    case 'retention':
      return `件数: ${count}件（時計停止 ${fixedNumber(detail.clockBlocked)}件、失敗 ${fixedNumber(detail.failed)}件、R2の残り ${fixedNumber(detail.pendingFiles)}件）`;
    case 'scheduler-key':
    case 'monitor-key': {
      const stage = KEY_STAGES.includes(detail.stage) ? STAGE_LABELS[detail.stage] : '期限';
      return `件数: ${count}件（${stage}）`;
    }
    default:
      return `件数: ${count}件`;
  }
}

export function formatNotificationText(events) {
  if (!Array.isArray(events) || events.length === 0) throw new Error('No monitoring events');
  const lines = [`【SURF監視】通知 ${events.length}件`];
  for (const event of events) {
    const info = KIND_INFO[event.kind];
    if (!info) throw new Error('Unknown monitoring event kind');
    const stateLabel = event.state === 'anomaly' ? '異常' : '回復';
    lines.push(
      `- ${stateLabel}: ${info.label} / ${detailText(event)} / 始まった時刻: ${formatJst(event.startedAt)} / 手順: docs/monitoring.md「${info.heading}」`,
    );
  }
  return lines.join('\n');
}

export function buildNotificationPayload(events, format = 'slack') {
  const text = formatNotificationText(events);
  if (format === 'slack') return { text };
  if (format === 'teams') {
    return {
      type: 'message',
      attachments: [{
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [{ type: 'TextBlock', text, wrap: true }],
        },
      }],
    };
  }
  throw new Error('Unsupported monitoring notification format');
}
