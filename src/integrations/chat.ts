/**
 * Slack / Microsoft Teams intake, thread replies and approval buttons
 * (SMB operations automation, item 3).
 *
 * Events arrive as signed local mock events at
 * POST /api/v1/integrations/{slack|teams}/events. No real chat service is
 * contacted. The signature and its time are checked before anything is read
 * or written, and the event ID is claimed only after that, so an unsigned
 * request can neither write nor pre-claim an ID.
 *
 * A chat event never becomes an operation of its own kind. The sender is
 * resolved from an active chat delivery address and then calls the same
 * handlers as the screen (ticketCreate, replyCreate, requestAction) as
 * themself. commit() checks, in the same batch as the write, that the sender
 * still owns that address and that the connection is available, instead of a
 * sign-in session (Context.chat in src/store.ts). Each event uses an
 * Idempotency-Key derived from the source and the event ID (or, for the
 * "create ticket" button, from the suggestion), so a resent event replays the
 * earlier operation instead of repeating it.
 */
import { requestAction } from '../catalog.js';
import { describeAccess, recordRejectedAccess } from '../access-audit.js';
import { chatArticleSuggestions } from '../articles.js';
import {
  catalogContext, catalogDelegates, catalogEffectiveApprover, catalogStageScope,
} from '../delivery.js';
import { checkEntrypointInput } from '../entrypoint-input.js';
import type { Entrypoint } from '../entrypoints.js';
import { CHAT_EVENT_BODY_LIMIT } from '../input-limits.js';
import { conflict, field, HttpError, invalid, json } from '../http.js';
import type { Actor, Env } from '../identity.js';
import type { Context } from '../store.js';
import { replyCreate, ticketCreate } from '../tickets.js';
import { localContract } from './contracts.js';
import { categoryFor } from './email.js';
import { isLocalMessageAddress } from './messaging.js';
import { digest, parseObject, requireConnection } from './shared.js';

export type ChatSource = 'slack' | 'teams';
type ChatAction = 'create_ticket' | 'dismiss' | 'approve' | 'return';
type Db = D1DatabaseSession;

export const chatSourcePattern = /^(?:slack|teams)$/;
const eventPath = /^\/api\/v1\/integrations\/(slack|teams)\/events$/;
const maxSkewSeconds = 5 * 60;
const maxBodyBytes = CHAT_EVENT_BODY_LIMIT;
const actionIds: readonly ChatAction[] = ['create_ticket', 'dismiss', 'approve', 'return'];

export const chatSignatureHeaders: Record<ChatSource, { signature: string; timestamp: string }> = {
  slack: { signature: 'x-slack-signature', timestamp: 'x-slack-request-timestamp' },
  teams: { signature: 'x-teams-signature', timestamp: 'x-teams-request-timestamp' },
};

interface ChatEvent {
  eventId: string;
  kind: 'message' | 'action';
  sender: string;
  messageId: string;
  threadKey: string | null;
  text: string;
  action: ChatAction | null;
  ref: string | null;
  reason: string;
}

interface Sender {
  id: string;
  name: string;
  role: Actor['role'];
  department: string | null;
  authz_version: number;
  active: number;
  address_active: number;
}

interface InboundRow {
  id: string;
  source: string;
  external_message_id: string;
  thread_key: string;
  in_reply_to: string | null;
  sender_user_id: string | null;
  body: string;
  request_hash: string;
  ticket_id: string | null;
  status: string;
  reason: string;
  kind: string;
  response: string;
}

interface Reply {
  threadKey: string;
  text: string;
  articles?: { id: string; title: string; category: string; link: string }[];
  actions?: { id: ChatAction; label: string; value: string }[];
}

interface Outcome {
  status: 'ticket_created' | 'reply_created' | 'rejected' | 'suggested' | 'deflected' | 'decision_recorded';
  reason?: string;
  threadKey: string;
  inReplyTo?: string | null;
  ticketId?: string | null;
  replyId?: string | null;
  requestId?: string | null;
  deliveryMessageId?: string | null;
  operationId?: string | null;
  /** The person a refused address names, when it names one. */
  senderUserId?: string | null;
  id?: string;
  body: Record<string, unknown>;
}

interface Turn {
  db: Db;
  source: ChatSource;
  event: ChatEvent;
  hash: string;
  sender: Sender | null;
  request: Request;
  correlation: string;
}

// ---------------------------------------------------------------------------
// Signature and body
// ---------------------------------------------------------------------------

function hex(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Each source signs with its own key, derived from the local secret, so a
 * Slack signature never verifies as a Teams event. local/chat-signature.mjs
 * derives the same key for the mock sender.
 */
async function sourceKey(secret: string, source: ChatSource) {
  const root = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const derived = await crypto.subtle.sign('HMAC', root, new TextEncoder().encode(`surf-chat:${source}`));
  return crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, 'BODY_TOO_LARGE', '入力サイズの上限を超えました。');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function verifySignature(request: Request, source: ChatSource, raw: string, secret: string) {
  const names = chatSignatureHeaders[source];
  const stamp = request.headers.get(names.timestamp) ?? '';
  const signature = /^v0=([a-f0-9]{64})$/.exec(request.headers.get(names.signature) ?? '');
  if (!/^\d{1,12}$/.test(stamp) || !signature) {
    throw new HttpError(401, 'CHAT_SIGNATURE_INVALID', '署名を確認できません。');
  }
  const bytes = new Uint8Array(signature[1].match(/../g)!.map((pair) => parseInt(pair, 16)));
  const valid = await crypto.subtle.verify('HMAC', await sourceKey(secret, source), bytes,
    new TextEncoder().encode(`v0:${stamp}:${raw}`));
  if (!valid) throw new HttpError(401, 'CHAT_SIGNATURE_INVALID', '署名を確認できません。');
  if (Math.abs(Date.now() / 1000 - Number(stamp)) > maxSkewSeconds) {
    throw new HttpError(401, 'CHAT_TIMESTAMP_EXPIRED', 'イベントの時刻が許容範囲外です。');
  }
}

// ---------------------------------------------------------------------------
// Event shapes
// ---------------------------------------------------------------------------

function object(value: unknown, label: string) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`${label}の形式を確認してください。`);
  }
  return value as Record<string, unknown>;
}

function optional(value: unknown, label: string, max: number) {
  if (value === undefined || value === null || value === '') return null;
  return field(value, label, max);
}

function action(value: unknown) {
  const id = field(value, '操作', 40);
  if (!(actionIds as readonly string[]).includes(id)) return invalid('操作を確認してください。');
  return id as ChatAction;
}

type Parsed = ChatEvent | { challenge: string } | { ignored: string };

/**
 * Slack: an Events API message, a block_actions button press, and the URL
 * verification handshake. A bot's own message (any subtype) is ignored.
 */
function slackEvent(body: Record<string, unknown>): Parsed {
  if (body.type === 'url_verification') return { challenge: field(body.challenge, 'challenge', 200) };
  if (body.type === 'event_callback') {
    const event = object(body.event, 'イベント');
    if (event.type !== 'message') return { ignored: String(event.type ?? '') };
    if (event.subtype !== undefined || event.bot_id !== undefined) return { ignored: 'bot_message' };
    const ts = field(event.ts, 'メッセージID', 100);
    const thread = optional(event.thread_ts, 'スレッドID', 200);
    return {
      eventId: field(body.event_id, 'イベントID', 100, 3), kind: 'message',
      sender: field(event.user, '送信者', 160), messageId: ts,
      threadKey: thread && thread !== ts ? thread : null,
      text: field(event.text, '本文', 8000), action: null, ref: null, reason: '',
    };
  }
  if (body.type === 'block_actions') {
    const user = object(body.user, '送信者');
    const actions = Array.isArray(body.actions) ? body.actions : [];
    if (actions.length !== 1) return invalid('操作を1件指定してください。');
    const pressed = object(actions[0], '操作');
    const container = body.container === undefined ? {} : object(body.container, 'スレッド');
    const eventId = field(body.event_id, 'イベントID', 100, 3);
    return {
      eventId, kind: 'action', sender: field(user.id, '送信者', 160), messageId: eventId,
      threadKey: optional(container.thread_ts ?? container.message_ts, 'スレッドID', 200),
      text: '', action: action(pressed.action_id), ref: field(pressed.value, '操作対象', 100),
      reason: field(pressed.reason ?? '', 'コメント', 600, 0),
    };
  }
  return { ignored: String(body.type ?? '') };
}

/**
 * Teams: a Bot Framework message activity and an Adaptive Card
 * Action.Execute invoke. A reply in a thread names its root in replyToId.
 */
function teamsEvent(body: Record<string, unknown>): Parsed {
  if (body.type === 'message') {
    const from = object(body.from, '送信者');
    const id = field(body.id, 'イベントID', 100, 3);
    return {
      eventId: id, kind: 'message', sender: field(from.id, '送信者', 160), messageId: id,
      threadKey: optional(body.replyToId, 'スレッドID', 200),
      text: field(body.text, '本文', 8000), action: null, ref: null, reason: '',
    };
  }
  if (body.type === 'invoke' && body.name === 'adaptiveCard/action') {
    const from = object(body.from, '送信者');
    const value = object(body.value, '操作');
    const card = object(value.action, '操作');
    const data = card.data === undefined ? {} : object(card.data, '操作');
    const id = field(body.id, 'イベントID', 100, 3);
    return {
      eventId: id, kind: 'action', sender: field(from.id, '送信者', 160), messageId: id,
      threadKey: optional(body.replyToId, 'スレッドID', 200),
      text: '', action: action(card.verb), ref: field(data.ref, '操作対象', 100),
      reason: field(data.reason ?? '', 'コメント', 600, 0),
    };
  }
  return { ignored: String(body.type ?? '') };
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

const inboundColumns = `id,source,external_message_id,thread_key,in_reply_to,sender_user_id,body,
  request_hash,ticket_id,status,reason,kind,response`;

function inboundByEvent(db: Db, source: ChatSource, eventId: string) {
  return db.prepare(`SELECT ${inboundColumns} FROM integration_inbound_messages
    WHERE source = ? AND external_message_id = ?`).bind(source, eventId).first<InboundRow>();
}

function answer(turn: Turn, row: { id: string; response: string }, replay: boolean) {
  const body = parseObject(row.response);
  return json({
    ...localContract, source: turn.source, eventId: turn.event.eventId, inboundId: row.id, replay, ...body,
  }, body.status === 'rejected' ? 202 : 200);
}

function subjectOf(event: ChatEvent) {
  if (event.kind === 'action') return `action:${event.action}`;
  return titleOf(event.text);
}

function titleOf(text: string) {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? text.trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}

/**
 * Records the event once. A resent event finds the first record and gets its
 * answer; a second outcome for the same suggestion (two button presses) is
 * refused by the partial unique index and reported to the caller.
 */
async function save(turn: Turn, outcome: Outcome) {
  const id = outcome.id ?? crypto.randomUUID();
  const body = { status: outcome.status, reason: outcome.reason ?? null, ...outcome.body };
  const result = await turn.db.prepare(`INSERT INTO integration_inbound_messages
    (id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,request_hash,
     ticket_id,reply_id,status,reason,created_at,kind,action,catalog_request_id,delivery_message_id,
     operation_id,response)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(
    id, turn.source, turn.event.eventId, outcome.threadKey, outcome.inReplyTo ?? null, turn.event.sender,
    outcome.senderUserId ?? turn.sender?.id ?? null, subjectOf(turn.event), turn.event.text, turn.hash,
    outcome.ticketId ?? null, outcome.replyId ?? null, outcome.status, outcome.reason ?? '',
    new Date().toISOString(), turn.event.kind, turn.event.action, outcome.requestId ?? null,
    outcome.deliveryMessageId ?? null, outcome.operationId ?? null, JSON.stringify(body),
  ).run();
  if (result.meta.changes === 1) return answer(turn, { id, response: JSON.stringify(body) }, false);
  const prior = await inboundByEvent(turn.db, turn.source, turn.event.eventId);
  if (prior) {
    if (prior.request_hash !== turn.hash) return conflict();
    return answer(turn, prior, true);
  }
  return null;
}

async function saved(turn: Turn, outcome: Outcome) {
  const response = await save(turn, outcome);
  if (response) return response;
  throw new HttpError(500, 'CHAT_RECORD_FAILED', '処理を完了できませんでした。時間をおいてお試しください。');
}

function reject(turn: Turn, reason: string, text: string, extra: Partial<Outcome> = {}) {
  const threadKey = extra.threadKey ?? turn.event.threadKey ?? turn.event.messageId;
  return saved(turn, {
    ...extra, status: 'rejected', reason, threadKey,
    body: { ...(extra.body ?? {}), replies: [{ threadKey, text }] },
  });
}

// ---------------------------------------------------------------------------
// Acting as the sender
// ---------------------------------------------------------------------------

async function resolveSender(db: Db, source: ChatSource, address: string) {
  if (!isLocalMessageAddress(source, address)) return { sender: null, known: null };
  const found = await db.prepare(`SELECT u.id,u.name,u.role,u.department,u.authz_version,u.active,
    d.active AS address_active FROM delivery_destinations d JOIN users u ON u.id = d.user_id
    WHERE d.channel = ? AND d.address = ? ORDER BY d.user_id LIMIT 2`).bind(source, address).all<Sender>();
  const rows = found.results ?? [];
  // An address shared by two people names nobody.
  if (rows.length !== 1) return { sender: null, known: null };
  const row = rows[0];
  const usable = Number(row.active) === 1 && Number(row.address_active) === 1;
  return { sender: usable ? row : null, known: row.id };
}

async function operationKey(source: ChatSource, seed: string) {
  const value = await digest(`surf-chat:${source}:${seed}`);
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20, 32)}`;
}

function asSender(turn: Turn, key: string, body: Record<string, unknown>): Context {
  const sender = turn.sender!;
  return {
    db: turn.db,
    actor: {
      id: sender.id, role: sender.role, name: sender.name, department: sender.department,
      authz_version: Number(sender.authz_version),
    },
    request: new Request(turn.request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(body),
    }),
    correlation: turn.correlation,
    session: '',
    chat: { source: turn.source, address: turn.event.sender },
  };
}

async function priorOperation(db: Db, actorId: string, key: string) {
  return db.prepare(`SELECT action,target_id,event_id FROM operations WHERE actor_id = ? AND operation_id = ?`)
    .bind(actorId, key).first<{ action: string; target_id: string; event_id: string }>();
}

function ticketLabel(ticket: { kind: string; number: number }) {
  return `${ticket.kind === 'request' ? 'REQ' : 'INC'}-${String(ticket.number).padStart(4, '0')}`;
}

function ticketBrief(ticket: Record<string, unknown>) {
  const brief = { id: String(ticket.id), number: Number(ticket.number), kind: String(ticket.kind) };
  return { ...brief, label: ticketLabel(brief), status: String(ticket.status), link: `#tickets?id=${brief.id}` };
}

async function handled<T>(run: () => Promise<T>) {
  try {
    return { ok: true as const, value: await run() };
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) return { ok: false as const, error };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// (a) Intake with article suggestions
// ---------------------------------------------------------------------------

async function intake(turn: Turn) {
  const threadKey = turn.event.threadKey ?? turn.event.messageId;
  const id = crypto.randomUUID();
  const ctx = asSender(turn, crypto.randomUUID(), {});
  const articles = await chatArticleSuggestions(ctx, turn.event.text);
  if (!articles.length) {
    return createTicket(turn, { text: turn.event.text, threadKey, seed: `intake:${turn.event.eventId}` });
  }
  return saved(turn, {
    id, status: 'suggested', threadKey,
    body: {
      replies: [{
        threadKey,
        text: '関連する記事が見つかりました。解決しない場合は「起票する」を押してください。',
        articles: articles.map((article) => ({ ...article, link: `#knowledge?id=${article.id}` })),
        actions: [
          { id: 'create_ticket', label: '起票する', value: id },
          { id: 'dismiss', label: '解決した', value: id },
        ],
      } satisfies Reply],
    },
  });
}

async function createTicket(turn: Turn, input: {
  text: string; threadKey: string; seed: string; inReplyTo?: string;
}) {
  const key = await operationKey(turn.source, input.seed);
  const created = await handled(async () => {
    const response = await ticketCreate(asSender(turn, key, {
      title: titleOf(input.text), description: input.text, category: categoryFor(input.text),
      impact: 2, urgency: 2,
    }));
    return await response.json() as { ticket: Record<string, unknown> };
  });
  if (!created.ok) {
    return reject(turn, created.error.code, `起票できませんでした。${created.error.message}`,
      { threadKey: input.threadKey, inReplyTo: input.inReplyTo ?? null });
  }
  const ticket = ticketBrief(created.value.ticket);
  await turn.db.prepare(`INSERT OR IGNORE INTO chat_threads
    (source,user_id,thread_key,target_type,target_id,origin,created_at) VALUES (?,?,?,'ticket',?,'intake',?)`)
    .bind(turn.source, turn.sender!.id, input.threadKey, ticket.id, new Date().toISOString()).run();
  const body = {
    ticket,
    replies: [{
      threadKey: input.threadKey,
      text: `${ticket.label} として受け付けました。このスレッドに返信すると担当者に届きます。`,
    } satisfies Reply],
  };
  const response = await save(turn, {
    status: 'ticket_created', threadKey: input.threadKey, inReplyTo: input.inReplyTo ?? null,
    ticketId: ticket.id, operationId: key, body,
  });
  if (response) return response;
  // A second press of "create ticket" on the same suggestion replays the same
  // ticket operation; only the first press records the outcome.
  return reject(turn, 'ALREADY_HANDLED', `この問い合わせは ${ticket.label} として受け付け済みです。`,
    { threadKey: input.threadKey, inReplyTo: input.inReplyTo ?? null, ticketId: ticket.id, body: { ticket } });
}

async function suggestionAction(turn: Turn, chosen: 'create_ticket' | 'dismiss') {
  const ref = turn.event.ref!;
  const suggestion = await turn.db.prepare(`SELECT ${inboundColumns} FROM integration_inbound_messages
    WHERE id = ? AND source = ? AND kind = 'message' AND status = 'suggested'`)
    .bind(ref, turn.source).first<InboundRow>();
  if (!suggestion || suggestion.sender_user_id !== turn.sender!.id) {
    return reject(turn, 'NOTICE_NOT_FOUND', 'このボタンは利用できません。');
  }
  const outcome = await turn.db.prepare(`SELECT status,ticket_id FROM integration_inbound_messages
    WHERE source = ? AND in_reply_to = ? AND kind = 'action' AND status IN ('ticket_created','deflected')`)
    .bind(turn.source, ref).first<{ status: string; ticket_id: string | null }>();
  if (outcome && !(outcome.status === 'ticket_created' && chosen === 'create_ticket')) {
    return reject(turn, 'ALREADY_HANDLED', 'この問い合わせは対応済みです。',
      { threadKey: suggestion.thread_key, inReplyTo: ref, ticketId: outcome.ticket_id });
  }
  if (chosen === 'create_ticket') {
    return createTicket(turn, {
      text: suggestion.body, threadKey: suggestion.thread_key, seed: `suggestion:${ref}`, inReplyTo: ref,
    });
  }
  const response = await save(turn, {
    status: 'deflected', threadKey: suggestion.thread_key, inReplyTo: ref,
    body: { replies: [{ threadKey: suggestion.thread_key, text: '解決として記録しました。起票はしていません。' }] },
  });
  return response ?? reject(turn, 'ALREADY_HANDLED', 'この問い合わせは対応済みです。',
    { threadKey: suggestion.thread_key, inReplyTo: ref });
}

// ---------------------------------------------------------------------------
// (b) Replies in a ticket thread
// ---------------------------------------------------------------------------

async function message(turn: Turn) {
  const { threadKey } = turn.event;
  if (!threadKey) return intake(turn);
  const thread = await turn.db.prepare(`SELECT target_type,target_id FROM chat_threads
    WHERE source = ? AND user_id = ? AND thread_key = ?`).bind(turn.source, turn.sender!.id, threadKey)
    .first<{ target_type: string; target_id: string }>();
  if (thread?.target_type === 'ticket') return threadReply(turn, thread.target_id, threadKey);
  if (thread) {
    return reject(turn, 'THREAD_NOT_REPLYABLE',
      'この通知への返信は受け付けていません。ボタンで判断するか、画面から操作してください。');
  }
  const pending = await turn.db.prepare(`SELECT 1 FROM integration_inbound_messages s
    WHERE s.source = ? AND s.thread_key = ? AND s.sender_user_id = ? AND s.kind = 'message'
      AND s.status = 'suggested' AND NOT EXISTS (
        SELECT 1 FROM integration_inbound_messages o WHERE o.source = s.source AND o.in_reply_to = s.id
          AND o.kind = 'action' AND o.status IN ('ticket_created','deflected'))`)
    .bind(turn.source, threadKey, turn.sender!.id).first();
  if (pending) {
    return reject(turn, 'INTAKE_PENDING', '「起票する」または「解決した」を押してください。');
  }
  const foreign = await turn.db.prepare(`SELECT 1 FROM chat_threads WHERE source = ? AND thread_key = ?`)
    .bind(turn.source, threadKey).first();
  if (foreign) return reject(turn, 'THREAD_NOT_OWNED', 'このスレッドには返信できません。');
  // A thread SURF does not know is a new question asked inside it.
  return intake(turn);
}

async function threadReply(turn: Turn, ticketId: string, threadKey: string) {
  const key = await operationKey(turn.source, `event:${turn.event.eventId}`);
  const replied = await handled(async () => {
    const response = await replyCreate(asSender(turn, key, { body: turn.event.text, visibility: 'public' }), ticketId);
    return await response.json() as { ticket: Record<string, unknown> };
  });
  if (!replied.ok) {
    return reject(turn, replied.error.code, `返信を追加できませんでした。${replied.error.message}`, { threadKey });
  }
  const operation = await priorOperation(turn.db, turn.sender!.id, key);
  const ticket = ticketBrief(replied.value.ticket);
  return saved(turn, {
    status: 'reply_created', threadKey, ticketId, replyId: operation?.event_id ?? null, operationId: key,
    body: { ticket, replies: [{ threadKey, text: `${ticket.label} に返信を追加しました。` }] },
  });
}

// ---------------------------------------------------------------------------
// (c) Approval buttons
// ---------------------------------------------------------------------------

interface NoticeActions {
  actions: string[];
  scope: string;
  as: 'approver' | 'delegate';
  delegator: string;
}

async function decide(turn: Turn, decision: 'approve' | 'return') {
  const sender = turn.sender!;
  const notice = await turn.db.prepare(`SELECT id,channel,recipient_user_id,address,status,target_type,
    target_id,thread_key,chat_actions FROM delivery_messages WHERE id = ?`).bind(turn.event.ref)
    .first<{
      id: string; channel: string; recipient_user_id: string; address: string; status: string;
      target_type: string; target_id: string; thread_key: string | null; chat_actions: string | null;
    }>();
  const spec = parseObject(notice?.chat_actions) as Partial<NoticeActions>;
  if (!notice || notice.channel !== turn.source || notice.recipient_user_id !== sender.id
    || notice.address !== turn.event.sender || notice.target_type !== 'catalog_request'
    || !Array.isArray(spec.actions) || !spec.actions.includes(decision) || typeof spec.scope !== 'string') {
    return reject(turn, 'NOTICE_NOT_FOUND', 'このボタンは利用できません。');
  }
  const threadKey = notice.thread_key ?? turn.event.threadKey ?? turn.event.messageId;
  const links = { threadKey, requestId: notice.target_id, deliveryMessageId: notice.id };
  const refuse = (reason: string, text: string) => reject(turn, reason, text, links);
  if (notice.status !== 'delivered') return refuse('NOTICE_NOT_DELIVERED', 'この通知はまだ配送されていません。');

  const key = await operationKey(turn.source, `event:${turn.event.eventId}`);
  // A decision already made from this event (and not yet recorded here)
  // is reported as made; it is not checked against the request again.
  const prior = await priorOperation(turn.db, sender.id, key);
  if (!prior) {
    const current = await turn.db.prepare('SELECT version FROM catalog_requests WHERE id = ?')
      .bind(notice.target_id).first<{ version: number }>();
    const request = await catalogContext(turn.db, notice.target_id);
    if (!current || !request) return refuse('NOTICE_NOT_FOUND', 'このボタンは利用できません。');
    if (request.state === 'cancelled') {
      return refuse('REQUEST_WITHDRAWN', 'この申請は取り下げられたため、判断できません。');
    }
    if (!['manager', 'owner'].includes(request.state)) {
      return refuse('STAGE_CHANGED', 'この申請は既に判断済みです。画面で状態を確認してください。');
    }
    const scope = await catalogStageScope(turn.db, request);
    const stage = (value: string) => value.replace(/:handover:\d+$/, '');
    if (scope !== spec.scope) {
      return stage(scope) === stage(spec.scope)
        ? refuse('APPROVER_CHANGED', '通知の後に承認者が変わったため、この通知からは判断できません。')
        : refuse('STAGE_CHANGED', '通知の後に申請の状態が変わったため、この通知からは判断できません。画面で確認してください。');
    }
    const effective = await catalogEffectiveApprover(turn.db, request);
    if (spec.as === 'delegate') {
      if (!effective || effective.approver_id !== spec.delegator) {
        return refuse('APPROVER_CHANGED', '通知の後に承認者が変わったため、この通知からは判断できません。');
      }
      const delegates = await catalogDelegates(turn.db, spec.delegator, new Date().toISOString());
      if (!delegates.some((row) => row.delegate_id === sender.id)) {
        return refuse('DELEGATION_REVOKED', '通知の後に委任が取り消されたため、この通知からは判断できません。');
      }
    } else if (!effective || effective.approver_id !== sender.id) {
      return refuse('APPROVER_CHANGED', '通知の後に承認者が変わったため、この通知からは判断できません。');
    }
    const decisionContext = asSender(
      turn, key, { version: current.version, decision, reason: turn.event.reason },
    );
    const decided = await handled(() => requestAction(decisionContext, notice.target_id, 'decision'));
    if (!decided.ok) {
      // The same refusals that the screen and API record in src/index.ts.
      if ([401,403,404,409,429].includes(decided.error.status)) {
        const access = describeAccess('POST', `/api/v1/requests/${notice.target_id}/decision`);
        await recordRejectedAccess({
          db: turn.db, correlation: turn.correlation, actorId: sender.id,
          action: access.action, operation: access.operation, request: decisionContext.request,
          reasonCode: decided.error.code, targetId: access.targetId,
          targetTable: access.targetTable, targets: decisionContext.auditTargets,
          authenticated: true,
        });
      }
      return refuse(decided.error.code, `判断を記録できませんでした。${decided.error.message}`);
    }
  }
  const after = await turn.db.prepare('SELECT state FROM catalog_requests WHERE id = ?')
    .bind(notice.target_id).first<{ state: string }>();
  return saved(turn, {
    status: 'decision_recorded', ...links, operationId: key,
    body: {
      request: { id: notice.target_id, state: after?.state ?? null, link: `#requests?id=${notice.target_id}` },
      decision,
      replies: [{ threadKey, text: decision === 'approve' ? '承認しました。' : '差し戻しました。' }],
    },
  });
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

/**
 * The signed event endpoint. It sits before the session and same-origin
 * checks of src/index.ts: a chat service sends no cookie and no Origin, and
 * the signature is the only credential. It returns undefined for any other
 * path or method.
 */
export async function chatEventRoute(
  request: Request, env: Pick<Env, 'CHAT_SIGNING_SECRET'>, db: Db, url: URL, correlation: string,
  entry?: Entrypoint,
) {
  const match = eventPath.exec(url.pathname);
  if (!match || request.method !== 'POST') return undefined;
  const source = match[1] as ChatSource;
  const secret = env.CHAT_SIGNING_SECRET;
  if (!secret) throw new HttpError(503, 'CHAT_SIGNING_UNAVAILABLE', 'チャット連携の署名鍵が設定されていません。');
  let raw: string;
  try {
    raw = await readBody(request);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return invalid('本文を読み取れません。');
  }
  await verifySignature(request, source, raw, secret);
  let body: Record<string, unknown>;
  const checked = entry ? await checkEntrypointInput(entry, request, url, { rawBody: raw }) : undefined;
  if (checked) {
    body = checked;
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return invalid('JSON 形式で送信してください。');
    }
    body = object(parsed, 'イベント');
  }
  const event = source === 'slack' ? slackEvent(body) : teamsEvent(body);
  if ('challenge' in event) return json({ challenge: event.challenge });
  if ('ignored' in event) return json({ ...localContract, source, status: 'ignored', type: event.ignored });

  const hash = await digest(JSON.stringify([
    source, event.eventId, event.kind, event.sender, event.messageId, event.threadKey,
    event.text, event.action, event.ref, event.reason,
  ]));
  const turn: Turn = { db, source, event, hash, sender: null, request, correlation };
  const prior = await inboundByEvent(db, source, event.eventId);
  if (prior) {
    if (prior.request_hash !== hash) return conflict();
    return answer(turn, prior, true);
  }
  await requireConnection(db, source);
  const resolved = await resolveSender(db, source, event.sender);
  if (!resolved.sender) {
    // Nothing is answered into the chat: the address is not a known person.
    return saved(turn, {
      status: 'rejected', reason: 'SENDER_NOT_AUTHORIZED', senderUserId: resolved.known,
      threadKey: event.threadKey ?? event.messageId, body: { replies: [] },
    });
  }
  turn.sender = resolved.sender;
  if (event.kind === 'message') return message(turn);
  if (event.action === 'create_ticket' || event.action === 'dismiss') return suggestionAction(turn, event.action);
  return decide(turn, event.action === 'approve' ? 'approve' : 'return');
}

// ---------------------------------------------------------------------------
// Thread view for administrators
// ---------------------------------------------------------------------------

const actionLabels: Record<ChatAction, string> = {
  create_ticket: '起票する', dismiss: '解決した', approve: '承認', return: '差し戻し',
};

interface ThreadEntry {
  at: string;
  direction: 'in' | 'bot' | 'out';
  author: string;
  text: string;
  status?: string;
  reason?: string;
  messageId?: string;
  actions?: { id: string; label: string; value: string }[];
  articles?: unknown[];
}

/**
 * GET /api/v1/integrations/chat/threads?source=slack|teams[&user=<id>]
 * Each person's recent threads with the bot, rebuilt from the inbound log
 * (the person's messages and presses, and the bot's answers) and the chat
 * notices of the delivery outbox. Administrators only.
 */
export async function chatThreads(ctx: Context, url: URL) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const requested = url.searchParams.get('source');
  if (requested !== null && requested !== 'slack' && requested !== 'teams') return invalid('連携先を確認してください。');
  const sources = requested ? [requested] : ['slack', 'teams'];
  const user = optional(url.searchParams.get('user'), '利用者', 80);
  const marks = sources.map(() => '?').join(',');
  const [inbound, outbound, threads] = await ctx.db.batch<Record<string, unknown>>([
    ctx.db.prepare(`SELECT i.id,i.source,i.thread_key,i.sender,i.sender_user_id,u.name AS sender_name,
      i.body,i.status,i.reason,i.kind,i.action,i.response,i.created_at
      FROM integration_inbound_messages i LEFT JOIN users u ON u.id = i.sender_user_id
      WHERE i.source IN (${marks}) AND (? IS NULL OR i.sender_user_id = ?)
      ORDER BY i.created_at DESC,i.id DESC LIMIT 300`).bind(...sources, user, user),
    // A notice is placed at the time of the event it tells about: one
    // fan-out writes many notices with the same created_at.
    ctx.db.prepare(`SELECT m.id,m.channel,m.recipient_user_id,m.recipient_name,m.address,m.body,m.status,
      m.thread_key,m.chat_actions,e.created_at
      FROM delivery_messages m JOIN delivery_events e ON e.id = m.event_id
      WHERE m.channel IN (${marks}) AND m.thread_key IS NOT NULL
        AND (? IS NULL OR m.recipient_user_id = ?)
      ORDER BY e.created_at DESC,m.id DESC LIMIT 300`).bind(...sources, user, user),
    ctx.db.prepare(`SELECT c.source,c.user_id,c.thread_key,c.target_type,c.target_id,c.origin,
      t.kind AS ticket_kind,t.number AS ticket_number,t.title AS ticket_title,rv.title AS request_title
      FROM chat_threads c
      LEFT JOIN tickets t ON c.target_type = 'ticket' AND t.id = c.target_id
      LEFT JOIN catalog_requests r ON c.target_type = 'catalog_request' AND r.id = c.target_id
      LEFT JOIN catalog_revisions rv ON rv.item_id = r.item_id AND rv.revision = r.catalog_revision
      WHERE c.source IN (${marks}) AND (? IS NULL OR c.user_id = ?)`).bind(...sources, user, user),
  ]);
  const grouped = new Map<string, {
    source: string; userId: string | null; person: string; threadKey: string; entries: ThreadEntry[];
  }>();
  const group = (source: string, userId: string | null, person: string, threadKey: string) => {
    const key = `${source}\u0000${userId ?? person}\u0000${threadKey}`;
    let thread = grouped.get(key);
    if (!thread) {
      thread = { source, userId, person, threadKey, entries: [] };
      grouped.set(key, thread);
    }
    return thread;
  };
  for (const row of inbound.results) {
    const name = String(row.sender_name ?? row.sender);
    const thread = group(String(row.source), row.sender_user_id ? String(row.sender_user_id) : null,
      name, String(row.thread_key));
    const pressed = row.kind === 'action' && row.action ? actionLabels[row.action as ChatAction] : null;
    thread.entries.push({
      at: String(row.created_at), direction: 'in', author: name,
      text: pressed ? `［${pressed}］` : String(row.body), status: String(row.status), reason: String(row.reason),
    });
    const response = parseObject(String(row.response ?? '{}'));
    for (const reply of Array.isArray(response.replies) ? response.replies as Reply[] : []) {
      group(String(row.source), row.sender_user_id ? String(row.sender_user_id) : null, name,
        reply.threadKey).entries.push({
        at: String(row.created_at), direction: 'bot', author: 'SURF', text: reply.text,
        actions: reply.actions, articles: reply.articles,
      });
    }
  }
  for (const row of outbound.results) {
    const spec = parseObject(String(row.chat_actions ?? '{}'));
    const actions = Array.isArray(spec.actions)
      ? (spec.actions as ChatAction[]).map((id) => ({ id, label: actionLabels[id], value: String(row.id) }))
      : undefined;
    group(String(row.channel), String(row.recipient_user_id), String(row.recipient_name), String(row.thread_key))
      .entries.push({
        at: String(row.created_at), direction: 'out', author: 'SURF', text: String(row.body),
        status: String(row.status), messageId: String(row.id), actions,
      });
  }
  const targets = new Map(threads.results.map((row) => [
    `${row.source}\u0000${row.user_id}\u0000${row.thread_key}`, row,
  ]));
  const result = [...grouped.entries()].map(([key, thread]) => {
    const target = targets.get(key);
    thread.entries.sort((a, b) => a.at.localeCompare(b.at)
      || ['in', 'bot', 'out'].indexOf(a.direction) - ['in', 'bot', 'out'].indexOf(b.direction));
    return {
      source: thread.source,
      userId: thread.userId,
      person: thread.person,
      threadKey: thread.threadKey,
      target: target ? {
        type: target.target_type, id: target.target_id, origin: target.origin,
        label: target.target_type === 'ticket' && target.ticket_number !== null
          ? `${ticketLabel({ kind: String(target.ticket_kind), number: Number(target.ticket_number) })} ${target.ticket_title}`
          : String(target.request_title ?? target.target_id),
      } : null,
      lastAt: thread.entries.at(-1)?.at ?? '',
      entries: thread.entries,
    };
  }).sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 40);
  return json({ ...localContract, threads: result });
}
