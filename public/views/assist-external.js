// Administrator-only approval of external AI destinations and purposes.
// Loaded lazily from #assist?view=external. No key value is ever displayed.
import { api, notify, sessionExpired, state } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, time } from '../ui.js';
import { errorSlot } from './common.js';

const copy = {
  ja: {
    pageTitle: '外部AI',
    pageIntro: '外部AIへの送信先と目的を承認します。',
    notice: '外部AIへは、ここで承認した送信先と目的にだけ送信します。起票者の同意と緊急停止の確認は、承認の後も続きます。',
    privacy: '個人情報の一部は自動で伏せますが、完全ではありません。個人情報や機密情報を含む実データは送信しないでください。',
    loading: '承認状況を読み込んでいます…',
    loadFailed: '外部AIの承認状況を読み込めませんでした。',
    retry: '再読み込み',
    providers: { openai: 'OpenAI', 'opencode-go': 'OpenCode Go' },
    statusLabel: '状態',
    status: {
      approved: '承認済み', unapproved: '未承認', outdated: '再承認が必要', noKey: '鍵が未設定',
    },
    destination: '送信先のホスト',
    model: 'モデル',
    approvedBy: '承認した人',
    approvedAt: '承認日時',
    outdatedNote: '定義が変わったため、次の目的は再承認が必要です: {purposes}',
    purposedLabel: '目的',
    purposes: { draft: '担当者の回答案', policy: '規程の確認', knowledge: '記事案' },
    historyPurposes: { reply: '自動返信', routing: '自動転送' },
    itemsTitle: '外部AIに送る項目',
    items: {
      title: '件名（140文字まで）',
      description: '詳細（1,600文字まで）',
      kind: '受付種別',
      category: 'カテゴリ',
      'articles.id': '候補の記事のID',
      'articles.version': '候補の記事の版',
      'articles.title': '候補の記事の題名',
      'articles.body': '候補の記事の抜粋',
      'groups.id': '候補グループのID',
      'groups.name': '候補グループ名',
      'clause.id': '規程の条文番号',
      'clause.text': '規程の条文の原文',
      article: '引用する記事の案',
      mode: '記事案の種類',
      resolution: '解決手順',
      'article.title': '引用した記事の題名',
      'article.body': '引用した記事の本文',
    },
    save: '承認を保存',
    revoke: '承認を取り消す',
    confirm: '{provider}（{host}）で次の目的を承認します: {purposes}。よろしいですか？',
    selectPurpose: '承認する目的を1つ以上選択してください。',
    saved: '外部AIの承認を保存しました。',
    revoked: '外部AIの承認を取り消しました。',
    conflict: '他の操作で承認が変更されました。画面を再読み込みして、最新の状態を確認してください。',
    saveFailed: '承認を保存できませんでした。送信先と目的を確認してください。',
    forbidden: 'この操作を実行できません。',
    historyTitle: '承認の履歴',
    historyEmpty: '承認の履歴はありません。',
    revokedPurpose: '取消',
    language: 'ja',
  },
  en: {
    pageTitle: 'External AI',
    pageIntro: 'Approve external AI destinations and purposes.',
    notice: 'External AI receives data only for destinations and purposes approved here. Requester consent and the emergency stop check continue after approval.',
    privacy: 'Some personal information is masked automatically, but masking is not complete. Do not send real data containing personal or confidential information.',
    loading: 'Loading approval status…',
    loadFailed: 'Unable to load external AI approvals.',
    retry: 'Reload',
    providers: { openai: 'OpenAI', 'opencode-go': 'OpenCode Go' },
    statusLabel: 'Status',
    status: {
      approved: 'Approved', unapproved: 'Not approved', outdated: 'Reapproval required', noKey: 'Key not configured',
    },
    destination: 'Destination host',
    model: 'Model',
    approvedBy: 'Approved by',
    approvedAt: 'Approved at',
    outdatedNote: 'The definition changed, so these purposes need approval again: {purposes}',
    purposedLabel: 'Purposes',
    purposes: { draft: 'Staff reply draft', policy: 'Policy check', knowledge: 'Article draft' },
    historyPurposes: { reply: 'Automatic reply', routing: 'Automatic transfer' },
    itemsTitle: 'Data sent to external AI',
    items: {
      title: 'Subject (up to 140 characters)',
      description: 'Details (up to 1,600 characters)',
      kind: 'Request type',
      category: 'Category',
      'articles.id': 'Candidate article ID',
      'articles.version': 'Candidate article version',
      'articles.title': 'Candidate article title',
      'articles.body': 'Candidate article excerpt',
      'groups.id': 'Candidate group ID',
      'groups.name': 'Candidate group name',
      'clause.id': 'Policy clause number',
      'clause.text': 'Policy clause text',
      article: 'Article draft for reference',
      mode: 'Draft type',
      resolution: 'Resolution steps',
      'article.title': 'Referenced article title',
      'article.body': 'Referenced article body',
    },
    save: 'Save approval',
    revoke: 'Revoke approval',
    confirm: 'Approve these purposes for {provider} ({host}): {purposes}?',
    selectPurpose: 'Select at least one purpose to approve.',
    saved: 'External AI approval saved.',
    revoked: 'External AI approval revoked.',
    conflict: 'Another operation changed the approval. Reload the page and check the latest status.',
    saveFailed: 'Unable to save the approval. Check the destination and purposes.',
    forbidden: 'This operation is not allowed.',
    historyTitle: 'Approval history',
    historyEmpty: 'No approval history.',
    revokedPurpose: 'Revoked',
    language: 'en',
  },
};

export const externalCopy = () => copy[getLanguage() === 'en' ? 'en' : 'ja'];

function providerName(c, provider) {
  return c.providers[provider] ?? provider;
}

function purposeNames(c, list) {
  return list.length ? list.map(id => c.purposes[id] ?? c.historyPurposes[id] ?? id).join(c.language === 'en' ? ', ' : '、') : c.revokedPurpose;
}

function destinationStatus(destination, c) {
  if (!destination.configured) return { label: c.status.noKey, badge: 'rejected' };
  if (!destination.current) return { label: c.status.unapproved, badge: 'pending' };
  if (destination.current.outdated.length) return { label: c.status.outdated, badge: 'pending' };
  return { label: c.status.approved, badge: 'resolved' };
}

function destinationCard(destination, data, c) {
  const { provider, endpointHost, model, configured, current } = destination;
  const status = destinationStatus(destination, c);
  const approved = new Set(current?.purposes ?? []);
  const outdated = new Set(current?.outdated ?? []);
  const purposes = data.purposes.map(item => {
    const checked = approved.has(item.id) ? ' checked' : '';
    const items = item.items.map(key => c.items[key] ?? key).join(c.language === 'en' ? ', ' : '、');
    return `<div class="reply-candidate" data-external-purpose="${e(item.id)}">
      <label class="check"><input type="checkbox" name="purpose" value="${e(item.id)}"${checked}${configured ? '' : ' disabled'}>
        <span><strong>${e(c.purposes[item.id] ?? item.id)}</strong></span></label>
      <p class="muted">${e(c.itemsTitle)}${c.language === 'en' ? ': ' : '：'}${e(items)}</p>
    </div>`;
  }).join('');
  const metadata = `<dl class="props">
    <dt>${e(c.statusLabel)}</dt><dd><span class="badge ${status.badge}" data-external-status="${e(status.label)}">${e(status.label)}</span></dd>
    <dt>${e(c.destination)}</dt><dd>${e(endpointHost)}</dd>
    <dt>${e(c.model)}</dt><dd>${e(model)}</dd>
    ${current ? `<dt>${e(c.approvedBy)}</dt><dd>${e(current.approvedBy.name)}</dd>
    <dt>${e(c.approvedAt)}</dt><dd>${time(current.approvedAt)}</dd>` : ''}
  </dl>`;
  const outdatedNote = current?.outdated.length
    ? `<p class="copilot-caution" role="note" data-external-outdated>${e(c.outdatedNote.replace('{purposes}', purposeNames(c, current.outdated)))}</p>`
    : '';
  const revoke = current
    ? `<button type="button" class="button danger" data-external-revoke>${e(c.revoke)}</button>`
    : '';
  return `<form class="card padded form-stack" data-external-form data-provider="${e(provider)}"
      data-version="${e(data.version)}" data-configured="${configured ? '1' : '0'}">
    <div class="assist-row assist-hub-heading"><h2>${e(providerName(c, provider))}</h2></div>
    ${metadata}${outdatedNote}
    <div class="form-stack" role="group" aria-label="${e(c.purposedLabel)}">${purposes}</div>
    ${errorSlot}
    <div class="form-actions">
      ${revoke}
      <button type="submit" class="button primary"${configured ? '' : ' disabled'}>${e(c.save)}</button>
    </div>
  </form>`;
}

function historyList(data, c) {
  if (!data.history.length) return `<p class="muted">${e(c.historyEmpty)}</p>`;
  const separator = c.language === 'en' ? ', ' : '・';
  const open = c.language === 'en' ? ' (' : '（';
  const close = c.language === 'en' ? ')' : '）';
  const rows = data.history.map(item => `<li data-external-history>
    <span class="muted">${time(item.at)}</span>
    <span>${e(providerName(c, item.provider))}${open}${e(item.endpointHost)}${close}${separator}${e(purposeNames(c, item.purposes))}${separator}${e(item.by)}</span>
  </li>`).join('');
  return `<ul class="history" data-external-history-list>${rows}</ul>`;
}

function pageHTML(data, c) {
  const intro = `<section class="impact-box" data-external-notice>
    <p>${e(c.notice)}</p>
    <p>${e(c.privacy)}</p>
  </section>`;
  const cards = data.destinations.map(destination => destinationCard(destination, data, c)).join('');
  const history = `<section class="card padded form-stack" data-external-history-section>
    <h2>${e(c.historyTitle)}</h2>
    ${historyList(data, c)}
  </section>`;
  return intro + cards + history;
}

function itemsPayload(data) {
  return Object.fromEntries(data.purposes.map(item => [item.id, [...item.items]]));
}

export function externalPanel() {
  const c = externalCopy();
  return `<div class="form-stack" data-assist-external>
    <section class="card padded"><p class="muted" role="status">${e(c.loading)}</p></section>
  </div>`;
}

export function mountExternal() {
  const host = document.querySelector('[data-assist-external]');
  if (!host) return;
  const { signal } = state;
  let data = null;

  function bind() {
    for (const form of host.querySelectorAll('[data-external-form]')) {
      const provider = form.dataset.provider;
      const destination = data?.destinations.find(item => item.provider === provider);
      if (!destination) continue;
      const c = externalCopy();
      const failed = (error) => {
        if (error.status === 409) {
          error.code = 'CONFLICT';
          error.message = c.conflict;
        } else if (error.status === 403) error.message = c.forbidden;
        else if (error.status === 400) error.message = c.saveFailed;
      };
      const done = (result, successMessage) => {
        if (signal.aborted) return;
        data = result;
        render();
        notify(successMessage);
      };
      form.addEventListener('submit', event => {
        event.preventDefault();
        event.stopPropagation();
        const c2 = externalCopy();
        const selected = [...form.querySelectorAll('input[name="purpose"]:checked')].map(input => input.value);
        const error = form.querySelector('.form-error');
        if (!selected.length) {
          if (error) {
            error.textContent = c2.selectPurpose;
            error.hidden = false;
            error.focus?.();
          }
          return;
        }
        const names = purposeNames(c2, selected);
        const message = c2.confirm.replace('{provider}', providerName(c2, provider))
          .replace('{host}', destination.endpointHost).replace('{purposes}', names);
        if (!window.confirm(message)) return;
        const payload = { version: Number(data.version), provider, purposes: selected, items: itemsPayload(data) };
        void submit(form, 'assist/external', 'PUT', payload,
          result => done(result, c2.saved), failed);
      });
      const revoke = form.querySelector('[data-external-revoke]');
      if (revoke) revoke.addEventListener('click', () => {
        const c2 = externalCopy();
        const payload = { version: Number(data.version), provider, purposes: [], items: itemsPayload(data) };
        void submit(form, 'assist/external', 'PUT', payload,
          result => done(result, c2.revoked), failed);
      });
    }
  }

  function render() {
    const c = externalCopy();
    host.innerHTML = pageHTML(data, c);
    bind();
  }

  async function load() {
    const c = externalCopy();
    try {
      const result = await api('assist/external', { signal });
      if (signal.aborted) return;
      data = result;
      render();
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) return sessionExpired();
      const c2 = externalCopy();
      host.innerHTML = `<section class="card padded form-stack">
        <p class="form-error" role="alert">${e(c2.loadFailed)}</p>
        <div class="form-actions"><button type="button" class="button secondary" data-external-retry>${e(c2.retry)}</button></div>
      </section>`;
      host.querySelector('[data-external-retry]')?.addEventListener('click', () => { void load(); });
    }
  }
  void load();
}
