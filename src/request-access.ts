/**
 * Shared read/manage predicates for catalog requests.
 *
 * Rows created before extended publications keep the legacy two-step
 * authorization based on manager_id/owner_id and catalog_owners. Extended
 * Draflow rows use only their pinned route snapshot and the same handover,
 * delegation-period and decision-history rules as runtimeRequestRead in
 * workflow-runtime.ts. Keeping the rule in one place makes list, upload,
 * inspection, signing and download checks agree without duplicating a second
 * authorization model in the attachment module.
 *
 * The SQL fragments expect the aliases `r` (catalog_requests) and `u`
 * (current active user).
 */

import { catalogEffectiveApproverSql } from './catalog-approver.js';

export const requestNowExpression = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export function requestEffectiveApproverSql(alias: string) {
  return `CASE WHEN ${alias}.step_index IS NULL THEN NULL
    ELSE ${catalogEffectiveApproverSql(alias)} END`;
}

export function requestDelegationSql(approver: string, actor = 'u') {
  return `EXISTS (SELECT 1 FROM catalog_approval_delegations d
    WHERE d.delegator_id = ${approver} AND d.delegate_id = ${actor}.id AND d.state = 'active'
      AND d.starts_at <= ${requestNowExpression} AND d.ends_at >= ${requestNowExpression})`;
}

// A delegate acts under their own identity. Resubmission starts a new history.
export function notDecided(request:string, user:string) {
  return `NOT EXISTS (SELECT 1 FROM catalog_request_steps prior
    WHERE prior.request_id=${request}.id AND prior.content_version=${request}.content_version
      AND prior.actor_id=${user})`;
}

export function notSubmitter(request:string, user:string) {
  return `NOT EXISTS (SELECT 1 FROM operations submitted
    WHERE submitted.action='catalog.submit' AND submitted.target_id=${request} AND submitted.actor_id=${user})`;
}

export function requestAccessSql() {
  const approver = requestEffectiveApproverSql('r');
  const approverActive = `EXISTS (SELECT 1 FROM users approver
    WHERE approver.id = (${approver}) AND approver.active = 1
      AND approver.role IN ('agent','admin'))`;
  // A past decision (including one made as a delegate) keeps read access for
  // the current content version, matching runtimeRequestRead.
  const pastActor = `EXISTS (SELECT 1 FROM catalog_request_steps s
    WHERE s.request_id = r.id AND s.content_version = r.content_version
      AND (s.actor_id = u.id OR s.delegated_from = u.id))`;

  const legacyManager = `(r.manager_id = u.id AND u.role IN ('agent','admin'))`;
  const legacyOwner = `EXISTS (SELECT 1 FROM catalog_owners o
    WHERE o.item_id = r.item_id AND o.approver_id = u.id AND o.approver_id = r.owner_id)`;
  const legacyOwnerAtStep = `(${legacyOwner} AND (r.state = 'owner' OR EXISTS (
    SELECT 1 FROM catalog_approvals a
    WHERE a.request_id = r.id AND a.content_version = r.content_version
      AND a.step = 'owner' AND a.actor_id = u.id)))`;
  const legacyManage = `(u.role = 'admin' OR (u.role = 'agent'
    AND (${legacyManager} OR ${legacyOwnerAtStep})))`;

  const runtimeManage = `(u.role = 'admin' OR (${pastActor} AND r.workflow_state IS NOT 'routing') OR (
    u.role IN ('agent','admin') AND ${approverActive} AND ${notSubmitter('r.id','u.id')}
    AND (${approver} = u.id OR ${requestDelegationSql(approver)})))`;
  const manage = `((r.route_json IS NOT NULL AND ${runtimeManage})
    OR (r.route_json IS NULL AND ${legacyManage}))`;

  return {
    manage,
    visible: `(r.requester_id = u.id OR ${manage})`,
  };
}
