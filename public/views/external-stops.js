// External return/send stops in #governance?view=external.
// Loaded only when that view is opened; all labels live in this module.
import { api, sessionExpired, state } from '../core.js';
import { escape as e } from '../ui.js';

const copy = {
  ja: {
    title: '外部との連携',
    intro: '外部への返却と送信を、種類と対象ごとに止めたり再開したりできます。',
    returnsTitle: '外部への返却',
    returnsIntro: '個票・申請・起票候補・下書き・集計を外部の利用先へ返す処理です。',
    sendsTitle: '外部への送信',
    sendsIntro: 'ID管理サービスへの送信と、メール・Slack・Teams の通知です。',
    return: {
      name: '外部への返却すべて',
      description: '個票・申請・起票候補・下書き・集計の外部APIへの返却をすべて止めます。',
    },
    case: (target) => ({
      name: `個票・申請・候補・下書き（${target}）`,
      description: 'この利用先への個票・申請・起票候補・下書き・品目の返却を止めます。',
    }),
    summary: (target) => ({
      name: `集計API（${target}）`,
      description: 'この利用先への集計の返却を止めます。',
    }),
    identity: {
      name: 'ID管理サービス',
      description: '委託者のIDの発行・停止を外部のID管理サービスへ送る処理です。',
    },
    email: { name: 'メール通知', description: 'メールの通知を配送します。' },
    slack: { name: 'Slack 通知', description: 'Slack への通知を配送します。' },
    teams: { name: 'Teams 通知', description: 'Microsoft Teams への通知を配送します。' },
    status: { stopped: '停止中', running: '動いています' },
    stop: '停止する',
    resume: '再開する',
    confirmResume: (name) => `「${name}」を再開します。よろしいですか？`,
    savedStop: (name) => `「${name}」を停止しました。`,
    savedResume: (name) => `「${name}」を再開しました。`,
    conflict: '別の人が先に変更しました。最新の状態を読み直しました。',
    failed: '変更できませんでした。最新の状態を確認してください。',
    reloadFailed: '最新の状態を読み込めませんでした。画面を開き直してください。',
    globalStopNote: '全体の停止により止まっています',
    unconfigured: '設定から外れた利用先です',
    changed: (by, at) => `最後に変えた人: ${by || '—'} · ${at}`,
    unchanged: 'まだ変更されていません。',
    outOfRange: '変えた人と日時は、閲覧できるログの範囲の外です。',
    saving: '処理しています…',
    aiTitle: '外部AI',
    aiText: 'AI 運用の緊急停止で止めます',
    aiLink: 'AI 運用を開く',
    historyTitle: '変更の履歴',
    historyEmpty: '変更の履歴はありません。',
    historyStop: '停止',
    historyResume: '再開',
  },
  en: {
    title: 'External integrations',
    intro: 'Stop or resume external returns and sends by kind and destination.',
    returnsTitle: 'External returns',
    returnsIntro: 'Data returned to external destinations, including cases, requests, proposals, drafts and summaries.',
    sendsTitle: 'External sends',
    sendsIntro: 'Identity service changes and email, Slack and Teams notifications.',
    return: {
      name: 'All external returns',
      description: 'Stops all external API returns for cases, requests, proposals, drafts and summaries.',
    },
    case: (target) => ({
      name: `Cases, requests, proposals and drafts (${target})`,
      description: 'Stops returns of cases, requests, proposals, drafts and catalog items to this destination.',
    }),
    summary: (target) => ({
      name: `Summary API (${target})`,
      description: 'Stops summary returns to this destination.',
    }),
    identity: {
      name: 'Identity service',
      description: 'Sends contractor identity issuance and disabling to the external identity service.',
    },
    email: { name: 'Email notifications', description: 'Delivers email notifications.' },
    slack: { name: 'Slack notifications', description: 'Delivers Slack notifications.' },
    teams: { name: 'Teams notifications', description: 'Delivers Microsoft Teams notifications.' },
    status: { stopped: 'Stopped', running: 'Running' },
    stop: 'Stop',
    resume: 'Resume',
    confirmResume: (name) => `Resume "${name}"?`,
    savedStop: (name) => `Stopped "${name}".`,
    savedResume: (name) => `Resumed "${name}".`,
    conflict: 'Someone else changed this first. Reloaded the latest state.',
    failed: 'Could not change it. Check the latest state.',
    reloadFailed: 'Could not load the latest state. Reopen this screen.',
    globalStopNote: 'Stopped by the all external returns stop',
    unconfigured: 'This destination is no longer configured',
    changed: (by, at) => `Last changed by: ${by || '—'} · ${at}`,
    unchanged: 'Not changed yet.',
    outOfRange: 'Who changed it and when are outside your log range.',
    saving: 'Working…',
    aiTitle: 'External AI',
    aiText: 'Stop external AI from the emergency stop in AI Operations',
    aiLink: 'Open AI Operations',
    historyTitle: 'Change history',
    historyEmpty: 'No changes recorded.',
    historyStop: 'Stop',
    historyResume: 'Resume',
  },
};

function text() {
  return document.documentElement.lang === 'en' ? copy.en : copy.ja;
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  return date.toLocaleString(document.documentElement.lang === 'en' ? 'en-US' : 'ja-JP', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Tokyo',
  });
}

function itemCopy(c, item) {
  if (item.kind === 'case') return c.case(item.target);
  if (item.kind === 'summary') return c.summary(item.target);
  return c[item.kind] ?? { name: item.kind, description: '' };
}

function itemRow(item, c, data) {
  const labels = itemCopy(c, item);
  const globalStopped = data.items.some((entry) => entry.kind === 'return' && entry.stopped);
  const coveredByGlobal = globalStopped && (item.kind === 'case' || item.kind === 'summary');
  const effectiveStopped = item.stopped || coveredByGlobal;
  const changedAt = formatTime(item.changedAt);
  return `<div class="row" data-external-stop-row data-kind="${e(item.kind)}" data-target="${e(item.target)}">
    <span class="normal" aria-hidden="true">◇</span>
    <span class="operation-info">
      <strong>${e(labels.name)}</strong>
      <span class="operation-state${effectiveStopped ? ' needs-attention' : ''}" data-external-stop-state>${e(c.status[effectiveStopped ? 'stopped' : 'running'])}</span>
      <small>${e(labels.description)}</small>
      ${coveredByGlobal ? `<small data-global-stop-note>${e(c.globalStopNote)}</small>` : ''}
      ${item.configured === false ? `<small class="muted">${e(c.unconfigured)}</small>` : ''}
      <small>${e(changedAt ? c.changed(item.changedBy, changedAt) : item.version ? c.outOfRange : c.unchanged)}</small>
    </span>
    ${data.can_edit ? `<button class="button small${item.stopped ? ' secondary' : ' primary'}" type="button"
      data-external-stop-set data-kind="${e(item.kind)}" data-target="${e(item.target)}"
      data-version="${e(item.version)}" data-stopped="${item.stopped ? '1' : '0'}">${e(item.stopped ? c.resume : c.stop)}</button>` : ''}
  </div>`;
}

function historyRow(entry, c) {
  return `<div class="row">
    <span class="normal" aria-hidden="true">◇</span>
    <span class="operation-info">
      <strong>${e(itemCopy(c, entry).name)}</strong>
      <span class="operation-state${entry.stopped ? ' needs-attention' : ''}">${e(entry.stopped ? c.historyStop : c.historyResume)}</span>
      <small>${e(entry.by || '—')} · ${e(formatTime(entry.at))}</small>
    </span>
  </div>`;
}

function sections(data) {
  const c = text();
  const returns = data.items.filter((item) => ['return', 'case', 'summary'].includes(item.kind));
  const sends = data.items.filter((item) => ['identity', 'email', 'slack', 'teams'].includes(item.kind));
  return `<section class="page-block" data-external-stops data-can-edit="${data.can_edit ? '1' : '0'}">
    <div class="page-heading"><div><h1>${e(c.title)}</h1><p>${e(c.intro)}</p></div></div>
    <section class="card padded" data-external-stop-section="returns">
      <h2>${e(c.returnsTitle)}</h2>
      <p class="muted">${e(c.returnsIntro)}</p>
      <div class="list">${returns.map((item) => itemRow(item, c, data)).join('')}</div>
    </section>
    <section class="card padded" data-external-stop-section="sends">
      <h2>${e(c.sendsTitle)}</h2>
      <p class="muted">${e(c.sendsIntro)}</p>
      <div class="list">${sends.map((item) => itemRow(item, c, data)).join('')}</div>
    </section>
    <section class="card padded" data-external-ai>
      <h2>${e(c.aiTitle)}</h2>
      <p>${e(c.aiText)} <a href="#assist">${e(c.aiLink)}</a></p>
    </section>
    <section class="card padded" data-external-stop-history>
      <h2>${e(c.historyTitle)}</h2>
      <div class="list">${(data.history ?? []).length
        ? data.history.map((entry) => historyRow(entry, c)).join('')
        : `<p class="muted">${e(c.historyEmpty)}</p>`}</div>
    </section>
  </section><p class="muted" role="status" aria-live="polite" data-external-stops-status></p>`;
}

let shown = null;

export async function render() {
  const data = await api('governance/external-stops', { signal: state.signal });
  if (state.signal.aborted) return null;
  shown = data;
  return sections(data);
}

export function mount(root) {
  let busy = false;
  const click = async (event) => {
    const button = event.target.closest?.('[data-external-stop-set]');
    if (!button || busy) return;
    const c = text();
    const kind = button.dataset.kind;
    const target = button.dataset.target ?? '';
    const wasStopped = button.dataset.stopped === '1';
    const nextStopped = !wasStopped;
    const name = button.closest('[data-external-stop-row]')?.querySelector('strong')?.textContent ?? kind;
    if (!nextStopped && !globalThis.confirm(c.confirmResume(name))) return;
    busy = true;
    lock(true);
    show(c.saving);
    const { signal } = state;
    let message = nextStopped ? c.savedStop(name) : c.savedResume(name);
    try {
      try {
        const saved = await api('governance/external-stops', {
          method: 'PUT',
          payload: { version: Number(button.dataset.version), kind, target, stopped: nextStopped },
          operation: crypto.randomUUID(),
          signal,
        });
        if (signal.aborted) return;
        // Show the saved state at once, so it stays right when the reload fails.
        shown = { ...shown, items: shown.items.map((item) =>
          item.kind === kind && item.target === target ? saved.item : item) };
        redraw();
        lock(true);
      } catch (error) {
        if (signal.aborted || error?.status === 401) throw error;
        message = error?.status === 409 ? c.conflict : c.failed;
      }
      if (signal.aborted) return;
      show(message);
      await refresh(signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 401) return sessionExpired();
      // The change itself was already reported; only the reload is missing.
      show(message === c.conflict ? c.reloadFailed : `${message} ${c.reloadFailed}`);
    } finally {
      busy = false;
      lock(false);
      if (!signal.aborted) focus(kind, target);
    }
  };
  // One change at a time: every switch shows that it is unavailable meanwhile.
  function lock(on) {
    root.querySelectorAll('[data-external-stop-set]').forEach((entry) => { entry.disabled = on; });
  }
  function show(message) {
    const status = root.querySelector('[data-external-stops-status]');
    if (status) status.textContent = message;
  }
  async function refresh(signal) {
    const latest = await api('governance/external-stops', { signal });
    if (signal.aborted) return;
    shown = latest;
    redraw();
  }
  function redraw() {
    const holder = document.createElement('div');
    holder.innerHTML = sections(shown);
    root.querySelector('[data-external-stops]')?.replaceWith(holder.firstElementChild);
  }
  function focus(kind, target) {
    [...root.querySelectorAll('[data-external-stop-set]')].find((entry) =>
      entry.dataset.kind === kind && entry.dataset.target === target)?.focus({ preventScroll: true });
  }
  root.addEventListener('click', click);
  return () => root.removeEventListener('click', click);
}
