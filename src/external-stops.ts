import { HttpError } from './http.js';
import type { Value } from './store.js';

export const EXTERNAL_STOP_KINDS = [
  'return', 'case', 'summary', 'identity', 'email', 'slack', 'teams',
] as const;
export type ExternalStopKind = typeof EXTERNAL_STOP_KINDS[number];

export const FLAT_EXTERNAL_STOP_KINDS = [
  'return', 'identity', 'email', 'slack', 'teams',
] as const;

export const EXTERNAL_STOPPED_MESSAGE = '管理者が外部との連携を停止しています。';

export type ExternalStopDb = Pick<D1Database | D1DatabaseSession, 'prepare'>;

export interface StopSql {
  sql: string;
  args: Value[];
}

export function externalStopped(status = 403): never {
  throw new HttpError(status, 'EXTERNAL_STOPPED', EXTERNAL_STOPPED_MESSAGE);
}

/** SQL predicate true while the item's newest version is not stopped. */
export function notStoppedSql(kind: ExternalStopKind, target: string): StopSql {
  return {
    sql: `COALESCE((SELECT s.stopped FROM external_stops s
      WHERE s.kind = ? AND s.target = ? ORDER BY s.version DESC LIMIT 1),0) = 0`,
    args: [kind, target],
  };
}

/** Global return stop and the destination's own stop are independent. */
export function returnAllowedSql(kind: 'case' | 'summary', target: string): StopSql {
  const global = notStoppedSql('return', '');
  const own = notStoppedSql(kind, target);
  return { sql: `(${global.sql} AND ${own.sql})`, args: [...global.args, ...own.args] };
}

/** Delivery channel rows are stopped by the item whose kind equals the channel. */
export function channelAllowedSql(column = 'channel'): StopSql {
  return {
    sql: `COALESCE((SELECT s.stopped FROM external_stops s
      WHERE s.kind = ${column} AND s.target = '' ORDER BY s.version DESC LIMIT 1),0) = 0`,
    args: [],
  };
}

export async function isExternalStopped(
  db: ExternalStopDb, kind: ExternalStopKind, target = '',
): Promise<boolean> {
  const row = await db.prepare(`SELECT stopped FROM external_stops
    WHERE kind = ? AND target = ? ORDER BY version DESC LIMIT 1`)
    .bind(kind, target).first<{ stopped: number }>();
  return Number(row?.stopped ?? 0) === 1;
}

export async function isReturnStopped(
  db: ExternalStopDb, kind: 'case' | 'summary', target: string,
): Promise<boolean> {
  // One statement, so a stop cannot fall between the two checks.
  const allowed = returnAllowedSql(kind, target);
  const row = await db.prepare(`SELECT ${allowed.sql} AS allowed`)
    .bind(...allowed.args).first<{ allowed: number }>();
  return Number(row?.allowed) !== 1;
}

/** Newest version of the item, or null while it is stopped. */
export async function runningVersion(
  db: ExternalStopDb, kind: ExternalStopKind, target = '',
): Promise<number | null> {
  const row = await db.prepare(`SELECT version,stopped FROM external_stops
    WHERE kind = ? AND target = ? ORDER BY version DESC LIMIT 1`)
    .bind(kind, target).first<{ version: number; stopped: number }>();
  return Number(row?.stopped ?? 0) === 1 ? null : Number(row?.version ?? 0);
}

/** SQL predicate true while the item was never stopped after that version, even briefly. */
export function notStoppedSinceSql(kind: ExternalStopKind, target: string, version: number): StopSql {
  return {
    sql: `NOT EXISTS (SELECT 1 FROM external_stops s
      WHERE s.kind = ? AND s.target = ? AND s.version > ? AND s.stopped = 1)`,
    args: [kind, target, version],
  };
}

export async function wasStoppedSince(
  db: ExternalStopDb, kind: ExternalStopKind, target: string, version: number,
): Promise<boolean> {
  const running = notStoppedSinceSql(kind, target, version);
  const row = await db.prepare(`SELECT ${running.sql} AS running`)
    .bind(...running.args).first<{ running: number }>();
  return Number(row?.running) !== 1;
}

/** Last statement of a return batch: the stop state its gates saw. */
export function returnState(db: ExternalStopDb, kind: 'case' | 'summary', target: string) {
  const allowed = returnAllowedSql(kind, target);
  return db.prepare(`SELECT ${allowed.sql} AS allowed`).bind(...allowed.args);
}

/** Refuse with the stop when that batch was refused by it, even if it was resumed since. */
export function refuseIfStopped(state: D1Result | undefined) {
  const row = state?.results[0] as { allowed: number } | undefined;
  if (Number(row?.allowed) !== 1) externalStopped();
}

export function insertExternalStopSql() {
  return `INSERT INTO external_stops(version,kind,target,stopped,event_id,created_at)
    SELECT (SELECT COALESCE(max(version),0) + 1 FROM external_stops),?,?,?,?,?
    WHERE EXISTS (SELECT 1 FROM operations WHERE event_id = ?)`;
}

export async function assertReturnAllowed(
  db: ExternalStopDb, kind: 'case' | 'summary', target: string,
): Promise<void> {
  if (await isReturnStopped(db, kind, target)) externalStopped();
}
