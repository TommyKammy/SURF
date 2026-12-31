export type SecretDelivery = 'value' | 'digest' | 'generated';

export interface SecretSetting {
  name: string;
  delivery: SecretDelivery;
  /** 0 when SURF does not judge the content, such as a PEM key. */
  minimumLength: number;
  issuer: string;
  purpose: string;
  check: string;
  setup: string;
  envName?: string;
  envAliases?: readonly string[];
}

// One list for the documentation, startup checks and tests. Keep the table in
// docs/secrets.md in the same order and wording.
export const SECRET_SETTINGS: readonly SecretSetting[] = [
  {
    name: 'oidc.clientSecret',
    delivery: 'value',
    minimumLength: 32,
    issuer: '認証基盤（OIDCプロバイダー）',
    purpose: 'OIDCのトークン取得でクライアントを認証する',
    check: '未設定は公開クライアントとして許す。本番で設定する時は32文字以上で弱い値でないこと。開発では32文字未満も許す。',
    setup: '認証基盤で発行し、SURF_OIDC の clientSecret に入れる。公開クライアントでは省略する。',
    envName: 'SURF_OIDC',
  },
  {
    name: 'oktaProvisioning.apiToken',
    delivery: 'value',
    minimumLength: 32,
    issuer: 'Okta の管理者',
    purpose: 'Okta Management API の SSWS 認証に使う',
    check: '本番では32文字以上で弱い値でないこと。開発では16文字から可。',
    setup: 'Okta で専用トークンを発行し、SURF_OKTA_PROVISIONING の apiToken に入れる。',
    envName: 'SURF_OKTA_PROVISIONING',
  },
  {
    name: 'caseCursorSecret',
    delivery: 'generated',
    minimumLength: 32,
    issuer: 'SURF（起動時に乱数を作る）',
    purpose: '個票APIの続きカーソルに署名する',
    check: '起動時にSURFが乱数を作る。会社設定に値がある時は32文字以上で弱い値でないこと。',
    setup: '通常は設定しない。会社付きの起動で自動的に作る。',
    envName: 'SURF_COMPANY',
  },
  {
    name: 'ATTACHMENT_SIGNING_KEY',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織、または会社付き起動時にSURFが乱数を作る',
    purpose: '添付ファイルのダウンロードURLに署名する',
    check: '本番の単体Workerでは必須。値は32文字以上で弱い値でないこと。',
    setup: '会社付きの起動では自動で作る。単体Workerでは openssl rand -hex 32 などで用意する。',
    envName: 'ATTACHMENT_SIGNING_KEY',
    envAliases: ['SURF_ATTACHMENT_SIGNING_KEY'],
  },
  {
    name: 'CHAT_SIGNING_SECRET',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織、または会社付き起動時にSURFが乱数を作る',
    purpose: 'Slack・Teamsの模擬イベントの署名と検証に使う',
    check: '空と未設定は許す。設定時は32文字以上で弱い値でないこと。',
    setup: '会社付きの起動では自動で作る。定める場合は openssl rand -hex 32 などを使う。',
    envName: 'CHAT_SIGNING_SECRET',
    envAliases: ['SURF_CHAT_SIGNING_SECRET'],
  },
  {
    name: 'OPENAI_API_KEY',
    delivery: 'value',
    minimumLength: 32,
    issuer: 'OpenAI',
    purpose: '外部AI（OpenAI）への接続に使う',
    check: '空と未設定は許す。設定時は32文字以上で弱い値でないこと。',
    setup: 'OpenAIで発行する。32文字より短い値しか発行されない場合は使えない。',
    envName: 'OPENAI_API_KEY',
  },
  {
    name: 'OPENCODE_GO_API_KEY',
    delivery: 'value',
    minimumLength: 32,
    issuer: 'OpenCode Go',
    purpose: '外部AI（OpenCode Go）への接続に使う',
    check: '空と未設定は許す。設定時は32文字以上で弱い値でないこと。',
    setup: 'OpenCode Goで発行する。32文字より短い値しか発行されない場合は使えない。',
    envName: 'OPENCODE_GO_API_KEY',
  },
  {
    name: 'scim.keys[]',
    delivery: 'digest',
    minimumLength: 32,
    issuer: '導入組織（IdPの管理者）',
    purpose: 'SCIM 2.0の受信リクエストを認証する',
    check: 'ハッシュが分かりやすい見本値と一致しないこと。元の値の長さは起動時に分からない。本番の認証では32文字未満または弱い値の鍵を拒否する。開発では16文字以上を受け付ける。',
    setup: 'openssl rand -hex 32 でトークンを作り、SHA-256(会社ID + ":" + トークン) を digest に入れる。トークンはIdPに設定する。',
    envName: 'SURF_SCIM',
  },
  {
    name: 'scheduler.keys[]',
    delivery: 'digest',
    minimumLength: 32,
    issuer: '導入組織（local/scheduler-key.mjs で発行）',
    purpose: '定時処理の入口を認証する',
    check: 'ハッシュが分かりやすい見本値と一致しないこと。鍵ファイルの値も本番では32文字以上で弱い値でないこと。',
    setup: 'node local/scheduler-key.mjs で発行し、digest を SURF_SCHEDULER の keys に入れる。鍵ファイルは0600で置く。',
    envName: 'SURF_SCHEDULER',
  },
  {
    name: 'monitor.keys[]',
    delivery: 'digest',
    minimumLength: 32,
    issuer: '導入組織（local/monitor-key.mjs で発行）',
    purpose: '監視状態の照会を認証する',
    check: 'ハッシュが分かりやすい見本値と一致しないこと。鍵ファイルの値も本番では32文字以上で弱い値でないこと。',
    setup: 'node local/monitor-key.mjs で発行し、digest を SURF_MONITOR の keys に入れる。鍵ファイルは0600で置く。',
    envName: 'SURF_MONITOR',
  },
  {
    name: 'clients[].keys[]',
    delivery: 'digest',
    minimumLength: 32,
    issuer: '導入組織（local/company-client.mjs で発行）',
    purpose: '集計APIを認証する',
    check: 'ハッシュが分かりやすい見本値と一致しないこと。元の値の長さは起動時に分からない。',
    setup: 'node local/company-client.mjs で発行し、digest を SURF_REPORT_CLIENTS または SURF_REPORT_CLIENT に入れる。',
    envName: 'SURF_REPORT_CLIENTS',
  },
  {
    name: 'caseClients[].keys[]',
    delivery: 'digest',
    minimumLength: 32,
    issuer: '導入組織（local/case-client.mjs で発行）',
    purpose: '個票APIと下書きAPIを認証する',
    check: 'ハッシュが分かりやすい見本値と一致しないこと。元の値の長さは起動時に分からない。',
    setup: 'node local/case-client.mjs で発行し、digest を SURF_CASE_CLIENTS に入れる。',
    envName: 'SURF_CASE_CLIENTS',
  },
  {
    name: 'SURF_SCHEDULER_KEY_FILE',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織（local/scheduler-key.mjs で発行）',
    purpose: '定時処理の鍵ファイルから読み込むトークン',
    check: '本番では32文字以上で弱い値でないこと。',
    setup: 'local/scheduler-key.mjs が書いた0600のファイルを指定する。',
    envName: 'SURF_SCHEDULER_KEY_FILE',
  },
  {
    name: 'SURF_MONITOR_KEY_FILE',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織（local/monitor-key.mjs で発行）',
    purpose: '監視の鍵ファイルから読み込むトークン',
    check: '本番では32文字以上で弱い値でないこと。',
    setup: 'local/monitor-key.mjs が書いた0600のファイルを指定する。',
    envName: 'SURF_MONITOR_KEY_FILE',
  },
  {
    name: 'SURF_VAULT_KEY',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織',
    purpose: '監査退避とバックアップの暗号化・復号に使う',
    check: '本番で新しい控えを作る時は、32文字以上で弱い値でないこと。前に作った控えの復元と確認は止めない。',
    setup: 'openssl rand -hex 32 で作り、安全な経路で環境変数に渡す。リポジトリに置かない。',
    envName: 'SURF_VAULT_KEY',
  },
  {
    name: 'SURF_RECEIPT_KEY',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織',
    purpose: '監査退避の受領記録のHMACに使う',
    check: '本番で新しい控えを作る時は、32文字以上で弱い値でないこと。前に作った控えの復元と確認は止めない。SURF_VAULT_KEY とは別の値にすること。',
    setup: 'openssl rand -hex 32 で作り、安全な経路で環境変数に渡す。リポジトリに置かない。',
    envName: 'SURF_RECEIPT_KEY',
  },
  {
    name: 'report.key',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織（local/company-client.mjs で発行）',
    purpose: '状態集計の送信ツールが集計APIを呼ぶときに使う',
    check: '本番では32文字以上で弱い値でないこと。',
    setup: '送信用ディレクトリの report.key に、発行したトークンを0600で置く。',
  },
  {
    name: 'tls.key',
    delivery: 'value',
    minimumLength: 0,
    issuer: '導入組織（証明書の発行時に作る）',
    purpose: '状態集計の送受信で相互TLSに使う',
    check: 'SURFでは中身を判定しない。鍵の形式はTLSの接続時に確かめる。',
    setup: '専用の秘密鍵を0600で置く。対応する cert.pem と ca.pem も同じディレクトリに置く。',
  },
  {
    name: 'caseMcp.clientKey',
    delivery: 'value',
    minimumLength: 32,
    issuer: '導入組織（local/case-client.mjs で発行）',
    purpose: 'MCPの個票照会でクライアントを認証する',
    check: '本番では32文字以上で弱い値でないこと。',
    setup: 'local/case-client.mjs が書いた鍵ファイルを0600で指定する。',
  },
  {
    name: 'caseMcp.viewerToken',
    delivery: 'value',
    minimumLength: 32,
    issuer: 'SURF（本人確認の発行API）',
    purpose: 'MCPの個票照会で閲覧する本人を確認する',
    check: '本番では32文字以上で弱い値でないこと。',
    setup: '画面の本人確認から発行された確認ファイルを0600で指定する。',
  },
];

const SETTINGS_BY_NAME = new Map(SECRET_SETTINGS.map((setting) => [setting.name, setting]));

export function secretLabel(name: string): string {
  const setting = SETTINGS_BY_NAME.get(name);
  if (!setting?.envName || setting.envName === setting.name) return name;
  return `${setting.name}（${setting.envName}）`;
}

export function weakSecretMessage(names: readonly string[]): string {
  return `本番環境では使えない弱い秘密があります（${names.map(secretLabel).join('、')}）。docs/secrets.md を確認してください。`;
}

export class WeakSecretError extends Error {
  readonly names: readonly string[];
  constructor(names: readonly string[]) {
    super(weakSecretMessage(names));
    this.name = 'WeakSecretError';
    this.names = [...names];
  }
  get settingNames(): readonly string[] {
    return this.names;
  }
}

// Fixed values used in the repository's tests and samples are never acceptable
// production secrets, even when they are long enough and varied enough to pass
// the general shape checks.
const KNOWN_FIXED_WEAK_VALUES = new Set<string>([
  's'.repeat(32),
  'e'.repeat(32),
  'x'.repeat(32),
  'z'.repeat(32),
  'tok-' + 'a'.repeat(32),
  'A'.repeat(16),
  'B'.repeat(256),
  'a'.repeat(15),
  'a'.repeat(257),
  'valid-token-value-123456',
  'valid-scim-token-123456',
  'test-only-provider-key',
  'delegated',
]);

const PREFIXES = ['surf_job_v1_', 'surf_mon_v1_', 'surf_ext_v1_', 'surf_view_v1_'] as const;
const HEX_CHARS = '0123456789abcdef';
const PHRASES = [
  'changeme',
  'replacewith',
  'yoursecret',
  'yourtoken',
  'yourkey',
  'placeholder',
  'example',
  'sample',
] as const;
const WORD_BOUNDARY = /(?:^|[-_.\s])(?:test|local|demo|dummy|password|secret)(?:$|[-_.\s])/i;
// Only a value that is a placeholder as a whole. Issued values may contain
// these symbols.
const ANGLE_BRACKET = /^<[^<>]+>$/;
const SEPARATORS = /[-_.\s]/g;

export function weakSecret(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  // Count characters, not UTF-16 units: one emoji would otherwise count as two.
  if ([...trimmed].length < 32) return true;
  let core = trimmed;
  for (const prefix of PREFIXES) {
    if (core.startsWith(prefix)) {
      core = core.slice(prefix.length);
      break;
    }
  }
  if (KNOWN_FIXED_WEAK_VALUES.has(trimmed) || KNOWN_FIXED_WEAK_VALUES.has(core)) return true;
  if (new Set(core).size < 8) return true;
  if (isRepeated(core)) return true;
  if (ANGLE_BRACKET.test(core)) return true;
  const compact = core.toLowerCase().replace(SEPARATORS, '');
  if (PHRASES.some((phrase) => compact.includes(phrase))) return true;
  if (WORD_BOUNDARY.test(core)) return true;
  return false;
}

function isRepeated(value: string): boolean {
  const text = [...value];
  const maxPeriod = Math.min(16, Math.floor(text.length / 2));
  for (let period = 1; period <= maxPeriod; period += 1) {
    let repeated = true;
    for (let index = period; index < text.length; index += 1) {
      if (text[index] !== text[index - period]) {
        repeated = false;
        break;
      }
    }
    if (repeated) return true;
  }
  return false;
}

export interface SecretBindings {
  SURF_ENVIRONMENT?: string;
  SURF_COMPANY?: string | Record<string, unknown>;
  ATTACHMENT_SIGNING_KEY?: string;
  CHAT_SIGNING_SECRET?: string;
  OPENAI_API_KEY?: string;
  OPENCODE_GO_API_KEY?: string;
}

export interface WeakSecretOptions {
  companyOnly?: boolean;
}

type DigestKind = 'scim' | 'scheduler' | 'monitor' | 'report' | 'case';

const encoder = new TextEncoder();
const HEX64 = /^[a-f0-9]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function digestHex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

const SCIM_COMMON_WEAK_VALUES = [
  'change-me',
  'change_me',
  'changeme',
  'replace-with-a-local-test-token',
  'replace-with-a-local-test-secret',
  'replace-with-a-local-test-key',
  'replace-with-a-token',
  'replace-with-a-secret',
  'your-secret',
  'your-token',
  'your-key',
  'your_secret',
  'your_token',
  'your_key',
  'placeholder',
  'trial-placeholder',
  'placeholder-token',
  'placeholder-secret',
  'example',
  'example-token',
  'example-secret',
  'example-key',
  'sample',
  'sample-token',
  'sample-secret',
  'sample-key',
  'dummy',
  'dummy-token',
  'dummy-secret',
  'dummy-key',
  'test',
  'test-token',
  'test-secret',
  'test-key',
  'local',
  'local-test-token',
  'local-test-secret',
  'local-test-key',
  'demo',
  'demo-token',
  'demo-secret',
  'demo-key',
  'password',
  'secret',
  'token',
  'key',
  'secret-token',
  'my-token',
  'my-secret',
  'api-token',
  'api-key',
  'scim',
  'scim-token',
  'scim-secret',
  'scim-key',
  'scim_token',
  'scim_secret',
  'okta-token',
  'okta-scim-token',
  'surf-token',
  'surf-scim-token',
  'test-token-123456',
  'test-secret-123456',
  'scim-token-123456',
  'replace-me',
  'replace_me',
  'not-a-secret',
  'not-a-token',
  'not-a-real-secret',
  'not-a-real-token',
  'scim-test-token',
  'scim-test-key',
  'scim-example-token',
  'scim-sample-token',
  'test-secret-token',
  'test-sample-token',
  'example-secret-token',
  'sample-secret-token',
  'demo-secret-token',
  'my-secret-token',
  'change-me-123',
  'changeme123',
  'secret123',
  'password123',
  'token123',
  'sample123',
  'test123',
  '<token>',
  '<secret>',
  '<your-token>',
  '<your-secret>',
  '<key>',
] as const;

const digestCandidates = new Map<DigestKind, readonly string[]>();

function digestCandidateValues(kind: DigestKind): readonly string[] {
  const cached = digestCandidates.get(kind);
  if (cached) return cached;
  const prefix = kind === 'scheduler' ? 'surf_job_v1_'
    : kind === 'monitor' ? 'surf_mon_v1_'
      : kind === 'case' ? 'surf_ext_v1_' : '';
  const values = new Set<string>();
  const hexAlphabet = HEX_CHARS + HEX_CHARS.toUpperCase();
  for (const char of hexAlphabet) {
    for (const length of [16, 32, 48, 64]) {
      const repeated = char.repeat(length);
      values.add(repeated);
      if (prefix) values.add(prefix + repeated);
    }
  }
  const block = '0123456789abcdef';
  for (let count = 1; count <= 4; count += 1) {
    const repeated = block.repeat(count);
    values.add(repeated);
    if (prefix) values.add(prefix + repeated);
  }
  if (prefix) {
    values.add(prefix);
  }
  for (const value of KNOWN_FIXED_WEAK_VALUES) values.add(value);
  if (kind === 'scim') {
    for (const value of SCIM_COMMON_WEAK_VALUES) {
      values.add(value);
      values.add(value.toLowerCase());
      values.add(value.toUpperCase());
    }
  }
  const result = [...values];
  digestCandidates.set(kind, result);
  return result;
}

const weakDigestSets = new Map<string, Promise<Set<string>>>();

function weakDigestsFor(companyId: string, kind: DigestKind): Promise<Set<string>> {
  const key = `${kind}\0${companyId}`;
  let pending = weakDigestSets.get(key);
  if (!pending) {
    if (weakDigestSets.size >= 64) weakDigestSets.clear();
    const candidates = digestCandidateValues(kind);
    pending = Promise.all(
      candidates.map(async (value) => digestHex(companyId + ':' + value)),
    ).then((list) => new Set(list));
    weakDigestSets.set(key, pending);
  }
  return pending;
}

async function weakKeySet(
  keys: unknown,
  companyId: string,
  kind: DigestKind,
): Promise<boolean> {
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 2) return true;
  const weakDigests = await weakDigestsFor(companyId, kind);
  for (const entry of keys) {
    if (!isRecord(entry)) return true;
    const digest = entry.digest;
    if (typeof digest !== 'string' || !HEX64.test(digest)) return true;
    if (weakDigests.has(digest)) return true;
  }
  return false;
}

export async function weakSecrets(
  env: SecretBindings,
  options: WeakSecretOptions = {},
): Promise<string[]> {
  if (env.SURF_ENVIRONMENT === 'development') return [];
  const found = new Set<string>();

  let company: Record<string, unknown> | undefined;
  const companyInput = env.SURF_COMPANY;
  if (companyInput !== undefined && companyInput !== '') {
    let parsed: unknown = companyInput;
    if (typeof companyInput === 'string') {
      try {
        parsed = JSON.parse(companyInput);
      } catch {
        found.add('SURF_COMPANY');
        parsed = undefined;
      }
    }
    if (parsed !== undefined) {
      if (!isRecord(parsed)) found.add('SURF_COMPANY');
      else company = parsed;
    }
  }

  if (company) {
    const oidc = company.oidc;
    if (oidc !== undefined) {
      if (!isRecord(oidc)) {
        found.add('oidc.clientSecret');
      } else if (Object.hasOwn(oidc, 'clientSecret') && oidc.clientSecret !== undefined) {
        if (typeof oidc.clientSecret !== 'string' || weakSecret(oidc.clientSecret)) {
          found.add('oidc.clientSecret');
        }
      }
    }

    const okta = company.oktaProvisioning;
    if (okta !== undefined) {
      if (!isRecord(okta) || typeof okta.apiToken !== 'string' || weakSecret(okta.apiToken)) {
        found.add('oktaProvisioning.apiToken');
      }
    }

    if (Object.hasOwn(company, 'caseCursorSecret')) {
      const value = company.caseCursorSecret;
      if (typeof value !== 'string' || weakSecret(value)) found.add('caseCursorSecret');
    }

    const companyId = typeof company.id === 'string' ? company.id : '';

    if (company.scim !== undefined) {
      const scim = company.scim;
      if (!isRecord(scim) || await weakKeySet(scim.keys, companyId, 'scim')) {
        found.add('scim.keys[]');
      }
    }

    if (company.scheduler !== undefined) {
      const scheduler = company.scheduler;
      if (!isRecord(scheduler) || await weakKeySet(scheduler.keys, companyId, 'scheduler')) {
        found.add('scheduler.keys[]');
      }
    }

    if (company.monitor !== undefined) {
      const monitor = company.monitor;
      if (!isRecord(monitor) || await weakKeySet(monitor.keys, companyId, 'monitor')) {
        found.add('monitor.keys[]');
      }
    }

    if (company.clients !== undefined) {
      if (!Array.isArray(company.clients)) {
        found.add('clients[].keys[]');
      } else {
        for (const client of company.clients) {
          if (!isRecord(client) || await weakKeySet(client.keys, companyId, 'report')) {
            found.add('clients[].keys[]');
            break;
          }
        }
      }
    }

    if (company.caseClients !== undefined) {
      if (!Array.isArray(company.caseClients)) {
        found.add('caseClients[].keys[]');
      } else {
        for (const client of company.caseClients) {
          if (!isRecord(client) || await weakKeySet(client.keys, companyId, 'case')) {
            found.add('caseClients[].keys[]');
            break;
          }
        }
      }
    }
  }

  if (!options.companyOnly) {
    const required = env.ATTACHMENT_SIGNING_KEY;
    if (typeof required !== 'string' || weakSecret(required)) {
      found.add('ATTACHMENT_SIGNING_KEY');
    }
    const optionalBindings: readonly [string, unknown][] = [
      ['CHAT_SIGNING_SECRET', env.CHAT_SIGNING_SECRET],
      ['OPENAI_API_KEY', env.OPENAI_API_KEY],
      ['OPENCODE_GO_API_KEY', env.OPENCODE_GO_API_KEY],
    ];
    for (const [name, value] of optionalBindings) {
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string' || weakSecret(value)) found.add(name);
    }
  }

  return [...found];
}
