// フックの入力を、バックエンドへ送る出来事に直す部品。

import { execFileSync } from 'node:child_process'
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

/** 許可や質問で、本人の入力を待っていることを表す通知の種類 */
const WAITING = ['permission_prompt', 'elicitation_dialog']
const TAIL_BYTES = 4_000_000

/**
 * フックの入力が表す出来事の名前。送らないものは null。
 * `waiting` は、このセッションが確認待ちだと自分で記録しているかどうか。
 */
export function eventFor(input, waiting) {
  switch (input?.hook_event_name) {
    case 'SessionStart':
      // 圧縮のあとの再開は手番の途中なので、新しいセッションとして扱わない
      return input.source === 'compact' ? null : 'start'
    case 'UserPromptSubmit':
      return 'prompt'
    case 'Notification':
      return WAITING.includes(input.notification_type) ? 'wait' : null
    case 'PostToolUse':
      // 確認待ちのあとにツールが動いたら、本人が答えたということ
      return waiting ? 'resume' : null
    case 'Stop':
      return 'stop'
    case 'SessionEnd':
      return 'end'
    default:
      return null
  }
}

function isPrompt(entry) {
  if (entry?.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false
  const content = entry.message?.content
  if (typeof content === 'string') return true
  return Array.isArray(content) && !content.some((block) => block?.type === 'tool_result')
}

/** 本人が最後に入力した時刻（ミリ秒）。読めなければ null。 */
export function turnStartedAt(transcriptPath) {
  let text
  try {
    const fd = openSync(transcriptPath, 'r')
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      text = buffer.toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry
    try {
      entry = JSON.parse(lines[i])
    } catch {
      continue
    }
    if (!isPrompt(entry)) continue
    const at = Date.parse(entry.timestamp)
    return Number.isNaN(at) ? null : at
  }
  return null
}

function readSessions(sessionsDir) {
  let files
  try {
    files = readdirSync(sessionsDir).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
  const sessions = []
  for (const file of files) {
    try {
      const session = JSON.parse(readFileSync(join(sessionsDir, file), 'utf8'))
      if (session && typeof session === 'object') sessions.push(session)
    } catch {}
  }
  return sessions
}

/** Claude Code が書くセッションのファイルから、このセッションのものを探す。無ければ null。 */
export function findSession(sessionId, sessionsDir) {
  return readSessions(sessionsDir).find((s) => s.sessionId === sessionId) ?? null
}

/** このマシンで生きているセッションの ID。 */
export function aliveSessionIds(sessionsDir, isAlive = pidAlive) {
  return readSessions(sessionsDir)
    .filter((s) => typeof s.sessionId === 'string' && isAlive(s.pid))
    .map((s) => s.sessionId)
}

function pidAlive(pid) {
  if (!Number.isInteger(pid)) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

/** このセッションがいる cmux のワークスペースの名前。cmux の外や、聞けなかったときは null。 */
export function workspaceTitle(env, run = execFileSync) {
  const id = env.CMUX_WORKSPACE_ID
  if (!id) return null
  try {
    const out = run(env.CMUX_BUNDLED_CLI_PATH || 'cmux', ['workspace', 'list', '--json'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...env, CMUX_QUIET: '1' },
    })
    return JSON.parse(out).workspaces.find((w) => w.id === id)?.title || null
  } catch {
    return null
  }
}

/** `KEY=値` の行を読む。読めなければ null。 */
export function loadConfig(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  const config = {}
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/)
    if (m) config[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, '$2')
  }
  return config
}

/** バックエンドへ送る内容。 */
export function buildEvent(event, input, { env, config, now, session, workspace, alive }) {
  const bridge = env.CLAUDE_CODE_BRIDGE_SESSION_ID
  const started = event === 'stop' ? turnStartedAt(input.transcript_path) : null
  return {
    machine: config.CC_NOTIFIER_MACHINE || hostname().split('.')[0],
    session_id: input.session_id,
    event,
    cwd: input.cwd || env.PWD || '/',
    workspace,
    name: session?.name || null,
    url: bridge ? `https://claude.ai/code/${bridge}` : null,
    message: (event === 'stop' ? input.last_assistant_message : input.message) || null,
    turn_seconds: started === null ? null : Math.max(0, Math.round((now - started) / 1000)),
    alive,
  }
}
