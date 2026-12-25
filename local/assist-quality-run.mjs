import { setTimeout as wait } from 'node:timers/promises';
import { scenarios, dialogueScores } from './assist-dialog-suite.mjs';
import { start } from './runtime.mjs';
import { approveAssist } from './assist-approval.mjs';
import { models, efforts, articles, routes, suite, classify, summarize, usageOf } from './assist-quality-suite.mjs';

// Isolated Worker. Only a fixed synthetic case can cross this boundary.
// The Worker gets a dummy credential and cannot choose the real endpoint.
export async function evaluate(provider, transport, mode='intake') {
  const dialogue=mode==='dialogue';
  const paired=dialogue || mode==='direct';
  const external = provider !== 'local';
  if (!Object.hasOwn(models, provider) || external !== Boolean(transport)) throw Error('Invalid evaluation mode');
  let current, violation;
  const results=[];
  const outboundService = async request => {
    try {
      const body = await request.json();
      const data = JSON.parse(body.messages[1].content);
      if (!external || !current || current.called || body.model!==models[provider] || body.reasoning_effort!==efforts[provider]
        || (paired && (!current.allowed || data.groups.length || data.articles.length!==1
          || data.articles[0].id!==current.allowed || data.kind!==current.kind || data.category!=='other'))
        || current.title!==data.title || current.description!==data.description
        || !data.articles.every(a=>articles.some(b=>a.id===b.id && a.title===b.title && a.body===b.body && a.version===b.version))
        || !data.groups.every(g=>routes.some(r=>r.groupId===g.id))) {
        violation=true;
        return new Response(null,{status:403});
      }
      const target=current;
      target.called=true;
      const response = await transport(request,body);
      target.http = response.status;
      if (response.ok) {
        const value=await response.clone().json();
        target.usage = usageOf(provider,value.usage);
      }
      return response;
    } catch {
      return new Response(null,{status:502});
    }
  };
  const {mf,db,url:{origin}}=await start({outboundService, assist:external ? {enabled:true,[provider]:'trial-placeholder'} : undefined});
  let cookie;
  async function post(path,body,method='POST') {
    const res=await fetch(origin+'/api/v1/'+path, {method, body:JSON.stringify(body),headers:{
      origin,cookie:cookie ?? '', 'content-type':'application/json','idempotency-key':crypto.randomUUID(),
    }});
    if (!res.ok) throw Error(path+' HTTP '+res.status);
    if (path==='local/login') cookie=res.headers.get('set-cookie').split(';')[0];
    return res.json();
  }
  try {
    await db.batch([
      db.prepare("INSERT INTO support_groups(id,name) VALUES ('apps','アプリ開発チーム')"),
      db.prepare("INSERT INTO memberships(user_id,group_id) VALUES ('agent','apps')"),
      ...articles.flatMap(a=>[
        db.prepare('INSERT INTO articles(id,current_version,published_version) VALUES(?,1,1)').bind(a.id),
        db.prepare(`INSERT INTO article_versions(article_id,version,title,category,body,visibility,author_id,created_at)
          VALUES(?,1,?,'IT/開発',?,'company','admin',?)`).bind(a.id,a.title,a.body,new Date().toISOString()),
      ]),
    ]);
    await post('local/login',{persona:'admin'});
    if (external) {
      const adminApi = (_who, path, body, method) => post(path, body, method ?? 'GET');
      await approveAssist(adminApi, provider, paired ? ['reply'] : ['reply', 'routing']);
    }
    await post('assist/escalation',{version:1,provider:paired?'local':provider,routes},'PUT');
    await post('assist/auto-reply',{version:1,provider,articles:articles.map(({id,version,keyword})=>({id,version,keyword}))},'PUT');
    await post('local/login',{persona:'requester'});
    for (const {id,title,description,expected,patch,questions,turns,outcome} of paired?scenarios:suite) {
      const planned=dialogue?questions:[];
      const asked=[], answers=[];
      const allowed=articles.find(a=>a.code===expected)?.id;
      current={title,description,called:false,usage:null,http:null,kind:patch?.kind,allowed:planned.length?null:allowed};
      const startMs=performance.now();
      const {targetId}=await post('tickets',{title,description,category:'other',kind:'incident',impact:1,urgency:1,
        autoReply:provider,autoEscalation:external && !paired ? provider : undefined,dialogue:dialogue?true:undefined,...patch});
      const query=db.prepare(`SELECT t.group_id,t.status,s.first_response_at,d.state AS dialog,d.step,d.question,r.id AS replyId,
        (SELECT count(*) FROM replies WHERE ticket_id=t.id) replies,
        (h.id IS NOT NULL) moves,h.to_group_id destination,
        r.article_id,r.article_version,r.visibility,r.body,r.author_id,
        (a.state<>'ready' OR coalesce(j.state='failed',0) OR coalesce(g.state='failed',0)) failed
        FROM tickets t JOIN ticket_sla s ON t.id=s.ticket_id
        JOIN ticket_assist_runs a ON a.ticket_id=t.id
        LEFT JOIN assist_reply_jobs j ON j.ticket_id=t.id LEFT JOIN assist_routing_jobs g ON g.ticket_id=t.id
        LEFT JOIN assist_dialogs d ON d.ticket_id=t.id
        LEFT JOIN assist_escalations h ON h.ticket_id=t.id LEFT JOIN replies r ON r.ticket_id=t.id
        WHERE t.id=? AND a.state<>'pending' AND (d.state='asking' OR (coalesce(j.state,'') NOT IN ('pending','running')
          AND coalesce(g.state,'') NOT IN ('pending','running')))`).bind(targetId);
      let row;
      do {
        row=await query.first();
        if (row?.dialog==='asking') {
          if (!dialogue || asked.length>=2 || row.step!==asked.length+1) throw Error('Invalid question sequence '+id);
          const turn=turns[asked.length] ?? {action:'human',answer:''};
          asked.push(row.question);
          const payload=typeof turn==='string'?{answer:turn}:turn;
          answers.push(payload.answer);
          current.description=answers.join('\n')+'\n'+description;
          current.allowed=asked.length===planned.length?allowed:null;
          await post('tickets/'+targetId+'/assist/dialog',{action:'answer',version:1,step:row.step,...payload});
          row=null;
          continue;
        }
        if (row) break;
        await wait(current.called ? 60 : 10);
      } while (performance.now()-startMs < 36000);
      if (!row || violation) throw Error('Incomplete or unexpected request in '+id);
      const {called,usage,http}=current;
      const actual=classify(row);
      const ms=Math.round(performance.now()-startMs);
      const reported=actual===expected && row.replyId ? outcome : null;
      if (reported && reported!=='unanswered') {
        const result=await post('tickets/'+targetId+'/assist/outcome',{version:2,replyId:row.replyId,outcome:reported});
        if (result.ticket.assist_followup.outcome!==reported) throw Error('Outcome not recorded '+id);
      }
      results.push({id,expected,actual,called,usage,http,ms,...(paired?{questions:asked,planned,outcome:reported}: {})});
      current=null;
    }
  } finally {
    await mf.dispose();
  }
  return {provider,model:models[provider],effort:efforts[provider] ?? null,results,summary:{...summarize(results),...(paired?dialogueScores(results):{})}};
}
