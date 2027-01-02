/**
 * Stage 5 governance module.
 *
 * Owns three things that must stay explicit:
 *   1. a dedicated auditor grant (users.role is not changed) plus the central
 *      read-only gate imported by the HTTP entry point;
 *   2. access-review snapshots whose decisions are made by a supervisor who is
 *      independent from every reviewed subject; and
 *   3. retention/operations reporting plus restore comparison evidence.
 *
 * All historical rows added here are append-only. Nothing in this module
 * rewrites operations, access_events, restore_reports or a completed review.
 * The UI and the shared router are wired elsewhere; see
 * /tmp/surf-plan.931Fom/governance-integration.md for the exact entry points.
 */
import {
  choice, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, uuid,
} from './http.js';
import {
  commit, committed, replayed, rows, statement, type Context, type Value,
} from './store.js';
import { reasonRecorded } from './audit-notes.js';
import {
  RETENTION_KINDS, START_RULES, TABLE_RETENTION, effectiveRetentionPolicy,
  type RetentionKind, type RetentionPolicyRow,
} from './retention.js';
import { pendingRetentionFiles } from './retention-delete.js';
import {
  createBusinessCalendar, createSlaPolicies, evaluateSla, SlaConfigError,
  type BusinessCalendar, type SlaPolicyTable,
} from './sla-calendar.js';
import {
  EXTERNAL_STOP_KINDS, FLAT_EXTERNAL_STOP_KINDS, insertExternalStopSql, type ExternalStopKind,
} from './external-stops.js';

type Row = Record<string, unknown>;

export interface AuditorGrant {
  id: string;
  user_id: string;
  granted_by: string;
  granted_at: string;
  expires_at: string;
  log_from: string;
  log_to: string;
  reason: string;
  event_id: string;
  created_at: string;
  revoked_at?: string | null;
  revoke_reason?: string | null;
}

export interface GovernanceReadContext {
  grant: AuditorGrant | null;
  admin: boolean;
  readOnly: boolean;
  logFrom: string | null;
  logTo: string | null;
}

const DAY_MS = 86_400_000;
const MIN_TIME = '1970-01-01T00:00:00.000Z';
const MAX_TIME = '9999-12-31T23:59:59.999Z';
const decisions = ['retain', 'revoke', 'follow_up'] as const;
type ReviewDecision = typeof decisions[number];
const reviewStatuses = ['draft', 'in_review', 'completed', 'cancelled'] as const;

function pick(body: Row, names: string[]) {
  let value: unknown;
  let present = false;
  for (const name of names) {
    if (body[name] === undefined) continue;
    if (present && JSON.stringify(value) !== JSON.stringify(body[name])) {
      invalid('同じ項目に異なる値が指定されています。');
    }
    value = body[name];
    present = true;
  }
  return { present, value };
}

function timestamp(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') invalid(`${label}を指定してください。`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) invalid(`${label}の日時を確認してください。`);
  return new Date(ms).toISOString();
}

function optionalTimestamp(body: Row, names: string[], label: string, fallback: string) {
  const found = pick(body, names);
  return found.present && found.value !== '' && found.value !== null
    ? timestamp(found.value, label) : fallback;
}

function parseJson<T>(value: unknown, fallback: T): T {
  try {
    return JSON.parse(String(value ?? '')) as T;
  } catch {
    return fallback;
  }
}

function objectJson(value: unknown): Row {
  const parsed = parseJson<unknown>(value, {});
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Row : {};
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value as Row).sort()
      .map((key) => [key, canonical((value as Row)[key])]));
  }
  return value;
}

function canonicalJson(value: unknown) {
  return JSON.stringify(canonical(value));
}

async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function digestJson(value: unknown) {
  return sha256(canonicalJson(value));
}

function iso(value: number) {
  return new Date(value).toISOString();
}

function quoteIdent(name: string) {
  return `"${name.replaceAll('"', '""')}"`;
}

function safeTableName(name: string) {
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(name);
}

function maxIso(left: string, right: string) {
  return left >= right ? left : right;
}

function minIso(left: string, right: string) {
  return left <= right ? left : right;
}

/**
 * The newest grant is authoritative. Revoking it never falls back to an older
 * grant. The grant is read from D1 on every request, so an already-issued
 * session loses (or gains) auditor status without signing in again.
 */
export async function auditorGrantFor(
  db: D1DatabaseSession, userId: string, at = new Date().toISOString(),
): Promise<AuditorGrant | null> {
  const grant = await db.prepare(`SELECT g.id,g.user_id,g.granted_by,g.granted_at,g.expires_at,
    g.log_from,g.log_to,g.reason,g.event_id,g.created_at,
    r.revoked_at,r.reason AS revoke_reason
    FROM governance_auditor_grants g
    JOIN users u ON u.id = g.user_id AND u.active = 1
    LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
    WHERE g.user_id = ?
    ORDER BY g.granted_at DESC,g.id DESC LIMIT 1`).bind(userId).first<AuditorGrant>();
  if (!grant || grant.revoked_at) return null;
  if (grant.granted_at > at || grant.expires_at <= at) return null;
  return grant;
}

/** Convenience for identity/UI code that should not know the grant schema. */
export async function auditorStatus(ctx: Context) {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  return {
    granted: Boolean(grant),
    read_only: Boolean(grant),
    effective_role: grant ? 'auditor' : ctx.actor.role,
    base_role: ctx.actor.role,
    grant: grant ? publicGrant(grant) : null,
  };
}

function publicGrant(grant: AuditorGrant) {
  return {
    id: grant.id,
    user_id: grant.user_id,
    granted_by: grant.granted_by,
    granted_at: grant.granted_at,
    expires_at: grant.expires_at,
    log_from: grant.log_from,
    log_to: grant.log_to,
    reason: grant.reason,
    event_id: grant.event_id,
    audit_link: auditLink(grant.event_id),
    revoked_at: grant.revoked_at ?? null,
    revoke_reason: grant.revoke_reason ?? null,
  };
}

/**
 * CENTRAL WRITE GATE. Import this in src/index.ts after the actor is resolved
 * and after the local/logout branch. It rejects every non-read method while an
 * auditor grant is active, including governance administration itself.
 */
export async function auditorReadOnlyGate(ctx: Context) {
  const url = new URL(ctx.request.url);
  if (['GET', 'HEAD', 'OPTIONS'].includes(ctx.request.method)
    || url.pathname === '/api/v1/local/logout') return;
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  if (grant) {
    throw new HttpError(403, 'AUDITOR_READ_ONLY',
      '監査者は参照のみ実行できます。書込みは管理者の監査権限取消後に実行してください。');
  }
}

/** Defense in depth for directory mutators if they are called outside the entry gate. */
export async function auditorDirectoryGuard(ctx: Context) {
  await auditorReadOnlyGate(ctx);
}

function auditLink(eventId: string | null | undefined) {
  return eventId ? `#audit?id=${eventId}` : null;
}

export function auditTargetLink(action: string, targetId: string) {
  const encoded = encodeURIComponent(targetId);
  if (action.startsWith('ticket.') || action === 'automation.apply') return `#tickets?id=${encoded}`;
  if (action.startsWith('automation.')) return '#automation';
  if (action.startsWith('reply_template.')) return `#templates?id=${encoded}`;
  if (action.startsWith('catalog.') || action.startsWith('request.')) return `#requests?id=${encoded}`;
  if (action.startsWith('user.')) return `#users?id=${encoded}`;
  if (action.startsWith('group.')) return `#groups?id=${encoded}`;
  if (action.startsWith('department.')) return `#departments?id=${encoded}`;
  if (action.startsWith('change.')) return `#changes?id=${encoded}`;
  if (action.startsWith('governance.')) return `#governance?id=${encoded}`;
  if (action.startsWith('asset.lifecycle.') || action === 'inventory.apply') return `#assets?id=${encoded}`;
  if (action === 'contract.work') return `#tickets?id=${encoded}`;
  return null;
}

/** Clamp a requested period to the auditor's authorised historical window. */
export function auditorLogWindow(
  grant: AuditorGrant | null, from?: string | null, to?: string | null,
) {
  let start = from && Number.isFinite(Date.parse(from)) ? new Date(from).toISOString() : MIN_TIME;
  let end = to && Number.isFinite(Date.parse(to)) ? new Date(to).toISOString() : MAX_TIME;
  if (grant) {
    start = maxIso(start, grant.log_from);
    end = minIso(end, grant.log_to);
  }
  return { from: start, to: end, bounded: Boolean(grant) };
}

async function readContext(ctx: Context): Promise<GovernanceReadContext> {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  const admin = ctx.actor.role === 'admin';
  if (!admin && !grant) forbidden();
  return {
    grant,
    admin,
    readOnly: Boolean(grant),
    logFrom: grant?.log_from ?? null,
    logTo: grant?.log_to ?? null,
  };
}

async function adminWriteContext(ctx: Context) {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  if (ctx.actor.role !== 'admin' || grant) forbidden();
  return { grant, admin: true, readOnly: false, logFrom: null, logTo: null };
}

async function recordRead(
  ctx: Context, access: GovernanceReadContext, action: string, targetType: string,
  targetId: string | null, from: string | null, to: string | null, detail: Row = {},
) {
  await statement(ctx, `INSERT INTO governance_access_events
    (id,actor_id,grant_id,action,target_type,target_id,log_from,log_to,detail,correlation_id,occurred_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  crypto.randomUUID(), ctx.actor.id, access.grant?.id ?? null, action, targetType, targetId,
  from, to, JSON.stringify(detail), ctx.correlation, new Date().toISOString()).run();
}

/** Used by reports.ts so opening the audit stream itself is evidenced. */
export async function recordAuditRead(ctx: Context, grant: AuditorGrant | null, detail: Row = {}) {
  const access: GovernanceReadContext = {
    grant,
    admin: ctx.actor.role === 'admin',
    readOnly: Boolean(grant),
    logFrom: grant?.log_from ?? null,
    logTo: grant?.log_to ?? null,
  };
  await recordRead(ctx, access, 'audit.read', 'audit', null,
    grant?.log_from ?? null, grant?.log_to ?? null, detail);
}

function reviewRow(row: Row) {
  return {
    id: row.id,
    title: row.title,
    period_from: row.period_from,
    period_to: row.period_to,
    status: row.status,
    created_by: row.created_by,
    created_by_name: row.created_by_name ?? null,
    supervisor_id: row.supervisor_id,
    supervisor_name: row.supervisor_name ?? null,
    created_event_id: row.created_event_id,
    completed_by: row.completed_by ?? null,
    completed_event_id: row.completed_event_id ?? null,
    completed_at: row.completed_at ?? null,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    subject_count: Number(row.subject_count ?? 0),
    decision_count: Number(row.decision_count ?? 0),
    pending_count: Number(row.pending_count ?? 0),
    audit_link: auditLink(String(row.created_event_id ?? '')),
  };
}

function subjectRow(row: Row) {
  return {
    id: row.id,
    review_id: row.review_id,
    user_id: row.user_id,
    name: row.name ?? null,
    email: row.email ?? null,
    role: row.role,
    active: Number(row.active) === 1,
    snapshot: objectJson(row.snapshot_json),
    assignment: objectJson(row.assignment_json),
    permissions: objectJson(row.permissions_json),
    snapshot_hash: row.snapshot_hash,
    snapshot_at: row.created_at,
    event_id: row.event_id,
    audit_link: auditLink(String(row.event_id ?? '')),
    decision: row.decision_id ? {
      id: row.decision_id,
      decision: row.decision,
      reason: row.decision_reason,
      reviewer_id: row.reviewer_id,
      reviewer_name: row.reviewer_name ?? null,
      decided_at: row.decided_at,
      event_id: row.decision_event_id,
      audit_link: auditLink(String(row.decision_event_id ?? '')),
    } : null,
  };
}

async function reviewBase(ctx: Context, id: string) {
  return statement(ctx, `SELECT r.*, creator.name AS created_by_name, supervisor.name AS supervisor_name
    FROM governance_reviews r
    JOIN users creator ON creator.id = r.created_by
    JOIN users supervisor ON supervisor.id = r.supervisor_id
    WHERE r.id = ?`, id).first<Row>();
}

function reviewWithinGrant(row: Row, access: GovernanceReadContext) {
  if (!access.grant) return true;
  return String(row.period_to) >= access.grant.log_from
    && String(row.period_from) <= access.grant.log_to;
}

async function reviewVisible(ctx: Context, id: string) {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  const admin = ctx.actor.role === 'admin';
  const review = await reviewBase(ctx, id);
  if (!review) missing();
  const access: GovernanceReadContext = {
    grant,
    admin,
    readOnly: Boolean(grant),
    logFrom: grant?.log_from ?? null,
    logTo: grant?.log_to ?? null,
  };
  if (!admin && !grant && ctx.actor.id !== review.supervisor_id
    && ctx.actor.id !== review.created_by) missing();
  if (!reviewWithinGrant(review, access)) missing();
  return { review, grant, admin, access };
}

async function reviewDetail(ctx: Context, id: string) {
  const { review, access } = await reviewVisible(ctx, id);
  const [subjects, events, completion] = await Promise.all([
    rows<Row>(statement(ctx, `SELECT s.*, u.name,u.email,
      d.id AS decision_id,d.decision,d.reason AS decision_reason,d.reviewer_id,
      d.decided_at,d.event_id AS decision_event_id, reviewer.name AS reviewer_name
      FROM governance_review_subjects s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN governance_review_decisions d ON d.subject_id = s.id
      LEFT JOIN users reviewer ON reviewer.id = d.reviewer_id
      WHERE s.review_id = ? ORDER BY u.name,s.id`, id)),
    rows<Row>(statement(ctx, `SELECT e.*, actor.name AS actor_name
      FROM governance_review_events e JOIN users actor ON actor.id = e.actor_id
      WHERE e.review_id = ? ORDER BY e.occurred_at,e.id`, id)),
    statement(ctx, `SELECT * FROM governance_review_completions WHERE review_id = ?`, id)
      .first<Row>(),
  ]);
  const mappedSubjects = subjects.map(subjectRow);
  const pending = mappedSubjects.filter((subject) => subject.decision === null).length;
  const current = reviewRow({
    ...review,
    subject_count: mappedSubjects.length,
    decision_count: mappedSubjects.length - pending,
    pending_count: pending,
  });
  const auditor = access.readOnly;
  return {
    review: current,
    subjects: mappedSubjects,
    events: events.map((event) => ({
      ...event,
      audit_link: auditLink(String(event.event_id ?? '')),
    })),
    completion: completion ? {
      ...completion,
      summary: objectJson(completion.summary_json),
      audit_link: auditLink(String(completion.event_id ?? '')),
    } : null,
    pending_count: pending,
    can: {
      snapshot: !auditor && access.admin && ['draft', 'in_review'].includes(String(review.status)),
      decide: !auditor && ctx.actor.id === review.supervisor_id
        && ['draft', 'in_review'].includes(String(review.status)) && pending > 0,
      complete: !auditor && ctx.actor.id === review.supervisor_id
        && ['draft', 'in_review'].includes(String(review.status)) && pending === 0,
      cancel: !auditor && (access.admin || ctx.actor.id === review.supervisor_id)
        && !['completed', 'cancelled'].includes(String(review.status)),
    },
    auditor: {
      read_only: auditor,
      log_from: access.grant?.log_from ?? null,
      log_to: access.grant?.log_to ?? null,
    },
  };
}

async function grantList(ctx: Context) {
  const access = await readContext(ctx);
  const grantRows = await rows<Row>(statement(ctx, `SELECT g.*, u.name AS user_name,
    granter.name AS granted_by_name, r.revoked_at, r.reason AS revoke_reason
    FROM governance_auditor_grants g
    JOIN users u ON u.id = g.user_id
    JOIN users granter ON granter.id = g.granted_by
    LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
    WHERE (? IS NULL OR g.granted_at >= ?)
    AND (? IS NULL OR g.granted_at <= ?)
    ORDER BY g.granted_at DESC,g.id DESC LIMIT 101`,
  access.logFrom, access.logFrom, access.logTo, access.logTo));
  const now = new Date().toISOString();
  const latestByUser = new Map<string, string>();
  for (const grant of grantRows) {
    const userId = String(grant.user_id);
    if (!latestByUser.has(userId)) latestByUser.set(userId, String(grant.id));
  }
  return {
    grants: grantRows.slice(0, 100).map((grant) => {
      const typed = grant as unknown as AuditorGrant;
      return {
        ...publicGrant(typed),
        user_name: grant.user_name,
        granted_by_name: grant.granted_by_name,
        active: latestByUser.get(String(grant.user_id)) === String(grant.id)
          && !grant.revoked_at && typed.granted_at <= now && typed.expires_at > now,
      };
    }),
    truncated: grantRows.length > 100,
    auditor: {
      read_only: access.readOnly,
      log_from: access.logFrom,
      log_to: access.logTo,
    },
  };
}

async function grantAuditor(ctx: Context) {
  await adminWriteContext(ctx);
  const body = await jsonInput(ctx.request, [
    'userId', 'user_id', 'expiresAt', 'expires_at', 'logFrom', 'log_from',
    'logTo', 'log_to', 'reason',
  ]);
  const user = pick(body, ['userId', 'user_id']);
  if (!user.present) invalid('監査対象の利用者を指定してください。');
  const userId = field(user.value, '監査対象', 80);
  const now = new Date();
  const expiresAt = optionalTimestamp(body, ['expiresAt', 'expires_at'], '有効期限',
    iso(now.getTime() + 365 * DAY_MS));
  const logFrom = optionalTimestamp(body, ['logFrom', 'log_from'], 'ログ開始', MIN_TIME);
  const logTo = optionalTimestamp(body, ['logTo', 'log_to'], 'ログ終了', MAX_TIME);
  const reason = field(body.reason ?? '段階5の監査権限', '理由', 500, 0) || '段階5の監査権限';
  if (expiresAt <= now.toISOString()) invalid('有効期限は現在より後にしてください。');
  if (logFrom >= logTo) invalid('ログ範囲の終了は開始より後にしてください。');
  const target = await statement(ctx, `SELECT id,active FROM users WHERE id = ?`, userId)
    .first<Row>();
  if (!target) invalid('監査対象の利用者を確認してください。');
  if (Number(target.active) !== 1) invalid('有効な利用者にのみ監査権限を付与できます。');
  const input = [userId, expiresAt, logFrom, logTo, reason];
  const prior = await replayed(ctx, 'governance.auditor.grant', input);
  if (prior) return json(await grantRead(ctx, prior.targetId));
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'governance.auditor.grant',
    target: id,
    input,
    gate: `SELECT 1 FROM users viewer JOIN users target ON target.id = ? AND target.active = 1
      WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1`,
    gateArgs: [userId, ctx.actor.id],
    detail: `json_object('grantId',?,'userId',?,'expiresAt',?,'logFrom',?,'logTo',?${reasonRecorded(reason)})`,
    detailArgs: [id, userId, expiresAt, logFrom, logTo],
    write: (event, at) => [statement(ctx, `INSERT INTO governance_auditor_grants
      (id,user_id,granted_by,granted_at,expires_at,log_from,log_to,reason,event_id,created_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    id, userId, ctx.actor.id, at, expiresAt, logFrom, logTo, reason, event, at, event)],
  });
  return json(await grantRead(ctx, result.targetId), result.replay ? 200 : 201);
}

async function grantRead(ctx: Context, id: string) {
  const row = await statement(ctx, `SELECT g.*, u.name AS user_name, granter.name AS granted_by_name,
    r.revoked_at, r.reason AS revoke_reason
    FROM governance_auditor_grants g
    JOIN users u ON u.id = g.user_id
    JOIN users granter ON granter.id = g.granted_by
    LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
    WHERE g.id = ?`, id).first<Row>();
  if (!row) missing();
  const typed = row as unknown as AuditorGrant;
  const targetGrant = await auditorGrantFor(ctx.db, typed.user_id);
  const status = await auditorStatus(ctx);
  return {
    grant: {
      ...publicGrant(typed),
      user_name: row.user_name,
      granted_by_name: row.granted_by_name,
      active: targetGrant?.id === typed.id,
    },
    auditor: status,
  };
}

async function revokeAuditor(ctx: Context, userId: string) {
  await adminWriteContext(ctx);
  const body = await jsonInput(ctx.request, ['reason']);
  const reason = field(body.reason ?? '監査権限の取消', '理由', 500, 0) || '監査権限の取消';
  const grant = await statement(ctx, `SELECT g.*, r.revoked_at
    FROM governance_auditor_grants g
    LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
    WHERE g.user_id = ? ORDER BY g.granted_at DESC,g.id DESC LIMIT 1`, userId)
    .first<Row>();
  if (!grant) missing();
  if (grant.revoked_at) {
    throw new HttpError(409, 'AUDITOR_ALREADY_REVOKED', 'この監査権限はすでに取り消されています。');
  }
  const grantId = String(grant.id);
  const input = [grantId, reason];
  const prior = await replayed(ctx, 'governance.auditor.revoke', input);
  if (prior) return json({ ...prior, revoked: true, grant_id: grantId });
  const revocationId = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'governance.auditor.revoke',
    target: grantId,
    input,
    gate: `SELECT 1 FROM users viewer
      JOIN governance_auditor_grants g ON g.id = ? AND g.user_id = ?
      WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
      AND NOT EXISTS (SELECT 1 FROM governance_auditor_revocations r WHERE r.grant_id = g.id)`,
    gateArgs: [grantId, userId, ctx.actor.id],
    detail: `json_object('grantId',?,'userId',?${reasonRecorded(reason)})`,
    detailArgs: [grantId, userId],
    write: (event, at) => [statement(ctx, `INSERT INTO governance_auditor_revocations
      (id,grant_id,user_id,revoked_by,revoked_at,reason,event_id,created_at)
      SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
    revocationId, grantId, userId, ctx.actor.id, at, reason, event, at, event)],
  });
  const stored = await statement(ctx, `SELECT event_id FROM governance_auditor_revocations
    WHERE id = ?`, revocationId).first<Row>();
  return json({
    ...result, revoked: true, grant_id: grantId, user_id: userId,
    event_id: stored?.event_id ?? null,
    audit_link: auditLink(stored?.event_id ? String(stored.event_id) : null),
  });
}

async function reviewList(ctx: Context, url: URL) {
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  const admin = ctx.actor.role === 'admin';
  const participant = !admin && !grant;
  if (participant && ctx.actor.role === 'requester') forbidden();
  const access: GovernanceReadContext = {
    grant,
    admin,
    readOnly: Boolean(grant),
    logFrom: grant?.log_from ?? null,
    logTo: grant?.log_to ?? null,
  };
  const statusValue = url.searchParams.get('status');
  const status = statusValue === null || statusValue === '' ? null : choice(statusValue, reviewStatuses);
  const query = field(url.searchParams.get('q') ?? '', '検索語', 80, 0);
  const fromValue = url.searchParams.get('from');
  const toValue = url.searchParams.get('to');
  const requested = auditorLogWindow(grant, fromValue, toValue);
  const args: Value[] = [status, status, requested.from, requested.to, query, query];
  const participantFilter = participant
    ? ' AND (r.supervisor_id = ? OR r.created_by = ?)' : '';
  if (participant) args.push(ctx.actor.id, ctx.actor.id);
  const found = await rows<Row>(statement(ctx, `SELECT r.*, creator.name AS created_by_name,
    supervisor.name AS supervisor_name,
    (SELECT count(*) FROM governance_review_subjects s WHERE s.review_id = r.id) AS subject_count,
    (SELECT count(*) FROM governance_review_decisions d WHERE d.review_id = r.id) AS decision_count,
    (SELECT count(*) FROM governance_review_subjects s WHERE s.review_id = r.id
      AND NOT EXISTS (SELECT 1 FROM governance_review_decisions d WHERE d.subject_id = s.id)) AS pending_count
    FROM governance_reviews r
    JOIN users creator ON creator.id = r.created_by
    JOIN users supervisor ON supervisor.id = r.supervisor_id
    WHERE (? IS NULL OR r.status = ?)
    AND r.period_to >= ? AND r.period_from <= ?
    AND (? = '' OR instr(lower(r.title),lower(?)) > 0)${participantFilter}
    ORDER BY r.created_at DESC,r.id DESC LIMIT 101`,
  ...args));
  await recordRead(ctx, access, 'governance.review.list', 'governance_review', null,
    requested.from, requested.to, { status, filtered: query !== '', count: found.length });
  return json({
    reviews: found.slice(0, 100).map(reviewRow),
    truncated: found.length > 100,
    can_create: !access.readOnly && access.admin,
    auditor: {
      read_only: access.readOnly,
      log_from: access.logFrom,
      log_to: access.logTo,
    },
  });
}

async function reviewCreate(ctx: Context) {
  await adminWriteContext(ctx);
  const body = await jsonInput(ctx.request, ['title', 'periodFrom', 'period_from',
    'periodTo', 'period_to', 'supervisorId', 'supervisor_id']);
  const title = field(body.title, '棚卸し名', 120);
  const fromField = pick(body, ['periodFrom', 'period_from']);
  const toField = pick(body, ['periodTo', 'period_to']);
  if (!fromField.present || !toField.present) invalid('対象期間を指定してください。');
  const periodFrom = timestamp(fromField.value, '対象期間の開始');
  const periodTo = timestamp(toField.value, '対象期間の終了');
  if (periodFrom >= periodTo) invalid('対象期間の終了は開始より後にしてください。');
  const supervisorField = pick(body, ['supervisorId', 'supervisor_id']);
  if (!supervisorField.present) invalid('独立した監督者を指定してください。');
  const supervisorId = field(supervisorField.value, '監督者', 80);
  const supervisor = await statement(ctx, `SELECT id,role,active FROM users WHERE id = ?`, supervisorId)
    .first<Row>();
  if (!supervisor || Number(supervisor.active) !== 1
    || !['agent', 'admin'].includes(String(supervisor.role))) {
    invalid('監督者は有効なエージェントまたは管理者から指定してください。');
  }
  const input = [title, periodFrom, periodTo, supervisorId];
  const prior = await replayed(ctx, 'governance.review.create', input);
  if (prior) return json(await reviewDetail(ctx, prior.targetId));
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'governance.review.create',
    target: id,
    input,
    gate: `SELECT 1 FROM users viewer JOIN users supervisor ON supervisor.id = ?
      WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
      AND supervisor.active = 1 AND supervisor.role IN ('agent','admin')`,
    gateArgs: [supervisorId, ctx.actor.id],
    detail: `json_object('reviewId',?,'periodFrom',?,'periodTo',?,'supervisorId',?)`,
    detailArgs: [id, periodFrom, periodTo, supervisorId],
    write: (event, at) => [
      statement(ctx, `INSERT INTO governance_reviews
        (id,title,period_from,period_to,status,created_by,supervisor_id,created_event_id,
         completed_by,completed_event_id,completed_at,version,created_at,updated_at)
        SELECT ?,?,?,?,'draft',?,?,?,NULL,NULL,NULL,1,?,? WHERE ${committed}`,
      id, title, periodFrom, periodTo, ctx.actor.id, supervisorId, event, at, at, event),
      statement(ctx, `INSERT INTO governance_review_events
        (id,review_id,kind,from_status,to_status,actor_id,reason,event_id,occurred_at)
        SELECT ?,?,'create',NULL,'draft',?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, ctx.actor.id, '棚卸しを作成', event, at, event),
    ],
  });
  return json(await reviewDetail(ctx, result.targetId), result.replay ? 200 : 201);
}

interface SnapshotPerson {
  profile: Row;
  assignment: Row;
  permissions: Row;
}

async function snapshotPeople(ctx: Context, userIds: string[]): Promise<Map<string, SnapshotPerson>> {
  if (!userIds.length) return new Map();
  const placeholders = userIds.map(() => '?').join(',');
  const [users, groups, directReports, heads, owners, grants] = await Promise.all([
    rows<Row>(statement(ctx, `SELECT id,name,email,department,job_title,role,active,manager_id,
      language,version,updated_at FROM users WHERE id IN (${placeholders})
      AND id <> 'system-scheduler' ORDER BY id`, ...userIds)),
    rows<Row>(statement(ctx, `SELECT m.user_id,g.id,g.name,g.active
      FROM memberships m JOIN support_groups g ON g.id = m.group_id
      WHERE m.user_id IN (${placeholders}) ORDER BY m.user_id,g.name,g.id`, ...userIds)),
    rows<Row>(statement(ctx, `SELECT manager_id,id,name FROM users
      WHERE manager_id IN (${placeholders}) AND active = 1 ORDER BY manager_id,name,id`, ...userIds)),
    rows<Row>(statement(ctx, `SELECT head_user_id,id,title FROM departments
      WHERE head_user_id IN (${placeholders}) ORDER BY head_user_id,title,id`, ...userIds)),
    rows<Row>(statement(ctx, `SELECT approver_id,count(*) AS count FROM catalog_owners
      WHERE approver_id IN (${placeholders}) GROUP BY approver_id`, ...userIds)),
    rows<Row>(statement(ctx, `SELECT g.id,g.user_id,g.granted_at,g.expires_at,g.log_from,g.log_to,
      r.revoked_at FROM governance_auditor_grants g
      LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
      WHERE g.user_id IN (${placeholders})
      ORDER BY g.user_id,g.granted_at DESC,g.id DESC`, ...userIds)),
  ]);
  const groupsByUser = new Map<string, Row[]>();
  for (const group of groups) {
    const id = String(group.user_id);
    const list = groupsByUser.get(id) ?? [];
    list.push({ id: group.id, name: group.name, active: Number(group.active) === 1 });
    groupsByUser.set(id, list);
  }
  const reportsByManager = new Map<string, Row[]>();
  for (const report of directReports) {
    const id = String(report.manager_id);
    const list = reportsByManager.get(id) ?? [];
    list.push({ id: report.id, name: report.name });
    reportsByManager.set(id, list);
  }
  const headsByUser = new Map<string, Row[]>();
  for (const head of heads) {
    const id = String(head.head_user_id);
    const list = headsByUser.get(id) ?? [];
    list.push({ id: head.id, title: head.title });
    headsByUser.set(id, list);
  }
  const ownersByUser = new Map<string, number>();
  for (const owner of owners) ownersByUser.set(String(owner.approver_id), Number(owner.count ?? 0));
  const now = new Date().toISOString();
  const latestGrant = new Map<string, Row>();
  for (const grant of grants) {
    const id = String(grant.user_id);
    if (!latestGrant.has(id)) latestGrant.set(id, grant);
  }
  const nowMs = Date.parse(now);
  const result = new Map<string, SnapshotPerson>();
  for (const user of users) {
    const id = String(user.id);
    const grant = latestGrant.get(id);
    const activeGrant = grant && !grant.revoked_at
      && String(grant.granted_at) <= now && Date.parse(String(grant.expires_at)) > nowMs
      ? grant : null;
    const assignment = {
      manager_id: user.manager_id ?? null,
      groups: groupsByUser.get(id) ?? [],
      direct_reports: reportsByManager.get(id) ?? [],
      department_heads: headsByUser.get(id) ?? [],
      owned_catalog_items: ownersByUser.get(id) ?? 0,
    };
    const permissions = {
      base_role: user.role,
      active: Number(user.active) === 1,
      can_request: Number(user.active) === 1,
      can_approve: Number(user.active) === 1 && ['agent', 'admin'].includes(String(user.role)),
      can_administer: Number(user.active) === 1 && String(user.role) === 'admin',
      read_only: Boolean(activeGrant),
      auditor: activeGrant ? {
        grant_id: activeGrant.id,
        granted_at: activeGrant.granted_at,
        expires_at: activeGrant.expires_at,
        log_from: activeGrant.log_from,
        log_to: activeGrant.log_to,
      } : null,
    };
    result.set(id, {
      profile: {
        id: user.id,
        name: user.name,
        email: user.email,
        department: user.department,
        job_title: user.job_title,
        role: user.role,
        active: Number(user.active) === 1,
        manager_id: user.manager_id ?? null,
        language: user.language,
        version: user.version,
        updated_at: user.updated_at,
      },
      assignment,
      permissions,
    });
  }
  return result;
}

async function reviewSnapshot(ctx: Context, id: string) {
  await adminWriteContext(ctx);
  const body = await jsonInput(ctx.request, ['userIds', 'user_ids', 'reason', 'version']);
  const review = await reviewBase(ctx, id);
  if (!review) missing();
  if (!['draft', 'in_review'].includes(String(review.status))) {
    throw new HttpError(409, 'REVIEW_STATE', '完了・取消済みの棚卸しは更新できません。');
  }
  const version = body.version === undefined ? null : integer(body.version, 1, 2_147_483_647);
  if (version !== null && Number(review.version) !== version) {
    throw new HttpError(409, 'CONFLICT', '棚卸しが更新されています。最新の状態を確認してください。');
  }
  const requested = pick(body, ['userIds', 'user_ids']);
  let targetIds: string[];
  if (requested.present) {
    if (!Array.isArray(requested.value) || requested.value.length > 200) {
      invalid('対象者は200件以内の配列で指定してください。');
    }
    targetIds = [...new Set(requested.value.map((item) => field(item, '対象者', 80)))];
  } else {
    targetIds = (await rows<Row>(statement(ctx, `SELECT id FROM users WHERE active = 1
      ORDER BY id LIMIT 201`))).map((row) => String(row.id));
    if (targetIds.length > 200) invalid('対象者が200件を超える場合は対象者を指定してください。');
  }
  if (!targetIds.length) invalid('対象者を1名以上指定してください。');
  if (targetIds.includes(String(review.supervisor_id))) {
    invalid('監督者本人は棚卸し対象にできません。');
  }
  const existing = await rows<Row>(statement(ctx,
    `SELECT user_id FROM governance_review_subjects WHERE review_id = ?`, id));
  const known = new Set(existing.map((row) => String(row.user_id)));
  const added = targetIds.filter((userId) => !known.has(userId));
  if (!added.length) {
    const detail = await reviewDetail(ctx, id);
    return json({ ...detail, changed: false });
  }
  const snapshots = await snapshotPeople(ctx, added);
  if (snapshots.size !== added.length) invalid('対象者を確認してください。');
  const reason = field(body.reason ?? '担当・権限スナップショット', '理由', 500, 0)
    || '担当・権限スナップショット';
  const input = [id, [...added].sort(), reason];
  const prior = await replayed(ctx, 'governance.review.snapshot', input);
  if (prior) return json({ ...(await reviewDetail(ctx, id)), changed: true, replay: true });
  const nextStatus = review.status === 'draft' ? 'in_review' : String(review.status);
  const prepared: Array<{
    userId: string; snapshot: Row; assignment: Row; permissions: Row;
    role: string; active: number; hash: string;
  }> = [];
  for (const userId of [...added].sort()) {
    const person = snapshots.get(userId)!;
    const snapshot = {
      profile: person.profile,
      assignment: person.assignment,
      permissions: person.permissions,
      captured_at: new Date().toISOString(),
    };
    prepared.push({
      userId, snapshot, assignment: person.assignment, permissions: person.permissions,
      role: String(person.profile.role), active: person.profile.active ? 1 : 0,
      hash: await digestJson(snapshot),
    });
  }
  const result = await commit(ctx, {
    action: 'governance.review.snapshot',
    target: id,
    input,
    gate: `SELECT 1 FROM governance_reviews r JOIN users viewer ON viewer.id = ?
      WHERE r.id = ? AND viewer.role = 'admin' AND viewer.active = 1
      AND r.status IN ('draft','in_review')`,
    gateArgs: [ctx.actor.id, id],
    detail: `json_object('reviewId',?,'added',?${reasonRecorded(reason)})`,
    detailArgs: [id, added.length],
    write: (event, at) => {
      const writes: D1PreparedStatement[] = [];
      for (const entry of prepared) {
        writes.push(statement(ctx, `INSERT INTO governance_review_subjects
          (id,review_id,user_id,role,active,snapshot_json,assignment_json,permissions_json,
           snapshot_hash,event_id,created_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
        crypto.randomUUID(), id, entry.userId, entry.role, entry.active,
        JSON.stringify(entry.snapshot), JSON.stringify(entry.assignment),
        JSON.stringify(entry.permissions), entry.hash, event, at, event));
      }
      writes.push(statement(ctx, `UPDATE governance_reviews SET status = ?,version = version + 1,
        updated_at = ? WHERE id = ? AND ${committed}`, nextStatus, at, id, event));
      writes.push(statement(ctx, `INSERT INTO governance_review_events
        (id,review_id,kind,from_status,to_status,actor_id,reason,event_id,occurred_at)
        SELECT ?,?,'snapshot',?,?,?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, String(review.status), nextStatus, ctx.actor.id, reason, event, at, event));
      return writes;
    },
  });
  return json({ ...(await reviewDetail(ctx, id)), changed: true, ...result });
}

async function reviewDecision(ctx: Context, id: string) {
  const { review, grant } = await reviewVisible(ctx, id);
  const body = await jsonInput(ctx.request, ['subjectId', 'subject_id', 'decision', 'reason', 'version']);
  if (grant) forbidden();
  if (ctx.actor.id !== review.supervisor_id) {
    throw new HttpError(403, 'REVIEW_SUPERVISOR_REQUIRED',
      '棚卸しの判断は、対象者から独立した担当監督者だけが実行できます。');
  }
  if (!['draft', 'in_review'].includes(String(review.status))) {
    throw new HttpError(409, 'REVIEW_STATE', '完了・取消済みの棚卸しは判断できません。');
  }
  const subjectField = pick(body, ['subjectId', 'subject_id']);
  if (!subjectField.present) invalid('対象者を指定してください。');
  const subjectId = field(subjectField.value, '対象者', 80);
  const decision = choice(body.decision, decisions);
  const reason = field(body.reason ?? '', '理由', 500, 0);
  if (decision !== 'retain' && reason === '') invalid('取消・継続確認には理由を入力してください。');
  const subject = await statement(ctx, `SELECT s.*, d.id AS decision_id
    FROM governance_review_subjects s
    LEFT JOIN governance_review_decisions d ON d.subject_id = s.id
    WHERE s.id = ? AND s.review_id = ?`, subjectId, id).first<Row>();
  if (!subject) missing();
  if (subject.decision_id) throw new HttpError(409, 'REVIEW_SUBJECT_DECIDED', 'この対象者は判断済みです。');
  if (String(subject.user_id) === ctx.actor.id) {
    throw new HttpError(403, 'SELF_REVIEW_FORBIDDEN', '本人は自分の棚卸しを判断できません。');
  }
  const version = body.version === undefined ? null : integer(body.version, 1, 2_147_483_647);
  if (version !== null && Number(review.version) !== version) {
    throw new HttpError(409, 'CONFLICT', '棚卸しが更新されています。最新の状態を確認してください。');
  }
  const input = [id, subjectId, decision, reason, version];
  const prior = await replayed(ctx, 'governance.review.decision', input);
  if (prior) return json({ ...(await reviewDetail(ctx, id)), replay: true });
  const nextStatus = review.status === 'draft' ? 'in_review' : String(review.status);
  const result = await commit(ctx, {
    action: 'governance.review.decision',
    target: id,
    input,
    gate: `SELECT 1 FROM governance_reviews r
      JOIN governance_review_subjects s ON s.id = ? AND s.review_id = r.id
      JOIN users viewer ON viewer.id = ? AND viewer.active = 1
      WHERE r.id = ? AND r.supervisor_id = viewer.id
      AND r.status IN ('draft','in_review') AND s.user_id != viewer.id
      AND NOT EXISTS (SELECT 1 FROM governance_review_decisions d WHERE d.subject_id = s.id)`,
    gateArgs: [subjectId, ctx.actor.id, id],
    detail: `json_object('reviewId',?,'subjectId',?,'decision',?${reasonRecorded(reason)})`,
    detailArgs: [id, subjectId, decision],
    write: (event, at) => [
      statement(ctx, `INSERT INTO governance_review_decisions
        (id,review_id,subject_id,reviewer_id,decision,reason,event_id,decided_at)
        SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, subjectId, ctx.actor.id, decision, reason, event, at, event),
      statement(ctx, `UPDATE governance_reviews SET status = ?,version = version + 1,
        updated_at = ? WHERE id = ? AND ${committed}`, nextStatus, at, id, event),
      statement(ctx, `INSERT INTO governance_review_events
        (id,review_id,kind,from_status,to_status,actor_id,reason,event_id,occurred_at)
        SELECT ?,?,'decision',?,?,?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, String(review.status), nextStatus, ctx.actor.id, reason, event, at, event),
    ],
  });
  return json({ ...(await reviewDetail(ctx, id)), ...result }, result.replay ? 200 : 201);
}

async function reviewComplete(ctx: Context, id: string) {
  const { review, grant } = await reviewVisible(ctx, id);
  const body = await jsonInput(ctx.request, ['version', 'reason']);
  if (grant) forbidden();
  if (ctx.actor.id !== review.supervisor_id) {
    throw new HttpError(403, 'REVIEW_SUPERVISOR_REQUIRED',
      '棚卸しの完了は、対象者から独立した担当監督者だけが実行できます。');
  }
  if (!['draft', 'in_review'].includes(String(review.status))) {
    throw new HttpError(409, 'REVIEW_STATE', '完了・取消済みの棚卸しは完了できません。');
  }
  const version = body.version === undefined ? null : integer(body.version, 1, 2_147_483_647);
  if (version !== null && Number(review.version) !== version) {
    throw new HttpError(409, 'CONFLICT', '棚卸しが更新されています。最新の状態を確認してください。');
  }
  const [subjects, decisionRows] = await Promise.all([
    rows<Row>(statement(ctx, `SELECT s.*, u.name FROM governance_review_subjects s
      JOIN users u ON u.id = s.user_id WHERE s.review_id = ? ORDER BY s.user_id`, id)),
    rows<Row>(statement(ctx, `SELECT d.*, s.user_id FROM governance_review_decisions d
      JOIN governance_review_subjects s ON s.id = d.subject_id
      WHERE d.review_id = ? ORDER BY d.decided_at,d.id`, id)),
  ]);
  if (!subjects.length) throw new HttpError(409, 'REVIEW_EMPTY', '対象者スナップショットがありません。');
  const decided = new Set(decisionRows.map((row) => String(row.subject_id)));
  const pending = subjects.filter((subject) => !decided.has(String(subject.id)));
  if (pending.length) {
    throw new HttpError(409, 'REVIEW_PENDING',
      `未判断の対象者が ${pending.length} 名残っています。全員の判断後に完了してください。`);
  }
  if (decisionRows.some((row) => String(row.user_id) === String(row.reviewer_id))) {
    throw new HttpError(409, 'SELF_REVIEW_FORBIDDEN', '本人による判断が含まれているため完了できません。');
  }
  const byDecision = { retain: 0, revoke: 0, follow_up: 0 };
  for (const row of decisionRows) byDecision[row.decision as ReviewDecision] += 1;
  const audited = subjects.filter((subject) =>
    Boolean(objectJson(subject.permissions_json).auditor)).length;
  const administrators = subjects.filter((subject) => String(subject.role) === 'admin').length;
  const inactive = subjects.filter((subject) => Number(subject.active) !== 1).length;
  const completedAt = new Date().toISOString();
  const summary = {
    review_id: id,
    period_from: review.period_from,
    period_to: review.period_to,
    supervisor_id: review.supervisor_id,
    subject_count: subjects.length,
    decision_count: decisionRows.length,
    pending_count: 0,
    decisions: byDecision,
    subjects_with_auditor_grant: audited,
    administrator_subjects: administrators,
    inactive_subjects: inactive,
    completed_at: completedAt,
  };
  const summaryHash = await digestJson(summary);
  const reason = field(body.reason ?? '全対象者の判断完了', '理由', 500, 0)
    || '全対象者の判断完了';
  const input = [id, version, summaryHash, reason];
  const prior = await replayed(ctx, 'governance.review.complete', input);
  if (prior) return json({ ...(await reviewDetail(ctx, id)), replay: true });
  const result = await commit(ctx, {
    action: 'governance.review.complete',
    target: id,
    input,
    gate: `SELECT 1 FROM governance_reviews r JOIN users viewer ON viewer.id = ?
      WHERE r.id = ? AND r.supervisor_id = viewer.id AND viewer.active = 1
      AND r.status IN ('draft','in_review')
      AND EXISTS (SELECT 1 FROM governance_review_subjects s WHERE s.review_id = r.id)
      AND NOT EXISTS (SELECT 1 FROM governance_review_subjects s WHERE s.review_id = r.id
        AND NOT EXISTS (SELECT 1 FROM governance_review_decisions d WHERE d.subject_id = s.id))`,
    gateArgs: [ctx.actor.id, id],
    detail: `json_object('reviewId',?,'subjectCount',?,'decisionCount',?,'summaryHash',?)`,
    detailArgs: [id, subjects.length, decisionRows.length, summaryHash],
    write: (event, at) => [
      statement(ctx, `INSERT INTO governance_review_completions
        (id,review_id,subject_count,decision_count,summary_json,summary_sha256,
         completed_by,event_id,completed_at)
        SELECT ?,?,?,?,?,?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, subjects.length, decisionRows.length,
      JSON.stringify(summary), summaryHash,
      ctx.actor.id, event, at, event),
      statement(ctx, `UPDATE governance_reviews SET status = 'completed',completed_by = ?,
        completed_event_id = ?,completed_at = ?,version = version + 1,updated_at = ?
        WHERE id = ? AND ${committed}`,
      ctx.actor.id, event, at, at, id, event),
      statement(ctx, `INSERT INTO governance_review_events
        (id,review_id,kind,from_status,to_status,actor_id,reason,event_id,occurred_at)
        SELECT ?,?,'complete',?,'completed',?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, String(review.status), ctx.actor.id, reason, event, at, event),
    ],
  });
  return json({ ...(await reviewDetail(ctx, id)), ...result });
}

async function reviewCancel(ctx: Context, id: string) {
  const { review, grant } = await reviewVisible(ctx, id);
  const body = await jsonInput(ctx.request, ['version', 'reason']);
  if (grant) forbidden();
  if (ctx.actor.id !== review.supervisor_id && ctx.actor.role !== 'admin') {
    throw new HttpError(403, 'REVIEW_SUPERVISOR_REQUIRED', '棚卸しの取消は監督者または管理者が実行します。');
  }
  if (['completed', 'cancelled'].includes(String(review.status))) {
    throw new HttpError(409, 'REVIEW_STATE', '完了・取消済みの棚卸しは取消できません。');
  }
  const version = body.version === undefined ? null : integer(body.version, 1, 2_147_483_647);
  if (version !== null && Number(review.version) !== version) {
    throw new HttpError(409, 'CONFLICT', '棚卸しが更新されています。最新の状態を確認してください。');
  }
  const reason = field(body.reason ?? '棚卸しを取消', '理由', 500);
  const input = [id, version, reason];
  const prior = await replayed(ctx, 'governance.review.cancel', input);
  if (prior) return json({ ...(await reviewDetail(ctx, id)), replay: true });
  const result = await commit(ctx, {
    action: 'governance.review.cancel',
    target: id,
    input,
    gate: `SELECT 1 FROM governance_reviews r JOIN users viewer ON viewer.id = ?
      WHERE r.id = ? AND viewer.active = 1 AND r.status IN ('draft','in_review')
      AND (viewer.role = 'admin' OR r.supervisor_id = viewer.id)`,
    gateArgs: [ctx.actor.id, id],
    detail: `json_object('reviewId',?${reasonRecorded(reason)})`,
    detailArgs: [id],
    write: (event, at) => [
      statement(ctx, `UPDATE governance_reviews SET status = 'cancelled',version = version + 1,
        updated_at = ? WHERE id = ? AND ${committed}`, at, id, event),
      statement(ctx, `INSERT INTO governance_review_events
        (id,review_id,kind,from_status,to_status,actor_id,reason,event_id,occurred_at)
        SELECT ?,?,'cancel',?,'cancelled',?,?,?,? WHERE ${committed}`,
      crypto.randomUUID(), id, String(review.status), ctx.actor.id, reason, event, at, event),
    ],
  });
  return json({ ...(await reviewDetail(ctx, id)), ...result });
}

async function retentionReport(ctx: Context) {
  const access = await readContext(ctx);
  const window = auditorLogWindow(access.grant);
  const policyRows = await rows<RetentionPolicyRow>(statement(ctx, `SELECT
    id,label,retention_days,disposition,tables_json,basis,legal_status
    FROM governance_retention_policies`));
  const byId = new Map(policyRows.map((row) => [row.id, row]));
  const now = new Date();

  const latest = await statement(ctx, `SELECT occurred_at,detail FROM operations
    WHERE action='retention.run' AND occurred_at <= ?
    ORDER BY occurred_at DESC,event_id DESC LIMIT 1`, now.toISOString())
    .first<{ occurred_at: string; detail: string }>();
  let latestDetail: Row = {};
  if (latest) {
    try {
      const parsed = JSON.parse(latest.detail);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) latestDetail = parsed;
    } catch { /* unreadable detail is treated as uncounted */ }
  }
  const latestVisible = Boolean(latest) && (!access.grant || (
    latest !== null && latest.occurred_at >= window.from && latest.occurred_at <= window.to));
  const tablesByKind = new Map<string, string[]>();
  for (const [table, entry] of Object.entries(TABLE_RETENTION)) {
    const list = tablesByKind.get(entry.kind) ?? [];
    list.push(table);
    tablesByKind.set(entry.kind, list);
  }

  const stateRow = await statement(ctx, `SELECT clock_blocked_at,last_deleted_at,last_failed_at,
    restore_pending FROM retention_state WHERE singleton=1`)
    .first<{ clock_blocked_at: string | null; last_deleted_at: string | null;
      last_failed_at: string | null; restore_pending: number }>();
  const deleteWindow = (at: string | null) => Boolean(at) && (!access.grant || (
    at !== null && at >= window.from && at <= window.to));
  const latestDelete = await statement(ctx, `SELECT correlation_id,occurred_at FROM operations
    WHERE action='retention.delete' AND occurred_at <= ?
    ORDER BY occurred_at DESC,event_id DESC LIMIT 1`, now.toISOString())
    .first<{ correlation_id: string; occurred_at: string }>();
  // A daily scan records its temporary deletion in retention.run itself.
  const latestTemporary = await statement(ctx, `SELECT correlation_id,occurred_at,
      json_extract(detail,'$.temporary.deleted') AS n FROM operations
    WHERE action='retention.run' AND occurred_at <= ?
      AND CASE WHEN json_valid(detail) THEN json_extract(detail,'$.temporary.deleted')>0 ELSE 0 END
    ORDER BY occurred_at DESC,event_id DESC LIMIT 1`, now.toISOString())
    .first<{ correlation_id: string; occurred_at: string; n: number }>();
  const sameRun = latestTemporary !== null && latestDelete !== null
    && latestTemporary.correlation_id === latestDelete.correlation_id;
  const temporaryOnly = latestTemporary !== null && !sameRun
    && (latestDelete === null || latestTemporary.occurred_at > latestDelete.occurred_at);
  const lastRun = temporaryOnly ? latestTemporary : latestDelete;
  const latestDeleteVisible = Boolean(lastRun) && deleteWindow(lastRun?.occurred_at ?? null);
  const deletedCounts: Record<string, number> = {};
  if (latestDeleteVisible && latestTemporary && (sameRun || temporaryOnly)) {
    deletedCounts.temporary = Number(latestTemporary.n);
  }
  if (latestDeleteVisible && latestDelete && !temporaryOnly) {
    const rowsDelete = await rows<{ detail: string }>(statement(ctx, `SELECT detail FROM operations
      WHERE action='retention.delete' AND correlation_id=? AND occurred_at <= ?`,
    latestDelete.correlation_id, now.toISOString()));
    for (const row of rowsDelete) {
      try {
        const parsed = JSON.parse(row.detail) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        for (const [key, value] of Object.entries(parsed)) {
          // erasedUserRows is the row-deletion breakdown of users already
          // counted in erasedUsers for the same run.
          if (key === 'files' || key === 'erasedUserRows') continue;
          const number = Number(value);
          if (Number.isFinite(number) && number > 0) {
            deletedCounts[key] = (deletedCounts[key] ?? 0) + number;
          }
        }
      } catch { /* unreadable detail is not counted */ }
    }
  }
  const lastFailedAt = stateRow?.last_failed_at ?? null;
  const lastFailedVisible = deleteWindow(lastFailedAt) ? lastFailedAt : null;
  const pendingFiles = await pendingRetentionFiles(ctx);
  const stateDeletedAt = stateRow?.last_deleted_at ?? null;
  const stateDeletedVisible = deleteWindow(stateDeletedAt)
    ? stateDeletedAt : null;
  const latestDeletedAt = latestDeleteVisible ? lastRun?.occurred_at ?? null : stateDeletedVisible;
  const latestDeletedCount = latestDeleteVisible
    ? Object.values(deletedCounts).reduce((sum, value) => sum + value, 0)
    : null;
  const deleteEnabled = ctx.company?.retention?.delete === true;
  const clockBlocked = Boolean(stateRow?.clock_blocked_at);
  // Temporary data is deleted by every daily scan, whatever the setting.
  const deletionMode: 'daily_temporary' | 'daily' | 'clock_blocked' = deleteEnabled
    ? (clockBlocked ? 'clock_blocked' : 'daily')
    : 'daily_temporary';

  const policies = RETENTION_KINDS.flatMap((kind: RetentionKind) => {
    const row = byId.get(kind);
    if (!row) return [];
    const effective = effectiveRetentionPolicy(row, ctx.company);
    const entry = latestVisible ? latestDetail[kind] : undefined;
    const countEntry = entry && typeof entry === 'object' && !Array.isArray(entry)
      ? entry as Row : null;
    const counted = countEntry ? Number(countEntry.counted ?? 0) : null;
    const runDeleted = countEntry ? Number(countEntry.deleted ?? 0) : null;
    let deleted: number | null = runDeleted;
    if (latestDeleteVisible) {
      const kindDeleted = kind === 'user'
        ? (deletedCounts.user ?? 0) + (deletedCounts.erasedUsers ?? 0)
        : deletedCounts[kind] ?? 0;
      deleted = kindDeleted;
    }
    return [{
      id: kind,
      kind,
      label: row.label,
      retention_days: effective.days,
      default_days: effective.defaultDays,
      default_retention_days: effective.defaultDays,
      company_days: effective.configuredDays,
      source: effective.source,
      is_company_setting: effective.source === 'company',
      disposition: row.disposition,
      basis: row.basis,
      legal_status: row.legal_status,
      cutoff: iso(now.getTime() - effective.days * DAY_MS),
      start_rule: START_RULES[kind],
      expired_count: counted,
      counted,
      deleted_count: deleted,
      last_counted_at: countEntry ? latest?.occurred_at ?? null : null,
      last_deleted_at: latestDeletedAt,
      automatic_deletion: deletionMode === 'daily' || kind === 'temporary',
      deletion_mode: deletionMode,
      eligible_for_disposition: counted,
      count: counted,
      table_names: (tablesByKind.get(kind) ?? []).slice().sort(),
      deletion_api: false,
      application_mutation: 'forbidden',
    }];
  });

  const guards = await rows<Row>(statement(ctx, `SELECT tbl_name AS table_name,name
    FROM sqlite_master WHERE type = 'trigger' AND (
      tbl_name IN ('operations','access_events','governance_access_events',
        'governance_auditor_grants','governance_auditor_revocations',
        'governance_reviews','governance_review_subjects','governance_review_decisions',
        'governance_review_events','governance_review_completions',
        'governance_restore_checks','restore_reports'))
    ORDER BY tbl_name,name`));
  const guardMap = new Map<string, string[]>();
  for (const guard of guards) {
    const table = String(guard.table_name);
    const list = guardMap.get(table) ?? [];
    list.push(String(guard.name));
    guardMap.set(table, list);
  }
  await recordRead(ctx, access, 'governance.retention.read', 'retention', null,
    window.from, window.to, { policies: policies.length });
  return {
    policies,
    guards: [...guardMap.entries()].map(([table, names]) => ({
      table,
      triggers: names,
      update_blocked: names.some((name) => /update/i.test(name)),
      delete_blocked: names.some((name) => /delete/i.test(name)),
    })),
    window: {
      from: window.from,
      to: window.to,
      bounded: window.bounded,
    },
    latest_counted_at: latestVisible ? latest?.occurred_at ?? null : null,
    latest_deleted_at: latestDeletedAt,
    latest_deleted_count: latestDeletedCount,
    last_failed_at: lastFailedVisible,
    pending_files: pendingFiles,
    deletion_mode: deletionMode,
    clock_blocked: clockBlocked,
    restore_pending: Number(stateRow?.restore_pending ?? 0) === 1,
    clock_skipped: latestVisible && latestDetail.clockSkipped === true,
    company_retention: ctx.company?.retention ?? null,
    generated_at: now.toISOString(),
    auditor: {
      read_only: access.readOnly,
      log_from: access.logFrom,
      log_to: access.logTo,
    },
  };
}

async function tableNames(ctx: Context) {
  return (await rows<Row>(statement(ctx, `SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)))
    .map((row) => String(row.name))
    .filter((name) => !name.startsWith('_') && safeTableName(name));
}

async function tableCounts(ctx: Context, names: string[]) {
  const counts: Record<string, number> = {};
  if (!names.length) return counts;
  const result = await ctx.db.batch<Row>(names.map((name) =>
    statement(ctx, `SELECT count(*) AS n FROM ${quoteIdent(name)}`)));
  names.forEach((name, index) => {
    counts[name] = Number(result[index]?.results?.[0]?.n ?? 0);
  });
  return counts;
}

async function tableColumns(ctx: Context, name: string) {
  const result = await rows<Row>(statement(ctx, `PRAGMA table_info(${quoteIdent(name)})`));
  return result.map((row) => ({ name: String(row.name), pk: Number(row.pk ?? 0) }));
}

async function digestTable(ctx: Context, name: string) {
  const columns = await tableColumns(ctx, name);
  const names = columns.map((column) => column.name);
  const primary = columns.filter((column) => column.pk > 0)
    .sort((left, right) => left.pk - right.pk).map((column) => column.name);
  const order = primary.length ? primary.map(quoteIdent).join(', ') : 'rowid';
  let offset = 0;
  let count = 0;
  const chunks: string[] = [];
  for (;;) {
    const page = await rows<Row>(statement(ctx,
      `SELECT * FROM ${quoteIdent(name)} ORDER BY ${order} LIMIT ? OFFSET ?`, 500, offset));
    for (const row of page) {
      chunks.push(JSON.stringify(names.map((column) => row[column] ?? null)));
      chunks.push('\n');
    }
    count += page.length;
    if (page.length < 500) break;
    offset += page.length;
  }
  return { count, sha256: await sha256(chunks.join('')), columns: names };
}

async function groupedCounts(ctx: Context, table: string, column: string) {
  if (!safeTableName(table) || !safeTableName(column)) return [];
  return rows<Row>(statement(ctx, `SELECT ${quoteIdent(column)} AS value,count(*) AS count
    FROM ${quoteIdent(table)} GROUP BY ${quoteIdent(column)} ORDER BY ${quoteIdent(column)}`));
}

async function currentHistory(ctx: Context) {
  const names = await tableNames(ctx);
  const tableSet = new Set(names);
  const tables = await tableCounts(ctx, names);
  const digestNames = ['tickets', 'replies', 'catalog_requests', 'catalog_approvals',
    'operations', 'ticket_merges', 'assets'].filter((name) => tableSet.has(name));
  const digests: Record<string, string> = {};
  for (const name of digestNames) digests[name] = (await digestTable(ctx, name)).sha256;
  const history: Row = {};
  history.tickets = { count: tables.tickets ?? 0 };
  if (tableSet.has('tickets')) {
    history.tickets = {
      ...history.tickets as Row,
      by_status: await groupedCounts(ctx, 'tickets', 'status'),
      by_category: await groupedCounts(ctx, 'tickets', 'category'),
      by_group: await groupedCounts(ctx, 'tickets', 'group_id'),
      number_range: await statement(ctx, `SELECT min(number) AS first_number,
        max(number) AS last_number FROM tickets`).first<Row>(),
      digest: digests.tickets,
    };
  }
  history.replies = { count: tables.replies ?? 0 };
  if (tableSet.has('replies')) {
    history.replies = {
      ...history.replies as Row,
      by_visibility: await groupedCounts(ctx, 'replies', 'visibility'),
      digest: digests.replies,
    };
  }
  history.requests = { count: tables.catalog_requests ?? 0 };
  if (tableSet.has('catalog_requests')) {
    const linked = await statement(ctx, `SELECT count(*) AS count FROM catalog_requests
      WHERE ticket_id IS NOT NULL`).first<Row>();
    history.requests = {
      ...history.requests as Row,
      by_state: await groupedCounts(ctx, 'catalog_requests', 'state'),
      linked_tickets: Number(linked?.count ?? 0),
      digest: digests.catalog_requests,
    };
  }
  history.approvals = { count: tables.catalog_approvals ?? 0 };
  if (tableSet.has('catalog_approvals')) {
    const approvalRows = await rows<Row>(statement(ctx, `SELECT request_id,content_version,step,
      actor_id,decision,reason,event_id,decided_at FROM catalog_approvals
      ORDER BY request_id,content_version,step`));
    history.approvals = {
      ...history.approvals as Row,
      by_step: await groupedCounts(ctx, 'catalog_approvals', 'step'),
      by_decision: await groupedCounts(ctx, 'catalog_approvals', 'decision'),
      rows: approvalRows,
      rows_sha256: await digestJson(approvalRows),
      digest: digests.catalog_approvals,
    };
  }
  history.operations = { count: tables.operations ?? 0 };
  if (tableSet.has('operations')) {
    history.operations = {
      ...history.operations as Row,
      by_action: await rows<Row>(statement(ctx, `SELECT action,count(*) AS count
        FROM operations GROUP BY action ORDER BY action`)),
      digest: digests.operations,
    };
  }
  history.merges = { count: tables.ticket_merges ?? 0 };
  if (tableSet.has('ticket_merges')) history.merges = { ...history.merges as Row, digest: digests.ticket_merges };
  history.assets = { count: tables.assets ?? 0 };
  if (tableSet.has('assets')) {
    history.assets = {
      ...history.assets as Row,
      by_status: await groupedCounts(ctx, 'assets', 'status'),
      digest: digests.assets,
    };
  }
  history.digest = await digestJson(history);
  return { history, tables, digests };
}

async function currentAcl(ctx: Context) {
  const names = await tableNames(ctx);
  const set = new Set(names);
  const [users, groups, memberships, departments] = await Promise.all([
    set.has('users') ? rows<Row>(statement(ctx, `SELECT id,role,active,department,manager_id,
      authz_version FROM users ORDER BY id`)) : [],
    set.has('support_groups') ? rows<Row>(statement(ctx, `SELECT id,active,successor_id
      FROM support_groups ORDER BY id`)) : [],
    set.has('memberships') ? rows<Row>(statement(ctx, `SELECT user_id,group_id
      FROM memberships ORDER BY user_id,group_id`)) : [],
    set.has('departments') ? rows<Row>(statement(ctx, `SELECT id,title,parent_id,head_user_id
      FROM departments ORDER BY id`)) : [],
  ]);
  return { users, groups, memberships, departments };
}

function check(id: string, label: string, status: string, details?: unknown) {
  return { id, label, status, ...(details === undefined ? {} : { details }) };
}

async function reconcileRestore(ctx: Context, report: Row) {
  const parsedCounts = objectJson(report.counts_json);
  const parsedHistory = objectJson(report.history_json);
  const parsedAcl = objectJson(report.acl_json);
  const parsedAttachments = objectJson(report.attachments_json);
  const excluded = new Set(['restore_reports', 'governance_restore_checks']);
  const names = await tableNames(ctx);
  const counts = await tableCounts(ctx, names);
  const checks: Array<{ id: string; label: string; status: string; details?: unknown }> = [];
  checks.push(check('report.status', '復元レポートの状態',
    report.status === 'verified' ? 'pass' : 'fail',
    { status: report.status }));
  const countDiffs: Array<{ table: string; expected: unknown; actual: number | null }> = [];
  for (const [table, value] of Object.entries(parsedCounts)) {
    if (excluded.has(table) || !safeTableName(table)) continue;
    const expected = Number(value);
    const actual = counts[table] ?? null;
    if (!Number.isFinite(expected) || actual === null || expected !== actual) {
      countDiffs.push({ table, expected: value, actual });
    }
  }
  checks.push(check('database.tables', 'D1 のテーブル件数', countDiffs.length ? 'fail' : 'pass',
    countDiffs));
  const history = await currentHistory(ctx);
  const expectedHistoryDigest = typeof parsedHistory.digest === 'string' ? parsedHistory.digest : null;
  checks.push(check('database.history', 'チケット・申請・承認・操作履歴',
    expectedHistoryDigest ? (expectedHistoryDigest === history.history.digest ? 'pass' : 'fail') : 'unverifiable',
    {
      expected: expectedHistoryDigest,
      actual: history.history.digest,
      operations_count: (history.history.operations as Row | undefined)?.count ?? 0,
    }));
  const acl = await currentAcl(ctx);
  const aclDiffs: Row = {};
  for (const key of ['users', 'groups', 'memberships', 'departments'] as const) {
    if (!Array.isArray(parsedAcl[key])) continue;
    if (canonicalJson(parsedAcl[key]) !== canonicalJson(acl[key])) aclDiffs[key] = true;
  }
  checks.push(check('acl', '利用者・所属・閲覧範囲',
    Object.keys(aclDiffs).length ? 'fail' : 'pass', aclDiffs));
  const reportAttachments = objectJson(parsedAttachments.counts);
  const currentAttachments = await statement(ctx, `SELECT count(*) AS total,
    sum(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
    sum(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
    sum(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
    sum(CASE WHEN status = 'approved' THEN byte_size ELSE 0 END) AS approved_bytes
    FROM attachments`).first<Row>();
  const attachmentDiff: Row = {};
  for (const key of ['total', 'approved', 'pending', 'rejected', 'approved_bytes'] as const) {
    if (reportAttachments[key] === undefined) continue;
    if (Number(reportAttachments[key]) !== Number(currentAttachments?.[key] ?? 0)) {
      attachmentDiff[key] = { expected: reportAttachments[key], actual: Number(currentAttachments?.[key] ?? 0) };
    }
  }
  checks.push(check('attachments.metadata', '添付メタデータ件数',
    Object.keys(attachmentDiff).length ? 'fail' : 'pass', attachmentDiff));
  checks.push(check('attachments.bytes', '許可済み添付バイトの SHA-256',
    'unverifiable', {
      note: '復元時にR2のバイトを照合済み。このAPIはD1メタデータのみを再照合します。',
      restored_digest: parsedAttachments.approved_sha256_digest ?? null,
    }));
  const searchDigest = objectJson(report.search_json).digest;
  checks.push(check('search', '検索結果のダイジェスト',
    typeof searchDigest === 'string' ? 'unverifiable' : 'unverifiable',
    { note: '検索結果は復元CLIのレポートを正本とし、このAPIでは再実行しません。',
      expected: searchDigest ?? null }));
  const failed = checks.filter((item) => item.status === 'fail');
  return {
    report_id: report.id,
    backup_id: report.backup_id,
    label: report.label ?? null,
    generated_at: report.generated_at,
    restored_at: report.restored_at,
    target_path: report.target_path,
    status: failed.length ? 'mismatch' : 'match',
    checks,
    counts: {
      expected: parsedCounts,
      actual: counts,
      excluded: [...excluded],
    },
    history: {
      expected_digest: expectedHistoryDigest,
      actual_digest: history.history.digest,
    },
    generated_check_at: new Date().toISOString(),
  };
}

async function restoreReportRows(ctx: Context, access: GovernanceReadContext, limit = 20) {
  const window = auditorLogWindow(access.grant);
  return rows<Row>(statement(ctx, `SELECT * FROM restore_reports
    WHERE generated_at >= ? AND generated_at <= ?
    ORDER BY generated_at DESC,id DESC LIMIT ?`, window.from, window.to, limit));
}

async function restoreOverview(ctx: Context, url: URL) {
  const access = await readContext(ctx);
  const limitValue = url.searchParams.get('limit') ?? '20';
  if (!/^\d+$/.test(limitValue)) invalid('表示件数を確認してください。');
  const limit = Math.min(50, Math.max(1, Number(limitValue)));
  const reports = await restoreReportRows(ctx, access, limit);
  const latest = reports[0] ?? null;
  const reconciliation = latest ? await reconcileRestore(ctx, latest) : null;
  const checks = await rows<Row>(statement(ctx, `SELECT c.*, u.name AS checked_by_name
    FROM governance_restore_checks c JOIN users u ON u.id = c.checked_by
    ORDER BY c.checked_at DESC,c.id DESC LIMIT 20`));
  const window = auditorLogWindow(access.grant);
  await recordRead(ctx, access, 'governance.restore.read', 'restore',
    latest ? String(latest.id) : null, window.from, window.to, { reports: reports.length });
  return json({
    reports: reports.map((report) => ({
      id: report.id,
      backup_id: report.backup_id,
      label: report.label,
      status: report.status,
      generated_at: report.generated_at,
      restored_at: report.restored_at,
      target_path: report.target_path,
      manifest_sha256: report.manifest_sha256,
      payload_sha256: report.payload_sha256,
      summary: objectJson(report.summary_json),
      audit_link: '#governance?restore=' + encodeURIComponent(String(report.id)),
    })),
    latest: reconciliation,
    persisted_checks: checks.map((entry) => ({
      ...entry,
      checks: parseJson<unknown[]>(entry.checks_json, []),
      audit_link: auditLink(String(entry.event_id ?? '')),
    })),
    auditor: {
      read_only: access.readOnly,
      log_from: access.logFrom,
      log_to: access.logTo,
    },
  });
}

async function restoreVerify(ctx: Context) {
  await adminWriteContext(ctx);
  const body = await jsonInput(ctx.request, ['reportId', 'report_id']);
  const reportField = pick(body, ['reportId', 'report_id']);
  const meta = await statement(ctx, `SELECT * FROM restore_reports
    WHERE (? IS NULL OR id = ?) ORDER BY generated_at DESC,id DESC LIMIT 1`,
  reportField.present ? field(reportField.value, '復元レポート', 80) : null,
  reportField.present ? field(reportField.value, '復元レポート', 80) : null)
    .first<Row>();
  if (!meta) missing();
  const reconciliation = await reconcileRestore(ctx, meta);
  const checks = reconciliation.checks;
  const resultHash = await digestJson(checks);
  const input = [meta.id, resultHash];
  const prior = await replayed(ctx, 'governance.restore.verify', input);
  if (prior) return json({ ...prior, reconciliation, replay: true });
  const id = crypto.randomUUID();
  const result = await commit(ctx, {
    action: 'governance.restore.verify',
    target: String(meta.id),
    input,
    gate: `SELECT 1 FROM users viewer JOIN restore_reports r ON r.id = ?
      WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1`,
    gateArgs: [String(meta.id), ctx.actor.id],
    detail: `json_object('reportId',?,'status',?,'checkCount',?,'resultSha256',?)`,
    detailArgs: [String(meta.id), reconciliation.status, checks.length, resultHash],
    write: (event, at) => [statement(ctx, `INSERT INTO governance_restore_checks
      (id,report_id,checked_by,checked_at,status,checks_json,result_sha256,event_id,created_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE ${committed}`,
    id, String(meta.id), ctx.actor.id, at, reconciliation.status, JSON.stringify(checks),
    resultHash, event, at, event)],
  });
  const stored = await statement(ctx, `SELECT event_id FROM governance_restore_checks
    WHERE id = ?`, id).first<Row>();
  return json({
    ...result,
    check_id: id,
    event_id: stored?.event_id ?? null,
    reconciliation,
    audit_link: auditLink(stored?.event_id ? String(stored.event_id) : null),
  }, result.replay ? 200 : 201);
}

async function overview(ctx: Context) {
  const access = await readContext(ctx);
  const [reviews, grants, retention, restore] = await Promise.all([
    rows<Row>(statement(ctx, `SELECT r.*, creator.name AS created_by_name,
      supervisor.name AS supervisor_name,
      (SELECT count(*) FROM governance_review_subjects s WHERE s.review_id = r.id) AS subject_count,
      (SELECT count(*) FROM governance_review_decisions d WHERE d.review_id = r.id) AS decision_count,
      (SELECT count(*) FROM governance_review_subjects s WHERE s.review_id = r.id
        AND NOT EXISTS (SELECT 1 FROM governance_review_decisions d WHERE d.subject_id = s.id)) AS pending_count
      FROM governance_reviews r
      JOIN users creator ON creator.id = r.created_by
      JOIN users supervisor ON supervisor.id = r.supervisor_id
      WHERE r.period_to >= ? AND r.period_from <= ?
      ORDER BY r.created_at DESC,r.id DESC LIMIT 11`,
    access.grant?.log_from ?? MIN_TIME, access.grant?.log_to ?? MAX_TIME)),
    rows<Row>(statement(ctx, `SELECT g.*, u.name AS user_name,
      r.revoked_at FROM governance_auditor_grants g
      JOIN users u ON u.id = g.user_id
      LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
      WHERE g.granted_at >= ? AND g.granted_at <= ?
      ORDER BY g.granted_at DESC,g.id DESC LIMIT 11`,
    access.grant?.log_from ?? MIN_TIME, access.grant?.log_to ?? MAX_TIME)),
    statement(ctx, `SELECT count(*) AS n FROM governance_retention_policies`).first<Row>(),
    rows<Row>(statement(ctx, `SELECT id,status,generated_at,restored_at
      FROM restore_reports WHERE generated_at >= ? AND generated_at <= ?
      ORDER BY generated_at DESC,id DESC LIMIT 3`,
    access.grant?.log_from ?? MIN_TIME, access.grant?.log_to ?? MAX_TIME)),
  ]);
  const now = new Date().toISOString();
  const latestGrantByUser = new Map<string, string>();
  for (const grant of grants) {
    const userId = String(grant.user_id);
    if (!latestGrantByUser.has(userId)) latestGrantByUser.set(userId, String(grant.id));
  }
  await recordRead(ctx, access, 'governance.overview.read', 'governance', null,
    access.logFrom, access.logTo, { reviews: reviews.length });
  return json({
    auditor: {
      granted: Boolean(access.grant),
      read_only: access.readOnly,
      base_role: ctx.actor.role,
      log_from: access.logFrom,
      log_to: access.logTo,
    },
    reviews: reviews.slice(0, 10).map(reviewRow),
    grants: grants.slice(0, 10).map((grant) => ({
      ...publicGrant(grant as unknown as AuditorGrant),
      user_name: grant.user_name,
      active: latestGrantByUser.get(String(grant.user_id)) === String(grant.id)
        && !grant.revoked_at && String(grant.granted_at) <= now && String(grant.expires_at) > now,
    })),
    retention_policy_count: Number(retention?.n ?? 0),
    restore_reports: restore,
    can: {
      grant: !access.readOnly && access.admin,
      create_review: !access.readOnly && access.admin,
      verify_restore: !access.readOnly && access.admin,
    },
    generated_at: now,
  });
}

async function externalReturns(ctx: Context, url: URL) {
  if (!ctx.company) missing();
  const access = await readContext(ctx);
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length || keys.some(key => !['target', 'before'].includes(key))) {
    invalid('検索条件を確認してください。');
  }
  const target = url.searchParams.get('target') ?? '';
  if (!uuid.test(target)) invalid('対象IDを確認してください。');
  // Position of the last row already shown: its time and correlation ID.
  const before = url.searchParams.get('before');
  const position = before === null ? null
    : /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)_([a-f0-9-]{36})$/.exec(before);
  if (before !== null && !position) invalid('続きの位置を確認してください。');
  const window = auditorLogWindow(access.grant);
  // A service request is returned under its request ID, while staff mostly see
  // the ID of its ticket. Accept either, or a real return would look absent.
  const found = await rows<Row>(statement(ctx, `WITH hits AS (
      SELECT correlation_id,kind FROM surf_external_targets
      WHERE target_id=?1 OR target_id IN (SELECT id FROM catalog_requests WHERE ticket_id=?1)
    )
    SELECT occurred_at,kind,entry,operation,client_id,
      purpose,viewer_id,viewer_name,correlation_id
    FROM (
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', a.occurred_at, 'unixepoch') AS occurred_at,
        t.kind AS kind,'case' AS entry,a.operation AS operation,a.client_id AS client_id,
        a.purpose AS purpose,a.viewer_id AS viewer_id,u.name AS viewer_name,
        a.correlation_id AS correlation_id
      FROM hits t
      JOIN surf_case_reads a ON a.correlation_id=t.correlation_id
      LEFT JOIN users u ON u.id=a.viewer_id
      UNION ALL
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', a.occurred_at, 'unixepoch'),
        t.kind,'proposal',a.operation,a.client_id,a.purpose,NULL,NULL,a.correlation_id
      FROM hits t JOIN surf_proposal_access a ON a.correlation_id=t.correlation_id
      UNION ALL
      SELECT strftime('%Y-%m-%dT%H:%M:%fZ', a.occurred_at, 'unixepoch'),
        t.kind,'draft',a.operation,a.client_id,a.purpose,NULL,NULL,a.correlation_id
      FROM hits t JOIN surf_draft_access a ON a.correlation_id=t.correlation_id
    ) returns
    WHERE occurred_at >= ?2 AND occurred_at <= ?3
      AND (?4 IS NULL OR (occurred_at,correlation_id) < (?4,?5))
    ORDER BY occurred_at DESC,correlation_id DESC
    LIMIT 101`, target, window.from, window.to, position?.[1] ?? null, position?.[2] ?? null));
  const items = found.slice(0, 100).map((row) => ({
    occurred_at: row.occurred_at,
    kind: row.kind,
    entry: row.entry,
    operation: row.operation,
    client_id: row.client_id,
    purpose: row.purpose ?? null,
    viewer_id: row.viewer_id ?? null,
    viewer_name: row.viewer_name ?? null,
    correlation_id: row.correlation_id,
  }));
  await recordRead(ctx, access, 'governance.external-returns.read', 'external_return',
    target, window.from, window.to, { count: items.length, more: found.length > 100 });
  const last = found.length > 100 ? items[99] : null;
  return json({ items, more: last !== null,
    next: last ? `${last.occurred_at}_${last.correlation_id}` : null });
}

function stopConfigured(ctx: Context, kind: string, target: string) {
  if (kind === 'return') return Boolean(ctx.company);
  if (kind === 'case') return Boolean(ctx.company?.caseClients?.some((client) => client.grant.client === target));
  if (kind === 'summary') return Boolean(ctx.company?.clients?.some((client) => client.id === target));
  return (FLAT_EXTERNAL_STOP_KINDS as readonly string[]).includes(kind) && target === '';
}

function stopItem(row: Row | undefined, kind: string, target: string, configured: boolean) {
  return {
    kind,
    target,
    configured,
    stopped: Number(row?.stopped ?? 0) === 1,
    version: Number(row?.version ?? 0),
    changedAt: row?.created_at ?? null,
    changedBy: row?.actor_name ?? row?.actor_id ?? null,
  };
}

async function latestStopRows(ctx: Context, access: { logFrom: string | null; logTo: string | null }) {
  // One transaction, so the state and the history never disagree.
  const [current, changes] = await ctx.db.batch<Row>([
    statement(ctx, `SELECT s.version,s.kind,s.target,s.stopped,s.created_at,
        o.actor_id,u.name AS actor_name
      FROM external_stops s
      LEFT JOIN operations o ON o.event_id = s.event_id
      LEFT JOIN users u ON u.id = o.actor_id
      WHERE s.version = (SELECT max(x.version) FROM external_stops x
        WHERE x.kind = s.kind AND x.target = s.target)
      ORDER BY s.kind,s.target`),
    statement(ctx, `SELECT s.version,s.kind,s.target,s.stopped,s.created_at,
        o.actor_id,u.name AS actor_name
      FROM external_stops s
      LEFT JOIN operations o ON o.event_id = s.event_id
      LEFT JOIN users u ON u.id = o.actor_id
      WHERE (? IS NULL OR s.created_at >= ?) AND (? IS NULL OR s.created_at <= ?)
      ORDER BY s.version DESC LIMIT 50`,
    access.logFrom, access.logFrom, access.logTo, access.logTo),
  ]);
  const latest = current.results;
  const history = changes.results;
  // The current state stays readable. Who changed it and when follow the
  // auditor's log range.
  for (const row of latest) {
    const at = String(row.created_at);
    if ((access.logFrom !== null && at < access.logFrom) || (access.logTo !== null && at > access.logTo)) {
      row.created_at = row.actor_id = row.actor_name = null;
    }
  }
  return { latest, history };
}

async function externalStopsRead(ctx: Context) {
  const access = await readContext(ctx);
  const { latest, history } = await latestStopRows(ctx, access);
  // The grant that allowed this read has to be in force still after it.
  if ((await readContext(ctx)).grant?.id !== access.grant?.id) forbidden();
  const byKey = new Map<string, Row>();
  for (const row of latest) byKey.set(`${String(row.kind)}\0${String(row.target)}`, row);
  const descriptors: Array<{ kind: ExternalStopKind; target: string; configured: boolean }> = [];
  if (ctx.company) {
    descriptors.push({ kind: 'return', target: '', configured: true });
    const caseIds = [...new Set((ctx.company.caseClients ?? []).map((client) => client.grant.client))].sort();
    for (const target of caseIds) descriptors.push({ kind: 'case', target, configured: true });
    const summaryIds = [...new Set((ctx.company.clients ?? []).map((client) => client.id))].sort();
    for (const target of summaryIds) descriptors.push({ kind: 'summary', target, configured: true });
  }
  for (const kind of ['identity', 'email', 'slack', 'teams'] as const) {
    descriptors.push({ kind, target: '', configured: true });
  }
  if (ctx.company) {
    const known = new Set(descriptors.map((item) => `${item.kind}\0${item.target}`));
    for (const row of latest) {
      const kind = String(row.kind);
      const target = String(row.target);
      if ((kind === 'case' || kind === 'summary') && Number(row.stopped) === 1
        && !known.has(`${kind}\0${target}`)) {
        descriptors.push({ kind: kind as ExternalStopKind, target, configured: false });
      }
    }
  }
  const items = descriptors.map(({ kind, target, configured }) =>
    stopItem(byKey.get(`${kind}\0${target}`), kind, target, configured));
  await recordRead(ctx, access, 'governance.external-stops.read', 'external_stops', null,
    access.logFrom, access.logTo, { items: items.length });
  return json({
    items,
    history: history.map((row) => ({
      version: Number(row.version),
      at: row.created_at,
      by: row.actor_name ?? row.actor_id ?? null,
      kind: row.kind,
      target: row.target,
      stopped: Number(row.stopped) === 1,
      action: Number(row.stopped) === 1 ? 'stop' : 'resume',
    })),
    can_edit: !access.readOnly && access.admin,
    read_only: access.readOnly,
  });
}

async function externalStopSet(ctx: Context) {
  await adminWriteContext(ctx);
  const body = await jsonInput(ctx.request, ['version', 'kind', 'target', 'stopped']);
  const version = integer(body.version, 0, 2147483647);
  const kind = choice(body.kind, EXTERNAL_STOP_KINDS);
  if (typeof body.stopped !== 'boolean') invalid('停止状態を指定してください。');
  let target: string;
  if ((FLAT_EXTERNAL_STOP_KINDS as readonly string[]).includes(kind)) {
    if (body.target !== '') invalid('利用先を確認してください。');
    target = '';
  } else {
    target = field(body.target, '利用先', 80);
  }
  if (kind === 'return' && !ctx.company) invalid('利用先を確認してください。');
  if ((kind === 'case' || kind === 'summary') && !stopConfigured(ctx, kind, target)) {
    const known = await statement(ctx, `SELECT 1 FROM external_stops
      WHERE kind = ? AND target = ? LIMIT 1`, kind, target).first();
    if (!known) invalid('利用先を確認してください。');
  }
  const stopped = body.stopped;
  const action = stopped ? 'external.stop' : 'external.resume';
  const input = [version, kind, target, stopped];
  const prior = await replayed(ctx, action, input);
  if (prior) {
    const receipt = await statement(ctx, `SELECT o.event_id,o.occurred_at,u.name AS actor_name
      FROM operations o LEFT JOIN users u ON u.id = o.actor_id
      WHERE o.actor_id = ? AND o.operation_id = ?`, ctx.actor.id, prior.operationId).first<Row>();
    const row = receipt?.event_id ? await statement(ctx, `SELECT version,kind,target,stopped,created_at
      FROM external_stops WHERE event_id = ?`, String(receipt.event_id)).first<Row>() : undefined;
    const configured = stopConfigured(ctx, kind, target);
    return json({
      ...prior,
      event_id: receipt?.event_id ?? null,
      audit_link: auditLink(receipt?.event_id ? String(receipt.event_id) : null),
      item: stopItem(row ? { ...row, actor_name: receipt?.actor_name } : undefined, kind, target, configured),
    });
  }
  const result = await commit(ctx, {
    action,
    target: kind + (target ? ':' + target : ''),
    input,
    gate: `SELECT 1 FROM users viewer
      WHERE viewer.id = ? AND viewer.role = 'admin' AND viewer.active = 1
        AND NOT EXISTS (SELECT 1 FROM governance_auditor_grants g
          LEFT JOIN governance_auditor_revocations r ON r.grant_id = g.id
          WHERE g.id = (SELECT x.id FROM governance_auditor_grants x WHERE x.user_id = viewer.id
              ORDER BY x.granted_at DESC,x.id DESC LIMIT 1)
            AND r.grant_id IS NULL AND g.expires_at > ?)
        AND COALESCE((SELECT s.version FROM external_stops s
          WHERE s.kind = ? AND s.target = ? ORDER BY s.version DESC LIMIT 1),0) = ?
        AND COALESCE((SELECT s.stopped FROM external_stops s
          WHERE s.kind = ? AND s.target = ? ORDER BY s.version DESC LIMIT 1),0) <> ?`,
    gateArgs: [ctx.actor.id, new Date().toISOString(), kind, target, version, kind, target, stopped ? 1 : 0],
    detail: `json_object('kind',?,'target',?)`,
    detailArgs: [kind, target],
    write: (event, now) => [statement(ctx, insertExternalStopSql(),
      kind, target, stopped ? 1 : 0, event, now, event)],
  }).catch(async (error: unknown) => {
    // Refused because the administrator became a read-only auditor meanwhile.
    await auditorReadOnlyGate(ctx);
    throw error;
  });
  const receipt = await statement(ctx, `SELECT o.event_id,o.occurred_at,u.name AS actor_name
    FROM operations o LEFT JOIN users u ON u.id = o.actor_id
    WHERE o.actor_id = ? AND o.operation_id = ?`, ctx.actor.id, result.operationId).first<Row>();
  const row = receipt?.event_id ? await statement(ctx, `SELECT version,kind,target,stopped,created_at
    FROM external_stops WHERE event_id = ?`, String(receipt.event_id)).first<Row>() : undefined;
  return json({
    ...result,
    event_id: receipt?.event_id ?? null,
    audit_link: auditLink(receipt?.event_id ? String(receipt.event_id) : null),
    item: stopItem(row ? { ...row, actor_name: receipt?.actor_name } : undefined,
      kind, target, stopConfigured(ctx, kind, target)),
  });
}

export function governanceRoute(
  ctx: Context, url: URL,
): Response | Promise<Response> | undefined {
  const prefix = '/api/v1/governance';
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return undefined;
  const method = ctx.request.method;
  const parts = url.pathname.slice(prefix.length).split('/').filter(Boolean);
  if (!parts.length) {
    if (method === 'GET') return overview(ctx);
    return undefined;
  }
  const [collection, id, action] = parts;
  if (collection === 'status' && parts.length === 1 && method === 'GET') {
    return auditorStatus(ctx).then((status) => json({ auditor: status }));
  }
  if (collection === 'auditors') {
    if (parts.length === 1) {
      if (method === 'GET') return grantList(ctx).then(json);
      if (method === 'POST') return grantAuditor(ctx);
      return undefined;
    }
    if (parts.length === 3 && action === 'revoke' && method === 'POST') {
      return revokeAuditor(ctx, id);
    }
    return undefined;
  }
  if (collection === 'reviews') {
    if (parts.length === 1) {
      if (method === 'GET') return reviewList(ctx, url);
      if (method === 'POST') return reviewCreate(ctx);
      return undefined;
    }
    if (!uuid.test(id)) return undefined;
    if (parts.length === 2 && method === 'GET') return reviewDetail(ctx, id).then(json);
    if (parts.length === 3 && method === 'POST') {
      if (action === 'snapshot') return reviewSnapshot(ctx, id);
      if (action === 'decisions') return reviewDecision(ctx, id);
      if (action === 'complete') return reviewComplete(ctx, id);
      if (action === 'cancel') return reviewCancel(ctx, id);
    }
    return undefined;
  }
  if (collection === 'retention' && parts.length === 1 && method === 'GET') {
    return retentionReport(ctx).then(json);
  }
  if (collection === 'restore' && parts.length === 1 && method === 'GET') {
    return restoreOverview(ctx, url);
  }
  if (collection === 'restore' && id === 'verify' && parts.length === 2 && method === 'POST') {
    return restoreVerify(ctx);
  }
  if (collection === 'external-returns' && parts.length === 1 && method === 'GET') {
    return externalReturns(ctx, url);
  }
  if (collection === 'external-stops' && parts.length === 1) {
    if (method === 'GET') return externalStopsRead(ctx);
    if (method === 'PUT') return externalStopSet(ctx);
    return undefined;
  }
  return undefined;
}

export const governanceApiRoutes = Object.freeze([
  'GET /api/v1/governance',
  'GET /api/v1/governance/status',
  'GET/POST /api/v1/governance/auditors',
  'POST /api/v1/governance/auditors/:userId/revoke',
  'GET/POST /api/v1/governance/reviews',
  'GET /api/v1/governance/reviews/:id',
  'POST /api/v1/governance/reviews/:id/snapshot',
  'POST /api/v1/governance/reviews/:id/decisions',
  'POST /api/v1/governance/reviews/:id/complete',
  'POST /api/v1/governance/reviews/:id/cancel',
  'GET /api/v1/governance/retention',
  'GET /api/v1/governance/restore',
  'POST /api/v1/governance/restore/verify',
  'GET /api/v1/governance/external-returns',
  'GET/PUT /api/v1/governance/external-stops',
]);
