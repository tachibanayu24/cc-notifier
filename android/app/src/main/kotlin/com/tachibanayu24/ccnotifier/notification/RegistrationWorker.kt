package com.tachibanayu24.ccnotifier.notification

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.tachibanayu24.ccnotifier.data.BackendClientHolder
import com.tachibanayu24.ccnotifier.data.registerDevice

/**
 * いまの FCM のトークンを backend に登録する。
 * トークンは裏で入れ替わることがあり、そのときアプリは開いていない。サービスの中で通信すると、
 * サービスが終わるときに打ち切られるので、通信がつながるまで待ち、失敗したらやり直せる Worker に任せる
 */
class RegistrationWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        // 未設定なら登録する先が無い。設定を保存したときに、画面の側が登録する
        if (BackendClientHolder.ensure(applicationContext) == null) return Result.success()
        return registerDevice(applicationContext).fold(
            onSuccess = { Result.success() },
            onFailure = { if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else Result.failure() },
        )
    }

    companion object {
        private const val NAME = "cc_notifier_registration"
        private const val MAX_ATTEMPTS = 8

        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<RegistrationWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.REPLACE, request)
        }
    }
}
