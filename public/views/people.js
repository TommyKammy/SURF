import { escape as e, isEnglish, locale } from '../ui.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RELATIVE_LIMIT = 7 * DAY;

// The avatar tone is derived only from the person's name so the same person
// keeps the same colour across screens, reloads and devices. Six palettes are
// defined in styles.css for light and dark themes.
function toneOf(name) {
  let hash = 2166136261;
  for (const char of name) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 6;
}

export function personAvatar(name) {
  const value = String(name ?? '').trim();
  if (!value) return '';
  const first = Array.from(value)[0];
  const upper = first.toUpperCase();
  const initial = Array.from(upper).length === 1 ? upper : first;
  return `<span class="person-avatar" data-tone="${toneOf(value)}" aria-hidden="true">${e(initial)}</span>`;
}

function parseDate(iso) {
  if (iso === null || iso === undefined || iso === '') return null;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date : null;
}

function nowValue(now) {
  if (now === undefined) return Date.now();
  const value = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : new Date(now).getTime();
  return Number.isFinite(value) ? value : Date.now();
}

function absoluteLabel(date) {
  return new Intl.DateTimeFormat(locale(), {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo',
  }).format(date);
}

function agoParts(iso, now) {
  const date = parseDate(iso);
  if (!date) return { valid: false, relative: false, label: '—', absolute: '—' };
  const absolute = absoluteLabel(date);
  const diff = nowValue(now) - date.getTime();
  if (diff >= RELATIVE_LIMIT) return { valid: true, relative: false, label: absolute, absolute };
  let label;
  if (diff < MINUTE) {
    label = isEnglish() ? 'just now' : 'たった今';
  } else if (diff < HOUR) {
    const minutes = Math.floor(diff / MINUTE);
    label = isEnglish() ? `${minutes} min ago` : `${minutes}分前`;
  } else if (diff < DAY) {
    const hours = Math.floor(diff / HOUR);
    label = isEnglish()
      ? `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
      : `${hours}時間前`;
  } else {
    const days = Math.floor(diff / DAY);
    label = isEnglish()
      ? `${days} ${days === 1 ? 'day' : 'days'} ago`
      : `${days}日前`;
  }
  return { valid: true, relative: true, label, absolute };
}

export function agoLabel(iso, now) {
  return agoParts(iso, now).label;
}

function noteLabel(iso, now) {
  const parts = agoParts(iso, now);
  if (!parts.relative) return '';
  return isEnglish() ? `(${parts.label})` : `（${parts.label}）`;
}

// The list shows the relative text; the exact date/time is in the title. The
// data attribute lets the shared clock update only this text.
export function agoTime(iso, now) {
  const date = parseDate(iso);
  if (!date) return '—';
  const parts = agoParts(iso, now);
  startAgoClock();
  return `<time datetime="${e(String(iso))}" title="${e(parts.absolute)}" data-ago-time="${e(String(iso))}">${e(parts.label)}</time>`;
}

// Beside an exact date/time in the detail, only recent items (< 7 days) get
// the quiet parenthetical. The exact date/time remains readable on its own.
export function agoNote(iso, now) {
  const text = noteLabel(iso, now);
  if (!text) return '';
  startAgoClock();
  return ` <span class="ago-note" data-ago-note="${e(String(iso))}">${e(text)}</span>`;
}

function setText(element, text) {
  if (element.textContent === text) return false;
  // Mutate the existing text node so observers see character data only, not a
  // replaced element or a new child list.
  if (element.firstChild && element.firstChild.nodeType === 3) element.firstChild.nodeValue = text;
  else element.textContent = text;
  return true;
}

export function refreshAgoElements(root, now) {
  const scope = root ?? (typeof document !== 'undefined' ? document : null);
  if (!scope?.querySelectorAll) return 0;
  const stamp = nowValue(now);
  let changed = 0;
  for (const element of scope.querySelectorAll('time[data-ago-time]')) {
    const iso = element.dataset.agoTime;
    if (setText(element, agoLabel(iso, stamp))) changed += 1;
  }
  for (const element of scope.querySelectorAll('[data-ago-note]')) {
    const iso = element.dataset.agoNote;
    if (setText(element, noteLabel(iso, stamp))) changed += 1;
  }
  return changed;
}

let agoClockStarted = false;

function tickAgoClock() {
  if (typeof document === 'undefined' || document.visibilityState === 'hidden') return;
  refreshAgoElements(document);
}

function startAgoClock() {
  if (agoClockStarted) return;
  if (typeof window === 'undefined' || typeof document === 'undefined'
    || window.document !== document || typeof window.setInterval !== 'function'
    || typeof document.addEventListener !== 'function') return;
  agoClockStarted = true;
  window.setInterval(tickAgoClock, MINUTE);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') tickAgoClock();
  });
}

// A status update recreates the same conversation/overview markup. Ignore
// differences that are only the relative label; the shared clock owns it.
export function withoutAgoLabels(html) {
  return String(html ?? '').replace(/(<span class="ago-note"[^>]*>)[^<]*(<\/span>)/g, '$1$2');
}
