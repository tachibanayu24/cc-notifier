package com.tachibanayu24.ccnotifier.data

import android.content.Context
import android.os.Build
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.tasks.await

/**
 * プロセス全体で 1 つの [BackendClient] を持つ。設定が変わったときだけ作り直す。
 * 画面、FCM のサービス、WorkManager のどこからでも [ensure] で取り出す
 */
object BackendClientHolder {
    @Volatile
    private var client: BackendClient? = null
    private var lastConfig: Config? = null

    @Synchronized
    private fun update(config: Config?) {
        if (config == lastConfig) return
        client?.close()
        client = config?.let { BackendClient(it) }
        lastConfig = config
    }

    /** DataStore の設定を読み、それに合ったクライアントを返す。未設定なら null */
    suspend fun ensure(context: Context): BackendClient? {
        update(ConfigStore.current(context.applicationContext))
        return client
    }
}

/** FCM トークンを backend に登録する。トークンを省くと Firebase から取り直す */
suspend fun registerDevice(context: Context, token: String? = null): Result<Unit> = runCatching {
    val client = BackendClientHolder.ensure(context) ?: throw BackendException("未設定")
    val fcmToken = token ?: FirebaseMessaging.getInstance().token.await()
    client.registerDevice(fcmToken, Build.MODEL).getOrThrow()
}
