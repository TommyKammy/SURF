import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  TASK_NAMES, THRESHOLDS, buildNotificationPayload, confirmNotification,
  createInitialState, evaluateMonitor, formatNotificationText, keyStage,
  prepareStateForStart, validateState, validateStatus,
} from '../local/monitor-rules.mjs';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-27T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function makeStatus(nowMs, patch = {}) {
  return {
    schemaVersion: 1,
    now: iso(nowMs),
    scheduled: {
      tasks: Object.fromEntries(TASK_NAMES.map((task) => [
        task, { lastSucceededAt: iso(nowMs) },
      ])),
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
  };
}

function initialState(keyMode = false, status = null) {
  return {
    state: createInitialState({ url: 'http://127.0.0.1:8794', company: keyMode ? 'alpha' : null }),
    keyMode,
    status,
  };
}

function check(state, {
  now = T0, health = true, status = null, statusChecked = false, keyMode = false,
}) {
  return evaluateMonitor({
    state, now: iso(now), health, status, statusChecked, keyMode,
  });
}

// The monitor has been checking every minute up to this check.
function watched(state, now) {
  return { ...state, lastCheckedAt: iso(now - MINUTE) };
}

function kinds(notification) {
  return notification?.events.map((event) => `${event.kind}:${event.state}`) ?? [];
}

test('thresholds at the boundary, recovery and repeats follow monitor-rules constants', async () => {
  // Service: 3 consecutive failures, then 5 consecutive normal checks.
  {
    const { state: base } = initialState();
    const first = check(base, { now: T0, health: false });
    assert.deepEqual(kinds(first.notification), []);
    const second = check(first.state, { now: T0 + 1000, health: false });
    assert.deepEqual(kinds(second.notification), []);
    const third = check(second.state, { now: T0 + 2000, health: false });
    assert.deepEqual(kinds(third.notification), ['service:anomaly']);
    assert.equal(notificationText(third.notification).includes('停止・DBの異常'), true);
    assert.match(notificationText(third.notification), /始まった時刻: 2026-12-27 09:00 JST/);
    const sent = confirmNotification(third.state, T0 + 2000);
    let normal = sent;
    for (let i = 0; i < THRESHOLDS.recoveryChecks - 1; i += 1) {
      const result = check(normal, { now: T0 + 3000 + i * 1000, health: true });
      assert.deepEqual(kinds(result.notification), []);
      normal = result.state;
    }
    const recovery = check(normal, { now: T0 + 3000 + 4 * 1000, health: true });
    assert.deepEqual(kinds(recovery.notification), ['service:recovery']);
  }

  // Monitor access: health normal but status failures.
  {
    const { state: base } = initialState(true);
    let state = base;
    for (let i = 0; i < THRESHOLDS.monitorAccessFailures - 1; i += 1) {
      const result = check(state, {
        now: T0 + i * 1000, keyMode: true, statusChecked: true, status: null,
      });
      assert.deepEqual(kinds(result.notification), []);
      state = result.state;
    }
    const failed = check(state, {
      now: T0 + 2000, keyMode: true, statusChecked: true, status: null,
    });
    assert.deepEqual(kinds(failed.notification), ['monitor-access:anomaly']);
    const sent = confirmNotification(failed.state, T0 + 2000);
    const okStatus = makeStatus(T0 + 3000);
    let okState = sent;
    for (let i = 0; i < THRESHOLDS.recoveryChecks - 1; i += 1) {
      const result = check(okState, {
        now: T0 + 3000, keyMode: true, statusChecked: true, status: okStatus,
      });
      assert.deepEqual(kinds(result.notification).filter((kind) => kind.startsWith('monitor-access')), []);
      okState = result.state;
    }
    const recovered = check(okState, {
      now: T0 + 3000, keyMode: true, statusChecked: true, status: okStatus,
    });
    assert.ok(kinds(recovered.notification).includes('monitor-access:recovery'));
  }

  // Scheduled: exactly at 10 minutes stalls, 1 ms before does not.
  {
    const { state: base } = initialState(true);
    const initial = check(base, {
      now: T0, keyMode: true, statusChecked: true, status: makeStatus(T0),
    });
    assert.deepEqual(kinds(initial.notification), []);
    const before = check(watched(initial.state, T0 + THRESHOLDS.scheduledMaxAgeMs - 1), {
      now: T0 + THRESHOLDS.scheduledMaxAgeMs - 1, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + THRESHOLDS.scheduledMaxAgeMs - 1, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [task, { lastSucceededAt: iso(T0) }])),
        },
      }),
    });
    assert.deepEqual(kinds(before.notification), []);
    const at = check(watched(initial.state, T0 + THRESHOLDS.scheduledMaxAgeMs), {
      now: T0 + THRESHOLDS.scheduledMaxAgeMs, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + THRESHOLDS.scheduledMaxAgeMs, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [task, { lastSucceededAt: iso(T0) }])),
        },
      }),
    });
    assert.deepEqual(kinds(at.notification), ['scheduled:anomaly']);
    assert.match(notificationText(at.notification), /sla-alerts/);
    assert.match(notificationText(at.notification), /定時の処理の停止/);
  }

  // Errors: 4 no, 5 yes.
  {
    const { state: base } = initialState(true);
    const initial = check(base, { now: T0, keyMode: true, statusChecked: true, status: makeStatus(T0) });
    const four = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, { errors: { windowSeconds: 300, count: 4 } }),
    });
    assert.deepEqual(kinds(four.notification), []);
    const five = check(four.state, {
      now: T0 + 2000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 2000, { errors: { windowSeconds: 300, count: 5 } }),
    });
    assert.deepEqual(kinds(five.notification), ['errors:anomaly']);
  }

  // Deliveries: 15 minutes overdue or one failure in the last hour.
  {
    const { state: base } = initialState(true);
    const initial = check(base, { now: T0, keyMode: true, statusChecked: true, status: makeStatus(T0) });
    const justBefore = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, {
        deliveries: {
          oldestDueAt: iso(T0 + 1000 - THRESHOLDS.deliveriesOverdueMs + 1),
          dueCount: 1, failedLastHour: 0,
        },
      }),
    });
    assert.deepEqual(kinds(justBefore.notification), []);
    const at = check(justBefore.state, {
      now: T0 + 2000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 2000, {
        deliveries: {
          oldestDueAt: iso(T0 + 2000 - THRESHOLDS.deliveriesOverdueMs),
          dueCount: 1, failedLastHour: 0,
        },
      }),
    });
    assert.deepEqual(kinds(at.notification), ['deliveries:anomaly']);
    const failed = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, {
        deliveries: { oldestDueAt: null, dueCount: 0, failedLastHour: 1 },
      }),
    });
    assert.deepEqual(kinds(failed.notification), ['deliveries:anomaly']);
  }

  // Work jobs: 15 minutes overdue or attention.
  {
    const { state: base } = initialState(true);
    const initial = check(base, { now: T0, keyMode: true, statusChecked: true, status: makeStatus(T0) });
    const justBefore = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, {
        workJobs: {
          oldestDueAt: iso(T0 + 1000 - THRESHOLDS.workJobsOverdueMs + 1),
          dueCount: 1, attention: 0,
        },
      }),
    });
    assert.deepEqual(kinds(justBefore.notification), []);
    const at = check(justBefore.state, {
      now: T0 + 2000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 2000, {
        workJobs: {
          oldestDueAt: iso(T0 + 2000 - THRESHOLDS.workJobsOverdueMs),
          dueCount: 1, attention: 0,
        },
      }),
    });
    assert.deepEqual(kinds(at.notification), ['work-jobs:anomaly']);
    const attention = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, {
        workJobs: { oldestDueAt: null, dueCount: 0, attention: 1 },
      }),
    });
    assert.deepEqual(kinds(attention.notification), ['work-jobs:anomaly']);
  }

  // Integrations: 30 minutes waiting or attention.
  {
    const { state: base } = initialState(true);
    const initial = check(base, { now: T0, keyMode: true, statusChecked: true, status: makeStatus(T0) });
    const justBefore = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, {
        integrations: {
          oldestWaitingAt: iso(T0 + 1000 - THRESHOLDS.integrationsWaitingMs + 1),
          waitingCount: 1, attention: 0,
        },
      }),
    });
    assert.deepEqual(kinds(justBefore.notification), []);
    const at = check(justBefore.state, {
      now: T0 + 2000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 2000, {
        integrations: {
          oldestWaitingAt: iso(T0 + 2000 - THRESHOLDS.integrationsWaitingMs),
          waitingCount: 1, attention: 0,
        },
      }),
    });
    assert.deepEqual(kinds(at.notification), ['integrations:anomaly']);
    const attention = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1000, {
        integrations: { oldestWaitingAt: null, waitingCount: 0, attention: 1 },
      }),
    });
    assert.deepEqual(kinds(attention.notification), ['integrations:anomaly']);
  }
});

function notificationText(notification) {
  return formatNotificationText(notification.events);
}

test('repeat every four hours, key stages progress immediately and recovery needs five checks', async () => {
  const { state: base } = initialState(true);
  const initial = check(base, {
    now: T0, keyMode: true, statusChecked: true,
    status: makeStatus(T0, { errors: { windowSeconds: 300, count: 5 } }),
  });
  assert.deepEqual(kinds(initial.notification), ['errors:anomaly']);
  const sent = confirmNotification(initial.state, T0);
  const justBefore = check(sent, {
    now: T0 + THRESHOLDS.repeatMs - 1, keyMode: true, statusChecked: true,
    status: makeStatus(T0 + THRESHOLDS.repeatMs - 1, {
      scheduled: {
        tasks: Object.fromEntries(TASK_NAMES.map((task) => [
          task, { lastSucceededAt: iso(T0 + THRESHOLDS.repeatMs - 1) },
        ])),
      },
      errors: { windowSeconds: 300, count: 5 },
    }),
  });
  assert.deepEqual(kinds(justBefore.notification), []);
  const at = check(sent, {
    now: T0 + THRESHOLDS.repeatMs, keyMode: true, statusChecked: true,
    status: makeStatus(T0 + THRESHOLDS.repeatMs, {
      scheduled: {
        tasks: Object.fromEntries(TASK_NAMES.map((task) => [
          task, { lastSucceededAt: iso(T0 + THRESHOLDS.repeatMs) },
        ])),
      },
      errors: { windowSeconds: 300, count: 5 },
    }),
  });
  assert.deepEqual(kinds(at.notification), ['errors:anomaly']);

  // Errors that briefly dip and rise again do not add notices while waiting for 5 normal checks.
  const dip = check(sent, {
    now: T0 + 1000, keyMode: true, statusChecked: true,
    status: makeStatus(T0 + 1000, { errors: { windowSeconds: 300, count: 0 } }),
  });
  assert.deepEqual(kinds(dip.notification), []);
  const rise = check(dip.state, {
    now: T0 + 2000, keyMode: true, statusChecked: true,
    status: makeStatus(T0 + 2000, { errors: { windowSeconds: 300, count: 5 } }),
  });
  assert.deepEqual(kinds(rise.notification), []);

  // Key stage: 14d, progression to 3d and expired, no repeat in same stage.
  {
    const { state: base } = initialState(true);
    const expiry = T0 + 14 * DAY;
    const warn = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: makeStatus(T0, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0) },
          ])),
          keyExpiresAt: expiry,
        },
      }),
    });
    assert.ok(kinds(warn.notification).includes('scheduler-key:anomaly'));
    const sent = confirmNotification(warn.state, T0);
    const same = check(sent, {
      now: T0 + 5 * HOUR, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 5 * HOUR, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 + 5 * HOUR) },
          ])),
          keyExpiresAt: expiry,
        },
      }),
    });
    assert.equal(kinds(same.notification).some((kind) => kind.startsWith('scheduler-key')), false);
    const urgent = check(sent, {
      now: T0 + 1 * MINUTE, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 1 * MINUTE, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 + 1 * MINUTE) },
          ])),
          keyExpiresAt: T0 + 1 * MINUTE + 3 * DAY,
        },
      }),
    });
    assert.ok(kinds(urgent.notification).includes('scheduler-key:anomaly'));
    const renewed = check(sent, {
      now: T0 + 2 * MINUTE, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 2 * MINUTE, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 + 2 * MINUTE) },
          ])),
          keyExpiresAt: T0 + 2 * MINUTE + 30 * DAY,
        },
      }),
    });
    assert.ok(kinds(renewed.notification).includes('scheduler-key:recovery'));
    const again = check(confirmNotification(renewed.state, T0 + 2 * MINUTE), {
      now: T0 + 3 * MINUTE, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 3 * MINUTE, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 + 3 * MINUTE) },
          ])),
          keyExpiresAt: T0 + 2 * MINUTE + 30 * DAY,
        },
      }),
    });
    assert.equal(kinds(again.notification).some((kind) => kind.startsWith('scheduler-key')), false);
    assert.equal(keyStage(T0 + 14 * DAY, T0), '14d');
    assert.equal(keyStage(T0 + 14 * DAY + 1, T0), null);
    assert.equal(keyStage(T0 + 3 * DAY, T0), '3d');
    assert.equal(keyStage(T0 + 1, T0), '3d');
    assert.equal(keyStage(T0, T0), 'expired');
  }
});

test('pending failure combined with recovery, freezing while unavailable, restart and clock skew', async () => {
  // Failed send then recovery: one notification contains both anomaly and recovery.
  {
    const { state: base } = initialState(true);
    const anomaly = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: makeStatus(T0, { errors: { windowSeconds: 300, count: 5 } }),
    });
    let state = anomaly.state;
    assert.equal(state.pending.events.length, 1);
    // Do not confirm: the send failed. Five normal checks make a recovery event.
    for (let i = 0; i < THRESHOLDS.recoveryChecks; i += 1) {
      const result = check(state, {
        now: T0 + 1000 + i * 1000, keyMode: true, statusChecked: true,
        status: makeStatus(T0 + 1000 + i * 1000),
      });
      state = result.state;
      if (i < THRESHOLDS.recoveryChecks - 1) assert.equal(result.notification?.events.length, 1);
    }
    const combined = check(state, {
      now: T0 + 6000, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 6000),
    });
    const kindsCombined = combined.state.pending.events.map((event) => `${event.kind}:${event.state}`);
    assert.deepEqual(kindsCombined, ['errors:anomaly', 'errors:recovery']);
  }

  // Frozen while SURF is stopped or status cannot be read.
  {
    const { state: base } = initialState(true);
    const initial = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: makeStatus(T0, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 - 20 * MINUTE) },
          ])),
        },
      }),
    });
    // First check establishes upSince; wait 10 minutes to activate scheduled.
    const wait = check(watched(initial.state, T0 + 10 * MINUTE), {
      now: T0 + 10 * MINUTE, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 10 * MINUTE, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 - 20 * MINUTE) },
          ])),
        },
      }),
    });
    assert.ok(kinds(wait.notification).includes('scheduled:anomaly'));
    const sent = confirmNotification(wait.state, T0 + 10 * MINUTE);
    let frozenState = sent;
    for (let i = 0; i < 8; i += 1) {
      const frozen = check(frozenState, {
        now: T0 + 11 * MINUTE + i * 1000, health: false, keyMode: true,
      });
      assert.equal(frozen.notification?.events.some((event) => event.kind === 'scheduled') ?? false, false);
      frozenState = frozen.state;
    }
    assert.ok(frozenState.alerts.scheduled);
    const afterRestart = prepareStateForStart(sent);
    const firstAfterRestart = check(afterRestart, {
      now: T0 + 12 * MINUTE, keyMode: true, statusChecked: true,
      status: makeStatus(T0 + 12 * MINUTE, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 - 20 * MINUTE) },
          ])),
        },
      }),
    });
    assert.equal(kinds(firstAfterRestart.notification).some((kind) => kind.startsWith('scheduled')), false);

    // Fresh state after a monitor restart waits 10 minutes of continuous normal
    // observation before reporting tasks whose last success is old or absent.
    const fresh = initialState(true).state;
    const oldTasks = {
      tasks: Object.fromEntries(TASK_NAMES.map((task) => [
        task, { lastSucceededAt: iso(T0 - 20 * MINUTE) },
      ])),
    };
    const restartStart = T0 + 12 * MINUTE;
    const restartFirst = check(fresh, {
      now: restartStart, keyMode: true, statusChecked: true,
      status: makeStatus(restartStart, { scheduled: oldTasks }),
    });
    assert.equal(kinds(restartFirst.notification).some((kind) => kind.startsWith('scheduled')), false);
    const restartBefore = check(watched(restartFirst.state, restartStart + THRESHOLDS.scheduledMaxAgeMs - 1), {
      now: restartStart + THRESHOLDS.scheduledMaxAgeMs - 1, keyMode: true, statusChecked: true,
      status: makeStatus(restartStart + THRESHOLDS.scheduledMaxAgeMs - 1, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 - 20 * MINUTE) },
          ])),
        },
      }),
    });
    assert.equal(kinds(restartBefore.notification).some((kind) => kind.startsWith('scheduled')), false);
    const restartAt = check(watched(restartFirst.state, restartStart + THRESHOLDS.scheduledMaxAgeMs), {
      now: restartStart + THRESHOLDS.scheduledMaxAgeMs, keyMode: true, statusChecked: true,
      status: makeStatus(restartStart + THRESHOLDS.scheduledMaxAgeMs, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(T0 - 20 * MINUTE) },
          ])),
        },
      }),
    });
    assert.ok(kinds(restartAt.notification).includes('scheduled:anomaly'));
  }

  // Clock skew: decisions use status.now, not the monitor clock.
  {
    const { state: base } = initialState(true);
    const statusNow = T0;
    const monitorNow = T0 + 5 * DAY;
    const result = check(base, {
      now: monitorNow, keyMode: true, statusChecked: true,
      status: makeStatus(statusNow, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(statusNow - 60 * SECOND) },
          ])),
          keyExpiresAt: statusNow + 20 * DAY,
        },
      }),
    });
    assert.deepEqual(kinds(result.notification), []);
    // Even with a monitor clock far away from status.now, the 10 minute stale check
    // uses status.now for both the last success and the observation start time.
    const before = statusNow - 10 * MINUTE;
    const setup = check(base, {
      now: monitorNow, keyMode: true, statusChecked: true,
      status: makeStatus(before, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(before) },
          ])),
          keyExpiresAt: statusNow + 20 * DAY,
        },
      }),
    });
    assert.deepEqual(kinds(setup.notification), []);
    const stale = check(setup.state, {
      now: T0 - 5 * DAY, keyMode: true, statusChecked: true,
      status: makeStatus(statusNow, {
        scheduled: {
          tasks: Object.fromEntries(TASK_NAMES.map((task) => [
            task, { lastSucceededAt: iso(before) },
          ])),
          keyExpiresAt: statusNow + 20 * DAY,
        },
      }),
    });
    assert.ok(kinds(stale.notification).some((kind) => kind.startsWith('scheduled')));
  }
});

test('status and state validation reject malformed shapes and document thresholds match constants', async () => {
  const good = makeStatus(T0);
  assert.equal(validateStatus(good), true);
  assert.equal(validateStatus({ ...good, extra: true }), false);
  assert.equal(validateStatus({ ...good, schemaVersion: 2 }), false);
  assert.equal(validateStatus({ ...good, errors: { windowSeconds: 60, count: 0 } }), false);
  assert.equal(validateStatus({
    ...good,
    scheduled: { ...good.scheduled, tasks: { ...good.scheduled.tasks, 'sla-alerts': { lastSucceededAt: 'bad' } } },
  }), false);
  assert.equal(validateStatus({
    ...good,
    scheduled: { tasks: { 'sla-alerts': { lastSucceededAt: null } }, keyExpiresAt: good.scheduled.keyExpiresAt },
  }), false);

  const state = createInitialState({ url: 'http://127.0.0.1:8794', company: 'alpha' });
  assert.deepEqual(validateState(state, { url: state.url, company: 'alpha' }), state);
  assert.throws(() => validateState({ ...state, url: 'http://127.0.0.1:9999' }, { url: state.url, company: 'alpha' }),
    /一致しません/);
  assert.throws(() => validateState({ ...state, company: 'beta' }, { url: state.url, company: 'alpha' }),
    /一致しません/);
  assert.throws(() => validateState({ ...state, extra: true }, { url: state.url, company: 'alpha' }),
    /形式が正しくありません/);

  const payload = buildNotificationPayload([{
    kind: 'service', state: 'anomaly', startedAt: iso(T0), detail: { count: 3 },
  }], 'teams');
  assert.equal(payload.type, 'message');
  assert.equal(payload.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(payload.attachments[0].content.version, '1.4');
  assert.equal(payload.attachments[0].content.body[0].type, 'TextBlock');
  assert.equal(payload.attachments[0].content.body[0].wrap, true);
  const slack = buildNotificationPayload([{
    kind: 'service', state: 'anomaly', startedAt: iso(T0), detail: { count: 3 },
  }], 'slack');
  assert.deepEqual(Object.keys(slack), ['text']);
  assert.equal(slack.text.includes('停止・DBの異常'), true);
  assert.equal(slack.text.includes('docs/monitoring.md「停止・DBの異常」'), true);
  assert.equal(slack.text.includes('JST'), true);

  const docs = await readFile(new URL('../docs/monitoring.md', import.meta.url), 'utf8');
  for (const [name, value] of Object.entries(THRESHOLDS)) {
    const row = new RegExp(`^\\| \`${name}\` \\| \`${value}\` \\|`, 'm');
    assert.match(docs, row, `thresholds table: ${name}=${value}`);
  }
  for (const event of [
    { kind: 'service', state: 'anomaly', startedAt: iso(T0), detail: { count: 1 } },
    { kind: 'monitor-access', state: 'anomaly', startedAt: iso(T0), detail: { count: 1 } },
    { kind: 'scheduled', state: 'anomaly', startedAt: iso(T0), detail: { count: 1, tasks: ['sla-alerts'] } },
    { kind: 'errors', state: 'anomaly', startedAt: iso(T0), detail: { count: 5 } },
    { kind: 'deliveries', state: 'anomaly', startedAt: iso(T0), detail: { count: 1, dueCount: 1, failedLastHour: 0 } },
    { kind: 'work-jobs', state: 'anomaly', startedAt: iso(T0), detail: { count: 1, dueCount: 1, attention: 0 } },
    { kind: 'integrations', state: 'anomaly', startedAt: iso(T0), detail: { count: 1, waitingCount: 1, attention: 0 } },
    { kind: 'access-ledger', state: 'anomaly', startedAt: iso(T0), detail: { count: 1 } },
    { kind: 'scheduler-key', state: 'anomaly', startedAt: iso(T0), detail: { count: 1, stage: '14d', expiresAt: T0 + DAY } },
    { kind: 'monitor-key', state: 'recovery', startedAt: iso(T0), detail: { count: 1, stage: 'expired', expiresAt: T0 } },
  ]) {
    const text = formatNotificationText([event]);
    const heading = /docs\/monitoring\.md「([^」]+)」/.exec(text)?.[1];
    assert.ok(heading, text);
    assert.match(docs, new RegExp(`^### ${heading}$`, 'm'), `documented heading: ${heading}`);
  }
});

test('one failed check neither hides nor recovers stopped work, and a gap restarts the grace period', async () => {
  const old = Object.fromEntries(TASK_NAMES.map((task) => [task, { lastSucceededAt: iso(T0 - 20 * MINUTE) }]));
  const at = (state, minutes, options = {}) => check(state, {
    now: T0 + minutes * MINUTE, keyMode: true, statusChecked: true,
    status: makeStatus(T0 + minutes * MINUTE, { scheduled: { tasks: old } }), ...options,
  });
  const down = { health: false, statusChecked: false, status: null };
  let state = createInitialState({ url: 'http://127.0.0.1:8794', company: 'alpha' });
  const seen = [];
  const step = (minutes, options) => {
    const result = at(state, minutes, options);
    seen.push(...kinds(result.notification));
    state = result.notification ? confirmNotification(result.state, T0 + minutes * MINUTE) : result.state;
  };
  for (let minute = 0; minute <= 10; minute += 1) step(minute, minute === 5 ? down : {});
  assert.deepEqual(seen, ['scheduled:anomaly']);
  step(11, down);
  for (let minute = 12; minute <= 30; minute += 1) step(minute);
  assert.deepEqual(seen, ['scheduled:anomaly'], 'a failed check must not look like a recovery');

  // Neither does a real outage: the work must succeed again first.
  seen.length = 0;
  for (let minute = 31; minute <= 33; minute += 1) step(minute, down);
  for (let minute = 34; minute <= 42; minute += 1) step(minute);
  assert.deepEqual(seen, ['service:anomaly', 'service:recovery']);

  // Checks from cron keep the grace period; a long pause starts it again.
  let paused = createInitialState({ url: 'http://127.0.0.1:8794', company: 'alpha' });
  paused = at(paused, 0).state;
  const resumed = at(paused, 60);
  assert.deepEqual(kinds(resumed.notification), []);
});

test('a combined unsent notice ends with the current state of each kind', async () => {
  let state = createInitialState({ url: 'http://127.0.0.1:8794', company: 'alpha' });
  let last;
  let minute = 0;
  const step = (count) => {
    const now = T0 + (minute += 1) * MINUTE;
    last = check(state, {
      now, keyMode: true, statusChecked: true,
      status: makeStatus(now, { errors: { windowSeconds: 300, count } }),
    });
    state = last.state;
  };
  step(5);
  for (let index = 0; index < THRESHOLDS.recoveryChecks; index += 1) step(0);
  assert.deepEqual(kinds(last.notification), ['errors:anomaly', 'errors:recovery']);
  step(9);
  assert.equal(kinds(last.notification).at(-1), 'errors:anomaly');
  assert.match(formatNotificationText(last.notification.events).split('\n').at(-1), /異常: .*9件/);
});


test('retention alerts on clock block, failure after last deletion and pending files for three days', () => {
  const retentionStatus = (nowMs, retention) => makeStatus(nowMs, { retention });
  {
    const { state: base } = initialState(true);
    const initial = check(base, { now: T0, keyMode: true, statusChecked: true, status: retentionStatus(T0, {}) });
    assert.deepEqual(kinds(initial.notification), []);
    const blocked = check(initial.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: retentionStatus(T0 + 1000, { deletion: 'clock_blocked', clockBlockedAt: iso(T0 + 900) }),
    });
    assert.ok(kinds(blocked.notification).includes('retention:anomaly'));
    assert.match(notificationText(blocked.notification), /保持データの自動削除/);
    const sent = confirmNotification(blocked.state, T0 + 1000);
    let state = sent;
    for (let i = 0; i < THRESHOLDS.recoveryChecks; i += 1) {
      state = check(state, {
        now: T0 + 2000 + i * 1000, keyMode: true, statusChecked: true,
        status: retentionStatus(T0 + 2000 + i * 1000, { deletion: 'on', lastDeletedAt: iso(T0 + 2000) }),
      }).state;
    }
    const recovered = check(state, {
      now: T0 + 9000, keyMode: true, statusChecked: true,
      status: retentionStatus(T0 + 9000, { deletion: 'on', lastDeletedAt: iso(T0 + 9000) }),
    });
    assert.ok(kinds(recovered.notification).includes('retention:recovery'));
  }
  {
    const { state: base } = initialState(true);
    const failed = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: retentionStatus(T0, {
        deletion: 'on', lastDeletedAt: iso(T0 - HOUR), lastFailedAt: iso(T0 - MINUTE),
      }),
    });
    assert.deepEqual(kinds(failed.notification), ['retention:anomaly']);
    // Later deletions of other rows do not settle it; the server clears lastFailedAt.
    const olderFailure = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: retentionStatus(T0, {
        deletion: 'on', lastDeletedAt: iso(T0), lastFailedAt: iso(T0 - HOUR),
      }),
    });
    assert.deepEqual(kinds(olderFailure.notification), ['retention:anomaly']);
    // Other groups deleted by the same run carry the same time.
    const sameRun = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: retentionStatus(T0, { deletion: 'on', lastDeletedAt: iso(T0), lastFailedAt: iso(T0) }),
    });
    assert.deepEqual(kinds(sameRun.notification), ['retention:anomaly']);
    const turnedOff = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: retentionStatus(T0, { deletion: 'off', lastFailedAt: iso(T0) }),
    });
    assert.deepEqual(kinds(turnedOff.notification), []);
    const neverDeleted = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: retentionStatus(T0, { deletion: 'on', lastFailedAt: iso(T0) }),
    });
    assert.deepEqual(kinds(neverDeleted.notification), ['retention:anomaly']);
  }
  {
    const { state: base } = initialState(true);
    const justBefore = check(base, {
      now: T0, keyMode: true, statusChecked: true,
      status: retentionStatus(T0, {
        deletion: 'on', pendingFiles: 1,
        oldestPendingFileAt: iso(T0 - THRESHOLDS.retentionPendingFileMs + 1),
      }),
    });
    assert.deepEqual(kinds(justBefore.notification), []);
    const at = check(justBefore.state, {
      now: T0 + 1000, keyMode: true, statusChecked: true,
      status: retentionStatus(T0 + 1000, {
        deletion: 'on', pendingFiles: 1,
        oldestPendingFileAt: iso(T0 + 1000 - THRESHOLDS.retentionPendingFileMs),
      }),
    });
    assert.deepEqual(kinds(at.notification), ['retention:anomaly']);
  }
  {
    const good = makeStatus(T0);
    assert.equal(validateStatus(good), true);
    assert.equal(validateStatus({ ...good, retention: undefined }), false);
    assert.equal(validateStatus({ ...good, retention: { ...good.retention, deletion: 'bad' } }), false);
    assert.equal(validateStatus({ ...good, retention: { ...good.retention, pendingFiles: -1 } }), false);
    assert.equal(validateStatus({ ...good, retention: { ...good.retention, restorePending: 1 } }), false);
  }
});
