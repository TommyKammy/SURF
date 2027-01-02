import type { Company, ScimConfig } from './company.js';
import { describeAccess, recordRejectedAccess } from './access-audit.js';
import { weakSecret } from './secrets.js';

const SCHEMA_USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const SCHEMA_ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const SCHEMA_GROUP = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const SCHEMA_SPC = 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig';
const SCHEMA_RESOURCE_TYPE = 'urn:ietf:params:scim:schemas:core:2.0:ResourceType';
const SCHEMA_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Schema';
const SCHEMA_LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const SCHEMA_PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const SCHEMA_ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';

const BASE = '/api/v1/scim/v2';
const MAX_BODY = 64 * 1024;
const ENTERPRISE_LOWER = SCHEMA_ENTERPRISE.toLowerCase();
const SCIM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const UUID = /^[0-9a-f-]{36}$/i;

class ScimError extends Error {
  constructor(
    public status: number,
    public scimType: string | undefined,
    public detail: string,
    public retryAfter = false,
  ) {
    super(detail);
  }
}

function invalidValue(detail: string): never {
  throw new ScimError(400, 'invalidValue', detail);
}

function invalidFilter(detail = 'Unsupported filter'): never {
  throw new ScimError(400, 'invalidFilter', detail);
}

function notFound(): never {
  throw new ScimError(404, undefined, 'Resource not found');
}

function mutability(detail = 'Attribute cannot be modified'): never {
  throw new ScimError(400, 'mutability', detail);
}

function uniqueness(detail = 'Resource already exists'): never {
  throw new ScimError(409, 'uniqueness', detail);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasControl(value: string) {
  return /[\x00-\x1f\x7f]/.test(value);
}

function scimJson(value: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/scim+json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function noContent() {
  return new Response(null, {
    status: 204,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function scimErrorResponse(error: ScimError) {
  const body: Record<string, unknown> = {
    schemas: [SCHEMA_ERROR],
    status: String(error.status),
    ...(error.scimType ? { scimType: error.scimType } : {}),
    detail: error.detail,
  };
  const response = scimJson(body, error.status);
  if (error.retryAfter) response.headers.set('retry-after', '60');
  return response;
}

async function readScimBody(request: Request): Promise<Record<string, unknown>> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (mediaType !== 'application/scim+json' && mediaType !== 'application/json') {
    throw new ScimError(415, undefined, 'Content-Type must be application/scim+json or application/json');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ScimError(400, 'invalidSyntax', 'Request body is empty');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_BODY) {
        await reader.cancel().catch(() => {});
        throw new ScimError(413, undefined, 'Request body exceeds 64 KiB');
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already cancelled */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ScimError(400, 'invalidSyntax', 'Request body is not valid UTF-8');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ScimError(400, 'invalidSyntax', 'Request body must be valid JSON');
  }
  if (!isObject(parsed)) throw new ScimError(400, 'invalidSyntax', 'SCIM request body must be a JSON object');
  return parsed;
}

async function auditFailure(db: D1DatabaseSession, correlation: string, request: Request) {
  const access = describeAccess(request.method, new URL(request.url).pathname);
  const result = await recordRejectedAccess({
    db, correlation, actorId: null, action: 'scim.auth', operation: access.operation,
    request, reasonCode: 'SCIM_AUTH_INVALID', targetId: access.targetId, targetTable: null,
    uuidOnly: true, scim: true, authenticated: false,
    rateLimit: { invalidCode: 'SCIM_AUTH_INVALID', limitCode: 'SCIM_AUTH_LIMIT' },
  });
  const limited = result.limited;
  throw new ScimError(
    limited ? 429 : 401,
    undefined,
    limited ? 'Too many SCIM authentication failures' : 'Invalid SCIM bearer token',
    limited,
  );
}

async function authenticate(
  db: D1DatabaseSession, company: Company, request: Request, correlation: string, production: boolean,
) {
  const scim = company.scim;
  if (!scim) throw new ScimError(404, undefined, 'SCIM is not configured');
  if (request.headers.has('cookie')) {
    await auditFailure(db, correlation, request);
    return;
  }
  const authorization = request.headers.get('authorization') ?? '';
  const supplied = /^Bearer ([\x21-\x7E]{16,256})$/i.exec(authorization);
  if (!supplied || (production && (supplied[1]!.length < 32 || weakSecret(supplied[1]!)))) {
    await auditFailure(db, correlation, request);
    return;
  }
  const token = supplied[1]!;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(company.id + ':' + token));
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: ArrayBuffer, b: Uint8Array): boolean };
  const now = Date.now();
  let matched = false;
  for (const key of scim.keys) {
    const expected = Uint8Array.from(key.digest.match(/../g)!, (pair) => parseInt(pair, 16));
    if (subtle.timingSafeEqual(hash, expected) && key.expiresAt > now) matched = true;
  }
  if (!matched) await auditFailure(db, correlation, request);
}

async function limitRequests(db: D1DatabaseSession, scim: ScimConfig) {
  const now = Date.now();
  const cutoff = now - 60_000;
  const results = await db.batch([
    db.prepare('DELETE FROM surf_scim_requests WHERE occurred_at <= ?').bind(cutoff),
    db.prepare(`INSERT INTO surf_scim_requests(id,occurred_at)
      SELECT ?,? WHERE (SELECT count(*) FROM surf_scim_requests WHERE occurred_at > ?) < ?`)
      .bind(crypto.randomUUID(), now, cutoff, scim.perMinute),
  ]);
  if (results[1]?.meta.changes !== 1) {
    throw new ScimError(429, undefined, 'SCIM request rate limit exceeded', true);
  }
}

function parsePagination(url: URL) {
  let startIndex = 1;
  const rawStart = url.searchParams.get('startIndex');
  if (rawStart !== null) {
    const value = Number(rawStart);
    if (!Number.isFinite(value)) invalidValue('startIndex must be a number');
    startIndex = Math.max(1, Math.trunc(value));
  }
  let count = 100;
  const rawCount = url.searchParams.get('count');
  if (rawCount !== null) {
    const value = Number(rawCount);
    if (!Number.isFinite(value)) invalidValue('count must be a number');
    count = Math.min(100, Math.max(0, Math.trunc(value)));
  }
  return { startIndex, count, offset: startIndex - 1 };
}

function decodeFilterValue(raw: string, fail: () => never) {
  try {
    const value = JSON.parse('"' + raw + '"');
    if (typeof value !== 'string') return fail();
    return value;
  } catch {
    return fail();
  }
}

function parseQuotedFilter(expression: string) {
  const match = /^\s*([A-Za-z][A-Za-z0-9._]*)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(expression);
  if (!match) return null;
  return {
    attribute: match[1]!.toLowerCase(),
    value: decodeFilterValue(match[2]!, invalidFilter),
  };
}

function userFilter(raw: string | null): { sql: string; args: string[] } | null {
  if (raw === null || raw.trim() === '') return null;
  const bracket = /^\s*emails\[\s*type\s+eq\s+"([^"]*)"\s*\]\.value\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(raw);
  if (bracket) {
    if (bracket[1]!.toLowerCase() !== 'work') invalidFilter();
    return { sql: 'lower(u.email) = lower(?)', args: [decodeFilterValue(bracket[2]!, invalidFilter)] };
  }
  const active = /^\s*active\s+eq\s+(true|false)\s*$/i.exec(raw);
  if (active) {
    return { sql: 'u.active = ?', args: [active[1]!.toLowerCase() === 'true' ? '1' : '0'] };
  }
  const parsed = parseQuotedFilter(raw);
  if (!parsed) invalidFilter();
  switch (parsed.attribute) {
    case 'username':
      return { sql: 'lower(s.user_name) = lower(?)', args: [parsed.value] };
    case 'externalid':
      return { sql: 's.external_id = ?', args: [parsed.value] };
    case 'emails.value':
      return { sql: 'lower(u.email) = lower(?)', args: [parsed.value] };
    default:
      invalidFilter();
  }
}

function groupFilter(raw: string | null): { sql: string; args: string[] } | null {
  if (raw === null || raw.trim() === '') return null;
  const parsed = parseQuotedFilter(raw);
  if (!parsed) invalidFilter();
  switch (parsed.attribute) {
    case 'displayname':
      return { sql: 'lower(g.display_name) = lower(?)', args: [parsed.value] };
    case 'externalid':
      return { sql: 'g.external_id = ?', args: [parsed.value] };
    default:
      invalidFilter();
  }
}

function requireString(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || hasControl(value)) {
    invalidValue(`${label} is invalid`);
  }
  return value;
}

function optionalString(value: unknown, label: string, max: number, emptyAsNull = true): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalidValue(`${label} must be a string`);
  if (value === '' && emptyAsNull) return null;
  if (value.length < 1 || value.length > max || hasControl(value)) invalidValue(`${label} is invalid`);
  return value;
}

function parseActive(value: unknown, fallback?: boolean): boolean {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  invalidValue('active must be a boolean');
}

function parseExternalId(value: unknown, emptyAsNull = false): string | null {
  if (value === undefined || value === null) return null;
  if (value === '' && emptyAsNull) return null;
  return requireString(value, 'externalId', 160);
}

function parseEmail(value: unknown): string {
  return requireString(value, 'emails.value', 160);
}

interface EmailEntry {
  value: string;
  type: string;
  primary: boolean;
}

function parseEmailsList(value: unknown, allowMissing = true): EmailEntry[] {
  if ((value === undefined || value === null) && allowMissing) return [];
  if (!Array.isArray(value)) invalidValue('emails must be an array');
  return value.map((entry) => {
    if (!isObject(entry)) invalidValue('emails entries must be objects');
    const emailValue = parseEmail(entry.value);
    const type = typeof entry.type === 'string' && entry.type ? entry.type : 'work';
    if (hasControl(type)) invalidValue('emails.type is invalid');
    return { value: emailValue, type, primary: entry.primary === true };
  });
}

function selectEmail(emails: EmailEntry[], fallback: string) {
  const primary = emails.find((entry) => entry.primary && entry.value);
  if (primary) return primary.value;
  const first = emails.find((entry) => entry.value);
  if (first) return first.value;
  return parseEmail(fallback);
}

interface EnterpriseAttrs {
  department: string | null;
  employeeNumber: string | null;
  managerRef: string | null;
}

function parseManagerRef(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') {
    if (value === '') return null;
    return requireString(value, 'manager', 160);
  }
  if (isObject(value)) {
    if (value.value === undefined || value.value === null) return null;
    if (typeof value.value !== 'string') invalidValue('manager.value must be a string');
    if (value.value === '') return null;
    return requireString(value.value, 'manager.value', 160);
  }
  invalidValue('manager must be a string or object');
}

function parseEnterpriseValue(value: unknown): Partial<EnterpriseAttrs> {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) invalidValue('Enterprise User extension must be an object');
  const attrs: Partial<EnterpriseAttrs> = {};
  for (const key of Object.keys(value)) {
    switch (key.toLowerCase()) {
      case 'department':
        attrs.department = optionalString(value[key], 'department', 80);
        break;
      case 'employeenumber':
        attrs.employeeNumber = optionalString(value[key], 'employeeNumber', 80);
        break;
      case 'manager':
        attrs.managerRef = parseManagerRef(value[key]);
        break;
      default:
        // Enterprise extensions carry attributes this app does not store.
        break;
    }
  }
  return attrs;
}

function enterpriseValue(body: Record<string, unknown>) {
  for (const key of Object.keys(body)) {
    if (key.toLowerCase() === ENTERPRISE_LOWER) return body[key];
  }
  return undefined;
}

function parseName(value: unknown) {
  if (value === undefined || value === null) return { givenName: null, familyName: null, formatted: null };
  if (!isObject(value)) invalidValue('name must be an object');
  const find = (name: string) => {
    for (const key of Object.keys(value)) if (key.toLowerCase() === name) return value[key];
    return undefined;
  };
  return {
    givenName: optionalString(find('givenname'), 'name.givenName', 80),
    familyName: optionalString(find('familyname'), 'name.familyName', 80),
    formatted: optionalString(find('formatted'), 'name.formatted', 80),
  };
}

function resolveDisplayName(displayName: string | null, name: { givenName: string | null; familyName: string | null; formatted: string | null }, userName: string) {
  const explicit = optionalString(displayName, 'displayName', 80);
  if (explicit) return explicit;
  if (name.formatted) return name.formatted;
  const joined = [name.givenName, name.familyName].filter((part): part is string => Boolean(part)).join(' ').trim();
  const resolved = (joined || userName).slice(0, 80);
  if (resolved.length < 1 || hasControl(resolved)) invalidValue('displayName is invalid');
  return resolved;
}

interface ParsedUser {
  userName: string;
  externalId: string | null;
  givenName: string | null;
  familyName: string | null;
  displayName: string;
  email: string;
  title: string | null;
  active: boolean;
  enterprise: EnterpriseAttrs;
}

function parseFullUser(body: Record<string, unknown>): ParsedUser {
  const userName = requireString(body.userName, 'userName', 160);
  const externalId = parseExternalId(body.externalId, false);
  const name = parseName(body.name);
  const displayName = optionalString(body.displayName, 'displayName', 80);
  const active = parseActive(body.active, true);
  const email = selectEmail(parseEmailsList(body.emails), userName);
  const title = optionalString(body.title, 'title', 80);
  const enterpriseInput = parseEnterpriseValue(enterpriseValue(body));
  return {
    userName,
    externalId,
    givenName: name.givenName,
    familyName: name.familyName,
    displayName: resolveDisplayName(displayName, name, userName),
    email,
    title,
    active,
    enterprise: {
      department: enterpriseInput.department ?? null,
      employeeNumber: enterpriseInput.employeeNumber ?? null,
      managerRef: enterpriseInput.managerRef ?? null,
    },
  };
}

interface UserRow {
  id: string;
  user_id: string;
  user_name: string;
  external_id: string | null;
  given_name: string | null;
  family_name: string | null;
  formatted_name: string | null;
  employee_number: string | null;
  manager_ref: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  role: string;
  active: number;
  department: string | null;
  email: string | null;
  job_title: string | null;
  manager_id: string | null;
  issuer: string;
  subject: string;
  version: number;
}

const USER_SELECT = `SELECT s.id,s.user_id,s.user_name,s.external_id,s.given_name,s.family_name,
  s.formatted_name,s.employee_number,s.manager_ref,s.created_at,s.updated_at,s.deleted_at,
  u.role,u.active,u.department,u.email,u.job_title,u.manager_id,u.issuer,u.subject,u.version
  FROM surf_scim_users s JOIN users u ON u.id = s.user_id`;

async function readUser(db: D1DatabaseSession, id: string) {
  return db.prepare(`${USER_SELECT} WHERE s.id = ? AND s.deleted_at IS NULL`)
    .bind(id).first<UserRow>();
}

function validScimId(id: string) {
  return SCIM_ID.test(id) || UUID.test(id);
}

function decodePathSegment(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    notFound();
  }
}

function userResource(row: UserRow, origin: string) {
  const enterprise: Record<string, unknown> = {};
  if (row.department !== null && row.department !== undefined) enterprise.department = row.department;
  if (row.employee_number !== null && row.employee_number !== undefined) enterprise.employeeNumber = row.employee_number;
  if (row.manager_ref !== null && row.manager_ref !== undefined) enterprise.manager = { value: row.manager_ref };
  const hasEnterprise = Object.keys(enterprise).length > 0;
  const name: Record<string, string> = {};
  if (row.given_name !== null && row.given_name !== undefined) name.givenName = row.given_name;
  if (row.family_name !== null && row.family_name !== undefined) name.familyName = row.family_name;
  if (row.formatted_name !== null && row.formatted_name !== undefined) name.formatted = row.formatted_name;
  return {
    schemas: hasEnterprise ? [SCHEMA_USER, SCHEMA_ENTERPRISE] : [SCHEMA_USER],
    id: row.id,
    ...(row.external_id !== null && row.external_id !== undefined ? { externalId: row.external_id } : {}),
    userName: row.user_name,
    name,
    displayName: row.formatted_name ?? row.user_name,
    emails: row.email ? [{ value: row.email, type: 'work', primary: true }] : [],
    ...(row.job_title !== null && row.job_title !== undefined ? { title: row.job_title } : {}),
    active: Number(row.active) === 1,
    ...(hasEnterprise ? { [SCHEMA_ENTERPRISE]: enterprise } : {}),
    meta: {
      resourceType: 'User',
      created: row.created_at,
      lastModified: row.updated_at,
      location: `${origin}${BASE}/Users/${row.id}`,
    },
  };
}

function oidcIdentity(company: Company, scimId: string, externalId: string | null) {
  if (company.scim?.linkOidc && company.oidc && externalId) {
    const subject = company.oidc.subjectClaim === 'oid_tid' && company.oidc.tenantId
      ? `${company.oidc.tenantId}:${externalId}`
      : externalId;
    return { issuer: company.oidc.issuer, subject };
  }
  return { issuer: 'urn:surf:scim:' + company.id, subject: scimId };
}

async function conflictCheck(
  db: D1DatabaseSession,
  values: {
    scimId?: string | null;
    userId?: string | null;
    userName: string;
    externalId: string | null;
    email: string;
    issuer: string;
    subject: string;
  },
) {
  const scimId = values.scimId ?? '';
  if (await db.prepare(`SELECT 1 FROM surf_scim_users
    WHERE deleted_at IS NULL AND id != ? AND lower(user_name) = lower(?)`)
    .bind(scimId, values.userName).first()) uniqueness();
  if (values.externalId !== null && await db.prepare(`SELECT 1 FROM surf_scim_users
    WHERE deleted_at IS NULL AND id != ? AND external_id = ?`)
    .bind(scimId, values.externalId).first()) uniqueness();
  const userId = values.userId ?? '';
  if (await db.prepare(`SELECT 1 FROM users WHERE id != ? AND lower(email) = lower(?)`)
    .bind(userId, values.email).first()) uniqueness();
  if (await db.prepare(`SELECT 1 FROM users WHERE id != ? AND issuer = ? AND subject = ?`)
    .bind(userId, values.issuer, values.subject).first()) uniqueness();
}

function isUniqueError(error: unknown) {
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/i.test(String(error));
}

function ensureDepartmentStatement(db: D1DatabaseSession, title: string, now: string, guard = '', guardArgs: (string | number)[] = []) {
  return db.prepare(`INSERT OR IGNORE INTO departments
    (id,title,parent_id,head_user_id,version,created_at,updated_at)
    SELECT ?,?,NULL,NULL,1,?,? WHERE NOT EXISTS
    (SELECT 1 FROM departments WHERE lower(title) = lower(?)) ${guard}`)
    .bind(crypto.randomUUID(), title, now, now, title, ...guardArgs);
}

function departmentValue(department: string | null) {
  if (department === null) return { sql: 'NULL', args: [] as string[] };
  return {
    sql: 'COALESCE((SELECT title FROM departments WHERE lower(title) = lower(?)), ?)',
    args: [department, department],
  };
}

function managerValue(managerId: string | null, selfUserId: string) {
  if (managerId === null) return { sql: 'NULL', args: [] as string[] };
  return {
    sql: `CASE WHEN EXISTS (
        SELECT 1 FROM users m WHERE m.id=? AND m.active=1 AND m.role IN ('agent','admin')
          AND m.id<>? AND m.id<>'surf-assist'
      ) AND NOT EXISTS (
        WITH RECURSIVE chain(id, depth) AS (
          SELECT manager_id, 1 FROM users WHERE id=? AND manager_id IS NOT NULL
          UNION ALL
          SELECT u.manager_id, c.depth+1 FROM users u JOIN chain c ON u.id=c.id
          WHERE u.manager_id IS NOT NULL AND c.depth < 100
        )
        SELECT 1 FROM chain WHERE id=? OR depth >= 100
      ) THEN ? ELSE NULL END`,
    args: [managerId, selfUserId, managerId, selfUserId, managerId],
  };
}

async function resolveManagerId(db: D1DatabaseSession, managerRef: string | null, selfUserId: string) {
  if (!managerRef) return null;
  const scim = await db.prepare(`SELECT s.user_id AS id FROM surf_scim_users s
    WHERE s.deleted_at IS NULL AND (s.id = ? OR s.external_id = ?)
    ORDER BY CASE WHEN s.id = ? THEN 0 ELSE 1 END LIMIT 1`)
    .bind(managerRef, managerRef, managerRef).first<{ id: string }>();
  let targetId = scim?.id ?? null;
  if (!targetId) {
    const direct = await db.prepare('SELECT id FROM users WHERE id = ?').bind(managerRef).first<{ id: string }>();
    targetId = direct?.id ?? null;
  }
  if (!targetId || targetId === selfUserId || targetId === 'surf-assist') return null;
  const candidate = await db.prepare('SELECT id,role,active,manager_id FROM users WHERE id = ?')
    .bind(targetId).first<{ id: string; role: string; active: number; manager_id: string | null }>();
  if (!candidate || Number(candidate.active) !== 1 || !['agent', 'admin'].includes(candidate.role)) return null;
  const seen = new Set<string>([candidate.id]);
  let current = candidate.manager_id;
  for (let depth = 0; depth < 100 && current; depth++) {
    if (current === selfUserId) return null;
    if (seen.has(current)) return null;
    seen.add(current);
    const next = await db.prepare('SELECT manager_id FROM users WHERE id = ?')
      .bind(current).first<{ manager_id: string | null }>();
    current = next?.manager_id ?? null;
  }
  if (current) return null;
  return candidate.id;
}

function auditStatement(db: D1DatabaseSession, correlation: string, action: string, now: string, guard = '', guardArgs: (string | number)[] = []) {
  return db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
    SELECT ?,NULL,?,'OK',? WHERE 1=1 ${guard}`).bind(correlation, action, now, ...guardArgs);
}

function routingResetStatement(
  db: D1DatabaseSession,
  departments: string[],
  managers: string[],
  inactive: string[],
  now: string,
  guard: string,
  guardArgs: (string | number)[],
  subordinateFlag: number,
  subordinateOwner: string,
) {
  return db.prepare(`INSERT OR IGNORE INTO surf_routing_resets(request_id,version,reason,occurred_at)
    SELECT id,version,CASE WHEN requester_id IN (SELECT value FROM json_each(?)) THEN 'department' ELSE 'manager' END,?
    FROM surf_pending_managers
    WHERE (
      requester_id IN (SELECT value FROM json_each(?))
      OR requester_id IN (SELECT value FROM json_each(?))
      OR (? = 1 AND requester_id IN (SELECT id FROM users WHERE manager_id=? AND id<>?))
      OR nominated IN (SELECT value FROM json_each(?))
    )
      AND requester_id NOT IN (SELECT value FROM json_each(?)) ${guard}`)
    .bind(
      JSON.stringify(departments),
      now,
      JSON.stringify(departments),
      JSON.stringify(managers),
      subordinateFlag,
      subordinateOwner,
      subordinateOwner,
      JSON.stringify(inactive),
      JSON.stringify(inactive),
      ...guardArgs,
    );
}

function returnedRequestsStatement(
  db: D1DatabaseSession,
  inactive: string[],
  managers: string[],
  now: string,
  guard: string,
  guardArgs: (string | number)[],
  subordinateFlag: number,
  subordinateOwner: string,
) {
  const inactiveJson = JSON.stringify(inactive);
  const managersJson = JSON.stringify(managers);
  return db.prepare(`UPDATE catalog_requests SET state='returned',
    workflow_state=CASE WHEN route_json IS NOT NULL THEN 'returned' END,
    step_index=NULL,version=version+1,updated_at=?
    WHERE state IN ('manager','owner') AND workflow_state IS NOT 'routing' AND (
      requester_id IN (SELECT value FROM json_each(?)) OR
      (route_json IS NULL AND (
        requester_id IN (SELECT value FROM json_each(?))
        OR (? = 1 AND requester_id IN (SELECT id FROM users WHERE manager_id=? AND id<>?))
      )) OR
      manager_id IN (SELECT value FROM json_each(?)) OR
      owner_id IN (SELECT value FROM json_each(?)) OR
      EXISTS (SELECT 1 FROM json_each(route_json,'$.steps') s
        WHERE json_extract(s.value,'$.approver_id') IN (SELECT value FROM json_each(?)))) ${guard}`)
    .bind(
      now, inactiveJson, managersJson, subordinateFlag, subordinateOwner, subordinateOwner,
      inactiveJson, inactiveJson, inactiveJson, ...guardArgs,
    );
}

async function createUser(db: D1DatabaseSession, company: Company, body: Record<string, unknown>, correlation: string, origin: string) {
  const parsed = parseFullUser(body);
  const scimId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const identity = oidcIdentity(company, scimId, parsed.externalId);
  await conflictCheck(db, {
    userName: parsed.userName,
    externalId: parsed.externalId,
    email: parsed.email,
    issuer: identity.issuer,
    subject: identity.subject,
  });
  const department = parsed.enterprise.department;
  const managerId = parsed.active ? await resolveManagerId(db, parsed.enterprise.managerRef, userId) : null;
  const now = new Date().toISOString();
  const deptValue = departmentValue(department);
  const mgrValue = managerValue(managerId, userId);
  const statements = [];
  if (department) {
    statements.push(ensureDepartmentStatement(db, department, now));
  }
  statements.push(
    db.prepare(`INSERT INTO users
      (id,issuer,subject,name,role,department,active,email,job_title,manager_id,language,version,updated_at)
      VALUES (?,?,?,?,'requester',${deptValue.sql},?,?,?,${mgrValue.sql},'ja',1,?)`).bind(
      userId, identity.issuer, identity.subject, parsed.displayName,
      ...deptValue.args, parsed.active ? 1 : 0,
      parsed.email, parsed.title, ...mgrValue.args, now,
    ),
    db.prepare(`INSERT INTO surf_scim_users
      (id,user_id,user_name,external_id,given_name,family_name,formatted_name,
       employee_number,manager_ref,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(
      scimId, userId, parsed.userName, parsed.externalId, parsed.givenName, parsed.familyName,
      parsed.displayName, parsed.enterprise.employeeNumber, parsed.enterprise.managerRef, now, now,
    ),
  );
  if (managerId) {
    statements.push(db.prepare(`INSERT OR REPLACE INTO catalog_managers(user_id,approver_id)
      SELECT id,manager_id FROM users WHERE id=? AND manager_id IS NOT NULL`)
      .bind(userId));
  }
  statements.push(
    auditStatement(db, correlation, 'scim.user.create', now),
    db.prepare(`${USER_SELECT} WHERE s.id = ? AND s.deleted_at IS NULL`).bind(scimId),
  );
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (String(error).includes('SCIM_MEMBER_DELETED')) invalidValue('Unknown member');
    if (isUniqueError(error)) uniqueness();
    throw error;
  }
  const row = results[results.length - 1]?.results?.[0] as UserRow | undefined;
  if (!row) throw new ScimError(500, undefined, 'Created user could not be read');
  return scimJson(userResource(row, origin), 201, { location: `${origin}${BASE}/Users/${scimId}` });
}

interface UserUpdateState {
  userName: string;
  externalId: string | null;
  givenName: string | null;
  familyName: string | null;
  displayName: string;
  email: string;
  title: string | null;
  active: boolean;
  department: string | null;
  employeeNumber: string | null;
  managerRef: string | null;
}

async function applyUserUpdate(
  db: D1DatabaseSession,
  company: Company,
  current: UserRow,
  state: UserUpdateState,
  correlation: string,
  origin: string,
) {
  const scim = company.scim!;
  if (current.issuer === 'urn:surf:deleted') {
    throw new ScimError(409, undefined, 'Deleted user cannot be restored');
  }
  const oldActive = Number(current.active) === 1;
  if (!oldActive && state.active && !scim.allowReactivation) {
    throw new ScimError(403, undefined, 'Reactivation is not allowed');
  }
  const identity = oidcIdentity(company, current.id, state.externalId);
  await conflictCheck(db, {
    scimId: current.id,
    userId: current.user_id,
    userName: state.userName,
    externalId: state.externalId,
    email: state.email,
    issuer: identity.issuer,
    subject: identity.subject,
  });
  const department = state.department;
  const managerId = state.active ? await resolveManagerId(db, state.managerRef, current.user_id) : null;
  const managerChanged = (current.manager_id ?? null) !== managerId;
  const sameDepartment = (current.department === null && department === null) ||
    (current.department !== null && department !== null &&
      current.department.toLowerCase() === department.toLowerCase());
  const departmentChanged = !sameDepartment;
  const disabled = oldActive && !state.active;
  const now = new Date().toISOString();
  const action = disabled ? 'scim.user.deactivate' : 'scim.user.update';
  const userGuard = 'AND EXISTS (SELECT 1 FROM access_events WHERE correlation_id=? AND action=?)';
  const guardArgs: (string | number)[] = [correlation, action];
  const departments = departmentChanged ? [current.user_id] : [];
  const staticManagers = managerChanged ? [current.user_id] : [];
  const inactive = disabled ? [current.user_id] : [];
  const deptValue = departmentValue(department);
  const mgrValue = managerValue(managerId, current.user_id);
  const statements = [
    db.prepare(`INSERT OR REPLACE INTO surf_scim_gates(correlation_id,user_id,scim_id,version,active)
      VALUES (?,?,?,?,?)`).bind(correlation, current.user_id, current.id, current.version, current.active),
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      SELECT ?,NULL,?,'OK',?
      WHERE EXISTS (SELECT 1 FROM users u JOIN surf_scim_users s ON s.user_id=u.id
        WHERE u.id=? AND u.version=? AND u.role <> 'admin' AND u.id <> 'surf-assist'
          AND s.id=? AND s.deleted_at IS NULL)
      RETURNING correlation_id`).bind(
      correlation, action, now, current.user_id, current.version, current.id,
    ),
  ];
  if (department) statements.push(ensureDepartmentStatement(db, department, now, userGuard, guardArgs));
  statements.push(
    db.prepare(`UPDATE users SET name=?,email=?,department=${deptValue.sql},job_title=?,
      manager_id=${mgrValue.sql},active=?,issuer=?,subject=?,updated_at=?,version=version+1
      WHERE id=? ${userGuard}`).bind(
      state.displayName, state.email, ...deptValue.args, state.title, ...mgrValue.args,
      state.active ? 1 : 0, identity.issuer, identity.subject, now, current.user_id, ...guardArgs,
    ),
    db.prepare(`UPDATE surf_scim_users SET user_name=?,external_id=?,given_name=?,family_name=?,
      formatted_name=?,employee_number=?,manager_ref=?,updated_at=? WHERE id=? ${userGuard}`).bind(
      state.userName, state.externalId, state.givenName, state.familyName,
      state.displayName, state.employeeNumber, state.managerRef, now, current.id, ...guardArgs,
    ),
  );
  if (identity.issuer !== current.issuer || identity.subject !== current.subject) {
    statements.push(db.prepare(`DELETE FROM local_sessions WHERE user_id=? ${userGuard}`)
      .bind(current.user_id, ...guardArgs));
  }
  if (managerChanged || !state.active) {
    statements.push(db.prepare(`DELETE FROM catalog_managers WHERE user_id = ? ${userGuard}`)
      .bind(current.user_id, ...guardArgs));
    if (managerId) {
      statements.push(db.prepare(`INSERT OR REPLACE INTO catalog_managers(user_id,approver_id)
        SELECT id,manager_id FROM users WHERE id=? AND manager_id IS NOT NULL ${userGuard}`)
        .bind(current.user_id, ...guardArgs));
    }
  } else if (managerId !== null) {
    statements.push(
      db.prepare(`DELETE FROM catalog_managers WHERE user_id=?
        AND NOT EXISTS (SELECT 1 FROM users WHERE id=? AND manager_id IS NOT NULL) ${userGuard}`)
        .bind(current.user_id, current.user_id, ...guardArgs),
      db.prepare(`INSERT OR REPLACE INTO catalog_managers(user_id,approver_id)
        SELECT id,manager_id FROM users WHERE id=? AND manager_id IS NOT NULL ${userGuard}`)
        .bind(current.user_id, ...guardArgs),
    );
  }
  if (departments.length || staticManagers.length || disabled) {
    statements.push(routingResetStatement(
      db, departments, staticManagers, inactive, now, userGuard, guardArgs,
      disabled ? 1 : 0, current.user_id,
    ));
  }
  if (disabled || staticManagers.length > 0) {
    statements.push(returnedRequestsStatement(
      db, inactive, staticManagers, now, userGuard, guardArgs,
      disabled ? 1 : 0, current.user_id,
    ));
  }
  if (disabled) {
    statements.push(
      db.prepare(`UPDATE users SET manager_id=NULL,updated_at=?,version=version+1
        WHERE manager_id=? AND id<>? ${userGuard}`).bind(now, current.user_id, current.user_id, ...guardArgs),
      db.prepare(`DELETE FROM catalog_managers WHERE approver_id=? ${userGuard}`).bind(current.user_id, ...guardArgs),
      db.prepare(`DELETE FROM local_sessions WHERE user_id=? ${userGuard}`).bind(current.user_id, ...guardArgs),
      db.prepare(`UPDATE departments SET head_user_id=NULL,updated_at=?,version=version+1
        WHERE head_user_id=? ${userGuard}`).bind(now, current.user_id, ...guardArgs),
    );
  }
  statements.push(
    db.prepare('DELETE FROM surf_scim_gates WHERE correlation_id=?').bind(correlation),
    db.prepare(`${USER_SELECT} WHERE s.id = ? AND s.deleted_at IS NULL`).bind(current.id),
  );
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    const text = String(error);
    if (text.includes('USER_ERASED')) {
      throw new ScimError(409, undefined, 'Deleted user cannot be restored');
    }
    if (text.includes('SCIM_CONFLICT_DELETED')) notFound();
    if (text.includes('SCIM_CONFLICT_ADMIN')) {
      throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
    }
    if (text.includes('SCIM_CONFLICT')) {
      throw new ScimError(409, undefined, 'Concurrent user modification');
    }
    if (String(error).includes('SCIM_MEMBER_DELETED')) invalidValue('Unknown member');
    if (isUniqueError(error)) uniqueness();
    throw error;
  }
  if (results[1]?.results?.length !== 1) {
    // Per-request correlation_id in access_events gates the entire batch atomically.
    const latest = await readUser(db, current.id);
    if (!latest) notFound();
    if (latest.role === 'admin' || latest.user_id === 'surf-assist') {
      throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
    }
    throw new ScimError(409, undefined, 'Concurrent user modification');
  }
  const row = results[results.length - 1]?.results?.[0] as UserRow | undefined;
  if (!row) throw new ScimError(500, undefined, 'Updated user could not be read');
  return scimJson(userResource(row, origin), 200);
}

async function updateUserPut(db: D1DatabaseSession, company: Company, id: string, body: Record<string, unknown>, correlation: string, origin: string) {
  if (!validScimId(id)) notFound();
  const current = await readUser(db, id);
  if (!current) notFound();
  if (current.role === 'admin' || current.user_id === 'surf-assist') {
    throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
  }
  const parsed = parseFullUser(body);
  return applyUserUpdate(db, company, current, {
    userName: parsed.userName,
    externalId: parsed.externalId,
    givenName: parsed.givenName,
    familyName: parsed.familyName,
    displayName: parsed.displayName,
    email: parsed.email,
    title: parsed.title,
    active: parsed.active,
    department: parsed.enterprise.department,
    employeeNumber: parsed.enterprise.employeeNumber,
    managerRef: parsed.enterprise.managerRef,
  }, correlation, origin);
}

function parsePatchOperations(body: Record<string, unknown>) {
  if (!Array.isArray(body.schemas) || !body.schemas.every((value) => typeof value === 'string') ||
      !body.schemas.includes(SCHEMA_PATCH)) {
    throw new ScimError(400, 'invalidSyntax', 'PatchOp schema is required');
  }
  if (!Array.isArray(body.Operations) || body.Operations.length < 1 || body.Operations.length > 100) {
    invalidValue('Operations must be a non-empty array');
  }
  return body.Operations.map((entry) => {
    if (!isObject(entry) || typeof entry.op !== 'string') invalidValue('Operation is invalid');
    const op = entry.op.toLowerCase();
    if (!['add', 'replace', 'remove'].includes(op)) invalidValue('Unsupported PATCH op');
    if ((op === 'add' || op === 'replace') && !Object.hasOwn(entry, 'value')) {
      invalidValue('value is required for add and replace');
    }
    if (entry.path !== undefined && entry.path !== null && typeof entry.path !== 'string') {
      invalidValue('Operation path must be a string');
    }
    return {
      op: op as 'add' | 'replace' | 'remove',
      path: typeof entry.path === 'string' ? entry.path : undefined,
      hasValue: Object.hasOwn(entry, 'value'),
      value: entry.value,
    };
  });
}

function userModelFromRow(row: UserRow) {
  const emails: EmailEntry[] = row.email ? [{ value: row.email, type: 'work', primary: true }] : [];
  return {
    userName: row.user_name,
    externalId: row.external_id,
    givenName: row.given_name,
    familyName: row.family_name,
    displayName: row.formatted_name,
    emails,
    title: row.job_title,
    active: Number(row.active) === 1,
    department: row.department,
    employeeNumber: row.employee_number,
    managerRef: row.manager_ref,
  };
}

type UserModel = ReturnType<typeof userModelFromRow>;

function applyEnterpriseField(model: UserModel, attribute: string, isRemove: boolean, value: unknown) {
  if (attribute === 'department') model.department = isRemove ? null : optionalString(value, 'department', 80);
  else if (attribute === 'employeenumber') model.employeeNumber = isRemove ? null : optionalString(value, 'employeeNumber', 80);
  else if (attribute === 'manager' || attribute === 'manager.value') model.managerRef = isRemove ? null : parseManagerRef(value);
  else return false;
  return true;
}

function applyUserPatchOperation(model: UserModel, operation: { op: 'add' | 'replace' | 'remove'; path?: string; value: unknown }) {
  const { op, value } = operation;
  const path = operation.path?.trim();
  const isRemove = op === 'remove';
  if (!path) {
    if (isRemove) invalidValue('Path is required for remove');
    if (!isObject(value)) invalidValue('Operation value must be an object');
    for (const key of Object.keys(value)) {
      const lower = key.toLowerCase();
      if (lower === ENTERPRISE_LOWER) {
        const ent = parseEnterpriseValue(value[key]);
        if (Object.hasOwn(ent, 'department')) model.department = ent.department ?? null;
        if (Object.hasOwn(ent, 'employeeNumber')) model.employeeNumber = ent.employeeNumber ?? null;
        if (Object.hasOwn(ent, 'managerRef')) model.managerRef = ent.managerRef ?? null;
        continue;
      }
      if (applyEnterpriseField(model, lower, isRemove, value[key])) continue;
      applyUserAttribute(model, lower, key, op, value[key], true);
    }
    return;
  }
  const lower = path.toLowerCase();
  if (lower === ENTERPRISE_LOWER) {
    if (isRemove) {
      model.department = null;
      model.employeeNumber = null;
      model.managerRef = null;
      return;
    }
    const ent = parseEnterpriseValue(value);
    if (Object.hasOwn(ent, 'department')) model.department = ent.department ?? null;
    if (Object.hasOwn(ent, 'employeeNumber')) model.employeeNumber = ent.employeeNumber ?? null;
    if (Object.hasOwn(ent, 'managerRef')) model.managerRef = ent.managerRef ?? null;
    return;
  }
  if (lower.startsWith(ENTERPRISE_LOWER + ':') || lower.startsWith(ENTERPRISE_LOWER + '.')) {
    const attribute = lower.slice(ENTERPRISE_LOWER.length + 1);
    if (!applyEnterpriseField(model, attribute, isRemove, value)) mutability();
    return;
  }
  if (applyEnterpriseField(model, lower, isRemove, value)) return;
  if (lower === 'name') {
    if (isRemove) {
      model.givenName = null;
      model.familyName = null;
      model.displayName = null;
      return;
    }
    if (!isObject(value)) invalidValue('name must be an object');
    for (const key of Object.keys(value)) {
      const attr = key.toLowerCase();
      if (attr === 'givenname') model.givenName = optionalString(value[key], 'name.givenName', 80);
      else if (attr === 'familyname') model.familyName = optionalString(value[key], 'name.familyName', 80);
      else if (attr === 'formatted') model.displayName = optionalString(value[key], 'name.formatted', 80);
    }
    return;
  }
  if (lower === 'name.givenname' || lower === 'name.familyname' || lower === 'name.formatted') {
    const field = lower.slice(5);
    if (field === 'givenname') model.givenName = isRemove ? null : optionalString(value, 'name.givenName', 80);
    else if (field === 'familyname') model.familyName = isRemove ? null : optionalString(value, 'name.familyName', 80);
    else model.displayName = isRemove ? null : optionalString(value, 'name.formatted', 80);
    return;
  }
  if (lower === 'emails') {
    if (isRemove) {
      model.emails = [];
      return;
    }
    const entries = parseEmailsList(value, false);
    model.emails = op === 'add' ? [...model.emails, ...entries] : entries;
    return;
  }
  const typeFilter = /^emails\[\s*type\s+eq\s+"([^"]*)"\s*\]\.value$/i.exec(path);
  if (typeFilter) {
    const type = typeFilter[1]!;
    const matches = model.emails.filter((entry) => entry.type.toLowerCase() === type.toLowerCase());
    if (isRemove) {
      model.emails = model.emails.filter((entry) => entry.type.toLowerCase() !== type.toLowerCase());
      return;
    }
    const email = parseEmail(value);
    if (matches.length) {
      for (const entry of model.emails) {
        if (entry.type.toLowerCase() === type.toLowerCase()) entry.value = email;
      }
    } else {
      model.emails.push({ value: email, type, primary: model.emails.length === 0 });
    }
    return;
  }
  const primaryFilter = /^emails\[\s*primary\s+eq\s+(true|false)\s*\]\.value$/i.exec(path);
  if (primaryFilter) {
    const primary = primaryFilter[1]!.toLowerCase() === 'true';
    if (isRemove) {
      model.emails = model.emails.filter((entry) => entry.primary !== primary);
      return;
    }
    const email = parseEmail(value);
    const match = model.emails.find((entry) => entry.primary === primary);
    if (match) match.value = email;
    else model.emails.push({ value: email, type: 'work', primary });
    return;
  }
  applyUserAttribute(model, lower, path, op, value, false);
}

function applyUserAttribute(model: UserModel, lower: string, original: string, op: 'add' | 'replace' | 'remove', value: unknown, fromObject: boolean) {
  const isRemove = op === 'remove';
  switch (lower) {
    case 'active':
      if (isRemove) invalidValue('active cannot be removed');
      model.active = parseActive(value);
      return;
    case 'username':
      if (isRemove) invalidValue('userName cannot be removed');
      model.userName = requireString(value, 'userName', 160);
      return;
    case 'externalid':
      model.externalId = isRemove ? null : parseExternalId(value, true);
      return;
    case 'displayname':
      model.displayName = isRemove ? null : optionalString(value, 'displayName', 80);
      return;
    case 'title':
      model.title = isRemove ? null : optionalString(value, 'title', 80);
      return;
    case 'name':
      if (fromObject) {
        if (isRemove) {
          model.givenName = null;
          model.familyName = null;
          model.displayName = null;
          return;
        }
        if (!isObject(value)) invalidValue('name must be an object');
        for (const key of Object.keys(value)) {
          const attr = key.toLowerCase();
          if (attr === 'givenname') model.givenName = optionalString(value[key], 'name.givenName', 80);
          else if (attr === 'familyname') model.familyName = optionalString(value[key], 'name.familyName', 80);
          else if (attr === 'formatted') model.displayName = optionalString(value[key], 'name.formatted', 80);
        }
        return;
      }
      break;
    case 'emails':
      if (fromObject) {
        if (isRemove) {
          model.emails = [];
          return;
        }
        model.emails = parseEmailsList(value, false);
        return;
      }
      break;
    case 'role':
    case 'id':
    case 'groups':
    case 'password':
    case 'issuer':
    case 'subject':
      mutability();
    default:
      break;
  }
  if (['name.givenname', 'name.familyname', 'name.formatted', 'emails.value'].includes(lower)) {
    // Dotted paths are handled before this fallback in applyUserPatchOperation.
    mutability();
  }
  if (original && lower.startsWith('urn:')) mutability();
  mutability();
}

async function patchUser(db: D1DatabaseSession, company: Company, id: string, body: Record<string, unknown>, correlation: string, origin: string) {
  if (!validScimId(id)) notFound();
  const current = await readUser(db, id);
  if (!current) notFound();
  if (current.role === 'admin' || current.user_id === 'surf-assist') {
    throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
  }
  const operations = parsePatchOperations(body);
  const model = userModelFromRow(current);
  for (const operation of operations) applyUserPatchOperation(model, operation);
  const displayName = resolveDisplayName(model.displayName, {
    givenName: model.givenName, familyName: model.familyName, formatted: null,
  }, model.userName);
  const email = selectEmail(model.emails, model.userName);
  return applyUserUpdate(db, company, current, {
    userName: model.userName,
    externalId: model.externalId,
    givenName: model.givenName,
    familyName: model.familyName,
    displayName,
    email,
    title: model.title,
    active: model.active,
    department: model.department,
    employeeNumber: model.employeeNumber,
    managerRef: model.managerRef,
  }, correlation, origin);
}

async function deleteUser(db: D1DatabaseSession, id: string, correlation: string) {
  if (!validScimId(id)) notFound();
  const current = await readUser(db, id);
  if (!current) notFound();
  if (current.role === 'admin' || current.user_id === 'surf-assist') {
    throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
  }
  const now = new Date().toISOString();
  const inactive = [current.user_id];
  const deleteGuard = 'AND EXISTS (SELECT 1 FROM access_events WHERE correlation_id=? AND action=?)';
  const guardArgs = [correlation, 'scim.user.delete'];
  const statements = [
    db.prepare(`INSERT OR REPLACE INTO surf_scim_gates(correlation_id,user_id,scim_id,version,active)
      VALUES (?,?,?,?,?)`).bind(correlation, current.user_id, current.id, current.version, current.active),
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      SELECT ?,NULL,'scim.user.delete','OK',?
      WHERE EXISTS (SELECT 1 FROM users u JOIN surf_scim_users s ON s.user_id=u.id
        WHERE u.id=? AND u.version=? AND u.role <> 'admin' AND u.id <> 'surf-assist'
          AND s.id=? AND s.deleted_at IS NULL)
      RETURNING correlation_id`)
      .bind(correlation, now, current.user_id, current.version, current.id),
    db.prepare(`UPDATE surf_scim_users SET deleted_at=?,updated_at=?
      WHERE id=? AND deleted_at IS NULL ${deleteGuard}`)
      .bind(now, now, current.id, ...guardArgs),
    db.prepare(`UPDATE users SET active=0,manager_id=NULL,updated_at=?,version=version+1
      WHERE id=? ${deleteGuard}`).bind(now, current.user_id, ...guardArgs),
    db.prepare(`DELETE FROM catalog_managers WHERE user_id=? ${deleteGuard}`)
      .bind(current.user_id, ...guardArgs),
    routingResetStatement(db, [], [], inactive, now, deleteGuard, guardArgs, 1, current.user_id),
    returnedRequestsStatement(db, inactive, [], now, deleteGuard, guardArgs, 1, current.user_id),
    db.prepare(`UPDATE users SET manager_id=NULL,updated_at=?,version=version+1
      WHERE manager_id=? AND id<>? ${deleteGuard}`)
      .bind(now, current.user_id, current.user_id, ...guardArgs),
    db.prepare(`DELETE FROM catalog_managers WHERE approver_id=? ${deleteGuard}`)
      .bind(current.user_id, ...guardArgs),
    db.prepare(`DELETE FROM local_sessions WHERE user_id=? ${deleteGuard}`)
      .bind(current.user_id, ...guardArgs),
    db.prepare(`DELETE FROM surf_scim_group_members WHERE scim_user_id = ? ${deleteGuard}`)
      .bind(current.id, ...guardArgs),
    db.prepare(`UPDATE departments SET head_user_id=NULL,updated_at=?,version=version+1
      WHERE head_user_id=? ${deleteGuard}`).bind(now, current.user_id, ...guardArgs),
    db.prepare('DELETE FROM surf_scim_gates WHERE correlation_id=?').bind(correlation),
  ];
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    const text = String(error);
    if (text.includes('USER_ERASED')) {
      throw new ScimError(409, undefined, 'Deleted user cannot be restored');
    }
    if (text.includes('SCIM_CONFLICT_DELETED')) notFound();
    if (text.includes('SCIM_CONFLICT_ADMIN')) {
      throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
    }
    if (text.includes('SCIM_CONFLICT')) {
      throw new ScimError(409, undefined, 'Concurrent user modification');
    }
    throw error;
  }
  if (results[1]?.results?.length !== 1) {
    // Per-request correlation_id in access_events gates the entire batch atomically.
    const latest = await db.prepare(`${USER_SELECT} WHERE s.id = ?`).bind(current.id).first<UserRow>();
    if (!latest || latest.deleted_at !== null) notFound();
    if (latest.role === 'admin' || latest.user_id === 'surf-assist') {
      throw new ScimError(403, undefined, 'Privileged account cannot be modified through SCIM');
    }
    throw new ScimError(409, undefined, 'Concurrent user modification');
  }
  return noContent();
}

async function listUsers(db: D1DatabaseSession, url: URL, origin: string) {
  const filter = userFilter(url.searchParams.get('filter'));
  const { startIndex, count, offset } = parsePagination(url);
  const where = `WHERE s.deleted_at IS NULL${filter ? ` AND ${filter.sql}` : ''}`;
  const args = filter?.args ?? [];
  const totalRow = await db.prepare(`SELECT count(*) AS n FROM surf_scim_users s
    JOIN users u ON u.id=s.user_id ${where}`).bind(...args).first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);
  const resources = [];
  if (count > 0) {
    const rows = (await db.prepare(`${USER_SELECT} ${where}
      ORDER BY s.created_at,s.id LIMIT ? OFFSET ?`).bind(...args, count, offset).all<UserRow>()).results;
    for (const row of rows) resources.push(userResource(row, origin));
  }
  return scimJson({
    schemas: [SCHEMA_LIST],
    totalResults: total,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  });
}

async function postUser(db: D1DatabaseSession, company: Company, request: Request, correlation: string, origin: string) {
  const body = await readScimBody(request);
  return createUser(db, company, body, correlation, origin);
}

async function getUser(db: D1DatabaseSession, id: string, origin: string) {
  if (!validScimId(id)) notFound();
  const row = await readUser(db, id);
  if (!row) notFound();
  return scimJson(userResource(row, origin));
}

async function putUser(db: D1DatabaseSession, company: Company, id: string, request: Request, correlation: string, origin: string) {
  const body = await readScimBody(request);
  return updateUserPut(db, company, id, body, correlation, origin);
}

async function patchUserRoute(db: D1DatabaseSession, company: Company, id: string, request: Request, correlation: string, origin: string) {
  const body = await readScimBody(request);
  return patchUser(db, company, id, body, correlation, origin);
}

interface GroupRow {
  id: string;
  display_name: string;
  external_id: string | null;
  created_at: string;
  updated_at: string;
}

async function groupMembers(db: D1DatabaseSession, groupId: string) {
  return (await db.prepare(`SELECT s.id AS value,s.user_name AS display
    FROM surf_scim_group_members m JOIN surf_scim_users s ON s.id=m.scim_user_id
    WHERE m.group_id=? ORDER BY s.user_name,s.id`).bind(groupId).all<{ value: string; display: string }>()).results;
}

function groupJson(
  row: GroupRow,
  members: { value: string; display: string }[],
  origin: string,
  options: { excludeMembers?: boolean } = {},
) {
  const resource: Record<string, unknown> = {
    schemas: [SCHEMA_GROUP],
    id: row.id,
    displayName: row.display_name,
    ...(row.external_id !== null && row.external_id !== undefined ? { externalId: row.external_id } : {}),
    meta: {
      resourceType: 'Group',
      created: row.created_at,
      lastModified: row.updated_at,
      location: `${origin}${BASE}/Groups/${row.id}`,
    },
  };
  if (!options.excludeMembers) resource.members = members;
  return resource;
}

async function groupResource(db: D1DatabaseSession, row: GroupRow, origin: string, options: { excludeMembers?: boolean } = {}) {
  const members = options.excludeMembers ? [] : await groupMembers(db, row.id);
  return groupJson(row, members, origin, options);
}

function excludeMembers(url: URL) {
  const raw = url.searchParams.getAll('excludedAttributes').join(',');
  return raw.split(',').some((attr) => attr.trim().toLowerCase() === 'members');
}

function insertGroupMemberStatement(
  db: D1DatabaseSession,
  groupId: string,
  memberId: string,
  guard = '',
  guardArgs: (string | number)[] = [],
) {
  return db.prepare(`INSERT OR IGNORE INTO surf_scim_group_members(group_id,scim_user_id)
    SELECT ?,? WHERE EXISTS (SELECT 1 FROM surf_scim_groups WHERE id=?) ${guard}`)
    .bind(groupId, memberId, groupId, ...guardArgs);
}

function groupReadStatements(db: D1DatabaseSession, id: string) {
  return [
    db.prepare(`SELECT id,display_name,external_id,created_at,updated_at FROM surf_scim_groups WHERE id=?`).bind(id),
    db.prepare(`SELECT s.id AS value,s.user_name AS display
      FROM surf_scim_group_members m JOIN surf_scim_users s ON s.id=m.scim_user_id
      WHERE m.group_id=? ORDER BY s.user_name,s.id`).bind(id),
  ];
}

async function readGroup(db: D1DatabaseSession, id: string) {
  return db.prepare(`SELECT id,display_name,external_id,created_at,updated_at
    FROM surf_scim_groups WHERE id = ?`).bind(id).first<GroupRow>();
}

function extractMemberIds(value: unknown, allowAbsent = false) {
  if (value === undefined || value === null) {
    if (allowAbsent) return [];
    invalidValue('members value is required');
  }
  const entries = Array.isArray(value) ? value : [value];
  const ids: string[] = [];
  for (const entry of entries) {
    let id: string | null = null;
    if (typeof entry === 'string') id = entry;
    else if (isObject(entry) && typeof entry.value === 'string') id = entry.value;
    else invalidValue('members must contain a value');
    if (!id || id.length > 80 || hasControl(id)) invalidValue('members.value is invalid');
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

async function validateMemberIds(db: D1DatabaseSession, ids: string[]) {
  for (const id of ids) {
    if (!validScimId(id)) invalidValue('Unknown member');
    const found = await db.prepare('SELECT 1 FROM surf_scim_users WHERE id = ? AND deleted_at IS NULL')
      .bind(id).first();
    if (!found) invalidValue('Unknown member');
  }
}

function parseGroupFields(body: Record<string, unknown>, requiredDisplayName: boolean) {
  let displayName: string | null = null;
  if (body.displayName !== undefined || requiredDisplayName) {
    displayName = requireString(body.displayName, 'displayName', 120);
  }
  const externalId = parseExternalId(body.externalId, true);
  const members = body.members === undefined || body.members === null ? [] : extractMemberIds(body.members, true);
  return { displayName, externalId, members };
}

async function createGroup(db: D1DatabaseSession, body: Record<string, unknown>, correlation: string, origin: string) {
  const { displayName, externalId, members } = parseGroupFields(body, true);
  const existing = await db.prepare('SELECT 1 FROM surf_scim_groups WHERE lower(display_name)=lower(?)')
    .bind(displayName).first();
  if (existing) uniqueness();
  await validateMemberIds(db, members);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const statements = [
    db.prepare(`INSERT INTO surf_scim_groups(id,display_name,external_id,created_at,updated_at)
      VALUES (?,?,?,?,?)`).bind(id, displayName, externalId, now, now),
    ...members.map((memberId) => insertGroupMemberStatement(db, id, memberId)),
    auditStatement(db, correlation, 'scim.group.create', now),
  ];
  const groupIndex = statements.length;
  statements.push(...groupReadStatements(db, id));
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (String(error).includes('SCIM_MEMBER_DELETED')) invalidValue('Unknown member');
    if (isUniqueError(error)) uniqueness();
    throw error;
  }
  const row = results[groupIndex]?.results?.[0] as GroupRow | undefined;
  if (!row) throw new ScimError(500, undefined, 'Created group could not be read');
  const memberRows = (results[groupIndex + 1]?.results ?? []) as { value: string; display: string }[];
  return scimJson(groupJson(row, memberRows, origin), 201, { location: `${origin}${BASE}/Groups/${id}` });
}

async function updateGroupPut(db: D1DatabaseSession, id: string, body: Record<string, unknown>, correlation: string, origin: string) {
  if (!validScimId(id)) notFound();
  const current = await readGroup(db, id);
  if (!current) notFound();
  const { displayName, externalId, members } = parseGroupFields(body, true);
  const duplicate = await db.prepare(`SELECT 1 FROM surf_scim_groups
    WHERE lower(display_name)=lower(?) AND id != ?`).bind(displayName, id).first();
  if (duplicate) uniqueness();
  await validateMemberIds(db, members);
  const now = new Date().toISOString();
  const action = 'scim.group.update';
  const groupGuard = 'AND EXISTS (SELECT 1 FROM access_events WHERE correlation_id=? AND action=?)';
  const guardArgs = [correlation, action];
  const statements = [
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      SELECT ?,NULL,?,'OK',? WHERE EXISTS (SELECT 1 FROM surf_scim_groups WHERE id=?)
      RETURNING correlation_id`).bind(correlation, action, now, id),
    db.prepare(`UPDATE surf_scim_groups SET display_name=?,external_id=?,updated_at=? WHERE id=? ${groupGuard}`)
      .bind(displayName, externalId, now, id, ...guardArgs),
    db.prepare(`DELETE FROM surf_scim_group_members WHERE group_id=? ${groupGuard}`)
      .bind(id, ...guardArgs),
    ...members.map((memberId) => insertGroupMemberStatement(db, id, memberId, groupGuard, guardArgs)),
  ];
  const groupIndex = statements.length;
  statements.push(...groupReadStatements(db, id));
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (String(error).includes('SCIM_MEMBER_DELETED')) invalidValue('Unknown member');
    if (isUniqueError(error)) uniqueness();
    throw error;
  }
  if (results[0]?.results?.length !== 1) notFound();
  const row = results[groupIndex]?.results?.[0] as GroupRow | undefined;
  if (!row) throw new ScimError(500, undefined, 'Updated group could not be read');
  const memberRows = (results[groupIndex + 1]?.results ?? []) as { value: string; display: string }[];
  return scimJson(groupJson(row, memberRows, origin));
}

function parseGroupMemberFilter(path: string) {
  const match = /^members\[\s*value\s+eq\s+"((?:[^"\\]|\\.)*)"\s*\]$/i.exec(path.trim());
  if (!match) return null;
  return decodeFilterValue(match[1]!, () => invalidValue('members filter is invalid'));
}

async function patchGroup(db: D1DatabaseSession, id: string, body: Record<string, unknown>, correlation: string, origin: string) {
  if (!validScimId(id)) notFound();
  const current = await readGroup(db, id);
  if (!current) notFound();
  const operations = parsePatchOperations(body);
  const model = {
    displayName: current.display_name as string | null,
    externalId: current.external_id,
  };
  let displayNameTouched = false;
  let externalIdTouched = false;
  const now = new Date().toISOString();
  const action = 'scim.group.update';
  const groupGuard = 'AND EXISTS (SELECT 1 FROM access_events WHERE correlation_id=? AND action=?)';
  const groupGuardArgs = [correlation, action];
  const memberStatements: D1PreparedStatement[] = [];
  const applyMembers = async (op: 'add' | 'replace' | 'remove', value: unknown, hasValue: boolean) => {
    if (op === 'remove') {
      if (!hasValue || value === undefined || value === null) {
        memberStatements.push(db.prepare(
          `DELETE FROM surf_scim_group_members WHERE group_id=? ${groupGuard}`,
        ).bind(id, ...groupGuardArgs));
        return;
      }
      const removeIds = extractMemberIds(value, true);
      for (const memberId of removeIds) {
        memberStatements.push(db.prepare(
          `DELETE FROM surf_scim_group_members WHERE group_id=? AND scim_user_id=? ${groupGuard}`,
        ).bind(id, memberId, ...groupGuardArgs));
      }
      return;
    }
    const ids = extractMemberIds(value, true);
    await validateMemberIds(db, ids);
    if (op === 'replace') {
      memberStatements.push(db.prepare(
        `DELETE FROM surf_scim_group_members WHERE group_id=? ${groupGuard}`,
      ).bind(id, ...groupGuardArgs));
    }
    for (const memberId of ids) {
      memberStatements.push(insertGroupMemberStatement(db, id, memberId, groupGuard, groupGuardArgs));
    }
  };
  for (const operation of operations) {
    const path = operation.path?.trim();
    const isRemove = operation.op === 'remove';
    if (!path) {
      if (isRemove) invalidValue('Path is required for remove');
      if (!isObject(operation.value)) invalidValue('Operation value must be an object');
      for (const key of Object.keys(operation.value)) {
        const lower = key.toLowerCase();
        if (lower === 'displayname') {
          model.displayName = requireString(operation.value[key], 'displayName', 120);
          displayNameTouched = true;
        } else if (lower === 'externalid') {
          model.externalId = parseExternalId(operation.value[key], true);
          externalIdTouched = true;
        } else if (lower === 'members') {
          await applyMembers(operation.op, operation.value[key], true);
        } else {
          mutability();
        }
      }
      continue;
    }
    const lower = path.toLowerCase();
    if (lower === 'displayname') {
      if (isRemove) invalidValue('displayName cannot be removed');
      model.displayName = requireString(operation.value, 'displayName', 120);
      displayNameTouched = true;
      continue;
    }
    if (lower === 'externalid') {
      model.externalId = isRemove ? null : parseExternalId(operation.value, true);
      externalIdTouched = true;
      continue;
    }
    if (lower === 'members') {
      await applyMembers(operation.op, operation.value, operation.hasValue);
      continue;
    }
    const filterId = parseGroupMemberFilter(path);
    if (filterId !== null) {
      if (!isRemove) invalidValue('members filter path only supports remove');
      memberStatements.push(db.prepare(
        `DELETE FROM surf_scim_group_members WHERE group_id=? AND scim_user_id=? ${groupGuard}`,
      ).bind(id, filterId, ...groupGuardArgs));
      continue;
    }
    mutability();
  }
  if (displayNameTouched) {
    if (!model.displayName) invalidValue('displayName is required');
    const duplicate = await db.prepare(`SELECT 1 FROM surf_scim_groups
      WHERE lower(display_name)=lower(?) AND id != ?`).bind(model.displayName, id).first();
    if (duplicate) uniqueness();
  }
  const setParts: string[] = [];
  const setArgs: (string | null)[] = [];
  if (displayNameTouched) {
    setParts.push('display_name=?');
    setArgs.push(model.displayName);
  }
  if (externalIdTouched) {
    setParts.push('external_id=?');
    setArgs.push(model.externalId);
  }
  setParts.push('updated_at=?');
  setArgs.push(now);
  const statements = [
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      SELECT ?,NULL,?,'OK',? WHERE EXISTS (SELECT 1 FROM surf_scim_groups WHERE id=?)
      RETURNING correlation_id`).bind(correlation, action, now, id),
    db.prepare(`UPDATE surf_scim_groups SET ${setParts.join(', ')} WHERE id=? ${groupGuard}`)
      .bind(...setArgs, id, ...groupGuardArgs),
    ...memberStatements,
  ];
  const groupIndex = statements.length;
  statements.push(...groupReadStatements(db, id));
  let results;
  try {
    results = await db.batch(statements);
  } catch (error) {
    if (String(error).includes('SCIM_MEMBER_DELETED')) invalidValue('Unknown member');
    if (isUniqueError(error)) uniqueness();
    throw error;
  }
  if (results[0]?.results?.length !== 1) notFound();
  const row = results[groupIndex]?.results?.[0] as GroupRow | undefined;
  if (!row) throw new ScimError(500, undefined, 'Updated group could not be read');
  const memberRows = (results[groupIndex + 1]?.results ?? []) as { value: string; display: string }[];
  return scimJson(groupJson(row, memberRows, origin));
}

async function deleteGroup(db: D1DatabaseSession, id: string, correlation: string) {
  if (!validScimId(id)) notFound();
  const current = await readGroup(db, id);
  if (!current) notFound();
  const now = new Date().toISOString();
  const guard = 'AND EXISTS (SELECT 1 FROM access_events WHERE correlation_id=? AND action=?)';
  const results = await db.batch([
    db.prepare(`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      SELECT ?,NULL,'scim.group.delete','OK',?
      WHERE EXISTS (SELECT 1 FROM surf_scim_groups WHERE id=?)
      RETURNING correlation_id`).bind(correlation, now, id),
    db.prepare(`DELETE FROM surf_scim_group_members WHERE group_id=? ${guard}`).bind(id, correlation, 'scim.group.delete'),
    db.prepare(`DELETE FROM surf_scim_groups WHERE id=? ${guard}`).bind(id, correlation, 'scim.group.delete'),
  ]);
  if (results[0]?.results?.length !== 1) notFound();
  return noContent();
}

async function listGroups(db: D1DatabaseSession, url: URL, origin: string) {
  const filter = groupFilter(url.searchParams.get('filter'));
  const { startIndex, count, offset } = parsePagination(url);
  const excluded = excludeMembers(url);
  const where = filter ? `WHERE ${filter.sql}` : '';
  const args = filter?.args ?? [];
  const totalRow = await db.prepare(`SELECT count(*) AS n FROM surf_scim_groups g ${where}`)
    .bind(...args).first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);
  const resources = [];
  if (count > 0) {
    const rows = (await db.prepare(`SELECT g.id,g.display_name,g.external_id,g.created_at,g.updated_at
      FROM surf_scim_groups g ${where} ORDER BY g.created_at,g.id LIMIT ? OFFSET ?`)
      .bind(...args, count, offset).all<GroupRow>()).results;
    for (const row of rows) resources.push(await groupResource(db, row, origin, { excludeMembers: excluded }));
  }
  return scimJson({
    schemas: [SCHEMA_LIST],
    totalResults: total,
    startIndex,
    itemsPerPage: resources.length,
    Resources: resources,
  });
}

function serviceProviderConfig(origin: string) {
  return {
    schemas: [SCHEMA_SPC],
    patch: { supported: true },
    bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
    filter: { supported: true, maxResults: 100 },
    changePassword: { supported: false },
    sort: { supported: false },
    etag: { supported: false },
    authenticationSchemes: [{
      type: 'oauthbearertoken',
      name: 'OAuth Bearer Token',
      description: 'Authentication scheme using the OAuth Bearer Token Standard',
      primary: true,
    }],
    meta: { resourceType: 'ServiceProviderConfig', location: `${origin}${BASE}/ServiceProviderConfig` },
  };
}

const resourceTypes = (origin: string) => [
  {
    schemas: [SCHEMA_RESOURCE_TYPE],
    id: 'User',
    name: 'User',
    endpoint: '/Users',
    description: 'User Account',
    schema: SCHEMA_USER,
    schemaExtensions: [{ schema: SCHEMA_ENTERPRISE, required: false }],
    meta: { resourceType: 'ResourceType', location: `${origin}${BASE}/ResourceTypes/User` },
  },
  {
    schemas: [SCHEMA_RESOURCE_TYPE],
    id: 'Group',
    name: 'Group',
    endpoint: '/Groups',
    description: 'Group',
    schema: SCHEMA_GROUP,
    meta: { resourceType: 'ResourceType', location: `${origin}${BASE}/ResourceTypes/Group` },
  },
];

const schemaDefinitions = (origin: string) => [
  {
    schemas: [SCHEMA_SCHEMA],
    id: SCHEMA_USER,
    name: 'User',
    description: 'User Account',
    attributes: [
      { name: 'userName', type: 'string', multiValued: false, required: true, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'server' },
      {
        name: 'name', type: 'complex', multiValued: false, required: false, mutability: 'readWrite', returned: 'default',
        subAttributes: [
          { name: 'formatted', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
          { name: 'givenName', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
          { name: 'familyName', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
        ],
      },
      { name: 'displayName', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
      {
        name: 'emails', type: 'complex', multiValued: true, required: false, mutability: 'readWrite', returned: 'default',
        subAttributes: [
          { name: 'value', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
          { name: 'type', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
          { name: 'primary', type: 'boolean', multiValued: false, required: false, mutability: 'readWrite', returned: 'default' },
        ],
      },
      { name: 'title', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
      { name: 'active', type: 'boolean', multiValued: false, required: false, mutability: 'readWrite', returned: 'default' },
      { name: 'externalId', type: 'string', multiValued: false, required: false, caseExact: true, mutability: 'readWrite', returned: 'default' },
    ],
    meta: { resourceType: 'Schema', location: `${origin}${BASE}/Schemas/${encodeURIComponent(SCHEMA_USER)}` },
  },
  {
    schemas: [SCHEMA_SCHEMA],
    id: SCHEMA_ENTERPRISE,
    name: 'EnterpriseUser',
    description: 'Enterprise User',
    attributes: [
      { name: 'employeeNumber', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
      { name: 'department', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
      {
        name: 'manager', type: 'complex', multiValued: false, required: false, mutability: 'readWrite', returned: 'default',
        subAttributes: [
          { name: 'value', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readWrite', returned: 'default' },
        ],
      },
    ],
    meta: { resourceType: 'Schema', location: `${origin}${BASE}/Schemas/${encodeURIComponent(SCHEMA_ENTERPRISE)}` },
  },
  {
    schemas: [SCHEMA_SCHEMA],
    id: SCHEMA_GROUP,
    name: 'Group',
    description: 'Group',
    attributes: [
      { name: 'displayName', type: 'string', multiValued: false, required: true, caseExact: false, mutability: 'readWrite', returned: 'default', uniqueness: 'server' },
      { name: 'externalId', type: 'string', multiValued: false, required: false, caseExact: true, mutability: 'readWrite', returned: 'default' },
      {
        name: 'members', type: 'complex', multiValued: true, required: false, mutability: 'readWrite', returned: 'default',
        subAttributes: [
          { name: 'value', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'immutable', returned: 'default' },
          { name: 'display', type: 'string', multiValued: false, required: false, caseExact: false, mutability: 'readOnly', returned: 'default' },
          { name: '$ref', type: 'reference', multiValued: false, required: false, caseExact: false, mutability: 'readOnly', returned: 'default' },
        ],
      },
    ],
    meta: { resourceType: 'Schema', location: `${origin}${BASE}/Schemas/${encodeURIComponent(SCHEMA_GROUP)}` },
  },
];

function listResponse(resources: unknown[]) {
  return scimJson({
    schemas: [SCHEMA_LIST],
    totalResults: resources.length,
    startIndex: 1,
    itemsPerPage: resources.length,
    Resources: resources,
  });
}

export interface ScimRouteLookup {
  find(method: string, pathname: string): unknown;
  hasPath(pathname: string): boolean;
}

async function dispatch(
  request: Request,
  db: D1DatabaseSession,
  company: Company,
  url: URL,
  correlation: string,
  routes?: ScimRouteLookup,
): Promise<Response> {
  const method = request.method;
  if (routes && !routes.find(method, url.pathname)) {
    if (routes.hasPath(url.pathname)) throw new ScimError(405, undefined, 'Method not allowed');
    notFound();
  }
  if (!url.pathname.startsWith(BASE)) notFound();
  const path = url.pathname.slice(BASE.length);
  const origin = url.origin;

  if (path === '/ServiceProviderConfig') {
    if (method !== 'GET') throw new ScimError(405, undefined, 'Method not allowed');
    return scimJson(serviceProviderConfig(origin));
  }
  if (path === '/ResourceTypes') {
    if (method !== 'GET') throw new ScimError(405, undefined, 'Method not allowed');
    return listResponse(resourceTypes(origin));
  }
  if (path.startsWith('/ResourceTypes/')) {
    if (method !== 'GET') throw new ScimError(405, undefined, 'Method not allowed');
    const id = decodePathSegment(path.slice('/ResourceTypes/'.length));
    const found = resourceTypes(origin).find((entry) => entry.id === id);
    if (!found) notFound();
    return scimJson(found);
  }
  if (path === '/Schemas') {
    if (method !== 'GET') throw new ScimError(405, undefined, 'Method not allowed');
    return listResponse(schemaDefinitions(origin));
  }
  if (path.startsWith('/Schemas/')) {
    if (method !== 'GET') throw new ScimError(405, undefined, 'Method not allowed');
    const id = decodePathSegment(path.slice('/Schemas/'.length));
    const found = schemaDefinitions(origin).find((entry) => entry.id === id);
    if (!found) notFound();
    return scimJson(found);
  }
  if (path === '/Users') {
    if (method === 'GET') return listUsers(db, url, origin);
    if (method === 'POST') return postUser(db, company, request, correlation, origin);
    throw new ScimError(405, undefined, 'Method not allowed');
  }
  if (path === '/Groups') {
    if (method === 'GET') return listGroups(db, url, origin);
    if (method === 'POST') {
      const body = await readScimBody(request);
      return createGroup(db, body, correlation, origin);
    }
    throw new ScimError(405, undefined, 'Method not allowed');
  }
  const userPath = /^\/Users\/([^/]+)$/.exec(path);
  if (userPath) {
    const id = userPath[1]!;
    if (method === 'GET') return getUser(db, id, origin);
    if (method === 'PUT') return putUser(db, company, id, request, correlation, origin);
    if (method === 'PATCH') return patchUserRoute(db, company, id, request, correlation, origin);
    if (method === 'DELETE') return deleteUser(db, id, correlation);
    throw new ScimError(405, undefined, 'Method not allowed');
  }
  const groupPath = /^\/Groups\/([^/]+)$/.exec(path);
  if (groupPath) {
    const id = groupPath[1]!;
    if (method === 'GET') {
      if (!validScimId(id)) notFound();
      const row = await readGroup(db, id);
      if (!row) notFound();
      return scimJson(await groupResource(db, row, origin, { excludeMembers: excludeMembers(url) }));
    }
    if (method === 'PUT') {
      const body = await readScimBody(request);
      return updateGroupPut(db, id, body, correlation, origin);
    }
    if (method === 'PATCH') {
      const body = await readScimBody(request);
      return patchGroup(db, id, body, correlation, origin);
    }
    if (method === 'DELETE') return deleteGroup(db, id, correlation);
    throw new ScimError(405, undefined, 'Method not allowed');
  }
  notFound();
}

export async function scimRoute(
  request: Request,
  db: D1DatabaseSession,
  company: Company,
  url: URL,
  correlation: string,
  routes?: ScimRouteLookup,
  production = true,
): Promise<Response> {
  try {
    const scim = company.scim;
    if (!scim) throw new ScimError(404, undefined, 'SCIM is not configured');
    await authenticate(db, company, request, correlation, production);
    await limitRequests(db, scim);
    return await dispatch(request, db, company, url, correlation, routes);
  } catch (error) {
    if (error instanceof ScimError) return scimErrorResponse(error);
    console.error(JSON.stringify({ correlation, code: 'SCIM_INTERNAL_ERROR' }));
    try {
      const access = describeAccess(request.method, new URL(request.url).pathname);
      await recordRejectedAccess({
        db, correlation, actorId: null, action: access.action, operation: access.operation,
        request, reasonCode: 'SCIM_INTERNAL_ERROR', targetId: access.targetId, targetTable: null,
        uuidOnly: true, scim: true, authenticated: false,
      });
    } catch {
      // Keeping the original 500 response is more important than the audit write.
    }
    return scimErrorResponse(new ScimError(500, undefined, 'Internal SCIM error'));
  }
}
