import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildHelp } from '../lib.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cc-notify.mjs')

let home
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'cc-notify-')))
})

function backend(t, { status = 200, pushed = 1 } = {}) {
  const received = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) })
      res.statusCode = status
      res.end(JSON.stringify({ ok: status === 200, pushed }))
    })
  })
  t.after(() => server.close())
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ received, url: `http://127.0.0.1:${server.address().port}` })))
}

function configure(url) {
  mkdirSync(join(home, '.config/cc-notifier'), { recursive: true })
  writeFileSync(join(home, '.config/cc-notifier/env'), `CC_NOTIFIER_BACKEND_URL=${url}\nCC_NOTIFIER_SHARED_SECRET=s3cret\nCC_NOTIFIER_MACHINE=mini\n`)
}

function run(args, extraEnv = {}, cli = CLI) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: home, env: { HOME: home, PATH: '/usr/bin:/bin', ...extraEnv } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

test('呼ぶ内容に、マシン、場所、セッション、開く先を入れる', () => {
  const env = { CLAUDE_CODE_SESSION_ID: 's1', CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01X' }
  assert.deepEqual(buildHelp('理由', { env, config: { CC_NOTIFIER_MACHINE: 'mini' }, cwd: '/x/factory', workspace: 'Factory' }), {
    machine: 'mini',
    cwd: '/x/factory',
    workspace: 'Factory',
    session_id: 's1',
    url: 'https://claude.ai/code/session_01X',
    message: '理由',
  })
})

test('セッションの外から呼んだときは、セッションと開く先を付けない', () => {
  const got = buildHelp('理由', { env: {}, config: { CC_NOTIFIER_MACHINE: 'mini' }, cwd: '/x', workspace: null })
  assert.equal(got.session_id, null)
  assert.equal(got.url, null)
})

test('理由を付けて呼ぶと、バックエンドへ送り、届いた台数を答える', async (t) => {
  const { received, url } = await backend(t)
  configure(url)
  const got = await run(['help', '本番の', 'DB に書く許可が要ります'], { CLAUDE_CODE_SESSION_ID: 's1' })
  assert.equal(got.code, 0, got.stderr)
  assert.match(got.stdout, /本人に通知しました（1 台）/)
  assert.deepEqual(received, [
    {
      path: '/v1/help',
      auth: 'Bearer s3cret',
      body: { machine: 'mini', cwd: home, workspace: null, session_id: 's1', url: null, message: '本番の DB に書く許可が要ります' },
    },
  ])
})

test('PATH に置いたリンクから呼んでも動く', async (t) => {
  const { received, url } = await backend(t)
  configure(url)
  const link = join(home, 'cc-notify')
  symlinkSync(CLI, link)
  const got = await run(['help', '理由'], {}, link)
  assert.equal(got.code, 0, got.stderr)
  assert.equal(received.length, 1)
})

test('理由が無い、知らない命令のときは、送らずに使い方を出して失敗する', async (t) => {
  const { received, url } = await backend(t)
  configure(url)
  for (const args of [[], ['help'], ['help', '  '], ['done', '理由']]) {
    const got = await run(args)
    assert.equal(got.code, 1, args.join(' '))
    assert.match(got.stderr, /使い方/)
  }
  assert.equal(received.length, 0)
})

test('届かなかったときは、送っていないと言って失敗する', async (t) => {
  const none = await run(['help', '理由'])
  assert.equal(none.code, 1)
  assert.match(none.stderr, /設定/)

  configure('http://127.0.0.1:1')
  const down = await run(['help', '理由'])
  assert.equal(down.code, 1)
  assert.match(down.stderr, /届きませんでした/)

  const refused = await backend(t, { status: 401 })
  configure(refused.url)
  const got = await run(['help', '理由'])
  assert.equal(got.code, 1)
  assert.match(got.stderr, /401/)
})

test('受け取る端末が無いときは失敗する', async (t) => {
  const { url } = await backend(t, { pushed: 0 })
  configure(url)
  const got = await run(['help', '理由'])
  assert.equal(got.code, 1)
  assert.match(got.stderr, /端末がありません/)
})

test('共有シークレットを出力しない', async (t) => {
  const { url } = await backend(t, { status: 500 })
  configure(url)
  const got = await run(['help', '理由'])
  assert.doesNotMatch(got.stdout + got.stderr, /s3cret/)
})

test('構文が正しい', () => {
  execFileSync(process.execPath, ['--check', CLI])
})
