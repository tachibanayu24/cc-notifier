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
 * backend からセッションの一覧と利用枠を取り、置かれているウィジェットの状態に書く。
 * FCM の受信とウィジェットの追加で 1 回、置かれている間は 15 分ごとに走る
 */
class WidgetSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        val manager = GlanceAppWidgetManager(ctx)
        val sessionIds = manager.getGlanceIds(CcNotifierWidget::class.java)
        val usageIds = manager.getGlanceIds(UsageWidget::class.java)
        if (sessionIds.isEmpty() && usageIds.isEmpty()) {
            cancelPeriodic(ctx)
            return Result.success()
        }
        // 未設定なら描くものが無い。再試行もしない
        val client = BackendClientHolder.ensure(ctx) ?: return Result.success()
        val now = System.currentTimeMillis()

        // 置かれていないウィジェットの分は取りに行かない
        if (sessionIds.isNotEmpty()) {
            val sessions = client.listSessions().getOrElse { return Result.retry() }
            val json = SessionsJson.codec.encodeToString(
                WidgetState.serializer(),
                WidgetState(rows = buildWidgetRows(sessions), lastSyncMs = now),
            )
            sessionIds.forEach { id -> updateAppWidgetState(ctx, id) { it[STATE_JSON_KEY] = json } }
            CcNotifierWidget().updateAll(ctx)
        }
        if (usageIds.isNotEmpty()) {
            val usage = client.getUsage().getOrElse { return Result.retry() }
            val json = SessionsJson.codec.encodeToString(
                UsageState.serializer(),
                UsageState(accounts = buildUsageRows(usage), lastSyncMs = now),
            )
            usageIds.forEach { id -> updateAppWidgetState(ctx, id) { it[USAGE_JSON_KEY] = json } }
            UsageWidget().updateAll(ctx)
        }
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
