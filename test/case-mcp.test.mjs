import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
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

test('stdio exposes just two single reads, matching HTTP by ID and reference without business writes',async t=>{
  const s=await setup(t),[c]=s.clients;
  const proof=await pair(s,c,s.user);
  const {mcp,call,logs}=await connect(t,c,proof);
  const {tools}=await mcp.listTools();
  assert.deepEqual(tools.map(x=>x.name),['get_incident','get_service_request']);
  assert.ok(tools.every(x=>x.annotations.readOnlyHint && x.outputSchema && x.inputSchema.additionalProperties===false));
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
  const empty=await call('get_incident',{externalRef:'not-found'});
  assert.equal(empty.structuredContent.result,'empty');
  assert.equal(empty.structuredContent.item,null);
  error(await call('get_incident',{id:randomUUID()}),'UNAVAILABLE');
  for (const args of [{},{id:'invalid'},{externalRef:'../private'},{id:s.incident,externalRef:'event-1'},
    {id:s.incident,limit:51},{id:s.incident,userId:'requester'},{id:s.incident,url:'https://example.invalid'},
    {externalRef:'event-1',client:'lookup-agent'},{externalRef:'event-1',cursor:'token'}])
    error(await call('get_incident',args),'INVALID_ARGUMENT');
  for (const name of ['list_incidents','approve','close','fetch','__proto__'])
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
  for (const invalid of ['incidents','incidents?limit=1','incidents?externalRef=event-1&limit=51',
    'incidents?externalRef=x&externalRef=y',path+'?externalRef=event-1'])
    assert.equal((await read(s,mine,owner,invalid)).status,400);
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
    token:'surf_view_v1_'+'a'.repeat(64),expiresAt:Date.now()+60000};
  const {call,logs}=await connect(t,c,proof);
  const good=await call('get_incident',{id});
  assert.equal(good.structuredContent.item.id,id);
  assert.doesNotMatch(JSON.stringify(good),/nonpublic/);
  for (const [state,code] of Object.entries({wrong:'UNKNOWN',bad:'UNKNOWN',unverified:'UNKNOWN',oversize:'UNKNOWN',
    redirect:'UNKNOWN',down:'UNAVAILABLE',timeout:'TIMEOUT'})) {
    mode=state;
    error(await call('get_incident',{id}),code);
  }
  assert.deepEqual(calls,Array(8).fill('/api/v1/external/incidents/'+id));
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
        return {prepare(sql) {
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
