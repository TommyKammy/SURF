import assert from 'node:assert/strict';
import { start } from './runtime.mjs';
import { client } from './assist-shadow-fixture.mjs';
import { openCase } from './assist-regulations-fixture.mjs';
import { seedRag } from './policy-rag-suite.mjs';
import { examples,assess,summarize } from './policy-language-run.mjs';

const demo=process.argv[2]==='--demo';
let calls=0;
const app=await start({port:demo?Number(process.env.SURF_PORT??8826):0,
  outboundService:()=>{calls++; return new Response(null,{status:403});}});
let keep=false;
try {
  const {api}=await client(app);
  const {documents,cases}=examples('validation');
  const refs=await seedRag(api,documents);
  const before=[],after=[],questions=[];
  if(demo) console.log('佐藤 美咲で確認質問に答え、青木 直樹で同じチケットを開いてください。');
  for(const item of cases) {
    const {id,title,description,kind}=item;
    if(demo && !['V01','V09','V15','V18'].includes(id)) continue;
    const t=await openCase(api,{title,description,kind,policyQuestion:true});
    const q=(await api('requester',t.path)).ticket.policy_question;
    if(demo) {
      console.log(id,title,app.url.origin+'/#tickets?id='+t.id);
      continue;
    }
    const issue=await app.db.prepare("SELECT json_extract(policy_ref,'$.issue') AS issue FROM ticket_assist_runs WHERE id=?")
      .bind(t.suggestion.id).first('issue');
    const row=assess(item,refs,t,issue);
    before.push(row);
    if(!q) {after.push(row); continue;}
    questions.push(id);
    assert.ok(['V01','V09'].includes(id));
    const result=await api('requester',t.path+'/assist/policy-question',{token:q.token,answer:'confirmed'});
    assert.deepEqual(result.replies,[]);
    const follow=await api('agent',t.path+'/assist');
    after.push(assess(item,refs,follow,null));
    console.log(id,q.topic,'→',follow.suggestion.policy.label);
  }
  assert.equal(calls,0);
  if(!demo) {
    console.log('初回',summarize(before),'肯定を模擬した後',summarize(after));
    assert.deepEqual(questions,['V01','V09']);
    assert.deepEqual(after.filter(r=>!r.correct),[]);
  }
  keep=demo;
} finally {
  if(!keep) await app.mf.dispose();
}
