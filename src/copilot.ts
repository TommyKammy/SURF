import { keywordIn, protectedReason, type Ticket } from './assist-common.js';
import { searchTerms } from './assist-search.js';
import { validLinks } from './article-policy-links.js';
import { auditorGrantFor } from './governance.js';
import { applicationNames } from './incident-intake.js';
import { splitClauses } from './policy-clauses.js';
import { eligible, hash, status as policyStatus } from './policy-access.js';
import { forbidden, invalid, json, missing, uuid } from './http.js';
import { activeActor, staffTicket, statement, type Context } from './store.js';
import { softwareTargets } from '../public/intake-guidance.js';

type Weight = { word: string; weight: number };
type TicketRow = Ticket & {
  number: number; status: string; incident_state: string | null;
  application: string | null; channel: string | null;
  reply_count: number; last_speaker: string | null; staff_replies: number;
};
type ArticleRow = { id: string; version: number; title: string; category: string; body: string; rough: number };
type PolicyRow = {
  id: string; code: string; title: string; edition: string; revision: number; body: string;
  body_sha256: string; ordinal: number; heading: string; content: string; rough: number;
};
type SimilarRow = {
  id: string; number: number; kind: string; title: string; description: string;
  category: string; status: string; resolved_at: string; application: string | null;
  resolution_body: string | null;
};

const symptomWords = [
  'エラー', '接続', '起動', '再起動', '表示', '利用', '問題', '設定', '発生', '失敗',
  'connect', 'connection', 'error', 'issue', 'problem', 'start', 'use', 'work', 'working',
];
const genericKeywords = new Set([
  'エラー', '問題', '対応', '確認', '依頼', 'お願い', '質問', '手順', '方法', '状況', '相談',
  '表示', '発生', '利用', '失敗', '設定', '操作', '起動', '接続', '再起動', '不具合',
  'error', 'issue', 'problem', 'help', 'request', 'failed', 'failure', 'connect', 'connection',
  'start', 'use', 'work', 'working', 'please', 'unable', 'using',
]);

function lower(value: string) {
  return value.normalize('NFKC').toLowerCase();
}

function addTerm(map: Map<string, number>, raw: string, weight: number) {
  const word = raw.trim().toLowerCase();
  if (word.length < 2 || word.length > 40) return;
  map.set(word, Math.max(map.get(word) ?? 0, weight));
}

function weightedTerms(ticket: { title: string; description: string; application?: string | null }, symptoms: boolean): Weight[] {
  const text = `${ticket.title}\n${ticket.description}`;
  const terms = new Map<string, number>();
  for (const word of searchTerms(text, false)) addTerm(terms, word, 5);
  if (ticket.application) {
    for (const word of searchTerms(ticket.application, false)) addTerm(terms, word, 6);
    const app = lower(ticket.application).trim();
    if (app.length >= 2 && app.length <= 40 && !app.includes('\n')) addTerm(terms, app, 6);
  }
  if (symptoms) {
    const normalized = lower(text);
    for (const word of symptomWords) {
      if (!terms.has(word) && keywordIn(normalized, word)) addTerm(terms, word, 1);
    }
  }
  return [...terms].slice(0, 18).map(([word, weight]) => ({ word, weight }));
}

function compact(value: unknown, max: number) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join('') + '…';
}

function truncate(value: unknown, max: number) {
  const text = String(value ?? '').trim();
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join('') + '…';
}

const applicationExpr = (ctx: Context, alias: string) => ctx.company
  ? `(SELECT CASE WHEN json_extract(o.detail,'$.intake.topic')='teams' THEN 'Teams'
      ELSE json_extract(o.detail,'$.intake.application') END
      FROM operations o WHERE o.target_id=${alias}.id AND o.action='ticket.create' LIMIT 1)`
  : 'NULL';

const channelExpr = (ctx: Context) => ctx.company
  ? `(SELECT coalesce(json_extract(o.detail,'$.intake.channel'),'portal')
      FROM operations o WHERE o.target_id=t.id AND o.action='ticket.create' LIMIT 1)`
  : `'portal'`;

function scoreArticle(row: ArticleRow, terms: Weight[]) {
  const title = lower(row.title);
  const category = lower(row.category);
  const body = lower(row.body.slice(0, 6000));
  let score = 0;
  for (const { word, weight } of terms) {
    if (keywordIn(title, word)) score += weight * 4;
    if (keywordIn(category, word)) score += weight * 2;
    if (keywordIn(body, word)) score += weight;
  }
  return score;
}

function scorePolicy(row: PolicyRow, terms: Weight[]) {
  const title = lower(row.title);
  const heading = lower(row.heading);
  const content = lower(row.content);
  let score = 0;
  for (const { word, weight } of terms) {
    if (keywordIn(title, word)) score += weight * 2;
    if (keywordIn(heading, word)) score += weight * 3;
    if (keywordIn(content, word)) score += weight;
  }
  return score;
}

function similarKeywords(ticket: { title: string; description: string }) {
  const text = `${ticket.title}\n${ticket.description}`;
  return [...new Set(searchTerms(text, false))]
    .map((term) => term.toLowerCase())
    .filter((term) => !genericKeywords.has(term) && term.length >= 2);
}

function questionsFor(ticket: TicketRow) {
  if (ticket.staff_replies > 0) return [];
  const text = `${ticket.title}\n${ticket.description}`.normalize('NFKC');
  const japanese = /[ぁ-んァ-ヶ一-龯]/.test(text);
  const ask = japanese ? {
    error: '表示されたエラーの文言や番号を、機密情報を除いて教えてください。',
    app: 'どのアプリで起きていますか？',
    action: '問題が起きる直前に、どの操作をしましたか？',
    frequency: '同じ操作をするたびに起きますか？',
  } : {
    error: 'What error message or code appeared? Please omit confidential information.',
    app: 'Which application is affected?',
    action: 'What did you do immediately before the issue occurred?',
    frequency: 'Does this happen every time you repeat that step?',
  };
  const questions: string[] = [];
  const errorMention = /エラー|error|失敗|failed|できません|cannot|表示され|出ます|不具合|issue|problem|固ま|真っ白|落ちる|クラッシュ|crash|動かない|動きません|使えない|使えません|開けない|開けません|つながらない|繋がらない|接続できない|not working|broken|unable/i.test(text);
  const errorDetail = /\b[A-Z]{2,}[-_]?\d{3,}\b/i.test(text)
    || /(?:エラー|error|code|コード|番号)\s*[:：#]?\s*[0-9A-Za-z]{2,}/i.test(text)
    || /[「『"“][^」』"”]{3,}[」』"”]/.test(text)
    || /(?:error|エラー)[^。\n]{0,20}\d{3,}/i.test(text);
  if (errorMention && !errorDetail) questions.push(ask.error);
  const appKnown = Boolean(ticket.application?.trim())
    || softwareTargets(text, applicationNames).size > 0
    || /\b(?:teams|outlook|slack|zoom|chrome|edge|firefox|excel|word|powerpoint|sap|ssrs|alchemia|unitbase|shirase|smarthr|docusign)\b/i.test(text)
    || /(?:アプリ名|アプリケーション名|app name)\s*(?:は|:|：)?\s*[「『"“]?[\p{L}\p{N}._+-]{2,}/iu.test(text);
  if (!appKnown && (ticket.category === 'software' || /アプリ|アプリケーション|\b(?:app|application|software|system)\b/i.test(text))) questions.push(ask.app);
  const action = /操作|実行|クリック|タップ|手順|試し|開く|開い|開け|押す|押し|起動|保存|登録|送信|ログイン|サインイン|更新|削除|作成|設定|click|tried|when I|ran |open|save|sign in|launch|submit|login/i.test(text);
  if (!action) questions.push(ask.action);
  const frequency = /毎回|必ず|ときどき|時々|毎度|いつも|たまに|再現|every time|always|sometimes|only once|reproduc/i.test(text);
  if (!frequency) questions.push(ask.frequency);
  return [...new Set(questions)].slice(0, 2);
}

export async function copilotRoute(ctx: Context, id: string) {
  if (!uuid.test(id)) return invalid('チケットIDを確認してください。');
  if (!['agent', 'admin'].includes(ctx.actor.role) || ctx.company?.approvers.includes(ctx.actor.id)) {
    return forbidden();
  }
  if (await auditorGrantFor(ctx.db, ctx.actor.id)) return forbidden();
  const ticket = await statement(ctx, `SELECT t.id,t.number,t.version,t.requester_id,t.group_id,t.assignee_id,
      t.title,t.description,t.kind,t.priority,t.status,t.category,
      ${ctx.company ? '(SELECT i.state FROM surf_incidents i WHERE i.ticket_id=t.id)' : 'NULL'} AS incident_state,
      ${applicationExpr(ctx, 't')} AS application,
      ${channelExpr(ctx)} AS channel,
      (SELECT count(*) FROM replies r WHERE r.ticket_id=t.id) AS reply_count,
      (SELECT CASE WHEN r.author_id=t.requester_id THEN 'requester' ELSE 'staff' END FROM replies r
        WHERE r.ticket_id=t.id ORDER BY r.created_at DESC,r.rowid DESC LIMIT 1) AS last_speaker,
      (SELECT count(*) FROM replies r WHERE r.ticket_id=t.id
        AND r.author_id<>t.requester_id AND r.author_id<>'surf-assist'
        AND NOT EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=r.id)) AS staff_replies
    FROM tickets t JOIN users u ON ${activeActor}
    WHERE t.id=? AND ${staffTicket} AND t.merged_into_id IS NULL`, ctx.actor.id, id).first<TicketRow>();
  if (!ticket) return missing();

  const articleTerms = weightedTerms(ticket, true);
  const policyTerms = weightedTerms(ticket, false);
  const [articleRows, policyRows, similarRows] = await Promise.all([
    articleTerms.length ? statement(ctx, `WITH terms AS (
        SELECT json_extract(value,'$.word') AS word, CAST(json_extract(value,'$.weight') AS REAL) AS weight
        FROM json_each(?)
      )
      SELECT a.id,v.version,v.title,v.category,v.body,
        (SELECT coalesce(sum(term.weight * (
            4 * (instr(lower(v.title),term.word) > 0)
          + 2 * (instr(lower(v.category),term.word) > 0)
          + 1 * (instr(lower(substr(v.body,1,6000)),term.word) > 0)
        )),0) FROM terms term) AS rough
      FROM articles a
      JOIN article_versions v ON v.article_id=a.id AND v.version=a.published_version
      JOIN users u ON u.id=? AND ${eligible('u')}
      JOIN users req ON req.id=?
      WHERE (v.visibility='company' OR (v.visibility='department'
          AND v.department=req.department AND (u.role='admin' OR v.department=u.department)))
        AND NOT EXISTS (SELECT 1 FROM policy_reply_stops h WHERE h.article_id=a.id AND h.version=v.version)
        AND NOT EXISTS (SELECT 1 FROM article_policy_issues i WHERE i.article_id=a.id AND i.version=v.version)
        AND (v.policy_links='[]' OR ${validLinks('v.policy_links')})
      ORDER BY rough DESC,v.title,a.id LIMIT 18`,
      JSON.stringify(articleTerms), ctx.actor.id, ticket.requester_id).all<ArticleRow>()
      : Promise.resolve({ results: [] as ArticleRow[] }),
    policyTerms.length ? statement(ctx, `WITH terms AS (
        SELECT json_extract(value,'$.word') AS word, CAST(json_extract(value,'$.weight') AS REAL) AS weight
        FROM json_each(?)
      )
      SELECT v.id,v.code,v.title,v.edition,v.revision,v.body,v.body_sha256,c.ordinal,c.heading,c.content,
        (SELECT coalesce(sum(term.weight * (
            2 * (instr(lower(v.title),term.word) > 0)
          + 3 * (instr(lower(c.heading),term.word) > 0)
          + 1 * (instr(lower(c.content),term.word) > 0)
        )),0) FROM terms term) AS rough
      FROM policy_versions v
      JOIN policy_decisions d ON d.version_id=v.id
      LEFT JOIN policy_withdrawals w ON w.code=v.code
      JOIN policy_clauses c ON c.version_id=v.id AND c.body_sha256=v.body_sha256
      JOIN users req ON req.id=?
      JOIN users u ON u.id=? AND ${eligible('u')}
      LEFT JOIN departments dept ON dept.id=v.department_id
      WHERE (${policyStatus})='current' AND v.classification<>'confidential' AND v.allow_ai=1
        AND (v.audience='company'
          OR (v.audience='department' AND dept.title=req.department
            AND (u.role='admin' OR dept.title=u.department))
          OR (v.audience='group' AND v.group_id=?
            AND (u.role='admin' OR EXISTS (SELECT 1 FROM memberships m
              JOIN support_groups g ON g.id=m.group_id AND g.active=1
              WHERE m.user_id=u.id AND m.group_id=v.group_id))))
      ORDER BY rough DESC,v.code,c.ordinal LIMIT 20`,
      JSON.stringify(policyTerms), ticket.requester_id, ctx.actor.id, ticket.group_id).all<PolicyRow>()
      : Promise.resolve({ results: [] as PolicyRow[] }),
    statement(ctx, `WITH resolved_recent AS (
        SELECT t.id,t.number,t.kind,t.title,substr(t.description,1,4000) AS description,
          t.category,t.status,t.requester_id,t.updated_at,coalesce(t.resolved_at,t.updated_at) AS resolved_at,
          ${applicationExpr(ctx, 't')} AS application
        FROM tickets t JOIN users u ON ${activeActor}
        WHERE t.status='resolved' AND t.id<>? AND t.merged_into_id IS NULL
          AND t.parent_ticket_id IS NULL AND ${staffTicket}
        ORDER BY t.updated_at DESC LIMIT 80
      ), closed_recent AS (
        SELECT t.id,t.number,t.kind,t.title,substr(t.description,1,4000) AS description,
          t.category,t.status,t.requester_id,t.updated_at,coalesce(t.resolved_at,t.updated_at) AS resolved_at,
          ${applicationExpr(ctx, 't')} AS application
        FROM tickets t JOIN users u ON ${activeActor}
        WHERE t.status='closed' AND t.id<>? AND t.merged_into_id IS NULL
          AND t.parent_ticket_id IS NULL AND ${staffTicket}
        ORDER BY t.updated_at DESC LIMIT 80
      ), combined AS (
        SELECT * FROM resolved_recent
        UNION ALL
        SELECT * FROM closed_recent
      )
      SELECT c.id,c.number,c.kind,c.title,c.description,c.category,c.status,c.resolved_at,c.application,
        (SELECT r.body FROM replies r
          WHERE r.ticket_id=c.id AND r.visibility='public'
            AND r.author_id<>c.requester_id AND r.author_id<>'surf-assist'
            AND NOT EXISTS (SELECT 1 FROM draflow_notice_replies n WHERE n.reply_id=r.id)
          ORDER BY r.created_at DESC,r.id DESC LIMIT 1) AS resolution_body
      FROM combined c
      ORDER BY c.updated_at DESC,c.number DESC LIMIT 80`,
      ctx.actor.id, ticket.id, ctx.actor.id, ticket.id).all<SimilarRow>(),
  ]);

  const terms = articleTerms;
  const articles = (articleRows.results as ArticleRow[])
    .map((row) => ({ row, score: scoreArticle(row, terms) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score
      || left.row.title.localeCompare(right.row.title) || left.row.id.localeCompare(right.row.id))
    .slice(0, 3)
    .map(({ row }) => ({
      id: row.id, version: row.version, title: row.title, category: row.category,
      excerpt: compact(row.body, 180), body: row.body,
    }));

  const scoredPolicies = (policyRows.results as PolicyRow[])
    .map((row) => ({ row, score: scorePolicy(row, policyTerms) }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score
      || left.row.code.localeCompare(right.row.code) || left.row.ordinal - right.row.ordinal);
  const policies: {
    id: string; code: string; title: string; edition: string; ordinal: number;
    label: string; quote: string;
  }[] = [];
  for (const { row } of scoredPolicies) {
    if (policies.length >= 2) break;
    if (await hash(new TextEncoder().encode(row.body)) !== row.body_sha256) continue;
    const part = splitClauses(row.body)[row.ordinal - 1];
    if (!part) continue;
    const quote = truncate(row.body.slice(part.start, part.end), 400);
    policies.push({
      id: row.id, code: row.code, title: row.title, edition: row.edition, ordinal: row.ordinal,
      label: `【${row.title} / ${row.code} / ${row.edition} (#${row.revision}) / ${part.article}】`,
      quote,
    });
  }

  const keywords = similarKeywords(ticket);
  const currentApp = ticket.application ? lower(ticket.application).trim() : '';
  const similar = (similarRows.results as SimilarRow[])
    .map((row) => {
      const candidateApp = row.application ? lower(row.application).trim() : '';
      const sameApp = Boolean(currentApp && candidateApp && currentApp === candidateApp);
      const sameCategory = ticket.category === row.category;
      const haystack = lower(`${row.title}\n${row.description}`);
      const shared = keywords.filter((term) => keywordIn(haystack, term));
      const allowed = shared.length > 0 || (sameApp && sameCategory);
      if (!allowed) return null;
      return { row, sameApp, sameCategory, shared: shared.length,
        score: (sameApp ? 5 : 0) + (sameCategory ? 2 : 0) + shared.length * 2 };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((left, right) => right.score - left.score
      || (left.row.resolved_at < right.row.resolved_at ? 1 : left.row.resolved_at > right.row.resolved_at ? -1 : 0)
      || right.row.number - left.row.number)
    .slice(0, 3);

  return json({
    ticketId: ticket.id,
    ticketVersion: ticket.version,
    summary: {
      status: ticket.status,
      incidentState: ticket.incident_state ?? null,
      priority: ticket.priority,
      channel: ticket.channel || 'portal',
      application: ticket.application ?? null,
      replyCount: Number(ticket.reply_count ?? 0),
      lastSpeaker: ticket.last_speaker ?? null,
      caution: protectedReason(ticket),
    },
    articles,
    policies,
    similarTickets: similar.map(({ row }) => ({
      id: row.id, number: row.number, kind: row.kind, title: row.title, status: row.status,
      resolvedAt: row.resolved_at,
      resolutionExcerpt: row.resolution_body ? compact(row.resolution_body, 180) : '',
    })),
    questions: questionsFor(ticket),
  });
}
