import { checkLinkedText, checkReplies } from './policy-reply.js';
import { validLinks } from './article-policy-links.js';
import { activeActor, visibleArticle } from './store.js';

type Db = D1Database | D1DatabaseSession;

export interface AssistArticle {
  id: string;
  version: number;
  title: string;
  body: string;
  score: number;
}

interface SearchRow extends AssistArticle {
  category: string;
  visibility: string;
  department: string | null;
}

// Words such as 社内 and "my" can otherwise pull in unrelated articles.
// Keep a literal phrase for exact lookups, including text written in hiragana.
const common = new Set([
  '社内', '会社', '今日', '昨日', '今朝', '自分', '現在', '状況', '方法', '確認', '必要',
  'an', 'and', 'are', 'as', 'at', 'be', 'but', 'can', 'cannot', 'could', 'did', 'do', 'does',
  'don', 'for', 'from', 'get', 'have', 'help', 'how', 'in', 'is', 'it', 'me', 'my', 'need', 'not',
  'of', 'on', 'or', 'please', 'that', 'the', 'this', 'to', 'was', 'what', 'when', 'with', 'you',
]);
const symptoms = new Set([
  'エラー', '接続', '起動', '再起動', '表示', '利用', '問題', '設定', '発生', '失敗',
  'connect', 'connection', 'error', 'issue', 'problem', 'start', 'use', 'work', 'working',
]);

export function searchTerms(text: string, includePhrase = true) {
  const normalized = text.normalize('NFKC').trim().toLowerCase();
  const terms = new Set<string>();
  const pattern = /[a-z0-9][a-z0-9.+#_-]*|[ァ-ヶー]{2,}|[一-龯々]{2,}/g;
  for (const match of normalized.matchAll(pattern)) {
    const term = match[0].replace(/[._-]+$/, '');
    if (term.length >= 2 && term.length <= 40 && !common.has(term)) terms.add(term);
    if (terms.size >= 8) break;
  }
  // A printer error should not match every article mentioning an error.
  if ([...terms].some((term) => !symptoms.has(term))) {
    for (const term of terms) if (symptoms.has(term)) terms.delete(term);
  }
  if (includePhrase && !normalized.includes('\n') && normalized.length >= 2 && normalized.length <= 200 && !common.has(normalized)
    && /[\p{Letter}\p{Number}]/u.test(normalized)) terms.add(normalized);
  return [...terms];
}

// A requester may themselves be staff. Their role must never expand the
// evidence shared with a model to include support-only or other teams' KB.
export const assistVisibility = `(v.visibility = 'company'
  OR (v.visibility = 'department' AND v.department = u.department))`;

type RankedRow<M> = M extends 'assist' ? SearchRow & { links:string; broken:number } : SearchRow;
export async function rankedArticles<M extends 'manual' | 'chat' | 'assist'>(db: Db, userId: string, query: string, mode: M) {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const access = mode === 'assist' ? assistVisibility : visibleArticle;
  const body = mode === 'assist' ? 'substr(v.body,1,1200)' : 'v.body';
  // Score only the evidence the assistant can use. Rank before applying
  // the limit so a matching title can beat an arbitrary number of body hits.
  const score = terms.map((_, i) => {
    const term = '?' + (i + 1);
    return `4 * (instr(lower(v.title),${term}) > 0) + (instr(lower(${body}),${term}) > 0)`
      + (mode === 'chat' ? ` + (instr(lower(v.category),${term}) > 0)` : '');
  }).join(' + ');
  return (await db.prepare(`SELECT a.id,v.version,v.title,${mode === 'chat' ? "''" : body} AS body,v.category,v.visibility,v.department,
      ${mode==='assist' ? `v.policy_links AS links,CASE WHEN v.policy_links='[]' THEN 0 ELSE NOT (${validLinks('v.policy_links')}) END AS broken,` : ''}
      ${score} AS score
    FROM articles a
    JOIN article_versions v ON v.article_id = a.id AND v.version = a.published_version
    JOIN users u ON ${activeActor}
    WHERE ${access} AND score > 0
    ORDER BY score DESC,${mode === 'chat' ? 'v.created_at DESC,' : ''}a.id
    LIMIT ${mode === 'manual' ? 5 : 3}`).bind(...terms, userId).all<RankedRow<M>>()).results;
}

// Never expose link metadata to providers. A conflict must not promote a
// lower-ranked match into an automatic answer.
export const samePublication = '(SELECT stamp FROM assist_publication)=?';

export async function draftEvidence(db: D1DatabaseSession, requesterId: string, query: string, persist=false) {
  const publication = await db.prepare('SELECT stamp FROM assist_publication').first<string>('stamp');
  if (!publication) throw Error('Missing publication generation');
  const rows = await rankedArticles(db, requesterId, query, 'assist');
  const company = rows.filter(row=>row.visibility==='company');
  const check = rows.length ? await checkReplies(db,company.map(a=>a.id),persist,true) : null;
  const conflicts = check?.blocked ?? new Map<string,string>();
  for (const row of rows) {
    if (row.broken || (row.visibility==='company' &&
        !check?.articles.some(a=>a.id===row.id && a.version===row.version))) conflicts.set(row.id,'changed');
  }
  await checkLinkedText(db,rows.filter(a=>a.visibility!=='company'),conflicts);
  return { articles:conflicts.size ? [] : evidence(rows), sourceConflict:conflicts.size>0,
    onlyContradictions:conflicts.size>0 && [...conflicts.values()].every(reason=>reason==='contradiction'),
    publication, policyStamp:check?.stamp ?? null };
}

export async function assistSearch(db: Db, requesterId: string, query: string): Promise<AssistArticle[]> {
  return evidence(await rankedArticles(db, requesterId, query, 'assist'));
}

function evidence(rows:SearchRow[]) {
  return rows.map(({ id, version, title, body, score }) => ({ id, version, title, body, score }));
}
