# Draflow Automation

[Issue 150](https://github.com/TommyKammy/Draflow/issues/150) の完了確認に使われた [a156be2338abdd69cd29d509820d1f16c32d1296](https://github.com/TommyKammy/Draflow/tree/a156be2338abdd69cd29d509820d1f16c32d1296) を固定した。[MIT ライセンス](LICENSE)。承認経路で既に利用する Rules とエディターは別の版を保持する。

## 再生成

上流のクリーンな作業用ディレクトリで実行する。

```sh
git checkout --detach a156be2338abdd69cd29d509820d1f16c32d1296
pnpm install --ignore-scripts --frozen-lockfile
pnpm exec tsc -b packages/automation-editor
```

SURF のルートで実行する。引数は上流の作業用ディレクトリ。上流の JavaScript をローカルの esbuild でバンドルし、型参照は同梱先へ向ける。ブラウザ側の静的スタイル3点のハッシュを出力する。更新時は `src/index.ts` のシェル用 CSP と照合する。

```sh
node vendor/draflow-automation/build.mjs /path/to/Draflow
shasum -a 256 vendor/draflow-automation/index.mjs public/vendor/draflow-automation.js
npm run build && node --test test/draflow.test.mjs
```

|配布物|SHA-256|
|---|---|
|Worker 用 ESM|`df3240d68e48128eedb5c3c14d527729607f9b8f3b955ce1b9e83d0d48181aa9`|
|管理画面用 ESM|`5c7b705d10993866dbb72f9b8415d3160592800b33a1549c092a5f11bf5932b5`|

管理画面側はノーコード自動化を開いた時だけ取得する。SURF 独自の編集・実行エンジンを増やさず、Draflow に試行・復元・評価・循環検出を集約した。利用を停止する場合は公開ルールを停止して待機を取り消し、画面、API、ランナーの呼び出しを外す。既存の自動化ルールと承認経路は別機能。履歴と監査記録は保持する。
