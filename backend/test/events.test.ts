import assert from 'node:assert/strict'
import { test } from 'node:test'
import { notificationFor, orderSessions, parseEvent, stateAfter, type HookEvent } from '../src/events.ts'

const base: HookEvent = {
  machine: 'MacBook',
  session_id: 's1',
  event: 'stop',
  cwd: '/somewhere/factory',
  workspace: 'Factory kitting',
  name: '通知の実装',
  url: 'https://claude.ai/code/session_01X',
  message: '3 本ともマージしました。',
  turn_seconds: 600,
  alive: null,
}

test('手番の状態は、起きたことから決まる', () => {
  assert.equal(stateAfter('start', null), 'idle')
  assert.equal(stateAfter('prompt', 'idle'), 'working')
  assert.equal(stateAfter('wait', 'working'), 'waiting')
  assert.equal(stateAfter('resume', 'waiting'), 'working')
  assert.equal(stateAfter('stop', 'working'), 'idle')
  assert.equal(stateAfter('end', 'working'), null)
})

test('セッションの開始は、動いている手番の状態を上書きしない', () => {
  assert.equal(stateAfter('start', 'working'), 'working')
})

test('長くかかった手番の終わりは、最後の発言を付けて知らせる', () => {
  assert.deepEqual(notificationFor(base, 1), {
    kind: 'done',
    title: '[DONE] Factory kitting',
    body: '3 本ともマージしました。',
    url: 'https://claude.ai/code/session_01X',
    session_id: 's1',
  })
})

test('短い手番の終わりは知らせない', () => {
  assert.equal(notificationFor({ ...base, turn_seconds: 20 }, 1), null)
})

test('長さの分からない手番の終わりは知らせる', () => {
  assert.notEqual(notificationFor({ ...base, turn_seconds: null }, 1), null)
})

test('確認待ちは必ず知らせる', () => {
  const got = notificationFor({ ...base, event: 'wait', message: 'Claude needs your permission to use Bash', turn_seconds: 3 }, 1)
  assert.equal(got?.kind, 'wait')
  assert.equal(got?.title, '[WAIT] Factory kitting')
})

test('入力、再開、開始、終了は知らせない', () => {
  for (const event of ['prompt', 'resume', 'start', 'end'] as const) {
    assert.equal(notificationFor({ ...base, event }, 1), null)
  }
})

test('ワークスペースが無ければ、ディレクトリ名を題にする', () => {
  assert.equal(notificationFor({ ...base, workspace: null }, 1)?.title, '[DONE] factory')
})

test('マシンが 2 台以上あるときだけ、題にマシン名を付ける', () => {
  assert.equal(notificationFor(base, 2)?.title, '[DONE] Factory kitting · MacBook')
})

test('長い本文は切り、空白をまとめる', () => {
  const got = notificationFor({ ...base, message: 'あ'.repeat(1000) }, 1)
  assert.equal(got?.body.length, 300)
  assert.ok(got?.body.endsWith('…'))
  assert.equal(notificationFor({ ...base, message: 'a\n\n  b' }, 1)?.body, 'a b')
})

test('Remote Control につながっていなければ、開く先は空', () => {
  assert.equal(notificationFor({ ...base, url: null }, 1)?.url, '')
})

test('確認待ち、実行中、待機の順に並べ、同じ状態は新しいものを先にする', () => {
  const rows = [
    { session_id: 'a', state: 'idle', since: 5 },
    { session_id: 'b', state: 'working', since: 1 },
    { session_id: 'c', state: 'waiting', since: 2 },
    { session_id: 'd', state: 'working', since: 9 },
  ]
  assert.deepEqual(orderSessions(rows).map((r) => r.session_id), ['c', 'd', 'b', 'a'])
})

test('形の合わない入力は受け付けない', () => {
  assert.equal(parseEvent(null), null)
  assert.equal(parseEvent({ machine: 'm', session_id: 's', event: 'bogus', cwd: '/x' }), null)
  assert.equal(parseEvent({ session_id: 's', event: 'stop', cwd: '/x' }), null)
})

test('省かれた項目は null にそろえる', () => {
  assert.deepEqual(parseEvent({ machine: 'm', session_id: 's', event: 'prompt', cwd: '/x', alive: ['s', 3] }), {
    machine: 'm',
    session_id: 's',
    event: 'prompt',
    cwd: '/x',
    workspace: null,
    name: null,
    url: null,
    message: null,
    turn_seconds: null,
    alive: ['s'],
  })
})
