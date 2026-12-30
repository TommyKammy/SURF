import { HttpError, invalid, json, jsonInput, field } from '../http.js';
import { activeActor, commit, committed, rows, statement, type Context, type Value } from '../store.js';
import { isScimSource, localContract } from './contracts.js';
import {
  booleanInput, digest, emailInput, nowIso, objectInput, optionalText, requireConnection, requireLocalActor,
} from './shared.js';

function checkedStatement(ctx: Context, sql: string, ...args: Value[]) {
  const expected = (sql.match(/\?/g) ?? []).length;
  if (expected !== args.length) {
    throw new Error(`SCIM_SQL_BIND ${expected} != ${args.length}: ${sql.slice(0, 120)}`);
  }
  return statement(ctx, sql, ...args);
}

const scimKeys = [
  'externalId', 'userName', 'email', 'displayName', 'name', 'active',
  'department', 'departmentExternalId', 'managerExternalId', 'managerUserName', 'jobTitle',
];

export interface ScimUserInput {
  externalId: string;
  email: string;
  name: string;
  active: boolean;
  department: string | null;
  departmentExternalId: string | null;
  managerExternalId: string | null;
  jobTitle: string | null;
  checksum: string;
}

function scimObject(value: unknown, index: number) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(`SCIM 利用者 ${index + 1} 件目の形式を確認してください。`);
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !scimKeys.includes(key))) {
    return invalid(`SCIM 利用者 ${index + 1} 件目に未対応の項目があります。`);
  }
  return record;
}

export async function normalizeScimUsers(value: unknown): Promise<ScimUserInput[]> {
  if (!Array.isArray(value) || value.length === 0) return invalid('SCIM 利用者を1件以上指定してください。');
  if (value.length > 100) return invalid('SCIM 利用者は1回100件までです。');
  const seen = new Set<string>();
  const normalized: ScimUserInput[] = [];
  for (const [index, raw] of value.entries()) {
    const item = scimObject(raw, index);
    const externalId = field(item.externalId, '外部ID', 160);
    if (seen.has(externalId)) return invalid('同じ外部IDが重複しています。');
    seen.add(externalId);
    const mail = emailInput(item.email ?? item.userName, 'メールアドレス');
    const name = field(item.displayName ?? item.name ?? mail.split('@')[0], '表示名', 80);
    const active = item.active === undefined ? true : booleanInput(item.active, '在籍状態');
    const department = optionalText(item.department, '部署', 80);
    const departmentExternalId = optionalText(item.departmentExternalId, '部署外部ID', 160);
    const managerExternalId = optionalText(item.managerExternalId, '上長外部ID', 160);
    const jobTitle = optionalText(item.jobTitle, '役職', 80);
    const checksum = await digest(JSON.stringify([
      externalId, mail, name, active, department, departmentExternalId, managerExternalId, jobTitle,
    ]));
    normalized.push({
      externalId, email: mail, name, active, department, departmentExternalId, managerExternalId,
      jobTitle, checksum,
    });
  }
  return normalized;
}

interface MappingRow {
  external_id: string;
  local_id: string;
}

interface UserRow {
  id: string;
  issuer: string;
  subject: string;
  name: string;
  email: string;
  department: string | null;
  job_title: string | null;
  role: string;
  active: number;
  manager_id: string | null;
}

interface DepartmentRow {
  id: string;
  title: string;
}

interface Plan {
  input: ScimUserInput;
  localId: string;
  current: UserRow | null;
  departmentId: string | null;
  departmentTitle: string | null;
  departmentCreate: boolean;
  managerId: string | null;
  managerWarning: string;
  changed: boolean;
  rejected: string;
}

async function currentUser(ctx: Context, id: string, issuer: string, subject: string) {
  return checkedStatement(ctx, `SELECT id,issuer,subject,name,email,department,job_title,role,active,manager_id
    FROM users WHERE id = ? OR (issuer = ? AND subject = ?) ORDER BY id = ? DESC LIMIT 1`,
  id, issuer, subject, id).first<UserRow>();
}

function userChanged(plan: Plan) {
  const current = plan.current;
  if (!current) return true;
  return String(current.name) !== plan.input.name
    || String(current.email).toLowerCase() !== plan.input.email.toLowerCase()
    || (current.department ?? null) !== plan.departmentTitle
    || (current.job_title ?? null) !== plan.input.jobTitle
    || Number(current.active) === 1 !== plan.input.active
    || (current.manager_id ?? null) !== plan.managerId;
}

export async function scimSync(ctx: Context, source: string) {
  requireLocalActor(ctx);
  if (!isScimSource(source)) throw new HttpError(404, 'INTEGRATION_NOT_FOUND', '連携先を表示できません。');
  const body = await jsonInput(ctx.request, ['dryRun', 'users']);
  const dryRun = body.dryRun === undefined ? false : booleanInput(body.dryRun, '試行');
  const users = await normalizeScimUsers(body.users);
  const startedAt = nowIso();
  if (dryRun) {
    await requireConnection(ctx.db, source);
    return json({
      ...localContract,
      source,
      dryRun: true,
      users: users.map((user) => ({
        externalId: user.externalId,
        email: user.email,
        active: user.active,
        department: user.department,
        managerExternalId: user.managerExternalId,
      })),
      note: '試行ではユーザー・部署・外部IDマッピングを変更しません。',
    });
  }
  await requireConnection(ctx.db, source);
  const issuer = `urn:surf:scim:${source}`;
  const mappings = await rows<MappingRow>(checkedStatement(ctx, `SELECT external_id,local_id
    FROM integration_external_ids WHERE source = ? AND resource_type = 'user'`, source));
  const mapping = new Map(mappings.map((row) => [row.external_id, row.local_id]));
  const departmentMappings = await rows<MappingRow>(checkedStatement(ctx, `SELECT external_id,local_id
    FROM integration_external_ids WHERE source = ? AND resource_type = 'department'`, source));
  const departmentMap = new Map(departmentMappings.map((row) => [row.external_id, row.local_id]));
  const plans: Plan[] = [];
  const departmentCreates = new Map<string, string>();

  for (const input of users) {
    const mappedId = mapping.get(input.externalId) ?? '';
    const current = await currentUser(ctx, mappedId, issuer, input.externalId);
    const localId = current?.id ?? crypto.randomUUID();
    let departmentId: string | null = null;
    let departmentTitle: string | null = null;
    let departmentCreate = false;
    if (input.departmentExternalId) {
      const fromMap = departmentMap.get(input.departmentExternalId);
      if (fromMap) {
        const record = await checkedStatement(ctx, 'SELECT id,title FROM departments WHERE id = ?', fromMap)
          .first<DepartmentRow>();
        departmentId = record?.id ?? null;
        departmentTitle = record?.title ?? null;
      }
    }
    if (!departmentId && input.department) {
      const record = await checkedStatement(ctx, 'SELECT id,title FROM departments WHERE lower(title) = lower(?)',
        input.department).first<DepartmentRow>();
      if (record) {
        departmentId = record.id;
        departmentTitle = record.title;
      } else {
        departmentId = crypto.randomUUID();
        departmentTitle = input.department;
        departmentCreate = true;
        departmentCreates.set(input.department.toLowerCase(), departmentId);
      }
    }
    if (input.departmentExternalId && departmentId) {
      departmentMap.set(input.departmentExternalId, departmentId);
    }
    const plan: Plan = {
      input, localId, current, departmentId, departmentTitle, departmentCreate,
      managerId: null, managerWarning: '', changed: false, rejected: '',
    };
    if (plan.departmentCreate) {
      // A duplicate title can be created by a concurrent sync. The unique
      // constraint rejects the whole batch rather than silently diverging.
      departmentCreates.set(String(departmentTitle).toLowerCase(), plan.departmentId ?? '');
    }
    if (input.email) {
      const duplicate = await checkedStatement(ctx, `SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?`,
        input.email, localId).first<{ id: string }>();
      if (duplicate) plan.rejected = 'EMAIL_TAKEN';
    }
    if (current && Number(current.active) === 1 && !input.active && current.role === 'admin') {
      const remaining = await checkedStatement(ctx, `SELECT count(*) AS n FROM users
        WHERE id != ? AND active = 1 AND role = 'admin'`, localId).first<{ n: number }>();
      if (!remaining || remaining.n === 0) plan.rejected = 'LAST_ADMIN';
    }
    plans.push(plan);
  }

  // Managers may appear later in the same payload, so resolve them after all
  // local IDs and department mappings are known.
  const planned = new Map(plans.map((plan) => [plan.input.externalId, plan.localId]));
  for (const plan of plans) {
    if (!plan.input.managerExternalId) continue;
    const managerId = planned.get(plan.input.managerExternalId) ?? mapping.get(plan.input.managerExternalId) ?? null;
    if (!managerId) {
      plan.managerWarning = 'MANAGER_NOT_FOUND';
    } else if (managerId === plan.localId) {
      plan.managerWarning = 'SELF_MANAGER';
    } else {
      plan.managerId = managerId;
    }
  }
  for (const plan of plans) plan.changed = userChanged(plan);

  const runId = crypto.randomUUID();
  const finishedAt = nowIso();
  const created = plans.filter((plan) => !plan.rejected && !plan.current).length;
  const updated = plans.filter((plan) => !plan.rejected && plan.current && plan.changed).length;
  const unchanged = plans.filter((plan) => !plan.rejected && plan.current && !plan.changed).length;
  const deactivated = plans.filter((plan) => !plan.rejected && plan.current
    && Number(plan.current.active) === 1 && !plan.input.active).length;
  const rejected = plans.filter((plan) => plan.rejected);
  const warnings = plans.filter((plan) => plan.managerWarning);
  const summary = {
    source,
    created,
    updated,
    unchanged,
    deactivated,
    rejected: rejected.length,
    warnings: warnings.length,
    users: plans.map((plan) => ({
      externalId: plan.input.externalId,
      localId: plan.localId,
      action: plan.rejected ? 'rejected' : !plan.current ? 'created'
        : plan.changed ? (plan.input.active ? 'updated' : 'deactivated') : 'unchanged',
      reason: plan.rejected,
      managerWarning: plan.managerWarning,
    })),
  };
  const state = rejected.length > 0 ? 'manual_required' : 'succeeded';
  const normalizedInput = users.map((user) => ({ ...user }));
  const result = await commit(ctx, {
    action: 'integration.scim.sync',
    target: runId,
    input: [source, normalizedInput],
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role = 'admin'`,
    gateArgs: [ctx.actor.id],
    detail: "json_object('source',?,'created',?,'updated',?,'unchanged',?,'deactivated',?,'rejected',?,'warnings',?)",
    detailArgs: [source, created, updated, unchanged, deactivated, rejected.length, warnings.length],
    write: (event, now) => {
      const statements: D1PreparedStatement[] = [];
      for (const [title, id] of departmentCreates) {
        const label = plans.find((plan) => String(plan.departmentTitle).toLowerCase() === title)
          ?.departmentTitle;
        if (!label) continue;
        statements.push(checkedStatement(ctx, `INSERT OR IGNORE INTO departments
          (id,title,parent_id,head_user_id,version,created_at,updated_at)
          SELECT ?,?,NULL,NULL,1,?,? WHERE ${committed}`,
        id, label, now, now, event));
        statements.push(checkedStatement(ctx, `INSERT INTO integration_external_ids
          (source,resource_type,external_id,local_id,checksum,active,created_at,updated_at)
          SELECT ?, 'department', ?, ?, ?, 1, ?, ?
          WHERE ${committed}
          AND EXISTS (SELECT 1 FROM integration_external_ids x WHERE x.source = ?
            AND x.resource_type = 'department' AND x.external_id = ?) = 0`,
        source, plans.find((plan) => String(plan.departmentTitle).toLowerCase() === title)
          ?.input.departmentExternalId ?? `title:${title}`, id, title, now, now, event, source,
        plans.find((plan) => String(plan.departmentTitle).toLowerCase() === title)
          ?.input.departmentExternalId ?? `title:${title}`));
      }
      for (const plan of plans) {
        if (plan.rejected) {
          statements.push(checkedStatement(ctx, `INSERT INTO integration_conflicts
            (id,source,resource_type,resource_id,reason,state,detail,created_at)
            SELECT ?,?, 'scim_user', ?, ?, 'open', ?, ? WHERE ${committed}`,
          crypto.randomUUID(), source, plan.input.externalId, plan.rejected,
          JSON.stringify({ externalId: plan.input.externalId, email: plan.input.email }), now, event));
          continue;
        }
        if (!plan.current) {
          statements.push(checkedStatement(ctx, `INSERT INTO users
            (id,issuer,subject,name,role,department,active,email,job_title,manager_id,language,version,updated_at)
            SELECT ?,?,?,?, 'requester', ?,?,?,?, ?, 'ja',1,? WHERE ${committed}`,
          plan.localId, issuer, plan.input.externalId, plan.input.name, plan.departmentTitle,
          plan.input.active ? 1 : 0, plan.input.email, plan.input.jobTitle, plan.managerId, now, event));
        } else if (plan.changed) {
          statements.push(checkedStatement(ctx, `UPDATE users SET name = ?,email = ?,department = ?,
            job_title = ?,active = ?,manager_id = ?,updated_at = ?,version = version + 1
            WHERE id = ? AND ${committed}`,
          plan.input.name, plan.input.email, plan.departmentTitle, plan.input.jobTitle,
          plan.input.active ? 1 : 0, plan.managerId, now, plan.localId, event));
        }
        if (plan.current && Number(plan.current.active) === 1 && !plan.input.active) {
          statements.push(checkedStatement(ctx, `DELETE FROM local_sessions WHERE user_id = ? AND ${committed}`,
            plan.localId, event));
        }
        if ((plan.current?.manager_id ?? null) !== plan.managerId) {
          statements.push(checkedStatement(ctx, `DELETE FROM catalog_managers
            WHERE user_id = ? AND ${committed}`, plan.localId, event));
          if (plan.managerId) {
            statements.push(checkedStatement(ctx, `INSERT INTO catalog_managers(user_id,approver_id)
              SELECT ?,? WHERE ${committed}`, plan.localId, plan.managerId, event));
          }
        }
        statements.push(checkedStatement(ctx, `INSERT INTO integration_external_ids
          (source,resource_type,external_id,local_id,checksum,active,created_at,updated_at)
          SELECT ?, 'user', ?, ?, ?, ?, ?, ? WHERE ${committed}
          ON CONFLICT(source,resource_type,external_id) DO UPDATE SET
            local_id = excluded.local_id, checksum = excluded.checksum,
            active = excluded.active, updated_at = excluded.updated_at`,
        source, plan.input.externalId, plan.localId, plan.input.checksum,
        plan.input.active ? 1 : 0, now, now, event));
        if (plan.input.departmentExternalId && plan.departmentId) {
          statements.push(checkedStatement(ctx, `INSERT INTO integration_external_ids
            (source,resource_type,external_id,local_id,checksum,active,created_at,updated_at)
            SELECT ?, 'department', ?, ?, ?, 1, ?, ? WHERE ${committed}
            ON CONFLICT(source,resource_type,external_id) DO UPDATE SET
              local_id = excluded.local_id, updated_at = excluded.updated_at`,
          source, plan.input.departmentExternalId, plan.departmentId,
          String(plan.departmentTitle), now, now, event));
        }
      }
      statements.push(checkedStatement(ctx, `INSERT INTO integration_sync_runs
        (id,source,kind,state,summary,started_at,finished_at,event_id)
        SELECT ?,?, 'scim.users', ?,?,?,?,? WHERE ${committed}`,
      runId, source, state, JSON.stringify(summary), startedAt, finishedAt, event, event));
      return statements;
    },
  });
  const run = await checkedStatement(ctx, `SELECT id,source,kind,state,summary,started_at,finished_at
    FROM integration_sync_runs WHERE id = ?`, runId).first<{
      id: string; source: string; kind: string; state: string; summary: string;
      started_at: string; finished_at: string;
    }>();
  return json({
    ...result,
    ...localContract,
    source,
    run: run ? {
      ...run,
      summary: JSON.parse(run.summary) as Record<string, unknown>,
    } : null,
    manualRequired: rejected.length > 0,
  }, result.replay ? 200 : 201);
}
