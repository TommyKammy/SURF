import { committed, statement, type Context } from './store.js';

// Each audited action maps to the detail field(s) that hold free text entered
// by a person. Fixed choices (for example manager_unavailable and release
// reasons) are deliberately absent from this map.
const auditNoteFields: Readonly<Record<string, string | readonly string[]>> = Object.freeze({
  'catalog.decision': 'reason',
  'catalog.delegation.create': 'reason',
  'catalog.delegation.cancel': 'reason',
  'catalog.cancel': 'reason',
  'catalog.resubmit': 'reason',
  'catalog.route': 'reason',
  'governance.auditor.grant': 'reason',
  'governance.auditor.revoke': 'reason',
  'governance.review.snapshot': 'reason',
  'governance.review.decision': 'reason',
  'governance.review.cancel': 'reason',
  'article.draft.return': 'note',
  'ticket.merge': 'reason',
  'user.identity.update': 'reason',
  'change.create': 'reason',
  'change.edit': 'reason',
  'change.decision': 'reason',
  'change.backout': 'summary',
  'change.cancel': 'reason',
  'support.proposal.adopted': 'reason',
  'support.proposal.skipped': 'reason',
  'support.proposal.approved': 'reason',
  'support.proposal.executed': 'reason',
  'asset.lifecycle.lend': 'reason',
  'asset.lifecycle.return': 'reason',
  'asset.lifecycle.restock': 'reason',
  'asset.lifecycle.retire': 'reason',
  'equipment.reserve': 'reason',
  'equipment.ship': 'reason',
  'equipment.cancel': 'reason',
  'equipment.recover': 'reason',
  'equipment.receive': 'reason',
  'equipment.withdraw': 'reason',
  'inventory.apply': 'reason',
  'inventory.dismiss': 'reason',
  'inventory.confirm': ['note', 'priorNote'],
  'inventory.report': ['note', 'priorNote'],
  'inventory.verify': ['note', 'priorNote'],
  'inventory.refresh': ['note', 'priorNote'],
  'contract.work': 'reason',
  'work.job.create': 'summary',
  'work.job.approve': 'reason',
});

const fixedAuditValues: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'catalog.resubmit': ['manager_unavailable'],
});

// Older rows could retain user-entered strings outside the fixed choices.
// Each entry names the location of the free text in the stored detail.
// "changed" replaces the value with { changed: true } instead of deleting it.
type FreeRule = string | { readonly path: string; readonly as: 'changed' };

const changedRule = (path: string): FreeRule => ({ path, as: 'changed' });
const snapshotFreePaths = ['tag', 'location', 'product', 'serial', 'department'];
const previousAndCurrentRules = snapshotFreePaths.flatMap((field) => [
  `previous.${field}`, `current.${field}`,
]);

const auditFreeFields: Readonly<Record<string, readonly FreeRule[]>> = Object.freeze({
  'attachment.upload': ['filename'],
  'asset.create': ['assetTag', 'name', 'equipment.product', 'equipment.department'],
  'asset.update': [
    changedRule('changes.name'), changedRule('changes.serialNumber'),
    changedRule('changes.location'), changedRule('changes.notes'),
    changedRule('changes.os'), changedRule('changes.osVersion'),
    changedRule('changes.equipment'),
  ],
  'asset.lifecycle.lend': ['location'],
  'asset.lifecycle.return': ['location'],
  'asset.lifecycle.restock': ['location'],
  'asset.lifecycle.retire': ['location'],
  'equipment.reserve': ['previousLocation', 'location', 'previousDepartment'],
  'equipment.ship': ['previousLocation', 'location', 'previousDepartment'],
  'equipment.cancel': ['previousLocation', 'location', 'previousDepartment'],
  'equipment.recover': ['previousLocation', 'location', 'previousDepartment'],
  'equipment.receive': ['previousLocation', 'location', 'previousDepartment'],
  'equipment.withdraw': ['previousLocation', 'location', 'previousDepartment'],
  'inventory.confirm': previousAndCurrentRules,
  'inventory.report': previousAndCurrentRules,
  'inventory.verify': previousAndCurrentRules,
  'inventory.refresh': previousAndCurrentRules,
  'inventory.apply': [
    'before.tag', 'before.location', 'before.product', 'before.serial', 'before.department',
    'proposal.location',
  ],
  'inventory.dismiss': [
    'before.tag', 'before.location', 'before.product', 'before.serial', 'before.department',
    'proposal.location',
  ],
  'catalog.decision': ['step'],
  'catalog.resubmit': ['step'],
  'catalog.cancel': ['step'],
  'ticket.create': ['intake.application', 'intake.contact'],
  'label.create': ['name'],
  'user.create': ['after.name', 'after.email', 'after.job_title'],
  'user.update': [
    'before.name', 'before.email', 'before.job_title',
    'after.name', 'after.email', 'after.job_title',
  ],
  'profile.update': [
    'before.name', 'before.email', 'before.job_title',
    'after.name', 'after.email', 'after.job_title',
  ],
  'group.create': ['after.name'],
  'group.update': ['before.name', 'after.name'],
  'department.create': ['after.name'],
  'governance.review.create': ['title'],
  'license.create': ['name'],
  'license.assign': ['license'],
  'license.release': ['license'],
  'outage.create': ['title'],
  'reply_template.create': ['title'],
  'reply_template.update': ['title'],
  'reply_template.archive': ['title'],
  'schedule.create': ['name'],
  'integration.idp.assertion.issue': ['subject', 'audience', 'redirectUri'],
  'integration.job.create': ['operationKey', 'externalId'],
  'integration.scim.sync': ['summary'],
  'integration.email.ticket.create': ['externalMessageId'],
  'integration.email.reply': ['externalMessageId'],
  'user.first_admin': ['after.name', 'after.email', 'executor', 'approver'],
});

// A common safety net for actions that are not listed above (and for fields
// missed by an older row): values under these names are never returned.
// approver is absent because change.create and change.submit store a user ID there.
const privateAuditKeys = new Set([
  'filename', 'title', 'name', 'email', 'job_title', 'jobTitle',
  'displayName', 'display_name', 'label', 'location', 'product', 'contact',
  'assetTag', 'tag', 'license', 'subject', 'body', 'description', 'text',
  'message', 'notes', 'note', 'summary', 'comment', 'priorNote', 'application',
  'address', 'phone', 'executor', 'externalId', 'operationKey',
  'audience', 'redirectUri', 'serial', 'serialNumber', 'vendor', 'error',
  'previousError', 'query', 'q', 'ruleName',
]);

// These keys are identifiers needed as login evidence, not free text.
const allowedAuditKeys: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'user.identity.update': ['subject'],
});

const labelIdPattern = /^l-[0-9a-f]{24}$/;

export function reasonRecorded(note: string | null | undefined) {
  return typeof note === 'string' && note.trim() !== ''
    ? ",'reasonRecorded',json('true')"
    : '';
}

export function noteWrite(ctx: Context, event: string, now: string, note: string | null | undefined) {
  const text = typeof note === 'string' ? note.trim() : '';
  if (!text) return [];
  return [statement(ctx, `INSERT INTO operation_notes(event_id,note,created_at)
    SELECT ?,?,? WHERE ${committed}`, event, text, now, event)];
}

// Use operation_notes first and the reason already stored in operations.detail
// only when no note row exists.
export function noteReadSql(operationAlias: string, noteAlias: string, key: string) {
  return `coalesce(${noteAlias}.note, CASE WHEN json_valid(${operationAlias}.detail)
    AND json_type(${operationAlias}.detail, '$.${key}') = 'text'
    THEN json_extract(${operationAlias}.detail, '$.${key}') END)`;
}

function parseDetail(detail: unknown): Record<string, unknown> {
  let value = detail;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function isChangedMarker(value: unknown) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value as Record<string, unknown>);
  return keys.length === 1 && keys[0] === 'changed'
    && (value as Record<string, unknown>).changed === true;
}

function isScalarSafe(value: unknown) {
  return value === null || typeof value === 'boolean' || typeof value === 'number' ||
    (Array.isArray(value) && value.every((entry) => entry === null || typeof entry === 'boolean' || typeof entry === 'number'));
}

function pathParts(path: string) {
  return path.split('.');
}

function parentAt(root: Record<string, unknown>, parts: string[]) {
  let current: unknown = root;
  for (const part of parts.slice(0, -1)) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return null;
    current = (current as Record<string, unknown>)[part];
  }
  return current !== null && typeof current === 'object' && !Array.isArray(current)
    ? current as Record<string, unknown> : null;
}

function applyFreeRule(detail: Record<string, unknown>, rule: FreeRule, redacted: Set<string>) {
  const path = typeof rule === 'string' ? rule : rule.path;
  const parts = pathParts(path);
  const key = parts[parts.length - 1];
  if (!key) return;
  const parent = parentAt(detail, parts);
  if (!parent || !Object.hasOwn(parent, key)) return;
  if (typeof rule !== 'string' && rule.as === 'changed') {
    parent[key] = { changed: true };
  } else {
    delete parent[key];
  }
  redacted.add(key);
}

function scrubPrivate(value: unknown, action: string, redacted: Set<string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => scrubPrivate(entry, action, redacted));
  if (value === null || typeof value !== 'object') return value;
  const allowed = new Set(allowedAuditKeys[action] ?? []);
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (privateAuditKeys.has(key) && !allowed.has(key)) {
      if (isScalarSafe(entry) || isChangedMarker(entry)) {
        result[key] = entry;
      } else {
        redacted.add(key);
      }
      continue;
    }
    result[key] = scrubPrivate(entry, action, redacted);
  }
  return result;
}

function scrubLabelIds(action: string, detail: Record<string, unknown>, redacted: Set<string>) {
  if (action !== 'ticket.labels') return;
  for (const key of ['added', 'removed', 'created']) {
    if (!Object.hasOwn(detail, key)) continue;
    let value: unknown = detail[key];
    if (typeof value === 'string') {
      try { value = JSON.parse(value); } catch { /* removed below */ }
    }
    if (!Array.isArray(value)) {
      delete detail[key];
      redacted.add(key);
      continue;
    }
    const ids = value.filter((entry): entry is string =>
      typeof entry === 'string' && labelIdPattern.test(entry));
    if (ids.length !== value.length) redacted.add(key);
    detail[key] = ids;
  }
}

export function redactAudit(action: string, detail: unknown): Record<string, unknown> {
  let parsed = parseDetail(detail);
  const redacted = new Set<string>();

  const mapped = auditNoteFields[action];
  if (mapped) {
    const keys = Array.isArray(mapped) ? mapped : [mapped];
    const fixed = fixedAuditValues[action] ?? [];
    let recorded = false;
    for (const key of keys) {
      if (!Object.hasOwn(parsed, key)) continue;
      const value = parsed[key];
      if (typeof value === 'string' && fixed.includes(value)) continue;
      delete parsed[key];
      if (typeof value === 'string' && value.trim() !== '') recorded = true;
    }
    if (recorded) parsed.reasonRecorded = true;
  }

  scrubLabelIds(action, parsed, redacted);
  for (const rule of auditFreeFields[action] ?? []) {
    applyFreeRule(parsed, rule, redacted);
  }
  parsed = scrubPrivate(parsed, action, redacted) as Record<string, unknown>;

  if (redacted.size) {
    const existing = Array.isArray(parsed.redactedFields)
      ? parsed.redactedFields.filter((entry): entry is string => typeof entry === 'string') : [];
    parsed.redactedFields = [...new Set([...existing, ...redacted])];
  }
  return parsed;
}
