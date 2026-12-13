# hooks

Claude Code のフックから呼ぶスクリプト。セッションに起きたことを、バックエンドの `POST /v1/events` へ送る。Node.js だけで動き、依存は無い。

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

設定のファイルが無いマシンでは、何も送らない。フックは、何が起きても終了コード 0 で終わり、何も出力しない。

## 動き

- どのフックで何を送るかは、リポジトリの [README.md](../README.md) の表のとおり
- PostToolUse はツールの実行のたびに呼ばれる。確認待ちの目印（`~/.cache/cc-notifier/waiting/<セッション ID>`）が無ければ、何も読まずに終わる
- セッションの名前は `~/.claude/sessions/*.json` から、ワークスペースの名前は `cmux workspace list --json` から取る
- 通知をタップしたときに開く URL は、環境変数 `CLAUDE_CODE_BRIDGE_SESSION_ID`（Remote Control につながっているときだけ入る）から作る

## 確かめる

```sh
node --test "test/*.test.mjs"
```
