// Independent of the rule-set draft and its publish/review cycle.
import { escape as e, getLanguage } from '../ui.js';
import { errorSlot } from './common.js';

const copy = {
  ja: {
    title: '一次対応の自動エスカレーション',
    off: '停止中', local: 'ローカル判定', openai: 'OpenAI', 'opencode-go': 'OpenCode Go',
    loading: '設定を読み込んでいます。', retry: '再読み込み', failed: '転送設定を読み込めませんでした。',
    unavailable: '利用不可',
    scope: 'Webで起票されたヘルプデスクの新規チケット（P3・P4、担当者未定）が対象です。有人対応が必要で、件名や詳細のキーワードが1グループだけに一致した場合に転送します。転送時に依頼者への返信は送りません。',
    mode: '判定方法', localNote: '公開記事とキーワードを使います。外部AIには送信しません。',
    offNote: '停止中は起票時も自動返信後も転送しません。転送先と自動返信後の設定は保存できます。',
    externalNote: '起票者の同意がある場合に限り、起票時に外部AIへ送信します。AIが選んだグループとキーワードの転送先が一致した場合だけ転送します。',
    followUp: '記事の自動返信後、依頼者が未解決で有人対応を求めたら転送する',
    policyFollowUp:'規程の自動返信後、依頼者が未解決で有人対応を求めたら転送する',
    policyStatus:'規程の返信後の転送も有効',
    followUpHint: '起票時から設定が変わらず、キーワードが1グループだけに一致し、担当者が対応できる場合に限ります。それ以外はヘルプデスクに通知します。外部AIは使いません。時間の経過だけでは転送しません。',
    followUpConfirm: '自動返信後に依頼者が未解決を申告して有人対応を求めた場合も、外部AIを使わずキーワードで転送先を判定します。',
    followUpStored: '停止中は転送しません。再開後の新規チケットに適用する設定として保存しますか？',
    followUpStatus: '記事の返信後の転送も有効',
    group: '転送先', select: 'グループを選択', keywords: '件名・詳細のキーワード',
    hint: '転送先は最大8グループです。各グループに2〜48文字のキーワードを12件まで、読点・カンマ・改行で区切って入力してください。',
    noGroup: '転送可能なグループがありません。グループの有効状態と所属担当者を確認してください。',
    add: '転送先を追加', remove: '削除', save: '転送設定を保存', saved: '転送設定を保存しました。',
    required: '自動転送を有効にするには転送先を追加してください。',
    confirm: '保存後、新しいチケットは次のグループに自動転送される場合があります。転送先の担当者はチケットの内容を閲覧できます。設定を適用しますか？',
    discard: '転送設定の未保存の変更を破棄しますか？', dirty: '未保存の変更',
    invalid: '転送先とキーワードを確認してください。グループとキーワードは重複できません。',
    invalidTerm: '各キーワードは文字か数字を含む2〜48文字で入力してください。',
    missing: '判定方法または転送先が利用できません。設定を見直すか、自動転送を停止してください。',
    unapproved: '{provider}は、この目的ではまだ承認されていません。', unapprovedLink: '外部AI',
    conflict: '他の操作で設定が変更されました。入力は保持しています。内容を控えてから再読み込みしてください。',
    unknown: '反映状況が不明です。同じ内容でもう一度保存するか、再読み込みで現在の設定を確認してください。',
    check: '要確認',
    saveError: '保存できませんでした。入力を確認して、もう一度保存してください。',
    featureReply: '自動一次返信', featureRouting: '自動転送', featurePolicy: '規程による自動一次返信',
    saveQuestion: '自動転送の設定を保存しますか？',
    methodLabel: '判定方法', targetLabel: '転送先', noTargets: 'なし',
    behaviorOff: '保存後はこの機能が停止中で、依頼者への返信・転送は行いません。',
    behaviorShadow: '保存後は観測のみで動作し、依頼者への返信・転送は行いません。',
    behaviorFirstShadow: 'まず観測のみで始まり、依頼者には返信・転送しない状態で保存します。',
    behaviorPaused: '保存後は停止中で、依頼者への返信・転送は行いません。',
    behaviorNormal: '保存後は全対象で直ちに適用されます。',
    behaviorLimitedInactive: '保存後は限定運用のままです。',
    modeUnavailable: 'モードを確認できないため、有効にする設定は保存できません。停止する設定は保存できます。',
    modeSwitchFailed: '観測のみへの切替に失敗したため、設定は保存していません。',
    modeSwitchConflict: '他の操作でモードが変更されたため、観測のみへ切り替えられませんでした。設定は保存していません。',
    modeSwitchUnknown: '観測のみへの切替結果が不明です。設定は保存していません。状態を確認してから再試行してください。',
    firstEnableOthers: '現在有効な他の自動対応（{features}）も観測のみになり停止します。',
    limitedWarning: '限定運用中に設定を保存すると設定の版が変わり、この機能の限定承認が外れます。保存後はこの機能が動作しなくなります。再承認するには、ホームで観測のみに切り替えて一致事例を集める必要があります。観測のみに切り替えると、他の機能の限定承認も解除されます。保存しますか？',
    limitedGuide: '設定を保存しました。この機能の限定承認が外れました。ホームで観測のみに切り替え、一致事例を集めてから再承認してください。観測のみに切り替えると、他の機能の限定承認も解除されます。',
    reapproveLink: 'ホームでモードを変更',
    shadowSavedButFailed: '観測のみへの切替は完了しましたが、設定の保存に失敗しました。自動対応は観測のみのまま停止しています。',
  },
  en: {
    title: 'Automatic first-line escalation',
    off: 'Off', local: 'Local rules', openai: 'OpenAI', 'opencode-go': 'OpenCode Go',
    loading: 'Loading settings…', retry: 'Reload', failed: 'Unable to load escalation settings.',
    unavailable: 'Unavailable',
    scope: 'Only unassigned P3 and P4 helpdesk tickets created on the web are eligible. SURF transfers a new ticket when it needs human support and keywords in the subject or description match exactly one group. Transfers send no reply.',
    mode: 'Decision method', localNote: 'Use published articles and keywords without sending data to external AI.',
    offNote: 'Turning this off stops transfers at intake and after automatic replies. Destinations and follow-up preferences can be saved.',
    externalNote: 'At intake, only tickets with the requester’s consent are sent to external AI. Transfers require the model and the keyword match to select the same group.',
    followUp: 'Transfer requests for human help after an automatic article reply',
    policyFollowUp:'Transfer requests for human help after an automatic policy reply',
    policyStatus:'Policy follow-up transfers on',
    followUpHint: 'The settings must remain active and unchanged since intake. Keywords must match exactly one team with staff available. Otherwise SURF keeps the ticket with the helpdesk and notifies them. This check uses no external AI. Waiting alone never triggers a transfer.',
    followUpConfirm: 'If the requester reports an unresolved issue and asks for human help after an automatic reply, SURF uses keywords to select a team without external AI.',
    followUpStored: 'Transfers are off. Save this preference for new tickets created after transfers resume?',
    followUpStatus: 'Follow-up transfers on (articles)',
    group: 'Destination', select: 'Select a group', keywords: 'Subject or description keywords',
    hint: 'Add up to 8 groups with up to 12 keywords each. Use 2–48 characters per keyword and separate them with commas or new lines.',
    noGroup: 'No group is available. Check that the group is active and has support staff.',
    add: 'Add destination', remove: 'Remove', save: 'Save escalation settings', saved: 'Escalation settings saved.',
    required: 'Add a destination to enable automatic transfer.',
    confirm: 'After saving, new tickets may transfer automatically to the groups below. Their staff will be able to read the ticket. Apply these settings?',
    discard: 'Discard unsaved escalation settings?', dirty: 'Unsaved changes',
    invalid: 'Check destinations and keywords. Each group and keyword must be unique.',
    invalidTerm: 'Use 2–48 characters per keyword, including at least one letter or number.',
    missing: 'This method or group is unavailable. Change the settings or turn off automatic transfer.',
    unapproved: '{provider} is not approved for this purpose yet.', unapprovedLink: 'External AI',
    conflict: 'Settings have changed. Your edits are still here. Copy them before reloading.',
    unknown: 'Save status unknown. Retry with the same settings or reload to check the current policy.',
    check: 'Check settings',
    saveError: 'Could not save your changes. Check the form and try again.',
    featureReply: 'Automatic first reply', featureRouting: 'Automatic transfer', featurePolicy: 'Policy-based automatic first reply',
    saveQuestion: 'Save automatic transfer settings?',
    methodLabel: 'Decision method', targetLabel: 'Destinations', noTargets: 'None',
    behaviorOff: 'After saving, this feature is off and does not reply to or transfer tickets for requesters.',
    behaviorShadow: 'After saving, it runs in Observe only and does not reply to or transfer tickets for requesters.',
    behaviorFirstShadow: 'It starts in Observe only and is saved without replying to or transferring tickets for requesters.',
    behaviorPaused: 'After saving, automation remains paused and does not reply to or transfer tickets for requesters.',
    behaviorNormal: 'After saving, it applies immediately in All tickets.',
    behaviorLimitedInactive: 'After saving, it remains in Limited mode.',
    modeUnavailable: 'Unable to check the mode, so settings that enable automation cannot be saved. Settings that turn it off can still be saved.',
    modeSwitchFailed: 'Could not switch to Observe only, so the settings were not saved.',
    modeSwitchConflict: 'The mode changed in another operation, so it could not switch to Observe only. The settings were not saved.',
    modeSwitchUnknown: 'The result of switching to Observe only is unknown. The settings were not saved. Check the state and try again.',
    firstEnableOthers: 'Other active automation ({features}) will also become Observe only and stop.',
    limitedWarning: 'Saving settings during Limited mode changes the policy revision and clears the limited approval for this feature. After saving, this feature will stop running. To approve it again, switch to Observe only on Home and collect matching cases. Switching to Observe only also clears limited approvals for other features. Save anyway?',
    limitedGuide: 'Settings saved. The limited approval for this feature was cleared. Switch to Observe only on Home, collect matching cases, then approve it again. Switching to Observe only also clears limited approvals for other features.',
    reapproveLink: 'Change mode on Home',
    shadowSavedButFailed: 'Switched to Observe only, but saving the settings failed. Automation remains stopped in Observe only.',
  },
};
export const escalationCopy = () => getLanguage() === 'en' ? copy.en : copy.ja;

export function escalationPanel(open = false) {
  const c = escalationCopy();
  return `<details class="card escalation" id="escalation"${open ? ' open' : ''}>
    <summary><strong>${c.title}</strong> <span class="muted" data-current aria-live="polite">${c.loading}</span></summary>
    <div data-policy></div>
  </details>`;
}

export function routeRow(groups, route = { groupId: '', keywords: [] }) {
  const c = escalationCopy();
  const options = groups.map(group => `<option value="${e(group.id)}" data-no-i18n${group.id === route.groupId ? ' selected' : ''}>${e(group.name)}</option>`);
  if (route.groupId && !groups.some(group => group.id === route.groupId)) {
    options.push(`<option selected value="${e(route.groupId)}">${c.unavailable} (${e(route.groupId)})</option>`);
  }
  return `<div data-destination>
    <label>${c.group}<select name="groupId" required><option value="">${c.select}</option>${options.join('')}</select></label>
    <label>${c.keywords}<textarea name="keywords" rows="2" required aria-describedby="keyword-hint" data-no-i18n>${e(route.keywords.join(', '))}</textarea></label>
    <button type="button" class="button secondary" data-remove>${c.remove}</button>
  </div>`;
}

export function escalationEditor(data) {
  const c = escalationCopy();
  const methods = ['off','local', ...data.providers];
  const options = methods.map(id =>
    `<option value="${e(id)}"${id === data.provider ? ' selected' : ''}>${e(c[id])}</option>`);
  if (!methods.includes(data.provider)) {
    options.push(`<option value="${e(data.provider)}" selected>${e(c[data.provider])} (${c.unavailable})</option>`);
  }
  const unapproved = (Array.isArray(data.unapproved) ? data.unapproved : []).map(id =>
    `<span data-unapproved="${e(id)}">${e(c.unapproved.replace('{provider}', c[id] ?? id))}</span>`).join(' ');
  const unapprovedNote = unapproved
    ? `<p class="copilot-caution" role="note" data-unapproved-note>${unapproved} <a href="#assist?view=external">${e(c.unapprovedLink)}</a></p>`
    : '';
  return `<form class="form-stack padded" id="escalation-policy">
    <p>${c.scope}</p>
    <div class="escalation-mode"><label>${c.mode}<select name="provider" aria-describedby="method-hint">${options.join('')}</select></label>
      <p class="muted" id="method-hint"></p>${unapprovedNote}</div>
    <div class="assist-consent">
      <label class="check"><input type="checkbox" name="followUp" aria-describedby="follow-up-hint"${data.followUp === true ? ' checked' : ''}><span>${c.followUp}</span></label>
      <label class="check"><input type="checkbox" name="policyFollowUp" aria-describedby="follow-up-hint"${data.policyFollowUp===true?' checked':''}><span>${c.policyFollowUp}</span></label>
      <p class="muted" id="follow-up-hint">${c.followUpHint}</p>
    </div>
    <div class="escalation-routes">
      <p class="muted" id="keyword-hint">${data.groups.length ? c.hint : c.noGroup}</p>
      <div data-destinations>${data.routes.map(route => routeRow(data.groups, route)).join('')}</div>
    </div>
    ${errorSlot}
    <div class="form-actions">
      <button type="button" class="button secondary" data-add>${c.add}</button>
      <button type="button" class="button secondary" data-reload hidden>${c.retry}</button>
      <button type="submit" class="button primary">${c.save}</button>
    </div>
  </form>`;
}

export function policyFrom(form) {
  return {
    provider: form.elements.provider.value,
    followUp: form.elements.followUp.checked,
    policyFollowUp: form.elements.policyFollowUp.checked,
    routes: [...form.querySelectorAll('[data-destination]')].map(row => ({
      groupId: row.querySelector('select').value,
      keywords: row.querySelector('textarea').value.split(/[,、，\n]/).map(x => x.trim()).filter(Boolean),
    })),
  };
}

export function policyIssue({ provider, routes }, data) {
  const c = escalationCopy();
  if (provider !== 'off' && provider !== 'local' && !data.providers.includes(provider)) return c.missing;
  if (provider !== 'off' && !routes.length) return data.groups.length ? c.required : c.noGroup;
  if (routes.length > 8) return c.invalid;
  const seen = new Set();
  const terms = new Set();
  for (const { groupId, keywords } of routes) {
    if (!groupId || seen.has(groupId) || !keywords.length || keywords.length > 12) return c.invalid;
    if (provider !== 'off' && !data.groups.some(g => g.id === groupId)) return c.missing;
    seen.add(groupId);
    for (const term of keywords) {
      const normalized = term.normalize('NFKC').trim();
      if (term.length < 2 || term.length > 48 || [...normalized].length < 2 || normalized.length > 48
        || !/[\p{L}\p{N}]/u.test(normalized) || /[,、\r\n\0]/.test(normalized)) return c.invalidTerm;
      const key = normalized.toLowerCase();
      if (terms.has(key)) return c.invalid;
      terms.add(key);
    }
  }
  return '';
}
