# リポジトリの検査

`npm run check` は、依存の固定、DB の接続先と層、秘密の混入、検査そのものの見本をまとめて確かめます。`checks/run.mjs` が `deps`・`static`・`secrets`・`samples` を動かし、出力はこの順にまとめて出し、途中で失敗しても残りを最後まで動かしてから最後に失敗します。独立した検査は並べて動かします。CI の `build-and-verify` でも、ビルドの後に実行します。

これは確実な証明ではなく、普通に書くコードの間違いを早く止めるための検査です。見つけたときの出力は `規則ID ファイル:行: 内容` の形で、見つけたコードの URL・SQL・呼び出しの断片や、秘密の値は書きません。秘密は場所と `sha256` だけを書きます。

## 動かし方

```sh
npm run check
```

個別に確かめる時は、リポジトリの一番上で次を実行します。

```sh
node checks/run.mjs
node checks/deps.mjs
node checks/static.mjs
node checks/secrets.mjs
node checks/samples.mjs [static|deps|secrets] [見本の名前]
```

- `checks/deps.mjs`: 2つの `package-lock.json` が Git に追跡され、`package.json` の依存指定と lockfile のルートの指定が食い違わないことを、通信せずに確かめます。直接の依存は、固定した版（`1.2.3` の形）か `file:` だけを認め、範囲指定（`^`・`~`・`*` など）は失敗にします。lockfile に解決された版や `file:` の参照先が `package.json` と違う時も失敗にします。`checks/config.mjs` の `dependencies.forbiddenScopes` にある範囲（`@timelinekit`・`@nobita`・`@accesskit`）は、すべての `package.json` の全区分と `overrides`、lockfile のルートと `packages` の全項目（依存の依存、`npm:` の別名、`resolved` の URL、項目の `name` を含む）にあれば `C-11a.forbidden-scope` で失敗にします。Git で追跡しているファイル（バイナリは除く）に改名前の名前（`@timelinekit/`・`@nobita/`・大文字小文字を区別しない `timelinekit`）が残っていれば `C-11a.old-name` で失敗にします。`@nobita-editor/` と `Nobita` は正しい名前です。この規則を書く `checks/` と `docs/checks.md` だけを、`dependencies.oldNameExceptions` に理由付きで例外にします。CI のワークフローは、まず YAML として `run:` の値を文字列に取り出してから調べます。対象は `jobs.*.steps[*].run` だけで、ワークフロー全体やジョブの `defaults.run` は実行コマンドとして扱いません。引用符つきの1行、`|`・`>`・`|-` などのブロック（開始行や中のコメントを含む）に対応し、`npm i`・`npm install`・`npm add`・`npm --prefix … install` を見つけます。ステップの名前やコメント行では失敗しません。解釈できない `run:` の形は失敗にします。
- `checks/static.mjs`: DB につなぐ部品と接続先、クラウドの資源につなぐ指定、wrangler の設定ファイルの不在、Miniflare を作る場所とバインディング名、`src/` の層、`public/` からサーバー・ローカルコードへの読み込み、`local/**/*.mjs` の DB・R2 の扱いを確かめます。DB の部品・接続先・クラウドの指定は `src/`・`local/`・`public/`・`checks/` と `test/`・ルート直下のスクリプト・`package.json`、Miniflare を作る場所と取得は `src/`・`local/`・`public/`・`checks/`・`test/`・ルート直下のスクリプトが対象です。Miniflare を作るファイルは `connections.miniflare.creators` に理由付きで載せ、現在は `local/` の2ファイルと作業用に作る試験のファイルを認めています。
- `checks/secrets.mjs`: Git の履歴（コミットと注釈付きタグのメッセージと、元の内容のままの blob。ブランチ・タグ・取得したブランチが対象で、公開しない手元の道具の参照は除く）、今の追跡ファイルと未追跡ファイル、`public/`、`dist/index.js`（あれば）を secretlint と名前・値の見分けで調べます。履歴が途中からしかない時、履歴のオブジェクトを読めない・一部しか読めない時、調べるファイルが0件の時、secretlint が動かない時は失敗します。secretlint の結果は渡した全ファイルを含み、形が正しいことを確かめます。JSON の一覧として読めない時、対象ファイルが足りない時、知らないファイルや重複したファイルがある時、診断なしで終了コード1を返した時は、それぞれ別の規則IDで失敗にします。
- `checks/samples.mjs`: リポジトリの一時的な写しに違反を1つずつ入れ、対応する検査が決めた**規則IDと対象のパス**の失敗で止まることを確かめます。違反のない写しが成功することも確かめます。構文エラーや設定エラーで止まった場合は、期待した違反の見本として数えません。secretlint の見本は、名前と値の見分けに当たらない形の値を使い、secretlint の規則IDも確かめます。どの見本でも、検査の出力に目印の値が出ないことを確かめます。一時フォルダは終了時と割り込み時に消します。

## 失敗した時の直し方

まずコードを直します。許可の一覧に足すのは、その値や書き方が安全だと理由を説明できる時だけです。

- DB の部品・接続先・リモート接続の指定: 使わない部品と接続先を消します。どうしても必要な手元の道具は、`checks/config.mjs` の `connections.driverUses` にファイル（フォルダ全体なら末尾を `/`）と部品を分けて書き、理由を添えます。いまは `local/first-admin.mjs`・`local/summary-transfer.mjs` と、試験用の `test/` で `node:sqlite` を使うことを認めています。
- 直接の依存: `package.json` と `local/policy-ocr/package.json` の直接の依存を、`connections.dependencies` に「DBにつながらない」などの分類と理由付きで1件ずつ書きます。分類のない直接の依存は失敗します。DB につながる部品そのものは直接の依存に置きません。
- Miniflare: 作る場所を `connections.miniflare.creators` に理由付きで足し、D1 は `DB`、R2 は `ATTACHMENTS` だけを使います。設定は同じファイルの定数・`convertV4MiniflareOptions`・オブジェクトの展開をたどって静的に決めます。定数は呼び出し位置から参照する宣言だけをスコープごとにたどり、引数・`let`・再代入される変数は決まるものとして扱いません。条件式は両側、`??` と `||` は値になりうる両側が決まらなければ失敗にします。`&&` は左の条件と右で展開される設定を区別し、右が決まらなければ失敗にします。オブジェクトの展開で後から同じ項目を書いた場合は、その項目を上書きします。決められない時は `connections.miniflare.optionExceptions` にファイルと理由を書きます。`getD1Database`・`getR2Bucket` などの取得はファイル全体で調べ、同じ規則で取得するバインディング名をたどり、引数が定数として決まらない時や許可しないバインディング名の時は失敗します。
- 層の違反: 入口の層に更新のSQL・DDL・`.batch()`・`.run()`・`.exec()`・R2 の `put`/`delete` を書かず、認証または業務処理の層へ移します。入口と表を限った層では、`env` から分割代入した別名（`const { DB: db } = env` など）の先の操作も見ます。表を限った層では、DB の `prepare()` の引数がその場の文字列か同じファイルの定数として決まらなければ失敗し、引数で受け取った R2（名前か、`R2Bucket` の型の注釈で見分けます）などの更新も失敗にします。決まった完成の SQL には、文字列の候補と同じ検査で更新・DDL・書ける表・読める表の検査を掛けます。決められない既存の箇所がある時だけ、`layers.limitedPrepareExceptions` にファイルと理由を書きます。定時の記録は `src/scheduled.ts` が `surf_scheduled_runs` だけに書き、開発用ログインのセッションは `src/local-session.ts` が `local_sessions` だけに書きます。
- 環境バインディング: `src/` で `DB`・`ATTACHMENTS`・`POLICY_EMBEDDINGS` に触れるファイルを `layers.envBindings` に理由付きで足します。`env[key]` のような実行時の名前、`eval`、`new Function`、実行時に決まる `import()` は書きません。
- 新しい業務ファイル: 更新のSQLや R2 の書き込みを持つファイルを `layers.businessWriters` に理由付きで足します。入口・認証・定時・業務のどれかに必ず分けます。
- 手元のコマンド: `local/**/*.mjs` で DB や R2 に触れるファイルを `localTouches` に、種類と理由を添えて足します。権限の控えの自動書き出し（`local/access-ledger-export.mjs`）は、成功した控えの作成時刻だけを `surf_ledger_exports` に記録し、自動の控えだけを整理する保守として登録しています。`start()` の戻り値の `db`、`app.db` のような参照、引数で受け取った DB・R2 に対する `.exec(`・`put`・`delete` も触れるものとして数えます。`getD1Database()`・`getR2Bucket()` の戻り値、代入、引数、分割代入から集めた別名の集合を、読み取り専用の更新検査にも使います。`new Map()`・`new Set()` から作ったと分かる変数は R2 の名前での判定から除き、同じ名前でも取得 API や環境バインディングから R2 と分かる場合は R2 として扱います。種類は「保守」「復元」「DBの構造の変更」「合成データ・デモ」「読むだけ」「アプリの起動」「自分専用の記録（業務のDBではない）」です。「保守」と「合成データ・デモ」は、どの関数が記録・拒否するかを理由に書きます。「読むだけ」は更新のSQL・DDL・`.exec()`・R2 の更新を持てません。
- 秘密: 見つかった値は表示せず、場所と `sha256` だけを出します。まず秘密を消し、Git の履歴に入った値は履歴の書き換えを別に判断します。秘密ではないと確かめた試験用の仮の値だけを、値ではなく `sha256` と理由で `secrets.allow` に書きます。ファイル全体や行全体を許す書き方はしません。
- SURF が発行する鍵: `secrets.keyPrefixes` の接頭辞と、`src/`・`local/` で発行・検証している接頭辞の一覧を照合します。接頭辞を増やす・消す時は、コードと一覧を同時に直します。接頭辞の形の値は変数名に頼らず見つけます。
- 設定の失敗: `checks/config.mjs` にあるのに存在しないパス、理由のない許可、調べたファイルが0件の時は設定の失敗です。一覧と実物を合わせます。

## 層の決まり

| 層 | ファイルの決め方 | 書けるもの |
|---|---|---|
| 入口 | URL の振り分け、認証、応答、共通の HTTP 部品（`layers.entry`） | DB・R2 を更新しない。読み取りと応答だけ |
| 認証・定時 | `src/local-session.ts` と `src/scheduled.ts`（`layers.limited`） | `src/local-session.ts` は `local_sessions` だけを書き、`users` は読むだけ。`src/scheduled.ts` は `surf_scheduled_runs` だけを書く |
| 業務処理 | 残りの `src/` で、更新を持つファイルを `layers.businessWriters` に列挙 | 更新のSQL、R2 の操作、業務の記録 |

- 層の一覧にない `src/` のファイルが更新のSQLや R2 の書き込みを持つと失敗します。逆に、更新を持たないファイルが `layers.businessWriters` に残っていても失敗します。
- SQL は文字列、テンプレート文字列、`+` の連結を、`--` と `/* */` のコメントを除いて調べます。大文字・小文字は区別しません。HTTP メソッドの `DELETE` などの文字は数えません。定数をつないで `prepare()` に渡した SQL も、入口・表を限った層・業務処理・読むだけの local で同じ共通の検査に掛けます。定数の解決はスコープと宣言をたどり、引数・`let`・再代入された変数は決まらないものとします。
- 更新は `INSERT`・`REPLACE`・`MERGE`・`DELETE`・`UPDATE`（`UPDATE users AS u SET` のような別名を含む）と、`WITH` から続く更新を見ます。DDL は `CREATE` の表・索引・VIEW・TRIGGER（一時表・仮想表を含む）、`ALTER`、`DROP` を見ます。
- 表を限った層では、更新先の表を静的に決められない時は失敗にします。許可した表以外への更新や読み取り、DDL、`.exec()`、`prepare()` の未解決の引数、R2 の更新、`env` の分割代入の別名からの操作も失敗にします。
- 正規表現の `.exec()` は、その呼び出しが参照する宣言をファイルとスコープごとにたどり、正規表現の変数と決まる時だけ許します。
- `public/` は `src/` と `local/` を読み込みません。
- `env.DB` などのバインディングに触れるファイルは `layers.envBindings` に限定します。

## 秘密の扱い

- `secrets.allow` は見つかった値ごとに `sha256` と理由を持ちます。同じ行に別の秘密があれば別の値として調べます。
- 画面に配る `public/` と `dist/index.js` も調べます。
- 見つかった値をエラーに書きません。場所と `sha256` だけを書きます。secretlint の指摘は規則IDも書きます。
- 履歴は `git rev-list --objects HEAD --branches --tags --remotes` と `git cat-file --batch` でコミット、注釈付きタグ、blob を集め、オブジェクトIDで重複を除いてから元の内容を調べます。コミットと注釈付きタグのメッセージも調べます。大きな blob も、読む量を抑えるため大きさで分けた単位ごとに読みます。
- NUL を含むバイナリの blob は名前と値の見分けでは調べず、secretlint だけで調べます。
- Git の履歴が浅い時、オブジェクトを読めない時、一部しか読めない時は失敗にします。コミットがない時だけ履歴なしとして扱います。CI では全履歴を取得してから調べます。
- secretlint の結果が JSON の一覧として読めない時、対象ファイルが足りない時、知らないファイルや重複したファイルがある時、診断なしで終了コード1を返す時は失敗にします。
- 鍵の接頭辞（`surf_job_v1_`、`surf_mon_v1_`、`surf_ext_v1_`、`surf_view_v1_`）は設定と発行・検証のコードを照合し、接頭辞の形の値は変数名がなくても見つけます。
- `.claude/` は手元のエージェント設定で秘密を含みうるため、`.gitignore` で Git の対象から外します。

## 依存の確認

- `package-lock.json` と `local/policy-ocr/package-lock.json` が Git に追跡され、それぞれの `package.json` の `dependencies`・`devDependencies`・`optionalDependencies`・`peerDependencies` とルートの指定が一致することを確かめます。直接の依存の版と `file:` の参照先も lockfile の項目と照合します。
- この確認は通信せずに終わるため、CI でも同じ結果になります。
- 入れてはいけない範囲は `checks/config.mjs` の `dependencies.forbiddenScopes` に理由付きで書きます。いまは `@timelinekit`・`@nobita`・`@accesskit` です。`package.json` の全区分と `overrides`、lockfile のルートと `packages` の全項目を調べ、依存の依存、`npm:` の別名、`resolved` の URL、項目の `name` に含まれていても `C-11a.forbidden-scope` で失敗します。
- 改名前の名前は Git で追跡しているファイル（バイナリは読まない）から探し、`@timelinekit/`・`@nobita/`・大文字小文字を区別しない `timelinekit` があれば `C-11a.old-name` で失敗します。`@nobita-editor/` と `Nobita` は正しい名前です。規則を書く `checks/` と `docs/checks.md` だけを `dependencies.oldNameExceptions` に理由付きで例外にします。
- CI のワークフローに `npm i`・`npm install`・`npm add` や `npm --prefix … install` があれば失敗します。調べるのは `jobs.*.steps[*].run` の文字列だけで、`defaults.run`、コメントやステップの名前では失敗しません。依存の導入は `npm ci` だけを使います。
- 脆弱性とライセンスの検査はこのコマンドに含めません。

## 調べられないこと

- この検査は、普通に書くコードでの間違いを止めるもので、すべての書き方を証明するものではありません。名前や値の見分け、静的な構文の確認、設定の一覧を組み合わせているため、書き方を変えれば見つからないものがあります。
- 実行時に組み立てる SQL の全文や、実行しなければ決まらない値は見ません。SQL の更新先の表が静的に決まらない時や、表を限った層の `prepare()` の引数が決まらない時は失敗にします。Miniflare の設定も、同じファイルの定数や条件式・論理式をたどっても決まらなければ失敗にします。定数の解決はスコープと宣言をたどり、引数・`let`・再代入された変数は決まらないものとします。コードを実行して確かめることはしません。
- secretlint と名前・値の見分けが見つけない形の秘密（短い値、暗号化された値、外部にだけある値）は見つけられません。バイナリの履歴の blob は secretlint だけで、名前と値の見分けはしません。Git の履歴にないファイルや、`.gitignore` で除外された手元のファイルも対象外です。5,000,000 文字を超える1行は調べられないものとして失敗にします。
- ブラウザーの描画は対象にしません。画面はサーバーの応答と `public/` の配布ファイルから作られるため、`checks/secrets.mjs` と `test/secret-exposure.test.mjs` は応答・ログ・配布ファイル・保存した表を調べますが、ブラウザーを起動して描画結果を調べることはしません。
- 依存の lockfile の全推移的なパッケージの整合性や、レジストリからの取得可否までは確かめません。`npm ci` の実行は CI と手元の導入時に任せます。直接の依存の分類は一覧と理由で確かめるもので、その部品が実行時に DB へ接続しないことまで保証しません。
