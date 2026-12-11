import { badge, categories, escape as e, icon, number, t, time } from '../ui.js';
import { empty } from './common.js';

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

// Business minutes as h:mm. The deadline column reads as a countdown, so
// minutes past an hour stay visible instead of rounding to days.
function clock(minutes) {
  const value = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
}

function dueState(due) {
  if (due.completedAt) return 'done';
  if (due.status === 'overdue') return 'overdue';
  if (due.paused) return 'paused';
  return due.soon ? 'soon' : 'running';
}

// The state and its words for one deadline, shared by the list column and the
// detail action row so both say the same thing.
export function dueLabel(due) {
  const state = dueState(due);
  const text = {
    done: t(due.status === 'missed' ? '期限超過で完了' : '期限内に完了'),
    overdue: `${t('超過')} ${clock(due.overdueMinutes)}`,
    paused: t('停止中'),
    soon: `${t('残り')} ${clock(due.remainingMinutes)}`,
    running: `${t('残り')} ${clock(due.remainingMinutes)}`,
  }[state];
  return { state, text };
}

// The first cell of a staff list: remaining business time, or the time past
// the deadline, with a bar of the target already used. The words carry the
// state so color is never the only signal.
function dueCell(ticket) {
  const due = ticket?.due;
  if (!due || typeof due !== 'object' || Array.isArray(due) || !due.dueAt) {
    return `<td class="due-cell" data-due="none"><span class="due-time muted">${e(t('期限なし'))}</span></td>`;
  }
  const { state, text } = dueLabel(due);
  const used = Number(due.usedMinutes);
  const total = Number(due.targetMinutes);
  const share = state === 'overdue' ? 100 : Math.min(100, Math.round((used / total) * 100));
  const bar = state !== 'done' && total > 0 && Number.isFinite(share)
    ? `<progress max="100" value="${share}" aria-hidden="true"></progress>` : '';
  const target = due.target === 'resolution' ? '解決期限' : '応答期限';
  return `<td class="due-cell" data-due="${state}"><span class="due-time">${e(text)}</span>${bar}<small>${e(t(target))} ${time(due.dueAt)}</small></td>`;
}

export function ticketRow(ticket, selectedId = '', options = {}) {
  const selected = ticket.id === selectedId;
  return `<tr data-row-id="${e(ticket.id)}" class="${selected ? 'selected' : ''}">
      ${options.due ? dueCell(ticket) : ''}<td><a class="ticket-title" href="#tickets?id=${e(ticket.id)}" data-open="${e(ticket.id)}" aria-expanded="${selected}">
        <span class="ticket-subject"><strong>${e(ticket.title)}</strong>${badge(ticket.status)}</span>
        <small>${number(ticket.number, ticket.kind)} <span>・</span> ${e(t(categories[ticket.category]))} <span>・</span> P${e(ticket.priority)}
          ${ticket.assignee ? ` <span>・</span> ${e(ticket.assignee)}` : ''}
          ${mergeSummary(ticket)}</small>
      </a></td>
      <td class="row-labels">${labelChips(ticket.labels)}</td>
      <td class="date date-column">${time(ticket.updated_at)}</td>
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
  const nextCursor = pagination?.nextCursor;
  const footer = nextCursor
    ? `<div class="ticket-pagination" data-ticket-pagination>
        <button type="button" class="button secondary" data-action="ticket-load-more">${e(t('続きを読み込む'))}</button>
      </div>`
    : truncated
      ? `<p class="muted limit">${e(t('先頭の100件を表示しています。条件を絞り込んでください。'))}</p>`
      : '';
  return `<div class="ticket-table"><table>
    <thead><tr>${due ? `<th scope="col" class="due-column">${e(t('期限'))}</th>` : ''}<th scope="col">${e(t('チケット'))}</th><th scope="col" class="label-column">${e(t('ラベル'))}</th><th scope="col" class="date-column">${e(t('更新日時'))}</th></tr></thead>
    <tbody>${tickets.map((ticket) => ticketRow(ticket, selectedId, { due })).join('')}</tbody></table></div>${footer}`;
}

export function articleLinks(articles, selectedId = '') {
  return articles.length ? `<ul class="article-links">${articles.map((article) => `<li data-row-id="${e(article.id)}" class="${article.id === selectedId ? 'selected' : ''}"><a href="#knowledge?id=${e(article.id)}" data-open="${e(article.id)}" data-close-dialog>
    <span class="book-icon">${icon('book')}</span><span><strong>${e(article.title)}</strong><small>${e(article.category)}${article.snippet ? ` · ${e(article.snippet)}` : ''}</small></span>${icon('chevron')}
  </a></li>`).join('')}</ul>` : empty(t('公開中の記事はありません。'));
}
