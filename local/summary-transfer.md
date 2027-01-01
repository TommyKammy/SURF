# 会社別の状態集計を別ホストへ送る（Phase 4.6-2）

[Issue #5](https://github.com/TommyKammy/SURF/issues/5) の開発検証用。[送受信ツール](summary-transfer.mjs) は明示起動のみ。既存の起動コマンド、127.0.0.1 の待受、Host 検証はそのまま使う。通常の SURF 起動では送受信もスケジュール登録も行わない。

## 設計判断

|比較項目|同じホストで取得して結果だけを送る（採用）|SURF 側に限定 HTTPS 入口を置く|
|---|---|---|
|通信方向|SURF 側から受信側へ一方向に開始|連携先から SURF 側へ開始|
|常駐処理|SURF、既存のタイマー、受信側の専用プロセス。送信は1回で終了|SURF、常駐ゲートウェイ、連携先の取得処理|
|秘密値|集計キーは SURF 側だけ。双方が自分の TLS 秘密鍵を保管|ゲートウェイ側で集計キーを管理し、外部呼出元に証明書を配布|
|可用性|定期取得。切断中は時間切れを表示し、復帰時に最新値を再取得|必要時に即時照会できる。入口や SURF の停止中は取得不可|
|分離|会社・利用先ごとに証明書、設定、受信ポート、履歴を分離|呼出元証明書と固定経路・会社の対応を入口で維持|
|保守|既存のローカル運用と受信側の証明書・ジョブを管理|SURF 側で着信許可、入口の更新、経路制御、監視が必要|

初期用途は状態別件数の定期更新。即時照会のために SURF 側へ着信経路を設ける必要がないため送信方式を採用した。履歴の全件同期やイベント配送は保証しない。

```text
A  SURF ホスト（会社ごとに分離）           B  連携先ホスト（利用先ごとに分離）
会社別 SURF ← GET /api/v1/external/summary
  127.0.0.1          ↑ 集計キー
                 send（単発） ── mTLS ──→ receive（常駐） → 受信履歴 → status
                    ↓                      固定の /v1/surf-summary
                 送信履歴
```

- A 内のループバックと会社別プロセス、実行ユーザー、保護した設定ファイルを信頼する。ポートを他の処理に再利用しない。A から B の指定プライベート IPv4・TCP ポートのみ接続を許可し、B でも A の送信元に絞る。公開アドレス、全インターフェース指定、任意 URL は使用できない。
- A は集計キーと、設定から固定した `X-Surf-Report-Company` と `X-Surf-Report-Client` を送る。SURF は両者と認証結果の一致を確認。ヘッダーだけでは認可されない。既存のヘッダー指定なしの集計利用も維持する。
- ホスト間は TLS 1.3、専用 CA、両端の証明書名と相手の証明書 SHA-256 で相互確認。B が受け付ける POST は集計結果または取得失敗の通知だけ。B に SURF の操作を要求する経路はない。業務画面、管理、個票、MCP、業務データの更新、URL 転送は対象外。
- 親なし・未統合のチケットを状態別に数える。`open / pending / resolved / closed` の最大4行。個票 API の閲覧対象とは母集団が異なる。会社、利用先、試行 ID、観測時刻、相関 ID、件数のみ渡す。鍵、Cookie、表題、エラー本文を渡さない。

## 開発環境で再現する

Node.js 26、OpenSSL または LibreSSL が必要。リポジトリ直下で実行する。

```sh
npm run build
SURF_ENVIRONMENT=development node --test test/summary-transfer.test.mjs test/company.test.mjs
# 独立した受信環境を使う場合のみ。ローカル Docker と取得済みの node:$(cat .node-version)-alpine が必要
SURF_ENVIRONMENT=development node --test test/summary-transfer-docker.mjs
```

[結合試験](../test/summary-transfer.test.mjs) は同じテストプロセス内で合成会社・利用先、証明書、各種拒否と失敗を検証する。独立ケースの間で試験用履歴の時刻を動かす。[隔離試験](../test/summary-transfer-docker.mjs) はホスト側に一時 SURF と単発ジョブ、Linux コンテナ側に専用受信処理を置き、実時間で停止・復帰を測る。ホスト側に公開する試験ポートは 127.0.0.1 のみ。受信側の一時ファイルは tmpfs に置き、リポジトリや A の鍵をマウントしない。試験 CA を端末に登録しない。試験後にコンテナと一時ディレクトリを破棄する。

## 1社・1利用先の設定例

以下は `alpha` 会社の `metrics` 用。例のアドレスと証明書の指紋は実際の配備値に置き換える。秘密値は例示していない。B には Node.js 26 と `local/summary-transfer.mjs` だけを配備できる（受信 `receive` と `status` は `src/secrets.ts` がなくても動く）。A の送信 `send` は `report.key` の強さと形式を確認するため `src/secrets.ts` を動的に読み込む。送信側には `local/summary-transfer.mjs` から見て `../src/secrets.ts` になる位置に `src/secrets.ts` も配備する。

1. A で [集計 API の設定](company.md#集計api-v1) に従い、この利用先専用にキーを発行する。出力先は送信用ディレクトリの `report.key`。既存利用先を残し、発行された検証値を `SURF_REPORT_CLIENTS` に含める。A の会社 ID、ポート、DB の対応を確認する。
2. 両端に専用実行ユーザー所有のディレクトリを別々に用意する（例は A が `.local/alpha-metrics-send`、B が `.local/alpha-metrics-receive`）。権限 0700、作成時は `umask 077`。設定・証明書・履歴を他の利用先と共有しない。秘密鍵と集計キーは本人所有の通常ファイル、権限 0600。リポジトリやコマンド引数に秘密値を入れない。
3. 各端で鍵を作成し、専用 CA で別々に証明書を発行する。各ディレクトリに CA の公開証明書 `ca.pem`、自身の公開証明書 `cert.pem`、自身の秘密鍵 `tls.key` を置く。A は clientAuth、DNS SAN `send.metrics.alpha.surf.internal`、B は serverAuth、DNS SAN `receive.metrics.alpha.surf.internal`。名前は `役割.利用先.会社.surf.internal` の固定形。ワイルドカード不可。CA 秘密鍵は配備しない。
4. 各端で `openssl x509 -in cert.pem -noout -fingerprint -sha256` を実行し、管理経路で照合した**相手の**指紋を区切りなしの小文字16進64桁で設定する。各端の `transfer.json` は次のとおり。A の `address` は B の接続先、B は自分の待受アドレス。ポートは 1024〜65535。閉域 IPv4 または試験用 127.0.0.1 を指定する。

A の送信設定

```json
{
  "role": "send",
  "company": "alpha",
  "client": "metrics",
  "surfPort": 8811,
  "address": "10.20.30.40",
  "port": 8443,
  "peerSha256": "受信証明書の指紋に置換"
}
```

B の受信設定

```json
{
  "role": "receive",
  "company": "alpha",
  "client": "metrics",
  "address": "10.20.30.40",
  "port": 8443,
  "peerSha256": "送信証明書の指紋に置換"
}
```

## 起動確認・監視

B で次を実行し、`Ready` を確認する。設定を変えたら受信プロセスだけを再起動する。

```sh
node local/summary-transfer.mjs receive .local/alpha-metrics-receive
```

A で対象会社の SURF を起動し、集計 API の動作を確認してから1回送る。

```sh
node local/summary-transfer.mjs send .local/alpha-metrics-send
node local/summary-transfer.mjs status .local/alpha-metrics-send
```

B の別端末で受信結果を確認する。

```sh
node local/summary-transfer.mjs status .local/alpha-metrics-receive
```

- A の終了コードは成功0、失敗1、送信間隔待ち2。初回確認で両端の `latestAttempt.id`、`correlation`、`counts`、`lastSuccess` を照合し、同じ案件状態のローカル集計と比較する。確認後に A の単発コマンドを既存タイマーで60秒ごとに起動する想定。多重登録を避ける。
- `latestAttempt` は最新試行、`lastSuccess` は最後に成功した観測時刻。時刻は Unix ミリ秒。現在値の `counts: []` だけが正常0件。`counts: null` は未取得、失敗、処理中、または取得後150秒以上経過。最終成功と現在値を別表示する。切断は A で即座に失敗となる。B は通知が届かない間、直近の受信値を観測時刻付きで保持し、150秒で現在値を無効にする。両端の時計を同期し、観測時刻とのずれが30秒を超える配送は拒否する。
- 両端の `history.sqlite` に会社・利用先の固定情報と試行履歴を保管する。B は保存後にだけ 204 を返す。応答喪失時は両端の ID で照合し、次回は最新値を読み直す。SURF 側は `surf_report_reads` の ID で照合可能。受信拒否時は設定上の会社・利用先、時刻、結果をログに出す。接続前の失敗には相関 ID がない。履歴は自動削除しない。容量と保持期間を管理し、保管時には送受信を止め、会社別に保護する。

## 障害・切替・切戻し

|状況|対処|
|---|---|
|`WAIT` / `PENDING`|通常は取得後15秒以上、B は受信後10秒以上の間隔が必要。多重起動時は1回だけ取得する。中断後は履歴の `next` まで待ち、未完了を成功扱いしない。|
|`LIMIT`|429 は60秒以上待機。履歴を消して再実行しない。再送・直接確認も会社・利用先の利用枠を消費する。|
|`AUTH` / `DENIED` / `DISABLED`|タイマーを停止。利用先・会社、失効・有効期限、集計機能、ポートを確認する。資格情報の不一致を別の利用先で補わない。|
|`SOURCE` / `DELIVERY`|A の集計取得、B への配送に各5秒の上限。メッセージ上限は各2048バイト。A の起動、到達性、B の稼働、証明書・指紋・期限、時計、履歴の書込可否を順に確認する。取得失敗時は件数なしの通知を送る。併発時は `AUTH_DELIVERY` など末尾に配送失敗も記録する。|
|集計キー更新|新しいファイルに発行し、同じ利用先 ID の `previous` に期限の短い旧鍵の検証値を設定する。会社別 SURF の再起動後、新鍵へ切替え、受信成功を確認。旧検証値を外して再起動し、旧鍵の拒否と新鍵での成功を確認する。新旧鍵は同じ利用枠を使う。|
|証明書更新・失効|タイマーと対象の受信処理を停止。証明書と鍵、対向の指紋を更新し、受信再起動・単発送信で確認。旧指紋は残さない。漏えい時は先に通信を遮断し、対象の集計キーも失効させる。|
|停止・再開|利用先単位で A のタイマーを止め、実行中の送信終了を確認。B は SIGTERM または Ctrl+C で停止。会社全体の場合は配下の全利用先が対象。通常の業務と既存セッションを維持できる。復帰は B 起動、A 単発送信、結果確認、タイマー再開の順。|
|切戻し|停止後に追加した通信許可を撤去。履歴を保護し、当該利用先の検証値を外して会社別 SURF を再起動する。他の利用先設定は維持する。再起動中はその会社の全利用先・画面が停止し、再ログインが必要。既存ローカル集計と業務を確認する。|

検証範囲は合成データを使用した開発環境。実サイトのファイアウォール、組織 CA、監視、保管、障害復旧、運用担当者による受入は配備前に別途確認する。
