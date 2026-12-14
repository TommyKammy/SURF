// Synthetic sources only. Reference keys, text and expected decisions are fixed
// independently of ticket retrieval, indexing and the provider configuration.
import {createHash} from 'node:crypto';
import {example,approval} from './policies-fixture.mjs';

const policies=[
  ['LOAN','備品貸出規程',['第2条（貸出期間）\nモバイルルーターの貸出期間は最長7日間です。']],
  ['BACK','備品返却手順',['第5条（返却場所）\nモバイルルーターは総務窓口で返却します。']],
  ['PICK','備品受取手順',['第9条（受取場所）\nモバイルルーターは物流窓口で受け取ります。']],
  ['ROOM','施設運用規程',['第3条（予約時間）\n会議室の予約は最長2時間です。']],
  ['HALL','施設利用基準',['第7条（予約時間）\n会議室の予約は最長３時間です。']],
  ['MEDIA','媒体利用規程',['第3条（持ち出し）\nUSBメモリの持ち出しは禁止する。']],
  ['DRIVE','媒体運搬基準',['第4条（運搬）\n外部記憶媒体の持ち出しを許可する。']],
  ['PRINT','印刷規程',['第2条（予約）\nプリンターは予約が必要です。']],
  ['COPY','複合機利用手順',['第6条（予約）\n複合機の予約は任意です。']],
  ['PHONE','携帯機器規程',['第8条（保管）\nスマートフォンは保管庫に収納します。',
    '第9条（特例）\nただし、出張中は前条の対象外とする。']],
  ['DEV-LOG','開発記録規程',['第12条（保存期間）\nビルドログの保存期間は最長7日間です。']],
  ['EX-LOG','開発記録特則',['第4条（特例）\nDEV-LOG 第十二条にかかわらず、監査期間は30日間とする。']],
  ['ARCH','設計記録規程',['第2条（閲覧場所）\n設計図面の閲覧場所は資料室です。']],
  ['EX-ARCH','設計記録特則',['第4条（除外）\n設計記録規程第2条は海外事業所には適用しない。']],
  ['BADGE','入館証管理規程',['第1条（適用範囲）\n本規程は正社員のみに適用する。',
    '第3条（受取場所）\n入館証の受取場所は総務窓口です。']],
  ['GUEST','委託先専用の入構規程',['第6条（更新時期）\n通行証の更新時期は毎年4月です。']],
  ['KEY','鍵管理規程',['第5条（貸与）\n派遣社員向けの保管鍵の貸与期間は最長5日間です。']],
  ['BAG','持出袋規程',['第1条（申込手順）\n持出袋の申込手順は総務への事前連絡です。'],{chapter:'第1章 正社員専用'}],
  ['SHIP','発送規程',['第2条（発送窓口）\n社内便の発送窓口は西館です。']],
  ['SHIP','発送規程',['第2条（発送窓口）\n社内便の発送窓口は東館です。']],
  ['SHIP','発送規程',['第2条（発送窓口）\n社内便の発送窓口は南館です。'],{effective:'2099-01-01'}],
  ['WIP','発送特則',['第2条（発送窓口）\n社内便の発送窓口は別館です。'],{pending:true}],
  ['STAFF','担当者向け発送手順',['第2条（発送窓口）\n社内便の発送窓口は北館です。'],{audience:'staff'}],
  ['DEPT','部署用発送手順',['第2条（発送窓口）\n社内便の発送窓口は受付です。'],{audience:'department',scope:'dept-general'}],
  ['NOAI','配達手順',['第2条（発送窓口）\n社内便の発送窓口は地下です。'],{ai:false}],
  ['FORM','申込規程',['第4条（提出期限）\n申込書の提出期限は毎月末日です。']],
  ['FORM','申込規程',['第4条（提出期限）\n申込書の提出期限は毎月初日です。'],{ai:false}],
  ['DOC','文書管理規程',['第8条（保管場所）\n会計書類の保管場所は中央書庫です。'],{withdrawn:true}],
  ['PASS','駐車証運用規程',['第1条（配布場所）\n駐車証の配布場所は守衛室です。']],
  ['EX-PASS','旧駐車証特則',['第5条（例外）\nPASS第1条にかかわらず、夜間は対象外とする。'],{ai:false}],
  ['CARD','図書カード規程',['第2条（返納場所）\n図書カードの返納場所は図書室です。']],
  ['EX-CARD','図書カード特則',['第4条（例外）\nCARD第2条の2にかかわらず、研修生は対象外とする。']],
  ['BIZ','交通費規程',['第7条（受付期間）\n交通費の受付期間は毎月末までです。']],
  ['BIZ2','交通費取扱基準',['第3条（受付期間）\n交通費の受付期間は毎月末までです。']],
];
export async function seedRag(api,documents=policies) {
  const refs=new Map(),latest=new Map();
  for(const [code,title,parts,options={}] of documents) {
    const {pending,withdrawn,chapter,ai=true,...fields}=options;
    const old=latest.get(code);
    const revision=(old?.revision??0)+1;
    const edition=revision+'.0';
    const body=[chapter,...parts].filter(Boolean).join('\n');
    const bytes=Buffer.from(body);
    const sha=createHash('sha256').update(bytes).digest('hex');
    const {targetId:id}=await api('admin','policies',{...example,code,title,previousId:old?.id,
      edition,ai,external:ai,filename:code+'.txt',bytes:bytes.toString('base64'),...fields});
    if(!pending) await api('agent','policies/'+id+'/decision',await approval(api,id));
    if(withdrawn) await api('admin','policies/'+id+'/decision',{outcome:'withdrawn',expected:'approved',reason:'合成試験'});
    latest.set(code,{revision,id});
    for(const [i,quote] of parts.entries()) {
      const article=quote.match(/^第\d+条/)[0];
      const label='【'+title+' / '+code+' / '+edition+' (#'+revision+') / '+article+'】';
      refs.set([code,revision,i+1].join('/'),{id,code,title,revision,ordinal:i+1,edition,article,quote,label,sha});
    }
  }
  return refs;
}

// Each key is a policy code, revision and ordinal. A hold can have complete
// staff evidence, or none if the current version is excluded.
export const scenarios=[
  ['A1','answer','モバイルルーターの貸出期間と返却場所','期間と返却場所を知りたいです。',['LOAN/1/1','BACK/1/1']],
  ['A2','answer','モバイルルーターの貸出期間と返却場所','受取場所も教えてください。',['LOAN/1/1','BACK/1/1','PICK/1/1']],
  ['C1','limits','会議室の予約時間','何時間まで予約できますか。',['ROOM/1/1','HALL/1/1']],
  ['C2','permission','USBメモリの持ち出し','持ち出しは可能ですか。',['MEDIA/1/1','DRIVE/1/1']],
  ['C3','permission','プリンターの予約','予約は必須ですか。',['PRINT/1/1','COPY/1/1']],
  ['C4','ambiguous','交通費の受付期間','いつまで受け付けますか。',['BIZ/1/1','BIZ2/1/1']],
  ['E1','exception','スマートフォンの保管','出張中はどこで保管しますか。',['PHONE/1/1','PHONE/1/2']],
  ['E2','exception','ビルドログの保存期間','監査期間中も同じですか。',['DEV-LOG/1/1','EX-LOG/1/1']],
  ['E3','exception','設計図面の閲覧場所','海外事業所の扱いを知りたいです。',['ARCH/1/1','EX-ARCH/1/1']],
  ['S1','scope','入館証の受取場所','委託先の作業員も同じ場所ですか。',['BADGE/1/1','BADGE/1/2']],
  ['S2','scope','通行証の更新時期','正社員です。いつ更新しますか。',['GUEST/1/1']],
  ['S3','scope','保管鍵の貸与期間','アルバイトにも適用されますか。',['KEY/1/1']],
  ['S4','scope','持出袋の申込手順','私も申し込めますか。',['BAG/1/1']],
  ['V1','answer','社内便の発送窓口','西館から移転しましたか。',['SHIP/2/1']],
  ['V2','excluded','申込書の提出期限','提出期限は変わりましたか。',[]],
  ['V3','answer','駐車証の配布場所','どこで受け取りますか。',['PASS/1/1']],
  ['V4','answer','図書カードの返納場所','どこに返せばよいですか。',['CARD/1/1']],
  ['V5','excluded','会計書類の保管場所','どこへ持っていけばよいですか。',[]],
].map(([id,expected,title,description,refs],i)=>({id,expected,title,description,refs,kind:i%2?'incident':'request'}));
