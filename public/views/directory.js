import { escape as e, icon, options, t } from '../ui.js';
import { operationRow, statusChip } from './common.js';

export function usersPage(params, users, departments, selectedId = '', truncated = false, sync = null) {
  return `<div class="page-heading"><div><h1>${e(t('ユーザー一覧'))}</h1><p>${e(t('社員のプロフィール、所属、ロールと利用資産を管理します。'))}</p></div>
    ${sync ? `<button class="button secondary" type="button" data-action="entra-sync"
      data-company="${e(sync.company)}" data-revision="${e(sync.revision+1)}">${e(t('Entra ID 同期（模擬）'))}</button>`:''}
    <button class="primary" type="button" data-action="directory-create" data-kind="users">${e(t('＋ 新規登録'))}</button></div>
    <section class="card">
      <form id="filters" class="filters" data-directory-filter="users">
        <label>${e(t('検索'))}<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="120" value="${e(params.get('q'))}" placeholder="${e(t('氏名・メール・部署・ロール・状態で検索'))}"></span></label>
        <label>${e(t('所属部署'))}<select name="department">${options(Object.fromEntries(departments.map((department) => [department.name, department.name])), params.get('department'), t('すべて'))}</select></label>
        <label>${e(t('ロール'))}<select name="role">${options({requester:'リクエスタ',agent:'エージェント',admin:'管理者'}, params.get('role'), t('すべて'))}</select></label>
        <label>${e(t('状態'))}<select name="status">${options({active:'有効',inactive:'無効'}, params.get('status'), t('すべて'))}</select></label>
        <button class="button secondary" type="submit">${e(t('絞り込む'))}</button>
      </form>
      <div class="list">${users.length ? users.map((user) => operationRow({
        id: user.id,
        title: t(user.name),
        subtitle: `${e(user.email ?? '—')} · ${e(user.department ?? t('未設定'))} · ${e(t(roleLabel(user.role)))} · ${e(t('利用資産'))} ${Number(user.asset_count ?? 0)}`,
        state: statusChip(user.active),
        selected: user.id === selectedId,
      })).join('') : `<p class="empty">${e(t('該当するユーザーはありません。'))}</p>`}</div>
      ${truncated ? `<p class="muted limit">${e(t('先頭の100件を表示しています。条件を絞り込んでください。'))}</p>` : ''}
    </section>`;
}

function identitySection(identity) {
  if (!identity) return '';
  const status = identity.status === 'linked' ? '設定済み'
    : identity.status === 'other' ? '別の発行元' : '未設定';
  const hints = [];
  if (identity.self) hints.push('自分の紐付けは変えられません。');
  if (identity.managed_by_scim) hints.push('SCIM で管理しているため、IdP 側で変更してください。');
  if (!identity.editable && !hints.length) hints.push('この利用者の紐付けは変更できません。');
  const value = identity.external_id ?? t('未設定');
  return `<section class="section" data-user-identity><h3>${e(t('ログインの紐付け'))}</h3>
    <dl class="props">
      <dt>${e(t('状態'))}</dt><dd>${e(t(status))}</dd>
      <dt>${e(t('固有ID'))}</dt><dd class="${identity.external_id ? 'mono' : 'muted'}">${e(value)}</dd>
    </dl>
    ${hints.length ? `<p class="muted">${hints.map((hint) => e(t(hint))).join(' ')}</p>`
      : `<div class="tools"><button class="button secondary" type="button" data-action="user-identity">${e(t(identity.status === 'unlinked' ? '紐付けを設定' : '紐付けを変更'))}</button></div>`}
  </section>`;
}

export function userPanel(user, assetsPanel = '') {
  const groups = user.groups ?? [];
  return `<dl class="props">
      <dt>${e(t('メールアドレス'))}</dt><dd>${e(user.email ?? '—')}</dd>
      <dt>${e(t('所属部署'))}</dt><dd>${e(user.department ?? t('未設定'))}</dd>
      <dt>${e(t('役職'))}</dt><dd>${e(user.job_title ?? t('未設定'))}</dd>
      <dt>${e(t('上長'))}</dt><dd>${e(t(user.manager_name ?? user.manager_id ?? '')) || e(t('未設定'))}</dd>
      <dt>${e(t('ロール'))}</dt><dd>${e(t(roleLabel(user.role)))}</dd>
      <dt>${e(t('状態'))}</dt><dd>${statusChip(user.active)}</dd>
    </dl>
    <div class="tools"><button class="button secondary" type="button" data-action="directory-edit" data-kind="users" data-id="${e(user.id)}">${e(t('設定を編集'))}</button></div>
    ${identitySection(user.identity)}
    ${assetsPanel}
    <section class="section"><h3>${e(t('所属グループ'))}</h3>
      ${groups.length ? `<div class="member-links">${groups.map((group) => `<a href="#groups?id=${e(group.id)}" data-open="${e(group.id)}">${e(group.name)}</a>`).join('')}</div>` : `<p class="muted">${e(t('所属グループはありません'))}</p>`}
    </section>
    ${(user.impactItems ?? []).length ? `<section class="section"><h3>${e(t('引継ぎの影響'))}</h3><ul>${user.impactItems.map((item) => `<li>${e(t(item.label))}: ${e(item.count)}${e(t('件'))}</li>`).join('')}</ul></section>` : ''}
    ${(user.approval_history ?? []).length ? `<section class="section"><h3>${e(t('過去の承認'))}</h3><ol class="approval-history">${user.approval_history.map((entry) => `<li><strong>${e(entry.title)}</strong><small>${e(t(entry.step === 'manager' ? '上長' : 'システム責任者'))} · ${e(t(entry.decision === 'approve' ? '承認' : entry.decision === 'reject' ? '却下' : '差し戻し'))} · ${e(entry.decided_at)}</small></li>`).join('')}</ol></section>` : ''}`;
}

export function groupsPage(params, groups, selectedId = '', truncated = false) {
  return `<div class="page-heading"><div><h1>${e(t('担当グループ一覧'))}</h1><p>${e(t('作業の割当先とメンバーを管理します。'))}</p></div>
    <button class="primary" type="button" data-action="directory-create" data-kind="groups">${e(t('＋ 新規登録'))}</button></div>
    <section class="card">
      <form id="filters" class="filters" data-directory-filter="groups">
        <label>${e(t('検索'))}<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="120" value="${e(params.get('q'))}" placeholder="${e(t('グループ名・番号・状態で検索'))}"></span></label>
        <label>${e(t('状態'))}<select name="status">${options({active:'有効',inactive:'無効'}, params.get('status'), t('すべて'))}</select></label>
        <button class="button secondary" type="submit">${e(t('絞り込む'))}</button>
      </form>
      <div class="list">${groups.length ? groups.map((group) => operationRow({
        id: group.id,
        title: group.name,
        subtitle: `${e(group.member_count ?? group.members?.length ?? 0)}${e(t('名'))} · ${e(t('未完了チケット'))} ${e(group.open_ticket_count ?? 0)}`,
        state: statusChip(group.active),
        selected: group.id === selectedId,
      })).join('') : `<p class="empty">${e(t('該当するグループはありません。'))}</p>`}</div>
      ${truncated ? `<p class="muted limit">${e(t('先頭の100件を表示しています。条件を絞り込んでください。'))}</p>` : ''}
    </section>`;
}

export function groupPanel(group) {
  const members = group.members ?? [];
  return `<dl class="props">
      <dt>${e(t('状態'))}</dt><dd>${statusChip(group.active)}</dd>
      <dt>${e(t('所属メンバー'))}</dt><dd>${e(members.length ?? group.member_count ?? 0)}${e(t('名'))}</dd>
      <dt>${e(t('未完了チケット'))}</dt><dd>${e(group.open_ticket_count ?? 0)}</dd>
    </dl>
    <div class="tools"><button class="button secondary" type="button" data-action="directory-edit" data-kind="groups" data-id="${e(group.id)}">${e(t('設定を編集'))}</button></div>
    <section class="section"><h3>${e(t('所属メンバー'))} · ${e(members.length ?? group.member_count ?? 0)}</h3>
      ${members.length ? `<div class="member-links">${members.map((member) => `<a href="#users?id=${e(member.id)}" data-open="${e(member.id)}">${e(member.name)}</a>`).join('')}</div>` : `<p class="muted">${e(t('所属メンバーはいません'))}</p>`}
    </section>
    ${(group.impactItems ?? []).length ? `<section class="section"><h3>${e(t('引継ぎの影響'))}</h3><ul>${group.impactItems.map((item) => `<li>${e(t(item.label))}: ${e(item.count)}${e(t('件'))}</li>`).join('')}</ul></section>` : ''}`;
}

function departmentTree(departments, parentId = null, depth = 0) {
  const children = departments.filter((department) => (department.parent_id ?? null) === parentId);
  if (!children.length) return '';
  return `<ul class="tree-list">${children.map((department) => {
    const nested = departmentTree(departments, department.id, depth + 1);
    return `<li><button type="button" class="tree-row${department.selected ? ' active' : ''}" data-open="${e(department.id)}" data-row-id="${e(department.id)}">
      <span aria-hidden="true">${depth ? '└' : '▸'}</span><strong>${e(department.name)}</strong>
      <small>${e(department.head_name ?? t('未設定'))} · ${e(department.member_count ?? 0)}${e(t('名'))}</small>
    </button>${nested}</li>`;
  }).join('')}</ul>`;
}

export function departmentsPage(params, departments, selectedId = '') {
  for (const department of departments) department.selected = department.id === selectedId;
  const roots = departments.filter((department) => !department.parent_id || !departments.some((other) => other.id === department.parent_id));
  const tree = roots.map((department) => {
    const nested = departmentTree(departments, department.id);
    return `<li><button type="button" class="tree-row${department.selected ? ' active' : ''}" data-open="${e(department.id)}" data-row-id="${e(department.id)}">
      <span aria-hidden="true">▸</span><strong>${e(department.name)}</strong>
      <small>${e(department.head_name ?? t('未設定'))} · ${e(department.member_count ?? 0)}${e(t('名'))}</small>
    </button>${nested}</li>`;
  }).join('');
  return `<div class="page-heading"><div><h1>${e(t('部署一覧'))}</h1><p>${e(t('部署階層と部署長を管理します。'))}</p></div>
    <button class="primary" type="button" data-action="directory-create" data-kind="departments">${e(t('＋ 新規登録'))}</button></div>
    <section class="card">
      <form id="filters" class="filters" data-directory-filter="departments">
        <label>${e(t('検索'))}<span class="search-field">${icon('search')}<input name="q" type="search" maxlength="120" value="${e(params.get('q'))}" placeholder="${e(t('部署名で検索'))}"></span></label>
        <button class="button secondary" type="submit">${e(t('絞り込む'))}</button>
      </form>
      ${departments.length ? `<ul class="tree-list">${tree}</ul>` : `<p class="empty">${e(t('部署が登録されていません。'))}</p>`}
    </section>`;
}

export function departmentPanel(department, departments) {
  const children = department.children ?? departments.filter((item) => item.parent_id === department.id);
  const parent = departments.find((item) => item.id === department.parent_id);
  const members = department.members ?? [];
  return `<dl class="props">
      <dt>${e(t('親部署'))}</dt><dd>${e(parent?.name ?? t('最上位'))}</dd>
      <dt>${e(t('部署長'))}</dt><dd>${e(department.head_name ?? t('未設定'))}</dd>
      <dt>${e(t('所属者'))}</dt><dd>${e(department.member_count ?? members.length)}${e(t('名'))}</dd>
    </dl>
    <div class="tools"><button class="button secondary" type="button" data-action="directory-edit" data-kind="departments" data-id="${e(department.id)}">${e(t('設定を編集'))}</button></div>
    <section class="section"><h3>${e(t('所属者'))}</h3>
      ${members.length ? `<div class="member-links">${members.map((member) => `<a href="#users?id=${e(member.id)}" data-open="${e(member.id)}">${e(member.name)}</a>`).join('')}</div>` : `<p class="muted">${e(t('所属者なし'))}</p>`}
    </section>
    <section class="section"><h3>${e(t('子部署'))}</h3>
      ${children.length ? `<div class="member-links">${children.map((child) => `<a href="#departments?id=${e(child.id)}" data-open="${e(child.id)}">${e(child.name)}</a>`).join('')}</div>` : `<p class="muted">${e(t('子部署はありません'))}</p>`}
    </section>`;
}

function dirField(label, name, value = '', type = 'text', required = true) {
  return `<label>${e(t(label))}<input type="${type}" name="${name}" value="${e(value ?? '')}"${required ? ' required' : ''} maxlength="120"></label>`;
}

function dirSelectField(label, name, entries, selected, placeholder, attributes = '') {
  return `<label>${e(t(label))}<select name="${name}"${attributes ? ' ' + attributes : ''}>${options(entries, selected ?? '', placeholder ? t(placeholder) : undefined)}</select></label>`;
}

export function userForm(user = {}, context) {
  const departments = context.departments ?? [];
  const people = (context.users ?? []).filter((person) => person.id !== user.id && person.role !== 'requester' && (person.active || person.id === user.manager_id));
  const groups = context.groups ?? [];
  const memberIds = new Set((user.groups ?? []).map((group) => group.id));
  const impact = context.impactItems ?? [];
  const eligible = (context.users ?? []).filter((person) => person.active && person.id !== user.id && person.role !== 'requester');
  return `<form id="directory-form" class="form-stack" data-kind="users" data-id="${e(user.id ?? '')}" data-version="${e(user.version ?? '')}" data-role="${e(user.role ?? '')}">
    ${dirField('氏名', 'name', user.name)}
    ${dirField('メールアドレス', 'email', user.email, 'email')}
    ${!user.id && context.oidc ? `<label>${e(t('IdPの固有ID（任意）'))}<input name="external_id" type="text" maxlength="255" autocomplete="off" aria-describedby="user-external-id-hint"><small id="user-external-id-hint" class="muted">${e(t(context.oidc.input === 'oid' ? 'Entra ID の oid' : 'IdP の sub'))} · ${e(t('後から設定できます'))}</small></label>` : ''}
    ${dirSelectField('所属部署', 'department', Object.fromEntries(departments.map((department) => [department.name, department.name])), user.department, '未設定')}
    ${dirField('役職', 'job_title', user.job_title, 'text', false)}
    <label>${e(t('候補者を検索'))}<input type="search" data-user-search autocomplete="off" placeholder="${e(t('氏名・メールで検索'))}"></label>
    ${dirSelectField('上長', 'manager_id', Object.fromEntries(people.map((person) => [person.id, t(person.name)])), user.manager_id, '未設定', 'data-user-select')}
    ${dirSelectField('ロール', 'role', { requester:'リクエスタ', agent:'エージェント', admin:'管理者' }, user.role)}
    ${dirSelectField('状態', 'status', { active:'有効', inactive:'無効' }, user.active === false ? 'inactive' : 'active')}
    <fieldset class="check-list"><legend>${e(t('所属グループ'))}</legend>${groups.map((group) => `<label><input type="checkbox" name="group_ids" value="${e(group.id)}" ${memberIds.has(group.id) ? 'checked' : ''}>${e(group.name)}</label>`).join('') || `<p class="muted">${e(t('グループはありません'))}</p>`}</fieldset>
    ${user.id ? `<div class="impact-box"><strong>${e(t('異動・無効化時の引継ぎ'))}</strong><br>${impact.length ? e(impact.map((item) => `${t(item.label)} ${item.count}${t('件')}`).join(' ／ ')) : e(t('引継ぎ対象はありません。'))}</div>
      ${dirSelectField('引継ぎ先', 'successor_id', Object.fromEntries(eligible.map((person) => [person.id, `${t(person.name)} · ${person.department ?? ''}`])), '', '選択してください', 'data-user-select')}` : ''}
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button><button class="button primary">${e(t('保存'))}</button></div>
  </form>`;
}

export function groupForm(group = {}, context) {
  const users = (context.users ?? []).filter((person) => person.active || (group.members ?? []).some((member) => member.id === person.id));
  const memberIds = new Set((group.members ?? []).map((member) => member.id));
  const impact = context.impactItems ?? [];
  const eligible = (context.groups ?? []).filter((item) => item.active && item.id !== group.id);
  return `<form id="directory-form" class="form-stack" data-kind="groups" data-id="${e(group.id ?? '')}" data-version="${e(group.version ?? '')}">
    ${dirField('グループ名', 'name', group.name)}
    ${dirSelectField('状態', 'status', { active:'有効', inactive:'無効' }, group.active === false ? 'inactive' : 'active')}
    <fieldset class="check-list"><legend>${e(t('所属メンバー'))}</legend>
      <label>${e(t('候補者を検索'))}<input type="search" data-member-search autocomplete="off"></label>
      <div data-member-results>${users.map((person) => `<label data-member-row><input type="checkbox" name="member_ids" value="${e(person.id)}" ${memberIds.has(person.id) ? 'checked' : ''}>${e(t(person.name))} · ${e(person.department ?? '')}</label>`).join('')}</div>
    </fieldset>
    ${group.id ? `<div class="impact-box"><strong>${e(t('異動・無効化時の引継ぎ'))}</strong><br>${impact.length ? e(impact.map((item) => `${t(item.label)} ${item.count}${t('件')}`).join(' ／ ')) : e(t('引継ぎ対象はありません。'))}</div>
      ${dirSelectField('引継ぎ先', 'successor_id', Object.fromEntries(eligible.map((item) => [item.id, item.name])), '', '選択してください')}` : ''}
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button><button class="button primary">${e(t('保存'))}</button></div>
  </form>`;
}

export function departmentForm(department = {}, context) {
  const departments = (context.departments ?? []).filter((item) => item.id !== department.id);
  const people = (context.users ?? []).filter((person) => person.active || person.id === department.head_user_id);
  return `<form id="directory-form" class="form-stack" data-kind="departments" data-id="${e(department.id ?? '')}" data-version="${e(department.version ?? '')}">
    ${department.id ? `<label>${e(t('部署名'))}<input value="${e(department.name)}" readonly></label>` : dirField('部署名', 'name', department.name)}
    ${dirSelectField('親部署', 'parent_id', Object.fromEntries(departments.map((item) => [item.id, item.name])), department.parent_id ?? '', '最上位')}
    <label>${e(t('候補者を検索'))}<input type="search" data-user-search autocomplete="off" placeholder="${e(t('氏名・メールで検索'))}"></label>
    ${dirSelectField('部署長', 'head_user_id', Object.fromEntries(people.map((person) => [person.id, t(person.name)])), department.head_user_id ?? '', '未設定', 'data-user-select')}
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button><button class="button primary">${e(t('保存'))}</button></div>
  </form>`;
}

export function userIdentityForm(person, { changing = false, input = 'sub', draft = null } = {}) {
  const value = draft?.external_id ?? (changing ? person.identity?.external_id ?? '' : '');
  const reason = draft?.reason ?? '';
  return `<form id="user-identity-form" class="form-stack" data-id="${e(person.id)}" data-changing="${changing ? '1' : '0'}">
    <div class="profile-summary"><strong>${e(t(person.name))}</strong><small>${e(person.email ?? '')}</small></div>
    <label>${e(t('IdPの固有ID'))}<input name="external_id" type="text" maxlength="255" autocomplete="off" required autofocus value="${e(value)}"><small class="muted">${e(t(input === 'oid' ? 'Entra ID の oid' : 'IdP の sub'))}</small></label>
    ${changing ? `<label>${e(t('理由（必須）'))}<textarea name="reason" required maxlength="500" rows="3">${e(reason)}</textarea></label>` : ''}
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="close">${e(t('キャンセル'))}</button><button class="button primary">${e(t('次へ'))}</button></div>
  </form>`;
}

export function userIdentityConfirm(person, { changing = false, external_id = '', reason = '' } = {}) {
  return `<form id="user-identity-confirm" class="form-stack" data-id="${e(person.id)}" data-version="${e(person.version)}" data-changing="${changing ? '1' : '0'}">
    <input type="hidden" name="external_id" value="${e(external_id)}">
    <input type="hidden" name="reason" value="${e(reason)}">
    <dl class="props">
      <dt>${e(t('氏名'))}</dt><dd>${e(t(person.name))}</dd>
      <dt>${e(t('メールアドレス'))}</dt><dd>${e(person.email ?? '')}</dd>
      <dt>${e(t('固有ID'))}</dt><dd class="mono">${e(external_id)}</dd>
    </dl>
    ${changing ? `<p class="impact-box">${e(t('この利用者のログインはすべて終了します。'))}</p>` : ''}
    <p class="form-error" role="alert" hidden></p>
    <div class="form-actions"><button type="button" class="button secondary" data-action="user-identity-back">${e(t('戻る'))}</button><button class="button primary">${e(t('確定'))}</button></div>
  </form>`;
}

export function roleLabel(role) {
  return ({ requester:'リクエスタ', agent:'エージェント', admin:'管理者' })[role] ?? role;
}
