import { assistAdmin, needsApproval } from './assist-shadow.js';
import { staffed } from './assist-policy.js';
import { choice, conflict, field, integer, invalid, json, jsonInput, missing, uuid } from './http.js';
import { activeActor, commit, committed, replayed, statement, type Context } from './store.js';

type Scope = {
  id:string; category:string; kind:string; action:'answer'|'transfer';
  target:string; revision:number|null; policy:number; since?:number; dialogue?:boolean;
};

// An exact match is evidence for a human to inspect, never automatic approval.
// The job already pins the approved keyword policy, provider and article version.
const current = `d.mode_version>=coalesce((SELECT max(version) FROM assist_watch_stops),1)
  AND NOT EXISTS (SELECT 1 FROM assist_watch_stops z LEFT JOIN assist_watch_reviews w ON w.version=z.version WHERE w.version IS NULL)
  AND ((d.ai='answer' AND d.policy=(SELECT max(version) FROM assist_reply_policies)
    AND (SELECT provider FROM assist_reply_policies WHERE version=d.policy)='local'
    AND EXISTS (SELECT 1 FROM articles a JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
      WHERE a.id=d.target AND a.published_version=d.revision AND v.visibility='company'))
  OR (d.ai='transfer' AND d.policy=(SELECT max(version) FROM assist_routing_policies)
    AND (SELECT provider FROM assist_routing_policies WHERE version=d.policy)='local'
    AND EXISTS (SELECT 1 FROM support_groups g WHERE g.id=d.target AND ${staffed})))`;
const example = `SELECT d.id,d.category,d.kind,d.ai AS action,d.target,d.revision,d.policy
  FROM assist_shadow_decisions d WHERE d.id=? AND d.result='matched' AND d.category IS NOT NULL AND ${current}`;

const totals = `count(*) FILTER (WHERE result='matched') AS matched,
  count(*) FILTER (WHERE result='different') AS different,
  count(*) FILTER (WHERE result='uncited') AS uncited`;

export async function improvementReport(ctx: Context) {
  await assistAdmin(ctx);
  const query=(sql:string)=>statement(ctx,sql,ctx.actor.id);
  const admin=`EXISTS (SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin')`;
  const population=`FROM assist_shadow_decisions d
    WHERE result IN ('matched','different','uncited') AND ${admin}`;
  // Consistent snapshot. Aggregation covers the whole period, including tickets
  // outside the first page. Waiting, failed and skipped cases carry no signals.
  const [state,categories,articles,reasons,candidates,grants]=await ctx.db.batch<Record<string,unknown>>([
    query(`SELECT version,${needsApproval} AS needsApproval,CASE WHEN scopes IS NULL THEN mode ELSE 'limited' END AS mode
      FROM assist_modes WHERE ${admin} ORDER BY version DESC LIMIT 1`),
    query(`SELECT category,${totals} ${population} GROUP BY category ORDER BY different DESC,category`),
    query(`SELECT d.article AS id,d.revision,v.title,${totals}
      FROM assist_shadow_decisions d JOIN article_versions v ON v.article_id=d.article AND v.version=d.revision
      WHERE d.ai='answer' AND ${admin} GROUP BY d.article,d.revision ORDER BY different DESC,v.title,d.revision,d.article`),
    query(`SELECT reason,count(*) AS count ${population} AND result='different'
      GROUP BY reason ORDER BY count(*) DESC,reason`),
    query(`SELECT min(d.id) FILTER (WHERE result='matched') AS id,d.category,d.kind,d.ai AS action,
        d.target,d.revision,d.policy,coalesce(v.title,g.name) AS label,d.provider,${totals}
      FROM assist_shadow_decisions d
      LEFT JOIN article_versions v ON d.ai='answer' AND v.article_id=d.target AND v.version=d.revision
      LEFT JOIN support_groups g ON d.ai='transfer' AND g.id=d.target
      WHERE d.category IS NOT NULL AND ${admin} AND ${current}
      GROUP BY d.category,d.kind,d.ai,d.target,d.revision,d.policy HAVING matched>0
      ORDER BY d.category,d.kind,d.ai,label,d.target`),
    query(`WITH selected AS (
      SELECT m.version AS mode_version,json_extract(x.value,'$.id') AS id,json_extract(x.value,'$.category') AS category,
        json_extract(x.value,'$.kind') AS kind,json_extract(x.value,'$.action') AS ai,
        json_extract(x.value,'$.target') AS target,json_extract(x.value,'$.revision') AS revision,
        json_extract(x.value,'$.policy') AS policy,coalesce(json_extract(x.value,'$.dialogue'),0) AS dialogue
      FROM assist_modes m JOIN json_each(m.scopes) x WHERE m.version=(SELECT max(version) FROM assist_modes)
    ) SELECT d.id,d.category,d.kind,d.ai AS action,d.target,d.revision,d.policy,d.dialogue,
        coalesce(v.title,g.name) AS label,${current} AS active
      FROM selected d LEFT JOIN article_versions v ON d.ai='answer' AND v.article_id=d.target AND v.version=d.revision
      LEFT JOIN support_groups g ON d.ai='transfer' AND g.id=d.target WHERE ${admin}`),
  ]);
  if (!state.results[0]) return missing();
  const available=candidates.results.filter(row=>!grants.results.some(item=>same(item,row)));
  return json({...state.results[0],categories:categories.results,articles:articles.results,
    reasons:reasons.results,candidates:available,grants:grants.results});
}

function same(a:Record<string,unknown>,b:Record<string,unknown>) {
  return ['category','kind','action','target','revision','policy'].every(key=>a[key]===b[key]);
}

export async function editScope(ctx:Context) {
  await assistAdmin(ctx);
  const body=await jsonInput(ctx.request,['version','operation','caseId','dialogue']);
  const version=integer(body.version,1,2147483646);
  const operation=choice(body.operation,['approve','revoke'] as const);
  const id=field(body.caseId,'チケット',80);
  if (!uuid.test(id)) return invalid('チケットを確認してください。');
  const action='automation.assist.scope';
  const dialogue=body.dialogue===true;
  if (body.dialogue!==undefined && (!dialogue || operation!=='approve')) return invalid('追加質問の設定を確認してください。');
  const input=[version,operation,id,...(dialogue?[true]:[])];
  const prior=await replayed(ctx,action,input);
  if (prior) return json(prior);
  const mode=await statement(ctx,`SELECT scopes FROM assist_modes WHERE version=?
    AND version=(SELECT max(version) FROM assist_modes) AND (mode='shadow' OR scopes IS NOT NULL)`,version)
    .first<{scopes:string|null}>();
  if (!mode) return conflict();
  const scopes:Scope[]=JSON.parse(mode.scopes ?? '[]');
  const add=operation==='approve';
  const item=add ? await statement(ctx,example,id).first<Scope>() : scopes.find(x=>x.id===id);
  if (!item || (add && scopes.some(x=>same(x,item)))) return conflict();
  if (dialogue) {
    if (item.action!=='answer') return invalid('追加質問は返信の承認時にだけ選択できます。');
    item.dialogue=true;
  }
  const next=add ? [...scopes,{...item,since:version+1}] : scopes.filter(x=>x.id!==id);
  // A new generation invalidates all older queued work. The final removal
  // returns to observation, never to an unrestricted normal generation.
  return json(await commit(ctx,{
    action,input,target:id,
    gate:`SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin'
      AND (SELECT max(version) FROM assist_modes)=?`+(add?` AND EXISTS (${example})`:''),
    gateArgs:[ctx.actor.id,version,...(add?[id]:[])],
    detail:"json_object('version',?,'operation',?,'scope',json(?))",
    detailArgs:[version+1,operation,JSON.stringify(item)],
    write:(event,now)=>[statement(ctx,`INSERT INTO assist_modes(version,mode,scopes,event_id,created_at)
      SELECT ?,?,?,?,? WHERE ${committed}`,version+1,next.length?'normal':'shadow',
      next.length?JSON.stringify(next):null,event,now,event)],
  }));
}
