// CMDB relation and change-impact views shared by the asset and change detail
// panes. This module only builds markup: the route modules own fetching,
// cursors, idempotency keys and permission checks. Every server-provided value
// is escaped before it reaches innerHTML, and hidden CIs are never replaced
// with placeholder rows because doing so would leak their count.
import { escape as e, getLanguage, icon } from './ui.js';
import { errorSlot } from './views/common.js';

export const relationTypes = ['depends_on', 'runs_on', 'contains'];

const copy = {
  ja: {
    relations: '関連資産',
    addRelation: '関連を追加',
    noRelations: '関連する資産はありません。',
    relationsLoading: '関連を読み込んでいます…',
    relationsError: '関連を読み込めませんでした。',
    relationRetry: '再読み込み',
    relationLoadMore: '続きを読み込む',
    relationLoadingMore: '読み込み中…',
    relationSource: '関連元',
    relationTarget: '対象資産',
    relationSearch: '対象資産を検索',
    relationSearchPlaceholder: '資産ID・名称・シリアル',
    relationSearchHint: '入力して候補を絞り込みます。候補には閲覧できる資産だけが表示されます。',
    relationSearching: '検索しています…',
    relationNoTargets: '選択できる資産がありません。',
    relationChoose: '資産を選択',
    relationType: '関連の種類',
    relationUnlink: '解除',
    relationInverseHint: '解除は関連元の資産で行えます。',
    relationTypeRequired: '関連の種類を選択してください。',
    relationAdded: '関連を追加しました。',
    relationRemoved: '関連を解除しました。',
    relationGroupAssets: 'このグループの資産を表示',
    relationDependsOn: '依存している',
    relationDependsOnInverse: '依存されている',
    relationRunsOn: '上で稼働している',
    relationRunsOnInverse: '稼働を提供している',
    relationContains: '含む',
    relationContainsInverse: '含まれている',
    relationDependsOnHint: 'この資産が対象資産に依存する関係です。',
    relationRunsOnHint: 'この資産が対象資産上で稼働する関係です。',
    relationContainsHint: 'この資産が対象資産を含む関係です。',
    impacts: 'サービスへの直接影響',
    impactsIntro: '保存済みの変更内容（計画中を含む）の対象CIに直接関連するサービスを表示します。関係は1ホップのみで、再帰的な影響は含みません。',
    impactsLoading: 'サービスへの直接影響を読み込んでいます…',
    impactsError: 'サービスへの直接影響を読み込めませんでした。',
    impactsEmpty: '直接影響を受けるサービスはありません。',
    impactsMore: '続きを読み込む',
    impactsRetry: '再読み込み',
    impactService: '影響を受けるサービス',
    impactAffectedBy: '変更対象CI',
    impactTypeDependsOn: '依存している',
    impactTypeRunsOn: '上で稼働している',
    impactTypeContains: '含む',
  },
  en: {
    relations: 'Related assets',
    addRelation: 'Add relation',
    noRelations: 'No related assets.',
    relationsLoading: 'Loading related assets…',
    relationsError: 'Could not load related assets.',
    relationRetry: 'Reload',
    relationLoadMore: 'Load more',
    relationLoadingMore: 'Loading…',
    relationSource: 'Source',
    relationTarget: 'Target asset',
    relationSearch: 'Search target assets',
    relationSearchPlaceholder: 'Asset ID, name or serial',
    relationSearchHint: 'Type to narrow the candidates. Only assets you can view are shown.',
    relationSearching: 'Searching…',
    relationNoTargets: 'No selectable assets.',
    relationChoose: 'Choose an asset',
    relationType: 'Relation type',
    relationUnlink: 'Unlink',
    relationInverseHint: 'Remove this relation from its source asset.',
    relationTypeRequired: 'Choose a relation type.',
    relationAdded: 'Relation added.',
    relationRemoved: 'Relation removed.',
    relationGroupAssets: 'View assets in this group',
    relationDependsOn: 'Depends on',
    relationDependsOnInverse: 'Depended on by',
    relationRunsOn: 'Runs on',
    relationRunsOnInverse: 'Hosts',
    relationContains: 'Contains',
    relationContainsInverse: 'Contained in',
    relationDependsOnHint: 'This asset depends on the target asset.',
    relationRunsOnHint: 'This asset runs on the target asset.',
    relationContainsHint: 'This asset contains the target asset.',
    impacts: 'Direct impact on services',
    impactsIntro: 'Services directly related to a target CI in the saved change, including drafts. Only one relation hop is shown; recursive impact is not included.',
    impactsLoading: 'Loading direct service impacts…',
    impactsError: 'Could not load direct service impacts.',
    impactsEmpty: 'No services are directly affected.',
    impactsMore: 'Load more',
    impactsRetry: 'Reload',
    impactService: 'Affected service',
    impactAffectedBy: 'Changed CI',
    impactTypeDependsOn: 'Depends on',
    impactTypeRunsOn: 'Runs on',
    impactTypeContains: 'Contains',
  },
};

function l(key, values) {
  const language = getLanguage() === 'en' ? 'en' : 'ja';
  let value = (copy[language] ?? copy.ja)[key] ?? copy.ja[key] ?? key;
  if (values) {
    for (const [name, replacement] of Object.entries(values)) {
      value = value.split('{' + name + '}').join(String(replacement));
    }
  }
  return value;
}

const typeKeys = {
  depends_on: {
    forward: 'relationDependsOn', inverse: 'relationDependsOnInverse',
    impact: 'impactTypeDependsOn', hint: 'relationDependsOnHint',
  },
  runs_on: {
    forward: 'relationRunsOn', inverse: 'relationRunsOnInverse',
    impact: 'impactTypeRunsOn', hint: 'relationRunsOnHint',
  },
  contains: {
    forward: 'relationContains', inverse: 'relationContainsInverse',
    impact: 'impactTypeContains', hint: 'relationContainsHint',
  },
};

export function relationTypeLabel(type, direction = 'forward', impact = false) {
  const keys = typeKeys[type];
  if (!keys) return String(type ?? '');
  return l(impact ? keys.impact : direction === 'inverse' ? keys.inverse : keys.forward);
}

export function relationTypeHint(type) {
  const keys = typeKeys[type];
  return keys ? l(keys.hint) : '';
}

export function relationDirection(relation, assetId) {
  if (relation?.source?.id === assetId) return 'forward';
  if (relation?.target?.id === assetId) return 'inverse';
  return 'forward';
}

function field(ref, camel, snake) {
  return ref?.[camel] ?? ref?.[snake] ?? '';
}

function normalizeRef(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const id = String(field(ref, 'id', 'id') ?? '');
  const name = String(field(ref, 'name', 'name') ?? '');
  const assetTag = String(field(ref, 'assetTag', 'asset_tag') ?? '');
  const groupId = String(field(ref, 'groupId', 'group_id') ?? '');
  const groupName = String(field(ref, 'groupName', 'group_name') ?? '');
  const canOpen = field(ref, 'canOpen', 'can_open');
  // An id without any display name/tag is treated as a redacted endpoint. It
  // is dropped rather than rendered as a link that would disclose the id.
  if (!id || (!name && !assetTag)) return null;
  return {
    id, name, assetTag, groupId, groupName,
    hidden: canOpen === false || canOpen === 0,
  };
}

function normalizeRelation(relation) {
  const source = normalizeRef(relation?.source);
  const target = normalizeRef(relation?.target);
  const type = String(relation?.type ?? relation?.relationType ?? '');
  if (!source || !target || !source.id || !target.id) return null;
  if (source.hidden || target.hidden) return null;
  return { source, target, type };
}

function normalizeImpact(impact) {
  const service = normalizeRef(impact?.service);
  const affectedBy = normalizeRef(impact?.affectedBy ?? impact?.affected_by);
  const type = String(impact?.type ?? impact?.relationType ?? '');
  if (!service || !affectedBy || !service.id || !affectedBy.id) return null;
  if (service.hidden || affectedBy.hidden) return null;
  return { service, affectedBy, type };
}

function groupLink(ref) {
  if (!ref?.groupId || !ref?.groupName) return '';
  return `<a class="cmdb-group-link" href="#assets?groupId=${encodeURIComponent(ref.groupId)}"
    title="${e(l('relationGroupAssets'))}">${e(ref.groupName)}</a>`;
}

function assetRef(ref, { link = true, group = true } = {}) {
  if (!ref) return '';
  const label = ref.name || ref.assetTag || '—';
  const name = link && ref.id
    ? `<a href="#assets?id=${encodeURIComponent(ref.id)}">${e(label)}</a>`
    : `<strong>${e(label)}</strong>`;
  const meta = [
    ref.assetTag ? `<span class="mono">${e(ref.assetTag)}</span>` : '',
    group ? groupLink(ref) : '',
  ].filter(Boolean).join(' · ');
  return `<span class="cmdb-asset-ref">${name}${meta ? `<small>${meta}</small>` : ''}</span>`;
}

function relationRows(asset, relations) {
  const canManage = Boolean(asset?.can_manage ?? asset?.canManage);
  const currentId = String(asset?.id ?? '');
  return relations.map((relation) => {
    const direction = relationDirection(relation, currentId);
    const type = relation.type;
    const canUnlink = direction === 'forward' && canManage;
    return `<li class="cmdb-relation-row" data-relation-type="${e(type)}" data-direction="${e(direction)}">
      <div class="cmdb-relation-head">
        <span class="cmdb-relation-type" data-direction="${e(direction)}">${e(relationTypeLabel(type, direction))}</span>
        ${canUnlink ? `<button class="button secondary cmdb-unlink" type="button"
          data-action="asset-relation-unlink" data-asset="${e(currentId)}"
          data-target="${e(relation.target.id)}" data-type="${e(type)}">${e(l('relationUnlink'))}</button>` : ''}
      </div>
      <div class="cmdb-relation-endpoints">
        <div class="cmdb-endpoint"><span>${e(l('relationSource'))}</span>${assetRef(relation.source)}</div>
        <span class="cmdb-relation-arrow" aria-hidden="true">→</span>
        <div class="cmdb-endpoint"><span>${e(l('relationTarget'))}</span>${assetRef(relation.target)}</div>
      </div>
      ${direction === 'inverse' ? `<p class="muted cmdb-inverse-note">${e(l('relationInverseHint'))}</p>` : ''}
    </li>`;
  }).join('');
}

export function assetRelationsPanel(asset, state = {}, nextCursor = undefined) {
  if (Array.isArray(state)) state = { relations: state, nextCursor };
  else if (nextCursor !== undefined) state = { ...state, nextCursor };
  const currentId = String(asset?.id ?? '');
  const relations = (state.relations ?? state.items ?? [])
    .map(normalizeRelation)
    .filter((relation) => relation && relation.source.id !== relation.target.id
      && (!currentId || relation.source.id === currentId || relation.target.id === currentId));
  const canManage = Boolean(asset?.can_manage ?? asset?.canManage);
  const error = state.error;
  const errorText = error ? (error.message ?? String(error)) : '';
  const loading = Boolean(state.loading);
  let body = '';
  if (relations.length) {
    body = `<ul class="cmdb-relation-list">${relationRows(asset, relations)}</ul>`;
  } else if (loading) {
    body = `<p class="muted" role="status">${e(l('relationsLoading'))}</p>`;
  } else if (!error) {
    body = `<p class="muted">${e(l('noRelations'))}</p>`;
  }
  const errorBlock = error
    ? `<div class="cmdb-inline-error"><p class="form-error" role="alert">${e(l('relationsError'))} ${e(errorText)}</p>
      <button class="button secondary" type="button" data-action="asset-relations-retry" data-id="${e(asset?.id ?? '')}">${e(l('relationRetry'))}</button></div>`
    : '';
  const cursor = state.nextCursor ?? state.next_cursor ?? null;
  const more = cursor
    ? `<div class="cmdb-pagination"><button class="button secondary" type="button"
        data-action="asset-relations-more" data-id="${e(asset?.id ?? '')}"${loading ? ' disabled' : ''}>${e(loading ? l('relationLoadingMore') : l('relationLoadMore'))}</button></div>`
    : '';
  return `<section class="section cmdb-relations" data-asset-relations>
    <div class="cmdb-section-head">
      <h3 tabindex="-1">${e(l('relations'))}</h3>
      ${canManage ? `<button class="button secondary" type="button" data-action="asset-relation-add"
        data-id="${e(asset?.id ?? '')}">${icon('plus')} ${e(l('addRelation'))}</button>` : ''}
    </div>
    ${errorBlock}${body}${more}
  </section>`;
}

export function relationTargetOptions(targets, currentId, selectedId = '', loading = false) {
  const list = (Array.isArray(targets) ? targets : []).filter((target) =>
    target && target.id && String(target.id) !== String(currentId));
  const placeholder = loading ? l('relationSearching')
    : list.length ? l('relationChoose') : l('relationNoTargets');
  return `<option value="">${e(placeholder)}</option>${list.map((target) => {
    const tag = target.assetTag ?? target.asset_tag ?? '';
    const group = target.groupName ?? target.group_name ?? '';
    const label = [tag, target.name, group].filter(Boolean).join(' · ');
    return `<option value="${e(target.id)}"${String(target.id) === String(selectedId) ? ' selected' : ''}>${e(label)}</option>`;
  }).join('')}`;
}

export function relationTypeOptions(selected = 'depends_on') {
  return relationTypes.map((type) =>
    `<option value="${e(type)}"${type === selected ? ' selected' : ''}>${e(relationTypeLabel(type))} (${e(type)})</option>`).join('');
}

export function relationForm(asset, state = {}) {
  const query = state.query ?? '';
  const loading = Boolean(state.loading);
  return `<form id="asset-relation-add" class="form-stack cmdb-relation-form"
    data-id="${e(asset?.id ?? '')}">
    <h2>${e(l('addRelation'))}</h2>
    <p class="muted">${e(asset?.asset_tag ?? '')} · ${e(asset?.name ?? '')}</p>
    <label>${e(l('relationSearch'))}<span class="search-field">${icon('search')}
      <input name="targetQuery" type="search" maxlength="80" autocomplete="off"
        value="${e(query)}" placeholder="${e(l('relationSearchPlaceholder'))}"></span></label>
    <label>${e(l('relationTarget'))}<select name="targetId" required data-relation-targets>
      ${relationTargetOptions(state.targets, asset?.id, state.selectedId, loading)}
    </select></label>
    <p class="muted" data-relation-search-status role="status">${e(loading ? l('relationSearching') : l('relationSearchHint'))}</p>
    <label>${e(l('relationType'))}<select name="type" data-relation-type>${relationTypeOptions(state.type)}</select></label>
    <p class="muted" data-relation-type-hint>${e(relationTypeHint(state.type ?? 'depends_on'))}</p>
    ${errorSlot}
    <div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(getLanguage() === 'en' ? 'Cancel' : 'キャンセル')}</button>
      <button class="button primary">${e(getLanguage() === 'en' ? 'Add' : '追加')}</button>
    </div>
  </form>`;
}

function impactRows(impacts) {
  return impacts.map((impact) => `<li class="cmdb-impact-row" data-impact-type="${e(impact.type)}">
    <div class="cmdb-impact-service">
      <span>${e(l('impactService'))}</span>${assetRef(impact.service)}
    </div>
    <div class="cmdb-impact-cause">
      <span class="cmdb-relation-type">${e(relationTypeLabel(impact.type, 'forward', true))}</span>
      <span>${e(l('impactAffectedBy'))}</span>${assetRef(impact.affectedBy, { group: false })}
    </div>
  </li>`).join('');
}

export function changeImpactsPanel(state = {}, nextCursor = undefined) {
  if (Array.isArray(state)) state = { impacts: state, nextCursor };
  else if (nextCursor !== undefined) state = { ...state, nextCursor };
  const impacts = (state.impacts ?? state.items ?? [])
    .map(normalizeImpact)
    .filter((impact) => impact && impact.service.id !== impact.affectedBy.id);
  const loading = Boolean(state.loading);
  const error = state.error;
  const errorText = error ? (error.message ?? String(error)) : '';
  let body = '';
  if (impacts.length) {
    body = `<ul class="cmdb-impact-list">${impactRows(impacts)}</ul>`;
  } else if (loading) {
    body = `<p class="muted" role="status">${e(l('impactsLoading'))}</p>`;
  } else if (!error) {
    body = `<p class="muted">${e(l('impactsEmpty'))}</p>`;
  }
  const errorBlock = error
    ? `<div class="cmdb-inline-error"><p class="form-error" role="alert">${e(l('impactsError'))} ${e(errorText)}</p>
      <button class="button secondary" type="button" data-action="change-impacts-retry">${e(l('impactsRetry'))}</button></div>`
    : '';
  const cursor = state.nextCursor ?? state.next_cursor ?? null;
  const more = cursor
    ? `<div class="cmdb-pagination"><button class="button secondary" type="button"
        data-action="change-impacts-more"${loading ? ' disabled' : ''}>${e(loading ? l('relationLoadingMore') : l('impactsMore'))}</button></div>`
    : '';
  return `<section class="change-section cmdb-impacts" data-change-impacts>
    <h3 tabindex="-1">${e(l('impacts'))}</h3>
    <p class="muted">${e(l('impactsIntro'))}</p>
    ${errorBlock}${body}${more}
  </section>`;
}

export const assetRelationsSection = assetRelationsPanel;
export const changeImpactsSection = changeImpactsPanel;
