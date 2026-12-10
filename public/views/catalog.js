import { escape as e, getLanguage, icon, number, options, t, time } from '../ui.js';
import { renderRuntimeRequestForm } from '../workflow-runtime-ui.js';
import { empty, errorSlot, header } from './common.js';

const status = {
  manager: '上長承認待ち', owner: 'システム責任者の承認待ち', returned: '差し戻し',
  approved: '承認済み', rejected: '却下', cancelled: '取り消し',
};
const step = { manager:'上長', owner:'システム責任者' };
const outcome = { approve:'承認', reject:'却下', return:'差し戻し' };
const tones = { manager:'pending', owner:'pending', returned:'open', approved:'resolved', rejected:'rejected', cancelled:'closed' };
const attention = /待ち|差し戻し/;

export function statusBadge(state) {
  return `<span class="badge ${e(tones[state])}"><i></i>${e(t(status[state]))}</span>`;
}

function stateChip(state) {
  return `<span class="operation-state${attention.test(status[state] ?? '') ? ' needs-attention' : ''}">${e(t(status[state]))}</span>`;
}

export function catalogPage(items) {
  const glyphs = { 'pc-loan':'tickets','saas-account':'user','access-grant':'lock' };
  return header('サービスカタログ', '必要なサービスを選択して申請してください。', `<a class="button secondary" href="#requests">${e(t('申請状況を見る'))}</a>`) +
    `<div class="service-cards">${items.map((item) => `<article class="card padded service-card">
      <div class="metric-icon blue">${icon(glyphs[item.item_id] ?? 'inbox')}</div>
      <h2><a href="#catalog?id=${e(item.item_id)}" data-open="${e(item.item_id)}">${e(item.title)}</a></h2>
      <p>${e(item.summary)}</p>
      <small>${e(item.fulfillment_group)}</small>
      <a class="button secondary" href="#catalog?id=${e(item.item_id)}" data-open="${e(item.item_id)}" aria-label="${e(item.title)} ${e(t('申請する'))}">${e(t('申請する'))} ${icon('arrow')}</a>
    </article>`).join('')}</div>`;
}

function fieldsMarkup(fields, answers) {
  return fields.map((entry) => {
    const key = e(entry.key);
    const id = 'catalog-field-' + key;
    const raw = answers[entry.key] ?? '';
    const value = e(raw);
    const required = entry.required ? ' required' : '';
    let control;
    if (entry.type === 'select') {
      control = `<select id="${id}" name="${key}"${required}>${options(Object.fromEntries(entry.options.map((text) => [text,text])), raw, t('選択してください'))}</select>`;
    } else if (entry.type === 'textarea') {
      control = `<textarea id="${id}" name="${key}" maxlength="${e(entry.max)}" rows="4"${required}>${value}</textarea>`;
    } else if (entry.type === 'date') {
      control = `<input type="date" id="${id}" name="${key}" value="${value}"${required}>`;
    } else {
      control = `<input id="${id}" name="${key}" maxlength="${e(entry.max)}" value="${value}"${required}>`;
    }
    return `<div class="catalog-field"><label for="${id}">${e(entry.label)}</label>${entry.required ? `<small class="required-label" aria-hidden="true">${e(t('必須'))}</small>` : ''}${control}</div>`;
  }).join('');
}

function requestForm(fields, answers, resubmit) {
  return `<form id="${resubmit ? 'catalog-resubmit' : 'catalog-submit'}" class="form-stack">
    ${fieldsMarkup(fields,answers)}${errorSlot}<div class="form-actions">
    <button class="button primary">${e(t(resubmit ? '修正して再申請' : '承認を依頼する'))}</button>
    </div></form>`;
}

function isRuntimeItem(item) {
  return Array.isArray(item?.form_fields);
}

function isRuntimeRequest(request) {
  return Array.isArray(request?.all_form_fields) && Array.isArray(request?.route?.steps);
}

function answerText(value) {
  if (Array.isArray(value)) return value.join(getLanguage() === 'en' ? ', ' : '、');
  return String(value ?? '');
}

function stepKind(step) {
  return step.kind === 'group' ? t('グループ指名') : step.kind === 'manager' ? t('上長') : t('指名');
}

function approvalFlow() {
  return `<aside class="card padded details"><h2>${e(t('承認の流れ'))}</h2>
    <ol class="approval-steps"><li>${e(t('上長'))}</li><li>${e(t('システム責任者'))}</li><li>${e(t('作業チケットの起票'))}</li></ol>
  </aside>`;
}

function runtimeFlow(workflow) {
  const steps = workflow?.steps ?? [];
  return `<aside class="card padded details"><h2>${e(t('承認の流れ'))}</h2>
    <ol class="approval-steps">${steps.map((step) => `<li><strong>${e(step.title)}</strong>
      <small>${e(stepKind(step))}</small></li>`).join('')}</ol>
    <p class="muted">${e(t('作業チケットの起票'))}</p>
  </aside>`;
}

function routeFlow(request) {
  const steps = request.route?.steps ?? [];
  if (!steps.length) return '';
  const currentIndex = request.workflow_state?.startsWith('step-') ? request.route.current_index : -1;
  return `<section class="approval-route"><h2>${e(t('承認の流れ'))}</h2>
    <ol class="approval-steps">${steps.map((step, index) => {
      const current = index === currentIndex;
      return `<li${current ? ' aria-current="step" class="active"' : ''}><strong>${e(step.title)}</strong>
        <small>${e(step.approver_name)} · ${e(stepKind(step))}</small></li>`;
    }).join('')}</ol></section>`;
}

function catalogRequestForm(item) {
  return isRuntimeItem(item)
    ? renderRuntimeRequestForm({ item, id: 'catalog-submit' })
    : requestForm(item.fields, {}, false);
}

export function catalogForm(item) {
  return `<a class="back" href="#catalog">‹ ${e(t('サービスカタログ'))}</a>` + header(e(item.title),e(item.summary)) +
    `<div class="detail-grid"><section class="card padded">${catalogRequestForm(item)}</section>${isRuntimeItem(item) ? runtimeFlow(item.workflow) : approvalFlow()}</div>`;
}

export function catalogPanel(item) {
  return `<p class="muted">${e(item.summary)}</p><div class="detail-grid"><section class="card padded">${catalogRequestForm(item)}</section>${isRuntimeItem(item) ? runtimeFlow(item.workflow) : approvalFlow()}</div>`;
}

export function requestsPage(requests, mode, user, truncated) {
  const tabs = [['mine','自分の申請'], ...(user.role === 'requester' ? [] : [['approval','承認待ち']]),
    ...(user.role === 'admin' ? [['all','全申請']] : [])];
  return header('サービス申請','申請の進捗と承認依頼を確認できます。','<a class="button secondary" href="#catalog">サービスカタログ</a>') +
    `<nav class="tabs" aria-label="${e(t('申請の表示'))}">${tabs.map(([value,label]) =>
      `<a href="#requests?mode=${value}" ${mode === value ? 'aria-current="page"' : ''}>${e(t(label))}</a>`).join('')}</nav>
    <section class="card">${requests.length ? `<ul class="request-list">${requests.map((request) => `<li><a href="#request/${e(request.id)}?from=${e(mode)}">
      <span><strong>${e(request.title)}</strong><small>${e(request.requester_name)} · ${time(request.updated_at)}</small></span>
      ${statusBadge(request.state)} ${icon('chevron')}</a></li>`).join('')}</ul>` : empty(mode === 'approval' ? t('現在の承認依頼はありません。') : t('該当する申請はありません。'))}
      ${truncated ? `<p class="muted limit">${e(t('最新の100件を表示しています。'))}</p>` : ''}</section>`;
}

function requestTabs(mode, user) {
  const tabs = [['mine','自分の申請'], ...(user.role === 'requester' ? [] : [['approval','承認待ち']]),
    ...(user.role === 'admin' ? [['all','全申請']] : [])];
  return `<nav class="tabs" aria-label="${e(t('申請の表示'))}">${tabs.map(([value,label]) =>
    `<a href="#requests?mode=${value}" ${mode === value ? 'aria-current="page"' : ''}>${e(t(label))}</a>`).join('')}</nav>`;
}

export function requestsList(requests, mode, user, truncated, selectedId = '') {
  return header('サービス申請','申請の進捗と承認依頼を確認できます。',`<a class="button secondary" href="#catalog">${e(t('サービスカタログ'))}</a>`) +
    requestTabs(mode, user) +
    `<section class="card padded list ${mode === 'approval' ? 'approval-list' : ''}">
      ${requests.length ? requests.map((request) => {
        const selected = request.id === selectedId;
        return `<button type="button" class="row operation-row${selected ? ' active' : ''}" data-open="${e(request.id)}" aria-controls="item-detail" aria-expanded="${selected}">
          <span class="normal" aria-hidden="true">◇</span>
          <span class="operation-info"><strong>${e(request.title)}</strong>${stateChip(request.state)}
            <small><span class="mono">${e(request.id)}</span> · ${e(request.requester_name)} · ${time(request.updated_at)}</small></span>
        </button>`;
      }).join('') : empty(mode === 'approval' ? t('現在の承認依頼はありません。') : t('該当する申請はありません。'))}
      ${truncated ? `<p class="muted limit">${e(t('最新の100件を表示しています。'))}</p>` : ''}
    </section>`;
}

function requestBody(request, history) {
  const { fields, answers, ticket, state } = request;
  const runtime = isRuntimeRequest(request);
  const displayFields = runtime ? (request.form_fields ?? []) : fields;
  const formFields = runtime ? request.all_form_fields : fields;
  const canResubmit = runtime ? Boolean(request.can_resubmit) : request.own_request && state === 'returned';
  const canCancel = runtime ? Boolean(request.can_cancel) : request.own_request && ['manager','owner','returned'].includes(state);
  const decisionStep = runtime ? request.route?.current?.title : step[state];
  const answersMarkup = `<dl class="request-answers">
    ${displayFields.map(({ label,key }) => `<dt>${e(label)}</dt><dd>${e(answerText(answers?.[key]) || '—')}</dd>`).join('')}</dl>`;
  return `<div class="detail-flow">
      <section class="card padded">
        <h2>${e(t('申請内容'))}</h2>
        ${canResubmit
          ? (runtime ? renderRuntimeRequestForm({ request, resubmit: true, id: 'catalog-resubmit' })
            : requestForm(formFields, answers, true))
          : answersMarkup}
      </section>
      ${request.can_decide ? `<section class="card padded"><h2>${e(t(decisionStep ?? '承認段階'))}${e(t('の承認'))}</h2>
        ${runtime && request.route?.current ? `<p class="muted">${e(request.route.current.approver_name)}${request.delegated_from ? ` · ${e(t('代理承認'))}` : ''}</p>` : ''}
        <form id="catalog-decision" class="form-stack">
          <div class="catalog-field"><label for="approval-decision">${e(t('判断'))}</label><select id="approval-decision" name="decision" required>${options(outcome,'',t('選択してください'))}</select></div>
          <div class="catalog-field"><label for="approval-reason">${e(t('コメント'))}</label><small id="decision-hint" class="muted">${e(t('却下・差し戻しでは入力が必要です。'))}</small><textarea id="approval-reason" name="reason" rows="3" maxlength="600" aria-describedby="decision-hint"></textarea></div>
          ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('判断を確定する'))}</button></div>
        </form></section>` : ''}
    </div>
    <aside class="card padded details">
      ${runtime ? routeFlow(request) : ''}
      <h2>${e(t('承認履歴'))}</h2>
      ${history.length ? `<ol class="approval-history">${history.map((entry) => `<li>
        <strong>${e(entry.step_title ?? t(step[entry.step]))} · ${e(t(outcome[entry.decision]))}</strong>
        <small>${e(entry.actor)}${entry.delegated_from_name ? `（${e(entry.delegated_from_name)} · ${e(t('代理元'))}）` : ''} · v${e(entry.content_version)} · ${time(entry.decided_at)}</small>
        ${entry.reason ? `<p>${e(entry.reason)}</p>` : ''}
      </li>`).join('')}</ol>` : `<p class="muted">${e(t('承認の記録はまだありません。'))}</p>`}
      ${ticket ? `<a class="button secondary" href="#ticket/${e(ticket.id)}">${e(t('作業チケット'))} ${e(number(ticket.number,'request'))}</a>` : ''}
      ${canCancel ? `<button type="button" class="button secondary" data-action="cancel-request">${e(t('申請を取り消す'))}</button>` : ''}
    </aside>`;
}

export function requestPage(request, history, from) {
  const tab = ['all','approval'].includes(from) ? '?mode=' + from : '';
  return `<a class="back" href="#requests${tab}">‹ ${e(t('サービス申請'))}</a>` +
    header(e(request.title), `${e(request.requester_name)} · ${e(t('申請内容'))} v${e(request.content_version)}`, statusBadge(request.state)) +
    `<div class="detail-grid">${requestBody(request, history)}</div>`;
}

export function requestPanel(request, history) {
  return `<p class="detail-meta">${e(request.requester_name)} · ${e(t('申請内容'))} v${e(request.content_version)}</p>
    <div class="detail-stack">${requestBody(request, history)}</div>`;
}

export function cancelForm() {
  return `<form id="catalog-cancel" class="form-stack"><p>${e(t('この申請の承認を終了します。'))}</p>${errorSlot}
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('戻る'))}</button>
    <button class="button primary">${e(t('取り消しを確定'))}</button></div></form>`;
}
