# SURF の個票をローカル MCP クライアントから照会する

[Issue #4](https://github.com/TommyKammy/SURF/issues/4) ／ [Issue #6](https://github.com/TommyKammy/SURF/issues/6) ／ [共通契約](../docs/external-api.md) ／ [アダプター](case-mcp.mjs) ／ [本人確認](../src/case-viewers.ts) ／ [受入試験](../test/case-mcp.test.mjs)

会社別の合成データ環境で、ログイン中の本人に許可された Incident またはサービス申請を1件ずつ、または条件を指定して一覧で照会できる。標準設定では無効。承認専任者と `locked` 環境には本人確認ファイルを発行しない。会社別 `demo` のアカウント切替は模擬ログインのため、実データを置かない。実運用の本人確認と端末管理の受入は別途必要。

## ツールと戻り値

|ツール|必須の権限|結果の読み方|
|---|---|---|
|`get_incident`|`incident.read`|`working` は対応中、`resolved` は解決、`closed` は終了。一般の担当者は所属グループ内でも現在の担当案件または本人の依頼だけを照会できる。|
|`get_service_request`|`request.read`|`routing` は承認先の確認待ち、`awaiting_approval` は承認待ち。`approved` は承認済み。履行完了を判断するには作業票を確認する。|
|`list_incidents`|`incident.read`|本人に許可された Incident を `updatedAt` 昇順、同時刻は ID 昇順で返す。|
|`list_service_requests`|`request.read`|本人に許可されたサービス申請を `updatedAt` 昇順、同時刻は ID 昇順で返す。`approved` は承認済みを示し、履行完了の判定には使えない。|

4ツールとも読取専用（`annotations.readOnlyHint: true`）で、更新・承認・返信・削除のツールはない。入力と出力は `additionalProperties: false` で、`tools/list` から確認できる。

### 単件照会（`get_incident` / `get_service_request`）

入力は `{"id":"小文字のUUID"}` または `{"externalRef":"event-17"}` の片方だけ。外部参照は許可された連携元で確定済みの英数字、ハイフン、アンダースコア1〜128文字。利用者、URL、会社、任意の検索式、ページ指定は受け付けない。

- `found` は `item` に ID、種別、状態、更新時刻、版を返す。`retrievedAt` は照会時刻、`correlationId` は照合用の相関ID。承認者、承認段階の詳細、SLA期限、回答、本文、添付、連絡先は返さない。
- `empty` は外部参照で正常に検索でき、現在の可視範囲に一致する案件がない場合だけ。`item` は `null`。未起票とは断定できない。

### 一覧照会（`list_incidents` / `list_service_requests`）

引数は省略、`{}`、または次の任意項目だけ。未知の項目、型違い、範囲外、逆転した期間、不正なカーソルは HTTP 送信前に `INVALID_ARGUMENT` で拒否する。

|項目|形式|既定・範囲|
|---|---|---|
|`status`|種別ごとの公開状態1つ（Incident は `open` / `working` / `waiting_user` / `waiting_vendor` / `replied` / `resolved` / `closed`、申請は `routing` / `awaiting_approval` / `returned` / `approved` / `rejected` / `cancelled`）|指定なしは全状態|
|`updatedFrom`|UTC ミリ秒付き ISO 形式 `YYYY-MM-DDTHH:MM:SS.sssZ` 以上|指定なし|
|`updatedBefore`|同じ形式の未満。`updatedFrom < updatedBefore` が必要|指定なし|
|`limit`|整数|既定10、1〜50|
|`cursor`|直前の応答の `nextCursor` をそのまま指定|初回は指定しない|

```json
{"limit": 20, "status": "working", "updatedFrom": "2026-12-16T00:00:00.000Z"}
```

```json
{"cursor": "A1b2C3..."}
```

出力は `items`、`nextCursor`、`retrievedAt`、`correlationId` の4項目だけ。`items` の各要素は単件と同じ公開5項目（`id`、`kind`、`status`、`version`、`updatedAt`）だけを含み、本文、回答、承認者、SLA期限、添付、個人情報、関連IDは返さない。`structuredContent` と `content[0].text` の JSON は同じ。

- ページは `updatedAt` 昇順、同時刻は `id` 昇順。最終ページの `nextCursor` は `null`。
- 一覧は照会時点で本人に許可された案件だけを返す。担当変更、部署異動（申請の異動後保留を含む）、権限取消、本人確認の失効・再発行・ログアウト後は、取得済みのカーソルを続きに使っても対象外の情報を返さない。次ページの取得で対象が消えていれば単に件数が減るか0件になる。
- 正常に該当なしの場合は `isError` が付かず、`items: []`、`nextCursor: null` を返す。失敗時は `isError: true` で `structuredContent` がなく、状態を判定できない。過去の結果で0件を補完しない。

#### カーソルとページ送り

`nextCursor` は URL 安全な英数字・ハイフン・アンダースコア最大2048文字の暗号化された不透明値。会社、クライアントと権限、種別、全検索条件、最終位置、本人IDと確認ファイル（本人照会時）に結び付けられ、次から変えると 400（MCP では `INVALID_ARGUMENT`）になる。条件を変えるときはカーソルを外して先頭から照会する。

- 有効期限は初回発行時の「認証期限」「本人確認ファイルの期限」「5分」の早い方。続きの取得で期限は延長しない。
- 会社の再起動、権限・本人確認の失効や再発行、別会社・別クライアント・別利用者・別種別のカーソルは拒否される。失効・権限変更は `AUTH_REQUIRED`、条件・結び付けの不一致は `INVALID_ARGUMENT`。
- 一覧はスナップショットではない。ページ間の変更で既に返した案件が変わることがあるため、必要な同期側は期間を重ねて ID と版で重複を除く。

## 1　管理者が試用環境と専用キーを作る

Node.js 24 で開発依存を含む `npm ci` を済ませる。次の例は使い捨ての `alpha`、利用者 `requester`、連携元 `watch` に対するもの。日付は未来の UTC に変更する。末尾の本人IDが必須。省略すると別用途の機械専用キーが発行され、MCPには使えない。

```sh
npm run build
umask 077
mkdir -p .local
D="$(mktemp -d "$PWD/.local/lookup.XXXXXXXX")"
echo "$D"
node local/case-client.mjs alpha pilot-01 watch group helpdesk incident.read,request.read user-support 2027-01-15T00:00:00Z 30 "$D/client.key" requester > "$D/clients.json"
SURF_CASE_CLIENTS="$(cat "$D/clients.json")" SURF_COMPANY_ID=alpha SURF_COMPANY_MODE=demo SURF_INTAKE=1 SURF_PERSIST="$D/data" SURF_PORT=8811 SURF_ENVIRONMENT=development node local/start.mjs
```

生成した設定の `grant.mode` は `delegated`、`viewerId` は `requester`。`grant.purpose` も必須で、ここでは `user-support`（利用者本人への状況の案内）を指定する。許可値は `user-support`、`desk-support`（担当者の対応の支援）、`monitoring`（監視）、`reporting`（集計・報告）、`intake`（起票・申請の受付）。欠落・未知の値は起動を止め、クライアントIDと不足内容を日本語で示す（鍵・ダイジェストは出さない）。本設定は本人ごとに異なるクライアントIDと鍵を使用する。`group` でも本人の案件閲覧権限を毎回検証する。連携元が確定した案件だけに絞る場合は `linked` にする。未割当、混在区分、代理、移管先が権限外の案件などは[個票の対象条件](../docs/external-api.md)も適用される。

既存の会社で試す場合は管理者が既存の `SURF_CASE_CLIENTS` 配列に専用設定を追加する。機械用の鍵、集計キー、他の利用者の鍵との共用を避ける。鍵は専用ディレクトリに保持し、平文を引数、モデル、ログやチーム共有の設定に入れない。

## 2　本人が短時間の照会を許可する

1. `http://127.0.0.1:8811` のSURFで対象の利用者としてログインする。アカウントメニューを開き「MCP 単件照会」で許可するクライアントIDを確認する。
2. 「発行して保存」を押す。確認ファイルは最長15分有効。ログインと権限の期限が先に来れば、その時点で照会できなくなる。確認ファイルは秘密情報として扱う。ブラウザのCookieやパスワードをMCPに設定しない。一覧照会も同じ確認ファイルを使う。
3. 別端末で `D` を手順1に表示された絶対パスに設定する。次の例で保存先はダウンロードフォルダとする。再発行時はブラウザが付けるファイル名の連番に注意する。

```sh
chmod 600 "$HOME/Downloads/surf-pilot-01.json"
mv "$HOME/Downloads/surf-pilot-01.json" "$D/viewer.json"
```

ファイルは実行者本人が所有し、本人以外のアクセス権を持たない通常ファイルに限る。シンボリックリンクは拒否する。本人IDはサーバー設定で固定し、確認ファイルに含めない。照会時は専用キーと確認ファイルの両方が必須。利用者、会社、連携先ごとに専用プロセスを使い、複数人で同一プロセスや同一OSアカウントを共用しない。

## 3　MCP クライアントを設定する

[標準入出力を使うMCPクライアント](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) で次のように登録する。絶対パス、ポート、会社、クライアントIDは手元の値に合わせる。接続先は発行時と同じ `127.0.0.1` または `localhost` の HTTP オリジンに固定する。MCP側の待受ポートは不要。

```json
{
  "mcpServers": {
    "surf-pilot": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/SURF/local/case-mcp.mjs",
        "http://127.0.0.1:8811", "alpha", "pilot-01",
        "/absolute/path/to/lookup/client.key",
        "/absolute/path/to/lookup/viewer.json"
      ]
    }
  }
}
```

`tools/list` に上記の4件だけが出ることを確認し、閲覧できる案件IDで単件照会、または引数なしの `list_incidents` / `list_service_requests` で一覧照会を試す。Incidentは本人が作成し窓口が受付済みのもの、申請は本人が提出したものを使う。外部参照は[起票候補の確定](incident-proposals.md)または[本人による提出](request-drafts.md)で登録される。自動試験は `npm run build && SURF_ENVIRONMENT=development node --test test/case-mcp.test.mjs`。専用プロセスを自動で起動し、一時的な会社DBで両経路を比較する。

## 監査と調べ方

外部へ案件を返した記録は、操作者（クライアントID、本人照会では検証済みの利用者IDと画面・APIで利用者表から引く名前）、送信先（クライアントID）、目的、対象（種別とID）、相関ID、時刻を残す。件名、本文、氏名、外部参照の値、回答、鍵、ダイジェストは監査表・対象表に保存しない。目的はクライアント設定の `grant.purpose` で固定し、要求のヘッダーや検索条件から指定・上書きできない。

|MCPツール|入口|kind|operation|
|---|---|---|---|
|`get_incident`|`case`|`incident`|`get`|
|`get_service_request`|`case`|`request`|`get`|
|`list_incidents`|`case`|`incident`|`list`|
|`list_service_requests`|`case`|`request`|`list`|

4つの外部返却はいずれも会社別DBで監査行と同じバッチ（1トランザクション）で対象IDを `surf_external_targets` に記録し、監査行が入らなければ対象も入れない。個票は返した全案件ID、起票候補は候補IDと応答に `incidentId` を含める時の案件ID、申請下書きは下書きIDと応答に `requestId` を含める時の申請IDを記録する。集計は個別案件を返さないため対象IDがなく、目的 `reporting` のみを `surf_report_reads` に記録する。拒否・0件・エラーにも認証済みクライアントの目的を残し、認証失敗行は目的NULL。

管理者または有効な監査権限（許可期間 `log_from`〜`log_to` 内だけ）は `GET /api/v1/governance/external-returns?target=<UUID>`、または「監査ログ」の「外部への返却を調べる」欄で案件IDを検索できる。新しい順に最大100件と `more`、続きの位置 `next`（次の要求の `before` に渡す）、日時ISO、kind、入口（case/proposal/draft）、操作、クライアントID、目的、本人照会の利用者ID・名前、相関IDを返し、閲覧自体を `target_id` 付きで記録する。会社未設定環境はAPIが404、画面の欄は非表示。監査退避では `surf_report_reads` の `api` と各監査表に目的、`externalTargets` に対象が含まれる。

**以前の記録には対象と目的がなく、後から補えない。** 旧行の `purpose` はNULLで、過去の対象IDへ復元できない。移行は各 `SURF_CASE_CLIENTS` の `grant.purpose` を追加し、上記CLIの権限の後ろへ目的を追加してから起動する。会社DBの次回起動で `local-external-returns-v1` が適用され、既存行はそのまま残る。

## 障害対応と停止

|表示|対応|
|---|---|
|`SURF_MCP_CONFIGURATION_ERROR`|Nodeの版、起動引数、両ファイルと権限、発行時の接続先と会社・クライアントIDを確認する。|
|`AUTH_REQUIRED`|期限、ログイン、異動・権限変更、キー失効、本人確認の失効・再発行・ログアウトを確認する。本人がファイルを再発行して置き換え、MCPプロセスを再起動する。カーソルは使えないため先頭から照会する。|
|`UNAVAILABLE` / `FORBIDDEN`|個票APIの有効化、承認・担当の変更、グループ、連携元と権限を確認する。IDの不存在と閲覧範囲外は同じ応答。|
|`INVALID_ARGUMENT`|単件はIDか外部参照を1件だけ渡す。一覧は許可された項目・範囲・UTCミリ秒形式に直す。条件変更、期限切れ、別の会社・クライアント・利用者・種別、再発行後のカーソルは先頭から取り直す。|
|`CHANGED`|照会途中で認可条件または対象が変化。SURFで最新状況を確認する。|
|`RATE_LIMITED`|同じ専用クライアントはHTTPとMCPで直近60秒の利用枠を共有する。60秒以上待機する。|
|`TIMEOUT` / `UNKNOWN` / `CANCELLED`|5秒の期限、通信中断、不正な応答など。自動再試行はしない。接続先を確認し必要な場合にだけ再照会する。|

一覧の正常0件は `isError` が付かず `items: []`、`nextCursor: null` を返す。タイムアウト、利用枠超過、503、リダイレクト、過大・不正な応答は `isError: true` と上記のコードになり、0件と区別できる。

標準エラーにはツール名、クライアントID、結果、件数、処理時間、相関IDの6項目だけを出す。一覧成功時は `result` が `ok`（1件以上）または `empty`（0件）、`count` が返却件数。単件は `found` / `empty`。トークン、鍵、本文、回答、カーソル、案件ID、検索条件の生値は出さない。SURF側は `surf_case_reads` に本人IDと目的を含む照会監査（一覧は `operation='list'`）と返却対象IDを記録する。SURFの相関IDを受け取れなかった場合はアダプター側で発行し、SURFに到達したとは判断しない。

クライアントのMCP登録を停止すればアダプターだけを切り離せる。通常のSURF画面とHTTP照会は継続する。本人が「失効」を押すかログアウトすると、その確認ファイルからの照会は停止する。再発行は前のファイルとカーソルを無効にする。会社の再起動時も再発行が必要。利用終了時は秘密ファイルを削除し、必要に応じ管理者が専用クライアントを無効化する。
