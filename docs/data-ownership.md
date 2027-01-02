# データの所有と保存先

SURF が扱う業務データ、外部から受け取るデータ、会社DBの全テーブルを、コードで確かめた内容で固定した一覧です。

- 目的: データの正本・会社ごとの差・外部からの受信・再構築できるデータを、コードと文書の両方で追えるようにする。
- 確かめた版: `main` の `ed7b383` にこの変更を加えた版
- 確かめた日: 2026-12-27
- テーブル一覧は、通常の開発環境と会社別の全機能デモ環境の `sqlite_master` を合わせ、実行時にだけ作る `surf_restore_pending` を足したものです。

## 分類の決め方

| 分類 | 決め方 |
|---|---|
| `正本` | SURF で作り、SURF の値を正しいとする業務データ。設定（SLA、自動化、テンプレート、通知の設定など）を含む。承認の判断や統合の記録など業務上の記録も含む。 |
| `ほかから受け取った写し` | 値の正しさを SURF の外（ログイン基盤、会社の設定、外部の送り手、Intune など）が決めるもの。 |
| `作り直せるもの` | コードに作り直す処理があるか、その場の計算で同じ値になるものだけ。 |
| `それ以外` | 監査、履歴・実行の記録、送信予定と送信の控え（`delivery_messages`、`delivery_events`、`delivery_sink`、各 `*_mail` など）、ジョブの待ち行列、回数制限、セッション、ロック、適用済みの移行、模擬の相手先（`surf_mock_*`、模擬チャットなど）、`surf_restore_pending`、`surf_company`、保持削除の内部状態（`retention_state` など）。 |

- セッション・ロック・利用枠・OIDC の一時状態は「作り直せるもの」ではなく「それ以外」です。
- `catalog_managers`・`ci_change_activity`・`ticket_sla`・`ticket_sla_scan_cursors`・`surf_intune_runs`・`monthly_reports` は、実際に作り直す処理があるかをコードで確認し、「作り直せるもの」は `policy_clauses`・`ticket_sla_due`・`surf_intune_results` だけにしました。
- `users` は混在ですが分類は `正本` です。連携する会社では氏名・メール・部署・役職・上長・在籍が会社のログイン基盤の写しになります（表2参照）。`departments` も同じ考えで、連携する会社では同期で作られ、名称が基盤の写しになります（表2参照）。
- `operation_notes` は人が入力した理由・コメント本文の唯一の保存先で、監査には入れない（`operations.detail` には本文を入れず `reasonRecorded` だけを残す）。分類は `正本` です。
- 表3の「データの種類」は、正本なら表1の日本語名、正本以外は `—` です。表1の正本の保存先はすべて表3で `正本` で、正本のテーブルはすべて表1のどれかに属します。
- ビュー（`surf_count_live` など）はテーブルではないため表3に含めず、クエリ時に計算するものとして扱います。

## 表1 業務データの種類

| データの種類（日本語名） | 正本を持つアプリ | SURFでの保存先 | 変えられる入口 | 変えられる人 | 会社による違い |
|---|---|---|---|---|---|
| チケット・会話・添付 | SURF | `tickets`、`replies`、`attachments`、`ticket_labels`、`ticket_label_links`、`ticket_merges`、`ticket_merge_relations`、`ticket_intakes`、`surf_incidents`、`surf_ticket_links` | `POST /api/v1/tickets`（ほかは入口の一覧を参照） | 依頼者・担当者・管理者（閲覧範囲と操作権限はチケットごとの権限で確認） | 会社の intake では `surf_incidents` と組になる。添付の実体は R2 の `approved/` と `quarantine/`。`attachments` はメタデータ、`ticket_intakes` は受付本文のスナップショット、`surf_ticket_links` はチケット間の関連。 |
| 対応期限（SLA） | SURF | `sla_policies`、`sla_category_routes`、`sla_calendar_revisions`、`sla_calendar_state`、`ticket_sla`、`ticket_sla_pauses`、`ticket_sla_alerts` | `PATCH /api/v1/sla/policies/{slaPolicy}`（ほかは入口の一覧を参照） | 管理者（SLA 設定）、担当者・管理者（チケット SLA の確認とアラート確認） | 会社別でも同じ。SLA の期限は作成時の設定を `ticket_sla` に固定し、再計算しない。`ticket_sla_alerts` は期限アラートの発生・確認状態、`ticket_sla_pauses` は停止区間。 |
| ナレッジ記事・下書き・評価 | SURF | `articles`、`article_versions`、`article_drafts`、`article_reviews`、`feedback` | `POST /api/v1/articles`（ほかは入口の一覧を参照） | 管理者・担当者（記事と下書き）、レビュー担当（下書きレビュー）、閲覧者（評価） | 記事の公開範囲は company・department・staff で変わる。`article_versions` は公開版、`article_reviews` は下書きレビューの承認・差戻し記録。 |
| 規程・規程の版・訂正 | SURF | `policy_versions`、`policy_decisions`、`policy_withdrawals`、`policy_corrections`、`policy_impact_drafts`、`policy_reply_grants`、`policy_reply_stops`、`policy_review_events` | `POST /api/v1/policies`（ほかは入口の一覧を参照） | 管理者（登録・取消・自動返信許可）、承認者（承認・差戻し）、閲覧者は公開範囲で決まる | 会社別でも同じ。原本は R2 の `policies/{id}`、本文とハッシュは `policy_versions`。`policy_clauses` は承認版本文から作り直せる索引、`policy_impact_drafts` は訂正根拠の記録。 |
| サービスカタログ・申請・承認 | SURF | `catalog_items`、`catalog_revisions`、`catalog_requests`、`catalog_submissions`、`catalog_request_steps`、`catalog_approvals`、`catalog_approval_delegations`、`catalog_approver_handovers`、`catalog_user_handovers`、`catalog_owners`、`catalog_designer_drafts`、`surf_manager_queue`、`surf_fulfillment_pins` | `POST /api/v1/requests`（ほかは入口の一覧を参照） | 管理者（カタログ・所有者・委任）、依頼者（申請・取消）、上長・オーナー・固定承認者（承認） | 会社の requestDrafts・catalogOwners・managerAlternates などで経路と所有者が変わる。`catalog_approvals`・`catalog_request_steps` は承認判断の記録、`surf_manager_queue` は上長未解決の保留申請。 |
| 完了タスクのひな形と作業項目 | SURF | `fulfillment_templates`、`ticket_tasks` | `PUT /api/v1/fulfillment-templates/{item}`（ほかは入口の一覧を参照） | 管理者（ひな形）、担当者・管理者（作業項目の更新） | 会社別でも同じ。品目ごとの版単位。`fulfillment_templates` は入社・退職・機器準備などの作業のひな形、`ticket_tasks` は申請から生まれる個別作業項目。 |
| 変更管理 | SURF | `changes`、`change_revisions`、`change_approvals`、`change_decisions`、`change_assets`、`change_results`、`change_backouts`、`change_reviews` | `POST /api/v1/changes`（ほかは入口の一覧を参照） | 管理者・担当者（起票・実施・結果・事後レビュー）、承認者（承認判断） | 会社別でも同じ。`change_approvals` と `change_decisions` は変更の承認判断、`change_results` は実施結果、`change_backouts` は切戻し結果。 |
| 資産台帳・機器・契約・棚卸し | SURF | `assets`、`asset_relations`、`asset_tickets`、`asset_contracts`、`surf_equipment`、`surf_loans`、`surf_certificates`、`surf_substitutes`、`surf_moves`、`surf_counts`、`surf_count_items`、`surf_inspections` | `POST /api/v1/assets`（ほかは入口の一覧を参照） | 管理者・担当者（資産・契約・棚卸し）、依頼者（自分の機器情報の参照） | 会社の contractorDemo で機器・棚卸し・模擬 Intune 収集が有効になる。`surf_equipment` は機器台帳、`surf_loans` は貸与状態、`surf_counts` と `surf_count_items` は棚卸しキャンペーン、`surf_inspections` は実査結果。 |
| SaaS ライセンス | SURF | `saas_licenses`、`saas_license_assignments` | `POST /api/v1/licenses`（ほかは入口の一覧を参照） | 管理者・担当者（台帳・割当・解除） | 会社別でも同じ。`saas_license_assignments` は利用者への割当と解除履歴。 |
| 障害告知 | SURF | `outages`、`outage_updates`、`outage_tickets` | `POST /api/v1/outages`（ほかは入口の一覧を参照） | 管理者・担当者（告知の作成・更新・チケット関連付け） | 会社別でも同じ。`outage_updates` は告知の更新本文、`outage_tickets` は告知とチケットの関連。 |
| 定期チケット | SURF | `ticket_schedules` | `POST /api/v1/schedules`（ほかは入口の一覧を参照） | 管理者・担当者（定期起票の設定・手動実行） | 会社別でも同じ。定期起票の条件と次回実行時刻を保持する。 |
| 不在・当番 | SURF | `agent_absences`、`oncall_rotations` | `POST /api/v1/absences`（ほかは入口の一覧を参照） | 本人・管理者（不在）、管理者とグループに所属する担当者（当番） | 会社別でも同じ。`agent_absences` は不在の期間・代理担当、`oncall_rotations` はグループの当番設定。 |
| 返信テンプレート | SURF | `reply_templates` | `POST /api/v1/reply-templates`（ほかは入口の一覧を参照） | 管理者・担当者（作成・更新）、担当者（挿入） | 会社別でも同じ。定型返信の文面・公開範囲・次状態・記事の引用版を保持する。 |
| 満足度調査・月次レポート | SURF | `ticket_surveys`、`monthly_reports`、`report_recipients` | `POST /api/v1/tickets/{uuid}/survey`（ほかは入口の一覧を参照） | 依頼者（満足度回答）、管理者・担当者（月次レポート閲覧）、管理者（宛先設定・確定） | 会社のレポート宛先と会社用レポートで表示範囲が変わる。`monthly_reports` は確定時に一度だけ作る固定結果（更新・削除不可、再計算処理なし）、`report_recipients` は月次メールの宛先設定。 |
| 自動化とDraflow | SURF | `automation_draft`、`automation_revisions`、`automation_state`、`surf_df_drafts`、`surf_df_publications` | `PUT /api/v1/automation/draft`（ほかは入口の一覧を参照） | 管理者（ルール下書き・公開）、担当者（実行結果の参照） | 会社別でも同じ。自動化ルールの下書き・公開版・現在版と、Draflow の下書き・公開版を保持する。 |
| 利用者・部署・所属 | SURF | `users`、`departments`、`support_groups`、`memberships`、`catalog_managers` | `POST /api/v1/users`（ほかは入口の一覧を参照） | 管理者（利用者・部署・グループ・所属）、本人（氏名・メール・役職・言語の限定項目） | 連携しない会社では SURF が氏名・メール・部署・役職・上長・在籍・役割・所属・言語の正本。`users`・`departments`・`support_groups`・`memberships` を SURF が管理し、`catalog_managers` は `users.manager_id` とトリガーで同期する。 |
| 利用者・部署・所属 | 会社のログイン基盤・ディレクトリ（SCIM/Entra）と SURF | `users`、`departments`、`support_groups`、`memberships`、`catalog_managers` | `POST /api/v1/scim/v2/Users`（ほかは入口の一覧を参照） | 会社のログイン基盤・SCIM/Entra 同期（写しを作る）、管理者（画面）、本人（限定項目） | 連携する会社では氏名・メール・部署・役職・上長・在籍は会社のログイン基盤が正本で、SCIM/Entra 同期が写しを作る。役割・言語・サポートグループ所属は SURF が正本。SCIM Groups は `support_groups`/`memberships` と別管理。`users` と `departments` は混在（表2参照）。`catalog_managers` は上長の写しを反映する。 |
| ガバナンス（監査人・権限棚卸し・保全） | SURF | `governance_auditor_grants`、`governance_auditor_revocations`、`governance_reviews`、`governance_review_subjects`、`governance_review_decisions`、`governance_review_completions`、`governance_retention_policies` | `POST /api/v1/governance/reviews`（ほかは入口の一覧を参照） | 管理者（監査人付与・取消・棚卸し・保全方針）、監査人（付与された範囲の参照）、レビュー担当 | 会社別でも同じ。`governance_auditor_grants` と `governance_auditor_revocations` は監査人権限の判断、`governance_reviews` は権限棚卸し、`governance_retention_policies` は保全方針。 |
| 外部連携の停止設定 | SURF | `external_stops` | `PUT /api/v1/governance/external-stops`（ほかは入口の一覧を参照） | 管理者（監査者は参照のみ） | 会社別でも同じ。外部への返却と送信の種類・対象ごとの停止と再開を版で残す追記専用の設定。 |
| AI支援の設定・承認 | SURF | `assist_modes`、`assist_reply_policies`、`assist_routing_policies`、`assist_external_approvals`、`assist_watch_stops`、`assist_watch_reviews`、`integration_ai_preferences` | `PUT /api/v1/assist/scope`（ほかは入口の一覧を参照） | 管理者（モード・ポリシー・外部 AI 承認・監視停止の確認）、本人（AI 検索のオプトイン） | 会社別でも同じ。外部 AI は承認された提供者を、担当者が依頼した回答案・規程の確認・記事案だけに使う。自動返信・自動転送のポリシーは `off`/`local` だけを新規保存でき、保存済みの外部 AI 設定は停止中として扱う。`assist_external_approvals` は外部 AI の承認版（旧 `reply`/`routing` は履歴として残る）、`assist_watch_stops` と `assist_watch_reviews` は停止版と確認、`integration_ai_preferences` は AI 検索の個人設定。 |
| 通知設定とサポート提案 | SURF | `delivery_preferences`、`delivery_destinations`、`support_proposal_templates`、`ticket_support_proposals` | `PATCH /api/v1/notification-preferences`（ほかは入口の一覧を参照） | 本人（通知設定）、管理者・担当者（サポート提案の確認・採用・承認） | 会社別でも配送は模擬で、実際のメール/Slack/Teams 送信はない。`delivery_preferences` は通知種別ごとの設定、`delivery_destinations` は模擬の通知先、`ticket_support_proposals` は提案の判断状態。 |
| 外部受付（起票候補・申請下書き） | SURF（外部クライアントから受信） | `surf_incident_proposals`、`surf_proposal_payloads`、`surf_proposal_reviews`、`surf_request_drafts` | `POST /api/v1/external/incident-proposals`（ほかは入口の一覧を参照） | 会社の外部クライアント（作成・参照）、担当者・管理者（候補の確認・受入/却下）、依頼者（下書きの確認・提出） | 会社の intake・proposals・requestDrafts・caseClients が有効な時だけ使える。提案・下書きの状態と確認記録は SURF が管理する中間記録。受入は `tickets`、提出は `catalog_requests` を正本にする。 |
| 外部参照の対応と閲覧保留 | SURF | `surf_case_links`、`surf_request_read_holds`、`surf_request_read_releases` | `POST /api/v1/requests/{uuid}/read-review`（ほかは入口の一覧を参照） | 会社の外部クライアント、管理者（保留解除の確認）、本人閲覧（確認ファイル） | 会社の caseClients と会社設定のリンクで変わる。`surf_case_links` は外部参照と SURF チケット/申請の対応、`surf_request_read_holds` と `surf_request_read_releases` は外部照会の保留と解除状態。 |
| 操作の理由・コメント | SURF | `operation_notes` | `POST /api/v1/requests/{uuid}/decision`（ほかは入口の一覧を参照） | 各操作で理由・コメントを入力できる利用者（操作ごとの権限に従う） | 会社別でも同じ。人が入力した理由・コメント本文の唯一の保存先（最長4000文字）。監査の `operations.detail` には本文を入れず `reasonRecorded` だけを残す。更新不可、保持期間のため削除は許可。 |
| 開発用の模擬連携の接続設定 | SURF（開発環境の模擬連携） | `integration_connections` | `PATCH /api/v1/integrations/connections/{source}`（ほかは入口の一覧を参照） | 開発環境の管理者（模擬連携の契約試験・接続状態の確認） | 会社別の入口制限で `/api/v1/integrations` は 404 になり、本番の業務データではない。業務データではなく開発用の模擬連携の接続状態・表示名・機能一覧を保持する。 |

表1から外したもの: バックアップ・復元の結果（`restore_reports`）と模擬 Intune の実行記録・比較結果、模擬委託者・端末の相手先データ（`surf_mock_*` など）、送信予定・送信の控え・監査・履歴は業務データの正本ではないため表1に置かず、表3で分類します。模擬連携の接続設定（`integration_connections`）は業務データではないが、開発環境で SURF が管理する設定なので理由付きで表1に残しています。

## 表2 外部から受け取るデータと食い違い時の値

外部連携は受け取った値をそのまま正本にしません。企業の基盤（SCIM など）と連携する会社では、氏名・メール・部署・役職・上長・在籍は基盤が正本で、直すのは基盤の側です。役割・担当グループと所属・言語・不在・通知の設定は SURF が正本です。画面が止めていない項目は、次に基盤から届いた時点で届いた項目が上書きされます。ただし、役割が管理者の利用者は SCIM と模擬 Entra 同期の対象外です（SCIM は 403）。連携する会社でも、管理者の情報は SURF の値を使い、SURF の画面で直します。

| 項目 | 受け取り元と方法 | SURFで変えてよいか（決まり） | 画面で実際に変えられるか | 食い違った時に使う値 | 連携しない会社の正本 |
|---|---|---|---|---|---|
| 氏名 | SCIM 2.0 `Users` の `displayName` と `name`（POST/PUT/PATCH）と、開発用の模擬 SCIM 同期（`displayName` または `name`）。OIDC と模擬 Entra 同期からは受け取らない。 | 連携会社では会社のログイン基盤（SCIM）が正本で、直すのは基盤の側。SCIM の PUT は `displayName` と `name` を省略すると `userName` 由来の表示名になる。PATCH は送られた氏名属性だけを変え、送らない属性は現在値を保つ。模擬 SCIM 同期は入力に `displayName`/`name` が無いとメールのローカル部を入れ、入力を全件上書きする。 | SCIM 管理でも止めていない。管理者の `PATCH /api/v1/users/{directory}` は `name` を、本人の `PATCH /api/v1/me/profile` と `PATCH /api/v1/me` は `name` を変更できる。次に基盤から届いた時に上書きされる。 | 連携会社では基盤（SCIM）の値。画面の変更は次回の SCIM 更新・同期で上書きされる。 | SURF（`users.name`） |
| メール | SCIM 2.0 `Users` の `emails`（POST/PUT/PATCH）と、開発用の模擬 SCIM 同期の `email` または `userName`。OIDC と模擬 Entra 同期からは受け取らない。 | 連携会社では基盤（SCIM）が正本。SCIM の PUT は `emails` を省略すると `userName` をメールとして使う。PATCH は `emails` の操作がある時だけ変え、送らない時は現在値を保つ。模擬 SCIM 同期は `email`（無ければ `userName`）を全件反映する。 | SCIM 管理でも止めていない。管理者の `PATCH /api/v1/users/{directory}` と本人の `PATCH /api/v1/me/profile`・`PATCH /api/v1/me` は `email` を変更できる（重複は 409）。次に基盤から届いた時に上書きされる。 | 連携会社では基盤（SCIM）の値。画面で変えても次回同期で上書きされる（PUT で省略した場合は `userName`）。 | SURF（`users.email`） |
| 有効/無効 | SCIM 2.0 `Users` の `active`（POST/PUT/PATCH）、開発用の模擬 SCIM 同期の `active`、模擬 Entra 同期の `active`。OIDC はログイン時に参照するだけで変更しない。 | 連携会社では基盤（SCIM または Entra）が正本。SCIM の PUT は `active` を省略すると `true` 扱いで、既定の `allowReactivation=false` では無効利用者の復帰は 403。PATCH は `active` を送らないと現在値を保つ。模擬 SCIM 同期は `active` を必須で全件反映し、無効化でセッションを消す。模擬 Entra 同期も `active` を必須で反映し、無効から有効への復帰は拒否する。 | SCIM/Entra 管理でも止めていない。管理者の `PATCH /api/v1/users/{directory}` は `active` を変更でき、無効化でセッションを消す（最後の管理者は 409）。次に基盤から届いた時に上書きされる。本人は変更できない。 | 連携会社では基盤（SCIM/Entra）の値。画面変更は次回同期で上書きされる。 | SURF（`users.active`） |
| 役割 | SCIM・Entra・OIDC からは受け取らない。SCIM の新規作成は `requester` 固定で、PATCH の `role` 属性は変更できない。模擬 SCIM 同期と模擬 Entra 同期も役割を変えない。 | SURF が正本。連携会社でも基盤は役割を変えない。 | SCIM/Entra 管理でも止めていない。管理者の `POST /api/v1/users` と `PATCH /api/v1/users/{directory}` は `role` を変更できる。本人の `me*` は変更できない。 | SURF の値（`users.role`）。基盤が役割を送っても SCIM は変更しない。 | SURF（`users.role`） |
| 部署 | SCIM 2.0 `Users` の enterprise 拡張 `department`（POST/PUT/PATCH）、開発用の模擬 SCIM 同期の `department`/`departmentExternalId`、模擬 Entra 同期の `department`。OIDC は受け取らない。 | 連携会社では基盤が正本。SCIM の PUT は enterprise 拡張を省略すると部署を `null` にし、PATCH は送らない部署を現在値のままにする。模擬 SCIM 同期は `department` が無ければ `null`、値があれば部署を作って設定する。模擬 Entra 同期は `department` を必須入力で設定し、新しい部署名を `departments` に作る。 | SCIM/Entra 管理でも止めていない。管理者の `PATCH /api/v1/users/{directory}` は `department` を変更できる。本人の `me*` は変更できない。次に基盤から届いた時に上書きされる。 | 連携会社では基盤（SCIM/Entra）の値。部署名は `departments` にも作られ、画面の変更は次回同期で上書きされる。 | SURF（`users.department` と `departments`） |
| 役職 | SCIM 2.0 `Users` の `title`（POST/PUT/PATCH）と、開発用の模擬 SCIM 同期の `jobTitle`。OIDC と模擬 Entra 同期からは受け取らない。 | 連携会社では基盤（SCIM）が正本。SCIM の PUT は `title` を省略すると `null`、PATCH は送られた時だけ変更する。模擬 SCIM 同期は `jobTitle` が無ければ `null` を入れる。 | SCIM 管理でも止めていない。管理者の `PATCH /api/v1/users/{directory}` と本人の `PATCH /api/v1/me/profile`・`PATCH /api/v1/me` は `job_title` を変更できる。次に基盤から届いた時に上書きされる。 | 連携会社では基盤（SCIM）の値。画面変更は次回同期で上書きされる。 | SURF（`users.job_title`） |
| 上長 | SCIM 2.0 `Users` の enterprise 拡張 `manager.value`（POST/PUT/PATCH）、開発用の模擬 SCIM 同期の `managerExternalId`、模擬 Entra 同期の `managerExternalId`。OIDC は受け取らない。 | 連携会社では基盤が正本。SCIM は参照先を SCIM 利用者または利用者IDから解決し、有効な担当者・管理者で本人以外・循環なしの時だけ採用し、解決できない時は `null`。PUT で enterprise を省略すると `null`、PATCH は送られた範囲だけ変える。模擬 SCIM 同期は同期内の外部IDまたは既存対応から解決し、見つからなければ `null` と警告にする。模擬 Entra 同期は `entraLinks` で解決し、無効・役割外なら `null`。 | SCIM/Entra 管理でも止めていない。管理者の `PATCH /api/v1/users/{directory}` は `manager_id` を変更できる。本人の `me*` は変更できない。次に基盤から届いた時に上書きされる。 | 連携会社では基盤（SCIM/Entra）の値。画面で変えた上長は次回同期で上書きされる。 | SURF（`users.manager_id` と `catalog_managers`） |
| 言語 | SCIM・Entra・OIDC からは受け取らない。 | SURF が正本。連携会社でも外部から変更されない。 | 本人の `PATCH /api/v1/me` と `PATCH /api/v1/me/language` で変更できる。管理者の `PATCH /api/v1/users/{directory}` の入力には言語がない。画面の言語表示はブラウザの `localStorage` にも保存されるが、サーバーの正本は `users.language`。 | SURF の値（`users.language`）。基盤から変更されない。 | SURF（`users.language`） |
| ログインの紐付け | SCIM 2.0 `Users` の `externalId`（会社の SCIM/OIDC 設定に応じて issuer/subject を生成）、OIDC ログインの issuer/subject、開発用の模擬 SCIM 同期の externalId。模擬 Entra 同期は issuer/subject を変更しない。 | 連携会社ではログイン基盤（SCIM/OIDC）が正本。SCIM は `linkOidc` と会社 OIDC 設定に応じて issuer/subject を作り、SCIM 側の変更でセッションを消す。結果が変わらない限り issuer/subject は維持する。OIDC ログインは既存の issuer/subject に一致する有効な利用者だけを通し、プロフィールは作らない。 | 普段の画面（`PATCH /api/v1/users/{directory}` と本人の `me*`）では変更できない。管理者の `PUT /api/v1/users/{directory}/identity` だけが変更でき、SCIM を設定した会社で `surf_scim_users` に有効行がある利用者は 409 `SCIM_MANAGED` で拒否する。未連携以外の付け替えは理由が必要。 | 連携会社ではログイン基盤（SCIM/OIDC）の issuer/subject。SCIM 管理の利用者は画面の identity 変更を拒否する。 | SURF（`users.issuer`/`users.subject`。OIDC を設定した場合はその issuer と subject） |
| 所属 | SCIM Groups は `surf_scim_groups` と `surf_scim_group_members` にだけ保存し、`support_groups` と `memberships` には写さない。開発用の模擬連携の `group.assign` ジョブだけが `memberships` を追加する。画面の利用者・グループ更新が本来の入口。 | SURF が正本。SCIM のグループと SURF の担当グループ・所属は別物として扱う。 | 管理者の `POST /api/v1/users`・`PATCH /api/v1/users/{directory}`・`PATCH /api/v1/groups/{directory}` 等で変更できる。本人の `me*` は変更できない。SCIM Groups の変更では変わらない。 | SURF の値（`support_groups` と `memberships`）。SCIM Groups は別管理で、食い違っても SURF の担当グループを変えない。 | SURF（`support_groups` と `memberships`） |
| SCIM グループ（SCIM Groups） | SCIM 2.0 `Groups` の POST/PUT/PATCH/DELETE（会社の SCIM キー）。 | 連携会社の SCIM グループは基盤が正本で、`surf_scim_groups` と `surf_scim_group_members` が写し。SURF の担当グループ・所属とは別で、自動作成・同期・対応付けをしない。 | 画面に SCIM グループの編集入口はない。SCIM API だけで変更する。SURF のグループ画面は `support_groups` を変更し、SCIM グループには触れない。 | SCIM グループは基盤の値、SURF の担当グループは SURF の値。どちらかに合わせる処理はない。 | 該当なし（SCIM 設定がない会社では SCIM グループを扱わない） |
| 模擬連携の外部ID対応 | 開発用の模擬 SCIM 同期・模擬 Entra 同期・模擬資産同期が受け取る外部IDと、会社設定の `entraLinks`。 | `integration_external_ids` と `surf_entra_bindings` は送り手または会社設定の外部IDを写しとして保存する。SURF はローカルIDと対応付けるだけで、外部IDの値を発行・修正しない。模擬連携は本番の入口ではない。 | 画面の入口はない。開発用の管理 API と会社設定で変わる。 | 外部IDは送り手・会社設定の値を使う。対応が一意でない更新は競合・拒否になる。 | 該当なし（模擬連携は開発環境だけ） |
| 資産台帳 CSV | 管理者・担当者が `POST /api/v1/assets/import` でアップロードする CSV（`POST /api/v1/assets/import/preview` は確認のみ）。 | 取り込んだ資産は SURF の正本（`assets`・`surf_equipment`）になる。取込後の値の正しさは SURF が持つ。 | 画面の資産取込と資産編集で変更できる。プレビューは書かない。 | 版の競合・重複タグ・グループ権限不足は拒否し、入力と一致しない状態では部分的に上書きしない。 | SURF（同じ） |
| 棚卸し CSV（実査・補完） | 管理者が `POST /api/v1/asset-review/import` でアップロードする棚卸し CSV。 | 実査結果は SURF の記録（`surf_inspections`・`surf_count_items`）になる。補完は別操作で、対象の機器情報と資産の場所を更新する。 | 管理者が棚卸し画面で実行する。通常の実査取込は資産台帳本体を書き換えない。 | キャンペーンの状態・版・件数が一致しない行は拒否し、重複や別キャンペーンの行を受け付けない。 | SURF（同じ） |
| 模擬 Intune 収集 | `POST /api/v1/asset-review/collect`（会社別デモの `contractorDemo`）。会社の Intune へは接続せず、`surf_mock_devices` を入力にする。 | 比較結果は `surf_intune_results` に毎回作り直す（作り直せるもの）。日次実行記録は実行の記録として残す。 | 管理者が画面/API で実行する。結果は読み取り専用の比較表示で、資産を書き換えない。 | 同じ日は1回だけ実行し、その日の結果を置き換える。入力の模擬端末はプロバイダー側の固定データ。 | 該当なし（会社別デモの模擬収集） |
| 外部インシデント提案 | 会社の外部クライアントが `POST /api/v1/external/incident-proposals` で送る候補。 | 送信者の `externalRef` と候補本文は初期入力だが、版・状態・確認期限・受入/却下・作成チケットは SURF が決める。本文は担当者の review で SURF 側が更新できる。受入で `tickets` の正規チケットになる。 | 外部クライアントは作成・参照だけ。担当者・管理者が `POST /api/v1/incident-proposals/{uuid}/review` と受入/却下で判断する。 | 会社ごとの `source + external_ref` は一意で、再利用しない。操作IDの再送は元の結果を返し、別内容は 409。受入は確認時の版・ハッシュ・権限が一致する時だけ。 | 該当なし（会社の外部クライアント設定がある会社だけ） |
| 外部申請下書き | 会社の外部クライアントが `POST /api/v1/external/request-drafts` で送る下書きと、本人が `POST /api/v1/request-drafts/{uuid}/submit` で提出する回答。 | 下書きの受付メタデータ（品目・宛先・期限・状態・版）は SURF の設定と規約で決まり、`surf_request_drafts` が正本。送信者の回答は `surf_draft_payloads` に写しとして置き、本人が確認した回答を提出時に `catalog_requests` と `catalog_submissions` に保存する。 | 外部クライアントは設定範囲で作成・参照だけ。依頼者本人が画面で確認・提出・破棄できる。 | 会社ごとの `source + external_ref` は一意。設定外の品目・宛先・項目は拒否。回答の版が変わった時は再確認が必要。 | 該当なし（会社の下書き設定がある会社だけ） |
| 外部照会・返却・本人確認 | 会社の外部クライアントが `GET /api/v1/external/incidents`・`GET /api/v1/external/requests` で参照し、`POST /api/v1/case-viewers` で本人確認ファイルを発行する。 | 外部 API は読取り専用で、SURF のチケット/申請を返すだけ。`surf_case_links` は受入/提出時に SURF が確定する対応、`surf_request_read_holds`/`surf_request_read_releases` は保留状態。 | 外部クライアントは参照のみ。保留解除は管理者の確認と本人確認で決まる。 | `source + external_ref` は一意で、拒否・期限切れ後も再利用しない。本人確認ファイルは有効なログインセッションと期限に結び付く。 | 該当なし（会社の外部クライアント設定がある会社だけ） |
| 模擬メール・チャット受信 | 署名付きの `POST /api/v1/integrations/{chatSource}/events` と `POST /api/v1/integrations/email/inbound`（開発環境だけ）。 | 模擬の送り手から受けた内容で通常の受付・返信・申請を作る。受信内容と処理結果は記録として残し、作られたチケット/返信/申請は SURF の正本になる。実際の外部サービスには接続しない。 | 受信後のチケット・返信・申請は通常の画面/API で変更できる。受信の再送は同じ外部メッセージIDの結果を返す。 | 署名の無いイベントは拒否。同じ外部メッセージは一度だけ処理する。 | 該当なし（開発環境の模擬） |
| 添付・規程原本のアップロード | 画面/API からの添付（`POST /api/v1/tickets/{uuid}/attachments` 等）と規程登録（`POST /api/v1/policies`）。 | アップロードされたバイト列は R2 に保存し、`attachments` と `policy_versions` のハッシュ・サイズ・本文が SURF の正本になる。添付は検査合格後に `approved/` へ移す。 | 権限のある利用者・管理者がアップロード・承認・更新できる。 | 操作IDの再送は元の結果を返す。ハッシュ・サイズ・形式が一致しないものは隔離または拒否する。 | SURF（同じ） |
| 外部 AI の応答 | 設定した OpenAI / OpenCode Go への送信（`assist_*` と承認済みの外部 AI 経路）。 | 外部 AI の応答は提案・下書き・回答候補として受け取り、そのまま正式な返信や公開記事にはしない。担当者の確認・採用で業務データに反映する。 | 管理者が外部 AI を承認し、担当者が支援の実行・採用・フィードバックを行う。外部 AI の応答だけを正本として保存する画面はない。 | 承認版・本人同意・予算・停止状態を満たす時だけ送る。応答が不正・不安全・未承認なら採用しない。 | SURF（同じ。外部 AI が未設定なら使わない） |

## 表3 会社DBの全テーブル

並びはテーブル名順です。`surf_restore_pending` は復元 CLI が実行時に作るため、通常の起動直後の `sqlite_master` には出ません。権限の控えを適用すると、同じ batch で `surf_restore_pending` を消して `retention_state.restore_pending=1` にします。

| テーブル | 分類 | データの種類 | 内容・備考 |
|---|---|---|---|
| `absence_handovers` | それ以外 | — | 実行の記録: 不在時のチケット引受・返却の移動と返却時刻。 |
| `access_events` | それ以外 | — | 監査: 拒否・認証・SCIM・OIDC などのアクセス記録（行為者・行為・理由コード・対象）。 |
| `agent_absences` | 正本 | 不在・当番 | 不在の登録（対象者・代理担当・期間・理由・振替有無・状態・版）。 |
| `article_drafts` | 正本 | ナレッジ記事・下書き・評価 | 記事の下書き（本文・公開範囲・下書き状態・レビュー担当・版）。 |
| `article_reviews` | 正本 | ナレッジ記事・下書き・評価 | 記事下書きのレビュー判断（承認・差戻し、下書き版、公開範囲、イベントID）。 |
| `article_version_checks` | それ以外 | — | 履歴: 下書きを消した後も、公開した版に残す確認の結果（別の人が承認したか、確認した規程の版とハッシュ）。本文と氏名は持たない。 |
| `article_versions` | 正本 | ナレッジ記事・下書き・評価 | 公開された記事の版（題名・分類・本文・公開範囲・作成者）。 |
| `articles` | 正本 | ナレッジ記事・下書き・評価 | 記事の現在版と公開版のポインタ。 |
| `asset_contracts` | 正本 | 資産台帳・機器・契約・棚卸し | 資産の契約（保証・サポート・リースの名称・窓口・満了日・版）。 |
| `asset_history` | それ以外 | — | 履歴: 資産の状態・利用者・契約などの変更履歴。 |
| `asset_relations` | 正本 | 資産台帳・機器・契約・棚卸し | 資産間の関連（source・target・関連種別・作成者）。 |
| `asset_tickets` | 正本 | 資産台帳・機器・契約・棚卸し | 資産とチケットの関連付け（付けた人・日時）。 |
| `assets` | 正本 | 資産台帳・機器・契約・棚卸し | 資産台帳（管理番号・名称・状態・担当グループ・利用者・設置場所・版）。 |
| `assist_api_usage` | それ以外 | — | 実行の記録: 外部 AI の利用量（目的・提供者・モデル・成否・usage）。 |
| `assist_dialog_turns` | それ以外 | — | 履歴: 対話型一次対応の質問と回答のターン記録。 |
| `assist_dialogs` | それ以外 | — | 一時の状態: 対話型一次対応の進行状態（質問・段階・状態・理由）。 |
| `assist_escalation_receipts` | それ以外 | — | 実行の記録: 自動エスカレーションの受領記録。 |
| `assist_escalations` | それ以外 | — | 実行の記録: AI 支援からのグループ転送・エスカレーションの記録。 |
| `assist_external_approvals` | 正本 | AI支援の設定・承認 | 外部 AI の提供者別の承認版（版・提供者・用途・モデル・承認イベント）。現在の用途は `draft`・`policy`・`knowledge` だけで、履歴に旧 `reply`・`routing` を表示できる。 |
| `assist_knowledge_runs` | それ以外 | — | 実行の記録: AI による記事下書き実行の状態・結果・リンク。 |
| `assist_modes` | 正本 | AI支援の設定・承認 | AI 支援の動作モードの版（観測・限定・全対象の設定）。 |
| `assist_publication_clock` | それ以外 | — | 一時の状態: 記事公開・規程承認・停止で増える版番号（再構築処理なし）。 |
| `assist_reply_evaluations` | それ以外 | — | 実行の記録: 自動返信の評価結果（判定・理由・プレビュー）。 |
| `assist_reply_jobs` | それ以外 | — | ジョブの待ち行列: 自動返信ジョブの状態・結果・返信リンク。 |
| `assist_reply_outcomes` | それ以外 | — | 実行の記録: 自動返信後の利用者応答・フォロー結果。 |
| `assist_reply_policies` | 正本 | AI支援の設定・承認 | 自動返信ポリシーの版（提供者・対象記事・判定設定）。新しい版の提供者は `off`/`local` だけで、旧外部 AI の版は停止中として扱う。 |
| `assist_reply_reviews` | それ以外 | — | 実行の記録: 自動返信レビューの指摘記録。 |
| `assist_routing_jobs` | それ以外 | — | ジョブの待ち行列: 自動転送ジョブの状態・判断・結果・根拠。 |
| `assist_routing_policies` | 正本 | AI支援の設定・承認 | 自動転送ポリシーの版（提供者・経路・同意条件）。新しい版の提供者は `off`/`local` だけで、旧外部 AI の版は停止中として扱う。 |
| `assist_shadow_cases` | それ以外 | — | 実行の記録: 観測モードで受けたケースの記録。 |
| `assist_watch_cases` | それ以外 | — | 実行の記録: 品質監視のケースごとの観測記録。 |
| `assist_watch_reviews` | 正本 | AI支援の設定・承認 | 監視停止版の確認記録（版・確認者・原因・確認時刻）。 |
| `assist_watch_signals` | それ以外 | — | 実行の記録: 品質監視のシグナル（種別・時刻・イベントID）。 |
| `assist_watch_stops` | 正本 | AI支援の設定・承認 | 品質監視の停止版（版・チケット・理由・影響件数・停止時刻）。 |
| `attachments` | 正本 | チケット・会話・添付 | 添付のメタデータ（対象・アップロード者・ファイル名・ハッシュ・検査状態・R2キー）。 |
| `automation_cursors` | それ以外 | — | 一時の状態: 自動化の担当者割当カーソル（グループごとの前回利用者）。 |
| `automation_draft` | 正本 | 自動化とDraflow | 自動化ルールの下書き（ルールJSON・基準版・版・更新者）。 |
| `automation_revisions` | 正本 | 自動化とDraflow | 自動化ルールの公開版（版・ルール・チェックサム・公開者）。 |
| `automation_run_results` | それ以外 | — | 実行の記録: 自動化実行による担当者・優先度の結果。 |
| `automation_runs` | それ以外 | — | 履歴: 自動化ルールの実行記録（条件・操作・結果・チケット）。 |
| `automation_state` | 正本 | 自動化とDraflow | 自動化ルールの現在版ポインタと版。 |
| `catalog_approval_delegations` | 正本 | サービスカタログ・申請・承認 | 承認の代理委任（委任者・代理・期間・理由・状態・取消記録）。 |
| `catalog_approvals` | 正本 | サービスカタログ・申請・承認 | サービス申請の承認判断（版・段階・判断者・判断・理由・イベントID）。 |
| `catalog_approver_handovers` | 正本 | サービスカタログ・申請・承認 | 承認者の引継ぎ履歴（申請・段階・旧承認者・後任・イベント連番）。 |
| `catalog_designer_drafts` | 正本 | サービスカタログ・申請・承認 | カタログ品目の公開前下書き（項目定義・ワークフロー・基準版・版）。 |
| `catalog_items` | 正本 | サービスカタログ・申請・承認 | カタログ品目の現在公開版ポインタ。 |
| `catalog_managers` | 正本 | 利用者・部署・所属 | 上長承認の対応表（利用者・承認者）。`users.manager_id` とトリガーで双方向同期し、専用の再構築処理はない。連携会社では上長が基盤の写しになる（表2参照）。 |
| `catalog_owners` | 正本 | サービスカタログ・申請・承認 | カタログ品目ごとのオーナー承認者。 |
| `catalog_request_steps` | 正本 | サービスカタログ・申請・承認 | 申請ワークフローの段階ごとの承認判断（権限・委任元・理由・版ダイジェスト）。 |
| `catalog_requests` | 正本 | サービスカタログ・申請・承認 | サービス申請の現在状態（品目・版・依頼者・上長・オーナー・内容版・結果チケット）。 |
| `catalog_revisions` | 正本 | サービスカタログ・申請・承認 | カタログ品目の公開版（入力項目・ワークフロー・受付グループ・版）。 |
| `catalog_submissions` | 正本 | サービスカタログ・申請・承認 | 申請の内容版ごとの回答スナップショット。 |
| `catalog_user_handovers` | 正本 | サービスカタログ・申請・承認 | 上長・固定承認者の引継ぎ履歴（旧利用者・後任・イベント連番）。 |
| `change_approvals` | 正本 | 変更管理 | 変更の承認依頼（版・スナップショット・承認者・期限）。 |
| `change_assets` | 正本 | 変更管理 | 変更の対象資産と紐付け時の資産版。 |
| `change_backouts` | 正本 | 変更管理 | 変更の切戻し結果（結果ID・状態・要約・実施者）。 |
| `change_decisions` | 正本 | 変更管理 | 変更の承認判断（承認依頼・版・判断・理由・判断者）。 |
| `change_results` | 正本 | 変更管理 | 変更の実施結果（版・結果・テスト・切戻し有無・開始終了時刻）。 |
| `change_reviews` | 正本 | 変更管理 | 変更の事後レビュー（結果・判断・原因・教訓・レビュー担当）。 |
| `change_revisions` | 正本 | 変更管理 | 変更の版ごとのスナップショットと編集理由。 |
| `changes` | 正本 | 変更管理 | 変更の現在状態（対象・承認・計画・実施時刻・版・状態）。 |
| `chat_threads` | それ以外 | — | 模擬の相手先: 模擬チャットのスレッドと利用者・チケット/申請の対応。 |
| `ci_change_activity` | それ以外 | — | 履歴: 変更操作イベントと対象資産の対応を保持する投影表。専用の再構築処理はなく、マイグレーション時の埋め戻しと今後の追記だけ。 |
| `delivery_attempts` | それ以外 | — | 実行の記録: 配送メッセージの試行結果と詳細。 |
| `delivery_destinations` | 正本 | 通知設定とサポート提案 | 通知先の設定（利用者・チャネルごとの模擬アドレスと有効状態）。 |
| `external_stops` | 正本 | 外部連携の停止設定 | 外部への返却と送信の種類・対象ごとの停止・再開の版（版・種類・対象・停止状態・操作イベント・日時）。追記専用で変更・削除できない。 |
| `delivery_event_dispatches` | それ以外 | — | 実行の記録: 配送イベントを展開した消費者の処理済み記録。 |
| `delivery_events` | それ以外 | — | 送信予定: チケット・申請などの変更トリガーが作る配送イベントの待ち行列。 |
| `delivery_messages` | それ以外 | — | 送信予定: 配送イベントから作ったメッセージと再試行待ちを含む送信状態。 |
| `delivery_preferences` | 正本 | 通知設定とサポート提案 | 利用者の通知種別ごとのメール・Slack・Teams の受信設定。 |
| `delivery_sink` | それ以外 | — | 送信の控え: 模擬配送で送ったメール・Slack・Teams の内容と日時。 |
| `delivery_work_job_events` | それ以外 | — | 実行の記録: 作業ジョブの状態遷移履歴。 |
| `delivery_work_job_results` | それ以外 | — | 実行の記録: 承認済み作業ジョブの実行結果・チェックサム。 |
| `delivery_work_jobs` | それ以外 | — | ジョブの待ち行列: 承認付き作業ジョブの依頼・承認状態・試行回数。 |
| `departments` | 正本 | 利用者・部署・所属 | 部署（名称・親部署・部署長・版）。連携会社では同期で作られ、名称は基盤の写しになる（表2参照）。 |
| `feedback` | 正本 | ナレッジ記事・下書き・評価 | 記事の役立った・役立たない評価（記事版・利用者）。 |
| `fulfillment_templates` | 正本 | 完了タスクのひな形と作業項目 | 入社・退職・機器準備などの完了タスクのひな形（品目・版・作業項目・期限・確認種別）。 |
| `governance_access_events` | それ以外 | — | 監査: 監査人による監査・レビュー・復元確認などのアクセス記録。 |
| `governance_auditor_grants` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 監査人の閲覧権限の付与（対象・付与者・期間・閲覧範囲・理由・イベントID）。 |
| `governance_auditor_revocations` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 監査人権限の取消（対象付与・取消者・理由・イベントID）。 |
| `governance_restore_checks` | それ以外 | — | 実行の記録: 復元レポートに対する監査確認の結果（確認者・状態・検証結果）。 |
| `governance_retention_policies` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 保全方針の設定（保持期間の種類ごとの保持日数・処分方法・対象表・根拠・法的状態）。 |
| `governance_review_completions` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 権限棚卸しレビューの完了結果（対象件数・判断件数・要約・ハッシュ・完了者）。 |
| `governance_review_decisions` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 権限棚卸しレビューの対象者ごとの判断（維持・変更などと理由・判断者）。 |
| `governance_review_events` | それ以外 | — | 履歴: 権限棚卸しレビューの状態遷移（作成・スナップショット・完了・取消）。 |
| `governance_review_subjects` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 権限棚卸しレビューの対象者スナップショット（役割・有効・所属・権限・割当）。 |
| `governance_reviews` | 正本 | ガバナンス（監査人・権限棚卸し・保全） | 権限棚卸しレビューの件名・対象期間・状態・作成者・監督者・版。 |
| `inbox_reads` | それ以外 | — | 実行の記録: 受信箱の対象ごとの既読記録（利用者・対象・版）。 |
| `integration_ai_preferences` | 正本 | AI支援の設定・承認 | ローカル AI 検索の本人オプトイン設定（利用者・有効・更新時刻）。 |
| `integration_ai_queries` | それ以外 | — | 実行の記録: ローカル AI 検索の質問・回答・引用・結果件数。 |
| `integration_conflicts` | それ以外 | — | ジョブの待ち行列: 模擬 SCIM 同期で競合した利用者の未解決・解決記録。 |
| `integration_connections` | 正本 | 開発用の模擬連携の接続設定 | 開発用の模擬連携の接続状態（連携元・種別・表示名・機能・状態・版）。本番の業務データではない。 |
| `integration_external_ids` | ほかから受け取った写し | — | 模擬 SCIM・資産同期が受け取った外部IDとローカルIDの対応。外部IDの値は送り手が決め、同期のたびに更新する。 |
| `integration_idp_assertions` | それ以外 | — | 監査: 模擬 IdP が発行・消費したアサーションの記録（発行元・対象・期限・消費日時）。 |
| `integration_idp_sessions` | それ以外 | — | 一時の状態: 模擬 IdP の連携専用セッションのハッシュと期限・失効。 |
| `integration_inbound_messages` | それ以外 | — | 実行の記録: 模擬メール・チャット受信の外部メッセージID・処理結果・チケット/返信リンク。 |
| `integration_job_events` | それ以外 | — | 実行の記録: 模擬連携ジョブの作成・処理・結果の履歴。 |
| `integration_jobs` | それ以外 | — | ジョブの待ち行列: 模擬連携の利用者・グループ・資産同期ジョブの状態と試行回数。 |
| `integration_sync_runs` | それ以外 | — | 実行の記録: 模擬 SCIM 同期の実行状態・要約・件数。 |
| `integration_test_runs` | それ以外 | — | 実行の記録: 模擬連携の契約試験の実行結果・チェック内容。 |
| `local_migrations` | それ以外 | — | 適用済みの移行: ローカル DB に適用済みのマイグレーション版の台帳。 |
| `local_sessions` | それ以外 | — | 一時の状態: 画面ログインのセッショントークンのハッシュと有効期限。 |
| `memberships` | 正本 | 利用者・部署・所属 | 利用者とサポートグループの所属。連携会社でも SURF が正本（SCIM Groups とは別）。 |
| `monthly_reports` | 正本 | 満足度調査・月次レポート | 確定した月次レポートの数値・送信件数・スキップ件数・実行者・確定時刻。確定後は更新・削除不可で、再計算・再構築の処理はない。 |
| `oncall_rotations` | 正本 | 不在・当番 | グループの当番設定（対象グループ・メンバー順・交代日数・開始日・有効・版）。 |
| `operation_notes` | 正本 | 操作の理由・コメント | 人が入力した理由・コメント本文の唯一の保存先（最長4000文字）。`operations.detail` には本文を入れず `reasonRecorded` だけを残す。更新不可、保持期間のため削除は許可。 |
| `operations` | それ以外 | — | 監査: 操作の受付・監査台帳（操作ID・行為・対象・結果・時刻・監査用の要約）。本文の自由記述は原則ここに置かない。 |
| `outage_tickets` | 正本 | 障害告知 | 障害告知とチケットの関連（告知・チケット・紐付け者・日時）。 |
| `outage_updates` | 正本 | 障害告知 | 障害告知の更新（状態・本文・公開範囲・返信・解決・投稿者・日時）。 |
| `outages` | 正本 | 障害告知 | 障害告知の現在状態（題名・症状・回避策・状態・公開・グループ・分類・開始終了）。 |
| `policy_auto_jobs` | それ以外 | — | ジョブの待ち行列: 規程の自動返信ジョブの状態・上限・許可版・返信リンク。 |
| `policy_auto_outcomes` | それ以外 | — | 実行の記録: 規程の自動返信後のフォロー結果。 |
| `policy_clauses` | 作り直せるもの | — | 承認済み規程版の本文を `splitClauses` と `indexClauses` で分割・正規化した条項索引。承認時に作り、起動時は `backfillPolicyClauses` が未作成の承認版を作り直す。 |
| `policy_corrections` | 正本 | 規程・規程の版・訂正 | 規程に基づく自動返信の訂正確認の判断（元返信・判断・訂正版・理由・根拠）。 |
| `policy_decisions` | 正本 | 規程・規程の版・訂正 | 規程版の承認・差戻し・却下・取消の判断（判断者・理由・日時）。 |
| `policy_impact_drafts` | 正本 | 規程・規程の版・訂正 | 記事訂正の影響確認の根拠記録（記事下書き・イベントID・根拠の版とハッシュ）。 |
| `policy_reply_grants` | 正本 | 規程・規程の版・訂正 | 規程条項の自動返信許可の版（許可・停止の連番・条文番号・ハッシュ）。 |
| `policy_reply_stops` | 正本 | 規程・規程の版・訂正 | 記事版ごとの自動返信停止（記事・版・規程・理由・停止日時・原因）。 |
| `policy_review_events` | 正本 | 規程・規程の版・訂正 | 規程の定期見直しの判断記録（版・連番・担当者・見直し/維持/改訂/廃止・理由）。 |
| `policy_review_reads` | それ以外 | — | 実行の記録: 規程見直し通知の利用者ごとの既読記録。 |
| `policy_versions` | 正本 | 規程・規程の版・訂正 | 規程の版（規程番号・版・題名・主管・適用期間・区分・公開範囲・本文・原本ハッシュ・承認者）。 |
| `policy_withdrawals` | 正本 | 規程・規程の版・訂正 | 規程の取消（規程番号・取消した版・実行者・理由・日時）。 |
| `replies` | 正本 | チケット・会話・添付 | チケットの返信（公開・非公開・本文・投稿者・作成時刻・引用記事版）。 |
| `reply_template_uses` | それ以外 | — | 実行の記録: 返信テンプレートの利用履歴（テンプレート・利用者・チケット・返信）。 |
| `reply_templates` | 正本 | 返信テンプレート | 定型返信の文面・公開範囲（個人・グループ・全体）・次状態・引用記事版・有効状態。 |
| `report_mailings` | それ以外 | — | 送信の控え: 月次レポートを模擬送信した宛先・件名・本文・送信時刻。 |
| `report_recipients` | 正本 | 満足度調査・月次レポート | 月次レポートの宛先設定（利用者・有効・版・更新者）。 |
| `restore_reports` | それ以外 | — | 実行の記録: バックアップ・復元の検証結果（対象・ハッシュ・件数・ACL・検索・履歴・チェック）。 |
| `retention_checks` | それ以外 | — | 一時の状態: 保持削除の一括処理で期限と件数を確かめる表。処理の最後に空にする。 |
| `retention_ends` | それ以外 | — | 一時の状態: 保持期間の終了日を記録する台帳（表名・対象ID・終了日時）。 |
| `retention_erased` | それ以外 | — | 履歴: 保持期間を過ぎて氏名などを消した利用者の記録（利用者ID・消去日時）。 |
| `retention_expired` | それ以外 | — | 一時の状態: 保持削除の一括処理の中だけで使う削除対象の行一覧。処理の最後に空にする。 |
| `retention_files` | それ以外 | — | ジョブの待ち行列: R2 から削除する添付・規程原本のキー（書き込み中の予約を含む）と試行回数。 |
| `retention_state` | それ以外 | — | 一時の状態: 時計停止の記録・走査の続き位置・最後の削除と失敗の時刻・復元後の保持削除の保留（`restore_pending`）を持つ 1 行。 |
| `saas_license_assignments` | 正本 | SaaS ライセンス | SaaS ライセンスの席の割当・解除（利用者・割当者・解除理由・日時・版）。 |
| `saas_licenses` | 正本 | SaaS ライセンス | SaaS ライセンス台帳（名称・ベンダー・グループ・席数・費用・更新日・版）。 |
| `sla_calendar_revisions` | 正本 | 対応期限（SLA） | SLA の営業日・勤務時間・休日・通知猶予・エスカレーション設定の版。 |
| `sla_calendar_state` | 正本 | 対応期限（SLA） | SLA カレンダーの現在適用版ポインタと版。 |
| `sla_category_routes` | 正本 | 対応期限（SLA） | チケット分類ごとの担当グループ経路（分類・グループ・有効・版）。 |
| `sla_policies` | 正本 | 対応期限（SLA） | SLA の優先度別目標（初回応答・解決の分数・有効・版）。 |
| `support_groups` | 正本 | 利用者・部署・所属 | SURF のサポートグループ（名称・有効・後継グループ・版）。SCIM Groups とは別。 |
| `support_proposal_events` | それ以外 | — | 履歴: サポート提案の状態遷移（提案・採用・見送り・承認・実行）。 |
| `support_proposal_runs` | それ以外 | — | 実行の記録: サポート提案の模擬実行結果とチェックサム。 |
| `support_proposal_templates` | 正本 | 通知設定とサポート提案 | サポート提案のひな形（分類・題名・助言・手順・実行種別・有効）。 |
| `surf_app_contacts` | ほかから受け取った写し | — | 起動時に会社設定の `contacts` から作る連絡先一覧。SURF では編集しない。 |
| `surf_case_admissions` | それ以外 | — | 回数制限: 外部照会の受付枠（クライアント・時刻）。完了記録がない場合は中断として扱う。 |
| `surf_case_links` | 正本 | 外部参照の対応と閲覧保留 | 外部参照（source・external_ref）と SURF のチケット/申請 ID の対応。受入/提出時に SURF が確定する。 |
| `surf_case_reads` | それ以外 | — | 監査: 外部照会の結果・件数・所要の記録（クライアント・種別・操作・結果）。 |
| `surf_case_viewers` | それ以外 | — | 一時の状態: 本人確認トークンのハッシュとセッション・有効期限の対応。 |
| `surf_catalog_owner_policy` | ほかから受け取った写し | — | 起動時に会社設定の `catalogOwners` から作るオーナー方針。 |
| `surf_certificates` | 正本 | 資産台帳・機器・契約・棚卸し | 資産の消去・廃棄証明（資産・種別・添付・ハッシュ・イベントID）。 |
| `surf_channel_messages` | それ以外 | — | 模擬の相手先: 模擬メール・チャットの送受信メッセージの対応記録。 |
| `surf_company` | それ以外 | — | 一時の状態: 起動中の会社の会社ID・照合値・実行ごとの印。会社設定の写しではなく環境の識別情報。 |
| `surf_contract_attempts` | それ以外 | — | 実行の記録: 委託者ID発行・解除の試行ごとの前後状態と結果。 |
| `surf_contract_bindings` | ほかから受け取った写し | — | 作業開始時に会社設定の Okta 接続情報または模擬値を保存した結合情報。 |
| `surf_contract_jobs` | それ以外 | — | ジョブの待ち行列: 委託者ID発行・解除の作業ジョブの状態・結果・版。 |
| `surf_contract_locks` | それ以外 | — | 一時の状態: 委託者ID作業の外部呼び出しを直列化する期限付きロック。 |
| `surf_contract_order` | それ以外 | — | 実行の記録: 外部委託者IDごとに最後に発行したチケット番号の順序制御状態。 |
| `surf_count_items` | 正本 | 資産台帳・機器・契約・棚卸し | 棚卸し対象ごとの基準・期待値・実査状態・メモ・版。 |
| `surf_count_mail` | それ以外 | — | 送信の控え: 棚卸し依頼・催促メールの模擬送信内容と日時。 |
| `surf_counts` | 正本 | 資産台帳・機器・契約・棚卸し | 棚卸しキャンペーン（題名・開始終了時刻・作成/終了者）。 |
| `surf_device_attempts` | それ以外 | — | 実行の記録: 端末配布・確認作業の試行結果と状態。 |
| `surf_device_jobs` | それ以外 | — | ジョブの待ち行列: 端末配布・確認の作業ジョブ状態・資産・アプリ・版。 |
| `surf_df_drafts` | 正本 | 自動化とDraflow | Draflow の下書き（版・定義・公開版・有効・復元元）。 |
| `surf_df_jobs` | それ以外 | — | ジョブの待ち行列: Draflow の遅延・適用ジョブの状態・結果・トレース。 |
| `surf_df_publications` | 正本 | 自動化とDraflow | Draflow の公開版（版・定義・公開者・実行者・復元元）。 |
| `surf_draft_access` | それ以外 | — | 監査: 外部下書きの作成・参照・結果の記録（クライアント・目的・下書きID）。 |
| `surf_draft_operations` | それ以外 | — | 実行の記録: 外部下書きの操作IDごとの重複防止と結果の対応。 |
| `surf_draft_payloads` | ほかから受け取った写し | — | 外部送信者が渡した下書き回答の控え。SURF は内容を編集せず、提出・破棄・期限切れで消す。提出時は本人が確認した回答を申請へ保存する。 |
| `surf_entra_bindings` | ほかから受け取った写し | — | 会社設定の `entraLinks` から作る外部IDと SURF 利用者の対応。 |
| `surf_entra_runs` | それ以外 | — | 実行の記録: 模擬 Entra ディレクトリ同期の revision・変更要約・適用日時。 |
| `surf_equipment` | 正本 | 資産台帳・機器・契約・棚卸し | 資産の機器情報（資産・種別・製品・部署）。 |
| `surf_expiry_mail` | それ以外 | — | 送信の控え: 契約期限通知の模擬送信先・件名・本文・日時。 |
| `surf_external_targets` | それ以外 | — | 監査: 外部返却の対象対応（相関ID・対象種別・対象ID）。監査行と同じバッチで記録する。 |
| `surf_followups` | それ以外 | — | 履歴: インシデントのフォロー・タイムアウト・自動クローズの実行記録。 |
| `surf_fulfillment_pins` | 正本 | サービスカタログ・申請・承認 | 完了タスクのひな形を申請から固定した版（申請・版）。 |
| `surf_incident_proposals` | 正本 | 外部受付（起票候補・申請下書き） | 外部から受けたインシデント起票候補の受付レコード（参照・グループ・状態・版・期限・確認/却下・作成チケット）。入力本文は `surf_proposal_payloads` が持ち、状態と確認は SURF が決める。 |
| `surf_incidents` | 正本 | チケット・会話・添付 | チケットの会社 intake 状態（段階・開始時刻・影響度・緊急度・分類・周期）。 |
| `surf_inspections` | 正本 | 資産台帳・機器・契約・棚卸し | 棚卸しの実査結果（キャンペーン・資産・スポット確認版・結果・メモ）。 |
| `surf_intune_results` | 作り直せるもの | — | `src/asset-review.ts` の `collect` が `surf_mock_devices`・資産・利用者からビュー `surf_intune_compare` を再計算し、`surf_intune_results` を削除して作り直す比較結果。 |
| `surf_intune_runs` | それ以外 | — | 実行の記録: 模擬 Intune 収集の日次実行日時とイベントID。結果表は作り直せるが、この実行記録は作り直さない。 |
| `surf_ledger_exports` | それ以外 | — | 実行の記録: 権限の控えの自動書き出しが最後に成功した控えの作成時刻（1 行）。監視の状態照会が読む。 |
| `surf_loan_moves` | それ以外 | — | 履歴: 機器貸与の状態遷移履歴（親チケット・資産・前後状態・版）。 |
| `surf_loans` | 正本 | 資産台帳・機器・契約・棚卸し | 機器貸与の状態（申請・親チケット・種別・受取方法・資産・状態・版）。 |
| `surf_mail_decisions` | それ以外 | — | 実行の記録: 承認依頼メールを処理済みとして使った記録。 |
| `surf_manager_queue` | 正本 | サービスカタログ・申請・承認 | 上長未解決で保留した申請の待ち行列（申請・内容版・依頼者・回答・状態・版）。 |
| `surf_mock_accounts` | それ以外 | — | 模擬の相手先: 模擬 Okta の委託者アカウント状態（有効・グループ・版・最終チケット）。 |
| `surf_mock_apps` | それ以外 | — | 模擬の相手先: 模擬端末プロバイダーのアプリ一覧（アプリID・名称・有効）。 |
| `surf_mock_deployments` | それ以外 | — | 模擬の相手先: 模擬端末プロバイダーのアプリ配布状態（端末・アプリ・導入有無・試行・版）。 |
| `surf_mock_devices` | それ以外 | — | 模擬の相手先: 模擬端末プロバイダーの端末（端末ID・資産・シリアル・利用者・OS・管理有無）。 |
| `surf_moves` | 正本 | 資産台帳・機器・契約・棚卸し | 資産の棚卸し・ディレクトリ変更で提案された異動の確認待ち・判断（前後スナップショット・状態・判断イベント）。 |
| `surf_notice_templates` | ほかから受け取った写し | — | 起動時に会社設定の `noticeTemplates` から作る通知文面。 |
| `surf_oidc_sessions` | それ以外 | — | 一時の状態: OIDC ログインで作ったセッションの印（token ハッシュ）。 |
| `surf_oidc_states` | それ以外 | — | 一時の状態: OIDC 認可の state・binding・nonce・PKCE・戻り先・期限。 |
| `surf_owner_resets` | それ以外 | — | 履歴: オーナー方針の変更で承認待ち申請を差し戻した記録。 |
| `surf_proposal_access` | それ以外 | — | 監査: 外部インシデント提案の受付・照会・結果の記録（クライアント・目的・候補ID）。 |
| `surf_proposal_operations` | それ以外 | — | 実行の記録: 外部インシデント提案の操作IDごとの重複防止と結果の対応。 |
| `surf_proposal_payloads` | 正本 | 外部受付（起票候補・申請下書き） | 起票候補の本文。外部送信者の入力を初期値とし、担当者の review が `surf_proposal_payloads` を更新して候補の値を決める。受入でチケット本文になる。 |
| `surf_proposal_reviews` | 正本 | 外部受付（起票候補・申請下書き） | 起票候補の担当者確認受領（版・ハッシュ・確認者・権限版・期限）。 |
| `surf_reply_policy` | ほかから受け取った写し | — | 起動時に会社設定から作る返信方針（有効・承認専任者一覧）。 |
| `surf_report_reads` | それ以外 | — | 監査: 集計 API の閲覧記録（クライアント・目的・時刻）。 |
| `surf_report_recovery` | それ以外 | — | 送信予定: 月次レポートで宛先不明のため送れなかった利用者と送信本文の固定控え。再送対象を決める。 |
| `surf_request_drafts` | 正本 | 外部受付（起票候補・申請下書き） | 外部申請下書きの受付レコード（参照・品目・版・グループ・宛先・期限・状態・版）。値は SURF の規約と設定で決まり、回答本文は `surf_draft_payloads` が写しとして持つ。提出で `catalog_requests` になる。 |
| `surf_request_read_holds` | 正本 | 外部参照の対応と閲覧保留 | 外部照会の保留状態（申請・依頼者・版）。部署異動や承認取消で現行の解除を取り消す。 |
| `surf_request_read_releases` | 正本 | 外部参照の対応と閲覧保留 | 外部照会の保留解除の判断記録（申請・クライアント・閲覧者・範囲・認可版・イベントID）。 |
| `surf_restore_pending` | それ以外 | — | 一時の状態: 復元後に権限の控えを適用するまで起動を止める復元待ちのマーカー。適用で消し、`retention_state.restore_pending` に引き継ぐ。 |
| `surf_routing_resets` | それ以外 | — | 履歴: ディレクトリ変更で承認待ち申請を差し戻し・再経路にした記録。 |
| `surf_scheduled_runs` | それ以外 | — | 実行の記録: 定時の処理のタスクごとの最後に成功した時刻と使った鍵の期限。監視の状態照会が読む。 |
| `surf_scim_gates` | それ以外 | — | 一時の状態: SCIM 更新・削除の同一トランザクション内の排他制御行。 |
| `surf_scim_group_members` | ほかから受け取った写し | — | SCIM グループと SCIM 利用者のメンバー対応。`memberships` には写さない。 |
| `surf_scim_groups` | ほかから受け取った写し | — | SCIM 2.0 のグループ資源（displayName・externalId）。SURF の担当グループとは別。 |
| `surf_scim_requests` | それ以外 | — | 回数制限: SCIM 要求の60秒あたりの回数枠。時間経過で削除する。 |
| `surf_scim_users` | ほかから受け取った写し | — | SCIM 2.0 の利用者資源と `users` の対応（userName・externalId・氏名・社員番号・上長参照・削除日時）。 |
| `surf_substitutes` | 正本 | 資産台帳・機器・契約・棚卸し | 一時的な代替機器の貸与（発行・元の機器・代替・利用者・返却）。 |
| `surf_ticket_links` | 正本 | チケット・会話・添付 | チケット間の無向関連（2つのチケットID・イベントID）。 |
| `ticket_assist_reviews` | それ以外 | — | 実行の記録: AI 支援結果へのフィードバック（役立った・誤り等）。 |
| `ticket_assist_runs` | それ以外 | — | 実行の記録: AI 支援の実行状態・提案・根拠（正規の返信ではなく担当者確認用）。 |
| `ticket_intakes` | 正本 | チケット・会話・添付 | 受付時の入力スナップショット（チケット・項目・自由記述の受付内容）。 |
| `ticket_label_links` | 正本 | チケット・会話・添付 | チケットとラベルの関連（付与者・日時）。 |
| `ticket_labels` | 正本 | チケット・会話・添付 | チケットラベルの定義（名称・色・作成者）。 |
| `ticket_merge_relations` | 正本 | チケット・会話・添付 | 統合時に引き継いだ関連（元/先チケット・種別・関連ID・処分・イベントID）。 |
| `ticket_merges` | 正本 | チケット・会話・添付 | チケット統合の記録（元/先の番号と ID・理由・実行者・イベントID）。 |
| `ticket_schedule_runs` | それ以外 | — | 実行の記録: 定期チケットの実行結果（予定・チケット・失敗有無・イベントID）。 |
| `ticket_schedules` | 正本 | 定期チケット | 定期チケットの設定（名称・種別・頻度・休日条件・担当・次回実行・版）。 |
| `ticket_sla` | 正本 | 対応期限（SLA） | チケットごとの SLA 期限（作成時の目標分数・カレンダー版・初回応答/解決時刻・免除）。再計算・再構築の処理はなく、作成時の値を保持する。 |
| `ticket_sla_alerts` | 正本 | 対応期限（SLA） | SLA アラートの発生と確認状態（対象・種別・期限・残り/超過分・確認者）。 |
| `ticket_sla_due` | 作り直せるもの | — | `src/ticket-sla.ts` の `storeSlaDue` が `ticket_sla` と `ticket_sla_pauses` の閉じた停止区間・カレンダー版から `evaluateSla` で再計算して同じ期限を作り直す。 |
| `ticket_sla_events` | それ以外 | — | 履歴: SLA の初回応答・停止・解決・再開・アラートのイベント記録。 |
| `ticket_sla_pauses` | 正本 | 対応期限（SLA） | SLA の停止区間（チケット・開始終了・開始/終了者）。 |
| `ticket_sla_scan_cursors` | それ以外 | — | 一時の状態: SLA 走査の続き位置カーソル（走査者・最終更新・チケット・変更時刻）。 |
| `ticket_support_proposals` | 正本 | 通知設定とサポート提案 | チケットのサポート提案の状態（提案・採用・見送り・承認・実行の判断者と結果）。 |
| `ticket_surveys` | 正本 | 満足度調査・月次レポート | 満足度調査の回答（チケット・評価・コメント・回答時刻・担当情報）。 |
| `ticket_tasks` | 正本 | 完了タスクのひな形と作業項目 | 申請から生まれた完了タスク（親チケット・申請・ひな形項目・作業項目・期限・確認種別・担当者・状態）。 |
| `tickets` | 正本 | チケット・会話・添付 | チケットの現在状態（番号・依頼者・題名・本文・分類・優先度・状態・担当・版）。 |
| `users` | 正本 | 利用者・部署・所属 | 利用者の現在状態（ID・ログイン元/固有ID・氏名・メール・役割・部署・有効・役職・上長・言語・版）。混在テーブルで、連携会社では氏名・メール・部署・役職・上長・在籍が会社のログイン基盤の写しになる（表2参照）。定時の処理用の `system-scheduler` 行（氏名「定時の処理」、役割 requester、無効、発行元 surf-system、固有ID scheduler）は、会社に `SURF_SCHEDULER` を設定して初めて起動した時に一度だけ置き、画面の利用者候補や変更対象にしない。保持期間を過ぎて無効な行は保持削除で氏名を「削除済みの利用者」にし、`email`・`job_title`・`department`・`manager_id` を NULL、`issuer` を `urn:surf:deleted`、`subject` を自分の ID にして `role` は変えない。ここで `system-scheduler` と `surf-assist` は除外し、残っている参照がなければ行を消す。消去後の再有効化・復元はトリガーで拒否する。 |

## 会社DB以外の保存先

| 保存先 | 内容 | 分類・扱い |
|---|---|---|
| R2 `ATTACHMENTS` の `quarantine/{target_type}/{target_id}/{attachment_id}/{試行ごとのID}` | 添付のアップロード直後の隔離オブジェクト。 | 検査前の一時オブジェクト。メタデータは `attachments`。 |
| R2 `ATTACHMENTS` の `approved/{target_type}/{target_id}/{attachment_id}/{試行ごとのID}` | 検査合格後の添付実体。 | `attachments` が正本として参照する実体。期限切れで行を消した時は `retention_files` に積み、参照が残る間は消さない。 |
| R2 `ATTACHMENTS` の `policies/{policy_version_id}` | 規程の原本ファイル。 | `policy_versions` がハッシュ・サイズと本文を持つ正本の原本。期限切れで行を消した時は `retention_files` に積み、参照が残る間は消さない。 |
| 会社設定の起動時写し | `surf_app_contacts`、`surf_notice_templates`、`surf_catalog_owner_policy`、`surf_reply_policy`、`surf_entra_bindings`。 | ほかから受け取った写し。起動設定が正本で、再起動のたびに作る。`surf_company` は会社の実行時識別情報で「それ以外」。 |
| ローカル永続化とバックアップ | `.local` 等の Miniflare 永続化、`local/backup.mjs` の `manifest.json`・`data/` の D1/R2 コピー・状態ファイル、`local/restore.mjs` の復元先と `surf-restore-pending.json`・`restore-report.json`。 | バックアップは写し、復元結果は実行の記録。復元先の `restore_reports` と `surf_restore_pending` は「それ以外」。 |
| 権限の控え（`local/restore-access.mjs`） | `surf-restore-access` 形式の計画・適用。利用者・所属・委任・監査人取消・AI 承認・SCIM 資源・保留解除などの状態を運び、セッションやパスワードは含めない。 | 元データの権限状態の控え。適用時にログイン表を消し、`retention_state.restore_pending=1` を立てる。復元先の起動時に保持削除を1回実行する。 |
| 自動の権限の控え（`local/access-ledger-export.mjs`） | 稼働中の SURF が `auto-<時刻>.json` として一定間隔で書き出す `surf-restore-access` 形式の控え。既定の置き場所は会社なしの開発で `.local/ledgers/auto`、会社別で `.local/companies/<ID>/ledgers/auto`、`SURF_PERSIST` 指定時はそのパスの後に `-ledgers` を付けたフォルダ。 | 元データの権限状態の自動の控え。手動の控えと同じく適用でき、稼働中の SURF が残す数を整理する。 |
| 集計転送の履歴 `history.sqlite` | `local/summary-transfer.mjs` が出力先に作る別 SQLite。表は `binding`（接続先の範囲）と `attempts`（送信結果・再試行時刻・件数・相関ID）。 | 会社DBの表ではない。監査・実行の記録であり、再送制御に使う。 |
| ブラウザの `localStorage` | テーマ、UI の言語キャッシュ、New Ticket のローカル下書き、Teams 返信の控え。 | サーバーの正本ではない。消えると未送信の画面下書き等は失われる。記事下書きはサーバーの `article_drafts` と別。 |
| ローカル埋め込みのプロセス内キャッシュ | `local/policy-embeddings.mjs` が Swift で作る条項ベクトルの `Map`（最大4096件）。 | 会社DBにもファイルにも保存しない一時キャッシュ。`POLICY_EMBEDDINGS` が無い・失敗時はポータブル採点に戻る。 |
| サーバー側の応答後処理 | `src/index.ts` の `ExecutionContext.waitUntil()`（無ければ `await`）で `assistAfterCreate`・`assistAfterAssignment` を走らせる。 | 業務データの正本ではなく、作成/割当後の支援準備の実行。 |

## 作り直せるデータ

| データ | 正本・入力 | 作り直す処理 | 備考 |
|---|---|---|---|
| `policy_clauses` | 承認済み `policy_versions` の本文・題名 | `src/policy-clauses.ts` の `splitClauses`・`indexClauses` が承認時に条項索引を作り、起動時に `local/runtime.mjs` の `backfillPolicyClauses` が未作成の承認版を補う。 | 条項番号・見出し・本文の派生索引。 |
| `ticket_sla_due` | `ticket_sla`・`ticket_sla_pauses`・`sla_calendar_revisions` | `src/ticket-sla.ts` の `storeSlaDue` が閉じた停止区間とカレンダー版から `evaluateSla` で再計算し、同じ期限を書き直す。 | 読み取り側も同じ計算で評価できる。 |
| `surf_intune_results` | `surf_mock_devices`・`assets`・`surf_equipment`・`users` | `src/asset-review.ts` の `collect` がビュー `surf_intune_compare` から日次で全置換する。 | 実際の Intune 接続はない。 |

ビュー（`surf_count_live`・`surf_count_review`・`surf_intune_compare`・`policy_effective_heads`・`policy_calendar`・`surf_asset_ledger`・`surf_pending_managers` など）はテーブルではなく、読み取り時に計算します。セッション・ロック・カーソル・模擬の相手先・実行記録は作り直す処理がないため「それ以外」です。

## 外部AIと外部受信の境界

- SCIM 2.0 の Users は `users` と `surf_scim_users` を作成・更新し、部署と上長に応じて `departments` と `catalog_managers` を同期しますが、`users.role`・`users.language`・`memberships` は変更しません。SCIM Groups は `surf_scim_groups` と `surf_scim_group_members` だけに保存し、`support_groups`・`memberships` には写しません。
- OIDC は issuer と subject を既存利用者に照合してセッションを作るだけで、プロフィールを取り込みません。画面の `userUpdate`・`meProfile`・`meUpdate` は SCIM 管理の利用者の項目も変更できます。SCIM 管理を理由に拒否するのは `userIdentityUpdate` だけです。
- 会社別デモの模擬連携（`/api/v1/integrations`・`/api/v1/directory-sync/entra`・`/api/v1/asset-review/collect`）はローカルの模擬データだけで動き、実在の外部サービスに接続しません。会社の入口制限では `/api/v1/integrations` は 404 です。
- 外部提案・下書き・模擬メール/チャット受信は候補を作り、受入・提出・通常の受付処理でだけ業務データになります。
