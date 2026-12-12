const paths = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-7h6v7"/>',
  tickets: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4m8-4v4M8 11h8m-8 4h5"/>',
  book: '<path d="M12 5v15m0-15C9 3 6 3 3 4v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Z"/>',
  chart: '<path d="M4 4v16h16M8 15v-3m4 3V8m4 7v-5"/>',
  shield: '<path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6Z"/><path d="m9 12 2 2 4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
  inbox: '<path d="M3 13 6 5h12l3 8v6H3Z"/><path d="M3 13h5l2 2h4l2-2h5"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  check: '<circle cx="12" cy="12" r="8"/><path d="m8 12 2.5 2.5L16 9"/>',
  lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  user: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M2.5 20v-1.5A4.5 4.5 0 0 1 7 14h4a4.5 4.5 0 0 1 4.5 4.5V20"/><path d="M16 5.5a3 3 0 0 1 0 5.8M17.5 14.5A4.5 4.5 0 0 1 22 19v1"/>',
  group: '<path d="M4 20v-2a4 4 0 0 1 4-4h4l3 6"/><circle cx="8" cy="8" r="3"/><path d="M14 6h6m-6 4h6m-3 4h3"/>',
  building: '<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M2 21h20M16 9h3a2 2 0 0 1 2 2v10M8 7h4M8 11h4M8 15h4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  alert: '<path d="M12 4 3 20h18ZM12 10v4m0 3v1"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3M14 9l2 2"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  swap: '<path d="M4 8h14l-3-3M20 16H6l3 3"/>',
  bolt: '<path d="M13 3 5 14h6l-1 7 8-11h-6Z"/>',
  reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
  filter: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
};

export function icon(name) {
  return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${paths[name] ?? ''}</svg>`;
}

export const escape = (data) => String(data ?? '').replace(/[&<>"']/g,
  (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[char]);

export const kinds = { incident:'障害・問い合わせ', request:'サービス依頼' };
export const statuses = { open:'未対応', pending:'保留', resolved:'解決済み', closed:'クローズ' };
export const categories = { account:'アカウント', device:'デバイス', network:'ネットワーク', software:'ソフトウェア', other:'その他' };
export const roles = { requester:'依頼者', agent:'エージェント', admin:'管理者' };
export const visibility = { company:'全社', department:'部署限定', staff:'担当者限定' };
export const levels = { 1:'低', 2:'中', 3:'高' };
export const transitions = { open:['open','pending','resolved'], pending:['pending','open','resolved'], resolved:['resolved','open','closed'], closed:['closed'] };
export function options(entries, selected, placeholder) {
  return (placeholder ? `<option value="">${escape(placeholder)}</option>` : '') +
    Object.entries(entries).map(([key, name]) => `<option value="${escape(key)}" ${String(selected) === key ? 'selected' : ''}>${escape(t(name))}</option>`).join('');
}

export function time(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '—';
  const formatted = new Intl.DateTimeFormat(locale(), { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', timeZone:'Asia/Tokyo' }).format(date);
  return `<time datetime="${escape(iso)}">${escape(formatted)}</time>`;
}

export function badge(status) {
  return `<span class="badge ${escape(status)}"><i></i>${escape(t(statuses[status]))}</span>`;
}

export function number(value,kind) {
  return (kind === 'request' ? 'REQ-' : 'INC-') + String(value).padStart(4, '0');
}

export function markdown(source) {
  const output = [];
  let list = '';
  let fence = false;
  let code = [];
  const closeList = () => {
    if (list) output.push(`</${list}>`);
    list = '';
  };
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith('```')) {
      closeList();
      if (fence) {
        output.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
        code = [];
      }
      fence = !fence;
      continue;
    }
    if (fence) { code.push(line); continue; }
    const item = /^(?:([-*])|(\d+\.))\s+(.+)$/.exec(line);
    if (item) {
      const type = item[1] ? 'ul' : 'ol';
      if (list !== type) {
        closeList();
        list = type;
        output.push(`<${list}>`);
      }
      output.push(`<li>${inline(item[3])}</li>`);
      continue;
    }
    closeList();
    const heading = /^(#{1,5})\s+(.+)$/.exec(line);
    if (heading) {
      const level = heading[1].length + 1;
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (line.trim()) {
      output.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  if (fence) output.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
  return output.join('');
}

function inline(content) {
  return content.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, index) => {
    if (index % 2 === 0) return escape(part);
    if (part.startsWith('`')) return `<code>${escape(part.slice(1, -1))}</code>`;
    return `<strong>${escape(part.slice(2, -2))}</strong>`;
  }).join('');
}

// ---- Interface language ----
// Japanese source strings are the dictionary keys. The English core dictionary
// covers the shell, login, home and account menu. Business dictionaries are
// split by screen and imported only when an English session needs them, so
// neither anonymous/Japanese visits nor an English cold home download the whole
// glossary. Japanese sessions never import an English module.
const translations = Object.create(null);
const loadedParts = new Set();
const partLoads = new Map();
let language = 'ja';
let desiredLanguage = 'ja';
let coreLoad = null;

function normalizeLanguage(value) {
  return value === 'en' ? 'en' : 'ja';
}

export function setLanguage(value) {
  language = normalizeLanguage(value);
  desiredLanguage = language;
  document.documentElement.lang = language;
  return language;
}

async function loadCoreDictionary() {
  if (!coreLoad) {
    coreLoad = import('./locales/en.js').then((module) => {
      Object.assign(translations, module.default);
    }).catch((error) => {
      coreLoad = null;
      throw error;
    });
  }
  return coreLoad;
}

async function loadPart(name) {
  if (loadedParts.has(name)) return;
  let pending = partLoads.get(name);
  if (!pending) {
    pending = import('./locales/en-' + name + '.js').then((module) => {
      Object.assign(translations, module.default);
      loadedParts.add(name);
    }).finally(() => { partLoads.delete(name); });
    partLoads.set(name, pending);
  }
  await pending;
}

export async function loadLanguage(value) {
  const next = normalizeLanguage(value);
  desiredLanguage = next;
  if (next === 'ja') return setLanguage('ja');
  await loadCoreDictionary();
  // A slower English import must not overwrite a newer Japanese selection.
  if (desiredLanguage !== 'en') return language;
  return setLanguage('en');
}

// One dictionary part without the shared vocabulary (staff home budget).
export async function loadTranslationPart(name) {
  if (desiredLanguage !== 'en' || !/^[a-z]+$/.test(name)) return language;
  await loadCoreDictionary();
  await loadPart(name);
  if (desiredLanguage !== 'en') return language;
  return setLanguage('en');
}

export async function loadTranslations(names = []) {
  if (desiredLanguage !== 'en') return language;
  await loadCoreDictionary();
  const wanted = [...new Set(names)].filter((name) => /^[a-z]+$/.test(name));
  await loadPart('common');
  if (wanted.length) await Promise.all(wanted.map(loadPart));
  if (desiredLanguage !== 'en') return language;
  return setLanguage('en');
}

export function getLanguage() {
  return language;
}

export function isEnglish() {
  return language === 'en';
}

export function t(value) {
  if (value === undefined || value === null) return '';
  const text = String(value);
  if (language !== 'en') return text;
  return translations[text] ?? text;
}

export function locale() {
  return language === 'en' ? 'en-US' : 'ja-JP';
}

export function languageKey(userId) {
  return 'surf.language.' + userId;
}

export function storedLanguage(userId) {
  if (!userId) return 'ja';
  try {
    return localStorage.getItem(languageKey(userId)) === 'en' ? 'en' : 'ja';
  } catch {
    return 'ja';
  }
}

export async function saveLanguage(userId, value) {
  const next = value === 'en' ? 'en' : 'ja';
  try { localStorage.setItem(languageKey(userId), next); } catch { /* tab-only */ }
  await loadLanguage(next);
  return next;
}
