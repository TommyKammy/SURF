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

test('a remaining revision can be restored after an older one was deleted',async t=>{
  const s = await setup(t);
  const {draft} = await s.read();
  const {id} = draft;
  for (const [version,body] of ['一つ目','二つ目','三つ目'].entries()) {
    await s.publish(notice(version ? (await s.read(id)).draft : draft,body),version);
  }
  await s.db.batch([
    s.sql("INSERT INTO retention_expired(table_name,row_key) SELECT 'surf_df_publications',CAST(rowid AS TEXT) FROM surf_df_publications WHERE id=? AND revision=1",id),
    s.sql('DELETE FROM surf_df_publications WHERE id=? AND revision=1',id),
    s.sql('DELETE FROM retention_expired'),
  ]);
  assert.equal((await s.send('restore',{id,version:3,from:1})).status,409);
  await ok(await s.send('restore',{id,version:3,from:2}));
  const restored = await s.read(id);
  assert.equal(restored.restoredFrom,2);
  assert.equal(restored.draft.revision,4);
  assert.equal(restored.draft.arguments.body.value,'二つ目');
  await s.publish(restored.draft,4);
  assert.deepEqual((await s.read(id)).published.map(p=>p.definition.revision),[2,3,4]);
});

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
  for (const persona of ['admin','agent','requester']) await browser(t,async({cdp,evaluate,until,go,rerender})=>{
    const click = async selector => {
      await until(`!!document.querySelector('${selector}')?.offsetWidth`);
      await evaluate(`document.querySelector('${selector}').click()`);
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await evaluate(`window.violations=[]; document.addEventListener('securitypolicyviolation',e=>window.violations.push(e.violatedDirective));`);
    await go(`#automation${persona==='admin' ? '' : '?view=draflow'}`);
    if (persona!=='admin') {
      await until("!!document.querySelector('#main h1')");
      assert.equal(await evaluate("!!document.querySelector('#draflow, #df-editor, a[href*=draflow]')"),false);
      return;
    }
    await rerender(() => click('a[href*=draflow]'));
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
    assert.match(await evaluate("document.querySelector('#main').innerText"),/公開案内を状態変更より先に処理.*公開した順/);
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
    await rerender(() => button('下書きを保存'));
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

test('failed notice stays pending without blocking a schedule, then succeeds once before transition',async t=>{
  const s = await setup(t);
  await s.publish(transition((await s.read()).draft,'open','working'));
  await s.publish(notice((await s.read()).draft,'receipt'));
  const {id} = await s.ticket();
  const {targetId} = await ok(await s.call('schedules',s.admin,{
    name:'Independent check',kind:'recurring',title:'Daily task',description:'Prepare report.',
    category:'software',ticketKind:'request',impact:3,urgency:2,groupId:'helpdesk',assigneeId:'agent',
    frequency:'daily',every:1,time:'00:00',startsOn:new Date(Date.now()-10*86400000).toISOString().slice(0,10),skipIfOpen:true,
  }));
  await s.sql('UPDATE ticket_schedules SET next_run_at=? WHERE id=?',
    new Date(Date.now()-86400000).toISOString(),targetId).run();
  const runs = () => s.sql('SELECT count(*) n FROM ticket_schedule_runs WHERE schedule_id=?',targetId).first('n');
  const run = () => promisify(execFile)(process.execPath,['local/delivery-runner.mjs','--url',s.origin,'--once'],
    {env:{SURF_COMPANY_ID:s.id}});
  await s.sql(`CREATE TRIGGER fail_notice BEFORE INSERT ON replies WHEN NEW.body='receipt'
    BEGIN SELECT RAISE(ABORT,'test failure'); END`).run();
  for (let attempt=0;attempt<2;attempt++) {
    await assert.rejects(run(),error=>{
      assert.equal(error.code,1);
      assert.match(error.stderr,/draflow\/scan: 500 INTERNAL_ERROR/);
      return true;
    });
    assert.equal(await runs(),1);
    assert.equal(await s.count(id),0);
    assert.equal(await s.sql("SELECT count(*) n FROM surf_df_jobs WHERE ticket_id=? AND status='pending'",id).first('n'),2);
  }
  await s.sql('DROP TRIGGER fail_notice').run();
  await run();
  await run();
  await run();
  assert.equal(await runs(),1);
  assert.equal(await s.count(id),1);
  assert.equal(await s.sql('SELECT state FROM surf_incidents WHERE ticket_id=?',id).first('state'),'working');
  assert.equal(await s.sql("SELECT count(*) n FROM operations WHERE action='draflow.run' AND target_id=?",id).first('n'),2);
});

test('same deadline uses notice before transition, then publication order, independent of job IDs',async t=>{
  const s = await setup(t);
  const change = (await s.read()).draft;
  await s.publish(transition(change,'open','working'));
  const first = (await s.read()).draft;
  await s.publish(notice(first,'first'));
  await s.publish(notice((await s.read()).draft,'second'));
  for (const reverse of [false,true]) {
    const {id} = await s.ticket();
    const order = reverse ? [change.id,first.id] : [first.id,change.id];
    await s.sql(`UPDATE surf_df_jobs SET id=? || CASE automation WHEN ? THEN '1' WHEN ? THEN '3' ELSE '2' END
      WHERE ticket_id=?`,(reverse ? 'a':'b').repeat(31),...order,id).run();
    const replies = async () => (await s.sql('SELECT body FROM replies WHERE ticket_id=? ORDER BY rowid',id).all()).results.map(r=>r.body);
    assert.equal((await s.scan()).processed,1);
    assert.deepEqual(await replies(),['first']);
    await Promise.all([s.scan(),s.scan()]);
    await s.scan();
    assert.deepEqual(await replies(),['first','second']);
    assert.equal(await s.sql('SELECT state FROM surf_incidents WHERE ticket_id=?',id).first('state'),'working');
    assert.equal((await s.scan()).candidates,0);
  }
});

test('a requester reply or revoked publication between scans prevents a queued transition',async t=>{
  const s = await setup(t);
  const change = (await s.read()).draft;
  await s.publish(transition(change,'open','working'));
  await s.publish(notice((await s.read()).draft));
  for (const reply of [true,false]) {
    const {id} = await s.ticket();
    await s.scan();
    assert.equal(await s.count(id),1);
    if (reply) await ok(await s.call('tickets/'+id+'/replies',s.owner,{body:'回答',visibility:'public'}));
    else await s.sql("UPDATE users SET authz_version=authz_version+1 WHERE id='admin'").run();
    await ok(await s.call(root+'/scan',await s.login('admin'),{}));
    assert.equal(await s.sql('SELECT state FROM surf_incidents WHERE ticket_id=?',id).first('state'),reply?'replied':'open');
    assert.equal(await s.sql('SELECT reason FROM surf_df_jobs WHERE ticket_id=? AND automation=?',id,change.id).first('reason'),
      reply?'entry_changed':'authorization_or_target_changed');
  }
});

test('a failed write on one ticket does not block another ticket in the same scan',async t=>{
  const s = await setup(t);
  await s.publish(notice((await s.read()).draft));
  const {id} = await s.ticket();
  const other = await s.ticket();
  await s.sql('UPDATE surf_df_jobs SET due=1 WHERE ticket_id=?',id).run();
  await s.sql(`CREATE TRIGGER fail_one BEFORE INSERT ON replies WHEN NEW.ticket_id=(
    SELECT ticket_id FROM surf_df_jobs WHERE due=1)
    BEGIN SELECT RAISE(ABORT,'one failure'); END`).run();
  assert.equal((await s.send('scan')).status,500);
  assert.equal(await s.count(id),0);
  assert.equal(await s.count(other.id),1);
  await s.sql('DROP TRIGGER fail_one').run();
  assert.equal((await s.scan()).processed,1);
  assert.equal(await s.count(id),1);
  assert.equal(await s.count(other.id),1);
});

test('an earlier transition still precedes a delayed notice when both deadlines have passed',async t=>{
  const s = await setup(t);
  const later = (await s.read()).draft;
  await s.publish({...notice(later),wait:{key:'record',afterMs:1000}});
  await s.publish(transition((await s.read()).draft,'open','working'));
  const {id} = await s.ticket();
  // Move the entry into the past, preserving both relative deadlines.
  await s.sql(`UPDATE surf_df_jobs SET occurred='2020-01-01T00:00:00.000Z',
    due=1577836800000+CASE WHEN automation=? THEN 1000 ELSE 0 END WHERE ticket_id=?`,later.id,id).run();
  await s.scan();
  assert.equal(await s.sql('SELECT state FROM surf_incidents WHERE ticket_id=?',id).first('state'),'working');
  await s.scan();
  assert.equal(await s.count(id),0);
  assert.equal((await s.read(later.id)).jobs[0].reason,'entry_changed');
});

test('Draflow notices retain the publisher without earning SLA or monthly credit for a human reply',async t=>{
  const s=await setup(t);
  const body='受付を記録しました。';
  await s.publish(notice((await s.read()).draft,body));
  const {id,created_at}=await s.ticket();
  const path='tickets/'+id;
  const month=new Date(Date.parse(created_at)+9*3600000).toISOString().slice(0,7);
  const figures=async()=> (await ok(await s.call('reports/monthly?month='+month,s.admin))).report.firstResponse;
  const first=()=>s.sql('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?',id).first('first_response_at');
  const publisher=await s.sql("SELECT name FROM users WHERE id='admin'").first('name');
  const before=await figures();
  await s.scan();
  for(const user of [s.owner,s.agent]){
    const {replies}=await ok(await s.call(path,user));
    assert.deepEqual(replies.map(r=>[r.author,r.auto_reply,r.auto_reply_source,r.body]),[[publisher,true,'draflow',body]]);
  }
  await ok(await s.call(path+'/replies',s.admin,{body,visibility:'private'}));
  assert.equal(await first(),null);
  assert.deepEqual(await figures(),before);
  // The publisher can still answer manually, even with identical wording.
  await ok(await s.call(path+'/replies',s.admin,{body,visibility:'public'}));
  const {replies}=await ok(await s.call(path,s.owner));
  const human=replies.filter(r=>!r.auto_reply);
  assert.equal(human.length,1);
  assert.equal(await first(),human[0].created_at);
  const events=await s.sql("SELECT detail FROM ticket_sla_events WHERE ticket_id=? AND kind='first_response'",id).all();
  assert.deepEqual(events.results.map(e=>JSON.parse(e.detail).replyId),[human[0].id]);
  assert.equal((await figures()).met,before.met+1);
});

test('Chrome: requester and staff see the publisher and automated notice in both conversation views',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await s.publish(notice((await s.read()).draft));
  const {id}=await s.ticket();
  await s.scan();
  const publisher=await s.sql("SELECT name FROM users WHERE id='admin'").first('name');
  for(const persona of ['requester','agent']) await browser(t,async({cdp,evaluate,until,go})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    const login='[data-action=login][data-id='+persona+']';
    await until(`!!document.querySelector('${login}')`);
    await evaluate(`document.querySelector('${login}').click()`);
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await go(`#tickets?id=${id}`);
    await until("!!document.querySelector('[data-auto-reply]')");
    assert.equal(await evaluate("document.querySelector('[data-auto-reply]').innerText"),'自動案内');
    const history=await evaluate("document.querySelector('[data-conversation-history]').innerText");
    assert.ok(history.includes(publisher));
    assert.doesNotMatch(history,/以降は自動返信を行いません/);
    await evaluate("document.querySelector('[data-action=ticket-timeline-toggle]').click()");
    const timeline="document.querySelector('[data-ticket-conversation-timeline] [data-timemachinekit-mount]')?.shadowRoot.textContent";
    await until(timeline+"?.includes('自動案内')");
    assert.ok((await evaluate(timeline)).includes(publisher));
  });
});

test('an automated follow-up does not replace the staff question on the requester home',async t=>{
  const s=await setup(t);
  await s.publish({...notice((await s.read()).draft,'Automatic reminder'),event:'waiting_user'});
  const {id}=await s.ticket();
  const path='tickets/'+id;
  const body='Which device?';
  const {ticket:a}=await ok(await s.call(path+'/replies',s.agent,{body,visibility:'public'}));
  await ok(await s.call(path,s.agent,{version:a.version,status:'waiting_user',category:a.category,
    groupId:a.group_id,assigneeId:a.assignee_id,tags:a.tags,impact:a.impact,urgency:a.urgency},'PATCH'));
  await s.scan();
  assert.equal(await s.count(id),2);
  const home=await ok(await s.call('home/portal',s.owner));
  const agent=await s.sql("SELECT name FROM users WHERE id='agent'").first('name');
  assert.deepEqual(home.items.find(x=>x.id===id).next,{step:'answer',from:agent,question:body});
});

for(const blocked of [49,50,51]) test('an independent ticket progresses past '+blocked+' failed notices across restart',async t=>{
  const dir=await temporary(t);
  const s=await setup(t,dir);
  await s.publish(notice((await s.read()).draft,'Receipt'));
  for(let i=0;i<blocked;i++) await s.ticket();
  const {id}=await ok(await s.call('tickets',s.owner,{...input,title:'Healthy'})).then(r=>r.ticket);
  await s.sql(`CREATE TRIGGER block_some BEFORE INSERT ON replies WHEN
    EXISTS(SELECT 1 FROM tickets WHERE id=NEW.ticket_id AND title='Automation')
    BEGIN SELECT RAISE(ABORT,'temporary failure'); END`).run();
  const deadlines=async app=>(await app.sql('SELECT id,due FROM surf_df_jobs ORDER BY id').all()).results;
  const before=await deadlines(s);
  assert.equal(before.length,blocked+1);
  assert.equal((await s.send('scan')).status,500);
  assert.equal(await s.count(id),blocked<50?1:0);
  await s.close();
  const next=await setup(t,dir);
  assert.equal((await next.send('scan')).status,500);
  assert.equal(await next.count(id),1);
  assert.deepEqual(await deadlines(next),before);
  assert.equal(await next.sql("SELECT count(*) n FROM surf_df_jobs WHERE status='pending'").first('n'),blocked);
  await next.sql('DROP TRIGGER block_some').run();
  await Promise.all([next.scan(),next.scan()]);
  await next.scan();
  assert.equal(await next.sql("SELECT count(*) n FROM surf_df_jobs WHERE status='pending'").first('n'),0);
  const totals=await next.sql("SELECT count(*) n,count(DISTINCT ticket_id) tickets FROM replies WHERE body='Receipt'").first();
  assert.deepEqual(totals,{n:blocked+1,tickets:blocked+1});
});

test('ticket-based knowledge drafts distinguish the publisher’s notice from an identical manual answer',async t=>{
  const s=await setup(t);
  await s.publish(notice((await s.read()).draft,'Same text'));
  const {id}=await s.ticket();
  const path='tickets/'+id;
  await s.scan();
  await ok(await s.call(path+'/accept',s.agent,{}));
  await ok(await s.call(path+'/replies',s.admin,{body:'Same text',visibility:'public'}));
  await ok(await s.call(path+'/replies',s.agent,{body:'Staff only',visibility:'private'}));
  const a=(await ok(await s.call(path,s.agent))).ticket;
  await ok(await s.call(path,s.agent,{version:a.version,status:'resolved',category:a.category,groupId:a.group_id,
    assigneeId:a.assignee_id,impact:a.impact,urgency:a.urgency,tags:''},'PATCH'));
  const {draft}=await ok(await s.call(path+'/article-draft',s.agent,{}));
  const name=await s.sql("SELECT name FROM users WHERE id='admin'").first('name');
  assert.ok(draft.body.includes(name+'（自動案内・Draflow）: Same text'));
  assert.ok(draft.body.includes(name+': Same text'));
  assert.doesNotMatch(draft.body,/Staff only/);
});
