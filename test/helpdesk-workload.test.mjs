import assert from 'node:assert/strict';
import {test} from 'node:test';
import {browser,ok,site} from './company-helpers.mjs';
import {chromeAvailable} from './chrome.mjs';
import {setup,example,desk} from './proposal-helpers.mjs';
import {start} from '../local/runtime.mjs';
import {setupDialogue} from '../local/assist-dialog-fixture.mjs';
import {staffHandoff} from '../public/views/assist-handoff.js';
import {intakeAdvice} from '../public/intake-guidance.js';

const chrome={skip:!chromeAvailable};
async function visit(t,app,role,run) {
  await browser(t,async({cdp,evaluate,until})=>{
    const el=selector=>`document.querySelector(${JSON.stringify(selector)})`;
    async function click(selector) {
      await until(`!!${el(selector)} && !${el(selector)}.disabled`);
      await evaluate(el(selector)+'.click()');
    }
    await cdp.send('Page.navigate',{url:app.origin});
    await click('[data-action=login][data-id='+role+']');
    await until("location.hash==='#home' && !document.querySelector('#account').hidden");
    await run({cdp,evaluate,until,click,el});
  });
}

test('structured application constrains drafts on claim, refresh and reassignment',async t=>{
  const s=await site(t,'alpha',{intake:true});
  const [user,agent,admin,peer]=await Promise.all(['requester','agent','admin','desk-peer'].map(s.login));
  for (const product of ['WordPress','Excel']) {
    await ok(await s.call('articles',admin,{title:product+' の起動エラー',body:product+' 専用のアドインを確認してください。',
      category:'IT',publication:'publish',visibility:'company'}));
  }
  for(const application of ['Word','Ｅｘｃｅｌ']) {
    const {ticket}=await ok(await s.call('tickets',user,{title:'起動エラー',description:'起動できません。エラーが出ます。',
      intakeVersion:'1',topic:'app',application,impact:1,urgency:1}));
    const path='tickets/'+ticket.id;
    const accepted=await ok(await s.call(path+'/accept',agent,{}));
    const read=(actor,body)=>s.call(path+'/assist',actor,body).then(ok);
    const initial=await read(agent);
    assert.equal(initial.status,'ready');
    if(application==='Word') {
      assert.equal(initial.suggestion.draft,'');
      assert.equal(initial.suggestion.action,'clarify');
      continue;
    }
    assert.match(initial.suggestion.draft,/Excel/);
    // A draft prepared before product-aware ranking cannot be sent as-is.
    const {id,article,draft}=initial.suggestion;
    for(const old of ['local-extractive-v2','local-portal-v3']) {
      await s.db.prepare('UPDATE ticket_assist_runs SET model=? WHERE id=?').bind(old,id).run();
      assert.equal((await read(agent)).status,'stale');
      assert.equal((await s.call(path+'/replies',agent,{visibility:'public',assistId:id,articleId:article.id,
        articleVersion:article.version,body:draft})).status,409);
    }
    assert.equal((await read(agent,{provider:'local'})).suggestion.article.id,article.id);
    await ok(await s.call(path+'/handover',agent,{version:accepted.ticket.version,groupId:'helpdesk',assigneeId:'desk-peer'}));
    assert.equal((await read(peer)).suggestion.article.id,article.id);
    assert.equal((await ok(await s.call(path,user))).replies.length,0);
  }
});

test('Teams recovers before and after commit, and a later intentional repeat is distinct',chrome,async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true});
  const owner=await s.login('requester');
  const {ticket}=await ok(await s.call('tickets',owner,{title:'VPN 接続失敗',description:'接続できません',
    topic:'network',intakeVersion:'1',impact:2,urgency:2}));
  const body='VPN は再起動後も接続できません。';
  const replies=async()=> (await ok(await s.call('tickets/'+ticket.id,owner))).replies.map(r=>r.body);
  await visit(t,s,'requester',async({cdp,click,until,evaluate,el})=>{
    const form=el('#create-ticket');
    const fill=(field,value)=>evaluate(`(()=>{
      const input=${form}.elements.${field};
      input.value=${JSON.stringify(value)};
      for(const type of ['input','change']) input.dispatchEvent(new Event(type,{bubbles:true}));
    })()`);
    for(const stage of ['before','after','retry','new']) {
      if(stage==='new') await evaluate("location.hash='#home'");
      else if(stage!=='before') await cdp.send('Page.reload',{});
      await click('#main [data-action=new-ticket]');
      await until("Boolean(document.querySelector('#dialog')?.open) && !!"+el('#create-ticket [name=channel]'));
      if(stage==='before'||stage==='new') await fill('description',body);
      else assert.equal(await evaluate(form+'.elements.description.value'),body);
      await fill('channel','teams');
      await click('[data-teams-review]');
      const lose=stage==='before'||stage==='after';
      if(lose) await evaluate(`(()=>{
        const original=window.fetch;
        window.fetch=async(...args)=>{
          if(!String(args[0]).endsWith('/channel-replies')) return original(...args);
          if(${stage==='after'}) await original(...args);
          throw new TypeError('offline');
        };
      })()`);
      await click('[data-teams-confirm]');
      await until(lose ? el('[data-teams-failure]')+'?.hidden===false' : '!!'+el('[data-reply-source]'));
      if(stage==='retry') assert.match(await evaluate(el('#toast')+'.textContent'),/登録済み|already posted/);
      assert.deepEqual(await replies(),stage==='before'?[]:stage==='new'?[body,body]:[body]);
    }
  });
});

test('a distinct urgent alert stays visible and a peer decision cannot strand an empty page',chrome,async t=>{
  const s=await setup(t);
  const admin=await s.login('admin');
  const ids=[];
  for(let i=0;i<21;i++) ids.push(await s.propose({...example,externalRef:'ref-'+i,
    ...(i===1?{title:'拠点通信停止',impact:3,urgency:3}:{impact:1,urgency:1})}));
  const {items}=await ok(await s.call(desk,admin));
  assert.equal(items[1].id,ids[1]);
  assert.equal(items[0].similarCount,20);
  await visit(t,s,'agent',async({click,until,evaluate,el})=>{
    await evaluate("location.hash='#tickets'");
    await until('!!'+el('[data-ticket-list]'));
    await click('[data-action=incident-proposals]');
    const urgent=el('[data-proposal="'+ids[1]+'"]');
    await until('!!'+urgent+'?.getClientRects().length');
    assert.match(await evaluate(urgent+'.innerText'),/拠点通信停止.*緊急度 3/s);
    const summary=el('[data-proposal-group]:not([open]) summary');
    assert.match(await evaluate(summary+'.innerText'),/最短確認期限/);
    const earliest=Math.min(...items.filter(p=>p.title===example.title).map(p=>p.expiresAt));
    assert.equal(await evaluate(summary+".querySelector('time').dateTime"),new Date(earliest).toISOString());
    await click('[data-page="1"]');
    await until('!!'+el('[data-proposal="'+ids[20]+'"]'));
    await ok(await s.decide(await s.review(ids[20],admin),admin,'reject'));
    await click('[data-page="0"]');
    await until('!!'+urgent);
    assert.equal(await evaluate("document.querySelectorAll('[data-proposal]').length"),20);
    assert.equal(await evaluate("!!document.querySelector('[data-page=\"-1\"]')"),false);
  });
});

test('a direct dialogue handoff shows public recovery, never infers completion from free text',async t=>{
  const app=await start();
  t.after(()=>app.mf.dispose());
  const {open,send,api}=await setupDialogue(app);
  const path=await open();
  await send(path,1,'BuildRunner',{tried:'まだ試していません',action:'human'});
  const brief=async()=>staffHandoff((await api('admin',path)).ticket,{role:'admin'});
  assert.doesNotMatch(await brief(),/実施済みの手順/);
  await api('requester',path+'/replies',{visibility:'public',body:'まだ起動できません'});
  await api('requester',path+'/replies',{visibility:'public',body:'再起動で復旧しました。'});
  await api('admin',path+'/replies',{visibility:'private',body:'内部調査メモ'});
  const html=await brief();
  assert.doesNotMatch(html,/結果未申告/);
  assert.equal((await api('admin',path+'/assist')).suggestion, null);
  assert.match(html,/直近の追記.*再起動で復旧しました。.*終了できるか/s);
  assert.doesNotMatch(html,/まだ起動できません|内部調査メモ/);
  const {ticket}=await api('requester',path);
  assert.equal(ticket.status,'open');
  assert.equal(ticket.assist_dialog.exchange,undefined);
  await api('admin',path+'/replies',{visibility:'public',body:'念のためもう一度ご確認ください。'});
  assert.match(await brief(),/担当者の直近の返信/);
});

test('staff ask about missing error details or disambiguate multiple applications',chrome,async t=>{
  const s=await site(t,'bench',{intake:false});
  const owner=await s.login('requester');
  await visit(t,s,'agent',async({click,until,evaluate,el})=>{
    for(const [description,expected] of [
      ['Ｆｉｒｅｆｏｘ で保存できません。今朝から毎回、保存をクリックするとエラーが出ます。昨日までは正常に使えました。',/エラーの文言や番号/],
      ['Firefox と Chrome を起動するとエラーが出ます。',/複数のアプリ/],
      ['エクセルが開けない。',/同じ操作/],
      ['SAP が固まります。',/直前に/],
      ['Slack にログインできません。',/エラーの文言|同じ操作/],
      ['ファイルを開くとエラーが出ます。',/エラーの文言や番号/],
      ['お疲れ様です。\n画面が真っ白です。',/どのアプリ/],
    ]){
      const title=intakeAdvice(description,null).title || 'ソフトウェアの相談';
      const {targetId}=await ok(await s.call('tickets',owner,{title,description,kind:'incident',category:'software',impact:1,urgency:1}));
      await evaluate("location.hash="+JSON.stringify('#ticket/'+targetId));
      await click('[data-action=accept-ticket]');
      await until('!!'+el('[data-assist-question]'));
      assert.match(await evaluate(el('[data-assist-question]')+'.innerText'),expected);
      if(description.includes('真っ白')) {
        const details=await evaluate(el('[data-assist-preparation]')+'.innerText');
        assert.match(details,/真っ白/);
        assert.doesNotMatch(details,/お疲れ様/);
      }
      assert.equal(await evaluate(el('#reply [name=body]')+'.value'),'');
    }
  });
});

test('pending Teams retries distinguish changed text and another case without persisting extra text',chrome,async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true});
  const owner=await s.login('requester');
  const create=async title=>(await ok(await s.call('tickets',owner,{title,description:'起動しません',
    topic:'network',intakeVersion:'1',impact:1,urgency:1}))).ticket.id;
  const a=await create('VPN 接続不可'), b=await create('VPN 接続障害');
  await visit(t,s,'requester',async({click,until,evaluate,el})=>{
    await click('#main [data-action=new-ticket]');
    await until("Boolean(document.querySelector('#dialog')?.open) && !!"+el('#create-ticket [name=channel]'));
    await evaluate(`(()=>{
      const original=window.fetch;
      window.attempts=[];
      window.fetch=async(...args)=>{
        if(!String(args[0]).endsWith('/channel-replies')) return original(...args);
        window.attempts.push(JSON.parse(args[1].body));
        throw new TypeError('offline');
      };
      const channel=document.querySelector('#create-ticket').elements.channel;
      channel.value='teams';
      channel.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until('!!'+el('[data-case]'));
    for (const [id,body] of [[a,'VPN 再起動'],[a,'VPN 別の回線'],[b,'VPN 再起動'],[a,'VPN 再起動']]) {
      await evaluate(`(()=>{
        const desc=document.querySelector('#create-ticket').elements.description;
        desc.value=${JSON.stringify(body)};
        desc.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
      await click('[data-case="'+id+'"] [data-teams-review]');
      await click('[data-teams-confirm]');
      await until(el('[data-teams-failure]')+'?.hidden===false');
      await click('[data-teams-back]');
    }
    const attempts=await evaluate('window.attempts');
    assert.deepEqual(attempts[0],attempts[3]);
    assert.equal(new Set(attempts.map(a=>a.messageId)).size,3);
    const records=await evaluate("Object.keys(localStorage).filter(k=>k.startsWith('surf.teams.pending.')).map(k=>localStorage.getItem(k))");
    assert.equal(records.length,3);
    assert.doesNotMatch(records.join(''),/VPN/);
  });
});

test('staff drafts require a matching symptom and select the product before ranking and policy checks',async t=>{
  const s=await site(t,'alpha',{intake:true});
  const [owner,agent,admin]=await Promise.all(['requester','agent','admin'].map(s.login));
  const publish=(title,body)=>s.call('articles',admin,{title,body,category:'IT',publication:'publish',visibility:'company'}).then(ok);
  async function claim(fields,title,description,status='ready') {
    const {ticket}=await ok(await s.call('tickets',owner,{title,description,impact:1,urgency:1,...fields}));
    const path='tickets/'+ticket.id;
    await ok(await s.call(path+'/accept',agent,{}));
    const result=await ok(await s.call(path+'/assist',agent));
    assert.equal(result.status,status);
    assert.equal((await ok(await s.call(path,owner))).replies.length,0);
    return result.suggestion;
  }
  const app=application=>({application,topic:'app',intakeVersion:'1'});
  const startup=fields=>claim(fields,'Teams が起動しない','起動してもすぐ落ちます。');
  await publish('Teams の接続エラー対処','Teams のネットワーク設定を確認してから再起動してください。');
  const unrelated=await startup(app('Teams'));
  assert.equal(unrelated.action,'clarify');
  assert.equal(unrelated.draft,'');
  const title='Teams が起動しないときの対処';
  await publish(title,'アプリの更新状況を確認してから再起動してください。');
  for (const fields of [app('Teams'),{topic:'teams',intakeVersion:'1'}]) {
    assert.equal((await startup(fields)).article?.title,title);
  }
  assert.equal((await claim(app('Teams'),'起動不可','昨日から起動しない')).article?.title,title);
  assert.equal((await claim(app('Teams'),'Teams の不具合','エラーが発生しました')).action,'clarify');
  await publish('Teams の起動手順','別の手順を試してください。');
  assert.equal((await startup(app('Teams'))).action,'clarify');

  const word=status=>claim(app('Word'),'起動エラー','設定の後に起動できません。',status);
  await publish('Word の起動エラー','アドインの状態を確認してください。');
  const initial=await word();
  assert.equal(initial.article?.title,'Word の起動エラー');
  for (const feature of ['画像','テーマ','投稿']) {
    await publish('WordPress の起動エラーと設定 '+feature,'WordPress が起動しない場合の対処方法です。');
  }
  const broken=async name=>{
    const id=crypto.randomUUID();
    const links=[{id:crypto.randomUUID(),ordinal:1,sha:'a'.repeat(64)}];
    await s.db.batch([
      s.db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES (?,1,1)').bind(id),
      s.db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at,policy_links)
        VALUES (?,1,?,'IT','規程に従ってください。','company','admin',?,?)`)
        .bind(id,name+' 起動エラーと設定',new Date().toISOString(),JSON.stringify(links)),
    ]);
  };
  await broken('WordPress');
  assert.deepEqual((await word()).article,initial.article);
  await broken('Word');
  assert.equal(await word('stale'),null);
});


for (const recovery of ['history','closed dialog']) {
  test('a confirmed Teams report can be repeated after '+recovery,chrome,async t=>{
    const s=await site(t,'alpha',{intake:true,channelDemo:true});
    const [owner,agent]=await Promise.all(['requester','agent'].map(s.login));
    const {ticket}=await ok(await s.call('tickets',owner,{title:'VPN 接続失敗',description:'接続できません',
      topic:'network',intakeVersion:'1',impact:2,urgency:2}));
    const path='tickets/'+ticket.id;
    const body='VPN は再起動後も接続できません。';
    const pending="Object.keys(localStorage).filter(k=>k.startsWith('surf.teams.pending.')).length";
    await visit(t,s,'requester',async({click,until,evaluate,el})=>{
      const send=async()=>{
        await click('#main [data-action=new-ticket]');
        await until("Boolean(document.querySelector('#dialog')?.open) && !!"+el('#create-ticket [name=channel]'));
        await evaluate(`(()=>{
          const fields=document.querySelector('#create-ticket').elements;
          fields.description.value=${JSON.stringify(body)};
          fields.description.dispatchEvent(new Event('input',{bubbles:true}));
          fields.channel.value='teams';
          fields.channel.dispatchEvent(new Event('change',{bubbles:true}));
        })()`);
        await click('[data-teams-review]');
        await click('[data-teams-confirm]');
      };
      await evaluate(`(()=>{
        const original=window.fetch;
        window.receipts=[];
        window.fetch=async(...args)=>{
          const response=await original(...args);
          if(String(args[0]).endsWith('/channel-replies')) {
            const data=await response.clone().json();
            window.receipts.push([response.status,data.replay]);
            if(window.receipts.length===1) {
              if(${recovery==='history'}) throw new TypeError('offline');
              await new Promise(resolve=>{window.releaseReply=resolve;});
            }
          }
          return response;
        };
      })()`);
      await send();
      await until('window.receipts.length===1');
      assert.equal(await evaluate(pending),1);
      const first=(await ok(await s.call(path,owner))).replies[0];
      assert.equal(first.body,body);
      assert.ok(first.teamsReceipt);
      assert.equal((await ok(await s.call(path,agent))).replies[0].teamsReceipt,undefined);
      if(recovery==='history') {
        await until(el('[data-teams-failure]')+'?.hidden===false');
        await click('[data-teams-refresh]');
        await click('[data-teams-open]');
        await until('!!'+el('[data-reply-source]'));
      } else {
        await evaluate("document.querySelector('#dialog').close();window.releaseReply()");
      }
      await until(pending+'===0');
      await ok(await s.call(path+'/replies',agent,{visibility:'public',body:'もう一度再起動して結果をお知らせください。'}));
      await evaluate("location.hash='#home'");
      await send();
      await until('!!'+el('[data-reply-source]'));
      assert.deepEqual(await evaluate('window.receipts'),[[201,false],[201,false]]);
      const posts=(await ok(await s.call(path,owner))).replies.filter(r=>r.body===body);
      assert.equal(posts.length,2);
      assert.notEqual(posts[0].teamsReceipt,posts[1].teamsReceipt);
    });
  });
}

test('negative and mixed recovery statements never prompt closure, and restricted input stays visible',()=>{
  const brief=(requesterReply,patch={})=>staffHandoff({status:'open',category:'software',priority:4,can_manage:true,
    description:'操作',title:'エラー',group_name:'IT',assist_dialog:{state:'human',reason:'tried',turns:[],
    exchange:{lastSpeaker:'requester',requesterReply}},...patch},{role:'agent'});
  for(const text of ['まだ復旧していません','復旧しませんでした','復旧していない','未復旧','復旧せず',
    '復旧しましたが再発しました','Not fixed','Still not resolved','not working again','unresolved','Fixed but failed again']){
    const html=brief(text);
    assert.doesNotMatch(html,/終了できるか|結果未申告/);
    assert.match(html,/手順に関する申告・追記あり/);
  }
  for(const text of ['再起動で復旧しました','Resolved, thanks','Fixed']) assert.match(brief(text),/終了できるか/);
  for (const patch of [{priority:2},{outage_id:'incident'}]) {
    const html=brief('',{...patch,assist_dialog:{state:'human',reason:'restricted',turns:[]}});
    assert.match(html,/機密情報を聞き直さない/);
    assert.match(html,/影響範囲と初動/);
  }
});

test('a matching case created by another reviewer requires a new preview, never an automatic merge',async t=>{
  const s=await setup(t);
  const [a,b]=await Promise.all(['agent','admin'].map(s.login));
  const first=await s.review(await s.propose(example),a);
  const second=await s.review(await s.propose({...example,externalRef:'ref-b'}),b);
  assert.equal([...first.related,...second.related].some(r=>r.sameTitle),false);
  const responses=await Promise.all([s.decide(first,a),s.decide(second,b)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409]);
  const loser=responses.findIndex(r=>r.status===409);
  const actor=[a,b][loser];
  const refreshed=await s.review([first,second][loser].id,actor);
  assert.equal(refreshed.related[0].sameTitle,1);
  assert.equal(refreshed.related[0].sameRequester,0);
  assert.equal(await s.count('surf_incident_proposals',"state='created'"),1);
  await ok(await s.decide(refreshed,actor,'reject'));
});

test('Teams prioritizes active work, shows definitive refusals and retains an uncertain attempt',chrome,async t=>{
  const s=await site(t,'alpha',{intake:true,channelDemo:true});
  const [owner,agent]=await Promise.all(['requester','agent'].map(s.login));
  const {ticket}=await ok(await s.call('tickets',owner,{title:'VPN の相談',description:'接続できない',
    topic:'network',intakeVersion:'1',impact:2,urgency:2}));
  await visit(t,s,'requester',async({click,until,evaluate,el})=>{
    await click('#main [data-action=new-ticket]');
    await until("Boolean(document.querySelector('#dialog')?.open) && !!"+el('#create-ticket [name=channel]'));
    await evaluate(`(()=>{
      const original=window.fetch;
      window.requests=[];
      window.fetch=async(...args)=>{
        if (String(args[0]).endsWith('/teams-cases')) {
          const data=await (await original(...args)).json();
          const current=data.cases.find(c=>c.id===${JSON.stringify(ticket.id)});
          data.cases=[1,2,3].map(number=>({...current,number,id:'done-'+number,title:'終了済み',
            status:number===1?'open':'resolved',incident_state:'resolved'})).concat(current);
          return Response.json(data);
        }
        if(String(args[0]).endsWith('/channel-replies')) {
          window.requests.push(JSON.parse(args[1].body));
          if (window.refuse) return Response.json({message:'REJECTED-'+window.refuse},{status:window.refuse});
        }
        return original(...args);
      };
      const fields=document.querySelector('#create-ticket').elements;
      fields.channel.value='teams';
      fields.channel.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until('!!'+el('[data-case]'));
    assert.equal(await evaluate(el('[data-case]')+'.dataset.case'),ticket.id);
    assert.ok(await evaluate('!!'+el('[data-teams-open]')));
    await evaluate(`(()=>{
      const field=document.querySelector('#create-ticket').elements.description;
      field.value='その後も同じです';
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await until('!!'+el('[data-teams-review]'));
    assert.equal(await evaluate("document.querySelectorAll('[data-teams-review]').length"),1);
    const pending="Object.keys(localStorage).filter(k=>k.startsWith('surf.teams.pending.')).length";
    for (const code of [400,403,404,503]){
      await evaluate('window.refuse='+code);
      await click('[data-teams-review]');
      await click('[data-teams-confirm]');
      if(code===503) break;
      await until('!!'+el('[data-teams-rejected]'));
      assert.ok(await evaluate(el('#create-ticket button[type=submit]')+'.disabled'));
      assert.equal(await evaluate('!!'+el('[data-teams-confirm]')),false);
      assert.equal(await evaluate(pending),0);
      assert.equal(await evaluate(el('#create-ticket .form-error')+'.innerText'),'REJECTED-'+code);
      await click('[data-teams-refresh]');
    }
    await until(el('[data-teams-failure]')+'?.hidden===false');
    assert.ok(await evaluate(el('#create-ticket button[type=submit]')+'.disabled'));
    assert.equal(await evaluate(pending),1);
    await evaluate('window.refuse=0');
    await click('[data-teams-confirm]');
    await until('!!'+el('[data-reply-source]'));
    const attempts=await evaluate('window.requests');
    assert.deepEqual(attempts[3],attempts[4]);
    assert.equal(new Set(attempts.map(a=>a.messageId)).size,4);
  });
  const path='tickets/'+ticket.id;
  await ok(await s.call(path+'/accept',agent,{}));
  assert.equal((await ok(await s.call(path+'/assist',agent))).status,'ineligible');
  assert.equal((await ok(await s.call(path,owner))).replies.length,1);
});

test('the portal owner can prepare a first private suggestion from the UI after assistance resumes',chrome,async t=>{
  const s=await site(t,'alpha',{intake:true});
  const [user,agent]=await Promise.all(['requester','agent'].map(s.login));
  const mode=(v,value)=>s.db.prepare("INSERT INTO assist_modes(version,mode,created_at) VALUES(?,?,?)")
    .bind(v,value,new Date().toISOString()).run();
  const {ticket}=await ok(await s.call('tickets',user,{title:'Firefox のエラー',description:'ファイルを開くとエラーが出ます。',
    topic:'app',application:'Firefox',intakeVersion:'1',impact:1,urgency:1}));
  await mode(2,'paused');
  const path='tickets/'+ticket.id;
  await ok(await s.call(path+'/accept',agent,{}));
  await mode(3,'normal');
  await visit(t,s,'agent',async({click,until,evaluate,el})=>{
    await evaluate("location.hash="+JSON.stringify('#ticket/'+ticket.id));
    await click('[data-assist-provider=local]');
    await until('!!'+el('[data-assist-question]'));
    assert.match(await evaluate(el('[data-assist-question]')+'.innerText'),/文言や番号/);
    assert.equal(await evaluate(el('#reply [name=body]')+'.value'),'');
    assert.equal(await evaluate("document.querySelectorAll('[data-assist-provider]').length"),0);
  });
  assert.equal((await ok(await s.call(path,user))).replies.length,0);
});
