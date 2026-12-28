import {parseCsv} from './assets.js';
import {contractAuditorClear} from './asset-contracts.js';
import {ticketParticipant} from './company.js';
import {recordExport} from './export-audit.js';
import {choice,field,forbidden,integer,invalid,json,jsonInput,missing} from './http.js';
import {ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT} from './input-limits.js';
import {activeActor,commit,committed,replayed,rows,statement,type Context} from './store.js';
import {noteWrite,reasonRecorded} from './audit-notes.js';

export const ownerAccess=`${activeActor} AND ${contractAuditorClear} AND ${ticketParticipant(true,'u.id')}`;
export const adminAccess=`${ownerAccess} AND u.role='admin'`;

export async function mine(ctx:Context){
  if(!ctx.company) return;
  return rows(statement(ctx,`SELECT r.campaign,r.asset,r.revision,r.asset_tag,r.location,c.title,
      (SELECT m.kind FROM surf_count_mail m WHERE m.campaign=r.campaign AND m.asset=r.asset
        AND m.revision=r.revision AND m.recipient=u.id ORDER BY m.sent DESC LIMIT 1) AS mail
    FROM assets a JOIN users u ON ${ownerAccess} AND a.assigned_user_id=u.id
    JOIN surf_count_items i ON i.asset=a.id JOIN surf_counts c ON c.id=i.campaign AND c.closed IS NULL
    JOIN surf_count_review r ON r.asset=i.asset AND r.campaign=c.id
    WHERE r.state='waiting' ORDER BY r.asset_tag LIMIT 100`,ctx.actor.id));
}

export async function startCount(ctx:Context) {
  const body=await jsonInput(ctx.request,['title']);
  const title=field(body.title,'棚卸名',100);
  const id=crypto.randomUUID();
  return json(await commit(ctx,{
    action:'inventory.open',target:id,input:[title],
    gate:`SELECT 1 FROM users u WHERE ${adminAccess} AND NOT EXISTS(SELECT 1 FROM surf_counts WHERE closed IS NULL)
      AND EXISTS(SELECT 1 FROM assets WHERE category='device' AND status<>'retired')`,gateArgs:[ctx.actor.id],
    write:(event,now)=>[
      statement(ctx,`INSERT INTO surf_counts(id,title,opened,created_by) SELECT ?,?,?,? WHERE ${committed}`,id,title,now,event,event),
      statement(ctx,`INSERT INTO surf_count_items(campaign,asset,baseline,expected,status,last_event)
        SELECT ?,id,snapshot,snapshot,initial,? FROM surf_count_live
        WHERE category='device' AND status<>'retired' AND ${committed}`,id,event,event),
    ],
  }));
}

export async function finishCount(ctx:Context) {
  const body=await jsonInput(ctx.request,['campaign']);
  const id=field(body.campaign,'棚卸',40);
  return json(await commit(ctx,{
    action:'inventory.close',target:id,input:[id],
    gate:`SELECT 1 FROM users u JOIN surf_counts c ON c.id=? AND c.closed IS NULL
      WHERE ${adminAccess} AND NOT EXISTS(SELECT 1 FROM surf_count_review r WHERE r.campaign=c.id
        AND (r.state NOT IN ('confirmed','verified') OR r.issue IS NOT NULL))`,gateArgs:[id,ctx.actor.id],
    write:(event,now)=>[statement(ctx,`UPDATE surf_counts SET closed=?,closed_by=? WHERE id=? AND ${committed}`,
      now,event,id,event)],
  }));
}

export async function checkItem(ctx:Context) {
  const body=await jsonInput(ctx.request,['campaign','asset','revision','mode','note','version']);
  const campaign=field(body.campaign,'棚卸',40),asset=field(body.asset,'資産',40);
  const revision=integer(body.revision,1,2147483647);
  const mode=choice(body.mode,['confirm','report','verify','refresh'] as const);
  const own=mode==='confirm'||mode==='report';
  if(!own && ctx.actor.role!=='admin')forbidden();
  const version=own?null:integer(body.version,1,2147483647);
  const note=mode==='confirm'?'':field(body.note,'確認記録',400);
  const status={confirm:"'confirmed'",report:"'reported'",verify:"'verified'",refresh:'initial'}[mode];
  // Rechecks invalidate the previous confirmation. In particular a new
  // holder must answer instead of inheriting the former holder's result.
  const check=own?"r.state='waiting' AND r.holder=u.id":
    `json_extract(r.snapshot,'$.version')=? AND ${mode==='refresh'?
      "r.state IN ('stale','reported')":"r.initial='physical' AND r.state IN ('reported','physical') AND r.issue IS NULL"}`;
  return json(await commit(ctx,{
    action:'inventory.'+mode,target:asset,input:[campaign,asset,revision,mode,note,version],
    gate:`SELECT 1 FROM surf_count_review r JOIN users u ON ${own?ownerAccess:adminAccess}
      WHERE r.campaign=? AND r.asset=? AND r.revision=? AND r.closed IS NULL AND ${check}`,
    gateArgs:[ctx.actor.id,campaign,asset,revision,...(own?[]:[version])],
    detail:`(SELECT json_object('campaign',campaign,'revision',revision,'from',status,
      'previous',json(json_remove(expected,'$.tag','$.location','$.product','$.serial','$.department')),
      'current',json(json_remove(snapshot,'$.tag','$.location','$.product','$.serial','$.department')),
      'tagChanged',json(CASE WHEN json_extract(expected,'$.tag') IS NOT json_extract(snapshot,'$.tag') THEN 'true' ELSE 'false' END),
      'locationChanged',json(CASE WHEN json_extract(expected,'$.location') IS NOT json_extract(snapshot,'$.location') THEN 'true' ELSE 'false' END),
      'departmentChanged',json(CASE WHEN json_extract(expected,'$.department') IS NOT json_extract(snapshot,'$.department') THEN 'true' ELSE 'false' END),
      'productChanged',json(CASE WHEN json_extract(expected,'$.product') IS NOT json_extract(snapshot,'$.product') THEN 'true' ELSE 'false' END),
      'serialChanged',json(CASE WHEN json_extract(expected,'$.serial') IS NOT json_extract(snapshot,'$.serial') THEN 'true' ELSE 'false' END)${reasonRecorded(note)})
      FROM surf_count_review WHERE campaign=? AND asset=?)`,detailArgs:[campaign,asset],
    // The item keeps only its latest note; every check keeps its own copy.
    write:(event,now)=>[...noteWrite(ctx,event,now,note),statement(ctx,`UPDATE surf_count_items SET status=${status},expected=snapshot,needs_refresh=0,
        revision=revision+1,last_event=?,note=? FROM surf_count_live v
      WHERE campaign=? AND asset=? AND v.id=asset AND ${committed}`,event,note,campaign,asset,event)],
  }));
}

const columns=['棚卸ID','資産ID','行版','開始時使用者','開始時部署','開始時場所','開始時管理先','使用者','部署','場所','管理先','状態','機器種別','製品名・型番','シリアル','照合','確認記録','実査結果','実査メモ'];
function cell(value:unknown) {
  let text=String(value??'');
  if (/^\s*[=+@-]/.test(text) || /^[\t\r\n]/.test(text))text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}

export async function exportCount(ctx:Context,url:URL) {
  const id=field(url.searchParams.get('campaign'),'棚卸',40);
  const data=await rows<{campaign:string;revision:number;baseline:string;expected:string;state:string;note:string}>(statement(ctx,
    `SELECT r.campaign,r.revision,r.baseline,r.expected,r.state,r.note FROM surf_count_review r
      JOIN users u ON ${adminAccess} WHERE r.campaign=? ORDER BY r.asset_tag`,ctx.actor.id,id));
  if(!data.length)return missing();
  const lines=data.map(row=>{
    const b=JSON.parse(row.baseline),x=JSON.parse(row.expected);
    return [id,x.tag,row.revision,b.holder,b.department,b.location,b.group,x.holder,x.department,
      x.location,x.group,x.status,x.kind,x.product,x.serial,row.state,row.note,'',''].map(cell).join(',');
  });
  const response=new Response('\uFEFF'+columns.join(',')+'\r\n'+lines.join('\r\n')+'\r\n',{headers:{
    'content-type':'text/csv;charset=utf-8','content-disposition':'attachment; filename="inventory.csv"','cache-control':'no-store',
  }});
  await recordExport(ctx,{
    action:'inventory.export',target:id,
    detail:{format:'csv',rows:data.length},
  });
  return response;
}

// Normal inspection imports cannot write the register. Filling previously
// unregistered devices is a separate, explicit operation with a new count
// revision required before confirmation.
export async function importCount(ctx:Context) {
  const body=await jsonInput(ctx.request,['campaign','csv'],ASSET_REVIEW_IMPORT_JSON_BODY_LIMIT);
  const id=field(body.campaign,'棚卸',40);
  if(typeof body.csv!=='string' || body.csv.includes('\0'))invalid('棚卸CSVを確認してください。');
  const [header,...data]=parseCsv(body.csv);
  if(JSON.stringify(header)!==JSON.stringify(columns))invalid('棚卸CSVの見出しが一致しません。');
  const seen=new Set<string>();
  const selected=[];
  const additions=[];
  for(const row of data) {
    if(row.length!==columns.length || row[0]!==id || seen.has(row[1].toLowerCase())) invalid('別の棚卸、列数、資産IDの重複を確認してください。');
    seen.add(row[1].toLowerCase());
    const [result,memo]=row.slice(-2);
    if(!result && !memo)continue;
    const rev=integer(Number(row[2]),1,2147483647);
    if(result==='補完'){
      additions.push([row[1],rev,choice(row[12],['pc','mobile','peripheral'] as const),
        field(row[13],'製品名・型番',160),field(row[8],'部署',120),field(row[9],'場所',200),field(memo,'実査メモ',200)]);
      continue;
    }
    const status=choice(result,['一致','差異'] as const)==='一致'?'verified':'reported';
    selected.push([row[1],rev,status,field(memo,'実査メモ',200)]);
  }
  if(additions.length) {
    if(selected.length || additions.length>500)invalid('台帳補完は実査結果と分けて500行以内で取り込んでください。');
    return registerMissing(ctx,id,additions);
  }
  if(!selected.length || selected.length>10000)invalid('実査結果の入力は1〜10,000件です。');
  const action='inventory.import',input=[id,selected];
  const prior=await replayed(ctx,action,input);
  if(prior)return json(prior);
  const payload=JSON.stringify(selected);
  if(new TextEncoder().encode(payload).length>1500000)invalid('実査結果を複数のCSVに分けてください。');
  const source=`SELECT json_extract(value,'$[0]') AS tag,json_extract(value,'$[1]') AS rev,
      json_extract(value,'$[2]') AS outcome,json_extract(value,'$[3]') AS memo FROM json_each(?)`;
  return json(await commit(ctx,{
    action,target:id,input,
    gate:`SELECT 1 FROM users u WHERE ${adminAccess} AND ?=(SELECT count(*) FROM (${source}) s
      CROSS JOIN assets a ON a.asset_tag=s.tag CROSS JOIN surf_count_review r ON r.asset=a.id AND r.campaign=?
      WHERE r.closed IS NULL AND r.revision=s.rev AND (r.state='physical' OR (r.state='waiting' AND s.outcome='reported'))
        AND (s.outcome='reported' OR r.issue IS NULL))`,gateArgs:[ctx.actor.id,selected.length,payload,id],
    detail:"json_object('count',?)",detailArgs:[selected.length],
    write:event=>[statement(ctx,`INSERT INTO surf_inspections
      SELECT ?,?,a.id,s.rev,s.outcome,s.memo FROM (${source}) s CROSS JOIN assets a ON a.asset_tag=s.tag
      WHERE ${committed}`,event,id,payload,event)],
  }));
}


async function registerMissing(ctx:Context,id:string,additions:(string|number)[][]) {
  const payload=JSON.stringify(additions);
  const from=`FROM json_each(?) s CROSS JOIN assets a ON a.asset_tag=json_extract(s.value,'$[0]')`;
  return json(await commit(ctx,{
    action:'inventory.register',target:id,input:[id,additions],
    gate:`SELECT 1 FROM users u WHERE ${adminAccess} AND ?=(SELECT count(*) ${from}
      CROSS JOIN surf_count_review r ON r.asset=a.id AND r.campaign=?
      WHERE r.closed IS NULL AND r.revision=json_extract(s.value,'$[1]') AND r.state<>'stale'
        AND a.category='device' AND a.status<>'retired'
        AND NOT EXISTS(SELECT 1 FROM surf_equipment p WHERE p.asset_id=a.id))`,
    gateArgs:[ctx.actor.id,additions.length,payload,id],
    detail:"json_object('count',?)",detailArgs:[additions.length],
    write:(event,now)=>[
      statement(ctx,`INSERT INTO surf_equipment SELECT a.id,json_extract(s.value,'$[2]'),
        json_extract(s.value,'$[3]'),json_extract(s.value,'$[4]') ${from} WHERE ${committed}`,payload,event),
      statement(ctx,`INSERT INTO asset_history(id,asset_id,kind,actor_id,event_id,detail,occurred_at)
        SELECT ?||':'||a.id,a.id,'import',?,?,json_object('source','inventory','importId',?,
          'changes',json_object('equipment',1,'location',1)),? ${from} WHERE ${committed}`,
        event,ctx.actor.id,event,event,now,payload,event),
      statement(ctx,`UPDATE assets SET location=json_extract(value,'$[5]'),version=version+1,updated_at=?
        FROM json_each(?) WHERE asset_tag=json_extract(value,'$[0]') AND ${committed}`,now,payload,event),
      statement(ctx,`UPDATE surf_count_items SET note=json_extract(s.value,'$[6]'),last_event=?,revision=revision+1
        ${from} WHERE campaign=? AND asset=a.id AND ${committed}`,event,payload,id,event),
    ],
  }));
}
