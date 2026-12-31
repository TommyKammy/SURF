import { admitCase, run as activeRun, clock } from './external-intake.js';
import { transferAllowed } from './request-read-holds.js';
import { boundViewer, validViewer, type BoundViewer } from './case-viewers.js';
import { ticketParticipant, type Company } from './company.js';
import { visibleTicket } from './store.js';
import { requestAccessSql } from './request-access.js';
import { queueVisible } from './manager-routing.js';
import { authenticateExternal } from './external-auth.js';
import { caseQuery, caseView, permits, type Case, type Grant, type Kind } from './external-contract.js';
import { checkEntrypointInput } from './entrypoint-input.js';
import { findEntrypoint } from './entrypoints.js';
import { conflict, forbidden, HttpError, invalid, json, missing, uuid } from './http.js';
import { assertReturnAllowed, refuseIfStopped, returnAllowedSql, returnState } from './external-stops.js';

type Query = ReturnType<typeof caseQuery>;
type Position = { updatedAt:string; id:string; until:number };
const encoder = new TextEncoder();
const opaque = (raw:string) => btoa(raw).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');

// A process-local key makes old continuations invalid after configuration
// changes. Never use a browser session or a client-supplied key for cursors.
async function pagination(company:Company, grant:Grant, kind:Kind, query:Query, viewer:BoundViewer|null=null) {
  if (!company.caseCursorSecret || !/^[a-f0-9]{64}$/.test(company.caseCursorSecret)) throw new Error('Missing cursor material');
  const key = await crypto.subtle.importKey('raw',Uint8Array.from(company.caseCursorSecret.match(/../g)!,pair=>parseInt(pair,16)),
    'AES-GCM',false,['encrypt','decrypt']);
  const { cursor, ...filters } = query;
  // Bind delegated cursors to the exact viewer and pairing as well as the
  // company, client grant, kind and filters checked before.
  const additionalData = encoder.encode(JSON.stringify(['cases.v1',company.run,grant,kind,filters,
    ...(viewer?[viewer.userId,viewer.hash]:[])]));
  async function encode(position:Position) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,encoder.encode(JSON.stringify(position)));
    return opaque(String.fromCharCode(...iv,...new Uint8Array(bytes)));
  }
  let after:Position | undefined;
  if (cursor) {
    try {
      const raw = atob(cursor.replaceAll('-','+').replaceAll('_','/'));
      if (opaque(raw)!==cursor) throw new Error();
      const bytes = Uint8Array.from(raw,c=>c.charCodeAt(0));
      const clear = await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData},key,bytes.slice(12));
      after = JSON.parse(new TextDecoder().decode(clear)) as Position;
      if (after.until <= Date.now()) throw new Error();
    } catch {
      return invalid('一覧の続きを取得できません。先頭から再照会してください。');
    }
  }
  return {after,encode};
}

// These columns never include text, directory attributes, approvers or answers.
// The same predicates are used for lists, single reads and the final audit gate.
const actorJoin='JOIN users u ON u.id=? AND u.active=1';
const incidents = (personal:boolean) => `SELECT t.id,t.version,t.updated_at updatedAt,t.group_id groupId,
    i.state status,json_extract(o.detail,'$.intake.topic') topic,
    NULL model,NULL rawState,NULL stepIndex,NULL workGroup
  FROM tickets t JOIN surf_incidents i ON i.ticket_id=t.id
  JOIN operations o ON o.target_id=t.id AND o.action='ticket.create' AND o.actor_id=t.requester_id
  JOIN users a ON a.id=t.assignee_id AND a.active=1 AND a.role IN ('agent','admin')
  ${personal?actorJoin:''}
  WHERE ${personal?`${visibleTicket} AND ${ticketParticipant(true,'u.id')}
    AND (u.role<>'agent' OR t.assignee_id=u.id OR t.requester_id=u.id) AND`:''} t.kind='incident' AND t.parent_ticket_id IS NULL AND t.merged_into_id IS NULL AND t.assignee_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM surf_reply_policy p WHERE p.singleton=1
      AND a.id NOT IN (SELECT value FROM json_each(p.approvers)))
    AND (a.role='admin' OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=a.id AND m.group_id=t.group_id))
    AND json_extract(o.detail,'$.intake.proxy')=0
    AND json_extract(o.detail,'$.intake.topic') IN ('pc','mobile','network','app','mail','teams')`;

// A held request may also have an older catalog row. Use only the queue
// during routing, and only the canonical request once it has been routed.
const requesterInDirectory = (alias:'q'|'r') => `EXISTS (
  SELECT 1 FROM users u JOIN departments d ON d.title=u.department
  WHERE u.id=${alias}.requester_id AND u.active=1 AND d.title<>'')`;
const requests = (personal:boolean) => `SELECT r.id,r.version,r.updated_at updatedAt,v.fulfillment_group_id groupId,
    CASE WHEN r.route_json IS NULL AND r.state IN ('manager','owner') THEN 'awaiting_approval'
         WHEN r.route_json IS NULL THEN r.state
         WHEN r.workflow_state GLOB 'step-*' THEN 'awaiting_approval'
         ELSE r.workflow_state END status,NULL topic,
    CASE WHEN r.route_json IS NULL THEN 'legacy' ELSE 'runtime' END model,
    CASE WHEN r.route_json IS NULL THEN r.state ELSE r.workflow_state END rawState,
    r.step_index stepIndex,t.group_id workGroup
  FROM catalog_requests r JOIN catalog_revisions v ON v.item_id=r.item_id AND v.revision=r.catalog_revision
  LEFT JOIN tickets t ON t.id=r.ticket_id
  ${personal?actorJoin:''}
  WHERE ${personal?requestAccessSql().visible+' AND':''} r.workflow_state IS NOT 'routing' AND ${requesterInDirectory('r')}
    AND EXISTS (SELECT 1 FROM operations o WHERE o.action='catalog.submit' AND o.target_id=r.id AND o.actor_id=r.requester_id)
    AND (r.ticket_id IS NULL OR (t.kind='request' AND t.parent_ticket_id IS NULL AND t.merged_into_id IS NULL
      AND t.group_id IN (SELECT id FROM allowed)))
  UNION ALL
  SELECT q.id,q.version,q.updated_at,v.fulfillment_group_id,q.state,NULL,'held',q.state,NULL,NULL
  FROM surf_manager_queue q JOIN catalog_revisions v ON v.item_id=q.item_id AND v.revision=q.catalog_revision
  JOIN operations o ON o.event_id=q.submit_event AND o.action='catalog.submit' AND o.actor_id=q.requester_id
  ${personal?actorJoin+' JOIN users p ON p.id=q.requester_id':''}
  WHERE ${personal?queueVisible+' AND':''} ${requesterInDirectory('q')} AND (q.state='routing' OR (q.state='cancelled' AND NOT EXISTS (SELECT 1 FROM catalog_requests r WHERE r.id=q.id)))`;

type Row = {
  id:string; version:number; updatedAt:string; groupId:string; status:string;
  model:'legacy'|'runtime'|'held'; rawState:string; stepIndex:number|null; workGroup:string|null;
  topic:string; linked:number;
};

export function selection(kind:Kind, grant:Grant, query:Query, id?:string, after?:Position, viewer?:BoundViewer|null) {
  const actors=viewer ? (kind==='incident'?[viewer.userId]:[viewer.userId,viewer.userId]) : [];
  const args:(string|number)[] = [JSON.stringify(grant.groups),...actors,grant.source,kind];
  const conditions = ['c.groupId IN (SELECT id FROM allowed)'];
  if (kind==='request') {
    conditions.push(transferAllowed);
    args.push(grant.client,grant.source,grant.viewerId ?? '',grant.coverage);
  }
  if (grant.coverage==='linked') conditions.push('l.target_id IS NOT NULL');
  if (query.externalRef) { conditions.push('l.external_ref=?'); args.push(query.externalRef); }
  if (id) { conditions.push('c.id=?'); args.push(id); }
  if (query.status) { conditions.push('c.status=?'); args.push(query.status); }
  if (query.updatedFrom) { conditions.push('c.updatedAt>=?'); args.push(query.updatedFrom); }
  if (query.updatedBefore) { conditions.push('c.updatedAt<?'); args.push(query.updatedBefore); }
  if (after) { conditions.push('(c.updatedAt,c.id)>(?,?)'); args.push(after.updatedAt,after.id); }
  args.push(id ? 1 : query.limit+1);
  // Keep the bounded snapshot inside the Worker. Repeating this SQL at
  // admission to the outbound response also catches concurrent moves.
  const sql = `WITH allowed AS (SELECT id FROM support_groups WHERE active=1 AND id IN (SELECT value FROM json_each(?))),
    cases AS (${kind==='incident'?incidents(!!viewer):requests(!!viewer)})
    SELECT json_group_array(json_object('id',id,'version',version,'updatedAt',updatedAt,'groupId',groupId,
      'status',status,'topic',topic,'model',model,'rawState',rawState,'stepIndex',stepIndex,
      'workGroup',workGroup,'linked',linked)) snapshot FROM (
      SELECT c.*,l.target_id IS NOT NULL AS linked FROM cases c
      LEFT JOIN surf_case_links l ON l.source=? AND l.kind=? AND l.target_id=c.id
      WHERE ${conditions.join(' AND ')} ORDER BY c.updatedAt,c.id LIMIT ?
    )`;
  return {sql,args};
}

export function project(row:Row, grant:Grant, kind:Kind, query:Query, viewer:BoundViewer|null=null) {
  const common = { company:grant.company,id:row.id,version:row.version,updatedAt:row.updatedAt,
    activeGroupId:row.groupId,proxy:false,visibleTo:viewer?.userId ?? null,linkedSource:row.linked ? grant.source : null,
    linkedReference:row.linked ? query.externalRef : undefined };
  const data:Case = kind==='incident'
    ? {...common,kind,ticketKind:'incident',parentId:null,mergedInto:null,assigned:true,intakeTopic:row.topic,incidentState:row.status}
    : {...common,kind,request:{model:row.model,state:row.rawState,stepIndex:row.stepIndex},
       work:row.workGroup===null ? null : {activeGroupId:row.workGroup}};
  const item = caseView(grant,viewer,data,Date.now(),query.externalRef);
  if (!item || item.status!==row.status) throw new HttpError(503,'PROJECTION_UNAVAILABLE','案件の状態を確認できません。');
  return item;
}

const audit = `INSERT INTO surf_case_reads
  (correlation_id,company,client_id,kind,operation,result,returned,occurred_at,purpose)`;
export async function externalCases(db:D1DatabaseSession, company:Company, request:Request,
  correlation:string, kind:Kind, id?:string) {
  const url = new URL(request.url);
  const client = await authenticateExternal(request.headers,company.id,company.caseClients ?? [],Date.now());
  // Single reads by ID and delegated reference lookups stay "get"; every
  // collection query (including machine reference lookups) is a "list".
  const operation = id || (client?.grant.mode==='delegated' && url.searchParams.has('externalRef')) ? 'get' : 'list';
  const run = [company.id,company.run];
  if (!client) {
    // Authentication failures have their own bounded window, independent
    // of both the summary endpoint and the quota of authenticated readers.
    const attempt = await db.prepare(`${audit}
      SELECT ?,?,NULL,?,?,CASE WHEN n<10 THEN 'CLIENT_INVALID' ELSE 'CLIENT_LIMIT' END,0,unixepoch(),NULL
      FROM (SELECT count(*) n FROM surf_case_reads WHERE result IN ('CLIENT_INVALID','CLIENT_LIMIT')
        AND occurred_at>unixepoch()-60) WHERE n<=10 AND ${activeRun} RETURNING result`)
      .bind(correlation,company.id,kind,operation,...run).first<string>('result');
    const limited = attempt!=='CLIENT_INVALID';
    const response = json({schemaVersion:1,correlationId:correlation,code:limited?'CLIENT_LIMIT':'CLIENT_INVALID',
      message:limited?'認証の試行上限に達しました。':'個票照会の認証を確認してください。'},limited?429:401);
    if (limited) response.headers.set('retry-after','60');
    return response;
  }

  const {grant,perMinute} = client;
  const receipt = [correlation,company.id,grant.client,kind,operation];
  const readAudit=`INSERT INTO surf_case_reads
    (correlation_id,company,client_id,kind,operation,viewer_id,result,returned,occurred_at,purpose)`;
  let viewer:BoundViewer|null=null;
  try {
    await admitCase(db,company,grant,perMinute,correlation);
    await assertReturnAllowed(db,'case',grant.client);
    viewer=await boundViewer(db,company,grant,request.headers);
    if (request.method!=='GET' || !permits(grant,kind==='incident'?'incident.read':'request.read',
      company.id,viewer,Date.now())) forbidden();
    if (id && !uuid.test(id)) missing();
    const entry = findEntrypoint(request.method, url.pathname);
    if (!entry) missing();
    await checkEntrypointInput(entry, request, url);
    if (id && url.search) invalid('単件照会に検索条件は指定できません。');
    if (viewer && !id && url.searchParams.has('externalRef')
        && [...url.searchParams.keys()].some(key=>key!=='externalRef'))
      invalid('外部参照の照会に他の検索条件は指定できません。');
    const query = caseQuery(kind,url.searchParams,true);
    const {after,encode} = await pagination(company,grant,kind,query,viewer);
    const {sql,args} = selection(kind,grant,query,id,after,viewer);
    const snapshot = await db.prepare(sql).bind(...args).first<string>('snapshot');
    if (!snapshot) throw new Error('Missing case snapshot');
    const rows:Row[] = JSON.parse(snapshot);
    if (id && !rows.length) missing();
    const items = rows.slice(0,query.limit).map(row=>project(row,grant,kind,query,viewer));
    const last = items.at(-1);
    const until = Math.min(grant.expiresAt, viewer ? viewer.expiresAt : grant.expiresAt, Date.now()+300000);
    const nextCursor = last && rows.length>query.limit ? await encode({
      id:last.id,updatedAt:last.updatedAt,until:after?.until ?? until,
    }) : null;

    // Re-read the authorized page and check the key and startup binding in
    // the very statement that authorizes release. No snapshot goes into logs.
    const deadline = Math.min(grant.expiresAt, viewer?.expiresAt ?? grant.expiresAt,
      after?.until ?? grant.expiresAt);
    const allowed = returnAllowedSql('case',grant.client);
    const [accepted,,stopState] = await db.batch([
      db.prepare(`${readAudit} SELECT ?,?,?,?,?,?,'OK',?,unixepoch(),?
        WHERE ${activeRun} AND ${allowed.sql} AND ${clock}<? ${viewer?'AND EXISTS ('+validViewer+')':''} AND (${sql})=?`)
        .bind(...receipt,viewer?.userId ?? null,items.length,grant.purpose,...run,...allowed.args,deadline,
          ...(viewer?[viewer.client,viewer.userId,viewer.hash]:[]),...args,snapshot),
      // Same transaction: IDs exist only together with their admitted read.
      db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
        SELECT ?,?,value,unixepoch() FROM json_each(?)
        WHERE EXISTS (SELECT 1 FROM surf_case_reads WHERE correlation_id=? AND result='OK')
          AND ${allowed.sql}`)
        .bind(correlation,kind,JSON.stringify(items.map(item=>item.id)),correlation,...allowed.args),
      returnState(db,'case',grant.client),
    ]);
    if (accepted.meta.changes!==1) {
      refuseIfStopped(stopState);
      conflict();
    }
    const envelope = {schemaVersion:1,correlationId:correlation,
      ...(viewer?{delegated:true,retrievedAt:new Date().toISOString()}: {})};
    return json(id ? {...envelope,...items[0]} : {...envelope,items,nextCursor});
  } catch (error) {
    const result = error instanceof HttpError ? error : new HttpError(503,'CASE_UNAVAILABLE','個票照会を利用できません。');
    await db.prepare(`${readAudit} SELECT ?,?,?,?,?,?,?,0,unixepoch(),? WHERE ${activeRun}`)
      .bind(...receipt,viewer?.userId ?? null,result.code,grant.purpose,...run).run();
    throw result;
  }
}
