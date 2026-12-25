import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, staffTicket, staffTicketAs, statement,
  visibleTicket, type Context } from './store.js';
import { reasonRecorded } from './audit-notes.js';
import { assignedIntake, assistAfterAssignment, claimedIntake } from './assist.js';
import { viewTicket } from './tickets.js';
import { completionGate } from './incident-closure.js';

interface QueueRow {
  id: string;
  name: string;
  active: number;
  open_count: number;
  unassigned_count: number;
  mine_count: number;
}

export async function deskQueues(ctx: Context) {
  if (ctx.actor.role === 'requester') {
    const totals = await statement(ctx, `SELECT count(*) AS total,
      count(*) FILTER (WHERE t.status IN ('open','pending')) AS open_count,
      count(*) FILTER (WHERE t.status = 'pending') AS pending_count,
      count(*) FILTER (WHERE t.status = 'resolved') AS resolved_count
      FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.requester_id = u.id AND t.parent_ticket_id IS NULL`, ctx.actor.id).first();
    return json({ groups: [], totals, role: ctx.actor.role });
  }
  const groups = await statement(ctx, `SELECT g.id,g.name,g.active,
    count(t.id) FILTER (WHERE t.status IN ('open','pending')) AS open_count,
    count(t.id) FILTER (WHERE t.status IN ('open','pending') AND t.assignee_id IS NULL) AS unassigned_count,
    count(t.id) FILTER (WHERE t.status IN ('open','pending') AND t.assignee_id = ?) AS mine_count
    FROM support_groups g LEFT JOIN tickets t ON t.group_id = g.id
    JOIN users u ON ${activeActor}
    WHERE u.role = 'admin' OR EXISTS (
      SELECT 1 FROM memberships m WHERE m.user_id = u.id AND m.group_id = g.id)
    GROUP BY g.id,g.name,g.active ORDER BY g.name,g.id`, ctx.actor.id, ctx.actor.id).all<QueueRow>();
  const totals = await statement(ctx, `SELECT count(*) AS total,
    count(*) FILTER (WHERE t.status IN ('open','pending')) AS open_count,
    count(*) FILTER (WHERE t.status IN ('open','pending') AND t.assignee_id IS NULL) AS unassigned_count,
    count(*) FILTER (WHERE t.status IN ('open','pending') AND t.assignee_id = u.id) AS mine_count
    FROM tickets t JOIN users u ON ${activeActor} WHERE ${visibleTicket}`, ctx.actor.id).first();
  return json({ groups: groups.results, totals, role: ctx.actor.role });
}

export async function ticketAccept(ctx: Context, id: string) {
  const current = await viewTicket(ctx, id);
  if (!current.ticket.can_manage) return forbidden();
  const result = await commit(ctx, {
    action: 'ticket.accept',
    target: id,
    input: [id],
    gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id = ? AND t.assignee_id IS NULL AND t.merged_into_id IS NULL
      AND t.status IN ('open','pending') AND ${staffTicket}`,
    gateArgs: [ctx.actor.id, id],
    detail: "json_object('fromAssignee',NULL,'assignee',?)",
    detailArgs: [ctx.actor.id],
    write: (event, now) => [statement(ctx, `UPDATE tickets SET assignee_id = ?, updated_at = ?,
      version = version + 1 WHERE id = ? AND ${committed}`,
    ctx.actor.id, now, id, event),
    current.ticket.intake ? assignedIntake(ctx,event,id,now) : claimedIntake(ctx,event,id,now)],
  });
  if (!result.replay) await assistAfterAssignment(ctx,result.operationId);
  return json({ ...result, ...await viewTicket(ctx, id) });
}

export async function ticketResolution(ctx: Context, id: string) {
  const current = await viewTicket(ctx, id);
  if (current.ticket.requester_id !== ctx.actor.id) return forbidden();
  const body = await jsonInput(ctx.request, ['action', 'version']);
  const action = resAction(body.action);
  const version = integer(body.version, 1, 2_147_483_647);
  const allowed = action === 'confirm' ? "'resolved'" : "'resolved','closed'";
  const result = await commit(ctx, {
    action: action === 'confirm' ? 'ticket.confirm' : 'ticket.reopen',
    target: id,
    input: [id, action, version],
    gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id = ? AND t.requester_id = u.id AND t.version = ? AND t.merged_into_id IS NULL
      AND t.status IN (${allowed})${action === 'confirm' ? completionGate(ctx) : ''}`,
    gateArgs: [ctx.actor.id, id, version],
    detail: `(SELECT json_object('fromStatus',status,'status',?) FROM tickets WHERE id = ?)`,
    detailArgs: [action === 'confirm' ? 'closed' : 'open', id],
    write: (event, now) => action === 'confirm'
      ? [statement(ctx, `UPDATE tickets SET status = 'closed', updated_at = ?, version = version + 1
          WHERE id = ? AND ${committed}`, now, id, event)]
      : [statement(ctx, `UPDATE tickets SET status = 'open', resolved_at = NULL, updated_at = ?,
          version = version + 1 WHERE id = ? AND ${committed}`, now, id, event)],
  });
  return json({ ...result, ...await viewTicket(ctx, id) });
}

function resAction(value: unknown) {
  if (value === 'confirm' || value === 'reopen') return value;
  return invalid('解決確認または再開を選択してください。');
}

interface MergeTicket {
  id: string;
  number: number;
  kind: string;
  title: string;
  status: string;
  category: string;
  priority: number;
  group_id: string;
  group_name: string;
  assignee_id: string | null;
  assignee: string | null;
  requester_id: string;
  requester: string;
  version: number;
  updated_at: string;
  merged_into_id: string | null;
  can_manage: number;
}

// Onboarding/offboarding parents and their tasks keep their own resolution
// guards (src/fulfillment.ts), so neither side of a merge may be one.
const taskLinkedMessage = '入社・退職の作業チケットとその作業は統合できません。';

// Incoming links follow the surviving ticket via surf_current_links. Refuse
// a self-link, duplicate edge or new dependency cycle. The preview is advisory:
// link changes do not bump ticket versions, so repeat inside the commit.
const mergeLinkConflict = `EXISTS (
  WITH RECURSIVE reachable(id) AS (
    SELECT ? UNION SELECT l.destination FROM surf_current_links l JOIN reachable r ON r.id=l.origin
  )
  SELECT 1 FROM surf_current_links incoming WHERE incoming.destination=?
    AND (incoming.origin IN reachable OR EXISTS (SELECT 1 FROM surf_current_links other
      WHERE other.first_id=min(incoming.origin,?) AND other.second_id=max(incoming.origin,?))))`;
const linkConflictArgs = (source:string,target:string) => [target,source,target,target];
const linkConflictMessage = '統合すると関連チケットの重複または循環が発生します。管理者に関連付けの確認を依頼してください。';

async function inTaskTree(ctx: Context, ...ids: string[]) {
  const row = await statement(ctx, `SELECT 1 FROM tickets t WHERE t.id IN (?, ?) AND (t.parent_ticket_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM tickets child WHERE child.parent_ticket_id = t.id)) LIMIT 1`, ids[0], ids[1] ?? ids[0]).first();
  return Boolean(row);
}

async function mergeTicket(ctx: Context, id: string) {
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.kind,t.title,t.status,t.category,t.priority,
    t.group_id,g.name AS group_name,t.assignee_id,assigned.name AS assignee,t.requester_id,
    requester.name AS requester,t.version,t.updated_at,t.merged_into_id,${staffTicket} AS can_manage
    FROM tickets t JOIN support_groups g ON g.id = t.group_id
    LEFT JOIN users assigned ON assigned.id = t.assignee_id
    JOIN users requester ON requester.id = t.requester_id
    JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, id).first<MergeTicket>();
  if (!ticket) return missing();
  return ticket;
}

interface MergeCounts {
  total: number;
  public_count: number;
  private_count: number;
  cited_count: number;
  attachments: number;
  private_attachments: number;
  assets: number;
}

async function mergeCounts(ctx: Context, id: string) {
  return statement(ctx, `SELECT count(*) AS total,
    count(*) FILTER (WHERE visibility = 'public') AS public_count,
    count(*) FILTER (WHERE visibility = 'private') AS private_count,
    count(*) FILTER (WHERE article_id IS NOT NULL) AS cited_count,
    (SELECT count(*) FROM attachments WHERE target_type = 'ticket' AND target_id = ?) AS attachments,
    (SELECT count(*) FROM attachments WHERE target_type = 'ticket' AND target_id = ?
      AND visibility = 'private') AS private_attachments,
    (SELECT count(*) FROM asset_tickets WHERE ticket_id = ?) AS assets
    FROM replies WHERE ticket_id = ?`, id, id, id, id)
    .first<MergeCounts>();
}

function countOrZero(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function receiptDetail(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

async function mergeReplayResult(
  ctx: Context, replay: { operationId: string; targetId: string; replay: boolean },
  sourceId: string, targetId: string, reason: string,
) {
  const [receipt, merge] = await Promise.all([
    statement(ctx, `SELECT detail FROM operations WHERE actor_id = ? AND operation_id = ?`,
      ctx.actor.id, replay.operationId).first<{ detail: string | null }>(),
    statement(ctx, `SELECT source_number,target_number,reason FROM ticket_merges
      WHERE source_ticket_id = ? AND target_ticket_id = ?`, sourceId, targetId)
      .first<{ source_number: number; target_number: number; reason: string }>(),
  ]);
  const detail = receiptDetail(receipt?.detail);
  const sourceNumber = countOrZero(detail.sourceNumber) || merge?.source_number || 0;
  const targetNumber = countOrZero(detail.targetNumber) || merge?.target_number || 0;
  const replies = countOrZero(detail.replies);
  const publicReplies = countOrZero(detail.publicReplies);
  const privateReplies = countOrZero(detail.privateReplies);
  const citedReplies = countOrZero(detail.citedReplies);
  const labels = countOrZero(detail.labels);
  const attachments = countOrZero(detail.attachments);
  const privateAttachments = countOrZero(detail.privateAttachments);
  const assets = countOrZero(detail.assets);

  let source: Awaited<ReturnType<typeof viewTicket>> | null = null;
  let target: Awaited<ReturnType<typeof viewTicket>> | null = null;
  try { source = await viewTicket(ctx, sourceId); } catch { /* the receipt still identifies the source */ }
  try { target = await viewTicket(ctx, targetId); } catch { /* the receipt still identifies the target */ }

  return {
    ...replay,
    mergedReplies: replies,
    mergedLabels: labels,
    mergedAttachments: attachments,
    mergedAssets: assets,
    relations: {
      replies,
      publicReplies,
      privateReplies,
      citedReplies,
      labels,
      attachments,
      privateAttachments,
      assets,
    },
    receipt: {
      sourceId,
      sourceNumber,
      targetId,
      targetNumber,
      reason: merge?.reason ?? '',
    },
    source: source ?? {
      ticket: {
        id: sourceId,
        number: sourceNumber,
        status: 'closed',
        merged_into: { id: targetId, number: targetNumber },
      },
      replies: [],
      truncated: false,
    },
    target: target ?? {
      ticket: { id: targetId, number: targetNumber },
      replies: [],
      truncated: false,
    },
  };
}

async function mergeLabels(ctx: Context, id: string) {
  return statement(ctx, `SELECT l.id,l.name,l.color FROM ticket_label_links tl
    JOIN ticket_labels l ON l.id = tl.label_id WHERE tl.ticket_id = ? ORDER BY l.name,l.id`, id)
    .all<{ id: string; name: string; color: string }>();
}

export async function mergePreview(ctx: Context, id: string, url: URL) {
  const targetId = field(url.searchParams.get('targetId'), '統合先', 80);
  if (id === targetId) return invalid('同じチケットには統合できません。');
  const [source, target] = await Promise.all([mergeTicket(ctx, id), mergeTicket(ctx, targetId)]);
  if (!source.can_manage || !target.can_manage) return forbidden();
  if (source.merged_into_id || target.merged_into_id) return conflict();
  const [replies, sourceLabels, targetLabels] = await Promise.all([
    mergeCounts(ctx, id), mergeLabels(ctx, id), mergeLabels(ctx, targetId),
  ]);
  const union = [...targetLabels.results];
  for (const label of sourceLabels.results) {
    if (!union.some((entry) => entry.id === label.id)) union.push(label);
  }
  const warnings: Array<{ code: string; message: string }> = [];
  if (source.requester_id !== target.requester_id) {
    warnings.push({
      code: 'REQUESTER_DIFFERS',
      message: '依頼者が異なります。会話・添付・資産は元チケットの認可を維持し、統合先には移動しません。',
    });
  }
  if (source.assignee_id !== target.assignee_id) {
    warnings.push({
      code: 'ASSIGNEE_DIFFERS',
      message: '担当者が異なります。元チケットは元の担当者とグループの履歴を保持します。',
    });
  }
  if (source.group_id !== target.group_id) {
    warnings.push({
      code: 'GROUP_DIFFERS',
      message: '担当グループが異なります。元チケットの返信・添付・資産は元グループの認可を維持し、統合先へは移動しません。',
    });
  }
  if (['resolved','closed'].includes(target.status)) {
    warnings.push({ code: 'TARGET_TERMINAL', message: '統合先は解決済みまたはクローズ済みです。' });
  }
  const taskLinked = await inTaskTree(ctx, id, targetId);
  const linkConflict = !!ctx.company && !!await statement(ctx,`SELECT 1 WHERE ${mergeLinkConflict}`,
    ...linkConflictArgs(id,targetId)).first();
  if (linkConflict) warnings.push({code:'LINK_CONFLICT',message:linkConflictMessage});
  if (taskLinked) warnings.push({ code: 'TASK_LINKED', message: taskLinkedMessage });
  const moveReplies = source.requester_id === target.requester_id
    && source.group_id === target.group_id;
  const relations = {
    replies: {
      total: replies?.total ?? 0,
      public: replies?.public_count ?? 0,
      private: replies?.private_count ?? 0,
      cited: replies?.cited_count ?? 0,
      moved: moveReplies,
    },
    attachments: {
      total: replies?.attachments ?? 0,
      private: replies?.private_attachments ?? 0,
    },
    assets: { total: replies?.assets ?? 0 },
  };
  return json({
    source,
    target,
    replies: replies ?? { total: 0, public_count: 0, private_count: 0 },
    labels: { source: sourceLabels.results, target: targetLabels.results, union },
    relations,
    warnings,
    blocked: taskLinked || linkConflict,
    preview: {
      id: target.id,
      number: target.number,
      title: target.title,
      kind: target.kind,
      status: target.status,
      mergedSource: { id: source.id, number: source.number, status: 'closed' },
      replyCount: replies?.total ?? 0,
      labelCount: union.length,
      attachmentCount: relations.attachments.total,
      assetCount: relations.assets.total,
    },
  });
}

export async function mergeConfirm(ctx: Context, id: string) {
  const body = await jsonInput(ctx.request, ['targetId','sourceVersion','targetVersion','reason']);
  const targetId = field(body.targetId, '統合先', 80);
  if (id === targetId) return invalid('同じチケットには統合できません。');
  const sourceVersion = integer(body.sourceVersion, 1, 2_147_483_647);
  const targetVersion = integer(body.targetVersion, 1, 2_147_483_647);
  const reason = body.reason === undefined ? '' : field(body.reason, '統合理由', 500, 0);
  const source = await mergeTicket(ctx, id);
  if (!source) return missing();
  if (!source.can_manage) return forbidden();

  // A retry is resolved by its operation key and exact request fingerprint
  // before any "already merged" check. The response still uses the receipt's
  // original counts and source/target references, while the current actor and
  // both current ticket permissions are checked again below.
  const input = [id, targetId, sourceVersion, targetVersion, reason];
  const replay = await replayed(ctx, 'ticket.merge', input);
  if (replay) {
    const currentTarget = await mergeTicket(ctx, targetId);
    if (!currentTarget) return missing();
    if (!currentTarget.can_manage) return forbidden();
    return json(await mergeReplayResult(ctx, replay, id, targetId, reason));
  }

  if (source.merged_into_id) return conflict();
  const target = await mergeTicket(ctx, targetId);
  if (!target) return missing();
  if (!target.can_manage) return forbidden();
  if (target.merged_into_id) return conflict();
  if (await inTaskTree(ctx, id, targetId)) {
    throw new HttpError(409, 'TASK_LINKED', taskLinkedMessage);
  }
  const sameRequester = source.requester_id === target.requester_id;
  // Replies become part of the surviving conversation only when both the
  // requester and the handling group are shared. In a cross-group merge the
  // original group keeps the conversation (including private notes and fixed
  // article citations) under its existing authorization.
  const moveReplies = sameRequester && source.group_id === target.group_id;
  const counts = await mergeCounts(ctx, id);
  const labels = await mergeLabels(ctx, id);
  const result = await commit(ctx, {
    action: 'ticket.merge',
    target: id,
    input,
    gate: `SELECT 1 FROM tickets s JOIN tickets t ON t.id = ? JOIN users u ON ${activeActor}
      WHERE s.id = ? AND s.version = ? AND t.version = ?
      AND s.id != t.id AND s.merged_into_id IS NULL AND t.merged_into_id IS NULL
      AND s.parent_ticket_id IS NULL AND t.parent_ticket_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM tickets child WHERE child.parent_ticket_id IN (s.id, t.id))
      AND ${staffTicketAs('s')} AND ${staffTicket}${completionGate(ctx,'s')}
      ${ctx.company ? 'AND NOT '+mergeLinkConflict : ''}`,
    gateArgs: [targetId, ctx.actor.id, id, sourceVersion, targetVersion,
      ...(ctx.company ? linkConflictArgs(id,targetId) : [])],
    detail: `json_object('sourceId',?,'targetId',?,'sourceNumber',?,'targetNumber',?,
      'replies',?,'publicReplies',?,'privateReplies',?,'citedReplies',?,
      'labels',?,'attachments',?,'privateAttachments',?,'assets',?${reasonRecorded(reason)})`,
    detailArgs: [
      id, targetId, source.number, target.number,
      counts?.total ?? 0, counts?.public_count ?? 0, counts?.private_count ?? 0,
      counts?.cited_count ?? 0, labels.results.length,
      counts?.attachments ?? 0, counts?.private_attachments ?? 0, counts?.assets ?? 0,
    ],
    write: (event, now) => [
      statement(ctx, `INSERT INTO ticket_merges
        (source_ticket_id,source_number,target_ticket_id,target_number,reason,merged_by,merged_at,event_id)
        SELECT ?,?,?,?,?,?,?,? WHERE ${committed}`,
      id, source.number, targetId, target.number, reason, ctx.actor.id, now, event, event),
      statement(ctx, `INSERT OR IGNORE INTO ticket_merge_relations
        (source_ticket_id,target_ticket_id,relation_type,relation_id,disposition,event_id,created_at)
        SELECT ?,?,'reply',id,?,?,? FROM replies WHERE ticket_id = ? AND ${committed}`,
      id, targetId, moveReplies ? 'moved' : 'retained', event, now, id, event),
      statement(ctx, `INSERT OR IGNORE INTO ticket_merge_relations
        (source_ticket_id,target_ticket_id,relation_type,relation_id,disposition,event_id,created_at)
        SELECT ?,?,'label',label_id,'moved',?,? FROM ticket_label_links
        WHERE ticket_id = ? AND ${committed}`,
      id, targetId, event, now, id, event),
      statement(ctx, `INSERT OR IGNORE INTO ticket_merge_relations
        (source_ticket_id,target_ticket_id,relation_type,relation_id,disposition,event_id,created_at)
        SELECT ?,?,'attachment',id,'retained',?,? FROM attachments
        WHERE target_type = 'ticket' AND target_id = ? AND ${committed}`,
      id, targetId, event, now, id, event),
      statement(ctx, `INSERT OR IGNORE INTO ticket_merge_relations
        (source_ticket_id,target_ticket_id,relation_type,relation_id,disposition,event_id,created_at)
        SELECT ?,?,'asset',asset_id,'retained',?,? FROM asset_tickets
        WHERE ticket_id = ? AND ${committed}`,
      id, targetId, event, now, id, event),
      ...(moveReplies ? [statement(ctx, `UPDATE replies SET ticket_id = ?
        WHERE ticket_id = ? AND ${committed}`, targetId, id, event)] : []),
      statement(ctx, `INSERT OR IGNORE INTO ticket_label_links(ticket_id,label_id,assigned_by,assigned_at)
        SELECT ?,label_id,assigned_by,assigned_at FROM ticket_label_links
        WHERE ticket_id = ? AND ${committed}`, targetId, id, event),
      statement(ctx, `DELETE FROM ticket_label_links WHERE ticket_id = ? AND ${committed}`, id, event),
      statement(ctx, `UPDATE tickets SET merged_into_id = ?, merged_at = ?, status = 'closed',
        resolved_at = COALESCE(resolved_at, ?), updated_at = ?, version = version + 1
        WHERE id = ? AND ${committed}`,
      targetId, now, now, now, id, event),
      statement(ctx, `UPDATE tickets SET updated_at = ?, version = version + 1
        WHERE id = ? AND ${committed}`, now, targetId, event),
    ],
  });
  return json({
    ...result,
    mergedReplies: counts?.total ?? 0,
    mergedLabels: labels.results.length,
    mergedAttachments: counts?.attachments ?? 0,
    mergedAssets: counts?.assets ?? 0,
    relations: {
      replies: {
        total: counts?.total ?? 0,
        public: counts?.public_count ?? 0,
        private: counts?.private_count ?? 0,
        cited: counts?.cited_count ?? 0,
        moved: moveReplies,
      },
      labels: labels.results.length,
      attachments: {
        total: counts?.attachments ?? 0,
        private: counts?.private_attachments ?? 0,
      },
      assets: { total: counts?.assets ?? 0 },
    },
    source: await viewTicket(ctx, id),
    target: await viewTicket(ctx, targetId),
  });
}
