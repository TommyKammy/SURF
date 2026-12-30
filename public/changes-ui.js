/**
 * Stage 5 change management UI.
 *
 * Dependency-free ES module. The shared shell can either mount the whole
 * controller:
 *   import { mountChanges } from './changes-ui.js';
 *   const changes = mountChanges(container, { user });
 *
 * or compose the exported render helpers into the existing list/detail panes.
 * The module never touches the DOM on import and only calls /api/v1 routes.
 * No external connection, font, script or dependency is used.
 */

const STATUS = {
  draft: '計画中', review: '承認待ち', approved: '承認済み', rejected: '却下',
  scheduled: '日程確定', in_progress: '実施中', completed: '成功',
  failed: '失敗', rolled_back: '切戻し済み', reviewed: 'レビュー完了', cancelled: '取消',
};
const RISK = { low: '低', medium: '中', high: '高' };
const OUTCOME = { completed: '成功', failed: '失敗', rolled_back: '切戻し' };
const BACKOUT = { completed: '完了', failed: '失敗', partial: '一部完了' };
const REVIEW = { accepted: '承認', follow_up: '要フォロー' };
const ACTION = {
  submit: '承認を依頼', decision: '判断を記録', schedule: '日程を確定', start: '実施を開始',
  result: '実施結果を保存', backout: '切戻しを記録', review: '事後レビューを保存',
  cancel: '計画を取消', edit: '計画を編集', create: '計画を作成',
};


function hiddenAsset(asset) {
  const value = asset?.canOpen ?? asset?.can_open;
  return value === false || value === 0;
}

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const dateTime = (value) => {
  if (!value) return '未定';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? esc(value)
    : parsed.toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
};

const localInput = (value) => {
  if (!value) return '';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  const pad = (number) => String(number).padStart(2, '0');
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`
    + `T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
};

const option = (value, label, selected) => `<option value="${esc(value)}"${
  String(selected ?? '') === String(value) ? ' selected' : ''}>${esc(label)}</option>`;
const options = (entries, selected) => entries.map((entry) => option(
  entry.id ?? entry.value, entry.name ?? entry.label, selected,
)).join('');

function badge(status) {
  return `<span class="badge ${esc(status)}"><i></i>${esc(STATUS[status] ?? status)}</span>`;
}

function riskBadge(risk) {
  return `<span class="change-risk" data-risk="${esc(risk)}">リスク ${esc(RISK[risk] ?? risk)}</span>`;
}

function errorLine(state) {
  return state?.error ? `<div class="form-error" role="alert">${esc(state.error)}</div>` : '';
}

function noticeLine(state) {
  return state?.message ? `<div class="impact-box" role="status">${esc(state.message)}</div>` : '';
}

function section(title, content) {
  return `<section class="change-section"><h3>${esc(title)}</h3>${content}</section>`;
}

function hidden(name, value) {
  return `<input type="hidden" name="${esc(name)}" value="${esc(value ?? '')}">`;
}

function field(label, name, value = '', type = 'text', extra = '') {
  return `<label>${esc(label)}<input type="${esc(type)}" name="${esc(name)}"
    value="${esc(value)}" ${extra}></label>`;
}

function textarea(label, name, value = '', required = true, rows = 3) {
  return `<label>${esc(label)}<textarea name="${esc(name)}" rows="${rows}"${
    required ? ' required' : ''}>${esc(value)}</textarea></label>`;
}

function select(label, name, entries, selected) {
  return `<label>${esc(label)}<select name="${esc(name)}" data-no-i18n${
    entries.length ? '' : ' disabled'}>${options(entries, selected)}</select></label>`;
}

export function changeStatusLabel(status) {
  return STATUS[status] ?? status;
}

export function changeRiskLabel(risk) {
  return RISK[risk] ?? risk;
}

export function changeOutcomeLabel(outcome) {
  return OUTCOME[outcome] ?? outcome;
}

export function changeActionLabel(action) {
  return ACTION[action] ?? action;
}

export function createChangesApi(fetchImpl = globalThis.fetch) {
  return async function api(path, { method = 'GET', payload, operation } = {}) {
    const headers = { accept: 'application/json' };
    if (payload !== undefined) headers['content-type'] = 'application/json';
    if (method !== 'GET') headers['idempotency-key'] = operation ?? crypto.randomUUID();
    const response = await fetchImpl('/api/v1/' + path, {
      method,
      headers,
      cache: 'no-store',
      credentials: 'same-origin',
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok) {
      const error = new Error(data?.message ?? '処理を完了できませんでした。時間をおいてお試しください。');
      error.status = response.status;
      error.code = data?.code;
      throw error;
    }
    return data;
  };
}

function filterValue(params, key) {
  return params?.get?.(key) ?? '';
}

// The one heading of the change pages. The route puts the list/inbox tabs
// under it, so switching tabs keeps the title, as on the other pages.
export function changesHeading(user) {
  return `<header class="change-heading"><div><h1>変更管理</h1>
      <p>計画・独立承認・実施・切戻し・事後レビューを同じ番号で追跡します。</p></div>
      ${user?.role === 'requester' ? '' : '<button type="button" class="primary" data-action="change-create">＋ 変更計画を作成</button>'}
    </header>`;
}

export function changesPage(params, data, user, { heading = true } = {}) {
  const changes = data?.changes ?? [];
  const selectedId = data?.selectedId ?? '';
  const filters = `<form class="change-filters" data-change-filters>
    <label>計画名・番号<input type="search" name="q" value="${esc(filterValue(params, 'q'))}" maxlength="80"></label>
    <label>状態<select name="state">${option('', 'すべて', filterValue(params, 'state'))}${
      Object.entries(STATUS).map(([value, label]) => option(value, label, filterValue(params, 'state'))).join('')
    }</select></label>
    <label>実施担当者<input name="ownerId" value="${esc(filterValue(params, 'ownerId'))}" maxlength="80"></label>
    <button type="submit">絞り込む</button>
    <a href="#changes">解除</a>
  </form>`;
  const rows = changes.map((change) => {
    const assets = (change.assets ?? [])
      .filter((asset) => !hiddenAsset(asset))
      .map((asset) => asset.assetTag).filter(Boolean).join(' / ') || '—';
    return `<button type="button" class="row change-row${change.id === selectedId ? ' active' : ''}"
      data-open="${esc(change.id)}" data-change-open="${esc(change.id)}" data-row-id="${esc(change.id)}"
      aria-controls="item-detail" aria-expanded="${change.id === selectedId}">
      <span class="change-number mono">${esc(change.number)}</span>
      <span class="change-info"><strong>${esc(change.title)}</strong>
        <small>${esc(change.owner?.name ?? '')} · ${esc(assets)}</small></span>
      ${badge(change.state)}
      <span class="change-window">${esc(dateTime(change.plannedStart))}</span>
    </button>`;
  }).join('') || '<p class="empty">条件に合う変更はありません。</p>';
  return `<section class="change-page" data-changes-page>
    ${heading ? changesHeading(user) : ''}
    ${filters}
    <div class="change-toolbar"><h2 role="status">変更 · 全${Number(data?.total ?? changes.length)}件</h2>
      <span>${data?.truncated ? '先頭100件を表示' : ''}</span></div>
    <div class="change-list">${rows}</div>
  </section>`;
}

export function changeInboxPage(data, user, { heading = true } = {}) {
  if (user?.role === 'requester') {
    return '<section class="change-page"><p class="empty">変更管理は担当者向けの画面です。</p></section>';
  }
  const selectedId = data?.selectedId ?? '';
  const group = (title, items, empty) => section(title, items.length
    ? `<div class="change-list">${items.map((item) => `<button type="button" class="row change-row${item.id === selectedId ? ' active' : ''}"
        data-open="${esc(item.id)}" data-change-open="${esc(item.id)}" data-row-id="${esc(item.id)}"
        aria-controls="item-detail" aria-expanded="${item.id === selectedId}"><span class="change-number mono">${esc(item.number)}</span>
        <span class="change-info"><strong>${esc(item.title)}</strong>
          <small>${esc(item.owner?.name ?? '')} · ${esc(item.ticket?.number ?? '')}</small></span>
        ${badge(item.state)}<span class="change-window">${esc(dateTime(item.plannedStart))}</span>
        </button>`).join('')}</div>`
    : `<p class="empty">${esc(empty)}</p>`);
  const owner = `${esc(data?.assignee?.name ?? user?.name ?? '')} さんの担当分です。既読にしても未判断の作業は残ります。`;
  return `<section class="change-page" data-change-inbox>
    ${heading ? `<header class="change-heading"><div><h1>変更予定・作業受信箱</h1>
      <p>${owner}</p></div></header>` : `<p class="change-note">${owner}</p>`}
    <div class="change-metrics">
      <div><strong>${Number(data?.counts?.pending ?? 0)}</strong><span>承認待ち</span></div>
      <div><strong>${Number(data?.counts?.schedule ?? 0)}</strong><span>変更予定</span></div>
      <div><strong>${Number(data?.counts?.review ?? 0)}</strong><span>事後レビュー</span></div>
      <div><strong>${Number(data?.counts?.drafts ?? 0)}</strong><span>計画中・要修正</span></div>
    </div>
    ${group('判断待ち', data?.pending ?? [], '判断待ちの変更はありません。')}
    ${group('変更予定', data?.schedule ?? [], '予定された変更はありません。')}
    ${group('事後レビュー待ち', data?.reviewQueue ?? [], 'レビュー待ちはありません。')}
    ${group('計画中・差し戻し', data?.drafts ?? [], '計画中・差し戻しの変更はありません。')}
  </section>`;
}

export function changeForm(change = {}, options = {}, creating = true) {
  const snapshot = change.snapshot ?? {};
  const planValue = (key, fallback = '') => change[key] ?? snapshot[key] ?? fallback;
  const plannedStart = planValue('plannedStart');
  const plannedEnd = planValue('plannedEnd');
  const assets = [...(options.assets ?? [])];
  const tickets = [...(options.tickets ?? [])];
  const users = [...(options.owners ?? options.users ?? [])];
  for (const asset of change.assets ?? []) {
    if (hiddenAsset(asset)) continue;
    if (asset.assetTag && !assets.some((entry) => entry.id === asset.id)) assets.push(asset);
  }
  if (change.ticket?.title && !tickets.some((entry) => entry.id === change.ticket.id)) {
    tickets.push(change.ticket);
  }
  for (const person of [change.owner, change.approver, change.reviewer]) {
    if (person && !users.some((entry) => entry.id === person.id)) users.push(person);
  }
  const selectedAssets = new Set((change.assets ?? []).map((asset) => asset.id));
  return `<form class="change-form form-stack" data-change-form="${creating ? 'create' : 'edit'}"
    ${creating ? '' : `data-id="${esc(change.id)}" data-version="${esc(change.version)}"`}>
    ${creating ? '' : hidden('version', change.version)}
    ${field('計画名', 'title', planValue('title'), 'text', 'required maxlength="160"')}
    ${textarea('目的', 'purpose', planValue('purpose'))}
    ${textarea('影響', 'impact', planValue('impact'))}
    <label>リスク<select name="risk">${Object.entries(RISK).map(([value, label]) =>
      option(value, label, planValue('risk', 'low'))).join('')}</select></label>
    ${textarea('実施計画', 'implementationPlan', planValue('implementationPlan'))}
    ${textarea('テスト計画', 'testPlan', planValue('testPlan'))}
    ${textarea('切戻し計画', 'backoutPlan', planValue('backoutPlan'))}
    <div class="change-dates">
      ${field('実施予定の開始', 'plannedStart', localInput(plannedStart), 'datetime-local', 'required')}
      ${field('実施予定の終了', 'plannedEnd', localInput(plannedEnd), 'datetime-local', 'required')}
      ${creating ? '' : hidden('plannedStartOriginal', plannedStart)}
      ${creating ? '' : hidden('plannedEndOriginal', plannedEnd)}
    </div>
    ${select('起点チケット', 'ticketId', tickets.map((ticket) => ({
      id: ticket.id, name: `${ticket.kind === 'request' ? 'REQ' : 'INC'}-${String(ticket.number).padStart(4, '0')} ${ticket.title}`,
    })), change.ticket?.id)}
    <fieldset class="change-targets"><legend>対象資産</legend>
      ${assets.length ? assets.map((asset) => `<label class="check"><input type="checkbox" name="assetIds"
        value="${esc(asset.id)}"${selectedAssets.has(asset.id) ? ' checked' : ''}>
        <span data-no-i18n>${esc(asset.assetTag)} · ${esc(asset.name)}</span>${
          asset.can_manage === 0 ? '（閲覧のみ）' : ''}</label>`).join('')
        : '<p class="empty">管理できる資産がありません。</p>'}
    </fieldset>
    <div class="change-people">
      ${select('実施担当者', 'ownerId', users, change.owner?.id)}
      ${select('指名承認者', 'approverId', users, change.approver?.id)}
      ${select('事後レビュー担当者', 'reviewerId', users, change.reviewer?.id)}
    </div>
    ${field('変更理由（任意）', 'reason', '', 'text', 'maxlength="500"')}
    <div class="tools"><button class="primary" type="submit">${creating ? '計画を作成' : '計画を更新して再承認'}</button>
      <button type="button" data-action="change-cancel-edit">閉じる</button></div>
  </form>`;
}

function approvalHistory(approvals = []) {
  if (!approvals.length) return '<p class="empty">承認履歴はありません。</p>';
  return `<ol class="approval-history">${approvals.map((approval) => `<li>
    <small>${esc(dateTime(approval.created_at))} · 指名 ${esc(approval.approver_name ?? approval.approver_id)}</small>
    <span>${approval.decision
      ? `${esc(approval.decision.decision === 'approve' ? '承認' : '却下')} · ${esc(approval.decision.reason || '')}`
      : '未判断'} · 期限 ${esc(dateTime(approval.expires_at))}</span>
    ${approval.decision?.eventId ? `<button type="button" class="linkbtn"
      data-change-audit-event="${esc(approval.decision.eventId)}">監査 ${esc(approval.decision.eventId.slice(0, 8))}</button>` : ''}
    ${approval.isCurrent ? '<span class="tag">現在の承認依頼</span>' : ''}
  </li>`).join('')}</ol>`;
}

export function auditTrail(events = []) {
  if (!events.length) return '<p class="empty">監査履歴はありません。</p>';
  return `<ol class="change-audit">${events.map((event) => `<li>
    <button type="button" class="linkbtn" data-change-audit-event="${esc(event.event_id)}">
      ${esc(event.event_id.slice(0, 8))}</button>
    <span class="mono">${esc(event.action)}</span>
    <span>${esc(event.actor)} · ${esc(dateTime(event.occurred_at))}</span>
  </li>`).join('')}</ol>`;
}

export function conflictList(conflicts = []) {
  if (!conflicts.length) return '<p class="empty">同じ資産・期間の競合はありません。</p>';
  return `<ul class="change-conflicts">${conflicts.map((conflict) => `<li>
    <strong>${esc(conflict.number)}</strong> ${esc(conflict.title)}
    <span>${esc(dateTime(conflict.plannedStart))} 〜 ${esc(dateTime(conflict.plannedEnd))} · ${esc(conflict.owner)}</span>
  </li>`).join('')}</ul>`;
}

function decisionForm(change) {
  const approval = (change.approvals ?? []).find((entry) => entry.canDecide);
  if (!approval) return '';
  return `<form class="fields" data-change-form="decision" data-id="${esc(change.id)}"
    data-approval="${esc(approval.id)}" data-hash="${esc(change.snapshotHash)}">
    ${hidden('version', change.version)}${hidden('approvalId', approval.id)}${hidden('snapshotHash', change.snapshotHash)}
    <label>判断<select name="decision">${option('approve', '承認', '')}${option('reject', '却下', '')}</select></label>
    ${textarea('理由（却下は必須）', 'reason', '', false, 2)}
    <div class="tools"><button class="primary" type="submit">判断を記録</button></div>
  </form>`;
}

function editButton(change) {
  return change.availableActions?.includes('edit')
    ? `<button type="button" data-change-edit="${esc(change.id)}">${esc(ACTION.edit)}</button>` : '';
}

function formsFor(change) {
  const actions = change.availableActions ?? [];
  const forms = [];
  if (actions.includes('submit')) {
    forms.push(`<form class="fields" data-change-form="submit" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}<div class="tools">
      <button class="primary" type="submit">承認を依頼</button></div></form>`);
  }
  forms.push(decisionForm(change));
  if (actions.includes('schedule')) {
    const conflicts = change.readiness?.conflicts ?? [];
    forms.push(`<form class="fields" data-change-form="schedule" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}${hidden('approvalId', change.currentApprovalId ?? '')}
      ${hidden('snapshotHash', change.snapshotHash ?? '')}
      ${conflicts.map((conflict) => hidden('conflictIds', conflict.id)).join('')}
      ${conflicts.length ? '<p class="warning">競合する変更を確認してから日程を確定してください。</p>' : ''}
      <div class="tools"><button class="primary" type="submit">日程を確定</button></div></form>`);
  }
  if (actions.includes('start')) {
    forms.push(`<form class="fields" data-change-form="start" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}${hidden('approvalId', change.currentApprovalId ?? '')}
      ${hidden('snapshotHash', change.snapshotHash ?? '')}
      <div class="tools"><button class="primary" type="submit">実施を開始</button></div></form>`);
  }
  if (actions.includes('result')) {
    forms.push(`<form class="fields" data-change-form="result" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}${hidden('approvalId', change.currentApprovalId ?? '')}
      ${hidden('snapshotHash', change.snapshotHash ?? '')}
      <label>実施結果<select name="outcome">${option('completed', '成功', '')}${option('failed', '失敗', '')}${option('rolled_back', '切戻し', '')}</select></label>
      ${textarea('結果の要約', 'summary')}
      ${textarea('テスト結果', 'testResults')}
      ${textarea('切戻しの結果（切戻し時は必須）', 'backoutSummary', '', false, 2)}
      ${field('外部変更件数', 'externalChanges', '0', 'number', 'min="0" max="10000"')}
      <div class="tools"><button class="primary" type="submit">実施結果を保存</button></div></form>`);
  }
  if (actions.includes('backout')) {
    forms.push(`<form class="fields" data-change-form="backout" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}
      <label>切戻し結果<select name="status">${option('completed', '完了', '')}${option('failed', '失敗', '')}${option('partial', '一部完了', '')}</select></label>
      ${textarea('切戻しの内容', 'summary')}
      <div class="tools"><button class="primary" type="submit">切戻しを記録</button></div></form>`);
  }
  if (actions.includes('review')) {
    forms.push(`<form class="fields" data-change-form="review" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}
      <label>レビュー判断<select name="decision">${option('accepted', '承認', '')}${option('follow_up', '要フォロー', '')}</select></label>
      ${textarea('原因', 'rootCause')}
      ${textarea('教訓', 'lessons')}
      ${textarea('再発防止', 'prevention')}
      <div class="tools"><button class="primary" type="submit">事後レビューを保存</button></div></form>`);
  }
  if (actions.includes('cancel')) {
    forms.push(`<form class="fields" data-change-form="cancel" data-id="${esc(change.id)}">
      ${hidden('version', change.version)}${field('取消理由（任意）', 'reason', '', 'text', 'maxlength="500"')}
      <div class="tools"><button type="submit">計画を取消</button></div></form>`);
  }
  return forms.join('');
}

export function changePanel(change, context = {}, user = {}) {
  if (!change) return '<p class="empty">変更を選択してください。</p>';
  const renderImpacts = context.impactsPanel ?? context.renderImpacts;
  const impactsMarkup = typeof renderImpacts === 'function'
    ? renderImpacts(context.impacts ?? {})
    : '';
  const assets = (change.assets ?? [])
    .filter((asset) => !hiddenAsset(asset))
    .map((asset) => `<a href="#assets?id=${encodeURIComponent(asset.id)}">${esc(asset.assetTag)} · ${esc(asset.name)}</a>`)
    .filter(Boolean).join(' / ') || '—';
  const ticketLabel = `${change.ticket?.kind === 'request' ? 'REQ' : 'INC'}-${
    String(change.ticket?.number ?? '').padStart(4, '0')}`;
  const ticket = change.ticket?.canOpen
    ? `<a href="#ticket/${encodeURIComponent(change.ticket.id)}">${esc(ticketLabel)} ${esc(change.ticket.title)}</a>`
    : `${esc(ticketLabel)} ${esc(change.ticket?.title ?? '')}`;
  return `<article class="change-detail" data-change-detail="${esc(change.id)}" aria-label="変更詳細">
    <header class="detail-heading"><div><small class="mono">${esc(change.number)}</small>
      <h2>${esc(change.title)}</h2><p>${badge(change.state)} ${riskBadge(change.risk)}</p></div>
      <button type="button" class="back" data-action="change-close" aria-label="詳細を閉じる">×</button></header>
    ${errorLine(context)}
    ${(change.readiness?.issues ?? []).length ? `<div class="impact-box" role="alert">
      ${change.readiness.issues.map((issue) => `<p>${esc(issue.message)}</p>`).join('')}</div>` : ''}
    ${section('計画', `<dl class="props">
      <dt>版</dt><dd class="change-version">計画 v${Number(change.version ?? 1)} · 内容リビジョン ${Number(change.revision ?? 1)}</dd>
      <dt>作成者</dt><dd>${esc(change.createdBy?.name ?? '')}</dd>
      <dt>目的</dt><dd>${esc(change.purpose ?? change.snapshot?.purpose ?? '')}</dd>
      <dt>影響</dt><dd>${esc(change.impact ?? change.snapshot?.impact ?? '')}</dd>
      <dt>実施計画</dt><dd>${esc(change.implementationPlan ?? change.snapshot?.implementationPlan ?? '')}</dd>
      <dt>テスト計画</dt><dd>${esc(change.testPlan ?? change.snapshot?.testPlan ?? '')}</dd>
      <dt>切戻し計画</dt><dd>${esc(change.backoutPlan ?? change.snapshot?.backoutPlan ?? '')}</dd>
      <dt>実施予定</dt><dd>${esc(dateTime(change.plannedStart))} 〜 ${esc(dateTime(change.plannedEnd))}</dd>
      <dt>実施担当</dt><dd>${esc(change.owner?.name ?? '')}</dd>
      <dt>指名承認者</dt><dd>${esc(change.approver?.name ?? '')}</dd>
      <dt>事後レビュー担当</dt><dd>${esc(change.reviewer?.name ?? '')}</dd>
      ${change.cancelReason ? `<dt>取消理由</dt><dd class="body-text">${esc(change.cancelReason)}</dd>` : ''}
      <dt>対象資産</dt><dd>${assets}</dd>
      <dt>起点チケット</dt><dd>${ticket}</dd>
    </dl>`)}
    ${impactsMarkup}
    ${section('承認履歴', approvalHistory(change.approvals))}
    ${section('競合', conflictList(change.readiness?.conflicts))}
    ${change.result ? section('実施結果', `<dl class="props">
      <dt>結果</dt><dd>${esc(OUTCOME[change.result.outcome] ?? change.result.outcome)}</dd>
      <dt>要約</dt><dd>${esc(change.result.summary)}</dd>
      <dt>テスト</dt><dd>${esc(change.result.test_results)}</dd>
      <dt>切戻し</dt><dd>${change.result.backoutPerformed ? 'あり' : 'なし'} ${esc(change.result.backout_summary)}</dd>
      <dt>外部変更</dt><dd>${Number(change.result.external_changes)}件</dd>
      <dt>実施者</dt><dd>${esc(change.result.actor_name)}</dd>
      <dt>監査</dt><dd><button type="button" class="linkbtn" data-change-audit-event="${esc(change.result.event_id)}">${esc(change.result.event_id.slice(0, 8))}</button></dd>
    </dl>`) : ''}
    ${(change.backouts ?? []).length ? section('切戻し記録', `<ul>${change.backouts.map((backout) => `<li>
      ${esc(BACKOUT[backout.status] ?? backout.status)} · ${esc(backout.summary)} · ${esc(backout.actor_name)}
      <button type="button" class="linkbtn" data-change-audit-event="${esc(backout.event_id)}">監査</button></li>`).join('')}</ul>`) : ''}
    ${change.review ? section('事後レビュー', `<dl class="props">
      <dt>判断</dt><dd>${esc(REVIEW[change.review.decision] ?? change.review.decision)}</dd>
      <dt>原因</dt><dd>${esc(change.review.root_cause)}</dd>
      <dt>教訓</dt><dd>${esc(change.review.lessons)}</dd>
      <dt>再発防止</dt><dd>${esc(change.review.prevention)}</dd>
      <dt>レビュー担当</dt><dd>${esc(change.review.reviewer_name)}</dd>
      <dt>監査</dt><dd><button type="button" class="linkbtn" data-change-audit-event="${esc(change.review.event_id)}">${esc(change.review.event_id.slice(0, 8))}</button></dd>
    </dl>`) : ''}
    ${section('操作', `<div class="tools">${editButton(change)}</div>${formsFor(change)}`)}
    ${section('変更の版', (change.revisions ?? []).length ? `<ol class="change-revisions">${
      change.revisions.map((revision) => `<li>v${Number(revision.revision)} · ${esc(revision.reason)} ·
        ${esc(revision.actor_name)} · ${esc(dateTime(revision.created_at))}
        <button type="button" class="linkbtn" data-change-audit-event="${esc(revision.event_id)}">監査</button></li>`).join('')
    }</ol>` : '<p class="empty">版はありません。</p>')}
    ${section('監査との相互参照', auditTrail(change.audit))}
  </article>`;
}

/**
 * Pure form handler used by mountChanges. Returns the exact public API request
 * for a form type so the shell can reuse the same contract without copying
 * validation or endpoint knowledge.
 */
export function changeRequest(type, values = {}, meta = {}) {
  const id = meta.id ?? values.id ?? '';
  const version = Number(values.version ?? meta.version ?? 0);
  const iso = (value, original) => {
    if (!value) return value;
    if (original && value === localInput(original)) return original;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  };
  const plan = () => ({
    title: values.title,
    purpose: values.purpose,
    impact: values.impact,
    risk: values.risk,
    implementationPlan: values.implementationPlan,
    testPlan: values.testPlan,
    backoutPlan: values.backoutPlan,
    plannedStart: iso(values.plannedStart,
      values.plannedStartOriginal ?? meta.plannedStartOriginal),
    plannedEnd: iso(values.plannedEnd,
      values.plannedEndOriginal ?? meta.plannedEndOriginal),
    ticketId: values.ticketId,
    assetIds: Array.isArray(values.assetIds) ? values.assetIds
      : values.assetIds ? [values.assetIds] : [],
    ownerId: values.ownerId,
    approverId: values.approverId,
    reviewerId: values.reviewerId,
    ...(values.reason ? { reason: values.reason } : {}),
  });
  switch (type) {
    case 'create':
      return { path: 'changes', method: 'POST', payload: plan() };
    case 'edit':
      return { path: `changes/${encodeURIComponent(id)}`, method: 'PATCH',
        payload: { ...plan(), version } };
    case 'submit':
      return { path: `changes/${encodeURIComponent(id)}/submit`, method: 'POST',
        payload: { version } };
    case 'decision':
      return { path: `changes/${encodeURIComponent(id)}/decision`, method: 'POST',
        payload: {
          version,
          decision: values.decision,
          reason: values.reason ?? '',
          approvalId: values.approvalId ?? meta.approvalId,
          snapshotHash: values.snapshotHash ?? meta.snapshotHash,
        } };
    case 'schedule':
      return { path: `changes/${encodeURIComponent(id)}/schedule`, method: 'POST',
        payload: {
          version,
          approvalId: values.approvalId ?? meta.approvalId,
          snapshotHash: values.snapshotHash ?? meta.snapshotHash,
          conflictIds: Array.isArray(values.conflictIds) ? values.conflictIds
            : values.conflictIds ? [values.conflictIds] : [],
        } };
    case 'start':
      return { path: `changes/${encodeURIComponent(id)}/start`, method: 'POST',
        payload: {
          version,
          approvalId: values.approvalId ?? meta.approvalId,
          snapshotHash: values.snapshotHash ?? meta.snapshotHash,
        } };
    case 'result':
      return { path: `changes/${encodeURIComponent(id)}/result`, method: 'POST',
        payload: {
          version,
          approvalId: values.approvalId ?? meta.approvalId,
          snapshotHash: values.snapshotHash ?? meta.snapshotHash,
          outcome: values.outcome,
          summary: values.summary,
          testResults: values.testResults,
          backoutSummary: values.backoutSummary ?? '',
          externalChanges: Number(values.externalChanges || 0),
        } };
    case 'backout':
      return { path: `changes/${encodeURIComponent(id)}/backout`, method: 'POST',
        payload: { version, status: values.status, summary: values.summary } };
    case 'review':
      return { path: `changes/${encodeURIComponent(id)}/review`, method: 'POST',
        payload: {
          version,
          decision: values.decision,
          rootCause: values.rootCause,
          lessons: values.lessons,
          prevention: values.prevention,
        } };
    case 'cancel':
      return { path: `changes/${encodeURIComponent(id)}/cancel`, method: 'POST',
        payload: { version, reason: values.reason ?? '' } };
    default:
      throw new Error(`unknown change form: ${type}`);
  }
}

export function ticketChangesPanel(ticket, changes = [], canCreate = false) {
  return section('関連する変更', `${changes.length ? `<ul class="change-related">${changes.map((change) =>
    `<li><a href="#changes?id=${encodeURIComponent(change.id)}">${esc(change.number)} · ${esc(change.title)}</a>
      ${badge(change.state)}</li>`).join('')}</ul>` : '<p class="empty">関連する変更はありません。</p>'}
    ${canCreate ? `<button type="button" data-action="change-create" data-ticket="${esc(ticket?.id ?? '')}">このチケットから変更計画を作成</button>` : ''}`);
}

export function assetChangesPanel(asset, changes = [], canCreate = false) {
  return section('関連する変更', `${changes.length ? `<ul class="change-related">${changes.map((change) =>
    `<li><a href="#changes?id=${encodeURIComponent(change.id)}">${esc(change.number)} · ${esc(change.title)}</a>
      ${badge(change.state)}</li>`).join('')}</ul>` : '<p class="empty">関連する変更はありません。</p>'}
    ${canCreate ? `<button type="button" data-action="change-create" data-asset="${esc(asset?.id ?? '')}">この資産の変更計画を作成</button>` : ''}`);
}

export function mountChanges(root, { user, api, fetchImpl, params, initialId } = {}) {
  if (!root) throw new Error('mountChanges requires a container element.');
  const client = api ?? createChangesApi(fetchImpl ?? globalThis.fetch);
  const controller = new AbortController();
  const state = {
    user: user ?? null,
    tab: params?.get?.('view') === 'list' || initialId ? 'list' : 'inbox',
    changes: [],
    total: 0,
    truncated: false,
    inbox: null,
    options: { assets: [], tickets: [], owners: [], approvers: [], reviewers: [] },
    detail: null,
    impacts: { impacts: [], nextCursor: null, loading: false, error: null },
    editor: null,
    seed: null,
    filters: {
      q: params?.get?.('q') ?? '',
      state: params?.get?.('state') ?? '',
      ownerId: params?.get?.('ownerId') ?? '',
    },
    initialId: initialId ?? params?.get?.('id') ?? null,
    operationKeys: new Map(),
    message: '',
    error: '',
    loading: false,
  };

  root.innerHTML = `<section class="change-shell" data-changes-root>
    <nav class="tabs" role="tablist" aria-label="変更管理">
      <button type="button" role="tab" data-changes-tab="inbox">受信箱</button>
      <button type="button" role="tab" data-changes-tab="list">変更一覧</button>
    </nav>
    <div class="change-status" data-changes-status></div>
    <div data-changes-panel><p class="loading">読み込み中…</p></div>
    <div data-changes-editor></div>
  </section>`;
  const panel = root.querySelector('[data-changes-panel]');
  const editor = root.querySelector('[data-changes-editor]');
  const status = root.querySelector('[data-changes-status]');

  function setError(error) {
    state.error = error instanceof Error ? error.message : String(error);
    state.message = '';
  }

  function clearNotice() {
    state.error = '';
    state.message = '';
  }

  function query() {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(state.filters)) {
      if (value) params.set(key, value);
    }
    return params;
  }

  let cmdbUi = null;
  async function loadCmdbUi() {
    cmdbUi ??= await import('./cmdb-ui.js');
    return cmdbUi;
  }

  async function loadOptions() {
    if (state.user?.role === 'requester') return;
    state.options = await client('changes/options');
  }

  async function loadList() {
    const data = await client('changes?' + query());
    state.changes = data.changes ?? [];
    state.total = data.total ?? state.changes.length;
    state.truncated = Boolean(data.truncated);
  }

  async function loadInbox() {
    state.inbox = await client('changes/inbox');
  }

  async function loadImpacts(id, cursor = null, append = false) {
    state.impacts.loading = true;
    state.impacts.error = null;
    try {
      const data = await client('changes/' + encodeURIComponent(id) + '/impacts'
        + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      const list = Array.isArray(data?.impacts) ? data.impacts
        : Array.isArray(data) ? data : [];
      state.impacts.impacts = append ? [...state.impacts.impacts, ...list] : list;
      state.impacts.nextCursor = data?.nextCursor ?? data?.next_cursor ?? null;
    } catch (error) {
      if (error?.status === 401) throw error;
      state.impacts.error = error;
    } finally {
      state.impacts.loading = false;
    }
  }

  async function loadDetail(id) {
    state.detail = await client('changes/' + encodeURIComponent(id));
    state.impacts = { impacts: [], nextCursor: null, loading: false, error: null };
    if (state.detail?.change?.id) {
      await Promise.all([loadCmdbUi(), loadImpacts(state.detail.change.id)]);
    }
  }

  function render() {
    if (state.user?.role === 'requester') {
      panel.innerHTML = '<p class="empty">変更管理は担当者向けの画面です。</p>';
      return;
    }
    status.innerHTML = `${noticeLine(state)}${errorLine(state)}${state.loading ? '<p role="status">読み込み中…</p>' : ''}`;
    if (state.tab === 'inbox') {
      panel.innerHTML = changeInboxPage(state.inbox, state.user);
    } else if (state.detail) {
      const view = {
        ...state.detail.change,
        approvals: state.detail.approvals,
        revisions: state.detail.revisions,
        result: state.detail.result,
        backouts: state.detail.backouts,
        review: state.detail.review,
        audit: state.detail.audit,
        readiness: state.detail.readiness,
      };
      panel.innerHTML = changePanel(view, {
        options: state.options,
        impacts: state.impacts,
        impactsPanel: cmdbUi?.changeImpactsPanel,
      }, state.user);
    } else {
      panel.innerHTML = changesPage(query(), {
        changes: state.changes, total: state.total, truncated: state.truncated,
      }, state.user);
    }
    editor.innerHTML = state.editor === 'create'
      ? `<div class="dialog card">${changeForm(state.seed ?? {}, state.options, true)}</div>`
      : state.editor === 'edit' && state.detail
        ? `<div class="dialog card">${changeForm(state.detail.change, state.options, false)}</div>`
        : '';
    root.querySelectorAll('[data-changes-tab]').forEach((button) => {
      button.setAttribute('aria-selected', String(button.dataset.changesTab === state.tab));
    });
  }

  async function refresh() {
    state.loading = true;
    try {
      clearNotice();
      if (state.detail) {
        await loadDetail(state.detail.change.id);
      } else if (state.tab === 'inbox') {
        await loadInbox();
      } else {
        await loadList();
      }
    } catch (error) {
      setError(error);
    } finally {
      state.loading = false;
      render();
    }
  }

  async function init() {
    try {
      state.loading = true;
      render();
      if (!state.user) state.user = (await client('me')).user;
      if (state.user?.role === 'requester') {
        state.loading = false;
        render();
        return;
      }
      await Promise.all([loadOptions(), loadInbox(), loadList()]);
      if (state.initialId) {
        await loadDetail(state.initialId);
        state.tab = 'list';
      }
    } catch (error) {
      setError(error);
    } finally {
      state.loading = false;
      render();
    }
  }

  function formPayload(form) {
    const data = new FormData(form);
    const values = Object.fromEntries(data.entries());
    if (data.has('assetIds')) values.assetIds = data.getAll('assetIds');
    if (data.has('conflictIds')) values.conflictIds = data.getAll('conflictIds');
    return values;
  }

  async function submitForm(form) {
    const type = form.dataset.changeForm;
    const values = formPayload(form);
    const id = form.dataset.id || state.detail?.change.id;
    try {
      clearNotice();
      state.loading = true;
      const request = changeRequest(type, values, {
        id,
        version: form.dataset.version,
        approvalId: form.dataset.approval,
        snapshotHash: form.dataset.hash,
      });
      // Reuse the operation key while the same payload is retried. This turns a
      // network failure after a committed write into an idempotent replay.
      const fingerprint = `${type}:${id ?? ''}:${JSON.stringify(request.payload)}`;
      const operation = state.operationKeys.get(fingerprint) ?? crypto.randomUUID();
      state.operationKeys.set(fingerprint, operation);
      const result = await client(request.path, {
        method: request.method, payload: request.payload, operation,
      });
      state.operationKeys.delete(fingerprint);
      if (type === 'create' || type === 'edit') {
        state.editor = null;
        state.seed = null;
        state.tab = 'list';
        state.detail = { change: { id: result.targetId } };
        await loadDetail(result.targetId);
        state.message = type === 'create' ? '変更計画を作成しました。' : '計画を更新しました。再承認が必要です。';
      } else {
        await loadDetail(id);
        const messages = {
          submit: '承認を依頼しました。', decision: '判断を記録しました。',
          schedule: '日程を確定しました。', start: '実施開始を記録しました。',
          result: '実施結果を保存しました。', backout: '切戻しを記録しました。',
          review: '事後レビューを保存しました。', cancel: '計画を取り消しました。',
        };
        state.message = messages[type] ?? '操作を記録しました。';
      }
    } catch (error) {
      setError(error);
      if (id) {
        try { await loadDetail(id); } catch { /* keep the visible error */ }
      }
    } finally {
      state.loading = false;
      render();
    }
  }

  panel.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-changes-tab]');
    if (tab) {
      state.tab = tab.dataset.changesTab;
      state.detail = null;
      refresh();
      return;
    }
    const open = event.target.closest('[data-change-open]');
    if (open) {
      event.preventDefault();
      event.stopPropagation();
      state.loading = true;
      loadDetail(open.dataset.changeOpen)
        .then(() => { state.detail = state.detail; render(); })
        .catch((error) => { setError(error); })
        .finally(() => { state.loading = false; render(); });
      return;
    }
    const create = event.target.closest('[data-action="change-create"]');
    if (create) {
      state.seed = {
        ...(create.dataset.ticket ? { ticket: { id: create.dataset.ticket } } : {}),
        ...(create.dataset.asset ? { assets: [{ id: create.dataset.asset }] } : {}),
      };
      state.editor = 'create';
      clearNotice();
      render();
      return;
    }
    const edit = event.target.closest('[data-change-edit]');
    if (edit) {
      state.loading = true;
      loadDetail(edit.dataset.changeEdit)
        .then(() => { state.editor = 'edit'; })
        .catch((error) => { setError(error); })
        .finally(() => { state.loading = false; render(); });
      return;
    }
    if (event.target.closest('[data-action="change-close"]')) {
      state.detail = null;
      state.editor = null;
      refresh();
      return;
    }
    if (event.target.closest('[data-action="change-cancel-edit"]')) {
      state.editor = null;
      state.seed = null;
      render();
      return;
    }
    const impactsMore = event.target.closest('[data-action="change-impacts-more"]');
    if (impactsMore && state.detail?.change?.id && state.impacts.nextCursor) {
      impactsMore.disabled = true;
      loadImpacts(state.detail.change.id, state.impacts.nextCursor, true)
        .then(() => render())
        .catch(setError);
      return;
    }
    if (event.target.closest('[data-action="change-impacts-retry"]') && state.detail?.change?.id) {
      state.impacts = { impacts: [], nextCursor: null, loading: false, error: null };
      loadImpacts(state.detail.change.id)
        .then(() => render())
        .catch((error) => { setError(error); render(); });
      return;
    }
    const action = event.target.closest('[data-change-action]');
    if (action && action.dataset.changeAction === 'cancel') {
      const version = Number(action.dataset.version);
      client('changes/' + encodeURIComponent(action.dataset.id) + '/cancel', {
        method: 'POST', payload: { version, reason: '' },
      }).then(() => loadDetail(action.dataset.id))
        .then(() => { state.message = '計画を取り消しました。'; })
        .catch(setError)
        .finally(() => render());
      return;
    }
    const audit = event.target.closest('[data-change-audit-event]');
    if (audit) {
      state.message = `監査イベント ${audit.dataset.changeAuditEvent}`;
      render();
    }
  }, { signal: controller.signal });

  panel.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-change-form]');
    if (!form) return;
    event.preventDefault();
    submitForm(form);
  }, { signal: controller.signal });

  editor.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-change-form]');
    if (!form) return;
    event.preventDefault();
    submitForm(form);
  }, { signal: controller.signal });

  panel.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-change-filters]');
    if (!form) return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form).entries());
    state.filters = {
      q: String(values.q ?? ''),
      state: String(values.state ?? ''),
      ownerId: String(values.ownerId ?? ''),
    };
    state.detail = null;
    state.tab = 'list';
    refresh();
  }, { signal: controller.signal });

  init();

  return {
    state,
    refresh,
    destroy: () => {
      controller.abort();
      state.operationKeys.clear();
      root.innerHTML = '';
    },
  };
}

export const changesUiRoutes = Object.freeze([
  'GET/POST /api/v1/changes',
  'GET /api/v1/changes/options',
  'GET /api/v1/changes/inbox',
  'GET /api/v1/changes/conflicts',
  'GET/PATCH /api/v1/changes/:id',
  'GET /api/v1/changes/:id/audit',
  'GET /api/v1/changes/:id/impacts',
  'POST /api/v1/changes/:id/submit',
  'POST /api/v1/changes/:id/decision',
  'POST /api/v1/changes/:id/schedule',
  'POST /api/v1/changes/:id/start',
  'POST /api/v1/changes/:id/result',
  'POST /api/v1/changes/:id/backout',
  'POST /api/v1/changes/:id/review',
  'POST /api/v1/changes/:id/cancel',
  'GET /api/v1/tickets/:id/changes',
  'GET /api/v1/assets/:id/changes',
]);
