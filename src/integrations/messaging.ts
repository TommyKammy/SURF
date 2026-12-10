import {
  deliveryList, deliveryRetry, fanoutDeliveryEvents, processDeliveryMessages,
  type DeliveryTransport,
} from '../delivery.js';
import { conflict, HttpError, integer, json, jsonInput } from '../http.js';
import { activeActor, commit, type Context } from '../store.js';
import { localContract } from './contracts.js';
import { connectionFor, type Db } from './shared.js';

type Message = Parameters<DeliveryTransport>[0];

export function isLocalMessageAddress(channel: string, address: string) {
  if (channel === 'email') {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) && !/[\r\n]/.test(address) && !address.includes('://');
  }
  if (channel === 'slack') return /^@[A-Za-z0-9._-]+\.slack\.mock$/i.test(address);
  if (channel === 'teams') return /^@[A-Za-z0-9._-]+\.teams\.mock$/i.test(address);
  return false;
}

/**
 * The only delivery adapter in the stage 6 contract. It never opens a socket:
 * it validates the canonical destination row, refuses anything outside the
 * synthetic local namespace, and lets the existing delivery outbox record the
 * attempt/retry/sink state.
 */
export function localDeliveryTransport(db: Db): DeliveryTransport {
  return async (message: Message) => {
    const connection = await connectionFor(db, message.channel);
    if (!connection || connection.mode !== 'local_mock' || connection.status !== 'available') {
      throw new Error('LOCAL_CONNECTION_UNAVAILABLE');
    }
    const destination = await db.prepare(`SELECT d.address,d.active AS destination_active,
      u.active AS user_active FROM delivery_destinations d JOIN users u ON u.id = d.user_id
      WHERE d.user_id = ? AND d.channel = ?`).bind(message.recipient_user_id, message.channel)
      .first<{ address: string; destination_active: number; user_active: number }>();
    if (!destination || Number(destination.destination_active) !== 1 || Number(destination.user_active) !== 1) {
      throw new Error('RECIPIENT_NOT_AUTHORIZED');
    }
    if (destination.address !== message.address) throw new Error('DESTINATION_MISMATCH');
    if (!isLocalMessageAddress(message.channel, message.address)) throw new Error('LOCAL_ADDRESS_REQUIRED');
    if (/fail/i.test(message.address)) throw new Error('LOCAL_MOCK_FAILURE');
    return {
      detail: {
        integrationSource: message.channel,
        integrationMode: 'local_mock',
        external: false,
        localSink: 'delivery_sink',
        recipientAuthorized: true,
        realServiceVerified: false,
      },
    };
  };
}

export async function processIntegrationDelivery(ctx: Context) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  let body: Record<string, unknown> = {};
  if ((ctx.request.headers.get('content-type') ?? '').includes('application/json')) {
    body = await jsonInput(ctx.request, ['limit', 'maxAttempts']);
  }
  const limit = body.limit === undefined ? 50 : integer(body.limit, 1, 100);
  const maxAttempts = body.maxAttempts === undefined ? 3 : integer(body.maxAttempts, 1, 20);
  const consumer = `integration-${ctx.actor.id}`;
  const result = await commit(ctx, {
    action: 'integration.delivery.process',
    target: 'integration:delivery',
    input: [limit, maxAttempts],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('limit',?,'maxAttempts',?)", detailArgs: [limit, maxAttempts],
    write: () => [],
  });
  const fanout = await fanoutDeliveryEvents(ctx.db, {
    limit, consumer: `fanout-${consumer}`,
  });
  const notifications = await processDeliveryMessages(ctx.db, {
    limit, maxAttempts, consumer: `messages-${consumer}`,
    transport: localDeliveryTransport(ctx.db),
  });
  return json({
    ...result,
    ...localContract,
    fanout,
    notifications,
    manualContinuation: notifications.failed > 0 || notifications.retried > 0
      ? '失敗した配送は一覧で確認し、接続を戻して再送してください。'
      : null,
  });
}

export async function integrationDeliveries(ctx: Context, url: URL) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  return deliveryList(ctx, url);
}

export async function integrationDeliveryRetry(ctx: Context, id: string) {
  if (ctx.actor.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'この操作を実行できません。');
  const message = await ctx.db.prepare(`SELECT id,channel,recipient_user_id,status
    FROM delivery_messages WHERE id = ?`).bind(id).first<{
      id: string; channel: string; recipient_user_id: string; status: string;
    }>();
  if (!message) return deliveryRetry(ctx, id);
  if (!['failed', 'retry'].includes(message.status)) return conflict();
  // Manual continuation may follow an operator fixing a disabled connection or
  // an invalid destination. Refresh the copied address from the canonical
  // active destination so the retry tests the corrected authorization instead
  // of replaying the stale rejected address.
  const destination = await ctx.db.prepare(`SELECT d.address,d.active AS destination_active,
    u.active AS user_active FROM delivery_destinations d JOIN users u ON u.id = d.user_id
    WHERE d.user_id = ? AND d.channel = ?`).bind(message.recipient_user_id, message.channel)
    .first<{ address: string; destination_active: number; user_active: number }>();
  if (destination && Number(destination.destination_active) === 1 && Number(destination.user_active) === 1) {
    await ctx.db.prepare('UPDATE delivery_messages SET address = ?,updated_at = ? WHERE id = ?')
      .bind(destination.address, new Date().toISOString(), id).run();
  }
  return deliveryRetry(ctx, id);
}

export async function chatDestinationCheck(db: Db, source: string) {
  const row = await db.prepare(`SELECT d.address,d.active,u.active AS user_active
    FROM delivery_destinations d JOIN users u ON u.id = d.user_id
    WHERE d.channel = ? AND d.active = 1 AND u.active = 1 ORDER BY d.user_id LIMIT 1`)
    .bind(source).first<{ address: string; active: number; user_active: number }>();
  return {
    ok: Boolean(row && isLocalMessageAddress(source, row.address)),
    address: row?.address ?? null,
    mode: 'local_mock',
  };
}
