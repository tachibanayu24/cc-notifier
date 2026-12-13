#!/usr/bin/env node
// Claude Code のフックから呼ばれ、セッションに起きたことを cc-notifier のバックエンドへ送る。
//
// 設定は ~/.config/cc-notifier/env（CC_NOTIFIER_BACKEND_URL、CC_NOTIFIER_SHARED_SECRET、
// 任意で CC_NOTIFIER_MACHINE）。無いマシンでは何もしない。
// フックが失敗するとセッションの邪魔になるので、何が起きても黙って成功で終わる。

import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { aliveSessionIds, buildEvent, eventFor, findSession, loadConfig, workspaceTitle } from './lib.mjs'

const home = process.env.HOME || homedir()
const CONFIG = process.env.CC_NOTIFIER_ENV || join(home, '.config/cc-notifier/env')
const SESSIONS = join(home, '.claude/sessions')
// 確認待ちのセッションの目印。ツールが動くたびにバックエンドへ送らずに済ませるために手元に置く
const WAITING = join(home, '.cache/cc-notifier/waiting')

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function main() {
  const input = await readStdin()
  if (typeof input?.session_id !== 'string' || !/^[\w-]+$/.test(input.session_id)) return
  const marker = join(WAITING, input.session_id)
  const event = eventFor(input, existsSync(marker))
  if (!event) return

  const config = loadConfig(CONFIG)
  if (!config?.CC_NOTIFIER_BACKEND_URL || !config.CC_NOTIFIER_SHARED_SECRET) return

  // `claude -p` のような、人が向き合っていないセッションは知らせない
  const session = findSession(input.session_id, SESSIONS)
  if (session && session.kind && session.kind !== 'interactive') return

  if (event === 'wait') {
    mkdirSync(WAITING, { recursive: true })
    writeFileSync(marker, '')
  } else {
    rmSync(marker, { force: true })
  }

  const body = buildEvent(event, input, {
    env: process.env,
    config,
    now: Date.now(),
    session,
    workspace: workspaceTitle(process.env),
    alive: aliveSessionIds(SESSIONS),
  })
  await fetch(`${config.CC_NOTIFIER_BACKEND_URL.replace(/\/+$/, '')}/v1/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.CC_NOTIFIER_SHARED_SECRET}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  })
}

main().catch(() => {}).finally(() => process.exit(0))
