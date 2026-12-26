import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { site, ok } from './company-helpers.mjs';

export const example={externalRef:'event-17',title:'VPN connection',description:'Synthetic outage',intakeVersion:'1',
  topic:'network',impact:2,urgency:2};
export const desk='incident-proposals';
export function client(company='alpha',name='monitor',scopes=['proposal.create','proposal.read','incident.read'],changes={}) {
  const key='surf_ext_v1_'+randomBytes(32).toString('hex'),expiresAt=Date.now()+3600000;
  const digest=createHash('sha256').update(company+':'+key).digest('hex');
  const grant={company,client:name,source:'watch',purpose:'intake',mode:'machine',enabled:true,coverage:'linked',groups:['helpdesk'],
    scopes,expiresAt,...changes};
  return {key,config:{grant,keys:[{digest,expiresAt}],perMinute:120}};
}
export async function setup(t,{company='alpha',clients=[client(company)],dir=false,...extra}={}) {
  const s=await site(t,company,{intake:true,proposals:'open',caseClients:clients.map(c=>c.config),...extra},dir);
  const machine=(suffix='',body,operation=randomUUID(),key=clients[0].key)=>fetch(s.origin+'/api/v1/external/'+desk+suffix,{
    method:body?'POST':'GET',headers:{authorization:'Bearer '+key,...(body?{'content-type':'application/json','idempotency-key':operation}:{})},
    body:body?JSON.stringify(body):undefined,
  });
  const propose=async(body=example)=> (await ok(await machine('',body))).id;
  const human=(id,cookie,action='',body)=>s.call(desk+'/'+id+(action?'/'+action:''),cookie,body);
  const review=async(id,cookie,body={})=>ok(await human(id,cookie,'review',{version:1,...body}));
  const decide=(r,cookie,action='accept')=>human(r.id,cookie,action,{version:r.version,reviewId:r.reviewId});
  const count=async (table,where='1',...args)=>s.db.prepare('SELECT count(*) n FROM '+table+' WHERE '+where).bind(...args).first('n');
  return {...s,machine,propose,human,review,decide,count,clients};
}
