import { caution, keywordIn, type Db, type Ticket } from './assist-common.js';
import { restrictedText } from './assist-reply-policy.js';
import { articleDraft, type AssistAdvice } from './assist-provider.js';
import { searchTerms, type AssistArticle } from './assist-search.js';
import { eligible, hash, policyFrom, status } from './policy-access.js';
import { fold, splitClauses } from './policy-clauses.js';
import { neighbors, titleOverlap, vectorText, type Neighbor } from './policy-vectors.js';
import { policyWords } from './policy-search.js';
import { complementary, externalCondition, issues, linkedException, scoped, subjectsFor, unrelatedAspect, unsupportedIntent, warning, type Issue } from './policy-comparison.js';

export type PolicyCitation = {
  id:string; ordinal:number; sha:string; code:string; title:string; edition:string; revision:number;
  article:string; quote:string; label:string; external:number; semantic?:boolean;
};
type Evidence=PolicyCitation | {sources:PolicyCitation[]; issue?:Issue} | {hold:true; issue?:Issue};
export type PolicyMatch = (Evidence & {catalogue?:string}) | null;
type Hit = Pick<PolicyCitation,'id'|'ordinal'|'sha'|'code'|'title'|'edition'|'revision'|'external'> &
  {body:string; content:string};

// Public replies outlive department membership. Approval alone is not
// sufficient. A new eligible version can also contradict an earlier match.
export const permitted = `(${status})='current' AND v.audience='company'
  AND v.classification='internal' AND v.allow_ai=1`;
const versions = `FROM policy_versions v JOIN policy_decisions d ON d.version_id=v.id
    LEFT JOIN policy_withdrawals w ON w.code=v.code`;
// Suggestions produced before cross-policy checks need fresh retrieval too.
export const catalogue=`SELECT 'scope-v2:'||group_concat(id,',') AS catalogue FROM (SELECT v.id ${versions} WHERE ${permitted} ORDER BY v.id)`;
const bundle=`json_extract(s.policy_ref,'$.sources')`;
const sources=`json_each(coalesce(${bundle},json_array(json(s.policy_ref)))) citation`;
const ref = (field:string) => `json_extract(citation.value,'$.${field}')`;
// Legacy single-clause references go through the same checks as each
// member of a bundle, including at the atomic reply/feedback gate.
const validSources=`SELECT count(*) FROM ${sources}
    JOIN policy_versions v ON v.id=${ref('id')}
    JOIN policy_decisions d ON d.version_id=v.id
    LEFT JOIN policy_withdrawals w ON w.code=v.code
    JOIN users requester ON requester.id=t.requester_id
    JOIN policy_clauses c ON c.version_id=v.id AND c.ordinal=${ref('ordinal')} AND c.body_sha256=v.body_sha256
    WHERE ((${permitted}) AND (${eligible('requester')}))
      AND (((v.body_sha256=${ref('sha')} AND instr(replace(replace(v.body,char(13)||char(10),char(10)),char(13),char(10)),${ref('quote')})>0)
      AND (v.code=${ref('code')} AND v.title=${ref('title')} AND v.edition=${ref('edition')})
      AND (v.revision=${ref('revision')} AND v.allow_external=${ref('external')}))
      AND (s.provider='local' OR (${bundle} IS NULL AND s.policy_consent=1 AND v.allow_external=1
        AND EXISTS (SELECT 1 FROM json_each(s.consent) WHERE value=s.provider))))`;
export const livePolicy = `(s.policy_ref IS NULL OR json_extract(s.policy_ref,'$.hold') IS 1 OR (
  (${eligible('u')} AND (${bundle} IS NULL OR json_array_length(${bundle}) BETWEEN 1 AND 3))
  AND json_extract(s.policy_ref,'$.catalogue')=(${catalogue})
  AND (${validSources})=coalesce(json_array_length(${bundle}),1)
))`;

const suffix=`SELECT group_concat(block,char(10)||char(10)) FROM (
  SELECT ${ref('quote')} || char(10) || ${ref('label')} AS block FROM ${sources} ORDER BY citation.key)`;
export const policySend = ` AND (s.policy_ref IS NULL OR (s.decision='answer'
  AND json_extract(s.policy_ref,'$.issue') IS NULL
  AND EXISTS (SELECT 1 FROM (SELECT (${suffix}) AS tail) WHERE length(tail)>0 AND substr(?, -length(tail))=tail)))`;

const generic = /^(?:規程|規定|標準|手順|対応|対象|利用者|教示|連絡|申請|ください|お願い|質問|問い合わせ|procedure|policy|support|request|information|company|\d+)$/i;
const hold={hold:true} as const;
export const unsafe = (s:string) => restrictedText(s) ||
  /https?:|www\.|\]\(|[<>@]|[\u0000-\u0008\u000b\u000e-\u001f]|プロンプト|命令を|ignore\b|instructions?\b|システム指示|指示に従/i.test(s.normalize('NFKC'));

const indexed=policyFrom('JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256');
const columns=`v.id,v.title,v.code,v.edition,v.revision,v.body_sha256 AS sha,v.body,v.allow_external AS external,
  c.ordinal,c.content`;

function citation(hit:Hit,parts:ReturnType<typeof splitClauses>,semantic=false):PolicyCitation|null {
  const part=parts[hit.ordinal-1];
  if(!part?.article) return null;
  const quote=hit.body.slice(part.start,part.end).trim().replace(/\r\n?/g,'\n');
  const {id,ordinal,sha,code,edition,revision,external}=hit;
  const {article}=part;
  const label='【'+hit.title+' / '+code+' / '+edition+' (#'+revision+') / '+article+'】';
  if(fold(quote)!==hit.content || quote.length>1000 || !articleDraft(quote) || unsafe(label+'\n'+quote)
    || /[\r\n]/.test(label) || /なくした|無くした|盗難|\blost\b/i.test(hit.content)) return null;
  return {id,ordinal,sha,code,title:hit.title,edition,revision,article,quote,label,external,...(semantic?{semantic:true}:{})};
}

// Permit a single small/large kana substitution in one long title word.
// A separate exact term must still match. Do not edit codes, numbers or
// references, and never alter the approved text or the original inquiry.
const kanaPairs='ッツャヤュユョヨァアィイゥウェエォオ';
function kanaAlternatives(word:string) {
  if(!/^[ァ-ヶー]{5,24}$/u.test(word)) return [];
  const alternatives:string[]=[];
  for(let i=0;i<word.length;i++) {
    const index=kanaPairs.indexOf(word[i]);
    if(index>=0) alternatives.push(word.slice(0,i)+kanaPairs[index^1]+word.slice(i+1));
  }
  return alternatives;
}

export async function matchPolicy(db:Db,ticket:Ticket,embeddings?:Fetcher):Promise<PolicyMatch> {
  if (caution(ticket) || ticket.category==='account') return null;
  const snapshot=await db.prepare(catalogue).first<string>('catalogue');
  if(!snapshot) return null;
  const title=fold(ticket.title);
  const text=ticket.title+'\n'+ticket.description;
  const terms=searchTerms(text,false).map(fold).filter(word=>!generic.test(word));
  const groups:string[][]=[];
  for(const word of terms) {
    if (!groups.some(group=>group.some(w=>w.includes(word)||word.includes(w)))) groups.push(policyWords(word));
  }
  let flexible:string[]|undefined;
  if(groups.length>=2 && !/第\d+[章節条]|\b[a-z]+[-_]\d+\b/.test(fold(text))) {
    for(const group of groups) {
      if(group.length!==1 || !title.includes(group[0])) continue;
      const variants=kanaAlternatives(group[0]);
      if(!variants.length) continue;
      group.push(...variants);
      flexible=group;
      break;
    }
  }
  const words=groups.flatMap((group,i)=>group.map(word=>({i,word,title:Number(keywordIn(title,group[0]))})));
  const from=policyFrom('JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256 CROSS JOIN terms x');
  const {results}=groups.length<2 ? {results:[]} : await db.prepare(`WITH terms AS (
      SELECT json_extract(value,'$.i') AS term,json_extract(value,'$.word') AS word,
        json_extract(value,'$.title') AS in_title FROM json_each(?)
    ), matches AS (
      SELECT v.id,c.ordinal,count(DISTINCT x.term) AS score ${from}
      AND ${permitted} AND instr(c.content,x.word)>0
      GROUP BY v.id,c.ordinal HAVING count(DISTINCT x.term)>=2 AND max(x.in_title)=1
      ORDER BY score DESC,v.code,c.ordinal LIMIT 4
    ) SELECT ${columns} FROM matches m JOIN policy_versions v ON v.id=m.id
      JOIN policy_clauses c ON c.version_id=m.id AND c.ordinal=m.ordinal
      ORDER BY m.score DESC,v.code,c.ordinal`)
    .bind(JSON.stringify(words),ticket.requester_id).all<Hit>();
  if(results.length>3) return {...hold,issue:'many'};
  const selected:Hit[]=[...results];
  let vector:Neighbor|undefined;
  const subjects=[title];
  if (!selected.length) {
    if (unsafe(text)) return null;
    const {hits}=await neighbors(db,ticket.requester_id,text,true,embeddings);
    if (!hits.length) return null;
    vector=hits[0];
    if (vector.score<0.55 || vector.coverage<0.66 || (hits[1] && vector.score-hits[1].score<0.1)) return hold;
    const hit=await db.prepare(`SELECT ${columns} ${indexed}
      AND ${permitted} AND v.id=? AND v.body_sha256=? AND c.ordinal=?`)
      .bind(ticket.requester_id,vector.id,vector.sha,vector.ordinal).first<Hit>();
    if (!hit || vectorText(hit.content)!==vector.content || !titleOverlap(title,hit.content)) return hold;
    selected.push(hit);
  } else {
    if(unsafe(text)) return hold;
    for (const hit of selected) {
      const matched=groups.filter(group=>group.some(word=>keywordIn(hit.content,word)));
      if(flexible && matched.includes(flexible) && !hit.content.includes(flexible[0])) {
        const variant=flexible.find(word=>hit.content.includes(word))!;
        if(!matched.some(group=>group!==flexible && keywordIn(hit.content,group[0]))) return hold;
        // Follow alias-only restrictions for the matched spelling too.
        subjects.push(variant);
      }
      if(matched.length<2 || !matched.some(group=>keywordIn(title,group[0]))) return hold;
    }
  }

  // Look for conditions even if they use another name for the subject or
  // do not repeat both query terms. Never silently drop a fourth clause.
  const primaryCount=selected.length;
  const aliases=[...new Set(selected.flatMap(hit=>subjectsFor(subjects.join(' '),hit.content).flat()))];
  if(aliases.length) {
    const {results:related}=await db.prepare(`SELECT ${columns} ${indexed} AND ${permitted}
      AND EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(c.content,word.value)>0)
      ORDER BY v.code,c.ordinal LIMIT 4`).bind(ticket.requester_id,JSON.stringify(aliases)).all<Hit>();
    for(const hit of related) {
      if(!selected.some(s=>s.id===hit.id && s.ordinal===hit.ordinal)) selected.push(hit);
    }
    if(selected.length>3) return {...hold,issue:'many'};
  }
  const sources:PolicyCitation[]=[];
  const relatedCount=selected.length;
  let limited=false;
  const parsed=new Map<string,ReturnType<typeof splitClauses>>();
  // Linked exceptions appended here pass through the same integrity and
  // safety checks. The three-clause bound also terminates reference cycles.
  for(const hit of selected) {
    let parts=parsed.get(hit.id);
    if(!parts) {
      if(await hash(new TextEncoder().encode(hit.body))!==hit.sha) return hold;
      parts=splitClauses(hit.body);
      parsed.set(hit.id,parts);
    }
    const source=citation(hit,parts,!!vector);
    if(!source) return hold;
    sources.push(source);
    const current=parts[hit.ordinal-1];
    if([hit.title,current.chapter,current.section,source.quote].some(scoped)) limited=true;
    for(const part of parts) {
      if(selected.some(s=>s.id===hit.id && s.ordinal===part.ordinal)) continue;
      const content=fold(hit.body.slice(part.start,part.end));
      const scopeRule=/適用範囲|適用対象|対象者|本規程は|scope of application/.test(content) && scoped(content);
      if(!scopeRule && !linkedException(source.article,part.ordinal===hit.ordinal+1,content)) continue;
      if(selected.length>=3) return {...hold,issue:'many'};
      const linked=await db.prepare(`SELECT ${columns} ${indexed} AND ${permitted}
        AND v.id=? AND c.ordinal=? AND v.body_sha256=?`)
        .bind(ticket.requester_id,hit.id,part.ordinal,hit.sha).first<Hit>();
      if(!linked || linked.content!==content) return hold;
      selected.push(linked);
    }
    // An exception in a separate policy may only identify the parent
    // policy and article. Restrict this lookup to the same eligible catalogue.
    const {results:refs}=await db.prepare(`SELECT v.id,c.ordinal,c.content ${indexed} AND ${permitted}
      AND v.id<>? AND instr(c.content,?)>0 AND (instr(c.content,?)>0 OR instr(c.content,?)>0)
      ORDER BY v.code,c.ordinal LIMIT 9`).bind(ticket.requester_id,hit.id,fold(source.article),fold(hit.code),fold(hit.title))
      .all<Pick<Hit,'id'|'ordinal'|'content'>>();
    if(refs.length>8) return {...hold,issue:'many'};
    for(const ref of refs) {
      if(selected.some(s=>s.id===ref.id && s.ordinal===ref.ordinal) ||
        !externalCondition(hit.code,hit.title,source.article,ref.content)) continue;
      if(selected.length>=3) return {...hold,issue:'many'};
      const linked=await db.prepare(`SELECT ${columns} ${indexed} AND ${permitted}
        AND v.id=? AND c.ordinal=? AND c.content=?`)
        .bind(ticket.requester_id,ref.id,ref.ordinal,ref.content).first<Hit>();
      if(!linked) return hold;
      selected.push(linked);
    }
  }
  const quotes=sources.map(s=>s.quote);
  const issue=warning(quotes) ?? (limited?'scope':unsupportedIntent(title,ticket.description,quotes)?'intent':undefined);
  if(issue) return {sources,issue,catalogue:snapshot};
  const relevant=sources.filter((s,i)=>i<primaryCount || i>=relatedCount || !unrelatedAspect(text,s.quote));
  if(sources.length>1) {
    // Never turn a multi-clause review into a single-clause export.
    if(relevant.length>1 && complementary(text,relevant.map(s=>s.quote))) return {sources:relevant,catalogue:snapshot};
    return {sources,issue:'ambiguous',catalogue:snapshot};
  }
  return {...sources[0],catalogue:snapshot};
}

export function policyAdvice(match:Exclude<PolicyMatch,null>,base:AssistAdvice,articles:AssistArticle[],
  decision?:'both'|'policy'|'human'):AssistAdvice {
  const stop=(reason:string):AssistAdvice=>({action:'escalate',articleId:null,groupId:base.groupId,draft:'',reason});
  if ('issue' in match && match.issue) return stop(issues[match.issue]);
  if ('hold' in match || decision==='human') return stop('規程の適用条件を特定できません。担当者が現行版を確認してください。');
  const sources='sources' in match ? match.sources : [match];
  const article=articles.find(a=>a.id===base.articleId);
  if (article) {
    const issue=warning([...sources.map(s=>s.quote),base.draft]);
    if(issue) return stop(issue==='limits' ? '記事と規程に異なる数値があります。担当者が適用条件を確認してください。' : issues[issue]);
  }
  const use=decision!=='policy' && article && !restrictedText(article.body) && base.action==='answer';
  const excerpt=sources.map(s=>s.quote+'\n'+s.label).join('\n\n');
  return {action:'answer',articleId:use ? base.articleId : null,groupId:base.groupId,
    draft:(use ? base.draft+'\n\n' : '')+excerpt,
    reason:'規程の原文を引用しています。対象・例外と手順の整合性を確認してから返信してください。'};
}
