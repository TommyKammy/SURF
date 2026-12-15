// Phase 3 pilot. Only publish to a fresh, disposable company demo that this
// process creates. No tenant credentials or identity provider are involved.
import {pathToFileURL} from 'node:url';
import {start} from './runtime.mjs';
import {publishAdditionalForms} from './phase3-catalog.mjs';

export const pilotApprovals={
  approvers:['service-owner','manager','alternate-manager'],
  managerAlternates:['service-owner','alternate-manager'],
};

const text=(key,label)=>({key,label,type:'text',maxLength:160,required:true});
const date=(key,label)=>({key,label,type:'date',required:true});
const subject=text('subject','対象者');
const end=date('end','終了日');
const items=[
  {itemId:'contract-start',title:'委託者ID発行',fields:[
    subject,text('dept','所属部署'),text('supervisor','Supervisor'),date('start','利用開始希望日'),end,
    {key:'pesv',label:'PESV完了確認',type:'checkbox',required:true,approvalOnly:true}]},
  {itemId:'contract-end',title:'委託者ID解除',fields:[subject,text('target','対象ID'),end,text('reason','申請理由')]},
];

export async function publishContractors(post,{identity=false}={}) {
  for(const item of items) {
    const {draft}=await post('catalog-designer',{
      ...item,...(identity && item.itemId==='contract-start'?
        {fields:[...item.fields,text('target','対象ID（合成データ）')]}:{}),summary:'検証用。上長と基盤担当の承認後に作業票を発行します。実際のIDは変更しません。',
      category:'other',fulfillmentGroupId:'platform',
      workflow:{schema:'surf.catalog.workflow',schemaVersion:1,template:'multi',steps:[
        {key:'manager',title:'上長',kind:'manager'},
        {key:'platform',title:'基盤',kind:'fixed',approver_id:'platform-agent'},
      ]},
    });
    await post('catalog-designer/'+item.itemId+'/publish',{draftVersion:draft.version,expectedRevision:0});
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const full=process.argv.includes('--catalog');
  const {url,mf,db}=await start({port:0,persist:false,company:{
    ...(full ? {intake:true,channelDemo:true,proxies:{agent:['requester']},
      noticeTemplates:{
        'ticket.created':{subject:'【受付】{number} {title}',body:'お問い合わせを受け付けました。\n{number} の進捗を見る {link}'},
        'ticket.reply.public':{subject:'【公開返信】{number}',body:'新しい返信があります。\n{title}\n{link}'},
        'ticket.status.changed':{subject:'【進捗】{number}',body:'対応状況が変わりました。\n{title}\n{link}'},
      },catalogProxies:{agent:['requester']},catalogOwners:{
      'trial-zoom':{'*':'lg-agent'},'trial-box':{'*':'cs-agent'},
      'trial-folder':{Finance:'lg-agent',Sales:'cs-agent'},
      'trial-mailbox':{Finance:'lg-agent',Sales:'cs-agent'},
      'trial-mailing-list':{Finance:'lg-agent',Sales:'cs-agent'},
    }} : {}),
    entraLinks:{employee:'requester',boss:'manager',alternate:'service-owner',platform:'platform-agent'},
    id:'contractor-demo',mode:'demo',contractorDemo:true,
    ...(full ? pilotApprovals : {approvers:['service-owner','manager'],managerAlternates:['service-owner']}),
  }});
  let cookie='';
  const post=async(path,body,method='POST')=>{
    const response=await fetch(new URL('/api/v1/'+path,url),{
      method,redirect:'error',headers:{origin:url.origin,cookie,'content-type':'application/json',
        'idempotency-key':crypto.randomUUID()},body:JSON.stringify(body),
    });
    if(!response.ok) throw new Error(path+' '+response.status);
    if(path==='local/login') cookie=response.headers.get('set-cookie').split(';')[0];
    return response.json();
  };
  try {
    await post('local/login',{persona:'admin'});
    await publishContractors(post,{identity:true});
    if (full) {
      await publishAdditionalForms(post);
      // Complete the synthetic managed PC's register for physical inventory.
      const pc=await db.prepare("SELECT id,version FROM assets WHERE asset_tag='PC-DEMO-01'").first();
      await post('assets/'+pc.id,{version:pc.version,location:'東京 5F',os:'Windows 11',
        equipment:{kind:'pc',product:'検証用PC',department:'総務'}},'PATCH');
      for (const [kind,name] of [['pc','検証用PC'],['mobile','検証用スマートフォン'],['peripheral','検証用ディスプレイ']]) {
        await post('assets',{assetTag:'LOAN-'+kind.toUpperCase()+'-01',name,category:'device',
          groupId:'helpdesk',location:'検証倉庫',equipment:{kind,product:name,department:'IT'}});
      }
      const {targetId}=await post('assets',{assetTag:'SPARE-PC-01',name:'検証用代替PC',category:'device',
        groupId:'helpdesk',location:'検証倉庫',equipment:{kind:'pc',product:'検証用PC',department:'IT'}});
      await post('assets/'+targetId+'/contracts',{kind:'lease',name:'検証用リース',contact:'検証用窓口',
        expiresOn:new Date(Date.now()+15*86400000+9*3600000).toISOString().slice(0,10)});
      await db.prepare(`INSERT OR IGNORE INTO delivery_preferences(user_id,kind,email,slack,teams,version,updated_at)
        SELECT 'requester',value,1,0,1,1,strftime('%FT%H:%M:%fZ','now')
        FROM json_each('["public_reply","status_change"]')`).run();
    }
    await db.prepare("DELETE FROM local_sessions WHERE user_id='admin'").run();
    if (!full) await db.prepare("DELETE FROM catalog_managers WHERE user_id='requester'").run();
    console.log(full?'23申請デモ（終了時に破棄）':'委託者申請デモ（終了時に破棄）',url.origin);
    process.once('SIGINT',()=>mf.dispose());
    process.once('SIGTERM',()=>mf.dispose());
  } catch(error) {
    await mf.dispose();
    throw error;
  }
}
