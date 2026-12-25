# hooks

Claude Code と Codex から使うスクリプトが 2 つある。Node.js だけで動き、依存は無い。

- `cc-notifier-hook.mjs`: フックから呼ぶ。セッションに起きたことを、バックエンドの `POST /v1/events` へ送る
- `cc-notify.mjs`: LLM が本人を呼ぶときに自分で実行する。`POST /v1/help` へ送る

## 入れ方

1. 設定を `~/.config/cc-notifier/env` に書く（権限は 600）

    ```
    CC_NOTIFIER_BACKEND_URL=https://cc-notifier.<サブドメイン>.workers.dev
    CC_NOTIFIER_SHARED_SECRET=<バックエンドと同じ値>
    # 任意。通知とウィジェットに出すマシン名。無ければホスト名
    CC_NOTIFIER_MACHINE=MacBook
    ```

2. `~/.claude/settings.json` の `hooks` に、次の 6 つを足す（パスは置いた場所に合わせる）

    ```json
    {
      "hooks": {
        "SessionStart":     [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs", "timeout": 10 }] }],
        "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs", "timeout": 10 }] }],
        "Notification":     [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs", "timeout": 10 }] }],
        "PostToolUse":      [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs", "timeout": 10 }] }],
        "Stop":             [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs", "timeout": 10 }] }],
        "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs", "timeout": 10 }] }]
      }
    }
    ```

3. Codex も使うなら、`~/.codex/hooks.json` の `hooks` に、`SessionStart`、`UserPromptSubmit`、`PermissionRequest`、`PostToolUse`、`Stop`、`Interrupt`、`SessionEnd` の 7 つを足す。形は上と同じで、コマンドの最後に `codex` を付ける

    ```json
    "Stop": [{ "hooks": [{ "type": "command", "command": "node ~/path/to/cc-notifier/hooks/cc-notifier-hook.mjs codex", "timeout": 10 }] }]
    ```

    Codex は、信頼していないフックを動かさない。Codex の中で `/hooks` を開いて信頼する（cmux の中で起動した Codex では要らない）

4. 本人を呼ぶコマンドを、`PATH` の通った場所にリンクする

    ```sh
    ln -s ~/path/to/cc-notifier/hooks/cc-notify.mjs ~/.local/bin/cc-notify
    ```

設定のファイルが無いマシンでは、何も送らない。フックは、何が起きても終了コード 0 で終わり、何も出力しない。

## 動き

- どのフックで何を送るかは、リポジトリの [README.md](../README.md) の表のとおり
- PostToolUse はツールの実行のたびに呼ばれる。確認待ちの目印（`~/.cache/cc-notifier/waiting/<セッション ID>`）が無ければ、何も読まずに終わる
- セッションの名前は `~/.claude/sessions/*.json` から、ワークスペースの名前は `cmux workspace list --json` から取る
- Codex は動いているセッションの一覧を残さないので、フックが `~/.cache/cc-notifier/codex-sessions/` に書く。どちらのエージェントの出来事にも、両方の生きているセッションを付けて送る
- `codex exec` は、会話記録の 1 行目にある起動のしかた（`source`）で見分けて、送らない
- Codex のセッションには名前と開く URL を付けない。通知をタップするとアプリが開く
- Claude Code の通知をタップしたときに開く URL は、環境変数 `CLAUDE_CODE_BRIDGE_SESSION_ID`（Remote Control につながっているときだけ入る）から作る

## 本人を呼ぶ

```sh
cc-notify help "本番の DB に書く許可が要ります"
```

- マシン名、いまのディレクトリ、cmux のワークスペースの名前、セッションの ID（`CLAUDE_CODE_SESSION_ID`、無ければ `CODEX_SESSION_ID`）、開く URL を付けて送る
- 送れたら「本人に通知しました（1 台）」と出す。送れなかったら、理由を標準エラーに出して終了コード 1 で終わる（フックと違い、届かなかったことを呼んだ側が知る必要がある）
- 人が向き合っていないセッション（`claude -p`）からも送れる

## 確かめる

```sh
node --test "test/*.test.mjs"
```
