import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from '../local/assist-fixture.mjs';
import { site, ok } from './company-helpers.mjs';

const [article] = fixture.articles;
const input = {title:fixture.title, description:fixture.description, intakeVersion:'1',
  topic:'app', application:'TypeScript', impact:1, urgency:1};
const reply = s => ({visibility:'public',body:s.draft,assistId:s.id,articleId:s.article.id,articleVersion:s.article.version});

async function setup(t) {
  const s = await site(t,'alpha',{intake:true,channelDemo:true,proxies:{agent:['requester']}});
  const [owner,agent,peer,admin] = await Promise.all(['requester','agent','desk-peer','admin'].map(s.login));
  const publish = async (version,body,department=null) => {
    await s.db.batch([
      version===1 ? s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id)
        : s.db.prepare('UPDATE articles SET current_version=?,published_version=? WHERE id=?').bind(version,version,article.id),
      s.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?, ?, ?, 'IT', ?, ?, ?,'admin',?)`).bind(article.id,version,article.title,body,department?'department':'company',department,new Date().toISOString()),
    ]);
  };
  await publish(1,article.body);
  const create = async (params={},user=owner) => (await ok(await s.call('tickets',user,{...input,...params}))).ticket;
  const call = (ticket,action,user=agent,...args) => s.call('tickets/'+ticket.id+'/'+action,user,...args);
  const accept = async (ticket,user=agent) => (await ok(await call(ticket,'accept',user,{}))).ticket;
  const read = async (ticket,user=agent,body) => ok(await call(ticket,'assist',user,body));
  return {...s,owner,agent,peer,admin,create,action:call,accept,read,publish};
}

test('a concurrent portal claim pins just one private run and a human explicitly sends the cited answer',async t=>{
  const s=await setup(t);
  const a=await s.create();
  assert.equal((await s.read(a)).status,'ineligible');
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const users=[s.agent,s.peer];
  const claim=i=>s.action(a,'accept',users[i],{},'POST',keys[i]);
  const responses=await Promise.all([claim(0),claim(1)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const i=responses.findIndex(r=>r.ok);
  const {ticket}=await ok(responses[i]);
  assert.equal((await ok(await claim(i))).replay,true);
  const user=users[i];
  const {status,suggestion,availableProviders}=await s.read(a,user);
  assert.equal(status,'ready');
  assert.deepEqual(availableProviders,[]);
  assert.equal(suggestion.draft,article.body);
  assert.equal(suggestion.article.version,1);
  assert.equal(suggestion.group,null);
  assert.equal((await s.action(a,'assist',user,{provider:'openai'})).status,403);
  assert.equal((await s.action(a,'assist',s.owner)).status,403);
  assert.equal((await s.read(a,users[1-i])).suggestion,null);
  assert.equal((await s.action(a,'replies',users[1-i],reply(suggestion))).status,409);
  assert.deepEqual((await s.db.prepare('SELECT ticket_version,provider,consent FROM ticket_assist_runs').all()).results,
    [{ticket_version:ticket.version,provider:'local',consent:'[]'}]);
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(a.id).first('n'),0);
  for(const table of ['assist_reply_jobs','assist_routing_jobs','policy_auto_jobs'])
    assert.equal(await s.db.prepare('SELECT count(*) AS n FROM '+table).first('n'),0,table);
  await ok(await s.action(a,'replies',user,reply(suggestion)));
  assert.equal(await s.db.prepare('SELECT feedback FROM ticket_assist_reviews').first('feedback'),'used');
  assert.equal((await s.read(a,user)).status,'ineligible');
});

test('republication requires regeneration and reassignment withdraws the previous agent’s approval',async t=>{
  const s=await setup(t);
  const a=await s.accept(await s.create());
  const first=(await s.read(a)).suggestion;
  await s.publish(2,article.body+'\n手順を確認します。');
  assert.equal((await s.read(a)).status,'stale');
  assert.equal((await s.action(a,'replies',s.agent,reply(first))).status,409);
  const second=(await s.read(a,s.agent,{provider:'local'})).suggestion;
  assert.equal(second.article.version,2);
  await ok(await s.call('tickets/'+a.id,s.admin,{version:a.version,status:'working',category:a.category,
    groupId:'helpdesk',assigneeId:'desk-peer',impact:1,urgency:1,tags:''},'PATCH'));
  assert.equal((await s.read(a)).status,'ineligible');
  assert.equal((await s.action(a,'replies',s.agent,reply(second))).status,409);
  const next=(await s.read(a,s.peer)).suggestion;
  assert.notEqual(next.id,second.id);
  await ok(await s.action(a,'replies',s.peer,{...reply(next),body:next.draft+'\nご確認ください。'}));
  assert.equal(await s.db.prepare('SELECT feedback FROM ticket_assist_reviews').first('feedback'),'edited');
});

test('priority, channel, proxy, security and department exceptions stay manual; no unsupported draft',async t=>{
  const s=await setup(t);
  for (const params of [{impact:3,urgency:3},{channel:'phone',onBehalfOf:'requester'},{onBehalfOf:'requester'},
    {application:'SmartHR'},{application:'UnitBase'},{topic:'security',application:undefined}]) {
    const a=await s.create(params,params.onBehalfOf?s.agent:s.owner);
    await s.accept(a,s.admin);
    assert.equal((await s.read(a,s.admin)).status,'ineligible',JSON.stringify(params));
  }
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs').first('n'),0);
  for(const params of [{title:'別の問い合わせ',description:'内容を確認したいです'},{title:fixture.title+' 有人希望'}]){
    const a=await s.accept(await s.create(params));
    const {suggestion}=await s.read(a);
    assert.equal(suggestion.article,null);
    assert.equal(suggestion.draft,'');
    assert.ok(suggestion.reason);
  }
});

test('an assignment rule prepares a portal draft without waiting for a second claim',async t=>{
  const s=await setup(t);
  const {draft}=await ok(await s.call('automation',s.admin));
  const rules=[{id:crypto.randomUUID(),name:'Desk',enabled:true,trigger:'ticket.created',stop:false,
    conditions:{},actions:{assign:'fixed',groupId:'helpdesk',assigneeId:'agent'}}];
  const saved=await ok(await s.call('automation/draft',s.admin,{version:draft.version,rules},'PUT'));
  await ok(await s.call('automation/publish',s.admin,{draftVersion:saved.draft.version}));
  const a=await s.create();
  assert.equal(a.assignee_id,'agent');
  let data=await s.read(a);
  for(let i=0;data.status==='pending' && i<50;i++){await delay(20);data=await s.read(a);}
  assert.equal(data.suggestion?.draft,article.body);
  assert.equal(data.suggestion.article.version,1);
});

test('department changes withdraw evidence and a private handover note keeps the next reply manual',async t=>{
  const s=await setup(t);
  await s.publish(2,article.body,'総務');
  const a=await s.accept(await s.create(),s.admin);
  const draft=(await s.read(a,s.admin)).suggestion;
  assert.equal(draft.article.version,2);
  await s.db.prepare("UPDATE users SET department='IT' WHERE id='requester'").run();
  const stale=await s.read(a,s.admin);
  assert.equal(stale.status,'stale');
  assert.equal(stale.suggestion,null);
  const rejected=await s.action(a,'replies',s.admin,reply(draft));
  assert.ok([400,409].includes(rejected.status));
  await s.publish(3,article.body);
  const b=await s.accept(await s.create());
  await ok(await s.action(b,'handover',s.agent,{version:b.version,groupId:'helpdesk',assigneeId:'desk-peer'}));
  const next=(await s.read(b,s.peer)).suggestion;
  assert.equal(next.article.version,3);
  const {ticket}=await ok(await s.call('tickets/'+b.id,s.peer));
  await ok(await s.action(b,'handover',s.peer,{version:ticket.version,groupId:'helpdesk',assigneeId:'agent',note:'Review privately'}));
  assert.equal((await s.read(b)).status,'ineligible');
  assert.equal((await s.action(b,'replies',s.peer,reply(next))).status,409);
});

test('pausing assist suppresses both existing portal drafts and new reservations',async t=>{
  const s=await setup(t);
  const a=await s.accept(await s.create());
  const before=await s.read(a);
  await s.db.prepare("INSERT INTO assist_modes(version,mode,created_at) VALUES(2,'paused',?)").bind(new Date().toISOString()).run();
  assert.equal((await s.read(a)).status,'ineligible');
  assert.equal((await s.action(a,'replies',s.agent,reply(before.suggestion))).status,409);
  const b=await s.accept(await s.create());
  assert.equal((await s.read(b)).status,'ineligible');
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs').first('n'),1);
});

test('a failed search keeps the claim and retries once on the current ticket version',async t=>{
  const s=await setup(t);
  const a=await s.create();
  await s.db.prepare(`CREATE TRIGGER fail_portal_search BEFORE UPDATE OF state ON ticket_assist_runs
    WHEN NEW.state='ready' BEGIN SELECT RAISE(ABORT,'test failure'); END`).run();
  const accepted=await s.accept(a);
  assert.equal(accepted.assignee_id,'agent');
  assert.equal((await s.read(a)).status,'failed');
  await s.db.prepare('DROP TRIGGER fail_portal_search').run();
  const key=crypto.randomUUID();
  const retry=async()=>ok(await s.action(a,'assist',s.agent,{provider:'local'},'POST',key));
  const result=await retry();
  assert.equal(result.suggestion?.draft,article.body);
  assert.equal((await retry()).suggestion.id,result.suggestion.id);
  assert.deepEqual((await s.db.prepare(`SELECT state,ticket_version FROM ticket_assist_runs
    WHERE ticket_id=? ORDER BY rowid`).bind(a.id).all()).results,
    ['failed','ready'].map(state=>({state,ticket_version:accepted.version})));
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(a.id).first('n'),0);
});

test('the same owner can start local assistance after a pause or reprioritization',async t=>{
  const s=await setup(t);
  const mode=(version,value)=>s.db.prepare("INSERT INTO assist_modes(version,mode,created_at) VALUES(?,?,?)")
    .bind(version,value,new Date().toISOString()).run();
  await mode(2,'paused');
  const paused=await s.accept(await s.create());
  const proxy=await s.accept(await s.create({onBehalfOf:'requester'},s.agent));
  const generate=(a,user=s.agent)=>s.action(a,'assist',user,{provider:'local'});
  assert.equal((await generate(paused)).status,409);
  await mode(3,'normal');
  assert.equal((await generate(proxy)).status,409);
  const urgent=await s.accept(await s.create({impact:3,urgency:2}));
  assert.equal(urgent.priority,2);
  assert.equal((await generate(urgent)).status,409);
  await ok(await s.call('tickets/'+urgent.id,s.admin,{version:urgent.version,status:'working',category:urgent.category,
    groupId:'helpdesk',assigneeId:'agent',impact:2,urgency:1,tags:''},'PATCH'));
  assert.equal((await ok(await s.call('tickets/'+urgent.id,s.agent))).ticket.priority,3);
  for(const a of [paused,urgent]){
    assert.equal((await s.read(a)).status,'available');
    assert.equal((await s.read(a,s.admin)).status,'ineligible');
    assert.equal((await generate(a,s.peer)).status,409);
    const results=await Promise.all([generate(a),generate(a)]);
    assert.equal(results.filter(r=>r.ok).length,1);
    const run=await s.read(a);
    assert.equal(run.suggestion.article.id,article.id);
    assert.deepEqual(run.availableProviders,[]);
    assert.equal(await s.db.prepare('SELECT count(*) n FROM ticket_assist_runs WHERE ticket_id=?').bind(a.id).first('n'),1);
  }
});
