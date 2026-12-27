import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('../local/delivery-runner.mjs', import.meta.url));

test('direct delivery runner help advertises the 60000 ms default and override', () => {
  const help = spawnSync(process.execPath, [runner, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--interval\s+連続実行の間隔ミリ秒 \(既定 60000\)/);
  assert.doesNotMatch(help.stdout, /既定 5000/);
});

const login = 'local/login';
const draflow = 'automation/draflow/scan';
const scans = ['sla/alerts/scan','automation/scan',draflow,'schedules/scan','absences/scan','reports/monthly/scan','retention/scan','deliveries/process'];

async function fixture(t, respond) {
  const calls = [];
  const server = createServer((request,response)=>{
    const path = request.url.slice('/api/v1/'.length);
    calls.push(path);
    request.resume();
    if (path===login) response.setHeader('set-cookie','surf_session_alpha=demo');
    const [status,data] = respond(path) ?? [200,{}];
    response.writeHead(status,{'content-type':'application/json'});
    response.end(JSON.stringify(data));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const run = (...args) => promisify(execFile)(process.execPath,
    [runner,'--url','http://127.0.0.1:'+server.address().port,...args],
    {env:{SURF_COMPANY_ID:'alpha'},timeout:10000});
  return {calls,run};
}

test('runner stops on failed reauthentication, permission denial or company check',async t=>{
  for (const [status,code] of [[401,'UNAUTHENTICATED'],[403,'FORBIDDEN'],[403,'RUNNER_COMPANY_MISMATCH'],[503,'COMPANY_NOT_READY']]) {
    const {calls,run} = await fixture(t,path=>path===draflow ? [status,{code}] : undefined);
    await assert.rejects(run('--once'),error=>error.code===1 && error.stderr.includes(code));
    assert.deepEqual(calls,[login,...scans.slice(0,3),...(status===401?[login,draflow]:[])]);
  }
});

test('periodic runner continues independent work after 500 and retries on its next interval',async t=>{
  let attempts = 0;
  const {calls,run} = await fixture(t,path=>{
    if (path===draflow && ++attempts===1) return [500,{code:'INTERNAL_ERROR'}];
    if (path==='deliveries/process') return [200,{finished:attempts}];
  });
  const running = run('--interval','1000');
  running.child.stdout.on('data',chunk=>{
    if (chunk.includes('"finished":2')) running.child.kill('SIGTERM');
  });
  const {stderr} = await running;
  assert.match(stderr,/draflow\/scan: 500 INTERNAL_ERROR/);
  assert.deepEqual(calls,[login,...scans,...scans]);
});

test('delivery only mode skips all scans and reports failure to the caller',async t=>{
  const {calls,run} = await fixture(t,path=>path==='deliveries/process' ? [500,{code:'INTERNAL_ERROR'}] : undefined);
  await assert.rejects(run('--no-sla','--once'),error=>error.code===1 && error.stderr.includes('deliveries/process: 500'));
  assert.deepEqual(calls,[login,'deliveries/process']);
});
