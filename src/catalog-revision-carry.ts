import {
  compileWorkflowState,
  digestJson,
  legacyFieldsProjection,
  validateCatalogDefinition,
  type ApprovalWorkflow,
} from './catalog-publication.js';
import { HttpError } from './http.js';
import { committed, statement, type Context } from './store.js';

// A carried revision is a new publication derived from one immutable published
// revision. Legacy rows keep their NULL publication extensions and workflow
// revision so the old two-step runtime keeps working; extended rows are rebuilt
// through the same validation, state compilation and digest path as publication.
interface RevisionSourceRow {
  item_id: string;
  revision: number;
  title: string;
  summary: string;
  fields_json: string;
  ticket_category: string;
  fulfillment_group_id: string;
  workflow_revision: number;
  form_json: string | null;
  workflow_json: string | null;
  state_definition_json: string | null;
  workflow_digest: string | null;
  content_digest: string | null;
  restored_from: number | null;
}

export interface CatalogRevisionCarry {
  itemId: string;
  sourceRevision: number;
  revision: number;
  workflowRevision: number;
  title: string;
  summary: string;
  fieldsJson: string;
  ticketCategory: string;
  fulfillmentGroupId: string;
  formJson: string | null;
  workflowJson: string | null;
  stateDefinitionJson: string | null;
  workflowDigest: string | null;
  contentDigest: string | null;
  restoredFrom: number | null;
}

function publishedJson(source: string, label: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    throw new HttpError(503, 'CATALOG_SNAPSHOT_UNAVAILABLE', `${label}を引き継げません。`);
  }
}

export async function prepareCatalogRevisionCarry(
  ctx: Context,
  input: {
    itemId: string;
    sourceRevision: number;
    revision: number;
    fulfillmentGroupId: string;
    workflow?: ApprovalWorkflow;
    // Group handover replaces an approval-only group reference in the copied
    // route. The pinned route of an existing request is never rewritten.
    approvalGroupHandover?: { from: string; to: string };
  },
): Promise<CatalogRevisionCarry> {
  const row = await statement(ctx, `SELECT item_id,revision,title,summary,fields_json,ticket_category,
      fulfillment_group_id,workflow_revision,form_json,workflow_json,state_definition_json,
      workflow_digest,content_digest,restored_from
    FROM catalog_revisions WHERE item_id=? AND revision=?`, input.itemId, input.sourceRevision)
    .first<RevisionSourceRow>();
  if (!row) {
    throw new HttpError(409, 'CONFLICT', '公開版が更新されています。最新の内容を確認してください。');
  }
  const base: CatalogRevisionCarry = {
    itemId: row.item_id,
    sourceRevision: row.revision,
    revision: input.revision,
    workflowRevision: row.workflow_revision,
    title: row.title,
    summary: row.summary,
    fieldsJson: row.fields_json,
    ticketCategory: row.ticket_category,
    fulfillmentGroupId: input.fulfillmentGroupId,
    formJson: null,
    workflowJson: null,
    stateDefinitionJson: null,
    workflowDigest: null,
    contentDigest: null,
    restoredFrom: null,
  };
  // Rows published before 0005 only have the legacy columns. Copying them as
  // before keeps their two-step workflow and pending-request contract intact.
  if (row.form_json === null || row.workflow_json === null) return base;

  const sourceContent = validateCatalogDefinition({
    title: row.title,
    summary: row.summary,
    category: row.ticket_category,
    fulfillment_group_id: input.fulfillmentGroupId,
    fields: publishedJson(row.form_json, '公開フォーム'),
    workflow: publishedJson(row.workflow_json, '公開承認経路'),
  }, { partial: false });
  if (!sourceContent.ok) {
    throw new HttpError(503, 'CATALOG_SNAPSHOT_UNAVAILABLE', '公開版の定義を引き継げません。');
  }
  const sourceWorkflow = input.workflow ?? sourceContent.value.workflow;
  const moved = input.approvalGroupHandover;
  const workflow = moved
    ? {
      ...sourceWorkflow,
      steps: sourceWorkflow.steps.map((step) => step.kind === 'group' && step.group_id === moved.from
        ? { ...step, group_id: moved.to }
        : step),
    }
    : sourceWorkflow;
  const content = validateCatalogDefinition({
    ...sourceContent.value,
    workflow,
  }, { partial: false });
  if (!content.ok) {
    throw new HttpError(503, 'CATALOG_SNAPSHOT_UNAVAILABLE', '公開版の承認経路を引き継げません。');
  }

  const workflowRevision = input.revision + 1;
  const compiled = await compileWorkflowState(content.value.workflow, {
    item_id: row.item_id,
    title: content.value.title,
    revision: workflowRevision,
  });
  if (!compiled.validation.ok) {
    throw new HttpError(503, 'CATALOG_SNAPSHOT_UNAVAILABLE', '公開版の State 定義を引き継げません。');
  }
  const contentDigest = await digestJson({
    title: content.value.title,
    summary: content.value.summary,
    category: content.value.category,
    fulfillment_group_id: content.value.fulfillment_group_id,
    fields: content.value.fields,
    workflow: content.value.workflow,
  });

  return {
    ...base,
    workflowRevision,
    fieldsJson: JSON.stringify(legacyFieldsProjection(content.value.fields)),
    formJson: JSON.stringify(content.value.fields),
    workflowJson: JSON.stringify({ ...content.value.workflow, revision: workflowRevision }),
    stateDefinitionJson: JSON.stringify(compiled.state_definition),
    workflowDigest: compiled.workflow_digest,
    contentDigest,
    restoredFrom: row.restored_from,
  };
}

export function catalogRevisionCarryStatement(
  ctx: Context,
  event: string,
  now: string,
  carry: CatalogRevisionCarry,
) {
  // Legacy carries keep the pre-0005 NULL metadata; extended carries are a new
  // publication by the current actor, mirroring catalog-designer publish/restore.
  const extended = carry.formJson !== null;
  return statement(ctx, `INSERT INTO catalog_revisions
      (item_id,revision,title,summary,fields_json,ticket_category,fulfillment_group_id,workflow_revision,
       form_json,workflow_json,state_definition_json,workflow_digest,content_digest,created_by,created_at,restored_from)
    SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
  carry.itemId, carry.revision, carry.title, carry.summary, carry.fieldsJson, carry.ticketCategory,
  carry.fulfillmentGroupId, carry.workflowRevision, carry.formJson, carry.workflowJson,
  carry.stateDefinitionJson, carry.workflowDigest, carry.contentDigest,
  extended ? ctx.actor.id : null, extended ? now : null, carry.restoredFrom, event);
}
