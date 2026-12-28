import assert from 'node:assert/strict';
import {test} from 'node:test';
import {site,ok,browser,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {pilotApprovals} from '../local/contractor-demo.mjs';
import {fanoutDeliveryEvents} from './incident-delivery-helpers.mjs';
import {publishAdditionalForms} from '../local/phase3-catalog.mjs';

const settings={intake:true,contractorDemo:true,catalogProxies:{agent:['requester']},
  managerAlternates:['agent','service-owner'],catalogOwners:{
    'trial-zoom':{'*':'lg-agent'},'trial-folder':{Sales:'cs-agent',Finance:'lg-agent'},
  }};
const zoom={itemId:'trial-zoom',revision:1,answers:{
  subject:'Sample',phone:'000',license:'sample',start:'2029-01-02',reason:'test'}};
const proxy={...zoom,onBehalfOf:'requester'};
const folder={itemId:'trial-folder',revision:1,answers:{
  subject:'Sample',phone:'000',action:'新規',name:'Sales',access:'read',owner:'cs-agent',reason:'test'}};
async function setup(t,config={},dir=false) {
  const s=await site(t,'alpha',{...settings,...config},dir);
  const [admin,user,desk,boss,owner,platform]=await Promise.all(
    ['admin','requester','agent','manager','lg-agent','platform-agent'].map(s.login));
  const post=(path,body,method)=>s.call(path,admin,body,method).then(ok);
  await publishAdditionalForms(post);
  const submit=async(body=zoom,cookie=user)=>(await ok(await s.call('requests',cookie,body))).targetId;
  const read=async(id,cookie=user)=>(await ok(await s.call('requests/'+id,cookie))).request;
  const deliver=async(id,person='manager')=>{
    await post('deliveries/process',{automatic:true});
    const message=await s.db.prepare(`SELECT m.id,s.body FROM delivery_messages m
      JOIN delivery_sink s ON s.message_id=m.id WHERE m.target_id=? AND m.recipient_user_id=?
      AND m.channel='email' ORDER BY s.created_at DESC LIMIT 1`).bind(id,person).first();
    assert.ok(message?.body.includes('#request/'+id+'?mail='+message.id),JSON.stringify(message));
    return message.id;
  };
  return {...s,admin,user,desk,boss,owner,platform,submit,read,deliver};
}
const approve={version:1,decision:'approve'};

test('proxy uses the beneficiary manager, binds replay, cannot approve as delegate or obtain attachments',async t=>{
  const s=await setup(t);
  const targets=async c=>(await ok(await s.call('catalog/trial-zoom',c))).item.targets.map(p=>p.id);
  assert.deepEqual(await targets(s.desk),['requester']);
  assert.deepEqual(await targets(s.user),[]);
  assert.equal((await s.call('requests',s.admin,proxy)).status,403);
  assert.equal((await s.call('requests',s.desk,{...proxy,onBehalfOf:'manager'})).status,403);
  const key=crypto.randomUUID();
  const send=body=>s.call('requests',s.desk,body,'POST',key);
  const id=(await ok(await send(proxy))).targetId;
  assert.equal((await ok(await send(proxy))).targetId,id);
  assert.equal((await send(zoom)).status,409);
  const request=await s.read(id);
  assert.equal(request.requester_id,'requester');
  assert.ok(request.submitted_by);
  assert.deepEqual(request.route.steps.map(x=>x.approver_id),['manager','lg-agent','platform-agent']);
  await ok(await s.call('approval-delegations',s.boss,{delegateId:'agent',reason:'out',
    startsAt:new Date(Date.now()-60000).toISOString(),endsAt:new Date(Date.now()+3600000).toISOString()}));
  const path='requests/'+id;
  assert.equal((await s.call(path,s.desk)).status,404);
  assert.ok([403,404].includes((await s.call(path+'/attachments',s.desk)).status));
  assert.equal((await s.call(path+'/decision',s.desk,approve)).status,403);
  assert.deepEqual((await ok(await s.call('requests?mode=approval',s.desk))).requests,[]);
  await s.deliver(id);
  assert.equal(await s.db.prepare("SELECT count(*) n FROM delivery_messages WHERE target_id=? AND recipient_user_id='agent'").bind(id).first('n'),0);
  for(const [index,cookie] of [s.boss,s.owner,s.platform].entries())
    await ok(await s.call(path+'/decision',cookie,{...approve,version:index+1}));
  assert.ok((await s.read(id)).ticket);
});

test('proxy cannot nominate a manager or be nominated on an unrouted request',async t=>{
  const s=await setup(t);
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const id=await s.submit(proxy,s.desk);
  assert.equal((await s.read(id)).state,'routing');
  assert.equal((await s.call('requests/'+id,s.desk)).status,404);
  const peer=await s.login('desk-peer');
  assert.deepEqual((await s.read(id,peer)).alternates.map(c=>c.id),['service-owner']);
  const choose=approverId=>s.call('requests/'+id+'/route',peer,{version:1,approverId,reason:'manual'});
  assert.equal((await choose('agent')).status,409);
  await ok(await choose('service-owner'));
  assert.equal((await s.read(id)).requester_id,'requester');
});

test('resource names must match owner directory and cannot authorize arbitrary IDs',async t=>{
  const s=await setup(t);
  for (const changes of [{name:'Unknown'},{owner:'manager'},{name:'Finance'},{name:'constructor'}])
    assert.equal((await s.call('requests',s.user,{...folder,answers:{...folder.answers,...changes}})).status,400);
  const id=await s.submit(folder);
  assert.equal((await s.read(id)).route.steps[0].approver_id,'cs-agent');
  const other=await s.submit({...folder,answers:{...folder.answers,name:'Finance',owner:'lg-agent'}});
  assert.equal((await s.read(other)).route.steps[0].approver_id,'lg-agent');
});

test('delivered approval mail binds identity, request and stage. Reading does not decide and reuse fails',async t=>{
  const s=await setup(t,{approvers:['manager']});
  const id=await s.submit(),mail=await s.deliver(id);
  const path='requests/'+id,link=path+'?mail='+mail;
  assert.equal((await s.call(link,null)).status,401);
  assert.equal((await s.call(link,s.admin)).status,403);
  assert.equal((await s.call(link,s.user)).status,403);
  assert.equal((await s.call('requests/'+await s.submit()+'?mail='+mail,s.boss)).status,403);
  assert.equal((await ok(await s.call(link,s.boss))).request.mail,mail);
  assert.equal((await s.read(id)).version,1);
  const key=crypto.randomUUID();
  const act=(cookie,decision='approve',reason='')=>s.call(path+'/decision',cookie,{...approve,decision,reason,mail},'POST',key);
  assert.equal((await act(s.admin)).status,403);
  assert.equal((await act(s.boss,'return','why')).status,400);
  await ok(await act(s.boss));
  assert.equal((await act(s.boss)).status,403);
  assert.equal((await s.call(link,s.boss)).status,403);
  assert.equal((await s.read(id)).version,2);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_mail_decisions').first('n'),1);
});

test('mail must be current, rejection needs a reason and never makes a work ticket',async t=>{
  const s=await setup(t);
  const id=await s.submit(),mail=await s.deliver(id);
  const path='requests/'+id;
  const reject={mail,version:1,decision:'reject'};
  assert.equal((await s.call(path+'/decision',s.boss,reject)).status,400);
  await ok(await s.call(path+'/decision',s.boss,{...reject,reason:'denied'}));
  assert.equal((await s.read(id)).ticket,null);
  const second=await s.submit(),old=await s.deliver(second);
  await s.db.prepare("UPDATE delivery_sink SET created_at='2000-01-01T00:00:00Z' WHERE message_id=?").bind(old).run();
  assert.equal((await s.call('requests/'+second+'/decision',s.boss,{...approve,mail:old})).status,403);
});

test('Chrome submits for a beneficiary, shows only the approver mail and records a decision', {skip:!chromeAvailable},async t=>{
  const s=await setup(t,{approvers:['manager']});
  for(const persona of ['agent','manager']) await browser(t,async({cdp,evaluate,until,go,rerender})=>{
    const login=`[data-action="login"][data-id="${persona}"]`;
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('${login}')`);
    await evaluate(`document.querySelector('${login}').click()`);
    if(persona==='agent'){
      await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
      await go('#catalog/trial-zoom');
      await until("!!document.querySelector('#catalog-beneficiary')");
      await rerender(() => evaluate(`(()=>{
        const f=document.querySelector('#catalog-submit');
        for(const [key,value] of Object.entries(${JSON.stringify(zoom.answers)})) f.elements[key].value=value;
        f.elements.onBehalfOf.value='requester';
        f.elements.onBehalfOf.dispatchEvent(new Event('change',{bubbles:true}));
        if (!f.elements.subject.readOnly || f.elements.subject.value==='Sample') throw new Error('subject not linked');
        f.requestSubmit();
      })()`));
      await until("location.hash==='#catalog'");
      const id=await s.db.prepare("SELECT id FROM catalog_requests WHERE item_id='trial-zoom'").first('id');
      assert.ok((await s.read(id)).submitted_by);
      await s.deliver(id);
    } else {
      await until(`!!document.querySelector('a[href*="?mail="]')`);
      await rerender(() => evaluate(`document.querySelector('a[href*="?mail="]').click()`));
      await until("!!document.querySelector('#catalog-decision')");
      assert.ok(await evaluate("document.body.innerText.includes('代理提出者')"));
      assert.deepEqual(await evaluate("[...document.querySelector('#approval-decision').options].map(o=>o.value)"),['','approve','reject']);
      await rerender(() => evaluate(`document.querySelector('#approval-decision').value='approve';
        document.querySelector('#catalog-decision').requestSubmit()`));
      await until("location.hash==='#requests?mode=approval'");
      assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_mail_decisions').first('n'),1);
    }
  });
});

test('owner reassignment returns only affected requests, voids mail and forces a fresh route',async t=>{
  const dir=await temporary(t);
  const s=await setup(t,{},dir);
  const id=await s.submit(proxy,s.desk);
  const unaffected=await s.submit(folder);
  const mail=await s.deliver(id);
  await s.close();
  const next=await site(t,'alpha',{...settings,catalogOwners:{
    ...settings.catalogOwners,'trial-zoom':{'*':'cs-agent'}}},dir);
  const user=await next.login('requester');
  const path='requests/'+id;
  const read=async()=>(await ok(await next.call(path,user))).request;
  const returned=await read();
  assert.equal(returned.state,'returned');
  assert.equal((await ok(await next.call('requests/'+unaffected,user))).request.state,'owner');
  await ok(await next.call(path+'/resubmit',user,{version:returned.version,answers:zoom.answers}));
  const current=await read();
  assert.equal(current.answers.subject,current.requester_name);
  assert.equal(current.content_version,2);
  assert.deepEqual(current.route.steps.map(x=>x.approver_id),['manager','cs-agent','platform-agent']);
  const boss=await next.login('manager');
  assert.equal((await next.call(path+'?mail='+mail,boss)).status,403);
  assert.equal((await next.call(path+'/decision',boss,{...approve,version:current.version,mail})).status,403);
});

const starter={itemId:'trial-starter',revision:1,answers:{
  subject:'New employee',dept:'HR',phone:'000',start:'2029-03-03',equipment:['PC','周辺機器'],delivery:'手渡し'}};
test('only selected equipment becomes work, one parent per concurrent approval and no early completion',async t=>{
  const s=await setup(t,{approvers:['agent']});
  const id=await s.submit(starter),path='requests/'+id;
  const decide=()=>s.call(path+'/decision',s.boss,approve);
  assert.deepEqual((await Promise.all([decide(),decide()])).map(r=>r.status).sort(),[200,409]);
  const parent=(await s.read(id)).ticket.id;
  const {results}=await s.db.prepare(`SELECT tt.task_key,t.id,t.assignee_id FROM ticket_tasks tt
    JOIN tickets t ON t.id=tt.ticket_id WHERE tt.request_id=? AND tt.parent_ticket_id=? ORDER BY tt.position`)
    .bind(id,parent).all();
  assert.deepEqual(results.map(x=>x.task_key),['pc','peripheral']);
  const peer=await s.login('desk-peer');
  const resolve=async ticketId=>{
    const {ticket}=await ok(await s.call('tickets/'+ticketId,peer));
    assert.equal(ticket.assignee_id,'desk-peer');
    return s.call('tickets/'+ticketId,peer,{version:ticket.version,status:'resolved',category:ticket.category,
      impact:ticket.impact,urgency:ticket.urgency,groupId:ticket.group_id,assigneeId:ticket.assignee_id,tags:''},'PATCH');
  };
  for(const task of results){
    assert.equal((await s.call('tickets/'+task.id,s.user)).status,404);
    assert.equal((await (await resolve(parent)).json()).code,'TASKS_OPEN');
    const kind=task.task_key,assetTag='START-'+kind;
    await ok(await s.call('assets',s.admin,{assetTag,name:kind,category:'device',location:'Stock',
      groupId:'helpdesk',equipment:{kind,product:kind,department:'IT'}}));
    assert.equal((await (await resolve(task.id)).json()).code,'EQUIPMENT_PENDING');
    const path='tickets/'+parent+'/equipment';
    await ok(await s.call(path,peer,{mode:'reserve',version:1,kind,assetTag}));
    await ok(await s.call(path,s.user,{mode:'receive',version:2,kind,location:'Office'}));
    await ok(await resolve(task.id));
  }
  await ok(await resolve(parent));
  const summary=await ok(await s.call('tickets/'+parent,s.user));
  assert.deepEqual(summary.task_summary,{total:2,open:0});
  assert.equal(summary.ticket.status,'resolved');
});

test('cancel/reject create no tasks and unavailable agents leave group work unassigned',async t=>{
  const s=await setup(t,{approvers:['agent','desk-peer']});
  for(const action of ['cancel','decision']){
    const id=await s.submit(starter);
    await ok(await s.call('requests/'+id+'/'+action,action==='cancel'?s.user:s.boss,
      action==='cancel'?{version:1}:{version:1,decision:'reject',reason:'stop'}));
    assert.equal((await s.read(id)).ticket,null);
  }
  assert.equal(await s.db.prepare('SELECT count(*) n FROM ticket_tasks').first('n'),0);
  const id=await s.submit(starter);
  await ok(await s.call('requests/'+id+'/decision',s.boss,approve));
  const parent=(await s.read(id)).ticket.id;
  const rows=await s.db.prepare('SELECT assignee_id FROM tickets WHERE id=? OR parent_ticket_id=?').bind(parent,parent).all();
  assert.deepEqual(rows.results.map(r=>r.assignee_id),[null,null,null]);
});

const delegate=(s,actor,delegateId)=>s.call('approval-delegations',actor,{
  delegateId,reason:'away',startsAt:new Date(Date.now()-60000).toISOString(),
  endsAt:new Date(Date.now()+3600000).toISOString()}).then(ok);

test('previous decision maker can read history but cannot act or receive another stage via delegation',async t=>{
  const s=await setup(t);
  const id=await s.submit(),path='requests/'+id;
  await ok(await s.call(path+'/decision',s.boss,approve));
  await delegate(s,s.owner,'manager');
  assert.equal((await s.read(id,s.boss)).can_decide,false);
  assert.ok(!(await ok(await s.call('requests?mode=approval',s.boss))).requests.some(r=>r.id===id));
  await s.deliver(id,'lg-agent');
  assert.equal(await s.db.prepare("SELECT count(*) n FROM delivery_messages WHERE target_id=? AND recipient_user_id='manager'").bind(id).first('n'),0);
  for(const decision of ['approve','reject','return']){
    assert.equal((await s.call(path+'/decision',s.boss,{version:2,decision,reason:'test'})).status,403);
  }
  // An imported handover may point to the same previous decision maker.
  const handover=successor=>s.db.prepare(`INSERT INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
    VALUES (?,1,1,'lg-agent',?,?)`).bind(id,successor,new Date().toISOString()).run();
  await handover('manager');
  assert.equal((await s.read(id,s.boss)).can_decide,false);
  assert.equal((await s.call(path+'/decision',s.boss,{...approve,version:2})).status,403);
  await handover('lg-agent');
  await ok(await s.call(path+'/decision',s.owner,{...approve,version:2}));
  await ok(await s.call(path+'/decision',s.platform,{...approve,version:3}));
  assert.ok((await s.read(id)).ticket);
});

test('proxy submitter cannot approve as actor or delegator',async t=>{
  const s=await setup(t);
  const deny=async(cookie,path,code='SELF_APPROVAL')=>{
    const response=await s.call(path+'/decision',cookie,approve);
    assert.equal(response.status,403);
    assert.equal((await response.json()).code,code);
    assert.equal((await s.db.prepare('SELECT count(*) n FROM catalog_request_steps WHERE request_id=?')
      .bind(path.split('/')[1]).first('n')),0);
  };
  const handover=(id,successor)=>s.db.prepare(`INSERT INTO catalog_approver_handovers
    (request_id,content_version,step_index,old_user_id,successor_id,occurred_at)
    VALUES (?,1,0,'manager',?,?)`).bind(id,successor,new Date().toISOString()).run();
  const cancel=(delegator,created)=>s.call('approval-delegations/'+created.targetId+'/cancel',delegator,
    {version:created.delegation.version,reason:'done'}).then(ok);

  // The proxy submitter acts as a delegate and as the effective approver.
  const proxyId=await s.submit(proxy,s.desk),proxyPath='requests/'+proxyId;
  const first=await delegate(s,s.boss,'agent');
  await deny(s.desk,proxyPath);
  await cancel(s.boss,first);
  await handover(proxyId,'agent');
  const second=await delegate(s,s.desk,'platform-agent');
  await deny(s.platform,proxyPath);
  await cancel(s.desk,second);
});

test('regrant invalidates both queued and delivered mail, then sends one usable replacement',async t=>{
  const s=await setup(t);
  const first=await delegate(s,s.boss,'agent');
  const id=await s.submit(),path='requests/'+id;
  const old=await s.deliver(id,'agent');
  const queued=await s.submit();
  await fanoutDeliveryEvents(s.db);
  const pending=await s.db.prepare(`SELECT id FROM delivery_messages WHERE target_id=? AND recipient_user_id='agent'
    AND channel='email' AND status='pending'`).bind(queued).first('id');
  assert.ok(pending);
  await ok(await s.call('approval-delegations/'+first.targetId+'/cancel',s.boss,{version:1,reason:'back'}));
  await delegate(s,s.boss,'agent');
  const fresh=await s.deliver(id,'agent');
  assert.notEqual(fresh,old);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM delivery_sink WHERE message_id=?').bind(pending).first('n'),0);
  assert.equal(await s.db.prepare(`SELECT count(*) n FROM surf_current_approval_mail
    WHERE target_id IN (?,?) AND recipient_user_id='agent'`).bind(id,queued).first('n'),2);
  assert.equal(await s.db.prepare(`SELECT count(*) n FROM delivery_messages
    WHERE target_id=? AND recipient_user_id='manager' AND channel='email'`).bind(id).first('n'),1);
  assert.equal((await s.call(path+'/decision',s.desk,{...approve,mail:old})).status,403);
  assert.equal((await ok(await s.call(path+'?mail='+fresh,s.desk))).request.mail,fresh);
  await ok(await s.call(path+'/decision',s.desk,{...approve,mail:fresh}));
  assert.equal((await s.read(id)).version,2);
});

test('receipt pins work even while unrouted, and incomplete selections block final approval',async t=>{
  const s=await setup(t,pilotApprovals);
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const id=await s.submit(starter),path='requests/'+id;
  const api='fulfillment-templates/trial-starter';
  const {template}=await ok(await s.call(api,s.admin));
  const tasks=template.tasks.map(x=>x.key==='peripheral'?{...x,key:'renamed'}:x);
  await ok(await s.call(api,s.admin,{revision:1,tasks},'PUT'));
  await ok(await s.call(path+'/route',s.desk,{version:1,approverId:'alternate-manager',reason:'desk'}));
  await ok(await s.call(path+'/decision',await s.login('alternate-manager'),{...approve,version:2}));
  assert.deepEqual((await s.db.prepare('SELECT task_key,template_revision FROM ticket_tasks WHERE request_id=? ORDER BY position')
    .bind(id).all()).results,[{task_key:'pc',template_revision:1},{task_key:'peripheral',template_revision:1}]);
  await s.db.prepare("UPDATE users SET manager_id='manager' WHERE id='requester'").run();
  for(const revision of [2,3]) {
    if(revision===3) await ok(await s.call(api,s.admin,{revision:2,tasks:[]},'PUT'));
    const blocked=await s.submit(starter);
    const result=await s.call('requests/'+blocked+'/decision',s.boss,approve);
    assert.equal(result.status,409);
    assert.equal((await result.json()).code,'TASKS_INCOMPLETE');
    assert.equal((await s.read(blocked)).ticket,null);
    assert.equal((await s.read(blocked)).version,1);
  }
});

test('returned application keeps edited answers, replays once and restarts with an independent alternate',async t=>{
  const s=await setup(t,pilotApprovals);
  const body={...zoom,itemId:'trial-copilot'};
  const id=await s.submit(body),path='requests/'+id;
  await ok(await s.call(path+'/decision',s.boss,{version:1,decision:'return',reason:'fix'}));
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const key=crypto.randomUUID();
  const resubmit=()=>s.call(path+'/resubmit',s.user,{version:2,answers:{...body.answers,reason:'edited'}},'POST',key).then(ok);
  await resubmit();
  assert.equal((await resubmit()).replay,true);
  const queue=await s.read(id,s.desk);
  assert.deepEqual(queue.answers,{});
  assert.deepEqual(queue.alternates.map(x=>x.id),['alternate-manager']);
  const assign=approverId=>s.call(path+'/route',s.desk,{version:queue.version,approverId,reason:'restore'});
  assert.equal((await assign('service-owner')).status,409);
  await ok(await assign('alternate-manager'));
  const next=await s.read(id);
  assert.equal(next.content_version,2);
  assert.equal(next.answers.reason,'edited');
  assert.deepEqual(next.route.steps.map(x=>x.approver_id),['alternate-manager','service-owner','platform-agent']);
  for(const [index,role] of ['alternate-manager','service-owner','platform-agent'].entries()){
    await ok(await s.call(path+'/decision',await s.login(role),{...approve,version:next.version+index}));
  }
  assert.ok((await s.read(id)).ticket);
});


test('Chrome desk assigns the dedicated alternate for Copilot and only the new approver can decide',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t,pilotApprovals);
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const id=await s.submit({...zoom,itemId:'trial-copilot'});
  for(const persona of ['agent','alternate-manager']) await browser(t,async({cdp,evaluate,until,go,rerender})=>{
    const click=selector=>evaluate(`document.querySelector('${selector}').click()`);
    const login=`[data-action="login"][data-id="${persona}"]`;
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('${login}')`);
    await click(login);
    if(persona==='agent'){
      await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
      await go('#requests?mode=routing');
    }
    await until(`!!document.querySelector('[data-open="${id}"]')`);
    await rerender(() => click('[data-open="'+id+'"]'));
    if(persona==='agent'){
      await until("!!document.querySelector('#catalog-route')");
      assert.deepEqual(await evaluate("[...document.querySelectorAll('#route-approver option')].map(x=>x.value).filter(Boolean)"),['alternate-manager']);
      await evaluate("document.querySelector('#route-approver').value='alternate-manager';document.querySelector('#route-reason').value='Independent'");
      await rerender(() => click('#catalog-route button'));
      await until("location.hash==='#requests?mode=routing'");
    } else {
      await until("!!document.querySelector('#catalog-decision')");
      await evaluate("document.querySelector('#approval-decision').value='approve';document.querySelector('#catalog-decision').requestSubmit()");
      await until("!document.querySelector('#catalog-decision') && document.body.innerText.includes('システム責任者の承認待ち')");
      assert.equal((await s.read(id,await s.login('service-owner'))).can_decide,true);
    }
  });
});


test('upgrade reconstructs receipt revisions, blocks historical partial work and replaces unbound delegate mail',async t=>{
  const dir=await temporary(t);
  // Use the generic latest-template flow to reproduce an old partial parent.
  const s=await setup(t,{contractorDemo:false,catalogOwners:{}},dir);
  await delegate(s,s.boss,'agent');
  const incomplete=await s.submit(starter),pending=await s.submit(starter);
  const api='fulfillment-templates/trial-starter';
  const {template}=await ok(await s.call(api,s.admin));
  await ok(await s.call(api,s.admin,{revision:1,tasks:template.tasks.filter(task=>task.key==='pc')},'PUT'));
  await ok(await s.call('requests/'+incomplete+'/decision',s.boss,approve));
  const parent=(await s.read(incomplete)).ticket.id;
  const child=await s.db.prepare('SELECT ticket_id FROM ticket_tasks WHERE request_id=?').bind(incomplete).first('ticket_id');
  assert.ok(child);
  const old=await s.deliver(pending,'agent');
  // Recreate pre-upgrade storage in this disposable company only.
  await s.db.batch([
    s.db.prepare("UPDATE delivery_messages SET dedupe_key=substr(dedupe_key,1,instr(dedupe_key,':grant:')-1) WHERE id=?").bind(old),
    ...['DROP TRIGGER surf_notify_delegate','DROP VIEW surf_grant_notices','DROP VIEW surf_valid_approval_messages','DROP VIEW surf_mail_stages',
      'DROP TRIGGER surf_pin_work','DROP TABLE surf_fulfillment_pins',
      "DELETE FROM local_migrations WHERE version='local-phase3-routing-v1'"].map(sql=>s.db.prepare(sql)),
  ]);
  await s.close();
  const next=await site(t,'alpha',settings,dir);
  const [desk,admin]=await Promise.all(['agent','admin'].map(next.login));
  const resolve=async id=>{
    const {ticket}=await ok(await next.call('tickets/'+id,desk));
    return next.call('tickets/'+id,desk,{version:ticket.version,status:'resolved',category:ticket.category,
      groupId:ticket.group_id,assigneeId:ticket.assignee_id,impact:ticket.impact,urgency:ticket.urgency,tags:''},'PATCH');
  };
  await ok(await resolve(child));
  const blocked=await resolve(parent);
  assert.equal(blocked.status,409);
  assert.equal((await blocked.json()).code,'TASKS_INCOMPLETE');
  await ok(await next.call('deliveries/process',admin,{automatic:true}));
  const fresh=await next.db.prepare("SELECT id FROM surf_current_approval_mail WHERE target_id=? AND recipient_user_id='agent'").bind(pending).first('id');
  assert.ok(fresh && fresh!==old);
  const decide=mail=>next.call('requests/'+pending+'/decision',desk,{...approve,mail});
  assert.equal((await decide(old)).status,403);
  await ok(await decide(fresh));
  assert.deepEqual((await next.db.prepare('SELECT template_revision FROM ticket_tasks WHERE request_id=?').bind(pending).all())
    .results.map(row=>row.template_revision),[1,1]);
});

test('draft submission and ordinary self-service use the same route and consume the review only once',async t=>{
  const {drafts,itemId,answers,input,path}=await import('./draft-helpers.mjs');
  const s=await drafts(t);
  const id=await s.create();
  const body=await s.review(id);
  const key=crypto.randomUUID();
  const send=()=>s.human(id,'/submit',body,key);
  assert.equal(await s.count('catalog_submissions'),0);
  const results=await Promise.all([send(),send()].map(p=>p.then(ok)));
  const rid=results[0].targetId;
  assert.equal(results[1].targetId,rid);
  assert.equal(results.filter(r=>!r.replay).length,1);
  assert.equal((await s.human(id,'/submit',body)).status,409);
  assert.equal(await s.count('catalog_submissions'),1);
  assert.equal(await s.count('surf_draft_payloads'),0);
  const audit=await s.db.prepare(`SELECT d.external_fields,o.actor_id,json_extract(o.detail,'$.draftId') draft
    FROM surf_request_drafts d JOIN operations o ON d.decision_event=o.event_id WHERE d.request_id=?`).bind(rid).first();
  assert.deepEqual(JSON.parse(audit.external_fields),['device','delivery']);
  assert.equal(audit.actor_id,'requester');
  assert.equal(audit.draft,id);
  const normal=(await ok(await s.call('requests',s.user,{itemId,revision:1,answers}))).targetId;
  const route=async target=>(await ok(await s.call('requests/'+target,s.user))).request.route.steps.map(step=>step.approver_id);
  assert.deepEqual(await route(rid),await route(normal));
  assert.deepEqual(await route(rid),['manager']);
  const status=await s.read(id);
  assert.equal(status.requestStatus,'awaiting_approval');
  assert.equal(status.requestId,rid);
  assert.ok(!status.fulfillmentStatus);
  const decide=()=>s.call('requests/'+rid+'/decision',s.boss,approve);
  const decision=await Promise.all([decide(),decide()]);
  assert.equal(decision.filter(r=>r.ok).length,1);
  await s.revise({title:'新しい申請'});
  assert.equal((await ok(await send())).targetId,rid);
  assert.equal((await ok(await s.machine(path,input))).id,id);
  const final=await s.read(id);
  assert.equal(final.requestStatus,'approved');
  assert.equal(final.fulfillmentStatus,'open');
  assert.doesNotMatch(JSON.stringify(final),/model-|000-1111|佐藤|manager|recipient|ticketId/);
  assert.equal(await s.count('delivery_events',"aggregate_id=? AND event_type='catalog.requested'",rid),1);
  assert.equal(await s.count('catalog_request_steps','request_id=?',rid),1);
  assert.equal(await s.count('tickets',"kind='request' AND parent_ticket_id IS NULL AND title LIKE '%PC貸与%'"),1);
});

test('Chrome checks draft corrections, approval and the released work ticket by role',{skip:!chromeAvailable},async t=>{
  const {drafts}=await import('./draft-helpers.mjs');
  const s=await drafts(t);
  const id=await s.create();
  let rid,ticket;
  for (const persona of ['requester','manager','agent']) await browser(t,async({cdp,evaluate,until,go,rerender,signIn})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    const click=async selector=>{
      await until(`!!document.querySelector('${selector}')`);
      await evaluate(`document.querySelector('${selector}').click()`);
    };
    await signIn(persona);
    if (persona==='requester') {
      await cdp.send('Emulation.setDeviceMetricsOverride',{width:375,height:850,deviceScaleFactor:1,mobile:false});
      await go('#catalog');
      await click('[data-action=request-drafts]');
      await click('[data-draft]');
      await until("!!document.querySelector('#personal-draft [name=device]')");
      assert.equal(await evaluate(`(()=>{
        const f=document.querySelector('#personal-draft');
        if(!f.elements.subject.readOnly || f.elements.device.value!=='model-A') return false;
        f.elements.phone.value='000-1111';
        f.elements.start.value='2029-01-03';
        f.elements.device.value='model-B';
        f.requestSubmit();
        return true;
      })()`),true);
      await until("!!document.querySelector('[data-submit-draft]')");
      assert.equal(await evaluate("document.querySelector('#personal-draft del').textContent"),'model-A');
      assert.ok(await evaluate("document.querySelector('dialog[open]').scrollWidth<=document.querySelector('dialog[open]').clientWidth+1"));
      assert.equal((await s.read(id)).status,'draft');
      await rerender(() => click('[data-submit-draft]'));
      await until("location.hash.startsWith('#request/') && document.body.innerText.includes('model-B')");
      rid=(await s.read(id)).requestId;
      assert.ok(rid);
    } else if (persona==='manager') {
      await go(`#request/${rid}`);
      await until("!!document.querySelector('#catalog-decision')");
      assert.ok(await evaluate("document.body.innerText.includes('model-B') && !document.body.innerText.includes('model-A')"));
      await evaluate("document.querySelector('#approval-decision').value='approve';document.querySelector('#catalog-decision').requestSubmit()");
      await until("!document.querySelector('#catalog-decision') && document.body.innerText.includes('承認済み')");
      ticket=await s.db.prepare('SELECT ticket_id FROM catalog_requests WHERE id=?').bind(rid).first('ticket_id');
      assert.ok(ticket);
    } else {
      await go(`#tickets?id=${ticket}`);
      await until("document.body.innerText.includes('model-B')");
      assert.equal(await evaluate("document.body.innerText.includes('model-A') || !!document.querySelector('[data-action=request-drafts]')"),false);
    }
  });
});
