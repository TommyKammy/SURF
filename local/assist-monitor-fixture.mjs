import { client, configure, incident, route, settled } from './assist-shadow-fixture.mjs';

// Never make network calls from the demo. Fake usage is for rendering only.
export const simulated = {
  assist:{enabled:true,openai:'simulated-only','opencode-go':'simulated-go-only'},
  outboundService:async request=>{
    const args=await request.json();
    const sample=JSON.parse(args.messages[1].content);
    const transfer=sample.groups.length>0;
    const advice={action:transfer?'escalate':'answer',articleId:transfer?null:sample.articles[0]?.id,
      groupId:transfer?sample.groups[0].id:null,draft:'Synthetic suggestion',reason:'Synthetic example'};
    return Response.json({model:args.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(advice)}}],
      usage:{prompt_tokens:900,completion_tokens:120,prompt_tokens_details:{cached_tokens:100}}});
  },
};

export async function setupMonitor(app,provider='local',dialogue=false) {
  const {api,request}=await client(app);
  const citation=await configure(api,provider);
  const create=async (sample,version,shadow=false)=>{
    const {targetId:id}=await api('requester','tickets',{...sample,
      ...(sample===route?(provider==='local'?{}:{autoEscalation:provider}):{autoReply:provider}),
      [shadow?'shadowVersion':'limitedVersion']:version});
    await settled(app.db,id);
    return id;
  };
  const respond=async (id,outcome)=>{
    const path='tickets/'+id;
    const {ticket,replies}=await api('requester',path);
    if (!replies[0]?.auto_reply) throw Error('Expected an automatic reply');
    return api('requester',path+'/assist/outcome',{version:ticket.version,replyId:replies[0].id,outcome});
  };
  const reopen=async id=>{
    const {ticket}=await api('requester','tickets/'+id);
    return api('requester','tickets/'+id+'/resolution',{version:ticket.version,action:'reopen'});
  };
  const move=async (id,groupId)=>{
    const path='tickets/'+id;
    const {ticket}=await api('admin',path);
    return api('admin',path,{version:ticket.version,status:ticket.status,category:'other',impact:1,urgency:1,
      groupId,assigneeId:null,tags:''},'PATCH');
  };
  const example=async version=>{
    const id=await create(incident,version,true);
    await api('agent','tickets/'+id+'/replies',citation);
    return id;
  };
  const answer=await example(2);
  const transfer=await create(route,2,true);
  await move(transfer,'platform');
  const approve=(version,caseId)=>api('admin','assist/scope',{version,caseId,operation:'approve'},'PUT');
  if (dialogue) await api('admin','assist/scope',{version:2,caseId:answer,operation:'approve',dialogue:true},'PUT');
  else await approve(2,answer);
  await approve(3,transfer);
  const report=()=>api('admin','reports/monitor');
  return {api,request,create,respond,reopen,move,answer,transfer,example,approve,report};
}

export async function seedMonitor(app) {
  const setup=await setupMonitor(app,'openai');
  const {create,move,respond,reopen,example,report}=setup;
  const transfers=[];
  for (let i=0;i<3;i++) transfers.push(await create(route,4));
  await move(transfers[0],'helpdesk');
  await create(incident,4); // Still waiting. Must not dilute the response rate.
  for (let i=0;i<5;i++) {
    const id=await create(incident,4);
    await respond(id,i<3?'resolved':'unresolved');
    if (i===0) await reopen(id);
  }
  const result=await report();
  if (result.mode!=='shadow'||result.stops[0]?.reason!=='unresolved') throw Error('Expected quality fallback');
  await example(result.version);
  return setup;
}
