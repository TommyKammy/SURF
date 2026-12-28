export const integrationSources = [
  'idp-oidc',
  'scim-okta',
  'scim-entra',
  'email',
  'slack',
  'teams',
  'okta',
  'entra',
  'asset-sync',
  'ai-kb',
] as const;

export type IntegrationSource = typeof integrationSources[number];
export type IntegrationKind = 'idp' | 'scim' | 'email' | 'chat' | 'workforce' | 'device' | 'ai';

export interface SourceDefinition {
  kind: IntegrationKind;
  label: string;
  capabilities: string[];
  boundary: string;
}

export const sourceDefinitions: Record<IntegrationSource, SourceDefinition> = {
  'idp-oidc': {
    kind: 'idp',
    label: 'OIDC / IdP 境界',
    capabilities: ['oidc.assertion.issue', 'oidc.assertion.exchange', 'session.separation', 'access.revocation'],
    boundary: '署名検証・実IdP接続は未実装。ローカル発行の使い捨てアサーションだけで検証します。',
  },
  'scim-okta': {
    kind: 'scim',
    label: 'Okta SCIM',
    capabilities: ['scim.user.sync', 'department.sync', 'manager.sync', 'deactivate', 'external-id.idempotency'],
    boundary: '受信SCIMはローカル模擬投入のみ。実Oktaとは接続していません。',
  },
  'scim-entra': {
    kind: 'scim',
    label: 'Entra SCIM',
    capabilities: ['scim.user.sync', 'department.sync', 'manager.sync', 'deactivate', 'external-id.idempotency'],
    boundary: '受信SCIMはローカル模擬投入のみ。実Entraとは接続していません。',
  },
  email: {
    kind: 'email',
    label: '受信メール',
    capabilities: ['mail.inbound.ticket', 'mail.thread.reply', 'sender.authorization', 'outbox.email'],
    boundary: 'ローカル模擬メールのみ。外部SMTP/IMAPへは送受信しません。',
  },
  slack: {
    kind: 'chat',
    label: 'Slack',
    capabilities: ['chat.outbox', 'destination.authorization', 'retry', 'chat.inbound.ticket',
      'chat.article.suggestions', 'chat.thread.reply', 'chat.approval.action', 'signature.verification'],
    boundary: '署名付きのローカル模擬イベントだけを受け、通知はD1 outboxからローカル受信箱へだけ配送します。Slack APIは呼びません。',
  },
  teams: {
    kind: 'chat',
    label: 'Microsoft Teams',
    capabilities: ['chat.outbox', 'destination.authorization', 'retry', 'chat.inbound.ticket',
      'chat.article.suggestions', 'chat.thread.reply', 'chat.approval.action', 'signature.verification'],
    boundary: '署名付きのローカル模擬イベントだけを受け、通知はD1 outboxからローカル受信箱へだけ配送します。Teams APIは呼びません。',
  },
  okta: {
    kind: 'workforce',
    label: 'Okta ワークフォース',
    capabilities: ['job.provision', 'job.deactivate', 'job.group-assign', 'job.asset-sync', 'job.retry', 'job.manual-continuation'],
    boundary: 'Oktaの実ジョブは未検証。ローカルジョブの冪等実行と手動継続だけを提供します。',
  },
  entra: {
    kind: 'workforce',
    label: 'Entra ワークフォース',
    capabilities: ['job.provision', 'job.deactivate', 'job.group-assign', 'job.asset-sync', 'job.retry', 'job.manual-continuation'],
    boundary: 'Entraの実ジョブは未検証。ローカルジョブの冪等実行と手動継続だけを提供します。',
  },
  'asset-sync': {
    kind: 'device',
    label: '端末資産同期',
    capabilities: ['device.sync', 'asset.upsert', 'asset.history', 'external-id.idempotency'],
    boundary: 'MDM/端末管理の実接続は未検証。ローカル模擬レコードだけをD1資産へ反映します。',
  },
  'ai-kb': {
    kind: 'ai',
    label: 'ローカルKB検索・回答契約',
    capabilities: ['kb.authorized-retrieval', 'citation.published-version', 'user.opt-in'],
    boundary: '生成AIサービスは未接続。取得前に既存KB認可で絞った抽出要約だけを返します。',
  },
};

export const scimSources = ['scim-okta', 'scim-entra'] as const;
export const chatSources = ['slack', 'teams'] as const;
export const workforceSources = ['okta', 'entra'] as const;
export const jobKinds = [
  'user.provision', 'user.deactivate', 'group.assign', 'asset.sync', 'device.sync',
] as const;

export type ScimSource = typeof scimSources[number];
export type ChatSource = typeof chatSources[number];
export type WorkforceSource = typeof workforceSources[number];
export type JobKind = typeof jobKinds[number];

// `fail` and `simulateFailure` only make the local mock fail.
const mockFailureKeys = ['fail', 'simulateFailure'] as const;
const userJobKeys = ['localUserId', 'externalId', ...mockFailureKeys] as const;
const assetJobKeys = [
  'externalId', 'assetId', 'assetTag', 'name', 'category', 'status', 'groupId', 'serialNumber',
  'location', 'notes', 'assignedUserEmail', ...mockFailureKeys,
] as const;
export const jobPayloadKeys: Record<JobKind, readonly string[]> = {
  'user.provision': userJobKeys,
  'user.deactivate': userJobKeys,
  'group.assign': [...userJobKeys, 'groupId'],
  'asset.sync': assetJobKeys,
  'device.sync': assetJobKeys,
};

// Every read model repeats these values so the UI cannot accidentally present
// a local mock contract as a verified external connection.
export const localContract = {
  mode: 'local_mock' as const,
  external: false as const,
  realServiceVerified: false as const,
  verification: 'local_mock_contract' as const,
  note: '実外部サービスは未検証です。認証鍵の作成、外部送信、デプロイは行っていません。',
};

export function isIntegrationSource(value: string | null | undefined): value is IntegrationSource {
  return typeof value === 'string' && (integrationSources as readonly string[]).includes(value);
}

export function isScimSource(value: string | null | undefined): value is ScimSource {
  return typeof value === 'string' && (scimSources as readonly string[]).includes(value);
}

export function isChatSource(value: string | null | undefined): value is ChatSource {
  return typeof value === 'string' && (chatSources as readonly string[]).includes(value);
}

export function isWorkforceSource(value: string | null | undefined): value is WorkforceSource {
  return typeof value === 'string' && (workforceSources as readonly string[]).includes(value);
}

export function isJobKind(value: unknown): value is JobKind {
  return typeof value === 'string' && (jobKinds as readonly string[]).includes(value);
}
