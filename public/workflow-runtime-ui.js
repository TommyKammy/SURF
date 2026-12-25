// Stage 1b approval execution UI.
// Pure DOM-free renderers plus small form binders. The shell decides when to
// import this module; it is intentionally not part of the initial JS bundle.
// API contract: GET/POST /approval-delegations, POST /approval-delegations/{id}/cancel,
// POST /requests, POST /requests/{id}/decision, /resubmit, /cancel.

import { t } from './ui.js';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const labels = {
  active: '有効', scheduled: '開始前', expired: '期限切れ', cancelled: '取消済み',
  approve: '承認', reject: '却下', return: '差し戻し', pending: '承認待ち',
};

function selected(value, expected) {
  return value === expected ? ' selected' : '';
}

function optionList(options, current, placeholder) {
  return `<option value="">${escape(placeholder)}</option>` + options.map((option) => {
    const value = typeof option === 'string' ? option : option.value;
    const label = typeof option === 'string' ? option : option.label;
    return `<option value="${escape(value)}"${selected(current, value)}>${escape(label)}</option>`;
  }).join('');
}

function answerEmpty(value) {
  return value === undefined || value === null || value === '' ||
    (Array.isArray(value) && value.length === 0);
}

// Mirrors src/catalog-publication.ts so the browser preview accepts and hides
// exactly the same answers as the published submission validator.
function conditionMatches(condition, answers) {
  if (!condition) return true;
  const value = Object.hasOwn(answers, condition.field) ? answers[condition.field] : undefined;
  const expected = String(condition.value ?? '');
  if (condition.operator === 'empty') return answerEmpty(value);
  if (condition.operator === 'notEmpty') return !answerEmpty(value);
  if (condition.operator === 'includes') {
    return Array.isArray(value) && value.includes(expected);
  }
  const equal = Array.isArray(value)
    ? value.length === 1 && value[0] === expected
    : value === expected;
  return condition.operator === 'equals' ? equal : !equal;
}

function control(entry, value, id, hidden, readOnly) {
  const name = escape(entry.key);
  const required = entry.required ? ' required' : '';
  const disabled = hidden ? ' disabled' : '';
  const description = entry.description ? `<small class="muted">${escape(entry.description)}</small>` : '';
  let input;
  if (entry.type === 'textarea') {
    input = `<textarea id="${id}" name="${name}" rows="4" maxlength="${escape(entry.maxLength ?? 600)}"${required}${disabled}>${escape(value)}</textarea>`;
  } else if (entry.type === 'select') {
    input = `<select id="${id}" name="${name}"${required}${disabled}>${optionList(entry.options ?? [], value, t('選択してください'))}</select>`;
  } else if (entry.type === 'multiselect') {
    const values = Array.isArray(value) ? value : [];
    input = `<select id="${id}" name="${name}" multiple size="${Math.min(Math.max((entry.options ?? []).length, 2), 6)}"${required}${disabled}>${(entry.options ?? []).map((option) =>
      `<option value="${escape(option)}"${values.includes(option) ? ' selected' : ''}>${escape(option)}</option>`).join('')}</select>`;
  } else if (entry.type === 'checkbox') {
    const checked = value === true || value === 'true' || value === '1' || value === 'on';
    input = `<input type="checkbox" id="${id}" name="${name}" value="true"${checked ? ' checked' : ''}${required}${disabled}>`;
  } else if (entry.type === 'date') {
    input = `<input type="date" id="${id}" name="${name}" value="${escape(value)}"${required}${disabled}>`;
  } else if (entry.type === 'number') {
    input = `<input type="number" id="${id}" name="${name}" value="${escape(value)}"
      ${entry.min === undefined ? '' : `min="${escape(entry.min)}"`}
      ${entry.max === undefined ? '' : `max="${escape(entry.max)}"`} step="any"${required}${disabled}>`;
  } else {
    input = `<input id="${id}" name="${name}" maxlength="${escape(entry.maxLength ?? 600)}" value="${escape(value)}"${required}${disabled}${readOnly ? ' readonly' : ''}>`;
  }
  return `<div class="catalog-field workflow-runtime-field${hidden ? ' is-hidden' : ''}"
    data-field-key="${name}"${entry.visibleWhen ? ` data-visible-when="${escape(JSON.stringify(entry.visibleWhen))}"` : ''}>
    <label for="${id}">${escape(entry.label)}</label>${entry.required ? `<small class="required-label" aria-hidden="true">${escape(t('必須'))}</small>` : ''}
    ${description}${input}</div>`;
}

function answerValue(entry, answers) {
  if (Object.hasOwn(answers, entry.key)) return answers[entry.key];
  if (entry.type === 'checkbox') return 'false';
  if (entry.type === 'multiselect') return [];
  return '';
}

export function renderRuntimeFields(fields, answers = {}, prefix = 'workflow-runtime-field', fixedSubject = null) {
  const known = {};
  return fields.map((entry, index) => {
    const visible = conditionMatches(entry.visibleWhen, known);
    const bound = fixedSubject != null && entry.key === 'subject';
    const value = bound ? fixedSubject : answerValue(entry, answers);
    if (visible && entry.key) known[entry.key] = value;
    return control(entry, value, `${prefix}-${index}`, !visible, bound);
  }).join('');
}

export function renderRuntimeRequestForm({
  item, request = null, answers = {}, resubmit = false, id = 'workflow-runtime-request-form',
}) {
  const fields = request?.all_form_fields ?? request?.form_fields ?? item?.form_fields ?? item?.fields ?? [];
  const revision = request?.revision ?? item?.revision ?? 0;
  const contentVersion = request?.content_version ?? 1;
  return `<form id="${escape(id)}" class="form-stack"
    data-item-id="${escape(item?.item_id ?? request?.item_id ?? '')}" data-revision="${escape(revision)}"
    data-content-version="${escape(contentVersion)}" data-resubmit="${resubmit ? 'true' : 'false'}">
    ${!resubmit && item?.targets?.length ? `<div class="catalog-field">
      <label for="catalog-beneficiary">申請者（承認経路の基準）</label>
      <select id="catalog-beneficiary" name="onBehalfOf">
        ${optionList(item.targets.map(p=>({value:p.id,label:[p.name,p.department,p.email || p.id].filter(Boolean).join(' · ')})),'','自分')}
      </select>
      <small class="muted">代理申請の進捗確認・修正・取消は選択した方が行います。</small>
    </div>` : ''}
    ${renderRuntimeFields(fields, resubmit ? (request?.answers ?? answers) : answers, undefined,
      resubmit && request.bind_subject ? request.requester_name : null)}
    ${resubmit && request.bind_subject ? '<small class="muted">対象者には申請者の登録名を使用します。</small>' : ''}
    <p class="form-error" hidden></p>
    <div class="form-actions"><button class="button primary" type="submit">${escape(t(resubmit ? '修正して再申請' : '承認を依頼する'))}</button></div>
  </form>`;
}

export function renderDecisionForm(request) {
  if (!request?.can_decide) return '';
  const current = request.route?.current;
  return `<form id="workflow-runtime-decision-form" class="form-stack"
    data-request-id="${escape(request.id)}" data-version="${escape(request.version)}">
    <div class="catalog-field"><label for="workflow-decision-choice">判断</label>
      <select id="workflow-decision-choice" name="decision" required>
        <option value="">選択してください</option>
        <option value="approve">承認</option>
        <option value="reject">却下</option>
        <option value="return">差し戻し</option>
      </select></div>
    <div class="catalog-field"><label for="workflow-decision-reason">理由・コメント</label>
      <small id="workflow-decision-hint" class="muted">却下・差し戻しでは理由を入力してください。</small>
      <textarea id="workflow-decision-reason" name="reason" rows="3" maxlength="600" aria-describedby="workflow-decision-hint"></textarea></div>
    <p class="form-error" hidden></p>
    <div class="form-actions"><button class="button primary" type="submit">判断を確定する</button></div>
    ${current ? `<p class="muted">${escape(current.title)} · 指名 ${escape(current.approver_name)}
      ${request.delegated_from ? ' · 代理承認' : ''}</p>` : ''}
  </form>`;
}

export function renderRequestRoute(request) {
  const steps = request?.route?.steps ?? [];
  if (!steps.length) return '';
  return `<section class="card padded details"><h2>${escape(t('承認の流れ'))}</h2><ol class="approval-steps">${steps.map((step, index) => {
    const current = index === request.route.current_index && request.workflow_state?.startsWith('step-');
    return `<li${current ? ' aria-current="step" class="active"' : ''}><strong>${escape(step.title)}</strong>
      <small>${escape(step.approver_name)} · ${escape(step.kind === 'group' ? t('グループ指名') : step.kind === 'manager' ? t('上長') : t('指名'))}</small></li>`;
  }).join('')}</ol></section>`;
}

export function renderHistory(history = []) {
  if (!history.length) return '<p class="muted">承認の記録はまだありません。</p>';
  return `<ol class="approval-history">${history.map((entry) => `<li>
    <strong>${escape(entry.action === 'catalog.cancel' ? t('申請の取消')
      : entry.action === 'catalog.resubmit' ? t('再申請')
        : (entry.step_title ?? (entry.step === 'manager' ? '上長' : 'システム責任者')))}${entry.decision ? ` · ${escape(labels[entry.decision] ?? entry.decision)}` : ''}</strong>
    <small>${escape(entry.actor)}${entry.delegated_from_name ? `（${escape(entry.delegated_from_name)} の代理）` : ''}
      ${entry.content_version ? `· v${escape(entry.content_version)} ` : ''}· ${escape(entry.decided_at)}</small>
    ${entry.reason ? `<p>${escape(entry.reason)}</p>` : ''}
  </li>`).join('')}</ol>`;
}

export function renderDelegationPanel({ user = null, delegations = [], candidates = [], now = new Date().toISOString() }) {
  const rows = delegations.map((entry) => {
    const effective = entry.effective_state ?? (entry.state === 'cancelled' ? 'cancelled'
      : entry.starts_at > now ? 'scheduled' : entry.ends_at < now ? 'expired' : 'active');
    const other = entry.delegator_id === user?.id ? entry.delegate_name : entry.delegator_name;
    const direction = entry.delegator_id === user?.id ? '代理者' : '委任元';
    return `<li class="delegation-row" data-delegation-id="${escape(entry.id)}">
      <span><strong>${escape(other)}</strong><small>${escape(direction)} · ${escape(entry.starts_at.slice(0, 10))} 〜 ${escape(entry.ends_at.slice(0, 10))}</small>
        ${entry.reason ? `<p>${escape(entry.reason)}</p>` : ''}</span>
      <span class="badge ${effective === 'active' ? 'resolved' : effective === 'cancelled' ? 'closed' : 'pending'}">${escape(labels[effective] ?? effective)}</span>
      ${entry.can_cancel ? `<button type="button" class="button secondary" data-cancel-delegation="${escape(entry.id)}" data-version="${escape(entry.version)}">委任を取り消す</button>` : ''}
    </li>`;
  }).join('');
  return `<section class="card padded workflow-delegation" data-user="${escape(user?.id ?? '')}">
    <h2>承認の委任</h2>
    <p class="muted">期間内だけ、指名された代理者が承認できます。本人・依頼者・無効な利用者は指定できません。</p>
    ${rows ? `<ul class="delegation-list">${rows}</ul>` : '<p class="muted">現在の委任はありません。</p>'}
    <form id="workflow-delegation-form" class="form-stack">
      <div class="catalog-field"><label for="workflow-delegate">代理者</label>
        <select id="workflow-delegate" name="delegateId" required>${optionList(
          candidates.map((entry) => ({ value: entry.id, label: `${entry.name}（${entry.role === 'admin' ? '管理者' : '担当者'}）` })),
          '', '選択してください')}</select></div>
      <label>開始日<input type="date" name="startsAt" required></label>
      <label>終了日<input type="date" name="endsAt" required></label>
      <div class="catalog-field"><label for="workflow-delegation-reason">理由</label>
        <textarea id="workflow-delegation-reason" name="reason" rows="2" maxlength="600" required></textarea></div>
      <p class="form-error" hidden></p>
      <div class="form-actions"><button class="button primary" type="submit">委任する</button></div>
    </form>
  </section>`;
}

function formAnswers(form, fields) {
  const data = new FormData(form);
  const result = {};
  for (const entry of fields) {
    if (entry.type === 'multiselect') {
      const values = data.getAll(entry.key).map(String);
      if (values.length) result[entry.key] = values;
    } else if (entry.type === 'checkbox') {
      result[entry.key] = data.has(entry.key);
    } else {
      const value = data.get(entry.key);
      if (value !== null) result[entry.key] = String(value);
    }
  }
  return result;
}

export function runtimeRequestPayload(form) {
  const fields = [...form.querySelectorAll('[data-field-key]')].map((wrapper) => {
    const input = wrapper.querySelector('input,select,textarea');
    return { wrapper, input };
  }).filter(({ input }) => input && !input.disabled).map(({ wrapper, input }) => ({
    key: wrapper.dataset.fieldKey,
    type: input.multiple ? 'multiselect' : input.type === 'checkbox' ? 'checkbox'
      : input.tagName === 'TEXTAREA' ? 'textarea' : input.type === 'number' ? 'number'
        : input.tagName === 'SELECT' ? 'select' : 'text',
  }));
  return { itemId: form.dataset.itemId, revision: Number(form.dataset.revision), answers: formAnswers(form, fields) };
}

function runtimeControls(form) {
  return [...form.querySelectorAll('[data-field-key]')].map((wrapper) => ({
    wrapper,
    input: wrapper.querySelector('input,select,textarea'),
  })).filter((entry) => entry.input);
}

function runtimeValue(input) {
  if (input.type === 'checkbox') return input.checked ? 'true' : 'false';
  if (input.multiple) return [...input.selectedOptions].map((option) => option.value);
  return input.value;
}

// Re-evaluate visibleWhen after any value change. Hidden answers are disabled so
// FormData, runtimeRequestPayload() and the browser validation API all omit them.
export function refreshRuntimeForm(form) {
  if (!form) return;
  const visibleValues = {};
  for (const { wrapper, input } of runtimeControls(form)) {
    if (input.dataset.required === undefined) input.dataset.required = String(input.required);
    let visible = true;
    if (wrapper.dataset.visibleWhen) {
      let condition = null;
      try { condition = JSON.parse(wrapper.dataset.visibleWhen); } catch { /* keep visible */ }
      if (condition) visible = conditionMatches(condition, visibleValues);
    }
    wrapper.classList.toggle('is-hidden', !visible);
    input.disabled = !visible;
    input.required = visible && input.dataset.required === 'true';
    if (visible) visibleValues[input.name] = runtimeValue(input);
  }
}

export function bindRuntimeRequestForm(form, onSubmit) {
  if (!form) return () => {};
  const refresh = () => refreshRuntimeForm(form);
  form.addEventListener('change', refresh);
  form.addEventListener('input', refresh);
  refresh();
  const submit = (event) => {
    event.preventDefault();
    onSubmit?.(runtimeRequestPayload(form), form);
  };
  form.addEventListener('submit', submit);
  return () => {
    form.removeEventListener('change', refresh);
    form.removeEventListener('input', refresh);
    form.removeEventListener('submit', submit);
  };
}

export function bindDecisionForm(form, onSubmit) {
  if (!form) return () => {};
  const choice = form.querySelector('[name="decision"]');
  const reason = form.querySelector('[name="reason"]');
  const refresh = () => {
    if (!choice || !reason) return;
    reason.required = ['reject', 'return'].includes(choice.value);
  };
  choice?.addEventListener('change', refresh);
  refresh();
  const submit = (event) => {
    event.preventDefault();
    onSubmit?.({
      version: Number(form.dataset.version),
      decision: choice?.value,
      reason: reason?.value ?? '',
    }, form);
  };
  form.addEventListener('submit', submit);
  return () => {
    choice?.removeEventListener('change', refresh);
    form.removeEventListener('submit', submit);
  };
}

export function delegationPayload(form) {
  const data = new FormData(form);
  return {
    delegateId: String(data.get('delegateId') ?? ''),
    startsAt: String(data.get('startsAt') ?? ''),
    endsAt: String(data.get('endsAt') ?? ''),
    reason: String(data.get('reason') ?? ''),
  };
}

export function bindDelegationPanel(panel, handlers = {}) {
  if (!panel) return () => {};
  const form = panel.querySelector('#workflow-delegation-form');
  const submit = (event) => {
    event.preventDefault();
    handlers.create?.(delegationPayload(form), form);
  };
  form?.addEventListener('submit', submit);
  const buttons = [...panel.querySelectorAll('[data-cancel-delegation]')].map((button) => {
    const cancel = () => handlers.cancel?.({
      id: button.dataset.cancelDelegation, version: Number(button.dataset.version),
    }, button);
    button.addEventListener('click', cancel);
    return { button, cancel };
  });
  return () => {
    form?.removeEventListener('submit', submit);
    for (const { button, cancel } of buttons) button.removeEventListener('click', cancel);
  };
}

export const workflowRuntimeUi = {
  renderRuntimeFields,
  renderRuntimeRequestForm,
  renderDecisionForm,
  renderRequestRoute,
  renderHistory,
  renderDelegationPanel,
  runtimeRequestPayload,
  refreshRuntimeForm,
  bindRuntimeRequestForm,
  bindDecisionForm,
  bindDelegationPanel,
  delegationPayload,
};
