# 会社別 OIDC SSO（RFP 4.8-03 / 4.8-02）

会社別環境（`mode: 'locked'` / `'demo'`）に、外部 npm 依存なしで動く OIDC Authorization Code + PKCE（S256）の認証基盤を追加する。実装は Workers 標準の Web Crypto API（`crypto.subtle`）だけで RS256 の ID トークン署名を検証する。`company.oidc` が未設定の環境では従来の会社別 demo / locked 動作を一切変えない。

## 起動設定

`SURF_COMPANY_ID` と `SURF_OIDC`（JSON 文字列）を両方指定する。`SURF_OIDC` は起動時に `companyOptions()` で検証され、不正ならプロセスが起動しない。`SURF_OIDC` だけを指定して `SURF_COMPANY_ID` がない場合も設定エラーになる。`SURF_OIDC` はログ・API 応答・D1 の監査記録に出力しない。

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
npm run build &&
SURF_COMPANY_ID=alpha \
SURF_COMPANY_MODE=locked \
SURF_PORT=8811 \
SURF_OIDC='{
  "provider":"okta",
  "issuer":"https://dev-000000.okta.com/oauth2/default",
  "clientId":"0oa0000000000000000",
  "clientSecret":"replace-with-a-local-test-secret",
  "scopes":["openid","profile","email"],
  "requireMfa":true,
  "requireVerifiedEmail":true,
  "clockSkewSeconds":60
}' \
SURF_ENVIRONMENT=development node local/start.mjs
```

実テナントのシークレットや利用者情報はコマンドライン・リポジトリ・チャットに残さない。検証には `mock-idp` の合成テナントだけを使う。秘密の最低の長さと本番で止まる条件は[秘密の扱い](../docs/secrets.md)を参照。

### `SURF_OIDC` の項目

|項目|必須|既定|検証内容|
|---|---|---|---|
|`provider`|はい|—|`okta` / `entra` / `oidc`|
|`issuer`|はい|—|Discovery の `issuer` と ID トークンの `iss` に完全一致させる。`https://...`、またはテスト用の `http://127.0.0.1:<port>/...` / `http://localhost:<port>/...` のみ。ユーザー情報・クエリ・フラグメントは不可。|
|`clientId`|はい|—|非空文字列、最大 200 文字|
|`clientSecret`|任意|なし|Confidential client 用。Public client（公開クライアント）では省略できる。設定時は最大 1000 文字、制御文字不可。本番では32文字以上かつ弱い値でないこと（`SURF_ENVIRONMENT=development` のときだけ32文字未満も許す）。応答・ログ・監査には出さない。|
|`subjectClaim`|任意|`entra` は `oid_tid`、その他は `sub`|`sub` は `sub`、`oid_tid` は `oid` と `tid` から `tid:oid` を作る。|
|`tenantId`|任意|なし|指定時は ID トークンの `tid === tenantId` を必須にする（Entra ID 用）。|
|`scopes`|任意|`["openid","profile","email"]`|文字列配列、最大 20 件、`openid` 必須、重複不可|
|`requireMfa`|任意|`true`|`amr` 配列に `mfa` が含まれることを必須にする。|
|`requireVerifiedEmail`|任意|`false`|`email` が `@` を含む文字列かつ `email_verified === true` を必須にする。アカウント作成・メールによる自動リンクは行わない。|
|`clockSkewSeconds`|任意|`60`|整数 `0..300`。`exp` / `nbf` / `iat` の許容時計ずれ。|
|`disableLocalLogin`|任意|`false`（`locked` では常に `true` を強制）|`true` のとき `/api/v1/local/login` と `/api/v1/local/accounts` を 404 にする。|

`disableLocalLogin` は `mode: 'locked'` では常に `true` に正規化される。`mode: 'demo'` でも明示的に `true` を指定できる。

## 会社ゲートとローカルログイン

- `company.oidc` がある場合、`mode: 'locked'` でも `/api/v1/auth/sso/*`、`/company/<id>`、認証済みの業務 API と画面を許可する。
- `mode: 'locked'` または `oidc.disableLocalLogin === true` のとき、`/api/v1/local/login` と `/api/v1/local/accounts` は常に 404。`/api/v1/integrations/*` は従来どおり `companyGate` で 404 に遮断する。
- `company.oidc` 未設定の `locked` は従来どおりインタラクティブ経路をすべて 404 にする。
- `locked` + OIDC でも起動時の `managerAlternates` 再評価と `catalogOwners` 再評価を適用し、候補から外れた手動指名の代替上長は申請を `routing` に、旧オーナーの承認待ちは `returned` に戻す。`locked` かつ OIDC 未設定では従来どおり実行しない。
- `locked` + OIDC + `intake: true` でも `security` / `app-lg` / `app-cs` の担当グループと返信ポリシーを有効にする。模擬担当ユーザー（`security-agent` / `lg-agent` / `cs-agent` / `desk-peer`）は従来どおり `demo` + `intake` のみで投入する。
- 画面は未認証時に `/api/v1/local/accounts` が 404 の場合だけ `/api/v1/auth/sso/status` を確認し、`enabled: true` ならログインカードに「SSO でサインイン」リンク（`/api/v1/auth/sso/start`）を表示する。通常のローカルデモアカウント切替には影響しない。
- `company.oidc` がある場合、`GET /api/v1/me` の `user.auth_method` は `oidc` または `local` になる（OIDC セッション追跡テーブルに現在のセッショントークンがあるかで判定）。画面のサインアウトは `auth_method === 'oidc'` なら `POST /api/v1/auth/sso/logout`、それ以外は `POST /api/v1/local/logout` を使う。`company.oidc` 未設定時の `me` 応答は変更しない。
- 別タブで OIDC SSO が完了したときは、callback 応答で短命な `HttpOnly` Cookie `surf_sso_sync_<companyId>=1`（`Path=/; HttpOnly; SameSite=Strict; Max-Age=60; Secure`。開発環境では `Secure` を外す）を設定する。`GET /api/v1/me` は、会社に `oidc` があり現在のセッションが OIDC（`auth_method === 'oidc'`）で、要求に `surf_sso_sync_<companyId>=1` が名前と値の完全一致である時だけ、応答の先頭に `session_changed: true` を加え、同じ応答の `Set-Cookie` でこの Cookie を消去する。それ以外の `me` 応答は変えない。画面の `loadSession()` は `session_changed` が真なら `BroadcastChannel` で `session-changed` を1回通知し、その応答をそのまま使う（`me` の再取得は不要）。ほかのタブは通知を受けて `me` を取り直す。ログアウト応答でもこの Cookie を消去する（秘密情報・PII は含めない）。

## HTTP エンドポイント

### `GET /api/v1/auth/sso/status`

未認証で呼べる。`company.oidc` 未設定なら 404。公開情報だけを `Cache-Control: no-store` で返す。

```json
{
  "enabled": true,
  "provider": "okta",
  "localLoginDisabled": true,
  "startUrl": "/api/v1/auth/sso/start"
}
```

### `GET /api/v1/auth/sso/start`

- `returnTo` は省略時 `#home`。指定時は `/^#[A-Za-z0-9/_?=&%-]{1,200}$/` に一致する同一オリジンのハッシュだけを許可し、外部 URL・プロトコル相対 URL・空文字・重複指定は 400（`INVALID_RETURN_TO`）で拒否する。
- Discovery を `${issuer.replace(/\/$/, '')}/.well-known/openid-configuration` から取得する（タイムアウト 5 秒、`redirect: 'error'`、応答サイズ上限 64 KB、プロセス内キャッシュ）。`discovery.issuer === oidc.issuer`、および `authorization_endpoint`・`token_endpoint`・`jwks_uri` が `issuer` と同一オリジンの妥当な URL であることを検証する。`end_session_endpoint` も同一オリジンの場合だけ採用する。不正・通信不能は 503。
- ランダムな `state`・`nonce`・PKCE `code_verifier`（S256）・Cookie バインディング値を作り、`surf_oidc_states` に `SHA-256(state)`、`SHA-256(binding)`、nonce、verifier、redirect_uri、returnTo、有効期限 300 秒を保存する。期限切れ行は削除する。
- `Set-Cookie: surf_oidc_tx_<companyId>=<binding>; Path=/api/v1/auth/sso; HttpOnly; SameSite=Lax; Max-Age=300; Secure`（開発環境では `Secure` を外す）と 302 で `authorization_endpoint` にリダイレクトする。`redirect_uri` は `${url.origin}/api/v1/auth/sso/callback` 固定。パラメータは `response_type=code`、`client_id`、`redirect_uri`、`scope`、`state`、`nonce`、`code_challenge`、`code_challenge_method=S256`。

### `GET /api/v1/auth/sso/callback`

- `surf_oidc_tx_<companyId>` Cookie を常に `Max-Age=0` で消去する。
- `error` クエリがあれば `OIDC_IDP_ERROR` を監査記録し 401 JSON を返す。
- `code`、`state`、Cookie バインディングを検証し、`surf_oidc_states` を `WHERE state_hash=? AND binding_hash=? AND consumed_at IS NULL AND expires_at > unixepoch()` の原子的な `UPDATE ... RETURNING` で 1 回だけ消費する。不一致・期限切れ・再利用・Cookie 欠落/改ざんは 401（`OIDC_STATE_INVALID`）。
- `token_endpoint` に `application/x-www-form-urlencoded` で `grant_type=authorization_code`、`code`、`redirect_uri`、`client_id`、`code_verifier` を POST する。`clientSecret` があれば `Authorization: Basic ...` を付ける。タイムアウト 5 秒、`redirect: 'error'`、サイズ上限 64 KB。5xx・通信障害は 503（`OIDC_UPSTREAM_UNAVAILABLE`）、4xx・トークンエラーは 401（`OIDC_TOKEN_ERROR`）。
- ID トークンを厳格に検証する（下表）。
- 検証後の利用者は `users` の `(issuer, subject)` だけで照合する。未登録は 403（`OIDC_SUBJECT_UNMAPPED`）、`active !== 1` は 401（`OIDC_SUBJECT_INACTIVE`）。メールアドレスによる自動リンク・自動作成はしない。
- 成功時は既存の会社別セッション Cookie を無効化し、新しい `local_sessions` トークン（8 時間）を発行する。同じバッチで `surf_oidc_sessions` の旧トークンを削除し、新しいトークンを `local_sessions` と同時に記録する。`access_events` に `action='oidc.login'`、`reason_code='OK'` を記録し、`surf_session_<companyId>`（`Path=/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure`）、消去する tx Cookie、`surf_sso_sync_<companyId>=1`（`Path=/; HttpOnly; SameSite=Strict; Max-Age=60; Secure`）を設定し、303 で `Location: /<returnTo>` にリダイレクトする。

### `POST /api/v1/auth/sso/logout`

認証済み・同一オリジン（`Origin` がリクエストのオリジンと一致）必須。`company.oidc` 未設定なら 404。現在の `local_sessions` と `surf_oidc_sessions` を削除してセッション Cookie と `surf_sso_sync_<companyId>` を `Max-Age=0` で消去し、`{ "ok": true, "endSessionUrl": <discovery.end_session_endpoint または null> }` を返す。Cookie の3つの指定と開発環境だけの違いは [Cookie の決まり](../docs/cookies.md) を参照。

## 利用者のログインの紐付け

会社に OIDC の設定があると、管理者は画面の「ユーザー管理」から利用者を IdP の固有IDに紐付けられる。新規登録フォームの「IdPの固有ID（任意）」、または利用者詳細の「ログインの紐付け」の「紐付けを設定」「紐付けを変更」を使う。登録後に設定することもできる。

### 固有IDの調べ方

- `subjectClaim` が `sub` の会社（Okta など）は、IdP の管理画面でその利用者の `sub` を確認して入力する。`sub` はアプリごとに異なる値になることがある。
- `subjectClaim` が `oid_tid` の会社（Entra ID）は、IdP の管理画面でその利用者の `oid` を確認して入力する。`tenantId` は会社の設定から補う。画面と API には `oid` だけを入れ、`tenantId:` は付けない。大文字小文字は区別せず、小文字にそろえて保存する。
- `sub` は大文字小文字と途中の空白をそのまま区別する。前後の空白だけを除く。空、制御文字、255文字を超える値は断る。`oid_tid` は GUID の形（8-4-4-4-12 の16進）だけを受け付ける。

### 断られる条件

- 管理者以外、自分自身、`surf-assist` の利用者は変更できない。
- 会社に SCIM の設定があり、その利用者が SCIM で管理されている場合は変更できない（409）。IdP 側で変更してから SCIM で同期する。
- ほかの利用者と同じ発行元と固有IDは設定できない（409）。画面の文には相手の氏名を出さない。
- すでに紐付けがある利用者の変更には理由（1〜500文字）が必要。未設定からの設定では理由は任意。
- 今と同じ値への変更は断る。版が古い場合は競合として断る。
- 会社に OIDC の設定がない場合は紐付けを指定できない。

### 変更後の動き

- 紐付けを設定・変更すると、その利用者のログインはすべて終了する。前のセッションは 401 になり、前の固有IDではログインできない。新しい固有IDでログインできる。
- 登録後は、本人がその IdP でログインできることを確認する。間違った固有IDを設定すると本人はログインできない。
- 別人の固有IDを入力しても、それが別人のものかどうかは検出できない。IdP の管理画面で対象者の値を確認して入力する。
- 利用者を使わせない場合は、その利用者を無効にする。紐付けを解除する操作はない。別の固有IDに変更することはできる。
- 画面から登録した利用者を後から SCIM の管理には移せない。同じメールアドレスの SCIM 利用者を作ろうとすると重複になる。SCIM を使う会社は、先に SCIM で同期してから画面で役割を変えるなどする。
- `demo` で開発用のログインを使っている利用者は、紐付けを設定すると開発用のログインの一覧から外れる。開発用のログインは `urn:surf:local` の利用者だけを表示するため。

## ID トークン検証

|検査|拒否コード|
|---|---|
|ヘッダーの `alg === 'RS256'`（`none` 等は即拒否）、`kid` は非空文字列|`OIDC_ALG_INVALID` / `OIDC_KEY_UNKNOWN`|
|JWKS から `kid` の RSA 公開鍵を取得。未知 `kid` はキャッシュを破棄して 1 回だけ JWKS を再取得（鍵ローテーション対応）。それでもなければ拒否|`OIDC_KEY_UNKNOWN`|
|Web Crypto `RSASSA-PKCS1-v1_5` + `SHA-256` で署名検証|`OIDC_SIGNATURE_INVALID`|
|`iss === oidc.issuer`|`OIDC_ISSUER_MISMATCH`|
|`aud` が文字列なら `clientId` と一致。配列なら `clientId` を含み、要素数 > 1 なら `azp === clientId`|`OIDC_AUDIENCE_MISMATCH`|
|`exp` は有限数値、`now <= exp + clockSkewSeconds`|`OIDC_TOKEN_EXPIRED`|
|`nbf` がある場合、有限数値かつ `nbf - clockSkewSeconds <= now`|`OIDC_TOKEN_NOT_YET_VALID`|
|`iat` がある場合、有限数値かつ `iat - clockSkewSeconds <= now`|`OIDC_TOKEN_NOT_YET_VALID`|
|`nonce` がトランザクションの値と一致|`OIDC_NONCE_MISMATCH`|
|`access_token` と `claims.at_hash` の両方がある場合、`base64url(SHA-256(access_token)[0..16]) === at_hash`|`OIDC_AT_HASH_MISMATCH`|
|`requireMfa` が `true` なら `amr` 配列に `mfa` を含む|`OIDC_MFA_REQUIRED`|
|`requireVerifiedEmail` が `true` なら `email` が `@` を含む文字列かつ `email_verified === true`|`OIDC_EMAIL_UNVERIFIED`|
|`tenantId` 指定時は `tid === tenantId`|`OIDC_TENANT_MISMATCH`|
|`subjectClaim: 'oid_tid'` は `oid`・`tid` が非空文字列で subject は `${tid}:${oid}`。`'sub'` は `sub` が非空文字列|`OIDC_SUBJECT_INVALID`|

Discovery・JWKS の取得失敗や不正な形式は 503（`OIDC_UPSTREAM_UNAVAILABLE` / `OIDC_DISCOVERY_INVALID` / `OIDC_JWKS_INVALID`）。

## D1 スキーマ

会社別起動時に `local/oidc-sso.sql` を `local-oidc-sso-v1` として一度だけ適用する。既存の `users(issuer, subject)` UNIQUE 制約、`local_sessions(token, user_id, expires_at)`、`surf_end_session` トリガー（`active` / `role` 変更時の即時セッション削除）を利用する。起動時は `local_sessions` と `surf_oidc_sessions` を両方消去する。

```sql
CREATE TABLE surf_oidc_states (
  state_hash TEXT PRIMARY KEY NOT NULL,
  binding_hash TEXT NOT NULL,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  return_to TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX surf_oidc_states_expiry ON surf_oidc_states(expires_at);
CREATE TABLE surf_oidc_sessions (
  token TEXT PRIMARY KEY NOT NULL
);
CREATE TRIGGER IF NOT EXISTS surf_clean_oidc_session AFTER DELETE ON local_sessions
BEGIN DELETE FROM surf_oidc_sessions WHERE token=OLD.token; END;
```

## セキュリティ境界

- Discovery / JWKS / Token の応答は 64 KB 上限で読み込み、5 秒で打ち切る。リダイレクト追従を拒否する。ローカル Miniflare では `fetch_redirect_error` 互換フラグを有効にしている。実 Workers に展開する場合も同等のリダイレクト不追従設定が必要。
- 認可リクエストは PKCE S256 必須。`state` と HttpOnly のバインディング Cookie を両方照合し、DB の原子的な単回 UPDATE でリプレイを拒否する（Login CSRF / コードリプレイ対策）。
- `authorization_endpoint`・`token_endpoint`・`jwks_uri` は Discovery の `issuer` と完全一致した応答から取得し、同一オリジンの URL だけを許可する。
- `clientSecret` は会社バインディング内だけに保持し、API 応答・ログ・D1 監査に出力しない。トークンや ID トークンも保存・監査しない。
- 利用者照合は `(issuer, subject)` の不変 ID のみ。`email` / `email_verified` はポリシー検証にだけ使い、既存利用者への自動リンクや新規作成を行わない。退職・権限変更は既存の `surf_end_session` トリガーでセッションを即時削除する。
- `locked` では会社の画面・業務 API は OIDC セッションがある場合だけ利用でき、ローカルデモログインとアカウント一覧は 404 のまま。`/api/v1/integrations/*` も 404 のまま。
- ブラウザと Worker はループバック（`localhost` / `127.0.0.1`）の同一オリジン前提。本番のホスト分離・TLS 終端は別途設計する。Cookie は `docs/cookies.md` のとおり、すべてに `Secure`・`HttpOnly`・`SameSite` を付け、`SURF_ENVIRONMENT` がちょうど `development` の時だけ `Secure` を外す。

## 検証

### ローカル単体・結合（Docker 不要）

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
npm run build &&
node test/run-suite.mjs --files test/oidc-sso.test.mjs --concurrency=1 --forbid-skip
```

`test/oidc-sso.test.mjs` はローカル Node HTTP の OIDC スタブ（RSA 鍵ペア、Discovery、JWKS、Authorize、Token）で次を検証する。

- `companyOptions` の OIDC バリデーションと既定値
- `locked` の Okta 型（`sub`）と Entra 型（`oid_tid` + `tenantId`）の SSO ログイン、業務 API 利用、`local/login`・`local/accounts`・`integrations` の 404
- `returnTo` オープンリダイレクト拒否、state / binding Cookie / code リプレイ拒否
- 鍵ローテーション（未知 `kid` での JWKS 再取得 1 回）と未登録 `kid` 拒否
- `requireMfa`、`requireVerifiedEmail`、未登録・無効利用者、メール不一致時の非リンク、`active=0` / `role` 変更後の即時セッション失効
- `POST /api/v1/auth/sso/logout` と Cookie 消去
- ホーム初回 JS バジェットは `test/home-today.test.mjs` で維持を確認する

### `ghcr.io/ssojet/mock-idp` Docker 結合テスト（digest 固定）

`ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14` をローカルの Docker コンテキストで `--pull=never` 起動し、`127.0.0.1` の空きポートだけを公開する。コンテナは `--read-only`・`--cap-drop=ALL`・`--security-opt no-new-privileges` で実行し、テスト終了時に `docker rm -f` で削除する。Docker デーモンとイメージが必要。

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
export SURF_CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" &&
docker pull ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14 &&
npm run test:oidc-docker
```

`test/oidc-mock-idp-docker.mjs` の内容:

- 合成テナント Alpha（Okta）と Bravo（Entra ID）を作成し、各 SURF 会社（`mode: 'locked'`）のコールバック URI を登録した OIDC アプリで SSO する。
- Alpha（confidential client）は ID トークンの `sub`、Bravo（public client、`clientSecret` なし）は `(issuer, tid:oid)` で利用者を照合する。Bravo の利用者はメール欠損でもログインできる。
- Alpha のセッション・トークン・state は Bravo に流用できないことを確認する。
- 鍵ローテーション API 後に JWKS を再取得してログインできることを確認する。
- `mock-idp` の OIDC Fault（`oidcExpired`, `oidcWrongIssuer`, `oidcWrongAudience`, `oidcBadSignature`, `oidcAlgNone`, `oidcUnknownKid`, `oidcWrongNonce`, `oidcWrongAtHash`, `oidcWrongState`, `oidcMissingEmail`, `oidcEmailUnverified`, `tokenError: 'invalid_grant'`, `authError: 'access_denied'`, `httpStatus: 503`, `clockSkewSec: 600`）がすべてセッションを発行せず拒否されることを確認する。
- `requireMfa`: `mock-idp` の `autoLogin` はログイン画面を飛ばすため `amr` は `['pwd']` になり、SURF の `requireMfa: true` は拒否する（`OIDC_MFA_REQUIRED`）。パスワード + MFA の対話ログイン（6 桁コード）では `amr` に `mfa` が入り成功する。両方を検証する。
- ログイン後に SURF 側で利用者を `active = 0` にすると即時 401、ログアウト後も即時 401 になる。
- `httpStatus: 503` はトークンエンドポイント障害（コールバックが 503 `OIDC_UPSTREAM_UNAVAILABLE`）と認可エンドポイント障害の両方を確認する。

CI では `.github/workflows/docker-oidc.yml` が Node.js 26 でビルド後に同じテストを `--forbid-skip` で実行する。

## 実 Okta / Entra ID テストテナントへ差替えるときの確認項目

1. **Issuer と Discovery**: `SURF_OIDC.issuer` をテナントの正規 issuer と完全一致させる。Discovery の `.well-known/openid-configuration` がその issuer を返し、`authorization_endpoint`・`token_endpoint`・`jwks_uri` が同じオリジンにあることを確認する。末尾スラッシュや `/v2.0` の有無も合わせる。
2. **アプリ登録**: Authorization Code + PKCE を有効にする。リダイレクト URI を `http://127.0.0.1:<SURF_PORT>/api/v1/auth/sso/callback`（または本番の同一オリジン）に完全一致で登録する。Confidential client は `clientId` と `clientSecret` を設定し、Public client（SPA/ネイティブ）は `clientSecret` を省略する。
3. **Provider と subject**: Okta は `provider: "okta"`、`subjectClaim: "sub"`（既定）。Entra ID は `provider: "entra"`、`subjectClaim: "oid_tid"`（既定）、`tenantId` にディレクトリ（テナント）ID を設定し、`tid` と `oid` が ID トークンに含まれることを確認する。アプリごとに `sub` が変わる pairwise 仕様に注意する。
4. **MFA とメール検証**: 実テナントの `amr` の値（例: `mfa` を含むか）を確認して `requireMfa` を設定する。Entra ID は `email` が欠損する利用者が多いため、必要に応じて `requireVerifiedEmail` を `false` のままにする。メール検証を要求する場合は `email` と `email_verified` の実際のクレームを確認する。
5. **利用者のプロビジョニング**: `users` の `issuer` に設定した issuer、`subject` に `sub` または `${tid}:${oid}` を保存する。ID トークンのメールだけ一致しても自動リンクされないため、事前の利用者マッピングが必要。`active = 0` と `role` 変更で既存セッションが切れることを利用者以外の管理者で確認する。
6. **鍵ローテーション・ログアウト**: 実テナントで署名鍵をローテーションした直後に再ログインし、JWKS 再取得で継続できることを確認する。Discovery の `end_session_endpoint` を確認し、ログアウト後の `endSessionUrl` の扱いを画面・運用で決める。
7. **時計・ネットワーク**: 許可する `clockSkewSeconds`（0〜300）と、Worker から IdP への HTTPS 通信（プロキシ・IP 制限）を検証する。ローカル検証が終わったら `SURF_OIDC` をテスト用値から実テナント用の安全な注入経路に切り替え、シークレットをログやリポジトリに残さない。
8. **ローカルログインの扱い**: 本番の `locked` は `disableLocalLogin` が常に `true` になる。`demo` でローカルと SSO を併用する場合だけ `disableLocalLogin: false` を明示する。`/api/v1/integrations/*` は会社環境では引き続き無効。
