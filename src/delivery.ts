/**
 * Stage 3 delivery surface.
 *
 * The durable outbox lives in migrations/0009_delivery.sql and is populated by
 * triggers in the same D1 batch as ticket, reply and catalog operations. This
 * module only fans events out to local recipients, claims idempotent simulated
 * deliveries, and runs approved local work jobs. Nothing here calls SMTP, a chat
 * provider, a shell or an external execution API.
 *
 * Router integration: call deliveryRoute(ctx, url) after authentication and
 * before the existing generic ticket/request routes. Scheduled integration: call
 * processDeliveryCycle(env.DB, ...) or deliveryScheduled(env.DB, ...).
 */
import { approvalIndependent } from './request-access.js';
import { ticketParticipant } from './company.js';
import {
  choice, conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, onlyDeclaredKeys, uuid,
} from './http.js';
import { catalogEffectiveApproverSql as sharedEffectiveApproverSql } from './catalog-approver.js';
import { oncallAt } from './absences.js';
import { guidanceCurrent, guidancePrefix, resolveGuidance } from './incident-guidance.js';
import {dueReview,sendReview} from './asset-review.js';
import {expiryCandidates,sendExpiry} from './asset-expiry.js';
import { dueReminders, enqueueReminders, reminderCurrent, reminderPrefix, replyAudience } from './incident-reminders.js';
import { dueFollowups, followupCurrent, followupPrefix, recordFollowups, waitCutoff } from './incident-closure.js';
import { recentSurveyAlerts, surveyAlertPrefix, surveyDays } from './surveys.js';
import {
  activeActor, actorSource, commit, committed, replayed, rows, statement, staffTicket, visibleTicket,
  type Context, type Value,
} from './store.js';
import { reasonRecorded } from './audit-notes.js';
import { channelAllowedSql, isExternalStopped } from './external-stops.js';

export const notificationKinds = [
  'public_reply', 'status_change', 'approval_request', 'support_proposal', 'work_result', 'sla_alert',
] as const;
export type NotificationKind = typeof notificationKinds[number];

export const notificationLabels: Record<NotificationKind, string> = {
  public_reply: '公開返信',
  status_change: '状態変更・割当',
  approval_request: '承認依頼・判断',
  support_proposal: '支援提案',
  work_result: '作業実行結果',
  sla_alert: 'SLAアラート',
};

export const deliveryChannels = ['email', 'slack', 'teams'] as const;
export type DeliveryChannel = typeof deliveryChannels[number];

export const workJobKinds = ['account_provision', 'device_prepare', 'access_grant', 'local_notice'] as const;
export type WorkJobKind = typeof workJobKinds[number];
// The local mock reads only this switch; the work itself is described in `summary`.
const workJobPayloadKeys = ['failOnce'] as const;
export const workJobLabels: Record<WorkJobKind, string> = {
  account_provision: 'アカウント発行（ローカル模擬）',
  device_prepare: '端末準備（ローカル模擬）',
  access_grant: '権限付与（ローカル模擬）',
  local_notice: '通知確認（ローカル模擬）',
};

const deliveryStatuses = ['pending', 'processing', 'retry', 'delivered', 'failed'] as const;
const workJobStates = [
  'pending_approval', 'approved', 'rejected', 'running', 'succeeded', 'failed', 'retry', 'cancelled',
] as const;
type WorkJobState = typeof workJobStates[number];
type DeliveryStatus = typeof deliveryStatuses[number];

type Db = D1Database | D1DatabaseSession;

interface Preference {
  email: number;
  slack: number;
  teams: number;
  version: number;
}

interface Recipient {
  id: string;
  name: string;
  role: string;
  language: string;
  kind: NotificationKind;
  grantId?: string;
}

interface EventRow {
  id: string;
  event_type: string;
  aggregate_type: 'ticket' | 'catalog_request';
  aggregate_id: string;
  actor_id: string | null;
  payload: string;
  created_at: string;
}

interface MessageRow {
  id: string;
  event_id: string;
  channel: DeliveryChannel;
  recipient_user_id: string;
  recipient_name: string;
  address: string;
  subject: string;
  body: string;
  target_type: 'ticket' | 'catalog_request';
  target_id: string;
  target_label: string;
  status: DeliveryStatus;
  attempts: number;
  next_attempt_at: string;
  lease_owner: string | null;
  lease_until: string | null;
  last_error: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
  event_type?: string;
  event_created_at?: string;
}

interface TicketContext {
  id: string;
  parent_ticket_id: string | null;
  number: number;
  title: string;
  status: string;
  kind: string;
  group_id: string;
  requester_id: string;
  assignee_id: string | null;
  requester_name: string;
  group_name: string;
}

interface ProposalRow {
  id: string;
  ticket_id: string;
  template_id: string;
  state: 'proposed' | 'adopted' | 'skipped' | 'approved' | 'executed';
  created_by: string | null;
  adopted_by: string | null;
  adopted_at: string | null;
  skipped_by: string | null;
  skipped_at: string | null;
  decision_reason: string;
  approved_by: string | null;
  approved_at: string | null;
  approval_reason: string;
  executed_by: string | null;
  executed_at: string | null;
  execution_result: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  ticket_number: number;
  ticket_title: string;
  ticket_kind: string;
  ticket_status: string;
  ticket_group_id: string;
  ticket_requester_id: string;
  requester_name: string;
  template_title: string;
  template_advice: string;
  template_steps: string;
  template_execution_kind: string;
  can_manage: number;
  run_id: string | null;
  run_checksum: string | null;
  run_event_id: string | null;
  run_executed_at: string | null;
}

interface WorkJobRow {
  id: string;
  ticket_id: string;
  kind: WorkJobKind;
  summary: string;
  payload: string;
  request_hash: string;
  state: WorkJobState;
  created_by: string;
  created_by_name: string;
  approved_by: string | null;
  approved_by_name: string | null;
  approval_reason: string;
  approved_at: string | null;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
  lease_owner: string | null;
  lease_until: string | null;
  last_error: string | null;
  result_event_id: string;
  completed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  ticket_number: number;
  ticket_title: string;
  ticket_kind: string;
  ticket_status: string;
  ticket_group_id: string;
  ticket_requester_id: string;
  can_manage: number;
  result_id: string | null;
  result_json: string | null;
  result_checksum: string | null;
  result_executed_by: string | null;
  result_executed_at: string | null;
}

export interface DeliveryTransportResult {
  detail?: Record<string, unknown>;
}
export type DeliveryTransport = (message: MessageRow) => Promise<DeliveryTransportResult>;
export type WorkJobTransport = (job: WorkJobRow) => Promise<Record<string, unknown>>;

export interface DeliveryCycleOptions {
  now?: string;
  consumer?: string;
  limit?: number;
  maxAttempts?: number;
  leaseMs?: number;
  transport?: DeliveryTransport;
  jobTransport?: WorkJobTransport;
}

const defaults: Record<NotificationKind, { email: number; slack: number; teams: number }> = {
  public_reply: { email: 1, slack: 1, teams: 0 },
  status_change: { email: 1, slack: 1, teams: 0 },
  approval_request: { email: 1, slack: 1, teams: 0 },
  support_proposal: { email: 1, slack: 1, teams: 0 },
  work_result: { email: 1, slack: 1, teams: 0 },
  sla_alert: { email: 1, slack: 1, teams: 0 },
};

function nowIso(value?: string) {
  return value ?? new Date().toISOString();
}

async function digest(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function parseObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function objectInput(value: unknown, label: string, max = 4000): Record<string, unknown> {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`${label}はオブジェクトで指定してください。`);
  }
  const text = JSON.stringify(value);
  if (text.length > max) return invalid(`${label}は ${max} 文字以内で指定してください。`);
  return value as Record<string, unknown>;
}

function flag(value: unknown, label: string): number {
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  return invalid(`${label}は true/false で指定してください。`);
}

function ticketLabel(ticket: { kind: string; number: number }) {
  return `${ticket.kind === 'request' ? 'REQ' : 'INC'}-${String(ticket.number).padStart(4, '0')}`;
}

function targetLink(type: 'ticket' | 'catalog_request', id: string) {
  return type === 'ticket' ? `#tickets?id=${id}` : `#requests?id=${id}`;
}

async function ticketContext(db: Db, id: string) {
  return db.prepare(`SELECT t.id,t.number,t.title,t.status,t.kind,t.group_id,t.requester_id,t.assignee_id,
    t.parent_ticket_id,requester.name AS requester_name,g.name AS group_name
    FROM tickets t JOIN users requester ON requester.id = t.requester_id
    JOIN support_groups g ON g.id = t.group_id WHERE t.id = ?`).bind(id).first<TicketContext>();
}

async function groupStaff(db: Db, groupId: string) {
  return (await db.prepare(`SELECT DISTINCT u.id,u.name,u.role FROM users u
    JOIN memberships m ON m.user_id = u.id
    WHERE m.group_id = ? AND u.active = 1 AND u.role IN ('agent','admin')
    ORDER BY u.name,u.id`).bind(groupId).all<{ id: string; name: string; role: string }>()).results;
}

async function userBrief(db: Db, id: string | null) {
  if (!id) return null;
  return db.prepare('SELECT id,name,role,active,language FROM users WHERE id = ?').bind(id)
    .first<{ id: string; name: string; role: string; active: number; language: string }>();
}

export interface CatalogRequestContext {
  id: string;
  item_id: string;
  state: string;
  requester_id: string;
  manager_id: string;
  owner_id: string;
  ticket_id: string | null;
  title: string;
  requester_name: string;
  workflow_state: string | null;
  step_index: number | null;
  content_version: number;
  route_json: string | null;
}

interface CatalogEffectiveApprover {
  approver_id: string;
  authority: 'direct' | 'handover';
}

export async function catalogContext(db: Db, id: string) {
  return db.prepare(`SELECT r.id,r.item_id,r.state,r.requester_id,r.manager_id,r.owner_id,r.ticket_id,
    r.workflow_state,r.step_index,r.content_version,r.route_json,v.title,requester.name AS requester_name
    FROM catalog_requests r
    JOIN catalog_revisions v ON v.item_id = r.item_id AND v.revision = r.catalog_revision
    JOIN users requester ON requester.id = r.requester_id WHERE r.id = ?`).bind(id)
    .first<CatalogRequestContext>();
}

function catalogRouteStep(request: CatalogRequestContext) {
  if (!request.route_json || !request.workflow_state?.startsWith('step-') ||
      request.step_index === null || request.step_index < 0) return null;
  try {
    const route = JSON.parse(request.route_json) as { steps?: Array<{ approver_id?: unknown }> };
    const step = route.steps?.[request.step_index];
    return typeof step?.approver_id === 'string'
      ? { approver_id: step.approver_id, step_index: request.step_index } : null;
  } catch {
    return null;
  }
}

// The extended catalog runtime pins the original approver in route_json and
// records manager/owner handovers separately. Resolve the same effective
// approver as src/workflow-runtime.ts before selecting notification recipients.
export async function catalogEffectiveApprover(
  db: Db, request: CatalogRequestContext,
): Promise<CatalogEffectiveApprover | null> {
  const step = catalogRouteStep(request);
  let candidate: string | null = null;
  let handover = false;
  if (step) {
    const carried = await db.prepare(`SELECT successor_id FROM catalog_approver_handovers
      WHERE request_id = ? AND content_version = ? AND step_index = ? AND old_user_id = ?
      ORDER BY occurred_at DESC,rowid DESC LIMIT 1`).bind(
      request.id, request.content_version, step.step_index, step.approver_id,
    ).first<{ successor_id: string }>();
    candidate = carried?.successor_id ?? step.approver_id;
    handover = Boolean(carried);
  } else if (!request.route_json) {
    candidate = request.state === 'manager' ? request.manager_id
      : request.state === 'owner' ? request.owner_id : null;
  }
  if (!candidate) return null;
  const user = await db.prepare('SELECT id,role,active FROM users WHERE id = ?').bind(candidate)
    .first<{ id: string; role: string; active: number }>();
  if (!user || Number(user.active) !== 1 || !['agent', 'admin'].includes(user.role)) return null;
  return { approver_id: user.id, authority: handover ? 'handover' : 'direct' };
}

/** Stand-ins of the user's absence at `at` who can open the group's tickets. */
async function absenceStandIns(db: Db, userId: string, groupId: string, at: string) {
  return (await rows<{ stand_in_id: string }>(db.prepare(`SELECT ab.stand_in_id FROM agent_absences ab
    JOIN users s ON s.id = ab.stand_in_id
    WHERE ab.user_id = ? AND ab.state = 'active' AND ab.starts_at <= ? AND ab.ends_at > ?
      AND (s.role = 'admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = s.id AND m.group_id = ?))`)
    .bind(userId, at, at, groupId))).map((row) => row.stand_in_id);
}

async function onCallUser(db: Db, groupId: string, at: string, scoped: boolean) {
  const found = await db.prepare(`SELECT ${oncallAt('p.g', 'p.at',ticketParticipant(scoped,'ou.id'))} AS id FROM (SELECT ? AS g, ? AS at) p`)
    .bind(groupId, at).first<{ id: string | null }>();
  return found?.id ?? null;
}

export async function catalogDelegates(db: Db, approverId: string, at: string) {
  return rows<{ delegate_id: string; grant_id: string }>(db.prepare(`SELECT d.delegate_id,d.id AS grant_id
    FROM catalog_approval_delegations d
    JOIN users u ON u.id = d.delegate_id AND u.active = 1 AND u.role IN ('agent','admin')
    WHERE d.delegator_id = ? AND d.state = 'active'
      AND d.starts_at <= ? AND d.ends_at >= ?
    ORDER BY d.created_at DESC,d.id`).bind(approverId, at, at));
}

async function catalogApprovalScope(db: Db, event: EventRow) {
  if (!['catalog.requested', 'catalog.approval_required'].includes(event.event_type)) return null;
  const request = await catalogContext(db, event.aggregate_id);
  if (!request) return null;
  const payload = parseObject(event.payload);
  return catalogStageScope(db, request,
    payload.source === 'handover' && Number.isSafeInteger(Number(payload.handoverSeq))
      ? Number(payload.handoverSeq) : null);
}

/**
 * The approval stage a request is waiting on, as the key its notices share.
 * A chat decision compares the key stored with the notice against the key of
 * the request now, so a decision, a resubmission or a handover after the
 * notice makes the notice's buttons stale.
 */
export async function catalogStageScope(db: Db, request: CatalogRequestContext, handoverSeq: number | null = null) {
  // A handover or a concurrent state/workflow trigger can inspect the same
  // pending stage through different events. Key ordinary stage messages by the
  // stage, not by the event, so the current approver receives one copy.
  // Resubmission changes content_version and the next stage changes
  // step_index/state. A handover is itself a new assignment even when it returns
  // to a person who already saw this stage, so add the handover generation.
  // A stage event created before the handover adopts the latest generation at
  // fan-out, which keeps it from duplicating that handover's notice.
  const stage = request.route_json && request.workflow_state?.startsWith('step-')
    ? `workflow:${request.content_version}:${request.step_index ?? 0}:${request.workflow_state}`
    : `legacy:${request.content_version}:${request.state}`;
  let generation = 0;
  if (request.step_index !== null && request.step_index >= 0) {
    if (handoverSeq !== null) {
      generation = handoverSeq;
    } else {
      const latest = await db.prepare(`SELECT COALESCE(MAX(event_seq),0) AS seq
        FROM catalog_approver_handovers
        WHERE request_id = ? AND content_version = ? AND step_index = ?`).bind(
        request.id, request.content_version, request.step_index,
      ).first<{ seq: number }>();
      generation = Number(latest?.seq ?? 0);
    }
  }
  const assignment = generation > 0 ? `:handover:${generation}` : '';
  return `catalog-approval:${request.id}:${stage}${assignment}`;
}

async function supportContext(db: Db, proposalId: string) {
  return db.prepare(`SELECT p.id,p.ticket_id,p.state,p.template_id,p.adopted_by,
    tpl.title AS template_title,tpl.advice AS template_advice,tpl.steps AS template_steps,
    t.number,t.title,t.kind,t.requester_id
    FROM ticket_support_proposals p JOIN support_proposal_templates tpl ON tpl.id = p.template_id
    JOIN tickets t ON t.id = p.ticket_id WHERE p.id = ?`).bind(proposalId)
    .first<{
      id: string; ticket_id: string; state: string; template_id: string; adopted_by: string | null;
      template_title: string; template_advice: string; template_steps: string;
      number: number; title: string; kind: string; requester_id: string;
    }>();
}

async function workContext(db: Db, jobId: string) {
  return db.prepare(`SELECT j.id,j.ticket_id,j.kind,j.summary,j.state,j.created_by,j.approved_by,
    t.number,t.title,t.kind AS ticket_kind,t.requester_id
    FROM delivery_work_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE j.id = ?`).bind(jobId)
    .first<{
      id: string; ticket_id: string; kind: string; summary: string; state: string;
      created_by: string; approved_by: string | null; number: number; title: string;
      ticket_kind: string; requester_id: string;
    }>();
}

async function eventCopy(db: Db, event: EventRow) {
  const payload = parseObject(event.payload);
  switch (event.event_type) {
    case 'ticket.created': {
      const ticket = await ticketContext(db, event.aggregate_id);
      if (!ticket) break;
      return {
        subject: `受付: ${ticketLabel(ticket)} ${ticket.title}`,
        body: `${ticketLabel(ticket)}「${ticket.title}」を受け付けました。担当グループ: ${ticket.group_name}\n${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    case 'ticket.reply.public': {
      const ticket = await ticketContext(db, event.aggregate_id);
      if (!ticket) break;
      if (event.id.startsWith(reminderPrefix)) {
        const label = ticketLabel(ticket);
        const link = targetLink('ticket',ticket.id);
        return {
          subject: `【リマインド】${ticket.title} [${label}] ユーザーから返信がありました`,
          body: `ユーザーから返信がありました。\n対応を開始している場合はステータスを変更してください。\n\n件名：${ticket.title}\n${link}`,
          english: {
            subject: `Reminder: requester replied [${label}] ${ticket.title}`,
            body: `The requester has replied. If work has started, update the ticket status.\n\n${ticket.title}\n${link}`,
          },
          target_type:'ticket' as const, target_id:ticket.id, target_label:`${label} ${ticket.title}`,
        };
      }
      return {
        subject: `${payload.authorId === 'surf-assist' ? 'SURF Assist 自動返信' : '公開返信'}: ${ticketLabel(ticket)} ${ticket.title}`,
        body: `${ticketLabel(ticket)}に公開返信がありました。\n${String(payload.body ?? '')}\n${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    case 'ticket.status.changed': {
      const ticket = await ticketContext(db, event.aggregate_id);
      if (!ticket) break;
      if (event.id.startsWith(guidancePrefix)) {
        const label=ticketLabel(ticket);
        const link=targetLink('ticket',ticket.id);
        return {
          subject: `【担当部門のご案内】${label}`,
          body: `${label} のお問い合わせ先は${payload.department}です。\n連絡先：${payload.contact}\n${link}`,
          english: {
            subject: `Department contact for ${label}`,
            body: `Please contact ${payload.department} about ${label}.\nEmail: ${payload.contact}\n${link}`,
          },
          target_type:'ticket' as const,target_id:ticket.id,target_label:label,
        };
      }
      if (event.id.startsWith(surveyAlertPrefix)) {
        const label = ticketLabel(ticket);
        const score = String(payload.surveyRating) + '/5';
        const link = targetLink('ticket',ticket.id);
        return {
          subject: `【満足度・低評価】${label}（${score}）`,
          body: `${label} の満足度は ${score} です。チケットで回答を確認してください。\n${link}`,
          english: {
            subject: `Low satisfaction rating: ${label} (${score})`,
            body: `${label} was rated ${score}. Review the response on the ticket.\n${link}`,
          },
          target_type: 'ticket' as const, target_id: ticket.id, target_label: label,
        };
      }
      if (event.id.startsWith(followupPrefix)) {
        const label = ticketLabel(ticket);
        const link = targetLink('ticket',ticket.id);
        const prompt = payload.followup==='prompt';
        const timeout = payload.followup==='timeout';
        const subject = prompt ? '【リマインド】ポータルをご確認ください' : '【クローズ】対応を終了しました';
        const reason = prompt ? 'ご案内した内容をご確認のうえ、ポータルからご返信ください。'
          : timeout ? '確認のお願いから240時間が経過したため、チケットをクローズしました。'
          : '完結から48時間が経過したため、チケットをクローズしました。';
        const english = prompt ? 'Please check the response and reply in the portal.'
          : timeout ? 'This ticket closed after 240 hours without a response.'
          : 'This ticket closed 48 hours after resolution.';
        return {
          subject:`${subject} [${label}] ${ticket.title}`,
          body:`${ticket.requester_name} さん\n\n${ticket.title}\n${reason}${prompt ? '' : ' 引き続きサポートが必要な場合はポータルからご返信ください。'}\n${link}`,
          english:{
            subject:`${prompt ? 'Reminder: please check the portal' : 'Ticket closed'} [${label}] ${ticket.title}`,
            body:`${ticket.title}\n${english}${prompt ? '' : ' Reply in the portal if you still need help.'}\n${link}`,
          },
          target_type:'ticket' as const,target_id:ticket.id,target_label:`${label} ${ticket.title}`,
        };
      }
      if (payload.assistState === 'human') {
        const label = ticketLabel(ticket);
        return {
          subject: `有人対応の依頼: ${label}`,
          body: `${label} の自動案内が終了しました。担当者がチケットを確認してください。\n${targetLink('ticket', ticket.id)}`,
          english: {
            subject: `Human support requested: ${label}`,
            body: `Automated assistance has ended for ${label}. Please review the ticket.\n${targetLink('ticket', ticket.id)}`,
          },
          target_type: 'ticket' as const, target_id: ticket.id, target_label: label,
        };
      }
      return {
        subject: `状態変更: ${ticketLabel(ticket)} ${String(payload.status ?? ticket.status)}`,
        body: `${ticketLabel(ticket)}「${ticket.title}」の状態が ${String(payload.fromStatus ?? '')} から ${String(payload.status ?? '')} に変わりました。\n${
          // The satisfaction survey (src/surveys.ts) opens when a requester's ticket resolves.
          payload.status === 'resolved' && !ticket.parent_ticket_id ? `依頼者の方は、チケットの画面で対応の満足度をお知らせください（${surveyDays}日以内）。\n` : ''
        }${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    case 'ticket.assignment.changed': {
      const ticket = await ticketContext(db, event.aggregate_id);
      if (!ticket) break;
      return {
        subject: `担当変更: ${ticketLabel(ticket)} ${ticket.title}`,
        body: `${ticketLabel(ticket)}の担当グループまたは担当者が変わりました。\n${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    case 'ticket.sla.alert': {
      const ticket = await ticketContext(db, event.aggregate_id);
      if (!ticket) break;
      return {
        subject: `SLAアラート: ${ticketLabel(ticket)} ${ticket.title}`,
        body: `${ticketLabel(ticket)}のSLA期限が近づいているか超過しています。\n${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    case 'catalog.requested':
    case 'catalog.approval_required':
    case 'catalog.approved':
    case 'catalog.decided': {
      const request = await catalogContext(db, event.aggregate_id);
      if (!request) break;
      const approved = event.event_type === 'catalog.approved';
      return {
        subject: `${approved ? '承認完了' : event.event_type === 'catalog.decided' ? '申請更新' : '承認依頼'}: ${request.title}`,
        body: `申請「${request.title}」の状態は ${request.state} です。申請者: ${request.requester_name}\n${targetLink('catalog_request', request.id)}`,
        target_type: 'catalog_request' as const, target_id: request.id,
        target_label: request.title,
      };
    }
    case 'support.proposal.adopted':
    case 'support.proposal.skipped':
    case 'support.proposal.approved':
    case 'support.proposal.executed': {
      const proposal = await supportContext(db, String(payload.proposalId ?? ''));
      const ticket = proposal ? await ticketContext(db, proposal.ticket_id) : null;
      if (!proposal || !ticket) break;
      return {
        subject: `支援提案 ${proposal.state}: ${ticketLabel(ticket)} ${ticket.title}`,
        body: `支援提案「${proposal.template_title}」は ${proposal.state} です。\n${proposal.template_advice}\n${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    case 'work.job.requested':
    case 'work.job.approved':
    case 'work.job.rejected':
    case 'work.job.started':
    case 'work.job.succeeded':
    case 'work.job.failed': {
      if (event.id.startsWith('contract-alert:')) {
        const ticket=await ticketContext(db,event.aggregate_id);
        if (!ticket) break;
        const label=ticketLabel(ticket);
        return {subject:`【要照合】委託者ID作業 ${label}`,
          body:`委託者IDの処理結果を確認してください。再実行前に対象を照合してください。\n${targetLink('ticket',ticket.id)}`,
          target_type:'ticket' as const,target_id:ticket.id,target_label:label};
      }
      const job = await workContext(db, String(payload.jobId ?? ''));
      const ticket = job ? await ticketContext(db, job.ticket_id) : null;
      if (!job || !ticket) break;
      return {
        subject: `作業ジョブ ${job.state}: ${ticketLabel(ticket)} ${ticket.title}`,
        body: `作業「${job.summary}」は ${job.state} です。\n${targetLink('ticket', ticket.id)}`,
        target_type: 'ticket' as const, target_id: ticket.id,
        target_label: `${ticketLabel(ticket)} ${ticket.title}`,
      };
    }
    default:
      break;
  }
  const ticket = event.aggregate_type === 'ticket' ? await ticketContext(db, event.aggregate_id) : null;
  return {
    subject: `SURF 通知: ${event.event_type}`,
    body: `イベント ${event.event_type} が発生しました。\n${targetLink(event.aggregate_type, event.aggregate_id)}`,
    target_type: event.aggregate_type,
    target_id: event.aggregate_id,
    target_label: ticket ? `${ticketLabel(ticket)} ${ticket.title}` : event.aggregate_id,
  };
}

// Re-evaluate the administrator's authority and subscription on delivery,
// including retries. Ticket staff and monthly report recipients do not qualify.
const surveyMailAdmin = `u.active=1 AND u.role='admin'
  AND EXISTS (SELECT 1 FROM surf_reply_policy p WHERE p.enabled=1
    AND u.id NOT IN (SELECT value FROM json_each(p.approvers)))
  AND COALESCE((SELECT email FROM delivery_preferences
    WHERE user_id=u.id AND kind='status_change'),1)=1`;

async function eventRecipients(db: Db, event: EventRow, scoped:boolean, now:string,receipt:boolean) {
  if (event.id.startsWith(guidancePrefix)) {
    if (!scoped) return [];
    return rows<Recipient>(db.prepare(`SELECT u.id,u.name,u.role,u.language,'status_change' AS kind
      FROM delivery_events e JOIN tickets t ON t.id=e.aggregate_id JOIN users u ON u.id=t.requester_id
      WHERE e.id=? AND ${guidanceCurrent}`).bind(event.id));
  }
  if (event.id.startsWith(surveyAlertPrefix)) {
    if (!scoped) return [];
    return rows<Recipient>(db.prepare(`SELECT u.id,u.name,u.role,u.language,'status_change' AS kind
      FROM users u WHERE ${surveyMailAdmin}`));
  }
  const payload = parseObject(event.payload);
  const recipients: Recipient[] = [];
  const seen = new Set<string>();
  const add = async (userId: string | null | undefined, kind: NotificationKind, skipActor = false, grantId?: string) => {
    if (!userId || (skipActor && userId === event.actor_id)) return;
    const user = await userBrief(db, userId);
    if (!user || user.active !== 1) return;
    const key = `${user.id}:${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    recipients.push({ id: user.id, name: user.name, role: user.role, language: user.language, kind, grantId });
  };
  const addGroup = async (groupId: string | null | undefined, kind: NotificationKind, skipActor = false) => {
    if (!groupId) return;
    for (const member of await groupStaff(db, groupId)) await add(member.id, kind, skipActor);
  };

  if (scoped && event.id.startsWith('loan-ship:')) {
    const ticket=await ticketContext(db,event.aggregate_id);
    await add(ticket?.requester_id,'status_change');
    return recipients;
  }
  if (scoped && event.id.startsWith('contract-alert:')) {
    const ticket=await ticketContext(db,event.aggregate_id);
    if (ticket?.group_id==='platform') await addGroup(ticket.group_id,'work_result');
    return recipients;
  }
  switch (event.event_type) {
    case 'ticket.created':
    case 'ticket.reply.public':
    case 'ticket.status.changed':
    case 'ticket.assignment.changed':
    case 'ticket.sla.alert': {
      const ticket = await ticketContext(db, event.aggregate_id);
      if (!ticket) break;
      const reminder = event.id.startsWith(reminderPrefix);
      if (scoped && event.id.startsWith(followupPrefix)) {
        return rows<Recipient>(db.prepare(`SELECT u.id,u.name,u.role,u.language,'status_change' AS kind
          FROM delivery_events e JOIN tickets t ON t.id=e.aggregate_id JOIN users u ON u.id=t.requester_id
          WHERE e.id=? AND ${followupCurrent}`).bind(event.id,waitCutoff(now)));
      }
      if (scoped && event.event_type==='ticket.reply.public' && (reminder ||
          (event.actor_id===ticket.requester_id && await db.prepare(
            'SELECT 1 FROM surf_incidents WHERE ticket_id=?').bind(ticket.id).first()))) {
        return rows<Recipient>(db.prepare(`SELECT u.id,u.name,u.role,u.language,'public_reply' AS kind
          FROM delivery_events e JOIN tickets t ON t.id=e.aggregate_id JOIN users u
          WHERE e.id=? AND ${staffTicket} AND ${replyAudience}
          ${reminder ? 'AND '+reminderCurrent : ''}`).bind(event.id,...(reminder ? [now] : [])));
      }
      const kind = event.event_type === 'ticket.reply.public' ? 'public_reply'
        : event.event_type === 'ticket.sla.alert' ? 'sla_alert' : 'status_change';
      // A child task of an onboarding/offboarding request is not the
      // requester's ticket; they follow progress on the parent.
      const human = event.event_type === 'ticket.status.changed' && payload.assistState === 'human';
      if (!ticket.parent_ticket_id && !human) await add(ticket.requester_id, kind, !receipt);
      // Absences and on-call (item 8) are read as of the event: an absent
      // assignee's stand-in is told too, and an unassigned ticket's notice
      // goes to the group's on-call person when the group has one.
      if (ticket.assignee_id) {
        await add(ticket.assignee_id, kind, true);
        for (const standIn of await absenceStandIns(db, ticket.assignee_id, ticket.group_id, event.created_at)) await add(standIn, kind, true);
      } else {
        const onCall = event.event_type === 'ticket.created' ? null : await onCallUser(db, ticket.group_id, event.created_at, scoped);
        if (onCall) await add(onCall, kind, true);
        else await addGroup(ticket.group_id, kind, true);
      }
      if (event.event_type === 'ticket.created') await addGroup(ticket.group_id, kind, true);
      break;
    }
    case 'catalog.requested':
    case 'catalog.approval_required': {
      const request = await catalogContext(db, event.aggregate_id);
      if (!request) break;
      const effective = await catalogEffectiveApprover(db, request);
      const eligible = async (id: string) => {
        const rule = await db.prepare(`SELECT ${approvalIndependent('r', 'candidate.id', catalogEffectiveApproverSql('r'))} AS ok
          FROM catalog_requests r JOIN users candidate ON candidate.id = ?
          WHERE r.id = ?`).bind(id, request.id).first<{ ok: number | null }>();
        return Number(rule?.ok) === 1;
      };
      const grant = event.id.startsWith('grant:') ? payload.grantId : null;
      if (!grant && effective && await eligible(effective.approver_id)) {
        await add(effective.approver_id, 'approval_request');
      }
      if (effective) {
        for (const delegate of await catalogDelegates(db, effective.approver_id, event.created_at)) {
          if ((!grant || grant===delegate.grant_id) && await eligible(delegate.delegate_id)) {
            await add(delegate.delegate_id, 'approval_request', false, delegate.grant_id);
          }
        }
      }
      break;
    }
    case 'catalog.approved':
    case 'catalog.decided': {
      const request = await catalogContext(db, event.aggregate_id);
      if (!request) break;
      await add(request.requester_id, 'approval_request');
      break;
    }
    case 'support.proposal.adopted': {
      const proposal = await supportContext(db, String(payload.proposalId ?? ''));
      if (!proposal) break;
      await addGroup(proposal.ticket_id ? (await ticketContext(db, proposal.ticket_id))?.group_id : null,
        'support_proposal', true);
      break;
    }
    case 'support.proposal.approved': {
      const proposal = await supportContext(db, String(payload.proposalId ?? ''));
      if (!proposal) break;
      await add(proposal.adopted_by, 'support_proposal', true);
      await addGroup((await ticketContext(db, proposal.ticket_id))?.group_id, 'support_proposal', true);
      break;
    }
    case 'support.proposal.executed':
    case 'support.proposal.skipped': {
      const proposal = await supportContext(db, String(payload.proposalId ?? ''));
      if (!proposal) break;
      const ticket = await ticketContext(db, proposal.ticket_id);
      if (!ticket?.parent_ticket_id) await add(ticket?.requester_id, 'support_proposal', true);
      await addGroup(ticket?.group_id, 'support_proposal', true);
      break;
    }
    case 'work.job.requested': {
      const job = await workContext(db, String(payload.jobId ?? ''));
      if (!job) break;
      const ticket = await ticketContext(db, job.ticket_id);
      await addGroup(ticket?.group_id, 'work_result', true);
      break;
    }
    case 'work.job.approved':
    case 'work.job.rejected':
    case 'work.job.failed': {
      const job = await workContext(db, String(payload.jobId ?? ''));
      if (!job) break;
      await add(job.created_by, 'work_result', true);
      await addGroup((await ticketContext(db, job.ticket_id))?.group_id, 'work_result', true);
      break;
    }
    case 'work.job.succeeded': {
      const job = await workContext(db, String(payload.jobId ?? ''));
      if (!job) break;
      const ticket = await ticketContext(db, job.ticket_id);
      if (!ticket?.parent_ticket_id) await add(ticket?.requester_id, 'work_result', true);
      await addGroup(ticket?.group_id, 'work_result', true);
      break;
    }
    case 'work.job.started':
      break;
    default:
      break;
  }
  return recipients;
}

async function preferenceMap(db: Db, kind: NotificationKind) {
  const records = await rows<{ user_id: string; email: number; slack: number; teams: number; version: number }>(
    db.prepare('SELECT user_id,email,slack,teams,version FROM delivery_preferences WHERE kind = ?').bind(kind),
  );
  return new Map(records.map((record) => [record.user_id, record]));
}

async function companyDelivery(db: Db) {
  return Boolean(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_company'").first());
}

async function destinationMap(db: Db, scoped: boolean, ticket: boolean) {
  const records = await rows<{ user_id: string; channel: DeliveryChannel; address: string; active: number }>(
    db.prepare(`SELECT d.user_id,d.channel,d.address,d.active
      FROM ${scoped ? 'surf_destinations' : 'delivery_destinations'} d
      WHERE ${ticketParticipant(scoped && ticket,'d.user_id')}`),
  );
  return new Map(records.map((record) => [`${record.user_id}:${record.channel}`, record]));
}

function destinationAddress(
  destinations: Map<string, { address: string; active: number }>,
  userId: string,
  channel: DeliveryChannel,
) {
  const configured = destinations.get(`${userId}:${channel}`);
  if (configured && configured.active === 1) return configured.address;
  if (configured && configured.active !== 1) return null;
  if (channel === 'email') return `${userId}@example.test`;
  return `@${userId}.${channel}.mock`;
}

// Events a requester's chat thread may carry. Assignment, SLA, support
// proposals and work jobs are about the support group's own work.
const requesterChatEvents = new Set(['ticket.created', 'ticket.reply.public', 'ticket.status.changed']);

/**
 * The person's chat thread about a ticket or a request: the thread they
 * opened it from, else one the first notice opens. The notice thread's key is
 * derived from the target, so two fan-outs agree on it.
 */
async function chatThread(
  db: Db, channel: DeliveryChannel, userId: string, targetType: string, targetId: string,
) {
  const existing = await db.prepare(`SELECT thread_key FROM chat_threads
    WHERE source = ? AND user_id = ? AND target_type = ? AND target_id = ?
    ORDER BY origin = 'intake' DESC, created_at, thread_key LIMIT 1`)
    .bind(channel, userId, targetType, targetId).first<{ thread_key: string }>();
  if (existing) return { key: existing.thread_key, created: false };
  return { key: `notice:${targetType}:${targetId}`, created: true };
}

async function approvalAuthority(db: Db, requestId: string) {
  const request = await catalogContext(db, requestId);
  return request ? catalogEffectiveApprover(db, request) : null;
}

// Only ordinary requester notices can be customized. Keep reminders,
// escalations, approvals, internal notes and staff notifications separate.
async function requesterNotice(db:Db,event:EventRow,ticket:TicketContext) {
  if (!/^ticket-(created|reply|status):/.test(event.id)) return;
  const copy=await db.prepare(`SELECT subject,body FROM surf_notice_templates
    WHERE event_type=? AND EXISTS (SELECT 1 FROM surf_incidents WHERE ticket_id=?)`)
    .bind(event.event_type,ticket.id).first<{subject:string;body:string}>();
  if (!copy) return;
  const values:Record<string,string>={number:ticketLabel(ticket),title:ticket.title.replace(/[\r\n]+/g,' '),
    link:targetLink('ticket',ticket.id)};
  const render=(value:string)=>value.replace(/\{(title|number|link)\}/g,(_,key:string)=>values[key]);
  return {subject:render(copy.subject),body:render(copy.body)};
}

export async function fanoutDeliveryEvents(db: Db, options: {
  now?: string; consumer?: string; limit?: number;
} = {}) {
  const now = nowIso(options.now);
  const consumer = options.consumer ?? `fanout-${crypto.randomUUID()}`;
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const events = await rows<EventRow>(db.prepare(`SELECT e.id,e.event_type,e.aggregate_type,e.aggregate_id,
    e.actor_id,e.payload,e.created_at FROM delivery_events e
    WHERE (e.id NOT LIKE 'grant:%' OR e.created_at<=?)
      AND NOT EXISTS (SELECT 1 FROM delivery_event_dispatches d WHERE d.event_id = e.id)
    ORDER BY e.created_at,e.id LIMIT ?`).bind(now,limit));
  let messages = 0;
  const scoped = events.length > 0 && await companyDelivery(db);
  for (const event of events) {
    const copy = await eventCopy(db, event);
    const approvalScope = await catalogApprovalScope(db, event);
    const destinations = await destinationMap(db, scoped, copy.target_type === 'ticket');
    const ticket = copy.target_type === 'ticket' ? await ticketContext(db, copy.target_id) : null;
    const notice=scoped && ticket ? await requesterNotice(db,event,ticket) : undefined;
    const receipt=!!notice && event.event_type==='ticket.created';
    const shipment=scoped && event.id.startsWith('loan-ship:');
    // Reuse the ordinary status event so a completed request has one
    // notification per channel, even on retry or later closure.
    const completion=scoped && ticket?.kind==='request' && !ticket.parent_ticket_id &&
      event.id.startsWith('ticket-status:') && parseObject(event.payload).status==='resolved' &&
      await db.prepare("SELECT 1 FROM catalog_requests WHERE ticket_id=? AND state='approved'")
        .bind(ticket.id).first();
    const recipients = await eventRecipients(db, event, scoped, now,receipt);
    const approval = approvalScope ? await approvalAuthority(db, copy.target_id) : null;
    const statements: D1PreparedStatement[] = [];
    const threadStatements: D1PreparedStatement[] = [];
    for (const recipient of recipients) {
      const preferences = await preferenceMap(db, recipient.kind);
      const stored = preferences.get(recipient.id);
      const fallback = defaults[recipient.kind];
      const preference: Preference = stored
        ? { email: stored.email, slack: stored.slack, teams: stored.teams, version: stored.version }
        : { ...fallback, version: 0 };
      for (const channel of deliveryChannels) {
        if (channel!=='email' && (event.id.startsWith('grant:') || event.id.startsWith(reminderPrefix) || event.id.startsWith(followupPrefix)
          || event.id.startsWith(guidancePrefix) || event.id.startsWith(surveyAlertPrefix))) continue;
        if (shipment && channel!=='email') continue;
        if (receipt && ticket?.requester_id===recipient.id && channel==='slack') continue;
        if (preference[channel] !== 1) continue;
        if (scoped && !destinations.has(recipient.id + ':' + channel)) continue;
        const address = destinationAddress(destinations, recipient.id, channel);
        if (!address) continue;
        let { subject, body } = recipient.language === 'en' && copy.english ? copy.english : copy;
        let threadKey: string | null = null;
        let chatActions: string | null = null;
        if (channel !== 'email') {
          // A requester's chat thread carries only what the requester sees on
          // the ticket screen: the receipt, public replies and the status.
          if (ticket && recipient.id === ticket.requester_id) {
            if (!requesterChatEvents.has(event.event_type)) continue;
            if (event.event_type === 'ticket.created') {
              body = `${ticketLabel(ticket)}「${ticket.title}」を受け付けました。\n${targetLink('ticket', ticket.id)}`;
            }
          }
          const thread = await chatThread(db, channel, recipient.id, copy.target_type, copy.target_id);
          threadKey = thread.key;
          if (thread.created) {
            threadStatements.push(db.prepare(`INSERT OR IGNORE INTO chat_threads
              (source,user_id,thread_key,target_type,target_id,origin,created_at)
              VALUES (?,?,?,?,?,'notice',?)`).bind(
              channel, recipient.id, thread.key, copy.target_type, copy.target_id, now,
            ));
          }
          if (approvalScope && approval && recipient.kind === 'approval_request') {
            chatActions = JSON.stringify({
              actions: ['approve', 'return'],
              scope: approvalScope,
              as: recipient.id === approval.approver_id ? 'approver' : 'delegate',
              delegator: approval.approver_id,
            });
          }
        }
        if (notice && ticket && recipient.id===ticket.requester_id && recipient.language!=='en' &&
            (channel==='email' || channel==='teams')) {
          ({subject,body}=notice);
        }
        if (ticket && recipient.id===ticket.requester_id && (shipment || completion)) {
          const label=ticketLabel(ticket);
          const kind=String(parseObject(event.payload).equipment);
          const device=kind==='pc'?'PC':kind==='mobile'?'モバイル':'周辺機器';
          const en=recipient.language==='en';
          subject=shipment ? (en ? `Equipment shipped [${label}]` : `【発送のお知らせ】${label} ${device}`)
            : (en ? `Work completed [${label}]` : `【作業完了】${label}`);
          body=(shipment ? (en ? 'Confirm receipt in the portal when your equipment arrives.' :
            `${device}を発送しました。到着後、ポータルで受領を確認してください。`)
            : (en ? 'Your requested work is complete.' : '申請された作業が完了しました。')) +
            '\n'+targetLink('ticket',ticket.id);
        }
        const id = crypto.randomUUID();
        if (scoped && channel==='email' && approvalScope?.includes(':workflow:') &&
            recipient.kind==='approval_request') {
          const link=`#request/${copy.target_id}?mail=${id}`;
          body=body.replace(targetLink('catalog_request',copy.target_id),
            `本人確認後に承認・却下（配送から24時間有効）\n${link}`);
        }
        const grant = scoped && channel==='email' && approvalScope?.includes(':workflow:') && recipient.grantId
          ? `:grant:${recipient.grantId}` : '';
        const dedupeKey = approvalScope
          ? `${approvalScope}:${channel}:${recipient.id}:${recipient.kind}${grant}`
          : `${event.id}:${channel}:${recipient.id}:${recipient.kind}`;
        statements.push(db.prepare(`INSERT OR IGNORE INTO delivery_messages
          (id,event_id,channel,recipient_user_id,recipient_name,address,subject,body,target_type,target_id,
           target_label,dedupe_key,status,attempts,next_attempt_at,created_at,updated_at,thread_key,chat_actions)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'pending',0,?,?,?,?,?)`).bind(
          id, event.id, channel, recipient.id, recipient.name, address, subject, body,
          copy.target_type, copy.target_id, copy.target_label,
          dedupeKey, now, now, now, threadKey, chatActions,
        ));
      }
    }
    const messageCount = statements.length;
    statements.push(...threadStatements);
    statements.push(db.prepare(`INSERT OR IGNORE INTO delivery_event_dispatches
      (event_id,dispatched_at,message_count,consumer_id) VALUES (?,?,?,?)`)
      .bind(event.id, now, messageCount, consumer));
    const result = await db.batch(statements);
    messages += result.slice(0, messageCount).reduce((total, item) => total + (item.meta.changes ?? 0), 0);
  }
  return { events: events.length, messages, consumer };
}

function nextBackoff(attempt: number) {
  return Math.min(60 * 60 * 1000, 15_000 * (2 ** Math.max(0, attempt - 1)));
}

// Re-evaluate the recipient's current target access inside the same D1 batch
// that inserts the sink receipt, closes the message and records the attempt.
// Approval notices additionally require the effective approver (or an active
// delegate), matching the recipient selection at fan-out time.
function messageAuthorizationSql(message: MessageRow, alias: string, at: string, scoped: boolean) {
  const recipientActive = `EXISTS (SELECT 1 FROM users recipient
    WHERE recipient.id = ${alias}.recipient_user_id AND recipient.active = 1)
    ${scoped ? `AND EXISTS (SELECT 1 FROM surf_destinations d
      WHERE d.user_id=${alias}.recipient_user_id AND d.channel=${alias}.channel
      AND ${ticketParticipant(message.target_type === 'ticket','d.user_id')}
      AND d.address=${alias}.address AND d.address=? AND d.active=1)` : ''}`;
  const approver = catalogEffectiveApproverSql('r');
  if (message.event_id.startsWith('loan-ship:')) {
    if (!scoped) return '0';
    return `(${recipientActive} AND ${alias}.channel='email' AND ${alias}.target_type='ticket'
      AND EXISTS (SELECT 1 FROM surf_loans l JOIN tickets t ON t.id=l.parent
        JOIN catalog_requests r ON r.id=l.request_id AND r.ticket_id=t.id AND r.state='approved'
        WHERE t.id=${alias}.target_id AND t.merged_into_id IS NULL AND t.status IN ('open','pending')
        AND t.requester_id=${alias}.recipient_user_id AND r.requester_id=t.requester_id
        AND l.state='shipped' AND 'loan-ship:'||l.last_event=${alias}.event_id))`;
  }
  if (message.event_id.startsWith(guidancePrefix)) {
    if (!scoped) return '0';
    return `(${recipientActive} AND ${alias}.channel='email' AND ${alias}.target_type='ticket'
      AND EXISTS (SELECT 1 FROM delivery_events e JOIN tickets t ON t.id=e.aggregate_id JOIN users u ON u.id=t.requester_id
        WHERE e.id=${alias}.event_id AND t.id=${alias}.target_id AND u.id=${alias}.recipient_user_id
          AND ${guidanceCurrent}))`;
  }
  if (message.event_id.startsWith(surveyAlertPrefix)) {
    if (!scoped) return '0';
    return `(${recipientActive} AND ${alias}.channel='email' AND ${alias}.target_type='ticket'
      AND EXISTS (SELECT 1 FROM users u WHERE u.id=${alias}.recipient_user_id AND ${surveyMailAdmin})
      AND EXISTS (SELECT 1 FROM ticket_surveys s WHERE s.ticket_id=${alias}.target_id
        AND s.rating IN (1,2) AND ${alias}.event_id='${surveyAlertPrefix}' || s.ticket_id))`;
  }
  if (['catalog.requested', 'catalog.approval_required'].includes(message.event_type ?? '')) {
    return `(${recipientActive} AND EXISTS (
      SELECT 1 FROM catalog_requests r
      JOIN users approver ON approver.id = (${approver})
        AND approver.active = 1 AND approver.role IN ('agent','admin')
      WHERE r.id = ${alias}.target_id AND r.requester_id<>${alias}.recipient_user_id
        AND ${approvalIndependent('r', `${alias}.recipient_user_id`, approver)}
        ${scoped ? `AND (r.route_json IS NULL OR ${alias}.channel<>'email' OR EXISTS (
          SELECT 1 FROM surf_valid_approval_messages valid WHERE valid.id=${alias}.id))
          AND (r.route_json IS NULL OR instr(${alias}.dedupe_key,
          'catalog-approval:' || r.id || ':workflow:' || r.content_version || ':' || r.step_index || ':' || r.workflow_state || ':')=1)` : ''}
        AND (${alias}.recipient_user_id = approver.id OR EXISTS (
          SELECT 1 FROM catalog_approval_delegations d
          JOIN users delegate ON delegate.id = d.delegate_id
          WHERE d.delegator_id = approver.id
            AND d.delegate_id = ${alias}.recipient_user_id AND d.state = 'active'
            AND delegate.active = 1 AND delegate.role IN ('agent','admin')
            AND d.starts_at <= ${at} AND d.ends_at >= ${at}
        ))
    ))`;
  }
  if (message.target_type === 'ticket') {
    if (scoped && message.event_id.startsWith(followupPrefix)) {
      return `(${recipientActive} AND ${alias}.channel='email' AND EXISTS (
        SELECT 1 FROM tickets t JOIN users u ON u.id=${alias}.recipient_user_id
        JOIN delivery_events e ON e.id=${alias}.event_id AND e.aggregate_id=t.id
        WHERE t.id=${alias}.target_id AND ${followupCurrent}))`;
    }
    if (scoped && message.event_type==='ticket.reply.public') {
      const reminder = message.event_id.startsWith(reminderPrefix);
      const staffRecipient = `(${staffTicket} AND ${replyAudience})`;
      // Staff-authored answers to the requester and legacy tickets retain
      // their ordinary visibility rules.
      const allowed = reminder
        ? `${alias}.channel='email' AND ${reminderCurrent} AND ${staffRecipient}`
        : `e.actor_id<>t.requester_id OR NOT EXISTS (SELECT 1 FROM surf_incidents WHERE ticket_id=t.id)
           OR ${staffRecipient}`;
      return `(${recipientActive} AND EXISTS (
        SELECT 1 FROM tickets t JOIN users u ON u.id=${alias}.recipient_user_id
        JOIN delivery_events e ON e.id=${alias}.event_id AND e.aggregate_id=t.id
        WHERE t.id=${alias}.target_id AND u.active=1 AND ${visibleTicket} AND (${allowed})
      ))`;
    }
    const access = message.event_id.startsWith('contract-alert:') ? `(t.group_id='platform' AND ${staffTicket})`
      : message.event_id.startsWith('assist-human:') ? staffTicket : visibleTicket;
    return `(${recipientActive} AND EXISTS (
      SELECT 1 FROM tickets t JOIN users u ON u.id = ${alias}.recipient_user_id
      WHERE t.id = ${alias}.target_id AND u.active = 1 AND ${access}
      ${scoped && message.event_id.startsWith('ticket-status:') ? `AND NOT EXISTS (
        SELECT 1 FROM delivery_events evt JOIN catalog_requests r ON r.ticket_id=t.id
        WHERE evt.id=${alias}.event_id AND json_extract(evt.payload,'$.status')='resolved'
          AND (t.merged_into_id IS NOT NULL OR t.status NOT IN ('resolved','closed')
            OR r.requester_id<>t.requester_id OR r.state<>'approved' OR EXISTS (
              SELECT 1 FROM delivery_events newer WHERE newer.aggregate_id=t.id AND newer.id LIKE 'ticket-status:%'
                AND newer.rowid>evt.rowid AND json_extract(newer.payload,'$.status') IN ('open','pending')
            )))` : ''}
    ))`;
  }
  return `(${recipientActive} AND EXISTS (
    SELECT 1 FROM catalog_requests r JOIN users u ON u.id = ${alias}.recipient_user_id
    WHERE r.id = ${alias}.target_id AND u.active = 1 AND (
      r.requester_id = u.id OR u.role = 'admin'
      OR (r.route_json IS NULL AND u.role IN ('agent','admin') AND (
        r.manager_id = u.id
        OR EXISTS (SELECT 1 FROM catalog_owners o
          WHERE o.item_id = r.item_id AND o.approver_id = u.id AND o.approver_id = r.owner_id)
      ))
    )
  ))`;
}

function messageAuthorizationArgs(message: MessageRow, now: string, scoped: boolean) {
  const args = scoped ? [message.address] : [];
  if (scoped && message.event_id.startsWith(reminderPrefix)) args.push(now);
  if (scoped && message.event_id.startsWith(followupPrefix)) args.push(waitCutoff(now));
  if (['catalog.requested', 'catalog.approval_required'].includes(message.event_type ?? '')) args.push(now, now);
  return args;
}

async function messageAuthorized(db: Db, message: MessageRow, now: string, scoped: boolean) {
  return Boolean(await db.prepare(`SELECT 1 AS ok FROM delivery_messages m
    WHERE m.id = ? AND ${messageAuthorizationSql(message, 'm', '?',scoped)}`)
    .bind(message.id, ...messageAuthorizationArgs(message, now,scoped)).first());
}

function waitingStatus(message: MessageRow) {
  return message.status === 'pending' ? 'pending' : 'retry';
}

async function commitDelivered(
  db: Db, message: MessageRow, consumer: string, now: string, detail: Record<string, unknown>, scoped: boolean,
) {
  const attempt = message.attempts + 1;
  const sinkId = `sink:${message.id}`;
  const authorized = messageAuthorizationSql(message, 'm', '?',scoped);
  const authorizedArgs = messageAuthorizationArgs(message, now,scoped);
  // For guidance require this very batch to have inserted the authorized
  // receipt. No change can interleave, and the full eligibility predicate
  // need not be nested again under the status UPDATE (SQLite depth limit).
  const guidance = scoped && message.event_id.startsWith(guidancePrefix);
  const confirm = guidance ? 'changes()=1' :
    `EXISTS (SELECT 1 FROM delivery_messages m WHERE m.id = ? AND ${authorized})`;
  const allowed = channelAllowedSql('m.channel');
  const stillAllowed = channelAllowedSql('delivery_messages.channel');
  const result = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO delivery_sink
      (id,message_id,channel,address,subject,body,detail,created_at)
      SELECT ?,?,?,?,?,?,?,? FROM delivery_messages m
      WHERE m.id = ? AND m.status = 'processing' AND m.lease_owner = ?
        AND (m.lease_until IS NULL OR m.lease_until > ?)
        AND ${allowed.sql}
        AND ${authorized}`).bind(
      sinkId, message.id, message.channel, message.address, message.subject, message.body,
      JSON.stringify(detail), now, message.id, consumer, now, ...authorizedArgs,
    ),
    db.prepare(`UPDATE delivery_messages SET status = 'delivered',attempts = ?,delivered_at = ?,
      lease_owner = NULL,lease_until = NULL,last_error = NULL,updated_at = ?
      WHERE id = ? AND status = 'processing' AND lease_owner = ?
        AND (lease_until IS NULL OR lease_until > ?)
        AND ${stillAllowed.sql}
        AND EXISTS (SELECT 1 FROM delivery_sink WHERE id = ? AND message_id = ?)
        AND ${confirm}`).bind(
      attempt, now, now, message.id, consumer, now, sinkId, message.id,
      ...(guidance ? [] : [message.id,...authorizedArgs]),
    ),
    db.prepare(`INSERT INTO delivery_attempts(message_id,attempt,consumer_id,outcome,detail,occurred_at)
      SELECT ?,?,?, 'delivered',?,?
      WHERE EXISTS (SELECT 1 FROM delivery_messages WHERE id = ? AND status = 'delivered'
        AND attempts = ? AND delivered_at = ? AND lease_owner IS NULL)
        AND EXISTS (SELECT 1 FROM delivery_sink WHERE id = ? AND message_id = ?)
        AND NOT EXISTS (SELECT 1 FROM delivery_attempts
          WHERE message_id = ? AND attempt = ? AND outcome = 'delivered')`).bind(
      message.id, attempt, consumer, JSON.stringify(detail), now,
      message.id, attempt, now, sinkId, message.id, message.id, attempt,
    ),
    ...(guidance ? resolveGuidance(db,message.id,now) : []),
    // Refused by a stop: back to waiting in the same transaction, without an attempt.
    db.prepare(`UPDATE delivery_messages SET status = ?,lease_owner = NULL,lease_until = NULL,updated_at = ?
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND NOT (${stillAllowed.sql})`).bind(
      waitingStatus(message), message.updated_at, message.id, consumer,
    ),
  ]);
  if (result[1]?.meta.changes === 1) return 'delivered';
  return result.at(-1)?.meta.changes === 1 ? 'stopped' : 'refused';
}

function authorizationFailure(message: MessageRow) {
  if (message.event_id.startsWith(guidancePrefix)) {
    return {error:'受付内容・担当者・連絡先または通知条件が変わったため案内を停止しました。',reason:'incident_guidance_expired'};
  }
  if (message.event_id.startsWith(surveyAlertPrefix)) {
    return { error:'管理者権限・通知設定・宛先を確認できないため低評価通知を停止しました。', reason:'survey_admin_changed' };
  }
  if (message.event_id.startsWith(followupPrefix)) {
    return {error:'返信・状態・宛先または通知設定の変更により、古い案内の配送を停止しました。',reason:'incident_followup_expired'};
  }
  if (message.event_id.startsWith(reminderPrefix)) {
    return {
      error: '返信状況・担当・通知設定の変更または対象日の経過により再通知を停止しました。',
      reason: 'reply_reminder_expired',
    };
  }
  if (['catalog.requested', 'catalog.approval_required'].includes(message.event_type ?? '')) {
    return {
      error: '承認権限が変更または失効したため、待機中の承認依頼を配送しませんでした。',
      reason: 'approval_authority_changed',
    };
  }
  return {
    error: '対象の閲覧権限が変更または失効したため、待機中の通知を配送しませんでした。',
    reason: 'recipient_authorization_changed',
  };
}

async function finishFailed(
  db: Db, message: MessageRow, consumer: string, now: string, error: string, maxAttempts: number,
) {
  const attempt = message.attempts + 1;
  const outcome: 'retry' | 'failed' = attempt >= maxAttempts ? 'failed' : 'retry';
  const next = outcome === 'retry'
    ? new Date(Date.parse(now) + nextBackoff(attempt)).toISOString() : now;
  const clean = error.slice(0, 1000);
  const update = await db.prepare(`UPDATE delivery_messages SET status = ?,attempts = ?,
    next_attempt_at = ?,lease_owner = NULL,lease_until = NULL,last_error = ?,updated_at = ?
    WHERE id = ? AND status = 'processing' AND lease_owner = ?
      AND (lease_until IS NULL OR lease_until > ?)`).bind(
    outcome, attempt, next, clean, now, message.id, consumer, now,
  ).run();
  if (update.meta.changes === 1) {
    await db.prepare(`INSERT INTO delivery_attempts(message_id,attempt,consumer_id,outcome,detail,occurred_at)
      VALUES (?,?,?,?,?,?)`).bind(
      message.id, attempt, consumer, outcome,
      JSON.stringify({ error: clean, nextAttemptAt: next }), now,
    ).run();
  }
  return outcome;
}

// A queued notification keeps the recipient chosen when the event was created,
// but that person may have been deactivated, removed from the target group,
// handed over, demoted or have an expired/cancelled delegation before the
// message is claimed. Do not send the queued copy in that case; retain the
// message and its attempt history so operators can audit the suppression.
async function suppressMessage(
  db: Db, message: MessageRow, consumer: string, now: string, reason: string,
  code = 'approval_authority_changed',
) {
  const attempt = message.attempts + 1;
  const clean = reason.slice(0, 1000);
  const update = await db.prepare(`UPDATE delivery_messages SET status = 'failed',attempts = ?,
    next_attempt_at = ?,lease_owner = NULL,lease_until = NULL,last_error = ?,updated_at = ?
    WHERE id = ? AND status = 'processing' AND lease_owner = ?
      AND (lease_until IS NULL OR lease_until > ?)`).bind(
    attempt, now, clean, now, message.id, consumer, now,
  ).run();
  if (update.meta.changes === 1) {
    await db.prepare(`INSERT INTO delivery_attempts(message_id,attempt,consumer_id,outcome,detail,occurred_at)
      VALUES (?,?,?,?,?,?)`).bind(
      message.id, attempt, consumer, 'failed',
      JSON.stringify({ error: clean, suppressed: true, reason: code }), now,
    ).run();
  }
}

export async function processDeliveryMessages(db: Db, options: DeliveryCycleOptions = {}) {
  const now = nowIso(options.now);
  const consumer = options.consumer ?? `delivery-${crypto.randomUUID()}`;
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const maxAttempts = Math.max(1, Math.min(20, options.maxAttempts ?? 5));
  const leaseMs = Math.max(1_000, options.leaseMs ?? 60_000);
  const leaseUntil = new Date(Date.parse(now) + leaseMs).toISOString();
  const queueAllowed = channelAllowedSql('m.channel');
  const queue = await rows<MessageRow>(db.prepare(`SELECT m.id,m.event_id,m.channel,m.recipient_user_id,
    m.recipient_name,m.address,m.subject,m.body,m.target_type,m.target_id,m.target_label,m.status,m.attempts,
    m.next_attempt_at,m.lease_owner,m.lease_until,m.last_error,m.delivered_at,m.created_at,m.updated_at,
    e.event_type AS event_type,e.created_at AS event_created_at
    FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
    WHERE ${queueAllowed.sql}
      AND ((m.status IN ('pending','retry') AND m.next_attempt_at <= ?)
        OR (m.status = 'processing' AND (m.lease_until IS NULL OR m.lease_until <= ?)))
    ORDER BY m.next_attempt_at,m.id LIMIT ?`).bind(now, now, limit));
  let claimed = 0;
  let delivered = 0;
  let retried = 0;
  let failed = 0;
  let suppressed = 0;
  const scoped = queue.length > 0 && await companyDelivery(db);
  const claimAllowed = channelAllowedSql('delivery_messages.channel');
  for (const message of queue) {
    const claim = await db.prepare(`UPDATE delivery_messages SET status = 'processing',
      lease_owner = ?,lease_until = ?,updated_at = ?
      WHERE id = ? AND ${claimAllowed.sql}
        AND ((status IN ('pending','retry') AND next_attempt_at <= ?)
          OR (status = 'processing' AND (lease_until IS NULL OR lease_until <= ?)))`).bind(
      consumer, leaseUntil, now, message.id, now, now,
    ).run();
    if (claim.meta.changes !== 1) continue;
    claimed += 1;
    const restoreMessage = () => db.prepare(`UPDATE delivery_messages SET status = ?,
      lease_owner = NULL,lease_until = NULL,updated_at = ?
      WHERE id = ? AND status = 'processing' AND lease_owner = ?`).bind(
      waitingStatus(message), message.updated_at, message.id, consumer,
    ).run();
    if (await isExternalStopped(db, message.channel, '')) {
      await restoreMessage();
      continue;
    }
    if (!await messageAuthorized(db, message, now,scoped)) {
      const denied = authorizationFailure(message);
      await suppressMessage(db, message, consumer, now, denied.error, denied.reason);
      suppressed += 1;
      continue;
    }
    if (await isExternalStopped(db, message.channel, '')) {
      await restoreMessage();
      continue;
    }
    try {
      const custom = options.transport ? await options.transport(message) : {};
      const detail = {
        mode: message.channel === 'email' ? 'local-mailbox' : `local-${message.channel}`,
        external: false,
        targetType: message.target_type,
        targetId: message.target_id,
        ...custom.detail,
      };
      const saved = await commitDelivered(db, message, consumer, now, detail,scoped);
      if (saved === 'delivered') {
        delivered += 1;
        continue;
      }
      if (saved === 'stopped') continue;
      // The final authorization and lease guard rejected the write. Record a
      // suppression only while this consumer still owns an unexpired lease;
      // otherwise leave the message to the consumer that took it over.
      if (!await messageAuthorized(db, message, now,scoped)) {
        const denied = authorizationFailure(message);
        await suppressMessage(db, message, consumer, now, denied.error, denied.reason);
        suppressed += 1;
      }
    } catch (error) {
      const outcome = await finishFailed(
        db, message, consumer, now, error instanceof Error ? error.message : String(error), maxAttempts,
      );
      if (outcome === 'failed') failed += 1;
      else retried += 1;
    }
  }
  return { claimed, delivered, retried, failed, suppressed, consumer };
}

function simulateWorkJob(job: WorkJobRow, now: string) {
  if (job.payload && parseObject(job.payload).failOnce === true && job.attempts === 1) {
    throw new HttpError(503, 'SIMULATED_TRANSIENT_FAILURE', 'ローカル模擬作業で一時的な失敗を発生させました。');
  }
  const output: Record<WorkJobKind, string[]> = {
    account_provision: ['アカウント定義を確認', 'ローカル台帳へ模擬発行を記録', '利用者へ模擬通知を記録'],
    device_prepare: ['資産と貸与先を確認', 'ローカル台帳へ模擬割当を記録', '受け取り案内を模擬記録'],
    access_grant: ['対象システムと権限を確認', 'ローカル権限表へ模擬付与を記録', '監査用結果を記録'],
    local_notice: ['宛先と公開範囲を確認', 'ローカル送信口へ模擬通知を記録', '重複がないことを確認'],
  };
  return {
    external: false,
    mode: 'localhost-d1-simulation',
    jobId: job.id,
    ticketId: job.ticket_id,
    kind: job.kind,
    summary: job.summary,
    steps: output[job.kind],
    checksumSource: job.request_hash,
    completedAt: now,
  };
}

async function workJobRow(db: Db, id: string) {
  return db.prepare(`SELECT j.id,j.ticket_id,j.kind,j.summary,j.payload,j.request_hash,j.state,
    j.created_by,j.approved_by,j.approval_reason,j.approved_at,j.attempts,j.max_attempts,
    j.next_attempt_at,j.lease_owner,j.lease_until,j.last_error,j.result_event_id,j.completed_at,
    j.version,j.created_at,j.updated_at,
    t.number AS ticket_number,t.title AS ticket_title,t.kind AS ticket_kind,t.status AS ticket_status,
    t.group_id AS ticket_group_id,t.requester_id AS ticket_requester_id
    FROM delivery_work_jobs j JOIN tickets t ON t.id = j.ticket_id WHERE j.id = ?`).bind(id)
    .first<WorkJobRow>();
}

async function executeClaimedWorkJob(
  db: Db, job: WorkJobRow, consumer: string, now: string, executorId: string,
  transport?: WorkJobTransport,
) {
  let result: Record<string, unknown>;
  try {
    result = transport ? await transport(job) : simulateWorkJob(job, now);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const outcome: 'retry' | 'failed' = job.attempts >= job.max_attempts ? 'failed' : 'retry';
    const next = outcome === 'retry'
      ? new Date(Date.parse(now) + nextBackoff(job.attempts)).toISOString() : now;
    await db.batch([
      db.prepare(`INSERT INTO delivery_work_job_events(job_id,kind,actor_id,detail,occurred_at)
        SELECT ?, 'failed', ?, json_object('error',?,'nextAttemptAt',?), ?
        WHERE EXISTS (SELECT 1 FROM delivery_work_jobs WHERE id = ? AND state = 'running' AND lease_owner = ?)`).bind(
        job.id, executorId, message.slice(0, 1000), next, now, job.id, consumer,
      ),
      db.prepare(`UPDATE delivery_work_jobs SET state = ?,next_attempt_at = ?,lease_owner = NULL,
        lease_until = NULL,last_error = ?,updated_at = ?,version = version + 1
        WHERE id = ? AND state = 'running' AND lease_owner = ?`).bind(
        outcome, next, message.slice(0, 1000), now, job.id, consumer,
      ),
    ]);
    return { state: outcome, error: message };
  }
  const checksum = await digest(JSON.stringify(result));
  const detail = {
    jobId: job.id,
    ticketId: job.ticket_id,
    resultChecksum: checksum,
    external: false,
    mode: 'localhost-d1-simulation',
  };
  const statements = [
    db.prepare(`INSERT OR IGNORE INTO operations
      (event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      SELECT ?,?,?, 'work.job.execute',?,?,?,?,?
      WHERE EXISTS (SELECT 1 FROM delivery_work_jobs WHERE id = ? AND state = 'running' AND lease_owner = ?)`).bind(
      job.result_event_id, executorId, job.result_event_id, job.ticket_id, job.request_hash,
      JSON.stringify(detail), `work-job:${job.id}`, now, job.id, consumer,
    ),
    db.prepare(`INSERT OR IGNORE INTO delivery_work_job_results
      (id,job_id,ticket_id,event_id,kind,summary,result,checksum,executed_by,executed_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS (
        SELECT 1 FROM operations o WHERE o.event_id = ?
      ) AND EXISTS (SELECT 1 FROM delivery_work_jobs WHERE id = ? AND state = 'running' AND lease_owner = ?)`).bind(
      job.result_event_id, job.id, job.ticket_id, job.result_event_id, job.kind, job.summary,
      JSON.stringify(result), checksum, executorId, now, job.result_event_id, job.id, consumer,
    ),
    db.prepare(`INSERT INTO delivery_work_job_events(job_id,kind,actor_id,detail,occurred_at)
      SELECT ?, 'succeeded', ?, json_object('resultChecksum',?,'external',0), ?
      WHERE EXISTS (SELECT 1 FROM delivery_work_jobs WHERE id = ? AND state = 'running' AND lease_owner = ?)`).bind(
      job.id, executorId, checksum, now, job.id, consumer,
    ),
    db.prepare(`UPDATE delivery_work_jobs SET state = 'succeeded',lease_owner = NULL,lease_until = NULL,
      last_error = NULL,completed_at = ?,updated_at = ?,version = version + 1
      WHERE id = ? AND state = 'running' AND lease_owner = ?`).bind(
      now, now, job.id, consumer,
    ),
  ];
  await db.batch(statements);
  return { state: 'succeeded', checksum, result };
}

async function claimWorkJob(db: Db, job: WorkJobRow, consumer: string, now: string, leaseMs: number) {
  const leaseUntil = new Date(Date.parse(now) + leaseMs).toISOString();
  const claim = await db.prepare(`UPDATE delivery_work_jobs SET state = 'running',attempts = attempts + 1,
    lease_owner = ?,lease_until = ?,updated_at = ?,version = version + 1
    WHERE id = ? AND ((state = 'approved' AND next_attempt_at <= ?)
      OR (state = 'running' AND (lease_until IS NULL OR lease_until <= ?)))`).bind(
    consumer, leaseUntil, now, job.id, now, now,
  ).run();
  // The state trigger inserts an outbox event, so D1 reports more than one
  // changed row for a successful claim. Zero means another consumer won.
  if (claim.meta.changes === 0) return null;
  return workJobRow(db, job.id);
}

export async function processWorkJobs(db: Db, options: DeliveryCycleOptions = {}) {
  const now = nowIso(options.now);
  const consumer = options.consumer ? `jobs-${options.consumer}` : `jobs-${crypto.randomUUID()}`;
  const limit = Math.max(1, Math.min(100, options.limit ?? 20));
  const leaseMs = Math.max(1_000, options.leaseMs ?? 60_000);
  const queue = await rows<WorkJobRow>(db.prepare(`SELECT j.id,j.ticket_id,j.kind,j.summary,j.payload,
    j.request_hash,j.state,j.created_by,j.approved_by,j.approval_reason,j.approved_at,j.attempts,
    j.max_attempts,j.next_attempt_at,j.lease_owner,j.lease_until,j.last_error,j.result_event_id,
    j.completed_at,j.version,j.created_at,j.updated_at,
    t.number AS ticket_number,t.title AS ticket_title,t.kind AS ticket_kind,t.status AS ticket_status,
    t.group_id AS ticket_group_id,t.requester_id AS ticket_requester_id
    FROM delivery_work_jobs j JOIN tickets t ON t.id = j.ticket_id
    WHERE (j.state = 'approved' AND j.next_attempt_at <= ?)
      OR (j.state = 'running' AND (j.lease_until IS NULL OR j.lease_until <= ?))
    ORDER BY j.next_attempt_at,j.id LIMIT ?`).bind(now, now, limit));
  let claimed = 0;
  let succeeded = 0;
  let failed = 0;
  for (const candidate of queue) {
    const job = await claimWorkJob(db, candidate, consumer, now, leaseMs);
    if (!job) continue;
    claimed += 1;
    try {
      const outcome = await executeClaimedWorkJob(
        db, job, consumer, now, job.approved_by ?? job.created_by, options.jobTransport,
      );
      if (outcome.state === 'succeeded') succeeded += 1;
      else failed += 1;
    } catch (error) {
      failed += 1;
      await db.prepare(`UPDATE delivery_work_jobs SET state = 'retry',next_attempt_at = ?,lease_owner = NULL,
        lease_until = NULL,last_error = ?,updated_at = ?,version = version + 1
        WHERE id = ? AND state = 'running' AND lease_owner = ?`).bind(
        new Date(Date.parse(now) + nextBackoff(job.attempts)).toISOString(),
        (error instanceof Error ? error.message : String(error)).slice(0, 1000),
        now, job.id, consumer,
      ).run();
    }
  }
  return { claimed, succeeded, failed, consumer };
}

export async function processDeliveryCycle(db: Db, options: DeliveryCycleOptions = {}) {
  const now = nowIso(options.now);
  const consumer = options.consumer ?? crypto.randomUUID();
  const fanout = await fanoutDeliveryEvents(db, { now, consumer: `fanout-${consumer}`, limit: options.limit });
  const notifications = await processDeliveryMessages(db, {
    ...options, now, consumer: `messages-${consumer}`,
  });
  const jobs = await processWorkJobs(db, {
    ...options, now, consumer: `work-${consumer}`,
  });
  return { fanout, notifications, jobs, consumer };
}

export async function deliveryScheduled(db: Db, options: DeliveryCycleOptions = {}) {
  return processDeliveryCycle(db, options);
}

function preferenceDefaults(kind: NotificationKind) {
  return defaults[kind];
}

async function preferenceRows(ctx: Context) {
  const stored = await rows<{ kind: NotificationKind; email: number; slack: number; teams: number; version: number }>(
    statement(ctx, `SELECT kind,email,slack,teams,version FROM delivery_preferences WHERE user_id = ?`,
      ctx.actor.id),
  );
  const map = new Map(stored.map((row) => [row.kind, row]));
  return notificationKinds.map((kind) => {
    const row = map.get(kind);
    const fallback = preferenceDefaults(kind);
    return {
      kind,
      label: notificationLabels[kind],
      email: Boolean(row ? row.email : fallback.email),
      slack: Boolean(row ? row.slack : fallback.slack),
      teams: Boolean(row ? row.teams : fallback.teams),
      version: row?.version ?? 0,
      customized: Boolean(row),
    };
  });
}

export async function notificationPreferencesRead(ctx: Context) {
  const destinations = await rows<{ channel: DeliveryChannel; address: string; active: number }>(
    statement(ctx, `SELECT channel,address,active FROM ${ctx.company ? 'surf_destinations' : 'delivery_destinations'} WHERE user_id = ?
      ORDER BY channel`, ctx.actor.id),
  );
  return json({
    kinds: notificationKinds,
    preferences: await preferenceRows(ctx),
    destinations: destinations.map((destination) => ({
      channel: destination.channel,
      address: destination.address,
      active: Boolean(destination.active),
      mode: destination.channel === 'email' ? 'local-mailbox' : 'local-chat',
    })),
    note: 'メール・Slack・Teams は localhost の模擬宛先だけを使用します。',
  });
}

interface PreferenceInput {
  kind: NotificationKind;
  email: number;
  slack: number;
  teams: number;
}

export async function notificationPreferencesUpdate(ctx: Context) {
  const body = await jsonInput(ctx.request, ['preferences', 'kind', 'email', 'slack', 'teams', 'version']);
  const incoming: unknown[] = Array.isArray(body.preferences)
    ? body.preferences : body.kind !== undefined ? [body] : [];
  if (incoming.length === 0) return invalid('通知設定を指定してください。');
  if (incoming.length > notificationKinds.length) return invalid('通知設定の件数を確認してください。');
  const before = await preferenceRows(ctx);
  const beforeMap = new Map(before.map((row) => [row.kind, row]));
  const seen = new Set<NotificationKind>();
  const normalized: PreferenceInput[] = [];
  for (const raw of incoming) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return invalid('通知設定の形式を確認してください。');
    }
    const item = raw as Record<string, unknown>;
    if (Object.keys(item).some((key) => !['kind', 'email', 'slack', 'teams', 'version'].includes(key))) {
      return invalid('通知設定の項目を確認してください。');
    }
    const kind = choice(item.kind, notificationKinds);
    if (seen.has(kind)) return invalid('同じ通知種別が重複しています。');
    seen.add(kind);
    const current = beforeMap.get(kind);
    normalized.push({
      kind,
      email: item.email === undefined ? Number(Boolean(current?.email)) : flag(item.email, 'メール通知'),
      slack: item.slack === undefined ? Number(Boolean(current?.slack)) : flag(item.slack, 'Slack通知'),
      teams: item.teams === undefined ? Number(Boolean(current?.teams)) : flag(item.teams, 'Teams通知'),
    });
  }
  const result = await commit(ctx, {
    action: 'notification.preference.update',
    target: ctx.actor.id,
    input: normalized,
    gate: `SELECT 1 FROM users u WHERE ${activeActor}`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('before',?,'after',?)",
    detailArgs: [
      JSON.stringify(before.map((row) => ({ kind: row.kind, email: row.email, slack: row.slack, teams: row.teams }))),
      JSON.stringify(normalized.map((row) => ({ ...row, email: Boolean(row.email), slack: Boolean(row.slack), teams: Boolean(row.teams) }))),
    ],
    write: (event, now) => normalized.map((row) => statement(ctx, `INSERT INTO delivery_preferences
      (user_id,kind,email,slack,teams,version,updated_at)
      SELECT ?,?,?,?,?,1,? WHERE ${committed}
      ON CONFLICT(user_id,kind) DO UPDATE SET email = excluded.email,slack = excluded.slack,
        teams = excluded.teams,version = delivery_preferences.version + 1,updated_at = excluded.updated_at`,
    ctx.actor.id, row.kind, row.email, row.slack, row.teams, now, event)),
  });
  const current = await (await notificationPreferencesRead(ctx)).json() as Record<string, unknown>;
  return json({ ...result, ...current });
}

function messageTarget(row: {
  target_type: 'ticket' | 'catalog_request'; target_id: string; target_label: string;
  ticket_number?: number | null; ticket_title?: string | null; ticket_kind?: string | null;
  request_item_id?: string | null; request_title?: string | null;
}) {
  return {
    type: row.target_type,
    id: row.target_id,
    label: row.target_label,
    link: targetLink(row.target_type, row.target_id),
    ticket: row.ticket_number === undefined || row.ticket_number === null ? null : {
      id: row.target_id,
      number: row.ticket_number,
      kind: row.ticket_kind,
      title: row.ticket_title,
      label: ticketLabel({ kind: row.ticket_kind ?? 'incident', number: row.ticket_number }),
    },
    request: row.request_item_id ? {
      id: row.target_id,
      item_id: row.request_item_id,
      title: row.request_title,
    } : null,
  };
}

const deliveryNow = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

function catalogEffectiveApproverSql(alias: string) {
  return `CASE
    WHEN ${alias}.route_json IS NOT NULL AND ${alias}.workflow_state LIKE 'step-%'
      THEN ${sharedEffectiveApproverSql(alias)}
    WHEN ${alias}.route_json IS NULL AND ${alias}.state = 'manager' THEN ${alias}.manager_id
    WHEN ${alias}.route_json IS NULL AND ${alias}.state = 'owner' THEN ${alias}.owner_id
  END`;
}

const catalogApprovalVisibility = `(
  e.event_type NOT IN ('catalog.requested','catalog.approval_required')
  OR m.status = 'delivered' OR u.role = 'admin'
  OR EXISTS (SELECT 1 FROM users current_approver
    WHERE current_approver.id = ${catalogEffectiveApproverSql('cr')}
      AND current_approver.active = 1 AND current_approver.role IN ('agent','admin')
      AND (current_approver.id = m.recipient_user_id OR EXISTS (
        SELECT 1 FROM catalog_approval_delegations d
        WHERE d.delegator_id = current_approver.id AND d.delegate_id = m.recipient_user_id
          AND d.state = 'active' AND d.starts_at <= ${deliveryNow} AND d.ends_at >= ${deliveryNow}
          AND EXISTS (SELECT 1 FROM users delegate
            WHERE delegate.id = m.recipient_user_id AND delegate.active = 1
              AND delegate.role IN ('agent','admin'))))))`;

const messageSelect = `SELECT m.id,m.event_id,m.channel,m.recipient_user_id,m.recipient_name,m.address,
  m.subject,m.status,m.attempts,m.next_attempt_at,m.last_error,m.delivered_at,m.created_at,m.updated_at,
  m.target_type,m.target_id,m.target_label,e.event_type,e.aggregate_type,e.aggregate_id,
  e.created_at AS event_created_at,t.number AS ticket_number,t.title AS ticket_title,t.kind AS ticket_kind,
  cr.item_id AS request_item_id,rv.title AS request_title,
  json_extract(e.payload,'$.proposalId') AS proposal_id,json_extract(e.payload,'$.jobId') AS job_id
  FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
  JOIN users u ON ${activeActor}
  LEFT JOIN tickets t ON m.target_type = 'ticket' AND t.id = m.target_id
  LEFT JOIN catalog_requests cr ON m.target_type = 'catalog_request' AND cr.id = m.target_id
  LEFT JOIN catalog_revisions rv ON rv.item_id = cr.item_id AND rv.revision = cr.catalog_revision`;

const deliveryVisible = `((m.recipient_user_id = u.id OR u.role = 'admin' OR (u.role = 'agent' AND (
  (m.target_type = 'ticket' AND EXISTS (
    SELECT 1 FROM tickets vt JOIN memberships vm ON vm.group_id = vt.group_id
    WHERE vt.id = m.target_id AND vm.user_id = u.id))
  OR (m.target_type = 'catalog_request' AND EXISTS (
    SELECT 1 FROM catalog_requests vr WHERE vr.id = m.target_id AND (vr.manager_id = u.id OR vr.owner_id = u.id))))))
  AND ((m.event_id NOT LIKE 'assist-human:%' AND m.event_id NOT LIKE 'incident-reminder:%') OR EXISTS
    (SELECT 1 FROM tickets t WHERE t.id=m.target_id AND ${staffTicket}))
  AND (m.event_id NOT LIKE '${surveyAlertPrefix}%' OR u.role='admin')
  AND ${catalogApprovalVisibility})`;

function messageView(row: Record<string, unknown>) {
  return {
    id: row.id,
    event_id: row.event_id,
    event_type: String(row.event_id).startsWith(guidancePrefix) ? 'ticket.department.guidance'
      : String(row.event_id).startsWith(surveyAlertPrefix) ? 'ticket.survey.low' : row.event_type,
    channel: row.channel,
    recipient_user_id: row.recipient_user_id,
    recipient_name: row.recipient_name,
    address: row.address,
    subject: row.subject,
    status: row.status,
    attempts: row.attempts,
    next_attempt_at: row.next_attempt_at,
    last_error: row.last_error,
    delivered_at: row.delivered_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    target: messageTarget(row as never),
    can_retry: row.status === 'failed' || row.status === 'retry',
  };
}

export async function deliveryList(ctx: Context, url: URL) {
  const statusValue = url.searchParams.get('status');
  const channelValue = url.searchParams.get('channel');
  const status = statusValue === null || statusValue === '' || statusValue === 'all'
    ? null : choice(statusValue, deliveryStatuses);
  const channel = channelValue === null || channelValue === '' || channelValue === 'all'
    ? null : choice(channelValue, deliveryChannels);
  const term = field(url.searchParams.get('q') ?? '', '検索語', 100, 0);
  const targetId = field(url.searchParams.get('targetId') ?? '', '対象ID', 80, 0);
  const records = await rows<Record<string, unknown>>(statement(ctx, `${messageSelect}
    WHERE ${deliveryVisible}
    AND (? IS NULL OR m.status = ?)
    AND (? IS NULL OR m.channel = ?)
    AND (? = '' OR m.target_id = ?)
    AND (? = '' OR instr(lower(m.subject),lower(?)) > 0 OR instr(lower(m.target_label),lower(?)) > 0
      OR instr(lower(m.address),lower(?)) > 0)
    ORDER BY m.created_at DESC,m.id DESC LIMIT 101`,
  ctx.actor.id, status, status, channel, channel, targetId, targetId, term, term, term, term));
  const surveyAlerts = !targetId && !status && !channel && !term ? await recentSurveyAlerts(ctx) : undefined;
  return json({ messages: records.slice(0, 100).map(messageView), truncated: records.length > 100, surveyAlerts });
}

async function messageDetail(ctx: Context, id: string) {
  const record = await statement(ctx, `${messageSelect} WHERE ${deliveryVisible} AND m.id = ?`,
    ctx.actor.id, id).first<Record<string, unknown>>();
  if (!record) return null;
  const attempts = await rows<Record<string, unknown>>(statement(ctx, `SELECT id,attempt,consumer_id,
    outcome,detail,occurred_at FROM delivery_attempts WHERE message_id = ? ORDER BY id`, id));
  const event = await statement(ctx, `SELECT payload,dedupe_key,created_at FROM delivery_events
    WHERE id = ?`, String(record.event_id)).first<Record<string, unknown>>();
  return {
    message: messageView(record),
    attempts: attempts.map((attempt) => ({ ...attempt, detail: parseObject(String(attempt.detail)) })),
    event: event ? { ...event, payload: parseObject(String(event.payload)) } : null,
  };
}

export async function deliveryRead(ctx: Context, id: string) {
  const detail = await messageDetail(ctx, id);
  if (!detail) return missing();
  return json(detail);
}

export async function deliveryRetry(ctx: Context, id: string) {
  const current = await statement(ctx, `${messageSelect} WHERE ${deliveryVisible} AND m.id = ?`,
    ctx.actor.id, id).first<Record<string, unknown>>();
  if (!current) return missing();
  const result = await commit(ctx, {
    action: 'delivery.retry', target: id, input: [id, current.event_id, current.status],
    gate: `SELECT 1 FROM delivery_messages m JOIN users u ON ${activeActor}
      JOIN delivery_events e ON e.id = m.event_id
      LEFT JOIN catalog_requests cr ON m.target_type = 'catalog_request' AND cr.id = m.target_id
      WHERE m.id = ? AND m.status IN ('failed','retry') AND ${deliveryVisible}`,
    gateArgs: [ctx.actor.id, id],
    detail: "json_object('channel',?,'targetType',?,'targetId',?,'previousStatus',?)",
    detailArgs: [
      String(current.channel), String(current.target_type), String(current.target_id), String(current.status),
    ],
    write: (event, now) => [
      statement(ctx, `UPDATE delivery_messages SET status = 'pending',next_attempt_at = ?,
        lease_owner = NULL,lease_until = NULL,updated_at = ?
        WHERE id = ? AND status IN ('failed','retry') AND ${committed}`,
      now, now, id, event),
      statement(ctx, `INSERT INTO delivery_attempts(message_id,attempt,consumer_id,outcome,detail,occurred_at)
        SELECT ?,m.attempts + 1,?, 'requeued',json_object('operationEventId',?),?
        FROM delivery_messages m WHERE m.id = ? AND ${committed}`,
      id, `manual:${ctx.actor.id}`, event, now, id, event),
    ],
  });
  const detail = await messageDetail(ctx, id);
  return json({ ...result, ...detail, queued: !result.replay });
}

export async function deliveryEventRetry(ctx: Context, eventId: string) {
  const retryable = `FROM delivery_events e JOIN users u ON ${activeActor}
    WHERE e.id = ? AND (e.id NOT LIKE '${surveyAlertPrefix}%' OR u.role='admin')
    AND (u.role = 'admin' OR EXISTS (
      SELECT 1 FROM delivery_messages m WHERE m.event_id = e.id AND m.recipient_user_id = u.id)
      OR (e.aggregate_type = 'ticket' AND EXISTS (
        SELECT 1 FROM tickets t JOIN memberships mb ON mb.group_id = t.group_id
        WHERE t.id = e.aggregate_id AND mb.user_id = u.id)))`;
  const visible = await statement(ctx, `SELECT 1 ${retryable}`,ctx.actor.id,eventId).first();
  if (!visible) return missing();
  const result = await commit(ctx, {
    action: 'delivery.event.retry', target: eventId, input: [eventId],
    gate: `SELECT 1 ${retryable}`,
    gateArgs: [ctx.actor.id, eventId],
    detail: "json_object('eventId',?)", detailArgs: [eventId],
    write: (event, now) => [
      statement(ctx, `UPDATE delivery_messages SET status = 'pending',next_attempt_at = ?,
        lease_owner = NULL,lease_until = NULL,updated_at = ?
        WHERE event_id = ? AND status IN ('failed','retry') AND ${committed}`,
      now, now, eventId, event),
      statement(ctx, `INSERT INTO delivery_attempts(message_id,attempt,consumer_id,outcome,detail,occurred_at)
        SELECT m.id,m.attempts + 1,?, 'requeued',json_object('operationEventId',?,'eventRetry',1),?
        FROM delivery_messages m WHERE m.event_id = ? AND m.status = 'pending' AND ${committed}`,
      `manual:${ctx.actor.id}`, event, now, eventId, event),
    ],
  });
  return json({ ...result, queued: !result.replay });
}

// The scheduler, an explicit manual press and a replayed receipt all reach this
// endpoint, so the database must confirm the caller is still an active admin
// with the same live session before any of those paths can answer. The actor
// snapshot was read earlier in the request; without this check a demoted or
// revoked session could still drain work through the empty or replay branch.
async function currentAdmin(ctx: Context) {
  if (ctx.scheduler) {
    return Boolean(await statement(ctx, `SELECT 1 FROM surf_company c
      JOIN users su ON su.id = 'system-scheduler'
      WHERE c.singleton = 1 AND c.company = ? AND c.run = ? AND ? > CAST(unixepoch('subsec') * 1000 AS INTEGER)`,
    ctx.company?.id ?? '', ctx.company?.run ?? '', ctx.scheduler.expiresAt).first());
  }
  return Boolean(await statement(ctx, `SELECT 1 FROM users u
    JOIN local_sessions s ON s.user_id = u.id
    WHERE ${activeActor} AND u.role = 'admin' AND s.token = ?
      AND s.expires_at > unixepoch() AND u.authz_version = ?`,
  ctx.actor.id, ctx.session, ctx.actor.authz_version).first());
}

function emptyDeliveryCycle(consumer: string) {
  return {
    operationId: null,
    targetId: 'delivery:queue',
    replay: false,
    fanout: { events: 0, messages: 0, consumer: `fanout-${consumer}` },
    notifications: {
      claimed: 0, delivered: 0, retried: 0, failed: 0, suppressed: 0,
      consumer: `messages-${consumer}`,
    },
    jobs: { claimed: 0, succeeded: 0, failed: 0, consumer: `work-${consumer}` },
    consumer,
  };
}

export async function deliveryProcess(ctx: Context, now = new Date().toISOString()) {
  if (ctx.actor.role !== 'admin') return forbidden();
  let body: Record<string, unknown> = {};
  if ((ctx.request.headers.get('content-type') ?? '').includes('application/json')) {
    body = await jsonInput(ctx.request, ['limit', 'automatic']);
  }
  if (body.automatic !== undefined && typeof body.automatic !== 'boolean') {
    return invalid('自動実行の指定を確認してください。');
  }
  // Only the local scheduler sends automatic=true. An operator's explicit
  // 「キューを処理」 request omits it, so a zero-item manual press still leaves
  // exactly one operation record.
  const automatic = body.automatic === true;
  const limit = body.limit === undefined ? 50 : integer(body.limit, 1, 100);
  if (!await currentAdmin(ctx)) return forbidden();
  // A retried operation id returns the original receipt and never runs another
  // cycle. New work that arrived after the first call must wait for a new
  // operation id instead of being executed under the old permission.
  const replay = await replayed(ctx, 'delivery.process', [limit]);
  if (replay) return json(replay);
  const consumer = ctx.scheduler ? `scheduler-${ctx.correlation}` : `admin-${ctx.actor.id}`;
  const [reminders,followups,expiry,review] = await Promise.all([
    dueReminders(ctx,now),dueFollowups(ctx,now,limit),expiryCandidates(ctx,now,limit),dueReview(ctx,now,limit),
  ]);
  const awaiting = await statement(ctx, `SELECT
    EXISTS (SELECT 1 FROM delivery_events e WHERE (e.id NOT LIKE 'grant:%' OR e.created_at<=?) AND NOT EXISTS (
      SELECT 1 FROM delivery_event_dispatches d WHERE d.event_id = e.id)) AS events,
    EXISTS (SELECT 1 FROM delivery_messages m WHERE
      (m.status IN ('pending','retry') AND m.next_attempt_at <= ?)
      OR (m.status = 'processing' AND (m.lease_until IS NULL OR m.lease_until <= ?))) AS messages,
    EXISTS (SELECT 1 FROM delivery_work_jobs j WHERE
      (j.state = 'approved' AND j.next_attempt_at <= ?)
      OR (j.state = 'running' AND (j.lease_until IS NULL OR j.lease_until <= ?))) AS jobs`,
  now, now, now, now, now).first<{ events: number; messages: number; jobs: number }>();
  if (!review && !expiry.length && !followups.length && !reminders && !awaiting?.events && !awaiting?.messages && !awaiting?.jobs && automatic) {
    // A pure scheduler tick with nothing to deliver must not append audit
    // history or outbox rows. The next tick that actually changes state is
    // committed; explicit manual presses are always audited below.
    return json(emptyDeliveryCycle(consumer));
  }
  const result = await commit(ctx, {
    action: 'delivery.process', target: 'delivery:queue', input: [limit],
    gate: `SELECT 1 FROM ${actorSource(ctx)} WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: '?',
    detailArgs: [JSON.stringify({limit,reminderDay:reminders?.day,
      followupCandidates:followups.length || undefined})],
    write: event => [
      ...(review ? sendReview(ctx,review,event,now,limit):[]),
      ...(expiry.length ? [sendExpiry(ctx,expiry,event,now)] : []),
      ...(reminders ? [enqueueReminders(ctx,reminders,event,now,limit)] : []),
      ...(followups.length ? [recordFollowups(ctx,followups,event,now)] : []),
    ],
  });
  if (result.replay) return json(result);
  const cycle = await processDeliveryCycle(ctx.db, { limit, consumer, now });
  const expirySent=expiry.length ? await statement(ctx,`SELECT count(*) AS n FROM surf_expiry_mail m
    JOIN operations o ON o.event_id=m.event_id WHERE o.actor_id=? AND o.operation_id=?`,
    ctx.actor.id,result.operationId).first<number>('n') : 0;
  return json({ ...result, ...cycle, ...(expiry.length ? {expirySent} : {}) });
}

const proposalSelect = `SELECT p.id,p.ticket_id,p.template_id,p.state,p.created_by,p.adopted_by,p.adopted_at,
  p.skipped_by,p.skipped_at,p.decision_reason,p.approved_by,p.approved_at,p.approval_reason,
  p.executed_by,p.executed_at,p.execution_result,p.version,p.created_at,p.updated_at,
  t.number AS ticket_number,t.title AS ticket_title,t.kind AS ticket_kind,t.status AS ticket_status,
  t.group_id AS ticket_group_id,t.requester_id AS ticket_requester_id,
  requester.name AS requester_name,tpl.title AS template_title,tpl.advice AS template_advice,
  tpl.steps AS template_steps,tpl.execution_kind AS template_execution_kind,
  ${staffTicket} AS can_manage,run.id AS run_id,run.checksum AS run_checksum,
  run.event_id AS run_event_id,run.executed_at AS run_executed_at
  FROM ticket_support_proposals p JOIN tickets t ON t.id = p.ticket_id
  JOIN users requester ON requester.id = t.requester_id
  JOIN support_proposal_templates tpl ON tpl.id = p.template_id
  LEFT JOIN support_proposal_runs run ON run.proposal_id = p.id
  JOIN users u ON ${activeActor}`;

function proposalView(row: ProposalRow, actorId: string) {
  const canManage = row.can_manage === 1;
  return {
    id: row.id,
    ticket_id: row.ticket_id,
    template_id: row.template_id,
    state: row.state,
    title: row.template_title,
    advice: row.template_advice,
    steps: JSON.parse(row.template_steps) as string[],
    execution_kind: row.template_execution_kind,
    created_at: row.created_at,
    updated_at: row.updated_at,
    adopted_by: row.adopted_by,
    adopted_at: row.adopted_at,
    skipped_by: row.skipped_by,
    skipped_at: row.skipped_at,
    decision_reason: row.decision_reason,
    approved_by: row.approved_by,
    approved_at: row.approved_at,
    approval_reason: row.approval_reason,
    executed_by: row.executed_by,
    executed_at: row.executed_at,
    execution_result: parseObject(row.execution_result),
    run: row.run_id ? {
      id: row.run_id,
      checksum: row.run_checksum,
      event_id: row.run_event_id,
      executed_at: row.run_executed_at,
      link: targetLink('ticket', row.ticket_id),
    } : null,
    version: row.version,
    can_adopt: canManage && row.state === 'proposed',
    can_skip: canManage && row.state === 'proposed',
    can_approve: canManage && row.state === 'adopted'
      && row.adopted_by !== actorId && row.ticket_requester_id !== actorId,
    can_execute: canManage && row.state === 'approved' && row.ticket_requester_id !== actorId,
    external_execution: false,
    ticket: {
      id: row.ticket_id,
      number: row.ticket_number,
      label: ticketLabel({ kind: row.ticket_kind, number: row.ticket_number }),
      title: row.ticket_title,
      status: row.ticket_status,
      link: targetLink('ticket', row.ticket_id),
    },
  };
}

async function proposalHistory(ctx: Context, ticketId: string) {
  const records = await rows<{
    proposal_id: string; kind: string; actor_id: string | null; actor: string | null;
    reason: string; detail: string; occurred_at: string;
  }>(statement(ctx, `SELECT e.proposal_id,e.kind,e.actor_id,a.name AS actor,e.reason,e.detail,
    e.occurred_at FROM support_proposal_events e LEFT JOIN users a ON a.id = e.actor_id
    WHERE e.ticket_id = ?1 AND e.proposal_id IN (SELECT p.id FROM ticket_support_proposals p WHERE p.ticket_id = ?1)
    ORDER BY e.occurred_at,e.id`, ticketId));
  return records.map((record) => ({ ...record, detail: parseObject(record.detail) }));
}

async function proposalsForTicket(ctx: Context, ticketId: string) {
  const visible = await statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, ticketId).first();
  if (!visible) return null;
  const records = await rows<ProposalRow>(statement(ctx, `${proposalSelect}
    WHERE p.ticket_id = ? ORDER BY p.created_at,p.id`, ctx.actor.id, ticketId));
  const history = await proposalHistory(ctx, ticketId);
  return {
    proposals: records.map((row) => ({
      ...proposalView(row, ctx.actor.id),
      history: history.filter((entry) => entry.proposal_id === row.id),
    })),
  };
}

export async function ticketSupportProposals(ctx: Context, ticketId: string) {
  const result = await proposalsForTicket(ctx, ticketId);
  if (!result) return missing();
  return json(result);
}

async function proposalById(ctx: Context, id: string) {
  return statement(ctx, `${proposalSelect} WHERE p.id = ? AND ${visibleTicket}`,
    ctx.actor.id, id).first<ProposalRow>();
}

export async function supportProposalAction(
  ctx: Context, id: string, action: 'adopt' | 'skip' | 'approve' | 'execute',
) {
  const current = await proposalById(ctx, id);
  if (!current) return missing();
  const body = await jsonInput(ctx.request, action === 'execute' ? ['version']
    : action === 'approve' ? ['version', 'decision', 'reason'] : ['version', 'reason']);
  const version = integer(body.version, 1, 2_147_483_647);
  const reason = action === 'execute' ? ''
    : field(body.reason ?? '', action === 'skip' ? '見送り理由' : '理由', 600, 0);
  const decision = action === 'approve' ? choice(body.decision ?? 'approve', ['approve'] as const) : null;
  if (!current.can_manage) return forbidden();
  if (action === 'approve' && (current.adopted_by === ctx.actor.id
    || current.ticket_requester_id === ctx.actor.id)) {
    return forbidden();
  }
  if (action === 'execute' && current.ticket_requester_id === ctx.actor.id) return forbidden();

  const runId = crypto.randomUUID();
  const executedAt = new Date().toISOString();
  const resultObject = action === 'execute' ? {
    external: false,
    mode: 'localhost-d1-simulation',
    proposalId: current.id,
    ticketId: current.ticket_id,
    templateId: current.template_id,
    title: current.template_title,
    advice: current.template_advice,
    steps: JSON.parse(current.template_steps) as string[],
    executedAt,
  } : null;
  const checksum = resultObject ? await digest(JSON.stringify(resultObject)) : null;

  const gate = action === 'adopt' || action === 'skip'
    ? `SELECT 1 FROM ticket_support_proposals p JOIN tickets t ON t.id = p.ticket_id
      JOIN users u ON ${activeActor}
      WHERE p.id = ? AND p.version = ? AND p.state = 'proposed' AND ${staffTicket}`
    : action === 'approve'
      ? `SELECT 1 FROM ticket_support_proposals p JOIN tickets t ON t.id = p.ticket_id
        JOIN users u ON ${activeActor}
        WHERE p.id = ? AND p.version = ? AND p.state = 'adopted' AND ${staffTicket}
        AND p.adopted_by != u.id AND t.requester_id != u.id`
      : `SELECT 1 FROM ticket_support_proposals p JOIN tickets t ON t.id = p.ticket_id
        JOIN users u ON ${activeActor}
        WHERE p.id = ? AND p.version = ? AND p.state = 'approved' AND ${staffTicket}
        AND t.requester_id != u.id`;
  const state = action === 'adopt' ? 'adopted' : action === 'skip' ? 'skipped'
    : action === 'approve' ? 'approved' : 'executed';
  const eventKind = state;
  const result = await commit(ctx, {
    action: `support.proposal.${eventKind}`, target: id,
    input: [id, version, decision, reason],
    gate, gateArgs: [ctx.actor.id, id, version],
    detail: `json_object('ticketId',?,'proposalId',?,'fromState',?,'state',?,
      'decision',?,'resultChecksum',?,'external',0${reasonRecorded(reason)})`,
    detailArgs: [current.ticket_id, id, current.state, state, decision, checksum],
    write: (event, now) => {
      const statements: D1PreparedStatement[] = [];
      if (action === 'adopt') {
        statements.push(statement(ctx, `UPDATE ticket_support_proposals SET state = 'adopted',
          adopted_by = ?,adopted_at = ?,decision_reason = ?,version = version + 1,updated_at = ?
          WHERE id = ? AND ${committed}`, ctx.actor.id, now, reason, now, id, event));
      } else if (action === 'skip') {
        statements.push(statement(ctx, `UPDATE ticket_support_proposals SET state = 'skipped',
          skipped_by = ?,skipped_at = ?,decision_reason = ?,version = version + 1,updated_at = ?
          WHERE id = ? AND ${committed}`, ctx.actor.id, now, reason, now, id, event));
      } else if (action === 'approve') {
        statements.push(statement(ctx, `UPDATE ticket_support_proposals SET state = 'approved',
          approved_by = ?,approved_at = ?,approval_reason = ?,version = version + 1,updated_at = ?
          WHERE id = ? AND ${committed}`, ctx.actor.id, now, reason, now, id, event));
      } else {
        statements.push(statement(ctx, `UPDATE ticket_support_proposals SET state = 'executed',
          executed_by = ?,executed_at = ?,execution_result = ?,version = version + 1,updated_at = ?
          WHERE id = ? AND ${committed}`, ctx.actor.id, executedAt,
        JSON.stringify(resultObject), now, id, event));
        statements.push(statement(ctx, `INSERT INTO support_proposal_runs
          (id,proposal_id,ticket_id,event_id,kind,result,checksum,executed_by,executed_at)
          SELECT ?,?,?,?,?,?,?,?,? WHERE ${committed}`,
        runId, id, current.ticket_id, event, current.template_execution_kind,
        JSON.stringify(resultObject), checksum, ctx.actor.id, executedAt, event));
      }
      statements.push(statement(ctx, `INSERT INTO support_proposal_events
        (proposal_id,ticket_id,kind,actor_id,reason,detail,occurred_at)
        SELECT ?,?,?,?,?,?,? WHERE ${committed}`,
      id, current.ticket_id, eventKind, ctx.actor.id, reason,
      JSON.stringify({ operationEventId: event, checksum, external: false }), now, event));
      return statements;
    },
  });
  const updated = await proposalsForTicket(ctx, current.ticket_id);
  const proposal = updated?.proposals.find((entry) => entry.id === id) ?? null;
  return json({ ...result, proposal });
}

function workJobView(row: WorkJobRow, actorId: string) {
  const canManage = row.can_manage === 1;
  return {
    id: row.id,
    ticket_id: row.ticket_id,
    kind: row.kind,
    kind_label: workJobLabels[row.kind],
    summary: row.summary,
    payload: parseObject(row.payload),
    state: row.state,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    approved_by: row.approved_by,
    approved_by_name: row.approved_by_name,
    approval_reason: row.approval_reason,
    approved_at: row.approved_at,
    attempts: row.attempts,
    max_attempts: row.max_attempts,
    next_attempt_at: row.next_attempt_at,
    last_error: row.last_error,
    completed_at: row.completed_at,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    can_manage: canManage,
    can_approve: canManage && row.state === 'pending_approval'
      && row.created_by !== actorId && row.ticket_requester_id !== actorId,
    can_execute: canManage && row.state === 'approved',
    can_retry: canManage && (row.state === 'failed' || row.state === 'retry'),
    external_execution: false,
    result: row.result_id ? {
      id: row.result_id,
      event_id: row.result_event_id,
      result: parseObject(row.result_json),
      checksum: row.result_checksum,
      executed_by: row.result_executed_by,
      executed_at: row.result_executed_at,
      link: targetLink('ticket', row.ticket_id),
    } : null,
    ticket: {
      id: row.ticket_id,
      number: row.ticket_number,
      kind: row.ticket_kind,
      label: ticketLabel({ kind: row.ticket_kind, number: row.ticket_number }),
      title: row.ticket_title,
      status: row.ticket_status,
      group_id: row.ticket_group_id,
      requester_id: row.ticket_requester_id,
      link: targetLink('ticket', row.ticket_id),
    },
  };
}

const workJobSelect = `SELECT j.id,j.ticket_id,j.kind,j.summary,j.payload,j.request_hash,j.state,
  j.created_by,j.approved_by,j.approval_reason,j.approved_at,j.attempts,j.max_attempts,
  j.next_attempt_at,j.lease_owner,j.lease_until,j.last_error,j.result_event_id,j.completed_at,
  j.version,j.created_at,j.updated_at,creator.name AS created_by_name,approver.name AS approved_by_name,
  t.number AS ticket_number,t.title AS ticket_title,t.kind AS ticket_kind,t.status AS ticket_status,
  t.group_id AS ticket_group_id,t.requester_id AS ticket_requester_id,${staffTicket} AS can_manage,
  r.id AS result_id,r.result AS result_json,r.checksum AS result_checksum,
  r.executed_by AS result_executed_by,r.executed_at AS result_executed_at
  FROM delivery_work_jobs j JOIN tickets t ON t.id = j.ticket_id
  JOIN users creator ON creator.id = j.created_by
  LEFT JOIN users approver ON approver.id = j.approved_by
  LEFT JOIN delivery_work_job_results r ON r.job_id = j.id
  JOIN users u ON ${activeActor}`;

async function workJobDetail(ctx: Context, id: string) {
  const record = await statement(ctx, `${workJobSelect} WHERE j.id = ? AND ${visibleTicket}`,
    ctx.actor.id, id).first<WorkJobRow>();
  if (!record) return null;
  const history = await rows<Record<string, unknown>>(statement(ctx, `SELECT e.kind,e.actor_id,
    a.name AS actor,e.detail,e.occurred_at FROM delivery_work_job_events e
    LEFT JOIN users a ON a.id = e.actor_id WHERE e.job_id = ? ORDER BY e.id`, id));
  return {
    job: workJobView(record, ctx.actor.id),
    history: history.map((entry) => ({ ...entry, detail: parseObject(String(entry.detail)) })),
  };
}

export async function workJobRead(ctx: Context, id: string) {
  const detail = await workJobDetail(ctx, id);
  if (!detail) return missing();
  return json(detail);
}

export async function workJobList(ctx: Context, url: URL) {
  const stateValue = url.searchParams.get('state');
  const state = stateValue === null || stateValue === '' || stateValue === 'all'
    ? null : choice(stateValue, workJobStates);
  const ticketId = url.searchParams.get('ticketId');
  if (ticketId !== null && !/^[a-f0-9-]{36}$/.test(ticketId)) return invalid('チケットIDを確認してください。');
  const records = await rows<WorkJobRow>(statement(ctx, `${workJobSelect}
    WHERE ${visibleTicket} AND (? IS NULL OR j.state = ?) AND (? IS NULL OR j.ticket_id = ?)
    ORDER BY j.created_at DESC,j.id DESC LIMIT 101`,
  ctx.actor.id, state, state, ticketId, ticketId));
  return json({
    jobs: records.slice(0, 100).map((record) => workJobView(record, ctx.actor.id)),
    truncated: records.length > 100,
  });
}

export async function ticketWorkJobs(ctx: Context, ticketId: string) {
  const visible = await statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, ticketId).first();
  if (!visible) return missing();
  const records = await rows<WorkJobRow>(statement(ctx, `${workJobSelect}
    WHERE j.ticket_id = ? AND ${visibleTicket} ORDER BY j.created_at DESC,j.id DESC`,
  ctx.actor.id, ticketId));
  return json({ jobs: records.map((record) => workJobView(record, ctx.actor.id)) });
}

export async function workJobCreate(ctx: Context, ticketId: string) {
  const body = await jsonInput(ctx.request, ['kind', 'summary', 'payload']);
  const kind = choice(body.kind, workJobKinds);
  const summary = field(body.summary, '作業内容', 500);
  const payload = onlyDeclaredKeys(objectInput(body.payload, '作業入力', 6000), workJobPayloadKeys);
  const current = await statement(ctx, `SELECT t.id,t.requester_id,${staffTicket} AS can_manage
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`,
  ctx.actor.id, ticketId).first<{ id: string; requester_id: string; can_manage: number }>();
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  const requestHash = await digest(JSON.stringify([ticketId, kind, summary, payload]));
  const existing = await statement(ctx, `SELECT j.id FROM delivery_work_jobs j JOIN users u ON ${activeActor}
    WHERE j.ticket_id = ? AND j.kind = ? AND j.request_hash = ?
    AND j.state NOT IN ('rejected','cancelled')`, ctx.actor.id, ticketId, kind, requestHash)
    .first<{ id: string }>();
  if (existing) {
    const detail = await workJobDetail(ctx, existing.id);
    return json({ targetId: existing.id, operationId: null, replay: true, ...detail });
  }
  const id = crypto.randomUUID();
  const resultEventId = crypto.randomUUID();
  let result: Awaited<ReturnType<typeof commit>>;
  try {
    result = await commit(ctx, {
      action: 'work.job.create', target: id, input: [ticketId, kind, summary, payload],
      gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
        WHERE t.id = ? AND ${staffTicket}`,
      gateArgs: [ctx.actor.id, ticketId],
      detail: `json_object('ticketId',?,'kind',?,'external',0${reasonRecorded(summary)})`,
      detailArgs: [ticketId, kind],
      write: (event, now) => [statement(ctx, `INSERT INTO delivery_work_jobs
        (id,ticket_id,kind,summary,payload,request_hash,state,created_by,next_attempt_at,
         result_event_id,created_at,updated_at)
        SELECT ?,?,?,?,?,?, 'pending_approval',?,?,?,?,? WHERE ${committed}`,
      id, ticketId, kind, summary, JSON.stringify(payload), requestHash, ctx.actor.id,
      now, resultEventId, now, now, event)],
    });
  } catch (error) {
    const raced = await statement(ctx, `SELECT j.id FROM delivery_work_jobs j JOIN users u ON ${activeActor}
      WHERE j.ticket_id = ? AND j.kind = ? AND j.request_hash = ?
      AND j.state NOT IN ('rejected','cancelled')`, ctx.actor.id, ticketId, kind, requestHash)
      .first<{ id: string }>();
    if (!raced) throw error;
    const detail = await workJobDetail(ctx, raced.id);
    return json({ targetId: raced.id, operationId: null, replay: true, ...detail });
  }
  const detail = await workJobDetail(ctx, id);
  return json({ ...result, ...detail }, result.replay ? 200 : 201);
}

export async function workJobApprove(ctx: Context, id: string) {
  const current = await statement(ctx, `${workJobSelect} WHERE j.id = ? AND ${visibleTicket}`,
    ctx.actor.id, id).first<WorkJobRow>();
  if (!current) return missing();
  const body = await jsonInput(ctx.request, ['version', 'decision', 'reason']);
  const version = integer(body.version, 1, 2_147_483_647);
  const decision = choice(body.decision, ['approve', 'reject'] as const);
  const reason = field(body.reason ?? '', '判断理由', 600, decision === 'reject' ? 1 : 0);
  if (!current.can_manage) return forbidden();
  if (current.created_by === ctx.actor.id || current.ticket_requester_id === ctx.actor.id) {
    return forbidden();
  }
  const state = decision === 'approve' ? 'approved' : 'rejected';
  const result = await commit(ctx, {
    action: 'work.job.approve', target: id, input: [id, version, decision, reason],
    gate: `SELECT 1 FROM delivery_work_jobs j JOIN tickets t ON t.id = j.ticket_id
      JOIN users u ON ${activeActor} WHERE j.id = ? AND j.version = ?
      AND j.state = 'pending_approval' AND ${staffTicket}
      AND j.created_by != u.id AND t.requester_id != u.id`,
    gateArgs: [ctx.actor.id, id, version],
    detail: `json_object('ticketId',?,'jobId',?,'decision',?${reasonRecorded(reason)})`,
    detailArgs: [current.ticket_id, id, decision],
    write: (event, now) => [
      statement(ctx, `UPDATE delivery_work_jobs SET state = ?,approved_by = ?,approved_at = ?,
        approval_reason = ?,next_attempt_at = ?,version = version + 1,updated_at = ?
        WHERE id = ? AND ${committed}`,
      state, ctx.actor.id, now, reason, now, now, id, event),
      statement(ctx, `INSERT INTO delivery_work_job_events(job_id,kind,actor_id,detail,occurred_at)
        SELECT ?,?,?,?,? WHERE ${committed}`,
      id, decision === 'approve' ? 'approved' : 'rejected', ctx.actor.id,
      JSON.stringify({ operationEventId: event, reason }), now, event),
    ],
  });
  const detail = await workJobDetail(ctx, id);
  return json({ ...result, ...detail });
}

export async function workJobExecute(ctx: Context, id: string) {
  if (!uuid.test(ctx.request.headers.get('idempotency-key') ?? '')) {
    throw new HttpError(400, 'OPERATION_ID_REQUIRED', '有効な操作IDが必要です。');
  }
  const body = await jsonInput(ctx.request, ['version']);
  const version = body.version === undefined ? null : integer(body.version, 1, 2_147_483_647);
  const current = await statement(ctx, `${workJobSelect} WHERE j.id = ? AND ${visibleTicket}`,
    ctx.actor.id, id).first<WorkJobRow>();
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  if (current.state === 'succeeded') {
    const detail = await workJobDetail(ctx, id);
    return json({ targetId: id, operationId: null, replay: true, ...detail });
  }
  if (version !== null && current.version !== version) return conflict();
  const now = new Date().toISOString();
  if (current.state !== 'approved'
    && !(current.state === 'running' && (!current.lease_until || current.lease_until <= now))) {
    throw new HttpError(409, 'JOB_NOT_READY', '承認済みの作業だけを実行できます。失敗した作業は再処理してください。');
  }
  const consumer = `manual-${ctx.actor.id}-${crypto.randomUUID()}`;
  const claimed = await claimWorkJob(ctx.db, current, consumer, now, 60_000);
  if (!claimed) {
    const detail = await workJobDetail(ctx, id);
    return json({ targetId: id, operationId: null, replay: true, ...detail });
  }
  await executeClaimedWorkJob(ctx.db, claimed, consumer, now, ctx.actor.id);
  const detail = await workJobDetail(ctx, id);
  return json({ targetId: id, operationId: claimed.result_event_id, replay: false, ...detail });
}

export async function workJobRetry(ctx: Context, id: string) {
  const current = await statement(ctx, `${workJobSelect} WHERE j.id = ? AND ${visibleTicket}`,
    ctx.actor.id, id).first<WorkJobRow>();
  if (!current) return missing();
  if (!current.can_manage) return forbidden();
  const body = await jsonInput(ctx.request, ['version']);
  const version = integer(body.version, 1, 2_147_483_647);
  const result = await commit(ctx, {
    action: 'work.job.retry', target: id, input: [id, version],
    gate: `SELECT 1 FROM delivery_work_jobs j JOIN tickets t ON t.id = j.ticket_id
      JOIN users u ON ${activeActor} WHERE j.id = ? AND j.version = ?
      AND j.state IN ('failed','retry') AND ${staffTicket}`,
    gateArgs: [ctx.actor.id, id, version],
    detail: "json_object('ticketId',?,'jobId',?,'hadError',json(?))",
    detailArgs: [current.ticket_id, id, JSON.stringify(current.last_error !== null)],
    write: (event, now) => [
      statement(ctx, `UPDATE delivery_work_jobs SET state = 'approved',next_attempt_at = ?,
        lease_owner = NULL,lease_until = NULL,last_error = NULL,version = version + 1,updated_at = ?
        WHERE id = ? AND ${committed}`, now, now, id, event),
      statement(ctx, `INSERT INTO delivery_work_job_events(job_id,kind,actor_id,detail,occurred_at)
        SELECT ?, 'retried',?,?,? WHERE ${committed}`,
      id, ctx.actor.id, JSON.stringify({ operationEventId: event }), now, event),
    ],
  });
  const detail = await workJobDetail(ctx, id);
  return json({ ...result, ...detail, queued: !result.replay });
}

export async function deliveryRoute(ctx: Context, url: URL): Promise<Response | null> {
  const prefix = '/api/v1/';
  if (!url.pathname.startsWith(prefix)) return null;
  const parts = url.pathname.slice(prefix.length).split('/').filter(Boolean);
  const [collection, id, action, extra] = parts;
  const method = ctx.request.method;

  if (collection === 'notification-preferences' && parts.length === 1) {
    if (method === 'GET') return notificationPreferencesRead(ctx);
    if (method === 'PATCH' || method === 'POST') return notificationPreferencesUpdate(ctx);
  }
  if (collection === 'me' && id === 'notification-preferences' && parts.length === 2) {
    if (method === 'GET') return notificationPreferencesRead(ctx);
    if (method === 'PATCH' || method === 'POST') return notificationPreferencesUpdate(ctx);
  }
  if (collection === 'notification-destinations' && parts.length === 1 && method === 'GET') {
    return notificationPreferencesRead(ctx);
  }
  if (collection === 'deliveries') {
    if (parts.length === 1 && method === 'GET') return deliveryList(ctx, url);
    if (id === 'process' && parts.length === 2 && method === 'POST') return deliveryProcess(ctx);
    if (id === 'events' && action && extra === 'retry' && parts.length === 4 && method === 'POST') {
      return deliveryEventRetry(ctx, action);
    }
    if (id && !action && parts.length === 2 && method === 'GET') return deliveryRead(ctx, id);
    if (id && action === 'attempts' && parts.length === 3 && method === 'GET') return deliveryRead(ctx, id);
    if (id && action === 'retry' && parts.length === 3 && method === 'POST') return deliveryRetry(ctx, id);
  }
  if (collection === 'support-proposals' && id && action && parts.length === 3 && method === 'POST'
    && ['adopt', 'skip', 'approve', 'execute'].includes(action)) {
    return supportProposalAction(ctx, id, action as 'adopt' | 'skip' | 'approve' | 'execute');
  }
  if (collection === 'tickets' && id && action === 'support-proposals'
    && parts.length === 3 && method === 'GET') {
    return ticketSupportProposals(ctx, id);
  }
  if (collection === 'tickets' && id && action === 'work-jobs' && parts.length === 3) {
    if (method === 'GET') return ticketWorkJobs(ctx, id);
    if (method === 'POST') return workJobCreate(ctx, id);
  }
  if (collection === 'work-jobs') {
    if (parts.length === 1 && method === 'GET') return workJobList(ctx, url);
    if (id && parts.length === 2 && method === 'GET') return workJobRead(ctx, id);
    if (id && action && parts.length === 3 && method === 'POST') {
      if (action === 'approve') return workJobApprove(ctx, id);
      if (action === 'execute') return workJobExecute(ctx, id);
      if (action === 'retry') return workJobRetry(ctx, id);
    }
  }
  return null;
}
