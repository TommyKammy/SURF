# SURF の個票をローカル MCP クライアントから照会する

[Issue #4](https://github.com/TommyKammy/SURF/issues/4) ／ [共通契約](../docs/external-api.md) ／ [アダプター](case-mcp.mjs) ／ [本人確認](../src/case-viewers.ts) ／ [受入試験](../test/case-mcp.test.mjs)

会社別の合成データ環境で、ログイン中の本人に許可された Incident またはサービス申請を1件ずつ照会できる。標準設定では無効。承認専任者と `locked` 環境には本人確認ファイルを発行しない。会社別 `demo` のアカウント切替は模擬ログインのため、実データを置かない。実運用の本人確認と端末管理の受入は別途必要。

## ツールと戻り値

|ツール|必須の権限|結果の読み方|
|---|---|---|
|`get_incident`|`incident.read`|`working` は対応中、`resolved` は解決、`closed` は終了。一般の担当者は所属グループ内でも現在の担当案件または本人の依頼だけを照会できる。|
|`get_service_request`|`request.read`|`routing` は承認先の確認待ち、`awaiting_approval` は承認待ち。`approved` は承認済み。履行完了を判断するには作業票を確認する。|

入力は `{"id":"小文字のUUID"}` または `{"externalRef":"event-17"}` の片方だけ。外部参照は許可された連携元で確定済みの英数字、ハイフン、アンダースコア1〜128文字。利用者、URL、会社、任意の検索式、ページ指定は受け付けない。アダプターに一覧・集計・返信・承認・更新ツールはない。

- `found` は `item` に ID、種別、状態、更新時刻、版を返す。`retrievedAt` は照会時刻、`correlationId` は照合用の相関ID。承認者、承認段階の詳細、SLA期限、回答、本文、添付、連絡先は返さない。
- `empty` は外部参照で正常に検索でき、現在の可視範囲に一致する案件がない場合だけ。`item` は `null`。未起票とは断定できない。
- `isError` が真の場合、現在の状態は判定できない。過去に取得した結果や集計から補完しない。ツールの引数と戻り値の形式は [MCP Tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) に沿って `tools/list` から確認できる。

## 1　管理者が試用環境と専用キーを作る

Node.js 24 で開発依存を含む `npm ci` を済ませる。次の例は使い捨ての `alpha`、利用者 `requester`、連携元 `watch` に対するもの。日付は未来の UTC に変更する。末尾の本人IDが必須。省略すると別用途の機械専用キーが発行され、MCPには使えない。

```sh
npm run build
umask 077
mkdir -p .local
D="$(mktemp -d "$PWD/.local/lookup.XXXXXXXX")"
echo "$D"
node local/case-client.mjs alpha pilot-01 watch group helpdesk incident.read,request.read 2027-01-15T00:00:00Z 30 "$D/client.key" requester > "$D/clients.json"
SURF_CASE_CLIENTS="$(cat "$D/clients.json")" SURF_COMPANY_ID=alpha SURF_COMPANY_MODE=demo SURF_INTAKE=1 SURF_PERSIST="$D/data" SURF_PORT=8811 node local/start.mjs
```

生成した設定の `grant.mode` は `delegated`、`viewerId` は `requester`。本設定は本人ごとに異なるクライアントIDと鍵を使用する。`group` でも本人の案件閲覧権限を毎回検証する。連携元が確定した案件だけに絞る場合は `linked` にする。未割当、混在区分、代理、移管先が権限外の案件などは[個票の対象条件](../docs/external-api.md)も適用される。

既存の会社で試す場合は管理者が既存の `SURF_CASE_CLIENTS` 配列に専用設定を追加する。機械用の鍵、集計キー、他の利用者の鍵との共用を避ける。鍵は専用ディレクトリに保持し、平文を引数、モデル、ログやチーム共有の設定に入れない。

## 2　本人が短時間の照会を許可する

1. `http://127.0.0.1:8811` のSURFで対象の利用者としてログインする。アカウントメニューを開き「MCP 単件照会」で許可するクライアントIDを確認する。
2. 「発行して保存」を押す。確認ファイルは最長15分有効。ログインと権限の期限が先に来れば、その時点で照会できなくなる。確認ファイルは秘密情報として扱う。ブラウザのCookieやパスワードをMCPに設定しない。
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

`tools/list` に上記の2件だけが出ることを確認し、閲覧できる案件IDで試す。Incidentは本人が作成し窓口が受付済みのもの、申請は本人が提出したものを使う。外部参照は[起票候補の確定](incident-proposals.md)または[本人による提出](request-drafts.md)で登録される。自動試験は `npm run build && node --test test/case-mcp.test.mjs`。専用プロセスを自動で起動し、一時的な会社DBで両経路を比較する。

## 障害対応と停止

|表示|対応|
|---|---|
|`SURF_MCP_CONFIGURATION_ERROR`|Nodeの版、起動引数、両ファイルと権限、発行時の接続先と会社・クライアントIDを確認する。|
|`AUTH_REQUIRED`|期限、ログイン、異動・権限変更、キー失効を確認する。本人がファイルを再発行して置き換え、MCPプロセスを再起動する。|
|`UNAVAILABLE` / `FORBIDDEN`|個票APIの有効化、承認・担当の変更、グループ、連携元と権限を確認する。IDの不存在と閲覧範囲外は同じ応答。|
|`INVALID_ARGUMENT` / `UNKNOWN_TOOL`|列挙済みのツールにIDか外部参照を1件だけ渡す。|
|`CHANGED`|照会途中で認可条件または対象が変化。SURFで最新状況を確認する。|
|`RATE_LIMITED`|同じ専用クライアントはHTTPとMCPで直近60秒の利用枠を共有する。60秒以上待機する。|
|`TIMEOUT` / `UNKNOWN` / `CANCELLED`|5秒の期限、通信中断、不正な応答など。自動再試行はしない。接続先を確認し必要な場合にだけ再照会する。|

標準エラーにはツール名、クライアントID、結果、件数、処理時間、相関IDだけを出す。SURF側は `surf_case_reads` に本人IDを含む照会監査を記録する。SURFの相関IDを受け取れなかった場合はアダプター側で発行し、SURFに到達したとは判断しない。

クライアントのMCP登録を停止すればアダプターだけを切り離せる。通常のSURF画面とHTTP照会は継続する。本人が「失効」を押すかログアウトすると、その確認ファイルからの照会は停止する。再発行は前のファイルを無効にする。会社の再起動時も再発行が必要。利用終了時は秘密ファイルを削除し、必要に応じ管理者が専用クライアントを無効化する。
