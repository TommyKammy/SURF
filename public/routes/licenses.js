/**
 * SaaS license ledger (#licenses, agents and administrators).
 *
 * Shows seats in use, the monthly cost and the cost of unused seats, renewals
 * due soon and seats still held by inactive users (to reclaim). A license's
 * detail pane edits it and assigns or releases seats; administrators and
 * members of the license's group can change it, other agents read it.
 * Loaded only for #licenses.
 */
import { api, dom, notify, sessionExpired, setHash, showDetail, showDetailError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, getLanguage, icon, time } from '../ui.js';
import { empty } from '../views/common.js';

const copy = {
  ja: {
    title: 'SaaS ライセンス',
    intro: '席数で契約する SaaS の割り当てと費用を管理します。退職者などの無効な利用者が持つ席は回収待ちとして表示します。自動では解除しません。',
    add: 'ライセンスを追加', staffOnly: 'SaaS ライセンスは担当者と管理者だけが使えます。',
    all: 'すべて', renewal: '更新が近い', reclaim: '回収待ち',
    monthly: '月額費用', unused: '空き席の費用', seats: '使用中の席', renewals: '{days}日以内の更新',
    perMonth: '/月', list: 'ライセンス', none: 'ライセンスはまだありません。', noRenewal: '{days}日以内に更新するライセンスはありません。',
    noReclaim: '回収待ちの席はありません。', reclaimTitle: '回収待ちの席', reclaimNote: '無効になった利用者が持っている席です。解除すると空き席に戻ります。',
    inactive: '無効', renewsOn: '更新日', renewalPast: '更新日を過ぎています', renewalSoon: '更新が近い',
    used: '{used} / {seats} 席', free: '空き {n} 席', toReclaim: '回収待ち {n} 席',
    name: '製品名', vendor: 'ベンダー', group: '担当グループ', seatCount: '契約席数', cost: '1席あたりの費用（円）',
    billing: '支払い', billingMonthly: '月額', billingAnnual: '年額', notes: 'メモ', active: '有効（席を割り当てられる）',
    save: '保存', create: '追加', edit: 'ライセンスを編集', costFact: '1席あたりの費用', saved: 'ライセンスを保存しました。', created: 'ライセンスを追加しました。',
    newLicense: '新しいライセンス', missing: 'このライセンスは表示できません。', readOnly: '担当グループの所属者と管理者だけが変更できます。',
    assign: '席を割り当てる', email: '利用者のメールアドレス', assignButton: '割り当て', assigned: '席を割り当てました。',
    searchLabel: '利用者名・メールアドレス', search: '検索', clear: '条件を解除', noMatch: '該当する席はありません。',
    matches: '該当 {n} 席', previous: '前へ', next: '次へ', changed: '台帳が更新されたため、最新の内容を表示しました。',
    holders: '割り当て中の席', noHolders: '割り当てている席はありません。', release: '解除', released: '席を解除しました。',
    discard: '台帳本体が更新されました。未保存の入力を破棄して最新の内容を表示しますか？',
    retry: '利用者の状態や割当が変更されました。対象と解除理由を再確認してください。',
    releaseConfirm: '{name}さんの席を解除しますか？（解除理由：{reason}）', history: '解除した席の履歴', noHistory: '解除した席はありません。',
    reasons: { returned: '返却', offboarding: '退職', reassigned: '付け替え', other: 'その他' },
    assignedAt: '割り当て', limit: '最大 {n} 件まで表示しています。', inactiveLicense: '無効なライセンス',
    costLine: '{cost}（{billing}）· 月額換算 {monthly}',
  },
  en: {
    title: 'SaaS licenses',
    intro: 'Track seats and cost for seat-based SaaS subscriptions. Seats held by inactive users, such as people who have left, are listed to reclaim. They are never released automatically.',
    add: 'Add license', staffOnly: 'SaaS licenses are available to agents and administrators.',
    all: 'All', renewal: 'Renewing soon', reclaim: 'To reclaim',
    monthly: 'Monthly cost', unused: 'Cost of unused seats', seats: 'Seats in use', renewals: 'Renewals within {days} days',
    perMonth: '/mo', list: 'Licenses', none: 'No licenses yet.', noRenewal: 'No license renews within {days} days.',
    noReclaim: 'No seats to reclaim.', reclaimTitle: 'Seats to reclaim', reclaimNote: 'Seats held by users who are no longer active. Releasing one frees the seat.',
    inactive: 'Inactive', renewsOn: 'Renews on', renewalPast: 'Renewal date has passed', renewalSoon: 'Renewing soon',
    used: '{used} / {seats} seats', free: '{n} free', toReclaim: '{n} to reclaim',
    name: 'Product', vendor: 'Vendor', group: 'Support group', seatCount: 'Seats', cost: 'Cost per seat (JPY)',
    billing: 'Billing', billingMonthly: 'Monthly', billingAnnual: 'Annual', notes: 'Notes', active: 'Active (seats can be assigned)',
    save: 'Save', create: 'Add', edit: 'Edit license', costFact: 'Cost per seat', saved: 'License saved.', created: 'License added.',
    newLicense: 'New license', missing: 'This license cannot be shown.', readOnly: 'Only members of the support group and administrators can change it.',
    assign: 'Assign a seat', email: 'User e-mail', assignButton: 'Assign', assigned: 'Seat assigned.',
    searchLabel: 'Name or e-mail', search: 'Search', clear: 'Clear search', noMatch: 'No matching seats.',
    matches: 'Matching seats: {n}', previous: 'Previous', next: 'Next', changed: 'The license changed. The latest details are shown.',
    holders: 'Assigned seats', noHolders: 'No seats assigned.', release: 'Release', released: 'Seat released.',
    discard: 'The license changed. Discard your unsaved edits and load the latest details?',
    retry: 'The holder or assignment changed. Check the holder and release reason again.',
    releaseConfirm: 'Release the seat held by {name}? Reason: {reason}', history: 'Released seats', noHistory: 'No seats released yet.',
    reasons: { returned: 'Returned', offboarding: 'Left the company', reassigned: 'Reassigned', other: 'Other' },
    assignedAt: 'Assigned', limit: 'Showing up to {n} licenses.', inactiveLicense: 'Inactive license',
    costLine: '{cost} ({billing}) · {monthly} a month',
  },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}
const yen = (value) => new Intl.NumberFormat(lang() === 'en' ? 'en-US' : 'ja-JP', { style: 'currency', currency: 'JPY' }).format(value);
const views = ['all', 'renewal', 'reclaim'];

function option(value, text, selected) {
  return `<option value="${e(value)}"${value === selected ? ' selected' : ''}>${e(text)}</option>`;
}

function renewalBadge(license) {
  if (!license.renewsOn) return '';
  const tone = license.renewalPast ? 'open' : license.renewalSoon ? 'pending' : '';
  const label = license.renewalPast ? l('renewalPast') : license.renewalSoon ? l('renewalSoon') : '';
  return `${e(l('renewsOn'))} ${e(license.renewsOn)}${label ? ` <span class="badge ${tone}"><i></i>${e(label)}</span>` : ''}`;
}

function licenseRow(license, active) {
  const facts = [l('used', { used: license.used, seats: license.seats }), `${yen(license.monthlyCost)}${l('perMonth')}`];
  if (license.free) facts.push(l('free', { n: license.free }));
  if (license.reclaim) facts.push(l('toReclaim', { n: license.reclaim }));
  return `<button type="button" class="row operation-row${active === license.id ? ' active' : ''}" data-open="${e(license.id)}" data-row-id="${e(license.id)}" aria-controls="item-detail">
    <span class="normal" aria-hidden="true">${icon('key')}</span>
    <span class="operation-info"><strong>${e(license.name)}${license.active ? '' : ` <span class="badge closed"><i></i>${e(l('inactive'))}</span>`}</strong>
      <span class="operation-state">${e(facts.join(' · '))}${license.reclaim ? ` <span class="badge open"><i></i>${e(l('reclaim'))}</span>` : ''}</span>
      <small>${e([license.vendor, license.groupName].filter(Boolean).join(' · '))}${license.renewsOn ? ' · ' : ''}${renewalBadge(license)}</small></span>
    <meter class="seat-meter" min="0" max="${e(Math.max(license.seats, 1))}" value="${e(Math.min(license.used, Math.max(license.seats, 1)))}" aria-hidden="true"></meter>
  </button>`;
}

function metrics(totals, days) {
  const metric = (tone, glyph, label, value, note = '') => `<div class="metric card"><div class="metric-icon ${tone}">${icon(glyph)}</div>
    <div><span>${e(label)}</span><strong>${e(value)}</strong>${note ? `<small>${e(note)}</small>` : ''}</div></div>`;
  return `<div class="metrics" aria-label="${e(l('title'))}">
    ${metric('blue', 'key', l('monthly'), yen(totals.monthlyCost))}
    ${metric(totals.unusedMonthlyCost ? 'amber' : 'mint', 'box', l('unused'), yen(totals.unusedMonthlyCost))}
    ${metric('violet', 'users', l('seats'), `${totals.used} / ${totals.seats}`)}
    ${metric(totals.renewals || totals.reclaim ? 'amber' : 'mint', 'clock', l('renewals', { days }), String(totals.renewals),
      totals.reclaim ? `${l('reclaim')} ${totals.reclaim}` : '')}
  </div>`;
}

function reclaimRow(seat) {
  return `<li class="seat-row">
    <span><span class="seat-who"><strong>${e(seat.userName)}</strong> <span class="badge closed"><i></i>${e(l('inactive'))}</span></span>
      <small class="muted">${e(seat.email)} · <a href="#licenses?view=reclaim&id=${e(seat.licenseId)}" data-open="${e(seat.licenseId)}">${e(seat.licenseName)}</a></small></span>
    ${seat.canManage ? `<button type="button" class="button secondary" data-action="license-release" data-license="${e(seat.licenseId)}" data-seat="${e(seat.id)}" data-name="${e(seat.userName)}" data-reason="offboarding">${e(l('release'))}</button>` : ''}
  </li>`;
}

function licenseForm(license, groups) {
  const isNew = !license.id;
  return `<form id="license-form" class="form-stack" data-id="${e(license.id ?? '')}" data-version="${e(license.version ?? '')}">
    <div class="form-grid">
      <label>${e(l('name'))}<input name="name" required maxlength="80" value="${e(license.name ?? '')}"></label>
      <label>${e(l('vendor'))}<input name="vendor" maxlength="80" value="${e(license.vendor ?? '')}"></label>
    </div>
    <div class="form-grid">
      <label>${e(l('group'))}<select name="groupId" required>${groups.map((group) => option(group.id, group.name, license.groupId ?? '')).join('')}</select></label>
      <label>${e(l('seatCount'))}<input name="seats" type="number" required min="${e(license.used ?? 0)}" max="100000" step="1" value="${e(license.seats ?? 1)}"></label>
    </div>
    <div class="form-grid">
      <label>${e(l('cost'))}<input name="costPerSeat" type="number" required min="0" max="10000000" step="1" value="${e(license.costPerSeat ?? 0)}"></label>
      <label>${e(l('billing'))}<select name="billing">${option('monthly', l('billingMonthly'), license.billing ?? 'monthly')}${option('annual', l('billingAnnual'), license.billing ?? 'monthly')}</select></label>
    </div>
    <label>${e(l('renewsOn'))}<input name="renewsOn" type="date" value="${e(license.renewsOn ?? '')}"></label>
    <label>${e(l('notes'))}<textarea name="notes" maxlength="600" rows="2">${e(license.notes ?? '')}</textarea></label>
    ${isNew ? '' : `<label class="check"><input type="checkbox" name="active"${license.active ? ' checked' : ''}> ${e(l('active'))}</label>`}
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button class="button primary">${e(l(isNew ? 'create' : 'save'))}</button></div>
  </form>`;
}

function licenseFacts(license) {
  return `<dl class="props">
    <dt>${e(l('seats'))}</dt><dd>${e(l('used', { used: license.used, seats: license.seats }))}${license.free ? ` · ${e(l('free', { n: license.free }))}` : ''}</dd>
    <dt>${e(l('costFact'))}</dt><dd>${e(l('costLine', { cost: yen(license.costPerSeat), billing: l(license.billing === 'annual' ? 'billingAnnual' : 'billingMonthly'), monthly: yen(license.monthlyCost) }))}</dd>
    <dt>${e(l('unused'))}</dt><dd>${e(yen(license.unusedMonthlyCost))}${e(l('perMonth'))}</dd>
    ${license.renewsOn ? `<dt>${e(l('renewsOn'))}</dt><dd>${renewalBadge(license)}</dd>` : ''}
    <dt>${e(l('group'))}</dt><dd>${e(license.groupName)}</dd>
    ${license.vendor ? `<dt>${e(l('vendor'))}</dt><dd>${e(license.vendor)}</dd>` : ''}
    ${license.notes ? `<dt>${e(l('notes'))}</dt><dd>${e(license.notes)}</dd>` : ''}
  </dl>`;
}

const seatLimit = 100;
function seatPath(id, term = '', cursor = '') {
  const params = new URLSearchParams({ limit: seatLimit });
  if (term) params.set('q', term);
  if (cursor) params.set('cursor', cursor);
  return 'licenses/' + encodeURIComponent(id) + '?' + params;
}

function seatResults(data, term, page) {
  const button = (action, label) => `<button type="button" class="button secondary" data-action="license-${action}">${e(l(label))}</button>`;
  return `<div class="form-actions">
    ${term ? button('clear', 'clear') : ''}
    ${page > 1 ? button('previous', 'previous') : ''}
    ${data.nextCursor ? button('next', 'next') : ''}
  </div>
  <p class="muted" role="status" tabindex="-1">${e(l('matches', { n: data.matched }))}${data.matched > seatLimit ? ` · ${page} / ${Math.ceil(data.matched / seatLimit)}` : ''}</p>
  ${data.seats.length ? seatList(data) : empty(l(term ? 'noMatch' : 'noHolders'))}`;
}

// Keep the query and the cursor stack local to this open detail. Updating
// the results alone preserves unsaved edits and the assignment form.
async function browseSeats(term, cursors) {
  const panel = document.querySelector('#license-seats');
  const current = state.current;
  if (!panel || panel.inert || !current) return;
  const { license } = current;
  const { signal } = state;
  panel.inert = true;
  panel.setAttribute('aria-busy', 'true');
  try {
    const data = await api(seatPath(license.id, term, cursors.at(-1)), { signal });
    if (signal.aborted || !panel.isConnected || current !== state.current) return;
    if (data.license.version !== license.version || data.license.canManage !== license.canManage ||
        data.license.used !== license.used || data.license.reclaim !== license.reclaim ||
        (term === current.term && data.pageRevision !== current.pageRevision) ||
        (cursors.length && !data.seats.length)) {
      if (!data.license.canManage) return update(l('changed'));
      return await refreshSeats(l('changed'));
    }
    state.current = { license, term, cursors, next: data.nextCursor, pageRevision: data.pageRevision };
    panel.querySelector('input').value = term;
    panel.querySelector('[data-seat-results]').innerHTML = seatResults(data, term, cursors.length + 1);
    panel.inert = false;
    panel.querySelector('[role=status]').focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  } catch (error) {
    if (signal.aborted || !panel.isConnected) return;
    if (error.status === 401) return sessionExpired();
    if (error.status === 403 || error.status === 404) return update(l('missing'));
    notify(error.message);
  } finally {
    panel.inert = false;
    panel.removeAttribute('aria-busy');
  }
}

function seatList(data) {
  const { license, seats } = data;
  return `<ul class="plain-list seat-list">${seats.map((seat) => `<li class="seat-row">
    <span><span class="seat-who"><strong>${e(seat.userName)}</strong>${seat.userActive ? '' : ` <span class="badge open"><i></i>${e(l('inactive'))}</span>`}</span>
      <small class="muted">${e(seat.email)}${seat.department ? ` · ${e(seat.department)}` : ''} · ${e(l('assignedAt'))} ${time(seat.assignedAt)}</small></span>
    ${license.canManage ? `<button type="button" class="button secondary" data-action="license-release" data-license="${e(license.id)}" data-seat="${e(seat.id)}" data-name="${e(seat.userName)}" data-reason="${seat.userActive ? 'returned' : 'offboarding'}">${e(l('release'))}</button>` : ''}
  </li>`).join('')}</ul>`;
}

function licenseDetail(data) {
  const { license, history } = data;
  const assign = license.canManage && license.active
    ? `<form id="license-assign" class="filters" data-id="${e(license.id)}">
        <label>${e(l('email'))}<input name="email" type="email" required maxlength="254" autocomplete="off"></label>
        <button class="button secondary" type="submit"${license.free ? '' : ' disabled'}>${e(l('assignButton'))}</button>
        <p class="form-error" role="alert" hidden></p>
      </form>`
    : '';
  return `${license.active ? '' : `<p class="muted">${e(l('inactiveLicense'))}</p>`}
    ${licenseFacts(license)}
    <h3>${e(l('holders'))}</h3>
    ${assign}
    <section id="license-seats">
      <form id="license-seat-search" class="filters">
        <label>${e(l('searchLabel'))}<input type="search" name="q" maxlength="254" autocomplete="off"></label>
        <button class="button secondary" type="submit">${e(l('search'))}</button>
      </form>
      <div data-seat-results>${seatResults(data, '', 1)}</div>
    </section>
    <details><summary>${e(l('history'))}</summary>${history.length ? `<ul class="plain-list">${history.map((entry) =>
      `<li>${e(entry.userName)} · ${time(entry.assignedAt)} – ${time(entry.releasedAt)} · ${e(l('reasons')[entry.reason] ?? entry.reason)}${entry.releasedBy ? ` · ${e(entry.releasedBy)}` : ''}${entry.note ? ` · ${e(entry.note)}` : ''}</li>`).join('')}</ul>` : `<p class="muted">${e(l('noHistory'))}</p>`}</details>
    ${license.canManage ? `<details><summary>${e(l('edit'))}</summary>${licenseForm(license, data.groups)}</details>` : `<p class="muted">${e(l('readOnly'))}</p>`}`;
}

// Refresh the ledger and first page without clearing the editor before
// the new permissions and version are known. Never cache drafts across routes.
async function refreshSeats(message) {
  const { current, signal, user } = state;
  if (!current?.license?.canManage) return update(message);
  try {
    const html = await render({ current, user });
    if (signal.aborted || html === null) return;
    dom.main.innerHTML = html;
    notify(message);
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 401) return sessionExpired();
    if (error.status === 403 || error.status === 404) return update(l('missing'));
    notify(error.message);
  }
}

function changedInputs() {
  const edits = [];
  for (const field of document.querySelectorAll('#license-form [name], #license-assign [name]')) {
    const checked = field.type === 'checkbox';
    const initial = field.options ? [...field.options].find(option => option.defaultSelected)?.value
      : checked ? field.defaultChecked : field.defaultValue;
    const value = checked ? field.checked : field.value;
    if (value !== initial) edits.push({ form: field.form.id, name: field.name, property: checked ? 'checked' : 'value', value });
  }
  return edits;
}

export async function render(refresh) {
  const { params, signal, user } = state;
  if (user.role !== 'agent' && user.role !== 'admin') {
    return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('staffOnly'))}</p></div></div>`;
  }
  const view = views.includes(params.get('view')) ? params.get('view') : 'all';
  const id = params.get('id');
  const data = await api('licenses?' + new URLSearchParams({ view }), { signal });
  if (signal.aborted) return null;
  if (id === 'new') {
    showDetail({ label: l('title'), id: 'new', ref: '', title: l('newLicense'),
      body: data.canCreate ? licenseForm({ billing: 'monthly', seats: 1, costPerSeat: 0 }, data.groups) : `<p class="muted">${e(l('readOnly'))}</p>` });
  } else if (id) {
    try {
      const detail = await api(seatPath(id), { signal });
      if (signal.aborted) return null;
      if (refresh && (refresh.current !== state.current || refresh.user !== state.user || state.detailRecordId !== id)) return null;
      const previous = refresh?.current.license;
      const edits = previous?.id === id && detail.license.canManage ? changedInputs() : [];
      const editing = document.querySelector('#license-form')?.closest('details').open;
      if (edits.length && previous.version !== detail.license.version) {
        if (!confirm(l('discard'))) return null;
        edits.length = 0;
      }
      state.current = { license: detail.license, term: '', cursors: [], next: detail.nextCursor, pageRevision: detail.pageRevision };
      showDetail({ label: l('title'), id, ref: '', title: detail.license.name, body: licenseDetail(detail) });
      for (const edit of edits) {
        const field = document.getElementById(edit.form)?.elements.namedItem(edit.name);
        if (!field) continue;
        field[edit.property] = edit.value;
        // Restored edits are still unsaved for the detail panel's guard.
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (editing && detail.license.canManage) document.querySelector('#license-form').closest('details').open = true;
    } catch (error) {
      if (signal.aborted) return null;
      if (refresh || error.status === 401) throw error;
      showDetailError({ label: l('title'), id, title: l('title'), error: Object.assign(new Error(l('missing')), { status: error.status ?? 404 }) });
    }
  }
  const tab = (name) => `<a href="#licenses${name === 'all' ? '' : '?view=' + name}"${view === name ? ' aria-current="page"' : ''}>${e(l(name))}${name === 'reclaim' && data.totals.reclaim ? ` (${e(data.totals.reclaim)})` : ''}</a>`;
  const reclaimCard = data.reclaims.length && view !== 'renewal'
    ? `<section class="card list"><div class="card-heading"><h2>${e(l('reclaimTitle'))}</h2></div>
        <p class="muted padded-note">${e(l('reclaimNote'))}</p>
        <ul class="plain-list seat-list">${data.reclaims.map(reclaimRow).join('')}</ul></section>`
    : '';
  const none = view === 'renewal' ? l('noRenewal', { days: data.renewalDays }) : view === 'reclaim' ? l('noReclaim') : l('none');
  return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>
      ${data.canCreate ? `<div class="form-actions"><a class="button primary" href="#licenses?id=new" data-open="new">${e(l('add'))}</a></div>` : ''}</div>
    ${metrics(data.totals, data.renewalDays)}
    <nav class="tabs" aria-label="${e(l('title'))}">${views.map(tab).join('')}</nav>
    ${view === 'reclaim' ? reclaimCard : ''}
    <section class="card list license-list"><div class="card-heading"><h2>${e(l('list'))}</h2></div>
      ${data.licenses.length ? data.licenses.map((license) => licenseRow(license, id)).join('') : empty(none)}
      ${data.truncated ? `<p class="muted padded-note">${e(l('limit', { n: data.licenses.length }))}</p>` : ''}
    </section>
    ${view === 'all' ? reclaimCard : ''}`;
}

function licensePayload(values, form) {
  return {
    name: String(values.name ?? '').trim(), vendor: String(values.vendor ?? '').trim(), groupId: values.groupId,
    seats: Number(values.seats), costPerSeat: Number(values.costPerSeat), billing: values.billing,
    renewsOn: values.renewsOn || null, notes: values.notes ?? '',
    ...(form.dataset.id ? { version: Number(form.dataset.version), active: Boolean(form.querySelector('[name="active"]')?.checked) } : {}),
  };
}

export function submitForm(form, values) {
  if (form.id === 'license-seat-search') {
    void browseSeats(String(values.q ?? '').trim(), []);
    return true;
  }
  if (form.id === 'license-form') {
    const id = form.dataset.id;
    if (!id) {
      submit(form, 'licenses', 'POST', licensePayload(values, form), async (result) => {
        await setHash('#licenses?id=' + encodeURIComponent(result.targetId));
        notify(l('created'));
      });
    } else {
      submit(form, 'licenses/' + encodeURIComponent(id), 'PATCH', licensePayload(values, form), () => update(l('saved')));
    }
    return true;
  }
  if (form.id === 'license-assign') {
    submit(form, `licenses/${encodeURIComponent(form.dataset.id)}/seats`, 'POST', { email: String(values.email ?? '').trim() },
      () => update(l('assigned')));
    return true;
  }
  return false;
}

export async function action(name, button) {
  if (name === 'license-clear') return browseSeats('', []);
  if (name === 'license-next' || name === 'license-previous') {
    const { term, cursors, next } = state.current;
    return browseSeats(term, name === 'license-next' ? [...cursors, next] : cursors.slice(0, -1));
  }
  if (name !== 'license-release') return false;
  const { reason } = button.dataset;
  if (!confirm(l('releaseConfirm', { reason: l('reasons')[reason], name: button.dataset.name }))) return true;
  const { signal } = state;
  button.disabled = true;
  try {
    await api(`licenses/${encodeURIComponent(button.dataset.license)}/seats/${encodeURIComponent(button.dataset.seat)}/release`, {
      method: 'POST', operation: crypto.randomUUID(), payload: { reason, expectedUserActive: reason !== 'offboarding' },
    });
    if (!signal.aborted) await refreshSeats(l('released'));
  } catch (error) {
    if (signal.aborted) return true;
    if (error.status === 401) throw error;
    if (error.status === 403 || error.status === 404) return update(l('missing'));
    if (error.status === 409) return await refreshSeats(l('retry'));
    notify(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}
