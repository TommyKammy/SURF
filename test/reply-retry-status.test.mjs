import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

async function setup(t,intake=true) {
  const s=await site(t,'alpha',{intake});
  const owner=await s.login('requester'), agent=await s.login('agent');
  const {ticket}=await ok(await s.call('tickets',owner,{
    title:'Reply test',description:'Synthetic ticket',impact:2,urgency:2,
    ...(intake ? {topic:'network',intakeVersion:'1'} : {category:'other'}),
  }));
  const path='tickets/'+ticket.id;
  const read=async()=> (await ok(await s.call(path,agent))).ticket;
  const waitForRequester=async()=>{
    const row=await read();
    await ok(await s.call(path,agent,{version:row.version,status:'waiting_user',category:row.category,
      impact:row.impact,urgency:row.urgency,assigneeId:row.assignee_id,groupId:row.group_id,tags:row.tags},'PATCH'));
  };
  const template=async nextStatus=>(await ok(await s.call('reply-templates',agent,{
    scope:'personal',title:'Example '+nextStatus,body:'Reply '+nextStatus,nextStatus,
  }))).targetId;
  return {...s,id:ticket.id,agent,path,read,waitForRequester,template};
}

async function withPage(t,s,persona,run) {
  await browser(t,async({cdp,evaluate,until})=>{
    const click=async selector=>{
      const node=`document.querySelector('${selector}')`;
      await until('!!'+node+'?.offsetWidth');
      await evaluate(node+'.click()');
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    await run({click,evaluate,until});
  });
}

for (const edit of [false,true]) test('portal retry after lost response: '+(edit?'edited answer is a new operation':'unchanged answer is posted once'),
  {skip:!chromeAvailable},async t=>{
    const s=await setup(t);
    await s.waitForRequester();
    await withPage(t,s,'requester',async({click,evaluate,until})=>{
      const answer='[data-action=portal-answer][data-id="'+s.id+'"]';
      await click(answer);
      await until("!!document.querySelector('#portal-answer textarea')");
      // Hold the first response after the server has saved it. Simulate another
      // keyboard submit while it is pending, then lose only that first response.
      await evaluate(`{
        const send=window.fetch.bind(window);
        window.keys=[];
        window.fetch=async(url,opts)=>{
          if (!String(url).endsWith('/replies') || opts?.method!=='POST') return send(url,opts);
          const first=window.keys.push(opts.headers['idempotency-key'])===1;
          const response=await send(url,opts);
          if(first && response.ok) {
            await new Promise(resolve=>window.release=resolve);
            throw new TypeError('Synthetic lost response');
          }
          return response;
        };
        window.answerForm=document.querySelector('#portal-answer');
        answerForm.elements.body.value='First';
        answerForm.requestSubmit();
      }`);
      await until("!!window.release && answerForm.getAttribute('aria-busy')==='true'");
      await evaluate(`(async () => {
        answerForm.requestSubmit();
        await import('/views/portal-search.js');
        await new Promise((resolve) => setTimeout(resolve, 0));
      })()`);
      assert.equal(await evaluate('keys.length'),1);
      await evaluate('window.release()');
      await until("!answerForm.querySelector('.form-error').hidden && !answerForm.querySelector('button.primary').disabled");
      assert.equal(await evaluate('keys.length'),1);
      assert.equal(await evaluate('answerForm.elements.body.value'),'First');
      if (edit) await evaluate("answerForm.elements.body.value='Second'");
      await click('#portal-answer button.primary');
      await until("!document.querySelector('dialog[open] #portal-answer')");
      const keys=await evaluate('window.keys');
      assert.equal(keys.length,2);
      assert.ok(keys[0] && keys[1]);
      assert.equal(keys[0]===keys[1],!edit);
      if (!edit) {
        // A fresh question after a successful submission allows the same answer again.
        await s.waitForRequester();
        await evaluate("location.hash='#tickets'");
        await until("!!document.querySelector('#main:not([aria-busy])') && !document.querySelector('.help-heading')");
        await evaluate("location.hash='#home'");
        await click(answer);
        await until("!!document.querySelector('#portal-answer textarea')");
        await evaluate("document.querySelector('#portal-answer textarea').value='First'");
        await click('#portal-answer button.primary');
        await until("!document.querySelector('dialog[open] #portal-answer')");
        assert.notEqual(await evaluate('window.keys[2]'),keys[0]);
      }
    });
    const {results}=await s.db.prepare(`SELECT r.body,count(e.id) AS events FROM replies r
      LEFT JOIN delivery_events e ON e.event_type='ticket.reply.public' AND e.aggregate_id=r.ticket_id
        AND json_extract(e.payload,'$.replyId')=r.id
      WHERE r.ticket_id=? AND r.visibility='public' GROUP BY r.id ORDER BY r.rowid`).bind(s.id).all();
    assert.deepEqual(results,[{body:'First',events:1},{body:edit?'Second':'First',events:1}]);
  });

for (const intake of [true,false]) test('template status replaces earlier selection on '+(intake?'portal':'legacy')+' tickets',
  {skip:!chromeAvailable},async t=>{
    const s=await setup(t,intake);
    await ok(await s.call(s.path+'/accept',s.agent,{}));
    const resolve=await s.template('resolved'), keep=await s.template(null), pending=await s.template('pending');
    await withPage(t,s,'agent',async({click,evaluate,until})=>{
      const open=async()=>{
        await evaluate(`location.hash='#ticket/${s.id}'`);
        await until("!!document.querySelector('#reply [name=nextStatus]')");
      };
      const insert=async id=>{
        await click('[data-action=reply-template-open]');
        await click('[data-action=reply-template-pick][data-id="'+id+'"]');
        await until("!document.querySelector('dialog[open] #reply-template-search')");
      };
      const selected=()=>evaluate("document.querySelector('#reply [name=nextStatus]').value");
      const warning=()=>evaluate("document.querySelector('#reply [data-template-status]:not([hidden])')?.textContent ?? ''");
      await open();
      await insert(resolve);
      assert.equal(await selected(),'resolved');
      await insert(keep);
      assert.equal(await selected(),'');
      await insert(resolve);
      await insert(pending);
      if(intake) {
        assert.equal(await selected(),'');
        assert.match(await warning(),/保留にする.*状態を変えない/);
        await evaluate("location.hash='#home'");
        await until("!!document.querySelector('#main [data-action=new-ticket]') && !document.querySelector('#reply')");
        await open();
        assert.equal(await selected(),'');
        assert.match(await warning(),/保留にする/);
        await evaluate(`{
          const select=document.querySelector('#reply [name=nextStatus]');
          select.value='waiting_user';
          select.dispatchEvent(new Event('input',{bubbles:true}));
        }`);
      } else {
        assert.equal(await selected(),'pending');
      }
      assert.equal(await warning(),'');
      await evaluate("document.querySelector('#reply').requestSubmit()");
      await until("document.querySelector('#reply textarea')?.value===''");
      const row=await s.read();
      assert.equal(intake ? row.incident_state : row.status,intake ? 'waiting_user' : 'pending');
    });
  });

test('a dismissed template cannot restore resolve while the pending reply is being composed',
  {skip:!chromeAvailable},async t=>{
    const s=await setup(t);
    await ok(await s.call(s.path+'/accept',s.agent,{}));
    const resolve=await s.template('resolved'), pending=await s.template('pending');
    await withPage(t,s,'agent',async({click,evaluate,until})=>{
      await evaluate(`location.hash='#ticket/${s.id}'`);
      await click('[data-action=reply-template-open]');
      await evaluate(`{
        const send=window.fetch.bind(window);
        window.fetch=async(url,opts)=>{
          const response=await send(url,opts);
          if(String(url).includes('/${resolve}/insert?')) {
            const data=await response.json();
            await new Promise(done=>window.release=done);
            return {ok:true,json:async()=>data};
          }
          return response;
        };
      }`);
      await click('[data-action=reply-template-pick][data-id="'+resolve+'"]');
      await until('!!window.release');
      await click('#dialog [data-action=close]');
      await click('[data-action=reply-template-open]');
      await click('[data-action=reply-template-pick][data-id="'+pending+'"]');
      await until("!!document.querySelector('#reply [data-template-status]:not([hidden])')");
      await evaluate('window.release()');
      assert.equal(await evaluate("document.querySelector('#reply textarea').value"),'Reply pending');
      assert.equal(await evaluate("document.querySelector('#reply [name=nextStatus]').value"),'');
      await evaluate("document.querySelector('#reply').requestSubmit()");
      await until("document.querySelector('#reply textarea')?.value===''");
      assert.equal((await s.read()).incident_state,'working');
    });
  });

for (const staleFirst of [true,false]) test('the last template selected wins when the first response arrives '+(staleFirst?'first':'last'),
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await ok(await s.call(s.path+'/accept',s.agent,{}));
  const resolved=await s.template('resolved'),pending=await s.template('pending');
  await withPage(t,s,'agent',async({click,evaluate,until})=>{
    await evaluate(`location.hash='#ticket/${s.id}'`);
    await click('[data-action=reply-template-open]');
    // Both real requests succeed. Hold their responses until the second click.
    await evaluate(`{
      const send=window.fetch.bind(window);
      window.picks=[];
      window.fetch=async(url,opts)=>{
        if(!String(url).includes('/insert?')) return send(url,opts);
        const i=window.picks.length;
        window.picks.push(null);
        const result=await send(url,opts);
        await new Promise(done=>window.picks[i]=done);
        return result;
      };
    }`);
    const pick=id=>click('[data-action=reply-template-pick][data-id="'+id+'"]');
    await pick(resolved);
    await until('!!window.picks[0]');
    await pick(pending);
    await until('!!window.picks[1]');
    for(const i of (staleFirst?[0,1]:[1,0])){
      await evaluate(`window.picks[${i}]()`);
      await until(`!document.querySelector('[data-action=reply-template-pick][data-id="${i?pending:resolved}"]')?.disabled`);
    }
    await until("!document.querySelector('#dialog[open] #reply-template-search')");
    assert.equal(await evaluate("document.querySelector('#reply textarea').value"),'Reply pending');
    assert.equal(await evaluate("document.querySelector('#reply [name=nextStatus]').value"),'');
    assert.ok(await evaluate("!!document.querySelector('#reply [data-template-status]:not([hidden])')"));
    await evaluate("document.querySelector('#reply').requestSubmit()");
    await until("!document.querySelector('#reply textarea')?.value");
  });
  assert.equal((await s.read()).incident_state,'working');
});

test('returning to an uncertain answer after a failed edit reuses its key and notification',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await s.waitForRequester();
  await withPage(t,s,'requester',async({click,evaluate,until})=>{
    await click('[data-action=portal-answer][data-id="'+s.id+'"]');
    await until("!!document.querySelector('#portal-answer textarea')");
    await evaluate(`{
      const send=window.fetch.bind(window);
      window.attempts=[];
      window.fetch=async(url,opts)=>{
        if(!String(url).endsWith('/replies') || opts.method!=='POST') return send(url,opts);
        const attempt=window.attempts.push(opts.headers['idempotency-key']);
        if(attempt===2) throw new TypeError('synthetic offline');
        const result=await send(url,opts);
        if(attempt===1 && result.ok) throw new TypeError('synthetic lost response');
        return result;
      };
    }`);
    for(const [i,value] of ['Answer','Edited answer','Answer'].entries()) {
      await evaluate(`document.querySelector('#portal-answer textarea').value='${value}'`);
      await click('#portal-answer button.primary');
      if(i<2) await until(`attempts.length===${i+1} && !!document.querySelector('#portal-answer .form-error:not([hidden])')`);
      else await until("!document.querySelector('#dialog[open] #portal-answer')");
    }
    const keys=await evaluate('window.attempts');
    assert.equal(keys.length,3);
    assert.notEqual(keys[0],keys[1]);
    assert.equal(keys[0],keys[2]);
  });
  const count=sql=>s.db.prepare(sql).bind(s.id).first('n');
  assert.equal(await count("SELECT count(*) n FROM replies WHERE ticket_id=? AND visibility='public'"),1);
  assert.equal(await count("SELECT count(*) n FROM delivery_events WHERE aggregate_id=? AND event_type='ticket.reply.public'"),1);
});

for (const change of ['none','follow-up','handover','resolved']) test(
  'staff retry uses the original reply version after a lost response: '+change,{skip:!chromeAvailable},async t=>{
    const s=await setup(t);
    const {ticket}=await ok(await s.call(s.path+'/accept',s.agent,{}));
    const template=await s.template('resolved');
    await withPage(t,s,'agent',async({click,evaluate,until})=>{
      await evaluate(`location.hash='#ticket/${s.id}'`);
      await click('[data-action=reply-template-open]');
      await click('[data-action=reply-template-pick][data-id="'+template+'"]');
      await until("document.querySelector('#reply [name=nextStatus]')?.value==='resolved'");
      await evaluate(`{
        const send=window.fetch.bind(window);
        window.receipts=[];
        window.patches=0;
        window.fetch=async(url,options)=>{
          if (options?.method==='PATCH' && String(url).endsWith('/${s.path}')) window.patches++;
          const response=await send(url,options);
          if (options?.method==='POST' && String(url).endsWith('/replies') && response.ok) {
            const data=await response.clone().json();
            receipts.push([data.replyVersion,data.replay]);
            if (receipts.length===1) throw new TypeError('Synthetic lost response');
          }
          return response;
        };
        document.querySelector('#reply').requestSubmit();
      }`);
      await until("receipts.length===1 && !!document.querySelector('#reply .form-error:not([hidden])')");
      const row=await s.read();
      assert.equal(row.version,ticket.version+1);
      if (change==='follow-up') {
        await ok(await s.call(s.path+'/replies',await s.login('requester'),{body:'Still broken',visibility:'public'}));
      } else if (change==='handover') {
        await ok(await s.call(s.path+'/handover',await s.login('admin'),{
          version:row.version,groupId:row.group_id,assigneeId:'desk-peer',note:'Take over',
        }));
      } else if (change==='resolved') {
        await ok(await s.call(s.path,await s.login('admin'),{version:row.version,status:'resolved',
          category:row.category,impact:row.impact,urgency:row.urgency,groupId:row.group_id,
          assigneeId:row.assignee_id,tags:row.tags},'PATCH'));
      }
      const before=await s.read();
      await evaluate("document.querySelector('#reply').requestSubmit()");
      await until("receipts.length===2 && document.querySelector('#reply textarea')?.value===''");
      assert.deepEqual(await evaluate('receipts'),[[row.version,false],[row.version,true]]);
      assert.equal(await evaluate('patches'),change==='none'?1:0);
      if (change!=='none') assert.match(await evaluate("document.querySelector('#toast').textContent"),/状態を変更していません/);
      const result=await ok(await s.call(s.path,s.agent));
      assert.equal(result.replies.filter(r=>r.body==='Reply resolved').length,1);
      assert.equal(result.ticket.incident_state,change==='none'?'resolved':before.incident_state);
      assert.equal(result.ticket.version,before.version+(change==='none'?1:0));
      assert.equal(result.ticket.assignee_id,before.assignee_id);
    });
  });
