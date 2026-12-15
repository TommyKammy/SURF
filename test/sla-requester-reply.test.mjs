import assert from 'node:assert/strict';
import {copyFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {start} from '../local/runtime.mjs';
import {ok,site,temporary} from './company-helpers.mjs';

const input={title:'Network',description:'Synthetic case',intakeVersion:'1',topic:'network',impact:2,urgency:2};

async function setup(t) {
  const s=await site(t,'alpha',{intake:true,proxies:{agent:['requester']}});
  const [requester,agent,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const create=async (actor,extra={})=>(await ok(await s.call('tickets',actor,{...input,...extra}))).ticket;
  const reply=(id,actor,body,visibility='public',key)=>s.call('tickets/'+id+'/replies',actor,{body,visibility},'POST',key).then(ok);
  const first=async id=>(await ok(await s.call('tickets/'+id+'/sla',admin))).sla.firstResponse.completedAt;
  const events=async id=>(await s.db.prepare(`SELECT e.occurred_at,r.body,r.author_id FROM ticket_sla_events e
    JOIN replies r ON r.id=json_extract(e.detail,'$.replyId') WHERE e.ticket_id=? AND e.kind='first_response'`)
    .bind(id).all()).results;
  return {...s,requester,agent,admin,create,reply,first,events};
}

test('staff requester updates, private notes and retries do not create a second SLA response',async t=>{
  const s=await setup(t);
  for (const [owner,staff,author] of [[s.agent,s.admin,'admin'],[s.admin,s.agent,'agent']]) {
    const {id}=await s.create(owner);
    await s.reply(id,owner,'My additional information');
    assert.equal((await ok(await s.call('tickets/'+id,s.admin))).ticket.incident_state,'replied');
    await s.reply(id,staff,'Private note','private');
    assert.equal(await s.first(id),null);
    assert.deepEqual(await s.events(id),[]);
    const key=crypto.randomUUID();
    await s.reply(id,staff,'First response','public',key);
    const first=await s.first(id);
    assert.ok(first);
    await s.reply(id,staff,'First response','public',key);
    await s.reply(id,owner,'More information');
    await s.reply(id,staff,'Follow up');
    assert.equal(await s.first(id),first);
    assert.deepEqual(await s.events(id),[{occurred_at:first,body:'First response',author_id:author}]);
  }
});

test('the agent who submitted on behalf of another requester can still provide the first response',async t=>{
  const s=await setup(t);
  const {id,requester_id}=await s.create(s.agent,{onBehalfOf:'requester'});
  assert.equal(requester_id,'requester');
  await s.reply(id,s.agent,'Staff only','private');
  await s.reply(id,s.requester,'Context');
  assert.equal(await s.first(id),null);
  await s.reply(id,s.agent,'Answer');
  const first=await s.first(id);
  assert.ok(first);
  assert.deepEqual(await s.events(id),[{occurred_at:first,body:'Answer',author_id:'agent'}]);
});

async function beforeMigration(t,version) {
  const migrationsDir=await temporary(t), persist=await temporary(t);
  const root=new URL('../migrations/',import.meta.url);
  for (const file of await readdir(root)) {
    if (/^\d+_.*\.sql$/.test(file) && file<version) await copyFile(new URL(file,root),join(migrationsDir,file));
  }
  return {old:await start({persist,migrationsDir}),persist};
}

test('upgrade preserves earlier SLA history and records one new response even for identical timestamps',async t=>{
  const {old,persist}=await beforeMigration(t,'0069_sla_requester_reply.sql');
  const insert=(db,id)=>db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,group_id,created_at,updated_at)
    VALUES (?,'agent','Example','Details','other',2,2,'helpdesk','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`).bind(id).run();
  const reply=(db,id,actor)=>db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
    VALUES (?,?,?,'public','Example','2026-01-02T01:00:00.000Z')`).bind(crypto.randomUUID(),id,actor).run();
  const read=(db,id)=>db.prepare(`SELECT s.first_response_at,e.detail FROM ticket_sla s
    LEFT JOIN ticket_sla_events e ON e.ticket_id=s.ticket_id AND e.kind='first_response'
    WHERE s.ticket_id=?`).bind(id).all().then(r=>r.results);
  const prior=crypto.randomUUID(), fresh=crypto.randomUUID();
  let history;
  try {
    await insert(old.db,prior);
    await insert(old.db,fresh);
    await reply(old.db,prior,'agent');
    history=await read(old.db,prior);
    assert.ok(history[0].first_response_at);
  } finally { await old.mf.dispose(); }
  const app=await start({persist});
  t.after(()=>app.mf.dispose());
  assert.deepEqual(await read(app.db,prior),history);
  await reply(app.db,fresh,'agent');
  await reply(app.db,fresh,'platform-agent');
  assert.deepEqual(await read(app.db,fresh),[{first_response_at:null,detail:null}]);
  await reply(app.db,fresh,'admin');
  const first=await read(app.db,fresh);
  assert.equal(first.length,1);
  assert.ok(first[0].first_response_at && first[0].detail);
  await reply(app.db,fresh,'admin');
  assert.deepEqual(await read(app.db,fresh),first);
});

test('upgrade identifies earlier Draflow receipts without rewriting their SLA events or fixed monthly report',async t=>{
  const {old,persist}=await beforeMigration(t,'0070_draflow_notice_replies.sql');
  const id=crypto.randomUUID(), reply=crypto.randomUUID();
  const at='2026-01-02T01:00:00.000Z';
  const history=async db=>db.prepare(`SELECT s.first_response_at,e.detail,m.data FROM ticket_sla s
    JOIN ticket_sla_events e ON e.ticket_id=s.ticket_id AND e.kind='first_response'
    JOIN monthly_reports m ON m.month='2026-01' WHERE s.ticket_id=?`).bind(id).first();
  let before;
  try {
    const db=old.db;
    await db.prepare(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,group_id,created_at,updated_at)
      VALUES (?,'requester','Example','Details','other',2,2,'helpdesk',?,?)`).bind(id,at,at).run();
    await db.prepare(`INSERT INTO operations(event_id,actor_id,operation_id,action,target_id,request_hash,detail,correlation_id,occurred_at)
      VALUES (?,'admin',?,'draflow.run',?,'demo','{"operation":"notice","status":"done"}',?,?)`).bind(reply,reply,id,reply,at).run();
    await db.prepare(`INSERT INTO replies(id,ticket_id,author_id,visibility,body,created_at)
      VALUES (?,?,'admin','public','Received',?)`).bind(reply,id,at).run();
    await db.prepare(`INSERT INTO monthly_reports(month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
      VALUES ('2026-01','{"firstResponse":{"met":1}}',0,0,0,'admin','2026-02-01T00:00:00.000Z',?)`).bind(crypto.randomUUID()).run();
    before=await history(db);
    assert.equal(before.first_response_at,at);
    assert.equal(JSON.parse(before.detail).replyId,reply);
  } finally { await old.mf.dispose(); }
  const app=await start({persist});
  t.after(()=>app.mf.dispose());
  assert.equal(await app.db.prepare('SELECT reply_id FROM draflow_notice_replies WHERE reply_id=?').bind(reply).first('reply_id'),reply);
  assert.deepEqual(await history(app.db),before);
});
