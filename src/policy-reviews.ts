import { choice, forbidden, field, integer, json, jsonInput, missing } from './http.js';
import { audience, eligible, staff, today } from './policy-access.js';
import { checkedSources } from './policy-impact.js';
import { dependency } from './policy-dependency.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';
import type { InboxItem } from './inbox.js';

const base=`FROM policy_calendar c JOIN policy_versions v ON v.id=c.id
  LEFT JOIN departments dept ON dept.id=v.department_id LEFT JOIN support_groups sg ON sg.id=v.group_id`;
const allowed=`${eligible('u')} AND ${staff} AND (u.role='admin' OR ${audience})`;
const visible=`${allowed} AND (u.role='admin' OR c.assignee=u.id)`;
const scope=`${base} JOIN users u ON ${activeActor} WHERE ${visible}`;
const soon=`date(${today},'+30 days')`;
const urgent=`(c.due<=${soon} OR c.action IN ('revise','retire'))`;
const assigned="(c.action='request' AND c.assignee=u.id)";
const attention=`(${assigned} OR (u.role='admin' AND ${urgent}))`;
const phase=`CASE WHEN v.expires<${today} THEN 'expired' WHEN c.due<${today} THEN 'overdue'
  WHEN c.due<=${soon} THEN 'soon' ELSE 'later' END`;
type Review={id:string;code:string;title:string;seq:number;due:string;stage:string;assigned:number;
  action:string|null;updated:string;owner:string;latest:string;expires:string|null;checkLinks:number};

export async function reviewInbox(ctx:Context):Promise<InboxItem[]> {
  if(ctx.actor.role==='requester') return [];
  const tasks=await rows<Review>(statement(ctx,`SELECT v.id,v.code,v.title,c.seq,c.due,${phase} AS stage,
    ${assigned} AS assigned,c.action,coalesce(c.occurred_at,v.created_at) AS updated
    ${scope} AND ${attention}`,ctx.actor.id));
  return tasks.map(row=>{
    const eventKey=row.stage+'-'+row.seq;
    const version=row.seq+1;
    return {type:'policy',id:'policy:'+row.id,targetId:row.id,number:row.code,title:row.title,
      work:row.assigned?'policy_review':'policy_deadline',state:row.stage==='expired'?'policy_expired':
        row.assigned?'policy_requested':row.action==='revise'?'policy_revise':row.action==='retire'?'policy_retire':'policy_due',
      version,eventKey,readKey:version+':'+eventKey,updatedAt:row.updated,unread:true,actionRequired:true,
      dueAt:row.due+'T14:59:59.999Z',dueKind:'policy',overdue:['expired','overdue'].includes(row.stage),
      link:'#policies?view=reviews&focus='+row.id,canOpen:true,
      requester:null,assignee:null,group:null,owner:null,approver:null,reviewer:null};
  });
}

async function linked(ctx:Context,item:Review) {
  if(!item.checkLinks) return [];
  const result=[];
  let cursor='';
  for(;;) {
    const batch=await rows<{id:string;version:number;title:string;body:string;links:string;checked:string|null;automatic:number}>(
      statement(ctx,`SELECT a.id,k.version,k.title,k.body,k.policy_links AS links,${checkedSources} AS checked,
        EXISTS(SELECT 1 FROM assist_reply_policies p JOIN json_each(p.articles) x
          WHERE p.version=(SELECT max(version) FROM assist_reply_policies) AND p.provider='local'
          AND json_extract(x.value,'$.id')=a.id AND json_extract(x.value,'$.version')=k.version) AS automatic
        FROM articles a JOIN article_versions k ON k.article_id=a.id AND k.version=a.published_version
        WHERE k.visibility='company' AND a.id>? AND EXISTS(SELECT 1 ${scope} AND c.id=?)
        ORDER BY a.id LIMIT 50`,cursor,ctx.actor.id,item.id));
    for(const article of batch) {
      const via=dependency(article,item.code);
      if(via) result.push({id:article.id,title:article.title,version:article.version,via,automatic:!!article.automatic});
      cursor=article.id;
    }
    if(batch.length<50) break;
  }
  return result;
}

async function report(ctx:Context,url:URL) {
  const admin=ctx.actor.role==='admin';
  const focus=url.searchParams.get('focus');
  const page=integer(Number(url.searchParams.get('page')??1),1,100000);
  const counts=await statement(ctx,`SELECT count(*) AS total,count(*) FILTER (WHERE ${attention}) AS attention,
    count(*) FILTER (WHERE v.expires<${today}) AS expired,${today} AS today ${scope}`,ctx.actor.id).first();
  if(url.searchParams.get('summary')==='1') return json(counts);
  const where=focus?' AND c.id=?':url.searchParams.get('due')==='1'?' AND '+attention:'';
  const items=await rows<Review>(statement(ctx,`SELECT v.id,v.title,v.code,v.owner,v.edition,v.revision,v.expires,v.effective,
    c.due,c.seq,c.action,c.note,c.occurred_at AS updated,c.assignee,person.name AS person,${phase} AS stage,
    ${assigned} AS assigned,(v.expires IS NULL OR v.expires>${soon}) AS canRetain,
    (v.audience='company' AND v.classification='internal' AND v.allow_ai=1) AS checkLinks
    ${admin?`,c.latest,c.successor,n.revision AS newest,CASE WHEN c.latest<>v.id THEN coalesce(nd.outcome,'pending') END AS nextState,
      (c.successor>date(v.expires,'+1 day')) AS gap`:''}
    ${base} JOIN users u ON ${activeActor} LEFT JOIN users person ON person.id=c.assignee
    ${admin?'JOIN policy_versions n ON n.id=c.latest LEFT JOIN policy_decisions nd ON nd.version_id=n.id':''}
    WHERE ${visible} ${where} ORDER BY c.due,v.code LIMIT 11 OFFSET ?`,ctx.actor.id,...focus?[focus]:[],(page-1)*10));
  if(focus && !items.length) return missing();
  const report={...counts,items:items.slice(0,10),more:items.length>10};
  if(!focus) return json(report);
  const people=admin?await rows(statement(ctx,`SELECT u.id,u.name,u.department ${base} CROSS JOIN users u
    WHERE c.id=? AND ${allowed} AND u.id<>? ORDER BY u.department,u.name`,focus,ctx.actor.id)):[];
  const history=admin?await rows(statement(ctx,`SELECT v.revision,r.action,r.note,o.occurred_at AS at,
      person.name AS person,actor.name AS actor FROM policy_review_events r JOIN policy_versions v ON v.id=r.version_id
      JOIN operations o ON o.event_id=r.event_id JOIN users actor ON actor.id=o.actor_id JOIN users person ON person.id=r.assignee
      JOIN users u ON ${activeActor} WHERE u.role='admin' AND ${eligible('u')} AND v.code=?
      ORDER BY v.revision DESC,r.seq DESC LIMIT 50`,ctx.actor.id,items[0].code)):[];
  return json({...report,people,history,articles:await linked(ctx,items[0])});
}

export async function policyReviews(ctx:Context,url:URL) {
  if(ctx.actor.role==='requester') return forbidden();
  if(ctx.request.method==='GET') return report(ctx,url);
  const body=await jsonInput(ctx.request,['id','seq','today','action','assignee','note']);
  const id=field(body.id,'規程',36),seq=integer(body.seq,0,2147483646);
  const day=field(body.today,'基準日',10,10),note=field(body.note,'所見',500);
  const action=choice(body.action,['request','retain','revise','retire'] as const);
  const request=action==='request';
  const assignee=request?field(body.assignee,'担当者',80):ctx.actor.id;
  if(request && (ctx.actor.role!=='admin'||assignee===ctx.actor.id)) return forbidden();
  const input=[id,seq,day,action,assignee,note];
  const operation='policy.review.'+action;
  const prior=await replayed(ctx,operation,input);
  if(prior) return json(prior);
  return json(await commit(ctx,{
    action:operation,target:id,input,
    gate:`SELECT 1 ${base} JOIN users u ON ${activeActor}
      JOIN users actor ON actor.id=? WHERE ${allowed} AND ${eligible('actor')}
      AND v.id=? AND c.seq=? AND ${today}=?
      AND ${request?`actor.role='admin' AND actor.id<>u.id AND
        (c.action IS NOT 'request' OR c.assignee<>u.id)`:assigned}
      ${action==='retain'?`AND (v.expires IS NULL OR v.expires>${soon})`:''}`,
    gateArgs:[assignee,ctx.actor.id,id,seq,day],
    detail:"json_object('assignee',?,'sequence',?)",detailArgs:[assignee,seq+1],
    write:event=>[statement(ctx,`INSERT INTO policy_review_events(version_id,seq,event_id,assignee,action,note)
      SELECT ?,?,?,?,?,? WHERE ${committed}`,id,seq+1,event,assignee,action,note,event)],
  }));
}
