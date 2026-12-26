import type { Company, OidcConfig } from './company.js';
import { invalid } from './http.js';

export type UserIdentityStatus = 'unlinked' | 'linked' | 'other';
export type UserIdentityInput = 'oid' | 'sub';

export interface ResolvedUserIdentity {
  issuer: string;
  subject: string;
  externalId: string;
}

export interface UserIdentityView {
  status: UserIdentityStatus;
  external_id: string | null;
  managed_by_scim: boolean;
  input: UserIdentityInput;
  editable: boolean;
  reason_required: boolean;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function identityInput(oidc: OidcConfig): UserIdentityInput {
  return oidc.subjectClaim === 'oid_tid' ? 'oid' : 'sub';
}

export function resolveUserIdentity(oidc: OidcConfig, value: unknown): ResolvedUserIdentity {
  if (oidc.subjectClaim === 'oid_tid' && !oidc.tenantId) {
    invalid('この会社では OIDC の tenantId が未設定のため、oid の固有IDを紐付けできません。');
  }
  if (typeof value !== 'string') invalid('IdPの固有IDを入力してください。');
  const text = value.trim();
  if (!text) invalid('IdPの固有IDを入力してください。');
  if (CONTROL.test(text)) invalid('IdPの固有IDに制御文字は指定できません。');
  if (text.length > 255) invalid('IdPの固有IDは255文字以内で入力してください。');
  if (oidc.subjectClaim === 'oid_tid') {
    if (!GUID.test(text)) invalid('IdPの固有IDは GUID の形式で入力してください。');
    const externalId = text.toLowerCase();
    return { issuer: oidc.issuer, subject: `${oidc.tenantId}:${externalId}`, externalId };
  }
  return { issuer: oidc.issuer, subject: text, externalId: text };
}

export function userIdentityStatus(
  company: Company | undefined,
  issuer: unknown,
): UserIdentityStatus {
  if (issuer === 'urn:surf:local') return 'unlinked';
  if (company?.oidc && issuer === company.oidc.issuer) return 'linked';
  return 'other';
}

export function displayExternalId(oidc: OidcConfig | undefined, subject: unknown): string | null {
  if (typeof subject !== 'string') return null;
  if (oidc?.subjectClaim === 'oid_tid' && oidc.tenantId &&
      subject.startsWith(oidc.tenantId + ':')) {
    return subject.slice(oidc.tenantId.length + 1);
  }
  return subject;
}

export async function scimUsersTableExists(db: D1DatabaseSession): Promise<boolean> {
  return Boolean(await db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'surf_scim_users'",
  ).first());
}

export async function userManagedByScim(
  db: D1DatabaseSession,
  company: Company | undefined,
  userId: string,
): Promise<boolean> {
  if (!company?.scim) return false;
  if (!await scimUsersTableExists(db)) return false;
  const row = await db.prepare(`SELECT 1 FROM surf_scim_users
    WHERE user_id = ? AND deleted_at IS NULL LIMIT 1`).bind(userId).first();
  return Boolean(row);
}

export async function describeUserIdentity(
  db: D1DatabaseSession,
  company: Company,
  user: Record<string, unknown>,
  actorId: string,
): Promise<UserIdentityView> {
  const oidc = company.oidc!;
  const userId = String(user.id ?? '');
  const status = userIdentityStatus(company, user.issuer);
  const managedByScim = await userManagedByScim(db, company, userId);
  return {
    status,
    external_id: status === 'unlinked' ? null : displayExternalId(oidc, user.subject),
    managed_by_scim: managedByScim,
    input: identityInput(oidc),
    editable: userId !== actorId && userId !== 'surf-assist' && !managedByScim,
    reason_required: status !== 'unlinked',
  };
}
