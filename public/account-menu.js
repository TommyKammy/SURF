import { api, dom, openDialog, state } from './core.js';
import { escape as e, icon, isEnglish, roles, t, time } from './ui.js';

// The account dialog, loaded on the first press of the account button so the
// shell's first load does not carry it. The person switcher comes from app.js,
// which also draws it on the sign-in screen.
function accountMenu(choices) {
  if (state.user.approval_only) return `<div class="account-menu"><strong>${e(state.user.name)} · ${e(state.user.company)}</strong>
    <p>${e(t('承認待ち'))}</p>${choices}<hr><button type="button" data-action="logout">${e(t('サインアウト'))}</button></div>`;
  const groups = state.user.groups ?? [];
  return `<div class="account-menu">
    <div class="account-summary"><span class="avatar">${e(state.user.name.slice(0,1))}</span><div><strong>${e(state.user.name)}</strong><small>${e(t(roles[state.user.role] ?? state.user.role))} · ${e(state.user.department ?? '')}</small></div></div>
    <div class="account-actions">
      <a href="#settings?id=PROFILE" data-close-dialog>${icon('settings')} ${e(t('プロフィール設定'))}</a>
      <a href="#assets?assigneeId=${e(encodeURIComponent(state.user.id))}" data-close-dialog>${icon('box')} ${e(t('自分の資産'))}</a>
      <a href="#settings?id=LANG" data-close-dialog>${icon('book')} ${e(t('表示言語'))}</a>
      ${viewerActions()}
    </div>
    <hr>
    <p class="muted">${e(t('担当者切り替え（モック）'))}</p>
    ${choices}
    <hr>
    <div class="account-actions"><button type="button" data-action="logout">${icon('arrow')} ${e(t('サインアウト'))}</button></div>
    ${groups.length ? `<p class="muted">${e(t('所属グループ'))}: ${groups.map((group) => e(group.name)).join(' / ')}</p>` : ''}
  </div>`;
}

const label=(ja,en)=>isEnglish()?en:ja;
function viewerActions() {
  if (!state.user.case_viewers?.length) return '';
  return `<details><summary>${label('MCP 単件照会','MCP case lookup')}</summary>
    <p>${label('本人用の確認ファイルを保存します。最長15分有効です。再発行すると前のファイルは失効します。共有やチャットへの貼り付けは避けてください。',
      'Save a private viewer file for up to 15 minutes. Reissuing replaces the previous file. Do not share it or paste it into chat.')}</p>
    ${state.user.case_viewers.map(client=>`<div><strong>${e(client)}</strong>
      <button type="button" data-viewer="${e(client)}" value="issue">${label('発行して保存','Issue and save')}</button>
      <button type="button" data-viewer="${e(client)}" value="revoke">${label('失効','Revoke')}</button></div>`).join('')}
    <p role="status" data-viewer-status></p></details>`;
}

export function showAccountMenu(choices) {
  openDialog(t('アカウント'),accountMenu(choices));
  const {dialog,dialogContent}=dom;
  const buttons=dialogContent.querySelectorAll('[data-viewer]');
  const result=dialogContent.querySelector('[data-viewer-status]');
  for (const button of buttons) button.onclick=async()=>{
    buttons.forEach(b=>{b.disabled=true;});
    try {
      const client=button.dataset.viewer;
      const data=await api('case-viewers',{method:'POST',payload:{client,action:button.value}});
      if (!button.isConnected || !dialog.open) return;
      if (data.revoked) {
        result.textContent=label('失効しました。','Access revoked.');
        return;
      }
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
      a.download='surf-'+client+'.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),1000);
      result.textContent=label('有効期限 ','Expires ')+time(new Date(data.expiresAt).toISOString());
    } catch {
      result.textContent=label('処理できません。ログインと設定を確認してください。','Check your login and configuration.');
    } finally {
      buttons.forEach(b=>{b.disabled=false;});
    }
  };
}
