# 外部サービスから引き継いだ申請下書きを本人が提出する

[Issue #3](https://github.com/TommyKammy/SURF/issues/3) ／ [API 共通契約](../docs/external-api.md) ／ [契約試験](../test/request-drafts.test.mjs) ／ [役割別の画面試験](../test/phase3-approval.test.mjs)

会社別の localhost 環境で、合成の「PC貸与」1品目（`trial-laptop`）を対象にする。設定なしでは無効。Incident 候補の受付は独立している。本人が内容を確認して提出するまで、正式申請、承認依頼、作業票、通知は発生しない。

## 試用する

Node.js 24 と合成データを使う。以下の自動試験は一時的な会社 DB でカタログを公開し、終了時に片付ける。Chrome が必要な画面試験の実施有無は結果の skip を確認する。

```sh
npm run build
SURF_ENVIRONMENT=development node --test test/request-drafts.test.mjs test/catalog.test.mjs test/phase3-approval.test.mjs
```

手動で試す場合は、使い捨て環境で専用キーを発行する。有効期限は未来の UTC を指定する。秘密値はファイルから読み、URL やコマンドラインに書かない。

```sh
umask 077
mkdir -p .local
D="$(mktemp -d .local/draft-trial.XXXXXXXX)"
echo "$D"
node local/case-client.mjs alpha monitor watch linked helpdesk catalog.read,draft.create,draft.read,request.read intake 2027-01-15T00:00:00Z 30 "$D/monitor.key" > "$D/clients.json"
export SURF_REQUEST_DRAFTS='[{"client":"monitor","itemId":"trial-laptop","mode":"open","fields":["device","start","delivery"],"recipients":[{"ref":"r-001","userId":"requester","department":"総務"}]}]'
SURF_CASE_CLIENTS="$(cat "$D/clients.json")" SURF_COMPANY_ID=alpha SURF_COMPANY_MODE=demo SURF_PERSIST="$D/data" SURF_PORT=8811 SURF_ENVIRONMENT=development node local/start.mjs
```

別端末でリポジトリのルートを開き、`D` に先ほど表示されたパスを設定する。次の例のローカル管理者ログインは、合成品目の初回公開に限る。連携サービスには管理者権限を付けない。

```sh
node --input-type=module - "$D" <<'NODE'
import { readFileSync } from 'node:fs'
import { additionalForms } from './local/phase3-catalog.mjs'
const origin='http://127.0.0.1:8811'
const root=origin+'/api/v1/'
async function send(path,headers,body) {
  const response=await fetch(root+path,{
    method:body?'POST':'GET',
    headers:{...headers,...(body?{'content-type':'application/json','idempotency-key':crypto.randomUUID()}:{})},
    body:body && JSON.stringify(body)
  })
  if(!response.ok) throw Error(response.status+' '+(await response.json()).code)
  return response
}
const session=await send('local/login',{origin},{persona:'admin'})
const admin={origin,cookie:session.headers.get('set-cookie').split(';')[0]}
const form=additionalForms().find(f=>f.itemId==='trial-laptop')
const {draft}=await (await send('catalog-designer',admin,form)).json()
await send('catalog-designer/'+form.itemId+'/publish',admin,{draftVersion:draft.version,expectedRevision:0})
const machine={authorization:'Bearer '+readFileSync(process.argv[2]+'/monitor.key','utf8')}
const {itemId,revision}=await (await send('external/catalog-items/trial-laptop',machine)).json()
const receipt=await (await send('external/request-drafts',machine,{itemId,revision,
  externalRef:'pc-712',recipientRef:'r-001',answers:{device:'PC-DEMO',delivery:'手渡し'}})).json()
console.log(receipt)
console.log(await (await send('external/request-drafts/'+receipt.id,machine)).json())
NODE
```

1. 申請者 `requester` でログインし「サービスカタログ」から「引き継いだ下書き」を開く。出所、外部参照、期限、入力済みの値と不足項目を確認する。対象者名は本人に固定される。差戻し後の再提出でも登録名を使い、ほかの回答だけを修正できる。連絡先と希望日を入力し、発送を選んだ場合は受取先も入力する。
2. 「提出内容を確認」で修正前後を確認する。この時点で回答の修正はブラウザ内にあり、閉じると失われる。「本人として提出」で正式申請になる。上長未設定の場合は承認先の確認待ちになる。
3. 上長 `manager` が申請を確認して承認する。担当者 `agent` が発行された作業票を確認する。差戻し、再提出、却下、取消、履行には既存の申請・作業票画面を使う。

## 権限と再送

- [個票キー](company.md#個票照会api-v1)の会社、連携元、クライアント、許可グループ、期限、直近60秒の利用枠が適用される。クライアントの `grant.purpose` は必須（`intake` など[許可された5値](../docs/external-api.md#外部への返却の監査)）で、欠落・未知の値では起動しない。キー切替時も同じクライアントと連携元を維持する。`locked` では本人の画面操作ができない。実運用での本人確認手段は別途必要。
- `catalog.read` は `GET external/catalog-items/trial-laptop` の許可項目だけを返す。`fields` は `device`（機種）、`start`（希望日）、`delivery`（受取方法）の部分集合。非公開設問、条件式、承認者や経路は返さない。
- `draft.create` で `POST external/request-drafts` を呼ぶ。`recipientRef` はサーバー上の連携先別対応表で照合し、有効な本人と所属を検証する。任意の代理指定、許可外の設問、無効な日付や選択肢は拒否する。外部参照には個人情報や回答を含めない。
- 連携元は送信前に操作IDと外部参照、初回入力を安全に保存する。タイムアウト時は同じ `Idempotency-Key` と本文で再送する。新規201、同一入力の再送200、競合409。Incident 候補と操作ID・外部参照の一意範囲を共有する。破棄・失効した下書きの参照は再利用しない。
- `draft.read` は同一クライアントの `GET external/request-drafts/{id}` または `GET external/request-drafts?externalRef=pc-712` に限定する。`status` は `draft / discarded / expired / submitted`。後者の照合は `items` に0件か1件を返す。提出後の `requestId, requestStatus, requestVersion, requestUpdatedAt` は `request.read` と現在の案件権限がある場合に限る。さらに作業票があれば `fulfillmentStatus, fulfillmentVersion, fulfillmentUpdatedAt` を返す。承認済み `approved` でも作業票は `open` の場合がある。作業票の `resolved` は解決、`closed` は終了を示す。移管で対象外になったら申請と作業票の情報を表示しない。
- 下書きは24時間有効。確認は最長5分で、会社の再起動や回答変更で失効する。改版時は旧回答を参照用に示し、新版への再入力と確認を求める。異動や権限変更時は引継ぎを無効にし、元の所属に戻しても復活しない。

提出後に申請者が異動した場合、[申請別・連携先別の再承認](company.md#異動後の外部照会)まで、下書きの状態だけを返す。申請・作業票の情報は表示しない。下書きIDと外部参照の両方で、現在の照会範囲と対象申請への対応付けを確認する。連携先の範囲を `linked` から `group` に変更した場合も、変更後の範囲で再承認する。

## 停止、監査、復旧

`mode` を `paused` に変更して会社を再起動する。新規受領と未提出分の確認・提出を止める。既存の照合、同一内容の再送、本人の破棄、提出済み申請の通常処理は継続する。再開する場合は設定と公開版を点検して `open` に戻す。設定自体を外すと下書きの経路は無効になる。

提出・破棄時に未提出回答を削除する。期限切れの回答は失効時にアクセスできなくなり、次の会社起動時に削除する。正式申請の回答は通常の申請記録で管理する。`surf_draft_access` で機械操作と目的を、`surf_request_drafts` の外部入力項目名と `operations` の確認・提出イベントで最終提出者を追跡する。返却した下書きIDと、応答に含めた申請IDは同じバッチで `surf_external_targets`（監査退避では `externalTargets`）に記録する。[外部への返却の監査](../docs/external-api.md#外部への返却の監査)を参照。以前の記録は目的NULLで対象IDがなく、後から補えない。対応付けに失敗すると業務変更もロールバックする。復旧後は同じ操作IDで再試行し、提出済みなら元の申請IDを照合する。重複防止記録・監査・バックアップの保持期間、本人対応表の管理者、対象品目と期限は本番前の業務受入で確定する。
