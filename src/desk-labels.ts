import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, rows, staffTicket, statement, visibleTicket, type Context } from './store.js';

const labelCapacity = 20;

const namedColors: Record<string, string> = {
  紫: '#8063ac', 青: '#467db0', 緑: '#428267', 橙: '#ae743b', 赤: '#b75560',
  purple: '#8063ac', blue: '#467db0', green: '#428267', orange: '#ae743b', red: '#b75560',
};

export interface LabelRow {
  id: string;
  name: string;
  color: string;
  created_by?: string | null;
  creator?: string | null;
  created_at?: string;
  ticket_count?: number;
}

export function labelColor(value: unknown, fallback = '#467db0'): string {
  if (value === undefined || value === null || value === '') return fallback;
  const color = field(value, '色', 20);
  const normalized = (namedColors[color.toLowerCase()] ?? namedColors[color] ?? color).toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(normalized)) {
    return invalid('色は #467DB0 のような6桁の色コードで指定してください。');
  }
  return normalized;
}

export async function labelIdFor(name: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(name.trim().toLocaleLowerCase()));
  return 'l-' + Array.from(new Uint8Array(digest).subarray(0, 12), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function staff(ctx: Context) {
  if (ctx.actor.role === 'requester') return forbidden();
}

export function stringList(value: unknown, label: string, max: number, maxLength = 80) {
  if (value === undefined) return [] as string[];
  if (!Array.isArray(value) || value.length > max) return invalid(`${label}は最大${max}件です。`);
  return [...new Set(value.map((entry) => field(entry, label, maxLength)))];
}

interface NewLabel {
  name: string;
  color: string;
}

function newLabels(value: unknown): NewLabel[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5) return invalid('新規ラベルは最大5件です。');
  const seen = new Set<string>();
  return value.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return invalid('新規ラベルの形式を確認してください。');
    }
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).some((key) => !['name', 'color'].includes(key))) {
      return invalid('新規ラベルの入力項目を確認してください。');
    }
    const name = field(record.name, 'ラベル名', 32);
    const key = name.toLocaleLowerCase();
    if (seen.has(key)) return invalid('同じ名前の新規ラベルが重複しています。');
    seen.add(key);
    return { name, color: labelColor(record.color) };
  });
}

export async function labelList(ctx: Context) {
  staff(ctx);
  const labels = await rows<LabelRow>(statement(ctx, `SELECT l.id,l.name,l.color,l.created_by,
    creator.name AS creator,l.created_at,
    (SELECT count(*) FROM ticket_label_links tl WHERE tl.label_id = l.id) AS ticket_count
    FROM ticket_labels l LEFT JOIN users creator ON creator.id = l.created_by
    JOIN users u ON ${activeActor}
    WHERE u.role IN ('agent','admin') ORDER BY l.name,l.id`, ctx.actor.id));
  return json({ labels });
}

export async function labelCreate(ctx: Context) {
  staff(ctx);
  const body = await jsonInput(ctx.request, ['name', 'color']);
  const name = field(body.name, 'ラベル名', 32);
  const color = labelColor(body.color);
  const existing = await statement(ctx, `SELECT l.id,l.name,l.color FROM ticket_labels l
    JOIN users u ON ${activeActor} WHERE lower(l.name) = lower(?)`, ctx.actor.id, name)
    .first<LabelRow>();
  if (existing) return json({ label: existing, reused: true });
  const id = await labelIdFor(name);
  const result = await commit(ctx, {
    action: 'label.create',
    target: id,
    input: [id, name, color],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role IN ('agent','admin')
      AND NOT EXISTS (SELECT 1 FROM ticket_labels l WHERE lower(l.name) = lower(?))`,
    gateArgs: [ctx.actor.id, name],
    detail: "json_object('color',?)",
    detailArgs: [color],
    write: (event, now) => [
      statement(ctx, `INSERT OR IGNORE INTO ticket_labels(id,name,color,created_by,created_at)
        SELECT ?,?,?,?,? WHERE ${committed}`, id, name, color, ctx.actor.id, now, event),
    ],
  });
  const label = await statement(ctx, `SELECT id,name,color,created_at FROM ticket_labels WHERE id = ?`, id)
    .first<LabelRow>();
  return json({ ...result, label, reused: false }, result.replay ? 200 : 201);
}

export async function ticketLabelsUpdate(ctx: Context, id: string) {
  staff(ctx);
  const body = await jsonInput(ctx.request, ['version', 'labelIds', 'newLabels', 'addLabelIds']);
  const version = integer(body.version, 1, 2_147_483_647);
  const additive = Object.hasOwn(body, 'addLabelIds');
  const additions = newLabels(body.newLabels);
  if (additive && (Object.hasOwn(body, 'labelIds') || additions.length > 0)) {
    return invalid('追加と置換は同時に指定できません。');
  }
  const addIds = additive ? stringList(body.addLabelIds, '追加ラベル', labelCapacity) : [];
  const requestedIds = additive ? [] : stringList(body.labelIds, 'ラベル', labelCapacity);
  const lookupIds = additive ? addIds : requestedIds;

  const current = await statement(ctx, `SELECT t.id,t.version,t.merged_into_id,
    ${staffTicket} AS can_manage
    FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ? AND ${visibleTicket}`, ctx.actor.id, id)
    .first<{ id: string; version: number; merged_into_id: string | null; can_manage: number }>();
  if (!current) return missing();
  if (!current.can_manage) return forbidden();

  const existing = await rows<LabelRow>(statement(ctx, `SELECT id,name,color FROM ticket_labels
    WHERE id IN (${lookupIds.length ? lookupIds.map(() => '?').join(',') : "''"})`, ...lookupIds));
  if (existing.length !== lookupIds.length) return invalid('選択したラベルが見つかりません。');

  if (additive) {
    if (current.merged_into_id !== null) return conflict();
    const currentLabels = await rows<LabelRow>(statement(ctx, `SELECT l.id,l.name,l.color
      FROM ticket_label_links tl JOIN ticket_labels l ON l.id = tl.label_id
      WHERE tl.ticket_id = ? ORDER BY l.name,l.id`, id));
    const currentIds = new Set(currentLabels.map((label) => label.id));
    const newIds = addIds.filter((labelId) => !currentIds.has(labelId));
    if (currentLabels.length + newIds.length > labelCapacity) {
      return invalid('ラベルは1チケットあたり20件までです。');
    }
    const addJson = JSON.stringify(addIds);
    let result;
    try {
      result = await commit(ctx, {
        action: 'ticket.labels',
        target: id,
        input: [id, version, { addLabelIds: addIds }],
        gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
          WHERE t.id = ? AND t.version = ? AND t.merged_into_id IS NULL
          AND ${staffTicket}
          AND (SELECT COUNT(*) FROM ticket_label_links tl WHERE tl.ticket_id = t.id)
            + (SELECT COUNT(*) FROM json_each(?) j
               WHERE NOT EXISTS (SELECT 1 FROM ticket_label_links tl
                 WHERE tl.ticket_id = t.id AND tl.label_id = j.value))
            <= ${labelCapacity}
          AND EXISTS (SELECT 1 FROM json_each(?) m
            WHERE NOT EXISTS (SELECT 1 FROM ticket_label_links tl
              WHERE tl.ticket_id = t.id AND tl.label_id = m.value))`,
        gateArgs: [ctx.actor.id, id, version, addJson, addJson],
        // The audit detail is computed in the same batch as the inserts, so
        // it lists exactly the labels that are not present before this
        // transaction. A concurrent identical request inserts 0 links and
        // fails the gate, leaving no duplicate audit row behind.
        detail: `json_object('added',
          json(coalesce((SELECT json_group_array(id) FROM (
            SELECT l.id AS id FROM ticket_labels l
            WHERE l.id IN (SELECT value FROM json_each(?))
              AND NOT EXISTS (SELECT 1 FROM ticket_label_links tl
                WHERE tl.ticket_id = ? AND tl.label_id = l.id)
            ORDER BY l.id
          )), '[]')),
          'removed',json('[]'),'created',json('[]'))`,
        detailArgs: [addJson, id],
        write: (event, now) => addIds.map((labelId) => statement(ctx,
          `INSERT OR IGNORE INTO ticket_label_links
            (ticket_id,label_id,assigned_by,assigned_at) SELECT ?,?,?,? WHERE ${committed}`,
          id, labelId, ctx.actor.id, now, event)),
      });
    } catch (error) {
      if (error instanceof HttpError && error.status === 409) {
        const operationId = ctx.request.headers.get('idempotency-key') ?? '';
        const existingOperation = operationId
          ? await statement(ctx, `SELECT 1 FROM operations
            WHERE actor_id = ? AND operation_id = ?`, ctx.actor.id, operationId).first()
          : null;
        if (!existingOperation) {
          const linkedRows = await rows<{ label_id: string }>(statement(ctx,
            'SELECT label_id FROM ticket_label_links WHERE ticket_id = ?', id));
          const linked = new Set(linkedRows.map((row) => row.label_id));
          const missing = addIds.filter((labelId) => !linked.has(labelId)).length;
          if (linkedRows.length + missing > labelCapacity) {
            return invalid('ラベルは1チケットあたり20件までです。');
          }
          const latest = await statement(ctx, `SELECT t.version,t.merged_into_id,
            ${staffTicket} AS can_manage
            FROM tickets t JOIN users u ON ${activeActor} WHERE t.id = ?`, ctx.actor.id, id)
            .first<{ version: number; merged_into_id: string | null; can_manage: number }>();
          if (missing === 0 && latest?.can_manage && latest.merged_into_id === null &&
              Number(latest.version) === version) {
            const labels = await rows<LabelRow>(statement(ctx, `SELECT l.id,l.name,l.color,l.created_at
              FROM ticket_label_links tl JOIN ticket_labels l ON l.id = tl.label_id
              WHERE tl.ticket_id = ? ORDER BY l.name,l.id`, id));
            return json({ operationId, targetId: id, replay: false, labels });
          }
        }
      }
      throw error;
    }
    const labels = await rows<LabelRow>(statement(ctx, `SELECT l.id,l.name,l.color,l.created_at
      FROM ticket_label_links tl JOIN ticket_labels l ON l.id = tl.label_id
      WHERE tl.ticket_id = ? ORDER BY l.name,l.id`, id));
    return json({ ...result, labels });
  }

  const allLabels = await rows<LabelRow>(statement(ctx, 'SELECT id,name,color FROM ticket_labels'));
  const byName = new Map(allLabels.map((label) => [label.name.toLocaleLowerCase(), label]));
  const final: LabelRow[] = [...existing];
  const creates: Array<LabelRow & { id: string }> = [];
  for (const addition of additions) {
    const found = byName.get(addition.name.toLocaleLowerCase());
    if (found) {
      if (!final.some((label) => label.id === found.id)) final.push(found);
      continue;
    }
    const label = { id: await labelIdFor(addition.name), name: addition.name, color: addition.color };
    byName.set(addition.name.toLocaleLowerCase(), label);
    final.push(label);
    creates.push(label);
  }
  const finalIds = [...new Set(final.map((label) => label.id))].sort();
  const currentLabels = await rows<LabelRow>(statement(ctx, `SELECT l.id,l.name,l.color
    FROM ticket_label_links tl JOIN ticket_labels l ON l.id = tl.label_id
    WHERE tl.ticket_id = ? ORDER BY l.name,l.id`, id));
  const currentIds = new Set(currentLabels.map((label) => label.id));
  const finalSet = new Set(finalIds);
  const added = final.filter((label) => !currentIds.has(label.id)).map((label) => label.id);
  const removed = currentLabels.filter((label) => !finalSet.has(label.id)).map((label) => label.id);
  const created = creates.map((label) => label.id);

  const result = await commit(ctx, {
    action: 'ticket.labels',
    target: id,
    input: [id, version, finalIds, additions],
    gate: `SELECT 1 FROM tickets t JOIN users u ON ${activeActor}
      WHERE t.id = ? AND t.version = ? AND t.merged_into_id IS NULL
      AND ${staffTicket}`,
    gateArgs: [ctx.actor.id, id, version],
    detail: "json_object('added',json(?),'removed',json(?),'created',json(?))",
    detailArgs: [JSON.stringify(added), JSON.stringify(removed), JSON.stringify(created)],
    write: (event, now) => {
      const writes = creates.map((label) => statement(ctx, `INSERT OR IGNORE INTO ticket_labels
        (id,name,color,created_by,created_at) SELECT ?,?,?,?,? WHERE ${committed}`,
      label.id, label.name, label.color, ctx.actor.id, now, event));
      const keep = finalIds.length
        ? ` AND label_id NOT IN (${finalIds.map(() => '?').join(',')})`
        : '';
      writes.push(statement(ctx, `DELETE FROM ticket_label_links
        WHERE ticket_id = ?${keep} AND ${committed}`, id, ...finalIds, event));
      for (const labelId of finalIds) {
        writes.push(statement(ctx, `INSERT OR IGNORE INTO ticket_label_links
          (ticket_id,label_id,assigned_by,assigned_at) SELECT ?,?,?,? WHERE ${committed}`,
        id, labelId, ctx.actor.id, now, event));
      }
      return writes;
    },
  });
  const labels = await rows<LabelRow>(statement(ctx, `SELECT l.id,l.name,l.color,l.created_at
    FROM ticket_label_links tl JOIN ticket_labels l ON l.id = tl.label_id
    WHERE tl.ticket_id = ? ORDER BY l.name,l.id`, id));
  return json({ ...result, labels });
}
