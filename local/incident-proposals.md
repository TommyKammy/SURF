# 外部からの Incident 起票候補を確認する

[Issue #2](https://github.com/TommyKammy/SURF/issues/2) ／ [共通契約](../docs/external-api.md) ／ [受付・確認処理](../src/incident-proposals.ts) ／ [重複防止と確定試験](../test/incident-proposals.test.mjs)

対象は会社別のローカル環境。監視側で同じ事象の通知をまとめ、1事象に1つの外部参照 ID を割り当てる。SURF では担当者が候補を確認し、必要なら修正して起票、または却下する。受領時点ではチケット・割当・通知・SLA は発生しない。自動起票、代理起票、別ホストからの書込み、監視側での復旧確定は行わない。

## 使い捨て環境での開始

Node.js 24 を使用する。以下は合成の会社 alpha の例。既存の会社 DB、実際の監視設定、業務データは使わない。有効期限は実行時点より後の UTC を指定する。

```sh
npm run build
umask 077
mkdir -p .local
D="$(mktemp -d .local/proposal-trial.XXXXXXXX)"
node local/case-client.mjs alpha watch-job watch linked helpdesk proposal.create,proposal.read,incident.read 2027-01-15T00:00:00Z 30 "$D/watch.key" > "$D/clients.json"
SURF_CASE_CLIENTS="$(cat "$D/clients.json")" SURF_INTAKE=1 SURF_PROPOSAL_INTAKE=open \
  SURF_COMPANY_ID=alpha SURF_COMPANY_MODE=demo SURF_PERSIST="$D/data" SURF_PORT=8811 node local/start.mjs
```

- `demo` は合成アカウントで確認画面を試すための構成。利用者の画面に入れない `locked` でも、有効な会社設定があれば機械用の受付・照合は動作する。人の確認経路を用意する前に実運用の受付を開けない。
- `SURF_INTAKE=1` が前提。`SURF_PROPOSAL_INTAKE` は未設定または `off` で無効。`open` は新規受付可。`paused` は新規候補を503で拒否し、受領済みの再送照合、状態照会と人の引継ぎを維持する。設定変更後は会社単位で再起動する。
- 例は試験用に3権限をまとめている。通常は専用キーを新規発行し、送信だけなら `proposal.create`、候補の状態照合には `proposal.read`、許可範囲内の案件 ID と受付時刻が必要な場合だけ `incident.read` を付与する。同じ連携元の照合用クライアントには同じ `source` を設定する。`linked` で自分の連携元と対応付けた案件だけに絞る。既存集計・個票キーに権限を自動追加しない。
- [鍵の保管・切替え・失効](company.md#個票照会api-v1) は個票と共通。クライアント ID と連携元を維持する。個票と候補で同じ利用先の直近60秒の利用枠を共有し、再試行も消費する。429 は60秒以上待機する。秘密鍵は権限0600のファイルに保存し、URL・引数・ログに入れない。

## 受付から照合まで

別の端末で、上で作ったディレクトリのパスを `D` に設定する。連携元では送信前に外部参照と操作 ID、送信内容を安全に保存する。以下は初回送信の合成例。操作 ID は小文字 UUID、外部参照は英数字・ハイフン・アンダースコアの1〜128文字。本文にもパスワード、トークン、生の監視通知を入れない。任意 URL の取得や添付は行わない。

```sh
node --input-type=module - "$D" <<'NODE'
import { readFileSync } from 'node:fs';
const token = readFileSync(process.argv[2]+'/watch.key','utf8');
const url = 'http://127.0.0.1:8811/api/v1/external/incident-proposals';
const headers = {authorization:'Bearer '+token};
const body = {externalRef:'vpn-001',title:'社内VPNに接続できません',
  description:'東京本社の一部端末で接続が切断されます。',impact:2,urgency:2,intakeVersion:'1',topic:'network'};
const response = await fetch(url,{method:'POST',redirect:'error',
  headers:{...headers,'content-type':'application/json','idempotency-key':'10000000-0000-4000-8000-000000000001'},
  body:JSON.stringify(body)});
console.log(response.status,await response.json());
const lookup = await fetch(url+'?externalRef='+encodeURIComponent(body.externalRef),{headers,redirect:'error'});
console.log(lookup.status,await lookup.json());
NODE
```

初回201と再送200はいずれも `schemaVersion, correlationId, id` を返す。`id` は**候補 ID**。相関 ID は試行ごとに変わる。入力のキー順・前後空白の差は正規化する。件名140字、詳細8000字まで。影響度・緊急度は通常1〜3、会社の4段階設定があれば1〜4。受付設定の版と分類に従い、区分は pc / mobile / network / app / mail / teams。app は `application` 必須。任意分類は `classification, subcategory, item` を現行の分類ツリーに合わせる。受付先は SURF が算出し、許可グループ、活動状態を照合する。外部からの担当者、依頼者、確認済みフラグ、解決状態、AI 指定等は拒否する。

|状況|操作|
|---|---|
|応答が途切れた|同じ操作 ID と同じ初回入力で再送する。別の操作 ID でも同じ連携元・外部参照・初回内容なら同一候補を返す。再送のたびに新しい外部参照を採番しない。|
|候補 ID が不明|照合権限のあるキーで `GET /api/v1/external/incident-proposals?externalRef=vpn-001`。返却は `items` 0〜1件。0件は権限外も含むため、確認前に再起票しない。|
|候補 ID が判明|末尾に `/{id}` を付けて GET。対象外と不存在は404。状態は pending（確認待ち）、created（起票済み）、rejected（却下）、expired（期限切れ）。候補の件名・本文は返さない。|
|起票済み|現在の案件閲覧権限も満たすときだけ `incidentId, acceptedAt` を返す。未割当中、移管先が対象外、統合済み等では非表示。担当者は画面の処理履歴で照合する。案件終了だけで監視事象の復旧を判定しない。|
|409|操作 ID や外部参照と初回内容の不一致。初回記録と突き合わせ、上書きしない。担当者が本文を修正しても再送時の比較対象は初回内容のまま。|
|401・403・503|キーの期限・操作権限・許可グループ・受付停止・会社の起動状態を確認。通信断や障害後に照合してから再送する。|

## 担当者の確認

1. 対象の担当グループのエージェント、または管理者として **チケット → 起票候補** を開く。一般利用者、承認専任者、監査専任者、機械キーでは処理できない。
2. 会社、連携元、受付先を確認し、必要に応じて件名・詳細・影響度・緊急度を修正し「保存して確認」を選ぶ。修正は他の確認者にも反映される。誤った受付区分を別グループへ転送する操作は提供しない。
3. 同じ窓口・カテゴリの未解決案件（直近5件）と通知先の種類を確認する。関連案件は確認の参考であり、重複の自動判定ではない。初期実装の依頼者は確定する担当者本人。「自分を依頼者として起票」または「却下」を選ぶ。
4. 受領から24時間後に未確定の候補は失効する。最終確認は5分または候補期限の早い方まで。編集、権限変更、自動化の再公開、会社再起動後は再確認する。確定時に通常の起票処理で割当、優先度、SLA、通知を適用する。
5. 確定応答を失ったら「起票候補 → 処理履歴」で外部参照を照合する。現在開ける同じ窓口のチケットだけにリンクする。移管先・統合先の ID は表示しない。

### 受付分類を改版した場合

変更前に受領した本文と操作IDはそのまま再送できる。初回内容が一致すれば同じ候補IDを返し、旧版による新規受付は行わない。担当者が「起票候補」を開くと以前の分類が表示される。「現在の分類」で新しい分類または「分類なし」を明示し、「保存して確認」を選ぶ。最新版の内容と通知先を確認してから起票または却下する。改版前の確認IDは使用できない。

### 影響度・緊急度を4段階から3段階に戻した場合

元の内容を変更せずに再送すると、担当者の修正後も同じ候補IDで200を返す。新規候補では1〜3を指定する。

- 起票する場合は「以前の値 4」と表示された未選択の欄をすべて選び直す。1〜3のままの欄は引き継がれる。受付分類も改版された場合は分類も選び直す。「保存して確認」で値を確かめてから起票する。
- 旧値を保持して却下する場合は「変更せずに却下の確認へ」を選び、保存済みの内容を確認して「却下」を押す。この操作では画面上の未保存の編集は反映されない。却下用の確認からは起票できない。

## 停止・監査・復旧

新規受付の停止時は `paused` で再起動し、照合権限と引継ぎ用の画面を維持する。会社再起動時は再ログインが必要。再開は同じ DB と連携元で `open` に戻し、既存候補の照合後に新規送信を許可する。全経路の停止は `off`。鍵漏えい時は対象の検証値を外す。対応付けや操作履歴を消去して再開しない。

監査退避の `proposalAccess` と `proposalReviews` で受領結果、相関 ID、確認者、入力の版・ハッシュ、確認時刻、期限を追跡する。業務操作の記録は `proposal.review`、`proposal.reject`、`ticket.create`。失効・却下後も外部参照を再利用しない。候補の本文と重複防止の記録は別表で保持し、自動削除はしない。保存期間、本文の消去手順、実際の依頼者の扱いは運用受入前に決める。
