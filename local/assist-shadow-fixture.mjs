import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from './assist-fixture.mjs';
import { approveAssist } from './assist-approval.mjs';

export const incident = { title:fixture.title, description:fixture.description,
  kind:'incident', category:'other', impact:1, urgency:1 };
export const route = { ...incident, title:'BuildRunner で処理が進まない', description:'ジョブが待機したままです。調査してください。' };

export async function client(app,extra=[]) {
  const origin = app.url.origin;
  const cookies = {};
  async function request(who, path, body, method=body?'POST':'GET', key=crypto.randomUUID()) {
    return fetch(origin+'/api/v1/'+path, { method, body:JSON.stringify(body),
      headers:{ origin, cookie:cookies[who] ?? '', 'content-type':'application/json', 'idempotency-key':key } });
  }
  async function api(...args) {
    const response=await request(...args);
    if (!response.ok) throw Error(args[1]+' '+response.status+' '+await response.text());
    return response.json();
  }
  for (const persona of ['admin','requester','agent',...extra]) {
    const res=await request(persona,'local/login',{persona});
    cookies[persona]=res.headers.get('set-cookie').split(';')[0];
  }
  return {api,request};
}

export async function configure(api,provider='local') {
  const {title,body}=fixture.articles[0];
  const {targetId:id}=await api('admin','articles',{title,body,category:'IT/開発',publication:'publish',visibility:'company'});
  if (provider !== 'local') await approveAssist(api, provider, ['reply', 'routing']);
  await api('admin','assist/mode',{version:1,mode:'shadow'},'PUT');
  await api('admin','assist/auto-reply',{version:1,provider,articles:[{id,version:1,keyword:'TypeScript'}]},'PUT');
  await api('admin','assist/escalation',{version:1,provider,followUp:true,routes:[{groupId:'platform',keywords:['BuildRunner']}]},'PUT');
  return {articleId:id,articleVersion:1,body,visibility:'public'};
}

// Simulated staff act after the job finishes. The Web UI never needs access
// to this query or the pending decision.
export async function settled(db,id) {
  for (let n=0;n<200;n++) {
    const row=await db.prepare(`SELECT s.id,j.outcome AS reply,g.outcome AS routing
      FROM ticket_assist_runs s LEFT JOIN assist_reply_jobs j ON j.run_id=s.id
      LEFT JOIN assist_routing_jobs g ON g.run_id=s.id WHERE s.ticket_id=?
        AND s.state<>'pending' AND coalesce(j.state,'') NOT IN ('pending','running')
        AND coalesce(g.state,'') NOT IN ('pending','running')`).bind(id).first();
    if (row) return row;
    await wait(25);
  }
  throw Error('Intake did not finish');
}

export async function seedAssistShadow(app) {
  const {api,request}=await client(app);
  const citation=await configure(api);
  const ids=[];
  for (const [sample,action] of [
    [incident,'cite'],[route,'transfer'],[{...incident,kind:'request'},'plain'],
    [{...route,title:'BuildRunner の実行履歴が見えない'},'plain'],
    [{...incident,kind:'request',title:'共有デスクの利用方法',description:'席の予約手順を教えてください。'},'plain'],
    [{...incident,title:'TypeScript の初期設定で TS2307'},'wait'],
  ]) {
    const {targetId:id}=await api('requester','tickets',{...sample,autoReply:'local',shadowVersion:2});
    ids.push(id);
    await settled(app.db,id);
    const path='tickets/'+id;
    if (action==='transfer') {
      const {ticket}=await api('admin',path);
      await api('admin',path,{version:ticket.version,status:ticket.status,category:sample.category,
        impact:1,urgency:1,groupId:'platform',assigneeId:null,tags:''},'PATCH');
    } else if (action!=='wait') {
      await api('agent',path+'/replies',action==='cite'?citation:{visibility:'public',body:'状況を確認します。ご利用の環境をお知らせください。'});
    }
  }
  return {api,request,ids,citation};
}
