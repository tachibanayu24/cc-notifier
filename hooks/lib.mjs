// フックの入力を、バックエンドへ送る出来事に直す部品。

import { execFileSync } from 'node:child_process'
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

/** 許可や質問で、本人の入力を待っていることを表す通知の種類 */
const WAITING = ['permission_prompt', 'elicitation_dialog']
const TAIL_BYTES = 4_000_000

/**
 * 通知の文面から読んだ、許可を待っているツールの名前。読めなければ空文字。
 * Notification フックの入力には、どのツールの許可かを示す項目が無い。
 */
export function waitingTool(input) {
  return /permission to use ([\w-]+)/.exec(input?.message ?? '')?.[1] ?? ''
}

/**
 * フックの入力が表す出来事の名前。送らないものは null。
 * `waiting` は、確認待ちの目印の中身（許可を待っているツールの名前、分からなければ空文字）。
 * 確認待ちでなければ null。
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
      // 確認待ちのあとに、待っていたツールが動いたら、本人が答えたということ。
      // 並列のツールやサブエージェントのツールが終わっただけのときは、まだ待っている
      if (waiting === null) return null
      return waiting === '' || waiting === input.tool_name ? 'resume' : null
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
  // バックグラウンドの作業の完了通知なども user として記録される。本人の入力だけを数える
  if (entry.origin?.kind ? entry.origin.kind !== 'human' : entry.promptSource === 'system') return false
  const content = entry.message?.content
  if (typeof content === 'string') return true
  return Array.isArray(content) && !content.some((block) => block?.type === 'tool_result')
}

/** 会話記録の末尾。読めなければ null。 */
export function readTail(path) {
  try {
    const fd = openSync(path, 'r')
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      return buffer.toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

/** 本人が最後に入力した時刻（ミリ秒）。読めなければ null。 */
export function turnStartedAt(transcriptPath) {
  const text = readTail(transcriptPath)
  if (text === null) return null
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

/** Claude Code が書くセッションのファイル。`complete` は、どのファイルも読めたかどうか。 */
function readSessions(sessionsDir) {
  let files
  try {
    files = readdirSync(sessionsDir).filter((f) => f.endsWith('.json'))
  } catch {
    return { sessions: [], complete: false }
  }
  const sessions = []
  let complete = true
  for (const file of files) {
    try {
      const session = JSON.parse(readFileSync(join(sessionsDir, file), 'utf8'))
      if (session && typeof session === 'object') sessions.push(session)
      else complete = false
    } catch {
      complete = false
    }
  }
  return { sessions, complete }
}

/** このセッションのファイル。無ければ null。 */
export function findSession(sessionId, sessionsDir) {
  return readSessions(sessionsDir).sessions.find((s) => s.sessionId === sessionId) ?? null
}

/** 同じ番号を別のプロセスが使い回していないかを見るときの、開始時刻のずれの許容（ミリ秒） */
const START_TOLERANCE_MS = 5000

/**
 * このマシンで生きているセッションの ID。分からなければ null。
 * 読めないファイルがあるときは、書き換えの途中を読んだだけかもしれないので、分からないとする。
 * `processStarts` は、番号の一覧から、生きているプロセスの番号と開始時刻（分からなければ null）の Map を返す。
 */
export function aliveSessionIds(sessionsDir, processStarts = runningProcessStarts) {
  const { sessions, complete } = readSessions(sessionsDir)
  if (!complete) return null
  const starts = processStarts(sessions.map((s) => s.pid).filter(Number.isInteger))
  return sessions
    .filter((s) => {
      if (typeof s.sessionId !== 'string' || !starts.has(s.pid)) return false
      const recorded = Date.parse(`${s.procStart} UTC`)
      const actual = starts.get(s.pid)
      return Number.isNaN(recorded) || actual === null || Math.abs(recorded - actual) <= START_TOLERANCE_MS
    })
    .map((s) => s.sessionId)
}

/** `ps` に 1 回だけ聞いて、生きているプロセスの番号と開始時刻を返す。 */
function runningProcessStarts(pids) {
  const starts = new Map()
  if (pids.length === 0) return starts
  try {
    const out = execFileSync('/bin/ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { TZ: 'UTC', LC_ALL: 'C' },
    })
    for (const line of out.split('\n')) {
      const found = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
      if (!found) continue
      const at = Date.parse(`${found[2]} UTC`)
      starts.set(Number(found[1]), Number.isNaN(at) ? null : at)
    }
  } catch (e) {
    // どれも生きていないと ps は失敗で終わる。それ以外で聞けなかったときは、番号があるかだけを見る
    if (e.status === 1) return starts
    for (const pid of pids) if (pidExists(pid)) starts.set(pid, null)
  }
  return starts
}

function pidExists(pid) {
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

const machineName = (config) => config.CC_NOTIFIER_MACHINE || hostname().split('.')[0]

/** 通知をタップしたときに開く URL。Remote Control につながっていなければ null。 */
export const sessionUrl = (env) => (env.CLAUDE_CODE_BRIDGE_SESSION_ID ? `https://claude.ai/code/${env.CLAUDE_CODE_BRIDGE_SESSION_ID}` : null)

/** 本人を呼ぶときにバックエンドへ送る内容。 */
export function buildHelp(message, { env, config, cwd, workspace }) {
  return {
    machine: machineName(config),
    cwd,
    workspace,
    session_id: env.CLAUDE_CODE_SESSION_ID || env.CODEX_SESSION_ID || null,
    url: sessionUrl(env),
    message,
  }
}

/** 手番にかかった秒数。分からなければ null。 */
export function turnSeconds(input, now) {
  const started = turnStartedAt(input.transcript_path)
  return started === null ? null : Math.max(0, Math.round((now - started) / 1000))
}

/** バックエンドへ送る内容。`seconds` は手番にかかった秒数で、手番の終わりにだけ使う。 */
export function buildEvent(event, input, { env, config, session, workspace, alive, message, seconds, url }) {
  return {
    machine: machineName(config),
    session_id: input.session_id,
    event,
    cwd: input.cwd || env.PWD || '/',
    workspace,
    name: session?.name || null,
    url,
    message: (event === 'stop' ? input.last_assistant_message : message) || null,
    turn_seconds: event === 'stop' ? seconds : null,
    alive,
  }
}
