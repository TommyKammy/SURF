// Phase 4.6: shared contract only. No route, DB access or credential issuance.
// Callers must supply verified server-side grants and fresh business ACL results.
import { HttpError, invalid, uuid } from './http.js';
import { incidentStates } from './incident-workflow.js';
import { externalPurposes, isExternalPurpose, type ExternalPurpose } from './external-purposes.js';

export { externalPurposes };

export const externalOperations = [
  ['GET', 'incidents', 'incident.read'],
  ['GET', 'incidents/{id}', 'incident.read'],
  ['GET', 'requests', 'request.read'],
  ['GET', 'requests/{id}', 'request.read'],
  ['POST', 'incident-proposals', 'proposal.create'],
  ['GET', 'incident-proposals/{id}', 'proposal.read'],
  ['GET', 'incident-proposals', 'proposal.read'],
  ['GET', 'catalog-items/{id}', 'catalog.read'],
  ['POST', 'request-drafts', 'draft.create'],
  ['GET', 'request-drafts/{id}', 'draft.read'],
  ['GET', 'request-drafts', 'draft.read'],
] as const;
export type Scope = typeof externalOperations[number][2];
export type Kind = 'incident' | 'request';

export const proposalStates = ['pending','rejected','expired','created'] as const;
export const draftStates = ['draft','submitted','discarded','expired'] as const;
const decisions = ['returned','approved','rejected','cancelled'] as const;
export const requestStates = ['routing','awaiting_approval',...decisions] as const;
function identifier(id: unknown) {
  return typeof id === 'string' && /^[a-z][a-z0-9-]{1,31}$/.test(id);
}
const reference = /^[A-Za-z0-9_-]{1,128}$/;

function instant(value: string) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function externalReference(value: unknown) {
  if (typeof value !== 'string' || !reference.test(value)) return invalid('外部参照IDを確認してください。');
  return value;
}

// Operation IDs belong to the client. References survive key rotation and
// are unique across both ingress operations for the same company and source.
export function ingressKeys(company: string, client: string, source: string, operationId: string, externalRef: unknown) {
  if (![company, client, source].every(identifier)
      || typeof operationId !== 'string' || !uuid.test(operationId)) return invalid('連携主体または操作IDを確認してください。');
  return {
    operation: [company, client, operationId],
    reference: [company, source, externalReference(externalRef)],
  } as const;
}

type Receipt = { id: string; hash: string };

// Resolve both uniqueness constraints using the committed rows in the same
// transaction. A retried operation must still point to its original reference.
export function ingressDecision(hash: string, operation: Receipt | null, reference: Receipt | null) {
  if (!operation && !reference) return { result: 'new' } as const;
  if (!reference || reference.hash !== hash || (operation && (operation.hash !== hash || operation.id !== reference.id))) {
    return { result: 'conflict' } as const;
  }
  return { result: 'replay', id:reference.id } as const;
}

export function caseQuery(kind: Kind, params: URLSearchParams, referencesEnabled = false) {
  if (kind !== 'incident' && kind !== 'request') return invalid('照会対象を確認してください。');
  const allowed = ['limit','cursor','status','updatedFrom','updatedBefore','externalRef'];
  const values = new Map<string,string>();
  for (const [key,value] of params) {
    if (!allowed.includes(key) || values.has(key) || !value) return invalid('照会条件を確認してください。');
    values.set(key,value);
  }
  const limit = values.get('limit') ?? '10';
  const cursor = values.get('cursor');
  const status = values.get('status');
  const updatedFrom = values.get('updatedFrom');
  const updatedBefore = values.get('updatedBefore');
  const ref = values.get('externalRef');
  const statuses: readonly string[] = kind === 'incident' ? incidentStates : requestStates;
  if (!/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit) || (status && !statuses.includes(status))
      || (cursor && !/^[A-Za-z0-9_-]{1,2048}$/.test(cursor))
      || (updatedFrom && !instant(updatedFrom)) || (updatedBefore && !instant(updatedBefore))
      || (updatedFrom && updatedBefore && updatedFrom >= updatedBefore)) return invalid('照会条件を確認してください。');
  if (ref && !referencesEnabled) throw new HttpError(400,'FILTER_UNAVAILABLE','外部参照は利用できません。');
  return { limit:Number(limit), cursor, status, updatedFrom, updatedBefore, externalRef:ref && externalReference(ref) };
}

export type Grant = {
  company: string;
  client: string;
  source: string;
  purpose: ExternalPurpose;
  mode: 'machine' | 'delegated';
  viewerId?: string;
  coverage: 'linked' | 'group';
  scopes: readonly Scope[];
  groups: readonly string[];
  enabled: boolean;
  expiresAt: number;
};

export type Viewer = {
  company: string;
  client: string;
  userId: string;
  expiresAt: number;
};

// The entry point must bind the viewer to the client, company and current
// user, independently of request parameters. Delegation never falls back.
export function permits(grant: Grant, scope: Scope, company: string, viewer: Viewer | null, now: number) {
  if (!grant || !isExternalPurpose(grant.purpose) || grant.enabled !== true || grant.company !== company || ![company,grant.client,grant.source].every(identifier)
      || !['group','linked'].includes(grant.coverage) || !Array.isArray(grant.groups) || !grant.groups.length
      || !Number.isSafeInteger(now) || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= now
      || !externalOperations.some(op => op[2] === scope) || !Array.isArray(grant.scopes)
      || !grant.scopes.includes(scope)) return false;
  if (grant.mode === 'machine') return viewer === null;
  return grant.mode === 'delegated' && !!viewer && viewer.company === company && viewer.client === grant.client
    && (grant.viewerId===undefined || grant.viewerId===viewer.userId)
    && typeof viewer.userId === 'string' && viewer.userId.length > 0 && Number.isSafeInteger(viewer.expiresAt)
    && viewer.expiresAt > now && (scope === 'incident.read' || scope === 'request.read');
}

type RequestSource =
  | { model: 'held'; state: string }
  | { model: 'legacy'; state: string }
  | { model: 'runtime'; state: string; stepIndex: number | null };

export type Case = {
  company: string;
  id: string;
  version: number;
  updatedAt: string;
  activeGroupId: string | null;
  linkedSource: string | null;
  linkedReference?: string;
  proxy: boolean;
  // An allow result for exactly this row from the current business ACL.
  visibleTo: string | null;
} & (
  | { kind:'incident'; ticketKind:string; parentId:string | null; mergedInto:string | null;
      assigned:boolean; intakeTopic:string; incidentState:string | null }
  // null means no fulfillment ticket yet. A ticket with no live group
  // is different and must not inherit the catalog's old group.
  | { kind:'request'; request:RequestSource; work: { activeGroupId:string | null } | null }
);

function unavailable(): never {
  throw new HttpError(503,'PROJECTION_UNAVAILABLE','案件の状態を確認できません。');
}

function requestStatus(row: RequestSource) {
  if (row.model === 'held') return row.state === 'routing' || row.state === 'cancelled' ? row.state : unavailable();
  if (row.model === 'legacy' && (row.state === 'manager' || row.state === 'owner')) return 'awaiting_approval';
  if (row.model === 'runtime' && row.stepIndex !== null && Number.isInteger(row.stepIndex)
      && row.stepIndex >= 0 && row.stepIndex < 5 && row.state === 'step-' + row.stepIndex) return 'awaiting_approval';
  if (row.model !== 'legacy' && row.model !== 'runtime') return unavailable();
  return decisions.find(state => state === row.state) ?? unavailable();
}

// Final allowlist, also used for individual reads. Apply the same restrictions
// in the query BEFORE pagination. Never serialize a ticket or request row.
export function caseView(grant: Grant, viewer: Viewer | null, row: Case, now: number, externalRef?: string) {
  if (row.kind !== 'incident' && row.kind !== 'request') return null;
  const scope = row.kind === 'incident' ? 'incident.read' : 'request.read';
  if (!permits(grant,scope,row.company,viewer,now) || row.proxy !== false || !row.activeGroupId
      || !Array.isArray(grant.groups) || !grant.groups.includes(row.activeGroupId)
      || !(grant.coverage === 'group' || (grant.coverage === 'linked' && row.linkedSource === grant.source))
      || (viewer && row.visibleTo !== viewer.userId)) return null;
  // A group grant never grants a lookup in another source's namespace.
  if (externalRef !== undefined && (row.linkedSource !== grant.source
      || row.linkedReference !== externalReference(externalRef))) return null;
  if (row.kind === 'request' && row.work !== null
      && (!row.work?.activeGroupId || !grant.groups.includes(row.work.activeGroupId))) return null;
  // Intake also enrolls ordinary questions. Mixed/unknown categories require
  // an explicit incident classification before they can be exposed.
  if (row.kind === 'incident' && (row.ticketKind !== 'incident' || row.assigned !== true
      || row.parentId !== null || row.mergedInto !== null || row.incidentState === null
      || !['pc','mobile','network','app','mail','teams'].includes(row.intakeTopic))) return null;
  const { id, version, updatedAt } = row;
  if (typeof id !== 'string' || !uuid.test(id) || !Number.isSafeInteger(version) || version < 1 || !instant(updatedAt)) unavailable();
  if (row.kind === 'incident') {
    const status = incidentStates.find(state => state === row.incidentState) ?? unavailable();
    return { id, kind:row.kind, status, updatedAt, version } as const;
  }
  return { id, kind:row.kind, status:requestStatus(row.request), updatedAt, version } as const;
}
