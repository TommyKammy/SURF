import { neighbors, vectorAllowed, vectorText, type Ranking } from './policy-vectors.js';
import { choice, field, invalid, json } from './http.js';
import { current, damaged, from, hash, policyFrom } from './policy-access.js';
import { clausePath, fold, splitClauses, type Clause } from './policy-clauses.js';
import { rows, statement, type Context } from './store.js';

const indexed = policyFrom('JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256 CROSS JOIN terms t');
const synonyms = [
  ['紛失','なくした','無くした','紛失した','紛失時','lost'],
  ['パスワード','password','パスワード忘れ'],
  ['多要素認証','二要素認証','2段階認証','二段階認証','mfa','2fa'],
  ['スマートフォン','スマホ','smartphone'],
  ['パソコン','pc','コンピューター'],
  ['私物端末','個人端末','byod'],
  ['在宅勤務','テレワーク','リモートワーク'],
  ['usbメモリ','usbメモリー','usbドライブ'],
  ['情報漏洩','情報漏えい','情報流出'],
  ['ウイルス','ウィルス','ウイルス感染'],
  ['電子メール','メール','email','e-mail'],
];

export function policyWords(q:string) {
  return [q,...(synonyms.find(group=>group.includes(q)) ?? []).filter(w=>w!==q)];
}

type Document = {
  id:string; code:string; edition:string; title:string; revision:number;
  body:string; body_sha256:string; effective:string; semantic:number;
};

function excerpt(text:string, matches:string[]) {
  // Slice only the original, never the normalised text. Prefer an exact
  // surface match and keep surrogate pairs intact at both boundaries.
  const lower=text.toLowerCase();
  const positions=matches.map(word=>lower.indexOf(word)).filter(n=>n>=0);
  let start=Math.max(0,(positions.length ? Math.min(...positions) : 0)-48);
  if (/[\uDC00-\uDFFF]/.test(text.charAt(start))) start--;
  let end=Math.min(text.length,start+180);
  if (/[\uD800-\uDBFF]/.test(text.charAt(end-1))) end--;
  return (start?'…':'')+text.slice(start,end)+(end<text.length?'…':'');
}

export async function searchPolicies(ctx:Context,url:URL,embeddings?:Fetcher) {
  const mode=choice(url.searchParams.get('mode') ?? 'hybrid',['hybrid','keyword'] as const);
  const query=fold(field(url.searchParams.get('q'),'検索語',120));
  const terms=[...new Set(query.split(' '))];
  const page=Number(url.searchParams.get('page') ?? 1);
  if (!Number.isSafeInteger(page) || page<1 || page>100000) return invalid('ページ番号を確認してください。');
  if (terms.length>6 || terms.some(w=>!w || w.length>80)) return invalid('検索語は各80文字以内、6語までです。');
  const ranking:Ranking=mode==='hybrid' ? await neighbors(ctx.db,ctx.actor.id,query,false,embeddings)
    : {engine:'keyword',hits:[]};
  const candidates=ranking.hits.map(({id,ordinal,score})=>({id,ordinal,score}));
  const groups=terms.map(policyWords);
  const words=groups.flatMap((group,i)=>group.map((word,n)=>({i,word,bonus:n===0?8:0})));
  // A synonym is an alternative within one group. Every group must match
  // the SAME clause. Resolve publication and audience before scoring/paging.
  const hits=await rows<{id:string;ordinal:number;literal:number;similarity:number}>(statement(ctx,`WITH terms AS (
      SELECT json_extract(value,'$.i') AS term,json_extract(value,'$.word') AS word,
             json_extract(value,'$.bonus') AS bonus FROM json_each(?)
    ), scores AS (
      SELECT v.id,v.code,c.ordinal,t.term,max(t.bonus+CASE
        WHEN instr(c.heading,t.word)>0 THEN 5
        WHEN instr(c.content,t.word)>0 THEN 3 ELSE 1 END) AS score
      ${indexed}
      AND ${current}
      AND (instr(c.heading,t.word)>0 OR instr(c.content,t.word)>0
        OR instr(lower(v.code),t.word)>0)
      GROUP BY v.id,c.ordinal,t.term
    ), combined AS (
      SELECT id,code,ordinal,sum(score) AS literal,0 AS similarity FROM scores
        GROUP BY id,code,ordinal HAVING count(*)=?
      UNION ALL
      SELECT v.id,v.code,json_extract(candidate.value,'$.ordinal'),0,json_extract(candidate.value,'$.score')
        ${policyFrom("JOIN json_each(?) candidate ON v.id=json_extract(candidate.value,'$.id')")}
        AND ${current} AND ${vectorAllowed}
    ) SELECT id,ordinal,max(literal) AS literal,max(similarity) AS similarity
      FROM combined GROUP BY id,code,ordinal
      ORDER BY max(literal)>0 DESC,max(literal)+max(similarity)*2 DESC,code,ordinal LIMIT 11 OFFSET ?`,
    JSON.stringify(words),ctx.actor.id,terms.length,JSON.stringify(candidates),ctx.actor.id,(page-1)*10));
  if (!hits.length) return json({items:[],more:false,engine:ranking.engine});
  // Fetch each version at most once. Neither a stale search row nor a
  // management/review exception may supply any of the response text.
  const ids=[...new Set(hits.slice(0,10).map(hit=>hit.id))];
  const docs=await rows<Document>(statement(ctx,`SELECT v.id,v.code,v.title,v.edition,v.revision,
    v.effective,v.body,v.body_sha256,(${vectorAllowed}) AS semantic ${from} AND ${current}
    AND v.id IN (SELECT value FROM json_each(?))`,ctx.actor.id,JSON.stringify(ids)));
  const verified=new Map<string,{doc:Document;parts:Clause[]}>();
  for (const doc of docs) {
    if (await hash(new TextEncoder().encode(doc.body))!==doc.body_sha256) return damaged();
    verified.set(doc.id,{doc,parts:splitClauses(doc.body)});
  }
  const items=[];
  for (const hit of hits.slice(0,10)) {
    const source=verified.get(hit.id);
    if (!source) continue;
    const {doc,parts}=source;
    const clause=parts[hit.ordinal-1];
    if (!clause) return damaged();
    const text=doc.body.slice(clause.start,clause.end);
    const haystack=[clausePath(clause),text,doc.title,doc.code].map(fold).join('\n');
    const matches=groups.map(group=>group.find(word=>haystack.includes(word)));
    if (hit.literal && matches.some(word=>!word)) return damaged();
    const vector=ranking.hits.find(row=>row.id===doc.id && row.ordinal===hit.ordinal);
    if (hit.similarity && (!doc.semantic || !vector || doc.body_sha256!==vector.sha || vectorText(text)!==vector.content)) return damaged();
    const matched=matches.filter((word):word is string=>!!word);
    items.push({id:doc.id,code:doc.code,title:doc.title,edition:doc.edition,revision:doc.revision,
      effective:doc.effective,body_sha256:doc.body_sha256,clause,excerpt:excerpt(text,matched),
      match:hit.literal ? (hit.similarity?'hybrid':'keyword') : 'semantic',
      synonyms:matches.filter((word,i)=>word && word!==terms[i])});
  }
  return json({items,more:hits.length>10,engine:ranking.engine});
}
