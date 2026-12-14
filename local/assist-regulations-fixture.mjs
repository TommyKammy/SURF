import {setTimeout as wait} from 'node:timers/promises';
import {example,approval} from './policies-fixture.mjs';
import {client} from './assist-shadow-fixture.mjs';

export const quote='第十二条の二（貸出期間）\nモバイルルーターの貸出は最長7日間です。延長する場合は返却予定日の前日までにご相談ください。';
export const steps='社内ポータルで「備品の貸出」を開き、希望日と返却予定日を入力してください。';
export const inquiry={kind:'request',category:'other',impact:1,urgency:1,
  title:'モバイルルーターの貸出について',description:'出張で使う予定です。何日間借りられますか。申込みの方法も教えてください。'};

export async function publishPolicy(api,fields={},clause=quote) {
  const body='第一章　貸与品の管理\n第一節　社外利用\n第十一条（台帳）\n保管場所は別紙で定める。\n\n'+clause;
  const {targetId:id}=await api('admin','policies',{...example,title:'貸与端末運用規程',edition:'2.1',
    ai:true,bytes:Buffer.from(body).toString('base64'),...fields});
  await api('agent','policies/'+id+'/decision',await approval(api,id));
  return id;
}

export async function publishSteps(api) {
  return (await api('admin','articles',{title:'モバイルルーターの貸出手続き',body:steps,
    category:'IT/備品',publication:'publish',visibility:'company'})).targetId;
}

export async function openCase(api,fields={}) {
  const {targetId:id}=await api('requester','tickets',{...inquiry,...fields});
  const path='tickets/'+id;
  for (let n=0;n<200;n++) {
    const result=await api('agent',path+'/assist');
    if (result.status!=='pending' && result.routingNote!=='pending') return {id,path,...result};
    await wait(25);
  }
  throw Error('Timed out waiting for recommendation');
}

export async function seedRegulations(app) {
  const {api}=await client(app);
  await publishPolicy(api);
  await publishSteps(api);
  const example=await openCase(api);
  if (!example.suggestion?.policy || !example.suggestion.article) throw Error('Missing evidence');
  return example;
}
