// Stage 3 operational UI: notification preferences, delivery queue, work jobs
// and fixed support proposals. This module only calls the same-origin API and
// never contacts an external mail, chat or execution service.
//
// Integration can either import the render functions or add these elements:
//   <surf-notification-preferences></surf-notification-preferences>
//   <surf-delivery-queue></surf-delivery-queue>
//   <surf-ticket-delivery ticket-id="..."></surf-ticket-delivery>

import { getLanguage, locale, number, t } from './ui.js';

const styleId = 'surf-delivery-style';

let moduleDictionary = null;
let moduleDictionaryLoad = null;

async function ensureLanguage() {
  if (getLanguage() !== 'en' || moduleDictionary) return;
  moduleDictionaryLoad ??= import('./delivery-ui.en.js').then((module) => {
    moduleDictionary = module.default ?? {};
  }).catch(() => {
    // The shared dictionary may still cover some labels, so keep rendering.
    moduleDictionary = {};
  }).finally(() => { moduleDictionaryLoad = null; });
  await moduleDictionaryLoad;
}

function tr(value) {
  const text = String(value ?? '');
  if (getLanguage() !== 'en') return text;
  return moduleDictionary?.[text] ?? t(text);
}

function isAbort(error, signal) {
  return Boolean(signal?.aborted) || error?.name === 'AbortError';
}

const renderControllers = new WeakMap();

function beginRender(container) {
  renderControllers.get(container)?.abort();
  const controller = new AbortController();
  renderControllers.set(container, controller);
  container.onclick = null;
  return controller;
}

function ensureStyle() {
  if (document.getElementById(styleId)) return;
  const link = document.createElement('link');
  link.id = styleId;
  link.rel = 'stylesheet';
  link.href = '/delivery-ui.css';
  document.head.append(link);
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? String(value) : date.toLocaleString(locale());
}

async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    headers['idempotency-key'] = crypto.randomUUID();
  }
  const response = await fetch('/api/v1/' + path, {
    method, headers, credentials: 'same-origin', cache: 'no-store', signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(value.message || `${tr('処理できませんでした')} (${response.status})`);
    error.code = value.code;
    error.status = response.status;
    throw error;
  }
  return value;
}

const stateLabels = {
  pending: '配送待ち', processing: '処理中', retry: '再配信待ち', delivered: '配送済み', failed: '失敗',
  pending_approval: '承認待ち', approved: '承認済み', rejected: '却下', running: '実行中',
  succeeded: '成功', proposed: '判断待ち', adopted: '採用済み（承認待ち）', skipped: '見送り',
  executed: '模擬実行済み', cancelled: 'キャンセル',
};

const stateLabelsEn = {
  pending: 'Waiting for delivery', processing: 'Processing', retry: 'Waiting to retry',
  delivered: 'Delivered', failed: 'Failed', pending_approval: 'Waiting for approval',
  approved: 'Approved', rejected: 'Rejected', running: 'Running', succeeded: 'Succeeded',
  proposed: 'Waiting for decision', adopted: 'Adopted (waiting for approval)',
  skipped: 'Skipped', executed: 'Simulated execution complete', cancelled: 'Cancelled',
};

function stateLabel(status) {
  if (getLanguage() === 'en') return stateLabelsEn[status] ?? stateLabels[status] ?? status;
  return stateLabels[status] ?? status;
}

function badge(status) {
  const attention = ['pending', 'retry', 'failed', 'pending_approval', 'adopted', 'proposed'].includes(status);
  const ok = ['delivered', 'approved', 'succeeded', 'executed'].includes(status);
  const bad = ['failed', 'rejected', 'skipped'].includes(status);
  return `<span class="delivery-badge${attention ? ' attention' : ok ? ' ok' : bad ? ' bad' : ''}">${esc(stateLabel(status))}</span>`;
}

function errorBox(container, error) {
  const box = container.querySelector('.delivery-error');
  if (box) {
    box.textContent = tr(error instanceof Error ? error.message : String(error));
    box.hidden = false;
  }
}

function clearError(container) {
  const box = container.querySelector('.delivery-error');
  if (box) box.hidden = true;
}

function actionButton(action, label, data = {}) {
  const attributes = Object.entries(data)
    .map(([key, value]) => `data-${esc(key)}="${esc(value)}"`).join(' ');
  return `<button type="button" data-delivery-action="${esc(action)}" ${attributes}>${esc(tr(label))}</button>`;
}

function targetLink(target) {
  if (!target) return '—';
  return `<a href="${esc(target.link)}">${esc(target.label || target.id)}</a>`;
}

function auditLink(eventId, label) {
  const href = eventId ? '#audit?id=' + encodeURIComponent(String(eventId)) : '#audit';
  return `<a href="${esc(href)}">${esc(tr(label))}</a>`;
}

function viewerContext(options) {
  const context = {};
  if (Object.hasOwn(options, 'user')) context.user = options.user;
  if (Object.hasOwn(options, 'auditor')) context.auditor = options.auditor;
  return context;
}

async function loadAuditContext(signal, context = {}) {
  const hasUser = Object.hasOwn(context, 'user');
  const hasAuditor = Object.hasOwn(context, 'auditor');
  const [meResult, statusResult] = await Promise.allSettled([
    hasUser ? Promise.resolve({ user: context.user }) : api('me', { signal }),
    hasAuditor ? Promise.resolve({ auditor: context.auditor }) : api('governance/status', { signal }),
  ]);
  if (isAbort(meResult.reason, signal) || isAbort(statusResult.reason, signal)) {
    throw meResult.reason ?? statusResult.reason;
  }
  const me = meResult.status === 'fulfilled' ? meResult.value?.user ?? null : null;
  const auditor = statusResult.status === 'fulfilled' ? statusResult.value?.auditor ?? null : null;
  const role = auditor?.base_role ?? auditor?.effective_role ?? me?.role;
  return {
    me,
    // Fail closed when neither an active grant nor an administrator role is
    // known from a successful lookup.
    auditVisible: auditor?.granted === true || role === 'admin',
  };
}

export async function renderNotificationPreferences(container) {
  const controller = beginRender(container);
  const { signal } = controller;
  await ensureLanguage();
  if (signal.aborted) return;
  ensureStyle();
  container.classList.add('surf-delivery');
  container.innerHTML = `<p>${esc(tr('通知設定を読み込んでいます…'))}</p>`;
  try {
    const data = await api('notification-preferences', { signal });
    if (signal.aborted) return;
    container.innerHTML = `
      <div class="delivery-card">
        <h3>${esc(tr('通知設定'))}</h3>
        <p class="delivery-muted">${esc(tr('通知の種類ごとに、ローカル模擬のメール・Slack・Teams を受け取るかを選べます。外部送信は行いません。'))}</p>
        <form data-delivery-form="preferences">
          <table>
            <thead><tr><th>${esc(tr('通知の種類'))}</th><th>${esc(tr('メール'))}</th><th>Slack</th><th>Teams</th></tr></thead>
            <tbody>${data.preferences.map((preference) => `
              <tr data-kind="${esc(preference.kind)}">
                <th scope="row">${esc(tr(preference.label))}</th>
                <td data-label="${esc(tr('メール'))}"><label><input type="checkbox" data-channel="email" ${preference.email ? 'checked' : ''}> ${esc(tr('受け取る'))}</label></td>
                <td data-label="Slack"><label><input type="checkbox" data-channel="slack" ${preference.slack ? 'checked' : ''}> ${esc(tr('受け取る'))}</label></td>
                <td data-label="Teams"><label><input type="checkbox" data-channel="teams" ${preference.teams ? 'checked' : ''}> ${esc(tr('受け取る'))}</label></td>
              </tr>`).join('')}
            </tbody>
          </table>
          <div class="delivery-actions"><button class="primary" type="submit">${esc(tr('通知設定を保存'))}</button></div>
        </form>
        <div class="delivery-error" role="alert" hidden></div>
        <p class="delivery-muted">${esc(tr('模擬宛先'))}: ${data.destinations.map((destination) => `${esc(destination.channel)} ${esc(destination.address)}`).join(' / ')}</p>
      </div>`;
    const form = container.querySelector('[data-delivery-form=preferences]');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearError(container);
      const preferences = [...form.querySelectorAll('tbody tr')].map((row) => ({
        kind: row.dataset.kind,
        email: row.querySelector('[data-channel=email]').checked,
        slack: row.querySelector('[data-channel=slack]').checked,
        teams: row.querySelector('[data-channel=teams]').checked,
      }));
      try {
        await api('notification-preferences', { method: 'PATCH', body: { preferences }, signal });
        if (signal.aborted) return;
        await renderNotificationPreferences(container);
      } catch (error) {
        if (isAbort(error, signal)) return;
        errorBox(container, error);
      }
    });
  } catch (error) {
    if (isAbort(error, signal)) return;
    container.innerHTML = '<div class="delivery-error" role="alert"></div>';
    errorBox(container, error);
  }
}

function surveyAlerts(items) {
  if (!items?.length) return '';
  return `<section class="delivery-card" data-survey-alerts>
    <h3>${esc(tr('満足度の低評価通知'))}</h3>
    <p class="delivery-muted">${esc(tr('1〜2点の回答を直近10件まで表示します。コメントはチケットで確認できます。'))}</p>
    <ul>${items.map(item=>`<li>
      <a href="#ticket/${esc(item.id)}">${esc(number(item.number,item.kind))}</a>
      <strong>${esc(item.rating)}/5</strong>
      <time class="delivery-muted" datetime="${esc(item.answered_at)}">${esc(formatTime(item.answered_at))}</time>
    </li>`).join('')}</ul>
  </section>`;
}

export async function renderDeliveryQueue(container, options = {}) {
  const controller = beginRender(container);
  const { signal } = controller;
  await ensureLanguage();
  if (signal.aborted) return;
  ensureStyle();
  container.classList.add('surf-delivery');
  const status = options.status ?? 'all';
  let me = null;
  container.innerHTML = `<p>${esc(tr('配送履歴を読み込んでいます…'))}</p>`;
  const query = new URLSearchParams({ status });
  if (options.ticketId) query.set('targetId', options.ticketId);
  try {
    const [identity, data] = await Promise.all([
      loadAuditContext(signal, viewerContext(options)),
      api('deliveries?' + query.toString(), { signal }),
    ]);
    if (signal.aborted) return;
    me = identity.me;
    const auditVisible = identity.auditVisible;
    container.innerHTML = `
      ${me?.role==='admin' ? surveyAlerts(data.surveyAlerts) : ''}
      <div class="delivery-card">
        <div class="delivery-toolbar">
          <h3>${esc(tr('通知・作業キュー'))}</h3>
          <label>${esc(tr('状態'))}
            <select data-delivery-filter="status">
              ${['all', 'failed', 'retry', 'pending', 'delivered'].map((value) => `<option value="${value}" ${value === status ? 'selected' : ''}>${esc(value === 'all' ? tr('すべて') : stateLabel(value))}</option>`).join('')}
            </select>
          </label>
          <button type="button" data-delivery-action="reload">${esc(tr('再読み込み'))}</button>
          ${me?.role === 'admin' ? `<button class="primary" type="button" data-delivery-action="process">${esc(tr('キューを処理'))}</button>` : ''}
        </div>
        <p class="delivery-muted">${esc(tr('失敗した配送は対象のチケット・申請へ戻り、内容を確認して再配信できます。メール・Slack・Teams は localhost の模擬配送のみです。'))}</p>
        <div class="delivery-error" role="alert" hidden></div>
        <table>
          <thead><tr><th>${esc(tr('状態'))}</th><th>${esc(tr('種類・宛先'))}</th><th>${esc(tr('対象'))}</th><th>${esc(tr('試行'))}</th><th>${esc(tr('日時'))}</th><th>${esc(tr('操作'))}</th></tr></thead>
          <tbody>${data.messages.map((message) => `
            <tr>
              <td data-label="${esc(tr('状態'))}">${badge(message.status)}<div class="delivery-muted">${esc(message.channel)}</div></td>
              <td data-label="${esc(tr('種類・宛先'))}">${esc(message.event_type==='ticket.department.guidance' ? tr('担当部門のご案内')
                : message.event_type==='ticket.survey.low' ? tr('満足度の低評価通知') : message.event_type)}<div class="delivery-muted">${esc(message.subject)}<br>${esc(message.address)}</div></td>
              <td data-label="${esc(tr('対象'))}">${targetLink(message.target)}</td>
              <td data-label="${esc(tr('試行'))}">${message.attempts}${message.last_error ? `<div class="delivery-muted">${esc(message.last_error)}</div>` : ''}</td>
              <td data-label="${esc(tr('日時'))}">${esc(formatTime(message.created_at))}</td>
              <td data-label="${esc(tr('操作'))}">${message.can_retry ? actionButton('retry-message', '再配信', { id: message.id }) : '—'}</td>
            </tr>`).join('') || `<tr><td colspan="6">${esc(tr('該当する配送はありません。'))}</td></tr>`}
          </tbody>
        </table>
        ${auditVisible ? `<div class="delivery-actions">${auditLink(null, '監査ログを確認 ↗')}</div>` : ''}
      </div>`;
    container.querySelector('[data-delivery-filter=status]')?.addEventListener('change', (event) => {
      if (signal.aborted) return;
      renderDeliveryQueue(container, { ...options, status: event.target.value });
    });
    container.onclick = async (event) => {
      const button = event.target.closest('[data-delivery-action]');
      if (!button) return;
      event.preventDefault();
      clearError(container);
      try {
        if (button.dataset.deliveryAction === 'reload') {
          await renderDeliveryQueue(container, { ...options, status: container.querySelector('[data-delivery-filter=status]')?.value ?? status });
        } else if (button.dataset.deliveryAction === 'process') {
          await api('deliveries/process', { method: 'POST', body: { limit: 50 }, signal });
          if (signal.aborted) return;
          await renderDeliveryQueue(container, { ...options, status });
        } else if (button.dataset.deliveryAction === 'retry-message') {
          await api('deliveries/' + button.dataset.id + '/retry', { method: 'POST', body: {}, signal });
          if (signal.aborted) return;
          await renderDeliveryQueue(container, { ...options, status });
        }
      } catch (error) {
        if (isAbort(error, signal)) return;
        errorBox(container, error);
      }
    };
  } catch (error) {
    if (isAbort(error, signal)) return;
    container.innerHTML = '<div class="delivery-error" role="alert"></div>';
    errorBox(container, error);
  }
}

function proposalSection(proposal, auditVisible) {
  return `<div class="delivery-card" data-proposal="${esc(proposal.id)}">
    <h4>${esc(tr('支援提案:'))} ${esc(proposal.title)} ${badge(proposal.state)}</h4>
    <p>${esc(proposal.advice)}</p>
    <ol>${proposal.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
    <p class="delivery-muted">${esc(tr('採用後の承認者'))}: ${esc(proposal.approved_by || tr('未判断'))} / ${esc(tr('実行者'))}: ${esc(proposal.executed_by || tr('未実行'))} · ${esc(tr('外部実行なし'))}</p>
    ${proposal.execution_result?.external === false ? `<p class="delivery-muted">${esc(tr('模擬結果'))}: ${esc(proposal.execution_result.mode)} (${esc(formatTime(proposal.execution_result.executedAt))})</p>` : ''}
    ${proposal.run ? `<p class="delivery-muted">${esc(tr('実行監査'))}: <a href="${esc(proposal.run.link)}">${esc(tr('元チケット'))}</a>${auditVisible ? ` · ${auditLink(proposal.run.event_id, '監査イベント')}` : ''} · checksum <code>${esc(proposal.run.checksum)}</code></p>` : ''}
    <div class="delivery-actions">
      ${proposal.can_adopt ? actionButton('proposal-adopt', '採用', { id: proposal.id, version: proposal.version }) : ''}
      ${proposal.can_skip ? actionButton('proposal-skip', '見送り', { id: proposal.id, version: proposal.version }) : ''}
      ${proposal.can_approve ? actionButton('proposal-approve', '別担当として承認', { id: proposal.id, version: proposal.version }) : ''}
      ${proposal.can_execute ? actionButton('proposal-execute', '模擬実行', { id: proposal.id, version: proposal.version }) : ''}
    </div>
  </div>`;
}

function jobSection(job, auditVisible) {
  return `<div class="delivery-card" data-job="${esc(job.id)}">
    <h4>${esc(tr('承認済み作業'))}: ${esc(job.summary)} ${badge(job.state)}</h4>
    <p class="delivery-muted">${esc(tr(job.kind_label))} · ${esc(tr('作成'))} ${esc(job.created_by_name)} · ${esc(tr('承認'))} ${esc(job.approved_by_name || tr('未承認'))} · ${esc(tr('試行'))} ${job.attempts}/${job.max_attempts}</p>
    ${job.last_error ? `<p class="delivery-error">${esc(job.last_error)}</p>` : ''}
    ${job.result ? `<p>${esc(tr('結果'))}: ${esc(job.result.result.mode)} · checksum <code>${esc(job.result.checksum)}</code></p><p><a href="${esc(job.result.link)}">${esc(tr('元チケットを開く ↗'))}</a>${auditVisible ? ` · ${auditLink(job.result.event_id, '監査を確認 ↗')}` : ''}</p>` : ''}
    <div class="delivery-actions">
      ${job.can_approve ? actionButton('job-approve', '別担当として承認', { id: job.id, version: job.version }) : ''}
      ${job.can_approve ? actionButton('job-reject', '却下', { id: job.id, version: job.version }) : ''}
      ${job.can_execute ? actionButton('job-execute', '模擬実行', { id: job.id, version: job.version }) : ''}
      ${job.can_retry ? actionButton('job-retry', '再処理', { id: job.id, version: job.version }) : ''}
    </div>
  </div>`;
}

export async function renderTicketDelivery(container, ticketId, options = {}) {
  const controller = beginRender(container);
  const { signal } = controller;
  await ensureLanguage();
  if (signal.aborted) return;
  ensureStyle();
  container.classList.add('surf-delivery');
  container.innerHTML = `<p>${esc(tr('支援提案と作業を読み込んでいます…'))}</p>`;
  try {
    const [proposalData, jobData, identity] = await Promise.all([
      api('tickets/' + encodeURIComponent(ticketId) + '/support-proposals', { signal }),
      api('tickets/' + encodeURIComponent(ticketId) + '/work-jobs', { signal }),
      loadAuditContext(signal, viewerContext(options)),
    ]);
    if (signal.aborted) return;
    const auditVisible = identity.auditVisible;
    container.innerHTML = `
      <div class="delivery-error" role="alert" hidden></div>
      <div class="delivery-card">
        <h3>${esc(tr('支援提案'))}</h3>
        <p class="delivery-muted">${esc(tr('固定提案を人が採用／見送りし、採用時だけ本人以外の有資格判断を経てローカル模擬実行します。'))}</p>
        ${proposalData.proposals.map((proposal) => proposalSection(proposal, auditVisible)).join('') || `<p>${esc(tr('提案はありません。'))}</p>`}
      </div>
      <div class="delivery-card">
        <h3>${esc(tr('作業実行'))}</h3>
        <p class="delivery-muted">${esc(tr('作業は別の有資格担当の承認後にだけ実行されます。再送・再起動しても結果は1件に保たれます。'))}</p>
        <form data-delivery-form="job-create">
          <div class="delivery-check">
            <label>${esc(tr('作業の種類'))}
              <select name="kind">
                <option value="account_provision">${esc(tr('アカウント発行（ローカル模擬）'))}</option>
                <option value="device_prepare">${esc(tr('端末準備（ローカル模擬）'))}</option>
                <option value="access_grant">${esc(tr('権限付与（ローカル模擬）'))}</option>
                <option value="local_notice">${esc(tr('通知確認（ローカル模擬）'))}</option>
              </select>
            </label>
            <label>${esc(tr('作業内容'))} <input type="text" name="summary" required maxlength="500" placeholder="${esc(tr('例: アカウント発行条件を確認'))}"></label>
            <label><input type="checkbox" name="failOnce"> ${esc(tr('初回だけ失敗を模擬'))}</label>
          </div>
          <div class="delivery-actions"><button class="primary" type="submit">${esc(tr('承認依頼を作成'))}</button></div>
        </form>
        ${jobData.jobs.map((job) => jobSection(job, auditVisible)).join('') || `<p>${esc(tr('作業はありません。'))}</p>`}
      </div>`;
    container.querySelector('[data-delivery-form=job-create]')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearError(container);
      const form = event.target;
      const values = new FormData(form);
      try {
        await api('tickets/' + encodeURIComponent(ticketId) + '/work-jobs', {
          method: 'POST',
          signal,
          body: {
            kind: values.get('kind'),
            summary: values.get('summary'),
            payload: { failOnce: values.get('failOnce') === 'on' },
          },
        });
        if (signal.aborted) return;
        await renderTicketDelivery(container, ticketId, options);
      } catch (error) {
        if (isAbort(error, signal)) return;
        errorBox(container, error);
      }
    });
    container.onclick = async (event) => {
      const button = event.target.closest('[data-delivery-action]');
      if (!button) return;
      event.preventDefault();
      clearError(container);
      const action = button.dataset.deliveryAction;
      const id = button.dataset.id;
      const version = Number(button.dataset.version);
      try {
        if (action === 'proposal-adopt') {
          await api('support-proposals/' + id + '/adopt', { method: 'POST', body: { version, reason: '' }, signal });
        } else if (action === 'proposal-skip') {
          await api('support-proposals/' + id + '/skip', { method: 'POST', body: { version, reason: '画面から見送り' }, signal });
        } else if (action === 'proposal-approve') {
          await api('support-proposals/' + id + '/approve', { method: 'POST', body: { version, decision: 'approve', reason: '' }, signal });
        } else if (action === 'proposal-execute') {
          await api('support-proposals/' + id + '/execute', { method: 'POST', body: { version }, signal });
        } else if (action === 'job-approve' || action === 'job-reject') {
          await api('work-jobs/' + id + '/approve', {
            method: 'POST',
            signal,
            body: { version, decision: action === 'job-approve' ? 'approve' : 'reject', reason: action === 'job-approve' ? '' : '画面から却下' },
          });
        } else if (action === 'job-execute') {
          await api('work-jobs/' + id + '/execute', { method: 'POST', body: {}, signal });
        } else if (action === 'job-retry') {
          await api('work-jobs/' + id + '/retry', { method: 'POST', body: { version }, signal });
        }
        if (signal.aborted) return;
        await renderTicketDelivery(container, ticketId, options);
      } catch (error) {
        if (isAbort(error, signal)) return;
        errorBox(container, error);
      }
    };
  } catch (error) {
    if (isAbort(error, signal)) return;
    container.innerHTML = '<div class="delivery-error" role="alert"></div>';
    errorBox(container, error);
  }
}

const HTMLElementBase = typeof HTMLElement === 'undefined' ? class {} : HTMLElement;

class SurfNotificationPreferences extends HTMLElementBase {
  connectedCallback() { renderNotificationPreferences(this); }
}
class SurfDeliveryQueue extends HTMLElementBase {
  connectedCallback() {
    renderDeliveryQueue(this, { status: this.getAttribute('status') || 'all', ticketId: this.getAttribute('ticket-id') });
  }
}
class SurfTicketDelivery extends HTMLElementBase {
  static get observedAttributes() { return ['ticket-id']; }
  connectedCallback() { this.render(); }
  attributeChangedCallback() { if (this.isConnected) this.render(); }
  render() {
    const ticketId = this.getAttribute('ticket-id');
    if (ticketId) {
      renderTicketDelivery(this, ticketId);
      return;
    }
    renderControllers.get(this)?.abort();
    renderControllers.delete(this);
    this.replaceChildren();
  }
}

if (typeof customElements !== 'undefined') {
  if (!customElements.get('surf-notification-preferences')) {
    customElements.define('surf-notification-preferences', SurfNotificationPreferences);
  }
  if (!customElements.get('surf-delivery-queue')) {
    customElements.define('surf-delivery-queue', SurfDeliveryQueue);
  }
  if (!customElements.get('surf-ticket-delivery')) {
    customElements.define('surf-ticket-delivery', SurfTicketDelivery);
  }
}

export { SurfDeliveryQueue, SurfNotificationPreferences, SurfTicketDelivery };
