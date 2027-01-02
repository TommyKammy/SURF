# 入口の一覧

SURF が受け付ける HTTP の入口、MCP、定時の処理、保守用のコマンドを、コードで確かめた内容で固定した一覧です。

- 目的: 新しい入口を足した時に、一覧と試験の両方を更新したか確かめられるようにする。一覧にない HTTP の入口は業務の処理に届かない。
- 確かめた版: `main` の `ed7b383` にこの変更を加えた版
- 確かめた日: 2026-12-27

## 読み方

- HTTP の表は認証の方法ごとの節に分けています。`auth` の値は `src/entrypoints.ts` の固定値と同じです。
- 「照会」は業務データを書かない要求、「更新」は業務データや設定を書く要求です。閲覧・アクセス記録、再計算できる期限キャッシュ（`ticket_sla_due`）、OIDC や連携セッションの一時状態だけを書く GET も「照会」と書いています。
- 「権限を確かめる場所」は、その入口の認証の後に権限・対象を確認しているファイルと関数です。入口の認証そのものは `src/index.ts` の `fetch` と `route`、SCIM は `src/scim.ts` の `scimRoute`、定時の処理は `src/scheduled.ts` の `scheduledRoute`、外部 API は各 `external*` 関数が確認します。
- 対象の入口は、`src/entrypoints.ts` で URL のクエリ名の一覧（`query`）と JSON 本文の最上位の項目名の一覧（`body`）を持ちます。開発用ログインも対象です。
- GET/HEAD の `body` は空です。添付ファイルのアップロードだけは本体を JSON として読まず `bytes` です。
- 一覧にないクエリ名や本文の項目名を含む要求は、入口の確認で 400（`INVALID_INPUT`、`入力項目を確認してください。`）にし、`access_events.reason_code='UNDEFINED_INPUT'` に記録します。
- 役割だけで使えない入口は、対象を調べる前に、対象の有無によらず同じ 403 を返します。
- 使える役割でも、その対象を見られない場合は、存在しない対象と同じ応答（多くは 404、一部は 409）にします。
- 対象を見られるが操作できない場合は 403 にします。
- `GET /api/v1/audit` の `kind` は `export`（書き出し）または `download`（ダウンロード）で、固定の操作の一覧に絞ります。それ以外の値は 400 にします。
- 本文の項目の中がさらに項目に分かれる場合（申請の回答、自動化のルール、連携ジョブの `payload` など）は、その項目を扱う処理が、使える名前を決めて確かめます。決めていない名前が1つでもあれば、要求全体を 400 にします。応答に、送られた名前は入れません。
- 権限によって使えるか変わる項目は、権限のない利用者に 403 を返し、`access_events.reason_code='FORBIDDEN'` に記録します。項目の一覧は下の「権限で変わる項目」にあります。
- 本文の上限は既定 48 KiB、`POST /api/v1/policies` は 8 MiB、`POST /api/v1/asset-review/import` は 6 MiB、署名付きチャット Webhook は 64 KiB です。既定値と個別の上限は `src/input-limits.ts` にまとめています。壊れた JSON や上限超過の応答は既存の `jsonInput` と同じです。添付ファイルのアップロードはファイル本体の既存上限に従います。
- `none`・`oidc`・`scim-key` の入口はこの一覧の対象外です。理由は `src/entrypoints.ts` の `INPUT_AUDIT_EXCLUSIONS` に、認証なしは業務入力を受け取らないこと、OIDC はログイン設定と認証結果だけを扱うこと、SCIM は SCIM 2.0 の形式と専用鍵で扱うこととして記録しています。
- 経路の `{uuid}` は小文字の UUID、`{directory}` は利用者・グループ・部署の ID、`{item}` はカタログ品目 ID、`{source}` は連携元、`{category}` は分類、`{number}` は数字、`{anyId}` は形式を受け側の処理で確かめる ID（形式が違う時は 400 を返す）、`{uuid36}` は既存の36文字の ID 形式、`{clause}` と `{slaPolicy}` はそれぞれの番号、`{safeId}` は英数字と `._:-` の ID、`{eventId}` は配送イベント ID、`{scim}` は SCIM の1区画、`{scimRest}` は SCIM の残り、`{rest}` は残りの経路、`{company}` は会社 ID、`{chatSource}` は `slack` か `teams` です。
- 会社の設定で使えない入口は、コード上も到達しません。未設定の会社では会社の設定を確認する入口が 404 になり、会社のロック（`locked`）ではローカルログインなどが 404 になります。
- 古い経路や未知の経路は、ログイン前はログインの確認（401）、ログイン後は 404 になります。ただし `/api/v1/auth/sso/` の一覧にないメソッド・経路は、ログインや Origin の確認より前に 404 になります。監査者の書き込みは一覧の確認より前に拒否されます。

## 更新の手順

1. 新しい入口を足す時は `src/entrypoints.ts` の `ENTRYPOINTS` に `e(method, path, auth, query, body)` でクエリ名と本文の項目名を足し、実際の振り分けでも同じ経路を処理する。GET/HEAD は `body` を省略でき `[]` になる。それ以外のメソッドは必ず `body` を指定する。`query` と更新の `body` の書き忘れ、および理由のない `none`・`oidc`・`scim-key` は起動時の確認で見つける。`none`・`oidc`・`scim-key` は理由を確認して3引数で足す。
2. この文書の同じ認証の節の表に1行足し、できること・誰が使えるか・権限を確かめる場所をコードで確かめて書く。表の行を足さないと `test/entrypoints.test.mjs` が落ちる。`test/entrypoint-roles.expected.mjs` の `EXPECTED` にも、その入口の8人分の期待する応答を1行手で足す（実測から作らない）。権限で使える役割が変わる項目を足す時は「権限で変わる項目」の表にも1行足し、`test/entrypoint-http-input.test.mjs` の対応する試験を追加する。
3. 新しいデータの種類や表を足す時は `docs/data-ownership.md` の表1〜表3を直し、この文書の「更新の手順」と同じく、確かめた版（`main` の元のコミットにこの変更を加えた版）と確かめた日を直す。
4. `npm run ci:verify`、`test/entrypoints.test.mjs`、`test/entrypoint-input.test.mjs`、`test/entrypoint-http-input.test.mjs`、`test/data-ownership.test.mjs` を実行する。起動を伴う試験は `SURF_ENVIRONMENT=development` を付ける。
5. 新しいコマンドや MCP の道具を足した時は、この文書の該当する表にも名前を足す。

## 権限で変わる項目

同じ入口でも、役割や対象の権限によって使える項目と使えない項目があります。使えない役割が送った場合は 403（`FORBIDDEN`）にし、`access_events.reason_code='FORBIDDEN'` に記録して、業務データを変えません。入口全体を使える役割が決まっているもの（管理者だけの入口など）は、下の入口ごとの表の「誰が使えるか」にあります。グループや対象の指定の権限も、この表には含みません。

| 入口 | 項目 | 使える役割 | 使えない時の応答 |
|---|---|---|---|
| `POST /api/v1/tickets` | `dialogue` | 依頼者（`requester`） | 403 `FORBIDDEN` |
| `POST /api/v1/tickets` | `policyQuestion` | 依頼者（`requester`） | 403 `FORBIDDEN` |
| `POST /api/v1/tickets` | `policyAutoReply` | 依頼者（`requester`） | 403 `FORBIDDEN` |
| `POST /api/v1/tickets` | `onBehalfOf` | 代理起票の許可がある管理者・担当者 | 403 `FORBIDDEN` |
| `POST /api/v1/tickets` | `channel`（`email`/`teams`）, `channelCompany`, `messageId` | 依頼者（チャネル設定と宛先がある会社） | 403 `FORBIDDEN` |
| `POST /api/v1/tickets` | `channel`（`phone`/`chat`/`visit`） | 代理起票の許可がある管理者・担当者 | 403 `FORBIDDEN` |
| `POST /api/v1/tickets/{uuid}/replies` | `visibility: private` | チケットを管理できる担当者・管理者 | 403 `FORBIDDEN` |
| `POST /api/v1/tickets/{uuid}/replies` | `templateId` | 依頼者以外の担当者・管理者 | 403 `FORBIDDEN` |
| `POST /api/v1/tickets/{uuid}/replies` | `assistId` | チケットを管理できる担当者・管理者（`visibility: public`） | 403 `FORBIDDEN` |
| `POST /api/v1/tickets/{uuid}/attachments` | `visibility: private` | チケットを管理できる担当者・管理者 | 403 `FORBIDDEN` |
| `POST /api/v1/requests/{uuid}/attachments` | `visibility: private` | 申請を管理できる担当者・管理者 | 403 `FORBIDDEN` |
| `POST /api/v1/reply-templates` | `scope: global` | 管理者 | 403 `FORBIDDEN` |
| `POST /api/v1/absences` | `userId`（本人以外） | 管理者（本人だけなら担当者も可） | 403 `FORBIDDEN` |
| `GET /api/v1/changes/inbox` | `assignee`（本人以外） | 管理者（本人だけなら担当者も可） | 403 `FORBIDDEN` |
| `GET /api/v1/assets` | `stock` | 管理者・担当者 | 403 `FORBIDDEN` |
| `GET /api/v1/assets` | `equipmentKind` | 管理者・担当者 | 403 `FORBIDDEN` |
| `GET /api/v1/assets` | `ledger` | 管理者・担当者 | 403 `FORBIDDEN` |
| `GET /api/v1/assets/suggest` | `assignable` | 管理者 | 403 `FORBIDDEN` |
| `POST /api/v1/requests` | `onBehalfOf` | 代理申請の許可がある管理者・担当者 | 403 `FORBIDDEN` |
| `GET /api/v1/approval-delegations` | `userId` | 管理者 | 403 `FORBIDDEN` |
| `GET /api/v1/articles` | `mode`（`edit`） | 管理者 | 403 `FORBIDDEN` |
| `GET /api/v1/articles/{uuid}` | `mode`（`edit`） | 管理者 | 403 `FORBIDDEN` |

## HTTP の入口

### 認証なし（`none`）

画面の配信ファイル、規程 OCR 用のローカル資産、会社の入口ページです。認証はありません。

- 使える環境: ①②③（`/policy-ocr/` は起動に OCR 用ローカル資産がある時。④⑤は未提供）
- 共通の確認: ホストが localhost / 127.0.0.1 であること。認証はしない。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /` | 照会 | 誰でも（公開） | `src/index.ts` の `fetch` |
| `HEAD /` | 照会 | 誰でも（公開） | `src/index.ts` の `fetch` |
| `GET /{staticFile}` | 照会 | 誰でも（公開） | `src/index.ts` の `fetch` |
| `HEAD /{staticFile}` | 照会 | 誰でも（公開） | `src/index.ts` の `fetch` |
| `GET /policy-ocr/{rest}` | 照会 | 誰でも（ローカルOCR資産がある時） | `src/index.ts` の `fetch` |
| `HEAD /policy-ocr/{rest}` | 照会 | 誰でも（ローカルOCR資産がある時） | `src/index.ts` の `fetch` |
| `GET /company/{company}` | 照会 | 誰でも（会社IDが一致する時だけ転送） | `src/index.ts` の `fetch` |
| `GET /api/v1/health` | 照会 | 誰でも（稼働確認。記録を残さない） | `src/monitoring.ts` の `healthRoute` |

### 開発用ログイン（ログイン前）（`local-login`）

開発と会社別デモのログイン前の入口です。利用者を選んでセッションを作ります。ログイン自体は POST 以外の Origin 確認を通ります。

- 使える環境: ①と②だけ。②は会社の `disableLocalLogin` が無効な時。③（OIDC のみ）では使えない。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `POST /api/v1/local/login` | 更新 | 開発用ログインの有効な利用者（①②のみ） | `src/local-session.ts` の `login` |
| `GET /api/v1/local/accounts` | 照会 | ログイン前の開発利用者（①②のみ） | `src/directory.ts` の `localAccounts` |

### OIDC（ログイン前）（`oidc`）

会社の OIDC 設定がある時に、ログイン前の状態表示・開始・コールバックを扱います。

- 使える環境: 会社に OIDC を設定した②③（②は併用可、③は OIDC のみ）

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /api/v1/auth/sso/status` | 照会 | 会社のOIDC設定がある会社のログイン前利用者（②③） | `src/oidc.ts` の `oidcRoute` |
| `GET /api/v1/auth/sso/start` | 照会 | 会社のOIDC設定がある会社のログイン前利用者（②③） | `src/oidc.ts` の `oidcRoute` |
| `GET /api/v1/auth/sso/callback` | 更新 | 会社のOIDC設定でログインする利用者（②③） | `src/oidc.ts` の `callbackFlow` |

### 画面のセッション（`session`）

画面と業務 API の入口です。Cookie のセッション（`surf_session` または会社別 `surf_session_<会社ID>`）で認証します。監査者の付与がある場合は書き込みを拒否し、会社別では会社の入口制限も通ります。

- 使える環境: ①②③（会社別の設定で使えない入口は下の表の「誰が使えるか」に設定を書く。④⑤は未提供）
- 共通の確認: ログインのセッション、同じ Origin（POST など）、会社別の入口制限、監査者の読み取り専用。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `POST /api/v1/local/logout` | 更新 | ログイン中の利用者本人 | `src/index.ts` の `fetch` |
| `POST /api/v1/auth/sso/logout` | 更新 | 会社のOIDC設定でログインした利用者本人（②③） | `src/oidc.ts` の `oidcLogout` |
| `POST /api/v1/case-viewers` | 更新 | 会社別デモの delegated 外部クライアントの本人確認対象者（承認専任者を除く） | `src/case-viewers.ts` の `pairViewer` |
| `GET /api/v1/request-drafts` | 照会 | 会社の下書き設定の対象依頼者本人（対象クライアント・品目・宛先が一致する人） | `src/personal-drafts.ts` の `personalDrafts` |
| `GET /api/v1/request-drafts/{uuid}` | 照会 | 会社の下書き設定の対象依頼者本人（対象クライアント・品目・宛先が一致する人） | `src/personal-drafts.ts` の `personalDrafts` |
| `POST /api/v1/request-drafts/{uuid}/discard` | 更新 | 会社の下書き設定の対象依頼者本人（対象クライアント・品目・宛先が一致する人） | `src/personal-drafts.ts` の `personalDrafts` |
| `POST /api/v1/request-drafts/{uuid}/review` | 更新 | 会社の下書き設定の対象依頼者本人（対象クライアント・品目・宛先が一致する人） | `src/personal-drafts.ts` の `personalDrafts` |
| `POST /api/v1/request-drafts/{uuid}/submit` | 更新 | 会社の下書き設定の対象依頼者本人（対象クライアント・品目・宛先が一致する人） | `src/personal-drafts.ts` の `personalDrafts` |
| `GET /api/v1/incident-proposals` | 照会 | 対象グループの担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/incident-proposals.ts` の `proposalDesk` |
| `GET /api/v1/incident-proposals/{uuid}` | 照会 | 対象グループの担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/incident-proposals.ts` の `proposalDesk` |
| `POST /api/v1/incident-proposals/{uuid}/review` | 更新 | 対象グループの担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/incident-proposals.ts` の `proposalDesk` |
| `POST /api/v1/incident-proposals/{uuid}/accept` | 更新 | 対象グループの担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/incident-proposals.ts` の `proposalDesk` |
| `POST /api/v1/incident-proposals/{uuid}/reject` | 更新 | 対象グループの担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/incident-proposals.ts` の `proposalDesk` |
| `GET /api/v1/asset-review` | 照会 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-review.ts` の `assetReview` |
| `GET /api/v1/asset-review/mine` | 照会 | 会社別環境の貸与機器の利用者本人（承認専任者・監査者を除く） | `src/asset-count.ts` の `mine` |
| `GET /api/v1/asset-review/export` | 照会 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-review.ts` の `assetReview` |
| `POST /api/v1/asset-review/check` | 更新 | 対象機器の利用者本人（確認・申告）または会社別環境の管理者（検証・更新） | `src/asset-count.ts` の `checkItem` |
| `POST /api/v1/asset-review/open` | 更新 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-count.ts` の `startCount` |
| `POST /api/v1/asset-review/close` | 更新 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-count.ts` の `finishCount` |
| `POST /api/v1/asset-review/import` | 更新 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-count.ts` の `importCount` |
| `POST /api/v1/asset-review/propose` | 更新 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-review.ts` の `propose` |
| `POST /api/v1/asset-review/decide` | 更新 | 会社別環境の管理者（監査者・承認専任者を除く） | `src/asset-review.ts` の `decide` |
| `POST /api/v1/asset-review/collect` | 更新 | 会社別デモの管理者（`contractorDemo` 有効時。監査者・承認専任者を除く） | `src/asset-review.ts` の `collect` |
| `POST /api/v1/directory-sync/entra` | 更新 | 会社demoの管理者（entraLinks設定あり） | `src/entra-sync.ts` の `entraSync` |
| `GET /api/v1/policies` | 照会 | ログイン利用者（監査者を除く。`view=manage` は管理者、`view=review` はレビュー担当の担当者、既定は配布範囲に当たる規程） | `src/policies.ts` の `list` |
| `POST /api/v1/policies` | 更新 | 管理者（監査者を除く） | `src/policies.ts` の `submitVersion` |
| `GET /api/v1/policies/options` | 照会 | 管理者（監査者を除く） | `src/policies.ts` の `options` |
| `GET /api/v1/policies/search` | 照会 | ログイン利用者（監査者を除く。現在有効で配布範囲に当たる規程だけ） | `src/policy-search.ts` の `searchPolicies` |
| `GET /api/v1/policies/impact` | 照会 | 担当者・管理者（監査者を除く） | `src/policy-impact.ts` の `policyImpact` |
| `POST /api/v1/policies/impact` | 更新 | 担当者・管理者（監査者を除く） | `src/policy-impact.ts` の `policyImpact` |
| `GET /api/v1/policies/corrections` | 照会 | 対象チケットを担当する担当グループの担当者・管理者（監査者を除く） | `src/policy-corrections.ts` の `policyCorrections` |
| `POST /api/v1/policies/corrections` | 更新 | 対象チケットを担当する担当グループの担当者・管理者（監査者を除く） | `src/policy-corrections.ts` の `policyCorrections` |
| `GET /api/v1/policies/reviews` | 照会 | 担当者・管理者（監査者を除く。管理者は全件、担当者は自分に割り当てられた見直し） | `src/policy-reviews.ts` の `policyReviews` |
| `POST /api/v1/policies/reviews` | 更新 | 担当者・管理者（監査者を除く。`request` の依頼は管理者） | `src/policy-reviews.ts` の `policyReviews` |
| `GET /api/v1/policies/links` | 照会 | 担当者・管理者（監査者を除く） | `src/article-policy-links.ts` の `policyLinkList` |
| `POST /api/v1/policies/{uuid}/auto-reply` | 更新 | 管理者（監査者を除く） | `src/policy-auto-reply.ts` の `setClauseReply` |
| `GET /api/v1/policies/{uuid}/clauses/{clause}` | 照会 | 配布範囲に当たるログイン利用者（監査者を除く。現在有効な版だけ） | `src/policies.ts` の `detail` |
| `GET /api/v1/policies/{uuid}` | 照会 | 管理者・その版のレビュー担当者・配布範囲に当たるログイン利用者（監査者を除く） | `src/policies.ts` の `detail` |
| `GET /api/v1/policies/{uuid}/original` | 照会 | 管理者またはその版のレビュー担当者（監査者を除く） | `src/policies.ts` の `download` |
| `POST /api/v1/policies/{uuid}/decision` | 更新 | 管理者（取下げ・取消）またはその版のレビュー担当者（承認・差戻し。作成者を除く。監査者を除く） | `src/policies.ts` の `decide` |
| `GET /api/v1/reports/gaps` | 照会 | 担当者・管理者（監査者を除く。担当者は閲覧できる担当グループのチケットだけ） | `src/assist-gaps.ts` の `knowledgeGaps` |
| `GET /api/v1/reports/reply-effect` | 照会 | 管理者（監査者を除く） | `src/assist-reply-effect.ts` の `replyEffect` |
| `GET /api/v1/reports/reply-quality` | 照会 | 管理者（監査者を除く） | `src/assist-reply-review.ts` の `replyQuality` |
| `GET /api/v1/reports/monitor` | 照会 | 管理者（監査者を除く） | `src/assist-monitor.ts` の `monitorReport` |
| `GET /api/v1/reports/improvement` | 照会 | 管理者（監査者を除く） | `src/assist-scope.ts` の `improvementReport` |
| `GET /api/v1/reports/shadow` | 照会 | 管理者（監査者を除く） | `src/assist-shadow.ts` の `shadowReport` |
| `GET /api/v1/reports/assist-quality` | 照会 | 管理者（監査者を除く） | `src/index.ts` の `route` |
| `GET /api/v1/reports/assist` | 照会 | 担当者・管理者（担当者は閲覧できる担当グループのチケットだけ。監査者は付与期間内） | `src/assist-report.ts` の `assistReport` |
| `PUT /api/v1/assist/reply-evaluation` | 更新 | 管理者（監査者を除く） | `src/assist-reply-effect.ts` の `evaluateReply` |
| `PUT /api/v1/assist/reply-review` | 更新 | 管理者（監査者を除く） | `src/assist-reply-review.ts` の `reviewReply` |
| `PUT /api/v1/assist/review-stop` | 更新 | 管理者（監査者を除く） | `src/assist-monitor.ts` の `reviewStop` |
| `PUT /api/v1/assist/wrong-route` | 更新 | 管理者（監査者を除く） | `src/assist-monitor.ts` の `wrongRoute` |
| `PUT /api/v1/assist/scope` | 更新 | 管理者（監査者を除く） | `src/assist-scope.ts` の `editScope` |
| `GET /api/v1/assist/mode` | 照会 | 管理者（監査者を除く） | `src/assist-shadow.ts` の `assistMode` |
| `PUT /api/v1/assist/mode` | 更新 | 管理者（監査者を除く） | `src/assist-shadow.ts` の `assistMode` |
| `GET /api/v1/assist/providers` | 照会 | ログイン中の利用者（承認専任者を除く。使える送信先の名前と、自動返信・自動転送・追加確認の設定の状態を返す） | `src/assist-policy.ts` の `providerSettings` |
| `GET /api/v1/assist/external` | 照会 | 管理者（監査者を除く。目的は draft/policy/knowledge、履歴には旧 reply/routing 名も残す） | `src/assist-external-route.ts` の `externalApprovals` |
| `PUT /api/v1/assist/external` | 更新 | 管理者（監査者を除く。draft/policy/knowledge だけを指定でき、reply/routing は400） | `src/assist-external-route.ts` の `externalApprovals` |
| `POST /api/v1/assist/auto-reply-trial` | 照会 | 管理者（監査者を除く） | `src/assist-auto-reply-trial.ts` の `autoReplyTrial` |
| `GET /api/v1/assist/auto-reply` | 照会 | 管理者（監査権限付与中は参照のみ。保存済みの外部AI設定は `retired: true` と保存時の `provider` を返す） | `src/assist-reply-policy.ts` の `autoReplySettings` |
| `PUT /api/v1/assist/auto-reply` | 更新 | 管理者（監査者を除く。`off`/`local` だけを指定できる） | `src/assist-reply-policy.ts` の `autoReplySettings` |
| `GET /api/v1/assist/escalation` | 照会 | 管理者（監査権限付与中は参照のみ。保存済みの外部AI設定は `retired: true` と保存時の `provider` を返す） | `src/assist-policy.ts` の `escalationSettings` |
| `PUT /api/v1/assist/escalation` | 更新 | 管理者（監査者を除く。`off`/`local` だけを指定できる） | `src/assist-policy.ts` の `escalationSettings` |
| `GET /api/v1/tickets/{anyId}/copilot` | 照会 | 対象チケットの担当グループに所属する担当者・管理者（承認専任者・監査者を除く） | `src/copilot.ts` の `copilotRoute` |
| `POST /api/v1/tickets/{uuid}/assist/policy-question` | 更新 | 対象チケットの依頼者本人 | `src/assist-policy-question.ts` の `recordPolicyAnswer` |
| `GET /api/v1/tickets/{uuid}/assist/knowledge` | 照会 | 対象チケットの担当グループに所属する担当者・管理者（依頼者を除く。書き込みは監査者も不可） | `src/assist-knowledge.ts` の `knowledgeAssist` |
| `POST /api/v1/tickets/{uuid}/assist/knowledge` | 更新 | 対象チケットの担当グループに所属する担当者・管理者（依頼者を除く。書き込みは監査者も不可） | `src/assist-knowledge.ts` の `knowledgeAssist` |
| `POST /api/v1/tickets/{uuid}/assist/outcome` | 更新 | 対象チケットの依頼者本人 | `src/assist-followup.ts` の `recordOutcome` |
| `POST /api/v1/tickets/{uuid}/assist/dialog` | 更新 | 対象チケットの依頼者本人 | `src/assist-dialog.ts` の `recordDialogue` |
| `GET /api/v1/tickets/{uuid}/assist` | 照会 | 対象チケットを担当できる担当グループの担当者・管理者（依頼者を除く。書き込みは監査者も不可） | `src/assist.ts` の `assistRoute` |
| `POST /api/v1/tickets/{uuid}/assist` | 更新 | 対象チケットを担当できる担当グループの担当者・管理者（依頼者を除く。書き込みは監査者も不可） | `src/assist.ts` の `assistRoute` |
| `POST /api/v1/tickets/{uuid}/assist/accept` | 更新 | 引き継ぎ先の担当グループに所属する担当者・管理者（依頼者を除く。所属していない管理者と、書き込みは監査者も不可） | `src/assist.ts` の `assistRoute` |
| `POST /api/v1/tickets/{uuid}/assist/feedback` | 更新 | 対象チケットを担当できる担当グループの担当者・管理者（依頼者を除く。書き込みは監査者も不可） | `src/assist.ts` の `assistRoute` |
| `GET /api/v1/me` | 照会 | ログイン利用者本人 | `src/directory.ts` の `meRead` |
| `PATCH /api/v1/me` | 更新 | ログイン利用者本人 | `src/directory.ts` の `meUpdate` |
| `PATCH /api/v1/me/profile` | 更新 | ログイン利用者本人 | `src/directory.ts` の `meProfile` |
| `PATCH /api/v1/me/language` | 更新 | ログイン利用者本人 | `src/directory.ts` の `meLanguage` |
| `GET /api/v1/incident-options` | 照会 | 会社の intake が有効な環境のログイン利用者 | `src/incident-intake.ts` の `incidentOptions` |
| `GET /api/v1/assignment-options` | 照会 | 担当者・管理者（管理者は全グループ、担当者は所属グループ） | `src/tickets.ts` の `ticketOptions` |
| `GET /api/v1/reports` | 照会 | ログイン利用者（閲覧できるチケットだけ。監査者は付与期間内。CSV は会社環境では監査者を除く担当者・管理者） | `src/reports.ts` の `report` |
| `GET /api/v1/home` | 照会 | ログイン利用者（閲覧できるチケット・記事だけ） | `src/home.ts` の `home` |
| `GET /api/v1/home/metrics` | 照会 | ログイン利用者（閲覧できるチケット・記事だけ） | `src/home.ts` の `homeMetrics` |
| `GET /api/v1/home/recent` | 照会 | ログイン利用者（閲覧できるチケット・記事だけ） | `src/home.ts` の `homeRecent` |
| `GET /api/v1/home/today` | 照会 | 担当者・管理者（閲覧できる担当グループのチケットだけ） | `src/home.ts` の `homeToday` |
| `GET /api/v1/home/portal` | 照会 | ログイン利用者（閲覧できるチケット・記事だけ） | `src/home.ts` の `homePortal` |
| `GET /api/v1/catalog` | 照会 | ログイン利用者（有効な担当グループの品目） | `src/catalog.ts` の `catalogList` |
| `GET /api/v1/catalog/{item}` | 照会 | ログイン利用者（有効な担当グループの品目） | `src/catalog.ts` の `catalogRead` |
| `GET /api/v1/requests` | 照会 | 申請の依頼者本人・管理者・その申請の現在または過去の承認者（上長・品目オーナー・代理承認者） | `src/catalog.ts` の `requestList` |
| `POST /api/v1/requests` | 更新 | ログイン利用者本人（代理申請は許可された担当者・管理者） | `src/catalog.ts` の `requestCreate` |
| `GET /api/v1/requests/{uuid}` | 照会 | 申請の依頼者本人・管理者・その申請の現在または過去の承認者（上長・品目オーナー・固定承認者・代理承認者） | `src/catalog.ts` の `requestRead` |
| `POST /api/v1/requests/{uuid}/decision` | 更新 | その申請の現在の承認者（上長・品目オーナー・固定承認者・引継ぎ後を含む）または有効な代理承認者（申請者本人・代理提出者・同じ内容版の別の段階を判断した人やその判断を任せた人を除く担当者・管理者。操作した人と任せた人の両方を確認） | `src/catalog.ts` の `requestAction` |
| `POST /api/v1/requests/{uuid}/resubmit` | 更新 | 申請者本人（差戻し状態のとき） | `src/catalog.ts` の `requestAction` |
| `POST /api/v1/requests/{uuid}/cancel` | 更新 | 申請者本人（上長・品目オーナー・差戻し待ちのとき。保留中は回付待ちのとき） | `src/catalog.ts` の `requestAction` |
| `POST /api/v1/requests/{uuid}/route` | 更新 | 会社別環境の helpdesk 担当者（申請者・承認専任者・監査者を除く）または管理者（監査者を除く） | `src/workflow-runtime.ts` の `assignManager` |
| `POST /api/v1/requests/{uuid}/read-review` | 更新 | 会社別環境の管理者（監査者を除く） | `src/request-read-holds.ts` の `decideReadReview` |
| `GET /api/v1/workflows` | 照会 | 管理者 | `src/workflow-admin.ts` の `workflows` |
| `POST /api/v1/workflows` | 更新 | 管理者 | `src/workflow-admin.ts` の `workflows` |
| `GET /api/v1/audit` | 照会 | 管理者または監査権限の付与を受けた利用者 | `src/reports.ts` の `auditLog` |
| `GET /api/v1/tickets` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/tickets.ts` の `ticketList` |
| `POST /api/v1/tickets` | 更新 | ログイン利用者（依頼者・担当者・管理者。会社の intake では対象者・チャネル条件あり） | `src/tickets.ts` の `ticketCreate` |
| `GET /api/v1/tickets/revision` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/tickets.ts` の `ticketListRevision` |
| `GET /api/v1/tickets/views` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/tickets.ts` の `ticketViewCounts` |
| `GET /api/v1/tickets/{uuid}` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/tickets.ts` の `ticketDetail` |
| `PATCH /api/v1/tickets/{uuid}` | 更新 | 対象チケットの担当グループに所属する担当者・管理者（会社の承認専任者・監査者を除く） | `src/tickets.ts` の `ticketUpdate` |
| `GET /api/v1/tickets/{uuid}/replies` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/tickets.ts` の `ticketReplyPage` |
| `POST /api/v1/tickets/{uuid}/replies` | 更新 | チケットを閲覧できる依頼者本人・対象グループの担当者・管理者（非公開返信は担当グループの担当者・管理者） | `src/tickets.ts` の `replyCreate` |
| `GET /api/v1/tickets/{uuid}/attachments` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者（非公開添付の操作は対象チケットの担当グループの担当者・管理者） | `src/attachments.ts` の `attachmentList` |
| `POST /api/v1/tickets/{uuid}/attachments` | 更新 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者（非公開添付の操作は対象チケットの担当グループの担当者・管理者） | `src/attachments.ts` の `attachmentUpload` |
| `POST /api/v1/tickets/{uuid}/attachments/{uuid}/inspect` | 更新 | その添付のアップロード者、または対象チケットの担当グループの担当者・管理者 | `src/attachments.ts` の `attachmentInspect` |
| `POST /api/v1/tickets/{uuid}/attachments/{uuid}/download` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者（署名リンクは本人セッションに結び付き短時間有効） | `src/attachments.ts` の `attachmentSign` |
| `GET /api/v1/tickets/{uuid}/attachments/{uuid}/download` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者（署名リンクは本人セッションに結び付き短時間有効） | `src/attachments.ts` の `attachmentDownload` |
| `GET /api/v1/requests/{uuid}/attachments` | 照会 | 申請を閲覧できる依頼者本人・管理者・その申請の現在または過去の承認者（非公開添付はその申請の管理者・現在または過去の承認者。会社の承認専任者は公開されている添付だけ） | `src/attachments.ts` の `attachmentList` |
| `POST /api/v1/requests/{uuid}/attachments` | 更新 | 申請を閲覧できる依頼者本人・管理者・その申請の現在または過去の承認者（会社の承認専任者を除く。非公開添付の操作はその申請の管理者・現在または過去の承認者） | `src/attachments.ts` の `attachmentUpload` |
| `POST /api/v1/requests/{uuid}/attachments/{uuid}/inspect` | 更新 | その添付のアップロード者、またはその申請の管理者・現在または過去の承認者（会社の承認専任者は、自分がアップロードした添付も含めて実行できない。非公開添付はその申請の管理者・現在または過去の承認者） | `src/attachments.ts` の `attachmentInspect` |
| `POST /api/v1/requests/{uuid}/attachments/{uuid}/download` | 照会 | 申請を閲覧できる依頼者本人・管理者・その申請の現在または過去の承認者（署名リンクは本人セッションに結び付き短時間有効。非公開添付はその申請の管理者・現在または過去の承認者。会社の承認専任者は公開されている添付だけ） | `src/attachments.ts` の `attachmentSign` |
| `GET /api/v1/requests/{uuid}/attachments/{uuid}/download` | 照会 | 申請を閲覧できる依頼者本人・管理者・その申請の現在または過去の承認者（署名リンクは本人セッションに結び付き短時間有効。取得のたびに権限と公開範囲を再確認。非公開添付はその申請の管理者・現在または過去の承認者。会社の承認専任者は公開されている添付だけ） | `src/attachments.ts` の `attachmentDownload` |
| `GET /api/v1/teams-cases` | 照会 | 会社別デモで `channelDemo` と `intake` が有効な依頼者本人 | `src/channel-demo.ts` の `teamsCases` |
| `POST /api/v1/channel-replies` | 更新 | 会社別デモで `channelDemo` が有効な依頼者本人（自分のチケット） | `src/tickets.ts` の `channelReply` |
| `GET /api/v1/articles` | 照会 | 記事の公開範囲（全社・部署・担当者）に当たるログイン利用者（`mode=edit` は管理者） | `src/articles.ts` の `articleList` |
| `POST /api/v1/articles` | 更新 | 管理者 | `src/articles.ts` の `articleSave` |
| `GET /api/v1/articles/{uuid}` | 照会 | 記事の公開範囲（全社・部署・担当者）に当たるログイン利用者（`mode=edit` は管理者） | `src/articles.ts` の `articleRead` |
| `PATCH /api/v1/articles/{uuid}` | 更新 | 管理者 | `src/articles.ts` の `articleSave` |
| `POST /api/v1/articles/{uuid}/feedback` | 更新 | 公開記事を閲覧できるログイン利用者 | `src/articles.ts` の `articleFeedback` |
| `GET /api/v1/users` | 照会 | 管理者 | `src/directory.ts` の `userList` |
| `POST /api/v1/users` | 更新 | 管理者 | `src/directory.ts` の `userCreate` |
| `GET /api/v1/users/{directory}` | 照会 | 管理者 | `src/directory.ts` の `userRead` |
| `PATCH /api/v1/users/{directory}` | 更新 | 管理者 | `src/directory.ts` の `userUpdate` |
| `GET /api/v1/users/{directory}/impact` | 照会 | 管理者 | `src/directory.ts` の `userImpact` |
| `PUT /api/v1/users/{directory}/identity` | 更新 | 会社OIDC設定がある会社の管理者（SCIM 管理の利用者は 409） | `src/directory.ts` の `userIdentityUpdate` |
| `GET /api/v1/groups` | 照会 | 管理者 | `src/directory.ts` の `groupList` |
| `POST /api/v1/groups` | 更新 | 管理者 | `src/directory.ts` の `groupCreate` |
| `GET /api/v1/groups/{directory}` | 照会 | 管理者 | `src/directory.ts` の `groupRead` |
| `PATCH /api/v1/groups/{directory}` | 更新 | 管理者 | `src/directory.ts` の `groupUpdate` |
| `GET /api/v1/groups/{directory}/impact` | 照会 | 管理者 | `src/directory.ts` の `groupImpact` |
| `GET /api/v1/departments` | 照会 | 管理者 | `src/directory.ts` の `departmentList` |
| `POST /api/v1/departments` | 更新 | 管理者 | `src/directory.ts` の `departmentCreate` |
| `GET /api/v1/departments/{directory}` | 照会 | 管理者 | `src/directory.ts` の `departmentRead` |
| `PATCH /api/v1/departments/{directory}` | 更新 | 管理者 | `src/directory.ts` の `departmentUpdate` |
| `POST /api/v1/assets/{uuid}/lifecycle` | 更新 | 会社別環境で資産の担当グループに所属する担当者・管理者（依頼者を除く） | `src/asset-lifecycle.ts` の `moveDevice` |
| `POST /api/v1/tickets/{uuid}/equipment` | 更新 | 会社別デモの対象申請の依頼者本人（受領）または対象チケットの担当グループの担当者・管理者（受領以外） | `src/equipment-loans.ts` の `moveEquipment` |
| `POST /api/v1/tickets/{uuid}/device-work` | 更新 | 会社別デモで対象チケット（helpdesk）を担当する担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/device-work.ts` の `runDevice` |
| `POST /api/v1/tickets/{uuid}/contract-work` | 更新 | 会社の委託者連携が有効な時に対象チケット（platform）を担当する担当者・管理者（依頼者・承認専任者・監査者を除く） | `src/contractor-work.ts` の `runContract` |
| `GET /api/v1/desk/queues` | 照会 | 依頼者（自分の件数のみ・グループ一覧は空）・担当者（所属グループ）・管理者（全グループ） | `src/desk-tickets.ts` の `deskQueues` |
| `GET /api/v1/desk/labels` | 照会 | 担当者・管理者 | `src/desk-labels.ts` の `labelList` |
| `POST /api/v1/desk/labels` | 更新 | 担当者・管理者 | `src/desk-labels.ts` の `labelCreate` |
| `GET /api/v1/desk/article-drafts` | 照会 | 自分が作成した下書きを持つ担当者・管理者 | `src/desk-articles.ts` の `draftList` |
| `POST /api/v1/desk/article-drafts` | 更新 | 担当者・管理者（下書きの作成者） | `src/desk-articles.ts` の `draftSave` |
| `GET /api/v1/desk/article-drafts/{uuid}` | 照会 | 下書きの作成者またはレビュー担当者（担当者・管理者。更新は作成者本人） | `src/desk-articles.ts` の `draftRead` |
| `PATCH /api/v1/desk/article-drafts/{uuid}` | 更新 | 下書きの作成者またはレビュー担当者（担当者・管理者。更新は作成者本人） | `src/desk-articles.ts` の `draftSave` |
| `POST /api/v1/desk/article-drafts/{uuid}/submit` | 更新 | 下書きの作成者本人（担当者・管理者） | `src/desk-articles.ts` の `draftSubmit` |
| `POST /api/v1/desk/article-drafts/{uuid}/review` | 更新 | その下書きのレビュー担当者（担当者・管理者） | `src/desk-articles.ts` の `draftReview` |
| `GET /api/v1/desk/article-reviews` | 照会 | レビュー担当に指名された担当者・管理者 | `src/desk-articles.ts` の `reviewQueue` |
| `GET /api/v1/desk/reviewers` | 照会 | 担当者・管理者（候補は自分以外の有効な担当者・管理者） | `src/desk-articles.ts` の `reviewerOptions` |
| `POST /api/v1/desk/article-reviews/{uuid}` | 更新 | その下書きのレビュー担当者（担当者・管理者） | `src/desk-articles.ts` の `draftReview` |
| `GET /api/v1/desk/articles/{anyId}/versions/{anyId}` | 照会 | 記事の公開範囲に当たるログイン利用者（公開版、または管理者・その版を引用した返信を閲覧できる依頼者・担当者） | `src/desk-articles.ts` の `articleVersionRead` |
| `GET /api/v1/tickets/{uuid}/handover` | 照会 | 対象の未完了チケットを担当する担当グループの担当者・管理者（会社の intake 有効時。承認専任者を除く） | `src/ticket-transfer.ts` の `handoverOptions` |
| `POST /api/v1/tickets/{uuid}/handover` | 更新 | 対象の未完了チケットを担当する担当グループの担当者・管理者（会社の intake 有効時。承認専任者を除く） | `src/ticket-transfer.ts` の `handover` |
| `GET /api/v1/tickets/{uuid}/related` | 照会 | 統合されていないチケットを担当する担当グループの担当者・管理者（候補も同じ担当権限と未統合の条件。会社の intake 有効時。承認専任者を除く） | `src/ticket-transfer.ts` の `relatedCandidates` |
| `POST /api/v1/tickets/{uuid}/related` | 更新 | 統合されていないチケットを担当する担当グループの担当者・管理者（関連先も同じ担当権限と未統合の条件。会社の intake 有効時。承認専任者を除く） | `src/ticket-transfer.ts` の `updateRelation` |
| `DELETE /api/v1/tickets/{uuid}/related` | 更新 | 管理者（対象と関連先が統合されていないこと。会社の intake 有効時） | `src/ticket-transfer.ts` の `updateRelation` |
| `POST /api/v1/tickets/{uuid}/accept` | 更新 | 対象チケットの担当グループに所属する担当者・管理者 | `src/desk-tickets.ts` の `ticketAccept` |
| `POST /api/v1/tickets/{uuid}/resolution` | 更新 | 対象チケットの依頼者本人 | `src/desk-tickets.ts` の `ticketResolution` |
| `PATCH /api/v1/tickets/{uuid}/labels` | 更新 | 対象チケットの担当グループに所属する担当者・管理者（対象チケットを見せない担当者には 404） | `src/desk-labels.ts` の `ticketLabelsUpdate` |
| `GET /api/v1/tickets/{uuid}/merge-records` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/desk-merge-records.ts` の `ticketMergeRecords` |
| `GET /api/v1/tickets/{uuid}/merge` | 照会 | 統合元と統合先の両方を担当する担当グループの担当者・管理者 | `src/desk-tickets.ts` の `mergePreview` |
| `POST /api/v1/tickets/{uuid}/merge` | 更新 | 統合元と統合先の両方を担当する担当グループの担当者・管理者 | `src/desk-tickets.ts` の `mergeConfirm` |
| `POST /api/v1/tickets/{uuid}/article-draft` | 更新 | 解決済みチケットを担当する担当グループの担当者・管理者 | `src/desk-articles.ts` の `articleDraftFromTicket` |
| `GET /api/v1/notification-preferences` | 照会 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesRead` |
| `PATCH /api/v1/notification-preferences` | 更新 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesUpdate` |
| `POST /api/v1/notification-preferences` | 更新 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesUpdate` |
| `GET /api/v1/me/notification-preferences` | 照会 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesRead` |
| `PATCH /api/v1/me/notification-preferences` | 更新 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesUpdate` |
| `POST /api/v1/me/notification-preferences` | 更新 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesUpdate` |
| `GET /api/v1/notification-destinations` | 照会 | ログイン利用者本人 | `src/delivery.ts` の `notificationPreferencesRead` |
| `GET /api/v1/deliveries` | 照会 | 管理者・通知先の利用者本人・対象チケットの担当グループの担当者・対象申請の上長または品目オーナー（閲覧できる配送だけ） | `src/delivery.ts` の `deliveryList` |
| `POST /api/v1/deliveries/process` | 更新 | 管理者（有効なローカルセッションを確認） | `src/delivery.ts` の `deliveryProcess` |
| `POST /api/v1/deliveries/events/{eventId}/retry` | 更新 | 管理者、対象イベントの通知先本人、対象チケットの担当グループに所属する担当者（調査アラートは管理者のみ） | `src/delivery.ts` の `deliveryEventRetry` |
| `GET /api/v1/deliveries/{uuid}` | 照会 | 管理者・通知先の利用者本人・対象チケットの担当グループの担当者・対象申請の上長または品目オーナー（閲覧できる配送だけ） | `src/delivery.ts` の `deliveryRead` |
| `GET /api/v1/deliveries/{uuid}/attempts` | 照会 | 管理者・通知先の利用者本人・対象チケットの担当グループの担当者・対象申請の上長または品目オーナー（閲覧できる配送だけ） | `src/delivery.ts` の `deliveryRead` |
| `POST /api/v1/deliveries/{uuid}/retry` | 更新 | 管理者・通知先の利用者本人・対象チケットの担当グループの担当者・対象申請の上長または品目オーナー（閲覧できる失敗・再試行待ちの配送だけ） | `src/delivery.ts` の `deliveryRetry` |
| `GET /api/v1/tickets/{uuid}/support-proposals` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/delivery.ts` の `ticketSupportProposals` |
| `POST /api/v1/support-proposals/{safeId}/adopt` | 更新 | 対象チケットの担当グループの担当者・管理者（承認・実行は対象チケットの依頼者を除く。対象チケットを見せない利用者には 404） | `src/delivery.ts` の `supportProposalAction` |
| `POST /api/v1/support-proposals/{safeId}/skip` | 更新 | 対象チケットの担当グループの担当者・管理者（承認・実行は対象チケットの依頼者を除く。対象チケットを見せない利用者には 404） | `src/delivery.ts` の `supportProposalAction` |
| `POST /api/v1/support-proposals/{safeId}/approve` | 更新 | 対象チケットの担当グループの担当者・管理者（承認・実行は対象チケットの依頼者を除く。採用した本人は承認できない。対象チケットを見せない利用者には 404） | `src/delivery.ts` の `supportProposalAction` |
| `POST /api/v1/support-proposals/{safeId}/execute` | 更新 | 対象チケットの担当グループの担当者・管理者（承認・実行は対象チケットの依頼者を除く。対象チケットを見せない利用者には 404） | `src/delivery.ts` の `supportProposalAction` |
| `GET /api/v1/tickets/{uuid}/work-jobs` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/delivery.ts` の `ticketWorkJobs` |
| `POST /api/v1/tickets/{anyId}/work-jobs` | 更新 | 対象チケットの担当グループに所属する担当者・管理者 | `src/delivery.ts` の `workJobCreate` |
| `GET /api/v1/work-jobs` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/delivery.ts` の `workJobList` |
| `GET /api/v1/work-jobs/{uuid}` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/delivery.ts` の `workJobRead` |
| `POST /api/v1/work-jobs/{uuid}/approve` | 更新 | 対象チケットの担当グループの担当者・管理者（作業の作成者・対象チケットの依頼者を除く） | `src/delivery.ts` の `workJobApprove` |
| `POST /api/v1/work-jobs/{anyId}/execute` | 更新 | 対象チケットの担当グループの担当者・管理者 | `src/delivery.ts` の `workJobExecute` |
| `POST /api/v1/work-jobs/{uuid}/retry` | 更新 | 対象チケットの担当グループの担当者・管理者 | `src/delivery.ts` の `workJobRetry` |
| `GET /api/v1/changes` | 照会 | 管理者・その変更の作成者・実施担当者・承認者・レビュー担当者・対象資産の担当グループに所属する担当者 | `src/changes.ts` の `changeList` |
| `POST /api/v1/changes` | 更新 | 担当者・管理者（閲覧できるチケットと管理できる資産の範囲。作成者・実施担当者・承認者・レビュー担当者の条件を満たす） | `src/changes.ts` の `changeCreate` |
| `GET /api/v1/changes/options` | 照会 | 担当者・管理者（閲覧できるチケット・資産の候補） | `src/changes.ts` の `changeOptions` |
| `GET /api/v1/changes/inbox` | 照会 | 担当者・管理者本人（管理者は `assignee` で他の担当者も指定可） | `src/changes.ts` の `changeInbox` |
| `GET /api/v1/changes/conflicts` | 照会 | 担当者・管理者（閲覧できる資産の競合だけ） | `src/changes.ts` の `changeConflicts` |
| `GET /api/v1/changes/{uuid}` | 照会 | 管理者・その変更の作成者・実施担当者・承認者・レビュー担当者・対象資産の担当グループに所属する担当者 | `src/changes.ts` の `changeRead` |
| `PATCH /api/v1/changes/{uuid}` | 更新 | 管理者・その変更の作成者または実施担当者 | `src/changes.ts` の `changeEdit` |
| `GET /api/v1/changes/{uuid}/audit` | 照会 | 管理者・その変更の作成者・実施担当者・承認者・レビュー担当者・対象資産の担当グループに所属する担当者 | `src/changes.ts` の `changeAudit` |
| `GET /api/v1/changes/{uuid}/impacts` | 照会 | 管理者・その変更の作成者・実施担当者・承認者・レビュー担当者・対象資産の担当グループに所属する担当者（閲覧できる資産の影響だけ） | `src/cmdb.ts` の `changeImpacts` |
| `POST /api/v1/changes/{uuid}/submit` | 更新 | 管理者・その変更の作成者または実施担当者 | `src/changes.ts` の `changeSubmit` |
| `POST /api/v1/changes/{uuid}/decision` | 更新 | その変更の承認者（作成者・実施担当者を除く担当者・管理者） | `src/changes.ts` の `changeDecision` |
| `POST /api/v1/changes/{uuid}/schedule` | 更新 | 管理者・その変更の作成者または実施担当者 | `src/changes.ts` の `changeSchedule` |
| `POST /api/v1/changes/{uuid}/start` | 更新 | 管理者・その変更の実施担当者 | `src/changes.ts` の `changeStart` |
| `POST /api/v1/changes/{uuid}/result` | 更新 | 管理者・その変更の実施担当者 | `src/changes.ts` の `changeResult` |
| `POST /api/v1/changes/{uuid}/backout` | 更新 | 管理者・その変更の実施担当者 | `src/changes.ts` の `changeBackout` |
| `POST /api/v1/changes/{uuid}/review` | 更新 | その変更の事後レビュー担当者（実施結果の記録者を除く担当者・管理者） | `src/changes.ts` の `changeReview` |
| `POST /api/v1/changes/{uuid}/cancel` | 更新 | 管理者・その変更の作成者または実施担当者 | `src/changes.ts` の `changeCancel` |
| `GET /api/v1/tickets/{uuid}/changes` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者（依頼者は空の一覧、担当者は閲覧できる変更だけ） | `src/changes.ts` の `ticketChanges` |
| `GET /api/v1/assets/{uuid}/changes` | 照会 | 資産の利用者本人・担当グループの担当者・管理者・関連チケットを閲覧できる人（依頼者は空の一覧、担当者は閲覧できる変更だけ） | `src/changes.ts` の `assetChanges` |
| `GET /api/v1/governance` | 照会 | 管理者、監査権限の付与を受けた利用者（監査者は付与期間内） | `src/governance.ts` の `overview` |
| `GET /api/v1/governance/status` | 照会 | ログイン利用者本人 | `src/governance.ts` の `auditorStatus` |
| `GET /api/v1/governance/auditors` | 照会 | 管理者、監査権限の付与を受けた利用者（監査者は付与期間内） | `src/governance.ts` の `grantList` |
| `POST /api/v1/governance/auditors` | 更新 | 管理者（監査者を除く） | `src/governance.ts` の `grantAuditor` |
| `POST /api/v1/governance/auditors/{anyId}/revoke` | 更新 | 管理者（監査者を除く） | `src/governance.ts` の `revokeAuditor` |
| `GET /api/v1/governance/reviews` | 照会 | 管理者、監査者（付与期間内）、その棚卸しの監督者または作成者（依頼者を除く） | `src/governance.ts` の `reviewList` |
| `POST /api/v1/governance/reviews` | 更新 | 管理者（監査者を除く） | `src/governance.ts` の `reviewCreate` |
| `GET /api/v1/governance/reviews/{uuid}` | 照会 | 管理者、監査者（付与期間内）、その棚卸しの監督者または作成者（対象を見せない利用者には 404） | `src/governance.ts` の `reviewDetail` |
| `POST /api/v1/governance/reviews/{uuid}/snapshot` | 更新 | 管理者（監査者を除く） | `src/governance.ts` の `reviewSnapshot` |
| `POST /api/v1/governance/reviews/{uuid}/decisions` | 更新 | その棚卸しの監督者（対象者本人を除く。対象を見せない利用者には 404、見られるが監督者でない人には管理者を含め 403 `REVIEW_SUPERVISOR_REQUIRED`。監査者の書き込みは共通の確認で 403） | `src/governance.ts` の `reviewDecision` |
| `POST /api/v1/governance/reviews/{uuid}/complete` | 更新 | その棚卸しの監督者（対象者本人を除く。対象を見せない利用者には 404、見られるが監督者でない人には管理者を含め 403 `REVIEW_SUPERVISOR_REQUIRED`。監査者の書き込みは共通の確認で 403） | `src/governance.ts` の `reviewComplete` |
| `POST /api/v1/governance/reviews/{uuid}/cancel` | 更新 | 取消はその棚卸しの監督者または管理者（対象を見せない利用者には 404、見られるが監督者でも管理者でもない人には 403 `REVIEW_SUPERVISOR_REQUIRED`。監査者の書き込みは共通の確認で 403） | `src/governance.ts` の `reviewCancel` |
| `GET /api/v1/governance/retention` | 照会 | 管理者、監査権限の付与を受けた利用者（監査者は付与期間内） | `src/governance.ts` の `retentionReport` |
| `POST /api/v1/retention/scan` | 更新 | 管理者（監査者を除く。`automatic` は任意の真偽値） | `src/retention.ts` の `retentionScan` |
| `GET /api/v1/governance/restore` | 照会 | 管理者、監査権限の付与を受けた利用者（監査者は付与期間内） | `src/governance.ts` の `restoreOverview` |
| `POST /api/v1/governance/restore/verify` | 更新 | 管理者（監査者を除く） | `src/governance.ts` の `restoreVerify` |
| `GET /api/v1/governance/external-returns` | 照会 | 会社別環境の管理者、監査権限の付与を受けた利用者（監査者は付与期間内） | `src/governance.ts` の `externalReturns` |
| `GET /api/v1/governance/external-stops` | 照会 | 管理者、監査権限の付与を受けた利用者（監査者は付与期間内） | `src/governance.ts` の `externalStopsRead` |
| `PUT /api/v1/governance/external-stops` | 更新 | 管理者（監査者を除く） | `src/governance.ts` の `externalStopSet` |
| `GET /api/v1/restore-reports` | 照会 | 管理者 | `src/restore-report.ts` の `restoreReportList` |
| `GET /api/v1/restore-reports/{uuid}` | 照会 | 管理者 | `src/restore-report.ts` の `restoreReportRead` |
| `GET /api/v1/catalog-designer` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerList` |
| `POST /api/v1/catalog-designer` | 更新 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerCreate` |
| `GET /api/v1/catalog-designer/options` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerOptions` |
| `GET /api/v1/catalog-designer/{item}` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerRead` |
| `PUT /api/v1/catalog-designer/{item}/draft` | 更新 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerSaveDraft` |
| `DELETE /api/v1/catalog-designer/{item}/draft` | 更新 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerDiscardDraft` |
| `POST /api/v1/catalog-designer/{item}/preview` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerPreview` |
| `POST /api/v1/catalog-designer/{item}/validate` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerValidate` |
| `POST /api/v1/catalog-designer/{item}/publish` | 更新 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerPublish` |
| `POST /api/v1/catalog-designer/{item}/restore` | 更新 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerRestore` |
| `GET /api/v1/catalog-designer/{item}/revisions` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerRevisions` |
| `GET /api/v1/catalog-designer/{item}/diff` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerDiff` |
| `GET /api/v1/catalog-designer/{item}/revisions/{number}` | 照会 | 管理者 | `src/catalog-publication.ts` の `catalogDesignerRevision` |
| `GET /api/v1/inbox` | 照会 | ログイン利用者本人 | `src/inbox.ts` の `inboxList` |
| `POST /api/v1/inbox/read` | 更新 | ログイン利用者本人 | `src/inbox.ts` の `inboxRead` |
| `GET /api/v1/approval-delegations` | 照会 | ログイン利用者本人（管理者は `userId` で他の利用者も指定可） | `src/workflow-runtime.ts` の `approvalDelegationList` |
| `POST /api/v1/approval-delegations` | 更新 | 有効な担当者・管理者本人（委任者。監査者を除く） | `src/workflow-runtime.ts` の `approvalDelegationCreate` |
| `GET /api/v1/approval-delegations/options` | 照会 | ログイン利用者（代理先の候補は有効な担当者・管理者） | `src/workflow-runtime.ts` の `approvalDelegationOptions` |
| `POST /api/v1/approval-delegations/{uuid}/cancel` | 更新 | 取消できるのは委任者本人または管理者。委任者本人・代理者・管理者は対象を見られ、管理者でない代理者には 403、それ以外には 404、監査者の書き込みは共通の確認で 403 | `src/workflow-runtime.ts` の `approvalDelegationCancel` |
| `GET /api/v1/automation/draflow` | 照会 | 会社の管理者（監査者を除く） | `src/draflow.ts` の `draflowRoute` |
| `POST /api/v1/automation/draflow/scan` | 更新 | 会社の管理者（監査者を除く） | `src/draflow.ts` の `draflowRoute` |
| `POST /api/v1/automation/draflow/save` | 更新 | 会社の管理者（監査者を除く） | `src/draflow.ts` の `draflowRoute` |
| `POST /api/v1/automation/draflow/publish` | 更新 | 会社の管理者（監査者を除く） | `src/draflow.ts` の `draflowRoute` |
| `POST /api/v1/automation/draflow/restore` | 更新 | 会社の管理者（監査者を除く） | `src/draflow.ts` の `draflowRoute` |
| `POST /api/v1/automation/draflow/pause` | 更新 | 会社の管理者（監査者を除く） | `src/draflow.ts` の `draflowRoute` |
| `GET /api/v1/automation` | 照会 | 管理者 | `src/automation.ts` の `automationRead` |
| `PUT /api/v1/automation/draft` | 更新 | 管理者 | `src/automation.ts` の `automationDraftUpdate` |
| `POST /api/v1/automation/publish` | 更新 | 管理者 | `src/automation.ts` の `automationPublish` |
| `GET /api/v1/automation/preview` | 照会 | 管理者 | `src/automation.ts` の `automationPreview` |
| `POST /api/v1/automation/scan` | 更新 | 管理者 | `src/automation.ts` の `automationScan` |
| `GET /api/v1/reply-templates` | 照会 | 担当者・管理者（閲覧できる個人・所属グループ・全社のテンプレート） | `src/reply-templates.ts` の `replyTemplateList` |
| `POST /api/v1/reply-templates` | 更新 | 担当者・管理者（個人は本人、グループは所属グループの担当者、全社は管理者） | `src/reply-templates.ts` の `replyTemplateCreate` |
| `GET /api/v1/reply-templates/stale` | 照会 | 管理者 | `src/reply-templates.ts` の `replyTemplateStale` |
| `GET /api/v1/reply-templates/{uuid36}` | 照会 | テンプレートを閲覧できる担当者・管理者（個人は本人、グループは所属者・管理者、全社は担当者・管理者） | `src/reply-templates.ts` の `replyTemplateRead` |
| `PATCH /api/v1/reply-templates/{uuid36}` | 更新 | 個人テンプレートの本人、グループテンプレートの所属グループ担当者、全社テンプレートの管理者 | `src/reply-templates.ts` の `replyTemplateUpdate` |
| `GET /api/v1/reply-templates/{uuid36}/insert` | 照会 | 対象チケットを担当する担当グループの担当者・管理者（テンプレートを閲覧できる人） | `src/reply-templates.ts` の `replyTemplateInsert` |
| `GET /api/v1/fulfillment-templates` | 照会 | 管理者 | `src/fulfillment.ts` の `fulfillmentTemplateList` |
| `GET /api/v1/fulfillment-templates/{item}` | 照会 | 管理者 | `src/fulfillment.ts` の `fulfillmentTemplateRead` |
| `PUT /api/v1/fulfillment-templates/{item}` | 更新 | 管理者 | `src/fulfillment.ts` の `fulfillmentTemplateSave` |
| `GET /api/v1/licenses` | 照会 | 担当者・管理者 | `src/licenses.ts` の `licenseList` |
| `POST /api/v1/licenses` | 更新 | 指定グループに所属する担当者・管理者 | `src/licenses.ts` の `licenseCreate` |
| `GET /api/v1/licenses/{uuid36}` | 照会 | 担当者・管理者 | `src/licenses.ts` の `licenseRead` |
| `PATCH /api/v1/licenses/{uuid36}` | 更新 | ライセンスの担当グループに所属する担当者・管理者 | `src/licenses.ts` の `licenseUpdate` |
| `POST /api/v1/licenses/{uuid36}/seats` | 更新 | ライセンスの担当グループに所属する担当者・管理者 | `src/licenses.ts` の `licenseAssign` |
| `POST /api/v1/licenses/{uuid36}/seats/{uuid36}/release` | 更新 | ライセンスの担当グループに所属する担当者・管理者 | `src/licenses.ts` の `licenseRelease` |
| `GET /api/v1/outages` | 照会 | 依頼者（公開分のみ）・担当者・管理者（全件） | `src/outages.ts` の `outageList` |
| `POST /api/v1/outages` | 更新 | 指定グループに所属する担当者・管理者 | `src/outages.ts` の `outageCreate` |
| `GET /api/v1/outages/{uuid36}` | 照会 | 依頼者（公開分のみ）・担当者・管理者（全件） | `src/outages.ts` の `outageRead` |
| `PATCH /api/v1/outages/{uuid36}` | 更新 | お知らせの担当グループに所属する担当者・管理者 | `src/outages.ts` の `outageUpdate` |
| `POST /api/v1/outages/{uuid36}/updates` | 更新 | お知らせの担当グループに所属する担当者・管理者 | `src/outages.ts` の `outagePost` |
| `POST /api/v1/outages/{uuid36}/tickets` | 更新 | お知らせの担当グループに所属する担当者・管理者 | `src/outages.ts` の `outageLink` |
| `POST /api/v1/outages/{uuid36}/report` | 更新 | 公開中の未解決お知らせを閲覧できるログイン利用者（同じ障害の報告は1人1回） | `src/outages.ts` の `outageReport` |
| `POST /api/v1/outages/{uuid36}/tickets/{uuid36}/unlink` | 更新 | お知らせの担当グループに所属する担当者・管理者（会社別環境では管理者のみ、会社の設定がない環境では担当者も可） | `src/outages.ts` の `outageUnlink` |
| `GET /api/v1/schedules` | 照会 | 担当者・管理者 | `src/schedules.ts` の `scheduleList` |
| `POST /api/v1/schedules` | 更新 | 指定グループに所属する担当者・管理者 | `src/schedules.ts` の `scheduleCreate` |
| `POST /api/v1/schedules/scan` | 更新 | 管理者 | `src/schedules.ts` の `scheduleScan` |
| `GET /api/v1/schedules/{uuid}` | 照会 | 担当者・管理者 | `src/schedules.ts` の `scheduleRead` |
| `PATCH /api/v1/schedules/{anyId}` | 更新 | 定期起票の担当グループに所属する担当者・管理者 | `src/schedules.ts` の `scheduleUpdate` |
| `POST /api/v1/schedules/{anyId}/run` | 更新 | 定期起票の担当グループに所属する担当者・管理者 | `src/schedules.ts` の `scheduleRunNow` |
| `GET /api/v1/absences` | 照会 | 担当者・管理者 | `src/absences.ts` の `absenceList` |
| `POST /api/v1/absences` | 更新 | 担当者本人（自分の分）・管理者（他人分） | `src/absences.ts` の `absenceCreate` |
| `POST /api/v1/absences/scan` | 更新 | 管理者 | `src/absences.ts` の `absenceScan` |
| `GET /api/v1/absences/{uuid}` | 照会 | 担当者・管理者 | `src/absences.ts` の `absenceRead` |
| `POST /api/v1/absences/{anyId}/cancel` | 更新 | 対象の担当者本人・登録者・管理者 | `src/absences.ts` の `absenceCancel` |
| `GET /api/v1/oncall` | 照会 | 担当者・管理者 | `src/absences.ts` の `oncallList` |
| `PUT /api/v1/oncall/{directory}` | 更新 | 対象グループの管理者またはグループに所属する担当者 | `src/absences.ts` の `oncallSave` |
| `POST /api/v1/tickets/{uuid}/survey` | 更新 | 対象チケットの依頼者本人（解決後30日以内・未回答） | `src/surveys.ts` の `surveyAnswer` |
| `GET /api/v1/reports/monthly` | 照会 | 担当者・管理者（会社環境では監査者を除く。管理者は全社、担当者は閲覧できるチケットだけ） | `src/surveys.ts` の `monthlyRead` |
| `POST /api/v1/reports/monthly` | 更新 | 管理者 | `src/surveys.ts` の `monthlyCreate` |
| `POST /api/v1/reports/monthly/retry` | 更新 | 会社別環境の管理者 | `src/surveys.ts` の `retryMonthly` |
| `POST /api/v1/reports/monthly/scan` | 更新 | 管理者 | `src/surveys.ts` の `monthlyScan` |
| `GET /api/v1/reports/monthly/recipients` | 照会 | 管理者（監査者を除く） | `src/surveys.ts` の `recipientList` |
| `PUT /api/v1/reports/monthly/recipients/{directory}` | 更新 | 管理者 | `src/surveys.ts` の `recipientSave` |
| `GET /api/v1/assets` | 照会 | 資産の利用者本人・担当グループの担当者・管理者・関連チケットを閲覧できる人 | `src/assets.ts` の `assetList` |
| `POST /api/v1/assets` | 更新 | 対象グループに所属する担当者・管理者 | `src/assets.ts` の `assetCreate` |
| `GET /api/v1/assets/summary` | 照会 | ログイン利用者（閲覧できる資産だけを集計） | `src/assets.ts` の `assetSummary` |
| `GET /api/v1/assets/options` | 照会 | 担当者・管理者（所属グループと閲覧できる資産・利用者の候補） | `src/assets.ts` の `assetOptions` |
| `GET /api/v1/assets/suggest` | 照会 | ログイン利用者（閲覧できる資産の候補。`assignable=1` は管理者） | `src/assets.ts` の `assetSuggest` |
| `GET /api/v1/assets/renewals` | 照会 | 管理者、または対象グループに所属する担当者（監査者を除く） | `src/asset-contracts.ts` の `assetRenewals` |
| `POST /api/v1/assets/import` | 更新 | 担当者・管理者（取り込む全行の担当グループを管理できる人） | `src/assets.ts` の `assetImport` |
| `POST /api/v1/assets/import/preview` | 照会 | 担当者・管理者（管理できる担当グループの行だけ検証） | `src/assets.ts` の `assetImportPreview` |
| `GET /api/v1/assets/{uuid}` | 照会 | 資産の利用者本人・担当グループの担当者・管理者・関連チケットを閲覧できる人 | `src/assets.ts` の `assetRead` |
| `PATCH /api/v1/assets/{uuid}` | 更新 | 資産の担当グループに所属する担当者・管理者 | `src/assets.ts` の `assetUpdate` |
| `GET /api/v1/assets/{uuid}/contracts` | 照会 | 管理者、または対象資産の担当グループに所属する担当者（監査者を除く） | `src/asset-contracts.ts` の `assetContracts` |
| `POST /api/v1/assets/{uuid}/contracts` | 更新 | 管理者、または対象資産の担当グループに所属する担当者（監査者を除く） | `src/asset-contracts.ts` の `assetContractCreate` |
| `PATCH /api/v1/assets/{uuid}/contracts/{uuid}` | 更新 | 管理者、または対象資産の担当グループに所属する担当者（監査者を除く） | `src/asset-contracts.ts` の `assetContractUpdate` |
| `GET /api/v1/assets/{uuid}/relations` | 照会 | 資産の利用者本人・担当グループの担当者・管理者・関連チケットを閲覧できる人 | `src/cmdb.ts` の `assetRelations` |
| `POST /api/v1/assets/{uuid}/relations` | 更新 | 資産の担当グループに所属する担当者・管理者 | `src/cmdb.ts` の `assetRelationCreate` |
| `DELETE /api/v1/assets/{uuid}/relations` | 更新 | 資産の担当グループに所属する担当者・管理者（会社別環境では管理者のみ、会社の設定がない環境では担当者も可） | `src/cmdb.ts` の `assetRelationUnlink` |
| `POST /api/v1/assets/{uuid}/relations/unlink` | 更新 | 資産の担当グループに所属する担当者・管理者（会社別環境では管理者のみ、会社の設定がない環境では担当者も可） | `src/cmdb.ts` の `assetRelationUnlink` |
| `POST /api/v1/assets/{uuid}/assign` | 更新 | 資産の担当グループに所属する担当者・管理者 | `src/assets.ts` の `assetAssign` |
| `POST /api/v1/assets/{uuid}/assignment` | 更新 | 資産の担当グループに所属する担当者・管理者 | `src/assets.ts` の `assetAssign` |
| `POST /api/v1/assets/{uuid}/tickets` | 更新 | 資産の担当グループに所属する担当者・管理者 | `src/assets.ts` の `assetLinkTicket` |
| `POST /api/v1/assets/{uuid}/tickets/unlink` | 更新 | 資産の担当グループに所属する担当者・管理者（会社別環境では管理者のみ、会社の設定がない環境では担当者も可） | `src/assets.ts` の `assetUnlinkTicket` |
| `POST /api/v1/assets/{uuid}/unlink` | 更新 | 資産の担当グループに所属する担当者・管理者（会社別環境では管理者のみ、会社の設定がない環境では担当者も可） | `src/assets.ts` の `assetUnlinkTicket` |
| `GET /api/v1/tickets/{uuid}/assets` | 照会 | チケットと資産の両方を閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/assets.ts` の `ticketAssets` |
| `GET /api/v1/tickets/{uuid}/sla` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/ticket-sla.ts` の `ticketSlaRead` |
| `GET /api/v1/tickets/{uuid}/automation` | 照会 | 対象チケットの担当グループに所属する担当者・管理者 | `src/automation.ts` の `ticketAutomationRuns` |
| `POST /api/v1/tickets/{uuid}/route` | 更新 | 対象チケットの担当グループに所属する担当者・管理者 | `src/ticket-sla.ts` の `routeTicketByCategory` |
| `POST /api/v1/tickets/{uuid}/sla` | 更新 | 対象チケットを閲覧できる担当グループの担当者・管理者（監査者を除く） | `src/ticket-sla.ts` の `ticketSlaTicketAlertScan` |
| `POST /api/v1/tickets/{uuid}/sla/alerts` | 更新 | 対象チケットを閲覧できる担当グループの担当者・管理者（監査者を除く） | `src/ticket-sla.ts` の `ticketSlaTicketAlertScan` |
| `POST /api/v1/tickets/{uuid}/sla/alerts/scan` | 更新 | 対象チケットを閲覧できる担当グループの担当者・管理者（監査者を除く） | `src/ticket-sla.ts` の `ticketSlaTicketAlertScan` |
| `GET /api/v1/sla/alerts` | 照会 | チケットを閲覧できる依頼者本人・担当グループの担当者・管理者 | `src/ticket-sla.ts` の `ticketSlaAlerts` |
| `POST /api/v1/sla/alerts/scan` | 更新 | 担当者・管理者（担当者は閲覧できる担当グループのチケットだけ） | `src/ticket-sla.ts` の `ticketSlaAlertScan` |
| `GET /api/v1/sla/settings` | 照会 | ログイン利用者 | `src/ticket-sla.ts` の `ticketSlaSettingsRead` |
| `PATCH /api/v1/sla/settings` | 更新 | 管理者 | `src/ticket-sla.ts` の `ticketSlaSettingsUpdate` |
| `PATCH /api/v1/sla/policies/{slaPolicy}` | 更新 | 管理者 | `src/ticket-sla.ts` の `ticketSlaPolicyUpdate` |
| `GET /api/v1/sla/routes/{category}` | 照会 | ログイン利用者 | `src/ticket-sla.ts` の `ticketCategoryRouteRead` |
| `PATCH /api/v1/sla/routes/{category}` | 更新 | 管理者 | `src/ticket-sla.ts` の `ticketSlaRouteUpdate` |
| `GET /api/v1/integrations` | 照会 | 管理者（①の会社未設定環境のみ） | `src/integrations/dashboard.ts` の `integrationDashboard` |
| `PATCH /api/v1/integrations/connections/{source}` | 更新 | 管理者（①のみ） | `src/integrations/dashboard.ts` の `integrationConnectionUpdate` |
| `POST /api/v1/integrations/tests` | 更新 | 管理者（①のみ） | `src/integrations/tests.ts` の `runIntegrationContractTests` |
| `POST /api/v1/integrations/tests/{source}` | 更新 | 管理者（①のみ） | `src/integrations/tests.ts` の `runIntegrationContractTests` |
| `POST /api/v1/integrations/scim/{source}/sync` | 更新 | 管理者（①のみ） | `src/integrations/scim.ts` の `scimSync` |
| `POST /api/v1/integrations/email/inbound` | 更新 | 管理者（①のみ） | `src/integrations/email.ts` の `inboundEmail` |
| `GET /api/v1/integrations/chat/threads` | 照会 | 管理者（①のみ） | `src/integrations/chat.ts` の `chatThreads` |
| `GET /api/v1/integrations/deliveries` | 照会 | 管理者（①のみ） | `src/integrations/messaging.ts` の `integrationDeliveries` |
| `POST /api/v1/integrations/deliveries/process` | 更新 | 管理者（①のみ） | `src/integrations/messaging.ts` の `processIntegrationDelivery` |
| `POST /api/v1/integrations/deliveries/{uuid}/retry` | 更新 | 管理者（①のみ） | `src/integrations/messaging.ts` の `integrationDeliveryRetry` |
| `GET /api/v1/integrations/jobs` | 照会 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobs` |
| `POST /api/v1/integrations/jobs` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `processIntegrationJobs` |
| `GET /api/v1/integrations/okta/jobs` | 照会 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobs` |
| `POST /api/v1/integrations/okta/jobs` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobCreate` |
| `GET /api/v1/integrations/entra/jobs` | 照会 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobs` |
| `POST /api/v1/integrations/entra/jobs` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobCreate` |
| `GET /api/v1/integrations/asset-sync/jobs` | 照会 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobs` |
| `POST /api/v1/integrations/asset-sync/jobs` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobCreate` |
| `POST /api/v1/integrations/jobs/{uuid}/retry` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `integrationJobRetry` |
| `POST /api/v1/integrations/okta/jobs/process` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `processIntegrationJobs` |
| `POST /api/v1/integrations/entra/jobs/process` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `processIntegrationJobs` |
| `POST /api/v1/integrations/asset-sync/jobs/process` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `processIntegrationJobs` |
| `POST /api/v1/integrations/jobs/process` | 更新 | 管理者（①のみ） | `src/integrations/workforce.ts` の `processIntegrationJobs` |
| `GET /api/v1/integrations/ai/preferences` | 照会 | ログイン利用者本人（①のみ） | `src/integrations/ai.ts` の `aiPreferencesRead` |
| `PATCH /api/v1/integrations/ai/preferences` | 更新 | ログイン利用者本人（①のみ） | `src/integrations/ai.ts` の `aiPreferencesUpdate` |
| `POST /api/v1/integrations/ai/search` | 照会 | AI 検索を有効にしたログイン利用者本人（①のみ） | `src/integrations/ai.ts` の `aiSearch` |
| `POST /api/v1/integrations/idp/assertions` | 更新 | 管理者（①のみ） | `src/integrations/idp.ts` の `idpIssueAssertion` |

### SCIMの鍵（`scim-key`）

会社の SCIM 設定がある時だけ使える SCIM 2.0 の入口です。Bearer の鍵を毎回照合し、失敗回数を60秒に10件まで数えます。会社・経路・利用者の権限は URL や本文から選びません。

- 使える環境: 会社に SCIM を設定した②③（④⑤は未提供）
- 共通の確認: 会社に SCIM が設定されていること、Bearer の鍵、60秒に10件までの認証失敗制限、SCIM 形式のエラー。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /api/v1/scim/v2/ServiceProviderConfig` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/ResourceTypes` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/ResourceTypes/{scimRest}` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/Schemas` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/Schemas/{scimRest}` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/Users` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `POST /api/v1/scim/v2/Users` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/Users/{scim}` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `PUT /api/v1/scim/v2/Users/{scim}` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `PATCH /api/v1/scim/v2/Users/{scim}` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `DELETE /api/v1/scim/v2/Users/{scim}` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/Groups` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `POST /api/v1/scim/v2/Groups` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `GET /api/v1/scim/v2/Groups/{scim}` | 照会 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `PUT /api/v1/scim/v2/Groups/{scim}` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `PATCH /api/v1/scim/v2/Groups/{scim}` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |
| `DELETE /api/v1/scim/v2/Groups/{scim}` | 更新 | 会社のSCIMの鍵を持つ連携元（②③） | `src/scim.ts` の `scimRoute` |

### 定時の鍵（`scheduler-key`）

会社の定時処理設定がある時だけ使える、定時の処理専用の入口です。Bearer の鍵と会社ヘッダーを毎回照合し、画面のログインや Cookie は使えません。認証失敗は60秒に10件まで数えます。

- 使える環境: 会社に `SURF_SCHEDULER` と鍵ファイルを設定した①②③と本番の設定（④⑤は未提供）
- 共通の確認: 会社に `SURF_SCHEDULER` があること、`Authorization: Bearer surf_job_v1_...`、`x-surf-runner-company` が会社IDと一致すること、Cookie がないこと、POST のみ、操作ID（`idempotency-key`）。本文は `{}`、`/api/v1/scheduled/deliveries` だけ `{"limit":1〜100}` を受け付け、自動実行の指定はサーバー側で付ける。ほかの経路へ同じ鍵を付けた要求は403。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `POST /api/v1/scheduled/sla-alerts` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/automation` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/draflow` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/schedules` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/absences` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/monthly-report` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/deliveries` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |
| `POST /api/v1/scheduled/retention` | 更新 | 会社の定時の鍵を持つランナー（①②③、本番の設定） | `src/scheduled.ts` の `scheduledRoute` |

- 定時の入口のうち `/api/v1/scheduled/automation` は、自動化の処理の後に、保存済みの外部AIによる自動返信・自動転送の未完了ジョブを、返信と転送を合わせて最大100件ずつ終了します（`src/assist-retirement.ts` の `retireExternalJobs`）。返信ジョブは `failed`/`unavailable`、転送ジョブは `failed`/`provider_disabled` にします。対話は、返信ジョブまたはその固定した返信方針が外部の場合だけ、対応する `asking`・`checking` を `human` にします。残りは次回以降の処理で終了します。ローカル判定のジョブと対話、終了済みのジョブ・対話は変更しません。

### 監視の鍵（`monitor-key`）

会社の監視設定がある時だけ使える、外部の監視ツールが状態を読む専用の入口です。Bearer の鍵と会社ヘッダーを毎回照合し、画面のログインや Cookie は使えません。認証失敗は60秒に10件まで数えます。

- 使える環境: 会社に `SURF_SCHEDULER` と `SURF_MONITOR` を設定した①②③と本番の設定（④⑤は未提供）
- 共通の確認: 会社に `SURF_MONITOR` と `SURF_SCHEDULER` があること、`Authorization: Bearer surf_mon_v1_...`、`x-surf-runner-company` が会社IDと一致すること、Cookie がないこと、GET のみ、照会パラメーターなし（定義外のクエリ名は 400 `INVALID_INPUT` にし、`access_events.reason_code='UNDEFINED_INPUT'` を記録する）。成功時は業務データも監査も書かない。ほかの経路へ同じ鍵を付けた要求は403。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /api/v1/monitoring/status` | 照会 | 会社の監視の鍵を持つ監視ツール（①②③、本番の設定） | `src/monitoring.ts` の `monitoringRoute` |

### 集計用の鍵（`report-key`）

会社の集計クライアント設定がある時に、状態別件数の集計だけを返します。

- 使える環境: 会社に集計クライアントを設定した②③（④⑤は未提供）
- 共通の確認: 会社に集計クライアントがあること、鍵、60秒の利用枠、集計の閲覧記録。成功は GET のみ。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /api/v1/external/summary` | 照会 | 会社の集計用の鍵を持つ連携元（②③） | `src/company.ts` の `externalSummary` |

### 外部クライアントの鍵（`external-key`）

会社の外部クライアント設定がある時に使う外部 API です。会社・クライアント・権限・利用枠を毎回確認し、本文や URL から会社を選びません。本人確認付き（`delegated`）はクライアントの鍵に加えて `X-Surf-Viewer` の確認ファイルが必要です。

- 使える環境: 会社に外部クライアントを設定した②③（④⑤は未提供。本人確認付きは②の会社別デモ）
- 共通の確認: 会社・クライアント・操作権限・利用枠、本人確認付きは確認ファイル、閲覧の監査。認証失敗は経路ごとに60秒に10件まで。外部の連携先の鍵の失敗は、`access_events` ではなく専用の記録に残す（案件・申請は `surf_case_reads`、提案は `surf_proposal_access`、下書き・品目は `surf_draft_access`）。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /api/v1/external/incidents` | 照会 | incident.read を持つ外部クライアント（②③。本人確認付きは確認ファイルも必要） | `src/external-cases.ts` の `externalCases` |
| `GET /api/v1/external/incidents/{uuid}` | 照会 | incident.read を持つ外部クライアント（②③。本人確認付きは確認ファイルも必要） | `src/external-cases.ts` の `externalCases` |
| `GET /api/v1/external/requests` | 照会 | request.read を持つ外部クライアント（②③。本人確認付きは確認ファイルも必要） | `src/external-cases.ts` の `externalCases` |
| `GET /api/v1/external/requests/{uuid}` | 照会 | request.read を持つ外部クライアント（②③。本人確認付きは確認ファイルも必要） | `src/external-cases.ts` の `externalCases` |
| `POST /api/v1/external/incident-proposals` | 更新 | proposal.create を持つ外部クライアント（②③。会社の proposals が open の時） | `src/incident-proposals.ts` の `externalProposals` |
| `GET /api/v1/external/incident-proposals` | 照会 | proposal.read を持つ外部クライアント（②③） | `src/incident-proposals.ts` の `externalProposals` |
| `GET /api/v1/external/incident-proposals/{uuid}` | 照会 | proposal.read を持つ外部クライアント（②③） | `src/incident-proposals.ts` の `externalProposals` |
| `GET /api/v1/external/catalog-items/{item}` | 照会 | catalog.read を持つ外部クライアント（②③。会社の下書き設定がある時） | `src/request-drafts.ts` の `externalDrafts` |
| `POST /api/v1/external/request-drafts` | 更新 | draft.create を持つ外部クライアント（②③。会社の下書き設定と許可された送信者の時） | `src/request-drafts.ts` の `externalDrafts` |
| `GET /api/v1/external/request-drafts` | 照会 | draft.read を持つ外部クライアント（②③。会社の下書き設定がある時） | `src/request-drafts.ts` の `externalDrafts` |
| `GET /api/v1/external/request-drafts/{uuid}` | 照会 | draft.read を持つ外部クライアント（②③。会社の下書き設定がある時） | `src/request-drafts.ts` の `externalDrafts` |

### 署名付きWebhook（`chat-signature`）

Slack / Teams の模擬イベントを受け取る入口です。Cookie と Origin は使わず、本文と時刻の署名を最初に確認します。

- 使える環境: ①だけ（会社別では `/api/v1/integrations/` が無効）
- 共通の確認: 署名鍵と時刻の許容範囲、本文の上限、同じイベントの再送は保存済みの結果を返す。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `POST /api/v1/integrations/{chatSource}/events` | 更新 | 署名鍵を持つSlack/Teams模擬イベント（①のみ） | `src/integrations/chat.ts` の `chatEventRoute` |

### 模擬IdPのアサーション（ログイン前）（`mock-idp-assertion`）

模擬 IdP が発行した使捨てのアサーションを、連携専用セッションに交換します。

- 使える環境: ①だけ（会社別では `/api/v1/integrations/` が無効）
- 共通の確認: ローカル限定のリダイレクト先、使捨てのアサーション、専用セッションは業務 API のセッションにならない。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `POST /api/v1/integrations/idp/exchange` | 更新 | 発行済みアサーションを持つ連携先（①のみ） | `src/integrations/idp.ts` の `idpExchange` |

### 模擬IdPの専用セッション（`mock-idp-session`）

模擬 IdP の連携専用セッションを Cookie または `X-Integration-Session` で確認します。

- 使える環境: ①だけ（会社別では `/api/v1/integrations/` が無効）
- 共通の確認: ローカル限定のリダイレクト先、使捨てのアサーション、専用セッションは業務 API のセッションにならない。

| METHOD 経路 | できること | 誰が使えるか | 権限を確かめる場所 |
|---|---|---|---|
| `GET /api/v1/integrations/idp/session` | 照会 | 模擬IdPの連携セッションを持つ連携先（①のみ） | `src/integrations/idp.ts` の `idpReadSession` |
| `POST /api/v1/integrations/idp/revoke` | 更新 | 模擬IdPの連携セッションを持つ連携先（①のみ） | `src/integrations/idp.ts` の `idpRevoke` |

## HTTP 以外の入口

### MCP（`local/case-mcp.mjs`）

- 使う相手: 会社別デモで本人確認ファイルを発行した利用者と、その利用者に許可された連携クライアント。
- 認証: 会社の `delegated` 外部クライアントの Bearer 鍵ファイルと、本人がログイン中に `POST /api/v1/case-viewers` で発行した確認ファイル（`surf_view_v1_...`、最長15分）の両方。ファイルは本人所有・権限0600に限定し、モデルや MCP の引数から身元・接続先を読まない。
- できること: 読み取り専用の単件2つと一覧2つ。一覧は HTTP と同じ条件・カーソル・値の検証で、業務データを書かない。標準出力は JSON のみ、ログは標準エラー。
- 使える環境: ②（会社別のデモ）で、会社に `caseClients` の `delegated` 設定と有効な鍵がある時だけ。③の `locked` では本人確認を発行しない。

| 道具 | 用途 | 使う HTTP の入口 |
|---|---|---|
| `get_incident` | 許可された Incident を1件取得（ID または externalRef） | `GET /api/v1/external/incidents/{uuid}` または `GET /api/v1/external/incidents` |
| `get_service_request` | 許可された申請を1件取得（ID または externalRef） | `GET /api/v1/external/requests/{uuid}` または `GET /api/v1/external/requests` |
| `list_incidents` | 許可された Incident の一覧（status・期間・limit・cursor） | `GET /api/v1/external/incidents` |
| `list_service_requests` | 許可された申請の一覧（status・期間・limit・cursor） | `GET /api/v1/external/requests` |

### 定時の処理（`local/delivery-runner.mjs`）

`local/start.mjs` が会社の `locked`・`oidc.disableLocalLogin`・`SURF_OPERATIONS_RUNNER` の停止を確認し、動く時だけ子プロセスとして起動します。既定は1回の起動直後に実行し、以降は同じ間隔で繰り返します。会社に `SURF_SCHEDULER` がある時は `SURF_SCHEDULER_KEY_FILE` の鍵を使い、ログインせずに `POST /api/v1/scheduled/*` を呼びます（子プロセスに渡すのは `SURF_COMPANY_ID` と `SURF_SCHEDULER_KEY_FILE` だけ）。`SURF_SCHEDULER` がない時は従来どおり `POST /api/v1/local/login` で入るローカル管理者（`--persona`、既定 `admin`）のセッションで、各要求に同じ Origin・操作ID・`x-surf-runner-company`（未指定は `-`）を付けます。鍵の方式では Cookie と Origin を付けず、認証の鍵と会社ヘッダーを付けます。

| 呼ぶ経路 | 何をするか | どの身分で動くか | 止まる条件・扱い | 間隔 |
|---|---|---|---|---|
| `POST /api/v1/local/login` | 鍵の方式では呼ばない。ローカル管理者のセッションを取る（401 の時に1回だけ再ログイン） | `--persona` のローカル利用者 | ログインできない・会社ヘッダー不一致はサイクルを止める | 起動時と401時 |
| `POST /api/v1/sla/alerts/scan`（鍵方式 `POST /api/v1/scheduled/sla-alerts`） | SLA の期限・未応答の通知を走査する | 取得中は管理者、鍵方式は `system-scheduler`（処理は `scanTicketSlaAlerts`。自動時は空振りを記録しない） | `--no-sla` で省略。500 は ProcessingError として記録して続行、その他は中断。鍵方式の401はその回を中断して次の間隔でファイルを読み直す | 既定60000ms（1000ms以上） |
| `POST /api/v1/automation/scan`（鍵方式 `POST /api/v1/scheduled/automation`） | 公開済み自動化ルールを時間経過チケットへ適用する | 管理者、鍵方式は `system-scheduler`。空振りは自動では記録しない | `--no-sla` で省略。500 は記録して続行。鍵方式の401は次の間隔で再試行 | 同上 |
| `POST /api/v1/automation/draflow/scan`（鍵方式 `POST /api/v1/scheduled/draflow`） | Draflow の遅延ジョブを処理する（従来は会社の `SURF_COMPANY_ID` がある時だけ呼ぶ） | 会社の管理者、鍵方式は `system-scheduler` | 会社がない時は呼ばない。500 は記録して続行。鍵方式の401は次の間隔で再試行 | 同上 |
| `POST /api/v1/schedules/scan`（鍵方式 `POST /api/v1/scheduled/schedules`） | 期限の来た定期起票・更新起票を起票する | 管理者、鍵方式は `system-scheduler`。空振りは自動では記録しない | `--no-sla` で省略。500 は記録して続行。鍵方式の401は次の間隔で再試行 | 同上 |
| `POST /api/v1/absences/scan`（鍵方式 `POST /api/v1/scheduled/absences`） | 不在の開始・終了で担当を移す・戻す | 管理者、鍵方式は `system-scheduler` | `--no-sla` で省略。500 は記録して続行。鍵方式の401は次の間隔で再試行 | 同上 |
| `POST /api/v1/reports/monthly/scan`（鍵方式 `POST /api/v1/scheduled/monthly-report`） | 終わった月の月次レポートを確定・配信予定にする | 管理者、鍵方式は `system-scheduler` | `--no-sla` で省略。500 は記録して続行。鍵方式の401は次の間隔で再試行 | 同上 |
| `POST /api/v1/retention/scan`（鍵方式 `POST /api/v1/scheduled/retention`） | 日本時間の1日1回、期限切れの件数を数える。定時処理の設定があれば一時データを毎日30日固定で消し、`SURF_RETENTION.delete:true` なら業務データ・監査・記録・利用者も1日の上限付きで削除して続きから再開する | 管理者、鍵方式は `system-scheduler`。同日の2回目は空振りで記録しない | `--no-sla` で省略。500 は記録して続行。鍵方式の401は次の間隔で再試行 | 同上 |
| `POST /api/v1/deliveries/process`（鍵方式 `POST /api/v1/scheduled/deliveries`） | 配送イベントを展開し、模擬メール/チャットと承認済み作業を処理する（`limit` は既定50、上限100） | 管理者（有効なローカルセッションを毎回確認）、鍵方式は1要求ごとに別の `consumer` の `system-scheduler` | 500 は記録して続行。その他の HTTP 失敗・輸送失敗はサイクルを止める。鍵方式の401は次の間隔で再試行 | 同上 |

- 止まる条件: `--once` は1サイクルで終了し、処理失敗（鍵方式の401を含む）があれば終了コード1。`--help` は使い方を表示して終了。`SURF_OPERATIONS_INTERVAL_MS` / `SURF_DELIVERY_INTERVAL_MS` は1000未満で起動しない。`local/start.mjs` は会社 `locked`・OIDC の `disableLocalLogin`・`SURF_OPERATIONS_RUNNER` が停止値の時は起動しない（会社に `SURF_SCHEDULER` がある時は `locked` と `disableLocalLogin` でも鍵の方式で起動し、`SURF_OPERATIONS_RUNNER` の停止を優先する）。鍵ファイルは通常ファイルで権限がグループ・その他に開いていないこと（`mode & 0o077 === 0`）を起動時と各回の読み直しで確かめ、違えば理由を出して止まる。`SURF_SCHEDULER` のどの `digest` とも一致しない鍵ファイル、期限切れの鍵ファイルではサーバーを開く前に終了コード1。子プロセスが落ちると2秒後に再起動し、SIGINT/SIGTERM で止めて Worker を閉じる。
- 使える環境: ①②③と、会社に `SURF_SCHEDULER` と鍵ファイルを設定した本番の設定（`SURF_ENVIRONMENT` 未指定 + 会社 `locked`）。④⑤は未提供。`SURF_SCHEDULER` がない時の `locked` 会社では従来どおり自動処理を停止する。

### サーバー側で応答の後に動く処理

`src/index.ts` は `route()` の後に、`ExecutionContext` があれば `execution.waitUntil()`、なければ `await` で次の処理を走らせます。

| きっかけ | 走る処理 | 身分・条件 |
|---|---|---|
| `POST /api/v1/tickets`（会社の intake がない通常受付） | `assistAfterCreate(db, ticketId, env)` | 作成したチケット。ローカル/許可済みの自動支援の準備と必要なら返信・転送。作成要求のセッションの権限で動く |
| `POST /api/v1/tickets`（会社 intake で担当者が付いた時） | `assistAfterAssignment(ctx, operationId)` | チケット作成者・担当割当の操作。予約した支援の続きを実行する |
| 上記以外の `POST /api/v1/tickets/{uuid}/assist` などで手動実行 | 応答前に `await` で実行（`waitUntil` ではない） | 管理者・担当者の操作 |

### 保守用のコマンド（npm scripts）

`package.json` の scripts をすべて載せます。用途・書込み・確認方法・環境はコードで確かめた事実です。

| スクリプト | 用途 | 誰が使うか | DBやファイルを書くか | 確認方法 | 使える環境 |
|---|---|---|---|---|---|
| `build` | 型検査して画面用バンドルを作る | 開発者・CI | `dist/index.js` を書く | なし | ローカルどこでも |
| `check` | 依存・層・秘密・見本の検査をまとめて動かす（`checks/*.mjs`） | 開発者・CI | 一時フォルダだけを作り、終了時に消す | 失敗時終了コード1 | 開発・CI |
| `check:guards` | 認可・監査・停止の条件を1つずつ外し、関係する試験が失敗することを一時フォルダで確かめる | 開発者・CI | 一時フォルダを作って終了時に消し、結果を `checks/guards/results.json` に書く（`--check`・`--list`・`--recorded` は書かない） | 失敗時終了コード1 | 開発・CI |
| `ci:verify` | 速い静的検査・来歴検査 | 開発者・CI | 書かない | なし | 開発・CI |
| `dev` | 開発用のローカルサーバーを起動する | 開発者 | `.local` の DB・R2 とログを書く | なし | ①②③（起動設定による） |
| `test` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:core` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:browser` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:browser:delayed` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:ocr` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:workload` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:docker` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:oidc-docker` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:scim-docker` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:zabbix-docker` | Zabbix 7.0 のテンプレートを Docker で確認する（手動、CI には入れない） | 開発者 | `dist/index.js`、一時ファイル、試験用の Docker コンテナとネットワークを作る（終了時に消す） | なし | ①（`SURF_ENVIRONMENT=development`） |
| `test:ci` | 試験を実行する（テスト対象は名前のとおり） | 開発者・CI | `dist/index.js` と一時ファイルを作る | なし | ①（`SURF_ENVIRONMENT=development`） |
| `dev:assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:escalation` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:followup` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-links` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-reviews` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-corrections` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-reply` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-impact` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:policy-rag` | 規程の検索ケースを評価する | 開発者 | `.local/policy-rag.json` を書く | なし（失敗で終了コード1） | ① |
| `assist:policy-language` | 規程の言語ケースを評価する | 開発者 | `.local/policy-language-*.json` を書く | 引数（development / validation） | ① |
| `assist:policy-followup` | 合成データの画面・動作のデモ | 開発者 | 一時ファイルまたは標準出力だけ | なし | ① |
| `dev:policy-followup` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:reply-effect` | 合成データの画面・動作のデモ | 開発者 | 一時ファイルまたは標準出力だけ | なし | ① |
| `dev:reply-effect` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:reply-quality` | 合成データの画面・動作のデモ | 開発者 | 一時ファイルまたは標準出力だけ | なし | ① |
| `dev:reply-quality` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:policy-auto` | 合成データの画面・動作のデモ | 開発者 | 一時ファイルまたは標準出力だけ | なし | ① |
| `dev:policy-auto` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:policy-question` | 合成データの画面・動作のデモ | 開発者 | 一時ファイルまたは標準出力だけ | なし | ① |
| `dev:policy-question` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-language` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-rag` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-comparison` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:hybrid` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `setup:policy-ocr` | OCR 補助の依存を入れる | 開発者 | `local/policy-ocr/node_modules` を書く（ネットワーク） | `npm ci` の確認のみ | 開発 |
| `dev:policy-ocr` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:ocr-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:ocr-compare` | OCR 候補の比較を評価する | 開発者 | `.local/ocr-compare-*.json` を書く。`--live` は外部AIへ送る | 引数のみ | ①（`--live` は外部AI試験） |
| `assist:ocr-flow` | 専用の試験を実行する | 開発者・CI | 一時ファイルを作る | なし | ① |
| `assist:ocr-quality` | OCR の読み取り品質を測る | 開発者 | 書かない（必要なら Chrome） | なし | ① |
| `assist:hybrid-quality` | 合成データの画面・動作のデモ | 開発者 | 一時ファイルまたは標準出力だけ | なし | ① |
| `dev:policy-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policy-search` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:policies` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:knowledge-gaps` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:knowledge-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:report-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:reply` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:dialog-quality` | 対話の合成評価をローカル判定で行う | 開発者 | `.local/assist-dialog-local.json` を書く | 引数のみ、失敗時終了コード1 | ① |
| `assist:quality` | 合成事例の支援品質を評価する | 開発者 | `.local/assist-quality-*.json` を書く。`--live` は担当者下書き経路だけ外部AIへ送る | 引数のみ | ①（`--live` は外部AI試験） |
| `dev:dialog-watch` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:dialog-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:monitor-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:improvement-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:shadow-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `dev:quality-assist` | 合成データの画面・動作のデモ | 開発者 | 必要な一時データだけ（サーバー起動中は画面用に保持） | なし | ① |
| `assist:evaluate` | 専用の試験を実行する | 開発者・CI | 一時ファイルを作る | なし | ① |
| `assist:trial` | 実の外部AIへ合成1件を送る試験 | 開発者（鍵を持つ人） | 書かない（外部へ送信） | 引数のみ | ①（外部AI試験の時だけ） |
| `chat:drill` | Slack/Teams の署名付き模擬イベントの一連の流れを確かめる | 開発者 | 一時メモリの DB だけ | なし | ① |
| `typecheck` | 型だけを検査する | 開発者・CI | 書かない | なし | ローカルどこでも |

### 直接実行する `local/**/*.mjs`

直接実行するファイルは、`import.meta.main` などの入口ガードがあるか、`export` がなく他のローカルファイルから静的に import されていないファイルとして見分けました。`benchmark-worker.mjs`（worker として読み込む補助）、fixture・config・suite・run・helper、`policy-ocr` の補助は含めません。

| ファイル | 用途 | 誰が使うか | DBやファイルを書くか | 確認方法 | 使える環境 |
|---|---|---|---|---|---|
| `local/assist-demo.mjs` | AI支援の合成デモ（`--reply`/`--escalation`/`--followup` で経路を切替） | 開発者 | 一時メモリの DB に合成データを入れる | なし（Ctrl+C で終了） | ① |
| `local/assist-dialog-demo.mjs` | 対話型一次対応の合成デモ | 開発者 | 一時メモリの DB | なし（Ctrl+C で終了） | ① |
| `local/assist-dialog-watch-demo.mjs` | 対話の品質監視の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-gaps-demo.mjs` | ナレッジ改善の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-improvement-demo.mjs` | AIと担当者の違いの合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-knowledge-demo.mjs` | ナレッジ改善の効果デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-monitor-demo.mjs` | 運用品質監視の合成デモ（AI応答は模擬） | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-quality-demo.mjs` | 合成評価結果を画面で見るデモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-quality.mjs` | 支援品質を評価する（`--live` は担当者下書き経路だけ実の外部AI、`--dialogue` はローカル判定の対話評価で `--live` 不可） | 開発者 | `.local/assist-quality-*.json` または `.local/assist-dialog-local.json` を書く | 引数（`--live` は鍵が必要）、失敗時終了コード1 | ①（`--live` は外部AI試験） |
| `local/assist-regulations-demo.mjs` | 規程とナレッジを引用する回答案の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-report-demo.mjs` | 支援効果レポートの合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-shadow-demo.mjs` | 観測のみモードの合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/assist-trial.mjs` | 実の外部AIへ合成1件を送る（`--knowledge`、提供者選択） | 開発者（鍵を持つ人） | 書かない（外部へ送信） | 引数のみ、失敗時終了コード1 | ①（外部AI試験） |
| `local/backup.mjs` | ローカル保存先のバックアップ作成・検証・削除（`create --source --out` / `verify --backup` / `prune --dir [--days 30] [--apply]`） | 保守担当 | バックアップ先のファイルを作る（元データは書かない）。`prune --apply` は直下の古い正しいバックアップを消す（最新の壊れていない1つは残す） | 開始前後の走査で変更を検出したら中止。`--no-deep` で検証を省略可。`prune` はシンボリックリンク・実行中のデータ・バックアップ自身を拒否し、壊れていないものがなければ何も消さず終了コード1 | ①②③（合成データの保守） |
| `local/benchmark-browser.mjs` | Chrome で1万件規模の一覧・検索・承認を測る | 開発者 | 一時 DB と一時ブラウザプロファイル | なし（`SURF_CHROME_BIN` が必要） | ① |
| `local/benchmark.mjs` | 1万件規模の HTTP/D1 ベンチ（`--company` で会社別） | 開発者 | 一時 DB と一時ファイル | なし | ①（`--company` は②） |
| `local/case-client.mjs` | 外部クライアントの鍵と検証値を発行する（CLI は `import.meta.main`） | 管理者・運用手順 | 鍵ファイルを新規作成（既存は拒否、0600） | 引数と期限を検証、作成は `wx` | ①②③の設定作業 |
| `local/case-mcp.mjs` | MCP の stdio サーバー（読み取り専用4道具） | MCP を使う利用者 | 書かない（業務データは HTTP のみ） | 鍵・確認ファイルの形式・所有者・権限を検証 | ②（会社別デモ） |
| `local/chat-drill.mjs` | 署名付き Slack/Teams 模擬イベントの一連の動作確認 | 開発者 | 一時メモリの DB | なし | ① |
| `local/ci-verify.mjs` | 構文・マイグレーション名・vendor の再現性と安全性・試験分類の静的検査 | 開発者・CI | 書かない | 失敗時終了コード1 | 開発・CI |
| `local/company-client.mjs` | 集計用クライアントの鍵と検証値を発行する（CLI は `import.meta.main`） | 管理者・運用手順 | 鍵ファイルを新規作成（0600） | 引数と期限を検証、`wx` | ②③の設定作業 |
| `local/company-drill.mjs` | 一時的な会社別環境でバックアップ・復元の演習 | 開発者 | 一時ディレクトリの暗号化アーカイブと復元先 | 一時領域を確認し、失敗で終了コード1 | ① |
| `local/company-entry.mjs` | 会社の入口ページ HTML を作る（`--company=port` の一覧） | 運用者 | HTML ファイルを新規作成（`wx`、0600） | サイトとポートの重複を検証 | ①②③（ローカル案内） |
| `local/company-vault.mjs` | 暗号化退避の封印・抽出・監査写し・権限控えの計画と適用・古い控えの削除（`prune --kind audit\|backup --dir [--days] [--apply]`） | 保守担当 | 暗号化ファイル・監査写し・復元先を書く。`prune --apply` は直下の古い暗号化控えを消す | 計画の SHA-256 を `--confirm` に一致、鍵・権限の不一致で拒否。`prune` は認証済みの作成年で判定し、最新の1つを残す | ①②③（合成データの保守） |
| `local/contractor-demo.mjs` | 委託者ID発行・解除の合成デモ（`--catalog` でカタログ込み） | 開発者 | 一時メモリの会社 DB | なし | ②（模擬委託者） |
| `local/delivery-runner.mjs` | 定時の走査・配送・作業を同じ HTTP 経路で実行する | 開発者・ローカル起動 | サーバー経由で業務データを書く | `--once` は1回で終了、失敗で終了コード1。localhost 限定。鍵ファイルの権限を検証 | ①②③と会社の `SURF_SCHEDULER` を設定した本番の設定 |
| `local/first-admin.mjs` | 本番用データの最初の管理者を計画・適用する（`plan` / `apply --confirm`） | 運用者 | DB の users・operations・監査を書く | `apply` は `--confirm` に計画 SHA-256 が必要。復元保留や未適用マイグレーションは拒否、DB ロック中は拒否 | ④⑤（承認後。今は未提供） |
| `local/monitor-key.mjs` | 監視の鍵と検証値を発行する（CLI は `import.meta.main`） | 管理者・運用手順 | 鍵ファイルを新規作成（既存は拒否、0600） | 会社・期限（未来から366日以内）を検証、`wx` | ①②③と本番の設定作業 |
| `local/monitor-receiver.mjs` | 監視通知の試験用受け口（127.0.0.1 限定） | 開発者・試験 | 新しい JSONL ファイルに受信時刻と本文を書く | `--port` と `--out` を検証。既存ファイルは拒否 | ①（ローカル試験） |
| `local/monitor.mjs` | SURF と定時の状態を見張り、試験用の宛先へ通知する任意の見本 | 開発者・試験 | 状態ファイルと排他ファイルを書く。通知を送る | 設定・状態・宛先を検証。`--once` は異常や送信失敗で終了コード1。`--test` は試験通知1件 | ①②③の開発検証（本番で使うことは求めない） |
| `local/policies-demo.mjs` | 規程の合成デモ（`--search`/`--ocr`） | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-auto-demo.mjs` | 規程の自動返信の合成デモ・評価（`--demo` で起動を保持） | 開発者 | 一時メモリの DB | なし。評価失敗で終了コード1 | ① |
| `local/policy-comparison-demo.mjs` | 規程の比較表示の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-corrections-demo.mjs` | 規程の訂正確認の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-followup-demo.mjs` | 規程回答の後の確認・転送の合成デモ | 開発者 | 一時メモリの DB | なし（`--demo` で保持） | ① |
| `local/policy-hybrid.mjs` | 規程のハイブリッド検索の合成デモ・評価（`--evaluate`） | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-impact-demo.mjs` | 規程改訂の影響確認の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-language-demo.mjs` | 規程の回答確認の合成デモ（development / validation） | 開発者 | 一時メモリの DB | 引数 | ① |
| `local/policy-language.mjs` | 規程の言語ケースを評価する | 開発者 | `.local/policy-language-*.json` を書く | 引数、失敗時終了コード1 | ① |
| `local/policy-links-demo.mjs` | 規程と記事のリンク確認の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-ocr/benchmark.mjs` | OCR の読み取り品質を測る（Chrome 使用） | 開発者 | 書かない（`--save-fixture` は fixtures を更新） | なし | ① |
| `local/policy-ocr/compare.mjs` | OCR 候補の比較を評価する（`--live` で実の外部AI） | 開発者 | `.local/ocr-compare-*.json` を書く | 引数（`--live` は鍵必要）、失敗で終了コード1 | ①（`--live` は外部AI試験） |
| `local/policy-ocr/demo.mjs` | OCR と一次回答の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-question.mjs` | 規程の確認質問の合成デモ・評価（`--demo`） | 開発者 | 一時メモリの DB | なし。評価失敗で終了コード1 | ① |
| `local/policy-rag-demo.mjs` | 複数規程の検索確認の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-rag.mjs` | 規程の検索ケースを評価する | 開発者 | `.local/policy-rag.json` を書く | なし、失敗で終了コード1 | ① |
| `local/policy-reply-demo.mjs` | 規程改訂による返信停止・復旧の合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/policy-reviews-demo.mjs` | 規程の期限・見直しの合成デモ | 開発者 | 一時メモリの DB | なし | ① |
| `local/reply-effect-demo.mjs` | 返信効果の合成デモ・評価（`--demo`） | 開発者 | 一時メモリの DB | なし（`--demo` で保持） | ① |
| `local/reply-quality-demo.mjs` | 返信品質の合成デモ・評価（`--demo`） | 開発者 | 一時メモリの DB | なし（`--demo` で保持） | ① |
| `local/restore-access.mjs` | 復元データの権限控えを輸出・計画・適用・削除する（`export` / `plan` / `apply` / `prune --dir [--days 30] [--apply]`） | 保守担当 | 復元先 DB・控え JSON・結果ファイルを書く。`apply` は `surf_restore_pending` を消す同じ batch で `retention_state.restore_pending=1` にする（古いバックアップでは表を作る）。`prune --apply` は直下の古い正しい控えを消す | `apply` は `--confirm` に計画 SHA-256 が必要。保留状態・会社不一致・適用済み・消去済み利用者の復元は拒否。`prune` は正しい形の `.json` だけを対象にし、最新の1つを残す | ①②③（合成データの保守） |
| `local/restore.mjs` | バックアップを新しい保存先へ復元する（`--backup --target`） | 保守担当 | 新しい復元先とアーカイブ、D1、R2、`restore_reports`、`surf_restore_pending` を書く | 空でない復元先は拒否、マニフェスト不一致・再開状態の不一致で拒否 | ①②③（合成データの保守） |
| `local/start.mjs` | ローカルサーバーを起動し、必要なら定時 runner も起動する。会社起動時、`retention_state.restore_pending=1` と `delete:true` なら保持削除と R2 の待ち行列を上限なしで実行してから印を消す（内部の削除関数を呼ぶ。専用の HTTP 入口はない） | 開発者・運用者 | 指定した保存先の DB・R2 と `.local` を書く | `SURF_PORT`・間隔・環境設定を検証。環境の宣言に反する設定を拒否。R2 の削除失敗・時計停止は起動を止め、`delete` 無効は印を残す | ①②③（SURF_ENVIRONMENT=development） |
| `local/scheduler-key.mjs` | 定時の処理の鍵と検証値を発行する（CLI は `import.meta.main`） | 管理者・運用手順 | 鍵ファイルを新規作成（既存は拒否、0600） | 会社・期限（未来から366日以内）を検証、`wx` | ①②③と本番の設定作業 |
| `local/summary-transfer.mjs` | 集計結果を mTLS で送る・受ける・状態を見る（`send`/`receive`/`status`） | 運用者 | `history.sqlite` と受信結果を書く（ネットワークは指定の相手だけ） | 証明書・指紋・時刻・利用先を検証、失敗で終了コード1（待機は2） | ①②③の開発検証（実配備は未実施） |
| `local/workload.mjs` | 作業負荷の測定票 JSON を集計して標準出力へ返す | 開発者・分析者 | 書かない（読むだけ） | 測定票の項目・数値を検証、失敗で終了コード1 | どこでも（オフライン） |

### 受け取らないもの

- 実際のメール受信（SMTP/IMAP など）はない。`POST /api/v1/integrations/email/inbound` は管理者セッションが必要な模擬受信の入口で、外部のメールボックスからは届かない。
- 実際の Slack / Teams の配信や受信はない。`POST /api/v1/integrations/{chatSource}/events` は署名付きの模擬イベントだけを受け、配送は `delivery_sink` の模擬に留まる。
- 実際の Okta / Entra ID への同期は会社別環境のモック（`directory-sync/entra`、`/api/v1/integrations/scim/...` など）で、外部 ID 基盤への接続は環境の宣言（`docs/environments.md`）を更新して承認を受けるまで使わない。
- `/api/v1/integrations/` は会社未設定の①だけで動く模擬の入口で、会社別では会社の設定確認が 404 を返す。
- 実在の外部AIは `assist` の試験設定と承認がある時だけ使い、担当者が依頼した回答案・規程の確認・記事案に限る。自動返信・自動転送・対話はローカル判定だけで、外部送信はしない。
