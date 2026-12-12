// Recurrence rules for scheduled tickets (src/recurrence.ts): JST dates,
// month ends, the Nth and last weekday, intervals and missed occurrences.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dueOccurrence, fillTemplate, occurrenceAfter, occurrenceValues, upcoming } from '../src/recurrence.ts';

const base = { every: 1, weekdays: 0, monthDay: null, monthWeek: null, monthWeekday: null, time: '09:00', startsOn: '2027-01-01' };
const jst = (text) => Date.parse(text + '+09:00');
const show = (ms) => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
const plan = (rule, from, count = 3) => upcoming(rule, jst(from), count).map(show);

test('monthly dates fall back to the last day of shorter months', () => {
  assert.deepEqual(plan({ ...base, frequency: 'monthly', monthDay: 31 }, '2027-01-01T00:00', 4),
    ['2027-01-31 09:00', '2027-02-28 09:00', '2027-03-31 09:00', '2027-04-30 09:00']);
  assert.deepEqual(plan({ ...base, frequency: 'monthly', monthDay: 0 }, '2027-01-01T00:00'),
    ['2027-01-31 09:00', '2027-02-28 09:00', '2027-03-31 09:00']);
  assert.deepEqual(plan({ ...base, frequency: 'monthly', monthDay: 29, startsOn: '2028-01-01' }, '2028-01-01T00:00'),
    ['2028-01-29 09:00', '2028-02-29 09:00', '2028-03-29 09:00']);
  assert.deepEqual(plan({ ...base, frequency: 'monthly', monthDay: 29, startsOn: '2027-02-01' }, '2027-02-01T00:00', 2),
    ['2027-02-28 09:00', '2027-03-29 09:00']);
});

test('monthly Nth and last weekdays', () => {
  // Second Tuesday (patch day) and last Friday.
  assert.deepEqual(plan({ ...base, frequency: 'monthly', monthWeek: 2, monthWeekday: 2 }, '2027-01-01T00:00'),
    ['2027-01-12 09:00', '2027-02-09 09:00', '2027-03-09 09:00']);
  assert.deepEqual(plan({ ...base, frequency: 'monthly', monthWeek: 5, monthWeekday: 5 }, '2027-01-01T00:00'),
    ['2027-01-29 09:00', '2027-02-26 09:00', '2027-03-26 09:00']);
  // Every three months from the start month.
  assert.deepEqual(plan({ ...base, frequency: 'monthly', every: 3, monthDay: 1, startsOn: '2027-02-01' }, '2027-01-01T00:00'),
    ['2027-02-01 09:00', '2027-05-01 09:00', '2027-08-01 09:00']);
});

test('weekly days count weeks from the Monday of the start week, and daily intervals from the start date', () => {
  // 2027-01-01 is a Friday: its week's Monday and Thursday are before the start.
  assert.deepEqual(plan({ ...base, frequency: 'weekly', every: 2, weekdays: (1 << 1) | (1 << 4) }, '2027-01-01T00:00', 4),
    ['2027-01-11 09:00', '2027-01-14 09:00', '2027-01-25 09:00', '2027-01-28 09:00']);
  assert.deepEqual(plan({ ...base, frequency: 'weekly', weekdays: 1 << 0 }, '2027-01-01T00:00', 2),
    ['2027-01-03 09:00', '2027-01-10 09:00']);
  assert.deepEqual(plan({ ...base, frequency: 'daily', every: 3 }, '2027-01-02T00:00'),
    ['2027-01-04 09:00', '2027-01-07 09:00', '2027-01-10 09:00']);
});

test('times are JST, and an occurrence equal to the cursor is not repeated', () => {
  const rule = { ...base, frequency: 'daily', time: '00:30' };
  const first = occurrenceAfter(rule, jst('2027-01-01T00:00'));
  assert.equal(new Date(first).toISOString(), '2026-12-31T15:30:00.000Z');
  assert.equal(show(occurrenceAfter(rule, first)), '2027-01-02 00:30');
  assert.equal(occurrenceAfter({ ...rule, startsOn: '2027-02-30' }, jst('2027-01-01T00:00')), null);
});

test('missed occurrences become one, with the count and the next one', () => {
  const rule = { ...base, frequency: 'daily' };
  const due = dueOccurrence(rule, jst('2027-01-02T09:00'), jst('2027-01-05T10:00'));
  assert.deepEqual([show(due.occurrence), due.missed, show(due.next)], ['2027-01-05 09:00', 3, '2027-01-06 09:00']);
  assert.equal(dueOccurrence(rule, jst('2027-01-06T09:00'), jst('2027-01-05T10:00')), null);
  const once = dueOccurrence(rule, jst('2027-01-05T09:00'), jst('2027-01-05T09:00'));
  assert.deepEqual([show(once.occurrence), once.missed], ['2027-01-05 09:00', 0]);
});

test('templates fill the date, month and name', () => {
  const values = occurrenceValues(jst('2027-03-09T09:00'));
  assert.deepEqual(values, { date: '2027-03-09', month: '2027年3月' });
  assert.equal(fillTemplate('{month}のパッチ適用（{date}）{other}', values), '2027年3月のパッチ適用（2027-03-09）{other}');
});
