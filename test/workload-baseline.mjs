// Optional measurement, with temporary D1 databases and Chrome profiles.
// Counts intentional actions on a fixed path, never estimates human time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { browser, site, ok } from './company-helpers.mjs';
import { fixture } from '../local/assist-fixture.mjs';

const [article] = fixture.articles;
const cases = [
  { name:'standard', intake:false },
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
      assert.ok(done,expression);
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
  const {name,intake=false,auto,plain,outcome,guided,attempt}=scenario;
  const app=await setup(t,intake);
  const requester=[], agent=[], waitMs={};
  const row={name,requester,agent,waitMs};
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
  if (!assistedByPerson) await visit(t,app,'agent',agent,async({click,until,evaluate,visible})=>{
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
      assert.match(before,/どの手順で止まり/);
      assert.match(before,/未割当/);
      const accepted=await click('accept','[data-action=accept-ticket]');
      await until("!document.querySelector('[data-action=accept-ticket]') && !!document.querySelector('[data-brief-deadlines] .deadline-item')");
      waitMs.accept=Math.round(performance.now()-accepted);
      const after=await evaluate(el('[data-assist-brief]')+'.innerText');
      assert.doesNotMatch(after,/未割当/);
      assert.match(after,/途中で進めなくなった/);
      assert.equal(await evaluate(el('#reply [name=body]')+'.value'),'');
      assert.equal(await app.db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(id).first('first_response_at'),null);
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
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM replies WHERE ticket_id=?').bind(id).first('n'),0);
    await fill('reply','nextStatus','resolved');
    const sent=await click('send','#reply .reply-send button');
    await until("!document.querySelector('[data-action=resolve-ticket]') && !!document.querySelector('.conversation .body-text')");
    waitMs.send=Math.round(performance.now()-sent);
  });
  const replies=await app.db.prepare(`SELECT author_id,body,article_id,article_version FROM replies
    WHERE ticket_id=? AND visibility='public'`).bind(id).all();
  assert.equal(replies.results.length,outcome==='unresolved'?2:1);
  if (outcome==='unresolved') {
    assert.ok(replies.results.some(r=>r.author_id==='requester'));
    const decision=await app.db.prepare('SELECT handling FROM assist_reply_outcomes WHERE ticket_id=?').bind(id).first();
    assert.equal(decision.handling,'helpdesk');
  }
  const reply=replies.results.find(r=>r.author_id!=='requester');
  assert.equal(reply.author_id,assistedByPerson?'agent':'surf-assist');
  assert.equal(reply.article_id,article.id);
  assert.equal(reply.article_version,1);
  assert.equal(reply.body.trim(),article.body.trim());
  row.status=(await ticket()).status;
  assert.equal(row.status,!assistedByPerson && outcome!=='resolved'?'open':'resolved');
  row.manualCharacters=agent.includes('body')?Array.from(reply.body).length:0;
  if (guided) {
    assert.deepEqual(requester,['open','description','apply','impact','urgency','submit']);
    const ticket=await app.db.prepare('SELECT title,description FROM tickets WHERE id=?').bind(id).first();
    assert.equal(ticket.description,fixture.description);
    assert.match(ticket.title,/TypeScript.*TS2307/);
  }
  if (assistedByPerson) {
    assert.equal(row.before,!intake);
    assert.deepEqual(agent,['accept','insert','nextStatus','send']);
    const review=await app.db.prepare(`SELECT r.feedback FROM ticket_assist_reviews r JOIN ticket_assist_runs s
      ON s.id=r.run_id WHERE s.ticket_id=?`).bind(id).first();
    assert.equal(review?.feedback,'used');
  }
  console.log('SURF_WORKLOAD '+JSON.stringify(row));
});

// Continue one existing portal issue from the authenticated Teams simulator.
// Preparation and the earlier staff response are outside this observation.
for (const follow of [false,true]) test('workload Teams '+(follow?'reply':'progress'),async t=>{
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
  console.log('SURF_WORKLOAD '+JSON.stringify({name:follow?'teams-reply':'teams-progress',requester,agent,
    waitMs,status:current.ticket.status,manualCharacters:0,incidentState:current.ticket.incident_state}));
});
