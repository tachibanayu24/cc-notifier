# backend

Cloudflare Workers（Hono）と D1。フックから出来事を受け取り、セッションの状態を持ち、FCM で Android へ送る。

## API

`/v1/*` は `Authorization: Bearer <SHARED_SECRET>` が要る。

| メソッド | パス | 役割 |
|---|---|---|
| GET | `/health` | 生きているかの確認（認証なし） |
| POST | `/v1/devices/register` | Android が FCM のトークンを登録する。`{device_id, fcm_token, name}` |
| POST | `/v1/events` | フックが出来事を送る |
| GET | `/v1/sessions` | ウィジェットがセッションの一覧を取る |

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

FCM で送るのは data メッセージだけ。

| `type` | 中身 | 優先度 |
|---|---|---|
| `notify` | `kind`（`done`、`wait`）、`title`、`body`、`url`、`session_id` | high |
| `sync` | `session_id`、`state`（`working`、`waiting`、`idle`、`ended`） | normal |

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
npm test           # 判断の部分（src/events.ts）のテスト
npm run typecheck
```
