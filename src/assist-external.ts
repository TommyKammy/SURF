import { defaultModels, endpoints, type AssistProvider } from './assist-provider.js';
import { assistProviders, type Db } from './assist-common.js';
import type { Env } from './identity.js';

export const externalPurposes = ['draft', 'policy', 'reply', 'routing', 'knowledge'] as const;
export type ExternalPurpose = typeof externalPurposes[number];

// Exact user-message fields sent by src/assist-provider.ts for each purpose.
// Nested object keys are recorded as dotted paths.
export const externalPurposeItems: Record<ExternalPurpose, readonly string[]> = {
  draft: ['title', 'description', 'kind', 'category',
    'articles.id', 'articles.version', 'articles.title', 'articles.body',
    'groups.id', 'groups.name'],
  policy: ['title', 'description', 'clause.id', 'clause.text', 'article'],
  reply: ['title', 'description', 'kind', 'category',
    'articles.id', 'articles.version', 'articles.title', 'articles.body'],
  routing: ['title', 'description', 'kind', 'category',
    'articles.id', 'articles.version', 'articles.title', 'articles.body',
    'groups.id', 'groups.name'],
  knowledge: ['mode', 'resolution', 'article.title', 'article.body'],
};

export class ExternalNotApprovedError extends Error {
  status = 403;
  code = 'ASSIST_NOT_APPROVED';
  constructor() {
    super('この送信先と目的は、管理者が承認していません。');
  }
}

// The newest row for a provider decides. Endpoint, model and the purpose's
// item list must exactly match the current code constants.
export function externalApproved(provider: AssistProvider, purpose: ExternalPurpose) {
  if (!(provider in endpoints) || !externalPurposes.includes(purpose)) {
    throw new Error('Unknown external approval target');
  }
  const items = JSON.stringify(externalPurposeItems[purpose]).replaceAll("'", "''");
  return `EXISTS (SELECT 1 FROM assist_external_approvals approval
    WHERE approval.version=(SELECT max(version) FROM assist_external_approvals latest
        WHERE latest.provider='${provider}')
      AND approval.provider='${provider}'
      AND approval.endpoint='${endpoints[provider]}'
      AND approval.model='${defaultModels[provider]}'
      AND json_valid(approval.scope) AND json_type(approval.scope)='object'
      AND json_type(approval.scope,'$.${purpose}')='array'
      AND json_extract(approval.scope,'$.${purpose}')=json('${items}'))`;
}

export async function isExternalApproved(db: Db, provider: AssistProvider, purpose: ExternalPurpose) {
  return Boolean(await db.prepare('SELECT 1 WHERE ' + externalApproved(provider, purpose)).first());
}

export async function approvedProviders(db: Db, env: Env, purpose: ExternalPurpose): Promise<AssistProvider[]> {
  const result: AssistProvider[] = [];
  for (const provider of assistProviders(env)) {
    if (await isExternalApproved(db, provider, purpose)) result.push(provider);
  }
  return result;
}
