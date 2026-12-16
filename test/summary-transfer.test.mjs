import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { site, temporary, ok } from './company-helpers.mjs';
import { pair, freePort, config } from './summary-transfer-helpers.mjs';
import { receive, send, settings, status } from '../local/summary-transfer.mjs';
import { issueClient } from '../local/company-client.mjs';

async function listen(t,p) {
  const server = receive(p.receiveDir,()=>{});
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await once(server,'listening');
}
const bind = (p,s) => config(p.sendDir,{surfPort:Number(s.url.port)});
const key = p => readFileSync(p.sendDir+'/report.key','utf8');
const local = (s,p) => fetch(s.origin+'/api/v1/external/summary',{headers:{authorization:'Bearer '+key(p)}}).then(ok);
// Move only the isolated fixture's admission windows between independent cases.
function advance(...dirs) {
  for (const dir of dirs) {
    const db = new DatabaseSync(dir+'/history.sqlite');
    db.exec('UPDATE attempts SET next=0,started=started-60000,observed=observed-60000');
    db.close();
  }
}

test('two companies and three clients deliver only their own local counts and correlation over mutual TLS',async t=>{
  const root=await temporary(t);
  const a=await pair(root), b=await pair(root,'bravo'), c=await pair(root,'alpha','other');
  const alpha=await site(t,'alpha',{reportClients:[a.issued,c.issued]});
  const bravo=await site(t,'bravo',{mode:'locked',reportClients:[b.issued]});
  const user=await alpha.login('requester');
  await ok(await alpha.call('tickets',user,{title:'Hidden subject',description:'Secret test data',category:'other',impact:2,urgency:2}));
  const baseline=await local(alpha,a);
  assert.notDeepEqual(baseline.counts,(await local(bravo,b)).counts);
  for (const [p,s] of [[a,alpha],[b,bravo],[c,alpha]]) {
    bind(p,s);
    await listen(t,p);
    const direct=await local(s,p);
    assert.equal(await send(p.sendDir),'OK');
    const received=status(p.receiveDir);
    assert.deepEqual(received.counts,direct.counts);
    assert.equal(received.company,direct.company);
    const id=received.latestAttempt.correlation;
    assert.equal(await s.db.prepare('SELECT client_id FROM surf_report_reads WHERE id=?').bind(id).first('client_id'),p.issued.id);
    assert.equal(status(p.sendDir).latestAttempt.correlation,id);
    assert.equal(JSON.stringify(received).includes(key(p)),false);
    assert.doesNotMatch(JSON.stringify(received),/Hidden subject|Secret test data/);
    assert.equal(status(p.receiveDir,received.lastSuccess+150000).counts,null);
  }
  // Even a valid key for another client on the same host cannot relabel a report.
  advance(a.sendDir,a.receiveDir);
  writeFileSync(a.sendDir+'/report.key',key(c));
  assert.equal(await send(a.sendDir),'AUTH');
  const failure=status(a.receiveDir);
  assert.equal(failure.counts,null);
  assert.ok(failure.lastSuccess);
  assert.equal(failure.latestAttempt.result,'SOURCE');
  advance(a.sendDir,a.receiveDir);
  bind(a,bravo);
  writeFileSync(a.sendDir+'/report.key',key(b));
  assert.equal(await send(a.sendDir),'AUTH');
  assert.equal(status(a.receiveDir).counts,null);
  assert.doesNotMatch(JSON.stringify(status(a.sendDir)),/bravo|other/);
});

test('rotation shares one quota, waits across restarts and rejects withdrawn and expired report keys',async t=>{
  const root=await temporary(t), p=await pair(root,'alpha','ops',2);
  const old=key(p);
  const active=await issueClient({company:'alpha',id:'ops',perMinute:2,
    expiresAt:Date.now()+7200000,output:root+'/new.key'});
  const next=readFileSync(root+'/new.key','utf8');
  const {digest,expiresAt}=p.issued;
  const s=await site(t,'alpha',{reportClients:[{...active,previous:{digest,expiresAt}}]});
  await listen(t,p);
  bind(p,s);
  assert.deepEqual((await Promise.all([send(p.sendDir),send(p.sendDir)])).sort(),['OK','WAIT']);
  advance(p.sendDir,p.receiveDir);
  writeFileSync(p.sendDir+'/report.key',next);
  assert.equal(await send(p.sendDir),'OK');
  advance(p.sendDir,p.receiveDir);
  assert.equal(await send(p.sendDir),'LIMIT');
  const {latestAttempt}=status(p.sendDir);
  assert.equal(latestAttempt.next-latestAttempt.observed,60000);
  assert.equal(await send(p.sendDir),'WAIT');
  assert.equal(status(p.receiveDir).counts,null);
  const restarted=await site(t,'alpha',{reportClients:[active]});
  bind(p,restarted);
  writeFileSync(p.sendDir+'/report.key',old);
  advance(p.sendDir,p.receiveDir);
  assert.equal(await send(p.sendDir),'AUTH');
  writeFileSync(p.sendDir+'/report.key',next);
  advance(p.sendDir,p.receiveDir);
  assert.equal(await send(p.sendDir),'OK');
  const expired=await site(t,'alpha',{reportClients:[{...active,expiresAt:1}]});
  bind(p,expired);
  advance(p.sendDir,p.receiveDir);
  assert.equal(await send(p.sendDir),'AUTH');
  assert.equal(status(p.receiveDir).counts,null);
});

test('fixed private endpoints, protected keys and both certificate pins are required',async t=>{
  const p=await pair(await temporary(t)), s=await site(t,'alpha',{reportClients:[p.issued]});
  bind(p,s);
  const base=settings(p.sendDir);
  for (const address of ['0.0.0.0','192.0.2.1','localhost','https://example.invalid','127.0.0.1/path']) {
    config(p.sendDir,{address});
    assert.throws(()=>settings(p.sendDir));
  }
  const wrong='0'.repeat(64);
  config(p.sendDir,{...base,peerSha256:wrong});
  // First the receiver trusts the sender but the sender distrusts the receiver.
  const server=receive(p.receiveDir,()=>{});
  try {
    await once(server,'listening');
    assert.equal(await send(p.sendDir),'DELIVERY');
    assert.equal(status(p.receiveDir).latestAttempt,null);
  } finally { await new Promise(resolve=>server.close(resolve)); }
  // Then reverse which end has a mismatched fingerprint.
  advance(p.sendDir);
  config(p.sendDir,base);
  config(p.receiveDir,{peerSha256:wrong});
  await listen(t,p);
  assert.equal(await send(p.sendDir),'DELIVERY');
  assert.equal(status(p.receiveDir).latestAttempt,null);
  advance(p.sendDir);
  chmodSync(p.sendDir+'/report.key',0o644);
  assert.equal(await send(p.sendDir),'SOURCE_DELIVERY');
  config(p.sendDir,{client:'other'});
  assert.throws(()=>status(p.sendDir));
  config(p.sendDir,{...base,path:'/api/v1/external/incidents'});
  assert.throws(()=>settings(p.sendDir));
});

test('successful empty data, malformed source, extra private fields and redirects remain distinct',async t=>{
  const p=await pair(await temporary(t));
  let mode='ok',calls=0;
  const server=createServer((req,res)=>{
    calls++;
    assert.equal(req.url,'/api/v1/external/summary');
    assert.equal(req.method,'GET');
    assert.equal(req.headers.cookie,undefined);
    const body={schemaVersion:1,company:'alpha',correlationId:randomUUID(),counts:[]};
    if (mode==='secret') body.details='private';
    if (mode==='company') body.company='bravo';
    if (mode==='oversize') body.details='a'.repeat(4096);
    if (mode==='status') body.counts=[{status:'secret',count:3}];
    if (mode==='redirect') res.writeHead(302,{location:'/api/v1/me'});
    res.end(JSON.stringify(body));
  }).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  config(p.sendDir,{surfPort:server.address().port});
  await listen(t,p);
  assert.equal(await send(p.sendDir),'OK');
  assert.deepEqual(status(p.receiveDir).counts,[]);
  for (mode of ['secret','company','oversize','status','redirect']) {
    advance(p.sendDir,p.receiveDir);
    assert.equal(await send(p.sendDir),'SOURCE');
    assert.equal(status(p.receiveDir).counts,null);
  }
  assert.equal(calls,6);
});

test('receiver accepts only a fresh, bounded summary once for its configured pair',async t=>{
  const p=await pair(await temporary(t));
  await listen(t,p);
  const read=name=>readFileSync(p.sendDir+'/'+name);
  const post=(message,overrides={})=>new Promise((resolve,reject)=>{
    const body=JSON.stringify(message);
    const req=request({host:'127.0.0.1',port:p.port,agent:false,method:'POST',path:'/v1/surf-summary',
      servername:'receive.metrics.alpha.surf.internal',key:read('tls.key'),cert:read('cert.pem'),ca:read('ca.pem'),
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)},...overrides},res=>{
        res.resume();resolve(res.statusCode);
      });
    req.on('error',reject);
    req.end(body);
  });
  const msg={id:randomUUID(),company:'alpha',client:'metrics',observed:Date.now(),correlation:randomUUID(),counts:[]};
  await assert.rejects(post(msg,{key:undefined,cert:undefined}));
  for (const fields of [{client:'other'},{company:'bravo'},{details:'private'},{observed:Date.now()-31000},
    {counts:[{status:'open',count:-1}]},{counts:[{status:'closed',count:1},{status:'closed',count:1}]}]) {
    assert.equal(await post({...msg,...fields}),400);
  }
  for (const path of ['/','/api/v1/external/summary','/api/v1/external/requests','/v1/surf-summary?company=bravo']) {
    assert.equal(await post(msg,{path}),400);
  }
  assert.equal(status(p.receiveDir).latestAttempt,null);
  assert.equal(await post(msg),204);
  assert.equal(await post({...msg,id:randomUUID(),correlation:randomUUID()}),400);
  advance(p.receiveDir);
  assert.equal(await post(msg),400);
  assert.equal(status(p.receiveDir).latestAttempt.id,msg.id);
});

test('a stalled source is bounded, and a closed destination cannot report success',async t=>{
  const p=await pair(await temporary(t));
  let stall=true;
  const server=createServer((_req,res)=>{
    if (stall) return;
    res.end(JSON.stringify({schemaVersion:1,company:'alpha',correlationId:randomUUID(),counts:[]}));
  }).listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  config(p.sendDir,{surfPort:server.address().port});
  await listen(t,p);
  const start=Date.now();
  assert.equal(await send(p.sendDir),'SOURCE');
  assert.ok(Date.now()-start >= 4900 && Date.now()-start < 12000);
  assert.equal(status(p.receiveDir).counts,null);
  advance(p.sendDir);
  stall=false;
  config(p.sendDir,{port:await freePort()});
  assert.equal(await send(p.sendDir),'DELIVERY');
  assert.equal(status(p.sendDir).lastSuccess,null);
});
