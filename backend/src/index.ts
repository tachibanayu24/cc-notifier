import { Hono } from 'hono'
import { bearerAuth } from './auth'
import { helpNotification, notificationFor, orderSessions, parseEvent, parseHelp, stateAfter, type State } from './events'
import { FcmInvalidTokenError, sendFcm, type FcmEnv, type FcmPriority } from './fcm'
import { downNotification, overdue, parseHeartbeat, upNotification, type MachineRow } from './heartbeat'
import type { Notification } from './notification'
import { parseUsage, usageAlerts, type Alerted } from './usage'

type Bindings = FcmEnv & { DB: D1Database; SHARED_SECRET: string }

interface SessionRow {
  session_id: string
  machine: string
  workspace: string | null
  name: string | null
  cwd: string
  url: string | null
  state: State
  since: number
}

/** 出来事が届かなくなったセッションを消すまでの時間。落ちたマシンの行を残さないため */
const STALE_AFTER_MS = 7 * 24 * 3600 * 1000
/** 生きていると分かったセッションの行を、延命のために書き直す間隔。出来事のたびに書くと D1 の書き込みが増える */
const KEEP_ALIVE_EVERY_MS = 24 * 3600 * 1000

const app = new Hono<{ Bindings: Bindings }>()

app.get('/health', (c) => c.json({ ok: true, ts: Date.now() }))

app.use('/v1/*', bearerAuth)

app.post('/v1/devices/register', async (c) => {
  const body = await c.req.json<{ device_id?: string; fcm_token?: string; name?: string }>().catch(() => null)
  if (!body?.device_id || !body.fcm_token) {
    return c.json({ error: 'device_id and fcm_token required' }, 400)
  }
  // アプリを入れ直すと device_id が変わるので、同じトークンの古い行を消す
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM devices WHERE fcm_token = ? AND id != ?').bind(body.fcm_token, body.device_id),
    c.env.DB.prepare(
      `INSERT INTO devices (id, fcm_token, name, registered_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET fcm_token = excluded.fcm_token, name = excluded.name,
                                     registered_at = excluded.registered_at`,
    ).bind(body.device_id, body.fcm_token, body.name ?? null, Date.now()),
  ])
  return c.json({ ok: true })
})

/** 登録されている全端末へ送る。FCM が無効と答えたトークンは消す。返り値は届けられた件数。 */
async function push(env: Bindings, data: Record<string, string>, priority: FcmPriority): Promise<number> {
  const rows = await env.DB.prepare('SELECT fcm_token FROM devices').all<{ fcm_token: string }>()
  const tokens = (rows.results ?? []).map((r) => r.fcm_token)
  const results = await Promise.allSettled(tokens.map((token) => sendFcm(env, { token, data }, priority)))
  const invalid: string[] = []
  let sent = 0
  for (const r of results) {
    if (r.status === 'fulfilled') sent++
    else if (r.reason instanceof FcmInvalidTokenError) invalid.push(r.reason.token)
    else console.error('FCM send failed', r.reason instanceof Error ? r.reason.message : r.reason)
  }
  if (invalid.length > 0) {
    await env.DB.prepare(`DELETE FROM devices WHERE fcm_token IN (${invalid.map(() => '?').join(',')})`)
      .bind(...invalid)
      .run()
  }
  return sent
}

/** 通知として出す。寝ている端末も起こす */
const notify = (env: Bindings, notification: Notification): Promise<number> =>
  push(env, { type: 'notify', ...notification }, 'high')

app.post('/v1/events', async (c) => {
  const event = parseEvent(await c.req.json().catch(() => null))
  if (!event) return c.json({ error: 'invalid event' }, 400)
  const db = c.env.DB
  const now = Date.now()

  const current = await db
    .prepare('SELECT state, workspace, name, url FROM sessions WHERE session_id = ?')
    .bind(event.session_id)
    .first<Pick<SessionRow, 'state' | 'workspace' | 'name' | 'url'>>()
  const state = stateAfter(event.event)

  const writes: D1PreparedStatement[] = []
  if (state === null) {
    writes.push(db.prepare('DELETE FROM sessions WHERE session_id = ?').bind(event.session_id))
  } else {
    writes.push(
      db
        .prepare(
          `INSERT INTO sessions (session_id, machine, workspace, name, cwd, url, state, since, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
           ON CONFLICT(session_id) DO UPDATE SET
             machine = excluded.machine, workspace = excluded.workspace, name = excluded.name,
             cwd = excluded.cwd, url = excluded.url, updated_at = excluded.updated_at,
             since = CASE WHEN sessions.state = excluded.state THEN sessions.since ELSE excluded.since END,
             state = excluded.state`,
        )
        .bind(event.session_id, event.machine, event.workspace, event.name, event.cwd, event.url, state, now),
    )
  }
  if (event.alive) {
    // そのマシンでもう動いていないセッション（落ちて、終了の出来事を送れなかったもの）を消す
    const alive = state === null ? event.alive.filter((id) => id !== event.session_id) : [...event.alive, event.session_id]
    writes.push(
      db
        .prepare(`DELETE FROM sessions WHERE machine = ? AND session_id NOT IN (${alive.map(() => '?').join(',') || "''"})`)
        .bind(event.machine, ...alive),
    )
  }
  const removeAt = event.alive ? writes.length - 1 : -1
  if (event.alive && event.alive.length > 0) {
    // 出来事は無いが生きているセッションが、古い行として消されないようにする
    writes.push(
      db
        .prepare(
          `UPDATE sessions SET updated_at = ? WHERE machine = ? AND updated_at < ?
           AND session_id IN (${event.alive.map(() => '?').join(',')})`,
        )
        .bind(now, event.machine, now - KEEP_ALIVE_EVERY_MS, ...event.alive),
    )
  }
  const results = await db.batch(writes)
  const removedOthers = removeAt >= 0 && (results[removeAt]?.meta.changes ?? 0) > 0

  const machines = await db.prepare('SELECT COUNT(DISTINCT machine) AS n FROM sessions').first<{ n: number }>()
  const notification = notificationFor(event, machines?.n ?? 1)
  const changed =
    removedOthers ||
    state !== (current?.state ?? null) ||
    (state !== null &&
      (event.workspace !== (current?.workspace ?? null) || event.name !== (current?.name ?? null) || event.url !== (current?.url ?? null)))

  let pushed = 0
  if (notification) {
    pushed = await notify(c.env, notification)
  } else if (changed) {
    // 通知は出さず、ウィジェットを更新させる。寝ている端末を起こすほどではないので通常の優先度
    pushed = await push(c.env, { type: 'sync', session_id: event.session_id, state: state ?? 'ended' }, 'normal')
  }
  return c.json({ ok: true, state, notified: notification !== null, pushed })
})

app.post('/v1/help', async (c) => {
  const help = parseHelp(await c.req.json().catch(() => null))
  if (!help) return c.json({ error: 'machine, cwd and message required' }, 400)
  // セッションを持たないマシン（無人のジョブ）から呼ばれても、どのマシンかが題で分かるように数える
  const machines = await c.env.DB.prepare(
    'SELECT COUNT(*) AS n FROM (SELECT machine FROM sessions UNION SELECT ?)',
  )
    .bind(help.machine)
    .first<{ n: number }>()
  const pushed = await notify(c.env, helpNotification(help, machines?.n ?? 1))
  return c.json({ ok: true, pushed })
})

app.get('/v1/sessions', async (c) => {
  const db = c.env.DB
  const now = Date.now()
  const rows = await db
    .prepare('SELECT session_id, machine, workspace, name, cwd, url, state, since FROM sessions WHERE updated_at >= ?')
    .bind(now - STALE_AFTER_MS)
    .all<SessionRow>()
  c.executionCtx.waitUntil(
    db.prepare('DELETE FROM sessions WHERE updated_at < ?').bind(now - STALE_AFTER_MS).run().catch(() => {}),
  )
  return c.json({ now, sessions: orderSessions(rows.results ?? []) })
})

app.post('/v1/usage', async (c) => {
  const accounts = parseUsage(await c.req.json().catch(() => null))
  if (!accounts) return c.json({ error: 'invalid usage' }, 400)
  const json = JSON.stringify(accounts)
  // 内容が変わっていなければ書かない。D1 の書き込みを増やさないため
  const current = await c.env.DB.prepare('SELECT accounts, alerted FROM usage WHERE id = 1').first<{
    accounts: string
    alerted: string
  }>()
  if (current?.accounts === json) return c.json({ ok: true, changed: false, notified: 0 })
  const now = Date.now()
  const { alerts, alerted } = usageAlerts(current ? (JSON.parse(current.alerted) as Alerted) : {}, accounts, now)
  await c.env.DB.prepare(
    `INSERT INTO usage (id, accounts, alerted, updated_at) VALUES (1, ?1, ?2, ?3)
     ON CONFLICT(id) DO UPDATE SET accounts = excluded.accounts, alerted = excluded.alerted, updated_at = excluded.updated_at`,
  )
    .bind(json, JSON.stringify(alerted), now)
    .run()
  for (const alert of alerts) await notify(c.env, alert)
  return c.json({ ok: true, changed: true, notified: alerts.length })
})

app.get('/v1/usage', async (c) => {
  const row = await c.env.DB.prepare('SELECT accounts, updated_at FROM usage WHERE id = 1').first<{
    accounts: string
    updated_at: number
  }>()
  return c.json({ now: Date.now(), updated_at: row?.updated_at ?? null, accounts: row ? JSON.parse(row.accounts) : [] })
})

app.post('/v1/heartbeat', async (c) => {
  const machine = parseHeartbeat(await c.req.json().catch(() => null))
  if (!machine) return c.json({ error: 'machine required' }, 400)
  const db = c.env.DB
  const now = Date.now()
  const row = await db
    .prepare('SELECT machine, seen_at, alerted_at FROM heartbeats WHERE machine = ?')
    .bind(machine)
    .first<MachineRow>()
  await db
    .prepare(
      `INSERT INTO heartbeats (machine, seen_at, alerted_at) VALUES (?, ?, NULL)
       ON CONFLICT(machine) DO UPDATE SET seen_at = excluded.seen_at, alerted_at = NULL`,
    )
    .bind(machine, now)
    .run()
  const recovered = row !== null && row.alerted_at !== null
  if (recovered) await notify(c.env, upNotification(row, now))
  return c.json({ ok: true, recovered })
})

/** 見張りから外す。マシンをやめるときに呼ぶ。呼ばなければ、途絶えとして通知が続く */
app.delete('/v1/heartbeat/:machine', async (c) => {
  const result = await c.env.DB.prepare('DELETE FROM heartbeats WHERE machine = ?').bind(c.req.param('machine')).run()
  return c.json({ ok: true, removed: result.meta.changes > 0 })
})

/** ハートビートが途絶えたマシンを通知する。Cron Trigger から呼ばれる */
async function alertSilentMachines(env: Bindings): Promise<void> {
  const now = Date.now()
  const rows = await env.DB.prepare('SELECT machine, seen_at, alerted_at FROM heartbeats').all<MachineRow>()
  for (const row of overdue(rows.results ?? [], now)) {
    // 通知してから印を付ける。印だけが付いて通知が出ないと、1 日のあいだ気づけない
    await notify(env, downNotification(row, now))
    await env.DB.prepare('UPDATE heartbeats SET alerted_at = ? WHERE machine = ?').bind(now, row.machine).run()
  }
}

export default {
  fetch: app.fetch,
  scheduled: (_controller, env, ctx) => ctx.waitUntil(alertSilentMachines(env)),
} satisfies ExportedHandler<Bindings>
