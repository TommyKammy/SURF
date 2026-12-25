// Shared navigation for the AI Operations hub (#assist). Both the primary
// sections and the nested review/results views are generated here so the
// current location is marked exactly once per level.
import { escape as e, t } from '../ui.js';

const adminPrimary = [
  ['home', '#assist', 'ホーム'],
  ['reply', '#assist?view=reply', '自動返信'],
  ['transfer', '#assist?view=transfer', '自動転送'],
  ['external', '#assist?view=external', '外部AI'],
  ['shadow', '#assist?view=shadow', '確認と改善'],
  ['report', '#assist?view=report', '実績'],
];
const agentPrimary = [
  ['home', '#assist', 'コパイロット'],
  ['gaps', '#assist?view=gaps', 'ナレッジ改善'],
  ['report', '#assist?view=report', '効果レポート'],
];
const companyPrimary = [
  ['home', '#assist', 'ホーム'],
  ['gaps', '#assist?view=gaps', 'ナレッジ改善'],
  ['report', '#assist?view=report', '効果レポート'],
];
const shadowSecondary = [
  ['shadow', '#assist?view=shadow', '観測結果'],
  ['improvement', '#assist?view=improvement', 'AI と担当者の違い'],
  ['monitor', '#assist?view=monitor&scope=normal', '返信の確認'],
  ['gaps', '#assist?view=gaps', 'ナレッジ改善'],
];
const reportSecondary = [
  ['report', '#assist?view=report', '効果レポート'],
  ['monitor', '#assist?view=monitor', '運用品質'],
  ['quality', '#assist?view=quality', '品質評価'],
];

export function assistViewInfo(view = 'home', scope = '') {
  if (view === 'monitor') {
    return scope === 'normal' || scope === 'effect'
      ? { group: 'shadow', second: 'monitor' }
      : { group: 'report', second: 'monitor' };
  }
  if (['shadow', 'improvement', 'gaps'].includes(view)) return { group: 'shadow', second: view };
  if (['report', 'quality'].includes(view)) return { group: 'report', second: view };
  if (view === 'reply' || view === 'transfer' || view === 'external') return { group: view };
  return { group: 'home' };
}

function nav(label, entries, current, level) {
  return `<nav class="tabs${level === 'secondary' ? ' assist-subtabs' : ''}" aria-label="${e(t(label))}" data-assist-tabs="${level}">${
    entries.map(([id, href, text]) =>
      `<a href="${href}"${current === id ? ' aria-current="page"' : ''}>${e(t(text))}</a>`).join('')
  }</nav>`;
}

export function assistTabs({ view = 'home', scope = '', role = 'agent', companyIntake = false } = {}) {
  const admin = role === 'admin';
  const info = assistViewInfo(view, scope);
  let primary;
  let current;
  let secondary = '';
  if (companyIntake) {
    primary = companyPrimary;
    current = ['home', 'gaps', 'report'].includes(view) ? view : 'home';
  } else if (admin) {
    primary = adminPrimary;
    current = info.group;
    if (info.group === 'shadow') secondary = nav('AI 運用の詳細', shadowSecondary, info.second, 'secondary');
    else if (info.group === 'report') secondary = nav('AI 運用の詳細', reportSecondary, info.second, 'secondary');
  } else {
    primary = agentPrimary;
    current = view === 'gaps' ? 'gaps' : view === 'report' ? 'report' : 'home';
  }
  return nav('AI 運用', primary, current, 'primary') + secondary;
}
