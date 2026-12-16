import type { Company } from './company.js';
import type { Grant, Viewer } from './external-contract.js';
import { conflict, forbidden, HttpError, json, jsonInput, missing } from './http.js';
import { requestHash, statement, type Context } from './store.js';

const clock="CAST(unixepoch('subsec')*1000 AS INTEGER)";
const activeRun='EXISTS (SELECT 1 FROM surf_company WHERE singleton=1 AND company=? AND run=?)';
export function viewerClients(company:Company,user:string) {
  if (company.mode!=='demo' || company.approvers.includes(user)) return [];
  const now=Date.now();
  return (company.caseClients ?? []).filter(({grant:g,keys})=>g.enabled && g.mode==='delegated'
    && g.viewerId===user && g.expiresAt>now && keys.some(k=>k.expiresAt>now)).map(c=>c.grant);
}

function fingerprint(company:Company,client:string,token:string) {
  return requestHash('case.viewer',[company.id,company.run,client,token]);
}

// The only place a browser is involved. Bind the random credential to the
// current authenticated session, never to an identity sent by the browser.
export async function pairViewer(ctx:Context) {
  const {company,actor}=ctx;
  if (!company || ctx.chat || !company.caseClients?.some(c=>c.grant.mode==='delegated')) missing();
  const body=await jsonInput(ctx.request,['client','action']);
  const grant=viewerClients(company,actor.id).find(g=>g.client===body.client);
  if (!grant || (body.action!=='issue' && body.action!=='revoke')) forbidden();
  const revoke=body.action==='revoke';
  const token='surf_view_v1_'+crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
  const hash=await fingerprint(company,grant.client,token);
  const binding=`SELECT min(?,s.expires_at*1000) expires_at FROM local_sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token=? AND u.id=? AND u.active=1 AND u.authz_version=? AND s.expires_at>unixepoch() AND ${activeRun}`;
  const args=[Math.min(Date.now()+900000,grant.expiresAt),ctx.session,actor.id,actor.authz_version,company.id,company.run];
  const results=await ctx.db.batch<{expires_at:number}>([
    statement(ctx,`INSERT INTO access_events(correlation_id,actor_id,action,reason_code,occurred_at)
      SELECT ?,?,?,?,? WHERE EXISTS (${binding})`,ctx.correlation,actor.id,'case-viewer.'+grant.client,
      revoke?'REVOKED':'ISSUED',new Date().toISOString(),...args),
    revoke ? statement(ctx,`DELETE FROM surf_case_viewers WHERE client_id=? AND user_id=? AND EXISTS (${binding})`,
      grant.client,actor.id,...args)
      : statement(ctx,`INSERT INTO surf_case_viewers(client_id,user_id,session_hash,authz_version,token_hash,expires_at)
        SELECT ?,?,?,?,?,expires_at FROM (${binding}) WHERE expires_at>${clock}
        ON CONFLICT(client_id) DO UPDATE SET user_id=excluded.user_id,session_hash=excluded.session_hash,
          authz_version=excluded.authz_version,token_hash=excluded.token_hash,expires_at=excluded.expires_at
        RETURNING expires_at`,grant.client,actor.id,ctx.session,actor.authz_version,hash,...args),
  ]);
  if (results[0].meta.changes!==1) conflict();
  if (revoke) return json({revoked:true});
  const expiresAt=results[1].results[0]?.expires_at;
  if (!expiresAt) conflict();
  return json({origin:new URL(ctx.request.url).origin,company:company.id,client:grant.client,token,expiresAt});
}

export type BoundViewer=Viewer & {hash:string};
export const validViewer=`SELECT v.expires_at FROM surf_case_viewers v
  JOIN local_sessions s ON s.token=v.session_hash AND s.user_id=v.user_id AND s.expires_at>unixepoch()
  JOIN users u ON u.id=v.user_id AND u.active=1 AND u.authz_version=v.authz_version
  WHERE v.client_id=? AND v.user_id=? AND v.token_hash=? AND v.expires_at>${clock}`;

export async function boundViewer(db:D1DatabaseSession,company:Company,grant:Grant,headers:Headers):Promise<BoundViewer|null> {
  const token=headers.get('x-surf-viewer');
  if (grant.mode==='machine') {
    if (token!==null) forbidden();
    return null;
  }
  const denied=()=>new HttpError(401,'VIEWER_INVALID','本人確認をやり直してください。');
  const user=grant.viewerId;
  if (!user || company.mode!=='demo' || company.approvers.includes(user)
    || !token || !/^surf_view_v1_[a-f0-9]{64}$/.test(token)) throw denied();
  const hash=await fingerprint(company,grant.client,token);
  const expiresAt=await db.prepare(validViewer).bind(grant.client,user,hash).first<number>('expires_at');
  if (!expiresAt) throw denied();
  return {company:company.id,client:grant.client,userId:user,expiresAt,hash};
}
