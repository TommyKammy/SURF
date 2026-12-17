import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { temporary, ok } from './company-helpers.mjs';
import { client, example, desk, setup } from './proposal-helpers.mjs';

test('concurrent ingress reserves both keys, keeps original hash and creates at most one ticket',async t=>{
  const s=await setup(t), agent=await s.login('agent'), admin=await s.login('admin');
  const before=await s.count('tickets'), notices=await s.count('delivery_events');
  const a=randomUUID(),b=randomUUID();
  const replies=await Promise.all([a,b,a,b].map(key=>s.machine('',example,key)));
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,200,200,201]);
  const results=await Promise.all(replies.map(ok));
  const {id}=results[0];
  assert.deepEqual([...new Set(results.map(r=>r.id))],[id]);
  assert.equal(await s.count('surf_proposal_operations'),2);
  for (const [body,key] of [[{...example,title:'Conflict'},a],[{...example,externalRef:'other'},b],[{...example,title:'Other'},randomUUID()]]) {
    assert.equal((await s.machine('',body,key)).status,409);
  }
  assert.equal(await s.count('surf_incident_proposals'),1);
  assert.equal(await s.count('tickets'),before);
  assert.equal(await s.count('delivery_events'),notices);
  const page=await ok(await s.call(desk,agent));
  assert.equal(page.items[0].id,id);
  const first=await s.review(id,agent);
  const edited=await s.review(id,admin,{title:'After verification'});
  assert.equal(edited.version,2);
  assert.equal((await s.decide(first,agent)).status,409);
  assert.equal((await s.decide(edited,agent)).status,409);
  const second=await s.review(id,agent,{version:2});
  const race=await Promise.all([s.decide(second,agent),s.decide(edited,admin)]);
  const winner=race.find(r=>r.ok);
  if (!winner) assert.fail(JSON.stringify(await Promise.all(race.map(r=>r.json()))));
  assert.equal(race.filter(r=>r.ok).length,1);
  const {ticket}=await ok(winner);
  assert.equal(ticket.title,'After verification');
  assert.equal(await s.count('tickets'),before+1);
  assert.equal(await s.count('delivery_events',"event_type='ticket.created' AND aggregate_id=?",ticket.id),1);
  assert.equal(await s.count('surf_case_links'),1);
  assert.equal((await ok(await s.machine('',example,a))).id,id);
  assert.equal((await s.machine('',{...example,title:ticket.title})).status,409);
  const state=await ok(await s.machine('/'+id));
  assert.equal(state.status,'created');
  assert.equal(state.incidentId,undefined);
  await ok(await s.call('tickets/'+ticket.id+'/accept',agent,{}));
  const {items}=await ok(await s.machine('?externalRef='+example.externalRef));
  assert.equal(items[0].incidentId,ticket.id);
  assert.ok(items[0].acceptedAt);
});

test('source, company, group and operation scopes remain separate; no caller can choose the reviewer or authority',async t=>{
  const creator=client('alpha','create',['proposal.create']);
  const reader=client('alpha','read',['proposal.read']);
  const incident=client('alpha','incident',['incident.read']);
  const foreign=client('alpha','foreign',['proposal.read'],{source:'unrelated'});
  const platform=client('alpha','platform',['proposal.read'],{groups:['platform']});
  const s=await setup(t,{clients:[creator,reader,incident,foreign,platform]});
  const b=await setup(t,{company:'bravo'});
  const id=await s.propose();
  const bId=await b.propose();
  assert.notEqual(id,bId);
  const read=(key,suffix='/'+id)=>s.machine(suffix,undefined,undefined,key);
  assert.equal((await read(b.clients[0].key)).status,401);
  assert.equal((await read(creator.key)).status,403);
  assert.equal((await read(incident.key)).status,403);
  for (const token of [foreign.key,platform.key]) {
    assert.equal((await read(token)).status,404);
    assert.deepEqual((await ok(await read(token,'?externalRef=event-17'))).items,[]);
  }
  const state=await ok(await read(reader.key));
  assert.deepEqual(Object.keys(state).sort(),['correlationId','id','schemaVersion','status','updatedAt','version']);
  assert.equal(state.status,'pending');
  assert.equal((await read(reader.key,'/'+bId)).status,404);
  assert.equal((await s.machine('',example,undefined,reader.key)).status,403);
  for (const fields of [{confirmed:true},{assigneeId:'admin'},{reviewer:'agent'},{onBehalfOf:'requester'},
    {status:'resolved'},{autoReply:'local'},{url:'https://example.invalid'},{topic:'other'},{topic:'security'},
    {description:' '},{impact:4},{intakeVersion:'old'},{classification:'unknown'},{application:'SAP'},{externalRef:'email@example.test'}]) {
    assert.equal((await s.machine('',{...example,...fields})).status,400,JSON.stringify(fields));
  }
  assert.equal((await s.machine('',{...example,topic:'app',application:'SAP'})).status,403);
  const person=await s.login('requester'), other=await s.login('platform-agent');
  assert.equal((await s.call(desk,person)).status,403);
  assert.equal((await s.human(id,person,'review',{version:1})).status,403);
  assert.deepEqual((await ok(await s.call(desk,other))).items,[]);
  assert.equal((await s.human(id,other)).status,404);
  const admin=await s.login('admin');
  for (const path of [desk+'/'+id+'/accept','tickets','tickets/'+id+'/replies','tickets/'+id+'/resolve','tickets/'+id+'/close']) {
    const response=await fetch(s.origin+'/api/v1/'+path,{method:'POST',headers:{authorization:'Bearer '+creator.key,
      origin:s.origin,cookie:admin,'content-type':'application/json'},body:'{}'});
    assert.equal(response.status,403);
  }
  assert.equal(await s.count('surf_case_links'),0);
  const log=(await s.db.prepare('SELECT * FROM surf_proposal_access').all()).results;
  assert.doesNotMatch(JSON.stringify(log),/Synthetic outage|event-17|surf_ext_v1_|VPN connection/);
});

test('lost response and restart: new keys can reconcile an existing incident, pause only blocks new submissions',async t=>{
  const dir=await temporary(t),old=client();
  const s=await setup(t,{dir,clients:[old]});
  const person=await s.login('agent');
  const id=await s.propose();
  const second=await s.propose({...example,externalRef:'waiting'});
  const stale=await s.review(second,person);
  const r=await s.review(id,person);
  const lost=await s.decide(r,person);
  assert.equal(lost.status,201);
  await lost.body.cancel();
  const ticket=await s.db.prepare('SELECT ticket_id FROM surf_incident_proposals WHERE id=?').bind(id).first('ticket_id');
  await ok(await s.call('tickets/'+ticket+'/accept',person,{}));
  await s.close();
  const fresh=client(),statusOnly=client('alpha','status',['proposal.read']);
  const next=await setup(t,{dir,clients:[fresh,statusOnly],proposals:'paused'});
  assert.equal((await next.machine('/'+id,undefined,undefined,old.key)).status,401);
  const match=await ok(await next.machine('?externalRef='+example.externalRef));
  assert.equal(match.items[0].incidentId,ticket);
  assert.equal((await ok(await next.machine('/'+id,undefined,undefined,statusOnly.key))).incidentId,undefined);
  assert.equal(await next.propose(),id);
  assert.equal((await next.machine('',{...example,externalRef:'cannot-create'})).status,503);
  assert.equal(await next.count('surf_incident_proposals'),2);
  assert.equal((await next.machine('',{...example,title:'changed'})).status,409);
  const agent=await next.login('agent');
  assert.equal((await ok(await next.call(desk+'?history=1',agent))).items[0].ticketId,ticket);
  assert.equal((await next.decide(stale,agent)).status,409);
  const pending=await next.review(second,agent);
  await ok(await next.decide(pending,agent,'reject'));
  assert.equal((await ok(await next.machine('/'+second))).status,'rejected');
  assert.equal(await next.propose({...example,externalRef:'waiting'}),second);
  assert.equal(await next.count('surf_case_links'),1);
  await next.db.prepare("UPDATE tickets SET group_id='platform' WHERE id=?").bind(ticket).run();
  const moved=await ok(await next.machine('/'+id));
  assert.equal((await ok(await next.call(desk+'?history=1',agent))).items.find(p=>p.id===id).ticketId,null);
  assert.equal(moved.status,'created');
  assert.equal(moved.incidentId,undefined);
  assert.equal(moved.acceptedAt,undefined);
});

test('review expires, removal and restoration of memberships never revive it, and an expired reference cannot reopen',async t=>{
  const s=await setup(t), agent=await s.login('agent');
  const id=await s.propose(), r=await s.review(id,agent);
  await s.db.prepare("DELETE FROM memberships WHERE group_id='helpdesk' AND user_id='agent'").run();
  assert.equal((await s.decide(r,agent)).status,404);
  await s.db.prepare("INSERT INTO memberships(group_id,user_id) VALUES('helpdesk','agent')").run();
  assert.equal((await s.decide(r,agent)).status,409);
  const current=await s.review(id,agent);
  await s.db.prepare('UPDATE surf_proposal_reviews SET expires_at=1 WHERE id=?').bind(current.reviewId).run();
  assert.equal((await s.decide(current,agent)).status,409);
  const again=await s.review(id,agent);
  await s.db.prepare('UPDATE surf_incident_proposals SET expires_at=1 WHERE id=?').bind(id).run();
  assert.equal((await s.decide(again,agent)).status,404);
  assert.equal(await s.propose(),id);
  assert.equal((await ok(await s.machine('/'+id))).status,'expired');
  assert.deepEqual((await ok(await s.call(desk,agent))).items,[]);
  assert.equal(await s.count('surf_case_links'),0);
});

test('a failed audit or binding rolls back the entire batch and a retry succeeds once',async t=>{
  const s=await setup(t);
  const agent=await s.login('agent');
  const count=()=>Promise.all(['tickets','delivery_events','operations','surf_incidents','ticket_sla'].map(name=>s.count(name)));
  await s.db.prepare("CREATE TRIGGER block_receipt BEFORE INSERT ON surf_proposal_access WHEN NEW.result='NEW' BEGIN SELECT RAISE(ABORT,'fail'); END").run();
  const operation=randomUUID();
  assert.equal((await s.machine('',example,operation)).status,503);
  assert.equal(await s.count('surf_incident_proposals'),0);
  assert.equal(await s.count('surf_proposal_operations'),0);
  await s.db.prepare('DROP TRIGGER block_receipt').run();
  const {id}=await ok(await s.machine('',example,operation));
  const r=await s.review(id,agent);
  const before=await count();
  await s.db.prepare("CREATE TRIGGER block_link BEFORE INSERT ON surf_case_links BEGIN SELECT RAISE(ABORT,'fail'); END").run();
  assert.ok((await s.decide(r,agent)).status>=500);
  assert.deepEqual(await count(),before);
  assert.equal((await ok(await s.machine('/'+id))).status,'pending');
  await s.db.prepare('DROP TRIGGER block_link').run();
  await ok(await s.decide(r,agent));
  assert.equal(await s.count('surf_case_links'),1);
});

test('default off, quota, stale credentials and pre-existing links cannot create new proposals',async t=>{
  const off=await setup(t,{proposals:'off'});
  assert.equal((await off.machine('',example)).status,404);
  assert.equal((await off.call(desk,await off.login('agent'))).status,404);
  const limited=client();
  limited.config.perMinute=2;
  const expired=client('alpha','expired',['proposal.create'],{expiresAt:1});
  const s=await setup(t,{clients:[limited,expired]});
  assert.equal((await s.machine('',example,undefined,expired.key)).status,401);
  await s.db.prepare("INSERT INTO surf_case_links VALUES('watch','event-17','request',?)").bind(randomUUID()).run();
  assert.equal((await s.machine('',example)).status,409);
  const id=await s.propose({...example,externalRef:'allowed'});
  const limit=await s.machine('/'+id);
  assert.equal(limit.status,429);
  assert.equal(limit.headers.get('retry-after'),'60');
  assert.equal(await s.count('surf_incident_proposals'),1);
});

test('a verified proxy is bound to one staff review and is absent from external input and output',async t=>{
  const s=await setup(t,{proxies:{agent:['requester']}});
  const [agent,admin,user]=await Promise.all(['agent','admin','requester'].map(s.login));
  const id=await s.propose();
  const target={onBehalfOf:'requester'};
  const edit=await ok(await s.human(id,agent));
  assert.deepEqual(edit.targets,[{id:'requester',name:'佐藤 美咲',department:'総務'}]);
  assert.deepEqual((await ok(await s.human(id,admin))).targets,[]);
  assert.equal((await s.human(id,admin,'review',{version:1,...target})).status,403);
  assert.equal((await s.human(id,agent,'review',{version:1,onBehalfOf:'admin'})).status,403);
  assert.equal((await s.machine('',{...example,...target})).status,400);
  const self=await s.review(id,agent);
  const reviewed=await s.review(id,agent,target);
  assert.equal(reviewed.requester,'佐藤 美咲');
  assert.equal(reviewed.onBehalfOf,'requester');
  assert.equal(reviewed.inputHash,self.inputHash);
  assert.equal((await s.decide(self,agent)).status,409);
  assert.equal((await s.decide(reviewed,admin)).status,409);
  assert.equal((await s.human(id,agent,'accept',{version:1,reviewId:reviewed.reviewId,onBehalfOf:'admin'})).status,400);
  const {ticket}=await ok(await s.decide(reviewed,agent));
  assert.equal(ticket.requester_id,'requester');
  assert.equal(ticket.intake.proxy,true);
  assert.equal((await ok(await s.call('tickets/'+ticket.id,user))).ticket.id,ticket.id);
  const receipt=await s.db.prepare("SELECT actor_id,detail FROM operations WHERE action='ticket.create' AND target_id=?").bind(ticket.id).first();
  assert.equal(receipt.actor_id,'agent');
  assert.equal(JSON.parse(receipt.detail).requesterId,'requester');
  assert.equal(await s.propose(),id);
  assert.doesNotMatch(JSON.stringify(await ok(await s.machine('/'+id))),/佐藤|総務|requester|onBehalfOf/);
  assert.equal(await s.count('surf_case_links'),1);
});

test('an intervening requester change invalidates proxy confirmation even after restoration',async t=>{
  const s=await setup(t,{proxies:{agent:['requester']}});
  const agent=await s.login('agent'),id=await s.propose();
  const review=()=>s.review(id,agent,{onBehalfOf:'requester'});
  const before=await review();
  await s.db.prepare("UPDATE users SET department='IT' WHERE id='requester'").run();
  await s.db.prepare("UPDATE users SET department='総務' WHERE id='requester'").run();
  assert.equal((await s.decide(before,agent)).status,409);
  const again=await review();
  await s.db.prepare("UPDATE users SET active=0 WHERE id='requester'").run();
  assert.equal((await s.decide(again,agent)).status,403);
  assert.deepEqual((await ok(await s.human(id,agent))).targets,[]);
  assert.equal(await s.count('surf_case_links'),0);
  assert.equal(await s.count('surf_incident_proposals',"state='pending'"),1);
  await s.db.prepare("UPDATE users SET active=1 WHERE id='requester'").run();
  const fresh=await review();
  const race=await Promise.all([s.decide(fresh,agent),s.decide(fresh,agent)]);
  assert.equal(race.filter(result=>result.ok).length,1);
  assert.equal(await s.count('surf_case_links'),1);
});

test('proposal clusters span queue pages, keep separate decisions and prioritize an existing same-title case',async t=>{
  const s=await setup(t,{proxies:{agent:['requester']}});
  const agent=await s.login('agent');
  const list=async(offset=0)=>(await ok(await s.call(desk+'?offset='+offset,agent))).items;
  const ids=[];
  for(let i=0;i<21;i++) ids.push(await s.propose({...example,externalRef:'evt-'+i,title:i%2?'VPN CONNECTION':example.title}));
  const separate=await s.propose({...example,externalRef:'mail-event',topic:'mail'});
  const rows=[...await list(),...await list(20)];
  assert.equal(rows.length,22);
  assert.equal(new Set(rows.map(r=>r.id)).size,22);
  assert.ok(rows.filter(r=>r.id!==separate).every(r=>r.clusterId===rows[0].clusterId && r.similarCount===21));
  assert.equal(rows.find(r=>r.id===separate).similarCount,1);
  const review=id=>s.review(id,agent,{onBehalfOf:'requester'});
  const {ticket}=await ok(await s.decide(await review(ids[0]),agent));
  const user=await s.login('requester');
  for(let i=0;i<6;i++) await ok(await s.call('tickets',user,{...example,externalRef:undefined,title:'Other '+i}));
  const next=await review(ids[1]);
  assert.equal(next.related[0].id,ticket.id);
  assert.equal(next.related[0].sameTitle,1);
  assert.equal(next.related[0].sameRequester,1);
  await ok(await s.decide(next,agent,'reject'));
  assert.equal((await list())[0].similarCount,19);
  assert.equal(await s.count('surf_case_links'),1);
  assert.equal(await s.count('surf_incident_proposals',"state='rejected'"),1);
});

test('a concurrent ticket for the same person and title requires a fresh preview across distinct references',async t=>{
  const s=await setup(t,{proxies:{agent:['requester'],admin:['requester']}});
  const agent=await s.login('agent'),admin=await s.login('admin');
  const first=await s.propose(),second=await s.propose({...example,externalRef:'event-18'});
  const target={onBehalfOf:'requester'};
  const a=await s.review(first,agent,target),b=await s.review(second,admin,target);
  const race=await Promise.all([s.decide(a,agent),s.decide(b,admin)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
  const {ticket}=await ok(race.find(r=>r.ok));
  const [id,person]=race[0].ok?[second,admin]:[first,agent];
  const fresh=await s.review(id,person,target);
  assert.equal(fresh.related[0].id,ticket.id);
  assert.equal(fresh.related[0].sameRequester,1);
  assert.equal(fresh.related[0].sameTitle,1);
  await ok(await s.decide(fresh,person,'reject'));
  assert.equal(await s.count('surf_case_links'),1);
  assert.equal(await s.count('tickets',"title=?",example.title),1);
});

test('proxy list limit and review lifetime remain bounded by the proposal expiry',async t=>{
  const {companyOptions}=await import('../local/company.mjs');
  const options=n=>companyOptions({id:'alpha',mode:'demo',intake:true,
    proxies:{agent:Array.from({length:n},(_,i)=>'user-'+i)}});
  assert.equal(options(50).proxies.agent.length,50);
  assert.throws(()=>options(51),/Invalid SURF intake settings/);
  const s=await setup(t,{proxies:{agent:['requester']}});
  const agent=await s.login('agent');
  const id=await s.propose();
  const review=()=>s.review(id,agent,{onBehalfOf:'requester'});
  const start=Date.now();
  const first=await review();
  assert.ok(first.reviewUntil>=start+299000 && first.reviewUntil<=Date.now()+301000);
  const deadline=Date.now()+60000;
  await s.db.prepare('UPDATE surf_incident_proposals SET expires_at=? WHERE id=?').bind(deadline,id).run();
  const second=await review();
  assert.equal(second.reviewUntil,deadline);
  assert.equal((await s.decide(first,agent)).status,409);
  await ok(await s.decide(second,agent));
});
