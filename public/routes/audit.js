import { api, showDetail, state } from '../core.js';
import { escape as e, t, time } from '../ui.js';
import { localizeOperations } from '../operations-labels.js';
import { empty, header } from '../views/common.js';

const actions = {
  'ticket.handover':'移管・引継ぎ','ticket.link':'チケットの関連付け','ticket.unlink':'チケットの関連解除',
  'article.draft.assist':'記事案の作成依頼',
  'automation.assist.wrong':'AI 誤転送の確認','automation.assist.review':'AI 自動停止の原因確認',
  'automation.assist.scope':'AI 限定運用の承認・撤回',
  'automation.assist.mode':'AI 一次対応のモード変更',
  'assist.external.approve':'外部AIの承認','assist.external.revoke':'外部AIの承認の取消',
  'ticket.assist.policy-reply':'規程の自動返信','policy.reply.grant':'条文の自動返信設定',
  'ticket.assist.policy-question':'規程の確認質問への回答',
  'ticket.assist.outcome':'自動返信後の解決確認',
  'ticket.assist.reply':'自動一次返信','automation.reply.configure':'自動返信の設定変更',
  'ticket.escalation.transfer':'担当グループの自動引き継ぎ','ticket.escalation.accept':'引き継ぎの受領',
  'automation.escalation.configure':'自動引き継ぎの設定変更',
  'ticket.create':'起票','ticket.update':'チケット変更','ticket.reply':'返信','article.create':'記事作成','article.update':'記事変更','article.feedback':'記事評価',
  'catalog.submit':'サービス申請の提出','catalog.decision':'承認判断','catalog.resubmit':'再申請','catalog.cancel':'申請取り消し',
  'user.update':'ユーザー変更','user.create':'ユーザー登録','user.first_admin':'最初の管理者の登録',
  'user.identity.update':'ログインの紐付けの変更','group.update':'グループ変更','group.create':'グループ登録',
  'department.update':'部署変更','department.create':'部署登録','workflow.configure':'ワークフロー変更',
  'change.create':'変更計画の作成','change.edit':'変更計画の変更','change.submit':'変更の承認依頼','change.decision':'変更の承認判断',
  'change.schedule':'変更日程の確定','change.start':'変更実施の開始','change.result':'変更結果の記録','change.backout':'変更の切戻し','change.review':'変更の事後レビュー','change.cancel':'変更計画の取消',
  'governance.auditor.grant':'監査権限の付与','governance.auditor.revoke':'監査権限の取消','governance.review.create':'権限棚卸しの作成',
  'governance.review.snapshot':'棚卸し対象のスナップショット','governance.review.decision':'棚卸しの判断','governance.review.complete':'棚卸しの完了','governance.review.cancel':'棚卸しの取消','governance.restore.verify':'復元照合の記録',
  'integration.connection.update':'ローカル連携の有効化・無効化','integration.test.run':'ローカル契約試験',
  'draflow.save':'ノーコード自動化の保存','draflow.publish':'ノーコード自動化の公開',
  'draflow.restore':'ノーコード自動化の復元','draflow.pause':'ノーコード自動化の停止','draflow.run':'ノーコード自動化の実行判定',
  'automation.apply':'自動化ルールの適用','automation.draft.update':'自動化ルールの下書き保存','automation.publish':'自動化ルールの公開','automation.scan':'自動化の時間経過評価',
  'reply_template.create':'定型返信の作成','reply_template.update':'定型返信の更新','reply_template.archive':'定型返信のアーカイブ',
};

function href(value) {
  const text = String(value ?? '');
  return /^#(?:[A-Za-z0-9_-]+\/?)?/.test(text) ? text : '';
}

function auditPanel(event) {
  let parsed = null;
  try { parsed = JSON.parse(event.detail); } catch { /* show raw */ }
  const detail = parsed !== null && typeof parsed === 'object'
    ? JSON.stringify(parsed, null, 2) : event.detail;
  const target = href(event.target_link);
  const recorded = parsed !== null && typeof parsed === 'object' && parsed.reasonRecorded === true;
  const english = document.documentElement.lang === 'en';
  const fields = [
    [english ? 'Actor ID' : '実行者ID', event.actor_id],
    [english ? 'Requester ID' : '依頼者ID', event.requester_id],
    [english ? 'Delegated by' : '委任元ID', event.delegated_from],
    [english ? 'Decision' : '決裁結果', event.decision],
  ].filter(([,value]) => value).map(([key,value]) => `<dt>${key}</dt><dd>${e(value)}</dd>`).join('');
  const privateReason = event.action === 'user.first_admin' || event.action === 'user.identity.update';
  const notice = recorded
    ? `<div class="impact-box" role="note" data-reason-recorded>${e(t(privateReason ? '理由は監査とは別に保存されています。画面では表示しません。' : '理由は対象の業務記録に保存されています。'))}${target && !privateReason
      ? ` <a href="${e(target)}">${e(t('対象の業務記録'))}</a>` : ''}</div>`
    : '';
  return `<dl>${fields}<dt>${e(t('対象ID'))}</dt><dd>${target
    ? `<a href="${e(target)}">${e(event.target_id)}</a>` : e(event.target_id)}</dd>
    <dt>${e(t('相関ID'))}</dt><dd>${e(event.correlation_id)}</dd>
    <dt>${e(t('ポリシー版'))}</dt><dd>${e(event.policy_revision)}</dd></dl>${notice}<pre>${e(detail)}</pre>`;
}

export async function render() {
  const params = new URLSearchParams(state.params);
  const query = params.get('q') ?? '';
  params.delete('id');
  const signal = state.signal;
  const data = await api('audit?' + params, { signal });
  if (state.signal.aborted) return null;
  const events = data.events ?? [];
  const id = state.params.get('id');
  if (id && !events.some(entry => entry.event_id === id)) {
    params.set('id',id);
    const match = await api('audit?' + params, { signal });
    if (signal.aborted) return null;
    if (match.events?.length) events.push(match.events[0]);
  }
  const window = data.window ?? {};
  const auditor = data.auditor ?? {};
  const notice = auditor.read_only
    ? `<div class="impact-box" role="note"><strong>${e(t('監査者として読取専用です。'))}</strong>
        ${window.from ? `<span>${e(t('ログ範囲'))}: ${e(time(window.from))} 〜 ${e(time(window.to))}</span>` : ''}</div>`
    : '';
  const tabs = `<nav class="tabs" aria-label="${e(t('監査画面の表示'))}">
    <a href="#audit" aria-current="page">${e(t('監査ログ'))}</a>
    <a href="#governance">${e(t('権限棚卸し'))}</a>
  </nav>`;
  const html = tabs + notice +
    header(t('監査ログ'), '確定した操作の直近100件を参照できます。') +
    `<form id="filters" class="filters">
      <label>${e(t('検索'))}<input type="search" name="q" maxlength="128" value="${e(query)}"
        placeholder="${document.documentElement.lang === 'en' ? 'Actor, action or ID' : '実行者・操作名・各種ID'}"></label>
      ${['from','to'].map(key => params.has(key) ? `<input type="hidden" name="${key}" value="${e(params.get(key))}">` : '').join('')}
      <button class="button" type="submit">${e(t('検索'))}</button>
      <a href="#audit">${e(t('クリア'))}</a></form>` +
    `<section class="card padded list audit-list">${events.length ? events.map((event) => `<button type="button" class="row operation-row${event.event_id === id ? ' active' : ''}" data-open="${e(event.event_id)}" data-row-id="${e(event.event_id)}">
      <span class="normal" aria-hidden="true">◇</span><span class="operation-info"><strong>${e(t(actions[event.action] ?? event.action))}</strong><span class="operation-state">${time(event.occurred_at)}</span><small>${e(event.actor)} · ${e(event.target_id)}</small></span></button>`).join('') : empty(t('記録された操作がありません。'))}</section>`;
  if (id) {
    const event = events.find((entry) => entry.event_id === id);
    if (event) {
      showDetail({ label: t('監査ログ'), id: event.event_id, title: t(actions[event.action] ?? event.action), body: auditPanel(event) });
    } else {
      showDetail({
        label: t('監査ログ'), id, title: t('監査イベント'),
        body: `<div class="card padded"><p>${e(t('記録された操作がありません。'))}</p>
          ${window.from ? `<p class="muted">${e(t('ログ範囲'))}: ${e(time(window.from))} 〜 ${e(time(window.to))}</p>` : ''}</div>`,
      });
    }
  }
  return html;
}

export function mount() {
  localizeOperations(document.querySelector('#main'));
  localizeOperations(document.querySelector('#item-detail'));
}
