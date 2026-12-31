import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomBytes,randomUUID} from 'node:crypto';
import {chmod,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {site,temporary,ok,browser} from './company-helpers.mjs';
import {chromeAvailable,sleep} from './chrome.mjs';
import {client} from './proposal-helpers.mjs';
import {drafts,answers,itemId} from './draft-helpers.mjs';
import {caseClientsFor} from '../local/case-client.mjs';
import {settings} from '../local/case-mcp.mjs';

const scopes=['incident.read','request.read'];
const delegated=(viewerId='requester',overrides={},company='alpha')=>
  client(company,'lookup-'+viewerId,scopes,{mode:'delegated',viewerId,coverage:'group',...overrides});
const pc={itemId:'pc-loan',revision:1,answers:{model:'Windows ノート',startDate:'2028-01-10',pickup:'東京本社',reason:'private answer'}};
const read=(s,c,proof,path)=>fetch(s.origin+'/api/v1/external/'+path,{headers:{
  authorization:'Bearer '+c.key,...(proof?{'x-surf-viewer':proof.token}:{})}});
const pair=(s,c,cookie)=>s.call('case-viewers',cookie,{client:c.config.grant.client,action:'issue'}).then(ok);
const config=clients=>({intake:true,caseClients:clients.map(c=>c.config)});
async function setup(t,clients=[delegated()]) {
  const s=await site(t,'alpha',config(clients));
  const [user,agent,boss]=await Promise.all(['requester','agent','manager'].map(s.login));
  const {ticket}=await ok(await s.call('tickets',user,{title:'hidden subject',description:'private description',
    impact:2,urgency:2,intakeVersion:'1',topic:'network'}));
  await ok(await s.call('tickets/'+ticket.id+'/accept',agent,{}));
  const {targetId}=await ok(await s.call('requests',user,pc));
  const link=(ref,kind,id)=>s.db.prepare('INSERT INTO surf_case_links VALUES(?,?,?,?)').bind('watch',ref,kind,id).run();
  await link('event-1','incident',ticket.id);
  await link('order-2','request',targetId);
  return {...s,user,agent,boss,incident:ticket.id,request:targetId,clients};
}

async function connect(t,c,proof) {
  const dir=await temporary(t);
  const key=join(dir,'client.key'),viewer=join(dir,'viewer.json');
  await writeFile(key,c.key,{mode:0o600});
  await writeFile(viewer,JSON.stringify(proof),{mode:0o600});
  const args=[proof.origin,proof.company,proof.client,key,viewer];
  const transport=new StdioClientTransport({command:process.execPath,args:['local/case-mcp.mjs',...args],stderr:'pipe'});
  let log='';
  transport.stderr.on('data',chunk=>{ log+=chunk; });
  const mcp=new Client({name:'surf-test',version:'1.0.0'});
  t.after(()=>mcp.close());
  await mcp.connect(transport);
  return {args,mcp,logs:()=>log,call:(name,input)=>mcp.callTool({name,arguments:input})};
}
function error(result,code) {
  assert.equal(result.isError,true);
  assert.equal(result.structuredContent,undefined);
  assert.equal(JSON.parse(result.content[0].text).code,code);
}

test('stdio exposes only two read-only single reads and two read-only lists, matching HTTP without business writes',async t=>{
  const s=await setup(t),[c]=s.clients;
  const proof=await pair(s,c,s.user);
  const {mcp,call,logs}=await connect(t,c,proof);
  const {tools}=await mcp.listTools();
  assert.deepEqual(tools.map(x=>x.name),['get_incident','get_service_request','list_incidents','list_service_requests']);
  for (const tool of tools) {
    assert.deepEqual(tool.annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false});
    assert.equal(tool.inputSchema.additionalProperties,false);
    assert.equal(tool.outputSchema.additionalProperties,false);
  }
  const listIncidents=tools.find(x=>x.name==='list_incidents');
  const listRequests=tools.find(x=>x.name==='list_service_requests');
  for (const tool of [listIncidents,listRequests]) {
    assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(),['cursor','limit','status','updatedBefore','updatedFrom']);
    assert.deepEqual(tool.outputSchema.required,['items','nextCursor','retrievedAt','correlationId']);
    assert.equal(tool.inputSchema.properties.limit.minimum,1);
    assert.equal(tool.inputSchema.properties.limit.maximum,50);
    assert.match(tool.inputSchema.properties.cursor.pattern,/2048/);
  }
  assert.match(listRequests.description,/approved は承認済み/);
  assert.match(listRequests.description,/履行完了の判定には使えません/);
  assert.match(tools.find(x=>x.name==='get_service_request').description,/履行完了の判定には使えません/);
  const snapshot=()=>Promise.all(['tickets','catalog_requests','catalog_approvals','replies','operations','delivery_events'].map(
    async table=>(await s.db.prepare('SELECT * FROM '+table).all()).results));
  const before=await snapshot();
  for (const [name,path,id,externalRef] of [['get_incident','incidents',s.incident,'event-1'],
      ['get_service_request','requests',s.request,'order-2']]) {
    const {schemaVersion,correlationId,retrievedAt,delegated,...expected}=await ok(await read(s,c,proof,path+'/'+id));
    assert.equal(delegated,true);
    for (const args of [{id},{externalRef}]) {
      const result=await call(name,args),data=result.structuredContent;
      assert.equal(data.result,'found');
      assert.deepEqual(data.item,expected);
      assert.deepEqual(JSON.parse(result.content[0].text),data);
      assert.ok(Date.parse(data.retrievedAt));
      assert.notEqual(data.correlationId,correlationId);
      const row=await s.db.prepare('SELECT viewer_id,returned,result,operation FROM surf_case_reads WHERE correlation_id=?')
        .bind(data.correlationId).first();
      assert.deepEqual(row,{viewer_id:'requester',returned:1,result:'OK',operation:'get'});
      assert.doesNotMatch(JSON.stringify(result),/private|requester|manager|hidden subject|surf_(view|ext)|groupId/);
    }
  }
  for (const [name,path,tool] of [['list_incidents','incidents','list_incidents'],
      ['list_service_requests','requests','list_service_requests']]) {
    const page=await ok(await read(s,c,proof,path));
    assert.equal(page.delegated,true);
    assert.equal(page.nextCursor,null);
    const httpItems=page.items;
    const result=await call(name,{}),data=result.structuredContent;
    assert.deepEqual(Object.keys(data).sort(),['correlationId','items','nextCursor','retrievedAt']);
    assert.deepEqual(data.items,httpItems);
    assert.equal(data.nextCursor,null);
    assert.deepEqual(JSON.parse(result.content[0].text),data);
    assert.equal(result.content[0].text,JSON.stringify(data));
    assert.ok(Date.parse(data.retrievedAt));
    assert.doesNotMatch(JSON.stringify(result),/private|requester|manager|hidden subject|surf_(view|ext)|groupId/);
    const row=await s.db.prepare('SELECT viewer_id,returned,result,operation FROM surf_case_reads WHERE correlation_id=?')
      .bind(data.correlationId).first();
    assert.deepEqual(row,{viewer_id:'requester',returned:httpItems.length,result:'OK',operation:'list'});
    const rowLog=logs().trim().split('\n').map(JSON.parse).findLast(x=>x.tool===tool && x.count===httpItems.length);
    assert.equal(rowLog.result,'ok');
    assert.equal(rowLog.correlationId,data.correlationId);
  }
  const empty=await call('get_incident',{externalRef:'not-found'});
  assert.equal(empty.structuredContent.result,'empty');
  assert.equal(empty.structuredContent.item,null);
  error(await call('get_incident',{id:randomUUID()}),'UNAVAILABLE');
  for (const args of [{},{id:'invalid'},{externalRef:'../private'},{id:s.incident,externalRef:'event-1'},
    {id:s.incident,limit:51},{id:s.incident,userId:'requester'},{id:s.incident,url:'https://example.invalid'},
    {externalRef:'event-1',client:'lookup-agent'},{externalRef:'event-1',cursor:'token'}])
    error(await call('get_incident',args),'INVALID_ARGUMENT');
  for (const name of ['approve','close','fetch','update_incident','resolve_incident','list_requests','__proto__'])
    error(await call(name,{id:s.request}),'UNKNOWN_TOOL');
  assert.deepEqual(await snapshot(),before);
  await mcp.close();
  assert.ok(!logs().includes(c.key) && !logs().includes(proof.token) && !logs().includes(s.incident));
  assert.doesNotMatch(logs(),/event-1|order-2|hidden subject|private|example.invalid/);
  for(const line of logs().trim().split('\n')) {
    const row=JSON.parse(line);
    assert.deepEqual(Object.keys(row).sort(),['client','correlationId','count','elapsedMs','result','tool']);
    assert.ok(row.elapsedMs>=0);
  }
  assert.equal((await read(s,c,proof,'requests/'+s.request)).status,200);
  assert.equal((await s.call('requests/'+s.request,s.user)).status,200);
});

test('no fallback or sharing across companies, identities, groups or a reassignment in the same group',async t=>{
  const mine=delegated(),desk=delegated('agent'),peer=delegated('desk-peer'),outside=delegated('admin',{groups:['platform']});
  const machine=client('alpha','machine',scopes,{coverage:'group'});
  const s=await setup(t,[mine,desk,peer,outside,machine]);
  const [owner,assignee,colleague,otherGroup]=await Promise.all([
    pair(s,mine,s.user),pair(s,desk,s.agent),pair(s,peer,await s.login('desk-peer')),pair(s,outside,await s.login('admin'))]);
  const path='incidents/'+s.incident;
  for (const [key,proof,status] of [[mine,null,401],[mine,assignee,401],[machine,owner,403],
      [delegated('requester',{},'bravo'),owner,401],[{key:'a'.repeat(64)},owner,401],
      [peer,colleague,404],[outside,otherGroup,404]]) {
    assert.equal((await read(s,key,proof,path)).status,status);
  }
  assert.equal((await s.call('case-viewers',s.agent,{client:mine.config.grant.client,action:'issue'})).status,403);
  assert.equal((await s.call('case-viewers',s.user,{client:mine.config.grant.client,action:'issue',userId:'agent'})).status,400);
  for (const invalid of ['incidents?limit=1.5','incidents?limit=51','incidents?unknown=1',
    'incidents?externalRef=event-1&limit=1','incidents?externalRef=event-1&status=working',
    'incidents?externalRef=event-1&cursor=token','incidents?externalRef=event-1&updatedFrom=2026-12-16T00:00:00.000Z',
    'incidents?externalRef=','incidents?updatedFrom=2026-12-16T00:00:00Z',
    'incidents?externalRef=x&externalRef=y',path+'?externalRef=event-1'])
    assert.equal((await read(s,mine,owner,invalid)).status,400);
  assert.equal((await read(s,mine,owner,'incidents?limit=1')).status,200);
  const byReference=await ok(await read(s,mine,owner,'incidents?externalRef=event-1'));
  assert.deepEqual(byReference.items.map(x=>x.id),[s.incident]);
  assert.equal(byReference.nextCursor,null);
  const a=await connect(t,desk,assignee),b=await connect(t,peer,colleague);
  const byRef=async mcp=>(await mcp.call('get_incident',{externalRef:'event-1'})).structuredContent.result;
  assert.deepEqual(await Promise.all([byRef(a),byRef(b)]),['found','empty']);
  await s.db.prepare("UPDATE tickets SET assignee_id='desk-peer',version=version+1 WHERE id=?").bind(s.incident).run();
  assert.deepEqual(await Promise.all([byRef(a),byRef(b)]),['empty','found']);
  error(await a.call('get_incident',{id:s.incident}),'UNAVAILABLE');
  assert.equal((await read(s,mine,owner,path)).status,200);
  await s.db.prepare("DELETE FROM memberships WHERE user_id='desk-peer' AND group_id='helpdesk'").run();
  await s.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES('desk-peer','helpdesk')").run();
  error(await b.call('get_incident',{id:s.incident}),'AUTH_REQUIRED');
});

test('a paired process loses access on rotation, revocation, expiry, user changes or logout',async t=>{
  const s=await setup(t),[c]=s.clients;
  const issue=()=>pair(s,c,s.user),status=async p=>(await read(s,c,p,'requests/'+s.request)).status;
  const first=await issue();
  const adapter=await connect(t,c,first);
  const next=await issue();
  error(await adapter.call('get_service_request',{id:s.request}),'AUTH_REQUIRED');
  assert.equal(await status(next),200);
  await ok(await s.call('case-viewers',s.user,{client:next.client,action:'revoke'}));
  assert.equal(await status(next),401);
  const expired=await issue();
  await s.db.prepare('UPDATE surf_case_viewers SET expires_at=0').run();
  assert.equal(await status(expired),401);
  const stale=await issue();
  await s.db.prepare("UPDATE users SET department='IT' WHERE id='requester'").run();
  assert.equal(await status(stale),401);
  const last=await issue();
  await ok(await s.call('local/logout',s.user,{}));
  assert.equal(await status(last),401);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_case_viewers').first('n'),0);
});

test('request ACL follows manager, delegated period, cancellation and held queue, including linked reads',async t=>{
  const boss=delegated('manager'),agent=delegated('agent'),owner=delegated(),linked=delegated('service-owner',{coverage:'linked'});
  const s=await drafts(t,{clients:[boss,agent,owner,linked],requestDrafts:[]});
  const desk=await s.login('agent'),user=await pair(s,owner,s.user),manager=await pair(s,boss,s.boss);
  const work=await pair(s,agent,desk),service=await pair(s,linked,await s.login('service-owner'));
  const submit=async()=>(await ok(await s.call('requests',s.user,{itemId,revision:1,answers}))).targetId;
  const id=await submit();
  const status=async(c,proof,target=id)=>(await read(s,c,proof,'requests/'+target)).status;
  assert.equal(await status(boss,manager),200);
  assert.equal(await status(agent,work),404);
  const delegation=await ok(await s.call('approval-delegations',s.boss,{delegateId:'agent',reason:'away',
    startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+3600000).toISOString()}));
  assert.equal(await status(agent,work),200);
  await ok(await s.call('approval-delegations/'+delegation.targetId+'/cancel',s.boss,{version:1,reason:'back'}));
  assert.equal(await status(agent,work),404);
  const legacy=(await ok(await s.call('requests',s.user,pc))).targetId;
  await ok(await s.call('requests/'+legacy+'/decision',s.boss,{version:1,decision:'approve'}));
  assert.equal(await status(linked,service,legacy),404);
  await s.db.prepare("INSERT INTO surf_case_links VALUES('watch','req-1','request',?)").bind(legacy).run();
  assert.equal(await status(linked,service,legacy),200);
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const held=await submit();
  assert.equal((await ok(await read(s,owner,user,'requests/'+held))).status,'routing');
  assert.equal(await status(agent,work,held),200);
  assert.equal(await status(boss,manager,held),404);
  await ok(await s.call('requests/'+held+'/cancel',s.user,{version:1}));
  assert.equal(await status(agent,work,held),404);
  assert.equal((await ok(await read(s,owner,user,'requests/'+held))).status,'cancelled');
});

test('server quota is shared by HTTP and MCP, and local files and grants are fail closed',async t=>{
  const c=delegated();
  c.config.perMinute=1;
  for (const change of [{viewerId:''},{mode:'machine'},{scopes:['draft.create']},{viewerId:'../user'}])
    assert.throws(()=>caseClientsFor('alpha',[{...c.config,grant:{...c.config.grant,...change}}]));
  const s=await setup(t,[c]),proof=await pair(s,c,s.user);
  const {args,call}=await connect(t,c,proof);
  await ok(await read(s,c,proof,'incidents/'+s.incident));
  error(await call('get_incident',{id:s.incident}),'RATE_LIMITED');
  assert.equal(await s.db.prepare("SELECT count(*) n FROM surf_case_reads WHERE result='CASE_LIMIT'").first('n'),1);
  for (const [index,value] of [[0,'https://example.invalid'],[0,s.origin+'/other'],[1,'bravo'],[2,'wrong-client']])
    await assert.rejects(settings(args.with(index,value)));
  await chmod(args[4],0o644);
  await assert.rejects(settings(args));
  const off=await site(t,'bravo');
  assert.equal((await off.call('case-viewers',await off.login('requester'),{client:'x',action:'issue'})).status,404);
  assert.equal((await read(off,c,proof,'incidents/'+s.incident)).status,404);
});

test('stdio distinguishes unavailable, unknown and timeout, refuses redirects and never forwards arbitrary content',async t=>{
  const c=delegated(),id=randomUUID(),calls=[];
  let mode='extra';
  const server=createServer((req,res)=>{
    calls.push(req.url);
    if (mode==='timeout') return;
    if (mode==='redirect') return res.writeHead(302,{location:'/private'}).end();
    if (mode==='stopped') return res.writeHead(403,{'content-type':'application/json'})
      .end(JSON.stringify({code:'EXTERNAL_STOPPED',correlationId:randomUUID()}));
    const response={schemaVersion:1,delegated:true,correlationId:randomUUID(),retrievedAt:new Date().toISOString(),
      id,kind:'incident',status:'working',version:2,updatedAt:new Date().toISOString(),note:'nonpublic'};
    if (mode==='wrong') response.id=randomUUID();
    if (mode==='unverified') delete response.delegated;
    if (mode==='bad') response.status='nonpublic';
    if (mode==='oversize') response.note='x'.repeat(5000);
    res.writeHead(mode==='down'?503:200,{'content-type':'application/json'}).end(JSON.stringify(response));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const proof={origin:'http://127.0.0.1:'+server.address().port,company:'alpha',client:c.config.grant.client,
    token:'surf_view_v1_'+randomBytes(32).toString('hex'),expiresAt:Date.now()+60000};
  const {call,logs}=await connect(t,c,proof);
  const good=await call('get_incident',{id});
  assert.equal(good.structuredContent.item.id,id);
  assert.doesNotMatch(JSON.stringify(good),/nonpublic/);
  for (const [state,code] of Object.entries({wrong:'UNKNOWN',bad:'UNKNOWN',unverified:'UNKNOWN',oversize:'UNKNOWN',
    redirect:'UNKNOWN',down:'UNAVAILABLE',timeout:'TIMEOUT'})) {
    mode=state;
    error(await call('get_incident',{id}),code);
  }
  mode='stopped';
  const stopped=await call('get_incident',{id});
  assert.equal(stopped.isError,true);
  assert.equal(stopped.structuredContent,undefined);
  assert.equal(stopped.content[0].text,'管理者が外部への返却を止めています。');
  assert.equal(logRows(logs()).at(-1).result,'EXTERNAL_STOPPED');
  assert.deepEqual(calls,Array(9).fill('/api/v1/external/incidents/'+id));
  assert.doesNotMatch(logs(),/nonpublic|surf_view|surf_ext/);
});

test('Chrome only offers pairing to the configured account and the downloaded file can be revoked', {skip:!chromeAvailable},async t=>{
  const s=await setup(t),[c]=s.clients;
  const dir=await temporary(t);
  for (const persona of ['agent','requester']) await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:dir});
    await cdp.send('Page.navigate',{url:s.origin});
    const click=async selector=>{
      await until(`!!document.querySelector('${selector}')`);
      await evaluate(`document.querySelector('${selector}').click()`);
    };
    await click(`[data-action=login][data-id="${persona}"]`);
    await until("location.hash==='#home' && !document.querySelector('#account').hidden");
    await click('#account');
    await until("!!document.querySelector('dialog[open] .account-menu')");
    if (persona==='agent') {
      assert.equal(await evaluate("!!document.querySelector('[data-viewer]')"),false);
      return;
    }
    await click('dialog[open] details summary');
    await click('[data-viewer][value=issue]');
    await until("document.querySelector('[data-viewer-status]').textContent.includes('有効期限')");
    const file=join(dir,'surf-'+c.config.grant.client+'.json');
    let proof;
    for (let i=0;i<100 && !proof;i++) {
      try {proof=JSON.parse(await readFile(file,'utf8'));} catch {await sleep(50);}
    }
    assert.ok(proof);
    assert.equal(proof.origin,s.origin);
    assert.equal((await read(s,c,proof,'requests/'+s.request)).status,200);
    assert.equal(await evaluate("document.body.innerText.includes('surf_view_v1_')"),false);
    await click('[data-viewer][value=revoke]');
    await until("document.querySelector('[data-viewer-status]').textContent.includes('失効')");
    assert.equal((await read(s,c,proof,'requests/'+s.request)).status,401);
  });
});

test('closing the issuing session after selection denies the pending response at the audit gate',async t=>{
  const {build}=await import('esbuild');
  const {fileURLToPath}=await import('node:url');
  const {start}=await import('../local/runtime.mjs');
  const dir=await temporary(t),path=join(dir,'race.mjs');
  await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),contents:`
    import worker from './index.ts';
    export default {fetch(req,env,ctx) {
      if (!req.headers.has('x-surf-viewer')) return worker.fetch(req,env,ctx);
      const DB={withSession(mode) {
        const db=env.DB.withSession(mode);
        return {batch:stmts=>db.batch(stmts),prepare(sql) {
          const stmt=db.prepare(sql);
          if (!sql.startsWith('WITH allowed')) return stmt;
          return {bind(...args) {return {async first(column) {
            const result=await stmt.bind(...args).first(column);
            if (JSON.parse(result).length)
              await db.prepare('DELETE FROM local_sessions WHERE token IN (SELECT session_hash FROM surf_case_viewers)').run();
            return result;
          }}}};
        }};
      }};
      return worker.fetch(req,{...env,DB},ctx);
    }};
  `},outfile:path,format:'esm',bundle:true,platform:'browser',target:'es2023'});
  const c=delegated();
  const app=await start({company:{id:'alpha',mode:'demo',...config([c])},modules:[{type:'ESModule',path}],modulesRoot:dir});
  t.after(()=>app.mf.dispose());
  const origin=app.url.origin;
  const call=(url,cookie,body)=>fetch(origin+'/api/v1/'+url,{method:'POST',headers:{origin,...(cookie?{cookie}:{}),
    'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(body)});
  const cookie=(await call('local/login',null,{persona:'requester'})).headers.get('set-cookie').split(';')[0];
  const proof=await pair({call},c,cookie);
  const {targetId}=await ok(await call('requests',cookie,pc));
  const result=await read({origin},c,proof,'requests/'+targetId);
  assert.equal(result.status,409);
  const body=await result.json();
  assert.equal(body.id,undefined);
  const audit=await app.db.prepare('SELECT returned,result FROM surf_case_reads WHERE correlation_id=?').bind(body.correlationId).first();
  assert.deepEqual(audit,{returned:0,result:'CONFLICT'});
});

const listUrl=(path,params={})=>{
  const query=new URLSearchParams(params).toString();
  return path+(query?'?'+query:'');
};
const auditRow=(s,correlationId)=>s.db.prepare(
  'SELECT viewer_id,returned,result,operation FROM surf_case_reads WHERE correlation_id=?').bind(correlationId).first();
const logRows=text=>text.trim()?text.trim().split('\n').map(line=>JSON.parse(line)):[];

test('list tools match HTTP lists for both kinds and filters, with list audit and minimal stderr logs',async t=>{
  const s=await setup(t,[delegated()]);
  const [c]=s.clients;
  const proof=await pair(s,c,s.user);
  const createIncident=async title=>{
    const {ticket}=await ok(await s.call('tickets',s.user,{title,description:'private body',impact:2,urgency:2,intakeVersion:'1',topic:'network'}));
    await ok(await s.call('tickets/'+ticket.id+'/accept',s.agent,{}));
    return ticket.id;
  };
  const incidentIds=[s.incident];
  for (let i=0;i<3;i++) incidentIds.push(await createIncident('list subject '+i));
  const requestIds=[s.request];
  const submit=async()=>(await ok(await s.call('requests',s.user,pc))).targetId;
  const awaiting=await submit();
  const cancelled=await submit();
  await ok(await s.call('requests/'+cancelled+'/cancel',s.user,{version:1}));
  requestIds.push(awaiting,cancelled);
  const stamp='2026-12-16T00:00:00.000Z';
  await s.db.prepare("UPDATE tickets SET updated_at=? WHERE kind='incident'").bind(stamp).run();
  await s.db.prepare('UPDATE catalog_requests SET updated_at=?').bind(stamp).run();
  const {mcp,call,logs}=await connect(t,c,proof);
  const checks=[
    ['list_incidents','incidents',{},{}],
    ['list_incidents','incidents',{status:'working',limit:2},{status:'working',limit:2}],
    ['list_incidents','incidents',{updatedFrom:'2026-12-16T00:00:00.000Z',updatedBefore:'2026-12-17T00:00:00.000Z',limit:2},
      {updatedFrom:'2026-12-16T00:00:00.000Z',updatedBefore:'2026-12-17T00:00:00.000Z',limit:2}],
    ['list_service_requests','requests',{},{}],
    ['list_service_requests','requests',{status:'cancelled'},{status:'cancelled'}],
    ['list_service_requests','requests',{status:'awaiting_approval'},{status:'awaiting_approval'}],
  ];
  for (const [tool,path,mcpArgs,httpParams] of checks) {
    const http=await ok(await read(s,c,proof,listUrl(path,httpParams)));
    const result=await call(tool,mcpArgs),data=result.structuredContent;
    assert.ok(!result.isError);
    assert.equal(data.delegated,undefined);
    assert.equal(data.nextCursor===null,http.nextCursor===null);
    assert.deepEqual(data.items,http.items);
    assert.ok(data.items.length<=(Number(httpParams.limit)||10));
    assert.equal(result.content[0].text,JSON.stringify(data));
    const row=await auditRow(s,data.correlationId);
    assert.deepEqual(row,{viewer_id:'requester',returned:http.items.length,result:'OK',operation:'list'});
  }
  const cancelledPage=await call('list_service_requests',{status:'cancelled'});
  assert.deepEqual(cancelledPage.structuredContent.items.map(x=>x.id),[cancelled]);
  const awaitingPage=await call('list_service_requests',{status:'awaiting_approval'});
  assert.ok(awaitingPage.structuredContent.items.some(x=>x.id===awaiting));
  assert.ok(!awaitingPage.structuredContent.items.some(x=>x.id===cancelled));
  for (const [tool,path,ids] of [['list_incidents','incidents',incidentIds],
      ['list_service_requests','requests',requestIds]]) {
    const expected=[...ids].sort();
    const mt=[],ht=[];
    let mcpCursor,httpCursor;
    for (let page=0;page<10;page++) {
      const m=await call(tool,{limit:1,...(mcpCursor?{cursor:mcpCursor}:{})});
      assert.ok(!m.isError);
      mt.push(...m.structuredContent.items.map(x=>x.id));
      mcpCursor=m.structuredContent.nextCursor;
      const h=await ok(await read(s,c,proof,listUrl(path,{limit:1,...(httpCursor?{cursor:httpCursor}:{})})));
      ht.push(...h.items.map(x=>x.id));
      httpCursor=h.nextCursor;
      assert.deepEqual(m.structuredContent.items,h.items);
      assert.equal(mcpCursor===null,httpCursor===null);
      if (!mcpCursor&&!httpCursor) break;
    }
    assert.deepEqual(mt,expected);
    assert.deepEqual(ht,expected);
  }
  await mcp.close();
  const rawLogs=logs();
  assert.ok(!rawLogs.includes(c.key)&&!rawLogs.includes(proof.token));
  for (const id of [...incidentIds,...requestIds]) assert.ok(!rawLogs.includes(id));
  assert.ok(!rawLogs.includes('2026-12-16T00:00:00.000Z'));
  assert.doesNotMatch(rawLogs,/hidden subject|private body|event-1|order-2/);
  for (const row of logRows(rawLogs)) {
    assert.deepEqual(Object.keys(row).sort(),['client','correlationId','count','elapsedMs','result','tool']);
    assert.ok(row.result==='ok'||row.result==='empty');
    assert.ok(row.count>=0&&row.count<=50);
  }
});

test('list pagination enforces default ten and max fifty, stable ties, empty results and argument validation before HTTP',async t=>{
  const s=await setup(t,[delegated()]);
  const [c]=s.clients;
  const proof=await pair(s,c,s.user);
  const incidentIds=[s.incident];
  for (let i=0;i<50;i++) {
    const {ticket}=await ok(await s.call('tickets',s.user,{title:'page incident '+i,description:'private',impact:2,urgency:2,intakeVersion:'1',topic:'network'}));
    await ok(await s.call('tickets/'+ticket.id+'/accept',s.agent,{}));
    incidentIds.push(ticket.id);
  }
  const requestIds=[s.request];
  for (let i=0;i<50;i++) {
    const {targetId}=await ok(await s.call('requests',s.user,pc));
    requestIds.push(targetId);
  }
  const stamp='2026-12-16T00:00:00.000Z';
  await s.db.prepare("UPDATE tickets SET updated_at=? WHERE kind='incident'").bind(stamp).run();
  await s.db.prepare('UPDATE catalog_requests SET updated_at=?').bind(stamp).run();
  const {mcp,call,logs}=await connect(t,c,proof);
  const cursors=[];
  for (const [tool,path,ids,emptyStatus] of [['list_incidents','incidents',incidentIds,'resolved'],
      ['list_service_requests','requests',requestIds,'rejected']]) {
    const expected=[...ids].sort();
    assert.equal(expected.length,51);
    for (let i=1;i<expected.length;i++) assert.ok(expected[i-1]<expected[i]);
    const first=await call(tool,{limit:50});
    const firstData=first.structuredContent;
    assert.equal(firstData.items.length,50);
    assert.deepEqual(firstData.items.map(x=>x.id),expected.slice(0,50));
    assert.match(firstData.nextCursor,/^[A-Za-z0-9_-]{1,2048}$/);
    cursors.push(firstData.nextCursor);
    const second=await call(tool,{limit:50,cursor:firstData.nextCursor});
    assert.deepEqual(second.structuredContent.items.map(x=>x.id),expected.slice(50));
    assert.equal(second.structuredContent.nextCursor,null);
    assert.deepEqual(await auditRow(s,firstData.correlationId),
      {viewer_id:'requester',returned:50,result:'OK',operation:'list'});
    const collected=[];
    let cursor=null,pages=0;
    for (;;) {
      const result=cursor?await call(tool,{cursor})
        :tool==='list_incidents'?await call(tool,undefined):await call(tool,{});
      assert.ok(!result.isError);
      const data=result.structuredContent;
      const remaining=expected.length-collected.length;
      assert.equal(data.items.length,Math.min(10,remaining));
      collected.push(...data.items.map(x=>x.id));
      pages++;
      if (data.nextCursor) cursors.push(data.nextCursor);
      cursor=data.nextCursor;
      if (!cursor) break;
      assert.ok(pages<10);
    }
    assert.equal(pages,6);
    assert.deepEqual(collected,expected);
    assert.equal(new Set(collected).size,51);
    assert.equal((await call(tool,{})).structuredContent.items.length,10);
    const oppositeEmpty=tool==='list_incidents'?await call('list_service_requests',undefined):await call('list_incidents',{});
    assert.equal(oppositeEmpty.structuredContent.items.length,10);
    const empty=await call(tool,{status:emptyStatus});
    assert.ok(!empty.isError);
    assert.deepEqual(empty.structuredContent.items,[]);
    assert.equal(empty.structuredContent.nextCursor,null);
    assert.deepEqual(await auditRow(s,empty.structuredContent.correlationId),
      {viewer_id:'requester',returned:0,result:'OK',operation:'list'});
    const emptyLog=logRows(logs()).findLast(x=>x.tool===tool&&x.result==='empty');
    assert.equal(emptyLog.count,0);
    assert.equal(emptyLog.correlationId,empty.structuredContent.correlationId);
  }
  const invalid=[
    {limit:0},{limit:51},{limit:1.5},{limit:'10'},{limit:null},{limit:true},{limit:-1},
    {updatedFrom:'2026-12-16T00:00:00Z'},{updatedBefore:'2026-12-16T00:00:00.000+09:00'},
    {updatedFrom:'2026-12-16'},{updatedFrom:'2026-02-30T00:00:00.000Z'},{updatedFrom:'2026-12-16T00:00:00.000z'},
    {updatedFrom:123},
    {updatedFrom:'2026-12-16T00:00:00.000Z',updatedBefore:'2026-12-16T00:00:00.000Z'},
    {updatedFrom:'2026-12-17T00:00:00.000Z',updatedBefore:'2026-12-16T00:00:00.000Z'},
    {cursor:'bad!'},{cursor:'x'.repeat(2049)},{cursor:''},{cursor:5},
    {unknown:1},{id:s.incident},{externalRef:'event-1'},{userId:'requester'},
    {url:'https://example.invalid'},{company:'bravo'},{status:7},{status:''},
  ];
  const counts=async()=>s.db.prepare(`SELECT
    (SELECT count(*) FROM surf_case_reads) reads,
    (SELECT count(*) FROM surf_case_admissions) admissions`).first();
  const beforeInvalid=await counts();
  for (const args of invalid) error(await call('list_incidents',args),'INVALID_ARGUMENT');
  for (const args of [...invalid,{status:'working'},{status:'open'}])
    error(await call('list_service_requests',args),'INVALID_ARGUMENT');
  for (const args of [{status:'approved'},{status:'awaiting_approval'}])
    error(await call('list_incidents',args),'INVALID_ARGUMENT');
  assert.deepEqual(await counts(),beforeInvalid);
  await mcp.close();
  const rawLogs=logs();
  const ids=[...incidentIds,...requestIds];
  for (const id of ids) assert.ok(!rawLogs.includes(id));
  for (const cursor of cursors) assert.ok(!rawLogs.includes(cursor));
  assert.ok(!rawLogs.includes(c.key)&&!rawLogs.includes(proof.token));
  assert.ok(!rawLogs.includes('2026-12-16T00:00:00.000Z'));
  assert.doesNotMatch(rawLogs,/private|hidden subject|example.invalid/);
  for (const row of logRows(rawLogs)) {
    assert.deepEqual(Object.keys(row).sort(),['client','correlationId','count','elapsedMs','result','tool']);
    assert.ok(['ok','empty','INVALID_ARGUMENT'].includes(row.result));
    assert.ok(row.count>=0&&row.count<=50);
  }
  assert.ok(logRows(rawLogs).some(x=>x.result==='INVALID_ARGUMENT'&&x.count===0));
});

test('delegated list cursors are bound to company, client, viewer, pairing, kind and filters',async t=>{
  const owner=delegated();
  const second=delegated('requester',{client:'lookup-requester-two'});
  const desk=delegated('agent');
  const machine=client('alpha','machine',scopes,{coverage:'group'});
  const s=await setup(t,[owner,second,desk,machine]);
  const ownerProof=await pair(s,owner,s.user);
  const secondProof=await pair(s,second,s.user);
  const deskProof=await pair(s,desk,s.agent);
  const {ticket}=await ok(await s.call('tickets',s.user,{title:'second incident',description:'private',impact:2,urgency:2,intakeVersion:'1',topic:'network'}));
  await ok(await s.call('tickets/'+ticket.id+'/accept',s.agent,{}));
  await ok(await s.call('requests',s.user,pc));
  const first=await ok(await read(s,owner,ownerProof,'incidents?limit=1'));
  assert.equal(first.items.length,1);
  assert.match(first.nextCursor,/^[A-Za-z0-9_-]{1,2048}$/);
  const cursor=first.nextCursor;
  const continuation=await ok(await read(s,owner,ownerProof,listUrl('incidents',{limit:1,cursor})));
  assert.equal(continuation.items.length,1);
  assert.notEqual(continuation.items[0].id,first.items[0].id);
  assert.equal(continuation.nextCursor,null);
  assert.equal((await read(s,second,secondProof,listUrl('incidents',{limit:1,cursor}))).status,400);
  assert.equal((await read(s,desk,deskProof,listUrl('incidents',{limit:1,cursor}))).status,400);
  const machinePage=await ok(await read(s,machine,null,'incidents?limit=1'));
  assert.ok(machinePage.nextCursor);
  assert.deepEqual(await auditRow(s,machinePage.correlationId),
    {viewer_id:null,returned:1,result:'OK',operation:'list'});
  assert.equal((await read(s,owner,ownerProof,listUrl('incidents',{limit:1,cursor:machinePage.nextCursor}))).status,400);
  assert.equal((await read(s,machine,null,listUrl('incidents',{limit:1,cursor}))).status,400);
  const bravoClient=delegated('requester',{},'bravo');
  const bravo=await site(t,'bravo',{intake:true,caseClients:[bravoClient.config]});
  const bravoProof=await pair(bravo,bravoClient,await bravo.login('requester'));
  const bravoResponse=await read(bravo,bravoClient,bravoProof,listUrl('incidents',{limit:1,cursor}));
  assert.equal(bravoResponse.status,400);
  assert.equal((await read(s,owner,ownerProof,listUrl('requests',{limit:1,cursor}))).status,400);
  for (const params of [{limit:1,status:'working',cursor},{limit:2,cursor},
    {limit:1,updatedFrom:'2000-01-01T00:00:00.000Z',cursor},
    {limit:1,updatedBefore:'2100-01-01T00:00:00.000Z',cursor}]) {
    const response=await read(s,owner,ownerProof,listUrl('incidents',params));
    assert.equal(response.status,400);
    const body=await response.json();
    assert.equal(body.code,'INVALID_INPUT');
    assert.equal(body.items,undefined);
    assert.deepEqual(await auditRow(s,body.correlationId),
      {viewer_id:'requester',returned:0,result:'INVALID_INPUT',operation:'list'});
  }
  assert.equal((await read(s,owner,ownerProof,listUrl('incidents',{limit:1,cursor:'x'+cursor}))).status,400);
  const newProof=await pair(s,owner,s.user);
  assert.equal((await read(s,owner,ownerProof,listUrl('incidents',{limit:1,cursor}))).status,401);
  assert.equal((await read(s,owner,newProof,listUrl('incidents',{limit:1,cursor}))).status,400);
  const fresh=await ok(await read(s,owner,newProof,'incidents?limit=1'));
  const freshNext=await ok(await read(s,owner,newProof,listUrl('incidents',{limit:1,cursor:fresh.nextCursor})));
  assert.equal(freshNext.items.length,1);
});

test('next pages drop reassigned incidents and held requests and reject revoked, expired, reissued or logged out viewers',async t=>{
  const owner=delegated();
  const desk=delegated('agent');
  const machine=client('alpha','machine',scopes,{coverage:'group'});
  const s=await setup(t,[owner,desk,machine]);
  const incidentIds=[s.incident];
  for (let i=0;i<2;i++) {
    const {ticket}=await ok(await s.call('tickets',s.user,{title:'next incident '+i,description:'private',impact:2,urgency:2,intakeVersion:'1',topic:'network'}));
    await ok(await s.call('tickets/'+ticket.id+'/accept',s.agent,{}));
    incidentIds.push(ticket.id);
  }
  const requestIds=[s.request];
  for (let i=0;i<2;i++) requestIds.push((await ok(await s.call('requests',s.user,pc))).targetId);
  const stamp='2026-12-16T00:00:00.000Z';
  await s.db.prepare("UPDATE tickets SET updated_at=? WHERE kind='incident'").bind(stamp).run();
  await s.db.prepare('UPDATE catalog_requests SET updated_at=?').bind(stamp).run();
  const sortedIncidents=[...incidentIds].sort();
  const sortedRequests=[...requestIds].sort();
  const deskProof=await pair(s,desk,s.agent);
  const deskClient=await connect(t,desk,deskProof);
  const deskFirst=await deskClient.call('list_incidents',{limit:1});
  assert.equal(deskFirst.structuredContent.items[0].id,sortedIncidents[0]);
  assert.match(deskFirst.structuredContent.nextCursor,/^[A-Za-z0-9_-]{1,2048}$/);
  await s.db.prepare("UPDATE tickets SET assignee_id='desk-peer',version=version+1 WHERE id=?")
    .bind(sortedIncidents[2]).run();
  const deskNext=await deskClient.call('list_incidents',{limit:1,cursor:deskFirst.structuredContent.nextCursor});
  assert.ok(!deskNext.isError);
  assert.deepEqual(deskNext.structuredContent.items.map(x=>x.id),[sortedIncidents[1]]);
  assert.equal(deskNext.structuredContent.nextCursor,null);
  assert.ok(!JSON.stringify(deskNext).includes(sortedIncidents[2]));
  await deskClient.mcp.close();
  assert.ok(!deskClient.logs().includes(sortedIncidents[2])&&!deskClient.logs().includes(deskFirst.structuredContent.nextCursor));

  const machineFirst=await ok(await read(s,machine,null,'requests?limit=1'));
  assert.equal(machineFirst.items[0].id,sortedRequests[0]);
  const ownerProof=await pair(s,owner,s.user);
  const ownerFirst=await ok(await read(s,owner,ownerProof,'requests?limit=1'));
  assert.equal(ownerFirst.items[0].id,sortedRequests[0]);
  await s.db.prepare("UPDATE users SET department='IT' WHERE id='requester'").run();
  assert.ok(await s.db.prepare("SELECT count(*) n FROM surf_request_read_holds WHERE requester_id='requester'").first('n')>=3);
  const machineNextResponse=await read(s,machine,null,listUrl('requests',{limit:1,cursor:machineFirst.nextCursor}));
  assert.equal(machineNextResponse.status,200);
  const machineNext=await machineNextResponse.json();
  assert.deepEqual(machineNext.items,[]);
  assert.equal(machineNext.nextCursor,null);
  assert.ok(!JSON.stringify(machineNext).includes(sortedRequests[1]));
  assert.deepEqual(await auditRow(s,machineNext.correlationId),
    {viewer_id:null,returned:0,result:'OK',operation:'list'});
  assert.equal((await read(s,owner,ownerProof,listUrl('requests',{limit:1,cursor:ownerFirst.nextCursor}))).status,401);
  const freshProof=await pair(s,owner,s.user);
  assert.equal((await read(s,owner,freshProof,listUrl('requests',{limit:1,cursor:ownerFirst.nextCursor}))).status,400);
  const freshHeld=await ok(await read(s,owner,freshProof,'requests'));
  assert.deepEqual(freshHeld.items,[]);
  assert.equal(freshHeld.nextCursor,null);

  const active=await connect(t,owner,freshProof);
  const revokeFirst=await active.call('list_incidents',{limit:1});
  assert.equal(revokeFirst.structuredContent.items[0].id,sortedIncidents[0]);
  const revokeCursor=revokeFirst.structuredContent.nextCursor;
  await ok(await s.call('case-viewers',s.user,{client:owner.config.grant.client,action:'revoke'}));
  error(await active.call('list_incidents',{limit:1,cursor:revokeCursor}),'AUTH_REQUIRED');
  await active.mcp.close();
  assert.ok(!active.logs().includes(sortedIncidents[0])&&!active.logs().includes(revokeCursor));

  const expiring=await pair(s,owner,s.user);
  const expiryFirst=await ok(await read(s,owner,expiring,'incidents?limit=1'));
  await s.db.prepare('UPDATE surf_case_viewers SET expires_at=0').run();
  const expiryResponse=await read(s,owner,expiring,listUrl('incidents',{limit:1,cursor:expiryFirst.nextCursor}));
  assert.equal(expiryResponse.status,401);
  assert.ok(!(await expiryResponse.text()).includes(sortedIncidents[1]));

  const oldProof=await pair(s,owner,s.user);
  const reissueFirst=await ok(await read(s,owner,oldProof,'incidents?limit=1'));
  const newProof=await pair(s,owner,s.user);
  assert.equal((await read(s,owner,oldProof,listUrl('incidents',{limit:1,cursor:reissueFirst.nextCursor}))).status,401);
  const reissuedCursor=await read(s,owner,newProof,listUrl('incidents',{limit:1,cursor:reissueFirst.nextCursor}));
  assert.equal(reissuedCursor.status,400);
  assert.equal((await ok(await read(s,owner,newProof,'incidents?limit=1'))).items.length,1);

  const loggingOut=await pair(s,owner,s.user);
  const logoutFirst=await ok(await read(s,owner,loggingOut,'incidents?limit=1'));
  await ok(await s.call('local/logout',s.user,{}));
  const logoutResponse=await read(s,owner,loggingOut,listUrl('incidents',{limit:1,cursor:logoutFirst.nextCursor}));
  assert.equal(logoutResponse.status,401);
  assert.ok(!(await logoutResponse.text()).includes(sortedIncidents[1]));

  const membershipProof=await pair(s,desk,s.agent);
  const membership=await connect(t,desk,membershipProof);
  const membershipFirst=await membership.call('list_incidents',{limit:1});
  assert.equal(membershipFirst.structuredContent.items[0].id,sortedIncidents[0]);
  const membershipCursor=membershipFirst.structuredContent.nextCursor;
  assert.match(membershipCursor,/^[A-Za-z0-9_-]{1,2048}$/);
  await s.db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  error(await membership.call('list_incidents',{limit:1,cursor:membershipCursor}),'AUTH_REQUIRED');
  const membershipResponse=await read(s,desk,membershipProof,listUrl('incidents',{limit:1,cursor:membershipCursor}));
  assert.equal(membershipResponse.status,401);
  const membershipBody=await membershipResponse.text();
  assert.ok(!membershipBody.includes(sortedIncidents[1]));
  await membership.mcp.close();
  assert.ok(!membership.logs().includes(sortedIncidents[1]));
  assert.ok(!membership.logs().includes(membershipCursor));
  assert.equal(logRows(membership.logs()).at(-1).result,'AUTH_REQUIRED');
  assert.equal(logRows(membership.logs()).at(-1).count,0);
});

test('cancelled approval delegation removes the delegated request from the next list page',async t=>{
  const boss=delegated('manager');
  const agent=delegated('agent');
  const owner=delegated();
  const s=await drafts(t,{clients:[boss,agent,owner],requestDrafts:[]});
  const submit=async()=>(await ok(await s.call('requests',s.user,{itemId,revision:1,answers}))).targetId;
  const firstId=await submit(),secondId=await submit();
  const stamp='2026-12-16T00:00:00.000Z';
  await s.db.prepare('UPDATE catalog_requests SET updated_at=?').bind(stamp).run();
  const sorted=[firstId,secondId].sort();
  const agentProof=await pair(s,agent,await s.login('agent'));
  const {mcp,call,logs}=await connect(t,agent,agentProof);
  const before=await call('list_service_requests',{});
  assert.ok(!before.isError);
  assert.deepEqual(before.structuredContent.items,[]);
  const delegation=await ok(await s.call('approval-delegations',s.boss,{delegateId:'agent',reason:'away',
    startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+3600000).toISOString()}));
  const first=await call('list_service_requests',{limit:1});
  assert.ok(!first.isError);
  assert.deepEqual(first.structuredContent.items.map(x=>x.id),[sorted[0]]);
  const cursor=first.structuredContent.nextCursor;
  assert.match(cursor,/^[A-Za-z0-9_-]{1,2048}$/);
  const second=await call('list_service_requests',{limit:1,cursor});
  assert.ok(!second.isError);
  assert.deepEqual(second.structuredContent.items.map(x=>x.id),[sorted[1]]);
  assert.equal(second.structuredContent.nextCursor,null);
  await ok(await s.call('approval-delegations/'+delegation.targetId+'/cancel',s.boss,{version:1,reason:'back'}));
  const after=await call('list_service_requests',{limit:1,cursor});
  assert.ok(!after.isError);
  assert.deepEqual(after.structuredContent.items,[]);
  assert.equal(after.structuredContent.nextCursor,null);
  assert.ok(!JSON.stringify(after).includes(sorted[0])&&!JSON.stringify(after).includes(sorted[1]));
  assert.deepEqual(await auditRow(s,after.structuredContent.correlationId),
    {viewer_id:'agent',returned:0,result:'OK',operation:'list'});
  const afterHttp=await ok(await read(s,agent,agentProof,listUrl('requests',{limit:1,cursor})));
  assert.deepEqual(afterHttp.items,[]);
  assert.equal(afterHttp.nextCursor,null);
  assert.equal(afterHttp.delegated,true);
  const latestLog=logRows(logs()).at(-1);
  assert.equal(latestLog.tool,'list_service_requests');
  assert.equal(latestLog.result,'empty');
  assert.equal(latestLog.count,0);
  assert.equal(latestLog.correlationId,after.structuredContent.correlationId);
  await mcp.close();
  const rawLogs=logs();
  assert.ok(!rawLogs.includes(cursor));
  assert.ok(!rawLogs.includes(sorted[0])&&!rawLogs.includes(sorted[1]));
  assert.ok(!rawLogs.includes(agent.key)&&!rawLogs.includes(agentProof.token));
  assert.doesNotMatch(rawLogs,/佐藤|000-1111|model-B|手渡し|private/);
  for (const row of logRows(rawLogs)) {
    assert.deepEqual(Object.keys(row).sort(),['client','correlationId','count','elapsedMs','result','tool']);
  }
});

test('list tools map empty, timeout, quota, 503, redirect, oversize and invalid responses without leaking fields',async t=>{
  const c=delegated();
  let mode='good';
  const calls=[],usedIds=[];
  const validItem=(kind='incident',id=randomUUID())=>{
    usedIds.push(id);
    return {id,kind,status:kind==='incident'?'working':'approved',version:2,updatedAt:'2026-12-16T00:00:00.000Z'};
  };
  let current=validItem();
  const server=createServer((req,res)=>{
    calls.push(req.url);
    if (mode==='timeout') return;
    if (mode==='redirect') return res.writeHead(302,{location:'/private'}).end();
    if (mode==='nonjson') return res.writeHead(200,{'content-type':'text/plain'}).end('private');
    if (mode==='malformed') return res.writeHead(200,{'content-type':'application/json'}).end('{');
    if (mode==='quota') return res.writeHead(429,{'content-type':'application/json'})
      .end(JSON.stringify({schemaVersion:1,correlationId:randomUUID(),code:'CASE_LIMIT',message:'private'}));
    if (mode==='down') return res.writeHead(503,{'content-type':'application/json'})
      .end(JSON.stringify({schemaVersion:1,correlationId:randomUUID(),code:'CASE_UNAVAILABLE',message:'private'}));
    if (mode==='unauthorized') return res.writeHead(401,{'content-type':'application/json'})
      .end(JSON.stringify({schemaVersion:1,correlationId:randomUUID(),code:'VIEWER_INVALID',message:'private'}));
    const base={schemaVersion:1,delegated:true,correlationId:randomUUID(),retrievedAt:new Date().toISOString(),
      items:[current],nextCursor:null};
    let response=base;
    if (mode==='empty') response={...base,items:[]};
    if (mode==='page') response={...base,nextCursor:'next_cursor-1'};
    if (mode==='extra') response={...base,note:'nonpublic',answer:'private',
      items:[{...current,note:'nonpublic',answer:'private'}]};
    if (mode==='pad') response={...base,note:'x'.repeat(5000)};
    if (mode==='oversize') response={...base,note:'x'.repeat(30000)};
    if (mode==='wrong-schema') response={...base,schemaVersion:2};
    if (mode==='unverified') delete response.delegated;
    if (mode==='items-object') response={...base,items:{}};
    if (mode==='too-many') response={...base,items:Array.from({length:11},()=>validItem())};
    if (mode==='two') response={...base,items:[current,validItem()]};
    if (mode==='bad-kind') response={...base,items:[{...current,kind:'request'}]};
    if (mode==='bad-status') response={...base,items:[{...current,status:'unknown_state'}]};
    if (mode==='bad-updated') response={...base,items:[{...current,updatedAt:'2026-12-16T00:00:00Z'}]};
    if (mode==='bad-version') response={...base,items:[{...current,version:0}]};
    if (mode==='bad-id') response={...base,items:[{...current,id:'private'}]};
    if (mode==='bad-cursor') response={...base,nextCursor:'bad!'};
    if (mode==='bad-retrieved') response={...base,retrievedAt:'today'};
    if (mode==='bad-correlation') response={...base,correlationId:'private'};
    if (mode==='empty-with-cursor') response={...base,items:[],nextCursor:'a'};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(response));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const proof={origin:'http://127.0.0.1:'+server.address().port,company:'alpha',client:c.config.grant.client,
    token:'surf_view_v1_'+randomBytes(32).toString('hex'),expiresAt:Date.now()+60000};
  const {mcp,call,logs}=await connect(t,c,proof);
  for (const args of [{limit:0},{limit:51},{limit:1.5},{limit:'10'},{status:'approved'},
    {updatedFrom:'2026-12-16T00:00:00Z'},{updatedFrom:'2026-12-17T00:00:00.000Z',updatedBefore:'2026-12-16T00:00:00.000Z'},
    {cursor:'bad!'},{extra:true}])
    error(await call('list_incidents',args),'INVALID_ARGUMENT');
  for (const args of [{limit:0},{limit:51},{status:'working'},{extra:true}])
    error(await call('list_service_requests',args),'INVALID_ARGUMENT');
  assert.deepEqual(calls,[]);
  mode='good';
  let result=await call('list_incidents',{});
  assert.ok(!result.isError);
  let data=result.structuredContent;
  assert.deepEqual(Object.keys(data).sort(),['correlationId','items','nextCursor','retrievedAt']);
  assert.deepEqual(data.items,[{id:current.id,kind:'incident',status:'working',version:2,updatedAt:current.updatedAt}]);
  assert.equal(data.nextCursor,null);
  assert.deepEqual(JSON.parse(result.content[0].text),data);
  assert.equal(result.content[0].text,JSON.stringify(data));
  assert.equal(calls.at(-1),'/api/v1/external/incidents');
  result=await call('list_incidents');
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.items.length,1);
  assert.equal(calls.at(-1),'/api/v1/external/incidents');
  mode='page';
  result=await call('list_incidents',{status:'working',updatedFrom:'2026-12-16T00:00:00.000Z',
    updatedBefore:'2026-12-17T00:00:00.000Z',limit:1});
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.nextCursor,'next_cursor-1');
  const requested=new URL('http://localhost'+calls.at(-1));
  assert.deepEqual(Object.fromEntries(requested.searchParams),{status:'working',
    updatedFrom:'2026-12-16T00:00:00.000Z',updatedBefore:'2026-12-17T00:00:00.000Z',limit:'1'});
  mode='extra';
  result=await call('list_incidents',{});
  assert.ok(!result.isError);
  assert.deepEqual(Object.keys(result.structuredContent.items[0]).sort(),['id','kind','status','updatedAt','version']);
  assert.deepEqual(Object.keys(result.structuredContent).sort(),['correlationId','items','nextCursor','retrievedAt']);
  assert.doesNotMatch(JSON.stringify(result),/nonpublic|private/);
  mode='pad';
  result=await call('list_incidents',{});
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.items.length,1);
  assert.doesNotMatch(JSON.stringify(result),/nonpublic|private/);
  mode='empty';
  result=await call('list_incidents',{});
  assert.ok(!result.isError);
  assert.deepEqual(result.structuredContent.items,[]);
  assert.equal(result.structuredContent.nextCursor,null);
  const emptyRow=logRows(logs()).findLast(x=>x.result==='empty');
  assert.equal(emptyRow.count,0);
  assert.equal(emptyRow.tool,'list_incidents');
  for (const [state,code] of Object.entries({
    timeout:'TIMEOUT',quota:'RATE_LIMITED',down:'UNAVAILABLE',unauthorized:'AUTH_REQUIRED',
    redirect:'UNKNOWN',nonjson:'UNKNOWN',malformed:'UNKNOWN',oversize:'UNKNOWN',
    'wrong-schema':'UNKNOWN',unverified:'UNKNOWN','items-object':'UNKNOWN',
    'too-many':'UNKNOWN','bad-kind':'UNKNOWN','bad-status':'UNKNOWN','bad-updated':'UNKNOWN',
    'bad-version':'UNKNOWN','bad-id':'UNKNOWN','bad-cursor':'UNKNOWN','bad-retrieved':'UNKNOWN',
    'bad-correlation':'UNKNOWN','empty-with-cursor':'UNKNOWN',
  })) {
    mode=state;
    error(await call('list_incidents',{}),code);
  }
  mode='two';
  error(await call('list_incidents',{limit:1}),'UNKNOWN');
  mode='bad-status';
  error(await call('list_service_requests',{}),'UNKNOWN');
  current=validItem('request');
  mode='good';
  result=await call('list_service_requests',{limit:2});
  assert.ok(!result.isError);
  assert.equal(result.structuredContent.items[0].id,current.id);
  assert.equal(result.structuredContent.items[0].kind,'request');
  mode='empty';
  result=await call('list_service_requests',{});
  assert.ok(!result.isError);
  assert.deepEqual(result.structuredContent.items,[]);
  await mcp.close();
  const rawLogs=logs();
  const rows=logRows(rawLogs);
  assert.ok(rows.length>30);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(),['client','correlationId','count','elapsedMs','result','tool']);
    assert.ok(row.count>=0&&row.count<=1);
    assert.ok(['ok','empty','INVALID_ARGUMENT','TIMEOUT','RATE_LIMITED','UNAVAILABLE',
      'AUTH_REQUIRED','UNKNOWN'].includes(row.result));
    assert.ok(row.elapsedMs>=0);
  }
  assert.ok(rows.some(x=>x.result==='ok'&&x.count===1));
  assert.ok(rows.some(x=>x.result==='empty'&&x.count===0));
  assert.ok(rows.some(x=>x.result==='INVALID_ARGUMENT'&&x.count===0));
  assert.ok(rows.every(x=>x.tool==='list_incidents'||x.tool==='list_service_requests'));
  assert.ok(!rawLogs.includes(c.key)&&!rawLogs.includes(proof.token));
  for (const id of usedIds) assert.ok(!rawLogs.includes(id));
  assert.ok(!rawLogs.includes('next_cursor-1'));
  assert.ok(!rawLogs.includes('2026-12-16T00:00:00.000Z'));
  assert.doesNotMatch(rawLogs,/nonpublic|private|example\.invalid|surf_view|surf_ext/);
});

test('list quota failures are audited as list errors rather than empty results',async t=>{
  const c=delegated();
  c.config.perMinute=1;
  const s=await setup(t,[c]);
  const proof=await pair(s,c,s.user);
  const {mcp,call,logs}=await connect(t,c,proof);
  await ok(await read(s,c,proof,'incidents'));
  const result=await call('list_incidents',{});
  error(result,'RATE_LIMITED');
  const body=JSON.parse(result.content[0].text);
  assert.ok(body.correlationId);
  assert.deepEqual(await auditRow(s,body.correlationId),
    {viewer_id:null,returned:0,result:'CASE_LIMIT',operation:'list'});
  await mcp.close();
  const last=logRows(logs()).at(-1);
  assert.equal(last.tool,'list_incidents');
  assert.equal(last.result,'RATE_LIMITED');
  assert.equal(last.count,0);
  assert.equal(last.correlationId,body.correlationId);
  assert.ok(!logs().includes(c.key)&&!logs().includes(proof.token)&&!logs().includes(s.incident));
});
