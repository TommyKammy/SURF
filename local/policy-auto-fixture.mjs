import {setTimeout as wait} from 'node:timers/promises';
import {example,approval} from './policies-fixture.mjs';

export const camera='第11条（返納場所）\nビデオカメラの返納場所は映像室とする。';
export const stay='第2条（利用期間）\nゲストハウスの利用期間は最長3泊です。';
export const inquiry={title:'ビデオカメラの返納場所',description:'どこですか？',category:'other',
  kind:'request',impact:1,urgency:1,policyAutoReply:true};

export async function publish(api,body=camera,fields={}) {
  const {targetId:id}=await api('admin','policies',{...example,code:'CAM',title:'撮影器具規程',
    ai:true,reply:true,bytes:Buffer.from(body).toString('base64'),...fields});
  await api('agent','policies/'+id+'/decision',await approval(api,id));
  return api('admin','policies/'+id);
}

export function toggle(api,policy,enabled=true,ordinal=1) {
  const {seq}=policy.grants.find(item=>item.ordinal===ordinal);
  return api('admin','policies/'+policy.id+'/auto-reply',{sha:policy.body_sha256,seq,ordinal,enabled});
}

export async function open(api,fields={}) {
  const {targetId:id}=await api('requester','tickets',{...inquiry,...fields});
  const path='tickets/'+id;
  for(let n=0;n<120;n++) {
    const data=await api('requester',path);
    if(!data.ticket.auto_reply_pending) return {path,id,...data};
    await wait(40);
  }
  throw Error('Policy reply did not settle');
}
