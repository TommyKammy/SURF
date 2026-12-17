import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import data from '../local/workload-example.json' with {type:'json'};
import { summarize } from '../local/workload.mjs';

test('per 100 includes second line, approvals, rework and shared effort once, isolates setup and requester',()=>{
  const r=summarize(data);
  assert.equal(r.contacts,2);
  assert.equal(r.operatingMinutesPer100,250);
  assert.equal(r.includingSetupMinutesPer100,350);
  assert.equal(r.requesterMinutesPer100,100);
  assert.deepEqual(r.actions,{staff:10,requester:17});
  assert.deepEqual(r.quality,{resolved:2,observed:2,reopened:1,reopenPercent:50,noStaffResolutionPercent:50});
  assert.equal(r.provisional,false);
});

test('unanswered and handed-off contacts stay in the denominator without becoming resolutions',()=>{
  const x=structuredClone(data);
  for (const outcome of ['handedOff','unconfirmed','open']) {
    x.cases.push({...x.cases[1],number:x.cases.length+1,outcome,reopened14d:null});
  }
  const r=summarize(x);
  assert.equal(r.contacts,5);
  assert.equal(r.operatingMinutesPer100,null);
  assert.equal(r.includingSetupMinutesPer100,null);
  assert.equal(r.requesterMinutesPer100,null);
  assert.equal(r.quality.reopenPercent,null);
  assert.equal(r.assistance.autoReply,4);
  assert.equal(r.pending,3);
  assert.equal(r.provisional,true);
  assert.equal(r.quality.resolved,2);
  assert.equal(r.quality.noStaffResolutionPercent,null);
});

test('eight unconfirmed contacts cannot dilute a completed cohort of two',()=>{
  const x=structuredClone(data);
  for(let i=0;i<8;i++) x.cases.push({...x.cases[1],number:i+3,outcome:'unconfirmed',reopened14d:null,
    seconds:{...x.cases[1].seconds,requester:0}});
  const r=summarize(x);
  assert.equal(r.contacts,10);
  assert.deepEqual(r.seconds,summarize(data).seconds);
  assert.equal(r.operatingMinutesPer100,null);
  assert.equal(r.pending,8);
  assert.equal(r.awaitingFollowup,0);
  assert.equal(r.quality.observed,2);
  for(const c of x.cases.slice(2)) c.outcome='selfResolved';
  assert.equal(summarize(x).awaitingFollowup,8);
  assert.equal(summarize(x).operatingMinutesPer100,null);
  for(const c of x.cases.slice(2)) c.reopened14d=false;
  assert.equal(summarize(x).operatingMinutesPer100,50);
  assert.equal(summarize(x).provisional,false);
});

test('missing time, empty cohorts and short follow-up periods do not produce false savings',()=>{
  const x=structuredClone(data);
  assert.equal(summarize({...x,cases:[]}).operatingMinutesPer100,null);
  x.cases[1].reopened14d=null;
  assert.equal(summarize(x).awaitingFollowup,1);
  assert.equal(summarize(x).operatingMinutesPer100,null);
  assert.equal(summarize(x).includingSetupMinutesPer100,null);
  assert.equal(summarize(x).quality.reopenPercent,null);
  assert.equal(summarize(x).quality.noStaffResolutionPercent,null);
  x.cases[1].reopened14d=false;
  x.cases[0].seconds.requester=null;
  x.sharedSeconds.setup=null;
  assert.equal(summarize(x).operatingMinutesPer100,250);
  assert.equal(summarize(x).includingSetupMinutesPer100,null);
  assert.equal(summarize(x).requesterMinutesPer100,null);
  x.sharedSeconds.oversight=null;
  assert.equal(summarize(x).operatingMinutesPer100,null);
  assert.equal(summarize(x).quality.reopenPercent,null);
  x.sharedSeconds.oversight=0;
  x.cases[1].seconds.firstLine=null;
  assert.equal(summarize(x).operatingMinutesPer100,null);
  assert.ok(summarize(x).missingWorkTime);
});

test('explicit self-resolution is distinct from durable resolution with zero human work',()=>{
  for(const change of [{reopened14d:true},{actions:{staff:1,requester:2}},
    {seconds:{...data.cases[1].seconds,rework:20}}]) {
    const r=summarize({...data,cases:[{...data.cases[1],...change}]});
    assert.equal(r.outcomes.selfResolved,1);
    assert.equal(r.quality.noStaffResolutionPercent,0);
  }
});

test('reject malformed records, duplicated contacts, inconsistent outcomes and free text',()=>{
  const one=data.cases[0];
  assert.throws(()=>summarize({...data,cases:[one,one]}));
  for(const patch of [{number:0},{outcome:'open'},{outcome:'selfResolved'},{assist:'other'},
    {seconds:{...one.seconds,approval:-1}},{actions:{...one.actions,staff:0.1}},
    {seconds:{firstLine:20}},{text:'private text'}]){
    assert.throws(()=>summarize({...data,cases:[{...one,...patch}]}),e=>!e.message.includes('private text'));
  }
});

test('command line reads a local measurement sheet and outputs aggregate values only',()=>{
  const paths=['workload.mjs','workload-example.json'].map(f=>fileURLToPath(new URL('../local/'+f,import.meta.url)));
  const r=spawnSync(process.execPath,paths,{encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  const result=JSON.parse(r.stdout);
  assert.deepEqual(result,summarize(data));
  assert.ok(!('cases' in result));
});

test('review time stays in overhead and direct human handoffs do not count as auto replies',()=>{
  const x=structuredClone(data);
  x.channel='external';
  x.sharedSeconds.oversight+=60;
  const totals=summarize(x);
  assert.equal(totals.contacts,2);
  assert.equal(totals.operatingMinutesPer100,300);
  assert.throws(()=>summarize({...x,cases:[{...x.cases[0],outcome:'rejected',reopened14d:null}]}));
  for (const assist of ['dialogue','department']) {
    const c={...x.cases[0],outcome:'handedOff',assist,reopened14d:null};
    const report=summarize({...data,cases:[c]});
    assert.equal(report.outcomes.handedOff,1);
    assert.equal(report.assistance.autoReply,0);
    assert.equal(report.assistance[assist],1);
    assert.equal(report.operatingMinutesPer100,null);
    assert.throws(()=>summarize({...data,cases:[{...c,outcome:'selfResolved'}]}));
  }
});
