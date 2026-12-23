import { escape as e, getLanguage, icon, loadLanguage, roles, storedLanguage, t } from './ui.js';

export const dom = {
  main: document.querySelector('#main'),
  nav: document.querySelector('#nav'),
  account: document.querySelector('#account'),
  dialog: document.querySelector('#dialog'),
  dialogContent: document.querySelector('#dialog-content'),
  toast: document.querySelector('#toast'),
  shell: document.querySelector('#shell'),
  detailPane: document.querySelector('#item-detail'),
  crumb: document.querySelector('#crumb'),
  themeToggle: document.querySelector('#theme-toggle'),
  tabbar: document.querySelector('#tabbar'),
};
const { main, nav, account, dialog, dialogContent, toast, shell, detailPane, crumb, themeToggle, tabbar } = dom;

export const state = {
  user: null,
  current: null,
  page: 'home',
  params: new URLSearchParams(),
  pathId: '',
  loadingSession: false,
  accounts: [],
  accountsError: null,
  auditor: null,
  auditorLoaded: false,
  detailRecordId: null,
  lifecycle: new AbortController(),
  get signal() { return this.lifecycle.signal; },
};

export const channel = new BroadcastChannel('surf-local-session');

// A route can guard unsaved input on hash changes; returning false cancels
// the navigation and app.js restores the last committed hash.
let navigationGuard = null;
let rememberedLocation = globalThis.location?.hash || '#home';

export function setNavigationGuard(guard) {
  navigationGuard = guard;
  return () => {
    if (navigationGuard === guard) navigationGuard = null;
  };
}

export function rememberLocation() {
  rememberedLocation = globalThis.location?.hash || '#home';
}

export function stableLocation() {
  return rememberedLocation;
}

export async function allowsNavigation(target) {
  if (!navigationGuard) return true;
  try {
    return (await navigationGuard(target)) !== false;
  } catch (error) {
    console.error(error);
    return false;
  }
}

let renderer = async () => {};
let unauthorized = async () => {};
export function setRenderer(fn) { renderer = fn; }
export function setUnauthorizedHandler(fn) { unauthorized = fn; }

const themeKey = 'surf.theme';
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
let themePreference = 'system';
try {
  const savedTheme = localStorage.getItem(themeKey);
  if (savedTheme === 'dark' || savedTheme === 'light') themePreference = savedTheme;
} catch { /* tab-only */ }

function resolvedTheme() {
  return themePreference === 'system' ? (systemTheme.matches ? 'dark' : 'light') : themePreference;
}

function applyTheme() {
  document.documentElement.dataset.theme = resolvedTheme();
  document.documentElement.style.colorScheme = resolvedTheme();
  updateThemeLabel();
}

function toggleTheme() {
  themePreference = resolvedTheme() === 'dark' ? 'light' : 'dark';
  applyTheme();
  try { localStorage.setItem(themeKey, themePreference); } catch { /* tab-only */ }
}

applyTheme();
systemTheme.addEventListener('change', () => { if (themePreference === 'system') applyTheme(); });
themeToggle.addEventListener('click', toggleTheme);

export async function api(path, { method = 'GET', payload, signal = state.signal, operation } = {}) {
  const headers = {};
  if (payload !== undefined) headers['content-type'] = 'application/json';
  if (operation) headers['idempotency-key'] = operation;
  const response = await fetch('/api/v1/' + path, {
    method, headers, signal, cache: 'no-store', credentials: 'same-origin',
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) {
    const error = new Error(data?.message ?? t('処理を完了できませんでした。'));
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

export function reset() {
  state.lifecycle.abort();
  state.lifecycle = new AbortController();
  state.current = null;
  if (dialog.open) dialog.close();
  dialogContent.replaceChildren();
  toast.textContent = '';
  hideDetail(true);
  main.replaceChildren();
}

export function notify(message) {
  toast.textContent = message;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => { toast.textContent = ''; }, 3500);
}

export function accountName(item) {
  return item.name ?? item.title ?? item.id;
}

export function normalizeAccount(item) {
  return {
    id: item.id,
    name: accountName(item),
    description: item.description ?? item.role_description ?? [item.department, t(roles[item.role] ?? item.role)].filter(Boolean).join(' · '),
    role: item.role ?? 'requester',
    department: item.department ?? '',
  };
}

export async function loadAccounts(signal = state.signal) {
  const data = await api('local/accounts', { signal });
  const list = data.accounts ?? data.users ?? data.people;
  if (!Array.isArray(list)) throw new Error(t('アカウントを取得できませんでした。'));
  state.accounts = list.map(normalizeAccount);
  state.accountsError = null;
  return state.accounts;
}

export async function loadAuditorStatus(signal = state.signal) {
  try {
    const data = await api('governance/status', { signal });
    state.auditor = data?.auditor ?? null;
    state.auditorLoaded = true;
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError' || error.status === 401) throw error;
    state.auditor = null;
    state.auditorLoaded = false;
  }
  return state.auditor;
}

export function sessionExpired() {
  return unauthorized();
}

export async function applyLanguage() {
  if (!state.user) return;
  const server = state.user.language === 'en' || state.user.language === 'ja' ? state.user.language : null;
  const value = server ?? storedLanguage(state.user.id);
  await loadLanguage(value);
  try { localStorage.setItem('surf.language.' + state.user.id, value); } catch { /* tab-only */ }
  applyStaticText();
  updateThemeLabel();
}

export function applyStaticText() {
  document.querySelectorAll('[data-ui]').forEach((element) => { element.textContent = t(element.dataset.ui); });
  document.querySelectorAll('[data-ui-placeholder]').forEach((element) => { element.placeholder = t(element.dataset.uiPlaceholder); });
  document.querySelectorAll('[data-ui-title]').forEach((element) => { element.title = t(element.dataset.uiTitle); });
}

export function updateThemeLabel() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const label = t(dark ? 'ライトモードに切り替える' : 'ダークモードに切り替える');
  themeToggle.setAttribute('aria-label', label);
  themeToggle.title = label;
}

const sectionOf = { ticket:'tickets', policies:'knowledge', article:'knowledge', edit:'knowledge', request:'requests', asset:'assets' };
export const pageTitle = {
  home:'ホーム', inbox:'受信箱', tickets:'チケット', ticket:'チケット詳細', catalog:'サービスカタログ', requests:'申請・承認',
  request:'申請詳細', knowledge:'ナレッジ', policies:'ナレッジ', article:'記事', edit:'記事を編集', reports:'運用・レポート',
  assets:'資産・CMDB', asset:'資産詳細', licenses:'SaaS ライセンス', outages:'障害のお知らせ', sla:'SLA・ルーティング', changes:'変更管理',
  workflows:'ワークフロー設定', automation:'自動化ルール', assist:'AI 運用', fulfillment:'承認後の作業', templates:'定型返信', schedules:'定期起票', absences:'不在・当番', audit:'監査ログ', governance:'監査・権限棚卸し', integrations:'ローカル連携',
  users:'ユーザー管理', groups:'グループ管理', departments:'部署管理', settings:'アカウント設定',
};

export function refreshChrome(page) {
  const section = sectionOf[page] ?? page;
  const role = state.user?.role;
  const requester = role === 'requester';
  const restricted = state.user?.approval_only;
  shell.classList.toggle('no-unlink', Boolean(state.user?.company && role !== 'admin'));
  const auditor = state.auditor?.granted;
  const admin = role === 'admin' && !auditor;
  const link = ([id, glyph, label = pageTitle[id]]) => `<a href="#${id}" title="${e(t(label))}" ${section === id ? 'aria-current="page"' : ''}>${icon(glyph)}<span>${e(t(label))}</span></a>`;
  const primary = restricted ? [['requests','check','承認待ち']] : requester
    ? [['home','home'],['catalog','grid','サービスを申請'],['knowledge','book']]
    : [['home','home'],['inbox','inbox'],['tickets','tickets'],['requests','check'],['knowledge','book'],['reports','chart','レポート']];

  // Filter before grouping so a single destination never needs a submenu.
  function group(label, glyph, ...items) {
    const links = items.filter(Boolean);
    const children = links.map(link).join('');
    if (links.length < 2) return children;
    const active = links.some(([id]) => section === id);
    return `<details name="sidebar" ${active ? 'open' : ''}><summary title="${e(t(label))}">${icon(glyph)}<span>${e(t(label))}</span>${icon('chevron')}</summary>${children}</details>`;
  }
  const operations = requester || restricted ? '' :
    group('チケット運用','filter',['templates','reply'],['schedules','repeat'],['absences','user'],['sla','clock']) +
    group('サービス管理','grid',['catalog','book'],admin && ['workflows','tickets'],admin && ['fulfillment','check']) +
    group('資産・ライセンス','box',['assets','grid'],['licenses','key']) +
    group('変更・障害','swap',['changes','repeat'],['outages','alert']);
  const assistNav = state.auditor?.granted === false && (admin || role === 'agent') ? `<span class="nav-assist">${link(['assist','bolt'])}</span>` : '';
  const administration = restricted ? '' : (admin ?
    group('自動化・連携','bolt',['automation','filter'],!state.user?.company && ['integrations','group']) +
    assistNav +
    group('ユーザー・組織','users',['users','user'],['groups','group'],['departments','building']) :
    assistNav) +
    group('監査・権限','shield',(admin || auditor) && ['audit','tickets'],(!requester || auditor) && ['governance','lock','権限棚卸し']);
  nav.innerHTML = role ? [primary.map(link).join(''),operations,administration].filter(Boolean).join('<hr>') : '';
  nav.querySelector(':scope > a[aria-current]')?.scrollIntoView({block:'nearest'});
  tabbar.innerHTML = role ? primary.slice(0,4).map(link).join('') +
    `<button type="button" data-action="menu" aria-controls="sidebar" aria-expanded="false">${icon('menu')}<span>${e(t('メニュー'))}</span></button>` : '';
  tabbar.hidden = !state.user;
  tabbar.setAttribute('aria-label', t('主要メニュー'));
  const roleLabel = restricted ? t('承認待ち') : t(roles[role] ?? role ?? '');
  account.innerHTML = state.user ? `<span class="avatar" aria-hidden="true">${e(Array.from(state.user.name)[0])}</span><span><strong>${e(state.user.name)}</strong><small>${e([state.user.company,roleLabel].filter(Boolean).join(' · '))}</small></span>` : '';
  account.hidden = !state.user;
  account.title = state.user?.name ?? '';
  shell.querySelector('.mailbox').hidden = !role || requester || Boolean(restricted);
  const jump = shell.querySelector('[data-action="palette"]');
  if (jump) jump.hidden = Boolean(restricted);
  themeToggle.hidden = false;
  crumb.textContent = t((role && pageTitle[page]) || 'IT サポート');
  document.title = 'SURF | ' + crumb.textContent;
  applyStaticText();
}

export function hideDetail(clear = true) {
  detailPane.hidden = true;
  shell.classList.remove('reading');
  if (clear) detailPane.replaceChildren();
  state.detailRecordId = null;
}

// `id` identifies the open record; `ref` is the label people use for it (INC-0006).
// Pass ref: '' to hide an internal id such as a UUID.
export function showDetail({ label, id, ref, title, status = '', body }) {
  const shown = ref === undefined ? id : ref;
  detailPane.innerHTML = `<header class="detail-bar"><span><b>${e(t(label))}</b></span>
    <button class="back" type="button" data-action="close-detail" title="${e(t('詳細を閉じる'))} (Esc)"><span aria-hidden="true">×</span><span class="back-label">${e(t('戻る'))}</span></button></header>
    <div class="detail-body">${shown ? `<small class="mono">${e(shown)}</small>` : ''}<h2 tabindex="-1">${e(title)}</h2>${status}${body}</div>`;
  detailPane.hidden = false;
  shell.classList.add('reading');
  state.detailRecordId = id ?? null;
  detailPane.scrollTop = 0;
  detailPane.querySelector('h2')?.focus({ preventScroll: true });
}

export function showDetailError({ label, id, ref, title, error }) {
  const kind = error.status === 403 ? t('権限がありません。') : error.status === 404 ? t('対象を表示できません。') : t('ページを表示できません');
  showDetail({
    label, id, ref, title,
    body: `<div class="card padded"><h3>${e(kind)}</h3><p role="alert">${e(errorMessage(error))}</p></div>`,
  });
}

export function closeDetail(restoreFocus = true) {
  const id = state.detailRecordId;
  const params = new URLSearchParams(state.params);
  params.delete('id');
  const hash = '#' + state.page + (params.size ? '?' + params : '');
  if (location.hash !== hash) {
    history.replaceState(null, '', hash);
    rememberLocation();
  }
  hideDetail();
  document.querySelectorAll('.row.active, [data-row-id].selected').forEach((element) => element.classList.remove('active','selected'));
  if (!restoreFocus) return;
  const rows = Array.from(main.querySelectorAll('[data-row-id]'));
  const row = rows.find((element) => element.dataset.rowId === id);
  const target = row?.querySelector('a, button, [tabindex]') ?? row ?? main.querySelector('input[type="search"]') ?? main;
  target.focus({ preventScroll: true });
}

export function openDialog(title, content) {
  dialogContent.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">${e(title)}</h2>
    <button class="icon-button" type="button" data-action="close" aria-label="${e(t('閉じる'))}">${icon('close')}</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
}

const errorKeys = {
  EMAIL_TAKEN: 'このメールは登録済みです。',
  NAME_TAKEN: 'この名前は登録済みです。',
  LAST_ADMIN: '最後の有効な管理者は降格・無効化できません。',
  HANDOVER_REQUIRED: '引継ぎ先を指定してから無効化してください。',
  HANDOVER_INVALID: '引継ぎ先を確認してください。',
  GROUP_INACTIVE: '無効なグループは指定できません。',
  DEPARTMENT_CYCLE: '下位部署は親に指定できません。',
  CONFLICT: '内容が更新されたか、操作が競合しました。最新の状態を確認してください。',
  FORBIDDEN: 'この操作を実行できません。',
  AUTH_REQUIRED: 'サインインが必要です。',
  NOT_FOUND: '対象を表示できません。',
  REAPPROVAL_REQUIRED: '対象資産が更新されました。計画を編集して再承認してください。',
  PLAN_NOT_READY: '計画の状態・承認・実施予定を確認してください。',
  APPROVAL_REQUIRED: '指定された承認者の判断が必要です。',
  REVIEW_PENDING: '未判断の対象者が残っているため完了できません。',
  REVIEW_EMPTY: '対象者のスナップショットがありません。',
  REVIEW_SUPERVISOR_REQUIRED: '棚卸しは指名された監督者だけが判断できます。',
  SELF_REVIEW_FORBIDDEN: '本人による判断・レビューはできません。',
  AUDITOR_READ_ONLY: '監査者は参照のみ実行できます。',
};

export function errorMessage(error) {
  const key = errorKeys[error.code];
  return key ? t(key) : error.message;
}

export function showError(container, error) {
  const message = container.querySelector('.form-error');
  if (message) {
    message.textContent = errorMessage(error);
    message.hidden = false;
  }
}

export function routeHash(page, params) {
  return '#' + page + (params.size ? '?' + params : '');
}

const submissions = new WeakMap();

export async function submit(form, path, method, payload, done, failed) {
  const signal = state.signal;
  const fingerprint = JSON.stringify([method,path,payload]);
  // Keep uncertain submissions across edits until this form succeeds.
  const attempt = submissions.get(form) ?? { keys:new Map() };
  if (attempt.running) return;
  const operation = attempt.keys.get(fingerprint) ?? crypto.randomUUID();
  attempt.keys.set(fingerprint,operation);
  attempt.running = true;
  submissions.set(form,attempt);
  const buttons = form.querySelectorAll('button');
  buttons.forEach((button) => { button.disabled = true; });
  form.setAttribute('aria-busy','true');
  const errorSlot = form.querySelector('.form-error');
  if (errorSlot) errorSlot.hidden = true;
  try {
    const data = await api(path, { method, payload, operation, signal });
    if (!signal.aborted && form.isConnected) await done(data);
    submissions.delete(form);
    return data;
  } catch (error) {
    failed?.(error);
    if (!signal.aborted && error.status === 401) return unauthorized();
    if (!signal.aborted && form.isConnected) showError(form,error);
  } finally {
    attempt.running = false;
    form.removeAttribute('aria-busy');
    buttons.forEach((button) => { button.disabled = false; });
  }
}

export async function update(message) {
  await renderer(true);
  notify(message);
}

export function setHash(value) {
  if (location.hash === value) return renderer(true);
  location.hash = value;
}

export function roleLabel(role) {
  return roles[role] ?? role;
}

export { getLanguage };
