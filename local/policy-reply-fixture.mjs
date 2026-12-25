import {client,settled} from './assist-shadow-fixture.mjs';
import {publishPolicy} from './assist-regulations-fixture.mjs';
import {routerFAQ,revised} from './policy-impact-fixture.mjs';
import {approveAssist} from './assist-approval.mjs';

export const settings='assist/auto-reply';
export const travel={...routerFAQ,title:'TravelDesk Guide モバイル機器の手引き'};
export const inquiry={kind:'request',category:'other',impact:1,urgency:1,title:'TravelDesk Guide',description:'使い方を教えてください。'};
export async function setupReplySafety(app,provider='local'){
  const tools=await client(app);
  const {api}=tools;
  const policy=await publishPolicy(api);
  const {targetId:id}=await api('admin','articles',travel);
  const {targetId:other}=await api('admin','articles',{...travel,title:'PaperDesk PD405',body:'アプリで印刷先を選択してください。'});
  const articles=[{id,version:1,keyword:'TravelDesk'},{id:other,version:1,keyword:'PaperDesk'}];
  if(provider!=='local') await approveAssist(api,provider,['reply']);
  await api('admin',settings,{version:1,provider,articles},'PUT');
  const change=(fields={},text=revised)=>publishPolicy(api,{previousId:policy,edition:'2.2',...fields},text);
  const open=async(fields={})=>{
    const {targetId}=await api('requester','tickets',{...inquiry,autoReply:provider,...fields});
    const result=await settled(app.db,targetId);
    return {...result,path:'tickets/'+targetId,...await api('requester','tickets/'+targetId)};
  };
  return {...tools,id,other,policy,articles,change,open};
}

export async function repair(api,id,body) {
  const item=(await api('agent','policies/impact')).items.find(i=>i.id===id);
  const {targetId}=await api('agent','policies/impact',{id,token:item.token});
  const path='desk/article-drafts/'+targetId;
  let version=1;
  if(body) await api('agent',path,{version:version++,body},'PATCH');
  await api('agent',path+'/submit',{version:version++,reviewerId:'admin'});
  await api('admin',path+'/review',{version,decision:'approve'});
}
