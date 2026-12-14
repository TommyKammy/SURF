import { escape as e, isEnglish } from '../ui.js';
import { errorSlot } from './common.js';

const copy = (ja,en) => isEnglish() ? en : ja;

export function dialogueConsent(provider) {
  const note = provider==='local' ? copy('外部AIには送信しません。','No external AI is used.')
    : copy('回答も上記の外部AIによる判定に含めます。','Your answers are included in the external check described above.');
  return `<div class="assist-consent" data-dialogue-consent hidden>
    <label class="check"><input type="checkbox" autocomplete="off" name="dialogue" value="yes" disabled aria-describedby="dialogue-note">
    ${copy('情報が足りない場合は追加質問を受け取る（任意）','Allow follow-up questions if needed (optional)')}</label>
    <p class="muted" id="dialogue-note">${copy('チケット画面で30分以内に最大2問。回答と試した手順を担当者と共有します。','Up to two questions on the ticket within 30 minutes. Staff can see your answers and attempted steps.')} ${note}</p></div>`;
}

export function policyQuestionConsent() {
  return `<div class="assist-consent" data-policy-question-consent>
    <label class="check"><input type="checkbox" name="policyQuestion" value="yes" autocomplete="off" aria-describedby="policy-question-note">
      ${copy('規程の検索に必要な確認質問を受け取る（任意）','Allow a question to help find a policy (optional)')}</label>
    <p class="muted" id="policy-question-note">${copy('候補があるときだけ、このチケットで1問お聞きします。回答は担当者と共有し、外部AIには送りません。','You may see one question on this ticket. Your answer is shared with staff and stays out of external AI services.')}</p></div>`;
}

export function policyQuestionPanel(ticket,user) {
  const q=ticket.policy_question;
  const owner=user?.role==='requester' && user.id===ticket.requester_id;
  if(!q || (!owner && !ticket.can_manage)) return '';
  if(q.state==='pending') return `<p class="muted" role="status">${copy('関連する規程を検索しています。','Checking for relevant policies.')}</p>`;
  const ask=q.state==='asking' && owner;
  const topic=e(q.topic || '');
  const history=q.state==='waiting'
    ? copy('依頼者に確認中です。回答を待たずに対応できます。','We asked the requester for clarification. You can proceed at any time.')
    : q.state==='human'
    ? copy('担当者への相談を希望しました。','Human help requested.')
    : owner ? copy(`「${topic}」について担当者が確認します。`,`Staff will review your question about “${topic}”.`)
    : copy(`依頼者が「${topic}」についての質問だと確認しました。`,`The requester confirmed the topic “${topic}”.`);
  return `<section class="assist-dialogue" aria-label="SURF Assist" data-policy-question="${e(q.state)}">
    <h3>${copy('規程に関する確認','Policy clarification')}</h3>
    ${ask ? `<form id="policy-question" data-token="${e(q.token)}">
      <p id="policy-topic">${copy(`「${topic}」についてのお問い合わせですか？`,`Are you asking about “${topic}”?`)}</p>
      <small class="muted">${copy('回答は担当者と共有します。返信は担当者が内容を確認してから届きます。','Your answer goes to staff for review before they reply.')}</small>
      ${errorSlot}
      <div class="assist-row" role="group" aria-labelledby="policy-topic">
        <button class="button primary" name="answer" value="confirmed">${copy('はい、合っています','Yes, that’s right')}</button>
        <button class="button secondary" name="answer" value="human">${copy('いいえ、担当者に相談','No, ask a person')}</button>
      </div></form>` : `<p role="status">${history}</p>`}
  </section>`;
}

export function dialoguePanel(ticket,user) {
  const d=ticket.assist_dialog;
  if (!d) return '';
  const owner=user?.role==='requester' && user.id===ticket.requester_id;
  if (!owner && !ticket.can_manage) return '';
  const ask=owner && d.state==='asking';
  const service=key=>key==='service';
  const question=service(d.question) ? copy('どのアプリやサービスで起きましたか？','Which app or service is affected?')
    : copy('どんな操作で、どのエラーや症状が出ましたか？','What were you doing? Include the error code or symptom.');
  const history=d.turns.map(turn=>`<div>
    ${turn.answer ? `<strong>${service(turn.question)?copy('対象','Service'):copy('症状','Symptom')}</strong>　${e(turn.answer)}` : ''}
    ${turn.tried ? `<p><strong>${copy('試した手順（本人申告）','Tried by requester')}</strong>　${e(turn.tried)}</p>` : ''}
  </div>`).join('');
  const outcome=ticket.assist_followup?.outcome;
  const status=d.state==='asking' ? copy('依頼者に確認中','Waiting for clarification')
    : d.state==='checking' ? copy('手順を確認中です。','Checking for a procedure.')
    : d.state==='answered' ? copy('案内した記事','Suggested article')+' v'+d.articleVersion+' · '+
      (outcome==='unresolved'?copy('未解決・有人対応を希望','Unresolved, human help requested')
        : outcome==='resolved'?copy('解決の申告あり','Reported resolved'):copy('結果の申告なし','No outcome reported'))
    : d.reason==='restricted'?copy('安全のため今回の入力は保存せず、自動案内を終了しました。担当者にご相談ください。','For safety, this entry was withheld. Please continue with staff.')
    : d.reason==='requested'?copy('担当者への相談を受け付けました。','Human help requested.')
    : d.reason==='tried'?copy('試した手順を担当者に共有しました。','Attempted steps shared with staff.')
    : copy('自動案内を終了しました。以降は担当者が対応します。','Automatic help ended. Staff can continue here.');
  return `<section class="assist-dialogue" aria-label="SURF Assist">
    <div class="assist-row"><h3>${owner?'SURF Assist':copy('一次対応の引き継ぎ','First-line summary')}</h3>
    ${ask ? `<span class="muted">${copy('質問','Question')} ${d.step} / 2</span>` : ''}</div>
    ${!owner ? `<p><strong>${copy('相談内容','Issue')}</strong>　${e(ticket.title)}</p>` : ''}
    ${history}
    ${d.state==='human' || outcome==='unresolved' ? `<p><strong>${copy('現在の担当','Current team')}</strong>　${e(ticket.group_name)}</p>` : ''}
    ${ask ? `<form id="assist-dialog" data-step="${d.step}">
      <label>${question}<input name="answer" maxlength="160" autocomplete="off" required aria-describedby="assist-safety"></label>
      <small class="muted" id="assist-safety">${copy('個人情報やパスワードは入力しないでください。','Omit personal information and passwords.')}
      ${d.provider==='local'?'':copy('回答は外部AIによる判定に使う場合があります。','External AI may check your answer.')}</small>
      <label>${copy('試した手順（記入すると有人対応へ）','Steps tried (enter to request human help)')}<input name="tried" maxlength="240" autocomplete="off"></label>
      ${errorSlot}
      <div class="assist-row" role="group"><button class="button primary" name="action" value="answer">${copy('回答を送る','Send answer')}</button>
      <button class="button secondary" name="action" value="human" formnovalidate>${copy('担当者に相談する','Ask a person')}</button></div>
    </form>` : `<p class="muted" role="status">${e(status)}</p>`}
  </section>`;
}
