# 保持期間と期限切れデータの扱い

SURF が保存するデータごとの保持期間、数え始める日、期限切れの件数の数え方、削除できる範囲を決めた文書です（Issue #58）。値はPOが2026年12月26日と27日に決めました。

- **業務データ・監査・記録の自動削除はまだ動きません。** 毎日の保持処理は期限切れの件数を数えて記録するだけです。画面と API には期限切れの件数と最後に数えた日を表示します。
- 今動く削除は、**期限切れの一時データ**（ログイン状態、OIDC の状態、回数制限の窓、ロック、模擬 IdP の一時データ、期限切れの下書き回答）を、毎日の保持処理で上限付きで消す処理だけです。
- DB の外にあるバックアップ、手動の権限の控え、暗号化した控えは、下の削除コマンドを人が実行した時だけ消します。稼働中の SURF が自動で書き出す権限の控えは、下の「自動の権限の控え」の規則で SURF が整理します。R2 の添付・規程原本の実体、CSV の書き出し、動作ログは SURF から削除しません。
- 監査の参照・利用者の復帰・最新のバックアップには例外があります。下の「例外」を参照してください。

## 決まった値

日数は 1 日 = 86,400,000 ミリ秒で数え、**数え始める日 + 日数 <= 今** の時に期限切れです。1 ミリ秒前は期限切れにしません。既定値は会社 DB の `governance_retention_policies` に置き、コードには二重に持ちません。

| 種類 id | 対象 | 既定の日数 | 数え始める日 | 会社ごとの指定 |
|---|---|---:|---|---|
| `ticket` | 問い合わせ、会話、添付、アンケート、SLA、作業、AI の対話・下書き・返信の記録、チケットに付く送信・取り込みの記録 | 1825 | 解決した日。再開したら数え直す | 可 |
| `request` | 申請と承認 | 1825 | 却下・取消の日、または作業（申請のチケット）が完了した日 | 可 |
| `change` | 変更管理、障害告知 | 1825 | 完了・中止・解決の日 | 可 |
| `knowledge` | ナレッジ、規程（版ごと） | 1825 | 公開・適用を終えた日。古い版は次の版に替わった日 | 可 |
| `asset` | 資産、機器、契約、ライセンス、棚卸し | 1825 | 廃棄・解約・無効の日 | 可 |
| `settings` | 設定、ひな形、自動化、カタログ、グループ等の古い版と無効にしたもの | 1825 | 次の版に替わった日、または無効にした日 | 可 |
| `draft` | 下書き、確定した月次レポート | 1825 | 最後に更新した日、または確定した日 | 可 |
| `user` | 利用者とその付属 | 1825 | 無効にした日。復帰したら数え直す | 可 |
| `audit` | 監査、照会の記録、変更の履歴、権限棚卸し、復元の照合 | 1825 | 記録した日 | 可 |
| `record` | 元の業務データがない送信・取り込み・AI 利用の記録 | 1825 | 記録した日（元のチケットなどがある間は一緒に残す） | 可 |
| `temporary` | ログイン状態、回数制限、ロックなどの一時データ | 30（上限） | 期限が切れた時 | 不可 |
| `backup` / `log`（DB の外） | バックアップと権限の控え、暗号化した控え、動作ログ | 30 | 作った日 | — |

- 監査の写し（`company-vault` の監査退避と `preserve-audit` の控え）は `audit` の期間（5 年、既定 1825 日）で扱います。
- 使用中のもの、未解決のもの、残っているデータから参照されているものは消しません。いま表示する件数は目安です。設定や版などは、残っているデータから参照されているものも件数に入ることがあります。
- 監査は、残っている業務データが参照する行だけ、5 年を過ぎてもそのデータと一緒に消えるまで残します。
- `temporary` は、既存のコードが消している期限（セッションの有効期限、60 秒の回数枠、ロックの期限、下書きの有効期限など）が切れた時点で消します。30 日は上限で、期限切れから 30 日を超えて残しません。有効なものは消しません。
- 削除の再実行防止・重複検知に使う行（`surf_draft_operations`、`surf_proposal_operations`、`integration_inbound_messages` の外部メッセージ ID など）は一時データにせず、記録・下書きに残します。

## 種類ごとの数え方

- **ticket**: `tickets.status` が `resolved` / `closed` で、`COALESCE(resolved_at, updated_at)` から数えます。`parent_ticket_id` と `merged_into_id` でつながるチケットは無向のまとまりとして扱い、まとまりの全員が解決・クローズになるまで数えず、全員が終わった日の中の最も遅い日から数えます。輪があっても `UNION` の再帰で止まります。再開すると `resolved_at` が NULL に戻り、数え直します。子テーブルはチケットと一緒に消します。
- **request**: `rejected` / `cancelled` は、その状態で `updated_at` が変わらないことをコードで確認しているので `updated_at` から数えます。`approved` は `ticket_id` のチケットの数え方に従います。申請中（`manager` / `owner` / `returned`）は数えません。承認の判断・段階・引継ぎ・申請内容の版は申請に従います。
- **change**: 変更管理は `completed` / `failed` / `rolled_back` / `reviewed` を `finished_at`、`cancelled` / `rejected` を `updated_at` から数えます。障害告知は `resolved` の `resolved_at` から数えます。子テーブルは変更・告知に従います。
- **knowledge**: 記事の版は、公開中の版（`articles.published_version`）を決して期限切れに数えません。公開が別の版に替わった時、または公開を止めた時に、それまでの公開版と、公開しないまま追い越された版の終了日を `retention_ends`（`article_versions`）に記録します。公開中の版がない記事（一度も公開していない記事と、公開をやめた記事）は、全版に終了日を付け、版の作成日と記録済みの終了日の遅い方から数えます。規程の版は、取消（`policy_withdrawals.withdrawn_at`）、却下・差し戻し（`policy_decisions.decided_at`）、適用期限（`expires` の翌日 00:00 JST）、次の承認版の適用開始日（`effective` の 00:00 JST）のうち、該当する終了日の早い方から数えます。`expires` はその日を含みます。記事の現在ポインタ `articles` は `current` です。
- **asset**: 資産は `status = 'retired'` にした日（トリガーで `retention_ends` に記録）、SaaS ライセンスは `active = 0` にした日（同じく `retention_ends`）だけを使い、`updated_at` では早めません。契約は `expires_on` のその日を含む日本時間の終わり（翌日 00:00 JST）、棚卸しキャンペーンは `closed` から数えます。資産の子テーブルは資産・棚卸しに従います。
- **settings**: 版を持つ設定・ひな形・自動化・カタログ・SLA カレンダーは、次の版・リビジョンが作られた日（または次の版の操作日時）から数えます。`active = 0` / `enabled = 0` / `status = 'disabled'` にした設定・グループ・定型返信・定期チケット・通知先・配信先・SLA 設定・統合設定は、無効にした日を `retention_ends` に記録し、その記録だけを使います（`updated_at` では早めません）。使用中の設定は数えません。現在の状態だけを持つ表（`governance_retention_policies`、`surf_app_contacts`、`surf_notice_templates`、`surf_mock_devices`、`surf_mock_deployments` など）は `current` です。未使用のラベル定義は作成日から数えます。
- **draft**: 下書きは最後に更新した日、確定した月次レポートは `generated_at`、外部の起票候補は未解決（`pending`）を除き更新日から数えます。未提出の外部申請下書きも更新日から数えます。外部申請下書きの回答本文 `surf_draft_payloads` は一時データとして有効期限切れで消します。
- **user**: `users.active = 1 -> 0` にした日を `retention_ends` に記録し、その記録だけを使います（`updated_at` では早めません）。`0 -> 1` に戻したら記録を消して数え直します。無効な行を直接作った時も記録します。画面、SCIM、模擬 Entra 同期、復元のどの経路でも同じトリガーで記録し、`authz_version` などは余計に進めません。すでに無効な行は移行した日から数えます。`system-scheduler` の保護行は数えません。所属・上長の対応・利用者の設定・SCIM の写しは利用者に従います。`departments` は `current`（現在の組織マスタ）です。
- **audit**: 記録した日（`occurred_at` / `created_at` / `decided_at` / `completed_at` / `checked_at` / `generated_at`、秒で保存された外部照会の記録は秒をミリ秒に換算）から数えます。`operations` は、残っている業務データの `event_id` 参照がある間は数えません。ほかの監査の行からの参照（監査権限の付与・取消など）は、この件数の計算に入れません。
- **audit（書き出し・ダウンロード）**: 集計・月次・棚卸の書き出し、添付のダウンロード用 URL の発行とダウンロード、規程の原本のダウンロードの記録も `operations` に含み、同じ `audit` の期間で数えます。
- **record**: 元のチケット、申請、変更（`delivery_messages`・`chat_threads`・`inbox_reads` の `target_type/target_id`、`delivery_events` の `aggregate_type/aggregate_id`）、規程の版（`policy_review_reads`）、月次レポート（`report_mailings`）、契約（`surf_expiry_mail`）、棚卸しの対象（`surf_count_mail`）が残っている間は数えません。元のデータがなければ、記録した日から数えます。連携のジョブ、同期、動作試験、競合と AI の利用記録は、元のチケットがないため記録が終わった日から数えます。未配送、処理中のジョブ、解決前の競合は数えません。`delivery_attempts`・`delivery_sink`・`surf_mail_decisions`・`delivery_event_dispatches`・`integration_job_events` は親の記録と一緒に扱い、件数には別に数えません。
- **temporary**: 各自の有効期限・窓から数えます。`local_sessions.expires_at` と `surf_oidc_states.expires_at` は秒、`surf_scim_requests.occurred_at` はミリ秒で 60 秒の窓、`surf_contract_locks.expires_at` はミリ秒、`integration_idp_sessions/assertions.expires_at` は秒、`surf_draft_payloads` は親の `surf_request_drafts.expires_at`（ミリ秒）、`surf_case_viewers.expires_at` はミリ秒です。`surf_oidc_sessions` は `local_sessions` を消すトリガーで消え、`surf_case_viewers` も失効したセッションと一緒に消します。1 回に表ごとに 500 件まで消し、残りは次の日に処理します。`surf_draft_payloads` は payload がある期限切れ下書きだけを順に 500 件選びます。削除件数は `operations` の `detail` に、削除の文と同じ batch の先頭で副問い合わせにより数えて記録します。

## 例外

1. **監査の参照**: 残っている業務データが `event_id` などで参照している監査の行は、5 年を過ぎても参照されなくなる（その業務データと一緒に消える）まで残します。件数でも除外します。
2. **利用者**: 無効にした日から5年で、氏名、メール、役職などを消し、「削除済みの利用者」と表示します。行は、参照がなくなった時に消します（どちらも未実装）。有効に戻した場合は `retention_ends` の記録を消して数え直し、もう一度無効にした日から数え直します。無効化のトリガーは画面・SCIM・同期・復元のすべてに効きます。
3. **最新のバックアップ**: バックアップと権限の控えの削除コマンドは、日数を過ぎていても、壊れていない（ファイルの照合に合格した）中で最も新しい 1 つを必ず残します。合格するものが 1 つもなければ何も消さずに終了コード 1 で終わります。

## 会社ごとの期間（`SURF_RETENTION`）

会社の環境変数 `SURF_RETENTION` に JSON を指定すると、業務データ・監査・記録の種類ごとに日数を変えられます。形は `SURF_SCHEDULER` と同じく起動前に厳しく検証します。

```json
{"days":{"ticket":2555,"audit":2555}}
```

- 指定できるのは `ticket`、`request`、`change`、`knowledge`、`asset`、`settings`、`draft`、`user`、`audit`、`record` だけです。`temporary` と `backup` / `log` は指定できません。
- 日数は 30〜36500 の整数です。`days` は空にできません。未知の項目、余分な項目、配列・文字列・実数などは `Invalid SURF retention settings` で起動を拒否します。
- `SURF_COMPANY_ID` がない時に指定すると、既存の `SURF_COMPANY_ID is required for company settings` で拒否します。
- 指定のない種類は DB の `governance_retention_policies` の既定値を使います。API と画面には、既定値か会社の設定か（`source: "default"` / `"company"`、`default_days`、`company_days`）を出します。
- 会社ごとの設定は `governance_retention_policies` の行を書き換えず、実行時に上書きします。一時データは常に既定の上限（30 日）で扱います。

## `system` と `current`

期間を持たない固定の扱いは、理由を 1 つずつ確認して次の表に固定しました。これ以外の表はすべて上の種類のどれかに割り当てています。

### `system`（アプリが動くための行で、業務の記録ではない）

| テーブル | 理由 |
|---|---|
| `automation_cursors` | 自動化の担当者割当カーソル。走査で作り直す現在位置。 |
| `local_migrations` | 適用済み移行の台帳。 |
| `retention_ends` | 無効化・公開停止など保持期間の数え始めとなる終了日を、表名と対象IDの組 `(table_name, target_id)` でトリガーが記録する台帳。 |
| `surf_company` | 起動中の会社の識別情報。 |
| `surf_contract_order` | 委託者ID作業のチケット番号の順序制御状態。 |
| `surf_ledger_exports` | 権限の控えの自動書き出しが最後に成功した控えの作成時刻（1 行）。監視の状態照会が読む。 |
| `surf_restore_pending` | 復元後に権限の控えを適用するまでの起動停止マーカー。 |
| `surf_scheduled_runs` | 定時処理の最後の成功時刻。監視の状態照会が読む。 |
| `surf_scim_gates` | SCIM 更新・削除の同一トランザクション内の排他制御行。 |
| `ticket_sla_scan_cursors` | SLA 走査の続き位置カーソル。 |

### `current`（現在の状態を 1 行ずつ持ち、履歴を持たないもの）

| テーブル | 理由 |
|---|---|
| `articles` | 記事ごとの現在版・公開版ポインタ。版の保持は `article_versions` が持つ。 |
| `assist_publication_clock` | 記事・規程の公開変更を数える 1 行の内部版番号。 |
| `automation_state` | 自動化ルールの現在公開版ポインタ（1 行）。 |
| `catalog_items` | カタログ品目ごとの現在公開版ポインタ。版の保持は `catalog_revisions` が持つ。 |
| `sla_calendar_state` | SLA カレンダーの現在適用版ポインタ（1 行）。 |
| `surf_catalog_owner_policy` | 起動時に会社設定から作るオーナー方針（1 行）。 |
| `surf_reply_policy` | 起動時に会社設定から作る返信方針（1 行）。 |
| `departments` | 無効・削除の経路がない現在の組織マスタ。 |
| `governance_retention_policies` | 現在の保持方針の定義。方針の変更履歴は持たない。 |
| `surf_app_contacts` | 起動時に会社設定から作り直す現在の連絡先。 |
| `surf_mock_deployments` | 模擬端末アプリ配備の現在状態。無効の列を持たない。 |
| `surf_mock_devices` | 模擬端末の現在状態。`managed` は無効化の列ではない。 |
| `surf_notice_templates` | 起動時に会社設定から作り直す現在の通知文面。 |
| `surf_scim_group_members` | SCIM グループ所属の現在の写し。 |
| `surf_scim_groups` | SCIM グループの現在の写し。無効の列を持たない。 |

## 全テーブルの一覧

会社 DB（会社なしの開発 DB と会社別の全機能 DB の和集合、復元 CLI が実行時に作る `surf_restore_pending` を含む）の全テーブルです。`follow` が親テーブル名のものは、親と一緒に消す子テーブルです。

| テーブル | 種類 | 数え方 | 消し方 |
|---|---|---|---|
| `absence_handovers` | `user` | agent_absences | 件数だけを数える（自動削除は未実装） |
| `access_events` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `agent_absences` | `user` | coalesce(cancelled_at, ends_at) | 件数だけを数える（自動削除は未実装） |
| `article_drafts` | `draft` | updated_at | 件数だけを数える（自動削除は未実装） |
| `article_reviews` | `draft` | article_drafts | 件数だけを数える（自動削除は未実装） |
| `article_versions` | `knowledge` | retention_ends（公開を終えた日）。公開中の版は数えない | 件数だけを数える（自動削除は未実装） |
| `articles` | `current` | —（固定） | 対象外（削除しない） |
| `asset_contracts` | `asset` | expires_on の日の終わり（日本時間） | 件数だけを数える（自動削除は未実装） |
| `asset_history` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `asset_relations` | `asset` | assets | 件数だけを数える（自動削除は未実装） |
| `asset_tickets` | `asset` | assets | 件数だけを数える（自動削除は未実装） |
| `assets` | `asset` | retention_ends（廃棄にした日） | 件数だけを数える（自動削除は未実装） |
| `assist_api_usage` | `record` | started_at | 件数だけを数える（自動削除は未実装） |
| `assist_dialog_turns` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_dialogs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_escalation_receipts` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_escalations` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_external_approvals` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `assist_knowledge_runs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_modes` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `assist_publication_clock` | `current` | —（固定） | 対象外（削除しない） |
| `assist_reply_evaluations` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_reply_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_reply_outcomes` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_reply_policies` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `assist_reply_reviews` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_routing_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_routing_policies` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `assist_shadow_cases` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_watch_cases` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_watch_reviews` | `settings` | 次の版の reviewed_at | 件数だけを数える（自動削除は未実装） |
| `assist_watch_signals` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `assist_watch_stops` | `settings` | 次の版の stopped_at | 件数だけを数える（自動削除は未実装） |
| `attachments` | `ticket` | tickets/catalog_requests | 件数だけを数える（自動削除は未実装） |
| `automation_cursors` | `system` | —（固定） | 対象外（削除しない） |
| `automation_draft` | `draft` | updated_at | 件数だけを数える（自動削除は未実装） |
| `automation_revisions` | `settings` | 次の版の published_at | 件数だけを数える（自動削除は未実装） |
| `automation_run_results` | `ticket` | automation_runs | 件数だけを数える（自動削除は未実装） |
| `automation_runs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `automation_state` | `current` | —（固定） | 対象外（削除しない） |
| `catalog_approval_delegations` | `settings` | coalesce(cancelled_at, ends_at) | 件数だけを数える（自動削除は未実装） |
| `catalog_approvals` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `catalog_approver_handovers` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `catalog_designer_drafts` | `draft` | updated_at | 件数だけを数える（自動削除は未実装） |
| `catalog_items` | `current` | —（固定） | 対象外（削除しない） |
| `catalog_managers` | `user` | users | 件数だけを数える（自動削除は未実装） |
| `catalog_owners` | `settings` | catalog_items | 件数だけを数える（自動削除は未実装） |
| `catalog_request_steps` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `catalog_requests` | `request` | 却下・取消の updated_at。承認済みはチケットと同じ | 件数だけを数える（自動削除は未実装） |
| `catalog_revisions` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `catalog_submissions` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `catalog_user_handovers` | `user` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `change_approvals` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `change_assets` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `change_backouts` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `change_decisions` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `change_results` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `change_reviews` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `change_revisions` | `change` | changes | 件数だけを数える（自動削除は未実装） |
| `changes` | `change` | finished_at。却下・取消は updated_at | 件数だけを数える（自動削除は未実装） |
| `chat_threads` | `record` | created_at（元のデータがある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `ci_change_activity` | `audit` | operations | 件数だけを数える（自動削除は未実装） |
| `delivery_attempts` | `record` | delivery_messages | 件数だけを数える（自動削除は未実装） |
| `delivery_destinations` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `external_stops` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `delivery_event_dispatches` | `record` | delivery_events | 件数だけを数える（自動削除は未実装） |
| `delivery_events` | `record` | created_at（元のデータがある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `delivery_messages` | `record` | delivered_at か updated_at（配送が終わったもの。元のデータがある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `delivery_preferences` | `user` | users | 件数だけを数える（自動削除は未実装） |
| `delivery_sink` | `record` | delivery_messages | 件数だけを数える（自動削除は未実装） |
| `delivery_work_job_events` | `ticket` | delivery_work_jobs | 件数だけを数える（自動削除は未実装） |
| `delivery_work_job_results` | `ticket` | delivery_work_jobs | 件数だけを数える（自動削除は未実装） |
| `delivery_work_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `departments` | `current` | —（固定） | 対象外（削除しない） |
| `feedback` | `knowledge` | article_versions | 件数だけを数える（自動削除は未実装） |
| `fulfillment_templates` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `governance_access_events` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `governance_auditor_grants` | `audit` | created_at | 件数だけを数える（自動削除は未実装） |
| `governance_auditor_revocations` | `audit` | created_at | 件数だけを数える（自動削除は未実装） |
| `governance_restore_checks` | `audit` | checked_at | 件数だけを数える（自動削除は未実装） |
| `governance_retention_policies` | `current` | —（固定） | 対象外（削除しない） |
| `governance_review_completions` | `audit` | completed_at | 件数だけを数える（自動削除は未実装） |
| `governance_review_decisions` | `audit` | decided_at | 件数だけを数える（自動削除は未実装） |
| `governance_review_events` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `governance_review_subjects` | `audit` | created_at | 件数だけを数える（自動削除は未実装） |
| `governance_reviews` | `audit` | created_at | 件数だけを数える（自動削除は未実装） |
| `inbox_reads` | `record` | read_at（元のデータがある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `integration_ai_preferences` | `user` | users | 件数だけを数える（自動削除は未実装） |
| `integration_ai_queries` | `record` | created_at | 件数だけを数える（自動削除は未実装） |
| `integration_conflicts` | `record` | resolved_at（解決したものだけ） | 件数だけを数える（自動削除は未実装） |
| `integration_connections` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `integration_external_ids` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `integration_idp_assertions` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `integration_idp_sessions` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `integration_inbound_messages` | `ticket` | tickets/catalog_requests | 件数だけを数える（自動削除は未実装） |
| `integration_job_events` | `record` | integration_jobs | 件数だけを数える（自動削除は未実装） |
| `integration_jobs` | `record` | updated_at（成功・失敗で終わったものだけ） | 件数だけを数える（自動削除は未実装） |
| `integration_sync_runs` | `record` | finished_at | 件数だけを数える（自動削除は未実装） |
| `integration_test_runs` | `record` | finished_at | 件数だけを数える（自動削除は未実装） |
| `local_migrations` | `system` | —（固定） | 対象外（削除しない） |
| `local_sessions` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `memberships` | `user` | users | 件数だけを数える（自動削除は未実装） |
| `monthly_reports` | `draft` | generated_at | 件数だけを数える（自動削除は未実装） |
| `oncall_rotations` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `operation_notes` | `audit` | operations | 件数だけを数える（自動削除は未実装） |
| `operations` | `audit` | occurred_at（残っている業務データが参照する間は数えない） | 件数だけを数える（自動削除は未実装） |
| `outage_tickets` | `change` | outages | 件数だけを数える（自動削除は未実装） |
| `outage_updates` | `change` | outages | 件数だけを数える（自動削除は未実装） |
| `outages` | `change` | resolved_at | 件数だけを数える（自動削除は未実装） |
| `policy_auto_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `policy_auto_outcomes` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `policy_clauses` | `knowledge` | policy_versions | 件数だけを数える（自動削除は未実装） |
| `policy_corrections` | `knowledge` | replies | 件数だけを数える（自動削除は未実装） |
| `policy_decisions` | `knowledge` | policy_versions | 件数だけを数える（自動削除は未実装） |
| `policy_impact_drafts` | `draft` | article_drafts | 件数だけを数える（自動削除は未実装） |
| `policy_reply_grants` | `knowledge` | policy_versions | 件数だけを数える（自動削除は未実装） |
| `policy_reply_stops` | `knowledge` | article_versions | 件数だけを数える（自動削除は未実装） |
| `policy_review_events` | `knowledge` | policy_versions | 件数だけを数える（自動削除は未実装） |
| `policy_review_reads` | `record` | read_at（規程の版がある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `policy_versions` | `knowledge` | 取り下げ・却下の日、適用期限の終わり、次の承認版の適用開始のうち早い日 | 件数だけを数える（自動削除は未実装） |
| `policy_withdrawals` | `knowledge` | policy_versions | 件数だけを数える（自動削除は未実装） |
| `replies` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `reply_template_uses` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `reply_templates` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `report_mailings` | `record` | sent_at（月次レポートがある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `report_recipients` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `restore_reports` | `audit` | generated_at | 件数だけを数える（自動削除は未実装） |
| `retention_ends` | `system` | —（固定） | 対象外（削除しない） |
| `saas_license_assignments` | `asset` | saas_licenses | 件数だけを数える（自動削除は未実装） |
| `saas_licenses` | `asset` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `sla_calendar_revisions` | `settings` | 次の版の created_at | 件数だけを数える（自動削除は未実装） |
| `sla_calendar_state` | `current` | —（固定） | 対象外（削除しない） |
| `sla_category_routes` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `sla_policies` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `support_groups` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `support_proposal_events` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `support_proposal_runs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `support_proposal_templates` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `surf_app_contacts` | `current` | —（固定） | 対象外（削除しない） |
| `surf_case_admissions` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `surf_case_links` | `ticket` | tickets/catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_case_reads` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `surf_case_viewers` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `surf_catalog_owner_policy` | `current` | —（固定） | 対象外（削除しない） |
| `surf_certificates` | `asset` | assets | 件数だけを数える（自動削除は未実装） |
| `surf_channel_messages` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_company` | `system` | —（固定） | 対象外（削除しない） |
| `surf_contract_attempts` | `ticket` | surf_contract_jobs | 件数だけを数える（自動削除は未実装） |
| `surf_contract_bindings` | `ticket` | surf_contract_jobs | 件数だけを数える（自動削除は未実装） |
| `surf_contract_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_contract_locks` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `surf_contract_order` | `system` | —（固定） | 対象外（削除しない） |
| `surf_count_items` | `asset` | surf_counts | 件数だけを数える（自動削除は未実装） |
| `surf_count_mail` | `record` | sent（棚卸しの対象がある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `surf_counts` | `asset` | closed（終わった棚卸しだけ） | 件数だけを数える（自動削除は未実装） |
| `surf_device_attempts` | `ticket` | surf_device_jobs | 件数だけを数える（自動削除は未実装） |
| `surf_device_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_df_drafts` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `surf_df_jobs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_df_publications` | `settings` | 次の版を公開した操作の日時 | 件数だけを数える（自動削除は未実装） |
| `surf_draft_access` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `surf_draft_operations` | `draft` | surf_request_drafts | 件数だけを数える（自動削除は未実装） |
| `surf_draft_payloads` | `temporary` | surf_request_drafts の expires_at | 毎日の一時データ削除（上限あり） |
| `surf_entra_bindings` | `user` | users | 件数だけを数える（自動削除は未実装） |
| `surf_entra_runs` | `record` | applied_at | 件数だけを数える（自動削除は未実装） |
| `surf_equipment` | `asset` | assets | 件数だけを数える（自動削除は未実装） |
| `surf_expiry_mail` | `record` | sent_at（契約がある間は数えない） | 件数だけを数える（自動削除は未実装） |
| `surf_external_targets` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `surf_followups` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_fulfillment_pins` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_incident_proposals` | `draft` | updated_at（判断が済んだものだけ） | 件数だけを数える（自動削除は未実装） |
| `surf_incidents` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_inspections` | `asset` | surf_count_items | 件数だけを数える（自動削除は未実装） |
| `surf_intune_results` | `asset` | surf_intune_runs | 件数だけを数える（自動削除は未実装） |
| `surf_intune_runs` | `record` | collected | 件数だけを数える（自動削除は未実装） |
| `surf_ledger_exports` | `system` | —（固定） | 対象外（削除しない） |
| `surf_loan_moves` | `asset` | surf_loans | 件数だけを数える（自動削除は未実装） |
| `surf_loans` | `asset` | tickets | 件数だけを数える（自動削除は未実装） |
| `surf_mail_decisions` | `record` | delivery_messages | 件数だけを数える（自動削除は未実装） |
| `surf_manager_queue` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_mock_accounts` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `surf_mock_apps` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `surf_mock_deployments` | `current` | —（固定） | 対象外（削除しない） |
| `surf_mock_devices` | `current` | —（固定） | 対象外（削除しない） |
| `surf_moves` | `asset` | assets | 件数だけを数える（自動削除は未実装） |
| `surf_notice_templates` | `current` | —（固定） | 対象外（削除しない） |
| `surf_oidc_sessions` | `temporary` | local_sessions | 毎日の一時データ削除（上限あり） |
| `surf_oidc_states` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `surf_owner_resets` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_proposal_access` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `surf_proposal_operations` | `draft` | surf_incident_proposals | 件数だけを数える（自動削除は未実装） |
| `surf_proposal_payloads` | `draft` | surf_incident_proposals | 件数だけを数える（自動削除は未実装） |
| `surf_proposal_reviews` | `draft` | surf_incident_proposals | 件数だけを数える（自動削除は未実装） |
| `surf_reply_policy` | `current` | —（固定） | 対象外（削除しない） |
| `surf_report_reads` | `audit` | occurred_at | 件数だけを数える（自動削除は未実装） |
| `surf_report_recovery` | `draft` | monthly_reports | 件数だけを数える（自動削除は未実装） |
| `surf_request_drafts` | `draft` | updated_at | 件数だけを数える（自動削除は未実装） |
| `surf_request_read_holds` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_request_read_releases` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_restore_pending` | `system` | —（固定） | 対象外（削除しない） |
| `surf_routing_resets` | `request` | catalog_requests | 件数だけを数える（自動削除は未実装） |
| `surf_scheduled_runs` | `system` | —（固定） | 対象外（削除しない） |
| `surf_scim_gates` | `system` | —（固定） | 対象外（削除しない） |
| `surf_scim_group_members` | `current` | —（固定） | 対象外（削除しない） |
| `surf_scim_groups` | `current` | —（固定） | 対象外（削除しない） |
| `surf_scim_requests` | `temporary` | occurred_at から60秒 | 毎日の一時データ削除（上限あり） |
| `surf_scim_users` | `user` | users | 件数だけを数える（自動削除は未実装） |
| `surf_substitutes` | `asset` | assets | 件数だけを数える（自動削除は未実装） |
| `surf_ticket_links` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_assist_reviews` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_assist_runs` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_intakes` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_label_links` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_labels` | `settings` | created_at（使われていないものだけ） | 件数だけを数える（自動削除は未実装） |
| `ticket_merge_relations` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_merges` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_schedule_runs` | `settings` | ticket_schedules | 件数だけを数える（自動削除は未実装） |
| `ticket_schedules` | `settings` | retention_ends（無効にした日） | 件数だけを数える（自動削除は未実装） |
| `ticket_sla` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_sla_alerts` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_sla_due` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_sla_events` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_sla_pauses` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_sla_scan_cursors` | `system` | —（固定） | 対象外（削除しない） |
| `ticket_support_proposals` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_surveys` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `ticket_tasks` | `ticket` | tickets | 件数だけを数える（自動削除は未実装） |
| `tickets` | `ticket` | resolved_at（親子・統合でつながる全部が終わった、最も遅い日） | 件数だけを数える（自動削除は未実装） |
| `users` | `user` | retention_ends（無効にした日。復帰で消える） | 件数だけを数える（自動削除は未実装） |
## DB の外のもの

| 保存先 | 内容 | 扱い |
|---|---|---|
| R2 `ATTACHMENTS` の `approved/`・`quarantine/` | 添付の実体と隔離中の実体 | `attachments` に従う。R2 の削除はまだ実装していない。 |
| R2 `ATTACHMENTS` の `policies/` | 規程原本 | `policy_versions` に従う。R2 の削除はまだ実装していない。 |
| バックアップ（`local/backup.mjs`） | `manifest.json` と `data/` | 作った日（`manifest.created_at`）から 30 日。`node local/backup.mjs prune` で削除。 |
| 権限の控え（`local/restore-access.mjs export`） | `surf-restore-access` 形式の `.json` | 作った日（`created_at`）から 30 日。`node local/restore-access.mjs prune` で削除。 |
| 自動の権限の控え（`local/access-ledger-export.mjs`） | `auto-<時刻>.json` 形式の `surf-restore-access` の `.json` | 稼働中の SURF が整理する。残すのは、いま書いたもの、新しい順に 12 個、過去 30 日の各日（日本時間）の最後の 1 個。それ以外の手動の控え、壊れた控え、シンボリックリンク、別の会社の控えには触れない。前の日の控えも残すのは、壊れたデータや空のデータから作られた控えで上書きしないため。 |
| 暗号化した控え（`local/company-vault.mjs`） | 監査退避・バックアップの `.enc` と `preserve-audit` の `.enc` | 作った日（暗号化して認証された `createdAt`）を鍵で復号して確認し、監査は 5 年、バックアップは 30 日。`node local/company-vault.mjs prune` で削除。 |
| 動作ログ | SURF はファイルに動作ログを保存しない。標準出力・標準エラーはプロセスの管理側が出す。 | 本番の置き場所で 30 日を上限にしてローテーション・削除する。SURF のコマンドでは消さない。 |
| 監視の状態ファイル（`SURF_MONITOR_STATE` と `.lock`） | 見張り役の現在の状態と排他ファイル | 業務データではない。見張り役を止めた後に手で消す。最新の 1 つだけを残す。 |
| 画面から書き出した CSV | 資産・棚卸しなどの CSV | ブラウザのダウンロード先に残る。SURF は保管・削除しない。利用者が手で消す。 |
| ブラウザの `localStorage` | テーマ、言語キャッシュ、下書き | 利用者のブラウザにだけある。消えると未送信の画面下書きは失われる。 |
| 集計転送の `history.sqlite` | 送信履歴（`binding`、`attempts`） | 会社 DB の外の監査・実行記録。30 日を上限に扱う場合は保存先でローテーションする。 |

## 削除コマンド

### バックアップ

```sh
# 予定だけを確認（何も消さない）
node local/backup.mjs prune --dir .local/backups

# 30 日を過ぎたものを消す（最も新しい壊れていない 1 つは残す）
node local/backup.mjs prune --dir .local/backups --days 30 --apply
```

- 直下のフォルダのうち、正しい `manifest.json` があり、ファイルの照合に合格した完成したバックアップだけを対象にします。日付は `manifest.created_at` から数え、ファイルの更新日時は使いません。
- 未来の日付、読めないマニフェスト、マニフェストのないフォルダ、シンボリックリンクは消さず「対象外」に出します。
- `--days` は 1〜36500 の整数です。`--dir` がシンボリックリンク、実行中のデータの場所（`d1` / `r2` がある、または復元先の印がある）、バックアップそのもの（直下にバックアップの `manifest.json` がある）の時は拒否します。
- 壊れていない中で最も新しい 1 つは日数を過ぎても残します。合格するものが 1 つもなければ何も消さず終了コード 1 です。
- 削除の前にフォルダ名を `.surf-prune-` 付きに変えてから消します。途中で失敗しても次の実行で残りを片付けます。途中の残りとして片付けるのは名前が `.surf-prune-` と 8 桁の16進で終わるものだけです。

### 権限の控え

```sh
node local/restore-access.mjs prune --dir .local/ledgers
node local/restore-access.mjs prune --dir .local/ledgers --days 30 --apply
```

バックアップと同じ規則で、直下の正しい形の `surf-restore-access` の `.json` だけを対象にし、最も新しい 1 つを残します。権限の控えの `.json` 以外のファイル、壊れた控え、未来の日付、シンボリックリンクは対象外です。稼働中の SURF が書く `auto-<時刻>.json` も同じ形の控えですが、通常の整理は「自動の権限の控え」の規則で SURF が行います。

### 自動の権限の控え

稼働中の SURF が `auto-<時刻>.json` として書き出した権限の控えは、新しい控えの内容を確かめて正式な名前を付けた後に、同じフォルダを整理します。その後のフォルダの同期や監視の指標の更新に失敗した時も整理し、失敗が続いてもファイルを増やし続けません。フォルダの同期に失敗している間に消すのは、最後の同期の後に、起動中のサーバーが書いた控えだけです。それより前の控え（再起動の前のものを含む）は、同期できるまで残します。人が実行する必要はありません。

- 対象は `auto-<時刻>.json` の形の名前で、`validateLedger` に合格し、名前と作成時刻が合い、会社が同じものだけです。別の会社の控えがあるフォルダには書き出しません。手動の控え、壊れた控え、シンボリックリンク、別の会社の控えには触れません。
- 残すのは、いま書いたもの、新しい順に 12 個、過去 30 日の各日（日本時間）の最後の 1 個です。時計が戻った時も、いま書いたものは必ず残します。いまの時刻より先の日時の控えは、個数に数えず、その時刻が来るまで消しません。
- 1 個の大きさは、残っているチケットと操作の件数で増えます。チケット 1 万件・操作 10 万件で約 5MB なので、書き出し先には 55 個分（約 275MB）以上の空きを見込みます。通常残るのは最大 41 個で、書き出しの途中の 1 個と、フォルダの同期に失敗している間に残る分を足した数です。空きが足りず書けない時は、フォルダを同期して整理してから、次の再試行で書き出します。
- 整理の失敗は書き出しの成功を取り消しません。失敗したことはログに出します。
- 前の日の控えも残すのは、壊れたデータや空のデータから作られた控えで上書きしないようにするためです。

### 暗号化した控え（`company-vault`）

監査退避・バックアップの `.enc` は、ファイルの中の認証済み `createdAt` を `SURF_VAULT_KEY` で復号して確認します。`preserve-audit` の控えも同じ形式なので同じコマンドで扱えます。

```sh
export SURF_COMPANY_ID=alpha SURF_VAULT_KEY=<32バイトの小文字16進>
node local/company-vault.mjs prune --kind audit --dir .local/alpha-copy
node local/company-vault.mjs prune --kind audit --dir .local/alpha-copy --days 1825 --apply
node local/company-vault.mjs prune --kind backup --dir .local/alpha-drill --days 30 --apply
```

- `--kind audit` の既定は 1825 日（監査の期間）、`--kind backup` の既定は 30 日です。
- 復号できない `.enc`、形式が違うファイル、未来の日付、シンボリックリンクは消さず対象外に出します。最も新しい 1 つは残し、合格するものが 1 つもなければ何も消さず終了コード 1 です。
- 受領記録（`preserve-audit` の `receipt.json`）は `.enc` ではないため対象外です。控えを消した後は、対応する受領記録も人が確認して扱います。
- 鍵をコマンドラインやリポジトリに残さないでください。
