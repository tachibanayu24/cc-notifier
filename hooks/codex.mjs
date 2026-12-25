// Codex のフックの入力を、バックエンドへ送る出来事に直す部品。
//
// Claude Code と違うところだけを置く。
// - 確認待ちは、Notification ではなく PermissionRequest で届く
// - 本人が手番を止めると、Stop ではなく Interrupt が届く
// - 動いているセッションの一覧をファイルに残さないので、フックが自分で書く

import { execFileSync } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { aliveSessionIds, eventFor, readTail } from './lib.mjs'

const HEAD_BYTES = 1_000_000
const PARENTS = 6

/** フックの入力が表す出来事の名前。送らないものは null。`waiting` は lib.mjs の eventFor と同じ。 */
export function codexEventFor(input, waiting) {
  switch (input?.hook_event_name) {
    case 'PermissionRequest':
      return 'wait'
    case 'Interrupt':
      return 'stop'
    case 'Notification':
      return null
    default:
      return eventFor(input, waiting)
  }
}

/** 許可を待っているツールの名前。 */
export const codexWaitingTool = (input) => (typeof input?.tool_name === 'string' ? input.tool_name : '')

/** 通知の本文にする、許可を求めている理由。無ければ、実行しようとしているコマンドかツールの名前。 */
export function permissionMessage(input) {
  const { description, command } = input?.tool_input ?? {}
  return [description, command, input?.tool_name].find((v) => typeof v === 'string' && v.trim()) ?? null
}

/**
 * この手番が始まった時刻（ミリ秒）。分からなければ null。
 * 手番の途中に足した入力では変わらない。
 */
export function codexTurnStartedAt(transcriptPath, turnId) {
  const lines = readTail(transcriptPath)?.split('\n') ?? []
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"task_started"')) continue
    let payload
    try {
      payload = JSON.parse(lines[i]).payload
    } catch {
      continue
    }
    if (payload?.type !== 'task_started' || (turnId && payload.turn_id !== turnId)) continue
    return Number.isFinite(payload.started_at) ? payload.started_at * 1000 : null
  }
  return null
}

/** 手番にかかった秒数。本人が止めた手番は、本人が見ているので 0（通知しない）。分からなければ null。 */
export function codexTurnSeconds(input, now) {
  if (input.hook_event_name === 'Interrupt') return 0
  const started = codexTurnStartedAt(input.transcript_path, input.turn_id)
  return started === null ? null : Math.max(0, Math.round((now - started) / 1000))
}

/** `codex exec` のような、人が向き合っていないセッションか。記録の 1 行目にある、起動のしかたで見分ける。 */
export function isHeadless(transcriptPath) {
  try {
    const fd = openSync(transcriptPath, 'r')
    try {
      const buffer = Buffer.alloc(HEAD_BYTES)
      const text = buffer.toString('utf8', 0, readSync(fd, buffer, 0, HEAD_BYTES, 0))
      return JSON.parse(text.split('\n', 1)[0]).payload?.source === 'exec'
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

function ps(pid) {
  const out = execFileSync('/bin/ps', ['-o', 'ppid=,lstart=,comm=', '-p', String(pid)], {
    encoding: 'utf8',
    timeout: 2000,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { TZ: 'UTC', LC_ALL: 'C' },
  })
  const found = /^\s*(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+?)\s*$/.exec(out)
  return found ? { ppid: Number(found[1]), procStart: found[2], command: basename(found[3]) } : null
}

/** フックを起動した Codex のプロセス。親をたどって探す。見つからなければ null。 */
export function codexProcess(pid = process.ppid, ask = ps) {
  try {
    for (let i = 0; i < PARENTS && pid > 1; i++) {
      const found = ask(pid)
      if (!found) return null
      if (found.command === 'codex') return { pid, procStart: found.procStart }
      pid = found.ppid
    }
  } catch {
    // 聞けなければ、分からないとする
  }
  return null
}

const readNames = (dir) => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json'))
  } catch {
    return []
  }
}

/** 動いているセッションとして書き残す。形は Claude Code のセッションのファイルに合わせる。 */
export function remember(dir, sessionId, found = codexProcess()) {
  if (!found) return
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${sessionId}.json`)
  // 同時に動くほかのフックに、書きかけを読ませない
  writeFileSync(`${path}.${process.pid}`, JSON.stringify({ sessionId, ...found }))
  renameSync(`${path}.${process.pid}`, path)
}

export function forget(dir, sessionId) {
  rmSync(join(dir, `${sessionId}.json`), { force: true })
}

/** このマシンで生きている Codex のセッションの ID。分からなければ null。落ちたセッションのファイルは捨てる。 */
export function aliveCodexSessionIds(dir, processStarts) {
  const names = readNames(dir)
  if (names.length === 0) return []
  const alive = aliveSessionIds(dir, processStarts)
  if (alive) for (const name of names) if (!alive.includes(basename(name, '.json'))) rmSync(join(dir, name), { force: true })
  return alive
}
