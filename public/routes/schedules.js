/**
 * Scheduled tickets (#schedules).
 *
 * Staff list schedules, see the next three occurrences or the contracts in a
 * renewal schedule's window, the runs so far, and create a ticket now.
 * Administrators and members of a schedule's group edit it. Loaded only for
 * #schedules.
 */
import { api, notify, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { badge, escape as e, getLanguage, icon, number, time } from '../ui.js';
import { empty } from '../views/common.js';

const copy = {
  ja: {
    title: '定期起票',
    intro: '月次のパッチ適用やバックアップの確認のような定期作業と、保守契約・SaaS の更新を、決まった日にチケットとして起票します。',
    add: '定期起票を登録', active: '有効', inactive: '無効', none: '有効な定期起票はありません。', noneInactive: '無効な定期起票はありません。',
    newSchedule: '新しい定期起票', missing: 'この定期起票は表示できません。', readOnly: '担当グループの所属者と管理者だけが変更できます。',
    kinds: { recurring: '周期', renewal: '契約の更新' },
    name: '名前', kind: '種類', ticketTitle: 'チケットの件名', ticketTitleHint: '{date}（日付）、{month}（年月）を差し込めます。契約の更新では {name}（対象）も使えます。',
    description: 'チケットの詳細', category: 'カテゴリ', ticketKind: 'チケットの種類', ticketKinds: { request: 'サービス要求', incident: '障害・問い合わせ' },
    impact: '影響度', urgency: '緊急度', levels: { 1: '高', 2: '中', 3: '低' }, group: '担当グループ', assignee: '担当者', unassigned: '未割り当て',
    activeLabel: '有効にする', skipIfOpen: '前回のチケットが未解決なら、今回は起票しない', whenOpen: '未解決のとき', skipShort: '前回が未解決なら起票しない',
    frequency: '周期', frequencies: { daily: '毎日', weekly: '毎週', monthly: '毎月' }, every: '間隔',
    everyUnit: { daily: '日ごと', weekly: '週ごと', monthly: 'か月ごと' }, weekdays: '曜日', weekdayNames: ['日', '月', '火', '水', '木', '金', '土'],
    monthMode: '毎月の日', byDate: '日付', byWeekday: '第N曜日', monthDay: '日', lastDay: '末日',
    monthWeek: '週', monthWeeks: { 1: '第1', 2: '第2', 3: '第3', 4: '第4', 5: '最終' }, monthWeekday: '曜日', timeOfDay: '時刻', startsOn: '開始日',
    source: '対象', sources: { asset_contract: '資産の保守契約', saas_license: 'SaaS の更新日' }, leadDays: '何日前に起票するか',
    save: '保存', create: '登録', created: '定期起票を登録しました。', saved: '定期起票を保存しました。', edit: '内容を編集',
    next: '次回', noNext: '次回の予定はありません。', upcoming: '今後の予定', targets: '対象（期限の近い順）', noTargets: '対象はありません。',
    createOn: '起票日', dueOn: '期限', ticketed: '起票済み',
    requester: '起票者', requesterInactive: '起票者が無効です。保存し直すと、保存した人が起票者になります。',
    runNow: '今すぐ起票', ranNow: 'チケットを起票しました。', runs: '実行履歴', noRuns: 'まだ実行されていません。',
    outcomes: { created: '起票', skipped_open: '前回が未解決のため見送り', requester_inactive: '起票者が無効', group_inactive: '担当グループが無効' },
    missed: '{n} 回分を飛ばした', manual: '手動', createdCount: '起票 {n} 件',
    renewalSummary: '{source}の{n}日前', everyDays: '{n}日ごと', everyWeeks: '{n}週ごと', everyMonths: '{n}か月ごと', ordinal: '{n}日',
  },
  en: {
    title: 'Scheduled tickets',
    intro: 'Create tickets for routine work such as monthly patching and backup checks, and for support contract and SaaS renewals, on the right day.',
    add: 'Add a schedule', active: 'Active', inactive: 'Inactive', none: 'No active schedules.', noneInactive: 'No inactive schedules.',
    newSchedule: 'New schedule', missing: 'This schedule cannot be shown.', readOnly: 'Only members of the support group and administrators can change it.',
    kinds: { recurring: 'Recurring', renewal: 'Renewal' },
    name: 'Name', kind: 'Type', ticketTitle: 'Ticket title', ticketTitleHint: 'Use {date} (date) and {month} (month). Renewals can also use {name} (the item).',
    description: 'Ticket details', category: 'Category', ticketKind: 'Ticket type', ticketKinds: { request: 'Service request', incident: 'Incident' },
    impact: 'Impact', urgency: 'Urgency', levels: { 1: 'High', 2: 'Medium', 3: 'Low' }, group: 'Support group', assignee: 'Assignee', unassigned: 'Unassigned',
    activeLabel: 'Active', skipIfOpen: 'Skip when the previous ticket is still open', whenOpen: 'If still open', skipShort: 'Skip while the previous ticket is open',
    frequency: 'Repeats', frequencies: { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }, every: 'Every',
    everyUnit: { daily: 'days', weekly: 'weeks', monthly: 'months' }, weekdays: 'Days', weekdayNames: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    monthMode: 'Day of the month', byDate: 'Date', byWeekday: 'Nth weekday', monthDay: 'Day', lastDay: 'Last day',
    monthWeek: 'Week', monthWeeks: { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: 'Last' }, monthWeekday: 'Weekday', timeOfDay: 'Time', startsOn: 'Starts on',
    source: 'Items', sources: { asset_contract: 'Asset support contracts', saas_license: 'SaaS renewal dates' }, leadDays: 'Days before',
    save: 'Save', create: 'Add', created: 'Schedule added.', saved: 'Schedule saved.', edit: 'Edit',
    next: 'Next', noNext: 'No upcoming run.', upcoming: 'Upcoming', targets: 'Items (soonest first)', noTargets: 'No items.',
    createOn: 'Created on', dueOn: 'Due', ticketed: 'Created',
    requester: 'Requester', requesterInactive: 'The requester is inactive. Saving the schedule makes you the requester.',
    runNow: 'Create now', ranNow: 'Ticket created.', runs: 'Runs', noRuns: 'No runs yet.',
    outcomes: { created: 'Created', skipped_open: 'Skipped: previous ticket open', requester_inactive: 'Requester inactive', group_inactive: 'Group inactive' },
    missed: '{n} missed', manual: 'Manual', createdCount: '{n} created',
    renewalSummary: '{n} days before {source}', everyDays: 'every {n} days', everyWeeks: 'every {n} weeks', everyMonths: 'every {n} months', ordinal: 'day {n}',
  },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}
const categoryNames = { ja: { account: 'アカウント', device: '端末', network: 'ネットワーク', software: 'ソフトウェア', other: 'その他' },
  en: { account: 'Account', device: 'Device', network: 'Network', software: 'Software', other: 'Other' } };

function option(value, text, selected) {
  return `<option value="${e(value)}"${String(value) === String(selected) ? ' selected' : ''}>${e(text)}</option>`;
}

/** One line for the plan: 毎月 第2火曜日 9:00, 毎週 月・木 8:30, or 保守契約の30日前. */
export function summary(schedule) {
  if (schedule.kind === 'renewal') return l('renewalSummary', { source: l('sources')[schedule.source], n: schedule.leadDays });
  const days = l('weekdayNames');
  const every = schedule.every > 1
    ? ' ' + l(schedule.frequency === 'daily' ? 'everyDays' : schedule.frequency === 'weekly' ? 'everyWeeks' : 'everyMonths', { n: schedule.every })
    : '';
  let when = '';
  if (schedule.frequency === 'weekly') when = schedule.weekdays.map((day) => days[day]).join(lang() === 'en' ? ', ' : '・');
  if (schedule.frequency === 'monthly') {
    when = schedule.monthDay !== null
      ? (schedule.monthDay === 0 ? l('lastDay') : l('ordinal', { n: schedule.monthDay }))
      : `${l('monthWeeks')[schedule.monthWeek]}${lang() === 'en' ? ' ' : ''}${days[schedule.monthWeekday]}${lang() === 'en' ? '' : '曜日'}`;
  }
  return [l('frequencies')[schedule.frequency] + every, when, schedule.time].filter(Boolean).join(' ');
}

function outcomeBadge(outcome) {
  if (!outcome) return '';
  const tone = outcome === 'created' ? 'resolved' : outcome === 'skipped_open' ? 'pending' : 'open';
  return `<span class="badge ${tone}"><i></i>${e(l('outcomes')[outcome] ?? outcome)}</span>`;
}

function scheduleRow(schedule, active) {
  const next = schedule.kind === 'recurring'
    ? (schedule.nextRunAt ? `${e(l('next'))} ${time(schedule.nextRunAt)}` : e(l('noNext'))) : e(l('kinds').renewal);
  return `<button type="button" class="row operation-row${active === schedule.id ? ' active' : ''}" data-open="${e(schedule.id)}" data-row-id="${e(schedule.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon('repeat')}</span>
    <span class="operation-info"><strong>${e(schedule.name)}</strong>
      <span class="operation-state">${e(summary(schedule))} · ${next} ${outcomeBadge(schedule.lastOutcome)}</span>
      <small>${e(schedule.groupName)} · ${e(l('createdCount', { n: schedule.createdCount }))}${schedule.requesterActive ? '' : ` · ${e(l('requesterInactive'))}`}</small></span>
  </button>`;
}

function weekdayBoxes(selected) {
  return `<fieldset class="weekday-pick"><legend>${e(l('weekdays'))}</legend>${l('weekdayNames').map((name, day) =>
    `<label class="check"><input type="checkbox" name="weekdays" value="${day}"${selected.includes(day) ? ' checked' : ''}> ${e(name)}</label>`).join('')}</fieldset>`;
}

function scheduleForm(schedule, options) {
  const isNew = !schedule.id;
  const kind = schedule.kind ?? 'recurring';
  const frequency = schedule.frequency ?? 'monthly';
  const byWeekday = schedule.monthWeek !== null && schedule.monthWeek !== undefined;
  const groupId = schedule.groupId ?? options.groups[0]?.id ?? '';
  const agents = options.agents.filter((agent) => agent.group_id === groupId);
  const days = l('weekdayNames');
  const visible = {
    recurring: kind === 'recurring', renewal: kind === 'renewal',
    weekly: kind === 'recurring' && frequency === 'weekly', monthly: kind === 'recurring' && frequency === 'monthly',
    'month-date': !byWeekday, 'month-weekday': byWeekday,
  };
  const show = (name) => `data-show="${name}"${visible[name] ? '' : ' hidden'}`;
  return `<form id="schedule-form" class="form-stack" data-id="${e(schedule.id ?? '')}" data-version="${e(schedule.version ?? '')}" data-kind="${e(kind)}" data-frequency="${e(frequency)}" data-month-mode="${byWeekday ? 'weekday' : 'date'}">
    <label>${e(l('name'))}<input name="name" required maxlength="80" value="${e(schedule.name ?? '')}"></label>
    ${isNew ? `<label>${e(l('kind'))}<select name="kind" data-schedule-field="kind">${Object.entries(l('kinds')).map(([value, text]) => option(value, text, kind)).join('')}</select></label>` : ''}
    <div class="form-grid" ${show('recurring')}>
      <label>${e(l('frequency'))}<select name="frequency" data-schedule-field="frequency">${Object.entries(l('frequencies')).map(([value, text]) => option(value, text, frequency)).join('')}</select></label>
      <label>${e(l('every'))}<span class="inline-unit"><input name="every" type="number" min="1" max="30" value="${e(schedule.every ?? 1)}"><span data-every-unit>${e(l('everyUnit')[frequency])}</span></span></label>
    </div>
    <div ${show('weekly')}>${weekdayBoxes(schedule.weekdays ?? [1])}</div>
    <div ${show('monthly')} class="form-stack">
      <label>${e(l('monthMode'))}<select name="monthMode" data-schedule-field="monthMode">${option('date', l('byDate'), byWeekday ? 'weekday' : 'date')}${option('weekday', l('byWeekday'), byWeekday ? 'weekday' : 'date')}</select></label>
      <label ${show('month-date')}>${e(l('monthDay'))}<select name="monthDay">${[...Array(31)].map((_, index) => option(index + 1, l('ordinal', { n: index + 1 }), schedule.monthDay ?? 1)).join('')}${option(0, l('lastDay'), schedule.monthDay ?? 1)}</select></label>
      <div class="form-grid" ${show('month-weekday')}>
        <label>${e(l('monthWeek'))}<select name="monthWeek">${Object.entries(l('monthWeeks')).map(([value, text]) => option(value, text, schedule.monthWeek ?? 2)).join('')}</select></label>
        <label>${e(l('monthWeekday'))}<select name="monthWeekday">${days.map((name, day) => option(day, name, schedule.monthWeekday ?? 2)).join('')}</select></label>
      </div>
    </div>
    <div class="form-grid" ${show('recurring')}>
      <label>${e(l('timeOfDay'))}<input name="time" type="time" value="${e(schedule.time ?? '09:00')}"></label>
      <label>${e(l('startsOn'))}<input name="startsOn" type="date" value="${e(schedule.startsOn ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' }))}"></label>
    </div>
    <label class="check" ${show('recurring')}><input type="checkbox" name="skipIfOpen"${schedule.skipIfOpen === false ? '' : ' checked'}> ${e(l('skipIfOpen'))}</label>
    <div class="form-grid" ${show('renewal')}>
      <label>${e(l('source'))}<select name="source">${Object.entries(l('sources')).map(([value, text]) => option(value, text, schedule.source ?? 'asset_contract')).join('')}</select></label>
      <label>${e(l('leadDays'))}<input name="leadDays" type="number" min="1" max="180" value="${e(schedule.leadDays ?? 30)}"></label>
    </div>
    <label>${e(l('ticketTitle'))}<input name="title" required maxlength="120" value="${e(schedule.title ?? '')}"><small class="muted">${e(l('ticketTitleHint'))}</small></label>
    <label>${e(l('description'))}<textarea name="description" maxlength="4000" rows="4">${e(schedule.description ?? '')}</textarea></label>
    <div class="form-grid">
      <label>${e(l('category'))}<select name="category">${Object.entries(categoryNames[lang()]).map(([value, text]) => option(value, text, schedule.category ?? 'software')).join('')}</select></label>
      <label>${e(l('ticketKind'))}<select name="ticketKind">${Object.entries(l('ticketKinds')).map(([value, text]) => option(value, text, schedule.ticketKind ?? 'request')).join('')}</select></label>
      <label>${e(l('impact'))}<select name="impact">${[1, 2, 3].map((level) => option(level, l('levels')[level], schedule.impact ?? 3)).join('')}</select></label>
      <label>${e(l('urgency'))}<select name="urgency">${[1, 2, 3].map((level) => option(level, l('levels')[level], schedule.urgency ?? 3)).join('')}</select></label>
      <label>${e(l('group'))}<select name="groupId" required data-schedule-field="group">${options.groups.map((group) => option(group.id, group.name, groupId)).join('')}</select></label>
      <label>${e(l('assignee'))}<select name="assigneeId" data-assignee-select>${option('', l('unassigned'), schedule.assigneeId ?? '')}${agents.map((agent) => option(agent.id, agent.name, schedule.assigneeId ?? '')).join('')}</select></label>
    </div>
    <label class="check"><input type="checkbox" name="active"${schedule.active === false ? '' : ' checked'}> ${e(l('activeLabel'))}</label>
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button class="button primary">${e(l(isNew ? 'create' : 'save'))}</button></div>
  </form>`;
}

let assignmentOptions = null;
async function loadOptions(signal) {
  assignmentOptions ??= api('assignment-options', { signal }).catch((error) => { assignmentOptions = null; throw error; });
  return assignmentOptions;
}

function runList(runs) {
  if (!runs.length) return `<p class="muted">${e(l('noRuns'))}</p>`;
  return `<ul class="plain-list schedule-runs">${runs.map((run) => `<li>
    <span>${outcomeBadge(run.outcome)} <small class="muted">${time(run.ranAt)}${run.occurrence.startsWith('manual:') ? ` · ${e(l('manual'))}` : ''}${run.missed ? ` · ${e(l('missed', { n: run.missed }))}` : ''}</small></span>
    ${run.ticketId ? `<a href="#tickets?id=${e(run.ticketId)}">${number(run.number, run.kind)} ${e(run.title)}</a> ${badge(run.status)}` : ''}
  </li>`).join('')}</ul>`;
}

function planList(data) {
  const { schedule } = data;
  if (schedule.kind === 'recurring') {
    if (!data.upcoming.length) return `<p class="muted">${e(l('noNext'))}</p>`;
    return `<ol class="plain-list schedule-plan">${data.upcoming.map((at) => `<li>${time(at)}</li>`).join('')}</ol>`;
  }
  if (!data.targets.length) return `<p class="muted">${e(l('noTargets'))}</p>`;
  return `<ul class="plain-list schedule-runs">${data.targets.map((target) => `<li>
    <span><strong>${e(target.name)}</strong> <small class="muted">${e(l('dueOn'))} ${e(target.dueOn)} · ${e(l('createOn'))} ${e(target.createOn)}</small></span>
    ${target.ticketId ? `<a href="#tickets?id=${e(target.ticketId)}">${e(l('ticketed'))}</a>` : ''}</li>`).join('')}</ul>`;
}

function detail(data, options) {
  const { schedule } = data;
  return `${schedule.requesterActive ? '' : `<div class="impact-box">${e(l('requesterInactive'))}</div>`}
    <dl class="props">
      <dt>${e(l('kind'))}</dt><dd>${e(l('kinds')[schedule.kind])}${schedule.active ? '' : ` · ${e(l('inactive'))}`}</dd>
      <dt>${e(l(schedule.kind === 'recurring' ? 'frequency' : 'source'))}</dt><dd>${e(summary(schedule))}</dd>
      <dt>${e(l('ticketTitle'))}</dt><dd>${e(schedule.title)}</dd>
      <dt>${e(l('group'))}</dt><dd>${e(schedule.groupName)}${schedule.assigneeName ? ` · ${e(schedule.assigneeName)}` : ''}</dd>
      <dt>${e(l('requester'))}</dt><dd>${e(schedule.requesterName)}</dd>
      ${schedule.kind === 'recurring' && schedule.skipIfOpen ? `<dt>${e(l('whenOpen'))}</dt><dd>${e(l('skipShort'))}</dd>` : ''}
    </dl>
    ${schedule.canManage && schedule.kind === 'recurring' && schedule.active
      ? `<div class="form-actions"><button type="button" class="button secondary" data-action="schedule-run" data-id="${e(schedule.id)}">${e(l('runNow'))}</button></div>` : ''}
    <h3>${e(l(schedule.kind === 'recurring' ? 'upcoming' : 'targets'))}</h3>${planList(data)}
    <h3>${e(l('runs'))}</h3>${runList(data.runs)}
    ${schedule.canManage ? `<details><summary>${e(l('edit'))}</summary>${scheduleForm(schedule, options)}</details>` : `<p class="muted">${e(l('readOnly'))}</p>`}`;
}

/** Shows only the fields for the chosen type, repeat and day-of-month mode. */
function syncForm(form) {
  const kind = form.querySelector('[name="kind"]')?.value ?? form.dataset.kind;
  const frequency = form.querySelector('[name="frequency"]').value;
  const monthMode = form.querySelector('[name="monthMode"]').value;
  const visible = {
    recurring: kind === 'recurring', renewal: kind === 'renewal',
    weekly: kind === 'recurring' && frequency === 'weekly', monthly: kind === 'recurring' && frequency === 'monthly',
    'month-date': monthMode === 'date', 'month-weekday': monthMode === 'weekday',
  };
  for (const node of form.querySelectorAll('[data-show]')) node.hidden = !visible[node.dataset.show];
  const unit = form.querySelector('[data-every-unit]');
  if (unit) unit.textContent = l('everyUnit')[frequency];
}

export async function render() {
  const { params, signal, user } = state;
  if (user.role !== 'agent' && user.role !== 'admin') return null;
  const view = params.get('view') === 'inactive' ? 'inactive' : 'active';
  const id = params.get('id');
  const [data, options] = await Promise.all([api('schedules?' + new URLSearchParams({ view }), { signal }), loadOptions(signal)]);
  if (signal.aborted) return null;
  if (id === 'new' && options.groups.length) {
    showDetail({ label: l('title'), id: 'new', ref: '', title: l('newSchedule'), body: scheduleForm({}, options) });
  } else if (id && id !== 'new') {
    try {
      const found = await api('schedules/' + encodeURIComponent(id), { signal });
      if (signal.aborted) return null;
      showDetail({ label: l('title'), id, ref: '', title: found.schedule.name, body: detail(found, options) });
    } catch (error) {
      if (error.status === 401) throw error;
      showDetailError({ label: l('title'), id, title: l('title'), error: Object.assign(new Error(l('missing')), { status: error.status ?? 404 }) });
    }
  }
  const tab = (name) => `<a href="#schedules${name === 'active' ? '' : '?view=' + name}"${view === name ? ' aria-current="page"' : ''}>${e(l(name))}</a>`;
  return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>
      ${options.groups.length ? `<div class="form-actions"><a class="button primary" href="#schedules?id=new" data-open="new">${e(l('add'))}</a></div>` : ''}</div>
    <nav class="tabs" aria-label="${e(l('title'))}">${tab('active')}${tab('inactive')}</nav>
    <section class="card list"><div class="card-heading"><h2>${e(l(view))}</h2></div>
      ${data.schedules.length ? data.schedules.map((schedule) => scheduleRow(schedule, id)).join('') : empty(l(view === 'active' ? 'none' : 'noneInactive'))}
    </section>`;
}

export function change(event) {
  const target = event.target;
  const form = target.closest?.('#schedule-form');
  if (!form) return false;
  if (target.dataset.scheduleField === 'group' && assignmentOptions) {
    void assignmentOptions.then((options) => {
      const select = form.querySelector('[data-assignee-select]');
      select.innerHTML = option('', l('unassigned'), '') + options.agents.filter((agent) => agent.group_id === target.value)
        .map((agent) => option(agent.id, agent.name, '')).join('');
    });
  }
  syncForm(form);
  return true;
}

function payload(form, values, formData) {
  const checked = (name) => Boolean(form.querySelector(`[name="${name}"]`)?.checked);
  const kind = values.kind ?? form.dataset.kind;
  const body = {
    name: String(values.name ?? '').trim(), kind, title: String(values.title ?? '').trim(), description: values.description ?? '',
    category: values.category, ticketKind: values.ticketKind, impact: Number(values.impact), urgency: Number(values.urgency),
    groupId: values.groupId, assigneeId: values.assigneeId || null, active: checked('active'),
  };
  if (kind === 'renewal') return { ...body, source: values.source, leadDays: Number(values.leadDays) };
  const recurring = { ...body, frequency: values.frequency, every: Number(values.every), time: values.time, startsOn: values.startsOn, skipIfOpen: checked('skipIfOpen') };
  if (values.frequency === 'weekly') recurring.weekdays = formData.getAll('weekdays').map(Number);
  if (values.frequency === 'monthly') {
    if (values.monthMode === 'weekday') Object.assign(recurring, { monthWeek: Number(values.monthWeek), monthWeekday: Number(values.monthWeekday) });
    else recurring.monthDay = Number(values.monthDay);
  }
  return recurring;
}

export function submitForm(form, values, formData) {
  if (form.id !== 'schedule-form') return false;
  const id = form.dataset.id;
  const body = payload(form, values, formData ?? new FormData(form));
  if (!id) {
    submit(form, 'schedules', 'POST', body, async (result) => {
      await setHash('#schedules?id=' + encodeURIComponent(result.targetId));
      notify(l('created'));
    });
  } else {
    submit(form, 'schedules/' + encodeURIComponent(id), 'PATCH', { ...body, version: Number(form.dataset.version) }, () => update(l('saved')));
  }
  return true;
}

export async function action(name, button) {
  if (name !== 'schedule-run') return false;
  button.disabled = true;
  try {
    const result = await api(`schedules/${encodeURIComponent(button.dataset.id)}/run`, {
      method: 'POST', operation: crypto.randomUUID(), payload: {},
    });
    await update(result.run?.outcome === 'created' ? l('ranNow') : l('outcomes')[result.run?.outcome] ?? l('ranNow'));
  } catch (error) {
    if (error.status === 401) throw error;
    notify(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}
