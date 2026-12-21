# android — cc-notifier の Android アプリ

Claude Code のセッションの完了と待機を通知し、アプリの画面とホーム画面のウィジェットでセッションの状態と契約ごとの利用枠を見せる。スマホからの操作（承認、回答、プロンプト送信）はしない。

## 構成

```
CcNotifierApp                 通知チャンネル（完了、確認待ち、呼び出し）を作る
MainActivity                  一覧と設定の 2 画面を切り替える。未設定なら設定から始める
ui/DashboardScreen            一覧: セッションの状態と、契約ごとの利用枠（ウィジェットと同じ行、同じ配色）
ui/SettingsScreen             設定: バックエンドの設定、登録の状態、通知の権限、テスト通知
ui/MainViewModel              画面が出ているあいだ、30 秒ごとに GET /v1/sessions、/v1/usage を取り直す（引っ張っても取り直す）
notification/
  CcNotifierMessagingService  FCM の受信
  RegistrationWorker          トークンが入れ替わったときのデバイス登録（通信を待ち、失敗したらやり直す）
  FcmEvent                    data メッセージの解釈と、通知の出し消しの決定（Android に依存しない）
  Notifier                    通知を出す、消す
widget/
  CcNotifierWidget            セッションのウィジェット（保存済みの状態を描くだけ）
  UsageWidget                 利用枠のウィジェット（同上）
  WidgetStyle                 2 つのウィジェットに共通の見た目（配色、枠、見出し）
  CcNotifierWidgetReceiver    ウィジェットの追加で定期同期を始める
  UsageWidgetReceiver         同上
  WidgetSyncWorker            置かれているウィジェットの分だけ GET /v1/sessions、/v1/usage を取り、状態に書く
  WidgetRows                  セッションの行の文言と経過時間の整形（Android に依存しない）
  UsageRows                   利用枠の行の文言、ゲージ、見込みの計算（Android に依存しない）
data/
  Config                      DataStore に URL、共有シークレット、デバイス ID を保存
  BackendClient               Ktor のクライアント（POST /v1/devices/register、GET /v1/sessions、GET /v1/usage）
  Sessions                    GET /v1/sessions の応答の型と解釈
  Usage                       GET /v1/usage の応答の型と解釈
```

### FCM の data メッセージ

| type | 動き |
| --- | --- |
| `notify` | `kind`（`done` / `wait` / `help`）の通知を、種類ごとのチャンネルに出す。同じセッションの同じ種類は上書きし、`done` は同じセッションの `wait` を消す（`help` は消さない）。タップで `url` を開く（空なら自分のアプリ） |
| `sync` | 通知は出さない。`state` が `waiting` 以外なら、そのセッションの `wait` を消す |

### 通知チャンネル

種類ごとの設定は `NotifyKind`（`notification/FcmEvent.kt`）にある。音はどれも鳴らさない。

| 種類 | チャンネル（ID） | 重要度 | バイブレーション |
| --- | --- | --- | --- |
| `done` | 完了（`notify`） | 標準 | 60ms を 1 回 |
| `wait` | 確認待ち（`wait`） | 高（画面の上に出る） | 180ms を 2 回 |
| `help` | 呼び出し（`help`） | 高（画面の上に出る） | 500ms を 3 回 |

端末は同じアプリの通知を 1 つに束ねるので、種類ごとに束（`kind:<種類>`）と見出しの通知を自分で作り、`help` や `wait` が `done` の束に埋もれないようにする。中身が無くなった束の見出しは、次の受信かアプリを開いたときに消す。

重要度とバイブレーションは、チャンネルを作ったあとはアプリから変えられない（端末の設定で本人が変える）。コードで変えるなら ID ごと変える。

どちらも受け取ったらウィジェットを同期する。ウィジェットは、ほかに追加時と 15 分ごと（WorkManager）に同期する。

## ビルド

システムに Java が無ければ、Android Studio 同梱の JDK を使う。

```sh
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
cd android
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
./gradlew testDebugUnitTest    # JVM のユニットテスト（app/src/test）
./gradlew lintDebug
```

### 必要なファイル（どちらも gitignore 済み）

- `app/google-services.json`: Firebase のコンソールで、パッケージ名 `com.tachibanayu24.ccnotifier` のアプリを登録して取得する
- `local.properties`: Android SDK の場所と、バックエンドの設定

```properties
sdk.dir=/Users/<you>/Library/Android/sdk
CC_NOTIFIER_BACKEND_URL=https://<backend のホスト>
CC_NOTIFIER_SHARED_SECRET=<backend の SHARED_SECRET と同じ値>
```

`CC_NOTIFIER_*` はビルド時に `BuildConfig` に入り、初回起動時に DataStore へコピーされる。空のままなら、アプリの画面で入力する。

## 端末に入れる

USB デバッグを有効にした端末をつなぎ、次のどちらかで入れる。

```sh
./gradlew installDebug
# または
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

起動すると通知の権限を求め、デバイスを登録する。設定の画面（一覧の右上の歯車）の「テスト通知」の 3 つのボタンで、種類ごとの通知を端末内で出せる（バイブレーションの違いを確かめられる）。
