import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';
import { digest } from './integrations/shared.js';

type Person = {id:string; role:string; active:number; manager_id:string|null; department:string|null; version:number; issuer:string};
const action='directory.entra.sync';

function normalize(input:unknown) {
  if (!Array.isArray(input) || !input.length || input.length>100) invalid('同期は1〜100件で指定してください。');
  const seen=new Set<string>();
  return input.map(row=>{
    if (!row || typeof row!=='object' || Array.isArray(row) ||
        Object.keys(row).some(k=>!['externalId','active','department','managerExternalId'].includes(k)) ||
        typeof row.active!=='boolean') invalid('同期属性を確認してください。');
    const externalId=field(row.externalId,'外部ID',80);
    if (seen.has(externalId)) invalid('外部IDが重複しています。');
    seen.add(externalId);
    return {externalId,active:Boolean(row.active),
      department:row.department===null?null:field(row.department,'部署',80),
      managerExternalId:row.managerExternalId===null?null:field(row.managerExternalId,'上長外部ID',80)};
  }).sort((a,b)=>a.externalId.localeCompare(b.externalId));
}

async function receipt(ctx:Context,result:{targetId:string;replay:boolean}) {
  const run=await statement(ctx,`SELECT r.summary,r.applied_at,
    (SELECT COUNT(*) FROM surf_routing_resets WHERE sync_event=r.event_id) AS held
    FROM surf_entra_runs r JOIN operations o ON o.event_id=r.event_id
    WHERE o.target_id=? AND o.action=?`,result.targetId,action).first<{summary:string;applied_at:string;held:number}>();
  if (!run) return conflict();
  return json({...result,...JSON.parse(run.summary),appliedAt:run.applied_at,held:run.held});
}

// Local synthetic feed. Only pre-bound identities are writable. There is
// no implicit role assignment, account restoration or name-based matching.
export async function entraSync(ctx:Context) {
  const links=new Map(Object.entries(ctx.company?.entraLinks??{}));
  if (ctx.company?.mode!=='demo' || !links.size) return missing();
  if (ctx.actor.role!=='admin') forbidden();
  const body=await jsonInput(ctx.request,['company','revision','users','dryRun','preview']);
  if (body.company!==ctx.company.id) return invalid('同期先の会社が一致しません。');
  if (typeof body.dryRun!=='boolean') invalid('試行の有無を指定してください。');
  const revision=integer(body.revision,1,Number.MAX_SAFE_INTEGER);
  const entries=normalize(body.users);
  const input=[body.company,revision,entries,body.preview];
  if (!body.dryRun) {
    const prior=await replayed(ctx,action,input);
    if (prior) return receipt(ctx,prior);
  }
  const last=await statement(ctx,'SELECT COALESCE(MAX(revision),0) latest FROM surf_entra_runs').first<number>('latest');
  if (revision<=(last??0)) conflict();
  const people=await rows<Person>(statement(ctx,'SELECT id,role,active,manager_id,department,version,issuer FROM users ORDER BY id'));
  const after=new Map(people.map(p=>[p.id,{...p}]));
  const bound=await rows<{external_id:string;user_id:string}>(statement(ctx,'SELECT * FROM surf_entra_bindings'));
  if (bound.some(b=>links.get(b.external_id)!==b.user_id)) invalid('外部IDの対応表に変更があります。');
  const warnings:{id:string;code:string}[]=[];
  const imports=entries.map(entry=>{
    const user=after.get(links.get(entry.externalId)??'');
    if (!user || user.role==='admin' || user.id==='surf-assist') return invalid('対象外の利用者です。');
    if (user.issuer === 'urn:surf:deleted') {
      throw new HttpError(409, 'USER_ERASED', '削除済みの利用者は同期で復帰・変更できません。');
    }
    if (!user.active && entry.active) invalid('無効な利用者の復帰は管理者が確認してください。');
    user.active=Number(entry.active);
    user.department=entry.department;
    return {entry,user};
  });
  for (const {entry,user} of imports) {
    const manager=after.get(links.get(entry.managerExternalId??'')??'');
    if (manager?.id===ctx.actor.id || manager?.id==='surf-assist') invalid('この上長は指定できません。');
    if (manager===user) invalid('本人を上長に指定できません。');
    user.manager_id=user.active && manager?.active && ['agent','admin'].includes(manager.role) ? manager.id : null;
    if (user.active && !user.manager_id) warnings.push({id:user.id,code:entry.managerExternalId?'MANAGER_UNAVAILABLE':'MANAGER_MISSING'});
  }
  const disabled=people.filter(p=>p.active && !after.get(p.id)!.active).map(p=>p.id);
  for (const p of after.values()) {
    if (p.manager_id && disabled.includes(p.manager_id)) {
      p.manager_id=null;
      warnings.push({id:p.id,code:'MANAGER_DISABLED'});
    }
  }
  const departments=people.filter(p=>p.department!==after.get(p.id)!.department).map(p=>p.id);
  const managers=people.filter(p=>p.manager_id!==after.get(p.id)!.manager_id).map(p=>p.id);
  const changed=[...new Set([...departments,...managers,...disabled])].map(id=>after.get(id)!);
  for (const p of changed) {
    const seen=new Set<string>();
    let cursor:Person|undefined=p;
    while (cursor) {
      if (seen.has(cursor.id)) invalid('上長関係が循環しています。');
      seen.add(cursor.id);
      cursor=after.get(cursor.manager_id??'');
    }
  }
  const changes=changed.map(p=>({id:p.id,department:p.department,managerId:p.manager_id,active:!!p.active}));
  const preview=await digest(JSON.stringify([body.company,revision,entries,last,people,[...links],changes]));
  const summary={revision,received:entries.length,changed:changes.length,disabled:disabled.length,warnings,changes};
  if (body.dryRun) return json({...summary,preview,dryRun:true});
  if (body.preview!==preview) conflict();
  const result=await commit(ctx,{
    action,target:crypto.randomUUID(),input,
    gate:`SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin'
      AND (SELECT COALESCE(MAX(revision),0) FROM surf_entra_runs)=?
      AND (SELECT COUNT(*) FROM users)=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) j LEFT JOIN users a ON a.id=json_extract(j.value,'$.id')
        WHERE a.id IS NULL OR a.version<>json_extract(j.value,'$.version') OR a.active<>json_extract(j.value,'$.active')
        OR a.role<>json_extract(j.value,'$.role') OR a.manager_id IS NOT json_extract(j.value,'$.manager_id')
        OR a.department IS NOT json_extract(j.value,'$.department'))`,
    gateArgs:[ctx.actor.id,last,people.length,JSON.stringify(people)],
    detail:"json_object('revision',?,'changed',?,'disabled',?,'warnings',?)",
    detailArgs:[revision,changes.length,disabled.length,warnings.length],
    write:(event,at)=>{
      const writes=[statement(ctx,`INSERT INTO surf_entra_runs SELECT ?,?,?,? WHERE ${committed}`,
        revision,event,JSON.stringify(summary),at,event)];
      for (const [external,local] of links) {
        // An erased person must not gain a link again: it would keep the row forever.
        if (after.has(local) && after.get(local)!.issuer !== 'urn:surf:deleted' && !bound.some(b=>b.external_id===external))
          writes.push(statement(ctx,`INSERT INTO surf_entra_bindings SELECT ?,? WHERE ${committed}`,external,local,event));
      }
      for (const title of new Set(changed.map(p=>p.department))) if (title) {
        writes.push(statement(ctx,`INSERT INTO departments(id,title,created_at,updated_at)
          SELECT ?,?,?,? WHERE ${committed} ON CONFLICT(title) DO NOTHING`,crypto.randomUUID(),title,at,at,event));
      }
      for (const p of changed) {
        writes.push(statement(ctx,`UPDATE users SET department=?,manager_id=?,active=?,version=version+1,
          updated_at=? WHERE id=? AND ${committed}`,
          p.department,p.manager_id,p.active,at,p.id,event));
        if (managers.includes(p.id)) {
          writes.push(statement(ctx,`DELETE FROM catalog_managers WHERE user_id=? AND ${committed}`,p.id,event));
          if (p.manager_id) writes.push(statement(ctx,`INSERT INTO catalog_managers SELECT ?,? WHERE ${committed}`,p.id,p.manager_id,event));
        }
      }
      const inactive=JSON.stringify(disabled);
      writes.push(statement(ctx,`UPDATE departments SET head_user_id=NULL,updated_at=?,version=version+1
        WHERE head_user_id IN (SELECT value FROM json_each(?)) AND ${committed}`,at,inactive,event));
      writes.push(statement(ctx,`INSERT INTO surf_routing_resets
        SELECT id,version,CASE WHEN requester_id IN (SELECT value FROM json_each(?)) THEN 'department' ELSE 'manager' END,?,?
        FROM surf_pending_managers WHERE (requester_id IN (SELECT value FROM json_each(?))
          OR nominated IN (SELECT value FROM json_each(?))) AND requester_id NOT IN (SELECT value FROM json_each(?))
          AND ${committed}`,
        JSON.stringify(departments),at,event,JSON.stringify([...departments,...managers]),inactive,inactive,event));
      // Stop other open routes when the applicant or a fixed approver is disabled.
      writes.push(statement(ctx,`UPDATE catalog_requests SET state='returned',workflow_state=CASE
        WHEN route_json IS NOT NULL THEN 'returned' END,step_index=NULL,version=version+1,updated_at=?
        WHERE state IN ('manager','owner') AND workflow_state IS NOT 'routing' AND (
          requester_id IN (SELECT value FROM json_each(?)) OR
          (route_json IS NULL AND requester_id IN (SELECT value FROM json_each(?))) OR
          manager_id IN (SELECT value FROM json_each(?)) OR owner_id IN (SELECT value FROM json_each(?)) OR
          EXISTS (SELECT 1 FROM json_each(route_json,'$.steps') s WHERE json_extract(s.value,'$.approver_id')
            IN (SELECT value FROM json_each(?)))) AND ${committed}`,
        at,inactive,JSON.stringify(managers),inactive,inactive,inactive,event));
      return writes;
    },
  });
  return receipt(ctx,result);
}
