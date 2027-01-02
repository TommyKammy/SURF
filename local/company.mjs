import { caseClientsFor, draftPolicies } from './case-client.mjs';
import { createHash, randomUUID } from 'node:crypto';

export const marker = 'surf-organization-v1';
const validId = /^[a-z][a-z0-9-]{1,31}$/;

export function companyOptions({ id, mode = 'locked', approvers = [], managerAlternates = [], entraLinks = {}, contractorDemo = false, reportClient, reportClients, caseClients,
  requestDrafts, proposals = 'off', intake = false, channelDemo = false, noticeTemplates = {}, proxies = {}, catalogProxies = {}, catalogOwners = {}, priorities, contacts = {}, classificationTree, oidc: oidcInput, scim: scimInput, scheduler: schedulerInput, monitor: monitorInput, retention: retentionInput, oktaProvisioning: oktaProvisioningInput } = {}) {
  if (typeof id !== 'string' || !validId.test(id) || !['demo', 'locked'].includes(mode)) {
    throw new Error('Invalid SURF company or mode');
  }
  if (typeof contractorDemo!=='boolean' || (contractorDemo && mode!=='demo')) throw new Error('Invalid contractor demo');
  if (!Array.isArray(approvers) || !approvers.every(value => typeof value === 'string' && validId.test(value))) {
    throw new Error('Invalid SURF approver list');
  }
  if (!Array.isArray(managerAlternates) || managerAlternates.length > 50 ||
      managerAlternates.some(value => typeof value !== 'string' || !validId.test(value)) ||
      new Set(managerAlternates).size !== managerAlternates.length) {
    throw new Error('Invalid SURF manager alternates');
  }
  if (typeof intake !== 'boolean' || !proxies || typeof proxies !== 'object' || Array.isArray(proxies)
    || Object.entries(proxies).some(([actor, targets]) => !intake || !validId.test(actor)
      || !Array.isArray(targets) || targets.length > 50 || targets.some(target =>
        typeof target !== 'string' || !validId.test(target) || target === actor))) {
    throw new Error('Invalid SURF intake settings');
  }
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (typeof channelDemo!=='boolean' || (channelDemo && (mode!=='demo' || !intake))) {
    throw new Error('Invalid SURF channel demo');
  }
  const validCopy=(text,max)=>typeof text==='string' && text.trim() && text.length<=max &&
    !/[{}\x00]/.test(text.replace(/\{(number|title|link)\}/g,''));
  if (!object(noticeTemplates) || Object.entries(noticeTemplates).some(([event,copy]) =>
      !channelDemo || !['ticket.created','ticket.reply.public','ticket.status.changed'].includes(event) ||
      !object(copy) || !validCopy(copy.subject,140) || /[\r\n]/.test(copy.subject) ||
      !validCopy(copy.body,1200) || !copy.body.includes('{link}'))) {
    throw new Error('Invalid SURF notification template');
  }
  if (!object(catalogProxies) || Object.entries(catalogProxies).some(([actor,targets]) =>
      !validId.test(actor) || !Array.isArray(targets) || targets.length>50 ||
      targets.some(id=>typeof id!=='string' || !validId.test(id) || id===actor))) {
    throw new Error('Invalid SURF catalog proxies');
  }
  if (!object(catalogOwners) || Object.entries(catalogOwners).some(([item,resources]) =>
      !contractorDemo || !validId.test(item) || !object(resources) ||
      Object.entries(resources).some(([name,id])=>!name.trim() || name!==name.trim() ||
        name.length>160 || typeof id!=='string' || !validId.test(id)))) {
    throw new Error('Invalid SURF catalog owners');
  }
  if (!object(entraLinks) || Object.keys(entraLinks).length>100 ||
      Object.entries(entraLinks).some(([key,id]) => !/^[a-z0-9][a-z0-9-]{0,79}$/.test(key) ||
        typeof id!=='string' || !validId.test(id)) ||
      new Set(Object.values(entraLinks)).size!==Object.keys(entraLinks).length) {
    throw new Error('Invalid SURF Entra ID mapping');
  }
  if (!object(contacts) || Object.entries(contacts).some(([department,entry]) =>
      !intake || !['営業管理','法務','ファイナンス','人事','購買'].includes(department)
      || !object(entry) || Object.keys(entry).length !== 2 || typeof entry.email !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,62}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*example\.test$/.test(entry.email)
      || typeof entry.owner !== 'string' || !validId.test(entry.owner) || approvers.includes(entry.owner))) {
    throw new Error('Invalid SURF intake contacts');
  }
  let classificationVersion;
  if (classificationTree !== undefined) {
    const label = value => typeof value === 'string' && value.length > 0 && value.length <= 80
      && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
    if (!intake || !object(classificationTree) || !Object.keys(classificationTree).length
        || JSON.stringify(classificationTree).length > 16384
        || Object.entries(classificationTree).some(([top,branches]) => !label(top) || !object(branches)
          || Object.entries(branches).some(([branch,leaves]) => !label(branch) || !Array.isArray(leaves)
            || leaves.some(leaf => !label(leaf)) || new Set(leaves).size !== leaves.length))) {
      throw new Error('Invalid SURF intake classification tree');
    }
    classificationVersion = '1-' + createHash('sha256').update(JSON.stringify(classificationTree)).digest('hex');
  }
  const invalid = () => { throw new Error('Invalid SURF report client'); };
  if (priorities !== undefined && (!intake || !Array.isArray(priorities) || priorities.length !== 4
      || priorities.some((row,i) => !Array.isArray(row) || row.length !== 4 || row.some((p,j) =>
        !Number.isInteger(p) || p < 1 || p > 4 || (i && p > priorities[i-1][j]) || (j && p > row[j-1]))))) {
    throw new Error('Invalid SURF intake priorities');
  }
  if (reportClient !== undefined && reportClients !== undefined) invalid();
  const list = reportClients === undefined
    ? reportClient === undefined ? [] : [{...reportClient,id:'default'}]
    : reportClients;
  if (!Array.isArray(list) || list.length > 32) invalid();
  const ids = new Set();
  const digests = new Set();
  function credential(input) {
    const { digest, expiresAt } = input ?? {};
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || digests.has(digest)
        || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) invalid();
    digests.add(digest);
    return { digest, expiresAt };
  }
  const clients = list.map(input => {
    const { company, id:clientId, perMinute, previous } = input ?? {};
    if (company !== id || typeof clientId !== 'string' || !validId.test(clientId) || ids.has(clientId)
        || !Number.isInteger(perMinute) || perMinute < 1 || perMinute > 600) invalid();
    ids.add(clientId);
    const keys = [credential(input)];
    if (previous !== undefined) {
      keys.push(credential(previous));
      if (keys[1].expiresAt >= keys[0].expiresAt) invalid();
    }
    return { id:clientId, perMinute, keys };
  });
  if (!['off','open','paused'].includes(proposals) || (proposals!=='off' && !intake)) throw new Error('Invalid SURF_PROPOSAL_INTAKE');
  const machineClients=caseClientsFor(id,caseClients);
  const oidc = oidcInput === undefined ? undefined : oidcOptions(oidcInput, mode);
  const scim = scimInput === undefined ? undefined : scimOptions(scimInput, oidc);
  const scheduler = schedulerInput === undefined ? undefined : schedulerOptions(schedulerInput);
  const monitor = monitorInput === undefined ? undefined : monitorOptions(monitorInput, scheduler);
  if (scheduler && monitor && monitor.keys.some((key) => scheduler.keys.some((other) => other.digest === key.digest))) {
    throw new Error('Invalid SURF monitor settings: SURF_MONITOR and SURF_SCHEDULER keys must differ');
  }
  const oktaProvisioning = oktaProvisioningInput === undefined ? undefined : oktaProvisioningOptions(oktaProvisioningInput);
  const retention = retentionInput === undefined ? undefined : retentionOptions(retentionInput);
  return { id, mode, proposals, requestDrafts:draftPolicies(machineClients,requestDrafts), caseClients:machineClients, approvers, managerAlternates, entraLinks, contractorDemo, clients, intake, channelDemo, noticeTemplates, proxies, catalogProxies, catalogOwners, priorities, contacts, classificationTree, classificationVersion, ...(oidc ? { oidc } : {}), ...(scim ? { scim } : {}), ...(scheduler ? { scheduler } : {}), ...(monitor ? { monitor } : {}), ...(retention ? { retention } : {}), ...(oktaProvisioning ? { oktaProvisioning } : {}), run: randomUUID() };
}

function keySetOptions(input, errorMessage) {
  const invalid = () => { throw new Error(errorMessage); };
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => key !== 'keys')) invalid();
  const { keys } = input;
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 2) invalid();
  const digests = new Set();
  const normalizedKeys = keys.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some(key => key !== 'digest' && key !== 'expiresAt')) invalid();
    const { digest, expiresAt } = entry;
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || digests.has(digest)
        || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) invalid();
    digests.add(digest);
    return { digest, expiresAt };
  });
  return { keys: normalizedKeys };
}

function schedulerOptions(input) {
  return keySetOptions(input, 'Invalid SURF scheduler settings');
}

function monitorOptions(input, scheduler) {
  const normalized = keySetOptions(input, 'Invalid SURF monitor settings');
  if (!scheduler) throw new Error('Invalid SURF monitor settings: SURF_SCHEDULER is required');
  return normalized;
}

const retentionKinds = new Set([
  'ticket', 'request', 'change', 'knowledge', 'asset', 'settings',
  'draft', 'user', 'audit', 'record',
]);

function validCalendarDate(value) {
  // Only a string in this exact form comes back unchanged.
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function retentionOptions(input) {
  const invalid = () => { throw new Error('Invalid SURF retention settings'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !['days', 'delete', 'clockConfirmed'].includes(key))) invalid();
  const { days, delete: remove, clockConfirmed } = input;
  if (!('days' in input) && !('delete' in input) && !('clockConfirmed' in input)) invalid();
  const normalized = {};
  if ('days' in input) {
    if (!days || typeof days !== 'object' || Array.isArray(days)) invalid();
    const entries = Object.entries(days);
    if (!entries.length) invalid();
    const normalizedDays = {};
    for (const [kind, value] of entries) {
      if (!retentionKinds.has(kind) || !Number.isInteger(value) || value < 30 || value > 36500) invalid();
      normalizedDays[kind] = value;
    }
    normalized.days = normalizedDays;
  }
  if ('delete' in input) {
    if (typeof remove !== 'boolean') invalid();
    normalized.delete = remove;
  }
  if ('clockConfirmed' in input) {
    if (!validCalendarDate(clockConfirmed)) invalid();
    normalized.clockConfirmed = clockConfirmed;
  }
  return normalized;
}

const scimFields = new Set(['provider','keys','perMinute','linkOidc','allowReactivation']);

function scimOptions(input, oidc) {
  const invalid = () => { throw new Error('Invalid SURF SCIM settings'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !scimFields.has(key))) invalid();
  const { provider = 'scim', keys, perMinute = 120, linkOidc, allowReactivation = false } = input;
  if (!['okta','entra','scim'].includes(provider)) invalid();
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 2) invalid();
  const digests = new Set();
  const normalizedKeys = keys.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).some(key => key !== 'digest' && key !== 'expiresAt')) invalid();
    const { digest, expiresAt } = entry;
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || digests.has(digest)
        || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) invalid();
    digests.add(digest);
    return { digest, expiresAt };
  });
  if (!Number.isInteger(perMinute) || perMinute < 1 || perMinute > 600) invalid();
  if (linkOidc !== undefined && typeof linkOidc !== 'boolean') invalid();
  if (allowReactivation !== undefined && typeof allowReactivation !== 'boolean') invalid();
  const linked = linkOidc === undefined ? Boolean(oidc) : linkOidc;
  if (linked && !oidc) invalid();
  if (linked && oidc.subjectClaim === 'oid_tid' && !oidc.tenantId) invalid();
  return { provider, keys: normalizedKeys, perMinute, linkOidc: linked, allowReactivation };
}

const oktaProvisioningFields = new Set(['baseUrl','apiToken','contractorGroupId','loginDomain','activateOnCreate','timeoutMs']);

function oktaProvisioningBaseUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password || url.hash || url.search) return false;
  if (url.protocol === 'https:') {
    if (!url.hostname) return false;
  } else if (url.protocol === 'http:') {
    const port = Number(url.port);
    if ((url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') ||
        !/^\d+$/.test(url.port) || !Number.isInteger(port) || port <= 0 || port >= 65536) return false;
  } else {
    return false;
  }
  if (url.pathname.replace(/\/+$/, '') !== '') return false;
  return url.origin;
}

// Okta Management API settings are validated before any listener opens. The
// SSWS token stays in the company binding and is never copied into responses
// or audit records.
function oktaProvisioningOptions(input) {
  const invalid = () => { throw new Error('Invalid SURF Okta provisioning settings'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !oktaProvisioningFields.has(key))) invalid();
  const { baseUrl, apiToken, contractorGroupId, loginDomain, activateOnCreate = true, timeoutMs = 5000 } = input;
  const normalizedBaseUrl = oktaProvisioningBaseUrl(baseUrl);
  if (!normalizedBaseUrl) invalid();
  if (typeof apiToken !== 'string' || apiToken.length < 16 || apiToken.length > 512
      || /[\s\x00-\x1f\x7f]/.test(apiToken)) invalid();
  if (typeof contractorGroupId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(contractorGroupId)) invalid();
  if (typeof loginDomain !== 'string' || loginDomain.length > 253 ||
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(loginDomain)) invalid();
  if (typeof activateOnCreate !== 'boolean') invalid();
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 15000) invalid();
  return {
    baseUrl: normalizedBaseUrl,
    apiToken,
    contractorGroupId,
    loginDomain: loginDomain.toLowerCase(),
    activateOnCreate,
    timeoutMs,
  };
}

const oidcFields = new Set(['provider','issuer','clientId','clientSecret','subjectClaim','tenantId','scopes','requireMfa','requireVerifiedEmail','clockSkewSeconds','disableLocalLogin']);

function oidcEndpoint(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.username || url.password || url.hash || url.search) return false;
  if (url.protocol === 'https:') return Boolean(url.hostname);
  const port = Number(url.port);
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    && /^\d+$/.test(url.port) && Number.isInteger(port) && port > 0 && port < 65536;
}

// OIDC configuration is validated before any listener opens. The client
// secret stays in the company binding and is never copied into responses or
// audit records.
function oidcOptions(input, mode) {
  const invalid = () => { throw new Error('Invalid SURF OIDC settings'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => !oidcFields.has(key))) invalid();
  const { provider, issuer, clientId, clientSecret, subjectClaim, tenantId, scopes, requireMfa, requireVerifiedEmail, clockSkewSeconds, disableLocalLogin } = input;
  if (!['okta','entra','oidc'].includes(provider)) invalid();
  if (!oidcEndpoint(issuer)) invalid();
  if (typeof clientId !== 'string' || !clientId.trim() || clientId.length > 200 || /[\x00-\x1f\x7f]/.test(clientId)) invalid();
  if (clientSecret !== undefined && (typeof clientSecret !== 'string' || !clientSecret.length
      || clientSecret.length > 1000 || /[\x00-\x1f\x7f]/.test(clientSecret))) invalid();
  const claim = subjectClaim === undefined ? (provider === 'entra' ? 'oid_tid' : 'sub') : subjectClaim;
  if (!['sub','oid_tid'].includes(claim)) invalid();
  if (tenantId !== undefined && (typeof tenantId !== 'string' || !tenantId.trim()
      || tenantId.length > 200 || /[\x00-\x1f\x7f]/.test(tenantId))) invalid();
  const scopeList = scopes === undefined ? ['openid','profile','email'] : scopes;
  if (!Array.isArray(scopeList) || scopeList.length > 20 || !scopeList.includes('openid')
      || new Set(scopeList).size !== scopeList.length
      || scopeList.some(scope => typeof scope !== 'string' || !/^[A-Za-z0-9._:/-]{1,64}$/.test(scope))) invalid();
  if (requireMfa !== undefined && typeof requireMfa !== 'boolean') invalid();
  if (requireVerifiedEmail !== undefined && typeof requireVerifiedEmail !== 'boolean') invalid();
  if (clockSkewSeconds !== undefined && (!Number.isInteger(clockSkewSeconds) || clockSkewSeconds < 0 || clockSkewSeconds > 300)) invalid();
  if (disableLocalLogin !== undefined && typeof disableLocalLogin !== 'boolean') invalid();
  const normalized = {
    provider, issuer, clientId,
    ...(clientSecret === undefined ? {} : { clientSecret }),
    subjectClaim: claim,
    ...(tenantId === undefined ? {} : { tenantId }),
    scopes: [...scopeList],
    requireMfa: requireMfa === undefined ? true : requireMfa,
    requireVerifiedEmail: requireVerifiedEmail === undefined ? false : requireVerifiedEmail,
    clockSkewSeconds: clockSkewSeconds === undefined ? 60 : clockSkewSeconds,
    disableLocalLogin: mode === 'locked' ? true : (disableLocalLogin === undefined ? false : disableLocalLogin),
  };
  return normalized;
}

export async function upgradeCompany(db) {
  const columns = (await db.prepare('PRAGMA table_info(surf_report_reads)').all()).results;
  if (!columns.some(column => column.name === 'client_id')) {
    await db.batch([
      db.prepare("ALTER TABLE surf_report_reads ADD COLUMN client_id TEXT NOT NULL DEFAULT 'default'"),
      db.prepare('CREATE INDEX surf_report_client_window ON surf_report_reads(client_id,occurred_at)'),
      db.prepare('CREATE INDEX surf_report_failures ON access_events(action,reason_code,occurred_at)'),
    ]);
  }
  // Only the built-in synthetic destinations may be mapped to a company's
  // local sinks. A custom address cannot become an implicit external route.
  await db.batch([
    db.prepare(`CREATE VIEW IF NOT EXISTS surf_destinations AS
      SELECT d.user_id,d.channel,
        CASE d.channel WHEN 'email' THEN d.user_id || '@' || c.company || '.example.test'
          ELSE '@' || d.user_id || '.' || c.company || '.' || d.channel || '.mock' END AS address,
        (d.active=1 AND d.address=CASE d.channel WHEN 'email' THEN d.user_id || '@example.test'
          ELSE '@' || d.user_id || '.' || d.channel || '.mock' END) AS active
      FROM delivery_destinations d CROSS JOIN surf_company c WHERE c.singleton=1`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS surf_monthly_recipient BEFORE INSERT ON report_mailings
      WHEN NOT EXISTS (SELECT 1 FROM surf_destinations d JOIN users u ON u.id=d.user_id
        JOIN report_recipients r ON r.user_id=u.id
        WHERE d.user_id=NEW.user_id AND d.channel='email' AND d.address=NEW.address
        AND d.active=1 AND u.active=1 AND r.active=1)
      BEGIN SELECT RAISE(ABORT,'Monthly recipient changed'); END`),
  ]);
}

// A database and bucket may be paired only while both are empty. In particular,
// never claim an existing single-organization installation for a new company.
export async function checkCompany(db, bucket, company, { initialize = false } = {}) {
  const exists = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='surf_company'").first();
  const object = await bucket.get(marker);
  const mismatch = () => { throw new Error('SURF company binding mismatch (D1 / R2)'); };
  if (!company) {
    if (exists || object) mismatch();
    return;
  }
  if (exists) {
    const row = await db.prepare('SELECT company,pair FROM surf_company WHERE singleton=1').first();
    if (!row || row.company !== company.id || !object || await object.text() !== row.pair) mismatch();
    return;
  }
  if (!initialize || object || (await bucket.list({limit:1})).objects.length ||
      await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").first()) mismatch();
  const pair = randomUUID();
  await db.batch([
    db.prepare('CREATE TABLE surf_company (singleton INTEGER PRIMARY KEY CHECK(singleton=1), company TEXT NOT NULL, pair TEXT NOT NULL, run TEXT)'),
    db.prepare('INSERT INTO surf_company(singleton,company,pair) VALUES(1,?,?)').bind(company.id,pair),
    db.prepare('CREATE TABLE surf_report_reads (id TEXT PRIMARY KEY, occurred_at INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX surf_report_window ON surf_report_reads(occurred_at)'),
    ...['UPDATE','DELETE'].map(op => db.prepare(`CREATE TRIGGER surf_report_no_${op} BEFORE ${op} ON surf_report_reads
      BEGIN SELECT RAISE(ABORT,'Append-only report reads'); END`)),
  ]);
  await bucket.put(marker,pair);
}
