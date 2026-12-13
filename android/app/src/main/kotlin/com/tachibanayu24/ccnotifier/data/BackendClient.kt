package com.tachibanayu24.ccnotifier.data

import io.ktor.client.HttpClient
import io.ktor.client.engine.okhttp.OkHttp
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.plugins.defaultRequest
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
private data class DeviceRegisterRequest(
    @SerialName("device_id") val deviceId: String,
    @SerialName("fcm_token") val fcmToken: String,
    val name: String? = null,
)

class BackendException(message: String) : Exception(message)

/**
 * 1 つの [Config] に結びついた HTTP クライアント。OkHttp の接続プールを持つので、
 * 呼ぶたびに作らず [BackendClientHolder] で共有する
 */
class BackendClient(private val config: Config) {
    private val http = HttpClient(OkHttp) {
        install(ContentNegotiation) { json(SessionsJson.codec) }
        install(HttpTimeout) {
            requestTimeoutMillis = 15_000
            connectTimeoutMillis = 10_000
            socketTimeoutMillis = 15_000
        }
        defaultRequest {
            header(HttpHeaders.Authorization, "Bearer ${config.sharedSecret}")
            contentType(ContentType.Application.Json)
        }
        expectSuccess = false
    }

    suspend fun registerDevice(fcmToken: String, name: String?): Result<Unit> = runCatching {
        val res = http.post("${config.backendUrl}/v1/devices/register") {
            setBody(DeviceRegisterRequest(config.deviceId, fcmToken, name))
        }
        res.ensureSuccess()
    }

    suspend fun listSessions(): Result<SessionsResponse> = runCatching {
        val res = http.get("${config.backendUrl}/v1/sessions")
        res.ensureSuccess()
        SessionsJson.parse(res.bodyAsText())
    }

    suspend fun getUsage(): Result<UsageResponse> = runCatching {
        val res = http.get("${config.backendUrl}/v1/usage")
        res.ensureSuccess()
        UsageJson.parse(res.bodyAsText())
    }

    private fun HttpResponse.ensureSuccess() {
        if (!status.isSuccess()) throw BackendException("HTTP ${status.value}")
    }

    fun close() = http.close()
}
