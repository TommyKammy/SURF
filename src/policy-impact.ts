import { conflict, field, forbidden, integer, json, jsonInput } from './http.js';
import { damaged, eligible, hash, staff } from './policy-access.js';
import { fold, splitClauses } from './policy-clauses.js';
import { subjectsFor, warning } from './policy-comparison.js';
import { restrictedText } from './assist-restricted.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';

type Version={id:string;effective?:string;code:string;title:string;edition:string;revision:number;sha:string;body:string};
export type Pair=Version & {previous:string;oldBody:string;oldSha:string;prior:number};
type Article={links:string;automatic:number;checked:string|null;id:string;version:number;title:string;body:string;category:string;current:number;
  draftId:string|null;draftVersion:number|null;refresh:number};
type Change={source:Omit<Pair,'body'|'oldBody'>;article:string;ordinal:number;before:string;after:string;conditional:boolean;topics:string[][];key:string};
type Reason='removed'|'exception'|'permission'|'limit'|'wording';
type Finding={change:Change;reason:Reason;excerpt:string;edit?:{from:string;to:string;body:string}};

// Also used inside the final write gate. A changed source, withdrawal or
// expiry must invalidate the entire review, including its secondary sources.
const currentSources=(refs:string)=>`NOT EXISTS (
  SELECT 1 FROM json_each(${refs}) link LEFT JOIN policy_impact_pairs pair
    ON pair.id=json_extract(link.value,'$.id') AND pair.sha=json_extract(link.value,'$.sha')
    AND pair.previous=json_extract(link.value,'$.previous') AND pair.old_sha=json_extract(link.value,'$.oldSha')
  WHERE pair.id IS NULL)`;
export const impactGate=` AND NOT EXISTS (SELECT 1 FROM policy_impact_drafts i WHERE i.draft_id=d.id AND (
    NOT (${eligible('u')}) OR NOT (${currentSources('i.sources')}) OR NOT EXISTS (
      SELECT 1 FROM article_versions base WHERE base.article_id=d.article_id AND base.version=d.base_version
        AND base.visibility='company' AND base.body<>d.body)))`;

export async function draftImpact(ctx:Context,id:string) {
  const row=await statement(ctx,`SELECT CASE WHEN ${eligible('u')} AND ${staff} AND ${currentSources('i.sources')}
    THEN i.sources END AS sources FROM policy_impact_drafts i JOIN users u ON ${activeActor}
    WHERE i.draft_id=?`,ctx.actor.id,id).first<{sources:string|null}>();
  if(!row) return null;
  const sources:Change['source'][]=row.sources ? JSON.parse(row.sources) : [];
  return {stale:!row.sources,sources:sources.map(({previous,oldSha,sha,...reference})=>reference)};
}

const digest=(text:string)=>hash(new TextEncoder().encode(text));
function clauses(body:string) {
  const result=new Map<string,{article:string;ordinal:number;text:string}>();
  for(const part of splitClauses(body)){
    if(!part.article) continue;
    const key=fold(part.article);
    if(result.has(key)) return null;
    result.set(key,{article:part.article,ordinal:part.ordinal,text:body.slice(part.start,part.end).trim()});
  }
  return result;
}
export async function changes(pair:Pair) {
  const {oldBody,body,...source}=pair;
  if(await digest(oldBody)!==pair.oldSha || await digest(body)!==pair.sha) return damaged();
  const old=clauses(oldBody),current=clauses(body);
  if(!old || !current || !old.size || !current.size) return null;
  const result:Change[]=[];
  const conditional=warning([body])==='exception';
  for(const key of new Set([...old.keys(),...current.keys()])){
    const prior=old.get(key),next=current.get(key);
    const before=prior?.text??'',after=next?.text??'';
    if(fold(before)===fold(after)) continue;
    result.push({source,article:(next??prior)!.article,ordinal:next?.ordinal??0,before,after,conditional,
      topics:subjectsFor(fold(before||after)),key});
  }
  return result;
}

// A suggestion may replace a single number only if all surrounding policy
// text is unchanged. Never replace a substring of a longer number or a date.
const amounts=/(?<![0-9.,])([0-9]+)(営業日|日間?|週間|時間|分|台|回|件|か月|ヶ月|GB|MB)(?![0-9付])/gi;
function amount(text:string) {
  const parts=[...text.matchAll(amounts)];
  return parts.length===1 ? parts[0] : null;
}
function example(text:string,index:number) {
  return text.slice(Math.max(0,index-55),index+110).trim();
}
function assess(change:Change,article:Pick<Article,'title'|'body'>,context:string):Finding|null {
  const {before,after,source}=change;
  const explicit=context.includes(source.code.toLowerCase()) && context.includes(change.key);
  const subject=change.topics.some(group=>group.some(term=>context.includes(term)));
  // Literal text also works for organisation-specific subjects outside the dictionary.
  const literal=before.split(/\r?\n/).some(s=>s.trim().length>=12 && article.body.includes(s.trim()));
  if(!explicit && !subject && !literal) return null;
  const a=amount(before),b=amount(after),where=amount(article.body);
  const stale=a && where && a[0]===where[0] && (!b || a[0]!==b[0]);
  const line=before.split(/\r?\n/).map(s=>s.trim()).find(s=>s.length>=8 &&
    !after.includes(s) && article.body.includes(s));
  const issue=warning([after,article.body]);
  const exception=warning([after])==='exception';
  if(!line && !stale && !explicit && !exception && issue!=='permission' && issue!=='limits') return null;
  // Quoting the new rule alongside obsolete numeric guidance is not a correction.
  if(after && article.body.includes(after) && issue!=='limits') return null;
  if(after && !line && !stale && !exception && !issue && b && where?.[0]===b[0]) return null;
  const reason:Reason=!after?'removed':stale && b?'limit':exception?'exception':issue==='permission'?'permission':
    stale||issue==='limits'?'limit':'wording';
  const excerpt=example(article.body,stale ? where.index! : line ? article.body.indexOf(line) : 0);
  const result:Finding={change,reason,excerpt};
  const sentence=stale ? article.body.slice(0,where.index).split(/[。！？\n]/).pop()??'' : '';
  const anchored=change.topics.some(group=>group.some(term=>fold(sentence).includes(term)));
  if(stale && anchored && !/\d/.test(article.title) && b && a[2]===b[2] && !change.conditional && !restrictedText(before+'\n'+after+'\n'+article.body)
    && before.replace(amounts,'#')===after.replace(amounts,'#') && !/[$`<>]|\]\(|https?:/i.test(article.body)
    && !/\d+年|\d+月\d+日/.test(before+article.body) && !warning([article.body]) && !warning([after])) {
    const body=article.body.replace(amounts,b[0]);
    if(body.length<=10000) result.edit={from:a[0],to:b[0],body};
  }
  return result;
}

// Review may settle a wording or exception question, but never waive a
// still-conflicting numeric limit or prohibition.
export function findingsFor(all:Change[],article:{title:string;body:string;checked?:string|null;links?:string}) {
  const links:{code:string;revision:number;article:string}[]=article.links?JSON.parse(article.links):[];
  const context=fold(article.title+'\n'+article.body);
  const checked:{id:string;article:string;sha:string}[]=article.checked ? JSON.parse(article.checked) : [];
  const findings:Finding[]=[];
  for(const change of all) {
    const linked=links.some(ref=>ref.code===change.source.code && ref.revision<change.source.revision
      && ref.article && fold(ref.article)===change.key);
    const finding=assess(change,article,context) ?? (linked ? {
      change,reason:change.after?'wording' as const:'removed' as const,excerpt:example(article.body,0),
    }:null);
    if(!finding) continue;
    if(finding.reason!=='limit' && finding.reason!=='permission' &&
      checked.some(c=>c.id===change.source.id && c.sha===change.source.sha && c.article===change.article)) continue;
    findings.push(finding);
    if(findings.length>20) break;
  }
  return findings;
}

// The second source remains after the draft itself was deleted.
export const checkedSources=`coalesce((SELECT accepted.sources FROM article_drafts prior JOIN policy_impact_drafts accepted ON accepted.draft_id=prior.id
        JOIN article_reviews r ON r.draft_id=prior.id AND r.decision='approve'
        WHERE prior.article_id=a.id AND r.published_version=k.version LIMIT 1),
        (SELECT c.sources FROM article_version_checks c WHERE c.article_id=a.id AND c.version=k.version))`;

export async function impactChanges(ctx:Context) {
  let after='',skipped=0;
  const all:Change[]=[];
  for(;;) {
    const batch=await rows<Pair>(statement(ctx,`SELECT v.id,v.code,v.title,v.edition,v.revision,v.effective,v.body_sha256 AS sha,v.body,
      old.id AS previous,old.revision AS prior,old.body AS oldBody,old.body_sha256 AS oldSha
      FROM policy_impact_pairs pair JOIN policy_versions v ON v.id=pair.id JOIN policy_versions old ON old.id=pair.previous
      WHERE v.code>? AND EXISTS (SELECT 1 FROM users u WHERE ${activeActor} AND ${staff} AND ${eligible('u')})
      ORDER BY v.code LIMIT 4`,after,ctx.actor.id));
    for(const pair of batch) {
      const diff=await changes(pair);
      if(diff) all.push(...diff); else skipped++;
      after=pair.code;
    }
    if(batch.length<4) break;
  }
  return {all,skipped};
}

async function scan(ctx:Context,only?:string,page=1) {
  const {all,skipped}=await impactChanges(ctx);
  let total=0;
  const items=[];
  let last='';
  while(all.length) {
    const articles=await rows<Article>(statement(ctx,`SELECT a.id,a.current_version AS current,k.version,k.title,k.body,k.category,
      draft.id AS draftId,draft.version AS draftVersion,
      EXISTS(SELECT 1 FROM assist_reply_policies p JOIN json_each(p.articles) ap
        WHERE p.version=(SELECT max(version) FROM assist_reply_policies) AND p.provider='local'
        AND json_extract(ap.value,'$.id')=a.id AND json_extract(ap.value,'$.version')=k.version) AS automatic,
      k.policy_links AS links,${checkedSources} AS checked,
      (draft.status IN ('draft','changes_requested') AND i.draft_id IS NOT NULL AND NOT (${currentSources('i.sources')})) AS refresh
      FROM articles a JOIN article_versions k ON k.article_id=a.id AND k.version=a.published_version
      JOIN users u ON ${activeActor}
      LEFT JOIN article_drafts draft ON draft.article_id=a.id AND draft.base_version=k.version
        AND draft.author_id=u.id AND draft.status<>'approved'
      LEFT JOIN policy_impact_drafts i ON i.draft_id=draft.id
      WHERE ${staff} AND ${eligible('u')} AND k.visibility='company'
        AND a.id>? ${only?'AND a.id=?':''} ORDER BY a.id LIMIT 50`,ctx.actor.id,last,...only?[only]:[]));
    for(const article of articles) {
      last=article.id;
      const findings=findingsFor(all,article);
      if(!findings.length) continue;
      total++;
      if(total<=(page-1)*10 || total>page*10) continue;
      const edit=findings.length===1 ? findings[0].edit : undefined;
      const refs=findings.map(({change:{source,ordinal,article},reason})=>({...source,ordinal,article,reason}));
      const token=await digest(JSON.stringify([article,refs]));
      items.push({article,findings,edit,refs,token});
    }
    if(articles.length<50 || only) break;
  }
  return {items,skipped,total};
}

export async function policyImpact(ctx:Context,url:URL) {
  if(ctx.actor.role==='requester') return forbidden();
  if(ctx.request.method==='GET') {
    const page=integer(Number(url.searchParams.get('page')??1),1,100000);
    const summary=url.searchParams.get('summary')==='1';
    const {items,skipped,total}=await scan(ctx,undefined,summary?0:page);
    const stale=await statement(ctx,`SELECT count(DISTINCT a.id) AS n FROM articles a
      JOIN article_versions k ON k.article_id=a.id AND k.version=a.published_version
      JOIN article_policy_issues i ON i.article_id=k.article_id AND i.version=k.version
      JOIN users u ON ${activeActor} WHERE k.visibility='company' AND ${eligible('u')} AND ${staff}`,ctx.actor.id).first<number>('n');
    const counts={total,skipped,...stale?{stale}:{}};
    if(summary) return json(counts);
    return json({...counts,more:total>page*10,
      items:items.map(({article,findings,token,edit})=>({
        id:article.id,title:article.title,version:article.version,token,existing:article.draftId,
        replyPaused:!!article.automatic,refresh:!!article.refresh,blocked:article.current!==article.version,
        proposal:edit ? {from:edit.from,to:edit.to} : null,
        overflow:findings.length>20,findings:findings.slice(0,20).map(({change:{source,ordinal,article,after},reason,excerpt})=>({
          id:source.id,code:source.code,revision:source.revision,prior:source.prior,ordinal,article,
          clause:after.length>420 ? after.slice(0,420)+'…' : after,reason,excerpt,
        })),
      }))});
  }
  const data=await jsonInput(ctx.request,['id','token']);
  const id=field(data.id,'記事',128),token=field(data.token,'照合結果',64);
  const input=[id,token],action='policy.impact.draft';
  const prior=await replayed(ctx,action,input);
  if(prior) return json(prior);
  const item=(await scan(ctx,id)).items[0];
  if(!item || item.token!==token || item.findings.length>20) return conflict();
  const {article,edit,refs}=item;
  if(article.draftId && !article.refresh) return conflict();
  const target=article.draftId??crypto.randomUUID();
  const sources=JSON.stringify(refs);
  const gate=`SELECT 1 FROM articles a JOIN article_versions k ON k.article_id=a.id AND k.version=a.published_version
    JOIN users u ON ${activeActor} WHERE ${staff} AND ${eligible('u')} AND a.id=? AND k.version=?
    AND a.current_version=k.version AND k.visibility='company' AND k.body=? AND k.title=? AND k.category=?
    AND ${currentSources('?')} AND ${article.refresh?`EXISTS (SELECT 1 FROM article_drafts draft
      JOIN policy_impact_drafts i ON i.draft_id=draft.id WHERE draft.id=? AND draft.version=?
      AND draft.author_id=u.id AND draft.article_id=a.id AND draft.base_version=k.version
      AND draft.status IN ('draft','changes_requested'))`:
      `NOT EXISTS (SELECT 1 FROM article_drafts draft WHERE draft.article_id=a.id
        AND draft.author_id=u.id AND draft.base_version=k.version AND draft.status<>'approved')`}`;
  return json(await commit(ctx,{action,input,target,gate,
    gateArgs:[ctx.actor.id,id,article.version,article.body,article.title,article.category,sources,
      ...article.refresh?[target,article.draftVersion]:[]],
    detail:`json_object('articleId',?,'version',?,'sources',?,'refreshed',?)`,
    detailArgs:[id,article.version,refs.length,Number(!!article.refresh)],
    write:(event,now)=>[
      article.refresh ? statement(ctx,`UPDATE article_drafts SET version=version+1,updated_at=?
        WHERE id=? AND ${committed}`,now,target,event)
      : statement(ctx,`INSERT INTO article_drafts(id,article_id,author_id,base_version,title,category,body,visibility,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,'company',?,? WHERE ${committed}`,target,id,ctx.actor.id,article.version,
        article.title,article.category,edit?.body??article.body,now,now,event),
      statement(ctx,`INSERT INTO policy_impact_drafts(draft_id,event_id,sources)
        SELECT ?,?,? WHERE ${committed} ON CONFLICT(draft_id) DO UPDATE SET event_id=excluded.event_id,sources=excluded.sources`,
        target,event,sources,event),
    ]}));
}
