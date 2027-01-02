# 監視と通知

SURF は、稼働の確認と監視の指標を HTTP で返します。監視と通知の仕組みは SURF に加えません。停止、DB の異常、定時の処理の停止、エラーの増加、配送・承認済み作業・外部連携の滞留と失敗、権限の控えの書き出しの遅れ、保持データの削除の停止・失敗・R2 の残りは、外部の監視ツールがこれらの入口を読んで検知します。指標には本文・件名・氏名・メール・チケット番号・ID・エラー文・鍵・URL を入れません。

## 役割の分担

| SURF が用意するもの | 導入組織が決めること |
|---|---|
| 稼働の確認（`GET /api/v1/health`）と監視の状態（`GET /api/v1/monitoring/status`） | 使う監視ツール、動かす機械、通知先、当番 |
| 指標の意味、推奨するしきい値、判定する期間 | しきい値を調整するかどうか、調整する値 |
| Zabbix 7.0 LTS のテンプレート例（`docs/examples/zabbix/surf-template.json`） | 監視ツールの設定、マクロの値、通知のアクション |
| 異常ごとの対応手順、監視の鍵の発行・入れ替え手順 | 設定を変える人、運用担当者、復旧と再開を判断する人、連絡先（[運用体制の様式](operations-form.md)） |
| 任意で使える見本の `local/monitor.mjs`（本番で使うことは求めません。機能も広げません） | 見本を使うかどうか、使う場合の置き場所と宛先 |

## 監視の指標

`GET /api/v1/health` は、DB と会社の照合ができていれば `200` と `{"status":"ok"}`、できなければ `503` と `{"status":"error"}` を返します。`GET /api/v1/monitoring/status` は、会社の `SURF_MONITOR` と `SURF_SCHEDULER` を設定した時に、監視の鍵と会社ヘッダーで読めます。

- 時刻は、状態の応答にある `now` を基準に「経過秒」または「残り秒」へ変えます。監視ツールの時計は使いません。
- 時刻の項目が `null` の時は「対象なし」として 0 秒にします。ただし定時の処理の `lastSucceededAt` と `accessLedger.lastExportedAt` が `null` の時は「一度も成功していない」と分かるように別の項目（未成功）で表します。保持削除の `lastFailedAt` は、削除が有効な間は、`null` に戻るまで異常として扱います（後の回でほかの行の削除が成功しても、失敗した行を含めて一巡を終えるまでは戻りません）。`clockBlockedAt` と `oldestPendingFileAt` の `null` は 0 秒です。
- 秒は 0.001 秒の精度を保ちます。しきい値との境目は、経過秒は「以上」、鍵の残り秒は「以下」で判定します。
- `retention` は日本時間の 1 日 1 回だけ集計しますが、同じ日の 2 回目以降の呼び出しも `200` を返し、成功時刻が進みます（`src/scheduled.ts` と `src/retention.ts`）。そのため、ほかの定時処理と同じ 600 秒のしきい値で判定して問題ありません。
- 外部との連携を止めている間は、配送待ちのメッセージが処理されず `deliveries.dueCount` と、`deliveries.oldestDueAt` からの経過時間が増えます。監視の状態照会と `local/monitor.mjs` は外部との連携の停止の対象外です。止め方と再開は[外部とのやり取りと停止](external-stops.md)を参照してください。

| 項目名 | 意味 | 単位 | null の意味 | 推奨するしきい値 | 判定する期間 |
|---|---|---|---|---|---|
| `schemaVersion` | 状態の形の版（現在 1） | 版 | なし（必ず値がある） | 変更なし | 毎回の照会 |
| `now` | 応答を作った SURF の時刻。経過秒・残り秒の基準 | ISO 8601 | なし（必ず値がある） | なし | 毎回の照会 |
| `scheduled.tasks.sla-alerts.lastSucceededAt` | 定時の処理 `sla-alerts` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.automation.lastSucceededAt` | 定時の処理 `automation` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.draflow.lastSucceededAt` | 定時の処理 `draflow` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.schedules.lastSucceededAt` | 定時の処理 `schedules` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.absences.lastSucceededAt` | 定時の処理 `absences` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.monthly-report.lastSucceededAt` | 定時の処理 `monthly-report` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.deliveries.lastSucceededAt` | 定時の処理 `deliveries` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.tasks.retention.lastSucceededAt` | 定時の処理 `retention` が最後に成功した時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（経過秒は 0。未成功件数が 1 以上になり、未成功タスク一覧に名前が入る） | 経過秒が 600 秒（`scheduledMaxAgeMs`）以上、または未成功 | 照会ごと（推奨 60 秒間隔） |
| `scheduled.keyExpiresAt` | 定時の鍵の期限（Unix ミリ秒） | 残り秒（`now` との差） | なし（必ず値がある） | 1,209,600 秒（14 日、`keyWarnMs`）以下で異常、259,200 秒（3 日、`keyUrgentMs`）以下で緊急、0 秒（`keyExpiredMs`）以下で期限切れ | 毎回の照会 |
| `monitorKeyExpiresAt` | 監視の鍵の期限（Unix ミリ秒） | 残り秒（`now` との差） | なし（必ず値がある） | 1,209,600 秒（14 日、`keyWarnMs`）以下で異常、259,200 秒（3 日、`keyUrgentMs`）以下で緊急、0 秒（`keyExpiredMs`）以下で期限切れ | 毎回の照会 |
| `errors.windowSeconds` | 内部エラーを数える窓の長さ | 秒 | なし（必ず値がある） | 300 秒（`errorsWindowSeconds`、SURF が返す値） | 毎回の照会 |
| `errors.count` | 窓の中の `INTERNAL_ERROR` と `SCIM_INTERNAL_ERROR` の件数 | 件 | なし（必ず値がある） | 5 件（`errorsThreshold`）以上 | 直近 300 秒（`errorsWindowSeconds`） |
| `deliveries.oldestDueAt` | 未配送の最も古い予定時刻 | 経過秒（元は ISO 8601） | 対象なし（0 秒） | `dueCount` が 1 以上で、経過秒が 900 秒（`deliveriesOverdueMs`）以上 | 毎回の照会 |
| `deliveries.dueCount` | 配送待ちの件数 | 件 | なし（必ず値がある） | `oldestDueAt` と組で判定 | 毎回の照会 |
| `deliveries.failedLastHour` | 直近 1 時間の配送失敗の件数（意図した抑止は除く） | 件 | なし（必ず値がある） | 1 件（`deliveriesFailedThreshold`）以上 | 直近 3,600 秒（`deliveriesFailureWindowMs`） |
| `workJobs.oldestDueAt` | 承認済み作業の最も古い予定時刻 | 経過秒（元は ISO 8601） | 対象なし（0 秒） | `dueCount` が 1 以上で、経過秒が 900 秒（`workJobsOverdueMs`）以上 | 毎回の照会 |
| `workJobs.dueCount` | 未処理の承認済み作業の件数 | 件 | なし（必ず値がある） | `oldestDueAt` と組で判定 | 毎回の照会 |
| `workJobs.attention` | 要対応（`failed` と `retry`）の承認済み作業の件数 | 件 | なし（必ず値がある） | 1 件（`workJobsAttentionThreshold`）以上 | 毎回の照会 |
| `integrations.oldestWaitingAt` | 外部連携が最も古くから待機している時刻 | 経過秒（元は ISO 8601） | 対象なし（0 秒） | `waitingCount` が 1 以上で、経過秒が 1,800 秒（`integrationsWaitingMs`）以上 | 毎回の照会 |
| `integrations.waitingCount` | 待機中の外部連携の件数 | 件 | なし（必ず値がある） | `oldestWaitingAt` と組で判定 | 毎回の照会 |
| `integrations.attention` | 要対応の外部連携の件数（`failed`、`manual_required`、手動・要確認の委託者/端末作業、30 分以上動きがない実行中の連携を含む） | 件 | なし（必ず値がある） | 1 件（`integrationsAttentionThreshold`）以上 | 毎回の照会 |
| `accessLedger.lastExportedAt` | 権限の控えの自動書き出しが最後に成功した控えの作成時刻 | 経過秒（元は ISO 8601） | 一度も成功していない（異常として扱う） | 経過秒が 900 秒（`accessLedgerMaxAgeMs`）以上、60 秒（`accessLedgerAheadMs`）以上先の時刻、または null | 毎回の照会 |
| `retention.deletion` | 保持データ削除の方式（`off` / `on` / `clock_blocked`） | 文字列 | なし（必ず値がある） | `clock_blocked` の時 | 毎回の照会 |
| `retention.clockBlockedAt` | 時計のずれで保持削除を止めた時刻 | 経過秒（元は ISO 8601） | 停止していない（0 秒） | `retention.deletion` が `clock_blocked` の時 | 毎回の照会 |
| `retention.lastDeletedAt` | 保持削除が最後に成功した時刻 | 経過秒（元は ISO 8601） | まだ削除していない（0 秒） | 異常判定には使わない | 毎回の照会 |
| `retention.lastFailedAt` | 保持削除が最後に失敗した時刻 | 経過秒（元は ISO 8601） | 失敗していない（0 秒）。経過秒 0 は失敗がないか直近の失敗か区別できないため、別項目の失敗フラグで判定する | 削除が有効で、`null` でない時 | 毎回の照会 |
| `retention.pendingFiles` | R2 から消す待ちの添付・規程原本の件数 | 件 | なし（必ず値がある） | `oldestPendingFileAt` が 3 日（`retentionPendingFileMs`）以上前なら異常 | 毎回の照会 |
| `retention.oldestPendingFileAt` | R2 から消す待ちで最も古いキューに積んだ時刻 | 経過秒（元は ISO 8601） | 待ちなし（0 秒） | `pendingFiles` が 1 以上で、経過秒が 259,200 秒（3 日、`retentionPendingFileMs`）以上 | 毎回の照会 |
| `retention.restorePending` | 復元後に保持削除を行う保留が残っているか | 真偽（テンプレートでは 0/1） | なし（必ず値がある） | 状態の確認用。復元後の起動で削除すると 0 になる。`delete` が無効な間は 1 のまま | 毎回の照会 |

テンプレートのマスター項目は、応答の形を検査し、応答の `now` を基準に時刻を経過秒・残り秒へ一度に変換します（本文は履歴に残しません）。従属項目は JSONPath でその値を読みます。`null` は 0 秒にしますが、定時の処理の `lastSucceededAt` が `null` だった時は、未成功件数（`never_count`）と未成功タスク一覧（`never_tasks`）の項目で、`accessLedger.lastExportedAt` が `null` だった時は未書き出し（`surf.status.access_ledger.never`）の項目で「一度も成功していない」と分かるようにします。保持削除は `retention.clockBlocked` と `retention.failed` の項目で、時計停止と最後の削除の処理での失敗を 1/0 で表します。

## しきい値

`local/monitor-rules.mjs` の `THRESHOLDS` と同じ値です（時間はミリ秒、`errorsWindowSeconds` だけ秒）。Zabbix テンプレートのマクロは、時間を秒に直した既定値を持ちます。「見本だけ」は `local/monitor.mjs` の動きに使う値、「SURF の集計」は SURF が件数を数える時の値で、どちらもテンプレートのマクロにはありません。

| 定数 | 値 | 意味 |
|---|---|---|
| `serviceFailures` | `3` | health が3回続けて正常でない |
| `monitorAccessFailures` | `3` | health は正常だが状態照会が3回続けて失敗した |
| `recoveryChecks` | `5` | 5回続けて正常なら回復を1回知らせる |
| `observationGapMs` | `300000` | 監視ツールの確認が5分以上あいたら、定時の処理の停止を数え直す |
| `repeatMs` | `14400000` | 見本だけ。同じ異常は最初の通知のあと4時間ごとに知らせる |
| `scheduledMaxAgeMs` | `600000` | 定時の処理が10分成功していない（最後の成功と見始めた時刻の遅い方から） |
| `accessLedgerMaxAgeMs` | `900000` | 権限の控えの自動書き出しが15分成功していない。null も異常。起動の猶予はない（起動直後に書き出すため） |
| `accessLedgerAheadMs` | `60000` | 最後の書き出しの時刻が、応答の `now` より1分以上先（時計が戻った時。次の成功で直る） |
| `retentionPendingFileMs` | `259200000` | R2 の保持削除の待ちが最も古いキュー投入から3日以上（監視テンプレートの `{$SURF.RETENTION.PENDING.MAX.AGE}` は259200秒） |
| `errorsWindowSeconds` | `300` | SURF の集計。エラーの数える窓は直近5分 |
| `errorsThreshold` | `5` | 直近5分の内部エラーが5件以上 |
| `deliveriesOverdueMs` | `900000` | 配送予定から15分過ぎても未配送 |
| `deliveriesFailedThreshold` | `1` | 直近1時間の配送失敗が1件以上（意図した抑止は数えない） |
| `deliveriesFailureWindowMs` | `3600000` | SURF の集計。配送失敗を数える窓は直近1時間 |
| `workJobsOverdueMs` | `900000` | 承認済み作業の予定から15分過ぎても未処理 |
| `workJobsAttentionThreshold` | `1` | 作業の要対応（failed と retry）が1件以上 |
| `integrationsWaitingMs` | `1800000` | 外部連携が30分以上待機 |
| `integrationsAttentionThreshold` | `1` | 外部連携の要対応が1件以上 |
| `integrationsRunningStaleMs` | `1800000` | SURF の集計。実行中のまま30分以上動きがない連携も要対応 |
| `keyWarnMs` | `1209600000` | 鍵の残りが14日以下 |
| `keyUrgentMs` | `259200000` | 見本だけ。鍵の残りが3日以下 |
| `keyExpiredMs` | `0` | 見本だけ。鍵が期限切れ（残りが0以下） |

- 経過時間は状態照会が返す `now` を基準にします。監視ツールの時計のずれを受けません。
- 予定から一定時間を過ぎたかの境目は、しきい値以上で該当します。
- Zabbix のテンプレートは、鍵の残りが14日以下になった時に1回異常にし、鍵を入れ替えるまで続けます。保持削除の異常は、時計停止、最後の削除の処理での失敗、3日以上の R2 の残りを1つの「保持データの自動削除」で通知します。

## 外部の監視ツールから読む

特定の製品に限りません。HTTP の `GET` ができ、JSON を読める監視ツールなら使えます。確認の間隔は 60 秒を勧めます。

1. `GET <SURF の URL>/api/v1/health`
   - 認証は要りません。応答コードが `200` で、本文の JSON が `{"status":"ok"}` なら正常です。
   - `200` 以外、本文が違う、つながらない、時間切れの時は異常です。3 回続けて異常なら通知し、5 回続けて正常なら復旧とします。
2. `GET <SURF の URL>/api/v1/monitoring/status`
   - ヘッダーに `Authorization: Bearer <監視の鍵>` と `x-surf-runner-company: <会社ID>` を付けます。照会パラメーターは付けません。定義外のクエリ名を付けると 400（`INVALID_INPUT`）になり、`access_events.reason_code='UNDEFINED_INPUT'` を記録します。
   - 応答の JSON を「監視の指標」の表に従って読みます。時刻は応答の `now` との差にし、監視ツールの時計を使いません。`null` は 0 秒とし、定時の処理の `lastSucceededAt` が `null` の時は「一度も成功していない」と分かるようにします。
   - 3 回続けて読めない時は異常、5 回続けて読めた時は復旧とします。SURF が止まっている時の異常は health の側で検知します。

### Zabbix 7.0 LTS の設定例

[Zabbix 7.0 LTS の公式の JSON インポート形式](https://www.zabbix.com/documentation/7.0/en/manual/api/reference/configuration/import)（`version` 7.0）で作ったテンプレートが `docs/examples/zabbix/surf-template.json` にあります。

1. Zabbix の「データ収集」→「テンプレート」→「インポート」で、この JSON を取り込みます。形式は JSON を選び、「新規作成」と「更新」を有効にします。テンプレート名は `SURF Monitoring` です。
2. テンプレートまたはリンクするホストのマクロを設定します。
   - `{$SURF.URL}`: SURF の URL。同じ機械の TLS リバースプロキシの `https://...` か、試験用の `http://127.0.0.1:<ポート>`（コンテナからは `http://host.docker.internal:<ポート>`）。
   - `{$SURF.HOST}`: HTTP の `Host` ヘッダー。`{$SURF.URL}` のホスト（ポートがあれば付ける）。SURF へ直接つなぐ時は `127.0.0.1:<ポート>` にします。TLS リバースプロキシ経由では、プロキシが SURF への Host を `127.0.0.1` にします。
   - `{$SURF.COMPANY}`: 会社 ID。
   - `{$SURF.MONITOR.KEY}`: 監視の鍵。`SECRET_TEXT` 型で、取り込み時は空です。取り込み後に値を設定します。
   - `{$SURF.POLL.INTERVAL}`: 照会間隔。既定は `60s` です。変える時は、回数を数えるマクロ（`{$SURF.SERVICE.PERIOD}`、`{$SURF.SERVICE.NODATA}`、`{$SURF.MONITOR.ACCESS.NODATA}`、`{$SURF.RECOVERY.PERIOD}`、`{$SURF.OBSERVATION.GAP}`）も同じ割合で変えます。
   - しきい値と期間は `{$SURF.*}` のマクロです。既定値は `THRESHOLDS` に合わせてあります。
3. ホストを作り、テンプレート `SURF Monitoring` をリンクします。監視状態のマスター項目（`surf.status`）の本文は履歴に残しません（`history: 0`）。従属項目が JSON の値を読み、時刻を経過秒・残り秒に変えます。
4. テンプレートには 11 種類のトリガーがあります。名前と説明は日本語で、説明にこの文書の対応する見出し名を書いています。SURF が止まっている間は、停止のトリガーが鳴っている時にほかの状態の異常が重ならないように依存関係を付けています。データが来ない時（`nodata`）も異常にします。通知は Zabbix のアクションで導入組織が設定します。
5. 確かめる時は、ホストの「最新データ」で `surf.health` が `1` になり、状態の従属項目に値が入ることを見ます。「問題」画面で、SURF を止めた時の「停止・DBの異常」と、起動して 5 回正常になった後の復旧を確認します。`npm run test:zabbix-docker` は、この確認を合成データで自動で行います。コンテナから `host.docker.internal` で手元の `127.0.0.1` につなぐため、Docker Desktop が必要です。

## 別の機械からの安全な接続

SURF は `127.0.0.1` だけで待ちます。`0.0.0.0` に広げないでください。監視ツールを別の機械で動かす時は、次のどちらかでつなぎます。鍵を平文の HTTP でネットワークに流さないでください。

### 同じ機械の TLS リバースプロキシ（推奨）

SURF と同じ機械で TLS を終わらせるリバースプロキシを置き、`GET /api/v1/health` と `GET /api/v1/monitoring/status` の 2 経路だけを、監視ツールのアドレスからだけ通します。証明書は監視ツール側で組織の信頼済み CA を使って検証します。証明書の検証を無効にしないでください。

nginx の設定例です。証明書のパス、サーバー名、監視ツールのアドレスは環境に合わせて変えます。

```nginx
server {
    listen 443 ssl;
    server_name surf-monitor.example.internal;

    ssl_certificate     /etc/nginx/tls/server.crt;
    ssl_certificate_key /etc/nginx/tls/server.key;
    ssl_protocols       TLSv1.2 TLSv1.3;

    # 監視ツールのアドレスだけを通す（例は文書用のアドレス）
    allow 192.0.2.10;
    deny all;

    location = /api/v1/health {
        if ($request_method != GET) { return 405; }
        proxy_pass http://127.0.0.1:8794;
    }

    location = /api/v1/monitoring/status {
        if ($request_method != GET) { return 405; }
        proxy_pass http://127.0.0.1:8794;
    }

    location / {
        return 404;
    }
}
```

この例では、上の 2 経路以外は `404`、`GET` 以外は `405`、監視ツール以外のアドレスから上の 2 経路を読むと `403` になります。TLS の終端はプロキシなので、SURF までは同じ機械の `127.0.0.1` を通ります。監視ツールの `{$SURF.URL}` などには `https://surf-monitor.example.internal` を入れます。

### SSH のポート転送

リバースプロキシを置かない場合は、監視ツールの機械から SURF の機械へ SSH でポート転送します。

```sh
ssh -N -L 127.0.0.1:18794:127.0.0.1:8794 user@surf-host
```

監視ツールは `http://127.0.0.1:18794` を SURF の URL にします。転送は SSH で暗号化されるので、鍵を平文の HTTP でネットワークに流しません。転送の待ち受けは `127.0.0.1` に固定し、SSH のホスト鍵は確認します。転送には専用の利用者と鍵を使い、SURF の機械の `authorized_keys` で `restrict,port-forwarding,permitopen="127.0.0.1:8794"` を付けて、ほかの操作をできなくします。この方法では、監視ツールの機械から SURF の画面にもつながります。2つの入口だけに絞る時は、リバースプロキシを使います。

## 監視の鍵の発行・入れ替え・漏れた時

監視の鍵は `surf_mon_v1_` ではじまる専用の鍵で、`GET /api/v1/monitoring/status` だけで使えます。health、定時の入口、静的ファイル、SCIM、external などほかの経路や、定時の鍵でこの入口を呼ぶと 403 です。画面の Cookie でも呼べません。発行は `local/scheduler-key.mjs` と同じ処理を使い、鍵の文字列は標準出力に出しません。

```sh
mkdir -m 700 -p .local/monitor
node local/monitor-key.mjs alpha 2027-03-25T00:00:00Z .local/monitor/monitor.key
```

標準出力の `{"digest":"…","expiresAt":…}` を `SURF_MONITOR` の `keys` に入れます。`SURF_MONITOR` は `SURF_SCHEDULER` とセットでだけ使います。形は `{"keys":[{"digest":"<64桁の小文字16進>","expiresAt":<Unixミリ秒>}]}`、鍵は1〜2個です。不正な形は `Invalid SURF monitor settings` で起動を拒否し、`SURF_SCHEDULER` がない時と、2つの設定で同じ `digest` を使った時も起動を拒否します。`SURF_COMPANY_ID` がない時は既存の `SURF_COMPANY_ID is required for company settings` で拒否します。会社の `SURF_MONITOR` を外すと入口は404になります。`SURF_COMPANY_ID` がない時の拒否、形の厳しさ、期限（未来から366日以内、ファイルは `0600` で新規作成のみ）は定時の鍵と同じです。

- 入れ替え: 新しいファイルに新しい鍵を発行します。SURF の `SURF_MONITOR` に新旧2つの `digest` を入れ、SURF を再起動します。監視ツールが使う鍵を新しい鍵に切り替えます。動作を確認してから旧い `digest` を外して SURF を再起動します。旧いファイルは削除します。本番の設定変更は設定を変える人が行います。
- 漏れた時: 漏れた鍵の `digest` を `SURF_MONITOR` から外して SURF を再起動し、新しい鍵を発行して監視ツールの設定を入れ替えます。本番では設定を変える人が行います。漏れた鍵のファイルは削除し、監査記録などに鍵の文字列が出ていないか確認します。
- 定時の鍵の入れ替えと漏れた時は `local/company.md#定時の処理を鍵で動かす` の手順です。`SURF_MONITOR` と `SURF_SCHEDULER` に同じ `digest` は入れられません。
- 監視を止める時: 監視ツールの設定を止め、`SURF_MONITOR` を外して SURF を再起動します（本番は設定を変える人が行う）。health の入口は残りますが、状態の入口は404になります。

## 通知の種類ごとの対応手順

監視ツールの通知には、異常か回復か、種類、件数、始まった時刻（日本時間、`JST`）、この文書の見出し名を入れます。次の各節が対応する手順です。本番で設定を変える・新しい版を反映する・鍵を入れ替える操作は設定を変える人が行います。運用担当者が通知を受けて確認し、復旧と再開を判断する人に確認します。代理は `docs/environments.md` の範囲で停止・連絡・手順どおりの再起動と復元を行います。

### 停止・DBの異常

- 確かめること: `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/api/v1/health` で応答を確かめます。200以外なら SURF のプロセス、保存先（`SURF_PERSIST` の場所）、ディスクの空きを確認します。起動ログに DB や会社の照合のエラーが出ていないか見ます。3回連続で正常でない時に通知されます（SURF のプロセスが応答しない時はデータが来ない異常にもなります）。
- 直し方: プロセスが落ちていれば、同じ環境変数と保存先で `node local/start.mjs`（開発は `npm run dev`）を起動し直します。DB の破損が疑われる時は、SURF を止めたまま [ローカルデータのバックアップと復元](../README.md#ローカルデータのバックアップと復元) の手順でバックアップと復元を行います。会社の `surf_company` の照合が合わない時は、正しい保存先と会社設定で起動しているか確認します。
- 直らない時: データを削除したり新しい復元先を作り替えたりせず、止めたまま復旧と再開を判断する人に連絡します。設定の変更は設定を変える人が行います。本番で復元する場合は代理の範囲と権限の控えを確認します。

### 監視の状態取得失敗

- 確かめること: health は200なのに、状態の照会が3回続けて失敗している状態です。`SURF_MONITOR` と `SURF_SCHEDULER` があるか、監視の鍵が `SURF_MONITOR` の `digest` と一致して期限内か、`SURF_COMPANY_ID` と `SURF_COMPANY` が合っているか、監視ツールの `{$SURF.URL}`・`{$SURF.COMPANY}`・`{$SURF.MONITOR.KEY}` の設定と接続経路（リバースプロキシの許可アドレスや SSH 転送）を確認します。状態の応答の形が違う時もこの通知になります。
- 直し方: 監視ツールの設定を直すか、SURF の会社設定を直して再起動します（本番の設定変更は設定を変える人）。期限切れなら「監視の鍵の期限」の手順で入れ替えます。
- 直らない時: health の応答と状態の入口の応答コードを確認し、監視ツールの設定と SURF の設定を設定を変える人に伝えます。SURF のログや認証失敗の記録を確認し、必要なら設定を変える人が会社設定を見直します。

### 定時の処理の停止

- 確かめること: 止まっている処理の名前（`sla-alerts`、`automation`、`draflow`、`schedules`、`absences`、`monthly-report`、`deliveries`、`retention`）を確認します。`SURF_SCHEDULER` と `SURF_SCHEDULER_KEY_FILE`、鍵の期限、`SURF_OPERATIONS_RUNNER` が停止値になっていないか、起動ログの自動処理の表示を確認します。状態の `GET /api/v1/monitoring/status` の `scheduled.tasks` で最後に成功した時刻を見ます（監視ツールのテンプレートでは経過秒と未成功の項目を見ます）。`retention` は1日1回の処理ですが、同じ日の2回目以降の呼び出しも成功時刻が進むため、ほかの処理と同じ10分のしきい値で判定します。
- 直し方: `SURF_OPERATIONS_RUNNER=off` などで止めている時は起動設定を戻して SURF を再起動します（本番の設定変更は設定を変える人）。鍵が期限切れなら「定時の鍵の期限」の手順で入れ替えます。鍵のファイルが読めない・権限が緩い時は権限を直します。手元で1回だけ動かして確かめる時は、`SURF_COMPANY_ID` と `SURF_SCHEDULER_KEY_FILE` を付けて `node local/delivery-runner.mjs --url <SURFのURL> --once` を実行します。処理の失敗は標準エラーに `500 INTERNAL_ERROR` と時刻が出ます。
- 直らない時: サーバーの標準エラーで失敗した処理と時刻を確認します。会社 `locked` や OIDC の `disableLocalLogin` で定時の設定がない状態なら、設定を変える人が会社設定を確認します。データの破損が疑われる時は「停止・DBの異常」の手順に進みます。

### 内部エラーの増加

- 確かめること: 直近5分の `INTERNAL_ERROR` と SCIM の `SCIM_INTERNAL_ERROR` が5件以上です。サーバーの標準エラーで `code` と `correlationId` を確認し、管理者の「監査ログ」画面で同じ時刻の操作を確認します。SCIM の内部エラーは `access_events` に理由 `SCIM_INTERNAL_ERROR` として残り、本文や属性値は残りません。
- 直し方: 同じ操作で繰り返す場合は、その操作を止めて入力と設定を確認します。直近の版を反映した直後なら、設定を変える人が変更内容を確認し、必要なら直前の版に戻すか会社の設定を確認します。DB の異常を伴う時は「停止・DBの異常」の手順を行います。
- 直らない時: エラーが続く間は運用担当者に連絡し、業務データを削除せずに原因の操作と時刻を伝えます。必要なら運用担当者が環境を止め、復旧と再開を判断する人に確認します。

### 通知配送の滞留・失敗

- 確かめること: 予定から15分過ぎた未配送か、直近1時間の失敗が1件以上です。「アカウント設定」→「通知と配送」→「配送履歴」で失敗・再試行待ちの配送を確認します。意図して配送しなかった抑止（`delivery_attempts.detail` の `suppressed: true`）は数えません。定時の配送処理が動いているか、`SURF_SCHEDULER` と鍵、`SURF_OPERATIONS_RUNNER` を確認します。
- 直し方: 「アカウント設定」→「通知と配送」の「キューを処理」を押すか、`POST /api/v1/deliveries/process` を実行者で呼びます。失敗した配送は「配送履歴」から再試行できるものがあります。宛先や通知設定の変更で抑止されたものは、宛先の利用者と権限・通知設定を確認します。定時の処理が止まっている時は「定時の処理の停止」の手順を行います。
- 直らない時: 配送先の設定と権限を直しても回復しない時は、運用担当者に連絡して配送の失敗内容と時刻を伝えます。実メールや実チャットには送らないでください（環境の宣言の範囲）。

### 承認済み作業の滞留

- 確かめること: 承認済み作業の予定から15分過ぎても未処理か、`failed` と `retry` の要対応が1件以上です。作業ジョブの一覧（`GET /api/v1/work-jobs`）と、対象チケットの「支援提案と作業実行」→「作業実行」で状態・試行回数・最後のエラーを確認します。`retry` は自動では再実行されず、人の操作を待ちます。
- 直し方: 対象チケットの担当者・管理者が対象チケットの「支援提案と作業実行」→「作業実行」で確認し、必要なものを再試行または実行します（`POST /api/v1/work-jobs/{uuid}/retry`、`POST /api/v1/work-jobs/{anyId}/execute`）。承認済み作業を処理する定時の配送処理が動いているか確認し、止まっていれば「定時の処理の停止」の手順を行います。
- 直らない時: 何度試しても失敗する時は、作業の内容と対象チケットを運用担当者に伝え、作業を無理に完結させずに止めます。再開するかは復旧と再開を判断する人が決めます。

### 外部連携の滞留・失敗

- 確かめること: 外部連携の待機が30分以上か、要対応があります。要対応は、連携ジョブの `failed` と `manual_required`、委託者ID作業の `manual` と `check`、端末配布作業の `failed` と `unknown`、実行中のまま30分以上動きがない連携ジョブです。開発環境では管理者の「ローカル連携」画面と `GET /api/v1/integrations/jobs` で状態を確認します。会社別環境では、対象チケットの「委託者ID作業（模擬）」や「Intune アプリ配布（模擬）」の画面で状態と結果を確認します。
- 直し方: 開発環境では、原因を直してから管理者で「ローカル連携」の処理を実行するか `POST /api/v1/integrations/jobs/process` を呼びます。要対応のジョブは `POST /api/v1/integrations/jobs/{uuid}/retry` で再投入できます。委託者ID作業は対象チケットで照合（`reconcile`）または手動対応（`manual`）を選び、端末配布作業は再実行または再照合を行います。実在の外部サービスには接続しません。
- 直らない時: 外部IDや対象の対応が合わない時は、運用担当者に連絡してチケットとジョブの状態を伝えます。会社の外部連携設定を変える操作は設定を変える人が行います。

### 権限の控えの書き出し

- 確かめること: 状態の `accessLedger.lastExportedAt` が 900 秒以上前か、応答の `now` より 60 秒以上先か、`null` かを見ます。起動の猶予はありません。長く止めた後の起動では、最初の書き出しが終わるまでの短い間、異常に見えることがあります。先の時刻の時は、サーバーの時計が戻っていないかを確認します。起動ログの「権限の控え」の行で書き出し先と間隔を確認し、書き出し先のフォルダの権限（0700）と空き容量、起動設定 `SURF_LEDGER_DIR`・`SURF_LEDGER_INTERVAL_MS`（1000〜600000 の整数）を確認します。サーバーの標準エラーに出る 1 行の JSON の `code` で失敗の種類を確認します。停止の時に書き出しが 5 秒で終わらなければ、その書き出しをやめて `LEDGER_STOP_TIMEOUT` を出し、終了コード 1 で終わります（前の控えはそのまま使えます）。フォルダが元のデータやバックアップの中、バックアップを並べたフォルダの直下、シンボリックリンク、グループやその他に開いた権限、別の会社の控えがある場所になっていないかを確認します。保存先の SQLite の `surf_ledger_exports` の `exported_at` が最後に成功した控えの作成時刻です。
- 直し方: 書き出し先の権限や空き容量、親フォルダへの書き込みを直します。置いてはいけない場所なら `SURF_LEDGER_DIR` を元のデータ・バックアップと別のディスクの安全なフォルダに直して SURF を再起動します（本番の設定変更は設定を変える人が行います）。別会社の控えが同じフォルダにある時は、正しい会社のフォルダに直して再起動します。一時的に書けない時は60 秒後（間隔が 60 秒より短い時はその間隔）の再試行で回復します。回復すると次の書き出しで `accessLedger.lastExportedAt` が新しくなります。
- 直らない時: 書き出し先を直しても続く時は、サーバーの標準エラーで失敗の `code` と時刻を確認し、データや控えを消さずに運用担当者に連絡します。復元が必要な時は [ローカルデータのバックアップと復元](../README.md#ローカルデータのバックアップと復元) の手順で、壊れる前の最新の自動の控えを使います。Node で `local/start.mjs` を使わない Worker だけの構成は、まだ配備先が決まっていないためこの自動の書き出しの対象外です。

### 保持データの自動削除

- 確かめること: 状態の `retention` を見ます。`deletion` が `clock_blocked` なら時計のずれで削除が止まっています。`lastFailedAt` が残っていれば、削除に失敗し、その後の一巡でまだ確かめ終えていないものがあります。`pendingFiles` が 1 以上で `oldestPendingFileAt` から3日以上（`retentionPendingFileMs`）たっていれば、R2 の添付・規程原本が削除できずに残っています。サーバーの標準エラーで固定の `{"code":"RETENTION_DELETE_FAILED"}` と、起動ログの復元後の保持削除の案内を確認します。管理画面の「保持条件」では方式（`daily` / `daily_temporary` / `clock_blocked`）と最後に削除した日時・件数を見ます。最後の削除の失敗または R2 の削除待ちがある時は、その下に短い1行で失敗時刻と残り件数を表示し、失敗なしで一巡を終えると消えます。監査権限ではログ範囲外の `last_failed_at` を表示しません。
- 直し方: 時計の停止は、サーバーの時計を正しい日時に合わせ、会社設定 `SURF_RETENTION` の `clockConfirmed` に `retention.clockBlockedAt` の日（日本時間）から今日までの確認した日付 `YYYY-MM-DD` を指定して SURF を起動し直します（本番の設定変更は設定を変える人が行います）。正常なスキャンが再開すると `clockBlockedAt` が消えます。R2 の失敗は、保存先の資格情報・容量・接続を直し、起動ログか監視の `pendingFiles` が減ることを確認します。失敗した削除は、次のスキャンか、復元後の保留なら SURF の起動し直しで再試行されます。`delete` を無効にしている間は復元後の保留（`restorePending`）が残るため、自動削除を有効にするか、保留の扱いを運用担当者に確認します。
- 直らない時: 時計を直しても停止が続く時は、`clockConfirmed` の日付が止まった日から今日の範囲にあるか確認し、保留の状態と監査の `retention.delete` の記録を確認します。R2 の残りが減らない時は、キーがまだ DB から参照されていないか（`attachments`・`policy_versions`）を確認し、データを消さずに運用担当者へ連絡します。復元後の起動が止まる時は、ログの案内に従い、`retention_state.restore_pending` と R2 の保存先を確認します。

### 定時の鍵の期限

- 確かめること: 鍵の残りが14日以下です。残りの日数と、期限切れかどうかを確認します。状態の `scheduled.keyExpiresAt` が最後に使った定時の鍵の期限です。`SURF_SCHEDULER` の `digest` と `SURF_SCHEDULER_KEY_FILE` の鍵が一致しているか、起動ログの鍵の期限を確認します。期限切れでは定時の処理が401で止まり、SURF の再起動も拒否されます。
- 直し方: `local/company.md#定時の処理を鍵で動かす` のとおり、新しいファイルに `node local/scheduler-key.mjs` で鍵を発行し、`SURF_SCHEDULER` の `keys` と `SURF_SCHEDULER_KEY_FILE` を新しい鍵にして SURF を再起動します（本番の設定変更は設定を変える人）。新しい期限になると復旧します。
- 直らない時: 鍵を入れ替えても回復しない時は、古い鍵の `digest` が残っていないか、`SURF_SCHEDULER_KEY_FILE` が新しいファイルを指しているか確認し、設定を変える人に設定を伝えます。漏れた時は `local/company.md` の手順で古い `digest` を外します。

### 監視の鍵の期限

- 確かめること: 鍵の残りが14日以下です。状態の `monitorKeyExpiresAt` で残りを確認します。期限が切れると状態を読めなくなり、「監視の状態取得失敗」になります。監視ツールが使う鍵、会社の `SURF_MONITOR` の `digest`、`surf_company` の会社IDが一致しているか確認します。
- 直し方: 新しいファイルに `node local/monitor-key.mjs` で鍵を発行し、`SURF_MONITOR` の `keys` を新しい鍵にして SURF を再起動します（本番の設定変更は設定を変える人）。監視ツールの鍵を新しいものに切り替えます（テンプレートでは `{$SURF.MONITOR.KEY}`）。新しい期限になると復旧します。
- 直らない時: 監視ツールの認証失敗が続く時は会社IDと接続先の設定を確認し、設定を変える人に会社設定と鍵の状態を伝えます。漏れた時は `SURF_MONITOR` から漏れた `digest` を外して再起動し（本番は設定を変える人）、新しい鍵に替えます。

## 見張り役（任意の見本）

`local/monitor.mjs` は、SURF とは別のプロセスとして動かせる任意の見本です。本番で使うことは求めません。機能も広げません。開発や試験で、通知の形を確かめる時に使います。本番では外部の監視ツールを使います。

- `local/start.mjs` からは起動しません。SURF が止まっていても動かすため、別のプロセスとして起動します。
- `GET /api/v1/health` と、会社の `SURF_MONITOR` を設定した時だけ `GET /api/v1/monitoring/status` を読みます。成功した照会は監査や業務データを書きません。
- 状態と判定は `local/monitor-rules.mjs` に置き、しきい値もそこだけに置きます。前の「しきい値」の表は同じ値です。通知には固定の日本語と数だけを使い、本文・件名・氏名・メール・チケット番号・ID・エラー文・鍵・URL を入れません。
- 通知先は初期設定では localhost だけです。外部の宛先を使えるのは、[環境の宣言](environments.md)で承認された環境だけです。その時は `SURF_MONITOR_EXTERNAL=approved` を設定します。

通知のまとめ方と繰り返しは次のとおりです。

- 鍵の残りは14日以下、3日以下、期限切れの段階です。段階が進んだ時は4時間を待たず1回知らせ、同じ段階では繰り返しません。新しい期限になった時は回復を1回知らせます。
- 4時間ごとの繰り返しは、鍵の期限では行いません。
- 1回の確認で複数の異常や回復があれば1通にまとめます。送信に失敗した時は次の間隔で再送し、その間に回復した時は異常と回復の両方を1通にします。
- 送信が時間切れで届いたか分からない時は、欠落を避けるため再送します。この場合は同じ通知が重複して届くことがあります。
- SURF が止まっている間・状態を読めない間は、ほかの種類の状態をそのまま保ちます。その間に回復や新しい異常とは判定しません。回復は、通知した異常が5回続けて正常だった時に1回だけ知らせます。

### 見張り役の環境変数

| 変数 | 内容 |
|---|---|
| `SURF_MONITOR_URL` | SURF の origin。`http://localhost:<port>`、`http://127.0.0.1:<port>` または `https://...` |
| `SURF_COMPANY_ID` | 会社ID。鍵ファイルを使う時は必須 |
| `SURF_MONITOR_KEY_FILE` | 監視の鍵ファイル。未指定なら health だけを見る（会社なしの開発環境用。起動時にそう表示する） |
| `SURF_MONITOR_DESTINATION_FILE` | 送り先 URL を1行だけ書いたファイル |
| `SURF_MONITOR_FORMAT` | `slack`（既定）または `teams` |
| `SURF_MONITOR_STATE` | 状態ファイル。必須。会社IDと SURF の URL が違う状態ファイルは拒否する |
| `SURF_MONITOR_INTERVAL_MS` | 確認間隔。既定 60000、1000 以上 |
| `SURF_MONITOR_EXTERNAL` | localhost 以外へ送る時だけ `approved` |
| `SURF_ENVIRONMENT` | `development` では localhost 以外へ送らない |

鍵と送り先のファイルは通常ファイルで、グループとその他に権限がないこと（`0600` など、`mode & 0o077 === 0`）を確認し、毎回読み直します。鍵・送り先URL・`Authorization` は、出力・状態ファイル・エラー文のどこにも出しません。

宛先 URL に利用者名やパスワードは書けません。localhost 以外は `SURF_MONITOR_EXTERNAL=approved`、`https`、`SURF_ENVIRONMENT` が `development` ではない時だけ許可します。リダイレクトは追わず、失敗にします。SURF への要求もリダイレクトを追いません。要求は10秒で時間切れ、応答の本文は64KBを上限にして形を検査します。形が違う状態の応答は「状態を読めない」扱いです。

### コピーして動かす例（開発）

会社 `alpha` の例です。期限は実行時の日付より未来にします。別のファイル名で受け口を増やす時は `received-2.jsonl` のように新しい名前を使います。

```sh
npm run build
mkdir -m 700 -p .local/monitor
SCHED="$(node local/scheduler-key.mjs alpha 2027-03-25T00:00:00Z .local/monitor/scheduler.key)"
MON="$(node local/monitor-key.mjs alpha 2027-03-25T00:00:00Z .local/monitor/monitor.key)"
export SURF_SCHEDULER="{\"keys\":[${SCHED}]}"
export SURF_MONITOR="{\"keys\":[${MON}]}"
SURF_COMPANY_ID=alpha SURF_COMPANY_MODE=demo SURF_PORT=8811 \
  SURF_SCHEDULER_KEY_FILE=.local/monitor/scheduler.key \
  SURF_PERSIST=.local/monitor/data SURF_ENVIRONMENT=development \
  node local/start.mjs
```

別の端末で、試験用の受け口を起動します。

```sh
node local/monitor-receiver.mjs --port 18990 --out .local/monitor/received.jsonl
```

送り先ファイルを作り、試験通知を1件送ります。

```sh
printf 'http://127.0.0.1:18990/hook\n' > .local/monitor/destination
chmod 600 .local/monitor/destination
SURF_MONITOR_URL=http://127.0.0.1:8811 \
SURF_COMPANY_ID=alpha \
SURF_MONITOR_KEY_FILE=.local/monitor/monitor.key \
SURF_MONITOR_DESTINATION_FILE=.local/monitor/destination \
SURF_MONITOR_STATE=.local/monitor/state.json \
SURF_MONITOR_FORMAT=slack \
SURF_ENVIRONMENT=development \
node local/monitor.mjs --test
```

受け口の `.local/monitor/received.jsonl` に1行届いていれば送れています。続けて見張る時は `--test` を外して起動します。`--help` は使い方を表示し、`--once` は1回だけで、SURF が異常な時または送信に失敗した時に終了コード1を返します。SIGTERM と SIGINT で状態を残して終わります。

確認のたびに、標準出力へ1行の JSON（`at`、判定した種類の `types`、送信の成否の `sent`）を出します。異常がなければ `types` は空で `sent` は `null` です。同じ状態ファイルで2つ同時に動かせません。排他のファイルは `状態ファイル.lock` で、異常終了で残っても持ち主のプロセスがいなければ引き継ぎます。状態ファイルは `0600` で、一時ファイルから `rename` で書きます。壊れている・形が違う状態ファイルは初期化せず、理由を出して終了コード1にします。

### 試験用の受け口で確かめる

`local/monitor-receiver.mjs` は `127.0.0.1` だけで待ち、受けた時刻（`at`）と本文（`body`）を1行の JSONL で残します。新しいファイルにだけ書き、権限は `0600`、本文は64KBまでです。

- 通知の確認: 上の例の `--test` を送り、`received.jsonl` の行を開きます。Slack 形式は `{"text":"…"}`、Teams 形式は `type: "message"` の AdaptiveCard 1.4 で、`TextBlock` に `wrap: true` が付きます。
- 異常の確認: 見張り役を `SURF_MONITOR_INTERVAL_MS=1000` で動かし、SURF を止めます。3回続けて失敗した後に通知が届くことを確認します。元に戻して5回正常になったら回復の通知が届きます。
- 同じ異常で通知が増えないこと、4時間の繰り返し、送信失敗の再送、再起動で同じ通知を繰り返さないことは `test/monitor-rules.test.mjs` と `test/monitoring.test.mjs` で確かめています。

## 限界

- SURF は状態を返すだけで、通知を送りません。監視ツールやその機械が止まった時は、別の仕組みがない限り知らせられません。監視ツールを続けて動かす仕組みは導入組織が用意します。
- 状態ファイルと通知の重複・再送の扱いは監視ツールによります。監視ツールの時計がずれても経過時間と鍵の残りは SURF の `now` を使いますが、通知の繰り返しや状態の保存時刻は監視ツールの時計を使います。
- 監視ツールの通知先と実際の到達は、設定しただけでは確かめられません。本番の前に、実際の宛先に届くことを確かめます。
- 鍵を平文の HTTP でネットワークに流さないでください。別の機械からつなぐ時は、TLS のリバースプロキシか SSH のポート転送を使います。

## 確かめたこと

| 確かめた日 | 確かめたこと | 版 | 結果 |
|---|---|---|---|
| 2026-12-28 | Zabbix テンプレートの取り込み、停止、DB の異常（503）、状態の取得失敗、定時の処理の停止、内部エラーの増加、配送失敗の異常と復旧 | Zabbix 7.0.33（`zabbix-server-pgsql`、`zabbix-web-nginx-pgsql`）、PostgreSQL 17.12 | `test/zabbix-docker.mjs` で確認 |
| 2026-12-28 | nginx の設定の構文と、2つの `GET` 経路以外が通らないこと（TLS 証明書の検証と、許可していないアドレスの拒否を含む） | nginx 1.27.5 | Docker の nginx で確認 |

## 本番の前に人が行うこと

[環境の宣言](environments.md#本番を始める前に)のとおり、次の3つが済むまで本番を承認しません。行うのは導入組織です。

1. [運用体制の様式](operations-form.md)を記入し、SURF が止まっていても開ける場所に、非公開で保管します。
2. 外部の監視ツールを、SURF とは別の機械で動かします。同じ機械では、機械ごと止まった時に知らせられません。
3. 異常と復旧の通知が、運用担当者に実際に届くことを確かめ、日付を様式に記録します。宛先は書きません。

ほかに、次のことを済ませます。

- 監視ツールの設定（`{$SURF.URL}`、`{$SURF.COMPANY}`、`{$SURF.MONITOR.KEY}`、必要なしきい値）と、TLS リバースプロキシまたは SSH ポート転送を設定します。証明書は検証します。
- しきい値を変える場合は、[監視の指標](#監視の指標)と[しきい値](#しきい値)を見て、導入組織が決めます。
- 実際の運用担当者への連絡先、代理の範囲、時間切れや重複の扱いを、様式に合わせて決めます。監視ツールが止まった時の連絡方法も決めます。このリポジトリに監視ツールを常駐させる仕組みはありません。
