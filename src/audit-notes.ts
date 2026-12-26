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

export function redactAudit(action: string, detail: unknown): Record<string, unknown> {
  const parsed = parseDetail(detail);
  const mapped = auditNoteFields[action];
  if (!mapped) return parsed;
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
  return parsed;
}
