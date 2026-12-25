# cc-notifier

Claude Code と Codex のセッションが終わったとき、許可や質問で止まったとき、LLM が本人を呼んだときに、Android へ通知する。Claude Code の通知をタップすると、Claude アプリでそのセッションが開く。アプリの画面とホーム画面のウィジェットには、動いているセッションの状態と、契約ごとの利用枠を出す。常時動かすマシンが止まったときと、利用枠が残り少なくなったときにも通知する。

操作（承認、入力、セッションの終了）はしない。それは本体のリモート操作の機能に任せる。

## 構成

```mermaid
flowchart LR
  subgraph PC["PC"]
    CC["Claude Code、Codex"] -. "フック" .-> HK["hooks/cc-notifier-hook.mjs"]
  end
  subgraph CF["Cloudflare Workers"]
    API["backend（Hono）"] <--> D1[("D1<br/>devices / sessions / usage / heartbeats")]
  end
  subgraph PHONE["Android"]
    SVC["FCM の受信"] --> NOTI["通知"]
    SVC --> WG["ウィジェット"]
  end
  HK -- "POST /v1/events" --> API
  API -- "FCM（data メッセージ）" --> SVC
  WG -- "GET /v1/sessions、/v1/usage" --> API
  NOTI -- "タップ" --> APP["Claude アプリ<br/>claude.ai/code/session_…"]
```

| ディレクトリ | 中身 |
|---|---|
| `hooks/` | Claude Code と Codex のフックから呼ぶスクリプト（セッションに起きたことをバックエンドへ送る）と、LLM が本人を呼ぶコマンド |
| `backend/` | Cloudflare Workers。セッションの状態を D1 に持ち、FCM で端末へ送る |
| `android/` | 通知を出し、ウィジェットを描くアプリ |

## 何が、いつ届くか

フックは、セッションに起きたことを 6 種類の出来事にして送る。

| 出来事 | Claude Code のフック | Codex のフック | セッションの状態 | 通知 |
|---|---|---|---|---|
| `start` | SessionStart（圧縮のあとの再開を除く） | 同じ | 待機 | なし |
| `prompt` | UserPromptSubmit | 同じ | 実行中 | なし |
| `wait` | Notification（`permission_prompt`、`elicitation_dialog`） | PermissionRequest | 確認待ち | `✋ [WAIT] ワークスペース名` |
| `resume` | PostToolUse（確認待ちのあとの 1 回だけ） | 同じ | 実行中 | なし |
| `stop` | Stop | Stop、Interrupt（本人が止めた。通知しない） | 待機 | `[DONE] ワークスペース名`（本人の最後の入力から 60 秒以上かかった手番だけ） |
| `end` | SessionEnd | 同じ | 行を消す | なし |

- 通知の本文は、最後の発言（確認待ちでは、Claude Code の通知文か、Codex が許可を求めている理由）の先頭 300 文字
- ワークスペース名は cmux のワークスペースの題。cmux の外ではディレクトリ名
- 通知を出さない出来事でも、状態が変わったら、ウィジェットを更新させるための data メッセージを送る
- マシンが 2 台以上あるときだけ、通知の題とウィジェットにマシン名を出す
- 終了の出来事を送れずに落ちたセッションは、同じマシンの次の出来事に付いてくる「生きているセッションの一覧」で消える
- `claude -p` や `codex exec` のような、人が向き合っていないセッションは送らない

## 目立たせ方

通知は 3 種類あり、Android の通知チャンネルを分けて、目立たせ方を変える。音はどれも鳴らさない。

| 種類 | 通知 | チャンネル | 出し方 | バイブレーション |
|---|---|---|---|---|
| 済んだもの | `[DONE]`、`[UP]` | 完了 | 通知の一覧に入るだけ | 短く 1 回 |
| 対応が要るもの | `✋ [WAIT]`、`[DOWN]`、`[90%]` | 確認待ち | 画面の上に出る | 2 回 |
| LLM が呼んだもの | `🆘 [HELP]` | 呼び出し | 画面の上に出る | 長く 3 回 |

## 本人を呼ぶ

LLM が、自分では進められないときや、すぐ知らせるべきことが起きたときに、自分でコマンドを実行して本人を呼ぶ。

```sh
cc-notify help "本番の DB に書く許可が要ります"
```

- `🆘 [HELP] ワークスペース名` の題で、理由を本文にした通知が出る。タップすると、呼んだセッションが開く
- フックと違い、人が向き合っていないセッション（`claude -p`）や、Claude Code の外からも送れる
- 届かなかったとき（設定が無い、バックエンドに届かない、受け取る端末が無い）は、終了コード 1 で終わる
- セッションの状態は変えない。手番が終わっても、通知は本人が見るまで残る
- いつ呼ぶかは、LLM への指示（`CLAUDE.md`、`AGENTS.md`）に書く。このリポジトリでは決めない

## 利用枠

利用枠のウィジェットは、契約（Claude Code、Codex など）ごとに、枠の使った割合、リセットまでの残り時間、いまの調子で使い続けたときの見込みを出す。

数字は、1 台のマシンで集めて `POST /v1/usage` へ送る。ほかのマシンは `GET /v1/usage` で同じ数字を読める。このリポジトリには集める仕組みを入れていない。本文の形は [backend/README.md](backend/README.md) にある。バックエンドは、内容が変わったときだけ書き込む。

使った割合が 90% と 100% に届いたときに、`[90%] 契約 枠` の題で通知する。同じ枠では、しきい値ごとに 1 回だけ通知する。

## マシンの見張り

常時動かすマシンが止まったことに気づくための仕組み。見張りたいマシンから、5 分おきにハートビートを送る。

```sh
curl -fsS -X POST "$CC_NOTIFIER_BACKEND_URL/v1/heartbeat" \
  -H "Authorization: Bearer $CC_NOTIFIER_SHARED_SECRET" \
  -H "Content-Type: application/json" -d '{"machine":"mini"}'
```

- ハートビートが 15 分途絶えると `[DOWN] マシン名` を通知する。途絶えたままなら、1 日ごとにもう一度通知する
- ハートビートが戻ると `[UP] マシン名` を通知し、端末に残っている `[DOWN]` を消す
- 見張るのは、ハートビートを一度でも送ったマシンだけ。スリープするマシンからは送らない
- 見張りをやめるときは `DELETE /v1/heartbeat/<マシン名>` を呼ぶ
- 途絶えは Workers の Cron Trigger（5 分おき）で探すので、気づくまでに 15〜20 分かかる

## セットアップ

順に、[backend/README.md](backend/README.md)、[android/README.md](android/README.md)、[hooks/README.md](hooks/README.md) を見る。

共有シークレット（`SHARED_SECRET`）は、フック、バックエンド、アプリの 3 か所で同じ値を使う。これと、FCM のサービスアカウントの鍵、Workers の URL、`google-services.json` は、このリポジトリに入れない。
