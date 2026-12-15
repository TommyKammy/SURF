import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fanoutDeliveryEvents,processDeliveryMessages} from './incident-delivery-helpers.mjs';
import {companyOptions} from '../local/company.mjs';

const contacts={'人事':{email:'hr@alpha.example.test',owner:'agent'}};
const input={title:'Private case',description:'Personal details',intakeVersion:'1',topic:'app',application:'SmartHR',
  impact:2,urgency:2,classification:'ソフトウェア',subcategory:'Office',item:'Excel'};
async function setup(t,config={},persist=false) {
  const s=await site(t,'alpha',{intake:true,contacts,...config},persist);
  const [user,agent,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const create=async (params={},actor=user,key)=> (await ok(await s.call('tickets',actor,{...input,...params},'POST',key))).ticket;
  const read=async (id,actor=user)=>(await ok(await s.call('tickets/'+id,actor))).ticket;
  const drain=()=>s.call('deliveries/process',admin,{automatic:true,limit:100}).then(ok);
  const mail=async id=>(await s.db.prepare(`SELECT m.*,s.body AS receipt FROM delivery_messages m
    LEFT JOIN delivery_sink s ON s.message_id=m.id WHERE m.event_id=?`).bind('incident-guidance:'+id).all()).results;
  return {...s,user,admin,agent,create,read,drain,mail};
}

test('only requester receives one department guide and the receipt resolves once, including proxy intake',async t=>{
  const s=await setup(t,{proxies:{admin:['requester']}});
  const key=crypto.randomUUID();
  const ticket=await s.create({onBehalfOf:'requester'},s.admin,key);
  assert.equal((await s.create({onBehalfOf:'requester'},s.admin,key)).id,ticket.id);
  assert.equal(ticket.intake.contact,contacts.人事.email);
  assert.equal(ticket.status,'open');
  await Promise.all([fanoutDeliveryEvents(s.db),fanoutDeliveryEvents(s.db)]);
  assert.equal((await s.read(ticket.id)).status,'open');
  await Promise.all([processDeliveryMessages(s.db),processDeliveryMessages(s.db)]);
  await s.drain();
  const next=await s.read(ticket.id);
  assert.equal(next.status,'resolved');
  assert.equal(next.incident_state,'resolved');
  assert.equal(next.assignee_id,'agent');
  assert.equal(next.guidance_delivered,true);
  assert.equal(next.version,ticket.version+1);
  const messages=await s.mail(ticket.id);
  assert.equal(messages.length,1);
  assert.equal(messages[0].address,'requester@alpha.example.test');
  assert.match(messages[0].receipt,/人事.*\n.*hr@alpha.example.test/);
  assert.doesNotMatch(messages[0].receipt,/Private case|Personal details/);
  await ok(await s.call('tickets/'+ticket.id+'/replies',s.user,{body:'More help',visibility:'public'}));
  await s.drain();
  assert.equal((await s.read(ticket.id)).status,'open');
  assert.equal((await s.mail(ticket.id)).length,1);
});

test('failure leaves the case open and retry resolves only with a single delivered receipt',async t=>{
  const s=await setup(t);
  const {id}=await s.create();
  await fanoutDeliveryEvents(s.db);
  await processDeliveryMessages(s.db,{maxAttempts:1,transport:async()=>{throw new Error('offline')}});
  const [message]=await s.mail(id);
  assert.equal(message.status,'failed');
  assert.equal(message.receipt,null);
  assert.equal((await s.read(id)).status,'open');
  await ok(await s.call('deliveries/events/'+message.event_id+'/retry',s.admin,{}));
  await s.drain();
  await s.drain();
  assert.equal((await s.read(id)).status,'resolved');
  assert.equal((await s.mail(id)).filter(m=>m.receipt).length,1);
});

test('reply, manual acceptance, disabled owner and missing destination block obsolete guidance',async t=>{
  const s=await setup(t);
  const ids=[];
  for(let i=0;i<4;i++)ids.push((await s.create()).id);
  await fanoutDeliveryEvents(s.db);
  await ok(await s.call('tickets/'+ids[0]+'/replies',s.user,{visibility:'public',body:'Please investigate'}));
  await ok(await s.call('tickets/'+ids[1]+'/accept',s.agent,{}));
  await s.db.prepare("UPDATE delivery_destinations SET active=0 WHERE user_id='requester' AND channel='email'").run();
  await s.drain();
  for(const id of ids) {
    assert.equal((await s.read(id)).status,'open');
    assert.equal((await s.mail(id))[0].receipt,null);
  }
  await s.db.prepare("UPDATE delivery_destinations SET active=1 WHERE user_id='requester' AND channel='email'").run();
  for(const id of ids.slice(0,2))await ok(await s.call('deliveries/events/incident-guidance:'+id+'/retry',s.admin,{}));
  await s.drain();
  for(const id of ids.slice(0,2))assert.equal((await s.mail(id))[0].receipt,null);
  await s.db.prepare("UPDATE users SET active=0 WHERE id='agent'").run();
  const {id}=await s.create();
  await s.drain();
  assert.equal((await s.read(id)).status,'open');
  assert.deepEqual(await s.mail(id),[]);
});

test('a changed contact on restart cannot be used for a previous guide',async t=>{
  const dir=await temporary(t);
  const s=await setup(t,{},dir);
  const {id}=await s.create();
  await fanoutDeliveryEvents(s.db);
  await s.close();
  const next=await setup(t,{contacts:{人事:{email:'new@example.test',owner:'agent'}}},dir);
  await next.drain();
  assert.equal((await next.read(id)).status,'open');
  assert.equal((await next.mail(id))[0].receipt,null);
});

test('invalid mock contacts and malformed classification trees are rejected at launch',()=>{
  for(const options of [{contacts:{人事:{owner:'agent',email:'invalid'}}},{contacts:{人事:{owner:'agent',email:'hr@external.org'}}},
      {classificationTree:{}},{classificationTree:{A:{B:['C','C']}}},{classificationTree:{A:{B:'C'}}}])
    assert.throws(()=>companyOptions({id:'alpha',intake:true,...options}),/Invalid SURF intake/);
});

test('a reply during transport cancels guidance before the sink and leaves the ticket for staff',async t=>{
  const s=await setup(t);
  const {id}=await s.create();
  await fanoutDeliveryEvents(s.db);
  let called=false;
  await processDeliveryMessages(s.db,{transport:async m=>{
    if(m.event_id==='incident-guidance:'+id) {
      called=true;
      await ok(await s.call('tickets/'+id+'/replies',s.user,{visibility:'public',body:'Already contacted them'}));
    }
    return {};
  }});
  assert.equal(called,true);
  assert.equal((await s.read(id)).incident_state,'replied');
  assert.equal((await s.mail(id))[0].receipt,null);
});

test('retired paths survive two releases, unrelated edits and explicit reclassification with audit history',async t=>{
  const dir=await temporary(t);
  const s=await setup(t,{contacts:{}},dir);
  const {id,intake}=await s.create();
  await s.close();
  const next=await setup(t,{classificationTree:{ソフトウェア:{Office:['Word','OneNote']},機器:{PC:[]}}},dir);
  const path='tickets/'+id;
  const {version}=await ok(await next.call('incident-options',next.agent));
  assert.notEqual(version,'1');
  assert.equal((await next.call('tickets',next.user,input)).status,400);
  assert.equal((await next.call('tickets',next.user,{...input,intakeVersion:version})).status,400);
  const prior=await next.read(id,next.agent);
  assert.deepEqual(prior.intake,intake);
  const patch={version:prior.version,status:'open',category:prior.category,groupId:'helpdesk',
    assigneeId:null,impact:2,urgency:2,tags:'checked'};
  const reclass={intakeVersion:version,classification:'ソフトウェア',subcategory:'Office',item:'OneNote'};
  const update=(body,actor=next.agent,key)=>next.call(path,actor,{...patch,...body},'PATCH',key);
  assert.equal((await update(reclass,next.user)).status,403);
  for(const change of [{item:'Excel'},{item:''},{classification:'機器'},{intakeVersion:'1'}])
    assert.equal((await update({...reclass,...change})).status,400);
  await ok(await update({}));
  assert.equal((await update(reclass)).status,409);
  const unchanged=await next.read(id);
  assert.deepEqual(unchanged.intake,intake);
  assert.equal(unchanged.classification,undefined);
  patch.version=unchanged.version;
  const key=crypto.randomUUID();
  await ok(await update(reclass,next.agent,key));
  assert.equal((await ok(await update(reclass,next.agent,key))).replay,true);
  const changed=await next.read(id);
  assert.deepEqual(changed.intake,intake);
  assert.deepEqual(changed.classification,{version,path:['ソフトウェア','Office','OneNote']});
  const audit=await next.db.prepare(`SELECT detail FROM operations WHERE target_id=? AND action='ticket.update'
    AND json_type(detail,'$.classification') IS NOT NULL`).bind(id).all();
  assert.equal(audit.results.length,1);
  const details=JSON.parse(audit.results[0].detail);
  assert.deepEqual(details.fromClassification.path,intake.path);
  assert.deepEqual(details.classification,changed.classification);
  await next.close();
  const newer=await setup(t,{classificationTree:{新分類:{}}},dir);
  assert.deepEqual((await newer.read(id)).classification,changed.classification);
  assert.deepEqual((await newer.read(id)).intake,intake);
});

test('Chrome shows the department contact, delivery and both classifications to the appropriate roles',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const {id}=await s.create();
  await s.drain();
  for(const who of ['agent','requester']) await browser(t,async({cdp,evaluate,until})=>{
    const click=selector=>evaluate(`document.querySelector('${selector}').click()`);
    const set=(name,value)=>evaluate(`(() => {
      const field=document.querySelector('#manage-ticket [name=${name}]');
      field.value=${JSON.stringify(value)};
      field.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    const login='[data-action="login"][data-id="'+who+'"]';
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('${login}')`);
    await click(login);
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate(`location.hash='#ticket/${id}'`);
    await until("!!document.querySelector('[data-contact]')");
    await until("document.querySelector('[data-sla-ticket]')?.innerText.includes('担当部門の案内で自動解決（対象外）')");
    assert.match(await evaluate("document.querySelector('[data-contact]').innerText"),/hr@alpha.example.test.*配送しました/);
    if(who==='agent') {
      await click('[data-action=manage-ticket]');
      await until("!!document.querySelector('[data-change-classification]')");
      await click('[data-change-classification]');
      await set('classification','ソフトウェア');
      await set('subcategory','Office');
      await set('item','Word');
      await set('subcategory','ブラウザ');
      assert.equal(await evaluate("document.querySelector('#manage-ticket [name=item]').value"),'');
      await set('item','Chrome');
      await click('#manage-ticket .form-actions button');
    } else {
      assert.equal(await evaluate("!!document.querySelector('[data-action=manage-ticket]')"),false);
    }
    await until("document.querySelector('[data-current-classification]')?.innerText.includes('Chrome')");
    assert.match(await evaluate("document.querySelector('[data-intake-summary]').innerText"),/Excel/);
  });
});

test('all five departments use the configured contact while opted-out or unlisted cases stay open',async t=>{
  const cases=[['DI-NET','営業管理'],['Docu Sign','法務'],['楽楽精算','ファイナンス'],['SmartHR','人事'],['Amazon','購買']];
  const directory=Object.fromEntries(cases.map(([,dept],i)=>[dept,{email:'desk'+i+'@alpha.example.test',owner:'agent'}]));
  const s=await setup(t,{contacts:directory});
  const tickets=[];
  for(const [application,department] of cases) {
    const ticket=await s.create({application});
    assert.equal(ticket.intake.contact,directory[department].email);
    tickets.push(ticket);
  }
  const unknown=await s.create({application:'Unlisted'});
  await s.drain();
  for(const ticket of tickets) {
    const messages=await s.mail(ticket.id);
    assert.equal(messages.length,1);
    assert.ok(messages[0].receipt.includes(ticket.intake.contact));
    assert.equal((await s.read(ticket.id)).status,'resolved');
  }
  assert.equal((await s.read(unknown.id)).status,'open');
  const {id}=await s.create();
  await fanoutDeliveryEvents(s.db);
  await s.db.prepare(`INSERT INTO delivery_preferences(user_id,kind,email,updated_at)
    VALUES('requester','status_change',0,?) ON CONFLICT(user_id,kind) DO UPDATE SET email=0`)
    .bind(new Date().toISOString()).run();
  await s.drain();
  assert.equal((await s.read(id)).status,'open');
  assert.equal((await s.mail(id))[0].receipt,null);
});

test('a resolution write failure rolls back the mock sink and delivery receipt',async t=>{
  const s=await setup(t);
  const {id}=await s.create();
  await fanoutDeliveryEvents(s.db);
  await s.db.prepare(`CREATE TRIGGER reject_auto_resolution BEFORE UPDATE OF status ON tickets
    WHEN NEW.status='resolved' BEGIN SELECT RAISE(ABORT,'resolution unavailable'); END`).run();
  await processDeliveryMessages(s.db,{maxAttempts:1});
  const [message]=await s.mail(id);
  assert.equal(message.receipt,null);
  assert.equal(message.status,'failed');
  assert.match(message.last_error,/resolution unavailable/);
  assert.equal((await s.read(id)).status,'open');
  await s.db.prepare('DROP TRIGGER reject_auto_resolution').run();
  await ok(await s.call('deliveries/events/'+message.event_id+'/retry',s.admin,{}));
  await s.drain();
  assert.equal((await s.read(id)).status,'resolved');
  assert.equal((await s.mail(id)).filter(m=>m.receipt).length,1);
});
