#!/usr/bin/env node
// Claude Code と Codex のフックから呼ばれ、セッションに起きたことを cc-notifier のバックエンドへ送る。
//   cc-notifier-hook.mjs          Claude Code
//   cc-notifier-hook.mjs codex    Codex
//
// 設定は ~/.config/cc-notifier/env（CC_NOTIFIER_BACKEND_URL、CC_NOTIFIER_SHARED_SECRET、
// 任意で CC_NOTIFIER_MACHINE）。無いマシンでは何もしない。
// フックが失敗するとセッションの邪魔になるので、何が起きても黙って成功で終わる。

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  aliveCodexSessionIds, codexEventFor, codexTurnSeconds, codexWaitingTool, forget, isHeadless, permissionMessage, remember,
} from './codex.mjs'
import {
  aliveSessionIds, buildEvent, eventFor, findSession, loadConfig, sessionUrl, turnSeconds, waitingTool, workspaceTitle,
} from './lib.mjs'

const home = process.env.HOME || homedir()
const CONFIG = process.env.CC_NOTIFIER_ENV || join(home, '.config/cc-notifier/env')
const SESSIONS = join(home, '.claude/sessions')
// 確認待ちのセッションの目印。中身は、許可を待っているツールの名前。
// ツールが動くたびにバックエンドへ送らずに済ませるために手元に置く
const WAITING = join(home, '.cache/cc-notifier/waiting')
// 動いている Codex のセッション。Codex は一覧を残さないので、このフックが書く
const CODEX_SESSIONS = join(home, '.cache/cc-notifier/codex-sessions')

// エージェントごとに違うところ。open は、送ってよいセッションならその情報を、送らないなら false を返す
const AGENTS = {
  claude: {
    eventFor,
    waitingTool,
    turnSeconds,
    message: (input) => input.message,
    url: () => sessionUrl(process.env),
    open(input) {
      // `claude -p` のような、人が向き合っていないセッションは知らせない
      const session = findSession(input.session_id, SESSIONS)
      return session?.kind && session.kind !== 'interactive' ? false : session
    },
  },
  codex: {
    eventFor: codexEventFor,
    waitingTool: codexWaitingTool,
    turnSeconds: codexTurnSeconds,
    message: permissionMessage,
    // 開ける先が無い。Claude Code から起動されると環境変数を引き継ぐので、それも使わない
    url: () => null,
    open(input, event) {
      if (isHeadless(input.transcript_path)) return false
      if (event === 'end') forget(CODEX_SESSIONS, input.session_id)
      else remember(CODEX_SESSIONS, input.session_id)
      return null
    },
  },
}

/** このマシンで生きている、両方のエージェントのセッション。片方でも分からなければ null */
function aliveIds() {
  const claude = aliveSessionIds(SESSIONS)
  const codex = aliveCodexSessionIds(CODEX_SESSIONS)
  return claude && codex && [...claude, ...codex]
}

function readMarker(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function main() {
  const agent = AGENTS[process.argv[2] ?? 'claude']
  const input = await readStdin()
  if (typeof input?.session_id !== 'string' || !/^[\w-]+$/.test(input.session_id)) return
  const marker = join(WAITING, input.session_id)
  const event = agent.eventFor(input, readMarker(marker))
  if (!event) return

  const config = loadConfig(CONFIG)
  if (!config?.CC_NOTIFIER_BACKEND_URL || !config.CC_NOTIFIER_SHARED_SECRET) return

  const session = agent.open(input, event)
  if (session === false) return

  if (event === 'wait') {
    mkdirSync(WAITING, { recursive: true })
    writeFileSync(marker, agent.waitingTool(input))
  } else if (event !== 'resume') {
    rmSync(marker, { force: true })
  }

  const body = buildEvent(event, input, {
    env: process.env,
    config,
    session,
    // セッションの終わりは、終了の処理に間に合うように、cmux に聞かずにすぐ送る
    workspace: event === 'end' ? null : workspaceTitle(process.env),
    alive: aliveIds(),
    message: agent.message(input),
    seconds: event === 'stop' ? agent.turnSeconds(input, Date.now()) : null,
    url: agent.url(),
  })
  const res = await fetch(`${config.CC_NOTIFIER_BACKEND_URL.replace(/\/+$/, '')}/v1/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.CC_NOTIFIER_SHARED_SECRET}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  })
  // 再開は、届いてから目印を消す。届かなければ、次のツールの実行でもう一度送る
  if (event === 'resume' && res.ok) rmSync(marker, { force: true })
}

main().catch(() => {}).finally(() => process.exit(0))
