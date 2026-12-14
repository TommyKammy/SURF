import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {start} from '../local/runtime.mjs';
import {settings,travel,setupReplySafety,repair} from '../local/policy-reply-fixture.mjs';
import {dialogueClient} from '../local/assist-dialog-fixture.mjs';
import {publishPolicy,quote} from '../local/assist-regulations-fixture.mjs';
import {revised} from '../local/policy-impact-fixture.mjs';

async function setup(t,provider='local',options={}) {
  const app=await start({...options,outboundService:()=>new Response(null,{status:403})});
  t.after(()=>app.mf.dispose());
  const tools=await setupReplySafety(app,provider);
  const choose=(number=1)=>({version:2,provider,articles:[{...tools.articles[0],version:number},tools.articles[1]]});
  const stops=()=>app.db.prepare('SELECT article_id,version,reason FROM policy_reply_stops').all().then(r=>r.results);
  return {...tools,db:app.db,choose,stops};
}

test('approval suspends only the conflicting version; only reviewed and explicitly reapproved text can recover',async t=>{
  const {id,api,request,change,open,choose,stops,db}=await setup(t);
  assert.match((await open()).replies[0].body,/7日間/);
  await change();
  assert.deepEqual(await stops(),[{article_id:id,version:1,reason:'limit'}]);
  const held=await open();
  assert.equal(held.reply,'policy_impact');
  assert.equal(held.replies.length,0);
  assert.equal((await api('agent',held.path+'/assist')).replyPaused,true);
  assert.equal((await db.prepare('SELECT first_response_at FROM ticket_sla WHERE ticket_id=?').bind(held.ticket.id).first()).first_response_at,null);
  assert.equal((await open({title:'PaperDesk PD405',kind:'incident'})).replies.length,1);
  assert.equal((await api('agent','policies/impact')).items[0].replyPaused,true);
  assert.equal((await api('admin',settings)).suspended,1);
  assert.equal((await request('admin',settings,choose(),'PUT')).status,400);
  await repair(api,id);
  assert.equal((await open()).replies.length,0);
  const data=await api('admin',settings);
  const published=data.candidates.find(a=>a.id===id);
  assert.equal(published.stoppedVersion,1);
  assert.equal(published.blocked,undefined);
  assert.equal((await request('agent',settings,choose(2),'PUT')).status,403);
  const key=crypto.randomUUID();
  await api('admin',settings,choose(2),'PUT',key);
  assert.equal((await api('admin',settings,choose(2),'PUT',key)).version,3);
  assert.equal((await api('admin',settings)).suspended,0);
  const result=await open();
  assert.equal(result.replies.length,1);
  assert.match(result.replies[0].body,/14日間/);
  assert.deepEqual((await api('requester',held.path)).replies,[]);
  await assert.rejects(db.prepare('DELETE FROM policy_reply_stops').run(),/Permanent/);
});

test('unchanged discrepancy survives an approval and an admin direct publication cannot bypass independent review',async t=>{
  const {api,request,change,id,choose}=await setup(t);
  await change();
  await repair(api,id,travel.body+'\n窓口は平日営業です。');
  assert.equal((await api('agent','policies/impact')).total,1);
  assert.equal((await request('admin',settings,choose(2),'PUT')).status,400);
  await api('admin','articles/'+id,{...travel,version:2,body:travel.body.replace('7日間','14日間')},'PATCH');
  assert.equal((await api('admin',settings)).candidates.find(a=>a.id===id).blocked,'review');
  assert.equal((await request('admin',settings,choose(3),'PUT')).status,400);
});

test('a new exception does not excuse keeping the obsolete limit after review',async t=>{
  const {api,request,change,id,choose}=await setup(t);
  await change({},revised+'ただし、研修中は別途ご相談ください。');
  await repair(api,id,travel.body+'研修中は別途ご相談ください。');
  assert.equal((await api('agent','policies/impact')).items[0].findings[0].reason,'limit');
  assert.equal((await request('admin',settings,choose(2),'PUT')).status,400);
});

test('a subsequent policy withdrawal never revives the old approval; switching off is always permitted',async t=>{
  const {api,request,change,open,choose}=await setup(t);
  const policy=await change();
  await api('admin','policies/'+policy+'/decision',{outcome:'withdrawn',expected:'approved',reason:'試験終了'});
  assert.equal((await open()).reply,'policy_impact');
  await api('admin',settings,{...choose(),provider:'off'},'PUT');
  assert.equal((await request('admin',settings,{...choose(),version:3},'PUT')).status,400);
});

test('future effect is checked on use without relying on opening the report; live dialog falls back to staff',async t=>{
  const {change,open,api,db,stops}=await setup(t);
  const next=await change({effective:'2099-01-01'});
  assert.equal((await open()).replies.length,1);
  assert.equal((await stops()).length,0);
  const dialogue=dialogueClient(api,'local');
  const path=await dialogue.open();
  await db.prepare("UPDATE policy_versions SET effective='2026-01-01' WHERE id=?").bind(next).run();
  const result=await dialogue.send(path,1,'TravelDesk Guide');
  assert.equal(result.ticket.assist_dialog.state,'human');
  assert.equal(result.replies.length,0);
  assert.equal((await stops()).length,1);
  assert.equal((await open()).reply,'policy_impact');
});

test('restricted revisions and unrelated changes do not disable a safe approval',async t=>{
  const {change,open,api,stops}=await setup(t);
  const first=await change({ai:false});
  const second=await publishPolicy(api,{previousId:first,edition:'3.0'},quote);
  await publishPolicy(api,{previousId:second,edition:'4.0'},quote+'\n第三条（施設）\n会議室の予約は3時間まで。');
  assert.equal((await open()).replies.length,1);
  assert.deepEqual(await stops(),[]);
});

test('a revision between external preflight and posting suppresses the reply and all further automatic calls',async t=>{
  const path=fileURLToPath(new URL('../dist/index.js',import.meta.url));
  const mock=`import {env as testEnv} from 'cloudflare:workers';
    const fetch=async (_url,init)=>{
      const args=JSON.parse(init.body);
      const {articles}=JSON.parse(args.messages[1].content);
      const db=testEnv.DB;
      await db.prepare('INSERT INTO provider_calls VALUES (1)').run();
      for(let n=0;n<160;n++) {
        if(await db.prepare('SELECT 1 FROM policy_reply_stops').first()) break;
        await new Promise(r=>setTimeout(r,25));
      }
      const answer={action:'answer',groupId:null,articleId:articles[0].id,draft:'Stub response',reason:'Local fixture'};
      return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]});
    };`;
  const {change,open,db}=await setup(t,'openai',{assist:{enabled:true,openai:'fake-test-key'},
    modules:[{type:'ESModule',path,contents:mock+await readFile(path,'utf8')}]});
  await db.prepare('CREATE TABLE provider_calls(n INTEGER)').run();
  const calls=()=>db.prepare('SELECT count(*) n FROM provider_calls').first('n');
  const during=open();
  for(let n=0;n<120 && !await calls();n++) await wait(25);
  assert.equal(await calls(),1);
  await change({},revised);
  const held=await during;
  assert.equal(held.reply,'changed');
  assert.equal(held.replies.length,0);
  assert.equal((await open()).reply,'policy_impact');
  assert.equal(await calls(),1);
});
