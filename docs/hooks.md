# How the hook script works

Notes on what `hooks/agent-notifier-hook.mjs` does and why, for whoever changes it. Which hook becomes which event is in [events.md](events.md).

## Sending

- Every event carries a time, and the backend applies events in that order. How the time is taken is in [Order](#order).
- An event the backend didn't receive (no connection, a 5xx) is sent once more, then given up on. `SessionEnd` and Codex's `Interrupt`, which the agent cuts short, aren't retried.
- The commands the script runs before sending (`ps`, `cmux`, `sqlite3`) share one time limit, five seconds from the start of the hook, or one second in those two. What isn't known by then is left out.
- Only `https://` destinations are accepted, so the shared secret never travels in plain text. This machine itself (`http://localhost`, `http://127.0.0.1`) is the exception.
- The session's title comes from `~/.claude/sessions/*.json`, and the workspace's from `cmux workspace list --json`.
- A subagent's hooks (the input has `agent_id`) send only waits and their answers. A subagent being instructed, finishing or failing isn't the start or the end of the session's turn.

## Local records

The machine key is the SHA-256 digest of the configured machine name in hex, so even a name containing slashes is a single path component. The hook keeps records under `~/.cache/agent-notifier/machines/<machine key>/`, except for wait markers. When a record still uses the old path and the new path is free, the first hook to reach it moves it to the new path. The old path alone cannot distinguish sessions that already shared an ID.

## Order

Hooks run side by side, and any of them can be slow. So that the last state the backend keeps reflects every answer and every wait, a hook goes in this order (`decide.mjs` makes the decision, without side effects):

1. Change the records: add or remove wait markers; for a turn's start or end, also write it down in `~/.cache/agent-notifier/machines/<machine key>/turns/<agent>/<session ID>/` (`turns.mjs`).
2. Take the event's time, and wait for the next millisecond.
3. Read the records again and decide what to send.

A later time has therefore seen every change made before it.

- A start or an end of a turn whose hook was overtaken, by the hook of a later start or end or by a new wait, carries the time its hook was called instead, so it doesn't override what came after. If a wait that outlived the turn is still there, nothing is sent.
- An answer whose turn ended while its hook was running sends nothing: the end of the turn is sent by its own hook.
- A `wait` whose marker is gone by step 3 has been answered already and isn't sent.

## Waits

PostToolUse is called for every tool run. Wait markers live in `~/.cache/agent-notifier/waiting/<agent>.<session ID>/<machine key>/`. When neither the parent directory nor a legacy marker exists, the script ends without reading the configuration or sending anything.

- A marker is written after reading the machine name and before looking up processes, so that a hook answering another wait at the same moment doesn't miss this one. It is taken back if the session turns out to be one that isn't sent.
- Each wait is one file, holding the subagent that waits, the tool's name, a hash of the tool's input and the text of the notification. The input itself isn't written, since a command may contain a token. One file per wait keeps hooks running side by side from overwriting each other.
- When the same tool runs with the same input in the same place (the main session, or the same subagent), that wait is removed. `resume` is sent only when no wait is left. If waits remain and the one answered was the latest (the one whose text is in the notification), `wait` is sent again with the text of a remaining one.
- If `resume` couldn't be delivered, the marker is put back and it is sent again on the next tool run.

### Claude Code

- The Notification hook doesn't say whose permission for which tool it is; in 2.1.358 the text is always `Claude needs your permission`. So PermissionRequest, which is called the moment permission is asked, only writes a marker. The Notification about six seconds later rewrites that marker as announced and sends `wait`. A permission answered before the Notification sends nothing.
    - Which marker a Notification is about: among the unannounced ones written five or more seconds ago, the one whose age is closest to six seconds (markers of approved tools that are still running are there too).
    - PermissionRequest has no `tool_use_id`, so waits are matched by the tool's input.
- When you deny a permission and the turn goes on, no PostToolUse arrives for the denied tool. PostToolBatch, which arrives when every tool requested together in that place has been dealt with, removes all of that place's waits.
- MCP input requests (`elicitation_dialog`, `elicitation_url_dialog`) are removed by the Notification `elicitation_response`, which arrives on both accept and cancel.
- When a background subagent finishes, Claude Code starts the main turn with a UserPromptSubmit that begins with `<task-notification>`. If another subagent is waiting, the session stays waiting.
- When Stop reports a running subagent or workflow, the hook checks unfinished `*.meta.json` records under `<transcript path without .jsonl>/subagents/`. It uses the modification time of each matching `.jsonl`, falling back to the metadata file when the log is missing. If no timestamp is available, the hook keeps the reported running state.
- A detached Node process checks again when the newest record passes 15 minutes without an update. If the session is waiting for input then, or the record is already stale at Stop and input is pending, the process waits for the answer and reads the timestamps again. An update extends the deadline. A new main turn or session end cancels the check.
- A stale record with no pending input triggers `stop` with `turn_seconds: 0`, updating the list without a completion notification. If a Claude Code session directory was present at Stop or at recheck, the detached process sends only after confirming the session is alive. It retries an unreadable list after 1, 2 and 4 seconds, then gives up.

### Codex

- PermissionRequest is called before the permission is handed to the automatic reviewer, and its input doesn't name the reviewer. `wait` is skipped only when both the turn's settings (`turn_context`) and the session's settings (`thread_settings_applied`) in the transcript say automatic reviewer. It is sent when the reviewer was switched mid-turn, or when the transcript can't be read. `~/.codex/config.toml` isn't consulted: in 0.180.0 the automatic reviewer can be on without `approvals_reviewer` being written.
- PermissionRequest has no `tool_use_id` here either. For commands, waits are matched by the command. For other tools only the name is used, since the input when permission is asked and after the run can differ (`apply_patch` differs in a trailing newline). The question tools are matched by `tool_use_id`.
- A denial can't be inferred from the next PreToolUse, because the same place runs other tools in parallel while it waits.
- Subagents keep running after the main turn ends. If one is waiting, the main session's Stop keeps the wait. Hooks aren't called for a subagent that was cut off after a denial, so the wait isn't kept when the transcript has the end of the turn (`turn_aborted`, `task_complete`). A subagent finishing doesn't start a main turn, so when the answer comes the session returns to idle, not running. Whether the main turn has stopped is read from the records in `~/.cache/agent-notifier/machines/<machine key>/turns/`.
- There are two question tools: `request_user_input`, which waits for the answer, and `request_user_input_async`, which asks and returns at once. With the latter there is still no answer when the tool ends or the turn ends, so the session stays waiting until your next input and that turn's end isn't sent. A turn that ended more than 30 seconds after the question (it went on working without waiting) sends `wait` again, with the last message as the body.

## Turns and sessions

### Claude Code

- `claude -p` and the Agent SDK are told apart by `entrypoint` in the session file (`sdk-cli` and so on) and aren't sent. `kind` is `interactive` even for `claude -p`. A session connected to Remote Control is sent whatever its `entrypoint`.
- Live sessions are read from `~/.claude/sessions/`. Directories used through `CLAUDE_CONFIG_DIR` are read too; they are recorded in `~/.cache/agent-notifier/machines/<machine key>/claude-config-dirs/`.
- The URL a notification opens is built from the environment variable `CLAUDE_CODE_BRIDGE_SESSION_ID`, which is set only while connected to Remote Control.

### Codex

- Codex keeps no list of running sessions, so the script writes one in `~/.cache/agent-notifier/machines/<machine key>/sessions/codex/`. Every agent's events carry the live sessions of each agent. A session whose Codex process couldn't be found is sent as alive until its `end` arrives, or for seven days without an event.
- `codex` started without arguments calls the hooks under a resident `codex app-server`. Its environment is another terminal's, so no workspace is attached (the title becomes the directory name) and the session's life isn't judged from the process.
- `codex exec` is told apart by how it was started (`source`, `originator`), on the first line of the transcript, and isn't sent. A session whose transcript can't be read is treated as attended.
- Sessions Codex runs for itself (suggesting inputs, for example) keep no transcript. A session whose hook input has no transcript path isn't sent.
- Codex cuts the `Interrupt` and `SessionEnd` hooks off after three seconds at most, whatever `timeout` says. In those two the script doesn't ask cmux or look up the Codex process, and sends with a two-second deadline.
- `notify` is called not only for `/review` but for ordinary turns and for the turn in which Codex titles the session. On the UserPromptSubmit of a `/review`, the turn is recorded in `~/.cache/agent-notifier/machines/<machine key>/codex-reviews/<turn ID>.json`. Only when the file for `notify`'s `turn-id` exists is it deleted and sent as the end of a turn (`thread-id` is the review's child thread). The end of an ordinary turn is sent by Stop alone.
- For a machine connected to the ChatGPT app, notifications carry a URL that opens the session in the app: `https://chatgpt.com/codex/remote/thread/<session ID>?hostId=<machine ID>`.
    - This form isn't documented. It was found among the URL definitions in the ChatGPT app for Android. Without `hostId` the app opens no further than its list of Codex sessions.
    - The machine's ID is read with the `sqlite3` command from Codex's state database (`remote_control_enrollments.environment_id` in `~/.codex/state_<number>.sqlite`). On a machine where it can't be read, no URL is attached and the notification opens this app.
    - While the ChatGPT app sees the machine as offline, the session's screen opens but its content doesn't load.

### Antigravity

- Antigravity (`agy`) has no hook for receiving input, so the turn starts before its first model call (`PreInvocation` with `invocationNum` 0). The turn's last message and length are read from the transcript (`transcript.jsonl`). A subagent's conversation (a different `rootConversationId`) is treated as something happening inside the parent conversation's session.
- There is no hook for the end of a session. The script records the process in `~/.cache/agent-notifier/machines/<machine key>/sessions/agy/`, and a session whose process is gone is removed by the next event from the same machine.
- A turn cut off by an error or by a limit on model calls or tokens (`terminationReason` `ERROR`, `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`, `MAX_TOKEN_BUDGET_EXCEEDED`) is sent as failed, not finished.
- `agy -p` (`--print`, `--prompt`) is told apart by the process arguments and isn't sent.
- The shared server (`agy server start`; not used by default) announces the start of past conversations when it starts, so `start` from the shared server isn't sent. A session connected to it (`agy --server`) stays in the list while the server runs.
