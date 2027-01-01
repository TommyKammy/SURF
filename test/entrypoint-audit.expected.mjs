// Hand-written expected audit rows for each HTTP entrypoint.
// Values come from docs/entrypoints.md, docs/export-audit.md, the audit
// contracts and the source code; they are not generated from responses.
//
// Row stores:
// - operations: commit() and recordExport() rows (action, actor_id, target_id)
// - access_events: authentication/SCIM/refusal rows (action, actor_id, reason_code, target_id)
// - governance_access_events: governance read receipts (action, actor_id, target_type, target_id)
// - receipt: external client receipt tables (surf_case_reads, surf_proposal_access,
//   surf_draft_access, surf_report_reads)

export const U = Object.freeze({ type: 'uuid' });
export const LABEL = Object.freeze({ type: 'label' });
export const SUPPORT = Object.freeze({ type: 'support-proposal' });
export const MONTHLY = Object.freeze({ type: 'monthly-report' });
export const HASH = Object.freeze({ type: 'sha256' });
export const prefix = (value) => Object.freeze({ type: 'prefix', prefix: value });

const op = (action, actor, target) => Object.freeze({
  store: 'operations', action, actor, target,
});
const ae = (action, actor, reason, target = null) => Object.freeze({
  store: 'access_events', action, actor, reason, target,
});
const gov = (action, actor, targetType, target = null) => Object.freeze({
  store: 'governance_access_events', action, actor, targetType, target,
});
const caseRead = (action, actor, extra = {}) => Object.freeze({
  store: 'receipt', table: 'surf_case_reads', action, actor, target: null, ...extra,
});
const proposalAccess = (action, actor, target = null, extra = {}) => Object.freeze({
  store: 'receipt', table: 'surf_proposal_access', action, actor, target, ...extra,
});
const draftAccess = (action, actor, target = null, extra = {}) => Object.freeze({
  store: 'receipt', table: 'surf_draft_access', action, actor, target, ...extra,
});
const reportRead = (actor = 'report-a') => Object.freeze({
  store: 'receipt', table: 'surf_report_reads', action: 'summary', actor, target: null,
  purpose: 'reporting',
});

export const EXPECTED_AUDIT = Object.freeze({
  // Read/export entrypoints that leave audit rows.
  'GET /api/v1/audit': { who: 'admin', rows: [gov('audit.read', 'admin', 'audit', null)] },
  'GET /api/v1/asset-review/export': { who: 'admin', rows: [op('inventory.export', 'admin', U)] },
  'GET /api/v1/reports': {
    who: 'admin',
    cases: [
      { name: 'csv', query: { format: 'csv' }, rows: [op('report.export', 'admin', 'report:summary')] },
      { name: 'details', query: { format: 'details' }, rows: [op('report.export', 'admin', 'report:details')] },
    ],
  },
  'GET /api/v1/reports/monthly': {
    who: 'admin',
    query: { format: 'csv', month: '2020-01' },
    rows: [op('report.monthly.export', 'admin', MONTHLY)],
  },
  'GET /api/v1/policies/{uuid}/original': { who: 'agent', rows: [op('policy.original.download', 'agent', U)] },
  'GET /api/v1/tickets/{uuid}/attachments/{uuid}/download': {
    who: 'owner', rows: [op('attachment.download', 'requester', U)],
  },
  'GET /api/v1/requests/{uuid}/attachments/{uuid}/download': {
    who: 'owner', rows: [op('attachment.download', 'requester', U)],
  },
  'GET /api/v1/governance': { who: 'admin', rows: [gov('governance.overview.read', 'admin', 'governance', null)] },
  'GET /api/v1/governance/reviews': {
    who: 'agent', rows: [gov('governance.review.list', 'agent', 'governance_review', null)],
  },
  'GET /api/v1/governance/retention': {
    who: 'admin', rows: [gov('governance.retention.read', 'admin', 'retention', null)],
  },
  'GET /api/v1/governance/restore': {
    who: 'admin', rows: [gov('governance.restore.read', 'admin', 'restore', U)],
  },
  'GET /api/v1/governance/external-returns': {
    who: 'admin', query: { target: 'a0000000-0000-4000-8000-000000000001' },
    rows: [gov('governance.external-returns.read', 'admin', 'external_return', U)],
  },
  'GET /api/v1/governance/external-stops': {
    who: 'admin', rows: [gov('governance.external-stops.read', 'admin', 'external_stops', null)],
  },
  'GET /api/v1/external/summary': { who: 'none', rows: [reportRead()] },
  'GET /api/v1/external/incidents': {
    who: 'none', rows: [caseRead('incident.list', 'monitor', { result: 'OK' })],
  },
  'GET /api/v1/external/incidents/{uuid}': {
    who: 'none', setup: 'external-incident',
    rows: [caseRead('incident.get', 'monitor', { result: 'OK' })],
  },
  'GET /api/v1/external/requests': {
    who: 'none', rows: [caseRead('request.list', 'monitor', { result: 'OK' })],
  },
  'GET /api/v1/external/requests/{uuid}': {
    who: 'none', rows: [caseRead('request.get', 'monitor', { result: 'OK' })],
  },
  'GET /api/v1/external/incident-proposals': {
    who: 'none', query: { externalRef: 'fixture-proposal-1' },
    rows: [proposalAccess('read', 'monitor', U, { result: 'OK' })],
  },
  'GET /api/v1/external/incident-proposals/{uuid}': {
    who: 'none', rows: [proposalAccess('read', 'monitor', U, { result: 'OK' })],
  },
  'GET /api/v1/external/catalog-items/{item}': {
    who: 'none', rows: [draftAccess('catalog', 'monitor', null, { result: 'OK' })],
  },
  'GET /api/v1/external/request-drafts': {
    who: 'none', query: { externalRef: 'fixture-draft-1' },
    rows: [draftAccess('read', 'monitor', U, { result: 'OK' })],
  },
  'GET /api/v1/external/request-drafts/{uuid}': {
    who: 'none', rows: [draftAccess('read', 'monitor', U, { result: 'OK' })],
  },

  // Development login and OIDC/session boundaries.
  'POST /api/v1/local/login': { none: 'Development login creates only a local session; it writes no audit row.' },
  'POST /api/v1/integrations/{chatSource}/events': {
    who: 'none', setup: 'chat-ticket', rows: [op('ticket.create', 'requester', U)],
  },
  'POST /api/v1/integrations/idp/exchange': {
    who: 'none', setup: 'idp-exchange',
    none: 'A successful mock IdP assertion exchange creates only an integration session.',
  },
  'POST /api/v1/integrations/idp/revoke': {
    who: 'none', setup: 'idp-revoke',
    none: 'Revoking an integration session only marks that session revoked.',
  },

  // SCIM 2.0.
  'POST /api/v1/scim/v2/Users': {
    who: 'none', setup: 'scim-user-create', rows: [ae('scim.user.create', null, 'OK')],
  },
  'PUT /api/v1/scim/v2/Users/{scim}': {
    who: 'none', setup: 'scim-user-put', rows: [ae('scim.user.update', null, 'OK')],
  },
  'PATCH /api/v1/scim/v2/Users/{scim}': {
    who: 'none', setup: 'scim-user-patch', rows: [ae('scim.user.update', null, 'OK')],
  },
  'DELETE /api/v1/scim/v2/Users/{scim}': {
    who: 'none', setup: 'scim-user-delete', rows: [ae('scim.user.delete', null, 'OK')],
  },
  'POST /api/v1/scim/v2/Groups': {
    who: 'none', setup: 'scim-group-create', rows: [ae('scim.group.create', null, 'OK')],
  },
  'PUT /api/v1/scim/v2/Groups/{scim}': {
    who: 'none', setup: 'scim-group-put', rows: [ae('scim.group.update', null, 'OK')],
  },
  'PATCH /api/v1/scim/v2/Groups/{scim}': {
    who: 'none', setup: 'scim-group-patch', rows: [ae('scim.group.update', null, 'OK')],
  },
  'DELETE /api/v1/scim/v2/Groups/{scim}': {
    who: 'none', setup: 'scim-group-delete', rows: [ae('scim.group.delete', null, 'OK')],
  },

  // Scheduled work with dedicated company key.
  'POST /api/v1/scheduled/sla-alerts': {
    who: 'none', rows: [op('sla.alert.scan', 'system-scheduler', 'sla:alerts')],
  },
  'POST /api/v1/scheduled/automation': {
    who: 'none', none: 'An automatic scan with no idle-ticket candidates returns 200 without an audit row.',
  },
  'POST /api/v1/scheduled/draflow': {
    who: 'none', none: 'An automatic scan with no due Draflow jobs returns 200 without an audit row.',
  },
  'POST /api/v1/scheduled/schedules': {
    who: 'none', none: 'An automatic scan with no due schedules returns 200 without an audit row.',
  },
  'POST /api/v1/scheduled/absences': {
    who: 'none', none: 'An automatic scan with no absence transition returns 200 without an audit row.',
  },
  'POST /api/v1/scheduled/monthly-report': {
    who: 'none', rows: [op('report.monthly', 'system-scheduler', MONTHLY)],
  },
  'POST /api/v1/scheduled/deliveries': {
    who: 'none', rows: [op('delivery.process', 'system-scheduler', 'delivery:queue')],
  },
  'POST /api/v1/scheduled/retention': {
    who: 'none', rows: [op('retention.run', 'system-scheduler', 'retention:scan')],
  },

  // External write entrypoints (receipt tables).
  'POST /api/v1/external/incident-proposals': {
    who: 'none', setup: 'external-proposal-create',
    rows: [proposalAccess('create', 'monitor', U, { result: 'NEW' })],
  },
  'POST /api/v1/external/request-drafts': {
    who: 'none', setup: 'external-draft-create',
    rows: [draftAccess('create', 'monitor', U, { result: 'NEW' })],
  },

  // Screen session.
  'POST /api/v1/local/logout': {
    who: 'owner', none: 'Logout clears the session row and writes no audit row.',
  },
  'POST /api/v1/auth/sso/logout': {
    who: 'owner', rows: [ae('oidc.logout', 'requester', 'OK')],
  },
  'POST /api/v1/case-viewers': {
    who: 'owner', rows: [ae('case-viewer.lookup-requester', 'requester', 'ISSUED')],
  },
  'POST /api/v1/request-drafts/{uuid}/discard': {
    who: 'owner', rows: [op('draft.discard', 'requester', U)],
  },
  'POST /api/v1/request-drafts/{uuid}/review': {
    who: 'owner', rows: [op('draft.review', 'requester', U)],
  },
  'POST /api/v1/request-drafts/{uuid}/submit': {
    who: 'owner', rows: [op('catalog.submit', 'requester', U)],
  },
  'POST /api/v1/incident-proposals/{uuid}/review': {
    who: 'agent', rows: [op('proposal.review', 'agent', U)],
  },
  'POST /api/v1/incident-proposals/{uuid}/accept': {
    who: 'agent', rows: [op('ticket.create', 'agent', U)],
  },
  'POST /api/v1/incident-proposals/{uuid}/reject': {
    who: 'agent', rows: [op('proposal.reject', 'agent', U)],
  },
  'POST /api/v1/asset-review/check': {
    who: 'owner',
    cases: [
      { name: 'confirm', rows: [op('inventory.confirm', 'requester', U)] },
      { name: 'report', setup: 'inventory-check-report', rows: [op('inventory.report', 'requester', U)] },
      { name: 'verify', who: 'admin', rows: [op('inventory.verify', 'admin', U)] },
    ],
  },
  'POST /api/v1/asset-review/open': {
    who: 'admin', rows: [op('inventory.open', 'admin', U)],
  },
  'POST /api/v1/asset-review/close': {
    who: 'admin', rows: [op('inventory.close', 'admin', U)],
  },
  'POST /api/v1/asset-review/import': {
    who: 'admin',
    cases: [
      { name: 'import', rows: [op('inventory.import', 'admin', U)] },
      { name: 'register', setup: 'inventory-register', rows: [op('inventory.register', 'admin', U)] },
    ],
  },
  'POST /api/v1/asset-review/propose': {
    who: 'admin', rows: [op('inventory.propose', 'admin', U)],
  },
  'POST /api/v1/asset-review/decide': {
    who: 'admin',
    cases: [
      { name: 'dismiss', rows: [op('inventory.dismiss', 'admin', U)] },
      { name: 'apply', setup: 'inventory-apply', rows: [op('inventory.apply', 'admin', U)] },
    ],
  },
  'POST /api/v1/asset-review/collect': {
    who: 'admin', rows: [op('inventory.intune', 'admin', 'intune')],
  },
  'POST /api/v1/directory-sync/entra': {
    who: 'admin', setup: 'entra-sync', rows: [op('directory.entra.sync', 'admin', U)],
  },
  'POST /api/v1/policies': {
    who: 'admin', rows: [op('policy.submit', 'admin', U)],
  },
  'POST /api/v1/policies/impact': {
    who: 'admin', setup: 'policy-impact', rows: [op('policy.impact.draft', 'admin', U)],
  },
  'POST /api/v1/policies/corrections': {
    who: 'agent',
    cases: [
      { name: 'skip', rows: [op('policy.correction.skip', 'agent', U)] },
      { name: 'send', setup: 'policy-correction-send', rows: [op('ticket.reply', 'agent', U)] },
    ],
  },
  'POST /api/v1/policies/reviews': {
    who: 'agent',
    cases: [
      { name: 'retain', rows: [op('policy.review.retain', 'agent', U)] },
      { name: 'request', who: 'admin', setup: 'policy-review-request', rows: [op('policy.review.request', 'admin', U)] },
      { name: 'revise', setup: 'policy-review-revise', rows: [op('policy.review.revise', 'agent', U)] },
      { name: 'retire', setup: 'policy-review-retire', rows: [op('policy.review.retire', 'agent', U)] },
    ],
  },
  'POST /api/v1/policies/{uuid}/auto-reply': {
    who: 'admin', rows: [op('policy.reply.grant', 'admin', U)],
  },
  'POST /api/v1/policies/{uuid}/decision': {
    who: 'agent',
    cases: [
      { name: 'approved', rows: [op('policy.approved', 'agent', U)] },
      { name: 'returned', setup: 'policy-decision-returned', rows: [op('policy.returned', 'agent', U)] },
      { name: 'withdrawn', who: 'admin', setup: 'policy-decision-withdrawn', rows: [op('policy.withdrawn', 'admin', U)] },
      { name: 'cancelled', who: 'admin', setup: 'policy-decision-cancelled', rows: [op('policy.cancelled', 'admin', U)] },
    ],
  },
  'PUT /api/v1/assist/reply-evaluation': {
    who: 'admin', setup: 'reply-evaluation', rows: [op('ticket.assist.reply-evaluation', 'admin', U)],
  },
  'PUT /api/v1/assist/reply-review': {
    who: 'admin', setup: 'reply-review', rows: [op('ticket.assist.reply-review', 'admin', U)],
  },
  'PUT /api/v1/assist/review-stop': {
    who: 'admin', setup: 'review-stop',
    rows: [op('automation.assist.review', 'admin', prefix('assist-stop-'))],
  },
  'PUT /api/v1/assist/wrong-route': {
    who: 'admin', setup: 'wrong-route', rows: [op('automation.assist.wrong', 'admin', U)],
  },
  'PUT /api/v1/assist/scope': {
    who: 'admin', setup: 'assist-scope', rows: [op('automation.assist.scope', 'admin', U)],
  },
  'PUT /api/v1/assist/mode': {
    who: 'admin', rows: [op('automation.assist.mode', 'admin', 'assist-mode')],
  },
  'PUT /api/v1/assist/external': {
    who: 'admin', rows: [op('assist.external.revoke', 'admin', 'openai')],
  },
  'POST /api/v1/assist/auto-reply-trial': {
    who: 'admin', none: 'The reply trial is a read-only simulation and writes no audit row.',
  },
  'PUT /api/v1/assist/auto-reply': {
    who: 'admin', rows: [op('automation.reply.configure', 'admin', 'assist-auto-reply')],
  },
  'PUT /api/v1/assist/escalation': {
    who: 'admin', rows: [op('automation.escalation.configure', 'admin', 'assist-escalation')],
  },
  'POST /api/v1/tickets/{uuid}/assist/policy-question': {
    who: 'owner', rows: [op('ticket.assist.policy-question', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/assist/knowledge': {
    who: 'agent', setup: 'assist-knowledge', rows: [op('article.draft.assist', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/assist/outcome': {
    who: 'owner', setup: 'assist-outcome', rows: [op('ticket.assist.outcome', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/assist/dialog': {
    who: 'owner', setup: 'assist-dialog', rows: [op('ticket.assist.dialog', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/assist': {
    who: 'agent',
    cases: [
      { name: 'run', setup: 'assist-run', rows: [op('assist.request', 'agent', U)] },
      { name: 'initial', setup: 'assist-initial', rows: [op('assist.request', 'agent', U)] },
    ],
  },
  'POST /api/v1/tickets/{uuid}/assist/accept': {
    who: 'outsider', rows: [op('ticket.escalation.accept', 'platform-agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/assist/feedback': {
    who: 'agent', rows: [op('assist.feedback', 'agent', U)],
  },
  'PATCH /api/v1/me': {
    who: 'owner', rows: [op('profile.update', 'requester', 'requester')],
  },
  'PATCH /api/v1/me/profile': {
    who: 'owner', rows: [op('profile.update', 'requester', 'requester')],
  },
  'PATCH /api/v1/me/language': {
    who: 'owner', rows: [op('language.update', 'requester', 'requester')],
  },
  'POST /api/v1/requests': {
    who: 'owner', rows: [op('catalog.submit', 'requester', U)],
  },
  'POST /api/v1/requests/{uuid}/decision': {
    who: 'approver',
    cases: [
      { name: 'approve', rows: [op('catalog.decision', 'manager', U)] },
      { name: 'return', override: { body: { version: 1, decision: 'return', reason: 'fixture' } },
        rows: [op('catalog.decision', 'manager', U)] },
    ],
  },
  'POST /api/v1/requests/{uuid}/resubmit': {
    who: 'owner', rows: [op('catalog.resubmit', 'requester', U)],
  },
  'POST /api/v1/requests/{uuid}/cancel': {
    who: 'owner', rows: [op('catalog.cancel', 'requester', U)],
  },
  'POST /api/v1/requests/{uuid}/route': {
    who: 'agent', rows: [op('catalog.route', 'agent', U)],
  },
  'POST /api/v1/requests/{uuid}/read-review': {
    who: 'admin',
    cases: [
      { name: 'approve', rows: [op('case.transfer.approve', 'admin', U)] },
      { name: 'revoke', setup: 'read-review-revoke', rows: [op('case.transfer.revoke', 'admin', U)] },
    ],
  },
  'POST /api/v1/workflows': {
    who: 'admin', rows: [op('workflow.configure', 'admin', 'onboarding')],
  },
  'POST /api/v1/tickets': {
    who: 'owner', rows: [op('ticket.create', 'requester', U)],
  },
  'PATCH /api/v1/tickets/{uuid}': {
    who: 'agent', rows: [op('ticket.update', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/replies': {
    who: 'owner', rows: [op('ticket.reply', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/attachments': {
    who: 'owner', rows: [op('attachment.upload', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/attachments/{uuid}/inspect': {
    who: 'owner', setup: 'ticket-inspect', rows: [op('attachment.inspect', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/attachments/{uuid}/download': {
    who: 'owner', rows: [op('attachment.download.issue', 'requester', U)],
  },
  'POST /api/v1/requests/{uuid}/attachments': {
    who: 'owner', rows: [op('attachment.upload', 'requester', U)],
  },
  'POST /api/v1/requests/{uuid}/attachments/{uuid}/inspect': {
    who: 'owner', setup: 'request-inspect', rows: [op('attachment.inspect', 'requester', U)],
  },
  'POST /api/v1/requests/{uuid}/attachments/{uuid}/download': {
    who: 'owner', rows: [op('attachment.download.issue', 'requester', U)],
  },
  'POST /api/v1/channel-replies': {
    who: 'owner', rows: [op('ticket.reply', 'requester', U)],
  },
  'POST /api/v1/articles': {
    who: 'admin', rows: [op('article.create', 'admin', U)],
  },
  'PATCH /api/v1/articles/{uuid}': {
    who: 'admin', rows: [op('article.update', 'admin', U)],
  },
  'POST /api/v1/articles/{uuid}/feedback': {
    who: 'owner', rows: [op('article.feedback', 'requester', U)],
  },
  'POST /api/v1/users': {
    who: 'admin', rows: [op('user.create', 'admin', U)],
  },
  'PATCH /api/v1/users/{directory}': {
    who: 'admin', rows: [op('user.update', 'admin', U)],
  },
  'PUT /api/v1/users/{directory}/identity': {
    who: 'admin', rows: [op('user.identity.update', 'admin', U)],
  },
  'POST /api/v1/groups': {
    who: 'admin', rows: [op('group.create', 'admin', U)],
  },
  'PATCH /api/v1/groups/{directory}': {
    who: 'admin', rows: [op('group.update', 'admin', U)],
  },
  'POST /api/v1/departments': {
    who: 'admin', rows: [op('department.create', 'admin', U)],
  },
  'PATCH /api/v1/departments/{directory}': {
    who: 'admin', rows: [op('department.update', 'admin', U)],
  },
  'POST /api/v1/assets/{uuid}/lifecycle': {
    who: 'agent', rows: [op('asset.lifecycle.restock', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/equipment': {
    who: 'owner', rows: [op('equipment.receive', 'requester', U)],
  },
  'POST /api/v1/tickets/{uuid}/device-work': {
    who: 'agent', rows: [op('device.work', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/contract-work': {
    who: 'admin', rows: [op('contract.work', 'admin', U)],
  },
  'POST /api/v1/desk/labels': {
    who: 'agent', rows: [op('label.create', 'agent', LABEL)],
  },
  'POST /api/v1/desk/article-drafts': {
    who: 'agent', rows: [op('article.draft.create', 'agent', U)],
  },
  'PATCH /api/v1/desk/article-drafts/{uuid}': {
    who: 'agent', rows: [op('article.draft.update', 'agent', U)],
  },
  'POST /api/v1/desk/article-drafts/{uuid}/submit': {
    who: 'agent', rows: [op('article.draft.submit', 'agent', U)],
  },
  'POST /api/v1/desk/article-drafts/{uuid}/review': {
    who: 'admin',
    cases: [
      { name: 'publish', rows: [op('article.publish', 'admin', U)] },
      { name: 'return', override: { body: { version: 2, decision: 'return', note: 'fixture return' } },
        rows: [op('article.draft.return', 'admin', U)] },
    ],
  },
  'POST /api/v1/desk/article-reviews/{uuid}': {
    who: 'admin',
    cases: [
      { name: 'publish', rows: [op('article.publish', 'admin', U)] },
      { name: 'return', override: { body: { version: 2, decision: 'return', note: 'fixture return' } },
        rows: [op('article.draft.return', 'admin', U)] },
    ],
  },
  'POST /api/v1/tickets/{uuid}/handover': {
    who: 'agent', rows: [op('ticket.handover', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/related': {
    who: 'agent', rows: [op('ticket.link', 'agent', U)],
  },
  'DELETE /api/v1/tickets/{uuid}/related': {
    who: 'admin', rows: [op('ticket.unlink', 'admin', U)],
  },
  'POST /api/v1/tickets/{uuid}/accept': {
    who: 'agent', rows: [op('ticket.accept', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/resolution': {
    who: 'owner',
    cases: [
      { name: 'confirm', rows: [op('ticket.confirm', 'requester', U)] },
      { name: 'reopen', override: { body: { action: 'reopen', version: 1 } },
        rows: [op('ticket.reopen', 'requester', U)] },
    ],
  },
  'PATCH /api/v1/tickets/{uuid}/labels': {
    who: 'agent', rows: [op('ticket.labels', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/merge': {
    who: 'agent', rows: [op('ticket.merge', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/article-draft': {
    who: 'agent', rows: [op('article.draft.create', 'agent', U)],
  },
  'PATCH /api/v1/notification-preferences': {
    who: 'owner', rows: [op('notification.preference.update', 'requester', 'requester')],
  },
  'POST /api/v1/notification-preferences': {
    who: 'owner', rows: [op('notification.preference.update', 'requester', 'requester')],
  },
  'PATCH /api/v1/me/notification-preferences': {
    who: 'owner', rows: [op('notification.preference.update', 'requester', 'requester')],
  },
  'POST /api/v1/me/notification-preferences': {
    who: 'owner', rows: [op('notification.preference.update', 'requester', 'requester')],
  },
  'POST /api/v1/deliveries/process': {
    who: 'admin', rows: [op('delivery.process', 'admin', 'delivery:queue')],
  },
  'POST /api/v1/deliveries/events/{eventId}/retry': {
    who: 'owner', rows: [op('delivery.event.retry', 'requester',
      'ticket-created:c0000000-0000-4000-8000-000000000001')],
  },
  'POST /api/v1/deliveries/{uuid}/retry': {
    who: 'owner', rows: [op('delivery.retry', 'requester', U)],
  },
  'POST /api/v1/support-proposals/{safeId}/adopt': {
    who: 'agent', rows: [op('support.proposal.adopted', 'agent', SUPPORT)],
  },
  'POST /api/v1/support-proposals/{safeId}/skip': {
    who: 'agent', rows: [op('support.proposal.skipped', 'agent', SUPPORT)],
  },
  'POST /api/v1/support-proposals/{safeId}/approve': {
    who: 'agent', rows: [op('support.proposal.approved', 'agent', SUPPORT)],
  },
  'POST /api/v1/support-proposals/{safeId}/execute': {
    who: 'agent', rows: [op('support.proposal.executed', 'agent', SUPPORT)],
  },
  'POST /api/v1/tickets/{anyId}/work-jobs': {
    who: 'agent', rows: [op('work.job.create', 'agent', U)],
  },
  'POST /api/v1/work-jobs/{uuid}/approve': {
    who: 'agent', rows: [op('work.job.approve', 'agent', U)],
  },
  'POST /api/v1/work-jobs/{anyId}/execute': {
    who: 'agent', rows: [op('work.job.execute', 'agent', U)],
  },
  'POST /api/v1/work-jobs/{uuid}/retry': {
    who: 'agent', rows: [op('work.job.retry', 'agent', U)],
  },
  'POST /api/v1/changes': {
    who: 'agent', rows: [op('change.create', 'agent', U)],
  },
  'PATCH /api/v1/changes/{uuid}': {
    who: 'agent', rows: [op('change.edit', 'agent', U)],
  },
  'POST /api/v1/changes/{uuid}/submit': {
    who: 'agent', rows: [op('change.submit', 'agent', U)],
  },
  'POST /api/v1/changes/{uuid}/decision': {
    who: 'admin', rows: [op('change.decision', 'admin', U)],
  },
  'POST /api/v1/changes/{uuid}/schedule': {
    who: 'agent', rows: [op('change.schedule', 'agent', U)],
  },
  'POST /api/v1/changes/{uuid}/start': {
    who: 'agent', rows: [op('change.start', 'agent', U)],
  },
  'POST /api/v1/changes/{uuid}/result': {
    who: 'agent', rows: [op('change.result', 'agent', U)],
  },
  'POST /api/v1/changes/{uuid}/backout': {
    who: 'agent', rows: [op('change.backout', 'agent', U)],
  },
  'POST /api/v1/changes/{uuid}/review': {
    who: 'admin', rows: [op('change.review', 'admin', U)],
  },
  'POST /api/v1/changes/{uuid}/cancel': {
    who: 'agent', rows: [op('change.cancel', 'agent', U)],
  },
  'POST /api/v1/governance/auditors': {
    who: 'admin', rows: [op('governance.auditor.grant', 'admin', U)],
  },
  'POST /api/v1/governance/auditors/{anyId}/revoke': {
    who: 'admin', rows: [op('governance.auditor.revoke', 'admin', U)],
  },
  'POST /api/v1/governance/reviews': {
    who: 'admin', rows: [op('governance.review.create', 'admin', U)],
  },
  'POST /api/v1/governance/reviews/{uuid}/snapshot': {
    who: 'admin', rows: [op('governance.review.snapshot', 'admin', U)],
  },
  'POST /api/v1/governance/reviews/{uuid}/decisions': {
    who: 'agent', rows: [op('governance.review.decision', 'agent', U)],
  },
  'POST /api/v1/governance/reviews/{uuid}/complete': {
    who: 'agent', rows: [op('governance.review.complete', 'agent', U)],
  },
  'POST /api/v1/governance/reviews/{uuid}/cancel': {
    who: 'agent', rows: [op('governance.review.cancel', 'agent', U)],
  },
  'POST /api/v1/retention/scan': {
    who: 'admin', app: 'dev', rows: [op('retention.run', 'admin', 'retention:scan')],
  },
  'POST /api/v1/governance/restore/verify': {
    who: 'admin', rows: [op('governance.restore.verify', 'admin', U)],
  },
  'PUT /api/v1/governance/external-stops': {
    who: 'admin',
    cases: [
      { name: 'stop', rows: [op('external.stop', 'admin', 'email')] },
      { name: 'resume', rows: [op('external.resume', 'admin', 'email')] },
    ],
  },
  'POST /api/v1/catalog-designer': {
    who: 'admin', rows: [op('catalog.draft.create', 'admin', prefix('fixture-'))],
  },
  'PUT /api/v1/catalog-designer/{item}/draft': {
    who: 'admin', rows: [op('catalog.draft.update', 'admin', prefix('fixture-'))],
  },
  'DELETE /api/v1/catalog-designer/{item}/draft': {
    who: 'admin', rows: [op('catalog.draft.delete', 'admin', prefix('fixture-'))],
  },
  'POST /api/v1/catalog-designer/{item}/preview': {
    who: 'admin', none: 'Catalog preview is a read-only simulation and writes no audit row.',
  },
  'POST /api/v1/catalog-designer/{item}/validate': {
    who: 'admin', none: 'Catalog validation is read-only and writes no audit row.',
  },
  'POST /api/v1/catalog-designer/{item}/publish': {
    who: 'admin', rows: [op('catalog.publish', 'admin', prefix('fixture-'))],
  },
  'POST /api/v1/catalog-designer/{item}/restore': {
    who: 'admin', rows: [op('catalog.restore', 'admin', prefix('fixture-'))],
  },
  'POST /api/v1/inbox/read': {
    who: 'owner', none: 'Marking inbox items read keeps per-user read state only and writes no audit row.',
  },
  'POST /api/v1/approval-delegations': {
    who: 'agent', rows: [op('catalog.delegation.create', 'agent', U)],
  },
  'POST /api/v1/approval-delegations/{uuid}/cancel': {
    who: 'agent', rows: [op('catalog.delegation.cancel', 'agent', U)],
  },
  'POST /api/v1/automation/draflow/scan': {
    who: 'admin', none: 'A Draflow scan with no due job returns 200 without an audit row.',
  },
  'POST /api/v1/automation/draflow/save': {
    who: 'admin', rows: [op('draflow.save', 'admin', U)],
  },
  'POST /api/v1/automation/draflow/publish': {
    who: 'admin', rows: [op('draflow.publish', 'admin', U)],
  },
  'POST /api/v1/automation/draflow/restore': {
    who: 'admin', rows: [op('draflow.restore', 'admin', U)],
  },
  'POST /api/v1/automation/draflow/pause': {
    who: 'admin', rows: [op('draflow.pause', 'admin', U)],
  },
  'PUT /api/v1/automation/draft': {
    who: 'admin', rows: [op('automation.draft.update', 'admin', 'automation:draft')],
  },
  'POST /api/v1/automation/publish': {
    who: 'admin', rows: [op('automation.publish', 'admin', 'automation:rules')],
  },
  'POST /api/v1/automation/scan': {
    who: 'admin', rows: [op('automation.scan', 'admin', 'automation:idle')],
  },
  'POST /api/v1/reply-templates': {
    who: 'agent', rows: [op('reply_template.create', 'agent', U)],
  },
  'PATCH /api/v1/reply-templates/{uuid36}': {
    who: 'agent',
    cases: [
      { name: 'update', rows: [op('reply_template.update', 'agent', U)] },
      { name: 'archive', override: { body: { version: 1, archived: true } },
        rows: [op('reply_template.archive', 'agent', U)] },
    ],
  },
  'PUT /api/v1/fulfillment-templates/{item}': {
    who: 'admin', rows: [op('fulfillment.template.save', 'admin', 'onboarding')],
  },
  'POST /api/v1/licenses': {
    who: 'agent', rows: [op('license.create', 'agent', U)],
  },
  'PATCH /api/v1/licenses/{uuid36}': {
    who: 'agent', rows: [op('license.update', 'agent', U)],
  },
  'POST /api/v1/licenses/{uuid36}/seats': {
    who: 'agent', rows: [op('license.assign', 'agent', U)],
  },
  'POST /api/v1/licenses/{uuid36}/seats/{uuid36}/release': {
    who: 'agent', rows: [op('license.release', 'agent', U)],
  },
  'POST /api/v1/outages': {
    who: 'agent', rows: [op('outage.create', 'agent', U)],
  },
  'PATCH /api/v1/outages/{uuid36}': {
    who: 'agent', rows: [op('outage.update', 'agent', U)],
  },
  'POST /api/v1/outages/{uuid36}/updates': {
    who: 'agent', rows: [op('outage.post', 'agent', U)],
  },
  'POST /api/v1/outages/{uuid36}/tickets': {
    who: 'agent', rows: [op('outage.link', 'agent', U)],
  },
  'POST /api/v1/outages/{uuid36}/report': {
    who: 'owner', rows: [op('outage.report', 'requester', U)],
  },
  'POST /api/v1/outages/{uuid36}/tickets/{uuid36}/unlink': {
    who: 'admin', rows: [op('outage.unlink', 'admin', U)],
  },
  'POST /api/v1/schedules': {
    who: 'agent', rows: [op('schedule.create', 'agent', U)],
  },
  'POST /api/v1/schedules/scan': {
    who: 'admin', rows: [op('schedule.scan', 'admin', 'schedules:scan')],
  },
  'PATCH /api/v1/schedules/{anyId}': {
    who: 'agent', rows: [op('schedule.update', 'agent', U)],
  },
  'POST /api/v1/schedules/{anyId}/run': {
    who: 'agent', rows: [op('schedule.run', 'agent', U)],
  },
  'POST /api/v1/absences': {
    who: 'agent', rows: [op('absence.create', 'agent', U)],
  },
  'POST /api/v1/absences/scan': {
    who: 'admin', rows: [op('absence.scan', 'admin', 'absences:scan')],
  },
  'POST /api/v1/absences/{anyId}/cancel': {
    who: 'agent', rows: [op('absence.cancel', 'agent', U)],
  },
  'PUT /api/v1/oncall/{directory}': {
    who: 'agent', rows: [op('oncall.save', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/survey': {
    who: 'owner', rows: [op('ticket.survey', 'requester', U)],
  },
  'POST /api/v1/reports/monthly': {
    who: 'admin', rows: [op('report.monthly', 'admin', MONTHLY)],
  },
  'POST /api/v1/reports/monthly/retry': {
    who: 'admin', rows: [op('report.monthly.retry', 'admin', MONTHLY)],
  },
  'POST /api/v1/reports/monthly/scan': {
    who: 'admin', none: 'A monthly scan with no closed month to fix returns 200 without an audit row.',
  },
  'PUT /api/v1/reports/monthly/recipients/{directory}': {
    who: 'admin', rows: [op('report.recipient', 'admin', U)],
  },
  'POST /api/v1/assets': {
    who: 'agent', rows: [op('asset.create', 'agent', U)],
  },
  'POST /api/v1/assets/import': {
    who: 'agent', rows: [op('asset.import', 'agent', U)],
  },
  'POST /api/v1/assets/import/preview': {
    who: 'agent', none: 'Asset import preview parses rows without changing data or writing audit.',
  },
  'PATCH /api/v1/assets/{uuid}': {
    who: 'agent', rows: [op('asset.update', 'agent', U)],
  },
  'POST /api/v1/assets/{uuid}/contracts': {
    who: 'agent', rows: [op('asset.contract_create', 'agent', U)],
  },
  'PATCH /api/v1/assets/{uuid}/contracts/{uuid}': {
    who: 'agent', rows: [op('asset.contract_update', 'agent', U)],
  },
  'POST /api/v1/assets/{uuid}/relations': {
    who: 'agent', rows: [op('asset.relation_create', 'agent', U)],
  },
  'DELETE /api/v1/assets/{uuid}/relations': {
    who: 'admin', rows: [op('asset.relation_unlink', 'admin', U)],
  },
  'POST /api/v1/assets/{uuid}/relations/unlink': {
    who: 'admin', rows: [op('asset.relation_unlink', 'admin', U)],
  },
  'POST /api/v1/assets/{uuid}/assign': {
    who: 'agent', rows: [op('asset.assign', 'agent', U)],
  },
  'POST /api/v1/assets/{uuid}/assignment': {
    who: 'agent', rows: [op('asset.assign', 'agent', U)],
  },
  'POST /api/v1/assets/{uuid}/tickets': {
    who: 'agent', rows: [op('asset.ticket_link', 'agent', U)],
  },
  'POST /api/v1/assets/{uuid}/tickets/unlink': {
    who: 'admin', rows: [op('asset.ticket_unlink', 'admin', U)],
  },
  'POST /api/v1/assets/{uuid}/unlink': {
    who: 'admin', rows: [op('asset.ticket_unlink', 'admin', U)],
  },
  'POST /api/v1/tickets/{uuid}/route': {
    who: 'agent', rows: [op('ticket.route', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/sla': {
    who: 'agent', rows: [op('sla.alert.scan', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/sla/alerts': {
    who: 'agent', rows: [op('sla.alert.scan', 'agent', U)],
  },
  'POST /api/v1/tickets/{uuid}/sla/alerts/scan': {
    who: 'agent', rows: [op('sla.alert.scan', 'agent', U)],
  },
  'POST /api/v1/sla/alerts/scan': {
    who: 'agent', rows: [op('sla.alert.scan', 'agent', 'sla:alerts')],
  },
  'PATCH /api/v1/sla/settings': {
    who: 'admin', rows: [op('sla.settings.update', 'admin', 'sla:calendar')],
  },
  'PATCH /api/v1/sla/policies/{slaPolicy}': {
    who: 'admin', rows: [op('sla.policy.update', 'admin', 'sla:priority:1')],
  },
  'PATCH /api/v1/sla/routes/{category}': {
    who: 'admin', rows: [op('sla.route.update', 'admin', 'sla:route:network')],
  },
  'PATCH /api/v1/integrations/connections/{source}': {
    who: 'admin', rows: [op('integration.connection.update', 'admin', 'okta')],
  },
  'POST /api/v1/integrations/tests': {
    who: 'admin', rows: [op('integration.contract_test.run', 'admin', U)],
  },
  'POST /api/v1/integrations/tests/{source}': {
    who: 'admin', rows: [op('integration.contract_test.run', 'admin', U)],
  },
  'POST /api/v1/integrations/scim/{source}/sync': {
    who: 'admin', setup: 'integration-scim-sync', rows: [op('integration.scim.sync', 'admin', U)],
  },
  'POST /api/v1/integrations/email/inbound': {
    who: 'admin', rows: [op('integration.email.ticket.create', 'requester', U)],
  },
  'POST /api/v1/integrations/deliveries/process': {
    who: 'admin', rows: [op('integration.delivery.process', 'admin', 'integration:delivery')],
  },
  'POST /api/v1/integrations/deliveries/{uuid}/retry': {
    who: 'admin', rows: [op('delivery.retry', 'admin', U)],
  },
  'POST /api/v1/integrations/jobs': {
    who: 'admin', rows: [op('integration.job.process', 'admin', 'integration:jobs')],
  },
  'POST /api/v1/integrations/okta/jobs': {
    who: 'admin', rows: [op('integration.job.create', 'admin', U)],
  },
  'POST /api/v1/integrations/entra/jobs': {
    who: 'admin', rows: [op('integration.job.create', 'admin', U)],
  },
  'POST /api/v1/integrations/asset-sync/jobs': {
    who: 'admin', rows: [op('integration.job.create', 'admin', U)],
  },
  'POST /api/v1/integrations/jobs/{uuid}/retry': {
    who: 'admin', rows: [op('integration.job.requeue', 'admin', U)],
  },
  'POST /api/v1/integrations/okta/jobs/process': {
    who: 'admin', rows: [op('integration.job.process', 'admin', 'integration:jobs')],
  },
  'POST /api/v1/integrations/entra/jobs/process': {
    who: 'admin', rows: [op('integration.job.process', 'admin', 'integration:jobs')],
  },
  'POST /api/v1/integrations/asset-sync/jobs/process': {
    who: 'admin', rows: [op('integration.job.process', 'admin', 'integration:jobs')],
  },
  'POST /api/v1/integrations/jobs/process': {
    who: 'admin', rows: [op('integration.job.process', 'admin', 'integration:jobs')],
  },
  'PATCH /api/v1/integrations/ai/preferences': {
    who: 'owner', rows: [op('integration.ai.preference.update', 'requester', 'requester')],
  },
  'POST /api/v1/integrations/ai/search': {
    who: 'owner', none: 'AI search is read-only and writes no audit row.',
  },
  'POST /api/v1/integrations/idp/assertions': {
    who: 'admin', rows: [op('integration.idp.assertion.issue', 'admin', HASH)],
  },
});
