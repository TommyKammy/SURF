import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browser,ok,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fixture,fanoutDeliveryEvents,processDeliveryMessages} from './incident-delivery-helpers.mjs';

const after=(start,hours,extra=0)=>new Date(Date.parse(start)+hours*3600000+extra).toISOString();

async function setup(t,opts={}) {
  const s=await fixture(t,opts);
  const edit=async (status,fields={})=>{
    const a=await s.read();
    return s.call(s.path,s.agent,{version:a.version,status,category:a.category,groupId:a.group_id,
      assigneeId:a.assignee_id,impact:a.impact,urgency:a.urgency,tags:'',...fields},'PATCH');
  };
  const change=async (status,fields)=>{
    await ok(await edit(status,fields));
    return s.read();
  };
  const history=async ()=>(await s.db.prepare(`SELECT f.*,m.address,m.status,s.body
    FROM surf_followups f LEFT JOIN delivery_messages m ON m.event_id=f.id
    LEFT JOIN delivery_sink s ON s.message_id=m.id WHERE f.ticket_id=? ORDER BY f.cycle,f.occurred_at`)
    .bind(s.id).all()).results;
  const confirm=async (action='confirm')=>s.call(s.path+'/resolution',s.owner,{action,version:(await s.read()).version});
  return {...s,edit,change,history,confirm};
}

test('48h prompt and 240h closure run once per wait even across a restart and simultaneous ticks',async t=>{
  const persist=await temporary(t);
  const first=await setup(t,{persist});
  const wait=await first.change('waiting_user');
  const start=wait.state_since;
  await first.reply(first.agent,'private');
  assert.equal((await first.change('waiting_user')).state_since,start);
  await first.drain();
  assert.equal((await first.tick(after(start,48,-1))).operationId,null);
  const tick=()=>first.tick(after(start,48));
  await Promise.all([tick(),tick()]);
  const [notice]=await first.history();
  assert.equal(notice.action,'prompt');
  assert.equal(notice.address,'requester@alpha.example.test');
  assert.match(notice.body,/ポータルからご返信/);
  assert.doesNotMatch(notice.body,/private/);
  assert.equal((await first.read()).incident_state,'waiting_user');
  await first.close();
  const s=await setup(t,{persist,ticketId:first.id});
  assert.equal((await s.tick(after(start,240,-1))).operationId,null);
  const before=await s.read();
  await Promise.all([s.tick(after(start,240)),s.tick(after(start,240))]);
  const current=await s.read();
  assert.equal(current.incident_state,'closed');
  assert.equal(current.version,before.version+1);
  assert.equal(current.resolved_at,after(start,240));
  const delivered=await s.history();
  assert.deepEqual(delivered.map(r=>r.action),['prompt','timeout']);
  assert.match(delivered[1].body,/240時間/);
  assert.equal(delivered[1].address,notice.address);
  assert.equal((await s.tick(after(start,300))).operationId,null);
  assert.equal(await s.db.prepare("SELECT COUNT(*) AS n FROM delivery_events WHERE aggregate_id=? AND event_type='ticket.status.changed'").bind(s.id).first('n'),2);
});

test('resolution and confirmation enforce completion, a new reply or reopen cancels the prior generation',async t=>{
  const s=await setup(t,{assigned:false});
  const denied=await s.edit('resolved');
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).code,'ASSIGNEE_REQUIRED');
  assert.equal((await s.edit('resolved',{assigneeId:'agent',category:''})).status,400);
  const done=await s.change('resolved',{assigneeId:'agent'});
  await s.drain();
  await s.tick(after(done.state_since,48,-1));
  assert.equal((await s.read()).incident_state,'resolved');
  await ok(await s.confirm('reopen'));
  await s.tick(after(done.state_since,48));
  assert.equal((await s.read()).incident_state,'working');
  const next=await s.change('resolved');
  await s.tick(after(next.state_since,48));
  const closed=await s.read();
  assert.equal(closed.incident_state,'closed');
  assert.equal(closed.resolved_at,next.resolved_at);
  assert.deepEqual((await s.history()).map(r=>r.action),['close']);
  await s.reply();
  await s.tick(after(next.state_since,300));
  assert.equal((await s.read()).incident_state,'replied');
  assert.equal((await s.history()).length,1);
});

test('late scan skips the stale prompt, previous reply and unassigned tickets cannot be closed',async t=>{
  const s=await setup(t,{assigned:false});
  const wait=await s.change('waiting_user');
  await s.tick(after(wait.state_since,240));
  assert.deepEqual(await s.history(),[]);
  assert.equal((await s.read()).completion.reason,'owner');
  await ok(await s.call(s.path+'/accept',s.agent,{}));
  await s.reply();
  await s.tick(after(wait.state_since,241));
  assert.equal((await s.read()).incident_state,'replied');
  const again=await s.change('waiting_user');
  await s.tick(after(again.state_since,242));
  assert.deepEqual((await s.history()).map(r=>r.action),['timeout']);
  assert.equal((await s.read()).incident_state,'closed');
});

test('child tickets, linked targets and work jobs block manual and automatic transitions',async t=>{
  const s=await setup(t);
  const create=async title=>(await ok(await s.call('tickets',s.owner,{
    title,description:'Demo',topic:'network',impact:2,urgency:2,intakeVersion:'1',
  }))).ticket;
  const finish=async ticket=>ok(await s.call('tickets/'+ticket.id,s.agent,{
    version:ticket.version,status:'resolved',category:ticket.category,groupId:'helpdesk',assigneeId:'agent',
    impact:2,urgency:2,tags:'',
  },'PATCH'));
  const wait=await s.change('waiting_user');
  const linked=await create('Required follow-up');
  await ok(await s.call(s.path+'/related',s.agent,{version:wait.version,ticketId:linked.id,relatedVersion:linked.version}));
  assert.equal((await s.read()).completion.reason,'linked');
  assert.equal((await s.edit('resolved')).status,409);
  await s.tick(after(wait.state_since,240));
  assert.equal((await s.read()).incident_state,'waiting_user');
  await finish(linked);
  const child=await create('Child task');
  await s.db.prepare('UPDATE tickets SET parent_ticket_id=? WHERE id=?').bind(s.id,child.id).run();
  assert.equal((await s.read()).completion.reason,'tasks');
  assert.equal((await s.edit('resolved')).status,409);
  await s.tick(after(wait.state_since,241));
  assert.deepEqual(await s.history(),[]);
  await finish(child);
  const job=await ok(await s.call(s.path+'/work-jobs',s.agent,{kind:'local_notice',summary:'Verify',payload:{}}));
  assert.equal((await s.read()).completion.reason,'jobs');
  assert.equal((await s.edit('resolved')).status,409);
  await s.tick(after(wait.state_since,242));
  assert.deepEqual(await s.history(),[]);
  await ok(await s.call('work-jobs/'+job.job.id+'/approve',s.admin,{
    version:job.job.version,decision:'approve',reason:'Complete simulated work',
  }));
  await s.drain();
  assert.equal((await s.read()).completion.reason,null);
  const done=await s.change('resolved');
  await ok(await s.call('tickets/'+linked.id+'/resolution',s.owner,{
    action:'reopen',version:(await ok(await s.call('tickets/'+linked.id,s.agent))).ticket.version,
  }));
  assert.equal((await s.confirm()).status,409);
  assert.equal((await s.edit('closed')).status,409);
  await s.tick(after(done.state_since,48));
  assert.equal((await s.read()).incident_state,'resolved');
  assert.equal((await ok(await s.call(s.path,s.owner))).ticket.completion,undefined);
  await finish((await ok(await s.call('tickets/'+linked.id,s.agent))).ticket);
  await s.tick(after(done.state_since,49));
  assert.equal((await s.read()).incident_state,'closed');
});

test('the pending prompt becomes undeliverable after a reply during delivery and re-entry gets a fresh timer',async t=>{
  const s=await setup(t);
  await s.drain();
  const wait=await s.change('waiting_user');
  const now=after(wait.state_since,48);
  await s.reply(s.agent);
  await fanoutDeliveryEvents(s.db);
  await s.tick(now,crypto.randomUUID(),1);
  const [prompt]=await s.history();
  assert.equal(prompt.status,'pending');
  const result=await processDeliveryMessages(s.db,{now,transport:async message=>{
    if (message.event_id===prompt.id) await s.reply();
    return {};
  }});
  assert.equal(result.suppressed,1);
  assert.equal((await s.history())[0].body,null);
  assert.equal((await s.read()).incident_state,'replied');
  const next=await s.change('waiting_user');
  await s.tick(after(next.state_since,48,-1));
  assert.equal((await s.history()).length,1);
  await s.tick(after(next.state_since,48));
  const messages=await s.history();
  assert.equal(messages.length,2);
  assert.ok(messages[1].cycle>messages[0].cycle);
  assert.equal(messages[1].status,'delivered');
});

test('resolving an outage does not bypass the owner requirement',async t=>{
  const s=await setup(t,{assigned:false});
  const id=(await ok(await s.call('outages',s.agent,{title:'Test network outage',symptoms:'Unavailable',
    workaround:'Please wait',published:true,groupId:'helpdesk',category:'network',sourceTicketId:s.id}))).targetId;
  const {outage}=await ok(await s.call('outages/'+id,s.agent));
  await ok(await s.call('outages/'+id+'/updates',s.agent,{status:'resolved',body:'Issue resolved',
    public:true,replyToTickets:true,resolveTickets:true,version:outage.version}));
  assert.equal((await s.read()).status,'open');
});

test('Chrome shows due times and blockers to staff and only the reply instruction to the requester',{skip:!chromeAvailable},async t=>{
  const s=await setup(t,{assigned:false});
  const wait=await s.change('waiting_user');
  for(const who of ['agent','requester']){
    await browser(t,async ({cdp,evaluate,until})=>{
      await cdp.send('Page.navigate',{url:s.origin});
      const login='[data-action="login"][data-id="'+who+'"]';
      await until(`!!document.querySelector('${login}')`);
      await evaluate(`document.querySelector('${login}').click()`);
      await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
      await evaluate(`location.hash='#ticket/${s.id}'`);
      await until("!!document.querySelector('[data-completion-note]')");
      const note=await evaluate("document.querySelector('[data-completion-note]').innerText");
      if(who==='agent'){
        assert.match(note,/有効な担当者/);
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-completion-note] time'),x=>x.dateTime)"),
          [after(wait.state_since,48),after(wait.state_since,240)]);
        await evaluate("document.querySelector('[data-action=manage-ticket]').click()");
        await until("!!document.querySelector('#manage-ticket')");
        await evaluate("document.querySelector('#manage-ticket [name=status]').value='resolved';document.querySelector('#manage-ticket').requestSubmit()");
        await until("document.querySelector('#manage-ticket .form-error')?.innerText.includes('担当者')");
      }else{
        assert.match(note,/240時間/);
        assert.doesNotMatch(note,/有効な担当者|子チケット/);
      }
    });
  }
});

test('a requester reply between the scan and its write cancels an otherwise eligible closure',async t=>{
  const s=await setup(t);
  const wait=await s.change('waiting_user');
  await s.drain();
  await s.tick(after(wait.state_since,240),crypto.randomUUID(),50,async()=>s.reply());
  assert.equal((await s.read()).incident_state,'replied');
  assert.deepEqual(await s.history(),[]);
  const done=await s.change('resolved');
  await s.tick(after(done.state_since,48),crypto.randomUUID(),50,async()=>ok(await s.confirm('reopen')));
  assert.equal((await s.read()).incident_state,'working');
  assert.deepEqual(await s.history(),[]);
});

test('the closing batch rechecks jobs even without a ticket version change and retains the original deadline',async t=>{
  const s=await setup(t);
  const done=await s.change('resolved');
  await s.drain();
  await s.tick(after(done.state_since,48),crypto.randomUUID(),50,async()=>{
    await ok(await s.call(s.path+'/work-jobs',s.agent,{kind:'local_notice',summary:'Review',payload:{}}));
  });
  const current=await s.read();
  assert.equal(current.version,done.version);
  assert.equal(current.state_since,done.state_since);
  assert.equal(current.completion.reason,'jobs');
  assert.deepEqual(await s.history(),[]);
});

test('vendor waits and disabled intake do not trigger automatic closure',async t=>{
  const persist=await temporary(t);
  const s=await setup(t,{persist});
  const wait=await s.change('waiting_vendor');
  await s.tick(after(wait.state_since,300));
  assert.equal((await s.read()).incident_state,'waiting_vendor');
  const waiting=await s.change('waiting_user');
  await s.close();
  const off=await setup(t,{persist,ticketId:s.id,intake:false});
  await off.tick(after(waiting.state_since,300));
  assert.deepEqual(await off.history(),[]);
  assert.equal((await off.read()).incident_state,'waiting_user');
});

test('reopening before final delivery suppresses the queued closure email',async t=>{
  const s=await setup(t);
  await s.drain();
  const wait=await s.change('waiting_user');
  await s.reply(s.agent);
  await fanoutDeliveryEvents(s.db);
  const now=after(wait.state_since,240);
  await s.tick(now,crypto.randomUUID(),1);
  const [notice]=await s.history();
  assert.equal(notice.action,'timeout');
  assert.equal(notice.status,'pending');
  assert.equal((await s.read()).incident_state,'closed');
  await s.reply();
  assert.equal((await processDeliveryMessages(s.db,{now})).suppressed,1);
  const [suppressed]=await s.history();
  assert.equal(suppressed.status,'failed');
  assert.equal(suppressed.body,null);
  assert.equal((await s.read()).incident_state,'replied');
});
