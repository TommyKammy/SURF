// Version-pinned company knowledge is the only source of automatic replies.
import { escape as e, getLanguage } from '../ui.js';
import { errorSlot } from './common.js';
import { escalationCopy } from './escalation.js';

const copy = {
  ja: {
    title: '一次回答の自動返信',
    saveQuestion: '自動返信の設定を保存しますか？',
    targetLabel: '対象記事',
    contradiction:'記事と根拠条文で数値や許可・禁止などの条件が異なります。', inspect:'記事を確認',
    broken:'根拠条文が変更されたか、参照できなくなりました。', links:'根拠を再確認',
    expiry:'参照規程の有効期限が切れています。記事の根拠を確認してください。', calendar:'期限と見直しを開く',
    suspended: '規程による停止', impact: '規程改訂のため自動返信を停止中です。記事を見直して別の担当者にレビューを依頼してください。',
    review: '修正版の公開には別の担当者によるレビューが必要です。', changed: '照合結果を再読み込みしてください。',
    reapprove: '修正版の照合が完了しました。旧版を削除し、公開中の版を追加して再承認してください。',
    impactLink: '記事への影響を確認', blocked: '停止中の記事は追加できません。見直し後に修正版を承認してください。',
    failed: '自動返信の設定を読み込めませんでした。',
    scope: 'Webで起票されたヘルプデスクのP4チケット（担当者未定、アカウント関連を除く）が対象です。依頼者が同意し、承認済みの記事が1件だけ強く一致した場合に、抜粋をそのまま1回返信します。自動返信だけでは解決扱いにならず、担当者の初回返信のSLAも満たしません。',
    handoff: '依頼者は解決を報告するか、担当者の対応を依頼できます。未解決時の転送は「一次対応の自動エスカレーション」で設定します。',
    offNote: '記事の承認を残したまま、自動返信を停止できます。',
    localNote: 'SURF内で照合します。外部AIには送信しません。',
    externalNote: '外部AIにチケットと記事を送信して一致を再確認します。返信に使うのは承認した抜粋だけです。',
    search: '全社公開の記事を検索', searchButton: '検索', searching: '検索中…',
    searchFailed: '記事を検索できませんでした。もう一度検索してください。',
    candidate: '記事と公開版', choose: '記事を選択', empty: '追加できる記事がありません', add: '記事を追加',
    hint: '最大8件。記事タイトルから3〜48文字のキーワードを選びます。件名と記事タイトルでキーワードを含む2語以上が一致すると返信候補になります。更新した記事は再承認が必要です。',
    keyword: 'キーワード', excerpt: '返信に使う抜粋', stale: 'この版は利用できません。削除して公開中の版を追加してください。',
    required: '自動返信を有効にするには記事を追加してください。',
    invalidTerm: '記事タイトルから3〜48文字を選んでください。数字と記号だけのキーワードは使えません。',
    invalid: '記事またはキーワードが重複しています。記事は8件まで選択できます。',
    missing: '選択した判定方法は利用できません。別の方法に変更するか、自動返信を停止してください。',
    discard: '自動返信の未保存の変更を破棄しますか？',
    confirm: '表示された版の抜粋を承認し、今後の起票時に依頼者への自動返信を有効にしますか？',
    approve: '表示された版の抜粋を承認して保存しますか？ 自動返信は停止したままです。',
    save: '自動返信の設定を保存', saved: '自動返信の設定を保存しました。',
    excludedSummary: '候補外になっている全社公開記事（{n} 件）— 選べない理由を確認',
    excludedGuide: '対象: 全社公開・1,200 文字以内・本文 6 行以内（見出し・箇条書き・太字は可）。認証・パスワード・URL・起票案内を含む記事は選べません。',
    excludedNote: '1,200文字超の記事は文字数のみで候補外として表示します（本文内の他条件は短縮後に再確認されます）。候補外は最大10件表示します。',
    reason_too_long: '1,200 文字を超えています',
    reason_too_many_lines: '本文が 6 行を超えています',
    reason_restricted: '認証・パスワード・権限など機密語を含みます',
    reason_unsafe: 'URL・HTML・起票案内・不審な記述を含みます',
    reason_empty: '本文が空か、見出しだけです',
    reason_formatting: '見出し・箇条書き・太字の書式を確認してください',
    reason_unknown: '理由を確認してください',
  },
  en: {
    title: 'Automatic first reply',
    saveQuestion: 'Save automatic reply settings?',
    targetLabel: 'Target articles',
    contradiction:'The article and its source differ on limits or permissions.', inspect:'Check article',
    broken:'A linked clause has changed or is unavailable.', links:'Check linked clauses',
    expiry:'The referenced policy has expired. Check the article sources.', calendar:'Review deadlines',
    suspended: 'Policy holds', impact: 'Replies suspended after a policy change. Revise the article and request independent review.',
    review: 'An independent reviewer must approve the revised article.', changed: 'Reload the policy check.',
    reapprove: 'Revised publication checked. Remove the old version and add the current version for approval.',
    impactLink: 'Review article impact', blocked: 'Suspended articles cannot be added. Approve the revised article after review.',
    failed: 'Unable to load automatic reply settings.',
    scope: 'For new unassigned P4 helpdesk tickets created on the web, SURF sends the exact excerpt once if the requester opts in and only one approved article is a strong match. Account issues are excluded. The reply leaves the ticket open and does not satisfy the first human response SLA.',
    handoff: 'The requester can mark the issue resolved or ask for human help. Configure transfers for unresolved issues under Automatic first-line escalation.',
    offNote: 'Keep approvals on file while automatic replies are off.',
    localNote: 'Check matches inside SURF without sending data to external AI.',
    externalNote: 'External AI checks the ticket and article for a match. Only the approved excerpt is sent to the requester.',
    search: 'Search company-wide articles', searchButton: 'Search', searching: 'Searching…',
    searchFailed: 'Unable to find articles. Try the search again.',
    candidate: 'Article and published version', choose: 'Select an article', empty: 'No articles to add', add: 'Add article',
    hint: 'Choose up to 8 articles and a keyword of 3–48 characters from each title. The subject and article title must share at least two distinct terms, including the keyword. Add and approve each new revision.',
    keyword: 'Keyword', excerpt: 'Reply excerpt', stale: 'This version is unavailable. Remove it and add the published version to approve it again.',
    required: 'Add an article to enable automatic replies.',
    invalidTerm: 'Use 3–48 characters from the title, including at least one letter.',
    invalid: 'Select up to 8 articles. Each article and keyword must be unique.',
    missing: 'This method is unavailable. Change it or turn off automatic replies.',
    discard: 'Discard unsaved automatic reply settings?',
    confirm: 'Approve the excerpts for these versions and enable automatic replies to requesters on new tickets?',
    approve: 'Approve and save the excerpts for these versions? Automatic replies will stay off.',
    save: 'Save reply settings', saved: 'Automatic reply settings saved.',
    excludedSummary: 'Company-wide published articles excluded from candidates ({n}) — check why they cannot be selected',
    excludedGuide: 'Eligible: company-wide, up to 1,200 characters, at most 6 content lines (headings, bullets and bold are allowed). Articles with authentication, password, URL or ticket-filing content cannot be selected.',
    excludedNote: 'Articles over 1,200 characters are shown as excluded based on length only (other content checks are re-evaluated after shortening). At most 10 excluded articles are shown.',
    reason_too_long: 'Over 1,200 characters',
    reason_too_many_lines: 'More than 6 content lines',
    reason_restricted: 'Contains restricted terms such as authentication, password, permissions or deletion',
    reason_unsafe: 'Contains a URL, HTML, ticket-filing instructions or unsafe text',
    reason_empty: 'Empty body or headings only',
    reason_formatting: 'Check the heading, bullet or bold formatting',
    reason_unknown: 'Review the reason',
  },
};

export const replyCopy = () => ({ ...escalationCopy(), ...copy[getLanguage() === 'en' ? 'en' : 'ja'] });

export function autoReplyPanel(open = false) {
  const c = replyCopy();
  return `<details class="card escalation" id="auto-reply"${open ? ' open' : ''}>
    <summary><strong>${c.title}</strong> <span class="muted" data-current aria-live="polite">${c.loading}</span></summary>
    <div data-policy></div>
  </details>`;
}

// Match both keys. A new publication must never silently replace an approval.
export function approvedVersion(article, data) {
  return data.candidates.find(a => a.id === article.id && a.version === article.version);
}

export function replyArticle(article, candidate, current=candidate) {
  const c = replyCopy();
  const held=current?.blocked || (!candidate && current?.stoppedVersion===article.version);
  const reason=current?.blocked ? (c[current.blocked]??c.impact) : c.reapprove;
  return `<section class="reply-article" data-article="${e(article.id)}" data-version="${e(article.version)}">
    <div class="reply-article-heading">
      <strong data-no-i18n>${e(candidate?.title ?? (held ? current.title : article.id))} (v${e(article.version)})</strong>
      <button class="button secondary" type="button" data-remove>${c.remove}</button>
    </div>
    ${held ? `<p class="reply-stale" data-policy-hold>${reason}
      ${current.blocked==='contradiction'?`<a href="#article/${encodeURIComponent(article.id)}?version=${e(current.version)}">${c.inspect}</a>`:current.blocked==='broken'?`<a href="#policies?view=links&stale=1">${c.links}</a>`:current.blocked==='expiry'?`<a href="#policies?view=reviews">${c.calendar}</a>`:`<a href="#policies?view=impact">${c.impactLink}</a>`}</p>` : ''}
    ${candidate && !held ? `<div><span class="muted">${c.excerpt}</span><p class="reply-excerpt" data-no-i18n>${e(candidate.body)}</p></div>`
      : held ? '' : `<p class="reply-stale">${c.stale}</p>`}
    <label>${c.keyword}<input name="keyword" required maxlength="48" aria-describedby="reply-hint" value="${e(article.keyword ?? '')}"${candidate ? '' : ' readonly'}></label>
  </section>`;
}

export function replyOptions(candidates, selected) {
  const c = replyCopy();
  const available = candidates.filter(a => !selected.some(item => item.id === a.id));
  return `<option value="">${available.length ? c.choose : c.empty}</option>` + available.map(a =>
    `<option value="${e(a.id)}" data-no-i18n${a.blocked?' disabled':''}>${e(a.title)} (v${e(a.version)})${a.blocked?' — '+(a.blocked==='contradiction'?c.contradiction:c.suspended):''}</option>`).join('');
}

export function replyExcluded(excluded = [], total = excluded.length, open = false) {
  if (!excluded.length) return '';
  const c = replyCopy();
  const summary = c.excludedSummary.replace('{n}', String(total));
  const items = excluded.map(item => {
    const reasons = (item.reasons ?? []).map(reason =>
      `<span class="auto-reply-excluded-reason" data-reason="${e(reason)}">${e(c['reason_' + reason] ?? c.reason_unknown)}</span>`).join(' ');
    return `<li><a data-no-i18n href="#article/${encodeURIComponent(item.id)}?version=${e(item.version)}">${e(item.title)} (v${e(item.version)})</a>${reasons ? ' ' + reasons : ''}</li>`;
  }).join('');
  return `<details class="auto-reply-excluded"${open ? ' open' : ''}>
    <summary>${e(summary)}</summary>
    <p class="muted">${e(c.excludedGuide)}</p>
    <p class="muted" data-excluded-note>${e(c.excludedNote)}</p>
    <ul>${items}</ul>
  </details>`;
}

export function autoReplyEditor(data) {
  const c = replyCopy();
  const methods = ['off','local', ...data.providers];
  const options = methods.map(id => `<option value="${e(id)}"${id === data.provider ? ' selected' : ''}>${e(c[id])}</option>`);
  if (!methods.includes(data.provider)) options.push(`<option value="${e(data.provider)}" selected>${e(c[data.provider])} · ${c.unavailable}</option>`);
  return `<form class="form-stack padded" id="auto-reply-policy">
    <div><p>${c.scope}</p><p class="muted">${c.handoff}</p></div>
    <div class="escalation-mode"><label>${c.mode}<select name="provider" aria-describedby="reply-method-hint">${options.join('')}</select></label>
      <p class="muted" id="reply-method-hint"></p></div>
    <div class="reply-chooser">
      <label>${c.search}<input type="search" name="query" maxlength="100"></label>
      <button type="button" class="button secondary" data-search>${c.searchButton}</button>
      <label>${c.candidate}<select name="candidate">${replyOptions(data.candidates, data.articles)}</select></label>
      <button type="button" class="button secondary" data-add>${c.add}</button>
    </div>
    <p class="muted" id="reply-hint">${c.hint}</p>
    <div data-excluded-host>${replyExcluded(data.excluded, data.excludedTotal, !data.candidates?.length)}</div>
    <div data-articles>${data.articles.map(a => replyArticle(a, approvedVersion(a, data), data.candidates.find(row=>row.id===a.id))).join('')}</div>
    ${errorSlot}
    <div class="form-actions">
      <button type="button" class="button secondary" data-reload hidden>${c.retry}</button>
      <button type="submit" class="button primary">${c.save}</button>
    </div>
  </form>`;
}

export function replyFrom(form) {
  return {
    provider: form.elements.provider.value,
    articles: [...form.querySelectorAll('[data-article]')].map(row => ({
      id: row.dataset.article, version: Number(row.dataset.version), keyword: row.querySelector('input').value.trim(),
    })),
  };
}

// Match the API's ASCII identifier boundaries. "Script" alone cannot
// authorize an article whose only occurrence is inside "TypeScript".
function titleMatches(title, key) {
  const text = title.normalize('NFKC').toLowerCase();
  for (let i = text.indexOf(key); i !== -1; i = text.indexOf(key, i + 1)) {
    if (/^[a-z0-9]/.test(key) && /[a-z0-9]/.test(text[i - 1] ?? '')) continue;
    if (/[a-z0-9]$/.test(key) && /[a-z0-9]/.test(text[i + key.length] ?? '')) continue;
    return true;
  }
  return false;
}

export function replyIssue({ provider, articles }, data) {
  const c = replyCopy();
  if (provider !== 'off' && provider !== 'local' && !data.providers.includes(provider)) return c.missing;
  if (provider !== 'off' && !articles.length) return c.required;
  if (articles.length > 8) return c.invalid;
  const ids = new Set(), terms = new Set();
  for (const article of articles) {
    const { id, keyword } = article;
    const candidate = approvedVersion(article, data);
    if (candidate?.blocked && provider !== 'off') return c.blocked;
    if (!candidate && (provider !== 'off' || !data.articles.some(a =>
      a.id === id && a.version === article.version && a.keyword === keyword))) return c.stale;
    const key = keyword.normalize('NFKC').trim().toLowerCase();
    if (keyword.length < 3 || keyword.length > 48 || [...key].length < 3 || key.length > 48
      || !/\p{L}/u.test(key) || /[\r\n\0]/.test(key) || (candidate && !titleMatches(candidate.title, key))) return c.invalidTerm;
    if (ids.has(id) || terms.has(key)) return c.invalid;
    ids.add(id);
    terms.add(key);
  }
  return '';
}
