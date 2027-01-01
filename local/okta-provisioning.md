# 会社別 Okta 委託者プロビジョニング（RFP 4.4-01 / 4.4-04）

会社別環境（`mode: 'locked'` / `'demo'`）の委託者ID発行・解除の作業票から、Okta Management API v1 を SSWS トークンで呼び出す会社別アダプタを追加する。外部 npm 依存は追加せず、Workers 標準の `fetch`・`AbortController`・D1 SQLite のみで動作する。プロバイダ境界は `src/contractor-provider.ts` に分離し、既存の模擬モード（`contractorDemo` + `surf_mock_accounts`）の動作は変更しない。`company.oktaProvisioning` が未設定の環境では従来の会社別動作を一切変えない。


ID 管理サービスへの送信は、管理者が「外部との連携」または `PUT /api/v1/governance/external-stops` の `identity` で止められる。停止中の `runContract`、実行中に次の通信を止めた場合の状態と照合、再開の手順は[外部とのやり取りと停止](../docs/external-stops.md)を参照する。

## 起動設定

`SURF_COMPANY_ID` と `SURF_OKTA_PROVISIONING`（JSON 文字列）を指定する。`SURF_OKTA_PROVISIONING` だけを指定して `SURF_COMPANY_ID` がない場合は `SURF_COMPANY_ID is required for company settings` で起動を拒否する。設定は起動時に `companyOptions()` で厳格検証され、不正なら `Invalid SURF Okta provisioning settings` で失敗する。JSON 環境変数の構文が不正な場合は、値やパーサー出力を含めず固定メッセージ `Invalid <環境変数名> JSON` で失敗する。`apiToken` は会社バインディング内だけに保持し、ログ・API 応答・監査記録には出力しない。

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
npm run build &&
SURF_COMPANY_ID=alpha \
SURF_COMPANY_MODE=locked \
SURF_OIDC='{
  "provider":"okta",
  "issuer":"https://dev-000000.okta.com/oauth2/default",
  "clientId":"0oa0000000000000000",
  "requireMfa":true,
  "requireVerifiedEmail":true
}' \
SURF_PORT=8811 \
SURF_OKTA_PROVISIONING='{
  "baseUrl":"https://dev-000000.okta.com",
  "apiToken":"replace-with-a-local-test-token",
  "contractorGroupId":"00g000000000000000",
  "loginDomain":"contractors.example.test",
  "activateOnCreate":true,
  "timeoutMs":5000
}' \
SURF_ENVIRONMENT=development node local/start.mjs
```

実テナントのトークンや利用者情報はコマンドライン・リポジトリ・チャットに残さない。検証には合成テナントまたはローカルのスタブだけを使う。秘密の最低の長さと本番で止まる条件は[秘密の扱い](../docs/secrets.md)を参照。

### `SURF_OKTA_PROVISIONING` の項目

許可するキーは次の6つだけ。未知のキーは設定エラーになる。

|項目|必須|既定|検証内容|
|---|---|---|---|
|`baseUrl`|はい|—|`https://...`、またはテスト用の `http://127.0.0.1:<port>` / `http://localhost:<port>` のみ。テナントのオリジンのみを許可し、パス付き URL（`/oauth2/default` など）は拒否する。ユーザー情報・クエリ・フラグメント・空白・制御文字は不可。最大500文字。末尾の `/` は取り除いて正規化する。|
|`apiToken`|はい|—|16〜512文字。空白・制御文字は不可。本番では32文字以上かつ弱い値でないこと（`SURF_ENVIRONMENT=development` のときだけ16文字以上で許す）。`Authorization: SSWS` ヘッダにだけ使用し、応答・ログ・監査に含めない。|
|`contractorGroupId`|はい|—|`/^[A-Za-z0-9_-]{1,64}$/`。対象の委託者グループID。|
|`loginDomain`|はい|—|有効なドメイン名（各ラベルは英数字と内部ハイフン、最大253文字）。小文字に正規化する。ログインIDは `${externalId}@${loginDomain}`。|
|`activateOnCreate`|任意|`true`|boolean。ユーザー作成時の `activate=true` / `false` を決める。|
|`timeoutMs`|任意|`5000`|整数 `1000..15000`。各 HTTP 呼び出しの `AbortController` タイムアウト。|

`mode: 'locked'` でも `mode: 'demo'` でも設定できる。`contractorDemo` と同時に設定した場合は Okta アダプタを優先する（`contractorDemo` 自体は `mode: 'demo'` のみ）。Okta モードでは模擬障害フラグ `fault` に `none` 以外を指定すると 400（`INVALID_INPUT` / `処理条件を確認してください。`）で拒否する。

## プロバイダ選択と画面

- 会社が `company.oktaProvisioning` を持つ場合は Okta アダプタ、持たない場合は `company.contractorDemo` の模擬アダプタを使う。ただし既存作業票のプロバイダは作成時のバインディングで固定される（後述）。
- 作業票の `GET /api/v1/tickets/:id` は `ticket.contractJob.provider` に `surf_contract_bindings.provider` の値（`okta` または `mock`）を返す（`contractorEnabled(company)` かつ `can_manage` のとき）。バインディングがない旧作業票は `mock` として扱う。
- `public/views/tickets.js` は `provider === 'okta'` のとき見出しを「委託者ID作業（Okta）」にし、模擬条件（`fault`）の選択欄を表示しない。`provider === 'mock'` は従来どおり「委託者ID作業（模擬）」と模擬条件を表示する。
- `contract-start` / `contract-end` の申請・承認・作業票作成は、`contractorDemo` が未設定でも `oktaProvisioning` が設定されていれば `contractorEnabled()` を通じて動作する。`trial-*` の模擬カタログ処理と `catalogOwners` の検証は従来どおり `contractorDemo` のみに適用する。

### 作業票作成時のプロバイダ・接続先バインディング

作業票（`surf_contract_jobs`）の作成と同時に `surf_contract_bindings` へ次のレコードを書き込む。

- Okta モード：`provider = 'okta'`、`binding = JSON.stringify({ baseUrl, contractorGroupId, loginDomain })`。`apiToken` は**含めない**。
- 模擬モード：`provider = 'mock'`、`binding = 'mock'`。

`runContract` は現在の会社から同じ形式のバインディングを計算し、作業票の保存済みバインディングと照合する。レコードがない旧作業票は `provider = 'mock', binding = 'mock'` として扱う。プロバイダまたは接続先（`baseUrl` / `contractorGroupId` / `loginDomain`）が一致しない場合、実行前に 409（`CONFLICT`）で拒否し、Okta を 1 回も呼ばない。これにより、模擬モードで作った旧チケットが後から有効化された実 Okta を誤操作することや、接続先変更後の旧チケットが別テナントを操作することを防ぐ。

## 読み取り専用照合 `observeOkta(config, login)`

状態変更は一切行わず、次の順で照合する。

1. `GET ${baseUrl}/api/v1/users/${encodeURIComponent(login)}`
   - `404` → `{ state: 'missing', oktaUserId: null, oktaStatus: null, inGroup: false }`
   - `200` → JSON の `id`（非空文字列）と `status`（文字列）を取得する。それ以外は通信エラー扱い。
2. `GET ${baseUrl}/api/v1/users/${encodeURIComponent(oktaUserId)}/groups`
   - JSON 配列に `id === contractorGroupId` の要素があるか `inGroup` を判定する。

戻り値は常に `oktaStatus` と `inGroup` を含み、次で厳密に状態を決める。

- `trulyDisabled = oktaStatus === 'DEPROVISIONED' && !inGroup`
- `activeStatus = ['ACTIVE','PROVISIONED','RECOVERY','PASSWORD_EXPIRED']`、または `activateOnCreate === false` のときの `'STAGED'`
- `trulyActive = activeStatus && inGroup`
- `state = trulyDisabled ? 'disabled' : trulyActive ? 'active' : 'ungrouped'`

`DEPROVISIONED` でも `inGroup === true` なら `'disabled'` にしない。`SUSPENDED` / `LOCKED_OUT` / `activateOnCreate: true` の `STAGED` 等も `'active'` にも `'disabled'` にもせず `'ungrouped'` とし、実行時の判定は常に `oktaStatus` と `inGroup` も使う。解除の `verified` は `DEPROVISIONED && !inGroup`（`trulyDisabled`）を満たす場合だけ許可する。

次の場合は `OktaUnreachableError` を投げる：`401` / `403` / `429` / `5xx` / 想定外ステータス、タイムアウト、ネットワーク障害、3xx リダイレクト拒否、不正 JSON、応答本文の 64 KiB 超過。

## 実行フロー

### 1. 順序逆転チェック（API 呼び出し前）

`job.lastTicket > job.number` の場合は Okta を 1 回も呼ばずに `{ before: cachedState, after: cachedState, status: 'manual', result: 'superseded' }` を返す。キャッシュも変更しない。

`lastTicket` は Okta モードでは `surf_mock_accounts.last_ticket` だけに依存せず、同じ `external_id` の `surf_contract_order.last_ticket`、および未確定・再実行待ち・確定済み作業票（`surf_contract_jobs` の `status IN ('verified','check')` または `status='ready' AND result='retry'`）のチケット番号の最大値も常に含める。これにより後発作業が応答消失（`check`）・照合後再実行待ち・`manual / missing` でキャッシュ行が削除された後でも、旧チケットの順序逆転を防ぐ。同一チケット自身は番号が等しいため `lastTicket > number` にならず再実行を阻害しない。

模擬モード（`contractorDemo` のみ）では従来の順序判定を維持し、`surf_mock_accounts.last_ticket` と `status='verified'` の作業票だけを参照する（後発の `fault='before'` による `check` は旧チケットを superseded にしない）。`latestTicketSql(okta)` でモードごとに SQL を分離する。

### 対象単位ロック・全体期限と二重実行防止（Okta モード）

Okta モードの `runContract` は `executeOktaContractor()` を呼ぶ前に、同一の `db.batch` で期限切れロックの削除と `surf_contract_locks` の原子的取得を行う。解除は最大6通信を要するため、全体期限を `deadline = now + timeoutMs * 6`、ロック TTL を `expires_at = deadline + 5000` とする（ロック TTL は常に全体期限より5秒長い）。ロック取得 SQL は `j.version` に加えて `j.status = job.status` と `j.result = job.result` を要求し、同じ `ready / pending` や `ready / retry` を先読みした並行リクエストが、1本目の事前更新や commit 失敗の後に再実行へ割り込めないようにする。取得できなかった場合は Okta を 1 回も呼ばず 409（`CONFLICT`）を返す。commit の gate では token 一致・`expires_at > Date.now()` に加えて、`recordedOrder` なら `status='check', result='unknown'`、それ以外は先読みした `job.status / job.result` と一致することを確認し、期限切れロックや古い状態のコミットを拒否する。commit バッチ内で `DELETE FROM surf_contract_locks WHERE external_id=? AND token=?` を実行し、commit 前に例外が起きた場合も `finally` で自分の token だけを解放する（取得失敗時は解放しない）。

`executeOktaContractor`・`observeOkta`・各 HTTP 呼び出しには任意の `deadline`（epoch ms）を渡す。`oktaFetch` はリクエスト前に `remaining = min(timeoutMs, deadline - Date.now())` を計算し、`remaining <= 0` なら即座に `OktaUnreachableError` を投げ、`remaining > 0` なら `AbortController` を `remaining` で打ち切る。事前照合で期限超過なら `check / unreachable`、書き込み中・リードバック中なら `check / unknown` として全体期限より前に処理を止める。

### 実行意図の事前永続化と `surf_contract_order`

Okta モードで `mode !== 'reconcile'` かつ `job.last_ticket <= job.number`（外部書き込みし得る `execute` / `manual` で未 superseded）のとき、外部 Okta 呼び出し前のロック取得バッチ内で次を同時に実行する。

- `surf_contract_order(external_id,last_ticket)` を単調増加で記録する（ロック token が存在する場合のみ）。
- `UPDATE surf_contract_jobs SET status='check',result='unknown',updated_at=? WHERE ticket_id=? AND version=?` を実行する（ロック token が存在する場合のみ。`version` は増やさない）。

これにより、Okta へ書き込んだ直後に操作者セッション失効・権限変更・ワーカー異常終了で `commit()` が拒否されても、ロックは解放されながら作業票は永続的に `status='check', result='unknown'` と `surf_contract_order.last_ticket >= job.number` のまま残る。別の操作者の `execute` は 409 で拒否され、読み取り専用の `reconcile` が必須になる。後続の `commit()` ゲートでは、`surf_contract_order` 記録後の `latestTicket` として `expectedLastTicket = max(job.last_ticket, job.number)` を照合する（`reconcile` や superseded で記録しない場合は `job.last_ticket` のまま）。

### 2. 事前照合と冪等・保護チェック

`observeOkta(config, login)` で `before` と `oktaStatus` / `inGroup` を取得する。失敗した場合は `{ before: cachedState, after: cachedState, status: 'check', result: 'unreachable' }`。

|条件|結果|
|---|---|
|`kind='issue'` かつ `oktaStatus` が `DEPROVISIONED` / `SUSPENDED` / `LOCKED_OUT`|`inGroup` に関わらず `manual` / `disabled`。`observedState` は `trulyDisabled` のときだけ `'disabled'`、それ以外は未設定（偽の `disabled` をキャッシュへ書かない）。|
|`kind='issue'` かつ `trulyActive`（正常なアクティブ系 + `inGroup`）|Okta へ書き込まず `verified`。`result` は `manual` なら `manual_match`、それ以外は `matched`。`observedState: 'active'`, `recordTicket: true`。|
|`kind='disable'` かつ `trulyDisabled`（`DEPROVISIONED && !inGroup`）|Okta へ書き込まず `verified`。`result` は `manual` なら `manual_match`、それ以外は `matched`。`observedState: 'disabled'`, `recordTicket: true`。|
|`kind='disable'` かつ `before === 'missing'`|存在しない ID の完了偽装を拒否し `manual` / `missing`（`observedState: 'missing'`）。|

`DEPROVISIONED && inGroup`、`SUSPENDED`、`LOCKED_OUT`、非アクティブな `STAGED` などは事前に `verified` としない。解除の `verified` は事後リードバックでも `DEPROVISIONED && !inGroup` を満たす場合だけ許可する。

### 3. 照合モード `reconcile`

Okta を変更せず `{ before, after: before, status: 'ready', result: 'retry', observedState: before }` を返す。観測した状態だけをローカルキャッシュへ反映する。

### 4. 実行者 `execute` / 手動対応 `manual`

#### 発行 `kind === 'issue'`

ログインIDは `${job.externalId}@${config.loginDomain}`。`job.externalId` は申請検証済みの `/^[a-z0-9][a-z0-9._-]{1,63}$/`。

1. ユーザー未作成（`before === 'missing'`）なら
   `POST ${baseUrl}/api/v1/users?activate=${activateOnCreate ? 'true' : 'false'}`
   を送る。本文は
   `{ "profile": { "firstName": ..., "lastName": ..., "email": login, "login": login, ...(dept ? { "department": dept } : {}) } }`。
   `firstName` / `lastName` は申請回答 `subject` を空白で安全に分割する（1語なら `firstName` に置き、`lastName` は `Contractor`）。回答がなければ `job.externalId` / `Contractor`。`dept` は空でなければ `department` に含める。
   - `200` / `201` 以外は `check` / `unreachable`（タイムアウト・ネットワーク途絶は `unknown`）。
   - 応答から `id` を取得できない場合は `check` / `unknown`。
2. グループ付与
   `PUT ${baseUrl}/api/v1/groups/${encodeURIComponent(contractorGroupId)}/users/${encodeURIComponent(oktaUserId)}`
   を送る（期待応答 `204` または `200`）。
   - HTTP 応答が `204` / `200` 以外なら `{ before, after: 'ungrouped', status: 'check', result: 'group_pending', observedState: 'ungrouped', recordTicket: true }`。既にユーザーは存在するため、次回の照合後にグループ付与だけを再開できる。
   - リダイレクト拒否・タイムアウト・応答サイズ超過など通信自体が失敗した場合は、反映済みか判定できないため `{ before, after: before, status: 'check', result: 'unknown' }`。
3. 事後リードバック
   `observeOkta(config, login)` を必ず再実行する。**`readback.oktaUserId === oktaUserId` を必須**とし、別 ID が返った場合は `verified` にせず `{ before, after: before, status: 'check', result: 'unknown' }` を返す。
   - `'active'`（正常なアクティブ系かつ `inGroup`）→ `verified`。`result` は `manual` なら `manual_match`、それ以外は `confirmed`。`observedState: 'active'`, `recordTicket: true`。
   - `'ungrouped'` → `check` / `group_pending`（`observedState: 'ungrouped'`, `recordTicket: true`）。
   - 通信失敗・タイムアウト・想定外状態 → `{ before, after: before, status: 'check', result: 'unknown' }`。予測だけで `verified` にしない。

#### 解除 `kind === 'disable'`

1. `obs.inGroup === true` なら必ず先に
   `DELETE ${baseUrl}/api/v1/groups/${encodeURIComponent(contractorGroupId)}/users/${encodeURIComponent(oktaUserId)}`
   を送る（`204` / `200` / `404` を許容）。失敗時は `check` / `unknown`。
2. `obs.oktaStatus !== 'DEPROVISIONED'` なら
   `POST ${baseUrl}/api/v1/users/${encodeURIComponent(oktaUserId)}/lifecycle/deactivate`
   を送る（`200` / `204` を許容）。既に `DEPROVISIONED && inGroup` の場合はグループ削除だけを行う。失敗・タイムアウト時は `check` / `unknown`。
3. 事後リードバック
   `observeOkta(config, login)` を再実行する。**`readback.oktaUserId === oktaUserId` を必須**とし、`readback` が `state === 'disabled'` かつ `DEPROVISIONED && !inGroup` を満たす場合だけ
   `{ before, after: 'disabled', status: 'verified', result: manual ? 'manual_match' : 'confirmed', observedState: 'disabled', recordTicket: true }` を返す。別 ID・`SUSPENDED` / `LOCKED_OUT` / `STAGED` / `DEPROVISIONED && inGroup` などは `check` / `unknown` にし、`verified` にしない。

## 障害・照合・手動対応

作業結果コードは次のとおり。`check` や `manual` になると `delivery_events` の `work.job.failed`（`contract-alert:`）が基盤担当グループ宛てに記録され、作業票を完結できない。

|結果|状態|意味と次の操作|
|---|---|---|
|`confirmed`|`verified`|実変更とリードバックを確認済み。|
|`matched`|`verified`|既に目的状態だった（書き込みなし）。作業票を完結できる。|
|`manual_match`|`verified`|照合後の手動対応をリードバックで確認済み。|
|`unreachable`|`check`|事前照合で接続・認証・リダイレクト拒否など。原因を確認し、`reconcile` で再照合する。|
|`group_pending`|`check`|ユーザーは存在するがグループ未付与。`reconcile` の後に `manual`（理由必須）または再実行でグループ付与だけを行う。|
|`unknown`|`check`|応答消失・タイムアウト・リードバック不一致・想定外状態。自動再実行せず `reconcile` で実状態を観測する。|
|`retry`|`ready`|`reconcile` で実状態を観測し、目的状態と一致しない。`execute` または理由付き `manual` を選べる。|
|`disabled`|`manual`|無効化済み ID への発行。別の対象IDが必要。|
|`missing`|`manual`|存在しない ID の解除。対象を確認する。|
|`superseded`|`manual`|後続チケット確定後の旧指示。プロバイダを呼び出さず対象を変更しない。|

`POST /api/v1/tickets/:id/contract-work` は `version`、`mode`（`execute` / `reconcile` / `manual`）、任意の `reason`（手動対応は必須）を受け付ける。Okta モードでは `fault` は `none` のみ許可する。

## ローカルキャッシュと DB 不変条件

Okta モードでは `surf_mock_accounts` を Okta の観測結果のキャッシュとして使う。

- `observedState` が `'active' | 'ungrouped' | 'disabled'` のときだけ同期する：
  `active = Number(state !== 'disabled')`、`contractor_group = Number(state === 'active')`、
  `last_ticket` は `recordTicket` が真なら `max(既存の last_ticket, 0, job.number)`、偽なら `COALESCE(既存の last_ticket, 0)`（単調増加を保証し、後退させない）。
- `observedState === 'missing'` のときは既存キャッシュ行があれば削除する。
- 未観測（`observedState === undefined`）のときはキャッシュを変更しない。
- 模擬モード（`contractorDemo` のみ）は従来どおり `step.after !== step.before` のときだけ更新する。

会社別 DB には `local/okta-provisioning.sql` を `local-okta-provisioning-v1` として一度だけ適用する。

```sql
CREATE TABLE surf_contract_locks (
  external_id TEXT PRIMARY KEY NOT NULL,
  ticket_id TEXT NOT NULL REFERENCES surf_contract_jobs(ticket_id),
  version INTEGER NOT NULL,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE surf_contract_bindings (
  ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES surf_contract_jobs(ticket_id),
  provider TEXT NOT NULL CHECK(provider IN ('mock','okta')),
  binding TEXT NOT NULL
);
CREATE TABLE surf_contract_order (
  external_id TEXT PRIMARY KEY NOT NULL,
  last_ticket INTEGER NOT NULL CHECK(last_ticket > 0)
);
```

`local/contractor-work.sql` の `surf_contract_verify` トリガーはそのまま有効で、`surf_contract_jobs.status = 'verified'` へ更新する同一トランザクション内に、`kind='issue'` なら `active=1 AND contractor_group=1`、`kind='disable'` なら `active=0 AND contractor_group=0` のキャッシュ行が存在しなければ更新を中断する。観測済み状態が目的状態と一致しない限り、Okta モードでも `verified` にはできない。

## セキュリティ境界

- すべての Okta リクエストに `Authorization: SSWS ${apiToken}` と `Accept: application/json` を付け、ボディがある場合だけ `Content-Type: application/json` を付ける。
- 各リクエストは `AbortController` により `timeoutMs` で打ち切る。
- リダイレクトは完全拒否する。`redirect: 'error'` で呼び出し、ランタイムが非対応の場合のみ `redirect: 'manual'` にフォールバックして 3xx を拒否する。SSWS トークンの外部転送（SSRF）を防ぐ。
- 応答本文は 64 KiB 上限でストリーミング読み取りし、超過は通信エラーとして扱う。応答本文の生値は例外・ログ・返却メッセージに含めない。
- `apiToken` は設定・会社バインディング内だけに保持し、API 応答・`operations`・`delivery_events`・`access_events`・例外メッセージに含めない。
- 申請回答と `job.externalId` から Okta のログインIDとプロフィールを組み立て、任意の URL や ID を外部へ送らない。
- `surf_contract_bindings` には接続先の識別情報（`baseUrl` / `contractorGroupId` / `loginDomain`）だけを保存し、`apiToken` は含めない。
- 同一 `external_id` の外部呼び出しは永続ロックで直列化し、ロックのない実行・期限切れロック・期限切れ後に別リクエストが割り込んだ実行を commit gate で拒否する。全体期限 `timeoutMs * 6` とロック TTL `deadline + 5000` を整合させ、外部呼び出し前の `check / unknown` 永続化と `surf_contract_order` によりクラッシュ・セッション失効後の再実行を防止する。
- JSON 環境変数の構文エラーは `Invalid <NAME> JSON` の固定メッセージだけを出し、環境変数の値やトークン断片を stderr に含めない。

## 検証

### ローカル単体・結合（Docker 不要）

```sh
# 版が違う時は、ここで止まる。`.node-version` の版に切り替えてからやり直す
test "$(node -v)" = "v$(cat .node-version)" &&
npm run build &&
node test/run-suite.mjs --files test/okta-provisioning.test.mjs --concurrency=1 --forbid-skip
```

`test/okta-provisioning.test.mjs` はインプロセスの OIDC スタブと Okta Management API スタブで次を検証する（外部通信なし）。

- `companyOptions` の `oktaProvisioning` 検証・正規化（HTTPS / ループバック、末尾 `/` 除去、`loginDomain` 小文字化、既定値、不正 URL・トークン・グループID・ドメイン・タイムアウト・未知キー拒否）と、`SURF_OKTA_PROVISIONING` 単体指定の起動拒否。
- `mode: 'locked'` + OIDC + `oktaProvisioning`（`contractorDemo` なし）の申請・承認・作業票作成、発行・解除の E2E。
- `GET /users` → `POST /users?activate=true` → `PUT /groups/:gid/users/:uid` → 事後リードバック2回、解除の `DELETE` → `lifecycle/deactivate` → リードバック。
- 認証ヘッダ `SSWS` とプロフィール／ログインIDの組み立て。
- 既に `ACTIVE` かつグループ所属済みの冪等実行（書き込み0回）。
- グループ付与失敗（`group_pending`）、チケット完結409、基盤担当のみへの通知、読み取り専用 `reconcile`、理由必須の `manual` 再開（ユーザー重複作成なし）、`manual_match` 後の完結。
- 応答消失時の `unknown` と読み取り専用 `reconcile` による `matched`。
- `503` / `429` / `401` / 3xx リダイレクト拒否の `unreachable` と、応答・`operations`・`delivery_events`・`access_events` にトークンが含まれないこと。
- `DEPROVISIONED` への発行、存在しない ID の解除、後続確定済みチケットによる `superseded`（Okta呼び出し0回）、Okta モードでの `fault` 拒否。
- `DEPROVISIONED` / `SUSPENDED` / `LOCKED_OUT` / `STAGED` がグループに残る状態での解除リードバック拒否と、`DEPROVISIONED && !inGroup` のときだけの `verified`。
- 事後リードバックで別 `oktaUserId` が返った場合の `check / unknown`。
- 同一 `external_id` の同時実行と後発応答消失後の旧解除が、永続ロックと順序判定で二重実行されず 409 / `superseded` になること。
- `POST /users`・`PUT /groups` の 3xx リダイレクト拒否（1回のみ到達）と 64 KiB 超過応答の安全な失敗。
- 不正 JSON の `SURF_OKTA_PROVISIONING` でシークレット断片が stdout / stderr に出ないこと。
- 永続 DB を模擬モード → Okta モード、または別接続先へ切り替えた再起動で、旧作業票がバインディング不一致の 409 になり Okta を呼ばないこと。
- 全体期限 `deadline` の単体・結合検証（期限切れ時は Okta を呼ばず `unreachable`、複数ステップの期限超過は `unknown`、ロック TTL は `timeoutMs * 6 + 5000` で実行中に他チケットが割り込めない）。
- 後発解除がキャッシュ既存行のある状態から通信失敗 `check` → `reconcile` で Okta 404 → `manual / missing` となり `surf_mock_accounts` 行が削除された後でも、`surf_contract_order` が旧発行を `manual / superseded` にし、Okta の `POST /users`・`PUT /groups` を 0 回に保つこと。
- 模擬モードでは後発の `fault='before'`（`check`）が旧チケットを superseded にせず、`surf_contract_order` も参照しないこと。
- 同じ `ready / retry` または `ready / pending` を先読みした並行実行・commit 失敗競合で、`j.status / j.result` 不一致の2本目が 409 となり Okta へ再書き込みしないこと。
- Okta 書き込み完了後に `commit()` が操作者失効で失敗した場合、ロックは解放されつつ作業票が `status='check', result='unknown'` で永続化され、別担当者の `execute` は 409、読み取り専用 `reconcile` で `verified (matched)` になること。
- 既存の `test/contractor-work.test.mjs`（模擬モード + Chrome UI）がそのまま通ること。

### 実 Okta テストテナントへ接続するときの確認項目

1. **ベースURLとトークン**: `SURF_OKTA_PROVISIONING.baseUrl` をテナントの正規URL（例: `https://dev-000000.okta.com`）にし、末尾 `/` は除去して正規化される。API トークンは対象テナントの委託者管理専用に発行し、`apiAuthentication` など必要な権限（ユーザー参照・作成・ライフサイクル無効化、グループ参照・メンバー追加/削除）だけを与える。トークンは安全なシークレット注入経路から渡し、ログやリポジトリに残さない。
2. **ログインIDと一意性**: `loginDomain` が実テナントで使用する委託者メールアドレスのドメインと一致し、`externalId@loginDomain` が Okta の `login` / `email` として一意になることを確認する。既存の SURF 利用者や実在者のメールと衝突しないテスト用ドメインを使う。
3. **委託者グループ**: `contractorGroupId` に実在する対象グループの Okta ID（表示名ではない）を設定する。`GET /api/v1/users/:id/groups`、`PUT` / `DELETE /api/v1/groups/:groupId/users/:userId` がそのグループで成功することを確認する。
4. **有効化タイミング**: `activateOnCreate` を `true` にする場合は `POST /users?activate=true` で `ACTIVE` になり、`false` の場合は `STAGED` などの状態とグループ付与・事後リードバックの扱いをテストテナントで確認する。
5. **無効化とグループ解除**: `DELETE` でグループから外した後に `POST /lifecycle/deactivate` を呼び、`GET /users/:login` が `DEPROVISIONED` を返し、かつグループ未所属になっていることを確認する。テナントによっては無効化時にグループが自動解除されるため、`404` 許容とリードバックの両方を確認する。
6. **エラー・制限**: 無効なトークン（401）、権限不足（403）、レート制限（429）、5xx、タイムアウト、リダイレクト応答をテストし、いずれも `unreachable` または `unknown` になって自動的に `verified` にならないことを確認する。Okta のレート制限と `timeoutMs` の関係も確認する。
7. **照合と手動対応**: グループ付与のみ失敗させた後、`reconcile` が Okta を変更しないこと、`manual` に理由を付けて再開するとユーザーを重複作成せずグループ付与だけを行うことを確認する。応答消失後も `reconcile` で実状態を観測して `matched` にできることを確認する。
8. **保護ケース**: 無効化済みユーザーへの発行が `disabled`、未登録ユーザーへの解除が `missing`、後続確定後の旧チケットが Okta を呼ばず `superseded` になることを確認する。
9. **OIDC 併用**: `mode: 'locked'` + `SURF_OIDC` + `SURF_OKTA_PROVISIONING` で、SURF の利用者・承認・作業票は OIDC で、委託者アカウントの発行・解除は Okta Management API で完結することを確認する。SURF のユーザーやグループ所属は変更されない。
