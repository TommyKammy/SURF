import { companyOptions } from './company.mjs';

function parseEnvJson(env, name) {
  const value = env[name];
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid ${name} JSON`);
  }
}

function parseMonitorEnv(env, name) {
  const value = env[name];
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Invalid SURF monitor settings');
  }
}

function parseRetentionEnv(env) {
  const value = env.SURF_RETENTION;
  if (value === undefined) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Invalid SURF retention settings');
  }
}

export function companyFromEnv(env = process.env) {
  const company = env.SURF_COMPANY_ID === undefined ? undefined : {
    oidc: env.SURF_OIDC ? parseEnvJson(env, 'SURF_OIDC') : undefined,
    scim: env.SURF_SCIM ? parseEnvJson(env, 'SURF_SCIM') : undefined,
    scheduler: env.SURF_SCHEDULER ? parseEnvJson(env, 'SURF_SCHEDULER') : undefined,
    monitor: env.SURF_MONITOR ? parseMonitorEnv(env, 'SURF_MONITOR') : undefined,
    retention: env.SURF_RETENTION !== undefined ? parseRetentionEnv(env) : undefined,
    oktaProvisioning: env.SURF_OKTA_PROVISIONING ? parseEnvJson(env, 'SURF_OKTA_PROVISIONING') : undefined,
    requestDrafts: parseEnvJson(env, 'SURF_REQUEST_DRAFTS'),
    proposals: env.SURF_PROPOSAL_INTAKE,
    intake: env.SURF_INTAKE === '1',
    channelDemo: env.SURF_CHANNEL_DEMO === '1',
    noticeTemplates: env.SURF_NOTICE_TEMPLATES ? parseEnvJson(env, 'SURF_NOTICE_TEMPLATES') : undefined,
    contacts: env.SURF_INTAKE_CONTACTS ? parseEnvJson(env, 'SURF_INTAKE_CONTACTS') : undefined,
    classificationTree: env.SURF_INTAKE_TREE ? parseEnvJson(env, 'SURF_INTAKE_TREE') : undefined,
    priorities: env.SURF_INTAKE_PRIORITIES ? parseEnvJson(env, 'SURF_INTAKE_PRIORITIES') : undefined,
    catalogProxies: env.SURF_CATALOG_PROXIES ? parseEnvJson(env, 'SURF_CATALOG_PROXIES') : undefined,
    proxies: env.SURF_INTAKE_PROXIES ? parseEnvJson(env, 'SURF_INTAKE_PROXIES') : undefined,
    id: env.SURF_COMPANY_ID, mode: env.SURF_COMPANY_MODE ?? 'locked',
    entraLinks: env.SURF_ENTRA_LINKS ? parseEnvJson(env, 'SURF_ENTRA_LINKS') : undefined,
    managerAlternates: (env.SURF_MANAGER_ALTERNATES ?? '').split(',').map(value => value.trim()).filter(Boolean),
    approvers: (env.SURF_APPROVERS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    caseClients: parseEnvJson(env, 'SURF_CASE_CLIENTS'),
    reportClient: env.SURF_REPORT_CLIENT ? parseEnvJson(env, 'SURF_REPORT_CLIENT') : undefined,
    reportClients: env.SURF_REPORT_CLIENTS ? parseEnvJson(env, 'SURF_REPORT_CLIENTS') : undefined,
  };
  const normalizedCompany = company ? companyOptions(company) : undefined;
  if (!company && (
    env.SURF_REQUEST_DRAFTS !== undefined || env.SURF_PROPOSAL_INTAKE !== undefined ||
    env.SURF_CASE_CLIENTS !== undefined || env.SURF_ENTRA_LINKS ||
    env.SURF_MANAGER_ALTERNATES || env.SURF_COMPANY_MODE || env.SURF_APPROVERS ||
    env.SURF_REPORT_CLIENT || env.SURF_REPORT_CLIENTS || env.SURF_INTAKE === '1' ||
    env.SURF_INTAKE_PROXIES || env.SURF_INTAKE_PRIORITIES || env.SURF_OIDC ||
    env.SURF_SCIM || env.SURF_SCHEDULER || env.SURF_MONITOR || env.SURF_RETENTION !== undefined ||
    env.SURF_INTAKE_CONTACTS || env.SURF_INTAKE_TREE || env.SURF_OKTA_PROVISIONING
  )) {
    throw new Error('SURF_COMPANY_ID is required for company settings');
  }
  return { company, normalizedCompany };
}
