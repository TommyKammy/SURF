import { escape as e, getLanguage, icon, number, options, t, time } from '../ui.js';
import { renderRuntimeRequestForm } from '../workflow-runtime-ui.js';
import { empty, errorSlot, header, serviceGlyph } from './common.js';

const status = {
  routing: '承認先の確認待ち',
  manager: '上長承認待ち', owner: 'システム責任者の承認待ち', returned: '差し戻し',
  approved: '承認済み', rejected: '却下', cancelled: '取り消し',
};
const step = { manager:'上長', owner:'システム責任者' };
const outcome = { approve:'承認', reject:'却下', return:'差し戻し' };
const tones = { routing:'pending', manager:'pending', owner:'pending', returned:'open', approved:'resolved', rejected:'rejected', cancelled:'closed' };
const attention = /待ち|差し戻し/;

export function statusBadge(state) {
  return `<span class="badge ${e(tones[state])}"><i></i>${e(t(status[state]))}</span>`;
}

function stateChip(state) {
  return `<span class="operation-state${attention.test(status[state] ?? '') ? ' needs-attention' : ''}">${e(t(status[state]))}</span>`;
}

export function catalogPage(items,drafts=false) {
  const inbox=drafts ? `<button type="button" class="button secondary" data-action="request-drafts">${getLanguage()==='en'?'My drafts':'引き継いだ下書き'}</button>` : '';
  return header('サービスカタログ', '必要なサービスを選択して申請してください。', inbox+`<a class="button secondary" href="#requests">${e(t('申請状況を見る'))}</a>`) +
    `<div class="service-cards">${items.map((item) => `<article class="card padded service-card">
      <div class="topic-icon">${icon(serviceGlyph(item.item_id))}</div>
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
      <span><strong>${e(request.title)}</strong><small>${e(t(request.requester_name))} · ${time(request.updated_at)}</small></span>
      ${statusBadge(request.state)} ${icon('chevron')}</a></li>`).join('')}</ul>` : empty(mode === 'approval' ? t('現在の承認依頼はありません。') : t('該当する申請はありません。'))}
      ${truncated ? `<p class="muted limit">${e(t('最新の100件を表示しています。'))}</p>` : ''}</section>`;
}

function requestTabs(mode, user, canRoute) {
  if (user.approval_only) return '';
  const tabs = [['mine','自分の申請'], ...(canRoute ? [['routing','承認先の確認待ち']] : []), ...(user.role === 'requester' ? [] : [['approval','承認待ち']]),
    ...(user.role === 'admin' ? [['all','全申請']] : [])];
  return `<nav class="tabs" aria-label="${e(t('申請の表示'))}">${tabs.map(([value,label]) =>
    `<a href="#requests?mode=${value}" ${mode === value ? 'aria-current="page"' : ''}>${e(t(label))}</a>`).join('')}</nav>`;
}

export function requestsList(requests, mode, user, truncated, selectedId = '', canRoute = false) {
  return (user.approval_only ? header('承認待ち','') :
    header('サービス申請','申請の進捗と承認依頼を確認できます。',`<a class="button secondary" href="#catalog">${e(t('サービスカタログ'))}</a>`)) +
    requestTabs(mode, user, canRoute) +
    `<section class="card padded list ${mode === 'approval' ? 'approval-list' : ''}">
      ${requests.length ? requests.map((request) => {
        const selected = request.id === selectedId;
        return `<button type="button" class="row operation-row${selected ? ' active' : ''}" data-open="${e(request.id)}" aria-controls="item-detail" aria-expanded="${selected}">
          <span class="normal" aria-hidden="true">◇</span>
          <span class="operation-info"><strong>${e(request.title)}</strong>${stateChip(request.state)}
            <small><span class="mono">${e(request.id)}</span> · ${e(t(request.requester_name))} · ${time(request.updated_at)}</small></span>
        </button>${request.mail ? `<a class="button secondary" href="#request/${e(request.id)}?mail=${e(request.mail)}">模擬メールから決裁</a>` : ''}`;
      }).join('') : empty(mode === 'approval' ? t('現在の承認依頼はありません。') : t('該当する申請はありません。'))}
      ${truncated ? `<p class="muted limit">${e(t(mode==='routing'?'古い順に100件を表示しています。':'最新の100件を表示しています。'))}</p>` : ''}
    </section>`;
}

function routingPanel(request) {
  if (request.state!=='routing') return '';
  return `<section class="card padded"><h2>${e(t('承認先の確認待ち'))}</h2>
    <p>${e(t(request.version>1?'所属や承認者の情報が変わったため、承認先を再確認しています。':'上長を特定できないため、ヘルプデスクで承認先を確認しています。まだ承認されていません。'))}</p>
    ${!request.can_route?'':!request.alternates.length?`<p role="status">${e(t('依頼できる承認者がいません。管理者に上長または代替者の登録を依頼してください。'))}</p>`:
    `<form id="catalog-route" class="form-stack">
      <label for="route-approver">${e(t('承認依頼先'))}</label>
      <select id="route-approver" name="approverId" required>
        <option value="">${e(t('選択してください'))}</option>
        ${request.alternates.map(a=>`<option value="${e(a.id)}">${e(a.name)}（${e(a.id)}）</option>`).join('')}
      </select>
      <label for="route-reason">${e(t('依頼理由'))}</label>
      <textarea id="route-reason" name="reason" required rows="3" maxlength="600"></textarea>
      ${errorSlot}<button class="button primary">${e(t('承認を依頼する'))}</button>
    </form>`}</section>`;
}

function readReviewPanel(review) {
  if (!review) return '';
  const en=getLanguage()==='en';
  return `<section class="card padded"><h2>${en?'External access after transfer':'異動後の外部照会'}</h2>
    <p>${en?'Current department':'現在の所属'} · ${e(review.department)}</p>
    <p class="muted">${en?'Review access to this request for each client. Existing permissions still apply.':'この申請の照会を連携先ごとに判断します。既存の閲覧権限は引き続き適用されます。'}</p>
    ${review.clients.map(c=>`<form class="form-stack" data-read-review>
      <input type="hidden" name="revision" value="${e(review.revision)}">
      <input type="hidden" name="client" value="${e(c.client)}">
      <input type="hidden" name="decision" value="${c.approved?'revoke':'approve'}">
      <strong>${e(c.source)} / ${e(c.client)}${c.viewer?' · '+e(c.viewer):''}</strong>
      <div class="form-actions"><label><input type="checkbox" required> ${en?'I verified the recipient':'連携先を確認しました'}</label>
      <button type="submit" class="button secondary">${c.approved ? (en?'Revoke access':'照会を停止') : (en?'Approve access':'照会を再承認')}</button></div>
      ${errorSlot}</form>`).join('')}
  </section>`;
}

function requestBody(request, history) {
  const { fields, answers, ticket, state } = request;
  const runtime = isRuntimeRequest(request);
  const displayFields = runtime ? (request.form_fields ?? []) : fields;
  const formFields = runtime ? request.all_form_fields : fields;
  const canResubmit = runtime ? Boolean(request.can_resubmit) : request.own_request && state === 'returned';
  const canCancel = (runtime || request.held) ? Boolean(request.can_cancel) : request.own_request && ['manager','owner','returned'].includes(state);
  const decisionStep = runtime ? request.route?.current?.title : step[state];
  const answersMarkup = `<dl class="request-answers">
    ${displayFields.map(({ label,key }) => `<dt>${e(label)}</dt><dd>${e(answerText(answers?.[key]) || '—')}</dd>`).join('')}</dl>`;
  return `<div class="detail-flow">
      ${routingPanel(request)}
      ${readReviewPanel(request.readReview)}
      ${request.submitted_by ? `<p>申請者　${e(t(request.requester_name))}　代理提出者　${e(t(request.submitted_by))}</p>` : ''}
      ${request.approver_change_needed ? `<p class="muted" role="status">${e(t('いまの承認者は、この申請の別の段階の判断か申請に関わっているため、承認できません。管理者が承認者を変更するか、申請者が取り消して申請し直すと進みます。'))}</p>` : ''}
      ${request.mail ? '<p>模擬メールからの決裁です。申請内容を確認して判断を確定してください。</p>' : ''}
      <section class="card padded">
        ${request.held?`<p>${e(t('受付番号'))} <span class="mono">${e(request.id)}</span></p>`:''}
        ${request.held && !request.own_request?'':`<h2>${e(t('申請内容'))}</h2>`}
        ${canResubmit
          ? (runtime ? renderRuntimeRequestForm({ request, resubmit: true, id: 'catalog-resubmit' })
            : requestForm(formFields, answers, true))
          : answersMarkup}
      </section>
      ${request.can_decide ? `<section class="card padded"><h2>${e(t(decisionStep ?? '承認段階'))}${e(t('の承認'))}</h2>
        ${runtime && request.route?.current ? `<p class="muted">${e(request.route.current.approver_name)}${request.delegated_from ? ` · ${e(t('代理承認'))}` : ''}</p>` : ''}
        <form id="catalog-decision" class="form-stack">
          <div class="catalog-field"><label for="approval-decision">${e(t('判断'))}</label><select id="approval-decision" name="decision" required>${options(request.mail ? {approve:outcome.approve,reject:outcome.reject} : outcome,'',t('選択してください'))}</select></div>
          <div class="catalog-field"><label for="approval-reason">${e(t('コメント'))}</label><small id="decision-hint" class="muted">${e(t(request.mail ? '却下では入力が必要です。' : '却下・差し戻しでは入力が必要です。'))}</small><textarea id="approval-reason" name="reason" rows="3" maxlength="600" aria-describedby="decision-hint"></textarea></div>
          ${errorSlot}<div class="form-actions"><button class="button primary">${e(t('判断を確定する'))}</button></div>
        </form></section>` : ''}
    </div>
    <aside class="card padded details">
      ${request.manual_route?`<h2>${e(t('直近の手動依頼'))}</h2>
        <p>${e(request.manual_route.approver)} · ${time(request.manual_route.at)}</p>
        ${request.manual_route.reason?`<p>${e(request.manual_route.operator)} · ${e(request.manual_route.reason)}</p>`:''}`:''}
      ${runtime ? routeFlow(request) : ''}
      <h2>${e(t('承認履歴'))}</h2>
      ${history.length ? `<ol class="approval-history">${history.map((entry) => `<li>
        <strong>${e(entry.action === 'catalog.cancel' ? t('申請の取消')
          : entry.action === 'catalog.resubmit' ? t('再申請')
            : (entry.step_title ?? t(step[entry.step])))}${entry.decision ? ` · ${e(t(outcome[entry.decision]))}` : ''}</strong>
        <small>${e(entry.actor)}${entry.delegated_from_name ? `（${e(entry.delegated_from_name)} · ${e(t('代理元'))}）` : ''}${entry.content_version ? ` · v${e(entry.content_version)}` : ''} · ${time(entry.decided_at)}</small>
        ${entry.reason ? `<p>${e(entry.reason)}</p>` : ''}
      </li>`).join('')}</ol>` : `<p class="muted">${e(t('承認の記録はまだありません。'))}</p>`}
      ${ticket ? `<a class="button secondary" href="#ticket/${e(ticket.id)}">${e(t('作業チケット'))} ${e(number(ticket.number,'request'))}</a>` : ''}
      ${canCancel ? `<button type="button" class="button secondary" data-action="cancel-request">${e(t('申請を取り消す'))}</button>` : ''}
    </aside>`;
}

export function requestPage(request, history, from) {
  const tab = ['all','approval','routing'].includes(from) ? '?mode=' + from : '';
  return `<a class="back" href="#requests${tab}">‹ ${e(t('サービス申請'))}</a>` +
    header(e(request.title), `${e(t(request.requester_name))} · ${e(t('申請内容'))} v${e(request.content_version)}`, statusBadge(request.state)) +
    `<div class="detail-grid">${requestBody(request, history)}</div>`;
}

export function requestPanel(request, history) {
  return `<p class="detail-meta">${e(t(request.requester_name))} · ${e(t('申請内容'))} v${e(request.content_version)}</p>
    <div class="detail-stack">${requestBody(request, history)}</div>`;
}

export function cancelForm() {
  return `<form id="catalog-cancel" class="form-stack"><p>${e(t('この申請の承認を終了します。'))}</p>${errorSlot}
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('戻る'))}</button>
    <button class="button primary">${e(t('取り消しを確定'))}</button></div></form>`;
}
