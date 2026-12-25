import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { seal, unseal, recover, disposition, preserveAudit, verifyAuditCopy } from '../local/company-vault.mjs';
import { applyAccessApply, exportAccessLedger, planAccessApply } from '../local/restore-access.mjs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { issueCaseClient } from '../local/case-client.mjs';
import { start } from '../local/runtime.mjs';
import { checkCompany, companyOptions } from '../local/company.mjs';
import { fixture } from '../local/assist-fixture.mjs';
import { companyEntry } from '../local/company-entry.mjs';
import { chromeAvailable, sleep } from './chrome.mjs';

import { temporary, site, ok, browser } from './company-helpers.mjs';

async function incident(s) {
  const admin = await s.login('admin');
  const requester = await s.login('requester');
  const title = s.id + 'ZephyrDesk';
  const { ticket } = await ok(await s.call('tickets',requester,{
    title, description:'Synthetic company boundary test', category:'other', impact:2, urgency:2,
  }));
  const path = 'tickets/' + ticket.id + '/attachments';
  const { attachment } = await ok(await fetch(s.origin + '/api/v1/' + path + '?filename=note.txt&visibility=public',{
    method:'POST', body:title, headers:{ origin:s.origin, cookie:admin, 'content-type':'text/plain',
      'idempotency-key':crypto.randomUUID() },
  }));
  const sign = path + '/' + attachment.id + '/download';
  const { download } = await ok(await s.call(sign,requester,null,'POST'));
  return { ...s, admin, requester, title, ticket, sign, link:download.url };
}

test('company storage pairing rejects missing, switched and unscoped mounts', async t => {
  const dir = await temporary(t);
  const a = await site(t,'alpha',{},dir);
  const b = await site(t,'bravo');
  const links = [a,b].map(({id,url})=>({id,port:Number(url.port)}));
  assert.ok(companyEntry(links).includes(a.origin+'/company/alpha'));
  assert.throws(()=>companyEntry([links[0],links[0]]),/duplicate/);
  assert.throws(()=>companyEntry([{id:'not/a/site',port:8080}]),/Invalid/);
  const entry = await fetch(a.origin+'/company/alpha',{redirect:'manual'});
  assert.equal(entry.status,303);
  assert.equal(new URL(entry.headers.get('location'),a.origin).href,a.origin+'/');
  for (const path of ['/company/bravo','/company/alpha?company=bravo']) {
    assert.equal((await fetch(a.origin+path,{redirect:'manual'})).status,404);
  }
  await assert.rejects(checkCompany(a.db,await b.mf.getR2Bucket('ATTACHMENTS'),a),/binding mismatch/);
  await a.close();
  await assert.rejects(start({persist:dir}),/binding mismatch/);
  await assert.rejects(start({persist:dir,company:{id:'bravo'}}),/binding mismatch/);
  const again = await site(t,'alpha',{},dir);
  await (await again.mf.getR2Bucket('ATTACHMENTS')).delete('surf-organization-v1');
  await again.close();
  await assert.rejects(start({persist:dir,company:{id:'alpha'}}),/binding mismatch/);
  const legacy = await temporary(t);
  const unscoped = await start({persist:legacy});
  await unscoped.mf.dispose();
  await assert.rejects(start({persist:legacy,company:{id:'alpha'}}),/binding mismatch/);
});

test('both directions isolate search, audit, signed files, AI evidence, fixed reports and delivery', async t => {
  const bundle = await build({ entryPoints:['src/assist-search.ts'], bundle:true, write:false, format:'esm' });
  const { rankedArticles } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  const a = await incident(await site(t,'alpha'));
  const b = await incident(await site(t,'bravo'));
  for (const s of [a,b]) {
    await ok(await s.call('articles',s.admin,{title:s.title,body:s.title + ' help',
      category:'IT', visibility:'company',department:'',publication:'publish'}));
  }
  for (const [s,other] of [[a,b],[b,a]]) {
    assert.equal((await s.call('me',other.admin)).status,401);
    assert.equal((await s.call('me',other.admin.replace(other.id,s.id))).status,401);
    assert.equal((await s.call('tickets/' + other.ticket.id,s.admin)).status,404);
    const detail = await ok(await s.call('tickets/' + s.ticket.id,s.requester));
    assert.equal(detail.viewer.company,s.id);
    assert.equal((await ok(await s.call('tickets?q=' + other.title,s.admin))).tickets.length,0);
    assert.equal((await ok(await s.call('tickets?q=' + s.title,s.admin))).tickets[0].id,s.ticket.id);
    const lookup = async query => (await ok(await s.call('audit?' + query,s.admin))).events;
    const entries = await lookup('q=' + s.ticket.id);
    assert.ok(entries.some(e => e.actor_id === 'requester' && e.action === 'ticket.create'));
    assert.deepEqual(await lookup('id=' + entries[0].event_id),[entries[0]]);
    assert.deepEqual(await lookup('q=' + other.ticket.id),[]);
    assert.equal(await (await fetch(s.origin+s.link,{headers:{cookie:s.requester}})).text(),s.title);
    assert.ok([403,404].includes((await fetch(s.origin+other.link,{headers:{cookie:s.requester}})).status));
    assert.ok((await rankedArticles(s.db,'requester',s.title,'assist')).some(r => r.title === s.title));
    assert.deepEqual(await rankedArticles(s.db,'requester',other.title,'assist'),[]);
    await ok(await s.call('deliveries/process',s.admin,{limit:100}));
    const messages = await s.db.prepare('SELECT target_id FROM delivery_messages WHERE target_id IN (?,?)')
      .bind(s.ticket.id,other.ticket.id).all();
    assert.ok(messages.results.length && messages.results.every(m => m.target_id === s.ticket.id));
    const fixed = await ok(await s.call('reports/monthly/scan',s.admin,{automatic:true}));
    assert.equal(fixed.fixed,true);
    const report = await ok(await s.call('reports/monthly?month=' + fixed.month,s.admin));
    assert.ok(report.fixed);
    if (s === a) assert.equal(await b.db.prepare('SELECT count(*) FROM monthly_reports').first('count(*)'),0);
  }
});

const loan = { itemId:'pc-loan', revision:1, answers:{
  model:'Windows ノート', startDate:'2027-01-12', pickup:'東京本社', reason:'承認専任の試験',
} };
test('approval-only accounts can decide their stage but cannot use agent or admin APIs', async t => {
  const s = await site(t,'alpha',{approvers:['manager','service-owner']});
  const manager = await s.login('manager');
  const owner = await s.login('service-owner');
  const { user } = await ok(await s.call('me',manager));
  assert.equal(user.approval_only,true);
  const { targetId } = await ok(await s.call('requests',await s.login('requester'),loan));
  const path = 'requests/' + targetId;
  for (const denied of ['audit','tickets','requests?mode=mine','users','reports']) {
    assert.equal((await s.call(denied,manager)).status,403);
  }
  assert.equal((await s.call('requests',manager,loan)).status,403);
  assert.equal((await s.call(path,owner)).status,404);
  const admin = await s.login('admin');
  for (const visibility of ['private','public']) {
    const file = await ok(await fetch(s.origin+'/api/v1/'+path+'/attachments?filename=test.txt&visibility='+visibility,{
      method:'POST',body:visibility,headers:{cookie:admin,origin:s.origin,'content-type':'text/plain',
        'idempotency-key':crypto.randomUUID()},
    }));
    const signed = await s.call(path+'/attachments/'+file.targetId+'/download',manager,null,'POST');
    if (visibility === 'private') assert.equal(signed.status,404);
    else {
      const {download} = await ok(signed);
      assert.equal(await (await fetch(s.origin+download.url,{headers:{cookie:manager}})).text(),'public');
    }
  }
  const files = await ok(await s.call(path+'/attachments',manager));
  assert.deepEqual(files.attachments.map(f=>f.visibility),['public']);
  assert.equal((await s.call(path+'/attachments',manager,{})).status,403);
  assert.equal((await ok(await s.call('requests?mode=approval',manager))).requests[0].id,targetId);
  const {request} = await ok(await s.call(path,manager));
  await ok(await s.call(path+'/decision',manager,{version:request.version,decision:'approve',reason:''}));
  const {events} = await ok(await s.call('audit?q=requester',admin));
  const approval = events.find(e=>e.target_id===targetId && e.action==='catalog.decision');
  assert.equal(approval.actor_id,'manager');
  assert.equal(approval.requester_id,'requester');
  assert.equal(approval.decision,'approve');
  assert.equal((await ok(await s.call('requests?mode=approval',owner))).requests[0].id,targetId);
  assert.equal((await s.call('tickets/anything',await s.login('agent'),null,'DELETE')).status,403);
  for (const active of [0,1]) await s.db.prepare("UPDATE users SET active=? WHERE id='manager'").bind(active).run();
  assert.equal((await s.call('me',manager)).status,401);
});

test('company reviewers cannot decide their own access and audit revocation affects an open session', async t => {
  const s = await site(t,'alpha');
  const admin = await s.login('admin');
  const agent = await s.login('agent');
  const auditor = await s.login('platform-agent');
  const {review} = await ok(await s.call('governance/reviews',admin,{
    title:'権限棚卸し', supervisorId:'agent', periodFrom:'2026-12-01T00:00:00.000Z', periodTo:'2026-12-31T23:59:59.999Z',
  }));
  const path = 'governance/reviews/'+review.id;
  assert.equal((await s.call(path+'/snapshot',admin,{userIds:['agent']})).status,400);
  await ok(await s.call(path+'/snapshot',admin,{userIds:['requester']}));
  const {subjects} = await ok(await s.call(path,agent));
  const decision = {subjectId:subjects[0].id,decision:'retain',reason:''};
  assert.equal((await s.call(path+'/decisions',admin,decision)).status,403);
  await ok(await s.call(path+'/decisions',agent,decision));
  await ok(await s.call('governance/auditors',admin,{userId:'platform-agent',reason:'監査の検証',
    logFrom:'2026-01-01T00:00:00.000Z', logTo:'2999-01-01T00:00:00.000Z'}));
  const data = await ok(await s.call('audit?q=governance.review',auditor));
  assert.ok(data.auditor.read_only && data.events.length);
  assert.equal((await s.call('requests',auditor,loan)).status,403);
  await ok(await s.call('governance/auditors/platform-agent/revoke',admin,{reason:'監査終了'}));
  assert.equal((await s.call('audit',auditor)).status,403);
  assert.equal((await s.call('assets/'+crypto.randomUUID()+'/unlink',agent,{})).status,403);
  await s.db.prepare("UPDATE users SET role='requester' WHERE id='agent'").run();
  assert.equal((await s.call('tickets',agent)).status,401);
});

test('locked mode and a company-scoped read-only API reject interactive, expired and excess access', async t => {
  const key = randomBytes(32).toString('hex');
  const client = { company:'alpha', digest:createHash('sha256').update('alpha:'+key).digest('hex'),
    perMinute:2, expiresAt:Date.now()+120000 };
  const s = await site(t,'alpha',{mode:'locked',reportClient:client});
  assert.equal((await s.call('local/login',null,{persona:'admin'})).status,404);
  assert.equal((await s.call('local/accounts')).status,404);
  const request = (app, token=key, method='GET', extra={}) => fetch(app.origin+'/api/v1/external/summary',{
    method, headers:{authorization:'Bearer '+token,...extra},
  });
  assert.equal((await request(s,'a'.repeat(64))).status,401);
  assert.equal((await request(s,key,'GET',{cookie:'surf_session=x'})).status,401);
  assert.equal((await request(s,key,'POST')).status,403);
  const responses = await Promise.all([1,2,3].map(() => request(s)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,200,429]);
  const data = await ok(responses.find(r=>r.ok));
  assert.equal(data.company,'alpha');
  assert.ok(data.counts.length && data.counts.every(row=>Object.keys(row).sort().join() === 'count,status'));
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_report_reads').first('n'),2);
  await assert.rejects(s.db.prepare('DELETE FROM surf_report_reads').run(),/Append-only/);
  assert.equal(await s.db.prepare("SELECT count(*) n FROM access_events WHERE reason_code='REPORT_LIMIT'").first('n'),1);
  assert.equal((await request(s)).status,429);
  assert.equal(await s.db.prepare('SELECT count(*) n FROM surf_report_reads').first('n'),2);
  await assert.rejects(start({company:{id:'bravo',reportClient:client}}),/Invalid SURF/);
  const expired = await site(t,'alpha',{reportClient:{...client,expiresAt:1}});
  assert.equal((await request(expired)).status,401);
  assert.equal((await request(await site(t,'bravo'))).status,404);
});

test('API key rollover shares quota, isolated clients can be revoked independently, and failed attempts are bounded', async t => {
  const dir = await temporary(t);
  function issue(id) {
    const key = randomBytes(32).toString('hex');
    const client = {id,company:'alpha',digest:createHash('sha256').update('alpha:'+key).digest('hex'),
      perMinute:2, expiresAt:Date.now()+600000};
    return {key,client};
  }
  const a = issue('metrics'), b = issue('compliance'), old = issue('metrics');
  const rolling = {...a.client,previous:{digest:old.client.digest,expiresAt:Date.now()+300000}};
  assert.throws(()=>companyOptions({id:'alpha',reportClients:[rolling,old.client]}),/Invalid SURF/);
  assert.throws(()=>companyOptions({id:'alpha',reportClients:[rolling,{...b.client,digest:old.client.digest}]}),/Invalid SURF/);
  const s = await site(t,'alpha',{mode:'locked',reportClients:[rolling,b.client]},dir);
  const fetchReport = (site,key) => fetch(site.origin+'/api/v1/external/summary',{headers:{authorization:'Bearer '+key}});
  assert.equal((await fetchReport(s,old.key)).status,200);
  assert.equal((await fetchReport(s,a.key)).status,200);
  const capped = await fetchReport(s,old.key);
  assert.equal(capped.status,429);
  assert.equal(capped.headers.get('retry-after'),'60');
  assert.equal((await fetchReport(s,b.key)).status,200);
  assert.deepEqual((await s.db.prepare('SELECT client_id,count(*) n FROM surf_report_reads GROUP BY client_id ORDER BY client_id').all()).results,
    [{client_id:'compliance',n:1},{client_id:'metrics',n:2}]);
  await s.close();
  const restarted = await site(t,'alpha',{mode:'locked',reportClients:[a.client]},dir);
  assert.equal((await fetchReport(restarted,old.key)).status,401);
  assert.equal((await fetchReport(restarted,b.key)).status,401);
  assert.equal((await fetchReport(restarted,a.key)).status,429);
  const other = await site(t,'bravo',{mode:'locked',reportClients:[{...b.client,company:'bravo'}]});
  assert.equal((await fetchReport(other,b.key)).status,401);
  const limited = await site(t,'alpha',{mode:'locked',reportClients:[a.client]});
  const denied = await Promise.all(Array.from({length:14},()=>fetchReport(limited,old.key)));
  assert.equal(denied.filter(r=>r.status===401).length,10);
  assert.equal(denied.filter(r=>r.status===429).length,4);
  assert.equal(await limited.db.prepare("SELECT count(*) n FROM access_events WHERE action='external'").first('n'),11);
  assert.equal((await fetchReport(limited,a.key)).status,200);
});

test('two installations with the same article ID send only their own local answer, citation and mock deliveries', async t => {
  const article=fixture.articles[0];
  const sites=await Promise.all(['alpha','bravo'].map(id=>site(t,id)));
  for (const s of sites) {
    const admin=await s.login('admin');
    const requester=await s.login('requester');
    const title=article.title+' '+s.id;
    const body=article.body+' '+s.id;
    await s.db.batch([
      s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(article.id),
      s.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
        VALUES (?,1,?,'IT',?,'company','admin',?)`).bind(article.id,title,body,new Date().toISOString()),
    ]);
    const policy='assist/auto-reply';
    const {version}=await ok(await s.call(policy,admin));
    await ok(await s.call(policy,admin,{version,provider:'local',articles:[{id:article.id,version:1,keyword:'TypeScript'}]},'PUT'));
    const {targetId}=await ok(await s.call('tickets',requester,{kind:fixture.kind,category:fixture.category,
      title:fixture.title,description:fixture.description,impact:1,urgency:1,autoReply:'local'}));
    let reply;
    for (let attempt=0;attempt<100 && !reply;attempt++) {
      await sleep(50);
      [reply]=(await ok(await s.call('tickets/'+targetId,requester))).replies;
    }
    assert.equal(reply?.body,body);
    assert.equal(reply.citation.articleId,article.id);
    assert.equal(reply.citation.title,title);
    assert.equal(reply.citation.visible,true);
    const process = await ok(await s.call('deliveries/process',admin,{limit:100}));
    assert.ok(process.notifications.delivered>0);
    const deliveries=(await s.db.prepare('SELECT address,body FROM delivery_sink').all()).results;
    assert.ok(deliveries.every(row=>row.address.includes(s.id+'.')));
    assert.ok(deliveries.some(row=>row.body.includes(s.id)));
    assert.ok(deliveries.every(row=>!row.body.includes(s.id==='alpha'?'bravo':'alpha')));
  }
});

test('a misplaced runner, a stale queue address and a misdirected monthly mailing are blocked', async t => {
  const s=await incident(await site(t,'alpha'));
  const login=await fetch(s.origin+'/api/v1/local/login',{method:'POST',headers:{origin:s.origin,
    'content-type':'application/json','x-surf-runner-company':'bravo'},body:JSON.stringify({persona:'admin'})});
  assert.equal(login.status,403);
  const bundle=await build({entryPoints:['src/delivery.ts'],bundle:true,write:false,format:'esm'});
  const {fanoutDeliveryEvents,processDeliveryMessages}=await import('data:text/javascript;base64,'+
    Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
  await fanoutDeliveryEvents(s.db);
  const address='agent@alpha.example.test';
  const row=await s.db.prepare('SELECT id FROM delivery_messages WHERE address=?').bind(address).first();
  assert.ok(row);
  const result=await processDeliveryMessages(s.db,{transport:async message=>{
    if (message.id===row.id) {
      await s.db.prepare("UPDATE delivery_destinations SET address='agent@bravo.example.test' WHERE user_id='agent' AND channel='email'").run();
    }
    return {};
  }});
  assert.ok(result.suppressed>=1);
  assert.equal(await s.db.prepare('SELECT status FROM delivery_messages WHERE id=?').bind(row.id).first('status'),'failed');
  assert.equal(await s.db.prepare('SELECT 1 FROM delivery_sink WHERE message_id=?').bind(row.id).first(),null);
  for (const id of ['agent','admin']) await ok(await s.call('reports/monthly/recipients/'+id,s.admin,{active:true,version:null},'PUT'));
  const scan=await ok(await s.call('reports/monthly/scan',s.admin,{automatic:true}));
  assert.deepEqual([scan.mailed,scan.skipped],[1,1]);
  const mail=(await s.db.prepare('SELECT address FROM report_mailings').all()).results;
  assert.deepEqual(mail,[{address:'admin@alpha.example.test'}]);
});

test('offline audit and recovery authenticate company, purpose and bytes, and restore ACL and files', async t => {
  const root = await temporary(t);
  const source = join(root,'source');
  const config = {company:'alpha',key:randomBytes(32).toString('hex')};
  const s = await incident(await site(t,'alpha',{},source));
  const {targetId} = await ok(await s.call('requests',s.requester,loan));
  const manager = await s.login('manager');
  const path = 'requests/' + targetId;
  const {request} = await ok(await s.call(path,manager));
  await ok(await s.call(path+'/decision',manager,{version:request.version,decision:'approve',reason:''}));
  await ok(await s.call('audit',s.admin));
  assert.equal((await s.call('audit',s.requester)).status,403);
  await s.close();
  const input = join(root,'backup.enc');
  const audit = join(root,'audit.enc');
  const target = join(root,'recovered');
  await seal({...config,source,kind:'audit',output:audit});
  const archive = await unseal({...config,kind:'audit',input:audit});
  assert.ok(archive.records.operations.some(row=>row.target_id === s.ticket.id));
  assert.ok(archive.records.approvals.some(row=>row.request_id === targetId && row.actor_id === 'manager'));
  assert.ok(archive.records.reads.length && archive.records.access.length);
  assert.ok(!JSON.stringify(archive).includes(s.title));
  const due = archive.createdAt + archive.policy.retention_days*86400000;
  assert.equal(disposition(archive,due-1),'retain');
  assert.equal(disposition(archive,due),'pending-policy');
  assert.equal(disposition(archive,due,true),'hold');
  assert.equal(disposition({...archive,policy:{...archive.policy,legal_status:'confirmed'}},due),'review');
  const directory=join(root,'custody');
  await mkdir(directory);
  const evidence={...config,input:audit,directory,receipt:join(root,'receipt.json'),receiptKey:randomBytes(32).toString('hex')};
  await assert.rejects(preserveAudit({...evidence,receiptKey:config.key}),/independent/);
  await assert.rejects(preserveAudit({...evidence,receipt:join(directory,'bad.json')}),/Separate/);
  const retained=await preserveAudit(evidence);
  await assert.rejects(preserveAudit(evidence),/EEXIST/);
  const saved=join(directory,retained.digest+'.enc');
  const output=join(root,'check.json');
  assert.equal((await verifyAuditCopy({...evidence,hold:true,output})).disposition,'hold');
  assert.equal(JSON.parse(await readFile(output,'utf8')).payload.digest,retained.digest);
  assert.equal((await verifyAuditCopy(evidence)).disposition,'retain');
  await assert.rejects(verifyAuditCopy({...evidence,company:'bravo'}),/Invalid audit receipt/);
  await assert.rejects(verifyAuditCopy({...evidence,receiptKey:'1'.repeat(64)}),/Invalid audit receipt/);
  await rm(saved);
  await assert.rejects(verifyAuditCopy(evidence),/ENOENT/);
  const replacement=await readFile(audit);
  replacement[28]^=1;
  await writeFile(saved,replacement);
  await assert.rejects(verifyAuditCopy(evidence),/mismatch/);
  await assert.rejects(preserveAudit(evidence),/mismatch/);
  await assert.rejects(recover({...config,input:audit,target}),/authenticate/);
  await seal({...config,source,kind:'backup',output:input});
  const ledger = join(root,'access-ledger.json');
  await exportAccessLedger({source,out:ledger,company:'alpha'});
  const bytes = await readFile(input);
  assert.equal(bytes.includes(s.title),false);
  await assert.rejects(recover({...config,company:'bravo',input,target}),/authenticate/);
  await assert.rejects(recover({...config,key:'0'.repeat(64),input,target}),/authenticate/);
  bytes[28] ^= 1;
  const invalid = join(root,'broken.enc');
  await writeFile(invalid,bytes);
  await assert.rejects(recover({...config,input:invalid,target}),/authenticate/);
  const result = await recover({...config,input,target});
  t.diagnostic(JSON.stringify({ms:result.elapsedMs,age:result.snapshotAgeAtStartMs,...result.summary}));
  assert.equal(result.summary.failed,0);
  assert.equal(result.summary.warnings,0);
  const accessPlan = await planAccessApply({data:result.data,ledger,actor:'admin',company:'alpha'});
  const accessApplied = await applyAccessApply({data:result.data,ledger,actor:'admin',company:'alpha',confirm:accessPlan.plan_sha256});
  assert.equal(accessApplied.ok,true);
  const restored = await site(t,'alpha',{},result.data);
  assert.equal((await restored.call('me',s.admin)).status,401);
  const cookie = await restored.login('requester');
  assert.equal((await restored.call('audit',cookie)).status,403);
  assert.equal((await ok(await restored.call('tickets/'+s.ticket.id,cookie))).ticket.title,s.title);
  const {download} = await ok(await restored.call(s.sign,cookie,null,'POST'));
  assert.equal(await (await fetch(restored.origin+download.url,{headers:{cookie}})).text(),s.title);
  assert.ok(!(await fetch(restored.origin+s.link,{headers:{cookie}})).ok);
});

test('Chrome confines approval navigation and filters audit rows by target ID', {skip:!chromeAvailable}, async t => {
  const s = await site(t,'alpha',{approvers:['manager']});
  const {targetId} = await ok(await s.call('requests',await s.login('requester'),loan));
  await browser(t,async ({cdp,evaluate,until})=>{
    await cdp.send('Page.navigate',{url:s.origin});
    await until(`!!document.querySelector('[data-action="login"][data-id="manager"]')`);
    await evaluate(`document.querySelector('[data-action="login"][data-id="manager"]').click()`);
    const pending = `location.hash === '#requests?mode=approval' && !!document.querySelector('[data-open="${targetId}"]')`;
    await until(pending);
    await evaluate(`document.querySelector('[data-open="${targetId}"]').click()`);
    await until("!!document.querySelector('[data-attachment-panel]')");
    assert.equal(await evaluate("document.querySelectorAll('[data-attachment-upload]').length"),0);
    assert.equal(await evaluate(`document.querySelectorAll('nav a[href="#tickets"],nav a[href="#audit"]').length`),0);
    await evaluate("location.hash='#tickets'");
    await until(pending);
    await evaluate(`fetch('/api/v1/local/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({persona:'admin'})}).then(r=>r.ok)`);
    await cdp.send('Page.reload',{});
    await until(`document.querySelector('a[href="#audit"]') !== null`);
    await evaluate("location.hash='#audit'");
    await until("!!document.querySelector('#filters input[name=q]')");
    await evaluate(`document.querySelector('#filters input[name=q]').value='${targetId}';document.querySelector('#filters').requestSubmit()`);
    await until(`location.hash.includes('q=${targetId}') && document.querySelector('.audit-list')?.innerText.includes('${targetId}')`);
    await evaluate("document.querySelector('.audit-list [data-open]').click()");
    await until("document.querySelector('#item-detail')?.innerText.includes('依頼者ID')");
  });
});

test('Chrome keeps user roles separate across ports and rechecks an open auditor session', {skip:!chromeAvailable},async t=>{
  const a=await incident(await site(t,'alpha'));
  const b=await incident(await site(t,'bravo'));
  const {review}=await ok(await a.call('governance/reviews',a.admin,{
    title:'監督者画面の試験', supervisorId:'agent', periodFrom:'2026-12-01T00:00:00.000Z', periodTo:'2026-12-31T23:59:59.999Z',
  }));
  const path='governance/reviews/'+review.id;
  await ok(await a.call(path+'/snapshot',a.admin,{userIds:['requester']}));
  await ok(await a.call('governance/auditors',a.admin,{userId:'platform-agent',reason:'監査画面の検証',
    logFrom:'2026-01-01T00:00:00.000Z', logTo:'2999-01-01T00:00:00.000Z'}));
  await browser(t,async ({cdp,evaluate,until})=>{
    const go=async site=>{
      await cdp.send('Page.navigate',{url:site.origin});
      await until(`location.origin==='${site.origin}' && document.readyState==='complete'`);
    };
    async function signIn(site,persona) {
      await go(site);
      const button=`[data-action="login"][data-id="${persona}"]`;
      await until(`!!document.querySelector('${button}')`);
      await evaluate(`document.querySelector('${button}').click()`);
      await until(`document.querySelector('#account')?.innerText.includes('${site.id}')`);
    }
    await signIn(a,'agent');
    await evaluate(`location.hash='#tickets?q=${a.title}'`);
    await until(`document.querySelector('#main').innerText.includes('${a.title}')`);
    await signIn(b,'requester');
    await until("!!document.querySelector('#main .portal-grid')");
    assert.equal(await evaluate(`!!document.querySelector('nav a[href="#governance"]')`),false);
    await evaluate(`location.hash='#ticket/${b.ticket.id}'`);
    await until(`document.querySelector('#main').innerText.includes('${b.title}')`);
    assert.equal(await evaluate(`document.body.innerText.includes('${a.title}')`),false);
    await go(a);
    await until("document.querySelector('#account')?.innerText.includes('alpha')");
    await evaluate(`location.hash='#governance?id=${review.id}'`);
    await until(`!!document.querySelector('[data-decision="retain"]')`);
    assert.equal(await evaluate("!!document.querySelector('[data-snapshot-form]')"),false);
    await evaluate(`document.querySelector('[data-decision="retain"]').click()`);
    await until("!!document.querySelector('[data-subject-row]') && !document.querySelector('[data-decision]')");
    const detail=await ok(await a.call(path,a.admin));
    assert.equal(detail.subjects[0].decision.decision,'retain');
    await evaluate(`fetch('/api/v1/local/logout',{method:'POST'}).then(r=>r.ok)`);
    await cdp.send('Page.navigate',{url:'about:blank'});
    await signIn(a,'platform-agent');
    await evaluate("location.hash='#audit'");
    await until("!!document.querySelector('#main .audit-list') && !!document.querySelector('#main [role=note]')");
    assert.equal(await evaluate(`!!document.querySelector('nav a[href="#users"]')`),false);
    await ok(await a.call('governance/auditors/platform-agent/revoke',a.admin,{reason:'監査終了'}));
    await evaluate("location.hash='#audit?q=requester'");
    await until("!document.querySelector('#main .audit-list') && !document.querySelector('#main').hasAttribute('aria-busy')");
    assert.equal(await evaluate("fetch('/api/v1/audit').then(r=>r.status)"),403);
  });
});

test('case audit data and the restored installation preserve scope without storing credentials',async t=>{
  const dir=await temporary(t), source=dir+'/source',target=dir+'/restore';
  const grant={company:'alpha',client:'desk',source:'monitor',mode:'machine',groups:['helpdesk'],
    scopes:['incident.read'],coverage:'group',enabled:true,expiresAt:Date.now()+300000};
  const settings={caseClients:[await issueCaseClient(grant,20,dir+'/demo.key')],intake:true};
  const key=await readFile(dir+'/demo.key','utf8');
  const s=await site(t,'alpha',settings,source);
  const read=(url,ref='')=>fetch(url+'/api/v1/external/incidents'+ref,{headers:{authorization:'Bearer '+key}}).then(ok);
  const user=await s.login('requester'), agent=await s.login('agent');
  const {ticket}=await ok(await s.call('tickets',user,{title:'vault-private-sample',description:'vault-private-sample',
    impact:2,urgency:2,intakeVersion:'1',topic:'network'}));
  await ok(await s.call('tickets/'+ticket.id+'/accept',agent,{}));
  const page=await read(s.origin);
  assert.equal(page.items.length,1);
  const empty=await read(s.origin,'?externalRef=sample-hidden');
  assert.equal(empty.items.length,0);
  await s.close();
  const config={company:'alpha',key:randomBytes(32).toString('hex')};
  await seal({...config,source,kind:'audit',output:dir+'/audit.enc'});
  const {records}=await unseal({...config,kind:'audit',input:dir+'/audit.enc'});
  assert.equal(records.caseAdmissions.length,2);
  assert.equal(records.caseReads.length,2);
  assert.deepEqual(records.caseReads.map(r=>r.returned).sort(),[0,1]);
  assert.ok(records.caseReads.some(r=>r.correlation_id===page.correlationId&&r.result==='OK'));
  assert.ok(!JSON.stringify(records).includes(key));
  assert.doesNotMatch(JSON.stringify(records),/sample-hidden|vault-private-sample/);
  await seal({...config,source,kind:'backup',output:dir+'/backup.enc'});
  await exportAccessLedger({source,out:dir+'/access-ledger.json',company:'alpha'});
  const {data}=await recover({...config,input:dir+'/backup.enc',target});
  const accessPlan=await planAccessApply({data,ledger:dir+'/access-ledger.json',actor:'admin',company:'alpha'});
  assert.equal((await applyAccessApply({data,ledger:dir+'/access-ledger.json',actor:'admin',company:'alpha',confirm:accessPlan.plan_sha256})).ok,true);
  const app=await site(t,'alpha',{mode:'locked'},data);
  assert.equal((await fetch(app.origin+'/api/v1/external/incidents',{headers:{authorization:'Bearer '+key}})).status,404);
  await app.close();
  const reenabled=await site(t,'alpha',{...settings,mode:'locked'},data);
  assert.deepEqual((await read(reenabled.origin)).items,page.items);
});
