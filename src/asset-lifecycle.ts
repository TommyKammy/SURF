import {contractAuditorClear} from './asset-contracts.js';
import {sha256Hex,type AttachmentEnv} from './attachments.js';
import {ticketParticipant} from './company.js';
import {choice,conflict,field,forbidden,HttpError,integer,invalid,json,jsonInput,missing} from './http.js';
import {activeActor,commit,committed,manageAsset,replayed,rows,staffTicket,statement,type Context} from './store.js';
import {noteWrite,reasonRecorded} from './audit-notes.js';

type Device={
  id:string; asset_tag:string; status:string; kind:string; group_id:string; version:number;
  assigned_user_id:string|null; side:'original'|'spare'|null; related:string|null;
  related_tag:string|null; holder_active:number; loan:string|null; location:string|null;
};

const managed=`FROM assets a JOIN surf_equipment p ON p.asset_id=a.id
  JOIN support_groups g ON g.id=a.group_id AND g.active=1
  JOIN users u ON ${activeActor}
  LEFT JOIN users holder ON holder.id=a.assigned_user_id
  LEFT JOIN surf_loans l ON l.asset_id=a.id AND l.state<>'withdrawn'
  LEFT JOIN surf_borrowed b ON b.id=a.id
  LEFT JOIN assets related ON related.id=b.related AND related.group_id=a.group_id
  WHERE a.id=? AND a.category='device' AND ${manageAsset} AND ${contractAuditorClear}
    AND ${ticketParticipant(true,'u.id')}`;

function device(ctx:Context,id:string) {
  return statement(ctx,`SELECT a.id,a.asset_tag,a.status,a.group_id,p.kind,a.version,a.assigned_user_id,
    b.side,b.related,related.asset_tag AS related_tag,l.state AS loan,holder.active AS holder_active,
    a.location
    ${managed}`,ctx.actor.id,id).first<Device>();
}

function modes(d:Device,actor:string) {
  if (d.side==='original' || d.assigned_user_id===actor) return [];
  if (d.side==='spare') return ['return'];
  if (d.status==='in_use' && !d.assigned_user_id && !d.loan) return ['return'];
  if (d.status==='in_use' && d.assigned_user_id) {
    return [...(d.holder_active ? ['lend']:[]),...(d.loan ? []:['return'])];
  }
  if (d.status==='maintenance' && !d.assigned_user_id && !d.loan) return ['restock','retire'];
  return [];
}

// Only staff-only, inspected documents on an explicitly linked, accessible
// ticket of the same group. No document metadata in the public asset history.
const evidence=`FROM asset_tickets link JOIN assets a ON a.id=link.asset_id
  JOIN tickets t ON t.id=link.ticket_id AND t.group_id=a.group_id
  JOIN attachments f ON f.target_type='ticket' AND f.target_id=t.id
  JOIN users u ON ${activeActor}
  WHERE a.id=? AND ${manageAsset} AND ${staffTicket} AND ${contractAuditorClear}
  AND ${ticketParticipant(true,'u.id')} AND t.merged_into_id IS NULL
  AND f.visibility='private' AND f.status='approved' AND f.content_type='application/pdf'
  AND f.object_key IS NOT NULL AND f.inspected_sha256=f.sha256 AND f.inspected_size=f.byte_size
  AND NOT EXISTS (SELECT 1 FROM surf_certificates c WHERE c.sha256=f.sha256)`;

export async function lifecycleDetail(ctx:Context,id:string) {
  const d=await device(ctx,id);
  if (!d) return;
  const actions=modes(d,ctx.actor.id);
  const files=actions.includes('retire') ? await rows(statement(ctx,
    `SELECT f.id,f.filename,t.number,t.id AS ticket_id ${evidence} ORDER BY f.created_at DESC LIMIT 100`,
    ctx.actor.id,id)) : undefined;
  const certificates=d.status==='retired' ? await rows(statement(ctx,`SELECT c.kind,f.filename,t.id AS ticket_id
    FROM surf_certificates c JOIN attachments f ON f.id=c.attachment_id JOIN tickets t ON t.id=f.target_id
    JOIN assets a ON a.id=c.asset_id JOIN users u ON ${activeActor}
    WHERE a.id=? AND ${manageAsset} AND ${staffTicket} AND ${contractAuditorClear} AND ${ticketParticipant(true,'u.id')}
    AND f.status='approved' AND f.sha256=c.sha256`,ctx.actor.id,id)) : undefined;
  const pairs=await rows(statement(ctx,`SELECT other.id,other.asset_tag,issue.occurred_at AS started,
      back.occurred_at AS ended,s.original=a.id AS is_original
    FROM surf_substitutes s JOIN assets a ON a.id IN (s.original,s.spare)
    JOIN assets other ON other.id IN (s.original,s.spare) AND other.id<>a.id AND other.group_id=a.group_id
    JOIN operations issue ON issue.event_id=s.issued LEFT JOIN operations back ON back.event_id=s.returned
    JOIN users u ON ${activeActor} WHERE a.id=? AND ${manageAsset} AND ${contractAuditorClear}
    AND ${ticketParticipant(true,'u.id')} ORDER BY issue.occurred_at DESC LIMIT 50`,ctx.actor.id,id));
  return {actions,side:d.side,files,certificates,pairs,
    locked:!!d.side || d.status==='retired' || (d.status==='maintenance' && !d.assigned_user_id)};
}

type Proof={id:string;object_key:string;sha256:string;byte_size:number};
async function verify(ctx:Context,env:AttachmentEnv,id:string,file:string) {
  const proof=await statement(ctx,`SELECT f.id,f.object_key,f.sha256,f.byte_size ${evidence} AND f.id=?`,
    ctx.actor.id,id,file).first<Proof>();
  if (!proof) throw new HttpError(409,'PROOF_REQUIRED','この機器の関連作業票にある検査済み非公開PDFを選んでください。');
  const object=await env.ATTACHMENTS.get(proof.object_key);
  if (!object || object.size!==proof.byte_size || await sha256Hex(new Uint8Array(await object.arrayBuffer()))!==proof.sha256) {
    throw new HttpError(409,'PROOF_UNAVAILABLE','証明書の原本を確認できません。');
  }
  return proof;
}

export async function moveDevice(ctx:Context,id:string,env:AttachmentEnv) {
  if (!ctx.company) return missing();
  if (ctx.actor.role==='requester') forbidden();
  const body=await jsonInput(ctx.request,['mode','version','assetTag','reason','location','erase','disposal','verified']);
  const mode=choice(body.mode,['lend','return','restock','retire'] as const);
  const version=integer(body.version,1,2147483647);
  const reason=field(body.reason,'確認記録',400);
  const tag=mode==='lend'?field(body.assetTag,'代替機の資産ID',40):null;
  const location=mode==='retire'?null:field(body.location,'使用・保管場所',200);
  const erase=mode==='retire'?field(body.erase,'消去証明書',50):null;
  const disposal=mode==='retire'?field(body.disposal,'廃棄証明書',50):null;
  if ((tag===null && body.assetTag!==undefined) || (location===null && body.location!==undefined) ||
      (mode!=='retire' && (body.erase!==undefined || body.disposal!==undefined))) invalid('不要な入力があります。');
  if (mode==='retire' ? body.verified!==true : body.verified!==undefined)
    invalid('現物と証明書の一致を確認してください。');
  const d=await device(ctx,id);
  if (!d) return missing();
  const input=[id,mode,version,reason,tag,location,erase,disposal];
  const action='asset.lifecycle.'+mode;
  const replay=await replayed(ctx,action,input);
  if (replay) return json(replay);
  if (version!==d.version || !modes(d,ctx.actor.id).includes(mode)) conflict();
  const spare=tag ? await statement(ctx,`SELECT id,version FROM surf_free_equipment
    WHERE asset_tag=? AND group_id=? AND kind=?`,tag,d.group_id,d.kind).first<{id:string;version:number}>() : null;
  if (tag && !spare) conflict();
  const proofs=erase && disposal ? await Promise.all([verify(ctx,env,id,erase),verify(ctx,env,id,disposal)]) : [];
  if (proofs.length && proofs[0].sha256===proofs[1].sha256) invalid('消去と廃棄には別々の証明書が必要です。');
  const target=spare?.id ?? id;
  const other=spare?id:d.related;
  const locationChanged=location!==null && d.location!==location;
  const status={lend:'in_use',return:'maintenance',restock:'in_stock',retire:'retired'}[mode];
  const assignee=spare?d.assigned_user_id:null;
  const result=await commit(ctx,{
    action,target:id,input,
    gate:`SELECT 1 ${managed} AND a.version=? AND a.status=? AND a.assigned_user_id IS ?
      AND a.assigned_user_id IS NOT u.id AND b.related IS ? AND l.state IS ?
      ${spare ? `AND holder.active=1 AND nullif(trim(holder.department),'') IS NOT NULL
        AND EXISTS (SELECT 1 FROM surf_free_equipment stock WHERE stock.id=? AND stock.version=?
          AND stock.group_id=a.group_id AND stock.kind=p.kind)`:''}
      ${proofs.length ? `AND 2=(SELECT count(*) ${evidence}
        AND (f.id,f.sha256,f.object_key) IN ((?,?,?),(?,?,?)))` : ''}`,
    gateArgs:[ctx.actor.id,id,version,d.status,d.assigned_user_id,d.related,d.loan,
      ...(spare?[spare.id,spare.version]:[]),...(proofs.length?[ctx.actor.id,id,...proofs.flatMap(f=>[f.id,f.sha256,f.object_key])]:[])],
    detail:`json_object('assetId',?,'otherAssetId',?,'locationChanged',json(?),'holder',?,
      'certificatesVerified',?${reasonRecorded(reason)})`,
    detailArgs:[target,other,locationChanged?'true':'false',d.assigned_user_id,mode==='retire'?1:null],
    write:(event,now)=>[
      ...(spare?[statement(ctx,`INSERT INTO surf_substitutes(issued,original,spare,holder)
        SELECT ?,?,?,? WHERE ${committed}`,event,id,spare.id,assignee,event),
        statement(ctx,`UPDATE surf_equipment SET department=(SELECT trim(department) FROM users WHERE id=?)
          WHERE asset_id=? AND ${committed}`,assignee,spare.id,event)]:[]),
      ...(d.side==='spare'?[statement(ctx,`UPDATE surf_substitutes SET returned=?
        WHERE spare=? AND returned IS NULL AND ${committed}`,event,id,event)]:[]),
      ...proofs.map((f,i)=>statement(ctx,`INSERT INTO surf_certificates(asset_id,kind,attachment_id,sha256,event_id)
        SELECT ?,?,?,?,? WHERE ${committed}`,id,i?'disposal':'erase',f.id,f.sha256,event,event)),
      statement(ctx,`UPDATE assets SET status=?,assigned_user_id=?,location=coalesce(?,location),
        version=version+1,updated_at=? WHERE id=? AND ${committed}`,status,assignee,location,now,target,event),
      ...(other?[statement(ctx,`UPDATE assets SET version=version+1,updated_at=? WHERE id=? AND ${committed}`,
        now,other,event)]:[]),
      statement(ctx,`INSERT INTO asset_history(id,asset_id,kind,actor_id,event_id,from_status,to_status,
        from_user_id,to_user_id,detail,occurred_at) SELECT ?,?,'status',?,?,?,?,?,?,?,? WHERE ${committed}`,
        crypto.randomUUID(),target,ctx.actor.id,event,spare?'in_stock':d.status,status,spare?null:d.assigned_user_id,
        assignee,JSON.stringify({movement:mode}),now,event),
      ...noteWrite(ctx,event,now,reason),
    ],
  });
  return json(result);
}
