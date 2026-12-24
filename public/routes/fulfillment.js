/**
 * Onboarding/offboarding task templates (#fulfillment, administrators).
 *
 * Lists the catalog items with their template revision and edits one item's
 * tasks in the detail pane. Saving appends a new revision; approved requests
 * of the item then get one child task per row, with a due date counted in
 * business days on the SLA calendar. Loaded only for #fulfillment.
 */
import { api, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, icon, time } from '../ui.js';
import { empty } from '../views/common.js';

const checks = {
  none: '確認なし',
  asset_recall: '資産の回収（対象者の資産がなくなると完了できる）',
  account_disabled: 'アカウントの停止（対象者の利用者が無効になると完了できる）',
  license_recall: 'ライセンスの回収（対象者の SaaS の席がなくなると完了できる）',
};
const checkShort = { asset_recall: '資産の回収', account_disabled: 'アカウントの停止', license_recall: 'ライセンスの回収' };

function taskSlug(value, maxLength = 40) {
  const parts = String(value ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .split(/[^a-z0-9]+/).filter(Boolean);
  if (!parts.length) return '';
  let slug = parts.join('-').replace(/^-+|-+$/g, '').slice(0, maxLength).replace(/-+$/g, '');
  if (!slug) return '';
  if (!/^[a-z]/.test(slug)) slug = ('task-' + slug).slice(0, maxLength).replace(/-+$/g, '');
  return slug;
}

export function autoTaskKey(title, taken = [], fallback = 'task') {
  let base = taskSlug(title, 40);
  if (!base) {
    base = String(fallback ?? '').trim().toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
    if (!base || !/^[a-z]/.test(base)) base = 'task';
  }
  const used = new Set((taken ?? []).map((entry) => String(entry ?? '')));
  if (!used.has(base)) return base;
  for (let index = 2; index < 10000; index += 1) {
    const suffix = '-' + index;
    const prefix = base.slice(0, Math.max(0, 40 - suffix.length)).replace(/-+$/g, '');
    const candidate = (prefix || 't') + suffix;
    if (!used.has(candidate)) return candidate;
  }
  return base.slice(0, 40);
}

function option(value, text, selected) {
  return `<option value="${e(value)}"${value === selected ? ' selected' : ''}>${e(text)}</option>`;
}

function itemRow(item, active) {
  const summary = item.revision
    ? `v${item.revision} · 作業 ${item.task_count} 件${item.checks.length ? ` · ${item.checks.map((kind) => checkShort[kind]).join('・')}` : ''}`
    : 'テンプレートなし（作業チケット1件だけを作成）';
  return `<button type="button" class="row operation-row${active === item.item_id ? ' active' : ''}" data-open="${e(item.item_id)}" data-row-id="${e(item.item_id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon(item.task_count ? 'check' : 'grid')}</span>
    <span class="operation-info"><strong>${e(item.title)}</strong>
      <span class="operation-state">${e(summary)}</span>
      ${item.updated_at ? `<small>${item.updated_by ? `${e(item.updated_by)}・` : ''}${time(item.updated_at)}</small>` : ''}</span>
  </button>`;
}

function taskRow(task, data, index) {
  const dates = data.item.fields.filter((field) => field.type === 'date');
  return `<fieldset class="task-row" data-task-row>
    <legend>作業 <span data-task-number>${index + 1}</span></legend>
    <div class="form-grid">
      <label>題名<input data-name="title" required maxlength="60" value="${e(task.title ?? '')}"></label>
      <label>キー（英小文字）<input data-name="key" required maxlength="40" pattern="[a-z][a-z0-9\\-]*" data-auto="${task.key ? 'false' : 'true'}" value="${e(task.key ?? '')}"></label>
    </div>
    <div class="form-grid">
      <label>担当グループ<select data-name="groupId" required>
        ${data.groups.map((group) => option(group.id, group.name, task.groupId ?? '')).join('')}
      </select></label>
      <label>完了の確認<select data-name="check">
        ${Object.entries(checks).map(([value, text]) => option(value, text, task.check ?? 'none')).join('')}
      </select></label>
    </div>
    <div class="form-grid">
      <label>期日の基準<select data-name="dueField">
        ${option('approval', '承認日', task.dueField ?? 'approval')}
        ${dates.map((field) => option(field.key, field.label, task.dueField ?? '')).join('')}
      </select></label>
      <label>営業日（前はマイナス）<input data-name="dueOffset" type="number" min="-60" max="60" step="1" value="${e(task.dueOffset ?? 0)}"></label>
    </div>
    <label>手順メモ<textarea data-name="note" maxlength="600" rows="2">${e(task.note ?? '')}</textarea></label>
    <div class="form-actions"><button type="button" class="button secondary" data-action="fulfillment-remove-task">この作業を削除</button></div>
  </fieldset>`;
}

function templateForm(data) {
  const template = data.template ?? { subjectField: null, tasks: [] };
  const texts = data.item.fields.filter((field) => field.type === 'text');
  return `<form id="fulfillment-template" class="form-stack" data-item="${e(data.item.item_id)}" data-revision="${e(data.revision)}">
    <p class="muted">承認されると、作業チケットの下に作業ごとの子タスクを作ります。子タスクは依頼者に表示されず、依頼者は作業チケットで題名・状態・期日だけを見ます。期日は SLA の営業日カレンダーで数えます。</p>
    <label>対象者のメールアドレスの項目<select name="subjectField">
      ${option('', 'なし', template.subjectField ?? '')}
      ${texts.map((field) => option(field.key, field.label, template.subjectField ?? '')).join('')}
    </select><small class="muted">退職のように既存の利用者が対象の場合に選びます。承認時に一致する利用者がいないと承認できません。資産の回収・アカウントの停止の確認に必要です。</small></label>
    <div data-task-rows>${template.tasks.map((task, index) => taskRow(task, data, index)).join('')}</div>
    <template data-task-template>${taskRow({ dueField: 'approval', dueOffset: 0, check: 'none', groupId: data.groups[0]?.id }, data, 0)}</template>
    <div class="form-actions"><button type="button" class="button secondary" data-action="fulfillment-add-task">${icon('plus')} 作業を追加</button></div>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button class="button primary">保存（v${e(data.revision + 1)} として公開）</button></div>
    ${data.history.length ? `<details><summary>版の履歴</summary><ul class="plain-list">${data.history.map((entry) =>
      `<li>v${e(entry.revision)} · 作業 ${e(entry.task_count)} 件 · ${entry.created_by ? `${e(entry.created_by)}・` : '初期データ・'}${time(entry.created_at)}</li>`).join('')}</ul></details>` : ''}
  </form>`;
}

export async function render() {
  const { params, signal, user } = state;
  if (user.role !== 'admin') {
    return `<div class="page-heading"><div><h1>承認後の作業</h1><p>このページは管理者だけが使えます。</p></div></div>`;
  }
  const id = params.get('id');
  const list = await api('fulfillment-templates', { signal });
  if (signal.aborted) return null;
  if (id) {
    try {
      const data = await api('fulfillment-templates/' + encodeURIComponent(id), { signal });
      if (signal.aborted) return null;
      showDetail({ label: '承認後の作業', id, ref: '', title: data.item.title, body: templateForm(data) });
    } catch (error) {
      if (error.status === 401) throw error;
      showDetailError({ label: '承認後の作業', id, title: '承認後の作業', error });
    }
  }
  return `<div class="page-heading"><div><h1>承認後の作業</h1>
      <p>申請種別ごとに、承認後に並行して進める作業（担当グループ・期日・完了の確認）を定めます。保存するたびに新しい版になり、以後に承認された申請から使われます。</p></div></div>
    <section class="card list"><div class="card-heading"><h2>申請種別</h2></div>
      ${list.items.length ? list.items.map((item) => itemRow(item, id)).join('') : empty('申請種別がありません。')}
    </section>`;
}

function renumber(form) {
  form.querySelectorAll('[data-task-row] [data-task-number]').forEach((slot, index) => { slot.textContent = String(index + 1); });
}

export function submitForm(form, values) {
  if (form.id !== 'fulfillment-template') return false;
  const rows = [...form.querySelectorAll('[data-task-rows] [data-task-row]')];
  const keyInputs = rows.map((row) => row.querySelector('[data-name="key"]'));
  for (let index = 0; index < rows.length; index += 1) {
    const input = keyInputs[index];
    if (!input || input.value.trim()) continue;
    const others = keyInputs.filter((_, other) => other !== index)
      .map((entry) => entry?.value.trim() ?? '').filter(Boolean);
    const title = rows[index].querySelector('[data-name="title"]')?.value ?? '';
    input.value = autoTaskKey(title, others, 'task');
  }
  const tasks = rows.map((row) => {
    const value = (name) => row.querySelector(`[data-name="${name}"]`)?.value ?? '';
    return {
      key: value('key').trim(), title: value('title').trim(), groupId: value('groupId'),
      dueField: value('dueField'), dueOffset: Number(value('dueOffset')), check: value('check'), note: value('note'),
    };
  });
  submit(form, 'fulfillment-templates/' + encodeURIComponent(form.dataset.item), 'PUT', {
    revision: Number(form.dataset.revision), subjectField: values.subjectField || null, tasks,
  }, () => update('作業テンプレートを保存しました。'));
  return true;
}

export function input(event) {
  if (!event.target?.matches) return false;
  const form = event.target.closest?.('#fulfillment-template');
  if (!form) return false;
  if (event.target.matches('[data-name="key"]')) {
    event.target.dataset.auto = 'false';
    return false;
  }
  if (event.target.matches('[data-name="title"]')) {
    const row = event.target.closest('[data-task-row]');
    const key = row?.querySelector('[data-name="key"]');
    if (key && (key.dataset.auto === 'true' || !key.value.trim())) {
      const others = [...form.querySelectorAll('[data-task-rows] [data-task-row] [data-name="key"]')]
        .filter((entry) => entry !== key).map((entry) => entry.value.trim()).filter(Boolean);
      const generated = autoTaskKey(event.target.value, others, key.value.trim() || 'task');
      if (generated) {
        key.value = generated;
        key.dataset.auto = 'true';
      }
    }
  }
  return false;
}

export async function action(name, button) {
  if (name === 'fulfillment-add-task') {
    const form = button.closest('form');
    const template = form?.querySelector('[data-task-template]');
    if (!template) return true;
    const existing = [...form.querySelectorAll('[data-task-rows] [data-task-row] [data-name="key"]')]
      .map((entry) => entry.value.trim()).filter(Boolean);
    form.querySelector('[data-task-rows]').append(template.content.cloneNode(true));
    const row = form.querySelector('[data-task-rows] [data-task-row]:last-child');
    const key = row?.querySelector('[data-name="key"]');
    if (key) {
      key.value = autoTaskKey('', existing, 'task');
      key.dataset.auto = 'true';
    }
    renumber(form);
    row?.querySelector('[data-name="title"]')?.focus();
    return true;
  }
  if (name === 'fulfillment-remove-task') {
    const form = button.closest('form');
    button.closest('[data-task-row]')?.remove();
    if (form) renumber(form);
    return true;
  }
  return false;
}

