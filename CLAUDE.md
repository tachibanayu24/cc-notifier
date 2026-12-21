# cc-notifier

Claude Code のセッションの終わり、確認待ち、LLM からの呼び出しを Android へ通知し、ウィジェットにセッションの状態を出す。全体は [README.md](README.md) を読む。

## 決まりごと

- 作るのは通知と、読むだけのウィジェット。スマホからの操作（承認、入力、終了）は足さない。それは Remote Control の役割
- 共有シークレット、FCM のサービスアカウントの鍵、Workers の URL、`google-services.json`、`local.properties` をコミットしない。値を端末やログに出さない
- フックは、何が起きても失敗させない（終了コード 0、標準出力なし）。ツールの実行のたびに呼ばれるので、送らないときはすぐ終わらせる
- 判断（どの出来事で何を知らせるか）は、副作用のない関数に置いてテストを書く
    - `backend/`: `npm test`、`npm run typecheck`
    - `hooks/`: `node --test "test/*.test.mjs"`
    - `android/`: `./gradlew testDebugUnitTest`
- D1 のテーブルを変えたら、`npm run migrate:remote` と `npm run deploy` の両方を流す
- 文章とコメントは日本語で書く
