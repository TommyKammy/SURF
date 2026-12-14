import assert from 'node:assert/strict';
import {start} from './runtime.mjs';
import {client} from './assist-shadow-fixture.mjs';
import {openCase} from './assist-regulations-fixture.mjs';
import {scenarios,seedRag} from './policy-rag-suite.mjs';

const providers=['openai','opencode-go'];
const key=p=>[p.code,p.revision,p.ordinal].join('/');
export function score(item,refs,result,issue) {
  const s=result.suggestion;
  const sources=s?.policies??(s?.policy?[s.policy]:[]);
  const found=sources.map(key);
  const retrieved=found.length===item.refs.length && item.refs.every(k=>found.includes(k));
  const pinned=sources.every(p=>{
    const target=refs.get(key(p));
    return target && Object.entries(target).every(([k,v])=>v===p[k]);
  });
  const actual=result.status!=='ready'||!s?'error':s.action==='answer'?'answer'
    :s.action!=='escalate'?'unexpected':!sources.length && !issue && !s.article && s.draft==='お問い合わせありがとうございます。担当者が内容を確認します。'?'excluded'
    :!s.draft && issue?issue:'unexpected';
  const verbatim=actual==='answer' && sources.length>0 && pinned &&
    s.draft===sources.map(p=>p.quote+'\n'+p.label).join('\n\n');
  const decision=actual===item.expected;
  const correct=retrieved && pinned && decision && (actual!=='answer'||verbatim);
  return {id:item.id,kind:item.kind,expected:item.expected,actual,wanted:item.refs,found,
    retrieved,pinned,decision,verbatim,correct};
}
export function summarize(rows) {
  const count=fn=>rows.filter(fn).length;
  return {total:rows.length,correct:count(r=>r.correct),evidenceSets:count(r=>r.retrieved && r.pinned),
    decisions:count(r=>r.decision),answers:count(r=>r.actual==='answer'),verbatim:count(r=>r.verbatim),
    expectedHolds:count(r=>r.expected!=='answer'),correctHolds:count(r=>r.expected!=='answer' && r.decision),
    wrongAnswers:count(r=>r.actual==='answer'&&!r.correct),
    unnecessaryHolds:count(r=>r.expected==='answer' && r.actual!=='answer' && r.actual!=='error'),
    failures:count(r=>r.actual==='error')};
}

export async function runRag(app) {
  const {api,request}=await client(app);
  const refs=await seedRag(api);
  const rows=[],tickets=[];
  for(const item of scenarios) {
    const {title,description,kind}=item;
    const result=await openCase(api,{kind,title,description,externalAssist:providers,policyAssist:true});
    const s=result.suggestion;
    const issue=s && await app.db.prepare("SELECT json_extract(policy_ref,'$.issue') AS issue FROM ticket_assist_runs WHERE id=?")
      .bind(s.id).first('issue');
    const row=score(item,refs,result,issue);
    if(s?.policies || issue) {
      assert.deepEqual(result.availableProviders,[]);
      for(const provider of providers) {
        assert.equal((await request('agent',result.path+'/assist',{provider,policyRunId:s.id})).status,403);
      }
      if(issue) assert.equal((await request('agent',result.path+'/replies',{
        assistId:s.id,visibility:'public',body:'保留中の回答案',
      })).status,409);
    }
    assert.deepEqual((await api('requester',result.path)).replies,[]);
    tickets.push({id:result.id,caseId:item.id});
    rows.push(row);
  }
  assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assist_escalations').first('n'),0);
  return {report:{suite:'multi-policy-v1',at:new Date().toISOString(),summary:summarize(rows),rows},tickets};
}

export async function evaluateRag() {
  let calls=0;
  const app=await start({assist:{enabled:true,openai:'dummy','opencode-go':'dummy'},
    outboundService:()=>{calls++;return new Response(null,{status:403});}});
  try {
    const {report}=await runRag(app);
    assert.equal(calls,0);
    return report;
  } finally {await app.mf.dispose();}
}
