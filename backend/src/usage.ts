// 契約ごとの利用枠。PC が集めたものを受け取り、ウィジェットへそのまま渡す。残りが少なくなったら通知に直す。副作用を持たない。

import { span, type Notification } from './notification.ts'

export interface UsageWindow {
  /** 枠の長さ。`5h`、`7d` など */
  label: string
  /** 枠の対象（モデルの名前など）。全体の枠なら null */
  scope: string | null
  /** 使った割合。100 を超えることがある */
  used: number
  /** 枠がリセットされる時刻（ミリ秒）。分からなければ null */
  resets_at: number | null
}

export interface UsageAccount {
  name: string
  plan: string | null
  windows: UsageWindow[]
  extras: { label: string; value: string }[]
  /** 数字をそのまま信じてはいけない事情（止められている、取り直せない、など）。無ければ項目ごと省く */
  notice?: string
  /** 数字を取った時刻（ミリ秒）。分からなければ項目ごと省く */
  updated_at?: number
}

const MAX_ACCOUNTS = 12
const MAX_ITEMS = 12

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value.slice(0, 80) : null
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null
const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null) : []

function parseWindow(raw: Record<string, unknown>): UsageWindow | null {
  const label = text(raw.label)
  const used = number(raw.used)
  if (!label || used === null) return null
  const resetsAt = number(raw.resets_at)
  return { label, scope: text(raw.scope), used: Math.max(0, used), resets_at: resetsAt === null ? null : Math.round(resetsAt) }
}

/** 届いた本文を、保存する形にそろえる。項目の順を固定するので、同じ内容は同じ JSON になる。 */
export function parseUsage(body: unknown): UsageAccount[] | null {
  if (typeof body !== 'object' || body === null) return null
  const raws = (body as Record<string, unknown>).accounts
  if (!Array.isArray(raws)) return null
  const accounts: UsageAccount[] = []
  for (const raw of list(raws).slice(0, MAX_ACCOUNTS)) {
    const name = text(raw.name)
    if (!name) continue
    const notice = text(raw.notice)
    const updatedAt = number(raw.updated_at)
    accounts.push({
      name,
      plan: text(raw.plan),
      windows: list(raw.windows)
        .map(parseWindow)
        .filter((w): w is UsageWindow => w !== null)
        .slice(0, MAX_ITEMS),
      extras: list(raw.extras)
        .map((e) => ({ label: text(e.label), value: text(e.value) }))
        .filter((e): e is { label: string; value: string } => e.label !== null && e.value !== null)
        .slice(0, MAX_ITEMS),
      ...(notice === null ? {} : { notice }),
      ...(updatedAt === null ? {} : { updated_at: Math.round(updatedAt) }),
    })
  }
  return accounts
}

/** 使った割合がこれらのしきい値に届いたら通知する。残りが少ないときと、使い切ったとき */
export const ALERT_AT = [90, 100]
/** リセットの時刻がこれより先へ動いたら、枠がリセットされたとみなす。同じ枠でも、取り方によって数分ずれるため */
const SAME_WINDOW_MS = 10 * 60_000

/** 枠ごとの、通知済みのしきい値。同じ枠で通知を繰り返さないために持つ */
export type Alerted = Record<string, { level: number; resets_at: number | null }>

const windowKey = (account: string, w: UsageWindow) => [account, w.label, w.scope].filter(Boolean).join(':')

/** 前に通知したときから、枠がリセットされたか。 */
function renewed(before: Alerted[string], w: UsageWindow): boolean {
  if (before.resets_at !== null && w.resets_at !== null) return w.resets_at - before.resets_at > SAME_WINDOW_MS
  // リセットの時刻が分からないときは、割合で見る。古い控えに戻っただけの小さな下がりは、戻ったとみなさない
  return w.used < before.level / 2
}

/**
 * いまの数字で出す通知と、次に渡す通知済みの記録。
 * 通知するのは、その枠でまだ通知していないしきい値に届いたときだけ。
 */
export function usageAlerts(alerted: Alerted, accounts: UsageAccount[], now: number): { alerts: Notification[]; alerted: Alerted } {
  // 見えなくなった枠の記録も、枠がリセットされる時刻までは残す。数字が一時的に取れないだけのことがある
  const next: Alerted = Object.fromEntries(
    Object.entries(alerted).filter(([, a]) => a.resets_at === null || a.resets_at > now),
  )
  const alerts: Notification[] = []
  for (const account of accounts) {
    for (const w of account.windows) {
      const key = windowKey(account.name, w)
      const before = alerted[key]
      const done = before && !renewed(before, w) ? before.level : 0
      const level = ALERT_AT.filter((at) => at <= w.used).pop() ?? 0
      if (level <= done) {
        if (before && done === 0) delete next[key]
        continue
      }
      next[key] = { level, resets_at: w.resets_at }
      const left = w.resets_at !== null && w.resets_at > now ? `リセットまで ${span(w.resets_at - now)}` : null
      alerts.push({
        kind: 'wait',
        title: `[${level}%] ${[account.name, w.label, w.scope].filter(Boolean).join(' ')}`,
        body: [level >= 100 ? '枠を使い切りました' : null, left].filter(Boolean).join('。') || `${level}% を使いました`,
        url: '',
        session_id: `usage:${key}`,
      })
    }
  }
  return { alerts, alerted: next }
}
