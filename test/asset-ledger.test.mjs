import {test} from 'node:test';
import assert from 'node:assert/strict';
import {site,ok,temporary,browser} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

const config={approvers:['manager'],entraLinks:{employee:'requester',boss:'manager'}};
const pc={assetTag:'PH4-PC-01',name:'貸与端末',category:'device',groupId:'helpdesk',location:'東京 5F',
  assignedUserId:'requester',status:'in_use',equipment:{kind:'pc',product:'Sample Model Z',department:'総務'}};
async function fixture(t,dir=false,company='alpha') {
  const s=await site(t,company,config,dir);
  const [desk,other,admin,user,boss]=await Promise.all(['agent','platform-agent','admin','requester','manager'].map(s.login));
  const create=(data=pc,key=crypto.randomUUID())=>s.call('assets',desk,data,'POST',key);
  const read=async(id,actor=desk)=>(await ok(await s.call('assets/'+id,actor))).asset;
  const list=async(query='',actor=desk)=>(await ok(await s.call('assets?'+query,actor))).assets;
  return {...s,desk,other,admin,user,boss,create,read,list};
}

test('company equipment registration covers all three kinds, case-insensitive tags, replay and company isolation',async t=>{
  const s=await fixture(t);
  const key=crypto.randomUUID();
  const {targetId:id}=await ok(await s.create(pc,key));
  assert.equal((await ok(await s.create(pc,key))).replay,true);
  const different={...pc,equipment:{...pc.equipment,kind:'mobile'}};
  assert.equal((await s.create(different,key)).status,409);
  assert.equal((await s.create({...pc,assetTag:pc.assetTag.toLowerCase()})).status,409);
  const pair=await Promise.all(['PH4-MOBILE','ph4-mobile'].map(assetTag=>s.create({...different,assetTag})));
  assert.deepEqual(pair.map(r=>r.status).sort(),[201,409]);
  await ok(await s.create({...pc,assetTag:'PH4-HUB',equipment:{...pc.equipment,kind:'peripheral',product:'Hub'}}));
  for(const kind of ['pc','mobile','peripheral']){
    const rows=await s.list('equipmentKind='+kind);
    assert.equal(rows.length,1);
    assert.equal(rows[0].equipment_kind,kind);
    assert.equal(rows[0].ledger_issue,null);
  }
  assert.equal((await s.list('q=sample%20model')).length,2);
  assert.equal((await s.list('q='+encodeURIComponent('総務'))).length,3);
  const b=await fixture(t,false,'bravo');
  assert.equal((await b.call('assets/'+id,b.admin)).status,404);
  assert.equal((await b.list('q=PH4')).length,0);
  await ok(await b.create());
});

test('directory drift is visible only to managers of the asset and correction is versioned and audited',async t=>{
  const dir=await temporary(t);
  const s=await fixture(t,dir);
  const {targetId:id}=await ok(await s.create());
  const path='assets/'+id;
  const sync='directory-sync/entra';
  const data={company:'alpha',revision:1,users:[{externalId:'employee',department:'開発',managerExternalId:'boss',active:true}]};
  const {preview}=await ok(await s.call(sync,s.admin,{...data,dryRun:true}));
  assert.equal((await s.list('ledger=review')).length,0);
  await ok(await s.call(sync,s.admin,{...data,dryRun:false,preview}));
  const mismatch=await s.read(id);
  assert.equal(mismatch.asset_department,'総務');
  assert.equal(mismatch.user_department,'開発');
  assert.equal(mismatch.ledger_issue,'department');
  assert.deepEqual((await s.list('ledger=department&equipmentKind=pc',s.admin)).map(x=>x.id),[id]);
  assert.equal((await s.call('assets?ledger=review',s.user)).status,403);
  assert.equal((await s.call('assets',s.boss)).status,403);
  assert.equal((await s.call(path,s.other)).status,404);
  assert.equal((await s.list('ledger=department',s.other)).length,0);
  const personal=await s.read(id,await s.login('requester'));
  for(const key of ['asset_department','user_department','ledger_issue','product']) assert.equal(personal[key],undefined);
  const equipment={...pc.equipment,department:'開発'};
  const patch=(actor,version,key=crypto.randomUUID())=>s.call(path,actor,{version,equipment},'PATCH',key);
  assert.equal((await patch(await s.login('requester'),1)).status,403);
  const key=crypto.randomUUID();
  await ok(await patch(s.desk,1,key));
  assert.equal((await ok(await patch(s.desk,1,key))).replay,true);
  assert.equal((await patch(s.desk,1)).status,409);
  assert.equal((await s.list('ledger=review')).length,0);
  const audit = await s.db.prepare("SELECT detail FROM operations WHERE target_id=? AND action='asset.update'").bind(id).first('detail');
  assert.deepEqual(JSON.parse(audit).changes.equipment,{changed:true});
  assert.equal(audit.includes('Sample Model Z'),false);
  assert.equal(audit.includes('総務'),false);
  assert.equal(audit.includes('開発'),false);
  await s.close();
  const next=await fixture(t,dir);
  const saved=await next.read(id);
  assert.equal(saved.asset_department,'開発');
  assert.equal(saved.version,2);
  assert.equal(saved.ledger_issue,null);
});

test('legacy devices are flagged, malformed profiles rejected and concurrent edits never split asset and equipment',async t=>{
  const s=await fixture(t);
  for(const equipment of [null,{}, {...pc.equipment,kind:'unknown'}, {...pc.equipment,product:'  '},
      {...pc.equipment,department:''},{...pc.equipment,unexpected:1}]){
    assert.equal((await s.create({...pc,equipment})).status,400);
  }
  assert.equal((await s.create({...pc,category:'service'})).status,400);
  assert.equal((await s.create({...pc,location:null})).status,400);
  const {targetId:id}=await ok(await s.create({...pc,equipment:undefined}));
  assert.equal((await s.read(id)).ledger_issue,'unregistered');
  const edit=product=>s.call('assets/'+id,s.desk,{version:1,name:product,equipment:{...pc.equipment,product}},'PATCH');
  const results=await Promise.all([edit('Version A'),edit('Version B')]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
  const current=await s.read(id);
  assert.equal(current.name,current.product);
  assert.equal(current.ledger_issue,null);
  await ok(await s.call('assets/'+id+'/assignment',s.desk,{version:2,userId:'agent'}));
  assert.equal((await s.read(id)).ledger_issue,'department');
  await ok(await s.call('assets/'+id+'/assignment',s.desk,{version:3,userId:null}));
  assert.equal((await s.read(id)).ledger_issue,'unassigned');
  await s.db.prepare("DELETE FROM memberships WHERE user_id='agent'").run();
  assert.equal((await s.call('assets/'+id,s.desk)).status,404);
  assert.equal((await s.list('ledger=review')).length,0);
});


test('Chrome staff register, filter and correct a mobile device while the requester has no ledger access',
  {skip:!chromeAvailable},async t=>{
  const s=await fixture(t);
  for(const persona of ['agent','requester']) await browser(t,async({cdp,evaluate,until,go,rerender})=>{
    const click=async selector=>{
      const node=`document.querySelector('${selector}')`;
      await until(`${node}?.offsetWidth && !${node}.disabled`);
      await evaluate(`${node}.click()`);
    };
    const size=width=>cdp.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
    await size(persona==='agent'?1366:375);
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action="login"][data-id="'+persona+'"]');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    if(persona==='requester'){
      await go('#assets?assigneeId=requester');
      await click('#main .operation-row');
      await until("!!document.querySelector('#item-detail .props')");
      assert.equal(await evaluate("document.querySelectorAll('[name=ledger],[name=equipmentKind],[data-action=asset-edit]').length"),0);
      assert.doesNotMatch(await evaluate("document.querySelector('#item-detail').innerText"),/台帳上の部署|利用者の所属|所属不一致|営業|総務|Model-Z/);
      return;
    }
    await go('#assets');
    await click('[data-action="asset-create"]');
    await evaluate(`(()=>{
      const f=document.querySelector('#asset-create');
      const setKind=category=>{f.elements.category.value=category; f.elements.category.dispatchEvent(new Event('change',{bubbles:true}))};
      setKind('device');
      for(const [key,value] of Object.entries({assetTag:'PHONE-01',name:'貸与スマートフォン',equipmentKind:'mobile',
        product:'Model-Z',assetDepartment:'営業',groupId:'helpdesk',assignedUserId:'requester',status:'in_use',location:'東京'})){
        f.elements[key].value=value;
      }
      setKind('service');setKind('device');
      if(f.elements.product.value!=='Model-Z'||!f.reportValidity())throw new Error('Equipment draft not retained');
      f.requestSubmit();
    })()`);
    await until("document.querySelector('#item-detail .props')?.innerText.includes('所属不一致')");
    const detail=await evaluate("document.querySelector('#item-detail .props').innerText");
    for(const label of ['総務','営業','Model-Z','モバイル']) assert.ok(detail.includes(label),detail);
    await rerender(()=>evaluate(`(()=>{
      const f=document.querySelector('#asset-filters');
      f.elements.ledger.value='department'; f.elements.equipmentKind.value='mobile';f.requestSubmit();
    })()`));
    await until("location.hash.includes('ledger=department') && document.querySelectorAll('#main .operation-row').length===1");
    await size(375);
    await until("document.documentElement.scrollWidth<=375");
    await click('#main .operation-row');
    await click('[data-action="asset-edit"]');
    await evaluate(`(()=>{
      const f=document.querySelector('#asset-edit');
      f.elements.assetDepartment.value='総務';f.requestSubmit();
    })()`);
    await until("!document.querySelector('dialog').open && !document.querySelector('#main .operation-row')");
    assert.ok(await evaluate("location.hash.includes('ledger=department')"));
    assert.equal((await s.list('ledger=department')).length,0);
  });
});


test('legacy CSV preserves equipment attributes, exposes reassignment drift and flags newly imported devices',async t=>{
  const s=await fixture(t);
  const {targetId:id}=await ok(await s.create());
  const csv=['資産ID,名称,分類,状態,担当グループ,利用者,設置場所',
    'ph4-pc-01,移管PC,端末,利用中,helpdesk,platform-agent,東京',
    'B-02,新端末,端末,在庫,helpdesk,,東京',
    'b-02,重複,端末,在庫,helpdesk,,東京'].join('\n');
  const receipt=await ok(await s.call('assets/import',s.admin,{csv,hasHeader:true}));
  assert.deepEqual(receipt.summary,{total:3,valid:2,invalid:1,create:1,update:1,unchanged:0});
  const current=await s.read(id);
  assert.equal(current.assigned_user_id,'platform-agent');
  assert.equal(current.product,pc.equipment.product);
  assert.equal(current.ledger_issue,'department');
  assert.deepEqual((await s.list('ledger=review')).map(x=>x.ledger_issue).sort(),['department','unregistered']);
  // Assignment permits reading the base asset. Only the responsible team can reconcile it.
  const personal=await s.read(id,s.other);
  assert.equal(personal.can_manage,false);
  assert.equal(personal.asset_department,null);
  assert.equal(personal.user_department,null);
  assert.equal((await s.list('ledger=review',s.other)).length,0);
  assert.equal((await s.list('q=Model',s.other)).length,0);
  assert.equal((await s.call('assets/'+id,s.other,{version:current.version,equipment:pc.equipment},'PATCH')).status,403);
});
