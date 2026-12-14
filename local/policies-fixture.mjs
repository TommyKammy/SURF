import { client } from './assist-shadow-fixture.mjs';

export const example = {
  code:'IT-001', title:'IT セキュリティ標準書', edition:'1.0', owner:'情報システム部',
  classification:'internal', audience:'company', effective:'2026-01-01', reviewer:'agent',
  filename:'IT-001.md', bytes:Buffer.from('# 第1条　目的\n会社貸与端末の管理を定める。\n\n# 第2条　紛失時の連絡\n紛失に気づいた時点で IT 窓口に連絡する。').toString('base64'),
};

export async function approval(api,id) {
  const {source,body_sha256}=await api('agent','policies/'+id);
  return {outcome:'approved',sha256:source.sha256,bodySha256:body_sha256};
}

export async function seedPolicies(app) {
  const {api}=await client(app);
  const {targetId:id}=await api('admin','policies',example);
  await api('agent','policies/'+id+'/decision',await approval(api,id));
  const {targetId:pending}=await api('admin','policies',{...example,previousId:id,edition:'1.1',
    bytes:Buffer.from(Buffer.from(example.bytes,'base64').toString()+'\n\n# 第3条　返却\n異動時は貸与元に返却する。').toString('base64')});
  return {id,pending};
}

export async function seedPolicySearch(app) {
  const {api}=await client(app);
  const docs=[
    ['IT-002','モバイル端末管理規程',`第１章　端末管理
第一節　貸与品
（利用者の範囲）
第十一条　貸与品は登録された利用者が使用する。

第十二条の二（紛失の届出）
スマートフォンを紛失した場合は、端末管理窓口に届け出る。

第二章　返却
第十三条　返却の際は貸与番号を確認する。`],
    ['IT-003','社外勤務規程',`第1章　在宅勤務
第1条　利用申請
社外勤務の開始前に利用を申請する。

第2条　本人確認
在宅勤務で業務システムを利用する場合、多要素認証を使用する。`],
  ];
  for (const [code,title,text] of docs) {
    const {targetId:id}=await api('admin','policies',{...example,code,title,filename:code+'.txt',bytes:Buffer.from(text).toString('base64')});
    await api('agent','policies/'+id+'/decision',await approval(api,id));
  }
}
