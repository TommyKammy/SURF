import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { chromeAvailable } from './chrome.mjs';
import { start } from '../local/runtime.mjs';
import { seedOCR, searchPath } from '../local/policy-ocr/assisted.mjs';
import { example, approval } from '../local/policies-fixture.mjs';
import { openCase, publishPolicy } from '../local/assist-regulations-fixture.mjs';
import { client, settled } from '../local/assist-shadow-fixture.mjs';
import { inquiry, settings, travel } from '../local/policy-reply-fixture.mjs';

const installed = existsSync(new URL('../local/policy-ocr/node_modules/pdfjs-dist/build/pdf.min.mjs',import.meta.url));
const missing = !installed ? 'Run npm run setup:policy-ocr' : !chromeAvailable && 'Set SURF_CHROME_BIN';
const linked = (id, ordinal, body) => ({...travel,body,policyLinks:[{id,ordinal}]});
const selection = (id,keyword='TravelDesk') => ({provider:'local',version:1,articles:[{id,version:1,keyword}]});
async function setup(t) {
  let external=0;
  const app=await start({outboundService:()=>{ external++; return new Response(null,{status:403}); }});
  t.after(async()=>{await app.mf.dispose();assert.equal(external,0);});
  return app;
}
async function auto(app,api,fields={}) {
  const {targetId:id}=await api('requester','tickets',{...inquiry,autoReply:'local',...fields});
  const {reply}=await settled(app.db,id);
  const path='tickets/'+id;
  return {path,reply,replies:(await api('requester',path)).replies};
}

test('a linked first edition must agree with the automatic answer even when only the KB title matches',async t=>{
  const app=await setup(t);
  const {api,request}=await client(app);
  const policy=await publishPolicy(api,{},'第十二条（貸出期間）\nモバイルルーターの貸出は最長7日間です。第三者への転貸は禁止する。');
  let legacy;
  for(const text of ['貸出は最長70日間です。','第三者への転貸は可能です。']) {
    const keyword=legacy?'Transfer':'TravelDesk';
    const {targetId:id}=await api('admin','articles',{...linked(policy,2,text),title:legacy?'Transfer FAQ':travel.title});
    const check=await api('admin',settings);
    assert.equal(check.candidates.find(a=>a.id===id).blocked,'contradiction');
    assert.equal((await request('admin',settings,selection(id,keyword),'PUT')).status,400);
    legacy ??= id;
  }
  // Restore the pre-fix setting in this temporary database to test the independent runtime guard.
  await app.db.prepare("INSERT INTO assist_reply_policies(version,provider,articles,created_at) VALUES(2,'local',?,datetime('now'))")
    .bind(JSON.stringify(selection(legacy).articles)).run();
  assert.equal((await api('admin',settings)).suspended,1);
  const held=await auto(app,api);
  assert.deepEqual(held.replies,[]);
  assert.equal(held.reply,'policy_impact');
  const view=await api('agent',held.path+'/assist');
  assert.equal(view.replyPaused,true);
  assert.equal(view.suggestion,null);
  const retry=await api('agent',held.path+'/assist',{provider:'local'});
  assert.equal(retry.suggestion.action,'escalate');
  assert.doesNotMatch(retry.suggestion.draft,/70日間/);
  assert.equal((await openCase(api,inquiry)).suggestion.action,'escalate');
});

test('real browser OCR, corrected transcript, approval, citation, staff reply and policy lifecycle', {
  timeout:150000, skip:process.env.npm_lifecycle_event==='assist:ocr-flow' ? false : missing,
}, async t=>{
  assert.ok(!missing,missing);
  const app=await setup(t);
  const {api,request,id,body,bytes,ticket}=await seedOCR(app);
  const send=(data,text=data.suggestion.draft)=>request('agent',data.path+'/replies',{
    assistId:data.suggestion.id,visibility:'public',body:text,
    articleId:data.suggestion.article?.id,articleVersion:data.suggestion.article?.version,
  });
  assert.equal((await send(ticket,ticket.suggestion.draft.replace('7日間','70日間'))).status,409);
  assert.ok((await send(ticket)).ok);
  assert.deepEqual((await api('requester',ticket.path)).replies.map(r=>r.body),[ticket.suggestion.draft]);

  const {targetId:article}=await api('admin','articles',linked(id,1,'貸出は最長7日間です。'));
  await api('admin',settings,selection(article),'PUT');
  const ok=await auto(app,api);
  assert.equal(ok.reply,'approved');
  assert.equal(ok.replies[0].body,'貸出は最長7日間です。');
  const fromArticle=await openCase(api,inquiry);
  assert.equal(fromArticle.suggestion.article.id,article);
  assert.ok(!fromArticle.suggestion.policy);
  const incident=await openCase(api,{kind:'incident',autoReply:'local'});
  assert.equal(incident.suggestion.policy.id,id);
  assert.equal(incident.suggestion.policy.quote,body);
  assert.deepEqual((await api('requester',incident.path)).replies,[]);
  assert.equal((await settled(app.db,incident.id)).reply,'insufficient_evidence');

  const unavailable=async prior=>{
    assert.deepEqual((await api('requester',searchPath)).items,[]);
    assert.equal((await request('requester','policies/'+prior.suggestion.policy.id+'/clauses/1')).status,404);
    const stale=await api('agent',prior.path+'/assist');
    assert.equal(stale.status,'stale');
    assert.equal(stale.suggestion,null);
    assert.equal((await send(prior)).status,409);
    const fresh=await openCase(api);
    assert.ok(!fresh.suggestion?.policy);
    assert.doesNotMatch(fresh.suggestion?.draft??'',/7日間|OCR-028/);
    const held=await auto(app,api);
    assert.deepEqual(held.replies,[]);
    assert.equal(held.reply,'policy_impact');
  };
  // Only the test clock boundary is simulated. Production has no expiry override.
  await app.db.prepare("UPDATE policy_versions SET effective='2000-01-01',expires='2001-01-01' WHERE id=?").bind(id).run();
  await unavailable(incident);
  assert.equal((await api('agent',fromArticle.path+'/assist')).status,'stale');
  assert.equal((await send(fromArticle)).status,409);
  const revise=async(previousId,edition,ai)=>{
    const {targetId:next}=await api('admin','policies',{...example,code:'OCR-028',title:'貸与端末運用規程',
      previousId,edition,filename:'loan.pdf',bytes,body,ai});
    await api('agent','policies/'+next+'/decision',await approval(api,next));
    return next;
  };
  const denied=await revise(id,'2.0',false);
  assert.equal((await api('requester',searchPath)).items[0].id,denied);
  assert.ok(!(await openCase(api)).suggestion?.policy);
  assert.equal((await openCase(api,inquiry)).suggestion,null);
  const active=await revise(denied,'3.0',true);
  const latest=await openCase(api);
  assert.equal(latest.suggestion.policy.id,active);
  assert.equal(latest.suggestion.policy.revision,3);
  await api('admin','policies/'+active+'/decision',{outcome:'withdrawn',expected:'approved',reason:'合成試験終了'});
  await unavailable(latest);
  assert.deepEqual((await api('requester',ticket.path)).replies.map(r=>r.body),[ticket.suggestion.draft]);
});
