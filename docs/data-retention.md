# 保持期間と期限切れデータの扱い

SURF が保存するデータごとの保持期間、数え始める日、期限切れの件数の数え方、削除の動きと範囲を決めた文書です（Issue #58）。値はPOが2026年12月26日と27日に決めました。

- 期限切れの業務データ・監査・記録は、会社設定 `SURF_RETENTION` の `delete:true` と定時処理の設定があるとき、日本時間の1日1回の保持処理で削除します。`delete` が無効でも一時データだけは削除します。画面と API には期限切れの件数、最後に数えた日、最後に削除した日時と件数、動作の方式（`daily` / `daily_temporary` / `clock_blocked`）を表示します。
- 削除は監査記録（`retention.run` / `retention.delete`）と、R2 の添付・規程原本の後片付けを含みます。R2 の鍵は削除の同じ batch で待ち行列 `retention_files` に積み、commit 後に1回最大 500 件ずつ消します。失敗した鍵は再試行し、まだ DB から参照されている鍵は消さずに待ち行列から外します。
- 業務データが残っている参照・利用者の行の参照・監査の参照・未解決のものは消しません。参照の確認は保持削除の対象グラフ（`src/retention-graph.ts`）のすべての辺と、外部キーでない参照にも及びます。詳細は「削除の動き」「参照がある時の扱い」を参照してください。
- DB の外にあるバックアップ、手動の権限の控え、暗号化した控えは、下の削除コマンドを人が実行した時だけ消します。稼働中の SURF が自動で書き出す権限の控えは、下の「自動の権限の控え」の規則で SURF が整理します。CSV の書き出しと動作ログは SURF から削除しません。
- 監査の参照・利用者・最新のバックアップ・時計のずれ・復元後には例外があります。下の各節を参照してください。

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
| `temporary` | ログイン状態、回数制限、ロックなどの一時データ | 30（上限・固定） | 期限が切れた時 | 不可 |
| `backup` / `log`（DB の外） | バックアップと権限の控え、暗号化した控え、動作ログ | 30（推奨。保存先は組織が決める） | 作った日 | — |

- 上の既定値は推奨値です。バックアップ・権限の控え・暗号化した控え・動作ログの保存期間と保存先は導入組織が決めますが、SURF の削除コマンドの既定は 30 日です。会社ごとに変えられるのは `SURF_RETENTION.days` の10種類だけで、`temporary` は常に 30 日固定、`backup` / `log` は `SURF_RETENTION` では変えられません。
- 監査の写し（`company-vault` の監査退避と `preserve-audit` の控え）は `audit` の期間（5 年、既定 1825 日）で扱います。監査の期間を 1825 日より短く（30〜1824 日）する設定は `SURF_RETENTION` で指定できますが、法令・監査の要件に照らして短縮してよいか組織の承認を得てから設定してください。
- 使用中のもの、未解決のもの、残っているデータから参照されているものは消しません。いま表示する件数は目安です。設定や版などは、残っているデータから参照されているものも件数に入ることがあります。
- 監査は、残っている業務データが参照する行だけ、5 年を過ぎてもそのデータと一緒に消えるまで残します。
- `temporary` は、既存のコードが消している期限（セッションの有効期限、60 秒の回数枠、ロックの期限、下書きの有効期限など）が切れた時点で消します。30 日は固定の上限で、期限切れから 30 日を超えて残しません。1回の処理は表ごとに500件までですが、期限切れから7日を過ぎた行は、同じ日に残らず消します。有効なものは消しません。時計のずれで業務データの削除を止めている間も、定時処理があれば一時データは毎日削除します（時計のずれを検知した最初のスキャンでは止めます）。
- 削除の再実行防止・重複検知に使う行（`surf_draft_operations`、`surf_proposal_operations`、`integration_inbound_messages` の外部メッセージ ID など）は一時データにせず、記録・下書きに残します。

## 種類ごとの数え方

- **ticket**: `tickets.status` が `resolved` / `closed` で、`COALESCE(resolved_at, updated_at)` から数えます。`parent_ticket_id` と `merged_into_id` でつながるチケットは無向のまとまりとして扱い、まとまりの全員が解決・クローズになるまで数えず、全員が終わった日の中の最も遅い日から数えます。輪があっても `UNION` の再帰で止まります。再開すると `resolved_at` が NULL に戻り、数え直します。子テーブルはチケットと一緒に消します。メールやチャットで受け取り、チケット・返信・申請のどれにもならなかったもの（拒否、記事の提案だけで終わったもの、ボタンが押されないままの提案）は、受信した日から数えます。チケットに付く送信・読み取りの記録（`delivery_messages`・`delivery_events`・`chat_threads`・`inbox_reads` など）は、親のチケットがある間は親と一緒に残します。親のチケットが期限切れで消える時は、まだ配送していない記録も、記録自身の保持期間に関係なく親と一緒に消します。 契約・ライセンスの更新のために自動で作ったチケットは、更新日を過ぎるまで消しません。消すと、同じ更新日のチケットをもう一度作るためです。
- **request**: `rejected` / `cancelled` は、その状態で `updated_at` が変わらないことをコードで確認しているので `updated_at` から数えます。`approved` は `ticket_id` のチケットの数え方に従います。申請中（`manager` / `owner` / `returned`）は数えません。承認の判断・段階・引継ぎ・申請内容の版は申請に従います。
- **change**: 変更管理は `completed` / `failed` / `rolled_back` / `reviewed` を `finished_at`、`cancelled` / `rejected` を `updated_at` から数えます。障害告知は `resolved` の `resolved_at` から数えます。子テーブルは変更・告知に従います。
- **knowledge**: 記事の版は、公開中の版（`articles.published_version`）を決して期限切れに数えません。公開が別の版に替わった時、または公開を止めた時に、それまでの公開版と、公開しないまま追い越された版の終了日を `retention_ends`（`article_versions`）に記録します。公開中の版がない記事（一度も公開していない記事と、公開をやめた記事）は、全版に終了日を付け、版の作成日と記録済みの終了日の遅い方から数えます。全版が期限切れになった未公開の記事は、記事の行も版と一緒に消します。規程の版は、却下・差し戻し（`policy_decisions.decided_at`）、適用期限（`expires` の翌日 00:00 JST）、次の承認版の適用開始日（`effective` の 00:00 JST）、および同じ規程番号（`code`）全体の取消（`policy_withdrawals.withdrawn_at`。取消の行を持つ版だけでなく同じ番号の全版の候補）のうち、該当する終了日の早い方から数えます。`expires` はその日を含みます。最新の版と、ほかの版が残っている間の取消記録を持つ版は残し、新しい版が消えて古い承認版がよみがえることはありません。記事の現在ポインタ `articles` は `current` ですが、未公開で全版が期限切れの時だけ版と一緒に消します。 承認されなかった（差し戻し・取り消しの）規程の版は、適用中の版が残っていても、新しい版があれば期限後に消します。 記事の版か下書きが条文を引用している規程の版は、引用がなくなるまで原本と一緒に残します。規程の改版による影響の確認は、前の版が残っている間だけできます。
- **asset**: 資産は `status = 'retired'` にした日（トリガーで `retention_ends` に記録）、SaaS ライセンスは `active = 0` にした日（同じく `retention_ends`）だけを使い、`updated_at` では早めません。契約は `expires_on` のその日を含む日本時間の終わり（翌日 00:00 JST）、棚卸しキャンペーンは `closed` から数えます。資産の子テーブルは資産・棚卸しに従います。
- **settings**: 版を持つ設定・ひな形・自動化・カタログ・SLA カレンダーは、次の版・リビジョンが作られた日（または次の版の操作日時）から数え、最新の版と現在の版は残します。AI のモードは最新の版とスコープ付きの最新版、外部 AI の承認は送信先ごとの最新版、監視の停止は最新版と未確認の停止を残します。監視の確認記録は停止の `own` で、停止と一緒に消します。`active = 0` / `enabled = 0` / `status = 'disabled'` にした設定・グループ・定型返信・定期チケット・通知先・配信先・SLA 設定・統合設定・無効な模擬アカウント・模擬アプリ・自動化の下書きは、無効にした日を `retention_ends` に記録し、その記録と無効の列の両方を使います（`updated_at` では早めません）。使用中の設定は数えません。現在の状態だけを持つ表（`governance_retention_policies`、`surf_app_contacts`、`surf_notice_templates`、`surf_mock_devices`、`surf_mock_deployments` など）は `current` です。未使用のラベル定義は作成日から数えます。 自動化の古い版が消えても、残っている版からは復元できます。 使っていないラベルと無効なグループは、残っている自動化・振り分け・カタログ・作業ひな形の設定（JSON の中を含む）から参照されている間は残します。 無効にした模擬アカウントは、同じ外部IDの完了していない作業がある間は残します。古い作業がもう一度発行するのを防ぐためです。
- **draft**: 記事の下書きは、状態（書きかけ・確認中・差し戻し・承認済み）によらず、最後に更新した日から数えます。確定した月次レポートは `generated_at`、外部の起票候補は未解決（`pending`）を除き更新日から数えます。未提出の外部申請下書きも更新日から数えます。外部申請下書きの回答本文 `surf_draft_payloads` は一時データとして有効期限切れで消します。 承認済みの下書きを消す時は、公開した版に必要な確認の結果（別の人が承認したか、確認した規程の版）だけを `article_version_checks` に残し、記事の版と一緒に消します。確定した月次レポートは、定時処理の対象の月（前月。毎月1日9時に切り替わる）である間は、期限を過ぎても消しません。消すと、同じ月をもう一度確定して配信するためです。
- **user**: `users.active = 1 -> 0` にした日を `retention_ends` に記録し、その記録だけを使います（`updated_at` では早めません）。`0 -> 1` に戻したら記録を消して数え直します。無効な行を直接作った時も記録します。画面、SCIM、模擬 Entra 同期、復元のどの経路でも同じトリガーで記録し、`authz_version` などは余計に進めません。すでに無効な行は移行した日から数えます。`system-scheduler` と `surf-assist` の保護行は数えず、消しません。所属・上長の対応・利用者の設定・SCIM の写しは利用者に従います。`departments` は `current`（現在の組織マスタ）です。期限切れの利用者は、他の種類の削除の後に専用の段階で扱います。氏名を `削除済みの利用者` にし、`email`・`job_title`・`department`・`manager_id` を NULL、`issuer` を `urn:surf:deleted`、`subject` を自分のIDにし、`version` を1つ進めます。`role` は変えません。所属・自分の `catalog_managers`・`delivery_preferences`・`delivery_destinations`・`report_recipients`・`integration_ai_preferences`・`surf_entra_bindings`・`surf_scim_users` とそのグループ所属・残っているセッション（`local_sessions`、`surf_oidc_sessions`、`surf_case_viewers`）を消し、`retention_erased` に記録します。残っている参照がなければ `users` の行と `retention_erased`、`retention_ends` を消します。参照が残る間は氏名などを消した行だけを残します。消去は1回の batch の中で、まだ無効かつ期限切れであることを確かめ直してから行います。消去した利用者は DB トリガーで再有効化・氏名などの復元を拒否し、画面からは 409 `USER_ERASED` で断ります。SCIM・模擬 Entra 同期・復元でも復帰できません。同じ人物が新しい IdP の紐付けで新規の行として作られることは妨げません。一覧・詳細・担当者・監査には DB の `削除済みの利用者` を表示し、英語では既存の翻訳で `Deleted user` と表示します。監査記録 `retention.delete` の詳細には氏名・メール・IDを入れず、件数の `erasedUsers`（消去した利用者）、`erasedUserRows`（同じ回に消去した利用者の行削除）、`user`（以前に消去済みだった利用者の行削除）だけを残します。画面の利用者数は `erasedUsers + user` と数え、同じ回に消去と行削除をした人を二重に数えません。付属行の削除は `batchRows` と1日の `dayRows` に数えます。
- **audit**: 記録した日（`occurred_at` / `created_at` / `decided_at` / `completed_at` / `checked_at` / `generated_at`、秒で保存された外部照会の記録は秒をミリ秒に換算）から数えます。`operations` は、残っている業務データの `event_id` 参照がある間は数えません。ほかの監査の行からの参照（監査権限の付与・取消など）は、この件数の計算に入れません。監査権限の付与は、取消日時または `expires_at` を終わりとし、有効な付与は消しません。新しい付与の終わりには、同じ利用者のより古い付与の終わりの最大値も含めます。そのため新しい付与が消える時には古い付与も必ず期限切れか取消済みで、古い付与が最新になっても権限は戻りません。古い付与の削除だけが失敗して行が残っても、新しい付与が消えた後に権限が戻ることはありません。取消は付与の `own` で、単独では消しません。権限棚卸しは未完了（`draft` / `in_review`）の間は対象者・判断・イベントを含めて消さず、完了は `completed_at`、取消は `updated_at` から数えます。棚卸しの子（対象者・判断・イベント・完了記録）は棚卸しの `own` です。 申請を出した人、チケットの受付の内容、資産が以前に機器だったことの記録（`catalog.submit`、`ticket.create`、分類を機器から変えた `asset.update`）は、許可の判定に使うので、対象の申請・チケット・資産がある間は残します。
- **audit（書き出し・ダウンロード）**: 集計・月次・棚卸の書き出し、添付のダウンロード用 URL の発行とダウンロード、規程の原本のダウンロードの記録も `operations` に含み、同じ `audit` の期間で数えます。
- **record**: 元のチケット、申請、変更（`delivery_messages`・`chat_threads`・`inbox_reads` の `target_type/target_id`、`delivery_events` の `aggregate_type/aggregate_id`）、規程の版（`policy_review_reads`）、月次レポート（`report_mailings`）、契約（`surf_expiry_mail`）、棚卸しの対象（`surf_count_mail`）が残っている間は数えません。元のデータがなければ、記録した日から数えます。配送・読み取りの記録（`delivery_messages`・`delivery_events`・`chat_threads`・`inbox_reads` など）は親のチケット・申請・変更と一緒に残し、親が期限切れで消える時は、まだ配送していない記録や記録自身の保持期間が残っている記録も親と一緒に消します。親がない時だけ記録した日から数え、未配送の記録や処理中のジョブ、解決前の競合は数えません。連携のジョブ、同期、動作試験、競合と AI の利用記録は、元のチケットがないため記録が終わった日から数えます。`delivery_attempts`・`delivery_sink`・`surf_mail_decisions`・`delivery_event_dispatches`・`integration_job_events` は親の記録と一緒に扱い、件数には別に数えません。
- **temporary**: 各自の有効期限・窓から数えます。`local_sessions.expires_at` と `surf_oidc_states.expires_at` は秒、`surf_scim_requests.occurred_at` はミリ秒で 60 秒の窓、`surf_contract_locks.expires_at` はミリ秒、`integration_idp_sessions/assertions.expires_at` は秒、`surf_draft_payloads` は親の `surf_request_drafts.expires_at`（ミリ秒）、`surf_case_viewers.expires_at` はミリ秒です。`surf_oidc_sessions` は `local_sessions` を消すトリガーで消え、`surf_case_viewers` も失効したセッションと一緒に消します。1 回に表ごとに 500 件まで消し、残りは次の日に処理します。`surf_draft_payloads` は payload がある期限切れ下書きだけを順に 500 件選びます。削除件数は `operations` の `detail` に、削除の文と同じ batch の先頭で副問い合わせにより数えて記録します。

## 例外

1. **監査の参照**: 残っている業務データが `event_id` などで参照している監査の行は、5 年を過ぎても参照されなくなる（その業務データと一緒に消える）まで残します。件数でも除外します。監査の期間を 1825 日未満にする場合は、組織の承認を記録したうえで設定してください。
2. **利用者**: 無効にした日から5年で、氏名、メール、役職などを消し、`削除済みの利用者`（英語表示は `Deleted user`）にします。行は、参照がなくなった時に消します。有効に戻した場合は `retention_ends` の記録を消して数え直し、もう一度無効にした日から数え直します。無効化のトリガーは画面・SCIM・同期・復元のすべてに効きます。消去後の再有効化・復元はトリガーで拒否し、画面は 409 を返します。保存済みのデータや監査から参照されている間は、消去した行を残します。 部署を消しても異動とは数えず、判断待ちの資産の移動案はそのまま残します。その人の申請は、部署が変わった時と同じく、外部連携からの読み取りを止めたままにします。開いている棚卸しでは、その人の機器が「確認し直し」になります。 当番表や自動化など、設定の中に書かれた利用者IDも参照として数えます。
3. **時計のずれ**: 前回の `retention.run` から35日以上進んだ時、または `retention_state.clock_blocked_at` が残っている時は削除を止めます。時計を確認し、`SURF_RETENTION.clockConfirmed` に止まった日から今日までの日付（`YYYY-MM-DD`）を指定すると再開します。未来の日付の停止記録は自動で消します。
4. **最新のバックアップ**: バックアップと権限の控えの削除コマンドは、日数を過ぎていても、壊れていない（ファイルの照合に合格した）中で最も新しい 1 つを必ず残します。合格するものが 1 つもなければ何も消さずに終了コード 1 で終わります。

## 会社ごとの期間（`SURF_RETENTION`）

会社の環境変数 `SURF_RETENTION` に JSON を指定すると、業務データ・監査・記録の種類ごとに日数を変えられます。形は `SURF_SCHEDULER` と同じく起動前に厳しく検証します。

```json
{"days":{"ticket":2555,"audit":2555},"delete":true,"clockConfirmed":"2027-03-01"}
```

- 指定できるのは `ticket`、`request`、`change`、`knowledge`、`asset`、`settings`、`draft`、`user`、`audit`、`record` だけです。`temporary` と `backup` / `log` は指定できません。
- 日数は 30〜36500 の整数です。`days` は空にできません。未知の項目、余分な項目、配列・文字列・実数などは `Invalid SURF retention settings` で起動を拒否します。推奨値は上の既定値（業務データは1825日、一時データは30日固定）で、監査を1825日未満にする場合は組織の承認を記録してください。
- `delete` は真偽値で、既定は `false` です。`true` のとき、前回の `retention.run` がある日のスキャンで、期限切れの業務・監査・記録・利用者データを削除します。削除は監査記録と R2 の後片付けを含み、1日の件数・時間の上限で止まった場合は続きから再開します。`delete` が `false` の間も、定時処理があれば一時データ（30日固定）だけは毎日削除します。
- `clockConfirmed` は実在する `YYYY-MM-DD` の日付です。時計が 35 日以上進んで削除が止まった時、止まった日から今日までの日付の確認で再開します。
- `SURF_COMPANY_ID` がない時に指定すると、既存の `SURF_COMPANY_ID is required for company settings` で拒否します。
- 指定のない種類は DB の `governance_retention_policies` の既定値を使います。API と画面には、既定値か会社の設定か（`source: "default"` / `"company"`、`default_days`、`company_days`）を出し、モードは `daily_temporary`（`delete` 無効で一時データだけ毎日削除）、`daily`（期限切れを毎日削除）、`clock_blocked`（時計のずれで削除停止）のいずれかを表示します。`automatic_deletion` は `daily` ですべて `true`、`daily_temporary` と `clock_blocked` では `temporary` だけ `true` です。
- 会社ごとの設定は `governance_retention_policies` の行を書き換えず、実行時に上書きします。一時データは常に既定の上限（30 日）で扱います。

## 削除の動き

### 実行の順序とモード

- 定時処理の `retention` は日本時間の1日1回、前日までの `retention.run` がある日のスキャンで動きます。最初の実行では業務データ・監査・記録・利用者を削除せず、件数と日付だけを記録します（一時データの削除と、`delete` が無効の会社での下記のファイルの後片付けは最初の実行から行います）。同じ日に2回目以降の呼び出しは件数を増やさず成功時刻だけ進めます。
- `delete:true` のスキャンは、タイムアウトや認証の失敗を除き、一時データを消してから業務データ・監査・記録を種類の順（`change`、`draft`、`request`、`ticket`、`asset`、`knowledge`、`record`、`settings`、`user`、`audit`）に削除し、最後に利用者の専用段階（`users`）を実行します。利用者は他の種類の後に回し、他の種類の削除と同じ1日の件数・時間の上限を共有します。
- `delete:false` または未設定では、スキャンは一時データと、どの行からも参照されない削除待ちのファイルだけを消し、`deletion.state='off'` を返します。このファイルは、登録に失敗した添付・規程原本と、`delete:true` の間に行の削除が終わっていて R2 の削除だけが残っていたものです。行が残っている業務データのファイルは消しません。画面のモードは `daily_temporary` です。
- 同じ日の業務データの削除は、`operations` に `action='retention.delete'` を1 batch ごとに1件、ランダムな `operation_id`（`retention.delete:<UUID>`）で残します。詳細には種類ごとの件数、`erasedUsers`、`erasedUserRows`、`user`、`files` だけを入れ、本文・氏名・メール・IDは入れません。同じ回に利用者を消去して行も消した場合は `erasedUsers` と `erasedUserRows` に分け、画面の人数は `erasedUsers + user` と数えます。復元起動時の一時データ削除は `temporary` に件数を入れます。再実行や重複は独立した操作IDで扱い、同じ操作IDの再実行は失敗として記録します。認証の競合（409）は分割せずに止め、失敗は標準エラーに固定の JSON `{"code":"RETENTION_DELETE_FAILED"}` を出します。

### 参照がある時の扱い

- 削除の対象は `src/retention-graph.ts` の辺（`child` の列 → `parent` の列、`own` は親と一緒に消す、`hold` は参照が残る間は親を消さない）から決めます。根は種類ごとの期限切れから選び、`own` の子は根と同じ方向に広げ、`hold` の参照元は遡って残します。共有の `own` だけをまとめ、待つ依存は「待たれる側を先」に並べ、同じ batch にする強い連結成分は一緒に消します。前の batch の依存が成功しなかった根は保留します。
- 展開の上限は `expandRoots=2000`、`expandRows=10000` で、超えた根は削除せず保留します。参照先のない行だけを消し、残っているデータから参照される行は保持します。`operations.target_id` のような表示用のIDは `users` への参照の辺ではないため、利用者の行を消す判断には使いません。
- DB の外部キーとして定義されていない参照も `PRAGMA foreign_key_list` の署名で検出し、削除の batch の中で、対象の親と一緒に消さない子が参照していないことを `retention_checks` で確かめます（条件に合わなければ batch は失敗し、1件ずつ分割して再試行します）。削除する行は同じ batch の先頭で `retention_expired` に印を付け、削除ガードのある表は印がある行だけを消します。`retention_checks` と `retention_expired` は同じ batch の最後に空にします。
- batch の中では、根の行は期限切れであることだけを確かめ、根でない行は計画に含まれる親と `src/retention-graph.ts` の `own` 辺（`when` を含む）でつながっていることを通常の rowid と `WITHOUT ROWID` のキーの両方で確かめます。計画後に子の行が消され、別の行が同じ rowid を使って作られた場合は親のつながりが変わっているため batch 全体を失敗させます。確認は削除対象の印 `retention_expired` と、ルートを示す専用の印を使い、SQL の長さや SQLite のバインド数の上限を増やしません。

### 1日の上限と続き位置

- 1日の上限は `RETENTION_DELETE_LIMITS` に固定し、`batchRoots=100`、`batchRows=2000`、`leafBatchRoots=500`、`fetchRoots=1500`、`dayRows=50000`、`dayRoots=20000`、`dayMs=20000`、`expandRoots=2000`、`expandRows=10000`、`r2Files=500`、`queryValues=100` です。上限に達したら処理を止め、`retention_state.scan_cursor` に続き位置を残して次の日に再開します。何も削除していない日は、上限より大きい単一の塊でも1件は実行します。時間の上限を既に過ぎていても、一般の段階と利用者の段階でそれぞれ最初の1 batch は実行します。
- 利用者の段階も同じ1日の件数・時間を数え、独自の続き位置を一般の続き位置と一緒に `scan_cursor` に保存します。利用者の消去で消す所属・設定・セッション・SCIM などの付属行も `batchRows` と `dayRows` に数え、上限に達したら次の日に続けます。その日の最初の1人は、件数の上限に達していても実行します（ほかの種類の削除や、付属行の多い1人が、利用者の段階を止め続けないようにするためです）。利用者は消去（`erasedUsers`）と行削除（`erasedUserRows` / `user`）を別の batch にし、消去の後に参照を数え直し、参照がなければ行を消します。行削除の batch でも参照の辺をすべて確認し、途中で無効・期限切れでなくなった利用者や参照が増えた利用者は消しません。
- 利用者だけの段階に進む前に、一般の続き位置が末尾を過ぎて取得する行がなくなったら、その回の一般の走査を完了として扱い、同じ日に先頭からやり直さず利用者の段階へ進みます。翌日は先頭から始めます。保留された根が1日の根の上限を使い切っていても、利用者の消去が毎日止まり続けないようにします。
- 削除件数は `retention.delete` の詳細で種類ごとに数え、`retention_state.last_deleted_at` と `last_failed_at` を更新します。同じ batch で削除した根の種類のうち最も遅い期限を `retention_state.deleted_cutoffs` に JSON で残し、以前の値より古い期限では上書きしません。失敗がある間は `last_failed_at` が残り、監視で検知します。一般の段階と利用者の段階が、最後の失敗より後に始めた一巡をそれぞれ終えた時に消えます（上限で何日かに分かれた一巡も含み、段階ごとの始めた日時を `laps` に残します）。`deleted_cutoffs` を読み取れない時は、業務データを消さずに失敗として記録します。空の記録から始め直すと、復元の時に以前の期限で消せなくなるためです。控えの作成と適用も同じ理由で止めます。直近の権限の控えの `retention.deleted_cutoffs` の値に戻すと再開します。管理画面の「保持条件」は、最後の失敗または R2 の削除待ちがある時だけ短い1行を表示し、監査権限ではログ範囲外の `last_failed_at` を表示しません。最後に削除した日時と件数は、`retention.delete` と、一時データを消した `retention.run` のうち、新しい方の回のものです。同じ回の両方に記録がある時は合計します。

### 時計のずれ

- 前回の `retention.run` から35日以上進んだスキャンは削除を止め、`retention_state.clock_blocked_at` に日時を記録します。止まっている間は業務データ・監査・記録・利用者の削除を止め、監視の `retention.deletion` は `clock_blocked` になります（定時処理があれば一時データの削除は続きます）。`clock_blocked_at` が未来の日時（時計が戻った場合）は自動で消して再開します。
- 時計を確認したら、`SURF_RETENTION.clockConfirmed` に止まった日から今日までの日付（日本時間、`YYYY-MM-DD`）を指定して起動し直します。確認の日付が範囲外なら停止は続きます。確認で停止を解除した回は、前回の `retention.run` が35日以上前のままであっても同じ回で再び止めません。有効な確認で停止を解除した時刻を `retention_state.clock_confirmed_at` に記録し、次の回から時計のずれは前回の `retention.run` と未来でない `clock_confirmed_at` の遅い方から数えます。正常なスキャンが再開すると `clock_blocked_at` を消します。
- 復元後の起動では、確認で解除できる場合も途中で `clock_blocked_at` を消さず、すべての削除と R2 の後片付けが成功して `restore_pending=0` にする同じ更新で消します。この成功した更新でだけ `clock_confirmed_at` も記録します。失敗して起動を止めた時は両方が残るため、同じ確認日付で起動し直せます。

### R2 の後片付け

- 添付（`attachments.staging_key` / `object_key`）と規程原本（`policy_versions.object_key`）の削除キーは、削除の計画時の値ではなく、削除の commit と同じ batch で削除対象の行から現在の値を読み出して `retention_files` に積みます。同じキーは1回だけ積みます。添付と規程原本を R2 に書く処理は、試行ごとに別のキーを使い、書く前に `retention_files` へ1日後の日時で予約します。終わった時に、行に記録されたキーは待ち行列から外し、記録されなかったキーは R2 から消します。途中で失敗しても予約が残るので、1日後からの日次スキャンで同じ確認をします。スキャンが回収を始めたキーは `claim` に印が付き、遅れて終わった登録からは記録できません。このため、`delete` が無効の会社では時計のずれで止めずに回収します。時計が書き込みの途中で1日以上進み、さらに後片付けの記録にも失敗した時だけは、どの行からも参照されないファイルが R2 に残ることがあります（画面や API からは見えません）。復元後の削除では、バックアップに残った予約も待たずに確認します。予約中のキーは、削除待ちの件数と監視に含めません。参照が残る時は、参照の確認と待ち行列から外すことを1つの文で行います。参照の確認や R2 の削除に失敗した時は待ち行列に残して次の保持削除で再試行します。
- 削除の commit 後に1回最大 500 件（`r2Files`）を、待っている時間の長い順（`coalesce(last_attempt_at, queued_at) ASC, object_key ASC`）に消します。まだ `attachments` か `policy_versions` に参照が残るキーは消さずに待ち行列から外し、参照する行が後で消えた時に改めて積みます。R2 の削除に失敗したキーは試行回数と最後の試行時刻を更新して残し、次のスキャンで再試行します。監視は `retention.pendingFiles` と `oldestPendingFileAt` を返し、最古の待ちが3日以上なら通知します。

### 復元後の削除

- 権限の控えを適用する `local/restore-access.mjs apply` は、`surf_restore_pending` を消すのと同じ batch で `retention_state.restore_pending=1` にし、控えの `retention.deleted_cutoffs` を復元先の `retention_state.deleted_cutoffs` へ種類ごとに遅い方で反映します。復元元のバックアップに `retention_state` がない古い形式でも、適用時に表を作って印を付けます（その後の起動で移行が走っても壊れないように同じ定義を使います）。
- 復元後の起動で消す期限は、一時データを除く種類ごとに「現在の会社設定の期限」と「復元した `retention_state.deleted_cutoffs`」の遅い方を使います。保持期間を延ばして復元しても、以前の短い保持期間で削除されたデータは戻しません。以前の期限を過ぎていて、件数の上限や失敗でまだ消えていなかったデータも、この時に消えます。残したい時は、復元前に削除を無効にしてください。以前の期限の記録（`deleted_cutoffs`）を読み取れない時は、起動を止めます。通常の日次の削除は現在の設定の期限だけを使い、この遅い方は使いません。
- 権限の控えには、現在有効な監査権限の付与の `id`・対象の利用者（`user_id`）・期限（`expires_at`）と、その利用者の最新の付与かどうか（`effective`）だけを収録し、理由など自由記述は入れません。復元時に、控えに有効な付与として載っていない付与がバックアップにあれば、取消の行を既存の取消の適用と同じ方法で追加して有効にしません。監査権限は利用者ごとに最新の付与だけで決まるため、控えで最新でない付与が復元先で最新になる時も取り消します。計画・件数・適用後の検証にも含めます。この記録を持たない古い控えは、`retention.deleted_cutoffs.audit` がなければ従来どおり扱い、あれば有効な付与を判定できないため拒否します。
- 復元の適用では、バックアップにだけ残る次の有効な行を控えに合わせて止めます。監査権限の付与（取消）、承認の代行（`catalog_approval_delegations` の有効な行を取消）、業務の代行・不在（`agent_absences` を取消）、外部への送信先（`delivery_destinations` を無効、`report_recipients` を停止、`integration_ai_preferences` を無効）、外部接続（`integration_connections` を無効、`integration_external_ids` を無効）、グループ（`support_groups` を無効）、所属・担当・SCIM・読み取り許可など（控えにない行を削除または取消）。これらは保持削除で行ごと消えた後に復元しても有効に戻りません。控えに行そのものがない時は保持削除で消えた行なので、終わりの日時に復元日ではなく `deleted_cutoffs` の期限を使い、復元後の起動で消します。期限が自然に切れた監査権限の付与には、取消を足しません。引き継ぎ済みの不在は、担当の返却が済むまで残し、次の不在の定時処理で返却した後の保持削除で消します。
- AI のモード（`assist_modes`）、返信・振り分け方針（`assist_reply_policies` / `assist_routing_policies`）、監視停止（`assist_watch_stops`）、外部 AI の承認（`assist_external_approvals`）は、控えの最新の版・判断・承認範囲と比べ、復元先に足りない時は自動返信・転送を停止するか承認範囲を狭めます。
- 上記以外の無効化・廃止・終了を状態に持つ表は、控えに状態を収録しないため、バックアップの時点で有効だった行が復元先で有効に戻ることがあります。対象は `oncall_rotations`、`reply_templates`、`ticket_schedules`、`support_proposal_templates`、`sla_category_routes`、`sla_policies`、`surf_df_drafts`、`surf_mock_accounts`、`surf_mock_apps`、`saas_licenses`、`assets`、`surf_counts`、`surf_request_drafts`、`surf_incident_proposals`、`ticket_labels` です。権限・承認の代行・外部への送信先・外部接続には当たらないため、復元後は必要に応じて画面で無効化・取消を確認してください。`external_stops` は最新の停止を控えに収録し、控えで停止のものは復元先でも停止します（控えで解除済みでも復元先の停止を自動で解除しません）。過去の権限棚卸し（`governance_reviews`）の完了・取消記録や規程・記事の版などは履歴・記録として戻ることがありますが、現在の権限付与・外部送信先・接続は変えません。
- `local/runtime.mjs start` は会社の起動設定を反映した後（`surf_company.run` を更新した後）に、起動中の会社へ `restore_pending=1` が残っていれば、`delete:true` のときだけ、既存の内部実行者（`system-scheduler`、なければ有効な管理者の一時的な内部セッション）で処理します。まず期限切れの一時データを、通常のスキャンと同じ `tempDeleteSources` の SQL で表ごとに500件ずつ、消える行がなくなるまで繰り返し削除し、`retention.delete` の詳細 `temporary` に削除件数を記録し、同じ batch で `retention_state.last_deleted_at` を更新します。消す一時データが1件もない時は `retention.delete` を記録しません。その後に通常の削除と同じ処理を1日の上限を無視して進まなくなるまで繰り返し、R2 の待ち行列を片付けてから印を消します。`retention.delete` の監査を記録し、専用の外部 API は増やしません。
- R2 のファイルが残って消せなかった時は起動を止め、印を残します。時計のずれで止まった時も起動を止め、`SURF_RETENTION.clockConfirmed` の案内を出します。`delete` が無効の時は起動を止めず、印を残します。復元後の削除は通常のスキャンの `retention.run` を記録しません。
- R2 の鍵は復元先でも同じ待ち行列と参照確認を使い、DB から参照されていないものだけを消します。
- 復元の権限の控えを適用する時、控えの新しい版がログインの紐付け（`issuer` / `subject`）を持ち、`ledger.created_at >= backup_created_at` なら、バックアップにあって控えにない利用者を消去済みの形（氏名を `削除済みの利用者`、メール・役職・部署・上長を NULL、`issuer` を `urn:surf:deleted`、`subject` を自分のID）にし、`retention_ends` を `1970-01-01T00:00:00.000Z` にして起動時の保持削除へつなげます。`system-scheduler` と `surf-assist` は対象外です。消去済みの利用者の SCIM の写し（`surf_scim_users` とグループの所属）、配送先と配送の設定、外部ID対応（`surf_entra_bindings`）も同じ batch で消すので、保持削除を無効にした環境でも氏名やメールアドレスは戻りません。控えに紐付け情報がない古い形式では、その利用者を無効にするだけにします。古いバックアップに列や `retention_ends` がなくても、ある列だけを更新し、表を同じ定義で作ってから適用します。
- 起動時は、移行を適用した後に `delete:true` で `retention_state` 表がある時、状態を読めない・1行がない場合は起動を止めます。古い移行だけを使う試験で `retention_state` 表そのものがない時だけ、復元後の保留なしとして起動を続けます。
- 権限の控えには `retention.deleted_cutoffs`（種類ごとに削除した根の最も遅い期限）と、`retention.ended`（控えから有効・無効を戻す `users`・`support_groups`・`delivery_destinations`・`report_recipients`・`integration_external_ids` を無効にした日時）を任意で入れます。復元では無効にした日時も控えに合わせるため、バックアップの後に有効に戻してから再び無効にした行は、後の日から数えます。控えに `retention.ended` がない時は、控えを作った日時より前の無効化の日時を、控えを作った日時に置き換えます。古い控えにこの項目がなくても読めます。形・種類・日時が不正な控えは `LEDGER_FORMAT` で拒否します。
- 削除の後に書き出した控えを古いバックアップへ適用する時、`retention.deleted_cutoffs.audit` 以前の操作履歴が控えにないことは保持削除で消えたものとして認めます。業務データの行は、復元元の DB の状態に対して、控えの `deleted_cutoffs[種類]` を期限として保持削除と同じ根の SQL（`src/retention.ts`）で期限切れと判定される行だけを認めます。根はチケット、申請、資産、記事、規程の版です。返信はチケット、添付はチケットまたは申請が控えになく、その親が根の規則で許される時だけ認め、添付自身の日時は見ません。親が控えに残っているのに子だけない時、バックアップの時点ではまだ期限切れでない行（未解決のチケットなど）、古い表で判定できない時は拒否します。認めた操作IDと行の件数・IDは計画の `counts.retention_deleted_operations` / `target_ids.retention_deleted_operations` と `counts.retention_deleted_rows` / `target_ids.retention_deleted_rows` に出します。適用後の照合でも同じ規則を使います。期限より新しい操作や行が控えにない場合は従来どおり拒否し、エラーには「バックアップが保持期間より古い可能性」を含めます。
- 規程の版は日次の削除で複数回に分かれて消えることがあります。復元の欠落判定では、その順番を再現し、「ほかの版が残っているから残す」条件は、その版も控えになく期限内に期限切れと判定された時には残す理由に数えません。控えに残っている版は残す理由に数えます（記事など同じ形の条件も同様に扱います）。
- 状態表の行は保持期間の日時で判定して取り消し・停止の反映を飛ばしません。バックアップにだけ残る行も、控えの状態に合わせて無効化・取消・非公開・所属の削除を行います。
- バックアップの保存期間は、いちばん短い保持期間より短くする（推奨30日、保持期間の下限30日）ようにしてください。保持期間より古いバックアップへ削除後の控えを適用すると、削除された業務データを判別できず拒否されます。

## 既知の制限

どれも、期間内のデータが消えたり、消した個人情報や取り消した権限が戻ったりするものではありません。

- 使われていないラベルは、作った日から `settings` の期間で消えます。まだ使う予定があるラベルも同じです。必要な時は作り直してください。
- 無効にしたひな形・予定・当番・配送先などは、無効にした日から数えます。無効のまま編集しても延びません（作りかけの自動化だけは、最後に編集した日から数えます）。
- `audit` を業務データより短くすると、残っているチケット・申請・変更の画面で、古い操作の履歴や取消の理由が先に見えなくなります。
- 互いの削除を待つデータは、1回の処理では消えず、次の日以降の処理で順に消えます。
- 件数や時間の上限に毎日達するほど期限切れのデータが多い時は、追い付くまで日数がかかります。残りは画面の期限切れの件数で分かります。
- ファイルの保存中に時計が1日以上進み、その直後に DB の更新も失敗した時は、どこからも参照されないファイルが R2 に1つ残ることがあります。

## `system` と `current`

期間を持たない固定の扱いは、理由を 1 つずつ確認して次の表に固定しました。これ以外の表はすべて上の種類のどれかに割り当てています。

### `system`（アプリが動くための行で、業務の記録ではない）

| テーブル | 理由 |
|---|---|
| `automation_cursors` | 自動化の担当者割当カーソル。走査で作り直す現在位置。 |
| `local_migrations` | 適用済み移行の台帳。 |
| `retention_checks` | 保持削除の一括処理の途中で期限や件数の条件を確かめる表。同じ処理の最後に空にする。 |
| `retention_ends` | 無効化・公開停止など保持期間の数え始めとなる終了日を、表名と対象IDの組 `(table_name, target_id)` でトリガーが記録する台帳。 |
| `retention_erased` | 保持期間を過ぎて氏名などを消した利用者の記録（利用者ID・消去日時）。 |
| `retention_expired` | 保持削除の一括処理の中だけで使う、削除対象の行一覧。処理の最後に空にする。 |
| `retention_files` | R2 から削除する添付・規程原本のキーの待ち行列。 |
| `retention_state` | 時計停止の記録、時計確認時刻、種類ごとに削除した期限、走査の続き位置、最後の削除・失敗時刻、復元後の保持削除の保留（`restore_pending`）を持つ 1 行の状態。 |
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
| `automation_draft` | 自動化ルールの下書き（1 行）。画面は書き換えるだけで、作り直せない。 |
| `integration_connections` | 連携先ごとの現在の設定。画面は書き換えるだけで、作り直せない。 |
| `sla_category_routes` | 分類ごとの現在の受け付け先。同上。 |
| `sla_policies` | 優先度ごとの現在の目標時間。同上。 |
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
| `absence_handovers` | `user` | agent_absences | 期限切れで削除する（参照が残る場合は保持） |
| `access_events` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `agent_absences` | `user` | coalesce(cancelled_at, ends_at)。担当の返却が済むまで数えない | 期限切れで削除する（参照が残る場合は保持） |
| `article_drafts` | `draft` | updated_at | 期限切れで削除する（参照が残る場合は保持） |
| `article_reviews` | `draft` | article_drafts | 期限切れで削除する（参照が残る場合は保持） |
| `article_version_checks` | `knowledge` | article_versions | 記事の版と一緒に削除する |
| `article_versions` | `knowledge` | retention_ends（公開を終えた日）。公開中の版は数えない | 期限切れで削除する（参照が残る場合は保持） |
| `articles` | `current` | —（固定） | 現在のポインタ。未公開で全版が期限切れの時だけ版と一緒に削除する |
| `asset_contracts` | `asset` | expires_on の日の終わり（日本時間） | 期限切れで削除する（参照が残る場合は保持） |
| `asset_history` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `asset_relations` | `asset` | assets | 期限切れで削除する（参照が残る場合は保持） |
| `asset_tickets` | `asset` | assets | 期限切れで削除する（参照が残る場合は保持） |
| `assets` | `asset` | retention_ends（廃棄にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `assist_api_usage` | `record` | started_at | 期限切れで削除する（参照が残る場合は保持） |
| `assist_dialog_turns` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_dialogs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_escalation_receipts` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_escalations` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_external_approvals` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `assist_knowledge_runs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_modes` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `assist_publication_clock` | `current` | —（固定） | 対象外（削除しない） |
| `assist_reply_evaluations` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_reply_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_reply_outcomes` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_reply_policies` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `assist_reply_reviews` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_routing_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_routing_policies` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `assist_shadow_cases` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_watch_cases` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_watch_reviews` | `settings` | assist_watch_stops | 期限切れで削除する（参照が残る場合は保持） |
| `assist_watch_signals` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `assist_watch_stops` | `settings` | 次の版の stopped_at（未確認の停止と最新の停止は残す） | 期限切れで削除する（参照が残る場合は保持） |
| `attachments` | `ticket` | tickets/catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `automation_cursors` | `system` | —（固定） | 対象外（削除しない） |
| `automation_draft` | `current` | —（固定） | 対象外（削除しない） |
| `automation_revisions` | `settings` | 次の版の published_at | 期限切れで削除する（参照が残る場合は保持） |
| `automation_run_results` | `ticket` | automation_runs | 期限切れで削除する（参照が残る場合は保持） |
| `automation_runs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `automation_state` | `current` | —（固定） | 対象外（削除しない） |
| `catalog_approval_delegations` | `settings` | coalesce(cancelled_at, ends_at) | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_approvals` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_approver_handovers` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_designer_drafts` | `draft` | updated_at | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_items` | `current` | —（固定） | 対象外（削除しない） |
| `catalog_managers` | `user` | users | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_owners` | `settings` | catalog_items | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_request_steps` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_requests` | `request` | 却下・取消の updated_at。承認済みはチケットと同じ | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_revisions` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_submissions` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `catalog_user_handovers` | `user` | occurred_at（承認経路が前任者を指す間は、最新の引き継ぎを残す） | 期限切れで削除する（参照が残る場合は保持） |
| `change_approvals` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `change_assets` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `change_backouts` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `change_decisions` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `change_results` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `change_reviews` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `change_revisions` | `change` | changes | 期限切れで削除する（参照が残る場合は保持） |
| `changes` | `change` | finished_at。却下・取消は updated_at | 期限切れで削除する（参照が残る場合は保持） |
| `chat_threads` | `record` | created_at（元のデータがある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `ci_change_activity` | `audit` | operations | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_attempts` | `record` | delivery_messages | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_destinations` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `external_stops` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_event_dispatches` | `record` | delivery_events | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_events` | `record` | created_at（元のデータがある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_messages` | `record` | delivered_at か updated_at（配送が終わったもの。元のデータがある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_preferences` | `user` | users | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_sink` | `record` | delivery_messages | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_work_job_events` | `ticket` | delivery_work_jobs | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_work_job_results` | `ticket` | delivery_work_jobs | 期限切れで削除する（参照が残る場合は保持） |
| `delivery_work_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `departments` | `current` | —（固定） | 対象外（削除しない） |
| `feedback` | `knowledge` | article_versions | 期限切れで削除する（参照が残る場合は保持） |
| `fulfillment_templates` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `governance_access_events` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `governance_auditor_grants` | `audit` | 取消日時または expires_at（古い付与の終わりの最大値。有効な付与は残す） | 期限切れで削除する（参照が残る場合は保持） |
| `governance_auditor_revocations` | `audit` | governance_auditor_grants | 期限切れで削除する（参照が残る場合は保持） |
| `governance_restore_checks` | `audit` | checked_at | 期限切れで削除する（参照が残る場合は保持） |
| `governance_retention_policies` | `current` | —（固定） | 対象外（削除しない） |
| `governance_review_completions` | `audit` | governance_reviews | 期限切れで削除する（参照が残る場合は保持） |
| `governance_review_decisions` | `audit` | governance_reviews | 期限切れで削除する（参照が残る場合は保持） |
| `governance_review_events` | `audit` | governance_reviews | 期限切れで削除する（参照が残る場合は保持） |
| `governance_review_subjects` | `audit` | governance_reviews | 期限切れで削除する（参照が残る場合は保持） |
| `governance_reviews` | `audit` | 完了・取消の日（completed_at / 取消 updated_at）。未完了は数えない | 期限切れで削除する（参照が残る場合は保持） |
| `inbox_reads` | `record` | read_at（元のデータがある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `integration_ai_preferences` | `user` | users | 期限切れで削除する（参照が残る場合は保持） |
| `integration_ai_queries` | `record` | created_at | 期限切れで削除する（参照が残る場合は保持） |
| `integration_conflicts` | `record` | resolved_at（解決したものだけ） | 期限切れで削除する（参照が残る場合は保持） |
| `integration_connections` | `current` | —（固定） | 対象外（削除しない） |
| `integration_external_ids` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `integration_idp_assertions` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `integration_idp_sessions` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `integration_inbound_messages` | `ticket` | tickets/catalog_requests（どれもない受信は受信した日 created_at） | 期限切れで削除する（参照が残る場合は保持）。記事を提案した問い合わせは、その結果の記録と一緒に消す |
| `integration_job_events` | `record` | integration_jobs | 期限切れで削除する（参照が残る場合は保持） |
| `integration_jobs` | `record` | updated_at（成功・失敗で終わったものだけ） | 期限切れで削除する（参照が残る場合は保持） |
| `integration_sync_runs` | `record` | finished_at | 期限切れで削除する（参照が残る場合は保持） |
| `integration_test_runs` | `record` | finished_at | 期限切れで削除する（参照が残る場合は保持） |
| `local_migrations` | `system` | —（固定） | 対象外（削除しない） |
| `local_sessions` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `memberships` | `user` | users | 期限切れで削除する（参照が残る場合は保持） |
| `monthly_reports` | `draft` | generated_at | 期限切れで削除する（参照が残る場合は保持） |
| `oncall_rotations` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `operation_notes` | `audit` | operations | 期限切れで削除する（参照が残る場合は保持） |
| `operations` | `audit` | occurred_at（残っている業務データが参照する間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `outage_tickets` | `change` | outages | 期限切れで削除する（参照が残る場合は保持） |
| `outage_updates` | `change` | outages | 期限切れで削除する（参照が残る場合は保持） |
| `outages` | `change` | resolved_at | 期限切れで削除する（参照が残る場合は保持） |
| `policy_auto_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `policy_auto_outcomes` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `policy_clauses` | `knowledge` | policy_versions | 期限切れで削除する（参照が残る場合は保持） |
| `policy_corrections` | `knowledge` | replies | 期限切れで削除する（参照が残る場合は保持） |
| `policy_decisions` | `knowledge` | policy_versions | 期限切れで削除する（参照が残る場合は保持） |
| `policy_impact_drafts` | `draft` | article_drafts | 期限切れで削除する（参照が残る場合は保持） |
| `policy_reply_grants` | `knowledge` | policy_versions | 期限切れで削除する（参照が残る場合は保持） |
| `policy_reply_stops` | `knowledge` | article_versions | 期限切れで削除する（参照が残る場合は保持） |
| `policy_review_events` | `knowledge` | policy_versions | 期限切れで削除する（参照が残る場合は保持） |
| `policy_review_reads` | `record` | read_at（規程の版がある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `policy_versions` | `knowledge` | 取り下げ・却下の日、適用期限の終わり、次の承認版の適用開始のうち早い日 | 期限切れで削除する（参照が残る場合は保持） |
| `policy_withdrawals` | `knowledge` | policy_versions | 期限切れで削除する（参照が残る場合は保持） |
| `replies` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `reply_template_uses` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `reply_templates` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `report_mailings` | `record` | sent_at（月次レポートがある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `report_recipients` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `restore_reports` | `audit` | generated_at | 期限切れで削除する（参照が残る場合は保持） |
| `retention_checks` | `system` | —（固定） | 対象外（削除しない） |
| `retention_ends` | `system` | —（固定） | 対象外（削除しない） |
| `retention_erased` | `system` | —（固定） | 対象外（削除しない） |
| `retention_expired` | `system` | —（固定） | 対象外（削除しない） |
| `retention_files` | `system` | —（固定） | 対象外（削除しない） |
| `retention_state` | `system` | —（固定） | 対象外（削除しない） |
| `saas_license_assignments` | `asset` | saas_licenses | 期限切れで削除する（参照が残る場合は保持） |
| `saas_licenses` | `asset` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `sla_calendar_revisions` | `settings` | 次の版の created_at | 期限切れで削除する（参照が残る場合は保持） |
| `sla_calendar_state` | `current` | —（固定） | 対象外（削除しない） |
| `sla_category_routes` | `current` | —（固定） | 対象外（削除しない） |
| `sla_policies` | `current` | —（固定） | 対象外（削除しない） |
| `support_groups` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `support_proposal_events` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `support_proposal_runs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `support_proposal_templates` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_app_contacts` | `current` | —（固定） | 対象外（削除しない） |
| `surf_case_admissions` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_case_links` | `ticket` | tickets/catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `surf_case_reads` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_case_viewers` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `surf_catalog_owner_policy` | `current` | —（固定） | 対象外（削除しない） |
| `surf_certificates` | `asset` | assets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_channel_messages` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_company` | `system` | —（固定） | 対象外（削除しない） |
| `surf_contract_attempts` | `ticket` | surf_contract_jobs | 期限切れで削除する（参照が残る場合は保持） |
| `surf_contract_bindings` | `ticket` | surf_contract_jobs | 期限切れで削除する（参照が残る場合は保持） |
| `surf_contract_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持）。同じ対象IDの、より前のチケットに未処理の作業が残る間は、確認済みの作業とそのチケットを残す（古い作業が後から実行されるのを防ぐため） |
| `surf_contract_locks` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `surf_contract_order` | `system` | —（固定） | 対象外（削除しない） |
| `surf_count_items` | `asset` | surf_counts | 期限切れで削除する（参照が残る場合は保持） |
| `surf_count_mail` | `record` | sent（棚卸しの対象がある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_counts` | `asset` | closed（終わった棚卸しだけ） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_device_attempts` | `ticket` | surf_device_jobs | 期限切れで削除する（参照が残る場合は保持） |
| `surf_device_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_df_drafts` | `settings` | retention_ends（無効にした日。無効のまま編集した時は最後の編集日） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_df_jobs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_df_publications` | `settings` | 次の版を公開した操作の日時 | 期限切れで削除する（参照が残る場合は保持） |
| `surf_draft_access` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_draft_operations` | `draft` | surf_request_drafts | 期限切れで削除する（参照が残る場合は保持） |
| `surf_draft_payloads` | `temporary` | surf_request_drafts の expires_at | 毎日の一時データ削除（上限あり） |
| `surf_entra_bindings` | `user` | users | 期限切れで削除する（参照が残る場合は保持） |
| `surf_entra_runs` | `record` | applied_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_equipment` | `asset` | assets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_expiry_mail` | `record` | sent_at（契約がある間は数えない） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_external_targets` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_followups` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_fulfillment_pins` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `surf_incident_proposals` | `draft` | updated_at（判断が済んだものだけ） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_incidents` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_inspections` | `asset` | surf_count_items | 期限切れで削除する（参照が残る場合は保持） |
| `surf_intune_results` | `asset` | surf_intune_runs | 期限切れで削除する（参照が残る場合は保持） |
| `surf_intune_runs` | `record` | collected（最新の照合は残す） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_ledger_exports` | `system` | —（固定） | 対象外（削除しない） |
| `surf_loan_moves` | `asset` | surf_loans | 期限切れで削除する（参照が残る場合は保持） |
| `surf_loans` | `asset` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_mail_decisions` | `record` | delivery_messages | 期限切れで削除する（参照が残る場合は保持） |
| `surf_manager_queue` | `request` | catalog_requests（上長が決まる前に取り消した申請は、取り消した日 updated_at） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_mock_accounts` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_mock_apps` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `surf_mock_deployments` | `current` | —（固定） | 対象外（削除しない） |
| `surf_mock_devices` | `current` | —（固定） | 対象外（削除しない） |
| `surf_moves` | `asset` | assets | 期限切れで削除する（参照が残る場合は保持）。確認待ちの提案がある間は、資産も残す |
| `surf_notice_templates` | `current` | —（固定） | 対象外（削除しない） |
| `surf_oidc_sessions` | `temporary` | local_sessions | 毎日の一時データ削除（上限あり） |
| `surf_oidc_states` | `temporary` | expires_at | 毎日の一時データ削除（上限あり） |
| `surf_owner_resets` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `surf_proposal_access` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_proposal_operations` | `draft` | surf_incident_proposals | 期限切れで削除する（参照が残る場合は保持） |
| `surf_proposal_payloads` | `draft` | surf_incident_proposals | 期限切れで削除する（参照が残る場合は保持） |
| `surf_proposal_reviews` | `draft` | surf_incident_proposals | 期限切れで削除する（参照が残る場合は保持） |
| `surf_reply_policy` | `current` | —（固定） | 対象外（削除しない） |
| `surf_report_reads` | `audit` | occurred_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_report_recovery` | `draft` | monthly_reports | 期限切れで削除する（参照が残る場合は保持） |
| `surf_request_drafts` | `draft` | updated_at | 期限切れで削除する（参照が残る場合は保持） |
| `surf_request_read_holds` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `surf_request_read_releases` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `surf_restore_pending` | `system` | —（固定） | 対象外（削除しない） |
| `surf_routing_resets` | `request` | catalog_requests | 期限切れで削除する（参照が残る場合は保持） |
| `surf_scheduled_runs` | `system` | —（固定） | 対象外（削除しない） |
| `surf_scim_gates` | `system` | —（固定） | 対象外（削除しない） |
| `surf_scim_group_members` | `current` | —（固定） | 対象外（削除しない） |
| `surf_scim_groups` | `current` | —（固定） | 対象外（削除しない） |
| `surf_scim_requests` | `temporary` | occurred_at から60秒 | 毎日の一時データ削除（上限あり） |
| `surf_scim_users` | `user` | users | 期限切れで削除する（参照が残る場合は保持） |
| `surf_substitutes` | `asset` | assets | 期限切れで削除する（参照が残る場合は保持） |
| `surf_ticket_links` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_assist_reviews` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_assist_runs` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_intakes` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_label_links` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_labels` | `settings` | created_at（使われていないものだけ） | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_merge_relations` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_merges` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_schedule_runs` | `settings` | ticket_schedules | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_schedules` | `settings` | retention_ends（無効にした日） | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_sla` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_sla_alerts` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_sla_due` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_sla_events` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_sla_pauses` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_sla_scan_cursors` | `system` | —（固定） | 対象外（削除しない） |
| `ticket_support_proposals` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_surveys` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `ticket_tasks` | `ticket` | tickets | 期限切れで削除する（参照が残る場合は保持） |
| `tickets` | `ticket` | resolved_at（親子・統合でつながる全部が終わった、最も遅い日） | 期限切れで削除する（参照が残る場合は保持） |
| `users` | `user` | retention_ends（無効にした日。復帰で消える） | 氏名などを消して「削除済みの利用者」にし、参照がなくなったら行を消す |
## DB の外のもの

| 保存先 | 内容 | 扱い |
|---|---|---|
| R2 `ATTACHMENTS` の `approved/`・`quarantine/` | 添付の実体と隔離中の実体 | `attachments` に従う。DB の行を消した時に `retention_files` へ積み、commit 後に削除・再試行する。参照が残るキーは消さない。 |
| R2 `ATTACHMENTS` の `policies/` | 規程原本 | `policy_versions` に従う。DB の行を消した時に `retention_files` へ積み、commit 後に削除・再試行する。参照が残るキーは消さない。 |
| バックアップ（`local/backup.mjs`） | `manifest.json` と `data/` | 作った日（`manifest.created_at`）から 30 日（推奨。保存先と期間は組織が決める）。`node local/backup.mjs prune` で削除。 |
| 権限の控え（`local/restore-access.mjs export`） | `surf-restore-access` 形式の `.json` | 作った日（`created_at`）から 30 日（推奨。保存先と期間は組織が決める）。`node local/restore-access.mjs prune` で削除。 |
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
