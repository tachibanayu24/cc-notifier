// セッションの状態の定義（session-state-cases.json）のとおりに、フックが出来事を送ることを確かめる。
// 同じ表を、状況ボード（別のリポジトリ）のテストも読む
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { hookInput } from './session-state.mjs'
import { eventFor } from '../agents/claude.mjs'

const { cases } = JSON.parse(readFileSync(new URL('./session-state-cases.json', import.meta.url), 'utf8'))

for (const one of cases) {
  test(`状態の定義: ${one.name} → ${one.state}`, (t) => {
    const expected = one.turn === 'ended' ? (one.state === 'working' ? null : 'stop') : one.turn === 'waiting' ? 'wait' : 'prompt'
    assert.equal(eventFor(hookInput(one, t), null), expected)
  })
}
