// Standalone recovery exercise. Every path and key is disposable; no provider
// settings, normal persistence or transport credentials are used.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from './runtime.mjs';
import { seedSyntheticData, ticketId } from './fixtures.mjs';
import { seal, recover } from './company-vault.mjs';

const company = {id:'drill',mode:'demo'};
const root = await mkdtemp(join(tmpdir(),'surf-recovery-drill-'));
const source = join(root,'source');
const input = join(root,'snapshot.enc');
const config = {company:company.id,key:randomBytes(32).toString('hex')};

async function run(persist, fn) {
  const {mf,db,url} = await start({persist,company});
  try {
    const origin = url.origin;
    const response = await fetch(origin+'/api/v1/local/login',{
      method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({persona:'admin'}),
    });
    assert.equal(response.status,200);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const call = (path,body,type='application/json') => fetch(origin+'/api/v1/'+path,{
      method:body?'POST':'GET',body,
      headers:{origin,cookie,'content-type':type,'idempotency-key':randomUUID()},
    });
    return await fn(db,call);
  } finally {
    await mf.dispose();
  }
}

try {
  const fixture = await run(source,async (db,call) => {
    const data = await seedSyntheticData(db);
    for (let i=1;i<=8;i++) {
      const path = 'tickets/'+ticketId(i)+'/attachments?filename=drill.txt&visibility=public';
      const file = await call(path,randomBytes(65536).toString('hex'),'text/plain');
      assert.equal(file.status,201);
      assert.equal((await file.json()).attachment.status,'approved');
    }
    return data;
  });
  const before = Date.now();
  const snapshot = await seal({...config,kind:'backup',source,output:input});
  const backupMs = Date.now()-before;
  // A controlled write after the snapshot gives a known, nonzero loss.
  const added = await run(source,async (_,call) => {
    const result = await call('tickets',JSON.stringify({title:'Post-snapshot record',description:'Synthetic drill',
      category:'other',impact:2,urgency:2}));
    assert.equal(result.status,201);
    return (await result.json()).targetId;
  });
  const stop = Date.now();
  const result = await recover({...config,input,target:join(root,'restored')});
  assert.equal(result.summary.warnings,0);
  assert.equal(result.summary.ticket_count,fixture.tickets);
  assert.equal(result.summary.approved_attachment_count,8);
  await run(result.data,async (db,call)=>{
    assert.equal(await db.prepare('SELECT count(*) n FROM articles').first('n'),fixture.articles);
    assert.equal((await call('tickets/'+ticketId(1))).status,200);
    assert.equal((await call('tickets/'+added)).status,404);
    const files = await (await call('tickets/'+ticketId(1)+'/attachments')).json();
    assert.equal(files.attachments[0].byte_size,131072);
  });
  console.log(JSON.stringify({fixture,archiveBytes:(await stat(input)).size,backupMs,
    snapshotToStopMs:stop-snapshot.createdAt,missingSinceSnapshot:1,restoreMs:result.elapsedMs,
    throughRestartAndChecksMs:Date.now()-stop,checks:result.summary.passed,rows:result.summary.row_count,
    files:result.summary.approved_attachment_count,bytes:result.summary.approved_attachment_bytes}));
} finally {
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
