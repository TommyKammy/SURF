import { normalizeCatalogSubmission, type CatalogFormField } from './catalog-publication.js';
import { clock, eligible, owner, pending, run, supportsDraft } from './draft-submission.js';
import { conflict, forbidden, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { commit, committed, requestHash, rows, statement, type Context } from './store.js';
import { runtimeFormView, runtimeRequestCreate } from './workflow-runtime.js';

type Revision=Parameters<typeof runtimeFormView>[0];
type Draft={
  id:string;source:string;external_ref:string;item_id:string;revision:number;group_id:string;
  state:string;expires_at:number;submitted_revision:number|null;answers:string|null;client_id:string;
  recipient_ref:string;external_fields:string;department:string;
};

function policy(ctx:Context,d:Draft) {
  const company=ctx.company!;
  const grant=company.caseClients?.find(c=>c.grant.client===d.client_id)?.grant;
  if (!grant || grant.source!==d.source) return;
  const config=company.requestDrafts?.find(p=>p.client===d.client_id && p.itemId===d.item_id &&
    p.recipients.some(r=>r.ref===d.recipient_ref && r.userId===ctx.actor.id && r.department===d.department));
  if (!config) return;
  return {open:config.mode==='open' && grant.enabled && grant.groups.includes(d.group_id) &&
    grant.scopes.includes('draft.create') && grant.expiresAt>Date.now() &&
    JSON.parse(d.external_fields).every((key:string)=>config.fields.includes(key)),until:grant.expiresAt};
}

function changes(old:CatalogFormField[],current:CatalogFormField[]) {
  const keys=new Set([...old,...current].map(f=>f.key));
  return [...keys].flatMap(key=>{
    const before=old.find(f=>f.key===key),after=current.find(f=>f.key===key);
    return JSON.stringify(before)===JSON.stringify(after) ? [] : [{key,before,after}];
  });
}

const header=(d:Draft)=>({id:d.id,source:d.source,externalRef:d.external_ref,itemId:d.item_id,
  originalRevision:d.revision,expiresAt:d.expires_at});

export async function personalDrafts(ctx:Context,path:string[],url:URL) {
  const {actor,request,company}=ctx;
  const [,id,action]=path;
  if (actor.role!=='requester' || ctx.chat) forbidden();
  if (url.search || !company || path.some(part=>!part)) missing();
  const own=`FROM surf_request_drafts d JOIN users u ON ${owner}
    WHERE u.id=? AND u.authz_version=? AND ${run}`;
  const args=[actor.id,actor.authz_version,company.id,company.run];
  if (path.length===1 && request.method==='GET') {
    const list=await rows<Draft>(statement(ctx,`SELECT d.* ${own} AND ${pending} ORDER BY d.created_at,d.id`, ...args));
    return json({items:list.filter(d=>policy(ctx,d)).map(header)});
  }
  if (!id || !uuid.test(id) || (action ? request.method!=='POST' : request.method!=='GET')) missing();
  const d=await statement(ctx,`SELECT d.*,(SELECT answers FROM surf_draft_payloads WHERE draft_id=d.id) answers
    ${own} AND d.id=?`, ...args,id).first<Draft>();
  if (!d) missing();
  const config=policy(ctx,d);
  if (!config) missing();
  if (action==='discard') {
    await jsonInput(request,[]);
    return json(await commit(ctx,{
      action:'draft.discard',target:id,input:[id],gate:`SELECT 1 ${own} AND d.id=? AND ${pending}`,gateArgs:[...args,id],
      write:(event,at)=>[statement(ctx,`UPDATE surf_request_drafts SET state='discarded',version=version+1,
        updated_at=?,decision_event=? WHERE id=? AND ${committed}`,at,event,id,event)],
    }));
  }
  const submitted=d.state==='submitted' && action==='submit';
  if (!submitted && (d.state!=='draft' || d.expires_at<=Date.now())) conflict();
  const current=await statement(ctx,`SELECT v.* FROM catalog_revisions v
    WHERE v.item_id=? AND v.revision=COALESCE(?,(SELECT current_revision FROM catalog_items WHERE item_id=v.item_id))
      AND (?=1 OR EXISTS (SELECT 1 FROM support_groups g WHERE g.id=v.fulfillment_group_id AND g.id=? AND g.active=1))`,
    d.item_id,submitted?d.submitted_revision:null,Number(submitted),d.group_id).first<Revision>();
  if (!current?.form_json || (!submitted && !config.open)) conflict();
  const {revision}=current;
  const fields=(await runtimeFormView(current)).form_fields;
  if (!supportsDraft(fields)) conflict();
  const revised=revision!==d.revision;
  if (!action) {
    if (!d.answers) conflict();
    const original=JSON.parse(d.answers);
    const answers={...(revised?{}:original),subject:actor.name};
    const normalized=normalizeCatalogSubmission(fields,answers);
    const previous=revised ? await statement(ctx,'SELECT * FROM catalog_revisions WHERE item_id=? AND revision=?',
      d.item_id,d.revision).first<Revision>() : null;
    const prior=previous ? (await runtimeFormView(previous)).form_fields : fields;
    return json({...header(d),title:current.title,revision,fields,original,answers,
      changes:changes(prior,fields),originalFields:prior.filter(f=>Object.hasOwn(original,f.key)),
      missing:fields.filter(f=>f.required && normalized.visible.includes(f.key) && !answers[f.key]).map(f=>f.label)});
  }
  if (!['review','submit'].includes(action)) missing();
  const body=await jsonInput(request,['revision','answers',action==='review'?'acknowledgeRevision':'reviewId']);
  if (integer(body.revision,1,2147483647)!==revision) conflict();
  const normalized=normalizeCatalogSubmission(fields,body.answers);
  if (!normalized.ok) invalid(normalized.issues.map(i=>i.message).join(' '));
  if (normalized.hidden.some(k=>Object.hasOwn(body.answers as object,k)) || normalized.answers.subject!==actor.name) forbidden();
  const answers=normalized.answers;
  const hash=await requestHash('draft.review',[company.id,company.run,id,actor.id,actor.authz_version,revision,answers]);
  if (action==='review') {
    if (revised && body.acknowledgeRevision!==true) conflict();
    const expiresAt=Math.min(d.expires_at,config.until,Date.now()+300000);
    const guard=eligible(ctx,id,revision);
    const result=await commit(ctx,{
      action:'draft.review',target:id,input:[id,hash],gate:guard.gate+' AND '+clock+'<?',gateArgs:[...guard.gateArgs,expiresAt],
      detail:'?',detailArgs:[JSON.stringify({revision,hash,expiresAt})],write:()=>[],
    });
    const proof=await statement(ctx,`SELECT event_id reviewId,json_extract(detail,'$.expiresAt') expiresAt FROM operations
      WHERE actor_id=? AND operation_id=? AND json_extract(detail,'$.expiresAt')>${clock}`,actor.id,result.operationId).first();
    if (!proof) conflict();
    return json({...proof,revision,answers});
  }
  if (typeof body.reviewId!=='string' || !uuid.test(body.reviewId)) invalid('提出内容を確認してください。');
  return runtimeRequestCreate({...ctx,draft:{id,reviewId:body.reviewId,hash,revision}},{itemId:d.item_id,revision,answers});
}
