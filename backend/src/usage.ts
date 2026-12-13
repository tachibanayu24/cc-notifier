// 契約ごとの利用枠。PC が集めたものを受け取り、ウィジェットへそのまま渡す。残りが少なくなったら通知に直す。副作用を持たない。

import { span, type Notification } from './notification.ts'

export interface UsageWindow {
  /** 枠の長さ。`5h`、`7d` など */
  label: string
  /** 枠の対象（モデルの名前など）。全体の枠なら null */
  scope: string | null
  /** 使った割合。100 を超えることがある */
  used: number
  /** 枠が戻る時刻（ミリ秒）。分からなければ null */
  resets_at: number | null
}

export interface UsageAccount {
  name: string
  plan: string | null
  windows: UsageWindow[]
  extras: { label: string; value: string }[]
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
    })
  }
  return accounts
}

/** 使った割合がこれらを越えたときに知らせる。残りが少ないときと、使い切ったとき */
export const ALERT_AT = [90, 100]

const windowKey = (account: string, w: UsageWindow) => [account, w.label, w.scope].filter(Boolean).join(':')

/**
 * 前の数字からいまの数字までのあいだに、境を越えた枠の通知。
 * 枠が戻ると割合が下がるので、次に越えたときにまた知らせる。
 */
export function usageAlerts(prev: UsageAccount[], next: UsageAccount[], now: number): Notification[] {
  const before = new Map(prev.flatMap((a) => a.windows.map((w) => [windowKey(a.name, w), w.used] as const)))
  const alerts: Notification[] = []
  for (const account of next) {
    for (const w of account.windows) {
      const was = before.get(windowKey(account.name, w))
      if (was === undefined) continue
      const crossed = ALERT_AT.filter((at) => was < at && at <= w.used).pop()
      if (crossed === undefined) continue
      const left = w.resets_at !== null && w.resets_at > now ? `戻るまで ${span(w.resets_at - now)}` : null
      alerts.push({
        kind: 'wait',
        title: `[${crossed}%] ${[account.name, w.label, w.scope].filter(Boolean).join(' ')}`,
        body: [crossed >= 100 ? '枠を使い切りました' : null, left].filter(Boolean).join('。') || `${crossed}% を使いました`,
        url: '',
        session_id: `usage:${windowKey(account.name, w)}`,
      })
    }
  }
  return alerts
}
