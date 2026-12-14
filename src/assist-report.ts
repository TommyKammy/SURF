import { eligible } from './policy-access.js';
import { permitted } from './assist-regulations.js';
import { providers } from './assist-common.js';
import { auditorGrantFor, auditorLogWindow } from './governance.js';
import { choice, forbidden, integer, invalid, json } from './http.js';
import { activeActor, staffTicket, statement, visibleArticle, type Context, type Value } from './store.js';

const day = 86400000;
const jst = 9 * 3600000;
const pageSize = 12;
const reviewLimit = 8;

function dateInput(input: string | null, fallback: number) {
  if (input === null) return fallback;
  const value = Date.parse(input + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || !Number.isFinite(value) || value < 0 ||
      new Date(value).toISOString().slice(0, 10) !== input) return invalid('集計日を確認してください。');
  return value;
}

type Counts = {
  replies: number; confirmed: number; reopened: number; transferred: number; helpdesk: number;
};
type Evidence = { articleId?: string | null; policyId?: string | null; code?:string|null; edition?:string|null; version: number; title: string | null; current: number };
type Review = Evidence & {
  ticketId: string; kind: string; number: number; handling: 'transferred' | 'helpdesk' | 'reopened'; occurredAt: string;
};

function metrics({ replies, confirmed, reopened, transferred, helpdesk }: Counts) {
  const percent = (n: number, base: number) => base === 0 ? null : Math.round(n * 1000 / base) / 10;
  const selfResolved = confirmed - reopened;
  const humanRequested = transferred + helpdesk;
  return {
    replies, confirmed, selfResolved, reopened, transferred, helpdesk, humanRequested,
    unconfirmed: replies - confirmed - humanRequested,
    selfResolutionRate: percent(selfResolved, replies),
    handoffRate: percent(humanRequested, replies),
    transferRate: percent(transferred, replies),
    reopenRate: percent(reopened, confirmed),
  };
}

// The ticket stays in the original article-version bucket even if the article
// is withdrawn. This report names non-current revisions for admins only.
const current = `(a.published_version=x.version AND ` + visibleArticle + `)`;
const readable = `(u.role='admin' OR ` + current + `)`;
const articleFields = `'articleId',CASE WHEN ` + readable + ` THEN x.source_id END,
  'version',x.version,'title',CASE WHEN ` + readable + ` THEN v.title END,
  'current',coalesce(` + current + `,0)`;
const articleJoin = `JOIN articles a ON a.id=x.source_id
  JOIN article_versions v ON v.article_id=x.source_id AND v.version=x.version`;

// Grant IDs may change when a clause is stopped and enabled again. Group
// by the version actually quoted, across clauses and grant generations.
const policyJoin=`JOIN policy_versions v ON v.id=x.source_id
  JOIN policy_decisions d ON d.version_id=v.id LEFT JOIN policy_withdrawals w ON w.code=v.code`;
const policyReadable=`(${eligible('u')} AND (u.role='admin' OR (${permitted})))`;
const policyFields=`'policyId',CASE WHEN ${policyReadable} THEN v.id END,
  'code',CASE WHEN ${policyReadable} THEN v.code END,
  'edition',CASE WHEN ${policyReadable} THEN v.edition END,
  'title',CASE WHEN ${policyReadable} THEN v.title END,
  'version',x.version,'current',(${permitted} AND ${eligible('u')})`;

export async function assistReport(ctx: Context, url: URL) {
  if (ctx.actor.role !== 'admin' && ctx.actor.role !== 'agent') return forbidden();
  const params = url.searchParams;
  for (const key of params.keys()) {
    if (!['from','to','provider','kind','page','source'].includes(key) || params.getAll(key).length !== 1) {
      return invalid('集計条件を確認してください。');
    }
  }
  const policy=choice(params.get('source')??'article',['article','policy'] as const)==='policy';
  const fields=policy?policyFields:articleFields;
  const evidenceJoin=policy?policyJoin:articleJoin;
  const now = Date.now();
  // Date pickers represent whole calendar days in Japan in every locale.
  const to = dateInput(params.get('to'), Math.floor((now + jst) / day) * day);
  const from = dateInput(params.get('from'), Math.max(0, to - 29 * day));
  if (from > to || to - from >= 366 * day) return invalid('開始日から終了日までを1〜366日で指定してください。');
  const kind = params.has('kind') ? choice(params.get('kind'), ['incident','request'] as const) : null;
  const provider = params.has('provider') ? choice(params.get('provider'), ['local', ...providers] as const) : null;
  const page = integer(Number(params.get('page') ?? '1'), 1, 1_000_000);
  const grant = await auditorGrantFor(ctx.db, ctx.actor.id);
  const window = auditorLogWindow(grant, new Date(from - jst).toISOString(),
    new Date(Math.min(now, to + day - jst - 1)).toISOString());
  const filters = {
    from: new Date(from).toISOString().slice(0, 10), to: new Date(to).toISOString().slice(0, 10),
    ...(policy?{source:'policy'}:{}), provider, kind, startsAt:window.from, asOf:window.to, bounded:window.bounded,
  };

  // One snapshot for every denominator, article and ticket link. A reopen is
  // historical evidence, even if the same case was subsequently resolved.
  // Only grouped counts and two bounded lists cross the D1/Worker boundary.
  const where = [`j.state='answered'`, 'j.finished_at BETWEEN ? AND ?', staffTicket];
  const args: Value[] = [window.to, ctx.actor.id, window.to, window.from, window.to];
  if (kind) { where.push('t.kind=?'); args.push(kind); }
  if (provider) { where.push(policy?"'local'=?":'j.provider=?'); args.push(provider); }
  const result = await statement(ctx, `WITH cohort AS MATERIALIZED (
    SELECT ${policy ? 'g.version_id AS source_id,pv.revision' : 'j.article_id AS source_id,j.article_version'} AS version,t.id,t.kind,t.number,
      o.handling,o.responded_at,
      CASE WHEN o.outcome='resolved' THEN (SELECT max(e.occurred_at) FROM ticket_sla_events e
        WHERE e.ticket_id=t.id AND e.kind='reopened' AND e.occurred_at BETWEEN o.responded_at AND ?) END AS reopened_at
    FROM ${policy ? `policy_auto_jobs j JOIN policy_reply_grants g ON g.seq=j.grant_seq
      JOIN policy_versions pv ON pv.id=g.version_id` : 'assist_reply_jobs j'}
    JOIN tickets t ON t.id=j.ticket_id JOIN users u ON ` + activeActor + `
    LEFT JOIN ${policy?'policy_auto_outcomes':'assist_reply_outcomes'} o ON o.ticket_id=t.id AND o.reply_id=j.reply_id
      AND o.responded_at BETWEEN j.finished_at AND ?
    WHERE ` + where.join(' AND ') + `
  ), versions AS MATERIALIZED (
    SELECT source_id,version,count(*) AS replies,count(reopened_at) AS reopened,
      count(*) FILTER (WHERE handling='resolved') AS confirmed,
      count(*) FILTER (WHERE handling='transferred') AS transferred,
      count(*) FILTER (WHERE handling='helpdesk') AS helpdesk
    FROM cohort GROUP BY source_id,version
  ), ranked AS (
    SELECT * FROM versions ORDER BY reopened+transferred+helpdesk DESC,replies DESC,source_id,version DESC
    LIMIT ? OFFSET ?
  ), recent AS (
    SELECT *,coalesce(reopened_at,responded_at) AS occurred_at FROM cohort
    WHERE reopened_at IS NOT NULL OR handling IN ('transferred','helpdesk')
    ORDER BY occurred_at DESC,number DESC LIMIT ?
  ), totals AS (
    SELECT count(*) AS versions,coalesce(sum(replies),0) AS replies,coalesce(sum(confirmed),0) AS confirmed,
      coalesce(sum(reopened),0) AS reopened,coalesce(sum(transferred),0) AS transferred,
      coalesce(sum(helpdesk),0) AS helpdesk FROM versions
  )
  SELECT totals.*,
    (SELECT json_group_array(json_object(` + fields + `,
      'replies',x.replies,'confirmed',x.confirmed,'reopened',x.reopened,'transferred',x.transferred,'helpdesk',x.helpdesk)
      ORDER BY x.reopened+x.transferred+x.helpdesk DESC,x.replies DESC,x.source_id,x.version DESC)
      FROM ranked x ` + evidenceJoin + `) AS sources,
    (SELECT json_group_array(json_object(` + fields + `,
      'ticketId',x.id,'number',x.number,'kind',x.kind,'occurredAt',x.occurred_at,
      'handling',CASE WHEN x.reopened_at IS NOT NULL THEN 'reopened' ELSE x.handling END)
      ORDER BY x.occurred_at DESC,x.number DESC)
      FROM recent x ` + evidenceJoin + `) AS review
  FROM totals JOIN users u ON ` + activeActor + ` AND u.role IN ('admin','agent') AND u.authz_version=?`,
  ...args, pageSize, (page - 1) * pageSize, reviewLimit, ctx.actor.id, ctx.actor.authz_version)
    .first<Counts & {versions:number; sources:string; review:string}>();
  if (!result) return forbidden();
  const sources: (Evidence & Counts)[] = JSON.parse(result.sources);
  const review: Review[] = JSON.parse(result.review);
  return json({
    filters, total:metrics(result), page, pageSize, versions:result.versions, reviewLimit,
    [policy?'policies':'articles']:sources.map(row => ({
      ...(policy?{policyId:row.policyId,code:row.code,edition:row.edition}:{articleId:row.articleId}),
      title:row.title, version:row.version, current:!!row.current, ...metrics(row) })),
    review:review.map(row => ({ ...row, current:!!row.current })),
  });
}
