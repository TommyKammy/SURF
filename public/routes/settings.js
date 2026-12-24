import { api, applyLanguage, notify, showDetail, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, roles, saveLanguage, t } from '../ui.js';
import { errorSlot } from '../views/common.js';

function staff() {
  return state.user?.role !== 'requester';
}

function items() {
  const list = [
    { id:'PROFILE', title:'プロフィール設定', status:'個人設定' },
    { id:'LANG', title:'言語', status:'個人設定' },
    { id:'NOTIFY', title:'通知と配送', status:'個人設定' },
  ];
  if (staff()) list.push({ id:'DELEGATION', title:'承認の委任', status:'個人設定' });
  return list;
}

export async function render() {
  const id = state.params.get('id');
  const list = items();
  const html = `<div class="page-heading"><div><h1>${e(t('アカウント設定'))}</h1><p>${e(t('本人のプロフィール・表示言語・通知と承認委任を設定します。'))}</p></div></div>
    <section class="card padded list">${list.map((item) => `<button type="button" class="row operation-row${item.id === id ? ' active' : ''}" data-open="${item.id}" data-row-id="${item.id}">
      <span class="normal" aria-hidden="true">◇</span><span class="operation-info"><strong>${e(t(item.title))}</strong><span class="operation-state">${e(t(item.status))}</span><small>${e(item.id)}</small></span></button>`).join('')}</section>`;
  if (id === 'PROFILE') {
    showDetail({ label:'アカウント設定', id:'PROFILE', title:t('プロフィール設定'), body:profilePanel() });
  } else if (id === 'LANG') {
    showDetail({ label:'アカウント設定', id:'LANG', title:t('表示言語'), body:languagePanel() });
  } else if (id === 'NOTIFY') {
    showDetail({ label:'アカウント設定', id:'NOTIFY', title:t('通知と配送'), body:notificationPanel() });
    await mountNotifications();
  } else if (id === 'DELEGATION' && staff()) {
    await delegationPanel();
  }
  return html;
}

function profilePanel() {
  const user = state.user;
  const department = user.department ?? '—';
  return `<p class="muted">${e(t('所属部署は管理者が変更します。'))}</p>
    <div class="profile-summary"><strong>${e(user.name)}</strong><small>${e(t(roles[user.role] ?? user.role))} · ${e(department)}</small></div>
    <form id="profile-form" class="form-stack">
      <label>${e(t('所属部署'))}<span class="readonly-value">${e(department)}</span></label>
      <label>${e(t('メールアドレス'))}<input type="email" name="email" required maxlength="160" value="${e(user.email ?? '')}"></label>
      <label>${e(t('役職'))}<input name="job_title" maxlength="80" value="${e(user.job_title ?? '')}"></label>
      ${errorSlot}<div class="form-actions"><a class="button secondary" href="#settings?id=LANG" data-open="LANG">${e(t('表示言語'))}</a><button class="button primary">${e(t('保存'))}</button></div>
    </form>`;
}

function languagePanel() {
  return `<form id="language-form" class="form-stack">
    <label>${e(t('表示言語'))}<select name="language"><option value="ja" ${getLanguage() === 'ja' ? 'selected' : ''}>${e(t('日本語'))}</option><option value="en" ${getLanguage() === 'en' ? 'selected' : ''}>English</option></select></label>
    <p class="muted">${e(t('氏名・チケット本文・利用者が付けたラベル名は入力どおり表示します。'))}</p>
    ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('保存'))}</button></div>
  </form>`;
}

function notificationPanel() {
  return `<p class="muted">${e(t('公開返信・状態変更・承認依頼などの通知を、種類ごとにメール・Slack・Teamsのローカル模擬配送で受け取るか選択できます。'))}</p>
    <section class="settings-section" aria-labelledby="notification-settings-title">
      <h2 id="notification-settings-title">${e(t('通知設定'))}</h2>
      ${state.user.role==='admin' && state.user.incident_intake ? `<p class="muted" data-survey-policy>${e(t('満足度が1〜2点の回答は下の配送履歴に表示されます。「状態変更・割当」のメールを有効にすると管理者宛ての模擬メールも届きます。'))}</p>` : ''}
      ${staff() && state.user.incident_intake ? `<p class="muted" data-reply-reminders>${e(t('「公開返信」のメールを有効にすると、ユーザー返信ありの案件は最終返信の翌日から毎朝9時（日本時間）に再通知されます。担当者が公開返信するか、状態を変更すると停止します。'))}</p>` : ''}
      <div data-notification-preferences></div>
    </section>
    <section class="settings-section" aria-labelledby="delivery-history-title">
      <h2 id="delivery-history-title">${e(t('配送履歴'))}</h2>
      <p class="muted">${e(t('自分が閲覧できる対象の配送だけを表示します。失敗した配送は対象を確認して再配信できます。'))}</p>
      <div data-delivery-queue></div>
    </section>`;
}

function panelError(container, message) {
  if (container) container.innerHTML = `<p class="form-error" role="alert">${e(message)}</p>`;
}

async function mountNotifications() {
  const preferences = document.querySelector('#item-detail [data-notification-preferences]');
  const queue = document.querySelector('#item-detail [data-delivery-queue]');
  try {
    const ui = await import('../delivery-ui.js');
    if (preferences) {
      await ui.renderNotificationPreferences(preferences);
    }
    if (queue) {
      await ui.renderDeliveryQueue(queue, {
        status: 'all',
        user: state.user,
        ...(state.auditorLoaded ? { auditor: state.auditor } : {}),
      });
    }
  } catch (error) {
    if (error.status === 401) throw error;
    panelError(preferences, t('通知設定を読み込めませんでした。'));
    panelError(queue, t('配送履歴を読み込めませんでした。'));
  }
}

async function delegationPanel() {
  let data;
  try {
    data = await api('approval-delegations', { signal: state.signal });
  } catch (error) {
    if (error.status === 401) throw error;
    showDetail({
      label:'アカウント設定', id:'DELEGATION', title:t('承認の委任'),
      body: `<p class="form-error" role="alert">${e(error.message)}</p>`,
    });
    return;
  }
  const ui = await import('../workflow-runtime-ui.js');
  showDetail({
    label:'アカウント設定', id:'DELEGATION', title:t('承認の委任'),
    body: ui.renderDelegationPanel({
      user: state.user,
      delegations: data.delegations ?? [],
      candidates: data.candidates ?? [],
      now: new Date().toISOString(),
    }),
  });
  const panel = document.querySelector('#item-detail .workflow-delegation');
  ui.bindDelegationPanel(panel, {
    create: (payload, form) => createDelegation(payload, form),
    cancel: (payload, button) => cancelDelegation(payload, button),
  });
}

async function createDelegation(payload, form) {
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  const slot = form.querySelector('.form-error');
  if (slot) slot.hidden = true;
  try {
    await api('approval-delegations', {
      method: 'POST',
      payload,
      operation: crypto.randomUUID(),
      signal: state.signal,
    });
    await update(t('承認の委任を保存しました。'));
  } catch (error) {
    if (button) button.disabled = false;
    if (error.status === 401) throw error;
    if (slot) {
      slot.textContent = error.message;
      slot.hidden = false;
    } else {
      notify(error.message);
    }
  }
}

async function cancelDelegation(payload, button) {
  if (button) button.disabled = true;
  try {
    await api('approval-delegations/' + encodeURIComponent(payload.id) + '/cancel', {
      method: 'POST',
      payload: { version: payload.version, reason: '画面から取消' },
      operation: crypto.randomUUID(),
      signal: state.signal,
    });
    await update(t('承認の委任を取り消しました。'));
  } catch (error) {
    if (button) button.disabled = false;
    if (error.status === 401) throw error;
    notify(error.message);
  }
}

export function submitForm(form, values) {
  if (form.id === 'profile-form') {
    saveProfile(form, values);
    return true;
  }
  if (form.id === 'language-form') {
    saveLanguagePreference(form, values);
    return true;
  }
  return false;
}

async function saveProfile(form, values) {
  const payload = { email: values.email, job_title: values.job_title || null };
  if (state.user.version) payload.version = state.user.version;
  await submit(form, 'me', 'PATCH', payload, async (result) => {
    if (!result?.user) throw new Error(t('保存に失敗しました。入力内容は保持されています。'));
    state.user = { ...state.user, ...result.user };
    await update(t('プロフィールを保存しました。'));
  });
  if (form.isConnected) {
    const message = form.querySelector('.form-error');
    if (message && !message.hidden) form.querySelector('[name="email"]')?.focus();
  }
}

async function saveLanguagePreference(form, values) {
  const payload = { language: values.language === 'en' ? 'en' : 'ja' };
  if (state.user.version) payload.version = state.user.version;
  await submit(form, 'me', 'PATCH', payload, async (result) => {
    if (!result?.user) throw new Error(t('保存に失敗しました。入力内容は保持されています。'));
    state.user = { ...state.user, ...result.user };
    await saveLanguage(state.user.id, payload.language);
    await applyLanguage();
    const next = new URLSearchParams(state.params);
    next.set('id','LANG');
    history.replaceState(null, '', '#settings?' + next);
    await update(t('言語を保存しました。'));
  });
}
