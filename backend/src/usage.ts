// 契約ごとの利用枠。PC が集めたものを受け取り、ウィジェットへそのまま渡す。副作用を持たない。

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
