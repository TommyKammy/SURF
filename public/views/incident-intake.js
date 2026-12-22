import { escape as e, isEnglish } from '../ui.js';

const text = (ja,en) => isEnglish() ? en : ja;
const prompt = () => text('選択してください','Select an option');
const manual = (department) => department
  ? text(`担当は${department}です。連絡先を確認するため、ヘルプデスクで受け付けます。`,
         `Handled by ${department}. The help desk will confirm the contact details.`)
  : text('ヘルプデスクで担当先を確認します。','The help desk will confirm ownership.');

function contactText(data) {
  return text(`担当は${data.department}です。連絡先：${data.contact}`,
              `Handled by ${data.department}. Contact: ${data.contact}`);
}

export const channelLabels=()=>({
  portal:text('ポータル','Portal'),teams:text('Teams（模擬）','Teams (demo)'),email:text('メール（模擬）','Email (demo)'),
  phone:text('電話','Phone'),chat:text('チャット','Chat'),visit:text('来訪','In person'),
});

export function intakeSummary(data, classification, delivered) {
  if (!data) return '';
  const parts = [isEnglish() ? data.en : data.label, data.application, data.path.join(' › ')];
  if (data.channel) parts.unshift(text('受付元 ','Source ')+channelLabels()[data.channel]);
  if (data.proxy) parts.push(text('代理起票','Filed on behalf of requester'));
  return `<div data-intake-summary><strong>${text('受付時の分類','Original classification')}</strong>
    <p>${parts.filter(Boolean).map(e).join(' · ')}</p>
    ${classification ? `<strong>${text('変更後の詳細分類','Updated classification')}</strong>
      <p data-current-classification>${e(classification.path.join(' › '))}</p>` : ''}
    ${data.contact ? `<p data-contact>${text('受付時の案内先','Contact at intake')} · ${e(contactText(data))} ${delivered
      ? text('案内を配送しました。','Guidance delivered.')
      : text('案内の配送が確認できるまでは窓口で受け付けます。','The help desk handles this until delivery is confirmed.')}</p>` : ''}
    ${data.review ? `<p class="muted">${e(manual(data.department))}</p>` : ''}</div>`;
}

export function bindIntake(form, config, draft, save) {
  const { topics,applications,tree,targets,version } = config;
  if (draft.intakeVersion !== version) draft = {};
  const container = form.querySelector('[data-intake]');
  const {picker,fill,show} = pickers(container);
  const note = () => {
    const el = document.createElement('div');
    el.className = 'muted';
    el.setAttribute('aria-live','polite');
    container.append(el);
    return el;
  };
  if (targets.length) {
    const proxy = picker('onBehalfOf',text('依頼対象者','Requester'),false);
    proxy.add(new Option(text('自分','Myself'),''));
    for (const person of targets) proxy.add(new Option(person.name + ' (' + person.id + ')',person.id));
    const details = note();
    proxy.addEventListener('change',() => {
      const person = targets.find(target => target.id === proxy.value);
      const empty = text('未登録','Not registered');
      details.textContent = person ? [person.name,person.email || empty,person.department || empty,
        text('代理起票の内容は下書きに保存されません。','Proxy requests are not saved as drafts.')].join(' · ') : '';
    });
  }
  if (config.channelCompany && (config.remote || targets.length)) {
    form.dataset.company=config.channelCompany;
    const source=picker('channel',text('受付元','Source'));
    for (const key of (config.remote ? ['portal','email','teams'] : ['portal','phone','chat','visit']))
      source.add(new Option(channelLabels()[key],key));
    if (!config.remote) {
      const proxy=form.elements.onBehalfOf;
      const sync=()=>{
        if (!proxy.value) source.value='portal';
        source.disabled=!proxy.value;
        source.parentElement.hidden=!proxy.value;
      };
      proxy.addEventListener('change',sync);
      sync();
    }
  }
  const topic = picker('topic',text('問い合わせ内容','Issue type'));
  topic.add(new Option(prompt(),''));
  for (const item of topics) topic.add(new Option(isEnglish() ? item.en : item.label,item.id,false,draft.topic === item.id));
  const app = picker('application',text('アプリ名','Application'));
  fill(app,applications.map(a => a.name),draft.application);
  app.add(new Option(text('その他・未登録','Other or unlisted'),'__other__',false,draft.application === '__other__'));
  const other = document.createElement('input');
  other.name = 'otherApp';
  other.required = true;
  other.maxLength = 100;
  other.value = draft.otherApp ?? '';
  const label = document.createElement('label');
  label.append(text('その他のアプリ名','Other application name'),other);
  container.append(label);
  const hint = note();
  function updateApp() {
    show(app,topic.value === 'app');
    show(other,app.value === '__other__');
    const selected = applications.find(a => a.name === app.value);
    hint.textContent = selected?.contact ? contactText(selected) : selected?.department || selected?.review || app.value === '__other__'
      ? manual(selected?.department) : '';
  }
  updateApp();
  linkedFields(container,tree,draft,false);
  container.addEventListener('change',({target}) => {
    if (target === topic || target === app) updateApp();
    save(form);
  });
}

function pickers(container) {
  const picker = (name,label,required=true) => {
    const wrapper = document.createElement('label');
    const input = document.createElement('select');
    input.name = name;
    input.required = required;
    wrapper.append(label,input);
    container.append(wrapper);
    return input;
  };
  const show = (input,visible) => {
    input.disabled = input.parentElement.hidden = !visible;
    if (!visible) input.value = '';
  };
  const fill = (input,labels,value='',placeholder=prompt()) => {
    input.replaceChildren(new Option(placeholder,''), ...labels.map(name => new Option(name,name)));
    show(input,labels.length>0);
    if (labels.includes(value)) input.value = value;
  };
  return {picker,fill,show};
}

function linkedFields(container,tree,draft,required) {
  const {picker,fill} = pickers(container);
  const top = picker('classification',required ? text('詳細カテゴリ','Detailed category') : text('カテゴリ（任意）','Category (optional)'),required);
  const sub = picker('subcategory',text('サブカテゴリ','Subcategory'));
  const item = picker('item',text('アイテム','Item'));
  fill(top,Object.keys(tree),draft.classification,required ? prompt() : text('未分類','Unclassified'));
  function updateItem(saved) {
    fill(item,tree[top.value]?.[sub.value] ?? [],saved?.item);
  }
  function updateSub(saved) {
    fill(sub,Object.keys(tree[top.value] ?? {}),saved?.subcategory);
    updateItem(saved);
  }
  updateSub(draft);
  container.addEventListener('change',({target}) => {
    if (target === top) updateSub();
    if (target === sub) updateItem();
  });
}

// An unrelated ticket edit must preserve a classification retired since intake.
export function bindClassification(form,config,ticket) {
  const path = (ticket.classification ?? ticket.intake).path;
  const box = document.createElement('div');
  box.className = 'form-stack';
  box.innerHTML = `<small>${text('現在の詳細分類','Current classification')}：
    ${e(path.join(' › ') || text('未分類','Unclassified'))}</small>
    <label><input type="checkbox" data-change-classification> ${text('詳細分類を変更する','Change classification')}</label>
    <fieldset class="form-stack" hidden disabled>
      <legend>${text('新しい詳細分類','New classification')}</legend>
      <input type="hidden" name="intakeVersion" value="${e(config.version)}">
    </fieldset>`;
  const fields = box.querySelector('fieldset');
  const toggle = box.querySelector('[data-change-classification]');
  toggle.addEventListener('change',() => { fields.hidden = fields.disabled = !toggle.checked; });
  linkedFields(fields,config.tree,{},true);
  form.querySelector('[name=tags]').closest('label').before(box);
}
