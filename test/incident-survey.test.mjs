import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browser,ok,site,temporary} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {fixture,fanoutDeliveryEvents,processDeliveryMessages} from './incident-delivery-helpers.mjs';

const privateText = 'Feedback details <not copied to mail>';
const eventKey = id=>'survey-low:'+id;
const answer = (s,rating,key=crypto.randomUUID(),who=s.owner,id=s.id)=>
  s.call('tickets/'+id+'/survey',who,{rating,comment:privateText},'POST',key);
const queue = (s,actor)=>s.call('deliveries?status=all',actor).then(ok);
const notices = async (s)=>(await s.db.prepare(`SELECT m.id,m.event_id,m.address,m.channel,m.recipient_user_id,
    m.subject,m.body,m.status,sink.id AS delivered FROM delivery_messages m
    LEFT JOIN delivery_sink sink ON sink.message_id=m.id
    WHERE m.event_id LIKE 'survey-low:%' ORDER BY m.recipient_user_id,m.event_id`).all()).results;

async function resolve(s,id=s.id) {
  const path='tickets/'+id;
  const {ticket}=await ok(await s.call(path,s.agent));
  await ok(await s.call(path,s.agent,{version:ticket.version,status:'resolved',category:ticket.category,
    groupId:'helpdesk',assigneeId:'agent',impact:2,urgency:2,tags:''},'PATCH'));
}
async function create(s) {
  const {ticket}=await ok(await s.call('tickets',s.owner,{
    title:'Sensitive title',description:'Demo',topic:'network',impact:2,urgency:2,intakeVersion:'1',
  }));
  await resolve(s,ticket.id);
  return ticket.id;
}
async function addAdmin(s) {
  await s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department,language)
    VALUES('second-admin','urn:surf:local','second-admin','Second','admin','IT','en')`).run();
}

test('scores 1 and 2 alert each active admin once, 3 to 5 retain feedback without an alert',async t=>{
  const s=await fixture(t);
  await addAdmin(s);
  await resolve(s);
  const low=[];
  for(const rating of [1,2,3,4,5]) {
    const id=rating===1?s.id:await create(s);
    const path='tickets/'+id;
    const {ticket:before}=await ok(await s.call(path,s.agent));
    const saved=await ok(await answer(s,rating,undefined,s.owner,id));
    assert.equal(saved.survey.rating,rating);
    const {ticket}=await ok(await s.call(path,s.agent));
    assert.equal(ticket.survey.comment,privateText);
    assert.equal(ticket.version,before.version);
    assert.equal(ticket.status,'resolved');
    if (rating<=2) low.push(id);
  }
  const alerts=(await queue(s,s.admin)).surveyAlerts;
  assert.deepEqual(alerts.map(a=>a.id),[...low].reverse());
  assert.deepEqual(alerts.map(a=>a.rating),[2,1]);
  assert.doesNotMatch(JSON.stringify(alerts),/Feedback details|Sensitive title/);
  const events=(await s.db.prepare("SELECT payload FROM delivery_events WHERE id LIKE 'survey-low:%'").all()).results;
  assert.equal(events.length,2);
  for(const event of events) assert.deepEqual(Object.keys(JSON.parse(event.payload)).sort(),['surveyRating','ticketId']);
  await s.drain();
  await s.drain();
  const messages=await notices(s);
  assert.equal(messages.length,4);
  for(const id of low) {
    const group=messages.filter(m=>m.event_id===eventKey(id));
    assert.deepEqual(group.map(m=>m.address),['admin@alpha.example.test','second-admin@alpha.example.test']);
    for(const m of group) {
      assert.equal(m.channel,'email');
      assert.ok(m.delivered);
      assert.match(m.subject,/低評価|Low satisfaction/);
      assert.ok(m.body.includes('#tickets?id='+id));
      assert.doesNotMatch(m.subject+m.body,/Feedback details|Sensitive title|Portal follow up|佐藤/);
    }
  }
  const [one]=messages;
  for(const actor of [s.owner,s.agent,await s.login('platform-agent')]) {
    const data=await queue(s,actor);
    assert.equal(data.surveyAlerts,undefined);
    assert.ok(!data.messages.some(m=>m.event_type==='ticket.survey.low'));
    for(const url of ['deliveries/'+one.id,'deliveries/'+one.id+'/attempts']) {
      assert.equal((await s.call(url,actor)).status,404);
    }
    assert.equal((await s.call('deliveries/'+one.id+'/retry',actor,{})).status,404);
    assert.equal((await s.call('deliveries/events/'+one.event_id+'/retry',actor,{})).status,404);
  }
  const detail=await ok(await s.call('deliveries/'+one.id,s.admin));
  assert.equal(detail.message.event_type,'ticket.survey.low');
});

test('concurrent submissions, replay, parallel dispatch, reopening and restart do not duplicate alerts',async t=>{
  const persist=await temporary(t);
  const s=await fixture(t,{persist});
  assert.equal((await answer(s,1)).status,409);
  await resolve(s);
  assert.equal((await answer(s,1,undefined,s.agent)).status,403);
  for (const n of [0,6,1.1]) assert.equal((await answer(s,n)).status,400);
  assert.deepEqual((await queue(s,s.admin)).surveyAlerts,[]);
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const answers=await Promise.all(keys.map(key=>answer(s,2,key)));
  assert.deepEqual(answers.map(a=>a.status).sort(),[201,409]);
  const key=keys[answers.findIndex(a=>a.status===201)];
  assert.equal((await ok(await answer(s,2,key))).replay,true);
  assert.equal((await answer(s,1,key)).status,409);
  await Promise.all([s.drain(),s.drain()]);
  const [mail,...others]=await notices(s);
  assert.ok(mail.delivered);
  assert.equal(others.length,0);
  await s.reply();
  await resolve(s);
  assert.equal((await answer(s,1)).status,409);
  await s.close();
  const next=await fixture(t,{persist,ticketId:s.id});
  await next.drain();
  assert.equal((await queue(next,next.admin)).surveyAlerts.length,1);
  assert.deepEqual(await notices(next),[mail]);
});

test('loss of admin role inside delivery blocks the sink, history and retries even for a ticket agent',async t=>{
  const s=await fixture(t);
  await addAdmin(s);
  await resolve(s);
  await s.drain();
  await ok(await answer(s,1));
  await fanoutDeliveryEvents(s.db);
  const result=await processDeliveryMessages(s.db,{transport:async message=>{
    if(message.recipient_user_id==='second-admin') {
      await s.db.batch([
        s.db.prepare("UPDATE users SET role='agent' WHERE id='second-admin'"),
        s.db.prepare("INSERT INTO memberships(user_id,group_id) VALUES('second-admin','helpdesk')"),
      ]);
    }
    return {};
  }});
  assert.equal(result.suppressed,1);
  const [admin,revoked]=await notices(s);
  assert.ok(admin.delivered);
  assert.equal(revoked.delivered,null);
  assert.equal(revoked.status,'failed');
  const former=await s.login('second-admin');
  assert.equal((await s.call('deliveries/'+revoked.id,former)).status,404);
  assert.equal((await s.call('deliveries/events/'+revoked.event_id+'/retry',former,{})).status,404);
  const detail=await ok(await s.call('deliveries/'+revoked.id,s.admin));
  assert.equal(detail.attempts.at(-1).detail.reason,'survey_admin_changed');
  await ok(await s.call('deliveries/'+revoked.id+'/retry',s.admin,{}));
  await s.drain();
  assert.equal((await notices(s))[1].delivered,null);
});

test('opt-out, restricted users and invalid destinations keep the company alert separate from mail',async t=>{
  const s=await fixture(t,{company:'bravo',approvers:['second-admin']});
  await addAdmin(s);
  await resolve(s);
  await s.db.prepare(`INSERT INTO delivery_preferences(user_id,kind,email,updated_at)
    VALUES('admin','status_change',0,?) ON CONFLICT(user_id,kind) DO UPDATE SET email=0`).bind(new Date().toISOString()).run();
  await ok(await answer(s,1));
  await s.drain();
  assert.deepEqual(await notices(s),[]);
  await s.db.prepare("UPDATE delivery_preferences SET email=1 WHERE user_id='admin' AND kind='status_change'").run();
  await s.db.prepare("UPDATE delivery_destinations SET address='admin@alpha.example.test' WHERE user_id='admin' AND channel='email'").run();
  await ok(await answer(s,2,undefined,s.owner,await create(s)));
  await s.drain();
  assert.deepEqual(await notices(s),[]);
  assert.equal((await queue(s,s.admin)).surveyAlerts.length,2);
  const other=await fixture(t);
  assert.deepEqual((await queue(other,other.admin)).surveyAlerts,[]);
});

test('notification failure rolls back the answer, then the same request succeeds once',async t=>{
  const s=await fixture(t);
  await resolve(s);
  const key=crypto.randomUUID();
  await s.db.prepare(`CREATE TRIGGER stop_test_alert BEFORE INSERT ON delivery_events
    WHEN NEW.id LIKE 'survey-low:%' BEGIN SELECT RAISE(ABORT,'Mock queue failure'); END`).run();
  const failure=await answer(s,1,key);
  assert.ok(failure.status>=500);
  assert.equal((await s.read()).survey,null);
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM operations WHERE action='ticket.survey'").first('n'),0);
  await s.db.prepare('DROP TRIGGER stop_test_alert').run();
  await ok(await answer(s,1,key));
  assert.equal((await queue(s,s.admin)).surveyAlerts.length,1);
  await s.drain();
  assert.equal((await notices(s)).length,1);
});

test('enabling the new intake does not mail earlier survey answers',async t=>{
  const dir=await temporary(t);
  const old=await site(t,'old',{},dir);
  const owner=await old.login('requester');
  const {ticket}=await ok(await old.call('tickets',owner,{
    title:'Existing ticket',description:'Demo',category:'network',impact:2,urgency:2,
  }));
  await old.db.prepare("UPDATE tickets SET status='resolved',resolved_at=? WHERE id=?")
    .bind(new Date().toISOString(),ticket.id).run();
  await ok(await answer(old,2,undefined,owner,ticket.id));
  assert.equal((await queue(old,await old.login('admin'))).surveyAlerts,undefined);
  await old.close();
  const next=await fixture(t,{company:'old',persist:dir,ticketId:ticket.id});
  await next.drain();
  assert.equal((await next.read()).survey.rating,2);
  assert.deepEqual((await queue(next,next.admin)).surveyAlerts,[]);
  assert.deepEqual(await notices(next),[]);
});

test('retry after a temporary failure uses one sink receipt and honours current preferences',async t=>{
  const s=await fixture(t);
  await resolve(s);
  await s.drain();
  await ok(await answer(s,1));
  await fanoutDeliveryEvents(s.db);
  const failed=await processDeliveryMessages(s.db,{maxAttempts:1,transport:async()=>{
    throw new Error('Temporary mock failure');
  }});
  assert.equal(failed.failed,1);
  const [mail]=await notices(s);
  assert.equal(mail.delivered,null);
  await ok(await s.call('deliveries/events/'+mail.event_id+'/retry',s.admin,{}));
  await s.db.prepare(`INSERT INTO delivery_preferences(user_id,kind,email,updated_at)
    VALUES('admin','status_change',0,?) ON CONFLICT(user_id,kind) DO UPDATE SET email=0`).bind(new Date().toISOString()).run();
  assert.equal((await s.drain()).notifications.suppressed,1);
  await s.db.prepare("UPDATE delivery_preferences SET email=1 WHERE user_id='admin' AND kind='status_change'").run();
  await ok(await s.call('deliveries/'+mail.id+'/retry',s.admin,{}));
  await s.drain();
  await s.drain();
  assert.equal(await s.db.prepare("SELECT count(*) AS n FROM delivery_sink WHERE message_id=?").bind(mail.id).first('n'),1);
  assert.equal((await queue(s,s.admin)).surveyAlerts.length,1);
});

test('Chrome requester answers once and only the administrator sees the low-rating alert and link',{skip:!chromeAvailable},async t=>{
  const s=await fixture(t);
  await resolve(s);
  await s.drain();
  for (const who of ['requester','agent','admin']) {
    await browser(t,async ({cdp,evaluate,until})=>{
      const click=selector=>evaluate(`document.querySelector('${selector}').click()`);
      const login='[data-action="login"][data-id="'+who+'"]';
      await cdp.send('Page.navigate',{url:s.origin});
      await until(`!!document.querySelector('${login}')`);
      await click(login);
      await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket]')");
      if (who==='requester') {
        await evaluate(`location.hash='#ticket/${s.id}'`);
        await until("!!document.querySelector('#ticket-survey')");
        assert.equal(await evaluate("document.querySelectorAll('#ticket-survey [name=rating]').length"),5);
        assert.equal(await evaluate("!!document.querySelector('[data-survey-disclosure]')"),true);
        await click('#ticket-survey [value="2"]');
        await evaluate(`document.querySelector('#ticket-survey textarea').value=${JSON.stringify(privateText)}`);
        await click('#ticket-survey button[type=submit]');
        await until("!document.querySelector('#ticket-survey') && document.querySelector('.survey-card')?.innerText.includes('Feedback details')");
        await s.drain();
      }
      await evaluate("location.hash='#settings?id=NOTIFY'");
      await until("!!document.querySelector('[data-delivery-queue] table')");
      const admin=who==='admin';
      assert.equal(await evaluate("!!document.querySelector('[data-survey-alerts]')"),admin);
      assert.equal(await evaluate("!!document.querySelector('[data-survey-policy]')"),admin);
      assert.equal(await evaluate("document.querySelector('[data-delivery-queue] table').innerText.includes('満足度の低評価通知')"),admin);
      assert.doesNotMatch(await evaluate("document.body.innerText"),/Feedback details/);
      if (admin) {
        assert.match(await evaluate("document.querySelector('[data-survey-alerts]').innerText"),/2\/5/);
        await click('[data-survey-alerts] a');
        await until(`location.hash==='#ticket/${s.id}' && !!document.querySelector('.survey-comment')`);
        assert.equal(await evaluate("document.querySelector('.survey-comment').innerText"),privateText);
      }
    });
  }
});
