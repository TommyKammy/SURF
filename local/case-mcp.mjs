// Local stdio, one paired SURF login per process. Never read an identity,
// HTTP headers, or a destination from the model or MCP request metadata.
import { randomUUID } from 'node:crypto';
import { constants, open } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WeakSecretError, weakSecret } from '../src/secrets.ts';

const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const reference=/^[A-Za-z0-9_-]{1,128}$/;
const cursorPattern=/^[A-Za-z0-9_-]{1,2048}$/;
const identity=/^[a-z][a-z0-9-]{1,31}$/;
const instant=value=>typeof value==='string' && value.length===24 && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString()===value;
const matches=(re,value)=>typeof value==='string' && re.test(value);
const exact=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj)
  && Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
const incidentStates=['open','working','waiting_user','waiting_vendor','replied','resolved','closed'];
const requestStates=['routing','awaiting_approval','returned','approved','rejected','cancelled'];
const definitions=[
  {name:'get_incident',path:'incidents',mode:'get',description:'Incident 1件の対応状況を取得します。',
    states:incidentStates},
  {name:'get_service_request',path:'requests',mode:'get',description:'サービス申請1件の承認状況を取得します。approved は承認済みを示し、履行完了の判定には使えません。',
    states:requestStates},
  {name:'list_incidents',path:'incidents',mode:'list',
    description:'本人に許可された Incident の一覧を updatedAt 昇順で照会します。続きは nextCursor でページ送りします。',
    states:incidentStates},
  {name:'list_service_requests',path:'requests',mode:'list',
    description:'本人に許可されたサービス申請の一覧を updatedAt 昇順で照会します。approved は承認済みを示し、履行完了の判定には使えません。続きは nextCursor でページ送りします。',
    states:requestStates},
];
const idSchema={type:'string',pattern:uuid.source};
const timestamp={type:'string',format:'date-time'};
const listKeys=['status','updatedFrom','updatedBefore','limit','cursor'];
const listInput=states=>({type:'object',additionalProperties:false,properties:{
  status:{type:'string',enum:states},
  updatedFrom:timestamp,
  updatedBefore:timestamp,
  limit:{type:'integer',minimum:1,maximum:50},
  cursor:{type:'string',pattern:cursorPattern.source},
}});
const itemSchema=(kind,states)=>({type:'object',additionalProperties:false,
  required:['id','kind','status','version','updatedAt'],
  properties:{id:idSchema,kind:{const:kind},status:{type:'string',enum:states},
    version:{type:'integer',minimum:1},updatedAt:timestamp}});
const tools=definitions.map(def=>{
  const kind=def.path==='incidents'?'incident':'request';
  const item=itemSchema(kind,def.states);
  if (def.mode==='get') return {
    name:def.name,
    description:def.description+' ID または外部参照を1つ指定します。該当なしは閲覧可能な範囲に限ります。',
    annotations:{...annotations},
    inputSchema:{type:'object',additionalProperties:false,minProperties:1,maxProperties:1,
      properties:{id:idSchema,externalRef:{type:'string',pattern:reference.source}}},
    outputSchema:{type:'object',additionalProperties:false,required:['result','item','retrievedAt','correlationId'],
      properties:{result:{type:'string',enum:['found','empty']},retrievedAt:timestamp,correlationId:idSchema,
        item:{anyOf:[{type:'null'},item]}}},
  };
  return {
    name:def.name,
    description:def.description,
    annotations:{...annotations},
    inputSchema:listInput(def.states),
    outputSchema:{type:'object',additionalProperties:false,
      required:['items','nextCursor','retrievedAt','correlationId'],
      properties:{items:{type:'array',items:item},
        nextCursor:{anyOf:[{type:'string',pattern:cursorPattern.source},{type:'null'}]},
        retrievedAt:timestamp,correlationId:idSchema}},
  };
});

async function secret(file) {
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await handle.stat();
    if (!stat.isFile() || stat.uid!==process.getuid() || (stat.mode&0o077) || stat.size>1024) throw Error();
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

export async function settings(args) {
  const [origin,company,client,keyPath,viewerPath]=args;
  if (args.length!==5 || !matches(identity,company) || !matches(identity,client)
    || !matches(/^http:\/\/(127\.0\.0\.1|localhost):[1-9][0-9]{3,4}$/,origin)
    || new URL(origin).origin!==origin) throw Error();
  const key=await secret(keyPath);
  const viewer=JSON.parse(await secret(viewerPath));
  if (!matches(/^surf_ext_v1_[a-f0-9]{64}$/,key) || !exact(viewer,['origin','company','client','token','expiresAt'])
    || viewer.origin!==origin || viewer.client!==client || viewer.company!==company
    || !matches(/^surf_view_v1_[a-f0-9]{64}$/,viewer.token) || !Number.isSafeInteger(viewer.expiresAt)) throw Error();
  if (process.env.SURF_ENVIRONMENT !== 'development') {
    const weak=[];
    if (weakSecret(key)) weak.push('caseMcp.clientKey');
    if (weakSecret(viewer.token)) weak.push('caseMcp.viewerToken');
    if (weak.length) throw new WeakSecretError(weak);
  }
  return Object.freeze({origin,company,client,key,token:viewer.token,expiresAt:viewer.expiresAt});
}

async function smallJson(response, maxBytes=4096) {
  if (!response.headers.get('content-type')?.startsWith('application/json')) throw Error();
  let bytes=0;
  const parts=[];
  for await (const part of response.body) {
    bytes+=part.length;
    if (bytes>maxBytes) throw Error();
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function projectItem(def,row,id) {
  const kind=def.path==='incidents'?'incident':'request';
  if (!matches(uuid,row?.id) || (id!==undefined && row.id!==id)
      || row.kind!==kind || !def.states.includes(row.status)
      || !instant(row.updatedAt) || !Number.isSafeInteger(row.version) || row.version<1) throw Error();
  return {id:row.id,kind:row.kind,status:row.status,version:row.version,updatedAt:row.updatedAt};
}

function project(def,args,data) {
  if (data?.schemaVersion!==1 || data.delegated!==true || !matches(uuid,data.correlationId)
      || !instant(data.retrievedAt)) throw Error();
  let row=data;
  if (Object.hasOwn(args,'externalRef')) {
    if (!Array.isArray(data.items) || data.items.length>1 || data.nextCursor!==null) throw Error();
    if (!data.items.length) return null;
    row=data.items[0];
  }
  return projectItem(def,row,Object.hasOwn(args,'id')?args.id:undefined);
}

function parseList(def,args) {
  if (args===undefined) args={};
  if (args===null || typeof args!=='object' || Array.isArray(args)) return null;
  if (Object.keys(args).some(key=>!listKeys.includes(key))) return null;
  const {status,updatedFrom,updatedBefore,limit,cursor}=args;
  if (status!==undefined && (typeof status!=='string' || !def.states.includes(status))) return null;
  if (updatedFrom!==undefined && !instant(updatedFrom)) return null;
  if (updatedBefore!==undefined && !instant(updatedBefore)) return null;
  if (updatedFrom!==undefined && updatedBefore!==undefined && updatedFrom>=updatedBefore) return null;
  if (limit!==undefined && (!Number.isSafeInteger(limit) || limit<1 || limit>50)) return null;
  if (cursor!==undefined && !matches(cursorPattern,cursor)) return null;
  const params=new URLSearchParams();
  if (status!==undefined) params.set('status',status);
  if (updatedFrom!==undefined) params.set('updatedFrom',updatedFrom);
  if (updatedBefore!==undefined) params.set('updatedBefore',updatedBefore);
  if (limit!==undefined) params.set('limit',String(limit));
  if (cursor!==undefined) params.set('cursor',cursor);
  const query=params.toString();
  return {suffix:query?'?'+query:'',limit:limit ?? 10};
}

function projectList(def,data,limit) {
  if (data?.schemaVersion!==1 || data.delegated!==true || !matches(uuid,data.correlationId)
      || !instant(data.retrievedAt) || !Array.isArray(data.items) || data.items.length>limit) throw Error();
  const nextCursor=data.nextCursor;
  if (nextCursor!==null && !matches(cursorPattern,nextCursor)) throw Error();
  if (nextCursor!==null && !data.items.length) throw Error();
  return {items:data.items.map(row=>projectItem(def,row)),nextCursor};
}

const failures={400:'INVALID_ARGUMENT',401:'AUTH_REQUIRED',403:'FORBIDDEN',404:'UNAVAILABLE',
  409:'CHANGED',429:'RATE_LIMITED',503:'UNAVAILABLE'};
const stoppedMessage='管理者が外部への返却を止めています。';
export async function lookup(cfg,params,signal,timeout=5000) {
  const start=performance.now();
  const def=definitions.find(d=>d.name===params.name);
  const args=params.arguments;
  const log={tool:def?.name ?? 'unknown',client:cfg.client,result:'UNKNOWN',count:0,correlationId:randomUUID()};
  const fail=(code,message)=>{
    log.result=code;
    return {isError:true,content:[{type:'text',text:message ?? JSON.stringify({code,correlationId:log.correlationId})}]};
  };
  const deadline=AbortSignal.timeout(timeout);
  try {
    if (!def) return fail('UNKNOWN_TOOL');
    let suffix, requestedLimit;
    if (def.mode==='list') {
      const parsed=parseList(def,args);
      if (!parsed) return fail('INVALID_ARGUMENT');
      suffix=parsed.suffix;
      requestedLimit=parsed.limit;
    } else {
      const byId=exact(args,['id']) && matches(uuid,args.id);
      if (!byId && !(exact(args,['externalRef']) && matches(reference,args.externalRef))) return fail('INVALID_ARGUMENT');
      suffix=byId?'/'+args.id:'?externalRef='+encodeURIComponent(args.externalRef);
    }
    if (cfg.expiresAt<=Date.now()) return fail('AUTH_REQUIRED');
    const response=await fetch(cfg.origin+'/api/v1/external/'+def.path+suffix,{
      headers:{authorization:'Bearer '+cfg.key,'x-surf-viewer':cfg.token},
      credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.any([deadline,signal]),
    });
    const data=await smallJson(response,def.mode==='list'?20480:4096);
    if (matches(uuid,data?.correlationId)) log.correlationId=data.correlationId;
    if (response.status===403 && data?.code==='EXTERNAL_STOPPED') return fail('EXTERNAL_STOPPED',stoppedMessage);
    if (response.status!==200) return fail(failures[response.status] ?? 'UNKNOWN');
    if (def.mode==='list') {
      const {items,nextCursor}=projectList(def,data,requestedLimit);
      if (cfg.expiresAt<=Date.now()) return fail('AUTH_REQUIRED');
      log.result=items.length?'ok':'empty';
      log.count=items.length;
      const result={items,nextCursor,retrievedAt:data.retrievedAt,correlationId:log.correlationId};
      return {structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]};
    }
    const item=project(def,args,data);
    if (cfg.expiresAt<=Date.now()) return fail('AUTH_REQUIRED');
    log.result=item?'found':'empty';
    log.count=item?1:0;
    const result={result:log.result,item,correlationId:log.correlationId,retrievedAt:data.retrievedAt};
    return {structuredContent:result,content:[{type:'text',text:JSON.stringify(result)}]};
  } catch {
    return fail(deadline.aborted?'TIMEOUT':signal.aborted?'CANCELLED':'UNKNOWN');
  } finally {
    console.error(JSON.stringify({...log,elapsedMs:Math.round(performance.now()-start)}));
  }
}

if (import.meta.main) {
  try {
    const cfg=await settings(process.argv.slice(2));
    const server=new Server({name:'surf-case-lookup',version:'1.0.0'},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema,()=>({tools}));
    server.setRequestHandler(CallToolRequestSchema,({params},{signal})=>lookup(cfg,params,signal));
    await server.connect(new StdioServerTransport());
  } catch (error) {
    console.error(error instanceof WeakSecretError ? error.message : 'SURF_MCP_CONFIGURATION_ERROR');
    process.exitCode=1;
  }
}
