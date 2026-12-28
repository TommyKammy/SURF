# 書き出しとダウンロードの監査

書き出しやダウンロードで業務データを渡すときは、成功の記録を `operations` に1件残してから応答を返します。記録できない場合は、ファイルもダウンロード URL も返しません。記録の書き込みは `src/export-audit.ts` の `recordExport` だけに置きます。

## 対象と残す内容

`detail` に入れるキーは、次の表にあるものと、`groupId` / `assigneeId` の代替を示す `unknownGroup` / `unknownAssignee` だけです。

| 操作 | `action` | `target_id` | `detail` |
|---|---|---|---|
| 集計CSV `GET /api/v1/reports/…?format=csv` | `report.export` | `report:summary` | `format`, `rows`, `from`, `to`, `category`, `groupId`, `assigneeId` |
| 明細CSV `format=details` | `report.export` | `report:details` | `format`, `rows`, `from`, `to`, `category`, `groupId`, `assigneeId` |
| 月次CSV `GET /api/v1/reports/monthly?format=csv` | `report.monthly.export` | `monthly-report:<YYYY-MM>` | `format`, `rows`, `month`, `scope`（`organization` / `visible`） |
| 棚卸CSV `GET /api/v1/asset-review/export` | `inventory.export` | 棚卸のID | `format`, `rows` |
| 添付のURLの発行 `POST …/attachments/{id}/download` | `attachment.download.issue` | 添付のID | `targetType`（`ticket` / `request`）, `targetId` |
| 添付のダウンロード `GET …/attachments/{id}/download` | `attachment.download` | 添付のID | `targetType`, `targetId`, `issueEventId` |
| 規程の原本 `GET /api/v1/policies/{id}/original` | `policy.original.download` | 規程の版のID | `{}` |

- `rows` は見出しを除いた、実際に渡すデータ行数です。
- `from` / `to` は、監査者の期間の制限を当てた後を含め、実際に集計に使った期間です。
- `category` は固定の選択肢です。指定がない条件は `null` にします。
- `groupId` / `assigneeId` は、`support_groups` / `users` にその行がある時だけ ID を入れます。指定がない時は `null` です。行がない ID や自由な文字が指定された時は、その値を残さず `unknownGroup: true` / `unknownAssignee: true` にします。
- ファイル名、ファイルの中身、題名、メモ、トークン、URL、ハッシュは `detail` に入れません。`request_hash` の材料にもファイル名やトークンを含めません。
- 会社別でない起動では `format` は従来どおり無視され、画面と同じ JSON を返します。画面で見るだけの JSON の閲覧は記録しません。

## 記録してから渡す

- 権限、状態、ファイルの大きさ、ハッシュなど、断る理由になる確認をすべて終え、渡すものがそろった後、応答を返す直前に記録します。断った操作の成功の監査は残しません。拒否の記録は従来どおり `access_events` に残します。
- 画面の GET と添付の URL 発行には操作ID（`Idempotency-Key`）がないため、`operation_id` はサーバーで生成する UUID です。クライアントのヘッダーは使いません。取り出すたびに新しい1件になります。
- 記録は `INSERT … SELECT … WHERE EXISTS (…)` で行い、今のセッションが有効で、利用者が有効で、`authz_version` がリクエスト開始時と同じ時だけ書き込みます。条件は `src/store.ts` の `commit()` と同じ関数を使います。
- 1行も書けなかった時はデータを渡さず、セッションや権限が変わっていれば 401（`AUTH_REQUIRED`）にします。データベースのエラーは通常の 500 の扱いになります。どちらの場合もファイル本文や URL は返しません。
- 記録に失敗した場合も、応答の本文やヘッダーに書き出しのデータを含めません。

## `issueEventId` のつながり

添付の URL を発行した時は、`attachment.download.issue` の `event_id` を署名付きトークンの `issueEventId` に入れます。トークンは項目を含めて署名するため、値を変えると署名が無効になります。項目がない、または UUID の形式でないトークンは `DOWNLOAD_TOKEN_INVALID`（403）で断ります。

ダウンロードの時は、トークンの `issueEventId` を `attachment.download` の `detail.issueEventId` に残します。同じ URL で2回取り出せば `attachment.download` が2件残り、2件は同じ `issueEventId` を持ちます。URL の発行とダウンロードの対応を監査からたどれます。

## 対象外

- **画面での閲覧（JSON）**: 画面や照会 API で内容を表示するだけの操作は、書き出す操作ではないため記録しません。
- **`local/` の控え・復元のコマンド**: 運用者が手元で動かすバックアップ、権限の控え、暗号化した控えの作成・復元は、HTTP の応答でデータを渡す操作ではないため、この仕組みの対象外です。各コマンドの記録は控えや結果ファイルに残ります。
- **外部連携への返却**: 外部クライアント向け API の応答は、連携の認証・閲覧・返却の専用の記録（`access_events`、`surf_external_targets`、`surf_report_reads` など）で扱います。書き出し・ダウンロードの監査とは別の記録です。

## 新しい書き出しを足す時

1. 操作の `action`、`target_id`、`detail` のキーをこの文書の表に足します。自由記述のキーは入れません。
2. 断る理由になる確認と、ファイルや URL を組み立てる処理をすべて終えてから、応答を返す直前に `recordExport` を呼びます。記録が失敗したらデータを返しません。
3. ファイルを返す場所では `Content-Disposition` を付ける場所の一覧（`test/export-audit.test.mjs`）を更新し、その場所と `recordExport` を呼ぶ操作を対応させます。
4. 監査の画面に日本語と英語の名前を足し、種類で絞る対象にする場合は `src/reports.ts` の固定の一覧と画面の選択に足します。
5. 成功時の記録、記録できない時にデータを渡さないこと、拒否時に成功の記録が増えないことを試験に足します。監査の自由記述の静的試験（`test/audit-free-text.test.mjs`）のキーの一覧も更新します。

## 監査の記録が示す範囲

書き出しとダウンロードの監査は、権限と状態を確認して「渡す準備ができた」ことを記録するものです。応答を返した後に、受け取り側がファイルを保存し終えたか、途中で失敗したかまでは分かりません。
