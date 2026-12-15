import { createAutomationCatalog, runAutomationTrial,
  type AutomationCatalog, type AutomationDefinition, type AutomationSource,
} from '../vendor/draflow-automation/index.mjs';
import { categories } from './domain.js';
import { field, invalid, uuid } from './http.js';

const states = {open:'受付', working:'対応中', waiting_user:'利用者回答待ち', replied:'利用者返信あり'};
const categoryNames = {account:'アカウント', device:'端末', network:'ネットワーク', software:'ソフトウェア', other:'その他'};
const priorities = [1,2,3,4];
const text = {type:'string',required:true,nullable:false} as const;
const number = {...text,type:'number'} as const;
type Rule = AutomationSource['rules'][number];

// Version 1 of the SURF event contract. New predicates must get new pins.
async function contract() {
  const labels: Record<string,string> = {};
  async function predicate(key:'category'|'priority', value:string|number, label:string): Promise<Rule> {
    const id = key + '-' + value;
    labels[id] = label;
    const definition: Rule['definition'] = {
      schema:'draflow.rule', schemaVersion:1, semanticsVersion:'strict/1', id, revision:1,
      inputSchema:{id:'incident',revision:1,fields:{record:text,category:text,priority:number}},
      when:{field:key,op:'eq',value},
    };
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(definition)));
    const contentDigest = 'sha256:' + Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2,'0')).join('');
    return {definition,contentDigest,dependencies:[]};
  }
  const rules = await Promise.all([
    ...categories.map(c => predicate('category',c,'分類が' + categoryNames[c])),
    ...priorities.map(p => predicate('priority',p,'優先度が P' + p)),
  ]);
  const refs = rules.map(({definition,contentDigest}) => ({id:definition.id,revision:1,contentDigest}));
  const catalog: AutomationCatalog = {
    events:Object.entries(states).map(([id,label]) => ({id,label:label+' になったとき',rules:refs,fields:[
      {id:'record',label:'チケットID',type:'string',required:true},
      {id:'category',label:'分類',type:'string',required:true,
        choices:categories.map(value => ({value,label:categoryNames[value]}))},
      {id:'priority',label:'優先度',type:'number',required:true,choices:priorities.map(value => ({value,label:'P'+value}))},
    ]})),
    operations:[
      {id:'notice',label:'公開案内',arguments:[{id:'body',label:'案内文',type:'string',required:true}]},
      {id:'transition',label:'状態変更',arguments:[{id:'state',label:'変更先',type:'string',required:true,
        choices:[{value:'working',label:states.working},{value:'waiting_user',label:states.waiting_user}]}]},
    ],
  };
  // Draflow trials accept JSON trees only. Expand shared pins and field descriptors.
  return {catalog:JSON.parse(JSON.stringify(catalog)) as AutomationCatalog,
    rules:JSON.parse(JSON.stringify(rules)) as Rule[],labels,sample:{record:'DEMO-1',category:'device',priority:1}};
}
let shared: Awaited<ReturnType<typeof contract>> | undefined;
export async function incidentContract() {
  return shared ??= await contract();
}

export async function validateDefinition(input:unknown) {
  const {catalog,rules,sample} = await incidentContract();
  const result = createAutomationCatalog(catalog).check(input);
  if (!result.ok) invalid('定義を確認してください。' + result.issues[0].path);
  const definition = input as AutomationDefinition;
  if (!uuid.test(definition.id)) invalid('自動化IDが不正です。');
  const {wait,operation,event} = definition;
  if (wait && (wait.key !== 'record' || (wait.cancel && wait.cancel.key !== 'record') || wait.afterMs > 365*86400000)) {
    invalid('待機は365日以内、照合にはチケットIDを指定してください。');
  }
  const body = definition.arguments.body;
  if (operation === 'notice' && 'value' in body) field(body.value,'案内文',8000);
  const transition = definition.arguments.state;
  if (operation === 'transition' && (!('value' in transition) || transition.value === event)) {
    invalid('変更先には現在と異なる状態を指定してください。');
  }
  const trial = await runAutomationTrial({source:{catalog,rules,definition},
    sample:{event,eventId:'sample',occurredAt:0,fields:sample},until:wait?.afterMs ?? 0,
    changes:wait ? [{at:wait.afterMs,kind:'state',current:{entryId:'sample',fields:{...sample}}}] : [],
    mock:{operation,result:'succeeded'}});
  if (trial.status === 'stopped') invalid('試行を完了できません。' + trial.reason);
  return definition;
}
