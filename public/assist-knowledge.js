// Read only on resolved staff tickets. The server pins the preview, checks
// ownership and re-reads the evidence. The browser never posts article text.
import { api, dom, notify, openDialog, sessionExpired, state } from './core.js';
import { escape as e, options, t } from './ui.js';
import { errorSlot } from './views/common.js';
import { knowledgeReason } from './views/knowledge.js';

const providers = { openai: 'OpenAI', 'opencode-go': 'OpenCode Go' };
const openDraft = id => { location.hash = '#knowledge?mode=drafts&draft=' + encodeURIComponent(id); };

function previewForm(candidate) {
  const { article, resolution, reason } = candidate;
  const methods = { local: 'ローカル抽出' };
  for (const id of Object.keys(providers)) if (candidate.providers.includes(id)) methods[id] = providers[id];
  const modes = article ? { improve: '引用記事の改訂案', new: '新規記事案' } : { new: '新規記事案' };
  return `<form id="knowledge-assist" class="form-stack">
    <p>${e(knowledgeReason(reason))}</p>
    <div class="form-grid">
      <label>${e(t('記事案の種類'))}<select name="mode">${options(modes, article ? 'improve' : 'new')}</select></label>
      <label>${e(t('作成方法'))}<select name="provider">${options(methods, 'local')}</select></label>
    </div>
    <p class="muted" role="status" data-knowledge-paused${candidate.externalPaused ? '' : ' hidden'}>${e(t('緊急停止中のため、外部AIは使えません。'))}</p>
    <p class="muted" role="status" data-knowledge-unapproved${candidate.externalUnapproved ? '' : ' hidden'}>${e(t('管理者が承認していないため、外部AIは使えません。'))}</p>
    <div class="assist-preview" tabindex="0">
      <strong>${e(t('担当者の公開返信'))}</strong><p class="assist-text">${e(resolution)}</p>
    </div>
    ${article ? `<div class="assist-preview" data-assist-article tabindex="0">
      <strong>${e(article.title)} (v${e(article.version)})</strong><p class="assist-text">${e(article.body)}</p>
    </div>` : ''}
    <p data-scope></p>
    <p class="muted" data-local>${e(t('外部への送信はありません。'))}</p>
    <label class="check" hidden><input name="externalConsent" type="checkbox" autocomplete="off" disabled required>
      <span></span></label>
    ${errorSlot}
    <div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button>
      <button class="button primary" type="submit"></button>
    </div>
  </form>`;
}

function failure(err) {
  if (err.code === 'AUDITOR_READ_ONLY') return t('監査者は参照のみ実行できます。');
  if (err.code === 'ASSIST_PAUSED') return t('緊急停止中のため、外部AIは使えません。');
  if (err.code === 'ASSIST_NOT_APPROVED') return t('管理者が承認していないため、外部AIは使えません。');
  if (err.code === 'ASSIST_LIMIT') return t('外部AIの利用上限に達しました。閉じてローカル抽出をお試しください。');
  if (err.code === 'ASSIST_PROVIDER_FAILED') return t('記事案を作成できませんでした。下書きは保存されていません。');
  return t(err.status === 409 ? '内容が変わった可能性があります。閉じて最新の状態を確認してください。'
    : '記事案の作成を確認できませんでした。閉じて作成状況を確認してください。');
}

export function preview(button, candidate, path, active, lost, reload) {
  openDialog(t('解決手順から記事案を作成'), previewForm(candidate));
  const form = dom.dialog.querySelector('#knowledge-assist');
  const { mode, provider, externalConsent } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('.form-error');
  const article = form.querySelector('[data-assist-article]');
  function refresh() {
    const external = provider.value !== 'local';
    const improve = mode.value === 'improve';
    if (article) article.hidden = !improve;
    form.querySelector('[data-scope]').textContent = t(improve
      ? '全社向けの改訂案です。別の担当者が承認するまで公開版は変わりません。'
      : '新規記事の初期設定は担当者限定です。公開には別の担当者の承認が必要です。');
    form.querySelector('[data-local]').hidden = external;
    externalConsent.disabled = !external;
    externalConsent.checked = false;
    externalConsent.parentElement.hidden = !external;
    if (external) externalConsent.nextElementSibling.textContent = t('個人情報や機密情報がないことを確認し、上の内容を {provider} に送信します。')
      .replace('{provider}', providers[provider.value]);
    submit.textContent = t(external ? '送信して下書きを作成' : '下書きを作成');
    submit.disabled = external;
  }
  mode.onchange = provider.onchange = refresh;
  externalConsent.onchange = () => { submit.disabled = !externalConsent.checked; };
  refresh();
  form.onsubmit = async event => {
    event.preventDefault();
    event.stopPropagation();
    if (submit.disabled || !active() || !form.isConnected || !dom.dialog.open) return;
    const { version, replyId, preview } = candidate;
    const payload = { version, replyId, preview, mode: mode.value, provider: provider.value, externalConsent: externalConsent.checked };
    button.disabled = mode.disabled = provider.disabled = submit.disabled = externalConsent.disabled = true;
    form.setAttribute('aria-busy', 'true');
    submit.textContent = t('作成中…');
    try {
      const { draftId } = await api(path, { method: 'POST', operation: crypto.randomUUID(), payload });
      if (!active()) return;
      if (form.isConnected && dom.dialog.open) openDraft(draftId);
      else reload();
    } catch (err) {
      if (!active()) return;
      if (err.status === 401) return sessionExpired();
      if ([403, 404].includes(err.status) && err.code !== 'AUDITOR_READ_ONLY') return lost();
      if (!form.isConnected || !dom.dialog.open) return reload();
      error.textContent = failure(err);
      if (err.code === 'ASSIST_PAUSED' || err.code === 'ASSIST_NOT_APPROVED') {
        form.removeAttribute('aria-busy');
        error.hidden = false;
        const paused = form.querySelector(err.code === 'ASSIST_PAUSED' ? '[data-knowledge-paused]' : '[data-knowledge-unapproved]');
        if (paused) paused.hidden = false;
        mode.disabled = false;
        provider.disabled = false;
        refresh();
        return;
      }
      form.removeAttribute('aria-busy');
      error.hidden = false;
      form.querySelector('.form-actions').innerHTML = `<button type="button" class="button secondary" data-action="close">${e(t('閉じる'))}</button>`;
      dom.dialog.addEventListener('close', reload, { once: true });
    }
  };
}

export function mountKnowledgeAssist(button, ticket, signal, isCurrent, lost) {
  const path = 'tickets/' + encodeURIComponent(ticket.id) + '/assist/knowledge';
  const active = () => !signal.aborted && isCurrent() && button.isConnected && state.current?.id === ticket.id;
  async function reload() {
    if (!active()) return;
    button.disabled = true;
    try {
      const { candidate } = await api(path, { signal });
      if (!active()) return;
      button.hidden = !candidate || candidate.version !== ticket.version;
      if (button.hidden) return;
      const { draftId, busy, completed } = candidate;
      if (completed && !draftId) {
        const status = document.createElement('span');
        status.className = 'muted';
        status.setAttribute('role', 'status');
        status.textContent = t('記事案を作成済み');
        button.replaceWith(status);
        return;
      }
      button.textContent = t(draftId ? '作成した記事案を開く' : busy ? '記事案の状況を更新' : 'SURF Assist で記事案を作成');
      button.onclick = draftId ? () => openDraft(draftId) : busy ? reload : () => preview(button, candidate, path, active, lost, reload);
    } catch (err) {
      if (!active()) return;
      if (err.status === 401) return sessionExpired();
      if ([403, 404].includes(err.status)) return lost();
      if (!button.hidden) {
        button.onclick = reload;
        button.textContent = t('記事案の状況を更新');
        notify(t('処理を完了できませんでした。時間をおいてお試しください。'));
      }
    } finally {
      button.disabled = false;
    }
  }
  void reload();
}
