import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {publishAdditionalForms} from '../local/phase3-catalog.mjs';

const form={itemId:'trial-custom-app',revision:1,answers:{
  subject:'Synthetic',phone:'000',start:'2030-04-01',device:'PC-DEMO-01',app:'Demo Editor',reason:'test'}};

async function setup(t) {
  const s=await site(t,'alpha',{contractorDemo:true,intake:true,approvers:['manager','service-owner']});
  const [admin,user,desk,manager,owner,infra]=await Promise.all(
    ['admin','requester','agent','manager','service-owner','platform-agent'].map(s.login));
  await publishAdditionalForms((path,data,method)=>s.call(path,admin,data,method).then(ok));
  const plan=async(changes={})=>{
    const {targetId}=await ok(await s.call('requests',user,{...form,answers:{...form.answers,...changes}}));
    const path='requests/'+targetId;
    for (const [index,actor] of [manager,owner,infra].entries()){
      assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_device_jobs WHERE request_id=?').bind(targetId).first('n'),0);
      await ok(await s.call(path+'/decision',actor,{version:index+1,decision:'approve'}));
    }
    return s.db.prepare('SELECT parent,deploy_task,check_task FROM surf_device_jobs WHERE request_id=?').bind(targetId).first();
  };
  const get=async(id,actor=desk)=>(await ok(await s.call('tickets/'+id,actor))).ticket;
  const job=async id=>(await get(id)).deviceJob;
  const run=(id,version,mode,fault,actor=desk,key)=>s.call('tickets/'+id+'/device-work',actor,{version,mode,fault},'POST',key);
  const complete=async id=>{
    const ticket=await get(id);
    return s.call('tickets/'+id,desk,{version:ticket.version,status:'resolved',category:ticket.category,
      impact:ticket.impact,urgency:ticket.urgency,groupId:ticket.group_id,assigneeId:ticket.assignee_id,tags:''},'PATCH');
  };
  return {...s,admin,user,desk,manager,infra,plan,get,job,run,complete};
}

test('Intune pilot waits for device evidence before completing children and parent',async t=>{
  const s=await setup(t);
  const {parent,deploy_task:deploy,check_task:check}=await s.plan();
  assert.equal((await s.get(parent,s.user)).deviceJob,undefined);
  assert.equal((await s.run(deploy,1,'deploy')).status,409);
  await ok(await s.run(deploy,1,'inspect'));
  assert.equal((await s.job(check)).serial,'SYNTH-001');
  await ok(await s.run(deploy,2,'deploy','pending'));
  assert.equal((await s.job(parent)).provider,'pending');
  for (const id of [deploy,check,parent]) assert.equal((await s.complete(id)).status,409);
  await ok(await s.run(check,3,'check'));
  const mismatch=await s.job(parent);
  assert.equal(mismatch.status,'mismatch');
  assert.equal(mismatch.installed,false);
  assert.equal((await s.complete(deploy)).status,409);
  await ok(await s.run(check,4,'check'));
  assert.equal((await s.job(parent)).status,'verified');
  await ok(await s.complete(deploy));
  assert.equal((await s.complete(parent)).status,409);
  await ok(await s.complete(check));
  await ok(await s.complete(parent));
  assert.equal((await s.get(parent,s.user)).status,'resolved');
});

test('failure, parallel retries, lost response and a second approved request never duplicate delivery',async t=>{
  const s=await setup(t);
  const {parent}=await s.plan();
  await ok(await s.run(parent,1,'inspect'));
  await ok(await s.run(parent,2,'deploy','failed'));
  assert.equal((await s.run(parent,3,'deploy')).status,409);
  await ok(await s.run(parent,3,'check'));
  assert.equal((await s.job(parent)).status,'failed');
  const key=crypto.randomUUID();
  const retry=key=>s.run(parent,4,'deploy','lost',s.desk,key);
  const pair=await Promise.all([retry(key),retry()]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  if(pair[0].ok) assert.equal((await ok(await retry(key))).replay,true);
  assert.equal((await s.job(parent)).status,'unknown');
  await ok(await s.run(parent,5,'check'));
  const next=(await s.plan()).parent;
  await ok(await s.run(next,1,'inspect'));
  assert.equal((await s.run(next,2,'deploy')).status,409);
  await ok(await s.run(next,2,'check'));
  assert.equal((await s.job(next)).status,'verified');
  assert.equal(await s.db.prepare('SELECT attempt FROM surf_mock_deployments').first('attempt'),2);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_device_attempts').first('n'),7);
});

test('a mismatched asset or disabled app cannot be deployed. Revalidate at closure',async t=>{
  const s=await setup(t);
  for (const changes of [{device:'unknown'},{app:'not approved'}]){
    const {parent}=await s.plan(changes);
    await ok(await s.run(parent,1,'inspect'));
    assert.equal((await s.job(parent)).status,'blocked');
    assert.equal((await s.job(parent)).serial,undefined);
    assert.equal((await s.run(parent,2,'deploy')).status,409);
  }
  const {parent,deploy_task}=await s.plan();
  await ok(await s.run(parent,1,'inspect'));
  await s.db.prepare("UPDATE surf_mock_devices SET user_id='agent'").run();
  assert.equal((await s.run(parent,2,'deploy')).status,409);
  await s.db.prepare("UPDATE surf_mock_devices SET user_id='requester'").run();
  await s.db.prepare("UPDATE assets SET serial_number='wrong' WHERE asset_tag='PC-DEMO-01'").run();
  assert.equal((await s.run(parent,2,'deploy')).status,409);
  await s.db.prepare("UPDATE assets SET serial_number='SYNTH-001' WHERE asset_tag='PC-DEMO-01'").run();
  await ok(await s.run(parent,2,'deploy'));
  await ok(await s.run(parent,3,'check'));
  await s.db.prepare('UPDATE surf_mock_apps SET enabled=0').run();
  assert.equal((await s.complete(deploy_task)).status,409);
  assert.equal((await s.job(parent)).serial,undefined);
});

test('operator access, company isolation and input are checked before acting',async t=>{
  const s=await setup(t);
  const {parent}=await s.plan();
  const beta=await site(t,'beta',{contractorDemo:true});
  assert.equal((await s.run(parent,1,'inspect',undefined,s.user)).status,403);
  assert.equal((await s.run(parent,1,'inspect',undefined,s.manager)).status,403);
  assert.equal((await s.run(parent,1,'inspect',undefined,s.infra)).status,404);
  assert.equal((await beta.call('tickets/'+parent+'/device-work',await beta.login('admin'),{mode:'inspect',version:1})).status,404);
  assert.equal((await s.call('tickets/'+parent+'/device-work',s.desk,{mode:'inspect',version:1,installed:true})).status,400);
  await ok(await s.run(parent,1,'inspect'));
  await s.db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.ok([401,403,404].includes((await s.run(parent,2,'deploy')).status));
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_mock_deployments').first('n'),0);
});

test('Chrome operator inspects a device and reconciles delayed installation',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const {parent}=await s.plan();
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    await until("!!document.querySelector('[data-action=login][data-id=agent]')");
    await evaluate("document.querySelector('[data-action=login][data-id=agent]').click()");
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate(`location.hash='#ticket/${parent}'`);
    const click=()=>evaluate("document.querySelector('#device-work button').click()");
    const shows=label=>until(`document.querySelector('[data-device-job]')?.innerText.includes('${label}')`);
    await shows('端末を照会');
    await click();
    await shows('SYNTH-001');
    await evaluate("document.querySelector('#device-work [name=fault]').value='lag'");
    await click();
    await shows('配布結果を照合');
    await click();
    await shows('一致しません');
    await click();
    await shows('端末への反映を確認しました');
    assert.equal(await evaluate("!!document.querySelector('#device-work')"),false);
  });
});
