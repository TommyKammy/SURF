import { conflict, forbidden, json, jsonInput, missing } from './http.js';
import { commit, committed, replayed, requestHash, statement, type Context } from './store.js';
import { clock, run } from './external-intake.js';
import { auditorGrantFor } from './governance.js';

// This is an additional restriction on ordinary ACLs, never a grant of case
// visibility. It is repeated during the final audit of every request page.
export const transferAllowed = `NOT EXISTS (
  SELECT 1 FROM surf_request_read_holds h WHERE h.request_id=c.id AND NOT EXISTS (
    SELECT 1 FROM surf_request_read_releases a JOIN users p ON p.id=h.requester_id
    WHERE a.request_id=h.request_id AND a.client=? AND a.source=? AND a.viewer=? AND a.coverage=?
      AND a.authz=p.authz_version))`;

const hold = `FROM surf_request_read_holds h JOIN users u ON u.id=h.requester_id AND u.active=1
  JOIN departments d ON d.title=u.department AND d.title<>''
  JOIN users admin ON admin.id=? AND admin.active=1 AND admin.role='admin'
  WHERE h.request_id=? AND h.requester_id<>admin.id AND ${run}`;

type Entry = {department:string;version:number;authz:number;groupId:string;sources:string;released:string};
async function review(ctx:Context,id:string) {
  const company=ctx.company;
  if (!company?.caseClients?.length || ctx.actor.role!=='admin' || ctx.chat) return;
  const row=await statement(ctx,`SELECT u.department,h.version,u.authz_version authz,
    (SELECT v.fulfillment_group_id FROM catalog_revisions v JOIN (
      SELECT item_id,catalog_revision FROM catalog_requests WHERE id=?
      UNION SELECT item_id,catalog_revision FROM surf_manager_queue WHERE id=?
    ) r ON r.item_id=v.item_id AND r.catalog_revision=v.revision LIMIT 1) groupId,
    (SELECT json_group_array(source) FROM surf_case_links WHERE kind='request' AND target_id=h.request_id) sources,
    (SELECT json_group_array(json_array(client,source,viewer,coverage)) FROM surf_request_read_releases
      WHERE request_id=h.request_id AND authz=u.authz_version) released ${hold}`,
    id,id,ctx.actor.id,id,company.id,company.run).first<Entry>();
  if (!row || await auditorGrantFor(ctx.db,ctx.actor.id)) return;
  const sources:string[]=JSON.parse(row.sources);
  const released:string[][]=JSON.parse(row.released);
  const clients=company.caseClients.flatMap(({grant:g,keys})=>{
    const expiresAt=Math.min(g.expiresAt,Math.max(...keys.map(k=>k.expiresAt)));
    if (!g.enabled || expiresAt<=Date.now() || !g.scopes.includes('request.read') || !g.groups.includes(row.groupId)
      || (g.coverage==='linked' && !sources.includes(g.source))) return [];
    const viewer=g.viewerId ?? '';
    const approved=released.some(([c,s,v,k])=>c===g.client && s===g.source && v===viewer && k===g.coverage);
    return [{client:g.client,source:g.source,viewer,coverage:g.coverage,approved,expiresAt}];
  });
  if (!clients.length) return;
  const revision=await requestHash('case.transfer',[company.run,id,row.version,row.authz,clients]);
  return {revision,clients,row};
}

export async function withReadReview(ctx:Context,id:string,response:Response) {
  const info=await review(ctx,id);
  if (!info) return response;
  const data=await response.json<{request:Record<string,unknown>}>();
  data.request.readReview={revision:info.revision,department:info.row.department,
    clients:info.clients.map(({client,source,viewer,approved})=>({client,source,viewer,approved}))};
  return json(data);
}

export async function decideReadReview(ctx:Context,id:string) {
  const company=ctx.company;
  if (!company?.caseClients?.length) missing();
  if (ctx.actor.role!=='admin' || ctx.chat) forbidden();
  const {client,revision,decision}=await jsonInput(ctx.request,['client','revision','decision']);
  if (decision!=='approve' && decision!=='revoke') forbidden();
  const action='case.transfer.'+decision;
  const input=[id,client,revision];
  const previous=await replayed(ctx,action,input);
  if (previous) return json(previous);
  const info=await review(ctx,id);
  const target=info?.clients.find(c=>c.client===client);
  if (!info || !target || info.revision!==revision || target.approved!==(decision==='revoke')) conflict();
  const result=await commit(ctx,{action,target:id,input,
    gate:`SELECT 1 ${hold} AND h.version=? AND u.authz_version=? AND ${clock}<?
      AND NOT EXISTS (SELECT 1 FROM governance_auditor_grants g WHERE g.user_id=admin.id
        AND g.id=(SELECT id FROM governance_auditor_grants WHERE user_id=admin.id ORDER BY granted_at DESC,id DESC LIMIT 1)
        AND g.granted_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
        AND NOT EXISTS (SELECT 1 FROM governance_auditor_revocations WHERE grant_id=g.id))`,
    gateArgs:[ctx.actor.id,id,company.id,company.run,info.row.version,info.row.authz,target.expiresAt],
    detail:'?',detailArgs:[JSON.stringify({client,source:target.source,viewer:target.viewer,coverage:target.coverage,version:info.row.version})],
    write:event=>[
      statement(ctx,`UPDATE surf_request_read_holds SET version=version+1 WHERE request_id=? AND ${committed}`,id,event),
      statement(ctx,`DELETE FROM surf_request_read_releases WHERE request_id=? AND client=? AND ${committed}`,id,target.client,event),
      ...(decision==='approve' ? [statement(ctx,`INSERT INTO surf_request_read_releases
        (request_id,client,source,viewer,coverage,authz,event_id) SELECT ?,?,?,?,?,?,? WHERE ${committed}`,
        id,target.client,target.source,target.viewer,target.coverage,info.row.authz,event,event)] : []),
    ],
  });
  return json(result);
}
