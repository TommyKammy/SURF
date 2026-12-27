import {adminAccess,checkItem,exportCount,finishCount,importCount,mine,startCount} from './asset-count.js';
import {contractAuditorClear} from './asset-contracts.js';
import {ticketParticipant} from './company.js';
import {choice,conflict,field,forbidden,integer,invalid,json,jsonInput,missing} from './http.js';
import {commit,committed,replayed,rows,statement,type Context} from './store.js';
import {noteReadSql,noteWrite,reasonRecorded} from './audit-notes.js';

async function propose(ctx:Context) {
  const body=await jsonInput(ctx.request,['tag','holder','group','location']);
  const tag=field(body.tag,'管理番号',40),holder=field(body.holder,'使用者ID',80);
  const group=field(body.group,'管理先ID',80),location=field(body.location,'設置場所',200);
  const action='inventory.propose',input=[tag,holder,group,location];
  const prior=await replayed(ctx,action,input);
  if(prior)return json(prior);
  const asset=await statement(ctx,`SELECT v.id FROM surf_count_live v JOIN users u ON ${adminAccess}
    WHERE v.asset_tag=? AND v.kind IS NOT NULL AND v.status='in_use' AND v.category='device'`,ctx.actor.id,tag).first<string>('id');
  if(!asset) return missing();
  return json(await commit(ctx,{
    action,target:asset,input,
    gate:`SELECT 1 FROM users u JOIN users person ON person.id=? JOIN support_groups g ON g.id=? AND g.active=1
      JOIN surf_count_live v ON v.id=? WHERE ${adminAccess} AND v.kind IS NOT NULL AND v.status='in_use'
        AND v.category='device' AND NOT EXISTS(SELECT 1 FROM surf_moves WHERE asset=v.id AND state='pending')`,
    gateArgs:[holder,group,asset,ctx.actor.id],
    write:(event,now)=>[statement(ctx,`INSERT INTO surf_moves(asset,before_values,proposed,created,source)
      SELECT v.id,v.snapshot,json_object('holder',person.id,'department',person.department,'location',?,
        'group',?,'holderVersion',person.version,'active',person.active),?,'manual'
      FROM surf_count_live v JOIN users person ON person.id=? WHERE v.id=? AND ${committed}`,
      location,group,now,holder,asset,event)],
  }));
}

async function decide(ctx:Context) {
  const body=await jsonInput(ctx.request,['id','mode','reason']);
  const id=integer(body.id,1,Number.MAX_SAFE_INTEGER),mode=choice(body.mode,['apply','dismiss'] as const);
  const reason=field(body.reason,'判断の根拠',400);
  const action='inventory.'+mode,input=[id,mode,reason];
  const prior=await replayed(ctx,action,input);
  if(prior)return json(prior);
  const move=await statement(ctx,`SELECT m.asset,m.before_values,m.proposed FROM surf_moves m
    JOIN users u ON ${adminAccess} WHERE m.id=? AND m.state='pending'`,ctx.actor.id,id)
    .first<{asset:string;before_values:string;proposed:string}>();
  if(!move)conflict();
  const {asset,before_values,proposed}=move;
  ctx.auditTargetId = asset;
  const before=JSON.parse(before_values),p=JSON.parse(proposed);
  const auditBefore: Record<string, unknown> = { ...before };
  for (const key of ['tag','location','product','serial','department']) delete auditBefore[key];
  const auditProposal: Record<string, unknown> = { ...p };
  delete auditProposal.location;
  const apply=mode==='apply';
  const locationChanged = apply && before.location !== p.location;
  const departmentChanged = apply && before.department !== p.department;
  if(apply && (!p.active || !p.department?.trim() || !p.location?.trim()))invalid('有効な使用者、確定した部署・場所が必要です。');
  // Never rewrite an active request's beneficiary or its responsible team.
  return json(await commit(ctx,{
    action,input,target:asset,
    gate:`SELECT 1 FROM surf_moves m JOIN users u ON ${adminAccess} WHERE m.id=? AND m.state='pending'
      AND m.asset=? AND m.proposed=? AND m.before_values=?
      ${apply?`AND EXISTS(SELECT 1 FROM assets a JOIN surf_equipment e ON e.asset_id=a.id
        JOIN users person ON person.id=? AND person.active=1 AND person.department=? AND person.version=?
        JOIN support_groups g ON g.id=? AND g.active=1
        WHERE a.id=m.asset AND a.version=? AND a.status='in_use' AND a.category='device'
          AND a.assigned_user_id IS ? AND e.department IS ?
          AND NOT EXISTS(SELECT 1 FROM surf_borrowed b WHERE b.id=a.id)
          AND NOT EXISTS(SELECT 1 FROM surf_loans l WHERE l.asset_id=a.id AND l.state<>'withdrawn'
            AND (l.state<>'received' OR person.id IS NOT a.assigned_user_id OR g.id<>a.group_id)))`:''}`,
    gateArgs:[ctx.actor.id,id,asset,proposed,before_values,...(apply?[p.holder,p.department,p.holderVersion,p.group,
      before.version,before.holder,before.department]:[])],
    detail:`json_object('move',?,'before',json(?),'proposal',json(?),
      'tagChanged',json('false'),'locationChanged',json(?),'departmentChanged',json(?),
      'productChanged',json('false'),'serialChanged',json('false')${reasonRecorded(reason)})`,
    detailArgs:[id,JSON.stringify(auditBefore),JSON.stringify(auditProposal),
      locationChanged?'true':'false',departmentChanged?'true':'false'],
    write:(event,now)=>[
      statement(ctx,`UPDATE surf_moves SET state=?,decision=?,resolved=? WHERE id=? AND ${committed}`,
        apply?'applied':'dismissed',event,now,id,event),
      ...(apply?[
        statement(ctx,`UPDATE assets SET assigned_user_id=?,location=?,group_id=?,version=version+1,updated_at=?
          WHERE id=? AND ${committed}`,p.holder,p.location,p.group,now,asset,event),
        statement(ctx,`UPDATE surf_equipment SET department=trim(?) WHERE asset_id=? AND ${committed}`,p.department,asset,event),
        statement(ctx,`INSERT INTO asset_history(id,asset_id,kind,actor_id,event_id,from_user_id,to_user_id,detail,occurred_at)
          SELECT ?,?,'updated',?,?,?,?,?,? WHERE ${committed}`,crypto.randomUUID(),asset,ctx.actor.id,event,
          before.holder,p.holder,JSON.stringify({movement:'transfer'}),now,event),
      ]:[]),
      ...noteWrite(ctx,event,now,reason),
    ],
  }));
}

async function dashboard(ctx:Context,url:URL) {
  const page=integer(Number(url.searchParams.get('page')??0),0,100000);
  const section=choice(url.searchParams.get('section')||'inventory',['inventory','moves','history','intune'] as const);
  const filter=choice(url.searchParams.get('filter')||'all',['all','waiting','physical','reported','stale','issues'] as const);
  const campaign=await statement(ctx,`SELECT c.id,c.title,c.opened,c.closed FROM surf_counts c JOIN users u ON ${adminAccess}
    ORDER BY c.opened DESC,c.rowid DESC LIMIT 1`,ctx.actor.id).first<{id:string}>();
  const archive=section==='inventory'?await rows(statement(ctx,`SELECT c.id,c.title,c.closed FROM surf_counts c
    JOIN users u ON ${adminAccess} WHERE c.closed IS NOT NULL ORDER BY c.closed DESC LIMIT 50`,ctx.actor.id)):[];
  const key=campaign?.id??'';
  const totals=await rows(statement(ctx,`SELECT r.state,count(*) AS n,count(r.issue) AS issues FROM surf_count_review r
    JOIN users u ON ${adminAccess} WHERE r.campaign=? GROUP BY r.state`,ctx.actor.id,key));
  const pending=await statement(ctx,`SELECT count(*) AS n FROM surf_moves m JOIN users u ON ${adminAccess}
    WHERE m.state='pending'`,ctx.actor.id).first<number>('n');
  const latest=await statement(ctx,`SELECT day,collected FROM surf_intune_runs JOIN users u ON ${adminAccess}
    ORDER BY day DESC LIMIT 1`,ctx.actor.id).first();
  const results=await rows(statement(ctx,`SELECT r.state,count(*) AS n FROM surf_intune_results r
    JOIN users u ON ${adminAccess} GROUP BY r.state`,ctx.actor.id));
  const query=section==='inventory'?`SELECT r.asset,r.revision,r.asset_tag,r.state,r.note,r.issue,
      (r.initial='waiting' AND r.closed IS NULL) AS requires_holder,
      json_extract(r.snapshot,'$.version') AS version,r.holder,r.location,
      (SELECT max(sent) FROM surf_count_mail m WHERE m.asset=r.asset AND m.campaign=r.campaign AND m.revision=r.revision) AS sent
    FROM surf_count_review r JOIN users u ON ${adminAccess}
    WHERE r.campaign=? AND (?='all' OR (?='issues' AND r.issue IS NOT NULL) OR r.state=?)
    ORDER BY r.asset_tag`:section==='intune'?`SELECT r.* FROM surf_intune_results r JOIN users u ON ${adminAccess}
      ORDER BY (r.state='matched'),r.tag,r.observation`:
    `SELECT m.id,m.asset,m.source,m.before_values,m.proposed,m.state,m.created,m.resolved,
      ${noteReadSql('o', 'n', 'reason')} AS reason FROM surf_moves m JOIN users u ON ${adminAccess}
      LEFT JOIN operations o ON o.event_id=m.decision
      LEFT JOIN operation_notes n ON n.event_id=m.decision WHERE m.state${section==='history'?'<>' : '='}'pending' ORDER BY m.id DESC`;
  const list=await rows(statement(ctx,query+' LIMIT 31 OFFSET ?',ctx.actor.id,
    ...(section==='inventory'?[key,filter,filter,filter]:[]),page*30));
  return json({campaign,archive,totals,pending,latest,results,section,page,filter,items:list.slice(0,30),more:list.length>30,
    intune:!!ctx.company?.contractorDemo});
}

export async function assetReview(ctx:Context,url:URL,action?:string) {
  if(!ctx.company)return missing();
  const get=ctx.request.method==='GET';
  if(get && action==='mine')return json({items:await mine(ctx)});
  if(ctx.request.method==='POST' && action==='check')return checkItem(ctx);
  if(ctx.actor.role!=='admin')forbidden();
  if(get && !action)return dashboard(ctx,url);
  if(get && action==='export')return exportCount(ctx,url);
  if(ctx.request.method!=='POST')return missing();
  switch(action){
    case 'open':return startCount(ctx);
    case 'close':return finishCount(ctx);
    case 'import':return importCount(ctx);
    case 'propose':return propose(ctx);
    case 'decide':return decide(ctx);
    case 'collect':{
      if(!ctx.company.contractorDemo)return missing();
      await jsonInput(ctx.request,[]);
      return json(await commit(ctx,{action:'inventory.intune',target:'intune',input:[],
        gate:`SELECT 1 FROM users u WHERE ${adminAccess}`,gateArgs:[ctx.actor.id],
        write:(event,now)=>collect(ctx,event,now,false)}));
    }
    default:return missing();
  }
}

export function collect(ctx:Context,event:string,now:string,automatic=true) {
  const day="date(?,'+9 hours')";
  // All reads come from the local provider fixture in the same D1 batch.
  // Only replace the comparison, never a user's asset or assignment.
  return [
    statement(ctx,`INSERT INTO surf_intune_runs(day,event_id,collected)
      SELECT ${day},?,? WHERE ${committed} ON CONFLICT(day) DO ${automatic?'NOTHING':'UPDATE SET event_id=excluded.event_id,collected=excluded.collected'}`,
      now,event,now,event),
    statement(ctx,`DELETE FROM surf_intune_results WHERE EXISTS (SELECT 1 FROM surf_intune_runs WHERE event_id=?)`,event),
    statement(ctx,`INSERT INTO surf_intune_results SELECT *,? FROM surf_intune_compare
      WHERE EXISTS (SELECT 1 FROM surf_intune_runs WHERE event_id=?)`,event,event),
  ];
}


const due=`SELECT r.campaign,r.asset,r.revision,r.holder,d.address,
    CASE WHEN m.sent IS NULL THEN 'request' ELSE 'reminder' END AS kind
  FROM surf_counts c JOIN surf_count_review r ON r.campaign=c.id
  JOIN users u ON u.id=r.holder AND u.active=1
  JOIN surf_destinations d ON d.user_id=u.id AND d.channel='email' AND d.active=1
  LEFT JOIN surf_count_mail m ON m.campaign=c.id AND m.asset=r.asset AND m.revision=r.revision AND m.kind='request'
  WHERE c.closed IS NULL AND r.state='waiting' AND ${ticketParticipant(true,'u.id')} AND ${contractAuditorClear}
    AND (m.sent IS NULL OR datetime(m.sent,'+7 days')<=datetime(?))
    AND NOT EXISTS(SELECT 1 FROM surf_count_mail sent WHERE sent.campaign=c.id AND sent.asset=r.asset
      AND sent.revision=r.revision AND sent.kind='reminder')
  ORDER BY c.opened,r.asset LIMIT ?`;

export async function dueReview(ctx:Context,now:string,limit:number) {
  if(!ctx.company)return null;
  const refresh=ctx.company.contractorDemo && !await statement(ctx,
    "SELECT 1 FROM surf_intune_runs WHERE day=date(?,'+9 hours')",now).first();
  const mail=await rows(statement(ctx,due,now,limit));
  return refresh || mail.length ? {refresh,mail}:null;
}

export function sendReview(ctx:Context,plan:NonNullable<Awaited<ReturnType<typeof dueReview>>>,event:string,now:string,limit:number){
  return [
    ...(plan.refresh?collect(ctx,event,now):[]),
    ...(plan.mail.length?[statement(ctx,`INSERT INTO surf_count_mail
      SELECT campaign,asset,revision,holder,address,kind,
        CASE kind WHEN 'request' THEN '貸与機器の棚卸をお願いします' ELSE '未回答の棚卸があります' END,
        '自分の資産で使用状況を確認してください。' ||char(10)|| '#assets?view=inventory&section=mine',?,?
      FROM (${due}) WHERE ${committed} AND (campaign,asset,revision,holder,address,kind) IN (
        SELECT json_extract(value,'$.campaign'),json_extract(value,'$.asset'),json_extract(value,'$.revision'),
          json_extract(value,'$.holder'),json_extract(value,'$.address'),json_extract(value,'$.kind') FROM json_each(?))`,
      now,event,now,limit,event,JSON.stringify(plan.mail))]:[]),
  ];
}
