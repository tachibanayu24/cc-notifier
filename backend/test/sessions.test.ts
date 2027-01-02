import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { eventFor } from '../../hooks/agents/claude.mjs'
import { hookInput } from '../../hooks/test/session-state.mjs'
import { stateAfter, type HookEvent } from '../src/events.ts'
import { allPending, applyEvent, isPending, replacePending, sweep, type Applied, type Database, type Pending } from '../src/sessions.ts'
import type { Notification } from '../src/notification.ts'
import { memoryDatabase } from './database.ts'

/** セッションの行をまとめて読める、メモリ上の D1 */
function database(): ReturnType<typeof memoryDatabase> & { rows(): { session_id: string; state: string; agent: string | null; workspace: string | null }[] } {
  const db = memoryDatabase()
  return { ...db, rows: () => db.query('SELECT session_id, state, agent, workspace FROM sessions ORDER BY session_id') as never }
}

const event = (session_id: string, name: HookEvent['event'], at: number, extra: Partial<HookEvent> = {}): HookEvent => ({
  id: null, machine: 'MacBook', machine_color: null, agent: 'claude', session_id, event: name, at, cwd: '/x', workspace: 'W', name: null, url: null,
  message: null, turn_seconds: null, alive: null, ...extra,
})
/** 送り直しのテストのために、ID を付けた出来事 */
const withId = (id: string, e: HookEvent): HookEvent => ({ ...e, id })
/** 知らせの中身を、状態だけにする */
const dataOf = (pending: Pending | null) => pending && (JSON.parse(pending.json).data as Record<string, string>)
const summary = ({ state, applied, changed, own, ended }: Applied) => ({ state, applied, changed, clears: own !== null, ended })
const states = (db: ReturnType<typeof database>) => Object.fromEntries(db.rows().map((r) => [r.session_id, r.state]))

test('出来事で、セッションの行を作り、状態を変え、終わったら消す', async () => {
  const db = database()
  assert.deepEqual(summary(await applyEvent(db, event('a', 'start', 1), 100)), { state: 'idle', applied: true, changed: true, clears: false, ended: [] })
  assert.equal((await applyEvent(db, event('a', 'prompt', 2), 100)).state, 'working')
  assert.equal((await applyEvent(db, event('a', 'wait', 3), 100)).state, 'waiting')
  assert.equal((await applyEvent(db, event('a', 'resume', 4), 100)).state, 'working')
  assert.deepEqual(db.rows(), [{ session_id: 'a', state: 'working', agent: 'claude', workspace: 'W' }])
  // 再開の知らせを送れたと分かっていないので、端末に確認待ちの通知が残っているかもしれない
  assert.deepEqual(summary(await applyEvent(db, event('a', 'end', 5), 100)), { state: null, applied: true, changed: true, clears: true, ended: ['a'] })
  assert.deepEqual(db.rows(), [])
})

test('同じ内容の出来事は、変わっていないと答える', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 1), 100)
  assert.equal((await applyEvent(db, event('a', 'prompt', 2), 100)).changed, false)
  assert.equal((await applyEvent(db, event('a', 'prompt', 3, { workspace: 'W2' }), 100)).changed, true)
  assert.equal((await applyEvent(db, event('a', 'prompt', 4, { cwd: '/y' }), 100)).changed, true)
})

test('マシンを表す色を行に残し、変わったら、一覧が変わったと答える', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 1, { machine_color: '#f5a9c8' }), 100)
  assert.deepEqual(db.query('SELECT machine_color FROM sessions'), [{ machine_color: '#f5a9c8' }])
  assert.equal((await applyEvent(db, event('a', 'prompt', 2, { machine_color: '#f5a9c8' }), 100)).changed, false)
  assert.equal((await applyEvent(db, event('a', 'prompt', 3, { machine_color: '#7dcfff' }), 100)).changed, true)
  // 色を送らないフックに戻したら、色を消す
  assert.equal((await applyEvent(db, event('a', 'prompt', 4), 100)).changed, true)
  assert.deepEqual(db.query('SELECT machine_color FROM sessions'), [{ machine_color: null }])
})

test('遅れて届いた古い出来事は反映しない', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 10), 100)
  // 確認待ち（cmux に聞いていて遅れた）より先に、承認のあとの再開が届いた
  assert.equal((await applyEvent(db, event('a', 'resume', 30), 100)).applied, true)
  assert.deepEqual(summary(await applyEvent(db, event('a', 'wait', 20), 100)), { state: null, applied: false, changed: false, clears: false, ended: [] })
  assert.deepEqual(states(db), { a: 'working' })
})

test('終わったセッションを、遅れて届いた再開で作り直さない', async () => {
  const db = database()
  await applyEvent(db, event('a', 'wait', 10), 100)
  await applyEvent(db, event('a', 'end', 30), 100)
  assert.equal((await applyEvent(db, event('a', 'resume', 20), 100)).applied, false)
  assert.equal((await applyEvent(db, event('a', 'resume', 40), 100)).applied, false)
  assert.deepEqual(db.rows(), [])
})

test('終わったセッションを、終わりより前に起きた出来事で作り直さない', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 10), 100)
  await applyEvent(db, event('a', 'end', 30), 100)
  for (const name of ['wait', 'stop', 'prompt', 'start'] as const) {
    assert.equal((await applyEvent(db, event('a', name, 20), 100)).applied, false, name)
  }
  assert.deepEqual(db.rows(), [])
  // 同じ ID で再開したセッション（終わりより後の出来事）は、作り直す
  assert.equal((await applyEvent(db, event('a', 'start', 40), 100)).applied, true)
  assert.deepEqual(states(db), { a: 'idle' })
})

test('生きているセッションの一覧で消したセッションを、それより前に起きた出来事で作り直さない', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 1), 100)
  assert.deepEqual((await applyEvent(db, event('b', 'prompt', 6, { alive: { claude: ['b'] } }), 100)).ended, ['a'])
  assert.equal((await applyEvent(db, event('a', 'wait', 4), 100)).applied, false)
  assert.deepEqual(states(db), { b: 'working' })
  // 一覧のほうが間違っていて、そのあとに出来事が届いたら、作り直す
  assert.equal((await applyEvent(db, event('a', 'wait', 7), 100)).applied, true)
})

test('行の無いセッションに再開が先に届いたら、その前の確認待ちを反映しない', async () => {
  // 開始と入力を送れなかったセッションで、確認待ち（cmux に聞いていて遅れた）より先に再開が届いた
  const db = database()
  assert.equal((await applyEvent(db, event('a', 'resume', 9), 100)).applied, false)
  assert.equal((await applyEvent(db, event('a', 'wait', 8), 100)).applied, false)
  assert.deepEqual(db.rows(), [])
  assert.equal((await applyEvent(db, event('a', 'wait', 10), 100)).applied, true)
})

test('送り直された同じ出来事は、反映しない', async () => {
  // フックは、応答を受け取れなかった出来事を送り直す。確認待ちの通知を 2 回出さない
  const db = database()
  await applyEvent(db, event('a', 'prompt', 1), 100)
  assert.equal((await applyEvent(db, event('a', 'wait', 2), 100)).applied, true)
  assert.deepEqual(summary(await applyEvent(db, event('a', 'wait', 2), 100)), { state: null, applied: false, changed: false, clears: false, ended: [] })
  assert.deepEqual(states(db), { a: 'waiting' })
  // 終わりの送り直しも同じ
  assert.equal((await applyEvent(db, event('a', 'end', 3), 100)).applied, true)
  assert.equal((await applyEvent(db, event('a', 'end', 3), 100)).applied, false)
})

test('ID の付いた出来事は、ID が同じときだけ送り直しとみなす', async () => {
  const db = database()
  assert.equal((await applyEvent(db, withId('e1', event('a', 'wait', 2)), 100)).applied, true)
  assert.deepEqual(summary(await applyEvent(db, withId('e1', event('a', 'wait', 2)), 200)), { state: null, applied: false, changed: false, clears: false, ended: [] })
  // 並んで動くフックは、同じミリ秒に別の確認待ちを送ることがある
  assert.equal((await applyEvent(db, withId('e2', event('a', 'wait', 2)), 100)).applied, true)
  // 再開も、ID を残す
  assert.equal((await applyEvent(db, withId('e3', event('a', 'resume', 3)), 100)).applied, true)
  assert.equal((await applyEvent(db, withId('e3', event('a', 'resume', 3)), 100)).applied, false)
})

test('同じミリ秒に別の出来事が挟まっても、送り直しを反映しない', async () => {
  const db = database()
  for (const [id, name] of [['a', 'wait'], ['b', 'resume'], ['c', 'wait'], ['d', 'resume']] as const) {
    assert.equal((await applyEvent(db, withId(id, event('s', name, 100)), 100)).applied, true)
  }
  for (const id of ['a', 'b', 'c', 'd']) assert.equal((await applyEvent(db, withId(id, event('s', 'wait', 100)), 100)).applied, false, id)
  assert.deepEqual(states(db), { s: 'working' })
})

test('まだ届いていない知らせは、行の無いセッションの記録と一緒に消さない', async () => {
  const day = 24 * 3600_000
  const db = database()
  for (const id of ['owed', 'sent']) await applyEvent(db, event(id, 'wait', 1), 1)
  await applyEvent(db, event('owed', 'end', 2), 2)
  const { own } = await applyEvent(db, event('sent', 'end', 2), 2)
  await replacePending(db, own!, null)
  await sweep(db, 2 * day, 7 * day)
  assert.deepEqual((await allPending(db, 0)).map((p) => p.session_id), ['owed'])
  // 届く見込みが無いまま、残り続けることもない
  assert.deepEqual(await allPending(db, day), [])
  await sweep(db, 8 * day, 7 * day)
  assert.deepEqual(await allPending(db, 0), [])
})

test('時刻の無い再開を送り直しても、そのあいだに起きた確認待ちを捨てない', async () => {
  const db = database()
  await applyEvent(db, event('s', 'prompt', 50), 50)
  const resume = withId('r', { ...event('s', 'resume', 0), at: null })
  assert.equal((await applyEvent(db, resume, 100)).applied, true)
  assert.equal((await applyEvent(db, resume, 200)).applied, false)
  assert.equal((await applyEvent(db, withId('w', event('s', 'wait', 150)), 210)).applied, true)
})

test('同じミリ秒の出来事の ID を、一部が同じ別の ID と取り違えない', async () => {
  const db = database()
  for (const id of ['a,b', 'a', '"a"', 'b']) assert.equal((await applyEvent(db, withId(id, event('s', 'wait', 100)), 100)).applied, true, id)
  for (const id of ['a,b', 'a', '"a"', 'b']) assert.equal((await applyEvent(db, withId(id, event('s', 'wait', 100)), 100)).applied, false, id)
})

test('時刻の無い出来事も、ID があれば送り直しを見分ける', async () => {
  const db = database()
  const wait = withId('e1', event('a', 'wait', 0, { at: null }))
  assert.equal((await applyEvent(db, wait, 100)).applied, true)
  assert.equal((await applyEvent(db, wait, 200)).applied, false)
  // 送り直しの届いた時刻で、そのあいだに起きた出来事を古いものとして捨てない
  assert.equal((await applyEvent(db, withId('e2', event('a', 'resume', 150)), 200)).applied, true)
})

test('確認待ちと失敗のあとの出来事には、端末に残っている通知を消す知らせを付ける', async () => {
  const db = memoryDatabase()
  const clears = async (name: HookEvent['event'], at: number) => {
    const got = await applyEvent(db, event('a', name, at), 100)
    // 知らせは届いたことにする
    if (got.own) await replacePending(db, got.own, null)
    return [got.own !== null, got.changed]
  }
  assert.deepEqual(await clears('prompt', 1), [false, true])
  assert.deepEqual(await clears('wait', 2), [false, true])
  assert.deepEqual(await clears('resume', 3), [true, true])
  assert.deepEqual(await clears('stop', 4), [false, true])
  assert.deepEqual(await clears('fail', 5), [false, false])
  // 失敗のあとの開始は、待機のまま変わらないが、失敗の通知は用済みになる
  assert.deepEqual(await clears('start', 6), [true, true])
  assert.deepEqual(await clears('prompt', 7), [false, true])
  await applyEvent(db, event('a', 'wait', 8), 100)
  // 反映しなかった出来事は、何も用済みにしない
  assert.deepEqual(await clears('resume', 7), [false, false])
})

test('知らせは、出来事の反映と同時に書き、次の出来事を反映したら置き換える', async () => {
  const db = memoryDatabase()
  const notification: Notification = { kind: 'wait', title: 't', body: 'b', url: '', session_id: 'a' }
  const wait = (await applyEvent(db, withId('e2', event('a', 'wait', 2)), 100, notification)).own!
  assert.deepEqual(dataOf(wait), { type: 'notify', ...notification, at: '2', event_id: 'e2' })
  assert.equal(await isPending(db, wait), true)
  // 送り直された同じ出来事では、知らせを出さず、残っているものも消さない
  assert.equal((await applyEvent(db, withId('e2', event('a', 'wait', 2)), 100, notification)).own, null)
  assert.equal(await isPending(db, wait), true)
  // 届いたか分からないので、用済みになったら消す知らせを出す
  const resume = (await applyEvent(db, withId('e3', event('a', 'resume', 3)), 100)).own!
  assert.deepEqual(dataOf(resume), { type: 'sync', machine: 'MacBook', agent: 'claude', session_id: 'a', state: 'working', at: '3', event_id: 'e3' })
  // 前の知らせを送り終えた処理が、次の知らせを消さない
  assert.equal(await replacePending(db, wait, null), null)
  assert.equal(await isPending(db, wait), false)
  assert.equal(await isPending(db, resume), true)
  await replacePending(db, resume, null)
  assert.equal(await isPending(db, resume), false)
})

test('一覧から消えたセッションの知らせは、消えたあとも残す', async () => {
  const db = memoryDatabase()
  await applyEvent(db, event('dead', 'wait', 1), 100)
  await applyEvent(db, event('quiet', 'prompt', 1), 100)
  const got = await applyEvent(db, withId('e', event('b', 'start', 5, { alive: { claude: ['b'] } })), 100)
  assert.deepEqual(got.ended.sort(), ['dead', 'quiet'])
  assert.deepEqual(got.others.map(dataOf), [{ type: 'sync', machine: 'MacBook', agent: 'claude', session_id: 'dead', state: 'ended', at: '5', event_id: 'e' }])
  assert.equal(await isPending(db, got.others[0]!), true)
  // 終わりの送り直しで、もう一度送らない
  await applyEvent(db, event('b', 'wait', 6), 100)
  assert.equal(dataOf((await applyEvent(db, event('b', 'end', 7), 100)).own)?.state, 'ended')
  assert.equal((await applyEvent(db, event('b', 'end', 7), 100)).own, null)
})

test('終わったセッションの記録は、1 日たったら消す', async () => {
  const db = database()
  const DAY = 24 * 3600 * 1000
  await applyEvent(db, event('a', 'end', 30), 100)
  await sweep(db, 30 + DAY - 1, 7 * DAY)
  assert.equal((await applyEvent(db, event('a', 'wait', 20), 100)).applied, false)
  await sweep(db, 30 + DAY + 1, 7 * DAY)
  assert.equal((await applyEvent(db, event('a', 'wait', 20), 100)).applied, true)
})

test('古い終了の出来事では、行を消さない', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 30), 100)
  assert.deepEqual((await applyEvent(db, event('a', 'end', 20), 100)).ended, [])
  assert.deepEqual(states(db), { a: 'working' })
})

test('生きているセッションの一覧に無い行を、一覧のあるエージェントについてだけ消す', async () => {
  const db = database()
  await applyEvent(db, event('claude-dead', 'prompt', 1), 100)
  await applyEvent(db, event('claude-live', 'prompt', 2), 100)
  await applyEvent(db, event('codex-dead', 'wait', 3, { agent: 'codex' }), 100)
  await applyEvent(db, event('other-machine', 'prompt', 4, { machine: 'mini' }), 100)
  // Claude Code の一覧しか分からない（Codex の一覧は読めなかった）
  const first = await applyEvent(db, event('claude-new', 'start', 10, { alive: { claude: ['claude-live', 'claude-new'] } }), 100)
  assert.deepEqual(first.ended, ['claude-dead'])
  assert.deepEqual(Object.keys(states(db)), ['claude-live', 'claude-new', 'codex-dead', 'other-machine'])
  // Codex だけのマシンでも、Codex の落ちたセッションを消せる
  const second = await applyEvent(db, event('codex-new', 'start', 11, { agent: 'codex', alive: { codex: ['codex-new'] } }), 100)
  assert.deepEqual(second.ended, ['codex-dead'])
  assert.deepEqual(Object.keys(states(db)), ['claude-live', 'claude-new', 'codex-new', 'other-machine'])
})

test('一覧を取ったあとに出来事が届いたセッションは、一覧に無くても消さない', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 10), 100)
  // b が始まる前に取った一覧が、b の開始より遅れて届いた
  await applyEvent(db, event('b', 'start', 30), 100)
  const late = await applyEvent(db, event('a', 'stop', 20, { alive: { claude: ['a'] } }), 100)
  assert.deepEqual(late.ended, [])
  assert.deepEqual(states(db), { a: 'idle', b: 'idle' })
})

test('終了の出来事に付いた一覧に、終わるセッション自身が入っていても消える', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 10), 100)
  assert.deepEqual((await applyEvent(db, event('a', 'end', 20, { alive: { claude: ['a'] } }), 100)).ended, ['a'])
})

test('エージェントを送らない古いフックが作った行は、どの一覧にも無ければ消す', async () => {
  const db = database()
  await applyEvent(db, event('old-dead', 'prompt', 1, { agent: null }), 100)
  await applyEvent(db, event('old-live', 'prompt', 2, { agent: null }), 100)
  const got = await applyEvent(db, event('new', 'start', 10, { alive: { claude: ['new', 'old-live'], codex: [] } }), 100)
  assert.deepEqual(got.ended, ['old-dead'])
})

test('生きているセッションが多くても、1 回で反映できる', async () => {
  const db = database()
  const alive = Array.from({ length: 500 }, (_, i) => `s${i}`)
  assert.equal((await applyEvent(db, event('s0', 'start', 10, { alive: { claude: alive } }), 100)).applied, true)
})

test('急いで送った出来事にワークスペースの名前が無くても、前の名前を残す', async () => {
  const db = database()
  await applyEvent(db, event('a', 'prompt', 10), 100)
  const got = await applyEvent(db, event('a', 'stop', 20, { workspace: null }), 100)
  assert.equal(got.changed, true)
  assert.deepEqual(db.rows(), [{ session_id: 'a', state: 'idle', agent: 'claude', workspace: 'W' }])
})

test('時刻を送らない出来事は、届いた時刻で反映する', async () => {
  const db = database()
  assert.equal((await applyEvent(db, event('a', 'prompt', 0, { at: null }), 100)).applied, true)
  assert.equal((await applyEvent(db, event('a', 'stop', 0, { at: null }), 200)).applied, true)
  assert.deepEqual(states(db), { a: 'idle' })
})

test('新しい一覧で生きていたセッションを、遅れて届いた古い一覧で消さない', async () => {
  const db = database()
  await applyEvent(db, event('x', 'wait', 100), 100)
  await applyEvent(db, event('old', 'wait', 100, { agent: null }), 100)
  await applyEvent(db, event('c', 'wait', 100, { agent: 'codex' }), 100)
  await applyEvent(db, event('m', 'wait', 100, { machine: 'mini' }), 100)
  await applyEvent(db, event('a', 'prompt', 300, { alive: { claude: ['x', 'old', 'a'] } }), 300)
  const late = await applyEvent(db, event('b', 'prompt', 200, { alive: { claude: [], codex: [] } }), 400)
  assert.deepEqual(late.ended, ['c'])
  assert.deepEqual(late.others.map((p) => p.session_id), ['c'])
  assert.equal(states(db).x, 'waiting')
  assert.equal(states(db).old, 'waiting')
  assert.deepEqual((await applyEvent(db, event('n', 'prompt', 200, { machine: 'mini', alive: { claude: [] } }), 500)).ended, ['m'])
  assert.ok((await applyEvent(db, event('a', 'prompt', 400, { alive: { claude: ['a'] } }), 600)).ended.includes('x'))
})

test('同じミリ秒の終了と再開にも順序を残し、後の待ちだけを反映する', async () => {
  for (const name of ['end', 'resume'] as const) {
    const db = database()
    await applyEvent(db, event('s', name, 100, { id: 'b', seq: 2 }), 100)
    assert.equal((await applyEvent(db, event('s', 'wait', 100, { id: 'a', seq: 1 }), 100)).applied, false)
    assert.equal((await applyEvent(db, event('s', 'wait', 100, { id: 'c', seq: 3 }), 100)).applied, true)
    assert.equal((await applyEvent(db, event('s', 'end', 100, { id: 'old', seq: 1 }), 100)).applied, false)
    assert.deepEqual(states(db), { s: 'waiting' })
  }
})

test('生存一覧を取得するまでに消えたセッションの終了を取得時刻で記録し、送信元は残す', async () => {
  const db = database()
  await applyEvent(db, event('dead', 'wait', 200), 200)
  await applyEvent(db, event('new', 'start', 300), 300)
  const got = await applyEvent(db, event('sender', 'prompt', 150, { alive: { claude: [] }, alive_at: 300 }), 310)
  assert.deepEqual(got.ended, ['dead'])
  assert.deepEqual(states(db), { sender: 'working', new: 'idle' })
  assert.deepEqual(got.others.map(dataOf), [{ type: 'sync', machine: 'MacBook', agent: 'claude', session_id: 'dead', state: 'ended', at: '300', event_id: 'prompt:150' }])
  assert.equal((await applyEvent(db, event('dead', 'wait', 250), 320)).applied, false)
})

test('生存一覧の新しさは、出来事が起きた時刻ではなく、一覧を取った時刻で比べる', async () => {
  const db = database()
  await applyEvent(db, event('x', 'wait', 100), 100)
  await applyEvent(db, event('a', 'prompt', 150, { alive: { claude: ['x'] }, alive_at: 300 }), 300)
  const late = await applyEvent(db, event('b', 'prompt', 200, { alive: { claude: [] }, alive_at: 250 }), 400)
  assert.deepEqual(late.ended, [])
  assert.equal(states(db).x, 'waiting')
})

for (const name of ['wait', 'end'] as const) {
  test(`時刻の無い ${name} を別の出来事のあとに送り直しても状態を戻さない`, async () => {
    const db = database()
    await applyEvent(db, event('a', 'start', 1), 1)
    const first = event('a', name, 0, { at: null, id: 'old', alive: { claude: [] } })
    await applyEvent(db, first, 100)
    await applyEvent(db, event('a', 'prompt', 200), 200)
    await applyEvent(db, event('b', 'prompt', 210), 210)
    const again = await applyEvent(db, first, 300)
    assert.deepEqual([again.applied, states(db)], [false, { a: 'working', b: 'working' }])
  })
}

test('開始のあとに再開が入力や確認待ちより先に届いても実行中になる', async () => {
  const db = database()
  for (const [name, at] of [['start', 1], ['resume', 4], ['wait', 3], ['prompt', 2]] as const) {
    await applyEvent(db, event('s', name, at), 100)
  }
  assert.deepEqual(states(db), { s: 'working' })
})

// 状況ボードも読む表で、フックが送る出来事から実際に保存する状態までを確かめる
const { cases } = JSON.parse(readFileSync(new URL('../../hooks/test/session-state-cases.json', import.meta.url), 'utf8'))
for (const one of cases) {
  test(`状態の定義: ${one.name} → ${one.state}`, async (t) => {
    const db = database()
    if (one.turn === 'ended') await applyEvent(db, event('s', 'prompt', 1), 1)
    const name = eventFor(hookInput(one, t), null)
    if (name) {
      assert.equal(stateAfter(name), one.state)
      await applyEvent(db, event('s', name, 2), 2)
    }
    assert.deepEqual(states(db), { s: one.state })
  })
}

test('終了と再開の記録は、別のマシンやエージェントの古い出来事を妨げない', async () => {
  for (const name of ['end', 'resume'] as const) {
    const db = database()
    await applyEvent(db, event('s', name, 30), 30)
    assert.equal((await applyEvent(db, event('s', 'wait', 20), 40)).applied, false)
    assert.equal((await applyEvent(db, event('s', 'wait', 20, { machine: 'mini' }), 40)).applied, true)
    assert.equal((await applyEvent(db, event('s', 'wait', 20, { agent: 'codex' }), 40)).applied, true)
  }
})

test('時刻の無い出来事の送り直しを送信元ごとに見分ける', async () => {
  const db = database()
  for (const source of [{}, { machine: 'mini' }, { agent: 'codex' }]) {
    const wait = event('s', 'wait', 0, { at: null, id: 'e', ...source })
    assert.equal((await applyEvent(db, wait, 100)).applied, true)
    await applyEvent(db, event('s', 'end', 101, source), 101)
    assert.equal((await applyEvent(db, wait, 102)).applied, false)
  }
})

test('生存一覧は同じ ID の別のエージェントも照合し、消えた行の送信元で通知を消す', async () => {
  const db = database()
  await applyEvent(db, event('s', 'wait', 1, { agent: 'codex' }), 1)
  await applyEvent(db, event('s', 'wait', 1, { machine: 'mini' }), 1)
  const got = await applyEvent(db, event('s', 'prompt', 2, { alive_at: 3, alive: { claude: [], codex: [] } }), 2)
  assert.deepEqual(got.others.map(dataOf), [
    { type: 'sync', machine: 'MacBook', agent: 'codex', session_id: 's', state: 'ended', at: '3', event_id: 'prompt:2' },
  ])
  assert.deepEqual(db.query('SELECT machine, state FROM sessions ORDER BY machine'),
    [{ machine: 'MacBook', state: 'working' }, { machine: 'mini', state: 'waiting' }])
})

test('別のマシンの同じ ID に、同じ内容の未送信の知らせがあっても片方だけを消す', async () => {
  const db = database()
  for (const machine of ['MacBook', 'mini']) await applyEvent(db, event('s', 'wait', 1, { machine }), 1)
  db.query("UPDATE sessions SET unsent = ?", JSON.stringify({ data: { session_id: 's' }, not_before: 0 }))
  const pending = await allPending(db, 0)
  assert.equal(pending.length, 2)
  await replacePending(db, pending[0]!, null)
  assert.equal(await isPending(db, pending[0]!), false)
  assert.equal(await isPending(db, pending[1]!), true)
})

test('移行前のエージェントの無い行と終了記録、未送信の知らせ、時刻の無い出来事を残す', async () => {
  const unsent = JSON.stringify({ data: { type: 'sync', state: 'ended', session_id: 'gone' }, not_before: 123 })
  const db = memoryDatabase((file, sqlite) => {
    if (!file.startsWith('0017_')) return
    sqlite.exec(`INSERT INTO sessions (machine, session_id, cwd, state, since, updated_at, event_at, event_seq, event, event_ids)
                 VALUES ('MacBook', 's', '/x', 'waiting', 1, 2, 3, 4, 'wait', '["a","b"]');
                 INSERT INTO untimed_events VALUES ('s', 'a', 2)`)
    sqlite.prepare("INSERT INTO absent_sessions (session_id, event_at, event_seq, unsent) VALUES ('gone', 5, 6, ?)").run(unsent)
  })
  assert.deepEqual(db.query('SELECT machine, session_id, state, since, event_at, event_seq, event_ids FROM sessions'), [
    { machine: 'MacBook', session_id: 's', state: 'waiting', since: 1, event_at: 3, event_seq: 4, event_ids: '["a","b"]' },
  ])
  assert.deepEqual(db.query('SELECT session_id, event_id, received_at FROM untimed_events'), [{ session_id: 's', event_id: 'a', received_at: 2 }])
  assert.deepEqual(db.query('SELECT session_id, event_at, event_seq, unsent FROM absent_sessions'), [{ session_id: 'gone', event_at: 5, event_seq: 6, unsent }])
  assert.equal((await applyEvent(db, event('s', 'resume', 4, { agent: null }), 4)).state, 'working')
  assert.equal((await applyEvent(db, event('gone', 'wait', 4), 5)).applied, true)
})
