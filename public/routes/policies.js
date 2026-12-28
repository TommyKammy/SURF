import { mountImport, importContent } from '../policy-import.js';
import { api, notify, showError, state, update } from '../core.js';
import { submit } from '../submit.js';
import { number as ticketNumber, t } from '../ui.js';
import { catalogue, detail, editor } from '../views/policies.js';

const versionPath = id => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error(t('対象を表示できません。'));
  return 'policies/'+id;
};

export async function render() {
  const {pathId,params,user,signal} = state;
  if (pathId==='new') {
    if (user.role!=='admin') return null;
    const base=params.get('base');
    const [choices,prior]=await Promise.all([api('policies/options'),base?api(versionPath(base)):null]);
    if (base && (!prior?.can_manage || prior.status==='pending')) return null;
    return editor(choices,prior);
  }
  if (pathId) {
    const ordinal=params.get('clause');
    if (ordinal!==null && !/^[1-9]\d{0,5}$/.test(ordinal)) return null;
    const item=await api(versionPath(pathId)+(ordinal?'/clauses/'+ordinal:''));
    if (signal.aborted) return;
    state.current=item;
    return detail(item,params,user.role==='admin');
  }
  const view=params.get('view');
  if (view==='impact' || view==='corrections' || view==='links' || view==='reviews') {
    if(user.role==='requester') return null;
    if(view==='links') params.set('stale','1');
    const keys=view==='impact'?['page','summary']:view==='corrections'?['page','history']:view==='links'?['page','stale','q']:['focus','page','summary','due'];
    const query=new URLSearchParams();
    for(const key of keys) if(params.get(key)) query.set(key,params.get(key));
    const [report,calendar]=await Promise.all([api('policies/'+view+(query.size?'?'+query:''),{signal}),
      view==='reviews'?import('../views/policy-reviews.js'):null]);
    if(signal.aborted) return;
    state.current=report;
    return catalogue(report,params,user.role,calendar?.reviewCalendar(report,params,user.role));
  }
  const searching=params.get('view')==='search';
  const q=params.get('q')?.trim();
  const keys=searching?['mode','q','page']:['view','page','code'];
  const query=new URLSearchParams();
  for(const key of keys) if(params.get(key)) query.set(key,params.get(key));
  const data=searching && !q ? {items:[],more:false} : await api((searching?'policies/search':'policies')+(query.size?'?'+query:''));
  return catalogue(data,params,user.role);
}

function configure(form) {
  const f=form.elements;
  const secret=f.classification.value==='confidential';
  f.audience.querySelector('[value="company"]').disabled=secret;
  if (secret && f.audience.value==='company') f.audience.value='staff';
  for (const key of ['department','group']) {
    const hidden=key!==f.audience.value;
    f[key].disabled=hidden;
    f[key].closest('label').hidden=hidden;
  }
  f.external.disabled=secret || !f.ai.checked;
  f.reply.disabled=secret || !f.ai.checked || f.audience.value!=='company';
  for (const box of [f.external,f.reply]) if (box.disabled) box.checked=false;
  f.expires.min=f.effective.value;
}

export function mount() {
  const deadlines=document.querySelector('.tabs a[href="#policies?view=reviews"]');
  if(deadlines && !deadlines.hasAttribute('aria-current')) {
    const {signal}=state;
    void api('policies/reviews?summary=1',{signal}).then(({attention})=>{
      if(!signal.aborted && deadlines.isConnected && attention) deadlines.append(' ('+attention+')');
    }).catch(()=>{});
  }
  const tab=document.querySelector('.tabs a[href="#policies?view=impact"]');
  if(tab && !tab.hasAttribute('aria-current') && state.user.role!=='requester') {
    const {signal}=state;
    void api('policies/impact?summary=1',{signal}).then(({total,stale})=>{
      if(!signal.aborted && tab.isConnected && (total||stale)) tab.append(' ('+total+')'+(stale?' · '+t('根拠の再確認')+' '+stale:''));
    }).catch(()=>{}); // The full report shows any error when opened.
  }
  const form=document.querySelector('#policy-import');
  if (form) { configure(form); mountImport(form, state.signal); }
  const match=document.querySelector('#policy-clause');
  if (match) match.scrollIntoView({block:'center'});
}

export function change({target}) {
  if (target.form?.id!=='policy-import') return;
  configure(target.form);
}

export function submitForm(form,values) {
  if (form.id==='policy-import') {
    const content=importContent(form);
    if (!content) return;
    const {code,title,owner,edition,effective,expires,classification,audience,reviewer}=values;
    return submit(form,'policies','POST',{code,title,owner,edition,effective,expires,classification,audience,reviewer,
      scope:values.department ?? values.group, previousId:form.dataset.base||undefined,
      ai:!!values.ai, external:!!values.external, reply:!!values.reply,...content}, result=>{
        location.hash='#policies/'+result.targetId+'?view=manage';
        notify(t('承認を依頼しました。'));
      });
  }
  if (form.matches('.clause-reply')) {
    const {id,body_sha256,grants}=state.current;
    const {seq,ordinal,enabled}=grants.find(g=>g.ordinal===Number(form.dataset.ordinal));
    return submit(form,versionPath(id)+'/auto-reply','POST',{seq,ordinal,sha:body_sha256,enabled:!enabled},
      ()=>update(t('処理を記録しました。')));
  }
  if (form.matches('.policy-review')) {
    const {items:[{id,seq}],today}=state.current;
    const {action,assignee,note}=values;
    if(!action) return;
    return submit(form,'policies/reviews','POST',{id,seq,today,action,assignee,note},
      ()=>update(t(action==='request'?'担当者の受信箱に見直し依頼を追加しました。':'見直し結果を記録しました。')));
  }
  if (form.matches('.policy-correction')) {
    const {id,token,requester,number,kind}=state.current.items[Number(form.dataset.index)];
    const decision=form.dataset.decision;
    const text=values.text.trim();
    if(!text) return showError(form,Error(t('内容を入力してください。')));
    const prompt=decision==='send'?'次の内容を元のチケットに公開返信しますか？':'訂正不要の理由を内部記録に残しますか？';
    if(!confirm([t(prompt),ticketNumber(number,kind)+' · '+requester,text].join('\n\n'))) return;
    return submit(form,'policies/corrections','POST',{id,token,decision,text,approved:true},()=>{
      const message=t(decision==='send'?'訂正案内を公開返信しました。':'訂正不要と記録しました。');
      if(state.current.items.length===1 && Number(state.params.get('page'))>1) {
        location.hash='#policies?view=corrections&page='+(Number(state.params.get('page'))-1);
        return notify(message);
      }
      return update(message);
    });
  }
  if (form.matches('.policy-impact-draft')) {
    const {id,token}=state.current.items[Number(form.dataset.index)];
    return submit(form,'policies/impact','POST',{id,token},result=>{
      location.hash='#knowledge?mode=drafts&draft='+encodeURIComponent(result.targetId);
    });
  }
  if (form.matches('.policy-decision')) {
    const item=state.current;
    const {outcome,reason}=values;
    if (!outcome) return;
    return submit(form,versionPath(item.id)+'/decision','POST',{outcome,reason,
      ...(outcome==='approved'?{sha256:item.source.sha256,bodySha256:item.body_sha256}:{}),
      ...(outcome==='withdrawn'?{expected:item.outcome ?? 'pending'}:{})},()=>{
        const message=t('処理を記録しました。');
        if (state.user.role==='admin') return update(message);
        location.hash='#policies?view=review';
        notify(message);
      });
  }
}
