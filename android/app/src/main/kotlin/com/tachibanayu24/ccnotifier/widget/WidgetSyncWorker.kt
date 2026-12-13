package com.tachibanayu24.ccnotifier.widget

import android.content.Context
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.appwidget.updateAll
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.tachibanayu24.ccnotifier.data.BackendClientHolder
import com.tachibanayu24.ccnotifier.data.SessionsJson
import java.util.concurrent.TimeUnit

/**
 * backend からセッション一覧を取り、ウィジェットの状態に書く。
 * FCM の受信とウィジェットの追加で 1 回、置かれている間は 15 分ごとに走る
 */
class WidgetSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        // 未設定なら描くものが無い。再試行もしない
        val client = BackendClientHolder.ensure(ctx) ?: return Result.success()
        val sessions = client.listSessions().getOrElse { return Result.retry() }
        val state = WidgetState(rows = buildWidgetRows(sessions), lastSyncMs = System.currentTimeMillis())
        val json = SessionsJson.codec.encodeToString(WidgetState.serializer(), state)
        GlanceAppWidgetManager(ctx).getGlanceIds(CcNotifierWidget::class.java).forEach { id ->
            updateAppWidgetState(ctx, id) { prefs -> prefs[STATE_JSON_KEY] = json }
        }
        CcNotifierWidget().updateAll(ctx)
        return Result.success()
    }

    companion object {
        private const val ONCE_NAME = "cc_notifier_widget_sync_once"
        private const val PERIODIC_NAME = "cc_notifier_widget_sync_periodic"
        private const val PERIODIC_MINUTES = 15L

        private fun networkConstraints() = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        /** すぐに 1 回同期する。待っている 1 回分があれば置き換える */
        fun enqueueOnce(context: Context) {
            val req = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setConstraints(networkConstraints())
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(ONCE_NAME, ExistingWorkPolicy.REPLACE, req)
        }

        fun enqueuePeriodic(context: Context) {
            val req = PeriodicWorkRequestBuilder<WidgetSyncWorker>(PERIODIC_MINUTES, TimeUnit.MINUTES)
                .setConstraints(networkConstraints())
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(PERIODIC_NAME, ExistingPeriodicWorkPolicy.KEEP, req)
        }

        fun cancelPeriodic(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(PERIODIC_NAME)
        }
    }
}
