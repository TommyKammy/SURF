# リポジトリの検査

`npm run check` は、依存の固定、DB の接続先と層、秘密の混入、検査そのものの見本をまとめて確かめます。CI の `build-and-verify` でも、ビルドの後に実行します。

## 動かし方

```sh
npm run check
```

個別に確かめる時は、リポジトリの一番上で次を実行します。

```sh
node checks/deps.mjs
node checks/static.mjs
node checks/secrets.mjs
node checks/samples.mjs [static|deps|secrets] [見本の名前]
```

- `checks/deps.mjs`: 2つの `package-lock.json` が Git に追跡され、`package.json` の依存指定と食い違わないことを、通信せずに確かめます。CI のワークフローが `npm install` を使わず `npm ci` だけを使うことも確かめます。
- `checks/static.mjs`: DB につなぐ部品と接続先、クラウドの資源につなぐ指定、wrangler の設定ファイルの不在、Miniflare を作る場所とバインディング名、`src/` の層、`public/` からサーバー・ローカルコードへの読み込み、`local/**/*.mjs` の DB・R2 の扱いを確かめます。
- `checks/secrets.mjs`: Git の全履歴（ブランチ、タグ、取得したブランチ。公開しない手元の道具の参照は除く）、今の追跡ファイルと未追跡ファイル、`public/`、`dist/index.js`（あれば）を secretlint と名前・値の見分けで調べます。履歴が途中からしかない時、調べるファイルが0件の時、secretlint が動かない時は失敗します。
- `checks/samples.mjs`: リポジトリの一時的な写しに違反を1つずつ入れ、対応する検査が決めた種類の失敗で止まることを確かめます。違反のない写しが成功することも確かめます。一時フォルダは終了時と割り込み時に消します。

## 失敗した時の直し方

まずコードを直します。許可の一覧に足すのは、その値や書き方が安全だと理由を説明できる時だけです。

- DB の部品・接続先・リモート接続の指定: 使わない部品と接続先を消します。どうしても必要な手元の道具は、`checks/config.mjs` の `connections.driverUses` にファイルと部品を分けて書き、理由を添えます。`node:sqlite` は今の2ファイル（`local/first-admin.mjs`、`local/summary-transfer.mjs`）だけです。
- Miniflare: 作る場所を `connections.miniflare.creators` に理由付きで足し、D1 は `DB`、R2 は `ATTACHMENTS` だけを使います。
- 層の違反: 入口の層に更新のSQL・`.batch()`・`.run()`・R2 の `put`/`delete` を書かず、認証または業務処理の層へ移します。定時の記録は `src/scheduled.ts` が `surf_scheduled_runs` だけに書き、開発用ログインのセッションは `src/local-session.ts` が `local_sessions` だけに書きます。
- 環境バインディング: `src/` で `DB`・`ATTACHMENTS`・`POLICY_EMBEDDINGS` に触れるファイルを `layers.envBindings` に理由付きで足します。`env[key]` のような実行時の名前、`eval`、`new Function`、実行時に決まる `import()` は書きません。
- 新しい業務ファイル: 更新のSQLや R2 の書き込みを持つファイルを `layers.businessWriters` に理由付きで足します。入口・認証・定時・業務のどれかに必ず分けます。
- 手元のコマンド: `local/**/*.mjs` で DB や R2 に触れるファイルを `localTouches` に、種類と理由を添えて足します。種類は「保守」「復元」「DBの構造の変更」「合成データ・デモ」「読むだけ」「アプリの起動」「自分専用の記録（業務のDBではない）」です。「保守」と「合成データ・デモ」は、どの関数が記録・拒否するかを理由に書きます。「読むだけ」は更新のSQLを持てません。
- 秘密: 見つかった値は表示せず、場所と `sha256` だけを出します。まず秘密を消し、Git の履歴に入った値は履歴の書き換えを別に判断します。秘密ではないと確かめた試験用の仮の値だけを、値ではなく `sha256` と理由で `secrets.allow` に書きます。ファイル全体や行全体を許す書き方はしません。
- 設定の失敗: `checks/config.mjs` にあるのに存在しないパス、理由のない許可、調べたファイルが0件の時は「設定」の失敗です。一覧と実物を合わせます。

## 層の決まり

| 層 | ファイルの決め方 | 書けるもの |
|---|---|---|
| 入口 | URL の振り分け、認証、応答、共通の HTTP 部品（`layers.entry`） | DB・R2 を更新しない。読み取りと応答だけ |
| 認証・定時 | `src/local-session.ts` と `src/scheduled.ts`（`layers.limited`） | `src/local-session.ts` は `local_sessions` だけを書き、`users` は読むだけ。`src/scheduled.ts` は `surf_scheduled_runs` だけを書く |
| 業務処理 | 残りの `src/` で、更新を持つファイルを `layers.businessWriters` に列挙 | 更新のSQL、R2 の操作、業務の記録 |

- 層の一覧にない `src/` のファイルが更新のSQLや R2 の書き込みを持つと失敗します。逆に、更新を持たないファイルが `layers.businessWriters` に残っていても失敗します。
- SQL は文字列、テンプレート文字列、`+` の連結を先頭の語（INSERT/UPDATE/DELETE/REPLACE と、WITH から続く更新）で見ます。HTTP メソッドの `DELETE` などの文字は数えません。
- `public/` は `src/` と `local/` を読み込みません。
- `env.DB` などのバインディングに触れるファイルは `layers.envBindings` に限定します。

## 秘密の扱い

- `secrets.allow` は見つかった値ごとに `sha256` と理由を持ちます。同じ行に別の秘密があれば別の値として調べます。
- 画面に配る `public/` と `dist/index.js` も調べます。
- 見つかった値をエラーに書きません。場所と `sha256` だけを書きます。
- `.claude/` は手元のエージェント設定で秘密を含みうるため、`.gitignore` で Git の対象から外します。

## 依存の確認

- `package-lock.json` と `local/policy-ocr/package-lock.json` が Git に追跡され、それぞれの `package.json` の `dependencies`・`devDependencies`・`optionalDependencies`・`peerDependencies` とルートの指定が一致することを確かめます。直接の依存の版と `file:` の参照先も lockfile の項目と照合します。
- この確認は通信せずに終わるため、CI でも同じ結果になります。
- CI のワークフローに `npm install` があれば失敗します。依存の導入は `npm ci` だけを使います。
- 脆弱性とライセンスの検査はこのコマンドに含めません。

## 調べられないこと

- 実行時に組み立てる SQL の全文や、外部サービスの内部の記録までは見ません。SQL の更新先の表が静的に決まらない時は、表を限った層では失敗にします。
- Miniflare の設定を変数で組み立てている場合、バインディング名が静的に決まらなければ失敗にします。
- secretlint と名前・値の見分けが見つけない形の秘密（短い値、暗号化された値、外部にだけある値）は見つけられません。Git の履歴にないファイルや、`.gitignore` で除外された手元のファイルも対象外です。
- 依存の lockfile の全推移的なパッケージの整合性や、レジストリからの取得可否までは確かめません。`npm ci` の実行は CI と手元の導入時に任せます。
