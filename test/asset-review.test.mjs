import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {start,applyMigration} from '../local/runtime.mjs';
import {site,ok,browser,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fixture as clock} from './incident-delivery-helpers.mjs';

async function setup(t,options={},base) {
  const s=base??await site(t,'alpha',{entraLinks:{employee:'requester',boss:'manager'},...options});
  const [admin,agent,user,other]=await Promise.all(['admin','agent','requester','platform-agent'].map(s.login));
  const create=async(tag,assigned=true,extra={})=>(await ok(await s.call('assets',admin,{
    assetTag:tag,name:tag,category:'device',groupId:'helpdesk',location:'東京',serialNumber:tag+'-001',
    status:assigned?'in_use':'in_stock',assignedUserId:assigned?'requester':null,
    equipment:{kind:'pc',product:'Model',department:'総務'},...extra}))).targetId;
  const cmd=(action,body,actor=admin,key)=>s.call('asset-review/'+action,actor,body,'POST',key);
  const start=async()=>(await ok(await cmd('open',{title:'棚卸検証'}))).targetId;
  const dashboard=(query='')=>s.call('asset-review'+query,admin).then(ok);
  const mine=async(actor=user)=>(await ok(await s.call('asset-review/mine',actor))).items;
  const read=async id=>(await ok(await s.call('assets/'+id,admin))).asset;
  const csv=async id=>{
    const res=await s.call('asset-review/export?campaign='+id,admin);
    assert.equal(res.status,200);
    return res.text();
  };
  return {...s,admin,agent,user,other,create,cmd,start,dashboard,mine,read,csv};
}

test('count captures baseline, requires owner, invalidates stale replies and seals only corrected rows',async t=>{
  const s=await setup(t);
  const asset=await s.create('COUNT-1'),campaign=await s.start();
  assert.equal((await s.cmd('open',{title:'duplicate'})).status,409);
  const check={asset,campaign,revision:1,mode:'confirm'};
  assert.equal((await s.cmd('check',check,s.other)).status,409);
  assert.equal((await s.cmd('close',{campaign})).status,409);
  assert.equal((await s.call('asset-review',s.agent)).status,403);
  assert.equal((await s.call('asset-review/export?campaign='+campaign,s.user)).status,403);
  assert.deepEqual(await s.mine(s.other),[]);
  assert.equal((await s.mine())[0].asset,asset);
  await ok(await s.cmd('check',{...check,mode:'report',note:'大阪へ移転'},s.user));
  assert.equal((await s.dashboard()).items[0].state,'reported');
  assert.equal((await s.cmd('check',{...check,revision:2,version:1,mode:'verify',note:'確認済み'},s.user)).status,403);
  await ok(await s.call('assets/'+asset,s.admin,{version:1,location:'大阪'},'PATCH'));
  assert.equal((await s.dashboard()).items[0].state,'stale');
  assert.equal((await s.cmd('check',{...check,revision:2,version:1,mode:'refresh',note:'古い版'})).status,409);
  await ok(await s.cmd('check',{...check,revision:2,version:2,mode:'refresh',note:'場所を修正'}));
  const current=await s.mine();
  assert.equal(current[0].location,'大阪');
  assert.equal((await s.cmd('check',check,s.user)).status,409);
  await ok(await s.cmd('check',{...check,revision:3},s.user));
  await ok(await s.cmd('close',{campaign}));
  const closed=await s.csv(campaign);
  assert.match(closed,/東京.*大阪.*confirmed/);
  await ok(await s.call('assets/'+asset,s.admin,{version:2,location:'札幌'},'PATCH'));
  assert.equal(await s.csv(campaign),closed);
  assert.equal((await s.cmd('close',{campaign})).status,409);
  assert.equal((await s.dashboard()).items[0].location,'大阪');
  await s.start();
  assert.equal((await s.dashboard()).archive[0].id,campaign);
});

test('CSV imports physical results atomically, never writes the ledger or impersonates a holder',async t=>{
  const s=await setup(t);
  await s.create('A-10',false,{location:'=SUM(1,2)'});
  const holder=await s.create('B-20');
  const campaign=await s.start();
  const raw=await s.csv(campaign);
  assert.match(raw,/'=SUM/);
  const fill=(a,b)=>raw.split('\r\n').map((r,i)=>i===1||i===2?r.replace(/"",""$/,i===1?a:b):r).join('\r\n');
  const write=csv=>s.cmd('import',{csv,campaign});
  const confirm='"一致","実査済"';
  assert.equal((await write(fill(confirm,confirm))).status,409);
  assert.equal((await s.dashboard()).items[0].state,'physical');
  assert.equal((await write(raw+raw.split('\r\n')[1])).status,400);
  const file=fill(confirm,'"差異","場所違い"');
  await ok(await write(file));
  assert.equal((await write(file)).status,409);
  assert.deepEqual((await s.dashboard()).items.map(i=>i.state),['verified','reported']);
  assert.equal((await s.read(holder)).location,'東京');
  const correction={campaign,asset:holder,revision:2,version:1,note:'管理者現物照合済み'};
  assert.equal((await s.cmd('check',{...correction,mode:'verify'})).status,409);
  assert.equal((await s.cmd('close',{campaign})).status,409);
  await ok(await s.cmd('check',{...correction,mode:'refresh'}));
  const confirmOwner={campaign,asset:holder,revision:3,mode:'confirm'};
  assert.equal((await s.cmd('check',confirmOwner)).status,409);
  await ok(await s.cmd('check',confirmOwner,s.user));
  await ok(await s.cmd('close',{campaign}));
  assert.deepEqual((await s.dashboard()).items.map(i=>i.state),['verified','confirmed']);
});

test('personal invitation and seven-day reminder recheck recipient and response at commit',async t=>{
  const s=await setup(t,{},await clock(t));
  const a=await s.create('COUNT-A'),b=await s.create('COUNT-B');
  const campaign=await s.start();
  const mail=async()=>(await s.db.prepare('SELECT * FROM surf_count_mail ORDER BY kind').all()).results;
  const day=n=>new Date(Date.now()+86400000*n).toISOString();
  await s.tick(day(0));
  await s.tick(day(6));
  assert.equal((await mail()).length,2);
  const answer=()=>s.cmd('check',{mode:'confirm',campaign,asset:a,revision:1},s.user).then(ok);
  await s.tick(day(8),crypto.randomUUID(),100,answer);
  await s.tick(day(9));
  const sent=await mail();
  assert.equal(sent.length,3);
  assert.equal(sent.find(m=>m.kind==='reminder').asset,b);
  assert.ok(sent.every(m=>m.recipient==='requester' && !m.body.includes('COUNT-')));
  assert.equal((await s.mine())[0].mail,'reminder');
});

test('Entra routes transferred staff to review, manual correction changes all four fields, stale and unconfirmed moves fail',async t=>{
  const s=await setup(t);
  const asset=await s.create('MOVE-01');
  const data={company:'alpha',revision:1,users:[{externalId:'employee',department:'開発',managerExternalId:'boss',active:true}]};
  const path='directory-sync/entra';
  const {preview}=await ok(await s.call(path,s.admin,{...data,dryRun:true}));
  assert.equal((await s.dashboard()).pending,0);
  await ok(await s.call(path,s.admin,{...data,dryRun:false,preview}));
  const moves=async()=>(await s.dashboard('?section=moves')).items;
  assert.equal((await s.read(asset)).asset_department,'総務');
  const decide=(id,actor,mode='apply')=>s.cmd('decide',{id,mode,reason:'確認済'},actor);
  const id=(await moves())[0].id;
  assert.equal((await decide(id,s.agent)).status,403);
  await ok(await decide(id));
  assert.equal((await s.read(asset)).asset_department,'開発');
  const propose=()=>s.cmd('propose',{tag:'MOVE-01',holder:'platform-agent',location:'横浜',group:'platform'});
  await ok(await propose());
  const old=(await moves())[0].id;
  await ok(await s.call('assets/'+asset,s.admin,{location:'変更',version:2},'PATCH'));
  assert.equal((await decide(old)).status,409);
  await ok(await decide(old,s.admin,'dismiss'));
  await ok(await propose());
  await ok(await decide((await moves())[0].id));
  const after=await s.read(asset);
  assert.equal(after.location,'横浜');
  assert.equal(after.group_id,'platform');
  assert.equal(after.assigned_user_id,'platform-agent');
  assert.equal(after.asset_department,after.user_department);
  assert.equal((await s.dashboard('?section=history')).items.length,3);
  await s.db.prepare("UPDATE users SET active=0,version=version+1 WHERE id='platform-agent'").run();
  assert.equal((await decide((await moves())[0].id)).status,400);
  assert.equal((await s.dashboard()).pending,1);
});

test('scheduled synthetic Intune refresh and repeated manual collection retain missing assets',async t=>{
  const s=await setup(t,{contractorDemo:true});
  const run=()=>s.cmd('collect',{}).then(ok);
  const list=async()=>(await s.dashboard('?section=intune')).items;
  const id=await s.create('MISSING');
  await ok(await s.call('deliveries/process',s.admin,{automatic:true}));
  assert.deepEqual((await list()).map(v=>v.state),['missing','matched']);
  await s.db.prepare("UPDATE surf_mock_devices SET serial='DIFFERENT'").run();
  await ok(await s.call('deliveries/process',s.admin,{automatic:true}));
  assert.equal((await list()).some(x=>x.state==='matched'),true);
  await run();await run();
  assert.equal((await list()).length,2);
  assert.ok((await list()).some(x=>x.state==='serial'));
  await s.db.prepare("DELETE FROM surf_mock_devices").run();
  await run();
  assert.ok((await list()).every(x=>x.state==='missing'));
  assert.equal((await s.read(id)).status,'in_use');
  assert.equal((await s.cmd('collect',{},s.agent)).status,403);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_intune_runs').first('n'),1);
});

test('Chrome admin takes a count and reviews Intune, requester verifies only their own device on mobile',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t,{contractorDemo:true});
  const admin=async({cdp,evaluate,until},persona)=>{
    const click=async selector=>{
      await until(`!!document.querySelector('${selector}')?.offsetWidth`);
      await evaluate(`document.querySelector('${selector}').click()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:persona==='requester'?375:1366,
      height:900,mobile:false,deviceScaleFactor:1});
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await evaluate("location.hash='#assets'");
    if(persona==='admin'){
      await click('a[href="#assets?view=inventory"]');
      await until("!!document.querySelector('[data-review=open]')");
      await evaluate("document.querySelector('[data-review=open] input').value='定期棚卸'");
      await click('[data-review=open] button');
      await until("document.querySelector('[data-review-page]')?.innerText.includes('PC-DEMO-01')");
      const current=await s.dashboard();
      const item=current.items.find(r=>r.asset_tag==='PC-DEMO-01');
      await ok(await s.cmd('check',{campaign:current.campaign.id,asset:item.asset,revision:item.revision,
        mode:'report',note:'設置場所の再照合'},s.user));
      await click('a[href*="filter=reported"]');
      await until(`!!document.querySelector('[data-review=check] input[value="refresh"]')`);
      assert.equal(await evaluate(`!!document.querySelector('[data-review=check] input[value="verify"]')`),false);
      await evaluate(`document.querySelector('[data-review=check] [name=note]').value='場所を照合しました'`);
      await click('[data-review=check] button');
      await until("!document.querySelector('[data-review=check]')");
      assert.equal((await s.dashboard()).items.find(r=>r.asset===item.asset).state,'waiting');
      await click('a[href*="section=intune"]');
      await click('[data-review=collect] button');
      await until("document.querySelector('[data-review-page]')?.innerText.includes('SYNTH-001')");
    }else{
      await click('a[href*="section=mine"]');
      await until("!!document.querySelector('[data-review=check]')");
      assert.equal(await evaluate("!!document.querySelector('[data-review=collect],[data-review=open],a[download]')"),false);
      assert.equal(await evaluate("document.querySelector('[data-review-page]').getBoundingClientRect().right<=innerWidth"),true);
      await click('[data-review=check] button');
      await until("document.querySelector('[data-review-page]')?.innerText.includes('回答待ちの機器はありません')");
    }
  };
  await browser(t,args=>admin(args,'admin'));
  await browser(t,args=>admin(args,'requester'));
  assert.equal((await s.dashboard()).items[0].state,'confirmed');
});

test('concurrent open, same-key retry, unrelated company and reassignment before delivery',async t=>{
  const s=await setup(t,{},await clock(t));
  const asset=await s.create('TRANSFER-A');
  const open=()=>s.cmd('open',{title:'並行棚卸'});
  const pair=await Promise.all([open(),open()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  const {targetId:campaign}=await ok(pair.find(r=>r.ok));
  const beta=await site(t,'bravo');
  const admin=await beta.login('admin');
  assert.equal((await beta.call('asset-review/export?campaign='+campaign,admin)).status,404);
  const assign=()=>s.call('assets/'+asset+'/assignment',s.admin,{version:1,userId:'platform-agent'}).then(ok);
  await s.tick(new Date().toISOString(),crypto.randomUUID(),100,assign);
  assert.equal(await s.db.prepare('SELECT COUNT(*) n FROM surf_count_mail').first('n'),0);
  assert.deepEqual(await s.mine(),[]);
  assert.deepEqual(await s.mine(s.other),[]);
  const key=crypto.randomUUID();
  const refresh=()=>s.cmd('check',{campaign,asset,mode:'refresh',version:2,revision:1,note:'異動確認'},s.admin,key).then(ok);
  await refresh();
  assert.equal((await refresh()).replay,true);
  await s.tick(new Date().toISOString());
  assert.equal((await s.mine(s.other))[0].mail,'request');
  assert.deepEqual(await s.mine(),[]);
  assert.equal((await s.cmd('check',{campaign,asset,revision:2,mode:'confirm'},s.user)).status,409);
});

test('directory transfer cannot rewrite a loan recipient while a spare is out',async t=>{
  const s=await setup(t);
  const id=await s.create('LOCK-1');
  await s.create('FREE-1',false);
  await ok(await s.cmd('propose',{tag:'LOCK-1',holder:'platform-agent',location:'福岡',group:'platform'}));
  const move=(await s.dashboard('?section=moves')).items[0];
  await ok(await s.call('assets/'+id+'/lifecycle',s.agent,{version:1,mode:'lend',assetTag:'FREE-1',reason:'故障',location:'東京'}));
  assert.equal((await s.cmd('decide',{id:move.id,mode:'apply',reason:'異動'})).status,409);
  assert.equal((await s.read(id)).assigned_user_id,'requester');
});

test('unmanaged, changed and unregistered mock devices never create assets or switch owners',async t=>{
  const s=await setup(t,{contractorDemo:true});
  await s.db.prepare("UPDATE surf_mock_devices SET managed=0").run();
  await s.db.prepare("INSERT INTO surf_mock_devices VALUES ('second','NOT-IN-LEDGER','OTHER','agent','Windows',1)").run();
  const run=async()=>{
    await ok(await s.cmd('collect',{}));
    return (await s.dashboard('?section=intune')).items.map(x=>x.state).sort();
  };
  assert.deepEqual(await run(),['unknown','unmanaged']);
  await s.db.prepare("UPDATE surf_mock_devices SET managed=1,user_id='agent' WHERE device_id='managed-001'").run();
  assert.deepEqual(await run(),['holder','unknown']);
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM assets WHERE asset_tag='NOT-IN-LEDGER'").first('n'),0);
  assert.equal(await s.db.prepare("SELECT assigned_user_id FROM assets WHERE asset_tag='PC-DEMO-01'").first('assigned_user_id'),'requester');
});

test('CSV registration fills missing equipment but never overwrites registered assets or completes a count',async t=>{
  const s=await setup(t);
  const id=await s.create('LEGACY',false,{equipment:undefined});
  const campaign=await s.start();
  const fill=async()=>{
    const [header,entry]=(await s.csv(campaign)).split('\r\n');
    const fields=entry.split(',');
    for(const [index,value] of [[8,'本社'],[9,'大阪'],[12,'pc'],[13,'Model A'],[17,'補完'],[18,'現物照合']])fields[index]='"'+value+'"';
    return s.cmd('import',{campaign,csv:header+'\r\n'+fields.join(',')});
  };
  await ok(await fill());
  const asset=await s.read(id);
  assert.equal(asset.equipment_kind,'pc');
  assert.equal(asset.product,'Model A');
  assert.equal(asset.asset_department,'本社');
  assert.equal(asset.location,'大阪');
  const after=(await s.dashboard()).items[0];
  assert.equal(after.state,'stale');
  assert.equal((await s.cmd('close',{campaign})).status,409);
  await ok(await s.cmd('check',{mode:'refresh',campaign,asset:id,revision:after.revision,version:asset.version,note:'確認済み'}));
  assert.equal((await fill()).status,409);
  assert.equal((await s.dashboard()).items[0].state,'physical');
});

test('directory round trips survive restart, invalidate pending links and require a new holder response',async t=>{
  const dir=await temporary(t);
  const open=async()=>setup(t,{},await site(t,'alpha',{},dir));
  let s=await open();
  const asset=await s.create('ROUND'),campaign=await s.start();
  const check=(mode,revision)=>s.cmd('check',{campaign,asset,mode,revision},s.user);
  const change=active=>s.db.prepare("UPDATE users SET active=?,version=version+1 WHERE id='requester'").bind(active).run();
  await ok(await check('confirm',1));
  await change(0);
  await change(1);
  await s.close();
  s=await open();
  const row=(await s.dashboard()).items[0];
  assert.equal(row.state,'stale');
  assert.equal((await s.cmd('close',{campaign})).status,409);
  const refresh=revision=>s.cmd('check',{campaign,asset,mode:'refresh',version:1,revision,note:'現所属を再照合'});
  assert.equal((await refresh(2)).status,409);
  await ok(await refresh(row.revision));
  assert.equal((await check('confirm',1)).status,409);
  const fresh=(await s.mine())[0];
  assert.equal(fresh.revision,row.revision+1);
  await ok(await check('confirm',fresh.revision));
  await ok(await s.cmd('close',{campaign}));
  const closed=await s.csv(campaign);
  await change(0);await change(1);
  assert.equal(await s.csv(campaign),closed);
});

test('upgrade makes legacy administrator checks and reverted directory changes stale only for active counts',async t=>{
  const {db,mf}=await start({persist:false});
  t.after(()=>mf.dispose());
  const migrate=async file=>applyMigration(db,'local-'+file+'-v1',
    await readFile(new URL('../local/'+file+'.sql',import.meta.url),'utf8'));
  for(const file of ['asset-ledger','device-work','asset-review'])await migrate(file);
  const sql=(query,...args)=>db.prepare(query).bind(...args);
  await db.batch([
    sql(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES ('old','admin','old','inventory.open','prior','old','{}','old',datetime('now'))`),
    sql(`INSERT INTO surf_counts VALUES ('past','Past','2024-01-01','old','2024-01-02','old'),
      ('active','Active','2024-01-02','old',NULL,NULL)`),
    ...['moved','verified'].flatMap(id=>[
      sql(`INSERT INTO assets(id,asset_tag,name,category,status,assigned_user_id,location,group_id,created_at,updated_at)
        VALUES (?,?,?,'device','in_use','requester','東京','helpdesk',datetime('now'),datetime('now'))`,id,id,id),
      sql("INSERT INTO surf_equipment VALUES (?,'pc','Demo','総務')",id),
    ]),
    sql(`INSERT INTO surf_count_items(campaign,asset,baseline,expected,status,last_event)
      SELECT c.id,v.id,v.snapshot,v.snapshot,CASE WHEN v.id='moved' THEN 'confirmed' ELSE 'verified' END,'old'
      FROM surf_counts c CROSS JOIN surf_count_live v WHERE v.id IN ('moved','verified')`),
    sql(`INSERT INTO surf_moves(asset,before_values,proposed,created,source)
      VALUES ('moved','{}','{}','2024-01-03 00:00:00','directory')`),
  ]);
  const rows=async campaign=>(await sql(`SELECT asset,revision,expected,state FROM surf_count_review
    WHERE campaign=? ORDER BY asset`,campaign).all()).results;
  const past=await rows('past');
  assert.deepEqual((await rows('active')).map(r=>r.state),['confirmed','verified']);
  assert.equal(await migrate('asset-review-recheck'),true);
  assert.equal(await migrate('asset-review-recheck'),false);
  assert.deepEqual(await rows('past'),past);
  assert.deepEqual((await rows('active')).map(r=>r.state),['stale','stale']);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});
