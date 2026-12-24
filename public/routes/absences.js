/**
 * Absences and on-call rotations (#absences).
 *
 * Staff see who is away and who covers, register an absence for themselves
 * (administrators for anyone), end or withdraw one, and see each group's
 * on-call person and next shifts. Administrators and group members edit a
 * group's rotation. Loaded only for #absences.
 */
import { api, notify, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, icon, number, badge, time } from '../ui.js';
import { empty } from '../views/common.js';

const copy = {
  ja: {
    title: '不在・当番',
    intro: '休みの間の代理担当と、グループの当番を決めます。不在の間は担当チケットの通知が代理担当にも届き（代理担当がそのグループに所属する場合）、自動の割り当ては不在の人を避けます。未割り当てのチケットの通知は当番に届きます。',
    current: '不在', past: '過去の不在', oncall: '当番', add: '不在を登録', newAbsence: '不在を登録',
    none: '登録された不在はありません。', nonePast: '過去の不在はありません。', missing: 'この不在は表示できません。',
    user: '不在の担当者', standIn: '代理担当', startsAt: '開始日時', endsAt: '終了日時', reason: '理由（任意）',
    reasonHint: '休暇、出張など。担当者全員に表示します。',
    handover: '開始時に未解決の担当チケットを代理担当へ移し、終了時に戻す',
    handoverHint: '代理担当が所属するグループのチケットだけ移します。終了時に戻すのは、代理担当のまま未解決のチケットだけです。',
    create: '登録', created: '不在を登録しました。', cancel: '取り消す', end: '今すぐ終了する', cancelled: '不在を取り消しました。', ended: '不在を終了しました。',
    confirmEnd: 'この不在を今すぐ終了しますか？移したチケットのうち、代理担当のまま未解決のものは戻します。',
    confirmCancel: 'この不在を取り消しますか？',
    statuses: { current: '不在中', scheduled: '予定', ended: '終了', cancelled: '取り消し', endedEarly: '途中で終了' },
    period: '期間', movedCount: '移したチケット {n} 件', returnedCount: '戻したチケット {n} 件', waitingHandover: '開始時に移します',
    handoverOff: 'チケットは移しません（通知だけ代理担当にも届きます）',
    tickets: '移したチケット', ticketsLabel: 'チケット', noTickets: '移したチケットはありません。',
    uncovered: '代理担当が所属していないグループの未解決チケットが {n} 件あります。代理担当はこれらを開けず、移すこともできず、通知も届きません。グループ管理で所属を加えるか、別の代理担当を選んでください。', returned: '戻した', kept: 'そのまま',
    createdBy: '登録者', cancelledBy: '取り消した人',
    approvals: '承認の代理は「アカウント設定」の代理承認で設定します。',
    oncallNone: '当番は決まっていません。', currentOncall: '今の当番', startsLater: '当番の開始：', nobody: '当番に入れる人がいません（全員が不在など）。未割り当てのチケットの通知はグループ全員に届きます。',
    shifts: '今後の当番', absentShift: '不在の間は次の順番の人', members: '順番', memberSlot: '{n}番目', notSet: '（なし）',
    shiftDays: '交代の間隔', shiftUnit: '日ごと', rotationStarts: '最初の交代日時', active: '当番を使う', save: '保存', saved: '当番を保存しました。',
    edit: '当番を編集', setUp: '当番を決める', noMembers: 'このグループには担当者がいません。', readOnly: 'グループの所属者と管理者だけが変更できます。',
    off: '停止中', updatedBy: '更新 {name}',
  },
  en: {
    title: 'Absences & on-call',
    intro: 'Set who covers while someone is away and who is on call for each group. During an absence, notices for the person\'s tickets also reach the stand-in (when the stand-in is in the ticket\'s group) and automatic assignment skips them. Notices for unassigned tickets go to the on-call person.',
    current: 'Absences', past: 'Past absences', oncall: 'On-call', add: 'Add an absence', newAbsence: 'Add an absence',
    none: 'No absences.', nonePast: 'No past absences.', missing: 'This absence cannot be shown.',
    user: 'Away', standIn: 'Stand-in', startsAt: 'Starts', endsAt: 'Ends', reason: 'Reason (optional)',
    reasonHint: 'Leave, business trip and so on. Shown to all staff.',
    handover: 'Move open tickets to the stand-in at the start and back at the end',
    handoverHint: 'Only tickets of groups the stand-in belongs to move. At the end, only tickets still open and with the stand-in come back.',
    create: 'Add', created: 'Absence added.', cancel: 'Withdraw', end: 'End now', cancelled: 'Absence withdrawn.', ended: 'Absence ended.',
    confirmEnd: 'End this absence now? Moved tickets still open and with the stand-in come back.',
    confirmCancel: 'Withdraw this absence?',
    statuses: { current: 'Away', scheduled: 'Planned', ended: 'Ended', cancelled: 'Withdrawn', endedEarly: 'Ended early' },
    period: 'Period', movedCount: '{n} tickets moved', returnedCount: '{n} tickets returned', waitingHandover: 'Tickets move at the start',
    handoverOff: 'Tickets stay (notices also reach the stand-in)',
    tickets: 'Moved tickets', ticketsLabel: 'Tickets', noTickets: 'No tickets moved.',
    uncovered: '{n} open tickets are in groups the stand-in is not a member of. The stand-in cannot open, take over or be notified about them. Add the stand-in to the group, or choose another stand-in.', returned: 'Returned', kept: 'Kept',
    createdBy: 'Added by', cancelledBy: 'Withdrawn by',
    approvals: 'Approval delegates are set under Account settings.',
    oncallNone: 'No on-call rotation.', currentOncall: 'On call now', startsLater: 'The rotation starts', nobody: 'Nobody can take the shift (everyone is away, for example). Notices for unassigned tickets go to the whole group.',
    shifts: 'Next shifts', absentShift: 'While away, the next person covers', members: 'Order', memberSlot: '#{n}', notSet: '(none)',
    shiftDays: 'Shift length', shiftUnit: 'days', rotationStarts: 'First handoff', active: 'Use the rotation', save: 'Save', saved: 'Rotation saved.',
    edit: 'Edit rotation', setUp: 'Set up a rotation', noMembers: 'This group has no agents.', readOnly: 'Only group members and administrators can change it.',
    off: 'Off', updatedBy: 'Updated by {name}',
  },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}
const JST = 9 * 3_600_000;
/** An instant as the value of a datetime-local input, in JST. */
const localValue = (ms) => new Date(ms + JST).toISOString().slice(0, 16);
function option(value, text, selected) {
  return `<option value="${e(value)}"${String(value) === String(selected) ? ' selected' : ''}>${e(text)}</option>`;
}
const tones = { current: 'pending', scheduled: 'open', ended: 'resolved', cancelled: 'resolved', endedEarly: 'resolved' };
/** A withdrawn absence that had already started was ended early. */
const shown = (absence) => absence.status === 'cancelled' && absence.cancelledAt > absence.startsAt ? 'endedEarly' : absence.status;
const statusBadge = (absence) => `<span class="badge ${tones[shown(absence)]}"><i></i>${e(l('statuses')[shown(absence)])}</span>`;
const period = (absence) => `${time(absence.startsAt)} – ${time(absence.endsAt)}`;

function handoverText(absence) {
  if (!absence.handover) return l('handoverOff');
  if (!absence.handedOverAt) return l('waitingHandover');
  return [l('movedCount', { n: absence.moved }), absence.returnedAt ? l('returnedCount', { n: absence.returned }) : ''].filter(Boolean).join(' · ');
}

function absenceRow(absence, active) {
  return `<button type="button" class="row operation-row${active === absence.id ? ' active' : ''}" data-open="${e(absence.id)}" data-row-id="${e(absence.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon('user')}</span>
    <span class="operation-info"><strong>${e(absence.userName)}</strong>
      <span class="operation-state">${statusBadge(absence)} ${period(absence)}</span>
      <small>${e(l('standIn'))}: ${e(absence.standInName)}${absence.reason ? ` · ${e(absence.reason)}` : ''} · ${e(handoverText(absence))}</small></span>
  </button>`;
}

function absenceForm(data) {
  const self = state.user.id;
  const start = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
  const others = (userId) => data.staff.filter((person) => person.id !== userId);
  return `<form id="absence-form" class="form-stack">
    ${data.canRegisterOthers
      ? `<label>${e(l('user'))}<select name="userId" data-absence-user>${data.staff.map((person) => option(person.id, person.name, self)).join('')}</select></label>`
      : ''}
    <label>${e(l('standIn'))}<select name="standInId" required data-stand-in>${others(self).map((person) => option(person.id, person.name, '')).join('')}</select></label>
    <div class="form-grid">
      <label>${e(l('startsAt'))}<input name="startsAt" type="datetime-local" required value="${e(localValue(start))}"></label>
      <label>${e(l('endsAt'))}<input name="endsAt" type="datetime-local" required value="${e(localValue(start + 24 * 3_600_000))}"></label>
    </div>
    <label>${e(l('reason'))}<input name="reason" maxlength="200" aria-describedby="absence-reason-hint"><small id="absence-reason-hint" class="muted">${e(l('reasonHint'))}</small></label>
    <label class="check"><input type="checkbox" name="handover" aria-describedby="absence-handover-hint"> ${e(l('handover'))}</label>
    <small id="absence-handover-hint" class="muted">${e(l('handoverHint'))}</small>
    <p class="muted">${e(l('approvals'))}</p>
    <div class="form-actions"><button class="button primary">${e(l('create'))}</button></div>
  </form>`;
}

function absenceDetail(data) {
  const { absence, tickets } = data;
  const started = absence.status === 'current';
  return `${data.uncovered ? `<div class="impact-box">${e(l('uncovered', { n: data.uncovered }))}</div>` : ''}<dl class="props">
      <dt>${e(l('period'))}</dt><dd>${statusBadge(absence)} ${period(absence)}</dd>
      <dt>${e(l('standIn'))}</dt><dd>${e(absence.standInName)}</dd>
      ${absence.reason ? `<dt>${e(l('reason').replace(/（任意）| \(optional\)/, ''))}</dt><dd>${e(absence.reason)}</dd>` : ''}
      <dt>${e(l('ticketsLabel'))}</dt><dd>${e(handoverText(absence))}</dd>
      <dt>${e(l('createdBy'))}</dt><dd>${e(absence.createdByName)} · ${time(absence.createdAt)}</dd>
      ${absence.cancelledAt ? `<dt>${e(l('cancelledBy'))}</dt><dd>${e(absence.cancelledByName ?? '')} · ${time(absence.cancelledAt)}</dd>` : ''}
    </dl>
    ${absence.canCancel ? `<div class="form-actions"><button type="button" class="button secondary" data-action="absence-cancel" data-id="${e(absence.id)}" data-version="${e(absence.version)}" data-started="${started ? '1' : ''}">${e(l(started ? 'end' : 'cancel'))}</button></div>` : ''}
    ${absence.handover ? `<h3>${e(l('tickets'))}</h3>${tickets.length
      ? `<ul class="plain-list schedule-runs">${tickets.map((ticket) => `<li>
          <a href="#tickets?id=${e(ticket.id)}">${number(ticket.number, ticket.kind)} ${e(ticket.title)}</a>
          <span>${badge(ticket.status)} <small class="muted">${e(ticket.returnedAt ? l('returned') : l('kept'))}${ticket.assignee ? ` · ${e(ticket.assignee)}` : ''}</small></span></li>`).join('')}</ul>`
      : `<p class="muted">${e(l('noTickets'))}</p>`}` : ''}`;
}

function rotationForm(group) {
  const rotation = group.rotation;
  const order = rotation?.memberIds ?? group.members.map((member) => member.id);
  const slots = group.members.length;
  const start = rotation ? Date.parse(rotation.startsAt) : Math.ceil(Date.now() / 86_400_000) * 86_400_000;
  return `<form class="form-stack" data-oncall-form data-group="${e(group.id)}" data-version="${e(rotation?.version ?? '')}">
    <fieldset class="form-stack"><legend>${e(l('members'))}</legend>
      ${Array.from({ length: slots }, (_, index) => `<label>${e(l('memberSlot', { n: index + 1 }))}<select name="member">
        ${option('', l('notSet'), order[index] ?? '')}${group.members.map((member) => option(member.id, member.name, order[index] ?? '')).join('')}</select></label>`).join('')}
    </fieldset>
    <div class="form-grid">
      <label>${e(l('shiftDays'))}<span class="inline-unit"><input name="shiftDays" type="number" min="1" max="28" required value="${e(rotation?.shiftDays ?? 7)}"><span>${e(l('shiftUnit'))}</span></span></label>
      <label>${e(l('rotationStarts'))}<input name="startsAt" type="datetime-local" required value="${e(localValue(start))}"></label>
    </div>
    <label class="check"><input type="checkbox" name="active"${rotation && !rotation.active ? '' : ' checked'}> ${e(l('active'))}</label>
    <div class="form-actions"><button class="button primary">${e(l('save'))}</button></div>
  </form>`;
}

function groupCard(group) {
  const rotation = group.rotation;
  const shifts = group.shifts.length ? `<h3>${e(l('shifts'))}</h3><ol class="plain-list schedule-plan">${group.shifts.map((shift) => `<li>
      <span>${time(shift.startsAt)} – ${time(shift.endsAt)}</span>
      <span>${e(shift.name ?? shift.userId)}${shift.absent ? ` <small class="muted">${e(l('absentShift'))}</small>` : ''}</span></li>`).join('')}</ol>` : '';
  const later = rotation?.active && Date.parse(rotation.startsAt) > Date.now();
  const now = later ? `<p class="muted">${e(l('startsLater'))} ${time(rotation.startsAt)}</p>`
    : rotation?.active
    ? `<p><strong>${e(l('currentOncall'))}</strong>: ${group.current ? e(group.current.name) : e(l('nobody'))}</p>`
    : `<p class="muted">${e(rotation ? l('off') : l('oncallNone'))}</p>`;
  const edit = !group.members.length ? `<p class="muted">${e(l('noMembers'))}</p>`
    : group.canManage ? `<details><summary>${e(l(rotation ? 'edit' : 'setUp'))}</summary>${rotationForm(group)}</details>`
      : rotation ? '' : `<p class="muted">${e(l('readOnly'))}</p>`;
  return `<section class="card"><div class="card-heading"><h2>${e(group.name)}</h2>
      ${rotation ? `<small class="muted">${e(l('updatedBy', { name: rotation.updatedByName ?? '' }))} · ${time(rotation.updatedAt)}</small>` : ''}</div>
    <div class="oncall-body form-stack">${now}${shifts}${edit}</div></section>`;
}

export async function render() {
  const { params, signal, user } = state;
  if (user.role !== 'agent' && user.role !== 'admin') return null;
  const view = ['past', 'oncall'].includes(params.get('view')) ? params.get('view') : 'current';
  const id = params.get('id');
  const tab = (name) => `<a href="#absences${name === 'current' ? '' : '?view=' + name}"${view === name ? ' aria-current="page"' : ''}>${e(l(name))}</a>`;
  const heading = `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>
      <div class="form-actions"><a class="button primary" href="#absences?id=new" data-open="new">${e(l('add'))}</a></div></div>
    <nav class="tabs" aria-label="${e(l('title'))}">${tab('current')}${tab('past')}${tab('oncall')}</nav>`;
  if (view === 'oncall') {
    const data = await api('oncall', { signal });
    if (signal.aborted) return null;
    return `${heading}<div class="form-stack">${data.groups.map(groupCard).join('')}</div>`;
  }
  const data = await api('absences?' + new URLSearchParams({ view }), { signal });
  if (signal.aborted) return null;
  if (id === 'new') {
    showDetail({ label: l('title'), id: 'new', ref: '', title: l('newAbsence'), body: absenceForm(data) });
  } else if (id) {
    try {
      const found = await api('absences/' + encodeURIComponent(id), { signal });
      if (signal.aborted) return null;
      showDetail({ label: l('title'), id, ref: '', title: found.absence.userName, body: absenceDetail(found) });
    } catch (error) {
      if (error.status === 401) throw error;
      showDetailError({ label: l('title'), id, title: l('title'), error: Object.assign(new Error(l('missing')), { status: error.status ?? 404 }) });
    }
  }
  return `${heading}<section class="card list"><div class="card-heading"><h2>${e(l(view))}</h2></div>
      ${data.absences.length ? data.absences.map((absence) => absenceRow(absence, id)).join('') : empty(l(view === 'past' ? 'nonePast' : 'none'))}
    </section>`;
}

/** Keeps the stand-in list free of the person who is away. */
export function change(event) {
  const target = event.target;
  if (!target.matches?.('[data-absence-user]')) return false;
  const select = target.form.querySelector('[data-stand-in]');
  const chosen = select.value;
  const people = [...target.options].map((item) => ({ id: item.value, name: item.textContent }));
  select.innerHTML = people.filter((person) => person.id !== target.value)
    .map((person) => option(person.id, person.name, chosen)).join('');
  return true;
}

export function submitForm(form, values, formData) {
  if (form.id === 'absence-form') {
    const body = {
      standInId: values.standInId, startsAt: values.startsAt, endsAt: values.endsAt,
      reason: String(values.reason ?? '').trim(), handover: Boolean(form.querySelector('[name="handover"]')?.checked),
    };
    if (values.userId) body.userId = values.userId;
    submit(form, 'absences', 'POST', body, async (result) => {
      await setHash('#absences?id=' + encodeURIComponent(result.targetId));
      notify(l('created'));
    });
    return true;
  }
  if (form.matches('[data-oncall-form]')) {
    const data = formData ?? new FormData(form);
    const body = {
      memberIds: data.getAll('member').filter(Boolean), shiftDays: Number(values.shiftDays), startsAt: values.startsAt,
      active: Boolean(form.querySelector('[name="active"]')?.checked),
      version: form.dataset.version ? Number(form.dataset.version) : null,
    };
    submit(form, 'oncall/' + encodeURIComponent(form.dataset.group), 'PUT', body, () => update(l('saved')));
    return true;
  }
  return false;
}

export async function action(name, button) {
  if (name !== 'absence-cancel') return false;
  const started = Boolean(button.dataset.started);
  if (!window.confirm(l(started ? 'confirmEnd' : 'confirmCancel'))) return true;
  button.disabled = true;
  try {
    await api(`absences/${encodeURIComponent(button.dataset.id)}/cancel`, {
      method: 'POST', operation: crypto.randomUUID(), payload: { version: Number(button.dataset.version) },
    });
    await update(l(started ? 'ended' : 'cancelled'));
  } catch (error) {
    if (error.status === 401) throw error;
    notify(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}
