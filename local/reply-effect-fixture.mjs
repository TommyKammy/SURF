import {seed as baseline,input} from './reply-quality-fixture.mjs';
import {camera,open,publish,toggle} from './policy-auto-fixture.mjs';
import {travel,settings} from './policy-reply-fixture.mjs';
import {answer} from './policy-followup-fixture.mjs';

export const comparison='reports/reply-effect?replyId=';
export const evaluate='assist/reply-evaluation';
export const revised={...travel,version:1,body:travel.body+'\n窓口では貸出番号をお知らせください。'};
export const rating=({replyId,preview},verdict='better')=>({replyId,preview,verdict});

export async function seed(app,approve=true) {
  const setup=await baseline(app);
  const {read,record,api,id,articles,open:ask}=setup;
  const {entries}=await read();
  const article=entries.find(r=>r.source==='article'),policy=entries.find(r=>r.source==='policy');
  await record(input(article));
  await record(input(policy));
  const inspect=r=>api('admin',comparison+r.replyId);
  await api('admin','articles/'+id,revised,'PATCH');
  const cam=await publish(api,'第1条（目的）\n撮影用備品の管理について定める。\n\n'+camera.replace('映像室','放送室'),
    {previousId:policy.sourceId,edition:'2.0'});
  if(approve) {
    await api('admin',settings,{version:2,provider:'local',articles:[{...articles[0],version:2},articles[1]]},'PUT');
    await toggle(api,cam,true,2);
    for(let n=0;n<5;n++) {
      await answer(api,await ask(),'resolved');
      await answer(api,await open(api),'resolved');
    }
  }
  return {...setup,article,policy,cam,inspect};
}
