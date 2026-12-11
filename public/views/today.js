import { badge, escape as e, icon, number, t, time } from '../ui.js';
import { newTicket } from './common.js';
import { dueCell, dueLabel } from './due.js';

// Staff home: what is urgent, counts that open the matching ticket view, the
// deadline queue with an inline accept, approvals and today's changes.

function viewLink(query) {
  return '#tickets?' + new URLSearchParams(query);
}

function summary(queue) {
  if (!queue.total) return e(t('対応待ちのチケットはありません。'));
  const next = queue.nextUnassigned;
  const urgent = next
    ? `${e(t('最も急ぐ未割当'))}: <a href="#tickets?id=${e(next.id)}">${number(next.number, next.kind)}</a>${next.due ? `（${e(dueLabel(next.due).text)}）` : ''}`
    : e(t('未割当はありません'));
  return `${e(t('期限超過'))} <strong>${queue.overdue}</strong> · ${e(t('4時間以内'))} <strong>${queue.dueSoon}</strong> · ${urgent}`;
}

function band(data) {
  const counts = data.counts ?? {};
  const group = data.group?.id ?? '';
  const items = [
    ['自分の担当', counts.mine, viewLink({ queue: 'mine', due: 'any' })],
    group ? ['未割当', counts.unassigned, viewLink({ queue: 'unassigned', due: 'any', groupId: group })] : null,
    ['期限超過', counts.overdue, viewLink({ due: 'any', dueState: 'overdue' })],
    ['承認待ち', data.approvals?.total ?? 0, '#inbox?filter=action'],
    ['今日の変更', data.changes?.total ?? 0, '#changes'],
  ].filter(Boolean);
  return `<nav class="today-band" aria-label="${e(t('件数'))}">${items.map(([label, value, href]) =>
    `<a href="${e(href)}"><strong>${e(value ?? '—')}</strong><span>${e(t(label))}</span></a>`).join('')}</nav>`;
}

function queueRow(ticket) {
  const unassigned = !ticket.assignee;
  return `<tr data-row-id="${e(ticket.id)}">${dueCell(ticket)}
    <td><a class="ticket-title" href="#tickets?id=${e(ticket.id)}"><span class="ticket-subject"><strong>${e(ticket.title)}</strong>${badge(ticket.status)}</span>
      <small>${number(ticket.number, ticket.kind)} <span>・</span> P${e(ticket.priority)} <span>・</span> ${e(ticket.assignee ?? t('未割当'))}</small></a></td>
    <td class="today-act">${unassigned ? `<button type="button" class="button secondary" data-action="home-accept" data-id="${e(ticket.id)}">${e(t('引き受ける'))}</button>` : ''}</td>
  </tr>`;
}

function queueCard(data) {
  const queue = data.queue ?? { tickets: [], total: 0 };
  const rows = queue.tickets ?? [];
  return `<section class="card"><div class="card-heading"><h2>${e(t('対応順'))} <span class="view-count">${queue.total}</span></h2>
      <a href="${e(viewLink({ queue: 'mine', due: 'any' }))}">${e(t('すべて見る'))} ${icon('arrow')}</a></div>
    ${rows.length ? `<div class="ticket-table"><table><tbody>${rows.map((ticket) => queueRow(ticket)).join('')}</tbody></table></div>`
      : `<p class="muted padded-note">${e(t('対応待ちのチケットはありません。'))}</p>`}
  </section>`;
}

function sideItem(item, extra = '') {
  return `<li><a href="${e(item.link)}"><strong>${e(item.number)}</strong> ${e(item.title)}</a>${extra}</li>`;
}

function approvalsCard(approvals) {
  const items = approvals?.items ?? [];
  return `<section class="card padded today-side"><h2>${e(t('承認待ち'))} <span class="view-count">${approvals?.total ?? 0}</span></h2>
    ${items.length ? `<ul>${items.map((item) => sideItem(item,
      item.dueAt ? `<small class="${item.overdue ? 'urgent' : 'muted'}">${e(t('期限'))} ${time(item.dueAt)}</small>` : '')).join('')}</ul>`
      : `<p class="muted">${e(t('承認待ちはありません。'))}</p>`}
  </section>`;
}

function clock(iso) {
  return time(iso).split(' ').pop();
}

function changesCard(changes) {
  const items = changes?.items ?? [];
  return `<section class="card padded today-side"><h2>${e(t('今日の変更予定'))} <span class="view-count">${changes?.total ?? 0}</span></h2>
    ${items.length ? `<ul>${items.map((item) => sideItem(item,
      `<small class="muted">${clock(item.plannedStart)}–${item.plannedEnd ? clock(item.plannedEnd) : ''}${item.ticket?.id
        ? ` · ${e(t('関連チケット'))} <a href="#tickets?id=${e(item.ticket.id)}">${number(item.ticket.number, item.ticket.kind)}</a>` : ''}</small>`)).join('')}</ul>`
      : `<p class="muted">${e(t('今日の変更予定はありません。'))}</p>`}
  </section>`;
}

export function today(data) {
  return `<div class="page-heading today-head"><div><h1>${e(t('今日の対応'))}</h1>
      <p class="today-summary">${summary(data.queue ?? { total: 0 })}</p></div>${newTicket()}</div>
    ${band(data)}
    <div class="today-grid">${queueCard(data)}<div class="today-aside">${approvalsCard(data.approvals)}${changesCard(data.changes)}</div></div>`;
}

// The server refuses anyone outside the ticket's group. A 409 means someone
// else accepted first: name them, then refresh.
export async function accept(button) {
  const { api, notify, sessionExpired, update } = await import('../core.js');
  const id = encodeURIComponent(button.dataset.id);
  button.disabled = true;
  try {
    await api('tickets/' + id + '/accept', { method: 'POST', operation: crypto.randomUUID() });
    return update(t('チケットを引き受けました。'));
  } catch (error) {
    if (error.status === 401) return sessionExpired();
    if (error.status !== 409) {
      button.disabled = false;
      return notify(error.message);
    }
    const owner = (await api('tickets/' + id).catch(() => null))?.ticket?.assignee;
    return update(owner ? `${t('すでに担当者がいます')}: ${owner}` : error.message);
  }
}
