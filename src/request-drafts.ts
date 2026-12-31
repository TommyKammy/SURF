import { admitCase, clock, live, reserved, rejected, emptyLookup } from './external-intake.js';
import type { Company, DraftPolicy } from './company.js';
import { checkEntrypointInput } from './entrypoint-input.js';
import { findEntrypoint } from './entrypoints.js';
import { authenticateExternal } from './external-auth.js';
import { caseQuery, externalReference, ingressKeys, permits, type Grant } from './external-contract.js';
import { selection, project } from './external-cases.js';
import { conflict, forbidden, HttpError, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { requestHash, type Value } from './store.js';
import { assertReturnAllowed, refuseIfStopped, returnAllowedSql, returnState } from './external-stops.js';
import { normalizeCatalogSubmission, type CatalogFormField } from './catalog-publication.js';
import { runtimeFormView } from './workflow-runtime.js';
import { supportsDraft } from './draft-submission.js';
export { personalDrafts } from './personal-drafts.js';

const receipt='INSERT INTO surf_draft_access(correlation_id,client_id,operation,draft_id,result,purpose)';
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
type Revision=Parameters<typeof runtimeFormView>[0];

function projection(fields:CatalogFormField[],policy:DraftPolicy) {
  if (!supportsDraft(fields)) missing();
  const types:Record<string,string>={device:'text',start:'date',delivery:'select'};
  const allowed=fields.filter(f=>policy.fields.includes(f.key));
  if (allowed.length!==policy.fields.length ||
      allowed.some(f=>f.type!==types[f.key] || f.visibleWhen || f.approvalOnly)) missing();
  return allowed.map(({key,label,type,required,options,maxLength,min,max})=>
    ({key,label,type,required,options,maxLength,min,max}));
}

async function catalog(db:D1DatabaseSession,company:Company,grant:Grant,policy:DraftPolicy,correlation:string) {
  if (policy.mode!=='open') missing();
  const row=await db.prepare(`SELECT v.* FROM catalog_items i JOIN catalog_revisions v
    ON i.item_id=v.item_id AND i.current_revision=v.revision WHERE i.item_id=?`).bind(policy.itemId).first<Revision>();
  if (!row || !row.form_json || !grant.groups.includes(row.fulfillment_group_id)) missing();
  const fields=projection((await runtimeFormView(row)).form_fields,policy);
  const allowed=returnAllowedSql('case',grant.client);
  const [saved,stopState]=await db.batch([db.prepare(`${receipt} SELECT ?,?,'catalog',NULL,'OK',? FROM catalog_items i
    JOIN support_groups g ON g.id=? AND g.active=1 WHERE i.item_id=? AND i.current_revision=? AND ${live} AND ${allowed.sql}`)
    .bind(correlation,grant.client,grant.purpose,row.fulfillment_group_id,policy.itemId,row.revision,company.id,company.run,grant.expiresAt,...allowed.args),
    returnState(db,'case',grant.client)]);
  if (saved.meta.changes!==1) {
    refuseIfStopped(stopState);
    missing();
  }
  return json({schemaVersion:1,correlationId:correlation,itemId:policy.itemId,revision:row.revision,fields});
}

async function create(db:D1DatabaseSession,company:Company,grant:Grant,policy:DraftPolicy,request:Request,correlation:string) {
  const body=await jsonInput(request,['externalRef','itemId','revision','recipientRef','answers']);
  const {operation:[,client,key],reference:[,source,ref]}=ingressKeys(company.id,grant.client,grant.source,
    request.headers.get('idempotency-key') ?? '',body.externalRef);
  const recipient=policy.recipients.find(r=>r.ref===body.recipientRef);
  if (body.itemId!==policy.itemId || !recipient) forbidden();
  const revision=integer(body.revision,1,2147483647);
  // Read the immutable original even on retry. Only a new receipt requires
  // the current publication pointer, checked again inside the batch.
  const row=await db.prepare('SELECT * FROM catalog_revisions WHERE item_id=? AND revision=?')
    .bind(policy.itemId,revision).first<Revision>();
  if (!row?.form_json || !grant.groups.includes(row.fulfillment_group_id)) missing();
  const fields=projection((await runtimeFormView(row)).form_fields,policy);
  const normalized=normalizeCatalogSubmission(fields.map(f=>({...f,required:false})),body.answers);
  if (!normalized.ok) invalid('許可された項目と回答を確認してください。');
  const answers=Object.fromEntries(Object.entries(normalized.answers).filter(([,v])=>v!==''));
  const hash=await requestHash('draft.create',[company.id,source,client,ref,policy.itemId,revision,
    recipient.ref,recipient.userId,recipient.department,answers]);
  const id=crypto.randomUUID();
  const current=[company.id,company.run,grant.expiresAt];
  const allowed=returnAllowedSql('case',grant.client);
  const batch=await db.batch<Record<string,Value>>([
    db.prepare(`INSERT INTO surf_request_drafts
      (id,source,client_id,external_ref,correlation_id,initial_hash,item_id,revision,group_id,recipient_ref,
       recipient_id,authz,department,external_fields,created_at,expires_at,updated_at)
      SELECT ?,?,?,?,?,?,i.item_id,i.current_revision,g.id,?,u.id,u.authz_version,u.department,?,${now},${clock}+86400000,${now}
      FROM catalog_items i JOIN support_groups g ON g.id=? AND g.active=1
      JOIN users u ON u.id=? AND u.active=1 AND u.role='requester' AND u.department=?
      WHERE i.item_id=? AND i.current_revision=? AND ?=1 AND ${allowed.sql} AND ${live}
        AND NOT EXISTS (SELECT 1 FROM surf_draft_operations WHERE client_id=? AND operation_id=?)
        AND NOT EXISTS (SELECT 1 FROM surf_proposal_operations WHERE client_id=? AND operation_id=?)
        AND NOT EXISTS (SELECT 1 FROM surf_incident_proposals WHERE source=? AND external_ref=?)
        AND NOT EXISTS (SELECT 1 FROM surf_case_links WHERE source=? AND external_ref=?)
      ON CONFLICT(source,external_ref) DO NOTHING`)
      .bind(id,source,client,ref,correlation,hash,recipient.ref,JSON.stringify(Object.keys(answers)),
        row.fulfillment_group_id,recipient.userId,recipient.department,policy.itemId,revision,Number(policy.mode==='open'),
        ...allowed.args,...current,client,key,client,key,source,ref,source,ref),
    db.prepare('INSERT INTO surf_draft_payloads SELECT id,? FROM surf_request_drafts WHERE id=?')
      .bind(JSON.stringify(answers),id),
    db.prepare(`INSERT INTO surf_draft_operations
      SELECT ?,?,d.id FROM surf_request_drafts d JOIN support_groups g ON g.id=d.group_id AND g.active=1
      WHERE d.source=? AND d.external_ref=? AND d.initial_hash=? AND (d.id=? OR (${live}))
        AND NOT EXISTS (SELECT 1 FROM surf_proposal_operations WHERE client_id=? AND operation_id=?)
        AND ${allowed.sql}
      ON CONFLICT(client_id,operation_id) DO NOTHING`).bind(client,key,source,ref,hash,id,...current,client,key,...allowed.args),
    db.prepare(`${receipt} SELECT ?,?,'create',d.id,CASE WHEN d.id=? THEN 'NEW' ELSE 'REPLAY' END,?
      FROM surf_draft_operations o JOIN surf_request_drafts d ON d.id=o.draft_id
      JOIN support_groups g ON g.id=d.group_id AND g.active=1
      WHERE o.client_id=? AND o.operation_id=? AND d.initial_hash=? AND (d.id=? OR (${live}))
        AND ${allowed.sql} RETURNING draft_id,result`).bind(correlation,client,id,grant.purpose,client,key,hash,id,...current,...allowed.args),
    db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
      SELECT ?, 'draft', a.draft_id, unixepoch() FROM surf_draft_access a
      WHERE a.correlation_id=? AND a.operation='create'
        AND a.result IN ('NEW','REPLAY') AND a.draft_id IS NOT NULL AND ${allowed.sql}`)
      .bind(correlation,correlation,...allowed.args),
    returnState(db,'case',grant.client),
  ]);
  const log=batch[3].results[0];
  if (!log) {
    refuseIfStopped(batch.at(-1));
    if (policy.mode==='paused') {
      if (!await reserved(db,client,key,source,ref)) throw new HttpError(503,'INTAKE_PAUSED','新規受付を停止しています。');
    }
    conflict();
  }
  return json({schemaVersion:1,correlationId:correlation,id:log.draft_id},log.result==='NEW'?201:200);
}

async function lookup(db:D1DatabaseSession,company:Company,grant:Grant,policy:DraftPolicy,url:URL,correlation:string,id?:string) {
  if (id && !uuid.test(id)) missing();
  if (id ? url.search : [...url.searchParams.keys()].join(',')!=='externalRef') invalid('下書きIDまたは外部参照IDを指定してください。');
  const value=id ?? externalReference(url.searchParams.get('externalRef'));
  const where=`d.client_id=? AND d.source=? AND d.item_id=? AND d.${id?'id':'external_ref'}=?
    AND d.group_id IN (SELECT id FROM support_groups WHERE active=1 AND id IN (SELECT value FROM json_each(?)))
    AND ${live}`;
  const args=[grant.client,grant.source,policy.itemId,value,JSON.stringify(grant.groups),company.id,company.run,grant.expiresAt];
  const allowed=returnAllowedSql('case',grant.client);
  // Require this draft's exact link without changing the coverage that
  // the administrator approved for the client after a transfer.
  const draft=await db.prepare(`SELECT request_id,external_ref FROM surf_request_drafts d WHERE ${where}`)
    .bind(...args).first<{request_id:string|null;external_ref:string}>();
  const target=draft?.request_id ?? null;
  const query=caseQuery('request',new URLSearchParams(draft ? {externalRef:draft.external_ref} : {}),true);
  const match=target && permits(grant,'request.read',company.id,null,Date.now())
    ? selection('request',grant,query,target) : null;
  const statements=[
    db.prepare(`SELECT d.id,d.version,d.request_id,d.updated_at,
      CASE WHEN d.state='draft' AND d.expires_at<=${clock} THEN 'expired' ELSE d.state END status
      FROM surf_request_drafts d WHERE ${where}`).bind(...args),
    db.prepare(`${receipt} SELECT ?,?,'read',d.id,'OK',? FROM surf_request_drafts d WHERE ${where} AND ${allowed.sql}`)
      .bind(correlation,grant.client,grant.purpose,...args,...allowed.args),
    db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
      SELECT ?, 'draft', a.draft_id, unixepoch() FROM surf_draft_access a
      WHERE a.correlation_id=? AND a.operation='read' AND a.result='OK' AND a.draft_id IS NOT NULL AND ${allowed.sql}`)
      .bind(correlation,correlation,...allowed.args),
  ];
  let matchIndex: number | null = null;
  let requestTargetIndex: number | null = null;
  let ticketIndex: number | null = null;
  if (match) {
    matchIndex=statements.length;
    statements.push(db.prepare(match.sql).bind(...match.args));
    requestTargetIndex=statements.length;
    statements.push(db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
      SELECT ?, 'request', ?, unixepoch()
      FROM surf_draft_access a JOIN surf_request_drafts d ON d.id=a.draft_id
      WHERE a.correlation_id=? AND a.operation='read' AND a.result='OK'
        AND d.request_id=?
        AND EXISTS (
          SELECT 1 FROM json_each((${match.sql})) j WHERE json_extract(j.value,'$.id')=?
        )
        AND ${allowed.sql}`)
      .bind(correlation,target,correlation,target,...match.args,target,...allowed.args));
    ticketIndex=statements.length;
    statements.push(db.prepare(`SELECT t.status,t.version,t.updated_at FROM catalog_requests r JOIN tickets t ON t.id=r.ticket_id WHERE r.id=?`).bind(target));
  }
  statements.push(returnState(db,'case',grant.client));
  const results=await db.batch(statements);
  type DraftLookupRow = { id:string; status:string; version:number; updated_at:string; request_id:string|null };
  const row=results[0].results[0] as DraftLookupRow | undefined;
  if (!row) {
    await emptyLookup(db,company,grant,correlation,receipt,id);
  } else if (results[1].meta.changes!==1) {
    refuseIfStopped(results.at(-1));
    conflict();
  }
  const visible=requestTargetIndex!==null && results[requestTargetIndex].meta.changes===1;
  const snapshotRow=visible && matchIndex!==null
    ? results[matchIndex].results[0] as {snapshot?:unknown} | undefined : undefined;
  const snapshot=snapshotRow ? JSON.parse(String(snapshotRow.snapshot))[0] : null;
  const visibleRequest=snapshot ? project(snapshot,grant,'request',query) : null;
  const ticket=visibleRequest && ticketIndex!==null
    ? results[ticketIndex].results[0] as {status:string;version:number;updated_at:string} | undefined : undefined;
  const item=row ? {id:row.id,status:row.status,version:row.version,updatedAt:row.updated_at,
    ...(visibleRequest ? {requestId:visibleRequest.id,requestStatus:visibleRequest.status,
      requestVersion:visibleRequest.version,requestUpdatedAt:visibleRequest.updatedAt} : {}),
    ...(ticket ? {fulfillmentStatus:ticket.status,fulfillmentVersion:ticket.version,fulfillmentUpdatedAt:ticket.updated_at} : {})} : null;
  return json({schemaVersion:1,correlationId:correlation,...(id?item:{items:item?[item]:[]})});
}

export async function externalDrafts(db:D1DatabaseSession,company:Company,request:Request,correlation:string,path:string,id?:string) {
  const client=await authenticateExternal(request.headers,company.id,company.caseClients ?? [],Date.now());
  const scope=path==='catalog-items'?'catalog.read':request.method==='POST'?'draft.create':'draft.read';
  if (!client) {
    const result=await db.prepare(`${receipt}
      SELECT ?,NULL,?,NULL,CASE WHEN n<10 THEN 'CLIENT_INVALID' ELSE 'CLIENT_LIMIT' END,NULL FROM
      (SELECT count(*) n FROM surf_draft_access WHERE client_id IS NULL AND occurred_at>unixepoch()-60)
      WHERE n<=10 RETURNING result`).bind(correlation,scope).first('result');
    return rejected(correlation,result,'下書き受付の認証を確認してください。');
  }
  const {grant}=client;
  try {
    await admitCase(db,company,grant,client.perMinute,correlation);
    await assertReturnAllowed(db,'case',grant.client);
    const policy=company.requestDrafts?.find(p=>p.client===grant.client);
    if (!policy || !permits(grant,scope,company.id,null,Date.now())) forbidden();
    const url=new URL(request.url);
    const entry=findEntrypoint(request.method, url.pathname);
    if (scope==='draft.create') {
      if (id) forbidden();
      if (entry) await checkEntrypointInput(entry, request, url);
      if (url.search) forbidden();
      if (!entry) missing();
      return await create(db,company,grant,policy,request,correlation);
    }
    if (request.method!=='GET') forbidden();
    if (!entry) missing();
    await checkEntrypointInput(entry, request, url);
    if (scope==='catalog.read') {
      if (id!==policy.itemId || url.search) missing();
      return await catalog(db,company,grant,policy,correlation);
    }
    return await lookup(db,company,grant,policy,url,correlation,id);
  } catch(err) {
    const error=err instanceof HttpError ? err : new HttpError(503,'DRAFT_UNAVAILABLE','下書きを処理できません。');
    await db.prepare(`${receipt} VALUES(?,?,?,NULL,?,?)`)
      .bind(correlation,grant.client,scope,error.code,grant.purpose).run();
    throw error;
  }
}
