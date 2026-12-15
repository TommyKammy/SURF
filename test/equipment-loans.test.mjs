import {test} from 'node:test';
import assert from 'node:assert/strict';
import {site,ok,browser,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fanoutDeliveryEvents,processDeliveryMessages} from './incident-delivery-helpers.mjs';
import {publishAdditionalForms} from '../local/phase3-catalog.mjs';

const config={contractorDemo:true,intake:true,approvers:['manager'],catalogProxies:{agent:['requester']}};
async function setup(t,persist=false,init=true) {
  const s=await site(t,'alpha',config,persist);
  const [admin,user,desk,boss,other]=await Promise.all(['admin','requester','agent','manager','platform-agent'].map(s.login));
  const post=(path,body,method)=>s.call(path,admin,body,method).then(ok);
  if(init) await publishAdditionalForms(post);
  const stock=async(assetTag,kind='pc',groupId='helpdesk')=>(await post('assets',{
    assetTag,category:'device',name:assetTag,location:'倉庫',groupId,
    equipment:{kind,product:'Test '+kind,department:'IT'}})).targetId;
  const order=async (type='laptop',delivery='発送',proxy=false)=>{
    const answers={subject:'Test',phone:'000',start:'2030-01-01',delivery,
      ...(delivery==='発送'?{address:'Private address'}:{}),
      ...(type==='starter'?{dept:'IT',equipment:['PC','モバイル']}:{device:'Test'})};
    const {targetId}=await ok(await s.call('requests',proxy?desk:user,{itemId:'trial-'+type,revision:1,answers,
      ...(proxy?{onBehalfOf:'requester'}:{})}));
    const path='requests/'+targetId;
    await ok(await s.call(path+'/decision',boss,{version:1,decision:'approve'}));
    const parent=(await ok(await s.call(path,user))).request.ticket.id;
    const tasks=(await s.db.prepare('SELECT task_key,ticket_id FROM ticket_tasks WHERE parent_ticket_id=? ORDER BY position')
      .bind(parent).all()).results;
    return {parent,tasks:Object.fromEntries(tasks.map(x=>[x.task_key,x.ticket_id]))};
  };
  const get=async (id,actor=desk)=>(await ok(await s.call('tickets/'+id,actor))).ticket;
  const move=(parent,mode,version,extra={},actor=desk,key)=>s.call('tickets/'+parent+'/equipment',actor,
    {kind:'pc',mode,version,...extra},'POST',key);
  const finish=async id=>{
    const ticket=await get(id);
    return s.call('tickets/'+id,desk,{version:ticket.version,status:'resolved',category:ticket.category,
      impact:ticket.impact,urgency:ticket.urgency,groupId:ticket.group_id,assigneeId:ticket.assignee_id,tags:''},'PATCH');
  };
  const asset=async id=>(await ok(await s.call('assets/'+id,desk))).asset;
  const deliver=()=>post('deliveries/process',{automatic:true,limit:100});
  const notices=async parent=>(await s.db.prepare(`SELECT m.recipient_user_id AS recipient,s.subject,s.body
    FROM delivery_sink s JOIN delivery_messages m ON m.id=s.message_id
    WHERE m.target_id=? AND s.channel='email' AND (s.subject LIKE '【発送%' OR s.subject LIKE '【作業完了%')`)
    .bind(parent).all()).results;
  return {...s,user,desk,boss,admin,other,stock,order,get,move,finish,asset,deliver,notices};
}

test('reserve, ship, receive and withdraw use the real ledger and only notify the beneficiary',async t=>{
  const s=await setup(t);
  const id=await s.stock('EQ-1');
  const {parent,tasks}=await s.order('laptop','発送',true);
  const [line]=(await s.get(parent)).equipment;
  assert.equal(line.state,'waiting');
  assert.equal(line.stock[0].asset_tag,'EQ-1');
  assert.equal((await s.get(parent,s.user)).equipment[0].stock,undefined);
  const key=crypto.randomUUID();
  const reserve=()=>s.move(parent,'reserve',1,{assetTag:'eq-1'},s.desk,key).then(ok);
  await reserve();
  assert.equal((await reserve()).replay,true);
  assert.equal((await s.asset(id)).loan_state,'reserved');
  assert.equal((await s.asset(id)).loan_parent,parent);
  assert.equal((await s.finish(tasks.handoff)).status,409);
  await ok(await s.finish(tasks.prepare));
  assert.equal((await s.move(parent,'receive',2,{location:'東京'},s.user)).status,409);
  await ok(await s.move(parent,'ship',2));
  const {counts}=await ok(await s.call('assets/summary',s.desk));
  assert.equal(counts.shipped,1);
  assert.equal(counts.reserved,0);
  assert.equal((await s.move(parent,'cancel',3,{reason:'cancel'})).status,409);
  assert.equal((await s.move(parent,'receive',3,{location:'東京'})).status,403);
  await s.deliver();
  const mail=await s.notices(parent);
  assert.equal(mail.length,1);
  assert.equal(mail[0].recipient,'requester');
  assert.doesNotMatch(mail[0].body,/Private|EQ-1/);
  await ok(await s.move(parent,'receive',3,{location:'東京'},s.user));
  const received=await s.asset(id);
  assert.equal(received.assigned_user_id,'requester');
  assert.equal(received.asset_department,'総務');
  assert.equal(received.location,'東京');
  assert.equal(received.status,'in_use');
  const own=await ok(await s.call('assets/'+id,s.user));
  assert.equal(own.asset.loan_parent,undefined);
  await ok(await s.finish(tasks.handoff));
  await ok(await s.finish(parent));
  await s.deliver();
  await s.deliver();
  const all=await s.notices(parent);
  assert.equal(all.length,2);
  assert.ok(all.every(n=>n.recipient==='requester'));
  assert.ok(all.some(n=>n.subject.includes('作業完了')));
  const spare=await s.stock('SPARE-01');
  await ok(await s.call('assets/'+id+'/lifecycle',s.desk,{mode:'lend',version:received.version,
    assetTag:'SPARE-01',reason:'一時交換',location:'東京'}));
  assert.deepEqual((await s.get(parent)).equipment[0].modes,[]);
  assert.equal((await s.move(parent,'withdraw',4,{location:'回収庫',reason:'未返却'})).status,409);
  await ok(await s.call('assets/'+spare+'/lifecycle',s.desk,{mode:'return',version:2,reason:'回収',location:'倉庫'}));
  await ok(await s.move(parent,'withdraw',4,{location:'回収庫',reason:'回収済み'}));
  const returned=await s.asset(id);
  assert.equal(returned.status,'maintenance');
  assert.equal(returned.assigned_user_id,null);
  assert.equal(returned.loan_state,null);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_loan_moves WHERE parent=?').bind(parent).first('n'),4);
});


test('competing reservations, cancellation, generic writes and stock counts stay consistent',async t=>{
  const s=await setup(t);
  const assetTag='RACE-1',id=await s.stock(assetTag);
  const orders=[await s.order(),await s.order()];
  const counts=async()=>(await ok(await s.call('assets/summary',s.desk))).counts;
  const filter=async stock=>(await ok(await s.call('assets?stock='+stock,s.desk))).assets.map(a=>a.id);
  const before=await counts();
  assert.ok((await filter('available')).includes(id));
  assert.equal((await s.finish(orders[0].tasks.prepare)).status,409);
  const results=await Promise.all(orders.map(o=>s.move(o.parent,'reserve',1,{assetTag})));
  const winner=results.findIndex(r=>r.ok);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const {parent}=orders[winner],second=orders[1-winner].parent;
  assert.equal((await counts()).in_stock,before.in_stock-1);
  assert.deepEqual(await filter('reserved'),[id]);
  assert.equal((await counts()).reserved,before.reserved+1);
  assert.ok(!(await filter('available')).includes(id));
  assert.deepEqual((await s.get(second)).equipment[0].stock,[]);
  const path='assets/'+id;
  assert.equal((await s.call(path+'/assignment',s.admin,{version:2,userId:'agent'})).status,409);
  assert.equal((await s.call(path,s.desk,{version:2,location:'Elsewhere'},'PATCH')).status,409);
  const csv='資産ID,名称,分類,状態,担当グループ,利用者,設置場所\nRACE-1,移管PC,端末,利用中,helpdesk,platform-agent,東京';
  assert.equal((await s.call('assets/import',s.admin,{csv,hasHeader:true})).status,409);
  const [ship,cancel]=await Promise.all([s.move(parent,'ship',2),s.move(parent,'cancel',2,{reason:'誤引当'})]);
  assert.deepEqual([ship.status,cancel.status].sort(),[200,409]);
  if(ship.ok) await ok(await s.move(parent,'recover',3,{reason:'回収確認'}));
  assert.equal((await counts()).in_stock,before.in_stock);
  await ok(await s.move(second,'reserve',1,{assetTag}));
  await ok(await s.move(second,'cancel',2,{reason:'変更'}));
  await s.deliver();
  assert.deepEqual(await s.notices(parent),[]);
  assert.equal((await s.asset(id)).assigned_user_id,null);
});

test('stock and actions respect company, group, device type, current staff and beneficiary',async t=>{
  const s=await setup(t);
  const {parent}=await s.order('mobile','手渡し');
  const r={assetTag:'PHONE-1',kind:'mobile'};
  await s.stock(r.assetTag,r.kind);
  await s.stock('WRONG');
  await s.stock('OTHER','mobile','platform');
  assert.deepEqual((await s.get(parent)).equipment[0].stock.map(a=>a.asset_tag),[r.assetTag]);
  for(const assetTag of ['WRONG','OTHER']) assert.equal((await s.move(parent,'reserve',1,{...r,assetTag})).status,409);
  assert.equal((await s.move(parent,'reserve',1,r,s.user)).status,403);
  assert.ok([403,404].includes((await s.move(parent,'reserve',1,r,s.other)).status));
  const beta=await site(t,'beta',config);
  assert.equal((await beta.call('tickets/'+parent+'/equipment',await beta.login('admin'),{...r,mode:'reserve',version:1})).status,404);
  await ok(await s.move(parent,'reserve',1,r));
  assert.equal((await s.move(parent,'ship',2,{kind:'mobile'})).status,409);
  await s.db.prepare("UPDATE users SET active=0 WHERE id='agent'").run();
  assert.ok([401,403,404].includes((await s.move(parent,'cancel',2,{kind:'mobile',reason:'wrong'})).status));
  await ok(await s.move(parent,'receive',2,{kind:'mobile',location:'Office'},s.user));
  await s.deliver();
  assert.deepEqual(await s.notices(parent),[]);
});

test('recovery suppresses an old queued dispatch even after shipping again, retry sends once',async t=>{
  const s=await setup(t);
  const {parent}=await s.order();
  const assetTag='RETRY-1';
  await s.stock(assetTag);
  await ok(await s.move(parent,'reserve',1,{assetTag}));
  await ok(await s.move(parent,'ship',2));
  await fanoutDeliveryEvents(s.db,{limit:100});
  await ok(await s.move(parent,'recover',3,{reason:'配送不可、返送確認'}));
  await ok(await s.move(parent,'reserve',4,{assetTag}));
  await ok(await s.move(parent,'ship',5));
  await processDeliveryMessages(s.db,{limit:100});
  assert.deepEqual(await s.notices(parent),[]);
  await s.db.prepare(`CREATE TRIGGER offline BEFORE INSERT ON delivery_sink WHEN NEW.subject LIKE '【発送%'
    BEGIN SELECT RAISE(ABORT,'offline'); END`).run();
  await s.deliver();
  await s.db.prepare('DROP TRIGGER offline').run();
  const retry=await s.db.prepare("SELECT id FROM delivery_messages WHERE event_id LIKE 'loan-ship:%' AND status='retry'").all();
  assert.equal(retry.results.length,1);
  await s.db.prepare("UPDATE delivery_messages SET next_attempt_at='2000-01-01' WHERE id=?").bind(retry.results[0].id).run();
  await s.deliver();
  await s.deliver();
  assert.equal((await s.notices(parent)).length,1);
});

test('partial hand delivery survives restart and a reopened parent invalidates queued completion',async t=>{
  const dir=await temporary(t);
  let s=await setup(t,dir);
  const {parent,tasks}=await s.order('starter','手渡し');
  for(const kind of ['pc','mobile']){
    const assetTag='KIT-'+kind;
    await s.stock(assetTag,kind);
    await ok(await s.move(parent,'reserve',1,{kind,assetTag}));
  }
  await ok(await s.move(parent,'receive',2,{location:'東京'},s.user));
  await ok(await s.finish(tasks.pc));
  await s.close();
  s=await setup(t,dir,false);
  assert.deepEqual((await s.get(parent)).equipment.map(l=>l.state),['reserved','received']);
  assert.equal((await s.finish(tasks.mobile)).status,409);
  assert.equal((await s.finish(parent)).status,409);
  assert.equal((await s.move(parent,'withdraw',3,{reason:'回収',location:'東京'})).status,409);
  await ok(await s.move(parent,'receive',2,{kind:'mobile',location:'東京'},s.user));
  await ok(await s.finish(tasks.mobile));
  await ok(await s.finish(parent));
  await fanoutDeliveryEvents(s.db,{limit:100});
  const {version}=await s.get(parent);
  await ok(await s.call('tickets/'+parent+'/resolution',s.user,{action:'reopen',version}));
  await s.deliver();
  assert.deepEqual(await s.notices(parent),[]);
  await ok(await s.finish(parent));
  await s.deliver();
  assert.equal((await s.notices(parent)).length,1);
});

test('Chrome desk reserves and dispatches, beneficiary confirms on a narrow screen',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const id=await s.stock('UI-01');
  const {parent}=await s.order();
  for(const persona of ['agent','requester']) await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:persona==='agent'?1280:375,height:850,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('[data-action=login][data-id=${persona}]')`);
    await evaluate(`document.querySelector('[data-action=login][data-id=${persona}]').click()`);
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await evaluate(`location.hash='#ticket/${parent}'`);
    const send=async(mode,value)=>{
      await until(`!!document.querySelector('[data-loan=${mode}]')`);
      await evaluate(`(()=>{const f=document.querySelector('[data-loan=${mode}]');
        if (f.querySelector('input')) f.querySelector('input').value='${value}';
        f.querySelector('button').click()})()`);
    };
    if(persona==='agent'){
      await send('reserve','UI-01');
      await send('ship');
      await until("!!document.querySelector('[data-loan=recover]')");
      await evaluate("location.hash='#assets?stock=shipped'");
      await until("document.querySelector('#main').innerText.includes('UI-01') && !!document.querySelector('select[name=stock]')");
      assert.equal(await evaluate("document.querySelector('select[name=stock]').value"),'shipped');
    } else {
      await until("document.querySelector('[data-loans]')?.innerText.includes('UI-01')");
      assert.equal(await evaluate("!!document.querySelector('[data-loan=recover],[data-loan=reserve]')"),false);
      assert.equal(await evaluate("document.querySelector('[data-loans]').getBoundingClientRect().right<=innerWidth"),true);
      await send('receive','東京');
      await until("document.querySelector('[data-loans]')?.innerText.includes('受領済み')");
    }
  });
  assert.equal((await s.asset(id)).assigned_user_id,'requester');
});

test('shipment and audit roll back on ledger failure, revoked email destination stops delivery',async t=>{
  const s=await setup(t);
  const assetTag='ROLLBACK-1';
  const id=await s.stock(assetTag,'peripheral');
  const {parent}=await s.order('peripheral');
  const kind='peripheral';
  await ok(await s.move(parent,'reserve',1,{kind,assetTag}));
  const key=crypto.randomUUID();
  const ship=()=>s.move(parent,'ship',2,{kind},s.desk,key);
  await s.db.prepare(`CREATE TRIGGER ledger_error BEFORE UPDATE ON assets WHEN OLD.asset_tag='ROLLBACK-1'
    BEGIN SELECT RAISE(ABORT,'ledger_error'); END`).run();
  assert.ok(!(await ship()).ok);
  await s.db.prepare('DROP TRIGGER ledger_error').run();
  const current=await s.asset(id);
  assert.equal(current.version,2);
  assert.equal(current.loan_state,'reserved');
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_loan_moves WHERE parent=?').bind(parent).first('n'),1);
  const events=()=>s.db.prepare("SELECT count(*) n FROM delivery_events WHERE id LIKE 'loan-ship:%'").first('n');
  assert.equal(await events(),0);
  await ok(await ship());
  assert.equal((await ok(await ship())).replay,true);
  assert.equal(await events(),1);
  await fanoutDeliveryEvents(s.db,{limit:100});
  assert.equal(await s.db.prepare("SELECT count(*) n FROM delivery_messages WHERE event_id LIKE 'loan-ship:%'").first('n'),1);
  await s.db.prepare("UPDATE delivery_destinations SET active=0 WHERE user_id='requester' AND channel='email'").run();
  const result=await processDeliveryMessages(s.db,{limit:100});
  assert.ok(result.suppressed>=1);
  assert.deepEqual(await s.notices(parent),[]);
});
