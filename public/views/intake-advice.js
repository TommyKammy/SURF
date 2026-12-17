import { intakeAdvice } from '../intake-guidance.js';
import { isComposingInput } from '../article-suggestions.js';
import { categories, isEnglish, t } from '../ui.js';

const text = (ja,en) => isEnglish() ? en : ja;
export function guidancePanel() {
  return `<div class="intake-advice" data-intake-advice>
    <small class="muted" data-advice-hint>${text('詳細から件名と分類を提案します。候補は確認してから反映できます。',
      'Describe the issue first. Review the suggested subject and classification before applying them.')}</small>
    <div aria-live="polite" aria-atomic="true">
      <div data-advice-preview></div><p data-advice-question></p>
    </div>
    <button type="button" class="button secondary" data-apply-advice hidden>${text('候補を反映','Apply suggestions')}</button>
  </div>`;
}

export function bindAdvice(form, config, draft) {
  const panel = form.querySelector('[data-intake-advice]');
  if (!panel) return;
  const fields = form.elements;
  const button = panel.querySelector('[data-apply-advice]');
  const preview = panel.querySelector('[data-advice-preview]');
  const question = panel.querySelector('[data-advice-question]');
  let categoryChosen = !!draft.category;
  let applying = false;
  let composing = false;
  let pending = [];
  let appliedDescription = null;
  function refresh() {
    if (applying) return;
    pending = [];
    panel.hidden = !!fields.onBehalfOf?.value || !!(fields.channel && fields.channel.value!=='portal');
    const advice = !panel.hidden && !composing && intakeAdvice(fields.description.value, config, isEnglish());
    const labels = {
      title:text('件名','Subject'), topic:text('区分','Issue type'), category:text('カテゴリ','Category'),
      application:text('アプリ','Application'), classification:text('詳細分類','Classification'),
    };
    const rows = [];
    const suggest = (name,value,label=value) => {
      const field = fields.namedItem(name);
      if (!value || !field || (field.value && name!=='category')) return;
      pending.push([name,value]);
      if (label) {
        const row = document.createElement('div');
        const key = document.createElement('span');
        key.className = 'muted';
        key.textContent = labels[name];
        const content = document.createElement('strong');
        content.textContent = label;
        row.append(key,content);
        rows.push(row);
      }
    };
    const selected = config && (fields.application.value==='__other__' ? fields.otherApp.value : fields.application.value);
    const conflict = advice?.title && (config
      ? (fields.topic.value && fields.topic.value!==advice.topic) || (selected && advice.application && selected!==advice.application)
      : fields.category.value!=='other' && fields.category.value!==advice.category);
    if (advice?.title && !conflict) {
      suggest('title',advice.title);
      if (!config) {
        if (!categoryChosen && fields.category.value==='other' && advice.category!=='other') {
          suggest('category',advice.category,t(categories[advice.category]));
        }
      } else {
        const option = config.topics.find(item=>item.id===advice.topic);
        suggest('topic',advice.topic,isEnglish() ? option.en : option.label);
        if (advice.application && !fields.application.value && !fields.otherApp.value) {
          const listed = config.applications.some(item=>item.name===advice.application);
          suggest('application',listed ? advice.application : '__other__',advice.application);
          if (!listed) suggest('otherApp',advice.application,'');
        }
        if (!fields.classification.value && (!selected || selected===advice.application)) {
          advice.path.forEach((value,i)=>suggest(['classification','subcategory','item'][i],value,i===0 ? advice.path.join(' › ') : ''));
        }
      }
    }
    button.hidden = !pending.length;
    preview.replaceChildren(...rows);
    const answered = advice?.ambiguous && (config ? fields.topic.value : categoryChosen);
    question.textContent = conflict
      ? text('詳細と選んだ分類が異なる可能性があります。送信前に確認してください。','The description and selection may differ. Check the fields before sending.')
      : answered ? '' : advice?.question || '';
    if (!rows.length && !question.textContent && appliedDescription!==null) {
      preview.textContent = appliedDescription===fields.description.value
        ? text('候補を反映しました。送信前に各項目を確認してください。','Suggestions applied. Review the fields before sending.')
        : text('詳細が変わりました。件名と分類を確認してください。','The description changed. Review the subject and classification.');
    }
    panel.querySelector('[data-advice-hint]').hidden = !!(preview.textContent || question.textContent);
  }
  function changed(event) {
    if (event.target.name==='category') categoryChosen = true;
    if (!isComposingInput(event) && ['description','title','category','channel','topic','application','otherApp','classification'].includes(event.target.name)) refresh();
  }
  fields.description.addEventListener('compositionstart',()=>{ composing=true; refresh(); });
  fields.description.addEventListener('compositionend',()=>{ composing=false; refresh(); });
  form.addEventListener('input',changed);
  form.addEventListener('change',changed);
  button.addEventListener('click',()=>{
    if (!form.isConnected || form.hasAttribute('aria-busy') || !pending.length) return;
    const previous = JSON.stringify(pending);
    refresh();
    if (!pending.length || previous!==JSON.stringify(pending)) return;
    appliedDescription = fields.description.value;
    applying = true;
    try {
      for (const [name,value] of pending) {
        const field = fields.namedItem(name);
        if (field.disabled || (field.value && name!=='category')) continue;
        field.value = value;
        // Reuse the cascading controls, draft storage and article search.
        field.dispatchEvent(new Event('input',{bubbles:true}));
        field.dispatchEvent(new Event('change',{bubbles:true}));
      }
    } finally {
      applying = false;
      refresh();
    }
    const missing = Array.from(form.elements).find(field => field.required && !field.disabled && !field.value);
    (missing || fields.title).focus();
  });
  refresh();
}
