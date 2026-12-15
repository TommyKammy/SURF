import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browser,ok,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fixture,processDeliveryMessages,fanoutDeliveryEvents} from './incident-delivery-helpers.mjs';

function nine(iso,offset=1) {
  const day=new Date(Date.parse(iso)+9*3600000+offset*86400000).toISOString().slice(0,10);
  return day+'T00:00:00.000Z';
}

test('one immediate public notice per enabled channel and one follow-up per ticket per JST day',async t=>{
  const s=await fixture(t);
  const key=crypto.randomUUID();
  const first=await s.reply(s.owner,'public',key);
  assert.equal(first.ticket.incident_state,'replied');
  assert.equal((await s.reply(s.owner,'public',key)).replay,true);
  await s.reply(s.agent,'private');
  await s.drain();
  assert.deepEqual((await s.notices(false)).map(m=>[m.channel,m.recipient_user_id,m.status]),
    [['email','agent','delivered'],['slack','agent','delivered']]);
  const time=first.ticket.state_since;
  const due=nine(time);
  assert.equal((await s.tick(nine(time,0))).operationId,null);
  assert.equal((await s.tick(new Date(Date.parse(due)-1).toISOString())).operationId,null);
  const before=await s.read();
  const runs=await Promise.all([s.tick(due),s.tick(due)]);
  const operation=runs.find(row=>row.operationId).operationId;
  assert.equal((await s.tick(due,operation)).replay,true);
  assert.equal((await s.tick(due)).operationId,null);
  const [notice,...extra]=await s.notices();
  assert.equal(extra.length,0);
  assert.equal(notice.channel,'email');
  assert.equal(notice.address,'agent@alpha.example.test');
  assert.match(notice.subject,/リマインド.*Portal follow up/);
  assert.match(notice.sent,/ステータス.*変更/);
  assert.ok(notice.sent.includes('#tickets?id='+s.id));
  assert.doesNotMatch(notice.sent,/Test reply/);
  assert.equal(JSON.parse(notice.payload).replyId,JSON.parse((await s.notices(false))[0].payload).replyId);
  assert.equal((await s.read()).version,before.version);
  assert.equal((await s.read()).state_since,time);
  await s.tick(nine(time,2));
  assert.equal((await s.notices()).length,2);
  await s.reply(s.agent);
  await s.tick(nine(time,3));
  assert.equal((await s.notices()).length,2);
});

test('restart keeps the daily key, transfers follow the current assignee and old groups lose visibility',async t=>{
  const persist=await temporary(t);
  const first=await fixture(t,{persist});
  const {ticket}=await first.reply();
  await first.drain();
  const now=nine(ticket.state_since);
  await first.tick(now);
  await first.close();
  const s=await fixture(t,{persist,ticketId:first.id});
  assert.equal((await s.tick(now)).operationId,null);
  assert.equal((await s.notices()).length,1);
  const handover=async (groupId,assigneeId)=>{
    await ok(await s.call(s.path+'/handover',s.admin,{version:(await s.read()).version,groupId,assigneeId}));
  };
  await handover('helpdesk','desk-peer');
  await s.tick(nine(ticket.state_since,4));
  const notices=await s.notices();
  assert.deepEqual(notices.map(m=>m.recipient_user_id),['agent','desk-peer']);
  assert.equal((await s.call('deliveries/'+notices[0].id,s.owner)).status,404);
  assert.equal((await s.call('deliveries/'+notices[0].id,s.agent)).status,200);
  await handover('platform',null);
  assert.equal((await s.call('deliveries/'+notices[0].id,s.agent)).status,404);
  await s.tick(nine(ticket.state_since,5));
  assert.equal((await s.notices()).length,2);
  assert.equal((await s.read()).incident_state,'open');
});

test('on-call first, eligible group fallback, opt-out and company mock mailbox isolation',async t=>{
  const s=await fixture(t,{company:'bravo',assigned:false,approvers:['desk-peer']});
  const {ticket}=await s.reply();
  const now=nine(ticket.state_since);
  await s.drain();
  const recipients=(await s.notices(false)).map(m=>m.recipient_user_id);
  assert.ok(recipients.includes('agent'));
  assert.ok(!recipients.includes('desk-peer')&&!recipients.includes('requester'));
  await s.db.prepare(`INSERT INTO oncall_rotations
    (group_id,member_ids,shift_days,starts_at,updated_by,created_at,updated_at)
    VALUES ('helpdesk','["agent"]',1,?,'admin',?,?)`).bind(now,now,now).run();
  await s.tick(now);
  assert.deepEqual((await s.notices()).map(m=>m.address),['agent@bravo.example.test']);
  await s.db.prepare(`UPDATE oncall_rotations SET member_ids='["desk-peer"]' WHERE group_id='helpdesk'`).run();
  await s.tick(nine(ticket.state_since,2));
  assert.deepEqual((await s.notices()).map(m=>m.address),['agent@bravo.example.test','agent@bravo.example.test']);
  await s.db.prepare(`INSERT INTO delivery_preferences(user_id,kind,email,updated_at)
    VALUES('agent','public_reply',0,?) ON CONFLICT(user_id,kind) DO UPDATE SET email=0`).bind(now).run();
  await s.tick(nine(ticket.state_since,3));
  assert.equal((await s.notices()).length,2);
  assert.equal((await s.call('deliveries/process',s.owner,{automatic:true})).status,403);
  assert.equal((await s.call('deliveries/process',s.admin,{now})).status,400);
});

// Leave the daily email behind the two already fanned-out immediate notices.
async function pending(t) {
  const s=await fixture(t);
  await s.drain();
  const {ticket}=await s.reply();
  await fanoutDeliveryEvents(s.db);
  const now=nine(ticket.state_since);
  await s.tick(now,crypto.randomUUID(),1);
  const [message]=await s.notices();
  assert.equal(message.status,'pending');
  return {...s,now,message};
}

test('an intervening public reply even with unchanged status invalidates the pending copy',async t=>{
  const s=await pending(t);
  const result=await processDeliveryMessages(s.db,{now:s.now,transport:async m=>{
    if (m.id===s.message.id) await s.reply();
    return {};
  }});
  assert.equal(result.suppressed,1);
  const [attempt]=await s.notices();
  assert.equal(attempt.sent,null);
  assert.equal(attempt.status,'failed');
  assert.equal((await s.read()).incident_state,'replied');
  const detail=await ok(await s.call('deliveries/'+attempt.id,s.admin));
  assert.equal(detail.attempts.at(-1).detail.reason,'reply_reminder_expired');
});

test('pending notification is checked against same-team handover at the last write',async t=>{
  const s=await pending(t);
  const result=await processDeliveryMessages(s.db,{now:s.now,transport:async m=>{
    if (m.id===s.message.id) await ok(await s.call(s.path+'/handover',s.agent,
      {version:(await s.read()).version,groupId:'helpdesk',assigneeId:'desk-peer'}));
    return {};
  }});
  assert.equal(result.suppressed,1);
  assert.equal((await s.notices())[0].sent,null);
});

test('an overdue queue cannot deliver a previous JST day or notify after state change',async t=>{
  const s=await pending(t);
  const nextMidnight=new Date(Date.parse(s.now)+15*3600000).toISOString();
  assert.equal((await processDeliveryMessages(s.db,{now:nextMidnight})).suppressed,1);
  assert.equal((await s.notices())[0].sent,null);
  const ticket=await s.read();
  await ok(await s.call(s.path,s.agent,{version:ticket.version,status:'working',category:ticket.category,
    groupId:'helpdesk',assigneeId:'agent',impact:2,urgency:2,tags:''},'PATCH'));
  await s.tick(nine(s.now));
  assert.equal((await s.notices()).length,1);
});

test('Chrome displays reminder policy and history to staff, not the requester',{skip:!chromeAvailable},async t=>{
  const s=await fixture(t);
  const {ticket}=await s.reply();
  await s.drain();
  await s.tick(nine(ticket.state_since));
  for (const persona of ['agent','admin','requester']) {
    await browser(t,async ({cdp,evaluate,until})=>{
      await cdp.send('Page.navigate',{url:s.origin});
      const selector='[data-action="login"][data-id="'+persona+'"]';
      await until(`!!document.querySelector('${selector}')`);
      await evaluate(`document.querySelector('${selector}').click()`);
      await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
      await evaluate("location.hash='#settings?id=NOTIFY'");
      await until("!!document.querySelector('[data-delivery-queue] table')");
      const staff=persona!=='requester';
      assert.equal(await evaluate("!!document.querySelector('[data-reply-reminders]')"),staff);
      assert.equal(await evaluate("document.querySelector('[data-delivery-queue]').innerText.includes('【リマインド】')"),staff);
      assert.equal(await evaluate("!!document.querySelector('[data-delivery-action=process]')"),persona==='admin');
    });
  }
});

test('a newer reply after local midnight delays the reminder and disabled intake stops further scans',async t=>{
  const persist=await temporary(t);
  const s=await fixture(t,{persist});
  const {ticket}=await s.reply();
  const due=nine(ticket.state_since);
  const nextReply=new Date(Date.parse(due)-9*3600000).toISOString();
  await s.db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES(?,?,'requester','public','Another question',?)`).bind(crypto.randomUUID(),s.id,nextReply).run();
  await s.db.prepare("UPDATE users SET language='en' WHERE id='agent'").run();
  await s.tick(due);
  assert.deepEqual(await s.notices(),[]);
  await s.tick(nine(due));
  const [mail]=await s.notices();
  assert.match(mail.sent,/requester has replied/);
  await s.close();
  const off=await fixture(t,{persist,ticketId:s.id,intake:false});
  await off.tick(nine(due,2));
  assert.equal((await off.notices()).length,1);
});

test('Draflow receipts keep the requester reply pending until a person responds',async t=>{
  const s=await fixture(t);
  const root='automation/draflow';
  const {draft}=await ok(await s.call(root+'?id=new',s.admin));
  await ok(await s.call(root+'/publish',s.admin,{id:draft.id,version:0,definition:{
    ...draft,event:'replied',wait:undefined,arguments:{body:{value:'Received'}}}}));
  const {ticket}=await s.reply();
  await ok(await s.call(root+'/scan',s.admin,{}));
  const {replies}=await ok(await s.call(s.path,s.owner));
  assert.ok(replies.some(r=>r.body==='Received' && r.auto_reply_source==='draflow'));
  await s.drain();
  await s.tick(nine(ticket.state_since));
  assert.deepEqual((await s.notices()).map(m=>m.status),['delivered']);
  await s.reply(s.agent);
  await s.tick(nine(ticket.state_since,2));
  assert.equal((await s.notices()).length,1);
});
