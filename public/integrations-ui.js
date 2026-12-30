// Stage 6 integration dashboard. This file is intentionally independent of
// the existing SPA modules so it can be lazy-loaded from the audit entry once
// the remaining router/import wiring is approved. It only talks to the local
// /api/v1/integrations endpoints and never constructs an external URL.

const e = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const stateLabel = {
  available: 'ローカル有効', disabled: 'ローカル無効',
  passed: '合格', failed: '不合格',
  succeeded: '成功', manual_required: '手動継続', retry: '再試行待ち',
  queued: '待機', running: '実行中', failed_delivery: '失敗',
  ticket_created: '起票', reply_created: '返信', rejected: '拒否',
  suggested: '記事を提示', deflected: '自己解決', decision_recorded: '判断',
  delivered: '配送済み', pending: '待機', processing: '処理中', failed: '失敗',
};

function badge(value) {
  const label = stateLabel[value] ?? value ?? '—';
  return `<span class="integration-badge state-${e(value)}">${e(label)}</span>`;
}

function date(value) {
  if (!value) return '—';
  try { return new Date(value).toLocaleString('ja-JP'); } catch { return e(value); }
}

export function localOnlyNotice() {
  return `<section class="card padded integration-local-note" role="note">
    <strong>localhost の模擬接続だけを使用しています</strong>
    <p>外部への送信・接続、認証鍵の作成、デプロイは行いません。実 OIDC / SCIM / メール / Slack / Teams / Okta / Entra / MDM / AI サービスは未検証です。</p>
  </section>`;
}

function summaryCards(data) {
  const summary = data?.summary ?? {};
  const deliveries = data?.deliveries?.counts ?? [];
  const failed = deliveries.filter((row) => row.status === 'failed').reduce((total, row) => total + Number(row.n ?? 0), 0);
  const cards = [
    ['手動継続', summary.openManual ?? 0, '未解決の障害・競合'],
    ['ジョブ', summary.pendingJobs ?? 0, '待機・再試行・手動'],
    ['受信', summary.rejectedInbound ?? 0, 'メール・チャットの直近の拒否'],
    ['配送失敗', failed, 'outbox の失敗'],
  ];
  return `<section class="integration-summary">${cards.map(([label, value, note]) =>
    `<div class="card padded"><span class="muted">${e(label)}</span><strong class="integration-number">${e(value)}</strong><small>${e(note)}</small></div>`).join('')}</section>`;
}

export function renderSourceCards(data) {
  const sources = Array.isArray(data?.sources) ? data.sources : [];
  if (!sources.length) return '<p class="muted">連携先が登録されていません。</p>';
  return `<section class="integration-sources">${sources.map((source) => {
    const test = source.lastTest;
    const status = source.status ?? 'disabled';
    return `<article class="card padded integration-source" data-source="${e(source.source)}">
      <header class="integration-source-head">
        <div><h3>${e(source.label ?? source.source)}</h3><small>${e(source.source)} · ${e(source.kind)}</small></div>
        ${badge(status)}
      </header>
      <p>${e(source.boundary ?? '')}</p>
      <dl class="integration-facts">
        <dt>モード</dt><dd>local_mock</dd>
        <dt>最終試験</dt><dd>${test ? `${badge(test.state)} <span class="muted">${e(date(test.finishedAt))}</span>` : '未実行'}</dd>
        <dt>契約</dt><dd>${(source.capabilities ?? []).map((item) => `<code>${e(item)}</code>`).join(' ')}</dd>
      </dl>
      ${test?.checks?.length ? `<ul class="integration-checks">${test.checks.map((check) =>
        `<li class="${check.ok ? 'ok' : 'fail'}">${check.ok ? '✓' : '✕'} ${e(check.name)}<small>${e(check.detail)}</small></li>`).join('')}</ul>` : ''}
      <div class="form-actions">
        <a class="button secondary" href="#integrations?source=${e(encodeURIComponent(source.source))}">詳細</a>
        <button type="button" class="button secondary" data-integration-action="run-test" data-source="${e(source.source)}">ローカル契約試験</button>
        <button type="button" class="button secondary" data-integration-action="toggle-connection" data-source="${e(source.source)}" data-next="${status === 'available' ? 'disabled' : 'available'}">${status === 'available' ? 'ローカル無効化' : 'ローカル有効化'}</button>
      </div>
    </article>`;
  }).join('')}</section>`;
}

export function renderManualQueue(data) {
  const rows = Array.isArray(data?.manual) ? data.manual : [];
  return `<section class="card padded"><header class="integration-section-head"><h2>手動継続</h2><span class="muted">障害・宛先・権限の確認待ち</span></header>
    ${rows.length ? `<div class="integration-list">${rows.map((row) => `<div class="integration-row">
      <div><strong>${e(row.reason)}</strong><small>${e(row.source)} · ${e(row.resource_type)} · ${e(row.resource_id)}</small></div>
      ${row.resource_type === 'job' ? `<button type="button" class="button secondary" data-integration-action="retry-job" data-id="${e(row.resource_id)}">再投入</button>` : ''}
    </div>`).join('')}</div>` : '<p class="muted">手動継続が必要な項目はありません。</p>'}
  </section>`;
}

const chatActionLabel = { create_ticket: '起票する', dismiss: '解決した', approve: '承認', return: '差し戻し' };

export function renderInbound(data) {
  const rows = Array.isArray(data?.inbound) ? data.inbound : [];
  const chat = data?.source === 'slack' || data?.source === 'teams';
  const title = chat ? '受信イベント' : '受信メール';
  return `<section class="card padded"><header class="integration-section-head"><h2>${title}</h2><span class="muted">${chat ? '署名検証・送信者認可・重複排除' : '送信者認可とスレッド照合'}</span></header>
    ${rows.length ? `<div class="integration-list">${rows.map((row) => `<div class="integration-row">
      <div><strong>${e(row.kind === 'action' ? `［${chatActionLabel[row.action] ?? row.action}］` : row.subject)}</strong><small>${e(row.sender)} · ${e(row.thread_key)} · ${e(row.reason || '認可済み')}</small></div>
      <div class="integration-row-state">${badge(row.status)}<small>${e(date(row.created_at))}</small></div>
    </div>`).join('')}</div>` : `<p class="muted">${title}はありません。</p>`}
  </section>`;
}

const chatDirection = { in: '利用者', bot: 'SURF の応答', out: 'SURF の通知' };

function chatTarget(target) {
  if (!target) return '<span>チケット・申請なし</span>';
  const hash = target.type === 'ticket' ? '#tickets?id=' : '#requests?id=';
  return `<a href="${e(hash + encodeURIComponent(target.id))}">${e(target.label)}</a>`;
}

/**
 * Each person's threads with the bot: their messages and button presses, the
 * bot's answers and the notices delivered into the thread. The buttons are
 * shown, not pressed: an event can only come from a signed mock sender.
 */
export function renderChatThreads(threads) {
  const rows = Array.isArray(threads) ? threads : [];
  return `<section class="card padded"><header class="integration-section-head"><h2>チャットのスレッド</h2><span class="muted">受信イベントと配送の記録から再構成</span></header>
    ${rows.length ? `<div class="chat-threads">${rows.map((thread) => `<article class="chat-thread">
      <header><strong>${e(thread.person)}</strong><small>${chatTarget(thread.target)} · ${e(thread.threadKey)}</small></header>
      <ol class="chat-entries">${(thread.entries ?? []).map((entry) => `<li class="chat-entry from-${e(entry.direction)}">
        <small class="chat-meta">${e(chatDirection[entry.direction] ?? entry.direction)} · ${e(date(entry.at))}${entry.status && entry.direction !== 'bot' ? ` · ${badge(entry.status)}` : ''}${entry.reason ? ` · ${e(entry.reason)}` : ''}</small>
        <p>${e(entry.text)}</p>
        ${entry.articles?.length ? `<ul class="chat-articles">${entry.articles.map((article) =>
          `<li><a href="${e(article.link)}">${e(article.title)}</a></li>`).join('')}</ul>` : ''}
        ${entry.actions?.length ? `<div class="chat-buttons">${entry.actions.map((action) =>
          `<span class="chat-button">${e(action.label)}</span>`).join('')}</div>` : ''}
      </li>`).join('')}</ol>
    </article>`).join('')}</div>` : '<p class="muted">スレッドはありません。</p>'}
  </section>`;
}

export function renderJobs(data) {
  const rows = Array.isArray(data?.jobs) ? data.jobs : [];
  return `<section class="card padded"><header class="integration-section-head"><h2>Okta / Entra / 端末同期ジョブ</h2>
      <button type="button" class="button secondary" data-integration-action="process-jobs">ローカル処理を実行</button></header>
    ${rows.length ? `<div class="integration-list">${rows.map((row) => `<div class="integration-row">
      <div><strong>${e(row.kind)}</strong><small>${e(row.source)} · ${e(row.operation_key)} · 試行 ${e(row.attempts)}/${e(row.max_attempts)}${row.last_error ? ` · ${e(row.last_error)}` : ''}</small></div>
      <div class="integration-row-state">${badge(row.state)}${['retry', 'failed', 'manual_required'].includes(row.state)
        ? `<button type="button" class="button secondary" data-integration-action="retry-job" data-id="${e(row.id)}">再投入</button>` : ''}</div>
    </div>`).join('')}</div>` : '<p class="muted">ジョブはありません。</p>'}
  </section>`;
}

export function renderDeliveries(data) {
  const rows = data?.deliveries?.recent ?? [];
  return `<section class="card padded"><header class="integration-section-head"><h2>チャット・メール配送</h2>
      <button type="button" class="button secondary" data-integration-action="process-delivery">outbox を処理</button></header>
    ${rows.length ? `<div class="integration-list">${rows.map((row) => `<div class="integration-row">
      <div><strong>${e(row.subject)}</strong><small>${e(row.channel)} → ${e(row.recipient_name)} &lt;${e(row.address)}&gt; · ${e(row.status)}${row.last_error ? ` · ${e(row.last_error)}` : ''}</small></div>
      <div class="integration-row-state">${badge(row.status)}${['failed', 'retry'].includes(row.status)
        ? `<button type="button" class="button secondary" data-integration-action="retry-delivery" data-id="${e(row.id)}">再送</button>` : ''}</div>
    </div>`).join('')}</div>` : '<p class="muted">配送履歴はありません。</p>'}
  </section>`;
}

export function renderSimulationPanel() {
  return `<section class="card padded"><header class="integration-section-head"><h2>模擬受信・同期・ジョブ投入</h2><span class="muted">すべて localhost 内で完結</span></header>
    <div class="integration-forms">
      <form class="form-stack" data-integration-form="email-inbound">
        <h3>受信メール</h3>
        <label>送信者<input name="from" type="email" required value="requester@example.test"></label>
        <label>件名<input name="subject" maxlength="200" required value="VPN 接続の確認"></label>
        <label>本文<textarea name="text" rows="3" maxlength="8000" required>ローカル模擬メールです。</textarea></label>
        <div class="form-actions"><button class="button secondary">受信を模擬</button></div>
      </form>
      <form class="form-stack" data-integration-form="scim-sync">
        <h3>SCIM 同期</h3>
        <label>連携先<select name="source"><option value="scim-okta">Okta</option><option value="scim-entra">Entra</option></select></label>
        <label>利用者 JSON<textarea name="users" rows="5">[{"externalId":"ui-user-1","userName":"ui.user@example.test","displayName":"UI 利用者","active":true,"department":"UI検証部"}]</textarea></label>
        <div class="form-actions"><button class="button secondary">同期を模擬</button></div>
      </form>
      <form class="form-stack" data-integration-form="job-create">
        <h3>ワークフォース / 端末ジョブ</h3>
        <label>連携先<select name="source"><option value="okta">Okta</option><option value="entra">Entra</option><option value="asset-sync">端末同期</option></select></label>
        <label>種別<select name="kind"><option value="asset.sync">asset.sync</option><option value="device.sync">device.sync</option><option value="user.provision">user.provision</option><option value="user.deactivate">user.deactivate</option><option value="group.assign">group.assign</option></select></label>
        <label>入力 JSON<textarea name="payload" rows="4">{"externalId":"ui-asset-1","assetTag":"UI-ASSET-1","name":"UI 端末","category":"device","status":"in_stock","groupId":"helpdesk"}</textarea></label>
        <div class="form-actions"><button class="button secondary">ジョブを投入</button></div>
      </form>
    </div>
  </section>`;
}

export function renderAiPanel(ai) {
  const enabled = Boolean(ai?.enabled);
  return `<section class="card padded" data-integration-panel="ai">
    <header class="integration-section-head"><h2>AI検索・回答（任意）</h2>${badge(enabled ? 'available' : 'disabled')}</header>
    <p>利用者本人の既存KB閲覧権限で取得前に絞り込み、公開版だけを引用します。生成AIサービスには接続していません。</p>
    <div class="form-actions"><button type="button" class="button secondary" data-integration-action="ai-toggle" data-next="${enabled ? 'false' : 'true'}">${enabled ? 'オプトアウト' : 'オプトイン'}</button></div>
    <form class="form-stack" data-integration-form="ai-search">
      <label>検索語<input name="query" maxlength="200" required ${enabled ? '' : 'disabled'}></label>
      <div class="form-actions"><button class="button primary" ${enabled ? '' : 'disabled'}>認可済みKBを検索</button></div>
    </form>
    <div data-ai-result aria-live="polite" data-no-i18n></div>
  </section>`;
}

export function renderAiAnswer(result) {
  const citations = Array.isArray(result?.citations) ? result.citations : [];
  if (!citations.length) return `<p class="muted">${e(result?.note ?? '一致する公開版の記事はありません。')}</p>`;
  return `<div class="integration-answer"><p>${e(result.answer ?? '')}</p>
    <ol>${citations.map((citation) => `<li><a href="${e(citation.link)}">${e(citation.title)}</a>
      <small>第${e(citation.version)}版 · ${e(citation.visibility)} · 公開版</small></li>`).join('')}</ol>
    <p class="muted">${e(result.note ?? '実AIサービスは未検証です。')}</p></div>`;
}

export function renderIntegrations(data, ai = null) {
  return `<div class="page-heading"><div><h1>監査・連携</h1><p>接続先ごとのローカル契約試験、受信・配送・同期・手動継続を確認します。</p></div></div>
    ${localOnlyNotice()}
    ${summaryCards(data)}
    <section class="card padded"><header class="integration-section-head"><h2>全連携先のローカル契約試験</h2>
      <button type="button" class="button secondary" data-integration-action="run-tests">すべて試験</button></header>
      <p class="muted">結果は local_mock_contract として保存され、実外部サービスの検証済み状態にはなりません。</p>
    </section>
    ${renderSourceCards(data)}
    ${renderManualQueue(data)}
    ${renderInbound(data)}
    ${renderJobs(data)}
    ${renderDeliveries(data)}
    ${renderSimulationPanel()}
    ${renderAiPanel(ai)}`;
}

function operationId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'ui-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

async function refresh(api, root) {
  const [data, ai] = await Promise.all([
    api('integrations'),
    api('integrations/ai/preferences').catch(() => null),
  ]);
  root.innerHTML = renderIntegrations(data, ai);
}

export function bindIntegrationActions(root, { api, notify = () => {}, refresh: refreshView } = {}) {
  if (!root || typeof api !== 'function') throw new Error('api callback is required');
  const reload = async () => {
    if (typeof refreshView === 'function') await refreshView();
    else await refresh(api, root);
  };
  const run = async (action, { skipRefresh = false } = {}) => {
    try {
      await action();
      if (!skipRefresh) await reload();
      notify('ローカル連携の状態を更新しました。');
    } catch (error) {
      notify(error?.message ?? '処理を完了できませんでした。時間をおいてお試しください。');
    }
  };
  const click = (event) => {
    const button = event.target.closest('[data-integration-action]');
    if (!button) return;
    event.preventDefault();
    const action = button.dataset.integrationAction;
    if (action === 'run-tests') {
      run(() => api('integrations/tests', { method: 'POST', payload: {}, operation: operationId() }));
    } else if (action === 'run-test') {
      run(() => api('integrations/tests/' + encodeURIComponent(button.dataset.source), {
        method: 'POST', payload: {}, operation: operationId(),
      }));
    } else if (action === 'toggle-connection') {
      run(() => api('integrations/connections/' + encodeURIComponent(button.dataset.source), {
        method: 'PATCH', payload: { status: button.dataset.next }, operation: operationId(),
      }));
    } else if (action === 'process-jobs') {
      run(() => api('integrations/jobs/process', { method: 'POST', payload: { limit: 50 }, operation: operationId() }));
    } else if (action === 'retry-job') {
      run(() => api('integrations/jobs/' + encodeURIComponent(button.dataset.id) + '/retry', {
        method: 'POST', payload: {}, operation: operationId(),
      }));
    } else if (action === 'process-delivery') {
      run(() => api('integrations/deliveries/process', {
        method: 'POST', payload: { limit: 100, maxAttempts: 3 }, operation: operationId(),
      }));
    } else if (action === 'retry-delivery') {
      run(() => api('integrations/deliveries/' + encodeURIComponent(button.dataset.id) + '/retry', {
        method: 'POST', payload: {}, operation: operationId(),
      }));
    } else if (action === 'ai-toggle') {
      run(() => api('integrations/ai/preferences', {
        method: 'PATCH', payload: { enabled: button.dataset.next === 'true' }, operation: operationId(),
      }));
    }
  };
  const submit = (event) => {
    const form = event.target.closest('[data-integration-form]');
    if (!form) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form).entries());
    if (form.dataset.integrationForm === 'ai-search') {
      run(async () => {
        const result = await api('integrations/ai/search', {
          method: 'POST', payload: { query: values.query }, operation: operationId(),
        });
        const slot = root.querySelector('[data-ai-result]');
        if (slot) slot.innerHTML = renderAiAnswer(result);
      }, { skipRefresh: true });
    } else if (form.dataset.integrationForm === 'email-inbound') {
      run(() => api('integrations/email/inbound', {
        method: 'POST', operation: operationId(),
        payload: {
          from: values.from, subject: values.subject, text: values.text,
          messageId: 'ui-' + Date.now() + '@example.test',
        },
      }));
    } else if (form.dataset.integrationForm === 'scim-sync') {
      run(() => api('integrations/scim/' + encodeURIComponent(values.source) + '/sync', {
        method: 'POST', operation: operationId(),
        payload: { users: JSON.parse(values.users) },
      }));
    } else if (form.dataset.integrationForm === 'job-create') {
      run(() => api('integrations/' + encodeURIComponent(values.source) + '/jobs', {
        method: 'POST', operation: operationId(),
        payload: {
          operationKey: 'ui-' + Date.now(),
          kind: values.kind,
          payload: JSON.parse(values.payload),
          maxAttempts: 3,
        },
      }));
    }
  };
  root.addEventListener('click', click);
  root.addEventListener('submit', submit);
  return () => {
    root.removeEventListener('click', click);
    root.removeEventListener('submit', submit);
  };
}
