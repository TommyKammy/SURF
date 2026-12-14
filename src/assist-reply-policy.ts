import { inScope, assistProviders, keywordIn, providers, type Provider } from './assist-common.js';
import { restrictedText } from './assist-restricted.js';
export { restrictedText } from './assist-restricted.js';
import { checkReplies, notStopped, sameSnapshot } from './policy-reply.js';
import { articleDraft } from './assist-provider.js';
import { choice, field, forbidden, integer, invalid, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';
import { activeActor, commit, committed, replayed, rows, statement, type Context } from './store.js';

type Publication = { id: string; version: number; title: string; body: string };
type Selection = { id: string; version: number; keyword: string };
type Policy = { version: number; provider: Provider | 'off'; articles: string };

export function approvedText(article: Publication) {
  const text = article.body.trim().replace(/\r\n/g, '\n');
  if (article.body.length > 1200 || restrictedText(article.title + '\n' + text)) return '';
  const excerpt = articleDraft(text);
  return text === excerpt ? excerpt : '';
}

function parse(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 8) return invalid('自動返信に使える記事は8件までです。');
  const ids = new Set<string>();
  const terms = new Set<string>();
  return raw.map((item): Selection => {
    if (!item || typeof item !== 'object' || Object.keys(item).some(k => !['id','version','keyword'].includes(k))) {
      return invalid('記事とキーワードを確認してください。');
    }
    const id = field(item.id, '記事', 80);
    const version = integer(item.version, 1, 2147483647);
    const keyword = field(item.keyword, 'キーワード', 48, 3).normalize('NFKC').trim();
    const key = keyword.toLowerCase();
    if ([...key].length < 3 || key.length > 48 || !/\p{L}/u.test(key) || /[\r\n]/.test(key)) {
      return invalid('キーワードは文字を含む3〜48文字で指定してください。');
    }
    if (ids.has(id) || terms.has(key)) return invalid('記事とキーワードは重複できません。');
    ids.add(id);
    terms.add(key);
    return { id, version, keyword };
  });
}

const published = `SELECT a.id,v.title,v.version,v.body FROM articles a
  JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
  WHERE v.visibility='company' AND length(v.body)<=1200`;
const selected = `a.id IN (SELECT json_extract(value,'$.id') FROM json_each(?))`;

export async function autoReplySettings(ctx: Context, env: Env, url: URL) {
  if (ctx.actor.role !== 'admin') return forbidden();
  const available = assistProviders(env);
  const read = async () => {
    const q = field(url.searchParams.get('q') ?? '', '検索語', 100, 0);
    const current = await ctx.db.prepare('SELECT version,provider,articles FROM assist_reply_policies ORDER BY version DESC LIMIT 1')
      .first<Policy>();
    if (!current) return missing();
    const articles: Selection[] = JSON.parse(current.articles);
    const results = await rows<Publication>(statement(ctx, published + ` AND (` + selected + ` OR instr(lower(v.title),lower(?))>0)
      ORDER BY (` + selected + `) DESC,v.created_at DESC,a.id LIMIT 100`, current.articles, q, current.articles));
    const candidates = results.flatMap(article => {
      const body = approvedText(article);
      return body ? [{ ...article, body }] : [];
    }).slice(0, 30 + articles.length);
    const check=await checkReplies(ctx.db,candidates.map(a=>a.id));
    const evaluated=candidates.map(article=>{
      const live=check.articles.find(a=>a.id===article.id && a.version===article.version);
      const blocked=live ? check.blocked.get(article.id) : 'changed';
      return {...article,...blocked?{blocked}:{},...live?.stopped ? {stoppedVersion:live.stopped}:{}};
    });
    const suspended=articles.filter(item=>evaluated.some(a=>a.id===item.id &&
      (a.blocked || a.stoppedVersion===item.version))).length;
    return json({ ...current, articles, providers:available, candidates:evaluated, suspended });
  };
  if (ctx.request.method === 'GET') return read();
  if (ctx.request.method !== 'PUT') return missing();
  const body = await jsonInput(ctx.request, ['version','provider','articles']);
  const version = integer(body.version, 1, 2147483646);
  const provider = choice(body.provider, ['off','local', ...providers] as const);
  const articles = parse(body.articles);
  const action = 'automation.reply.configure';
  const input = [version, provider, articles];
  if (await replayed(ctx, action, input)) return read();
  const serialized = JSON.stringify(articles);
  let stamp='';
  if (provider !== 'off') {
    if (provider !== 'local' && !available.includes(provider)) return invalid('指定したモデルを利用できません。');
    if (!articles.length) return invalid('許可する記事を選択してください。');
    const check=await checkReplies(ctx.db,articles.map(a=>a.id));
    stamp=check.stamp;
    const found=check.articles;
    for (const item of articles) {
      const article = found.find(a => a.id === item.id && a.version === item.version);
      if (!article || !approvedText(article)) return invalid('自動返信に利用できる全社公開記事の最新版を選択してください。');
      if(check.blocked.has(item.id)) return invalid('規程の見直し対象です。修正・レビュー済みの公開版を確認してください。');
      if (!keywordIn(article.title.normalize('NFKC').toLowerCase(), item.keyword)) {
        return invalid('記事のタイトルに含まれるキーワードを指定してください。');
      }
    }
  }
  const currentVersions = ` AND (SELECT count(*) FROM json_each(?) r JOIN articles a
      ON a.id=json_extract(r.value,'$.id') AND a.published_version=json_extract(r.value,'$.version')
      JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
      WHERE v.visibility='company' AND ${notStopped})=? AND ${sameSnapshot}`;
  await commit(ctx, {
    action, target:'assist-auto-reply', input,
    gate:`SELECT 1 FROM users u WHERE ` + activeActor + ` AND u.role='admin'
      AND (SELECT max(version) FROM assist_reply_policies)=?` + (provider === 'off' ? '' : currentVersions),
    gateArgs:[ctx.actor.id, version, ...(provider === 'off' ? [] : [serialized, articles.length, stamp])],
    detail:"json_object('version',?,'provider',?,'articles',json(?))",
    detailArgs:[version+1, provider, JSON.stringify(articles.map(({ id, version }) => ({ id, version })))],
    write:(event, now) => [statement(ctx, `INSERT INTO assist_reply_policies(version,provider,articles,event_id,created_at)
      SELECT ?,?,?,?,? WHERE ` + committed, version+1, provider, serialized, event, now, event)],
  });
  return read();
}

export function replyIntake(ctx: Context, event: string, consent: Provider, dialogue:boolean) {
  return statement(ctx, `INSERT INTO assist_reply_jobs(ticket_id,run_id,policy_version,provider,followup_version,dialogue)
    SELECT t.id,s.id,p.version,p.provider,
      (SELECT CASE WHEN follow_up=1 AND provider<>'off' THEN version END
       FROM assist_routing_policies ORDER BY version DESC LIMIT 1),?
    FROM ticket_assist_runs s JOIN tickets t ON t.id=s.ticket_id
    JOIN assist_reply_policies p ON p.version=(SELECT max(version) FROM assist_reply_policies)
    WHERE s.id=? AND ${inScope('answer')}
      AND p.provider=? AND t.group_id='helpdesk' AND t.assignee_id IS NULL
      AND t.priority=4 AND t.category<>'account' AND t.version=1
      AND NOT EXISTS (SELECT 1 FROM automation_runs WHERE ticket_id=t.id)
      AND ` + committed, Number(dialogue), event, consent, event);
}
