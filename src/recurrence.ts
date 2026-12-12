/**
 * Recurrence rules for scheduled tickets (SMB operations automation, item 7).
 *
 * Every date is a calendar date in Japan Standard Time (UTC+09:00, no DST)
 * and an occurrence is that date at a JST time of day. The module has no
 * dependencies so the Worker and the tests use the same rules.
 *
 * - daily: every N days counted from the start date.
 * - weekly: the chosen weekdays, every N weeks counted from the week
 *   (Monday to Sunday) that holds the start date.
 * - monthly: every N months counted from the start month, on a day of the
 *   month (29 to 31 fall back to the month's last day; 0 is the last day)
 *   or on the Nth weekday (5 is the last such weekday of the month).
 */

export const frequencies = ['daily', 'weekly', 'monthly'] as const;
export type Frequency = typeof frequencies[number];

export interface Recurrence {
  frequency: Frequency;
  every: number;
  /** Weekly: bit 0 is Sunday, bit 6 Saturday. */
  weekdays: number;
  /** Monthly by date: 1 to 31, or 0 for the last day. */
  monthDay: number | null;
  /** Monthly by weekday: 1 to 4, or 5 for the last. */
  monthWeek: number | null;
  monthWeekday: number | null;
  /** HH:MM in JST. */
  time: string;
  /** YYYY-MM-DD in JST. */
  startsOn: string;
}

const JST = 9 * 3_600_000;
const DAY = 86_400_000;
/** How far ahead a rule is searched for its next occurrence. */
const horizonDays = 5 * 366;
/** How many missed occurrences are counted one by one. */
const missedCountLimit = 1000;

export function maxEvery(frequency: Frequency) {
  return frequency === 'daily' ? 30 : frequency === 'weekly' ? 8 : 12;
}

function parseDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms : null;
}

export function isCalendarDate(value: unknown): value is string {
  return typeof value === 'string' && parseDate(value) !== null;
}

export function isTimeOfDay(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** The JST calendar date (as a UTC-midnight day number in ms) of an instant. */
function jstDay(ms: number) {
  return Math.floor((ms + JST) / DAY) * DAY;
}

export function jstDate(ms: number) {
  return new Date(jstDay(ms)).toISOString().slice(0, 10);
}

function lastDayOfMonth(year: number, monthIndex: number) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Monday-based week number of a UTC-midnight day. */
function weekIndex(dayMs: number) {
  const days = Math.floor(dayMs / DAY);
  // 1970-01-01 was a Thursday; shift so weeks start on Monday.
  return Math.floor((days + 3) / 7);
}

function matches(rule: Recurrence, dayMs: number, startMs: number) {
  if (dayMs < startMs) return false;
  const date = new Date(dayMs);
  const weekday = date.getUTCDay();
  if (rule.frequency === 'daily') return Math.round((dayMs - startMs) / DAY) % rule.every === 0;
  if (rule.frequency === 'weekly') {
    return ((rule.weekdays >> weekday) & 1) === 1 && (weekIndex(dayMs) - weekIndex(startMs)) % rule.every === 0;
  }
  const start = new Date(startMs);
  const months = (date.getUTCFullYear() - start.getUTCFullYear()) * 12 + date.getUTCMonth() - start.getUTCMonth();
  if (months % rule.every !== 0) return false;
  const day = date.getUTCDate();
  const last = lastDayOfMonth(date.getUTCFullYear(), date.getUTCMonth());
  if (rule.monthDay !== null) return day === (rule.monthDay === 0 ? last : Math.min(rule.monthDay, last));
  if (rule.monthWeek === null || rule.monthWeekday === null || weekday !== rule.monthWeekday) return false;
  return rule.monthWeek === 5 ? day + 7 > last : Math.ceil(day / 7) === rule.monthWeek;
}

function at(rule: Recurrence, dayMs: number) {
  const [hours, minutes] = rule.time.split(':').map(Number);
  return dayMs + hours * 3_600_000 + minutes * 60_000 - JST;
}

/** The first occurrence strictly after `afterMs`, or null within the horizon. */
export function occurrenceAfter(rule: Recurrence, afterMs: number): number | null {
  const startMs = parseDate(rule.startsOn);
  if (startMs === null) return null;
  let day = Math.max(jstDay(afterMs), startMs);
  for (let step = 0; step < horizonDays; step += 1, day += DAY) {
    if (matches(rule, day, startMs)) {
      const instant = at(rule, day);
      if (instant > afterMs) return instant;
    }
  }
  return null;
}

export function upcoming(rule: Recurrence, afterMs: number, count: number) {
  const found: number[] = [];
  let cursor = afterMs;
  while (found.length < count) {
    const next = occurrenceAfter(rule, cursor);
    if (next === null) break;
    found.push(next);
    cursor = next;
  }
  return found;
}

/**
 * What is due at `nowMs` for a rule whose next occurrence was `nextMs`: the
 * latest occurrence not after now (the one to create), how many earlier
 * ones were missed, and the next occurrence after now.
 */
export function dueOccurrence(rule: Recurrence, nextMs: number, nowMs: number) {
  if (nextMs > nowMs) return null;
  let latest = nextMs;
  let missed = 0;
  let cursor: number | null = occurrenceAfter(rule, nextMs);
  while (cursor !== null && cursor <= nowMs && missed < missedCountLimit) {
    latest = cursor;
    missed += 1;
    cursor = occurrenceAfter(rule, cursor);
  }
  if (cursor !== null && cursor <= nowMs) {
    // Too many to count one by one: create the latest one before now.
    let probe = jstDay(nowMs) + DAY;
    const startMs = parseDate(rule.startsOn) ?? 0;
    for (let step = 0; step < horizonDays; step += 1, probe -= DAY) {
      if (matches(rule, probe, startMs) && at(rule, probe) <= nowMs) {
        latest = at(rule, probe);
        break;
      }
    }
    cursor = occurrenceAfter(rule, nowMs);
  }
  return { occurrence: latest, missed, next: cursor };
}

/** Text substitutions for a scheduled ticket: {date} and {month}. */
export function fillTemplate(text: string, values: Record<string, string>) {
  return text.replace(/\{(date|month|name)\}/g, (whole, key: string) => values[key] ?? whole);
}

export function occurrenceValues(ms: number) {
  const date = jstDate(ms);
  return { date, month: `${date.slice(0, 4)}年${Number(date.slice(5, 7))}月` };
}
