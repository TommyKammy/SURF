import { api, showDetail, state } from '../core.js';
import { escape as e, t, time } from '../ui.js';
import { localizeOperations } from '../operations-labels.js';
import { empty, header } from '../views/common.js';

const actions = {
  'article.draft.assist':'記事案の作成依頼',
  'automation.assist.wrong':'AI 誤転送の確認','automation.assist.review':'AI 自動停止の原因確認',
  'automation.assist.scope':'AI 限定運用の承認・撤回',
  'automation.assist.mode':'AI 一次対応のモード変更',
  'ticket.assist.policy-reply':'規程の自動返信','policy.reply.grant':'条文の自動返信設定',
  'ticket.assist.policy-question':'規程の確認質問への回答',
  'ticket.assist.outcome':'自動返信後の解決確認',
  'ticket.assist.reply':'自動一次返信','automation.reply.configure':'自動返信の設定変更',
  'ticket.escalation.transfer':'担当グループの自動引き継ぎ','ticket.escalation.accept':'引き継ぎの受領',
  'automation.escalation.configure':'自動引き継ぎの設定変更',
  'ticket.create':'起票','ticket.update':'チケット変更','ticket.reply':'返信','article.create':'記事作成','article.update':'記事変更','article.feedback':'記事評価',
  'catalog.submit':'サービス申請の提出','catalog.decision':'承認判断','catalog.resubmit':'再申請','catalog.cancel':'申請取り消し',
  'user.update':'ユーザー変更','user.create':'ユーザー登録','group.update':'グループ変更','group.create':'グループ登録',
  'department.update':'部署変更','department.create':'部署登録','workflow.configure':'ワークフロー変更',
  'change.create':'変更計画の作成','change.edit':'変更計画の変更','change.submit':'変更の承認依頼','change.decision':'変更の承認判断',
  'change.schedule':'変更日程の確定','change.start':'変更実施の開始','change.result':'変更結果の記録','change.backout':'変更の切戻し','change.review':'変更の事後レビュー','change.cancel':'変更計画の取消',
  'governance.auditor.grant':'監査権限の付与','governance.auditor.revoke':'監査権限の取消','governance.review.create':'権限棚卸しの作成',
  'governance.review.snapshot':'棚卸し対象のスナップショット','governance.review.decision':'棚卸しの判断','governance.review.complete':'棚卸しの完了','governance.review.cancel':'棚卸しの取消','governance.restore.verify':'復元照合の記録',
  'integration.connection.update':'ローカル連携の有効化・無効化','integration.test.run':'ローカル契約試験',
  'automation.apply':'自動化ルールの適用','automation.draft.update':'自動化ルールの下書き保存','automation.publish':'自動化ルールの公開','automation.scan':'自動化の時間経過評価',
  'reply_template.create':'定型返信の作成','reply_template.update':'定型返信の更新','reply_template.archive':'定型返信のアーカイブ',
};

function href(value) {
  const text = String(value ?? '');
  return /^#(?:[A-Za-z0-9_-]+\/?)?/.test(text) ? text : '';
}

function auditPanel(event) {
  let detail = event.detail;
  try { detail = JSON.stringify(JSON.parse(event.detail), null, 2); } catch { /* show raw */ }
  const target = href(event.target_link);
  return `<dl><dt>${e(t('対象ID'))}</dt><dd>${target
    ? `<a href="${e(target)}">${e(event.target_id)}</a>` : e(event.target_id)}</dd>
    <dt>${e(t('相関ID'))}</dt><dd>${e(event.correlation_id)}</dd>
    <dt>${e(t('ポリシー版'))}</dt><dd>${e(event.policy_revision)}</dd></dl><pre>${e(detail)}</pre>`;
}

export async function render() {
  const data = await api('audit', { signal: state.signal });
  if (state.signal.aborted) return null;
  const events = data.events ?? [];
  const id = state.params.get('id');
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
    `<section class="card padded list audit-list">${events.length ? events.map((event) => `<button type="button" class="row operation-row${event.event_id === id ? ' active' : ''}" data-open="${e(event.event_id)}" data-row-id="${e(event.event_id)}">
      <span class="normal" aria-hidden="true">◇</span><span class="operation-info"><strong>${e(t(actions[event.action] ?? event.action))}</strong><span class="operation-state">${time(event.occurred_at)}</span><small>${e(event.actor)} · ${e(event.target_id)}</small></span></button>`).join('') : empty(t('記録された操作がありません。'))}</section>`;
  if (id) {
    const event = events.find((entry) => entry.event_id === id);
    if (event) {
      showDetail({ label: t('監査ログ'), id: event.event_id, title: t(actions[event.action] ?? event.action), body: auditPanel(event) });
    } else {
      showDetail({
        label: t('監査ログ'), id, title: t('監査イベント'),
        body: `<div class="card padded"><p>${e(t('このイベントは直近100件に含まれていません。対象の詳細または権限棚卸しから確認してください。'))}</p>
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
