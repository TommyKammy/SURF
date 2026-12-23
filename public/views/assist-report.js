// Read-only and loaded only for the AI tab. The Worker applies live staff
// permissions and computes the same denominators for every source revision.
import { api, state } from '../core.js';
import { escape as e, getLanguage, icon, number, time } from '../ui.js';
import { empty, header } from './common.js';

const ja = {
  source:'返信の根拠',knowledge:'ナレッジ記事',policy:'社内規程',policies:'規程別の実績',policyVersion:'規程・版',
  hiddenPolicy:'旧版・非公開の規程',policyPage:'このページには規程がありません。',
  title:'効果レポート',
  intro:'自動返信を送った日で集計します。現在担当できるチケットが対象です。',
  filters:'自動返信の集計条件', from:'開始日（日本時間）', to:'終了日（日本時間）', kind:'チケット種別', provider:'判定方法',
  all:'すべて', incident:'障害・問い合わせ', request:'サービス依頼', local:'ローカル判定', apply:'集計する', reset:'直近30日',
  invalid:'条件を確認してください。開始日から終了日までは最長366日です。', failed:'集計結果を取得できませんでした。もう一度お試しください。',
  bounded:'監査権限で許可された期間に限定しています。', noData:'この条件に該当する自動返信はありません。',
  replies:'自動返信', unconfirmed:'未回答', selfResolved:'自己解決', selfRate:'自己解決率', transferRate:'有人移管率',
  reopenRate:'再オープン率', reopened:'再オープン', transferred:'チーム移管', helpdesk:'ヘルプデスク受付',
  requested:'有人対応の依頼', outcomes:'自動返信後の内訳', ofReplies:'自動返信', ofConfirmed:'解決申告',
  definitions:'集計方法', explanation:[
    '自己解決率は、依頼者が「解決した」と回答し、その後に再開していない件数を自動返信数で割った値です。',
    '有人移管率は「担当者に依頼」の後にチームを変更した件数を自動返信数で割った値です。ヘルプデスクで受け付けた案件も有人対応の依頼に含みます。',
    '再オープン率の分母は「解決した」と回答した件数です。何度再開しても、再び解決しても、再開は1件として数えます。',
    '未回答は確認ボタンでの回答がない案件です。自由記述の返信や担当者による解決からは判定しません。期間の終了時点までの結果を表示し、進行中の期間は現在までを集計します。分母が0の割合は「—」です。',
  ],
  articles:'ナレッジ記事別の実績', order:'有人対応の依頼と再オープンの合計が多い順',
  unavailable:'旧版・非公開の記事', old:'旧版・非公開', review:'有人対応の依頼と再オープン', reviewEmpty:'この期間の有人対応の依頼や再オープンはありません。',
  article:'記事・版', previous:'前へ', next:'次へ', first:'最初のページ', ticket:'チケット', outcome:'結果', occurred:'日時（日本時間）',
  noPage:'このページには記事がありません。', count:n => n + ' 件', latest:n => '最新 ' + n + ' 件まで', page:(n, pages) => n + ' / ' + pages + ' ページ',
};
const en = {
  source:'Reply source',knowledge:'Knowledge articles',policy:'Policies',policies:'Policy performance',policyVersion:'Policy and version',
  hiddenPolicy:'Previous or unavailable policy',policyPage:'No policies on this page.',
  title:'Impact report', intro:'Grouped by automatic reply date. Only tickets your teams can manage are included.',
  filters:'Automatic reply filters', from:'Start date (JST)', to:'End date (JST)', kind:'Ticket type', provider:'Decision method',
  all:'All', incident:'Incident', request:'Service request', local:'Local rules', apply:'Apply', reset:'Last 30 days',
  invalid:'Check the filters. The date range can cover up to 366 days.', failed:'Could not load the report. Please try again.',
  bounded:'Limited to the dates allowed by your audit grant.', noData:'No automatic replies match these filters.',
  replies:'Automatic replies', unconfirmed:'No selection', selfResolved:'Self-resolved', selfRate:'Self-resolution rate', transferRate:'Transfer rate',
  reopenRate:'Reopen rate', reopened:'Reopened', transferred:'Transferred', helpdesk:'Kept at helpdesk',
  requested:'Human support requested', outcomes:'After the automatic reply', ofReplies:'replies', ofConfirmed:'reported resolved',
  definitions:'How these figures are calculated', explanation:[
    'Self-resolution rate counts replies marked resolved by the requester with no subsequent reopen, divided by all automatic replies.',
    'Transfer rate counts requests for a person that moved to another team, divided by all automatic replies. Requests kept at the helpdesk also count as requests for human support.',
    'Reopen rate uses replies marked resolved by the requester as the denominator. A ticket counts once even after multiple reopens or a later resolution.',
    'No selection means the requester did not use either button. Free-text replies and staff actions do not imply a selection. Results include events up to the end date or now, whichever comes first. A dash means there is no denominator.',
  ],
  articles:'Knowledge article performance', order:'Most requests for human support and reopens first',
  unavailable:'Previous or unpublished article', old:'Previous or unpublished', review:'Requests for human support and reopens', reviewEmpty:'No requests for human support or reopens in this period.',
  article:'Article and version', previous:'Previous', next:'Next', first:'First page', ticket:'Ticket', outcome:'Outcome', occurred:'Date (JST)',
  noPage:'No articles on this page.', count:n => String(n), latest:n => 'Up to ' + n + ' most recent cases', page:(n, pages) => 'Page ' + n + ' of ' + pages,
};
const copy = () => getLanguage() === 'en' ? en : ja;
const rate = value => value == null ? '—' : value + '%';
const keys = ['from','to','kind','provider','source'];

function filters(c, selected) {
  function select(key, values) {
    return `<label>${c[key]}<select name="${key}"><option value="">${c.all}</option>
      ${values.map(([id, label]) => `<option value="${id}"${selected[key] === id ? ' selected' : ''}>${label}</option>`).join('')}
    </select></label>`;
  }
  return `<form id="assist-report-filters" class="filters" aria-label="${c.filters}">
    <label>${c.source}<select name="source">
      <option value="">${c.knowledge}</option><option value="policy"${selected.source==='policy'?' selected':''}>${c.policy}</option>
    </select></label>
    <label>${c.from}<input required type="date" name="from" value="${e(selected.from)}"></label>
    <label>${c.to}<input required type="date" name="to" value="${e(selected.to)}"></label>
    ${select('kind', [['incident',c.incident],['request',c.request]])}
    ${select('provider', [['local',c.local],['openai','OpenAI'],['opencode-go','OpenCode Go']])}
    <button class="button primary" type="submit">${c.apply}</button>
    <button class="button secondary" type="submit" name="last30" value="1" formnovalidate>${c.reset}</button>
  </form>`;
}

function figures(c, m) {
  const tile = (label, value, hint, glyph, tone) => `<div class="card metric">
    <div class="metric-icon ${tone}">${icon(glyph)}</div>
    <div><span>${label}</span><strong>${value}</strong><small class="muted">${hint}</small></div></div>`;
  const fraction = (n, d, unit) => c === ja ? unit + d + '件中' + n + '件' : n + ' of ' + d + ' ' + unit;
  return `<div class="metrics assist-metrics">
    ${tile(c.replies, c.count(m.replies), c.unconfirmed + ' ' + c.count(m.unconfirmed), 'reply', 'blue')}
    ${tile(c.selfRate, rate(m.selfResolutionRate), fraction(m.selfResolved,m.replies,c.ofReplies), 'check', 'mint')}
    ${tile(c.transferRate, rate(m.transferRate), fraction(m.transferred,m.replies,c.ofReplies), 'users', 'violet')}
    ${tile(c.reopenRate, rate(m.reopenRate), fraction(m.reopened,m.confirmed,c.ofConfirmed), 'repeat', 'amber')}
  </div>`;
}

function distribution(c, m) {
  const outcomes = ['selfResolved','transferred','helpdesk','reopened','unconfirmed'];
  let offset = 0;
  const segments = outcomes.map(name => {
    const start = offset;
    offset += m[name];
    return `<rect class="${name}" x="${start}" y="0" width="${m[name]}" height="1"/>`;
  }).join('');
  return `<section class="card assist-distribution">
    <div class="assist-breakdown"><h2>${c.outcomes}</h2>
      <span>${c.requested} <strong>${c.count(m.humanRequested)} (${rate(m.handoffRate)})</strong></span></div>
    <svg viewBox="0 0 ${m.replies} 1" preserveAspectRatio="none" aria-hidden="true">${segments}</svg>
    <ul>${outcomes.map(name => `<li><i class="${name}" aria-hidden="true"></i>${c[name]} <strong>${m[name]}</strong></li>`).join('')}</ul>
  </section>`;
}

function sourceName(c, item, link) {
  if ('policyId' in item) {
    if(!item.policyId) return c.hiddenPolicy;
    const text=`<span data-no-i18n>${e(item.title)}</span> <small class="muted">${e(item.code)} / ${e(item.edition)} (#${item.version})</small>`;
    return link ? `<a href="#policies/${encodeURIComponent(item.policyId)}">${text}</a>${item.current?'':` <small class="muted">${c.old}</small>`}` : text;
  }
  const title = `<span data-no-i18n>${e(item.title ?? c.unavailable)}</span> <span class="muted">v${e(item.version)}</span>`;
  if (!link || !item.articleId) return title;
  const href = '#article/' + encodeURIComponent(item.articleId) + '?version=' + encodeURIComponent(item.version);
  return `<a href="${e(href)}">${title}</a>${item.current ? '' : ` <small class="muted">${c.old}</small>`}`;
}

function pages(c, data) {
  const { page, pageSize, versions, filters } = data;
  const last = Math.ceil(versions / pageSize);
  if (last <= 1 && page === 1) return '';
  const href = n => {
    const onAssist = state.page === 'assist';
    const params = new URLSearchParams({ view: onAssist ? 'report' : 'assist' });
    for (const k of keys) if (filters[k]) params.set(k, filters[k]);
    params.set('page', n);
    return (onAssist ? '#assist?' : '#reports?') + e(params.toString());
  };
  if (page > last) return `<div class="card-footer">${data.policies?c.policyPage:c.noPage}<a href="${href(1)}">${c.first}</a></div>`;
  return `<div class="card-footer">
    <span>${c.page(page, last)}</span><div class="form-actions">
    ${page > 1 ? `<a class="button secondary" href="${href(page - 1)}">${c.previous}</a>` : ''}
    ${page < last ? `<a class="button secondary" href="${href(page + 1)}">${c.next}</a>` : ''}
    </div></div>`;
}

export function table(title, hint, labels, rows, extra) {
  return `<section class="card assist-table ${extra}"><div class="card-heading">
    <h2>${title}</h2><small class="muted">${hint}</small></div>
    <div class="ticket-table"><table class="stack-table" aria-label="${title}">
      <thead><tr>${labels.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(cells => `<tr>${cells.map((cell,i) =>
        `<td${i ? ` data-label="${labels[i]}"` : ''}>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></section>`;
}

function breakdown(c, data) {
  const policy=!!data.policies;
  const column=policy?c.policyVersion:c.article;
  const sources = table(policy?c.policies:c.articles, c.order,
    [column, c.replies, c.selfRate, c.requested, policy?c.transferRate:c.transferred, c.reopened, c.unconfirmed],
    (data.policies??data.articles).map(a => [
      sourceName(c, a, true), a.replies,
      `<span class="assist-rate"><meter min="0" max="100" value="${a.selfResolutionRate}" aria-hidden="true"></meter>
        <strong>${rate(a.selfResolutionRate)}</strong> <small class="muted">(${a.selfResolved}/${a.replies})</small></span>`,
      policy?`${a.humanRequested} <small class="muted">(${rate(a.handoffRate)})</small>`:a.humanRequested,
      policy?`${rate(a.transferRate)} <small class="muted">(${a.transferred}/${a.replies})</small>`:a.transferred,
      a.reopened, a.unconfirmed,
    ]), policy?'assist-articles assist-policies':'assist-articles');
  const review = data.review.length ? table(c.review, c.latest(data.reviewLimit),
    [c.ticket,c.outcome,column,c.occurred], data.review.map(row => [
      `<a href="#tickets?id=${encodeURIComponent(row.ticketId)}">${e(number(row.number,row.kind))}</a>`,
      `<span class="badge ${row.handling === 'reopened' ? 'pending' : ''}">${c[row.handling]}</span>`,
      sourceName(c, row, false), time(row.occurredAt),
    ]), 'assist-cases') : `<p class="muted">${c.reviewEmpty}</p>`;
  return sources + pages(c, data) + review;
}

export function reportView(data, tabs) {
  const c = copy();
  return header(c.title, c.intro) + tabs + filters(c, data.filters) +
    (data.filters.bounded ? `<p class="muted">${c.bounded} ${data.filters.startsAt <= data.filters.asOf
      ? time(data.filters.startsAt) + ' – ' + time(data.filters.asOf) : ''}</p>` : '') +
    (data.total.replies ? figures(c, data.total) + distribution(c, data.total) +
      `<details class="assist-method"><summary>${c.definitions}</summary>${c.explanation.map(s => `<p>${s}</p>`).join('')}</details>` +
      breakdown(c, data) : empty(c.noData));
}

export async function render(tabs) {
  const { params, signal } = state;
  const query = new URLSearchParams();
  for (const key of [...keys,'page']) if (params.get(key)) query.set(key, params.get(key));
  try {
    const data = await api('reports/assist?' + query, { signal });
    return signal.aborted ? null : reportView(data, tabs);
  } catch (error) {
    if (signal.aborted || error.status === 401 || error.status === 403 || error.name === 'AbortError') throw error;
    const c = copy();
    return header(c.title, c.intro) + tabs + filters(c, Object.fromEntries(query)) +
      `<p role="alert" class="form-error">${error.status === 400 ? c.invalid : c.failed}</p>`;
  }
}
