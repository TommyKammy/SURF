import {ticketParticipant} from './company.js';
import type {FulfillmentPlan} from './fulfillment.js';
import {choice,conflict,field,forbidden,integer,invalid,json,jsonInput,missing} from './http.js';
import {activeActor,commit,committed,replayed,rows,staffTicket,statement,visibleTicket,type Context} from './store.js';
import {noteWrite,reasonRecorded} from './audit-notes.js';

const kinds=['pc','mobile','peripheral'] as const;
const singles=new Map([['trial-laptop','pc'],['trial-mobile','mobile'],['trial-peripheral','peripheral']]);

// Create the lines inside the approval batch. Each line has exactly one
// receipt task. A single-device request also has a separate preparation task.
export function loanLines(ctx:Context,item:string,group:string|null,method:unknown,plan:FulfillmentPlan|null) {
  if (!ctx.company?.contractorDemo || (!singles.has(item) && item!=='trial-starter')) return [];
  if (!plan || group!=='helpdesk' || (method!=='発送' && method!=='手渡し')) conflict();
  const single=singles.get(item);
  const keys=single ? ['handoff'] : kinds.filter(k=>plan.tasks.some(task=>task.key===k));
  if (!keys.length || (single && !plan.tasks.some(task=>task.key==='prepare' && task.groupId===group))) conflict();
  return keys.map(key=>{
    const task=plan.tasks.find(t=>t.key===key && t.groupId===group);
    if (!task) conflict();
    return {kind:single ?? key,task:task.id,method};
  });
}

export function loanGate(alias:string) {
  return ` AND NOT EXISTS (SELECT 1 FROM surf_pending_loans pending
    WHERE pending.parent=${alias}.id OR pending.task=${alias}.id)`;
}

export function unlockedAsset(ctx:Context,alias='a') {
  return ctx.company ? ` AND NOT EXISTS (SELECT 1 FROM surf_loans loan
    WHERE loan.asset_id=${alias}.id AND loan.state<>'withdrawn')
    AND NOT EXISTS (SELECT 1 FROM surf_borrowed pair WHERE pair.id=${alias}.id)
    AND NOT EXISTS (SELECT 1 FROM surf_equipment p WHERE p.asset_id=${alias}.id
      AND (${alias}.status='retired' OR (${alias}.status='maintenance' AND ${alias}.assigned_user_id IS NULL)))` : '';
}

type Line={
  kind:string; method:string; state:'waiting'|'reserved'|'shipped'|'received'|'withdrawn';
  version:number; asset_id:string|null; asset_tag:string|null; product:string|null;
  requester_id:string; status:string; substitute:number; beneficiary_active:number; staff:number; own:number;
};
const scope=`FROM surf_loans l JOIN catalog_requests r ON r.id=l.request_id
  JOIN tickets t ON t.id=l.parent JOIN users beneficiary ON beneficiary.id=t.requester_id
  JOIN users u ON ${activeActor}
  LEFT JOIN assets a ON a.id=l.asset_id LEFT JOIN surf_equipment p ON p.asset_id=a.id
  WHERE l.parent=? AND t.group_id='helpdesk' AND t.merged_into_id IS NULL
    AND r.ticket_id=t.id AND r.requester_id=t.requester_id AND r.state='approved'
    AND ${visibleTicket} AND ${ticketParticipant(true,'u.id')}`;

async function readLines(ctx:Context,id:string) {
  return rows<Line>(statement(ctx,`SELECT l.kind,l.method,l.state,l.version,l.asset_id,a.asset_tag,p.product,
    EXISTS(SELECT 1 FROM surf_borrowed b WHERE b.id=a.id) AS substitute,
    t.requester_id,t.status,beneficiary.active AS beneficiary_active,
    (${staffTicket} AND u.id<>t.requester_id) AS staff, (u.id=t.requester_id) AS own
    ${scope} ORDER BY l.kind`,ctx.actor.id,id));
}

function actions(line:Line) {
  const open=['open','pending'].includes(line.status);
  if (line.own && open && (line.state==='shipped' || (line.state==='reserved' && line.method==='手渡し'))) return ['receive'];
  if (!line.staff) return [];
  if (line.state==='received' && !open && !line.substitute) return ['withdraw'];
  if (!open) return [];
  if (line.state==='waiting' && line.beneficiary_active) return ['reserve'];
  if (line.state==='reserved') return line.method==='発送' && line.beneficiary_active ? ['ship','cancel'] : ['cancel'];
  if (line.state==='shipped') return ['recover'];
  return [];
}

export async function loanDetail(ctx:Context,id:string) {
  if (!ctx.company?.contractorDemo) return;
  const lines=await readLines(ctx,id);
  if (!lines.length) return;
  return Promise.all(lines.map(async line=>{
    const modes=actions(line);
    const stock=modes.includes('reserve') ? await rows(statement(ctx,`SELECT f.asset_tag,f.product,f.location
      FROM surf_free_equipment f JOIN tickets t ON t.group_id=f.group_id
      JOIN users u ON ${activeActor} WHERE t.id=? AND f.kind=? AND ${staffTicket}
        AND ${ticketParticipant(true,'u.id')} AND t.requester_id<>u.id
      ORDER BY f.asset_tag LIMIT 25`,ctx.actor.id,id,line.kind)) : undefined;
    const showAsset=line.staff || line.state==='received' || modes.includes('receive');
    return {kind:line.kind,method:line.method,state:line.state,version:line.version,modes,stock,
      ...(showAsset ? {tag:line.asset_tag,product:line.product} : {})};
  }));
}

const next={reserve:'reserved',ship:'shipped',cancel:'waiting',recover:'waiting',receive:'received',withdraw:'withdrawn'} as const;
type Stock={id:string; version:number; asset_tag:string; status:string; assigned_user_id:string|null};

export async function moveEquipment(ctx:Context,id:string) {
  if (!ctx.company?.contractorDemo) return missing();
  const body=await jsonInput(ctx.request,['kind','mode','version','assetTag','reason','location']);
  const kind=choice(body.kind,kinds);
  const mode=choice(body.mode,['reserve','ship','cancel','recover','receive','withdraw'] as const);
  const version=integer(body.version,1,2147483647);
  const tag=mode==='reserve'?field(body.assetTag,'資産ID',40):null;
  const reason=['cancel','recover','withdraw'].includes(mode)?field(body.reason,'確認理由',400):null;
  const location=mode==='receive'||mode==='withdraw'?field(body.location,'設置・保管場所',200):null;
  if ((tag===null && body.assetTag!==undefined) || (reason===null && body.reason!==undefined) ||
      (location===null && body.location!==undefined)) invalid('操作に不要な項目が含まれています。');
  const input=[id,kind,mode,version,tag,reason,location];
  const action='equipment.'+mode;
  const line=(await readLines(ctx,id)).find(x=>x.kind===kind);
  if (!line) return missing();
  if (mode==='receive' ? !line.own : !line.staff) forbidden();
  const replay=await replayed(ctx,action,input);
  if (replay) return json(replay);
  if (version!==line.version || !actions(line).includes(mode)) conflict();
  const asset=await statement(ctx,`SELECT a.id,a.version,a.asset_tag,a.status,a.assigned_user_id
    FROM assets a WHERE a.group_id='helpdesk' AND ${tag ? 'a.asset_tag=?' : 'a.id=?'}`,tag ?? line.asset_id).first<Stock>();
  if (!asset) conflict();
  const released=mode==='cancel'||mode==='recover';
  const to=next[mode];
  const status=mode==='receive'?'in_use':mode==='withdraw'?'maintenance':'in_stock';
  const assignee=mode==='receive'?line.requester_id:null;
  const result=await commit(ctx,{
    action,target:id,input,
    gate:`SELECT 1 ${scope}
      AND l.kind=? AND l.version=? AND l.state=? AND l.method=? AND t.status=? AND t.requester_id=?
      AND ${mode==='receive' ? "u.id=t.requester_id AND nullif(trim(u.department),'') IS NOT NULL" :
        `u.id<>t.requester_id AND ${staffTicket}`}
      ${released || mode==='withdraw' ? '' : 'AND beneficiary.active=1'}
      AND ${mode==='reserve'
        ? `EXISTS (SELECT 1 FROM surf_free_equipment f WHERE f.id=? AND f.version=? AND f.kind=l.kind AND f.group_id=t.group_id)`
        : `a.id=? AND a.version=? AND a.group_id=t.group_id AND p.kind=l.kind
           AND NOT EXISTS (SELECT 1 FROM surf_borrowed b WHERE b.id=a.id) AND
           ${mode==='withdraw' ? "a.status='in_use' AND a.assigned_user_id=t.requester_id" :
             "a.status='in_stock' AND a.assigned_user_id IS NULL"}`}`,
    gateArgs:[ctx.actor.id,id,kind,version,line.state,line.method,line.status,line.requester_id,asset.id,asset.version],
    detail:`json_object('assetId',?,'kind',?,'from',?,'to',?,
      'locationChanged',json(CASE WHEN ? IS NOT NULL AND (SELECT location FROM assets WHERE id=?) IS NOT ?
        THEN 'true' ELSE 'false' END),
      'departmentChanged',json(CASE WHEN ? = 1
        AND coalesce((SELECT department FROM surf_equipment WHERE asset_id=?),'')
          IS NOT coalesce((SELECT department FROM users WHERE id=?),'')
        THEN 'true' ELSE 'false' END),
      'assignedDepartment',(SELECT department FROM users WHERE id=?)${reasonRecorded(reason ?? '')})`,
    detailArgs:[asset.id,kind,line.state,to,location,asset.id,location,
      mode==='receive'?1:0,asset.id,assignee,assignee],
    write:(event,at)=>[
      statement(ctx,`UPDATE surf_loans SET state=?,asset_id=?,version=version+1,last_event=?,updated_at=?
        WHERE parent=? AND kind=? AND ${committed}`,to,released?null:asset.id,event,at,id,kind,event),
      statement(ctx,`UPDATE assets SET status=?,assigned_user_id=?,location=coalesce(?,location),updated_at=?,version=version+1
        WHERE id=? AND ${committed}`,status,assignee,location,at,asset.id,event),
      ...(mode==='receive'?[statement(ctx,`UPDATE surf_equipment SET department=(SELECT department FROM users WHERE id=?)
        WHERE asset_id=? AND ${committed}`,assignee,asset.id,event)]:[]),
      statement(ctx,`INSERT INTO asset_history(id,asset_id,kind,actor_id,event_id,from_status,to_status,
        from_user_id,to_user_id,detail,occurred_at) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${committed}`,
        crypto.randomUUID(),asset.id,assignee || mode==='withdraw'?'assigned':'updated',ctx.actor.id,event,
        asset.status,status,asset.assigned_user_id,assignee,JSON.stringify({movement:mode}),at,event),
      ...noteWrite(ctx,event,at,reason ?? ''),
    ],
  });
  return json(result);
}
