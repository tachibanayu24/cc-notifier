// 常時動かすマシンが送る、生存の知らせ。途絶えたことと戻ったことを通知に直す。副作用を持たない。

import { span, type Notification } from './notification.ts'

export interface MachineRow {
  machine: string
  /** 最後に知らせが届いた時刻（ミリ秒） */
  seen_at: number
  /** 途絶えを最後に知らせた時刻（ミリ秒）。知らせが届いているあいだは null */
  alerted_at: number | null
}

/** 知らせがこれだけ途絶えたら通知する。5 分おきの知らせを 3 回続けて落とした長さ */
export const ALERT_AFTER_MS = 15 * 60_000
/** 途絶えたままのマシンを、もう一度知らせる間隔。最初の通知を見落としても、止まったままにしないため */
export const REMIND_EVERY_MS = 24 * 3600_000

export function parseHeartbeat(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const machine = (body as Record<string, unknown>).machine
  return typeof machine === 'string' && machine.length > 0 ? machine.slice(0, 80) : null
}

/** いま途絶えを知らせるべきマシン。 */
export function overdue<T extends MachineRow>(rows: T[], now: number): T[] {
  return rows.filter((r) =>
    r.alerted_at === null ? now - r.seen_at >= ALERT_AFTER_MS : now - r.alerted_at >= REMIND_EVERY_MS,
  )
}

const tag = (machine: string) => `machine:${machine}`

export function downNotification(row: MachineRow, now: number): Notification {
  return {
    kind: 'wait',
    title: `[DOWN] ${row.machine}`,
    body: `${span(now - row.seen_at)}、生存の知らせが届いていません`,
    url: '',
    session_id: tag(row.machine),
  }
}

export function upNotification(row: MachineRow, now: number): Notification {
  return {
    kind: 'done',
    title: `[UP] ${row.machine}`,
    body: `${span(now - row.seen_at)}ぶりに、生存の知らせが届きました`,
    url: '',
    session_id: tag(row.machine),
  }
}
