import { conflict, field, HttpError, json, jsonInput } from '../http.js';
import type { Actor } from '../identity.js';
import { committed, statement, type Context } from '../store.js';
import { insertTicket, viewTicket } from '../tickets.js';
import { automationFor, automationStatements } from '../automation.js';
import { localContract } from './contracts.js';
import {
  activeUserByEmail, digest, emailInput, nowIso, optionalText, requireConnection, type Db,
} from './shared.js';

interface SenderRow {
  id: string;
  name: string;
  role: string;
  department: string | null;
  email: string;
  active: number;
}

interface InboundRow {
  id: string;
  source: string;
  external_message_id: string;
  thread_key: string;
  in_reply_to: string | null;
  sender: string;
  sender_user_id: string | null;
  subject: string;
  body: string;
  request_hash: string;
  ticket_id: string | null;
  reply_id: string | null;
  status: string;
  reason: string;
  created_at: string;
}

interface TicketAuthRow {
  id: string;
  number: number;
  status: string;
  merged_into_id: string | null;
  group_id: string;
}

function inboundView(row: InboundRow) {
  return {
    id: row.id,
    externalMessageId: row.external_message_id,
    threadKey: row.thread_key,
    inReplyTo: row.in_reply_to,
    sender: row.sender,
    senderUserId: row.sender_user_id,
    subject: row.subject,
    status: row.status,
    reason: row.reason,
    ticketId: row.ticket_id,
    replyId: row.reply_id,
    createdAt: row.created_at,
  };
}

async function existing(db: Db, messageId: string) {
  return db.prepare(`SELECT id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,
    subject,body,request_hash,ticket_id,reply_id,status,reason,created_at
    FROM integration_inbound_messages WHERE source = 'email' AND external_message_id = ?`)
    .bind(messageId).first<InboundRow>();
}

async function ticketByNumber(db: Db, number: string, kind: string) {
  return db.prepare('SELECT id,number,status,merged_into_id,group_id FROM tickets WHERE number = ? AND kind = ?')
    .bind(number, kind).first<TicketAuthRow>();
}

export function categoryFor(text: string) {
  const value = text.toLowerCase();
  if (/(vpn|network|wifi|wi-fi|dns|proxy|接続|通信)/.test(value)) return 'network';
  if (/(pc|端末|プリンター|printer|monitor|ディスプレイ|キーボード|device)/.test(value)) return 'device';
  if (/(install|license|ライセンス|アプリ|software|更新)/.test(value)) return 'software';
  if (/(account|アカウント|password|パスワード|login|ログイン|権限|mfa)/.test(value)) return 'account';
  return 'other';
}

async function chooseTicket(db: Db, body: Record<string, unknown>, subject: string) {
  const inReplyTo = optionalText(body.inReplyTo, '返信元メッセージID', 200);
  if (inReplyTo) {
    const parent = await db.prepare(`SELECT ticket_id,thread_key FROM integration_inbound_messages
      WHERE source = 'email' AND external_message_id = ?`).bind(inReplyTo).first<{
        ticket_id: string | null; thread_key: string;
      }>();
    if (parent?.ticket_id) {
      const ticket = await db.prepare(`SELECT id,number,status,merged_into_id,group_id
        FROM tickets WHERE id = ?`).bind(parent.ticket_id).first<TicketAuthRow>();
      if (ticket) return { ticket, threadKey: parent.thread_key };
    }
    const parentThread = await db.prepare(`SELECT thread_key,ticket_id FROM integration_inbound_messages
      WHERE source = 'email' AND thread_key = ? ORDER BY created_at DESC LIMIT 1`).bind(inReplyTo).first<{
        thread_key: string; ticket_id: string | null;
      }>();
    if (parentThread?.ticket_id) {
      const ticket = await db.prepare(`SELECT id,number,status,merged_into_id,group_id
        FROM tickets WHERE id = ?`).bind(parentThread.ticket_id).first<TicketAuthRow>();
      if (ticket) return { ticket, threadKey: parentThread.thread_key };
    }
  }
  const threadId = optionalText(body.threadId, 'スレッドID', 200);
  if (threadId) {
    const thread = await db.prepare(`SELECT thread_key,ticket_id FROM integration_inbound_messages
      WHERE source = 'email' AND thread_key = ? ORDER BY created_at DESC LIMIT 1`).bind(threadId)
      .first<{ thread_key: string; ticket_id: string | null }>();
    if (thread?.ticket_id) {
      const ticket = await db.prepare(`SELECT id,number,status,merged_into_id,group_id
        FROM tickets WHERE id = ?`).bind(thread.ticket_id).first<TicketAuthRow>();
      if (ticket) return { ticket, threadKey: thread.thread_key };
    }
  }
  const reference = /\b(INC|REQ)-(\d{1,12})\b/i.exec(subject);
  if (reference) {
    const ticket = await ticketByNumber(db, reference[2], reference[1].toUpperCase() === 'REQ' ? 'request' : 'incident');
    if (ticket) return { ticket, threadKey: `email:${ticket.id}` };
  }
  return null;
}

async function authorizedTicket(db: Db, ticketId: string, sender: SenderRow) {
  return db.prepare(`SELECT t.id,t.number,t.status,t.merged_into_id,t.group_id
    FROM tickets t WHERE t.id = ? AND (
      t.requester_id = ?
      OR (? IN ('agent','admin') AND (
        ? = 'admin' OR EXISTS (
          SELECT 1 FROM memberships m JOIN support_groups g ON g.id = m.group_id AND g.active = 1
          WHERE m.user_id = ? AND m.group_id = t.group_id
        )
      ))
    )`).bind(ticketId, sender.id, sender.role, sender.role, sender.id).first<TicketAuthRow>();
}

async function reject(
  ctx: Context, input: {
    messageId: string; threadKey: string; inReplyTo: string | null; sender: string;
    senderUserId: string | null; subject: string; body: string; hash: string; reason: string;
  },
) {
  const id = crypto.randomUUID();
  const now = nowIso();
  try {
    await ctx.db.prepare(`INSERT INTO integration_inbound_messages
      (id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,
       request_hash,ticket_id,reply_id,status,reason,created_at)
      VALUES (?,'email',?,?,?,?,?,?,?,?,NULL,NULL,'rejected',?,?)`).bind(
      id, input.messageId, input.threadKey, input.inReplyTo, input.sender, input.senderUserId,
      input.subject, input.body, input.hash, input.reason, now,
    ).run();
    const row = await existing(ctx.db, input.messageId);
    return json({
      ...localContract,
      status: 'rejected',
      replay: false,
      reason: input.reason,
      message: row ? inboundView(row) : null,
    }, 202);
  } catch (error) {
    const row = await existing(ctx.db, input.messageId);
    if (row && row.request_hash === input.hash) {
      return json({ ...localContract, status: 'rejected', replay: true, reason: row.reason, message: inboundView(row) }, 202);
    }
    throw error;
  }
}

export async function inboundEmail(ctx: Context) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const body = await jsonInput(ctx.request, [
    'from', 'subject', 'text', 'messageId', 'inReplyTo', 'threadId',
  ]);
  const from = emailInput(body.from, '送信者');
  const subject = field(body.subject, '件名', 200);
  const text = field(body.text, '本文', 8000);
  const messageId = field(body.messageId, 'メッセージID', 200, 3);
  const inReplyTo = optionalText(body.inReplyTo, '返信元メッセージID', 200);
  const providedThread = optionalText(body.threadId, 'スレッドID', 200);
  const hash = await digest(JSON.stringify([from.toLowerCase(), subject, text, messageId, inReplyTo, providedThread]));
  const prior = await existing(ctx.db, messageId);
  if (prior) {
    if (prior.request_hash === hash) {
      return json({ ...localContract, status: prior.status, replay: true, message: inboundView(prior) });
    }
    return conflict();
  }
  await requireConnection(ctx.db, 'email');
  const sender = await activeUserByEmail(ctx.db, from) as SenderRow | null;
  if (!sender || Number(sender.active) !== 1) {
    return reject(ctx, {
      messageId, threadKey: providedThread ?? `email:${messageId}`, inReplyTo,
      sender: from, senderUserId: sender?.id ?? null, subject, body: text, hash,
      reason: 'SENDER_NOT_AUTHORIZED',
    });
  }
  const selected = await chooseTicket(ctx.db, { inReplyTo, threadId: providedThread }, subject);
  const threadKey = selected?.threadKey ?? providedThread ?? `email:${messageId}`;
  if (selected) {
    const ticket = await authorizedTicket(ctx.db, selected.ticket.id, sender);
    if (!ticket) {
      return reject(ctx, {
        messageId, threadKey, inReplyTo, sender: from, senderUserId: sender.id,
        subject, body: text, hash, reason: 'SENDER_NOT_AUTHORIZED',
      });
    }
    if (ticket.merged_into_id) {
      return reject(ctx, {
        messageId, threadKey, inReplyTo, sender: from, senderUserId: sender.id,
        subject, body: text, hash, reason: 'TICKET_MERGED',
      });
    }
    if (ticket.status === 'closed') {
      return reject(ctx, {
        messageId, threadKey, inReplyTo, sender: from, senderUserId: sender.id,
        subject, body: text, hash, reason: 'TICKET_CLOSED',
      });
    }
    ctx.auditTargetId = ticket.id;
    return createReply(ctx, { sender, ticket, subject, text, messageId, threadKey, inReplyTo, hash });
  }
  return createTicket(ctx, { sender, subject, text, messageId, threadKey, inReplyTo, hash });
}

async function operationStatement(
  ctx: Context, event: string, actorId: string, operationId: string, action: string,
  targetId: string, hash: string, detail: Record<string, unknown>, now: string,
) {
  return ctx.db.prepare(`INSERT INTO operations
    (event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS (
      SELECT 1 FROM users admin WHERE admin.id = ? AND admin.role = 'admin' AND admin.active = 1
    ) AND EXISTS (
      SELECT 1 FROM users sender WHERE sender.id = ? AND sender.active = 1
    )`).bind(
    event, actorId, operationId, action, targetId, hash, ctx.correlation, now, JSON.stringify(detail),
    ctx.actor.id, actorId,
  );
}

async function createTicket(
  ctx: Context, input: {
    sender: SenderRow; subject: string; text: string; messageId: string;
    threadKey: string; inReplyTo: string | null; hash: string;
  },
) {
  const group = await ctx.db.prepare(`SELECT id FROM support_groups WHERE id = 'helpdesk' AND active = 1`)
    .first<{ id: string }>();
  if (!group) {
    return reject(ctx, {
      messageId: input.messageId, threadKey: input.threadKey, inReplyTo: input.inReplyTo,
      sender: input.sender.email, senderUserId: input.sender.id, subject: input.subject,
      body: input.text, hash: input.hash, reason: 'GROUP_UNAVAILABLE',
    });
  }
  const ticketId = crypto.randomUUID();
  const event = crypto.randomUUID();
  const now = nowIso();
  const operationId = await digest(`email:${input.messageId}`);
  const category = categoryFor(`${input.subject}\n${input.text}`);
  const senderCtx = {
    ...ctx,
    actor: {
      ...ctx.actor, id: input.sender.id, role: input.sender.role as Actor['role'],
      name: input.sender.name, department: input.sender.department,
    },
  };
  const automation = await automationFor(ctx.db, 'ticket.created');
  try {
    await ctx.db.batch([
      await operationStatement(ctx, event, input.sender.id, operationId, 'integration.email.ticket.create',
        ticketId, input.hash, { source: 'email', externalMessageId: input.messageId, category }, now),
      insertTicket(senderCtx, event, now, {
        id: ticketId, requester: input.sender.id, title: input.subject, description: input.text,
        category, impact: 2, urgency: 2, group: 'helpdesk', kind: 'incident',
      }),
      ctx.db.prepare(`INSERT INTO integration_inbound_messages
        (id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,
         request_hash,ticket_id,reply_id,status,reason,created_at)
        SELECT ?,'email',?,?,?,?,?,?,?,?,?,NULL,'ticket_created','',?
        WHERE ${committed}`).bind(
        crypto.randomUUID(), input.messageId, input.threadKey, input.inReplyTo, input.sender.email,
        input.sender.id, input.subject, input.text, input.hash, ticketId, now, event,
      ),
      ...automationStatements(ctx, automation, {
        event, now, ticketId, trigger: 'ticket.created',
        facts: { category, kind: 'incident', text: `${input.subject}\n${input.text}`,
          department: input.sender.department ?? null },
      }),
    ]);
  } catch (error) {
    const row = await existing(ctx.db, input.messageId);
    if (row && row.request_hash === input.hash) {
      return json({ ...localContract, status: row.status, replay: true, message: inboundView(row) }, 200);
    }
    throw error;
  }
  const detail = await viewTicket(senderCtx, ticketId);
  return json({
    ...localContract,
    status: 'ticket_created',
    replay: false,
    message: (await existing(ctx.db, input.messageId)) ? inboundView((await existing(ctx.db, input.messageId))!) : null,
    ticket: detail.ticket,
  }, 201);
}

async function createReply(
  ctx: Context, input: {
    sender: SenderRow; ticket: TicketAuthRow; subject: string; text: string;
    messageId: string; threadKey: string; inReplyTo: string | null; hash: string;
  },
) {
  const event = crypto.randomUUID();
  const now = nowIso();
  const operationId = await digest(`email:${input.messageId}`);
  const replyId = crypto.randomUUID();
  const senderCtx = {
    ...ctx,
    actor: {
      ...ctx.actor, id: input.sender.id, role: input.sender.role as Actor['role'],
      name: input.sender.name, department: input.sender.department,
    },
  };
  try {
    await ctx.db.batch([
      await operationStatement(ctx, event, input.sender.id, operationId, 'integration.email.reply',
        input.ticket.id, input.hash, { source: 'email', externalMessageId: input.messageId, replyId }, now),
      ctx.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
        SELECT ?,?,?, 'public',?,? WHERE ${committed}`).bind(
        replyId, input.ticket.id, input.sender.id, input.text, now, event,
      ),
      ctx.db.prepare(`UPDATE tickets SET updated_at = ?,version = version + 1
        WHERE id = ? AND ${committed}`).bind(now, input.ticket.id, event),
      ctx.db.prepare(`INSERT INTO integration_inbound_messages
        (id,source,external_message_id,thread_key,in_reply_to,sender,sender_user_id,subject,body,
         request_hash,ticket_id,reply_id,status,reason,created_at)
        SELECT ?,'email',?,?,?,?,?,?,?,?,?,?,'reply_created','',?
        WHERE ${committed}`).bind(
        crypto.randomUUID(), input.messageId, input.threadKey, input.inReplyTo, input.sender.email,
        input.sender.id, input.subject, input.text, input.hash, input.ticket.id, replyId, now, event,
      ),
    ]);
  } catch (error) {
    const row = await existing(ctx.db, input.messageId);
    if (row && row.request_hash === input.hash) {
      return json({ ...localContract, status: row.status, replay: true, message: inboundView(row) }, 200);
    }
    throw error;
  }
  const detail = await viewTicket(senderCtx, input.ticket.id);
  const row = await existing(ctx.db, input.messageId);
  return json({
    ...localContract,
    status: 'reply_created',
    replay: false,
    message: row ? inboundView(row) : null,
    ticket: detail.ticket,
    replies: detail.replies,
  }, 201);
}
