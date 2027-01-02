// Claude Code のフックの入力を、バックエンドへ送る出来事に直す部品。

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { asking } from '../decide.mjs'
import { actorOf, aliveSessionIds, answered, commonEventFor, entriesFromEnd, fingerprint, machineDir, privateDir, readSessions, secondsSince, stoppedByUser } from '../lib.mjs'

/** 許可や質問で、本人の入力を待っていることを表す通知の種類 */
const WAITING = ['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog']

/** MCP の入力待ちの目印に、ツールの名前の代わりに書く値。同じ名前のツールは無いので、ツールが動いても解除されない */
const ELICITATION = '(elicitation)'

/** `permission_prompt` の通知が、許可を求めてから届くまでの、おおよその長さ（ミリ秒） */
const PROMPT_AFTER_MS = 6000
/** これより短いうちには届かない長さ（ミリ秒） */
const PROMPT_AT_LEAST_MS = 5000

/** この長さ（ミリ秒）のうちに求めた許可は、通知が求めた順に届くとは限らないものとして扱う */
const TOGETHER_MS = 3000

/** このフックを呼んだ Claude Code の、設定のディレクトリ */
const configDir = ({ home, env }) => env.CLAUDE_CONFIG_DIR || join(home, '.claude')

/** Claude Code が、動いているセッションを書くディレクトリ */
const sessionsDir = (where) => join(configDir(where), 'sessions')

/** 既定でない設定のディレクトリ（CLAUDE_CONFIG_DIR）を使ったことを書き残す場所 */
const knownDirs = (where) => machineDir(where, 'claude-config-dirs')

/**
 * このマシンで使われている、設定のディレクトリのすべて。
 * 生きているセッションの一覧はマシン全体のものとして送るので、いまのフックのディレクトリだけを読むと、
 * ほかのディレクトリで動いているセッションが落ちたものとして消される。
 */
function configDirs(where) {
  const dirs = new Set([join(where.home, '.claude'), configDir(where)])
  try {
    for (const name of readdirSync(knownDirs(where))) dirs.add(Buffer.from(name, 'base64url').toString('utf8'))
  } catch {
    // 既定のディレクトリしか使っていない
  }
  return [...dirs]
}

function rememberConfigDir(where) {
  if (!where.env.CLAUDE_CONFIG_DIR) return
  const path = join(knownDirs(where), Buffer.from(where.env.CLAUDE_CONFIG_DIR).toString('base64url'))
  privateDir(knownDirs(where))
  if (existsSync(path)) return
  writeFileSync(path, '', { mode: 0o600 })
}

const sessionDirs = (where) => configDirs(where).map((dir) => join(dir, 'sessions')).filter(existsSync)

/** このマシンで生きている Claude Code のセッションの ID。分からなければ null */
function aliveIn(where) {
  const alive = []
  const dirs = sessionDirs(where)
  if (!dirs.length) return null
  for (const sessions of dirs) {
    const ids = aliveSessionIds(sessions)
    if (!ids) return null
    alive.push(...ids)
  }
  return alive
}

/**
 * 確認待ちの目印に書く内容。
 * 許可は、求めた時点の PermissionRequest で書いておき、数秒後の Notification で知らせる（announces）。
 * Notification の入力には、誰のどのツールの許可かを示す項目が無い。PermissionRequest が届かない許可
 * （サンドボックスの中の通信、フックを登録していない）では、通知の文面にツールの名前があれば読む。
 */
export function waitingFor(input) {
  if (input?.hook_event_name === 'PermissionRequest') {
    return { actor: actorOf(input), tool: input.tool_name ?? '', input: fingerprint(input.tool_input), quiet: true }
  }
  if (input?.notification_type?.startsWith('elicitation_')) return { actor: null, tool: ELICITATION }
  return {
    actor: typeof input?.agent_id === 'string' ? input.agent_id : null,
    tool: /permission to use ([\w-]+)/.exec(input?.message ?? '')?.[1] ?? '',
  }
}

/**
 * この通知が知らせている、PermissionRequest で書いた待ち。分からなければ null。
 * 通知には、どの許可のものかが書かれていないので、届く時刻から選ぶ。通知の前に承認されて、まだ動いているツールの待ちも
 * 残っているので、通知が届くだけの時間がたったもののうち、求めてからの長さが、通知の届く長さにいちばん近いものにする。
 * 答えるまでのあいだに、同じ許可の通知がもう一度届くことがある。もう知らせた待ちより前に求めた許可は、
 * 通知の前に承認されたものなので、選ばずに、もう知らせた待ちを返す
 */
export function announces(input, waiting, now) {
  if (input.notification_type !== 'permission_prompt') return null
  const requests = (waiting ?? []).filter((w) => w.input)
  const quiet = requests.filter((w) => w.quiet)
  const told = requests.findLast((w) => !w.quiet)
  const distance = (w) => Math.abs(now - w.at - PROMPT_AFTER_MS)
  const [due] = quiet
    .filter((w) => now - w.at >= PROMPT_AT_LEAST_MS && (!told || w.at > told.since - TOGETHER_MS))
    .sort((a, b) => distance(a) - distance(b))
  return due ?? told ?? quiet.at(-1) ?? null
}

/**
 * 確認待ちのうち、この入力で答えが出たもの。
 * 断ったツールでは PostToolUse が届かないが、同じところがまとめて頼んだツールがすべて片付くと、断ったものも含めて PostToolBatch が届く
 */
export function answeredBy(waiting, input) {
  const all = waiting ?? []
  switch (input?.hook_event_name) {
    case 'PostToolBatch':
      return all.filter((w) => w.tool !== ELICITATION && (w.actor === null || w.actor === actorOf(input)))
    case 'Notification':
      return input.notification_type === 'elicitation_response' ? all.filter((w) => w.tool === ELICITATION).slice(0, 1) : []
    default:
      return answered(all, input)
  }
}

/**
 * 本体の手番が変わっても続く確認待ちか。サブエージェントの待ちは、本体の手番と関係なく続く。
 * バックグラウンドの作業の完了を受けて始まった手番（UserPromptSubmit が届く）では、本体は待っていなかったので、
 * 誰の待ちか分からないものも続いている。
 * 記録の更新停止で待機に戻すときも、後から届く許可通知を要求元と照合できるようにする
 */
export function outlives(w, input) {
  if (input.hook_event_name === 'Stop' && input.stalled) return w.quiet && Boolean(w.actor)
  return input.hook_event_name === 'UserPromptSubmit' && (w.actor === null ? /^\s*<task-notification>/.test(input.prompt ?? '') : w.actor !== '')
}

/**
 * 完了すると、本人の入力が無くても本体の手番が再開される、バックグラウンドの作業の種類（Stop の入力の `background_tasks` の `type`）。
 * `shell` と `monitor` は、`tail -f` のように終わらないものがあるので入れない。
 * 実物で確かめていない種類（`teammate`、`cloud session`、`MCP task`）も入れない（終わりの通知が出ないより、早く出るほうがよい）
 */
const RESUMES_TURN = ['subagent', 'workflow']

const resumesTurn = (task) => task?.status === 'running' && RESUMES_TURN.includes(task.type)
/** バックグラウンドの作業の完了を待って止まっただけか */
const awaitsBackground = ({ background_tasks: tasks }) => Array.isArray(tasks) && tasks.some(resumesTurn)

const SUBAGENT_STALE_MS = 15 * 60_000

function unfinished(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false
  if (meta.finished != null && meta.finished !== false) return false
  return ['agentType', 'description', 'model'].every((key) => meta[key] == null || typeof meta[key] === 'string')
}

/** 未完了の記録の最新の更新時刻を調べる。再確認のため、全件の完了と読み取り失敗を区別する */
function lastActivity(path) {
  const result = { latest: null, unreadable: false }
  if (typeof path !== 'string' || !path.endsWith('.jsonl')) return result
  const dir = join(path.slice(0, -'.jsonl'.length), 'subagents')
  let names
  try {
    names = readdirSync(dir)
  } catch {
    return { latest: null, unreadable: true }
  }
  for (const name of names) {
    if (!name.endsWith('.meta.json')) continue
    try {
      const file = join(dir, name)
      if (!unfinished(JSON.parse(readFileSync(file, 'utf8')))) continue
      const log = file.slice(0, -'.meta.json'.length) + '.jsonl'
      const { mtimeMs } = statSync(existsSync(log) ? log : file)
      if (result.latest === null || mtimeMs > result.latest) result.latest = mtimeMs
    } catch {
      // 書きかけの記録があってもほかの記録を調べる
      result.unreadable = true
    }
  }
  return result
}

/** ちょうど15分ならまだ実行中。最初に15分を超えるミリ秒で再判定する */
function normalize(input, now = Date.now()) {
  if (input?.hook_event_name !== 'Stop' || actorOf(input) || !awaitsBackground(input)) return input
  const { latest, unreadable } = lastActivity(input.transcript_path)
  const checkAt = latest === null ? null : Math.floor(latest + SUBAGENT_STALE_MS) + 1
  return { ...input, checkAt, retryActivity: latest === null && unreadable, stalled: checkAt !== null && now >= checkAt }
}

/** フックの入力が表す出来事の名前。送らないものは null。`waiting` は lib.mjs の commonEventFor と同じ。 */
export function eventFor(input, waiting) {
  switch (input?.hook_event_name) {
    case 'Notification':
      if (WAITING.includes(input.notification_type)) return 'wait'
      return answeredBy(waiting, input).length > 0 ? 'resume' : null
    case 'PermissionRequest':
      return 'request'
    case 'PostToolUseFailure':
    case 'PostToolBatch':
      // 承認したツールが失敗で終わったときも、断ったときも、本人は答えている
      return answeredBy(waiting, input).length > 0 ? 'resume' : null
    case 'StopFailure':
      // API のエラーで手番が終わった。Stop は届かない
      return 'fail'
    case 'Stop':
      if (!awaitsBackground(input)) return commonEventFor(input, waiting)
      // 記録の更新が途絶えても、本人の返事を待っている間は待ちを消さない
      return input.stalled && !waiting?.some(asking) ? 'stop' : null
    default:
      return commonEventFor(input, waiting)
  }
}

/** 許可の通知の文面（2.1.358）。許可を求めた時点では、通知の文面がまだ届いていない */
const PERMISSION_MESSAGE = 'Claude needs your permission'

/** 通知の本文。確認待ちでは通知の文面、手番の終わりでは最後の発言、失敗では画面に出たエラー。 */
export function messageFor(input, event) {
  if (event === 'request') return PERMISSION_MESSAGE
  if (event === 'wait') return input.message
  if (event === 'fail') return input.last_assistant_message || input.error_details || input.error
  // 本人以外が止めた手番では、止めた理由が届く
  return input.last_assistant_message || (input.hook_event_name === 'Interrupt' && !stoppedByUser(input) ? input.reason : null)
}

function isPrompt(entry) {
  if (entry?.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false
  // バックグラウンドの作業の完了通知なども user として記録される。本人の入力だけを数える
  if (entry.origin?.kind ? entry.origin.kind !== 'human' : entry.promptSource === 'system') return false
  const content = entry.message?.content
  if (typeof content === 'string') return true
  return Array.isArray(content) && !content.some((block) => block?.type === 'tool_result')
}

/** 本人が最後に入力した時刻（ミリ秒）。読めなければ null。 */
export function turnStartedAt(transcriptPath) {
  for (const entry of entriesFromEnd(transcriptPath)) {
    if (!isPrompt(entry)) continue
    const at = Date.parse(entry.timestamp)
    return Number.isNaN(at) ? null : at
  }
  return null
}

/** 手番にかかった秒数。本人が止めたときと記録の更新が途絶えたときは 0（通知しない）。分からなければ null。 */
export function turnSeconds(input, now) {
  if (stoppedByUser(input) || input.stalled) return 0
  return secondsSince(turnStartedAt(input.transcript_path), now)
}

/** このセッションのファイル。無ければ null。 */
export function findSession(sessionId, dir) {
  return readSessions(dir).sessions.find((s) => s.sessionId === sessionId) ?? null
}

/** 通知をタップしたときに開く URL。Remote Control につながっていなければ null。 */
const bridgeUrl = (id) => (id ? `https://claude.ai/code/${id}` : null)
export const sessionUrl = (env) => bridgeUrl(env.CLAUDE_CODE_BRIDGE_SESSION_ID)

/** エージェントの定義。項目の意味は index.mjs にある。 */
export const claude = {
  id: 'claude',
  command: 'claude',
  sessionEnv: 'CLAUDE_CODE_SESSION_ID',
  normalize,
  hasSessionList: (where) => sessionDirs(where).length > 0,
  recheck(input) {
    if (input.checkAt == null || input.hook_event_name !== 'Stop' || actorOf(input)) return null
    const { session_id, cwd, transcript_path, hook_event_name, background_tasks } = input
    const tasks = background_tasks.filter(resumesTurn).map(({ type, status }) => ({ type, status }))
    return { session_id, cwd, transcript_path, hook_event_name, background_tasks: tasks }
  },
  eventFor,
  waitingFor,
  announces,
  answeredBy,
  outlives,
  messageFor,
  turnSeconds,
  url: sessionUrl,
  hurried: () => false,
  open(input, _event, where) {
    rememberConfigDir(where)
    const session = findSession(input.session_id, sessionsDir(where))
    // `claude -p` や Agent SDK のような、人が向き合っていないセッションは知らせない。
    // 起動のしかたは `sdk-cli`、`sdk-ts` のように届く。バックグラウンドのセッション（kind が bg）は、本人の答えを待つので知らせる
    const entrypoint = session?.entrypoint ?? where.env.CLAUDE_CODE_ENTRYPOINT ?? ''
    // Remote Control につながっているセッション（スマホから始めたものを含む）は、起動のしかたが何であっても、本人が向き合っている
    const url = sessionUrl(where.env) ?? bridgeUrl(session?.bridgeSessionId)
    return entrypoint.startsWith('sdk') && !url ? false : { name: session?.name ?? null, url }
  },
  aliveSessionIds: aliveIn,
}
