import {test} from 'node:test';
import assert from 'node:assert/strict';
import {start} from '../local/runtime.mjs';
import {seedLinks,links,guide,ref,rule} from '../local/policy-link-fixture.mjs';
import {publishPolicy} from '../local/assist-regulations-fixture.mjs';
import {settings,inquiry} from '../local/policy-reply-fixture.mjs';
import {settled} from '../local/assist-shadow-fixture.mjs';
import {day} from '../local/policy-review-fixture.mjs';
const drafts='desk/article-drafts',issues=links+'?stale=1';
async function setup(t) {
  const app=await start({outboundService:()=>new Response(null,{status:403})});
  t.after(()=>app.mf.dispose());
  const data=await seedLinks(app,false);
  const {api}=data;
  const open=async(title=inquiry.title)=>{
    const {targetId}=await api('requester','tickets',{...inquiry,title,autoReply:'local'});
    return settled(app.db,targetId);
  };
  return {...data,db:app.db,open};
}
test('explicit clause edges update impact, prior replies and reply permissions without touching unrelated clauses',async t=>{
  const {api,request,id,other,policy,update,open}=await setup(t);
  assert.equal((await open()).reply,'approved');
  const next=await update();
  assert.deepEqual((await api('agent',issues)).items.map(i=>i.id),[id]);
  assert.equal((await api('agent','policies/impact')).items[0].id,id);
  assert.equal((await api('agent','policies/corrections')).total,1);
  const report=await api('admin','policies/reviews?focus='+next);
  assert.equal(report.articles.filter(a=>a.via==='link').length,2);
  const old=(await api('agent','articles/'+id)).article.policyLinks[0];
  assert.equal(old.id,policy);
  assert.equal(old.current,null);
  assert.equal((await api('agent','articles/'+other)).article.policyLinks[0].current.id,next);
  assert.equal((await open()).reply,'policy_impact');
  assert.equal((await open('PaperDesk PD405')).reply,'approved');
  assert.equal((await request('admin','articles/'+id,{...guide,version:1},'PATCH')).status,409);
  const {draft}=await api('agent',drafts,{articleId:id});
  const path=drafts+'/'+draft.id;
  assert.equal((await api('agent',path)).draft.policyLinks[0].current,null);
  assert.equal((await request('agent',path+'/submit',{version:1,reviewerId:'admin'})).status,409);
  await api('agent',path,{version:1,body:guide.body+'\n窓口は総務課です。',policyLinks:[ref(next)]},'PATCH');
  await api('agent',path+'/submit',{version:2,reviewerId:'admin'});
  await api('admin',path+'/review',{version:3,decision:'approve'});
  assert.equal((await api('agent',issues)).items.length,0);
  assert.equal((await api('agent','articles/'+id)).article.policyLinks[0].id,next);
  assert.equal((await api('admin','desk/articles/'+id+'/versions/1')).article.policyLinks[0].id,policy);
  assert.equal((await open()).reply==='approved',false);
  await api('admin',settings,{version:2,provider:'local',articles:[{id,version:2,keyword:'TravelDesk'}]},'PUT');
  assert.equal((await open()).reply,'approved');
});

test('selection requires eligible live clauses; the requester gets neither internal links nor picker access',async t=>{
  const {api,request,id,policy}=await setup(t);
  for(const path of [links,issues])assert.equal((await request('requester',path)).status,403);
  assert.equal((await api('requester','articles/'+id)).article.policyLinks,undefined);
  const restricted=await publishPolicy(api,{code:'SECRET',classification:'confidential',audience:'staff'});
  const future=await publishPolicy(api,{code:'FUTURE',effective:day(1)});
  const denied=await publishPolicy(api,{code:'DENIED',ai:false});
  const choices=(await api('agent',links)).items;
  assert.equal(choices.length,2);
  assert.equal((await api('agent',links+'?q='+encodeURIComponent('庶務課'))).items[0].ordinal,2);
  for(const policyLinks of [[ref(restricted)],[ref(future)],[ref(denied)],[ref(policy,77)],[ref(policy),ref(policy)],
    [{...ref(policy),code:'fake'}],null,Array(9).fill(ref(policy))]) {
    assert.equal((await request('admin','articles',{...guide,policyLinks})).status,400);
  }
  await api('admin','articles/'+id,{...guide,version:1},'PATCH');
  assert.equal((await api('agent','articles/'+id)).article.policyLinks[0].id,policy);
  await api('admin','articles/'+id,{...guide,version:2,policyLinks:[]},'PATCH');
  assert.equal((await api('agent','articles/'+id)).article.policyLinks,undefined);
});

test('a new draft may cite multiple clauses; withdrawal during review blocks publication while return remains possible',async t=>{
  const {api,request,policy}=await setup(t);
  const other=await publishPolicy(api,{code:'OTHER'});
  const {title,category,body}=guide;
  const input={title,category,body,policyLinks:[ref(policy),ref(other)]};
  const key=crypto.randomUUID();
  const {draft}=await api('agent',drafts,input,'POST',key);
  assert.equal((await api('agent',drafts,input,'POST',key)).draft.id,draft.id);
  const p=drafts+'/'+draft.id;
  await api('agent',p+'/submit',{version:1,reviewerId:'admin'});
  assert.equal((await api('admin',p)).draft.policyLinks.length,2);
  await api('admin','policies/'+other+'/decision',{outcome:'withdrawn',expected:'approved',reason:'終了'});
  assert.equal((await request('admin',p+'/review',{version:2,decision:'approve'})).status,409);
  await api('admin',p+'/review',{version:2,decision:'return',note:'再確認'});
  await api('agent',p,{version:3,policyLinks:[ref(policy)]},'PATCH');
  await api('agent',p+'/submit',{version:4,reviewerId:'admin'});
  await api('admin',p+'/review',{version:5,decision:'approve'});
  assert.equal((await api('agent','articles/'+draft.id)).article.policyLinks[0].id,policy);
});

test('an inserted clause may shift ordinals; removal, expiry, and a later unrelated edit never hide a broken link',async t=>{
  const {api,id,update,policy,open,db}=await setup(t);
  const next=await update({},'第十条（前文）\n前文です。\n'+rule);
  const live=(await api('agent','articles/'+id)).article.policyLinks[0];
  assert.deepEqual([live.id,live.ordinal,live.current.id,live.current.ordinal],[policy,2,next,3]);
  assert.equal((await open()).reply,'approved');
  const removed=await publishPolicy(api,{code:'TR-024',previousId:next},'第十条（前文）\n前文です。');
  const last=await publishPolicy(api,{code:'TR-024',previousId:removed},'第十条（前文）\n別の前文です。');
  assert.equal((await api('agent',issues)).items[0].id,id);
  assert.equal((await open()).reply,'policy_impact');
  await db.prepare('UPDATE policy_versions SET expires=? WHERE id=?').bind(day(-1),last).run();
  assert.equal((await open('PaperDesk PD405')).reply,'policy_impact');
});

test('scheduled changes wait for effect, and a nonpublic successor never leaks its text or keeps an automatic grant',async t=>{
  const {api,open,db,update,id}=await setup(t);
  const next=await update({effective:day(3),audience:'staff',classification:'confidential'},'第十二条（社外秘）\n機密の試験本文');
  assert.equal((await open()).reply,'approved');
  await db.prepare('UPDATE policy_versions SET effective=? WHERE id=?').bind(day(0),next).run();
  assert.equal((await open()).reply,'policy_impact');
  const article=(await api('agent','articles/'+id)).article;
  assert.equal(article.policyLinks[0].current,null);
  assert.equal(JSON.stringify(article).includes(next),false);
  assert.equal((await api('agent',links)).items.length,0);
});
