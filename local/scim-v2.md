# 会社別 SCIM 2.0 受信プロビジョニング（RFP 4.4-02 / 4.5-06 / 4.8-03）

会社別環境（`mode: 'locked'` / `'demo'`）に、外部 npm 依存なしで動く RFC 7643 / 7644 準拠の SCIM 2.0 Inbound Provisioning サーバー（`/api/v1/scim/v2/*`）を追加する。認証には会社ごとの Bearer トークンを使い、Web Crypto API（`crypto.subtle`）と D1 SQLite のみで動作する。`company.scim` が未設定の環境では SCIM 経路は 404 になり、既存の会社別動作を一切変えない。

## 起動設定

`SURF_COMPANY_ID` と `SURF_SCIM`（JSON 文字列）を指定する。`SURF_COMPANY_ID` なしで `SURF_SCIM` だけを指定すると `SURF_COMPANY_ID is required for company settings` で起動を拒否する。`SURF_SCIM` は起動時に `companyOptions()` で厳格検証され、不正なら `Invalid SURF SCIM settings` で失敗する。トークンの生値やキーはログ・応答・監査に出力しない。秘密の最低の長さと本番で止まる条件は[秘密の扱い](../docs/secrets.md)を参照。

```sh
TOKEN="$(openssl rand -hex 24)"
DIGEST="$(printf '%s' "alpha:${TOKEN}" | shasum -a 256 | awk '{print $1}')"
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
npm run build &&
SURF_COMPANY_ID=alpha \
SURF_COMPANY_MODE=locked \
SURF_PORT=8811 \
SURF_SCIM="{
  \"provider\":\"okta\",
  \"keys\":[{\"digest\":\"${DIGEST}\",\"expiresAt\":$(($(date +%s)*1000 + 86400000))}],
  \"perMinute\":120,
  \"linkOidc\":false,
  \"allowReactivation\":false
}" \
SURF_ENVIRONMENT=development node local/start.mjs
```

### `SURF_SCIM` の項目

|項目|必須|既定|検証内容|
|---|---|---|---|
|`provider`|任意|`scim`|`okta` / `entra` / `scim`。方言はクライアント挙動の基準で、サーバーは両方言を常に受理する。|
|`keys`|はい|—|長さ 1〜2 の配列。各要素は `{ "digest": "<64文字小文字hex>", "expiresAt": <正の安全整数 epoch ms> }`。`digest = SHA-256(company.id + ':' + rawToken)`。配列内の digest 重複不可、余分なキー不可。有効期限は `expiresAt > Date.now()` を必須とする。元のトークンは本番で32文字以上かつ弱い値でないこと（`SURF_ENVIRONMENT=development` のときだけ16文字以上で許す）。起動時は既知の固定値・見本値のハッシュと照合する。|
|`perMinute`|任意|`120`|認証成功後の直近 60 秒あたりの上限（整数 `1..600`）。|
|`linkOidc`|任意|`Boolean(oidc)`|`true` には `company.oidc` が必要（未設定なら設定エラー）。`subjectClaim: 'oid_tid'`（Entra）で連携する場合は `oidc.tenantId` も必須（未設定なら設定エラー）。`false` の場合は `externalId` があっても OIDC と連携しない。|
|`allowReactivation`|任意|`false`|`false` では SCIM からの `active: 0 → 1` 復帰を 403 で拒否する。|

会社ゲート（`companyGate`）は `scimPath` 配下だけを `locked` / `demo` の両モードで許可する。`company.scim` 未設定なら 404。`src/index.ts` ではブラウザの `Origin` 検査および Cookie ベースの `actorFor` より前に SCIM をディスパッチし、機械クライアント境界として扱う。

## 認証・レート制限

- すべての SCIM エンドポイントで `Authorization: Bearer <token>` が必須。トークンは 16〜256 文字の印字可能 ASCII（空白不可）。本番では32文字以上かつ弱い値でないことを認証時にも確認し、弱い値はハッシュが一致しても 401 にする。`SURF_ENVIRONMENT=development` では16文字以上を受け付ける。`Cookie` ヘッダ付きのリクエストは常に 401（ブラウザセッションと混在させない）。
- 全 `keys` を `crypto.subtle.timingSafeEqual` で定数時間照合し、一致かつ期限内の鍵だけを受け付ける（2 キーによるローテーション対応）。
- 認証失敗は `access_events` に `action = 'scim.auth'`、`reason_code = 'SCIM_AUTH_INVALID' | 'SCIM_AUTH_LIMIT'` で記録する。直近 60 秒の失敗が 10 件を超えると 429 + `Retry-After: 60`（SCIM Error スキーマ）。認証失敗の `request_targets` はUUIDだけを残し、表の存在確認はしない（`members[].value`、`manager.value`、PatchOp の `value` と `members[value eq "<UUID>"]` のパスを含む）。
- 認証成功後は `surf_scim_requests` に記録し、直近 60 秒が `perMinute` 以上なら 429 + `Retry-After: 60`。
- 応答（204 以外）は常に `Content-Type: application/scim+json; charset=utf-8` と `Cache-Control: no-store`。POST / PUT / PATCH の要求は `application/scim+json` または `application/json`（パラメータ許容）のみで、それ以外は 415。JSON ボディは 64 KiB 上限（超過 413）、不正 JSON は 400 `invalidSyntax`。

エラーは RFC 7644 §3.12 の形式:

```json
{
  "schemas": ["urn:ietf:params:scim:api:messages:2.0:Error"],
  "status": "409",
  "scimType": "uniqueness",
  "detail": "Resource already exists"
}
```

## エンドポイント

|メソッド|パス|概要|
|---|---|---|
|GET|`/ServiceProviderConfig`|`patch` / `filter` 対応、`bulk`・`sort`・`etag` 非対応、`oauthbearertoken` 認証。|
|GET|`/ResourceTypes`, `/ResourceTypes/:id`|`User`（EnterpriseUser 拡張を含む）と `Group` の ResourceType。|
|GET|`/Schemas`, `/Schemas/:id`|`User` / `EnterpriseUser` / `Group` のスキーマ定義。|
|GET, POST|`/Users`|一覧（フィルタ・ページング）と作成。|
|GET, PUT, PATCH, DELETE|`/Users/:id`|取得、Okta 式全置換、Okta / Entra 両方言 PATCH、論理削除。|
|GET, POST|`/Groups`|一覧と作成。|
|GET, PUT, PATCH, DELETE|`/Groups/:id`|取得、置換、メンバー差分 PATCH、削除。|

### `/Users`

- ID は UUID（`/^[0-9a-f-]{36}$/i` または `directoryId` 互換）。不明 ID と削除済みは 404 SCIM Error。
- `GET /Users` の `filter` は `userName eq "..."`（大小無視）、`externalId eq "..."`、`emails.value eq "..."`、`emails[type eq "work"].value eq "..."`（メールは大小無視）、`active eq true|false` に対応し、`\"` エスケープを解釈する。それ以外は 400 `invalidFilter`。`startIndex` は 1 始まり（`< 1` は 1）、`count` は 0〜100（負数は 0、100 超は 100、既定 100）。`Resources` は常に配列で、`totalResults` はフィルタ一致全件数、`itemsPerPage` は返却件数。
- `POST /Users` は `userName`（1〜160 文字、制御文字不可）必須。`externalId`（1〜160 文字）、`name.givenName` / `familyName` / `formatted`、`displayName`、`emails`（`primary: true` → 先頭要素 → `userName` の順でメール決定）、`title`（80 文字上限）、Enterprise 拡張の `department`（80 文字、`departments` へ大小無視で既存の正式 `title` に正規化して `INSERT OR IGNORE`）、`employeeNumber`（80 文字）、`manager`（文字列または `{ "value": "..." }`）を受け付ける。`displayName` 省略時は `name.formatted` → `givenName + familyName` → `userName` の順で `users.name` を決定する。
- `manager` は `manager_ref` に保存しつつ、`surf_scim_users.id` → `external_id` → `users.id` の順で解決する。解決先が存在・有効・`agent` / `admin`・本人以外・`surf-assist` 以外・循環なしの場合だけ `users.manager_id` と `catalog_managers` に反映し、それ以外は `users.manager_id = NULL` のまま `manager_ref` を応答にエコーする。
- 新規利用者の `users.role` は常に `requester`。SCIM から `admin` / `agent` は付与できない。
- 重複: アクティブな `surf_scim_users` の `lower(user_name)` / `external_id`、または既存 `users` の `lower(email)` / `(issuer, subject)` と衝突したら 409 `uniqueness`（既存アカウントの乗っ取り・上書きはしない）。既存 `admin` / `surf-assist` と同一メールの作成も 409。論理削除後も `users.email` の一意性と監査証跡を保護するため同一メールの再作成は 409 になる（`userName` / `externalId` はアクティブ行が対象の部分一意索引）。
- OIDC 連携: `linkOidc && oidc && externalId` のとき `issuer = oidc.issuer`、`subject = oidc.subjectClaim === 'oid_tid' && oidc.tenantId ? \`${oidc.tenantId}:${externalId}\` : externalId`（PR #9 の `(issuer, subject)` 形式に統一）。`subjectClaim: 'oid_tid'` で連携する場合は `oidc.tenantId` 必須。それ以外は `issuer = 'urn:surf:scim:' + company.id`、`subject = scimId`。OIDC コールバックは `(issuer, subject)` の完全一致だけで照合する。
- `PUT /Users/:id` は全置換（省略した任意属性はクリア、`active` 省略時は `true`）。`PATCH` は RFC 7644 PatchOp（`schemas` に PatchOp、非空 `Operations`）で、`op` は大小無視の `add` / `replace` / `remove`。
- 特権保護: `users.role = 'admin'` または `users.id = 'surf-assist'` に紐づく SCIM 利用者の PUT / PATCH / DELETE は 403。`allowReactivation: false` での `active: 0 → 1` も 403。
- `DELETE /Users/:id` は 204（ボディ空）。論理削除（`deleted_at` 設定）、`users.active = 0` と `manager_id = NULL`、`catalog_managers` 削除、`surf_scim_group_members` からの削除、部下の `manager_id` 解除と `catalog_managers` 削除、部署長解除、未決申請の `returned` 処理、承認待ち経路リセットを同一 `db.batch` の楽観ロック付きガードで実行する。`PATCH` / `PUT` による `active: false` 無効化では SCIM グループメンバーシップ自体は保持しつつ、セッション即時失効、本人・部下の上長解除と部署長解除、未決申請の `returned`・承認経路リセットを同一 `db.batch` で行う。

### Okta / Entra 方言の PATCH 対応

- **Okta 方言**: `path` なしの `{ "active": false }` や `{ "displayName": "...", "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { "department": "..." } }` のオブジェクトマージ。`PATCH /Groups/:id` のメンバー削除は `path: "members[value eq \"<id>\"]"`（`value` 省略）。ユーザー PUT で `externalId` が省略されていても受理する。
- **Entra 方言**: `"Replace"` / `"Add"` / `"Remove"` の Title case、`active` の文字列 `"True"` / `"False"`、`name.givenName` / `name.familyName`、`emails[type eq "work"].value` / `emails[primary eq true].value`、Enterprise URN の `:department` / `:employeeNumber` / `:manager` / `.department` / `.employeeNumber` / `.manager.value` パス、グループメンバー削除の `path: "members"` + `value: [{ "value": "<id>" }]` 配列。
- 危険・未対応属性（`role`、`id`、`groups` 等）の書き換えは 400 `mutability`。`users.role` はどの経路でも変更されない。

### `/Groups`

- `surf_scim_groups` と `surf_scim_group_members` だけを操作し、SURF 本体の `support_groups`・`memberships`・`users.role` は一切変更しない（権限昇格防止）。`displayName` は 1〜120 文字必須、大小無視の重複は 409 `uniqueness`。`externalId` 任意。
- メンバーは `deleted_at IS NULL` の `surf_scim_users.id` のみ登録可能。存在しない・削除済みメンバーは 400 `invalidValue`。
- `GET /Groups` は `displayName eq "..."`（大小無視）と `externalId eq "..."` のフィルタ、ページング、ListResponse に対応。`excludedAttributes=members`（大小無視・カンマ区切り）で `members` を省略でき、`GET /Groups/:id` でも同様に省略する。
- `PUT /Groups/:id` は `displayName` / `externalId` / `members` を置換。`PATCH` は `displayName` / `externalId` の replace / add / remove、`members` の add（配列または単一オブジェクト）、replace（全置換）、remove（Okta フィルタパス、Entra 値配列、`value` なしで全削除）に対応。200 で最新 Group JSON を返す。
- `DELETE /Groups/:id` は 204。`ON DELETE CASCADE`（明示削除も同一バッチ）でメンバーを除去する。

## OIDC・承認ルーティングとの連動

- SCIM で `users.active` が `1 → 0` になると、既存の `surf_end_session` トリガー → `surf_clean_oidc_session` トリガーが発火し、`local_sessions` と `surf_oidc_sessions` が即時削除される。アクティブな OIDC セッションの `GET /api/v1/me` は直ちに 401、同じ IdP 利用者での再ログインも 401（`OIDC_SUBJECT_INACTIVE`、IdP 側でトークンが拒否される場合は `OIDC_TOKEN_ERROR`）になる。SCIM `DELETE /Users/:id` でも同じ。
- SCIM で `externalId` を変更して `issuer` / `subject` が変わった場合も、同一 `db.batch` で `local_sessions` を削除（`surf_clean_oidc_session` も発火）し、旧 ID で発行された OIDC セッションを即時失効させる。
- SCIM で `department` を変更すると `departments` に自動作成（大小無視で既存を再利用）し、変更した利用者や上長を失った部下の承認待ち申請を `surf_routing_resets` に記録する。`surf_hold_changed_route` トリガーが申請を `workflow_state = 'routing'` / `step_index = NULL` に戻し、`surf_manager_queue` に再ルーティング待ちとして現れる。
- SCIM で `manager` を変更すると `users.manager_id` と `catalog_managers` を同一 `db.batch` で同期し、承認待ち申請を `surf_routing_resets`（理由 `manager`）で再ルーティングする。
- 申請者または上長・承認者が無効化・削除されると、部下の `manager_id` と `catalog_managers`、該当部署の `head_user_id` を解除する。なお SCIM グループメンバーからの削除は `DELETE /Users/:id` のみで行い、`active: false` 無効化ではグループ所属を保持する。`surf_routing_resets`（有効な承認者の部署異動では誤発火させず、無効化された手動指名承認者 `nominated` も対象）を先に適用して `routing` へ戻した申請は上書きせず、残る未決の `catalog_requests` を `state = 'returned'`（`route_json` がある場合は `workflow_state = 'returned'`、`step_index = NULL`、版を +1）に戻す。
- 監査 `access_events` には `scim.user.create` / `scim.user.update` / `scim.user.deactivate` / `scim.user.delete` / `scim.group.create` / `scim.group.update` / `scim.group.delete`（`actor_id = NULL`、`reason_code = 'OK'`）と認証失敗の `scim.auth` を記録する。トークン、生メール、氏名などの PII は含めない。

## D1 スキーマ

会社別起動時に `local/scim-v2.sql` を `local-scim-v2-v1` として一度だけ適用する。

```sql
CREATE TABLE surf_scim_users (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
  user_name TEXT NOT NULL,
  external_id TEXT,
  given_name TEXT,
  family_name TEXT,
  formatted_name TEXT,
  employee_number TEXT,
  manager_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX surf_scim_users_username ON surf_scim_users(lower(user_name)) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX surf_scim_users_external ON surf_scim_users(external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;
CREATE TABLE surf_scim_groups (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  external_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX surf_scim_groups_name ON surf_scim_groups(lower(display_name));
CREATE TABLE surf_scim_group_members (
  group_id TEXT NOT NULL REFERENCES surf_scim_groups(id) ON DELETE CASCADE,
  scim_user_id TEXT NOT NULL REFERENCES surf_scim_users(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, scim_user_id)
);
CREATE TABLE surf_scim_requests (
  id TEXT PRIMARY KEY NOT NULL,
  occurred_at INTEGER NOT NULL
);
CREATE INDEX surf_scim_requests_window ON surf_scim_requests(occurred_at);
CREATE TABLE surf_scim_gates (
  correlation_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  scim_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  active INTEGER NOT NULL
);
```
※ `surf_scim_gates` と `surf_scim_gate_check` トリガーは、更新・削除バッチ内で版競合・削除競合・特権昇格競合を `access_events` 先頭確定時に検証し、同一バッチ終了時に掃除する。
※ `surf_scim_group_member_active` トリガーは `surf_scim_group_members` への追加時に `surf_scim_users.deleted_at IS NULL` を再検証し、並行削除済みメンバーの登録を `SCIM_MEMBER_DELETED` でバッチ全体ロールバック（400 `invalidValue`）にする。

## セキュリティ境界

- SCIM は会社ごとの Bearer トークン（`company.id` を含む SHA-256 ダイジェスト）で認証され、会社間でトークンは共有されない。有効期限切れ鍵・未知トークン・Cookie 併用はすべて 401。
- 認証失敗は 60 秒あたり 10 件で 429 に制限し、成功後の通常リクエストも `perMinute` で制限する。
- 新規 SCIM 利用者のロールは `requester` 固定。`admin` / `surf-assist` は読み取り以外の SCIM 操作を 403 で拒否し、メール一致による既存アカウントの乗っ取りを 409 で防ぐ。
- SCIM グループは SURF のサポートグループ・メンバーシップ・ロールから完全に分離され、権限昇格には使えない。
- `PUT` / `PATCH` のリクエストボディは 64 KiB 上限、Content-Type 検証、JSON 構文検査、属性上限検査を行い、`surf_hold_changed_route` 等の既存トリガーを同一 `db.batch` で一貫適用する。
- ループバック `Host` 制限（`src/index.ts`）は緩めない。Docker 結合テストではテスト専用フォワーダが `/api/v1/scim/v2` 配下だけを `Host: 127.0.0.1:<surfPort>` に書き換えて中継する。

## 検証

### ローカル単体・結合（Docker 不要）

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
npm run build &&
node test/run-suite.mjs --files test/scim-v2.test.mjs --concurrency=1 --forbid-skip
```

`test/scim-v2.test.mjs` は次を検証する。

- `companyOptions` の `scim` 検証・既定値・キー重複/期限/未知キー/`linkOidc` と `oidc` の整合、`scim` 未設定時の 404、`locked` / `demo` 両モード。
- Bearer 定数時間照合、2 キーローテーション、期限切れ拒否、Cookie 併用拒否、失敗 10 件超の 429 + `Retry-After`、`perMinute` 超過 429、SCIM Error スキーマと応答ヘッダ。
- Discovery、`/Users` と `/Groups` の CRUD、ページネーション、大小無視フィルタ、`\"` エスケープ、`409 uniqueness`、`404`、`invalidFilter`、415 / 413 / 400。
- Okta 方言（PUT 全置換、パスなし PATCH、`members[value eq "..."]` 削除、`externalId` 省略）と Entra 方言（Title case、文字列 boolean、ドット/URN パス、メンバー値配列削除）。
- インプロセス OIDC スタブによる Okta `sub` / Entra `oid_tid`（`tenantId:externalId`）の OIDC + SCIM 即時失効（PATCH・DELETE 後の 401、`externalId` 変更による `issuer`/`subject` 変更時の旧セッション失効、`local_sessions` / `surf_oidc_sessions` 0 件、再ログイン 401 `OIDC_SUBJECT_INACTIVE`）。
- 部署異動・上長変更による `departments` / `catalog_managers` 同期と `surf_routing_resets` 経由の承認待ち申請の `routing` 復帰、有効な承認者自身の部署変更で他者の申請が誤リセットされないこと、無効化された手動指名承認者の申請が `routing` へ戻ること、申請者・承認者無効化/削除時の `returned`・部署長解除・部下の上長解除。
- 特権・セキュリティ境界（ロール固定、admin / surf-assist 保護、グループ操作の権限非影響、`allowReactivation`、監査にトークン・PII が含まれないこと）。

### `ghcr.io/ssojet/mock-idp` Docker 結合テスト（digest 固定）

`ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14` をローカルの Docker コンテキストで `--pull=never` 起動し、`127.0.0.1` の空きポートだけを公開する。コンテナは `--read-only`・`--cap-drop=ALL`・`--security-opt no-new-privileges`・`--add-host=host.docker.internal:host-gateway` で実行し、テスト終了時に `docker rm -f` で削除する。Docker デーモンとイメージが必要。

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
docker pull ghcr.io/ssojet/mock-idp@sha256:d92068e81b94fe465953dc198080ce9005a53518a3e1637bb953349deab76f14 &&
npm run test:scim-docker
```

`test/scim-mock-idp-docker.mjs` の内容:

- Okta 会社と Entra 会社の 2 社をそれぞれ起動し、SURF 本体のループバック `Host` 制限を維持したまま、`0.0.0.0:0` のテスト専用フォワーダ経由でコンテナから `/api/v1/scim/v2` へ到達させる。
- `mock-idp` の **Okta Conformance Suite** を実行し `passed === 24`, `failed === 0`, `warned === 0` を確認する。
- `mock-idp` の **Entra Conformance Suite** を実行し `passed === 24`, `failed === 0`, `warned === 0` を確認する。
- 各テナントのユーザーを実 `mock-idp` SCIM Sync で SURF に作成し、SCIM PATCH で `externalId` を OIDC の `sub`（Okta）または `oid`（Entra `oid_tid`）に連携する。続いて実 `mock-idp` の OIDC SSO にログインし、`GET /api/v1/me` が 200 になること、`mock-idp` 側でユーザーを無効化して SCIM Sync すると既存セッションが即時 401（`local_sessions` / `surf_oidc_sessions` が 0 件）になり、再ログインも 401 になることを確認する。
- `alpha` のトークンで `bravo` の SCIM エンドポイントを叩くと 401 で拒否されること（会社間トークン隔離）を確認する。

CI では `.github/workflows/docker-scim.yml` が Node.js 26 でビルド後に同じテストを `--forbid-skip` で実行する。
