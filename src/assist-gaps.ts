import { keywordIn, protectedReason, type Ticket } from './assist-common.js';
import { knowledgeSource, reusableContent, type KnowledgeSource } from './assist-knowledge.js';
import { restrictedText } from './assist-reply-policy.js';
import { searchTerms } from './assist-search.js';
import { auditorGrantFor } from './governance.js';
import { forbidden, json } from './http.js';
import { activeActor, staffTicket, statement, type Context } from './store.js';

const limit=200;
const titleLimit=500;
type Publication={id:string;title:string;version:number};
type Signal='unresolved'|'reopened'|'dialogue'|'empty';
type Case=Ticket & {
  number:number; team:string; requester:string; updated_at:string; signal:Signal;
  article:string|null; revision:number|null; label:string|null; answers:string;
};

// Limit after authorization, never let a hidden team's tickets affect counts.
// A silent requester is not evidence of an unsuccessful automatic reply.
const cohort=`WITH recent AS MATERIALIZED (
  SELECT t.id,t.number,t.kind,t.version,t.category,t.group_id,g.name AS team,t.updated_at,
    t.title,t.description,t.priority,req.name AS requester,j.article_id AS article,j.article_version AS revision,
    v.title AS label,coalesce((SELECT group_concat(answer,' ') FROM assist_dialog_turns WHERE ticket_id=t.id),'') AS answers,
    CASE WHEN o.outcome='resolved' AND EXISTS(SELECT 1 FROM ticket_sla_events e
        WHERE e.ticket_id=t.id AND e.kind='reopened' AND e.occurred_at>=o.responded_at) THEN 'reopened'
      WHEN o.outcome='unresolved' THEN 'unresolved'
      WHEN j.ticket_id IS NOT NULL THEN NULL
      WHEN d.state='human' AND d.reason IN ('uncertain','tried') THEN 'dialogue'
      WHEN d.ticket_id IS NULL AND s.search_status='empty' THEN 'empty' END AS signal
  FROM tickets t JOIN users u ON ${activeActor}
  JOIN users req ON req.id=t.requester_id AND req.active=1
  JOIN support_groups g ON g.id=t.group_id AND g.active=1
  JOIN ticket_assist_runs s ON s.rowid=(SELECT min(i.rowid) FROM ticket_assist_runs i WHERE i.ticket_id=t.id)
  JOIN operations op ON op.event_id=s.id AND op.action='ticket.create' AND op.actor_id=t.requester_id
  JOIN assist_modes m ON m.version=s.mode_version AND m.mode='normal'
  LEFT JOIN assist_reply_jobs j ON j.ticket_id=t.id AND j.state='answered'
  LEFT JOIN assist_reply_outcomes o ON o.ticket_id=t.id
  LEFT JOIN assist_dialogs d ON d.ticket_id=t.id
  LEFT JOIN articles a ON a.id=j.article_id AND a.current_version=j.article_version AND a.published_version=j.article_version
  LEFT JOIN article_versions v ON v.article_id=a.id AND v.version=a.current_version AND v.visibility='company'
  WHERE ${staffTicket} AND t.updated_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
    AND s.state='ready' AND s.provider='local' AND signal IS NOT NULL
    AND t.priority>2 AND t.category<>'account' AND t.parent_ticket_id IS NULL AND t.merged_into_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM outage_tickets ot WHERE ot.ticket_id=t.id)
    AND NOT EXISTS (SELECT 1 FROM ticket_merges mt WHERE mt.target_ticket_id=t.id)
  ORDER BY t.updated_at DESC,t.number DESC LIMIT ${limit+1}
) `;

const generic=new Set(['エラー','問題','対応','お願い','手順','画面','操作','質問','初回','依頼','発生','利用','表示','失敗',
  '状況','相談','設定','件名','教えて','エラーメッセージ','error','failed','failure','help','request','issue','problem','unable','using','please','still','working']);

// No embeddings or ticket bodies leave the Worker. Prefer an exact error code.
// Otherwise require two shared terms, independent of their order.
function topics(row:Case) {
  const text=(row.answers+' '+row.title).normalize('NFKC');
  const all=text+' '+row.description.normalize('NFKC');
  const compact=(s:string)=>s.toLowerCase().replace(/\s/g,'');
  if (protectedReason({...row,title:text}) || restrictedText(all) || /@|\b(?:INC|REQ)-\d+/i.test(all)
    || compact(all).includes(compact(row.requester.normalize('NFKC')))) return [];
  const terms=searchTerms(text,false).filter(t=>!generic.has(t)&&!/^(\d+|[a-f0-9]{12,})$/i.test(t)).sort();
  const codes=terms.filter(t=>/^[a-z]{1,10}[-_]?\d{3,8}$/.test(t));
  if (codes.length) return codes.length===1?[codes]:[];
  return terms.flatMap((a,i)=>terms.slice(i+1).map(b=>[a,b]));
}

function cluster(cases:Case[]) {
  const buckets=new Map<string,{terms:string[];members:Case[]}>();
  for (const row of cases) {
    for (const terms of topics(row)) {
      const key=JSON.stringify([row.group_id,row.category,row.article,row.revision,terms]);
      if (!buckets.has(key)) buckets.set(key,{terms,members:[]});
      buckets.get(key)!.members.push(row);
    }
  }
  // Frequent pairs first. A ticket belongs to at most one topic, and a
  // bridging example cannot pull two otherwise unrelated clusters together.
  const ranked=[...buckets.values()].filter(b=>b.members.length>=2)
    .sort((a,b)=>b.members.length-a.members.length || b.terms.join('').length-a.terms.join('').length);
  const assigned=new Set<string>();
  return ranked.flatMap(({terms,members})=>{
    const rows=members.filter(r=>!assigned.has(r.id));
    if (rows.length<2) return [];
    rows.forEach(r=>assigned.add(r.id));
    return [{terms,rows}];
  });
}

function displayTerm(first:Case,term:string) {
  const text=(first.answers+' '+first.title).normalize('NFKC');
  const i=text.toLowerCase().indexOf(term);
  return i<0?term:text.slice(i,i+term.length);
}

export async function knowledgeGaps(ctx:Context) {
  if (!['agent','admin'].includes(ctx.actor.role) || await auditorGrantFor(ctx.db,ctx.actor.id)) return forbidden();
  const viewer=ctx.actor.id;
  // A single session snapshot and three bounded queries. Reuse Phase 7's
  // final-cycle staff reply rules. No per-ticket requests or model calls.
  const [signals,sources,publications]=await ctx.db.batch([
    statement(ctx,cohort+'SELECT * FROM recent ORDER BY updated_at DESC,number DESC',viewer),
    statement(ctx,cohort+`SELECT q.*,EXISTS(SELECT 1 FROM assist_knowledge_runs k
      JOIN article_drafts draft ON draft.id=k.draft_id AND draft.status='approved'
      WHERE k.ticket_id=q.id AND k.reply_id=q.reply_id) AS approved FROM (`+
      knowledgeSource('t.id IN (SELECT id FROM recent)')+') q',viewer,viewer),
    // Intake had no suitable answer, but another author may have written
    // one since. Compare only published company titles, never draft bodies.
    statement(ctx,`SELECT a.id,v.title,v.version FROM articles a
      JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
      WHERE v.visibility='company' AND EXISTS(SELECT 1 FROM users u WHERE ${activeActor} AND u.role IN ('agent','admin'))
      ORDER BY v.created_at DESC,a.id LIMIT ${titleLimit}`,viewer),
  ]);
  const candidates=new Map((sources.results as (KnowledgeSource & {approved:number})[]).map(s=>[s.id,s]));
  const titles=(publications.results as Publication[]).map(article=>({
    article,text:article.title.normalize('NFKC').toLowerCase(),
  }));
  const groups=cluster((signals.results as Case[]).slice(0,limit)).map(({terms,rows})=>{
    const first=rows[0];
    const evidence=rows.flatMap(row=>{
      const source=candidates.get(row.id);
      if (!source) return [];
      const content=reusableContent(source);
      return content ? [{source,content}] : [];
    });
    const related=first.article?null:titles.find(item=>terms.every(term=>keywordIn(item.text,term)))?.article;
    const approved=evidence.some(x=>x.source.approved);
    const own=evidence.find(x=>x.source.draft_id);
    const busy=evidence.some(x=>x.source.busy);
    const usable=evidence.find(x=>!first.article || x.content.article);
    const status=approved?'approved':own||busy?'draft':first.article && !first.label?'outdated':
      related?'check':usable?first.article?'improve':'new':evidence.length?'check':'waiting';
    const selected=(status==='new'||status==='improve')?usable?.source:null;
    return {
      terms:terms.map(term=>displayTerm(first,term)),category:first.category,team:first.team,latest:first.updated_at,status,
      article:first.label?{id:first.article,title:first.label,version:first.revision}:related??null,
      count:rows.length,resolutions:evidence.length,
      draftId:!approved?own?.source.draft_id??null:null,
      proposed:selected?{id:selected.id,version:selected.version,replyId:selected.reply_id,
        articleId:selected.article_id,articleVersion:selected.article_version}:null,
      tickets:rows.map(r=>({id:r.id,number:r.number,kind:r.kind,signal:r.signal})),
    };
  });
  return json({days:30,limit,titleLimit,truncated:signals.results.length>limit,groups});
}
