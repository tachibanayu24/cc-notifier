import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claude } from '../agents/claude.mjs'

export function subagentRecord(path, id, at, meta = {}) {
  const dir = join(path.slice(0, -'.jsonl'.length), 'subagents')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify(meta))
  const log = join(dir, `agent-${id}.jsonl`)
  writeFileSync(log, '')
  utimesSync(log, at / 1000, at / 1000)
  return log
}

/** Claude Code の入力と会話記録から、フックが判定に使う入力を作る */
export function hookInput({ turn, background, recordAgeSeconds }, t) {
  const background_tasks = background.map((type) => ({ type, status: 'running' }))
  const input = { hook_event_name: 'Stop', background_tasks }
  if (turn === 'running') Object.assign(input, { hook_event_name: 'UserPromptSubmit', prompt: '続けて' })
  if (turn === 'waiting') Object.assign(input, { hook_event_name: 'Notification', notification_type: 'permission_prompt' })
  const now = 1_800_000_000_000
  if (recordAgeSeconds) {
    const dir = mkdtempSync(join(tmpdir(), 'agent-notifier-state-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    input.transcript_path = join(dir, 's.jsonl')
    recordAgeSeconds.forEach((age, i) => subagentRecord(input.transcript_path, i, now - age * 1000))
  }
  return claude.normalize(input, now)
}
