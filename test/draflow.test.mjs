import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {browser,ok,site,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

const root = 'automation/draflow';
const input = {title:'Automation',description:'Example',topic:'network',impact:2,urgency:2,intakeVersion:'1'};
async function setup(t,persist=false) {
  const s = await site(t,'alpha',{intake:true},persist);
  const admin = await s.login('admin');
  const owner = await s.login('requester');
  const agent = await s.login('agent');
  const read = async (id='new') => ok(await s.call(root+'?id='+id,admin));
  const send = (kind,payload={},key) => s.call(root+'/'+kind,admin,payload,'POST',key);
  const scan = async () => ok(await send('scan'));
  const ticket = async () => (await ok(await s.call('tickets',owner,input))).ticket;
  const publish = async (definition,version=0) => ok(await send('publish',{id:definition.id,version,definition}));
  const sql = (query,...args) => s.db.prepare(query).bind(...args);
  const count = id => sql("SELECT count(*) AS n FROM replies WHERE ticket_id=? AND visibility='public'",id).first('n');
  return {...s,admin,owner,agent,read,send,scan,ticket,publish,sql,count};
}
function notice(draft,body='ご案内') {
  return {...draft,event:'open',wait:undefined,arguments:{body:{value:body}}};
}
function transition(draft,event,value) {
  return {...draft,event,operation:'transition',wait:undefined,arguments:{state:{value}}};
}

test('only administrators can publish pinned definitions, CAS, replay, restore and pause',async t=>{
  const s = await setup(t);
  for (const actor of [s.agent,s.owner]) {
    assert.equal((await s.call(root,actor)).status,403);
    assert.equal((await s.call(root+'/scan',actor,{})).status,403);
  }
  const {draft} = await s.read();
  const {id} = draft;
  const body = {id,version:0,definition:draft};
  assert.equal((await s.send('save',{...body,definition:{...draft,operation:'delete'}})).status,400);
  assert.equal((await s.send('save',{...body,definition:{...draft,condition:{id:'unknown',revision:1,contentDigest:'fake'}}})).status,400);
  const key = crypto.randomUUID();
  await ok(await s.send('save',body,key));
  assert.equal((await ok(await s.send('save',body,key))).replay,true);
  assert.equal((await s.send('publish',body)).status,409);
  const concurrent = await Promise.all([1,2].map(()=>s.send('publish',{...body,version:1})));
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
  await s.publish(notice((await s.read(id)).draft),2);
  await ok(await s.send('restore',{id,version:3,from:1}));
  const restored = await s.read(id);
  assert.deepEqual(restored.draft,{...draft,revision:3});
  assert.equal(restored.published.length,2);
  assert.equal(restored.restoredFrom,1);
  const ticket = await s.ticket();
  await ok(await s.send('pause',{id,version:4}));
  await s.scan();
  assert.equal(await s.count(ticket.id),0);
  assert.equal((await s.read(id)).jobs[0].reason,'paused');
});

test('event-time revision and predicate survive republish, failed batch and parallel retries',async t=>{
  const s = await setup(t);
  const {draft,catalog} = await s.read();
  const condition = catalog.events[0].rules.find(r=>r.id==='category-network');
  await s.publish({...notice(draft,'first'),condition});
  const {id} = await s.ticket();
  await s.publish(notice((await s.read(draft.id)).draft,'second'),1);
  await s.sql("CREATE TRIGGER fail_notice BEFORE INSERT ON replies BEGIN SELECT RAISE(ABORT,'fail notice'); END").run();
  assert.ok((await s.send('scan')).status>=500);
  assert.equal((await s.read(draft.id)).jobs[0].status,'pending');
  await s.sql('DROP TRIGGER fail_notice').run();
  await Promise.all([s.scan(),s.scan()]);
  await s.scan();
  assert.equal(await s.count(id),1);
  assert.equal(await s.sql('SELECT body FROM replies WHERE ticket_id=?',id).first('body'),'first');
  assert.equal(await s.sql("SELECT count(*) n FROM operations WHERE action='draflow.run' AND target_id=?",id).first('n'),1);
});

test('a requester reply cancels the prior entry, reentry is independent and rechecks live fields',async t=>{
  const s = await setup(t);
  const {draft,catalog} = await s.read();
  const rule = catalog.events[0].rules.find(r=>r.id==='category-network');
  await s.publish({...draft,wait:{...draft.wait,recheck:rule}});
  const {id} = await s.ticket();
  const change = async (state,category='network') => {
    const {ticket:a} = await ok(await s.call('tickets/'+id,s.agent));
    await ok(await s.call('tickets/'+id,s.agent,{version:a.version,status:state,category,
      groupId:a.group_id,assigneeId:a.assignee_id,tags:a.tags,impact:a.impact,urgency:a.urgency},'PATCH'));
  };
  await change('waiting_user');
  assert.equal((await s.scan()).processed,0);
  await ok(await s.call('tickets/'+id+'/replies',s.owner,{body:'回答',visibility:'public'}));
  await change('waiting_user');
  await s.scan();
  assert.deepEqual((await s.read(draft.id)).jobs.map(j=>j.status),['pending','canceled']);
  await change('waiting_user','device');
  await s.sql("UPDATE surf_df_jobs SET occurred='2020-01-01T00:00:00.000Z',due=1 WHERE ticket_id=? AND status='pending'",id).run();
  await s.scan();
  assert.equal((await s.read(draft.id)).jobs.find(j=>j.status==='skipped').reason,'recheck_failed');
  assert.equal(await s.count(id),1);
});

test('the committed parent chain stops A to B to A and revoked publishers cannot mutate',async t=>{
  const s = await setup(t);
  const a = (await s.read()).draft;
  const b = (await s.read()).draft;
  await s.publish(transition(a,'working','waiting_user'));
  await s.publish(transition(b,'waiting_user','working'));
  const {id} = await s.ticket();
  await ok(await s.call('tickets/'+id+'/accept',s.agent,{}));
  for (let i=0;i<3;i++) assert.equal((await s.scan()).processed,1);
  assert.equal((await s.scan()).processed,0);
  assert.equal((await s.read(a.id)).jobs[0].reason,'cycle');
  const d = (await s.read()).draft;
  await s.publish(notice(d));
  const second = await s.ticket();
  await s.sql("UPDATE users SET authz_version=authz_version+1 WHERE id='admin'").run();
  const fresh = await s.login('admin');
  await ok(await s.call(root+'/scan',fresh,{}));
  assert.equal(await s.count(second.id),0);
  assert.equal(await s.sql('SELECT reason FROM surf_df_jobs WHERE ticket_id=?',second.id).first('reason'),'authorization_or_target_changed');
});

test('Chrome: role-specific editor, isolated trial, publication and history under the shell CSP',
  {skip:!chromeAvailable},async t=>{
  const s = await setup(t);
  for (const persona of ['admin','agent','requester']) await browser(t,async({cdp,evaluate,until})=>{
    const click = async selector => {
      await until(`!!document.querySelector('${selector}')?.offsetWidth`);
      await evaluate(`document.querySelector('${selector}').click()`);
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await evaluate(`window.violations=[]; document.addEventListener('securitypolicyviolation',e=>window.violations.push(e.violatedDirective));
      location.hash='#automation${persona==='admin' ? '' : '?view=draflow'}'`);
    if (persona!=='admin') {
      await until("!!document.querySelector('#main h1')");
      assert.equal(await evaluate("!!document.querySelector('#draflow, #df-editor, a[href*=draflow]')"),false);
      return;
    }
    await click('a[href*=draflow]');
    const root = "document.querySelector('draflow-automation-editor')?.shadowRoot";
    const button = async label => {
      const element = `Array.from(${root}?.querySelectorAll('button')??[]).find(b=>b.innerText==='${label}')`;
      await until(`!!${element}?.offsetWidth`);
      await evaluate(element+'.click()');
    };
    const choose = async (path,index) => evaluate(`{
      const node=${root}.querySelector('select[data-focus="${path}"]');
      node.value='${index}';node.dispatchEvent(new Event('change'));
    }`);
    await until(root+"?.querySelector('textarea')!=null");
    await choose('/condition',1);
    await evaluate(`{
      const node=${root}.querySelector('textarea');
      node.value='Chrome テスト';node.dispatchEvent(new Event('input'));
    }`);
    await click('#df-trial');
    await button('期限まで進める');
    await until(root+`?.textContent.includes('試行完了')`);
    assert.equal(await s.sql('SELECT count(*) n FROM surf_df_drafts').first('n'),0);
    await button('閉じる');
    await button('下書きを保存');
    await until("location.hash.includes('&id=') && !!document.querySelector('#df-version')");
    await evaluate("window.confirm=()=>true");
    await button('公開する');
    await until("document.querySelector('#df-version')?.innerText.includes('公開中 v1')");
    const published = (await s.read((await s.read()).list[0].id)).published[0].definition;
    assert.equal(published.condition.id,'category-device');
    assert.equal(published.arguments.body.value,'Chrome テスト');
    await choose('/operation',1);
    await choose('/arguments/state',0);
    await choose('/arguments/state/value',0);
    await button('公開する');
    await until("document.querySelector('#df-version')?.innerText.includes('公開中 v2')");
    await click('#df-history');
    await button('下書きに復元');
    await until("document.querySelector('#df-version')?.innerText.includes('復元元 v1')");
    assert.equal(await evaluate(root+".querySelector('textarea').value"),'Chrome テスト');
    assert.deepEqual(await evaluate('window.violations'),[]);
  });
});

test('a delayed notice survives restart, remains company-local and is delivered once by the actual runner',async t=>{
  const dir = await temporary(t);
  const s = await setup(t,dir);
  const {draft,catalog} = await s.read();
  const network = catalog.events[0].rules.find(r=>r.id==='category-network');
  await s.publish({...notice(draft),condition:network,wait:{key:'record',afterMs:200,recheck:network}});
  const {id} = await s.ticket();
  assert.equal(await s.count(id),0);
  await s.close();
  const resumed = await setup(t,dir);
  const other = await site(t,'beta',{intake:true});
  assert.equal((await other.call(root+'?id='+draft.id,await other.login('admin'))).status,404);
  const run = () => promisify(execFile)(process.execPath,['local/delivery-runner.mjs','--url',resumed.origin,'--once'],
    {env:{SURF_COMPANY_ID:'alpha'}});
  await run();
  await run();
  assert.equal(await resumed.count(id),1);
  assert.equal((await resumed.read(draft.id)).jobs[0].status,'done');
});
