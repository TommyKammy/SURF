import {client} from './assist-shadow-fixture.mjs';
import {publishPolicy} from './assist-regulations-fixture.mjs';
import {travel} from './policy-reply-fixture.mjs';

export const path='policies/reviews';
export const day=offset=>new Date(Date.now()+9*3600000+offset*86400000).toISOString().slice(0,10);
export const focus=id=>path+'?focus='+id;
export const task=(id,seq=0,assignee='agent')=>({id,seq,today:day(0),action:'request',assignee,note:'貸出条件と更新の要否を確認してください。'});

export async function seedReviews(app,assign=true) {
  const tools=await client(app);
  const {api}=tools;
  const create=(code,title,days,expires)=>publishPolicy(api,{code,title,owner:'IT',effective:day(days),expires:expires==null?null:day(expires)});
  const soon=await create('IT-023','モバイル機器貸出規程',-200,14);
  const expired=await create('IT-024','出張時の端末利用基準',-220,0);
  // Only the temporary fixture simulates the day after an approved expiry.
  await app.db.prepare('UPDATE policy_versions SET expires=? WHERE id=?').bind(day(-1),expired).run();
  const periodic=await create('IT-025','備品管理規程',-360);
  const {targetId:article}=await api('admin','articles',{...travel,body:travel.body+'\n参照規程 IT-024'});
  if(assign) await api('admin',path,task(soon));
  return {...tools,soon,expired,periodic,article};
}
