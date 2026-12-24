import { authorizationKey } from '../tickets-cache.js';
import { api, dom, errorMessage, openDialog, setHash, state } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, icon, isEnglish, levels, number, options, time } from '../ui.js';
import { empty, errorSlot } from '../views/common.js';

const label = (ja,en) => isEnglish() ? en : ja;
const path = 'incident-proposals';
const when = ms => time(new Date(ms).toISOString());
const back = () => `<button type="button" class="button secondary" data-back>${label('一覧に戻る','Back to queue')}</button>`;
const summary = p => `<div class="proposal-meta"><strong>${e(p.company)} · ${e(p.groupName)}</strong>
  <span>${e(p.source)} / ${e(p.externalRef)} · v${p.version}</span>
  ${p.targets?.length || p.rejectOnly ? '' : `<span>${label('依頼者','Requester')} · ${e(p.requester)}
    ${p.onBehalfOf ? e([p.onBehalfOf,p.department].filter(Boolean).join(' · ')) : '('+label('自分','me')+')'}</span>`}</div>`;

function pendingRows(items) {
  const groups=new Map();
  for (const p of items) {
    if (!groups.has(p.clusterId)) groups.set(p.clusterId,[]);
    groups.get(p.clusterId).push(p);
  }
  return [...groups.values()].map(rows=>{
    const first=rows[0],total=first.similarCount;
    const buttons=rows.map(p=>`<button type="button" class="row" data-proposal="${e(p.id)}">
      ${icon('tickets')}<span><strong>${e(total>1?p.externalRef:p.title)}</strong>
      ${total>1?'':`<small>${e(p.groupName)} · ${e(p.source)} / ${e(p.externalRef)}</small>`}
      <small>${label('影響度','Impact')} ${e(p.impact)} · ${label('緊急度','Urgency')} ${e(p.urgency)}</small>
      <small>${label('確認期限','Expires')} · ${when(p.expiresAt)}</small></span><span aria-hidden="true">›</span>
    </button>`).join('');
    if (total===1) return buttons;
    const earliest=rows.reduce((a,b)=>b.expiresAt<a.expiresAt?b:a);
    const collapsed=groups.size>1 && rows.length>3;
    return `<details ${collapsed?'':'open'} data-proposal-group>
      <summary><strong>${e(first.title)}</strong> · ${label('同じ件名と区分が'+total+'件',total+' with the same title and issue type')}
      ${collapsed?`<small>${label('ページ内の最大影響度','Highest impact on page')} ${Math.max(...rows.map(r=>r.impact))} · ${label('最大緊急度','Highest urgency')} ${Math.max(...rows.map(r=>r.urgency))}</small>`:''}
      <small>${label('ページ内の最短確認期限','Earliest expiry on page')} · ${when(earliest.expiresAt)}</small>
      <small>${e(first.groupName)} · ${e(first.source)} · ${label('外部参照ごとに確認','Review each reference separately')}
      ${rows.length<total?label('（このページは'+rows.length+'件）','('+rows.length+' on this page)'):''}</small></summary>
      ${buttons}</details>`;
  }).join('');
}

export function openProposalDesk() {
  const { dialog,dialogContent } = dom;
  const { signal,user } = state;
  let page = 0, history = false;
  const active = form => form.isConnected && dialog.open && !signal.aborted && authorizationKey(user)===authorizationKey(state.user);
  function show(title,body) {
    openDialog(title,`<form class="form-stack proposal-desk">${body}${errorSlot}</form>`);
    const form = dialogContent.querySelector('.proposal-desk');
    form.onsubmit = ev => { ev.preventDefault(); ev.stopPropagation(); };
    form.querySelector('[data-back]')?.addEventListener('click',()=>list());
    dialog.scrollTop=0;
    form.querySelector('input,button:not([disabled])')?.focus({preventScroll:true});
    return form;
  }
  async function load(url,display) {
    const form=show(label('起票候補','Incident proposals'),`<p role="status">${label('読込中…','Loading…')}</p>`);
    try {
      const data=await api(url,{signal});
      if (active(form)) display(data);
    } catch (error) {
      if (active(form)) show(label('再確認が必要です','Refresh required'),`<p role="alert">${e(errorMessage(error))}</p>${back()}`);
    }
  }
  function list() {
    load(path+'?offset='+page*20+(history?'&history=1':''),({items,more,paused})=>{
      // A decision here or on another desk can remove the entire page.
      if (page>0 && !items.length) {
        page=0;
        return list();
      }
      const states={created:label('起票済み','Created'),expired:label('期限切れ','Expired'),rejected:label('却下','Rejected')};
      const decisions=items.map(p=>`<div class="row">${icon('tickets')}<span><strong>${states[p.status]}</strong>
        <small>${e(p.source)} / ${e(p.externalRef)}</small></span>
        ${p.ticketId?`<button class="button secondary" type="button" data-ticket="${e(p.ticketId)}">${e(number(p.number))}</button>`:''}</div>`).join('');
      const form=show(label('起票候補','Incident proposals'),`
        ${paused?`<strong>${label('新規受付を停止中です。受領済みの候補は処理できます。','Intake paused. Existing proposals remain available.')}</strong>`:''}
        <div class="form-actions"><button class="button secondary" type="button" data-history>
          ${history?label('確認待ちに戻る','Back to pending'):label('処理履歴','Decision history')}</button></div>
        <p class="muted">${history?label('処理履歴 · 現在参照できる案件のみ開けます。','Decision history · Only accessible tickets can be opened.'):
          label('確認待ちの候補です。起票を確定すると担当割当・通知・SLAが始まります。','Pending review. Assignment, notifications and SLA start on creation.')}</p>
        <div class="list">${history ? decisions || empty(label('処理履歴はありません','No decisions')) : pendingRows(items) || empty(label('確認待ちの候補はありません','No pending proposals'))}</div>
        <div class="form-actions">
        ${page?`<button class="button secondary" type="button" data-page="-1">${label('前へ','Previous')}</button>`:''}
        <button class="button secondary" type="button" data-page="0">${label('更新','Refresh')}</button>
        ${more?`<button class="button secondary" type="button" data-page="1">${label('次へ','Next')}</button>`:''}</div>`);
      form.querySelector('[data-history]').onclick=()=>{ history=!history;page=0;list(); };
      for (const button of form.querySelectorAll('[data-ticket]')) button.onclick=()=>{
        dialog.close();
        setHash('#tickets?id='+encodeURIComponent(button.dataset.ticket));
      };
      for (const button of form.querySelectorAll('[data-proposal]')) button.onclick=()=>load(path+'/'+button.dataset.proposal,edit);
      for (const button of form.querySelectorAll('[data-page]')) button.onclick=()=>{ page+=Number(button.dataset.page);list(); };
    });
  }
  function edit(p,selected) {
    const choices=p.maxLevel===4 ? {...levels,4:label('緊急','Urgent')} : levels;
    const needsLevel=p.body.impact>p.maxLevel || p.body.urgency>p.maxLevel;
    const levelField=(name,title)=>{
      const value=p.body[name],obsolete=value>p.maxLevel;
      const prompt=obsolete ? label('選び直してください','Choose a new level') : undefined;
      return `<label>${title}${obsolete ? ` · ${label('以前の値','Previous level')} ${e(value)}` : ''}
        <select name="${name}" required>${options(choices,value,prompt)}</select></label>`;
    };
    const paths=[[]];
    for (const [top,branches] of Object.entries(p.reclassify?.tree ?? {})) {
      if (!Object.keys(branches).length) paths.push([top]);
      for (const [branch,items] of Object.entries(branches)) {
        if (!items.length) paths.push([top,branch]);
        for (const item of items) paths.push([top,branch,item]);
      }
    }
    const previous=[p.body.classification,p.body.subcategory,p.body.item].filter(Boolean).join(' › ');
    const form=show(label('起票内容の確認','Review incident'),`${summary(p)}
      ${p.targets?.length ? `<label>${label('確認した依頼者','Verified requester')}
        <select name="onBehalfOf">
          <option value="">${e(p.requester)} · ${label('自分','me')}</option>
          ${p.targets.map(person=>`<option value="${e(person.id)}" ${selected===person.id?'selected':''}>${e([person.name,person.id,person.department].filter(Boolean).join(' · '))}</option>`).join('')}
        </select>
        <small class="muted">${label('本人を確認できた場合だけ代理起票してください。確定後はこの依頼者の通知設定を使います。',
          'Only select another person after verifying their identity. Notification rules will apply to that requester.')}</small>
      </label>` : ''}
      ${p.reclassify ? `<p role="status">${label('受付分類が変更されました。以前の分類','Classification changed. Previous selection')} · ${e(previous || label('未分類','None'))}</p>
        <label>${label('現在の分類','Current classification')}<select name="path" required>
          <option value="">${label('選択してください','Choose a classification')}</option>
          ${paths.map((path,i)=>`<option value="${i}">${e(path.join(' › ') || label('分類なし','None'))}</option>`).join('')}
        </select></label>` : ''}
      <label>${label('件名','Subject')}<input name="title" maxlength="140" required value="${e(p.body.title)}"></label>
      <label>${label('詳細','Description')}<textarea name="description" rows="5" maxlength="8000" required>${e(p.body.description)}</textarea></label>
      <div class="form-grid">
        ${levelField('impact',label('影響度','Impact'))}
        ${levelField('urgency',label('緊急度','Urgency'))}
      </div>
      <p class="muted">${label('次へ進むと修正内容を保存します。まだ起票されません。','Continue to save edits and preview. The ticket is not created yet.')}</p>
      <div class="form-actions">${back()}
        ${needsLevel ? `<button type="button" class="button secondary" data-review-rejection>${label('変更せずに却下の確認へ','Review rejection without edits')}</button>` : ''}
        <button type="submit" class="button primary">${label('保存して確認','Save and review')}</button></div>`);
    if (needsLevel) form.querySelector('[data-review-rejection]').onclick=()=>{
      submit(form,path+'/'+p.id+'/review','POST',{version:p.version,rejectOnly:true},
        result=>{ if (active(form)) confirm(result); });
    };
    form.addEventListener('submit',()=>{
      const data=Object.fromEntries(new FormData(form));
      if (!data.onBehalfOf) delete data.onBehalfOf;
      if (p.reclassify) {
        data.intakeVersion=p.reclassify.version;
        data.path=paths[Number(data.path)];
      }
      submit(form,path+'/'+p.id+'/review','POST',{...data,impact:Number(data.impact),urgency:Number(data.urgency),version:p.version},
        result=>{ if (active(form)) confirm(result); });
    });
  }
  function confirm(p) {
    const b=p.body;
    const more=p.moreRelated;
    const listFilter=more && new URLSearchParams({kind:'incident',groupId:more.groupId,category:more.category});
    const form=show(p.rejectOnly ? label('却下の確認','Confirm rejection') : label('起票の最終確認','Confirm incident'),`${summary(p)}
      <section class="card padded"><h3>${e(b.title)}</h3><p class="proposal-description">${e(b.description)}</p>
        <p>${[isEnglish()?b.topic:p.topicLabel,b.application,b.classification,b.subcategory,b.item].filter(Boolean).map(e).join(' › ')}</p>
        <p class="muted">${label('影響度','Impact')} ${b.impact} · ${label('緊急度','Urgency')} ${b.urgency}</p></section>
      <div><strong>${label('同じ窓口・カテゴリの未解決案件（同じ件名の新着を優先、最大5件）','Active tickets in this team and category (newest same-title tickets first, up to 5)')}</strong>
        ${p.related.map(r=>`<p><a href="#ticket/${e(r.id)}" target="_blank" rel="noopener" data-related-incident>${e(number(r.number))} · ${e(r.title)}</a>
          ${r.sameTitle?`<strong class="ticket-label">${label('同じ件名','Same title')}</strong>`:''}
          ${r.sameRequester?`<strong class="ticket-label">${label('同じ依頼者','Same requester')}</strong>`:''}</p>`).join('') || `<p class="muted">${label('該当なし','No matches')}</p>`}
        ${more ? `<p data-related-overflow>${label('ほかに未解決案件が'+more.remaining+'件あります。',more.remaining+' more active ticket(s). ')}
          <a href="#tickets?${e(listFilter.toString())}" target="_blank" rel="noopener">${label('同じ窓口・カテゴリの一覧を開く','Open team and category list')}</a></p>` : ''}</div>
      ${p.rejectOnly ? `<p>${label('保存済みの値のまま却下します。起票は行いません。','Reject the saved proposal without creating a ticket.')}</p>` : `<p>${label('起票後、依頼者・受付グループ・割当先を対象に通常の通知規則を適用します。','Normal notification rules apply to the requester, team and assignee.')}
        ${p.guidance?e(label(p.guidance+'の案内も送信されます。','Guidance for '+p.guidance+' is also queued.')):''}</p>`}
      <p class="muted">${label('この確認の有効期限','Review expires')} · ${when(p.reviewUntil)}</p>
      <div class="form-actions">${back()}<button type="button" class="button secondary" data-edit>${label('修正','Edit')}</button>
        <button class="button secondary" type="submit" value="reject">${label('却下','Reject')}</button>
        ${p.rejectOnly ? '' : `<button class="button primary" type="submit" value="accept">${p.onBehalfOf ? label('この依頼者で代理起票','Create on behalf of requester') : label('自分を依頼者として起票','Create as requester')}</button>`}</div>`);
    form.querySelector('[data-edit]').onclick=()=>load(path+'/'+p.id,data=>edit(data,p.onBehalfOf));
    form.addEventListener('submit',ev=>{
      const action=ev.submitter?.value;
      if (!['accept','reject'].includes(action)) return;
      submit(form,path+'/'+p.id+'/'+action,'POST',{version:p.version,reviewId:p.reviewId}, result=>{
        if (!active(form)) return;
        if (action==='reject') return list();
        dialog.close();
        setHash('#tickets?id='+encodeURIComponent(result.targetId));
      });
    });
  }
  list();
}
