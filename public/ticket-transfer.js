import { api, dom, notify, openDialog, sessionExpired, state } from './core.js';
import { submit } from './submit.js';
import { number, t } from './ui.js';
import { handoverForm, linkDialog, say, unlinkForm } from './views/ticket-transfer.js';

function bind(id,run) {
  const form=dom.dialog.querySelector('#'+id);
  form.addEventListener('submit',event=>{
    event.preventDefault();
    event.stopPropagation();
    run(form);
  });
  return form;
}

// Each dialog is tied to the ticket that opened it. Never apply a stored
// decision to the next selected ticket or silently take a newer version.
export async function openTransfer(name,button,ticket,done) {
  const signal=state.signal;
  const current=()=>!signal.aborted && state.current===ticket;
  const path='tickets/'+ticket.id;
  const failure=error=>{
    if (!current()) return;
    if (error.status===401) return sessionExpired();
    notify(error.message);
  };
  const save=(form,method,action,body,move=false)=>{
    if (!current()) return;
    submit(form,path+'/'+action,method,{version:ticket.version,...body},()=>{
      if (!current()) return;
      dom.dialog.close();
      return done(move);
    });
  };
  if (name==='handover-ticket') {
    button.disabled=true;
    try {
      const data=await api(path+'/handover',{signal});
      if (!current() || !button.isConnected) return;
      if (data.ticket.version!==ticket.version) return notify(t('内容が更新されたか、操作が競合しました。最新の状態を確認してください。'));
      openDialog(say('移管・引継ぎ','Transfer or hand over'),handoverForm(data));
      const form=bind('ticket-handover',form=>{
        const destination=form.elements.destination.value;
        const move=destination.startsWith('group:');
        const id=destination.slice(6);
        save(form,'POST','handover',{groupId:move?id:ticket.group_id,assigneeId:move?null:id,note:form.elements.note.value},move);
      });
      form.elements.destination.addEventListener('change',()=>{
        const target=form.elements.destination.value;
        form.querySelector('[data-transfer-hint]').textContent=!target ? '' : target.startsWith('group:')
          ? say('未割当のオープンに戻り、移管先で再受付します。移管後は閲覧できなくなる場合があります。',
            'The receiving team will pick up this unassigned, open ticket. You may lose access.')
          : say('同じグループ内で担当者を変更します。確認待ちとSLAの計時状態は維持されます。',
            'Change the assignee within this team and keep the current wait and SLA clock.');
      });
    } catch (error) { failure(error); } finally { button.disabled=false; }
    return;
  }
  if (name==='unlink-ticket') {
    const other=ticket.related.find(row=>row.id===button.dataset.id);
    if (!other) return;
    openDialog(say('関連付けの解除','Remove link'),unlinkForm(other));
    bind('ticket-unlink',form=>save(form,'DELETE','related',{ticketId:other.id,relatedVersion:other.version,linkId:other.linkId}));
    return;
  }
  openDialog(say('チケットを関連付ける','Link a ticket'),linkDialog());
  let sequence=0;
  let choices=[];
  const link=bind('ticket-link',form=>{
    const other=choices.find(row=>row.id===form.elements.target.value);
    if (other) save(form,'POST','related',{ticketId:other.id,relatedVersion:other.version});
  });
  const search=bind('ticket-link-search',()=>void load());
  async function load() {
    const seq=++sequence;
    const hint=link.querySelector('[data-link-hint]');
    const select=link.elements.target;
    choices=[];
    select.replaceChildren();
    select.disabled=link.querySelector('button').disabled=true;
    hint.textContent=say('検索中…','Searching…');
    try {
      const data=await api(path+'/related?'+new URLSearchParams({q:search.elements.q.value.trim()}),{signal});
      if (!current() || seq!==sequence || !link.isConnected) return;
      if (data.version!==ticket.version) {
        hint.textContent=t('内容が更新されたか、操作が競合しました。最新の状態を確認してください。');
        return;
      }
      choices=data.tickets;
      hint.textContent=choices.length ? say('双方の担当者権限がある案件を最大30件表示します。','Up to 30 tickets you can manage are shown.')
        : say('関連付けられる案件がありません。','No eligible tickets found.');
      select.add(new Option(say('選択してください','Choose a ticket'),''));
      for (const row of choices) select.add(new Option(number(row.number,row.kind)+' · '+row.title,row.id));
      select.disabled=link.querySelector('button').disabled=!choices.length;
    } catch (error) {
      if (seq!==sequence || !link.isConnected) return;
      hint.textContent=error.message;
      if (error.status===401) failure(error);
    }
  }
  await load();
}
