import type { OktaProvisioningConfig } from './company.js';

export type AccountState = 'missing' | 'ungrouped' | 'active' | 'disabled';

export interface ContractorJobContext {
  externalId: string;
  kind: 'issue' | 'disable';
  number: number;
  lastTicket: number;
  cachedState: AccountState;
  answers?: { subject?: string; dept?: string };
}

export interface ContractorExecutionOutcome {
  before: AccountState;
  after: AccountState;
  status: 'ready' | 'check' | 'manual' | 'verified';
  result: string;
  /** プロバイダから実際に観測・確定した状態（未観測・通信失敗時は undefined） */
  observedState?: AccountState;
  /** surf_mock_accounts.last_ticket を更新すべき実変更または照合完了か */
  recordTicket?: boolean;
  /** 停止を確認して次の通信を送らなかった */
  stopped?: boolean;
}

export type ContractorMode = 'execute' | 'reconcile' | 'manual';

export class OktaUnreachableError extends Error {
  transport = false;
  constructor(transport = false) {
    super('Okta upstream unavailable');
    this.name = 'OktaUnreachableError';
    this.transport = transport;
  }
}

export class OktaStopError extends Error {
  constructor() {
    super('External identity sending is stopped');
    this.name = 'OktaStopError';
  }
}

/** Checked before every request. `sent` tells whether a changing request may have gone out. */
export interface StopWatch {
  stopped: () => Promise<boolean>;
  sent: boolean;
}

async function checkStop(watch?: StopWatch) {
  if (watch && await watch.stopped()) throw new OktaStopError();
}

export interface OktaObservation {
  state: AccountState;
  oktaUserId: string | null;
  oktaStatus: string | null;
  inGroup: boolean;
}

const MAX_BODY_BYTES = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function readLimitedText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > limit) throw new OktaUnreachableError(false);
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new OktaUnreachableError(false);
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already cancelled */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new OktaUnreachableError(false);
  }
}

interface OktaRequestOptions {
  method?: string;
  body?: unknown;
}

async function oktaFetch(config: OktaProvisioningConfig, path: string, options: OktaRequestOptions = {}, deadline?: number,
  watch?: StopWatch) {
  await checkStop(watch);
  const remaining = deadline === undefined
    ? config.timeoutMs
    : Math.min(config.timeoutMs, deadline - Date.now());
  if (remaining <= 0) throw new OktaUnreachableError(true);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const headers: Record<string, string> = {
      authorization: `SSWS ${config.apiToken}`,
      accept: 'application/json',
    };
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const init: RequestInit = {
      method: options.method ?? 'GET',
      headers,
      ...(body === undefined ? {} : { body }),
      signal: controller.signal,
      redirect: 'error',
    };
    if (watch && init.method !== 'GET') watch.sent = true;
    let response: Response;
    try {
      response = await fetch(config.baseUrl + path, init);
    } catch (error) {
      const cause = (error as { cause?: unknown } | null)?.cause;
      const detail = `${String(error)} ${String(cause ?? '')}`;
      if (error instanceof TypeError && String(error).includes('Invalid redirect')) {
        // Some runtimes gate the 'error' redirect mode behind a compatibility
        // flag. Keep the same no-follow guarantee by rejecting 3xx manually.
        await checkStop(watch);
        try {
          response = await fetch(config.baseUrl + path, { ...init, redirect: 'manual' });
        } catch {
          throw new OktaUnreachableError(true);
        }
        if (response.status >= 300 && response.status < 400) {
          if (response.body) await response.body.cancel().catch(() => {});
          throw new OktaUnreachableError(false);
        }
      } else if (error instanceof TypeError && /redirect/i.test(detail)) {
        throw new OktaUnreachableError(false);
      } else {
        throw new OktaUnreachableError(true);
      }
    }
    let text: string;
    try {
      text = await readLimitedText(response, MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof OktaUnreachableError) throw error;
      throw new OktaUnreachableError(controller.signal.aborted);
    }
    return { status: response.status, text };
  } finally {
    clearTimeout(timer);
  }
}

const ACTIVE_OKTA_STATUSES = ['ACTIVE', 'PROVISIONED', 'RECOVERY', 'PASSWORD_EXPIRED'];

function oktaActiveStatus(config: OktaProvisioningConfig, status: string | null) {
  if (status === null) return false;
  return ACTIVE_OKTA_STATUSES.includes(status) ||
    (status === 'STAGED' && config.activateOnCreate === false);
}

export async function observeOkta(
  config: OktaProvisioningConfig,
  login: string,
  deadline?: number,
  watch?: StopWatch,
): Promise<OktaObservation> {
  const user = await oktaFetch(config, `/api/v1/users/${encodeURIComponent(login)}`, {}, deadline, watch);
  if (user.status === 404) {
    return { state: 'missing', oktaUserId: null, oktaStatus: null, inGroup: false };
  }
  if (user.status !== 200) throw new OktaUnreachableError(false);
  let parsedUser: unknown;
  try {
    parsedUser = JSON.parse(user.text);
  } catch {
    throw new OktaUnreachableError(false);
  }
  if (!isRecord(parsedUser) || typeof parsedUser.id !== 'string' || !parsedUser.id.trim() ||
      typeof parsedUser.status !== 'string') {
    throw new OktaUnreachableError(false);
  }
  const oktaUserId = parsedUser.id;
  const oktaStatus = parsedUser.status;
  const groups = await oktaFetch(config, `/api/v1/users/${encodeURIComponent(oktaUserId)}/groups`, {}, deadline, watch);
  if (groups.status !== 200) throw new OktaUnreachableError(false);
  let parsedGroups: unknown;
  try {
    parsedGroups = JSON.parse(groups.text);
  } catch {
    throw new OktaUnreachableError(false);
  }
  if (!Array.isArray(parsedGroups)) throw new OktaUnreachableError(false);
  const inGroup = parsedGroups.some(group => isRecord(group) && group.id === config.contractorGroupId);
  const trulyDisabled = oktaStatus === 'DEPROVISIONED' && !inGroup;
  const trulyActive = oktaActiveStatus(config, oktaStatus) && inGroup;
  const state: AccountState = trulyDisabled ? 'disabled' : trulyActive ? 'active' : 'ungrouped';
  return { state, oktaUserId, oktaStatus, inGroup };
}

function splitContractorName(subject: string | undefined, externalId: string) {
  const text = typeof subject === 'string' ? subject.trim() : '';
  if (!text) return { firstName: externalId, lastName: 'Contractor' };
  const parts = text.split(/[\s\u3000]+/).filter(Boolean);
  if (parts.length === 1) return { firstName: parts[0], lastName: 'Contractor' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

// This provider simulates an independent account and one contractor group.
// A lost reply deliberately leaves the job unverified, even if the provider
// committed the desired change. Reconciliation itself never mutates it.
export function simulateContractor(job: ContractorJobContext, mode: string, fault: string): ContractorExecutionOutcome {
  const before = job.cachedState;
  const desired: AccountState = job.kind === 'issue' ? 'active' : 'disabled';
  const outcome = (status: ContractorExecutionOutcome['status'], result: string, after: AccountState = before) =>
    ({ before, after, status, result });
  if (job.lastTicket > job.number) return outcome('manual', 'superseded');
  if (before === desired) return outcome('verified', 'matched');
  if (before === 'disabled' && job.kind === 'issue') return outcome('manual', 'disabled');
  if (before === 'missing' && job.kind === 'disable') return outcome('manual', 'missing');
  if (mode === 'reconcile') return outcome('ready', 'retry');
  if (fault === 'before') return outcome('check', 'unreachable');
  if (fault === 'partial') return outcome('check', 'group_pending', 'ungrouped');
  if (fault === 'lost') return outcome('check', 'unknown', desired);
  return outcome('verified', mode === 'manual' ? 'manual_match' : 'confirmed', desired);
}

export async function executeOktaContractor(
  config: OktaProvisioningConfig,
  job: ContractorJobContext,
  mode: ContractorMode,
  deadline?: number,
  watch?: StopWatch,
): Promise<ContractorExecutionOutcome> {
  if (job.lastTicket > job.number) {
    return { before: job.cachedState, after: job.cachedState, status: 'manual', result: 'superseded' };
  }
  const login = `${job.externalId}@${config.loginDomain}`;
  const stoppedOutcome = (before: AccountState): ContractorExecutionOutcome => ({
    before, after: before, status: 'check',
    result: watch?.sent ? 'unknown' : 'unreachable', stopped: true,
  });
  let observation: OktaObservation;
  try {
    observation = await observeOkta(config, login, deadline, watch);
  } catch (error) {
    if (error instanceof OktaStopError) return stoppedOutcome(job.cachedState);
    return { before: job.cachedState, after: job.cachedState, status: 'check', result: 'unreachable' };
  }
  const before = observation.state;
  const trulyDisabled = observation.oktaStatus === 'DEPROVISIONED' && !observation.inGroup;
  const trulyActive = oktaActiveStatus(config, observation.oktaStatus) && observation.inGroup;
  if (job.kind === 'issue') {
    if (observation.oktaStatus === 'DEPROVISIONED' ||
        observation.oktaStatus === 'SUSPENDED' ||
        observation.oktaStatus === 'LOCKED_OUT') {
      return {
        before, after: before, status: 'manual', result: 'disabled',
        observedState: trulyDisabled ? 'disabled' : undefined,
      };
    }
    if (trulyActive) {
      return {
        before, after: before, status: 'verified',
        result: mode === 'manual' ? 'manual_match' : 'matched',
        observedState: 'active', recordTicket: true,
      };
    }
  } else {
    if (trulyDisabled) {
      return {
        before, after: before, status: 'verified',
        result: mode === 'manual' ? 'manual_match' : 'matched',
        observedState: 'disabled', recordTicket: true,
      };
    }
    if (before === 'missing') {
      return { before, after: before, status: 'manual', result: 'missing', observedState: before };
    }
  }
  if (mode === 'reconcile') {
    return { before, after: before, status: 'ready', result: 'retry', observedState: before };
  }

  if (job.kind === 'issue') {
    let oktaUserId = before === 'missing' ? null : observation.oktaUserId;
    if (before === 'missing') {
      const { firstName, lastName } = splitContractorName(job.answers?.subject, job.externalId);
      const dept = typeof job.answers?.dept === 'string' ? job.answers.dept.trim() : '';
      const profile: Record<string, string> = { firstName, lastName, email: login, login };
      if (dept) profile.department = dept;
      let created: { status: number; text: string };
      try {
        created = await oktaFetch(
          config,
          `/api/v1/users?activate=${config.activateOnCreate ? 'true' : 'false'}`,
          { method: 'POST', body: { profile } },
          deadline,
          watch,
        );
      } catch (error) {
        if (error instanceof OktaStopError) return stoppedOutcome(before);
        const transport = error instanceof OktaUnreachableError && error.transport;
        return {
          before, after: before, status: 'check',
          result: transport ? 'unknown' : 'unreachable',
        };
      }
      if (created.status !== 200 && created.status !== 201) {
        return { before, after: before, status: 'check', result: 'unreachable' };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(created.text);
      } catch {
        return { before, after: before, status: 'check', result: 'unknown' };
      }
      if (!isRecord(parsed) || typeof parsed.id !== 'string' || !parsed.id.trim()) {
        return { before, after: before, status: 'check', result: 'unknown' };
      }
      oktaUserId = parsed.id;
    }
    if (!oktaUserId) {
      return { before, after: before, status: 'check', result: 'unknown' };
    }
    let groupResult: { status: number; text: string } | null = null;
    try {
      groupResult = await oktaFetch(
        config,
        `/api/v1/groups/${encodeURIComponent(config.contractorGroupId)}/users/${encodeURIComponent(oktaUserId)}`,
        { method: 'PUT' },
        deadline,
        watch,
      );
    } catch (error) {
      if (error instanceof OktaStopError) return stoppedOutcome(before);
      return { before, after: before, status: 'check', result: 'unknown' };
    }
    if (!groupResult || (groupResult.status !== 204 && groupResult.status !== 200)) {
      return {
        before, after: 'ungrouped', status: 'check', result: 'group_pending',
        observedState: 'ungrouped', recordTicket: true,
      };
    }
    let readback: OktaObservation;
    try {
      readback = await observeOkta(config, login, deadline, watch);
    } catch (error) {
      if (error instanceof OktaStopError) return stoppedOutcome(before);
      return { before, after: before, status: 'check', result: 'unknown' };
    }
    if (readback.oktaUserId !== oktaUserId) {
      return { before, after: before, status: 'check', result: 'unknown' };
    }
    if (readback.state === 'active' && oktaActiveStatus(config, readback.oktaStatus) && readback.inGroup) {
      return {
        before, after: 'active', status: 'verified',
        result: mode === 'manual' ? 'manual_match' : 'confirmed',
        observedState: 'active', recordTicket: true,
      };
    }
    if (readback.state === 'ungrouped') {
      return {
        before, after: 'ungrouped', status: 'check', result: 'group_pending',
        observedState: 'ungrouped', recordTicket: true,
      };
    }
    return { before, after: before, status: 'check', result: 'unknown' };
  }

  // kind === 'disable'
  const oktaUserId = observation.oktaUserId;
  if (!oktaUserId) {
    return { before, after: before, status: 'check', result: 'unknown' };
  }
  if (observation.inGroup) {
    let removed: { status: number; text: string } | null = null;
    try {
      removed = await oktaFetch(
        config,
        `/api/v1/groups/${encodeURIComponent(config.contractorGroupId)}/users/${encodeURIComponent(oktaUserId)}`,
        { method: 'DELETE' },
        deadline,
        watch,
      );
    } catch (error) {
      if (error instanceof OktaStopError) return stoppedOutcome(before);
      removed = null;
    }
    if (!removed || ![200, 204, 404].includes(removed.status)) {
      return { before, after: before, status: 'check', result: 'unknown' };
    }
  }
  if (observation.oktaStatus !== 'DEPROVISIONED') {
    let deactivated: { status: number; text: string } | null = null;
    try {
      deactivated = await oktaFetch(
        config,
        `/api/v1/users/${encodeURIComponent(oktaUserId)}/lifecycle/deactivate`,
        { method: 'POST' },
        deadline,
        watch,
      );
    } catch (error) {
      if (error instanceof OktaStopError) return stoppedOutcome(before);
      deactivated = null;
    }
    if (!deactivated || (deactivated.status !== 200 && deactivated.status !== 204)) {
      return { before, after: before, status: 'check', result: 'unknown' };
    }
  }
  let readback: OktaObservation;
  try {
    readback = await observeOkta(config, login, deadline, watch);
  } catch (error) {
    if (error instanceof OktaStopError) return stoppedOutcome(before);
    return { before, after: before, status: 'check', result: 'unknown' };
  }
  if (readback.oktaUserId !== oktaUserId) {
    return { before, after: before, status: 'check', result: 'unknown' };
  }
  if (readback.state === 'disabled' && readback.oktaStatus === 'DEPROVISIONED' && !readback.inGroup) {
    return {
      before, after: 'disabled', status: 'verified',
      result: mode === 'manual' ? 'manual_match' : 'confirmed',
      observedState: 'disabled', recordTicket: true,
    };
  }
  return { before, after: before, status: 'check', result: 'unknown' };
}
