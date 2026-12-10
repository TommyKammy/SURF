/**
 * Read-only projection for cross-stage ticket merge relations.
 *
 * The merge batch records what belonged to the source ticket, but attachments
 * and asset links deliberately stay on the original ticket. This module is the
 * only new read surface for those retained records. It reuses the existing
 * attachment and asset handlers, so their current visibility rules (and the
 * original target authorization used by attachment signing/download) remain
 * the authority for every projected row.
 *
 * Cross-group merges keep the source ticket's group and assignee. A source row
 * is therefore shown only to viewers who can still see that original ticket;
 * private replies and attachments are counted and listed only for viewers who
 * can manage it. The merge target's group does not inherit the old records.
 */
import { ticketAssets } from './assets.js';
import { attachmentList } from './attachments.js';
import { HttpError, json, missing } from './http.js';
import { activeActor, staffTicket, statement, visibleTicket, visibleTicketAs, type Context } from './store.js';

interface FamilyRow {
  id: string;
  number: number;
  kind: string;
  title: string;
  status: string;
  merged_into_id: string | null;
  merged_target_number: number | null;
  merged_target_visible: number;
  requester_id: string;
  can_manage: number;
  visible: number;
}

interface RelationRow {
  source_ticket_id: string;
  target_ticket_id: string;
  relation_type: 'reply' | 'label' | 'attachment' | 'asset';
  relation_id: string;
  disposition: 'moved' | 'retained';
}

interface ReplyCountRow {
  ticket_id: string;
  total: number;
  public_count: number;
  private_count: number;
  cited_count: number;
  public_cited_count: number;
}

interface AttachmentProjection {
  count: number;
  items: unknown[];
}

interface OriginalCounts {
  replies: number;
  labels: number;
  attachments: number;
  assets: number;
}

function emptyOriginal(): OriginalCounts {
  return { replies: 0, labels: 0, attachments: 0, assets: 0 };
}

function addOriginal(counts: OriginalCounts, type: RelationRow['relation_type']) {
  if (type === 'reply') counts.replies += 1;
  if (type === 'label') counts.labels += 1;
  if (type === 'attachment') counts.attachments += 1;
  if (type === 'asset') counts.assets += 1;
}

async function finalTarget(ctx: Context, id: string) {
  let current = await statement(ctx, `SELECT id,number,merged_into_id FROM tickets WHERE id = ?`, id)
    .first<{ id: string; number: number; merged_into_id: string | null }>();
  const seen = new Set<string>();
  while (current?.merged_into_id && !seen.has(current.id)) {
    seen.add(current.id);
    const next = await statement(ctx, `SELECT id,number,merged_into_id FROM tickets WHERE id = ?`,
      current.merged_into_id).first<{ id: string; number: number; merged_into_id: string | null }>();
    if (!next) break;
    current = next;
  }
  if (!current) return null;
  // The walk may cross an intermediate target, but the surviving target is
  // only projected when the current actor can still read it.
  const readable = await statement(ctx, `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, current.id).first();
  return readable ? current : null;
}

async function safeAttachments(ctx: Context, id: string): Promise<AttachmentProjection> {
  try {
    const data = await (await attachmentList(ctx, 'ticket', id)).json() as {
      attachments?: unknown[];
    };
    const items = data.attachments ?? [];
    return { count: items.length, items };
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return { count: 0, items: [] };
    throw error;
  }
}

async function safeAssets(ctx: Context, id: string): Promise<AttachmentProjection> {
  try {
    const data = await (await ticketAssets(ctx, id)).json() as { assets?: unknown[] };
    const items = data.assets ?? [];
    return { count: items.length, items };
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return { count: 0, items: [] };
    throw error;
  }
}

export async function ticketMergeRecords(ctx: Context, id: string) {
  const familyCte = `WITH RECURSIVE family(id) AS (
    SELECT ?
    UNION
    SELECT m.source_ticket_id FROM ticket_merges m JOIN family f ON m.target_ticket_id = f.id
  )`;
  const family = (await statement(ctx, `${familyCte}
  SELECT t.id,t.number,t.kind,t.title,t.status,t.merged_into_id,t.requester_id,
    merged_target.number AS merged_target_number,
    ${staffTicket} AS can_manage,
    CASE WHEN ${visibleTicket} THEN 1 ELSE 0 END AS visible,
    CASE WHEN t.merged_into_id IS NOT NULL AND ${visibleTicketAs('merged_target')}
      THEN 1 ELSE 0 END AS merged_target_visible
  FROM family f
  CROSS JOIN tickets t ON t.id = f.id
  JOIN users u ON ${activeActor}
  LEFT JOIN tickets merged_target ON merged_target.id = t.merged_into_id
  ORDER BY t.number,t.id`, id, ctx.actor.id).all<FamilyRow>()).results;
  const viewed = family.find((row) => row.id === id);
  if (!viewed || !viewed.visible) return missing();

  const root = await finalTarget(ctx, id);

  // A recursive family reference keeps the parameter count constant. Binding
  // one placeholder per family row twice used to exceed D1's 100-bind limit
  // when a merge had 51 or more children.
  const relations = (await statement(ctx, `${familyCte}
  SELECT source_ticket_id,target_ticket_id,relation_type,relation_id,disposition
  FROM ticket_merge_relations
  WHERE source_ticket_id IN (SELECT id FROM family)
     OR target_ticket_id IN (SELECT id FROM family)`, id).all<RelationRow>()).results;

  const originals = new Map<string, OriginalCounts>();
  for (const relation of relations) {
    const counts = originals.get(relation.source_ticket_id) ?? emptyOriginal();
    addOriginal(counts, relation.relation_type);
    originals.set(relation.source_ticket_id, counts);
  }

  const replyCounts = new Map<string, ReplyCountRow>();
  {
    const rows = (await statement(ctx, `${familyCte}
    SELECT ticket_id,count(*) AS total,
      count(*) FILTER (WHERE visibility = 'public') AS public_count,
      count(*) FILTER (WHERE visibility = 'private') AS private_count,
      count(*) FILTER (WHERE article_id IS NOT NULL) AS cited_count,
      count(*) FILTER (WHERE visibility = 'public' AND article_id IS NOT NULL) AS public_cited_count
      FROM replies WHERE ticket_id IN (SELECT id FROM family)
      GROUP BY ticket_id`, id).all<ReplyCountRow>()).results;
    for (const row of rows) replyCounts.set(row.ticket_id, row);
  }

  // The surviving target is not a merge source. When an old number is opened,
  // include that source and its siblings so the retained records remain
  // addressable from the old ticket as well.
  const sourceRows = family.filter((row) => row.visible && row.id !== root?.id);
  const sources = [];
  for (const row of sourceRows) {
    const counts = replyCounts.get(row.id);
    const canManage = Boolean(row.can_manage);
    const [attachments, assets] = await Promise.all([
      safeAttachments(ctx, row.id),
      safeAssets(ctx, row.id),
    ]);
    const historical = originals.get(row.id) ?? emptyOriginal();
    const original = {
      replies: canManage ? historical.replies : counts?.public_count ?? 0,
      labels: historical.labels,
      attachments: canManage ? historical.attachments : attachments.count,
      assets: assets.count,
    };
    sources.push({
      id: row.id,
      number: row.number,
      kind: row.kind,
      title: row.title,
      status: row.status,
      merged: Boolean(row.merged_into_id),
      merged_into_id: row.merged_into_id && row.merged_target_visible ? row.merged_into_id : null,
      can_manage: canManage,
      original,
      replies: {
        total: canManage ? counts?.total ?? 0 : counts?.public_count ?? 0,
        public: counts?.public_count ?? 0,
        private: canManage ? counts?.private_count ?? 0 : null,
        cited: canManage ? counts?.cited_count ?? 0 : counts?.public_cited_count ?? 0,
      },
      attachments: {
        total: attachments.count,
        items: attachments.items,
      },
      assets: {
        total: assets.count,
        items: assets.items,
      },
    });
  }

  const totals = sources.reduce((value, source) => ({
    replies: value.replies + source.replies.total,
    attachments: value.attachments + source.attachments.total,
    assets: value.assets + source.assets.total,
  }), { replies: 0, attachments: 0, assets: 0 });

  return json({
    ticket: {
      id: viewed.id,
      number: viewed.number,
      kind: viewed.kind,
      title: viewed.title,
      status: viewed.status,
      requester_id: viewed.requester_id,
      can_manage: Boolean(viewed.can_manage),
      merged: Boolean(viewed.merged_into_id),
      merged_into: viewed.merged_into_id && viewed.merged_target_visible
        ? { id: viewed.merged_into_id, number: viewed.merged_target_number }
        : null,
    },
    root: root ? { id: root.id, number: root.number, merged: root.id !== viewed.id } : null,
    sources,
    totals,
  });
}
