#!/usr/bin/env node
// エージェント（Claude Code、Codex、Antigravity）のフックから呼ばれ、セッションに起きたことを agent-notifier のバックエンドへ送る。
//   agent-notifier-hook.mjs <エージェント>    claude（省いたときも）、codex、agy。一覧は agents/index.mjs
//   agent-notifier-hook.mjs codex <JSON>     Codex の `notify` から呼ばれたとき。JSON は Codex が最後の引数に足す
//
// 設定は ~/.config/agent-notifier/env（AGENT_NOTIFIER_BACKEND_URL、AGENT_NOTIFIER_SHARED_SECRET、
// 任意で AGENT_NOTIFIER_MACHINE）。無いマシンでは何もしない。
// フックが失敗するとセッションの邪魔になるので、何が起きても黙って成功で終わる。

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { AGENTS, aliveSessionIds } from './agents/index.mjs'
import { afterAnswer, afterTurn } from './decide.mjs'
import { RETRIES, actorOf, addWaiting, announceWaiting, answered, backendUrl, dropWaiting, buildEvent, clearWaiting, clearWaitingExcept, clipMessage, inheritCache, loadConfig, machineCache, machineName, readWaiting, removeIfEmpty, sequence, setDeadline, stamp, stoppedByUser, takeWaiting, validSessionId, waitingDir, waitingRoot, workspaceTitle } from './lib.mjs'
import { lastTurn, recordTurn } from './turns.mjs'

// フック自体はすぐに終了する。再確認に必要な項目だけを標準入力で渡す
async function scheduleCheck(agent, input, at, where) {
  const tracked = agent.hasSessionList(where)
  const child = spawn(process.execPath, [process.argv[1], agent.id, '--recheck'], {
    detached: true, stdio: ['pipe', 'ignore', 'ignore'],
  })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  child.unref()
  await new Promise((resolve) => child.stdin.end(JSON.stringify({ input, at, tracked }), resolve))
}

const home = process.env.HOME || homedir()
const CONFIG = process.env.AGENT_NOTIFIER_ENV || join(home, '.config/agent-notifier/env')
const cache = join(home, '.cache/agent-notifier')
/** 本体の手番が止まったことを表す出来事 */
const STOPPED = ['stop', 'fail', 'end']
/** 再確認のプロセスが手番の交代を調べる間隔の上限（ミリ秒） */
const POLL_MS = 30_000
/** 書きかけの記録や生存一覧を読み直すまでの間隔（ミリ秒） */
const READ_RETRY_MS = [1000, 2000, 4000]

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * フックが始まってから、送る前の調べものを終えるまで（`prepare`）と、送り終えるまで（`send`）の長さの上限（ミリ秒）。
 * エージェントは、登録された期限（10 秒）でフックを打ち切る。`hurried` は、もっと早く（Codex は 3 秒で）打ち切られるフックの分
 */
const BUDGET = {
  usual: { prepare: 5000, send: 9000, timeouts: [4000, 3000] },
  hurried: { prepare: 1000, send: 2700, timeouts: [2000] },
}

/**
 * バックエンドへ送る。届かなかったとき（つながらない、5xx）は、`timeouts` の数だけ試す。
 * 同じ本文（同じ ID）で送るので、応答だけが失われたときは、バックエンドが重複として捨てる。
 * 確認待ちは、送れないと、本人が気づくまで次の出来事が起きない。
 * `deadline` を過ぎる送信はしない（打ち切られると、黙って成功で終わることも、目印を戻すこともできない）
 */
async function post(url, secret, body, timeouts, deadline) {
  let res = null
  for (const limit of timeouts) {
    const timeout = Math.min(limit, deadline - Date.now())
    if (timeout < 500) break
    try {
      res = await fetch(`${url}/v1/events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      })
      if (res.status < 500) return res
    } catch {
      res = null
    }
  }
  return res
}

function settings() {
  const config = loadConfig(CONFIG)
  const url = backendUrl(config)
  const machine = config && machineName(config)
  if (!url || !config.AGENT_NOTIFIER_SHARED_SECRET || !machine) return null
  return { config, url, where: { home, env: process.env, machine } }
}

async function main() {
  // フックが始まった時刻。出来事の時刻は、目印を変えたあとに取り直す
  const at = Date.now()
  const startedSeq = sequence()
  const agent = AGENTS[process.argv[2] ?? 'claude']
  if (!agent) return
  if (agent.recheck && process.argv[3] === '--recheck') return recheck(agent, await readStdin())
  // Codex の notify は、手番の記録を読むまでセッション ID が分からない
  const notified = agent.notified && process.argv.length > 3
  const early = notified ? settings() : null
  if (notified && !early) return
  const raw = notified ? agent.notified(JSON.parse(process.argv[3]), early.where) : await readStdin()
  received = raw
  const input = agent.normalize ? agent.normalize(raw, at) : raw
  if (!validSessionId(input?.session_id)) return
  const previous = join(cache, 'waiting', input.session_id)
  const root = waitingRoot(home, agent.id, input.session_id)
  const check = agent.recheck?.(input)
  // ほかのフックが確認の途中で目印を移動しても見落とさないように移動元から調べる
  if (!check && !existsSync(previous) && !existsSync(root) && !agent.eventFor(input, null)) return

  const target = early ?? settings()
  if (!target) return
  const marker = inheritCache(previous, waitingDir(target.where, agent.id, input.session_id))
  try {
    await handle(agent, input, target, marker, at, startedSeq, check)
  } finally {
    // 待ちが解けたあとのツールの実行で、毎回設定を読まずに済むようにする
    if (!existsSync(marker)) removeIfEmpty(root)
  }
}

/** 新しい手番が始まったら終了する。記録が更新されていたら、次の期限まで待ち直す */
async function recheck(agent, { input, at, tracked }) {
  const target = settings()
  if (!target || !validSessionId(input?.session_id)) return
  const { where } = target
  const turns = join(machineCache(where), 'turns', agent.id, input.session_id)
  const marker = waitingDir(where, agent.id, input.session_id)
  const current = () => {
    const last = lastTurn(turns)
    return last.event === 'background' && last.at === at
  }
  let activityRetries = 0
  let liveRetries = 0
  while (current()) {
    const checked = agent.normalize(input, Date.now())
    if (checked.checkAt == null) {
      if (!checked.retryActivity || activityRetries >= READ_RETRY_MS.length) return
      await sleep(READ_RETRY_MS[activityRetries++])
      continue
    }
    activityRetries = 0
    if (!checked.stalled) {
      // 記録の読み直しは期限だけでよい。手番が変わったら早めに終了する
      while (Date.now() < checked.checkAt && current()) await sleep(Math.min(POLL_MS, checked.checkAt - Date.now()))
      continue
    }
    const now = stamp()
    if (!current()) return
    const waiting = () => agent.eventFor(checked, readWaiting(marker)) !== 'stop'
    if (waiting()) {
      // 回答後に記録の更新時刻を調べ直す。長く待つときは本体の異常終了も確かめる
      let delay = 1000
      do {
        await sleep(delay)
        if (!current()) return
        if (delay === POLL_MS && agent.aliveSessionIds(where)?.includes(input.session_id) === false) return
        delay = Math.min(POLL_MS, delay * 2)
      } while (waiting())
      continue
    }
    setDeadline(now.at + BUDGET.usual.prepare)
    const session = agent.open(checked, 'stop', where, now.at)
    if (session === false) return
    const live = liveSessions(where)
    const ids = live.alive[agent.id]
    // 一覧が元から無いマシンを除き、本体が生きていると分かるまで stop を送らない
    tracked ||= agent.hasSessionList(where)
    if (!ids && tracked) {
      if (liveRetries >= READ_RETRY_MS.length) return
      await sleep(READ_RETRY_MS[liveRetries++])
      continue
    }
    if (ids && !ids.includes(input.session_id)) return
    return send(agent, checked, target, { session, next: { event: 'stop', ...now }, seconds: 0, at: now.at, live })
  }
}

async function handle(agent, input, target, marker, at, startedSeq, check) {
  const { where } = target
  const waiting = readWaiting(marker)
  const event = agent.eventFor(input, waiting)
  // すでに記録が古くても、確認待ちで stop を送れないときは再確認する
  if (!event && check) {
    if (agent.open(input, null, where, at) === false) return
    const turns = join(machineCache(where), 'turns', agent.id, input.session_id)
    recordTurn(turns, 'background', at)
    return scheduleCheck(agent, check, at, where)
  }
  if (!event) return
  // サブエージェントのフックも、親と同じ session_id で届く。サブエージェントが指示を受けた、終わった、失敗した、は
  // セッションの手番の始まりや終わりではない。本人に関係するのは、確認待ちとその答えだけ
  if (actorOf(input) !== '' && !['request', 'wait', 'resume'].includes(event)) return

  // セッションの終わりと、エージェントがすぐ打ち切るフックは、間に合うように、cmux に聞かずに短い期限で送る
  const hurried = event === 'end' || agent.hurried(input)
  const budget = hurried ? BUDGET.hurried : BUDGET.usual
  setDeadline(at + budget.prepare)

  // 確認待ちの本文は、目印に書くので先に作る。ほかの本文（会話記録を読むものがある）は、送ると決まってから作る
  let message = event === 'wait' || event === 'request' ? agent.messageFor(input, event) : null
  // 確認待ちの目印は、プロセスを調べる前に書く。並んで動く、ほかの待ちの答えのフックが、この待ちを見落とさないように
  let added = null
  let addedAt = null
  if (event === 'wait' || event === 'request') {
    // 許可を求めた時点で書いてある待ちの通知なら、その目印を、いま知らせたものにする（同じ許可の通知がまた届いたときも）。
    // 書き直せなかったら、ほかの通知のフックが先に書き直したか、答えが先に出た。ほかの待ちの通知かもしれないので、選び直す
    const find = () => (event === 'wait' ? (agent.announces?.(input, readWaiting(marker), at) ?? null) : null)
    let known = find()
    if (!known) added = addWaiting(marker, { ...agent.waitingFor(input), message: clipMessage(message) })
    for (let i = 0; known && !added && i < RETRIES; i++) {
      added = announceWaiting(marker, known)
      if (!added) known = find()
    }
    if (!added) return
    addedAt = stamp()
  }
  const cancel = () => added && dropWaiting(marker, added)

  const turnsRoot = join(machineCache(where), 'turns')
  const turns = inheritCache(join(cache, 'turns', input.session_id), join(turnsRoot, agent.id, input.session_id))
  const session = agent.open(input, event, where, at)
  if (session === false) return cancel()

  if (event === 'request') return
  if (event !== 'wait') message = agent.messageFor(input, event)
  // 目印を変えてから時刻を取り、そのあとで読み直して決める（理由は decide.mjs）
  let next
  if (event === 'wait') {
    // 目印を書く前に、待っている手番が終わっていた。止まったあとも続くのは、サブエージェントの待ちだけ
    const last = lastTurn(turns)
    const outlives = Boolean(agent.subagentsOutliveTurn) && actorOf(input) !== '' && last.event === 'stop'
    if (last.at > at && STOPPED.includes(last.event) && !outlives) return cancel()
    // 答えが先に出ていたら、外したフックが、そのあとの状態を送っている
    next = existsSync(added) ? { event, ...addedAt, message } : null
  } else if (event === 'resume') {
    const taken = takeWaiting(marker, waiting, input, agent.answeredBy ?? answered)
    const now = stamp()
    const last = lastTurn(turns)
    const stopped = STOPPED.includes(last.event)
    // 本体が止まってもサブエージェントの待ちが続くエージェントでは、答えが出てから待機に戻す
    const outlived = Boolean(agent.subagentsOutliveTurn) && last.event !== 'end'
    const decided = afterAnswer({ taken, left: readWaiting(marker) ?? [], idle: stopped && outlived, ended: stopped && !outlived && last.at > at })
    next = decided && { message, ...decided, ...now }
  } else {
    // 本人の次の入力まで続く確認待ち（答えを待たずに終わる質問）と、サブエージェントの確認待ちがあるあいだは、
    // 本体の手番が始まっても終わっても、確認待ちのままにする（手番の終わりを送ると、端末が確認待ちの通知を消す）
    const goesOn = ['prompt', 'stop', 'fail'].includes(event) && !stoppedByUser(input)
    const lasting = new Set(goesOn ? (waiting ?? []).filter((w) => (w.untilPrompt && event !== 'prompt') || (event !== 'fail' && agent.outlives?.(w, input))) : [])
    const keeps = (w) => lasting.has(w)
    // 終わりを `notify` で知らされる手番の終わりは、その手番が始まったすぐあとに起きたことにする
    // （知らせが遅れて、次の手番が始まったあとに動いても、次の手番の終わりと取り違えないように）
    const startedAt = input.started_at ? input.started_at + 1 : at
    // セッション終了時は同じマシンの全エージェントの古い記録を消す
    const roots = event === 'end' ? Object.keys(AGENTS).map((id) => join(turnsRoot, id)) : undefined
    recordTurn(turns, event, startedAt, roots)
    // 次の手番がもう始まっていたら、その手番でできた待ちを片付けない
    const last = lastTurn(turns)
    if (last.at > startedAt) clearWaitingExcept(marker, waiting?.filter((w) => w.at < last.at), keeps)
    else if (goesOn) clearWaitingExcept(marker, waiting, keeps)
    else clearWaiting(marker)
    const now = stamp()
    next = afterTurn({ event, before: waiting ?? [], left: readWaiting(marker) ?? [], keeps, startedAt, now: now.at, superseded: lastTurn(turns).at > startedAt, message })
    if (next) next.seq = next.at === now.at ? now.seq : startedSeq
  }
  if (!next) return

  // 確認待ちから待機に戻すだけのときは、完了を通知しない
  const seconds = event === 'stop' ? agent.turnSeconds(input, at) : 0
  const res = await send(agent, input, target, { session, next, seconds, hurried, at })
  // 再開や残った待ちが届かなかったら、目印を戻す。次のツールの実行でもう一度送る
  if (next.restore && !res?.ok) addWaiting(marker, next.restore)
}

const liveSessions = (where) => ({ aliveAt: Date.now(), alive: aliveSessionIds(where) })

async function send(agent, input, { config, url, where }, { session, next, seconds, hurried, at, live = liveSessions(where) }) {
  const budget = hurried ? BUDGET.hurried : BUDGET.usual
  const body = buildEvent(next.event, input, {
    agent,
    id: randomUUID(),
    at: next.at,
    seq: next.seq,
    env: process.env,
    config,
    name: session.name,
    url: session.url,
    workspace: hurried || session.detached ? null : workspaceTitle(process.env),
    ...live,
    message: next.message,
    seconds,
  })
  return post(url, config.AGENT_NOTIFIER_SHARED_SECRET, body, budget.timeouts, at + budget.send)
}

/** フックの入力。読めなかったときは null */
let received = null

main()
  .catch(() => {})
  .finally(() => {
    // 返事を待つエージェントには、送れたかどうかに関係なく、何も変えないという返事を返す
    const reply = AGENTS[process.argv[2] ?? 'claude']?.reply?.(received)
    if (reply) process.stdout.write(reply, () => process.exit(0))
    else process.exit(0)
  })
