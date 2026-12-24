// Shared one-row list controls: search field with submit button, tabs,
// conditions button/popover and removable condition chips. The ticket list,
// inbox, knowledge and reply-template screens all render these pieces so the
// markup and responsive CSS stay in one place.
import { escape as e, icon, t } from '../ui.js';

export function searchField({
  value = '', placeholder = '', label = placeholder, maxlength = 80, name = 'q',
} = {}) {
  return `<div class="search-field"><button class="search-submit" type="submit" aria-label="${e(t('検索'))}" title="${e(t('検索'))}">${icon('search')}</button><input name="${e(name)}" type="search" maxlength="${e(maxlength)}" value="${e(value)}" placeholder="${e(placeholder)}" aria-label="${e(label)}"></div>`;
}

export function conditionToggle(id, count = 0) {
  const badge = count ? ` <span class="view-count">${e(count)}</span>` : '';
  return `<button class="button secondary condition-toggle" type="button" popovertarget="${e(id)}" aria-haspopup="dialog">${icon('filter')}${e(t('条件'))}${badge}</button>`;
}

export function conditionPopover(id, fields = '') {
  return `<div id="${e(id)}" class="condition-pop" popover role="dialog" aria-label="${e(t('条件'))}">
    <div class="condition-grid">
      ${fields}
    </div>
    <div class="condition-actions">
      <button class="button secondary" type="button" popovertarget="${e(id)}" popovertargetaction="hide">${e(t('閉じる'))}</button>
      <button class="button primary" type="submit">${e(t('適用'))}</button>
    </div>
  </div>`;
}

export function listFilterForm({
  id, ariaLabel = t('検索'), className = '', search = '', hidden = '', after = '', conditions = null,
}) {
  const toggle = conditions ? conditionToggle(conditions.id, conditions.count ?? 0) : '';
  const popover = conditions ? conditionPopover(conditions.id, conditions.fields ?? '') : '';
  const classes = ['filters', 'ticket-filters', className].filter(Boolean).join(' ');
  return `<form id="${e(id)}" class="${classes}" role="search" aria-label="${e(ariaLabel)}">${search}${hidden}${after}${toggle}${popover}</form>`;
}

export function conditionChip({ href, text }) {
  return `<a class="condition-chip" href="${e(href)}" aria-label="${e(t('条件を外す'))}: ${e(text)}">${e(text)}${icon('close')}</a>`;
}

export function conditionChips(items = [], reset = null) {
  if (!items.length) return '';
  return `<div class="condition-chips">${items.map(conditionChip).join('')}${reset
    ? `<a class="condition-reset" href="${e(reset.href)}">${e(t('条件をすべて解除'))}</a>`
    : ''}</div>`;
}

export function tabLink({ href, label, current = false, attrs = '', countAttr = '' }) {
  const count = countAttr !== '' ? `<span class="view-count" data-view-count="${e(countAttr)}"></span>` : '';
  return `<a href="${e(href)}"${attrs}${current ? ' aria-current="page"' : ''}>${e(t(label))}${count}</a>`;
}

export function listTabs({ label, items = [] }) {
  return `<nav class="ticket-views" aria-label="${e(t(label))}">${items.map(tabLink).join('')}</nav>`;
}

export function listBar({ tabs = '', form = '', chips = '' }) {
  return `<div class="ticket-list-bar"><div class="ticket-list-row">${tabs}${form}</div></div>${chips}`;
}
