import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { subagentRecord } from './session-state.mjs'
import { announces, claude, eventFor, findSession, messageFor, turnSeconds, turnStartedAt, waitingFor } from '../agents/claude.mjs'
import { addWaiting, aliveSessionIds, announceWaiting, backendUrl, buildEvent, clearWaitingExcept, clip, loadConfig, machineColor, machineCache, readWaiting, takeWaiting, workspaceTitle, waitingDir } from '../lib.mjs'

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'agent-notifier-hook.mjs')
const NOW = 1_800_000_000_000
const iso = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString()

let tmp
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'agent-notifier-'))
})
// 実行のたびに一時ディレクトリを残すと、node のコピーなどでディスクが埋まる
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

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
  assert.equal(of('elicitation_url_dialog'), 'wait')
  assert.equal(of('idle_prompt'), null)
})

const waiting = (tool = '', actor = null) => [{ actor, tool }]

test('ツールの実行は、確認待ちのあとだけ再開として送る', () => {
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, waiting()), 'resume')
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, null), null)
})

test('承認したツールが失敗で終わったときも、再開として送る', () => {
  assert.equal(eventFor({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash' }, waiting('Bash')), 'resume')
  assert.equal(eventFor({ hook_event_name: 'PostToolUseFailure', tool_name: 'Read' }, waiting('Bash')), null)
  assert.equal(eventFor({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash' }, null), null)
})

test('待っているのが誰か分かるときは、ほかのサブエージェントのツールでは再開としない', () => {
  const post = (agent_id) => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', ...(agent_id ? { agent_id } : {}) })
  // 本体が待っているあいだに、サブエージェントの同じ名前のツールが終わった
  assert.equal(eventFor(post('sub1'), waiting('Bash', '')), null)
  assert.equal(eventFor(post(), waiting('Bash', '')), 'resume')
  assert.equal(eventFor(post('sub1'), waiting('Bash', 'sub1')), 'resume')
  assert.equal(eventFor(post('sub2'), waiting('Bash', 'sub1')), null)
  // 誰が待っているか分からないときは、ツールの名前だけで見る
  assert.equal(eventFor(post('sub1'), waiting('Bash', null)), 'resume')
})

test('本人が止めた手番は、終わりとして送り、長くても通知させない', () => {
  assert.equal(eventFor({ hook_event_name: 'Interrupt', source: 'user', reason: 'stop' }, null), 'stop')
  const transcript_path = transcript(prompt(900))
  assert.equal(turnSeconds({ hook_event_name: 'Interrupt', transcript_path }, NOW), 0)
  assert.equal(turnSeconds({ hook_event_name: 'Stop', transcript_path }, NOW), 900)
})

// 要素の形は、Claude Code 2.1.358 の Stop フックの入力から取った
const task = (type, extra = {}) => ({ id: 't1', type, status: 'running', description: 'd', ...extra })
const subagent = task('subagent', { agent_type: 'general-purpose' })
const workflow = task('workflow', { name: 'w' })
const shell = task('shell', { command: 'tail -f /tmp/x.log' })
const monitor = task('monitor', { command: 'tail -f /tmp/x.log' })

test('サブエージェントやワークフローの完了を待って止まった手番は、終わりとして送らない', () => {
  const stop = (...background_tasks) => eventFor({ hook_event_name: 'Stop', background_tasks, session_crons: [] }, null)
  assert.equal(stop(subagent), null)
  assert.equal(stop(workflow), null)
  assert.equal(stop(shell, subagent), null)
})

test('終わるとは限らない作業や、知らない種類の作業だけが残っている手番は、終わりとして送る', () => {
  const stop = (background_tasks) => eventFor({ hook_event_name: 'Stop', background_tasks }, null)
  assert.equal(stop([]), 'stop')
  assert.equal(stop([shell, monitor]), 'stop')
  assert.equal(stop([task('teammate'), task('something new')]), 'stop')
  assert.equal(stop([{ ...subagent, status: 'completed' }]), 'stop')
  // 形が違っても、終わりを送らないまま失敗しない
  assert.equal(stop([null]), 'stop')
  assert.equal(stop('x'), 'stop')
})

test('本人が止めた手番と失敗した手番は、サブエージェントが残っていても送る', () => {
  assert.equal(eventFor({ hook_event_name: 'Interrupt', background_tasks: [subagent] }, null), 'stop')
  assert.equal(eventFor({ hook_event_name: 'StopFailure', background_tasks: [subagent] }, null), 'fail')
})

test('API のエラーで終わった手番は、失敗として送り、画面に出たエラーを本文にする', () => {
  const input = { hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'API Error: Rate limit reached' }
  assert.equal(eventFor(input, null), 'fail')
  assert.equal(messageFor(input, 'fail'), 'API Error: Rate limit reached')
  assert.equal(messageFor({ error: 'server_error', error_details: '529 Overloaded' }, 'fail'), '529 Overloaded')
  assert.equal(messageFor({ error: 'server_error' }, 'fail'), 'server_error')
})

test('本文は、確認待ちでは通知の文面、手番の終わりでは最後の発言', () => {
  const input = { message: '許可が要ります', last_assistant_message: '終わりました' }
  assert.equal(messageFor(input, 'wait'), '許可が要ります')
  assert.equal(messageFor(input, 'stop'), '終わりました')
})

test('許可を待っているツールが分かるときは、そのツールが動いたときだけ再開とする', () => {
  // 並列のツールやサブエージェントのツールが終わっただけでは、本人が答えたことにならない
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Read' }, waiting('Bash')), null)
  assert.equal(eventFor({ hook_event_name: 'PostToolUse', tool_name: 'Bash' }, waiting('Bash')), 'resume')
})

test('通知の文面から、許可を待っているツールの名前を読む', () => {
  assert.deepEqual(waitingFor({ message: 'Claude needs your permission to use Bash' }), { actor: null, tool: 'Bash' })
  assert.equal(waitingFor({ message: 'Claude needs your permission to use mcp__x__y.' }).tool, 'mcp__x__y')
  assert.equal(waitingFor({ message: 'Claude is waiting for your input' }).tool, '')
  assert.deepEqual(waitingFor({ agent_id: 'sub1' }), { actor: 'sub1', tool: '' })
})

// ここから下の入力の形は、Claude Code 2.1.358 のフックの入力から取った。Notification の文面には、ツールの名前が無い
const request = (command, agent_id) => ({
  hook_event_name: 'PermissionRequest', session_id: 's1', cwd: '/x', tool_name: 'Bash', tool_input: { command, description: 'd' }, ...(agent_id ? { agent_id } : {}),
})
const ran = (command, agent_id) => ({ ...request(command, agent_id), hook_event_name: 'PostToolUse', tool_use_id: `toolu_${command}` })
const batch = (agent_id) => ({ hook_event_name: 'PostToolBatch', session_id: 's1', cwd: '/x', tool_calls: [], ...(agent_id ? { agent_id } : {}) })
const notice = (notification_type = 'permission_prompt', message = 'Claude needs your permission') => ({
  hook_event_name: 'Notification', session_id: 's1', cwd: '/x', notification_type, message,
})

test('許可を求めたツールの入力まで同じツールが動いたときだけ、再開とする', () => {
  const waiting = [waitingFor(request('touch a'))]
  assert.equal(eventFor(request('touch a'), null), 'request')
  assert.equal(eventFor(ran('echo ok'), waiting), null)
  assert.equal(eventFor(ran('touch a', 'sub1'), waiting), null)
  assert.equal(eventFor(ran('touch a'), waiting), 'resume')
  // 質問のツールの入力には、答えが足されて届く
  const ask = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which?' }] } }
  const answered = { ...ask, hook_event_name: 'PostToolUse', tool_input: { ...ask.tool_input, answers: { 'Which?': 'X' }, annotations: {} } }
  assert.equal(eventFor(answered, [waitingFor({ ...ask, hook_event_name: 'PermissionRequest' })]), 'resume')
})

test('確認待ちの目印に、ツールの入力をそのまま書かない', () => {
  assert.ok(!JSON.stringify(waitingFor(request('curl -H "Authorization: Bearer secret"'))).includes('secret'))
})

test('同じところのツールがまとめて片付いたら、断られたものも含めて、答えが出たとする', () => {
  const waiting = [waitingFor(request('touch a', 'sub1'))]
  assert.equal(eventFor(batch('sub1'), waiting), 'resume')
  assert.equal(eventFor(batch('sub2'), waiting), null)
  assert.equal(eventFor(batch(), waiting), null)
  assert.equal(eventFor(batch(), null), null)
})

test('MCP の入力待ちは、その答えが返ったときだけ再開とする', () => {
  for (const type of ['elicitation_dialog', 'elicitation_url_dialog']) {
    const waiting = [waitingFor(notice(type, 'Claude Code needs your input'))]
    assert.equal(eventFor(ran('echo ok'), waiting), null)
    assert.equal(eventFor(batch(), waiting), null)
    assert.equal(eventFor(notice('elicitation_response'), waiting), 'resume')
  }
  assert.equal(eventFor(notice('elicitation_response'), null), null)
  assert.equal(eventFor(notice('elicitation_response'), [waitingFor(request('touch a'))]), null)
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
  const dir = cleanSessionsDir({ sessionId: 'a', pid: 1 }, { sessionId: 'b', pid: 2 })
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
  // 中身の足りないファイルも、書き換えの途中かもしれない
  assert.equal(aliveSessionIds(cleanSessionsDir({ sessionId: 'a', pid: 1 }, { pid: 2 }), () => new Map([[1, null]])), null)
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
  writeFileSync(path, '# comment\nAGENT_NOTIFIER_BACKEND_URL="https://example.test"\nAGENT_NOTIFIER_SHARED_SECRET=abc\n')
  assert.deepEqual(loadConfig(path), { AGENT_NOTIFIER_BACKEND_URL: 'https://example.test', AGENT_NOTIFIER_SHARED_SECRET: 'abc' })
  assert.equal(loadConfig('/nonexistent'), null)
})

test('手番の終わりには、かかった秒数、最後の発言、開く先を付ける', () => {
  const input = {
    session_id: 's1', cwd: '/x/factory', transcript_path: transcript(prompt(600)), last_assistant_message: '終わりました',
  }
  const env = { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01X' }
  const got = buildEvent('stop', input, {
    agent: claude,
    id: 'e1',
    at: NOW,
    env,
    config: { AGENT_NOTIFIER_MACHINE: 'MacBook', AGENT_NOTIFIER_MACHINE_COLOR: '#f5a9c8' },
    seconds: turnSeconds(input, NOW),
    message: messageFor(input, 'stop'),
    name: '通知の実装',
    workspace: 'Factory kitting',
    alive: { claude: ['s1'] },
  })
  assert.deepEqual(got, {
    id: 'e1', machine: 'MacBook', machine_color: '#f5a9c8', agent: 'claude', session_id: 's1', event: 'stop', at: NOW, cwd: '/x/factory', workspace: 'Factory kitting',
    name: '通知の実装', url: 'https://claude.ai/code/session_01X', message: '終わりました', turn_seconds: 600, alive: { claude: ['s1'] },
  })
})

test('マシンを表す色は、#rrggbb のときだけ送る', () => {
  assert.equal(machineColor({ AGENT_NOTIFIER_MACHINE_COLOR: '#7dcfff' }), '#7dcfff')
  for (const bad of [undefined, '', 'pink', '#fff', '7dcfff']) assert.equal(machineColor({ AGENT_NOTIFIER_MACHINE_COLOR: bad }), null, String(bad))
})

test('Remote Control につながっていなければ、開く先を付けない', () => {
  const got = buildEvent('wait', { session_id: 's1', cwd: '/x' }, {
    agent: claude, id: 'e1', at: NOW, env: {}, config: { AGENT_NOTIFIER_MACHINE: 'm' }, name: null, workspace: null, alive: {},
    message: '許可が要ります', seconds: null,
  })
  assert.equal(got.url, null)
  assert.equal(got.name, null)
  assert.equal(got.machine_color, null)
  assert.equal(got.message, '許可が要ります')
  assert.equal(got.turn_seconds, null)
})

// ---- 実際にフックを動かす ----

const waitPath = (home) => waitingDir({ home, machine: 'MacBook' }, 'claude', 's1')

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

function runHook(input, home, extraEnv = {}, args = []) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HOOK, ...args], { env: { HOME: home, PATH: '/usr/bin:/bin', ...extraEnv } })
    let stdout = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.on('close', (code) => resolve({ code, stdout }))
    child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input))
  })
}

function configure(home, url) {
  mkdirSync(join(home, '.config/agent-notifier'), { recursive: true })
  writeFileSync(join(home, '.config/agent-notifier/env'), `AGENT_NOTIFIER_BACKEND_URL=${url}\nAGENT_NOTIFIER_SHARED_SECRET=s3cret\nAGENT_NOTIFIER_MACHINE=MacBook\n`)
}

test('確認待ちの送信と再送に使う本文は先頭の空白と改行を除いてから切り詰める', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const message = ' \n'.repeat(500) + '許可が要ります'
  await runHook(notice('permission_prompt', message), tmp)
  assert.equal(received[0].body.message, '許可が要ります')
  assert.equal(readWaiting(waitPath(tmp))[0].message, '許可が要ります')
})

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
  assert.equal(received[0].body.agent, 'claude')
  assert.equal(received[0].body.message, '終わり')
  assert.ok(Math.abs(received[0].body.at - Date.now()) < 60_000)
  // Claude Code のセッションのディレクトリが無いマシンでは、Claude Code の一覧は分からない
  assert.deepEqual(received[0].body.alive, { codex: [], agy: [] })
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
  assert.ok(received[0].body.alive_at >= received[0].body.at)
  assert.ok(Number.isSafeInteger(received[0].body.seq))
  assert.ok(received[0].body.seq < received[1].body.seq)
  // 空のディレクトリが残ると、以後のツールの実行のたびに設定を読む
  assert.equal(existsSync(dirname(waitPath(tmp))), false)
})

test('サブエージェントの完了を待って止まった手番は届かず、完了を受けた手番の終わりだけが届く', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const base = { session_id: 's1', cwd: '/x' }
  await runHook({ ...base, hook_event_name: 'UserPromptSubmit' }, tmp)
  await runHook({ ...base, hook_event_name: 'Stop', background_tasks: [subagent] }, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['prompt'])
  await runHook({ ...base, hook_event_name: 'UserPromptSubmit' }, tmp)
  await runHook({ ...base, hook_event_name: 'Stop', background_tasks: [] }, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['prompt', 'prompt', 'stop'])
})

test('サブエージェントの記録が古ければ本体の Stop で完了通知を出さずに待機に戻す', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const transcript_path = transcript(prompt(1800, { timestamp: new Date(Date.now() - 1_800_000).toISOString() }))
  assert.ok(turnSeconds({ transcript_path }, Date.now()) >= 1800)
  subagentRecord(transcript_path, 'old', Date.now() - 901_000)
  subagentRecord(transcript_path, 'done', Date.now(), { finished: true })
  const stop = { session_id: 's1', cwd: '/x', transcript_path, hook_event_name: 'Stop', background_tasks: [subagent] }
  assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
  assert.deepEqual(received.map(({ body }) => [body.event, body.turn_seconds]), [['stop', 0]])
})

test('許可通知の前に記録の更新停止で待機に戻っても、別のサブエージェントの回答では確認待ちを解除しない', async (t) => {
  const { run, events, marks } = await hooked(t)
  const transcript_path = transcript()
  subagentRecord(transcript_path, 'sub1', Date.now() - 901_000)
  await run(request('touch a', 'sub1'))
  age(tmp, 6000)
  await run({ session_id: 's1', cwd: '/x', transcript_path, hook_event_name: 'Stop', background_tasks: [subagent] })
  await run(notice(), batch('sub2'))
  assert.deepEqual(events(), ['stop', 'wait'])
  assert.equal(marks()[0].actor, 'sub1')
  await run(batch('sub1'))
  assert.deepEqual(events(), ['stop', 'wait', 'resume'])
})

test('本体の Stop のあとも記録の更新で期限を延ばし、次のフックが無くても15分を超えたら待機に戻す', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const transcript_path = transcript()
  const base = { session_id: 's1', cwd: '/x', transcript_path }
  const log = subagentRecord(transcript_path, 't1', Date.now() - 899_000)
  await runHook({ ...base, hook_event_name: 'Stop', background_tasks: [subagent] }, tmp)
  assert.equal(received.length, 0)
  const updated = Date.now() - 898_000
  utimesSync(log, updated / 1000, updated / 1000)
  const limit = Date.now() + 5000
  while (!received.length && Date.now() < limit) await sleep(50)
  assert.deepEqual(received.map(({ body }) => [body.event, body.turn_seconds]), [['stop', 0]])
  assert.ok(received[0].body.at > updated + 900_000)
})

test('前の手番でサブエージェントの更新が途絶えても、次の手番や確認待ちを上書きしない', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const transcript_path = transcript()
  const base = { session_id: 's1', cwd: '/x', transcript_path }
  const stop = { ...base, hook_event_name: 'Stop', background_tasks: [subagent] }
  subagentRecord(transcript_path, 't1', Date.now() - 899_000)
  await runHook(stop, tmp)
  await runHook({ ...base, hook_event_name: 'UserPromptSubmit' }, tmp)
  await runHook({ ...stop, session_id: 's2' }, tmp)
  await runHook({ ...base, session_id: 's2', hook_event_name: 'Notification', notification_type: 'permission_prompt' }, tmp)
  await sleep(1300)
  await runHook({ ...stop, session_id: 's2' }, tmp)
  assert.deepEqual(received.map(({ body }) => body.event), ['prompt', 'wait'])
})

for (const [when, age] of [['再確認の期限', 899_000], ['本体の Stop の時点', 901_000]]) {
  test(`${when}で確認待ちなら、回答後にサブエージェントの更新時刻を調べ直して待機に戻す`, async (t) => {
    const { server, received, port } = await receiver()
    t.after(() => server.close())
    configure(tmp, `http://127.0.0.1:${port}`)
    const transcript_path = transcript()
    await runHook({ ...notice(), agent_id: 'sub1' }, tmp)
    const log = subagentRecord(transcript_path, 't1', Date.now() - age)
    const stop = { session_id: 's1', cwd: '/x', transcript_path, hook_event_name: 'Stop', background_tasks: [subagent] }
    assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
    await sleep(1300)
    assert.deepEqual(received.map(({ body }) => body.event), ['wait'])
    // 期限をまたぐ場合は待っている間に記録が更新される。最初から古い場合はそのまま
    const updated = age < 900_000 ? Date.now() - 898_000 : null
    if (updated) utimesSync(log, updated / 1000, updated / 1000)
    await runHook(batch('sub1'), tmp)
    const limit = Date.now() + 5000
    while (received.length < 3 && Date.now() < limit) await sleep(50)
    assert.deepEqual(received.map(({ body }) => body.event), ['wait', 'resume', 'stop'])
    assert.equal(received[2].body.turn_seconds, 0)
    if (updated) assert.ok(received[2].body.at > updated + 900_000)
  })
}

test('サブエージェントの更新を待つ間にプロセスが消えたセッションを一覧に戻さない', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const transcript_path = transcript()
  const file = join(tmp, '.claude/sessions/1.json')
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ sessionId: 's1', pid: process.pid }))
  subagentRecord(transcript_path, 't1', Date.now() - 899_000)
  await runHook({ session_id: 's1', cwd: '/x', transcript_path, hook_event_name: 'Stop', background_tasks: [subagent] }, tmp)
  rmSync(file)
  await sleep(1300)
  assert.deepEqual(received.map(({ body }) => body.event), [])
})

for (const [missingDir, alive] of [[false, false], [false, true], [true, true]]) {
  const reason = missingDir ? 'ディレクトリが消えた' : '書きかけのファイルがある'
  test(`再確認時に${reason}場合は生存一覧を取得し直し、${alive ? '生きているセッションを待機に戻す' : '終了済みのセッションを復活させない'}`, async (t) => {
    const { server, received, port } = await receiver()
    t.after(() => server.close())
    configure(tmp, `http://127.0.0.1:${port}`)
    const transcript_path = transcript()
    const dir = join(tmp, '.claude/sessions')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, '1.json')
    writeFileSync(file, JSON.stringify({ sessionId: 's1', pid: process.pid }))
    subagentRecord(transcript_path, 't1', Date.now() - 899_000)
    const stop = { session_id: 's1', cwd: '/x', transcript_path, hook_event_name: 'Stop', background_tasks: [subagent] }
    assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
    if (!alive) rmSync(file)
    const other = join(dir, '2.json')
    const moved = join(tmp, 'moved')
    if (missingDir) renameSync(dir, moved)
    else writeFileSync(other, '{')
    await sleep(1300)
    assert.deepEqual(received.map(({ body }) => body.event), [])
    if (missingDir) renameSync(moved, dir)
    else rmSync(other)
    await sleep(2000)
    assert.deepEqual(received.map(({ body }) => [body.event, body.alive.claude]), alive ? [['stop', ['s1']]] : [])
  })
}

test('再確認の期限に唯一の未完了の記録が書きかけでも、読み直して次のフックなしで待機に戻す', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const transcript_path = transcript()
  subagentRecord(transcript_path, 't1', Date.now() - 899_000)
  const stop = { session_id: 's1', cwd: '/x', transcript_path, hook_event_name: 'Stop', background_tasks: [subagent] }
  assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
  const meta = join(tmp, 't/subagents/agent-t1.meta.json')
  writeFileSync(meta, '{')
  await sleep(1300)
  assert.equal(received.length, 0)
  writeFileSync(meta, '{}')
  const limit = Date.now() + 5000
  while (!received.length && Date.now() < limit) await sleep(50)
  assert.deepEqual(received.map(({ body }) => [body.event, body.turn_seconds]), [['stop', 0]])
})

test('会話記録がまだ無いときは概要の更新時刻を使い、読める記録が無ければ実行中のままにする', () => {
  const transcript_path = transcript()
  const stop = { hook_event_name: 'Stop', transcript_path, background_tasks: [subagent] }
  const log = subagentRecord(transcript_path, 't1', NOW)
  rmSync(log)
  const meta = join(tmp, 't/subagents/agent-t1.meta.json')
  utimesSync(meta, NOW / 1000, NOW / 1000)
  assert.equal(eventFor(claude.normalize(stop, NOW + 900_000), null), null)
  assert.equal(eventFor(claude.normalize(stop, NOW + 900_001), null), 'stop')
  writeFileSync(meta, '{')
  assert.equal(eventFor(claude.normalize(stop, NOW + 900_001), null), null)
})

test('サブエージェントの許可を待っているあいだに本体が止まっても、確認待ちのままにする', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const base = { session_id: 's1', cwd: '/x' }
  await runHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, tmp)
  await runHook({ ...base, hook_event_name: 'Stop', background_tasks: [subagent] }, tmp)
  await runHook({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', agent_id: 'sub1' }, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['wait', 'resume'])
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
  // `claude -p` は、kind が interactive で、起動のしかたが sdk-cli のファイルを書く（2.1.358 で確かめた）
  writeFileSync(join(tmp, '.claude/sessions/1.json'), JSON.stringify({ sessionId: 's1', kind: 'interactive', entrypoint: 'sdk-cli', pid: process.pid }))
  await runHook({ hook_event_name: 'Stop', session_id: 's1', cwd: '/x' }, tmp)
  assert.equal(received.length, 0)
})

test('Remote Control につながっているセッションは、起動のしかたが sdk でも送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  mkdirSync(join(tmp, '.claude/sessions'), { recursive: true })
  writeFileSync(join(tmp, '.claude/sessions/1.json'), JSON.stringify({ sessionId: 's1', kind: 'interactive', entrypoint: 'sdk-cli', bridgeSessionId: 'session_01X', pid: process.pid }))
  await runHook({ hook_event_name: 'Stop', session_id: 's1', cwd: '/x' }, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['stop'])
  assert.equal(received[0].body.url, 'https://claude.ai/code/session_01X')
})

test('バックグラウンドのセッションは、本人の答えを待つので送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  mkdirSync(join(tmp, '.claude/sessions'), { recursive: true })
  writeFileSync(join(tmp, '.claude/sessions/1.json'), JSON.stringify({ sessionId: 's1', kind: 'bg', entrypoint: 'cli', pid: process.pid }))
  await runHook({ hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's1', cwd: '/x', message: 'm' }, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['wait'])
})

test('設定が無い、届かない、入力が壊れている、のどれでもフックは失敗しない', async () => {
  const stop = { hook_event_name: 'Stop', session_id: 's1', cwd: '/x' }
  assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
  configure(tmp, 'http://127.0.0.1:1')
  assert.deepEqual(await runHook(stop, tmp), { code: 0, stdout: '' })
  assert.deepEqual(await runHook('not json', tmp), { code: 0, stdout: '' })
})

test('本人が止めた手番と、失敗で終わった手番を送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const base = { session_id: 's1', cwd: '/x', transcript_path: transcript(prompt(900)) }
  await runHook({ ...base, hook_event_name: 'Interrupt', source: 'user', reason: 'stop' }, tmp)
  await runHook({ ...base, hook_event_name: 'StopFailure', error: 'rate_limit', last_assistant_message: 'API Error' }, tmp)
  assert.deepEqual(received.map((r) => [r.body.event, r.body.turn_seconds, r.body.message]), [['stop', 0, null], ['fail', null, 'API Error']])
})

test('サブエージェントの失敗や終わりは、セッションの出来事として送らない', async (t) => {
  // サブエージェントが API のエラーで終わっても、親は動き続ける
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const base = { session_id: 's1', cwd: '/x', agent_id: 'sub1' }
  await runHook({ ...base, hook_event_name: 'StopFailure', error: 'invalid_request', last_assistant_message: 'API Error: 400' }, tmp)
  await runHook({ ...base, hook_event_name: 'Stop' }, tmp)
  await runHook({ ...base, hook_event_name: 'Interrupt', source: 'system' }, tmp)
  assert.equal(received.length, 0)
})

test('本人以外が止めた手番は、ふつうの手番の終わりとして送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const started = { ...prompt(0), timestamp: new Date(Date.now() - 900_000).toISOString() }
  const base = { session_id: 's1', cwd: '/x', transcript_path: transcript(started), hook_event_name: 'Interrupt' }
  await runHook({ ...base, source: 'system', reason: 'permission denied' }, tmp)
  assert.equal(received[0].body.event, 'stop')
  assert.ok(received[0].body.turn_seconds >= 900)
  assert.equal(received[0].body.message, 'permission denied')
})

test('60 秒に届いていない手番を、60 秒と数えない', () => {
  const now = Date.parse('2026-12-29T00:01:00.000Z')
  const at = (ms) => transcript({ type: 'user', timestamp: new Date(now - ms).toISOString(), message: { content: 'やって' }, origin: { kind: 'human' } })
  assert.equal(turnSeconds({ hook_event_name: 'Stop', transcript_path: at(59_999) }, now), 59)
  assert.equal(turnSeconds({ hook_event_name: 'Stop', transcript_path: at(60_000) }, now), 60)
})

test('送り先は、https か、このマシン自身だけ', () => {
  const url = (value) => backendUrl({ AGENT_NOTIFIER_BACKEND_URL: value })
  assert.equal(url('https://example.workers.dev/'), 'https://example.workers.dev')
  assert.equal(url('http://127.0.0.1:8787'), 'http://127.0.0.1:8787')
  assert.equal(url('http://localhost:8787/'), 'http://localhost:8787')
  // 共有シークレットを平文で流さない
  assert.equal(url('http://example.workers.dev'), null)
  assert.equal(url('http://localhost.example.com'), null)
  assert.equal(url('http://127.1'), null)
  assert.equal(url(''), null)
})

test('送り先にはホストが必要で、API のパスがクエリやフラグメントに入る URL は使わない', () => {
  const url = (value) => backendUrl({ AGENT_NOTIFIER_BACKEND_URL: value })
  assert.equal(url('https://example.test/api/'), 'https://example.test/api')
  assert.equal(url('http://[::1]:8787/'), 'http://[::1]:8787')
  for (const invalid of ['https:///x', 'https://:443', 'https://a b', 'https://a:99999', 'https://u@a', 'https://a/?x', 'https://a/#', 'http://localhost/api?q']) {
    assert.equal(url(invalid), null, invalid)
  }
})

test('通知の本文を、絵文字の途中で切らない', () => {
  assert.equal(clip('a😀', 2), 'a')
  assert.equal(clip('a😀', 3), 'a😀')
})

test('届かなかった確認待ちは、同じ ID を付けてもう一度送る', async (t) => {
  const ids = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      ids.push(JSON.parse(body).id)
      res.statusCode = ids.length === 1 ? 500 : 200
      res.end('{}')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${server.address().port}`)
  const wait = { hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's1', cwd: '/x', message: 'm' }
  await runHook(wait, tmp)
  assert.equal(ids.length, 2)
  assert.match(ids[0], /^[0-9a-f-]{36}$/)
  assert.equal(ids[1], ids[0])
  // 別の出来事には、別の ID を付ける
  await runHook(wait, tmp)
  assert.notEqual(ids[2], ids[0])
})

test('設定のディレクトリを使い分けていても、ほかのディレクトリのセッションを生きているものとして送る', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  for (const [dir, id] of [['.claude', 'a'], ['work', 'b']]) {
    mkdirSync(join(tmp, dir, 'sessions'), { recursive: true })
    writeFileSync(join(tmp, dir, 'sessions/1.json'), JSON.stringify({ sessionId: id, pid: process.pid }))
  }
  const prompt = (id) => ({ hook_event_name: 'UserPromptSubmit', session_id: id, cwd: '/x' })
  await runHook(prompt('b'), tmp, { CLAUDE_CONFIG_DIR: join(tmp, 'work') })
  // 使ったことの記録は、前のバージョンが作ったものも、本人だけが読めるようにする
  const known = join(machineCache({ home: tmp, machine: 'MacBook' }), 'claude-config-dirs')
  const [name] = readdirSync(known)
  const modes = () => [known, join(known, name)].map((path) => (statSync(path).mode & 0o777).toString(8))
  assert.deepEqual(modes(), ['700', '600'])
  chmodSync(known, 0o755)
  chmodSync(join(known, name), 0o644)
  await runHook(prompt('b'), tmp, { CLAUDE_CONFIG_DIR: join(tmp, 'work') })
  assert.deepEqual(modes(), ['700', '600'])
  received.length = 1
  // 既定のディレクトリのセッションのフックも、使ったことのあるディレクトリを読む
  await runHook(prompt('a'), tmp)
  assert.deepEqual(received.map((r) => r.body.alive.claude.sort()), [['a', 'b'], ['a', 'b']])
})

test('セッションのディレクトリは、CLAUDE_CONFIG_DIR に合わせる', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const dir = join(tmp, 'other-config')
  mkdirSync(join(dir, 'sessions'), { recursive: true })
  writeFileSync(join(dir, 'sessions/1.json'), JSON.stringify({ sessionId: 's1', name: '別の設定', pid: process.pid }))
  await runHook({ hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: '/x' }, tmp, { CLAUDE_CONFIG_DIR: dir })
  assert.equal(received[0].body.name, '別の設定')
  assert.deepEqual(received[0].body.alive, { claude: ['s1'], codex: [], agy: [] })
})

test('再開を送っているあいだに届いた次の確認待ちは、消さない', async (t) => {
  const marker = waitPath(tmp)
  const notification = { hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's1', cwd: '/x', message: 'Claude needs your permission to use Bash' }
  let next
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      // 再開を受け取ってから答えるまでのあいだに、次の確認待ちのフックが動く
      if (JSON.parse(body).event === 'resume') next = runHook({ ...notification, message: 'Claude needs your permission to use Edit' }, tmp)
      setTimeout(() => res.end('{}'), 300)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${server.address().port}`)
  await runHook(notification, tmp)
  await runHook({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x', tool_name: 'Bash' }, tmp)
  await next
  assert.deepEqual(readWaiting(marker).map((w) => w.tool), ['Edit'])
})

test('同じツールの確認待ちが 2 件あるときは、2 件とも答えが出るまで再開としない', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const wait = { hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 's1', cwd: '/x', message: 'Claude needs your permission to use Bash' }
  const done = { hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x', tool_name: 'Bash' }
  for (const input of [wait, wait, done]) await runHook(input, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['wait', 'wait'])
  await runHook(done, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['wait', 'wait', 'resume'])
})

test('前のバージョンのフックが書いた目印（1 つのファイル）も、確認待ちとして扱う', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  mkdirSync(join(tmp, '.cache/agent-notifier/waiting'), { recursive: true })
  writeFileSync(join(tmp, '.cache/agent-notifier/waiting/s1'), '')
  await runHook({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x', tool_name: 'Bash' }, tmp)
  assert.deepEqual(received.map((r) => r.body.event), ['resume'])
  assert.equal(existsSync(join(tmp, '.cache/agent-notifier/waiting/s1')), false)
})

test('確認待ちの有無を調べている途中でほかのフックが旧形式の目印を移動しても再開を送る', async (t) => {
  const { events, marks } = await hooked(t)
  const previous = join(tmp, '.cache/agent-notifier/waiting/s1')
  addWaiting(previous, { actor: '', tool: 'Bash' })
  // 移動元か移動先を最初に調べた直後に目印を移動して競合を再現する
  const preload = join(tmp, 'move-wait.cjs')
  writeFileSync(preload, `
    const fs = require('node:fs')
    const previous = ${JSON.stringify(previous)}
    const root = ${JSON.stringify(dirname(waitPath(tmp)))}
    const exists = fs.existsSync
    fs.existsSync = (path) => {
      const found = exists(path)
      if ((path === previous || path === root) && exists(previous)) {
        fs.mkdirSync(root, { recursive: true })
        fs.renameSync(previous, ${JSON.stringify(waitPath(tmp))})
      }
      return found
    }
    require('node:module').syncBuiltinESMExports()
  `)
  await runHook({ hook_event_name: 'PostToolUse', session_id: 's1', cwd: '/x', tool_name: 'Bash' }, tmp, { NODE_OPTIONS: `--require="${preload}"` })
  assert.equal(existsSync(previous), false)
  assert.deepEqual(events(), ['resume'])
  assert.equal(marks(), null)
})

test('知らないエージェントの名前で呼ばれたら、何も送らない', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const stop = { hook_event_name: 'Stop', session_id: 's1', cwd: '/x' }
  assert.deepEqual(await runHook(stop, tmp, {}, ['unknown']), { code: 0, stdout: '' })
  assert.deepEqual(await runHook(stop, tmp, {}, ['claude']), { code: 0, stdout: '' })
  assert.deepEqual(received.map((r) => r.body.agent), ['claude'])
})

/** 目印が `ms` 前に書かれたことにする（書いた時刻は、ファイルの名前と中身にある） */
function age(home, ms) {
  const dir = waitPath(home)
  for (const name of readdirSync(dir)) {
    const [at, ...rest] = name.split('-')
    const entry = JSON.parse(readFileSync(join(dir, name), 'utf8'))
    writeFileSync(join(dir, name), JSON.stringify({ ...entry, since: entry.since - ms }))
    renameSync(join(dir, name), join(dir, [Number(at) - ms, ...rest].join('-')))
  }
}

async function hooked(t) {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  const run = async (...inputs) => {
    for (const input of inputs) assert.deepEqual(await runHook(input, tmp), { code: 0, stdout: '' })
  }
  return { run, events: () => received.map((r) => r.body.event), marks: () => readWaiting(waitPath(tmp)) }
}

test('通知が届く前に答えた許可では、何も送らない', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a'), ran('touch a'), request('touch b'), batch())
  assert.deepEqual(events(), [])
  assert.equal(marks(), null)
})

test('ほかのツールが動いても確認待ちのままにし、許可したツールが動いたら再開を送る', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a'))
  age(tmp, 6000)
  await run(notice(), ran('echo ok'), ran('touch a', 'sub1'), batch('sub1'))
  assert.deepEqual(events(), ['wait'])
  await run(ran('touch a'), batch())
  assert.deepEqual(events(), ['wait', 'resume'])
  assert.equal(marks(), null)
})

test('許可を断って手番が続いたら、再開を送る', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a', 'sub1'))
  age(tmp, 6000)
  await run(notice(), batch('sub1'))
  assert.deepEqual(events(), ['wait', 'resume'])
  assert.equal(marks(), null)
})

test('通知は、数秒前に求めた許可のものとみなし、承認されて動いている途中のツールと取り違えない', async (t) => {
  const { run, events, marks } = await hooked(t)
  // sub1 の許可には通知の前に答えたが、ツールはまだ動いている。sub3 は求めたばかりで、通知はまだ届かない
  await run(request('sleep 100', 'sub1'))
  age(tmp, 60_000)
  await run(request('touch a', 'sub2'))
  age(tmp, 6000)
  await run(request('touch b', 'sub3'), notice())
  assert.deepEqual(marks().filter((w) => !w.quiet).map((w) => w.actor), ['sub2'])
  await run(ran('touch a', 'sub2'))
  assert.deepEqual(events(), ['wait', 'resume'])
})

test('再び届いた通知を、先に承認されて動いている途中のツールのものと取り違えない', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('sleep 100', 'sub1'))
  age(tmp, 60_000)
  await run(request('touch a', 'sub2'))
  age(tmp, 6000)
  await run(notice(), notice())
  assert.deepEqual(marks().filter((w) => !w.quiet).map((w) => w.actor), ['sub2'])
  await run(ran('touch a', 'sub2'))
  assert.deepEqual(events(), ['wait', 'wait', 'resume'])
})

test('ほぼ同時に求めた許可は、通知が届くたびに 1 件ずつ、知らせたものにする', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a', 'sub1'), request('touch b', 'sub2'))
  age(tmp, 6000)
  await run(notice(), notice())
  assert.equal(marks().filter((w) => !w.quiet).length, 2)
  await run(ran('touch b', 'sub2'), ran('touch a', 'sub1'))
  assert.deepEqual(events(), ['wait', 'wait', 'resume'])
})

test('ほぼ同時に求めた許可の通知が並んで届いても、どちらも知らせたものにする', async (t) => {
  const { run, events, marks } = await hooked(t)
  for (let i = 0; i < 5; i++) {
    await run(request('touch a', 'sub1'), request('touch b', 'sub2'))
    age(tmp, 6000)
    await Promise.all([run(notice()), run(notice())])
    assert.equal(marks().filter((w) => !w.quiet).length, 2)
    await run(batch('sub1'), batch('sub2'))
  }
  assert.equal(events().filter((e) => e === 'resume').length, 5)
})

test('許可の通知がもう一度届いたら、それを最後に知らせた待ちとして扱う', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a', 'sub1'))
  age(tmp, 6000)
  await run(notice(), notice('elicitation_dialog', 'Claude Code needs your input'), notice(), batch('sub1'))
  // 端末に出ている許可には答えが出たので、残っている MCP の入力待ちを出し直す
  assert.deepEqual(events(), ['wait', 'wait', 'wait', 'wait'])
  assert.equal(marks().length, 1)
})

test('目印を書き直せないときも、フックは終わる', { skip: process.getuid?.() === 0 && 'root は書き込みの制限を受けない' }, async (t) => {
  const { run } = await hooked(t)
  await run(request('touch a', 'sub1'))
  age(tmp, 6000)
  const dir = waitPath(tmp)
  chmodSync(dir, 0o555)
  const started = Date.now()
  try {
    await run(notice())
  } finally {
    // 一時ディレクトリの後始末（afterEach）の前に、書き込めるように戻す
    chmodSync(dir, 0o755)
  }
  assert.ok(Date.now() - started < 3000)
})

test('MCP の入力に答えても、まだ待っている許可があれば、その本文で確認待ちを送り直す', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  configure(tmp, `http://127.0.0.1:${port}`)
  await runHook(request('touch a', 'sub1'), tmp)
  age(tmp, 6000)
  for (const input of [notice(), notice('elicitation_dialog', 'Claude Code needs your input'), notice('elicitation_response')]) await runHook(input, tmp)
  assert.deepEqual(received.map((r) => [r.body.event, r.body.message]), [
    ['wait', 'Claude needs your permission'], ['wait', 'Claude Code needs your input'], ['wait', 'Claude needs your permission'],
  ])
})

test('待ちを片付けるときに、一覧を読んだあとに書かれた待ちを消さない', () => {
  const dir = join(tmp, 'waiting/s1')
  addWaiting(dir, { actor: '', tool: 'Bash' })
  const seen = readWaiting(dir)
  writeFileSync(join(dir, '9999999999999-1.json'), JSON.stringify({ actor: 'sub1', tool: 'Bash' }))
  assert.deepEqual(clearWaitingExcept(dir, seen, () => false), [])
  assert.deepEqual(readWaiting(dir).map((w) => w.actor), ['sub1'])
  clearWaitingExcept(dir, readWaiting(dir), () => false)
  assert.equal(existsSync(dir), false)
})

test('ほかのフックが空になったディレクトリを消しているあいだも、待ちを書ける', async () => {
  const dir = join(tmp, 'waiting/s1')
  const child = spawn(process.execPath, ['-e', `const fs = require('fs'); process.stdout.write('go'); for (;;) { try { fs.rmdirSync(${JSON.stringify(dir)}) } catch {} Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 0.5) }`])
  try {
    await new Promise((resolve) => child.stdout.once('data', resolve))
    for (let i = 0; i < 3000; i++) rmSync(addWaiting(dir, { actor: '', tool: 'Bash' }))
  } finally {
    child.kill()
    await new Promise((resolve) => child.once('close', resolve))
  }
})

test('知らせたことを書き直しているあいだに答えが出ても、目印を残さない', () => {
  const dir = join(tmp, 'waiting/s1')
  addWaiting(dir, waitingFor(request('touch a')))
  const seen = readWaiting(dir)
  assert.ok(announceWaiting(dir, seen[0]))
  // 書き直す前の一覧を読んでいたフックも、書き直した目印を外す
  const taken = takeWaiting(dir, seen, ran('touch a'))
  assert.deepEqual(taken.map((w) => w.quiet), [false])
  assert.equal(readWaiting(dir), null)
  assert.equal(announceWaiting(dir, seen[0]), null)
  // まとめて外すときに、書き直されたのが一部だけでも、残さない
  mkdirSync(dir, { recursive: true })
  for (const i of [1, 2]) writeFileSync(join(dir, `${i}-1.quiet.json`), JSON.stringify(waitingFor(request(`touch ${i}`))))
  const list = readWaiting(dir)
  announceWaiting(dir, list[0])
  assert.equal(takeWaiting(dir, list, batch(), claude.answeredBy).length, 2)
  assert.equal(readWaiting(dir), null)
})

test('同じ許可の通知がもう一度届いても、1 回の答えで再開を送る', async (t) => {
  const { run, events } = await hooked(t)
  await run(request('touch a', 'sub1'))
  age(tmp, 6000)
  await run(notice(), notice(), ran('touch a', 'sub1'))
  assert.deepEqual(events(), ['wait', 'wait', 'resume'])
})

test('送れなかった再開の目印は、次のどのツールでも片付き、新しい許可の答えを横取りしない', () => {
  const resend = { actor: null, tool: '', resend: true }
  const next = waitingFor(request('touch b'))
  assert.equal(eventFor(ran('echo ok', 'sub1'), [resend]), 'resume')
  assert.deepEqual(claude.answeredBy([resend, next], ran('echo ok')), [resend])
  assert.deepEqual(claude.answeredBy([resend, next], ran('touch b')), [next, resend])
})

test('ほかのサブエージェントの完了を受けて本体の手番が始まっても、確認待ちのままにする', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a', 'sub1'))
  age(tmp, 6000)
  const base = { session_id: 's1', cwd: '/x' }
  await run(
    notice(),
    { ...base, hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>\n<task-id>sub2</task-id>' },
    { ...base, hook_event_name: 'Stop', background_tasks: [subagent] },
  )
  assert.deepEqual(events(), ['wait'])
  await run(batch('sub1'), { ...base, hook_event_name: 'Stop', background_tasks: [] })
  assert.deepEqual(events(), ['wait', 'resume', 'stop'])
  assert.equal(marks(), null)
})

test('本人の入力で、本体の確認待ちは片付ける', async (t) => {
  const { run, events, marks } = await hooked(t)
  await run(request('touch a'))
  age(tmp, 6000)
  await run(notice(), { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: '/x', prompt: 'やって' })
  assert.deepEqual(events(), ['wait', 'prompt'])
  assert.equal(marks(), null)
})

test('人が向き合っていないセッションの許可では、目印を残さない', async (t) => {
  const { run, marks } = await hooked(t)
  mkdirSync(join(tmp, '.claude/sessions'), { recursive: true })
  writeFileSync(join(tmp, '.claude/sessions/1.json'), JSON.stringify({ sessionId: 's1', kind: 'interactive', entrypoint: 'sdk-cli', pid: process.pid }))
  await run(request('touch a'))
  assert.equal(marks(), null)
})

test('構文が正しい', () => {
  execFileSync(process.execPath, ['--check', HOOK])
})

test('続けて求めた許可のうち、通知が届く長さだけ待っているものを選ぶ', () => {
  const asked = (at) => ({ actor: String(at), tool: 'Bash', input: {}, quiet: true, at, file: `${at}-1.quiet.json` })
  const [a, b] = [asked(1000), asked(1800)]
  const find = (waiting, now) => announces({ notification_type: 'permission_prompt' }, waiting, now)
  // 後に求めた b は、すぐ承認されて、まだ動いている。約 6 秒後に届いたのは a の通知
  assert.equal(find([a, b], 7000), a)
  assert.equal(find([{ ...a, quiet: false, since: a.at, at: 7000 }, b], 7800), b)
  // ずっと前に承認されて、まだ動いているものは選ばない
  assert.equal(find([asked(1), { ...b, at: 60_000 }], 66_000).at, 60_000)
})

test('長すぎるセッションの ID では、確認待ちを送らず目印も残さない', async (t) => {
  const { run, events } = await hooked(t)
  for (const length of [200, 201]) await run({ ...notice(), session_id: 'a'.repeat(length) })
  assert.deepEqual(events(), ['wait'])
  assert.equal(readWaiting(waitingDir({ home: tmp, machine: 'MacBook' }, 'claude', 'a'.repeat(201))), null)
})

test('マシン名が長すぎたら、出来事を送らない', async (t) => {
  const { run, events } = await hooked(t)
  const env = join(tmp, '.config/agent-notifier/env')
  const original = readFileSync(env, 'utf8')
  for (const length of [80, 81]) {
    writeFileSync(env, original.replace('MacBook', 'a'.repeat(length)))
    await run({ hook_event_name: 'Stop', session_id: 's1', cwd: '/x' })
  }
  assert.deepEqual(events(), ['stop'])
})

test('残った待ちを送れなかったら、次のツールが動いたときにその本文で送り直す', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  const dir = waitPath(tmp)
  addWaiting(dir, { actor: 'sub1', tool: 'Bash', message: 'A' })
  age(tmp, 6000)
  addWaiting(dir, { actor: '', tool: 'Bash', message: 'B' })
  configure(tmp, 'http://127.0.0.1:1')
  await runHook(ran('touch b'), tmp)
  configure(tmp, `http://127.0.0.1:${port}`)
  await runHook(ran('touch c'), tmp)
  assert.deepEqual(received.map((r) => [r.body.event, r.body.message]), [['wait', 'A']])
  assert.deepEqual(readWaiting(dir).map((w) => w.message), ['A'])
})

test('マシンやエージェントが違えば、同じセッション ID の確認待ちを解除しない', async (t) => {
  const { server, received, port } = await receiver()
  t.after(() => server.close())
  const url = `http://127.0.0.1:${port}`
  configure(tmp, url)
  const base = { session_id: 's1', cwd: '/x', tool_name: 'Bash' }
  const answer = { ...base, hook_event_name: 'PostToolUse' }
  await runHook({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' }, tmp)
  await runHook({ ...answer, transcript_path: '/nonexistent' }, tmp, {}, ['codex'])
  const other = join(tmp, 'other')
  writeFileSync(other, `AGENT_NOTIFIER_BACKEND_URL=${url}\nAGENT_NOTIFIER_SHARED_SECRET=s\nAGENT_NOTIFIER_MACHINE=../mini\n`)
  await runHook(answer, tmp, { AGENT_NOTIFIER_ENV: other })
  await runHook(answer, tmp)
  assert.deepEqual(received.map(({ body }) => [body.machine, body.agent, body.event]),
    [['MacBook', 'claude', 'wait'], ['MacBook', 'claude', 'resume']])
})
