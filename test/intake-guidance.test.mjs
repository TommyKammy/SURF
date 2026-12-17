import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intakeAdvice } from '../public/intake-guidance.js';
import { browser, site, ok } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

const config={
  topics:['network','pc','mobile','app','other','mail','teams','security'].map(id=>({id})),
  applications:[{name:'SAP'},{name:'Docu Sign'}],
  tree:{機器:{端末:['iPhone']},接続:{VPN:[]},アプリ:{Office:['Excel','Word']}},
};

test('requester intake uses current options, normalized words and complete unique paths',()=>{
  const sap=intakeAdvice('今朝からＳＡＰにログインできません',config);
  assert.equal(sap.topic,'app');
  assert.equal(sap.application,'SAP');
  assert.equal(sap.question,'');
  const unlisted=intakeAdvice('アプリ「Quill 2」でエラーが出ます',config);
  assert.equal(unlisted.application,'Quill 2');
  assert.doesNotMatch(unlisted.title,/Quill/);
  assert.equal(intakeAdvice('アプリ「Quill」とアプリ「Lark」',config).topic,undefined);
  assert.equal(intakeAdvice('Application "Quill" is failing',config,true).application,'Quill');
  assert.equal(intakeAdvice('SAPLING',config).topic,undefined);
  assert.equal(intakeAdvice('DocuSign の使い方を教えて',config).application,'Docu Sign');
  assert.equal(intakeAdvice('SAPにログインできません',{...config,applications:[]}).application,undefined);
  assert.equal(intakeAdvice('Teams が使えません',{...config,topics:[]}),null);
  assert.deepEqual(intakeAdvice('ＶＰＮに接続できません',config).path,['接続','VPN']);
  assert.deepEqual(intakeAdvice('Excelが動かない',config).path,['アプリ','Office','Excel']);
  assert.deepEqual(intakeAdvice('VPN の設定', {...config,tree:{A:{VPN:[]},B:{VPN:[]}}}).path,[]);
  assert.equal(intakeAdvice('Outlook でメールを送信できない',config).topic,'mail');
  assert.equal(intakeAdvice('How do I reset my password?',null,true).category,'account');
  assert.equal(intakeAdvice('My iPhone will not start',config,true).topic,'mobile');
  assert.equal(intakeAdvice('プリンタが動かない',config).topic,'pc');
  assert.equal(intakeAdvice('I cannot connect to the VPN',null,true).question,'When did this start?');
  assert.equal(intakeAdvice('I cannot connect to the VPN since yesterday',null,true).question,'');
});

test('uncertain input asks once, security takes priority, and subjects omit arbitrary text',()=>{
  for(const term of ['SAP と Excel','VPN と Teams','動きません']){
    const result=intakeAdvice(term,config);
    assert.equal(result.topic,undefined);
    assert.equal(result.title,undefined);
    assert.equal(result.question.split('？').length,2);
  }
  const security=intakeAdvice('不審なメールでSAPのパスワードを求められました',config);
  assert.equal(security.topic,'security');
  assert.equal(security.application,undefined);
  assert.deepEqual(security.path,[]);
  const warning=intakeAdvice('VPN パスワード：example',config);
  assert.equal(warning.title,undefined);
  assert.doesNotMatch(JSON.stringify(warning),/example/);
  const safe=intakeAdvice('田中 <example@invalid.test> TypeScript build error TS2307',null,true);
  assert.equal(safe.title,'TypeScript build error (TS2307)');
  assert.equal(safe.category,'software');
  assert.equal(safe.question,'');
});

test('account problems keep their classification while disclosed values still trigger a warning',()=>{
  for (const phrase of ['パスワードがわかりません','パスワードが分からない','認証コードが届きません',
    '認証コードが届かない','暗証番号が通りません','パスワードを忘れました','パスワードがロックされました',
    'パスワードは変更済みです','My password is expired','My passcode is not working']) {
    for (const settings of [config,null]) {
      const result=intakeAdvice(phrase,settings);
      assert.equal(result.topic,'other',phrase);
      assert.equal(result.category,'account',phrase);
      assert.doesNotMatch(result.question,/削除/);
    }
  }
  assert.equal(intakeAdvice('不正アクセスの疑い。パスワードが勝手に変更された',config).topic,'security');
  assert.equal(intakeAdvice('不審な通知で認証コードが勝手に届く',config).topic,'security');
  for (const phrase of ['パスワードはdummy','パスワードが1234','認証コードが１２３４５６','暗証番号：1234',
    'password is dummy','password=expired','token: example','access_token=example','API_KEY = example','-----BEGIN PRIVATE KEY-----',
    'パスワードがわかりません。認証コードは123456','My password is expired. Passcode is 123456']) {
    const result=intakeAdvice(phrase,config,true);
    assert.match(result.question,/Remove passwords/,phrase);
    assert.equal(result.title,undefined);
  }
});

async function portal(t,s,role,run) {
  await browser(t,async({cdp,evaluate,until})=>{
    const query=selector=>'document.querySelector('+JSON.stringify(selector)+')';
    const click=async selector=>{
      const el=query(selector);
      await until(el+'?.getClientRects().length && !'+el+'.disabled');
      await evaluate(el+'.click()');
    };
    const fill=async(name,value)=>{
      const result=await evaluate(`(() => {
        const field=document.querySelector('#create-ticket').elements.namedItem(${JSON.stringify(name)});
        if (field.disabled) return false;
        field.value=${JSON.stringify(value)};
        for(const event of ['input','change']) field.dispatchEvent(new Event(event,{bubbles:true}));
        return field.value;
      })()`);
      assert.equal(result,value);
    };
    const values=()=>evaluate("Object.fromEntries(new FormData(document.querySelector('#create-ticket')))");
    const open=async()=>{
      await click('#main [data-action=new-ticket]');
      await until("!!document.querySelector('#dialog[open] #create-ticket')");
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+role+']');
    await open();
    await run({cdp,evaluate,until,click,fill,values,open});
  });
}

test('Chrome keeps manual fields and consent, ignores composition and refuses outdated suggestions', {skip:!chromeAvailable}, async t=>{
  const s=await site(t,'bench',{intake:false});
  await portal(t,s,'requester',async({cdp,evaluate,click,fill,values,open})=>{
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:375,height:780,deviceScaleFactor:1,mobile:true});
    const hidden=()=>evaluate("document.querySelector('[data-apply-advice]').hidden");
    await evaluate("document.querySelector('#create-ticket textarea').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))");
    await fill('description','VPN に接続できない');
    assert.equal(await hidden(),true);
    await evaluate("document.querySelector('#create-ticket textarea').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))");
    assert.equal(await hidden(),false);
    assert.ok(await evaluate("document.querySelector('[data-intake-advice]').scrollWidth<=document.querySelector('[data-intake-advice]').clientWidth+1"));
    await evaluate("document.querySelector('#create-ticket textarea').value='Teams の設定方法を教えてください'");
    await click('[data-apply-advice]');
    assert.equal((await values()).title,'');
    await fill('title','自分で付けた件名');
    await fill('impact','3');
    await fill('urgency','1');
    await fill('kind','request');
    await click('[data-apply-advice]');
    const data=await values();
    assert.deepEqual([data.title,data.category,data.impact,data.urgency,data.kind],['自分で付けた件名','software','3','1','request']);
    assert.ok(!data.externalAssist && !data.autoReply && !data.autoEscalation);
    await fill('description','VPNがつながらない');
    assert.equal(await hidden(),true);
    await click('#create-ticket [data-action=close]');
    await open();
    assert.deepEqual(await values(),{...data,description:'VPNがつながらない'});
    await fill('category','other');
    assert.equal(await hidden(),true);
  });
});

test('Chrome applies a complete portal path and leaves assignment to the server', {skip:!chromeAvailable}, async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true,proxies:{agent:['requester']}});
  await portal(t,s,'requester',async({click,fill,values,until,evaluate})=>{
    await fill('description','Excelが起動しない');
    await fill('channel','email');
    assert.ok(await evaluate("document.querySelector('[data-intake-advice]').hidden"));
    await fill('channel','portal');
    await click('[data-apply-advice]');
    const d=await values();
    assert.deepEqual([d.topic,d.application,d.otherApp,d.classification,d.subcategory,d.item],
      ['app','__other__','Excel','ソフトウェア','Office','Excel']);
    await fill('classification','');
    await fill('topic','');
    await fill('title','');
    await fill('description','今朝からＳＡＰにログインできません');
    await click('[data-apply-advice]');
    assert.equal((await values()).application,'SAP');
    await click('#create-ticket button[type=submit]');
    await until("location.hash.startsWith('#ticket/') && !!document.querySelector('[data-intake-summary]')");
    const id=await evaluate("location.hash.split('/')[1].split('?')[0]");
    const detail=await ok(await s.call('tickets/'+id,await s.login('admin')));
    assert.equal(detail.ticket.group_id,'app-lg');
    assert.equal(detail.ticket.intake.application,'SAP');
    assert.equal(detail.ticket.description,'今朝からＳＡＰにログインできません');
  });
  await portal(t,s,'agent',async({fill,evaluate})=>{
    await fill('onBehalfOf','requester');
    await fill('description','VPN に接続できません');
    assert.equal(await evaluate("!!document.querySelector('[data-intake-advice]')"),false);
  });
});

test('a named service and its intake topic identify one issue',()=>{
  for (const applications of [[],[{name:'Teams'},{name:'Outlook'},{name:'社内VPN'}]]) {
    const options={...config,applications};
    for(const [description,topic] of [['アプリ「Teams」が起動しない','teams'],['アプリ「Outlook」が開かない','mail'],
      ['Teamsの会議に参加できません','teams'],['社内VPNで接続できない','network']]) {
      const result=intakeAdvice(description,options);
      assert.equal(result.topic,topic);
      assert.equal(result.application,undefined);
    }
    assert.equal(intakeAdvice('Teams と Outlook が起動しません',options).ambiguous,true);
    assert.equal(intakeAdvice('Teams と Excel が起動しません',options).ambiguous,true);
  }
});
