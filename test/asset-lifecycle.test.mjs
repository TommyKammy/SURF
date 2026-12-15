import {readFile} from 'node:fs/promises';
import {start,applyMigration} from '../local/runtime.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {site,ok,browser,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fixture as queue} from './incident-delivery-helpers.mjs';

async function setup(t,persist=false){
  const s=await site(t,'alpha',{approvers:['manager']},persist);
  const [agent,user,other,admin]=await Promise.all(['agent','requester','platform-agent','admin'].map(s.login));
  const create=async(assetTag,status='in_stock',kind='pc',groupId='helpdesk')=>(await ok(await s.call('assets',admin,{
    assetTag,category:'device',name:assetTag,status,location:'東京',groupId,
    assignedUserId:status==='in_use'?'requester':null,equipment:{kind,department:'IT',product:'Test'},
  }))).targetId;
  const move=(id,mode,version,extra={},actor=agent,key)=>s.call('assets/'+id+'/lifecycle',actor,{
    version,mode,reason:'現物確認',...(mode==='retire'?{verified:true}:{location:'東京'}),...extra},'POST',key);
  const read=async(id,actor=agent)=>(await ok(await s.call('assets/'+id,actor))).asset;
  const link=async id=>{
    const {ticket}=await ok(await s.call('tickets',user,{title:'貸与機器の回収',description:'検証用の作業票です。',
      kind:'incident',impact:1,urgency:1,category:'software'}));
    await ok(await s.call('assets/'+id+'/tickets',agent,{ticketId:ticket.id}));
    return ticket.id;
  };
  const upload=async(ticket,name,visibility='private',body=name)=>{
    const path='/api/v1/tickets/'+ticket+'/attachments?filename='+name+'.pdf&visibility='+visibility;
    const data=await ok(await fetch(s.origin+path,{method:'POST',headers:{origin:s.origin,cookie:agent,
      'idempotency-key':crypto.randomUUID(),'content-type':'application/pdf'},body:'%PDF-1.7\n'+body+'\n%%EOF'}));
    return data.targetId;
  };
  return {...s,agent,user,other,admin,create,read,move,link,upload};
}

test('one temporary replacement per original and per spare, with role checks and return inspection',async t=>{
  const s=await setup(t);
  const originals=[await s.create('PC-001','in_use'),await s.create('PC-002','in_use')];
  const spare=await s.create('SPARE'),assetTag='SPARE';
  await s.create('OTHER','in_stock','pc','platform');
  await s.create('PHONE','in_stock','mobile');
  const id=originals[0];
  for(const tag of ['PHONE','OTHER','PC-001'])assert.equal((await s.move(id,'lend',1,{assetTag:tag})).status,409);
  assert.equal((await s.move(id,'lend',1,{assetTag},s.other)).status,404);
  assert.equal((await s.move(id,'lend',1,{assetTag},s.user)).status,403);
  const keys=originals.map(()=>crypto.randomUUID());
  const lend=i=>s.move(originals[i],'lend',1,{assetTag},s.agent,keys[i]);
  const results=await Promise.all([lend(0),lend(1)]);
  const i=results.findIndex(r=>r.ok);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await ok(await lend(i))).replay,true);
  const original=originals[i];
  assert.equal((await s.read(original)).lifecycle.pairs[0].id,spare);
  assert.equal((await s.read(spare)).lifecycle.pairs[0].id,original);
  assert.equal((await s.read(spare)).assigned_user_id,'requester');
  assert.equal((await s.read(spare,s.user)).lifecycle,undefined);
  assert.equal((await s.move(original,'return',2)).status,409);
  assert.equal((await s.call('assets/'+spare+'/assignment',s.admin,{version:2,userId:'agent'})).status,409);
  await ok(await s.move(spare,'return',2));
  assert.equal((await s.read(spare)).status,'maintenance');
  assert.equal((await s.call('assets/'+spare,s.admin,{version:3,status:'in_stock'},'PATCH')).status,409);
  assert.ok((await s.read(original)).lifecycle.pairs[0].ended);
  await ok(await s.move(spare,'restock',3));
  assert.equal((await s.read(spare)).status,'in_stock');
  await ok(await s.move(original,'return',3));
  assert.equal((await s.read(original)).assigned_user_id,null);
});

test('retirement requires both private linked inspected originals, resists reuse and direct writes',async t=>{
  const s=await setup(t);
  const id=await s.create('PC-A','maintenance'),other=await s.create('PC-B','maintenance');
  const ticket=await s.link(id);
  const erase=await s.upload(ticket,'erase');
  const disposal=await s.upload(ticket,'dispose');
  const foreign=await s.upload(await s.link(other),'other');
  const duplicate=await s.upload(ticket,'copy','private','erase');
  const visible=await s.upload(ticket,'public','public');
  const a=await s.read(id);
  assert.equal(a.lifecycle.files.length,3);
  const retire=(docs,actor)=>s.move(id,'retire',a.version,docs,actor);
  assert.equal((await retire({erase})).status,400);
  assert.equal((await retire({erase,disposal,verified:false})).status,400);
  assert.equal((await retire({erase,disposal:visible})).status,409);
  assert.equal((await retire({erase,disposal:foreign})).status,409);
  assert.equal((await retire({erase,disposal:duplicate})).status,400);
  assert.equal((await retire({erase,disposal},s.user)).status,403);
  assert.equal((await s.call('assets/'+id,s.admin,{status:'retired',version:a.version},'PATCH')).status,400);
  const csv='資産ID,名称,分類,状態,担当グループ\nPC-A,PC-A,端末,廃止,helpdesk';
  assert.equal((await s.call('assets/import',s.admin,{csv,hasHeader:true})).status,400);
  const bucket=await s.mf.getR2Bucket('ATTACHMENTS');
  const key=await s.db.prepare('SELECT object_key FROM attachments WHERE id=?').bind(erase).first('object_key');
  const bytes=await (await bucket.get(key)).arrayBuffer();
  await bucket.put(key,new Uint8Array(bytes.byteLength));
  assert.equal((await (await retire({erase,disposal})).json()).code,'PROOF_UNAVAILABLE');
  await bucket.put(key,bytes);
  assert.equal((await s.read(id)).status,'maintenance');
  await ok(await retire({erase,disposal}));
  const done=await s.read(id);
  assert.equal(done.status,'retired');
  assert.equal(done.lifecycle.certificates.length,2);
  assert.equal((await s.call('assets/'+id,s.admin,{status:'in_stock',version:done.version},'PATCH')).status,409);
  assert.equal((await s.move(other,'retire',(await s.read(other)).version,{erase:foreign,disposal:duplicate})).status,409);
});

const date=(day)=>new Date(Date.now()+9*3600000+day*86400000).toISOString().slice(0,10);
const contract=(kind,days)=>({kind,name:'契約',contact:'Private',expiresOn:date(days)});
const inbox=async(s,actor=s.agent)=>(await ok(await s.call('assets/summary',actor))).expiry;
test('support and lease notices respect 30-day window, live recipients, retries and updates',async t=>{
  const s=await setup(t);
  const id=await s.create('PC-TEST');
  const path='assets/'+id+'/contracts';
  const ids=[];
  for(const [kind,days] of [['lease',30],['support',1],['support',31],['lease',0],['warranty',10]]) {
    ids.push((await ok(await s.call(path,s.agent,contract(kind,days)))).contractId);
  }
  const send=()=>s.call('deliveries/process',s.admin,{automatic:true}).then(ok);
  await Promise.all([send(),send()]);
  const received=(await inbox(s)).items;
  assert.deepEqual(received.map(m=>m.kind),['support','lease']);
  assert.doesNotMatch(JSON.stringify(received),/Private/);
  assert.deepEqual((await inbox(s,s.other)).items,[]);
  assert.equal(await inbox(s,s.user),undefined);
  await ok(await s.call(path+'/'+ids[0],s.agent,{...contract('lease',90),version:1},'PATCH'));
  await send();
  assert.deepEqual((await inbox(s)).items.map(m=>m.kind),['support']);
  await s.db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.deepEqual((await inbox(s)).items,[]);
});

test('renewal after candidate selection cancels the former date in the same admin batch',async t=>{
  const s=await queue(t);
  const {targetId}=await ok(await s.call('assets',s.agent,{name:'Test',assetTag:'EXPIRY',category:'device',groupId:'helpdesk'}));
  const path='assets/'+targetId+'/contracts';
  const {contractId}=await ok(await s.call(path,s.agent,contract('lease',10)));
  const change=()=>s.call(path+'/'+contractId,s.agent,{...contract('lease',100),version:1},'PATCH').then(ok);
  const res=await s.tick(new Date().toISOString(),crypto.randomUUID(),100,change);
  assert.equal(res.expirySent,0);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_expiry_mail').first('n'),0);
});

test('Chrome staff issue and recover a spare and add a lease, requester sees no controls or expiry mail',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const original=await s.create('UI-01','in_use'),spare=await s.create('UI-02');
  for(const persona of ['agent','requester'])await browser(t,async({cdp,evaluate,until})=>{
    const click=async selector=>{
      const node=`document.querySelector('${selector}')`;
      await until(`${node}?.offsetWidth && !${node}.disabled`);
      await evaluate(`${node}.click()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:persona==='agent'?1280:375,height:900,deviceScaleFactor:1,mobile:false});
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await evaluate(`location.hash='#assets?id=${original}'`);
    await until("!!document.querySelector('#item-detail .props')");
    if(persona==='requester'){
      assert.equal(await evaluate("!!document.querySelector('[data-lifecycle-panel],[data-expiry],[data-action=asset-contract-add]')"),false);
      return;
    }
    async function submit(mode,tag=''){
      const selector='[data-lifecycle='+mode+']';
      await until(`!!document.querySelector('${selector}')`);
      await evaluate(`(()=>{const f=document.querySelector('${selector}');f.closest('details').open=true;
        if (f.elements.assetTag)f.elements.assetTag.value='${tag}';
        f.elements.reason.value='確認済み';f.elements.location.value='東京'})()`);
      await click(selector+' button');
    }
    await submit('lend','UI-02');
    await until("document.querySelector('[data-lifecycle-panel]')?.innerText.includes('貸出中')");
    await click('[data-lifecycle-panel] a');
    await submit('return');
    await until("!!document.querySelector('[data-lifecycle=restock]')");
    assert.ok(await evaluate("document.querySelector('[data-lifecycle=retire] button').disabled"));
    await submit('restock');
    await until("!document.querySelector('[data-lifecycle=restock]') && !!document.querySelector('[data-action=asset-edit]')");
    await click('[data-action=asset-contracts-load]');
    await click('[data-action=asset-contract-add]');
    await until("!!document.querySelector('#asset-contract-create option[value=lease]')");
    await evaluate(`(()=>{const f=document.querySelector('#asset-contract-create'); f.elements.kind.value='lease';
      f.elements.name.value='リース検証'; f.elements.contact.value='Test';f.elements.expiresOn.value='${date(15)}'})()`);
    await click('#asset-contract-create button.primary');
    await until("!!document.querySelector('#item-detail [data-kind=lease]')");
    await ok(await s.call('deliveries/process',s.admin,{automatic:true}));
    await evaluate("location.hash='#assets'");
    await until("document.querySelector('[data-expiry]')?.innerText.includes('UI-02')");
    assert.equal((await s.read(spare)).status,'in_stock');
  });
});

test('company migration preserves pre-existing contract content, versions, foreign keys and expiry index',async t=>{
  // Exercise the 0032 schema before the company-only migration.
  const app=await start({persist:false});
  t.after(()=>app.mf.dispose());
  const db=app.db;
  await db.prepare(`INSERT INTO assets(id,asset_tag,name,category,status,group_id,created_at,updated_at)
    VALUES ('prior','OLD-01','Test','device','in_stock','helpdesk',datetime('now'),datetime('now'))`).run();
  for(const kind of ['warranty','support']) await db.prepare(`INSERT INTO asset_contracts VALUES
    (?,'prior',?,'Old','Team','2030-02-01',7,datetime('now'),datetime('now'))`).bind(kind,kind).run();
  const sql=await readFile(new URL('../local/asset-lifecycle.sql',import.meta.url),'utf8');
  const list=async()=>(await db.prepare('SELECT * FROM asset_contracts ORDER BY id').all()).results;
  const before=await list();
  assert.equal(await applyMigration(db,'local-asset-lifecycle-v1',sql),true);
  assert.deepEqual(await list(),before);
  assert.equal(await applyMigration(db,'local-asset-lifecycle-v1',sql),false);
  assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
  assert.ok(await db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='asset_contract_expiry'").first());
});

test('persisted company retains expiry receipts, disabled destinations get no mail and recovery sends once',async t=>{
  const dir=await temporary(t);
  let s=await setup(t,dir);
  const id=await s.create('MAIL-01');
  await ok(await s.call('assets/'+id+'/contracts',s.agent,contract('support',8)));
  const send=()=>s.call('deliveries/process',s.admin,{automatic:true}).then(ok);
  const destination=active=>s.db.prepare("UPDATE delivery_destinations SET active=? WHERE user_id='agent' AND channel='email'").bind(active).run();
  await destination(0);
  await send();
  assert.deepEqual((await inbox(s)).items,[]);
  await destination(1);
  await send();
  assert.equal((await inbox(s)).items.length,1);
  await s.close();
  s=await setup(t,dir);
  await send();
  assert.equal((await inbox(s)).items.length,1);
  assert.equal(await s.db.prepare("SELECT count(*) n FROM surf_expiry_mail WHERE recipient='agent'").first('n'),1);
});

test('Chrome confirms retirement from two inspected ticket files and keeps their links',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const id=await s.create('CERT-01','maintenance');
  const ticket=await s.link(id);
  const erase=await s.upload(ticket,'erasure'),disposal=await s.upload(ticket,'disposal');
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    await until("!!document.querySelector('[data-action=login][data-id=agent]')");
    await evaluate("document.querySelector('[data-action=login][data-id=agent]').click()");
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate(`location.hash='#assets?id=${id}'`);
    await until("!!document.querySelector('[data-lifecycle=retire]')");
    await evaluate(`(()=>{const f=document.querySelector('[data-lifecycle=retire]');
      f.closest('details').open=true;
      f.elements.erase.value='${erase}';f.elements.disposal.value='${disposal}';
      f.elements.reason.value='現物確認済み';f.elements.verified.click();f.requestSubmit()})()`);
    await until("document.querySelectorAll('[data-lifecycle-panel] a[href^=\"#ticket/\"]').length===2");
    assert.equal(await evaluate("!!document.querySelector('[data-action=asset-assign],[data-lifecycle=restock]')"),false);
    assert.equal((await s.read(id)).status,'retired');
  });
});

test('company devices keep disposal protection across category changes and CSV, including a prior reclassification',async t=>{
  const s=await setup(t);
  const id=(await ok(await s.call('assets',s.admin,{assetTag:'LEGACY',category:'device',name:'Old',
    location:'東京',groupId:'helpdesk',status:'in_stock'}))).targetId;
  const patch=(body,version=1)=>s.call('assets/'+id,s.agent,{version,...body},'PATCH');
  const csv=state=>s.call('assets/import',s.admin,{hasHeader:true,
    csv:'資産ID,名称,分類,状態,担当グループ\nLEGACY,Old,その他,'+state+',helpdesk'});
  assert.equal((await patch({category:'other'})).status,409);
  assert.equal((await csv('在庫')).status,400);
  assert.equal((await s.read(id)).version,1);
  // Before this upgrade a successful PATCH could have already changed the category.
  await s.db.batch([
    s.db.prepare("UPDATE assets SET category='other',version=2 WHERE id=?").bind(id),
    s.db.prepare(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'agent',?,'asset.update',?,'old','{"changes":{"category":{"from":"device","to":"other"}}}','old',datetime('now'))`)
      .bind(crypto.randomUUID(),crypto.randomUUID(),id),
  ]);
  assert.equal((await patch({status:'retired'},2)).status,409);
  assert.equal((await csv('廃止')).status,400);
  await ok(await patch({category:'device',equipment:{kind:'pc',department:'IT',product:'Demo'}},2));
  assert.equal((await patch({status:'retired'},3)).status,400);
  assert.equal((await s.read(id)).status,'in_stock');
});

test('unassign and CSV cannot return a used device to stock before return and inspection',async t=>{
  const s=await setup(t);
  const id=await s.create('CHECK-1','in_use');
  const stock=async()=>s.db.prepare('SELECT count(*) n FROM surf_free_equipment WHERE id=?').bind(id).first('n');
  const importStock=()=>s.call('assets/import',s.admin,{hasHeader:true,
    csv:'資産ID,名称,状態,担当グループ,利用者\nCHECK-1,Test,在庫,helpdesk,'});
  assert.equal((await importStock()).status,400);
  await ok(await s.call('assets/'+id+'/assignment',s.agent,{version:1,userId:null}));
  assert.equal((await s.call('assets/'+id,s.admin,{version:2,status:'in_stock'},'PATCH')).status,409);
  assert.equal((await importStock()).status,400);
  assert.equal(await stock(),0);
  await ok(await s.move(id,'return',2));
  assert.equal((await s.read(id)).status,'maintenance');
  assert.equal(await stock(),0);
  assert.equal((await importStock()).status,400);
  await ok(await s.move(id,'restock',3));
  assert.equal(await stock(),1);
});
