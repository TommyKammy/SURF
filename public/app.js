import {
  accountName, allowsNavigation, api, applyLanguage, applyStaticText, channel, closeDetail, confirmDetailFallback, dom, loadAccounts,
  loadAuditorStatus, refreshChrome, rememberLocation, reset, setRenderer,
  setUnauthorizedHandler, showError, stableLocation, state,
} from './core.js';
import { escape as e, icon, loadLanguage, loadTranslations, t } from './ui.js';

const { main, dialog, dialogContent, shell, nav, tabbar } = dom;

// The palette and J/K live in keys.js, loaded on first use.
const keys = (name, arg) => import('./keys.js').then((module) => module[name](arg));

const rail = document.querySelector('#rail');
rail.onclick = () => {
  const collapsed = shell.classList.toggle('collapsed');
  rail.setAttribute('aria-expanded', String(!collapsed));
};

// Keep new children in view even for the last group in a short sidebar.
nav.addEventListener('toggle', ({target}) => {
  if (target.open) target.scrollIntoView({block:'nearest'});
}, true);

// Phone menu: the side navigation as a drawer.
function setMenu(open, focus = true) {
  const button = tabbar.querySelector('[data-action="menu"]');
  shell.classList.toggle('menu-open', open);
  button?.setAttribute('aria-expanded', String(open));
  if (!focus) return;
  const current = nav.querySelector('[aria-current]');
  const group = current?.closest('details:not([open])');
  (open ? group?.querySelector('summary') ?? current ?? nav.querySelector('a') : button)?.focus();
}

const routeModules = {
  home: () => import('./routes/home.js'),
  inbox: () => import('./routes/inbox.js'),
  tickets: () => import('./routes/tickets.js'),
  ticket: () => import('./routes/tickets.js'),
  catalog: () => import('./routes/catalog.js'),
  assets: () => import('./routes/assets.js'),
  asset: () => import('./routes/assets.js'),
  sla: () => import('./routes/sla.js'),
  changes: () => import('./routes/changes.js'),
  requests: () => import('./routes/requests.js'),
  request: () => import('./routes/requests.js'),
  policies: () => import('./routes/policies.js'),
  knowledge: () => import('./routes/knowledge.js'),
  article: () => import('./routes/knowledge.js'),
  edit: () => import('./routes/knowledge.js'),
  reports: () => import('./routes/reports.js'),
  workflows: () => import('./routes/workflows.js'),
  automation: () => import('./routes/automation.js'),
  assist: () => import('./routes/assist-hub.js'),
  fulfillment: () => import('./routes/fulfillment.js'),
  licenses: () => import('./routes/licenses.js'),
  outages: () => import('./routes/outages.js'),
  templates: () => import('./routes/templates.js'),
  schedules: () => import('./routes/schedules.js'),
  absences: () => import('./routes/absences.js'),
  audit: () => import('./routes/audit.js'),
  governance: () => import('./routes/governance.js'),
  integrations: () => import('./routes/integrations.js'),
  users: () => import('./routes/directory.js'),
  groups: () => import('./routes/directory.js'),
  departments: () => import('./routes/directory.js'),
  settings: () => import('./routes/settings.js'),
};
const adminPages = new Set(['workflows', 'fulfillment', 'users', 'groups', 'departments', 'integrations', 'edit']);

const routeDictionaries = {
  inbox: ['tickets'], tickets: ['tickets'], ticket: ['tickets'],
  requests: ['tickets'], request: ['tickets'],
  policies: ['policies'], knowledge: ['knowledge'], article: ['knowledge'], edit: ['knowledge'],
  users: ['directory'], groups: ['directory'], departments: ['directory'],
  workflows: ['workflows'],
  assets: ['operations'], asset: ['operations'], sla: ['operations'], changes: ['operations'],
  reports: ['operations'], assist: ['operations'], audit: ['operations'], governance: ['operations'], integrations: ['operations'],
  settings: ['settings'],
};

async function loadRouteTranslations(page) {
  if (page === 'home') return;
  await loadTranslations(routeDictionaries[page] ?? []);
}

let activeModule = null;

// Intake dialog forms (openable anywhere) go to their owning route module.
const dialogFormModules = {
  'create-ticket': routeModules.tickets,
  'save-article': routeModules.knowledge,
};

function dialogFormLoader(form) {
  if (!dialog.open || !form || !dialog.contains(form)) return null;
  return dialogFormModules[form.id] ?? null;
}

function disposeActiveModule() {
  const module = activeModule;
  activeModule = null;
  try { module?.dispose?.(); } catch (error) { console.error(error); }
}

let ssoLogin = false;

function accountChoices() {
  const sso = ssoLogin ? `<div class="form-actions"><a class="button primary" href="/api/v1/auth/sso/start">${e(t('SSO でサインイン'))}</a></div>` : '';
  if (!state.accounts.length) {
    if (ssoLogin) return sso;
    return `<p class="form-error" role="alert">${e(state.accountsError?.message ?? t('アカウントを取得できませんでした。'))}</p>
      <div class="form-actions"><button class="button secondary" type="button" data-action="retry">${e(t('再試行'))}</button></div>`;
  }
  return `<div class="persona-list">${state.accounts.map((item) => `<button class="persona" type="button" data-action="login" data-id="${e(item.id)}">
    <span class="avatar">${e(accountName(item).slice(0,1))}</span><span><strong>${e(accountName(item))}</strong><small>${e(item.description ?? item.department ?? '')}</small></span>${icon('arrow')}
  </button>`).join('')}</div><p class="form-error" role="alert" hidden></p>`;
}

async function loadLoginAccounts(signal) {
  try {
    await loadAccounts(signal);
    ssoLogin = false;
  } catch (error) {
    if (signal.aborted) return;
    state.accounts = [];
    state.accountsError = error;
    if (error.status === 404) {
      try {
        const status = await api('auth/sso/status', { signal });
        ssoLogin = status?.enabled === true;
      } catch { /* keep the local error */ }
    }
  }
}

let accountsLoad = null;

function ensureAccounts(signal = state.signal) {
  if (state.accounts.length) return Promise.resolve(state.accounts);
  accountsLoad ??= loadLoginAccounts(signal).finally(() => { accountsLoad = null; });
  return accountsLoad.then(() => state.accounts);
}

function loginHtml() {
  return `<section class="login-hero"><div class="hero-tag">${e(t('ローカルデモ'))}</div>
    <h1>${e(t('IT サポートへようこそ'))}</h1><p>${e(t('チケット受付とナレッジを、ひとつのワークスペースで。'))}</p></section>
    <section class="card padded login-card"><h2>${e(t('アカウントを選択'))}</h2><p class="muted">${e(t('役割ごとのアクセス範囲を確認できます。'))}</p>${accountChoices()}</section>`;
}

async function loadSession() {
  disposeActiveModule();
  reset();
  state.user = null;
  state.auditor = null;
  state.auditorLoaded = false;
  refreshChrome('');
  state.loadingSession = true;
  const signal = state.signal;
  try {
    let session = await api('me', { signal });
    if (signal.aborted) return;
    const syncCookie = session.user?.auth_method === 'oidc' && session.user.company ? `surf_sso_sync_${session.user.company}` : '';
    if (syncCookie && document.cookie.split('; ').includes(`${syncCookie}=1`)) {
      document.cookie = `${syncCookie}=; Path=/; Max-Age=0; SameSite=Strict`;
      channel.postMessage('session-changed');
      session = await api('me', { signal });
      if (signal.aborted) return;
    }
    state.user = session.user;
    // Session boundary: load before render() replaces state.signal (reset()
    // would abort a deferred load and could hide auditor links).
    await Promise.all([loadLoginAccounts(signal), loadAuditorStatus(signal)]);
    if (signal.aborted) return;
    await applyLanguage();
  } catch (error) {
    if (signal.aborted) return;
    if (error.status !== 401) {
      main.innerHTML = `<div class="card padded"><p role="alert">${e(error.message)}</p><button class="button secondary" data-action="retry">${e(t('再試行'))}</button></div>`;
      main.removeAttribute('aria-busy');
      return;
    }
    await loadLoginAccounts(signal);
    await loadLanguage('ja');
    applyStaticText();
  } finally {
    if (!signal.aborted) state.loadingSession = false;
  }
  await render();
}

function notFoundHtml() {
  return `<div class="card padded"><h1>${e(t('ページを表示できません'))}</h1><a href="#home">${e(t('ホームに戻る'))}</a></div>`;
}

async function render(focus = false) {
  if (state.loadingSession) return;
  disposeActiveModule();
  reset();
  const signal = state.signal;
  const restricted = state.user?.approval_only;
  if (restricted && !/^#(?:requests\?mode=approval(?:&|$)|request\/)/.test(location.hash)) {
    history.replaceState(null, '', '#requests?mode=approval');
  }
  const raw = location.hash.slice(1) || 'home';
  const [route, query] = raw.split('?');
  const [page, pathId] = route.split('/');
  state.page = page;
  state.pathId = pathId ?? '';
  state.params = new URLSearchParams(query ?? '');
  refreshChrome(page);
  main.setAttribute('aria-busy', 'true');
  let html = '';
  try {
    if (!state.user) {
      activeModule = null;
      html = loginHtml();
    } else if (adminPages.has(page) && state.user.role !== 'admin') {
      activeModule = null;
      html = notFoundHtml();
    } else {
      const load = routeModules[page];
      if (!load) {
        activeModule = null;
        html = notFoundHtml();
      } else {
        if (page !== 'home') await import('./detail-panel.js').catch(() => {});
        await loadRouteTranslations(page);
        if (signal.aborted || state.loadingSession) return;
        const module = await load();
        if (signal.aborted || state.loadingSession) return;
        activeModule = module;
        html = await activeModule.render();
        if (signal.aborted || state.loadingSession) return;
        if (html === null) html = notFoundHtml();
      }
    }
    if (signal.aborted || state.loadingSession) return;
    if (typeof html === 'string') main.innerHTML = html;
    if (activeModule?.mount && !signal.aborted && !state.loadingSession) await activeModule.mount();
    if (signal.aborted || state.loadingSession) return;
    if (focus && !shell.classList.contains('reading')) main.focus({ preventScroll:true });
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 401) return loadSession();
    const title = error.status === 403 ? t('権限がありません。') : error.status === 404 ? t('対象を表示できません。') : t('ページを表示できません');
    main.innerHTML = `<div class="card padded"><h1>${e(title)}</h1><p role="alert">${e(error.message)}</p><a href="#home">${e(t('ホームに戻る'))}</a></div>`;
  } finally {
    if (!signal.aborted) {
      main.removeAttribute('aria-busy');
      rememberLocation();
    }
  }
}

async function openAccountMenu() {
  if (!state.user) return;
  const [{ showAccountMenu }] = await Promise.all([import('./account-menu.js'), ensureAccounts(state.signal)]);
  if (!state.user || state.signal.aborted) return;
  showAccountMenu(accountChoices());
}

async function authenticate(id) {
  if (state.loadingSession) return;
  state.loadingSession = true;
  const container = dialog.open ? dialogContent : main;
  container.querySelectorAll('button').forEach((button) => { button.disabled = true; });
  try {
    await api(id ? 'local/login' : (state.user?.auth_method === 'oidc' ? 'auth/sso/logout' : 'local/logout'), { method:'POST', payload: id ? { persona:id } : {} });
    history.replaceState(null, '', id && ['manager','service-owner','alternate-manager'].includes(id) ? '#requests?mode=approval' : '#home');
    rememberLocation();
    channel.postMessage('session-changed');
    state.loadingSession = false;
    await loadSession();
  } catch (error) {
    if (!state.signal.aborted) showError(container,error);
    container.querySelectorAll('button').forEach((button) => { button.disabled = false; });
    state.loadingSession = false;
  }
}

async function detailCanLeave() {
  try {
    return await (await import('./detail-panel.js')).canLeave();
  } catch {
    return confirmDetailFallback();
  }
}

export async function closeActiveDetail(restoreFocus = true) {
  if (shell.classList.contains('reading') && !(await detailCanLeave())) return false;
  activeModule?.cancelDetail?.();
  closeDetail(restoreFocus);
  if (matchMedia('(max-width: 720px)').matches) activeModule?.restoreDetailScroll?.();
  return true;
}

document.addEventListener('click', async (event) => {
  if (event.target.closest('.skip')) {
    event.preventDefault();
    main.focus();
    return;
  }
  if (shell.classList.contains('menu-open') && (event.target.closest('#nav a') ||
    !event.target.closest('#sidebar, [data-action="menu"]'))) setMenu(false, false);
  const closeLink = event.target.closest('[data-close-dialog]');
  if (closeLink) dialog.close();
  const opener = event.target.closest('[data-open]');
  if (opener) {
    event.preventDefault();
    const href = opener.getAttribute('href');
    let path = state.page;
    let params = new URLSearchParams(state.params);
    if (href?.startsWith('#')) {
      const [route, query] = href.slice(1).split('?');
      path = route;
      params = route === state.page ? new URLSearchParams(state.params) : new URLSearchParams(query ?? '');
    }
    params.set('id', opener.dataset.open);
    const hash = '#' + path + (params.size ? '?' + params : '');
    // Rows open into the detail pane; the mounted list keeps its data,
    // filters and scroll position.
    if (path === state.page && activeModule?.openDetail) {
      if (shell.classList.contains('reading') && !(await detailCanLeave())) return;
      state.params = params;
      if (location.hash !== hash) {
        history.pushState(null, '', hash);
        rememberLocation();
      }
      await activeModule.openDetail(opener.dataset.open);
      return;
    }
    if (location.hash === hash) {
      if (shell.classList.contains('reading') && !(await detailCanLeave())) return;
      await render(true);
    } else location.hash = hash;
    return;
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'accounts') return openAccountMenu();
  if (action === 'login' || action === 'logout') return authenticate(id);
  if (action === 'retry') return loadSession();
  if (action === 'close') return dialog.close();
  if (action === 'close-detail') return closeActiveDetail(true);
  if (action === 'menu') return setMenu(!shell.classList.contains('menu-open'));
  if (action === 'palette' && !state.user?.approval_only) return keys('palette');
  if (action === 'incident-proposals' && state.user?.incident_proposals) {
    const {openProposalDesk} = await import('./routes/incident-proposals.js');
    if (button.isConnected) openProposalDesk();
    return;
  }
  if (action === 'new-ticket') {
    await loadTranslations(['tickets']);
    if (!button.isConnected) return;
    const { openTicketDialog } = await import('./routes/tickets.js');
    if (!button.isConnected) return;
    return openTicketDialog();
  }
  if (action === 'new-article') {
    await loadTranslations(['knowledge']);
    if (!button.isConnected) return;
    const { openArticleDialog } = await import('./routes/knowledge.js');
    if (!button.isConnected) return;
    return openArticleDialog();
  }
  await activeModule?.action?.(action, button);
});

document.addEventListener('submit', async (event) => {
  const form = event.target;
  const formData = new FormData(form, event.submitter);
  const values = Object.fromEntries(formData);
  event.preventDefault();
  if (form.id === 'filters') {
    const params = new URLSearchParams();
    for (const [key, value] of formData) if (value) params.set(key, String(value));
    if (state.page === 'knowledge' && state.params.get('mode') === 'edit') params.set('mode','edit');
    location.hash = '#' + state.page + (params.size ? '?' + params : '');
    return;
  }
  const load = dialogFormLoader(form);
  if (load) {
    try {
      const module = await load();
      if (form.isConnected) module?.submitForm?.(form, values, formData);
    } catch (error) {
      console.error(error);
    }
    return;
  }
  activeModule?.submitForm?.(form, values, formData);
});

document.addEventListener('input', (event) => {
  const form = event.target.form;
  const load = dialogFormLoader(form);
  if (load) {
    void load().then((module) => {
      if (form.isConnected) module?.input?.(event);
    }).catch((error) => console.error(error));
    return;
  }
  activeModule?.input?.(event);
});

document.addEventListener('change', (event) => {
  const form = event.target.form;
  const load = dialogFormLoader(form);
  if (load) {
    void load().then((module) => {
      if (form.isConnected) module?.change?.(event);
    }).catch((error) => console.error(error));
    return;
  }
  activeModule?.change?.(event);
});

function pageSearchInput() {
  return main.querySelector('input[type="search"]') ?? main.querySelector('.filters input');
}

document.addEventListener('keydown', (event) => {
  // ⌘/Ctrl+Enter sends a composer that opts in, wherever it is shown.
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing
    && event.target instanceof HTMLTextAreaElement && event.target.hasAttribute('data-submit-shortcut')) {
    event.preventDefault();
    event.target.form?.requestSubmit();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key === 'k' && !dialog.open && state.user) {
    event.preventDefault();
    if (!state.user?.approval_only) return keys('palette');
    return;
  }
  if (dialog.open) return;
  if (!['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) {
    if (event.key === '/') {
      event.preventDefault();
      if (shell.classList.contains('reading')) {
        void closeActiveDetail(false).then((closed) => { if (closed) pageSearchInput()?.focus(); });
      } else pageSearchInput()?.focus();
    } else if ((event.key === 'j' || event.key === 'k') && !event.metaKey && !event.ctrlKey && !event.altKey) {
      keys('step', event.key === 'j');
    }
  }
  if (event.key === 'Escape' && shell.classList.contains('menu-open')) {
    event.preventDefault();
    setMenu(false);
    return;
  }
  if (event.key === 'Escape' && nav.contains(event.target)) return main.focus();
  if (event.key === 'Escape' && shell.classList.contains('reading')
    && !event.isComposing && !document.querySelector(':popover-open')) {
    event.preventDefault();
    void closeActiveDetail(true);
  }
}, true);

dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
});
dialog.addEventListener('close', () => {
  if (!dialog.open) dialogContent.replaceChildren();
});
window.addEventListener('hashchange', async () => {
  const target = location.hash || '#home';
  if (!(await allowsNavigation(target))) {
    const stable = stableLocation();
    if ((location.hash || '#home') !== stable) history.replaceState(null, '', stable);
    return;
  }
  await render(true);
});
window.addEventListener('pageshow', (event) => { if (event.persisted) void loadSession(); });
channel.addEventListener('message', () => void loadSession());

setRenderer(render);
setUnauthorizedHandler(loadSession);
applyStaticText();
void loadSession();
