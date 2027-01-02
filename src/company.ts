import { live, requireLive } from './external-intake.js';
import type { ExternalClient } from './external-auth.js';
import { forbidden, HttpError, json, missing, uuid } from './http.js';
import type { Actor } from './identity.js';
import { describeAccess, recordRejectedAccess } from './access-audit.js';
import { assertReturnAllowed, externalStopped, isReturnStopped } from './external-stops.js';

export interface DraftPolicy {
  client:string; itemId:string; mode:'open'|'paused'; fields:string[];
  recipients:{ref:string;userId:string;department:string}[];
}

export interface OidcConfig {
  provider: 'okta' | 'entra' | 'oidc';
  issuer: string;
  clientId: string;
  clientSecret?: string;
  subjectClaim: 'sub' | 'oid_tid';
  tenantId?: string;
  scopes: string[];
  requireMfa: boolean;
  requireVerifiedEmail: boolean;
  clockSkewSeconds: number;
  disableLocalLogin: boolean;
}

export interface ScimConfig {
  provider: 'okta' | 'entra' | 'scim';
  keys: { digest: string; expiresAt: number }[];
  perMinute: number;
  linkOidc: boolean;
  allowReactivation: boolean;
}

export interface SchedulerConfig {
  keys: { digest: string; expiresAt: number }[];
}

export interface MonitorConfig {
  keys: { digest: string; expiresAt: number }[];
}

export interface RetentionConfig {
  days?: Partial<Record<
    'ticket' | 'request' | 'change' | 'knowledge' | 'asset' | 'settings' | 'draft' | 'user' | 'audit' | 'record',
    number
  >>;
  delete?: boolean;
  clockConfirmed?: string;
}

export interface OktaProvisioningConfig {
  baseUrl: string;
  apiToken: string;
  contractorGroupId: string;
  loginDomain: string;
  activateOnCreate: boolean;
  timeoutMs: number;
}

export interface Company {
  requestDrafts?:DraftPolicy[];
  id: string;
  mode: 'demo' | 'locked';
  run: string;
  oidc?: OidcConfig;
  scim?: ScimConfig;
  scheduler?: SchedulerConfig;
  monitor?: MonitorConfig;
  retention?: RetentionConfig;
  oktaProvisioning?: OktaProvisioningConfig;
  approvers: string[];
  managerAlternates?: string[];
  contractorDemo?: boolean;
  entraLinks?: Record<string,string>;
  intake: boolean;
  proposals: 'off'|'open'|'paused';
  channelDemo?: boolean;
  priorities?: number[][];
  contacts?: Record<string,{email:string; owner:string}>;
  classificationTree?: Record<string,Record<string,string[]>>;
  classificationVersion?: string;
  catalogProxies?: Record<string,string[]>;
  catalogOwners?: Record<string,Record<string,string>>;
  proxies: Record<string, string[]>;
  caseClients?: ExternalClient[];
  caseCursorSecret?: string;
  clients: {
    id: string;
    perMinute: number;
    keys: { digest: string; expiresAt: number }[];
  }[];
}

// SQL expressions are supplied only by the caller. Consult the current
// company policy even for previously published rules or queued messages.
// A missing policy must not grant ticket access. Catalog approvals are separate.
export function ticketParticipant(scoped:boolean, user:string) {
  return scoped ? `EXISTS (SELECT 1 FROM surf_reply_policy tp WHERE tp.singleton=1
    AND ${user} NOT IN (SELECT value FROM json_each(tp.approvers)))` : '1';
}

export const draftPath = /^\/api\/v1\/external\/(catalog-items|request-drafts)(?:\/([^/]+))?$/;
export const proposalPath = /^\/api\/v1\/external\/incident-proposals(?:\/([^/]+))?$/;
export const externalCasePath = /^\/api\/v1\/external\/(incidents|requests)(?:\/([^/]+))?$/;
export const scimPath = /^\/api\/v1\/scim\/v2(?:\/.*)?$/;
export const scheduledPath = /^\/api\/v1\/scheduled(?:\/|$)/;
export const monitoringPath = '/api/v1/monitoring/status';

// Only the launcher's server-side binding selects a site. Neither a URL
// parameter nor the browser's session determines which persistence is mounted.
export async function companyGate(db: D1DatabaseSession, company: Company, path: string) {
  if (!await db.prepare('SELECT 1 FROM surf_company WHERE singleton=1 AND company=? AND run=?')
    .bind(company.id, company.run).first()) {
    throw new HttpError(503, 'COMPANY_NOT_READY', '会社別の環境を確認できません。');
  }
  if (scheduledPath.test(path)) {
    if (!company.scheduler) missing();
    return;
  }
  if (path === monitoringPath) {
    if (!company.monitor) missing();
    return;
  }
  if (scimPath.test(path)) {
    if (!company.scim) missing();
    return;
  }
  if (path === '/api/v1/external/summary' || externalCasePath.test(path) || proposalPath.test(path) || draftPath.test(path)) return;
  if (/^\/api\/v1\/integrations(?:\/|$)/.test(path)) missing();
  const localLogin = path === '/api/v1/local/login' || path === '/api/v1/local/accounts';
  // With company OIDC configured, authenticated business routes and the SSO
  // endpoints are available in locked mode too. Local demo login stays closed
  // in locked mode and whenever the company disables it.
  if (company.mode === 'demo' && !(company.oidc?.disableLocalLogin && localLogin)) return;
  if (company.oidc && !localLogin) return;
  missing();
}

// A restriction on top of the normal directory, request ACL and read-only
// auditor gate. No new permission is granted by this list.
export function restrictCompanyAccess(company: Company, actor: Actor, url: URL, method: string) {
  const path = url.pathname.slice('/api/v1/'.length);
  if (actor.role !== 'admin' && (method === 'DELETE' || path.endsWith('/unlink'))) forbidden();
  if (!company.approvers.includes(actor.id)) return;
  if (actor.role !== 'agent') forbidden();
  if (method === 'GET' && ['me','governance/status'].includes(path)) return;
  const [collection,id,action,file,operation] = path.split('/');
  if (collection !== 'requests') forbidden();
  if (path === 'requests' && method === 'GET' && url.searchParams.get('mode') === 'approval') return;
  if (!uuid.test(id)) forbidden();
  if (method === 'GET' && (action === undefined || action === 'attachments')) return;
  if (method === 'POST' && (action === 'decision' ||
      (action === 'attachments' && uuid.test(file) && operation === 'download'))) return;
  forbidden();
}

// Compare every configured key. Keys in rotation share a client and quota.
async function reportClient(company: Company, request: Request) {
  const supplied = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '');
  if (!supplied || request.headers.has('cookie')) return;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(company.id + ':' + supplied[1]));
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a:ArrayBuffer, b:Uint8Array):boolean };
  let match;
  const now = Date.now();
  for (const client of company.clients) {
    for (const key of client.keys) {
      const expected = Uint8Array.from(key.digest.match(/../g)!, pair => parseInt(pair,16));
      if (subtle.timingSafeEqual(hash, expected) && key.expiresAt > now) match = {id:client.id,perMinute:client.perMinute,expiresAt:key.expiresAt};
    }
  }
  // Optional restrictions for the outbound summary job. A key still has
  // to authenticate on its own. The headers can only narrow its scope.
  const expectedCompany = request.headers.get('x-surf-report-company');
  const expectedClient = request.headers.get('x-surf-report-client');
  if (expectedCompany !== null || expectedClient !== null) {
    if (expectedCompany !== company.id || expectedClient !== match?.id) return;
  }
  return match;
}

// Bound rejected credential receipts without letting anonymous callers exhaust
// any authenticated client's allowance. Keep one overflow receipt per window.
async function failedAuthentication(db: D1DatabaseSession, correlation: string, request: Request) {
  const access = describeAccess(request.method, new URL(request.url).pathname);
  const result = await recordRejectedAccess({
    db, correlation, actorId: null, action: 'external', operation: access.operation,
    request, reasonCode: 'CLIENT_INVALID', targetId: access.targetId, targetTable: null,
    uuidOnly: true, authenticated: false,
    rateLimit: { invalidCode: 'CLIENT_INVALID', limitCode: 'CLIENT_LIMIT' },
  });
  const limited = result.limited;
  const response = json({schemaVersion:1, correlationId:correlation,
    code:limited ? 'CLIENT_LIMIT' : 'CLIENT_INVALID',
    message:limited ? '認証の試行上限に達しました。' : '連携用の認証を確認してください。'}, limited ? 429 : 401);
  if (limited) response.headers.set('retry-after','60');
  return response;
}

// The caller supplies the fixed entrypoint lookup so this module does not
// import entrypoints.ts (entrypoints.ts -> directory.ts -> company.ts).
export async function externalSummary(db: D1DatabaseSession, company: Company | undefined,
  request: Request, correlation: string,
  hasEntrypoint: (method: string, pathname: string) => boolean,
  checkInput: (request: Request, url: URL) => Promise<void>) {
  if (!company?.clients.length) missing();
  const client = await reportClient(company,request);
  if (!client) return failedAuthentication(db,correlation,request);
  const url = new URL(request.url);
  await checkInput(request, url);
  if (!hasEntrypoint(request.method, url.pathname) || url.search) forbidden();
  await assertReturnAllowed(db,'summary',client.id);
  // Admission and its audit receipt are one conditional write. Retries use
  // new correlation IDs and count towards the same rolling quota.
  const receipt = await db.prepare(`INSERT INTO surf_report_reads(id,occurred_at,client_id,purpose)
    SELECT ?,unixepoch(),?,'reporting' WHERE ${live} AND
      (SELECT count(*) FROM surf_report_reads WHERE client_id=? AND occurred_at > unixepoch()-60) < ?`)
    .bind(correlation,client.id,company.id,company.run,client.expiresAt,client.id,client.perMinute).run();
  if (receipt.meta.changes !== 1) {
    await requireLive(db,company,client.expiresAt);
    throw new HttpError(429, 'REPORT_LIMIT', '呼出回数の上限に達しました。');
  }
  const counts = await db.prepare(`SELECT status,count(*) AS count FROM tickets
    WHERE parent_ticket_id IS NULL AND merged_into_id IS NULL GROUP BY status ORDER BY status`).all();
  await requireLive(db,company,client.expiresAt);
  if (await isReturnStopped(db,'summary',client.id)) externalStopped();
  return json({ schemaVersion:1, company:company.id, correlationId:correlation, counts:counts.results });
}
