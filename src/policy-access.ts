import { HttpError } from './http.js';

export const today = "date('now','+9 hours')";
export const eligible = (alias: string) => `${alias}.active=1 AND NOT EXISTS (
  SELECT 1 FROM governance_auditor_grants g LEFT JOIN governance_auditor_revocations r ON r.grant_id=g.id
  WHERE g.user_id=${alias}.id AND r.grant_id IS NULL AND g.granted_at<=strftime('%FT%H:%M:%fZ','now')
    AND g.expires_at>strftime('%FT%H:%M:%fZ','now'))`;
export const staff = "u.role IN ('admin','agent')";
export const latest = `NOT EXISTS (SELECT 1 FROM policy_versions n WHERE n.code=v.code AND n.revision>v.revision)`;
const pending = `d.outcome IS NULL AND w.code IS NULL`;
export const review = `(${staff} AND v.reviewer_id=u.id AND v.author_id<>u.id AND ${pending})`;
// Resolve succession BEFORE testing audience and expiry. Losing access or
// expiring a newer edition must never make an older edition current again.
export const status = `CASE WHEN w.code IS NOT NULL THEN 'withdrawn'
  WHEN d.outcome IS NULL THEN 'pending' WHEN d.outcome<>'approved' THEN d.outcome
  WHEN EXISTS (SELECT 1 FROM policy_versions n JOIN policy_decisions nd ON nd.version_id=n.id
    WHERE n.code=v.code AND n.revision>v.revision AND nd.outcome='approved' AND n.effective<=${today}) THEN 'superseded'
  WHEN v.effective>${today} THEN 'scheduled' WHEN v.expires<${today} THEN 'expired'
  ELSE 'current' END`;
export const audience = `(v.audience='company' OR (v.audience='staff' AND ${staff})
  OR (v.audience='department' AND dept.title=u.department)
  OR (v.audience='group' AND ${staff} AND sg.active=1 AND EXISTS
    (SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.group_id=v.group_id)))`;
export const current = `(${status})='current' AND ${audience}`;
export const readable = `(u.role='admin' OR ${review} OR (${current}))`;
export const policyFrom = (join:string) => `FROM policy_versions v ${join} JOIN users u ON u.id=?
  LEFT JOIN policy_decisions d ON d.version_id=v.id LEFT JOIN policy_withdrawals w ON w.code=v.code
  LEFT JOIN departments dept ON dept.id=v.department_id LEFT JOIN support_groups sg ON sg.id=v.group_id
  WHERE ${eligible('u')}`;
export const from = policyFrom('');

export function damaged(): never {
  throw new HttpError(409,'POLICY_INTEGRITY','原本または本文の整合性を確認できません。');
}

export async function hash(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('');
}
