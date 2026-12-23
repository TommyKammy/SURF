import { checkLinkedText, checkReplies } from './policy-reply.js';
import { validLinks } from './article-policy-links.js';
import { activeActor, visibleArticle } from './store.js';
import { keywordIn } from './assist-common.js';
import { aliases } from '../public/intake-guidance.js';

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

function tokens(normalized:string) {
  const terms = new Set<string>();
  const pattern = /[a-z0-9][a-z0-9.+#_-]*|[ァ-ヶー]{2,}|[一-龯々]{2,}/g;
  for (const match of normalized.matchAll(pattern)) {
    const term = match[0].replace(/[._-]+$/, '');
    if (term.length >= 2 && term.length <= 40 && !common.has(term)) terms.add(term);
    if (terms.size >= 8) break;
  }
  return terms;
}

export function searchTerms(text: string, includePhrase = true) {
  const normalized = text.normalize('NFKC').trim().toLowerCase();
  const terms = tokens(normalized);
  // A printer error should not match every article mentioning an error.
  if ([...terms].some((term) => !symptoms.has(term))) {
    for (const term of terms) if (symptoms.has(term)) terms.delete(term);
  }
  if (includePhrase && !normalized.includes('\n') && normalized.length >= 2 && normalized.length <= 200 && !common.has(normalized)
    && /[\p{Letter}\p{Number}]/u.test(normalized)) terms.add(normalized);
  return [...terms];
}

// Strip trailing Japanese function words so a title phrase such as
// "接続できないとき" can be offered as a keyword on its own.
const phraseSuffixes = [
  'について', 'における', 'として', 'ときは', '場合は', 'から', 'まで', 'より', 'など',
  'とき', '場合', 'ため', 'こと', 'もの', 'の', 'を', 'が', 'に', 'で', 'は', 'へ', 'と', 'も', 'や', 'か', 'ね', 'よ',
].sort((a, b) => b.length - a.length);

function titlePhrases(headline: string) {
  const phrases = new Set<string>();
  const pattern = /[\p{Script=Han}\p{Script=Katakana}ー々]+[\p{Script=Hiragana}]+/gu;
  for (const match of headline.matchAll(pattern)) {
    let term = match[0];
    let changed = true;
    while (changed) {
      changed = false;
      for (const suffix of phraseSuffixes) {
        if (term.endsWith(suffix) && term.length > suffix.length) {
          term = term.slice(0, -suffix.length);
          changed = true;
          break;
        }
      }
    }
    if ([...term].length >= 3) phrases.add(term);
  }
  return [...phrases];
}

// Suggest only title terms that satisfy the saved-keyword validation and
// still leave an independent search term in the same title. Existing terms
// come first; mixed kanji/kana phrases are an additional source of candidates.
export function replyKeywords(title: string) {
  const headline = title.normalize('NFKC').toLowerCase();
  const terms = searchTerms(headline, false);
  const candidates = [...terms, ...titlePhrases(headline).filter(term => !terms.includes(term))];
  const usable = candidates.filter(term => {
    if ([...term].length < 3 || term.length > 48 || !/\p{L}/u.test(term) || /[\r\n]/.test(term)
        || !keywordIn(headline, term)) return false;
    return terms.some(other => other !== term && !term.includes(other) && !other.includes(term)
      && !/^\d+$/.test(other) && keywordIn(headline, other));
  });
  // Offer "用紙切れ" rather than the fragment "用紙切" beside it.
  return usable.filter(term => !usable.some(other => other !== term && other.startsWith(term)
    && /^\p{Script=Hiragana}+$/u.test(other.slice(term.length)))).slice(0, 5);
}

// The product is a constraint, not a vote for every article mentioning it.
// Keep concrete symptoms such as 起動 and 接続 even when a product is named.
const generic = new Set(['エラー','不具合','発生','問題','失敗','利用','アプリ','問い合わせ',
  'microsoft','ms','マイクロソフト','google','グーグル','apple','アップル','adobe','アドビ',
  'error','issue','problem','use','work','working','failed','failure','app','application']);
export function issueTerms(query:string, application:string) {
  const product=tokens(application.normalize('NFKC').toLowerCase());
  // A localized name next to the brand is still the same product.
  for (const [alias,name] of Object.entries(aliases)) {
    const key=name.toLowerCase();
    if (product.has(key)) product.add(alias);
    if (product.has(alias)) product.add(key);
  }
  return [...tokens(query.normalize('NFKC').toLowerCase())]
    .filter(term=>!product.has(term) && !generic.has(term));
}

// SQLite GLOB is bound as data. Quote its metacharacters and require the
// same ASCII word boundaries as the client (Word is not WordPress).
function productPattern(application:string) {
  const name=application.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const left=/^[a-z0-9_]/.test(name) ? '[^a-z0-9_]' : '';
  const right=/[a-z0-9_]$/.test(name) ? '[^a-z0-9_]' : '';
  return '*'+left+name.replace(/[*?\[]/g,c=>'['+c+']')+right+'*';
}

// A requester may themselves be staff. Their role must never expand the
// evidence shared with a model to include support-only or other teams' KB.
export const assistVisibility = `(v.visibility = 'company'
  OR (v.visibility = 'department' AND v.department = u.department))`;

type RankedRow<M> = M extends 'assist' ? SearchRow & { links:string; broken:number } : SearchRow;
export async function rankedArticles<M extends 'manual' | 'chat' | 'assist'>(db: Db, userId: string, query: string, mode: M, application?:string|null) {
  const terms = application ? issueTerms(query,application) : searchTerms(query);
  if (!terms.length) return [];
  const access = mode === 'assist' ? assistVisibility : visibleArticle;
  const body = mode === 'assist' ? 'substr(v.body,1,1200)' : 'v.body';
  // Score only the evidence the assistant can use. Rank before applying
  // the limit so a matching title can beat an arbitrary number of body hits.
  const score = terms.map((_, i) => {
    const term = '?' + (i + 1);
    if (application) return `4 * (instr(lower(v.title),${term}) > 0)`;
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
      ${application ? "AND (' ' || lower(v.title) || ' ') GLOB ?" : ''}
    ORDER BY score DESC,${mode === 'chat' ? 'v.created_at DESC,' : ''}a.id
    LIMIT ${mode === 'manual' ? 5 : 3}`).bind(...terms,userId,...(application?[productPattern(application)]:[])).all<RankedRow<M>>()).results;
}

// Never expose link metadata to providers. A conflict must not promote a
// lower-ranked match into an automatic answer.
export const samePublication = '(SELECT stamp FROM assist_publication)=?';

export async function draftEvidence(db: D1DatabaseSession, requesterId: string, query: string, persist=false, application?:string|null) {
  const publication = await db.prepare('SELECT stamp FROM assist_publication').first<string>('stamp');
  if (!publication) throw Error('Missing publication generation');
  const rows = await rankedArticles(db, requesterId, query, 'assist', application);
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
