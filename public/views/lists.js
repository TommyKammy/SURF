import { categories, escape as e, icon, number, t } from '../ui.js';
import { empty } from './common.js';
import { dueCell } from './due.js';
import { ticketBadge } from './incident-status.js';
import { agoTime, personAvatar } from './people.js';

const labelColors = {
  紫: '#8063AC', 青: '#467DB0', 緑: '#428267', 橙: '#AE743B', 赤: '#B75560',
  PURPLE: '#8063AC', BLUE: '#467DB0', GREEN: '#428267', ORANGE: '#AE743B', RED: '#B75560',
};

function labelColor(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  const key = raw.toUpperCase();
  const mapped = Object.hasOwn(labelColors, key) ? labelColors[key] : raw;
  const color = mapped.toUpperCase();
  return /^#[0-9A-F]{6}$/.test(color) ? color : '';
}

export function labelChips(labels = []) {
  if (!Array.isArray(labels) || !labels.length) return '';
  return labels.map((label) => {
    if (!label || typeof label !== 'object' || Array.isArray(label)) return '';
    const color = labelColor(label.color);
    const dataColor = color ? ` data-color="${color}"` : '';
    return `<span class="ticket-label"${dataColor}><i aria-hidden="true"${dataColor}></i>${e(label.name)}</span>`;
  }).join('');
}

// `merged` is the current contract and `merged_into` is only projected when
// the target is readable. Older payloads may only carry `merged_into`, so both
// forms count as merged while the target object remains the only link marker.
export function isMerged(ticket) {
  return Boolean(ticket?.merged || ticket?.merged_into);
}

export function mergeTarget(ticket) {
  const target = ticket?.merged_into;
  return target && typeof target === 'object' && !Array.isArray(target) ? target : null;
}

function mergeSummary(ticket) {
  if (!isMerged(ticket)) return '';
  const target = mergeTarget(ticket);
  if (target?.number === null || target?.number === undefined) {
    return ` <span>・</span> ${e(t('統合済み'))}`;
  }
  return ` <span>・</span> ${number(target.number, ticket.kind)} ${e(t('に統合'))}`;
}

export function ticketRow(ticket, selectedId = '', options = {}) {
  const selected = ticket.id === selectedId;
  const bulk = options.bulk
    ? `<td class="bulk-cell"><input type="checkbox" data-bulk-check="${e(ticket.id)}" aria-label="${e(t('選択'))}: ${e(ticket.title)}"${options.checked ? ' checked' : ''}></td>`
    : '';
  return `<tr data-row-id="${e(ticket.id)}" class="${selected ? 'selected' : ''}">
      ${bulk}${options.due ? dueCell(ticket) : ''}<td><a class="ticket-title" href="#tickets?id=${e(ticket.id)}" data-open="${e(ticket.id)}" aria-expanded="${selected}">
        <span class="ticket-subject"><strong>${e(ticket.title)}</strong>${ticketBadge(ticket)}</span>
        <small>${number(ticket.number, ticket.kind)} <span>・</span> ${e(t(categories[ticket.category]))} <span>・</span> P${e(ticket.priority)}
          ${ticket.assignee ? ` <span>・</span> <span class="ticket-assignee">${personAvatar(ticket.assignee)}<span>${e(t(ticket.assignee))}</span></span>` : ''}
          ${mergeSummary(ticket)}</small>
      </a></td>
      <td class="row-labels">${labelChips(ticket.labels)}</td>
      <td class="date date-column">${agoTime(ticket.updated_at)}</td>
    </tr>`;
}

// A list whose rows carry deadlines (the staff ticket list) gets the deadline
// column; the home summary and requester lists do not.
export function hasDueColumn(tickets) {
  return Array.isArray(tickets) && tickets.some((ticket) => ticket?.due && typeof ticket.due === 'object');
}

export function ticketTable(tickets, truncated = false, selectedId = '', pagination = {}) {
  if (!tickets.length) return empty(t('該当するチケットはありません。'));
  const due = hasDueColumn(tickets);
  const bulk = Boolean(pagination?.bulk);
  const selectedIds = new Set(Array.isArray(pagination?.selectedIds) ? pagination.selectedIds : []);
  const allChecked = bulk && tickets.length > 0 && tickets.every((ticket) => selectedIds.has(ticket.id));
  const nextCursor = pagination?.nextCursor;
  const footer = nextCursor
    ? `<div class="ticket-pagination" data-ticket-pagination>
        <button type="button" class="button secondary" data-action="ticket-load-more">${e(t('続きを読み込む'))}</button>
      </div>`
    : truncated
      ? `<p class="muted limit">${e(t('先頭の100件を表示しています。条件を絞り込んでください。'))}</p>`
      : '';
  return `<div class="ticket-table"><table>
    <thead><tr>${bulk ? `<th scope="col" class="bulk-column"><input type="checkbox" data-bulk-all aria-label="${e(t('表示行をすべて選択'))}"${allChecked ? ' checked' : ''}></th>` : ''}${due ? `<th scope="col" class="due-column">${e(t('期限'))}</th>` : ''}<th scope="col">${e(t('チケット'))}</th><th scope="col" class="label-column">${e(t('ラベル'))}</th><th scope="col" class="date-column">${e(t('更新日時'))}</th></tr></thead>
    <tbody>${tickets.map((ticket) => ticketRow(ticket, selectedId, { due, bulk, checked: selectedIds.has(ticket.id) })).join('')}</tbody></table></div>${footer}`;
}

export function articleLinks(articles, selectedId = '') {
  return articles.length ? `<ul class="article-links">${articles.map((article) => `<li data-row-id="${e(article.id)}" class="${article.id === selectedId ? 'selected' : ''}"><a href="#knowledge?id=${e(article.id)}" data-open="${e(article.id)}" data-close-dialog>
    <span class="book-icon">${icon('book')}</span><span><strong>${e(article.title)}</strong><small>${e(article.category)}${article.snippet ? ` · ${e(article.snippet)}` : ''}</small></span>${icon('chevron')}
  </a></li>`).join('')}</ul>` : empty(t('公開中の記事はありません。'));
}
