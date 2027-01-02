import { validLinks } from './article-policy-links.js';
import { changes, checkedSources, findingsFor, type Pair } from './policy-impact.js';
import { dependency } from './policy-dependency.js';
import { splitClauses } from './policy-clauses.js';
import { linkedConflict } from './policy-comparison.js';
import { hash, today } from './policy-access.js';
import type { Db } from './assist-common.js';
import { committed, type Context } from './store.js';

type Article={links:string;broken:number;id:string;version:number;title:string;body:string;checked:string|null;stopped:number|null;reviewed:number};
type Stop={id:string;version:number;policy:string;reason:string};

// Only published company articles can be used in automated replies.
const publishedArticles=(includeLong=false)=>`SELECT a.id,k.version,k.title,k.body,k.policy_links AS links,NOT (${validLinks('k.policy_links')}) AS broken,
    ${checkedSources} AS checked,
    (SELECT max(h.version) FROM policy_reply_stops h WHERE h.article_id=a.id) AS stopped,
    EXISTS (SELECT 1 FROM article_drafts draft JOIN article_reviews r ON r.draft_id=draft.id
      WHERE draft.article_id=a.id AND draft.author_id<>r.reviewer_id AND r.decision='approve'
        AND r.published_version=k.version)
      OR EXISTS (SELECT 1 FROM article_version_checks c WHERE c.article_id=a.id AND c.version=k.version
        AND c.reviewed=1) AS reviewed
  FROM articles a JOIN article_versions k ON k.article_id=a.id AND k.version=a.published_version
  WHERE k.visibility='company' ${includeLong?'':'AND length(k.body)<=1200'} AND a.id IN
    (SELECT json_extract(value,'$.id') FROM json_each(?))`;
const columns=`v.id,v.code,v.title,v.edition,v.revision,v.body_sha256 AS sha,v.body,
  old.id AS previous,old.revision AS prior,old.body AS oldBody,old.body_sha256 AS oldSha`;
const configured=`EXISTS (SELECT 1 FROM assist_reply_policies p JOIN json_each(p.articles) item
  WHERE p.version=(SELECT max(version) FROM assist_reply_policies)
    AND json_extract(item.value,'$.id')=a.id AND json_extract(item.value,'$.version')=a.published_version)`;

function record(db:Db,stops:Stop[],event?:string) {
  return db.prepare(`INSERT OR IGNORE INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
    SELECT a.id,a.published_version,pair.id,json_extract(x.value,'$.reason'),strftime('%FT%H:%M:%fZ','now')
    FROM json_each(?) x JOIN articles a ON a.id=json_extract(x.value,'$.id')
    JOIN policy_impact_pairs pair ON pair.id=json_extract(x.value,'$.policy')
    WHERE a.published_version=json_extract(x.value,'$.version') AND ${configured}
    ${event?'AND '+committed:''}`).bind(JSON.stringify(stops),...event?[event]:[]);
}

async function conflicts(pair:Pair,articles:Article[]) {
  const diff=await changes(pair);
  if(!diff?.length) return [];
  const stops:Stop[]=[];
  for(const article of articles) {
    const [finding]=findingsFor(diff,article);
    if(finding) stops.push({id:article.id,version:article.version,policy:pair.id,reason:finding.reason});
  }
  return stops;
}

// Record immediate stops in the approval transaction. Future-effective
// editions are checked on use, against the actual predecessor on that date.
export async function approvalStops(ctx:Context,id:string) {
  const approved=await ctx.db.prepare('SELECT articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1').first<string>('articles');
  if(!approved || approved==='[]') return [];
  const articles=await ctx.db.prepare(publishedArticles()).bind(approved).all<Article>();
  if(!articles.results.length) return [];
  const pair=await ctx.db.prepare(`SELECT ${columns} FROM policy_versions v JOIN policy_versions old ON old.id=(
      SELECT p.id FROM policy_versions p JOIN policy_decisions d ON d.version_id=p.id
      WHERE p.code=v.code AND p.revision<v.revision AND d.outcome='approved' AND p.effective<=${today}
      ORDER BY p.revision DESC LIMIT 1)
    WHERE v.id=? AND v.effective<=${today} AND v.audience='company' AND v.classification='internal' AND v.allow_ai=1
      AND old.audience='company' AND old.classification='internal' AND old.allow_ai=1`).bind(id).first<Pair>();
  return pair ? conflicts(pair,articles.results) : [];
}

export function commitStops(ctx:Context,stops:Stop[],event:string) {
  return stops.length ? [record(ctx.db,stops,event)] : [];
}

// validLinks has already matched these immutable references against current
// clauses. Re-read each pinned transcript once, without exposing it in settings.
type LinkedArticle=Pick<Article,'id'|'body'|'links'|'broken'>;
export async function checkLinkedText(db:Db, articles:LinkedArticle[], blocked:Map<string,string>) {
  type Link={id:string;ordinal:number;sha:string};
  const sources=new Map<string,{article:LinkedArticle;link:Link}[]>();
  for(const article of articles) {
    if(article.broken || blocked.has(article.id) || article.links==='[]') continue;
    for(const link of JSON.parse(article.links) as Link[]) {
      const refs=sources.get(link.id) ?? [];
      refs.push({article,link});
      sources.set(link.id,refs);
    }
  }
  for(const [id,refs] of sources) {
    const body=await db.prepare('SELECT body FROM policy_versions WHERE id=?').bind(id).first<string>('body');
    const sha=body ? await hash(new TextEncoder().encode(body)) : null;
    const parts=body ? splitClauses(body) : [];
    for(const {article,link} of refs) {
      const part=parts[link.ordinal-1];
      if(!body || !part || sha!==link.sha) blocked.set(article.id,'broken');
      else if(linkedConflict(body.slice(part.start,part.end),article.body)) blocked.set(article.id,'contradiction');
    }
  }
}

// Use only trusted column names here. Recheck the exact version in the
// transaction, including a stop recorded after the last source inspection.
export const currentArticle = (id:string,version:string) => `NOT EXISTS (
  SELECT 1 FROM policy_reply_stops h WHERE h.article_id=${id} AND h.version=${version})
  AND NOT EXISTS (SELECT 1 FROM article_policy_issues i WHERE i.article_id=${id} AND i.version=${version})`;

// Bind the live D1 revision set at claim and posting time.
export const sameSnapshot=`(SELECT stamp FROM policy_reply_snapshot)=?`;
export const notStopped=`NOT EXISTS (SELECT 1 FROM policy_reply_stops h
  WHERE h.article_id=a.id AND h.version=a.published_version) AND ${validLinks('v.policy_links')}`;

export async function checkReplies(db:Db,ids:string[],persist=false,includeLong=false) {
  const stamp=await db.prepare('SELECT stamp FROM policy_reply_snapshot').first<string>('stamp');
  if(stamp===null) throw Error('Missing policy snapshot');
  const {results:articles}=await db.prepare(publishedArticles(includeLong)).bind(JSON.stringify(ids.map(id=>({id})))).all<Article>();
  const blocked=new Map<string,string>();
  for(const a of articles) {
    if(a.stopped===a.version) blocked.set(a.id,'stopped');
    else if(a.stopped!==null && !a.reviewed) blocked.set(a.id,'review');
  }
  const stops:Stop[]=[];
  if(stamp.includes('|') && articles.length) {
    const {results}=await db.prepare('SELECT id,code FROM policy_expired_sources ORDER BY id').all<{id:string;code:string}>();
    const expired=[];
    for(const article of articles) {
      const policy=results.find(p=>dependency(article,p.code));
      if(!policy) continue;
      blocked.set(article.id,'expiry');
      expired.push({id:article.id,version:article.version,policy:policy.id});
    }
    if(persist && expired.length) {
      await db.prepare(`INSERT OR IGNORE INTO policy_reply_stops(article_id,version,policy_id,reason,cause,stopped_at)
        SELECT a.id,a.published_version,p.id,'removed','expiry',strftime('%FT%H:%M:%fZ','now')
        FROM json_each(?) x JOIN articles a ON a.id=json_extract(x.value,'$.id')
        JOIN policy_expired_sources p ON p.id=json_extract(x.value,'$.policy')
        WHERE a.published_version=json_extract(x.value,'$.version') AND ${configured}`).bind(JSON.stringify(expired)).run();
    }
  }
  if(stamp && articles.length) {
    let cursor='';
    for(;;) {
      const {results}=await db.prepare(`SELECT ${columns} FROM policy_impact_pairs pair
        JOIN policy_versions v ON v.id=pair.id JOIN policy_versions old ON old.id=pair.previous
        WHERE pair.id>? ORDER BY pair.id LIMIT 4`).bind(cursor).all<Pair>();
      for(const pair of results) {
        for(const stop of await conflicts(pair,articles)) {
          if(!blocked.has(stop.id)) stops.push(stop);
          blocked.set(stop.id,'impact');
        }
        cursor=pair.id;
      }
      if(results.length<4) break;
    }
  }
  if(persist && stops.length) await record(db,stops).run();
  for(const article of articles) {
    if(!article.broken) continue;
    if(blocked.get(article.id)!=='expiry') blocked.set(article.id,'broken');
    if(persist) await db.prepare(`INSERT OR IGNORE INTO policy_reply_stops(article_id,version,policy_id,reason,stopped_at)
      SELECT a.id,a.published_version,i.source_id,'removed',strftime('%FT%H:%M:%fZ','now')
      FROM articles a JOIN article_policy_issues i ON i.article_id=a.id AND i.version=a.published_version
      WHERE a.id=? AND a.published_version=? AND ${configured} ORDER BY i.source_id LIMIT 1`)
      .bind(article.id,article.version).run();
  }
  await checkLinkedText(db,articles,blocked);
  return {stamp,blocked,articles};
}
