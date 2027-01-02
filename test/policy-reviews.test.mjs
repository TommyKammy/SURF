import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from '../local/runtime.mjs';
import {seedReviews,path,day,task,focus} from '../local/policy-review-fixture.mjs';
import {publishPolicy} from '../local/assist-regulations-fixture.mjs';
import {setupReplySafety,repair,settings} from '../local/policy-reply-fixture.mjs';

async function setup(t,fixture=seedReviews) {
  const app=await start({outboundService:()=>new Response(null,{status:403})});
  t.after(()=>app.mf.dispose());
  return {db:app.db,...await fixture(app)};
}
const response=(id,action='revise',seq=1)=>({id,seq,action,today:day(0),note:'確認しました。'});
const inbox='inbox?type=policy';

test('deadline inbox, staff isolation, read receipts, explicit decisions and no extension by advice',async t=>{
  const {api,request,soon,expired,article,db}=await setup(t);
  for(const url of [path,focus(soon),path+'?summary=1']) assert.equal((await request('requester',url)).status,403);
  assert.equal((await api('requester',inbox)).items.length,0);
  const report=await api('admin',path);
  assert.deepEqual([report.today,report.total,report.attention,report.expired],[day(0),3,3,1]);
  assert.equal(report.items[0].id,expired);
  assert.equal((await api('admin',focus(expired))).articles[0].id,article);
  assert.equal((await request('agent',focus(expired))).status,404);
  assert.equal((await api('agent',path)).total,1);
  const item=(await api('agent',inbox)).items[0];
  assert.equal(item.targetId,soon);
  assert.equal(item.dueAt,day(14)+'T14:59:59.999Z');
  assert.equal(item.unread,true);
  await api('agent','inbox/read',{targetType:'policy',targetId:soon,targetVersion:item.version,eventKey:item.eventKey});
  assert.equal((await api('agent',inbox)).items[0].unread,false);
  assert.equal((await request('agent',path,response(soon,'retain'))).status,409);
  assert.equal((await request('admin',path,response(soon))).status,409);
  assert.equal((await request('agent',path,task(soon))).status,403);
  const key=crypto.randomUUID();
  await api('agent',path,response(soon),'POST',key);
  assert.equal((await api('agent',path,response(soon),'POST',key)).replay,true);
  assert.equal((await request('agent',path,response(soon,'retire'))).status,409);
  assert.equal((await api('agent',inbox)).items.length,0);
  assert.equal((await api('admin',focus(soon))).history.length,2);
  assert.equal((await api('agent','policies/'+soon)).expires,day(14));
  await assert.rejects(db.prepare('DELETE FROM policy_review_events').run(),/Permanent/);
});

test('periodic check resets the review only; reassignments, concurrent answers and stale dates',async t=>{
  const {periodic,api,request,soon}=await setup(t);
  assert.equal((await api('admin',focus(periodic))).items[0].due,day(5));
  assert.equal((await request('admin',path,{...task(periodic),today:day(-1)})).status,409);
  assert.equal((await request('admin',path,task(periodic,0,'requester'))).status,409);
  await api('admin',path,task(periodic));
  const results=await Promise.all([1,2].map(()=>request('agent',path,response(periodic,'retain'))));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal((await api('admin',focus(periodic))).items[0].due,day(365));
  assert.equal((await api('admin',path+'?due=1')).items.length,2);
  await api('admin',path,task(soon,1,'platform-agent'));
  assert.equal((await request('agent',path,response(soon))).status,409);
  assert.equal((await request('agent',focus(soon))).status,404);
  assert.equal((await api('agent',inbox)).items.length,0);
});

test('group authorization is live for requests, replies and the work inbox',async t=>{
  const {db,api,request}=await setup(t);
  const id=await publishPolicy(api,{code:'TEAM',audience:'group',scope:'helpdesk',classification:'confidential'});
  const data=await api('admin',focus(id));
  assert.deepEqual(data.people.map(i=>i.id),['agent']);
  assert.equal((await request('admin',path,task(id,0,'platform-agent'))).status,409);
  await api('admin',path,task(id));
  assert.equal((await api('agent',focus(id))).items[0].assigned,1);
  await db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.equal((await request('agent',focus(id))).status,404);
  assert.equal((await request('agent',path,response(id))).status,409);
  assert.ok(!(await api('agent',inbox)).items.some(i=>i.targetId===id));
});

test('scheduled successor flags a coverage gap without prematurely ending old work; succession and withdrawal end it',async t=>{
  const {api,db,request,soon}=await setup(t);
  const next=await publishPolicy(api,{code:'IT-023',previousId:soon,effective:day(16)});
  const active=(await api('admin',focus(soon))).items[0];
  assert.equal(active.successor,day(16));
  assert.equal(active.gap,1);
  assert.equal(active.latest,next);
  assert.equal((await api('agent',focus(soon))).items[0].latest,undefined);
  await db.prepare('UPDATE policy_versions SET effective=? WHERE id=?').bind(day(0),next).run();
  assert.equal((await request('agent',path,response(soon))).status,409);
  assert.equal((await api('agent',inbox)).items.length,0);
  assert.equal((await api('admin',focus(next))).history.length,1);
  await api('admin','policies/'+next+'/decision',{outcome:'withdrawn',expected:'approved',reason:'終了'});
  assert.ok(!(await api('admin',path)).items.some(i=>i.code==='IT-023'));
});

test('review-linked knowledge expires after the inclusive last day; the old reply grant cannot silently revive',async t=>{
  const {api,open,db,change,articles,id}=await setup(t,setupReplySafety);
  await open();
  // A recent start keeps the yearly review out of the way of the expiry date.
  const current=await change({effective:day(-10),expires:day(0)});
  await repair(api,id);
  await api('admin',settings,{version:2,provider:'local',articles:[{...articles[0],version:2},articles[1]]},'PUT');
  const data=await api('admin',focus(current));
  assert.equal(data.articles[0].via,'review');
  assert.equal(data.articles[0].automatic,true);
  assert.equal(data.items[0].stage,'soon');
  assert.equal((await open()).replies.length,1);
  await db.prepare('UPDATE policy_versions SET expires=? WHERE id=?').bind(day(-1),current).run();
  assert.equal((await api('admin',settings)).candidates.find(i=>i.id===id).blocked,'expiry');
  assert.equal((await open()).reply,'policy_impact');
  assert.equal((await open({title:'PaperDesk PD405'})).replies.length,1);
  assert.equal(await db.prepare('SELECT cause FROM policy_reply_stops WHERE version=2').first('cause'),'expiry');
  await publishPolicy(api,{previousId:current,edition:'3.0'});
  assert.equal((await open()).replies.length,0);
});

test('explicit policy identifiers do not match longer codes or restricted editions',async t=>{
  const {api,article,expired}=await setup(t);
  const {article:base}=await api('admin','articles/'+article);
  const create=body=>api('admin','articles',{title:'テスト',category:base.category,body,publication:'publish',visibility:'company'});
  await create('IT-0240 IT-024-A KIT-024');
  await create('参照規程 ＩＴ－０２４');
  assert.equal((await api('admin',focus(expired))).articles.length,2);
});

test('the thirty day boundary, late periodic reviews and changing deadline notifications use JST',async t=>{
  const {api,db}=await setup(t);
  const id=await publishPolicy(api,{code:'TIMING',effective:day(-60),expires:day(31)});
  const current=async()=> (await api('admin',focus(id))).items[0];
  const notice=async()=> (await api('admin',inbox)).items.find(i=>i.targetId===id);
  assert.equal((await current()).stage,'later');
  assert.equal(await notice(),undefined);
  await db.prepare('UPDATE policy_versions SET expires=? WHERE id=?').bind(day(30),id).run();
  const due=await notice();
  assert.ok(due.unread);
  await api('admin','inbox/read',{targetType:'policy',targetId:id,targetVersion:due.version,eventKey:due.eventKey});
  assert.equal((await notice()).unread,false);
  await db.prepare('UPDATE policy_versions SET expires=? WHERE id=?').bind(day(-1),id).run();
  assert.equal((await notice()).unread,true);
  assert.equal((await notice()).overdue,true);
  const late=await publishPolicy(api,{code:'ANNUAL',effective:day(-366)});
  assert.equal((await api('admin',focus(late))).items[0].stage,'overdue');
});
test('stored external auto-reply policy does not mark a linked article automatic', async t=>{
  const {api,db,change,id}=await setup(t,setupReplySafety);
  const current=await change({expires:day(0)});
  await repair(api,id);
  const article=(await api('admin',focus(current))).articles[0];
  assert.ok(article);
  const next=(await db.prepare('SELECT max(version) v FROM assist_reply_policies').first('v'))+1;
  const insert=(v,provider)=>db.prepare(`INSERT INTO assist_reply_policies(version,provider,articles,created_at)
    VALUES (?,?,?,?)`).bind(v,provider,JSON.stringify([{id:article.id,version:article.version}]),new Date().toISOString()).run();
  await insert(next,'openai');
  assert.equal((await api('admin',focus(current))).articles[0].automatic,false);
  await insert(next+1,'local');
  assert.equal((await api('admin',focus(current))).articles[0].automatic,true);
});
