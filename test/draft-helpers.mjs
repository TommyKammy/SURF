import {site,ok} from './company-helpers.mjs';
import {client} from './proposal-helpers.mjs';
import {additionalForms} from '../local/phase3-catalog.mjs';

export const itemId='trial-laptop', path='request-drafts';
export const scopes=['catalog.read','draft.create','draft.read','request.read'];
export const policy={client:'monitor',itemId,mode:'open',fields:['device','delivery','start'],
  recipients:[{ref:'r-001',userId:'requester',department:'総務'}]};
export const input={externalRef:'pc-712',itemId,revision:1,recipientRef:'r-001',answers:{device:'model-A',delivery:'手渡し'}};
export const answers={subject:'佐藤 美咲',phone:'000-1111',device:'model-B',start:'2029-01-03',delivery:'手渡し'};
export async function drafts(t,{clients=[client('alpha','monitor',scopes)],persist=false,publish=true,...options}={}) {
  const s=await site(t,'alpha',{intake:true,caseClients:clients.map(c=>c.config),requestDrafts:[policy],...options},persist);
  const [admin,user,boss]=await Promise.all(['admin','requester','manager'].map(s.login));
  const form=additionalForms().find(f=>f.itemId===itemId);
  const post=(url,body,method)=>s.call(url,admin,body,method).then(ok);
  const revise=async(update={},expectedRevision=1)=>{
    const {itemId,...fields}=form;
    const {draft}=expectedRevision ? await post('catalog-designer/'+itemId+'/draft',
      {...fields,...update,version:0,baseRevision:expectedRevision},'PUT') : await post('catalog-designer',form);
    await post('catalog-designer/'+itemId+'/publish',{draftVersion:draft.version,expectedRevision});
  };
  if (publish) await revise({},0);
  function machine(url,body,key=crypto.randomUUID(),token=clients[0].key) {
    return fetch(s.origin+'/api/v1/external/'+url,{method:body?'POST':'GET',
      headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json','idempotency-key':key}:{})},
      body:body && JSON.stringify(body)});
  }
  const create=async(body=input)=>(await ok(await machine(path,body))).id;
  const human=(id,suffix='',body,key,cookie=user)=>s.call(path+'/'+id+suffix,cookie,body,body?'POST':'GET',key);
  const review=async(id,body={revision:1,answers})=>{
    const {reviewId,revision,answers:values}=await ok(await human(id,'/review',body));
    return {reviewId,revision,answers:values};
  };
  const read=id=>machine(path+'/'+id).then(ok);
  const count=(table,where='1',...args)=>s.db.prepare('SELECT count(*) n FROM '+table+' WHERE '+where).bind(...args).first('n');
  return {...s,admin,user,boss,clients,machine,create,human,review,read,count,form,revise};
}
