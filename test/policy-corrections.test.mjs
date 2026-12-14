import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from '../local/runtime.mjs';
import {setupReplySafety,repair,settings} from '../local/policy-reply-fixture.mjs';

const path='policies/corrections',history=path+'?history=1';
const send=({id,token})=>({id,token,approved:true,decision:'send',text:'訂正します。現在の貸出期限は最長14日間です。'});
const skip=item=>({...send(item),decision:'skip',text:'改訂の施行前に返却済み。'});
async function setup(t){
  const app=await start({outboundService:()=>new Response(null,{status:403})});
  t.after(()=>app.mf.dispose());
  const tools=await setupReplySafety(app);
  return {...tools,db:app.db,list:(who='agent')=>tools.api(who,path)};
}

test('actual posted edition survives article replacement, excludes unrelated and held jobs, explicit approval sends once',async t=>{
  const {open,change,id,api,request,list,db}=await setup(t);
  const original=await open();
  await open({title:'PaperDesk PD405'});
  assert.equal((await list()).total,0);
  await change();
  assert.equal((await open()).replies.length,0);
  const before=(await list()).items[0];
  await repair(api,id);
  const {items:[item],total}=await list();
  assert.equal(total,1);
  assert.equal(item.ticket,original.ticket.id);
  assert.equal(item.edition,1);
  assert.equal(item.publication,2);
  assert.equal(item.message,original.replies[0].body);
  assert.match(item.findings[0].clause,/14日間/);
  assert.equal((await request('agent',path,send(before))).status,409);
  assert.equal((await request('agent',path,{...send(item),approved:false})).status,400);
  assert.equal((await request('agent',path,{...send(item),text:' '})).status,400);
  assert.equal((await api('requester',original.path)).replies.length,1);
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const responses=await Promise.all(keys.map(key=>request('agent',path,send(item),'POST',key)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const key=keys[responses.findIndex(r=>r.ok)];
  assert.equal((await api('agent',path,send(item),'POST',key)).replay,true);
  assert.equal((await request('agent',path,skip(item),'POST',key)).status,409);
  const detail=await api('requester',original.path);
  assert.equal(detail.replies.length,2);
  assert.deepEqual(new Set(detail.replies.map(r=>r.body)),new Set([original.replies[0].body,send(item).text]));
  assert.equal((await list()).total,0);
  const record=(await api('admin',history)).items[0];
  assert.equal(record.correction,send(item).text);
  assert.equal(record.finding,'limit');
  assert.equal(record.reviewer,'青木 直樹');
  assert.ok(await db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(item.ticket).first('first_response_at'));
  await assert.rejects(db.prepare('DELETE FROM policy_corrections').run(),/Permanent/);
});

test('removed approvals are still checked, skip is internal only, group and requester boundaries include history',async t=>{
  const {db,api,request,open,change,list,articles}=await setup(t);
  const original=await open({kind:'incident'});
  await api('admin',settings,{version:2,provider:'local',articles:[articles[1]]},'PUT');
  await change();
  assert.equal(await db.prepare('SELECT count(*) n FROM policy_reply_stops').first('n'),0);
  const item=(await list()).items[0];
  assert.equal(item.kind,'incident');
  for(const p of [path,history]) assert.equal((await request('requester',p)).status,403);
  assert.equal((await request('requester',path,send(item))).status,403);
  await db.prepare("UPDATE tickets SET group_id='platform' WHERE id=?").bind(item.ticket).run();
  assert.equal((await list()).total,0);
  assert.equal((await request('agent',path,send(item))).status,409);
  const admin=(await list('admin')).items[0];
  assert.equal((await request('admin',path,{...skip(admin),text:' '})).status,400);
  await api('admin',path,skip(admin));
  assert.equal((await api('agent',history)).total,0);
  assert.equal((await api('admin',history)).items[0].reason,skip(admin).text);
  const detail=await api('requester',original.path);
  assert.equal(detail.replies.length,1);
  assert.ok(!JSON.stringify(detail).includes(skip(admin).text));
  assert.equal(await db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(item.ticket).first('first_response_at'),null);
});

test('ticket activity and withdrawal invalidate drafts, obsolete evidence cannot authorize a correction',async t=>{
  const {api,request,list,open,change}=await setup(t);
  const original=await open();
  const next=await change();
  const item=(await list()).items[0];
  await api('agent',original.path+'/replies',{visibility:'public',body:'確認中です。'});
  assert.equal((await request('agent',path,send(item))).status,409);
  const updated=(await list()).items[0];
  assert.equal(updated.later,1);
  await api('admin','policies/'+next+'/decision',{outcome:'withdrawn',expected:'approved',reason:'試験終了'});
  assert.equal((await request('agent',path,send(updated))).status,409);
  const old=(await list()).items[0];
  assert.deepEqual(old.findings,[]);
  assert.equal(old.canReply,false);
  assert.equal((await request('agent',path,send(old))).status,409);
  await api('agent',path,skip(old));
});

test('closed tickets remain reviewable, pagination is stable and skips do not deliver replies',async t=>{
  const {db,api,request,list,open,change}=await setup(t);
  const first=await open();
  for(let i=0;i<10;i++) await open();
  await db.prepare("UPDATE tickets SET status='closed',resolved_at=updated_at WHERE id=?").bind(first.ticket.id).run();
  await change();
  const page=await list(),next=await api('agent',path+'?page=2');
  assert.equal(page.total,11);
  assert.equal(page.more,true);
  assert.equal(next.more,false);
  const item=next.items[0];
  assert.ok(!page.items.some(i=>i.id===item.id));
  assert.equal(item.ticket,first.ticket.id);
  assert.equal(item.canReply,false);
  assert.equal((await request('admin',path,send(item))).status,409);
  await api('agent',path,skip(item));
  assert.equal((await list()).total,10);
});

test('a scheduled change affects earlier replies only on activation and the new approval stays out of the queue',async t=>{
  const {db,api,id,articles,list,change,open}=await setup(t);
  const first=await open();
  const next=await change({effective:'2099-01-01'});
  assert.equal((await list()).total,0);
  await db.prepare("UPDATE policy_versions SET effective='2026-01-01' WHERE id=?").bind(next).run();
  assert.equal((await list()).items[0].findings[0].effective,'2026-01-01');
  await repair(api,id);
  await api('admin',settings,{version:2,provider:'local',articles:[{...articles[0],version:2},articles[1]]},'PUT');
  assert.match((await open()).replies[0].body,/14日間/);
  assert.deepEqual((await list()).items.map(i=>i.ticket),[first.ticket.id]);
});
