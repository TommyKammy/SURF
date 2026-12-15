import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ok,site,temporary} from './company-helpers.mjs';
import {fixture,fanoutDeliveryEvents,processDeliveryMessages} from './incident-delivery-helpers.mjs';

const hours=(iso,count)=>new Date(Date.parse(iso)+count*3600000).toISOString();
const intake={title:'Review case',description:'Synthetic',topic:'network',impact:2,urgency:2,intakeVersion:'1'};
const create=async(s,title)=>(await ok(await s.call('tickets',s.owner,{...intake,title}))).ticket;
const ticket=async (s,id,person=s.admin)=>(await ok(await s.call('tickets/'+id,person))).ticket;
const edit=async(s,a,status,extra={})=>s.call('tickets/'+a.id,s.admin,{
  version:a.version,status,category:a.category,groupId:a.group_id,assigneeId:a.assignee_id,
  impact:a.impact,urgency:a.urgency,tags:'',...extra},'PATCH');
const link=async(s,a,b)=>s.call('tickets/'+a.id+'/related',s.admin,{
  version:a.version,ticketId:b.id,relatedVersion:b.version});
const merge=async(s,a,b)=>s.call('tickets/'+a.id+'/merge',s.admin,{
  targetId:b.id,sourceVersion:a.version,targetVersion:b.version,reason:'Duplicate'});
const rule=(trigger,conditions,actions)=>({id:crypto.randomUUID(),name:'Rule '+crypto.randomUUID(),
  enabled:true,trigger,stop:false,conditions,actions});
async function save(s,rules){
  const {draft}=await ok(await s.call('automation',s.admin));
  return s.call('automation/draft',s.admin,{version:draft.version,rules},'PUT');
}
async function publish(s,rules){
  const saved=await ok(await save(s,rules));
  await ok(await s.call('automation/publish',s.admin,{draftVersion:saved.draft.version}));
}
const sent=async(s,user)=>(await s.db.prepare(`SELECT m.channel,e.event_type,m.target_type FROM delivery_messages m
  JOIN delivery_sink d ON d.message_id=m.id JOIN delivery_events e ON e.id=m.event_id
  WHERE m.recipient_user_id=?`).bind(user).all()).results;

test('approval-only accounts receive their approvals but no tickets, including public replies, status and SLA',async t=>{
  const s=await fixture(t,{assigned:false,approvers:['agent','manager']});
  assert.equal((await s.call(s.path,s.agent)).status,403);
  await s.reply(s.admin);
  await ok(await edit(s,await s.read(),'waiting_vendor'));
  await ok(await edit(s,await s.read(),'working'));
  await s.db.prepare("UPDATE tickets SET created_at='2025-01-06T00:00:00.000Z' WHERE id=?").bind(s.id).run();
  const scan=await ok(await s.call(s.path+'/sla/alerts/scan',s.admin,{}));
  assert.ok(scan.alerts.length);
  await ok(await s.call('requests',s.owner,{itemId:'pc-loan',revision:1,answers:{
    model:'Windows ノート',startDate:'2027-01-12',pickup:'東京本社',reason:'Synthetic'}}));
  await s.drain();
  assert.deepEqual(await sent(s,'agent'),[]);
  const approved=await sent(s,'manager');
  assert.ok(approved.some(r=>r.target_type==='catalog_request' && r.event_type==='catalog.requested'));
  assert.ok(!approved.some(r=>r.target_type==='ticket'));
  assert.equal(await s.db.prepare("SELECT COUNT(*) n FROM delivery_messages WHERE recipient_user_id='agent' AND target_type='ticket'").first('n'),0);
  assert.ok((await sent(s,'requester')).some(m=>m.event_type==='ticket.reply.public'));
});

test('approval-only policy is checked during final delivery and retry',async t=>{
  const s=await fixture(t,{assigned:false});
  await s.reply(s.admin);
  await fanoutDeliveryEvents(s.db);
  const queued=await s.db.prepare("SELECT id FROM delivery_messages WHERE recipient_user_id='agent' AND channel='email' LIMIT 1").first();
  assert.ok(queued);
  let switched=false;
  await processDeliveryMessages(s.db,{transport:async m=>{
    if(!switched && m.recipient_user_id==='agent'){
      switched=true;
      await s.db.prepare("UPDATE surf_reply_policy SET approvers=?").bind('["agent"]').run();
    }
    return {};
  }});
  assert.ok(switched);
  assert.deepEqual(await sent(s,'agent'),[]);
  await ok(await s.call('deliveries/'+queued.id+'/retry',s.admin,{}));
  await s.drain();
  assert.deepEqual(await sent(s,'agent'),[]);
});

test('existing fixed rules, rotation, round robin and least open skip newly restricted staff after restart',async t=>{
  const dir=await temporary(t);
  const old=await fixture(t,{persist:dir,assigned:false});
  const fixed={assign:'fixed',groupId:'helpdesk',assigneeId:'agent'};
  const modes=['fixed','round_robin','least_open','oncall'];
  await publish(old,modes.map(assign=>rule('ticket.created',{keywords:['case-'+assign]},
    assign==='fixed'?fixed:{assign,groupId:'helpdesk'})));
  const time=new Date().toISOString();
  await old.db.prepare(`INSERT INTO oncall_rotations(group_id,member_ids,shift_days,starts_at,updated_by,created_at,updated_at)
    VALUES ('helpdesk','["agent","desk-peer"]',1,?,'admin',?,?)`).bind(time,time,time).run();
  await old.close();
  const s=await fixture(t,{persist:dir,assigned:false,approvers:['agent'],ticketId:old.id});
  assert.equal((await save(s,[rule('ticket.created',{},fixed)])).status,400);
  const options=await ok(await s.call('assignment-options',s.admin));
  assert.ok(!options.agents.some(a=>a.id==='agent'));
  assert.ok(!(await ok(await s.call('automation',s.admin))).options.agents.some(a=>a.id==='agent'));
  for(const mode of modes) {
    const a=await create(s,'case-'+mode);
    if(mode==='fixed')assert.equal(a.assignee_id,null);
    else {
      assert.ok(a.assignee_id && a.assignee_id!=='agent',mode);
      if(mode==='oncall')assert.equal(a.assignee_id,'desk-peer');
    }
  }
});

test('a terminal update preserves owner and group, unrelated automation still runs, closes once',async t=>{
  const s=await fixture(t);
  await publish(s,[rule('ticket.updated',{statuses:['resolved']},{groupId:'platform'}),
    rule('ticket.updated',{statuses:['resolved']},{priority:1})]);
  await ok(await edit(s,await s.read(),'resolved'));
  const resolved=await s.read();
  assert.deepEqual([resolved.group_id,resolved.assignee_id,resolved.priority,resolved.completion.reason],
    ['helpdesk','agent',1,null]);
  await s.tick(hours(resolved.state_since,48));
  assert.equal((await s.read()).status,'closed');
});

test('two successive merges retain a single incoming dependency and link identity until the survivor resolves',async t=>{
  const s=await fixture(t);
  const accept=async a=>(await ok(await s.call('tickets/'+a.id+'/accept',s.agent,{}))).ticket;
  await ok(await edit(s,await s.read(),'waiting_user'));
  const a=await s.read(),b=await accept(await create(s,'B')),c=await accept(await create(s,'C')),d=await create(s,'D');
  await ok(await link(s,a,b));
  const linkId=(await s.read()).related[0].linkId;
  await ok(await merge(s,b,c));
  await ok(await merge(s,await ticket(s,c.id),d));
  const survivor=await ticket(s,d.id);
  const pending=await s.read();
  assert.deepEqual(pending.related.map(r=>[r.id,r.linkId]),[[d.id,linkId]]);
  assert.equal(pending.completion.reason,'linked');
  assert.equal((await link(s,a,survivor)).status,409);
  assert.equal((await edit(s,pending,'resolved')).status,409);
  await s.tick(hours(a.state_since,241));
  assert.equal((await s.read()).status,'open');
  await ok(await edit(s,survivor,'resolved',{assigneeId:'agent'}));
  await s.tick(hours(a.state_since,242));
  assert.equal((await s.read()).status,'closed');
});

test('a merge preview is rechecked for dependency cycles even without a version change',async t=>{
  const s=await fixture(t);
  const a=await s.read(),b=await create(s,'B'),c=await create(s,'C'),d=await create(s,'D');
  const source=(await ok(await s.call('tickets/'+b.id+'/accept',s.agent,{}))).ticket;
  await ok(await link(s,a,source));
  const preview=()=>s.call('tickets/'+b.id+'/merge?targetId='+c.id,s.admin).then(ok);
  assert.equal((await preview()).blocked,false);
  await ok(await link(s,c,d));
  await ok(await link(s,d,a));
  assert.equal((await preview()).blocked,true);
  assert.equal((await merge(s,source,c)).status,409);
  assert.equal((await merge(s,source,a)).status,409);
  assert.equal((await s.read()).completion.reason,'linked');
});

test('a guidance waiver applies only to the original resolved interval and survives historical aggregation',async t=>{
  const s=await site(t,'alpha',{intake:true,contacts:{人事:{email:'hr@example.test',owner:'agent'}}});
  s.owner=await s.login('requester');
  s.admin=await s.login('admin');
  const {ticket:a}=await ok(await s.call('tickets',s.owner,{...intake,topic:'app',application:'SmartHR'}));
  const path='tickets/'+a.id;
  const sla=async()=>(await ok(await s.call(path+'/sla',s.admin))).sla;
  const report=async to=>(await ok(await s.call('reports?from='+a.created_at+(to?'&to='+to:''),s.admin))).summary.sla;
  const due=(await sla()).firstResponse.dueAt;
  await ok(await s.call('deliveries/process',s.admin,{automatic:true}));
  const resolved=await ticket(s,a.id);
  assert.equal((await sla()).firstResponse.status,'not_applicable');
  assert.equal((await report()).first_response.eligible,0);
  assert.equal((await report()).resolution.eligible,1);
  await ok(await s.call(path+'/resolution',s.owner,{action:'reopen',version:resolved.version}));
  const reopened=await sla();
  assert.equal(reopened.firstResponse.dueAt,due);
  assert.notEqual(reopened.firstResponse.status,'not_applicable');
  assert.equal((await report()).first_response.eligible,1);
  assert.equal((await report(resolved.resolved_at)).first_response.eligible,0);
  await ok(await edit(s,await ticket(s,a.id),'resolved'));
  assert.equal((await report()).first_response.eligible,1);
  assert.equal((await report(resolved.resolved_at)).first_response.eligible,0);
});
