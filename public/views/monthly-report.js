/**
 * Monthly report (#reports?view=monthly), loaded only for that view.
 *
 * Company agents see live results even for a fixed month.
 * A month not fixed yet is counted now over the tickets the
 * viewer can read. Administrators choose the recipients and can fix a past
 * month by hand. Low satisfaction ratings link to their tickets.
 */
import { api, notify, setHash, state, update } from '../core.js';
import { submit } from '../submit.js';
import { categories, escape as e, getLanguage, number, t, time } from '../ui.js';
import { empty } from './common.js';

const copy = {
  ja: {
    title: '月次レポート',
    demo: '日本時間で集計します。配信はデモ内で記録し、実メールは送りません。',
    legacyBasis: 'この月は旧方式で確定済みです。回答率に再開前の回答が含まれる場合があります。',
    basis: '満足度は回答月別です。回答率は当月に解決した親・単独チケットのうち、月末までにその解決への回答があった割合です。再開前の回答は再解決に含めません。当月分は現時点で集計します。',
    visible: '全社の集計は確定済みです。ここには現在閲覧できるチケットだけを再集計して表示します。',
    csv: '月次集計CSV', retry: '未配信の {n} 人に再送', retried: '未配信分を記録しました。',
    confirmRetry: '{month} の確定時に宛先がなく、現在配信可能な人だけに再送しますか？',
    sent: '配信済み {n} 人（再送分を含む）', pending: '未配信 {n} 人',
    intro: '毎月1日9時（日本時間）に前月の数字を確定し、配信先にメールで送ります。確定した月は保存した数字を表示します。',
    month: '月', show: '表示', fixedMonths: '確定済みの月',
    fixedAt: '{date} に確定（{how}）', automatic: '自動', byHand: '{name} が確定', mailedTo: 'メール {n} 人', skipped: '宛先のメールがない {n} 人には送っていません',
    notFixed: '未確定です。閲覧できるチケットで、今の時点までを集計しています。', fixesOn: '{date} に確定して配信します。',
    pastNotFixed: 'この月は確定していません（定期処理が止まっていた月など）。',
    fix: 'この月を確定して配信', fixConfirm: '{month} のレポートを確定して、配信先にメールで送りますか？確定した数字はあとから変えられません。', fixedDone: 'レポートを確定して配信しました。',
    created: '受付', resolved: '解決', backlog: '月末の未解決', firstResponse: '初回応答の SLA', resolution: '解決の SLA',
    mttr: '平均解決時間', satisfaction: '満足度', responseRate: '回答率', hours: '{n} 時間', count: '{n} 件',
    previous: '前月 {value}', none: '—', rateHint: 'その月に解決したチケットのうち、回答があった割合',
    distribution: '満足度の内訳', responses: '回答 {n} 件', noResponses: 'この月の回答はありません。',
    ratings: ['', 'とても不満', '不満', 'ふつう', '満足', 'とても満足'],
    byCategory: 'カテゴリ別', categoryLine: '受付 {created} 件 · 解決 {resolved} 件', noCategories: 'この月のチケットはありません。',
    low: '不満の回答（1〜2）', noLow: '不満の回答はありません。', lowHint: '閲覧できるチケットだけを表示します。',
    mailings: 'この月に送ったメール', noMailings: 'この月はメールを送っていません。',
    recipients: '配信先', recipientsIntro: '確定した月のレポートを、担当者でない経営層などにもメールで送れます。配信先を後から加えても、確定済みの月は送りません。',
    noRecipients: '配信先はまだありません。', add: '追加', addLabel: '配信先に加える人', choose: '選んでください',
    off: '停止中', noAddress: 'メールの宛先なし', stop: '止める', resume: '再開', addedDone: '配信先を加えました。', savedDone: '配信先を変更しました。',
    roles: { requester: '依頼者', agent: '担当者', admin: '管理者' },
  },
  en: {
    legacyBasis: 'This snapshot uses the earlier calculation. Its rate may include responses from before a ticket was reopened.',
    basis: 'Ratings use the answer month. Response rate counts parent and standalone tickets resolved in the month with a response for that resolution by month end, or to date for the current month. Earlier resolutions are excluded.',
    demo: 'Months use JST. Demo delivery is recorded locally. No actual email is sent.',
    visible: 'The organization report is fixed. Figures here are recalculated for tickets you can currently read.',
    csv: 'Monthly CSV', retry: 'Retry for {n} unsent recipients', retried: 'Retry recorded.',
    confirmRetry: 'Retry the fixed {month} report only for eligible recipients originally missing an address?',
    sent: 'Sent to {n} including retries', pending: '{n} unsent',
    title: 'Monthly report',
    intro: 'At 09:00 JST on the 1st, the previous month is fixed and mailed to the recipients. A fixed month shows the stored figures.',
    month: 'Month', show: 'Show', fixedMonths: 'Fixed months',
    fixedAt: 'Fixed on {date} ({how})', automatic: 'automatically', byHand: 'by {name}', mailedTo: 'Mailed to {n}', skipped: 'Not sent to {n} without an email address',
    notFixed: 'Not fixed yet. Counted now, over the tickets you can read.', fixesOn: 'It will be fixed and mailed on {date}.',
    pastNotFixed: 'This month was not fixed (the scheduled run may have been stopped).',
    fix: 'Fix and mail this month', fixConfirm: 'Fix the {month} report and mail it to the recipients? The fixed figures cannot be changed.', fixedDone: 'The report was fixed and mailed.',
    created: 'Received', resolved: 'Resolved', backlog: 'Open at month end', firstResponse: 'First response SLA', resolution: 'Resolution SLA',
    mttr: 'Mean time to resolve', satisfaction: 'Satisfaction', responseRate: 'Response rate', hours: '{n} h', count: '{n}',
    previous: 'Previous month {value}', none: '—', rateHint: 'Share of the tickets resolved in the month with an answer',
    distribution: 'Ratings', responses: '{n} answers', oneResponse: '1 answer', noResponses: 'No answers this month.',
    ratings: ['', 'Very dissatisfied', 'Dissatisfied', 'Neutral', 'Satisfied', 'Very satisfied'],
    byCategory: 'By category', categoryLine: '{created} received · {resolved} resolved', noCategories: 'No tickets this month.',
    low: 'Low ratings (1–2)', noLow: 'No low ratings.', lowHint: 'Only tickets you can read are shown.',
    mailings: 'Mail sent for this month', noMailings: 'No mail was sent for this month.',
    recipients: 'Recipients', recipientsIntro: 'Fixed reports can be mailed to people outside the support team, such as executives. Recipients added later do not get months already fixed.',
    noRecipients: 'No recipients yet.', add: 'Add', addLabel: 'Person to add', choose: 'Choose',
    off: 'Off', noAddress: 'No email address', stop: 'Stop', resume: 'Resume', addedDone: 'Recipient added.', savedDone: 'Recipient updated.',
    roles: { requester: 'Requester', agent: 'Agent', admin: 'Administrator' },
  },
};

const lang = () => (getLanguage() === 'en' ? 'en' : 'ja');
function l(key, values) {
  let value = copy[lang()][key] ?? copy.ja[key] ?? key;
  if (typeof value !== 'string') return value;
  for (const [name, replacement] of Object.entries(values ?? {})) value = value.split('{' + name + '}').join(String(replacement));
  return value;
}

function monthLabel(month) {
  const [year, value] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(lang() === 'en' ? 'en-US' : 'ja-JP', { year: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, value - 1, 1)));
}

const percent = (target) => (target?.percent === null || target?.percent === undefined ? l('none') : `${target.percent}%`);
const hours = (value) => (value === null || value === undefined ? l('none') : l('hours', { n: value }));
const average = (value) => (value === null || value === undefined ? l('none') : `${value} / 5`);

function tile(label, value, before, tone, hint) {
  return `<div class="metric card"${hint ? ` title="${e(hint)}"` : ''}><div class="metric-icon ${tone}">◇</div>
    <div><span>${e(label)}</span><strong>${e(value)}</strong>${before === undefined ? '' : `<small class="muted">${e(l('previous', { value: before }))}</small>`}</div></div>`;
}

function figures(report) {
  const before = report.previous ?? {};
  const sat = report.satisfaction;
  return `<div class="metrics">
      ${tile(l('created'), l('count', { n: report.created }), l('count', { n: before.created ?? 0 }), 'blue')}
      ${tile(l('resolved'), l('count', { n: report.resolved }), l('count', { n: before.resolved ?? 0 }), 'mint')}
      ${tile(l('backlog'), l('count', { n: report.backlog }), l('count', { n: before.backlog ?? 0 }), 'amber')}
      ${tile(l('mttr'), hours(report.mttrHours), hours(before.mttrHours), 'violet')}
    </div>
    <div class="metrics">
      ${tile(l('firstResponse'), percent(report.firstResponse), percent(before.firstResponse), 'blue')}
      ${tile(l('resolution'), percent(report.resolution), percent(before.resolution), 'mint')}
      ${tile(l('satisfaction'), average(sat.average), average(before.satisfaction?.average), 'amber')}
      ${tile(l('responseRate'), sat.ratePercent === null ? l('none') : `${sat.ratePercent}%`, before.satisfaction?.ratePercent == null ? l('none') : `${before.satisfaction.ratePercent}%`, 'violet', l('rateHint'))}
    </div>`;
}

function distribution(report) {
  const sat = report.satisfaction;
  const top = Math.max(1, ...sat.distribution);
  const answers = sat.responses === 1 && lang() === 'en' ? l('oneResponse') : l('responses', { n: sat.responses });
  return `<section class="card padded"><h2>${e(l('distribution'))} <span class="muted">${e(answers)}</span></h2>
    ${sat.responses ? `<ul class="category-chart">${[5, 4, 3, 2, 1].map((rating) => `<li>
        <span>${rating} · ${e(l('ratings')[rating])}</span>
        <meter min="0" max="${top}" value="${sat.distribution[rating - 1]}"></meter>
        <strong>${e(l('count', { n: sat.distribution[rating - 1] }))}</strong></li>`).join('')}</ul>` : `<p class="muted">${e(l('noResponses'))}</p>`}
  </section>`;
}

function categoryList(report) {
  const top = Math.max(1, ...report.byCategory.map((row) => row.created));
  return `<section class="card padded"><h2>${e(l('byCategory'))}</h2>
    ${report.byCategory.length ? `<ul class="category-chart">${report.byCategory.map((row) => `<li>
        <span>${e(t(categories[row.category] ?? row.category))}</span>
        <meter min="0" max="${top}" value="${row.created}"></meter>
        <strong>${e(l('categoryLine', { created: row.created, resolved: row.resolved }))}</strong></li>`).join('')}</ul>` : `<p class="muted">${e(l('noCategories'))}</p>`}
  </section>`;
}

function lowRatings(data) {
  return `<section class="card list"><div class="card-heading"><h2>${e(l('low'))}</h2><small class="muted">${e(l('lowHint'))}</small></div>
    ${data.lowRatings.length ? data.lowRatings.map((row) => `<div class="row low-rating">
        <span class="survey-score low">${e(row.rating)}</span>
        <div><a href="#tickets?id=${e(row.ticketId)}"><strong>${number(row.number, row.kind)} ${e(row.title)}</strong></a>
          <small class="muted"> · ${e(l('ratings')[row.rating])}${row.assignee ? ` · ${e(row.assignee)}` : ''} · ${time(row.answeredAt)}</small>
          ${row.comment ? `<p class="body-text">${e(row.comment)}</p>` : ''}</div></div>`).join('') : empty(l('noLow'))}
  </section>`;
}

function status(data) {
  if (data.fixed) {
    if (data.scope === 'visible') return `<p class="muted">${e(l('visible'))}</p>`;
    const how = data.fixed.automatic ? l('automatic') : l('byHand', { name: data.fixed.generatedBy });
    if (state.user?.company) {
      const sent = data.mailings.length;
      const pending = data.fixed.mailed + data.fixed.skipped - sent;
      return `<p class="muted">${l('fixedAt', { date: time(data.fixed.generatedAt), how: e(how) })} ·
        ${e(l('sent', { n: sent }))} · ${e(l('pending', { n: pending }))}</p>
        ${data.retryable ? `<button class="button secondary" data-action="monthly-retry" data-month="${e(data.month)}">${e(l('retry', { n: data.retryable }))}</button>` : ''}`;
    }
    return `<p class="muted">${l('fixedAt', { date: time(data.fixed.generatedAt), how: e(how) })} · ${e(l('mailedTo', { n: data.fixed.mailed }))}${
      data.fixed.skipped ? ` · ${e(l('skipped', { n: data.fixed.skipped }))}` : ''}</p>`;
  }
  // A month is fixed at 09:00 JST (00:00 UTC) on the 1st of the next month.
  const [year, month] = data.month.split('-').map(Number);
  const fixesOn = new Date(Date.UTC(year, month, 1)).toISOString();
  const text = data.month <= data.dueMonth
    ? `<p class="muted">${e(l('pastNotFixed'))}</p>`
    : `<p class="muted">${e(l('notFixed'))} ${l('fixesOn', { date: time(fixesOn) })}</p>`;
  return `${text}${data.canFix ? `<p><button class="button secondary" type="button" data-action="monthly-fix" data-month="${e(data.month)}">${e(l('fix'))}</button></p>` : ''}`;
}

function picker(data) {
  return `<form id="monthly-month" class="filters" aria-label="${e(l('month'))}">
      <label>${e(l('month'))}<input type="month" name="month" value="${e(data.month)}" max="${e(data.current)}" min="2000-01" required></label>
      <button class="button secondary" type="submit">${e(l('show'))}</button>
      ${state.user?.company ? `<a class="button secondary" download href="/api/v1/reports/monthly?month=${e(data.month)}&amp;format=csv">${e(l('csv'))}</a>` : ''}
    </form>
    ${data.months.length ? `<p class="muted">${e(l('fixedMonths'))}: ${data.months.map((month) => month === data.month
      ? `<strong>${e(monthLabel(month))}</strong>`
      : `<a href="#reports?view=monthly&month=${e(month)}">${e(monthLabel(month))}</a>`).join(' · ')}</p>` : ''}`;
}

function mailings(data) {
  if (!data.canManage || !data.fixed) return '';
  return `<section class="card padded"><h2>${e(l('mailings'))}</h2>
    ${data.mailings.length ? `<ul class="plain-list">${data.mailings.map((row) => `<li>${e(row.name)} · ${e(row.address)} · ${time(row.sentAt)}</li>`).join('')}</ul>` : `<p class="muted">${e(l('noMailings'))}</p>`}
  </section>`;
}

function recipientsCard(list) {
  if (!list) return '';
  const roles = l('roles');
  return `<section class="card padded"><h2>${e(l('recipients'))}</h2><p class="muted">${e(l('recipientsIntro'))}</p>
    ${list.recipients.length ? `<ul class="plain-list recipient-list">${list.recipients.map((row) => `<li>
        <span><strong>${e(row.name)}</strong> <small class="muted">${e(roles[row.role] ?? row.role)}${row.address ? ` · ${e(row.address)}` : ` · ${e(l('noAddress'))}`}${row.active ? '' : ` · ${e(l('off'))}`}</small></span>
        <button class="button secondary" type="button" data-action="monthly-recipient" data-user="${e(row.userId)}" data-version="${e(row.version)}" data-active="${row.active ? '0' : '1'}">${e(l(row.active ? 'stop' : 'resume'))}</button>
      </li>`).join('')}</ul>` : `<p class="muted">${e(l('noRecipients'))}</p>`}
    ${list.users.length ? `<form id="monthly-recipient-add" class="filters">
        <label>${e(l('addLabel'))}<select name="userId" required><option value="">${e(l('choose'))}</option>
          ${list.users.map((user) => `<option value="${e(user.id)}">${e(user.name)}（${e(roles[user.role] ?? user.role)}）</option>`).join('')}</select></label>
        <button class="button secondary" type="submit">${e(l('add'))}</button></form>` : ''}
  </section>`;
}

export async function render(tabs) {
  const { params, signal } = state;
  const month = params.get('month');
  const data = await api('reports/monthly' + (month ? '?' + new URLSearchParams({ month }) : ''), { signal });
  if (signal.aborted) return null;
  const list = data.canManage ? await api('reports/monthly/recipients', { signal }) : null;
  if (signal.aborted) return null;
  return `<div class="page-heading"><div><h1>${e(l('title'))}${lang() === 'en' ? ': ' : '：'}${e(monthLabel(data.month))}</h1><p>${e(l(state.user?.company ? 'demo' : 'intro'))}</p></div></div>
    ${tabs}
    ${picker(data)}
    ${status(data)}
    ${figures(data.report)}
    ${state.user?.company ? `<p class="muted">${e(l(data.report.responseBasis === 'resolution' ? 'basis' : 'legacyBasis'))}</p>` : ''}
    <div class="monthly-grid">${distribution(data.report)}${categoryList(data.report)}</div>
    ${lowRatings(data)}
    ${mailings(data)}
    ${recipientsCard(list)}`;
}

export function submitForm(form, values) {
  if (form.id === 'monthly-month') {
    setHash('#reports?' + new URLSearchParams({ view: 'monthly', month: values.month }));
    return true;
  }
  if (form.id === 'monthly-recipient-add') {
    submit(form, 'reports/monthly/recipients/' + encodeURIComponent(values.userId), 'PUT', { active: true, version: null },
      () => update(l('addedDone')));
    return true;
  }
  return false;
}

export async function action(name, button) {
  if (name === 'monthly-retry' && !window.confirm(l('confirmRetry', { month: monthLabel(button.dataset.month) }))) return true;
  if (name !== 'monthly-retry' && name !== 'monthly-fix' && name !== 'monthly-recipient') return false;
  if (name === 'monthly-fix' && !window.confirm(l('fixConfirm', { month: monthLabel(button.dataset.month) }))) return true;
  button.disabled = true;
  try {
    if (name === 'monthly-retry') {
      await api('reports/monthly/retry', { method: 'POST', operation: crypto.randomUUID(), payload: { month: button.dataset.month } });
      await update(l('retried'));
    } else if (name === 'monthly-fix') {
      await api('reports/monthly', { method: 'POST', operation: crypto.randomUUID(), payload: { month: button.dataset.month } });
      await update(l('fixedDone'));
    } else {
      await api('reports/monthly/recipients/' + encodeURIComponent(button.dataset.user), {
        method: 'PUT', operation: crypto.randomUUID(),
        payload: { active: button.dataset.active === '1', version: Number(button.dataset.version) },
      });
      await update(l('savedDone'));
    }
  } catch (error) {
    if (error.status === 401) throw error;
    notify(error.message);
  } finally {
    if (button.isConnected) button.disabled = false;
  }
  return true;
}
