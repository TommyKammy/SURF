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

export type ExcludedEntrypointAuth = 'none' | 'oidc' | 'scim-key';
export type AuditedEntrypointAuth = Exclude<EntrypointAuth, ExcludedEntrypointAuth>;

export function isExcludedAuth(auth: EntrypointAuth): auth is ExcludedEntrypointAuth {
  return auth === 'none' || auth === 'oidc' || auth === 'scim-key';
}

export interface AuditedEntrypoint {
  readonly method: string;
  readonly path: string;
  readonly auth: AuditedEntrypointAuth;
  readonly query: readonly string[];
  readonly body: readonly string[] | 'bytes';
}

export interface ExcludedEntrypoint {
  readonly method: string;
  readonly path: string;
  readonly auth: ExcludedEntrypointAuth;
}

export type Entrypoint = AuditedEntrypoint | ExcludedEntrypoint;

/** Why the input-name audit does not cover these authentication boundaries. */
export const INPUT_AUDIT_EXCLUSIONS: Readonly<Record<ExcludedEntrypointAuth, string>> = Object.freeze({
  none: '認証なしの配信・案内の入口で、業務の入力を受け取らないため',
  oidc: 'OIDC のログイン前後で、会社の OIDC 設定と認証結果だけを扱うため',
  'scim-key': 'SCIM 2.0 の標準形式と専用の鍵で認証し、SCIM の処理が形式を確認するため',
});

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

function e(
  method: 'GET' | 'HEAD', path: string, auth: AuditedEntrypointAuth,
  query: readonly string[], body?: readonly string[],
): AuditedEntrypoint;
function e(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, auth: AuditedEntrypointAuth,
  query: readonly string[], body: readonly string[] | 'bytes',
): AuditedEntrypoint;
function e(method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, auth: ExcludedEntrypointAuth): ExcludedEntrypoint;
function e(
  method: string, path: string, auth: EntrypointAuth,
  query?: readonly string[], body?: readonly string[] | 'bytes',
): Entrypoint {
  if (isExcludedAuth(auth)) {
    return { method, path, auth };
  }
  const entry: Record<string, unknown> = { method, path, auth };
  if (query !== undefined) entry.query = query;
  if (body !== undefined) entry.body = body;
  else if (method === 'GET' || method === 'HEAD') entry.body = [];
  return entry as unknown as AuditedEntrypoint;
}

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
  e('POST', '/api/v1/local/login', 'local-login', [], ['persona']),
  e('GET', '/api/v1/local/accounts', 'local-login', []),

  // OIDC login before a session exists.
  e('GET', '/api/v1/auth/sso/status', 'oidc'),
  e('GET', '/api/v1/auth/sso/start', 'oidc'),
  e('GET', '/api/v1/auth/sso/callback', 'oidc'),

  // Signed Slack / Teams mock events.
  e('POST', '/api/v1/integrations/{chatSource}/events', 'chat-signature', [], ['type', 'challenge', 'event', 'event_id', 'actions', 'user', 'container', 'from', 'id', 'text', 'replyToId', 'name', 'value']),

  // Mock identity provider integration.
  e('POST', '/api/v1/integrations/idp/exchange', 'mock-idp-assertion', [], ['assertion', 'nonce', 'redirectUri', 'audience']),
  e('GET', '/api/v1/integrations/idp/session', 'mock-idp-session', []),
  e('POST', '/api/v1/integrations/idp/revoke', 'mock-idp-session', [], []),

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
  e('POST', '/api/v1/scheduled/sla-alerts', 'scheduler-key', [], []),
  e('POST', '/api/v1/scheduled/automation', 'scheduler-key', [], []),
  e('POST', '/api/v1/scheduled/draflow', 'scheduler-key', [], []),
  e('POST', '/api/v1/scheduled/schedules', 'scheduler-key', [], []),
  e('POST', '/api/v1/scheduled/absences', 'scheduler-key', [], []),
  e('POST', '/api/v1/scheduled/monthly-report', 'scheduler-key', [], []),
  e('POST', '/api/v1/scheduled/deliveries', 'scheduler-key', [], ['limit']),
  e('POST', '/api/v1/scheduled/retention', 'scheduler-key', [], []),

  // Monitoring status with a dedicated company key.
  e('GET', '/api/v1/monitoring/status', 'monitor-key', []),

  // Outbound summary API key.
  e('GET', '/api/v1/external/summary', 'report-key', []),

  // External clients.
  e('GET', '/api/v1/external/incidents', 'external-key', ['limit', 'cursor', 'status', 'updatedFrom', 'updatedBefore', 'externalRef']),
  e('GET', '/api/v1/external/incidents/{uuid}', 'external-key', []),
  e('GET', '/api/v1/external/requests', 'external-key', ['limit', 'cursor', 'status', 'updatedFrom', 'updatedBefore', 'externalRef']),
  e('GET', '/api/v1/external/requests/{uuid}', 'external-key', []),
  e('POST', '/api/v1/external/incident-proposals', 'external-key', [], ['externalRef', 'title', 'description', 'impact', 'urgency', 'topic', 'application', 'classification', 'subcategory', 'item', 'intakeVersion']),
  e('GET', '/api/v1/external/incident-proposals', 'external-key', ['externalRef']),
  e('GET', '/api/v1/external/incident-proposals/{uuid}', 'external-key', []),
  e('GET', '/api/v1/external/catalog-items/{item}', 'external-key', []),
  e('POST', '/api/v1/external/request-drafts', 'external-key', [], ['externalRef', 'itemId', 'revision', 'recipientRef', 'answers']),
  e('GET', '/api/v1/external/request-drafts', 'external-key', ['externalRef']),
  e('GET', '/api/v1/external/request-drafts/{uuid}', 'external-key', []),

  // Screen session.
  e('POST', '/api/v1/local/logout', 'session', [], []),
  e('POST', '/api/v1/auth/sso/logout', 'session', [], []),
  e('POST', '/api/v1/case-viewers', 'session', [], ['client', 'action']),
  e('GET', '/api/v1/request-drafts', 'session', []),
  e('GET', '/api/v1/request-drafts/{uuid}', 'session', []),
  e('POST', '/api/v1/request-drafts/{uuid}/discard', 'session', [], []),
  e('POST', '/api/v1/request-drafts/{uuid}/review', 'session', [], ['revision', 'answers', 'acknowledgeRevision']),
  e('POST', '/api/v1/request-drafts/{uuid}/submit', 'session', [], ['revision', 'answers', 'reviewId']),
  e('GET', '/api/v1/incident-proposals', 'session', ['offset', 'history']),
  e('GET', '/api/v1/incident-proposals/{uuid}', 'session', []),
  e('POST', '/api/v1/incident-proposals/{uuid}/review', 'session', [], ['version', 'onBehalfOf', 'title', 'description', 'impact', 'urgency', 'intakeVersion', 'path', 'rejectOnly']),
  e('POST', '/api/v1/incident-proposals/{uuid}/accept', 'session', [], ['version', 'reviewId']),
  e('POST', '/api/v1/incident-proposals/{uuid}/reject', 'session', [], ['version', 'reviewId']),
  e('GET', '/api/v1/asset-review', 'session', ['page', 'section', 'filter']),
  e('GET', '/api/v1/asset-review/mine', 'session', []),
  e('GET', '/api/v1/asset-review/export', 'session', ['campaign']),
  e('POST', '/api/v1/asset-review/check', 'session', [], ['campaign', 'asset', 'revision', 'mode', 'note', 'version']),
  e('POST', '/api/v1/asset-review/open', 'session', [], ['title']),
  e('POST', '/api/v1/asset-review/close', 'session', [], ['campaign']),
  e('POST', '/api/v1/asset-review/import', 'session', [], ['campaign', 'csv']),
  e('POST', '/api/v1/asset-review/propose', 'session', [], ['tag', 'holder', 'group', 'location']),
  e('POST', '/api/v1/asset-review/decide', 'session', [], ['id', 'mode', 'reason']),
  e('POST', '/api/v1/asset-review/collect', 'session', [], []),
  e('POST', '/api/v1/directory-sync/entra', 'session', [], ['company', 'revision', 'users', 'dryRun', 'preview']),
  e('GET', '/api/v1/policies', 'session', ['view', 'page', 'code']),
  e('POST', '/api/v1/policies', 'session', [], ['code', 'previousId', 'edition', 'title', 'owner', 'effective', 'expires', 'classification', 'audience', 'scope', 'reviewer', 'ai', 'external', 'reply', 'filename', 'bytes', 'body']),
  e('GET', '/api/v1/policies/options', 'session', []),
  e('GET', '/api/v1/policies/search', 'session', ['mode', 'q', 'page']),
  e('GET', '/api/v1/policies/impact', 'session', ['page', 'summary']),
  e('POST', '/api/v1/policies/impact', 'session', [], ['id', 'token']),
  e('GET', '/api/v1/policies/corrections', 'session', ['page', 'history']),
  e('POST', '/api/v1/policies/corrections', 'session', [], ['id', 'token', 'decision', 'text', 'approved']),
  e('GET', '/api/v1/policies/reviews', 'session', ['focus', 'page', 'summary', 'due']),
  e('POST', '/api/v1/policies/reviews', 'session', [], ['id', 'seq', 'today', 'action', 'assignee', 'note']),
  e('GET', '/api/v1/policies/links', 'session', ['page', 'stale', 'q']),
  e('POST', '/api/v1/policies/{uuid}/auto-reply', 'session', [], ['ordinal', 'seq', 'sha', 'enabled']),
  e('GET', '/api/v1/policies/{uuid}/clauses/{clause}', 'session', []),
  e('GET', '/api/v1/policies/{uuid}', 'session', []),
  e('GET', '/api/v1/policies/{uuid}/original', 'session', []),
  e('POST', '/api/v1/policies/{uuid}/decision', 'session', [], ['outcome', 'reason', 'sha256', 'bodySha256', 'expected']),
  e('GET', '/api/v1/reports/gaps', 'session', []),
  e('GET', '/api/v1/reports/reply-effect', 'session', ['replyId']),
  e('GET', '/api/v1/reports/reply-quality', 'session', ['stage', 'source', 'focus', 'page', 'sources']),
  e('GET', '/api/v1/reports/monitor', 'session', ['page']),
  e('GET', '/api/v1/reports/improvement', 'session', []),
  e('GET', '/api/v1/reports/shadow', 'session', ['reason', 'result', 'page']),
  e('GET', '/api/v1/reports/assist-quality', 'session', []),
  e('GET', '/api/v1/reports/assist', 'session', ['from', 'to', 'provider', 'kind', 'page', 'source']),
  e('PUT', '/api/v1/assist/reply-evaluation', 'session', [], ['replyId', 'preview', 'verdict']),
  e('PUT', '/api/v1/assist/reply-review', 'session', [], ['ticketId', 'version', 'replyId', 'replyCount', 'stage', 'finding']),
  e('PUT', '/api/v1/assist/review-stop', 'session', [], ['version', 'cause']),
  e('PUT', '/api/v1/assist/wrong-route', 'session', [], ['version', 'ticketId']),
  e('PUT', '/api/v1/assist/scope', 'session', [], ['version', 'operation', 'caseId', 'dialogue']),
  e('GET', '/api/v1/assist/mode', 'session', []),
  e('PUT', '/api/v1/assist/mode', 'session', [], ['version', 'mode']),
  e('GET', '/api/v1/assist/providers', 'session', []),
  e('GET', '/api/v1/assist/external', 'session', []),
  e('PUT', '/api/v1/assist/external', 'session', [], ['version', 'provider', 'purposes', 'items']),
  e('POST', '/api/v1/assist/auto-reply-trial', 'session', [], ['title', 'description', 'kind', 'category', 'priority', 'articles']),
  e('GET', '/api/v1/assist/auto-reply', 'session', ['q', 'article']),
  e('PUT', '/api/v1/assist/auto-reply', 'session', ['q', 'article'], ['version', 'provider', 'articles']),
  e('GET', '/api/v1/assist/escalation', 'session', []),
  e('PUT', '/api/v1/assist/escalation', 'session', [], ['version', 'provider', 'routes', 'followUp', 'policyFollowUp']),
  e('GET', '/api/v1/tickets/{anyId}/copilot', 'session', []),
  e('POST', '/api/v1/tickets/{uuid}/assist/policy-question', 'session', [], ['token', 'answer']),
  e('GET', '/api/v1/tickets/{uuid}/assist/knowledge', 'session', []),
  e('POST', '/api/v1/tickets/{uuid}/assist/knowledge', 'session', [], ['version', 'replyId', 'preview', 'mode', 'provider', 'externalConsent']),
  e('POST', '/api/v1/tickets/{uuid}/assist/outcome', 'session', [], ['version', 'replyId', 'outcome', 'language', 'attempt']),
  e('POST', '/api/v1/tickets/{uuid}/assist/dialog', 'session', [], ['version', 'step', 'action', 'answer', 'tried']),
  e('GET', '/api/v1/tickets/{uuid}/assist', 'session', []),
  e('POST', '/api/v1/tickets/{uuid}/assist', 'session', [], ['provider', 'policyRunId']),
  e('POST', '/api/v1/tickets/{uuid}/assist/accept', 'session', [], []),
  e('POST', '/api/v1/tickets/{uuid}/assist/feedback', 'session', [], ['suggestionId', 'feedback']),
  e('GET', '/api/v1/me', 'session', []),
  e('PATCH', '/api/v1/me', 'session', [], ['version', 'name', 'email', 'job_title', 'jobTitle', 'job', 'language']),
  e('PATCH', '/api/v1/me/profile', 'session', [], ['version', 'name', 'email', 'job_title', 'jobTitle', 'job']),
  e('PATCH', '/api/v1/me/language', 'session', [], ['version', 'language']),
  e('GET', '/api/v1/incident-options', 'session', []),
  e('GET', '/api/v1/assignment-options', 'session', []),
  e('GET', '/api/v1/reports', 'session', ['from', 'to', 'groupId', 'group_id', 'assigneeId', 'assignee_id', 'category', 'format']),
  e('GET', '/api/v1/home', 'session', []),
  e('GET', '/api/v1/home/metrics', 'session', []),
  e('GET', '/api/v1/home/recent', 'session', []),
  e('GET', '/api/v1/home/today', 'session', ['from', 'to']),
  e('GET', '/api/v1/home/portal', 'session', ['page']),
  e('GET', '/api/v1/catalog', 'session', []),
  e('GET', '/api/v1/catalog/{item}', 'session', []),
  e('GET', '/api/v1/requests', 'session', ['mode']),
  e('POST', '/api/v1/requests', 'session', [], ['itemId', 'revision', 'answers', 'onBehalfOf']),
  e('GET', '/api/v1/requests/{uuid}', 'session', ['mail']),
  e('POST', '/api/v1/requests/{uuid}/decision', 'session', [], ['version', 'decision', 'reason', 'mail']),
  e('POST', '/api/v1/requests/{uuid}/resubmit', 'session', [], ['version', 'answers']),
  e('POST', '/api/v1/requests/{uuid}/cancel', 'session', [], ['version', 'reason']),
  e('POST', '/api/v1/requests/{uuid}/route', 'session', [], ['version', 'approverId', 'reason']),
  e('POST', '/api/v1/requests/{uuid}/read-review', 'session', [], ['client', 'revision', 'decision']),
  e('GET', '/api/v1/workflows', 'session', []),
  e('POST', '/api/v1/workflows', 'session', [], ['item', 'version', 'owner', 'group']),
  e('GET', '/api/v1/audit', 'session', ['from', 'to', 'q', 'kind', 'id']),
  e('GET', '/api/v1/tickets', 'session', ['status', 'category', 'kind', 'queue', 'groupId', 'label', 'priority', 'q', 'due', 'deadline', 'dueState', 'deadlineState', 'dueWithin', 'deadlineWithin', 'cursor']),
  e('POST', '/api/v1/tickets', 'session', [], ['title', 'description', 'impact', 'urgency', 'kind', 'category', 'externalAssist', 'policyAssist', 'policyQuestion', 'policyAutoReply', 'autoReply', 'dialogue', 'knowledgeAssist', 'shadowVersion', 'limitedVersion', 'intakeVersion', 'topic', 'application', 'classification', 'subcategory', 'item', 'onBehalfOf', 'channel', 'channelCompany', 'messageId']),
  e('GET', '/api/v1/tickets/revision', 'session', ['status', 'category', 'kind', 'queue', 'groupId', 'label', 'priority', 'q', 'due', 'deadline', 'dueState', 'deadlineState', 'dueWithin', 'deadlineWithin', 'cursor']),
  e('GET', '/api/v1/tickets/views', 'session', ['groupId']),
  e('GET', '/api/v1/tickets/{uuid}', 'session', []),
  e('PATCH', '/api/v1/tickets/{uuid}', 'session', [], ['version', 'status', 'category', 'impact', 'urgency', 'groupId', 'assigneeId', 'tags', 'intakeVersion', 'classification', 'subcategory', 'item']),
  e('GET', '/api/v1/tickets/{uuid}/replies', 'session', ['cursor']),
  e('POST', '/api/v1/tickets/{uuid}/replies', 'session', [], ['body', 'visibility', 'articleId', 'articleVersion', 'templateId', 'assistId']),
  e('GET', '/api/v1/tickets/{uuid}/attachments', 'session', []),
  e('POST', '/api/v1/tickets/{uuid}/attachments', 'session', ['filename', 'visibility'], 'bytes'),
  e('POST', '/api/v1/tickets/{uuid}/attachments/{uuid}/inspect', 'session', [], []),
  e('POST', '/api/v1/tickets/{uuid}/attachments/{uuid}/download', 'session', [], []),
  e('GET', '/api/v1/tickets/{uuid}/attachments/{uuid}/download', 'session', ['token']),
  e('GET', '/api/v1/requests/{uuid}/attachments', 'session', []),
  e('POST', '/api/v1/requests/{uuid}/attachments', 'session', ['filename', 'visibility'], 'bytes'),
  e('POST', '/api/v1/requests/{uuid}/attachments/{uuid}/inspect', 'session', [], []),
  e('POST', '/api/v1/requests/{uuid}/attachments/{uuid}/download', 'session', [], []),
  e('GET', '/api/v1/requests/{uuid}/attachments/{uuid}/download', 'session', ['token']),
  e('GET', '/api/v1/teams-cases', 'session', []),
  e('POST', '/api/v1/channel-replies', 'session', [], ['body', 'channel', 'channelCompany', 'messageId', 'inReplyTo']),
  e('GET', '/api/v1/articles', 'session', ['q', 'category', 'cursor', 'mode', 'limit']),
  e('POST', '/api/v1/articles', 'session', [], ['title', 'category', 'body', 'visibility', 'department', 'publication', 'policyLinks']),
  e('GET', '/api/v1/articles/{uuid}', 'session', ['mode', 'version']),
  e('PATCH', '/api/v1/articles/{uuid}', 'session', [], ['version', 'title', 'category', 'body', 'visibility', 'department', 'publication', 'policyLinks']),
  e('POST', '/api/v1/articles/{uuid}/feedback', 'session', [], ['version', 'helpful']),
  e('GET', '/api/v1/users', 'session', ['q', 'department', 'role', 'status']),
  e('POST', '/api/v1/users', 'session', [], ['name', 'title', 'email', 'department', 'department_id', 'job_title', 'jobTitle', 'job', 'role', 'manager_id', 'managerId', 'manager', 'active', 'status', 'group_ids', 'groupIds', 'external_id']),
  e('GET', '/api/v1/users/{directory}', 'session', []),
  e('PATCH', '/api/v1/users/{directory}', 'session', [], ['version', 'name', 'title', 'email', 'department', 'department_id', 'job_title', 'jobTitle', 'job', 'role', 'manager_id', 'managerId', 'manager', 'active', 'status', 'group_ids', 'groupIds', 'successor_id', 'successorId']),
  e('GET', '/api/v1/users/{directory}/impact', 'session', []),
  e('PUT', '/api/v1/users/{directory}/identity', 'session', [], ['version', 'external_id', 'reason']),
  e('GET', '/api/v1/groups', 'session', ['q', 'status']),
  e('POST', '/api/v1/groups', 'session', [], ['name', 'title', 'active', 'status', 'member_ids', 'memberIds', 'members']),
  e('GET', '/api/v1/groups/{directory}', 'session', ['q']),
  e('PATCH', '/api/v1/groups/{directory}', 'session', [], ['version', 'name', 'title', 'active', 'status', 'member_ids', 'memberIds', 'members', 'add_member_ids', 'remove_member_ids', 'successor_id', 'successorId']),
  e('GET', '/api/v1/groups/{directory}/impact', 'session', []),
  e('GET', '/api/v1/departments', 'session', []),
  e('POST', '/api/v1/departments', 'session', [], ['name', 'title', 'parent_id', 'parentId', 'parent', 'head_user_id', 'headId', 'head']),
  e('GET', '/api/v1/departments/{directory}', 'session', []),
  e('PATCH', '/api/v1/departments/{directory}', 'session', [], ['version', 'parent_id', 'parentId', 'parent', 'head_user_id', 'headId', 'head']),
  e('POST', '/api/v1/assets/{uuid}/lifecycle', 'session', [], ['mode', 'version', 'assetTag', 'reason', 'location', 'erase', 'disposal', 'verified']),
  e('POST', '/api/v1/tickets/{uuid}/equipment', 'session', [], ['kind', 'mode', 'version', 'assetTag', 'reason', 'location']),
  e('POST', '/api/v1/tickets/{uuid}/device-work', 'session', [], ['version', 'mode', 'fault']),
  e('POST', '/api/v1/tickets/{uuid}/contract-work', 'session', [], ['version', 'mode', 'fault', 'reason']),
  e('GET', '/api/v1/desk/queues', 'session', []),
  e('GET', '/api/v1/desk/labels', 'session', []),
  e('POST', '/api/v1/desk/labels', 'session', [], ['name', 'color']),
  e('GET', '/api/v1/desk/article-drafts', 'session', ['q', 'category', 'cursor', 'status', 'articleId']),
  e('POST', '/api/v1/desk/article-drafts', 'session', [], ['articleId', 'sourceTicketId', 'title', 'category', 'body', 'visibility', 'department', 'policyLinks']),
  e('GET', '/api/v1/desk/article-drafts/{uuid}', 'session', []),
  e('PATCH', '/api/v1/desk/article-drafts/{uuid}', 'session', [], ['version', 'title', 'category', 'body', 'visibility', 'department', 'policyLinks']),
  e('POST', '/api/v1/desk/article-drafts/{uuid}/submit', 'session', [], ['version', 'reviewerId', 'note']),
  e('POST', '/api/v1/desk/article-drafts/{uuid}/review', 'session', [], ['version', 'decision', 'note', 'visibility', 'department']),
  e('GET', '/api/v1/desk/article-reviews', 'session', ['cursor', 'q', 'category']),
  e('GET', '/api/v1/desk/reviewers', 'session', []),
  e('POST', '/api/v1/desk/article-reviews/{uuid}', 'session', [], ['version', 'decision', 'note', 'visibility', 'department']),
  e('GET', '/api/v1/desk/articles/{anyId}/versions/{anyId}', 'session', []),
  e('GET', '/api/v1/tickets/{uuid}/handover', 'session', []),
  e('POST', '/api/v1/tickets/{uuid}/handover', 'session', [], ['version', 'groupId', 'assigneeId', 'note']),
  e('GET', '/api/v1/tickets/{uuid}/related', 'session', ['q']),
  e('POST', '/api/v1/tickets/{uuid}/related', 'session', [], ['ticketId', 'version', 'relatedVersion']),
  e('DELETE', '/api/v1/tickets/{uuid}/related', 'session', [], ['ticketId', 'version', 'relatedVersion', 'linkId']),
  e('POST', '/api/v1/tickets/{uuid}/accept', 'session', [], []),
  e('POST', '/api/v1/tickets/{uuid}/resolution', 'session', [], ['action', 'version']),
  e('PATCH', '/api/v1/tickets/{uuid}/labels', 'session', [], ['version', 'labelIds', 'newLabels', 'addLabelIds']),
  e('GET', '/api/v1/tickets/{uuid}/merge-records', 'session', []),
  e('GET', '/api/v1/tickets/{uuid}/merge', 'session', ['targetId']),
  e('POST', '/api/v1/tickets/{uuid}/merge', 'session', [], ['targetId', 'sourceVersion', 'targetVersion', 'reason']),
  e('POST', '/api/v1/tickets/{uuid}/article-draft', 'session', [], ['title', 'category', 'body', 'visibility', 'department']),
  e('GET', '/api/v1/notification-preferences', 'session', []),
  e('PATCH', '/api/v1/notification-preferences', 'session', [], ['preferences', 'kind', 'email', 'slack', 'teams', 'version']),
  e('POST', '/api/v1/notification-preferences', 'session', [], ['preferences', 'kind', 'email', 'slack', 'teams', 'version']),
  e('GET', '/api/v1/me/notification-preferences', 'session', []),
  e('PATCH', '/api/v1/me/notification-preferences', 'session', [], ['preferences', 'kind', 'email', 'slack', 'teams', 'version']),
  e('POST', '/api/v1/me/notification-preferences', 'session', [], ['preferences', 'kind', 'email', 'slack', 'teams', 'version']),
  e('GET', '/api/v1/notification-destinations', 'session', []),
  e('GET', '/api/v1/deliveries', 'session', ['status', 'channel', 'q', 'targetId']),
  e('POST', '/api/v1/deliveries/process', 'session', [], ['limit', 'automatic']),
  e('POST', '/api/v1/deliveries/events/{eventId}/retry', 'session', [], []),
  e('GET', '/api/v1/deliveries/{uuid}', 'session', []),
  e('GET', '/api/v1/deliveries/{uuid}/attempts', 'session', []),
  e('POST', '/api/v1/deliveries/{uuid}/retry', 'session', [], []),
  e('GET', '/api/v1/tickets/{uuid}/support-proposals', 'session', []),
  e('POST', '/api/v1/support-proposals/{safeId}/adopt', 'session', [], ['version', 'reason']),
  e('POST', '/api/v1/support-proposals/{safeId}/skip', 'session', [], ['version', 'reason']),
  e('POST', '/api/v1/support-proposals/{safeId}/approve', 'session', [], ['version', 'decision', 'reason']),
  e('POST', '/api/v1/support-proposals/{safeId}/execute', 'session', [], ['version']),
  e('GET', '/api/v1/tickets/{uuid}/work-jobs', 'session', []),
  e('POST', '/api/v1/tickets/{anyId}/work-jobs', 'session', [], ['kind', 'summary', 'payload']),
  e('GET', '/api/v1/work-jobs', 'session', ['state', 'ticketId']),
  e('GET', '/api/v1/work-jobs/{uuid}', 'session', []),
  e('POST', '/api/v1/work-jobs/{uuid}/approve', 'session', [], ['version', 'decision', 'reason']),
  e('POST', '/api/v1/work-jobs/{anyId}/execute', 'session', [], ['version']),
  e('POST', '/api/v1/work-jobs/{uuid}/retry', 'session', [], ['version']),
  e('GET', '/api/v1/changes', 'session', ['q', 'state', 'ownerId', 'approverId', 'reviewerId', 'assetId', 'ticketId', 'from', 'to', 'needsReview']),
  e('POST', '/api/v1/changes', 'session', [], ['title', 'purpose', 'impact', 'risk', 'implementationPlan', 'testPlan', 'backoutPlan', 'plannedStart', 'plannedEnd', 'ticketId', 'assetIds', 'ownerId', 'approverId', 'reviewerId', 'reason']),
  e('GET', '/api/v1/changes/options', 'session', ['q']),
  e('GET', '/api/v1/changes/inbox', 'session', ['assignee', 'from', 'to']),
  e('GET', '/api/v1/changes/conflicts', 'session', ['from', 'to', 'assetIds', 'excludeId']),
  e('GET', '/api/v1/changes/{uuid}', 'session', []),
  e('PATCH', '/api/v1/changes/{uuid}', 'session', [], ['version', 'title', 'purpose', 'impact', 'risk', 'implementationPlan', 'testPlan', 'backoutPlan', 'plannedStart', 'plannedEnd', 'ticketId', 'assetIds', 'ownerId', 'approverId', 'reviewerId', 'reason']),
  e('GET', '/api/v1/changes/{uuid}/audit', 'session', []),
  e('GET', '/api/v1/changes/{uuid}/impacts', 'session', ['cursor']),
  e('POST', '/api/v1/changes/{uuid}/submit', 'session', [], ['version']),
  e('POST', '/api/v1/changes/{uuid}/decision', 'session', [], ['version', 'decision', 'reason', 'approvalId', 'snapshotHash']),
  e('POST', '/api/v1/changes/{uuid}/schedule', 'session', [], ['version', 'approvalId', 'snapshotHash', 'conflictIds']),
  e('POST', '/api/v1/changes/{uuid}/start', 'session', [], ['version', 'approvalId', 'snapshotHash']),
  e('POST', '/api/v1/changes/{uuid}/result', 'session', [], ['version', 'approvalId', 'snapshotHash', 'outcome', 'summary', 'testResults', 'backoutSummary', 'externalChanges']),
  e('POST', '/api/v1/changes/{uuid}/backout', 'session', [], ['version', 'status', 'summary']),
  e('POST', '/api/v1/changes/{uuid}/review', 'session', [], ['version', 'decision', 'rootCause', 'lessons', 'prevention']),
  e('POST', '/api/v1/changes/{uuid}/cancel', 'session', [], ['version', 'reason']),
  e('GET', '/api/v1/tickets/{uuid}/changes', 'session', []),
  e('GET', '/api/v1/assets/{uuid}/changes', 'session', []),
  e('GET', '/api/v1/governance', 'session', []),
  e('GET', '/api/v1/governance/status', 'session', []),
  e('GET', '/api/v1/governance/auditors', 'session', []),
  e('POST', '/api/v1/governance/auditors', 'session', [], ['userId', 'user_id', 'expiresAt', 'expires_at', 'logFrom', 'log_from', 'logTo', 'log_to', 'reason']),
  e('POST', '/api/v1/governance/auditors/{anyId}/revoke', 'session', [], ['reason']),
  e('GET', '/api/v1/governance/reviews', 'session', ['status', 'q', 'from', 'to']),
  e('POST', '/api/v1/governance/reviews', 'session', [], ['title', 'periodFrom', 'period_from', 'periodTo', 'period_to', 'supervisorId', 'supervisor_id']),
  e('GET', '/api/v1/governance/reviews/{uuid}', 'session', []),
  e('POST', '/api/v1/governance/reviews/{uuid}/snapshot', 'session', [], ['userIds', 'user_ids', 'reason', 'version']),
  e('POST', '/api/v1/governance/reviews/{uuid}/decisions', 'session', [], ['subjectId', 'subject_id', 'decision', 'reason', 'version']),
  e('POST', '/api/v1/governance/reviews/{uuid}/complete', 'session', [], ['version', 'reason']),
  e('POST', '/api/v1/governance/reviews/{uuid}/cancel', 'session', [], ['version', 'reason']),
  e('GET', '/api/v1/governance/retention', 'session', []),
  e('POST', '/api/v1/retention/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/governance/restore', 'session', ['limit']),
  e('POST', '/api/v1/governance/restore/verify', 'session', [], ['reportId', 'report_id']),
  e('GET', '/api/v1/governance/external-returns', 'session', ['target', 'before']),
  e('GET', '/api/v1/governance/external-stops', 'session', []),
  e('PUT', '/api/v1/governance/external-stops', 'session', [], ['version', 'kind', 'target', 'stopped']),
  e('GET', '/api/v1/restore-reports', 'session', ['limit', 'cursor']),
  e('GET', '/api/v1/restore-reports/{uuid}', 'session', []),
  e('GET', '/api/v1/catalog-designer', 'session', ['q']),
  e('POST', '/api/v1/catalog-designer', 'session', [], ['itemId', 'item_id', 'title', 'summary', 'category', 'ticketCategory', 'ticket_category', 'fulfillmentGroupId', 'fulfillment_group_id', 'fields', 'workflow', 'restoredFrom', 'restored_from']),
  e('GET', '/api/v1/catalog-designer/options', 'session', []),
  e('GET', '/api/v1/catalog-designer/{item}', 'session', []),
  e('PUT', '/api/v1/catalog-designer/{item}/draft', 'session', [], ['version', 'baseRevision', 'base_revision', 'title', 'summary', 'category', 'ticketCategory', 'ticket_category', 'fulfillmentGroupId', 'fulfillment_group_id', 'fields', 'workflow', 'restoredFrom', 'restored_from']),
  e('DELETE', '/api/v1/catalog-designer/{item}/draft', 'session', [], ['version']),
  e('POST', '/api/v1/catalog-designer/{item}/preview', 'session', [], ['requesterId', 'requester_id', 'answers', 'source', 'version']),
  e('POST', '/api/v1/catalog-designer/{item}/validate', 'session', [], ['source', 'version']),
  e('POST', '/api/v1/catalog-designer/{item}/publish', 'session', [], ['draftVersion', 'draft_version', 'expectedRevision', 'expected_revision']),
  e('POST', '/api/v1/catalog-designer/{item}/restore', 'session', [], ['revision', 'mode', 'expectedRevision', 'expected_revision', 'version', 'draftVersion', 'draft_version']),
  e('GET', '/api/v1/catalog-designer/{item}/revisions', 'session', []),
  e('GET', '/api/v1/catalog-designer/{item}/diff', 'session', ['from', 'to']),
  e('GET', '/api/v1/catalog-designer/{item}/revisions/{number}', 'session', []),
  e('GET', '/api/v1/inbox', 'session', ['page', 'filter', 'type', 'q', 'limit']),
  e('POST', '/api/v1/inbox/read', 'session', [], ['targetType', 'targetId', 'targetVersion', 'version', 'eventKey']),
  e('GET', '/api/v1/approval-delegations', 'session', ['userId']),
  e('POST', '/api/v1/approval-delegations', 'session', [], ['delegateId', 'delegate_id', 'startsAt', 'starts_at', 'endsAt', 'ends_at', 'start', 'end', 'reason']),
  e('GET', '/api/v1/approval-delegations/options', 'session', []),
  e('POST', '/api/v1/approval-delegations/{uuid}/cancel', 'session', [], ['version', 'reason']),
  e('GET', '/api/v1/automation/draflow', 'session', ['id']),
  e('POST', '/api/v1/automation/draflow/scan', 'session', [], []),
  e('POST', '/api/v1/automation/draflow/save', 'session', [], ['id', 'version', 'definition']),
  e('POST', '/api/v1/automation/draflow/publish', 'session', [], ['id', 'version', 'definition']),
  e('POST', '/api/v1/automation/draflow/restore', 'session', [], ['id', 'version', 'from']),
  e('POST', '/api/v1/automation/draflow/pause', 'session', [], ['id', 'version']),
  e('GET', '/api/v1/automation', 'session', []),
  e('PUT', '/api/v1/automation/draft', 'session', [], ['version', 'rules']),
  e('POST', '/api/v1/automation/publish', 'session', [], ['draftVersion']),
  e('GET', '/api/v1/automation/preview', 'session', ['source']),
  e('POST', '/api/v1/automation/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/reply-templates', 'session', ['q']),
  e('POST', '/api/v1/reply-templates', 'session', [], ['scope', 'groupId', 'title', 'body', 'nextStatus', 'articleId', 'articleVersion']),
  e('GET', '/api/v1/reply-templates/stale', 'session', []),
  e('GET', '/api/v1/reply-templates/{uuid36}', 'session', []),
  e('PATCH', '/api/v1/reply-templates/{uuid36}', 'session', [], ['version', 'title', 'body', 'nextStatus', 'articleId', 'articleVersion', 'archived']),
  e('GET', '/api/v1/reply-templates/{uuid36}/insert', 'session', ['ticketId', 'visibility']),
  e('GET', '/api/v1/fulfillment-templates', 'session', []),
  e('GET', '/api/v1/fulfillment-templates/{item}', 'session', []),
  e('PUT', '/api/v1/fulfillment-templates/{item}', 'session', [], ['revision', 'subjectField', 'tasks']),
  e('GET', '/api/v1/licenses', 'session', ['view']),
  e('POST', '/api/v1/licenses', 'session', [], ['name', 'vendor', 'groupId', 'seats', 'costPerSeat', 'billing', 'renewsOn', 'notes']),
  e('GET', '/api/v1/licenses/{uuid36}', 'session', ['cursor', 'limit', 'q']),
  e('PATCH', '/api/v1/licenses/{uuid36}', 'session', [], ['version', 'active', 'name', 'vendor', 'groupId', 'seats', 'costPerSeat', 'billing', 'renewsOn', 'notes']),
  e('POST', '/api/v1/licenses/{uuid36}/seats', 'session', [], ['email']),
  e('POST', '/api/v1/licenses/{uuid36}/seats/{uuid36}/release', 'session', [], ['reason', 'note', 'expectedUserActive']),
  e('GET', '/api/v1/outages', 'session', ['view']),
  e('POST', '/api/v1/outages', 'session', [], ['title', 'symptoms', 'workaround', 'published', 'groupId', 'category', 'sourceTicketId']),
  e('GET', '/api/v1/outages/{uuid36}', 'session', []),
  e('PATCH', '/api/v1/outages/{uuid36}', 'session', [], ['version', 'title', 'symptoms', 'workaround', 'published', 'groupId', 'category']),
  e('POST', '/api/v1/outages/{uuid36}/updates', 'session', [], ['version', 'status', 'body', 'public', 'replyToTickets', 'resolveTickets']),
  e('POST', '/api/v1/outages/{uuid36}/tickets', 'session', [], ['ticketId']),
  e('POST', '/api/v1/outages/{uuid36}/report', 'session', [], ['note']),
  e('POST', '/api/v1/outages/{uuid36}/tickets/{uuid36}/unlink', 'session', [], []),
  e('GET', '/api/v1/schedules', 'session', ['view']),
  e('POST', '/api/v1/schedules', 'session', [], ['name', 'kind', 'title', 'description', 'category', 'ticketKind', 'impact', 'urgency', 'groupId', 'assigneeId', 'active', 'frequency', 'every', 'weekdays', 'monthDay', 'monthWeek', 'monthWeekday', 'time', 'startsOn', 'skipIfOpen', 'source', 'leadDays']),
  e('POST', '/api/v1/schedules/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/schedules/{uuid}', 'session', []),
  e('PATCH', '/api/v1/schedules/{anyId}', 'session', [], ['version', 'name', 'kind', 'title', 'description', 'category', 'ticketKind', 'impact', 'urgency', 'groupId', 'assigneeId', 'active', 'frequency', 'every', 'weekdays', 'monthDay', 'monthWeek', 'monthWeekday', 'time', 'startsOn', 'skipIfOpen', 'source', 'leadDays']),
  e('POST', '/api/v1/schedules/{anyId}/run', 'session', [], []),
  e('GET', '/api/v1/absences', 'session', ['view']),
  e('POST', '/api/v1/absences', 'session', [], ['userId', 'standInId', 'startsAt', 'endsAt', 'reason', 'handover']),
  e('POST', '/api/v1/absences/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/absences/{uuid}', 'session', []),
  e('POST', '/api/v1/absences/{anyId}/cancel', 'session', [], ['version']),
  e('GET', '/api/v1/oncall', 'session', []),
  e('PUT', '/api/v1/oncall/{directory}', 'session', [], ['memberIds', 'shiftDays', 'startsAt', 'active', 'version']),
  e('POST', '/api/v1/tickets/{uuid}/survey', 'session', [], ['rating', 'comment']),
  e('GET', '/api/v1/reports/monthly', 'session', ['month', 'format']),
  e('POST', '/api/v1/reports/monthly', 'session', [], ['month']),
  e('POST', '/api/v1/reports/monthly/retry', 'session', [], ['month']),
  e('POST', '/api/v1/reports/monthly/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/reports/monthly/recipients', 'session', []),
  e('PUT', '/api/v1/reports/monthly/recipients/{directory}', 'session', [], ['active', 'version']),
  e('GET', '/api/v1/assets', 'session', ['q', 'status', 'category', 'groupId', 'assigneeId', 'equipmentKind', 'stock', 'ledger']),
  e('POST', '/api/v1/assets', 'session', [], ['assetTag', 'name', 'category', 'status', 'groupId', 'assignedUserId', 'serialNumber', 'location', 'notes', 'os', 'osVersion', 'warrantyEnd', 'criticality', 'businessOwnerId', 'equipment']),
  e('GET', '/api/v1/assets/summary', 'session', []),
  e('GET', '/api/v1/assets/options', 'session', ['q']),
  e('GET', '/api/v1/assets/suggest', 'session', ['q', 'assignable', 'ticketId']),
  e('GET', '/api/v1/assets/renewals', 'session', ['groupId', 'limit', 'offset']),
  e('POST', '/api/v1/assets/import', 'session', [], ['csv', 'hasHeader', 'mapping', 'defaultGroupId']),
  e('POST', '/api/v1/assets/import/preview', 'session', [], ['csv', 'hasHeader', 'mapping', 'defaultGroupId']),
  e('GET', '/api/v1/assets/{uuid}', 'session', []),
  e('PATCH', '/api/v1/assets/{uuid}', 'session', [], ['version', 'name', 'category', 'status', 'groupId', 'assignedUserId', 'serialNumber', 'location', 'notes', 'os', 'osVersion', 'warrantyEnd', 'criticality', 'businessOwnerId', 'equipment']),
  e('GET', '/api/v1/assets/{uuid}/contracts', 'session', ['limit', 'offset']),
  e('POST', '/api/v1/assets/{uuid}/contracts', 'session', [], ['kind', 'name', 'contact', 'expiresOn']),
  e('PATCH', '/api/v1/assets/{uuid}/contracts/{uuid}', 'session', [], ['version', 'kind', 'name', 'contact', 'expiresOn']),
  e('GET', '/api/v1/assets/{uuid}/relations', 'session', ['cursor']),
  e('POST', '/api/v1/assets/{uuid}/relations', 'session', [], ['targetId', 'type']),
  e('DELETE', '/api/v1/assets/{uuid}/relations', 'session', [], ['targetId', 'type']),
  e('POST', '/api/v1/assets/{uuid}/relations/unlink', 'session', [], ['targetId', 'type']),
  e('POST', '/api/v1/assets/{uuid}/assign', 'session', [], ['version', 'userId']),
  e('POST', '/api/v1/assets/{uuid}/assignment', 'session', [], ['version', 'userId']),
  e('POST', '/api/v1/assets/{uuid}/tickets', 'session', [], ['ticketId']),
  e('POST', '/api/v1/assets/{uuid}/tickets/unlink', 'session', [], ['ticketId']),
  e('POST', '/api/v1/assets/{uuid}/unlink', 'session', [], ['ticketId']),
  e('GET', '/api/v1/tickets/{uuid}/assets', 'session', []),
  e('GET', '/api/v1/tickets/{uuid}/sla', 'session', []),
  e('GET', '/api/v1/tickets/{uuid}/automation', 'session', []),
  e('POST', '/api/v1/tickets/{uuid}/route', 'session', [], []),
  e('POST', '/api/v1/tickets/{uuid}/sla', 'session', [], ['automatic']),
  e('POST', '/api/v1/tickets/{uuid}/sla/alerts', 'session', [], ['automatic']),
  e('POST', '/api/v1/tickets/{uuid}/sla/alerts/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/sla/alerts', 'session', ['ticketId', 'state']),
  e('POST', '/api/v1/sla/alerts/scan', 'session', [], ['automatic']),
  e('GET', '/api/v1/sla/settings', 'session', []),
  e('PATCH', '/api/v1/sla/settings', 'session', [], ['version', 'businessDays', 'start', 'end', 'holidays', 'yearEndClosure', 'year_end_closure', 'alertLeadMinutes', 'escalationAfterMinutes', 'escalationGroupId']),
  e('PATCH', '/api/v1/sla/policies/{slaPolicy}', 'session', [], ['version', 'firstResponseMinutes', 'resolutionMinutes', 'active']),
  e('GET', '/api/v1/sla/routes/{category}', 'session', []),
  e('PATCH', '/api/v1/sla/routes/{category}', 'session', [], ['version', 'groupId', 'active']),
  e('GET', '/api/v1/integrations', 'session', []),
  e('PATCH', '/api/v1/integrations/connections/{source}', 'session', [], ['status']),
  e('POST', '/api/v1/integrations/tests', 'session', [], ['sources']),
  e('POST', '/api/v1/integrations/tests/{source}', 'session', [], []),
  e('POST', '/api/v1/integrations/scim/{source}/sync', 'session', [], ['dryRun', 'users']),
  e('POST', '/api/v1/integrations/email/inbound', 'session', [], ['from', 'subject', 'text', 'messageId', 'inReplyTo', 'threadId']),
  e('GET', '/api/v1/integrations/chat/threads', 'session', ['source', 'user']),
  e('GET', '/api/v1/integrations/deliveries', 'session', ['status', 'channel', 'q', 'targetId']),
  e('POST', '/api/v1/integrations/deliveries/process', 'session', [], ['limit', 'maxAttempts']),
  e('POST', '/api/v1/integrations/deliveries/{uuid}/retry', 'session', [], []),
  e('GET', '/api/v1/integrations/jobs', 'session', ['source', 'state']),
  e('POST', '/api/v1/integrations/jobs', 'session', [], ['limit', 'source']),
  e('GET', '/api/v1/integrations/okta/jobs', 'session', ['state']),
  e('POST', '/api/v1/integrations/okta/jobs', 'session', [], ['operationKey', 'kind', 'payload', 'externalId', 'maxAttempts']),
  e('GET', '/api/v1/integrations/entra/jobs', 'session', ['state']),
  e('POST', '/api/v1/integrations/entra/jobs', 'session', [], ['operationKey', 'kind', 'payload', 'externalId', 'maxAttempts']),
  e('GET', '/api/v1/integrations/asset-sync/jobs', 'session', ['state']),
  e('POST', '/api/v1/integrations/asset-sync/jobs', 'session', [], ['operationKey', 'kind', 'payload', 'externalId', 'maxAttempts']),
  e('POST', '/api/v1/integrations/jobs/{uuid}/retry', 'session', [], ['payload']),
  e('POST', '/api/v1/integrations/okta/jobs/process', 'session', [], []),
  e('POST', '/api/v1/integrations/entra/jobs/process', 'session', [], []),
  e('POST', '/api/v1/integrations/asset-sync/jobs/process', 'session', [], []),
  e('POST', '/api/v1/integrations/jobs/process', 'session', [], ['limit', 'source']),
  e('GET', '/api/v1/integrations/ai/preferences', 'session', []),
  e('PATCH', '/api/v1/integrations/ai/preferences', 'session', [], ['enabled']),
  e('POST', '/api/v1/integrations/ai/search', 'session', [], ['query']),
  e('POST', '/api/v1/integrations/idp/assertions', 'session', [], ['subject', 'email', 'displayName', 'audience', 'nonce', 'redirectUri', 'ttlSeconds']),
]);

export function validateEntrypointDefinitions(
  entries: readonly Entrypoint[],
  exclusions: Partial<Record<EntrypointAuth, string>> = INPUT_AUDIT_EXCLUSIONS,
  labels: Partial<Record<EntrypointAuth, string>> = AUTH_LABELS,
): string[] {
  const problems: string[] = [];
  for (const entry of entries) {
    const key = `${entry.method} ${entry.path}`;
    if (isExcludedAuth(entry.auth)) {
      const reason = exclusions[entry.auth];
      if (typeof reason !== 'string' || reason.trim().length === 0) {
        problems.push(`${key}: exclusion reason is missing for ${entry.auth}`);
      }
      if (!labels[entry.auth]) problems.push(`${key}: auth label is missing for ${entry.auth}`);
      continue;
    }
    const audited = entry as AuditedEntrypoint;
    if (!Object.hasOwn(entry, 'query') || !Array.isArray(audited.query)) {
      problems.push(`${key}: query is missing`);
    }
    if (!Object.hasOwn(entry, 'body')
      || !(Array.isArray(audited.body) || audited.body === 'bytes')) {
      problems.push(`${key}: body is missing`);
    }
  }
  return problems;
}

const definitionProblems = validateEntrypointDefinitions(ENTRYPOINTS);
if (definitionProblems.length > 0) throw new Error(definitionProblems.join('\n'));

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
