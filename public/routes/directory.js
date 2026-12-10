import { api, errorMessage, loadAccounts, notify, openDialog, sessionExpired, showDetail, showDetailError, state, update } from '../core.js';
import { escape as e, options, t } from '../ui.js';
import * as view from '../views/directory.js';

const impactLabels = {
  pending_approvals: '承認待ち',
  pending_requests: '承認待ち',
  unfinished_tickets: '未完了チケット',
  published_items: '公開設定',
  approval_items: '承認グループ設定',
  direct_reports: '直属メンバー',
  department_heads: '部署長',
  memberships: '所属グループ',
};

function impactItems(impact) {
  if (Array.isArray(impact)) return impact;
  if (!impact || typeof impact !== 'object') return [];
  return Object.entries(impact)
    .filter(([key, value]) => !['total','successor_required'].includes(key) && value && typeof value === 'object' && Number(value.count) > 0)
    .map(([key, value]) => ({ label: impactLabels[key] ?? key, count: Number(value.count) }));
}

function normalizeUser(raw) {
  return {
    ...raw,
    name: raw.name ?? raw.title ?? '',
    email: raw.email ?? '',
    department: raw.department ?? raw.department_name ?? '',
    job_title: raw.job_title ?? raw.job ?? '',
    role: raw.role ?? 'requester',
    active: raw.active === undefined ? raw.status !== '無効' : Boolean(raw.active),
    manager_id: raw.manager_id ?? raw.manager ?? '',
    manager_name: raw.manager_name ?? '',
    groups: (raw.groups ?? []).map((group) => typeof group === 'string' ? { id: group, name: group } : group),
    impactItems: raw.impactItems ?? [],
    approval_history: raw.approval_history ?? [],
  };
}

function normalizeGroup(raw) {
  const members = raw.members ?? [];
  return {
    ...raw,
    name: raw.name ?? raw.title ?? '',
    active: raw.active === undefined ? raw.status !== '無効' : Boolean(raw.active),
    members,
    member_count: raw.member_count ?? members.length,
    open_ticket_count: raw.open_ticket_count ?? raw.open_tickets ?? 0,
    impactItems: raw.impactItems ?? [],
  };
}

function normalizeDepartment(raw) {
  return {
    ...raw,
    name: raw.name ?? raw.title ?? '',
    parent_id: raw.parent_id ?? raw.parent ?? '',
    head_user_id: raw.head_user_id ?? raw.head ?? '',
    head_name: raw.head_name ?? '',
    member_count: raw.member_count ?? 0,
  };
}

async function loadDepartments(signal) {
  const data = await api('departments', { signal });
  return (data.departments ?? data.items ?? []).map(normalizeDepartment);
}

async function loadGroups(signal) {
  const data = await api('groups', { signal });
  return (data.groups ?? data.items ?? []).map(normalizeGroup);
}

async function loadCandidates(signal) {
  // Fetch each role separately so the 100-row list limit cannot hide managers
  // or administrators. Group member search is refined through the same API.
  const [agents, admins, requesters] = await Promise.all([
    api('users?status=active&role=agent', { signal }),
    api('users?status=active&role=admin', { signal }),
    api('users?status=active&role=requester', { signal }),
  ]);
  const people = [...(agents.users ?? agents.items ?? []), ...(admins.users ?? admins.items ?? []), ...(requesters.users ?? requesters.items ?? [])];
  return [...new Map(people.map((person) => [person.id, person])).values()].map(normalizeUser);
}

export async function render() {
  if (state.page === 'users') return usersPage();
  if (state.page === 'groups') return groupsPage();
  if (state.page === 'departments') return departmentsPage();
  return null;
}

async function usersPage() {
  const { params, signal } = state;
  const query = new URLSearchParams();
  for (const key of ['q','department','role','status']) if (params.get(key)) query.set(key, params.get(key));
  const [data, departments] = await Promise.all([
    api('users' + (query.size ? '?' + query : ''), { signal }),
    loadDepartments(signal),
  ]);
  if (signal.aborted) return null;
  const users = (data.users ?? data.items ?? []).map(normalizeUser);
  const selectedId = params.get('id') ?? '';
  if (selectedId) await showUser(selectedId, signal);
  return view.usersPage(params, users, departments, selectedId, Boolean(data.truncated));
}

async function showUser(id, signal) {
  try {
    const detail = await api('users/' + encodeURIComponent(id), { signal });
    if (!detail?.user) throw new Error(t('対象を表示できません。'));
    const person = normalizeUser(detail.user);
    person.groups = (detail.groups ?? person.groups ?? []).map((group) => typeof group === 'string' ? { id: group, name: group } : group);
    person.impactItems = impactItems(detail.impact);
    person.approval_history = detail.approval_history ?? [];
    showDetail({ label:'ユーザー管理', id:person.id, title:person.name, body:view.userPanel(person) });
  } catch (error) {
    if (signal.aborted || error.status === 401) throw error;
    showDetailError({ label:'ユーザー管理', id, title:id, error });
  }
}

async function groupsPage() {
  const { params, signal } = state;
  const query = new URLSearchParams();
  for (const key of ['q','status']) if (params.get(key)) query.set(key, params.get(key));
  const data = await api('groups' + (query.size ? '?' + query : ''), { signal });
  if (signal.aborted) return null;
  const groups = (data.groups ?? data.items ?? []).map(normalizeGroup);
  const selectedId = params.get('id') ?? '';
  if (selectedId) await showGroup(selectedId, signal);
  return view.groupsPage(params, groups, selectedId, Boolean(data.truncated));
}

async function showGroup(id, signal) {
  try {
    const detail = await api('groups/' + encodeURIComponent(id), { signal });
    if (!detail?.group) throw new Error(t('対象を表示できません。'));
    const group = normalizeGroup(detail.group);
    group.members = (detail.members ?? group.members ?? []).map(normalizeUser);
    group.impactItems = impactItems(detail.impact);
    group.successors = detail.successors ?? [];
    showDetail({ label:'グループ管理', id:group.id, title:group.name, body:view.groupPanel(group) });
  } catch (error) {
    if (signal.aborted || error.status === 401) throw error;
    showDetailError({ label:'グループ管理', id, title:id, error });
  }
}

async function departmentsPage() {
  const { params, signal } = state;
  const departments = await loadDepartments(signal);
  if (signal.aborted) return null;
  const term = (params.get('q') ?? '').toLowerCase();
  const filtered = term ? departments.filter((department) => [department.name,department.head_name].join(' ').toLowerCase().includes(term)) : departments;
  const selectedId = params.get('id') ?? '';
  if (selectedId) await showDepartment(selectedId, signal, departments);
  return view.departmentsPage(params, filtered, selectedId);
}

async function showDepartment(id, signal, departments) {
  try {
    const detail = await api('departments/' + encodeURIComponent(id), { signal });
    if (!detail?.department) throw new Error(t('対象を表示できません。'));
    const department = normalizeDepartment(detail.department);
    department.members = detail.members ?? [];
    department.children = (detail.children ?? []).map(normalizeDepartment);
    department.ancestors = detail.ancestors ?? [];
    showDetail({ label:'部署管理', id:department.id, title:department.name, body:view.departmentPanel(department, departments) });
  } catch (error) {
    if (signal.aborted || error.status === 401) throw error;
    showDetailError({ label:'部署管理', id, title:id, error });
  }
}

export async function action(name, button) {
  if (name === 'directory-create') {
    await directoryDialog(button.dataset.kind, null);
    return true;
  }
  if (name === 'directory-edit') {
    await directoryDialog(button.dataset.kind, button.dataset.id);
    return true;
  }
  return false;
}

async function directoryDialog(kind, id) {
  const signal = state.signal;
  let record = {};
  let departments = [];
  let groups = [];
  let candidates = [];
  try {
    [departments, groups, candidates] = await Promise.all([loadDepartments(signal), loadGroups(signal), loadCandidates(signal)]);
    if (id) {
      if (kind === 'users') {
        const detail = await api('users/' + encodeURIComponent(id), { signal });
        if (!detail?.user) throw new Error(t('対象を表示できません。'));
        record = normalizeUser(detail.user);
        record.groups = (detail.groups ?? record.groups ?? []).map((group) => typeof group === 'string' ? { id: group, name: group } : group);
        record.impactItems = impactItems(detail.impact);
        record.approval_history = detail.approval_history ?? [];
      } else if (kind === 'groups') {
        const detail = await api('groups/' + encodeURIComponent(id), { signal });
        if (!detail?.group) throw new Error(t('対象を表示できません。'));
        record = normalizeGroup(detail.group);
        record.members = (detail.members ?? record.members ?? []).map(normalizeUser);
        record.impactItems = impactItems(detail.impact);
        record.successors = detail.successors ?? [];
        const detailCandidates = (detail.candidates ?? []).map(normalizeUser);
        candidates = [...new Map([...candidates, ...detailCandidates].map((person) => [person.id, person])).values()];
      } else {
        const detail = await api('departments/' + encodeURIComponent(id), { signal });
        if (!detail?.department) throw new Error(t('対象を表示できません。'));
        record = normalizeDepartment(detail.department);
      }
    }
  } catch (error) {
    if (signal.aborted || error.status === 401) return sessionExpired();
    notify(errorMessage(error));
    return;
  }
  if (signal.aborted) return;
  const context = { departments, groups, users: candidates, impactItems: record.impactItems ?? [] };
  const title = id ? t(kind === 'users' ? 'ユーザーを編集' : kind === 'groups' ? 'グループを編集' : '部署を編集')
    : t(kind === 'users' ? 'ユーザーを登録' : kind === 'groups' ? 'グループを登録' : '部署を登録');
  const html = kind === 'users' ? view.userForm(record, context)
    : kind === 'groups' ? view.groupForm(record, context)
    : view.departmentForm(record, context);
  openDialog(title, html);
}

export function submitForm(form, values) {
  if (form.id !== 'directory-form') return false;
  directorySubmit(form, values);
  return true;
}

async function directorySubmit(form, values) {
  const kind = form.dataset.kind;
  const id = form.dataset.id;
  const formData = new FormData(form);
  const signal = state.signal;
  const version = form.dataset.version ? Number(form.dataset.version) : null;
  let payload;
  let path;
  let method;
  if (kind === 'users') {
    payload = {
      name: values.name,
      email: values.email,
      department: values.department || null,
      job_title: values.job_title || null,
      manager_id: values.manager_id || null,
      role: values.role,
      active: values.status === 'active',
      group_ids: formData.getAll('group_ids'),
    };
    const demoting = form.dataset.role && form.dataset.role !== 'requester' && values.role === 'requester';
    if (values.successor_id && (values.status === 'inactive' || demoting)) payload.successor_id = values.successor_id;
    if (version) payload.version = version;
    path = id ? 'users/' + encodeURIComponent(id) : 'users';
    method = id ? 'PATCH' : 'POST';
  } else if (kind === 'groups') {
    payload = {
      name: values.name,
      active: values.status === 'active',
      member_ids: formData.getAll('member_ids'),
    };
    if (values.successor_id && values.status === 'inactive') payload.successor_id = values.successor_id;
    if (version) payload.version = version;
    path = id ? 'groups/' + encodeURIComponent(id) : 'groups';
    method = id ? 'PATCH' : 'POST';
  } else {
    payload = {
      parent_id: values.parent_id || null,
      head_user_id: values.head_user_id || null,
    };
    if (!id) payload.name = values.name;
    if (version) payload.version = version;
    path = id ? 'departments/' + encodeURIComponent(id) : 'departments';
    method = id ? 'PATCH' : 'POST';
  }
  const fingerprint = JSON.stringify([method,path,payload]);
  const operation = (form._operation && form._fingerprint === fingerprint) ? form._operation : crypto.randomUUID();
  form._operation = operation;
  form._fingerprint = fingerprint;
  const button = form.querySelector('button.primary');
  if (button) button.disabled = true;
  const errorSlot = form.querySelector('.form-error');
  if (errorSlot) errorSlot.hidden = true;
  try {
    const result = await api(path, { method, payload, operation, signal });
    if (!result?.targetId) throw new Error(t('保存に失敗しました。入力内容は保持されています。'));
    try { await loadAccounts(signal); } catch (error) { if (error.status === 401) throw error; }
    const params = new URLSearchParams(state.params);
    params.set('id', result.targetId);
    history.replaceState(null, '', '#' + state.page + '?' + params);
    await update(t('保存しました。'));
  } catch (error) {
    if (error.status === 401) return sessionExpired();
    if (!form.isConnected) return;
    const message = form.querySelector('.form-error');
    if (message) {
      message.textContent = errorMessage(error);
      message.hidden = false;
    }
    const target = error.code === 'EMAIL_TAKEN' ? form.querySelector('[name="email"]')
      : error.code === 'DEPARTMENT_CYCLE' ? form.querySelector('[name="parent_id"]')
      : error.code === 'LAST_ADMIN' ? form.querySelector('[name="role"]') : form.querySelector('[name="successor_id"]');
    target?.focus();
  } finally {
    if (button) button.disabled = false;
  }
}

let searchTimer;
export function input(event) {
  const form = event.target.form;
  if (!form || form.id !== 'directory-form') return false;
  const search = event.target.closest('[data-user-search], [data-member-search]');
  if (!search) return false;
  const term = search.value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    if (!form.isConnected) return;
    try {
      const data = await api('users?status=active' + (term ? '&q=' + encodeURIComponent(term) : ''));
      const users = (data.users ?? data.items ?? []).map(normalizeUser);
      updateUserSelects(form, users);
      updateMemberResults(form, users);
    } catch (error) {
      if (error.status === 401) sessionExpired();
      else notify(errorMessage(error));
    }
  }, 250);
  return true;
}

function updateUserSelects(form, users) {
  for (const select of form.querySelectorAll('select[data-user-select]')) {
    const eligible = select.name === 'head_user_id' ? users : users.filter((user) => user.role !== 'requester');
    const entries = Object.fromEntries(eligible.map((user) => [user.id, `${user.name} · ${user.department ?? ''}`]));
    const current = select.value;
    if (current && !entries[current]) {
      const label = select.selectedOptions[0]?.textContent?.trim() || current;
      entries[current] = label;
    }
    const placeholder = select.name === 'successor_id' ? '選択してください' : '未設定';
    select.innerHTML = options(entries, current, t(placeholder));
  }
}

function updateMemberResults(form, users) {
  const container = form.querySelector('[data-member-results]');
  if (!container) return;
  const checked = new Set(new FormData(form).getAll('member_ids'));
  container.innerHTML = users.length
    ? users.map((user) => `<label data-member-row><input type="checkbox" name="member_ids" value="${e(user.id)}" ${checked.has(user.id) ? 'checked' : ''}>${e(user.name)} · ${e(user.department ?? '')}</label>`).join('')
    : `<p class="muted">${e(t('該当するユーザーはありません。'))}</p>`;
}
