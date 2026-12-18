# Draflow Automation

[Draflow v0.1.0 Developer Preview](https://github.com/TommyKammy/Draflow/releases/tag/v0.1.0) の[タグが指すコミット](https://github.com/TommyKammy/Draflow/tree/028e57c57e24d353c4fbacc8ab1ecc95be6c8997)に揃えた。[MIT ライセンス](LICENSE)。承認用 Rules と承認経路キャンバスも同じリリースを利用する。

## 再生成

SURF のルートから実行する。配布物の取得には GitHub CLI、展開には tar を使用する。

```sh
release=$(mktemp -d)
gh release download v0.1.0 -R TommyKammy/Draflow -D "$release"
(cd "$release" && shasum -a 256 -c SHA256SUMS)
cmp "$release/draflow-rules-0.1.0.tgz" vendor/draflow-rules-0.1.0.tgz
node vendor/draflow-automation/build.mjs "$release"
shasum -a 256 vendor/draflow-automation/index.mjs public/vendor/draflow-automation.js
npm run build && node --test test/draflow.test.mjs
```

ビルドスクリプトはチェックサム一覧と使用する6パッケージのハッシュを検証する。一時ディレクトリに展開した公式の配布物を esbuild でバンドルし、型参照を同梱先へ向ける。出力される静的スタイル3件のハッシュを `src/index.ts` のシェル用 CSP と照合する。

|配布物|SHA-256|
|---|---|
|Worker 用 ESM|`6f3bbaf2118105e1564d8f815fb0de2ae98df317c5933ec9fc1313689eac8048`|
|管理画面用 ESM|`c8c43337b5156043d3f1a02fa7930b11b43717a86c57987cbcd5d949693ddde9`|

管理画面側はノーコード自動化を開いた時だけ取得する。SURF 独自の編集・実行エンジンを増やさず、Draflow に試行・復元・評価・循環検出を集約した。利用を停止する場合は公開ルールを停止して待機を取り消し、画面、API、ランナーの呼び出しを外す。既存の自動化ルールと承認経路は別機能。履歴と監査記録は保持する。
