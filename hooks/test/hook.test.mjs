import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  aliveSessionIds, buildEvent, eventFor, findSession, loadConfig, sessionUrl, turnSeconds, turnStartedAt, waitingTool, workspaceTitle,
} from '../lib.mjs'

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'cc-notifier-hook.mjs')
const NOW = 1_800_000_000_000
const iso = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString()

let tmp
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'cc-notifier-'))
})

const prompt = (secondsAgo, extra = {}) => ({
  type: 'user', timestamp: iso(secondsAgo), message: { content: 'やって' }, origin: { kind: 'human' }, ...extra,
})
const toolResult = (secondsAgo) => ({
  type: 'user',
  timestamp: iso(secondsAgo),
  message: { content: [{ type: 'tool_result', content: 'ok' }] },
})
function transcript(...entries) {
  const path = join(tmp, 't.jsonl')
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  return path
}

test('フックの種類ごとに、送る出来事が決まる', () => {
  assert.equal(eventFor({ hook_event_name: 'SessionStart', source: 'startup' }, null), 'start')
  assert.equal(eventFor({ hook_event_name: 'UserPromptSubmit' }, null), 'prompt')
  assert.equal(eventFor({ hook_event_name: 'Stop' }, null), 'stop')
  assert.equal(eventFor({ hook_event_name: 'SessionEnd' }, null), 'end')
  assert.equal(eventFor({ hook_event_name: 'PreToolUse' }, null), null)
  assert.equal(eventFor(null, null), null)
})

test('圧縮のあとの再開は、セッションの開始として扱わない', () => {
  assert.equal(eventFor({ hook_event_name: 'SessionStart', source: 'compact' }, null), null)
})

test('許可と質問の待ちだけを確認待ちとして送り、入力が無いだけの通知は送らない', () => {
  const of = (notification_type) => eventFor({ hook_event_name: 'Notification', notification_type }, null)
  assert.equal(of('permission_prompt'), 'wait')
  assert.equal(of('elicitation_dialog'), 'wait')
  assert.equal(of('idle_prompt'), null)
})

test('ツールの実行は、確認待ちのあとだけ再開として送る', () => {
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, ''), 'resume')
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, null), null)
})

test('許可を待っているツールが分かるときは、そのツールが動いたときだけ再開とする', () => {
  // 並列のツールやサブエージェントのツールが終わっただけでは、本人が答えたことにならない
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Read' }, 'Bash'), null)
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, 'Bash'), 'resume')
})

test('通知の文面から、許可を待っているツールの名前を読む', () => {
  assert.equal(waitingTool({ message: 'Claude needs your permission to use Bash' }), 'Bash')
  assert.equal(waitingTool({ message: 'Claude needs your permission to use mcp__x__y.' }), 'mcp__x__y')
  assert.equal(waitingTool({ message: 'Claude is waiting for your input' }), '')
  assert.equal(waitingTool({}), '')
})

test('手番の始まりは、本人の最後の入力の時刻', () => {
  assert.equal(turnStartedAt(transcript(prompt(900), prompt(600), toolResult(5))), NOW - 600_000)
})

test('バックグラウンドの作業の完了など、本人のものでない入力は、手番の始まりにしない', () => {
  const notice = prompt(10, { origin: { kind: 'task-notification' }, promptSource: 'system' })
  assert.equal(turnStartedAt(transcript(prompt(1200), toolResult(30), notice)), NOW - 1_200_000)
})

test('入力の出どころが記録されていなくても、文字で届いた入力は本人のものとして扱う', () => {
  assert.equal(turnStartedAt(transcript(prompt(600, { origin: undefined }))), NOW - 600_000)
})

test('圧縮の要約と、内部の入力は、手番の始まりにしない', () => {
  const path = transcript(prompt(600), prompt(30, { isCompactSummary: true }), prompt(10, { isMeta: true }))
  assert.equal(turnStartedAt(path), NOW - 600_000)
})

test('読めない記録からは、手番の始まりが分からない', () => {
  assert.equal(turnStartedAt('/nonexistent'), null)
  assert.equal(turnStartedAt(transcript(toolResult(5))), null)
})

function sessionsDir(...sessions) {
  const dir = join(tmp, 'sessions')
  mkdirSync(dir, { recursive: true })
  sessions.forEach((s, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify(s)))
  writeFileSync(join(dir, 'broken.json'), 'not json')
  return dir
}

test('セッションのファイルから、名前と種類が取れる', () => {
  const dir = sessionsDir({ sessionId: 'a', name: '通知の実装', kind: 'interactive' }, { sessionId: 'b', name: '別' })
  assert.equal(findSession('a', dir).name, '通知の実装')
  assert.equal(findSession('zzz', dir), null)
  assert.equal(findSession('a', '/nonexistent'), null)
})

function cleanSessionsDir(...sessions) {
  const dir = join(tmp, 'clean-sessions')
  mkdirSync(dir, { recursive: true })
  sessions.forEach((s, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify(s)))
  return dir
}

test('生きているプロセスのセッションだけを数える', () => {
  const dir = cleanSessionsDir({ sessionId: 'a', pid: 1 }, { sessionId: 'b', pid: 2 }, { pid: 1 })
  assert.deepEqual(aliveSessionIds(dir, () => new Map([[1, null]])), ['a'])
})

test('同じ番号を別のプロセスが使い回していたら、生きているとは数えない', () => {
  const dir = cleanSessionsDir(
    { sessionId: 'a', pid: 1, procStart: 'Sun Dec 13 03:36:34 2026' },
    { sessionId: 'b', pid: 2, procStart: 'Sun Dec 13 03:36:34 2026' },
  )
  const starts = () => new Map([[1, Date.parse('2026-12-13T03:36:35Z')], [2, Date.parse('2026-12-13T09:00:00Z')]])
  assert.deepEqual(aliveSessionIds(dir, starts), ['a'])
})

test('読めないファイルがあるときは、生きているセッションが分からないとする', () => {
  // 書き換えの途中を読んだだけかもしれない。分かった分だけを送ると、動いているセッションが消される
  assert.equal(aliveSessionIds(sessionsDir({ sessionId: 'a', pid: 1 }), () => new Map([[1, null]])), null)
  assert.equal(aliveSessionIds('/nonexistent', () => new Map()), null)
})

test('cmux のワークスペースの名前を題に使う', () => {
  const run = () => JSON.stringify({ workspaces: [{ id: 'A', title: 'Private' }, { id: 'B', title: 'Factory kitting' }] })
  assert.equal(workspaceTitle({ CMUX_WORKSPACE_ID: 'B' }, run), 'Factory kitting')
  assert.equal(workspaceTitle({ CMUX_WORKSPACE_ID: 'Z' }, run), null)
  assert.equal(workspaceTitle({}, run), null)
  assert.equal(workspaceTitle({ CMUX_WORKSPACE_ID: 'B' }, () => { throw new Error('no cmux') }), null)
})

test('設定は KEY=値 の行から読み、引用符を外す', () => {
  const path = join(tmp, 'env')
  writeFileSync(path, '# comment\nCC_NOTIFIER_BACKEND_URL="https://example.test"\nCC_NOTIFIER_SHARED_SECRET=abc\n')
  assert.deepEqual(loadConfig(path), { CC_NOTIFIER_BACKEND_URL: 'https://example.test', CC_NOTIFIER_SHARED_SECRET: 'abc' })
  assert.equal(loadConfig('/nonexistent'), null)
})

test('手番の終わりには、かかった秒数、最後の発言、開く先を付ける', () => {
  const input = {
    session_id: 's1', cwd: '/x/factory', transcript_path: transcript(prompt(600)), last_assistant_message: '終わりました',
  }
  const env = { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01X' }
  const got = buildEvent('stop', input, {
    env,
    config: { CC_NOTIFIER_MACHINE: 'MacBook' },
    seconds: turnSeconds(input, NOW),
    url: sessionUrl(env),
    session: { name: '通知の実装' },
    workspace: 'Factory kitting',
    alive: ['s1'],
  })
  assert.deepEqual(got, {
    machine: 'MacBook', session_id: 's1', event: 'stop', cwd: '/x/factory', workspace: 'Factory kitting',
    name: '通知の実装', url: 'https://claude.ai/code/session_01X', message: '終わりました', turn_seconds: 600, alive: ['s1'],
  })
})

test('Remote Control につながっていなければ、開く先を付けない', () => {
  const got = buildEvent('wait', { session_id: 's1', cwd: '/x' }, {
    env: {}, config: { CC_NOTIFIER_MACHINE: 'm' }, session: null, workspace: null, alive: [],
    message: '許可が要ります', seconds: null, url: sessionUrl({}),
  })
  assert.equal(got.url, null)
  assert.equal(got.name, null)
  assert.equal(got.message, '許可が要ります')
  assert.equal(got.turn_seconds, null)
})

// ---- 実際にフックを動かす ----

function receiver() {
  const received = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
      res.end('{}')
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, port: server.address().port })))
}

function runHook(input, home, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK], { env: { HOME: home, PATH: '/usr/bin:/bin', ...extraEnv } })
    let stdout = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.on('close', (code) => resolve({ code, stdout }))
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input))
  })
}

function configure(home, url) {
  mkdirSync(join(home, '.config/cc-notifier'), { recursive: true })
  writeFileSync(join(home, '.config/cc-notifier/env'), `CC_NOTIFIER_BACKEND_URL=${url}\nCC_NOTIFIER_SHARED_SECRET=s3cret\nCC_NOTIFIER_MACHINE=MacBook\n`)
}

test('手番の終わりを、設定にあるバックエンドへ送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}/`)
  const done = await runHook(
    { hook_event_name: 'Stop', session_id: 's1', cwd: '/x/factory', transcript_path: '/nonexistent', last_assistant_message: '終わり' },
    tmp,
    { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01X' },
  )
  assert.deepEqual(done, { code: 0, stdout: '' })
  assert.equal(received.length, 1)
  assert.equal(received[0].path, '/v1/events')
  assert.equal(received[0].auth, 'Bearer s3cret')
  assert.equal(received[0].body.event, 'stop')
  assert.equal(received[0].body.machine, 'MacBook')
  assert.equal(received[0].body.url, 'https://claude.ai/code/session_01X')
})

test('確認待ちのあとのツールの実行だけが、再開として届く', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const post = { hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x' }
  await runHook(post, tmp)
  assert.equal(received.length, 0)
  await runHook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's1', cwd: '/x', message: 'm' }, tmp)
  await runHook(post, tmp)
  await runHook(post, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['wait', 'resume'])
  assert.equal(existsSync(join(tmp, '.cache/cc-notifier/waiting/s1')), false)
})

test('再開を送れなかったら、次のツールの実行でもう一度送る', async (t) => {
  let fail = true
  const events = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const event = JSON.parse(body).event
      if (event === 'resume' && fail) {
        res.statusCode = 500
      } else {
        events.push(event)
      }
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${server.address().port}`)
  const post = { hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x', tool_name: 'Bash' }
  await runHook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's1', cwd: '/x', message: 'Claude needs your permission to use Bash' }, tmp)
  await runHook(post, tmp)
  fail = false
  await runHook({ ...post, tool_name: 'Read' }, tmp)
  await runHook(post, tmp)
  assert.deepEqual(events, ['wait', 'resume'])
})

test('セッションの終わりは、ワークスペースの名前を聞かずにすぐ送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const slow = join(tmp, 'cmux')
  writeFileSync(slow, '#!/bin/sh\nsleep 2\n', { mode: 0o755 })
  const started = Date.now()
  await runHook({ hook_event_name: 'SessionEnd', session_id: 's1', cwd: '/x' }, tmp, { CMUX_WORKSPACE_ID: 'A', CMUX_BUNDLED_CLI_PATH: slow })
  assert.equal(received[0].body.event, 'end')
  assert.ok(Date.now() - started < 1500)
})

test('人が向き合っていないセッションは送らない', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  mkdirSync(join(tmp, '.claude/sessions'), { recursive: true })
  writeFileSync(join(tmp, '.claude/sessions/1.json'), JSON.stringify({ sessionId: 's1', kind: 'headless', pid: process.pid }))
  await runHook({ hook_event_name: 'Stop', session_id: 's1', cwd: '/x' }, tmp)
  assert.equal(received.length, 0)
})

test('設定が無い、届かない、入力が壊れている、のどれでもフックは失敗しない', async () => {
  const stop = { hook_event_name: 'Stop', session_id: 's1', cwd: '/x' }
  assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
  configure(tmp, 'http://127.0.0.1:1')
  assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
  assert.deepEqual(await runHook('not json', tmp), { code: 0, stdout: '' })
})

test('構文が正しい', () => {
  execFileSync(process.execPath, ['--check', HOOK])
})
