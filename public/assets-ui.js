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
    stock:'貸与状況',available:'引当可能',reserved:'予約済み',shipped:'輸送中',received:'貸与中',
    reserve:'在庫を予約',ship:'発送',receive:'受領',recover:'未着機器を回収',withdraw:'運用離脱',releaseLoan:'予約取消',
    loanParent:'貸与申請の親作業票を開く',loanLocked:'貸与処理中です。割当と状態は申請の親作業票で管理します。',
    ledger: '機器台帳', kind: '機器種別', pc: 'PC', mobile: 'モバイル', peripheral: '周辺機器',
    product: '製品名・型番', assetDepartment: '台帳上の部署', userDepartment: '利用者の所属',
    ledgerSearch: '資産ID・名称・製品・部署・場所',
    review: '要確認', issue_department: '所属不一致', issue_inactive: '利用者が無効です',
    issue_category: '分類を端末に戻してください', issue_location: '設置場所が未登録です',
    issue_unregistered: '機器情報が未登録です', issue_unassigned: '利用中の機器に利用者がいません',
    issue_assigned: '在庫または廃止済みの機器に利用者がいます',
    ledgerHint: '設置場所も入力してください。利用者の所属と異なる部署は要確認として表示します。',
    mine: '自分の資産',
    mineIntro: 'あなたが利用者として登録されている資産です。',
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
    assigneeSearch: '利用者を検索',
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
    history: '活動履歴',
    noHistory: '履歴はまだありません。',
    historyLatest: '最新100件を表示しています。',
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
    historyRelationAdd: '関連を追加',
    historyRelationRemove: '関連を解除',
    historyChange: '変更',
    relationDependsOn: '依存している',
    relationDependsOnInverse: '依存されている',
    relationRunsOn: '上で稼働している',
    relationRunsOnInverse: '稼働を提供している',
    relationContains: '含む',
    relationContainsInverse: '含まれている',
    changeActionCreate: '計画を作成',
    changeActionEdit: '計画を編集',
    changeActionSubmit: '承認を依頼',
    changeActionDecision: '判断を記録',
    changeActionSchedule: '日程を確定',
    changeActionStart: '実施を開始',
    changeActionResult: '実施結果を保存',
    changeActionBackout: '切戻しを記録',
    changeActionReview: '事後レビューを保存',
    changeActionCancel: '計画を取消',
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
    viewAssets: '資産一覧',
    viewRenewals: '更新期限',
    contracts: '保証・サポート契約',
    contractsIntro: 'この資産に紐づく保証・サポート契約です。期限切れの契約も更新確認のため表示します。',
    contractsLoad: '契約を表示',
    contractsLoading: '契約を読み込んでいます…',
    contractsError: '契約を読み込めませんでした。',
    contractsDenied: 'この資産の契約を表示する権限がありません。',
    contractsRetry: '再読み込み',
    contractsReload: '最新の契約を表示',
    contractsEmpty: '登録されている保証・サポート契約はありません。',
    contractAdd: '契約を追加',
    contractEdit: '契約を編集',
    contractCreateTitle: '保証・サポート契約を追加',
    contractEditTitle: '保証・サポート契約を編集',
    contractKind: '契約の種類',
    contractKindWarranty: '保証',
    contractKindSupport: 'サポート', contractKindLease:'リース',
    transfer:'異動を反映',lend:'代替機を貸し出す',return:'返却を記録',restock:'点検後に在庫へ戻す',retire:'廃棄を確定',
    contractName: '契約名',
    contractContact: '連絡先',
    contractExpiresOn: '契約期限',
    contractExpired: '期限切れ',
    contractVersion: '版',
    contractSaved: '契約を追加しました。',
    contractUpdated: '契約を更新しました。',
    renewalTitle: '更新期限一覧',
    renewalIntro: '契約期限の近い順に表示します。期限切れの契約も更新確認のため含みます。',
    renewalGroup: '担当グループ',
    renewalAllGroups: 'すべてのグループ',
    renewalFilter: '絞り込む',
    renewalLoading: '更新期限を読み込んでいます…',
    renewalError: '更新期限を読み込めませんでした。',
    renewalDenied: '更新期限を表示する権限がありません。',
    renewalEmpty: '該当する契約はありません。',
    renewalTruncated: '次のページに続きがあります。',
    renewalExpiry: '期限',
    renewalAsset: '資産',
    renewalContract: '契約',
    renewalContact: '連絡先',
    renewalPrev: '前へ',
    renewalNext: '次へ',
    renewalPage: '{page} ページ',
    renewalRange: '{from}〜{to}件を表示',
    renewalExpired: '期限切れ',
    renewalOpenAsset: '資産詳細を開く',
    renewalFilterKeep: 'ページ移動してもグループ絞り込みを保持します。',
  },
  en: {
    title: 'Assets & CMDB',
    stock:'Loan status',available:'Available',reserved:'Reserved',shipped:'In transit',received:'On loan',
    reserve:'Reserved',ship:'Shipped',receive:'Received',recover:'Recovered',withdraw:'Withdrawn',releaseLoan:'Reservation cancelled',
    loanParent:'Open parent request',loanLocked:'Assignment and status are managed on the parent request ticket during the loan.',
    ledger: 'Equipment register', kind: 'Equipment type', pc: 'PC', mobile: 'Mobile', peripheral: 'Peripheral',
    product: 'Product / model', assetDepartment: 'Recorded department', userDepartment: 'Assignee department',
    ledgerSearch: 'ID, name, model, department or location',
    review: 'Needs review', issue_department: 'Department mismatch', issue_inactive: 'Inactive assignee',
    issue_category: 'Restore the Device category', issue_location: 'Missing location',
    issue_unregistered: 'Equipment details missing', issue_unassigned: 'In use without an assignee',
    issue_assigned: 'Stock or retired equipment has an assignee',
    ledgerHint: 'Enter a location too. Department mismatches are flagged for review.',
    mine: 'My assets',
    mineIntro: 'Assets assigned to you.',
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
    assigneeSearch: 'Search assignees',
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
    history: 'Activity history',
    noHistory: 'No history yet.',
    historyLatest: 'Showing the latest 100 events.',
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
    historyRelationAdd: 'Relation added',
    historyRelationRemove: 'Relation removed',
    historyChange: 'Change',
    relationDependsOn: 'Depends on',
    relationDependsOnInverse: 'Depended on by',
    relationRunsOn: 'Runs on',
    relationRunsOnInverse: 'Hosts',
    relationContains: 'Contains',
    relationContainsInverse: 'Contained in',
    changeActionCreate: 'Change created',
    changeActionEdit: 'Change edited',
    changeActionSubmit: 'Submitted for approval',
    changeActionDecision: 'Decision recorded',
    changeActionSchedule: 'Scheduled',
    changeActionStart: 'Implementation started',
    changeActionResult: 'Result recorded',
    changeActionBackout: 'Backout recorded',
    changeActionReview: 'Review recorded',
    changeActionCancel: 'Change cancelled',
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
    viewAssets: 'Assets',
    viewRenewals: 'Renewal dates',
    contracts: 'Warranty & support contracts',
    contractsIntro: 'Warranty and support contracts attached to this asset. Expired contracts remain visible for renewal follow-up.',
    contractsLoad: 'Show contracts',
    contractsLoading: 'Loading contracts…',
    contractsError: 'Could not load contracts.',
    contractsDenied: 'You do not have permission to view contracts for this asset.',
    contractsRetry: 'Reload',
    contractsReload: 'Refresh contracts',
    contractsEmpty: 'No warranty or support contracts are registered.',
    contractAdd: 'Add contract',
    contractEdit: 'Edit contract',
    contractCreateTitle: 'Add warranty or support contract',
    contractEditTitle: 'Edit warranty or support contract',
    contractKind: 'Contract type',
    contractKindWarranty: 'Warranty',
    contractKindSupport: 'Support', contractKindLease:'Lease',
    transfer:'Transfer applied',lend:'Issue a spare',return:'Record return',restock:'Restock after inspection',retire:'Confirm disposal',
    contractName: 'Contract name',
    contractContact: 'Contact',
    contractExpiresOn: 'Contract expiry',
    contractExpired: 'Expired',
    contractVersion: 'Version',
    contractSaved: 'Contract added.',
    contractUpdated: 'Contract updated.',
    renewalTitle: 'Renewal dates',
    renewalIntro: 'Contracts are ordered by expiry date. Expired contracts are included for renewal follow-up.',
    renewalGroup: 'Assignment group',
    renewalAllGroups: 'All groups',
    renewalFilter: 'Filter',
    renewalLoading: 'Loading renewal dates…',
    renewalError: 'Could not load renewal dates.',
    renewalDenied: 'You do not have permission to view renewal dates.',
    renewalEmpty: 'No matching contracts.',
    renewalTruncated: 'More contracts are available on the next page.',
    renewalExpiry: 'Expiry',
    renewalAsset: 'Asset',
    renewalContract: 'Contract',
    renewalContact: 'Contact',
    renewalPrev: 'Previous',
    renewalNext: 'Next',
    renewalPage: 'Page {page}',
    renewalRange: 'Showing {from}–{to}',
    renewalExpired: 'Expired',
    renewalOpenAsset: 'Open asset detail',
    renewalFilterKeep: 'The group filter is kept when moving between pages.',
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
  relation_add: 'historyRelationAdd', relation_remove: 'historyRelationRemove',
};
const relationTypeKey = {
  depends_on: { forward: 'relationDependsOn', inverse: 'relationDependsOnInverse' },
  runs_on: { forward: 'relationRunsOn', inverse: 'relationRunsOnInverse' },
  contains: { forward: 'relationContains', inverse: 'relationContainsInverse' },
};
const changeActionKey = {
  'change.create': 'changeActionCreate',
  'change.edit': 'changeActionEdit',
  'change.submit': 'changeActionSubmit',
  'change.decision': 'changeActionDecision',
  'change.schedule': 'changeActionSchedule',
  'change.start': 'changeActionStart',
  'change.result': 'changeActionResult',
  'change.backout': 'changeActionBackout',
  'change.review': 'changeActionReview',
  'change.cancel': 'changeActionCancel',
};
const fieldKey = {
  equipment: 'ledger', name: 'fieldName', category: 'fieldCategory', status: 'fieldStatus', groupId: 'fieldGroupId',
  assignedUserId: 'fieldAssignedUserId', serialNumber: 'fieldSerialNumber',
  location: 'fieldLocation', notes: 'fieldNotes',
  os: 'fieldOs', osVersion: 'fieldOsVersion', warrantyEnd: 'fieldWarrantyEnd',
  criticality: 'fieldCriticality', businessOwnerId: 'fieldBusinessOwnerId',
};
const badgeTone = { in_use: 'resolved', in_stock: 'pending', maintenance: 'open', retired: 'closed' };
const contractKindKey = { warranty: 'contractKindWarranty', support: 'contractKindSupport', lease:'contractKindLease' };
export const contractKinds = Object.freeze(['warranty', 'support']);
const renewalPageSize = 50;
const renewalMaxOffset = 1_000_000;

export function contractKindLabel(kind) {
  return l(contractKindKey[kind] ?? String(kind ?? ''));
}

function contractValue(contract = {}, camel, snake) {
  const source = contract && typeof contract === 'object' ? contract : {};
  const value = source[camel] ?? (snake ? source[snake] : undefined);
  return value === null || value === undefined ? '' : String(value);
}

function todayInTokyo() {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const part = (type) => parts.find((entry) => entry.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function expiryInfo(value, today = todayInTokyo()) {
  const text = value === null || value === undefined ? '' : String(value);
  return {
    text,
    valid: /^\d{4}-\d{2}-\d{2}$/.test(text),
    expired: /^\d{4}-\d{2}-\d{2}$/.test(text) && text < today,
  };
}

function expiryMarkup(value, today = todayInTokyo()) {
  const expiry = expiryInfo(value, today);
  if (!expiry.valid) return e(expiry.text || '—');
  return `<time datetime="${e(expiry.text)}">${e(expiry.text)}</time>
    ${expiry.expired ? `<span class="badge rejected contract-expired">${e(l('contractExpired'))}</span>` : ''}`;
}

function renewalOffsetFrom(params) {
  const raw = params.get('offset');
  if (raw === null || raw === '') return 0;
  if (!/^(0|[1-9]\d*)$/.test(raw)) return 0;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= renewalMaxOffset ? value : 0;
}

export function assetViewTabs(params, data = {}, user = {}) {
  const allowed = typeof data.contractAccess === 'boolean'
    ? data.contractAccess
    : user.role === 'admin'
      || (user.role === 'agent' && !data.auditor && !user.auditor);
  if (!allowed) return '';
  const groupId = params.get('groupId') ?? '';
  const assets = new URLSearchParams();
  const renewals = new URLSearchParams({ view: 'renewals' });
  if (groupId) {
    assets.set('groupId', groupId);
    renewals.set('groupId', groupId);
  }
  const renewalView = params.get('view') === 'renewals';
  return `<nav class="tabs asset-view-tabs" aria-label="${e(l('title'))}">
    <a href="#assets${assets.size ? '?' + e(assets.toString()) : ''}"${renewalView ? '' : ' aria-current="page"'}>${e(l('viewAssets'))}</a>
    <a href="#assets?${e(renewals.toString())}"${renewalView ? ' aria-current="page"' : ''}>${e(l('viewRenewals'))}</a>
  </nav>`;
}

function contractRow(contract, canManage, asset, today) {
  const id = contractValue(contract, 'id');
  const assetId = contractValue(contract, 'assetId', 'asset_id') || String(asset?.id ?? '');
  const kind = contractValue(contract, 'kind');
  const name = contractValue(contract, 'name') || '—';
  const contact = contractValue(contract, 'contact');
  const expiresOn = contractValue(contract, 'expiresOn', 'expires_on');
  const version = contractValue(contract, 'version');
  const expiry = expiryInfo(expiresOn, today);
  return `<li class="contract-row" data-contract-id="${e(id)}" data-contract-kind="${e(kind)}"
    data-contract-expires-on="${e(expiresOn)}">
    <div class="contract-row-head">
      <span class="contract-kind" data-kind="${e(kind)}">${e(contractKindLabel(kind))}</span>
      <strong>${e(name)}</strong>
      ${expiry.expired ? `<span class="badge rejected contract-expired">${e(l('contractExpired'))}</span>` : ''}
      ${canManage ? `<button class="button secondary contract-edit" type="button"
        data-action="asset-contract-edit" data-asset="${e(assetId)}" data-contract-id="${e(id)}">${e(l('contractEdit'))}</button>` : ''}
    </div>
    <dl class="contract-facts">
      <div><dt>${e(l('contractContact'))}</dt><dd>${e(contact || '—')}</dd></div>
      <div><dt>${e(l('contractExpiresOn'))}</dt><dd>${expiryMarkup(expiresOn)}</dd></div>
      <div><dt>${e(l('contractVersion'))}</dt><dd>${e(version || '—')}</dd></div>
    </dl>
  </li>`;
}

export function assetContractsPanel(asset = {}, state = {}) {
  const assetId = String(asset?.id ?? '');
  const contracts = (Array.isArray(state.contracts) ? state.contracts : []).filter((contract) => {
    const id = contractValue(contract, 'id');
    const linkedAssetId = contractValue(contract, 'assetId', 'asset_id');
    return Boolean(id) && (!linkedAssetId || linkedAssetId === assetId);
  });
  const loaded = Boolean(state.loaded);
  const loading = Boolean(state.loading);
  const error = state.error ?? null;
  const denied = Boolean(error && (error.status === 403 || error.status === 404));
  const canManage = Boolean(state.canManage) && !error;
  const offset = Number.isSafeInteger(state.offset) && state.offset >= 0
    && state.offset <= renewalMaxOffset ? state.offset : 0;
  const limit = Number.isSafeInteger(state.limit) && state.limit > 0
    ? state.limit : renewalPageSize;
  const truncated = Boolean(state.truncated);
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;
  const today = todayInTokyo();
  const head = `<div class="cmdb-section-head">
    <h3 tabindex="-1">${e(asset.companyContracts?(getLanguage()==='en'?'Warranty, support and lease contracts':'保証・サポート・リース契約'):l('contracts'))}</h3>
    <div class="contract-head-actions">
      ${loaded && !denied ? `<button class="button secondary" type="button"
        data-action="asset-contracts-reload" data-id="${e(assetId)}">${e(l('contractsReload'))}</button>` : ''}
      ${canManage && loaded ? `<button class="button primary" type="button"
        data-action="asset-contract-add" data-id="${e(assetId)}">${icon('plus')} ${e(l('contractAdd'))}</button>` : ''}
    </div>
  </div>`;
  let body = '';
  if (error) {
    const message = denied ? l('contractsDenied') : `${l('contractsError')} ${error.message ?? ''}`.trim();
    body = `<div class="cmdb-inline-error" data-contract-error data-status="${e(error.status ?? '')}">
      <p class="form-error" role="alert">${e(message)}</p>
      ${denied ? '' : `<button class="button secondary" type="button"
        data-action="asset-contracts-retry" data-id="${e(assetId)}">${e(l('contractsRetry'))}</button>`}
    </div>`;
  } else if (contracts.length) {
    body = `<ul class="contract-list" data-contract-list>${contracts
      .map((contract) => contractRow(contract, canManage, asset, today)).join('')}</ul>`;
    if (loading) body += `<p class="muted" role="status">${e(l('contractsLoading'))}</p>`;
  } else if (loading) {
    body = `<p class="muted" role="status">${e(l('contractsLoading'))}</p>`;
  } else if (!loaded) {
    body = `<p class="muted">${e(asset.companyContracts?(getLanguage()==='en'?'Check contracts and renewal dates.':'契約内容と更新期限を確認できます。'):l('contractsIntro'))}</p>
      <div class="form-actions contract-load-action"><button class="button secondary" type="button"
        data-action="asset-contracts-load" data-id="${e(assetId)}">${e(l('contractsLoad'))}</button></div>`;
  } else {
    body = `<p class="muted">${e(asset.companyContracts?(getLanguage()==='en'?'No contracts registered.':'登録されている契約はありません。'):l('contractsEmpty'))}</p>`;
  }
  const page = Math.floor(offset / limit) + 1;
  const pager = loaded && !error && (offset > 0 || truncated)
    ? `<div class="cmdb-pagination contract-pagination" data-contract-pagination>
      <button class="button secondary" type="button" data-action="asset-contracts-prev"
        data-offset="${e(prevOffset)}"${offset <= 0 ? ' disabled aria-disabled="true"' : ''}>${e(l('renewalPrev'))}</button>
      <span class="renewal-page">${e(l('renewalPage', { page }))}</span>
      <button class="button secondary" type="button" data-action="asset-contracts-next"
        data-offset="${e(nextOffset)}"${truncated && nextOffset <= renewalMaxOffset ? '' : ' disabled aria-disabled="true"'}>${e(l('renewalNext'))}</button>
    </div>`
    : '';
  return `<section class="section cmdb-relations asset-contracts" data-asset-contracts>
    ${head}${body}${pager}
  </section>`;
}

export function companyContractTitle(creating) {
  return getLanguage()==='en' ? (creating?'Add asset contract':'Edit asset contract')
    : (creating?'資産の契約を追加':'資産の契約を編集');
}

export function assetContractForm(asset = {}, contract = {}, creating = true) {
  const assetId = String(asset?.id ?? '');
  const contractId = contractValue(contract, 'id');
  const version = contractValue(contract, 'version');
  const kind = contractValue(contract, 'kind') || 'warranty';
  const name = contractValue(contract, 'name');
  const contact = contractValue(contract, 'contact');
  const expiresOn = contractValue(contract, 'expiresOn', 'expires_on');
  const title = asset.companyContracts ? companyContractTitle(creating) : creating ? l('contractCreateTitle') : l('contractEditTitle');
  const kindChoices = Object.fromEntries((asset.companyContracts?[...contractKinds,'lease']:contractKinds).map((value) => [value, contractKindLabel(value)]));
  return `<form id="${creating ? 'asset-contract-create' : 'asset-contract-edit'}"
    class="form-stack" data-asset-contract data-id="${e(assetId)}"
    ${creating ? '' : `data-contract-id="${e(contractId)}" data-version="${e(version)}"`}>
    <h2>${e(title)}</h2>
    <p class="muted"><span class="mono">${e(asset?.asset_tag ?? '')}</span> · ${e(asset?.name ?? '')}</p>
    <div class="form-grid">
      <label>${e(l('contractKind'))}<select name="kind" required>${options(kindChoices, kind)}</select></label>
      <label>${e(l('contractExpiresOn'))}<input name="expiresOn" type="date" required value="${e(expiresOn)}"></label>
    </div>
    <label>${e(l('contractName'))}<input name="name" required maxlength="160" value="${e(name)}"></label>
    <label>${e(l('contractContact'))}<input name="contact" required maxlength="200" value="${e(contact)}"></label>
    ${errorSlot}<div class="form-actions">
      <button type="button" class="button secondary" data-action="close">${e(l('cancel'))}</button>
      <button class="button primary">${e(l('save'))}</button>
    </div>
  </form>`;
}

export const contractForm = assetContractForm;

function renewalRow(row, today) {
  const contractId = contractValue(row, 'id');
  const assetId = contractValue(row, 'assetId', 'asset_id');
  if (!contractId || !assetId) return '';
  const assetTag = contractValue(row, 'assetTag', 'asset_tag');
  const assetName = contractValue(row, 'assetName', 'asset_name') || assetTag || assetId;
  const groupName = contractValue(row, 'groupName', 'group_name');
  const kind = contractValue(row, 'kind');
  const name = contractValue(row, 'name') || '—';
  const contact = contractValue(row, 'contact');
  const expiresOn = contractValue(row, 'expiresOn', 'expires_on');
  return `<tr data-renewal-id="${e(contractId)}" data-contract-id="${e(contractId)}"
    data-asset-id="${e(assetId)}" data-contract-kind="${e(kind)}">
    <td class="date" data-label="${e(l('renewalExpiry'))}">${expiryMarkup(expiresOn, today)}</td>
    <td data-label="${e(l('renewalAsset'))}"><a href="#assets?id=${e(encodeURIComponent(assetId))}" data-open="${e(assetId)}"
      title="${e(l('renewalOpenAsset'))}"><strong>${e(assetName)}</strong></a>
      <small class="renewal-asset-meta"><span class="mono">${e(assetTag)}</span>${groupName ? ` · ${e(groupName)}` : ''}</small></td>
    <td data-label="${e(l('contractKind'))}"><span class="contract-kind" data-kind="${e(kind)}">${e(contractKindLabel(kind))}</span></td>
    <td data-label="${e(l('renewalContract'))}">${e(name)}</td>
    <td data-label="${e(l('renewalContact'))}">${e(contact || '—')}</td>
  </tr>`;
}

export function renewalsPage(params, data = {}, user = {}) {
  const payload = data.renewals && !Array.isArray(data.renewals) && typeof data.renewals === 'object'
    ? data.renewals
    : data;
  const sourceRows = Array.isArray(payload.renewals) ? payload.renewals
    : Array.isArray(data.renewals) ? data.renewals : [];
  // The API already orders renewals. Repeating the stable expiry/id order here
  // keeps the view deterministic if it is rendered from a cached response.
  const rows = [...sourceRows].sort((left, right) => {
    const leftExpiry = contractValue(left, 'expiresOn', 'expires_on');
    const rightExpiry = contractValue(right, 'expiresOn', 'expires_on');
    if (leftExpiry !== rightExpiry) return leftExpiry < rightExpiry ? -1 : 1;
    const leftId = contractValue(left, 'id');
    const rightId = contractValue(right, 'id');
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  const error = data.error ?? (data.renewals instanceof Error ? data.renewals : null);
  const denied = Boolean(error && (error.status === 403 || error.status === 404));
  const truncated = Boolean(payload.truncated);
  const groups = data.options?.groups ?? data.groups ?? [];
  const groupId = params.get('groupId') ?? '';
  const offset = Number.isSafeInteger(data.offset) ? data.offset : renewalOffsetFrom(params);
  const limit = Number.isSafeInteger(data.limit) && data.limit > 0 ? data.limit : renewalPageSize;
  const today = todayInTokyo();
  const page = Math.floor(offset / limit) + 1;
  const from = rows.length ? offset + 1 : 0;
  const to = rows.length ? offset + rows.length : 0;
  const prevOffset = Math.max(0, offset - limit);
  const nextOffset = offset + limit;
  const filter = `<form id="asset-renewal-filters" class="filters" data-renewal-filter>
    <label>${e(l('renewalGroup'))}<select name="groupId">${options(groupChoices(groups), groupId, l('renewalAllGroups'))}</select></label>
    <button class="button secondary" type="submit">${e(l('renewalFilter'))}</button>
  </form>`;
  let body = '';
  if (error) {
    const message = denied ? l('renewalDenied') : `${l('renewalError')} ${error.message ?? ''}`.trim();
    body = `<div class="padded renewal-message" data-renewal-error data-status="${e(error.status ?? '')}">
      <p class="form-error" role="alert">${e(message)}</p>
      ${denied ? '' : `<button class="button secondary" type="button"
        data-action="asset-renewals-retry">${e(l('contractsRetry'))}</button>`}
    </div>`;
  } else if (rows.length) {
    body = `<div class="ticket-table"><table class="stack-table">
      <thead><tr><th scope="col">${e(l('renewalExpiry'))}</th><th scope="col">${e(l('renewalAsset'))}</th>
        <th scope="col">${e(l('contractKind'))}</th><th scope="col">${e(l('renewalContract'))}</th>
        <th scope="col">${e(l('renewalContact'))}</th></tr></thead>
      <tbody>${rows.map((row) => renewalRow(row, today)).join('')}</tbody>
    </table></div>
    ${truncated ? `<p class="muted limit">${e(l('renewalTruncated'))}</p>` : ''}
    <nav class="ticket-pagination renewal-pagination" aria-label="${e(l('renewalTitle'))}">
      <button class="button secondary" type="button" data-action="asset-renewals-prev"
        data-offset="${e(prevOffset)}"${offset <= 0 ? ' disabled aria-disabled="true"' : ''}>${e(l('renewalPrev'))}</button>
      <span class="renewal-page" data-renewal-page="${e(page)}">${e(l('renewalPage', { page }))}
        <small>${e(l('renewalRange', { from, to }))}</small></span>
      <button class="button secondary" type="button" data-action="asset-renewals-next"
        data-offset="${e(nextOffset)}"${truncated && nextOffset <= renewalMaxOffset ? '' : ' disabled aria-disabled="true"'}>${e(l('renewalNext'))}</button>
    </nav>`;
  } else if (offset > 0) {
    body = `<div class="padded renewal-message"><p class="muted">${e(l('renewalEmpty'))}</p>
      <div class="form-actions"><button class="button secondary" type="button"
        data-action="asset-renewals-prev" data-offset="${e(prevOffset)}">${e(l('renewalPrev'))}</button></div></div>`;
  } else {
    body = `<div class="padded renewal-message"><p class="muted">${e(l('renewalEmpty'))}</p></div>`;
  }
  return `<div class="page-heading"><div><h1>${e(l('renewalTitle'))}</h1><p>${e(l('renewalIntro'))}</p></div></div>
    ${assetViewTabs(params, data, user)}
    <section class="card">${filter}
      ${body}
    </section>
    <p class="muted">${e(l('renewalFilterKeep'))}</p>`;
}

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

function stockBadge(asset) {
  return ['reserved','shipped'].includes(asset.loan_state)
    ? `<span class="badge pending"><i></i>${e(l(asset.loan_state))}</span>` : statusBadge(asset.status);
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

function assigneeField(name, users, asset) {
  const search = users.length >= 50;
  return `${search ? `<label>${e(l('assigneeSearch'))}<span class="search-field">${icon('search')}
    <input type="search" data-assignee-search maxlength="80" autocomplete="off"
      placeholder="${e(l('businessOwnerSearchPlaceholder'))}"></span>
    <span class="muted" data-assignee-search-status role="status"></span></label>` : ''}
    <label>${e(l('assignee'))}<select name="${name}" data-assignee-select>${options(
      userChoices(users, asset), asset.assigned_user_id ?? '', l('unassigned'))}</select></label>`;
}

export function userChoices(users = [], current = null) {
  const entries = users.map(user => [user.id, [user.name, user.department, user.id].filter(Boolean).join(' · ')]);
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

function equipmentChoices() {
  return {pc:l('pc'), mobile:l('mobile'), peripheral:l('peripheral')};
}

function equipmentFields(asset) {
  return `<fieldset class="form-stack"><legend>${e(l('ledger'))}</legend>
    <div class="form-grid">
      <label>${e(l('kind'))}<select name="equipmentKind" required>${options(equipmentChoices(),
        asset.equipmentKind ?? asset.equipment_kind ?? '',l('notSet'))}</select></label>
      <label>${e(l('product'))}<input name="product" required maxlength="160" value="${e(asset.product ?? '')}"></label>
    </div>
    <label>${e(l('assetDepartment'))}<input name="assetDepartment" required maxlength="120"
      value="${e(asset.assetDepartment ?? asset.asset_department ?? '')}"></label>
    <small class="muted">${e(l('ledgerHint'))}</small>
  </fieldset>`;
}

function equipmentDetail(asset) {
  if (!asset.equipment_kind && !asset.ledger_issue) return '';
  return `<dt>${e(l('kind'))}</dt><dd>${e(asset.equipment_kind ? l(asset.equipment_kind) : '—')}</dd>
    <dt>${e(l('product'))}</dt><dd>${e(asset.product ?? '—')}</dd>
    <dt>${e(l('assetDepartment'))}</dt><dd>${e(asset.asset_department ?? '—')}</dd>
    <dt>${e(l('userDepartment'))}</dt><dd>${e(asset.user_department ?? '—')}</dd>
    ${asset.ledger_issue ? `<dt>${e(l('review'))}</dt><dd><strong>${e(l('issue_'+asset.ledger_issue))}</strong></dd>` : ''}`;
}

export function assetAttributeFields(
  asset = {}, context = {}, category = asset.category,
) {
  const names = categoryAttributeNames[category] ?? [];
  if (!names.length) return '';
  return `${category === 'device' && context.equipmentLedger ? equipmentFields(asset) : ''}
    <div class="form-grid">${names
    .map((name) => attributeInput(name, asset, context)).join('')}</div>`;
}

export function assetAttributePayload(values = {}, category = '') {
  const payload = {};
  if (category === 'device' && values.equipmentKind !== undefined) {
    payload.equipment = {kind:values.equipmentKind,product:values.product,department:values.assetDepartment};
  }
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
    ${counts.reserved || counts.shipped ? metric(l('reserved'),counts.reserved,'clock','amber')+
      metric(l('shipped'),counts.shipped,'tickets','blue') : ''}
  </div>`;
}

export function assetFilters(params, context = {}) {
  const groups = context.groups ?? [];
  const users = context.users ?? [];
  const selected = params.get('assigneeId');
  const people = userChoices(users, { assigned_user_id: selected, assignee: context.assigneeName });
  return `<form id="asset-filters" class="filters" data-asset-filter>
    <label>${e(l('search'))}<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="80" value="${e(params.get('q'))}" placeholder="${e(l(context.equipmentLedger ? 'ledgerSearch' : 'searchPlaceholder'))}"></span></label>
    <label>${e(l('status'))}<select name="status">${options(statusChoices(), params.get('status'), l('all'))}</select></label>
    <label>${e(l('category'))}<select name="category">${options(categoryChoices(), params.get('category'), l('all'))}</select></label>
    ${context.equipmentLedger ? `<label>${e(l('kind'))}<select name="equipmentKind">${options(equipmentChoices(),params.get('equipmentKind'),l('all'))}</select></label>
      <label>${e(l('stock'))}<select name="stock">${options({available:l('available'),reserved:l('reserved'),shipped:l('shipped'),received:l('received')},params.get('stock'),l('all'))}</select></label>
      <label>${e(l('ledger'))}<select name="ledger">${options({review:l('review'),department:l('issue_department')},params.get('ledger'),l('all'))}</select></label>` : ''}
    ${groups.length ? `<label>${e(l('group'))}<select name="groupId">${options(groupChoices(groups), params.get('groupId'), l('all'))}</select></label>` : ''}
    ${users.length ? `<label>${e(l('assignee'))}<select name="assigneeId">${options(people, selected, l('all'))}</select></label>`
      : selected ? `<input type="hidden" name="assigneeId" value="${e(selected)}">` : ''}
    <button class="button secondary" type="submit">${e(l('filter'))}</button>
  </form>`;
}

function assetRow(asset, selectedId = '') {
  const selected = asset.id === selectedId;
  return `<button type="button" class="row operation-row${selected ? ' active' : ''}" data-open="${e(asset.id)}" data-row-id="${e(asset.id)}" aria-controls="item-detail" aria-expanded="${selected}">
    <span class="normal" aria-hidden="true">◇</span>
    <span class="operation-info"><strong>${e(asset.name)}</strong>${stockBadge(asset)}
      <small><span class="mono">${e(asset.asset_tag)}</span> · ${e(asset.equipment_kind ? l(asset.equipment_kind) : assetCategoryLabel(asset.category))} · ${e(asset.group_name ?? '')}${asset.assignee ? ` · ${e(asset.assignee)}` : ` · ${e(l('unassigned'))}`}</small>
      ${asset.ledger_issue ? `<small><strong>${e(l('review'))} · ${e(l('issue_'+asset.ledger_issue))}</strong></small>` : ''}</span>
  </button>`;
}

export function assetsPage(params, data = {}, user = {}) {
  const assets = data.assets ?? [];
  const assignee = params.get('assigneeId');
  const mine = assignee && assignee === user.id;
  const canWrite = user.role === 'admin'
    || (user.role === 'agent' && (data.options?.groups?.length ?? 0) > 0);
  const actions = canWrite ? `<div class="form-actions">
    <button class="button secondary" type="button" data-action="asset-import">${e(l('importCsv'))}</button>
    <button class="button primary" type="button" data-action="asset-create">${e(l('newAsset'))}</button>
  </div>` : '';
  return `<div class="page-heading"><div><h1>${e(l(mine ? 'mine' : 'title'))}</h1><p>${e(l(mine ? 'mineIntro' : 'intro'))}</p></div>${actions}</div>
    ${assetViewTabs(params, data, user)}
    ${data.counts ? assetMetrics(data.counts) : ''}
    ${data.assetReview ? `<div class="form-actions"><a class="button secondary" href="#assets?view=inventory&section=mine">自分の棚卸に回答</a>
      ${user.role==='admin'?'<a class="button secondary" href="#assets?view=inventory">棚卸・異動・端末照合</a>':''}</div>`:''}
    ${expiryPanel(data.expiry)}
    <section class="card">
      ${assetFilters(params, { ...(data.options ?? data), assigneeName: mine ? user.name : assets[0]?.assignee })}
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

function relationHistoryLabel(type, direction) {
  const keys = relationTypeKey[type];
  return l(keys?.[direction === 'incoming' ? 'inverse' : 'forward'] ?? type);
}

function changeActionLabel(action) {
  const name = String(action ?? '');
  const key = changeActionKey[name.startsWith('change.') ? name : `change.${name}`];
  return key ? l(key) : name;
}

function changeHistoryNumber(value) {
  if (value === null || value === undefined || value === '') return '';
  const numeric = Number(value);
  return Number.isFinite(numeric) ? `CHG-${String(numeric).padStart(6, '0')}` : String(value);
}

function relationHistoryBody(detail) {
  const direction = detail.direction === 'incoming' ? 'incoming' : 'outgoing';
  const type = String(detail.type ?? '');
  const peerId = String(detail.peerId ?? '');
  const peerTag = String(detail.peerTag ?? '');
  const peerName = String(detail.peerName ?? detail.peerTag ?? detail.peerId ?? '');
  const peer = peerId
    ? `<a href="#assets?id=${e(encodeURIComponent(peerId))}">${e(peerName)}</a>`
    : e(peerName);
  const tag = peerTag && peerTag !== peerName ? ` <span class="mono">${e(peerTag)}</span>` : '';
  return `<p><span class="cmdb-relation-type" data-relation-type="${e(type)}"
    data-direction="${e(direction)}">${e(relationHistoryLabel(type, direction))}</span> ${peer}${tag}</p>`;
}

function changeHistoryBody(detail) {
  const changeId = String(detail.changeId ?? '');
  const label = [changeHistoryNumber(detail.number), String(detail.title ?? '')]
    .filter(Boolean).join(' · ');
  const text = label || changeId;
  if (!text) return '';
  const linked = changeId
    ? `<a href="#changes?id=${e(encodeURIComponent(changeId))}">${e(text)}</a>`
    : e(text);
  return `<p>${linked}</p>`;
}

function historyItem(entry, context) {
  const detail = entry.detail ?? {};
  let body = '';
  if (detail.movement) {
    body = `<p>${e(l(detail.movement==='cancel'?'releaseLoan':detail.movement))}</p>`;
  } else if (entry.kind === 'status' && detail.from !== undefined) {
    body = `<p>${e(assetStatusLabel(detail.from))} → ${e(assetStatusLabel(detail.to))}</p>`;
  } else if (entry.kind === 'assigned' && detail.from !== undefined) {
    const from = entry.from_user ?? detail.from;
    const to = entry.to_user ?? detail.to;
    body = `<p>${e(from ?? l('unassigned'))} → ${e(to ?? l('unassigned'))}</p>`;
  } else if (entry.kind === 'ticket_link' && detail.number) {
    body = `<p>${e(number(detail.number, detail.kind === 'request' ? 'request' : 'incident'))} · ${e(detail.title ?? '')}</p>`;
  } else if (entry.kind === 'relation_add' || entry.kind === 'relation_remove') {
    body = relationHistoryBody(detail);
  } else if (entry.kind === 'change') {
    body = changeHistoryBody(detail);
  } else if (entry.kind === 'import') {
    body = historyChangeList(detail.changes, context);
  } else if (entry.kind === 'created') {
    body = `<p>${e(l(detail.source === 'csv' ? 'sourceCsv' : 'sourceManual'))}</p>`;
  } else if (entry.kind === 'updated' && Array.isArray(detail.fields)) {
    body = `<p>${detail.fields.map((field) => e(l(fieldKey[field] ?? field))).join(' · ')}</p>`;
  }
  const label = entry.kind === 'change'
    ? (changeActionLabel(detail.action) || l('historyChange'))
    : l(historyKey[entry.kind] ?? entry.kind);
  const reason = typeof detail.reason === 'string' && detail.reason ? `<p>${e(detail.reason)}</p>` : '';
  return `<li><strong>${e(label)}</strong>
    <small>${e(entry.actor ?? '')} · ${time(entry.occurred_at)}</small>${body}${reason}</li>`;
}

function historyTime(entry) {
  const value = Date.parse(entry?.occurred_at ?? '');
  return Number.isFinite(value) ? value : 0;
}

function historyActivityOrder(left, right) {
  return historyTime(right) - historyTime(left);
}

function relatedTickets(asset, tickets, canManage, context) {
  if (!tickets.length) return `<p class="muted">${e(l('noTickets'))}</p>`;
  return `<ul class="request-list">${tickets.map((ticket) => `<li>
    <a href="#tickets?id=${e(ticket.id)}" data-open="${e(ticket.id)}">
      <span><strong>${e(ticket.title)}</strong><small>${e(number(ticket.number, ticket.kind))} · ${e(ticket.status)} · ${time(ticket.linked_at)}</small></span>${icon('chevron')}
    </a>${canManage ? `<button class="button secondary" type="button" data-action="asset-unlink" data-asset="${e(asset.id)}" data-ticket="${e(ticket.id)}">${e(l('unlink'))}</button>` : ''}
  </li>`).join('')}</ul>`;
}

export function assetPanel(asset, history = [], tickets = [], context = {}, user = {}, relations = context.relations, relationsPanel = context.relationsPanel, contracts = context.contracts) {
  const canManage = Boolean(asset.can_manage);
  const entries = (Array.isArray(history) ? [...history] : []).sort(historyActivityOrder);
  const relationMarkup = typeof relationsPanel === 'function'
    ? relationsPanel(asset, relations ?? {})
    : '';
  const contractAccess = typeof context.contractAccess === 'boolean'
    ? context.contractAccess
    : user.role === 'admin'
      || (user.role === 'agent' && !context.auditor && !user.auditor);
  const contractMarkup = contractAccess ? assetContractsPanel(asset, contracts ?? {}) : '';
  const tools = canManage ? `<div class="tools">
    ${asset.loan_state ? `<p class="muted">${e(l('loanLocked'))}</p>
      ${asset.loan_parent ? `<a href="#ticket/${e(encodeURIComponent(asset.loan_parent))}">${e(l('loanParent'))}</a>` : ''}` : asset.lifecycle?.locked ? '' : `
    <button class="button secondary" type="button" data-action="asset-edit" data-id="${e(asset.id)}">${e(l('edit'))}</button>
    <button class="button secondary" type="button" data-action="asset-assign" data-id="${e(asset.id)}">${e(l('changeAssignee'))}</button>`}
    <button class="button secondary" type="button" data-action="asset-link" data-id="${e(asset.id)}">${e(l('linkTicket'))}</button>
  </div>` : `<p class="muted">${e(l('readOnly'))}</p>`;
  return `<div class="detail-meta">${stockBadge(asset)}<span>${e(assetCategoryLabel(asset.category))}</span><span>${e(asset.group_name ?? '')}</span></div>
    <dl class="props">
      <dt>${e(l('assetTag'))}</dt><dd class="mono">${e(asset.asset_tag)}</dd>
      <dt>${e(l('name'))}</dt><dd>${e(asset.name)}</dd>
      <dt>${e(l('assignee'))}</dt><dd>${user.role === 'admin' && asset.assigned_user_id
        ? `<a href="#users?id=${e(encodeURIComponent(asset.assigned_user_id))}">${e(asset.assignee ?? asset.assigned_user_id)}</a>`
        : e(asset.assignee ?? l('unassigned'))}</dd>
      ${equipmentDetail(asset)}
      ${assetAttributeDetail(asset, context)}
      <dt>${e(l('serialNumber'))}</dt><dd>${e(asset.serial_number ?? '—')}</dd>
      <dt>${e(l('location'))}</dt><dd>${e(asset.location ?? '—')}</dd>
      <dt>${e(l('notes'))}</dt><dd>${e(asset.notes ?? '—')}</dd>
      <dt>${e(l('updated'))}</dt><dd>${time(asset.updated_at)}</dd>
      <dt>${e(l('version'))}</dt><dd>${e(asset.version)}</dd>
    </dl>${tools}
    ${canManage ? lifecyclePanel(asset) : ''}
    ${relationMarkup}
    ${contractMarkup}
    <section class="section"><h3>${e(l('relatedTickets'))}</h3>${relatedTickets(asset, tickets, canManage, context)}</section>
    <section class="section"><h3>${e(l('history'))}</h3>
      ${entries.length ? `<ol class="approval-history">${entries.map((entry) => historyItem(entry, context)).join('')}</ol>
        ${entries.length >= 100 ? `<p class="muted">${e(l('historyLatest'))}</p>` : ''}` : `<p class="muted">${e(l('noHistory'))}</p>`}
    </section>`;
}

export function assetForm(asset = {}, context = {}, creating = false) {
  const groups = [...(context.groups ?? [])];
  if (asset.group_id && !groups.some((group) => group.id === asset.group_id)) {
    groups.push({ id: asset.group_id, name: asset.group_name ?? asset.group_id });
  }
  const users = context.users ?? [];
  const groupMap = groupChoices(groups);
  const title = creating ? l('createTitle') : l('editTitle');
  const device = !creating && asset.companyContracts && asset.category === 'device';
  const categories = device ? {device:assetCategoryLabel('device')} : categoryChoices();
  const states = device && asset.status !== 'in_stock'
    ? {[asset.status]:assetStatusLabel(asset.status)} : statusChoices();
  if (device && asset.status !== 'retired') delete states.retired;
  return `<form id="${creating ? 'asset-create' : 'asset-edit'}" class="form-stack"${creating ? '' : ` data-id="${e(asset.id)}" data-version="${e(asset.version)}"`}>
    <h2>${e(title)}</h2>
    ${creating
      ? `<label>${e(l('assetTag'))}<input name="assetTag" required maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*" value="${e(valueOf(asset.asset_tag))}"></label>`
      : `<label>${e(l('assetTag'))}<span class="readonly-value mono">${e(asset.asset_tag)}</span></label>`}
    <label>${e(l('name'))}<input name="name" required maxlength="140" value="${e(valueOf(asset.name))}"></label>
    <div class="form-grid">
      <label>${e(l('category'))}<select name="category">${options(categories, asset.category ?? 'other')}</select></label>
      <label>${e(l('status'))}<select name="status">${options(states, asset.status ?? 'in_stock')}</select></label>
    </div>
    <div data-asset-attributes>${assetAttributeFields(asset, context, asset.category ?? 'other')}</div>
    <label>${e(l('group'))}<select name="groupId" required>${options(groupMap, asset.group_id ?? '', l('chooseGroup'))}</select></label>
    ${assigneeField('assignedUserId', users, asset)}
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
    <p class="muted">${e(asset.asset_tag)} · ${e(asset.name)}</p>
    ${assigneeField('userId', context.users ?? [], asset)}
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
    <td data-label="${e(l('rows'))}">${e(row.line)}</td>
    <td class="mono" data-label="${e(l('assetTag'))}">${e(row.asset_tag ?? row.assetTag ?? '')}</td>
    <td data-label="${e(l('name'))}">${e(row.name ?? '')}</td>
    <td data-label="${e(l('action'))}">${actionBadge(row.action)}</td>
    <td data-label="${e(l('changes'))} / ${e(l('errors'))}">${errors}${changes}</td>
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
    <div class="ticket-table"><table class="stack-table">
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
    ${stockBadge(asset)}${icon('chevron')}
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

function expiryPanel(mail) {
  if(!mail?.items?.length) return '';
  const en=getLanguage()==='en';
  return `<section class="card padded" data-expiry><h2>${en?'Contract expiry · simulated mail':'契約満了のお知らせ（模擬メール）'}</h2>
    <ul class="list">${mail.items.map(m=>`<li><a href="#assets?id=${e(encodeURIComponent(m.asset_id))}">
      <strong>${e(m.asset_tag)}</strong> · ${e(contractKindLabel(m.kind))} · ${e(m.expires_on)}</a>
      <small>${time(m.sent_at)}</small></li>`).join('')}</ul>
    ${mail.truncated?`<p>${en?'First 50 shown. See renewals for more.':'先頭50件を表示しています。契約更新一覧で全件を確認してください。'}</p>`:''}</section>`;
}

function lifecyclePanel(asset) {
  const life=asset.lifecycle;
  if (!life || (!life.actions.length && !life.pairs.length && !life.certificates?.length)) return '';
  const en=getLanguage()==='en';
  const text=(ja,english)=>en?english:ja;
  const certificate=kind=>kind==='erase'?text('消去証明書','Erasure certificate'):text('廃棄証明書','Disposal certificate');
  const proof=kind=>`<label>${certificate(kind)}<select name="${kind}" required><option value="">—</option>
    ${life.files.map(f=>`<option value="${e(f.id)}">#${e(f.number)} · ${e(f.filename)}</option>`).join('')}
    </select></label>`;
  const form=mode=>{
    const disposal=mode==='retire';
    const unavailable=disposal && life.files.length<2;
    return `<details class="section"><summary>${e(l(mode))}</summary>
      ${disposal?`<p>${text('関連作業票に非公開PDFを2通添付し、検査後に再表示してください。資産ID・発行元・内容を照合のうえ選択します。確定後は在庫に戻せません。',
      'Attach two private PDFs to a linked ticket and reload after inspection. Check the asset ID, issuer and contents. Disposal is final.')}</p>`:''}
      <form class="form-stack" data-lifecycle="${mode}" data-id="${e(asset.id)}" data-version="${e(asset.version)}">
        ${mode==='lend'?`<label>${text('引当可能な同種の代替機の資産ID','Available spare asset ID of the same type')}<input name="assetTag" maxlength="40" required></label>`:''}
        ${disposal?proof('erase')+proof('disposal'):`<label>${text('使用・保管場所','Location')}<input name="location" maxlength="200" required></label>`}
        <label>${text('確認記録','Inspection / handover record')}<input name="reason" required maxlength="400"></label>
        ${disposal?`<label><input type="checkbox" name="verified" required> ${text('現物と両証明書の一致を確認しました','Both certificates match this device')}</label>`:''}
        ${errorSlot}<div class="form-actions"><button class="button secondary" ${unavailable?'disabled':''}>${e(l(mode))}</button></div>
      </form></details>`;
  };
  return `<section class="section" data-lifecycle-panel><h3>${text('代替機・返却・廃棄','Replacement and return')}</h3>
    ${life.pairs.map(p=>`<p>${p.is_original?text('代替機','Spare'):text('元機器','Original')}
      <a href="#assets?id=${e(encodeURIComponent(p.id))}">${e(p.asset_tag)}</a> · ${time(p.started)} →
      ${p.ended?time(p.ended):text('貸出中','On loan')}</p>`).join('')}
    ${life.side==='original'?`<p>${text('代替機の資産詳細から先に返却を記録してください。','Return the spare first on its asset page.')}</p>`:''}
    ${(life.certificates??[]).map(c=>`<p>${certificate(c.kind)} <a href="#ticket/${e(encodeURIComponent(c.ticket_id))}">${e(c.filename)}</a></p>`).join('')}
    ${life.actions.map(form).join('')}</section>`;
}
