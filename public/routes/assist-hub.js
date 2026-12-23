// Dedicated AI Operations hub (#assist). Read-only overview with the staff
// copilot status and admin-only automation controls.
import { api, closeDetail, refreshChrome, state, submit, update } from '../core.js';
import { escape as e, t } from '../ui.js';
import { errorSlot, header } from '../views/common.js';

const modeLabels = { normal: '通常', shadow: 'シャドー', limited: '限定運用', paused: '一時停止' };
const providerLabels = { off: '停止（off）', local: 'ローカル（社内検索）', openai: 'OpenAI', 'opencode-go': 'OpenCode Go' };
const providerLabel = (id) => providerLabels[id] ?? id;

function fill(key, values) {
  let text = t(key);
  for (const [name, value] of Object.entries(values ?? {})) text = text.split('{' + name + '}').join(String(value));
  return text;
}

function aiTabs(current, role) {
  const tab = (name, href, label) => `<a href="${href}"${current === name ? ' aria-current="page"' : ''}>${e(t(label))}</a>`;
  if (state.user?.company && state.user?.incident_intake) {
    return `<nav class="tabs" aria-label="${e(t('AI 運用'))}">${
      tab('overview', '#assist', '概要・モード')
    }${tab('gaps', '#reports?view=gaps', 'ナレッジ改善')}</nav>`;
  }
  if (role === 'admin') {
    return `<nav class="tabs" aria-label="${e(t('AI 運用'))}">${
      tab('overview', '#assist', '概要・モード')
    }${tab('shadow', '#reports?view=shadow', 'シャドーモード')}${
      tab('improvement', '#reports?view=improvement', '判断差と限定運用')
    }${tab('monitor', '#reports?view=monitor', 'AI 運用品質')}${
      tab('quality', '#reports?view=quality', 'AI 品質評価')
    }${tab('gaps', '#reports?view=gaps', 'ナレッジ改善')}</nav>`;
  }
  return `<nav class="tabs" aria-label="${e(t('AI 運用'))}">${
    tab('overview', '#assist', '担当者コパイロット')
  }${tab('gaps', '#reports?view=gaps', 'ナレッジ改善')}</nav>`;
}

function copilotCard() {
  return `<section class="card padded assist-hub-card" data-assist-hub-copilot>
    <div class="assist-row"><h2>${e(t('担当者コパイロット'))}</h2><span class="badge resolved">${e(t('有効'))}</span></div>
    <p>${e(t('全チャネル・全優先度・会社別受付対応 / 記事・規程・類似解決の読取専用提案'))}</p>
    <p class="muted">${e(t('チケット詳細の「コパイロット支援」から、記事・規程・類似解決と確認質問を確認できます。'))}</p>
  </section>`;
}

export async function render() {
  const { signal, params } = state;
  const role = state.user?.role;
  if (!['agent', 'admin'].includes(role) || state.user?.approval_only) {
    const error = new Error(t('権限がありません。'));
    error.status = 403;
    throw error;
  }
  try {
    const status = await api('governance/status', { signal });
    if (signal.aborted) return null;
    state.auditor = status?.auditor ?? null;
    state.auditorLoaded = Boolean(status?.auditor);
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') return null;
    if (error.status === 401) throw error;
    state.auditor = null;
    state.auditorLoaded = false;
    refreshChrome('assist');
    const denied = new Error(t('権限がありません。'));
    denied.status = 403;
    throw denied;
  }
  if (state.auditor?.granted !== false) {
    refreshChrome('assist');
    const error = new Error(t('権限がありません。'));
    error.status = 403;
    throw error;
  }
  closeDetail(false);
  if (params.get('tab') === 'gaps') {
    const view = await import('../views/assist-gaps.js');
    if (signal.aborted) return null;
    return view.render(aiTabs('gaps', role));
  }
  const top = header('AI 運用', '担当者コパイロットと自動対応の状態を確認します。',
    `<button class="button secondary" data-action="assist-hub-refresh">${e(t('更新'))}</button>`) + aiTabs('overview', role);
  if (role === 'agent') {
    return top + copilotCard() + `<section class="card padded assist-hub-card" data-assist-hub-gaps>
      <h2>${e(t('ナレッジ改善'))}</h2>
      <p>${e(t('直近30日の問い合わせから記事の改善候補を確認します。'))}</p>
      <p><a class="button secondary" href="#reports?view=gaps">${e(t('ナレッジ改善を開く'))}</a></p>
      <p class="muted">${e(t('自動返信・自動転送のモードは管理者が管理します。'))}</p>
    </section>`;
  }
  if (state.user?.company && state.user?.incident_intake) {
    return top + copilotCard() + `<section class="card padded assist-hub-card" data-assist-hub-automation>
      <div class="assist-row"><h2>${e(t('自律自動返信・自動転送'))}</h2><span class="badge rejected">${e(t('無効'))}</span></div>
      <p data-assist-hub-company-note>${e(t('会社別構造化受付モードでは自動返信・自動転送は無効です（担当者コパイロットが全チケットで動作します）。'))}</p>
      <p><a href="#automation">${e(t('自動化ルール'))}</a> · <a href="#policies">${e(t('社内規程'))}</a></p>
    </section>`;
  }
  const [mode, monitor] = await Promise.all([
    api('assist/mode', { signal }), api('reports/monitor?page=1', { signal }),
  ]);
  if (signal.aborted) return null;
  const current = mode.mode === 'limited' ? 'limited' : mode.mode;
  const label = modeLabels[current] ?? current;
  const replyProvider = mode.reply ?? 'off';
  const routingProvider = mode.routing ?? 'off';
  const replyArticles = Number(mode.replyArticles ?? 0);
  const routingRoutes = Number(mode.routingRoutes ?? 0);
  const activeReply = (mode.effectiveReply ?? 'off') !== 'off';
  const activeRouting = (mode.effectiveRouting ?? 'off') !== 'off';
  const activePolicy = Boolean(mode.policyAutoReply);
  const activeFeatures = activeReply || activeRouting || activePolicy;
  const needsApproval = Boolean(mode.needsApproval || monitor.needsApproval);
  const options = ['normal', 'shadow', 'paused'].filter((id) => id !== current && !(needsApproval && id === 'normal'));
  const warning = needsApproval
    ? `<p class="copilot-caution" role="alert" data-assist-hub-stop>${e(t('限定運用は自動停止しています。原因を確認して再承認してください。'))} <a href="#reports?view=monitor">${e(t('AI 運用品質'))}</a></p>`
    : '';
  const bothOff = replyProvider === 'off' && routingProvider === 'off';
  const inactive = current !== 'paused' && !needsApproval && !activeFeatures
    ? `<p class="copilot-caution" role="note" data-assist-hub-inactive>${e(fill(
        bothOff
          ? '運用モードは「{mode}」ですが、自動一次返信・自動転送のどちらも停止中のため自動実行されません。有効にするには自動化ルールで方式と対象記事を設定してください。'
          : '運用モードは「{mode}」ですが、設定された自動一次返信・自動転送は承認された範囲または利用可能な方式に一致しないため実行されません。限定運用の承認範囲と方式を確認してください。',
        { mode: t(label) },
      ))} <a href="#automation">${e(t('自動化ルールで設定する'))}</a></p>`
    : '';
  const badge = current === 'paused'
    ? `<span class="badge pending">${e(t('一時停止'))}</span>`
    : needsApproval
      ? `<span class="badge rejected" data-assist-hub-status="stopped">${e(t('自動停止中'))}</span>`
      : !activeFeatures
        ? `<span class="badge rejected" data-assist-hub-status="inactive">${e(t('未有効化（機能停止中）'))}</span>`
        : current === 'shadow'
          ? `<span class="badge pending" data-assist-hub-status="shadow">${e(t('シャドー（観測のみ）'))}</span>`
          : current === 'limited'
            ? `<span class="badge pending" data-assist-hub-status="active">${e(t('限定運用'))}</span>`
            : `<span class="badge resolved" data-assist-hub-status="active">${e(t('通常'))}</span>`;
  const replyValue = fill('{provider}（承認記事 {count} 件）', { provider: t(providerLabel(replyProvider)), count: replyArticles })
    + (replyProvider !== 'off' && !activeReply && current !== 'paused' ? ' · ' + t('現在未適用') : '');
  const routingValue = fill('{provider}（転送先 {count} 件）', { provider: t(providerLabel(routingProvider)), count: routingRoutes })
    + (routingProvider !== 'off' && !activeRouting && current !== 'paused' ? ' · ' + t('現在未適用') : '');
  const policyValue = t(activePolicy ? '有効' : '停止');
  const form = `<form id="assist-hub-mode" class="filters assist-hub-mode">
    <input type="hidden" name="version" value="${e(mode.version)}">
    <label>${e(t('モードを変更'))}<select name="mode" required><option value="">—</option>${
      options.map((id) => `<option value="${id}">${e(t(modeLabels[id] ?? id))}</option>`).join('')
    }</select></label>
    <button type="submit" class="button secondary">${e(t('変更する'))}</button>${errorSlot}
  </form>`;
  const automation = `<section class="card padded assist-hub-card" data-assist-hub-automation>
    <div class="assist-row"><h2>${e(t('自律自動返信・自動転送'))}</h2>${badge}</div>
    <p>${e(t('現在のモード'))}: <strong data-assist-hub-mode>${e(t(label))}</strong></p>
    ${inactive}${warning}${form}
    <dl class="props">
      <dt>${e(t('自動一次返信'))}</dt><dd data-assist-hub-reply>${e(replyValue)}</dd>
      <dt>${e(t('自動転送'))}</dt><dd data-assist-hub-routing>${e(routingValue)}</dd>
      <dt>${e(t('規程による自動一次返信'))}</dt><dd data-assist-hub-policy-reply>${e(policyValue)}</dd>
      <dt>${e(t('24時間の外部 API 予約枠'))}</dt><dd data-assist-hub-quota>${e(Number(monitor.reserved ?? 0))} / 20</dd>
    </dl>
    <p><a href="#automation">${e(t('自動化ルール'))}</a> · <a href="#policies">${e(t('社内規程'))}</a></p>
  </section>`;
  return top + copilotCard() + automation;
}

export function submitForm(form, values) {
  if (form.id !== 'assist-hub-mode') return false;
  const mode = String(values.mode ?? '');
  if (!mode) return true;
  if (!form.isConnected) return true;
  if (mode === 'normal' && !confirm(t('通常に戻すと、設定に従って新規チケットに自動で返信・転送します。続けますか？'))) return true;
  void submit(form, 'assist/mode', 'PUT', { version: Number(values.version), mode }, () => update(t('モードを変更しました。')));
  return true;
}

export async function action(name, button) {
  if (name === 'gap-preview') {
    const view = await import('../views/assist-gaps.js');
    await view.previewGap(button);
    return true;
  }
  if (name === 'shadow-refresh' || name === 'assist-hub-refresh') {
    await update('');
    return true;
  }
  return false;
}

export const assistHubRoute = Object.freeze({ hashes: ['#assist', '#assist?tab=gaps'] });
