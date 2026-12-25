import { auditorGrantFor } from './governance.js';
import { type Provider } from './assist-common.js';
import { approvedProviders } from './assist-external.js';
import type { AssistProvider } from './assist-provider.js';
import { hasPolicyGrant } from './policy-auto-reply.js';
import type { Env } from './identity.js';
import { choice, forbidden, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import { activeActor, commit, committed, replayed, statement, type Context } from './store.js';

const modes = ['normal','shadow','paused'] as const;
const results = ['matched','different','uncited','waiting','skipped','failed'] as const;

export async function assistAdmin(ctx: Context) {
  if (ctx.actor.role !== 'admin' || await auditorGrantFor(ctx.db,ctx.actor.id)) return forbidden();
}

export const needsApproval = `EXISTS (SELECT 1 FROM assist_watch_stops z
  WHERE z.version>=coalesce((SELECT max(version) FROM assist_modes WHERE scopes IS NOT NULL),0))`;

type ModeRow = {
  version: number; needsApproval: number; mode: string; changedAt: string;
  reply: Provider | 'off' | null; routing: Provider | 'off' | null;
  replyArticles: number; routingRoutes: number;
  scopedReply: Provider | 'off' | null; scopedRouting: Provider | 'off' | null;
  policyAutoReply: number; policyGrant: number;
};

export async function assistMode(ctx: Context, env: Env) {
  await assistAdmin(ctx);
  const read = async () => {
    const [row, approvedReply, approvedRouting] = await Promise.all([
      statement(ctx, `SELECT m.version,${needsApproval} AS needsApproval,
      CASE WHEN m.scopes IS NOT NULL THEN 'limited' ELSE m.mode END AS mode,m.created_at AS changedAt,
      r.provider AS reply,g.provider AS routing,
      coalesce(json_array_length(r.articles),0) AS replyArticles,
      coalesce(json_array_length(g.routes),0) AS routingRoutes,
      CASE WHEN m.scopes IS NULL OR EXISTS (SELECT 1 FROM json_each(m.scopes) x
        WHERE json_extract(x.value,'$.action')='answer' AND json_extract(x.value,'$.policy')=r.version)
        THEN r.provider ELSE 'off' END AS scopedReply,
      CASE WHEN m.scopes IS NULL OR EXISTS (SELECT 1 FROM json_each(m.scopes) x
        WHERE json_extract(x.value,'$.action')='transfer' AND json_extract(x.value,'$.policy')=g.version)
        THEN g.provider ELSE 'off' END AS scopedRouting,
      (m.mode='normal' AND m.scopes IS NULL AND ${hasPolicyGrant}) AS policyAutoReply,
      (${hasPolicyGrant}) AS policyGrant
      FROM assist_modes m
      JOIN assist_reply_policies r ON r.version=(SELECT max(version) FROM assist_reply_policies)
      JOIN assist_routing_policies g ON g.version=(SELECT max(version) FROM assist_routing_policies)
      JOIN users u ON ${activeActor} WHERE u.role='admin'
      ORDER BY m.version DESC LIMIT 1`,ctx.actor.id).first<ModeRow>(),
      approvedProviders(ctx.db, env, 'reply'),
      approvedProviders(ctx.db, env, 'routing'),
    ]);
    if (!row) return json(null);
    const { scopedReply, scopedRouting, policyAutoReply, policyGrant, ...rest } = row;
    const usable = (p: Provider | 'off' | null, approved: AssistProvider[]) =>
      p === 'local' || Boolean(p && p !== 'off' && approved.includes(p));
    const effective = (p: Provider | 'off' | null, approved: AssistProvider[]) =>
      row.mode === 'paused' ? 'off' : usable(p, approved) ? p : 'off';
    return json({ ...rest,
      effectiveReply: effective(scopedReply, approvedReply),
      effectiveRouting: effective(scopedRouting, approvedRouting),
      policyAutoReply: Boolean(policyAutoReply),
      ready: {
        reply: usable(row.reply, approvedReply),
        routing: usable(row.routing, approvedRouting),
        policy: Boolean(policyGrant),
      },
    });
  };
  if (ctx.request.method==='GET') return read();
  if (ctx.request.method!=='PUT') return missing();
  if (ctx.company?.intake) {
    throw new HttpError(409, 'CONFLICT', '会社別構造化受付モードでは自動返信・自動転送は無効です。');
  }
  const body=await jsonInput(ctx.request,['version','mode']);
  const version=integer(body.version,1,2147483646);
  const mode=choice(body.mode,modes);
  const action='automation.assist.mode';
  const input=[version,mode];
  if (await replayed(ctx,action,input)) return read();
  await commit(ctx,{
    action,input,target:'assist-mode',
    gate:`SELECT 1 FROM users u JOIN assist_modes m ON m.version=(SELECT max(version) FROM assist_modes)
      WHERE ${activeActor} AND u.role='admin' AND m.version=? AND (m.mode<>? OR m.scopes IS NOT NULL)
        AND (?<>'normal' OR NOT ${needsApproval})`,
    gateArgs:[ctx.actor.id,version,mode,mode],
    detail:"json_object('mode',?,'version',?)",detailArgs:[mode,version+1],
    write:(event,now)=>[statement(ctx,`INSERT INTO assist_modes(version,mode,event_id,created_at)
      SELECT ?,?,?,? WHERE ${committed}`,version+1,mode,event,now,event)],
  });
  return read();
}

// Pin the first human event at write time. Reveal a prediction only once a
// person has actually chosen to reply or move the ticket. Never return prose.
export async function shadowReport(ctx: Context, url: URL) {
  await assistAdmin(ctx);
  const reason=url.searchParams.get('reason');
  if (reason!==null) choice(reason,['revision','article','team','action','safety','declined','gap','missed','routing','evidence','deferred']);
  const filter=choice(url.searchParams.get('result') ?? 'all',['all',...results] as const);
  const page=url.searchParams.get('page') ?? '1';
  if (!/^[1-9][0-9]{0,5}$/.test(page)) return invalid('ページ番号を確認してください。');
  const limit=15;
  const data=await statement(ctx,`WITH compared AS (
    SELECT * FROM assist_shadow_decisions WHERE EXISTS (SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin')
      AND (? IS NULL OR reason=?)
  ), visible AS (
    SELECT * FROM compared WHERE ?='all' OR result=? ORDER BY at DESC,id LIMIT ? OFFSET ?
  )
  SELECT count(*) AS total,count(*) FILTER (WHERE result='matched') AS matched,
    count(*) FILTER (WHERE result='matched' AND ai='answer'
      AND mode_version=(SELECT max(version) FROM assist_modes)) AS replyMatched,
    count(*) FILTER (WHERE result='different') AS different,count(*) FILTER (WHERE result='uncited') AS uncited,
    count(*) FILTER (WHERE result='waiting') AS waiting,count(*) FILTER (WHERE result='failed') AS failed,
    count(*) FILTER (WHERE result='skipped') AS skipped,
    (SELECT json_group_array(json_object('id',v.id,'kind',v.kind,'number',v.number,'createdAt',v.at,
      'reason',v.reason,'category',v.category,'result',v.result,'version',v.mode_version,'human',v.human,'assigned',actual.name,
      'ai',CASE WHEN v.ai IN ('answer','transfer','hold') THEN v.ai END,
      'provider',CASE WHEN v.ai IN ('answer','transfer','hold') THEN v.provider END,
      'team',CASE WHEN v.ai='transfer' THEN proposed.name END,
      'article',CASE WHEN v.ai='answer' THEN a.title END,
      'articleId',CASE WHEN v.ai='answer' THEN v.article END,
      'revision',CASE WHEN v.ai='answer' THEN v.revision END,
      'cited',b.title,'citedId',v.cited,'citedVersion',v.citedVersion))
      FROM visible v LEFT JOIN support_groups proposed ON proposed.id=v.team
      LEFT JOIN support_groups actual ON actual.id=v.assigned
      LEFT JOIN article_versions a ON a.article_id=v.article AND a.version=v.revision
      LEFT JOIN article_versions b ON b.article_id=v.cited AND b.version=v.citedVersion) AS entries
    FROM compared`,ctx.actor.id,reason,reason,filter,filter,limit,(Number(page)-1)*limit)
    .first<{entries:string;total:number;matched:number;replyMatched:number;different:number;waiting:number;skipped:number;failed:number;uncited:number}>();
  if (!data) return missing();
  const {entries,...counts}=data;
  return json({counts,filter,page:Number(page),limit,rows:JSON.parse(entries)});
}
