import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {temporary,ok,browser} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {setup,example,client,desk} from './proposal-helpers.mjs';
import {drafts,answers,scopes,policy,input,path} from './draft-helpers.mjs';

async function submitted(s) {
  const id=await s.create(),review=await s.review(id);
  const {targetId}=await ok(await s.human(id,'/submit',review,randomUUID()));
  return {id,targetId,url:'requests/'+targetId};
}

const move=(s,department)=>s.db.prepare("UPDATE users SET department=? WHERE id='requester'").bind(department).run();

test('transfer holds survive return moves, even for group readers; each release is scoped, audited and reversible',async t=>{
  const other=client('alpha','other',['request.read'],{coverage:'group'});
  const s=await drafts(t,{clients:[client('alpha','monitor',scopes),other]});
  const {id,targetId,url}=await submitted(s);
  const ordinary=(await ok(await s.call('requests',s.user,{itemId:input.itemId,revision:1,answers}))).targetId;
  const status=async (key=other.key,request=targetId)=>(await s.machine('requests/'+request,undefined,undefined,key)).status;
  const review=async ()=>(await ok(await s.call(url,s.admin))).request.readReview;
  const decide=(r,decision='approve',who=s.admin,key=randomUUID())=>
    s.call(url+'/read-review',who,{client:'monitor',revision:r.revision,decision},'POST',key);
  assert.equal(await status(),200);
  assert.equal(await status(other.key,ordinary),200);
  await move(s,'IT');
  assert.equal(await status(),404);
  assert.equal(await status(other.key,ordinary),404);
  assert.equal((await s.read(id)).requestId,undefined);
  assert.equal((await ok(await s.machine('requests?externalRef='+input.externalRef))).items.length,0);
  assert.equal((await ok(await s.call(url,s.user))).request.readReview,undefined);
  const first=await review();
  assert.equal(first.department,'IT');
  assert.equal((await decide(first,'approve',s.user)).status,403);
  assert.equal((await decide(first,'approve',s.boss)).status,403);
  await move(s,'総務');
  assert.equal((await decide(first)).status,409);
  assert.equal(await status(),404);
  const current=await review(),keys=[randomUUID(),randomUUID()];
  const race=await Promise.all(keys.map(k=>decide(current,'approve',s.admin,k)));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const retry=()=>decide(current,'approve',s.admin,keys[race.findIndex(r=>r.ok)]);
  assert.equal((await ok(await retry())).replay,true);
  assert.equal(await s.count('operations',"action='case.transfer.approve'"),1);
  assert.equal((await s.read(id)).requestId,targetId);
  assert.equal((await s.machine(url)).status,200);
  assert.equal(await status(),404);
  await ok(await decide(await review(),'revoke'));
  assert.equal((await ok(await retry())).replay,true);
  assert.equal((await s.machine(url)).status,404);
  await ok(await decide(await review()));
  await move(s,'IT');
  assert.equal((await s.machine(url)).status,404);
  assert.equal(await s.count('surf_request_read_releases'),0);
  await ok(await s.call(url+'/decision',s.boss,{version:1,decision:'approve'}));
  assert.ok((await ok(await s.call(url,s.user))).request.ticket.id);
  assert.equal((await s.read(id)).fulfillmentStatus,undefined);
});

async function portal(t,s,role,hash,steps) {
  await browser(t,async({cdp,evaluate,until})=>{
    const el=selector=>'document.querySelector('+JSON.stringify(selector)+')';
    const click=async selector=>{
      await until('!!'+el(selector));
      await evaluate(el(selector)+'.click()');
    };
    await cdp.send('Page.navigate',{url:s.origin});
    await click('[data-action=login][data-id="'+role+'"]');
    await until("location.hash==='#home' && !document.querySelector('#account').hidden");
    await evaluate('location.hash='+JSON.stringify(hash));
    await steps({evaluate,until,el,click});
  });
}

test('Chrome fixes the beneficiary on return and limits read decisions to the administrator',{skip:!chromeAvailable},async t=>{
  const s=await drafts(t);
  const {url,targetId}=await submitted(s);
  const hash='#request/'+targetId;
  await ok(await s.call(url+'/decision',s.boss,{version:1,decision:'return',reason:'device'}));
  await portal(t,s,'requester',hash,async({evaluate,until,el})=>{
    const subject=el('#catalog-resubmit [name=subject]');
    await until('!!'+subject);
    assert.equal(await evaluate(subject+'.readOnly'),true);
    assert.equal(await evaluate(subject+'.value'),answers.subject);
    assert.equal(await evaluate('!!'+el('[data-read-review]')),false);
    await evaluate(subject+".value='別の対象者';document.querySelector('#catalog-resubmit [name=device]').value='changed';document.querySelector('#catalog-resubmit').requestSubmit()");
    await until('!'+el('#catalog-resubmit'));
  });
  const {request}=await ok(await s.call(url,s.boss));
  assert.equal(request.answers.subject,answers.subject);
  assert.equal(request.answers.device,'changed');
  await ok(await s.call(url+'/decision',s.boss,{version:request.version,decision:'approve'}));
  const description=await s.db.prepare('SELECT description FROM tickets WHERE id=?').bind((await ok(await s.call(url,s.user))).request.ticket.id).first('description');
  assert.ok(description.includes(answers.subject) && !description.includes('別の対象者'));
  await move(s,'IT');
  await portal(t,s,'admin',hash,async({until,el,click})=>{
    for (const [decision,status] of [['approve',200],['revoke',404]]) {
      await until(el('[data-read-review] [name=decision]')+'?.value==="'+decision+'"');
      await click('[data-read-review] [type=checkbox]');
      await click('[data-read-review] button');
      await until(el('[data-read-review] [name=decision]')+'?.value==="'+(decision==='approve'?'revoke':'approve')+'"');
      assert.equal((await s.machine(url)).status,status);
    }
  });
});

test('old classifications are replay-only; staff must reclassify before accepting or rejecting',async t=>{
  const dir=await temporary(t),clients=[client()],key=randomUUID();
  const s=await setup(t,{dir,clients});
  const old={...example,classification:'ネットワーク',subcategory:'VPN'};
  const {id}=await ok(await s.machine('',old,key));
  const pending=await s.review(id,await s.login('agent'),{title:'updated'});
  const next=await s.propose({...example,externalRef:'second'});
  await s.close();
  const changed=await setup(t,{dir,clients,classificationTree:{PC:{端末:['申請']}}});
  const staff=await changed.login('agent');
  const send=(body,operation=key)=>changed.machine('',body,operation);
  assert.equal((await ok(await send(old))).id,id);
  assert.equal((await ok(await send(old,randomUUID()))).id,id);
  assert.equal((await send({...old,title:'other'})).status,409);
  assert.equal((await send({...old,externalRef:'new'},randomUUID())).status,400);
  assert.equal((await changed.decide(pending,staff)).status,409);
  const {reclassify}=await ok(await changed.human(id,staff));
  const review=body=>changed.human(id,staff,'review',{version:pending.version,...body});
  assert.equal((await review({})).status,409);
  assert.equal((await review({intakeVersion:reclassify.version,path:['PC','端末','unknown']})).status,400);
  const revised=await ok(await review({intakeVersion:reclassify.version,path:['PC','端末','申請']}));
  assert.equal(revised.body.title,'updated');
  assert.equal(revised.body.item,'申請');
  assert.equal(revised.version,pending.version+1);
  await ok(await changed.decide(revised,staff));
  await ok(await changed.decide(await changed.review(next,staff),staff,'reject'));
  assert.equal((await ok(await send(old))).id,id);
  assert.equal(await changed.count('surf_incident_proposals'),2);
});

test('Chrome shows the previous classification and requires an explicit new choice',{skip:!chromeAvailable},async t=>{
  const dir=await temporary(t),clients=[client()];
  const s=await setup(t,{dir,clients});
  const id=await s.propose({...example,classification:'ネットワーク',subcategory:'VPN'});
  await s.close();
  const next=await setup(t,{dir,clients,classificationTree:{PC:{端末:['申請']}}});
  await portal(t,next,'agent','#tickets',async({click,el,evaluate,until})=>{
    await click('[data-action=incident-proposals]');
    await click('[data-proposal="'+id+'"]');
    const select=el('.proposal-desk [name=path]');
    await until('!!'+select);
    assert.match(await evaluate("document.querySelector('.proposal-desk').innerText"),/VPN/);
    assert.equal(await evaluate(select+'.checkValidity()'),false);
    await evaluate(select+'.value="1"');
    await click('.proposal-desk button[type=submit]');
    await until('!!'+el('.proposal-desk [value=accept]'));
    assert.match(await evaluate("document.querySelector('.proposal-desk').innerText"),/PC › 端末 › 申請/);
    await click('.proposal-desk [value=reject]');
    await until('!'+el('.proposal-desk [value=accept]'));
    assert.equal((await ok(await next.machine('/'+id))).status,'rejected');
  });
});

test('anonymous intake failures stay bounded and independent from summary authentication',async t=>{
  const token=randomBytes(32).toString('hex');
  const s=await drafts(t,{clients:[client('alpha','monitor',[...scopes,'proposal.read'])],
    proposals:'open',reportClients:[{id:'report',company:'alpha',perMinute:15,expiresAt:Date.now()+600000,
      digest:createHash('sha256').update('alpha:'+token).digest('hex')}]});
  for (const endpoint of [desk,path,'summary']) {
    for(let i=0;i<12;i++) {
      const res=await fetch(s.origin+'/api/v1/external/'+endpoint);
      assert.equal(res.status,i<10?401:429);
      if (i>=10) assert.equal(res.headers.get('retry-after'),'60');
    }
  }
  for (const table of ['surf_proposal_access','surf_draft_access'])
    assert.equal(await s.count(table,'client_id IS NULL'),11);
  assert.equal(await s.count('access_events',"action='external' AND reason_code IN ('CLIENT_LIMIT','CLIENT_INVALID')"),11);
  assert.equal((await s.machine('summary',undefined,undefined,token)).status,200);
});

test('pausing both intakes preserves cross-kind conflicts, including operation-only collisions',async t=>{
  const persist=await temporary(t),clients=[client('alpha','monitor',[...scopes,'proposal.create','proposal.read'])];
  const s=await drafts(t,{persist,clients,proposals:'open'});
  const draftKey=randomUUID(),incidentKey=randomUUID();
  await ok(await s.machine(path,input,draftKey));
  await ok(await s.machine(desk,example,incidentKey));
  await s.close();
  const next=await drafts(t,{persist,clients,publish:false,proposals:'paused',requestDrafts:[{...policy,mode:'paused'}]});
  for(const [collection,body,key,otherKey,otherRef] of [[desk,example,incidentKey,draftKey,input.externalRef],
    [path,input,draftKey,incidentKey,example.externalRef]]) {
    const fresh={...body,externalRef:'fresh'};
    assert.equal((await next.machine(collection,body,key)).status,200);
    assert.equal((await next.machine(collection,fresh,otherKey)).status,409);
    assert.equal((await next.machine(collection,{...body,externalRef:otherRef})).status,409);
    assert.equal((await next.machine(collection,fresh)).status,503);
  }
  assert.equal(await next.count('surf_incident_proposals'),1);
  assert.equal(await next.count('surf_request_drafts'),1);
});

async function generationSite(t) {
  const {build}=await import('esbuild');
  const {fileURLToPath}=await import('node:url');
  const {join}=await import('node:path');
  const {start}=await import('../local/runtime.mjs');
  const dir=await temporary(t),workerPath=join(dir,'review.mjs');
  // Change only the disposable database at the specified point in each read.
  await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),contents:`
    import worker from './index.ts';
    export default {fetch(req,env,ctx) {
      if (!req.headers.has('x-review-switch')) return worker.fetch(req,env,ctx);
      const DB={withSession(mode) {
        const db=env.DB.withSession(mode);
        return {batch:stmts=>db.batch(stmts),prepare(sql) {
          const stmt=db.prepare(sql);
          const phase=req.headers.get('x-review-switch');
          const change=()=>db.prepare("UPDATE surf_company SET run='changed' WHERE singleton=1").run();
          if (phase==='before' && sql.startsWith('SELECT 1 FROM surf_company WHERE singleton=1 AND company=? AND run=?'))
            return {bind(...args){return {async first(column){
              const result=await stmt.bind(...args).first(column);
              if(result)await change();
              return result;
            }}}};
          if (phase==='counts' && sql.startsWith('SELECT status,count(*) AS count FROM tickets'))
            return {async all(){
              const result=await stmt.all();
              await change();
              return result;
            }};
          if (phase==='after' && sql.startsWith('INSERT INTO surf_case_admissions'))
            return {bind(...args){return {async run(){
              const result=await stmt.bind(...args).run();
              if(result.meta.changes===1)await change();
              return result;
            }}}};
          return stmt;
        }};
      }};
      return worker.fetch(req,{...env,DB},ctx);
    }};
  `},outfile:workerPath,format:'esm',bundle:true,platform:'browser',target:'es2023'});
  const c=client('alpha','monitor',[...scopes,'proposal.create','proposal.read']);
  const report=randomBytes(32).toString('hex');
  const reportClients=[{id:'report',company:'alpha',perMinute:20,expiresAt:Date.now()+600000,
    digest:createHash('sha256').update('alpha:'+report).digest('hex')}];
  const s=await start({company:{id:'alpha',mode:'demo',intake:true,caseClients:[c.config],reportClients,
    proposals:'open',requestDrafts:[policy]},modules:[{type:'ESModule',path:workerPath}],modulesRoot:dir});
  t.after(()=>s.mf.dispose());
  return {s,c,report,origin:s.url.origin};
}

test('a generation change before admission or after counting never returns a quota error or summary',async t=>{
  const {s,c,report,origin}=await generationSite(t);
  const generation=()=>s.db.prepare('SELECT run FROM surf_company').first('run');
  const run=await generation();
  for (const [collection,phase] of [['summary','before'],['summary','counts'],['requests','before'],
    [desk+'?externalRef=sample','before'],[path+'?externalRef=sample','before']]) {
    const summary=collection==='summary';
    const ledger=summary?'surf_report_reads':'surf_case_admissions';
    const count=()=>s.db.prepare('SELECT count(*) n FROM '+ledger).first('n');
    const read=inject=>fetch(origin+'/api/v1/external/'+collection,{headers:{authorization:'Bearer '+(summary?report:c.key),
      ...(inject?{'x-review-switch':phase}:{})}});
    const before=await count();
    const result=await read(true);
    assert.equal(await generation(),'changed');
    assert.equal(result.status,503);
    assert.equal(result.headers.get('retry-after'),null);
    const body=await result.json();
    assert.equal(body.code,'COMPANY_NOT_READY');
    assert.equal(body.counts,undefined);
    assert.equal(body.items,undefined);
    assert.equal(await count(),before+Number(phase==='counts'));
    await s.db.prepare('UPDATE surf_company SET run=?').bind(run).run();
    await ok(await read(false));
  }
});

test('run change just after quota admission must never produce an authoritative empty lookup',async t=>{
  const {additionalForms}=await import('../local/phase3-catalog.mjs');
  const {s,c,origin}=await generationSite(t);
  const call=(url,cookie,body)=>fetch(origin+'/api/v1/'+url,{method:'POST',headers:{origin,...(cookie?{cookie}:{}),
    'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(body)});
  const cookie=(await call('local/login',null,{persona:'admin'})).headers.get('set-cookie').split(';')[0];
  const form=additionalForms().find(f=>f.itemId===input.itemId);
  const {draft}=await ok(await call('catalog-designer',cookie,form));
  await ok(await call('catalog-designer/'+input.itemId+'/publish',cookie,{draftVersion:draft.version,expectedRevision:0}));
  const run=await s.db.prepare('SELECT run FROM surf_company').first('run');
  const results=[];
  for (const [collection,payload] of [[path,input],[desk,example]]) {
    const url=origin+'/api/v1/external/'+collection,authorization='Bearer '+c.key;
    await ok(await fetch(url,{method:'POST',headers:{authorization,'content-type':'application/json',
      'idempotency-key':randomUUID()},body:JSON.stringify(payload)}));
    const lookup=(inject=false)=>fetch(url+'?externalRef='+payload.externalRef,
      {headers:{authorization,...(inject?{'x-review-switch':'after'}:{})}});
    assert.equal((await ok(await lookup())).items.length,1);
    const res=await lookup(true);
    const body=await res.json();
    assert.equal(await s.db.prepare('SELECT run FROM surf_company').first('run'),'changed');
    await s.db.prepare('UPDATE surf_company SET run=?').bind(run).run();
    const table=collection===path?'surf_draft_access':'surf_proposal_access';
    const audit=await s.db.prepare('SELECT result FROM '+table+' WHERE correlation_id=?').bind(body.correlationId).first('result');
    results.push({collection,status:res.status,count:body.items?.length,audit});
    assert.equal((await ok(await lookup())).items.length,1);
  }
  t.diagnostic(JSON.stringify(results));
  assert.ok(results.every(r=>[409,503].includes(r.status) && r.audit==='CONFLICT'));
});

test('upgrade applies holds to transferred submissions, including earlier directory events, without blocking later requests',async t=>{
  const persist=await temporary(t);
  const c=client('alpha','monitor',scopes,{coverage:'group'});
  const s=await drafts(t,{persist,clients:[c]});
  // Reconstruct the previous local schema in this disposable database only.
  for (const sql of ['DROP TRIGGER surf_request_transfer','DROP TABLE surf_request_read_releases',
    'DROP TABLE surf_request_read_holds',"DELETE FROM local_migrations WHERE version='local-request-read-holds-v1'"])
    await s.db.prepare(sql).run();
  const {url,id}=await submitted(s);
  const ordinary=async()=>'requests/'+(await ok(await s.call('requests',s.user,{itemId:input.itemId,revision:1,answers}))).targetId;
  const before=await ordinary();
  const version=await s.db.prepare("SELECT version FROM users WHERE id='requester'").first('version');
  await ok(await s.call('users/requester',s.admin,{version,department:'IT'},'PATCH'));
  const after=await ordinary();
  await s.close();
  const next=await drafts(t,{persist,clients:[c],publish:false});
  assert.equal((await next.machine(url)).status,404);
  assert.equal((await next.read(id)).requestId,undefined);
  assert.equal((await next.machine(before)).status,404);
  assert.equal((await next.machine(after)).status,200);
  assert.equal((await next.call(url,next.user)).status,200);
  const {request}=await ok(await next.call(url,next.admin));
  const decision={revision:request.readReview.revision,client:'monitor',decision:'approve'};
  await ok(await next.call(url+'/read-review',next.admin,decision));
  await next.close();
  const reopened=await drafts(t,{persist,clients:[c],publish:false});
  assert.equal((await reopened.machine(url)).status,200);
  assert.equal((await reopened.machine(before)).status,404);
  assert.equal((await reopened.call(url+'/read-review',reopened.admin,decision)).status,409);
});

test('transfer blocks a held request for delegated and group readers, without replacing personal permission checks',async t=>{
  const owner=client('alpha','owner',['request.read'],{mode:'delegated',viewerId:'requester',coverage:'group'});
  const machine=client('alpha','monitor',scopes,{coverage:'group'});
  const s=await drafts(t,{clients:[machine,owner]});
  await s.db.prepare("UPDATE users SET manager_id=NULL WHERE id='requester'").run();
  const {url}=await submitted(s);
  assert.equal((await ok(await s.machine(url))).status,'routing');
  const pair=async()=>(await ok(await s.call('case-viewers',s.user,{client:'owner',action:'issue'}))).token;
  const read=token=>fetch(s.origin+'/api/v1/external/'+url,{headers:{authorization:'Bearer '+owner.key,'x-surf-viewer':token}});
  const old=await pair();
  assert.equal((await read(old)).status,200);
  await move(s,'IT');
  assert.equal((await read(old)).status,401);
  const fresh=await pair();
  assert.equal((await read(fresh)).status,404);
  assert.equal((await s.machine(url)).status,404);
  const {request}=await ok(await s.call(url,s.admin));
  await ok(await s.call(url+'/read-review',s.admin,{revision:request.readReview.revision,client:'owner',decision:'approve'}));
  assert.equal((await read(fresh)).status,200);
  assert.equal((await read(old)).status,401);
  assert.equal((await s.machine(url)).status,404);
  await ok(await s.call('case-viewers',s.user,{client:'owner',action:'revoke'}));
  assert.equal((await read(fresh)).status,401);
});

test('draft projections require the exact link and the current coverage after transfer',async t=>{
  const persist=await temporary(t),c=client('alpha','monitor',scopes);
  const s=await drafts(t,{persist,clients:[c]});
  const {id,url,targetId}=await submitted(s);
  await ok(await s.call(url+'/decision',s.boss,{version:1,decision:'approve'}));
  await move(s,'IT');
  const decide=async (site,decision)=>{
    const {request:{readReview}}=await ok(await site.call(url,site.admin));
    assert.equal(readReview.clients[0].approved,decision==='revoke');
    await ok(await site.call(url+'/read-review',site.admin,{client:'monitor',revision:readReview.revision,decision}));
  };
  const check=async (site,visible)=>{
    assert.equal((await site.machine(url)).status,visible?200:404);
    assert.equal((await ok(await site.machine('requests?externalRef='+input.externalRef))).items.length,Number(visible));
    const {schemaVersion,correlationId,...receipt}=await site.read(id);
    assert.equal(schemaVersion,1);
    assert.ok(correlationId);
    assert.equal(receipt.status,'submitted');
    assert.deepEqual((await ok(await site.machine(path+'?externalRef='+input.externalRef))).items,[receipt]);
    assert.equal(receipt.requestId,visible?targetId:undefined);
    assert.equal(receipt.requestStatus,visible?'approved':undefined);
    assert.equal(!!receipt.fulfillmentStatus,visible);
  };
  await check(s,false);
  await decide(s,'approve');
  await check(s,true);
  await s.close();
  c.config.grant.coverage='group';
  const next=await drafts(t,{persist,clients:[c],publish:false});
  await check(next,false);
  await decide(next,'approve');
  await check(next,true);
  await decide(next,'revoke');
  await check(next,false);
  await decide(next,'approve');
  // A group grant alone cannot substitute for this draft's own link.
  await next.db.prepare("UPDATE surf_case_links SET external_ref='different' WHERE target_id=?").bind(targetId).run();
  assert.equal((await next.machine(url)).status,200);
  assert.equal((await next.read(id)).requestId,undefined);
});

const fourLevels=[[4,4,3,2],[4,3,2,2],[3,2,2,1],[2,2,1,1]];
async function shrinkScale(t,body,options={}) {
  const dir=await temporary(t),clients=[client()],key=randomUUID();
  const s=await setup(t,{dir,clients,priorities:fourLevels});
  const {id}=await ok(await s.machine('',body,key));
  const previous=await s.review(id,await s.login('agent'));
  await s.close();
  const next=await setup(t,{dir,clients,...options});
  return {next,id,key,previous,agent:await next.login('agent')};
}

test('old levels are replay-only, including after reclassification and explicit correction',async t=>{
  const body={...example,classification:'ネットワーク',subcategory:'VPN',impact:4,urgency:4};
  const {next:s,id,key,previous,agent}=await shrinkScale(t,body,{classificationTree:{PC:{端末:['申請']}}});
  const before=await s.count('tickets');
  const {reclassify:{version:intakeVersion}}=await ok(await s.human(id,agent));
  const valid={version:1,intakeVersion,path:['PC','端末','申請']};
  const review=input=>s.human(id,agent,'review',input);
  assert.equal((await s.decide(previous,agent)).status,409);
  assert.equal((await s.machine('',{...example,externalRef:'fresh',impact:4,intakeVersion})).status,400);
  assert.equal((await ok(await s.machine('',body,key))).id,id);
  assert.equal((await ok(await s.machine('',body))).id,id);
  assert.equal((await s.machine('',{...body,title:'changed'},key)).status,409);
  assert.equal((await review({...valid,impact:3})).status,400);
  assert.equal((await review({...valid,urgency:2})).status,400);
  assert.equal((await review({version:1,rejectOnly:true,impact:2})).status,409);
  const reject=await ok(await review({version:1,rejectOnly:true}));
  assert.equal(reject.rejectOnly,true);
  assert.equal((await s.decide(reject,agent,'accept')).status,409);
  assert.equal((await ok(await s.human(id,agent))).version,1);
  const remapped=await ok(await review({...valid,impact:3,urgency:2}));
  assert.equal(remapped.version,2);
  assert.deepEqual([remapped.body.impact,remapped.body.urgency],[3,2]);
  assert.equal((await s.decide(reject,agent,'reject')).status,409);
  await ok(await s.decide(remapped,agent));
  assert.equal((await ok(await s.machine('',body,key))).id,id);
  assert.equal(await s.count('surf_incident_proposals'),1);
  assert.equal(await s.count('tickets'),before+1);
});

test('Chrome preserves valid levels, requires reselection of obsolete values and can reject without edits',{skip:!chromeAvailable},async t=>{
  const body={...example,impact:4,urgency:2};
  const {next:s,id,key}=await shrinkScale(t,body,{proposals:'paused'});
  const before=await s.count('tickets');
  await portal(t,s,'agent','#tickets',async({click,evaluate,until,el})=>{
    await click('[data-action=incident-proposals]');
    await click('[data-proposal="'+id+'"]');
    const impact=el('.proposal-desk [name=impact]'),urgency=el('.proposal-desk [name=urgency]');
    await until('!!'+impact);
    assert.equal(await evaluate(impact+'.value'),'');
    assert.equal(await evaluate(urgency+'.value'),'2');
    assert.equal(await evaluate(impact+'.checkValidity()'),false);
    assert.match(await evaluate(impact+'.closest("label").innerText'),/4/);
    await click('.proposal-desk button[type=submit]');
    assert.equal(await evaluate('!!'+el('.proposal-desk [value=accept]')),false);
    await evaluate(impact+'.value="3"');
    assert.equal(await evaluate(impact+'.checkValidity()'),true);
    await click('[data-review-rejection]');
    await until('!!'+el('.proposal-desk [value=reject]'));
    assert.equal(await evaluate('!!'+el('.proposal-desk [value=accept]')),false);
    await click('.proposal-desk [value=reject]');
    await until('!'+el('.proposal-desk [value=reject]'));
  });
  assert.equal((await ok(await s.machine('/'+id))).status,'rejected');
  assert.equal((await ok(await s.machine('',body,key))).id,id);
  assert.equal(await s.count('surf_incident_proposals','initial_hash=input_hash'),1);
  assert.equal(await s.count('tickets'),before);
});
