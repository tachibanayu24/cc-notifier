package com.tachibanayu24.ccnotifier.data

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json

/** `GET /v1/sessions` の応答。並び順は backend が決める。 */
@Serializable
data class SessionsResponse(
    /** backend の現在時刻（ミリ秒）。経過時間はこれと `since` の差で出す */
    val now: Long,
    val sessions: List<Session>,
)

@Serializable
data class Session(
    @SerialName("session_id") val sessionId: String,
    val machine: String,
    val workspace: String? = null,
    val name: String? = null,
    val cwd: String,
    val state: SessionState,
    /** その状態になった時刻（ミリ秒） */
    val since: Long,
    val url: String? = null,
)

@Serializable(with = SessionStateSerializer::class)
enum class SessionState(val wire: String) {
    Working("working"),
    Waiting("waiting"),
    Idle("idle"),
    ;

    companion object {
        /** 知らない値は idle として扱う（backend が先に状態を増やしても落ちない） */
        fun fromWire(value: String): SessionState = entries.firstOrNull { it.wire == value } ?: Idle
    }
}

internal object SessionStateSerializer : KSerializer<SessionState> {
    override val descriptor = PrimitiveSerialDescriptor("SessionState", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: SessionState) = encoder.encodeString(value.wire)
    override fun deserialize(decoder: Decoder): SessionState = SessionState.fromWire(decoder.decodeString())
}

object SessionsJson {
    val codec = Json { ignoreUnknownKeys = true }

    fun parse(text: String): SessionsResponse = codec.decodeFromString(SessionsResponse.serializer(), text)
}
