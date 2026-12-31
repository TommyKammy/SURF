import { admitCase, clock, run, live, reserved, rejected, emptyLookup } from './external-intake.js';
import { ticketParticipant, type Company } from './company.js';
import { checkEntrypointInput } from './entrypoint-input.js';
import { findEntrypoint } from './entrypoints.js';
import { authenticateExternal } from './external-auth.js';
import { caseQuery, externalReference, ingressKeys, permits, type Grant } from './external-contract.js';
import { selection } from './external-cases.js';
import { conflict, field, forbidden, HttpError, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { definitions, intakeRoute, proxyRequester, proxyTargets } from './incident-intake.js';
import { commit, committed, requestHash, statement, type Context, type Value } from './store.js';
import { assertReturnAllowed, refuseIfStopped, returnAllowedSql, returnState } from './external-stops.js';
import { ticketCreate } from './tickets.js';

const editable = ['title','description','impact','urgency'];
const inputs = [...editable,'topic','application','classification','subcategory','item','intakeVersion'];
type Body = Record<string,unknown>;

// Historical values are valid only for receipt matching or rejection.
// Never route a new ticket or insert a proposal with obsolete levels.
const pathKeys=['classification','subcategory','item'];
async function normalize(company:Company, source:string, ref:string, raw:Body, historical=false) {
  const {snapshot,group,category} = intakeRoute({company},historical
    ? {topic:raw.topic,application:raw.application,intakeVersion:definitions({company}).version} : raw);
  if (!['pc','mobile','network','app','mail','teams'].includes(snapshot.topic)) invalid('受付区分を確認してください。');
  // Only the raw levels enter the immutable fingerprint. No current
  // priority matrix may reinterpret a historical receipt.
  const maxLevel=historical || company.priorities ? 4 : 3;
  const impact=integer(raw.impact,1,maxLevel),urgency=integer(raw.urgency,1,maxLevel);
  const [classification,subcategory,item] = historical ? pathKeys.map(k=>{
    const value=raw[k];
    if (value===undefined || value==='') return undefined;
    if (typeof value!=='string') invalid('分類を確認してください。');
    return value;
  }) : snapshot.path;
  const body = {title:field(raw.title,'件名',140),description:field(raw.description,'詳細',8000),
    impact,urgency,intakeVersion:historical ? raw.intakeVersion : snapshot.version,topic:snapshot.topic,application:snapshot.application ?? undefined,
    classification,subcategory,item};
  const hash = await requestHash('proposal.create',[company.id,source,ref,body]);
  return {group,body,hash,snapshot,category};
}

const receipt = 'INSERT INTO surf_proposal_access(correlation_id,client_id,operation,proposal_id,result,purpose)';
const activeGroup = 'EXISTS (SELECT 1 FROM support_groups g WHERE g.id=p.group_id AND g.active=1)';
const permittedGroup = 'p.group_id IN (SELECT value FROM json_each(?)) AND '+activeGroup;

async function submitProposal(db:D1DatabaseSession, company:Company, grant:Grant, request:Request, correlation:string) {
  const raw = await jsonInput(request,['externalRef',...inputs]);
  const {operation:[,client,key],reference:[,source,ref]} = ingressKeys(company.id,grant.client,grant.source,
    request.headers.get('idempotency-key') ?? '',raw.externalRef);
  const oldLevel=!company.priorities && (raw.impact===4 || raw.urgency===4);
  const replayOnly=oldLevel || raw.intakeVersion!==definitions({company}).version;
  if (typeof raw.intakeVersion!=='string' || !/^1(-[a-f0-9]{64})?$/.test(raw.intakeVersion))
    invalid('受付項目を再読み込みしてください。');
  const {group,body,hash} = await normalize(company,source,ref,raw,replayOnly);
  if (replayOnly) {
    const previous=await db.prepare(`SELECT p.initial_hash,
        EXISTS(SELECT 1 FROM surf_proposal_operations WHERE client_id=? AND operation_id=?) known
      FROM surf_incident_proposals p WHERE p.source=? AND p.external_ref=? AND ${permittedGroup}`)
      .bind(client,key,source,ref,JSON.stringify(grant.groups)).first<{initial_hash:string;known:number}>();
    if (!previous) invalid('受付項目を再読み込みしてください。');
    if (previous.initial_hash!==hash) {
      if (oldLevel && !previous.known) invalid('現在の影響度・緊急度を確認してください。');
      conflict();
    }
  }
  if (!grant.groups.includes(group)) forbidden();
  const id = crypto.randomUUID();
  const current = [company.id,company.run,grant.expiresAt];
  const gate = live;
  const allowed = returnAllowedSql('case',grant.client);
  // Serialize the two independent uniqueness tests and record the lookup
  // result in the same transaction. No writes on a conflicting operation.
  const batch = await db.batch<Record<string,Value>>([
    db.prepare(`INSERT INTO surf_incident_proposals
      (id,source,external_ref,group_id,client_id,correlation_id,initial_hash,input_hash,created_at,updated_at,expires_at)
      SELECT ?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'),${clock}+86400000
      WHERE ?=1 AND ${allowed.sql} AND ${gate} AND EXISTS (SELECT 1 FROM support_groups WHERE id=? AND active=1)
        AND NOT EXISTS (SELECT 1 FROM surf_proposal_operations WHERE client_id=? AND operation_id=?)
        AND NOT EXISTS (SELECT 1 FROM surf_draft_operations WHERE client_id=? AND operation_id=?)
        AND NOT EXISTS (SELECT 1 FROM surf_request_drafts WHERE source=? AND external_ref=?)
        AND NOT EXISTS (SELECT 1 FROM surf_case_links WHERE source=? AND external_ref=?)
      ON CONFLICT(source,external_ref) DO NOTHING`)
      .bind(id,source,ref,group,client,correlation,hash,hash,Number(!replayOnly && company.proposals==='open'),...allowed.args,...current,group,client,key,client,key,source,ref,source,ref),
    db.prepare(`INSERT INTO surf_proposal_payloads SELECT id,? FROM surf_incident_proposals WHERE id=?`)
      .bind(JSON.stringify(body),id),
    db.prepare(`INSERT INTO surf_proposal_operations
      SELECT ?,?,p.id FROM surf_incident_proposals p WHERE p.source=? AND p.external_ref=? AND p.initial_hash=?
        AND NOT EXISTS (SELECT 1 FROM surf_draft_operations WHERE client_id=? AND operation_id=?)
        AND ${permittedGroup} AND (p.id=? OR (${gate})) AND ${allowed.sql}
      ON CONFLICT(client_id,operation_id) DO NOTHING`).bind(client,key,source,ref,hash,client,key,JSON.stringify(grant.groups),id,...current,...allowed.args),
    db.prepare(`${receipt}
      SELECT ?,?,'create',p.id,CASE WHEN p.id=? THEN 'NEW' ELSE 'REPLAY' END,?
      FROM surf_incident_proposals p JOIN surf_proposal_operations o ON o.proposal_id=p.id
      WHERE o.client_id=? AND o.operation_id=? AND p.source=? AND p.external_ref=? AND p.initial_hash=?
        AND ${permittedGroup} AND (p.id=? OR (${gate})) AND ${allowed.sql} RETURNING proposal_id,result`)
      .bind(correlation,client,id,grant.purpose,client,key,source,ref,hash,JSON.stringify(grant.groups),id,...current,...allowed.args),
    db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
      SELECT ?, 'proposal', a.proposal_id, unixepoch() FROM surf_proposal_access a
      WHERE a.correlation_id=? AND a.operation='create'
        AND a.result IN ('NEW','REPLAY') AND a.proposal_id IS NOT NULL AND ${allowed.sql}`)
      .bind(correlation,correlation,...allowed.args),
    returnState(db,'case',grant.client),
  ]);
  const row = batch[3].results[0];
  if (!row) {
    refuseIfStopped(batch.at(-1));
    if (company.proposals!=='open') {
      if (!await reserved(db,client,key,source,ref)) throw new HttpError(503,'INTAKE_PAUSED','新規受付を停止しています。');
    }
    conflict();
  }
  return json({schemaVersion:1,correlationId:correlation,id:row.proposal_id},row.result==='NEW' ? 201 : 200);
}

async function lookup(db:D1DatabaseSession,company:Company,grant:Grant,url:URL,correlation:string,id?:string) {
  if (id && !uuid.test(id)) missing();
  if (id ? url.search : [...url.searchParams.keys()].join(',')!=='externalRef') invalid('候補IDまたは外部参照IDを指定してください。');
  const value = id ?? externalReference(url.searchParams.get('externalRef'));
  const where = `p.source=? AND p.${id?'id':'external_ref'}=? AND ${permittedGroup} AND ${run} AND ${clock}<?`;
  const args = [grant.source,value,JSON.stringify(grant.groups),company.id,company.run,grant.expiresAt];
  const allowed = returnAllowedSql('case',grant.client);
  // The incident itself may have moved since confirmation. Apply the same
  // current, linked case selection as /incidents, in the audit transaction.
  const candidate = await db.prepare(`SELECT p.ticket_id FROM surf_incident_proposals p WHERE ${where}`)
    .bind(...args).first<string>('ticket_id');
  const match = candidate && permits(grant,'incident.read',company.id,null,Date.now())
    ? selection('incident',{...grant,coverage:'linked'},caseQuery('incident',new URLSearchParams()),candidate) : null;
  const statements = [
    db.prepare(`SELECT p.id,p.version,p.ticket_id,p.updated_at,
      CASE WHEN p.state='pending' AND p.expires_at<=${clock} THEN 'expired' ELSE p.state END status
      FROM surf_incident_proposals p WHERE ${where}`).bind(...args),
    db.prepare(`${receipt} SELECT ?,?,'read',p.id,'OK',? FROM surf_incident_proposals p WHERE ${where} AND ${allowed.sql}`)
      .bind(correlation,grant.client,grant.purpose,...args,...allowed.args),
    db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
      SELECT ?, 'proposal', a.proposal_id, unixepoch() FROM surf_proposal_access a
      WHERE a.correlation_id=? AND a.operation='read' AND a.result='OK' AND a.proposal_id IS NOT NULL AND ${allowed.sql}`)
      .bind(correlation,correlation,...allowed.args),
  ];
  let incidentTargetIndex: number | null = null;
  if (match) {
    incidentTargetIndex = statements.length;
    statements.push(db.prepare(`INSERT INTO surf_external_targets(correlation_id,kind,target_id,occurred_at)
      SELECT ?, 'incident', ?, unixepoch()
      WHERE EXISTS (
        SELECT 1 FROM surf_proposal_access a JOIN surf_incident_proposals p ON p.id=a.proposal_id
        WHERE a.correlation_id=? AND a.operation='read' AND a.result='OK' AND p.ticket_id=?
      )
      AND EXISTS (
        SELECT 1 FROM json_each((${match.sql})) j WHERE json_extract(j.value,'$.id')=?
      )
      AND ${allowed.sql}`)
      .bind(correlation,candidate,correlation,candidate,...match.args,candidate,...allowed.args));
  }
  statements.push(returnState(db,'case',grant.client));
  const results = await db.batch(statements);
  type LookupRow = { id:string; status:string; version:number; updated_at:string; ticket_id:string|null };
  const row = results[0].results[0] as LookupRow | undefined;
  if (!row) {
    await emptyLookup(db,company,grant,correlation,receipt,id);
  } else if (results[1].meta.changes!==1) {
    refuseIfStopped(results.at(-1));
    conflict();
  }
  const reveal = incidentTargetIndex!==null && results[incidentTargetIndex].meta.changes===1;
  const item = row ? {id:row.id,status:row.status,version:row.version,updatedAt:row.updated_at,
    ...(reveal ? {incidentId:candidate,acceptedAt:row.updated_at} : {})} : null;
  return json({schemaVersion:1,correlationId:correlation,...(id ? item : {items:item?[item]:[]})});
}

export async function externalProposals(db:D1DatabaseSession,company:Company,request:Request,correlation:string,id?:string) {
  const client = await authenticateExternal(request.headers,company.id,company.caseClients ?? [],Date.now());
  const create = request.method==='POST';
  const operation = create?'create':'read';
  if (!client) {
    const result = await db.prepare(`${receipt}
      SELECT ?,NULL,?,NULL,CASE WHEN n<10 THEN 'CLIENT_INVALID' ELSE 'CLIENT_LIMIT' END,NULL FROM
      (SELECT count(*) n FROM surf_proposal_access WHERE client_id IS NULL AND occurred_at>unixepoch()-60)
      WHERE n<=10 RETURNING result`).bind(correlation,operation).first('result');
    return rejected(correlation,result,'候補受付の認証を確認してください。');
  }
  const {grant} = client;
  try {
    await admitCase(db,company,grant,client.perMinute,correlation);
    await assertReturnAllowed(db,'case',grant.client);
    const url = new URL(request.url);
    if ((create ? id : request.method!=='GET') ||
      !permits(grant,create?'proposal.create':'proposal.read',company.id,null,Date.now())) forbidden();
    const entry = findEntrypoint(request.method, url.pathname);
    if (!entry) missing();
    await checkEntrypointInput(entry, request, url);
    if (create && url.search) forbidden();
    return create ? await submitProposal(db,company,grant,request,correlation)
      : await lookup(db,company,grant,url,correlation,id);
  } catch (err) {
    const error = err instanceof HttpError ? err : new HttpError(503,'PROPOSAL_UNAVAILABLE','候補を処理できません。');
    await db.prepare(`${receipt} VALUES(?,?,?,NULL,?,?)`)
      .bind(correlation,grant.client,operation,error.code,grant.purpose).run();
    throw error;
  }
}

// Staff access is re-evaluated inside each operation gate, including changes
// to the team, approval-only policy and active auditor grants.
const staff = `u.active=1 AND ${ticketParticipant(true,'u.id')}
  AND (u.role='admin' OR (u.role='agent' AND EXISTS
    (SELECT 1 FROM memberships m WHERE m.user_id=u.id AND m.group_id=p.group_id)))
  AND NOT EXISTS (SELECT 1 FROM governance_auditor_grants a
    WHERE a.user_id=u.id AND a.id=(SELECT id FROM governance_auditor_grants WHERE user_id=u.id ORDER BY granted_at DESC,id DESC LIMIT 1)
      AND a.granted_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND a.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NOT EXISTS (SELECT 1 FROM governance_auditor_revocations WHERE grant_id=a.id))`;
const liveRequester = `EXISTS (SELECT 1 FROM users person WHERE person.id=? AND person.active=1
  AND person.role='requester' AND person.version=? AND person.authz_version=?)`;
const latestReview = `NOT EXISTS (SELECT 1 FROM surf_proposal_reviews newer
  WHERE newer.proposal_id=r.proposal_id AND newer.actor_id=r.actor_id AND newer.rowid>r.rowid)`;
const pending = `p.state='pending' AND p.expires_at>${clock}`;
const automation = '(SELECT current_revision FROM automation_state WHERE id=1)';
type Pending = {
  id:string; source:string; external_ref:string; version:number; group_id:string; groupName:string;
  input_hash:string; body:string; expires_at:number; groupVersion:number; automationRevision:number|null;
};
async function current(ctx:Context,id:string) {
  const row = await statement(ctx,`SELECT p.*,b.body,g.name groupName,g.version groupVersion,${automation} automationRevision
    FROM surf_incident_proposals p JOIN surf_proposal_payloads b ON b.proposal_id=p.id
    JOIN support_groups g ON g.id=p.group_id AND g.active=1 JOIN users u ON u.id=?
    WHERE p.id=? AND ${staff} AND ${pending}`,ctx.actor.id,id).first<Pending>();
  if (!row) missing();
  return row;
}

export async function proposalDesk(ctx:Context,path:string[]) {
  const company = ctx.company!;
  const {actor,request} = ctx;
  if (actor.role==='requester' || company.approvers.includes(actor.id)) forbidden();
  const url = new URL(request.url);
  if (path.length===1 && request.method==='GET') {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    integer(offset,0,2147483647);
    if (url.searchParams.get('history')==='1') {
      // A decision remains traceable after a lost browser response. Do not
      // expose the destination of transferred, merged or inaccessible work.
      const {results} = await statement(ctx,`SELECT p.id,p.source,p.external_ref externalRef,
        CASE WHEN p.state='pending' THEN 'expired' ELSE p.state END status,
        t.id ticketId,t.number FROM surf_incident_proposals p JOIN users u ON u.id=?
        LEFT JOIN tickets t ON t.id=p.ticket_id AND t.group_id=p.group_id
          AND t.merged_into_id IS NULL AND t.parent_ticket_id IS NULL
        WHERE ${staff} AND ${activeGroup} AND NOT (${pending})
        ORDER BY p.updated_at DESC,p.id LIMIT 21 OFFSET ?`,actor.id,offset).all();
      return json({items:results.slice(0,20),more:results.length>20});
    }
    // Scope the window before grouping. Each reference still has its own
    // review and expiry, including when a group spans more than one page.
    const {results} = await statement(ctx,`WITH queue AS (
      SELECT p.id,p.source,p.version,p.external_ref externalRef,p.group_id,
        p.created_at createdAt,p.expires_at expiresAt,g.name groupName,json_extract(b.body,'$.title') title,
        json_extract(b.body,'$.topic') topic,json_extract(b.body,'$.application') application,
        json_extract(b.body,'$.impact') impact,json_extract(b.body,'$.urgency') urgency
      FROM surf_incident_proposals p JOIN surf_proposal_payloads b ON b.proposal_id=p.id
      JOIN support_groups g ON g.id=p.group_id AND g.active=1 JOIN users u ON u.id=?
      WHERE ${staff} AND ${pending})
      SELECT id,source,version,externalRef,createdAt,expiresAt,groupName,title,impact,urgency,
        first_value(id) OVER (similar ORDER BY createdAt,id) clusterId,
        count(*) OVER similar similarCount
      FROM queue WINDOW similar AS (PARTITION BY source,group_id,topic,application,lower(trim(title)))
      ORDER BY createdAt,id LIMIT 21 OFFSET ?`,actor.id,offset).all();
    return json({items:results.slice(0,20),more:results.length>20,paused:company.proposals!=='open'});
  }
  const [,id,action] = path;
  if (!uuid.test(id) || url.search) missing();
  const p = await current(ctx,id);
  const original = JSON.parse(p.body);
  const basic = {id,version:p.version,source:p.source,externalRef:p.external_ref,expiresAt:p.expires_at,
    groupName:p.groupName,company:company.id,requester:actor.name,maxLevel:company.priorities?4:3};
  const {version:currentVersion,tree}=definitions(ctx);
  const changedTree=original.intakeVersion!==currentVersion;
  if (request.method==='GET' && path.length===2) {
    const targets=(await proxyTargets(ctx,'incident')).map(({id,name,department})=>({id,name,department}));
    return json({...basic,body:original,targets,
      ...(changedTree ? {reclassify:{version:currentVersion,tree}} : {})});
  }
  if (request.method!=='POST' || !['review','accept','reject'].includes(action)) missing();
  const oldLevel=original.impact>basic.maxLevel || original.urgency>basic.maxLevel;
  const input = await jsonInput(request,action==='review'
    ? ['version','onBehalfOf',...editable,...(changedTree?['intakeVersion','path']:[]),...(oldLevel?['rejectOnly']:[])]
    : ['version','reviewId']);
  if (integer(input.version,1,2147483647)!==p.version) conflict();
  // An out-of-range original can be reviewed for rejection without
  // rewriting it. A decision to accept always requires current levels.
  if (oldLevel && action==='accept') conflict();
  if ('rejectOnly' in input && (input.rejectOnly!==true || Object.keys(input).length!==2)) conflict();
  const rejectOnly=oldLevel && (input.rejectOnly===true || action==='reject');
  const values=action==='review' && !rejectOnly ? {...original,...input} : original;
  if (changedTree && !rejectOnly) {
    if (action!=='review') conflict();
    // A previously selected path must be replaced or explicitly cleared.
    // A review without a path remains possible for unclassified proposals.
    if (input.path!==undefined || original.classification || input.intakeVersion!==undefined) {
      if (input.intakeVersion!==currentVersion || !Array.isArray(input.path) || input.path.length>3
        || input.path.some(v=>typeof v!=='string' || !v)) conflict();
      const path=input.path;
      pathKeys.forEach((key,i)=>values[key]=path[i]);
    }
    values.intakeVersion=currentVersion;
  }
  const data = await normalize(company,p.source,p.external_ref,values,rejectOnly);
  if (data.group!==p.group_id || (rejectOnly && data.hash!==p.input_hash)) conflict();
  const where = `p.id=? AND p.version=? AND p.input_hash=? AND p.group_id=? AND ${pending} AND (${staff})
    AND (EXISTS (SELECT 1 FROM support_groups g WHERE g.id=p.group_id AND g.active=1 AND g.version=?)
    AND ${run} AND ${automation} IS ?)`;
  const args:Value[] = [id,p.version,p.input_hash,p.group_id,p.groupVersion,company.id,company.run,p.automationRevision];
  if (action==='review') {
    // A verified requester belongs to this person's review, never to the
    // external payload or to another reviewer's default selection.
    const target=input.onBehalfOf===undefined ? null : await proxyRequester(ctx,input.onBehalfOf);
    const proxy=target ? {id:target.id,version:target.version,authz:target.authz_version} : null;
    const changed = data.hash!==p.input_hash;
    const version = p.version+Number(changed);
    const result = await commit(ctx,{
      action:'proposal.review',target:id,input:[id,p.version,data.hash,...(proxy?[proxy]:[])],
      gate:`SELECT 1 FROM users u,surf_incident_proposals p WHERE u.id=? AND ${where}
        ${proxy ? 'AND '+liveRequester : ''}`,
      gateArgs:[actor.id,...args,...(proxy?[proxy.id,proxy.version,proxy.authz]:[])],
      detail:`json_set(?, '$.lastTicket', (SELECT coalesce(max(number),0) FROM tickets))`,
      detailArgs:[JSON.stringify({version,inputHash:data.hash,changed,...(proxy?{proxy}:{})})],
      write:(event,now)=>[
        ...(changed ? [
          statement(ctx,`UPDATE surf_proposal_payloads SET body=? WHERE proposal_id=? AND ${committed}`,
            JSON.stringify(data.body),id,event),
          statement(ctx,`UPDATE surf_incident_proposals SET version=?,input_hash=?,updated_at=?
            WHERE id=? AND ${committed}`,version,data.hash,now,id,event),
        ] : []),
        statement(ctx,`INSERT INTO surf_proposal_reviews
          (id,proposal_id,version,input_hash,actor_id,authz,run,automation_revision,group_version,actor_version,reviewed_at,expires_at)
          SELECT ?,?,?,?,?,?,?,?,?, (SELECT version FROM users WHERE id=?), ?,min(expires_at,${clock}+300000)
          FROM surf_incident_proposals WHERE id=? AND ${committed}`,
          event,id,version,data.hash,actor.id,actor.authz_version,company.run,p.automationRevision,
          p.groupVersion,actor.id,now,id,event),
      ],
    });
    const review = await statement(ctx,`SELECT r.id reviewId,r.expires_at reviewUntil FROM surf_proposal_reviews r
      JOIN operations o ON o.event_id=r.id JOIN surf_incident_proposals p ON p.id=r.proposal_id JOIN users u ON u.id=r.actor_id
      WHERE o.actor_id=? AND o.operation_id=? AND ${latestReview} AND p.version=r.version AND r.authz=u.authz_version
        AND r.run=? AND r.expires_at>${clock} AND ${pending} AND ${activeGroup} AND ${staff}`,
      actor.id,result.operationId,company.run).first();
    if (!review) conflict();
    // Match the acceptance watermark (ticket number). Recent same-title
    // arrivals must remain visible even if another requester filed them.
    const {results:matches} = await statement(ctx,`WITH matches AS (
      SELECT t.id,t.number,t.title,t.updated_at,
        lower(trim(t.title))=lower(trim(?)) sameTitle,t.requester_id=? sameRequester
      FROM tickets t JOIN users u ON u.id=?
      JOIN surf_incident_proposals p ON p.id=? AND p.group_id=t.group_id
      WHERE t.kind='incident' AND t.parent_ticket_id IS NULL AND t.merged_into_id IS NULL
        AND t.status IN ('open','pending') AND t.category=? AND ${staff} AND ${activeGroup}
    )
      SELECT id,number,title,sameTitle,sameRequester,count(*) OVER () AS total FROM matches
      ORDER BY sameTitle DESC,CASE WHEN sameTitle THEN number END DESC,
        sameRequester DESC,updated_at DESC,id LIMIT 5`,
      data.body.title,target?.id ?? actor.id,actor.id,id,data.category).all();
    const related=matches.map(({total,...item})=>item);
    return json({...basic,version,...review,
      ...(matches.length && Number(matches[0].total)>related.length ? {
        moreRelated:{remaining:Number(matches[0].total)-related.length,groupId:p.group_id,category:data.category}
      } : {}),
      ...(target ? {requester:target.name,onBehalfOf:target.id,department:target.department} : {}),
      ...(rejectOnly?{rejectOnly:true}:{}),body:data.body,inputHash:data.hash,topicLabel:data.snapshot.label,
      automationRevision:p.automationRevision,related,guidance:data.snapshot.contact ? data.snapshot.department : null});
  }

  if (typeof input.reviewId!=='string' || !uuid.test(input.reviewId) || data.hash!==p.input_hash) conflict();
  const gate = `EXISTS (SELECT 1 FROM surf_incident_proposals p JOIN surf_proposal_reviews r ON r.proposal_id=p.id
    WHERE (${where}) AND (r.id=? AND r.version=p.version AND r.input_hash=p.input_hash
      AND r.actor_id=u.id AND r.authz=u.authz_version AND r.actor_version=u.version AND r.run=?
      AND r.expires_at>${clock} AND r.automation_revision IS ${automation} AND r.group_version=?
      AND ${latestReview}
      AND NOT EXISTS (SELECT 1 FROM surf_case_links l WHERE l.source=p.source AND l.external_ref=p.external_ref)))`;
  args.push(input.reviewId,company.run,p.groupVersion);
  if (action==='accept') {
    // Recover the selection only from the immutable review receipt. The
    // normal intake path checks the proxy grant and routing again.
    const receipt=await statement(ctx,`SELECT json_extract(o.detail,'$.proxy') proxy,
        json_extract(o.detail,'$.lastTicket') lastTicket
      FROM surf_proposal_reviews r JOIN operations o ON o.event_id=r.id
      WHERE r.id=? AND r.actor_id=? AND r.proposal_id=? AND r.run=? AND ${latestReview}`,
      input.reviewId,actor.id,id,company.run).first<{proxy:string|null;lastTicket:number|null}>();
    if (!receipt || receipt.lastTicket===null) conflict();
    const proxy=receipt.proxy ? JSON.parse(receipt.proxy) as {id:string;version:number;authz:number} : null;
    // Another reviewer may have created a matching case from a different
    // reference since the preview. Require a fresh preview, never auto-merge.
    const unchanged=`NOT EXISTS (SELECT 1 FROM tickets newer WHERE newer.number>?
      AND newer.group_id=? AND newer.category=?
      AND newer.kind='incident' AND newer.parent_ticket_id IS NULL AND newer.merged_into_id IS NULL
      AND newer.status IN ('open','pending') AND lower(trim(newer.title))=lower(trim(?)))`;
    return ticketCreate(ctx,undefined,{
      id,reviewId:input.reviewId,hash:data.hash,body:{...data.body,...(proxy?{onBehalfOf:proxy.id}:{})},
      gate:`(${gate} AND (${unchanged}${proxy?' AND '+liveRequester:''}))`,
      args:[...args,receipt.lastTicket,p.group_id,data.category,data.body.title,
        ...(proxy?[proxy.id,proxy.version,proxy.authz]:[])],
    });
  }
  const result = await commit(ctx,{
    action:'proposal.reject',target:id,input:[id,p.version,input.reviewId,data.hash],
    gate:`SELECT 1 FROM users u WHERE u.id=? AND ${gate}`,gateArgs:[actor.id,...args],
    detail:'?',detailArgs:[JSON.stringify({version:p.version,reviewId:input.reviewId,inputHash:data.hash})],
    write:(event,now)=>[statement(ctx,`UPDATE surf_incident_proposals SET state='rejected',version=version+1,
      decision_event=?,updated_at=? WHERE id=? AND ${committed}`,event,now,id,event)],
  });
  return json({...result,status:'rejected'});
}
