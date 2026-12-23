import {api,notify,sessionExpired,setHash,state} from '../core.js';
import {escape as e,time} from '../ui.js';
import {defineAutomationEditor,openAutomationHistory,openAutomationTrial} from '../vendor/draflow-automation.js';

const path = 'automation/draflow';
const url = id => '#automation?view=draflow&id='+id;
const status = {pending:'実行待ち',done:'実行済み',skipped:'対象外',canceled:'取り消し',stopped:'停止'};
const reasons = {paused:'管理者が停止',cycle:'循環を検出',entry_changed:'状態が変更済み',cancel_event:'取消条件に一致',
  authorization_or_target_changed:'権限または対象が変更済み',condition_failed:'条件に不一致',recheck_failed:'期限時の条件に不一致'};

function canonicalValue(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalValue).join(',') + ']';
  if (!value || typeof value !== 'object') return 'null';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalValue(value[key])).join(',') + '}';
}

function definitionWithoutRevision(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const {revision, ...rest} = value;
  return canonicalValue(rest);
}

function ruleList(data) {
  const {catalog,list,draft,published,enabled} = data;
  const label = (items,id) => items.find(item=>item.id===id)?.label ?? id;
  const saved = list.some(item=>item.id===draft.id);
  const rows = list.map(item => {
    const active = item.id === draft.id;
    const publishedCount = active ? published.length : Number(item.published ?? 0);
    const itemEnabled = active ? Boolean(enabled) : Boolean(item.enabled);
    const latestPublished = active ? published.at(-1)?.definition : null;
    const hasPublished = publishedCount > 0;
    const publishedRevision = hasPublished
      ? (active ? Number(latestPublished?.revision ?? published.length) : Number(item.published_revision ?? publishedCount))
      : null;
    const eventId = hasPublished
      ? (active ? (latestPublished?.event ?? item.published_event ?? item.event) : (item.published_event ?? item.event))
      : item.event;
    const operationId = hasPublished
      ? (active ? (latestPublished?.operation ?? item.published_operation ?? item.operation) : (item.published_operation ?? item.operation))
      : item.operation;
    const draftChanged = hasPublished
      ? (item.draft_changed !== undefined
        ? Boolean(item.draft_changed)
        : (active ? !samePublishedDraft(draft, latestPublished) : false))
      : false;
    const revision = hasPublished ? publishedRevision : (active ? draft.revision : Number(item.revision ?? 1));
    const state = hasPublished ? (itemEnabled ? 'published' : 'paused') : 'draft';
    const badge = hasPublished
      ? `${itemEnabled ? '公開中' : '停止中'} v${publishedRevision}${draftChanged ? ' · 下書き変更あり' : ''}`
      : '未公開';
    return `<li><button type="button" class="draflow-rule-item${active ? ' active' : ''}" data-draflow-rule="${e(item.id)}" aria-current="${active ? 'true' : 'false'}">
      <span class="draflow-rule-text"><strong>${e(label(catalog.events,eventId))} → ${e(label(catalog.operations,operationId))}</strong>
        <small>${e(item.id.slice(0,8))}${hasPublished ? '' : ` · v${e(revision)}`}</small></span>
      <span class="draflow-badge ${state}">${e(badge)}</span>
    </button></li>`;
  }).join('');
  const newActive = !saved;
  return `<section class="card padded draflow-rule-card" aria-label="自動化一覧">
    <div class="card-heading"><h2>保存済みの自動化</h2></div>
    <ul class="draflow-rule-list" data-draflow-list>
      ${rows}
      <li><button type="button" class="draflow-rule-item draflow-rule-new${newActive ? ' active' : ''}" data-draflow-rule="new" aria-current="${newActive ? 'true' : 'false'}">
        <span class="draflow-rule-text"><strong>＋ 新しい自動化</strong></span>
      </button></li>
    </ul>
  </section>`;
}

function samePublishedDraft(draft, publishedDefinition) {
  if (!publishedDefinition) return false;
  return definitionWithoutRevision(draft) === definitionWithoutRevision(publishedDefinition);
}

export function draflowLayout(data) {
  const {catalog,list,draft,published,restoredFrom,enabled,jobs} = data;
  const latest = published.at(-1);
  const source = from => from ? '（復元元 v'+from+'）' : '';
  const label = (items,id) => items.find(item=>item.id===id)?.label ?? id;
  const selected = list.some(item=>item.id===draft.id) ? draft.id : 'new';
  const options = [
    `<option value="new"${selected === 'new' ? ' selected' : ''}>＋ 新しい自動化</option>`,
    ...list.map(item=>`<option value="${e(item.id)}"${item.id===selected?' selected':''}>${e(label(catalog.events,item.event))} → ${e(label(catalog.operations,item.operation))}（${e(item.id.slice(0,8))}）</option>`),
  ].join('');
  return `<section class="draflow-guide" aria-label="自動化の説明">
      <p class="draflow-guide-summary">チケットが指定の状態に入ってから一定時間後に、自動案内や状態変更を実行します。途中で返信などがあると自動で取り消されます。</p>
      <p class="draflow-guide-order">同じチケットが同じ状態に入ったときの処理は、期限が早い順に1回の実行で1件ずつ進みます。期限が同じ場合は公開案内を状態変更より先に処理し、同じ種類なら開始時の版を公開した順に処理します。</p>
      <p class="draflow-guide-trial muted">試行にはサンプルのみを使います。待機は365日以内で、照合にはチケットIDを指定してください。状態を離れると、その回の処理は終了します。</p>
    </section>
    ${ruleList(data)}
    <section class="card padded" data-draflow-editor-card>
      <label>編集する自動化<select id="df-select">${options}</select></label>
      <p id="df-version">下書き v${draft.revision}${source(restoredFrom)} · ${latest ?
        (enabled?'公開中':'停止中')+' v'+latest.definition.revision+source(latest.restoredFrom) : '未公開'}</p>
      <div class="form-actions">
        <button type="button" class="button secondary" id="df-trial">下書きを試す</button>
        ${latest ? '<button type="button" class="button secondary" id="df-history">公開履歴から復元</button>' : ''}
        ${enabled ? '<button type="button" class="button secondary" id="df-pause">公開を停止</button>' : ''}
      </div>
      <p id="df-message" role="status"></p><div id="df-editor"></div>
    </section>
    <section class="card padded"><h2>実行履歴（直近30件）</h2>
      <p>公開案内には公開者名と「自動案内」を表示します。有人の初回応答には数えず、未返信のリマインドは継続します。再公開後も、待機中の処理には開始時の版を使います。</p>
      <button class="button secondary" type="button" id="df-scan">全ルールの期限到来分を実行</button>
      ${jobs.length ? `<ul class="article-links">${jobs.map(job=>`<li>#${job.number} · v${job.revision} · ${time(job.occurred)} ·
        ${e(status[job.status] ?? job.status)} ${e(reasons[job.reason] ?? job.reason ?? '')}
        ${job.status==='pending' ? '（実行予定 '+time(job.due)+'）' : ''}</li>`).join('')}</ul>` : '<p class="muted">まだ実行履歴はありません。</p>'}
    </section>`;
}

export async function mountDesigner(host,signal) {
  if (signal.aborted) return;
  defineAutomationEditor();
  const selected = state.params.get('id');
  const data = await api(path+(selected ? '?id='+encodeURIComponent(selected) : ''),{signal});
  if (signal.aborted) return;
  host.innerHTML = draflowLayout(data);
  const editor = document.createElement('draflow-automation-editor');
  const byId = id => host.querySelector('#df-'+id);
  const message = byId('message');
  editor.catalog = data.catalog;
  editor.referenceLabel = (_,ref) => data.labels[ref.id] ?? ref.id;
  editor.definition = data.draft;
  byId('editor').append(editor);
  const dirty = () => host.hasAttribute('data-dirty') || editor.hasPendingInput;
  const mark = () => {
    host.setAttribute('data-dirty','');
    message.textContent = '未保存の変更があります。';
  };
  editor.addEventListener('draflow-automation-change',mark);
  editor.addEventListener('input',event => {
    if (!event.composedPath().some(node=>node instanceof HTMLDialogElement)) mark();
  });
  const currentTarget = () => data.version ? data.draft.id : 'new';
  const navigate = target => {
    if (!target || target === currentTarget()) return;
    setHash(url(target));
  };
  const select = byId('select');
  select.onchange = event => {
    const target = event.target.value;
    event.target.value = currentTarget();
    navigate(target);
  };
  host.querySelector('[data-draflow-list]')?.addEventListener('click', event => {
    const item = event.target.closest?.('[data-draflow-rule]');
    if (!item) return;
    event.preventDefault();
    navigate(item.dataset.draflowRule);
  });
  byId('trial').onclick = () => openAutomationTrial(editor,{rules:data.rules,sample:data.sample});
  const {id} = data.draft;
  async function write(kind,extra,success) {
    if (host.inert || signal.aborted) return;
    host.inert = true;
    host.setAttribute('aria-busy','true');
    try {
      const payload = kind==='scan' ? {} : {id,version:data.version,...extra};
      const result = await api(path+'/'+kind,{method:'POST',operation:crypto.randomUUID(),payload,signal});
      if (signal.aborted) return;
      host.removeAttribute('data-dirty');
      const target = url(kind==='scan' && !data.version ? 'new' : id);
      notify(kind==='scan' ? result.processed+'件を処理しました。' : success);
      host.removeAttribute('aria-busy');
      setHash(target);
    } catch(error) {
      if (signal.aborted) return;
      if (error.status===401) return sessionExpired();
      message.textContent = error.message;
    } finally {
      host.inert = false;
      host.removeAttribute('aria-busy');
    }
  }
  editor.addEventListener('draflow-automation-save',event =>
    write('save',{definition:event.detail.definition},'下書きを保存しました。'));
  editor.addEventListener('draflow-automation-publish',event => {
    if (confirm('この版を公開し、今後のチケットの状態変更に適用しますか？')) {
      void write('publish',{definition:event.detail.definition},'自動化を公開しました。');
    }
  });
  if (byId('history')) byId('history').onclick = () => openAutomationHistory(editor,{
    read:()=>data.published.map(p=>p.definition),dirty:dirty(),
    restore:(_,from)=>void write('restore',{from},'旧版を下書きに復元しました。'),
  });
  if (byId('pause')) byId('pause').onclick = () => {
    if (!dirty() && confirm('この自動化を停止し、すべての待機分を取り消しますか？')) {
      void write('pause',{},'公開を停止しました。');
    } else if (dirty()) message.textContent = '変更を先に保存してください。';
  };
  byId('scan').onclick = () => {
    if (dirty()) message.textContent = '変更を先に保存してください。';
    else if (confirm('全ルールの期限到来分を最大50件処理しますか？')) void write('scan',{});
  };
}
