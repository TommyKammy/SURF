import { badge, escape as e, isEnglish, time } from '../ui.js';

// Agent label, requester label, and their English counterparts.
const labels = {
  open:['オープン','ヘルプデスク受付け待ち','Open','Awaiting help desk review'],
  working:['対応中','ヘルプデスク対応中','In progress','Help desk working on it'],
  waiting_user:['ユーザー確認中','あなたの返信待ちです','Waiting for requester','Waiting for your reply'],
  waiting_vendor:['ベンダー確認中','ヘルプデスク対応中','Waiting for vendor','Help desk working on it'],
  replied:['ユーザー返信あり','ヘルプデスク対応中','Requester replied','Help desk working on it'],
  resolved:['完結済み','このチケットは解決されました','Resolved','Your ticket has been resolved'],
  closed:['クローズ済み','このチケットはクローズされました','Closed','Your ticket has been closed'],
};

const label = (state,requester=false) => labels[state][(isEnglish() ? 2 : 0) + Number(requester)];

const completionReasons = {
  owner:['有効な担当者を指定してください。','Select an active assignee.'],
  category:['カテゴリを選択してください。','Select a category.'],
  tasks:['子チケットと作業の完了条件を確認してください。','Check child tickets and task requirements.'],
  jobs:['未完了の作業があります。','There are unfinished work jobs.'],
  linked:['関連先の完了を確認してください。','Check completion of linked work.'],
};

export function completionNote(ticket,enabled) {
  if (!enabled || !ticket.incident_state || ticket.merged || ticket.status==='closed') return '';
  const en=isEnglish();
  const lines=[];
  const reason=completionReasons[ticket.completion?.reason];
  if (reason) lines.push((en ? 'Before closing: ' : '完結・クローズ条件　')+reason[Number(en)]);
  const start=Date.parse(ticket.state_since);
  const at=hours=>time(new Date(start+hours*3600000).toISOString());
  if (Number.isFinite(start) && ['waiting_user','resolved'].includes(ticket.incident_state)) {
    const waiting=ticket.incident_state==='waiting_user';
    if (ticket.completion) {
      if (waiting) lines.push(ticket.completion.prompted
        ? (en ? '48-hour reminder recorded' : '48時間後の督促を登録済み')
        : (en ? 'Reminder due ' : '督促予定　')+at(48));
      lines.push((en ? 'Eligible to close from ' : '自動クローズ判定　')+at(waiting ? 240 : 48)+' JST');
    } else {
      lines.push(waiting ? (en ? 'Please reply in the portal. Without a reply, this ticket may close after 240 hours.'
        : 'ポータルからご返信ください。返信がない場合、確認開始から240時間後に自動でクローズすることがあります。')
        : (en ? 'If you still need help, reply before the 48-hour closure check.'
          : '完結から48時間後にクローズを判定します。対応が必要な場合はご返信ください。'));
    }
  }
  return lines.length ? `<p class="muted" data-completion-note>${lines.join('<br>')}</p>` : '';
}

export function ticketBadge(ticket) {
  if (!ticket.incident_state) return badge(ticket.status);
  return `<span class="badge ${e(ticket.status)}" data-incident-state><i></i>${e(label(ticket.incident_state,!!ticket.requester_view))}</span>`;
}

export function incidentChoices(ticket, afterReply=false) {
  const current = ticket.incident_state;
  const states = current === 'closed' ? ['closed'] : current === 'resolved'
    ? ['resolved','working','closed'] : ['working','waiting_user','waiting_vendor','resolved'];
  if (!afterReply && !states.includes(current)) states.unshift(current);
  return Object.fromEntries(states.filter(key => !afterReply || key !== current).map(key => [key,label(key)]));
}

export function incidentFilters(requester=false) {
  if (requester) return {received:label('open',true), processing:label('working',true), waiting_user:label('waiting_user',true)};
  return { received:label('open'), working:label('working'), waiting_user:label('waiting_user'),
    waiting_vendor:label('waiting_vendor'), replied:label('replied') };
}
