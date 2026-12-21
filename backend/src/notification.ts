/** 端末に出す通知。FCM の data メッセージ（`type: notify`）の中身になる */
export interface Notification {
  /**
   * `done` は済んだもの、`wait` は対応が要るもの、`help` は LLM が本人を呼んだもの。
   * 端末は種類ごとに目立たせ方を変え、`done` が届くと同じまとまりの `wait` を消す（`help` は消さない）
   */
  kind: 'done' | 'wait' | 'help'
  title: string
  body: string
  /** タップで開く URL。空ならアプリを開く */
  url: string
  /** 通知をまとめる単位。同じ値、同じ kind の通知は上書きされる。セッションの通知ではセッションの ID */
  session_id: string
}

const UNITS: [number, string][] = [
  [24 * 3600_000, '日'],
  [3600_000, '時間'],
  [60_000, '分'],
]

/** 時間の長さを、大きい単位 2 つまでで書く。1 分に満たなければ 1 分 */
export function span(ms: number): string {
  const parts: string[] = []
  let rest = Math.max(ms, 60_000)
  for (const [size, unit] of UNITS) {
    const n = Math.floor(rest / size)
    rest -= n * size
    if (n > 0 && parts.length < 2) parts.push(`${n} ${unit}`)
    else if (parts.length > 0) break
  }
  return parts.join(' ')
}
