// Explicit opt-in test. No image pull, source mount, trust-store change or non-loopback publication.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { pair, config } from './summary-transfer-helpers.mjs';
import { site, temporary, ok } from './company-helpers.mjs';
import { issueClient } from '../local/company-client.mjs';
import { status } from '../local/summary-transfer.mjs';

const modulePath = 'local/summary-transfer.mjs';
const docker = (...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:20000,stdio:'pipe'}).trim();
const inbox = '/inbox';
const image = `node:${readFileSync('.node-version','utf8').trim()}-alpine`;

test('macOS host to isolated Linux receiver: disconnect, keep working locally, reconnect', {timeout:120000},async t=>{
  const context = docker('context','inspect','--format','{{.Endpoints.docker.Host}}');
  assert.ok(context.startsWith('unix://') && !process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT,
    'Use a local Docker context with no endpoint overrides');
  const root = await temporary(t);
  const p = await pair(root);
  const active = await issueClient({company:'alpha',id:'metrics',perMinute:30,
    expiresAt:Date.now()+7200000,output:root+'/new.key'});
  const oldKey=readFileSync(p.sendDir+'/report.key');
  const newKey=readFileSync(root+'/new.key');
  const {digest,expiresAt}=p.issued;
  let s = await site(t,'alpha',{reportClients:[{...active,previous:{digest,expiresAt}}]},root+'/source');
  const cookie = await s.login('requester');
  const id = docker('run','-d','--rm','--pull=never','--user','1000:1000','--read-only','--cap-drop=ALL',
    '--security-opt','no-new-privileges','--tmpfs',inbox+':rw,noexec,nosuid,nodev,uid=1000,gid=1000,mode=0700,size=8m',
    '-p','127.0.0.1::8443',image,'node','-e','setInterval(()=>{},60000)');
  t.after(()=>docker('rm','-f',id));
  const remote = (...args)=>docker('exec',id,'node',...args);
  const mapped = docker('port',id,'8443/tcp');
  assert.match(mapped,/^127\.0\.0\.1:\d+$/);
  const address = remote('-e',`console.log(Object.values(require('node:os').networkInterfaces()).flat()
    .find(a=>!a.internal && a.family==='IPv4').address)`);
  config(p.receiveDir,{address,port:8443});
  config(p.sendDir,{surfPort:Number(s.url.port),port:Number(mapped.split(':')[1])});
  // Pass only the receiving side's disposable files via stdin to tmpfs.
  const files = {'transfer.mjs':readFileSync(modulePath,'utf8')};
  for (const name of ['transfer.json','ca.pem','cert.pem','tls.key']) files[name]=readFileSync(p.receiveDir+'/'+name,'utf8');
  const setup = spawnSync('docker',['exec','-i',id,'node','-e',`
    const fs=require('node:fs');
    for (const [name,content] of Object.entries(JSON.parse(fs.readFileSync(0,'utf8'))))
      fs.writeFileSync('/inbox/'+name,content,{mode:0o600,flag:'wx'});`],
    {input:JSON.stringify(files),timeout:15000});
  assert.equal(setup.status,0,'Could not initialize receiver');
  const inspect = ()=>JSON.parse(remote(inbox+'/transfer.mjs','status',inbox));
  async function start() {
    docker('exec','-d',id,'node','--input-type=module','-e',`
      import {receive} from '/inbox/transfer.mjs';
      import {writeFileSync} from 'node:fs';
      const server=receive('/inbox');
      server.on('listening',()=>writeFileSync('/inbox/pid',String(process.pid)));
      process.on('SIGTERM',()=>server.close());`);
    for (let i=0;i<30;i++) {
      if (remote('-e',"console.log(require('fs').existsSync('/inbox/pid'))")==='true') return;
      await delay(200);
    }
    assert.fail('Receiver not ready');
  }
  function stop() {
    remote('-e',`const fs=require('node:fs');
      process.kill(Number(fs.readFileSync('/inbox/pid','utf8')),'SIGTERM');
      fs.unlinkSync('/inbox/pid');`);
  }
  const baseline = async()=> (await ok(await fetch(s.origin+'/api/v1/external/summary',{
    headers:{authorization:'Bearer '+readFileSync(p.sendDir+'/report.key','utf8')},
  }))).counts;
  async function attempt(expected) {
    const next = status(p.sendDir).latestAttempt?.next ?? 0;
    await delay(Math.max(0,next-Date.now()+100));
    const before=performance.now();
    const out = spawnSync(process.execPath,[modulePath,'send',p.sendDir],
      {encoding:'utf8',timeout:15000,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
    const ms=Math.round(performance.now()-before);
    const result=out.stdout.split('\n')[0];
    assert.equal(result,expected);
    assert.equal(out.status,expected==='OK'?0:1);
    const sent=status(p.sendDir);
    const received=inspect();
    t.diagnostic(JSON.stringify({result,ms,observed:sent.latestAttempt.observed,lastSuccess:sent.lastSuccess,
      total:sent.counts?.reduce((n,row)=>n+row.count,0) ?? null}));
    assert.equal(received.lastSuccess,sent.lastSuccess);
    if (result==='OK') {
      assert.equal(sent.latestAttempt.correlation,received.latestAttempt.correlation);
      assert.deepEqual(received.counts,await baseline());
    }
    return sent;
  }
  await start();
  await delay(1500);
  const first=await attempt('OK');
  stop();
  const failed=await attempt('DELIVERY');
  assert.equal(failed.lastSuccess,first.lastSuccess);
  assert.equal(failed.counts,null);
  await ok(await s.call('tickets',cookie,{title:'During outage',description:'Synthetic ticket',category:'other',impact:2,urgency:2}));
  assert.notDeepEqual(first.counts,await baseline());
  await start();
  writeFileSync(p.sendDir+'/report.key',newKey);
  const recovered=await attempt('OK');
  assert.ok(recovered.lastSuccess>first.lastSuccess);
  assert.notDeepEqual(recovered.counts,first.counts);
  await s.close();
  s=await site(t,'alpha',{reportClients:[active]},root+'/source');
  config(p.sendDir,{surfPort:Number(s.url.port)});
  assert.equal((await s.call('me',cookie)).status,401);
  writeFileSync(p.sendDir+'/report.key',oldKey);
  const revoked=await attempt('AUTH');
  assert.equal(revoked.lastSuccess,recovered.lastSuccess);
  assert.equal(inspect().counts,null);
  writeFileSync(p.sendDir+'/report.key',newKey);
  const resumed=await attempt('OK');
  assert.deepEqual(resumed.counts,recovered.counts);
  stop();
  assert.deepEqual(await baseline(),resumed.counts);
});
