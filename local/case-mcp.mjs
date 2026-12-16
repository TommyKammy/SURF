// Local stdio, one paired SURF login per process. Never read an identity,
// HTTP headers, or a destination from the model or MCP request metadata.
import { randomUUID } from 'node:crypto';
import { constants, open } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const uuid=/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const reference=/^[A-Za-z0-9_-]{1,128}$/;
const identity=/^[a-z][a-z0-9-]{1,31}$/;
const instant=value=>typeof value==='string' && value.length===24 && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString()===value;
const matches=(re,value)=>typeof value==='string' && re.test(value);
const exact=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj)
  && Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const definitions=[
  {name:'get_incident',path:'incidents',description:'Incident 1件の対応状況を取得します。',
    states:['open','working','waiting_user','waiting_vendor','replied','resolved','closed']},
  {name:'get_service_request',path:'requests',description:'サービス申請1件の承認状況を取得します。approved は承認済みを示し、履行完了の判定には使えません。',
    states:['routing','awaiting_approval','returned','approved','rejected','cancelled']},
];
const idSchema={type:'string',pattern:uuid.source};
const timestamp={type:'string',format:'date-time'};
const tools=definitions.map(({name,description,states})=>({
  name,description:description+' ID または外部参照を1つ指定します。該当なしは閲覧可能な範囲に限ります。',
  annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  inputSchema:{type:'object',additionalProperties:false,minProperties:1,maxProperties:1,
    properties:{id:idSchema,externalRef:{type:'string',pattern:reference.source}}},
  outputSchema:{type:'object',additionalProperties:false,required:['result','item','retrievedAt','correlationId'],
    properties:{result:{type:'string',enum:['found','empty']},retrievedAt:timestamp,correlationId:idSchema,
      item:{anyOf:[{type:'null'},{type:'object',additionalProperties:false,required:['id','kind','status','version','updatedAt'],
        properties:{id:idSchema,kind:{const:name==='get_incident'?'incident':'request'},status:{type:'string',enum:states},
          version:{type:'integer',minimum:1},updatedAt:timestamp}}]}}},
}));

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
  return Object.freeze({origin,company,client,key,token:viewer.token,expiresAt:viewer.expiresAt});
}

async function smallJson(response) {
  if (!response.headers.get('content-type')?.startsWith('application/json')) throw Error();
  let bytes=0;
  const parts=[];
  for await (const part of response.body) {
    bytes+=part.length;
    if (bytes>4096) throw Error();
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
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
  if (!matches(uuid,row?.id) || (Object.hasOwn(args,'id') && row.id!==args.id)
    || row.kind!==(def.path==='incidents'?'incident':'request') || !def.states.includes(row.status)
    || !instant(row.updatedAt) || !Number.isSafeInteger(row.version) || row.version<1) throw Error();
  return {id:row.id,kind:row.kind,status:row.status,version:row.version,updatedAt:row.updatedAt};
}

const failures={400:'INVALID_ARGUMENT',401:'AUTH_REQUIRED',403:'FORBIDDEN',404:'UNAVAILABLE',
  409:'CHANGED',429:'RATE_LIMITED',503:'UNAVAILABLE'};
export async function lookup(cfg,params,signal,timeout=5000) {
  const start=performance.now();
  const def=definitions.find(d=>d.name===params.name);
  const args=params.arguments;
  const log={tool:def?.name ?? 'unknown',client:cfg.client,result:'UNKNOWN',count:0,correlationId:randomUUID()};
  const fail=code=>{
    log.result=code;
    return {isError:true,content:[{type:'text',text:JSON.stringify({code,correlationId:log.correlationId})}]};
  };
  const deadline=AbortSignal.timeout(timeout);
  try {
    if (!def) return fail('UNKNOWN_TOOL');
    const byId=exact(args,['id']) && matches(uuid,args.id);
    if (!byId && !(exact(args,['externalRef']) && matches(reference,args.externalRef))) return fail('INVALID_ARGUMENT');
    if (cfg.expiresAt<=Date.now()) return fail('AUTH_REQUIRED');
    const suffix=byId?'/'+args.id:'?externalRef='+encodeURIComponent(args.externalRef);
    const response=await fetch(cfg.origin+'/api/v1/external/'+def.path+suffix,{
      headers:{authorization:'Bearer '+cfg.key,'x-surf-viewer':cfg.token},
      credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.any([deadline,signal]),
    });
    const data=await smallJson(response);
    if (matches(uuid,data?.correlationId)) log.correlationId=data.correlationId;
    if (response.status!==200) return fail(failures[response.status] ?? 'UNKNOWN');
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
  } catch {
    console.error('SURF_MCP_CONFIGURATION_ERROR');
    process.exitCode=1;
  }
}
