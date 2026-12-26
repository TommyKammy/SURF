import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { start } from '../local/runtime.mjs';
import { site, ok, temporary } from './company-helpers.mjs';
import { publishAdditionalForms } from '../local/phase3-catalog.mjs';
import { companyOptions } from '../local/company.mjs';
import { issueCaseClient } from '../local/case-client.mjs';

const expiresAt=Date.now()+3600000;
const digest=(company,key)=>createHash('sha256').update(company+':'+key).digest('hex');
function reader(company,client,changes={},perMinute=100) {
  const key='surf_ext_v1_'+randomBytes(32).toString('hex');
  const grant={company,client,source:'monitor',purpose:'monitoring',mode:'machine',coverage:'group',groups:['helpdesk'],
    scopes:['incident.read'],enabled:true,expiresAt,...changes};
  return {key,config:{grant,perMinute,keys:[{digest:digest(company,key),expiresAt}]}};
}
const call=(s,path,key,method='GET',extra={})=>fetch(s.origin+'/api/v1/external/'+path,{
  method,headers:{authorization:'Bearer '+key,...extra},
});
const read=(s,path,key)=>call(s,path,key).then(ok);
const sql=(s,q,...args)=>s.db.prepare(q).bind(...args);
const pc={itemId:'pc-loan',revision:1,answers:{model:'Windows ノート',startDate:'2028-01-10',pickup:'東京本社',reason:'private'}};
async function fixture(t,company='alpha',extra={},dir=false) {
  const desk=reader(company,'desk'), platform=reader(company,'platform',{groups:['platform']});
  const requests=reader(company,'requests',{scopes:['request.read']});
  const all=reader(company,'all-read',{groups:['platform','helpdesk'],scopes:['request.read','incident.read']});
  const linked=reader(company,'linked',{coverage:'linked',scopes:['incident.read','request.read']});
  const summary=randomBytes(32).toString('hex');
  const config={intake:true,caseClients:[desk,platform,requests,all,linked].map(c=>c.config),
    reportClient:{company,digest:digest(company,summary),perMinute:10,expiresAt},...extra};
  const s=await site(t,company,config,dir);
  const [agent,user,admin]=await Promise.all(['agent','requester','admin'].map(s.login));
  const create=async (topic='network',actor=user,fields={})=>{
    const {ticket}=await ok(await s.call('tickets',actor,{title:'Sensitive title',description:'Sensitive text',
      impact:2,urgency:2,intakeVersion:'1',topic,...fields}));
    return ticket;
  };
  const accept=async()=> {
    const {id}=await create();
    return (await ok(await s.call('tickets/'+id+'/accept',agent,{}))).ticket;
  };
  return {...s,config,agent,user,admin,create,accept,desk:desk.key,platform:platform.key,
    requests:requests.key,all:all.key,linked:linked.key,summary};
}
const fields=['id','kind','status','updatedAt','version'];
const ids=data=>data.items.map(x=>x.id);

test('two companies, two groups, separate credentials and identical responses for missing and out of scope',async t=>{
  const a=await fixture(t), b=await fixture(t,'bravo');
  for (const s of [a,b]) {
    const current=await s.accept();
    const other=await s.accept();
    await ok(await s.call('tickets/'+other.id+'/handover',s.agent,
      {version:other.version,groupId:'platform',assigneeId:null,note:'Private note'}));
    assert.deepEqual(ids(await read(s,'incidents',s.platform)),[]);
    await ok(await s.call('tickets/'+other.id+'/accept',await s.login('platform-agent'),{}));
    assert.deepEqual(ids(await read(s,'incidents',s.desk)),[current.id]);
    assert.deepEqual(ids(await read(s,'incidents',s.platform)),[other.id]);
    const item=await read(s,'incidents/'+current.id,s.desk);
    assert.equal(item.status,'working');
    assert.deepEqual(Object.keys(item).sort(),[...fields,'schemaVersion','correlationId'].sort());
    const result=await call(s,'incidents',s.all);
    assert.match(result.headers.get('cache-control'),/no-store/);
    const page=await ok(result);
    assert.equal(page.items.length,2);
    for (const row of page.items) assert.deepEqual(Object.keys(row).sort(),fields);
    const errors=[];
    for (const id of [other.id,randomUUID()]) {
      const response=await call(s,'incidents/'+id,s.desk);
      assert.equal(response.status,404);
      const {correlationId,...body}=await response.json();
      assert.ok(correlationId);
      errors.push(body);
    }
    assert.deepEqual(errors[0],errors[1]);
    assert.equal((await call(s,'incidents',s===a?b.desk:a.desk)).status,401);
    assert.equal((await call(s,'incidents',s.requests)).status,403);
    assert.equal((await call(s,'requests',s.desk)).status,403);
    assert.equal((await call(s,'incidents',s.summary)).status,401);
    assert.equal((await call(s,'summary',s.desk)).status,401);
    assert.ok((await read(s,'summary',s.summary)).counts.length);
    assert.equal((await call(s,'incidents',s.desk,'GET',{cookie:s.admin})).status,401);
    assert.equal((await call(s,'incidents',s.desk,'POST')).status,403);
    assert.equal((await call(s,'incidents?company=bravo',s.desk)).status,400);
    const audit=await sql(s,"SELECT * FROM surf_case_reads WHERE correlation_id=?",page.correlationId).first();
    assert.equal(audit.company,s.id);
    assert.equal(audit.client_id,'all-read');
    assert.equal(audit.returned,2);
    assert.equal(audit.result,'OK');
    assert.doesNotMatch(JSON.stringify(audit),/Sensitive|surf_ext_v1_/);
    await assert.rejects(s.db.prepare('DELETE FROM surf_case_reads').run(),/Append-only/);
  }
});

test('classic request approvals and fulfillment moves preserve the distinction between approval and completion',async t=>{
  const s=await fixture(t);
  const {targetId:id}=await ok(await s.call('requests',s.user,pc));
  const path='requests/'+id;
  const check=async(status,version)=>{
    const row=await read(s,path,s.requests);
    assert.equal(row.status,status);
    assert.equal(row.version,version);
    assert.equal(row.kind,'request');
    assert.deepEqual(Object.keys(row).sort(),[...fields,'schemaVersion','correlationId'].sort());
    assert.deepEqual(ids(await read(s,'requests?status='+status,s.requests)),[id]);
  };
  await check('awaiting_approval',1);
  await ok(await s.call(path+'/decision',await s.login('manager'),{version:1,decision:'approve'}));
  await check('awaiting_approval',2);
  await ok(await s.call(path+'/decision',await s.login('service-owner'),{version:2,decision:'approve'}));
  await check('approved',3);
  const work=await sql(s,'SELECT ticket_id FROM catalog_requests WHERE id=?',id).first('ticket_id');
  assert.ok(work);
  assert.equal((await call(s,'incidents/'+work,s.all)).status,404);
  await sql(s,"UPDATE tickets SET group_id='platform' WHERE id=?",work).run();
  assert.equal((await call(s,path,s.requests)).status,404);
  assert.deepEqual(ids(await read(s,'requests',s.requests)),[]);
  assert.equal((await read(s,path,s.all)).status,'approved');
  await sql(s,"UPDATE users SET department=NULL WHERE id='requester'").run();
  assert.equal((await call(s,path,s.all)).status,404);
  assert.deepEqual(ids(await read(s,'requests',s.all)),[]);
});

test('stable equal timestamps, exclusive upper bound, typed and bound cursor, unassigned and transferred rows',async t=>{
  const s=await fixture(t,'alpha',{proxies:{agent:['requester']}});
  const list=[];
  for(let i=0;i<5;i++) list.push((await s.accept()).id);
  list.sort();
  const date='2026-12-16T00:00:00.000Z';
  await sql(s,'UPDATE tickets SET updated_at=? WHERE id IN (SELECT value FROM json_each(?))',date,JSON.stringify(list)).run();
  const child=await s.accept();
  await sql(s,'UPDATE tickets SET parent_ticket_id=? WHERE id=?',list[0],child.id).run();
  const merged=await s.accept();
  await sql(s,'UPDATE tickets SET merged_into_id=? WHERE id=?',list[1],merged.id).run();
  const inquiry=await s.create('other');
  const proxy=await s.create('network',s.agent,{onBehalfOf:'requester'});
  for (const {id} of [inquiry,proxy]) await ok(await s.call('tickets/'+id+'/accept',s.agent,{}));
  await s.create();
  const path='incidents?limit=2';
  const first=await read(s,path,s.desk);
  assert.equal((await s.call('tickets?cursor='+first.nextCursor,s.agent)).status,400);
  const second=await read(s,path+'&cursor='+first.nextCursor,s.desk);
  const third=await read(s,path+'&cursor='+second.nextCursor,s.desk);
  assert.deepEqual([...ids(first),...ids(second),...ids(third)],list);
  assert.equal(third.nextCursor,null);
  assert.deepEqual(ids(await read(s,'incidents?updatedBefore='+date,s.desk)),[]);
  assert.deepEqual(ids(await read(s,'incidents?updatedFrom='+date+'&status=working',s.desk)),list);
  for (const invalid of ['limit=2&status=working','limit=3','limit=2&externalRef=ref']) {
    assert.equal((await call(s,'incidents?'+invalid+'&cursor='+first.nextCursor,s.desk)).status,400);
  }
  for (const [collection,key] of [['incidents',s.all],['requests',s.all],['incidents',s.platform]]) {
    assert.equal((await call(s,collection+'?limit=2&cursor='+first.nextCursor,key)).status,400);
  }
  assert.equal((await call(s,path+'&cursor=xyz'+first.nextCursor,s.desk)).status,400);
  await sql(s,"UPDATE tickets SET group_id='platform' WHERE id=?",list[2]).run();
  assert.deepEqual(ids(await read(s,path+'&cursor='+first.nextCursor,s.desk)),list.slice(3));
  await sql(s,"DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.deepEqual(ids(await read(s,path+'&cursor='+first.nextCursor,s.desk)),[]);
  assert.equal((await call(s,'incidents/'+list[0],s.desk)).status,404);
});

test('only a verified source link enables a reference lookup, and transfer still revokes access',async t=>{
  const s=await fixture(t);
  const {id}=await s.accept();
  const {targetId}=await ok(await s.call('requests',s.user,pc));
  assert.deepEqual(ids(await read(s,'incidents',s.linked)),[]);
  const link=(source,ref,kind,target)=>sql(s,'INSERT INTO surf_case_links VALUES (?,?,?,?)',source,ref,kind,target).run();
  await link('other','external-1','incident',id);
  assert.deepEqual(ids(await read(s,'incidents?externalRef=external-1',s.all)),[]);
  await link('monitor','external-1','incident',id);
  await assert.rejects(link('monitor','external-1','request',targetId),/UNIQUE/);
  await link('monitor','external-2','request',targetId);
  assert.deepEqual(ids(await read(s,'incidents?externalRef=external-1',s.linked)),[id]);
  assert.deepEqual(ids(await read(s,'requests?externalRef=external-2',s.linked)),[targetId]);
  assert.equal((await read(s,'requests/'+targetId,s.linked)).id,targetId);
  assert.deepEqual(ids(await read(s,'requests?externalRef=external-1',s.linked)),[]);
  await sql(s,"UPDATE tickets SET group_id='platform' WHERE id=?",id).run();
  assert.deepEqual(ids(await read(s,'incidents?externalRef=external-1',s.linked)),[]);
  assert.equal((await call(s,'incidents/'+id,s.linked)).status,404);
});

test('runtime applications keep one public ID across routing, approval and cancellation; proxy submissions stay hidden',async t=>{
  const s=await fixture(t,'alpha',{contractorDemo:true,catalogProxies:{agent:['requester']},managerAlternates:['alternate-manager']});
  await publishAdditionalForms((path,body,method)=>s.call(path,s.admin,body,method).then(ok));
  const payload={itemId:'trial-starter',revision:1,answers:{
    subject:'New employee',dept:'HR',phone:'000',start:'2029-03-03',equipment:['PC'],delivery:'手渡し'}};
  const submit=async()=> (await ok(await s.call('requests',s.user,payload))).targetId;
  await ok(await s.call('requests',s.agent,{...payload,onBehalfOf:'requester'}));
  await sql(s,"UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const id=await submit(), cancelled=await submit();
  await ok(await s.call('requests/'+cancelled+'/cancel',s.user,{version:1}));
  assert.deepEqual(ids(await read(s,'requests?status=routing',s.all)),[id]);
  assert.deepEqual(ids(await read(s,'requests?status=cancelled',s.all)),[cancelled]);
  await ok(await s.call('requests/'+id+'/route',s.agent,{version:1,approverId:'alternate-manager',reason:'desk'}));
  const status=async()=> (await read(s,'requests/'+id,s.all)).status;
  assert.equal(await status(),'awaiting_approval');
  await ok(await s.call('requests/'+id+'/decision',await s.login('alternate-manager'),{version:2,decision:'approve'}));
  assert.equal(await status(),'approved');
  const page=await read(s,'requests?limit=1',s.all);
  const last=await read(s,'requests?limit=1&cursor='+page.nextCursor,s.all);
  assert.deepEqual([...ids(page),...ids(last)].sort(),[id,cancelled].sort());
  assert.equal(last.nextCursor,null);
  await sql(s,"UPDATE users SET active=0 WHERE id='requester'").run();
  assert.deepEqual(ids(await read(s,'requests',s.all)),[]);
});

test('case credentials never grant local login, other APIs, updates or approval even with an admin cookie',async t=>{
  const s=await fixture(t);
  const {id}=await s.accept();
  const {targetId}=await ok(await s.call('requests',s.user,pc));
  for (const [path,method,body] of [['local/login','POST',{persona:'admin'}],['me','GET'],
    ['tickets/'+id,'PATCH',{status:'resolved'}],['requests/'+targetId+'/decision','POST',{version:1,decision:'approve'}]]) {
    const response=await fetch(s.origin+'/api/v1/'+path,{method,headers:{origin:s.origin,
      ...(path==='local/login'?{}:{cookie:s.admin}),authorization:'Bearer '+s.all,'content-type':'application/json',
      'idempotency-key':randomUUID()},body:JSON.stringify(body)});
    assert.equal(response.status,403);
    assert.equal(response.headers.get('set-cookie'),null);
  }
  assert.equal((await read(s,'incidents/'+id,s.all)).status,'working');
  assert.equal((await read(s,'requests/'+targetId,s.all)).status,'awaiting_approval');
});

test('invalid configurations fail closed; issuing keys does not print or overwrite a credential',async t=>{
  const dir=await temporary(t);
  const file=join(dir,'new.key');
  const {grant}=reader('alpha','dashboard').config;
  const client=await issueCaseClient(grant,12,file);
  const key=await readFile(file,'utf8');
  assert.match(key,/^surf_ext_v1_[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(client).includes(key),false);
  assert.equal(client.keys[0].digest,digest('alpha',key));
  assert.equal((await stat(file)).mode & 0o777,0o600);
  await assert.rejects(issueCaseClient(grant,12,file),{code:'EEXIST'});
  for (const change of [{company:'bravo'},{mode:'delegated'},{scopes:['proposal.approve']},
    {scopes:['incident.read','incident.read']},{groups:[]},{coverage:'all'},{enabled:1},{extra:true}]) {
    assert.throws(()=>companyOptions({id:'alpha',caseClients:[{...client,grant:{...grant,...change}}]}),/SURF_CASE_CLIENTS/);
  }
  for (const bad of [[client,client],[client,{...client,grant:{...grant,client:'peer'}}],
    [{...client,perMinute:601}],[{...client,keys:[]}],[{...client,key}]]) {
    assert.throws(()=>companyOptions({id:'alpha',caseClients:bad}),/SURF_CASE_CLIENTS/);
  }
  await assert.rejects(site(t,'alpha',{caseClients:[{...client,grant:{...grant,groups:['missing']}}]}),/inactive SURF/);
});

test('parallel requests share the same quota across keys and restarts; invalid authentication has a separate window',async t=>{
  const dir=await temporary(t);
  const next=reader('alpha','monitor',{},2), previous=reader('alpha','monitor'), peer=reader('alpha','peer');
  const expired=reader('alpha','expired',{expiresAt:1});
  next.config.keys.push({...previous.config.keys[0],expiresAt:expiresAt-1000});
  const settings={mode:'locked',caseClients:[next.config,peer.config,expired.config]};
  const s=await site(t,'alpha',settings,dir);
  assert.equal((await call(s,'incidents',expired.key)).status,401);
  const responses=await Promise.all([next,previous,next].map(r=>call(s,'incidents',r.key)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,200,429]);
  assert.equal(responses.find(r=>r.status===429).headers.get('retry-after'),'60');
  assert.equal(await sql(s,"SELECT count(*) n FROM surf_case_admissions WHERE client_id='monitor'").first('n'),2);
  assert.equal(await sql(s,"SELECT count(*) n FROM surf_case_reads WHERE result='CASE_LIMIT'").first('n'),1);
  await s.close();
  next.config.keys.pop();
  const restarted=await site(t,'alpha',settings,dir);
  assert.equal((await call(restarted,'incidents',previous.key)).status,401);
  assert.equal((await call(restarted,'incidents',next.key)).status,429);
  for (let n=0;n<10;n++) await call(restarted,'incidents',previous.key);
  assert.equal((await call(restarted,'incidents',previous.key)).status,429);
  assert.deepEqual(ids(await read(restarted,'incidents',peer.key)),[]);
  assert.equal(await sql(restarted,"SELECT count(*) n FROM surf_case_reads WHERE result='CLIENT_LIMIT'").first('n'),1);
});

test('locked restart revokes old cursors and disabled grants without widening the old scope',async t=>{
  const dir=await temporary(t);
  const s=await fixture(t,'alpha',{},dir);
  const {id}=await s.accept();
  await s.accept();
  const first=await read(s,'incidents?limit=1',s.desk);
  assert.ok(first.nextCursor);
  await s.close();
  const {caseClients}=s.config;
  caseClients[3].grant.enabled=false;
  const locked=await site(t,'alpha',{mode:'locked',caseClients},dir);
  assert.equal((await call(locked,'incidents?limit=1&cursor='+first.nextCursor,s.desk)).status,400);
  assert.equal((await call(locked,'incidents/'+id,s.all)).status,401);
  assert.equal((await read(locked,'incidents/'+id,s.desk)).id,id);
  assert.equal((await locked.call('local/login',null,{persona:'admin'})).status,404);
  await locked.close();
  const off=await site(t,'alpha',{mode:'locked'},dir);
  assert.equal((await call(off,'incidents',s.desk)).status,404);
});

test('missing scope data and a failed audit never look like a successful empty page',async t=>{
  const s=await fixture(t);
  const {id}=await s.accept();
  await s.db.prepare("CREATE TRIGGER fail_case_audit BEFORE INSERT ON surf_case_reads WHEN NEW.result='OK' BEGIN SELECT RAISE(ABORT,'test'); END").run();
  const failure=await call(s,'incidents/'+id,s.desk);
  assert.equal(failure.status,503);
  assert.equal((await failure.json()).code,'CASE_UNAVAILABLE');
  await s.db.prepare('DROP TRIGGER fail_case_audit').run();
  assert.equal((await read(s,'incidents/'+id,s.desk)).id,id);
  await s.db.prepare("UPDATE surf_company SET run='replaced'").run();
  assert.equal((await call(s,'incidents',s.desk)).status,503);
});

test('a transfer between selection and audit suppresses the entire page and records the conflict',async t=>{
  const dir=await temporary(t);
  const path=join(dir,'worker.mjs');
  // Instrument a disposable worker only. Move the synthetic ticket immediately
  // after the first result is read and before the final conditional INSERT.
  await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),contents:`
    import worker from './index.ts';
    export default {fetch(req,env,ctx) {
      if (!req.url.endsWith('/external/incidents')) return worker.fetch(req,env,ctx);
      const DB={withSession(mode) {
        const db=env.DB.withSession(mode);
        return {batch:stmts=>db.batch(stmts),prepare(sql) {
          const stmt=db.prepare(sql);
          if (!sql.startsWith('WITH allowed')) return stmt;
          return {bind(...args) {return {async first(column) {
            const result=await stmt.bind(...args).first(column);
            const [row]=JSON.parse(result);
            if (row) await db.prepare("UPDATE tickets SET group_id='platform' WHERE id=?").bind(row.id).run();
            return result;
          }}}};
        }};
      }};
      return worker.fetch(req,{...env,DB},ctx);
    }};
  `},outfile:path,format:'esm',bundle:true,platform:'browser',target:'es2023'});
  const client=reader('alpha','review');
  const app=await start({company:{id:'alpha',mode:'demo',intake:true,caseClients:[client.config]},
    modules:[{type:'ESModule',path}],modulesRoot:dir});
  t.after(()=>app.mf.dispose());
  const origin=app.url.origin;
  const login=async persona=>(await fetch(origin+'/api/v1/local/login',{method:'POST',
    headers:{origin,'content-type':'application/json'},body:JSON.stringify({persona})})).headers.get('set-cookie').split(';')[0];
  const post=async (route,persona,body)=>ok(await fetch(origin+'/api/v1/'+route,{method:'POST',
    headers:{origin,cookie:await login(persona),'content-type':'application/json','idempotency-key':randomUUID()},
    body:JSON.stringify(body)}));
  const {ticket}=await post('tickets','requester',{title:'Concurrent',description:'Private',topic:'network',
    impact:2,urgency:2,intakeVersion:'1'});
  await post('tickets/'+ticket.id+'/accept','agent',{});
  const response=await call({origin},'incidents',client.key);
  assert.equal(response.status,409);
  const error=await response.json();
  assert.equal(error.code,'CONFLICT');
  assert.equal(error.items,undefined);
  const audit=await sql(app,'SELECT result,returned FROM surf_case_reads WHERE correlation_id=?',error.correlationId).first();
  assert.deepEqual(audit,{result:'CONFLICT',returned:0});
  assert.equal((await sql(app,'SELECT count(*) n FROM surf_external_targets').first()).n,0);
  assert.deepEqual(ids(await read({origin},'incidents',client.key)),[]);
});
