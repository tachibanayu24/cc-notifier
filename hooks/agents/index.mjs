// 対応しているエージェントの一覧。
//
// エージェントを足すときは、agents/<名前>.mjs に次の形の定義を書いて、ここに並べる。
// フックの設定では、コマンドの最後にその `id` を付けて呼ぶ。
//
//   id               出来事に付けて送る名前。アプリはこれで表示を選ぶ
//   command          エージェントのプロセスの名前
//   sessionEnv       エージェントが、自分の起動したコマンドに渡す、セッションの ID の環境変数
//   eventFor(input, waiting)   フックの入力が表す出来事の名前（start、prompt、wait、resume、stop、fail、end）。
//                              送らないものは null。`waiting` は確認待ちの目印（`{actor, tool}` の配列）で、
//                              確認待ちでなければ null。`request` は、許可を求めただけで、まだ本人に知らせない
//                              （目印だけを書いて、送らない）
//   waitingFor(input)          確認待ちの入力から作る目印 `{actor, tool}`。待っているサブエージェントの ID
//                              （本体なら空文字、分からなければ null）と、ツールの名前（分からなければ空文字）。
//                              対応を取るのに使える項目があれば足す（lib.mjs の addWaiting）
//   messageFor(input, event)   通知の本文。確認待ちの理由、最後の発言、エラーの文面
//   turnSeconds(input, now)    手番にかかった秒数。分からなければ null。本人が止めた手番は 0
//   url(env, input)            スマホでこのセッションを開く URL（https）。無ければ null。
//                              `input` は、エージェントの外で動くコマンド（agent-notify）から呼ばれたときは null
//   hurried(input)             エージェントがすぐ打ち切るフックか。true なら、cmux に聞かずに短い期限で送る
//   open(input, event, where, at)  送ってよいセッションなら `{name}`（セッションの名前。無ければ null）、
//                              人が向き合っていないセッションなら false。
//                              動いているセッションの一覧を残さないエージェントは、ここで書き残す。`at` はフックが始まった時刻
//   aliveSessionIds(where)     このマシンで生きているセッションの ID。分からなければ null
//
// `input` は、フックが標準入力で受け取る JSON。session_id、cwd、hook_event_name の名前が違うエージェントは、
// 定義に `normalize(input, now)` を足して、この 3 つの名前にそろえた入力を返す。
// ツールの名前（tool_name）と、サブエージェントの ID（agent_id）も、あれば同じ名前にそろえる。
// 出来事を決めるのに、入力に無いこと（会話記録にある設定など）が要るときも、ここで読んで足す（eventFor はファイルを読まない）。
// 本体の停止後に記録の更新が途絶えたかを調べる場合は、normalize で再確認の時刻（checkAt）と更新停止の有無（stalled）を足す。
// recheck(input) は、出来事を送らない場合に再確認のプロセスに渡す最小限の入力を返す。再確認が不要なら null。
// hasSessionList(where) は、再確認で生存を確かめるための一覧がこのマシンにあるかを返す。
// 確認待ちの扱いがほかと違うエージェントは、定義に次のものを足す。
//   announces(input, waiting, now)   `wait` の入力が知らせている、`request` で書いた目印。無ければ null
//   answeredBy(waiting, input)       目印のうち、この入力で答えが出たもの。省くと、同じツールが動いたもの（lib.mjs の answered）
//   outlives(entry, input)           本体の手番が始まっても（`prompt`）、終わっても（`stop`）、続いている目印か。省くと、残さない
// フックが標準出力に返事を返す決まりのエージェントは、定義に `reply(raw)`（フックの入力から、返す文字列を作る）を足す。
// フックとは別に、手番の終わりを引数で知らせるエージェントは、定義に `notified(payload, where)`（引数の JSON から、
// 同じことを表すフックの入力を作る。手番が始まった時刻が分かれば `started_at` に入れる。送らないものは null）を足す。
// open が返すものに `detached: true` を足すと、フックの環境変数（cmux のワークスペース）を、そのセッションのものとして使わない。
// 本体の手番が終わってもサブエージェントが動き続けるエージェントは、定義に `subagentsOutliveTurn: true` を足す。
// 本体の手番が止まっているあいだに確認待ちに答えが出たら、実行中ではなく待機に戻す。
// agent_id のある入力は、確認待ちとその答えだけを送る（サブエージェントの始まりと終わりは、セッションの手番ではない）。
// `where` は `{home, env, machine}`。

import { findAncestor } from '../lib.mjs'
import { agy } from './agy.mjs'
import { claude } from './claude.mjs'
import { codex } from './codex.mjs'

export const AGENTS = { claude, codex, agy }

const list = Object.values(AGENTS)

/**
 * このマシンで生きているセッションの ID を、エージェントごとに分けたもの。
 * 一覧が分からないエージェントは入れない。バックエンドは、入っているエージェントの行だけを一覧と突き合わせて消す。
 */
export function aliveSessionIds(where) {
  const alive = {}
  for (const agent of list) {
    try {
      const ids = agent.aliveSessionIds(where)
      if (ids) alive[agent.id] = ids
    } catch {
      // 1 つのエージェントの一覧を作れなくても、ほかのエージェントの出来事は送る
    }
  }
  return alive
}

/**
 * このコマンドを呼んだエージェント。エージェントの外から呼ばれたときは null。
 * エージェントが別のエージェントを起動すると、環境変数は両方のものが残る。
 * そのときは、親のプロセスをたどって近いほうを選ぶ。
 */
export function callingAgent(env, ancestor = (commands) => findAncestor(commands, { depth: 12 })) {
  const candidates = list.filter((agent) => env[agent.sessionEnv])
  if (candidates.length <= 1) return candidates[0] ?? null
  const nearest = ancestor(candidates.map((agent) => agent.command))
  return candidates.find((agent) => agent.command === nearest?.command) ?? candidates[0]
}
