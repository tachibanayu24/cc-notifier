# Events and notifications

The hook script turns what happens in a session into one of seven events. The backend keeps the session's state from them and decides which ones are worth a notification.

## Which hook becomes which event

| Event | Claude Code | Codex | Antigravity | State | Notification |
|---|---|---|---|---|---|
| `start` | SessionStart (not the resume after a compaction) | Same | SessionStart | idle | – |
| `prompt` | UserPromptSubmit | Same | PreInvocation (before the first model call of a turn) | running | – |
| `wait` | Notification (`permission_prompt`, `elicitation_dialog`, `elicitation_url_dialog`) | PermissionRequest (unless the automatic reviewer answers it), PreToolUse of the question tools (`request_user_input`, `request_user_input_async`) | PreToolUse of the question tool (`ask_question`) | waiting | `✋ [WAIT] workspace` |
| `resume` | PostToolUse, PostToolUseFailure, PostToolBatch, Notification (`elicitation_response`), each only when a wait was answered | PostToolUse, likewise (`stop` instead when the main turn has already ended) | PostToolUse, likewise | running | – |
| `stop` | Stop (unless it only waits for a subagent or a workflow), Interrupt (no notification when you stopped it) | Stop, the end of `/review` (through `notify`), Interrupt (no notification when you stopped it) | Stop | idle | `[DONE] workspace`, for turns that meet the condition below |
| `fail` | StopFailure (the turn ended in an API error) | – | Stop with `terminationReason` `ERROR` or one of the limits | idle | `⚠️ [FAIL] workspace` |
| `end` | SessionEnd | Same | – (the row goes when the process does) | row removed | – |

## Rules

- `[DONE]` is sent only for turns that took 60 seconds or more. How the length is counted depends on the agent:
    - Claude Code: from your last input, including input you added during the turn
    - Codex: from the start of the turn
    - Antigravity: from your last input
    - A turn whose length can't be told (the transcript can't be read) is notified
- When a Claude Code turn stops to wait for a subagent or a workflow, the session stays running. If the most recent unfinished subagent record goes more than 15 minutes without an update, the session returns to idle without a `[DONE]`. A pending request for your input still takes priority. `[DONE]` can arrive when the turn that resumes on completion ends. Background commands and monitors don't count, since some never end (`tail -f`).
- The hooks and backend strip leading whitespace before truncating the message. The notification shows up to 300 characters, with runs of whitespace collapsed to a single space. For a wait it is Claude Code's notification text, Codex's reason for asking (or the tool's name), or the question. For an MCP tool in Codex it is the tool's name alone, and for a network permission the tool's name and the destination's host name. The command about to run, an MCP tool's arguments and the rest of the destination's URL are left out, since they may contain a token.
- Notifications and the session list use the workspace title from [cmux](https://github.com/manaflow-ai/cmux). If the title is missing or blank, both show the current directory's name or `/` for the root directory.
- An event that changes the state without a notification still sends a data message, so the widgets redraw.
- The machine's name is shown in titles and in the widget only when there are two or more machines.
- Events are applied in the order they happened on the machine, not the order they arrived. An older event that arrives late is dropped.
- A session that died without sending `end` is removed by the list of live sessions that comes with the next event from the same machine. The list is sent per agent, and rows of an agent whose list couldn't be read are kept. A row that has had no event for seven days is removed.
- Sessions nobody is sitting at aren't sent: `claude -p`, the Agent SDK, `codex exec`, `agy -p`. A background Claude Code session is sent, since it waits for your answer.
    - Claude Code is told apart by how the session was started (`sdk-cli` and so on, in the session file), Codex by the first line of the transcript, Antigravity by the process arguments. A session that can't be read is treated as attended.
- In Claude Code, a wait is notified after a few seconds without an answer. In Codex it is notified the moment permission is asked.
- Every event carries the agent it came from. The list and the notifications show that agent's logo.

## What each agent can't do

| | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Tap opens the session | Only while connected to Remote Control | Only for sessions on a machine connected to the ChatGPT app (otherwise this app opens) | No (this app opens) |
| Session title | Yes | No | No |
| Notification for a failed turn | Yes | No (there is no hook) | Yes |
| What a wait is matched to | PermissionRequest tells who waits for which tool with which input. A network permission inside the sandbox can't be told apart and is cleared when any tool runs | The subagent and the tool; for commands, the command itself | The subagent and the tool |
| After you deny a permission | Cleared when every tool requested together has been dealt with | Denying a command in the main session stops the turn and returns it to idle. Denying a subagent's permission or an MCP tool's leaves it waiting until the main turn ends or you type again (the denial doesn't reach the hooks) | Permissions aren't notified (below) |
| The main session stops while a subagent waits | Stays waiting, except when you stopped it or it ended in an API error (returns to idle) | Stays waiting; returns to idle when answered, or at once when you stopped it | Not told apart (returns to idle) |
| A turn that stopped to wait for a subagent | Stays running while records are fresh or their age is unknown. Goes idle without `[DONE]` after more than 15 minutes without updates | Not told apart (treated as the end of the turn) | Not told apart (treated as the end of the turn) |
| `/review` | Notified | Notified only with `notify` set up. Without it the session stays running until your next input (Codex doesn't call the Stop hook) | – |
| Automatic reviewer (`approvals_reviewer = "auto_review"`) | – | Permissions the reviewer answers aren't notified, and neither are the ones that can't be known in advance to reach you (below) | – |
| Waiting for permission to run a command | Notified | Notified | Not notified (the request doesn't reach the hooks; only the question tool becomes a wait) |
| A turn you stopped | Returns to idle | Returns to idle | Stays running until your next input (the stop doesn't reach the hooks) |

### Codex with the automatic reviewer

Two things don't arrive in a turn that uses the automatic reviewer.

- Permissions that reach you anyway: commands a rule sets to `prompt_user`, and kinds of operation with review turned off. Neither the hook's input nor the transcript tells them apart from the ones the reviewer answers. Tools of ChatGPT apps (`mcp__codex_apps__`) can be routed to you per app, so they are notified even when the reviewer answers.
- A turn Codex cut short because the reviewer kept denying. It reaches the hooks looking like a turn you stopped, so it returns to idle without a notification.

## How notifications stand out

There are three kinds, each on its own Android notification channel. None of them makes a sound.

| Kind | Notifications | Channel | Shown | Vibration |
|---|---|---|---|---|
| Finished | `[DONE]`, `[UP]` | 完了 (done) | In the list only | One, short |
| Needs you | `✋ [WAIT]`, `⚠️ [FAIL]`, `[DOWN]`, `[90%]`, `[100%]` | 確認待ち (waiting) | Heads-up | Two |
| The agent called | `🆘 [HELP]` | 呼び出し (call) | Heads-up | Three, long |

`[HELP]` opens the calling session when it has a URL (Claude Code with Remote Control, Codex on a machine connected to the ChatGPT app). It doesn't change the session's state, and it stays after the turn ends until you've seen it.
