import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUsage } from '../src/usage.ts'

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
