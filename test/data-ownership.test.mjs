import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../local/runtime.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const docPath = new URL('../docs/data-ownership.md', import.meta.url);
const CLASSES = ['正本', 'ほかから受け取った写し', '作り直せるもの', 'それ以外'];
const KIND_PREFIX = /^(監査|送信予定|送信の控え|実行の記録|履歴|ジョブの待ち行列|回数制限|一時の状態|適用済みの移行|模擬の相手先):/;
const REQUIRED_COPY = [
  'surf_scim_users','surf_scim_groups','surf_scim_group_members','surf_entra_bindings',
  'surf_app_contacts','surf_notice_templates','surf_catalog_owner_policy','surf_reply_policy',
];
const REQUIRED_OTHER = [
  'local_sessions','surf_oidc_sessions','surf_oidc_states','surf_scim_requests','surf_scim_gates',
  'surf_contract_locks','surf_restore_pending','surf_company','local_migrations',
  'delivery_messages','delivery_events','delivery_sink','report_mailings','surf_expiry_mail','surf_count_mail',
  'surf_mock_accounts','surf_mock_apps','surf_mock_deployments','surf_mock_devices','chat_threads','surf_channel_messages',
];
const REQUIRED_REBUILD = ['policy_clauses','ticket_sla_due','surf_intune_results'];
const NOT_REBUILD = ['catalog_managers','ci_change_activity','ticket_sla','ticket_sla_scan_cursors','surf_intune_runs','monthly_reports'];
const USER_ITEMS = ['氏名','メール','有効/無効','役割','部署','役職','上長','言語','ログインの紐付け','所属','SCIM グループ（SCIM Groups）'];
const TABLE1_HEADER = 'データの種類（日本語名） | 正本を持つアプリ | SURFでの保存先 | 変えられる入口 | 変えられる人 | 会社による違い';
const TABLE2_HEADER = '項目 | 受け取り元と方法 | SURFで変えてよいか（決まり） | 画面で実際に変えられるか | 食い違った時に使う値 | 連携しない会社の正本';
const TABLE3_HEADER = 'テーブル | 分類 | データの種類 | 内容・備考';

function parseRows(markdown, headingPrefix, header, columns) {
  const lines = markdown.split('\n');
  const at = lines.findIndex((line) => line.startsWith('## ') && line.startsWith(headingPrefix));
  assert.ok(at >= 0, `heading not found: ${headingPrefix}`);
  let i = at + 1;
  while (i < lines.length && lines[i] !== '| ' + header + ' |') {
    if (/^## /.test(lines[i])) break;
    i += 1;
  }
  assert.equal(lines[i], '| ' + header + ' |', `table header: ${headingPrefix}`);
  i += 2;
  const rows = [];
  while (i < lines.length && lines[i].startsWith('|')) {
    const cells = lines[i].slice(1, -1).split('|').map((cell) => cell.trim());
    assert.equal(cells.length, columns, `column count: ${lines[i]}`);
    rows.push(cells);
    i += 1;
  }
  return rows;
}

function parseOwnershipDoc(markdown) {
  const version = /^- 確かめた版: `main` の `([0-9a-f]{7,40})` にこの変更を加えた版$/m.exec(markdown);
  const date = /^- 確かめた日: (\d{4}-\d{2}-\d{2})$/m.exec(markdown);
  const typeRows = [];
  for (const cells of parseRows(markdown, '## 表1', TABLE1_HEADER, 6)) {
    const stores = [...cells[2].matchAll(/`([a-z][a-z0-9_]*)`/g)].map((match) => match[1]);
    assert.ok(cells[0].length > 0, 'table1 data type');
    assert.ok(cells[1].length > 0, 'table1 app');
    assert.ok(stores.length > 0, `table1 stores: ${cells[0]}`);
    assert.ok(cells[3].includes('ほかは入口の一覧を参照'), `table1 entrance: ${cells[0]}`);
    typeRows.push({ dataType: cells[0], app: cells[1], stores, entrance: cells[3], people: cells[4], difference: cells[5] });
  }
  const types = new Map();
  for (const row of typeRows) {
    if (!types.has(row.dataType)) types.set(row.dataType, { rows: [], stores: new Set() });
    const entry = types.get(row.dataType);
    entry.rows.push(row);
    for (const store of row.stores) entry.stores.add(store);
  }
  const table2 = parseRows(markdown, '## 表2', TABLE2_HEADER, 6).map((cells) => ({
    item: cells[0], source: cells[1], rule: cells[2], screen: cells[3], conflict: cells[4], nonintegrated: cells[5],
  }));
  const table3 = new Map();
  for (const [tableCell, classification, dataTypeCell, note] of parseRows(markdown, '## 表3', TABLE3_HEADER, 4)) {
    const table = /^`([a-z][a-z0-9_]*)`$/.exec(tableCell)?.[1];
    assert.ok(table, `table3 name: ${tableCell}`);
    assert.equal(table3.has(table), false, `duplicate table ${table}`);
    const type = dataTypeCell === '—' ? '—' : dataTypeCell;
    table3.set(table, { classification, type, note });
  }
  return { version: version?.[1] ?? null, date: date?.[1] ?? null, typeRows, types, table2, table3 };
}

function validateOwnershipDoc(markdown, expectedTables, staticD1, staticOther, entrypointPairs, entrypointPaths) {
  const errors = [];
  if (!/^- 確かめた版: `main` の `[0-9a-f]{7,40}` にこの変更を加えた版$/m.test(markdown)) errors.push('version format');
  const dateMatch = /^- 確かめた日: (\d{4}-\d{2}-\d{2})$/m.exec(markdown);
  if (!dateMatch) errors.push('date format');
  else {
    const date = dateMatch[1];
    const parsed = new Date(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) errors.push('invalid date');
  }
  let parsed;
  try {
    parsed = parseOwnershipDoc(markdown);
  } catch (error) {
    return [`parse error: ${error.message}`];
  }
  const { typeRows, types, table2, table3 } = parsed;
  if (!markdown.includes('監査') || !markdown.includes('ほかから受け取った写し') || !markdown.includes('作り直せるもの') || !markdown.includes('それ以外')) {
    errors.push('classification rules missing');
  }
  const canonicalStores = new Set();
  for (const [dataType, info] of types) {
    if (/^[A-Za-z0-9_-]+$/.test(dataType)) errors.push(`table1 English data type: ${dataType}`);
    if (/の保存先。$/.test(dataType)) errors.push(`table1 vague data type: ${dataType}`);
    for (const row of info.rows) {
      for (const table of row.stores) {
        canonicalStores.add(table);
        const row3 = table3.get(table);
        if (!row3) errors.push(`table1 references unknown table: ${table}`);
        else if (row3.classification !== '正本') errors.push(`table1 store is not canonical: ${table} (${row3.classification})`);
        else if (row3.type !== dataType) errors.push(`table1 type mismatch: ${table} (${row3.type} vs ${dataType})`);
      }
    }
  }
  const directoryRows = typeRows.filter((row) => row.dataType === '利用者・部署・所属');
  if (directoryRows.length < 2
    || !directoryRows.some((row) => row.difference.includes('連携しない会社'))
    || !directoryRows.some((row) => row.difference.includes('連携する会社'))) {
    errors.push('directory company split rows missing');
  }
  for (const table of canonicalStores) {
    if (table.startsWith('surf_mock_') || table === 'restore_reports') errors.push(`non-business table in table1: ${table}`);
  }
  const typeNames = new Set(types.keys());
  for (const [table, info] of table3) {
    if (!CLASSES.includes(info.classification)) {
      errors.push(`invalid classification: ${table} -> ${info.classification || '(empty)'}`);
      continue;
    }
    if (info.note.length === 0) errors.push(`empty note: ${table}`);
    if (/の保存先。$/.test(info.note)) errors.push(`generic note: ${table}`);
    if (info.classification === '正本') {
      if (!typeNames.has(info.type) || info.type === '—') errors.push(`missing data type: ${table} -> ${info.type}`);
      else if (!types.get(info.type).stores.has(table)) errors.push(`canonical table missing from table1 stores: ${table}`);
      if (!canonicalStores.has(table)) errors.push(`canonical table not in table1: ${table}`);
    } else {
      if (info.type !== '—') errors.push(`non-canonical table has data type: ${table} -> ${info.type}`);
      if (info.classification === 'それ以外' && !KIND_PREFIX.test(info.note)) {
        errors.push(`other note lacks kind: ${table}`);
      }
      if (info.classification === '作り直せるもの' && !/(作り直す|再計算)/.test(info.note)) {
        errors.push(`rebuild note lacks process: ${table}`);
      }
    }
  }
  for (const table of REQUIRED_COPY) {
    if (table3.get(table)?.classification !== 'ほかから受け取った写し') errors.push(`copy classification required: ${table}`);
  }
  for (const table of REQUIRED_OTHER) {
    if (table3.get(table)?.classification !== 'それ以外') errors.push(`other classification required: ${table}`);
  }
  for (const table of REQUIRED_REBUILD) {
    if (table3.get(table)?.classification !== '作り直せるもの') errors.push(`rebuild classification required: ${table}`);
  }
  for (const table of NOT_REBUILD) {
    if (table3.get(table)?.classification === '作り直せるもの') errors.push(`must not be rebuild: ${table}`);
  }
  for (const table of ['users', 'departments']) {
    const row = table3.get(table);
    if (row?.classification !== '正本') errors.push(`mixed table must be canonical: ${table}`);
    if (!row?.note.includes('表2')) errors.push(`mixed note must reference table2: ${table}`);
  }
  if (!table3.get('users')?.note.includes('混在')) errors.push('users mixed note missing');
  const opNote = table3.get('operation_notes');
  if (opNote?.classification !== '正本') errors.push('operation_notes must be canonical');
  if (!/唯一の保存先/.test(opNote?.note ?? '') || !/operations\.detail/.test(opNote?.note ?? '')
    || !/reasonRecorded/.test(opNote?.note ?? '') || !/監査には入れない/.test(markdown)) {
    errors.push('operation_notes classification/note missing');
  }
  if (!/入社/.test(table3.get('fulfillment_templates')?.note ?? '') || !/退職/.test(table3.get('fulfillment_templates')?.note ?? '')
    || !/ひな形/.test(table3.get('fulfillment_templates')?.note ?? '')) {
    errors.push('fulfillment_templates note missing onboarding/offboarding');
  }
  const noteValues = [...table3.values()].map((row) => row.note);
  if (new Set(noteValues).size !== noteValues.length) errors.push('duplicate table3 notes');
  for (const table of expectedTables) {
    if (!table3.has(table)) errors.push(`missing table row: ${table}`);
  }
  for (const table of table3.keys()) {
    if (!expectedTables.has(table)) errors.push(`unknown table row: ${table}`);
  }
  if (staticD1 && staticOther) {
    const documented = new Set(table3.keys());
    for (const table of staticD1) if (!documented.has(table)) errors.push(`static table not documented: ${table}`);
    for (const table of documented) if (!staticD1.has(table)) errors.push(`documented table not in static DDL: ${table}`);
    for (const table of staticOther) if (documented.has(table)) errors.push(`other sqlite table in D1 table3: ${table}`);
    if (staticOther.has('binding') && !markdown.includes('`binding`')) errors.push('other sqlite binding not documented');
    if (staticOther.has('attempts') && !markdown.includes('`attempts`')) errors.push('other sqlite attempts not documented');
  }
  const itemNames = table2.map((row) => row.item);
  for (const item of USER_ITEMS) {
    if (!itemNames.includes(item)) errors.push(`table2 user row missing: ${item}`);
  }
  for (const forbidden of ['不在', '通知設定', '監査人の付与', '承認の委任']) {
    if (itemNames.some((item) => item.includes(forbidden))) errors.push(`table2 received-only row should be in table1: ${forbidden}`);
  }
  for (const row of table2) {
    if (!row.source || !row.rule || !row.screen || !row.conflict || !row.nonintegrated) errors.push(`table2 empty cell: ${row.item}`);
  }
  if (!/SCIM Groups[^\n]*`surf_scim_groups`[^\n]*`surf_scim_group_members`[^\n]*`support_groups`[^\n]*`memberships`[^\n]*写さない/.test(markdown)) {
    errors.push('SCIM group mapping rule missing');
  }
  if (!/PUT[^\n]*PATCH[^\n]*省略/.test(markdown)) errors.push('SCIM PUT/PATCH omitted-field rule missing');
  if (!/画面が止めていない|止めていない/.test(markdown)) errors.push('screen enforcement rule missing');
  for (const match of markdown.matchAll(/\b(GET|POST|PUT|PATCH|DELETE|HEAD) (\/api\/v1\/[A-Za-z0-9_./:{}-]+)/g)) {
    if (!entrypointPairs?.has(match[0])) errors.push(`documented entrance not in entrypoints: ${match[0]}`);
  }
  for (const match of markdown.matchAll(/`(\/api\/v1\/[A-Za-z0-9_./:{}-]+)`/g)) {
    if (!entrypointPaths?.has(match[1])) errors.push(`documented path not in entrypoints: ${match[1]}`);
  }
  for (const required of [
    'quarantine/', 'approved/', 'policies/', 'history.sqlite', 'localStorage', 'POLICY_EMBEDDINGS',
    'policy_clauses', 'indexClauses', 'backfillPolicyClauses', 'ticket_sla_due', 'storeSlaDue',
    'surf_intune_results', 'surf_intune_compare', 'collect', 'surf_restore_pending', 'surf_company',
    'surf_notice_templates', 'surf_app_contacts', 'surf_reply_policy', 'surf_catalog_owner_policy',
    'surf-restore-access',
  ]) {
    if (!markdown.includes(required)) errors.push(`missing storage/rebuild fact: ${required}`);
  }
  return errors;
}

function stripSqlComments(text) {
  return text.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripJsComments(text) {
  let out = '';
  for (let i = 0; i < text.length;) {
    if (text.startsWith('//', i)) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    const quote = text[i];
    if (quote === "'" || quote === '"' || quote === '`') {
      let j = i + 1;
      out += quote;
      while (j < text.length) {
        if (text[j] === '\\') { out += text.slice(j, j + 2); j += 2; continue; }
        if (quote === '`' && text[j] === '$' && text[j + 1] === '{') {
          let depth = 1;
          let k = j + 2;
          while (k < text.length && depth) {
            if (text[k] === '{') depth += 1;
            else if (text[k] === '}') depth -= 1;
            k += 1;
          }
          j = k;
          continue;
        }
        if (text[j] === quote) { out += quote; j += 1; break; }
        out += text[j];
        j += 1;
      }
      i = j;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

async function walk(dir, extensions) {
  const files = [];
  async function visit(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await visit(full);
      else if (extensions.some((extension) => entry.name.endsWith(extension))) files.push(full);
    }
  }
  await visit(dir);
  return files.sort();
}

async function extractStaticTables() {
  const ddl = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?!IF\b)["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?|DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?|ALTER\s+TABLE\s+["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?\s+RENAME\s+TO\s+["`]?([A-Za-z_][A-Za-z0-9_]*)["`]?/gi;
  const operationsFrom = (text) => [...text.matchAll(ddl)].map((match) => ({
    op: match[1] ? 'create' : match[2] ? 'drop' : 'rename',
    name: (match[1] || match[2])?.toLowerCase(),
    from: match[3]?.toLowerCase(),
    to: match[4]?.toLowerCase(),
  }));
  const d1 = new Set();
  const other = new Set();
  const sources = new Map();
  const apply = (text, file, isJs) => {
    const cleaned = isJs ? stripJsComments(text) : stripSqlComments(text);
    const otherSqlite = isJs && /new\s+DatabaseSync/.test(cleaned) && /history\.sqlite/.test(cleaned);
    for (const operation of operationsFrom(cleaned)) {
      const target = otherSqlite ? other : d1;
      if (operation.op === 'create') {
        target.add(operation.name);
        if (!sources.has(operation.name)) sources.set(operation.name, file);
      } else if (operation.op === 'drop') {
        target.delete(operation.name);
      } else if (operation.op === 'rename') {
        target.delete(operation.from);
        target.add(operation.to);
        sources.set(operation.to, file);
      }
    }
  };
  const migrations = (await readdir(join(root, 'migrations'))).filter((name) => name.endsWith('.sql')).sort();
  for (const name of migrations) {
    const file = join(root, 'migrations', name);
    apply(await readFile(file, 'utf8'), file, false);
  }
  for (const file of await walk(join(root, 'local'), ['.sql'])) apply(await readFile(file, 'utf8'), file, false);
  for (const file of await walk(join(root, 'local'), ['.mjs'])) apply(await readFile(file, 'utf8'), file, true);
  for (const file of await walk(join(root, 'src'), ['.ts'])) apply(await readFile(file, 'utf8'), file, true);
  const backupCommon = await readFile(join(root, 'local/backup-common.mjs'), 'utf8');
  const runtimeOnly = /export\s+const\s+RESTORE_PENDING_TABLE\s*=\s*'([^']+)'/.exec(backupCommon)?.[1];
  assert.equal(runtimeOnly, 'surf_restore_pending');
  d1.add(runtimeOnly);
  return { d1, other, sources, runtimeOnly };
}

async function readEntrypointsFromSource() {
  const source = await readFile(join(root, 'src/entrypoints.ts'), 'utf8');
  const entries = [...source.matchAll(/e\('([A-Z]+)', '([^']+)', '([^']+)'[,)]/g)];
  return {
    pairs: new Set(entries.map(([, method, path]) => `${method} ${path}`)),
    paths: new Set(entries.map(([, , path]) => path)),
  };
}

async function sqliteTables(db) {
  const result = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name",
  ).all();
  return result.results.map((row) => row.name);
}

let devApp;
let companyApp;
let devTables;
let companyTables;
let doc;
let staticResult;
let entrypointInfo;

before(async () => {
  devApp = await start();
  const expiresAt = Date.now() + 86_400_000;
  companyApp = await start({
    company: {
      id: 'alpha', mode: 'demo', intake: true, proposals: 'open', channelDemo: true, contractorDemo: true,
      approvers: ['manager'], managerAlternates: ['alternate-manager'], entraLinks: { 'e-1': 'agent' },
      caseClients: [{
        grant: {
          company: 'alpha', client: 'monitor', source: 'monitor', purpose: 'monitoring', enabled: true,
          mode: 'machine', coverage: 'linked', scopes: ['incident.read', 'request.read'],
          groups: ['helpdesk'], expiresAt,
        },
        perMinute: 30, keys: [{ digest: 'a'.repeat(64), expiresAt }],
      }],
      requestDrafts: [{
        client: 'monitor', itemId: 'trial-laptop', mode: 'open', fields: ['device'],
        recipients: [{ ref: 'r1', userId: 'requester', department: '総務' }],
      }],
      reportClients: [{ company: 'alpha', id: 'report-a', perMinute: 30, digest: 'b'.repeat(64), expiresAt }],
      scheduler: { keys: [{ digest: 'd'.repeat(64), expiresAt }] },
      scim: { provider: 'scim', keys: [{ digest: 'c'.repeat(64), expiresAt }] },
      contacts: { '営業管理': { email: 'sales@example.test', owner: 'agent' } },
      noticeTemplates: { 'ticket.created': { subject: '受付', body: '{title}\n{link}' } },
    },
  });
  devTables = await sqliteTables(devApp.db);
  companyTables = await sqliteTables(companyApp.db);
  doc = await readFile(docPath, 'utf8');
  staticResult = await extractStaticTables();
  entrypointInfo = await readEntrypointsFromSource();
});

after(async () => {
  await companyApp?.mf.dispose();
  await devApp?.mf.dispose();
});

test('the documented ownership tables match dev, all-feature company and static DDL', async () => {
  const runtimeRaw = new Set([...devTables, ...companyTables]);
  const runtimeExpected = new Set([...runtimeRaw, staticResult.runtimeOnly]);
  assert.ok(devTables.length > 100, `dev tables: ${devTables.length}`);
  assert.ok(companyTables.length > devTables.length, 'company launch should add local tables');
  assert.equal(runtimeRaw.has('surf_restore_pending'), false, 'restore pending is created only by the restore CLI');
  assert.deepEqual([...staticResult.d1].sort(), [...runtimeExpected].sort());
  assert.deepEqual([...staticResult.other].sort(), ['attempts', 'binding']);
  assert.deepEqual(validateOwnershipDoc(doc, runtimeExpected, staticResult.d1, staticResult.other, entrypointInfo.pairs, entrypointInfo.paths), []);
  const parsed = parseOwnershipDoc(doc);
  assert.ok(parsed.table3.size >= 200, `table3 rows: ${parsed.table3.size}`);
  const counts = {};
  for (const info of parsed.table3.values()) counts[info.classification] = (counts[info.classification] || 0) + 1;
  for (const cls of CLASSES) assert.ok((counts[cls] ?? 0) > 0, `classification count: ${cls}`);
  assert.equal(parsed.table2.filter((row) => USER_ITEMS.includes(row.item)).length, USER_ITEMS.length);
});

test('ownership document mutations fail validation', () => {
  const expected = staticResult.d1;
  const valid = () => validateOwnershipDoc(doc, expected, expected, staticResult.other, entrypointInfo.pairs, entrypointInfo.paths);
  assert.deepEqual(valid(), []);

  const dropped = doc.replace(/^\| `tickets` \| 正本 \| [^\n]*\n/m, '');
  assert.notEqual(dropped, doc);
  const dropErrors = validateOwnershipDoc(dropped, expected, expected, staticResult.other, entrypointInfo.pairs, entrypointInfo.paths);
  assert.ok(dropErrors.some((error) => error.includes('missing table row: tickets')), dropErrors.join('\n'));

  const emptyClassification = doc.replace(/^\| `replies` \| 正本 \|/m, '| `replies` |  |');
  assert.notEqual(emptyClassification, doc);
  const classErrors = validateOwnershipDoc(emptyClassification, expected, expected, staticResult.other, entrypointInfo.pairs, entrypointInfo.paths);
  assert.ok(classErrors.some((error) => error.includes('invalid classification: replies')), classErrors.join('\n'));

  const withUnknown = doc.replace(
    '\n\n## 会社DB以外の保存先',
    '\n| `not_a_real_table` | それ以外 | — | 追加された未知の表。 |\n\n## 会社DB以外の保存先',
  );
  assert.notEqual(withUnknown, doc);
  const unknownErrors = validateOwnershipDoc(withUnknown, expected, expected, staticResult.other, entrypointInfo.pairs, entrypointInfo.paths);
  assert.ok(unknownErrors.some((error) => error.includes('unknown table row: not_a_real_table')), unknownErrors.join('\n'));

  const badEntrance = doc.replace('`POST /api/v1/tickets`（ほかは入口の一覧を参照）', '`POST /api/v1/no-such-tickets`（ほかは入口の一覧を参照）');
  assert.notEqual(badEntrance, doc);
  const entranceErrors = validateOwnershipDoc(badEntrance, expected, expected, staticResult.other, entrypointInfo.pairs, entrypointInfo.paths);
  assert.ok(entranceErrors.some((error) => error.includes('documented entrance not in entrypoints')), entranceErrors.join('\n'));
});
