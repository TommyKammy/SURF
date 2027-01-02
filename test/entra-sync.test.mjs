import assert from 'node:assert/strict';
import {test} from 'node:test';
import {site,ok,temporary,browser} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fanoutDeliveryEvents,processDeliveryMessages} from './incident-delivery-helpers.mjs';
import {publishContractors} from '../local/contractor-demo.mjs';

const config={approvers:['manager','service-owner'],managerAlternates:['service-owner'],
  entraLinks:{employee:'requester',boss:'manager',next:'service-owner',desk:'agent',infra:'platform-agent',root:'admin'}};
const employee={externalId:'employee',department:'開発',managerExternalId:'next',active:true};
const contract={itemId:'contract-end',revision:1,answers:{subject:'Synthetic',target:'TEST-1',end:'2028-01-01',reason:'Test'}};
const endpoint='directory-sync/entra';
const batch=(users=[employee],revision=1)=>({company:'alpha',users,revision,dryRun:true});
async function setup(t,dir=false) {
  const s=await site(t,'alpha',config,dir);
  const [admin,desk,owner]=await Promise.all(['admin','agent','requester'].map(s.login));
  await publishContractors((path,body)=>s.call(path,admin,body).then(ok));
  const send=async()=> 'requests/'+(await ok(await s.call('requests',await s.login('requester'),contract))).targetId;
  const sync=(body,key=crypto.randomUUID())=>s.call(endpoint,admin,body,'POST',key);
  const apply=async body=>ok(await sync({...body,preview:(await ok(await sync(body))).preview,dryRun:false}));
  const read=async(path,actor=admin)=>(await ok(await s.call(path,actor))).request;
  const route=(path,version,approverId='service-owner')=>s.call(path+'/route',desk,{version,approverId,reason:'Confirmed'});
  const decide=async(path,version,role)=>s.call(path+'/decision',await s.login(role),{version,decision:'approve'});
  const person=id=>s.db.prepare('SELECT id,version,active,manager_id,department FROM users WHERE id=?').bind(id).first();
  return {...s,admin,owner,desk,send,sync,apply,read,route,decide,person};
}

test('preview, replay, stale revisions, no-op resync and stale directory protection',async t=>{
  const s=await setup(t);
  const before=await s.person('requester');
  const trial=await ok(await s.sync(batch()));
  assert.deepEqual(await s.person('requester'),before);
  assert.equal(trial.changed,1);
  const key=crypto.randomUUID();
  const input={...batch(),dryRun:false,preview:trial.preview};
  assert.equal((await ok(await s.sync(input,key))).held,0);
  assert.equal((await ok(await s.sync(input,key))).replay,true);
  const applied=await s.person('requester');
  assert.deepEqual(applied,{...before,version:before.version+1,department:'開発',manager_id:'service-owner'});
  assert.equal((await s.sync(input)).status,409);
  assert.equal((await s.apply(batch([employee],2))).changed,0);
  assert.deepEqual(await s.person('requester'),applied);
  const third=batch([{...employee,department:'購買'}],3);
  const {preview}=await ok(await s.sync(third));
  await s.db.prepare("UPDATE users SET version=version+1 WHERE id='requester'").run();
  assert.equal((await s.sync({...third,dryRun:false,preview})).status,409);
  assert.equal(await s.db.prepare("SELECT COUNT(*) n FROM departments WHERE title='開発'").first('n'),1);
});

test('a later sync does not link an erased person again',async t=>{
  const s=await setup(t);
  await s.db.prepare(`UPDATE users SET name='削除済みの利用者',email=NULL,job_title=NULL,department=NULL,manager_id=NULL,active=0,issuer='urn:surf:deleted',subject=id
    WHERE id='platform-agent'`).run();
  await s.apply(batch());
  const bound=(await s.db.prepare('SELECT user_id FROM surf_entra_bindings').all()).results.map(row=>row.user_id);
  assert.ok(bound.includes('requester'));
  assert.ok(!bound.includes('platform-agent'));
});

test('a transfer revokes stale decisions, attachments and queued delivery and keeps the original receipt',async t=>{
  const s=await setup(t);
  const path=await s.send();
  const id=path.split('/')[1];
  await fanoutDeliveryEvents(s.db);
  const old=await s.db.prepare("SELECT id FROM delivery_messages WHERE target_id=? AND recipient_user_id='manager'").bind(id).first();
  assert.ok(old);
  assert.equal((await s.apply(batch())).held,1);
  const boss=await s.login('manager');
  assert.equal((await s.call(path,boss)).status,404);
  assert.equal((await s.call(path+'/attachments',boss)).status,404);
  assert.equal((await ok(await s.call('requests?mode=approval',boss))).requests.length,0);
  assert.ok(!(await s.decide(path,1,'manager')).ok);
  await processDeliveryMessages(s.db);
  assert.equal(await s.db.prepare('SELECT COUNT(*) n FROM delivery_sink WHERE message_id=?').bind(old.id).first('n'),0);
  const held=await s.read(path,s.desk);
  assert.equal(held.state,'routing');
  assert.deepEqual(held.alternates.map(a=>a.id),['service-owner']);
  assert.equal((await s.route(path,1)).status,409);
  await ok(await s.route(path,held.version));
  const current=await s.read(path,await s.login('requester'));
  assert.equal(current.id,id);
  assert.equal(current.content_version,2);
  assert.equal(current.answers.target,'TEST-1');
  assert.equal(current.route.effective_approver_id,'service-owner');
  await ok(await s.decide(path,current.version,'service-owner'));
  await ok(await s.decide(path,current.version+1,'platform-agent'));
  assert.equal((await s.read(path)).state,'approved');
});

test('manager deactivation clears direct reports including omitted records and invalidates an active session',async t=>{
  const s=await setup(t);
  const path=await s.send(), boss=await s.login('manager');
  const result=await s.apply(batch([{externalId:'boss',active:false,managerExternalId:null,department:'総務'}]));
  assert.equal(result.disabled,1);
  assert.equal(result.held,1);
  assert.equal((await s.person('requester')).manager_id,null);
  assert.equal((await s.call('me',boss)).status,401);
  assert.equal((await s.read(await s.send())).state,'routing');
  const held=await s.read(path);
  await ok(await s.call(path+'/cancel',await s.login('requester'),{version:held.version}));
  assert.equal((await s.read(path)).state,'cancelled');
  assert.equal((await s.call(path+'/route',s.admin,{version:held.version,approverId:'service-owner',reason:'Stale'})).ok,false);
});

test('late manager loss forces fresh decisions, alternate removal on restart puts the case back on hold',async t=>{
  const dir=await temporary(t);
  const s=await setup(t,dir);
  const path=await s.send();
  await ok(await s.decide(path,1,'manager'));
  const result=await s.apply(batch([{...employee,managerExternalId:'absent'}]));
  assert.equal(result.warnings[0].code,'MANAGER_UNAVAILABLE');
  assert.ok(!(await s.decide(path,2,'platform-agent')).ok);
  const {version}=await s.read(path);
  await ok(await s.route(path,version));
  assert.equal((await s.read(path)).route.current_index,0);
  await s.close();
  const next=await site(t,'alpha',{...config,managerAlternates:[]},dir);
  const old=await next.login('service-owner');
  assert.equal((await next.call(path,old)).status,404);
  const {request}=await ok(await next.call(path,await next.login('agent')));
  assert.equal(request.state,'routing');
  assert.deepEqual(request.alternates,[]);
});

test('company, operator, attribute, manager cycle and simultaneous sync checks',async t=>{
  const s=await setup(t);
  assert.equal((await s.call(endpoint,s.desk,batch())).status,403);
  const other=await site(t,'beta',config);
  assert.equal((await other.call(endpoint,await other.login('admin'),batch())).status,400);
  for(const users of [[employee,employee],[{...employee,role:'admin'}],[{...employee,externalId:'root'}],
      [{...employee,managerExternalId:undefined}],[{...employee,managerExternalId:'employee'}],
      [{...employee,externalId:'boss'}, {...employee,externalId:'next',managerExternalId:'boss'}]]){
    assert.equal((await s.sync(batch(users))).status,400);
  }
  const {preview}=await ok(await s.sync(batch()));
  const run=()=>s.sync({...batch(),dryRun:false,preview});
  assert.deepEqual((await Promise.all([run(),run()])).map(r=>r.status).sort(),[200,409]);
});

test('Chrome admin previews a change before applying it to the company directory',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await browser(t,async({cdp,evaluate,until})=>{
    const click=selector=>evaluate(`document.querySelector('${selector}').click()`);
    await cdp.send('Page.navigate',{url:s.origin});
    await until("!!document.querySelector('[data-action=login][data-id=admin]')");
    await click('[data-action=login][data-id=admin]');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate("location.hash='#users'");
    await until("!!document.querySelector('[data-action=entra-sync]')");
    await click('[data-action=entra-sync]');
    await until("!!document.querySelector('#entra-preview textarea')");
    await evaluate(`document.querySelector('#entra-preview textarea').value=${JSON.stringify(JSON.stringify([employee]))}`);
    await click('#entra-preview button');
    await until("document.querySelector('#entra-apply')?.innerText.includes('開発')");
    assert.equal((await s.person('requester')).department,'総務');
    await click('#entra-apply button');
    await until("!document.querySelector('dialog[open]') && document.querySelector('#main').innerText.includes('開発')");
    assert.equal((await s.person('requester')).manager_id,'service-owner');
  });
});

test('department-only change invalidates old messages even when the next approver is the same',async t=>{
  const s=await setup(t);
  const path=await s.send(), id=path.split('/')[1];
  await fanoutDeliveryEvents(s.db);
  const old=await s.db.prepare("SELECT id FROM delivery_messages WHERE target_id=? AND recipient_user_id='manager' AND channel='email'").bind(id).first('id');
  assert.ok(old);
  assert.equal((await s.apply(batch([{...employee,managerExternalId:'boss'}]))).held,1);
  await ok(await s.route(path,(await s.read(path)).version,'manager'));
  await fanoutDeliveryEvents(s.db);
  await processDeliveryMessages(s.db);
  const sent=(await s.db.prepare(`SELECT m.id FROM delivery_messages m JOIN delivery_sink d ON d.message_id=m.id
    WHERE m.target_id=? AND m.recipient_user_id='manager' AND m.channel='email'`).bind(id).all()).results;
  assert.equal(sent.length,1);
  assert.notEqual(sent[0].id,old);
});

test('deactivating the applicant blocks a pending decision and prevents any work ticket',async t=>{
  const s=await setup(t);
  const path=await s.send();
  await s.apply(batch([{...employee,active:false}]));
  assert.ok(!(await s.decide(path,1,'manager')).ok);
  assert.equal((await s.read(path)).ticket,null);
  assert.equal((await s.call('me',s.owner)).status,401);
});
