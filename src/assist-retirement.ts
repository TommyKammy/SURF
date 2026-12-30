import { principalCondition, type Context } from './store.js';

// Retired external automatic jobs never run. Finish a bounded batch of them
// and move only their unfinished reply dialogues to a human. Local records
// and already completed jobs stay untouched.
type Candidate = { kind: 'reply' | 'routing'; ticket_id: string; run_id: string };

const externalReply = (alias: string) => `${alias}.state IN ('pending','running')
  AND (${alias}.provider NOT IN ('off','local') OR EXISTS (
    SELECT 1 FROM assist_reply_policies p
    WHERE p.version=${alias}.policy_version AND p.provider NOT IN ('off','local')))`;
const externalRouting = (alias: string) => `${alias}.state IN ('pending','running')
  AND (${alias}.consent IS NOT NULL OR EXISTS (
    SELECT 1 FROM assist_routing_policies p
    WHERE p.version=${alias}.policy_version AND p.provider NOT IN ('off','local')))`;

export async function retireExternalJobs(ctx: Context, limit = 100) {
  const principal = principalCondition(ctx);
  const { results } = await ctx.db.prepare(`SELECT kind,ticket_id,run_id FROM (
      SELECT 'reply' AS kind,j.ticket_id,j.run_id
      FROM assist_reply_jobs j WHERE ${externalReply('j')}
      UNION ALL
      SELECT 'routing' AS kind,j.ticket_id,j.run_id
      FROM assist_routing_jobs j WHERE ${externalRouting('j')}
    ) ORDER BY kind,ticket_id,run_id LIMIT ?`).bind(limit).all<Candidate>();
  if (!results.length) return 0;
  // One JSON argument per list keeps every statement within D1's bound-parameter limit.
  const runs = (kind: Candidate['kind']) => results.filter(row => row.kind === kind).map(row => row.run_id);
  const reply = runs('reply');
  const routing = runs('routing');
  const selected = '(SELECT value FROM json_each(?))';
  const now = new Date().toISOString();
  const updates: D1PreparedStatement[] = [];
  let replyUpdate = -1;
  let routingUpdate = -1;
  if (reply.length) {
    updates.push(ctx.db.prepare(`UPDATE assist_dialogs SET state='human',reason=coalesce(reason,'unconfirmed')
      WHERE state IN ('asking','checking') AND run_id IN ${selected}
        AND EXISTS (SELECT 1 FROM assist_reply_jobs j
          WHERE j.run_id=assist_dialogs.run_id AND ${externalReply('j')})
        AND EXISTS (${principal.sql})`)
      .bind(JSON.stringify(reply), ...principal.args));
    replyUpdate = updates.length;
    updates.push(ctx.db.prepare(`UPDATE assist_reply_jobs AS j
      SET state='failed',outcome='unavailable',finished_at=?
      WHERE j.run_id IN ${selected} AND ${externalReply('j')}
        AND EXISTS (${principal.sql})`)
      .bind(now, JSON.stringify(reply), ...principal.args));
  }
  if (routing.length) {
    routingUpdate = updates.length;
    updates.push(ctx.db.prepare(`UPDATE assist_routing_jobs AS j
      SET state='failed',outcome='provider_disabled',finished_at=?
      WHERE j.run_id IN ${selected} AND ${externalRouting('j')}
        AND EXISTS (${principal.sql})`)
      .bind(now, JSON.stringify(routing), ...principal.args));
  }
  const changed = await ctx.db.batch(updates);
  return (replyUpdate >= 0 ? Number(changed[replyUpdate]?.meta.changes ?? 0) : 0)
    + (routingUpdate >= 0 ? Number(changed[routingUpdate]?.meta.changes ?? 0) : 0);
}
