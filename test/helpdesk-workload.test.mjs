import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {setup,example,desk} from './proposal-helpers.mjs';
import {start} from '../local/runtime.mjs';
import {setupDialogue} from '../local/assist-dialog-fixture.mjs';
import {staffHandoff} from '../public/views/assist-handoff.js';
import {intakeAdvice} from '../public/intake-guidance.js';

const chrome={skip:!chromeAvailable};
async function visit(t,app,role,run) {
  await browser(t,async({cdp,evaluate,until})=>{
    const el=selector=>`document.querySelector(${JSON.stringify(selector)})`;
    async function click(selector) {
      await until(`!!${el(selector)} && !${el(selector)}.disabled`);
      await evaluate(el(selector)+'.click()');
    }
    await cdp.send('Page.navigate',{url:app.origin});
    await click('[data-action=login][data-id='+role+']');
    await until("location.hash==='#home' && !document.querySelector('#account').hidden");
    await run({cdp,evaluate,until,click,el});
  });
}

test('structured application constrains drafts on claim, refresh and reassignment',async t=>{
  const s=await site(t,'alpha',{intake:true});
  const [user,agent,admin,peer]=await Promise.all(['requester','agent','admin','desk-peer'].map(s.login));
  for (const product of ['WordPress','Excel']) {
    await ok(await s.call('articles',admin,{title:product+' の起動エラー',body:product+' 専用のアドインを確認してください。',
      category:'IT',publication:'publish',visibility:'company'}));
  }
  for(const application of ['Word','Ｅｘｃｅｌ']) {
    const {ticket}=await ok(await s.call('tickets',user,{title:'起動エラー',description:'起動できません。エラーが出ます。',
      intakeVersion:'1',topic:'app',application,impact:1,urgency:1}));
    const path='tickets/'+ticket.id;
    const accepted=await ok(await s.call(path+'/accept',agent,{}));
    const read=(actor,body)=>s.call(path+'/assist',actor,body).then(ok);
    const initial=await read(agent);
    assert.equal(initial.status,'ready');
    if(application==='Word') {
      assert.equal(initial.suggestion.draft,'');
      assert.equal(initial.suggestion.action,'clarify');
      continue;
    }
    assert.match(initial.suggestion.draft,/Excel/);
    // A draft prepared before product-aware ranking cannot be sent as-is.
    await s.db.prepare("UPDATE ticket_assist_runs SET model='local-extractive-v2' WHERE id=?").bind(initial.suggestion.id).run();
    assert.equal((await read(agent)).status,'stale');
    const {id,article,draft}=initial.suggestion;
    assert.equal((await s.call(path+'/replies',agent,{visibility:'public',assistId:id,articleId:article.id,
      articleVersion:article.version,body:draft})).status,409);
    assert.equal((await read(agent,{provider:'local'})).suggestion.article.id,article.id);
    await ok(await s.call(path+'/handover',agent,{version:accepted.ticket.version,groupId:'helpdesk',assigneeId:'desk-peer'}));
    assert.equal((await read(peer)).suggestion.article.id,article.id);
    assert.equal((await ok(await s.call(path,user))).replies.length,0);
  }
});

test('Teams recovers before and after commit, and a later intentional repeat is distinct',chrome,async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true});
  const owner=await s.login('requester');
  const {ticket}=await ok(await s.call('tickets',owner,{title:'VPN 接続失敗',description:'接続できません',
    topic:'network',intakeVersion:'1',impact:2,urgency:2}));
  const body='VPN は再起動後も接続できません。';
  const replies=async()=> (await ok(await s.call('tickets/'+ticket.id,owner))).replies.map(r=>r.body);
  await visit(t,s,'requester',async({cdp,click,until,evaluate,el})=>{
    const form=el('#create-ticket');
    const fill=(field,value)=>evaluate(`(()=>{
      const input=${form}.elements.${field};
      input.value=${JSON.stringify(value)};
      for(const type of ['input','change']) input.dispatchEvent(new Event(type,{bubbles:true}));
    })()`);
    for(const stage of ['before','after','retry','new']) {
      if(stage==='new') await evaluate("location.hash='#home'");
      else if(stage!=='before') await cdp.send('Page.reload',{});
      await click('#main [data-action=new-ticket]');
      await until('!!'+el('#create-ticket [name=channel]'));
      if(stage==='before'||stage==='new') await fill('description',body);
      else assert.equal(await evaluate(form+'.elements.description.value'),body);
      await fill('channel','teams');
      await click('[data-teams-review]');
      const lose=stage==='before'||stage==='after';
      if(lose) await evaluate(`(()=>{
        const original=window.fetch;
        window.fetch=async(...args)=>{
          if(!String(args[0]).endsWith('/channel-replies')) return original(...args);
          if(${stage==='after'}) await original(...args);
          throw new TypeError('offline');
        };
      })()`);
      await click('[data-teams-confirm]');
      await until(lose ? el('[data-teams-failure]')+'?.hidden===false' : '!!'+el('[data-reply-source]'));
      assert.deepEqual(await replies(),stage==='before'?[]:stage==='new'?[body,body]:[body]);
    }
  });
});

test('a distinct urgent alert stays visible and a peer decision cannot strand an empty page',chrome,async t=>{
  const s=await setup(t);
  const admin=await s.login('admin');
  const ids=[];
  for(let i=0;i<21;i++) ids.push(await s.propose({...example,externalRef:'ref-'+i,
    ...(i===1?{title:'拠点通信停止',impact:3,urgency:3}:{impact:1,urgency:1})}));
  const {items}=await ok(await s.call(desk,admin));
  assert.equal(items[1].id,ids[1]);
  assert.equal(items[0].similarCount,20);
  await visit(t,s,'agent',async({click,until,evaluate,el})=>{
    await evaluate("location.hash='#tickets'");
    await until('!!'+el('[data-ticket-list]'));
    await click('[data-action=incident-proposals]');
    const urgent=el('[data-proposal="'+ids[1]+'"]');
    await until('!!'+urgent+'?.getClientRects().length');
    assert.match(await evaluate(urgent+'.innerText'),/拠点通信停止.*緊急度 3/s);
    await click('[data-page="1"]');
    await until('!!'+el('[data-proposal="'+ids[20]+'"]'));
    await ok(await s.decide(await s.review(ids[20],admin),admin,'reject'));
    await click('[data-page="0"]');
    await until('!!'+urgent);
    assert.equal(await evaluate("document.querySelectorAll('[data-proposal]').length"),20);
    assert.equal(await evaluate("!!document.querySelector('[data-page=\"-1\"]')"),false);
  });
});

test('a direct dialogue handoff shows public recovery, never infers completion from free text',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {open,send,api}=await setupDialogue(app);
  const path=await open();
  await send(path,1,'BuildRunner',{tried:'まだ試していません',action:'human'});
  const brief=async()=>staffHandoff((await api('admin',path)).ticket,{role:'admin'});
  assert.doesNotMatch(await brief(),/実施済みの手順/);
  await api('requester',path+'/replies',{visibility:'public',body:'まだ起動できません'});
  await api('requester',path+'/replies',{visibility:'public',body:'再起動で復旧しました。'});
  await api('admin',path+'/replies',{visibility:'private',body:'内部調査メモ'});
  const html=await brief();
  assert.match(html,/直近の追記.*再起動で復旧しました。.*終了できるか/s);
  assert.doesNotMatch(html,/まだ起動できません|内部調査メモ/);
  const {ticket}=await api('requester',path);
  assert.equal(ticket.status,'open');
  assert.equal(ticket.assist_dialog.exchange,undefined);
  await api('admin',path+'/replies',{visibility:'public',body:'念のためもう一度ご確認ください。'});
  assert.match(await brief(),/担当者の直近の返信/);
});

test('staff ask about missing error details or disambiguate multiple applications',chrome,async t=>{
  const s=await site(t,'bench',{intake:false});
  const owner=await s.login('requester');
  await visit(t,s,'agent',async({click,until,evaluate,el})=>{
    for(const [description,expected] of [
      ['Ｆｉｒｅｆｏｘ で保存できません。今朝から毎回、保存をクリックするとエラーが出ます。昨日までは正常に使えました。',/エラーの文言や番号/],
      ['Firefox と Chrome を起動するとエラーが出ます。',/複数のアプリ/],
    ]){
      const title=intakeAdvice(description,null).title || '保存エラー';
      const {targetId}=await ok(await s.call('tickets',owner,{title,description,kind:'incident',category:'software',impact:1,urgency:1}));
      await evaluate("location.hash="+JSON.stringify('#ticket/'+targetId));
      await click('[data-action=accept-ticket]');
      await until('!!'+el('[data-assist-question]'));
      assert.match(await evaluate(el('[data-assist-question]')+'.innerText'),expected);
      assert.equal(await evaluate(el('#reply [name=body]')+'.value'),'');
    }
  });
});

test('pending Teams retries distinguish changed text and another case without persisting extra text',chrome,async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true});
  const owner=await s.login('requester');
  const create=async title=>(await ok(await s.call('tickets',owner,{title,description:'起動しません',
    topic:'network',intakeVersion:'1',impact:1,urgency:1}))).ticket.id;
  const a=await create('VPN 接続不可'), b=await create('VPN 接続障害');
  await visit(t,s,'requester',async({click,until,evaluate,el})=>{
    await click('#main [data-action=new-ticket]');
    await until('!!'+el('#create-ticket [name=channel]'));
    await evaluate(`(()=>{
      const original=window.fetch;
      window.attempts=[];
      window.fetch=async(...args)=>{
        if(!String(args[0]).endsWith('/channel-replies')) return original(...args);
        window.attempts.push(JSON.parse(args[1].body));
        throw new TypeError('offline');
      };
      const channel=document.querySelector('#create-ticket').elements.channel;
      channel.value='teams';
      channel.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until('!!'+el('[data-case]'));
    for (const [id,body] of [[a,'VPN 再起動'],[a,'VPN 別の回線'],[b,'VPN 再起動'],[a,'VPN 再起動']]) {
      await evaluate(`(()=>{
        const desc=document.querySelector('#create-ticket').elements.description;
        desc.value=${JSON.stringify(body)};
        desc.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await click('[data-case="'+id+'"] [data-teams-review]');
      await click('[data-teams-confirm]');
      await until(el('[data-teams-failure]')+'?.hidden===false');
      await click('[data-teams-back]');
    }
    const attempts=await evaluate('window.attempts');
    assert.deepEqual(attempts[0],attempts[3]);
    assert.equal(new Set(attempts.map(a=>a.messageId)).size,3);
    const records=await evaluate("Object.keys(localStorage).filter(k=>k.startsWith('surf.teams.pending.')).map(k=>localStorage.getItem(k))");
    assert.equal(records.length,3);
    assert.doesNotMatch(records.join(''),/VPN/);
  });
});
