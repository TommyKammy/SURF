# 監視と通知

SURF の停止、DB の異常、定時の処理の停止、エラーの増加、配送・承認済み作業・外部連携の滞留と失敗を、SURF とは別のプロセス `local/monitor.mjs` で見張り、設定した通知先へ知らせる仕組みです。通知には本文・件名・氏名・メール・チケット番号・ID・エラー文・鍵・URLを入れません。固定の日本語と数だけを使います。

- 見張り役は `local/start.mjs` から起動しません。SURF が止まっていても動かすため、別のプロセスとして起動します。
- 見張り役は `GET /api/v1/health` と、会社の `SURF_MONITOR` を設定した時だけ `GET /api/v1/monitoring/status` を読みます。成功した照会は監査や業務データを書きません。
- 状態と判定は `local/monitor-rules.mjs` に置き、しきい値もそこだけに置きます。この文書のしきい値の表は同じ値です。
- 通知先は初期設定では localhost だけです。外部の宛先を使えるのは、[環境の宣言](environments.md)で承認された本番だけです。その時は `SURF_MONITOR_EXTERNAL=approved` を設定します。

## しきい値

`local/monitor-rules.mjs` の `THRESHOLDS` と同じ値です（時間はミリ秒、`errorsWindowSeconds` だけ秒）。

| 定数 | 値 | 意味 |
|---|---|---|
| `serviceFailures` | `3` | health が3回続けて正常でない |
| `monitorAccessFailures` | `3` | health は正常だが状態照会が3回続けて失敗した |
| `recoveryChecks` | `5` | 5回続けて正常なら回復を1回知らせる |
| `observationGapMs` | `300000` | 見張り役の確認が5分以上あいたら、定時の処理の停止を数え直す |
| `repeatMs` | `14400000` | 同じ異常は最初の通知のあと4時間ごとに知らせる |
| `scheduledMaxAgeMs` | `600000` | 定時の処理が10分成功していない（最後の成功と見始めた時刻の遅い方から） |
| `errorsWindowSeconds` | `300` | エラーの数える窓は直近5分 |
| `errorsThreshold` | `5` | 直近5分の内部エラーが5件以上 |
| `deliveriesOverdueMs` | `900000` | 配送予定から15分過ぎても未配送 |
| `deliveriesFailedThreshold` | `1` | 直近1時間の配送失敗が1件以上（意図した抑止は数えない） |
| `deliveriesFailureWindowMs` | `3600000` | 配送失敗を数える窓は直近1時間 |
| `workJobsOverdueMs` | `900000` | 承認済み作業の予定から15分過ぎても未処理 |
| `workJobsAttentionThreshold` | `1` | 作業の要対応（failed と retry）が1件以上 |
| `integrationsWaitingMs` | `1800000` | 外部連携が30分以上待機 |
| `integrationsAttentionThreshold` | `1` | 外部連携の要対応が1件以上 |
| `integrationsRunningStaleMs` | `1800000` | 実行中のまま30分以上動きがない連携も要対応 |
| `keyWarnMs` | `1209600000` | 鍵の残りが14日以下 |
| `keyUrgentMs` | `259200000` | 鍵の残りが3日以下 |
| `keyExpiredMs` | `0` | 鍵が期限切れ（残りが0以下） |

- 経過時間は状態照会が返す `now` を基準にします。見張り役の時計のずれを受けません。
- 予定から一定時間を過ぎたかの境目は、しきい値以上で該当します。
- 鍵の残りは14日以下、3日以下、期限切れの段階です。段階が進んだ時は4時間を待たず1回知らせ、同じ段階では繰り返しません。新しい期限になった時は回復を1回知らせます。
- 4時間ごとの繰り返しは、鍵の期限では行いません。
- 1回の確認で複数の異常や回復があれば1通にまとめます。送信に失敗した時は次の間隔で再送し、その間に回復した時は異常と回復の両方を1通にします。
- 送信が時間切れで届いたか分からない時は、欠落を避けるため再送します。この場合は同じ通知が重複して届くことがあります。
- SURF が止まっている間・状態を読めない間は、ほかの種類の状態をそのまま保ちます。その間に回復や新しい異常とは判定しません。回復は、通知した異常が5回続けて正常だった時に1回だけ知らせます。

## 設定と起動

### 会社の設定

`SURF_MONITOR` は `SURF_SCHEDULER` とセットでだけ使います。形は同じで、`{"keys":[{"digest":"<64桁の小文字16進>","expiresAt":<Unixミリ秒>}]}`、鍵は1〜2個です。不正な形は `Invalid SURF monitor settings` で起動を拒否し、`SURF_SCHEDULER` がない時と、2つの設定で同じ `digest` を使った時も起動を拒否します。`SURF_COMPANY_ID` がない時は既存の `SURF_COMPANY_ID is required for company settings` で拒否します。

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

## 鍵の発行・入れ替え・漏れた時

監視の鍵は `surf_mon_v1_` ではじまる専用の鍵で、`GET /api/v1/monitoring/status` だけで使えます。health、定時の入口、静的ファイル、SCIM、external などほかの経路や、定時の鍵でこの入口を呼ぶと403です。画面の Cookie でも呼べません。発行は `local/scheduler-key.mjs` と同じ処理を使い、鍵の文字列は標準出力に出しません。

```sh
mkdir -m 700 -p .local/monitor
node local/monitor-key.mjs alpha 2027-03-25T00:00:00Z .local/monitor/monitor.key
```

標準出力の `{"digest":"…","expiresAt":…}` を `SURF_MONITOR` の `keys` に入れます。会社の `SURF_MONITOR` を外すと入口は404になります。`SURF_COMPANY_ID` がない時の拒否、形の厳しさ、期限（未来から366日以内、ファイルは `0600` で新規作成のみ）は定時の鍵と同じです。

- 入れ替え: 新しいファイルに新しい鍵を発行します。SURF の `SURF_MONITOR` に新旧2つの `digest` を入れ、SURF を再起動します。見張り役の `SURF_MONITOR_KEY_FILE` を新しいファイルに切り替えます（見張り役は毎回読み直すので、次の確認から新しい鍵を使います）。動作を確認してから旧い `digest` を外して SURF を再起動します。旧いファイルは削除します。本番の設定変更は PO が行います。
- 漏れた時: 漏れた鍵の `digest` を `SURF_MONITOR` から外して SURF を再起動し、新しい鍵を発行してファイルと設定を入れ替えます。本番では PO が行います。漏れた鍵のファイルは削除し、監査記録などに鍵の文字列が出ていないか確認します。
- 定時の鍵の入れ替えと漏れた時は `local/company.md#定時の処理を鍵で動かす` の手順です。`SURF_MONITOR` と `SURF_SCHEDULER` に同じ `digest` は入れられません。
- 見張り役を止める時: 見張り役のプロセスを止め、`SURF_MONITOR` を外して SURF を再起動します（本番は PO が行う）。health の入口は残りますが、状態の入口は404になります。

## 通知の種類ごとの対応手順

通知の文には、異常か回復か、種類、件数、始まった時刻（日本時間、`JST`）、この文書の見出し名を入れます。次の各節が対応する手順です。本番で設定を変える・新しい版を反映する・鍵を入れ替える操作は PO が行います。代理は `docs/environments.md` の範囲で停止・連絡・手順どおりの再起動と復元を行います。

### 停止・DBの異常

- 確かめること: `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<port>/api/v1/health` で応答を確かめます。200以外なら SURF のプロセス、保存先（`SURF_PERSIST` の場所）、ディスクの空きを確認します。起動ログに DB や会社の照合のエラーが出ていないか見ます。3回連続で正常でない時に通知されます。
- 直し方: プロセスが落ちていれば、同じ環境変数と保存先で `node local/start.mjs`（開発は `npm run dev`）を起動し直します。DB の破損が疑われる時は、SURF を止めたまま [ローカルデータのバックアップと復元](../README.md#ローカルデータのバックアップと復元) の手順でバックアップと復元を行います。会社の `surf_company` の照合が合わない時は、正しい保存先と会社設定で起動しているか確認します。
- 直らない時: データを削除したり新しい復元先を作り替えたりせず、止めたまま PO に連絡します。本番で復元する場合は代理の範囲と権限の控えを確認します。

### 監視の状態取得失敗

- 確かめること: health は200なのに、状態の照会が3回続けて失敗している状態です。`SURF_MONITOR` と `SURF_SCHEDULER` があるか、鍵ファイルの権限が `mode & 0o077 === 0` か、鍵が `SURF_MONITOR` の `digest` と一致して期限内か、`SURF_COMPANY_ID` と `SURF_MONITOR_URL` が合っているかを確認します。状態の応答の形が違う時もこの通知になります。
- 直し方: 見張り役を止めずに鍵ファイルを正しいものに置き換えるか、SURF の会社設定を直して再起動します（本番は PO）。期限切れなら「監視の鍵の期限」の手順で入れ替えます。状態ファイルの会社IDや URL が違う時は、設定に合う状態ファイルを指定します。
- 直らない時: 見張り役を止め、health の応答と状態の入口の応答コードを確認して、`local/monitor.mjs` の設定を PO に伝えます。SURF のログや認証失敗の記録を確認し、必要なら PO が会社設定を見直します。

### 定時の処理の停止

- 確かめること: 通知の固定のタスク名（`sla-alerts`、`automation`、`draflow`、`schedules`、`absences`、`monthly-report`、`deliveries`、`retention`）で止まっている処理を確認します。`SURF_SCHEDULER` と `SURF_SCHEDULER_KEY_FILE`、鍵の期限、`SURF_OPERATIONS_RUNNER` が停止値になっていないか、起動ログの自動処理の表示を確認します。状態の `GET /api/v1/monitoring/status` の `scheduled.tasks` で最後に成功した時刻を見ます。
- 直し方: `SURF_OPERATIONS_RUNNER=off` などで止めている時は起動設定を戻して SURF を再起動します（本番は PO）。鍵が期限切れなら「定時の鍵の期限」の手順で入れ替えます。鍵のファイルが読めない・権限が緩い時は権限を直します。手元で1回だけ動かして確かめる時は、`SURF_COMPANY_ID` と `SURF_SCHEDULER_KEY_FILE` を付けて `node local/delivery-runner.mjs --url <SURFのURL> --once` を実行します。処理の失敗は標準エラーに `500 INTERNAL_ERROR` と時刻が出ます。
- 直らない時: サーバーの標準エラーで失敗した処理と時刻を確認します。会社 `locked` や OIDC の `disableLocalLogin` で定時の設定がない状態なら、PO が会社設定を確認します。データの破損が疑われる時は「停止・DBの異常」の手順に進みます。

### 内部エラーの増加

- 確かめること: 直近5分の `INTERNAL_ERROR` と SCIM の `SCIM_INTERNAL_ERROR` が5件以上です。サーバーの標準エラーで `code` と `correlationId` を確認し、管理者の「監査ログ」画面で同じ時刻の操作を確認します。SCIM の内部エラーは `access_events` に理由 `SCIM_INTERNAL_ERROR` として残り、本文や属性値は残りません。
- 直し方: 同じ操作で繰り返す場合は、その操作を止めて入力と設定を確認します。直近の版を反映した直後なら、PO が変更内容を確認し、必要なら直前の版に戻すか会社の設定を確認します。DB の異常を伴う時は「停止・DBの異常」の手順を行います。
- 直らない時: エラーが続く間は PO に連絡し、業務データを削除せずに原因の操作と時刻を伝えます。必要なら環境を止めます。

### 通知配送の滞留・失敗

- 確かめること: 予定から15分過ぎた未配送か、直近1時間の失敗が1件以上です。「アカウント設定」→「通知と配送」→「配送履歴」で失敗・再試行待ちの配送を確認します。意図して配送しなかった抑止（`delivery_attempts.detail` の `suppressed: true`）は数えません。定時の配送処理が動いているか、`SURF_SCHEDULER` と鍵、`SURF_OPERATIONS_RUNNER` を確認します。
- 直し方: 「アカウント設定」→「通知と配送」の「キューを処理」を押すか、`POST /api/v1/deliveries/process` を実行者で呼びます。失敗した配送は「配送履歴」から再試行できるものがあります。宛先や通知設定の変更で抑止されたものは、宛先の利用者と権限・通知設定を確認します。定時の処理が止まっている時は「定時の処理の停止」の手順を行います。
- 直らない時: 配送先の設定と権限を直しても回復しない時は、PO に連絡して配送の失敗内容と時刻を伝えます。実メールや実チャットには送らないでください（環境の宣言の範囲）。

### 承認済み作業の滞留

- 確かめること: 承認済み作業の予定から15分過ぎても未処理か、`failed` と `retry` の要対応が1件以上です。作業ジョブの一覧（`GET /api/v1/work-jobs`）と、対象チケットの「支援提案と作業実行」→「作業実行」で状態・試行回数・最後のエラーを確認します。`retry` は自動では再実行されず、人の操作を待ちます。
- 直し方: 対象チケットの担当者・管理者が対象チケットの「支援提案と作業実行」→「作業実行」で確認し、必要なものを再試行または実行します（`POST /api/v1/work-jobs/{uuid}/retry`、`POST /api/v1/work-jobs/{anyId}/execute`）。承認済み作業を処理する定時の配送処理が動いているか確認し、止まっていれば「定時の処理の停止」の手順を行います。
- 直らない時: 何度試しても失敗する時は、作業の内容と対象チケットを PO に伝え、作業を無理に完結させずに止めます。

### 外部連携の滞留・失敗

- 確かめること: 外部連携の待機が30分以上か、要対応があります。要対応は、連携ジョブの `failed` と `manual_required`、委託者ID作業の `manual` と `check`、端末配布作業の `failed` と `unknown`、実行中のまま30分以上動きがない連携ジョブです。開発環境では管理者の「ローカル連携」画面と `GET /api/v1/integrations/jobs` で状態を確認します。会社別環境では、対象チケットの「委託者ID作業（模擬）」や「Intune アプリ配布（模擬）」の画面で状態と結果を確認します。
- 直し方: 開発環境では、原因を直してから管理者で「ローカル連携」の処理を実行するか `POST /api/v1/integrations/jobs/process` を呼びます。要対応のジョブは `POST /api/v1/integrations/jobs/{uuid}/retry` で再投入できます。委託者ID作業は対象チケットで照合（`reconcile`）または手動対応（`manual`）を選び、端末配布作業は再実行または再照合を行います。実在の外部サービスには接続しません。
- 直らない時: 外部IDや対象の対応が合わない時は、PO に連絡してチケットとジョブの状態を伝えます。会社の外部連携設定を変える操作は PO が行います。

### 定時の鍵の期限

- 確かめること: 通知の固定の段階（残り14日以下、残り3日以下、期限切れ）を確認します。状態の `scheduled.keyExpiresAt` が最後に使った定時の鍵の期限です。`SURF_SCHEDULER` の `digest` と `SURF_SCHEDULER_KEY_FILE` の鍵が一致しているか、起動ログの鍵の期限を確認します。期限切れでは定時の処理が401で止まり、SURF の再起動も拒否されます。
- 直し方: `local/company.md#定時の処理を鍵で動かす` のとおり、新しいファイルに `node local/scheduler-key.mjs` で鍵を発行し、`SURF_SCHEDULER` の `keys` と `SURF_SCHEDULER_KEY_FILE` を新しい鍵にして SURF を再起動します（本番は PO）。段階が進んだ通知は4時間待たずに届きます。新しい期限で正常に戻ると回復を1回知らせます。
- 直らない時: 鍵を入れ替えても回復しない時は、古い鍵の `digest` が残っていないか、`SURF_SCHEDULER_KEY_FILE` が新しいファイルを指しているか確認し、PO に設定を伝えます。漏れた時は `local/company.md` の手順で古い `digest` を外します。

### 監視の鍵の期限

- 確かめること: 通知の固定の段階と、状態の `monitorKeyExpiresAt` を確認します。見張り役の `SURF_MONITOR_KEY_FILE`、会社の `SURF_MONITOR` の `digest`、`surf_company` の会社IDが一致しているか確認します。
- 直し方: 新しいファイルに `node local/monitor-key.mjs` で鍵を発行し、`SURF_MONITOR` の `keys` を新しい鍵にして SURF を再起動します（本番は PO）。見張り役の `SURF_MONITOR_KEY_FILE` を新しいファイルに向けます。見張り役は毎回ファイルを読み直すので、そのまま次の確認から新しい鍵で状態を読めます。期限切れ・段階が進んだ時はすぐに知らせ、新しい期限になったら回復を1回知らせます。
- 直らない時: 見張り役の認証失敗が続く時は `SURF_COMPANY_ID` と `SURF_MONITOR_URL` を確認し、PO に会社設定と鍵ファイルの状態を伝えます。漏れた時は `SURF_MONITOR` から漏れた `digest` を外して再起動し（本番は PO）、新しい鍵に替えます。

## 限界

- 見張り役を SURF と同じ PC に置くと、PC ごと止まった時に知らせられません。本番では別の機械に置きます。今の SURF は同じ PC の中からしかつながらないため、別の機械からのつなぎ方は、本番の置き場所と一緒に決めます。
- 動いている間に鍵・送り先・状態のファイルを読み書きできなくなっても、見張り役は止まりません。標準エラーに理由を出し、次の確認でもう一度試します。状態を書けないまま再起動すると、同じ通知が重複することがあります。
- 見張り役自身が止まったことも知らせられません。見張り役を続けて動かす仕組みは別に必要です。
- 送信が時間切れになった時は、届いたか分からないため再送します。同じ通知が重複して届くことがあります。欠落より重複を選んでいます。
- 通知先は初期設定では localhost だけです。外部の宛先を使うには環境の宣言の承認と PO の判断が必要です。実在の連絡先や外部サービスへの到達は、この実装だけでは確かめられません。
- 状態ファイルは同じ PC の同じ保存先で1つです。見張り役の時計がずれても経過時間は状態照会の `now` を使いますが、4時間の繰り返しと状態の保存時刻は見張り役の時計を使います。

## 本番の前に人が行うこと

[環境の宣言](environments.md#異常の知らせ)のとおり、次の1と2が済むまで本番を承認しません。

1. 見張り役を、SURF とは別の機械で動かします。
2. 実際の宛先に `--test` の通知を送り、PO に届いたことを確かめて、日付を下の表に書きます。宛先は書きません。

| 確かめた日 | 結果 |
|---|---|
| — | **未実施**。確かめたのは試験用の受け口までです |

ほかに、次のことを済ませます。

- 実際の運用担当者への連絡先、代理の範囲、時間切れや重複の扱いを PO と確認します。本番の前に、見張り役を続けて動かす仕組み（OS のサービスなど）を PO が用意します。このリポジトリには見張り役を常駐させる仕組みはありません。
