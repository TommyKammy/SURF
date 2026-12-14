import {client} from './assist-shadow-fixture.mjs';
import {publishPolicy} from './assist-regulations-fixture.mjs';
import {travel} from './policy-reply-fixture.mjs';

export const links='policies/links';
export const rule='第十二条（申込窓口）\n手続きは庶務課が受け付けます。';
export const change=rule.replace('庶務課','総務課');
export const guide={...travel,title:'TravelDesk Guide 利用ガイド',body:'トップ画面で「新規予約」を開き、利用日を選択してください。'};
export const ref=(id,ordinal=2)=>({id,ordinal});
export async function seedLinks(app,revise=true) {
  const tools=await client(app);
  const {api}=tools;
  const create=(fields,text=rule)=>publishPolicy(api,{title:'出張手続規程',code:'TR-024',...fields},text);
  const policy=await create({});
  const article=async (title,ordinal)=>(await api('admin','articles',{...guide,title,policyLinks:[ref(policy,ordinal)]})).targetId;
  const id=await article(guide.title,2);
  const other=await article('PaperDesk PD405',1);
  const articles=[{id,version:1,keyword:'TravelDesk'},{id:other,version:1,keyword:'PaperDesk'}];
  await api('admin','assist/auto-reply',{version:1,provider:'local',articles},'PUT');
  const update=(fields={},text=change)=>create({previousId:policy,edition:'2.2',...fields},text);
  const next=revise?await update():null;
  return {...tools,policy,id,other,next,articles,update};
}
