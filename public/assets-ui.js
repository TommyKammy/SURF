// Stage 4 asset / CMDB views. The module is intentionally rendering-only:
// app.js owns routing, fetch and idempotency keys, while this file owns the
// list, detail, form and CSV preview markup. All user-entered values are
// escaped before they reach innerHTML.
import { escape as e, getLanguage, icon, number, options, time } from './ui.js';
import { empty, errorSlot } from './views/common.js';

export const assetStatuses = ['in_use', 'in_stock', 'maintenance', 'retired'];
export const assetCategories = ['device', 'software', 'service', 'network', 'other'];
export const importFields = [
  { key: 'assetTag', required: true },
  { key: 'name', required: true },
  { key: 'category', required: false },
  { key: 'status', required: false },
  { key: 'groupId', required: false },
  { key: 'assignedUserId', required: false },
  { key: 'serialNumber', required: false },
  { key: 'location', required: false },
  { key: 'notes', required: false },
];

const copy = {
  ja: {
    title: '資産・CMDB',
    intro: '利用できる資産だけを表示します。チケットとの関連、利用者と状態の履歴、CSV 取込を管理できます。',
    visibleOnly: '権限のない資産は一覧・候補・集計に含まれません。',
    newAsset: '資産を登録',
    importCsv: 'CSV 取込',
    search: '検索',
    searchPlaceholder: '資産ID・名称・シリアルで検索',
    all: 'すべて',
    status: '状態',
    category: '分類',
    group: '担当グループ',
    chooseGroup: '担当グループを選択',
    assignee: '利用者',
    unassigned: '未割り当て',
    autoGroup: '所属グループから自動',
    filter: '絞り込む',
    total: '総資産',
    inUse: '利用中',
    inStock: '在庫',
    maintenance: '保守中',
    retired: '廃止',
    unassignedCount: '未割当',
    linked: 'チケット関連',
    noAssets: '該当する資産はありません。',
    latest: '最新の100件を表示しています。条件を絞り込んでください。',
    statusInUse: '利用中',
    statusInStock: '在庫',
    statusMaintenance: '保守中',
    statusRetired: '廃止',
    categoryDevice: '端末',
    categorySoftware: 'ソフトウェア',
    categoryService: 'サービス',
    categoryNetwork: 'ネットワーク',
    categoryOther: 'その他',
    assetTag: '資産ID',
    name: '名称',
    serialNumber: 'シリアル番号',
    location: '設置場所',
    notes: '備考',
    ciGroup: 'CIグループ',
    os: 'OS',
    osVersion: 'OSバージョン',
    warrantyEnd: '保証期限',
    criticality: '重要度',
    businessOwner: '業務責任者',
    businessOwnerSearch: '業務責任者を検索',
    businessOwnerSearchPlaceholder: '氏名またはIDで検索',
    criticalityLow: '低',
    criticalityMedium: '中',
    criticalityHigh: '高',
    notSet: '未設定',
    updated: '更新日時',
    version: '版',
    readOnly: 'この資産は閲覧のみです。変更は担当グループのメンバーまたは管理者が行います。',
    edit: '編集',
    changeAssignee: '利用者を変更',
    linkTicket: 'チケットに関連付け',
    unlink: '関連付けを解除',
    relatedTickets: '関連チケット',
    noTickets: '関連するチケットはありません。',
    history: '状態・利用者の履歴',
    noHistory: '履歴はまだありません。',
    save: '保存',
    cancel: 'キャンセル',
    close: '閉じる',
    createTitle: '資産を登録',
    editTitle: '資産を編集',
    assignTitle: '利用者を変更',
    linkTitle: 'チケットに関連付け',
    keepEmpty: '空欄のまま保存すると解除します。',
    ticket: 'チケット',
    chooseTicket: 'チケットを選択',
    ticketId: 'チケットID',
    importTitle: '資産 CSV 取込',
    importIntro: '見出し行の列名を自動対応します。必要な列だけ手動で対応付けできます。不正な行は確定時に除外され、CSV にない資産は維持されます。',
    csv: 'CSV',
    csvPlaceholder: 'assetTag,name,category,status,groupId,assignedUserId,serialNumber,location,notes',
    hasHeader: '1行目は見出し行',
    defaultGroup: '既定の担当グループ',
    mapping: '列対応',
    auto: '自動検出',
    column: '{n}列目',
    preview: '差分を確認',
    confirmImport: '正常行を確定',
    importSummary: '取込プレビュー',
    rows: '行',
    action: '判定',
    create: '追加',
    update: '更新',
    unchanged: '変更なし',
    invalid: '不正',
    errors: 'エラー',
    changes: '差分',
    skipped: '不正な行は取込から除外されます。',
    noPreview: 'CSV を入力して差分を確認してください。',
    historyCreated: '登録',
    historyUpdated: '更新',
    historyAssigned: '利用者変更',
    historyStatus: '状態変更',
    historyLink: 'チケット関連付け',
    historyUnlink: 'チケット解除',
    historyImport: 'CSV 更新',
    sourceManual: '手動登録',
    sourceCsv: 'CSV 取込',
    fieldName: '名称',
    fieldCategory: '分類',
    fieldStatus: '状態',
    fieldGroupId: '担当グループ',
    fieldAssignedUserId: '利用者',
    fieldSerialNumber: 'シリアル番号',
    fieldLocation: '設置場所',
    fieldNotes: '備考',
    fieldOs: 'OS',
    fieldOsVersion: 'OSバージョン',
    fieldWarrantyEnd: '保証期限',
    fieldCriticality: '重要度',
    fieldBusinessOwnerId: '業務責任者',
    relatedAssets: '関連資産',
    noRelatedAssets: '関連する資産はありません。',
    suggestAssets: '関連付け候補',
    link: '関連付ける',
    openTicket: 'チケットを開く',
    source: '登録元',
  },
  en: {
    title: 'Assets & CMDB',
    intro: 'Only assets you can access are shown. Manage ticket links, status and assignee history, and CSV imports.',
    visibleOnly: 'Assets outside your permissions are excluded from lists, suggestions and counts.',
    newAsset: 'Add asset',
    importCsv: 'Import CSV',
    search: 'Search',
    searchPlaceholder: 'Search asset ID, name or serial',
    all: 'All',
    status: 'Status',
    category: 'Category',
    group: 'Assignment group',
    chooseGroup: 'Choose an assignment group',
    assignee: 'Assignee',
    unassigned: 'Unassigned',
    autoGroup: 'From group membership',
    filter: 'Filter',
    total: 'Total assets',
    inUse: 'In use',
    inStock: 'In stock',
    maintenance: 'Maintenance',
    retired: 'Retired',
    unassignedCount: 'Unassigned',
    linked: 'Ticket links',
    noAssets: 'No matching assets.',
    latest: 'Showing the latest 100. Narrow the filters.',
    statusInUse: 'In use',
    statusInStock: 'In stock',
    statusMaintenance: 'Maintenance',
    statusRetired: 'Retired',
    categoryDevice: 'Device',
    categorySoftware: 'Software',
    categoryService: 'Service',
    categoryNetwork: 'Network',
    categoryOther: 'Other',
    assetTag: 'Asset ID',
    name: 'Name',
    serialNumber: 'Serial number',
    location: 'Location',
    notes: 'Notes',
    ciGroup: 'CI group',
    os: 'OS',
    osVersion: 'OS version',
    warrantyEnd: 'Warranty end',
    criticality: 'Criticality',
    businessOwner: 'Business owner',
    businessOwnerSearch: 'Search business owners',
    businessOwnerSearchPlaceholder: 'Search by name or ID',
    criticalityLow: 'Low',
    criticalityMedium: 'Medium',
    criticalityHigh: 'High',
    notSet: 'Not set',
    updated: 'Updated',
    version: 'Version',
    readOnly: 'This asset is read-only. A member of its assignment group or an administrator can change it.',
    edit: 'Edit',
    changeAssignee: 'Change assignee',
    linkTicket: 'Link ticket',
    unlink: 'Unlink',
    relatedTickets: 'Related tickets',
    noTickets: 'No related tickets.',
    history: 'Status and assignee history',
    noHistory: 'No history yet.',
    save: 'Save',
    cancel: 'Cancel',
    close: 'Close',
    createTitle: 'Add asset',
    editTitle: 'Edit asset',
    assignTitle: 'Change assignee',
    linkTitle: 'Link a ticket',
    keepEmpty: 'Save an empty value to clear the assignment.',
    ticket: 'Ticket',
    chooseTicket: 'Choose a ticket',
    ticketId: 'Ticket ID',
    importTitle: 'Asset CSV import',
    importIntro: 'Header names are mapped automatically and each column can be mapped manually. Invalid rows are skipped on commit, and assets outside the CSV are kept.',
    csv: 'CSV',
    csvPlaceholder: 'assetTag,name,category,status,groupId,assignedUserId,serialNumber,location,notes',
    hasHeader: 'First row is a header',
    defaultGroup: 'Default assignment group',
    mapping: 'Column mapping',
    auto: 'Auto detect',
    column: 'Column {n}',
    preview: 'Preview diff',
    confirmImport: 'Commit valid rows',
    importSummary: 'Import preview',
    rows: 'Rows',
    action: 'Action',
    create: 'Create',
    update: 'Update',
    unchanged: 'Unchanged',
    invalid: 'Invalid',
    errors: 'Errors',
    changes: 'Changes',
    skipped: 'Invalid rows will be skipped.',
    noPreview: 'Enter CSV and preview the diff.',
    historyCreated: 'Created',
    historyUpdated: 'Updated',
    historyAssigned: 'Assignee changed',
    historyStatus: 'Status changed',
    historyLink: 'Ticket linked',
    historyUnlink: 'Ticket unlinked',
    historyImport: 'CSV updated',
    sourceManual: 'Manual',
    sourceCsv: 'CSV import',
    fieldName: 'Name',
    fieldCategory: 'Category',
    fieldStatus: 'Status',
    fieldGroupId: 'Assignment group',
    fieldAssignedUserId: 'Assignee',
    fieldSerialNumber: 'Serial number',
    fieldLocation: 'Location',
    fieldNotes: 'Notes',
    fieldOs: 'OS',
    fieldOsVersion: 'OS version',
    fieldWarrantyEnd: 'Warranty end',
    fieldCriticality: 'Criticality',
    fieldBusinessOwnerId: 'Business owner',
    relatedAssets: 'Related assets',
    noRelatedAssets: 'No related assets.',
    suggestAssets: 'Link suggestions',
    link: 'Link',
    openTicket: 'Open ticket',
    source: 'Source',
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

const statusKey = {
  in_use: 'statusInUse', in_stock: 'statusInStock',
  maintenance: 'statusMaintenance', retired: 'statusRetired',
};
const categoryKey = {
  device: 'categoryDevice', software: 'categorySoftware', service: 'categoryService',
  network: 'categoryNetwork', other: 'categoryOther',
};
const actionKey = { create: 'create', update: 'update', unchanged: 'unchanged', invalid: 'invalid' };
const historyKey = {
  created: 'historyCreated', updated: 'historyUpdated', assigned: 'historyAssigned',
  status: 'historyStatus', ticket_link: 'historyLink', ticket_unlink: 'historyUnlink', import: 'historyImport',
};
const fieldKey = {
  name: 'fieldName', category: 'fieldCategory', status: 'fieldStatus', groupId: 'fieldGroupId',
  assignedUserId: 'fieldAssignedUserId', serialNumber: 'fieldSerialNumber',
  location: 'fieldLocation', notes: 'fieldNotes',
  os: 'fieldOs', osVersion: 'fieldOsVersion', warrantyEnd: 'fieldWarrantyEnd',
  criticality: 'fieldCriticality', businessOwnerId: 'fieldBusinessOwnerId',
};
const badgeTone = { in_use: 'resolved', in_stock: 'pending', maintenance: 'open', retired: 'closed' };

// Device and service carry different CMDB attribute sets. Other categories
// deliberately have no extra inputs or detail rows.
export const categoryAttributeNames = Object.freeze({
  device: Object.freeze(['os', 'osVersion', 'warrantyEnd']),
  service: Object.freeze(['criticality', 'businessOwnerId']),
});
export const assetAttributeNames = Object.freeze([
  'os', 'osVersion', 'warrantyEnd', 'criticality', 'businessOwnerId',
]);
const attributeSnakeNames = {
  os: 'os', osVersion: 'os_version', warrantyEnd: 'warranty_end',
  criticality: 'criticality', businessOwnerId: 'business_owner_id',
};
const criticalityKey = {
  low: 'criticalityLow', medium: 'criticalityMedium', high: 'criticalityHigh',
};

export function assetStatusLabel(status) {
  return l(statusKey[status] ?? String(status));
}

export function assetCategoryLabel(category) {
  return l(categoryKey[category] ?? String(category));
}

export function importFieldLabel(key) {
  if (key === 'assetTag') return l('assetTag');
  if (key === 'groupId') return l('group');
  if (key === 'assignedUserId') return l('assignee');
  return l(fieldKey[key] ?? key);
}

function statusBadge(status) {
  return `<span class="badge ${e(badgeTone[status] ?? '')}"><i></i>${e(assetStatusLabel(status))}</span>`;
}

function displayValue(field, value, context = {}) {
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'status') return assetStatusLabel(value);
  if (field === 'category') return assetCategoryLabel(value);
  if (field === 'groupId') return (context.groups ?? []).find((group) => group.id === value)?.name ?? String(value);
  if (field === 'assignedUserId' || field === 'businessOwnerId') {
    return (context.users ?? []).find((user) => user.id === value)?.name ?? String(value);
  }
  if (field === 'criticality') return l(criticalityKey[value] ?? String(value));
  return String(value);
}

function valueOf(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function groupChoices(groups = []) {
  return Object.fromEntries(groups.map((group) => [group.id, group.name]));
}

function userChoices(users = [], current = null) {
  const entries = users.map((user) => [user.id, user.name]);
  if (current && current.assigned_user_id && !entries.some(([id]) => id === current.assigned_user_id)) {
    entries.push([current.assigned_user_id, current.assignee ?? current.assigned_user_id]);
  }
  return Object.fromEntries(entries);
}

function categoryChoices() {
  return Object.fromEntries(assetCategories.map((category) => [category, assetCategoryLabel(category)]));
}

function statusChoices() {
  return Object.fromEntries(assetStatuses.map((status) => [status, assetStatusLabel(status)]));
}

function criticalityChoices() {
  return Object.fromEntries(Object.entries(criticalityKey).map(([key, label]) => [key, l(label)]));
}

function attributeValue(asset = {}, key) {
  const value = asset[key] ?? asset[attributeSnakeNames[key] ?? key];
  return value === null || value === undefined ? '' : String(value);
}

function businessOwnerName(asset = {}, context = {}) {
  return asset.business_owner_name ?? asset.businessOwnerName
    ?? (context.users ?? []).find((user) => user.id === attributeValue(asset, 'businessOwnerId'))?.name
    ?? attributeValue(asset, 'businessOwnerId');
}

// Deduplicate by id and keep the current selection even when it falls outside
// the first page of active users (for example an inactive owner from detail).
export function businessOwnerOptions(users = [], selectedId = '', selectedLabel = '') {
  const entries = [];
  const seen = new Set();
  for (const user of users) {
    if (!user?.id) continue;
    const id = String(user.id);
    if (seen.has(id)) continue;
    seen.add(id);
    entries.push([id, user.name ?? id]);
  }
  const selected = String(selectedId ?? '');
  if (selected && !seen.has(selected)) entries.push([selected, selectedLabel || selected]);
  return Object.fromEntries(entries);
}

function businessOwnerChoices(users = [], asset = {}) {
  const selected = attributeValue(asset, 'businessOwnerId');
  return businessOwnerOptions(users, selected, businessOwnerName(asset));
}

function attributeInput(name, asset, context) {
  const value = attributeValue(asset, name);
  if (name === 'os') {
    return `<label>${e(l('os'))}<input name="os" maxlength="120" value="${e(value)}"></label>`;
  }
  if (name === 'osVersion') {
    return `<label>${e(l('osVersion'))}<input name="osVersion" maxlength="120" value="${e(value)}"></label>`;
  }
  if (name === 'warrantyEnd') {
    return `<label>${e(l('warrantyEnd'))}<input name="warrantyEnd" type="date" value="${e(value)}"></label>`;
  }
  if (name === 'criticality') {
    return `<label>${e(l('criticality'))}<select name="criticality">${options(criticalityChoices(), value, l('notSet'))}</select></label>`;
  }
  const users = context.users ?? [];
  // The options endpoint returns at most 50 users. Only add the search control
  // when that page may be incomplete; otherwise the plain dropdown is enough.
  const searchable = users.length >= 50;
  const search = searchable ? `<span class="search-field">${icon('search')}
    <input type="search" data-owner-search maxlength="80" autocomplete="off"
      placeholder="${e(l('businessOwnerSearchPlaceholder'))}" aria-label="${e(l('businessOwnerSearch'))}"></span>` : '';
  return `<label>${e(l('businessOwner'))}${search}
    <select name="businessOwnerId" data-owner-select>${options(businessOwnerChoices(users, asset), value, l('notSet'))}</select>
    ${searchable ? '<span class="muted" data-owner-search-status role="status"></span>' : ''}</label>`;
}

export function assetAttributeFields(
  asset = {}, context = {}, category = asset.category,
) {
  const names = categoryAttributeNames[category] ?? [];
  if (!names.length) return '';
  return `<div class="form-grid">${names
    .map((name) => attributeInput(name, asset, context)).join('')}</div>`;
}

export function assetAttributePayload(values = {}, category = '') {
  const payload = {};
  for (const name of categoryAttributeNames[category] ?? []) {
    const raw = values[name];
    const value = raw === null || raw === undefined ? '' : String(raw).trim();
    payload[name] = value === '' ? null : value;
  }
  return payload;
}

function assetAttributeDetail(asset = {}, context = {}) {
  const names = categoryAttributeNames[asset.category] ?? [];
  if (!names.length) return '';
  const rows = [
    `<dt>${e(l('ciGroup'))}</dt><dd>${e(asset.group_name ?? asset.groupName ?? '—')}</dd>`,
  ];
  for (const name of names) {
    const value = attributeValue(asset, name);
    if (name === 'criticality') {
      rows.push(`<dt>${e(l('criticality'))}</dt><dd>${e(value ? l(criticalityKey[value] ?? value) : '—')}</dd>`);
    } else if (name === 'businessOwnerId') {
      rows.push(`<dt>${e(l('businessOwner'))}</dt><dd>${e(value ? (businessOwnerName(asset, context) || value) : '—')}</dd>`);
    } else {
      const label = name === 'os' ? 'os' : name === 'osVersion' ? 'osVersion' : 'warrantyEnd';
      rows.push(`<dt>${e(l(label))}</dt><dd>${e(value || '—')}</dd>`);
    }
  }
  return rows.join('');
}

function metric(label, value, glyph, tone) {
  return `<div class="metric card"><div class="metric-icon ${tone}">${icon(glyph)}</div>
    <div><span>${e(label)}</span><strong>${e(value ?? 0)}</strong></div></div>`;
}

export function assetMetrics(counts = {}) {
  return `<div class="metrics">
    ${metric(l('total'), counts.total, 'inbox', 'blue')}
    ${metric(l('inUse'), counts.in_use, 'check', 'mint')}
    ${metric(l('inStock'), counts.in_stock, 'tickets', 'violet')}
    ${metric(l('maintenance'), counts.maintenance, 'clock', 'amber')}
  </div>
  <div class="metrics">
    ${metric(l('retired'), counts.retired, 'shield', 'violet')}
    ${metric(l('unassignedCount'), counts.unassigned, 'user', 'amber')}
    ${metric(l('linked'), counts.linked, 'tickets', 'blue')}
  </div>`;
}

export function assetFilters(params, context = {}) {
  const groups = context.groups ?? [];
  const users = context.users ?? [];
  return `<form id="asset-filters" class="filters" data-asset-filter>
    <label>${e(l('search'))}<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="80" value="${e(params.get('q'))}" placeholder="${e(l('searchPlaceholder'))}"></span></label>
    <label>${e(l('status'))}<select name="status">${options(statusChoices(), params.get('status'), l('all'))}</select></label>
    <label>${e(l('category'))}<select name="category">${options(categoryChoices(), params.get('category'), l('all'))}</select></label>
    ${groups.length ? `<label>${e(l('group'))}<select name="groupId">${options(groupChoices(groups), params.get('groupId'), l('all'))}</select></label>` : ''}
    ${users.length ? `<label>${e(l('assignee'))}<select name="assigneeId">${options(userChoices(users), params.get('assigneeId'), l('all'))}</select></label>` : ''}
    <button class="button secondary" type="submit">${e(l('filter'))}</button>
  </form>`;
}

function assetRow(asset, selectedId = '') {
  const selected = asset.id === selectedId;
  return `<button type="button" class="row operation-row${selected ? ' active' : ''}" data-open="${e(asset.id)}" data-row-id="${e(asset.id)}" aria-controls="item-detail" aria-expanded="${selected}">
    <span class="normal" aria-hidden="true">◇</span>
    <span class="operation-info"><strong>${e(asset.name)}</strong>${statusBadge(asset.status)}
      <small><span class="mono">${e(asset.asset_tag)}</span> · ${e(assetCategoryLabel(asset.category))} · ${e(asset.group_name ?? '')}${asset.assignee ? ` · ${e(asset.assignee)}` : ` · ${e(l('unassigned'))}`}</small></span>
  </button>`;
}

export function assetsPage(params, data = {}, user = {}) {
  const assets = data.assets ?? [];
  const canWrite = user.role === 'admin'
    || (user.role === 'agent' && (data.options?.groups?.length ?? 0) > 0);
  const actions = canWrite ? `<div class="form-actions">
    <button class="button secondary" type="button" data-action="asset-import">${e(l('importCsv'))}</button>
    <button class="button primary" type="button" data-action="asset-create">${e(l('newAsset'))}</button>
  </div>` : '';
  return `<div class="page-heading"><div><h1>${e(l('title'))}</h1><p>${e(l('intro'))}</p></div>${actions}</div>
    ${data.counts ? assetMetrics(data.counts) : ''}
    <section class="card">
      ${assetFilters(params, data.options ?? data)}
      <div class="list">${assets.length ? assets.map((asset) => assetRow(asset, params.get('id') ?? '')).join('') : empty(l('noAssets'))}</div>
      ${data.truncated ? `<p class="muted limit">${e(l('latest'))}</p>` : ''}
    </section>
    <p class="muted">${e(l('visibleOnly'))}</p>`;
}

function historyChangeList(changes, context) {
  if (!Array.isArray(changes) || !changes.length) return '';
  return `<ul class="history-changes">${changes.map((change) => `<li>${e(l(fieldKey[change.field] ?? change.field))}:
    ${e(displayValue(change.field, change.from, context))} → ${e(displayValue(change.field, change.to, context))}</li>`).join('')}</ul>`;
}

function historyItem(entry, context) {
  const detail = entry.detail ?? {};
  let body = '';
  if (entry.kind === 'status' && detail.from !== undefined) {
    body = `<p>${e(assetStatusLabel(detail.from))} → ${e(assetStatusLabel(detail.to))}</p>`;
  } else if (entry.kind === 'assigned' && detail.from !== undefined) {
    const from = entry.from_user ?? detail.from;
    const to = entry.to_user ?? detail.to;
    body = `<p>${e(from ?? l('unassigned'))} → ${e(to ?? l('unassigned'))}</p>`;
  } else if (entry.kind === 'ticket_link' && detail.number) {
    body = `<p>${e(number(detail.number, detail.kind === 'request' ? 'request' : 'incident'))} · ${e(detail.title ?? '')}</p>`;
  } else if (entry.kind === 'import') {
    body = historyChangeList(detail.changes, context);
  } else if (entry.kind === 'created') {
    body = `<p>${e(l(detail.source === 'csv' ? 'sourceCsv' : 'sourceManual'))}</p>`;
  } else if (entry.kind === 'updated' && Array.isArray(detail.fields)) {
    body = `<p>${detail.fields.map((field) => e(l(fieldKey[field] ?? field))).join(' · ')}</p>`;
  }
  return `<li><strong>${e(l(historyKey[entry.kind] ?? entry.kind))}</strong>
    <small>${e(entry.actor ?? '')} · ${time(entry.occurred_at)}</small>${body}</li>`;
}

function relatedTickets(asset, tickets, canManage, context) {
  if (!tickets.length) return `<p class="muted">${e(l('noTickets'))}</p>`;
  return `<ul class="request-list">${tickets.map((ticket) => `<li>
    <a href="#tickets?id=${e(ticket.id)}" data-open="${e(ticket.id)}">
      <span><strong>${e(ticket.title)}</strong><small>${e(number(ticket.number, ticket.kind))} · ${e(ticket.status)} · ${time(ticket.linked_at)}</small></span>${icon('chevron')}
    </a>${canManage ? `<button class="button secondary" type="button" data-action="asset-unlink" data-asset="${e(asset.id)}" data-ticket="${e(ticket.id)}">${e(l('unlink'))}</button>` : ''}
  </li>`).join('')}</ul>`;
}

export function assetPanel(asset, history = [], tickets = [], context = {}, user = {}, relations = context.relations, relationsPanel = context.relationsPanel) {
  const canManage = Boolean(asset.can_manage);
  const relationMarkup = typeof relationsPanel === 'function'
    ? relationsPanel(asset, relations ?? {})
    : '';
  const tools = canManage ? `<div class="tools">
    <button class="button secondary" type="button" data-action="asset-edit" data-id="${e(asset.id)}">${e(l('edit'))}</button>
    <button class="button secondary" type="button" data-action="asset-assign" data-id="${e(asset.id)}">${e(l('changeAssignee'))}</button>
    <button class="button secondary" type="button" data-action="asset-link" data-id="${e(asset.id)}">${e(l('linkTicket'))}</button>
  </div>` : `<p class="muted">${e(l('readOnly'))}</p>`;
  return `<div class="detail-meta">${statusBadge(asset.status)}<span>${e(assetCategoryLabel(asset.category))}</span><span>${e(asset.group_name ?? '')}</span></div>
    <dl class="props">
      <dt>${e(l('assetTag'))}</dt><dd class="mono">${e(asset.asset_tag)}</dd>
      <dt>${e(l('name'))}</dt><dd>${e(asset.name)}</dd>
      <dt>${e(l('assignee'))}</dt><dd>${e(asset.assignee ?? l('unassigned'))}</dd>
      ${assetAttributeDetail(asset, context)}
      <dt>${e(l('serialNumber'))}</dt><dd>${e(asset.serial_number ?? '—')}</dd>
      <dt>${e(l('location'))}</dt><dd>${e(asset.location ?? '—')}</dd>
      <dt>${e(l('notes'))}</dt><dd>${e(asset.notes ?? '—')}</dd>
      <dt>${e(l('updated'))}</dt><dd>${time(asset.updated_at)}</dd>
      <dt>${e(l('version'))}</dt><dd>${e(asset.version)}</dd>
    </dl>${tools}
    ${relationMarkup}
    <section class="section"><h3>${e(l('relatedTickets'))}</h3>${relatedTickets(asset, tickets, canManage, context)}</section>
    <section class="section"><h3>${e(l('history'))}</h3>
      ${history.length ? `<ol class="approval-history">${history.map((entry) => historyItem(entry, context)).join('')}</ol>` : `<p class="muted">${e(l('noHistory'))}</p>`}
    </section>`;
}

export function assetForm(asset = {}, context = {}, creating = false) {
  const groups = [...(context.groups ?? [])];
  if (asset.group_id && !groups.some((group) => group.id === asset.group_id)) {
    groups.push({ id: asset.group_id, name: asset.group_name ?? asset.group_id });
  }
  const users = context.users ?? [];
  const groupMap = groupChoices(groups);
  const userMap = userChoices(users, asset);
  const title = creating ? l('createTitle') : l('editTitle');
  return `<form id="${creating ? 'asset-create' : 'asset-edit'}" class="form-stack"${creating ? '' : ` data-id="${e(asset.id)}" data-version="${e(asset.version)}"`}>
    <h2>${e(title)}</h2>
    ${creating
      ? `<label>${e(l('assetTag'))}<input name="assetTag" required maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*" value="${e(valueOf(asset.asset_tag))}"></label>`
      : `<label>${e(l('assetTag'))}<span class="readonly-value mono">${e(asset.asset_tag)}</span></label>`}
    <label>${e(l('name'))}<input name="name" required maxlength="140" value="${e(valueOf(asset.name))}"></label>
    <div class="form-grid">
      <label>${e(l('category'))}<select name="category">${options(categoryChoices(), asset.category ?? 'other')}</select></label>
      <label>${e(l('status'))}<select name="status">${options(statusChoices(), asset.status ?? 'in_stock')}</select></label>
    </div>
    <div data-asset-attributes>${assetAttributeFields(asset, context, asset.category ?? 'other')}</div>
    <label>${e(l('group'))}<select name="groupId" required>${options(groupMap, asset.group_id ?? '', l('chooseGroup'))}</select></label>
    <label>${e(l('assignee'))}<select name="assignedUserId">${options(userMap, asset.assigned_user_id ?? '', l('unassigned'))}</select></label>
    <div class="form-grid">
      <label>${e(l('serialNumber'))}<input name="serialNumber" maxlength="120" value="${e(valueOf(asset.serial_number))}"></label>
      <label>${e(l('location'))}<input name="location" maxlength="200" value="${e(valueOf(asset.location))}"></label>
    </div>
    <label>${e(l('notes'))}<textarea name="notes" rows="3" maxlength="2000">${e(valueOf(asset.notes))}</textarea></label>
    ${errorSlot}<div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(l('cancel'))}</button>
      <button class="button primary">${e(l('save'))}</button>
    </div>
  </form>`;
}

export function assetAssignForm(asset, context = {}) {
  return `<form id="asset-assign" class="form-stack" data-id="${e(asset.id)}" data-version="${e(asset.version)}">
    <h2>${e(l('assignTitle'))}</h2>
    <p class="muted">${e(asset.asset_tag)} · ${e(asset.name)}</p>
    <label>${e(l('assignee'))}<select name="userId">${options(userChoices(context.users ?? [], asset), asset.assigned_user_id ?? '', l('unassigned'))}</select></label>
    <p class="muted">${e(l('keepEmpty'))}</p>
    ${errorSlot}<div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(l('cancel'))}</button>
      <button class="button primary">${e(l('save'))}</button>
    </div>
  </form>`;
}

export function assetLinkForm(asset, tickets = []) {
  const choices = Object.fromEntries(tickets.map((ticket) => [ticket.id, `${number(ticket.number, ticket.kind)} ${ticket.title}`]));
  const control = tickets.length
    ? `<select name="ticketId" required>${options(choices, '', l('chooseTicket'))}</select>`
    : `<input name="ticketId" required maxlength="36" placeholder="${e(l('ticketId'))}">`;
  return `<form id="asset-link" class="form-stack" data-id="${e(asset.id)}">
    <h2>${e(l('linkTitle'))}</h2>
    <p class="muted">${e(asset.asset_tag)} · ${e(asset.name)}</p>
    <label>${e(l('ticket'))}${control}</label>
    ${errorSlot}<div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(l('cancel'))}</button>
      <button class="button primary">${e(l('linkTicket'))}</button>
    </div>
  </form>`;
}

function columnChoices() {
  return Object.fromEntries(Array.from({ length: 20 }, (_, index) => [String(index), l('column', { n: index + 1 })]));
}

export function assetImportForm(context = {}, state = {}) {
  const groups = context.groups ?? [];
  const groupMap = groupChoices(groups);
  const mapping = state.mapping ?? {};
  return `<form id="asset-import" class="form-stack" data-asset-import>
    <h2>${e(l('importTitle'))}</h2>
    <p class="muted">${e(l('importIntro'))}</p>
    <label>${e(l('csv'))}<textarea name="csv" rows="8" required maxlength="40000" spellcheck="false" placeholder="${e(l('csvPlaceholder'))}">${e(valueOf(state.csv))}</textarea></label>
    <div class="form-grid">
      <label class="check"><input type="checkbox" name="hasHeader" value="true"${state.hasHeader ? ' checked' : ''}> ${e(l('hasHeader'))}</label>
      <label>${e(l('defaultGroup'))}<select name="defaultGroupId">${options(groupMap, state.defaultGroupId ?? '', l('autoGroup'))}</select></label>
    </div>
    <fieldset><legend>${e(l('mapping'))}</legend>
      <div class="form-grid">${importFields.map((field) => `<label>${e(importFieldLabel(field.key))}${field.required ? ' *' : ''}
        <select name="map.${field.key}">${options(columnChoices(), mapping[field.key] ?? '', l('auto'))}</select></label>`).join('')}</div>
    </fieldset>
    ${errorSlot}<div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(l('cancel'))}</button>
      <button class="button secondary" name="intent" value="preview">${e(l('preview'))}</button>
      <button class="button primary" name="intent" value="import">${e(l('confirmImport'))}</button>
    </div>
  </form>`;
}

function actionBadge(action) {
  const tone = { create: 'resolved', update: 'pending', unchanged: 'closed', invalid: 'rejected' }[action] ?? '';
  return `<span class="badge ${e(tone)}"><i></i>${e(l(actionKey[action] ?? action))}</span>`;
}

function previewRow(row, context) {
  const errors = row.errors?.length
    ? `<ul class="import-errors">${row.errors.map((error) => `<li>${e(importFieldLabel(error.field) ?? error.field)}: ${e(error.message)}</li>`).join('')}</ul>`
    : '';
  const changes = row.changes?.length ? historyChangeList(row.changes, context) : '';
  return `<tr class="${row.action === 'invalid' ? 'invalid-row' : ''}">
    <td>${e(row.line)}</td>
    <td class="mono">${e(row.asset_tag ?? row.assetTag ?? '')}</td>
    <td>${e(row.name ?? '')}</td>
    <td>${actionBadge(row.action)}</td>
    <td>${errors}${changes}</td>
  </tr>`;
}

export function importPreview(preview, context = {}) {
  if (!preview) return `<p class="muted">${e(l('noPreview'))}</p>`;
  const summary = preview.summary ?? {};
  const rows = preview.rows ?? [];
  return `<section class="section"><h3>${e(l('importSummary'))}</h3>
    <div class="metrics">
      ${metric(l('rows'), summary.total, 'inbox', 'blue')}
      ${metric(l('create'), summary.create, 'plus', 'mint')}
      ${metric(l('update'), summary.update, 'clock', 'amber')}
      ${metric(l('invalid'), summary.invalid, 'shield', 'violet')}
    </div>
    <div class="ticket-table"><table>
      <thead><tr><th scope="col">${e(l('rows'))}</th><th scope="col">${e(l('assetTag'))}</th><th scope="col">${e(l('name'))}</th><th scope="col">${e(l('action'))}</th><th scope="col">${e(l('changes'))} / ${e(l('errors'))}</th></tr></thead>
      <tbody>${rows.map((row) => previewRow(row, context)).join('')}</tbody>
    </table></div>
    ${summary.invalid ? `<p class="muted">${e(l('skipped'))}</p>` : ''}
    ${(summary.create ?? 0) + (summary.update ?? 0) > 0
      ? `<div class="form-actions"><button class="button primary" type="button" data-action="asset-import-commit">${e(l('confirmImport'))}</button></div>`
      : ''}
  </section>`;
}

function assetLinkRow(asset) {
  return `<a href="#assets?id=${e(asset.id)}" data-open="${e(asset.id)}">
    <span><strong>${e(asset.name)}</strong><small><span class="mono">${e(asset.asset_tag)}</span> · ${e(assetCategoryLabel(asset.category))} · ${e(asset.group_name ?? '')}</small></span>
    ${statusBadge(asset.status)}${icon('chevron')}
  </a>`;
}

export function ticketAssetsPanel(ticket, assets = []) {
  return `<section class="card padded"><h2>${e(l('relatedAssets'))}</h2>
    ${assets.length ? `<ul class="article-links">${assets.map((asset) => `<li data-row-id="${e(asset.id)}">${assetLinkRow(asset)}</li>`).join('')}</ul>` : empty(l('noRelatedAssets'))}
  </section>`;
}

export function assetSuggestions(ticket, assets = []) {
  if (!assets.length) return '';
  return `<section class="suggestions"><strong>${e(l('suggestAssets'))}</strong>
    ${assets.map((asset) => `<div class="suggestion-row"><span><strong>${e(asset.name)}</strong> <small class="mono">${e(asset.asset_tag)}</small></span>
      <button class="button secondary" type="button" data-action="ticket-asset-link" data-ticket="${e(ticket.id)}" data-asset="${e(asset.id)}">${e(l('link'))}</button></div>`).join('')}
  </section>`;
}
