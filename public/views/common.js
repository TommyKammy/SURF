import { escape as e, icon, t } from '../ui.js';

export const empty = (label) => `<div class="empty">${icon('inbox')}<p>${e(label)}</p></div>`;
export const serviceGlyph = id => ({
  'pc-loan':'tickets','saas-account':'user','access-grant':'key',offboarding:'users',onboarding:'rocket',
})[id] ?? 'grid';

export const newTicket = () => `<button class="button primary" data-action="new-ticket">${icon('plus')} ${e(t('新規チケット'))}</button>`;
export const errorSlot = '<p class="form-error" role="alert" hidden></p>';

export function pager({page, pages}, href) {
  if (!(pages > 1)) return '';
  const link = (n, label) => n < 1 || n > pages ? '' :
    `<a class="button secondary" href="${e(href(n))}">${e(t(label))}</a>`;
  return `<nav class="ticket-pagination form-actions">${link(page-1,'前へ')}<span>${page} / ${pages}</span>${link(page+1,'次へ')}</nav>`;
}

export function header(title, description, action = '') {
  return `<div class="page-heading"><div><h1>${e(t(title))}</h1><p>${e(t(description))}</p></div>${action}</div>`;
}

export function statusChip(active) {
  return `<span class="operation-state${active ? '' : ' needs-attention'}">${e(t(active ? '有効' : '無効'))}</span>`;
}

export function operationRow({ id, title, subtitle, state, selected }) {
  return `<button type="button" class="row operation-row${selected ? ' active' : ''}" data-open="${e(id)}" data-row-id="${e(id)}" aria-controls="item-detail" aria-expanded="${selected}">
    <span class="normal" aria-hidden="true">◇</span>
    <span class="operation-info"><strong>${e(title)}</strong>${state ?? ''}<small>${subtitle}</small></span>
  </button>`;
}
