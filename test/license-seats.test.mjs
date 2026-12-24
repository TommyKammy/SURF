import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

const license='d0000000-0000-4000-8000-000000000004';
const path='licenses/'+license;
const seat=n=>'22222222-2222-4222-8222-'+String(n).padStart(12,'0');
async function setup(t) {
  const s=await site(t,'alpha');
  const [agent,other,admin,requester]=await Promise.all(['agent','platform-agent','admin','requester'].map(s.login));
  const sql=(query,...args)=>s.db.prepare(query).bind(...args);
  const get=(params={},user=agent)=>s.call(path+'?'+new URLSearchParams(params),user).then(ok);
  const release=(id,user=agent)=>s.call(path+'/seats/'+id+'/release',user,{reason:'returned'});
  // Zoom already has one holder. Keep most names identical across page boundaries.
  await sql('UPDATE saas_licenses SET seats=1100 WHERE id=?',license).run();
  const add=async (start,count)=>{
    const data=JSON.stringify(Array.from({length:count},(_,i)=>start+i));
    await sql(`INSERT INTO users(id,issuer,subject,name,email,role,active)
      SELECT 'fixture'||value,'synthetic','fixture'||value,
        CASE WHEN value=1000 THEN '最後の利用者' ELSE 'Test User' END,
        'seat_'||value||'@example.test','requester',value<>3 FROM json_each(?)`,data).run();
    await sql(`INSERT INTO saas_license_assignments(id,license_id,user_id,assigned_by,assigned_at)
      SELECT printf('22222222-2222-4222-8222-%012d',value),?,'fixture'||value,'admin','2026-01-01T00:00:00.000Z'
      FROM json_each(?)`,license,data).run();
  };
  return {...s,sql,get,release,add,agent,other,admin,requester};
}

test('999, 1000, 1001 and 1002 seats: all current holders are reachable once, with exact totals and release history',async t=>{
  const s=await setup(t);
  let n=1;
  for (const count of [999,1000,1001,1002]) {
    await s.add(n-1,count-n);
    n=count;
    const first=await s.get();
    assert.equal(first.license.used,n);
    assert.equal(first.matched,n);
    assert.equal(first.seats.length,Math.min(1000,n));
    assert.equal(first.seats[0].userActive,false);
    assert.equal(Boolean(first.nextCursor),n>1000);
    const all=[...first.seats];
    if (first.nextCursor) {
      const more=await s.get({cursor:first.nextCursor});
      assert.equal(more.nextCursor,null);
      all.push(...more.seats);
    }
    assert.equal(all.length,n);
    assert.equal(new Set(all.map(row=>row.id)).size,n);
  }
  const first=await s.get({limit:100,q:'test user'});
  assert.equal(first.matched,1000);
  const ids=first.seats.map(row=>row.id);
  let cursor=first.nextCursor;
  while (cursor) {
    const next=await s.get({cursor,q:'test user',limit:100});
    ids.push(...next.seats.map(row=>row.id));
    cursor=next.nextCursor;
    assert.ok(ids.length<=1000);
  }
  assert.equal(new Set(ids).size,1000);
  const target=(await s.get({q:'SEAT_1000@EXAMPLE.TEST'})).seats[0];
  assert.equal(target.id,seat(1000));
  assert.equal((await s.get({q:'%'})).matched,0);
  assert.equal((await s.get({q:'最後'})).matched,1);
  assert.equal((await s.release(target.id,s.other)).status,403);
  const raced=await Promise.all([s.release(target.id),s.release(target.id,s.admin)]);
  assert.deepEqual(raced.map(r=>r.status).sort(),[200,409]);
  const after=await s.get({q:'最後'});
  assert.equal(after.license.used,1001);
  assert.equal(after.license.free,99);
  assert.equal(after.matched,0);
  assert.equal(after.seats.length,0);
  assert.equal(after.history.filter(entry=>entry.id===target.id).length,1);
});

test('a cursor survives release of its anchor and rechecks the license and current permissions',async t=>{
  const s=await setup(t);
  await s.add(0,8);
  const first=await s.get({limit:3});
  const expected=(await s.get()).seats.slice(3).map(row=>row.id);
  const cursor=first.nextCursor;
  await ok(await s.release(cursor));
  await ok(await s.release(first.seats[0].id));
  assert.deepEqual((await s.get({cursor})).seats.map(row=>row.id),expected);
  for (const query of ['limit=0','limit=1001','cursor=invalid','cursor=e0000000-0000-4000-8000-000000000001']) {
    assert.equal((await s.call(path+'?'+query,s.agent)).status,400);
  }
  assert.equal((await s.call(path+'?cursor='+cursor,s.requester)).status,403);
  await s.sql("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  const detail=await s.get({cursor});
  assert.equal(detail.license.canManage,false);
  assert.equal((await s.release(expected[0])).status,403);
});

test('Chrome: search, page and release beyond seat 1000, with a read-only English view',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await s.add(0,1001);
  await s.sql("UPDATE users SET language='en' WHERE id='platform-agent'").run();
  for (const persona of ['platform-agent','agent']) await browser(t,async({cdp,evaluate,until})=>{
    const readonly=persona==='platform-agent';
    const click=async selector=>{
      const node=`document.querySelector('${selector}')`;
      await until('!!'+node+'?.offsetWidth');
      await evaluate(node+'.click()');
    };
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:readonly?375:1366,height:900,mobile:false,deviceScaleFactor:1});
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate("location.hash='#licenses?id="+license+"'");
    const status="document.querySelector('#license-seats [role=status]')?.innerText";
    await until(status+"?.includes('1 / 11')");
    if (readonly) assert.match(await evaluate(status),/Matching seats: 1002/);
    const next='[data-action=license-next]';
    await click(next);
    await until(status+"?.includes('2 / 11')");
    await click('[data-action=license-previous]');
    await until(status+"?.includes('1 / 11')");
    const search=async q=>evaluate(`{const form=document.querySelector('#license-seat-search');
      form.elements.q.value=${JSON.stringify(q)};form.requestSubmit()}`);
    await search('seat_1000@EXAMPLE.TEST');
    await until("document.querySelectorAll('#license-seats .seat-row').length===1");
    assert.match(await evaluate("document.querySelector('#license-seats .seat-row').innerText"),/最後の利用者/);
    assert.ok(await evaluate("document.querySelector('#item-detail').scrollWidth<=document.querySelector('#item-detail').clientWidth+1"));
    const release='#license-seats [data-action=license-release]';
    if (readonly) {
      assert.equal(await evaluate(`!!document.querySelector('${release}')`),false);
      assert.equal(await evaluate("!!document.querySelector('#license-assign')"),false);
      return;
    }
    await click('[data-action=license-clear]');
    await until(status+"?.includes('1 / 11')");
    for (let page=2;page<=11;page++) {
      await click(next);
      await until(status+`?.endsWith('· ${page} / 11')`);
    }
    assert.equal(await evaluate("document.querySelectorAll('#license-seats .seat-row').length"),2);
    await evaluate("window.confirm=message=>{window.question=message;return true}");
    await click(release+'[data-seat="'+seat(1000)+'"]');
    await until("document.querySelector('#item-detail .props')?.innerText.includes('1001 / 1100')");
    assert.match(await evaluate('window.question'),/最後の利用者.*返却/);
    assert.match(await evaluate("document.querySelector('#item-detail .props').innerText"),/空き 99 席/);
    await search('最後の利用者');
    await until(status+"?.endsWith('該当 0 席')");
    assert.equal(await evaluate("document.querySelectorAll('#license-seats .seat-row').length"),0);
  });
});

test('holder renames across a cursor preserve every seat, while swaps invalidate the affected pages',async t=>{
  const s=await setup(t);
  await s.add(0,201);
  const first=await s.get({limit:100});
  const search=await s.get({limit:100,q:'Test User'});
  const rename=async (id,name)=>{
    const version=await s.sql('SELECT version FROM users WHERE id=?',id).first('version');
    await ok(await s.call('users/'+id,s.admin,{version,name},'PATCH'));
  };
  await rename(first.seats.at(-1).userId,'Z replaced');
  await rename('fixture199','A replaced');
  const second=await s.get({limit:100,cursor:first.nextCursor});
  const third=await s.get({limit:100,cursor:second.nextCursor});
  assert.equal(first.pageRevision,second.pageRevision);
  assert.equal(new Set([...first.seats,...second.seats,...third.seats].map(r=>r.id)).size,202);
  assert.notEqual((await s.get({q:'Test User'})).pageRevision,search.pageRevision);
  await s.sql("UPDATE users SET active=1-active WHERE id IN ('fixture3','fixture199')").run();
  const swapped=await s.get({limit:100});
  assert.equal(first.license.reclaim,swapped.license.reclaim);
  assert.notEqual(first.pageRevision,swapped.pageRevision);
  await ok(await s.release(swapped.nextCursor));
  await s.add(201,1);
  const replaced=await s.get({limit:100});
  assert.equal(swapped.license.used,replaced.license.used);
  assert.notEqual(swapped.pageRevision,replaced.pageRevision);
});

test('Chrome: swapping two activity flags during paging refreshes to the current first page',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await s.add(0,201);
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    const login="document.querySelector('[data-action=login][data-id=agent]')";
    await until('!!'+login);
    await evaluate(login+'.click()');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate(`location.hash='#licenses?id=${license}'`);
    const status="document.querySelector('#license-seats [role=status]')?.innerText";
    const holder="document.querySelector('#license-seats .seat-row')?.innerText";
    await until(status+"?.includes('1 / 3')");
    assert.match(await evaluate(holder),/seat_3@/);
    const form="document.querySelector('#license-form')";
    const email="document.querySelector('#license-assign [name=email]')";
    await evaluate(`{
      const edit=${form};
      edit.closest('details').open=true;
      edit.elements.notes.value='Unsaved note';
      edit.elements.active.checked=false;
      ${email}.value='new@example.test';
      window.confirm=message=>{window.question=message;return false};
    }`);
    await s.sql("UPDATE users SET active=1-active WHERE id IN ('fixture3','fixture199')").run();
    const next="document.querySelector('[data-action=license-next]').click()";
    await evaluate(next);
    await until(holder+"?.includes('seat_199@')");
    assert.match(await evaluate(status),/1 \/ 3/);
    assert.equal(await evaluate(form+".closest('details').open"),true);
    assert.equal(await evaluate(form+'.elements.notes.value'),'Unsaved note');
    assert.equal(await evaluate(form+'.elements.active.checked'),false);
    assert.equal(await evaluate(email+'.value'),'new@example.test');
    assert.equal(await evaluate('!!window.question'),false);
    // Edits put back by a refresh are still unsaved: closing must ask first.
    await evaluate("document.querySelector('#item-detail [data-action=close-detail]').click()");
    await until("!!document.querySelector('#dialog[open] [data-detail-confirm=continue]')");
    await evaluate("document.querySelector('[data-detail-confirm=continue]').click()");
    await until("!document.querySelector('#dialog[open]')");
    assert.equal(await evaluate(form+'.elements.notes.value'),'Unsaved note');
    await evaluate(next);
    await until(status+"?.includes('2 / 3')");
    await s.sql("UPDATE saas_licenses SET notes='New revision',version=version+1 WHERE id=?",license).run();
    await evaluate(next);
    await until('!!window.question');
    assert.match(await evaluate('window.question'),/未保存/);
    assert.equal(await evaluate(form+'.elements.notes.value'),'Unsaved note');
    await evaluate('window.confirm=()=>true');
    await evaluate(next);
    await until(form+"?.elements.notes.value==='New revision'");
    assert.equal(await evaluate(email+'.value'),'');
    await evaluate(form+".elements.notes.value='Private draft'");
    await s.sql("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
    await evaluate(next);
    await until("!!document.querySelector('#license-seats') && !"+form);
    assert.equal(await evaluate("!!document.querySelector('#license-assign, #license-seats [data-action=license-release]')"),false);
    assert.doesNotMatch(await evaluate("document.querySelector('#item-detail').innerText"),/Private draft/);
  });
});

test('release rechecks both holder transitions and replays the original success only',async t=>{
  const s=await setup(t);
  await s.add(0,4);
  for (const [n,active] of [[3,false],[1,true]]) {
    const url=path+'/seats/'+seat(n)+'/release';
    const key=crypto.randomUUID();
    const release=expectedUserActive=>s.call(url,s.agent,{
      reason:active?'returned':'offboarding',expectedUserActive,
    },'POST',key);
    assert.equal((await release(String(active))).status,400);
    const toggle=()=>s.sql('UPDATE users SET active=1-active WHERE id=?','fixture'+n).run();
    await toggle();
    const stale=await release(active);
    assert.equal(stale.status,409);
    assert.equal((await stale.json()).code,'HOLDER_CHANGED');
    assert.equal(await s.sql('SELECT release_reason FROM saas_license_assignments WHERE id=?',seat(n)).first('release_reason'),null);
    await toggle();
    assert.equal((await ok(await release(active))).replay,false);
    await toggle();
    assert.equal((await ok(await release(active))).replay,true);
    assert.equal((await release(!active)).status,409);
    assert.equal(await s.sql('SELECT release_reason FROM saas_license_assignments WHERE id=?',seat(n)).first('release_reason'),
      active?'returned':'offboarding');
  }
});

test('Chrome: a reactivated holder stays assigned until the new release reason is confirmed',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await s.add(0,4);
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    const login="document.querySelector('[data-action=login][data-id=agent]')";
    await until('!!'+login);
    await evaluate(login+'.click()');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
    await evaluate(`location.hash='#licenses?id=${license}'`);
    const button=`document.querySelector('#license-seats [data-seat="${seat(3)}"]')`;
    await until(button+"?.dataset.reason==='offboarding'");
    await s.sql("UPDATE users SET active=1 WHERE id='fixture3'").run();
    await evaluate(`{
      window.prompts=[];
      window.confirm=q=>{prompts.push(q);return true};
      document.querySelector('#license-form [name=notes]').value='Keep draft';
      ${button}.click();
    }`);
    await until(button+"?.dataset.reason==='returned'");
    assert.match(await evaluate('prompts[0]'),/Test User.*退職/);
    assert.equal((await s.get()).license.used,5);
    await evaluate(button+'.click()');
    await until("!!document.querySelector('#license-seats') && !"+button);
    assert.match(await evaluate('prompts[1]'),/Test User.*返却/);
    assert.equal((await s.get()).history[0].reason,'returned');
    assert.equal(await evaluate("document.querySelector('#license-form [name=notes]').value"),'Keep draft');
  });
});
