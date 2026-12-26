import { catalogRevisionCarryStatement, prepareCatalogRevisionCarry } from './catalog-revision-carry.js';
import { normalizeWorkflow, type ApprovalWorkflow } from './catalog-publication.js';
import { field, forbidden, HttpError, integer, json, jsonInput } from './http.js';
import { commit, committed, statement, type Context } from './store.js';

// The legacy administrator owns exactly one named final stage. When the
// published route has that shape, the requested owner is written into the new
// revision so catalog_owners and workflow_json cannot drift apart. Routes whose
// approval meaning is different stay editable in the catalog designer only.
async function configuredWorkflow(
  ctx: Context, item: string, version: number, owner: string, currentOwner: string | null,
) {
  const row = await statement(ctx, `SELECT form_json,workflow_json FROM catalog_revisions
    WHERE item_id = ? AND revision = ?`, item, version)
    .first<{ form_json: string | null; workflow_json: string | null }>();
  if (!row?.form_json) return undefined;
  if (!row.workflow_json) {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路を利用できません。');
  }
  let workflow: unknown;
  try {
    workflow = JSON.parse(row.workflow_json);
  } catch {
    throw new HttpError(503, 'WORKFLOW_UNAVAILABLE', '公開承認経路を利用できません。');
  }
  const parsed = normalizeWorkflow(workflow, { partial: false });
  if (!parsed.ok) throw new HttpError(409, 'WORKFLOW_INVALID', '公開承認経路を変更できません。');
  const fixed = parsed.value.steps.filter((step) => step.kind === 'fixed');
  const last = parsed.value.steps[parsed.value.steps.length - 1];
  const canonical = fixed.length === 1 && last?.kind === 'fixed';
  if (!canonical) {
    // Keeping the owner unchanged is a legitimate fulfillment-group edit; it
    // must not pretend to assign a different approver on a group/manager route.
    if (currentOwner === owner) return undefined;
    throw new HttpError(409, 'WORKFLOW_OWNER_NOT_APPLICABLE',
      '指名承認者を一意に決められない経路は管理デザイナーで変更してください。');
  }
  const steps = parsed.value.steps.map((step) =>
    step.kind === 'fixed' ? { ...step, approver_id: owner } : step);
  const next = normalizeWorkflow({ ...parsed.value, steps } as ApprovalWorkflow, { partial: false });
  if (!next.ok) throw new HttpError(409, 'WORKFLOW_INVALID', '公開承認経路を変更できません。');
  return next.value;
}

export async function workflows(ctx: Context) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const guard = "EXISTS (SELECT 1 FROM users WHERE id=? AND active=1 AND role='admin')";
  if (ctx.request.method === 'GET') {
    const [items, people, groups] = await ctx.db.batch([
      statement(ctx,`SELECT v.item_id,v.title,v.revision,v.workflow_revision,v.fulfillment_group_id,
        o.approver_id,(v.form_json IS NOT NULL) AS runtime,v.workflow_json
        FROM catalog_items i JOIN catalog_revisions v ON v.item_id=i.item_id AND v.revision=i.current_revision
        LEFT JOIN catalog_owners o ON o.item_id=i.item_id WHERE ${guard} ORDER BY v.title`,ctx.actor.id),
      statement(ctx,`SELECT id,name FROM users WHERE role IN ('agent','admin') AND active=1 AND NOT EXISTS (SELECT 1 FROM catalog_managers WHERE approver_id=users.id) AND ${guard} ORDER BY name`,ctx.actor.id),
      statement(ctx,`SELECT id,name FROM support_groups WHERE active=1 AND ${guard} ORDER BY name`,ctx.actor.id),
    ]);
    return json({items:items.results, people:people.results, groups:groups.results});
  }
  const body = await jsonInput(ctx.request,['item','version','owner','group']);
  const item = field(body.item,'サービス',40);
  const version = integer(body.version,1,2147483646);
  const owner = field(body.owner,'責任者',80);
  const group = field(body.group,'担当グループ',80);
  const current = await statement(ctx, `SELECT o.approver_id FROM catalog_items i
    LEFT JOIN catalog_owners o ON o.item_id=i.item_id WHERE i.item_id=?`, item)
    .first<{ approver_id: string | null }>();
  if (current) ctx.auditTargetId = item;
  const currentOwner = current?.approver_id ?? null;
  const workflow = await configuredWorkflow(ctx, item, version, owner, currentOwner);
  const carry = await prepareCatalogRevisionCarry(ctx, {
    itemId: item, sourceRevision: version, revision: version + 1,
    fulfillmentGroupId: group, workflow,
  });
  // Extended publications can move the owner while their old requests stay on
  // the pinned route. Legacy rows resolve catalog_owners live, so changing that
  // owner with a pending legacy request would break the old execution contract.
  const legacyOwnerGate = carry.formJson === null
    ? 'AND (o.approver_id=? OR NOT EXISTS (SELECT 1 FROM catalog_requests WHERE item_id=i.item_id AND state IN (\'manager\',\'owner\',\'returned\')))'
    : '';
  const result = await commit(ctx,{
    action:'workflow.configure', target:item, input:[item,version,owner,group],
    gate:`SELECT 1 FROM catalog_items i LEFT JOIN catalog_owners o ON o.item_id=i.item_id
      WHERE i.item_id=? AND i.current_revision=? AND ${guard}
      AND EXISTS (SELECT 1 FROM users WHERE id=? AND active=1 AND role IN ('agent','admin'))
      AND EXISTS (SELECT 1 FROM support_groups WHERE id=? AND active=1)
      AND NOT EXISTS (SELECT 1 FROM catalog_managers WHERE approver_id=?)
      ${legacyOwnerGate}`,
    gateArgs:[item,version,ctx.actor.id,owner,group,owner,...(legacyOwnerGate ? [owner] : [])],
    detail:"json_object('item',?,'revision',?,'owner',?,'group',?)",detailArgs:[item,version+1,owner,group],
    write:(event,now)=>[
      catalogRevisionCarryStatement(ctx,event,now,carry),
      statement(ctx,`UPDATE catalog_items SET current_revision=? WHERE item_id=? AND ${committed}`,version+1,item,event),
      statement(ctx,`INSERT INTO catalog_owners(item_id,approver_id)
        SELECT ?,? WHERE ${committed}
        ON CONFLICT(item_id) DO UPDATE SET approver_id=excluded.approver_id
        WHERE catalog_owners.approver_id != excluded.approver_id`,item,owner,event),
    ],
  });
  if (!result.replay && currentOwner !== owner &&
      (ctx.actor.id === owner || ctx.actor.id === currentOwner)) {
    // The catalog_owners triggers raise the old/new approver's authz_version in
    // this same batch. Mirror that known bump only; do not reload the row, so a
    // concurrent permission change still fails the post-route check.
    ctx.actor.authz_version += 1;
  }
  return json(result);
}
