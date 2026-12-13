package com.tachibanayu24.ccnotifier.widget

import com.tachibanayu24.ccnotifier.data.SessionState
import com.tachibanayu24.ccnotifier.data.SessionsResponse
import kotlinx.serialization.Serializable

/** ウィジェットに保存する内容。同期した時点で文言まで決めておく */
@Serializable
data class WidgetState(
    val rows: List<WidgetRow> = emptyList(),
    val lastSyncMs: Long = 0L,
)

@Serializable
data class WidgetRow(
    val sessionId: String,
    val state: SessionState,
    /** ワークスペース名。無ければ cwd の最後のディレクトリ名 */
    val title: String,
    /** セッション名。無ければ出さない */
    val name: String?,
    /** マシンが 2 種類以上あるときだけ入る */
    val machine: String?,
    val elapsed: String,
    val url: String?,
) {
    /** 2 行目の文言。マシン名とセッション名をつなぐ。どちらも無ければ null */
    val subtitle: String?
        get() = listOfNotNull(machine, name).joinToString(" · ").ifEmpty { null }
}

/** 経過時間を `now`、`3m`、`2h`、`1d` のように粗く出す */
fun formatElapsed(elapsedMs: Long): String {
    val minutes = elapsedMs / 60_000
    val hours = minutes / 60
    val days = hours / 24
    return when {
        minutes < 1 -> "now"
        hours < 1 -> "${minutes}m"
        days < 1 -> "${hours}h"
        else -> "${days}d"
    }
}

/** 経過時間は backend の `now` を基準にし、端末の時計のずれを持ち込まない */
fun buildWidgetRows(res: SessionsResponse): List<WidgetRow> {
    val showMachine = res.sessions.map { it.machine }.distinct().size >= 2
    return res.sessions.map { s ->
        WidgetRow(
            sessionId = s.sessionId,
            state = s.state,
            title = s.workspace?.takeIf { it.isNotBlank() } ?: lastDirName(s.cwd),
            name = s.name?.takeIf { it.isNotBlank() },
            machine = s.machine.takeIf { showMachine },
            elapsed = formatElapsed(res.now - s.since),
            url = s.url?.takeIf { it.isNotBlank() },
        )
    }
}

private fun lastDirName(cwd: String): String =
    cwd.trimEnd('/').substringAfterLast('/').ifEmpty { cwd }

/** 状態ごとの件数。見出しに出す */
data class StateSummary(val working: Int, val waiting: Int, val idle: Int)

fun summarize(rows: List<WidgetRow>) = StateSummary(
    working = rows.count { it.state == SessionState.Working },
    waiting = rows.count { it.state == SessionState.Waiting },
    idle = rows.count { it.state == SessionState.Idle },
)

/** 行の先頭に出す札。等幅で縦がそろうように 4 文字にする */
fun stateLabel(state: SessionState): String = when (state) {
    SessionState.Working -> "RUN "
    SessionState.Waiting -> "WAIT"
    SessionState.Idle -> "IDLE"
}

fun formatClock(hour: Int, minute: Int): String = "%02d:%02d".format(hour, minute)

/** 最後に同期した時刻。まだ同期していなければ `--:--` */
fun formatSyncTime(lastSyncMs: Long): String {
    if (lastSyncMs <= 0L) return "--:--"
    val at = java.time.Instant.ofEpochMilli(lastSyncMs).atZone(java.time.ZoneId.systemDefault())
    return formatClock(at.hour, at.minute)
}

