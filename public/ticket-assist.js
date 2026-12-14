// Loaded only in the staff ticket pane. The browser talks to SURF, never
// directly to a model. Inserting a draft never posts it or changes ownership.
import { api, notify, sessionExpired, state } from './core.js';
import { escape as e, icon, t, time } from './ui.js';

const providers = { openai: 'OpenAI', 'opencode-go': 'OpenCode Go' };
const actions = { answer: '回答案', clarify: '追加の確認', escalate: '有人対応を推奨' };
const ratings = { helpful: '役に立った', incorrect: '内容に誤り', wrong_group: '担当先が違う' };

function sourceLabel({ provider, model, effort }) {
  if (provider === 'local' && model === 'requester-followup-v1') return t('依頼者の希望に基づく振り分け（社内のキーワードルール）');
  return provider === 'local' ? t('記事の抽出・ルール判定')
    : [providers[provider], model, effort].filter(Boolean).join(' · ');
}

function handoffPanel(item) {
  // The staff viewer's language can differ from the requester's. Localize
  // only the fixed system explanation. The public message stays verbatim.
  const reason = item.model === 'requester-followup-v1'
    ? '自動返信では解決せず、依頼者が担当者による対応を希望しました。' : item.reason;
  return `<header class="assist-row"><h3>${e(t('自動引き継ぎ'))}</h3><small class="muted">${time(item.createdAt)}</small></header>
    <p class="assist-text"><strong>${e(item.from)} → ${e(item.to)}</strong></p>
    <div class="assist-internal">
      <div class="assist-row">${icon('lock')} <strong>${e(t('引き継ぎ理由'))}</strong></div>
      <p>${e(t(reason))}</p>
      <small class="muted">${e(sourceLabel(item))}</small>
    </div>
    ${item.acceptedAt ? `<div class="assist-row" role="status">${icon('check')} <strong>${e(t('確認済み'))}</strong>
      <span>${e(item.acceptedBy)}</span>${time(item.acceptedAt)}</div>`
      : item.canAccept ? `<div class="assist-row"><button type="button" class="button secondary" data-assist-accept>
        ${icon('check')} ${e(t('引き継ぎを確認する'))}</button>
        <small class="muted">${e(t('受領のみを記録します。担当者の変更や返信は行いません。'))}</small></div>`
      : `<small class="muted">${e(t('確認待ち'))}</small>`}`;
}

function review(data) {
  const { suggestion: item } = data;
  const { article, group, policy } = item;
  const sources = item.policies ?? (policy ? [policy] : []);
  const held = sources.length && !item.draft;
  const source = item.policies ? t(held?'規程の確認が必要です':'複数条文の照合')
    : policy && data.provider==='local' ? t(policy.semantic?'意味検索による規程候補':'社内規程の原文照合') : sourceLabel(data);
  return `<header class="assist-row"><h3>${e(t(actions[item.action]))}</h3><small class="muted">${e(source)}</small></header>
    ${item.draft ? `<p class="assist-text">${e(item.draft)}</p>` : ''}
    ${article ? `<a class="assist-link" href="#knowledge?id=${e(encodeURIComponent(article.id))}&version=${e(article.version)}">
      ${icon('book')} ${e(article.title)} v${e(article.version)}</a>` : ''}
    ${sources.length ? `<div class="assist-policy">
      ${held ? `<strong class="assist-policy-warning">${e(t(item.reason))}</strong>` : ''}
      ${sources.map(s=>`<div class="assist-policy-source">
        <a class="assist-link" data-policy-source href="#policies/${e(s.id)}?view=search&amp;clause=${e(s.ordinal)}"
          target="_blank" rel="noopener noreferrer">${icon('book')} ${e(t('原文を確認'))}　${e(s.label)}</a>
        ${held ? `<p class="assist-text">${e(s.quote)}</p>` : ''}
      </div>`).join('')}
      ${item.draft?`<small class="muted">${e(t('担当者の確認が必要です。末尾の引用文と出典は変更せずに送信してください。'))}</small>`:''}</div>` : ''}
    ${item.draft ? `<div><button type="button" class="button secondary" data-assist-insert>${icon('reply')} ${e(t('返信欄に挿入'))}</button></div>` : ''}
    ${held ? (group ? `<div class="assist-internal"><div class="assist-row">${icon('lock')}
      <strong>${e(t('担当候補'))}</strong> ${e(group.name)}</div></div>` : '') :
      `<div class="assist-internal">
        <div class="assist-row">${icon('lock')} <strong>${e(t('担当者向けの判断理由'))}</strong></div>
        ${group ? `<p>${e(t('担当候補'))}　${e(group.name)}</p>` : ''}
        <p>${e(t(item.reason))}</p>
      </div>`}
    <div class="assist-row" role="group" aria-label="${e(t('提案を評価'))}">
      <small class="muted">${e(t('提案を評価'))}</small>
      ${Object.entries(ratings).map(([value, label]) => `<button type="button" class="button secondary"
        data-assist-feedback="${value}" aria-pressed="${item.feedback === value}">${e(t(label))}</button>`).join('')}
    </div>`;
}

function panel(data, done) {
  const { status, availableProviders = [] } = data;
  if (status === 'transferred') return handoffPanel(data.handoff);
  if (status === 'ineligible') return '';
  if (status === 'pending' || data.routingNote === 'pending') {
    const label = state.current?.auto_reply_pending ? '自動返信の対象か確認しています。'
      : data.routingNote === 'pending' ? '担当グループを確認しています。' : '一次対応案を準備しています。';
    return `<div class="assist-row"><span role="status">${e(t(label))}</span>
      ${done ? `<button type="button" class="button secondary" data-assist-read>${e(t('状況を更新'))}</button>` : ''}</div>`;
  }
  if (status === 'unavailable') {
    const label = data.handoff ? '引き継ぎ情報を取得できませんでした。' : '一次対応案を取得できませんでした。';
    return `<div class="assist-row"><span>${e(t(label))}</span>
      <button type="button" class="button secondary" data-assist-read>${e(t('再読み込み'))}</button></div>`;
  }
  const external = Object.keys(providers).filter((id) => availableProviders.includes(id));
  const retry = status === 'stale' ? '根拠またはチケットが更新されました。' : '一次対応案を作成できませんでした。';
  const note = data.replyPaused ? '規程の確認が必要なため自動返信を停止しました。記事と根拠条文を照合してください。'
    : data.routingNote === 'failed' ? '自動振り分けに失敗しました。現在の担当グループで対応してください。'
    : data.routingNote === 'kept' ? '自動振り分けで担当グループの変更はありません。' : '';
  return `${note ? `<small class="muted" role="status">${e(t(note))}</small>` : ''}
    ${status === 'ready' && data.suggestion ? review(data) : `<div class="assist-row"><span>${e(t(retry))}</span>
    <button type="button" data-assist-provider="local" class="button secondary">${e(t('ローカルで再作成'))}</button></div>`}
    ${external.length ? `<div class="assist-row">
        <small class="muted">${e(t('外部AIで再検討'))}</small>
        ${external.map((id) => `<button type="button" data-assist-provider="${id}" class="button secondary">${providers[id]}</button>`).join('')}
      </div>` : ''}`;
}

function insertDraft(form, suggestion) {
  if (!form || !suggestion?.draft || form.hasAttribute('aria-busy')) return;
  const { body, citation, visibility, templateId } = form.elements;
  if (visibility.value !== 'public') return notify(t('公開返信を選択してから挿入してください。'));
  if (body.value || templateId.value || citation.value || state.params.get('cite')) {
    notify(t('作成中の返信や選択済みの引用は上書きできません。'));
    return;
  }
  const article = suggestion.article;
  if (article) {
    const value = `${article.id}:${article.version}`;
    if (![...citation.options].some((entry) => entry.value === value)) {
      citation.add(new Option(`${article.title} v${article.version}`, value));
    }
    citation.value = value;
  }
  // SURF verifies the article version and suggestion again on public send.
  form.dataset.assistId = suggestion.id;
  citation.disabled = true;
  body.value = suggestion.draft;
  body.dispatchEvent(new Event('input', { bubbles: true }));
  body.focus();
  notify(t('回答案を挿入しました。送信前に内容と引用を確認してください。'));
}

export function mountAssist(host, ticketId, signal, isCurrent, ticketChanged) {
  const path = `tickets/${encodeURIComponent(ticketId)}/assist`;
  const form = host.closest('[data-ticket-conversation]').querySelector('#reply');
  const active = () => !signal.aborted && isCurrent() && host.isConnected && state.current?.id === ticketId;
  let data;
  let busy = false;
  let timer;
  // Cover an outstanding model call without polling indefinitely.
  const delays = [1000, 2000, 4000, 8000, 8000, 10000];
  function show(result, attempt) {
    data = result;
    host.innerHTML = panel(result, attempt >= delays.length);
    host.hidden = !host.innerHTML;
    if ((result.status === 'pending' || result.routingNote === 'pending') && attempt < delays.length) {
      timer = setTimeout(() => load(null, attempt + 1), delays[attempt]);
    }
  }
  async function load(payload, attempt = 0, accept = false) {
    if (!active() || busy) return;
    clearTimeout(timer);
    busy = true;
    const feedback = payload?.feedback;
    host.setAttribute('aria-busy', 'true');
    host.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    if (payload?.provider) {
      host.innerHTML = `<span role="status">${e(t('一次対応案を準備しています。'))}</span>`;
    }
    try {
      const result = await api(path + (accept ? '/accept' : feedback ? '/feedback' : ''), {
        signal, ...(payload ? { method: 'POST', payload, operation: crypto.randomUUID() } : {}),
      });
      if (!active()) return;
      if (result.status === 'answered') return ticketChanged('answered');
      if (result.status === 'transferred' && !host.hasAttribute('data-ticket-handoff')) {
        return ticketChanged('transferred');
      }
      show(result, attempt);
      if (accept && result.handoff?.acceptedAt) notify(t('引き継ぎを確認しました。'));
      if (feedback && result.status === 'ready') {
        host.querySelector(`[data-assist-feedback="${feedback}"]`)?.focus({ preventScroll: true });
        notify(t('評価を保存しました。'));
      }
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return sessionExpired();
      if ([403, 404].includes(error.status) && !payload) return ticketChanged('lost');
      if (payload && [403, 404, 409].includes(error.status)) {
        // Another member may have acknowledged first, or ownership changed.
        timer = setTimeout(() => load(), 0);
      } else {
        show({ status: 'unavailable', handoff: host.hasAttribute('data-ticket-handoff') }, 0);
      }
      if (payload) notify(t(error.message));
    } finally {
      busy = false;
      host.removeAttribute('aria-busy');
    }
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  host.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || !active() || busy) return;
    const { assistProvider: provider, assistFeedback: feedback } = button.dataset;
    if (button.hasAttribute('data-assist-read')) return void load();
    if (button.hasAttribute('data-assist-accept') && data?.handoff?.canAccept) return void load({}, 0, true);
    if (button.hasAttribute('data-assist-insert')) return insertDraft(form, data.suggestion);
    if (feedback && data.suggestion) return void load({ suggestionId: data.suggestion.id, feedback });
    if (!provider) return;
    if (form?.dataset.assistId) return notify(t('再作成する前に、挿入した回答案を返信欄から削除してください。'));
    const policy = provider!=='local' && data?.suggestion?.policy;
    if (policy) {
      const message=t('件名・詳細・回答手順と次の条文を {provider} に送信して適用可否を確認します。個人情報や機密情報が含まれていないことを確認してください。');
      if (!confirm(message.replace('{provider}',providers[provider])+'\n\n'+policy.quote)) return;
    } else if (provider !== 'local') {
      const message = t('件名・詳細・カテゴリ・受付種別・関連記事の抜粋・担当グループ名を {provider} に送信して回答案を再作成しますか？ 個人情報や機密情報がないことを確認してください。');
      if (!confirm(message.replace('{provider}', providers[provider]))) return;
    }
    void load({ provider, ...(policy ? {policyRunId:data.suggestion.id} : {}) });
  }, { signal });
  void load();
}
