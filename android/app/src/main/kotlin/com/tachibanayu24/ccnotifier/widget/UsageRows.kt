package com.tachibanayu24.ccnotifier.widget

import com.tachibanayu24.ccnotifier.data.UsageResponse
import com.tachibanayu24.ccnotifier.data.UsageWindow
import kotlinx.serialization.Serializable
import kotlin.math.roundToInt

/** 利用枠のウィジェットに保存する内容。同期した時点で文言まで決めておく */
@Serializable
data class UsageState(
    val accounts: List<UsageAccountRow> = emptyList(),
    val lastSyncMs: Long = 0L,
)

@Serializable
data class UsageAccountRow(
    /** 契約の名前（大文字） */
    val title: String,
    val plan: String?,
    val windows: List<UsageWindowRow>,
)

/** 使った割合の段階。ゲージの色を決める */
enum class UsageLevel { Normal, High, Critical }

@Serializable
data class UsageWindowRow(
    /** `7d`、`7d Fable` のような、枠の名前 */
    val label: String,
    val percent: Int,
    val level: UsageLevel,
    /** 枠のリセットまでの残り時間。分からなければ null */
    val remaining: String?,
    /** いまの調子で使い続けたときの、枠がリセットされる時点の見込み。100% を超えるときだけ入る */
    val forecast: Int?,
)

private const val MINUTE_MS = 60_000L
private const val HOUR_MS = 60 * MINUTE_MS
private const val DAY_MS = 24 * HOUR_MS

/** `5h`、`7d`、`30m` を長さ（ミリ秒）に直す。読めなければ null */
fun spanMs(label: String): Long? {
    val amount = label.dropLast(1).toLongOrNull() ?: return null
    return when (label.last()) {
        'm' -> amount * MINUTE_MS
        'h' -> amount * HOUR_MS
        'd' -> amount * DAY_MS
        else -> null
    }
}

/** 残り時間を `12m`、`4h59`、`5d10h` のように出す */
fun formatRemaining(ms: Long): String {
    val minutes = (ms.coerceAtLeast(0) / MINUTE_MS)
    val hours = minutes / 60
    val days = hours / 24
    return when {
        hours < 1 -> "${minutes}m"
        days < 1 -> "%dh%02d".format(hours, minutes % 60)
        else -> "%dd%02dh".format(days, hours % 24)
    }
}

/** ゲージの升のうち、塗る数。少しでも使っていれば 1 升は塗る */
fun gaugeFilled(percent: Int, cells: Int): Int =
    (percent * cells / 100.0).roundToInt().coerceIn(if (percent > 0) 1 else 0, cells)

/** ウィジェットの幅に入る、ゲージの升の数 */
fun gaugeCells(widthDp: Float): Int = ((widthDp - GAUGE_RESERVED_DP) / GAUGE_CELL_DP).toInt().coerceIn(8, 40)

/** 左右の余白と、右端の割合の表示に取っておく幅 */
private const val GAUGE_RESERVED_DP = 70f
/** 等幅 9sp の 1 文字の幅のめやす */
private const val GAUGE_CELL_DP = 5.5f

fun usageLevel(used: Double): UsageLevel = when {
    used >= 90 -> UsageLevel.Critical
    used >= 70 -> UsageLevel.High
    else -> UsageLevel.Normal
}

/**
 * いまの調子で使い続けたときの、枠がリセットされる時点の割合。100% を超えるときだけ返す。
 * 枠が始まってすぐ（長さの 5% 未満）は、少しの利用で数字が跳ねるので出さない
 */
fun forecast(window: UsageWindow, now: Long): Int? {
    val span = spanMs(window.label) ?: return null
    val resetsAt = window.resetsAt ?: return null
    val elapsed = span - (resetsAt - now)
    if (elapsed < span / 20 || elapsed > span) return null
    val projected = (window.used * span / elapsed).roundToInt()
    return projected.takeIf { it > 100 }
}

fun buildUsageRows(res: UsageResponse): List<UsageAccountRow> = res.accounts.map { account ->
    UsageAccountRow(
        title = account.name.uppercase(),
        plan = account.plan?.takeIf { it.isNotBlank() },
        windows = account.windows.map { w ->
            UsageWindowRow(
                label = listOfNotNull(w.label, w.scope?.takeIf { it.isNotBlank() }).joinToString(" "),
                percent = w.used.roundToInt(),
                level = usageLevel(w.used),
                remaining = w.resetsAt?.let { formatRemaining(it - res.now) },
                forecast = forecast(w, res.now),
            )
        },
    )
}
