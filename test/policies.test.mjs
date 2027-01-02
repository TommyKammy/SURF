import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fold, splitClauses } from '../src/policy-clauses.ts';
import { start, backfillPolicyClauses } from '../local/runtime.mjs';
import { snapshotPersistence } from '../local/backup-snapshot.mjs';
import { client } from '../local/assist-shadow-fixture.mjs';
import { approval, example, seedPolicies } from '../local/policies-fixture.mjs';

async function setup(t) {
  const sent=[];
  const app=await start({outboundService:req=>{sent.push(req.url);return new Response(null,{status:403});}});
  t.after(async()=>{await app.mf.dispose();assert.deepEqual(sent,[]);});
  const {api,request}=await client(app);
  const bucket=await app.mf.getR2Bucket('ATTACHMENTS');
  const create=async fields=>(await api('admin','policies',{...example,...fields})).targetId;
  const approve=async id=>api('agent','policies/'+id+'/decision',await approval(api,id));
  return {app,api,request,bucket,create,approve,db:app.db};
}

test('policy submission is private, idempotent and bound to a named second reviewer and both hashes',async t=>{
  const {api,request,bucket,db}=await setup(t);
  const key=crypto.randomUUID();
  assert.equal((await request('agent','policies',example)).status,403);
  assert.equal((await request('admin','policies',{...example,reviewer:'admin'})).status,403);
  const {targetId:id}=await api('admin','policies',example,'POST',key);
  const path='policies/'+id;
  assert.equal((await api('admin','policies',example,'POST',key)).replay,true);
  assert.equal((await request('admin','policies',{...example,edition:'changed'},'POST',key)).status,409);
  assert.equal((await request('admin','policies',example)).status,409);
  assert.equal((await bucket.list()).objects.length,1);
  assert.equal((await request('admin','policies',{
    ...example,code:'NO-PREVIOUS',previousId:crypto.randomUUID(),
  })).status,409);
  assert.equal((await bucket.list()).objects.length,1);
  assert.deepEqual((await api('requester','policies?view=manage')).items,[]);
  assert.equal((await request('requester',path)).status,404);
  assert.equal((await request('requester',path+'/original')).status,404);
  const {source,body}=await api('agent',path);
  assert.deepEqual([source.ai,source.external,source.reply],[0,0,0]);
  const orig=await request('agent',path+'/original');
  assert.match(orig.headers.get('content-disposition'),/^attachment/);
  assert.equal(await orig.text(),body);
  const decision=await approval(api,id);
  assert.equal((await request('admin',path+'/decision',decision)).status,404);
  assert.equal((await request('agent',path+'/decision',{...decision,sha256:'0'.repeat(64)})).status,409);
  const results=await Promise.all([request('agent',path+'/decision',decision),request('agent',path+'/decision',decision)]);
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal((await api('requester',path)).body,body);
  assert.equal((await api('requester',path)).source,null);
  assert.equal((await request('agent',path+'/original')).status,404);
  assert.equal((await api('agent','policies?view=review')).items.length,0);
  const logs=await db.prepare("SELECT action,detail FROM operations WHERE action LIKE 'policy.%' ORDER BY action").all();
  assert.deepEqual(logs.results.map(row=>row.action),['policy.approved','policy.original.download','policy.submit']);
  assert.doesNotMatch(JSON.stringify(logs),/IT セキュリティ標準書|貸与端末/);
  assert.doesNotMatch(JSON.stringify(await api('agent','articles?q=IT-001')),/IT セキュリティ標準書/);
});

test('pending and scheduled editions keep the current policy, expiry and withdrawal never resurrect older versions',async t=>{
  const {api,request,app,create,approve,db}=await setup(t);
  const {id,pending}=await seedPolicies(app);
  const visible=async()=> (await api('requester','policies')).items.map(i=>i.id);
  assert.deepEqual(await visible(),[id]);
  await api('agent','policies/'+pending+'/decision',{outcome:'returned',reason:'条番号を確認'});
  assert.equal((await request('agent','policies/'+pending)).status,404);
  assert.equal((await api('admin','policies/'+pending)).reason,'条番号を確認');
  const scheduled=await create({previousId:pending,effective:'2099-01-01'});
  await approve(scheduled);
  assert.deepEqual(await visible(),[id]);
  assert.equal((await api('admin','policies/'+scheduled)).status,'scheduled');
  assert.equal((await request('admin','policies',{...example,previousId:pending})).status,409);
  const next=await create({previousId:scheduled,ai:true,external:true,reply:true});
  await approve(next);
  assert.equal((await api('admin','policies/'+scheduled)).status,'superseded');
  assert.deepEqual(await visible(),[next]);
  assert.equal((await request('requester','policies/'+id)).status,404);
  // Move the dates in this isolated fixture to simulate crossing midnight.
  await db.prepare("UPDATE policy_versions SET effective='2000-01-01',expires='2001-01-01' WHERE id=?").bind(next).run();
  assert.deepEqual(await visible(),[]);
  const pending2=await create({previousId:next});
  await approve(pending2);
  assert.deepEqual(await visible(),[pending2]);
  const withdrawal={outcome:'withdrawn',reason:'統合のため',expected:'pending'};
  assert.equal((await request('admin','policies/'+pending2+'/decision',withdrawal)).status,409);
  await api('admin','policies/'+pending2+'/decision',{...withdrawal,expected:'approved'});
  assert.deepEqual(await visible(),[]);
  assert.equal((await request('admin','policies',{...example,previousId:pending2})).status,409);
});

test('scope is checked on direct reads, after a revision, membership loss and cancellation',async t=>{
  const {api,request,db,create,approve}=await setup(t);
  const old=await create({audience:'department',scope:'dept-general'});
  await approve(old);
  assert.equal((await request('agent','policies/'+old)).status,404);
  assert.equal((await request('requester','policies/'+old)).status,200);
  const id=await create({audience:'group',scope:'helpdesk',classification:'confidential',previousId:old});
  await approve(id);
  assert.equal((await request('requester','policies/'+old)).status,404);
  assert.equal((await request('requester','policies/'+id)).status,404);
  assert.equal((await request('agent','policies/'+id)).status,200);
  await db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.equal((await request('agent','policies/'+id)).status,404);
  const next=await create({previousId:id,reviewer:'platform-agent'});
  assert.equal((await request('agent','policies/'+next)).status,404);
  await api('admin','policies/'+next+'/decision',{outcome:'cancelled',reason:'再提出'});
  assert.equal((await api('admin','policies/'+next)).status,'cancelled');
});

test('malformed and inconsistent inputs fail closed, binary sources need text, backup detects corruption',async t=>{
  const {api,request,bucket,db,create}=await setup(t);
  for (const fields of [{effective:'2026-02-29'},{expires:'2001-01-01'},{external:true},{ai:true,reply:true,audience:'staff'},
    {classification:'confidential'},{classification:'confidential',audience:'staff',ai:true,external:true},
    {body:'override'},{filename:'a.pdf'},{filename:'test.docx',body:'text'},{filename:'bad.html'},{bytes:'/w=='}]) {
    assert.equal((await request('admin','policies',{...example,...fields})).status,400,JSON.stringify(fields));
  }
  const id=await create({filename:'a.pdf',bytes:Buffer.from('%PDF-1.7\n%%EOF').toString('base64'),body:'第1条 総則'});
  const decision=await approval(api,id);
  const snapshot=async()=>(await snapshotPersistence(db,bucket)).attachments;
  const healthy=await snapshot();
  assert.ok(healthy.ok);
  assert.deepEqual(healthy.extra_objects,[]);
  await bucket.put('policies/'+id,'tampered');
  assert.equal((await request('agent','policies/'+id+'/decision',decision)).status,409);
  assert.equal((await request('admin','policies/'+id+'/original')).status,409);
  assert.equal((await snapshot()).ok,false);
  await bucket.delete('policies/'+id);
  assert.equal((await snapshot()).missing_objects[0].id,id);
  assert.equal((await api('admin','policies/'+id)).status,'pending');
});

test('auditor assignment revokes pending review access and excludes the reviewer from new submissions',async t=>{
  const {api,request,create}=await setup(t);
  const id=await create({});
  const decision=await approval(api,id);
  await api('admin','governance/auditors',{userId:'agent',reason:'規程承認者の権限変更試験',
    logFrom:'2026-01-01T00:00:00.000Z',logTo:'2999-01-01T00:00:00.000Z'});
  for (const path of ['policies','policies/'+id,'policies/'+id+'/original']) {
    assert.equal((await request('agent',path)).status,403);
  }
  assert.equal((await request('agent','policies/'+id+'/decision',decision)).status,403);
  assert.ok(!(await api('admin','policies/options')).reviewers.some(u=>u.id==='agent'));
  assert.equal((await request('admin','policies',{...example,code:'OTHER'})).status,409);
  assert.equal((await api('admin','policies/'+id)).status,'pending');
});

const bytes=text=>Buffer.from(text).toString('base64');
const search=q=>'policies/search?q='+encodeURIComponent(q);
const policyText='第１章　端末管理\r\n第一節　社外利用\r\n（貸出）\r\n第一条　貸与品の一覧です。\r\n\r\n'
  +'## 第十二条の二（紛失）\r\nスマートフォンを紛失した場合は窓口へ。\r\n\r\n第1条に基づき確認。\r\n'
  +'第二章　認証\n第１３条　多要素認証\n確認してください。';

test('policy boundaries retain hierarchy, captions, sub-articles, original offsets and fallback paragraphs',()=>{
  const parts=splitClauses(policyText);
  assert.equal(parts.length,3);
  assert.equal(parts[0].heading,'（貸出）');
  assert.equal(policyText.slice(parts[0].start,parts[0].end),'（貸出）\r\n第一条　貸与品の一覧です。');
  assert.equal(parts[1].chapter,'第１章　端末管理');
  assert.equal(parts[1].section,'第一節　社外利用');
  assert.equal(parts[1].article,'第十二条の二');
  assert.equal(fold(parts[1].article),'第12条の2');
  assert.equal(fold('第 百二十三 条の４の五 ＭＦＡ'),'第123条の4の5 mfa');
  assert.ok(policyText.slice(parts[1].start,parts[1].end).endsWith('第1条に基づき確認。'));
  assert.equal(parts[2].section,'');
  const plain='📝 A\r\nB\r\n\r\nC\n\n## その他\n追加';
  assert.deepEqual(splitClauses(plain).map(p=>plain.slice(p.start,p.end)),['📝 A\r\nB','C','## その他\n追加']);
});

test('clause search combines terms in one clause, returns verifiable citations and excludes non-current versions even for managers',async t=>{
  const {api,request,create,approve,db}=await setup(t);
  const id=await create({title:'ＳＵＲＦ機器規程',bytes:bytes(policyText)});
  const path='policies/'+id+'/clauses/2';
  for(const who of ['admin','agent','requester']){
    assert.deepEqual((await api(who,search('紛失'))).items,[]);
    assert.equal((await request(who,path)).status,404);
  }
  assert.equal((await db.prepare('SELECT count(*) n FROM policy_clauses').first()).n,0);
  await approve(id);
  const expected=[['なくした スマホ',2],['第１章　第一節 貸与品',1],['第１２条の２',2],['ＭＦＡ',3],['it-001 認証',3],
    ['surf機器規程 スマホ',2],['社外利用 認証',null],['貸与品 紛失',null],['%_',null],['無関係',null]];
  for (const [q,n] of expected) {
    const {items}=await api('requester',search(q));
    assert.deepEqual(items.map(i=>i.clause.ordinal),n?[n]:[],q);
  }
  const {items:[item]}=await api('requester',search('なくした スマホ'));
  assert.deepEqual(item.synonyms,['紛失','スマートフォン']);
  assert.deepEqual([item.id,item.code,item.edition,item.revision],[id,example.code,'1.0',1]);
  assert.equal(item.body,undefined);
  const detail=await api('requester',path);
  assert.equal(detail.body_sha256,item.body_sha256);
  assert.deepEqual(detail.clause,item.clause);
  assert.equal(detail.body.slice(item.clause.start,item.clause.end),item.excerpt);
  assert.equal((await request('requester','policies/'+id+'/clauses/99')).status,404);
  for (const q of ['','a b c d e f g','x'.repeat(81)]) assert.equal((await request('agent',search(q))).status,400);
  const future=await create({previousId:id,edition:'2',effective:'2099-02-01',bytes:bytes('予定版')});
  await approve(future);
  assert.equal((await api('admin',search('予定版'))).items.length,0);
  assert.equal((await api('requester',search('紛失'))).items.length,1);
  const next=await create({previousId:future,audience:'staff',bytes:bytes('新しい手順')});
  await approve(next);
  assert.equal((await request('admin',path)).status,404);
  assert.equal((await api('requester',search('紛失'))).items.length,0);
  assert.equal((await api('requester',search('手順'))).items.length,0);
  assert.equal((await api('agent',search('手順'))).items.length,1);
  await api('admin','policies/'+next+'/decision',{outcome:'withdrawn',expected:'approved',reason:'試験終了'});
  assert.equal((await api('agent',search('手順'))).items.length,0);
  assert.equal((await request('admin','policies/'+next+'/clauses/1')).status,404);
});

test('search and source recheck membership and expiry, fail closed on a changed transcript',async t=>{
  const {api,request,create,approve,db}=await setup(t);
  const id=await create({audience:'group',scope:'helpdesk',classification:'confidential'});
  await approve(id);
  const path='policies/'+id+'/clauses/2';
  const visible=async who=>(await api(who,search('紛失'))).items.length;
  assert.equal(await visible('agent'),1);
  assert.equal(await visible('requester'),0);
  assert.equal(await visible('admin'),0);
  assert.equal((await request('admin',path)).status,404);
  await db.prepare("DELETE FROM memberships WHERE user_id='agent' AND group_id='helpdesk'").run();
  assert.equal(await visible('agent'),0);
  assert.equal((await request('agent',path)).status,404);
  const other=await create({code:'OTHER'});
  await approve(other);
  await db.prepare("UPDATE policy_versions SET body='偽の本文' WHERE id=?").bind(other).run();
  assert.equal((await request('requester',search('紛失'))).status,409);
  assert.equal((await request('requester','policies/'+other+'/clauses/2')).status,409);
  await db.prepare("UPDATE policy_versions SET effective='2000-01-01',expires='2001-01-01' WHERE id=?").bind(other).run();
  assert.equal(await visible('requester'),0);
});

test('Phase 15 backfill is restartable, respects pending reviews, and preserves deterministic search pagination',async t=>{
  const {api,create,approve,db}=await setup(t);
  const id=await create({bytes:bytes(Array.from({length:13},(_,i)=>'第'+(i+1)+'条　'+(i===12?'スマホ':'スマートフォン')).join('\n'))});
  await approve(id);
  await create({previousId:id});
  await db.prepare('DELETE FROM policy_clauses').run();
  await backfillPolicyClauses(db);
  await backfillPolicyClauses(db);
  assert.equal((await db.prepare('SELECT count(*) n FROM policy_clauses').first()).n,13);
  const a=await api('requester',search('スマホ'));
  const b=await api('requester',search('スマホ')+'&page=2');
  assert.equal(a.more,true);
  assert.equal(b.more,false);
  assert.deepEqual([...a.items,...b.items].map(i=>i.clause.ordinal),[13,1,2,3,4,5,6,7,8,9,10,11,12]);
});
