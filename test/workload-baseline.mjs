// Optional measurement, with temporary D1 databases and Chrome profiles.
// Counts intentional actions on a fixed path, never estimates human time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { browser, site, ok } from './company-helpers.mjs';
import { describePage } from './chrome.mjs';
import { fixture } from '../local/assist-fixture.mjs';

const [article] = fixture.articles;
const cases = [
  { name:'standard', intake:false },
  { name:'edited', edit:true },
  { name:'handoff-resolved', auto:true, outcome:'unresolved', attempt:'blocked', finish:true },
  { name:'structured', intake:true },
  { name:'confirmed', auto:true, outcome:'resolved' },
  { name:'silent', auto:true },
  { name:'handoff', auto:true, outcome:'unresolved' },
  { name:'plain-title', auto:true, plain:true },
  { name:'guided-standard', guided:true },
  { name:'guided-structured', intake:true, guided:true },
  { name:'handoff-blocked', auto:true, outcome:'unresolved', attempt:'blocked' },
];

async function setup(t, intake) {
  const app = await site(t,'bench',{intake});
  await app.db.batch([
    app.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
    app.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
      VALUES (?,1,?,'IT',?,'company','admin',?)`).bind(article.id,article.title,article.body,new Date().toISOString()),
  ]);
  const admin = await app.login('admin');
  const path = 'assist/auto-reply';
  const {version} = await ok(await app.call(path,admin));
  await ok(await app.call(path,admin,{version,provider:'local',articles:[
    {id:article.id,version:article.version,keyword:'TypeScript'},
  ]},'PUT'));
  return app;
}

const el = selector => `document.querySelector(${JSON.stringify(selector)})`;

async function visit(t, app, role, actions, run) {
  await browser(t,async ({cdp,evaluate,until:untilLogin})=>{
    async function until(expression) {
      const done=await evaluate(`new Promise(resolve=>{
        const start=performance.now();
        function check() {
          if (${expression}) resolve(true);
          else if (performance.now()-start>8000) resolve(false);
          else setTimeout(check,5);
        }
        check();
      })`);
      if (!done) assert.fail(expression + '\n' + await describePage(evaluate));
    }
    await cdp.send('Page.navigate',{url:app.origin});
    await untilLogin('!!'+el('[data-action=login]'));
    const login=el(`[data-action=login][data-id=${role}]`);
    await until('!!'+login);
    await evaluate(login+'.click()');
    await until("location.hash==='#home' && !document.querySelector('#account').hidden");
    const visible = selector=>until(`!!${el(selector)}?.getClientRects().length && !${el(selector)}.disabled`);
    async function click(name,selector) {
      await visible(selector);
      const start=performance.now();
      await evaluate(el(selector)+'.click()');
      actions.push(name);
      return start;
    }
    async function fill(form,name,value) {
      const selector=`#${form} [name="${name}"]`;
      await visible(selector);
      const changed=await evaluate(`(() => {
        const e=${el(selector)};
        if (e.value===${JSON.stringify(value)}) return false;
        e.value=${JSON.stringify(value)};
        for(const type of ['input','change']) e.dispatchEvent(new Event(type,{bubbles:true}));
        return e.value===${JSON.stringify(value)};
      })()`);
      assert.ok(changed,`Expected a change to ${name}`);
      actions.push(name);
    }
    await run({click,fill,until,evaluate,visible});
  });
}

for (const scenario of cases) test('workload '+scenario.name, async t=>{
  const {name,intake=false,auto,plain,outcome,guided,attempt,finish,edit}=scenario;
  const app=await setup(t,intake);
  const requester=[], agent=[], waitMs={};
  const row={name,requester,agent,waitMs};
  const progress='2番目の手順で TS2307 が表示されました。';
  const resolution='依存関係を復元しました。ビルドの成功を確認しました。';
  const extra='\n実行後にビルド結果をご確認ください。';
  let id;
  await visit(t,app,'requester',requester,async ({click,fill,until,evaluate,visible})=>{
    await click('open','#main [data-action=new-ticket]');
    const enter=(field,value)=>fill('create-ticket',field,value);
    if (intake) assert.equal(await evaluate("!!document.querySelector('#create-ticket [name=autoReply]')"),false);
    else await visible('#create-ticket [name=autoReply]');
    if (guided) {
      const start=performance.now();
      await enter('description',fixture.description);
      await visible('[data-apply-advice]');
      waitMs.suggest=Math.round(performance.now()-start);
      assert.equal(await evaluate(el('#create-ticket [name=title]')+'.value'),'');
      assert.match(await evaluate(el('[data-advice-preview]')+'.innerText'),/TypeScript.*TS2307/);
      await click('apply','[data-apply-advice]');
      const values=await evaluate(`Object.fromEntries(new FormData(document.querySelector('#create-ticket')))`);
      assert.match(values.title,/TypeScript.*TS2307/);
      assert.equal(values.description,fixture.description);
      assert.deepEqual([values.impact,values.urgency],['2','2']);
      if (intake) assert.deepEqual([values.topic,values.application,values.otherApp],['app','__other__','TypeScript']);
      else assert.equal(values.category,'software');
      assert.ok(!values.autoReply && !values.externalAssist);
    } else {
      if (intake) {
        await enter('topic','app');
        await enter('application','__other__');
        await enter('otherApp','TypeScript');
      } else await enter('category','software');
      await enter('title',plain?'初めてのビルドでエラーが出ます':fixture.title);
      await enter('description',fixture.description);
    }
    await enter('impact','1');
    await enter('urgency','1');
    if (auto) await click('opt-in','#create-ticket [name=autoReply]');
    const sent=await click('submit','#create-ticket button[type=submit]');
    await until("location.hash.startsWith('#ticket/') && !!document.querySelector('[data-ticket-conversation]')");
    waitMs.create=Math.round(performance.now()-sent);
    id=await evaluate("location.hash.split('/')[1].split('?')[0]");
    if (auto && !plain) {
      await visible('[data-outcome=resolved]');
      waitMs.toOffer=Math.round(performance.now()-sent);
      if (outcome) {
        await click(outcome,`[data-outcome=${outcome}]`);
        if (attempt) {
          await visible('[data-assist-attempt]');
          await evaluate(`(() => {
            const progress=document.querySelector('[data-assist-attempt]');
            progress.value=${JSON.stringify(attempt)};
            progress.dispatchEvent(new Event('change',{bubbles:true}));
          })()`);
          requester.push('attempt');
        }
        await click('confirm','[data-action=assist-outcome-submit]');
        await until("!!document.querySelector('[data-assist-response]')");
        if (finish) {
          await click('report-step','[data-action=assist-add-progress]');
          assert.equal(await evaluate("document.activeElement===document.querySelector('#reply [name=body]')"),true);
          await fill('reply','body',progress);
          await click('send','#reply .reply-send button');
          await until(`${el('[data-conversation-history]')}?.innerText.includes(${JSON.stringify(progress)})`);
        }
      }
      assert.equal(await evaluate('!!'+el('[data-assist-brief]')),false);
    }
  });
  const ticket=()=>app.db.prepare('SELECT category,priority,status,group_id FROM tickets WHERE id=?').bind(id).first();
  const initial=await ticket();
  assert.equal(initial.category,'software');
  assert.equal(initial.priority,4);
  assert.equal(initial.group_id,'helpdesk');
  if (auto) {
    const job=await app.db.prepare('SELECT state,outcome FROM assist_reply_jobs WHERE ticket_id=?').bind(id).first();
    assert.equal(job.outcome,plain?'insufficient_evidence':'approved');
    row.autoResult=job.outcome;
  }

  const assistedByPerson=!auto || plain;
  if (!assistedByPerson) await visit(t,app,'agent',agent,async({click,fill,until,evaluate,visible})=>{
    const start=performance.now();
    await evaluate("location.hash="+JSON.stringify('#ticket/'+id));
    await visible('[data-brief-status]');
    if (outcome!=='resolved') await visible('[data-brief-deadlines] .deadline-item');
    waitMs.brief=Math.round(performance.now()-start);
    const status=await evaluate(el('[data-brief-status]')+'.innerText');
    assert.equal(status,outcome==='resolved'?'自動返信で解決':outcome==='unresolved'?'有人対応を希望':'結果の申告なし');
    assert.match(await evaluate(el('[data-assist-brief]')+'.innerText'),/npm ci/);
    assert.equal(await evaluate('!!'+el('[data-brief-next]')),outcome!=='resolved');
    if (attempt) {
      const before=await evaluate(el('[data-assist-brief]')+'.innerText');
      assert.match(before,/途中で進めなくなった/);
      if(finish) {
        assert.match(before,/手順が止まった後の追記/);
        assert.ok(before.includes(progress));
        assert.doesNotMatch(before,/どの手順で止まり/);
      } else assert.match(before,/どの手順で止まり/);
      assert.match(before,/未割当/);
      const accepted=await click('accept','[data-action=accept-ticket]');
      await until("!document.querySelector('[data-action=accept-ticket]') && !!document.querySelector('[data-brief-deadlines] .deadline-item')");
      waitMs.accept=Math.round(performance.now()-accepted);
      const after=await evaluate(el('[data-assist-brief]')+'.innerText');
      assert.doesNotMatch(after,/未割当/);
      assert.match(after,/途中で進めなくなった/);
      assert.equal(await evaluate(el('#reply [name=body]')+'.value'),'');
      const firstResponse=()=>app.db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(id).first('first_response_at');
      assert.equal(await firstResponse(),null);
      if (finish) {
        await resolveInBrowser({fill,click,until},resolution);
        assert.ok(await firstResponse());
      }
    }
  });
  if (assistedByPerson) await visit(t,app,'agent',agent,async({click,fill,until,evaluate,visible})=>{
    // Open the same deep link in each run. Inbox navigation is outside the timer.
    await evaluate("location.hash="+JSON.stringify('#ticket/'+id));
    await visible('[data-action=accept-ticket]');
    const insert='[data-assist-insert]';
    const ready=count=>until(`performance.getEntriesByType('resource').filter(r=>r.name.endsWith('/tickets/${id}/assist')).length>=${count}
      && !document.querySelector('[data-ticket-assist][aria-busy=true]')`);
    await ready(1);
    row.before=await evaluate('!!'+el(insert));
    const accepted=await click('accept','[data-action=accept-ticket]');
    await until("!document.querySelector('[data-action=accept-ticket]') && !!document.querySelector('#reply')");
    await ready(2);
    waitMs.accept=Math.round(performance.now()-accepted);
    row.after=await evaluate('!!'+el(insert));
    const brief=await evaluate(el('[data-assist-preparation]')+'?.innerText');
    assert.match(brief,/TypeScript/);
    assert.match(brief,/TS2307/);
    assert.equal(await evaluate('!!'+el('[data-assist-question]')),false);
    assert.equal(row.after,true);
    await click('insert',insert);
    const fields=await evaluate(`[document.querySelector('#reply [name=body]').value,
      document.querySelector('#reply [name=citation]').value]`);
    assert.deepEqual(fields,[article.body,article.id+':1']);
    if (edit) await fill('reply','body',article.body+extra);
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(id).first('n'),0);
    await fill('reply','nextStatus','resolved');
    const sent=await click('send','#reply .reply-send button');
    await until("!document.querySelector('[data-action=resolve-ticket]') && !!document.querySelector('.conversation .body-text')");
    waitMs.send=Math.round(performance.now()-sent);
  });
  const replies=await app.db.prepare(`SELECT author_id,body,article_id,article_version FROM replies
    WHERE ticket_id=? AND visibility='public'`).bind(id).all();
  assert.equal(replies.results.length,finish?4:outcome==='unresolved'?2:1);
  if (finish) assert.equal(replies.results.find(r=>r.author_id==='agent').body,resolution);
  if (outcome==='unresolved') {
    assert.ok(replies.results.some(r=>r.author_id==='requester'));
    const decision=await app.db.prepare('SELECT handling FROM assist_reply_outcomes WHERE ticket_id=?').bind(id).first();
    assert.equal(decision.handling,'helpdesk');
  }
  const reply=replies.results.find(r=>r.author_id===(assistedByPerson?'agent':'surf-assist'));
  assert.equal(reply.author_id,assistedByPerson?'agent':'surf-assist');
  assert.equal(reply.article_id,article.id);
  assert.equal(reply.article_version,1);
  assert.equal(reply.body.trim(),(article.body+(edit?extra:'')).trim());
  row.status=(await ticket()).status;
  assert.equal(row.status,!finish && !assistedByPerson && outcome!=='resolved'?'open':'resolved');
  row.segmentOnly=row.status==='open';
  row.manualCharacters=Array.from(finish?resolution:edit?extra:'').length;
  if (guided) {
    assert.deepEqual(requester,['open','description','apply','impact','urgency','submit']);
    const ticket=await app.db.prepare('SELECT title,description FROM tickets WHERE id=?').bind(id).first();
    assert.equal(ticket.description,fixture.description);
    assert.match(ticket.title,/TypeScript.*TS2307/);
  }
  if (assistedByPerson) {
    assert.equal(row.before,!intake);
    assert.deepEqual(agent,['accept','insert',...(edit?['body']:[]),'nextStatus','send']);
    const review=await app.db.prepare(`SELECT r.feedback FROM ticket_assist_reviews r JOIN ticket_assist_runs s
      ON s.id=r.run_id WHERE s.ticket_id=?`).bind(id).first();
    assert.equal(review?.feedback,edit?'edited':'used');
  }
  console.log('SURF_WORKLOAD '+JSON.stringify(row));
});

// Continue one existing portal issue from the authenticated Teams simulator.
// Preparation and the earlier staff response are outside this observation.
for (const name of ['teams-progress','teams-reply','teams-resolved']) test('workload '+name,async t=>{
  const follow=name!=='teams-progress';
  const app=await site(t,'bench',{intake:true,channelDemo:true});
  const user=await app.login('requester'), desk=await app.login('agent');
  const {ticket}=await ok(await app.call('tickets',user,{
    title:'社外から VPN に接続できない',description:'認証後に切断されます。',
    topic:'network',impact:2,urgency:2,intakeVersion:'1',
  }));
  const path='tickets/'+ticket.id;
  await ok(await app.call(path+'/accept',desk,{}));
  const advice='接続先を選択し直してください。';
  await ok(await app.call(path+'/replies',desk,{body:advice,visibility:'public'}));
  const body=follow?'VPN の接続先を選び直しても切断されます。':'VPN の進捗を確認したいです。';
  const requester=[],agent=[],waitMs={};
  await visit(t,app,'requester',requester,async({click,fill,visible,evaluate,until})=>{
    await click('open','#main [data-action=new-ticket]');
    await fill('create-ticket','description',body);
    const start=performance.now();
    await fill('create-ticket','channel','teams');
    const selector=follow?'[data-teams-review]':'[data-teams-open]';
    await visible(selector);
    waitMs.candidates=Math.round(performance.now()-start);
    assert.equal(await evaluate(el('[data-case]')+'.dataset.case'),ticket.id);
    if (follow) {
      await click('review',selector);
      assert.equal(await evaluate(el('[data-teams-cases] .body-text')+'.textContent'),body);
    }
    const end=follow ? await click('confirm','[data-teams-confirm]') : await click('progress',selector);
    await until(`${el('[data-conversation-history]')}?.innerText.includes(${JSON.stringify(follow?body:advice)})`);
    waitMs.detail=Math.round(performance.now()-end);
    assert.equal(await evaluate('location.hash'),'#ticket/'+ticket.id);
  });
  const current=await ok(await app.call(path,desk));
  assert.equal(current.ticket.intake.channel,'portal');
  assert.equal(current.replies.length,follow?2:1);
  if (follow) assert.ok(current.replies.some(r=>r.channel==='teams' && r.body===body && r.visibility==='public'));
  assert.equal(await app.db.prepare('SELECT count(*) n FROM surf_incidents').first('n'),1);
  assert.equal(await app.db.prepare('SELECT count(*) n FROM surf_channel_messages').first('n'),Number(follow));
  const finish=name==='teams-resolved';
  const resolution='接続設定を修正し、接続の安定を確認しました。';
  if(finish) await visit(t,app,'agent',agent,async ui=>{
    await ui.evaluate("location.hash="+JSON.stringify('#ticket/'+ticket.id));
    await ui.visible('[data-reply-source]');
    assert.ok((await ui.evaluate(el('[data-conversation-history]')+'.innerText')).includes(body));
    await resolveInBrowser(ui,resolution);
  });
  const final=finish ? await ok(await app.call(path,desk)) : current;
  if(finish) {
    assert.equal(final.ticket.status,'resolved');
    assert.equal(final.replies.length,3);
    assert.ok(final.replies.some(r=>r.body===resolution && r.visibility==='public'));
  }
  console.log('SURF_WORKLOAD '+JSON.stringify({name,requester,agent,segmentOnly:!finish,
    waitMs,status:final.ticket.status,manualCharacters:finish?Array.from(resolution).length:0,incidentState:final.ticket.incident_state}));
});

async function resolveInBrowser({fill,click,until},body) {
  await fill('reply','body',body);
  await fill('reply','nextStatus','resolved');
  await click('send','#reply .reply-send button');
  await until(`!document.querySelector('[data-action=resolve-ticket]') && ${el('[data-conversation-history]')}?.innerText.includes(${JSON.stringify(body)})`);
}

// Correct the proposed title, ask a missing question and finish the exchange.
// Record only added characters, not the suggested text that was reused.
test('workload clarification and human resolution',async t=>{
  const app=await setup(t,false);
  const requester=[],agent=[];
  const description='お疲れ様です。\nFirefox でファイルを開くとエラーが出ます。';
  const title='Firefox で共有ファイルが開けません';
  const prefix='共有ファイルについて、';
  const update='エラー番号は404です。';
  const resolution='共有リンクの参照先を修正し、ファイルが開くことを確認しました。';
  let id,question;
  await visit(t,app,'requester',requester,async({click,fill,visible,until,evaluate})=>{
    await click('open','#main [data-action=new-ticket]');
    await fill('create-ticket','description',description);
    await click('apply','[data-apply-advice]');
    await fill('create-ticket','title',title);
    await fill('create-ticket','impact','1');
    await fill('create-ticket','urgency','1');
    await click('submit','#create-ticket button[type=submit]');
    await until("location.hash.startsWith('#ticket/') && !!document.querySelector('[data-ticket-conversation]')");
    id=await evaluate("location.hash.split('/')[1].split('?')[0]");
  });
  const open=ui=>ui.evaluate("location.hash="+JSON.stringify('#ticket/'+id));
  const has=body=>`${el('[data-conversation-history]')}?.innerText.includes(${JSON.stringify(body)})`;
  await visit(t,app,'agent',agent,async ui=>{
    await open(ui);
    await ui.click('accept','[data-action=accept-ticket]');
    await ui.visible('[data-assist-question]');
    assert.match(await ui.evaluate(el('[data-assist-question]')+'.innerText'),/エラーの文言や番号/);
    await ui.click('edit-question','[data-assist-preparation] summary');
    const field=el('[data-edit-question]');
    question=prefix+await ui.evaluate(field+'.value');
    await ui.evaluate(field+'.value='+JSON.stringify(question));
    agent.push('edit');
    await ui.click('insert','[data-insert-question]');
    assert.equal(await ui.evaluate(el('#reply [name=body]')+'.value'),question);
    assert.equal(await app.db.prepare('SELECT count(*) n FROM replies WHERE ticket_id=?').bind(id).first('n'),0);
    await ui.click('send','#reply .reply-send button');
    await ui.until(has(question));
  });
  await visit(t,app,'requester',requester,async ui=>{
    await open(ui);
    await ui.until(has(question));
    await ui.fill('reply','body',update);
    await ui.click('send','#reply .reply-send button');
    await ui.until(has(update));
  });
  await visit(t,app,'agent',agent,async ui=>{
    await open(ui);
    await ui.until(has(update));
    await resolveInBrowser(ui,resolution);
  });
  const {ticket,replies}=await ok(await app.call('tickets/'+id,await app.login('requester')));
  assert.equal(ticket.status,'resolved');
  assert.equal(ticket.title,title);
  assert.deepEqual(replies.map(r=>r.body).sort(),[question,update,resolution].sort());
  console.log('SURF_WORKLOAD '+JSON.stringify({name:'clarify-resolved',segmentOnly:false,requester,agent,
    status:ticket.status,manualCharacters:Array.from(prefix+resolution).length}));
});
