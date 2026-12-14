/**
 * SLA calendar core.
 *
 * All business time is evaluated in Japan Standard Time (UTC+09:00, no DST).
 * Instants are epoch milliseconds or date-time strings accepted by Date.parse.
 * Holiday dates are calendar dates in JST (`YYYY-MM-DD`).
 *
 * The module is intentionally dependency-free so it can be used by the Worker,
 * local tests, and the browser bundle without changing the runtime surface.
 */

export const JST_OFFSET_MINUTES = 540;
export const JST_TIME_ZONE = 'Asia/Tokyo';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_SPAN_DAYS = 36_600;

export type Instant = string | number | Date;

export class SlaConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SlaConfigError';
  }
}

export interface BusinessCalendarConfig {
  /** JST weekdays, 0 = Sunday ... 6 = Saturday. Defaults to Monday-Friday. */
  businessDays?: readonly number[];
  /** JST opening time, `HH:MM`. Defaults to `09:00`. */
  start?: string;
  /** JST closing time, `HH:MM` or `24:00`. Defaults to `17:30`. */
  end?: string;
  /** JST calendar dates, `YYYY-MM-DD`. */
  holidays?: readonly string[];
  /** Treat December 29 through January 3 as holidays every year. */
  yearEndClosure?: boolean;
}

export interface BusinessCalendar {
  readonly businessDays: readonly number[];
  readonly startMinute: number;
  readonly endMinute: number;
  readonly holidays: ReadonlySet<string>;
  readonly yearEndClosure: boolean;
}

export interface SlaPolicy {
  readonly firstResponseMinutes: number;
  readonly resolutionMinutes: number;
}

export type SlaPolicyTable = Readonly<Record<number, SlaPolicy>>;

export interface PendingPeriod {
  readonly startedAt: Instant;
  readonly endedAt?: Instant | null;
}

export interface SlaState {
  readonly createdAt: Instant;
  readonly firstResponseAt?: Instant | null;
  readonly resolvedAt?: Instant | null;
  /** Periods in which the clock is paused by a pending status. Overlaps are merged. */
  readonly pendingPeriods?: readonly PendingPeriod[];
}

export type SlaTargetStatus = 'running' | 'paused' | 'overdue' | 'met' | 'missed' | 'not_applicable';

export interface SlaTargetResult {
  readonly targetMinutes: number;
  /** Business minutes consumed up to completion, or up to the evaluation instant. */
  readonly usedMinutes: number;
  /** Frozen while paused; zero once the target has been consumed. */
  readonly remainingMinutes: number;
  readonly overdueMinutes: number;
  /**
   * Stable deadline once the target is completed; later pending periods do not
   * move it. While active or paused this is the deadline projected from the
   * evaluation instant (paused time is not counted).
   */
  readonly dueAt: string;
  readonly completedAt: string | null;
  readonly status: SlaTargetStatus;
}

export interface SlaEvaluation {
  readonly priority: number;
  readonly evaluatedAt: string;
  readonly paused: boolean;
  readonly firstResponse: SlaTargetResult;
  readonly resolution: SlaTargetResult;
}

const DEFAULT_BUSINESS_DAYS = [1, 2, 3, 4, 5] as const;
const CALENDAR_KEYS = ['businessDays', 'start', 'end', 'holidays', 'yearEndClosure'] as const;
const POLICY_KEYS = ['firstResponseMinutes', 'resolutionMinutes'] as const;

function toEpoch(value: Instant, label: string): number {
  let ms = Number.NaN;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new TypeError(`${label} must be a valid timestamp.`);
  return ms;
}

function iso(ms: number) {
  return new Date(ms).toISOString();
}

function pad(value: number) {
  return String(value).padStart(2, '0');
}

function assertPlainObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new SlaConfigError(`${label} must be an object.`);
  }
}

function rejectUnknownKeys(value: Record<string, unknown>, allowed: readonly string[], label: string) {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw new SlaConfigError(`${label} has an unknown key: ${unknown}`);
}

function parseClock(value: unknown, label: string, allowEndOfDay: boolean): number {
  if (typeof value !== 'string') throw new SlaConfigError(`${label} must be HH:MM.`);
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new SlaConfigError(`${label} must be HH:MM.`);
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute > 59) throw new SlaConfigError(`${label} must be HH:MM.`);
  if (hour === 24 && minute === 0 && allowEndOfDay) return 24 * 60;
  if (hour > 23) throw new SlaConfigError(`${label} must be within a day.`);
  return hour * 60 + minute;
}

function validateDateKey(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new SlaConfigError(`${label} must be a YYYY-MM-DD date.`);
  }
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1900 || year > 2200) throw new SlaConfigError(`${label} is out of range.`);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new SlaConfigError(`${label} is not a real date.`);
  }
  return value;
}

function jstParts(ms: number) {
  const shifted = new Date(ms + JST_OFFSET_MINUTES * MINUTE_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() +
      shifted.getUTCSeconds() / 60 + shifted.getUTCMilliseconds() / MINUTE_MS,
  };
}

function dayIndex(ms: number) {
  const parts = jstParts(ms);
  return Math.floor(Date.UTC(parts.year, parts.month, parts.day) / DAY_MS);
}

function dateKey(index: number) {
  const date = new Date(index * DAY_MS);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** December 29 through January 3, recurring in every calendar year. */
function isYearEndClosure(index: number) {
  const date = new Date(index * DAY_MS);
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  return (month === 12 && day >= 29) || (month === 1 && day <= 3);
}

interface BusinessWindow {
  readonly start: number;
  readonly end: number;
}

function windowForDay(calendar: BusinessCalendar, index: number): BusinessWindow | null {
  if (calendar.yearEndClosure && isYearEndClosure(index)) return null;
  if (calendar.holidays.has(dateKey(index))) return null;
  const weekday = new Date(index * DAY_MS).getUTCDay();
  if (!calendar.businessDays.includes(weekday)) return null;
  const dayStart = index * DAY_MS - JST_OFFSET_MINUTES * MINUTE_MS;
  return {
    start: dayStart + calendar.startMinute * MINUTE_MS,
    end: dayStart + calendar.endMinute * MINUTE_MS,
  };
}

function nextWindow(calendar: BusinessCalendar, fromMs: number): BusinessWindow {
  const first = dayIndex(fromMs);
  for (let offset = 0; offset <= MAX_SPAN_DAYS; offset++) {
    const window = windowForDay(calendar, first + offset);
    if (window === null || window.end <= fromMs) continue;
    return { start: Math.max(fromMs, window.start), end: window.end };
  }
  throw new RangeError('SLA calculation range is too large.');
}

function businessMillisecondsBetween(calendar: BusinessCalendar, fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  const first = dayIndex(fromMs);
  const last = dayIndex(toMs - 1);
  if (last - first > MAX_SPAN_DAYS) throw new RangeError('SLA calculation range is too large.');
  let total = 0;
  for (let index = first; index <= last; index++) {
    const window = windowForDay(calendar, index);
    if (window === null) continue;
    const start = Math.max(fromMs, window.start);
    const end = Math.min(toMs, window.end);
    if (end > start) total += end - start;
  }
  return total;
}

export function createBusinessCalendar(config: BusinessCalendarConfig = {}): BusinessCalendar {
  assertPlainObject(config, 'Business calendar');
  rejectUnknownKeys(config, CALENDAR_KEYS, 'Business calendar');

  const sourceDays = config.businessDays ?? DEFAULT_BUSINESS_DAYS;
  if (!Array.isArray(sourceDays) || sourceDays.length === 0 || sourceDays.length > 7) {
    throw new SlaConfigError('businessDays must contain between 1 and 7 weekdays.');
  }
  const days = new Set<number>();
  for (const day of sourceDays) {
    if (!Number.isInteger(day) || day < 0 || day > 6) {
      throw new SlaConfigError('businessDays must be integers from 0 (Sunday) to 6 (Saturday).');
    }
    if (days.has(day)) throw new SlaConfigError(`businessDays contains a duplicate weekday: ${day}`);
    days.add(day);
  }

  const startMinute = parseClock(config.start ?? '09:00', 'start', false);
  const endMinute = parseClock(config.end ?? '17:30', 'end', true);
  if (startMinute >= endMinute) throw new SlaConfigError('start must be earlier than end.');

  const yearEndClosure = config.yearEndClosure ?? false;
  if (typeof yearEndClosure !== 'boolean') {
    throw new SlaConfigError('yearEndClosure must be a boolean.');
  }

  const sourceHolidays = config.holidays ?? [];
  if (!Array.isArray(sourceHolidays)) throw new SlaConfigError('holidays must be an array.');
  const holidays = new Set<string>();
  for (const [position, value] of sourceHolidays.entries()) {
    const key = validateDateKey(value, `holidays[${position}]`);
    if (holidays.has(key)) throw new SlaConfigError(`holidays contains a duplicate date: ${key}`);
    holidays.add(key);
  }

  return Object.freeze({
    businessDays: Object.freeze([...days].sort((a, b) => a - b)),
    startMinute,
    endMinute,
    holidays,
    yearEndClosure,
  });
}

export function createSlaPolicies(config: Readonly<Record<number, SlaPolicy>>): SlaPolicyTable {
  assertPlainObject(config, 'SLA policies');
  const keys = Object.keys(config);
  if (keys.length === 0) throw new SlaConfigError('At least one priority SLA policy is required.');

  const result: Record<number, SlaPolicy> = {};
  for (const key of keys) {
    if (!/^[1-9]\d*$/.test(key)) {
      throw new SlaConfigError(`SLA priority must be a positive integer: ${key}`);
    }
    const priority = Number(key);
    if (!Number.isSafeInteger(priority) || priority > 999) {
      throw new SlaConfigError(`SLA priority is out of range: ${key}`);
    }
    const source = config[priority];
    assertPlainObject(source, `SLA policy ${priority}`);
    rejectUnknownKeys(source, POLICY_KEYS, `SLA policy ${priority}`);
    const firstResponseMinutes = source.firstResponseMinutes;
    const resolutionMinutes = source.resolutionMinutes;
    for (const [name, value] of [
      ['firstResponseMinutes', firstResponseMinutes],
      ['resolutionMinutes', resolutionMinutes],
    ] as const) {
      if (!Number.isInteger(value) || value < 1 || value > 525_600) {
        throw new SlaConfigError(`SLA policy ${priority}.${name} must be an integer from 1 to 525600.`);
      }
    }
    result[priority] = Object.freeze({
      firstResponseMinutes: firstResponseMinutes as number,
      resolutionMinutes: resolutionMinutes as number,
    });
  }
  return Object.freeze(result);
}

export function slaTargetsFor(policies: SlaPolicyTable, priority: number): SlaPolicy {
  const target = Object.prototype.hasOwnProperty.call(policies, priority) ? policies[priority] : undefined;
  if (target === undefined) throw new SlaConfigError(`SLA policy for priority ${priority} is not configured.`);
  return target;
}

/** The JST calendar date (`YYYY-MM-DD`) of an instant. */
export function jstDateKey(at: Instant): string {
  return dateKey(dayIndex(toEpoch(at, 'at')));
}

/** True when a JST calendar date is a business day (weekday, not a holiday or year-end closure). */
export function isBusinessDate(calendar: BusinessCalendar, date: string): boolean {
  validateDateKey(date, 'date');
  return windowForDay(calendar, Date.parse(date + 'T00:00:00Z') / DAY_MS) !== null;
}

/**
 * Moves a JST calendar date by whole business days. A positive count moves
 * forward, a negative count backward, each step landing on a business day;
 * zero returns the date itself, business day or not.
 */
export function addBusinessDays(calendar: BusinessCalendar, date: string, days: number): string {
  validateDateKey(date, 'date');
  if (!Number.isInteger(days) || Math.abs(days) > 366) {
    throw new SlaConfigError('days must be an integer between -366 and 366.');
  }
  let index = Date.parse(date + 'T00:00:00Z') / DAY_MS;
  const step = Math.sign(days);
  let remaining = Math.abs(days);
  // A calendar always has at least one business weekday, so each step ends
  // within a few weeks even across the year-end closure.
  while (remaining > 0) {
    index += step;
    if (windowForDay(calendar, index) !== null) remaining -= 1;
  }
  return dateKey(index);
}

/** True while the instant is inside an open business window (start inclusive, end exclusive). */
export function isBusinessTime(calendar: BusinessCalendar, at: Instant): boolean {
  const ms = toEpoch(at, 'at');
  const parts = jstParts(ms);
  const index = dayIndex(ms);
  if (calendar.yearEndClosure && isYearEndClosure(index)) return false;
  if (calendar.holidays.has(dateKey(index))) return false;
  if (!calendar.businessDays.includes(parts.weekday)) return false;
  return parts.minuteOfDay >= calendar.startMinute && parts.minuteOfDay < calendar.endMinute;
}

/** Completed whole business minutes in the half-open interval [from, to). */
export function businessMinutesBetween(calendar: BusinessCalendar, from: Instant, to: Instant): number {
  const fromMs = toEpoch(from, 'from');
  const toMs = toEpoch(to, 'to');
  return Math.floor(businessMillisecondsBetween(calendar, fromMs, toMs) / MINUTE_MS);
}

/**
 * Add business minutes. A start outside business time snaps forward to the next
 * opening. Zero minutes returns the start when it is business time, otherwise
 * the next opening.
 */
export function addBusinessMinutes(calendar: BusinessCalendar, from: Instant, minutes: number): string {
  if (!Number.isSafeInteger(minutes) || minutes < 0) {
    throw new RangeError('minutes must be a non-negative integer.');
  }
  const fromMs = toEpoch(from, 'from');
  if (minutes === 0) {
    return iso(isBusinessTime(calendar, fromMs) ? fromMs : nextWindow(calendar, fromMs).start);
  }
  let remaining = minutes * MINUTE_MS;
  let cursor = fromMs;
  for (let guard = 0; guard <= MAX_SPAN_DAYS; guard++) {
    const window = nextWindow(calendar, cursor);
    cursor = window.start;
    const available = window.end - cursor;
    if (remaining <= available) return iso(cursor + remaining);
    remaining -= available;
    cursor = window.end;
  }
  throw new RangeError('SLA calculation range is too large.');
}

/** Business minutes left until the deadline; rounded up, and never negative. */
/**
 * Business minutes consumed by a completed target. Pending periods are merged
 * and clipped at the completion instant, matching evaluateSla().resolution for
 * resolved tickets without calculating either deadline.
 */
export function completedBusinessMinutes(
  calendar: BusinessCalendar,
  state: Pick<SlaState, 'createdAt' | 'pendingPeriods'>,
  completedAt: Instant,
  now: Instant,
): number {
  const nowMs = toEpoch(now, 'now');
  const createdAtMs = toEpoch(state.createdAt, 'createdAt');
  const completedAtMs = toEpoch(completedAt, 'completedAt');
  if (nowMs < createdAtMs) throw new RangeError('now must not be earlier than createdAt.');
  if (completedAtMs < createdAtMs) throw new RangeError('completedAt must not be earlier than createdAt.');
  if (completedAtMs > nowMs) throw new RangeError('completedAt must not be later than now.');
  const { spans } = normalizePending(
    { createdAt: state.createdAt, pendingPeriods: state.pendingPeriods },
    createdAtMs,
    nowMs,
  );
  const applicable = clipPauses(spans, completedAtMs);
  const usedMs = Math.max(0,
    businessMillisecondsBetween(calendar, createdAtMs, completedAtMs) -
    pausedBusinessMilliseconds(calendar, applicable));
  return Math.floor(usedMs / MINUTE_MS);
}

export function remainingBusinessMinutes(calendar: BusinessCalendar, dueAt: Instant, now: Instant): number {
  const dueMs = toEpoch(dueAt, 'dueAt');
  const nowMs = toEpoch(now, 'now');
  if (nowMs >= dueMs) return 0;
  return Math.ceil(businessMillisecondsBetween(calendar, nowMs, dueMs) / MINUTE_MS);
}

interface PauseSpan {
  start: number;
  end: number;
}

function normalizePending(
  state: SlaState,
  createdAtMs: number,
  nowMs: number,
): { spans: PauseSpan[]; paused: boolean } {
  const periods = state.pendingPeriods ?? [];
  if (!Array.isArray(periods)) throw new TypeError('pendingPeriods must be an array.');
  const spans: PauseSpan[] = [];
  let paused = false;
  for (const [position, period] of periods.entries()) {
    if (period === null || typeof period !== 'object') {
      throw new TypeError(`pendingPeriods[${position}] must be an object.`);
    }
    const start = toEpoch(period.startedAt, `pendingPeriods[${position}].startedAt`);
    const open = period.endedAt === undefined || period.endedAt === null;
    const end = open ? nowMs : toEpoch(period.endedAt as Instant, `pendingPeriods[${position}].endedAt`);
    if (start < createdAtMs) {
      throw new RangeError(`pendingPeriods[${position}] starts before the ticket was created.`);
    }
    if (end < start) throw new RangeError(`pendingPeriods[${position}] ends before it starts.`);
    if (end > nowMs) throw new RangeError(`pendingPeriods[${position}] ends after the evaluation time.`);
    if (open && start <= nowMs) paused = true;
    if (end > start) spans.push({ start, end });
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: PauseSpan[] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }
  return { spans: merged, paused };
}

function clipPauses(spans: readonly PauseSpan[], stopMs: number): PauseSpan[] {
  const clipped: PauseSpan[] = [];
  for (const span of spans) {
    if (span.start >= stopMs) continue;
    clipped.push({ start: span.start, end: Math.min(span.end, stopMs) });
  }
  return clipped;
}

function pausedBusinessMilliseconds(calendar: BusinessCalendar, spans: readonly PauseSpan[]): number {
  let total = 0;
  for (const span of spans) total += businessMillisecondsBetween(calendar, span.start, span.end);
  return total;
}

function businessDeadline(
  calendar: BusinessCalendar,
  startMs: number,
  targetMs: number,
  pauses: readonly PauseSpan[],
): number {
  let remaining = targetMs;
  let cursor = startMs;
  let pauseIndex = 0;
  const guardLimit = MAX_SPAN_DAYS * 2 + pauses.length * 2;

  for (let guard = 0; guard <= guardLimit; guard++) {
    while (pauseIndex < pauses.length && pauses[pauseIndex].end <= cursor) pauseIndex++;
    if (pauseIndex < pauses.length && pauses[pauseIndex].start <= cursor) {
      cursor = pauses[pauseIndex].end;
      pauseIndex++;
      continue;
    }

    const window = nextWindow(calendar, cursor);
    const start = window.start;
    while (pauseIndex < pauses.length && pauses[pauseIndex].end <= start) pauseIndex++;
    if (pauseIndex < pauses.length && pauses[pauseIndex].start < start) {
      cursor = pauses[pauseIndex].end;
      pauseIndex++;
      continue;
    }

    let end = window.end;
    if (pauseIndex < pauses.length && pauses[pauseIndex].start < end) {
      end = pauses[pauseIndex].start;
    }
    const available = end - start;
    if (available > 0 && remaining <= available) return start + remaining;
    if (available > 0) remaining -= available;
    cursor = end;
  }
  throw new RangeError('SLA calculation range is too large.');
}

function evaluateTarget(
  calendar: BusinessCalendar,
  createdAtMs: number,
  nowMs: number,
  completedAtMs: number | null,
  paused: boolean,
  pauses: readonly PauseSpan[],
  targetMinutes: number,
): SlaTargetResult {
  const stopMs = completedAtMs ?? nowMs;
  const applicable = clipPauses(pauses, stopMs);
  const usedMs = Math.max(0,
    businessMillisecondsBetween(calendar, createdAtMs, stopMs) - pausedBusinessMilliseconds(calendar, applicable));
  const targetMs = targetMinutes * MINUTE_MS;
  const dueMs = businessDeadline(calendar, createdAtMs, targetMs, applicable);
  const remainingMs = targetMs - usedMs;

  let status: SlaTargetStatus;
  if (completedAtMs !== null) status = remainingMs >= 0 ? 'met' : 'missed';
  else if (nowMs > dueMs) status = 'overdue';
  else if (paused) status = 'paused';
  else status = 'running';

  return {
    targetMinutes,
    usedMinutes: Math.floor(usedMs / MINUTE_MS),
    remainingMinutes: remainingMs > 0 ? Math.ceil(remainingMs / MINUTE_MS) : 0,
    overdueMinutes: remainingMs < 0 ? Math.ceil(-remainingMs / MINUTE_MS) : 0,
    dueAt: iso(dueMs),
    completedAt: completedAtMs === null ? null : iso(completedAtMs),
    status,
  };
}

/**
 * Evaluate both SLA targets for one ticket at `now`.
 *
 * Pending periods pause the clock. Completed targets use only pending periods
 * up to the completion instant, so later pauses cannot move a finalized deadline.
 * While a target is active, `dueAt` is the deadline given all pauses known so far;
 * while it is paused, `remainingMinutes` is frozen and `dueAt` assumes a resume at `now`.
 */
export function evaluateSla(
  calendar: BusinessCalendar,
  policies: SlaPolicyTable,
  priority: number,
  state: SlaState,
  now: Instant,
): SlaEvaluation {
  const targets = slaTargetsFor(policies, priority);
  const nowMs = toEpoch(now, 'now');
  const createdAtMs = toEpoch(state.createdAt, 'createdAt');
  if (nowMs < createdAtMs) throw new RangeError('now must not be earlier than createdAt.');

  const firstResponseAtMs = state.firstResponseAt === undefined || state.firstResponseAt === null
    ? null : toEpoch(state.firstResponseAt, 'firstResponseAt');
  const resolvedAtMs = state.resolvedAt === undefined || state.resolvedAt === null
    ? null : toEpoch(state.resolvedAt, 'resolvedAt');
  for (const [label, value] of [
    ['firstResponseAt', firstResponseAtMs],
    ['resolvedAt', resolvedAtMs],
  ] as const) {
    if (value === null) continue;
    if (value < createdAtMs) throw new RangeError(`${label} must not be earlier than createdAt.`);
    if (value > nowMs) throw new RangeError(`${label} must not be later than now.`);
  }

  const { spans, paused } = normalizePending(state, createdAtMs, nowMs);
  return {
    priority,
    evaluatedAt: iso(nowMs),
    paused,
    firstResponse: evaluateTarget(
      calendar, createdAtMs, nowMs, firstResponseAtMs, paused, spans, targets.firstResponseMinutes,
    ),
    resolution: evaluateTarget(
      calendar, createdAtMs, nowMs, resolvedAtMs, paused, spans, targets.resolutionMinutes,
    ),
  };
}

/** Append an open pending period and return a new immutable state. */
export function beginPending(state: SlaState, at: Instant): SlaState {
  const nowMs = toEpoch(at, 'at');
  const createdAtMs = toEpoch(state.createdAt, 'createdAt');
  if (nowMs < createdAtMs) throw new RangeError('pending start must not be earlier than createdAt.');
  const periods = state.pendingPeriods ?? [];
  if (periods.some((period) => period.endedAt === undefined || period.endedAt === null)) {
    throw new RangeError('SLA is already paused.');
  }
  return { ...state, pendingPeriods: [...periods, { startedAt: iso(nowMs), endedAt: null }] };
}

/** Close the latest open pending period and return a new immutable state. */
export function endPending(state: SlaState, at: Instant): SlaState {
  const nowMs = toEpoch(at, 'at');
  const periods = [...(state.pendingPeriods ?? [])];
  let index = -1;
  for (let position = periods.length - 1; position >= 0; position--) {
    if (periods[position].endedAt === undefined || periods[position].endedAt === null) {
      index = position;
      break;
    }
  }
  if (index === -1) throw new RangeError('SLA is not paused.');
  const startMs = toEpoch(periods[index].startedAt, 'pending startedAt');
  if (nowMs < startMs) throw new RangeError('pending end must not be earlier than its start.');
  periods[index] = { ...periods[index], endedAt: iso(nowMs) };
  return { ...state, pendingPeriods: periods };
}
