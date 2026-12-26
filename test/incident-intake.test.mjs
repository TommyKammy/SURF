import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browser, ok, site, temporary } from './company-helpers.mjs';
import { chromeAvailable } from './chrome.mjs';

const config = {intake:true, proxies:{agent:['requester'],admin:['requester']}};
const input = {title:'Portal issue', description:'Synthetic example', intakeVersion:'1', topic:'network', impact:2, urgency:2};

test('intake routes all eight topics, known apps and manual review cases within the authorized group', async t => {
  const s = await site(t,'alpha',config);
  const requester = await s.login('requester');
  const options = await ok(await s.call('incident-options',requester));
  assert.equal(options.topics.length,8);
  assert.deepEqual(options.targets,[]);
  const desk = await s.login('agent');
  const security = await s.login('security-agent');
  const cases = [
    ...['pc','mobile','network','mail','teams','other'].map(id => [id,'helpdesk']),
    ['security','security'],['app','app-lg',' ＳＡＰ '],['app','app-lg','b-ridge'],
    ['app','app-cs','SSRS'],['app','app-cs','Alchemia'],
    ...['Open Approval','UnitBase','Shirase'].map(app => ['app','helpdesk',app,'pending']),
    ['app','helpdesk','Future app','unknown'],
    ...['DI-NET','Docu Sign','楽楽精算','SmartHR','Amazon'].map(app => ['app','helpdesk',app,'missing_contact']),
  ];
  for (const [topic,group,application,review] of cases) {
    const { ticket } = await ok(await s.call('tickets',requester,{...input,topic,application}));
    assert.equal(ticket.group_id,group,application ?? topic);
    assert.equal(ticket.status,'open');
    assert.equal(ticket.intake.review,review ?? null);
    if (review==='missing_contact') assert.ok(ticket.intake.department);
    if (topic==='security') {
      assert.equal((await s.call('tickets/'+ticket.id,desk)).status,404);
      assert.equal((await s.call('tickets/'+ticket.id,security)).status,200);
    }
  }
  await s.db.prepare("UPDATE support_groups SET active=0 WHERE id='security'").run();
  assert.equal((await s.call('tickets',requester,{...input,topic:'security'})).status,409);
  assert.equal((await s.db.prepare("SELECT count(*) n FROM operations WHERE action='ticket.create'").first()).n,cases.length);
});

test('classification rejects invalid paths, snapshots survive restart and disabled intake preserves legacy routing',async t=>{
  const dir = await temporary(t);
  const s = await site(t,'alpha',config,dir);
  const person = await s.login('requester');
  const bad = [
    {topic:'app'},{application:'SAP'},{intakeVersion:'2'},{topic:'other',category:'account'},
    {groupId:'app-lg'},{topic:'__proto__'},{classification:'constructor'},{item:'Teams'},
    {classification:'ソフトウェア'},{classification:'ソフトウェア',subcategory:'Office',item:'Teams'},
    {classification:'ネットワーク',subcategory:'VPN',item:'-'},{subcategory:'PC'},
    {classification:'ハードウェア',subcategory:'PC'}, {classification:'サーバー',subcategory:'PC'},
  ];
  for (const invalid of bad) assert.equal((await s.call('tickets',person,{...input,...invalid})).status,400,JSON.stringify(invalid));
  const key = crypto.randomUUID();
  const payload = {...input,classification:'ソフトウェア',subcategory:'Office',item:'Excel'};
  const original = await ok(await s.call('tickets',person,payload,'POST',key));
  assert.equal((await ok(await s.call('tickets',person,payload,'POST',key))).replay,true);
  assert.equal((await s.call('tickets',person,{...payload,item:'Word'},'POST',key)).status,409);
  assert.deepEqual(original.ticket.intake.path,['ソフトウェア','Office','Excel']);
  for (const extra of [{classification:'サーバー'},{classification:'ネットワーク',subcategory:'VPN'}])
    await ok(await s.call('tickets',person,{...input,...extra}));
  await s.close();
  const legacy = await site(t,'alpha',{},dir);
  const user = await legacy.login('requester');
  assert.equal((await legacy.call('incident-options',user)).status,404);
  assert.equal((await legacy.call('tickets',user,input)).status,400);
  const { ticket } = await ok(await legacy.call('tickets/'+original.targetId,user));
  assert.deepEqual(ticket.intake,original.ticket.intake);
  const { topic,intakeVersion,...old } = input;
  const created = await ok(await legacy.call('tickets',user,{...old,category:'network'}));
  assert.equal(created.ticket.group_id,'platform');
  assert.equal(created.ticket.intake,undefined);
});

test('proxy list, target, group permission and actor/beneficiary audit are independent',async t=>{
  const s = await site(t,'alpha',config);
  const requester = await s.login('requester');
  const agent = await s.login('agent');
  const admin = await s.login('admin');
  const payload = {...input,onBehalfOf:'requester'};
  await s.db.prepare("UPDATE users SET email='user@example.test' WHERE id='requester'").run();
  const {targets} = await ok(await s.call('incident-options',agent));
  assert.deepEqual(targets,[{id:'requester',name:'佐藤 美咲',email:'user@example.test',department:'総務'}]);
  assert.equal((await s.call('tickets',requester,payload)).status,403);
  assert.equal((await s.call('tickets',admin,{...payload,onBehalfOf:'manager'})).status,403);
  assert.equal((await s.call('tickets',agent,{...payload,topic:'security'})).status,403);
  const {ticket} = await ok(await s.call('tickets',agent,payload));
  assert.equal(ticket.requester_id,'requester');
  assert.equal((await s.call('tickets/'+ticket.id,requester)).status,200);
  const row = await s.db.prepare("SELECT actor_id,detail FROM operations WHERE target_id=? AND action='ticket.create'").bind(ticket.id).first();
  assert.equal(row.actor_id,'agent');
  assert.equal(JSON.parse(row.detail).requesterId,'requester');
  assert.ok(!row.detail.includes('@example.test'));
  await s.db.prepare("UPDATE users SET active=0 WHERE id='requester'").run();
  assert.deepEqual((await ok(await s.call('incident-options',admin))).targets,[]);
  assert.equal((await s.call('tickets',admin,payload)).status,403);
});

test('portal suggestions and article reads exclude drafts, other teams and other companies', async t=>{
  const s = await site(t,'alpha',config);
  const other = await site(t,'bravo',config);
  const person = await s.login('requester');
  const key = 'FixtureOrchid';
  const hidden = [];
  for (const [site,visibility,publication,department] of [
    [s,'company','publish',''], [s,'department','publish','総務'], [s,'department','publish','IT'],
    [s,'company','draft',''], [s,'staff','publish',''], [other,'company','publish',''],
  ]) {
    const title = [key,site.id,visibility,publication,department].join(' ');
    const {targetId} = await ok(await site.call('articles',await site.login('admin'),{
      title,body:'Synthetic resolution',category:'IT',visibility,publication,department,
    }));
    if (site===other || visibility==='staff' || publication==='draft' || department==='IT') hidden.push(targetId);
  }
  const {articles} = await ok(await s.call('articles?mode=suggest&q='+key,person));
  assert.equal(articles.length,2);
  for (const article of articles) {
    assert.ok(!hidden.includes(article.id));
    assert.equal((await s.call('articles/'+article.id,person)).status,200);
  }
  for (const id of hidden) assert.equal((await s.call('articles/'+id,person)).status,404);
});

test('Chrome requester and agent use the linked portal fields without saving proxy details', {skip:!chromeAvailable}, async t=>{
  const s = await site(t,'alpha',config);
  await s.db.prepare("UPDATE users SET email='proxy-target@example.test' WHERE id='requester'").run();
  async function portal(persona, run) {
    await browser(t,async ({cdp,evaluate,until,rerender})=>{
      const click = selector => evaluate(`document.querySelector('${selector}').click()`);
      const set = (name,value) => evaluate(`(() => {
        const input=document.querySelector('#create-ticket').elements.namedItem('${name}');
        input.value=${JSON.stringify(value)};
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.dispatchEvent(new Event('change',{bubbles:true}));
      })()`);
      async function open() {
        await until(`document.querySelector('#main [data-action="new-ticket"]') !== null`);
        await click('#main [data-action="new-ticket"]');
        await until(`document.querySelector('#dialog[open] [name=topic]') !== null`);
      }
      await cdp.send('Page.navigate',{url:s.origin});
      await until(`document.querySelector('[data-action="login"][data-id="${persona}"]') !== null`);
      await click(`[data-action="login"][data-id="${persona}"]`);
      await open();
      await run({click,open,set,evaluate,until,rerender});
    });
  }
  await portal('requester',async ({click,open,set,evaluate,until,rerender})=>{
    assert.equal(await evaluate("document.querySelector('[name=onBehalfOf]') === null"),true);
    await set('topic','app');
    await set('application','SmartHR');
    assert.match(await evaluate("document.querySelector('[data-intake]').innerText"),/担当は人事/);
    await set('classification','ハードウェア');
    await set('subcategory','PC');
    await set('item','SurfaceGO');
    await set('classification','ソフトウェア');
    assert.equal(await evaluate("document.querySelector('[name=item]').disabled"),true);
    await set('subcategory','Office');
    await set('item','Excel');
    await set('title','VPN');
    await until("document.querySelector('#suggestions')?.innerText.includes('VPN に接続できないとき')");
    await evaluate(`(() => {
      const detail = document.querySelector('#create-ticket [name=description]');
      detail.value = 'Example';
      detail.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('#create-ticket [data-action="close"]').click();
    })()`);
    await open();
    assert.equal(await evaluate("document.querySelector('#create-ticket [name=description]').value"),'Example');
    assert.equal(await evaluate("document.querySelector('[name=item]').value"),'Excel');
    assert.equal(await evaluate("document.querySelector('[name=application]').value"),'SmartHR');
    await rerender(() => click('#create-ticket button[type=submit]'));
    await until("location.hash.startsWith('#ticket/') && !!document.querySelector('[data-intake-summary]')");
    assert.match(await evaluate("document.querySelector('[data-intake-summary]').innerText"),/SmartHR.*Office.*Excel/);
  });
  await portal('agent',async ({click,set,evaluate,until,rerender})=>{
    await set('onBehalfOf','requester');
    assert.match(await evaluate("document.querySelector('[data-intake]').innerText"),/佐藤 美咲.*proxy-target@example.test.*総務/);
    await set('title','Private proxy input');
    await set('description','Test');
    await set('topic','network');
    assert.doesNotMatch(await evaluate('JSON.stringify(localStorage)'),/Private proxy input|proxy-target@example.test/);
    await rerender(() => click('#create-ticket button[type=submit]'));
    await until("document.querySelector('[data-intake-summary]')?.innerText.includes('代理起票')");
  });
});

test('Chrome shows the proposal queue only to staff and requires a separate explicit decision', {skip:!chromeAvailable},async t=>{
  const {setup,example}=await import('./proposal-helpers.mjs');
  const s=await setup(t);
  const id=await s.propose({...example,title:'<VPN> & notice'});
  const select=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  for (const role of ['requester','agent']) {
    await browser(t,async({cdp,evaluate,until,go,rerender})=>{
      const click=async selector=>{
        await until(select(selector)+' !== null');
        await evaluate(select(selector)+'.click()');
      };
      await cdp.send('Page.navigate',{url:s.origin});
      await click('[data-action="login"][data-id="'+role+'"]');
      await until(select('#main [data-action="new-ticket"]')+' !== null');
      await go('#tickets');
      await until(select('[data-ticket-list]')+' !== null');
      const queue='[data-action="incident-proposals"]';
      if (role==='requester') {
        assert.equal(await evaluate(select(queue)+' === null'),true);
        return;
      }
      await click(queue);
      await click('[data-proposal="'+id+'"]');
      await until(select('.proposal-desk [name=title]')+' !== null');
      assert.equal(await evaluate(select('.proposal-desk [name=title]')+'.value'),'<VPN> & notice');
      await evaluate(select('.proposal-desk [name=title]')+'.value="Reviewed VPN"');
      await click('.proposal-desk button[type=submit]');
      await until(select('.proposal-desk [value=accept]')+' !== null');
      assert.match(await evaluate("document.querySelector('#dialog').innerText"),/Reviewed VPN/);
      assert.equal(await s.count('surf_case_links'),0);
      await rerender(() => click('.proposal-desk [value=accept]'));
      await until("location.hash.startsWith('#tickets?id=') && !document.querySelector('#dialog').open");
      assert.equal(await s.count('tickets',"title='Reviewed VPN' AND requester_id='agent'"),1);
    });
  }
});
