import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ok,temporary} from './company-helpers.mjs';
import {client,example} from './proposal-helpers.mjs';
import {drafts,itemId,path,policy,input,answers,scopes} from './draft-helpers.mjs';
import {draftPolicies} from '../local/case-client.mjs';

test('configuration and machine keys limit the item, source, fields, recipient and actions',async t=>{
  const clients=[client('alpha','monitor',['draft.create','draft.read']),client('alpha','other',scopes)];
  for(const change of [{fields:['phone']},{itemId:'pc-loan'},{mode:'auto'},{recipients:[]},
      {recipients:[...policy.recipients,...policy.recipients]},{client:'unknown'}])
    assert.throws(()=>draftPolicies(clients.map(c=>c.config),[{...policy,...change}]));
  const s=await drafts(t,{clients,requestDrafts:[{...policy,fields:['device']},{...policy,client:'other'}]});
  assert.equal((await s.machine('catalog-items/'+itemId)).status,403);
  assert.equal((await s.machine(path,input)).status,400);
  const body={...input,answers:{device:'demo'}};
  for(const change of [{recipientRef:'requester'},{itemId:'other'},{onBehalfOf:'requester'},{action:'approve'}])
    assert.ok([400,403].includes((await s.machine(path,{...body,...change})).status));
  const id=await s.create(body);
  assert.equal((await s.machine(path+'/'+id,undefined,undefined,client('beta').key)).status,401);
  assert.equal((await s.machine(path+'/'+id,undefined,undefined,clients[1].key)).status,404);
  assert.equal((await s.machine(path,body,undefined,clients[1].key)).status,409);
  assert.equal((await s.machine(path)).status,400);
  assert.equal((await s.machine(path+'/'+id+'?answers=bad')).status,400);
  const other=await s.login('agent');
  assert.equal((await s.call(path,other)).status,403);
  await s.db.prepare(`INSERT INTO users(id,issuer,subject,name,role,department)
    VALUES('second','urn:surf:local','second','別人','requester','総務')`).run();
  const second=await s.login('second');
  assert.deepEqual((await ok(await s.call(path,second))).items,[]);
  assert.equal((await s.call(path+'/'+id,second)).status,404);
  const proof=await s.review(id);
  assert.equal((await s.human(id,'/submit',proof,undefined,second)).status,404);
  const {targetId}=await ok(await s.human(id,'/submit',proof));
  assert.equal((await s.read(id)).requestId,undefined);
  for (const url of [path+'/'+id+'/submit','requests/'+targetId+'/decision','tickets/'+targetId+'/resolve']) {
    const res=await fetch(s.origin+'/api/v1/'+url,{method:'POST',headers:{authorization:'Bearer '+clients[0].key,
      origin:s.origin,'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:'{}'});
    assert.equal(res.status,403);
  }
});

test('parallel receipts, lookup and incident proposals reserve both identifiers without notifications',async t=>{
  const s=await drafts(t,{clients:[client('alpha','monitor',[...scopes,'proposal.create'])],proposals:'open'});
  const before=await Promise.all(['tickets','delivery_events','catalog_submissions'].map(name=>s.count(name)));
  const key=crypto.randomUUID();
  const results=await Promise.all([key,key,crypto.randomUUID()].map(k=>s.machine(path,input,k)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,200,201]);
  const ids=await Promise.all(results.map(r=>r.json().then(j=>j.id)));
  assert.equal(new Set(ids).size,1);
  const item=(await ok(await s.machine(path+'?externalRef='+input.externalRef))).items[0];
  assert.equal(item.id,ids[0]);
  assert.deepEqual(Object.keys(item).sort(),['id','status','updatedAt','version']);
  assert.equal((await s.machine(path,{...input,externalRef:'new'},key)).status,409);
  assert.equal((await s.machine(path,{...input,answers:{}})).status,409);
  assert.equal((await s.machine('incident-proposals',example,key)).status,409);
  assert.equal((await s.machine('incident-proposals',{...example,externalRef:input.externalRef})).status,409);
  const other=crypto.randomUUID();
  await ok(await s.machine('incident-proposals',example,other));
  assert.equal((await s.machine(path,{...input,externalRef:'new'},other)).status,409);
  assert.equal((await s.machine(path,{...input,externalRef:example.externalRef})).status,409);
  assert.deepEqual(await Promise.all(['tickets','delivery_events','catalog_submissions'].map(name=>s.count(name))),before);
  await ok(await s.human(ids[0],'/discard',{}));
  assert.equal((await s.read(ids[0])).status,'discarded');
  assert.equal(await s.count('surf_draft_payloads'),0);
  assert.equal(await s.create(),ids[0]);
  assert.equal((await s.human(ids[0],'/review',{revision:1,answers})).status,409);
});

test('a replacement publication requires explicit re-entry and rejects a withdrawn option or stale review',async t=>{
  const s=await drafts(t);
  const id=await s.create();
  const proof=await s.review(id);
  const fields=s.form.fields.map(f=>f.key==='delivery'?{...f,options:['発送','窓口']}:f);
  await s.revise({fields});
  assert.equal((await s.human(id,'/submit',proof)).status,409);
  const detail=await ok(await s.human(id));
  assert.equal(detail.revision,2);
  assert.equal(detail.original.delivery,'手渡し');
  assert.deepEqual(detail.answers,{subject:answers.subject});
  assert.deepEqual(detail.changes.map(c=>c.key),['delivery']);
  const payload={revision:2,acknowledgeRevision:true,answers};
  assert.equal((await s.human(id,'/review',payload)).status,400);
  payload.answers={...answers,delivery:'窓口'};
  assert.equal((await s.human(id,'/review',{...payload,acknowledgeRevision:false})).status,409);
  const reviewed=await s.review(id,payload);
  assert.equal(await s.count('catalog_submissions'),0);
  await ok(await s.human(id,'/submit',reviewed));
  assert.equal(await s.count('catalog_requests','catalog_revision=2'),1);
});

test('owner, revision, expiry and the exact reviewed content are checked at submission',async t=>{
  const s=await drafts(t);
  const id=await s.create(), proof=await s.review(id);
  const submit=change=>s.human(id,'/submit',{...proof,...change});
  assert.equal((await submit({reviewId:crypto.randomUUID()})).status,409);
  assert.equal((await submit({answers:{...answers,device:'changed'}})).status,409);
  assert.equal((await submit({answers:{...answers,subject:'second'}})).status,403);
  assert.equal((await submit({onBehalfOf:'requester'})).status,400);
  await s.db.prepare("UPDATE support_groups SET active=0 WHERE id='helpdesk'").run();
  assert.equal((await submit()).status,409);
  await s.db.prepare("UPDATE support_groups SET active=1 WHERE id='helpdesk'").run();
  await s.db.prepare("UPDATE users SET department='IT' WHERE id='requester'").run();
  assert.equal((await submit()).status,404);
  await s.db.prepare("UPDATE users SET department='総務' WHERE id='requester'").run();
  assert.equal((await submit()).status,404);
  const expired=await s.create({...input,externalRef:'expired'});
  const review=await s.review(expired);
  await s.db.prepare('UPDATE surf_request_drafts SET expires_at=0 WHERE id=?').bind(expired).run();
  assert.equal((await s.human(expired,'/submit',review)).status,409);
  assert.equal((await s.read(expired)).status,'expired');
  assert.deepEqual((await ok(await s.call(path,s.user))).items,[]);
  assert.equal(await s.count('catalog_submissions'),0);
});

test('failed linkage rolls back the approval, and a recovered submit competes with discard',async t=>{
  const s=await drafts(t);
  const id=await s.create(),proof=await s.review(id),key=crypto.randomUUID();
  await s.db.prepare("CREATE TRIGGER fail_link BEFORE INSERT ON surf_case_links BEGIN SELECT RAISE(ABORT,'test'); END").run();
  assert.ok((await s.human(id,'/submit',proof,key)).status>=500);
  assert.equal(await s.count('catalog_submissions'),0);
  assert.equal(await s.count('operations',"action='catalog.submit'"),0);
  assert.equal((await s.read(id)).status,'draft');
  await s.db.prepare('DROP TRIGGER fail_link').run();
  await ok(await s.human(id,'/submit',proof,key));
  const next=await s.create({...input,externalRef:'next'}),second=await s.review(next);
  const race=await Promise.all([s.human(next,'/submit',second),s.human(next,'/discard',{})]);
  assert.equal(race.filter(r=>r.ok).length,1);
  assert.equal(await s.count('catalog_submissions'),race[0].ok?2:1);
  assert.equal(await s.count('surf_draft_payloads'),0);
});

test('manager queue is linked once and pausing preserves prior submissions, reads and disposal',async t=>{
  const persist=await temporary(t),clients=[client('alpha','monitor',scopes)];
  const s=await drafts(t,{clients,persist});
  const id=await s.create(), pending=await s.create({...input,externalRef:'pending'});
  const first=await s.review(id),second=await s.review(pending);
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const key=crypto.randomUUID();
  const {targetId}=await ok(await s.human(id,'/submit',first,key));
  assert.equal((await s.read(id)).requestStatus,'routing');
  assert.equal(await s.count('surf_manager_queue'),1);
  await s.close();
  const next=await drafts(t,{clients,persist,publish:false,requestDrafts:[{...policy,mode:'paused'}]});
  assert.equal(await next.create(),id);
  assert.equal((await next.machine(path,{...input,externalRef:'stopped'})).status,503);
  assert.equal((await ok(await next.human(id,'/submit',first,key))).targetId,targetId);
  assert.equal((await next.human(pending,'/submit',second)).status,409);
  await ok(await next.human(pending,'/discard',{}));
  assert.equal((await next.read(pending)).status,'discarded');
  await ok(await next.call('requests/'+targetId+'/cancel',next.user,{version:1}));
  assert.equal((await next.read(id)).requestStatus,'cancelled');
});

test('withdrawal after preview stops publication access and submission without losing disposal',async t=>{
  const s=await drafts(t);
  const id=await s.create(),proof=await s.review(id);
  await s.db.prepare('DELETE FROM catalog_owners WHERE item_id=?').bind(itemId).run();
  await s.db.prepare('DELETE FROM catalog_items WHERE item_id=?').bind(itemId).run();
  assert.equal((await s.machine('catalog-items/'+itemId)).status,404);
  assert.equal((await s.machine(path,{...input,externalRef:'withdrawn'})).status,409);
  assert.equal((await s.human(id,'/submit',proof)).status,409);
  assert.equal(await s.count('catalog_submissions'),0);
  await ok(await s.human(id,'/discard',{}));
});

test('recovery after a lost response, restart, expired answers and a stale review',async t=>{
  const persist=await temporary(t),clients=[client('alpha','monitor',scopes)];
  const s=await drafts(t,{persist,clients});
  const id=await s.create(),other=await s.create({...input,externalRef:'other'});
  const exp=await s.create({...input,externalRef:'expired'});
  const proof=await s.review(id),stale=await s.review(other),key=crypto.randomUUID();
  const lost=await s.human(id,'/submit',proof,key);
  await lost.body.cancel();
  await s.db.prepare('UPDATE surf_request_drafts SET expires_at=0 WHERE id=?').bind(exp).run();
  await s.close();
  const next=await drafts(t,{persist,clients,publish:false});
  assert.equal(await next.count('surf_draft_payloads','draft_id=?',exp),0);
  assert.equal((await next.read(exp)).status,'expired');
  assert.equal((await next.human(other,'/submit',stale)).status,409);
  const receipt=await ok(await next.human(id,'/submit',proof,key));
  assert.equal(receipt.replay,true);
  assert.equal(receipt.targetId,(await next.read(id)).requestId);
  const fresh=await next.review(other);
  const results=await Promise.all([next.human(other,'/submit',fresh),next.human(other,'/submit',fresh)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  assert.equal(await next.count('catalog_submissions'),2);
});

test('request access is evaluated again after fulfillment and reassignment',async t=>{
  const s=await drafts(t);
  const id=await s.create();
  const {targetId}=await ok(await s.human(id,'/submit',await s.review(id)));
  await ok(await s.call('requests/'+targetId+'/decision',s.boss,{version:1,decision:'approve'}));
  const opened=await s.read(id);
  const ticket=await s.db.prepare('SELECT ticket_id FROM catalog_requests WHERE id=?').bind(targetId).first('ticket_id');
  await s.db.prepare(`UPDATE tickets SET status='resolved',version=version+1,resolved_at=strftime('%FT%H:%M:%fZ','now'),
    updated_at=strftime('%FT%H:%M:%fZ','now') WHERE id=?`).bind(ticket).run();
  const complete=await s.read(id);
  assert.equal(complete.requestStatus,'approved');
  assert.equal(complete.fulfillmentStatus,'resolved');
  assert.equal(complete.requestVersion,opened.requestVersion);
  assert.equal(complete.fulfillmentVersion,opened.fulfillmentVersion+1);
  await s.db.prepare("UPDATE tickets SET group_id='platform',assignee_id=NULL,version=version+1 WHERE id=?").bind(ticket).run();
  const moved=await s.read(id);
  assert.equal(moved.status,'submitted');
  assert.ok(!('requestId' in moved) && !('fulfillmentStatus' in moved));
});
