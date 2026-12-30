# Cookie の決まり

SURF が発行する Cookie は、すべて `Secure`、`HttpOnly`、`SameSite` の3つを付ける。例外は、開発環境（`SURF_ENVIRONMENT` がちょうど `development`）で `Secure` だけを外すこと。

## Cookie の一覧

| 名前 | 何に使うか | 発行する箇所 | Path | SameSite | 期限 |
|---|---|---|---|---|---|
| `surf_session` / `surf_session_<会社ID>` | 画面と業務 API のログインセッション | `src/local-session.ts` の `login` | `/` | `Strict` | 28800 秒 |
| `surf_session` / `surf_session_<会社ID>` | ローカルログアウト時の消去（`/api/v1/local/logout`） | `src/index.ts` の `handleFetch` | `/` | `Strict` | 0 秒 |
| `surf_session_<会社ID>` | OIDC ログインのセッション発行とログアウト時の消去 | `src/oidc.ts` の `sessionCookie` | `/` | `Strict` | 28800 秒（消去は 0 秒） |
| `surf_oidc_tx_<会社ID>` | OIDC 開始時のトランザクションとの結び付けと、コールバック成功・失敗時の消去 | `src/oidc.ts` の `txCookie` | `/api/v1/auth/sso` | `Lax` | 300 秒（消去は 0 秒） |
| `surf_sso_sync_<会社ID>` | 別タブへの OIDC セッション変更の合図（値は `1`）。ログアウト時は消去 | `src/oidc.ts` の `syncCookie` | `/` | `Strict` | 60 秒（消去は 0 秒） |
| `surf_sso_sync_<会社ID>` | `GET /api/v1/me` が合図を読んだ時の消去 | `src/directory.ts` の `meRead` | `/` | `Strict` | 0 秒 |
| `surf_integration_session` | 模擬 IdP の連携専用セッション（業務 API のログインには使わない） | `src/integrations/idp.ts` の `sessionResponse` | `/api/v1/integrations` | `Strict` | 28800 秒 |
| `surf_integration_session` | 模擬 IdP の取り消し時の消去 | `src/integrations/idp.ts` の `idpRevoke` | `/api/v1/integrations` | `Strict` | 0 秒 |

## 3つの指定の決まり

- Cookie の文字列は `src/cookies.ts` の `cookieHeader` だけで作る。戻り値は `名前=値; Path=…; HttpOnly; SameSite=…; Max-Age=…; Secure` の形になる。
- `HttpOnly` と `Secure` は必ず付き、外す引数はない。`SameSite` は `Strict` か `Lax` だけを使う。
- `Path` と `Max-Age` は上の表の値を使う。
- 画面のスクリプトから Cookie を読ませない。OIDC の合図も `HttpOnly` にし、`GET /api/v1/me` の応答にある `session_changed` で画面に伝える。

## 開発環境だけの違いとその理由

- `src/index.ts` の `fetch` の出口1か所で、`env.SURF_ENVIRONMENT === 'development'` の時だけ、応答の `Set-Cookie` を1件ずつ見て末尾の `; Secure` だけを外す。`getSetCookie()` を使い、複数件の順番とほかの属性はそのまま保つ。
- 開発では暗号化なしの `http://127.0.0.1` を使い、ブラウザーによっては `Secure` の Cookie を保存しないため。
- `SURF_ENVIRONMENT` が未設定・空・`development` 以外の値（大文字混じりや前後の空白を含む）では外さない。
- 要求の URL、`X-Forwarded-Proto`、`Forwarded`、`Host`、`X-Forwarded-Host` などの要求の内容では決めない。

## 設定では外せないこと

- 会社の設定や環境変数で `HttpOnly`、`SameSite`、`Secure` を外したり、`SameSite` を別の値に変えたりする設定はない。
- `Secure` が外れるのは、`SURF_ENVIRONMENT` がちょうど `development` の時だけ。それ以外では3つとも付く。この値で起動した環境は、本番のデータの保存先を開けない。

## 暗号化を受け持つ中継の後ろに置く時

TLS 終端のリレーやリバースプロキシの後ろで Worker が `http` を受け取る場合も同じで、本番の Cookie には常に `Secure` が付く。Worker は `X-Forwarded-Proto` や `Forwarded` を見て `Secure` を外さない。中継は複数の `Set-Cookie` をまとめず、そのまま渡す。

## 新しい Cookie を足す手順

1. `src/cookies.ts` の `cookieHeader` で作る。Cookie の文字列を手で組み立てない。画面に状態を伝えたい時は Cookie の値を読ませず、API の応答項目を使う。
2. この文書の表に、名前・何に使うか・発行する箇所（ファイルと関数）・`Path`・`SameSite`・期限を足す。
3. 発行する箇所の試験を `test/cookies.test.mjs` に足す。本番の設定で動く箇所は3つの指定を確かめ、開発環境だけで動く箇所は開発環境で `HttpOnly` と `SameSite` を確かめる。
4. `npm run build` と `test/cookies.test.mjs` を実行する。静的な確認が、表と `cookieHeader` を呼ぶ箇所の食い違いや手書きの Cookie を見つける。
