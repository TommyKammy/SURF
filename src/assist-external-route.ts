import { defaultModels, endpoints, type AssistProvider } from './assist-provider.js';
import { keyFor, providers } from './assist-common.js';
import {
  externalPurposeItems, externalPurposes, type ExternalPurpose,
} from './assist-external.js';
import { assistAdmin } from './assist-shadow.js';
import { choice, conflict, HttpError, integer, invalid, json, jsonInput, missing } from './http.js';
import type { Env } from './identity.js';
import { activeActor, commit, committed, replayed, statement, type Context } from './store.js';

type HistoryPurpose = 'draft' | 'policy' | 'reply' | 'routing' | 'knowledge';
const historyPurposes: readonly HistoryPurpose[] = ['draft', 'policy', 'reply', 'routing', 'knowledge'];

type ApprovalRow = {
  version: number; provider: AssistProvider; endpoint: string; model: string;
  scope: string; event_id: string; created_at: string;
};
type HistoryRow = ApprovalRow & { actor_id: string; actor_name: string };

function hostOf(endpoint: string) {
  try { return new URL(endpoint).host; } catch { return endpoint; }
}

function parseScope(raw: string): Record<string, unknown> {
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

function scopePurposes(raw: string, purposes: readonly string[] = externalPurposes): string[] {
  const scope = parseScope(raw);
  return purposes.filter(purpose =>
    Array.isArray(scope[purpose]) && (scope[purpose] as unknown[]).length > 0);
}

function canonicalScope(raw: string) {
  const scope = parseScope(raw);
  const normalized: Record<string, unknown> = {};
  for (const purpose of scopePurposes(raw, historyPurposes)) normalized[purpose] = scope[purpose];
  return JSON.stringify(normalized);
}

function sameItems(value: unknown, expected: readonly string[]) {
  return Array.isArray(value) && value.length === expected.length
    && value.every((item, index) => item === expected[index]);
}

async function read(ctx: Context, env: Env) {
  const [versionRow, history] = await Promise.all([
    ctx.db.prepare('SELECT coalesce(max(version),0) AS version FROM assist_external_approvals')
      .first<{ version: number }>(),
    ctx.db.prepare(`SELECT a.version,a.provider,a.endpoint,a.model,a.scope,a.event_id,a.created_at,
        o.actor_id,u.name AS actor_name
      FROM assist_external_approvals a
      JOIN operations o ON o.event_id=a.event_id
      JOIN users u ON u.id=o.actor_id
      ORDER BY a.version DESC LIMIT 20`).all<HistoryRow>(),
  ]);
  const destinations = [];
  for (const provider of providers) {
    const latest = await ctx.db.prepare(`SELECT version,provider,endpoint,model,scope,event_id,created_at
      FROM assist_external_approvals WHERE provider=? ORDER BY version DESC LIMIT 1`)
      .bind(provider).first<ApprovalRow>();
    let current = null;
    if (latest) {
      const scope = parseScope(latest.scope);
      const stored = scopePurposes(latest.scope);
      if (stored.length) {
        const baseMatches = latest.endpoint === endpoints[provider]
          && latest.model === defaultModels[provider];
        const valid: ExternalPurpose[] = [];
        const outdated: ExternalPurpose[] = [];
        for (const purpose of stored as ExternalPurpose[]) {
          if (baseMatches && sameItems(scope[purpose], externalPurposeItems[purpose])) valid.push(purpose);
          else outdated.push(purpose);
        }
        const actor = await ctx.db.prepare(`SELECT o.actor_id,u.name FROM operations o
          JOIN users u ON u.id=o.actor_id WHERE o.event_id=?`)
          .bind(latest.event_id).first<{ actor_id: string; name: string }>();
        current = {
          purposes: valid,
          outdated,
          approvedBy: { id: actor?.actor_id ?? '', name: actor?.name ?? '' },
          approvedAt: latest.created_at,
        };
      }
    }
    destinations.push({
      provider,
      endpointHost: hostOf(endpoints[provider]),
      model: defaultModels[provider],
      configured: Boolean(keyFor(env, provider)),
      current,
    });
  }
  return json({
    version: versionRow?.version ?? 0,
    destinations,
    purposes: externalPurposes.map(id => ({ id, items: [...externalPurposeItems[id]] })),
    history: history.results.map(row => ({
      version: row.version,
      provider: row.provider,
      model: row.model,
      endpointHost: hostOf(row.endpoint),
      purposes: scopePurposes(row.scope, historyPurposes),
      by: row.actor_name,
      at: row.created_at,
    })),
  });
}

export async function externalApprovals(ctx: Context, env: Env) {
  await assistAdmin(ctx);
  if (ctx.request.method === 'GET') return read(ctx, env);
  if (ctx.request.method !== 'PUT') return missing();
  if (ctx.company?.intake) {
    throw new HttpError(409, 'CONFLICT', '会社別構造化受付モードでは自動返信・自動転送は無効です。');
  }
  const body = await jsonInput(ctx.request, ['version', 'provider', 'purposes', 'items']);
  const version = integer(body.version, 0, 2147483646);
  const provider = choice(body.provider, providers);
  if (!Array.isArray(body.purposes)) return invalid('目的を確認してください。');
  const requested: ExternalPurpose[] = [];
  for (const value of body.purposes) {
    const purpose = choice(value, externalPurposes);
    if (requested.includes(purpose)) return invalid('目的が重複しています。');
    requested.push(purpose);
  }
  const selected = externalPurposes.filter(purpose => requested.includes(purpose));
  let supplied: Record<string, string[]> | null = null;
  // An approval must carry the items the administrator saw; stopping need not.
  if (selected.length || body.items !== undefined) {
    if (!body.items || typeof body.items !== 'object' || Array.isArray(body.items)) {
      return invalid('送る項目を確認してください。');
    }
    supplied = {};
    for (const [id, list] of Object.entries(body.items)) {
      const purpose = choice(id, externalPurposes);
      if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) {
        return invalid('送る項目を確認してください。');
      }
      if (!sameItems(list, externalPurposeItems[purpose])) throw conflict();
      supplied[purpose] = [...externalPurposeItems[purpose]];
    }
    if (selected.some(purpose => !(purpose in supplied!))) throw conflict();
  }
  const action = selected.length ? 'assist.external.approve' : 'assist.external.revoke';
  const input = [version, provider, selected,
    supplied ? Object.fromEntries(externalPurposes.filter(p => p in supplied).map(p => [p, supplied[p]])) : null];
  if (await replayed(ctx, action, input)) return read(ctx, env);
  const head = await ctx.db.prepare('SELECT coalesce(max(version),0) AS version FROM assist_external_approvals')
    .first<{ version: number }>();
  if ((head?.version ?? 0) !== version) throw conflict();
  if (selected.length && !keyFor(env, provider)) {
    return invalid('この送信先には鍵が設定されていません。承認するには鍵を設定してください。');
  }
  const scope: Record<string, string[]> = {};
  for (const purpose of selected) scope[purpose] = [...externalPurposeItems[purpose]];
  const scopeJson = JSON.stringify(scope);
  const latest = await ctx.db.prepare(`SELECT version,provider,endpoint,model,scope,event_id,created_at
    FROM assist_external_approvals WHERE provider=? ORDER BY version DESC LIMIT 1`)
    .bind(provider).first<ApprovalRow>();
  if ((latest ? canonicalScope(latest.scope) : '{}') === scopeJson && (!selected.length
    || (latest?.endpoint === endpoints[provider] && latest.model === defaultModels[provider]))) {
    return invalid('変更がありません。');
  }
  await commit(ctx, {
    action, input, target: provider,
    gate: `SELECT 1 FROM users u WHERE ${activeActor} AND u.role='admin'
      AND (SELECT coalesce(max(version),0) FROM assist_external_approvals)=?`,
    gateArgs: [ctx.actor.id, version],
    detail: "json_object('provider',?,'endpoint',?,'model',?,'scope',json(?))",
    detailArgs: [provider, endpoints[provider], defaultModels[provider], scopeJson],
    write: (event, now) => [statement(ctx, `INSERT INTO assist_external_approvals
      (version,provider,endpoint,model,scope,event_id,created_at)
      SELECT ?,?,?,?,?,?,? WHERE ${committed}`,
    version + 1, provider, endpoints[provider], defaultModels[provider], scopeJson, event, now, event)],
  });
  return read(ctx, env);
}

