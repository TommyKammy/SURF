// Allowlists and reasons for the repository checks. Paths are from the repository root.
export default {
  connections: {
    // Files allowed to use a non-Cloudflare database driver. package.json may not list these drivers.
    // A path ending in "/" covers every file under that folder.
    driverUses: [
      {
        path: "local/first-admin.mjs",
        module: "node:sqlite",
        reason: "本番用データの最初の管理者を計画・適用する保守コマンド。保存先の SQLite ファイルを直接ロックして確認し、写しで予行してから本体を更新する",
      },
      {
        path: "local/summary-transfer.mjs",
        module: "node:sqlite",
        reason: "集計結果の送受信履歴を、業務用 D1 とは別の history.sqlite に記録する専用ツール",
      },
      {
        path: "test/",
        module: "node:sqlite",
        reason: "既存の D1 互換試験とマイグレーション試験が、作業用の SQLite ファイルを直接作って確かめるため",
      },
    ],
    // Direct dependencies of both package.json files with their classification and reason.
    dependencies: [
      { package: "package.json", name: "@draflow/rules", classification: "DBにつながらない", reason: "ドラフト編集とワークフローのルール検証に使う公開版の部品で、DB に接続しない" },
      { package: "package.json", name: "@draflow/automation", classification: "DBにつながらない", reason: "自動化の実行・試行に使う公開版の部品で、DB に接続しない" },
      { package: "package.json", name: "@cloudflare/workers-types", classification: "DBにつながらない", reason: "Workers の型定義だけで、実行時コードを含まない" },
      { package: "package.json", name: "@draflow/automation-editor", classification: "DBにつながらない", reason: "自動化の画面編集に使う画面用の部品で、DB に接続しない" },
      { package: "package.json", name: "@draflow/element", classification: "DBにつながらない", reason: "承認ワークフローの画面編集に使う画面用の部品で、DB に接続しない" },
      { package: "package.json", name: "@modelcontextprotocol/sdk", classification: "DBにつながらない", reason: "MCP のプロトコル実装で、SURF の DB には接続しない" },
      { package: "package.json", name: "@nobita-editor/core", classification: "DBにつながらない", reason: "記事のリッチ編集と Markdown 変換に使う画面用の部品で、DB に接続しない" },
      { package: "package.json", name: "@nobita-editor/element", classification: "DBにつながらない", reason: "記事のリッチ編集の画面に使う部品で、DB に接続しない" },
      { package: "package.json", name: "@timemachinekit/core", classification: "DBにつながらない", reason: "チケットの履歴表示に使う画面用の部品で、DB に接続しない" },
      { package: "package.json", name: "@timemachinekit/element", classification: "DBにつながらない", reason: "チケットの履歴表示の画面に使う部品で、DB に接続しない" },
      { package: "package.json", name: "esbuild", classification: "DBにつながらない", reason: "画面用バンドルのビルド道具で、DB に接続しない" },
      { package: "package.json", name: "miniflare", classification: "手元のD1・R2の模擬", reason: "手元の Worker と D1・R2 の模擬を動かす開発用の道具" },
      { package: "package.json", name: "oxc-parser", classification: "DBにつながらない", reason: "検査でソースの構文木を読むだけで、DB に接続しない" },
      { package: "package.json", name: "secretlint", classification: "DBにつながらない", reason: "検査で秘密を探すだけで、DB に接続しない" },
      { package: "package.json", name: "typescript", classification: "DBにつながらない", reason: "型検査の道具で、DB に接続しない" },
      { package: "local/policy-ocr/package.json", name: "@fontsource/noto-sans-jp", classification: "DBにつながらない", reason: "OCR の画面で使う書体ファイル" },
      { package: "local/policy-ocr/package.json", name: "@tesseract.js-data/eng", classification: "DBにつながらない", reason: "OCR の英語学習データ" },
      { package: "local/policy-ocr/package.json", name: "@tesseract.js-data/jpn", classification: "DBにつながらない", reason: "OCR の日本語学習データ" },
      { package: "local/policy-ocr/package.json", name: "pdfjs-dist", classification: "DBにつながらない", reason: "OCR の補助で PDF を画面に描く部品" },
      { package: "local/policy-ocr/package.json", name: "tesseract.js", classification: "DBにつながらない", reason: "OCR の補助で文字を認識する部品" },
    ],
    // Database connection URLs allowed in code or package.json. None are needed.
    urls: [],
    // Wrangler commands allowed to use the remote flag. None are needed.
    remoteCommands: [],
    // Wrangler configuration files allowed in the repository. None are needed.
    wranglerFiles: [],
    // Miniflare creations and the DB/R2 binding names they may declare.
    miniflare: {
      d1Bindings: ["DB"],
      r2Bindings: ["ATTACHMENTS"],
      creators: [
        {
          path: "local/runtime.mjs",
          reason: "アプリ起動用のローカル Miniflare を作る。D1 は DB、R2 は ATTACHMENTS だけを使う",
        },
        {
          path: "local/backup-snapshot.mjs",
          reason: "バックアップ・復元の作業コピーを検査する Miniflare を作る。D1 は DB、R2 は ATTACHMENTS だけを使う",
        },
        {
          path: "test/attachments.test.mjs",
          reason: "添付ファイルの試験で作業用の Miniflare を作る。D1 は DB、R2 は ATTACHMENTS だけを使う",
        },
        {
          path: "test/cookies.test.mjs",
          reason: "Cookie の試験で作業用の Miniflare を作る。D1 は DB、R2 は ATTACHMENTS だけを使う",
        },
        {
          path: "test/environment.test.mjs",
          reason: "起動環境の試験で作業用の Miniflare を作る。D1 は DB、R2 は ATTACHMENTS だけを使う",
        },
        {
          path: "test/external-contract.test.mjs",
          reason: "外部 API の試験で作業用の Miniflare を作る。D1・R2 のバインディングは宣言しない",
        },
        {
          path: "test/restore-access.test.mjs",
          reason: "復元後の権限の試験で作業用の Miniflare を作る。D1 は DB、R2 は ATTACHMENTS だけを使う",
        },
        {
          path: "test/sla-cursor-isolation.test.mjs",
          reason: "SLA の試験で作業用の Miniflare を作る。D1 は DB だけを使う",
        },
        {
          path: "test/sla-queue-coverage.test.mjs",
          reason: "SLA キューの試験で作業用の Miniflare を作る。D1 は DB だけを使う",
        },
        {
          path: "test/ticket-sla.test.mjs",
          reason: "チケット SLA の試験で作業用の Miniflare を作る。D1 は DB だけを使う",
        },
      ],
      // Files where Miniflare options cannot be resolved statically, with a reason. None are needed.
      optionExceptions: [],
    },
  },

  // Layers of src/. Entry files route, authenticate and build responses only.
  layers: {
    entry: [
      { path: "src/index.ts", reason: "HTTP の入口。URL の振り分け、認証、応答、共通の拒否処理だけを行う" },
      { path: "src/entrypoints.ts", reason: "入口の固定一覧と経路の照合" },
      { path: "src/entrypoint-input.ts", reason: "入口ごとのクエリ名・本文の項目名の確認" },
      { path: "src/module-routes.ts", reason: "モジュールの経路を担当処理へ振り分ける" },
      { path: "src/service-operations-routes.ts", reason: "業務操作の経路を担当処理へ振り分ける" },
      { path: "src/integrations/router.ts", reason: "連携の経路を担当処理へ振り分ける" },
      { path: "src/http.ts", reason: "HTTP の入出力とエラー応答の共通部品" },
      { path: "src/cookies.ts", reason: "Cookie ヘッダーの作成と開発時の Secure 属性の調整だけを行う" },
      { path: "src/monitoring.ts", reason: "稼働確認と監視状態の照会応答だけを返す" },
      { path: "src/identity.ts", reason: "Env と Actor の型定義だけを持つ" },
      { path: "src/input-limits.ts", reason: "入口ごとの本文サイズ上限の定数だけを持つ" },
      { path: "src/environment.ts", reason: "起動環境の設定を読んで拒否理由を返すだけを持つ" },
      { path: "src/secrets.ts", reason: "秘密の一覧と弱さの判定、起動時の確認だけを持つ" },
    ],
    // Authentication or scheduled components allowed to write only the listed tables.
    limited: [
      {
        path: "src/local-session.ts",
        reason: "開発用ログインの認証部品。local_sessions だけを書き、users は読むだけ",
        writeTables: ["local_sessions"],
        readTables: ["users"],
      },
      {
        path: "src/scheduled.ts",
        reason: "定時の処理の入口。完了記録は surf_scheduled_runs だけに書く",
        writeTables: ["surf_scheduled_runs"],
      },
    ],
    // Table-limited files where a prepare() SQL argument cannot be resolved statically, with a reason.
    limitedPrepareExceptions: [],
    // Business files allowed to contain update SQL or write R2 objects.
    businessWriters: [
      { path: "src/absences.ts", reason: "不在と当番の業務処理" },
      { path: "src/access-audit.ts", reason: "アクセス監査の記録" },
      { path: "src/articles.ts", reason: "ナレッジ記事の業務処理" },
      { path: "src/asset-contracts.ts", reason: "資産契約の業務処理" },
      { path: "src/asset-count.ts", reason: "資産件数の業務処理" },
      { path: "src/asset-expiry.ts", reason: "資産期限の業務処理" },
      { path: "src/asset-lifecycle.ts", reason: "資産の廃棄と消去の業務処理" },
      { path: "src/asset-review.ts", reason: "資産棚卸の業務処理" },
      { path: "src/assets.ts", reason: "資産台帳の業務処理" },
      { path: "src/assist-auto-reply.ts", reason: "自動返信の業務処理" },
      { path: "src/assist-dialog.ts", reason: "対話型一次対応の業務処理" },
      { path: "src/assist-escalation.ts", reason: "支援の引き継ぎの業務処理" },
      { path: "src/assist-external-route.ts", reason: "外部AI利用の承認の業務処理" },
      { path: "src/assist-followup.ts", reason: "支援結果の確認の業務処理" },
      { path: "src/assist-knowledge.ts", reason: "支援のナレッジ下書きの業務処理" },
      { path: "src/assist-monitor.ts", reason: "運用品質監視の業務処理" },
      { path: "src/assist-policy-question.ts", reason: "規程の確認質問の業務処理" },
      { path: "src/assist-policy.ts", reason: "規程支援の設定の業務処理" },
      { path: "src/assist-reply-effect.ts", reason: "返信効果の集計処理" },
      { path: "src/assist-retirement.ts", reason: "廃止した外部の自動処理の未完了ジョブを終了する業務処理（定時処理から呼ぶ）" },
      { path: "src/assist-reply-policy.ts", reason: "返信方針の設定の業務処理" },
      { path: "src/assist-reply-review.ts", reason: "返信確認の業務処理" },
      { path: "src/assist-scope.ts", reason: "支援範囲の変更の業務処理" },
      { path: "src/assist-shadow.ts", reason: "観測のみモードの業務処理" },
      { path: "src/assist-usage.ts", reason: "支援利用枠の記録" },
      { path: "src/assist.ts", reason: "支援の実行と結果の記録" },
      { path: "src/attachments.ts", reason: "添付ファイルの保存とメタデータの更新" },
      { path: "src/audit-notes.ts", reason: "監査の注記の更新" },
      { path: "src/automation.ts", reason: "ノーコード自動化の業務処理" },
      { path: "src/case-viewers.ts", reason: "本人確認の対象者の記録" },
      { path: "src/catalog-publication.ts", reason: "カタログの公開と版の管理" },
      { path: "src/catalog-revision-carry.ts", reason: "カタログ改訂の引き継ぎ" },
      { path: "src/catalog.ts", reason: "サービスカタログの申請処理" },
      { path: "src/changes.ts", reason: "変更管理の業務処理" },
      { path: "src/channel-demo.ts", reason: "模擬チャネルの業務処理" },
      { path: "src/cmdb.ts", reason: "構成管理の業務処理" },
      { path: "src/company.ts", reason: "会社別の入口制御、外部集計の受付、会社データの初期化" },
      { path: "src/contractor-work.ts", reason: "委託者の作業の業務処理" },
      { path: "src/delivery.ts", reason: "配送と作業ジョブの業務処理" },
      { path: "src/desk-articles.ts", reason: "デスクの記事の業務処理" },
      { path: "src/desk-labels.ts", reason: "デスクのラベルの業務処理" },
      { path: "src/desk-tickets.ts", reason: "デスクのチケットの業務処理" },
      { path: "src/device-work.ts", reason: "端末作業の業務処理" },
      { path: "src/directory.ts", reason: "利用者・グループ・部署の業務処理" },
      { path: "src/draflow-runner.ts", reason: "Draflow の実行記録の更新" },
      { path: "src/draflow.ts", reason: "Draflow の定義と公開の業務処理" },
      { path: "src/draft-submission.ts", reason: "下書きの提出処理" },
      { path: "src/entra-sync.ts", reason: "ディレクトリ同期の業務処理" },
      { path: "src/equipment-loans.ts", reason: "機器貸出の業務処理" },
      { path: "src/export-audit.ts", reason: "書き出し監査の記録" },
      { path: "src/external-stops.ts", reason: "外部への返却・送信の停止状態の判定と追記" },
      { path: "src/external-cases.ts", reason: "外部クライアント向けの案件処理" },
      { path: "src/external-intake.ts", reason: "外部受付の実行条件の確認" },
      { path: "src/fulfillment.ts", reason: "入退社タスクの業務処理" },
      { path: "src/governance.ts", reason: "ガバナンスと監査の業務処理" },
      { path: "src/inbox.ts", reason: "受信箱の照会処理" },
      { path: "src/incident-closure.ts", reason: "インシデントクローズの業務処理" },
      { path: "src/incident-guidance.ts", reason: "インシデント案内の業務処理" },
      { path: "src/incident-proposals.ts", reason: "インシデント提案の業務処理" },
      { path: "src/incident-reminders.ts", reason: "インシデントリマインドの業務処理" },
      { path: "src/incident-workflow.ts", reason: "インシデントワークフローの業務処理" },
      { path: "src/integrations/ai.ts", reason: "連携AIの業務処理" },
      { path: "src/integrations/chat.ts", reason: "チャット連携の業務処理" },
      { path: "src/integrations/dashboard.ts", reason: "連携状態の更新" },
      { path: "src/integrations/email.ts", reason: "メール連携の受信処理" },
      { path: "src/integrations/idp.ts", reason: "模擬IdPのセッションとアサーションの記録" },
      { path: "src/integrations/messaging.ts", reason: "連携メッセージの業務処理" },
      { path: "src/integrations/scim.ts", reason: "連携SCIMの業務処理" },
      { path: "src/integrations/shared.ts", reason: "連携の共通記録処理" },
      { path: "src/integrations/tests.ts", reason: "連携の契約試験の記録" },
      { path: "src/integrations/workforce.ts", reason: "連携ジョブの業務処理" },
      { path: "src/licenses.ts", reason: "ライセンス台帳の業務処理" },
      { path: "src/manager-routing.ts", reason: "上長ルーティングの業務処理" },
      { path: "src/oidc.ts", reason: "OIDC の認証処理と認証セッションの記録" },
      { path: "src/outages.ts", reason: "障害告知の業務処理" },
      { path: "src/personal-drafts.ts", reason: "個人下書きの業務処理" },
      { path: "src/policies.ts", reason: "規程の登録と版の処理" },
      { path: "src/policy-auto-reply.ts", reason: "規程自動返信の業務処理" },
      { path: "src/policy-clauses.ts", reason: "規程条文の索引の記録" },
      { path: "src/policy-corrections.ts", reason: "規程訂正の記録" },
      { path: "src/policy-impact.ts", reason: "規程改訂の影響確認" },
      { path: "src/policy-reply.ts", reason: "規程返信の記録" },
      { path: "src/policy-reviews.ts", reason: "規程レビューの業務処理" },
      { path: "src/reply-templates.ts", reason: "返信テンプレートの業務処理" },
      { path: "src/request-drafts.ts", reason: "申請下書きの業務処理" },
      { path: "src/request-read-holds.ts", reason: "申請閲覧の保留の業務処理" },
      { path: "src/retention.ts", reason: "データ保持期限の削除処理" },
      { path: "src/retention-delete.ts", reason: "データ保持期限の削除処理（接続グラフの探索、削除の一括実行、R2 の後片付け）" },
      { path: "src/schedules.ts", reason: "定期起票の業務処理" },
      { path: "src/scim.ts", reason: "SCIM の業務処理" },
      { path: "src/store.ts", reason: "業務処理の共通書き込みと再実行の記録" },
      { path: "src/surveys.ts", reason: "満足度と月報の業務処理" },
      { path: "src/ticket-reply-write.ts", reason: "チケット返信の書き込み" },
      { path: "src/ticket-sla.ts", reason: "SLA の期限と通知の業務処理" },
      { path: "src/ticket-transfer.ts", reason: "チケット移管の業務処理" },
      { path: "src/tickets.ts", reason: "チケットの業務処理" },
      { path: "src/workflow-admin.ts", reason: "承認ワークフロー管理の業務処理" },
      { path: "src/workflow-runtime.ts", reason: "承認ワークフロー実行の業務処理" },
    ],
    // Worker Env bindings each file may read.
    envBindings: [
      { path: "src/index.ts", bindings: ["DB", "ATTACHMENTS", "POLICY_EMBEDDINGS"], reason: "HTTP の入口が各処理へ Worker のバインディングを渡す" },
      { path: "src/monitoring.ts", bindings: ["DB"], reason: "稼働確認と監視状態の照会で DB を読む" },
      { path: "src/attachments.ts", bindings: ["ATTACHMENTS"], reason: "添付ファイルを R2 に保存・取得する" },
      { path: "src/asset-lifecycle.ts", bindings: ["ATTACHMENTS"], reason: "資産の消去証明の添付を R2 から読む" },
      { path: "src/assist.ts", bindings: ["POLICY_EMBEDDINGS"], reason: "規程検索の埋め込みサービスへ問い合わせる" },
      { path: "src/assist-auto-reply-trial.ts", bindings: ["POLICY_EMBEDDINGS"], reason: "自動返信の試行で埋め込みサービスの有無を確認する" },
      { path: "src/identity.ts", bindings: ["DB", "ATTACHMENTS", "POLICY_EMBEDDINGS"], reason: "Env の型定義" },
    ],
  },

  // local/**/*.mjs files that touch D1, R2 or SQLite directly.
  localTouches: [
    {
      path: "local/access-ledger-export.mjs",
      kind: "保守",
      reason: "保守: 稼働中のデータベースから権限の控えを一定間隔で自動で書き出し、成功した控えの作成時刻だけを surf_ledger_exports に記録する。古い自動の控えだけを整理する",
    },
    {
      path: "local/assist-demo.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼んで一時メモリの DB を作り、固定の合成グループ・所属・カテゴリの振り分け・記事だけを入れ、自動移管・自動返信の設定や確認は HTTP で行う",
    },
    {
      path: "local/assist-gaps-fixture.mjs",
      kind: "読むだけ",
      reason: "読むだけ: デモの app を引数で受け取り、assist-shadow-fixture の settled が app.db の ticket_assist_runs を SELECT するだけ。チケットや返信は HTTP で作る",
    },
    {
      path: "local/assist-improvement-fixture.mjs",
      kind: "読むだけ",
      reason: "読むだけ: デモの app を引数で受け取り、assist-shadow-fixture の settled が app.db の ticket_assist_runs を SELECT するだけ。チケットや返信は HTTP で作る",
    },
    {
      path: "local/assist-monitor-fixture.mjs",
      kind: "読むだけ",
      reason: "読むだけ: デモの app を引数で受け取り、settled が app.db の ticket_assist_runs を SELECT するだけ。監視の記録・返信・割り当ては HTTP で操作する",
    },
    {
      path: "local/assist-quality-run.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼び、固定の合成記事・グループだけを一時メモリの DB に入れる",
    },
    {
      path: "local/assist-shadow-fixture.mjs",
      kind: "読むだけ",
      reason: "デモの支援結果を確認する SELECT だけを行う",
    },
    {
      path: "local/backup-snapshot.mjs",
      kind: "読むだけ",
      reason: "バックアップ・復元の作業コピーを Miniflare で開き、表と添付を読んで照合するだけを行う",
    },
    {
      path: "local/backup.mjs",
      kind: "読むだけ",
      reason: "取得元の作業コピーで保留中の表を SELECT で確認するだけ。書込みはバックアップ先のファイルとマニフェストだけ",
    },
    {
      path: "local/benchmark-browser.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: mkdtemp で作った一時保存先に start({persist: dir}) で起動し、合成データだけを入れ、finally で削除する",
    },
    {
      path: "local/benchmark-worker.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: local/benchmark.mjs だけが使う D1 計装ラッパー。一時保存先の合成データに対する呼び出しを中継する",
    },
    {
      path: "local/benchmark.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: mkdtemp の一時保存先に start({persist: dir}) で起動し、fixtures.mjs の合成データだけを入れて finally で削除する",
    },
    {
      path: "local/company-drill.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: mkdtemp の一時領域に mode='demo' の会社を作り、fixtures.mjs の合成データで復元演習を行い、finally で削除する",
    },
    {
      path: "local/company-vault.mjs",
      kind: "保守",
      reason: "保守: seal と preserveAudit は manifest と暗号化控えの SHA-256 を作成・記録し、verifyAuditCopy は HMAC を検証して拒否する。recover は restoreBackup の新しい保存先だけに書き、復元先のセッションと会社の実行番号を消す。applyAuditAccess は --confirm の計画 SHA-256 が一致する時だけ復元先の権限・保留・監査記録を更新し、actor を operations に記録する",
    },
    {
      path: "local/company.mjs",
      kind: "DBの構造の変更",
      reason: "upgradeCompany は report の表・索引・VIEW・TRIGGER を追加・作成し、checkCompany は空の DB/R2 にだけ会社の表と印を作る。既存の会社や印が一致しなければ拒否する",
    },
    {
      path: "local/contractor-demo.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start({persist:false, company:{mode:'demo'}}) の一時メモリで、合成の通知設定・カタログ設定・委託者フォームを入れ、任意で合成資産と通知の受信設定を追加し、合成のセッションや管理者向けの割り当てを消して一時的な確認だけを行う",
    },
    {
      path: "local/first-admin.mjs",
      kind: "保守",
      reason: "保守: assertStorageReady が写しを作る前に実際の保存先の SQLite ファイルを排他ロックで開き、ロック中や破損なら拒否する。applyFirstAdmin は --confirm の計画 SHA-256 が一致しなければ拒否し、operations と operation_notes に実行者・承認者・理由を記録する",
    },
    {
      path: "local/fixtures.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: seedSyntheticData は固定の合成チケット ID と合成記事だけを入れ、既存件数が目標を超えていれば拒否する。呼び出し元は一時メモリまたは mkdtemp の保存先だけを使う",
    },
    {
      path: "local/policy-auto-demo.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼び、固定の合成規程とシナリオだけを一時メモリの DB で確認する",
    },
    {
      path: "local/policy-language-run.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼び、固定の開発用規程ケースだけを一時メモリの DB で評価する",
    },
    {
      path: "local/policy-ocr/assisted.mjs",
      kind: "読むだけ",
      reason: "OCR 支援の確認で規程の状態を SELECT するだけ。データは HTTP 経由の合成事例でだけ作る",
    },
    {
      path: "local/policy-ocr/review-run.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼び、固定の開発用規程ケースだけを一時メモリの DB で評価する",
    },
    {
      path: "local/policy-question.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼び、固定の規程確認ケースだけを一時メモリの DB で評価する",
    },
    {
      path: "local/policy-reply-fixture.mjs",
      kind: "読むだけ",
      reason: "読むだけ: デモの app を引数で受け取り、settled が app.db の ticket_assist_runs を SELECT するだけ。規程・記事・チケットの準備は HTTP で行う",
    },
    {
      path: "local/policy-rag-run.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: start() を persist なしで呼び、固定の規程検索ケースだけを一時メモリの DB で評価する",
    },
    {
      path: "local/policy-review-fixture.mjs",
      kind: "合成データ・デモ",
      reason: "合成データ・デモ: 一時メモリのデモ app に合成規程を公開し、期限切れの状態だけを再現する準備用の更新を行う",
    },
    {
      path: "local/restore-access.mjs",
      kind: "復元",
      reason: "復元: applyAccessApply は復元先の保留印と会社・控えを照合し、--confirm の計画 SHA-256 が一致する時だけ復元先 DB を更新する。export と plan は写しを読むだけ、prune は控えファイルだけを対象にする",
    },
    {
      path: "local/restore.mjs",
      kind: "復元",
      reason: "復元: restoreBackup は空でない復元先を拒否し、バックアップを照合した新しい保存先だけにデータ・restore_reports・保留印を書く",
    },
    {
      path: "local/runtime.mjs",
      kind: "アプリの起動",
      reason: "アプリの起動: start が Miniflare を作り、指定された保存先にマイグレーションと会社設定を適用する。persist がなければ一時メモリだけを使う",
    },
    {
      path: "local/summary-transfer.mjs",
      kind: "自分専用の記録（業務のDBではない）",
      reason: "自分専用の記録: DatabaseSync は設定ディレクトリの history.sqlite だけを開き、binding と attempts の送受信履歴だけを記録する。SURF の業務 DB ではない",
    },
  ],

  secrets: {
    // Values confirmed not to be secrets, keyed by the SHA-256 of the matched value.
    allow: [
      {
        sha256: "e914985a36f68810e1d9d70fd6a4a674b1232a98ee995dc5ca475d41180939e6",
        reason: "OIDC と Okta の設定検証に使う試験用の仮の認証付き URL",
      },
      {
        sha256: "fe30fb721f4e8b1d50f281ae338da254a0e34dba6804776c231b8666d5856055",
        reason: "監視の送り先検証に使う試験用の仮の認証付き URL（localhost の試験受け口）",
      },
      {
        sha256: "c0aee489debc7dd095274521db49aca20acd35b1d63097cb13eea4c8899eec1c",
        reason: "Okta 連携の試験で使う仮の API トークン",
      },
      {
        sha256: "64037f593e2c398a5906c5abf58906ffb686d733c3f10001cc622a76cddd67b1",
        reason: "環境設定のエラー出力試験で使う仮の秘密値（SECRET で始まる目印）",
      },
      {
        sha256: "049188edc4d04d25b015236d0147af265e33cbeb92af55d819463241ed0be6c7",
        reason: "開始スクリプトのエラー出力試験で使う仮の秘密値（SECRET で始まる目印）",
      },
      {
        sha256: "663ba070f97f15c12af3a7ffd0afa7d33d31a36c5819c8616340f9bc53f47d4b",
        reason: "SCIM 認証失敗の試験で使う仮のトークン",
      },
    ],
    // Local-only database URLs that may appear during local checks.
    localUrls: [],
    // Key prefixes issued and verified by src/ and local/.
    keyPrefixes: [
      { prefix: "surf_job_v1_", reason: "定時の処理の鍵" },
      { prefix: "surf_mon_v1_", reason: "監視の鍵" },
      { prefix: "surf_ext_v1_", reason: "外部クライアントの鍵" },
      { prefix: "surf_view_v1_", reason: "本人確認の対象者の鍵" },
    ],
  },

  dependencies: {
    lockfiles: ["package-lock.json", "local/policy-ocr/package-lock.json"],
    // 自分の公開版ではない npm の範囲。依存・overrides・lockfile のどこに現れても失敗にする。
    forbiddenScopes: [
      { scope: "@timelinekit", reason: "旧 TimelineKit の同梱名で、SURF の公開版ではない。いまは @timemachinekit を使う" },
      { scope: "@nobita", reason: "旧 Nobita の同梱名で、SURF の公開版ではない。いまは @nobita-editor を使う" },
      { scope: "@accesskit", reason: "SURF の公開版ではない範囲。画面の部品はこの範囲から入れない" },
    ],
    // 古い名前を禁止する規則を書く場所だけ、名前を載せる理由を添えて例外にする。
    oldNameExceptions: [
      { path: "checks/", reason: "古い名前が残っていないか調べる規則と、その見本を書く検査の場所" },
      { path: "docs/checks.md", reason: "古い名前を残さない検査の決まりを説明する文書" },
    ],
  },
};
