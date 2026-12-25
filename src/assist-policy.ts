import { hasPolicyGrant } from './policy-auto-reply.js';
import { catalogue } from './assist-regulations.js';
import { eligible } from './policy-access.js';
import { inScope, assistProviders, providers, type Group, type Provider } from './assist-common.js';
import { approvedProviders } from './assist-external.js';
import { type AssistProvider } from './assist-provider.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';
import { choice, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';

export type Route = { groupId: string; keywords: string[] };
type Policy = { version: number; provider: Provider | 'off'; routes: string; follow_up: number; policy_follow_up:number };
export const staffed = `g.id<>'helpdesk' AND g.active=1 AND EXISTS (
  SELECT 1 FROM memberships m JOIN users a ON a.id=m.user_id AND a.active=1 AND a.role IN ('agent','admin')
  WHERE m.group_id=g.id)`;

export async function providerSettings(ctx: Context, env: Env) {
  const [draft, policy, knowledge, reply, routing] = await Promise.all([
    approvedProviders(ctx.db, env, 'draft'), approvedProviders(ctx.db, env, 'policy'),
    approvedProviders(ctx.db, env, 'knowledge'), approvedProviders(ctx.db, env, 'reply'),
    approvedProviders(ctx.db, env, 'routing'),
  ]);
  const current = await ctx.db.prepare(`SELECT
    CASE WHEN m.scopes IS NULL OR EXISTS (SELECT 1 FROM json_each(m.scopes) x
      WHERE json_extract(x.value,'$.action')='transfer' AND json_extract(x.value,'$.policy')=g.version)
      THEN g.provider ELSE 'off' END AS routing,
    EXISTS (SELECT 1 FROM assist_dialog_grants dg WHERE dg.version=m.version AND dg.policy=r.version) AS dialogue,
    m.version,CASE WHEN m.scopes IS NOT NULL THEN 'limited' ELSE m.mode END AS mode,
    CASE WHEN m.scopes IS NULL OR EXISTS (SELECT 1 FROM json_each(m.scopes) x
      WHERE json_extract(x.value,'$.action')='answer' AND json_extract(x.value,'$.policy')=r.version)
      THEN r.provider ELSE 'off' END AS reply
    FROM assist_modes m JOIN assist_reply_policies r ON r.version=(SELECT max(version) FROM assist_reply_policies)
    JOIN assist_routing_policies g ON g.version=(SELECT max(version) FROM assist_routing_policies)
    ORDER BY m.version DESC LIMIT 1`)
    .first<{mode:string; version:number; dialogue:number; routing: Policy['provider']; reply: Policy['provider']}>();
  const enabled = (p: Policy['provider'] | undefined, approved: readonly Provider[]) =>
    p === 'local' || (p && p !== 'off' && approved.includes(p)) ? p : null;
  if (current?.mode==='shadow') return json({ providers:draft, policyProviders:policy, knowledgeProviders:knowledge,
    autoProvider:null, autoReplyProvider:null,
    shadow:{ version:current.version, reply:enabled(current.reply, reply), routing:enabled(current.routing, routing) } });
  if (current?.mode==='paused') return json({ providers:draft, policyProviders:policy, knowledgeProviders:knowledge,
    autoProvider:null, autoReplyProvider:null });
  const policyQuestion=current?.mode==='normal' && ctx.actor.role==='requester' && await ctx.db.prepare(
    `SELECT ${hasPolicyGrant} AS direct FROM users u WHERE u.id=? AND ${eligible('u')} AND (${catalogue}) IS NOT NULL`)
    .bind(ctx.actor.id).first<{direct:number}>();
  return json({ providers: draft, policyProviders: policy, knowledgeProviders: knowledge,
    ...(policyQuestion?{policyQuestion:true,...(policyQuestion.direct?{policyAutoReply:true}:{})}:{}),
    ...(current?.mode==='limited'?{limitedVersion:current.version,...(current.dialogue?{dialogue:true}:{})}:{}),
    autoProvider:enabled(current?.routing, routing), autoReplyProvider:enabled(current?.reply, reply) });
}

function parseRoutes(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 8) return invalid('転送先は8グループまでです。');
  const groups = new Set<string>();
  const terms = new Set<string>();
  return raw.map((route): Route => {
    if (!route || typeof route !== 'object' || Object.keys(route).some(k => !['groupId','keywords'].includes(k))
      || !Array.isArray(route.keywords) || !route.keywords.length || route.keywords.length > 12) {
      return invalid('1グループにつきキーワードを1〜12件指定してください。');
    }
    const groupId = field(route.groupId, '転送先', 80);
    if (groupId === 'helpdesk' || groups.has(groupId)) return invalid('転送先が重複しているか、転送元と同じです。');
    groups.add(groupId);
    const keywords = route.keywords.map((input: unknown) => {
      const term = field(input, 'キーワード', 48, 2).normalize('NFKC').trim();
      if ([...term].length < 2 || term.length > 48 || !/[\p{L}\p{N}]/u.test(term) || /[,、\r\n]/.test(term)) {
        return invalid('キーワードは文字か数字を含む2〜48文字で指定してください。');
      }
      const key = term.toLowerCase();
      if (terms.has(key)) return invalid('キーワードが重複しています。');
      terms.add(key);
      return term;
    });
    return { groupId, keywords };
  });
}

export async function escalationSettings(ctx: Context, env: Env) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const available = await approvedProviders(ctx.db, env, 'routing');
  const unapproved = (await assistProviders(env)).filter(provider => !available.includes(provider));
  const read = async () => {
    const [policy, groups] = await Promise.all([
      ctx.db.prepare('SELECT version,provider,routes,follow_up,policy_follow_up FROM assist_routing_policies ORDER BY version DESC LIMIT 1').first<Policy>(),
      rows<Group>(ctx.db.prepare(`SELECT g.id,g.name FROM support_groups g WHERE ` + staffed + ` ORDER BY g.name,g.id`)),
    ]);
    if (!policy) return missing();
    return json({ version:policy.version, provider:policy.provider, followUp:Boolean(policy.follow_up),
      policyFollowUp:Boolean(policy.policy_follow_up), routes: JSON.parse(policy.routes), groups,
      providers: available, ...(unapproved.length ? { unapproved } : {}) });
  };
  if (ctx.request.method === 'GET') return read();
  if (ctx.request.method !== 'PUT') return missing();
  const body = await jsonInput(ctx.request, ['version','provider','routes','followUp','policyFollowUp']);
  const version = integer(body.version, 1, 2147483646);
  const provider = choice(body.provider, ['off','local', ...providers] as const);
  const routes = parseRoutes(body.routes);
  const action = 'automation.escalation.configure';
  const followUp = body.followUp === undefined ? false : body.followUp;
  const policyFollowUp=body.policyFollowUp===undefined ? false : body.policyFollowUp;
  if (typeof followUp !== 'boolean' || typeof policyFollowUp!=='boolean') return invalid('未解決時の自動移管の設定が不正です。');
  const input = [version, provider, routes, ...(followUp ? [true] : []), ...(policyFollowUp ? [{policyFollowUp}] : [])];
  if (await replayed(ctx, action, input)) return read();
  if (provider !== 'off' && !routes.length) return invalid('転送先を1件以上指定してください。');
  if (provider !== 'off' && provider !== 'local' && !available.includes(provider)) {
    return invalid('選択したプロバイダーは利用できません。');
  }
  // The emergency stop remains available even when a saved team is gone.
  const serialized = JSON.stringify(routes);
  const stillStaffed = `(SELECT count(*) FROM json_each(?) r JOIN support_groups g
    ON g.id=json_extract(r.value,'$.groupId') WHERE ` + staffed + `)=?`;
  if (provider !== 'off' && !await statement(ctx, 'SELECT 1 WHERE ' + stillStaffed, serialized, routes.length).first()) {
    return invalid('有効な担当者のいる転送先を指定してください。');
  }
  await commit(ctx, {
    action, target: 'assist-escalation', input,
    gate: `SELECT 1 FROM users u WHERE ` + activeActor + ` AND u.role='admin'
      AND (SELECT max(version) FROM assist_routing_policies)=?` + (provider === 'off' ? '' : ' AND ' + stillStaffed),
    gateArgs: [ctx.actor.id, version, ...(provider === 'off' ? [] : [serialized, routes.length])],
    detail: "json_object('version',?,'provider',?,'groups',json(?),'followUp',json(?),'policyFollowUp',json(?))",
    detailArgs: [version+1, provider, JSON.stringify(routes.map(r => r.groupId)), JSON.stringify(followUp),JSON.stringify(policyFollowUp)],
    write: (event, now) => [statement(ctx, `INSERT INTO assist_routing_policies(version,provider,routes,event_id,created_at,follow_up,policy_follow_up)
      SELECT ?,?,?,?,?,?,? WHERE ` + committed, version+1, provider, serialized, event, now, Number(followUp), Number(policyFollowUp), event)],
  });
  return read();
}

// Consent here is intentionally independent from the staff-requested draft.
// A change of model or a disabled policy never opts in an earlier ticket.
export function routingIntake(ctx: Context, event: string, consent: AssistProvider | null, limited: number|null) {
  return statement(ctx, `INSERT INTO assist_routing_jobs(ticket_id,run_id,policy_version,consent)
    SELECT t.id,s.id,p.version,CASE WHEN p.provider='local' THEN NULL ELSE ? END
    FROM ticket_assist_runs s JOIN tickets t ON t.id=s.ticket_id
    JOIN assist_routing_policies p ON p.version=(SELECT max(version) FROM assist_routing_policies)
    WHERE s.id=? AND ${inScope('transfer')}
      AND (s.mode_version=? OR (SELECT scopes FROM assist_modes WHERE version=s.mode_version) IS NULL)
      AND (p.provider='local' OR p.provider=?) AND t.group_id='helpdesk' AND t.assignee_id IS NULL
      AND t.priority>=3 AND t.version=1 AND NOT EXISTS (SELECT 1 FROM automation_runs WHERE ticket_id=t.id)
      AND ` + committed, consent, event, limited, consent, event);
}
