// Interactions for the floating detail panel. Loaded lazily with a screen
// that can show details, never by the home routes.
import { dom, openDialog, setNavigationGuard, state } from './core.js';
import { escape as e, loadTranslationPart, t } from './ui.js';

const { detailPane, dialog, dialogContent, toast } = dom;

const INTERACTIVE = [
  'a', 'button', 'input', 'select', 'textarea', 'label', 'summary', 'option',
  '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]',
  '[role="menuitem"]', '[role="option"]', '[role="tab"]', '[role="combobox"]',
  '[role="textbox"]', '[role="slider"]', '[role="switch"]', '[role="searchbox"]',
  '[contenteditable]:not([contenteditable="false"])', '[popovertarget]', '[data-open]',
].join(',');

let attached = false;
const touched = new Set();
const boundForms = new WeakSet();
let lastField = null;
let pressedInsidePanel = false;
let pressedWhilePopover = false;
let pressedWhileSelecting = false;
let pending = null;
let confirming = false;
let unloadBound = false;

function designerActive() {
  return Boolean(detailPane && !detailPane.hidden && detailPane.querySelector('.designer-editor'));
}

function placeDetailStatus() {
  if (!detailPane || detailPane.hidden) return;
  const status = detailPane.querySelector('.detail-status');
  const body = detailPane.querySelector('.detail-body');
  const head = detailPane.querySelector('.detail-head');
  if (!status || !body || !head) return;
  if (matchMedia('(max-width: 720px)').matches) {
    if (status.parentElement !== body) body.prepend(status);
  } else if (status.parentElement !== head) {
    head.append(status);
  }
}

function ignoredField(element) {
  if (element.matches('input[type="search"]')) return true;
  const form = element.form;
  if (form) {
    if (form.getAttribute('role') === 'search'
      || form.id === 'filters' || form.id === 'kb-filters'
      || /filters?$/.test(form.id)
      || form.matches('[data-filter], [data-change-filters], [data-asset-filter], [data-renewal-filter]')) {
      return true;
    }
  }
  if (element.closest('#reply')
    && ['body', 'visibility', 'nextStatus', 'templateId', 'citation'].includes(element.name)) {
    return true;
  }
  return false;
}

function isControl(element) {
  return element instanceof HTMLElement
    && element.matches('input, textarea, select')
    && element.type !== 'hidden';
}

function inPanel(element) {
  if (!element?.isConnected) return false;
  if (detailPane.contains(element)) return true;
  const host = element.getRootNode?.()?.host;
  return Boolean(host && detailPane.contains(host));
}

function deepActive() {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

function editable(element) {
  return Boolean(element?.matches?.('input,textarea,select') || element?.isContentEditable
    || element?.getAttribute?.('contenteditable') === 'true' || element?.getAttribute?.('role') === 'textbox');
}

function trackActive() {
  const active = deepActive();
  if (inPanel(active) && editable(active)) lastField = active;
}

function fieldDirty(element) {
  if (!inPanel(element) || element.disabled || element.readOnly) return false;
  if (ignoredField(element)) return false;
  if (element.matches('input[type="file"]')) return (element.files?.length ?? 0) > 0;
  if (element.type === 'checkbox' || element.type === 'radio') {
    return element.checked !== element.defaultChecked;
  }
  if (element.tagName === 'SELECT') {
    if (element.multiple) {
      return [...element.options].some((option) => option.selected !== option.defaultSelected);
    }
    const options = [...element.options];
    const defaults = options.filter((option) => option.defaultSelected);
    const initial = defaults.length
      ? defaults[defaults.length - 1].value
      : (options.find((option) => !option.disabled)?.value ?? '');
    return element.value !== initial;
  }
  return element.value !== element.defaultValue;
}

function isDirty() {
  if (!detailPane || detailPane.hidden || designerActive()) return false;
  if (detailPane.querySelector('[data-dirty]')) return true;
  for (const element of [...touched]) {
    if (!inPanel(element)) {
      touched.delete(element);
      continue;
    }
    if (fieldDirty(element)) return true;
  }
  return false;
}

function focusLast() {
  const inside = (element) => inPanel(element) && !element.disabled;
  const dirty = [...touched].find((element) => inside(element) && fieldDirty(element));
  const target = inside(lastField) ? lastField : dirty ?? [...touched].find(inside);
  target?.focus?.({ preventScroll: true });
}

function clearTouched() {
  touched.clear();
  lastField = null;
}

function markSaved(form) {
  if (!form) return;
  for (const element of [...touched]) {
    if (form.contains(element)) touched.delete(element);
  }
  for (const element of form.querySelectorAll('input, textarea, select')) {
    if (element.type === 'checkbox' || element.type === 'radio') {
      element.defaultChecked = element.checked;
    } else if (element.tagName === 'SELECT') {
      for (const option of element.options) option.defaultSelected = option.selected;
    } else if (element.type !== 'file') {
      element.defaultValue = element.value;
    }
  }
  const dirty = form.querySelectorAll('[data-dirty]');
  for (const element of dirty) element.removeAttribute('data-dirty');
  form.removeAttribute('data-dirty');
}

function bindSaved(form) {
  if (!form || boundForms.has(form)) return;
  boundForms.add(form);
  form.addEventListener('surf-saved', () => markSaved(form));
}

function markTouched(event) {
  const target = event.target;
  if (!detailPane || detailPane.hidden || !(target instanceof HTMLElement)) return;
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  if (path.some((node) => node instanceof Element && node.classList?.contains('nobita-draft'))) {
    const focus = path.find((node) => node instanceof HTMLElement
      && (node.isContentEditable || node.getAttribute?.('role') === 'textbox' || node.matches?.('[data-nobita-editor]')));
    if (focus) lastField = focus;
    return;
  }
  if (!detailPane.contains(target) || !isControl(target) || ignoredField(target)) return;
  touched.add(target);
  lastField = target;
}

function hasSelection() {
  const selection = globalThis.getSelection?.();
  return Boolean(selection && !selection.isCollapsed && selection.toString().length > 0);
}

function openPopover() {
  try {
    return document.querySelector(':popover-open');
  } catch {
    return null;
  }
}

function finishConfirm(value) {
  const current = pending;
  pending = null;
  current?.resolve(value);
}

function openConfirmDialog() {
  return new Promise((resolve) => {
    pending = { resolve };
    openDialog(t('未保存の変更があります'), `<div class="form-actions">
      <button type="button" class="button secondary" data-detail-confirm="continue">${e(t('編集を続ける'))}</button>
      <button type="button" class="button danger" data-detail-confirm="discard">${e(t('破棄して閉じる'))}</button>
    </div>`);
    dialogContent.querySelector('[data-detail-confirm="continue"]')?.focus();
  });
}

async function confirmDiscard() {
  if (!isDirty()) return true;
  if (pending || confirming) return false;
  confirming = true;
  try {
    const root = detailPane.firstElementChild;
    const recordId = state.detailRecordId;
    const sameContent = () => Boolean(detailPane && !detailPane.hidden
      && state.detailRecordId === recordId && root && root.isConnected && detailPane.contains(root));
    await loadTranslationPart('detail').catch(() => {});
    if (dialog.open) {
      const accepted = globalThis.confirm(t('未保存の変更があります'));
      if (!sameContent()) return false;
      if (!accepted) {
        focusLast();
        return false;
      }
      clearTouched();
      return true;
    }
    const choice = await openConfirmDialog();
    if (!sameContent()) return false;
    if (choice !== 'discard') {
      focusLast();
      return false;
    }
    clearTouched();
    return true;
  } finally {
    confirming = false;
  }
}

async function closeActive(restoreFocus) {
  try {
    const { closeActiveDetail } = await import('./app.js');
    await closeActiveDetail(restoreFocus);
  } catch (error) {
    console.error(error);
  }
}

async function closeDesigner() {
  try {
    const { requestCloseDesigner } = await import('./routes/workflows.js');
    await requestCloseDesigner({ restoreFocus: true });
  } catch (error) {
    console.error(error);
  }
}

function onClick(event) {
  const target = event.target instanceof Element ? event.target : event.target?.parentElement;
  const dragInside = pressedInsidePanel;
  const popoverWasOpen = pressedWhilePopover;
  const selecting = pressedWhileSelecting;
  pressedInsidePanel = false;
  pressedWhilePopover = false;
  pressedWhileSelecting = false;
  if (!target || !target.isConnected) return;
  if (dialog.open && (target === dialog || dialog.contains(target))) return;
  if (target === toast || toast.contains(target)) return;
  if (detailPane && !detailPane.hidden && detailPane.contains(target)) return;
  if (popoverWasOpen || openPopover()) return;
  if (target.closest(INTERACTIVE)) return;
  if (dragInside && event.detail !== 0) return;
  if ((selecting && event.detail !== 0) || hasSelection()) return;

  const row = target.closest('[data-row-id]');
  if (row) {
    if (row.matches('[data-open]')) return;
    if (target.closest('td, th')?.querySelector('input[type="checkbox"]')) return;
    const opener = row.querySelector('[data-open]');
    if (opener) opener.click();
    return;
  }

  if (!detailPane || detailPane.hidden) return;
  if (window.innerWidth <= 720) return;
  if (designerActive()) {
    if (pending) return;
    void closeDesigner();
    return;
  }
  if (pending) return;
  void closeActive(true);
}

function onBeforeUnload(event) {
  if (!isDirty()) return;
  event.preventDefault();
  event.returnValue = '';
}

function bindUnload(enable) {
  if (enable === unloadBound) return;
  unloadBound = enable;
  if (enable) window.addEventListener('beforeunload', onBeforeUnload);
  else window.removeEventListener('beforeunload', onBeforeUnload);
}

function attach() {
  if (attached || !detailPane) return;
  attached = true;
  detailPane.removeAttribute('data-fallback');
  document.documentElement.setAttribute('data-detail-panel', '');
  document.addEventListener('input', markTouched, true);
  document.addEventListener('change', markTouched, true);
  document.addEventListener('submit', (event) => {
    if (event.target instanceof HTMLFormElement && detailPane.contains(event.target)) bindSaved(event.target);
  }, true);
  for (const form of detailPane.querySelectorAll('form')) bindSaved(form);

  const pointerDown = (event) => {
    trackActive();
    pressedInsidePanel = Boolean(detailPane && !detailPane.hidden && detailPane.contains(event.target));
    pressedWhilePopover = Boolean(openPopover());
    pressedWhileSelecting = hasSelection();
  };
  document.addEventListener('pointerdown', pointerDown, true);
  document.addEventListener('mousedown', pointerDown, true);
  document.addEventListener('focusin', trackActive, true);
  document.addEventListener('click', onClick);
  detailPane.addEventListener('detail-hidden', () => bindUnload(false));
  matchMedia('(max-width: 720px)').addEventListener('change', placeDetailStatus);

  setNavigationGuard(async () => {
    if (designerActive()) return true;
    return confirmDiscard();
  });

  dialog.addEventListener('click', (event) => {
    if (!pending) return;
    const button = event.target?.closest?.('[data-detail-confirm]');
    if (button && dialogContent.contains(button)) {
      event.preventDefault();
      event.stopPropagation();
      const choice = button.dataset.detailConfirm;
      dialog.close();
      finishConfirm(choice);
      return;
    }
    if (event.target === dialog || event.target?.closest?.('[data-action="close"]')) {
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
      finishConfirm('continue');
    }
  }, true);
  dialog.addEventListener('cancel', (event) => {
    if (!pending) return;
    event.preventDefault();
    dialog.close();
    finishConfirm('continue');
  });
  dialog.addEventListener('close', () => {
    if (pending && !dialog.open) finishConfirm('continue');
  });
  void loadTranslationPart('detail').catch(() => {});
}

export function watch() {
  attach();
  placeDetailStatus();
  // A route may already have put back edits into the new content; keep those.
  for (const element of [...touched]) if (!inPanel(element)) touched.delete(element);
  if (!inPanel(lastField)) lastField = null;
  bindUnload(Boolean(detailPane && !detailPane.hidden));
  for (const form of detailPane.querySelectorAll('form')) bindSaved(form);
  void loadTranslationPart('detail').catch(() => {});
}

export async function canLeave() {
  attach();
  if (designerActive()) return true;
  return confirmDiscard();
}

attach();
