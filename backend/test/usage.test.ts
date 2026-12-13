import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUsage, usageAlerts } from '../src/usage.ts'

const claude = {
  name: 'claude',
  plan: 'Max',
  windows: [
    { label: '5h', scope: null, used: 12, resets_at: 1797164682000 },
    { label: '7d', scope: 'Fable', used: 41.4, resets_at: 1797616800000 },
  ],
  extras: [{ label: 'credits', value: '62,274' }],
}

test('契約と枠を、決まった形にそろえる', () => {
  assert.deepEqual(parseUsage({ accounts: [claude] }), [claude])
})

test('省かれた項目は null や空にそろえる', () => {
  assert.deepEqual(parseUsage({ accounts: [{ name: 'codex', windows: [{ label: '7d', used: 16 }] }] }), [
    { name: 'codex', plan: null, windows: [{ label: '7d', scope: null, used: 16, resets_at: null }], extras: [] },
  ])
})

test('使った割合は 0 以上に収め、上は切らない（超過を見せるため）', () => {
  const of = (used: unknown) => parseUsage({ accounts: [{ name: 'a', windows: [{ label: '7d', used }] }] })?.[0]?.windows[0]?.used
  assert.equal(of(-5), 0)
  assert.equal(of(130), 130)
})

test('枠が戻る時刻は整数にそろえる（端末が整数として読むため）', () => {
  const got = parseUsage({ accounts: [{ name: 'a', windows: [{ label: '7d', used: 1, resets_at: 1797616800123.5 }] }] })
  assert.equal(got?.[0]?.windows[0]?.resets_at, 1797616800124)
})

test('名前の無い契約と、形の合わない枠は捨てる', () => {
  const got = parseUsage({
    accounts: [{ windows: [] }, { name: 'a', windows: [{ label: '7d' }, { used: 3 }, { label: '5h', used: 'x' }, null] }],
  })
  assert.deepEqual(got, [{ name: 'a', plan: null, windows: [], extras: [] }])
})

test('形の合わない入力は受け付けない', () => {
  assert.equal(parseUsage(null), null)
  assert.equal(parseUsage({}), null)
  assert.equal(parseUsage({ accounts: 'x' }), null)
})

test('同じ内容は、同じ文字列になる（変わったときだけ書くため）', () => {
  const again = { extras: claude.extras, windows: claude.windows, plan: claude.plan, name: claude.name, updatedAt: 123 }
  assert.equal(JSON.stringify(parseUsage({ accounts: [again] })), JSON.stringify(parseUsage({ accounts: [claude] })))
})

const HOUR = 3600_000
const at = 1797140000000
const one = (used: number, extra: Record<string, unknown> = {}) =>
  parseUsage({ accounts: [{ name: 'claude', windows: [{ label: '5h', used, resets_at: at + 2 * HOUR, ...extra }] }] })!

test('枠が残り少なくなったときと、使い切ったときに知らせる', () => {
  assert.deepEqual(usageAlerts(one(85), one(91), at), [
    { kind: 'wait', title: '[90%] claude 5h', body: '戻るまで 2 時間', url: '', session_id: 'usage:claude:5h' },
  ])
  assert.deepEqual(usageAlerts(one(95), one(100), at), [
    { kind: 'wait', title: '[100%] claude 5h', body: '枠を使い切りました。戻るまで 2 時間', url: '', session_id: 'usage:claude:5h' },
  ])
})

test('2 つの境を一度に越えたら、大きいほうだけを知らせる', () => {
  assert.deepEqual(usageAlerts(one(80), one(104), at).map((n) => n.title), ['[100%] claude 5h'])
})

test('境を越えたあとは、同じ枠でもう知らせない', () => {
  assert.deepEqual(usageAlerts(one(91), one(96), at), [])
  assert.deepEqual(usageAlerts(one(100), one(120), at), [])
})

test('枠が戻ったあと、もう一度越えたら知らせる', () => {
  assert.deepEqual(usageAlerts(one(100), one(3), at), [])
  assert.equal(usageAlerts(one(3), one(90), at).length, 1)
})

test('前の数字が無い枠は、越えたところを見ていないので知らせない', () => {
  assert.deepEqual(usageAlerts([], one(95), at), [])
})

test('対象のある枠は題に対象を出し、戻る時刻が無ければ本文から省く', () => {
  const scoped = (used: number) => one(used, { scope: 'Fable', resets_at: null })
  assert.deepEqual(usageAlerts(scoped(10), scoped(100), at), [
    { kind: 'wait', title: '[100%] claude 5h Fable', body: '枠を使い切りました', url: '', session_id: 'usage:claude:5h:Fable' },
  ])
})
