import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseUsage, usageAlerts, type Alerted, type UsageAccount } from '../src/usage.ts'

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

test('枠がリセットされる時刻は整数にそろえる（端末が整数として読むため）', () => {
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
/** 数字を順に届けて、そのたびに出た通知の題を並べる */
function titles(...steps: UsageAccount[][]): string[][] {
  let alerted: Alerted = {}
  return steps.map((accounts) => {
    const result = usageAlerts(alerted, accounts, at)
    alerted = result.alerted
    return result.alerts.map((n) => n.title)
  })
}

test('数字の時刻と、そのまま信じてはいけない事情を持てる', () => {
  const got = parseUsage({ accounts: [{ name: 'claude', windows: [], notice: 'last-known numbers', updated_at: 1797140000123.4 }] })
  assert.deepEqual(got, [{ name: 'claude', plan: null, windows: [], extras: [], notice: 'last-known numbers', updated_at: 1797140000123 }])
})

test('枠が残り少なくなったときと、使い切ったときに通知する', () => {
  assert.deepEqual(usageAlerts({}, one(91), at).alerts, [
    { kind: 'wait', title: '[90%] claude 5h', body: 'リセットまで 2 時間', url: '', session_id: 'usage:claude:5h' },
  ])
  assert.deepEqual(usageAlerts({}, one(100), at).alerts, [
    { kind: 'wait', title: '[100%] claude 5h', body: '枠を使い切りました。リセットまで 2 時間', url: '', session_id: 'usage:claude:5h' },
  ])
  assert.deepEqual(usageAlerts({}, one(89), at).alerts, [])
})

test('同じ枠では、しきい値ごとに 1 回だけ通知する', () => {
  assert.deepEqual(titles(one(85), one(91), one(96), one(100), one(100)), [[], ['[90%] claude 5h'], [], ['[100%] claude 5h'], []])
})

test('数字が古い控えに戻って、もう一度しきい値を越えても、通知を繰り返さない', () => {
  assert.deepEqual(titles(one(91), one(89), one(91)), [['[90%] claude 5h'], [], []])
})

test('枠がリセットされたあとにしきい値を越えたら、もう一度通知する', () => {
  const next = (used: number) => one(used, { resets_at: at + 7 * HOUR })
  assert.deepEqual(titles(one(100), next(3), next(92)), [['[100%] claude 5h'], [], ['[90%] claude 5h']])
})

test('リセットの時刻の分からない枠は、割合が大きく下がったらリセットされたとみなす', () => {
  const blind = (used: number) => one(used, { resets_at: null })
  assert.deepEqual(titles(blind(95), blind(88), blind(95), blind(10), blind(95)), [['[90%] claude 5h'], [], [], [], ['[90%] claude 5h']])
})

test('見えなくなった枠の通知の記録は、枠がリセットされる時刻まで残す', () => {
  assert.deepEqual(titles(one(95), [], one(95)), [['[90%] claude 5h'], [], []])
  const gone = usageAlerts({ 'claude:5h': { level: 90, resets_at: at - 1 } }, [], at)
  assert.deepEqual(gone.alerted, {})
})

test('対象のある枠は題に対象を出し、リセットの時刻が無ければ本文から省く', () => {
  const scoped = one(100, { scope: 'Fable', resets_at: null })
  assert.deepEqual(usageAlerts({}, scoped, at).alerts, [
    { kind: 'wait', title: '[100%] claude 5h Fable', body: '枠を使い切りました', url: '', session_id: 'usage:claude:5h:Fable' },
  ])
})
