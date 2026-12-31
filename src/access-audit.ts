/**
 * Pure description of a rejected HTTP operation for access_events.
 *
 * Only fixed route words and validated identifiers are returned. Raw URL
 * segments, query strings and request bodies never enter the result.
 */

export interface AccessDescription {
  action: string;
  operation: string;
  targetId: string | null;
  targetTable: string | null;
}

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const UUID_SHAPE = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const DIRECTORY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ITEM_ID = /^[a-z][a-z-]{1,39}$/;
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const NUMERIC = /^\d+$/;

/**
 * Every fixed path word used by the route table lives here.
 * `categories` and `sources` are constrained URL parameter values.
 * `readOnlyPosts` lists POST routes that only read content.
 */
export const ACCESS_ROUTE_WORDS = Object.freeze({
  actions: Object.freeze([
    'company', 'tickets', 'requests', 'external', 'scim', 'local', 'auth', 'case-viewers',
    'request-drafts', 'incident-proposals', 'asset-review', 'directory-sync', 'policies', 'reports',
    'assist', 'me', 'incident-options', 'assignment-options', 'home', 'catalog', 'workflows', 'audit',
    'teams-cases', 'channel-replies', 'articles', 'users', 'groups', 'departments', 'integrations',
    'governance', 'restore-reports', 'changes', 'assets', 'desk', 'notification-preferences',
    'notification-destinations', 'deliveries', 'support-proposals', 'work-jobs', 'catalog-designer',
    'inbox', 'approval-delegations', 'delegations', 'automation', 'reply-templates',
    'fulfillment-templates', 'licenses', 'outages', 'schedules', 'absences', 'oncall', 'sla',
    'policy-ocr', 'scheduled', 'health', 'monitoring', 'retention',
  ]),
  words: Object.freeze([
    'revision', 'views', 'copilot', 'assist', 'policy-question', 'knowledge', 'outcome', 'dialog',
    'feedback', 'accept', 'replies', 'lifecycle', 'equipment', 'device-work', 'contract-work',
    'read-review', 'route', 'decision', 'resubmit', 'cancel', 'attachments', 'handover', 'related',
    'resolution', 'labels', 'merge-records', 'merge', 'article-draft', 'options', 'search', 'impact',
    'corrections', 'reviews', 'links', 'clauses', 'original', 'auto-reply', 'reply-evaluation',
    'reply-review', 'review-stop', 'wrong-route', 'scope', 'mode', 'providers', 'external',
    'auto-reply-trial', 'escalation', 'profile', 'language', 'notification-preferences', 'metrics',
    'recent', 'today', 'portal', 'discard', 'review', 'submit', 'reject', 'mine', 'check', 'export', 'open',
    'close', 'import', 'propose', 'decide', 'collect', 'download', 'inspect', 'survey', 'login', 'accounts',
    'logout', 'sso', 'status', 'start', 'callback', 'v2', 'Users', 'Groups', 'ResourceTypes', 'Schemas',
    'ServiceProviderConfig', 'summary', 'incidents', 'requests', 'catalog-items', 'request-drafts',
    'incident-proposals', 'entra', 'gaps', 'reply-effect', 'reply-quality', 'monitor', 'improvement',
    'shadow', 'assist-quality', 'monthly', 'retry', 'scan', 'recipients', 'auditors', 'revoke', 'snapshot',
    'decisions', 'complete', 'retention', 'restore', 'verify', 'external-returns', 'external-stops', 'inbox', 'conflicts', 'schedule', 'result',
    'backout', 'audit', 'impacts', 'contracts', 'relations', 'assign', 'assignment', 'tickets', 'unlink',
    'suggest', 'renewals', 'preview', 'queues', 'article-drafts', 'article-reviews', 'reviewers',
    'articles', 'versions', 'notification-destinations', 'deliveries', 'process', 'events', 'attempts',
    'support-proposals', 'adopt', 'skip', 'approve', 'execute', 'work-jobs', 'catalog-designer', 'draft',
    'validate', 'publish', 'revisions', 'diff', 'read', 'delegations', 'automation', 'draflow', 'save',
    'pause', 'reply-templates', 'stale', 'insert', 'fulfillment-templates', 'licenses', 'seats', 'release',
    'outages', 'updates', 'report', 'schedules', 'run', 'absences', 'oncall', 'sla', 'alerts', 'settings',
    'policies', 'routes', 'integrations', 'connections', 'tests', 'scim', 'sync', 'email', 'inbound',
    'chat', 'threads', 'jobs', 'okta', 'asset-sync', 'ai', 'preferences', 'idp', 'assertions', 'exchange',
    'session', 'slack', 'teams', 'teams-cases', 'assets', 'changes', 'channel-replies', 'case-viewers',
    'asset-review', 'directory-sync', 'workflows', 'home', 'me', 'catalog', 'local', 'auth', 'identity',
    'sla-alerts', 'monthly-report',
  ]),
  categories: Object.freeze(['account', 'device', 'network', 'software', 'other']),
  sources: Object.freeze([
    'idp-oidc', 'scim-okta', 'scim-entra', 'email', 'slack', 'teams', 'okta', 'entra',
    'asset-sync', 'ai-kb',
  ]),
  readOnlyPosts: Object.freeze([
    Object.freeze(['tickets', ':uuid', 'attachments', ':uuid', 'download']),
    Object.freeze(['requests', ':uuid', 'attachments', ':uuid', 'download']),
    Object.freeze(['assets', 'import', 'preview']),
    Object.freeze(['catalog-designer', ':itemId', 'preview']),
    Object.freeze(['catalog-designer', ':itemId', 'validate']),
    Object.freeze(['assist', 'auto-reply-trial']),
    Object.freeze(['integrations', 'ai', 'search']),
  ]),
});

/** ID column of each table whose identifiers are kept only when the row exists. */
const TARGET_COLUMNS: Readonly<Record<string, string>> = {
  users: 'id', support_groups: 'id', departments: 'id', catalog_items: 'item_id',
  ticket_support_proposals: 'id', delivery_events: 'id',
};

/** SQL condition for keeping a target. `id` is the placeholder bound to its value. */
export function targetExists(table: string | null, id: string) {
  if (table === null) return '1';
  const column = TARGET_COLUMNS[table];
  return column ? `EXISTS (SELECT 1 FROM ${table} WHERE ${column} = ${id})` : '0';
}

const ACTION_SET = new Set<string>(ACCESS_ROUTE_WORDS.actions);
const FIXED_WORD_SET = new Set<string>([
  ...ACCESS_ROUTE_WORDS.actions,
  ...ACCESS_ROUTE_WORDS.words,
  ...ACCESS_ROUTE_WORDS.categories,
  ...ACCESS_ROUTE_WORDS.sources,
]);
const INTEGRATION_SOURCES = new Set<string>(ACCESS_ROUTE_WORDS.sources);

function methodKind(method: unknown) {
  if (typeof method !== 'string') return 'other';
  switch (method.toUpperCase()) {
    case 'GET':
    case 'HEAD':
      return 'read';
    case 'PATCH':
    case 'PUT':
      return 'update';
    case 'DELETE':
      return 'delete';
    case 'POST':
      return 'submit';
    default:
      return 'other';
  }
}

function readOnlyPost(parts: readonly string[]) {
  return ACCESS_ROUTE_WORDS.readOnlyPosts.some((pattern) => {
    if (pattern.length !== parts.length) return false;
    return pattern.every((token, index) => {
      const value = parts[index]!;
      if (token === ':uuid') return UUID.test(value);
      if (token === ':itemId') return ITEM_ID.test(value);
      return token === value;
    });
  });
}

function integrationParameter(action: string, rest: readonly string[], index: number) {
  if (action !== 'integrations') return false;
  const value = rest[index];
  if (!value || !INTEGRATION_SOURCES.has(value)) return false;
  if (index === 0) {
    if (rest.length === 2 && rest[1] === 'events') return true;
    if ((rest[1] === 'jobs') && (rest.length === 2 ||
      (rest.length === 3 && rest[2] === 'process'))) return true;
  }
  if (index === 1) {
    if (rest[0] === 'connections' || rest[0] === 'tests') return rest.length === 2;
    if (rest[0] === 'scim' && rest[2] === 'sync') return rest.length === 3;
  }
  return false;
}

function tableCandidate(action: string, rest: readonly string[], index: number) {
  const value = rest[index];
  if (action === 'users' && index === 0 && DIRECTORY_ID.test(value ?? '')) return 'users';
  if (action === 'groups' && index === 0 && DIRECTORY_ID.test(value ?? '')) return 'support_groups';
  if (action === 'departments' && index === 0 && DIRECTORY_ID.test(value ?? '')) return 'departments';
  if (action === 'oncall' && index === 0 && DIRECTORY_ID.test(value ?? '')) return 'support_groups';
  if (action === 'catalog' && index === 0 && ITEM_ID.test(value ?? '')) return 'catalog_items';
  if (action === 'catalog-designer' && index === 0 && value !== 'options' && ITEM_ID.test(value ?? '')) return 'catalog_items';
  if (action === 'fulfillment-templates' && index === 0 && ITEM_ID.test(value ?? '')) return 'catalog_items';
  if (action === 'external' && rest[0] === 'catalog-items' && index === 1 && ITEM_ID.test(value ?? '')) {
    return 'catalog_items';
  }
  if (action === 'governance' && rest[0] === 'auditors' && index === 1 && DIRECTORY_ID.test(value ?? '')) {
    return 'users';
  }
  if (action === 'reports' && rest[0] === 'monthly' && rest[1] === 'recipients'
    && index === 2 && DIRECTORY_ID.test(value ?? '')) {
    return 'users';
  }
  if (action === 'support-proposals' && index === 0 && SAFE_ID.test(value ?? '')) {
    return 'ticket_support_proposals';
  }
  if (action === 'deliveries' && rest[0] === 'events' && index === 1 && SAFE_ID.test(value ?? '')) {
    return 'delivery_events';
  }
  return null;
}

function build(
  action: string,
  kind: string,
  words: readonly string[],
  unknown: boolean,
  targetId: string | null,
  targetTable: string | null,
): AccessDescription {
  let operation: string;
  if (unknown) {
    const word = words.length ? words[words.length - 1] : null;
    operation = `${kind}${word ? '.' + word : ''}.unknown`;
  } else {
    operation = `${kind}${words.slice(-2).map((word) => '.' + word).join('')}`;
  }
  return {
    action,
    operation: operation.slice(0, 80),
    targetId: targetId && targetId.length <= 80 ? targetId : null,
    targetTable: targetId && targetId.length <= 80 ? targetTable : null,
  };
}

export function describeAccess(method: unknown, pathname: unknown): AccessDescription {
  const kind = methodKind(method);
  if (typeof pathname !== 'string' || pathname.length === 0 || pathname.length > 2048) {
    return build('unknown', kind, [], true, null, null);
  }

  if (pathname === '/company' || pathname.startsWith('/company/')) {
    return build('company', kind, [], !/^\/company\/[^/]+$/.test(pathname), null, null);
  }

  const prefix = '/api/v1/';
  if (!pathname.startsWith(prefix)) {
    return build('unknown', kind, [], true, null, null);
  }
  const raw = pathname.slice(prefix.length);
  if (raw === '') {
    const postKind = kind === 'submit' ? 'create' : kind;
    return build('unknown', postKind, [], true, null, null);
  }
  const parts = raw.split('/');
  const first = parts[0] ?? '';
  const action = ACTION_SET.has(first) ? first : 'unknown';
  let unknown = action === 'unknown' || first === '';
  if (action === 'unknown') {
    return build('unknown', kind, [], true, null, null);
  }

  const rest = parts.slice(1);
  const words: string[] = [];
  let targetId: string | null = null;
  let targetTable: string | null = null;

  for (let index = 0; index < rest.length; index += 1) {
    const part = rest[index]!;
    if (part === '') {
      unknown = true;
      continue;
    }
    if (UUID.test(part)) {
      if (!targetId) {
        targetId = part;
        targetTable = null;
      }
      continue;
    }
    if (UUID_SHAPE.test(part) || NUMERIC.test(part)) {
      // ID-shaped values are not operation words and do not become targets.
      continue;
    }
    if (action === 'sla' && rest[0] === 'routes' && index === 1 && FIXED_WORD_SET.has(part)) {
      continue;
    }
    if (integrationParameter(action, rest, index)) {
      continue;
    }
    // An identifier may equal a fixed word, so its position is checked first.
    const table = targetId ? null : tableCandidate(action, rest, index);
    if (table) {
      targetId = part;
      targetTable = table;
    } else if (FIXED_WORD_SET.has(part)) {
      words.push(part);
    } else {
      unknown = true;
    }
  }

  let finalKind = kind;
  if (kind === 'submit') {
    const fullParts = parts.filter((part, index) => !(index === 0 && part === ''));
    if (readOnlyPost(fullParts)) finalKind = 'read';
    else if (parts.length === 1) finalKind = 'create';
  }
  return build(action, finalKind, words, unknown, targetId, targetTable);
}

/** Fixed request field to target kind mapping. `uuid` keeps any valid UUID.
 * Other values name a fixed table whose row must exist in the same INSERT. */
export const REQUEST_TARGET_FIELDS: Readonly<Record<string, string>> = Object.freeze({
  // users
  userId: 'users', user_id: 'users', userIds: 'users', user_ids: 'users',
  assignedUserId: 'users', businessOwnerId: 'users', ownerId: 'users',
  approverId: 'users', approver_id: 'users', reviewerId: 'users', reviewer: 'users',
  delegateId: 'users', delegate_id: 'users', assigneeId: 'users', assignee_id: 'users',
  assignee: 'users', standInId: 'users', memberIds: 'users', member_ids: 'users',
  members: 'users', add_member_ids: 'users', remove_member_ids: 'users',
  manager: 'users', managerId: 'users', manager_id: 'users',
  successorId: 'users', successor_id: 'users', supervisorId: 'users', supervisor_id: 'users',
  head: 'users', headId: 'users', head_user_id: 'users',
  requesterId: 'users', requester_id: 'users', onBehalfOf: 'users',
  holder: 'users', owner: 'users', user: 'users',
  // support_groups
  groupId: 'support_groups', group_id: 'support_groups',
  groupIds: 'support_groups', group_ids: 'support_groups', group: 'support_groups',
  fulfillmentGroupId: 'support_groups', fulfillment_group_id: 'support_groups',
  defaultGroupId: 'support_groups', escalationGroupId: 'support_groups',
  // departments
  department_id: 'departments', parent: 'departments', parentId: 'departments',
  parent_id: 'departments', scope: 'departments_or_support_groups',
  // catalog_items
  itemId: 'catalog_items', item_id: 'catalog_items', item: 'catalog_items',
  // ticket_labels
  labelIds: 'ticket_labels', addLabelIds: 'ticket_labels', label: 'ticket_labels',
  // UUID-only targets
  ticketId: 'uuid', sourceTicketId: 'uuid', replyId: 'uuid', linkId: 'uuid',
  assistId: 'uuid', articleId: 'uuid', article: 'uuid', templateId: 'uuid',
  asset: 'uuid', assetId: 'uuid', assetIds: 'uuid', campaign: 'uuid',
  approvalId: 'uuid', conflictIds: 'uuid', policyRunId: 'uuid', suggestionId: 'uuid',
  reviewId: 'uuid', reportId: 'uuid', report_id: 'uuid', subjectId: 'uuid',
  subject_id: 'uuid', targetId: 'uuid', target: 'uuid', id: 'uuid',
  excludeId: 'uuid', focus: 'uuid', caseId: 'uuid', previousId: 'uuid',
});

/** Containers whose keys are chosen by the user or are fixed non-ID payloads. */
const SKIPPED_CONTAINERS = new Set([
  'answers', 'payload', 'definition', 'mapping', 'fields', 'users', 'items',
  'preferences', 'equipment', 'newLabels', 'canvas',
]);
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_TARGET_DEPTH = 8;
// More than any accepted body can name (48 KiB of UUIDs); bounds one audit row.
const MAX_TARGETS = 2000;
const SAFE_TABLE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const PARSED_REQUEST_BODIES = new WeakMap<Request, unknown>();

/** Remember a successfully parsed jsonInput body without copying the Request. */
export function rememberParsedRequestBody(request: Request, value: unknown) {
  PARSED_REQUEST_BODIES.set(request, value);
}

/** Return a previously parsed body, if the request body was consumed once. */
export function recallParsedRequestBody(request: Request): unknown {
  return PARSED_REQUEST_BODIES.get(request);
}

export interface AuditTarget {
  field: string;
  id: string;
  kind?: 'users' | 'support_groups' | 'uuid';
}

interface CollectedTarget {
  field: string;
  id: string;
  kind: string;
}

interface TargetCollector {
  items: CollectedTarget[];
  seen: Set<string>;
  uuidOnly: boolean;
}

function collectTarget(collector: TargetCollector, field: string, value: unknown, kind: string) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) return;
  let resolved = kind;
  if (collector.uuidOnly) {
    if (!UUID.test(value)) return;
    resolved = 'uuid';
  } else if (resolved === 'uuid') {
    if (!UUID.test(value)) return;
  } else if (!SAFE_TABLE_ID.test(value)) {
    return;
  }
  const key = `${field}\u0000${value}`;
  if (collector.seen.has(key) || collector.items.length >= MAX_TARGETS) return;
  collector.seen.add(key);
  collector.items.push({ field, id: value, kind: resolved });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collectJsonTargets(value: unknown, collector: TargetCollector, depth = 0) {
  if (depth > MAX_TARGET_DEPTH || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry !== null && typeof entry === 'object') collectJsonTargets(entry, collector, depth + 1);
    }
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (BLOCKED_KEYS.has(key) || SKIPPED_CONTAINERS.has(key)) continue;
    const child = record[key];
    const kind = Object.hasOwn(REQUEST_TARGET_FIELDS, key) ? REQUEST_TARGET_FIELDS[key]! : null;
    if (kind) {
      if (typeof child === 'string') {
        collectTarget(collector, key, child, kind);
      } else if (Array.isArray(child)) {
        for (const entry of child) {
          if (typeof entry === 'string') collectTarget(collector, key, entry, kind);
          else if (entry !== null && typeof entry === 'object') {
            collectJsonTargets(entry, collector, depth + 1);
          }
        }
      } else if (child !== null && typeof child === 'object') {
        collectJsonTargets(child, collector, depth + 1);
      }
    } else if (child !== null && typeof child === 'object') {
      collectJsonTargets(child, collector, depth + 1);
    }
  }
}

const SCIM_MEMBER_FILTER = /^members\[\s*value\s+eq\s+"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"\s*\]$/;

function collectScimMembers(value: unknown, collector: TargetCollector, field: string, depth: number) {
  if (depth > MAX_TARGET_DEPTH) return;
  if (typeof value === 'string') {
    collectTarget(collector, field, value, 'uuid');
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectScimMembers(entry, collector, field, depth + 1);
    return;
  }
  if (!isPlainObject(value)) return;
  if (typeof value.value === 'string') {
    collectTarget(collector, field, value.value, 'uuid');
    return;
  }
  if (Object.hasOwn(value, 'members')) {
    collectScimMembers(value.members, collector, field, depth + 1);
  }
}

function collectScimManager(value: unknown, collector: TargetCollector, depth: number) {
  if (depth > MAX_TARGET_DEPTH) return;
  if (typeof value === 'string') {
    collectTarget(collector, 'manager', value, 'uuid');
    return;
  }
  if (isPlainObject(value) && typeof value.value === 'string') {
    collectTarget(collector, 'manager', value.value, 'uuid');
  }
}

function scimPathField(path: string): { field: string; filterId?: string } | null {
  const trimmed = path.trim();
  const filter = SCIM_MEMBER_FILTER.exec(trimmed);
  if (filter) return { field: 'members', filterId: filter[1]! };
  const lower = trimmed.toLowerCase();
  if (lower === 'members') return { field: 'members' };
  if (lower === 'groups') return { field: 'group' };
  if (lower === 'manager' || lower === 'manager.value'
    || lower.endsWith('.manager') || lower.endsWith('.manager.value')
    || lower.endsWith(':manager') || lower.endsWith(':manager.value')) {
    return { field: 'manager' };
  }
  return null;
}

function collectScimPatchValue(value: unknown, collector: TargetCollector, depth: number,
  hint: string | null) {
  if (depth > MAX_TARGET_DEPTH || value === null || typeof value !== 'object') return;
  if (hint === 'members' || hint === 'group') {
    collectScimMembers(value, collector, hint, depth);
    return;
  }
  if (hint === 'manager') {
    collectScimManager(value, collector, depth);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (isPlainObject(entry) && typeof entry.value === 'string') {
        collectTarget(collector, 'members', entry.value, 'uuid');
      } else {
        collectScimPatchValue(entry, collector, depth + 1, null);
      }
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    if (BLOCKED_KEYS.has(key)) continue;
    const lower = key.toLowerCase();
    const child = value[key];
    if (lower === 'members') collectScimMembers(child, collector, 'members', depth + 1);
    else if (lower === 'groups') collectScimMembers(child, collector, 'group', depth + 1);
    else if (lower === 'manager') collectScimManager(child, collector, depth + 1);
    else if (lower === 'value' && typeof child === 'string') {
      collectTarget(collector, 'members', child, 'uuid');
    } else if (lower === 'operations') collectScimOperations(child, collector, depth + 1);
    else if (child !== null && typeof child === 'object') {
      collectScimPatchValue(child, collector, depth + 1, null);
    }
  }
}

function collectScimOperations(value: unknown, collector: TargetCollector, depth: number) {
  if (depth > MAX_TARGET_DEPTH || !Array.isArray(value)) return;
  for (const raw of value) {
    if (!isPlainObject(raw)) continue;
    const path = typeof raw.path === 'string' ? scimPathField(raw.path) : null;
    if (path?.filterId) {
      collectTarget(collector, path.field, path.filterId, 'uuid');
    }
    const hasValue = Object.hasOwn(raw, 'value');
    if (hasValue) {
      collectScimPatchValue(raw.value, collector, depth + 1, path?.field ?? null);
    }
    if (Object.hasOwn(raw, 'members')) {
      collectScimMembers(raw.members, collector, 'members', depth + 1);
    }
    if (Object.hasOwn(raw, 'manager')) {
      collectScimManager(raw.manager, collector, depth + 1);
    }
  }
}

function collectScimTargets(value: unknown, collector: TargetCollector, depth = 0) {
  if (depth > MAX_TARGET_DEPTH || !isPlainObject(value)) return;
  for (const key of Object.keys(value)) {
    if (BLOCKED_KEYS.has(key)) continue;
    const lower = key.toLowerCase();
    const child = value[key];
    if (lower === 'members') collectScimMembers(child, collector, 'members', depth + 1);
    else if (lower === 'groups') collectScimMembers(child, collector, 'group', depth + 1);
    else if (lower === 'manager') collectScimManager(child, collector, depth + 1);
    else if (lower === 'operations') collectScimOperations(child, collector, depth + 1);
    else if (lower.startsWith('urn:') && lower.includes('enterprise')) {
      collectScimTargets(child, collector, depth + 1);
    }
  }
}

function collectPathTargets(pathname: string, collector: TargetCollector) {
  const parts = pathname.split('/');
  let seenUuid = false;
  for (const part of parts) {
    if (!UUID.test(part)) continue;
    if (!seenUuid) {
      seenUuid = true;
      continue;
    }
    collectTarget(collector, 'path', part, 'uuid');
  }
}

function collectQueryTargets(url: URL, collector: TargetCollector) {
  for (const [key, raw] of url.searchParams) {
    if (!Object.hasOwn(REQUEST_TARGET_FIELDS, key)) continue;
    const kind = REQUEST_TARGET_FIELDS[key]!;
    if (key === 'assetIds' || key === 'label') {
      for (const part of raw.split(',')) collectTarget(collector, key, part.trim(), kind);
    } else {
      collectTarget(collector, key, raw, kind);
    }
  }
}

async function readBoundedJsonBody(request: Request, byteLimit: number, allowScim: boolean) {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (mediaType !== 'application/json' && !(allowScim && mediaType === 'application/scim+json')) return null;
  if (request.bodyUsed) return null;
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    const stream = request.body;
    if (!stream) return null;
    reader = stream.getReader();
  } catch {
    return null;
  }
  const deadline = Date.now() + 1800;
  const chunks: Uint8Array[] = [];
  let total = 0;
  let abandoned = false;
  try {
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        abandoned = true;
        break;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), remaining);
      });
      const result = await Promise.race([
        reader.read().then((read) => ({ kind: 'read' as const, read }),
          () => ({ kind: 'error' as const })),
        timeout.then(() => ({ kind: 'timeout' as const })),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      if (result.kind !== 'read') {
        abandoned = true;
        break;
      }
      if (result.read.done) break;
      const value = result.read.value;
      if (!value) continue;
      total += value.byteLength;
      if (total > byteLimit) {
        abandoned = true;
        break;
      }
      chunks.push(value);
    }
  } catch {
    abandoned = true;
  } finally {
    if (abandoned) reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* cancelled or pending read */ }
  }
  if (abandoned) return null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function requestBodyValue(request: Request, scim: boolean, authenticated: boolean) {
  if (PARSED_REQUEST_BODIES.has(request)) return PARSED_REQUEST_BODIES.get(request);
  const byteLimit = authenticated ? 8 * 1024 * 1024 : 48 * 1024;
  return readBoundedJsonBody(request, byteLimit, scim);
}

export interface RecordRejectedAccessInput {
  db: D1DatabaseSession;
  correlation: string;
  actorId: string | null;
  action: string;
  operation: string;
  request: Request;
  reasonCode: string;
  targetId: string | null;
  targetTable?: string | null;
  uuidOnly?: boolean;
  scim?: boolean;
  authenticated?: boolean;
  rateLimit?: { invalidCode: string; limitCode: string };
  targets?: readonly AuditTarget[];
}

const REQUEST_TARGET_PREDICATE = `CASE json_extract(candidate,'$.kind')
  WHEN 'uuid' THEN 1
  WHEN 'departments_or_support_groups' THEN EXISTS (
    SELECT 1 FROM departments WHERE id = json_extract(candidate,'$.id'))
    OR EXISTS (SELECT 1 FROM support_groups WHERE id = json_extract(candidate,'$.id'))
  WHEN 'users' THEN EXISTS (SELECT 1 FROM users WHERE id = json_extract(candidate,'$.id'))
  WHEN 'support_groups' THEN EXISTS (SELECT 1 FROM support_groups WHERE id = json_extract(candidate,'$.id'))
  WHEN 'departments' THEN EXISTS (SELECT 1 FROM departments WHERE id = json_extract(candidate,'$.id'))
  WHEN 'catalog_items' THEN EXISTS (SELECT 1 FROM catalog_items WHERE item_id = json_extract(candidate,'$.id'))
  WHEN 'ticket_labels' THEN EXISTS (SELECT 1 FROM ticket_labels WHERE id = json_extract(candidate,'$.id'))
  ELSE 0 END = 1`;

function requestTargetsExpression(placeholder: string) {
  return `(SELECT CASE WHEN count(*) = 0 THEN NULL ELSE
      json_group_array(json_object('field', field, 'id', id) ORDER BY ord) END
    FROM (
      SELECT j.value AS candidate,
        json_extract(j.value,'$.field') AS field,
        json_extract(j.value,'$.id') AS id,
        j.key AS ord
      FROM json_each(${placeholder}) AS j
    ) filtered
    WHERE ${REQUEST_TARGET_PREDICATE})`;
}

export async function recordRejectedAccess(input: RecordRejectedAccessInput): Promise<{ limited: boolean }> {
  const collector: TargetCollector = { items: [], seen: new Set(), uuidOnly: Boolean(input.uuidOnly) };
  // Server-determined targets come first, so request content cannot displace them.
  for (const target of input.targets ?? []) {
    if (typeof target.field !== 'string' || typeof target.id !== 'string') continue;
    if (!SAFE_TABLE_ID.test(target.field)) continue;
    if (target.id.length === 0 || target.id.length > 80 || !SAFE_TABLE_ID.test(target.id)) continue;
    const kind = target.kind ?? 'users';
    if (kind !== 'users' && kind !== 'support_groups' && kind !== 'uuid') continue;
    const key = `${target.field}\u0000${target.id}`;
    if (collector.seen.has(key) || collector.items.length >= MAX_TARGETS) continue;
    collector.seen.add(key);
    collector.items.push({ field: target.field, id: target.id, kind });
  }
  try {
    const url = new URL(input.request.url);
    collectPathTargets(url.pathname, collector);
    collectQueryTargets(url, collector);
    const scim = Boolean(input.scim) || url.pathname.startsWith('/api/v1/scim/v2');
    const body = await requestBodyValue(input.request, scim, input.authenticated === true);
    if (body !== null && body !== undefined) {
      if (scim) collectScimTargets(body, collector);
      else collectJsonTargets(body, collector);
    }
  } catch {
    // Request-derived targets are optional; server-determined targets remain.
  }
  const candidates = collector.items;

  let primaryId = input.targetId;
  let primaryTable = input.targetTable ?? null;
  if (input.uuidOnly) {
    if (!primaryId || !UUID.test(primaryId)) primaryId = null;
    primaryTable = null;
  }

  const write = async (targets: CollectedTarget[]) => {
    const params: unknown[] = [];
    const add = (value: unknown) => `?${params.push(value)}`;
    const correlation = add(input.correlation);
    const actor = add(input.actorId);
    const action = add(input.action);
    const operation = add(input.operation);
    let primaryExpr: string;
    if (primaryId === null) {
      primaryExpr = 'NULL';
    } else {
      const target = add(primaryId);
      primaryExpr = primaryTable === null
        ? target
        : `CASE WHEN ${targetExists(primaryTable, target)} THEN ${target} END`;
    }
    const candidateParam = add(JSON.stringify(targets));
    const requestTargets = requestTargetsExpression(candidateParam);

    if (!input.rateLimit) {
      const reason = add(input.reasonCode);
      const occurred = add(new Date().toISOString());
      await input.db.prepare(`INSERT INTO access_events
        (correlation_id,actor_id,action,operation,target_id,request_targets,reason_code,occurred_at)
        SELECT ${correlation},${actor},${action},${operation},${primaryExpr},${requestTargets},${reason},${occurred}`)
        .bind(...params).run();
      return { limited: false };
    }

    const { invalidCode, limitCode } = input.rateLimit;
    const invalid = add(invalidCode);
    const limit = add(limitCode);
    const result = await input.db.prepare(`INSERT INTO access_events
      (correlation_id,actor_id,action,operation,target_id,request_targets,reason_code,occurred_at)
      SELECT ${correlation},${actor},${action},${operation},${primaryExpr},${requestTargets},
        CASE WHEN n < 10 THEN ${invalid} ELSE ${limit} END,
        strftime('%Y-%m-%dT%H:%M:%fZ','now')
      FROM (SELECT count(*) AS n FROM access_events
        WHERE action = ${action}
          AND reason_code IN (${invalid},${limit})
          AND occurred_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-60 seconds'))
      WHERE n <= 10
      RETURNING reason_code`).bind(...params).first<{ reason_code: string }>();
    return { limited: result?.reason_code !== invalidCode };
  };
  try {
    if (!candidates.length) return await write([]);
    // Targets are additional evidence: never lose the rejection itself with them.
    try { return await write(candidates); } catch { return await write([]); }
  } catch (error) {
    // Without a stored receipt the credential limit cannot be applied.
    if (input.rateLimit) throw error;
    console.error(JSON.stringify({ correlation: input.correlation, code: 'AUDIT_WRITE_FAILED' }));
    return { limited: false };
  }
}
