import { escape as e, isEnglish, t, time } from '../ui.js';

const copy = (ja,en) => isEnglish() ? en : ja;
const attempts = () => ({
  not_started:copy('まだ試していない','Not tried yet'),
  blocked:copy('途中で進めなくなった','Could not finish the steps'),
  completed:copy('最後まで試したが解決しなかった','Completed the steps without success'),
});

export function attemptPicker() {
  return `<label>${copy('担当者に共有する実施状況（任意）','Progress to share with staff (optional)')}
    <select data-assist-attempt autocomplete="off">
      <option value="">${copy('選択せずに依頼する','Continue without selecting')}</option>
      ${Object.entries(attempts()).map(([id,label])=>`<option value="${id}">${e(label)}</option>`).join('')}
    </select></label>`;
}

export const attemptLabel = id => attempts()[id] || '';

// exchangeFields supplies at most one code point beyond this excerpt.
const excerptLimit=240;
function reportedRecovery(message) {
  // Mixed or uncertain reports stay on the diagnostic path.
  if (/未解決|未復旧|ません|ない|なかった|せず|再発|再度|また|まだ|しかし|けれど|ですが|たが|不調|[?？]|\b(?:not|never|no longer|unresolved|still|but|however|recurred|isn['’]t|wasn['’]t|didn['’]t|hasn['’]t)\b/i.test(message)) return false;
  return /(?:復旧|(?:自己)?解決)(?:しました|した|できました|済み)|直りました|\b(?:resolved|working again|fixed)\b/i.test(message);
}

function nextCheck(ticket, follow, dialog) {
  const exchange = follow?.exchange ?? dialog?.exchange;
  if (ticket.priority <= 2 || ticket.outage_id) return copy('影響範囲と初動を担当者が確認してください。','Review the impact and immediate response with staff.');
  if (dialog?.reason==='restricted') return copy('保存済みの情報から担当者が対応方法を確認してください。','Review the available information with staff.');
  if (ticket.category==='account' ||
      /権限|本人確認|不正|紛失|漏えい|phishing|privilege|access request|permission/i.test(
        [ticket.title,ticket.description,exchange?.requesterReply].join(' '))) {
    return copy('権限や本人確認の手続きが必要か、担当者が判断してください。','Have staff check whether approval or identity verification is required.');
  }
  if (exchange?.lastSpeaker==='staff') return copy('担当者の直近の返信と、対応状況を確認してください。','Check the latest staff response and the current status.');
  if (exchange?.requesterReply && Array.from(exchange.requesterReply).length>excerptLimit) {
    return copy('追記の一部を省略しています。会話で全文を読み、現在の症状を確認してください。',
      'This update is shortened. Read the full message in the conversation and check the current symptoms.');
  }
  if (exchange?.requesterReply && reportedRecovery(exchange.requesterReply)) {
    return copy('直近の追記で復旧したかを確認し、対応を終了できるか判断してください。','Check the latest update for recovery before deciding whether to resolve the case.');
  }
  if (dialog?.exchange?.requesterReply) return copy('直近の追記と対話の回答を確認し、不足している点だけを聞いてください。','Review the latest update and dialogue. Ask only about remaining gaps.');
  if (exchange?.requesterReply) return copy('追記にある症状と案内済みの内容を照合し、未確認の点だけを聞いてください。','Compare the update with prior guidance. Ask only about remaining gaps.');
  if (follow?.reopened) return copy('再開の理由と、前回の解決後に変わった点を確認してください。','Check why the case reopened and what changed since resolution.');
  if (follow?.attempt==='not_started') return copy('手順を始める前に必要な準備や支援を確認してください。','Check what help is needed to start.');
  if (follow?.attempt==='blocked') return copy('どの手順で止まり、何が表示されたか確認してください。','Check the step that failed and what appeared on screen.');
  if (follow?.attempt==='completed') {
    return copy('実施済みの手順を繰り返さず、残っている症状と別の原因を調べてください。','Review remaining symptoms and other causes without repeating completed steps.');
  }
  if (dialog?.turns.some(turn=>turn.tried)) {
    return copy('同じ質問を繰り返さず、どこまで進めたかと必要な支援を確認してください。','Check progress and what help is needed without repeating questions already answered.');
  }
  if (follow?.outcome==='unresolved') return copy('案内のどこまで進めたか、結果を確認してください。','Check how far the requester got and what happened.');
  if (follow) return copy('結果は未確認です。初回応答の期限を確認し、解決とみなさないでください。','Check the response deadline. No outcome has been confirmed.');
  return copy('申告済みの内容を確認し、切り分けに足りない情報だけを聞いてください。','Review the recorded details and ask only for missing information.');
}

function excerpt(value) {
  const chars=Array.from(value);
  return e(chars.slice(0,excerptLimit).join('')+(chars.length>excerptLimit?'…':''));
}

// The persisted outcome describes what happened after the automatic reply.
// It is independent of the current assignee and of any later resolution.
export function staffHandoff(ticket, user) {
  if (!ticket.can_manage || !['admin','agent'].includes(user?.role) || ticket.merged) return '';
  const follow=ticket.assist_followup;
  const dialog=ticket.assist_dialog;
  const exchange=follow?.exchange ?? dialog?.exchange;
  if (!exchange && dialog?.state!=='human') return '';
  const terminal=['closed','resolved'].includes(ticket.status);
  const status = follow?.reopened ? t('解決申告後に再オープン')
    : follow?.outcome==='resolved' ? t('自動返信で解決')
    : follow?.outcome==='unresolved' || dialog?.reason==='requested' ? copy('有人対応を希望','Human help requested')
    : !follow && exchange?.requesterReply ? (dialog.reason==='tried'
      ? copy('手順に関する申告・追記あり','Progress and update received') : copy('対話から引き継ぎ・追記あり','Dialogue handoff with update'))
    : follow && exchange?.requesterReply ? copy('追記あり・結果未申告','Update received · No outcome selected')
    : follow?.exchange ? copy('結果の申告なし','No outcome reported')
    : dialog.reason==='tried' ? copy('手順に関する申告あり','Progress reported')
    : copy('自動案内を終了','Automated guidance ended');
  const row=(label,value)=>value ? `<dt>${e(label)}</dt><dd>${value}</dd>` : '';
  const turns=(dialog?.turns || []).map(turn=>
    row(turn.question==='service'?copy('対象','Service'):copy('症状','Symptom'),e(turn.answer))+
    row(copy('試した手順','Tried by requester'),e(turn.tried))).join('');
  const guidance=exchange?.guidance ? excerpt(exchange.guidance) : '';
  const revision=exchange?.articleVersion ? ` <small>${copy('記事','Article')} v${e(exchange.articleVersion)}</small>` : '';
  const progress=attemptLabel(follow?.attempt);
  const issue = exchange?.requesterReply || ticket.description;
  const openIssue = follow?.outcome==='unresolved' && !terminal && !follow.reopened;
  const issueLabel = exchange?.requesterReply && follow?.attempt==='blocked'
    ? copy('手順が止まった後の追記','Update after a blocked step')
    : exchange?.requesterReply ? copy('直近の追記','Latest requester update')
    : openIssue ? copy('未解決の相談（原文）','Unresolved issue (original)')
    : copy('依頼時の状況','Original report');
  const facts = [
    progress ? `<span class="assist-brief-chip"><small>${copy('本人の申告','Reported progress')}</small><strong>${e(progress)}</strong></span>` : '',
    `<span class="assist-brief-chip"><small>${copy('現在の担当','Current owner')}</small><span>${e(ticket.group_name)} · ${e(ticket.assignee || t('未割当'))}</span></span>`,
    terminal ? '' : `<span class="assist-brief-chip"><small>${copy('対応期限','Deadlines')}</small><span data-brief-deadlines>${copy('期限を確認中','Checking deadlines')}</span></span>`,
  ].join('');
  const context = [
    ticket.title ? `<div class="assist-brief-field" data-brief-title><small>${copy('相談内容','Issue')}</small><p>${e(ticket.title)}</p></div>` : '',
    turns ? `<div class="assist-brief-field"><small>${copy('対話の回答','Dialogue')}</small><dl>${turns}</dl></div>` : '',
    guidance ? `<div class="assist-brief-field"><small>${copy('案内済み','Prior guidance')}</small><p>${guidance}${revision}</p></div>` : '',
    issue ? `<div class="assist-brief-field"><small>${e(issueLabel)}</small><p>${excerpt(issue || '')}</p></div>` : '',
  ].join('');
  return `<section class="assist-dialogue assist-brief" data-assist-brief>
    <div class="assist-row assist-brief-head"><h3>${copy('一次対応の引き継ぎ','First-line handoff')}</h3>
      <strong data-brief-status>${e(status)}</strong>
      ${follow?.respondedAt ? `<small>${time(follow.respondedAt)}</small>` : ''}</div>
    ${dialog?.reason==='restricted' ? `<p data-brief-restricted>${copy('保護のため保存されなかった入力があります。機密情報を聞き直さないでください。','Sensitive input was withheld. Do not ask for confidential information.')}</p>` : ''}
    <div class="assist-brief-facts">${facts}</div>
    ${context ? `<div class="assist-brief-context">${context}</div>` : ''}
    ${terminal ? '' : `<p class="assist-brief-next"><small>${copy('次の確認','Next check')}</small><strong data-brief-next>${e(nextCheck(ticket,follow,dialog))}</strong></p>`}
  </section>`;
}
