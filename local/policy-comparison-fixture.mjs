import {client} from './assist-shadow-fixture.mjs';
import {openCase,publishPolicy} from './assist-regulations-fixture.mjs';

export const returnClause='第三条（返却場所）\nモバイルルーターは最終利用日の業務終了までに本社の備品窓口へ返却します。';
export const extra={code:'IT-002',title:'備品返却手順'};
export const combined={title:'モバイルルーターの貸出期間と返却場所',description:'出張のために借ります。期間と返却場所を教えてください。'};
export const conflict={title:'会議室の予約について',description:'会議室は何時間まで予約できますか。'};
export const exception={title:'プリンターの予約について',description:'利用する場合の予約の手順を教えてください。'};
export const reservation='第五条（予約時間）\n会議室の予約は最長2時間とする。';

export async function seedComparison(app) {
  const {api}=await client(app);
  await publishPolicy(api);
  await publishPolicy(api,extra,returnClause);
  await publishPolicy(api,{code:'FAC-01',title:'施設利用規程'},reservation);
  await publishPolicy(api,{code:'FAC-02',title:'会議室運用基準'},reservation.replace('2時間','3時間'));
  await publishPolicy(api,{code:'OFF-01',title:'印刷機器の利用規程'},
    '第四条（予約）\n共用プリンターの利用には予約が必要です。\n第六条（例外）\nただし、受付のプリンターは予約不要とします。');
  const cases=[];
  for(const fields of [combined,conflict,exception]) cases.push(await openCase(api,fields));
  return cases;
}
