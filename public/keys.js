import { api, dom, state } from './core.js';
import { escape as e, icon, loadTranslations, number, statuses, t } from './ui.js';

// Keyboard shortcuts beyond "/" and Esc. Loaded on the first ⌘K (Ctrl+K), a
// press of the "go to or search" button, or J/K over a list, so no screen's
// first load carries it.

const { dialog, dialogContent, main, nav, shell, themeToggle } = dom;

// J/K: open the next or previous row of the list in the detail pane. The
// reference row is the one open in the pane, else the one holding focus (Esc
// returns focus there), else the list starts at its first row.
export function step(down) {
  const rows = [...main.querySelectorAll('[data-row-id]')].filter((row) => row.matches('[data-open]') || row.querySelector('[data-open]'));
  if (!rows.length) return;
  const reading = shell.classList.contains('reading');
  const at = rows.findIndex((row) => reading
    ? row.dataset.rowId === state.detailRecordId
    : row.contains(document.activeElement));
  const next = at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (down ? 1 : -1)));
  if (next === at && reading) return;
  const row = rows[next];
  row.scrollIntoView({ block: 'nearest' });
  (row.matches('[data-open]') ? row : row.querySelector('[data-open]'))?.click();
}

// The palette lists what this person can reach: screens from the navigation
// already drawn for their role, actions they may take, and tickets, service
// requests and articles from the same list APIs the screens use, which apply
// the server's own visibility rules.
let items = [];
let selected = 0;
let found = [];
let services = null;
let request = null;
let timer = 0;

function actions(term) {
  const requester = state.user?.role === 'requester';
  const ask = requester && term ? t('「{name}」について問い合わせる').replace('{name}', term) : t(requester ? '問い合わせる' : '新規チケット');
  const list = [{ group: '操作', label: ask, always: true, run: async () => {
    await loadTranslations(['tickets']);
    (await import('./routes/tickets.js')).openTicketDialog({ title: term });
  } }];
  if (state.user?.role === 'admin') list.push({ group: '操作', label: t('記事を作成'), run: async () => {
    await loadTranslations(['knowledge']);
    (await import('./routes/knowledge.js')).openArticleDialog();
  } });
  list.push({ group: '操作', label: themeToggle.getAttribute('aria-label') ?? t('配色を切り替える'), run: () => themeToggle.click() });
  return list;
}

function screens() {
  const links = [...nav.querySelectorAll('a')].map((link) => ({ group: '移動', label: link.textContent.trim(), href: link.getAttribute('href') }));
  if (!links.some((link) => link.href === '#settings')) links.push({ group: '移動', label: t('アカウント設定'), href: '#settings' });
  return links;
}

function render() {
  const input = dialogContent.querySelector('#palette-q');
  const list = dialogContent.querySelector('#palette-list');
  if (!input || !list) return;
  const term = input.value.trim();
  const needle = term.toLowerCase();
  const local = [...screens(), ...actions(term)]
    .filter((item) => item.always || !needle || item.label.toLowerCase().includes(needle));
  // Typing usually means "find a record": records come first once a query
  // is entered; with no query the screens and actions come first.
  items = needle ? [...found, ...local] : local;
  selected = Math.min(selected, Math.max(0, items.length - 1));
  let group = '';
  list.innerHTML = items.map((item, index) => `${item.group !== group ? `<li class="palette-group" role="presentation">${e(t(group = item.group))}</li>` : ''}
    <li id="palette-${index}" role="option" data-index="${index}" aria-selected="${index === selected}"><span>${e(item.label)}</span>${item.meta ? `<small>${e(item.meta)}</small>` : ''}</li>`).join('')
    || `<li class="palette-group" role="presentation">${e(t('該当する候補はありません'))}</li>`;
  if (items.length) input.setAttribute('aria-activedescendant', 'palette-' + selected);
  else input.removeAttribute('aria-activedescendant');
  list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}

function status(text) {
  const element = dialogContent.querySelector('#palette-status');
  if (element) element.textContent = text;
}

async function search(term) {
  request?.abort();
  found = [];
  if (!term) {
    status('');
    return render();
  }
  const controller = new AbortController();
  request = controller;
  const { signal } = controller;
  status(t('検索中…'));
  const needle = term.toLowerCase();
  services ??= api('catalog').then((data) => data.items ?? [], () => { services = null; return []; });
  const [tickets, articles, catalog] = await Promise.all([
    api('tickets?' + new URLSearchParams({ q: term }), { signal }).then((data) => data.tickets ?? [], (error) => error),
    api('articles?' + new URLSearchParams({ q: term, mode: 'suggest', limit: '5' }), { signal }).then((data) => data.articles ?? [], (error) => error),
    services,
  ]);
  if (signal.aborted || request !== controller) return;
  request = null;
  const failed = tickets instanceof Error || articles instanceof Error;
  found = [
    ...(tickets instanceof Error ? [] : tickets.slice(0, 6)).map((ticket) => ({
      group: 'チケット', label: `${number(ticket.number, ticket.kind)}　${ticket.title}`,
      meta: t(statuses[ticket.status] ?? ticket.status), href: '#tickets?id=' + encodeURIComponent(ticket.id),
    })),
    ...catalog.filter((item) => `${item.title} ${item.summary ?? ''}`.toLowerCase().includes(needle)).slice(0, 4).map((item) => ({
      group: '申請', label: item.title, meta: t('申請する'), href: '#catalog?id=' + encodeURIComponent(item.item_id),
    })),
    ...(articles instanceof Error ? [] : articles).map((article) => ({
      group: '記事', label: article.title, meta: article.category ?? '', href: '#knowledge?id=' + encodeURIComponent(article.id),
    })),
  ];
  selected = 0;
  render();
  status(failed ? t('一部の候補を読み込めませんでした。') : t('{count}件の候補').replace('{count}', String(items.length)));
}

function choose(index) {
  const item = items[index];
  if (!item) return;
  dialog.close();
  settle(); // before an action opens the next dialog
  if (item.run) return void item.run();
  if (location.hash === item.href) return;
  location.hash = item.href;
}

function keydown(event) {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (!items.length) return;
    selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    render();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    choose(selected);
  }
}

// The shared dialog's close event is queued: a late one from a dialog closed
// just before the palette opened must not undo it, as in app.js.
function settle() {
  dialog.classList.remove('palette-dialog');
  request?.abort();
  request = null;
  clearTimeout(timer);
}
dialog.addEventListener('close', () => { if (!dialog.open) settle(); });

export async function palette() {
  if (dialog.open || !state.user) return;
  await loadTranslations(['palette']);
  if (dialog.open || !state.user) return;
  items = [];
  found = [];
  selected = 0;
  dialogContent.innerHTML = `<div class="palette">
    <h2 id="dialog-title" class="palette-title">${e(t('移動・検索'))}</h2>
    <div class="palette-input">${icon('search')}<input id="palette-q" type="text" role="combobox" aria-expanded="true"
      aria-controls="palette-list" aria-autocomplete="list" aria-describedby="palette-keys" autocomplete="off" spellcheck="false"
      aria-label="${e(t('移動・検索'))}" placeholder="${e(t('番号・画面・申請・記事・操作'))}"></div>
    <ul id="palette-list" role="listbox" aria-label="${e(t('候補'))}"></ul>
    <p id="palette-status" class="palette-status" role="status"></p>
    <p id="palette-keys" class="palette-keys"><span><kbd>↑</kbd><kbd>↓</kbd> ${e(t('選択'))}</span><span><kbd>Enter</kbd> ${e(t('開く'))}</span><span><kbd>Esc</kbd> ${e(t('閉じる'))}</span>
      <span><kbd>J</kbd><kbd>K</kbd> ${e(t('一覧の前後'))}</span><span><kbd>/</kbd> ${e(t('一覧を検索'))}</span></p>
  </div>`;
  dialog.classList.add('palette-dialog');
  const input = dialogContent.querySelector('#palette-q');
  const list = dialogContent.querySelector('#palette-list');
  input.addEventListener('keydown', keydown);
  input.addEventListener('input', () => {
    // Earlier records stay until the new ones arrive, so the list does not
    // flicker on every keystroke.
    selected = 0;
    if (!input.value.trim()) found = [];
    render();
    clearTimeout(timer);
    timer = setTimeout(() => void search(input.value.trim()), 150);
  });
  list.addEventListener('click', (event) => {
    const option = event.target.closest('[data-index]');
    if (option) choose(Number(option.dataset.index));
  });
  render();
  dialog.showModal();
  input.focus();
}
