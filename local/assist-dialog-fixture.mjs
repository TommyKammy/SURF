import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from './assist-fixture.mjs';
import { client, incident } from './assist-shadow-fixture.mjs';
import { approveAssist } from './assist-approval.mjs';

export const vague = {...incident,title:'作業中にエラーが出ます',description:'初回の作業で先に進めません。',dialogue:true};
export async function setupDialogue(app,provider='local') {
  const {api,request}=await client(app);
  const {title,body}=fixture.articles[0];
  const {targetId:id}=await api('admin','articles',{title,body,category:'IT/開発',publication:'publish',visibility:'company'});
  if (provider !== 'local') await approveAssist(api, provider, ['reply']);
  await api('admin','assist/auto-reply',{version:1,provider,articles:[{id,version:1,keyword:'TypeScript'}]},'PUT');
  await api('admin','assist/escalation',{version:1,provider:'local',followUp:true,
    routes:[{groupId:'platform',keywords:['BuildRunner','TypeScript']}]},'PUT');
  return {api,request,...dialogueClient(api,provider),id};
}

export function dialogueClient(api,provider,limitedVersion) {
  async function open(extra={}) {
    const {targetId}=await api('requester','tickets',{...vague,autoReply:provider,limitedVersion,...extra});
    const path='tickets/'+targetId;
    for(let n=0;n<120;n++){
      const {ticket}=await api('requester',path);
      if(ticket.assist_dialog) return path;
      if(!ticket.auto_reply_pending) throw Error('No dialogue: '+targetId);
      await wait(25);
    }
    throw Error('Question timed out');
  }
  const send=(path,step,answer,extra={},key)=>api('requester',path+'/assist/dialog',
    {step,version:1,action:'answer',answer,...extra},'POST',key);
  return {open,send};
}
