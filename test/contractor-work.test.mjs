import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {publishContractors} from '../local/contractor-demo.mjs';

const target='employee-123';
const common={subject:'Synthetic',end:'2028-05-01',target};
const issue={itemId:'contract-start',revision:1,answers:{...common,supervisor:'Test',dept:'Dept',start:'2028-01-01',pesv:true}};
const disable={itemId:'contract-end',revision:1,answers:{...common,reason:'End'}};
async function setup(t) {
  const s=await site(t,'alpha',{contractorDemo:true,approvers:['manager']});
  const [admin,owner,platform,boss,desk]=await Promise.all(['admin','requester','platform-agent','manager','agent'].map(s.login));
  await publishContractors((path,body)=>s.call(path,admin,body).then(ok),{identity:true});
  const plan=async(body=issue)=>{
    const {targetId}=await ok(await s.call('requests',owner,body));
    const path='requests/'+targetId;
    await ok(await s.call(path+'/decision',boss,{decision:'approve',version:1}));
    assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_contract_jobs WHERE request_id=?').bind(targetId).first('n'),0);
    await ok(await s.call(path+'/decision',platform,{decision:'approve',version:2}));
    return 'tickets/'+(await ok(await s.call(path,owner))).request.ticket.id;
  };
  const job=async(path,actor=platform)=>(await ok(await s.call(path,actor))).ticket.contractJob;
  const run=(path,version,mode='execute',fault='none',reason='',key=crypto.randomUUID())=>
    s.call(path+'/contract-work',platform,{version,mode,fault,reason},'POST',key);
  const account=()=>s.db.prepare('SELECT active,contractor_group,version FROM surf_mock_accounts WHERE external_id=?').bind(target).first();
  return {...s,owner,admin,desk,platform,plan,run,job,account};
}

test('lost issue response reconciles once and disable removes the mock group without changing SURF users',async t=>{
  const s=await setup(t);
  const path=await s.plan();
  assert.equal((await s.job(path)).status,'ready');
  assert.equal(await s.job(path,s.owner),undefined);
  assert.equal((await s.call(path+'/contract-work',s.desk,{version:1,mode:'execute'})).status,404);
  const key=crypto.randomUUID();
  const lost=()=>s.run(path,1,'execute','lost','',key).then(ok);
  await lost();
  assert.equal((await lost()).replay,true);
  assert.equal((await s.job(path)).status,'check');
  assert.equal((await s.run(path,2)).status,409);
  await ok(await s.run(path,2,'reconcile'));
  assert.equal((await s.job(path)).status,'verified');
  assert.deepEqual(await s.account(),{active:1,contractor_group:1,version:1});
  const duplicate=await s.plan();
  await ok(await s.run(duplicate,1));
  assert.equal((await s.account()).version,1);
  const off=await s.plan(disable);
  await ok(await s.run(off,1,'execute','lost'));
  await ok(await s.run(off,2,'reconcile'));
  assert.deepEqual(await s.account(),{active:0,contractor_group:0,version:2});
  assert.equal(await s.db.prepare('SELECT count(*) n FROM users WHERE id=?').bind(target).first('n'),0);
  const late=await s.plan();
  await ok(await s.run(late,1));
  assert.equal((await s.job(late)).status,'manual');
  assert.equal((await s.account()).active,0);
});

test('partial result notifies staff only and requires reconciliation before manual continuation and closure',async t=>{
  const s=await setup(t);
  const path=await s.plan();
  const close=async()=>{
    const {ticket:a}=await ok(await s.call(path,s.platform));
    return s.call(path,s.platform,{version:a.version,status:'resolved',category:a.category,impact:a.impact,urgency:a.urgency,
      groupId:'platform',assigneeId:'platform-agent',tags:''},'PATCH');
  };
  await ok(await s.run(path,1,'execute','partial'));
  assert.equal((await close()).status,409);
  assert.deepEqual(await s.account(),{active:1,contractor_group:0,version:1});
  await ok(await s.call('deliveries/process',s.admin,{automatic:true}));
  const sent=(await s.db.prepare(`SELECT DISTINCT m.recipient_user_id FROM delivery_sink d
    JOIN delivery_messages m ON d.message_id=m.id WHERE m.event_id LIKE 'contract-alert:%'`).all()).results;
  assert.ok(sent.some(m=>m.recipient_user_id==='platform-agent'));
  assert.ok(!sent.some(m=>m.recipient_user_id==='requester'));
  assert.equal((await s.run(path,2,'manual','none','premature')).status,409);
  await ok(await s.run(path,2,'reconcile'));
  assert.equal((await s.run(path,3,'manual')).status,400);
  await ok(await s.run(path,3,'manual','none','Synthetic operator check'));
  assert.equal((await s.job(path)).result,'manual_match');
  assert.deepEqual(await s.account(),{active:1,contractor_group:1,version:2});
  await ok(await close());
});

test('failure before execution, competing retries, unknown disable target and period checks',async t=>{
  const s=await setup(t);
  assert.equal((await s.call('requests',s.owner,{...issue,answers:{...issue.answers,start:'2029-01-01'}})).status,400);
  const off=await s.plan(disable);
  await ok(await s.run(off,1));
  assert.equal((await s.job(off)).result,'missing');
  const path=await s.plan();
  await ok(await s.run(path,1,'execute','before'));
  assert.equal(await s.account(),null);
  await ok(await s.run(path,2,'reconcile'));
  const pair=await Promise.all([s.run(path,3),s.run(path,3)]);
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
  assert.equal((await s.account()).version,1);
  await ok(await s.run(off,2,'reconcile'));
  assert.equal((await s.job(off)).result,'superseded');
});

test('Chrome operator reconciles a lost response from the approved ticket',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const path=await s.plan();
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    await until("!!document.querySelector('[data-action=login][data-id=platform-agent]')");
    await evaluate("document.querySelector('[data-action=login][data-id=platform-agent]').click()");
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate(`location.hash='#ticket/${path.split('/')[1]}'`);
    await until("!!document.querySelector('#contract-work')");
    await evaluate("document.querySelector('#contract-work [name=fault]').value='lost'");
    await evaluate("document.querySelector('#contract-work button').click()");
    await until("document.querySelector('#contract-work button')?.innerText.includes('照合')");
    await evaluate("document.querySelector('#contract-work button').click()");
    await until("document.querySelector('[data-contract-job]')?.innerText.includes('既に反映済み')");
  });
});

test('a later matched issue supersedes a pending disable without another provider write',async t=>{
  const s=await setup(t);
  await ok(await s.run(await s.plan(),1));
  const old=await s.plan(disable),current=await s.plan();
  const key=crypto.randomUUID();
  const match=()=>s.run(current,1,'execute','none','',key).then(ok);
  await match();
  assert.equal((await match()).replay,true);
  assert.equal((await s.job(current)).result,'matched');
  await ok(await s.run(old,1));
  assert.equal((await s.job(old)).result,'superseded');
  await ok(await s.run(old,2,'reconcile'));
  assert.equal((await s.job(old)).status,'manual');
  assert.deepEqual(await s.account(),{active:1,contractor_group:1,version:1});
});

test('a later fault-before check does not supersede an earlier pending issue in mock mode',async t=>{
  const s=await setup(t);
  const old=await s.plan();
  const later=await s.plan();
  await ok(await s.run(later,1,'execute','before'));
  const laterJob=await s.job(later);
  assert.equal(laterJob.status,'check');
  assert.equal(laterJob.result,'unreachable');
  await ok(await s.run(old,1));
  const oldJob=await s.job(old);
  assert.equal(oldJob.status,'verified');
  assert.equal(oldJob.result,'confirmed');
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_contract_order').first('n'),0);
});
