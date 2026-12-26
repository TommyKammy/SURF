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
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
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
    'policy-ocr',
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
    'decisions', 'complete', 'retention', 'restore', 'verify', 'external-returns', 'inbox', 'conflicts', 'schedule', 'result',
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
