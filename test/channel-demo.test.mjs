import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {companyOptions} from '../local/company.mjs';

const config={intake:true,channelDemo:true,proxies:{agent:['requester']},noticeTemplates:{
  'ticket.created':{subject:'【受付】{number} {title}',body:'受付完了　{number}　{link}'},
  'ticket.reply.public':{subject:'【返信】{number}',body:'回答をご確認ください。{link}'},
  'ticket.status.changed':{subject:'【進捗】{number}',body:'進捗のお知らせ {link}'},
}};
const issue={title:'日本語の問い合わせ',description:'非公開テスト詳細',topic:'network',intakeVersion:'1',impact:2,urgency:2};
const incoming=(channel,messageId)=>({...issue,channel,channelCompany:'alpha',messageId});
const reply=(channel,messageId,inReplyTo)=>({channel,channelCompany:'alpha',messageId,inReplyTo,body:'受信しました'});
async function setup(t) {
  const s=await site(t,'alpha',config);
  const [user,desk,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const create=body=>s.call('tickets',user,body);
  const respond=body=>s.call('channel-replies',user,body);
  const detail=async id=>(await ok(await s.call('tickets/'+id,user))).ticket;
  const run=()=>s.call('deliveries/process',admin,{automatic:true}).then(ok);
  const delivered=async id=>(await s.db.prepare(`SELECT s.channel,s.subject,s.body,s.address,m.id
    FROM delivery_sink s JOIN delivery_messages m ON m.id=s.message_id
    WHERE m.target_id=? AND m.recipient_user_id='requester' ORDER BY s.created_at`).bind(id).all()).results;
  return {...s,user,desk,admin,create,respond,detail,run,delivered};
}

test('all six intake sources use the incident workflow and staff channels require an authorized proxy',async t=>{
  const s=await setup(t);
  const {ticket}=await ok(await s.create(issue));
  assert.equal(ticket.intake.channel,'portal');
  for (const channel of ['phone','chat','visit']) {
    const body={...issue,channel};
    assert.equal((await s.create(body)).status,403);
    assert.equal((await s.call('tickets',s.desk,body)).status,403);
    const {ticket}=await ok(await s.call('tickets',s.desk,{...body,onBehalfOf:'requester'}));
    assert.equal(ticket.requester_id,'requester');
    assert.equal(ticket.intake.channel,channel);
    assert.equal(ticket.intake.proxy,true);
  }
  for(const channel of ['teams','email']) {
    const {ticket}=await ok(await s.create(incoming(channel,'external-1')));
    assert.equal(ticket.intake.channel,channel);
    assert.equal(ticket.group_id,'helpdesk');
    assert.ok(ticket.incident_state);
  }
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_incidents').first('n'),6);
});

test('concurrent retries make one ticket and a single public reply per channel and message',async t=>{
  const s=await setup(t);
  for(const source of ['email','teams']) {
    const body=incoming(source,'first');
    const created=await Promise.all([s.create(body),s.create(body)].map(p=>p.then(ok)));
    const id=created[0].targetId;
    assert.equal(id,created[1].targetId);
    assert.equal(created.filter(r=>r.replay).length,1);
    assert.equal((await s.create({...body,title:'changed'})).status,409);
    const input=reply(source,'second','in:first');
    const messages=await Promise.all([s.respond(input),s.respond(input)].map(p=>p.then(ok)));
    assert.ok(messages.every(msg=>msg.targetId===id));
    assert.equal(messages.filter(r=>r.replay).length,1);
    assert.equal((await s.respond({...input,body:'changed'})).status,409);
    assert.equal((await s.respond({...input,ticketId:id})).status,400);
    assert.equal((await s.respond({...input,visibility:'private'})).status,400);
    assert.equal(await s.db.prepare("SELECT count(*) n FROM replies WHERE ticket_id=? AND visibility='public'").bind(id).first('n'),1);
  }
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_channel_messages').first('n'),4);
});

test('Japanese email and Teams notifications bind replies to delivered notices and omit internal notes',async t=>{
  const s=await setup(t);
  await s.db.prepare(`INSERT OR REPLACE INTO delivery_preferences(user_id,kind,email,slack,teams,version,updated_at)
    SELECT 'requester',value,1,0,1,1,strftime('%FT%H:%M:%fZ','now') FROM json_each('["public_reply","status_change"]')`).run();
  const {targetId:id}=await ok(await s.create(incoming('teams','m-1')));
  await ok(await s.call('tickets/'+id+'/accept',s.desk,{}));
  for (const visibility of ['private','public'])
    await ok(await s.call('tickets/'+id+'/replies',s.desk,{visibility,body:visibility==='private'?'秘密メモ':'公開回答'}));
  const path='tickets/'+id;
  const {ticket}=await ok(await s.call(path,s.desk));
  await ok(await s.call(path,s.desk,{status:'waiting_vendor',version:ticket.version,category:ticket.category,
    groupId:ticket.group_id,assigneeId:ticket.assignee_id,tags:ticket.tags,impact:ticket.impact,urgency:ticket.urgency},'PATCH'));
  await s.run();
  const notices=await s.delivered(id);
  for(const channel of ['email','teams']){
    const copies=notices.filter(n=>n.channel===channel);
    assert.ok(copies.some(n=>n.subject.includes('【受付】INC-') && n.subject.includes(issue.title)),JSON.stringify(copies));
    assert.ok(copies.some(n=>n.subject.includes('【進捗】') && n.body.includes('進捗のお知らせ')),JSON.stringify(copies));
    const msg=copies.find(n=>n.subject.includes('【返信】'));
    assert.ok(msg?.body.includes('回答をご確認ください。#tickets?id='+id),JSON.stringify(copies));
    assert.ok(copies.every(n=>n.address.includes('alpha') && !/秘密メモ|非公開テスト詳細|�/.test(n.body+n.subject)));
    const ref='out:'+msg.id;
    assert.equal((await ok(await s.respond(reply(channel,'from-receipt',ref)))).targetId,id);
    assert.equal((await s.respond(reply(channel==='teams'?'email':'teams','bad',ref))).status,404);
  }
});

test('disabled addresses, deactivated users and another company cannot import or replay events',async t=>{
  const s=await setup(t);
  const body=incoming('teams','event');
  await ok(await s.create(body));
  const other=await site(t,'beta',config);
  const peer=await other.login('requester');
  assert.equal((await other.call('tickets',peer,body)).status,403);
  assert.equal((await other.call('channel-replies',peer,{...reply('teams','new','in:event'),channelCompany:'beta'})).status,404);
  assert.equal((await s.call('tickets',s.desk,body)).status,403);
  await s.db.prepare("UPDATE delivery_destinations SET active=0 WHERE user_id='requester' AND channel='teams'").run();
  assert.equal((await s.create(body)).status,403);
  assert.equal((await s.respond(reply('teams','third','in:event'))).status,403);
  await s.db.prepare("UPDATE users SET active=0 WHERE id='requester'").run();
  assert.equal((await s.create(incoming('email','new'))).status,401);
  await s.run();
  assert.equal(await s.db.prepare("SELECT count(*) n FROM delivery_messages WHERE recipient_user_id='requester' AND status='delivered'").first('n'),0);
});

test('unsafe or unsupported template substitutions are rejected at startup',()=>{
  for (const body of ['{link}{description}','{link}{internalNote}','{link}{email}','リンクなし'])
    assert.throws(()=>companyOptions({...config,id:'alpha',mode:'demo',noticeTemplates:{
      'ticket.created':{subject:'お知らせ',body}}}),/notification/);
});

test('Chrome requester receives a Teams thread and replies to the same ticket', {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await browser(t,async({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    const click=selector=>evaluate(`document.querySelector('${selector}').click()`);
    await until("!!document.querySelector('[data-action=login][data-id=requester]')");
    await click('[data-action=login][data-id=requester]');
    await until("!!document.querySelector('#main [data-action=new-ticket]')");
    await click('#main [data-action=new-ticket]');
    await until("!!document.querySelector('#create-ticket [name=channel]')");
    await evaluate(`(()=>{
      const form=document.querySelector('#create-ticket');
      for(const [key,value] of Object.entries({topic:'network',title:'Teams test',description:'test',channel:'teams'})){
        const input=form.elements.namedItem(key);
        input.value=value;
        input.dispatchEvent(new Event('change',{bubbles:true}));
      }
      form.requestSubmit();
    })()`);
    await until("!!document.querySelector('#reply [name=channel] option[value=teams]')");
    assert.ok(await evaluate("document.querySelector('[data-intake-summary]').innerText.includes('Teams')"));
    await evaluate(`(()=>{
      const f=document.querySelector('#reply');
      f.elements.channel.value='teams';
      f.elements.body.value='模擬スレッドからの返信';
      f.requestSubmit();
    })()`);
    await until("document.querySelector('[data-conversation-history]')?.innerText.includes('模擬スレッドからの返信')");
    assert.equal(await s.db.prepare('SELECT count(DISTINCT ticket_id) n FROM surf_channel_messages').first('n'),1);
    assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_channel_messages').first('n'),2);
  });
});

test('an inbound follow-up can refer to a reply only in its own channel and company',async t=>{
  const s=await setup(t);
  const {targetId}=await ok(await s.create(incoming('email','root')));
  await ok(await s.respond(reply('email','second','in:root')));
  assert.equal((await s.detail(targetId)).channelThreads.refs.email,'in:second');
  const follow=reply('email','third','in:second');
  assert.equal((await s.respond({...follow,channel:'teams'})).status,404);
  assert.equal((await s.respond({...follow,channelCompany:'bravo'})).status,403);
  const pair=await Promise.all([s.respond(follow).then(ok),s.respond(follow).then(ok)]);
  assert.ok(pair.every(x=>x.targetId===targetId));
  assert.equal(pair.filter(x=>x.replay).length,1);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM replies WHERE ticket_id=?').bind(targetId).first('n'),2);
});
