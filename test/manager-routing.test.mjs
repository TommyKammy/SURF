import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {publishContractors} from '../local/contractor-demo.mjs';

const start={itemId:'contract-start',revision:1,answers:{
  subject:'Private contractor',dept:'Sample',supervisor:'Synthetic',start:'2028-01-01',end:'2028-06-30',pesv:true}};
const end={itemId:'contract-end',revision:1,answers:{
  subject:'Private contractor',target:'example-123',end:'2028-06-30',reason:'End of contract'}};
const assignment={version:1,approverId:'service-owner',reason:'Synthetic alternate'};
const config={approvers:['manager','service-owner'],managerAlternates:['service-owner','platform-agent','agent','requester']};
async function setup(t,options={},dir=false) {
  const s=await site(t,'alpha',{...config,...options},dir);
  const [owner,desk,admin,boss,alternate,platform]=await Promise.all(
    ['requester','agent','admin','manager','service-owner','platform-agent'].map(s.login));
  await publishContractors((path,data)=>s.call(path,admin,data).then(ok));
  const manager=id=>s.db.prepare("UPDATE users SET manager_id=? WHERE id='requester'").bind(id).run();
  await manager(null);
  const send=(body=start,key=crypto.randomUUID())=>s.call('requests',owner,body,'POST',key).then(ok);
  return {...s,owner,desk,admin,boss,alternate,platform,manager,send};
}
const choose=(s,path,body=assignment,key=crypto.randomUUID())=>s.call(path+'/route',s.desk,body,'POST',key);
const read=async(s,path,user=s.owner)=>(await ok(await s.call(path,user))).request;
const decide=(s,path,user,version,decision='approve')=>s.call(path+'/decision',user,{version,decision,reason:'Test'});
const count=(s,id)=>s.db.prepare('SELECT count(*) n FROM catalog_requests WHERE id=?').bind(id).first('n');

test('a held request keeps its receipt and form, exposes only metadata to the desk, then goes through both approvals',async t=>{
  const s=await setup(t);
  assert.equal((await s.call('requests',s.owner,{...start,answers:{...start.answers,pesv:false}})).status,400);
  const key=crypto.randomUUID();
  const {targetId:id}=await s.send(start,key);
  const path='requests/'+id;
  assert.equal((await s.send(start,key)).targetId,id);
  assert.equal(await count(s,id),0);
  assert.equal(await s.db.prepare("SELECT count(*) n FROM delivery_events WHERE aggregate_id=?").bind(id).first('n'),0);
  const held=await read(s,path);
  assert.equal(held.state,'routing');
  assert.equal(held.answers.subject,start.answers.subject);
  assert.equal(held.can_cancel,true);
  assert.deepEqual(held.alternates,[]);
  const desk=await read(s,path,s.desk);
  assert.deepEqual(desk.answers,{});
  assert.deepEqual(desk.alternates.map(a=>a.id),['service-owner']);
  for(const [actor,mode] of [[s.owner,'mine'],[s.desk,'routing'],[s.admin,'all']]){
    assert.equal((await ok(await s.call('requests?mode='+mode,actor))).requests[0].id,id);
  }
  for(const actor of [s.platform,s.boss,s.alternate]){
    assert.equal((await s.call(path,actor)).status,404);
    assert.equal((await s.call('requests?mode=routing',actor)).status,403);
  }
  assert.equal((await decide(s,path,s.admin,1)).status,404);
  assert.equal((await s.call(path+'/route',s.owner,assignment)).status,403);
  assert.equal((await choose(s,path,{...assignment,reason:'  '})).status,400);
  for(const approverId of ['manager','agent','requester','platform-agent','admin']){
    assert.equal((await choose(s,path,{...assignment,approverId})).status,409);
  }
  const token=crypto.randomUUID();
  await ok(await choose(s,path,assignment,token));
  assert.equal((await ok(await choose(s,path,assignment,token))).replay,true);
  assert.equal((await s.send(start,key)).targetId,id);
  const active=await read(s,path);
  assert.equal(active.version,2);
  assert.equal(active.state,'manager');
  assert.equal(active.ticket,null);
  assert.deepEqual(active.answers,held.answers);
  assert.deepEqual(active.route.steps.map(step=>step.approver_id),['service-owner','platform-agent']);
  assert.equal(active.manual_route.reason,undefined);
  assert.equal((await read(s,path,s.admin)).manual_route.reason,assignment.reason);
  assert.equal((await s.call(path,s.desk)).status,404);
  assert.equal((await ok(await s.call('requests?mode=routing',s.desk))).requests.length,0);
  assert.equal((await s.call(path+'/cancel',s.owner,{version:1})).status,409);
  await ok(await s.call('deliveries/process',s.admin,{automatic:true}));
  const sent=await s.db.prepare("SELECT DISTINCT recipient_user_id FROM delivery_messages WHERE target_id=? AND status='delivered'").bind(id).all();
  assert.ok(sent.results.some(row=>row.recipient_user_id==='service-owner'));
  assert.equal((await decide(s,path,s.owner,2)).status,403);
  await ok(await decide(s,path,s.alternate,2));
  assert.equal((await read(s,path)).ticket,null);
  await ok(await decide(s,path,s.platform,3));
  const approved=await read(s,path);
  assert.equal(approved.state,'approved');
  assert.equal(await s.db.prepare('SELECT group_id FROM tickets WHERE id=?').bind(approved.ticket.id).first('group_id'),'platform');
  assert.equal((await s.db.prepare("SELECT manager_id FROM users WHERE id='requester'").first()).manager_id,null);
});

test('cancelled, rejected and concurrently assigned receipts cannot start duplicate work',async t=>{
  const s=await setup(t);
  const path='requests/'+(await s.send(end)).targetId;
  const token=crypto.randomUUID();
  const cancel=()=>s.call(path+'/cancel',s.owner,{version:1},'POST',token).then(ok);
  await cancel();
  assert.equal((await cancel()).replay,true);
  assert.equal((await choose(s,path)).status,404);
  assert.equal((await read(s,path)).state,'cancelled');
  const {targetId:id}=await s.send(end);
  const next='requests/'+id;
  const pair=await Promise.all([choose(s,next),choose(s,next)]);
  assert.equal(pair.filter(r=>r.ok).length,1);
  assert.equal(await count(s,id),1);
  await ok(await decide(s,next,s.alternate,2,'reject'));
  assert.equal((await read(s,next)).ticket,null);
  assert.equal((await read(s,next)).state,'rejected');
});

test('a restored manager takes precedence and routing rechecks current desk membership and company boundaries',async t=>{
  const s=await setup(t,{managerAlternates:[]});
  const path='requests/'+(await s.send(end)).targetId;
  assert.deepEqual((await read(s,path,s.desk)).alternates,[]);
  const other=await site(t,'bravo',config);
  assert.equal((await other.call(path,await other.login('admin'))).status,404);
  await s.manager('manager');
  assert.equal((await choose(s,path)).status,409);
  assert.deepEqual((await read(s,path,s.desk)).alternates.map(a=>a.id),['manager']);
  const restored={...assignment,approverId:'manager'};
  await s.db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.ok(!(await choose(s,path,restored)).ok);
  await ok(await s.call(path+'/route',s.admin,restored));
  assert.equal((await read(s,path,s.boss)).can_decide,true);
  const normal='requests/'+(await s.send(end)).targetId;
  assert.equal((await read(s,normal)).version,1);
  await ok(await decide(s,normal,s.boss,1));
  await ok(await decide(s,normal,s.platform,2));
  assert.equal((await read(s,normal)).state,'approved');
});

test('pending cases survive restart, with current alternate eligibility and no deactivated recipients',async t=>{
  const dir=await temporary(t);
  const s=await setup(t,{},dir);
  const path='requests/'+(await s.send()).targetId;
  await s.db.prepare("UPDATE users SET active=0 WHERE id='service-owner'").run();
  assert.equal((await choose(s,path)).status,409);
  await s.close();
  const next=await site(t,'alpha',{managerAlternates:['manager']},dir);
  const desk=await next.login('agent');
  assert.deepEqual((await read(next,path,desk)).alternates.map(a=>a.id),['manager']);
  await ok(await next.call(path+'/route',desk,{...assignment,approverId:'manager'}));
  assert.equal((await read(next,path,await next.login('requester'))).state,'manager');
});

test('Chrome separates requester, routing desk and assigned approver views',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const {targetId:id}=await s.send();
  for(const persona of ['requester','agent','service-owner']) await browser(t,async({cdp,evaluate,until})=>{
    const click=selector=>evaluate(`document.querySelector('${selector}').click()`);
    const login=`[data-action="login"][data-id="${persona}"]`;
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('${login}')`);
    await click(login);
    if(persona==='service-owner') {
      await until(`!!document.querySelector('[data-open="${id}"]')`);
      await click('[data-open="'+id+'"]');
      await until("!!document.querySelector('#catalog-decision')");
      assert.ok(await evaluate("document.body.innerText.includes('Private contractor')"));
      assert.ok(!await evaluate("document.body.innerText.includes('Synthetic alternate')"));
      return;
    }
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    if(persona==='requester'){
      await cdp.send('Emulation.setDeviceMetricsOverride',{width:375,height:812,deviceScaleFactor:1,mobile:true});
      const receipt='.portal-request a[href="#request/'+id+'"]';
      const row=`document.querySelector('${receipt}').closest('li')`;
      const text=await evaluate(row+'.innerText');
      for(const label of ['受付番号',id,'窓口対応中','操作不要']) assert.ok(text.includes(label),text);
      assert.ok(!text.includes('再申請する'));
      assert.ok(await evaluate(row+'.scrollWidth <= '+row+'.clientWidth'));
      await click(receipt);
      await until("document.body.innerText.includes('まだ承認されていません')");
    }
    await evaluate("location.hash='#requests'");
    if(persona==='agent'){
      await until(`!!document.querySelector('[href="#requests?mode=routing"]')`);
      await click('[href="#requests?mode=routing"]');
    }
    await until(`!!document.querySelector('[data-open="${id}"]')`);
    await click('[data-open="'+id+'"]');
    await until("document.body.innerText.includes('まだ承認されていません')");
    assert.equal(await evaluate("!!document.querySelector('#catalog-decision,[data-request-attachments]')"),false);
    if(persona==='requester'){
      assert.ok(!await evaluate("!!document.querySelector('#catalog-route,[href=\"#requests?mode=routing\"]')"));
      assert.ok(await evaluate("document.body.innerText.includes('Private contractor')"));
      return;
    }
    assert.ok(!await evaluate("document.body.innerText.includes('Private contractor')"));
    await evaluate("document.querySelector('#route-approver').value='service-owner'");
    await evaluate("document.querySelector('#route-reason').value='Synthetic alternate'");
    await click('#catalog-route button');
    await until(`location.hash==='#requests?mode=routing' && !document.querySelector('[data-open="${id}"]')`);
  });
});

test('a returned request requires fresh approvals and a restored directory overrides the manual nomination',async t=>{
  const s=await setup(t);
  const path='requests/'+(await s.send()).targetId;
  await ok(await choose(s,path));
  await ok(await decide(s,path,s.alternate,2,'return'));
  const resubmit=version=>s.call(path+'/resubmit',s.owner,{version,answers:{...start.answers,dept:'Updated'}});
  await ok(await resubmit(3));
  const next=await read(s,path);
  assert.equal(next.content_version,2);
  assert.equal(next.ticket,null);
  assert.equal(next.route.effective_approver_id,'service-owner');
  assert.equal(next.answers.dept,'Updated');
  await ok(await decide(s,path,s.alternate,4,'return'));
  await s.manager('manager');
  await ok(await resubmit(5));
  assert.equal((await read(s,path)).route.effective_approver_id,'manager');
  assert.ok(!(await decide(s,path,s.alternate,6)).ok);
  await ok(await decide(s,path,s.boss,6));
  await ok(await decide(s,path,s.platform,7));
  assert.equal((await read(s,path)).state,'approved');
});

test('portal shows only the requester’s receipt until assignment or cancellation',async t=>{
  const s=await setup(t);
  const portal=async (user=s.owner)=>ok(await s.call('home/portal',user));
  const before=await portal();
  const {targetId:id}=await s.send();
  const path='requests/'+id;
  const home=await portal();
  assert.equal(home.waiting,before.waiting);
  assert.equal(home.total,before.total+1);
  const own=home.items.filter(row=>row.id===id);
  assert.equal(own.length,1);
  assert.deepEqual(own[0].next,{step:'routing',from:null,stage:null});
  assert.equal(own[0].number,id);
  assert.equal(own[0].link,'#request/'+id);
  assert.equal(own[0].waiting,false);
  assert.doesNotMatch(JSON.stringify(own),/Private contractor|supervisor|reason/);
  assert.ok(!(await portal(s.desk)).items.some(row=>row.id===id));
  await ok(await s.call(path+'/cancel',s.owner,{version:1}));
  assert.equal((await portal()).total,before.total);
});

test('portal replaces a returned task with a single routing receipt on resubmission, then shows approval',async t=>{
  const s=await setup(t);
  await s.manager('manager');
  const {targetId:id}=await s.send();
  const path='requests/'+id;
  const portal=async()=>ok(await s.call('home/portal',s.owner));
  const initial=await portal();
  const check=async (step,waiting)=>{
    const home=await portal();
    assert.equal(home.total,initial.total);
    assert.equal(home.waiting,initial.waiting+Number(waiting));
    assert.deepEqual(home.items.filter(x=>x.id===id).map(x=>[x.next.step,x.waiting]),[[step,waiting]]);
  };
  await ok(await decide(s,path,s.boss,1,'return'));
  await check('returned',true);
  await s.manager(null);
  await ok(await s.call(path+'/resubmit',s.owner,{version:2,answers:{...start.answers,dept:'Updated'}}));
  await check('routing',false);
  assert.ok(!(await ok(await s.call('inbox',s.owner))).items.some(x=>x.targetId===id && x.actionRequired));
  await ok(await choose(s,path,{...assignment,version:3}));
  await check('approval',false);
});
