import {client} from './assist-shadow-fixture.mjs';
import {publishPolicy,quote} from './assist-regulations-fixture.mjs';

export const routerFAQ={title:'モバイルルーターの貸出期間',category:'IT/備品',body:'ポケットWi-Fiは最長7日間借りられます。\n返却は備品窓口にお願いします。',publication:'publish',visibility:'company'};
export const revised=quote.replace('7日間','14日間');
export async function seedImpact(app,all=true) {
  const tools=await client(app),{api}=tools;
  const publish=async fields=>(await api('admin','articles',{...routerFAQ,...fields})).targetId;
  const article=await publish({});
  const before=await publishPolicy(api);
  const policy=await publishPolicy(api,{previousId:before,edition:'2.2'},revised);
  if(all) {
    const printer='第四条（共用プリンター）\n共用プリンターの利用には予約が必要です。';
    const room='第六条（会議室の予約）\n会議室は受付の台帳で予約する。';
    const scope={code:'FAC-02',title:'オフィス設備利用規程'};
    const base=await publishPolicy(api,scope,printer+'\n'+room);
    await publishPolicy(api,{...scope,previousId:base,edition:'3.0'},printer+'\nただし、受付のプリンターは予約不要とします。');
    await publish({title:'共用プリンターを使うには',body:'共用プリンターの利用には予約が必要です。'});
    await publish({title:'会議室の予約方法',body:'会議室は受付の台帳で予約する。'});
    await publish({title:'貸出期間の最新案内',body:'モバイルルーターの貸出は最長14日間です。'});
  }
  return {...tools,article,before,policy};
}
