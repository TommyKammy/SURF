import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { start } from './runtime.mjs';
import { client } from './assist-shadow-fixture.mjs';
import { openCase } from './assist-regulations-fixture.mjs';
import { seedRag } from './policy-rag-suite.mjs';
import { score } from './policy-rag-run.mjs';
import { development, validation } from './policy-language-cases.mjs';

export const digest=createHash('sha256').update(readFileSync(new URL('./policy-language-cases.mjs',import.meta.url))).digest('hex');
const suites={development,validation};
export function examples(split) {
  const {policies,questions}=suites[split];
  const documents=Object.entries(policies).map(([code,[title,quote]])=>[code,title,[quote]]);
  const cases=questions.map(([group,title,description,expected,codes],i)=>({
    id:(split==='development'?'D':'V')+String(i+1).padStart(2,'0'),kind:i%2?'incident':'request',
    group,title,description,expected,refs:codes.map(code=>code+'/1/1'),
  }));
  return {documents,cases};
}

export function assess(item,refs,result,issue) {
  const row=score(item,refs,result,issue);
  const s=result.suggestion;
  const validHold=s?.action==='escalate' && !s.article &&
    (s.draft==='' || row.actual==='excluded') && result.status==='ready';
  const actual=row.actual==='answer'?'answer':validHold?'hold':'error';
  const correctDecision=actual===item.expected;
  const evidence=row.retrieved && row.pinned;
  return {id:item.id,kind:item.kind,group:item.group,expected:item.expected,actual,
    wanted:row.wanted,found:row.found,issue:issue??null,evidence,verbatim:row.verbatim,correctDecision,
    correct:correctDecision && evidence && (actual!=='answer'||row.verbatim)};
}
export function summarize(rows) {
  const n=fn=>rows.filter(fn).length;
  return {total:rows.length,correct:n(r=>r.correct),decisions:n(r=>r.correctDecision),
    evidence:n(r=>r.evidence),answers:n(r=>r.actual==='answer'),verbatim:n(r=>r.verbatim),
    wrongAnswers:n(r=>r.actual==='answer'&&!r.correct),expectedHolds:n(r=>r.expected==='hold'),
    correctHolds:n(r=>r.expected==='hold'&&r.actual==='hold'),unnecessaryHolds:n(r=>r.expected==='answer'&&r.actual==='hold'),
    failures:n(r=>r.actual==='error')};
}

export async function evaluateLanguage(split,modules) {
  const {documents,cases}=examples(split);
  let calls=0;
  const app=await start({modules,assist:{enabled:true,openai:'placeholder','opencode-go':'placeholder'},
    outboundService:()=>{calls++;return new Response(null,{status:403});}});
  try {
    const {api,request}=await client(app);
    const refs=await seedRag(api,documents);
    const rows=[];
    for(const item of cases) {
      const {kind,title,description}=item;
      const t=await openCase(api,{kind,title,description,externalAssist:['openai','opencode-go'],policyAssist:true});
      const s=t.suggestion;
      const issue=s && await app.db.prepare("SELECT json_extract(policy_ref,'$.issue') AS issue FROM ticket_assist_runs WHERE id=?")
        .bind(s.id).first('issue');
      const row=assess(item,refs,t,issue);
      if(s?.policies || issue) {
        assert.deepEqual(t.availableProviders,[]);
        for(const provider of ['openai','opencode-go']) {
          assert.equal((await request('agent',t.path+'/assist',{provider,policyRunId:s.id})).status,403);
        }
        if(!s.draft) assert.equal((await request('agent',t.path+'/replies',{
          assistId:s.id,visibility:'public',body:'保留中の提案',
        })).status,409);
      }
      assert.deepEqual((await api('requester',t.path)).replies,[]);
      rows.push(row);
    }
    assert.equal(await app.db.prepare('SELECT count(*) AS n FROM assist_escalations').first('n'),0);
    assert.equal(calls,0);
    return {split,digest,documents:documents.length,summary:summarize(rows),rows};
  } finally {await app.mf.dispose();}
}
