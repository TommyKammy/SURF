import {escape as e, isEnglish, number, time} from '../ui.js';
import {ticketBadge} from './incident-status.js';

const text=(ja,en)=>isEnglish()?en:ja;
const incidentNumbers=value=>new Set(Array.from(value.matchAll(/\binc[- ]?(\d+)(?!\d)/g),match=>Number(match[1])));
const normalize=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();

// Never infer the recipient or post on a match. An explicit incident number
// takes precedence, including when that number isn't in the recent list.
export function teamsMatches(cases,description,title) {
  const input=normalize(description+' '+title);
  const labels=incidentNumbers(input);
  if (labels.size) return cases.filter(item=>labels.has(item.number));
  const terms=new Set(input.match(/[a-z][a-z0-9._-]{2,}|[ァ-ヺー]{3,}|[一-龠]{2,}/gu));
  return cases.map(item=>{
    const name=normalize(item.title);
    const exact=name && (normalize(title)===name || normalize(description)===name);
    const score=exact ? 100 : name.length>=4 && input.includes(name) ? 50 :
      [...terms].filter(term=>name.includes(term)).length;
    return {item,score};
  }).filter(row=>row.score).sort((a,b)=>b.score-a.score).map(row=>row.item);
}

export function teamsNotice(ticket) {
  const notice=ticket.channelThreads?.teamsNotice;
  if (!notice) return '';
  const body=notice.replace('#tickets?id='+ticket.id,'').trim();
  return `<p class="muted" data-teams-notice><strong>${text('Teams（模擬）へ配送済みの最新通知','Latest delivered Teams notice (demo)')}</strong>
    ${e(body || number(ticket.number,ticket.kind))}</p>`;
}

// A lost acknowledgement must replay both the inbound ID and the original
// case version, even when reloading shows the version produced by that reply.
// Persist no extra message text. A different case or edit is its own intent.
async function replyKey(channelCompany,userId,channel,caseId,body) {
  const bytes=new TextEncoder().encode(JSON.stringify([channelCompany,userId,channel,caseId,body]));
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return 'surf.teams.pending.'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}

// Viewing a delivered message is another way to confirm a lost response.
// Never retire a different attempt merely because the text is identical.
export async function acknowledgeTeamsReply(user,caseId,reply) {
  if (!reply.teamsReceipt || user?.role!=='requester' || !user.company) return;
  try {
    const key=await replyKey(user.company,user.id,'teams',caseId,reply.body);
    const saved=localStorage.getItem(key);
    if (saved && JSON.parse(saved).messageId===reply.teamsReceipt) localStorage.removeItem(key);
  } catch { /* If storage is unavailable, retain the server replay protection. */ }
}

async function pendingTeamsReply(userId,review) {
  const {channelCompany,channel,caseId,body,version}=review;
  const key=await replyKey(channelCompany,userId,channel,caseId,body);
  const saved=localStorage.getItem(key);
  const record=saved || JSON.stringify({messageId:crypto.randomUUID(),version});
  const original=JSON.parse(record);
  if (!saved) localStorage.setItem(key,record);
  return {
    payload:{channelCompany,channel,body,messageId:original.messageId,inReplyTo:`case:${caseId}:${original.version}`},
    clear() {
      if (localStorage.getItem(key)===record) localStorage.removeItem(key);
    },
  };
}

export function bindTeamsCases(form,{load,open,send,current,userId}) {
  const fields=form.elements;
  const panel=document.createElement('section');
  panel.className='teams-cases';
  panel.dataset.teamsCases='';
  panel.hidden=true;
  fields.channel.closest('label').after(panel);
  const create=form.querySelector('button[type=submit]');
  const enabled=()=>fields.channel.value==='teams' && fields.kind.value==='incident' && current();
  const message=()=>fields.description.value.trim();
  let generation=0, cases=[], review=null, replying=false;
  const button=(name,label,style='secondary')=>`<button type="button" class="button ${style}" data-teams-${name}>${label}</button>`;
  const newTicket=()=>replying ? button('new',text('別件として新規入力に戻る','Return to new ticket form')) : '';
  // Discarding a stale preview does not change the user's intent to reply.
  function replyMode(active) {
    replying=active;
    create.hidden=active;
    create.disabled=active;
  }
  const heading=item=>`<strong>${number(item.number)} · ${e(item.title)}</strong>
    <div class="assist-row">${ticketBadge({...item,requester_view:true})}<small class="muted">${time(item.updated_at)}</small></div>`;

  const canReply=item=>['open','pending'].includes(item.status) && !['resolved','closed'].includes(item.incident_state);
  function render() {
    review=null;
    if (!enabled() || !cases.length) return;
    const matched=teamsMatches(cases,message(),fields.title.value);
    if (!matched.length && incidentNumbers(normalize(message()+' '+fields.title.value)).size) {
      panel.innerHTML=text('直近20件に指定の番号がありません。チケット一覧で確認してください。',
        'No matching number among your last 20 tickets. Check the ticket list.')+button('refresh',text('更新','Refresh'))+newTicket();
      return;
    }
    const entries=matched.length ? matched : [...cases];
    entries.sort((a,b)=>Number(canReply(b))-Number(canReply(a)));
    const title=matched.length ? text('同じ問い合わせですか？','Is this the same issue?') :
      text('最近の問い合わせ','Your recent tickets');
    panel.innerHTML=`<div class="assist-row"><strong>${title}</strong>${button('refresh',text('更新','Refresh'))}</div>
      ${newTicket() || `<small class="muted">${text('進捗だけなら案件を開いてください。別件の場合は下のフォームから新規送信できます。',
        'Open a ticket to check progress. For a different issue, submit the form below.')}</small>`}
      ${entries.slice(0,3).map(item=>`<div data-case="${e(item.id)}">${heading(item)}
        <div class="assist-row">${button('open',text('進捗・回答を見る','View progress and replies'))}
        ${canReply(item) && message() ? button('review',text('詳細を追記する','Add details')) : ''}</div>
      </div>`).join('')}`;
  }

  async function refresh() {
    const request=++generation;
    review=null;
    cases=[];
    panel.hidden=!enabled();
    panel.replaceChildren();
    if (panel.hidden) return replyMode(false);
    panel.textContent=text('問い合わせを確認中…','Checking tickets…');
    try {
      const result=await load();
      if (request!==generation || !enabled()) return;
      cases=result.cases;
      if (cases.length) render();
      else if (replying) panel.innerHTML=text('最近の問い合わせはありません。','No recent tickets.')+newTicket();
      else panel.hidden=true;
    } catch {
      if (request!==generation || !enabled()) return;
      panel.innerHTML=text('進捗を取得できませんでした。','Could not load progress.')+button('refresh',text('再試行','Retry'))+newTicket();
    }
  }

  panel.addEventListener('click',async event=>{
    const target=event.target.closest('button');
    if (!target || !enabled() || form.inert || form.hasAttribute('aria-busy')) return;
    if (target.hasAttribute('data-teams-refresh') || target.hasAttribute('data-teams-new')) {
      const error=form.querySelector('.form-error');
      if (error && panel.querySelector('[data-teams-rejected]')) error.hidden=true;
      if (target.hasAttribute('data-teams-new')) replyMode(false);
      return refresh();
    }
    if (target.hasAttribute('data-teams-back')) return render();
    if (target.hasAttribute('data-teams-confirm')) {
      if (!review || review.body!==message()) return render();
      form.inert=true;
      try {
        const selected=review;
        let attempt;
        try { attempt=await pendingTeamsReply(userId,selected); }
        catch {
          const failure=panel.querySelector('[data-teams-failure]');
          if (failure) {
            failure.hidden=false;
            failure.textContent=text('再送情報を保存できないため送信を中止しました。案件を開いて返信してください。',
              'Could not save retry information. Open the ticket to reply instead.');
          }
          return;
        }
        if (!enabled() || selected!==review || selected.body!==message()) return;
        let rejected;
        const sent=await send(attempt.payload,error=>{
          if ([400,403,404,409].includes(error.status)) {
            rejected=error.status;
            attempt.clear();
          }
        });
        if (sent?.targetId===selected.caseId) attempt.clear();
        if (!sent && enabled() && selected===review) {
          if (rejected) {
            review=null;
            cases=[];
            const notice=rejected===409
              ? text('案件が更新または解決されたため送信を中止しました。最新の状態を確認してください。',
                'The ticket changed or was resolved. Check the latest status before sending.')
              : text('送信できませんでした。入力内容と案件を確認してください。','Reply rejected. Check the message and ticket.');
            panel.innerHTML=`<div role="alert" data-teams-rejected>${notice}</div>`+
              button('refresh',text('案件を更新','Refresh tickets'))+newTicket();
            return;
          }
          panel.querySelector('[data-teams-failure]').hidden=false;
          const error=form.querySelector('.form-error');
          if (error) error.hidden=true;
        }
      } finally {
        // submit() re-enables all form buttons when the request settles.
        create.disabled=replying;
        form.inert=false;
      }
      return;
    }
    const item=cases.find(row=>row.id===target.closest('[data-case]')?.dataset.case);
    if (!item) return;
    if (target.hasAttribute('data-teams-open')) return open(item.id);
    if (!target.hasAttribute('data-teams-review') || !canReply(item) || !message()) return;
    review={channel:'teams',channelCompany:form.dataset.company,body:message(),caseId:item.id,version:item.version};
    replyMode(true);
    panel.innerHTML=`${heading(item)}
      <strong tabindex="-1">${text('この案件に次の内容だけを公開返信します。','Post only this text as a public reply to this ticket.')}</strong>
      <div class="body-text">${e(review.body)}</div>
      <div class="assist-row">${button('back',text('戻る','Back'))}${button('confirm',text('公開返信を送る','Send public reply'),'primary')}</div>
      <div role="alert" data-teams-failure hidden>${text('送信を確認できません。再試行するか、案件を更新して進捗を確認してください。','Could not confirm delivery. Retry or refresh to check progress.')}
       ${button('refresh',text('案件を更新','Refresh tickets'))}</div>`;
    panel.querySelector('[tabindex]').focus();
  });
  // Implicit submission must also stay blocked during edits and retries.
  form.addEventListener('submit',event=>{
    if (replying) { event.preventDefault(); event.stopPropagation(); }
  });
  form.addEventListener('change',event=>{
    if (['channel','kind'].includes(event.target.name)) void refresh();
  });
  form.addEventListener('input',event=>{
    if (['description','title'].includes(event.target.name) && !panel.hidden) render();
  });
}
