/**
 * Fixed inventory of every HTTP entrypoint. Unknown method+path pairs are
 * rejected before business handlers run.
 */
import { SAFE_ID } from './access-audit.js';
import { itemIdPattern } from './catalog-publication.js';
import { directoryId } from './directory.js';
import { categories } from './domain.js';
import { uuid } from './http.js';
import { chatSourcePattern } from './integrations/chat.js';
import { sourcePattern } from './integrations/router.js';
import { slaPolicyNumberPattern } from './module-routes.js';
import { clauseNumberPattern } from './policies.js';
import { replyTemplateIdPattern } from './reply-templates.js';

// Kept here so entrypoint matching and the static asset route share one regex.
export const staticFile = /^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:js|css|svg|png|ico|webmanifest|json|woff2?)$/;

export type EntrypointAuth =
  | 'none'
  | 'local-login'
  | 'oidc'
  | 'session'
  | 'scim-key'
  | 'scheduler-key'
  | 'monitor-key'
  | 'report-key'
  | 'external-key'
  | 'chat-signature'
  | 'mock-idp-assertion'
  | 'mock-idp-session';

export interface Entrypoint {
  readonly method: string;
  readonly path: string;
  readonly auth: EntrypointAuth;
}

export const AUTH_LABELS: Readonly<Record<EntrypointAuth, string>> = Object.freeze({
  none: '認証なし',
  'local-login': '開発用ログイン（ログイン前）',
  oidc: 'OIDC（ログイン前）',
  session: '画面のセッション',
  'scim-key': 'SCIMの鍵',
  'scheduler-key': '定時の鍵',
  'monitor-key': '監視の鍵',
  'report-key': '集計用の鍵',
  'external-key': '外部クライアントの鍵',
  'chat-signature': '署名付きWebhook',
  'mock-idp-assertion': '模擬IdPのアサーション（ログイン前）',
  'mock-idp-session': '模擬IdPの専用セッション',
});

const e = (method: string, path: string, auth: EntrypointAuth): Entrypoint => ({ method, path, auth });

export const ENTRYPOINTS: readonly Entrypoint[] = Object.freeze([
  // No authentication.
  e('GET', '/', 'none'),
  e('HEAD', '/', 'none'),
  e('GET', '/{staticFile}', 'none'),
  e('HEAD', '/{staticFile}', 'none'),
  e('GET', '/policy-ocr/{rest}', 'none'),
  e('HEAD', '/policy-ocr/{rest}', 'none'),
  e('GET', '/company/{company}', 'none'),
  e('GET', '/api/v1/health', 'none'),

  // Development login before a session exists.
  e('POST', '/api/v1/local/login', 'local-login'),
  e('GET', '/api/v1/local/accounts', 'local-login'),

  // OIDC login before a session exists.
  e('GET', '/api/v1/auth/sso/status', 'oidc'),
  e('GET', '/api/v1/auth/sso/start', 'oidc'),
  e('GET', '/api/v1/auth/sso/callback', 'oidc'),

  // Signed Slack / Teams mock events.
  e('POST', '/api/v1/integrations/{chatSource}/events', 'chat-signature'),

  // Mock identity provider integration.
  e('POST', '/api/v1/integrations/idp/exchange', 'mock-idp-assertion'),
  e('GET', '/api/v1/integrations/idp/session', 'mock-idp-session'),
  e('POST', '/api/v1/integrations/idp/revoke', 'mock-idp-session'),

  // SCIM 2.0.
  e('GET', '/api/v1/scim/v2/ServiceProviderConfig', 'scim-key'),
  e('GET', '/api/v1/scim/v2/ResourceTypes', 'scim-key'),
  e('GET', '/api/v1/scim/v2/ResourceTypes/{scimRest}', 'scim-key'),
  e('GET', '/api/v1/scim/v2/Schemas', 'scim-key'),
  e('GET', '/api/v1/scim/v2/Schemas/{scimRest}', 'scim-key'),
  e('GET', '/api/v1/scim/v2/Users', 'scim-key'),
  e('POST', '/api/v1/scim/v2/Users', 'scim-key'),
  e('GET', '/api/v1/scim/v2/Users/{scim}', 'scim-key'),
  e('PUT', '/api/v1/scim/v2/Users/{scim}', 'scim-key'),
  e('PATCH', '/api/v1/scim/v2/Users/{scim}', 'scim-key'),
  e('DELETE', '/api/v1/scim/v2/Users/{scim}', 'scim-key'),
  e('GET', '/api/v1/scim/v2/Groups', 'scim-key'),
  e('POST', '/api/v1/scim/v2/Groups', 'scim-key'),
  e('GET', '/api/v1/scim/v2/Groups/{scim}', 'scim-key'),
  e('PUT', '/api/v1/scim/v2/Groups/{scim}', 'scim-key'),
  e('PATCH', '/api/v1/scim/v2/Groups/{scim}', 'scim-key'),
  e('DELETE', '/api/v1/scim/v2/Groups/{scim}', 'scim-key'),

  // Scheduled work with a dedicated company key.
  e('POST', '/api/v1/scheduled/sla-alerts', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/automation', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/draflow', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/schedules', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/absences', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/monthly-report', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/deliveries', 'scheduler-key'),
  e('POST', '/api/v1/scheduled/retention', 'scheduler-key'),

  // Monitoring status with a dedicated company key.
  e('GET', '/api/v1/monitoring/status', 'monitor-key'),

  // Outbound summary API key.
  e('GET', '/api/v1/external/summary', 'report-key'),

  // External clients.
  e('GET', '/api/v1/external/incidents', 'external-key'),
  e('GET', '/api/v1/external/incidents/{uuid}', 'external-key'),
  e('GET', '/api/v1/external/requests', 'external-key'),
  e('GET', '/api/v1/external/requests/{uuid}', 'external-key'),
  e('POST', '/api/v1/external/incident-proposals', 'external-key'),
  e('GET', '/api/v1/external/incident-proposals', 'external-key'),
  e('GET', '/api/v1/external/incident-proposals/{uuid}', 'external-key'),
  e('GET', '/api/v1/external/catalog-items/{item}', 'external-key'),
  e('POST', '/api/v1/external/request-drafts', 'external-key'),
  e('GET', '/api/v1/external/request-drafts', 'external-key'),
  e('GET', '/api/v1/external/request-drafts/{uuid}', 'external-key'),

  // Screen session.
  e('POST', '/api/v1/local/logout', 'session'),
  e('POST', '/api/v1/auth/sso/logout', 'session'),
  e('POST', '/api/v1/case-viewers', 'session'),
  e('GET', '/api/v1/request-drafts', 'session'),
  e('GET', '/api/v1/request-drafts/{uuid}', 'session'),
  e('POST', '/api/v1/request-drafts/{uuid}/discard', 'session'),
  e('POST', '/api/v1/request-drafts/{uuid}/review', 'session'),
  e('POST', '/api/v1/request-drafts/{uuid}/submit', 'session'),
  e('GET', '/api/v1/incident-proposals', 'session'),
  e('GET', '/api/v1/incident-proposals/{uuid}', 'session'),
  e('POST', '/api/v1/incident-proposals/{uuid}/review', 'session'),
  e('POST', '/api/v1/incident-proposals/{uuid}/accept', 'session'),
  e('POST', '/api/v1/incident-proposals/{uuid}/reject', 'session'),
  e('GET', '/api/v1/asset-review', 'session'),
  e('GET', '/api/v1/asset-review/mine', 'session'),
  e('GET', '/api/v1/asset-review/export', 'session'),
  e('POST', '/api/v1/asset-review/check', 'session'),
  e('POST', '/api/v1/asset-review/open', 'session'),
  e('POST', '/api/v1/asset-review/close', 'session'),
  e('POST', '/api/v1/asset-review/import', 'session'),
  e('POST', '/api/v1/asset-review/propose', 'session'),
  e('POST', '/api/v1/asset-review/decide', 'session'),
  e('POST', '/api/v1/asset-review/collect', 'session'),
  e('POST', '/api/v1/directory-sync/entra', 'session'),
  e('GET', '/api/v1/policies', 'session'),
  e('POST', '/api/v1/policies', 'session'),
  e('GET', '/api/v1/policies/options', 'session'),
  e('GET', '/api/v1/policies/search', 'session'),
  e('GET', '/api/v1/policies/impact', 'session'),
  e('POST', '/api/v1/policies/impact', 'session'),
  e('GET', '/api/v1/policies/corrections', 'session'),
  e('POST', '/api/v1/policies/corrections', 'session'),
  e('GET', '/api/v1/policies/reviews', 'session'),
  e('POST', '/api/v1/policies/reviews', 'session'),
  e('GET', '/api/v1/policies/links', 'session'),
  e('POST', '/api/v1/policies/{uuid}/auto-reply', 'session'),
  e('GET', '/api/v1/policies/{uuid}/clauses/{clause}', 'session'),
  e('GET', '/api/v1/policies/{uuid}', 'session'),
  e('GET', '/api/v1/policies/{uuid}/original', 'session'),
  e('POST', '/api/v1/policies/{uuid}/decision', 'session'),
  e('GET', '/api/v1/reports/gaps', 'session'),
  e('GET', '/api/v1/reports/reply-effect', 'session'),
  e('GET', '/api/v1/reports/reply-quality', 'session'),
  e('GET', '/api/v1/reports/monitor', 'session'),
  e('GET', '/api/v1/reports/improvement', 'session'),
  e('GET', '/api/v1/reports/shadow', 'session'),
  e('GET', '/api/v1/reports/assist-quality', 'session'),
  e('GET', '/api/v1/reports/assist', 'session'),
  e('PUT', '/api/v1/assist/reply-evaluation', 'session'),
  e('PUT', '/api/v1/assist/reply-review', 'session'),
  e('PUT', '/api/v1/assist/review-stop', 'session'),
  e('PUT', '/api/v1/assist/wrong-route', 'session'),
  e('PUT', '/api/v1/assist/scope', 'session'),
  e('GET', '/api/v1/assist/mode', 'session'),
  e('PUT', '/api/v1/assist/mode', 'session'),
  e('GET', '/api/v1/assist/providers', 'session'),
  e('GET', '/api/v1/assist/external', 'session'),
  e('PUT', '/api/v1/assist/external', 'session'),
  e('POST', '/api/v1/assist/auto-reply-trial', 'session'),
  e('GET', '/api/v1/assist/auto-reply', 'session'),
  e('PUT', '/api/v1/assist/auto-reply', 'session'),
  e('GET', '/api/v1/assist/escalation', 'session'),
  e('PUT', '/api/v1/assist/escalation', 'session'),
  e('GET', '/api/v1/tickets/{anyId}/copilot', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist/policy-question', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/assist/knowledge', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist/knowledge', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist/outcome', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist/dialog', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/assist', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist/accept', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/assist/feedback', 'session'),
  e('GET', '/api/v1/me', 'session'),
  e('PATCH', '/api/v1/me', 'session'),
  e('PATCH', '/api/v1/me/profile', 'session'),
  e('PATCH', '/api/v1/me/language', 'session'),
  e('GET', '/api/v1/incident-options', 'session'),
  e('GET', '/api/v1/assignment-options', 'session'),
  e('GET', '/api/v1/reports', 'session'),
  e('GET', '/api/v1/home', 'session'),
  e('GET', '/api/v1/home/metrics', 'session'),
  e('GET', '/api/v1/home/recent', 'session'),
  e('GET', '/api/v1/home/today', 'session'),
  e('GET', '/api/v1/home/portal', 'session'),
  e('GET', '/api/v1/catalog', 'session'),
  e('GET', '/api/v1/catalog/{item}', 'session'),
  e('GET', '/api/v1/requests', 'session'),
  e('POST', '/api/v1/requests', 'session'),
  e('GET', '/api/v1/requests/{uuid}', 'session'),
  e('POST', '/api/v1/requests/{uuid}/decision', 'session'),
  e('POST', '/api/v1/requests/{uuid}/resubmit', 'session'),
  e('POST', '/api/v1/requests/{uuid}/cancel', 'session'),
  e('POST', '/api/v1/requests/{uuid}/route', 'session'),
  e('POST', '/api/v1/requests/{uuid}/read-review', 'session'),
  e('GET', '/api/v1/workflows', 'session'),
  e('POST', '/api/v1/workflows', 'session'),
  e('GET', '/api/v1/audit', 'session'),
  e('GET', '/api/v1/tickets', 'session'),
  e('POST', '/api/v1/tickets', 'session'),
  e('GET', '/api/v1/tickets/revision', 'session'),
  e('GET', '/api/v1/tickets/views', 'session'),
  e('GET', '/api/v1/tickets/{uuid}', 'session'),
  e('PATCH', '/api/v1/tickets/{uuid}', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/replies', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/replies', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/attachments', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/attachments', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/attachments/{uuid}/inspect', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/attachments/{uuid}/download', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/attachments/{uuid}/download', 'session'),
  e('GET', '/api/v1/requests/{uuid}/attachments', 'session'),
  e('POST', '/api/v1/requests/{uuid}/attachments', 'session'),
  e('POST', '/api/v1/requests/{uuid}/attachments/{uuid}/inspect', 'session'),
  e('POST', '/api/v1/requests/{uuid}/attachments/{uuid}/download', 'session'),
  e('GET', '/api/v1/requests/{uuid}/attachments/{uuid}/download', 'session'),
  e('GET', '/api/v1/teams-cases', 'session'),
  e('POST', '/api/v1/channel-replies', 'session'),
  e('GET', '/api/v1/articles', 'session'),
  e('POST', '/api/v1/articles', 'session'),
  e('GET', '/api/v1/articles/{uuid}', 'session'),
  e('PATCH', '/api/v1/articles/{uuid}', 'session'),
  e('POST', '/api/v1/articles/{uuid}/feedback', 'session'),
  e('GET', '/api/v1/users', 'session'),
  e('POST', '/api/v1/users', 'session'),
  e('GET', '/api/v1/users/{directory}', 'session'),
  e('PATCH', '/api/v1/users/{directory}', 'session'),
  e('GET', '/api/v1/users/{directory}/impact', 'session'),
  e('PUT', '/api/v1/users/{directory}/identity', 'session'),
  e('GET', '/api/v1/groups', 'session'),
  e('POST', '/api/v1/groups', 'session'),
  e('GET', '/api/v1/groups/{directory}', 'session'),
  e('PATCH', '/api/v1/groups/{directory}', 'session'),
  e('GET', '/api/v1/groups/{directory}/impact', 'session'),
  e('GET', '/api/v1/departments', 'session'),
  e('POST', '/api/v1/departments', 'session'),
  e('GET', '/api/v1/departments/{directory}', 'session'),
  e('PATCH', '/api/v1/departments/{directory}', 'session'),
  e('POST', '/api/v1/assets/{uuid}/lifecycle', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/equipment', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/device-work', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/contract-work', 'session'),
  e('GET', '/api/v1/desk/queues', 'session'),
  e('GET', '/api/v1/desk/labels', 'session'),
  e('POST', '/api/v1/desk/labels', 'session'),
  e('GET', '/api/v1/desk/article-drafts', 'session'),
  e('POST', '/api/v1/desk/article-drafts', 'session'),
  e('GET', '/api/v1/desk/article-drafts/{uuid}', 'session'),
  e('PATCH', '/api/v1/desk/article-drafts/{uuid}', 'session'),
  e('POST', '/api/v1/desk/article-drafts/{uuid}/submit', 'session'),
  e('POST', '/api/v1/desk/article-drafts/{uuid}/review', 'session'),
  e('GET', '/api/v1/desk/article-reviews', 'session'),
  e('GET', '/api/v1/desk/reviewers', 'session'),
  e('POST', '/api/v1/desk/article-reviews/{uuid}', 'session'),
  e('GET', '/api/v1/desk/articles/{anyId}/versions/{anyId}', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/handover', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/handover', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/related', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/related', 'session'),
  e('DELETE', '/api/v1/tickets/{uuid}/related', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/accept', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/resolution', 'session'),
  e('PATCH', '/api/v1/tickets/{uuid}/labels', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/merge-records', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/merge', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/merge', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/article-draft', 'session'),
  e('GET', '/api/v1/notification-preferences', 'session'),
  e('PATCH', '/api/v1/notification-preferences', 'session'),
  e('POST', '/api/v1/notification-preferences', 'session'),
  e('GET', '/api/v1/me/notification-preferences', 'session'),
  e('PATCH', '/api/v1/me/notification-preferences', 'session'),
  e('POST', '/api/v1/me/notification-preferences', 'session'),
  e('GET', '/api/v1/notification-destinations', 'session'),
  e('GET', '/api/v1/deliveries', 'session'),
  e('POST', '/api/v1/deliveries/process', 'session'),
  e('POST', '/api/v1/deliveries/events/{eventId}/retry', 'session'),
  e('GET', '/api/v1/deliveries/{uuid}', 'session'),
  e('GET', '/api/v1/deliveries/{uuid}/attempts', 'session'),
  e('POST', '/api/v1/deliveries/{uuid}/retry', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/support-proposals', 'session'),
  e('POST', '/api/v1/support-proposals/{safeId}/adopt', 'session'),
  e('POST', '/api/v1/support-proposals/{safeId}/skip', 'session'),
  e('POST', '/api/v1/support-proposals/{safeId}/approve', 'session'),
  e('POST', '/api/v1/support-proposals/{safeId}/execute', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/work-jobs', 'session'),
  e('POST', '/api/v1/tickets/{anyId}/work-jobs', 'session'),
  e('GET', '/api/v1/work-jobs', 'session'),
  e('GET', '/api/v1/work-jobs/{uuid}', 'session'),
  e('POST', '/api/v1/work-jobs/{uuid}/approve', 'session'),
  e('POST', '/api/v1/work-jobs/{anyId}/execute', 'session'),
  e('POST', '/api/v1/work-jobs/{uuid}/retry', 'session'),
  e('GET', '/api/v1/changes', 'session'),
  e('POST', '/api/v1/changes', 'session'),
  e('GET', '/api/v1/changes/options', 'session'),
  e('GET', '/api/v1/changes/inbox', 'session'),
  e('GET', '/api/v1/changes/conflicts', 'session'),
  e('GET', '/api/v1/changes/{uuid}', 'session'),
  e('PATCH', '/api/v1/changes/{uuid}', 'session'),
  e('GET', '/api/v1/changes/{uuid}/audit', 'session'),
  e('GET', '/api/v1/changes/{uuid}/impacts', 'session'),
  e('POST', '/api/v1/changes/{uuid}/submit', 'session'),
  e('POST', '/api/v1/changes/{uuid}/decision', 'session'),
  e('POST', '/api/v1/changes/{uuid}/schedule', 'session'),
  e('POST', '/api/v1/changes/{uuid}/start', 'session'),
  e('POST', '/api/v1/changes/{uuid}/result', 'session'),
  e('POST', '/api/v1/changes/{uuid}/backout', 'session'),
  e('POST', '/api/v1/changes/{uuid}/review', 'session'),
  e('POST', '/api/v1/changes/{uuid}/cancel', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/changes', 'session'),
  e('GET', '/api/v1/assets/{uuid}/changes', 'session'),
  e('GET', '/api/v1/governance', 'session'),
  e('GET', '/api/v1/governance/status', 'session'),
  e('GET', '/api/v1/governance/auditors', 'session'),
  e('POST', '/api/v1/governance/auditors', 'session'),
  e('POST', '/api/v1/governance/auditors/{anyId}/revoke', 'session'),
  e('GET', '/api/v1/governance/reviews', 'session'),
  e('POST', '/api/v1/governance/reviews', 'session'),
  e('GET', '/api/v1/governance/reviews/{uuid}', 'session'),
  e('POST', '/api/v1/governance/reviews/{uuid}/snapshot', 'session'),
  e('POST', '/api/v1/governance/reviews/{uuid}/decisions', 'session'),
  e('POST', '/api/v1/governance/reviews/{uuid}/complete', 'session'),
  e('POST', '/api/v1/governance/reviews/{uuid}/cancel', 'session'),
  e('GET', '/api/v1/governance/retention', 'session'),
  e('POST', '/api/v1/retention/scan', 'session'),
  e('GET', '/api/v1/governance/restore', 'session'),
  e('POST', '/api/v1/governance/restore/verify', 'session'),
  e('GET', '/api/v1/governance/external-returns', 'session'),
  e('GET', '/api/v1/restore-reports', 'session'),
  e('GET', '/api/v1/restore-reports/{uuid}', 'session'),
  e('GET', '/api/v1/catalog-designer', 'session'),
  e('POST', '/api/v1/catalog-designer', 'session'),
  e('GET', '/api/v1/catalog-designer/options', 'session'),
  e('GET', '/api/v1/catalog-designer/{item}', 'session'),
  e('PUT', '/api/v1/catalog-designer/{item}/draft', 'session'),
  e('DELETE', '/api/v1/catalog-designer/{item}/draft', 'session'),
  e('POST', '/api/v1/catalog-designer/{item}/preview', 'session'),
  e('POST', '/api/v1/catalog-designer/{item}/validate', 'session'),
  e('POST', '/api/v1/catalog-designer/{item}/publish', 'session'),
  e('POST', '/api/v1/catalog-designer/{item}/restore', 'session'),
  e('GET', '/api/v1/catalog-designer/{item}/revisions', 'session'),
  e('GET', '/api/v1/catalog-designer/{item}/diff', 'session'),
  e('GET', '/api/v1/catalog-designer/{item}/revisions/{number}', 'session'),
  e('GET', '/api/v1/inbox', 'session'),
  e('POST', '/api/v1/inbox/read', 'session'),
  e('GET', '/api/v1/approval-delegations', 'session'),
  e('POST', '/api/v1/approval-delegations', 'session'),
  e('GET', '/api/v1/approval-delegations/options', 'session'),
  e('POST', '/api/v1/approval-delegations/{uuid}/cancel', 'session'),
  e('GET', '/api/v1/automation/draflow', 'session'),
  e('POST', '/api/v1/automation/draflow/scan', 'session'),
  e('POST', '/api/v1/automation/draflow/save', 'session'),
  e('POST', '/api/v1/automation/draflow/publish', 'session'),
  e('POST', '/api/v1/automation/draflow/restore', 'session'),
  e('POST', '/api/v1/automation/draflow/pause', 'session'),
  e('GET', '/api/v1/automation', 'session'),
  e('PUT', '/api/v1/automation/draft', 'session'),
  e('POST', '/api/v1/automation/publish', 'session'),
  e('GET', '/api/v1/automation/preview', 'session'),
  e('POST', '/api/v1/automation/scan', 'session'),
  e('GET', '/api/v1/reply-templates', 'session'),
  e('POST', '/api/v1/reply-templates', 'session'),
  e('GET', '/api/v1/reply-templates/stale', 'session'),
  e('GET', '/api/v1/reply-templates/{uuid36}', 'session'),
  e('PATCH', '/api/v1/reply-templates/{uuid36}', 'session'),
  e('GET', '/api/v1/reply-templates/{uuid36}/insert', 'session'),
  e('GET', '/api/v1/fulfillment-templates', 'session'),
  e('GET', '/api/v1/fulfillment-templates/{item}', 'session'),
  e('PUT', '/api/v1/fulfillment-templates/{item}', 'session'),
  e('GET', '/api/v1/licenses', 'session'),
  e('POST', '/api/v1/licenses', 'session'),
  e('GET', '/api/v1/licenses/{uuid36}', 'session'),
  e('PATCH', '/api/v1/licenses/{uuid36}', 'session'),
  e('POST', '/api/v1/licenses/{uuid36}/seats', 'session'),
  e('POST', '/api/v1/licenses/{uuid36}/seats/{uuid36}/release', 'session'),
  e('GET', '/api/v1/outages', 'session'),
  e('POST', '/api/v1/outages', 'session'),
  e('GET', '/api/v1/outages/{uuid36}', 'session'),
  e('PATCH', '/api/v1/outages/{uuid36}', 'session'),
  e('POST', '/api/v1/outages/{uuid36}/updates', 'session'),
  e('POST', '/api/v1/outages/{uuid36}/tickets', 'session'),
  e('POST', '/api/v1/outages/{uuid36}/report', 'session'),
  e('POST', '/api/v1/outages/{uuid36}/tickets/{uuid36}/unlink', 'session'),
  e('GET', '/api/v1/schedules', 'session'),
  e('POST', '/api/v1/schedules', 'session'),
  e('POST', '/api/v1/schedules/scan', 'session'),
  e('GET', '/api/v1/schedules/{uuid}', 'session'),
  e('PATCH', '/api/v1/schedules/{anyId}', 'session'),
  e('POST', '/api/v1/schedules/{anyId}/run', 'session'),
  e('GET', '/api/v1/absences', 'session'),
  e('POST', '/api/v1/absences', 'session'),
  e('POST', '/api/v1/absences/scan', 'session'),
  e('GET', '/api/v1/absences/{uuid}', 'session'),
  e('POST', '/api/v1/absences/{anyId}/cancel', 'session'),
  e('GET', '/api/v1/oncall', 'session'),
  e('PUT', '/api/v1/oncall/{directory}', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/survey', 'session'),
  e('GET', '/api/v1/reports/monthly', 'session'),
  e('POST', '/api/v1/reports/monthly', 'session'),
  e('POST', '/api/v1/reports/monthly/retry', 'session'),
  e('POST', '/api/v1/reports/monthly/scan', 'session'),
  e('GET', '/api/v1/reports/monthly/recipients', 'session'),
  e('PUT', '/api/v1/reports/monthly/recipients/{directory}', 'session'),
  e('GET', '/api/v1/assets', 'session'),
  e('POST', '/api/v1/assets', 'session'),
  e('GET', '/api/v1/assets/summary', 'session'),
  e('GET', '/api/v1/assets/options', 'session'),
  e('GET', '/api/v1/assets/suggest', 'session'),
  e('GET', '/api/v1/assets/renewals', 'session'),
  e('POST', '/api/v1/assets/import', 'session'),
  e('POST', '/api/v1/assets/import/preview', 'session'),
  e('GET', '/api/v1/assets/{uuid}', 'session'),
  e('PATCH', '/api/v1/assets/{uuid}', 'session'),
  e('GET', '/api/v1/assets/{uuid}/contracts', 'session'),
  e('POST', '/api/v1/assets/{uuid}/contracts', 'session'),
  e('PATCH', '/api/v1/assets/{uuid}/contracts/{uuid}', 'session'),
  e('GET', '/api/v1/assets/{uuid}/relations', 'session'),
  e('POST', '/api/v1/assets/{uuid}/relations', 'session'),
  e('DELETE', '/api/v1/assets/{uuid}/relations', 'session'),
  e('POST', '/api/v1/assets/{uuid}/relations/unlink', 'session'),
  e('POST', '/api/v1/assets/{uuid}/assign', 'session'),
  e('POST', '/api/v1/assets/{uuid}/assignment', 'session'),
  e('POST', '/api/v1/assets/{uuid}/tickets', 'session'),
  e('POST', '/api/v1/assets/{uuid}/tickets/unlink', 'session'),
  e('POST', '/api/v1/assets/{uuid}/unlink', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/assets', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/sla', 'session'),
  e('GET', '/api/v1/tickets/{uuid}/automation', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/route', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/sla', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/sla/alerts', 'session'),
  e('POST', '/api/v1/tickets/{uuid}/sla/alerts/scan', 'session'),
  e('GET', '/api/v1/sla/alerts', 'session'),
  e('POST', '/api/v1/sla/alerts/scan', 'session'),
  e('GET', '/api/v1/sla/settings', 'session'),
  e('PATCH', '/api/v1/sla/settings', 'session'),
  e('PATCH', '/api/v1/sla/policies/{slaPolicy}', 'session'),
  e('GET', '/api/v1/sla/routes/{category}', 'session'),
  e('PATCH', '/api/v1/sla/routes/{category}', 'session'),
  e('GET', '/api/v1/integrations', 'session'),
  e('PATCH', '/api/v1/integrations/connections/{source}', 'session'),
  e('POST', '/api/v1/integrations/tests', 'session'),
  e('POST', '/api/v1/integrations/tests/{source}', 'session'),
  e('POST', '/api/v1/integrations/scim/{source}/sync', 'session'),
  e('POST', '/api/v1/integrations/email/inbound', 'session'),
  e('GET', '/api/v1/integrations/chat/threads', 'session'),
  e('GET', '/api/v1/integrations/deliveries', 'session'),
  e('POST', '/api/v1/integrations/deliveries/process', 'session'),
  e('POST', '/api/v1/integrations/deliveries/{uuid}/retry', 'session'),
  e('GET', '/api/v1/integrations/jobs', 'session'),
  e('POST', '/api/v1/integrations/jobs', 'session'),
  e('GET', '/api/v1/integrations/okta/jobs', 'session'),
  e('POST', '/api/v1/integrations/okta/jobs', 'session'),
  e('GET', '/api/v1/integrations/entra/jobs', 'session'),
  e('POST', '/api/v1/integrations/entra/jobs', 'session'),
  e('GET', '/api/v1/integrations/asset-sync/jobs', 'session'),
  e('POST', '/api/v1/integrations/asset-sync/jobs', 'session'),
  e('POST', '/api/v1/integrations/jobs/{uuid}/retry', 'session'),
  e('POST', '/api/v1/integrations/okta/jobs/process', 'session'),
  e('POST', '/api/v1/integrations/entra/jobs/process', 'session'),
  e('POST', '/api/v1/integrations/asset-sync/jobs/process', 'session'),
  e('POST', '/api/v1/integrations/jobs/process', 'session'),
  e('GET', '/api/v1/integrations/ai/preferences', 'session'),
  e('PATCH', '/api/v1/integrations/ai/preferences', 'session'),
  e('POST', '/api/v1/integrations/ai/search', 'session'),
  e('POST', '/api/v1/integrations/idp/assertions', 'session'),
]);

const patternMap: Record<string, RegExp> = {
  uuid,
  directory: directoryId,
  item: itemIdPattern,
  source: sourcePattern,
  chatSource: chatSourcePattern,
  category: new RegExp(`^(?:${categories.join('|')})$`),
  clause: clauseNumberPattern,
  slaPolicy: slaPolicyNumberPattern,
  uuid36: replyTemplateIdPattern,
  number: /^-?\d+$/,
  // The handler validates these IDs and answers 400, not 404.
  anyId: /^[^/]+$/,
  company: /^[a-z][a-z0-9-]{1,31}$/,
  safeId: SAFE_ID,
  eventId: /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/,
  scim: /^[^/]+$/,
  scimRest: /^.*$/,
  rest: /^.*$/,
};

function stripAnchors(source: string) {
  let text = source;
  if (text.startsWith('^')) text = text.slice(1);
  if (text.endsWith('$')) text = text.slice(0, -1);
  return text;
}

function acceptsTrailingSlash(entry: Entrypoint) {
  const path = entry.path;
  return /^\/api\/v1\/governance(?:\/|$)/.test(path)
    || /^\/api\/v1\/deliveries(?:\/|$)/.test(path)
    || path === '/api/v1/notification-preferences'
    || path === '/api/v1/notification-destinations'
    || path === '/api/v1/me/notification-preferences'
    || path.startsWith('/api/v1/support-proposals/')
    || /^\/api\/v1\/work-jobs(?:\/|$)/.test(path)
    || path === '/api/v1/tickets/{uuid}/support-proposals'
    || /^\/api\/v1\/tickets\/\{\w+\}\/work-jobs$/.test(path)
    || /^\/api\/v1\/integrations(?:\/|$)/.test(path)
    || path === '/api/v1/restore-reports'
    || path === '/api/v1/asset-review';
}

function compilePath(path: string, trailing: boolean) {
  if (path === '/{staticFile}') {
    if (trailing) throw new Error(`Trailing slash is not supported for ${path}`);
    return staticFile;
  }
  let source = '^';
  for (let i = 0; i < path.length;) {
    if (path[i] === '{') {
      const end = path.indexOf('}', i + 1);
      if (end < 0) throw new Error(`Unclosed path placeholder: ${path}`);
      const name = path.slice(i + 1, end);
      const pattern = patternMap[name];
      if (!pattern) throw new Error(`Unknown path placeholder: ${name}`);
      source += `(?:${stripAnchors(pattern.source)})`;
      i = end + 1;
    } else {
      let end = i + 1;
      while (end < path.length && path[end] !== '{') end += 1;
      source += path.slice(i, end).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i = end;
    }
  }
  if (trailing) source += '\\/?';
  source += '$';
  return new RegExp(source);
}

function pathKey(pathname: string) {
  if (pathname === '/') return '/';
  if (pathname.startsWith('/api/v1/')) {
    const rest = pathname.slice('/api/v1/'.length);
    const slash = rest.indexOf('/');
    return slash < 0 ? rest : rest.slice(0, slash);
  }
  const slash = pathname.indexOf('/', 1);
  return slash < 0 ? pathname.slice(1) : pathname.slice(1, slash);
}

interface CompiledEntry {
  entry: Entrypoint;
  pattern: RegExp;
}

interface CompiledPath {
  path: string;
  pattern: RegExp;
}

const exactEntries = new Map<string, Entrypoint>();
const methodBuckets = new Map<string, Map<string, CompiledEntry[]>>();
const fallbackMethods = new Map<string, CompiledEntry[]>();
const exactPaths = new Set<string>();
const pathBuckets = new Map<string, CompiledPath[]>();
const fallbackPaths: CompiledPath[] = [];

for (const entry of ENTRYPOINTS) {
  const trailing = acceptsTrailingSlash(entry);
  const key = entry.path.startsWith('/{') ? '' : pathKey(entry.path);
  const compiledPath = compilePath(entry.path, trailing);
  if (!entry.path.includes('{') && !trailing) {
    exactEntries.set(`${entry.method} ${entry.path}`, entry);
    exactPaths.add(entry.path);
  } else if (!key) {
    const list = fallbackMethods.get(entry.method) ?? [];
    list.push({ entry, pattern: compiledPath });
    fallbackMethods.set(entry.method, list);
  } else {
    const byMethod = methodBuckets.get(entry.method) ?? new Map<string, CompiledEntry[]>();
    const list = byMethod.get(key) ?? [];
    list.push({ entry, pattern: compiledPath });
    byMethod.set(key, list);
    methodBuckets.set(entry.method, byMethod);
  }
  if (!exactPaths.has(entry.path)) {
    if (!key) {
      if (!fallbackPaths.some((item) => item.path === entry.path)) fallbackPaths.push({ path: entry.path, pattern: compiledPath });
    } else {
      const list = pathBuckets.get(key) ?? [];
      if (!list.some((item) => item.path === entry.path)) list.push({ path: entry.path, pattern: compiledPath });
      pathBuckets.set(key, list);
    }
  }
}

export function findEntrypoint(method: string, pathname: string): Entrypoint | undefined {
  if (typeof method !== 'string' || typeof pathname !== 'string'
    || pathname.length < 1 || pathname.length > 2048) return undefined;
  const exact = exactEntries.get(`${method} ${pathname}`);
  if (exact) return exact;
  const key = pathKey(pathname);
  for (const item of methodBuckets.get(method)?.get(key) ?? []) {
    if (item.pattern.test(pathname)) return item.entry;
  }
  for (const item of fallbackMethods.get(method) ?? []) {
    if (item.pattern.test(pathname)) return item.entry;
  }
  return undefined;
}

export function hasEntrypointPath(pathname: string): boolean {
  if (typeof pathname !== 'string' || pathname.length < 1 || pathname.length > 2048) return false;
  if (exactPaths.has(pathname)) return true;
  const key = pathKey(pathname);
  for (const item of pathBuckets.get(key) ?? []) {
    if (item.pattern.test(pathname)) return true;
  }
  for (const item of fallbackPaths) {
    if (item.pattern.test(pathname)) return true;
  }
  return false;
}
