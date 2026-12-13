package com.tachibanayu24.ccnotifier.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

/** `GET /v1/usage` の応答 */
@Serializable
data class UsageResponse(
    /** backend の現在時刻（ミリ秒）。残り時間はこれと `resets_at` の差で出す */
    val now: Long,
    val accounts: List<UsageAccount> = emptyList(),
)

@Serializable
data class UsageAccount(
    val name: String,
    val plan: String? = null,
    val windows: List<UsageWindow> = emptyList(),
    val extras: List<UsageExtra> = emptyList(),
)

@Serializable
data class UsageWindow(
    /** 枠の長さ。`5h`、`7d` など */
    val label: String,
    /** 枠の対象（モデルの名前など）。全体の枠なら null */
    val scope: String? = null,
    /** 使った割合。100 を超えることがある */
    val used: Double,
    /** 枠がリセットされる時刻（ミリ秒） */
    @SerialName("resets_at") val resetsAt: Long? = null,
)

@Serializable
data class UsageExtra(val label: String, val value: String)

object UsageJson {
    fun parse(text: String): UsageResponse = SessionsJson.codec.decodeFromString(UsageResponse.serializer(), text)
}
