import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { site, ok, temporary } from './company-helpers.mjs';

// The contract must be testable before adding any of its routes to the worker.
const bundle = await build({
  entryPoints:[fileURLToPath(new URL('../src/external-contract.ts', import.meta.url))],
  bundle:true, write:false, format:'esm', platform:'browser',
});
const { externalOperations, permits, caseQuery, caseView, ingressKeys, ingressDecision } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const now = Date.parse('2026-12-16T01:02:03.000Z');
const grant = {
  company:'alpha', client:'dashboard', source:'monitor', purpose:'monitoring', enabled:true, expiresAt:now+1000,
  mode:'machine', coverage:'linked', groups:['helpdesk'], scopes:['incident.read'],
};
const viewer = { company:'alpha', client:'dashboard', userId:'agent', expiresAt:now+500 };
const base = {
  company:'alpha', id:randomUUID(), updatedAt:new Date(now).toISOString(), version:3,
  activeGroupId:'helpdesk', linkedSource:'monitor', proxy:false, visibleTo:'agent',
  title:'Private', replies:['Private'], answers:{note:'Private'}, email:'private@example.test',
};
const incident = {
  ...base, kind:'incident', ticketKind:'incident', parentId:null, mergedInto:null,
  intakeTopic:'network', assigned:true, incidentState:'working',
};
const request = { ...base, kind:'request', work:null, request:{ model:'legacy', state:'manager' } };
const requests = { ...grant, scopes:['request.read'] };
const read = (row=incident, policy=grant, user=null) => caseView(policy,user,row,now);
const badInput = fn => assert.throws(fn,{status:400,code:'INVALID_INPUT'});

test('each operation requires its own grant and confers no UI or decision rights', () => {
  const scopes = new Set(externalOperations.map(op => op[2]));
  assert.equal(new Set(externalOperations.map(([method,path]) => method+' '+path)).size,externalOperations.length);
  for (const scope of scopes) {
    for (const allowed of [...scopes,'summary','login','request.approve','incident.update']) {
      assert.equal(permits({...grant,scopes:[allowed]},scope,'alpha',null,now),allowed===scope);
    }
    assert.equal(permits({...grant,mode:'delegated',scopes:[scope]},scope,'alpha',viewer,now),
      ['incident.read','request.read'].includes(scope));
  }
  assert.equal(read(incident,requests),null);
  assert.equal(read(request,grant),null);
});

test('two companies and two groups: re-evaluate scope, transfer, expiry and source on every read', () => {
  for (const company of ['alpha','bravo']) for (const group of ['helpdesk','platform']) {
    const policy = {...grant,company,groups:[group]};
    for (const target of ['alpha','bravo']) for (const activeGroupId of ['helpdesk','platform']) {
      assert.equal(!!read({...incident,company:target,activeGroupId},policy),company===target && group===activeGroupId);
    }
  }
  for (const change of [{enabled:false},{scopes:[]},{groups:[]},{expiresAt:now},{expiresAt:NaN},
    {source:'another'},{coverage:undefined},{client:undefined},{mode:'unknown'}]) {
    assert.equal(read(incident,{...grant,...change}),null);
  }
  for (const change of [{proxy:true},{assigned:false},{activeGroupId:null},{linkedSource:null},{parentId:randomUUID()},
    {mergedInto:randomUUID()},{ticketKind:'request'},{incidentState:null},{intakeTopic:'other'},{intakeTopic:'security'}]) {
    assert.equal(read({...incident,...change}),null);
  }
  assert.ok(read({...incident,linkedSource:null},{...grant,coverage:'group'}));
  assert.equal(read({...request,proxy:true},requests),null);
  assert.equal(read({...request,activeGroupId:'platform'},requests),null);
});

test('an approved request is hidden on transfer outside the permitted fulfillment groups', () => {
  const approved = {...request,request:{model:'runtime',state:'approved',stepIndex:null}};
  const moved = {...approved,work:{activeGroupId:'platform'}};
  const both = {...requests,groups:['platform','helpdesk']};
  assert.equal(read(moved,requests),null);
  assert.equal(read(moved,{...requests,groups:['platform']}),null);
  assert.equal(read({...approved,work:{activeGroupId:null}},both),null);
  assert.equal(read(moved,both).status,'approved');
  assert.equal(read({...moved,work:{activeGroupId:'helpdesk'}},requests).status,'approved');
});

test('external lookup cannot use a broader group grant to correlate another source', () => {
  const policy = {...grant,coverage:'group'};
  const row = {...incident,linkedReference:'Ref-1'};
  assert.deepEqual(caseView(policy,null,row,now,'Ref-1'),read(incident));
  assert.equal(caseView(policy,null,row,now,'ref-1'),null);
  assert.equal(caseView(policy,null,{...row,linkedSource:'second'},now,'Ref-1'),null);
  assert.equal(caseView(policy,null,incident,now,'Ref-1'),null);
});

test('delegated reads require a bound current viewer as well as machine scope', () => {
  for (const [row,policy] of [[incident,grant],[request,requests]]) {
    const delegated = {...policy,mode:'delegated'};
    assert.ok(read(row,delegated,viewer));
    assert.equal(read(row,policy,viewer),null);
    assert.equal(read(row,delegated),null);
    for (const change of [{company:'bravo'},{client:'other'},{userId:'peer'},{expiresAt:now}]) {
      assert.equal(read(row,delegated,{...viewer,...change}),null);
    }
    assert.equal(read({...row,visibleTo:null},delegated,viewer),null);
  }
});

test('only the five public fields survive and no incident substate collapses to open', () => {
  for (const status of ['open','working','waiting_user','waiting_vendor','replied','resolved','closed']) {
    assert.deepEqual(read({...incident,incidentState:status}),{
      id:base.id,kind:'incident',status,updatedAt:base.updatedAt,version:3,
    });
  }
  for (const change of [{version:0},{id:'private'},{updatedAt:'today'},{incidentState:'unmapped'}]) {
    assert.throws(()=>read({...incident,...change}),{status:503,code:'PROJECTION_UNAVAILABLE'});
  }
});

test('routing, classic and extended approvals share one status vocabulary independent of work tickets', () => {
  const mapped = source => read({...request,request:source,ticket:{status:'open'}},requests);
  assert.equal(mapped({model:'held',state:'routing'}).status,'routing');
  assert.equal(mapped({model:'held',state:'cancelled'}).status,'cancelled');
  for (const state of ['manager','owner']) assert.equal(mapped({model:'legacy',state}).status,'awaiting_approval');
  for (let stepIndex=0; stepIndex<5; stepIndex++) {
    assert.equal(mapped({model:'runtime',state:'step-'+stepIndex,stepIndex}).status,'awaiting_approval');
  }
  for (const model of ['legacy','runtime']) for (const status of ['returned','rejected','approved','cancelled']) {
    assert.deepEqual(mapped({model,state:status}),{id:base.id,kind:'request',status,updatedAt:base.updatedAt,version:3});
  }
  for (const source of [{model:'runtime',state:'step-0',stepIndex:1},{model:'held',state:'routed'},
    {model:'legacy',state:'fulfilled'},{model:'runtime',state:'step-5',stepIndex:5}]) {
    assert.throws(()=>mapped(source),{status:503});
  }
});

test('case filters are bounded, typed and reject attempts to select identity or override scope', () => {
  const query = (input,kind='incident') => caseQuery(kind,new URLSearchParams(input));
  assert.equal(query('').limit,10);
  assert.equal(query('limit=50&cursor=abc_123-4&status=working').limit,50);
  assert.equal(query('status=awaiting_approval','request').status,'awaiting_approval');
  assert.throws(()=>query('externalRef=A-b_1'),{status:400,code:'FILTER_UNAVAILABLE'});
  const withRef = ref=>caseQuery('incident',new URLSearchParams({externalRef:ref}),true);
  assert.equal(withRef('A-b_1').externalRef,'A-b_1');
  for (const ref of ['https://example.test','x'.repeat(129)]) badInput(()=>withRef(ref));
  const from=base.updatedAt, before=new Date(now+1).toISOString();
  assert.equal(query({updatedFrom:from,updatedBefore:before}).updatedBefore,before);
  for (const value of ['limit=0','limit=51','limit=1.5','limit=1&limit=2','status=','status=approved',
    'company=bravo','viewer=admin','group=platform','cursor=bad!','cursor='+'x'.repeat(2049),
    {updatedFrom:from,updatedBefore:from},
    {updatedFrom:'2026-02-30T00:00:00.000Z'},{updatedBefore:'2026-01-01'}]) badInput(()=>query(value));
  badInput(()=>query('status=working','request'));
});

test('operation keys and source references have separate lifetimes; a conflict never returns a target', () => {
  const op=randomUUID(), key=ingressKeys('alpha','dashboard','monitor',op,'Ref-1');
  const retry=ingressKeys('alpha','replacement','monitor',randomUUID(),'Ref-1');
  assert.deepEqual(retry.reference,key.reference);
  assert.notDeepEqual(retry.operation,key.operation);
  assert.deepEqual(ingressKeys('alpha','dashboard','monitor',op,'Ref-1'),key);
  for (const [company,source,ref] of [['bravo','monitor','Ref-1'],['alpha','second','Ref-1'],['alpha','monitor','ref-1']]) {
    assert.notDeepEqual(ingressKeys(company,'dashboard',source,op,ref).reference,key.reference);
  }
  badInput(()=>ingressKeys('alpha','dashboard','monitor','invalid','Ref-1'));
  badInput(()=>ingressKeys('alpha','dashboard','monitor',op,' Ref-1 '));
  const record={id:randomUUID(),hash:'same'};
  assert.deepEqual(ingressDecision('same',null,null),{result:'new'});
  for (const operation of [null,record]) {
    assert.deepEqual(ingressDecision('same',operation,record),{result:'replay',id:record.id});
    assert.deepEqual(ingressDecision('changed',operation,record),{result:'conflict'});
  }
  assert.deepEqual(ingressDecision('same',record,null),{result:'conflict'});
  assert.deepEqual(ingressDecision('same',{...record,id:randomUUID()},record),{result:'conflict'});
});

test('locked company keeps summary-only access; future operations are not mounted', async t => {
  const key=randomBytes(32).toString('hex');
  const client={company:'alpha',digest:createHash('sha256').update('alpha:'+key).digest('hex'),
    perMinute:2,expiresAt:Date.now()+120000};
  const s=await site(t,'alpha',{mode:'locked',reportClient:client});
  const headers={authorization:'Bearer '+key};
  const root=s.origin+'/api/v1/external/';
  const summary=await ok(await fetch(root+'summary',{headers}));
  assert.deepEqual(Object.keys(summary).sort(),['company','correlationId','counts','schemaVersion']);
  assert.equal(summary.schemaVersion,1);
  assert.equal(summary.company,'alpha');
  assert.ok(summary.counts.length);
  for (const row of summary.counts) assert.deepEqual(Object.keys(row).sort(),['count','status']);
  for (const [method,path] of externalOperations) {
    const response=await fetch(root+path.replace('{id}',randomUUID()),{method,headers:{...headers,origin:s.origin}});
    assert.equal(response.status,404,path);
    assert.equal((await response.json()).code,'NOT_FOUND');
  }
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_report_reads').first('n'),1);
});

test('isolated Worker authenticates only new, unexpired keys and preserves client identity during rotation', async t => {
  const raw = () => 'surf_ext_v1_'+randomBytes(32).toString('hex');
  const current=raw(), old=raw(), revoked=raw(), peer=raw();
  const key = (value,ms) => ({digest:createHash('sha256').update('alpha:'+value).digest('hex'),expiresAt:now+ms});
  const main = {grant,perMinute:15,keys:[key(current,2000),key(old,400)]};
  const clients = [
    main,
    {grant:{...grant,client:'disabled',enabled:false},perMinute:10,keys:[key(revoked,500)]},
    {grant:{...requests,client:'catalog'},perMinute:10,keys:[key(peer,700)]},
  ];
  // Run the Workers timingSafeEqual implementation. Only synthetic digests
  // enter this ephemeral worker. There is no binding to a SURF database.
  const dir=await temporary(t), path=join(dir,'test.mjs');
  await build({
    stdin:{resolveDir:fileURLToPath(new URL('../src/', import.meta.url)),contents:`
      import {authenticateExternal} from './external-auth.ts';
      const clients=${JSON.stringify(clients)};
      export default { async fetch(request) {
        const {pathname}=new URL(request.url);
        const list=pathname==='/duplicate' ? [...clients,{...clients[0],grant:{...clients[0].grant,client:'duplicate'}}]
          : pathname==='/retired' ? [{...clients[0],keys:clients[0].keys.slice(0,1)}] : clients;
        const result=await authenticateExternal(request.headers,pathname==='/bravo'?'bravo':'alpha',list,
          ${now}+(pathname==='/expiry'?400:pathname==='/end'?1000:0));
        return Response.json(result);
      }};
    `},outfile:path,bundle:true,format:'esm',
  });
  const mf=new Miniflare({...convertV4MiniflareOptions({
    compatibilityDate:'2026-12-08',modules:[{type:'ESModule',path}],modulesRoot:dir,
  }),telemetry:{enabled:false},enableDevRegistry:false});
  t.after(()=>mf.dispose());
  const verify=async (token,route='',extra={})=>(await mf.dispatchFetch('http://localhost/'+route,{
    headers:{authorization:'Bearer '+token,...extra},
  })).json();
  assert.deepEqual(await verify(current),{grant,perMinute:15});
  assert.deepEqual(await verify(old),{grant:{...grant,expiresAt:now+400},perMinute:15});
  assert.deepEqual((await verify(peer)).grant.scopes,['request.read']);
  for (const token of [raw(),revoked,current.slice('surf_ext_v1_'.length)]) assert.equal(await verify(token),null);
  assert.equal(await verify(current,'',{cookie:'sample=1'}),null);
  for (const path of ['duplicate','bravo','end']) assert.equal(await verify(current,path),null);
  for (const path of ['retired','expiry']) {
    assert.equal(await verify(old,path),null);
    assert.equal((await verify(current,path)).grant.client,grant.client);
  }
});

test('published contract matches the operation matrix and its examples never enable access', async () => {
  const markdown = await readFile(new URL('../docs/external-api.md',import.meta.url),'utf8');
  const routes = markdown.split('\n').filter(line=>/^\|4\.6-\d\|(GET|POST)\|/.test(line));
  assert.deepEqual(routes.map(line=>line.split('|').slice(2,5)),externalOperations);
  const [config,response] = [...markdown.matchAll(/```json\n([\s\S]*?)\n```/g)].map(match=>JSON.parse(match[1]));
  assert.equal(config.grant.enabled,false);
  assert.equal(read(incident,config.grant),null);
  assert.equal(response.schemaVersion,1);
  assert.equal(response.nextCursor,null);
  const [item] = response.items;
  assert.deepEqual(read({...incident,id:item.id,incidentState:item.status}),item);
});
