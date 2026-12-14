import {publish,toggle,open,stay} from './policy-auto-fixture.mjs';

export const facility={title:'ゲストハウスの利用期間',description:'期間を教えてください。',kind:'incident'};
export const routes=[{groupId:'platform',keywords:['ビデオカメラ']}];
export async function configure(api,patch={}) {
  const {version}=await api('admin','assist/escalation');
  return api('admin','assist/escalation',{version,provider:'local',routes,policyFollowUp:true,...patch},'PUT');
}
export async function prepare(api) {
  const cam=await publish(api);
  const hotel=await publish(api,stay,{code:'STAY',title:'宿泊施設規程'});
  await toggle(api,cam);
  await toggle(api,hotel);
  await configure(api);
  return {cam,hotel};
}
export const input=(row,outcome)=>({version:row.ticket.version,replyId:row.replies[0].id,outcome});
export const answer=(api,row,outcome)=>api('requester',row.path+'/assist/outcome',input(row,outcome));

export async function seed(api) {
  const {cam,hotel}=await prepare(api);
  const cases=[];
  for(const [label,fields,decision] of [
    ['返納場所の解決確認',{}],['利用期間の解決確認',facility],
    ['解決済み',{},'resolved'],['担当チームへ転送',{},'unresolved'],
    ['ヘルプデスクで受付',facility,'unresolved'],['再オープン',facility,'reopen'],
  ]) {
    const row=await open(api,fields);
    if(decision) {
      const result=await answer(api,row,decision==='reopen'?'resolved':decision);
      if(decision==='reopen') await api('requester',row.path+'/resolution',{action:'reopen',version:result.ticket.version});
    }
    cases.push({label,id:row.id});
  }
  return {cases,cam,hotel};
}
