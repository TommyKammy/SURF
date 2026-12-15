import { state } from './core.js';
import { escape as e, icon, roles, t } from './ui.js';

// The account dialog, loaded on the first press of the account button so the
// shell's first load does not carry it. The person switcher comes from app.js,
// which also draws it on the sign-in screen.
export function accountMenu(choices) {
  if (state.user.approval_only) return `<div class="account-menu"><strong>${e(state.user.name)} · ${e(state.user.company)}</strong>
    <p>${e(t('承認待ち'))}</p>${choices}<hr><button type="button" data-action="logout">${e(t('サインアウト'))}</button></div>`;
  const groups = state.user.groups ?? [];
  return `<div class="account-menu">
    <div class="account-summary"><span class="avatar">${e(state.user.name.slice(0,1))}</span><div><strong>${e(state.user.name)}</strong><small>${e(t(roles[state.user.role] ?? state.user.role))} · ${e(state.user.department ?? '')}</small></div></div>
    <div class="account-actions">
      <a href="#settings?id=PROFILE" data-close-dialog>${icon('settings')} ${e(t('プロフィール設定'))}</a>
      <a href="#assets?assigneeId=${e(encodeURIComponent(state.user.id))}" data-close-dialog>${icon('box')} ${e(t('自分の資産'))}</a>
      <a href="#settings?id=LANG" data-close-dialog>${icon('book')} ${e(t('表示言語'))}</a>
    </div>
    <hr>
    <p class="muted">${e(t('担当者切り替え（モック）'))}</p>
    ${choices}
    <hr>
    <div class="account-actions"><button type="button" data-action="logout">${icon('arrow')} ${e(t('サインアウト'))}</button></div>
    ${groups.length ? `<p class="muted">${e(t('所属グループ'))}: ${groups.map((group) => e(group.name)).join(' / ')}</p>` : ''}
  </div>`;
}
