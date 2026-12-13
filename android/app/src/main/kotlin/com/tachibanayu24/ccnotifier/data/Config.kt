package com.tachibanayu24.ccnotifier.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.tachibanayu24.ccnotifier.BuildConfig
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.io.IOException
import java.util.UUID

data class Config(
    val backendUrl: String,
    val sharedSecret: String,
    val deviceId: String,
)

private val Context.dataStore by preferencesDataStore("cc_notifier_config")

object ConfigStore {
    private val K_BACKEND = stringPreferencesKey("backend_url")
    private val K_SECRET = stringPreferencesKey("shared_secret")
    private val K_DEVICE_ID = stringPreferencesKey("device_id")

    fun flow(context: Context): Flow<Config?> = context.dataStore.data
        // ディスクの破損で IOException が出ても、未設定として扱って落とさない
        .catch { e -> if (e is IOException) emit(emptyPreferences()) else throw e }
        .map { prefs ->
            val url = prefs[K_BACKEND].orEmpty()
            val secret = prefs[K_SECRET].orEmpty()
            val deviceId = prefs[K_DEVICE_ID].orEmpty()
            if (url.isBlank() || secret.isBlank() || deviceId.isBlank()) null
            else Config(url, secret, deviceId)
        }

    suspend fun current(context: Context): Config? = flow(context).first()

    suspend fun save(context: Context, url: String, secret: String) {
        context.dataStore.edit { prefs ->
            prefs[K_BACKEND] = url.trim().trimEnd('/')
            prefs[K_SECRET] = secret.trim()
            if (prefs[K_DEVICE_ID].isNullOrBlank()) {
                prefs[K_DEVICE_ID] = UUID.randomUUID().toString()
            }
        }
    }

    /**
     * 未設定なら、ビルド時に local.properties から焼き込んだ値をコピーする。
     * 値を持たないビルドでは何もしない（画面から入力する）
     */
    suspend fun bootstrapFromBuildConfig(context: Context) {
        if (current(context) != null) return
        val url = BuildConfig.BACKEND_URL
        val secret = BuildConfig.SHARED_SECRET
        if (url.isNotBlank() && secret.isNotBlank()) save(context, url, secret)
    }
}
