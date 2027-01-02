// 確認待ちの一覧と、フックの入力から、次に送る出来事を決める。ファイルも時計も読まない。
//
// 並んで動くフックの出来事が、決めた順にバックエンドへ反映されるように、呼ぶ側は次の順で動く。
//   1. 目印を変える（足す、外す）
//   2. 出来事の時刻を取る（lib.mjs の stamp）
//   3. 目印を読み直して、ここで決める
// 時刻の新しい出来事を送るフックほど、ほかのフックが変えた目印を多く見ているので、いちばん新しい出来事が、
// すべての答えと待ちを反映した状態になる。

/** 質問を出してからこの長さ（ミリ秒）のうちに終わった手番は、質問を出して終わっただけとみなす */
export const STILL_ASKING_MS = 30_000

/** 本人に知らせた待ちか。許可を求めただけで、まだ知らせていないものは、状態にも通知にも関係しない */
const told = (w) => !w.quiet

/** 本人の答えを待っているか。`resend` は、答えが出たあとに残した目印 */
export const asking = (w) => told(w) && !w.resend

/**
 * 答えが出たときに送るもの。無ければ null。
 * `taken` は、このフックが外した待ち。`left` は、残っている待ち。`idle` は、本体の手番が終わって待機に戻っているか。
 * `ended` は、このフックが動いているあいだに、その待ちのある手番が終わったか。
 * `restore` は、送れなかったときに戻す目印
 */
export function afterAnswer({ taken, left, idle, ended = false }) {
  const last = taken.filter(told).sort((a, b) => (a.file < b.file ? -1 : 1)).at(-1)
  if (!last) return null
  const remaining = left.findLast(asking)
  if (!remaining && ended) return null
  // 答えは出ているので、次に動いたのがどのツールでも送り直す
  const restore = { actor: null, tool: '', resend: true, message: last.message }
  if (!remaining) return { event: idle ? 'stop' : 'resume', restore }
  // 本体とサブエージェントが同時に待っているときは、最後の 1 つに答えが出るまで、確認待ちのままにする。
  // 通知に出ているのは、最後に届いた待ちの本文。それに答えが出たときだけ、残っている待ちの本文で出し直す
  // （先に届いたほうに答えが出たのなら、通知はもう残っている待ちのもの）
  if (remaining.file > last.file || remaining.message === last.message) return null
  return { event: 'wait', message: remaining.message, restore }
}

/**
 * 本体の手番の始まりと終わり、セッションの始まりと終わりで送るもの。無ければ null。
 * `before` は、片付ける前の待ち。`left` は、片付けたあとに残っている待ち。`keeps` は、片付けずに残す待ちか。
 * `startedAt` はフックが始まった時刻、`now` は片付けたあとの時刻。`superseded` は、後に始まった本体の出来事が、
 * もうあるか（turns.mjs の lastTurn）。`message` は、出来事の本文
 */
export function afterTurn({ event, before, left, keeps, startedAt, now, superseded, message }) {
  const waited = before.filter(asking)
  const newest = left.findLast(asking)
  // 本体の出来事どうしは、フックが始まった順に起きている。次の手番の出来事と、このフックが動いているあいだにできた待ちを、追い越さない
  // 後の出来事が待ちを残したのなら、その待ちより後の出来事は何も送られていないので、こちらも送らない
  if (superseded && newest && waited.some((w) => w.file === newest.file)) return null
  if (superseded || (waited.length === 0 && newest)) return { event, at: startedAt, message }
  if (event === 'start' || event === 'end') return { event, at: now, message }
  // 待ちが残っていない。並んで動く答えのフックが先に送った再開より、後に起きたことにする
  if (!newest) return { event, at: now, message }
  // 片付けているあいだにできた待ちは、書いたフックが知らせる
  const kept = waited.find((w) => w.file === newest.file && keeps(w))
  if (!kept) return null
  if (kept.untilPrompt && startedAt - kept.at >= STILL_ASKING_MS) {
    // 質問のあとも作業を続けてから終わった手番は、終わったことが分かるように、最後の発言を本文にして確認待ちを送り直す
    return { event: 'wait', at: now, message: message || kept.message }
  }
  // 通知に出ているのが、いま片付けた待ちのときだけ、残っている待ちの本文で出し直す
  return kept.file === waited.at(-1).file ? null : { event: 'wait', at: now, message: kept.message }
}
