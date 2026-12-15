import assert from 'node:assert/strict';
import {test} from 'node:test';
import {site,ok,browser} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';

const month='2024-02', monthly='reports/monthly?month='+month;
const period='reports?from=2024-01-31T15:00:00.000Z&to=2024-02-29T14:59:59.999Z';
const start=Date.parse('2024-02-27T00:00:00.000Z');
const at=minutes=>new Date(start+minutes*60000).toISOString();

async function setup(t) {
  const s=await site(t,'alpha');
  const [admin,desk,platform,user]=await Promise.all(['admin','agent','platform-agent','requester'].map(s.login));
  const sql=(query,...args)=>s.db.prepare(query).bind(...args);
  const read=(path,actor=admin)=>s.call(path,actor).then(ok);
  const csv=async(path,actor=admin)=>{
    const response=await s.call(path,actor);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/^text\/csv/);
    assert.match(response.headers.get('cache-control'),/no-store/);
    assert.match(response.headers.get('content-disposition'),/attachment/);
    return response.text();
  };
  return {...s,sql,admin,desk,platform,user,read,csv};
}

async function examples(s) {
  const ids=[];
  const batch=[];
  const add=(category,agent,first,end,rating,comment='',created=at(0))=>{
    const id=crypto.randomUUID();
    ids.push(id);
    const group=agent==='platform-agent'?'platform':'helpdesk';
    batch.push(s.sql(`INSERT INTO tickets(id,requester_id,title,description,category,impact,urgency,status,
      group_id,assignee_id,tags,created_at,updated_at,resolved_at)
      VALUES (?,'requester',?,'集計試験',?,2,2,'open',?,?,'',?,?,NULL)`,
      id,'テスト '+id,category,group,agent,created,created),
      s.sql(`UPDATE ticket_sla SET first_response_minutes=30,resolution_minutes=120,first_response_at=?
        WHERE ticket_id=?`,first===null?null:at(first),id));
    if(end!==null) batch.push(s.sql(`UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=version+1
      WHERE id=?`,at(end),at(end),id));
    if(rating) batch.push(s.sql(`INSERT INTO ticket_surveys(ticket_id,requester_id,rating,comment,resolved_at,
      group_id,assignee_id,category,answered_at,event_id) VALUES (?,'requester',?,?,?,?,?,?,?,?)`,
      id,rating,comment,at(end),group,agent,category,rating===4?'2024-02-29T15:00:00.000Z':at(end+1),crypto.randomUUID()));
    return id;
  };
  const a=add('device','agent',20,90,5);
  batch.push(s.sql('INSERT INTO ticket_sla_pauses(ticket_id,started_at,ended_at) VALUES (?,?,?)',a,at(30),at(60)));
  add('device','agent',45,150,2,'遅延を改善');
  const c=add('account',null,null,60,null);
  batch.push(s.sql(`UPDATE tickets SET status='open',resolved_at=NULL,updated_at=?,version=version+1 WHERE id=?`,at(90),c),
    s.sql(`UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=version+1 WHERE id=?`,at(4350),at(4350),c));
  add('network','platform-agent',15,30,1,'基盤限定');
  add('other',null,null,null,null,'','2024-02-29T14:59:59.999Z');
  add('device','agent',30,120,4);
  await s.db.batch(batch);
  return ids;
}

test('SLA and CSV reconcile paused, reopened and still running tickets at the JST cutoff',async t=>{
  const s=await setup(t);
  await examples(s);
  const data=await s.read(period);
  assert.deepEqual(data.skipped,[]);
  assert.deepEqual([data.counts.total,data.counts.resolved_total,data.counts.unresolved],[6,4,2]);
  assert.deepEqual(data.mttr,{minutes:90,hours:1.5,sample:4});
  for(const target of [data.sla.first_response,data.sla.resolution]){
    assert.deepEqual([target.met,target.missed,target.breached_open,target.open,target.denominator,target.achievement_percent],
      [3,1,1,1,5,60]);
  }
  const tally=rows=>Object.fromEntries(rows.map(r=>[r.category??r.id,[r.count,r.mttr_minutes,r.resolution.denominator]]));
  assert.deepEqual(tally(data.byCategory),{device:[3,110,3],account:[1,null,1],network:[1,30,1],other:[1,null,0]});
  assert.deepEqual(tally(data.byGroup),{helpdesk:[5,110,4],platform:[1,30,1]});
  assert.deepEqual(tally(data.byAssignee),{agent:[3,110,3],'platform-agent':[1,30,1],null:[2,null,1]});
  const zero=await s.read(period+'&category=other');
  assert.equal(zero.sla.first_response.zero_denominator,true);
  assert.equal(zero.mttr.minutes,null);
  const rows=(await s.csv(period+'&format=details')).trim().split('\r\n').slice(1)
    .map(line=>line.slice(1,-1).split('","'));
  assert.equal(rows.length,6);
  assert.equal(rows.reduce((sum,row)=>sum+Number(row[11]),0),360);
  assert.equal(rows.filter(row=>row[10]==='met').length,3);
  assert.equal(rows.find(row=>row[3]==='account')[10],'overdue');
  assert.equal((await s.csv(period+'&format=details&assigneeId=agent&category=device')).trim().split('\r\n').length,4);
  assert.doesNotMatch(await s.csv(period+'&format=details',s.desk),/platform|基盤限定|テスト/);
  await s.sql("UPDATE support_groups SET name=? WHERE id='helpdesk'",' =SUM(1,2)"').run();
  const summary=await s.csv(period+'&format=csv');
  assert.ok(summary.includes("' =SUM(1,2)\"\""));
  assert.match(summary,/"全体","","","6","4","2","3","5","60","3","5","60","90","4"/);
  assert.match(summary,/"カテゴリ","other","other","1","0","1","0","0","","0","0",""/);
  assert.equal((await s.call(period+'&format=details',s.user)).status,403);
});

test('survey answer month, resolved cohort, current permissions and immutable management snapshot',async t=>{
  const s=await setup(t);
  const ids=await examples(s);
  const view=await s.read(monthly);
  assert.deepEqual(view.report.satisfaction,{responses:3,average:2.7,distribution:[1,1,0,0,1],low:2,
    resolvedTickets:4,answeredTickets:3,ratePercent:75});
  assert.deepEqual([view.report.created,view.report.resolved,view.report.backlog],[6,4,2]);
  assert.equal(view.report.previous.satisfaction.ratePercent,null);
  assert.equal((await s.read('reports/monthly?month=2024-03')).report.satisfaction.responses,1);
  assert.equal((await s.read(monthly,s.desk)).report.created,5);
  assert.equal((await s.read(monthly,s.platform)).report.created,1);
  await ok(await s.call('reports/monthly',s.admin,{month}));
  const admin=await s.read(monthly);
  assert.equal(admin.scope,'organization');
  assert.deepEqual(admin.report,view.report);
  const desk=await s.read(monthly,s.desk);
  assert.equal(desk.scope,'visible');
  assert.equal(desk.report.created,5);
  assert.deepEqual(desk.lowRatings.map(r=>r.comment),['遅延を改善']);
  assert.deepEqual(Object.keys(desk.fixed),['generatedAt']);
  assert.doesNotMatch(JSON.stringify(desk),/基盤限定|platform-agent/);
  const exported=await s.csv(monthly+'&format=csv');
  assert.match(exported,/"回答率\(%\)","","75","3","4"/);
  assert.doesNotMatch(exported,/限定|遅延|@/);
  assert.doesNotMatch(await s.csv(monthly+'&format=csv',s.desk),/organization|network/);
  await s.sql("UPDATE tickets SET group_id='platform',assignee_id=NULL,version=version+1 WHERE id=?",ids[1]).run();
  assert.deepEqual((await s.read(monthly,s.desk)).lowRatings,[]);
  assert.equal((await s.read(monthly,s.desk)).report.created,4);
  assert.equal(await s.csv(monthly+'&format=csv'),exported);
  assert.equal((await s.call(monthly+'&format=csv',s.user)).status,403);
  const current='reports/monthly?month='+view.current;
  assert.equal((await s.read(current,s.desk)).scope,'visible');
  assert.equal((await s.read(current,s.admin)).canFix,false);
  assert.equal((await s.call(current,s.user)).status,403);
  await ok(await s.call('governance/auditors',s.admin,{userId:'agent',logFrom:'2025-01-01T00:00:00.000Z'}));
  assert.equal((await s.read(period,s.desk)).counts.total,0);
  for(const url of [monthly,monthly+'&format=csv',period+'&format=csv',period+'&format=details']){
    assert.equal((await s.call(url,s.desk)).status,403);
  }
  const b=await site(t,'bravo');
  const other=await ok(await b.call(monthly,await b.login('admin')));
  assert.deepEqual([other.fixed,other.report.created,other.report.satisfaction.average],[null,0,null]);
});

async function prepareRetry(s) {
  const set=(id,active=true,version=null)=>s.call('reports/monthly/recipients/'+id,s.admin,{active,version},'PUT').then(ok);
  for(const id of ['admin','agent','platform-agent']) await set(id);
  await s.sql("UPDATE delivery_destinations SET active=0 WHERE user_id IN ('agent','platform-agent') AND channel='email'").run();
  await ok(await s.call('reports/monthly',s.admin,{month}));
  const data=await s.read(monthly);
  assert.deepEqual([data.fixed.mailed,data.fixed.skipped,data.retryable],[1,2,0]);
  await set('requester');
  await set('platform-agent',false,1);
  await set('platform-agent',true,2);
  await s.sql("UPDATE delivery_destinations SET active=1 WHERE user_id IN ('agent','platform-agent') AND channel='email'").run();
  assert.equal((await s.read(monthly)).retryable,1);
}

test('retry after missing address checks original version, address, transaction and concurrent replay',async t=>{
  const s=await setup(t);
  await prepareRetry(s);
  const retry=(key,actor=s.admin)=>s.call('reports/monthly/retry',actor,{month},'POST',key);
  assert.equal((await retry(undefined,s.desk)).status,403);
  await s.sql("UPDATE delivery_destinations SET address='agent@bravo.example.test' WHERE user_id='agent' AND channel='email'").run();
  assert.equal((await retry()).status,409);
  await s.sql("UPDATE delivery_destinations SET address='agent@example.test' WHERE user_id='agent' AND channel='email'").run();
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const results=await Promise.all(keys.map(k=>retry(k)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const sent=results.findIndex(r=>r.ok);
  assert.equal((await ok(await retry(keys[sent]))).replay,true);
  assert.equal((await retry()).status,409);
  const after=await s.read(monthly);
  assert.equal(after.retryable,0);
  assert.deepEqual(after.mailings.map(m=>m.address).sort(),['admin@alpha.example.test','agent@alpha.example.test']);
  assert.deepEqual(await s.sql(`SELECT count(DISTINCT body) AS variants,count(*) AS n FROM report_mailings
    WHERE month=?`,month).first(),{variants:1,n:2});
  assert.deepEqual(await s.sql(`SELECT count(*) AS n,sum(json_extract(detail,'$.mailed')) AS sent FROM operations
    WHERE action='report.monthly.retry'`).first(),{n:1,sent:1});
  assert.deepEqual((await s.read(monthly,s.desk)).mailings,[]);
  assert.equal((await s.call('reports/monthly',s.admin,{month})).status,409);
});

test('Chrome shows scoped period and fixed month CSV, retries only as admin and hides requester controls',
  {skip:!chromeAvailable},async t=>{
  const s=await setup(t);
  await examples(s);
  await prepareRetry(s);
  const previous=(await s.read('reports/monthly?month=2024-01')).report;
  delete previous.responseBasis;
  await s.sql(`INSERT INTO monthly_reports(month,data,mailed,skipped,automatic,generated_by,generated_at,event_id)
    VALUES ('2024-01',?,0,0,0,'admin','2024-02-01T01:00:00.000Z',?)`,JSON.stringify(previous),crypto.randomUUID()).run();
  for(const persona of ['admin','agent','requester']) await browser(t,async({cdp,evaluate,until})=>{
    const click=async selector=>{
      await until(`!!document.querySelector('${selector}')?.offsetWidth`);
      await evaluate(`document.querySelector('${selector}').click()`);
    };
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:persona==='admin'?1366:375,height:900,mobile:false,deviceScaleFactor:1});
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id='+persona+']');
    await until("location.hash==='#home' && !!document.querySelector('#main [data-action=new-ticket],.help-heading')");
    if(persona==='requester'){
      assert.equal(await evaluate(`!!document.querySelector('a[href="#reports"]')`),false);
      return;
    }
    await evaluate(`location.hash='#${period}&category=device'`);
    await until("document.querySelectorAll('#main a[download]').length===2");
    assert.equal(await evaluate("Array.from(document.querySelectorAll('#main a[download]')).every(a=>a.href.includes('category=device'))"),true);
    await evaluate(`location.hash='#reports?view=monthly&month=${month}'`);
    await until("!!document.querySelector('#monthly-month a[download]') && document.body.innerText.includes('遅延を改善')");
    assert.equal(await evaluate("document.body.innerText.includes('基盤限定')"),persona==='admin');
    assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
    if(persona==='admin'){
      await evaluate("window.confirm=()=>true");
      await click('[data-action=monthly-retry]');
      await until("!document.querySelector('[data-action=monthly-retry]') && document.body.innerText.includes('agent@alpha.example.test')");
      assert.equal((await s.read(monthly)).mailings.length,2);
      await evaluate("location.hash='#reports?view=monthly&month=2024-01'");
      await until("document.body.innerText.includes('旧方式で確定済み')");
      assert.equal(await s.sql("SELECT data FROM monthly_reports WHERE month='2024-01'").first('data'),JSON.stringify(previous));
    }else{
      assert.equal(await evaluate("document.body.innerText.includes('現在閲覧できるチケット') && !document.body.innerText.includes('@alpha.example.test')"),true);
    }
  });
});

test('rate follows the resolution being measured even with an unrelated answer in the same month',async t=>{
  const s=await setup(t);
  const [a]=await examples(s);
  await ok(await s.call('reports/monthly',s.admin,{month}));
  const frozen=await s.csv(monthly+'&format=csv');
  await s.db.batch([
    s.sql("UPDATE tickets SET status='open',resolved_at=NULL,updated_at=?,version=version+1 WHERE id=?",at(4350),a),
    s.sql("UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=version+1 WHERE id=?",at(4380),at(4380),a),
  ]);
  const march='reports/monthly?month=2024-03';
  const view=(await s.read(march)).report;
  assert.equal(view.responseBasis,'resolution');
  assert.equal(view.previous.satisfaction.ratePercent,75);
  // A different February resolution received its survey answer at midnight in March.
  assert.deepEqual(view.satisfaction,{responses:1,average:4,distribution:[0,0,0,1,0],low:0,
    resolvedTickets:2,answeredTickets:0,ratePercent:0});
  await ok(await s.call('reports/monthly',s.admin,{month:'2024-03'}));
  assert.match(await s.csv(march+'&format=csv'),/"回答率\(%\)","","0","0","2"/);
  assert.equal(await s.csv(monthly+'&format=csv'),frozen);
  await s.db.batch([
    s.sql("UPDATE tickets SET status='open',resolved_at=NULL,updated_at=?,version=version+1 WHERE id=?",'2024-04-01T01:00:00.000Z',a),
    s.sql("UPDATE tickets SET status='resolved',resolved_at=?,updated_at=?,version=version+1 WHERE id=?",
      '2024-04-01T02:00:00.000Z','2024-04-01T02:00:00.000Z',a),
  ]);
  await ok(await s.call('reports/monthly/recipients/admin',s.admin,{active:true,version:null},'PUT'));
  await ok(await s.call('reports/monthly',s.admin,{month:'2024-04'}));
  assert.match(await s.sql("SELECT body FROM report_mailings WHERE month='2024-04'").first('body'),/回答率 0%/);
});
