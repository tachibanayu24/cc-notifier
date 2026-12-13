import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ALERT_AFTER_MS,
  REMIND_EVERY_MS,
  downNotification,
  overdue,
  parseHeartbeat,
  upNotification,
} from '../src/heartbeat.ts'
import { span } from '../src/notification.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const now = 1797140000000

test('マシン名の無いハートビートは受け取らない', () => {
  assert.equal(parseHeartbeat({ machine: 'mini' }), 'mini')
  assert.equal(parseHeartbeat({ machine: '' }), null)
  assert.equal(parseHeartbeat({ machine: 3 }), null)
  assert.equal(parseHeartbeat(null), null)
})

test('ハートビートが途絶えたマシンだけを選ぶ', () => {
  const rows = [
    { machine: 'fresh', seen_at: now - 4 * MIN, alerted_at: null },
    { machine: 'edge', seen_at: now - ALERT_AFTER_MS + 1, alerted_at: null },
    { machine: 'silent', seen_at: now - ALERT_AFTER_MS, alerted_at: null },
  ]
  assert.deepEqual(overdue(rows, now).map((r) => r.machine), ['silent'])
})

test('途絶えを通知したマシンは、1 日たつまでもう一度通知しない', () => {
  const row = (alertedAgo: number) => ({ machine: 'mini', seen_at: now - 3 * 24 * HOUR, alerted_at: now - alertedAgo })
  assert.deepEqual(overdue([row(REMIND_EVERY_MS - 1)], now), [])
  assert.equal(overdue([row(REMIND_EVERY_MS)], now).length, 1)
})

test('時間は、大きい単位 2 つまでで書く', () => {
  assert.equal(span(30_000), '1 分')
  assert.equal(span(17 * MIN), '17 分')
  assert.equal(span(3 * HOUR + 12 * MIN), '3 時間 12 分')
  assert.equal(span(2 * HOUR), '2 時間')
  assert.equal(span(8 * 24 * HOUR + 5 * HOUR + 40 * MIN), '8 日 5 時間')
})

test('途絶えは、対応が要る通知として出す', () => {
  assert.deepEqual(downNotification({ machine: 'mini', seen_at: now - 17 * MIN, alerted_at: null }, now), {
    kind: 'wait',
    title: '[DOWN] mini',
    body: 'ハートビートが 17 分途絶えています',
    url: '',
    session_id: 'machine:mini',
  })
})

test('戻ったら、同じまとまりの済んだ通知として出す（端末の側で、途絶えの通知が消える）', () => {
  assert.deepEqual(upNotification({ machine: 'mini', seen_at: now - 3 * HOUR, alerted_at: now - 2 * HOUR }, now), {
    kind: 'done',
    title: '[UP] mini',
    body: 'ハートビートが 3 時間ぶりに届きました',
    url: '',
    session_id: 'machine:mini',
  })
})
