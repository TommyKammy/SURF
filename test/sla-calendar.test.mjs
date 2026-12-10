import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addBusinessMinutes,
  beginPending,
  businessMinutesBetween,
  createBusinessCalendar,
  createSlaPolicies,
  endPending,
  evaluateSla,
  isBusinessTime,
  remainingBusinessMinutes,
  SlaConfigError,
  slaTargetsFor,
} from '../src/sla-calendar.ts';

/** JST local wall-clock string without an offset. */
const at = (local) => new Date(local + '+09:00').toISOString();

const calendar = createBusinessCalendar();
const policies = createSlaPolicies({
  1: { firstResponseMinutes: 15, resolutionMinutes: 60 },
  2: { firstResponseMinutes: 30, resolutionMinutes: 240 },
  3: { firstResponseMinutes: 60, resolutionMinutes: 480 },
  4: { firstResponseMinutes: 120, resolutionMinutes: 960 },
});

test('uses JST business hours and half-open boundaries', () => {
  assert.equal(at('2026-12-09T09:00:00'), '2026-12-09T00:00:00.000Z');
  assert.equal(addBusinessMinutes(calendar, '2026-12-09T00:00:00.000Z', 60), at('2026-12-09T10:00:00'));

  assert.equal(isBusinessTime(calendar, at('2026-12-09T08:59:59')), false);
  assert.equal(isBusinessTime(calendar, at('2026-12-09T09:00:00')), true);
  assert.equal(isBusinessTime(calendar, at('2026-12-09T17:29:59')), true);
  assert.equal(isBusinessTime(calendar, at('2026-12-09T17:30:00')), false);
  assert.equal(isBusinessTime(calendar, at('2026-12-12T10:00:00')), false);

  assert.equal(addBusinessMinutes(calendar, at('2026-12-09T17:30:00'), 1), at('2026-12-10T09:01:00'));
  assert.equal(addBusinessMinutes(calendar, at('2026-12-09T09:00:00'), 0), at('2026-12-09T09:00:00'));
  assert.equal(addBusinessMinutes(calendar, at('2026-12-09T08:00:00'), 0), at('2026-12-09T09:00:00'));
  assert.equal(addBusinessMinutes(calendar, at('2026-12-09T17:30:00'), 0), at('2026-12-10T09:00:00'));

  assert.equal(businessMinutesBetween(calendar, at('2026-12-09T09:00:00'), at('2026-12-09T17:30:00')), 510);
  assert.equal(businessMinutesBetween(calendar, at('2026-12-09T17:30:00'), at('2026-12-09T18:00:00')), 0);
  assert.equal(businessMinutesBetween(calendar, at('2026-12-09T09:00:00'), at('2026-12-09T09:00:30')), 0);
  assert.equal(businessMinutesBetween(calendar, at('2026-12-09T10:00:00'), at('2026-12-09T09:00:00')), 0);
});

test('adds minutes across weekends and converts from UTC to JST', () => {
  assert.equal(addBusinessMinutes(calendar, at('2026-12-07T16:00:00'), 120), at('2026-12-08T09:30:00'));
  assert.equal(addBusinessMinutes(calendar, at('2026-12-11T16:30:00'), 61), at('2026-12-14T09:01:00'));
  assert.equal(addBusinessMinutes(calendar, at('2026-12-11T18:00:00'), 30), at('2026-12-14T09:30:00'));
  assert.equal(addBusinessMinutes(calendar, '2026-12-11T16:00:00.000Z', 30), '2026-12-14T00:30:00.000Z');

  assert.equal(businessMinutesBetween(calendar, at('2026-12-11T17:00:00'), at('2026-12-14T10:00:00')), 90);
  assert.equal(businessMinutesBetween(calendar, at('2026-12-11T18:00:00'), at('2026-12-14T08:00:00')), 0);

  const due = addBusinessMinutes(calendar, at('2026-12-11T18:00:00'), 30);
  assert.equal(due, at('2026-12-14T09:30:00'));
  assert.equal(remainingBusinessMinutes(calendar, due, at('2026-12-11T17:00:00')), 60);
  assert.equal(remainingBusinessMinutes(calendar, due, at('2026-12-11T18:00:00')), 30);
  assert.equal(remainingBusinessMinutes(calendar, due, at('2026-12-14T09:00:00')), 30);
  assert.equal(remainingBusinessMinutes(calendar, due, due), 0);
  assert.equal(remainingBusinessMinutes(calendar, due, at('2026-12-14T10:00:00')), 0);
});

test('skips consecutive holidays and weekends', () => {
  const holidayCalendar = createBusinessCalendar({
    holidays: ['2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05'],
  });
  assert.equal(isBusinessTime(holidayCalendar, at('2026-12-31T10:00:00')), false);
  assert.equal(isBusinessTime(holidayCalendar, at('2027-01-04T10:00:00')), false);
  assert.equal(
    addBusinessMinutes(holidayCalendar, at('2026-12-30T16:00:00'), 120),
    at('2027-01-06T09:30:00'),
  );
  assert.equal(
    businessMinutesBetween(holidayCalendar, at('2026-12-30T17:00:00'), at('2027-01-06T10:00:00')),
    90,
  );
  assert.equal(
    businessMinutesBetween(holidayCalendar, at('2026-12-31T00:00:00'), at('2027-01-06T00:00:00')),
    0,
  );
});

test('supports a recurring year-end closure from December 29 through January 3', () => {
  const closure = createBusinessCalendar({ yearEndClosure: true });
  assert.equal(isBusinessTime(closure, at('2026-12-28T10:00:00')), true);
  assert.equal(isBusinessTime(closure, at('2026-12-29T10:00:00')), false);
  assert.equal(isBusinessTime(closure, at('2026-12-31T10:00:00')), false);
  assert.equal(isBusinessTime(closure, at('2027-01-01T10:00:00')), false);
  assert.equal(isBusinessTime(closure, at('2027-01-03T10:00:00')), false);
  assert.equal(isBusinessTime(closure, at('2027-01-04T10:00:00')), true);
  assert.equal(isBusinessTime(calendar, at('2026-12-29T10:00:00')), true);

  assert.equal(
    addBusinessMinutes(closure, at('2026-12-28T16:00:00'), 120),
    at('2027-01-04T09:30:00'),
  );
  assert.equal(
    businessMinutesBetween(closure, at('2026-12-28T17:00:00'), at('2027-01-04T10:00:00')),
    90,
  );
  assert.equal(
    businessMinutesBetween(closure, at('2026-12-29T00:00:00'), at('2027-01-04T00:00:00')),
    0,
  );
  assert.throws(() => createBusinessCalendar({ yearEndClosure: 'yes' }), SlaConfigError);
});

test('supports a closing time of 24:00', () => {
  const night = createBusinessCalendar({ start: '22:00', end: '24:00' });
  assert.equal(businessMinutesBetween(night, at('2026-12-07T22:00:00'), at('2026-12-08T00:00:00')), 120);
  assert.equal(addBusinessMinutes(night, at('2026-12-07T23:00:00'), 60), at('2026-12-08T00:00:00'));
  assert.equal(isBusinessTime(night, at('2026-12-08T00:00:00')), false);
});

test('rejects invalid calendar and policy settings', () => {
  assert.throws(() => createBusinessCalendar(null), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ unknown: true }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ businessDays: [] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ businessDays: [1, 1] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ businessDays: [0, 7] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ businessDays: [1.5] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ start: '9:00' }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ start: '09:60' }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ start: '24:00' }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ start: '17:30', end: '09:00' }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ start: '09:00', end: '09:00' }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ holidays: ['2026-2-01'] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ holidays: ['2026-02-30'] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ holidays: ['2026-02-01', '2026-02-01'] }), SlaConfigError);
  assert.throws(() => createBusinessCalendar({ holidays: '2026-02-01' }), SlaConfigError);

  assert.throws(() => createSlaPolicies({}), SlaConfigError);
  assert.throws(() => createSlaPolicies(null), SlaConfigError);
  assert.throws(() => createSlaPolicies({ 0: { firstResponseMinutes: 1, resolutionMinutes: 1 } }), SlaConfigError);
  assert.throws(() => createSlaPolicies({ 1: { firstResponseMinutes: 0, resolutionMinutes: 1 } }), SlaConfigError);
  assert.throws(() => createSlaPolicies({ 1: { firstResponseMinutes: 1.5, resolutionMinutes: 1 } }), SlaConfigError);
  assert.throws(() => createSlaPolicies({ 1: { firstResponseMinutes: 1, resolutionMinutes: -1 } }), SlaConfigError);
  assert.throws(
    () => createSlaPolicies({ 1: { firstResponseMinutes: 1, resolutionMinutes: 1, extra: true } }),
    SlaConfigError,
  );
  assert.throws(
    () => createSlaPolicies({ 1: { firstResponseMinutes: 1, resolutionMinutes: 525_601 } }),
    SlaConfigError,
  );
  assert.throws(() => slaTargetsFor(policies, 5), SlaConfigError);

  assert.throws(() => addBusinessMinutes(calendar, at('2026-12-09T09:00:00'), -1), RangeError);
  assert.throws(() => addBusinessMinutes(calendar, at('2026-12-09T09:00:00'), 1.5), RangeError);
  assert.throws(() => addBusinessMinutes(calendar, 'not-a-date', 1), TypeError);
  assert.throws(() => businessMinutesBetween(calendar, 'not-a-date', at('2026-12-09T10:00:00')), TypeError);
  assert.throws(() => remainingBusinessMinutes(calendar, 'not-a-date', at('2026-12-09T10:00:00')), TypeError);
});

test('applies priority-specific targets', () => {
  const state = { createdAt: at('2026-12-07T09:00:00') };
  const now = at('2026-12-07T10:00:00');

  const urgent = evaluateSla(calendar, policies, 1, state, now);
  assert.equal(urgent.priority, 1);
  assert.equal(urgent.firstResponse.dueAt, at('2026-12-07T09:15:00'));
  assert.equal(urgent.firstResponse.status, 'overdue');
  assert.equal(urgent.firstResponse.overdueMinutes, 45);
  assert.equal(urgent.resolution.dueAt, at('2026-12-07T10:00:00'));
  assert.equal(urgent.resolution.status, 'running');
  assert.equal(urgent.resolution.remainingMinutes, 0);

  const normal = evaluateSla(calendar, policies, 2, state, now);
  assert.equal(normal.priority, 2);
  assert.equal(normal.firstResponse.dueAt, at('2026-12-07T09:30:00'));
  assert.equal(normal.firstResponse.overdueMinutes, 30);
  assert.equal(normal.resolution.dueAt, at('2026-12-07T13:00:00'));
  assert.equal(normal.resolution.remainingMinutes, 180);
  assert.equal(normal.resolution.status, 'running');

  assert.throws(() => evaluateSla(calendar, policies, 99, state, now), SlaConfigError);
});

test('pauses while pending and resumes from the same remaining time', () => {
  const paused = {
    createdAt: at('2026-12-07T09:00:00'),
    pendingPeriods: [{ startedAt: at('2026-12-07T09:30:00'), endedAt: null }],
  };
  const during = evaluateSla(calendar, policies, 3, paused, at('2026-12-07T10:00:00'));
  assert.equal(during.paused, true);
  assert.equal(during.firstResponse.status, 'paused');
  assert.equal(during.firstResponse.usedMinutes, 30);
  assert.equal(during.firstResponse.remainingMinutes, 30);
  assert.equal(during.firstResponse.dueAt, at('2026-12-07T10:30:00'));
  assert.equal(during.resolution.usedMinutes, 30);
  assert.equal(during.resolution.remainingMinutes, 450);
  assert.equal(during.resolution.dueAt, at('2026-12-07T17:30:00'));

  assert.throws(
    () => beginPending({ createdAt: at('2026-12-07T09:00:00') }, at('2026-12-07T08:59:00')),
    RangeError,
  );
  let state = beginPending({ createdAt: at('2026-12-07T09:00:00') }, at('2026-12-07T09:30:00'));
  assert.throws(() => beginPending(state, at('2026-12-07T10:00:00')), RangeError);
  assert.throws(() => endPending(state, at('2026-12-07T09:00:00')), RangeError);
  state = endPending(state, at('2026-12-07T11:00:00'));
  assert.throws(() => endPending(state, at('2026-12-07T12:00:00')), RangeError);

  const resumed = evaluateSla(calendar, policies, 3, state, at('2026-12-07T11:00:00'));
  assert.equal(resumed.paused, false);
  assert.equal(resumed.firstResponse.status, 'running');
  assert.equal(resumed.firstResponse.usedMinutes, 30);
  assert.equal(resumed.firstResponse.remainingMinutes, 30);
  assert.equal(resumed.firstResponse.dueAt, at('2026-12-07T11:30:00'));
  assert.equal(resumed.resolution.remainingMinutes, 450);
  assert.equal(resumed.resolution.dueAt, at('2026-12-08T10:00:00'));
});

test('keeps an already overdue target overdue after pending', () => {
  const state = {
    createdAt: at('2026-12-07T09:00:00'),
    pendingPeriods: [{ startedAt: at('2026-12-07T10:00:00'), endedAt: null }],
  };
  const result = evaluateSla(calendar, policies, 1, state, at('2026-12-07T11:00:00'));
  assert.equal(result.paused, true);
  assert.equal(result.firstResponse.status, 'overdue');
  assert.equal(result.firstResponse.overdueMinutes, 45);
  assert.equal(result.firstResponse.remainingMinutes, 0);
});

test('finalizes completed first-response and resolution deadlines', () => {
  const state = {
    createdAt: at('2026-12-07T09:00:00'),
    pendingPeriods: [
      { startedAt: at('2026-12-07T09:30:00'), endedAt: at('2026-12-07T11:00:00') },
    ],
    firstResponseAt: at('2026-12-07T11:15:00'),
    resolvedAt: at('2026-12-07T12:00:00'),
  };
  const result = evaluateSla(calendar, policies, 3, state, at('2026-12-07T15:00:00'));

  assert.equal(result.firstResponse.status, 'met');
  assert.equal(result.firstResponse.usedMinutes, 45);
  assert.equal(result.firstResponse.remainingMinutes, 15);
  assert.equal(result.firstResponse.dueAt, at('2026-12-07T11:30:00'));
  assert.equal(result.firstResponse.completedAt, at('2026-12-07T11:15:00'));

  assert.equal(result.resolution.status, 'met');
  assert.equal(result.resolution.usedMinutes, 90);
  assert.equal(result.resolution.remainingMinutes, 390);
  assert.equal(result.resolution.dueAt, at('2026-12-08T10:00:00'));
  assert.equal(result.resolution.completedAt, at('2026-12-07T12:00:00'));

  const laterPause = {
    ...state,
    pendingPeriods: [
      ...state.pendingPeriods,
      { startedAt: at('2026-12-07T13:00:00'), endedAt: at('2026-12-07T14:00:00') },
    ],
  };
  const frozen = evaluateSla(calendar, policies, 3, laterPause, at('2026-12-07T15:00:00'));
  assert.equal(frozen.firstResponse.dueAt, result.firstResponse.dueAt);
  assert.equal(frozen.resolution.dueAt, result.resolution.dueAt);
});

test('marks missed targets at their final deadline', () => {
  const missed = {
    createdAt: at('2026-12-07T09:00:00'),
    firstResponseAt: at('2026-12-07T10:05:00'),
    resolvedAt: at('2026-12-07T17:45:00'),
  };
  const late = evaluateSla(calendar, policies, 3, missed, at('2026-12-07T18:00:00'));
  assert.equal(late.firstResponse.status, 'missed');
  assert.equal(late.firstResponse.dueAt, at('2026-12-07T10:00:00'));
  assert.equal(late.firstResponse.overdueMinutes, 5);
  assert.equal(late.firstResponse.remainingMinutes, 0);
  assert.equal(late.resolution.status, 'missed');
  assert.equal(late.resolution.dueAt, at('2026-12-07T17:00:00'));
  assert.equal(late.resolution.overdueMinutes, 30);

  const onTime = {
    createdAt: at('2026-12-07T09:00:00'),
    firstResponseAt: at('2026-12-07T10:00:00'),
    resolvedAt: at('2026-12-07T17:00:00'),
  };
  const exact = evaluateSla(calendar, policies, 3, onTime, at('2026-12-07T18:00:00'));
  assert.equal(exact.firstResponse.status, 'met');
  assert.equal(exact.firstResponse.overdueMinutes, 0);
  assert.equal(exact.resolution.status, 'met');
  assert.equal(exact.resolution.remainingMinutes, 0);
});

test('finalizes a resolution completed while pending', () => {
  const state = {
    createdAt: at('2026-12-07T09:00:00'),
    pendingPeriods: [
      { startedAt: at('2026-12-07T09:30:00'), endedAt: at('2026-12-07T10:30:00') },
    ],
    resolvedAt: at('2026-12-07T10:30:00'),
  };
  const result = evaluateSla(calendar, policies, 4, state, at('2026-12-07T12:00:00'));
  assert.equal(result.resolution.status, 'met');
  assert.equal(result.resolution.usedMinutes, 30);
  assert.equal(result.resolution.remainingMinutes, 930);
  assert.equal(result.resolution.dueAt, at('2026-12-08T17:30:00'));
  assert.equal(result.resolution.completedAt, at('2026-12-07T10:30:00'));
});

test('rejects invalid evaluation inputs', () => {
  const state = { createdAt: at('2026-12-07T09:00:00') };
  const now = at('2026-12-07T12:00:00');

  assert.throws(() => evaluateSla(calendar, policies, 1, state, at('2026-12-07T08:00:00')), RangeError);
  assert.throws(
    () => evaluateSla(calendar, policies, 1, {
      ...state,
      pendingPeriods: [{ startedAt: at('2026-12-07T08:00:00'), endedAt: at('2026-12-07T09:00:00') }],
    }, now),
    RangeError,
  );
  assert.throws(
    () => evaluateSla(calendar, policies, 1, {
      ...state,
      pendingPeriods: [{ startedAt: at('2026-12-07T10:00:00'), endedAt: at('2026-12-07T09:30:00') }],
    }, now),
    RangeError,
  );
  assert.throws(
    () => evaluateSla(calendar, policies, 1, {
      ...state,
      pendingPeriods: [{ startedAt: at('2026-12-07T10:00:00'), endedAt: at('2026-12-07T13:00:00') }],
    }, now),
    RangeError,
  );
  assert.throws(
    () => evaluateSla(calendar, policies, 1, { ...state, firstResponseAt: at('2026-12-07T08:00:00') }, now),
    RangeError,
  );
  assert.throws(
    () => evaluateSla(calendar, policies, 1, { ...state, resolvedAt: at('2026-12-07T13:00:00') }, now),
    RangeError,
  );
  assert.throws(
    () => evaluateSla(calendar, policies, 1, { ...state, pendingPeriods: 'invalid' }, now),
    TypeError,
  );
});

test('merges overlapping pending periods without double counting', () => {
  const overlapping = {
    createdAt: at('2026-12-07T09:00:00'),
    pendingPeriods: [
      { startedAt: at('2026-12-07T09:30:00'), endedAt: at('2026-12-07T10:30:00') },
      { startedAt: at('2026-12-07T10:00:00'), endedAt: at('2026-12-07T11:00:00') },
    ],
  };
  const result = evaluateSla(calendar, policies, 3, overlapping, at('2026-12-07T11:00:00'));
  assert.equal(result.firstResponse.usedMinutes, 30);
  assert.equal(result.firstResponse.dueAt, at('2026-12-07T11:30:00'));
  assert.equal(result.resolution.usedMinutes, 30);
  assert.equal(result.resolution.remainingMinutes, 450);
});
