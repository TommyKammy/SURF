import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

const config = {intake:true,approvers:['manager']};
const message = 'For support only 89436';
async function fixture(t) {
  const s = await site(t,'alpha',config);
  const [owner,desk,peer,platform,admin] = await Promise.all(
    ['requester','agent','desk-peer','platform-agent','admin'].map(s.login));
  const create = async (title,topic='network') => (await ok(await s.call('tickets',owner,{
    intakeVersion:'1',topic,title,description:'Synthetic handover',impact:2,urgency:2,
  }))).ticket;
  return {...s,owner,desk,peer,platform,admin,create};
}
const pair = (a,b) => ({version:a.version,ticketId:b.id,relatedVersion:b.version});
const move = (ticket,groupId='platform') => ({version:ticket.version,groupId,assigneeId:null,note:message});

test('handover preserves the wait within a team and reopens unassigned on a move, with one private note per action', async t=>{
  const s = await fixture(t);
  const a = await s.create('Transfer test');
  const path = 'tickets/'+a.id;
  const read = user => s.call(path,user).then(ok);
  const sla = async () => (await ok(await s.call(path+'/sla',s.admin))).sla;
  const accepted = await ok(await s.call(path+'/accept',s.desk,{}));
  await ok(await s.call(path,s.desk,{version:accepted.ticket.version,status:'waiting_vendor',category:'network',
    impact:2,urgency:2,groupId:'helpdesk',assigneeId:'agent',tags:''},'PATCH'));
  const {ticket} = await read(s.desk);
  const before = await sla();
  assert.equal(before.paused,true);
  const options = await ok(await s.call(path+'/handover',s.desk));
  assert.deepEqual(options.agents.map(x=>x.id),['desk-peer']);
  assert.deepEqual(options.groups.map(x=>x.id).sort(),['app-cs','app-lg','platform','security']);
  assert.equal((await s.call(path+'/handover',s.owner)).status,403);
  assert.equal((await s.call(path+'/handover',s.platform)).status,404);
  for (const change of [{assigneeId:'platform-agent'},{groupId:'unknown'},{version:1},{groupId:'helpdesk'}]) {
    assert.equal((await s.call(path+'/handover',s.desk,{...move(ticket),...change})).status,409);
  }
  await ok(await s.call(path+'/handover',s.desk,{...move(ticket,'helpdesk'),assigneeId:'desk-peer',note:'Internal peer note'}));
  const peer = await read(s.peer);
  assert.equal(peer.ticket.assignee_id,'desk-peer');
  assert.equal(peer.ticket.incident_state,'waiting_vendor');
  assert.equal(peer.ticket.state_since,ticket.state_since);
  assert.equal((await sla()).paused,true);
  assert.equal(peer.replies[0].visibility,'private');
  const key=crypto.randomUUID();
  const send = () => s.call(path+'/handover',s.peer,move(peer.ticket),'POST',key).then(ok);
  assert.equal((await send()).replay,false);
  assert.equal((await send()).replay,true);
  assert.equal((await s.call(path,s.peer)).status,404);
  assert.equal((await s.call(path+'/replies',s.desk)).status,404);
  assert.equal((await s.call(path+'/handover',s.desk)).status,404);
  assert.equal((await read(s.owner)).replies.length,0);
  assert.equal((await ok(await s.call(path+'/replies',s.owner))).replies.length,0);
  const dest = await read(s.platform);
  assert.equal(dest.ticket.group_id,'platform');
  assert.equal(dest.ticket.assignee_id,null);
  assert.equal(dest.ticket.can_accept,1);
  assert.equal(dest.ticket.incident_state,'open');
  assert.equal(dest.ticket.status,'open');
  assert.equal(dest.replies.length,2);
  assert.ok(dest.replies.some(r=>r.body===message && r.visibility==='private'));
  const after = await sla();
  assert.equal(after.paused,false);
  assert.equal(after.firstResponse.completedAt,null);
  assert.equal(after.calendarRevision,before.calendarRevision);
  assert.equal(after.pendingPeriods.length,1);
  assert.ok(after.pendingPeriods[0].endedAt);
  const evidence = await s.db.prepare("SELECT detail FROM operations WHERE action='ticket.handover' AND target_id=?").bind(a.id).all();
  assert.equal(evidence.results.length,2);
  assert.ok(!JSON.stringify(evidence.results).includes(message));
  assert.equal(await s.db.prepare("SELECT count(*) FROM delivery_events WHERE aggregate_id=? AND event_type='ticket.reply.public'").bind(a.id).first('count(*)'),0);
  const next = await ok(await s.call(path+'/accept',s.platform,{}));
  assert.equal(next.ticket.incident_state,'working');
});

test('relations are symmetric, versioned, revocable by admins and readable only with both staff permissions',async t=>{
  const s = await fixture(t);
  const a = await s.create('First orchid');
  const b = await s.create('Second orchid');
  const secret = await s.create('Hidden orchid','security');
  const path = id=>'tickets/'+id+'/related';
  const read = async (ticket,user) => (await ok(await s.call('tickets/'+ticket.id,user))).ticket;
  const candidates = await ok(await s.call(path(a.id)+'?q=orchid',s.desk));
  assert.deepEqual(candidates.tickets.map(r=>r.id),[b.id]);
  assert.equal((await s.call(path(a.id),s.owner)).status,403);
  assert.equal((await s.call(path(a.id),s.desk,pair(a,secret))).status,409);
  assert.equal((await s.call(path(a.id),s.desk,pair(a,a))).status,400);
  assert.equal((await s.call(path(a.id),s.desk,{...pair(a,b),relatedVersion:2})).status,409);
  const key=crypto.randomUUID();
  const create=()=>s.call(path(a.id),s.desk,pair(a,b),'POST',key).then(ok);
  assert.equal((await create()).replay,false);
  assert.equal((await create()).replay,true);
  assert.equal((await s.call(path(b.id),s.desk,pair(b,a))).status,409);
  const edge=(await read(a,s.desk)).related[0];
  assert.equal(edge.id,b.id);
  assert.equal((await read(b,s.desk)).related[0].id,a.id);
  assert.equal((await read(a,s.owner)).related,undefined);
  assert.equal((await ok(await s.call(path(a.id)+'?q=orchid',s.desk))).tickets.length,0);
  const unlink = {...pair(a,b),linkId:edge.linkId};
  assert.equal((await s.call(path(a.id),s.desk,unlink,'DELETE')).status,403);
  await ok(await s.call(path(a.id),s.admin,unlink,'DELETE'));
  assert.deepEqual((await read(b,s.desk)).related,[]);
  await ok(await s.call(path(b.id),s.desk,pair(b,a)));
  assert.equal((await s.call(path(a.id),s.admin,unlink,'DELETE')).status,409);
  await ok(await s.call('tickets/'+b.id+'/handover',s.desk,move(b)));
  assert.deepEqual((await read(a,s.desk)).related,[]);
  assert.deepEqual((await read(b,s.platform)).related,[]);
  assert.equal((await read(a,s.admin)).related[0].id,b.id);
  assert.equal((await read(b,s.admin)).related[0].id,a.id);
  assert.equal((await read(a,s.desk)).version,a.version);
});

test('the commit gate checks current membership, destination availability, and concurrent versions',async t=>{
  const s = await fixture(t);
  const ticket = await s.create('Guard');
  const path='tickets/'+ticket.id+'/handover';
  await ok(await s.call(path,s.desk));
  await s.db.prepare("UPDATE users SET active=0 WHERE id='platform-agent'").run();
  assert.equal((await s.call(path,s.desk,move(ticket))).status,409);
  await s.db.prepare("UPDATE users SET active=0 WHERE id='desk-peer'").run();
  assert.equal((await s.call(path,s.desk,{...move(ticket,'helpdesk'),assigneeId:'desk-peer'})).status,409);
  const outcomes=await Promise.all(['app-cs','app-lg'].map(group=>s.call(path,s.desk,move(ticket,group))));
  assert.deepEqual(outcomes.map(r=>r.status).sort(),[200,409]);
  assert.equal(await s.db.prepare('SELECT count(*) FROM replies WHERE ticket_id=?').bind(ticket.id).first('count(*)'),1);
});

test('existing editor and indirect transfers also return active tickets to an unassigned open state',async t=>{
  const s = await fixture(t);
  const a = await s.create('Editor');
  const path = 'tickets/'+a.id;
  const request = {version:a.version,status:'waiting_vendor',category:'network',
    impact:2,urgency:2,groupId:'platform',assigneeId:'platform-agent',tags:''};
  assert.equal((await s.call(path,s.desk,request,'PATCH')).status,409);
  const key=crypto.randomUUID();
  const edit=()=>s.call(path,s.admin,request,'PATCH',key).then(ok);
  assert.equal((await edit()).replay,false);
  assert.equal((await edit()).replay,true);
  const {ticket} = await ok(await s.call(path,s.platform));
  assert.equal(ticket.incident_state,'open');
  assert.equal(ticket.assignee_id,null);
  await ok(await s.call(path,s.platform,{...request,version:ticket.version},'PATCH'));
  assert.equal((await ok(await s.call(path+'/sla',s.admin))).sla.paused,true);
  await s.db.prepare(`UPDATE tickets SET group_id='helpdesk',assignee_id='agent',version=version+1,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).bind(a.id).run();
  const moved=(await ok(await s.call(path,s.desk))).ticket;
  assert.equal(moved.assignee_id,null);
  assert.equal(moved.incident_state,'open');
  assert.equal(moved.status,'open');
  assert.equal((await ok(await s.call(path+'/sla',s.admin))).sla.paused,false);
});

test('Chrome clears a stale linked title and private note on refocus after another operator moves the tickets',{skip:!chromeAvailable},async t=>{
  const s=await fixture(t);
  const a=await s.create('Active record');
  const b=await s.create('Related record');
  const path='tickets/'+a.id;
  await ok(await s.call(path+'/related',s.desk,pair(a,b)));
  await ok(await s.call(path+'/replies',s.desk,{body:message,visibility:'private'}));
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('[data-action="login"][data-id="agent"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="agent"]').click()`);
    await until(`location.hash==='#home' && !!document.querySelector('#main [data-action="new-ticket"]')`);
    await evaluate(`location.hash='#ticket/${a.id}'`);
    await until("document.body.innerText.includes('89436') && document.body.innerText.includes('Related record')");
    await ok(await s.call('tickets/'+b.id+'/handover',s.admin,move(b)));
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await until("document.body.innerText.includes('89436') && !document.body.innerText.includes('Related record')");
    await ok(await s.call(path+'/handover',s.admin,move(a)));
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await until("location.hash==='#tickets' && !!document.querySelector('#filters')");
    assert.doesNotMatch(await evaluate('document.body.innerText'),/89436|Active record|Related record/);
  });
});

test('Chrome links two tickets, hands over privately, transfers and rechecks each role',{skip:!chromeAvailable},async t=>{
  const s = await fixture(t);
  const a = await s.create('Browser ticket A');
  const b = await s.create('Browser ticket B');
  const secret = await s.create('Hidden browser ticket','security');
  async function visit(id,persona,run) {
    await browser(t,async ({cdp,evaluate,until})=>{
      const click = selector=>evaluate(`document.querySelector('${selector}').click()`);
      const set = (selector,value)=>evaluate(`(()=>{
        const el=document.querySelector('${selector}');
        el.value=${JSON.stringify(value)};
        el.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      await cdp.send('Page.navigate',{url:s.origin});
      await until(`!!document.querySelector('[data-action="login"][data-id="${persona}"]')`);
      await click(`[data-action="login"][data-id="${persona}"]`);
      await until(`location.hash==='#home' && !!document.querySelector('#main [data-action="new-ticket"]')`);
      await evaluate(`location.hash='#ticket/${id}'`);
      await until("!!document.querySelector('.actionbar-state')");
      await run({click,set,evaluate,until});
    });
  }
  await visit(a.id,'agent',async ({click,set,evaluate,until})=>{
    await click('[data-action="related-ticket"]');
    await until(`!!document.querySelector('#ticket-link option[value="${b.id}"]')`);
    assert.equal(await evaluate(`!!document.querySelector('#ticket-link option[value="${secret.id}"]')`),false);
    await set('#ticket-link-search input','Browser ticket B');
    await click('#ticket-link-search button');
    await until("document.querySelector('#ticket-link select')?.options.length===2");
    await set('#ticket-link select',b.id);
    await click('#ticket-link button');
    await until(`!!document.querySelector('.details a[href="#ticket/${b.id}"]')`);
    await click('[data-action="handover-ticket"]');
    await until("!!document.querySelector('#ticket-handover')");
    await set('#ticket-handover select','agent:desk-peer');
    await set('#ticket-handover textarea','Peer only note');
    await click('#ticket-handover button');
    await until("document.querySelector('.actionbar-state')?.innerText.includes('ヘルプデスク副担当')");
    await click('[data-action="handover-ticket"]');
    await until("!!document.querySelector('#ticket-handover')");
    await set('#ticket-handover select','group:platform');
    await set('#ticket-handover textarea',message);
    await click('#ticket-handover button');
    await until("location.hash==='#tickets' && !!document.querySelector('#filters')");
    assert.doesNotMatch(await evaluate('document.body.innerText'),/Browser ticket A|Peer only note|89436/);
  });
  await visit(a.id,'platform-agent',async ({click,until,evaluate})=>{
    await until("document.body.innerText.includes('89436')");
    assert.doesNotMatch(await evaluate('document.body.innerText'),/Browser ticket B/);
    await click('[data-action="accept-ticket"]');
    await until("document.querySelector('.actionbar-state')?.innerText.includes('対応中')");
  });
  await visit(a.id,'requester',async ({evaluate})=>{
    assert.doesNotMatch(await evaluate('document.body.innerText'),/関連チケット|移管・引継ぎ|Peer only note|89436|Browser ticket B/);
  });
  await visit(b.id,'admin',async ({click,until})=>{
    await click('[data-action="unlink-ticket"]');
    await until("!!document.querySelector('#ticket-unlink')");
    await click('#ticket-unlink button');
    await until("!document.querySelector('[data-action=unlink-ticket]') && !!document.querySelector('[data-action=related-ticket]')");
  });
  assert.equal(await s.db.prepare('SELECT count(*) FROM surf_ticket_links').first('count(*)'),0);
});
