import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  aliveCodexSessionIds, codexEventFor, codexProcess, codexTurnSeconds, isHeadless, permissionMessage, remember,
} from '../codex.mjs'

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'cc-notifier-hook.mjs')
const NOW = 1_800_000_000_000

let tmp
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cc-notifier-codex-'))
})

const meta = (source = 'cli') => ({ type: 'session_meta', payload: { id: 's1', source } })
const started = (turn_id, secondsAgo) => ({
  type: 'event_msg', payload: { type: 'task_started', turn_id, started_at: NOW / 1000 - secondsAgo },
})
function transcript(...entries) {
  const path = join(tmp, 'rollout.jsonl')
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  return path
}
const of = (hook_event_name, waiting = null, extra = {}) => codexEventFor({ hook_event_name, ...extra }, waiting)

test('フックの種類ごとに、送る出来事が決まる', () => {
  assert.equal(of('SessionStart', null, { source: 'startup' }), 'start')
  assert.equal(of('SessionStart', null, { source: 'compact' }), null)
  assert.equal(of('UserPromptSubmit'), 'prompt')
  assert.equal(of('PermissionRequest'), 'wait')
  assert.equal(of('Stop'), 'stop')
  assert.equal(of('Interrupt'), 'stop')
  assert.equal(of('SessionEnd'), 'end')
  assert.equal(of('SubagentStop'), null)
})

test('承認したツールが動いたら、再開とする', () => {
  assert.equal(of('PostToolUse', 'Bash', { tool_name: 'Bash' }), 'resume')
  assert.equal(of('PostToolUse', 'Bash', { tool_name: 'apply_patch' }), null)
  assert.equal(of('PostToolUse', null, { tool_name: 'Bash' }), null)
})

test('確認待ちの本文は、求めている理由、コマンド、ツールの名前の順に選ぶ', () => {
  assert.equal(permissionMessage({ tool_name: 'Bash', tool_input: { command: 'touch a', description: '作ってよいですか' } }), '作ってよいですか')
  assert.equal(permissionMessage({ tool_name: 'Bash', tool_input: { command: 'touch a' } }), 'touch a')
  assert.equal(permissionMessage({ tool_name: 'mcp__x__y', tool_input: {} }), 'mcp__x__y')
  assert.equal(permissionMessage({}), null)
})

test('手番の長さは、同じ手番の始まりから数える', () => {
  const transcript_path = transcript(meta(), started('t1', 900), started('t2', 300))
  assert.equal(codexTurnSeconds({ transcript_path, turn_id: 't1' }, NOW), 900)
  assert.equal(codexTurnSeconds({ transcript_path, turn_id: 't2' }, NOW), 300)
  assert.equal(codexTurnSeconds({ transcript_path, turn_id: 'none' }, NOW), null)
  assert.equal(codexTurnSeconds({ transcript_path: null }, NOW), null)
})

test('本人が止めた手番は、長くても通知しない', () => {
  const transcript_path = transcript(meta(), started('t1', 900))
  assert.equal(codexTurnSeconds({ hook_event_name: 'Interrupt', transcript_path, turn_id: 't1' }, NOW), 0)
})

test('codex exec を、人が向き合っていないセッションとして見分ける', () => {
  assert.equal(isHeadless(transcript(meta('exec'))), true)
  assert.equal(isHeadless(transcript(meta('cli'))), false)
  assert.equal(isHeadless(null), false)
})

test('フックを起動した Codex のプロセスを、親をたどって探す', () => {
  const tree = {
    30: { ppid: 20, procStart: 'x', command: 'sh' },
    20: { ppid: 10, procStart: 'Fri Dec 25 00:15:20 2026', command: 'codex' },
  }
  assert.deepEqual(codexProcess(30, (pid) => tree[pid] ?? null), { pid: 20, procStart: 'Fri Dec 25 00:15:20 2026' })
  assert.equal(codexProcess(99, (pid) => tree[pid] ?? null), null)
  assert.equal(codexProcess(30, () => { throw new Error('no ps') }), null)
})

test('生きているセッションだけを返し、落ちたセッションのファイルは捨てる', () => {
  const dir = join(tmp, 'sessions')
  assert.deepEqual(aliveCodexSessionIds(dir), [])
  remember(dir, 'live', { pid: 1, procStart: 'Fri Dec 25 00:15:20 2026' })
  remember(dir, 'dead', { pid: 2, procStart: 'Fri Dec 25 00:15:20 2026' })
  assert.deepEqual(aliveCodexSessionIds(dir, () => new Map([[1, null]])), ['live'])
  assert.deepEqual(readdirSync(dir), ['live.json'])
})

// ---- 実際にフックを動かす ----

async function setup(t) {
  const received = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      received.push(JSON.parse(body))
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  mkdirSync(join(tmp, '.config/cc-notifier'), { recursive: true })
  writeFileSync(
    join(tmp, '.config/cc-notifier/env'),
    `CC_NOTIFIER_BACKEND_URL=http://127.0.0.1:${server.address().port}\nCC_NOTIFIER_SHARED_SECRET=s\nCC_NOTIFIER_MACHINE=m\n`,
  )
  mkdirSync(join(tmp, '.claude/sessions'), { recursive: true })
  // codex という名前のプロセスからフックを起動する
  const codex = join(tmp, 'codex')
  copyFileSync(process.execPath, codex)
  chmodSync(codex, 0o755)
  const launcher = join(tmp, 'launcher.mjs')
  writeFileSync(launcher, `import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
for (const input of JSON.parse(readFileSync(0, 'utf8'))) {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(HOOK)}, 'codex'], { input: JSON.stringify(input) })
  if (r.status !== 0 || r.stdout.length) process.exit(1)
}
`)
  const run = (inputs, env = {}) => new Promise((resolve) => {
    const child = spawn(codex, [launcher], { env: { HOME: tmp, PATH: '/usr/bin:/bin', ...env } })
    child.on('close', resolve)
    child.stdin.end(JSON.stringify(inputs))
  })
  return { received, run }
}

test('始まりから終わりまでを送り、動いているあいだだけ一覧に載せる', async (t) => {
  const { received, run } = await setup(t)
  const base = { session_id: 's1', cwd: '/x', transcript_path: transcript(meta()), turn_id: 't1' }
  const code = await run([
    { ...base, hook_event_name: 'SessionStart', source: 'startup' },
    { ...base, hook_event_name: 'UserPromptSubmit' },
    { ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'touch a' } },
    { ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash' },
    { ...base, hook_event_name: 'Stop', last_assistant_message: '終わりました' },
    { ...base, hook_event_name: 'SessionEnd' },
  ], { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01X' })
  assert.equal(code, 0)
  assert.deepEqual(received.map((b) => b.event), ['start', 'prompt', 'wait', 'resume', 'stop', 'end'])
  assert.deepEqual(received.map((b) => b.alive), [['s1'], ['s1'], ['s1'], ['s1'], ['s1'], []])
  assert.equal(received[2].message, 'touch a')
  assert.equal(received[4].message, '終わりました')
  // 起動した側の Claude Code のセッションを開かせない
  assert.ok(received.every((b) => b.url === null))
  assert.ok(!existsSync(join(tmp, '.cache/cc-notifier/codex-sessions/s1.json')))
})

test('codex exec は送らない', async (t) => {
  const { received, run } = await setup(t)
  const base = { session_id: 's1', cwd: '/x', transcript_path: transcript(meta('exec')) }
  assert.equal(await run([{ ...base, hook_event_name: 'SessionStart' }, { ...base, hook_event_name: 'Stop' }]), 0)
  assert.equal(received.length, 0)
})

test('Claude Code の出来事にも、動いている Codex のセッションを付ける', async (t) => {
  const { received, run } = await setup(t)
  await run([{ session_id: 's1', cwd: '/x', transcript_path: transcript(meta()), hook_event_name: 'SessionStart' }])
  const path = join(tmp, '.cache/cc-notifier/codex-sessions/s1.json')
  // 起動したものは終わっているので、このテストのプロセスに書き換えて、動いていることにする
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), pid: process.pid, procStart: '' }))
  await new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { HOME: tmp, PATH: '/usr/bin:/bin' } })
    child.on('close', resolve)
    child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'c1', cwd: '/x' }))
  })
  assert.deepEqual(received.at(-1).alive, ['s1'])
})
