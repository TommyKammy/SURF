import { authorizationKey } from '../tickets-cache.js';
import { api, dom, errorMessage, openDialog, setHash, state } from '../core.js';
import { submit } from '../submit.js';
import { escape as e, isEnglish, time } from '../ui.js';
import { errorSlot } from '../views/common.js';
import { renderRuntimeFields, refreshRuntimeForm, runtimeRequestPayload } from '../workflow-runtime-ui.js';

const label=(ja,en)=>isEnglish()?en:ja;
const path='request-drafts';
const back=()=>`<button type="button" class="button secondary" data-back>${label('一覧に戻る','Back to list')}</button>`;
const summary=d=>`<div class="proposal-meta"><strong>${e(d.source)} / ${e(d.externalRef)}</strong>
  <span>${e(d.title ?? d.itemId)} · v${d.originalRevision}</span>
  <span>${label('期限','Expires')} ${time(new Date(d.expiresAt).toISOString())}</span></div>`;
const describe=f=>f ? [f.label,f.type,f.required?label('必須','Required'):label('任意','Optional'),
  f.options?.join(' / '),f.maxLength && label('最大'+f.maxLength+'文字','Max '+f.maxLength),
  f.min,f.max,f.description,f.visibleWhen && [f.visibleWhen.field,f.visibleWhen.operator,f.visibleWhen.value].join(' ')]
  .filter(Boolean).map(e).join(' · ') : '—';

export function openDrafts() {
  const {dialog,dialogContent}=dom;
  const {signal,user}=state;
  const active=form=>form.isConnected && dialog.open && !signal.aborted && authorizationKey(user)===authorizationKey(state.user);
  function show(title,body,handler) {
    openDialog(title,`<form class="form-stack proposal-desk" id="personal-draft">${body}${errorSlot}</form>`);
    const form=dialogContent.querySelector('#personal-draft');
    form.onsubmit=ev=>{
      ev.preventDefault();
      ev.stopPropagation();
      if (active(form)) handler?.(form);
    };
    form.querySelector('[data-back]')?.addEventListener('click',list);
    dialog.scrollTop=0;
    form.querySelector('input:not([readonly]),button:not([disabled])')?.focus({preventScroll:true});
    return form;
  }
  async function load(url,display) {
    const form=show(label('申請下書き','Request drafts'),`<p role="status">${label('読込中…','Loading…')}</p>`);
    try {
      const data=await api(url,{signal});
      if (active(form)) display(data);
    } catch (err) {
      if (active(form)) show(label('再確認が必要です','Refresh required'),`<p role="alert">${e(errorMessage(err))}</p>${back()}`);
    }
  }
  function list() {
    load(path,({items})=>{
      const form=show(label('引き継いだ下書き','My drafts'),items.map(d=>`<div>${summary(d)}
        <div class="form-actions"><button type="button" class="button secondary" data-discard="${d.id}">${label('破棄','Discard')}</button>
        <button type="button" class="button primary" data-draft="${d.id}">${label('確認・修正','Review and edit')}</button></div></div>`).join('')
        || label('確認待ちの下書きはありません。','No drafts to review.'));
      for (const b of form.querySelectorAll('[data-draft]')) b.onclick=()=>load(path+'/'+b.dataset.draft,edit);
      for (const b of form.querySelectorAll('[data-discard]')) b.onclick=()=>{
        const d=items.find(item=>item.id===b.dataset.discard);
        show(label('下書きを破棄しますか？','Discard draft?'),`${summary(d)}<div class="form-actions">${back()}
          <button class="button primary" type="submit">${label('破棄する','Discard draft')}</button></div>`,
          f=>submit(f,path+'/'+d.id+'/discard','POST',{},()=>{if(active(f)) list();}));
      };
    });
  }
  function edit(d) {
    const revised=d.originalRevision!==d.revision;
    const source=d.originalFields.map(f=>`<li>${e(f.label)} · ${e(d.original[f.key])}</li>`).join('');
    const form=show(d.title+' · v'+d.revision,`${summary(d)}
      ${source?`<div>${label('連携元の回答','Original answers')}<ul>${source}</ul></div>`:''}
      ${revised?`<div role="alert">${label('公開版が変わりました。回答を再入力してください。','The item changed. Re-enter your answers.')}
        <ul>${d.changes.map(c=>`<li>${describe(c.before)} → ${describe(c.after)}</li>`).join('')}</ul></div>`:''}
      ${d.missing.length?`<p>${label('受取時の未入力項目','Initially missing')} · ${e(d.missing.join('、'))}</p>`:''}
      ${renderRuntimeFields(d.fields,d.answers,'draft-field')}
      ${revised?`<label><input type="checkbox" required data-revision> ${label('新版の内容を確認しました','I reviewed the new revision')}</label>`:''}
      <div class="form-actions">${back()}<button class="button primary" type="submit">${label('提出内容を確認','Review submission')}</button></div>`,
      f=>submit(f,path+'/'+d.id+'/review','POST',{revision:d.revision,answers:runtimeRequestPayload(f).answers,
        acknowledgeRevision:!!f.querySelector('[data-revision]')?.checked},r=>{if(active(f)) preview(d,r);}));
    form.elements.namedItem('subject').readOnly=true;
    form.onchange=form.oninput=()=>refreshRuntimeForm(form);
    refreshRuntimeForm(form);
  }
  function preview(d,r) {
    const values=d.fields.filter(f=>Object.hasOwn(r.answers,f.key)).map(f=>{
      const old=d.original[f.key],value=r.answers[f.key];
      return `<li>${e(f.label)} · ${old!==undefined && old!==value?`<del>${e(old)}</del> → `:''}<strong>${e(String(value)||'—')}</strong></li>`;
    }).join('');
    const form=show(label('提出内容の確認','Review submission'),`${summary(d)}<strong>${e(d.title)} · v${r.revision}</strong>
      <ul>${values}</ul><p>${label('まだ提出されていません。確認の有効期限','Not submitted yet. Confirm by')} ${time(new Date(r.expiresAt).toISOString())}</p>
      <div class="form-actions"><button type="button" class="button secondary" data-edit>${label('修正','Edit')}</button>
      <button type="submit" class="button primary" data-submit-draft>${label('本人として提出','Submit as myself')}</button></div>`,
      f=>submit(f,path+'/'+d.id+'/submit','POST',{revision:r.revision,reviewId:r.reviewId,answers:r.answers},result=>{
        if (!active(f)) return;
        dialog.close();
        setHash('#request/'+result.targetId);
      }));
    form.querySelector('[data-edit]').onclick=()=>edit({...d,answers:r.answers});
  }
  list();
}
