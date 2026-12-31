import type { Company } from './company.js';
import type { Grant } from './external-contract.js';
import { conflict, HttpError, json, missing } from './http.js';
import { refuseIfStopped, returnAllowedSql, returnState } from './external-stops.js';

export const clock = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
export const run = 'EXISTS (SELECT 1 FROM surf_company WHERE singleton=1 AND company=? AND run=?)';
export const live = `${run} AND ${clock}<?`;

// A zero-row quota insert can mean that the company restarted, not
// necessarily that the caller exhausted its allowance.
export async function requireLive(db:D1DatabaseSession,company:Company,expiresAt:number) {
  if (!await db.prepare(`SELECT 1 WHERE ${live}`).bind(company.id,company.run,expiresAt).first())
    throw new HttpError(503,'COMPANY_NOT_READY','会社設定と連携キーの有効期限を確認してください。');
}

export async function admitCase(db:D1DatabaseSession,company:Company,grant:Grant,perMinute:number,correlation:string) {
  const slot=await db.prepare(`INSERT INTO surf_case_admissions SELECT ?,?,unixepoch() WHERE ${live}
    AND (SELECT count(*) FROM surf_case_admissions WHERE client_id=? AND occurred_at>unixepoch()-60)<?`)
    .bind(correlation,grant.client,company.id,company.run,grant.expiresAt,grant.client,perMinute).run();
  if (slot.meta.changes===1) return;
  await requireLive(db,company,grant.expiresAt);
  throw new HttpError(429,'CASE_LIMIT','呼出上限に達しました。');
}

// Both intakes share a namespace, including terminal records and previously linked cases.
export function reserved(db:D1DatabaseSession,client:string,key:string,source:string,ref:string) {
  return db.prepare(`SELECT 1 FROM surf_draft_operations WHERE client_id=? AND operation_id=?
    UNION ALL SELECT 1 FROM surf_request_drafts WHERE source=? AND external_ref=?
    UNION ALL SELECT 1 FROM surf_proposal_operations WHERE client_id=? AND operation_id=?
    UNION ALL SELECT 1 FROM surf_incident_proposals WHERE source=? AND external_ref=?
    UNION ALL SELECT 1 FROM surf_case_links WHERE source=? AND external_ref=?`)
    .bind(client,key,source,ref,client,key,source,ref,source,ref).first();
}

// This rejection has already been recorded in the endpoint's bounded audit.
// Throwing would also charge the legacy summary's anonymous failure window.
export function rejected(correlation:string,result:unknown,message:string) {
  const limited=result!=='CLIENT_INVALID';
  const response=json({schemaVersion:1,correlationId:correlation,code:limited?'CLIENT_LIMIT':'CLIENT_INVALID',
    message:limited?'認証の試行上限に達しました。':message},limited?429:401);
  if (limited) response.headers.set('retry-after','60');
  return response;
}

// Check the startup binding and credential deadline when authorizing the
// negative result. A stale query is never a successful empty receipt.
export async function emptyLookup(db:D1DatabaseSession,company:Company,grant:Grant,correlation:string,
  receipt:string,id?:string) {
  const args=[company.id,company.run,grant.expiresAt];
  const allowed=returnAllowedSql('case',grant.client);
  if (id) {
    const [open,stopState]=await db.batch([
      db.prepare(`SELECT 1 WHERE ${live} AND ${allowed.sql}`).bind(...args,...allowed.args),
      returnState(db,'case',grant.client),
    ]);
    if (!open.results.length) {
      refuseIfStopped(stopState);
      conflict();
    }
    missing();
  }
  const [audit,stopState]=await db.batch([
    db.prepare(`${receipt} SELECT ?,?,'read',NULL,'EMPTY',? WHERE ${live} AND ${allowed.sql}`)
      .bind(correlation,grant.client,grant.purpose,...args,...allowed.args),
    returnState(db,'case',grant.client),
  ]);
  if (audit.meta.changes!==1) {
    refuseIfStopped(stopState);
    conflict();
  }
}
