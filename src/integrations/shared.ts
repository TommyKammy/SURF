import { field, HttpError, invalid } from '../http.js';
import type { Context } from '../store.js';

export type Db = D1Database | D1DatabaseSession;

export function nowIso(value?: string) {
  return value ?? new Date().toISOString();
}

export async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function parseObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export function parseArray(value: string | null | undefined): unknown[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function objectInput(value: unknown, label: string) {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`${label}の形式を確認してください。`);
  }
  const text = JSON.stringify(value);
  if (text.length > 8000) return invalid(`${label}は 8000 文字以内で入力してください。`);
  return value as Record<string, unknown>;
}

export function booleanInput(value: unknown, label: string) {
  if (value === true || value === 1 || value === 'true') return true;
  if (value === false || value === 0 || value === 'false') return false;
  return invalid(`${label}を確認してください。`);
}

export function emailInput(value: unknown, label = 'メールアドレス') {
  const email = field(value, label, 160);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return invalid(`${label}の形式を確認してください。`);
  return email;
}

export function optionalText(value: unknown, label: string, max: number) {
  if (value === undefined || value === null || value === '') return null;
  return field(value, label, max);
}

export interface ConnectionRow {
  source: string;
  kind: string;
  display_name: string;
  mode: 'local_mock';
  status: 'available' | 'disabled';
  capabilities: string;
  note: string;
  version: number;
  updated_at: string;
}

export async function connectionFor(db: Db, source: string) {
  return db.prepare(`SELECT source,kind,display_name,mode,status,capabilities,note,version,updated_at
    FROM integration_connections WHERE source = ?`).bind(source).first<ConnectionRow>();
}

export async function requireConnection(db: Db, source: string) {
  const connection = await connectionFor(db, source);
  if (!connection) throw new HttpError(404, 'INTEGRATION_NOT_FOUND', '連携先を表示できません。');
  if (connection.mode !== 'local_mock') {
    throw new HttpError(409, 'LOCAL_MODE_ONLY', 'この環境ではローカル模擬接続だけを使用できます。');
  }
  if (connection.status !== 'available') {
    throw new HttpError(409, 'LOCAL_CONNECTION_DISABLED', '連携先がローカルで無効化されています。');
  }
  return connection;
}

export async function appendJobEvent(
  db: Db, jobId: string, kind: 'created' | 'started' | 'succeeded' | 'retry' | 'failed' | 'manual' | 'requeued',
  actorId: string | null, detail: Record<string, unknown>, now: string,
) {
  await db.prepare(`INSERT INTO integration_job_events(job_id,kind,actor_id,detail,occurred_at)
    VALUES (?,?,?,?,?)`).bind(jobId, kind, actorId, JSON.stringify(detail), now).run();
}

export async function openConflict(
  db: Db, source: string, resourceType: string, resourceId: string, reason: string,
  detail: Record<string, unknown>, now: string,
) {
  const existing = await db.prepare(`SELECT id FROM integration_conflicts
    WHERE source = ? AND resource_type = ? AND resource_id = ? AND state = 'open'
    ORDER BY created_at DESC LIMIT 1`).bind(source, resourceType, resourceId).first<{ id: string }>();
  if (existing) return existing.id;
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO integration_conflicts
    (id,source,resource_type,resource_id,reason,state,detail,created_at)
    VALUES (?,?,?,?,?,'open',?,?)`).bind(
    id, source, resourceType, resourceId, reason, JSON.stringify(detail), now,
  ).run();
  return id;
}

export async function resolveConflicts(
  db: Db, resourceType: string, resourceId: string, actorId: string, now: string,
) {
  await db.prepare(`UPDATE integration_conflicts SET state = 'resolved',resolved_at = ?,resolved_by = ?
    WHERE resource_type = ? AND resource_id = ? AND state = 'open'`).bind(now, actorId, resourceType, resourceId).run();
}

export function requireLocalActor(ctx: Context) {
  if (ctx.actor.role !== 'admin') {
    throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  }
}

export async function activeUserByEmail(db: Db, email: string) {
  return db.prepare(`SELECT id,name,role,department,email,active FROM users
    WHERE lower(email) = lower(?)`).bind(email).first<{
      id: string; name: string; role: string; department: string | null;
      email: string; active: number;
    }>();
}
