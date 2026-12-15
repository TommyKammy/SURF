// Shared same-origin Ingot sprite. Keep SVG paths out of both home bundles.
export function icon(name) {
  return `<svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><use href="/icons.svg#${escape(name)}"/></svg>`;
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
// Japanese strings are the keys. The English core dictionary covers the shell,
// login, home and account menu; screen dictionaries load only for English
// sessions that need them. Japanese sessions never import English modules.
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
