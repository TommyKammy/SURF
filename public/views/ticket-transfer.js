import { escape as e, isEnglish, number } from '../ui.js';
import { errorSlot } from './common.js';

export const say = (ja,en) => isEnglish() ? en : ja;
const ref = row => number(row.number,row.kind) + ' · ' + row.title;
const option = (id,name) => `<option value="${e(id)}">${e(name)}</option>`;
const submitButton = text => `<div class="form-actions"><button class="button primary" type="submit">${text}</button></div>`;

export function transferControls(ticket,user) {
  if (!ticket.can_manage || !Array.isArray(ticket.related)) return '';
  const move = ticket.incident_state && ['open','pending'].includes(ticket.status);
  const buttons = `${move ? `<button class="button secondary" type="button" data-action="handover-ticket">${say('移管・引継ぎ','Transfer or hand over')}</button>` : ''}
    <button class="button secondary" type="button" data-action="related-ticket">${say('チケットを関連付ける','Link a ticket')}</button>`;
  return `<h3 data-ticket-transfer>${say('関連チケット','Related tickets')}</h3>
    ${ticket.related.length ? `<ul class="article-links" data-ticket-transfer>${ticket.related.map(other =>
      `<li><a href="#ticket/${e(other.id)}">${e(ref(other))}</a>
      ${user?.role==='admin' ? `<button type="button" class="button secondary" data-action="unlink-ticket" data-id="${e(other.id)}"
        aria-label="${say('関連付けを解除','Unlink')} ${e(number(other.number,other.kind))}">${say('解除','Unlink')}</button>` : ''}</li>`).join('')}</ul>` : ''}
    <div class="tools" data-ticket-transfer>${buttons}</div>`;
}

export function handoverForm(data) {
  return `<form id="ticket-handover" class="form-stack">
    <label>${say('引継ぎ先','Destination')}
      <select name="destination" required>
        ${option('',say('選択してください','Choose a destination'))}
        ${data.agents.length ? `<optgroup label="${say('同じグループの担当者','Current team')}">
          ${data.agents.map(row=>option('agent:'+row.id,row.name)).join('')}</optgroup>` : ''}
        ${data.groups.length ? `<optgroup label="${say('別のグループへ移管','Transfer to another team')}">
          ${data.groups.map(row=>option('group:'+row.id,row.name)).join('')}</optgroup>` : ''}
      </select></label>
    <div class="muted" role="status" data-transfer-hint></div>
    <label>${say('引継ぎメモ（任意）','Handover note (optional)')}
      <textarea name="note" rows="4" maxlength="8000"></textarea></label>
    <small class="muted">${say('内部メモは移管先の担当者と管理者が閲覧できます。依頼者には公開されません。',
      'Only authorized staff and administrators can read internal notes. The requester cannot see them.')}</small>
    ${errorSlot}${submitButton(say('引き継ぐ','Confirm handover'))}
  </form>`;
}

export function linkDialog() {
  return `<form id="ticket-link-search" class="form-stack">
      <label>${say('件名またはチケット番号','Subject or ticket number')}<input type="search" name="q" maxlength="80"></label>
      <button class="button secondary" type="submit">${say('検索','Search')}</button>
    </form>
    <form id="ticket-link" class="form-stack">
      <label>${say('関連先','Related ticket')}<select name="target" required></select></label>
      <small class="muted">${say('新受付の案件では、関連先が完結またはクローズするまで、この案件を完結できません。',
        'For new intake tickets, the linked target must be resolved or closed before you can resolve this ticket.')}</small>
      <small class="muted" data-link-hint role="status"></small>
      ${errorSlot}${submitButton(say('関連付ける','Link tickets'))}
    </form>`;
}

export function unlinkForm(row) {
  return `<form class="form-stack" id="ticket-unlink">
    <p>${e(ref(row))}</p>
    <p>${say('両方のチケットから関連付けを解除します。チケット自体は残ります。','Remove the link from both tickets and keep both records.')}</p>
    ${errorSlot}${submitButton(say('関連付けを解除','Remove link'))}
  </form>`;
}
