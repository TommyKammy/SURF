export const fixture = {
  kind: 'incident', category: 'software', title: 'TypeScript のビルドで TS2307 が発生します',
  description: 'サンプルのリポジトリを初めて取得し、npm run build を実行しました。src/index.ts で TS2307: Cannot find module typescript と出ます。依存関係はまだインストールしていません。開発環境のセットアップ手順を教えてください。',
  articles: [{ id: 'b0000000-0000-4000-8000-000000000005', version: 1, title: 'TypeScript の初回ビルドで TS2307 が出る場合',
    body: 'プロジェクトのルートで npm ci を実行します。\nその後 npm run build を再実行します。' }],
  groups: [{ id: 'app', name: 'アプリ開発チーム' }, { id: 'network', name: 'ネットワーク' }],
};
