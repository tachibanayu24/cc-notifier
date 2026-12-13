// フックから届く出来事を、セッションの状態と通知に直す。副作用を持たない。

export const EVENTS = ['start', 'prompt', 'wait', 'resume', 'stop', 'end'] as const
export type EventName = (typeof EVENTS)[number]
export type State = 'working' | 'waiting' | 'idle'

export interface HookEvent {
  machine: string
  session_id: string
  event: EventName
  cwd: string
  workspace: string | null
  name: string | null
  /** Claude アプリでこのセッションを開く URL。Remote Control につながっていなければ null */
  url: string | null
  message: string | null
  /** 本人の最後の入力からの秒数。分からなければ null */
  turn_seconds: number | null
  /** そのマシンで生きているセッションの ID。これに無い行は消す。送られなければ null */
  alive: string[] | null
}

export interface Notification {
  kind: 'done' | 'wait'
  title: string
  body: string
  url: string
  session_id: string
}

/** これより短い手番は、端末の前で見ているはずなので知らせない */
export const MIN_TURN_SECONDS = 60
export const BODY_LIMIT = 300

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null

export function parseEvent(body: unknown): HookEvent | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as Record<string, unknown>
  const machine = text(b.machine)
  const session_id = text(b.session_id)
  const cwd = text(b.cwd)
  const event = EVENTS.find((e) => e === b.event)
  if (!machine || !session_id || !cwd || !event) return null
  return {
    machine,
    session_id,
    event,
    cwd,
    workspace: text(b.workspace),
    name: text(b.name),
    url: text(b.url),
    message: text(b.message),
    turn_seconds: typeof b.turn_seconds === 'number' && Number.isFinite(b.turn_seconds) ? b.turn_seconds : null,
    alive: Array.isArray(b.alive) ? b.alive.filter((id): id is string => typeof id === 'string') : null,
  }
}

/** 出来事のあとの状態。null はセッションが無くなったことを表す。 */
export function stateAfter(event: EventName): State | null {
  switch (event) {
    case 'start':
      // 始まったばかりのセッションは入力を待っている。手番の途中で落ちたものを再開したときも同じ
      return 'idle'
    case 'prompt':
    case 'resume':
      return 'working'
    case 'wait':
      return 'waiting'
    case 'stop':
      return 'idle'
    case 'end':
      return null
  }
}

function cut(message: string | null): string {
  const flat = (message ?? '').split(/\s+/).filter(Boolean).join(' ')
  return flat.length > BODY_LIMIT ? flat.slice(0, BODY_LIMIT - 1) + '…' : flat
}

export function notificationFor(e: HookEvent, machineCount: number): Notification | null {
  let kind: Notification['kind']
  if (e.event === 'stop') {
    if (e.turn_seconds !== null && e.turn_seconds < MIN_TURN_SECONDS) return null
    kind = 'done'
  } else if (e.event === 'wait') {
    kind = 'wait'
  } else {
    return null
  }
  const label = kind === 'done' ? 'DONE' : 'WAIT'
  const place = e.workspace ?? e.cwd.split('/').filter(Boolean).pop() ?? 'Claude Code'
  const machine = machineCount > 1 ? ` · ${e.machine}` : ''
  return {
    kind,
    title: `[${label}] ${place}${machine}`,
    body: cut(e.message) || label,
    url: e.url ?? '',
    session_id: e.session_id,
  }
}

const ORDER: Record<string, number> = { waiting: 0, working: 1, idle: 2 }

export function orderSessions<T extends { state: string; since: number }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || b.since - a.since)
}
