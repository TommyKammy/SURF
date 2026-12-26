// A machine identity is scoped to one company. Never copy a report credential
// or take a caller's identity from a query parameter.
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { externalPurposes, isExternalPurpose } from '../src/external-purposes.ts';

const validId = value => typeof value==='string' && /^[a-z][a-z0-9-]{1,31}$/.test(value);
const exact = (obj,fields) => obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===fields.length && fields.every(key=>Object.hasOwn(obj,key));
const unique = values => Array.isArray(values) && values.length>0 && new Set(values).size===values.length;
const expiry = value => Number.isSafeInteger(value) && value>0;
const purposeList = externalPurposes.join('、');
function clientLabel(grant) {
  return typeof grant?.client==='string' && validId(grant.client) ? grant.client : '不明';
}
function checkPurpose(grant) {
  const label = clientLabel(grant);
  if (!grant || typeof grant!=='object' || Array.isArray(grant)
      || !Object.hasOwn(grant,'purpose') || grant.purpose===undefined || grant.purpose===null || grant.purpose==='') {
    throw new Error(`SURF_CASE_CLIENTS のクライアント「${label}」に目的（purpose）がありません。${purposeList} のいずれかを指定してください。`);
  }
  if (!isExternalPurpose(grant.purpose)) {
    throw new Error(`SURF_CASE_CLIENTS のクライアント「${label}」の目的（purpose）は ${purposeList} のいずれかを指定してください。`);
  }
}

export function caseClientsFor(company, clients=[]) {
  const invalid = () => { throw new Error('Invalid SURF_CASE_CLIENTS'); };
  if (!Array.isArray(clients) || clients.length>32) invalid();
  const ids=new Set(), digests=new Set();
  for (const client of clients) {
    if (!exact(client,['grant','perMinute','keys'])) invalid();
    const {grant:g,perMinute,keys}=client;
    if (!g || typeof g!=='object' || Array.isArray(g)) invalid();
    checkPurpose(g);
    const delegated=g.mode==='delegated';
    if (!exact(g,['company','client','source','purpose','enabled','mode','coverage','groups','scopes','expiresAt',...(delegated?['viewerId']:[])])
        || g.company!==company || ![g.company,g.client,g.source].every(validId) || ids.has(g.client)
        || typeof g.enabled!=='boolean' || (!delegated && g.mode!=='machine') || !['group','linked'].includes(g.coverage)
        || !unique(g.scopes) || g.scopes.some(s=>!['incident.read','request.read','proposal.read','proposal.create','catalog.read','draft.create','draft.read'].includes(s))
        || (delegated && (typeof g.viewerId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(g.viewerId)
          || g.scopes.some(s=>!['incident.read','request.read'].includes(s))))
        || !unique(g.groups) || g.groups.length>100
        || g.groups.some(id=>typeof id!=='string' || !/^[a-z0-9-]{1,80}$/.test(id))
        || !expiry(g.expiresAt) || !Number.isInteger(perMinute) || perMinute<1 || perMinute>600
        || !Array.isArray(keys) || keys.length<1 || keys.length>2) invalid();
    ids.add(g.client);
    for (const [i,key] of keys.entries()) {
      if (!exact(key,['digest','expiresAt']) || typeof key.digest!=='string' || !/^[a-f0-9]{64}$/.test(key.digest)
          || digests.has(key.digest) || !expiry(key.expiresAt) || (i && key.expiresAt>=keys[0].expiresAt)) invalid();
      digests.add(key.digest);
    }
  }
  return clients;
}

export async function issueCaseClient(grant,perMinute,output) {
  if (grant.expiresAt<=Date.now()) throw new Error('Expected a future expiration');
  const token='surf_ext_v1_'+randomBytes(32).toString('hex');
  const digest=createHash('sha256').update(grant.company+':'+token).digest('hex');
  const [client]=caseClientsFor(grant.company,[{grant,perMinute,keys:[{digest,expiresAt:grant.expiresAt}]}]);
  await writeFile(output,token,{flag:'wx',mode:0o600});
  return client;
}

if (import.meta.main) {
  const [company,client,source,coverage,groups,scopes,purpose,expiryText,quota,output,viewerId]=process.argv.slice(2);
  checkPurpose({client,purpose});
  const expiresAt=Date.parse(expiryText);
  if (!expiry(expiresAt) || new Date(expiresAt).toISOString()!==expiryText.replace(/Z$/,'.000Z')) {
    throw new Error('Use UTC YYYY-MM-DDTHH:MM:SSZ');
  }
  const issued=await issueCaseClient({company,client,source,coverage,groups:groups.split(','),scopes:scopes.split(','),
    purpose,enabled:true,expiresAt,...(viewerId===undefined?{mode:'machine'}:{mode:'delegated',viewerId})},Number(quota),output);
  console.log(JSON.stringify([issued]));
}

// The client may never choose a SURF user, department or an arbitrary item.
export function draftPolicies(clients, policies=[]) {
  const invalid=()=>{ throw new Error('Invalid SURF_REQUEST_DRAFTS'); };
  if (!Array.isArray(policies) || policies.length>32) invalid();
  const seen=new Set();
  for (const p of policies) {
    if (!exact(p,['client','itemId','mode','fields','recipients']) || p.itemId!=='trial-laptop'
      || seen.has(p.client) || !clients.some(c=>c.grant.client===p.client && c.grant.mode==='machine')
      || !['open','paused'].includes(p.mode) || !unique(p.fields)
      || p.fields.some(name=>!['device','start','delivery'].includes(name))
      || !Array.isArray(p.recipients) || !p.recipients.length || p.recipients.length>100) invalid();
    seen.add(p.client);
    const refs=new Set();
    for (const r of p.recipients) {
      if (!exact(r,['ref','userId','department']) || typeof r.ref!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(r.ref)
        || refs.has(r.ref) || typeof r.userId!=='string' || !/^[a-z0-9-]{1,80}$/.test(r.userId)
        || typeof r.department!=='string' || !r.department.trim() || r.department.length>80) invalid();
      refs.add(r.ref);
    }
  }
  return policies;
}
