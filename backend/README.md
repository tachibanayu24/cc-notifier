# backend

Cloudflare Workers（Hono）と D1。フックから出来事を受け取り、セッションの状態を持ち、FCM で Android へ送る。5 分おきの Cron Trigger で、ハートビートが途絶えたマシンを探す。

## API

`/v1/*` は `Authorization: Bearer <SHARED_SECRET>` が要る。

| メソッド | パス | 役割 |
|---|---|---|
| GET | `/health` | 生きているかの確認（認証なし） |
| POST | `/v1/devices/register` | Android が FCM のトークンを登録する。`{device_id, fcm_token, name}` |
| POST | `/v1/events` | フックが出来事を送る |
| POST | `/v1/help` | LLM が本人を呼ぶ。`{machine, cwd, message}`、省けるものは `workspace`、`session_id`、`url` |
| GET | `/v1/sessions` | ウィジェットがセッションの一覧を取る |
| POST | `/v1/usage` | 利用枠を集めるマシンが、契約ごとの利用枠を送る |
| GET | `/v1/usage` | ウィジェットと、ほかのマシンが利用枠を取る |
| POST | `/v1/heartbeat` | 見張るマシンが、ハートビートを送る。`{machine}` |
| DELETE | `/v1/heartbeat/<マシン名>` | マシンを見張りから外す |

`POST /v1/events` の本文。

```json
{
  "machine": "MacBook",
  "session_id": "…",
  "event": "stop",
  "cwd": "/path/to/project",
  "workspace": "ワークスペース名",
  "name": "セッション名",
  "url": "https://claude.ai/code/session_…",
  "message": "最後の発言",
  "turn_seconds": 600,
  "alive": ["そのマシンで生きているセッションの ID"]
}
```

`event` は `start`、`prompt`、`wait`、`resume`、`stop`、`end`。`workspace` 以降は省ける。

`GET /v1/sessions` の応答。確認待ち、実行中、待機の順に並ぶ。

```json
{
  "now": 1797140000000,
  "sessions": [
    {"session_id": "…", "machine": "MacBook", "workspace": "…", "name": "…", "cwd": "…",
     "state": "working", "since": 1797139000000, "url": "https://claude.ai/code/session_…"}
  ]
}
```

`POST /v1/usage` の本文。`GET /v1/usage` は、これに `now` と `updated_at` を足して返す。

```json
{
  "accounts": [
    {"name": "claude", "plan": "Max",
     "windows": [{"label": "7d", "scope": "Fable", "used": 41, "resets_at": 1797616800000}],
     "extras": [{"label": "credits", "value": "62,274"}],
     "notice": "last-known numbers", "updated_at": 1797140000000}
  ]
}
```

`label` は枠の長さ（`5h`、`7d`）、`scope` は枠の対象（モデルの名前など。全体の枠なら null）、`used` は使った割合、`resets_at` は枠がリセットされる時刻（ミリ秒）。`notice` は数字をそのまま信じてはいけない事情、`updated_at` は数字を取った時刻（ミリ秒）。`plan`、`scope`、`resets_at`、`extras`、`notice`、`updated_at` は省ける。

利用枠は全体で 1 組だけ持ち、届いた内容で置き換える。送るマシンは 1 台に決める。

FCM で送るのは data メッセージだけ。

| `type` | 中身 | 優先度 |
|---|---|---|
| `notify` | `kind`、`title`、`body`、`url`、`session_id` | high |
| `sync` | `session_id`、`state`（`working`、`waiting`、`idle`、`ended`） | normal |

`notify` の `kind` は、済んだもの（`done`）、対応が要るもの（`wait`）、LLM が本人を呼んだもの（`help`）。端末は `kind` ごとに目立たせ方を変える。`session_id` は通知をまとめる単位で、同じ値、同じ `kind` の通知は上書きされ、`done` が届くと同じ値の `wait` が消える（`help` は消えない）。

| 通知 | `kind` | `session_id` |
|---|---|---|
| `✋ [WAIT]`、`[DONE]` | `wait`、`done` | セッションの ID |
| `🆘 [HELP]` | `help` | セッションの ID。セッションの外から呼んだときは `help:<マシン名>:<ディレクトリ>` |
| `[DOWN]`、`[UP]` | `wait`、`done` | `machine:<マシン名>` |
| `[90%]`、`[100%]` | `wait` | `usage:<契約>:<枠>` |

## 動かす

```sh
npm install
npx wrangler d1 create cc-notifier     # 出力の database_id を wrangler.toml に書く
npm run migrate:remote
npx wrangler secret put SHARED_SECRET             # openssl rand -hex 32 で作る
npx wrangler secret put FCM_PROJECT_ID
npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON  # サービスアカウントの JSON を 1 行で
npm run deploy
```

手元で動かすときは、`.dev.vars.example` を `.dev.vars` に写して値を入れ、`npm run migrate:local` と `npm run dev` を流す。

## 確かめる

```sh
npm test           # 判断の部分（src/events.ts、src/usage.ts、src/heartbeat.ts）のテスト
npm run typecheck
```
