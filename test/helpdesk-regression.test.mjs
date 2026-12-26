import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {setup,example} from './proposal-helpers.mjs';
import {start} from '../local/runtime.mjs';
import {setupDialogue} from '../local/assist-dialog-fixture.mjs';
import {staffHandoff} from '../public/views/assist-handoff.js';
import {intakeAdvice} from '../public/intake-guidance.js';
import {summarize} from '../local/workload.mjs';
import sheet from '../local/workload-example.json' with {type:'json'};

test('a vendor name alone is insufficient evidence for a different symptom',async t=>{
  const s=await site(t,'alpha',{intake:true});
  const [owner,agent,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const publish=(title,body)=>s.call('articles',admin,{title,body,category:'IT',visibility:'company',publication:'publish'}).then(ok);
  await publish('Microsoft Teams（チームズ）のマイク設定','会議の音声設定からマイクを選び直してください。');
  async function claim(title){
    const {ticket}=await ok(await s.call('tickets',owner,{title,description:'起動してもすぐ落ちます。',
      topic:'teams',impact:1,urgency:1,intakeVersion:'1'}));
    const path='tickets/'+ticket.id;
    await ok(await s.call(path+'/accept',agent,{}));
    const {suggestion}=await ok(await s.call(path+'/assist',agent));
    const {replies}=await ok(await s.call(path,owner));
    assert.equal(replies.length,0);
    return suggestion;
  }
  const titles=['Teams が起動しない','Microsoft Teams が起動しない','Ｍｉｃｒｏｓｏｆｔ Teams（チームズ）が起動しない'];
  for(const title of titles) {
    const suggestion=await claim(title);
    assert.equal(suggestion.action,'clarify');
    assert.equal(suggestion.draft,'');
  }
  const article='Teams の起動エラー';
  await publish(article,'アプリの更新状況を確認してください。');
  for(const title of titles) assert.equal((await claim(title)).article?.title,article);
});

test('a later relapse in a long update overrides the opening recovery statement',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {open,send,api}=await setupDialogue(app);
  const path=await open();
  await send(path,1,'BuildRunner',{tried:'手順を実行しました',action:'human'});
  const message='再起動で復旧しました。'+'確認したファイルの一覧です。'+Array.from({length:28},(_,i)=>'report-'+i+'.txt').join('、')+'。しかし、その後同じ症状が再発しました。';
  await api('requester',path+'/replies',{visibility:'public',body:message});
  const {ticket,replies}=await api('admin',path);
  assert.ok(replies.some(r=>r.body===message));
  const next=exchange=>staffHandoff({...ticket,assist_dialog:{...ticket.assist_dialog,exchange}},
    {role:'admin'}).match(/data-brief-next>([^<]+)/)?.[1];
  assert.equal(ticket.status,'open');
  assert.equal(ticket.assist_dialog.exchange.requesterReply.length,241);
  assert.match(next(ticket.assist_dialog.exchange),/全文/);
  for (const prefix of ['復旧しました。','Fixed. ']) {
    const text=prefix+'📄'.repeat(240-prefix.length);
    assert.match(next({lastSpeaker:'requester',requesterReply:text}),/終了できるか/);
    assert.match(next({lastSpeaker:'requester',requesterReply:text+'x'}),/全文/);
  }
});

test('a fresh preview after conflict includes the newly created matching incident',async t=>{
  const s=await setup(t);
  const a=await s.login('agent'),b=await s.login('admin');
  const draft=async i=>s.propose({...example,externalRef:'match-'+i,title:'VPN 接続障害の通知'});
  const pending=await draft(5);
  const seeded=(await s.review(pending,a)).related.length;
  for(let i=0;i<5;i++) {
    await ok(await s.decide(await s.review(await draft(i),a),a));
    if(i+1+seeded===5) assert.equal((await s.review(pending,a)).moreRelated,undefined);
  }
  const old=await s.review(pending,a);
  assert.equal(old.related.length,5);
  assert.ok(old.related.every(item=>item.sameRequester && item.sameTitle));
  const recent=await ok(await s.decide(await s.review(await draft(6),b),b));
  const conflict=await s.decide(old,a);
  assert.equal(conflict.status,409);
  const current=await s.review(pending,a);
  assert.ok(recent.ticket.id);
  assert.equal(recent.ticket.title,'VPN 接続障害の通知');
  assert.equal(current.related.length,5);
  assert.equal(current.related[0].id,recent.ticket.id);
  assert.equal(current.related[0].sameRequester,0);
  assert.equal(current.moreRelated.remaining,seeded+1);
  // A different event may still be created after an informed decision.
  const newCase=await ok(await s.decide(current,a));
  assert.notEqual(newCase.ticket.id,recent.ticket.id);
});

test('staff can inspect cases beyond the proposal preview limit',{skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  const agent=await s.login('agent');
  const pending=await s.propose();
  const seeded=(await s.review(pending,agent)).related.length;
  const ids=[];
  for(let i=0;i<6;i++) {
    const id=await s.propose({...example,externalRef:'related-'+i});
    const {ticket}=await ok(await s.decide(await s.review(id,agent),agent));
    ids.push(ticket.id);
  }
  await browser(t,async({cdp,evaluate,until,go})=>{
    const click=async selector=>{
      const item=`document.querySelector(${JSON.stringify(selector)})`;
      await until(item+'?.getClientRects().length && !'+item+'.disabled');
      await evaluate(item+'.click()');
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id=agent]');
    await until("!!document.querySelector('#main [data-action=new-ticket]')");
    await go('#tickets');
    await click('[data-action=incident-proposals]');
    await click('[data-proposal="'+pending+'"]');
    await click('.proposal-desk button[type=submit]');
    await until("!!document.querySelector('[data-related-overflow]')");
    assert.ok((await evaluate("document.querySelector('[data-related-overflow]').innerText")).includes((seeded+1)+'件'));
    const visible=await evaluate("Array.from(document.querySelectorAll('[data-related-incident]'),a=>a.hash)");
    assert.deepEqual(visible,ids.slice(1).reverse().map(id=>'#ticket/'+id));
    const hash=await evaluate("document.querySelector('[data-related-overflow] a').hash");
    assert.ok(hash.startsWith('#tickets?'));
    const filter=new URLSearchParams(hash.split('?')[1]);
    assert.equal(filter.get('groupId'),'helpdesk');
    assert.ok(filter.get('category'));
    await cdp.send('Page.navigate',{url:s.origin+'/'+hash});
    await until(`location.hash===${JSON.stringify(hash)} && !document.querySelector('#dialog[open]') &&
      !!document.querySelector('[data-row-id="${ids[0]}"]')`);
  });
});

test('non-secret authentication issues still allow classification',()=>{
  const config={topics:[{id:'other'},{id:'security'}],applications:[]};
  for(const options of [config,null]) {
    for(const phrase of ['パスワードがリセットできません','認証コードが送信されません',
      'My password is no longer working','認証コードが送信されない']) {
      assert.equal(intakeAdvice(phrase,options).topic,'other',phrase);
      const warning=intakeAdvice(phrase+'。認証コードは123456',options);
      assert.match(warning.question,/削除/);
      assert.equal(warning.title,undefined);
      assert.doesNotMatch(JSON.stringify(warning),/123456/);
    }
    assert.equal(intakeAdvice('不正アクセスの疑い。パスワードがリセットされました。',options).topic,'security');
  }
});

test('provisional observations and missing operating time suppress savings',()=>{
  const x=structuredClone(sheet);
  x.cases.push({...x.cases[1],number:3,outcome:'handedOff',assist:'dialogue',reopened14d:null});
  const summary=summarize(x);
  assert.equal(summary.pending,1);
  assert.equal(summary.operatingMinutesPer100,null);
  x.cases[2].outcome='staffResolved';
  assert.equal(summarize(x).awaitingFollowup,1);
  x.cases[2].reopened14d=false;
  x.sharedSeconds.oversight=null;
  assert.equal(summarize(x).operatingMinutesPer100,null);
  x.sharedSeconds.oversight=90;
  assert.equal(summarize(x).operatingMinutesPer100,200);
});

test('Enter after a Teams version conflict must not create a new incident',{skip:!chromeAvailable},async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true});
  const [user,agent]=await Promise.all(['requester','agent'].map(s.login));
  const title='VPN 接続の障害';
  const {ticket}=await ok(await s.call('tickets',user,{title,description:'接続できません',
    topic:'network',impact:2,urgency:2,intakeVersion:'1'}));
  const path='tickets/'+ticket.id;
  const count=()=>s.db.prepare('SELECT count(*) n FROM surf_incidents').first('n');
  const before=await count();
  await browser(t,async({cdp,evaluate,until,rerender})=>{
    const el=selector=>`document.querySelector(${JSON.stringify(selector)})`;
    const click=async selector=>{
      await until('!!'+el(selector)+'?.getClientRects().length && !'+el(selector)+'.disabled');
      await evaluate(el(selector)+'.click()');
    };
    const fill=(field,value)=>evaluate(`(()=>{
      const input=document.querySelector('#create-ticket').elements[${JSON.stringify(field)}];
      input.value=${JSON.stringify(value)};
      for(const type of ['input','change']) input.dispatchEvent(new Event(type,{bubbles:true}));
    })()`);
    const enter=async()=>{
      await evaluate("document.querySelector('#create-ticket [name=title]').focus()");
      await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13});
      await cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
      await until("!document.querySelector('#create-ticket[aria-busy]')");
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id=requester]');
    await click('#main [data-action=new-ticket]');
    await until("!!document.querySelector('#create-ticket [name=channel]')");
    await fill('description','VPN に接続できない状況が続いています。');
    await fill('topic','network');
    await fill('title',title);
    await fill('channel','teams');
    await click('[data-teams-review]');
    assert.ok(await evaluate("document.querySelector('#create-ticket').checkValidity()"));
    await enter();
    assert.equal(await count(),before);
    await ok(await s.call(path+'/accept',agent,{}));
    await click('[data-teams-confirm]');
    await until("!!document.querySelector('[data-teams-rejected]')");
    assert.ok(await evaluate("document.querySelector('#create-ticket button[type=submit]').hidden"));
    await enter();
    const submit="#create-ticket button[type=submit]";
    assert.ok(await evaluate(el(submit)+'.disabled'));
    await fill('description','VPN の接続を再試行しました。');
    await enter();
    await click('[data-teams-refresh]');
    await until('!!'+el('[data-teams-review]'));
    await enter();
    assert.ok(await evaluate(el(submit)+'.disabled'));
    assert.ok(await evaluate("!document.querySelector('#create-ticket').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))"));
    assert.equal(await count(),before);
    const {replies}=await ok(await s.call(path,user));
    assert.equal(replies.length,0);
    await click('[data-teams-new]');
    assert.ok(await evaluate('!'+el(submit)+'.disabled && !'+el(submit)+'.hidden'));
    await rerender(() => click(submit));
    await until("location.hash.startsWith('#ticket/')");
    assert.equal(await count(),before+1);
  });
});

test('after reassignment only the new assignee can send, even after reassigning back',async t=>{
  const s=await site(t,'alpha',{intake:true});
  const [user,agent,peer,admin]=await Promise.all(['requester','agent','desk-peer','admin'].map(s.login));
  await ok(await s.call('articles',admin,{title:'Excel 起動エラー',body:'アドインを確認してください。',category:'IT',visibility:'company',publication:'publish'}));
  const {ticket}=await ok(await s.call('tickets',user,{title:'Excel が起動しない',description:'起動できません。',
    topic:'app',application:'Excel',impact:1,urgency:1,intakeVersion:'1'}));
  const path='tickets/'+ticket.id;
  const {ticket:a}=await ok(await s.call(path+'/accept',agent,{}));
  const read=async actor=>(await ok(await s.call(path+'/assist',actor))).suggestion;
  const move=(actor,version,assigneeId)=>s.call(path+'/handover',actor,{version,groupId:'helpdesk',assigneeId}).then(ok);
  const send=(actor,r)=>s.call(path+'/replies',actor,{visibility:'public',assistId:r.id,body:r.draft,articleId:r.article.id,articleVersion:r.article.version});
  const previous=await read(agent);
  await s.db.prepare("UPDATE ticket_assist_runs SET model='local-staff-v4' WHERE id=?").bind(previous.id).run();
  assert.equal((await ok(await s.call(path+'/assist',agent))).status,'stale');
  assert.equal((await send(agent,previous)).status,409);
  const first=(await ok(await s.call(path+'/assist',agent,{provider:'local'}))).suggestion;
  await move(agent,a.version,'desk-peer');
  assert.equal(await read(agent),null);
  const second=await read(peer);
  const b=(await ok(await s.call(path,peer))).ticket;
  await move(peer,b.version,'agent');
  assert.equal((await send(agent,first)).status,409);
  assert.equal((await send(peer,second)).status,409);
  await ok(await send(agent,await read(agent)));
  assert.equal((await ok(await s.call(path,user))).replies.length,1);
});
