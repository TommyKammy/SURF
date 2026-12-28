import { deniedTarget, field, forbidden, integer, invalid, json } from './http.js';
import { damaged, eligible, hash, staff } from './policy-access.js';
import { clausePath, fold, splitClauses } from './policy-clauses.js';
import { activeActor, rows, statement, type Context } from './store.js';

type Ref={id:string;ordinal:number;code:string;revision:number;sha:string;article:string};
type Choice={id:string;ordinal:number};
const actor=`${activeActor} AND ${eligible('u')} AND ${staff}`;
const matched=`l.original=json_extract(x.value,'$.id') AND l.original_ordinal=json_extract(x.value,'$.ordinal')
  AND l.original_sha=json_extract(x.value,'$.sha')`;

// Repeat the eligibility check in the transaction that saves or publishes.
export const validLinks=(links:string)=>`NOT EXISTS (SELECT 1 FROM json_each(${links}) x
  WHERE NOT EXISTS (SELECT 1 FROM policy_link_targets l WHERE ${matched}))`;
export const draftLinkGate=` AND (d.policy_links='[]' OR (${eligible('u')} AND ${staff} AND ${validLinks('d.policy_links')}))`;
export const saveLinkGate=` AND (json_array_length(?)=0 OR (${eligible('u')} AND ${staff} AND ${validLinks('?')}))`;

export function linkInput(value:unknown):Choice[]|undefined {
  if(value===undefined) return;
  if(!Array.isArray(value)||value.length>8) return invalid('根拠条文は8件まで指定できます。');
  const seen=new Set<string>();
  return value.map(x=>{
    if(!x || typeof x!=='object' || Object.keys(x).some(k=>!['id','ordinal'].includes(k))) return invalid('根拠条文を確認してください。');
    const id=field(x.id,'規程',36,36),ordinal=integer(x.ordinal,1,999999);
    const key=id+':'+ordinal;
    if(seen.has(key)) return invalid('根拠条文が重複しています。');
    seen.add(key);
    return {id,ordinal};
  });
}

type Doc={id:string;code:string;revision:number;sha:string;title:string;body:string};
async function document(ctx:Context,id:string) {
  const doc=await statement(ctx,`SELECT h.*,v.body FROM policy_linkable h JOIN policy_versions v ON v.id=h.id
    JOIN users u ON ${actor} WHERE h.id=?`,ctx.actor.id,id).first<Doc>();
  if(!doc) return deniedTarget('現行の参照可能な条文を選び直してください。');
  if(await hash(new TextEncoder().encode(doc.body))!==doc.sha) return damaged();
  return {...doc,parts:splitClauses(doc.body)};
}

async function resolve(ctx:Context,choices:Choice[]) {
  const docs=new Map<string,Awaited<ReturnType<typeof document>>>();
  const refs:Ref[]=[];
  for(const {id,ordinal} of choices) {
    if(!docs.has(id)) docs.set(id,await document(ctx,id));
    const doc=docs.get(id)!;
    const part=doc.parts[ordinal-1];
    // Same message as an unavailable policy; the policy itself is allowed here.
    if(!part) return invalid('現行の参照可能な条文を選び直してください。');
    refs.push({id,ordinal,code:doc.code,revision:doc.revision,sha:doc.sha,article:part.article});
  }
  return JSON.stringify(refs);
}

export async function saveLinks(ctx:Context,input:Choice[]|undefined,base?:{id:string;version:number}) {
  if(input) return resolve(ctx,input);
  if(!base) return '[]';
  return await statement(ctx,'SELECT policy_links FROM article_versions WHERE article_id=? AND version=?',
    base.id,base.version).first<string>('policy_links')??'[]';
}

// Staff metadata stays out of list, portal, provider and reply payloads.
export async function showLinks(ctx:Context,source:{article:string;version:number}|{draft:string}) {
  if(ctx.actor.role==='requester') return {};
  const draft='draft' in source;
  const links=await rows<{ref:string;id:string|null;ordinal:number;revision:number;title:string}>(statement(ctx,
    `SELECT x.value AS ref,l.id,l.ordinal,l.revision,l.title
      FROM ${draft?'article_drafts':'article_versions'} k JOIN users u ON ${actor}
      JOIN json_each(k.policy_links) x LEFT JOIN policy_link_targets l ON ${matched}
      WHERE ${draft?'k.id=? AND (k.author_id=u.id OR k.reviewer_id=u.id)':'k.article_id=? AND k.version=?'}
      ORDER BY x.key`,ctx.actor.id,...draft?[source.draft]:[source.article,source.version]));
  if(!links.length) return {};
  return {policyLinks:links.map(({ref,id,ordinal,revision,title})=>{
    const original:Ref=JSON.parse(ref);
    return {id:original.id,ordinal:original.ordinal,code:original.code,revision:original.revision,
      article:original.article,current:id?{id,ordinal,revision,title}:null};
  })};
}

export async function policyLinkList(ctx:Context,url:URL) {
  if(ctx.actor.role==='requester') return forbidden();
  const page=integer(Number(url.searchParams.get('page')??1),1,100000);
  if(url.searchParams.get('stale')==='1') {
    const items=await rows(statement(ctx,`SELECT k.article_id AS id,k.version,k.title,group_concat(DISTINCT issue.code) AS codes
      FROM articles a JOIN article_versions k ON k.article_id=a.id AND k.version=a.published_version
      JOIN article_policy_issues issue ON issue.article_id=k.article_id AND issue.version=k.version
      JOIN users u ON ${actor} WHERE k.visibility='company' GROUP BY k.article_id,k.version
      ORDER BY k.title,k.article_id LIMIT 11 OFFSET ?`,ctx.actor.id,(page-1)*10));
    return json({items:items.slice(0,10),more:items.length>10});
  }
  const q=fold(field(url.searchParams.get('q')??'','検索語',100,0));
  const hits=await rows<Choice>(statement(ctx,`SELECT h.id,c.ordinal FROM policy_linkable h
    JOIN policy_clauses c ON c.version_id=h.id AND c.body_sha256=h.sha JOIN users u ON ${actor}
    WHERE instr(lower(h.code),?) OR instr(c.heading,?) OR instr(c.content,?)
    ORDER BY h.code,c.ordinal LIMIT 11 OFFSET ?`,ctx.actor.id,q,q,q,(page-1)*10));
  const items=[];
  let doc:Awaited<ReturnType<typeof document>>|undefined;
  for(const {id,ordinal} of hits.slice(0,10)) {
    if(!doc || doc.id!==id) doc=await document(ctx,id);
    const part=doc.parts[ordinal-1];
    if(!part) return damaged();
    const text=doc.body.slice(part.start,part.end);
    if(![doc.title,doc.code,clausePath(part),text].some(s=>fold(s).includes(q))) return damaged();
    items.push({id,ordinal,code:doc.code,revision:doc.revision,title:doc.title,article:part.article,
      excerpt:text.length>150?text.slice(0,150)+'…':text});
  }
  return json({items,more:hits.length>10});
}
