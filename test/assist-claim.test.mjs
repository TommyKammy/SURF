import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { browser, ok, site } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';
import { fixture } from '../local/assist-fixture.mjs';

const [article]=fixture.articles;
const request={title:fixture.title,description:fixture.description,kind:'incident',category:'software',impact:1,urgency:1};
const reply=s=>({visibility:'public',assistId:s.id,articleId:s.article.id,articleVersion:s.article.version,body:s.draft});

async function setup(t) {
  const s=await site(t,'bench',{intake:false});
  const [owner,agent,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const publish=async(version,body,department=null)=>s.db.batch([
    version===1 ? s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id)
      : s.db.prepare('UPDATE articles SET current_version=?,published_version=? WHERE id=?').bind(version,version,article.id),
    s.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,department,author_id,created_at)
      VALUES (?,?,?,'IT',?,?,?,'admin',?)`).bind(article.id,version,article.title,body,department?'department':'company',department,new Date().toISOString()),
  ]);
  const create=async(patch={})=>'tickets/'+(await ok(await s.call('tickets',owner,{...request,...patch}))).targetId;
  const read=async(path,user=agent)=>{
    for(let i=0;i<100;i++){
      const data=await ok(await s.call(path+'/assist',user));
      if(data.status!=='pending') return data;
      await delay(20);
    }
    assert.fail('claim did not settle');
  };
  const accept=(path,key)=>s.call(path+'/accept',agent,{},'POST',key);
  return {...s,owner,agent,admin,publish,create,read,accept};
}

test('claim searches the current publication once, pins the winner and rejects a pre-claim draft',async t=>{
  const s=await setup(t);
  await s.publish(1,article.body);
  const path=await s.create();
  const first=(await s.read(path)).suggestion;
  assert.equal(first.article.version,1);
  const updated=article.body+'\nビルド結果を確認してください。';
  await s.publish(2,updated);
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const claims=await Promise.all(keys.map(key=>s.accept(path,key)));
  assert.deepEqual(claims.map(r=>r.status).sort(),[200,409]);
  const winner=claims.findIndex(r=>r.ok);
  const {ticket}=await ok(claims[winner]);
  assert.equal((await ok(await s.accept(path,keys[winner]))).replay,true);
  const {suggestion,status}=await s.read(path);
  assert.equal(status,'ready');
  assert.notEqual(suggestion.id,first.id);
  assert.equal(suggestion.preparationVersion,ticket.version);
  assert.equal(suggestion.article.version,2);
  assert.equal(suggestion.draft,updated);
  assert.equal((await s.read(path,s.admin)).status,'ineligible');
  assert.equal((await s.call(path+'/assist',s.owner)).status,403);
  assert.equal((await s.call(path+'/replies',s.admin,reply(suggestion))).status,409);
  assert.equal((await s.call(path+'/replies',s.agent,reply(first))).status,409);
  assert.equal(await s.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs WHERE ticket_id=?').bind(ticket.id).first('n'),2);
  assert.equal((await ok(await s.call(path,s.owner))).replies.length,0);
  await s.publish(3,article.body);
  assert.equal((await s.read(path)).status,'stale');
  const refreshed=await ok(await s.call(path+'/assist',s.agent,{provider:'local'}));
  assert.equal(refreshed.suggestion.article.version,3);
  assert.equal((await s.read(path,s.admin)).status,'ineligible');
  assert.equal((await s.call(path+'/replies',s.admin,reply(refreshed.suggestion))).status,409);
  await ok(await s.call(path+'/replies',s.agent,reply(refreshed.suggestion)));
});

test('claim drops a department-only source and a later private note blocks an otherwise current answer',async t=>{
  const s=await setup(t);
  await s.publish(1,article.body,'総務');
  const path=await s.create();
  assert.equal((await s.read(path,s.admin)).suggestion.article.id,article.id);
  await ok(await s.accept(path));
  const answer=await s.read(path);
  assert.equal(answer.status,'ready');
  assert.equal(answer.suggestion.action,'clarify');
  assert.equal(answer.suggestion.article,null);
  assert.equal(answer.suggestion.draft,'');
  assert.ok(!JSON.stringify(answer).includes(article.id));
  await s.publish(2,article.body);
  const next=await s.create();
  await ok(await s.accept(next));
  const current=(await s.read(next)).suggestion;
  await ok(await s.call(next+'/replies',s.agent,{visibility:'private',body:'内部で調査中'}));
  assert.equal((await s.read(next)).status,'ineligible');
  assert.equal((await s.call(next+'/replies',s.agent,reply(current))).status,409);
});

test('claim respects caution, priority, prior replies, and paused mode',async t=>{
  const s=await setup(t);
  await s.publish(1,article.body);
  const risk=await s.create({title:'権限の付与を依頼します'});
  await ok(await s.accept(risk));
  const {suggestion}=await s.read(risk);
  assert.equal(suggestion.action,'escalate');
  assert.equal(suggestion.draft,'');
  assert.equal(suggestion.preparationVersion,undefined);
  for(const reason of ['urgent','private','paused']){
    if(reason==='paused') await s.db.prepare("INSERT INTO assist_modes(version,mode,created_at) VALUES(2,'paused',?)").bind(new Date().toISOString()).run();
    const path=await s.create(reason==='urgent'?{impact:3,urgency:3}:{});
    if(reason==='private') await ok(await s.call(path+'/replies',s.agent,{visibility:'private',body:'社内確認'}));
    const {ticket}=await ok(await s.accept(path));
    assert.equal(await s.db.prepare('SELECT count(*) AS n FROM ticket_assist_runs WHERE ticket_id=?').bind(ticket.id).first('n'),1,reason);
    assert.equal((await s.read(path)).suggestion,null);
  }
});

test('Chrome shows one staff-only clarification for weak evidence without prefilling or sending', {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const path=await s.create({title:'動きません',description:'数分前から <b>止まったまま</b> です。'});
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    await until("!!document.querySelector('[data-action=login][data-id=agent]')");
    await evaluate("document.querySelector('[data-action=login][data-id=agent]').click()");
    await until("location.hash==='#home' && !document.querySelector('#account').hidden");
    await evaluate("location.hash="+JSON.stringify('#ticket/'+path.split('/')[1]));
    await until("!!document.querySelector('[data-action=accept-ticket]')");
    await evaluate("document.querySelector('[data-action=accept-ticket]').click()");
    await until("!!document.querySelector('[data-assist-question]')");
    assert.equal(await evaluate("document.querySelectorAll('[data-assist-question]').length"),1);
    assert.match(await evaluate("document.querySelector('[data-assist-question]').innerText"),/どのアプリ/);
    assert.equal(await evaluate("!!document.querySelector('[data-assist-preparation] b,[data-assist-insert]')"),false);
    await evaluate("document.querySelector('[data-assist-preparation] summary').click()");
    await evaluate("document.querySelector('[data-insert-question]').click()");
    assert.equal(await evaluate("document.querySelector('#reply [name=body]').value"),'');
    await evaluate("document.querySelector('[data-edit-question]').value='どちらの画面ですか？'; document.querySelector('#reply [name=body]').value='作成中'; document.querySelector('[data-insert-question]').click()");
    assert.equal(await evaluate("document.querySelector('#reply [name=body]').value"),'作成中');
  });
  assert.equal((await ok(await s.call(path,s.owner))).replies.length,0);
});

test('standard Web claim requires the symptom of the named software',async t=>{
  const s=await setup(t);
  const publish=(title,body)=>s.call('articles',s.admin,{title,body,category:'IT',publication:'publish',visibility:'company'}).then(ok);
  const check=async()=>{
    const path=await s.create({title:'Teams が起動しない',description:'起動してもすぐ落ちます。'});
    await s.read(path);
    await ok(await s.accept(path));
    return (await s.read(path)).suggestion;
  };
  await publish('Teams の接続エラー対処','Teams のネットワーク設定を確認してください。');
  assert.equal((await check()).action,'clarify');
  await publish('Teams の起動エラー','アプリを更新してください。');
  assert.equal((await check()).article?.title,'Teams の起動エラー');
});

test('direct assignment and reassignment refresh a standard Web draft only for its current owner',async t=>{
  const s=await setup(t);
  await s.publish(1,article.body);
  const path=await s.create();
  await s.db.batch([
    s.db.prepare("INSERT INTO users(id,issuer,subject,name,role,department) VALUES ('desk-peer','urn:surf:local','desk-peer','副担当','agent','IT')"),
    s.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('desk-peer','helpdesk')"),
  ]);
  const peer=await s.login('desk-peer');
  const initial=await s.read(path);
  const assign=async assigneeId=>{
    const {ticket}=await ok(await s.call(path,s.admin));
    await ok(await s.call(path,s.admin,{version:ticket.version,status:'open',category:'software',
      groupId:ticket.group_id,assigneeId,impact:1,urgency:1,tags:''},'PATCH'));
    return (await ok(await s.call(path,s.admin))).ticket;
  };
  const first=await assign('agent');
  const a=(await s.read(path)).suggestion;
  assert.equal(a.preparationVersion,first.version);
  assert.notEqual(a.id,initial.suggestion.id);
  const second=await assign('desk-peer');
  const b=(await s.read(path,peer)).suggestion;
  assert.equal(b.preparationVersion,second.version);
  assert.notEqual(b.id,a.id);
  for (const actor of [s.agent,s.admin]){
    assert.equal((await s.read(path,actor)).status,'ineligible');
    assert.equal((await s.call(path+'/assist',actor,{provider:'local'})).status,409);
    assert.equal((await s.call(path+'/replies',actor,reply(b))).status,409);
  }
  assert.equal((await s.call(path+'/replies',s.agent,reply(a))).status,409);
  await ok(await s.call(path+'/replies',peer,reply(b)));
});

test('a claim without a new run cannot grant a non-owner access after resuming',async t=>{
  const s=await setup(t);
  await s.publish(1,article.body);
  const path=await s.create();
  const initial=(await s.read(path)).suggestion;
  for (const [v,mode] of [[2,'paused'],[3,'normal']]){
    await s.db.prepare('INSERT INTO assist_modes(version,mode,created_at) VALUES(?,?,?)').bind(v,mode,new Date().toISOString()).run();
    if (v===2) await ok(await s.accept(path));
    assert.equal((await s.read(path,s.admin)).status,'ineligible');
    assert.equal((await s.call(path+'/assist',s.admin,{provider:'local'})).status,409);
    assert.equal((await s.call(path+'/replies',s.admin,reply(initial))).status,409);
  }
  assert.equal((await ok(await s.call(path+'/assist',s.agent,{provider:'local'}))).suggestion.article.id,article.id);
});
