import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

async function setup(t) {
  const s=await site(t,'alpha',{intake:true});
  const [owner,agent]=await Promise.all(['requester','agent'].map(s.login));
  const sql=(query,...args)=>s.db.prepare(query).bind(...args);
  const home=(page=1)=>s.call('home/portal?page='+page,owner).then(ok);
  const inbox=(query='',cookie=agent)=>s.call('inbox?'+query,cookie).then(ok);
  return {...s,owner,agent,sql,home,inbox};
}

const key=n=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const array=n=>JSON.stringify(Array(n).fill(0));
async function tickets(s,count,start=0,waiting=0) {
  const now=new Date().toISOString();
  await s.sql(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,
      group_id,assignee_id,created_at,updated_at)
    SELECT printf('11111111-1111-4111-8111-%012d',key+?),'requester','QueueCase '||(key+?),'Synthetic','other',2,2,
      CASE WHEN key<? THEN 'pending' ELSE 'open' END,'helpdesk','agent',?,? FROM json_each(?)`,
    start,start,waiting,now,now,array(count)).run();
}

async function requests(s,count,runtime) {
  await s.sql(`INSERT INTO catalog_requests(id,item_id,catalog_revision,requester_id,manager_id,owner_id,
      state,route_json,workflow_state,step_index,created_at,updated_at)
    SELECT printf(? || '-1111-4111-8111-%012d',j.key),v.item_id,v.revision,'requester','manager','service-owner',
      CASE WHEN j.key=0 THEN 'returned' ELSE 'manager' END,?,
      CASE WHEN ? THEN CASE WHEN j.key=0 THEN 'returned' ELSE 'step-0' END END,0,
      '2025-01-01T00:00:00.000Z',printf('2025-01-01T00:00:00.%03dZ',j.key)
    FROM (SELECT item_id,revision FROM catalog_revisions LIMIT 1) v,json_each(?) j`,
    runtime?'33333333':'22222222',runtime?JSON.stringify({steps:[{title:'Review',approver_id:'manager'}]}):null,
    Number(runtime),array(count)).run();
}

test('portal counts all waiting tickets and returned requests, excludes vendor waits and pages ties exactly once',async t=>{
  const s=await setup(t);
  const before=await s.home();
  await tickets(s,36,0,11);
  await s.sql("INSERT INTO surf_incidents(ticket_id,state,since) SELECT id,'waiting_vendor',updated_at FROM tickets WHERE id=?",key(10)).run();
  await s.sql("INSERT INTO surf_incidents(ticket_id,state,since) SELECT id,'waiting_user',updated_at FROM tickets WHERE id=?",key(0)).run();
  await s.sql("UPDATE tickets SET requester_id='agent' WHERE id=?",key(9)).run();
  await requests(s,1,false);
  await requests(s,1,true);
  const first=await s.home();
  assert.equal(first.waiting,before.waiting+11);
  assert.equal(first.total,before.total+37);
  assert.equal(first.items.length,8);
  const all=[...first.items];
  for(let page=2;page<=first.pages;page++) {
    const data=await s.home(page);
    assert.equal(data.waiting,first.waiting);
    assert.equal(data.page,page);
    all.push(...data.items);
  }
  assert.equal(new Set(all.map(i=>i.id)).size,first.total);
  assert.equal(all.length,first.total);
  assert.ok(all.every((item,index)=>item.waiting===(index<first.waiting)));
  assert.equal(all.filter(i=>i.next.step==='returned').length,2);
  assert.equal(all.find(i=>i.id===key(0)).next.step,'answer');
  assert.equal(all.find(i=>i.id===key(10)).waiting,false);
  assert.ok(!all.some(i=>i.id===key(9)));
  assert.equal((await s.home(999)).page,first.pages);
  assert.equal((await s.call('home/portal?page=0',s.owner)).status,400);
});

test('inbox filters and counts before pagination at 199, 200, 201 and across SLA batches, then rechecks membership',async t=>{
  const s=await setup(t);
  const filter='type=ticket&q=QueueCase&limit=200';
  const base=(await s.inbox()).counts;
  let size=0;
  for(const n of [199,200,201,1001]) {
    await tickets(s,n-size,size);
    size=n;
    const data=await s.inbox(filter);
    assert.equal(data.counts.total,base.total+n);
    assert.equal(data.counts.unread,base.unread+n);
    assert.equal(data.counts.due,base.due+n);
    assert.equal(data.matched,n);
    assert.equal(data.truncated,n>200);
    assert.equal(data.items.length,Math.min(n,200));
  }
  const ids=new Set();
  for(let page=1;page<=6;page++) {
    const data=await s.inbox(filter+'&filter=due&page='+page);
    assert.equal(data.matched,size);
    assert.equal(data.page,page);
    for(const item of data.items) ids.add(item.targetId);
  }
  assert.equal(ids.size,size);
  const search='type=ticket&q=QueueCase%200';
  const {items:[old],matched}=await s.inbox(search);
  assert.equal(matched,1);
  assert.equal(old.targetId,key(0));
  assert.ok(old.dueAt);
  assert.equal((await s.inbox('q='+old.number)).items[0].targetId,old.targetId);
  await ok(await s.call('inbox/read',s.agent,{targetType:'ticket',targetId:old.targetId,targetVersion:old.version}));
  assert.equal((await s.inbox(filter+'&filter=unread')).matched,size-1);
  assert.equal((await s.inbox(filter+'&page=6')).items.at(-1).targetId,old.targetId);
  assert.equal((await s.inbox(filter,s.owner)).matched,0);
  assert.equal((await s.call('inbox?page=1.5',s.agent)).status,400);
  await s.sql("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  const hidden=await s.inbox(filter+'&page=6');
  assert.equal(hidden.matched,0);
  assert.equal(hidden.counts.total,0);
  assert.equal(hidden.items.length,0);
  assert.equal((await s.call('inbox/read',s.agent,{targetType:'ticket',targetId:old.targetId})).status,404);
});

test('both catalog routes include older requests beyond 201 in inbox search and portal waiting totals',async t=>{
  const s=await setup(t);
  const before=await s.home();
  const base=await s.inbox('type=catalog_request',s.owner);
  for(const runtime of [false,true]) await requests(s,202,runtime);
  for(const prefix of ['22222222','33333333']) {
    const id=prefix+'-1111-4111-8111-000000000000';
    const data=await s.inbox('type=catalog_request&filter=action&q='+id,s.owner);
    assert.equal(data.matched,1);
    assert.equal(data.items[0].targetId,id);
    assert.equal(data.counts.total,base.counts.total+404);
  }
  const home=await s.home();
  assert.equal(home.waiting,before.waiting+2);
  assert.equal(home.total,before.total+404);
  assert.equal(home.items.filter(i=>i.next.step==='returned').length,2);
});

test('inbox change plans remain searchable after 201 earlier scheduled changes',async t=>{
  const s=await setup(t);
  const now=new Date().toISOString();
  await s.sql(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,correlation_id,occurred_at,detail)
    SELECT printf('evt-%d',key),'agent',printf('op-%d',key),'change.create',printf('44444444-1111-4111-8111-%012d',key),
      ?,printf('trace-%d',key),?,'{}' FROM json_each(?)`,'a'.repeat(64),now,array(202)).run();
  await s.sql(`INSERT INTO changes(id,ticket_id,owner_id,approver_id,reviewer_id,created_by,created_event_id,
    title,purpose,impact,risk,implementation_plan,test_plan,backout_plan,planned_start,planned_end,snapshot_hash,created_at,updated_at)
    SELECT target_id,'c0000000-0000-4000-8000-000000000001','agent','admin','platform-agent','agent',event_id,
      'PlanCase '||event_id,'purpose','impact','low','do','test','undo',
      CASE WHEN event_id='evt-0' THEN '2030-01-02T00:00:00.000Z' ELSE '2030-01-01T00:00:00.000Z' END,
      '2030-01-03T00:00:00.000Z',?,?,? FROM operations WHERE event_id LIKE 'evt-%'`,'a'.repeat(64),now,now).run();
  assert.equal((await s.inbox('type=change&q=PlanCase')).matched,202);
  assert.equal((await s.inbox('type=change&q=PlanCase%20evt-0')).matched,1);
  assert.equal((await s.inbox('type=change&q=PlanCase',s.owner)).matched,0);
});

async function screen(t,s,persona,width,run) {
  await browser(t,async({cdp,evaluate,until,go,rerender})=>{
    const click=async selector=>{
      const node=`document.querySelector('${selector}')`;
      await until('!!'+node+'?.offsetWidth');
      await evaluate(node+'.click()');
    };
    await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:900,mobile:false,deviceScaleFactor:1});
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await run({click,evaluate,until,go,rerender});
  });
}

test('Chrome: requester can reach and answer a waiting ticket on page two at mobile width',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await tickets(s,36,0,10);
  await screen(t,s,'requester',375,async({click,evaluate,until,rerender})=>{
    await rerender(() => click('.portal-grid a[href="#home?page=2"]'));
    const answer='[data-action=portal-answer][data-id="'+key(0)+'"]';
    await until(`!!document.querySelector('${answer}')`);
    assert.ok(await evaluate("document.querySelector('#main').scrollWidth<=document.querySelector('#main').clientWidth+1"));
    await click(answer);
    await until("!!document.querySelector('#portal-answer textarea')");
    await evaluate("document.querySelector('#portal-answer textarea').value='Second page'; document.querySelector('#portal-answer').requestSubmit()");
    await until(`!document.querySelector('${answer}') && !!document.querySelector('.portal-grid a[href="#home?page=1"]')`);
    await rerender(() => click('[data-action=my-requests]'));
    await until("location.hash==='#home?page=1' && !document.querySelector('.portal-grid a[href=\"#home?page=1\"]')");
    assert.equal(await s.sql('SELECT count(*) n FROM replies WHERE ticket_id=? AND body=?',key(0),'Second page').first('n'),1);
  });
});

test('Chrome: agent can page filtered inbox results and search for the older item',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await tickets(s,202);
  await screen(t,s,'agent',1366,async({click,evaluate,until,go,rerender})=>{
    await go('#inbox?filter=unread&q=QueueCase');
    await until("document.querySelectorAll('.approval-list [data-open]').length===100");
    await rerender(() => click('.ticket-pagination a[href$="page=2"]'));
    await until("!!document.querySelector('.ticket-pagination a[href$=\"page=3\"]')");
    await rerender(() => click('.ticket-pagination a[href$="page=3"]'));
    await until("document.querySelectorAll('.approval-list [data-open]').length===2");
    assert.equal(await evaluate('location.hash'),'#inbox?filter=unread&q=QueueCase&page=3');
    await rerender(() => evaluate("document.querySelector('#filters [name=q]').value='QueueCase 0'; document.querySelector('#filters').requestSubmit()"));
    await until("document.querySelectorAll('.approval-list [data-open]').length===1");
    assert.equal(await evaluate("document.querySelector('.approval-list [data-open]').dataset.open"),'ticket:'+key(0));
    assert.match(await evaluate("document.querySelector('#main').innerText"),/該当件数 1/);
    await click('.approval-list [data-open]');
    await click('[data-action=inbox-read]');
    await until("!location.hash.includes('id=') && document.querySelector('#main')?.innerText.includes('該当件数 0')");
    assert.ok(!await evaluate("document.body.innerText.includes('対象を表示できません')"));
  });
});
