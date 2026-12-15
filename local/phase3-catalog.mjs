// Internal design candidates. IDs below are for synthetic tests only.
// Approval roles describe business intent, not production directory identities.
const common = {
  subject: '対象者', phone:'連絡先', start:'利用開始希望日', end:'終了日', address:'受取先',
  reason:'申請理由', owner:'管理者', name:'名称', device:'対象機器', target:'対象ID',
  supervisor:'Supervisor', dept:'所属部署', pesv:'PESV完了確認', app:'アプリ名',
  access:'権限・メンバー', delivery:'受取方法', license:'利用区分', scope:'解除対象',
  action:'依頼区分', equipment:'機器構成', contact:'補足連絡先',
};

function field(key) {
  const base = { key, label:common[key], required:key !== 'contact' };
  switch (key) {
    case 'start': case 'end': return {...base,type:'date'};
    case 'pesv': return {...base,type:'checkbox',approvalOnly:true};
    case 'action': return {...base,type:'select',options:['新規','変更']};
    case 'scope': return {...base,type:'select',options:['USBポート','Teams録画','その他']};
    case 'delivery': return {...base,type:'select',options:['発送','手渡し']};
    case 'address': return {...base,type:'text',maxLength:200,
      visibleWhen:{field:'delivery',operator:'equals',value:'発送'}};
    case 'equipment': return {...base,type:'multiselect',options:['PC','モバイル','周辺機器']};
    default: return {...base,type:'text',maxLength:160};
  }
}

const applications = [
  ['zoom','Zoom'], ['box','Box'], ['copilot','Microsoft Copilot'], ['teams-premium','Teams Premium'],
  ['power-bi','Power BI Pro'], ['acrobat-standard','Adobe Acrobat Standard'],
  ['acrobat-pro','Adobe Acrobat Pro'], ['photoshop','Adobe Photoshop'], ['illustrator','Adobe Illustrator'],
  ['creative-cloud','Adobe Creative Cloud（原表 CreateCloud）'], ['adobe-other','Adobe その他'], ['voiceroid','VOICEROID'],
];

const hardware = ['subject','phone','device','start','delivery','address','contact'];
const share = ['subject','phone','action','name','access','owner','reason'];
const software = ['subject','phone','start','license','reason'];
const rows = [
  ['laptop','PC貸与',hardware,'上長','窓口','在庫・発送・受領'],
  ['mobile','モバイル機器',hardware,'上長','窓口','機種・発送・受領'],
  ['peripheral','PC周辺機器',hardware,'上長','窓口','在庫・発送・受領'],
  ['starter','新入社員一括',['subject','dept','phone','start','equipment','delivery','address'],'上長','窓口','機器別の受領照合'],
  ['folder','共有フォルダ',share,'入力管理者','窓口','フォルダ権限の反映'],
  ['mailbox','共有メールボックス',share,'入力管理者','窓口','メンバー・送受信確認'],
  ['mailing-list','メーリングリスト',share,'入力管理者','窓口','メンバー照合'],
  ['exception','セキュリティ設定解除',['subject','phone','scope','device','start','end','reason'],'上長','窓口','期限と解除・復旧記録'],
  ['contract-start','委託者発行',['subject','dept','supervisor','start','end','pesv'],'上長>基盤','基盤','既存検索・発行・照合'],
  ['contract-end','委託者解除',['subject','target','end','reason'],'上長>基盤','基盤','無効化・照合'],
  ['custom-app','標準外アプリ',['subject','phone','app','device','start','reason'],'上長>オーナー>基盤','窓口','承認・配布・端末確認'],
  ...applications.map(([id,name]) => [id,name,id === 'adobe-other' ? [...software,'app'] : software,
    '上長>オーナー>基盤','基盤','ライセンスとグループ付与を照合']),
];

export const catalog = rows.map(([id,title,keys,route,group,result],i) => ({
  row:i+3, itemId:'trial-'+id, title, fields:keys.map(field), roles:route.split('>'), group, result,
}));

// Form metadata is local to the demo. It contains no tenant IDs or grants.
export function additionalForms() {
  return catalog.filter(item=>![11,12].includes(item.row)).map(item=>{
    const steps=item.roles.map((title,i)=>({
      key:'step'+i,title,...(title==='上長'?{kind:'manager'}:
        {kind:'fixed',approver_id:title==='基盤'?'platform-agent':'service-owner'}),
    }));
    const fields=item.fields.map(f=>f.key==='owner'?
      {...f,description:'資源名に対応する登録済みの管理者IDを入力してください。'}:f);
    return {itemId:item.itemId,title:item.title,fields,category:'other',
      summary:item.itemId==='trial-custom-app' ? '模擬配布の対象機器は PC-DEMO-01、アプリ名は Demo Editor です。' : '合成データ用。決裁後に作業票を発行します。確認事項：'+item.result,
      fulfillmentGroupId:item.group==='基盤'?'platform':'helpdesk',
      workflow:{schema:'surf.catalog.workflow',schemaVersion:1,template:steps.length>1?'multi':'single',steps}};
  });
}

// Templates are versioned through the normal administration API. The starter
// equipment keys match the multi-select in the disposable pilot.
function workTasks(item) {
  const names={
    'trial-starter':[['pc','PCの準備・受領'],['mobile','モバイルの準備・受領'],['peripheral','周辺機器の準備・受領']],
    'trial-exception':[['allow','対象と解除期限の照合・設定'],['restore','期限後の復旧確認']],
    'trial-custom-app':[['deploy','アプリの配布'],['verify','端末への反映確認']],
  };
  const tasks=names[item.itemId] ?? (item.fields.some(field=>field.key==='delivery') ?
    [['prepare','在庫照合・機器準備'],['handoff','引渡し・受領確認']] :
    item.fields.some(field=>field.key==='owner') ?
      [['apply','アクセス権の反映'],['verify','メンバーと権限の照合']] :
      [['license','ライセンス付与'],['verify','利用グループの照合']]);
  return tasks.map(([key,title],i)=>({key,title,groupId:item.fulfillmentGroupId,
    dueField:key==='restore'?'end':'approval',dueOffset:key==='restore'?0:i+1,
    check:'none',note:''}));
}

export async function publishAdditionalForms(post) {
  for (const form of additionalForms()) {
    const {draft}=await post('catalog-designer',form);
    await post('catalog-designer/'+form.itemId+'/publish',{draftVersion:draft.version,expectedRevision:0});
    await post('fulfillment-templates/'+form.itemId,{revision:0,tasks:workTasks(form)},'PUT');
  }
}
