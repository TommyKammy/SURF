import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {setup,example} from './proposal-helpers.mjs';

test('Chrome staff groups related alerts, verifies a requester and checks the next alert against their ticket',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t,{proxies:{agent:['requester']}});
  const issue={...example,title:'VPN 接続時にエラーが発生',description:'接続先を変更しても同じエラーが表示されます。'};
  const id=await s.propose(issue);
  const other=await s.propose({...issue,externalRef:'event-18'});
  const el=selector=>`document.querySelector(${JSON.stringify(selector)})`;
  const queue='[data-action=incident-proposals]';
  const picker='.proposal-desk [name=onBehalfOf]';
  const save='.proposal-desk button[type=submit]';
  const accept='.proposal-desk [value=accept]';
  const waitMs={};
  const inspect=async(role,run)=>browser(t,async({cdp,evaluate,until})=>{
    const click=async selector=>{
      await until('!!'+el(selector));
      await evaluate(el(selector)+'.click()');
    };
    const ready=async selector=>assert.ok(await evaluate(`new Promise(resolve=>{
      const started=performance.now();
      function check(){
        if (${el(selector)}?.getClientRects().length) resolve(true);
        else if (performance.now()-started>10000) resolve(false);
        else setTimeout(check,5);
      }
      check();
    })`),selector);
    const screen=async width=>{
      await cdp.send('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
      assert.ok(await evaluate("Array.from(document.querySelectorAll('#dialog,.proposal-desk,.proposal-desk .list')).every(e=>e.scrollWidth<=e.clientWidth+1)"));
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+role+']');
    await until('!!'+el('#main [data-action=new-ticket]'));
    await evaluate("location.hash='#tickets'");
    await until('!!'+el('[data-ticket-list]'));
    await run({click,evaluate,ready,screen});
  });
  let ticketId;
  await inspect('agent',async({click,evaluate,ready,screen})=>{
    const choose=async()=>{
      await ready(picker);
      await evaluate(`(()=>{const select=${el(picker)};select.value='requester';
        select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    };
    const started=performance.now();
    await click(queue);
    await ready('[data-proposal-group]');
    waitMs.queue=Math.round(performance.now()-started);
    assert.equal(await evaluate("document.querySelectorAll('[data-proposal-group] [data-proposal]').length"),2);
    assert.match(await evaluate(el('[data-proposal-group]')+'.innerText'),/2件[\s\S]*event-17/);
    await screen(1280);
    await screen(375);
    await click('[data-proposal="'+id+'"]');
    await choose();
    await screen(375);
    const preview=performance.now();
    await click(save);
    await ready(accept);
    waitMs.review=Math.round(performance.now()-preview);
    assert.match(await evaluate(el('.proposal-meta')+'.innerText'),/佐藤 美咲.*requester.*総務/s);
    assert.match(await evaluate(el(accept)+'.innerText'),/代理起票/);
    assert.equal(await s.count('surf_case_links'),0);
    await screen(375);
    await click('[data-edit]');
    await ready(picker);
    assert.equal(await evaluate(el(picker)+'.value'),'requester');
    await click(save);
    await ready(accept);
    const confirm=performance.now();
    await click(accept);
    await ready('[data-intake-summary]');
    waitMs.create=Math.round(performance.now()-confirm);
    assert.match(await evaluate(el('[data-intake-summary]')+'.innerText'),/代理起票/);
    ticketId=await s.db.prepare('SELECT ticket_id FROM surf_incident_proposals WHERE id=?').bind(id).first('ticket_id');
    assert.ok(ticketId);
    assert.equal(await s.count('surf_case_links'),1);
    assert.equal(await s.count('surf_incident_proposals',"state='pending'"),1);
    await evaluate("location.hash='#tickets'");
    await ready(queue);
    await click(queue);
    await click('[data-proposal="'+other+'"]');
    await choose();
    await click(save);
    await ready('[data-related-incident]');
    assert.equal(await evaluate(el('[data-related-incident]')+'.hash'),'#ticket/'+ticketId);
    assert.match(await evaluate(el('[data-related-incident]')+'.parentElement.innerText'),/同じ件名.*同じ依頼者/s);
    await click('.proposal-desk [value=reject]');
    await ready('[data-history]');
    assert.equal(await s.count('surf_case_links'),1);
    assert.equal(await s.count('surf_incident_proposals',"state='rejected'"),1);
  });
  const agent=await s.login('agent');
  await ok(await s.call('tickets/'+ticketId+'/accept',agent,{}));
  await ok(await s.call('tickets/'+ticketId+'/replies',agent,{body:'接続先を確認しました。',visibility:'public'}));
  await ok(await s.call('deliveries/process',await s.login('admin'),{automatic:true}));
  assert.ok(await s.count('delivery_messages',`target_id=? AND recipient_user_id='requester' AND status='delivered'
    AND event_id IN (SELECT id FROM delivery_events WHERE event_type='ticket.reply.public')`,ticketId));
  await inspect('requester',async({evaluate,ready})=>{
    assert.equal(await evaluate('!!'+el(queue)),false);
    await evaluate(`location.hash=${JSON.stringify('#ticket/'+ticketId)}`);
    await ready('[data-conversation-history]');
    const conversation=await evaluate(el('[data-conversation-history]')+'.innerText');
    assert.match(conversation,/接続先を確認しました/);
    assert.doesNotMatch(await evaluate("document.body.innerText"),/event-17|event-18/);
  });
  t.diagnostic('SURF_PROPOSAL '+JSON.stringify(waitMs));
});
