import assert from 'node:assert/strict';
import { test } from 'node:test';
import { companyOptions } from '../local/company.mjs';
import { browser,ok,site,temporary } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

// Test policy only. Operations must supply the actual company matrix.
const priorities = [[4,4,3,2],[4,3,2,2],[3,2,2,1],[2,2,1,1]];
const config = {intake:true,priorities};
const input = {title:'Portal workflow',description:'Demo',topic:'network',impact:4,urgency:3,intakeVersion:'1'};
function patch(ticket,status,extra={}) {
  return {status,version:ticket.version,category:ticket.category,groupId:ticket.group_id,assigneeId:ticket.assignee_id,
    tags:ticket.tags,impact:ticket.impact,urgency:ticket.urgency,...extra};
}

test('incident lifecycle separates waiting clocks and requester replies from staff notes',async t=>{
  const s = await site(t,'alpha',config);
  const owner = await s.login('requester');
  const agent = await s.login('agent');
  const {ticket} = await ok(await s.call('tickets',owner,input));
  const path = 'tickets/'+ticket.id;
  const read = async () => (await ok(await s.call(path,agent))).ticket;
  const sla = async () => (await ok(await s.call(path+'/sla',agent))).sla;
  const portal = async () => (await ok(await s.call('home/portal',owner))).items.find(r=>r.id===ticket.id);
  const reply = (user,visibility='public',key=crypto.randomUUID()) => s.call(path+'/replies',user,{body:'Comment',visibility},'POST',key);
  const change = async status => {
    await ok(await s.call(path,agent,patch(await read(),status),'PATCH'));
    const current = await read();
    assert.equal(current.incident_state,status);
    return current;
  };
  assert.equal(ticket.incident_state,'open');
  assert.equal((await s.call(path,owner,patch(ticket,'working'),'PATCH')).status,403);
  assert.equal((await s.call(path,agent,patch(ticket,'replied'),'PATCH')).status,409);
  assert.equal((await s.call(path,agent,patch(ticket,'pending'),'PATCH')).status,400);
  assert.equal((await s.call(path,agent,patch(ticket,'closed'),'PATCH')).status,409);
  const accepted = await ok(await s.call(path+'/accept',agent,{}));
  assert.equal(accepted.ticket.incident_state,'working');
  assert.equal((await s.call(path,agent,patch(ticket,'waiting_user'),'PATCH')).status,409);
  await ok(await reply(agent,'private'));
  assert.equal((await sla()).firstResponse.completedAt,null);
  await ok(await reply(agent));
  assert.ok((await sla()).firstResponse.completedAt);
  const waiting = await change('waiting_user');
  assert.equal((await sla()).paused,false);
  assert.equal((await portal()).waiting,true);
  assert.equal((await portal()).next.step,'answer');
  assert.equal((await change('waiting_user')).state_since,waiting.state_since);
  const list = await ok(await s.call('tickets?status=waiting_user',agent));
  assert.deepEqual(list.tickets.map(item=>item.id),[ticket.id]);
  await change('waiting_vendor');
  assert.equal((await sla()).paused,true);
  assert.equal((await portal()).next.step,'working');
  assert.deepEqual((await ok(await s.call('tickets?status=processing',owner))).tickets.map(row=>row.id),[ticket.id]);
  await ok(await reply(agent,'private'));
  assert.equal((await read()).incident_state,'waiting_vendor');
  assert.equal((await sla()).pendingPeriods.length,1);
  const key = crypto.randomUUID();
  const result = await ok(await reply(owner,'public',key));
  assert.equal(result.ticket.incident_state,'replied');
  assert.equal((await sla()).paused,false);
  assert.ok((await sla()).pendingPeriods[0].endedAt);
  await change('working');
  assert.equal((await ok(await reply(owner,'public',key))).replay,true);
  assert.equal((await read()).incident_state,'working');
  await change('waiting_vendor');
  await change('waiting_user');
  assert.equal((await sla()).paused,false);
  assert.equal((await sla()).pendingPeriods.length,2);
  await change('resolved');
  assert.ok((await sla()).resolution.completedAt);
  await ok(await reply(owner));
  assert.equal((await read()).incident_state,'replied');
  assert.equal((await sla()).resolution.completedAt,null);
  const resolved = await change('resolved');
  await ok(await s.call(path+'/resolution',owner,{version:resolved.version,action:'confirm'}));
  assert.equal((await read()).incident_state,'closed');
  assert.equal((await reply(agent)).status,409);
  assert.equal((await ok(await reply(owner))).ticket.incident_state,'replied');
  assert.equal((await sla()).resolution.completedAt,null);
});

test('all 16 combinations select the configured priority and the eight profile targets',async t=>{
  for (const invalid of [null,[],[[0]],[[1,2,3,4],...priorities.slice(1)],priorities.map(()=>[5,3,2,1])]) {
    assert.throws(()=>companyOptions({id:'alpha',intake:true,priorities:invalid}),/priorities/);
  }
  const s = await site(t,'alpha',config);
  const agent = await s.login('agent');
  const targets = [[60,240],[240,720],[480,1440],[1440,4320]];
  const options = await ok(await s.call('incident-options',agent));
  assert.deepEqual(options.priorities,priorities);
  for (let impact=1;impact<=4;impact++) for (let urgency=1;urgency<=4;urgency++) {
    const {ticket} = await ok(await s.call('tickets',agent,{...input,impact,urgency}));
    const p = priorities[impact-1][urgency-1];
    assert.deepEqual([ticket.priority,ticket.impact,ticket.urgency],[p,impact,urgency]);
    const {sla} = await ok(await s.call('tickets/'+ticket.id+'/sla',agent));
    assert.equal(sla.priority,p);
    assert.deepEqual([sla.firstResponse.targetMinutes,sla.resolution.targetMinutes],targets[p-1]);
  }
  assert.equal((await s.call('tickets',agent,{...input,urgency:5})).status,400);
});

test('old ticket and SLA snapshots survive profile changes and updates',async t=>{
  const dir = await temporary(t);
  const old = await site(t,'alpha',{},dir);
  const legacy = await ok(await old.call('tickets',await old.login('agent'),{
    title:'Existing',description:'Old',category:'device',impact:3,urgency:3,
  }));
  const oldPath = 'tickets/'+legacy.ticket.id;
  const before = (await ok(await old.call(oldPath+'/sla',await old.login('agent')))).sla;
  await old.close();
  const s = await site(t,'alpha',config,dir);
  const person = await s.login('agent');
  const {ticket} = await ok(await s.call('tickets',person,input));
  const path = 'tickets/'+ticket.id;
  const {sla} = await ok(await s.call(path+'/sla',person));
  await s.close();
  const next = await site(t,'alpha',{intake:true},dir);
  const agent = await next.login('agent');
  const previous = (await ok(await next.call(oldPath+'/sla',agent))).sla;
  assert.equal(previous.firstResponse.dueAt,before.firstResponse.dueAt);
  assert.equal(previous.resolution.dueAt,before.resolution.dueAt);
  assert.equal((await next.call(oldPath,agent,patch(legacy.ticket,'waiting_user'),'PATCH')).status,400);
  assert.equal((await next.call('tickets',agent,input)).status,400);
  await ok(await next.call(path,agent,patch(ticket,'working',{impact:1,urgency:1}),'PATCH'));
  const updated = (await ok(await next.call(path,agent))).ticket;
  assert.equal(updated.priority,4);
  assert.deepEqual(updated.priorities,priorities);
  const snapshot = (await ok(await next.call(path+'/sla',agent))).sla;
  assert.equal(snapshot.priority,1);
  assert.equal(snapshot.resolution.dueAt,sla.resolution.dueAt);
});

test('approval stays on the service request and does not start an incident clock',async t=>{
  const s = await site(t,'alpha',config);
  const owner = await s.login('requester');
  const manager = await s.login('manager');
  const {targetId} = await ok(await s.call('requests',owner,{itemId:'pc-loan',revision:1,answers:{
    model:'Windows ノート',startDate:'2027-01-12',pickup:'東京本社',reason:'Demo',
  }}));
  const step = async () => (await ok(await s.call('home/portal',owner))).items.find(row=>row.id===targetId).next.step;
  assert.equal(await step(),'manager');
  const {request} = await ok(await s.call('requests/'+targetId,manager));
  await ok(await s.call('requests/'+targetId+'/decision',manager,{version:request.version,decision:'approve',reason:''}));
  assert.equal(await step(),'owner');
  assert.equal(await s.db.prepare('SELECT ticket_id FROM catalog_requests WHERE id=?').bind(targetId).first('ticket_id'),null);
});

test('a company holiday and weekend move both deadlines and overdue scans do not repeat alerts',async t=>{
  const s = await site(t,'alpha',config);
  const admin = await s.login('admin');
  const {settings} = await ok(await s.call('sla/settings',admin));
  await ok(await s.call('sla/settings',admin,{version:settings.version,holidays:['2025-12-08']},'PATCH'));
  const {ticket} = await ok(await s.call('tickets',await s.login('requester'),input));
  const path = 'tickets/'+ticket.id+'/sla';
  const jst = date => new Date('2025-12-'+date+':00+09:00').toISOString();
  await s.db.prepare('UPDATE tickets SET created_at=? WHERE id=?').bind(jst('05T17:00'),ticket.id).run();
  const {sla} = await ok(await s.call(path,admin));
  assert.deepEqual([sla.firstResponse.dueAt,sla.resolution.dueAt],[jst('09T09:30'),jst('09T12:30')]);
  const scan = async () => (await ok(await s.call(path+'/alerts/scan',admin,{}))).alerts;
  assert.equal((await scan()).filter(alert=>alert.kind==='overdue').length,2);
  assert.deepEqual(await scan(),[]);
});

test('Chrome shows the right status and clock to each role', {skip:!chromeAvailable},async t=>{
  const s = await site(t,'alpha',config);
  const owner = await s.login('requester');
  const {ticket} = await ok(await s.call('tickets',owner,input));
  const path = 'tickets/'+ticket.id;
  async function visit(persona,run) {
    await browser(t,async ({cdp,evaluate,until})=>{
      const click = selector => evaluate(`document.querySelector('${selector}').click()`);
      await cdp.send('Page.navigate',{url:s.origin});
      await until(`!!document.querySelector('[data-action="login"][data-id="${persona}"]')`);
      await click(`[data-action="login"][data-id="${persona}"]`);
      await until(`location.hash==='#home' && !!document.querySelector('#main [data-action="new-ticket"]')`);
      if (persona==='requester') {
        await click('#main [data-action="new-ticket"]');
        await until("!!document.querySelector('#create-ticket [name=impact]')");
        assert.equal(await evaluate("document.querySelector('#create-ticket [name=impact]').options.length"),4);
        await click('#create-ticket [data-action="close"]');
      }
      await evaluate(`location.hash='#ticket/${ticket.id}'`);
      const current = `.actionbar-state [data-incident-state], .actionbar-state [data-ticket-status][aria-current="true"]`;
      await until(`!!document.querySelector('${current}')`);
      const stateIs = label => until(`document.querySelector('${current}')?.innerText.includes('${label}')`);
      await run({click,evaluate,until,stateIs});
    });
  }
  await visit('agent',async ({click,evaluate,until,stateIs})=>{
    await stateIs('オープン');
    await click('[data-action="accept-ticket"]');
    await stateIs('対応中');
    for (const [state,label] of [['waiting_user','ユーザー確認中'],['waiting_vendor','ベンダー確認中']]) {
      await click('[data-action="manage-ticket"]');
      await until("!!document.querySelector('#dialog[open] #manage-ticket')");
      assert.equal(await evaluate("document.querySelector('#manage-ticket [name=impact]').value"),'4');
      await evaluate(`document.querySelector('#manage-ticket [name=status]').value='${state}'`);
      await click('#manage-ticket button.primary');
      await stateIs(label);
      await until(`!!document.querySelector('[data-ticket-deadlines] [data-due="${state==='waiting_user'?'running':'paused'}"]')`);
    }
  });
  await visit('requester',async ({stateIs,evaluate})=>{
    await stateIs('ヘルプデスク対応中');
    assert.doesNotMatch(await evaluate("document.querySelector('.actionbar-state').innerText"),/ベンダー/);
    assert.equal(await evaluate("!!document.querySelector('[data-action=manage-ticket]')"),false);
  });
  const agent = await s.login('agent');
  const current = (await ok(await s.call(path,agent))).ticket;
  await ok(await s.call(path,agent,patch(current,'waiting_user'),'PATCH'));
  await visit('requester',async ({stateIs})=>stateIs('あなたの返信待ちです'));
});
